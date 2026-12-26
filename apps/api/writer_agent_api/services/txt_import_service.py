"""Legacy Chinese web-novel .txt auto-split import service (v1.2 M2-4 / B-05 / AC-23).

Features:
- Deterministic encoding detection chain: UTF-16 BOM (LE/BE) -> UTF-8-SIG / UTF-8 -> GB18030
- Chinese web-novel volume & chapter heading recognizer with 4 hard dialogue anti-mis-split guardrails
- Short/notice (<50 chars or 上架感言/完本感言/请假条) & overlong (>20,000 chars) warnings
- Two-step preview (TTL 30min, max 20 cached entries) + single-transaction commit with P0 upward merge
- Hard anti-token-storm guarantee: NEVER invokes MemorySyncService or any LLM during bulk import
"""

from __future__ import annotations

import logging
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from ..schemas import (
    TxtImportCommitRequest,
    TxtImportPreviewChapter,
    TxtImportPreviewResponse,
    WorkspaceResponse,
)
from .workspace_service import DomainError, WorkspaceService, now_iso

logger = logging.getLogger(__name__)

MAX_IMPORT_CHAPTERS = 2000
PREVIEW_TTL_SECONDS = 30 * 60
PREVIEW_MAX_ENTRIES = 20
SHORT_CHAPTER_CHARS = 50
LONG_CHAPTER_CHARS = 20000
MAX_HEADING_LEN = 45

_QUOTE_STARTERS = frozenset({'“', '「', '『', '"', '‘', "'", '”', '」', '』'})
_FORBIDDEN_HEADING_ENDINGS = frozenset({'。', '，', ','})

_VOLUME_HEADING_RE = re.compile(
    r"^(?:"
    r"第[零一二三四五六七八九十百千万两0-9０-９]+卷(?:\s*[:：\-—·\.．、]?\s*.*)?|"
    r"卷[零一二三四五六七八九十百千0-9０-９]+(?:\s*[:：\-—·\.．、]?\s*.*)?|"
    r"Volume\s+\d+(?:\s*[:：\-—\.]?\s*.*)?"
    r")$",
    re.IGNORECASE,
)

_CHAPTER_HEADING_RE = re.compile(
    r"^(?:"
    r"(?:正文\s+)?第[零一二三四五六七八九十百千万两0-9０-９]+[章回节话幕集](?:\s*[:：\-—·\.．、]?\s*.*)?|"
    r"[0-9０-９]{1,4}(?:\s+|[、\.．\-—:：]\s*)\S.*|"
    r"Chapter\s+\d+(?:\s*[:：\-—\.]?\s*.*)?|"
    r"(?:序章|楔子|引子|终章|尾声|后记|番外.*|上架感言|完本感言|完结感言|请假条|作者的话|感言)(?:\s*[:：\-—·]?\s*.*)?"
    r")$",
    re.IGNORECASE,
)

_NOTICE_TITLE_RE = re.compile(
    r"(上架感言|完本感言|完结感言|请假条|作者的话|作品相关|内容简介|本书简介|目录|感言)"
)


# ─── Structured Import Exceptions (RFC v1.1.0 §3.1) ──────────────────────────


class TxtImportError(DomainError):
    """Base exception for legacy .txt import errors."""


class ImportEncodingUnsupportedError(TxtImportError):
    status_code: int = 400
    code: str = "IMPORT_ENCODING_UNSUPPORTED"

    def __init__(self, detail: str = "无法识别该文本文件的字符编码，请另存为 UTF-8 格式后重试。") -> None:
        super().__init__(detail)


class ImportEmptyFileError(TxtImportError):
    status_code: int = 400
    code: str = "IMPORT_EMPTY_FILE"

    def __init__(self, detail: str = "文件内容为空，未识别到可导入的章节正文。") -> None:
        super().__init__(detail)


class ImportChapterLimitExceededError(TxtImportError):
    status_code: int = 400
    code: str = "IMPORT_CHAPTER_LIMIT_EXCEEDED"

    def __init__(self, detail: str = "单次导入超过 2000 章上限，请按分卷拆分后分批导入。") -> None:
        super().__init__(detail)


class ImportPreviewExpiredError(TxtImportError):
    status_code: int = 404
    code: str = "IMPORT_PREVIEW_EXPIRED"

    def __init__(self, detail: str = "导入预览已过期，请重新上传文件生成预览。") -> None:
        super().__init__(detail)


