"""Dual-target benchmark source text extraction service (v1.3 M3-1 / AC-01~AC-03).

Extracts BOTH a StyleService profile preview AND 6-category structured literary
materials from uploaded ``.txt`` / ``.md`` / ``.docx`` files (<= 10 MB) or pasted
text (>= 150 non-whitespace chars), supporting:
- 0-Token deterministic rule mode (offline / no-key, S-04 「」『』 & —— compatible)
- LLM deep technique mode (up to 40 top candidates, de-named <= 80-char micro-examples,
  graceful fallback flag on LLM failure)
- Quality gate: qualityScore < 45 / < 15 chars / fatal AI clichés default to isNoise=True, selected=False
- Commit limit: <= 80 selected items per commit, 30-min TTL / max 20 preview cache
"""

from __future__ import annotations

import io
import logging
import re
import threading
import time
import uuid
import zipfile
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from ..llm import BaseLLMClient, LlmError, require_llm_configured
from ..llm.prompts import extract_json, source_extract_llm_messages
from ..schemas import (
    DomainError,
    SourceExtractCommitRequest,
    SourceExtractCommitResponse,
    SourceExtractItemPreview,
    SourceExtractPreviewResponse,
)
from .material_library_service import (
    STANDARD_MATERIAL_CATEGORIES,
    MaterialLibraryService,
    normalize_avoid_ai_words,
    validate_material_category,
)
from .style_service import (
    _AI_CLICHE_PATTERNS,
    _DASH_DIALOGUE_RE,
    _QUOTE_RE,
    StyleService,
    compute_fingerprint,
    extract_micro_scenes,
    synthesize_voice_constitution,
)
from .txt_import_service import ImportEncodingUnsupportedError, decode_txt_bytes

logger = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = 10 * 1024 * 1024
MAX_DOCX_ENTRIES = 500
MAX_DOCX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024
MIN_SOURCE_CHARS = 150
MAX_COMMIT_ITEMS = 80
MAX_LLM_CANDIDATES = 40
PREVIEW_TTL_SECONDS = 30 * 60
PREVIEW_MAX_ENTRIES = 20
ALLOWED_EXTENSIONS = frozenset({".txt", ".md", ".docx"})

_SENT_SPLIT_RE = re.compile(r"(?<=[。！？!?…])")
_NON_WS_RE = re.compile(r"\s+")

_CATEGORY_KEYWORDS: dict[str, tuple[str, ...]] = {
    "动作打斗": (
        "拳", "刀", "剑", "枪", "砸", "劈", "闪", "撞", "扑", "踢", "扣", "抓", "攥",
        "拧", "甩", "按", "抬", "退", "冲", "杀", "血", "骨裂", "破空", "咽喉", "反手",
    ),
    "环境渲染": (
        "雨", "雾", "风", "光", "影", "灯", "铁门", "墙", "窗", "街", "夜", "潮湿",
        "锈", "腥", "焦味", "回声", "闷热", "寒意", "死寂", "冷光", "檐", "水汽",
    ),
    "神态心理": (
        "指节", "喉结", "呼吸", "僵", "颤", "瞥", "盯", "眉心", "眼神", "咬", "咽",
        "停顿", "沉默", "盘算", "迟疑", "冷汗", "心底", "念头", "目光", "抿", "泛白",
    ),
    "对话潜台词": (
        "冷笑", "挑眉", "打断", "反问", "试探", "话锋", "接话", "低声", "哑着嗓子",
        "开口", "沉默", "说", "问", "答", "报价", "筹码", "底牌",
    ),
    "情绪张力与反转": (
        "竟然", "居然", "突然", "却", "反杀", "翻盘", "愣住", "变色", "僵住", "卡在",
        "倒退", "往回跳", "备份", "暴露", "揭穿", "没想到", "偏偏", "果然",
    ),
    "金句比喻": (
        "像", "仿佛", "犹如", "宛如", "似", "砂纸", "生锈", "锯片", "潮水", "深渊",
        "刀锋", "冰碴", "铁锈", "灰烬", "骨头",
    ),
}

