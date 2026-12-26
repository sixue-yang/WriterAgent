"""Runtime LLM API / Key / Model settings service.

Stores user-configured provider, protocol, base URL, API key, and model in
`<runtime_root>/llm_settings.json` (git-ignored). Supports fetching available
models from OpenAI-compatible, DeepSeek, Anthropic, and Google Gemini endpoints,
with SSRF guards, cross-origin API key protection, secret sanitization, and
config versioning for hot-reloading DynamicLLMClient.
"""

from __future__ import annotations

import ipaddress
import json
import logging
import os
import re
import secrets
import socket
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from ..llm.config import _ensure_dotenv_loaded

logger = logging.getLogger(__name__)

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
SUPPORTED_PROTOCOLS = frozenset({
    "deepseek-official",
    "openai-completions",
    "anthropic-messages",
    "google-generative-ai",
})
_SUPPORTED_PROTOCOLS = SUPPORTED_PROTOCOLS
_LOOPBACK_ALLOWED_PRESETS = frozenset({"ollama", "custom"})
_UNSPECIFIED_V4_NET = ipaddress.ip_network("0.0.0.0/8")

# Exact placeholder values from .env.example that must never be treated as real keys
_PLACEHOLDER_ENV_KEYS = frozenset({
    "sk-your-deepseek-api-key",
    "sk-xxx",
    "sk-ant-xxx",
    "sk-or-xxx",
    "your-api-key",
    "changeme",
})


class LlmSettingsError(ValueError):
    """Structured settings / remote model fetch error (subclass of ValueError for BC)."""

    def __init__(self, detail: str, *, code: str = "LLM_SETTINGS_INVALID", status_code: int = 400) -> None:
        super().__init__(detail)
        self.detail = detail
        self.code = code
        self.status_code = status_code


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
    if host in ("localhost",) or host.endswith(".localhost"):
        return True
    try:
        ip = ipaddress.ip_address(host)
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        return ip.is_loopback
    except ValueError:
        return False


def _origin(url: str) -> tuple[str, str, int] | None:
    """Return normalized (scheme, host, effective_port) or None if invalid."""
    raw = (url or "").strip()
    if not raw:
        return None
    try:
        parsed = urllib.parse.urlparse(raw)
        scheme = (parsed.scheme or "").lower()
        host = (parsed.hostname or "").lower()
        if scheme not in ("http", "https") or not host:
            return None
        port = parsed.port
        if port is None:
            port = 80 if scheme == "http" else 443
        return (scheme, host, int(port))
    except Exception:
        return None


def _is_blocked_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address, *, allow_loopback: bool) -> bool:
    ip = ip_obj
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    if ip.is_link_local or ip.is_unspecified or ip.is_multicast or ip.is_reserved:
        return True
    if isinstance(ip, ipaddress.IPv4Address) and ip in _UNSPECIFIED_V4_NET:
        return True
    if ip.is_loopback and not allow_loopback:
        return True
    return False


