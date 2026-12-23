"""Runtime LLM API / Key / Model settings service.

Stores user-configured provider, protocol, base URL, API key, and model in
`<runtime_root>/llm_settings.json` (git-ignored). Supports fetching available
models from OpenAI-compatible, DeepSeek, Anthropic, and Google Gemini endpoints.
"""

from __future__ import annotations

import json
import os
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from ..llm.config import _ensure_dotenv_loaded

PROVIDER_PRESETS: list[dict[str, str]] = [
    {
        "id": "deepseek",
        "label": "DeepSeek 官方",
        "protocol": "deepseek-official",
        "baseUrl": "https://api.deepseek.com/v1",
        "defaultModel": "deepseek-chat",
        "envKey": "DEEPSEEK_API_KEY",
    },
    {
        "id": "openai",
        "label": "OpenAI",
        "protocol": "openai-completions",
        "baseUrl": "https://api.openai.com/v1",
        "defaultModel": "gpt-4o",
        "envKey": "OPENAI_API_KEY",
    },
    {
        "id": "openrouter",
        "label": "OpenRouter",
        "protocol": "openai-completions",
        "baseUrl": "https://openrouter.ai/api/v1",
        "defaultModel": "deepseek/deepseek-chat",
        "envKey": "OPENROUTER_API_KEY",
    },
    {
        "id": "siliconflow",
        "label": "硅基流动",
        "protocol": "openai-completions",
        "baseUrl": "https://api.siliconflow.cn/v1",
        "defaultModel": "deepseek-ai/DeepSeek-V3",
        "envKey": "SILICONFLOW_API_KEY",
    },
    {
        "id": "anthropic",
        "label": "Anthropic",
        "protocol": "anthropic-messages",
        "baseUrl": "https://api.anthropic.com",
        "defaultModel": "claude-sonnet-4-20250514",
        "envKey": "ANTHROPIC_API_KEY",
    },
    {
        "id": "gemini",
        "label": "Google Gemini",
        "protocol": "google-generative-ai",
        "baseUrl": "https://generativelanguage.googleapis.com",
        "defaultModel": "gemini-2.5-flash",
        "envKey": "GEMINI_API_KEY",
    },
    {
        "id": "ollama",
        "label": "本地 Ollama",
        "protocol": "openai-completions",
        "baseUrl": "http://127.0.0.1:11434/v1",
        "defaultModel": "qwen2.5:14b",
        "envKey": "",
    },
    {
        "id": "custom",
        "label": "自定义兼容",
        "protocol": "openai-completions",
        "baseUrl": "",
        "defaultModel": "",
        "envKey": "",
    },
]

_PRESET_MAP = {p["id"]: p for p in PROVIDER_PRESETS}
_SUPPORTED_PROTOCOLS = {
    "deepseek-official",
    "openai-completions",
    "anthropic-messages",
    "google-generative-ai",
}


def mask_api_key(key: str) -> str:
    clean = (key or "").strip()
    if not clean:
        return ""
    if len(clean) < 8:
        return "****"
    prefix = clean[:3] if clean.startswith(("sk-", "AIz")) else clean[:2]
    return f"{prefix}****{clean[-4:]}"


def _is_local_url(url: str) -> bool:
    try:
        host = (urllib.parse.urlparse(url).hostname or "").lower()
    except Exception:
        return False
    return host in ("127.0.0.1", "localhost", "::1")


def _sanitize_error(msg: str, secret: str = "") -> str:
    text = (msg or "").strip()
    if secret and len(secret) >= 6:
        text = text.replace(secret, "[REDACTED]")
    text = re.sub(r"\bsk-[A-Za-z0-9_-]{8,}", "[REDACTED]", text)
    return text[:240]