_CATEGORY_DEFAULT_USAGE: dict[str, str] = {
    "环境渲染": "用光线、声音、气味与具体物件锚点侧面烘托气氛。",
    "动作打斗": "用短促动词与连续身体反应拉升画面感与节奏速度。",
    "神态心理": "用呼吸、指节、视线停顿外化内心波动，避免直白情绪词。",
    "对话潜台词": "以动作停顿或话锋反差承载对白潜台词，拒绝干瘪问答。",
    "情绪张力与反转": "先压低预期或铺陈细节，再以反常识信息差制造转折。",
    "金句比喻": "用具体原创感官意象作比喻，提升辨识度与记忆点。",
}

_CATEGORY_DEFAULT_PAIN_POINTS: dict[str, list[str]] = {
    "环境渲染": ["场景空", "AI味重"],
    "动作打斗": ["动作单薄", "节奏平"],
    "神态心理": ["情绪直白", "AI味重"],
    "对话潜台词": ["对话干", "信息解释生硬"],
    "情绪张力与反转": ["爽点不足", "转折生硬"],
    "金句比喻": ["AI味重", "结尾弱"],
}

_FATAL_CLICHE_PATTERNS = tuple(pat for pat, _adv, _w, tier in _AI_CLICHE_PATTERNS if tier == 1)
_ALL_CLICHE_PATTERNS = tuple(pat for pat, _adv, _w, _tier in _AI_CLICHE_PATTERNS)


class SourceTextTooShortError(DomainError):
    status_code: int = 400
    code: str = "SOURCE_TEXT_TOO_SHORT"

    def __init__(self, detail: str = "参考原文不足 150 字，请上传或粘贴更完整的样章片段后再提炼。") -> None:
        super().__init__(detail)


class ExtractPreviewExpiredError(DomainError):
    status_code: int = 404
    code: str = "EXTRACT_PREVIEW_EXPIRED"

    def __init__(self, detail: str = "本次提炼预览已过期，请重新上传原文生成预览。") -> None:
        super().__init__(detail)


class UploadInvalidTypeError(DomainError):
    status_code: int = 400
    code: str = "UPLOAD_INVALID_TYPE"

    def __init__(self, detail: str = "仅支持上传 .txt、.md 或 .docx 格式的参考原文。") -> None:
        super().__init__(detail)


class UploadTooLargeError(DomainError):
    status_code: int = 413
    code: str = "UPLOAD_TOO_LARGE"

    def __init__(self, detail: str = "参考原文文件超过 10 MB 大小上限，请拆分后上传。") -> None:
        super().__init__(detail)


def _count_effective_chars(text: str) -> int:
    return len(_NON_WS_RE.sub("", text or ""))


def parse_source_bytes(filename: str, raw_bytes: bytes) -> tuple[str, str]:
    """Validate extension/size and extract plain text from .txt/.md/.docx bytes."""
    ext = Path(filename or "").suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise UploadInvalidTypeError()
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise UploadTooLargeError()
    if not raw_bytes:
        raise SourceTextTooShortError()

    if ext in (".txt", ".md"):
        return decode_txt_bytes(raw_bytes)

    # .docx ZIP bomb & structure guard before passing to python-docx
    try:
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            infos = zf.infolist()
            if len(infos) > MAX_DOCX_ENTRIES:
                raise UploadTooLargeError("Word 文档内部结构过于复杂（超出 500 条目安全上限），请另存为纯文本后上传。")
            total_uncompressed = sum(max(0, int(info.file_size)) for info in infos)
            if total_uncompressed > MAX_DOCX_UNCOMPRESSED_BYTES:
                raise UploadTooLargeError("Word 文档解压后体积超过 50 MB 安全上限，请拆分后上传。")
    except UploadTooLargeError:
        raise
    except (zipfile.BadZipFile, zipfile.LargeZipFile, ValueError, OSError) as exc:
        raise ImportEncodingUnsupportedError("无法解析该 Word 文档（.docx），请确认为标准未加密文档后重试。") from exc

    # .docx pure paragraph text extraction (ignores macros/embedded binaries)
    try:
        import docx

        document = docx.Document(io.BytesIO(raw_bytes))
        paras = [p.text.strip() for p in document.paragraphs if p.text and p.text.strip()]
        return "\n\n".join(paras), "docx"
    except Exception as exc:
        raise ImportEncodingUnsupportedError("无法解析该 Word 文档（.docx），请确认为标准未加密文档后重试。") from exc


