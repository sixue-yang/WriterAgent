"""In-process debounced async memory-sync queue (RFC §2.5, AC-17 / AC-18).

Decouples chapter save (PATCH/POST) from LLM-based chapter summary,
foreshadowing event, and character state extraction:
- ``schedule()`` returns in < 1 ms without blocking HTTP responses.
- Rapid edits to the same chapter within the debounce window collapse into one
  extraction task for the latest content hash.
- Hard anti-overwrite arbitration ensures unconfigured/stub/failed LLM runs
  NEVER wipe or overwrite existing summaries or foreshadowing events, and never
  downgrade fresh DSH-authored summaries for the same content hash.
"""

from __future__ import annotations

import asyncio
import logging
import os
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, Literal

from ..knowledge.store import apply_character_state_changes
from ..llm import BaseLLMClient, LlmNotConfiguredError
from .summary_service import ChapterSummarizer, compute_content_hash
from .workspace_service import WorkspaceService, now_iso

logger = logging.getLogger(__name__)

MemorySyncStatus = Literal[
    "idle",
    "pending",
    "syncing",
    "synced",
    "failed",
    "skipped_unconfigured",
]


@dataclass
class MemorySyncRecord:
    project_id: str
    chapter_id: str
    status: MemorySyncStatus = "idle"
    content_hash: str = ""
    queued_at: str = ""
    updated_at: str = ""
    error: str | None = None


def _resolve_debounce_seconds(default: float = 10.0) -> float | None:
    """Resolve debounce window in seconds, or None if auto-sync is explicitly disabled."""
    if os.environ.get("WRITER_ENABLE_AUTO_MEMORY_SYNC", "1").strip().lower() in ("0", "false", "off", "no"):
        return None
    for env_name in ("WRITER_MEMORY_SYNC_DEBOUNCE_SEC", "WRITER_MEMORY_DEBOUNCE_SEC"):
        raw = (os.environ.get(env_name) or "").strip()
        if raw:
            try:
                val = float(raw)
                if val < 0:
                    return None
                return val
            except ValueError:
                continue
    return default