def validate_base_url(url: str, *, preset: str = "custom", resolve_dns: bool = False) -> str:
    """Validate LLM API base URL against scheme & SSRF rules.

    Raises ``LlmSettingsError(..., code="LLM_BASE_URL_BLOCKED")`` when blocked.
    """
    raw = (url or "").strip()
    if not raw or any(ch.isspace() or ord(ch) < 32 for ch in raw):
        logger.warning("security_guard_triggered guard=ssrf http_status=400 reason=empty_or_ctrl")
        raise LlmSettingsError("接口地址格式无效或命中安全拦截规则。", code="LLM_BASE_URL_BLOCKED")

    try:
        parsed = urllib.parse.urlparse(raw)
        scheme = (parsed.scheme or "").lower()
        host = (parsed.hostname or "").lower()
        port = parsed.port
    except Exception as exc:
        logger.warning("security_guard_triggered guard=ssrf http_status=400 reason=parse_error")
        raise LlmSettingsError("接口地址格式无效或命中安全拦截规则。", code="LLM_BASE_URL_BLOCKED") from exc

    if scheme not in ("http", "https") or not host or parsed.username or parsed.password:
        logger.warning("security_guard_triggered guard=ssrf http_status=400 reason=scheme_or_userinfo")
        raise LlmSettingsError("接口地址格式无效或命中安全拦截规则。", code="LLM_BASE_URL_BLOCKED")

    allow_loopback = (preset or "").strip().lower() in _LOOPBACK_ALLOWED_PRESETS

    if host == "localhost" or host.endswith(".localhost"):
        if not allow_loopback:
            logger.warning("security_guard_triggered guard=ssrf http_status=400 reason=loopback_preset")
            raise LlmSettingsError("接口地址格式无效或命中安全拦截规则。", code="LLM_BASE_URL_BLOCKED")
        return raw.rstrip("/")

    # Check IP literal directly
    try:
        ip_literal = ipaddress.ip_address(host)
    except ValueError:
        ip_literal = None

    if ip_literal is not None:
        if _is_blocked_ip(ip_literal, allow_loopback=allow_loopback):
            logger.warning("security_guard_triggered guard=ssrf http_status=400 reason=blocked_ip_literal")
            raise LlmSettingsError("接口地址格式无效或命中安全拦截规则。", code="LLM_BASE_URL_BLOCKED")
        return raw.rstrip("/")

    # Optional DNS resolution check to catch DNS rebinding / metadata hostnames
    if resolve_dns:
        eff_port = port if port is not None else (80 if scheme == "http" else 443)
        try:
            infos = socket.getaddrinfo(host, eff_port, type=socket.SOCK_STREAM)
        except OSError:
            infos = []
        for _family, _socktype, _proto, _canon, sockaddr in infos:
            ip_text = sockaddr[0]
            try:
                resolved_ip = ipaddress.ip_address(ip_text)
            except ValueError:
                continue
            if _is_blocked_ip(resolved_ip, allow_loopback=allow_loopback):
                logger.warning("security_guard_triggered guard=ssrf http_status=400 reason=blocked_dns_ip")
                raise LlmSettingsError("接口地址格式无效或命中安全拦截规则。", code="LLM_BASE_URL_BLOCKED")

    return raw.rstrip("/")


def sanitize_secret_text(msg: str, secret: str = "") -> str:
    """Scrub plaintext secrets and common API key/header patterns from error strings."""
    text = (msg or "").strip()
    if secret and len(secret) >= 4:
        text = text.replace(secret, "[REDACTED]")
        quoted = urllib.parse.quote(secret, safe="")
        if quoted and quoted != secret:
            text = text.replace(quoted, "[REDACTED]")
    text = re.sub(r"sk-[A-Za-z0-9_-]{6,}", "[REDACTED]", text)
    text = re.sub(r"AIza[A-Za-z0-9_-]{10,}", "[REDACTED]", text)
    text = re.sub(r"(?i)(Bearer\s+)\S+", r"\1[REDACTED]", text)
    text = re.sub(r"(?i)(x-api-key\s*[:=]\s*)\S+", r"\1[REDACTED]", text)
    text = re.sub(r"(?i)(x-goog-api-key\s*[:=]\s*)\S+", r"\1[REDACTED]", text)
    text = re.sub(r"(?i)([?&]key=)[^&\s]+", r"\1[REDACTED]", text)
    return text[:240]


def _sanitize_error(msg: str, secret: str = "") -> str:
    return sanitize_secret_text(msg, secret)


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[override]
        return None


def _http_get_json(
    url: str,
    headers: dict[str, str],
    timeout: float = 12.0,
) -> tuple[int, dict[str, Any] | list[Any] | None, str]:
    try:
        import httpx

        with httpx.Client(timeout=timeout, follow_redirects=False) as client:
            resp = client.get(url, headers=headers)
            raw_text = resp.text
            try:
                data = resp.json()
            except Exception:
                data = None
            return resp.status_code, data, raw_text
    except ImportError:
        req = urllib.request.Request(url, headers=headers, method="GET")
        opener = urllib.request.build_opener(_NoRedirectHandler())
        try:
            with opener.open(req, timeout=timeout) as resp:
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


def _is_placeholder_key(val: str) -> bool:
    return (val or "").strip().lower() in _PLACEHOLDER_ENV_KEYS


