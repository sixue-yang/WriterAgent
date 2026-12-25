"""apps 产品的轻量 LLM 抽象层。

设计目标：
- 上层 service 只依赖 ``BaseLLMClient`` 抽象，底层实现可替换（接口隔离）。
- 统一由 ``DynamicLLMClient`` 从 ``LlmSettingsService`` 热解析生效配置，支持多协议路由与缓存失效。
- 同步/异步/流式接口统一，不再静默回退 ``StubLLMClient``。
"""

from .base import (
    BaseLLMClient,
    ChatMessage,
    LLMResponse,
    LlmError,
    LlmNotConfiguredError,
    LlmProtocolUnsupportedError,
    StubLLMClient,
    require_llm_configured,
)
from .config import (
    LLMProfile,
    default_profile_name,
    load_profiles,
    project_root,
)
from .dynamic_client import DynamicLLMClient, GeminiRestLLMClient
from .langchain_client import LangChainLLMClient

__all__ = [
    "BaseLLMClient",
    "ChatMessage",
    "LLMResponse",
    "LlmError",
    "LlmNotConfiguredError",
    "LlmProtocolUnsupportedError",
    "require_llm_configured",
    "StubLLMClient",
    "LLMProfile",
    "load_profiles",
    "default_profile_name",
    "project_root",
    "LangChainLLMClient",
    "GeminiRestLLMClient",
    "DynamicLLMClient",
]