class MemorySyncService:
    """Per-chapter debounced async background memory extraction coordinator."""

    def __init__(
        self,
        workspace: WorkspaceService,
        summarizer: ChapterSummarizer,
        llm: BaseLLMClient | None = None,
        *,
        debounce_sec: float | None = None,
        feature_flags: Any = None,
    ) -> None:
        self._ws = workspace
        self._summarizer = summarizer
        self._llm = llm
        self._explicit_debounce = debounce_sec
        self._feature_flags = feature_flags
        self._guard = threading.RLock()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._records: dict[tuple[str, str], MemorySyncRecord] = {}
        self._timers: dict[tuple[str, str], asyncio.TimerHandle] = {}
        self._tasks: dict[tuple[str, str], asyncio.Task[None]] = {}
        self._chapter_locks: dict[tuple[str, str], asyncio.Lock] = {}
        self._suppressed_projects: set[str] = set()

    @contextmanager
    def suppress_project(self, project_id: str):
        """Temporarily suppress background auto memory sync for a project (e.g. bulk .txt import)."""
        with self._guard:
            self._suppressed_projects.add(project_id)
        try:
            yield
        finally:
            with self._guard:
                self._suppressed_projects.discard(project_id)

    def _debounce_window(self) -> float | None:
        if self._explicit_debounce is not None:
            return None if self._explicit_debounce < 0 else self._explicit_debounce
        return _resolve_debounce_seconds(10.0)

    def attach_loop(self, loop: asyncio.AbstractEventLoop | None) -> None:
        """Bind the running FastAPI event loop during lifespan startup."""
        with self._guard:
            self._loop = loop

    def _active_loop(self) -> asyncio.AbstractEventLoop | None:
        with self._guard:
            loop = self._loop
        if loop is not None and not loop.is_closed():
            return loop
        try:
            running = asyncio.get_running_loop()
            with self._guard:
                self._loop = running
            return running
        except RuntimeError:
            return None

    def get_status(self, project_id: str, chapter_id: str) -> MemorySyncRecord:
        key = (project_id, chapter_id)
        with self._guard:
            rec = self._records.get(key)
            if rec is not None:
                return MemorySyncRecord(
                    project_id=rec.project_id,
                    chapter_id=rec.chapter_id,
                    status=rec.status,
                    content_hash=rec.content_hash,
                    queued_at=rec.queued_at,
                    updated_at=rec.updated_at,
                    error=rec.error,
                )
        return MemorySyncRecord(project_id=project_id, chapter_id=chapter_id, status="idle")

    def schedule(
        self,
        project_id: str,
        chapter_id: str,
        content: str,
        *,
        source: str = "manual",
    ) -> MemorySyncRecord:
        """Queue or debounce a chapter memory sync task (< 1 ms, never blocks HTTP).

        Hard anti-token-storm guard (PMO Ruling #4 / OPS §6.1): bulk import paths
        (``source in ("import", "bulk_import")`` or suppressed projects) are always skipped.
        """
        if source in ("import", "bulk_import"):
            return self.get_status(project_id, chapter_id)
        with self._guard:
            if project_id in self._suppressed_projects:
                return self.get_status(project_id, chapter_id)
        if not (content or "").strip():
            return self.get_status(project_id, chapter_id)

        if self._feature_flags is not None and not self._feature_flags.is_enabled("autoMemorySync"):
            return self.get_status(project_id, chapter_id)

        debounce_sec = self._debounce_window()
        if debounce_sec is None:
            return self.get_status(project_id, chapter_id)

        content_hash = compute_content_hash(content)
        now = now_iso()
        key = (project_id, chapter_id)
        record = MemorySyncRecord(
            project_id=project_id,
            chapter_id=chapter_id,
            status="pending",
            content_hash=content_hash,
            queued_at=now,
            updated_at=now,
            error=None,
        )
        with self._guard:
            self._records[key] = record

        loop = self._active_loop()
        if loop is not None:
            try:
                loop.call_soon_threadsafe(self._arm_timer_on_loop, key, content_hash, debounce_sec)
            except RuntimeError:
                logger.debug("Event loop closed while scheduling memory sync for %s/%s", project_id, chapter_id)
        return record

    def _arm_timer_on_loop(self, key: tuple[str, str], content_hash: str, debounce_sec: float) -> None:
        with self._guard:
            old_timer = self._timers.pop(key, None)
            if old_timer is not None:
                old_timer.cancel()
            loop = self._loop
            if loop is None or loop.is_closed():
                return
            handle = loop.call_later(
                max(0.0, debounce_sec),
                self._trigger_task_on_loop,
                key,
                content_hash,
            )
            self._timers[key] = handle

    def _trigger_task_on_loop(self, key: tuple[str, str], content_hash: str) -> None:
        with self._guard:
            self._timers.pop(key, None)
            rec = self._records.get(key)
            if rec is None or rec.content_hash != content_hash:
                return
            loop = self._loop
            if loop is None or loop.is_closed():
                return
            task = loop.create_task(self._run_sync(key[0], key[1], content_hash))
            self._tasks[key] = task

            def _cleanup(_t: asyncio.Task[None]) -> None:
                with self._guard:
                    if self._tasks.get(key) is _t:
                        self._tasks.pop(key, None)

            task.add_done_callback(_cleanup)

    def _get_chapter_lock(self, key: tuple[str, str]) -> asyncio.Lock:
        with self._guard:
            lock = self._chapter_locks.get(key)
            if lock is None:
                lock = asyncio.Lock()
                self._chapter_locks[key] = lock
            return lock

    def _set_status(
        self,
        key: tuple[str, str],
        *,
        status: MemorySyncStatus,
        content_hash: str,
        error: str | None = None,
    ) -> None:
        with self._guard:
            rec = self._records.get(key)
            if rec is None:
                rec = MemorySyncRecord(
                    project_id=key[0],
                    chapter_id=key[1],
                    content_hash=content_hash,
                    queued_at=now_iso(),
                )
                self._records[key] = rec
            if rec.content_hash and rec.content_hash != content_hash:
                return
            rec.status = status
            rec.updated_at = now_iso()
            rec.error = error

    async def run_now(self, project_id: str, chapter_id: str, content: str | None = None) -> MemorySyncRecord:
        """Execute a single chapter memory sync immediately (used by tests & explicit triggers)."""
        if content is None:
            ch = self._ws.get_chapter(project_id, chapter_id)
            content = ch.content or ""
        content_hash = compute_content_hash(content)
        key = (project_id, chapter_id)
        with self._guard:
            self._records[key] = MemorySyncRecord(
                project_id=project_id,
                chapter_id=chapter_id,
                status="pending",
                content_hash=content_hash,
                queued_at=now_iso(),
                updated_at=now_iso(),
                error=None,
            )
        await self._run_sync(project_id, chapter_id, content_hash)
        return self.get_status(project_id, chapter_id)

    async def _run_sync(self, project_id: str, chapter_id: str, content_hash: str) -> None:
        key = (project_id, chapter_id)
        lock = self._get_chapter_lock(key)
        started = time.monotonic()
        async with lock:
            with self._guard:
                rec = self._records.get(key)
                if rec is None or rec.content_hash != content_hash:
                    return
                rec.status = "syncing"
                rec.updated_at = now_iso()
                rec.error = None

            # Arbitration Rule 1: unconfigured or stub LLM must never write/wipe DB
            if (
                self._llm is None
                or getattr(self._llm, "is_stub", False)
                or not getattr(self._llm, "is_real", False)
            ):
                self._set_status(
                    key,
                    status="skipped_unconfigured",
                    content_hash=content_hash,
                    error="未配置模型 API，已跳过自动摘要",
                )
                logger.warning(
                    "memory_sync_completed status=skipped_unconfigured project_id=%s chapter_id=%s latency_ms=%d",
                    project_id,
                    chapter_id,
                    int((time.monotonic() - started) * 1000),
                )
                return

            # Verify chapter still exists and matches target content hash
            try:
                chapter = self._ws.get_chapter(project_id, chapter_id)
            except KeyError:
                return
            if compute_content_hash(chapter.content or "") != content_hash:
                return

            # Arbitration Rule 4 (pre-check): keep DSH-authored summary for identical content
            existing = self._ws.get_chapter_summary(chapter_id, project_id=project_id)
            if (
                existing
                and existing.get("source") == "dsh"
                and existing.get("content_hash") == content_hash
            ):
                self._set_status(key, status="synced", content_hash=content_hash, error=None)
                logger.info(
                    "memory_sync_completed status=skipped_newer_dsh project_id=%s chapter_id=%s latency_ms=%d",
                    project_id,
                    chapter_id,
                    int((time.monotonic() - started) * 1000),
                )
                return

            # Arbitration Rule 2: call LLM-only summary path (no rule fallback!)
            try:
                result = await asyncio.to_thread(
                    self._summarizer.summarize_via_llm_only,
                    project_id,
                    chapter.title,
                    chapter.content or "",
                )
            except LlmNotConfiguredError as exc:
                self._set_status(
                    key,
                    status="skipped_unconfigured",
                    content_hash=content_hash,
                    error=exc.detail,
                )
                logger.warning(
                    "memory_sync_completed status=skipped_unconfigured project_id=%s chapter_id=%s code=%s",
                    project_id,
                    chapter_id,
                    exc.code,
                )
                return
            except Exception as exc:
                self._set_status(
                    key,
                    status="failed",
                    content_hash=content_hash,
                    error=f"后台记忆同步失败：{exc}",
                )
                logger.warning(
                    "memory_sync_completed status=failed project_id=%s chapter_id=%s latency_ms=%d",
                    project_id,
                    chapter_id,
                    int((time.monotonic() - started) * 1000),
                    exc_info=True,
                )
                return

            if not isinstance(result, dict) or not str(result.get("summary") or "").strip():
                self._set_status(
                    key,
                    status="failed",
                    content_hash=content_hash,
                    error="后台记忆同步失败，已保留上次摘要",
                )
                logger.warning(
                    "memory_sync_completed status=failed project_id=%s chapter_id=%s reason=empty_or_invalid_llm_output",
                    project_id,
                    chapter_id,
                )
                return

            # Arbitration Rule 3 (post-LLM hash check): drop stale result if chapter deleted or edited again
            try:
                latest = self._ws.get_chapter(project_id, chapter_id)
            except KeyError:
                return
            if compute_content_hash(latest.content or "") != content_hash:
                return

            # Arbitration Rule 4 (post-LLM DSH check): do not overwrite DSH summary written during LLM call
            latest_summary = self._ws.get_chapter_summary(chapter_id, project_id=project_id)
            if (
                latest_summary
                and latest_summary.get("source") == "dsh"
                and latest_summary.get("content_hash") == content_hash
            ):
                self._set_status(key, status="synced", content_hash=content_hash, error=None)
                logger.info(
                    "memory_sync_completed status=skipped_newer_dsh project_id=%s chapter_id=%s latency_ms=%d",
                    project_id,
                    chapter_id,
                    int((time.monotonic() - started) * 1000),
                )
                return

            # Arbitration Rule 5: persist summary + valid foreshadowing events + character states
            try:
                self._ws.save_chapter_summary(
                    chapter_id,
                    project_id,
                    str(result["summary"]).strip(),
                    result.get("keyEvents") or [],
                    result.get("charactersPresent") or [],
                    result.get("foreshadowingProgress") or [],
                    len(latest.content or ""),
                    source="auto",
                    content_hash=content_hash,
                )

                raw_events = (
                    result.get("foreshadowingProgress")
                    or result.get("foreshadowing_progress")
                    or []
                )
                valid_events: list[dict] = []
                for fp in raw_events:
                    if not isinstance(fp, dict):
                        continue
                    action = str(fp.get("action") or "").strip().lower()
                    desc = (fp.get("description") or "").strip()
                    if action in ("planted", "advancing", "resolved") and desc:
                        valid_events.append(
                            {
                                "chapter_order": getattr(latest, "chapter_order", None),
                                "action": action,
                                "description": desc,
                                "foreshadow_id": fp.get("foreshadowId") or fp.get("foreshadow_id"),
                            }
                        )
                # Only replace foreshadowing events when valid events were extracted,
                # avoiding accidental wipe of existing DSH-authored foreshadowing events.
                if valid_events:
                    self._ws.replace_foreshadowing_events(
                        chapter_id,
                        project_id,
                        valid_events,
                        sync_to_ledger=True,
                    )

                raw_changes = (
                    result.get("characterStateChanges")
                    or result.get("character_state_changes")
                    or []
                )
                if raw_changes:
                    apply_character_state_changes(self._ws, project_id, chapter_id, raw_changes)

                self._set_status(key, status="synced", content_hash=content_hash, error=None)
                logger.info(
                    "memory_sync_completed status=synced project_id=%s chapter_id=%s latency_ms=%d",
                    project_id,
                    chapter_id,
                    int((time.monotonic() - started) * 1000),
                )
            except Exception as exc:
                self._set_status(
                    key,
                    status="failed",
                    content_hash=content_hash,
                    error=f"后台记忆写入失败：{exc}",
                )
                logger.warning(
                    "memory_sync_completed status=failed project_id=%s chapter_id=%s",
                    project_id,
                    chapter_id,
                    exc_info=True,
                )

    def _cancel_key_on_loop(self, key: tuple[str, str]) -> None:
        with self._guard:
            timer = self._timers.pop(key, None)
            task = self._tasks.pop(key, None)
        if timer is not None:
            timer.cancel()
        if task is not None and not task.done():
            task.cancel()

    def cancel_chapter(self, project_id: str, chapter_id: str) -> None:
        key = (project_id, chapter_id)
        with self._guard:
            self._records.pop(key, None)
            self._chapter_locks.pop(key, None)
            timer = self._timers.pop(key, None)
            task = self._tasks.pop(key, None)
            loop = self._loop
        if loop is not None and not loop.is_closed():
            try:
                if timer is not None:
                    loop.call_soon_threadsafe(timer.cancel)
                if task is not None and not task.done():
                    loop.call_soon_threadsafe(task.cancel)
            except RuntimeError:
                pass
        else:
            if timer is not None:
                timer.cancel()
            if task is not None and not task.done():
                task.cancel()

    def cancel_project(self, project_id: str) -> int:
        with self._guard:
            keys = [
                k
                for k in (set(self._records) | set(self._timers) | set(self._tasks))
                if k[0] == project_id
            ]
        for key in keys:
            self.cancel_chapter(key[0], key[1])
        return len(keys)

    async def shutdown(self) -> None:
        """Cancel all pending timers and in-flight tasks during FastAPI lifespan teardown."""
        with self._guard:
            timers = list(self._timers.values())
            self._timers.clear()
            tasks = list(self._tasks.values())
            self._tasks.clear()
            self._loop = None
        for timer in timers:
            timer.cancel()
        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