class LlmSettingsService:
    """Thread-safe local storage and remote model discovery for LLM connections."""

    def __init__(self, settings_path: Path) -> None:
        self._path = settings_path
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._version: int = 0

    @property
    def version(self) -> int:
        with self._lock:
            return self._version

    def _file_mtime_ns(self) -> int:
        try:
            return self._path.stat().st_mtime_ns if self._path.is_file() else 0
        except OSError:
            return 0

    def _read_raw(self) -> dict[str, Any]:
        with self._lock:
            if not self._path.is_file():
                return {}
            try:
                data = json.loads(self._path.read_text(encoding="utf-8"))
                return data if isinstance(data, dict) else {}
            except Exception:
                logger.warning("Failed to parse llm_settings.json; ignoring corrupt file", exc_info=True)
                return {}

    def _write_raw(self, data: dict[str, Any]) -> None:
        with self._lock:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._path.with_name(f"{self._path.name}.{secrets.token_hex(6)}.tmp")
            try:
                tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
                if os.name != "nt":
                    try:
                        os.chmod(tmp, 0o600)
                    except OSError:
                        logger.warning("Failed to chmod 0600 on llm_settings temp file", exc_info=True)
                tmp.replace(self._path)
            except Exception:
                tmp.unlink(missing_ok=True)
                raise

    def _resolve_env_key(self, preset_id: str, protocol: str) -> tuple[str, str]:
        _ensure_dotenv_loaded()
        if protocol == "deepseek-official" or preset_id == "deepseek":
            direct = (os.environ.get("DEEPSEEK_API_KEY") or "").strip()
            if direct and not _is_placeholder_key(direct):
                return direct, "env"
            for env_name in ("DEEPSEEK_API_KEY_FILE", "WRITER_DSH_API_KEY_FILE"):
                p = (os.environ.get(env_name) or "").strip()
                if p and Path(p).is_file():
                    val = Path(p).read_text(encoding="utf-8").strip()
                    if val and not _is_placeholder_key(val):
                        return val, "file"

        preset_env = _PRESET_MAP.get(preset_id, {}).get("envKey", "")
        if preset_env:
            val = (os.environ.get(preset_env) or "").strip()
            if val and not _is_placeholder_key(val):
                return val, "env"

        fallback_map = {
            "openai-completions": ("OPENAI_API_KEY", "OPENROUTER_API_KEY"),
            "anthropic-messages": ("ANTHROPIC_API_KEY",),
            "google-generative-ai": ("GEMINI_API_KEY", "GOOGLE_API_KEY"),
        }
        for env_name in fallback_map.get(protocol, ()):
            val = (os.environ.get(env_name) or "").strip()
            if val and not _is_placeholder_key(val):
                return val, "env"

        return "", "none"

    def resolve_effective(self) -> dict[str, Any]:
        with self._lock:
            raw = self._read_raw()
            preset = str(raw.get("preset") or "deepseek").strip() or "deepseek"
            if preset not in _PRESET_MAP:
                preset = "custom"
            preset_def = _PRESET_MAP[preset]

            raw_protocol = raw.get("protocol")
            if raw_protocol is not None and str(raw_protocol).strip():
                protocol = str(raw_protocol).strip()
            else:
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
                if not api_key and (preset == "ollama" or (preset == "custom" and _is_local_url(base_url))):
                    api_key = ""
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

    def config_fingerprint(self) -> tuple[Any, ...]:
        """Return an immutable snapshot key that changes on API updates or external file edits."""
        with self._lock:
            eff = self.resolve_effective()
            return (
                self._version,
                self._file_mtime_ns(),
                eff["preset"],
                eff["protocol"],
                eff["base_url"],
                eff["model"],
                eff["api_key"],
                eff["key_source"],
            )

    def resolve_effective_with_fingerprint(self) -> tuple[dict[str, Any], tuple[Any, ...]]:
        """Atomically read both effective config and its cache fingerprint."""
        with self._lock:
            eff = self.resolve_effective()
            fp = (
                self._version,
                self._file_mtime_ns(),
                eff["preset"],
                eff["protocol"],
                eff["base_url"],
                eff["model"],
                eff["api_key"],
                eff["key_source"],
            )
            return eff, fp

    def get_public_settings(self) -> dict[str, Any]:
        eff = self.resolve_effective()
        return {
            "preset": eff["preset"],
            "protocol": eff["protocol"],
            "baseUrl": eff["base_url"],
            "model": eff["model"],
            "hasApiKey": bool(eff["api_key"]) or eff["key_source"] == "local",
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
                raise LlmSettingsError(
                    f"不支持的接口协议：{next_protocol}",
                    code="LLM_PROTOCOL_UNSUPPORTED",
                )

            next_base_url = (
                base_url.strip()
                if base_url is not None
                else str(raw.get("base_url") if "base_url" in raw else preset_def["baseUrl"]).strip()
            )
            if next_base_url:
                next_base_url = validate_base_url(next_base_url, preset=next_preset, resolve_dns=False)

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
            self._version += 1

        pub = self.get_public_settings()
        logger.info(
            "llm_config_saved preset=%s protocol=%s has_key=%s key_source=%s version=%d",
            pub["preset"],
            pub["protocol"],
            pub["hasApiKey"],
            pub["keySource"],
            self._version,
        )
        return pub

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
        if eff_preset not in _PRESET_MAP:
            eff_preset = "custom"
        eff_protocol = (protocol or eff["protocol"] or "deepseek-official").strip()
        if eff_protocol not in _SUPPORTED_PROTOCOLS:
            raise LlmSettingsError(
                f"不支持的接口协议：{eff_protocol}",
                code="LLM_PROTOCOL_UNSUPPORTED",
            )

        explicit_base = base_url.strip() if base_url is not None else ""
        if explicit_base:
            eff_base = explicit_base.rstrip("/")
        else:
            eff_base = (eff["base_url"] or "").strip().rstrip("/")
            if not eff_base:
                eff_base = _PRESET_MAP.get(eff_preset, {}).get("baseUrl", "").rstrip("/")

        if not eff_base:
            raise LlmSettingsError("请先填写 API Base URL。", code="LLM_BASE_URL_BLOCKED")

        # Validate scheme + IP literal + DNS SSRF rules before any outbound request
        eff_base = validate_base_url(eff_base, preset=eff_preset, resolve_dns=True)

        # Cross-origin key reuse guard: if caller supplies a baseUrl whose origin differs
        # from the saved baseUrl, NEVER reuse the saved or env API key.
        req_key = (api_key or "").strip()
        base_changed = False
        if explicit_base:
            req_origin = _origin(eff_base)
            saved_origin = _origin(eff["base_url"])
            if req_origin != saved_origin:
                base_changed = True

        is_keyless_ollama = eff_preset == "ollama" and _is_local_url(eff_base)
        if base_changed and not req_key:
            if is_keyless_ollama:
                eff_key = ""
            else:
                logger.warning("security_guard_triggered guard=key_origin http_status=400")
                raise LlmSettingsError(
                    "接口地址已变更，为保护密钥安全不会复用原 Key，请填写新地址对应的 API Key 后重试。",
                    code="LLM_API_KEY_REQUIRED_FOR_NEW_BASE",
                )
        elif req_key:
            eff_key = req_key
        elif is_keyless_ollama:
            eff_key = ""
        else:
            eff_key = eff["api_key"]

        if not eff_key and not (is_keyless_ollama or (eff_preset == "custom" and _is_local_url(eff_base) and not base_changed)):
            raise LlmSettingsError(
                "尚未配置模型 API Key，请先填写 API Key 后重试。",
                code="LLM_NOT_CONFIGURED",
            )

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
                url = f"{root}/v1beta/models"
                headers = {"Accept": "application/json"}
                if eff_key:
                    headers["x-goog-api-key"] = eff_key
                status, data, raw_text = _http_get_json(url, headers)
                source_url = url
            else:
                url = f"{eff_base}/models"
                headers = {"Accept": "application/json"}
                if eff_key:
                    headers["Authorization"] = f"Bearer {eff_key}"
                status, data, raw_text = _http_get_json(url, headers)
                source_url = url
                if status == 404 and not eff_base.endswith("/v1"):
                    alt_url = f"{eff_base}/v1/models"
                    status, data, raw_text = _http_get_json(alt_url, headers)
                    source_url = alt_url
        except LlmSettingsError:
            raise
        except Exception as exc:
            raise LlmSettingsError(
                f"连接模型接口失败：{_sanitize_error(str(exc), eff_key)}",
                code="LLM_REMOTE_ERROR",
            ) from exc

        if 300 <= status < 400:
            logger.warning("security_guard_triggered guard=ssrf http_status=400 reason=redirect_%d", status)
            raise LlmSettingsError(
                "接口地址格式无效或命中安全拦截规则（已拒绝重定向）。",
                code="LLM_BASE_URL_BLOCKED",
            )
        if status in (401, 403):
            raise LlmSettingsError(
                "API Key 鉴权失败（HTTP %d），请检查 Key 是否正确且有权限。" % status,
                code="LLM_AUTH_FAILED",
            )
        if status == 404:
            raise LlmSettingsError(
                "未找到模型列表接口（HTTP 404），请检查 API Base URL（通常需包含 /v1）。",
                code="LLM_REMOTE_NOT_FOUND",
            )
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
            raise LlmSettingsError(
                f"获取模型列表失败（HTTP {status}）：{_sanitize_error(err_detail, eff_key)}",
                code="LLM_REMOTE_ERROR",
            )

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
            raise LlmSettingsError(
                "接口已响应，但未返回可用模型列表，你也可以直接在下方手动输入模型名。",
                code="LLM_MODELS_EMPTY",
            )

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
