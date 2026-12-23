"""知识系统接口层（知识系统设计方案 §4）。

里程碑 1 仅落地接口 + 最薄 stub 实现（阶段 0）。
真正的装配 / 提取 / 一致性能力在后续里程碑逐步实现。
"""

from .store import (
    Answer,
    ChapterIntent,
    ExtractResult,
    Issue,
    KnowledgeStore,
    RealKnowledgeStore,
    StubKnowledgeStore,
    WritingContext,
)

__all__ = [
    "KnowledgeStore",
    "StubKnowledgeStore",
    "RealKnowledgeStore",
    "ChapterIntent",
    "WritingContext",
    "ExtractResult",
    "Answer",
    "Issue",
]
