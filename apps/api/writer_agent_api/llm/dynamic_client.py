"""Dynamic LLM client proxy and lightweight Google Gemini REST client.

Single source of truth for all backend AI services:
- Reads live config from ``LlmSettingsService`` and invalidates cached underlying
  clients automatically whenever ``config_fingerprint()`` changes (via API update
  or direct edit of ``llm_settings.json``).
- Honors ``WRITER_AGENT_LLM_MODE=stub|off|0`` for deterministic offline tests.
- Never silently degrades to ``StubLLMClient`` in real mode when unconfigured;
  raises ``LlmNotConfiguredError`` or ``LlmProtocolUnsupportedError`` instead.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
import urllib.parse
from collections.abc import Iterator
from typing import Any

import httpx

from ..services.llm_settings_service import (
    LlmSettingsService,
    SUPPORTED_PROTOCOLS,
    sanitize_secret_text,
)
from .base import (
    BaseLLMClient,
    ChatMessage,
    LLMResponse,
    LlmNotConfiguredError,
    LlmProtocolUnsupportedError,
    StubLLMClient,
)
from .config import LLMProfile
from .langchain_client import LangChainLLMClient

logger = logging.getLogger(__name__)


def _normalize_gemini_root(base_url: str) -> str:
    root = (base_url or "").strip().rstrip("/") or "https://generativelanguage.googleapis.com"
    if root.endswith("/v1beta"):
        root = root[:-7]
    return root


def _messages_to_gemini_payload(
    messages: list[ChatMessage],
    *,
    temperature: float | None = None,
    max_tokens: int | None = None,
) -> dict[str, Any]:
    system_parts: list[str] = []
    contents: list[dict[str, Any]] = []
    for m in messages:
        role = (m.get("role") or "user").strip().lower()
        text = str(m.get("content") or "")
        if role == "system":
            if text:
                system_parts.append(text)
            continue
        gemini_role = "model" if role == "assistant" else "user"
        contents.append({"role": gemini_role, "parts": [{"text": text}]})

    if not contents:
        contents.append({"role": "user", "parts": [{"text": "\n".join(system_parts) or "Hello"}]})
        system_parts = []

    payload: dict[str, Any] = {"contents": contents}
    if system_parts:
        payload["systemInstruction"] = {"parts": [{"text": "\n\n".join(system_parts)}]}

    gen_cfg: dict[str, Any] = {}
    if temperature is not None:
        gen_cfg["temperature"] = float(temperature)
    if max_tokens is not None:
        gen_cfg["maxOutputTokens"] = int(max_tokens)
    if gen_cfg:
        payload["generationConfig"] = gen_cfg
    return payload


def _parse_gemini_response(data: Any, default_model: str) -> LLMResponse:
    if not isinstance(data, dict):
        return LLMResponse(text="", model=default_model)
    candidates = data.get("candidates") or []
    text_parts: list[str] = []
    finish_reason = ""
    if isinstance(candidates, list) and candidates:
        first = candidates[0] if isinstance(candidates[0], dict) else {}
        finish_reason = str(first.get("finishReason") or "")
        content = first.get("content") if isinstance(first.get("content"), dict) else {}
        parts = content.get("parts") or []
        if isinstance(parts, list):
            for part in parts:
                if isinstance(part, dict) and isinstance(part.get("text"), str):
                    text_parts.append(part["text"])

    usage: dict[str, int] = {}
    um = data.get("usageMetadata")
    if isinstance(um, dict):
        if isinstance(um.get("promptTokenCount"), int):
            usage["input_tokens"] = um["promptTokenCount"]
        if isinstance(um.get("candidatesTokenCount"), int):
            usage["output_tokens"] = um["candidatesTokenCount"]
        if isinstance(um.get("totalTokenCount"), int):
            usage["total_tokens"] = um["totalTokenCount"]

    return LLMResponse(
        text="".join(text_parts),
        usage=usage,
        model=str(data.get("modelVersion") or default_model),
        finish_reason=finish_reason,
        raw=data,
    )


class GeminiRestLLMClient:
    """Lightweight Google Gemini REST client built on ``httpx`` (zero extra deps)."""

    def __init__(self, *, base_url: str, api_key: str, model: str) -> None:
        self.base_url = _normalize_gemini_root(base_url)
        self._api_key = (api_key or "").strip()
        self.model = (model or "").strip() or "gemini-2.5-flash"

    @property
    def is_real(self) -> bool:
        return True

    @property
    def is_stub(self) -> bool:
        return False

    def require_configured(self) -> None:
        return None

    def _endpoint(self, action: str) -> str:
        safe_model = urllib.parse.quote(self.model, safe="._-")
        return f"{self.base_url}/v1beta/models/{safe_model}:{action}"

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if self._api_key:
            headers["x-goog-api-key"] = self._api_key
        return headers

    def chat(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        url = self._endpoint("generateContent")
        payload = _messages_to_gemini_payload(messages, temperature=temperature, max_tokens=max_tokens)
        try:
            with httpx.Client(timeout=timeout or 60.0, follow_redirects=False) as client:
                resp = client.post(url, headers=self._headers(), json=payload)
        except Exception as exc:
            raise RuntimeError(f"Gemini 接口调用失败：{sanitize_secret_text(str(exc), self._api_key)}") from exc

        if resp.status_code >= 400:
            raise RuntimeError(
                f"Gemini 接口返回错误（HTTP {resp.status_code}）：{sanitize_secret_text(resp.text, self._api_key)}"
            )
        try:
            data = resp.json()
        except Exception as exc:
            raise RuntimeError("Gemini 接口返回了无效 JSON。") from exc
        return _parse_gemini_response(data, self.model)

    async def achat(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        return await asyncio.to_thread(
            self.chat,
            messages,
            temperature=temperature,
            max_tokens=max_tokens,
            timeout=timeout,
        )

    def stream(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> Iterator[str]:
        url = f"{self._endpoint('streamGenerateContent')}?alt=sse"
        payload = _messages_to_gemini_payload(messages, temperature=temperature, max_tokens=max_tokens)
        try:
            with httpx.Client(timeout=timeout or 90.0, follow_redirects=False) as client:
                with client.stream("POST", url, headers=self._headers(), json=payload) as resp:
                    if resp.status_code >= 400:
                        raw = resp.read().decode("utf-8", errors="replace")
                        raise RuntimeError(
                            f"Gemini 流式接口返回错误（HTTP {resp.status_code}）：{sanitize_secret_text(raw, self._api_key)}"
                        )
                    for line in resp.iter_lines():
                        if not line or not line.startswith("data:"):
                            continue
                        raw_json = line[5:].strip()
                        if not raw_json or raw_json == "[DONE]":
                            continue
                        try:
                            chunk_data = json.loads(raw_json)
                        except json.JSONDecodeError:
                            continue
                        parsed = _parse_gemini_response(chunk_data, self.model)
                        if parsed.text:
                            yield parsed.text
        except RuntimeError:
            raise
        except Exception as exc:
            raise RuntimeError(f"Gemini 流式调用失败：{sanitize_secret_text(str(exc), self._api_key)}") from exc

    def chat_with_tools(
        self,
        messages: list[ChatMessage],
        tools: list[dict[str, Any]],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        return self.chat(messages, temperature=temperature, max_tokens=max_tokens, timeout=timeout)

    def stream_with_tools(
        self,
        messages: list[ChatMessage],
        tools: list[dict[str, Any]],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> Iterator[dict[str, Any]]:
        for delta in self.stream(messages, temperature=temperature, max_tokens=max_tokens, timeout=timeout):
            if delta:
                yield {"kind": "delta", "text": delta}


def _build_client_for_config(cfg: dict[str, Any]) -> BaseLLMClient:
    protocol = str(cfg.get("protocol") or "").strip()
    base_url = str(cfg.get("base_url") or "").strip()
    model = str(cfg.get("model") or "").strip()
    api_key = str(cfg.get("api_key") or "").strip()
    key_source = str(cfg.get("key_source") or "none").strip()

    if protocol not in SUPPORTED_PROTOCOLS:
        raise LlmProtocolUnsupportedError(f"不支持的接口协议：{protocol}")

    if not api_key and key_source != "local":
        raise LlmNotConfiguredError()

    if protocol == "deepseek-official":
        profile = LLMProfile(
            provider="openai",
            model=model or "deepseek-chat",
            base_url=base_url or "https://api.deepseek.com/v1",
        )
        return LangChainLLMClient(profile, api_key=api_key)

    if protocol == "openai-completions":
        # OpenAI Python SDK requires a non-empty api_key string even for local Ollama
        effective_key = api_key or ("ollama" if key_source == "local" else "")
        profile = LLMProfile(
            provider="openai",
            model=model or "gpt-4o",
            base_url=base_url,
        )
        return LangChainLLMClient(profile, api_key=effective_key)

    if protocol == "anthropic-messages":
        profile = LLMProfile(
            provider="claude",
            model=model or "claude-sonnet-4-20250514",
            base_url=base_url,
        )
        return LangChainLLMClient(profile, api_key=api_key)

    if protocol == "google-generative-ai":
        return GeminiRestLLMClient(
            base_url=base_url or "https://generativelanguage.googleapis.com",
            api_key=api_key,
            model=model or "gemini-2.5-flash",
        )

    raise LlmProtocolUnsupportedError(f"不支持的接口协议：{protocol}")


class DynamicLLMClient:
    """Thread-safe proxy implementing ``BaseLLMClient`` backed by ``LlmSettingsService``."""

    def __init__(self, settings_service: LlmSettingsService) -> None:
        self._settings = settings_service
        self._lock = threading.RLock()
        self._cached_fingerprint: tuple[Any, ...] | None = None
        self._cached_client: BaseLLMClient | None = None
        self._stub = StubLLMClient()

    @staticmethod
    def _is_stub_env() -> bool:
        return os.environ.get("WRITER_AGENT_LLM_MODE", "").strip().lower() in ("stub", "off", "0")

    @property
    def is_stub(self) -> bool:
        return self._is_stub_env()

    @property
    def is_real(self) -> bool:
        if self._is_stub_env():
            return False
        eff = self._settings.resolve_effective()
        protocol = str(eff.get("protocol") or "").strip()
        if protocol not in SUPPORTED_PROTOCOLS:
            return False
        return bool(eff.get("api_key")) or eff.get("key_source") == "local"

    def invalidate(self) -> None:
        """Explicitly clear the cached underlying client."""
        with self._lock:
            self._cached_fingerprint = None
            self._cached_client = None

    def _resolve_client(self) -> BaseLLMClient:
        if self._is_stub_env():
            return self._stub
        eff, fp = self._settings.resolve_effective_with_fingerprint()
        protocol = str(eff.get("protocol") or "").strip()
        api_key = str(eff.get("api_key") or "").strip()
        key_source = str(eff.get("key_source") or "none").strip()

        if protocol not in SUPPORTED_PROTOCOLS:
            self.invalidate()
            raise LlmProtocolUnsupportedError(f"不支持的接口协议：{protocol}")
        if not api_key and key_source != "local":
            self.invalidate()
            raise LlmNotConfiguredError()

        with self._lock:
            if self._cached_fingerprint == fp and self._cached_client is not None:
                return self._cached_client
            client = _build_client_for_config(eff)
            self._cached_fingerprint = fp
            self._cached_client = client
            return client

    def require_configured(self) -> None:
        """Raise ``LlmNotConfiguredError`` / ``LlmProtocolUnsupportedError`` if not ready in real mode."""
        if self._is_stub_env():
            return None
        _ = self._resolve_client()
        return None

    def chat(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        client = self._resolve_client()
        return client.chat(messages, temperature=temperature, max_tokens=max_tokens, timeout=timeout)

    async def achat(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        client = self._resolve_client()
        return await client.achat(messages, temperature=temperature, max_tokens=max_tokens, timeout=timeout)

    def stream(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> Iterator[str]:
        client = self._resolve_client()
        return client.stream(messages, temperature=temperature, max_tokens=max_tokens, timeout=timeout)

    def chat_with_tools(
        self,
        messages: list[ChatMessage],
        tools: list[dict[str, Any]],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        client = self._resolve_client()
        return client.chat_with_tools(
            messages,
            tools,
            temperature=temperature,
            max_tokens=max_tokens,
            timeout=timeout,
        )

    def stream_with_tools(
        self,
        messages: list[ChatMessage],
        tools: list[dict[str, Any]],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> Iterator[dict[str, Any]]:
        client = self._resolve_client()
        return client.stream_with_tools(
            messages,
            tools,
            temperature=temperature,
            max_tokens=max_tokens,
            timeout=timeout,
        )