# ─── Encoding Detection & Heading Parser ─────────────────────────────────────


def decode_txt_bytes(raw_bytes: bytes) -> tuple[str, str]:
    """Decode raw .txt bytes via UTF-16 BOM -> UTF-8-SIG/UTF-8 -> GB18030 chain (B-05)."""
    if not raw_bytes:
        raise ImportEmptyFileError()

    if raw_bytes.startswith(b"\xff\xfe"):
        try:
            return raw_bytes.decode("utf-16"), "utf-16-le"
        except UnicodeDecodeError as exc:
            raise ImportEncodingUnsupportedError() from exc
    if raw_bytes.startswith(b"\xfe\xff"):
        try:
            return raw_bytes.decode("utf-16"), "utf-16-be"
        except UnicodeDecodeError as exc:
            raise ImportEncodingUnsupportedError() from exc
    if raw_bytes.startswith(b"\xef\xbb\xbf"):
        try:
            return raw_bytes.decode("utf-8-sig"), "utf-8-sig"
        except UnicodeDecodeError as exc:
            raise ImportEncodingUnsupportedError() from exc

    for enc in ("utf-8", "gb18030"):
        try:
            return raw_bytes.decode(enc), enc
        except UnicodeDecodeError:
            continue

    raise ImportEncodingUnsupportedError()


def _passes_heading_guardrails(raw_line: str) -> str | None:
    """Enforce the 4 hard dialogue anti-mis-split guardrails (RFC §3.2 D / B-05).

    1. Occupies a standalone line;
    2. After stripping leading whitespace, MUST NOT start with quote chars (“「『"‘');
    3. Trimmed total length <= 45 chars;
    4. After stripping trailing whitespace, MUST NOT end with '。' or '，' or ','.
    """
    stripped = raw_line.strip()
    if not stripped:
        return None
    if len(stripped) > MAX_HEADING_LEN:
        return None
    if stripped[0] in _QUOTE_STARTERS:
        return None
    if stripped[-1] in _FORBIDDEN_HEADING_ENDINGS:
        return None
    return stripped


def is_volume_heading(line: str) -> bool:
    cleaned = _passes_heading_guardrails(line)
    if cleaned is None:
        return False
    return bool(_VOLUME_HEADING_RE.match(cleaned))


def is_chapter_heading(line: str) -> bool:
    cleaned = _passes_heading_guardrails(line)
    if cleaned is None:
        return False
    if _VOLUME_HEADING_RE.match(cleaned):
        return False
    return bool(_CHAPTER_HEADING_RE.match(cleaned))


def _split_by_paragraphs_chunk(text: str, chunk_chars: int) -> list[tuple[str | None, str, str]]:
    """Fallback splitter when no headings are detected: split on natural paragraph boundaries."""
    paras = [p.strip() for p in re.split(r"\n+", text) if p.strip()]
    if not paras:
        return []
    if chunk_chars <= 0:
        return [(None, "第 1 章", "\n\n".join(paras))]

    chunks: list[tuple[str | None, str, str]] = []
    buf: list[str] = []
    buf_len = 0
    for para in paras:
        if buf and buf_len + len(para) > chunk_chars:
            chunks.append((None, f"第 {len(chunks) + 1} 章", "\n\n".join(buf)))
            buf = [para]
            buf_len = len(para)
        else:
            buf.append(para)
            buf_len += len(para)
    if buf:
        chunks.append((None, f"第 {len(chunks) + 1} 章", "\n\n".join(buf)))
    return chunks


def _infer_book_name(filename: str) -> str:
    stem = Path(filename or "").stem.strip()
    cleaned = re.sub(r"[\\/:*?\"<>|]+", "", stem).strip()
    return cleaned[:80] or "导入小说"


def _clean_chapter_body(lines: list[str]) -> str:
    # Trim leading and trailing blank lines while preserving internal paragraph breaks
    start = 0
    end = len(lines)
    while start < end and not lines[start].strip():
        start += 1
    while end > start and not lines[end - 1].strip():
        end -= 1
    body_lines = [ln.rstrip() for ln in lines[start:end]]
    text = "\n".join(body_lines)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


