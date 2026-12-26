"""Single-chapter, full-book (TXT/MD/DOCX), Story Bible (MD/JSON), and sandboxed MCP export service (v1.2 M2-4 / B-05 / PMO #4)."""

from __future__ import annotations

import io
import json
import logging
import re
import urllib.parse
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ..schemas import ChapterResponse
from .workspace_service import WorkspaceService

logger = logging.getLogger(__name__)

VALID_EXPORT_FORMATS = frozenset({"txt", "md", "docx"})
VALID_BIBLE_FORMATS = frozenset({"md", "json"})
DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

_UNSAFE_FILENAME_RE = re.compile(r'[\\/:*?"<>|\x00-\x1f]+')
_MULTISPACE_RE = re.compile(r"\s+")
_ASCII_SAFE_RE = re.compile(r"[^A-Za-z0-9._-]+")
_SAFE_DIR_RE = re.compile(r"[^A-Za-z0-9_.-]")

ALL_BIBLE_SECTIONS: tuple[str, ...] = (
    "story_core",
    "worldbuilding",
    "lore",
    "characters",
    "relationships",
    "volumes",
    "outlines",
    "foreshadows",
    "timeline",
    "notes",
)

_BIBLE_SECTION_ALIASES: dict[str, str] = {
    "storycore": "story_core",
    "story_core": "story_core",
    "core": "story_core",
    "world": "worldbuilding",
    "worldbuilding": "worldbuilding",
    "lore": "lore",
    "lore_entries": "lore",
    "loreentries": "lore",
    "characters": "characters",
    "character": "characters",
    "relationships": "relationships",
    "relations": "relationships",
    "volumes": "volumes",
    "volume": "volumes",
    "outlines": "outlines",
    "outline": "outlines",
    "chapter_outlines": "outlines",
    "foreshadows": "foreshadows",
    "foreshadow": "foreshadows",
    "timeline": "timeline",
    "timeline_events": "timeline",
    "notes": "notes",
    "note": "notes",
}

_LORE_CATEGORY_LABELS: dict[str, str] = {
    "power_system": "战力境界",
    "item": "道具宝物",
    "faction": "势力宗门",
    "location": "地理场景",
    "rule": "世界铁律",
    "other": "其他",
}


