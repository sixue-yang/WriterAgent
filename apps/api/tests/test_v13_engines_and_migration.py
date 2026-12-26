"""WriterAgent v1.3 WT-1 comprehensive tests:
- _migrate_v6 & materials.db _migrate_v2 idempotent upgrade + cascade delete (AC-26)
- FeatureFlagsService hot reload, 422 range guard, 403 FEATURE_DISABLED (AC-23)
- Unified PlagiarismGuard engine, exemptions, <30ms perf, Hunk annotations (AC-07, B-01)
- MaterialLibraryService 6<->16 bidirectional mapping w/ 感官描写 & star +8 (AC-04, B-02)
- SourceExtractService .txt/.md/.docx, S-04, <45 noise gate, <=80 cap, LLM fallback (AC-01~03)
- StyleService v1.3 per-1k normalization, 10 tier-1 rules, S-04 (AC-08, AC-09, B-03)
- Dual-engine WorkflowService/RevisionService/DiffService, deep 5 iron rules, G-06 (AC-04~07)
- writing_params CRUD, P1 <=180t, G-01 load_phase_refs(600) & 27 skill_refs (AC-10, AC-12, AC-13)
- EditorReviewService 3-tier gate, author_notes/foreshadows, OOC<=65, G-04, drift 409 (AC-14~16)
- StatsService privacy/clear & DemoSeedService record_stats=False/idempotent (AC-21, AC-22)
"""

from __future__ import annotations

import io
import json
import sqlite3
import time
import zipfile
from pathlib import Path

import docx
import pytest

from apps.api.writer_agent_api.knowledge.context_blocks import _est_tokens, build_context_blocks
from apps.api.writer_agent_api.llm import BaseLLMClient, LLMResponse
from apps.api.writer_agent_api.llm.prompt_loader import PHASE_REFS, load_phase_refs
from apps.api.writer_agent_api.schemas import (
    DomainError,
    EditorReviewRunRequest,
    FusionWorkflowRequest,
    MaterialSearchRequest,
    SourceExtractCommitItem,
    SourceExtractCommitRequest,
)
from apps.api.writer_agent_api.services.creation_service import ChapterLockedError
from apps.api.writer_agent_api.services.demo_seed_service import DemoSeedService
from apps.api.writer_agent_api.services.diagnosis_service import DiagnosisService
from apps.api.writer_agent_api.services.diff_service import (
    DiffService,
    RevisionConflictError,
    RevisionInvalidStateError,
)
from apps.api.writer_agent_api.services.editor_review_service import (
    ChapterTooShortForReviewError,
    EditorReviewAnnotationNotFoundError,
    EditorReviewService,
)
from apps.api.writer_agent_api.services.feature_flags_service import (
    FeatureDisabledError,
    FeatureFlagsService,
)
from apps.api.writer_agent_api.services.material_library_service import (
    MaterialInvalidCategoryError,
    MaterialLibraryService,
    STANDARD_MATERIAL_CATEGORIES,
    expand_material_categories,
)
from apps.api.writer_agent_api.services.memory_sync_service import MemorySyncService
from apps.api.writer_agent_api.services.plagiarism_guard import PlagiarismGuard
from apps.api.writer_agent_api.services.revision_service import RevisionService
from apps.api.writer_agent_api.services.source_extract_service import (
    ExtractPreviewExpiredError,
    SourceExtractService,
    SourceTextTooShortError,
    UploadInvalidTypeError,
    UploadTooLargeError,
    parse_source_bytes,
)
from apps.api.writer_agent_api.services.txt_import_service import ImportEncodingUnsupportedError
from apps.api.writer_agent_api.services.stats_service import StatsService
from apps.api.writer_agent_api.services.style_service import StyleService
from apps.api.writer_agent_api.services.summary_service import ChapterSummarizer
from apps.api.writer_agent_api.services.workflow_service import WorkflowService
from apps.api.writer_agent_api.services.workspace_service import (
    WorkspaceService,
    WritingParamsInvalidError,
)


class _RecordingLLM(BaseLLMClient):
    is_real = True
    is_stub = False

    def __init__(self, replies: list[str] | str = "改写后的全新原创句子。") -> None:
        self._replies = [replies] if isinstance(replies, str) else list(replies)
        self.calls: list[list[dict]] = []

    def chat(self, messages, *, temperature: float = 0.7, max_tokens: int | None = None) -> LLMResponse:
        self.calls.append(list(messages))
        idx = min(len(self.calls) - 1, len(self._replies) - 1)
        return LLMResponse(text=self._replies[idx])


class _FailingLLM(BaseLLMClient):
    is_real = True
    is_stub = False

    def chat(self, messages, *, temperature: float = 0.7, max_tokens: int | None = None) -> LLMResponse:
        raise RuntimeError("simulated timeout")


def _make_stack(tmp_path: Path, llm: BaseLLMClient | None = None):
    ff = FeatureFlagsService(tmp_path / "feature_flags.json")
    ms = MaterialLibraryService(tmp_path / "materials.db")
    ws = WorkspaceService(tmp_path / "workspace.db", ms)
    stats = StatsService(ws)
    pg = PlagiarismGuard(feature_flags=ff)
    ss = StyleService(tmp_path / "styles.db", llm=llm, plagiarism_guard=pg, workspace=ws, feature_flags=ff)
    diag = DiagnosisService(llm)
    rev = RevisionService(llm)
    wf = WorkflowService(ws, diag, ms, rev, llm, style_service=ss, plagiarism_guard=pg, feature_flags=ff, stats_service=stats)
    diff = DiffService(ws, feature_flags=ff, plagiarism_guard=pg, stats_service=stats)
    return ws, ms, ss, ff, pg, wf, diff, stats


