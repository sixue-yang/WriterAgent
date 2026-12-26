"""Single-chapter and full-book UTF-8 TXT / Markdown export service (M1-5, AC-29 / AC-30)."""

from __future__ import annotations

import logging
import re
import urllib.parse
from dataclasses import dataclass

from ..schemas import ChapterResponse
from .workspace_service import WorkspaceService

logger = logging.getLogger(__name__)

VALID_EXPORT_FORMATS = frozenset({"txt", "md"})
_UNSAFE_FILENAME_RE = re.compile(r'[\\/:*?"<>|\x00-\x1f]+')
_MULTISPACE_RE = re.compile(r"\s+")
_ASCII_SAFE_RE = re.compile(r"[^A-Za-z0-9._-]+")


class ExportError(ValueError):
    """Structured export domain exception carrying HTTP status and RFC error code."""

    status_code: int = 400
    code: str = "EXPORT_ERROR"

    def __init__(self, detail: str, *, code: str = "EXPORT_ERROR", status_code: int = 400) -> None:
        super().__init__(detail)
        self.detail = detail
        self.code = code
        self.status_code = status_code


@dataclass(frozen=True)
class ExportArtifact:
    content: str
    media_type: str
    filename_stem: str
    ext: str
    chapter_count: int
    total_chars: int
    fallback_ascii: str

    @property
    def content_disposition(self) -> str:
        return build_content_disposition(self.filename_stem, self.ext, fallback_ascii=self.fallback_ascii)


def sanitize_export_filename(name: str | None, fallback: str = "untitled-novel") -> str:
    """Clean illegal Windows/macOS filename characters and truncate to <= 80 chars."""
    raw = str(name or "")
    cleaned = _UNSAFE_FILENAME_RE.sub("_", raw)
    cleaned = _MULTISPACE_RE.sub(" ", cleaned).strip().strip(".")
    if len(cleaned) > 80:
        cleaned = cleaned[:80].rstrip(" .")
    if not cleaned or not cleaned.strip("_ ."):
        return fallback
    return cleaned


def build_content_disposition(
    stem: str,
    ext: str,
    *,
    fallback_ascii: str = "untitled-novel",
) -> str:
    """Build RFC 5987 Content-Disposition header compatible with Chinese filenames."""
    ascii_candidate = _ASCII_SAFE_RE.sub("_", stem).strip("._")
    if not ascii_candidate:
        ascii_candidate = fallback_ascii
    encoded_utf8 = urllib.parse.quote(f"{stem}.{ext}", safe="")
    return f'attachment; filename="{ascii_candidate}.{ext}"; filename*=UTF-8\'\'{encoded_utf8}'


def _normalize_text(text: str | None) -> str:
    return (text or "").replace("\r\n", "\n").replace("\r", "\n").strip("\n")


def _format_volume_heading(volume_order: int, title: str) -> str:
    clean_title = (title or "").strip()
    if clean_title.startswith("第") and "卷" in clean_title[:10]:
        return clean_title
    if clean_title:
        return f"第 {volume_order} 卷 {clean_title}"
    return f"第 {volume_order} 卷"