class ExportError(ValueError):
    """Structured export domain exception carrying HTTP status, RFC error code, and optional extra fields."""

    status_code: int = 400
    code: str = "EXPORT_ERROR"

    def __init__(
        self,
        detail: str,
        *,
        code: str = "EXPORT_ERROR",
        status_code: int = 400,
        extra: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.code = code
        self.status_code = status_code
        self.extra = dict(extra or {})

    def to_payload(self) -> dict[str, Any]:
        payload: dict[str, Any] = {"detail": self.detail, "code": self.code}
        if self.extra:
            payload.update(self.extra)
        return payload


@dataclass(frozen=True)
class ExportArtifact:
    content: str
    media_type: str
    filename_stem: str
    ext: str
    chapter_count: int
    total_chars: int
    fallback_ascii: str
    content_bytes: bytes | None = None

    @property
    def payload_bytes(self) -> bytes:
        if self.content_bytes is not None:
            return self.content_bytes
        return self.content.encode("utf-8")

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


def validate_mcp_output_filename(output_filename: str | None) -> str:
    """Reject any path traversal or path-separator syntax in MCP output_filename (ADR #4 / AC-22)."""
    raw = str(output_filename or "").strip()
    if not raw:
        return ""
    if (
        ".." in raw
        or "/" in raw
        or "\\" in raw
        or ":" in raw
        or "\x00" in raw
        or Path(raw).is_absolute()
    ):
        logger.warning("security_guard_triggered guard=export_path http_status=400")
        raise ExportError(
            "导出文件名不能包含路径符号，请仅填写纯文件名后重试。",
            code="EXPORT_PATH_FORBIDDEN",
            status_code=400,
        )
    return raw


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


def _split_export_paragraphs(text: str | None) -> list[str]:
    normalized = _normalize_text(text)
    if not normalized:
        return []
    return [p.strip() for p in re.split(r"\n+", normalized) if p.strip()]


def _format_volume_heading(volume_order: int, title: str) -> str:
    clean_title = (title or "").strip()
    if clean_title.startswith("第") and "卷" in clean_title[:10]:
        return clean_title
    if clean_title:
        return f"第 {volume_order} 卷 {clean_title}"
    return f"第 {volume_order} 卷"


def _normalize_sections(sections: list[str] | str | None) -> set[str]:
    if not sections:
        return set(ALL_BIBLE_SECTIONS)
    raw_items: list[str]
    if isinstance(sections, str):
        raw_items = [s.strip() for s in sections.split(",") if s.strip()]
    else:
        raw_items = [str(s).strip() for s in sections if str(s).strip()]
    if not raw_items:
        return set(ALL_BIBLE_SECTIONS)
    selected: set[str] = set()
    for item in raw_items:
        key = _BIBLE_SECTION_ALIASES.get(item.lower())
        if key:
            selected.add(key)
    return selected or set(ALL_BIBLE_SECTIONS)


def _safe_project_dir_name(project_id: str) -> str:
    safe_id = _SAFE_DIR_RE.sub("_", (project_id or "").strip())
    if not safe_id or safe_id in (".", ".."):
        return "default"
    return safe_id


def _load_docx_module():
    try:
        import docx  # type: ignore[import-untyped]
        from docx.shared import Pt  # type: ignore[import-untyped]

        return docx, Pt
    except ImportError as exc:
        raise ExportError(
            "缺少 python-docx 依赖，无法生成 Word (.docx) 文档，请先运行 uv sync 安装依赖。",
            code="EXPORT_DOCX_DEPENDENCY_MISSING",
            status_code=500,
        ) from exc


class ExportService:
    """Renders chapters, full books (.txt/.md/.docx), and Story Bibles (.md/.json) with MCP sandbox write."""

    def __init__(self, workspace: WorkspaceService, runtime_root: Path | None = None) -> None:
        self._ws = workspace
        self._runtime_root = runtime_root

    @staticmethod
    def _validate_format(fmt: str) -> tuple[str, str]:
        normalized = (fmt or "txt").strip().lower()
        if normalized not in VALID_EXPORT_FORMATS:
            raise ExportError("仅支持导出 txt、md 或 docx 格式。", code="EXPORT_INVALID_FORMAT", status_code=400)
        if normalized == "md":
            media_type = "text/markdown; charset=utf-8"
        elif normalized == "docx":
            media_type = DOCX_MEDIA_TYPE
        else:
            media_type = "text/plain; charset=utf-8"
        return normalized, media_type

    @staticmethod
    def _validate_bible_format(fmt: str) -> tuple[str, str]:
        normalized = (fmt or "md").strip().lower()
        if normalized not in VALID_BIBLE_FORMATS:
            raise ExportError("设定集仅支持导出 md 或 json 格式。", code="EXPORT_INVALID_FORMAT", status_code=400)
        media_type = (
            "application/json; charset=utf-8"
            if normalized == "json"
            else "text/markdown; charset=utf-8"
        )
        return normalized, media_type

    @staticmethod
    def _group_chapters_for_book(
        volumes: list[dict[str, Any]],
        chapters: list[ChapterResponse],
        *,
        include_volumes: bool,
    ) -> list[tuple[str | None, list[ChapterResponse]]]:
        """Group chapters with B-05 prologue ordering:
        Unassigned chapters with chapter_order < first volume's first chapter order precede Volume 1;
        remaining unassigned chapters follow the last volume.
        """
        sorted_chapters = sorted(chapters, key=lambda c: c.chapter_order)
        valid_vol_map = {str(v["id"]): v for v in volumes if v.get("id")}
        if not valid_vol_map:
            return [(None, sorted_chapters)]

        sorted_vols = sorted(volumes, key=lambda v: int(v.get("volumeOrder") or 0))
        by_vol: dict[str, list[ChapterResponse]] = {str(v["id"]): [] for v in sorted_vols if v.get("id")}
        ungrouped: list[ChapterResponse] = []
        for ch in sorted_chapters:
            vid = ch.volume_id if ch.volume_id and ch.volume_id in valid_vol_map else None
            if vid is not None:
                by_vol[vid].append(ch)
            else:
                ungrouped.append(ch)

        vol_groups: list[tuple[str | None, list[ChapterResponse]]] = []
        first_vol_min_order: int | None = None
        for vol in sorted_vols:
            vid = str(vol.get("id") or "")
            vol_chapters = by_vol.get(vid) or []
            if not vol_chapters:
                continue
            if first_vol_min_order is None:
                first_vol_min_order = min(c.chapter_order for c in vol_chapters)
            heading = _format_volume_heading(
                int(vol.get("volumeOrder") or 1),
                str(vol.get("title") or ""),
            )
            vol_groups.append((heading if include_volumes else None, vol_chapters))

        if not vol_groups:
            return [(None, sorted_chapters)]

        leading_ungrouped = [
            ch for ch in ungrouped if first_vol_min_order is not None and ch.chapter_order < first_vol_min_order
        ]
        trailing_ungrouped = [
            ch for ch in ungrouped if first_vol_min_order is None or ch.chapter_order >= first_vol_min_order
        ]

        grouped: list[tuple[str | None, list[ChapterResponse]]] = []
        if leading_ungrouped:
            grouped.append((None, leading_ungrouped))
        grouped.extend(vol_groups)
        if trailing_ungrouped:
            grouped.append((None, trailing_ungrouped))
        return grouped

    def export_project(
        self,
        project_id: str,
        *,
        fmt: str = "txt",
        include_volumes: bool = True,
        skip_empty: bool = False,
        channel: str = "web",
    ) -> ExportArtifact:
        ext, media_type = self._validate_format(fmt)
        project = self._ws.get_project(project_id)
        volumes = self._ws.list_volumes(project_id)
        chapters = self._ws.list_chapters(project_id, include_content=True)

        if skip_empty:
            chapters = [ch for ch in chapters if _normalize_text(ch.content)]

        if not chapters:
            raise ExportError("当前作品暂无章节，无法导出。", code="EXPORT_EMPTY_BOOK", status_code=400)

        grouped = self._group_chapters_for_book(volumes, chapters, include_volumes=include_volumes)
        total_chars = sum(len(_normalize_text(ch.content)) for _, ch_list in grouped for ch in ch_list)
        chapter_count = sum(len(ch_list) for _, ch_list in grouped)
        stem = sanitize_export_filename(project.name, fallback="untitled-novel")

        rendered_text = ""
        rendered_bytes: bytes | None = None
        if ext == "docx":
            rendered_bytes = self._render_book_docx(project.name, grouped)
        elif ext == "md":
            rendered_text = self._render_book_markdown(project.name, project.story_core, grouped)
        else:
            rendered_text = self._render_book_txt(project.name, project.genre, project.story_core, grouped)

        logger.info(
            "export_completed scope=book format=%s channel=%s ok=true chapter_count=%d total_chars=%d",
            ext,
            channel,
            chapter_count,
            total_chars,
        )
        return ExportArtifact(
            content=rendered_text,
            content_bytes=rendered_bytes,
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
        channel: str = "web",
    ) -> ExportArtifact:
        ext, media_type = self._validate_format(fmt)
        self._ws.ensure_project(project_id)
        chapter = self._ws.get_chapter(project_id, chapter_id)
        body = _normalize_text(chapter.content)
        title = (chapter.title or "").strip() or f"第 {chapter.chapter_order} 章"

        rendered_text = ""
        rendered_bytes: bytes | None = None
        if ext == "docx":
            rendered_bytes = self._render_chapter_docx(title, body)
        elif ext == "md":
            rendered_text = f"# {title}\n\n{body}\n" if body else f"# {title}\n"
        else:
            rendered_text = f"{title}\n\n{body}\n" if body else f"{title}\n"

        stem = sanitize_export_filename(title, fallback="untitled-chapter")
        total_chars = len(body)
        logger.info(
            "export_completed scope=chapter format=%s channel=%s ok=true chapter_count=1 total_chars=%d",
            ext,
            channel,
            total_chars,
        )
        return ExportArtifact(
            content=rendered_text,
            content_bytes=rendered_bytes,
            media_type=media_type,
            filename_stem=stem,
            ext=ext,
            chapter_count=1,
            total_chars=total_chars,
            fallback_ascii="untitled-chapter",
        )

    def export_story_bible(
        self,
        project_id: str,
        *,
        fmt: str = "md",
        sections: list[str] | str | None = None,
        channel: str = "web",
    ) -> ExportArtifact:
        """Export structured Story Bible backup (.md or .json, Schema v1.2, allowed even on 0-chapter books)."""
        ext, media_type = self._validate_bible_format(fmt)
        selected = _normalize_sections(sections)
        project = self._ws.get_project(project_id)
        exported_at = datetime.now(timezone.utc).isoformat()

        assets = self._ws.list_story_assets(project_id)
        chapters = self._ws.list_chapters(project_id, include_content=False)
        volumes = self._ws.list_volumes(project_id)
        characters = self._ws.list_characters(project_id)
        effective_states = self._ws.get_effective_character_states_before(project_id)
        relationships = self._ws.list_relationships(project_id)
        foreshadows = self._ws.list_foreshadows(project_id)
        foreshadow_events = self._ws.list_foreshadowing_events(project_id)
        lore_entries = self._ws.list_lore_entries(project_id, limit=500)
        timeline_events = self._ws.list_timeline_events(project_id)

        chapter_outlines: list[dict[str, Any]] = []
        if "outlines" in selected:
            for ch in chapters:
                outline = self._ws.get_chapter_outline(ch.id, project_id=project_id)
                if outline:
                    chapter_outlines.append(
                        {
                            "chapterId": ch.id,
                            "chapterOrder": ch.chapter_order,
                            "chapterTitle": ch.title,
                            "volumeId": ch.volume_id,
                            "outline": outline,
                        }
                    )

        total_book_words = sum(int(ch.word_count or 0) for ch in chapters)
        book_title = (project.name or "未命名小说").strip()

        if ext == "json":
            payload: dict[str, Any] = {
                "schemaVersion": "1.2",
                "exportedAt": exported_at,
                "project": {
                    "id": project.id,
                    "name": project.name,
                    "genre": project.genre,
                    "state": project.state,
                    "storyCore": project.story_core,
                    "updatedAt": project.updated_at,
                },
                "stats": {
                    "chapterCount": len(chapters),
                    "totalWords": total_book_words,
                    "volumeCount": len(volumes),
                    "characterCount": len(characters),
                    "relationshipCount": len(relationships),
                    "loreCount": len(lore_entries),
                    "timelineCount": len(timeline_events),
                    "foreshadowCount": len(foreshadows),
                },
                "includedSections": [s for s in ALL_BIBLE_SECTIONS if s in selected],
            }
            if "story_core" in selected or "worldbuilding" in selected or "outlines" in selected or "notes" in selected:
                wanted_asset_types: set[str] = set()
                if "story_core" in selected:
                    wanted_asset_types.update({"story_core", "specify", "constitution"})
                if "worldbuilding" in selected:
                    wanted_asset_types.add("worldbuilding")
                if "outlines" in selected:
                    wanted_asset_types.update({"outline", "plan"})
                if "notes" in selected:
                    wanted_asset_types.add("note")
                payload["storyAssets"] = [
                    {
                        "id": a.id,
                        "type": a.type,
                        "subtype": a.subtype,
                        "title": a.title,
                        "content": a.content,
                        "structuredData": a.structured_data,
                        "sortOrder": a.sort_order,
                    }
                    for a in assets
                    if a.type in wanted_asset_types
                ]
            if "lore" in selected:
                payload["loreEntries"] = lore_entries
            if "characters" in selected:
                payload["characters"] = characters
                payload["effectiveCharacterStates"] = effective_states
            if "relationships" in selected:
                payload["relationships"] = relationships
            if "volumes" in selected:
                payload["volumes"] = volumes
            if "outlines" in selected:
                payload["chapterOutlines"] = chapter_outlines
            if "foreshadows" in selected:
                payload["foreshadows"] = foreshadows
                payload["foreshadowingEvents"] = foreshadow_events
            if "timeline" in selected:
                payload["timelineEvents"] = timeline_events
            rendered = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
        else:
            rendered = self._render_story_bible_markdown(
                book_title=book_title,
                genre=project.genre,
                state=project.state,
                story_core=project.story_core,
                exported_at=exported_at,
                chapter_count=len(chapters),
                total_book_words=total_book_words,
                selected=selected,
                assets=assets,
                lore_entries=lore_entries,
                characters=characters,
                effective_states=effective_states,
                relationships=relationships,
                volumes=volumes,
                chapter_outlines=chapter_outlines,
                foreshadows=foreshadows,
                timeline_events=timeline_events,
            )

        stem = sanitize_export_filename(f"{book_title}-设定集", fallback="story-bible")
        total_chars = len(rendered)
        logger.info(
            "export_completed scope=bible format=%s channel=%s ok=true chapter_count=%d total_chars=%d",
            ext,
            channel,
            len(chapters),
            total_chars,
        )
        return ExportArtifact(
            content=rendered,
            media_type=media_type,
            filename_stem=stem,
            ext=ext,
            chapter_count=len(chapters),
            total_chars=total_chars,
            fallback_ascii="story-bible",
        )

    def export_to_sandbox(
        self,
        project_id: str,
        *,
        scope: str = "book",
        fmt: str = "txt",
        output_filename: str = "",
        include_volumes: bool = True,
        skip_empty: bool = False,
        chapter_id: str | None = None,
        sections: list[str] | str | None = None,
        runtime_root: Path | None = None,
    ) -> dict[str, Any]:
        """Export project/chapter/bible into the strict sandbox `<runtime_root>/exports/<safe_project_id>/`."""
        validated_name = validate_mcp_output_filename(output_filename)
        norm_scope = (scope or "book").strip().lower()
        if norm_scope == "book":
            artifact = self.export_project(
                project_id,
                fmt=fmt,
                include_volumes=include_volumes,
                skip_empty=skip_empty,
                channel="mcp",
            )
        elif norm_scope == "chapter":
            if not (chapter_id or "").strip():
                raise ExportError("单章导出必须提供有效的 chapter_id。", code="EXPORT_INVALID_FORMAT", status_code=400)
            artifact = self.export_chapter(project_id, str(chapter_id).strip(), fmt=fmt, channel="mcp")
        elif norm_scope == "bible":
            artifact = self.export_story_bible(project_id, fmt=fmt, sections=sections, channel="mcp")
        else:
            raise ExportError(
                f"不支持的导出范围: {scope}，仅支持 book、chapter 或 bible。",
                code="EXPORT_INVALID_FORMAT",
                status_code=400,
            )

        base_root = (runtime_root or self._runtime_root or Path(".runtime/api")).resolve()
        exports_base = (base_root / "exports").resolve()
        safe_pid = _safe_project_dir_name(project_id)
        project_export_dir = (exports_base / safe_pid).resolve()
        if not project_export_dir.is_relative_to(exports_base) or project_export_dir == exports_base:
            logger.warning("security_guard_triggered guard=export_path http_status=400")
            raise ExportError(
                "导出目录路径校验失败，已拒绝写入受控目录之外。",
                code="EXPORT_PATH_FORBIDDEN",
                status_code=400,
            )
        project_export_dir.mkdir(parents=True, exist_ok=True)

        if validated_name:
            raw_stem = validated_name
            suffix = f".{artifact.ext}"
            if raw_stem.lower().endswith(suffix):
                raw_stem = raw_stem[: -len(suffix)]
            stem = sanitize_export_filename(raw_stem, fallback=artifact.filename_stem)
        else:
            stem = artifact.filename_stem

        final_filename = f"{stem}.{artifact.ext}"
        target = (project_export_dir / final_filename).resolve()
        if not target.is_relative_to(project_export_dir) or target.parent != project_export_dir:
            logger.warning("security_guard_triggered guard=export_path http_status=400")
            raise ExportError(
                "导出文件名包含非法路径字符，已拒绝写入受控目录之外。",
                code="EXPORT_PATH_FORBIDDEN",
                status_code=400,
            )

        data = artifact.payload_bytes
        target.write_bytes(data)

        result: dict[str, Any] = {
            "ok": True,
            "scope": norm_scope,
            "format": artifact.ext,
            "filename": final_filename,
            "filePath": str(target),
            "bytes": len(data),
            "chapterCount": artifact.chapter_count,
            "totalChars": artifact.total_chars,
        }
        if artifact.ext != "docx":
            result["preview"] = artifact.content[:400]
        return result

    @staticmethod
    def _render_book_docx(
        book_name: str,
        grouped: list[tuple[str | None, list[ChapterResponse]]],
    ) -> bytes:
        docx_mod, Pt = _load_docx_module()
        doc = docx_mod.Document()
        doc.add_heading((book_name or "未命名小说").strip(), level=1)

        for vol_heading, ch_list in grouped:
            if vol_heading:
                doc.add_heading(vol_heading, level=2)
            for ch in ch_list:
                ch_title = (ch.title or "").strip() or f"第 {ch.chapter_order} 章"
                doc.add_heading(ch_title, level=3)
                for para_text in _split_export_paragraphs(ch.content):
                    p = doc.add_paragraph(para_text)
                    p.paragraph_format.first_line_indent = Pt(24)
                    p.paragraph_format.space_after = Pt(6)
                    p.paragraph_format.line_spacing = 1.5

        buf = io.BytesIO()
        doc.save(buf)
        return buf.getvalue()

    @staticmethod
    def _render_chapter_docx(title: str, body: str) -> bytes:
        docx_mod, Pt = _load_docx_module()
        doc = docx_mod.Document()
        doc.add_heading(title, level=1)
        for para_text in _split_export_paragraphs(body):
            p = doc.add_paragraph(para_text)
            p.paragraph_format.first_line_indent = Pt(24)
            p.paragraph_format.space_after = Pt(6)
            p.paragraph_format.line_spacing = 1.5

        buf = io.BytesIO()
        doc.save(buf)
        return buf.getvalue()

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

    @staticmethod
    def _render_story_bible_markdown(
        *,
        book_title: str,
        genre: str,
        state: str,
        story_core: str,
        exported_at: str,
        chapter_count: int,
        total_book_words: int,
        selected: set[str],
        assets: list[Any],
        lore_entries: list[dict[str, Any]],
        characters: list[dict[str, Any]],
        effective_states: list[dict[str, Any]],
        relationships: list[dict[str, Any]],
        volumes: list[dict[str, Any]],
        chapter_outlines: list[dict[str, Any]],
        foreshadows: list[dict[str, Any]],
        timeline_events: list[dict[str, Any]],
    ) -> str:
        blocks: list[str] = [
            f"# 《{book_title}》设定集",
            (
                f"> 导出时间：{exported_at} ｜ 题材：{genre or '未定'} ｜ 状态：{state or '筹备中'} "
                f"｜ 总章数：{chapter_count} 章 ｜ 正文总字数：{total_book_words:,} 字"
            ),
        ]

        if "story_core" in selected:
            core_lines = ["## 一、故事核与作品规格"]
            if (story_core or "").strip():
                core_lines.append(story_core.strip())
            for a in assets:
                if a.type in ("story_core", "specify", "constitution") and (a.content or "").strip():
                    core_lines.append(f"### {a.title}\n\n{a.content.strip()}")
            blocks.append("\n\n".join(core_lines))

        if "worldbuilding" in selected or "lore" in selected:
            wb_lines = ["## 二、世界观与词条百科"]
            if "worldbuilding" in selected:
                for a in assets:
                    if a.type == "worldbuilding" and (a.content or "").strip():
                        wb_lines.append(f"### {a.title}\n\n{a.content.strip()}")
            if "lore" in selected and lore_entries:
                for entry in lore_entries:
                    cat_label = _LORE_CATEGORY_LABELS.get(str(entry.get("category") or "other"), "其他")
                    core_badge = " [核心铁律]" if entry.get("isCoreRule") else ""
                    aliases = entry.get("aliases") or []
                    alias_str = f"（别名：{'、'.join(aliases)}）" if aliases else ""
                    item_lines = [f"### [{cat_label}] {entry.get('name', '')}{alias_str}{core_badge}"]
                    if entry.get("summary"):
                        item_lines.append(f"- 摘要：{entry['summary']}")
                    if entry.get("detail"):
                        item_lines.append(str(entry["detail"]).strip())
                    wb_lines.append("\n".join(item_lines))
            if len(wb_lines) > 1:
                blocks.append("\n\n".join(wb_lines))

        if "characters" in selected and characters:
            state_by_char = {str(s.get("characterId") or ""): s for s in effective_states}
            char_lines = ["## 三、角色档案与最新状态"]
            for c in characters:
                cid = str(c.get("id") or "")
                aliases = c.get("aliases") or []
                alias_str = f"（别名：{'、'.join(aliases)}）" if aliases else ""
                sub = [f"### {c.get('name', '未命名')}{alias_str} · {c.get('storyRole', 'supporting')}"]
                for label, key in (
                    ("阵营", "faction"),
                    ("核心定位", "primaryFunction"),
                    ("外在目标", "externalGoal"),
                    ("内在缺口", "internalGap"),
                    ("底线", "bottomLine"),
                ):
                    val = str(c.get(key) or "").strip()
                    if val:
                        sub.append(f"- {label}：{val}")
                st = state_by_char.get(cid)
                if st:
                    st_bits = []
                    for label, key in (
                        ("身份", "currentIdentity"),
                        ("目标", "currentGoal"),
                        ("位置", "currentLocation"),
                        ("状态", "currentStatus"),
                        ("资源", "currentResource"),
                        ("秘密", "currentSecret"),
                    ):
                        val = str(st.get(key) or "").strip()
                        if val:
                            st_bits.append(f"{label}={val}")
                    if st_bits:
                        sub.append(f"- 最新动态状态：{'；'.join(st_bits)}")
                char_lines.append("\n".join(sub))
            blocks.append("\n\n".join(char_lines))

        if "relationships" in selected and relationships:
            char_names = {str(c.get("id") or ""): str(c.get("name") or "") for c in characters}
            rel_lines = ["## 四、人物关系表"]
            for r in relationships:
                name_a = char_names.get(str(r.get("characterIdA") or ""), str(r.get("characterIdA") or ""))
                name_b = char_names.get(str(r.get("characterIdB") or ""), str(r.get("characterIdB") or ""))
                rtype = r.get("relLabel") or r.get("relType") or "关联"
                strength = r.get("strength") or r.get("tension") or 0
                desc = " / ".join(
                    str(r.get(k) or "").strip()
                    for k in ("interest", "emotion", "power", "information")
                    if str(r.get(k) or "").strip()
                )
                line = f"- **{name_a} ↔ {name_b}**（{rtype}，张力 {strength}）"
                if desc:
                    line += f"：{desc}"
                rel_lines.append(line)
            blocks.append("\n".join(rel_lines))

        if ("volumes" in selected and volumes) or ("outlines" in selected and (chapter_outlines or any(a.type in ("outline", "plan") for a in assets))):
            out_lines = ["## 五、总纲、卷纲与章纲"]
            if "outlines" in selected:
                for a in assets:
                    if a.type in ("outline", "plan") and (a.content or "").strip():
                        out_lines.append(f"### {a.title}\n\n{a.content.strip()}")
            if "volumes" in selected and volumes:
                for v in volumes:
                    vh = _format_volume_heading(int(v.get("volumeOrder") or 1), str(v.get("title") or ""))
                    v_sub = [f"### {vh}"]
                    for label, key in (
                        ("卷功能", "volumeFunction"),
                        ("卷目标", "volumeGoal"),
                        ("主要障碍", "volumeObstacle"),
                        ("高潮兑现", "climaxPayoff"),
                    ):
                        val = str(v.get(key) or "").strip()
                        if val:
                            v_sub.append(f"- {label}：{val}")
                    out_lines.append("\n".join(v_sub))
            if "outlines" in selected and chapter_outlines:
                for item in chapter_outlines:
                    ol = item["outline"]
                    c_sub = [f"#### 第 {item['chapterOrder']} 章 · {item['chapterTitle']}"]
                    for label, key in (
                        ("章节功能", "chapterFunction"),
                        ("主角目标", "protagonistGoal"),
                        ("外部障碍", "externalObstacle"),
                        ("爽点兑现", "payoffBeat"),
                        ("章尾钩子", "chapterEndHook"),
                    ):
                        val = str(ol.get(key) or "").strip()
                        if val:
                            c_sub.append(f"- {label}：{val}")
                    out_lines.append("\n".join(c_sub))
            if len(out_lines) > 1:
                blocks.append("\n\n".join(out_lines))

        if "foreshadows" in selected and foreshadows:
            f_lines = ["## 六、伏笔台账"]
            for f in foreshadows:
                code = f"[{f['code']}] " if f.get("code") else ""
                head = f"- **{code}{f.get('title', '')}**（层级：{f.get('layer', 'mid')}，状态：{f.get('status', 'untriggered')}）"
                details = []
                if f.get("surfaceTrace"):
                    details.append(f"表层线索：{f['surfaceTrace']}")
                if f.get("truePointer"):
                    details.append(f"真实指向：{f['truePointer']}")
                f_lines.append(head + (f" — {'；'.join(details)}" if details else ""))
            blocks.append("\n".join(f_lines))

        if "timeline" in selected and timeline_events:
            t_lines = ["## 七、时间线事件"]
            for ev in timeline_events:
                st = f"[{ev['storyTime']}] " if ev.get("storyTime") else ""
                ch_tag = f"（第 {ev['chapterOrder']} 章）" if ev.get("chapterOrder") is not None else "（背景史）"
                line = f"- **{st}{ev.get('title', '')}** {ch_tag}"
                if ev.get("description"):
                    line += f"：{ev['description']}"
                if ev.get("impact"):
                    line += f" ｜ 后果：{ev['impact']}"
                t_lines.append(line)
            blocks.append("\n".join(t_lines))

        if "notes" in selected:
            note_assets = [a for a in assets if a.type == "note" and (a.content or "").strip()]
            if note_assets:
                n_lines = ["## 八、创作便签与禁忌"]
                for a in note_assets:
                    n_lines.append(f"### {a.title}\n\n{a.content.strip()}")
                blocks.append("\n\n".join(n_lines))

        return "\n\n".join(blocks) + "\n"