def test_migrate_v6_and_materials_v2_idempotent_and_cascade(tmp_path: Path):
    ws_path = tmp_path / "v5_ws.db"
    mat_path = tmp_path / "v1_mat.db"
    # Minimal legacy v5 workspace DB (missing v6 columns/tables)
    c = sqlite3.connect(ws_path)
    c.executescript(
        """
        CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, genre TEXT NOT NULL DEFAULT '',
            state TEXT NOT NULL DEFAULT '', story_core TEXT NOT NULL DEFAULT '',
            intake_status TEXT NOT NULL DEFAULT 'not_started', intake_data TEXT NOT NULL DEFAULT '{}',
            current_phase TEXT, phase_updated_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE chapters (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
            chapter_order INTEGER NOT NULL DEFAULT 0, content TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'draft', volume_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE chapter_outlines (chapter_id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
            chapter_function TEXT NOT NULL DEFAULT '', protagonist_goal TEXT NOT NULL DEFAULT '',
            external_obstacle TEXT NOT NULL DEFAULT '', internal_obstacle TEXT NOT NULL DEFAULT '',
            scene_sequence TEXT NOT NULL DEFAULT '[]', info_release TEXT NOT NULL DEFAULT '[]',
            payoff_beat TEXT NOT NULL DEFAULT '', foreshadow_actions TEXT NOT NULL DEFAULT '[]',
            chapter_end_hook TEXT NOT NULL DEFAULT '', state_change TEXT NOT NULL DEFAULT '',
            participants TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'draft',
            created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '');
        CREATE TABLE revisions (id TEXT PRIMARY KEY, run_id TEXT NOT NULL, project_id TEXT NOT NULL,
            chapter_id TEXT, source_text TEXT NOT NULL, revised_text TEXT NOT NULL,
            change_summary TEXT NOT NULL DEFAULT '[]', used_material_ids TEXT NOT NULL DEFAULT '[]',
            risk_warnings TEXT NOT NULL DEFAULT '[]', diagnosis_payload TEXT NOT NULL DEFAULT '{}',
            retrieval_payload TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
        INSERT INTO projects VALUES ('p-old', '旧书', '玄幻', '连载中', '旧核', 'completed', '{}', 'body', '', '2026-01-01', '2026-01-01');
        """
    )
    c.commit()
    c.close()

    # Legacy materials.db missing v2 columns
    mc = sqlite3.connect(mat_path)
    mc.executescript(
        """
        CREATE TABLE material_libraries (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '', source_file_name TEXT NOT NULL DEFAULT '',
            item_count INTEGER NOT NULL DEFAULT 0, type_counts TEXT NOT NULL DEFAULT '{}',
            category_counts TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE materials (id TEXT PRIMARY KEY, library_id TEXT NOT NULL, external_id TEXT NOT NULL DEFAULT '',
            type TEXT NOT NULL, text TEXT NOT NULL, category TEXT NOT NULL, subcategory TEXT NOT NULL DEFAULT '',
            usage TEXT NOT NULL DEFAULT '', avoid_ai_words TEXT NOT NULL DEFAULT '', examples TEXT NOT NULL DEFAULT '[]',
            normalized_text TEXT NOT NULL, quality_score INTEGER NOT NULL DEFAULT 0,
            copy_risk TEXT NOT NULL DEFAULT 'unknown', duplicate_count INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
        """
    )
    mc.commit()
    mc.close()

    ms = MaterialLibraryService(mat_path)
    ws = WorkspaceService(ws_path, ms)
    ws._migrate_v6()
    ms._migrate_v2()
    proj = ws.get_project("p-old")
    assert proj.name == "旧书"
    assert proj.writing_params["targetWordsPerChapter"] == 3000
    tables = {r[0] for r in ws.conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    assert {"chapter_editor_reviews", "writing_stats_daily", "local_metric_events"} <= tables
    mat_cols = {r[1] for r in ms.conn.execute("PRAGMA table_info(materials)").fetchall()}
    assert {"source_type", "pain_points", "is_starred"} <= mat_cols

    # Cascade cleanup on delete_project
    ch = ws.create_chapter("p-old", "第1章", content="这是一段超过十个字的真实编辑内容。", record_stats=True)
    ws.save_editor_review(project_id="p-old", chapter_id=ch.id, chapter_content_hash="abc", overall_score=80, dimensions={}, summary="ok", annotations=[])
    StatsService(ws).record_event("style_used", project_id="p-old", numeric_value=1.0)
    ws.delete_project("p-old")
    assert ws.conn.execute("SELECT COUNT(*) FROM chapter_editor_reviews WHERE project_id='p-old'").fetchone()[0] == 0
    assert ws.conn.execute("SELECT COUNT(*) FROM writing_stats_daily WHERE project_id='p-old'").fetchone()[0] == 0
    assert ws.conn.execute("SELECT COUNT(*) FROM local_metric_events WHERE project_id='p-old'").fetchone()[0] == 0


def test_feature_flags_hot_reload_and_guard_effects(tmp_path: Path):
    ws, ms, ss, ff, pg, wf, diff, stats = _make_stack(tmp_path, _RecordingLLM())
    assert ff.get_flags().plagiarism_max_consecutive_chars == 12
    with pytest.raises(DomainError) as exc_info:
        ff.update_flags({"wordCountDropThresholdPct": 90})
    assert exc_info.value.status_code == 422

    ff.update_flags({"autoMemorySync": False, "wordCountDropThresholdPct": 25, "plagiarismMaxConsecutiveChars": 10, "editorReviewEnabled": False})
    ff2 = FeatureFlagsService(tmp_path / "feature_flags.json")
    assert ff2.get_flags().plagiarism_max_consecutive_chars == 10
    with pytest.raises(FeatureDisabledError) as fdis:
        ff2.require_enabled("editorReviewEnabled")
    assert fdis.value.status_code == 403 and fdis.value.code == "FEATURE_DISABLED"

    # MemorySyncService honors autoMemorySync=False
    msync = MemorySyncService(ws, ChapterSummarizer(ws, _RecordingLLM()), _RecordingLLM(), feature_flags=ff2)
    proj = ws.create_project("测试开关").project
    ch = ws.create_chapter(proj.id, "第1章", content="雨夜" * 400, record_stats=False)
    rec = msync.schedule(proj.id, ch.id, ch.content)
    assert rec.status == "idle"

    # DiffService honors hot threshold 25%
    triggered, _, _ = diff.guard_chapter_overwrite(proj.id, ch.id, "雨夜" * 280)
    assert triggered is True


def test_plagiarism_guard_exemptions_perf_and_hunk_annotation(tmp_path: Path):
    ff = FeatureFlagsService(tmp_path / "ff.json")
    guard = PlagiarismGuard(feature_flags=ff)
    ref = [{"sourceType": "material", "sourceName": "雾港集", "text": "雾气贴着锈蚀的铁栏杆缓缓向下淌落，像一截发潮的旧缆绳。"}]

    # >=12 chars consecutive -> high
    t0 = time.perf_counter()
    res_high = guard.check("他站在原地，雾气贴着锈蚀的铁栏杆缓缓向下淌落，没人说话。", ref)
    elapsed_ms = (time.perf_counter() - t0) * 1000
    assert res_high["level"] == "high"
    assert res_high["maxConsecutiveChars"] >= 12
    assert elapsed_ms < 30.0

    # Short paragraph <40 chars with only proper noun or short overlap -> safe (exempt ratio)
    res_short = guard.check("“雾港老灯塔”", [{"sourceType": "material", "sourceName": "参考", "text": "他走进雾港老灯塔检查了旧信号机。"}], whitelist_terms=["雾港老灯塔"])
    assert res_short["level"] == "safe" and res_short["shortTextExempt"] is True

    # Project proper noun masked even inside longer text
    res_noun = guard.check(
        "林栖站在海崖边的雾港老灯塔顶层俯瞰远处刚刚升起的红色信号灯，风声刮得铁窗作响。",
        [{"sourceType": "material", "sourceName": "参考", "text": "那座海崖边的雾港老灯塔顶层曾经燃起过三盏熄灭多年的旧油灯。"}],
        whitelist_terms=["雾港老灯塔"],
    )
    assert res_noun["level"] == "safe"

    # Idiom whitelist does not trigger false high
    idiom_res = guard.check(
        "他不由自主地停住脚步，毫不犹豫地推开木门，小心翼翼地望向走廊尽头。",
        [{"sourceType": "material", "sourceName": "参考", "text": "不由自主毫不犹豫小心翼翼若无其事大吃一惊面色一变。"}],
    )
    assert idiom_res["level"] == "safe"


def test_materials_6_to_16_bidirectional_recall_and_star(tmp_path: Path):
    ms = MaterialLibraryService(tmp_path / "materials.db")
    expanded = expand_material_categories(["环境渲染"])
    assert {"环境描写", "环境烘托", "感官描写", "环境渲染"} <= expanded
    assert "环境渲染" in expand_material_categories(["感官描写"])

    legacy_pkg = tmp_path / "legacy.json"
    legacy_pkg.write_text(
        json.dumps(
            {
                "packageInfo": {"id": "lib-legacy", "name": "旧16类库"},
                "materials": [
                    {"id": "1", "type": "sentence", "text": "海风裹着咸腥与铁锈味往领口里钻", "category": "感官描写", "usage": "嗅觉触觉落地"},
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    ms.import_file_path(str(legacy_pkg), project_id="p1")
    new_lib = ms.create_extracted_library(
        name="新6类库",
        project_id="p1",
        items=[
            {"category": "环境渲染", "text": "霓虹在积水里碎成一片发抖的红斑", "usage": "场景氛围烘托", "qualityScore": 70},
            {"category": "环境渲染", "text": "廊灯闪了两下把影子拉到门缝边缘", "usage": "场景氛围烘托", "qualityScore": 70},
        ],
    )
    samples = ms.list_material_samples(new_lib.id)
    starred_id = samples[1].id
    ms.set_material_starred(starred_id, True)

    res = ms.search(MaterialSearchRequest(libraryIds=["lib-legacy", new_lib.id], needCategories=["环境渲染"], limit=10))
    hit_cats = {h.category for h in res.hits}
    assert "感官描写" in hit_cats and "环境渲染" in hit_cats
    starred_hit = next(h for h in res.hits if h.id == starred_id)
    other_hit = next(h for h in res.hits if h.id == samples[0].id)
    assert starred_hit.score >= other_hit.score + 7.9

    with pytest.raises(MaterialInvalidCategoryError) as err:
        ms.create_extracted_library(name="bad", items=[{"category": "不存在分类", "text": "任意文本内容至少几个字"}])
    assert err.value.status_code == 400 and err.value.code == "MATERIAL_INVALID_CATEGORY"


def test_source_extract_formats_noise_gate_limits_and_fallback(tmp_path: Path):
    ws, ms, ss, ff, pg, wf, diff, stats = _make_stack(tmp_path, _FailingLLM())
    svc = SourceExtractService(ss, ms, workspace=ws, llm=_FailingLLM(), feature_flags=ff, stats_service=stats)
    proj = ws.create_project("双提炼测试").project

    sample = (
        "「三点零七分。」门外传来一声低笑，潮湿的鞋底在铁板上顿了半秒。\n\n"
        "他攥着浸油的旧纸条，指节泛白，喉结动了一下，反手拧过老电台的铜旋钮——\n\n"
        "——我怕接通以后，听筒里喊的还是我自己的名字。\n\n"
        "电流刺啦炸开，像生锈的锯片划过铁皮檐，雨点啪啪敲碎了窗口的红光。\n\n"
        "他心中不由得涌起一股难以言喻的情绪，眼神微冷，空气仿佛凝固了。\n\n"
        "短。\n\n"
        "秒针卡在十二上颤了颤，竟然倒着往回跳了一格，走廊深处传来门锁轻响。"
    )
    # Invalid ext / too large / too short
    with pytest.raises(UploadInvalidTypeError):
        svc.preview(file_bytes=b"abc", filename="bad.exe")
    with pytest.raises(UploadTooLargeError):
        svc.preview(file_bytes=b"a" * (10 * 1024 * 1024 + 10), filename="big.txt")
    with pytest.raises(SourceTextTooShortError):
        svc.preview(text_content="不足一百五十字的极短样章。")

    # GB18030 .txt + DOCX parsing
    prev_gb = svc.preview(file_bytes=sample.encode("gb18030"), filename="gb.txt", mode="rule", project_id=proj.id)
    assert prev_gb.char_count >= 150 and prev_gb.noise_count >= 1
    assert any(it.is_noise and not it.selected for it in prev_gb.material_items)
    assert any("「三点零七分。」" in it.text and it.category == "对话潜台词" for it in prev_gb.material_items)

    buf = io.BytesIO()
    d = docx.Document()
    for p in sample.split("\n\n"):
        d.add_paragraph(p)
    d.save(buf)
    prev_docx = svc.preview(file_bytes=buf.getvalue(), filename="sample.docx", mode="rule", project_id=proj.id)
    assert len(prev_docx.material_items) >= 3

    # LLM failure fallback preserves rule items
    prev_llm = svc.preview(text_content=sample, mode="llm", project_id=proj.id)
    assert prev_llm.llm_fallback_suggested is True and prev_llm.material_items

    # >80 commit limit & expired preview
    too_many = [SourceExtractCommitItem(tempId=f"t{i}", selected=True, category="环境渲染", text=f"雨落在铁皮檐上的第{i}段描写") for i in range(81)]
    with pytest.raises(DomainError) as cap_err:
        svc.commit(SourceExtractCommitRequest(previewId=prev_gb.preview_id, projectId=proj.id, extractStyle=True, extractMaterials=True, items=too_many))
    assert cap_err.value.status_code == 422
    with pytest.raises(ExtractPreviewExpiredError):
        svc.commit(SourceExtractCommitRequest(previewId="missing-preview", items=[]))

    # Happy commit auto-binds both style & materials
    valid_items = [SourceExtractCommitItem(tempId=it.temp_id, selected=not it.is_noise, category=it.category, text=it.text, usage=it.usage) for it in prev_gb.material_items]
    committed = svc.commit(SourceExtractCommitRequest(previewId=prev_gb.preview_id, projectId=proj.id, autoBindToProject=True, extractStyle=True, styleName="雾港风", extractMaterials=True, libraryName="雾港库", items=valid_items))
    assert committed.ok and committed.bound_to_project and committed.style_profile and committed.material_library
    assert ss.get_project_binding(proj.id)["profileId"] == committed.style_profile["id"]
    assert committed.material_library.id in ws.get_context(proj.id).active_material_library_ids


def test_style_service_per1k_normalization_and_b03_rules(tmp_path: Path):
    ws, ms, ss, ff, pg, wf, diff, stats = _make_stack(tmp_path)
    clean_para = "雨点敲在铁皮檐上，陈默擦干手上的机油，把铜钥匙按进锁孔拧了半圈。门轴响了一声，屋里只剩一盏低垂的黄灯。"
    clean_4000 = ("\n\n".join([clean_para] * 80)) + "\n\n他不由得停了半拍，接着推开门。她忍不住瞥了眼钟表，没再多说。"
    r_clean = ss.scan_text(clean_4000)
    assert r_clean["scoringVersion"] == "v1.3-per1k"
    assert r_clean["deAiScore"] >= 88
    assert r_clean["effectiveChars"] >= 3500

    slop_500 = (
        "这不仅仅是一次试探更是一场对峙。他唇角微微上扬，眼神微冷，眼底闪过一抹寒光。"
        "空气中弥漫着一种危险的气息，仿佛在诉说着什么。一时间，整个大厅陷入了死一般的寂静。"
        "他心中涌起一股难以言喻的情绪，喉结上下滚动，喉结上下滚动。"
        "不是恐惧而是愤怒。不是退缩而是反击。张三说道。李四开口道。王五淡淡道。\n\n"
        "他知道，命运的齿轮悄然转动，一切才刚刚开始。"
    )
    r_slop = ss.scan_text(slop_500)
    assert r_slop["deAiScore"] <= 55
    hit_pats = " | ".join(h["pattern"] for h in r_slop["aiHits"])
    for expected in ("唇角微微上扬", "眼底闪过一抹", "空气中弥漫着一种", "仿佛在诉说着什么", "死一般的寂静", "喉结上下滚动", "同构对话标签"):
        assert expected in hit_pats, f"missing {expected} in {hit_pats}"
    assert any(hp.get("isEndingElevation") for hp in r_slop["hotspotParagraphs"])

    # S-04 corner quotes & em-dash dialogue ratio
    corner_text = "「你迟到了。」\n——路上起雾了。\n『那就别等天亮。』"
    r_corner = ss.scan_text(corner_text)
    assert r_corner["draftFingerprint"]["dialogueRatio"] > 0.5


def test_dual_engine_fusion_deep_rules_auto_rewrite_and_g06(tmp_path: Path):
    copied = "雾气贴着锈蚀的铁栏杆缓缓向下淌落，像一截发潮的旧缆绳。"
    diag_json = json.dumps({"scene": "日常", "function": "推进", "emotion": "紧张", "pacing": "慢", "problems": ["AI味重"], "materialQuery": "雾气 栏杆", "rewriteGoal": "具体动作外化"}, ensure_ascii=False)
    llm = _RecordingLLM(replies=[
        diag_json,  # call 0: diagnosis for medium fusion
        f"他站在廊边，{copied}",  # call 1: 1st revision triggers high plagiarism
        "他扣住潮冷的栏杆，海风把袖口吹得紧贴在手腕上。",  # call 2: auto-rewrite clean
        diag_json,  # call 3: diagnosis for deep fusion
        "廊下灯光昏暗，他收回视线。",  # call 4: deep revision
    ])
    ws, ms, ss, ff, pg, wf, diff, stats = _make_stack(tmp_path, llm)
    proj = ws.create_project("双引擎测试").project
    ch = ws.create_chapter(proj.id, "第1章", content="他站在廊边，空气仿佛凝固了，心里非常害怕。", record_stats=False)
    ss.extract_profile(name="民国冷峻", sample_text=(copied * 8) + "\n\n雨砸铁檐，她扣住扳机。", project_id=proj.id, bind_to_project=True, use_llm=False)
    lib = ms.create_extracted_library(name="动作库", project_id=proj.id, items=[{"category": "环境渲染", "text": copied, "usage": "湿度与触感烘托"}])
    ws.update_context(proj.id, activeMaterialLibraryIds=[lib.id])

    # Auto-rewrite triggered once when high plagiarism detected
    res = wf.run_fusion(FusionWorkflowRequest(projectId=proj.id, chapterId=ch.id, sourceText=ch.content, polishIntensity="medium"))
    rev = res.revision_record
    assert rev.status == "pending"
    assert rev.provenance["polishIntensity"] == "medium"
    assert rev.provenance["plagiarismGuard"]["autoRewritten"] is True
    assert rev.provenance["styleProfile"]["name"] == "民国冷峻"
    assert len(rev.provenance["usedMaterials"]) >= 1
    assert len(llm.calls) == 3

    # Deep mode injects all 5 iron rules & stays pending
    res_deep = wf.run_fusion(FusionWorkflowRequest(projectId=proj.id, chapterId=ch.id, sourceText=ch.content, polishIntensity="deep"))
    deep_prompt = "\n".join(m["content"] for m in llm.calls[4])
    for rule in ("禁改既定事实与时间线", "禁改已埋伏笔与关键道具", "禁改角色生死、伤势与修为境界", "禁改当前章 POV 视角", "禁改核心对白立场与信息量"):
        assert rule in deep_prompt
    assert res_deep.revision_record.status == "pending"

    # High-risk hunk default_accepted=False + G-06 rewrite_plagiarism_hunks guards
    llm_copy = _RecordingLLM(replies=[diag_json, f"他站在廊边，{copied}", "海雾压低了檐角，他退后半步收拢指节。"])
    ws2, ms2, ss2, ff2, pg2, wf2, diff2, stats2 = _make_stack(tmp_path / "g06", llm_copy)
    ff2.update_flags({"plagiarismAutoRewrite": False})
    p2 = ws2.create_project("G06测试").project
    c2 = ws2.create_chapter(p2.id, "第1章", content="他站在廊边看着外面。", record_stats=False)
    lib2 = ms2.create_extracted_library(name="源库", project_id=p2.id, items=[{"category": "环境渲染", "text": copied, "usage": "环境"}])
    ws2.update_context(p2.id, activeMaterialLibraryIds=[lib2.id])
    r2 = wf2.run_fusion(FusionWorkflowRequest(projectId=p2.id, chapterId=c2.id, sourceText=c2.content))
    d2 = diff2.get_revision_diff(p2.id, r2.revision_record.id)
    assert any(h.plagiarism_level == "high" and h.default_accepted is False for h in d2.hunks)

    # G-06: locked chapter -> 409 CHAPTER_LOCKED
    ws2.set_chapter_status(p2.id, c2.id, "locked")
    with pytest.raises(ChapterLockedError):
        wf2.rewrite_plagiarism_hunks(p2.id, r2.revision_record.id, diff_service=diff2)
    ws2.set_chapter_status(p2.id, c2.id, "draft")

    # Happy rewrite clears high risk; applied revision -> 409 REVISION_INVALID_STATE
    upd_rev, upd_diff = wf2.rewrite_plagiarism_hunks(p2.id, r2.revision_record.id, diff_service=diff2)
    assert upd_rev.provenance["plagiarismGuard"]["autoRewritten"] is True
    assert upd_diff.provenance["plagiarismGuard"]["level"] == "safe"
    diff2.apply_revision(p2.id, upd_rev.id)
    with pytest.raises(RevisionInvalidStateError) as st_err:
        wf2.rewrite_plagiarism_hunks(p2.id, upd_rev.id, diff_service=diff2)
    assert st_err.value.status_code == 409 and st_err.value.code == "REVISION_INVALID_STATE"


def test_writing_params_context_p1_and_g01_skill_refs(tmp_path: Path):
    ws, ms, ss, ff, pg, wf, diff, stats = _make_stack(tmp_path)
    proj = ws.create_project("参数测试书").project
    ch1 = ws.create_chapter(proj.id, "第1章", content="开篇正文。", record_stats=False)
    ch2 = ws.create_chapter(proj.id, "第2章", content="次章正文。", record_stats=False)

    with pytest.raises(WritingParamsInvalidError):
        ws.update_book_writing_params(proj.id, {"povMode": "omniscient"})
    with pytest.raises(DomainError) as range_err:
        ws.update_book_writing_params(proj.id, {"targetWordsPerChapter": 100})
    assert range_err.value.status_code == 422

    ws.update_book_writing_params(proj.id, {"targetWordsPerChapter": 3500, "povMode": "third_limited", "povCharacterName": "林栖", "platformPacing": "fanqie_fast", "goldenThreeChaptersGuard": True})
    ws.update_chapter_writing_params(proj.id, ch2.id, {"targetWordsPerChapter": 4500, "povMode": "multi_pov", "povCharacterName": "沈砚", "chapterTag": "volume_finale"})

    p1 = ws.get_writing_params(proj.id, ch1.id)["effectiveParams"]
    p2 = ws.get_writing_params(proj.id, ch2.id)["effectiveParams"]
    assert p1["targetWordsPerChapter"] == 3500 and p1["povCharacterName"] == "林栖"
    assert p2["targetWordsPerChapter"] == 4500 and p2["povCharacterName"] == "沈砚" and p2["chapterPacingRole"] == "volume_finale"

    assembly = build_context_blocks(proj.id, ws, chapter_id=ch1.id, current_phase="body")
    wp_block = next(b for b in assembly.blocks if b.id == "writing_params")
    assert wp_block.priority == 1 and wp_block.required is True and wp_block.est_tokens <= 180
    assert "视角铁律" in wp_block.text and "番茄锚点" in wp_block.text and "黄金三章" in wp_block.text

    # G-01: all 27 skill_refs <= 500 chars, zero legacy conflicts, load_phase_refs(600) zero truncation
    refs_dir = Path("apps/api/writer_agent_api/llm/skill_refs")
    md_files = sorted(refs_dir.glob("*.md"))
    assert len(md_files) == 27
    for f in md_files:
        txt = f.read_text(encoding="utf-8")
        assert len(txt) <= 500
        for bad in ("project_drafts", "9 阶段", "阶段门", "确认草案", ".md"):
            assert bad not in txt
    for phase in PHASE_REFS:
        loaded = load_phase_refs(phase, max_chars=600)
        assert loaded and "…（截断）" not in loaded


def test_editor_review_three_tier_g04_ooc_cap_and_drift_conflict(tmp_path: Path):
    review_json = json.dumps({
        "overallScore": 92,
        "summary": "开局紧张但存在致命 OOC 与伪钩子。",
        "dimensions": {
            "ooc": {"score": 40, "comment": "违背禁忌便签", "hasCriticalOoc": True},
            "pacing_payoff": {"score": 88, "comment": "节奏紧凑"},
            "density_bloat": {"score": 85, "comment": "密度良好"},
            "ending_hook": {"score": 80, "comment": "尾句口号化", "fakeHookPenalized": False},
        },
        "annotations": [
            {"id": "ann-1", "dimension": "ooc", "severity": "critical", "paragraphIndex": 99, "issueTitle": "角色越界", "diagnosis": "触犯底线", "actionableAdvice": "改为克制动作外化"}
        ],
    }, ensure_ascii=False)
    llm = _RecordingLLM(replies=[review_json, "他缓缓收回手，没有说话，指节抵在门板上。"])
    ws, ms, ss, ff, pg, wf, diff, stats = _make_stack(tmp_path, llm)
    er = EditorReviewService(ws, llm, workflow_service=wf, diff_service=diff, style_service=ss, feature_flags=ff, stats_service=stats)
    proj = ws.create_project("审稿测试书").project
    ws.create_story_asset(proj.id, "note", "禁忌便签", "严禁主角提前透露身份")
    ws.upsert_foreshadow(proj.id, "fore-1", {"code": "F001", "title": "旧铜钥匙", "status": "planted", "surfaceTrace": "缺齿钥匙", "truePointer": "开启暗室"})

    # G-04 alias compatibility
    assert EditorReviewRunRequest(chapterTag="transition").resolved_chapter_tag == "transition"
    assert EditorReviewRunRequest(chapterPacingRole="volume_finale").resolved_chapter_tag == "volume_finale"
    assert EditorReviewRunRequest(pacingRole="book_finale").resolved_chapter_tag == "book_finale"
    assert EditorReviewRunRequest(pacing_role="regular").resolved_chapter_tag == "regular"

    # Tier 1: <100 chars -> 400
    short_ch = ws.create_chapter(proj.id, "极短章", content="太短了。" * 10, record_stats=False)
    with pytest.raises(ChapterTooShortForReviewError) as e1:
        er.run_review(proj.id, short_ch.id)
    assert e1.value.status_code == 400 and e1.value.code == "CHAPTER_TOO_SHORT_FOR_REVIEW"

    # Tier 2: 100..299 chars -> 0-LLM quick_preview
    mid_ch = ws.create_chapter(proj.id, "快览章", content="雾港的雨声持续敲打铁皮檐，旧电台的红灯闪个不停。" * 6, record_stats=False)
    mid_res = er.run_review(proj.id, mid_ch.id)
    assert mid_res.review_mode == "quick_preview" and mid_res.review is None and len(llm.calls) == 0

    # Tier 3: >=300 chars -> full LLM w/ author_notes & foreshadows, OOC cap <=65, clamped index
    para_a = "雨夜的灯塔里非常安静，旧电台发出沙沙响声，他握紧手里的缺齿铜钥匙默默等待午夜到来。" * 9
    para_b = "这一刻，他发誓一定要变强，命运的齿轮已经悄然转动。"
    full_ch = ws.create_chapter(proj.id, "完整章", content=f"{para_a}\n\n{para_b}", record_stats=False)
    full_res = er.run_review(proj.id, full_ch.id, chapter_tag="regular")
    assert full_res.review_mode == "full_llm" and full_res.review is not None
    assert full_res.review.overall_score <= 65
    assert full_res.review.dimensions["ending_hook"].fake_hook_penalized is True
    assert full_res.review.annotations[0].paragraph_index == 2
    prompt_txt = "\n".join(m["content"] for m in llm.calls[0])
    assert "严禁主角提前透露身份" in prompt_txt and "旧铜钥匙" in prompt_txt

    # Happy polish_annotation
    polished = er.polish_annotation(proj.id, full_ch.id, full_res.review.id, "ann-1", polish_intensity="deep")
    assert polished.revision.status == "pending" and polished.diff.hunks

    # Missing annotation -> 404; locked chapter -> 409; drifted content -> 409 REVISION_CONFLICT
    with pytest.raises(EditorReviewAnnotationNotFoundError):
        er.polish_annotation(proj.id, full_ch.id, full_res.review.id, "no-such-ann")
    ws.set_chapter_status(proj.id, full_ch.id, "locked")
    with pytest.raises(ChapterLockedError):
        er.polish_annotation(proj.id, full_ch.id, full_res.review.id, "ann-1")
    ws.set_chapter_status(proj.id, full_ch.id, "draft")
    ws.update_chapter(proj.id, full_ch.id, content="完全重写的新第一段。\n\n完全重写的新第二段。", record_stats=False)
    with pytest.raises(RevisionConflictError):
        er.polish_annotation(proj.id, full_ch.id, full_res.review.id, "ann-1")

    ff.update_flags({"editorReviewEnabled": False})
    with pytest.raises(FeatureDisabledError):
        er.run_review(proj.id, full_ch.id)


def test_demo_seed_and_local_stats_privacy(tmp_path: Path):
    ws, ms, ss, ff, pg, wf, diff, stats = _make_stack(tmp_path)
    seeder = DemoSeedService(ws, stats_service=stats)
    demo1 = seeder.seed_demo_project()
    demo2 = seeder.seed_demo_project()
    assert demo1.project.id != demo2.project.id
    assert demo1.project.name == "雾港回声（体验版）"
    assert demo2.project.name == "雾港回声（体验版）(2)"
    # Demo seed uses record_stats=False -> zero todayWords inflation
    assert stats.get_local_stats(days=7).today_words == 0

    # Real user edit increments stats
    user_proj = ws.create_project("真实新书").project
    ws.create_chapter(user_proj.id, "第1章", content="真实手写的一段文字，一共二十个字左右吧。", record_stats=True)
    stats.record_event("material_used", project_id=user_proj.id, category="动作打斗", meta={"content": "严禁落盘正文", "apiKey": "sk-secret", "mode": "rule"})
    st = stats.get_local_stats(days=7)
    assert st.today_words > 0
    assert st.top_material_categories[0].category == "动作打斗"
    raw_meta = ws.conn.execute("SELECT meta_json FROM local_metric_events WHERE event_type='material_used'").fetchone()[0]
    assert "严禁落盘正文" not in raw_meta and "sk-secret" not in raw_meta

    stats.clear_local_stats()
    assert stats.get_local_stats(days=7).today_words == 0
    assert ws.get_project(user_proj.id).name == "真实新书"


def test_rev_r1_blocker_plagiarism_same_diagonal_after_single_char_substitution():
    """REV-R1 #1 [BLOCKER]: 9-char prefix + 1-char equal-length sub + 29-char copy on same diagonal must hit high."""
    pg = PlagiarismGuard()
    prefix_9 = "夜雨砸在锈蚀的铁门"
    tail_29 = "提着生锈煤油灯穿过潮湿窄巷直奔码头废弃仓库底层的暗格铜锁处"
    assert len(prefix_9) == 9 and len(tail_29) == 29
    ref_text = f"{prefix_9}他{tail_29}"
    cand_text = f"{prefix_9}她{tail_29}"
    report = pg.check(
        cand_text,
        [{"sourceType": "style", "sourceName": "标杆原文", "text": ref_text}],
    )
    assert report["level"] == "high"
    assert report["maxConsecutiveChars"] >= 29
    assert any(tail_29 in m["matchedText"] for m in report["matches"])


def test_rev_r1_major_docx_zip_bomb_and_corrupt_guard():
    """REV-R1 #2 [MAJOR]: corrupt .docx -> 400 IMPORT_ENCODING_UNSUPPORTED; >50MB or >500 entries -> 413 UPLOAD_TOO_LARGE."""
    # Corrupt / non-ZIP bytes
    with pytest.raises(ImportEncodingUnsupportedError) as bad_exc:
        parse_source_bytes("broken.docx", b"not-a-valid-zip-archive-bytes")
    assert bad_exc.value.status_code == 400
    assert bad_exc.value.code == "IMPORT_ENCODING_UNSUPPORTED"

    # Over 50 MB uncompressed payload (highly compressible zeros -> tiny ZIP, huge file_size)
    bomb_buf = io.BytesIO()
    with zipfile.ZipFile(bomb_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("word/document.xml", b"0" * (51 * 1024 * 1024))
    assert len(bomb_buf.getvalue()) < 1024 * 1024
    with pytest.raises(UploadTooLargeError) as size_exc:
        parse_source_bytes("bomb.docx", bomb_buf.getvalue())
    assert size_exc.value.status_code == 413
    assert size_exc.value.code == "UPLOAD_TOO_LARGE"

    # Over 500 archive entries
    many_buf = io.BytesIO()
    with zipfile.ZipFile(many_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for idx in range(505):
            zf.writestr(f"part_{idx}.xml", b"<p/>")
    with pytest.raises(UploadTooLargeError) as count_exc:
        parse_source_bytes("many_entries.docx", many_buf.getvalue())
    assert count_exc.value.status_code == 413
    assert count_exc.value.code == "UPLOAD_TOO_LARGE"


def test_rev_r1_major_avoid_ai_words_list_normalization_and_fallback_commit_zero_llm(tmp_path: Path):
    """REV-R1 #3 [MAJOR]: list avoidAiWords normalizes cleanly & fallback preview commit makes 0 extra LLM calls."""
    sample_text = (
        "夜雨敲打锈蚀铁门，潮湿的铁锈味沿着墙缝漫进走廊，林栖停在台阶前按住发颤的指节，听着远处码头传来低沉的汽笛余声。\n\n"
        "「账本早就不在阁楼里了。」顾沉倚着阴影低笑，声音像钝锯刮过生锈的铁皮，手里的铜钥匙在指尖慢悠悠转了半圈。\n\n"
        "林栖反手扣住腰间短刀，盯着窗台上倒扣的铜印反问：「那你为何亲自守在暗道口？三年前沉船的名单，你比谁都清楚。」\n\n"
        "屋内的冷光猛地一暗，早已停走的挂钟指针竟倒退了两格，阁楼上同时响起推窗声，一道暗红水痕顺着地板砖缝悄然渗出。"
    )
    # Part A: LLM returns list-typed avoidAiWords -> clean '、'-joined string in preview & materials.db
    llm_list = _RecordingLLM(
        replies=[
            json.dumps(
                [
                    {
                        "tempId": "ext-1",
                        "category": "环境渲染",
                        "text": "夜雨敲打锈蚀铁门，铁锈味漫进走廊。",
                        "usage": "用具体气味和声音侧面烘托压迫感",
                        "avoidAiWords": ["眼神微冷", "空气凝固"],
                        "painPoints": ["场景空"],
                        "qualityScore": 86,
                        "copyRisk": "low",
                    }
                ],
                ensure_ascii=False,
            ),
            json.dumps({"toneSummary": "冷峻短句", "rhythmRules": ["短句收尾"]}, ensure_ascii=False),
        ]
    )
    ws, ms, ss, ff, pg, wf, diff, stats = _make_stack(tmp_path / "list_case", llm_list)
    ext = SourceExtractService(ss, ms, workspace=ws, llm=llm_list, feature_flags=ff, stats_service=stats)
    prev = ext.preview(text_content=sample_text, mode="llm", extract_style=True, extract_materials=True)
    ext1 = next(it for it in prev.material_items if it.temp_id == "ext-1")
    assert ext1.avoid_ai_words == "眼神微冷、空气凝固"
    assert "[" not in ext1.avoid_ai_words and "'" not in ext1.avoid_ai_words

    comm = ext.commit(
        SourceExtractCommitRequest(
            previewId=prev.preview_id,
            extractStyle=False,
            extractMaterials=True,
            items=[
                SourceExtractCommitItem(
                    tempId=ext1.temp_id,
                    selected=True,
                    category=ext1.category,
                    text=ext1.text,
                    usage=ext1.usage,
                    painPoints=ext1.pain_points,
                    avoidAiWords=["眼神微冷", "空气凝固"],  # type: ignore[arg-type]
                )
            ],
        )
    )
    assert comm.material_library is not None
    stored_avoid = ms.conn.execute(
        "SELECT avoid_ai_words FROM materials WHERE library_id = ?",
        (comm.material_library.id,),
    ).fetchone()[0]
    assert stored_avoid == "眼神微冷、空气凝固"

    # Also verify direct MaterialLibraryService.create_extracted_library with list avoidAiWords
    direct_lib = ms.create_extracted_library(
        name="直写归一化验证",
        items=[
            {
                "category": "神态心理",
                "text": "他指节抵着桌沿慢慢收紧，呼吸却放得很轻。",
                "usage": "动作替代情绪词",
                "avoidAiWords": ["眼神微冷", "空气凝固"],
            }
        ],
    )
    direct_avoid = ms.conn.execute(
        "SELECT avoid_ai_words FROM materials WHERE library_id = ?",
        (direct_lib.id,),
    ).fetchone()[0]
    assert direct_avoid == "眼神微冷、空气凝固"

    # Part B: LLM preview failure fallback -> commit() must NOT call LLM again (0 extra calls)
    class _CountingFailingLLM(_FailingLLM):
        def __init__(self) -> None:
            self.calls: list[list[dict]] = []

        def chat(self, messages, *, temperature: float = 0.7, max_tokens: int | None = None) -> LLMResponse:
            self.calls.append(list(messages))
            return super().chat(messages, temperature=temperature, max_tokens=max_tokens)

    llm_fail = _CountingFailingLLM()
    ws2, ms2, ss2, ff2, pg2, wf2, diff2, stats2 = _make_stack(tmp_path / "fallback_case", llm_fail)
    ext2 = SourceExtractService(ss2, ms2, workspace=ws2, llm=llm_fail, feature_flags=ff2, stats_service=stats2)
    prev_fb = ext2.preview(text_content=sample_text, mode="llm", extract_style=True, extract_materials=True)
    assert prev_fb.llm_fallback_suggested is True
    calls_before_commit = len(llm_fail.calls)
    comm_fb = ext2.commit(
        SourceExtractCommitRequest(
            previewId=prev_fb.preview_id,
            extractStyle=True,
            extractMaterials=True,
            items=[
                SourceExtractCommitItem(
                    tempId=it.temp_id,
                    selected=it.selected,
                    category=it.category,
                    text=it.text,
                    usage=it.usage,
                )
                for it in prev_fb.material_items[:2]
            ],
        )
    )
    assert comm_fb.ok is True and comm_fb.style_profile is not None
    assert len(llm_fail.calls) == calls_before_commit


def test_rev_r1_minor_editor_review_syncs_has_critical_ooc_flag_from_annotations(tmp_path: Path):
    """REV-R1 #6 [MINOR]: critical OOC annotation must sync dimensions.ooc.hasCriticalOoc = True even if LLM omits it."""
    review_json = json.dumps(
        {
            "overallScore": 88,
            "summary": "发现致命 OOC 批注。",
            "dimensions": {
                "ooc": {"score": 78, "comment": "语气偏离", "hasCriticalOoc": False},
                "pacing_payoff": {"score": 85, "comment": "节奏尚可"},
                "density_bloat": {"score": 84, "comment": "密度正常"},
                "ending_hook": {"score": 82, "comment": "钩子尚可"},
            },
            "annotations": [
                {
                    "id": "ann-ooc-crit",
                    "dimension": "ooc",
                    "severity": "critical",
                    "paragraphIndex": 1,
                    "issueTitle": "违反主角核心底线",
                    "diagnosis": "主角直接背叛了自己立下的誓言",
                    "actionableAdvice": "改为克制试探而非直接妥协",
                }
            ],
        },
        ensure_ascii=False,
    )
    llm = _RecordingLLM(replies=[review_json])
    ws, ms, ss, ff, pg, wf, diff, stats = _make_stack(tmp_path, llm)
    er = EditorReviewService(ws, llm, workflow_service=wf, diff_service=diff, style_service=ss, feature_flags=ff, stats_service=stats)
    proj = ws.create_project("OOC同步标记测试").project
    ch = ws.create_chapter(
        proj.id,
        "第 1 章 试探",
        content="雨夜的灯塔里非常安静，旧电台发出沙沙响声，他握紧手里的缺齿铜钥匙等待午夜到来。" * 9,
        record_stats=False,
    )
    res = er.run_review(proj.id, ch.id, chapter_tag="regular")
    assert res.review is not None
    assert res.review.overall_score <= 65
    assert res.review.dimensions["ooc"].has_critical_ooc is True
    # Also verify persisted GET response reflects hasCriticalOoc == True
    latest = er.get_latest_review(proj.id, ch.id)
    assert latest.review is not None
    assert latest.review.dimensions["ooc"].has_critical_ooc is True


def test_qa_r1_p1_batched_diagnosis_and_malformed_fallback():
    """QA-R1 [BUG-V13-5B-02 | P1]: 20-paragraph diagnosis batches to <=2 LLM calls & malformed JSON falls back safely."""
    from apps.api.writer_agent_api.schemas import DiagnoseRequest

    paragraphs = [f"第{i}段，林栖站在潮湿的雾港铁门前，心中非常压抑，气氛显得很诡异。" for i in range(1, 21)]
    source_text = "\n\n".join(paragraphs)

    class _BatchDiagLLM(BaseLLMClient):
        is_real = True
        is_stub = False

        def __init__(self, malformed: bool = False) -> None:
            self.calls: list[list[dict]] = []
            self.malformed = malformed

        def chat(self, messages, *, temperature: float = 0.7, max_tokens: int | None = None) -> LLMResponse:
            self.calls.append(list(messages))
            if self.malformed:
                return LLMResponse(text="not valid json {{{ broken response")
            user_msg = messages[-1]["content"]
            start = user_msg.find("[")
            items = json.loads(user_msg[start:])
            out = [
                {
                    "paragraphId": it["paragraphId"],
                    "scene": "揭秘",
                    "function": "推进",
                    "emotion": "紧绷",
                    "pacing": "中",
                    "problems": ["AI味重", "情绪直白"],
                    "materialQuery": f"雨夜 压抑 {it['paragraphId']}",
                    "rewriteGoal": f"改写 {it['paragraphId']}",
                }
                for it in items
            ]
            return LLMResponse(text=json.dumps(out, ensure_ascii=False))

    llm_ok = _BatchDiagLLM(malformed=False)
    diag_svc = DiagnosisService(llm_ok)
    res = diag_svc.diagnose(
        DiagnoseRequest(projectId="p1", chapterId="c1", sourceText=source_text, userGoal="去AI味")
    )
    assert len(llm_ok.calls) <= 2
    assert len(res.paragraphs) == 20
    assert [p.paragraph_id for p in res.paragraphs] == [f"p{i}" for i in range(1, 21)]
    assert res.paragraphs[0].rewrite_goal == "改写 p1"
    assert res.paragraphs[19].rewrite_goal == "改写 p20"

    # Malformed batch JSON must NOT raise and must return valid rule-diagnosed items for all 20 paragraphs
    llm_bad = _BatchDiagLLM(malformed=True)
    diag_bad = DiagnosisService(llm_bad)
    res_bad = diag_bad.diagnose(
        DiagnoseRequest(projectId="p1", chapterId="c1", sourceText=source_text, userGoal="去AI味")
    )
    assert len(llm_bad.calls) <= 2
    assert len(res_bad.paragraphs) == 20
    assert all(p.problems and p.need_categories for p in res_bad.paragraphs)


def test_qa_r1_p2_summary_json_retry_and_location_status_prompt(tmp_path: Path):
    """QA-R1 [5B-P2-4 & 5B-P2-5]: 1-time strict JSON retry recovers bad round 1; prompt asks for currentLocation/currentStatus."""
    from apps.api.writer_agent_api.knowledge.store import apply_character_state_changes
    from apps.api.writer_agent_api.llm.prompts import SUMMARIZE_CHAPTER_SYSTEM

    assert "currentLocation" in SUMMARIZE_CHAPTER_SYSTEM
    assert "currentStatus" in SUMMARIZE_CHAPTER_SYSTEM

    good_json = json.dumps(
        {
            "summary": "林栖潜入废旧灯塔拿到账本，左臂被暗箭擦伤。",
            "keyEvents": ["潜入灯塔", "夺回账本"],
            "charactersPresent": ["林栖"],
            "foreshadowingProgress": [],
            "characterStateChanges": [
                {
                    "name": "林栖",
                    "currentLocation": "雾港废旧灯塔顶层",
                    "currentStatus": "左臂轻伤，高度戒备",
                    "currentGoal": "核对账本名单",
                }
            ],
        },
        ensure_ascii=False,
    )
    llm_retry = _RecordingLLM(replies=["```json\n{broken json without closing", good_json])
    ws, ms, ss, ff, pg, wf, diff, stats = _make_stack(tmp_path, llm_retry)
    proj = ws.create_project("摘要重试测试").project
    ws.upsert_character(proj.id, "char-lin", {"name": "林栖", "storyRole": "protagonist"})
    ch = ws.create_chapter(proj.id, "第 1 章 潜入", content="林栖攀上废旧灯塔顶层，左臂被擦伤。", record_stats=False)

    summarizer = ChapterSummarizer(ws, llm_retry)
    result = summarizer.summarize_via_llm_only(proj.id, ch.title, ch.content)
    assert result is not None
    assert len(llm_retry.calls) == 2
    assert "废旧灯塔" in result["summary"]

    count = apply_character_state_changes(ws, proj.id, ch.id, result["characterStateChanges"])
    assert count == 1
    states = ws.get_effective_character_states_before(proj.id, target_chapter_order=None)
    lin_state = next(s for s in states if s["characterId"] == "char-lin")
    assert lin_state["currentLocation"] == "雾港废旧灯塔顶层"
    assert lin_state["currentStatus"] == "左臂轻伤，高度戒备"
