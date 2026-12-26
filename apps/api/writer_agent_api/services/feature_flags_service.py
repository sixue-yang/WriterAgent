"""Local persistent Feature Flags & guardrail threshold service (v1.3 M3-5 / RFC §2.3).

Stores flags atomically in ``<runtime_root>/feature_flags.json`` with thread-safe
``RLock`` + ``mtime_ns`` hot-reload so updates take effect immediately across all
services without restarting the API server.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import uuid
from pathlib import Path
from typing import Any

from ..schemas import FeatureFlagsResponse, FeatureFlagsUpdateRequest
from .workspace_service import DomainError

logger = logging.getLogger(__name__)


class FeatureDisabledError(DomainError):
    status_code: int = 403
    code: str = "FEATURE_DISABLED"

    def __init__(
        self,
        detail: str = "该功能已在设置中被关闭，如需使用请前往「功能开关与护栏」开启。",
        *,
        flag_key: str | None = None,
    ) -> None:
        extra: dict[str, Any] = {}
        if flag_key:
            extra["flagKey"] = flag_key
        super().__init__(detail, extra=extra)


DEFAULT_FEATURE_FLAGS: dict[str, Any] = {
    "autoMemorySync": True,
    "wordCountDropGuard": True,
    "wordCountDropThresholdPct": 40,
    "llmDeepExtraction": True,
    "plagiarismGuard": True,
    "plagiarismAutoRewrite": True,
    "plagiarismMaxConsecutiveChars": 12,
    "autoFollowCanvas": True,
    "editorReviewEnabled": True,
}

_BOOL_KEYS = frozenset({
    "autoMemorySync",
    "wordCountDropGuard",
    "llmDeepExtraction",
    "plagiarismGuard",
    "plagiarismAutoRewrite",
    "autoFollowCanvas",
    "editorReviewEnabled",
})

_SNAKE_TO_CAMEL = {
    "auto_memory_sync": "autoMemorySync",
    "word_count_drop_guard": "wordCountDropGuard",
    "word_count_drop_threshold_pct": "wordCountDropThresholdPct",
    "llm_deep_extraction": "llmDeepExtraction",
    "plagiarism_guard": "plagiarismGuard",
    "plagiarism_auto_rewrite": "plagiarismAutoRewrite",
    "plagiarism_max_consecutive_chars": "plagiarismMaxConsecutiveChars",
    "auto_follow_canvas": "autoFollowCanvas",
    "editor_review_enabled": "editorReviewEnabled",
}


def _env_bool(env_name: str, default: bool) -> bool:
    raw = os.environ.get(env_name)
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() not in ("0", "false", "off", "no")


def _env_defaults() -> dict[str, Any]:
    flags = dict(DEFAULT_FEATURE_FLAGS)
    flags["autoMemorySync"] = _env_bool("WRITER_ENABLE_AUTO_MEMORY_SYNC", True)
    flags["wordCountDropGuard"] = _env_bool("WRITER_ENABLE_WORD_COUNT_DROP_GUARD", True)
    flags["llmDeepExtraction"] = _env_bool("WRITER_ENABLE_LLM_DEEP_EXTRACTION", True)
    flags["plagiarismGuard"] = _env_bool("WRITER_ENABLE_PLAGIARISM_GUARD", True)
    flags["plagiarismAutoRewrite"] = _env_bool("WRITER_ENABLE_PLAGIARISM_AUTO_REWRITE", True)
    flags["autoFollowCanvas"] = _env_bool("WRITER_ENABLE_AUTO_FOLLOW_CANVAS", True)
    flags["editorReviewEnabled"] = _env_bool("WRITER_ENABLE_EDITOR_REVIEW", True)

    raw_drop = (os.environ.get("WRITER_WORD_COUNT_DROP_RATIO") or "").strip()
    if raw_drop:
        try:
            pct = int(round(float(raw_drop) * 100.0)) if float(raw_drop) <= 1.0 else int(round(float(raw_drop)))
            flags["wordCountDropThresholdPct"] = max(20, min(70, pct))
        except ValueError:
            pass
    raw_max_chars = (os.environ.get("WRITER_PLAGIARISM_MAX_CONSECUTIVE_CHARS") or "").strip()
    if raw_max_chars:
        try:
            flags["plagiarismMaxConsecutiveChars"] = max(8, min(20, int(raw_max_chars)))
        except ValueError:
            pass
    return flags


def _sanitize_flags(raw: dict[str, Any], base: dict[str, Any]) -> dict[str, Any]:
    merged = dict(base)
    for k, v in (raw or {}).items():
        key = _SNAKE_TO_CAMEL.get(k, k)
        if v is None:
            continue
        if key in _BOOL_KEYS:
            merged[key] = bool(v)
        elif key == "wordCountDropThresholdPct":
            val = int(v)
            if val < 20 or val > 70:
                raise DomainError(
                    "字数突降保护阈值需在 20%～70% 之间。",
                    code="VALIDATION_ERROR",
                    status_code=422,
                )
            merged[key] = val
        elif key == "plagiarismMaxConsecutiveChars":
            val = int(v)
            if val < 8 or val > 20:
                raise DomainError(
                    "防洗稿连续重合字数阈值需在 8～20 字之间。",
                    code="VALIDATION_ERROR",
                    status_code=422,
                )
            merged[key] = val
    return merged


class FeatureFlagsService:
    """Thread-safe atomic JSON store with mtime_ns + version hot-reload."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self._lock = threading.RLock()
        self._cached: dict[str, Any] | None = None
        self._cached_mtime_ns: int | None = None
        self._version: int = 0

    @property
    def version(self) -> int:
        with self._lock:
            return self._version

    def _current_mtime_ns(self) -> int | None:
        try:
            return self.path.stat().st_mtime_ns
        except OSError:
            return None

    def get_flags_dict(self) -> dict[str, Any]:
        with self._lock:
            mtime = self._current_mtime_ns()
            if mtime is None:
                return _env_defaults()
            if self._cached is not None and self._cached_mtime_ns == mtime:
                return dict(self._cached)
            base = _env_defaults()
            try:
                raw = json.loads(self.path.read_text(encoding="utf-8"))
                if not isinstance(raw, dict):
                    raw = {}
                merged = _sanitize_flags(raw, base)
            except Exception:
                logger.warning("Failed to read feature_flags.json; using defaults", exc_info=True)
                merged = base
            self._cached = dict(merged)
            self._cached_mtime_ns = mtime
            self._version += 1
            return dict(merged)

    def get_flags(self) -> FeatureFlagsResponse:
        return FeatureFlagsResponse.model_validate(self.get_flags_dict())

    def update_flags(self, patch: FeatureFlagsUpdateRequest | dict[str, Any]) -> FeatureFlagsResponse:
        if isinstance(patch, FeatureFlagsUpdateRequest):
            patch_dict = patch.model_dump(by_alias=True, exclude_none=True)
        else:
            patch_dict = {k: v for k, v in (patch or {}).items() if v is not None}

        with self._lock:
            current = self.get_flags_dict()
            updated = _sanitize_flags(patch_dict, current)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp_path = self.path.parent / f".{self.path.name}.{uuid.uuid4().hex[:8]}.tmp"
            payload = json.dumps(updated, ensure_ascii=False, indent=2) + "\n"
            try:
                tmp_path.write_text(payload, encoding="utf-8")
                tmp_path.replace(self.path)
            finally:
                if tmp_path.exists():
                    try:
                        tmp_path.unlink()
                    except OSError:
                        pass
            self._cached = dict(updated)
            self._cached_mtime_ns = self._current_mtime_ns()
            self._version += 1
            return FeatureFlagsResponse.model_validate(updated)

    def is_enabled(self, flag_key: str) -> bool:
        key = _SNAKE_TO_CAMEL.get(flag_key, flag_key)
        flags = self.get_flags_dict()
        return bool(flags.get(key, True))

    def require_enabled(self, flag_key: str, detail: str | None = None) -> None:
        key = _SNAKE_TO_CAMEL.get(flag_key, flag_key)
        if not self.is_enabled(key):
            raise FeatureDisabledError(
                detail or "该功能已在设置中被关闭，如需使用请前往「功能开关与护栏」开启。",
                flag_key=key,
            )

    def word_count_drop_guard_config(self) -> tuple[bool, int]:
        flags = self.get_flags_dict()
        return bool(flags["wordCountDropGuard"]), int(flags["wordCountDropThresholdPct"])

    def plagiarism_guard_config(self) -> tuple[bool, bool, int]:
        flags = self.get_flags_dict()
        return (
            bool(flags["plagiarismGuard"]),
            bool(flags["plagiarismAutoRewrite"]),
            int(flags["plagiarismMaxConsecutiveChars"]),
        )
