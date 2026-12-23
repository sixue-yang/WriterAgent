"""apps 产品的轻量 LLM 抽象层。

设计目标：
- 上层 service 只依赖 ``BaseLLMClient`` 抽象，底层实现可替换（接口隔离）。
- 借鉴 ``novel_agent/llm`` 的设计（profile 路由、LangChain 封装），但不依赖 novel_agent。
- 同步起步（langchain ``.invoke``），未来可扩展 async / 流式。

里程碑 1 范围：诊断 / 修订 / 对话三处 service 通过本层接入真实 LLM。
"""

from .base import BaseLLMClient, ChatMessage, LLMResponse, StubLLMClient
from .config import (
    LLMProfile,
    default_profile_name,
    load_profiles,
    project_root,
)
from .langchain_client import LangChainLLMClient

__all__ = [
    "BaseLLMClient",
    "ChatMessage",
    "LLMResponse",
    "StubLLMClient",
    "LLMProfile",
    "load_profiles",
    "default_profile_name",
    "project_root",
    "LangChainLLMClient",
]