def _http_get_json(url: str, headers: dict[str, str], timeout: float = 12.0) -> tuple[int, dict[str, Any] | list[Any] | None, str]:
    try:
        import httpx

        with httpx.Client(timeout=timeout, follow_redirects=True) as client:
            resp = client.get(url, headers=headers)
            raw_text = resp.text
            try:
                data = resp.json()
            except Exception:
                data = None
            return resp.status_code, data, raw_text
    except ImportError:
        req = urllib.request.Request(url, headers=headers, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw_text = resp.read().decode("utf-8", errors="replace")
                try:
                    data = json.loads(raw_text)
                except Exception:
                    data = None
                return int(resp.status), data, raw_text
        except urllib.error.HTTPError as exc:
            raw_text = exc.read().decode("utf-8", errors="replace")
            try:
                data = json.loads(raw_text)
            except Exception:
                data = None
            return int(exc.code), data, raw_text


class LlmSettingsService:
    """Thread-safe local storage and remote model discovery for LLM connections."""

    def __init__(self, settings_path: Path) -> None:
        self._path = settings_path
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()

    def _read_raw(self) -> dict[str, Any]:
        with self._lock:
            if not self._path.is_file():
                return {}
            try:
                data = json.loads(self._path.read_text(encoding="utf-8"))
                return data if isinstance(data, dict) else {}
            except Exception:
                return {}

    def _write_raw(self, data: dict[str, Any]) -> None:
        with self._lock:
            tmp = self._path.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
            tmp.replace(self._path)

    def _resolve_env_key(self, preset_id: str, protocol: str) -> tuple[str, str]:
        _ensure_dotenv_loaded()
        if protocol == "deepseek-official" or preset_id == "deepseek":
            direct = (os.environ.get("DEEPSEEK_API_KEY") or "").strip()
            if direct:
                return direct, "env"
            for env_name in ("DEEPSEEK_API_KEY_FILE", "WRITER_DSH_API_KEY_FILE"):
                p = (os.environ.get(env_name) or "").strip()
                if p and Path(p).is_file():
                    val = Path(p).read_text(encoding="utf-8").strip()
                    if val:
                        return val, "file"

        preset_env = _PRESET_MAP.get(preset_id, {}).get("envKey", "")
        if preset_env:
            val = (os.environ.get(preset_env) or "").strip()
            if val:
                return val, "env"

        fallback_map = {
            "openai-completions": ("OPENAI_API_KEY", "OPENROUTER_API_KEY"),
            "anthropic-messages": ("ANTHROPIC_API_KEY",),
            "google-generative-ai": ("GEMINI_API_KEY", "GOOGLE_API_KEY"),
        }
        for env_name in fallback_map.get(protocol, ()):
            val = (os.environ.get(env_name) or "").strip()
            if val:
                return val, "env"

        return "", "none"

    def resolve_effective(self) -> dict[str, Any]:
        raw = self._read_raw()
        preset = str(raw.get("preset") or "deepseek").strip() or "deepseek"
        if preset not in _PRESET_MAP:
            preset = "custom"
        preset_def = _PRESET_MAP[preset]

        protocol = str(raw.get("protocol") or preset_def["protocol"]).strip()
        if protocol not in _SUPPORTED_PROTOCOLS:
            protocol = preset_def["protocol"]

        base_url = str(raw.get("base_url") if "base_url" in raw else preset_def["baseUrl"]).strip()
        default_model = os.environ.get("WRITER_DSH_MODEL", "").strip() or preset_def["defaultModel"] or "deepseek-chat"
        model = str(raw.get("model") or default_model).strip()

        saved_key = str(raw.get("api_key") or "").strip()
        if saved_key:
            api_key = saved_key
            key_source = "saved"
        else:
            api_key, key_source = self._resolve_env_key(preset, protocol)
            if not api_key and (preset == "ollama" or _is_local_url(base_url)):
                api_key = "ollama"
                key_source = "local"

        return {
            "preset": preset,
            "protocol": protocol,
            "base_url": base_url,
            "api_key": api_key,
            "model": model,
            "key_source": key_source,
            "has_saved_key": bool(saved_key),
        }

    def get_public_settings(self) -> dict[str, Any]:
        eff = self.resolve_effective()
        return {
            "preset": eff["preset"],
            "protocol": eff["protocol"],
            "baseUrl": eff["base_url"],
            "model": eff["model"],
            "hasApiKey": bool(eff["api_key"]),
            "hasSavedKey": bool(eff["has_saved_key"]),
            "apiKeyMasked": mask_api_key(eff["api_key"]) if eff["key_source"] != "local" else "本地免密",
            "keySource": eff["key_source"],
            "presets": PROVIDER_PRESETS,
        }

    def update_settings(
        self,
        *,
        preset: str | None = None,
        protocol: str | None = None,
        base_url: str | None = None,
        model: str | None = None,
        api_key: str | None = None,
        clear_api_key: bool = False,
    ) -> dict[str, Any]:
        with self._lock:
            raw = self._read_raw()
            next_preset = (preset if preset is not None else raw.get("preset") or "deepseek").strip()
            if next_preset not in _PRESET_MAP:
                next_preset = "custom"
            preset_def = _PRESET_MAP[next_preset]

            next_protocol = (protocol if protocol is not None else raw.get("protocol") or preset_def["protocol"]).strip()
            if next_protocol not in _SUPPORTED_PROTOCOLS:
                raise ValueError(f"不支持的接口协议：{next_protocol}")

            next_base_url = (
                base_url.strip()
                if base_url is not None
                else str(raw.get("base_url") if "base_url" in raw else preset_def["baseUrl"]).strip()
            )
            next_model = (
                model.strip()
                if model is not None
                else str(raw.get("model") or preset_def["defaultModel"] or "deepseek-chat").strip()
            )

            next_key = str(raw.get("api_key") or "").strip()
            if clear_api_key:
                next_key = ""
            elif api_key is not None and api_key.strip():
                next_key = api_key.strip()

            self._write_raw(
                {
                    "preset": next_preset,
                    "protocol": next_protocol,
                    "base_url": next_base_url,
                    "model": next_model,
                    "api_key": next_key,
                }
            )
        return self.get_public_settings()

    def fetch_remote_models(
        self,
        *,
        protocol: str | None = None,
        base_url: str | None = None,
        api_key: str | None = None,
        preset: str | None = None,
    ) -> dict[str, Any]:
        eff = self.resolve_effective()
        eff_preset = (preset or eff["preset"] or "deepseek").strip()
        eff_protocol = (protocol or eff["protocol"] or "deepseek-official").strip()
        if eff_protocol not in _SUPPORTED_PROTOCOLS:
            raise ValueError(f"不支持的接口协议：{eff_protocol}")

        eff_base = (base_url if base_url is not None else eff["base_url"]).strip().rstrip("/")
        if not eff_base:
            eff_base = _PRESET_MAP.get(eff_preset, {}).get("baseUrl", "").rstrip("/")
        if not eff_base:
            raise ValueError("请先填写 API Base URL。")

        eff_key = (api_key or "").strip()
        if not eff_key:
            eff_key = eff["api_key"]
        if not eff_key and not _is_local_url(eff_base):
            raise ValueError("请先填写 API Key，或确认本机已配置环境变量。")

        try:
            if eff_protocol == "anthropic-messages":
                url = f"{eff_base}/models" if eff_base.endswith("/v1") else f"{eff_base}/v1/models"
                headers = {
                    "x-api-key": eff_key,
                    "anthropic-version": "2023-06-01",
                    "Accept": "application/json",
                }
                status, data, raw_text = _http_get_json(url, headers)
                source_url = url
            elif eff_protocol == "google-generative-ai":
                root = eff_base[:-7] if eff_base.endswith("/v1beta") else eff_base
                url = f"{root}/v1beta/models?key={urllib.parse.quote(eff_key, safe='')}"
                status, data, raw_text = _http_get_json(url, {"Accept": "application/json"})
                source_url = f"{root}/v1beta/models"
            else:
                url = f"{eff_base}/models"
                headers = {"Accept": "application/json"}
                if eff_key and eff_key != "ollama":
                    headers["Authorization"] = f"Bearer {eff_key}"
                status, data, raw_text = _http_get_json(url, headers)
                source_url = url
                if status == 404 and not eff_base.endswith("/v1"):
                    alt_url = f"{eff_base}/v1/models"
                    status, data, raw_text = _http_get_json(alt_url, headers)
                    source_url = alt_url
        except Exception as exc:
            raise ValueError(f"连接模型接口失败：{_sanitize_error(str(exc), eff_key)}") from exc

        if status in (401, 403):
            raise ValueError("API Key 鉴权失败（HTTP %d），请检查 Key 是否正确且有权限。" % status)
        if status == 404:
            raise ValueError("未找到模型列表接口（HTTP 404），请检查 API Base URL（通常需包含 /v1）。")
        if status >= 400:
            err_detail = ""
            if isinstance(data, dict):
                err_obj = data.get("error")
                if isinstance(err_obj, dict):
                    err_detail = str(err_obj.get("message") or "")
                elif isinstance(err_obj, str):
                    err_detail = err_obj
            if not err_detail:
                err_detail = raw_text[:140]
            raise ValueError(f"获取模型列表失败（HTTP {status}）：{_sanitize_error(err_detail, eff_key)}")

        items: list[dict[str, str]] = []
        seen: set[str] = set()
        raw_list: list[Any] = []
        if isinstance(data, dict):
            if isinstance(data.get("data"), list):
                raw_list = data["data"]
            elif isinstance(data.get("models"), list):
                raw_list = data["models"]
        elif isinstance(data, list):
            raw_list = data

        for entry in raw_list:
            if isinstance(entry, str):
                mid = entry.strip()
                owned = ""
            elif isinstance(entry, dict):
                raw_id = str(entry.get("id") or entry.get("name") or "").strip()
                if eff_protocol == "google-generative-ai" and raw_id.startswith("models/"):
                    mid = raw_id[7:]
                else:
                    mid = raw_id
                owned = str(entry.get("owned_by") or entry.get("ownedBy") or "").strip()
            else:
                continue
            if not mid or mid in seen:
                continue
            seen.add(mid)
            items.append({"id": mid, "ownedBy": owned})

        if not items:
            raise ValueError("接口已响应，但未返回可用模型列表，你也可以直接在下方手动输入模型名。")

        # Prioritize popular chat/reasoning models at the top while keeping deterministic order.
        def _sort_key(item: dict[str, str]) -> tuple[int, str]:
            mid = item["id"].lower()
            if any(k in mid for k in ("embed", "whisper", "tts", "dall-e", "rerank", "moderation")):
                return (2, mid)
            if any(k in mid for k in ("deepseek", "gpt-4", "gpt-5", "claude", "gemini", "qwen", "o3", "o4")):
                return (0, mid)
            return (1, mid)

        items.sort(key=_sort_key)
        return {
            "ok": True,
            "models": items,
            "sourceUrl": source_url,
        }
