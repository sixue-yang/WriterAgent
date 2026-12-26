"""基于 LangChain 的真实 LLM 客户端。

借鉴 ``novel_agent/llm/base.py`` 的 ``create_llm`` / ``response_from_langchain``，
独立实现（不 import novel_agent）。

- 同步 ``chat``（``.invoke``），里程碑 1 用。
- 通过 ``bind`` 支持 per-call 的 temperature / max_tokens 覆盖。
- provider=claude → ChatAnthropic；其余 → ChatOpenAI（覆盖任意 OpenAI 兼容端点）。
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

from .base import ChatMessage, LLMResponse
from .config import LLMProfile


def _to_langchain_messages(messages: list[ChatMessage]) -> list:
    """将内部 ChatMessage 列表转为 LangChain 消息对象。"""
    from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

    out: list = []
    for m in messages:
        role = m["role"]
        content = m["content"]
        if role == "system":
            out.append(SystemMessage(content=content))
        elif role == "assistant":
            out.append(AIMessage(content=content))
        else:
            out.append(HumanMessage(content=content))
    return out


def _to_text(content: Any) -> str:
    """将 LangChain 多形态 content 归一化为纯文本。"""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "".join(parts)
    return str(content or "")


def _to_usage(response: Any) -> dict[str, int]:
    usage = getattr(response, "usage_metadata", None) or {}
    if not isinstance(usage, dict):
        return {}
    normalized: dict[str, int] = {}
    for key in ("input_tokens", "output_tokens", "total_tokens"):
        value = usage.get(key)
        if isinstance(value, int):
            normalized[key] = value
    return normalized


def _build_langchain_llm(profile: LLMProfile, *, api_key: str | None = None):
    """根据 profile 构造 LangChain BaseChatModel。"""
    resolved_key = (api_key if api_key is not None else profile.api_key).strip()
    common = {
        "max_tokens": profile.max_tokens,
        "temperature": profile.temperature,
    }
    if profile.provider in ("claude", "anthropic", "anthropic-messages"):
        from langchain_anthropic import ChatAnthropic

        params: dict[str, Any] = {
            "model": profile.resolved_model,
            "anthropic_api_key": resolved_key,
            **common,
        }
        if profile.base_url:
            params["base_url"] = profile.base_url
        return ChatAnthropic(**params)

    from langchain_openai import ChatOpenAI

    params = {
        "model": profile.resolved_model,
        "api_key": resolved_key,
        **common,
    }
    if profile.base_url:
        params["base_url"] = profile.base_url
    return ChatOpenAI(**params)


class LangChainLLMClient:
    """真实 LLM 客户端（LangChain 实现）。"""

    def __init__(self, profile: LLMProfile, *, api_key: str | None = None) -> None:
        self.profile = profile
        self._llm = _build_langchain_llm(profile, api_key=api_key)

    @property
    def is_real(self) -> bool:
        return True

    @property
    def is_stub(self) -> bool:
        return False

    def require_configured(self) -> None:
        return None

    def chat(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        lc_msgs = _to_langchain_messages(messages)
        llm = self._llm
        overrides: dict[str, Any] = {}
        if temperature is not None:
            overrides["temperature"] = temperature
        if max_tokens is not None:
            overrides["max_tokens"] = max_tokens
        runnable = llm.bind(**overrides) if overrides else llm
        invoke_kwargs: dict[str, Any] = {}
        if timeout is not None:
            invoke_kwargs["timeout"] = timeout
        result = runnable.invoke(lc_msgs, **invoke_kwargs)
        response_metadata = getattr(result, "response_metadata", {}) or {}
        return LLMResponse(
            text=_to_text(getattr(result, "content", "")),
            usage=_to_usage(result),
            model=str(response_metadata.get("model", "") or ""),
            finish_reason=str(response_metadata.get("finish_reason", "") or ""),
            raw=result,
        )

    async def achat(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        """异步 ``chat``：把阻塞的 ``.invoke`` 丢到工作线程，避免占住事件循环。

        async SSE 生成器（PhaseGraph / IntakeGraph）必须走这里；直接调 ``chat``
        会让单个用户的生成把整个服务的事件循环阻塞几十秒。
        """
        import asyncio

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
        """同步流式：迭代 LangChain ``BaseChatModel.stream``，逐块 yield 文本 delta。"""
        lc_msgs = _to_langchain_messages(messages)
        llm = self._llm
        overrides: dict[str, Any] = {}
        if temperature is not None:
            overrides["temperature"] = temperature
        if max_tokens is not None:
            overrides["max_tokens"] = max_tokens
        runnable = llm.bind(**overrides) if overrides else llm
        stream_kwargs: dict[str, Any] = {}
        if timeout is not None:
            stream_kwargs["timeout"] = timeout
        for chunk in runnable.stream(lc_msgs, **stream_kwargs):
            text = _to_text(getattr(chunk, "content", ""))
            if text:
                yield text

    def chat_with_tools(
        self,
        messages: list[ChatMessage],
        tools: list[dict[str, Any]],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        """带 tool calling 的同步调用：bind_tools 后 invoke，解析模型请求的 tool_calls。

        不支持 bind_tools 的 provider 会降级为纯文本（tool_calls 为空）。
        """
        import json as _json

        lc_msgs = _to_langchain_messages(messages)
        llm = self._llm
        overrides: dict[str, Any] = {}
        if temperature is not None:
            overrides["temperature"] = temperature
        if max_tokens is not None:
            overrides["max_tokens"] = max_tokens
        try:
            runnable = llm.bind_tools(tools) if hasattr(llm, "bind_tools") else llm
        except Exception:
            runnable = llm
        if overrides:
            runnable = runnable.bind(**overrides)
        invoke_kwargs: dict[str, Any] = {}
        if timeout is not None:
            invoke_kwargs["timeout"] = timeout
        result = runnable.invoke(lc_msgs, **invoke_kwargs)
        response_metadata = getattr(result, "response_metadata", {}) or {}

        # 解析 tool_calls，兼容 LangChain AIMessage.tool_calls 与 additional_kwargs 两种形态
        calls: list[dict[str, Any]] = []
        raw_calls = getattr(result, "tool_calls", None) or []
        for tc in raw_calls:
            name = tc.get("name") if isinstance(tc, dict) else getattr(tc, "name", None)
            args = tc.get("args") if isinstance(tc, dict) else getattr(tc, "args", None)
            if name:
                calls.append({"name": name, "args": dict(args or {})})
        if not calls:
            additional = getattr(result, "additional_kwargs", {}) or {}
            for tc in additional.get("tool_calls", []) or []:
                fn = (tc.get("function") or {}) if isinstance(tc, dict) else {}
                name = fn.get("name")
                args_raw = fn.get("arguments")
                try:
                    args = _json.loads(args_raw) if isinstance(args_raw, str) else (args_raw or {})
                except Exception:
                    args = {}
                if name:
                    calls.append({"name": name, "args": dict(args)})

        return LLMResponse(
            text=_to_text(getattr(result, "content", "")),
            usage=_to_usage(result),
            model=str(response_metadata.get("model", "") or ""),
            finish_reason=str(response_metadata.get("finish_reason", "") or ""),
            tool_calls=calls,
            raw=result,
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
        """真流式 + tool calling：逐 token yield 文本 delta；流末从累加消息读 tool_calls。

        实现：``bind_tools`` 后 ``.stream``，每个 chunk 是 AIMessageChunk；
        用 ``+`` 累加成完整消息，流结束后从累加消息解析 tool_calls（兼容
        ``AIMessage.tool_calls`` 与 ``additional_kwargs.tool_calls`` 两种形态）。
        失败抛异常，由上层 catch（不再静默吞错）。
        """
        import json as _json

        lc_msgs = _to_langchain_messages(messages)
        llm = self._llm
        overrides: dict[str, Any] = {}
        if temperature is not None:
            overrides["temperature"] = temperature
        if max_tokens is not None:
            overrides["max_tokens"] = max_tokens
        try:
            runnable = llm.bind_tools(tools) if hasattr(llm, "bind_tools") else llm
        except Exception:
            runnable = llm
        if overrides:
            runnable = runnable.bind(**overrides)
        stream_kwargs: dict[str, Any] = {}
        if timeout is not None:
            stream_kwargs["timeout"] = timeout

        gathered: Any = None
        for chunk in runnable.stream(lc_msgs, **stream_kwargs):
            # AIMessageChunk 支持 + 拼接，累加成完整消息以便流末读 tool_calls
            gathered = chunk if gathered is None else (gathered + chunk)
            text = _to_text(getattr(chunk, "content", ""))
            if text:
                yield {"kind": "delta", "text": text}

        # 流末：从累加消息解析 tool_calls（与 chat_with_tools 同逻辑，兼容两种形态）
        calls: list[dict[str, Any]] = []
        if gathered is not None:
            raw_calls = getattr(gathered, "tool_calls", None) or []
            for tc in raw_calls:
                name = tc.get("name") if isinstance(tc, dict) else getattr(tc, "name", None)
                args = tc.get("args") if isinstance(tc, dict) else getattr(tc, "args", None)
                if name:
                    calls.append({"name": name, "args": dict(args or {})})
            if not calls:
                additional = getattr(gathered, "additional_kwargs", {}) or {}
                for tc in additional.get("tool_calls", []) or []:
                    fn = (tc.get("function") or {}) if isinstance(tc, dict) else {}
                    name = fn.get("name")
                    args_raw = fn.get("arguments")
                    try:
                        args = _json.loads(args_raw) if isinstance(args_raw, str) else (args_raw or {})
                    except Exception:
                        args = {}
                    if name:
                        calls.append({"name": name, "args": dict(args)})
        if calls:
            yield {"kind": "tool_calls", "calls": calls}