class ExportService:
    """Renders chapters or full books to UTF-8 plain text (.txt) or Markdown (.md)."""

    def __init__(self, workspace: WorkspaceService) -> None:
        self._ws = workspace

    @staticmethod
    def _validate_format(fmt: str) -> tuple[str, str]:
        normalized = (fmt or "txt").strip().lower()
        if normalized not in VALID_EXPORT_FORMATS:
            raise ExportError("仅支持导出 txt 或 md 格式。", code="EXPORT_INVALID_FORMAT", status_code=400)
        media_type = "text/markdown; charset=utf-8" if normalized == "md" else "text/plain; charset=utf-8"
        return normalized, media_type

    def export_project(
        self,
        project_id: str,
        *,
        fmt: str = "txt",
        include_volumes: bool = True,
        skip_empty: bool = False,
    ) -> ExportArtifact:
        ext, media_type = self._validate_format(fmt)
        project = self._ws.get_project(project_id)
        volumes = self._ws.list_volumes(project_id)
        chapters = self._ws.list_chapters(project_id)

        if skip_empty:
            chapters = [ch for ch in chapters if _normalize_text(ch.content)]

        if not chapters:
            raise ExportError("当前作品暂无章节，无法导出。", code="EXPORT_EMPTY_BOOK", status_code=400)

        # Group chapters by volume_order ASC, then chapter_order ASC; unassigned chapters at the end.
        valid_vol_map = {str(v["id"]): v for v in volumes if v.get("id")}
        grouped: list[tuple[str | None, list[ChapterResponse]]] = []
        if valid_vol_map:
            sorted_vols = sorted(volumes, key=lambda v: int(v.get("volumeOrder") or 0))
            by_vol: dict[str, list[ChapterResponse]] = {str(v["id"]): [] for v in sorted_vols if v.get("id")}
            ungrouped: list[ChapterResponse] = []
            for ch in sorted(chapters, key=lambda c: c.chapter_order):
                vid = ch.volume_id if ch.volume_id and ch.volume_id in valid_vol_map else None
                if vid is not None:
                    by_vol[vid].append(ch)
                else:
                    ungrouped.append(ch)
            for vol in sorted_vols:
                vid = str(vol.get("id") or "")
                vol_chapters = by_vol.get(vid) or []
                if not vol_chapters:
                    continue
                heading = _format_volume_heading(
                    int(vol.get("volumeOrder") or 1),
                    str(vol.get("title") or ""),
                )
                grouped.append((heading if include_volumes else None, vol_chapters))
            if ungrouped:
                grouped.append((None, ungrouped))
        else:
            grouped.append((None, sorted(chapters, key=lambda c: c.chapter_order)))

        if ext == "md":
            rendered = self._render_book_markdown(project.name, project.story_core, grouped)
        else:
            rendered = self._render_book_txt(project.name, project.genre, project.story_core, grouped)

        total_chars = sum(len(_normalize_text(ch.content)) for _, ch_list in grouped for ch in ch_list)
        chapter_count = sum(len(ch_list) for _, ch_list in grouped)
        stem = sanitize_export_filename(project.name, fallback="untitled-novel")
        logger.info(
            "export_completed scope=book format=%s ok=true chapter_count=%d total_chars=%d",
            ext,
            chapter_count,
            total_chars,
        )
        return ExportArtifact(
            content=rendered,
            media_type=media_type,
            filename_stem=stem,
            ext=ext,
            chapter_count=chapter_count,
            total_chars=total_chars,
            fallback_ascii="untitled-novel",
        )

    def export_chapter(
        self,
        project_id: str,
        chapter_id: str,
        *,
        fmt: str = "txt",
    ) -> ExportArtifact:
        ext, media_type = self._validate_format(fmt)
        self._ws.ensure_project(project_id)
        chapter = self._ws.get_chapter(project_id, chapter_id)
        body = _normalize_text(chapter.content)
        title = (chapter.title or "").strip() or f"第 {chapter.chapter_order} 章"

        if ext == "md":
            rendered = f"# {title}\n\n{body}\n" if body else f"# {title}\n"
        else:
            rendered = f"{title}\n\n{body}\n" if body else f"{title}\n"

        stem = sanitize_export_filename(title, fallback="untitled-chapter")
        total_chars = len(body)
        logger.info(
            "export_completed scope=chapter format=%s ok=true chapter_count=1 total_chars=%d",
            ext,
            total_chars,
        )
        return ExportArtifact(
            content=rendered,
            media_type=media_type,
            filename_stem=stem,
            ext=ext,
            chapter_count=1,
            total_chars=total_chars,
            fallback_ascii="untitled-chapter",
        )

    @staticmethod
    def _render_book_txt(
        book_name: str,
        genre: str,
        story_core: str,
        grouped: list[tuple[str | None, list[ChapterResponse]]],
    ) -> str:
        header_lines = [f"《{(book_name or '未命名小说').strip()}》"]
        if (genre or "").strip():
            header_lines.append(f"题材：{genre.strip()}")
        if (story_core or "").strip():
            header_lines.append(f"简介：{story_core.strip()}")

        sections: list[str] = ["\n".join(header_lines)]
        for vol_heading, ch_list in grouped:
            if vol_heading:
                sections.append(vol_heading)
            for ch in ch_list:
                ch_title = (ch.title or "").strip() or f"第 {ch.chapter_order} 章"
                body = _normalize_text(ch.content)
                if body:
                    sections.append(f"{ch_title}\n\n{body}")
                else:
                    sections.append(ch_title)
        return "\n\n\n".join(sections) + "\n"

    @staticmethod
    def _render_book_markdown(
        book_name: str,
        story_core: str,
        grouped: list[tuple[str | None, list[ChapterResponse]]],
    ) -> str:
        blocks: list[str] = [f"# {(book_name or '未命名小说').strip()}"]
        if (story_core or "").strip():
            blocks.append(f"> {story_core.strip()}")
        for vol_heading, ch_list in grouped:
            if vol_heading:
                blocks.append(f"## {vol_heading}")
            for ch in ch_list:
                ch_title = (ch.title or "").strip() or f"第 {ch.chapter_order} 章"
                body = _normalize_text(ch.content)
                if body:
                    blocks.append(f"### {ch_title}\n\n{body}")
                else:
                    blocks.append(f"### {ch_title}")
        return "\n\n".join(blocks) + "\n"