def _has_dialogue_structure(text: str) -> bool:
    return bool(_QUOTE_RE.search(text) or _DASH_DIALOGUE_RE.search(text))


def _classify_snippet(text: str) -> str:
    scores: dict[str, int] = {cat: 0 for cat in STANDARD_MATERIAL_CATEGORIES}
    if _has_dialogue_structure(text):
        scores["对话潜台词"] += 4
    for cat, kws in _CATEGORY_KEYWORDS.items():
        scores[cat] += sum(text.count(kw) for kw in kws)
    best_cat = max(STANDARD_MATERIAL_CATEGORIES, key=lambda c: scores[c])
    if scores[best_cat] <= 0:
        return "情绪张力与反转" if len(text) <= 60 else "环境渲染"
    return best_cat


def _score_snippet(text: str, category: str) -> tuple[int, bool, str]:
    """Return (quality_score 0..100, is_noise, noise_reason)."""
    eff_len = _count_effective_chars(text)
    if eff_len < 15:
        return 25, True, "片段过短（不足 15 字）"

    score = 50
    if 20 <= eff_len <= 180:
        score += 12
    elif eff_len > 220:
        score -= 10

    sensory_action = sum(text.count(kw) for kw in _CATEGORY_KEYWORDS["动作打斗"]) + sum(
        text.count(kw) for kw in _CATEGORY_KEYWORDS["环境渲染"]
    )
    score += min(18, sensory_action * 4)

    if _has_dialogue_structure(text):
        score += 10
    if any(ch in text for ch in ("像", "仿佛", "犹如", "似")):
        score += 6
    if any(ch in text for ch in ("！", "？", "……", "——")):
        score += 4
    if category == "金句比喻":
        score += 4

    fatal_hits = [p for p in _FATAL_CLICHE_PATTERNS if p in text]
    cliche_hits = [p for p in _ALL_CLICHE_PATTERNS if p in text]
    if fatal_hits:
        score -= 22 * len(fatal_hits)
    elif len(cliche_hits) >= 2:
        score -= 14

    score = max(0, min(100, score))
    if fatal_hits:
        return score, True, f"含高频 AI 套话「{fatal_hits[0]}」"
    if score < 45:
        return score, True, "质量分低于 45 分（疑似平淡流水账）"
    return score, False, ""


def _split_candidate_snippets(text: str) -> list[str]:
    paras = [p.strip() for p in re.split(r"\n+", (text or "").replace("\r\n", "\n")) if p.strip()]
    snippets: list[str] = []
    for para in paras:
        eff_len = _count_effective_chars(para)
        if eff_len == 0:
            continue
        if eff_len <= 180:
            snippets.append(para)
            continue
        sents = [s.strip() for s in _SENT_SPLIT_RE.split(para) if s.strip()]
        buf = ""
        for sent in sents:
            if buf and _count_effective_chars(buf) + _count_effective_chars(sent) > 160:
                snippets.append(buf.strip())
                buf = sent
            else:
                buf = f"{buf}{sent}"
        if buf.strip():
            snippets.append(buf.strip())
    deduped: list[str] = []
    seen: set[str] = set()
    for sn in snippets:
        norm = _NON_WS_RE.sub("", sn)
        if not norm or norm in seen:
            continue
        seen.add(norm)
        deduped.append(sn)
    return deduped


@dataclass
class _ExtractPreviewSession:
    preview_id: str
    created_at: float
    mode: str
    source_name: str
    source_work: str
    raw_text: str
    style_preview: dict[str, Any] | None
    items: list[SourceExtractItemPreview] = field(default_factory=list)
    llm_fallback_suggested: bool = False


