"""LLM 客户端抽象与基础类型。

- ``ChatMessage``：统一消息格式（与 LangChain 解耦的内部契约）。
- ``LLMResponse``：统一响应（文本 + 用量 + 元信息 + tool_calls），便于预算与审计。
- ``BaseLLMClient``：上层依赖的接口（Protocol），屏蔽 provider 差异。
- ``StubLLMClient``：测试 / 无 key 降级用的桩实现。
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any, Protocol, TypedDict


class ChatMessage(TypedDict):
    """统一消息结构。role ∈ {"system", "user", "assistant"}。"""

    role: str
    content: str


@dataclass
class LLMResponse:
    """LLM 响应（统一字段）。"""

    text: str
    usage: dict[str, int] = field(default_factory=dict)
    model: str = ""
    finish_reason: str = ""
    # tool_calls：模型请求的工具调用列表，每项形如 {"name": str, "args": dict}。
    # 由 chat_with_tools 填充；普通 chat/stream 保持空列表。
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    raw: Any = None

    @property
    def input_tokens(self) -> int:
        return int(self.usage.get("input_tokens", 0))

    @property
    def output_tokens(self) -> int:
        return int(self.usage.get("output_tokens", 0))


class BaseLLMClient(Protocol):
    """LLM 客户端抽象。上层 service 只认这个接口。"""

    @property
    def is_real(self) -> bool:
        """是否真实模型（False 表示 stub，便于上层决定是否降级）。"""
        ...

    def chat(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        """同步调用，一次性返回完整响应。失败应抛异常，由上层 catch 降级。"""
        ...

    async def achat(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        """异步调用，语义同 ``chat``。

        存在的原因：``chat`` 是阻塞的（LangChain ``.invoke``），在 async SSE 生成器里
        直接调用会占住事件循环，单个用户生成期间其他所有请求（含读接口）全部排队。
        实现方将阻塞调用放到工作线程，async 调用方必须用本方法而不是 ``chat``。
        """
        ...

    def stream(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> Iterator[str]:
        """同步流式：逐块 yield 文本 delta。失败应抛异常，由上层 catch 降级。"""
        ...

    def chat_with_tools(
        self,
        messages: list[ChatMessage],
        tools: list[dict[str, Any]],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        """带 tool calling 的同步调用。返回 LLMResponse，``tool_calls`` 为模型请求的工具调用。

        stub 或不支持 tool calling 的 provider 返回空 tool_calls，上层据此降级为纯文本。
        """
        ...

    def stream_with_tools(
        self,
        messages: list[ChatMessage],
        tools: list[dict[str, Any]],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> Iterator[dict[str, Any]]:
        """流式 + tool calling（聊天 Agent 化的真流式入口）。

        yield 事件 dict，两种 kind：
          - ``{"kind": "delta", "text": str}``：一个文本增量（0..N 次，逐 token）
          - ``{"kind": "tool_calls", "calls": [{"name": str, "args": dict}, ...]}``：
            流末的工具调用（0 或 1 次，必在所有 delta 之后）

        失败应抛异常，由上层 catch（不再静默吞错）。stub 返回纯文本 delta、无 tool_calls。
        """
        ...


class StubLLMClient:
    """桩客户端：测试 / 无 API key 时使用。

    返回固定结构。``is_real=False`` 让上层可据此走降级路径。
    """

    def __init__(self, reply: str = "[stub-llm] 未配置真实 LLM，已降级。") -> None:
        self._reply = reply

    @property
    def is_real(self) -> bool:
        return False

    def chat(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        return LLMResponse(text=self._reply, model="stub", finish_reason="stub")

    async def achat(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        # 桩无阻塞 IO，直接同步返回即可（无需 to_thread）
        return self.chat(
            messages, temperature=temperature, max_tokens=max_tokens, timeout=timeout,
        )

    def stream(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> Iterator[str]:
        # 桩：一次性 yield 固定回复（保持与 chat 一致的降级行为）
        yield self._reply

    def chat_with_tools(
        self,
        messages: list[ChatMessage],
        tools: list[dict[str, Any]],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse:
        # 桩不执行工具调用，返回空 tool_calls，上层走纯文本降级
        return LLMResponse(text=self._reply, model="stub", finish_reason="stub", tool_calls=[])

    def stream_with_tools(
        self,
        messages: list[ChatMessage],
        tools: list[dict[str, Any]],
        *,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> Iterator[dict[str, Any]]:
        # 桩：一次性 yield 固定文本（无 tool_calls），保持与 chat 一致的降级行为
        yield {"kind": "delta", "text": self._reply}