@dataclass
class _ParsedChapter:
    temp_id: str
    volume_title: str | None
    title: str
    content: str
    char_count: int
    preview_snippet: str
    warning: str | None
    is_short_or_notice: bool


@dataclass
class _PreviewSession:
    preview_id: str
    created_at: float
    book_name: str
    encoding: str
    raw_text: str
    has_detected_headings: bool
    used_fallback_split: bool
    chapters: list[_ParsedChapter] = field(default_factory=list)


class TxtImportService:
    """Two-step legacy .txt import service with bounded TTL preview cache and zero LLM calls."""

    def __init__(
        self,
        workspace: WorkspaceService,
        *,
        preview_ttl_seconds: float = PREVIEW_TTL_SECONDS,
        max_previews: int = PREVIEW_MAX_ENTRIES,
        max_chapters: int = MAX_IMPORT_CHAPTERS,
    ) -> None:
        self.workspace = workspace
        self._ttl = preview_ttl_seconds
        self._max_previews = max_previews
        self._max_chapters = max_chapters
        self._lock = threading.RLock()
        self._cache: dict[str, _PreviewSession] = {}

    def _evict_expired_locked(self, now_ts: float | None = None) -> None:
        now = time.monotonic() if now_ts is None else now_ts
        expired = [pid for pid, sess in self._cache.items() if now - sess.created_at > self._ttl]
        for pid in expired:
            self._cache.pop(pid, None)
        while len(self._cache) >= self._max_previews:
            oldest_key = min(self._cache, key=lambda k: self._cache[k].created_at)
            self._cache.pop(oldest_key, None)

    def _build_parsed_chapter(
        self,
        idx: int,
        volume_title: str | None,
        title: str,
        content: str,
    ) -> _ParsedChapter:
        clean_title = (title or "").strip()[:120] or f"第 {idx} 章"
        char_count = len(content)
        is_notice_title = bool(_NOTICE_TITLE_RE.search(clean_title))
        is_short_or_notice = (char_count < SHORT_CHAPTER_CHARS) or is_notice_title
        warning: str | None = None
        if char_count < SHORT_CHAPTER_CHARS:
            warning = "字数较少，疑似目录或感言，可取消勾选跳过"
        elif is_notice_title:
            warning = "疑似感言或公告，可取消勾选跳过"
        elif char_count > LONG_CHAPTER_CHARS:
            warning = "单章超过 2 万字，建议确认是否漏拆"
        snippet = re.sub(r"\s+", " ", content).strip()[:120]
        return _ParsedChapter(
            temp_id=f"ch-{idx:04d}",
            volume_title=(volume_title or "").strip()[:120] or None,
            title=clean_title,
            content=content,
            char_count=char_count,
            preview_snippet=snippet,
            warning=warning,
            is_short_or_notice=is_short_or_notice,
        )

    def parse_text(
        self,
        text: str,
        *,
        fallback_split_chars: int = 3000,
    ) -> tuple[list[_ParsedChapter], bool, bool]:
        """Parse normalized text into chapters.

        Returns ``(parsed_chapters, has_detected_headings, used_fallback_split)``.
        """
        normalized = (text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
        if not normalized:
            raise ImportEmptyFileError()

        lines = normalized.split("\n")
        current_volume: str | None = None
        current_title: str | None = None
        current_vol_for_ch: str | None = None
        body_lines: list[str] = []
        raw_chapters: list[tuple[str | None, str, str]] = []
        has_detected_headings = False

        def _flush() -> None:
            nonlocal body_lines
            body = _clean_chapter_body(body_lines)
            body_lines = []
            if current_title is not None:
                raw_chapters.append((current_vol_for_ch, current_title, body))
            elif body:
                # Text appearing before the first chapter/volume heading
                raw_chapters.append((None, "序章", body))

        for line in lines:
            if is_volume_heading(line):
                _flush()
                current_volume = line.strip()
                current_title = None
                current_vol_for_ch = current_volume
                has_detected_headings = True
                continue
            if is_chapter_heading(line):
                _flush()
                current_title = line.strip()
                current_vol_for_ch = current_volume
                has_detected_headings = True
                continue
            body_lines.append(line)
        _flush()

        used_fallback = False
        if not has_detected_headings:
            raw_chapters = _split_by_paragraphs_chunk(normalized, fallback_split_chars)
            used_fallback = fallback_split_chars > 0 and len(raw_chapters) > 1
        else:
            # Drop completely empty heading-only artifacts only when nothing else exists?
            # Keep short/empty headings so user sees the short-chapter warning and can uncheck them!
            if not raw_chapters:
                raw_chapters = _split_by_paragraphs_chunk(normalized, fallback_split_chars)
                used_fallback = fallback_split_chars > 0 and len(raw_chapters) > 1

        if len(raw_chapters) > self._max_chapters:
            logger.warning(
                "security_guard_triggered guard=import_chapter_limit http_status=400 count=%d",
                len(raw_chapters),
            )
            raise ImportChapterLimitExceededError()

        parsed = [
            self._build_parsed_chapter(i, vol, title, content)
            for i, (vol, title, content) in enumerate(raw_chapters, start=1)
        ]
        return parsed, has_detected_headings, used_fallback

    def preview_txt(
        self,
        raw_bytes: bytes,
        filename: str = "import.txt",
        *,
        fallback_split_chars: int = 3000,
    ) -> TxtImportPreviewResponse:
        decoded_text, encoding = decode_txt_bytes(raw_bytes)
        normalized = decoded_text.replace("\r\n", "\n").replace("\r", "\n")
        if not normalized.strip():
            raise ImportEmptyFileError()

        parsed, has_detected, used_fallback = self.parse_text(
            normalized,
            fallback_split_chars=fallback_split_chars,
        )
        book_name = _infer_book_name(filename)
        preview_id = f"imp-{uuid.uuid4().hex[:12]}"

        session = _PreviewSession(
            preview_id=preview_id,
            created_at=time.monotonic(),
            book_name=book_name,
            encoding=encoding,
            raw_text=normalized.strip(),
            has_detected_headings=has_detected,
            used_fallback_split=used_fallback,
            chapters=parsed,
        )
        with self._lock:
            self._evict_expired_locked(session.created_at)
            self._cache[preview_id] = session

        volume_titles = {ch.volume_title for ch in parsed if ch.volume_title}
        total_chars = sum(ch.char_count for ch in parsed)
        warning_count = sum(1 for ch in parsed if ch.warning)
        logger.info(
            "txt_import_previewed encoding=%s total_chars=%d volume_count=%d chapter_count=%d warning_count=%d used_fallback_split=%s",
            encoding,
            total_chars,
            len(volume_titles),
            len(parsed),
            warning_count,
            str(used_fallback).lower(),
        )
        return TxtImportPreviewResponse(
            previewId=preview_id,
            bookName=book_name,
            encoding=encoding,
            totalChars=total_chars,
            volumeCount=len(volume_titles),
            chapterCount=len(parsed),
            usedFallbackSplit=used_fallback,
            hasDetectedHeadings=has_detected,
            chapters=[
                TxtImportPreviewChapter(
                    tempId=ch.temp_id,
                    volumeTitle=ch.volume_title,
                    title=ch.title,
                    charCount=ch.char_count,
                    previewSnippet=ch.preview_snippet,
                    warning=ch.warning,
                    isShortOrNotice=ch.is_short_or_notice,
                )
                for ch in parsed
            ],
        )

    def commit_import(self, request: TxtImportCommitRequest) -> WorkspaceResponse:
        """Commit reviewed chapters in a single SQLite atomic_write transaction with ZERO LLM calls."""
        with self._lock:
            now_ts = time.monotonic()
            session = self._cache.get(request.preview_id)
            if session is None or (now_ts - session.created_at > self._ttl):
                self._cache.pop(request.preview_id, None)
                raise ImportPreviewExpiredError()

        chapter_map = {ch.temp_id: ch for ch in session.chapters}
        final_chapters: list[dict[str, Any]] = []
        skipped_count = 0

        if request.split_mode == "single":
            final_chapters.append(
                {
                    "volume_title": None,
                    "title": (request.chapters[0].title.strip() if request.chapters else "第 1 章") or "第 1 章",
                    "content": session.raw_text,
                }
            )
        else:
            commit_items = request.chapters
            if not commit_items:
                # Default to importing all preview chapters when caller omits explicit list
                for ch in session.chapters:
                    final_chapters.append(
                        {
                            "volume_title": ch.volume_title,
                            "title": ch.title,
                            "content": ch.content,
                        }
                    )
            else:
                for item in commit_items:
                    parsed_ch = chapter_map.get(item.temp_id)
                    if parsed_ch is None:
                        continue
                    if item.merge_with_prev and final_chapters:
                        prev = final_chapters[-1]
                        merged_body = (
                            f"{prev['content']}\n\n{parsed_ch.content}"
                            if prev["content"] and parsed_ch.content
                            else (prev["content"] or parsed_ch.content)
                        )
                        prev["content"] = merged_body
                        continue
                    if not item.included:
                        skipped_count += 1
                        continue
                    final_chapters.append(
                        {
                            "volume_title": (item.volume_title or "").strip()[:120] or None,
                            "title": (item.title or parsed_ch.title).strip()[:120] or parsed_ch.title,
                            "content": parsed_ch.content,
                        }
                    )

        if not final_chapters:
            raise ImportEmptyFileError("请至少保留 1 个有效章节进行导入。")
        if len(final_chapters) > self._max_chapters:
            logger.warning(
                "security_guard_triggered guard=import_chapter_limit http_status=400 count=%d",
                len(final_chapters),
            )
            raise ImportChapterLimitExceededError()

        book_name = (request.name or "").strip()[:120] or session.book_name or "导入小说"
        genre = (request.genre or "").strip()[:60]
        state = (request.state or "连载中").strip()[:60] or "连载中"

        timestamp = now_iso()
        project_id = f"project-{uuid.uuid4().hex[:10]}"
        conversation_id = f"conv-{uuid.uuid4().hex[:12]}"
        volume_ids_by_title: dict[str, str] = {}
        first_chapter_id: str | None = None
        total_chars = 0

        # Single atomic_write transaction: creates project, volumes, chapters (draft), and context.
        # NEVER invokes MemorySyncService or any LLM (PMO Ruling #4 / OPS §6.1).
        with self.workspace.atomic_write():
            conn = self.workspace.conn
            conn.execute(
                """
                INSERT INTO projects (id, name, genre, state, story_core, created_at, updated_at)
                VALUES (?, ?, ?, ?, '', ?, ?)
                """,
                (project_id, book_name, genre, state, timestamp, timestamp),
            )
            conn.execute(
                """
                INSERT INTO conversations (id, project_id, title, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (conversation_id, project_id, "默认工作台会话", timestamp, timestamp),
            )

            vol_order = 0
            for idx, ch_data in enumerate(final_chapters, start=1):
                vol_title = ch_data["volume_title"]
                vol_id: str | None = None
                if vol_title:
                    if vol_title not in volume_ids_by_title:
                        vol_order += 1
                        vol_id = f"vol-{uuid.uuid4().hex[:10]}"
                        volume_ids_by_title[vol_title] = vol_id
                        conn.execute(
                            """
                            INSERT INTO volumes (id, project_id, volume_order, title, created_at, updated_at)
                            VALUES (?, ?, ?, ?, ?, ?)
                            """,
                            (vol_id, project_id, vol_order, vol_title, timestamp, timestamp),
                        )
                    else:
                        vol_id = volume_ids_by_title[vol_title]

                ch_id = f"chapter-{uuid.uuid4().hex[:10]}"
                if first_chapter_id is None:
                    first_chapter_id = ch_id
                content = ch_data["content"] or ""
                total_chars += len(content)
                conn.execute(
                    """
                    INSERT INTO chapters (
                        id, project_id, title, chapter_order, content, status, volume_id, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?)
                    """,
                    (ch_id, project_id, ch_data["title"], idx, content, vol_id, timestamp, timestamp),
                )

            conn.execute(
                """
                INSERT INTO workspace_contexts (
                    project_id, chapter_id, active_panel, conversation_id, selected_text,
                    selected_paragraph_ids, active_material_library_ids, active_agent_run_id, updated_at
                ) VALUES (?, ?, 'editor', ?, NULL, '[]', '[]', NULL, ?)
                """,
                (project_id, first_chapter_id, conversation_id, timestamp),
            )

        with self._lock:
            self._cache.pop(request.preview_id, None)

        logger.info(
            "txt_import_committed ok=true volume_count=%d included_chapters=%d skipped_chapters=%d total_chars=%d",
            len(volume_ids_by_title),
            len(final_chapters),
            skipped_count,
            total_chars,
        )
        return self.workspace.get_workspace(project_id, include_chapter_content=False)