class SourceExtractService:
    """Two-step preview/commit dual extraction for StyleService + MaterialLibraryService."""

    def __init__(
        self,
        style_service: StyleService,
        material_service: MaterialLibraryService,
        *,
        workspace: Any = None,
        llm: BaseLLMClient | None = None,
        feature_flags: Any = None,
        stats_service: Any = None,
        ttl_seconds: float = PREVIEW_TTL_SECONDS,
        max_previews: int = PREVIEW_MAX_ENTRIES,
    ) -> None:
        self._styles = style_service
        self._materials = material_service
        self._workspace = workspace
        self._llm = llm
        self._feature_flags = feature_flags
        self._stats = stats_service
        self._ttl = ttl_seconds
        self._max_previews = max_previews
        self._lock = threading.RLock()
        self._cache: dict[str, _ExtractPreviewSession] = {}

    def _evict_expired_locked(self, now_ts: float) -> None:
        expired = [pid for pid, sess in self._cache.items() if now_ts - sess.created_at > self._ttl]
        for pid in expired:
            self._cache.pop(pid, None)
        while len(self._cache) >= self._max_previews:
            oldest_key = min(self._cache, key=lambda k: self._cache[k].created_at)
            self._cache.pop(oldest_key, None)

    def _build_rule_items(self, text: str) -> list[SourceExtractItemPreview]:
        raw_snippets = _split_candidate_snippets(text)
        items: list[SourceExtractItemPreview] = []
        for idx, sn in enumerate(raw_snippets, start=1):
            cat = _classify_snippet(sn)
            q_score, is_noise, noise_reason = _score_snippet(sn, cat)
            eff_len = _count_effective_chars(sn)
            copy_risk = "low" if eff_len <= 40 else ("medium" if eff_len <= 100 else "high")
            items.append(
                SourceExtractItemPreview(
                    tempId=f"ext-{idx}",
                    category=cat,
                    text=sn[:240],
                    usage=_CATEGORY_DEFAULT_USAGE[cat],
                    painPoints=list(_CATEGORY_DEFAULT_PAIN_POINTS[cat]),
                    avoidAiWords="",
                    qualityScore=q_score,
                    copyRisk=copy_risk,  # type: ignore[arg-type]
                    isNoise=is_noise,
                    noiseReason=noise_reason,
                    selected=not is_noise,
                )
            )
        # Keep non-noise high-score items first, cap default selected at MAX_COMMIT_ITEMS (80)
        items.sort(key=lambda x: (1 if x.is_noise else 0, -x.quality_score))
        selected_count = 0
        for item in items:
            if item.selected:
                if selected_count >= MAX_COMMIT_ITEMS:
                    item.selected = False
                else:
                    selected_count += 1
        return items

    def _refine_with_llm(
        self, items: list[SourceExtractItemPreview]
    ) -> tuple[list[SourceExtractItemPreview], int, bool, str | None]:
        candidates = [it for it in items if not it.is_noise][:MAX_LLM_CANDIDATES]
        if not candidates or self._llm is None:
            return items, 0, False, None

        by_id = {it.temp_id: it for it in items}
        fallback_suggested = False
        warning: str | None = None
        batch_size = 8
        for start in range(0, len(candidates), batch_size):
            batch = candidates[start : start + batch_size]
            payload = [{"tempId": it.temp_id, "category": it.category, "text": it.text} for it in batch]
            try:
                resp = self._llm.chat(source_extract_llm_messages(payload), temperature=0.2, max_tokens=1600)
                parsed = extract_json(resp.text)
                if not isinstance(parsed, list):
                    fallback_suggested = True
                    warning = "部分批次模型返回格式异常，已保留 0-Token 规则提取结果，建议检查后入库或改用规则模式。"
                    continue
                for row in parsed:
                    if not isinstance(row, dict):
                        continue
                    tid = str(row.get("tempId") or "").strip()
                    target = by_id.get(tid)
                    if target is None:
                        continue
                    cat = str(row.get("category") or "").strip()
                    if cat in STANDARD_MATERIAL_CATEGORIES:
                        target.category = cat
                    new_text = str(row.get("text") or "").strip()
                    if new_text:
                        target.text = new_text[:80]
                    usage = str(row.get("usage") or "").strip()
                    if usage:
                        target.usage = usage[:120]
                    raw_avoid = row.get("avoidAiWords") if row.get("avoidAiWords") is not None else row.get("avoid_ai_words")
                    avoid_ai = normalize_avoid_ai_words(raw_avoid)
                    if avoid_ai:
                        target.avoid_ai_words = avoid_ai[:80]
                    pts = row.get("painPoints") or row.get("pain_points")
                    if isinstance(pts, list) and pts:
                        target.pain_points = [str(p).strip() for p in pts if str(p).strip()][:5]
                    if row.get("qualityScore") is not None:
                        try:
                            target.quality_score = max(0, min(100, int(row["qualityScore"])))
                        except (TypeError, ValueError):
                            pass
                    cr = str(row.get("copyRisk") or "").strip().lower()
                    if cr in ("low", "medium", "high"):
                        target.copy_risk = cr  # type: ignore[assignment]
            except LlmError:
                raise
            except Exception:
                logger.warning("SourceExtract LLM batch failed; preserving rule items", exc_info=True)
                fallback_suggested = True
                warning = "AI 深度提炼暂不可用，已保留 0-Token 规则提取结果，可一键改用规则模式。"
        return items, len(candidates), fallback_suggested, warning

    def preview(
        self,
        *,
        file_bytes: bytes | None = None,
        filename: str | None = None,
        text_content: str | None = None,
        mode: str = "rule",
        extract_style: bool = True,
        extract_materials: bool = True,
        name: str | None = None,
        source_work: str | None = None,
        project_id: str | None = None,
    ) -> SourceExtractPreviewResponse:
        clean_mode = "llm" if str(mode or "rule").strip().lower() == "llm" else "rule"
        file_ext = "paste"
        if file_bytes is not None:
            fname = filename or "source.txt"
            file_ext = Path(fname).suffix.lower().lstrip(".") or "txt"
            raw_text, _enc = parse_source_bytes(fname, file_bytes)
            src_name = (name or "").strip() or Path(fname).stem or "标杆样章"
        else:
            raw_text = (text_content or "").strip()
            src_name = (name or "").strip() or (source_work or "").strip() or "粘贴样章"

        char_count = _count_effective_chars(raw_text)
        if char_count < MIN_SOURCE_CHARS:
            raise SourceTextTooShortError()

        if clean_mode == "llm":
            if self._feature_flags is not None:
                self._feature_flags.require_enabled(
                    "llmDeepExtraction",
                    "AI 深度提炼已在设置中关闭，请切换为 0-Token 规则模式或前往开启。",
                )
            require_llm_configured(self._llm)

        items = self._build_rule_items(raw_text) if extract_materials else []
        llm_candidate_count = 0
        llm_fallback_suggested = False
        llm_warning: str | None = None
        if clean_mode == "llm" and items:
            items, llm_candidate_count, llm_fallback_suggested, llm_warning = self._refine_with_llm(items)

        style_preview: dict[str, Any] | None = None
        if extract_style:
            fp = compute_fingerprint(raw_text)
            scenes = extract_micro_scenes(raw_text, max_exemplars=20)
            const = synthesize_voice_constitution(
                fp,
                scenes,
                source_work=(source_work or "").strip() or src_name,
                llm=self._llm,
                use_llm=(clean_mode == "llm" and not llm_fallback_suggested),
            )
            if clean_mode == "llm" and str(const.get("sourceMode") or "") == "deterministic":
                llm_fallback_suggested = True
            style_preview = {
                "name": src_name,
                "sourceWork": (source_work or "").strip() or src_name,
                "fingerprint": fp,
                "voiceConstitution": const,
                "exemplarCount": len(scenes),
            }

        cat_counts: Counter[str] = Counter(it.category for it in items)
        noise_count = sum(1 for it in items if it.is_noise)
        preview_id = f"sext-{uuid.uuid4().hex[:12]}"
        now_ts = time.monotonic()
        with self._lock:
            self._evict_expired_locked(now_ts)
            self._cache[preview_id] = _ExtractPreviewSession(
                preview_id=preview_id,
                created_at=now_ts,
                mode=clean_mode,
                source_name=src_name,
                source_work=(source_work or "").strip() or src_name,
                raw_text=raw_text,
                style_preview=style_preview,
                items=items,
                llm_fallback_suggested=llm_fallback_suggested,
            )

        if self._stats is not None:
            try:
                self._stats.record_event(
                    "source_extract_previewed",
                    project_id=project_id or "",
                    numeric_value=float(len(items)),
                    meta={
                        "file_ext": file_ext if file_ext in ("txt", "md", "docx", "paste") else "txt",
                        "mode": clean_mode,
                        "char_count": char_count,
                        "item_count": len(items),
                        "noise_count": noise_count,
                        "fallback_suggested": llm_fallback_suggested,
                    },
                )
            except Exception:
                pass

        return SourceExtractPreviewResponse(
            previewId=preview_id,
            mode=clean_mode,  # type: ignore[arg-type]
            sourceName=src_name,
            charCount=char_count,
            llmCandidateCount=llm_candidate_count,
            stylePreview=style_preview,
            materialItems=items,
            categoryCounts=dict(cat_counts),
            noiseCount=noise_count,
            llmFallbackSuggested=llm_fallback_suggested,
            llmWarning=llm_warning,
        )

    def commit(self, request: SourceExtractCommitRequest) -> SourceExtractCommitResponse:
        with self._lock:
            now_ts = time.monotonic()
            session = self._cache.get(request.preview_id)
            if session is None or (now_ts - session.created_at > self._ttl):
                self._cache.pop(request.preview_id, None)
                raise ExtractPreviewExpiredError()

        selected_items = [it for it in request.items if it.selected]
        if len(selected_items) > MAX_COMMIT_ITEMS:
            raise DomainError(
                f"单次入库最多选择 {MAX_COMMIT_ITEMS} 条素材，当前已选 {len(selected_items)} 条，请取消勾选低分条目。",
                code="VALIDATION_ERROR",
                status_code=422,
            )

        validated_payloads: list[dict[str, Any]] = []
        if request.extract_materials:
            preview_map = {it.temp_id: it for it in session.items}
            for it in selected_items:
                cat = validate_material_category(it.category)
                orig = preview_map.get(it.temp_id)
                validated_payloads.append(
                    {
                        "type": "sentence",
                        "category": cat,
                        "text": it.text.strip(),
                        "usage": it.usage.strip(),
                        "painPoints": list(it.pain_points or []),
                        "avoidAiWords": normalize_avoid_ai_words(it.avoid_ai_words),
                        "qualityScore": orig.quality_score if orig else 60,
                        "copyRisk": orig.copy_risk if orig else "medium",
                    }
                )

        style_profile: dict[str, Any] | None = None
        if request.extract_style:
            style_name = (request.style_name or "").strip() or session.source_name
            style_profile = self._styles.extract_profile(
                name=style_name,
                sample_text=session.raw_text,
                source_work=session.source_work,
                project_id=request.project_id,
                bind_to_project=bool(request.project_id and request.auto_bind_to_project),
                use_llm=(session.mode == "llm" and not session.llm_fallback_suggested),
            )

        material_library = None
        if request.extract_materials and validated_payloads:
            lib_name = (request.library_name or "").strip() or f"{session.source_name}素材集"
            src_mode = "llm_extract" if session.mode == "llm" else "rule_extract"
            material_library = self._materials.create_extracted_library(
                name=lib_name,
                items=validated_payloads,
                project_id=request.project_id,
                source_mode=src_mode,
                source_work=session.source_work,
                link_to_project=bool(request.project_id and request.auto_bind_to_project),
            )

        bound = False
        if request.project_id and request.auto_bind_to_project:
            bound = bool(style_profile or material_library)
            if material_library is not None and self._workspace is not None:
                try:
                    ctx = self._workspace.get_context(request.project_id)
                    active_ids = list(ctx.active_material_library_ids or [])
                    if material_library.id not in active_ids:
                        active_ids.append(material_library.id)
                        self._workspace.update_context(
                            request.project_id,
                            activeMaterialLibraryIds=active_ids,
                        )
                except Exception:
                    pass

        with self._lock:
            self._cache.pop(request.preview_id, None)

        if self._stats is not None:
            try:
                self._stats.record_event(
                    "source_extract_committed",
                    project_id=request.project_id or "",
                    numeric_value=float(len(validated_payloads)),
                    meta={
                        "extract_style": bool(request.extract_style),
                        "extract_materials": bool(request.extract_materials),
                        "selected_items": len(validated_payloads),
                        "bound_to_project": bound,
                    },
                )
            except Exception:
                pass

        return SourceExtractCommitResponse(
            ok=True,
            styleProfile=style_profile,
            materialLibrary=material_library,
            boundToProject=bound,
        )
