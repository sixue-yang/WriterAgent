"""WriterAgent v1.2 WT-1 comprehensive tests:
- SQLite _migrate_v5 idempotent upgrade from legacy v4 DB (AC-31, ADR #2)
- Character states incremental merge, alias compat, real-time cross-chapter rollback, flashback/deceased guard (AC-01, AC-02, B-02)
- Dynamic Context Engine V2: P0~P5 caps, author_notes never dropped, world_iron_rules <= 800 (AUD-01),
  2-char dual-path lore recall (AC-03, AC-04, B-01), >8 dynamic chars (AC-05),
  anti-future-spoiler + 600-800 aligned tail + cross-volume transition (AC-06, B-02)
- Foreshadow dual-table sync, anti-false-close resolved guard & overdue top-sorting (AC-07, B-03)
- verify_service & creation_service V2 table injection + legacy fallback (AC-08)
- Timeline & Lore CRUD, enum validation, IDOR & FTS5 sync (AC-09)
- Volume ownership + locked chapter compat + relationship constraints (AC-16, AC-19)
- DiffService: unified 1-based paragraph split, single/multi-segment patch, AUD-06 short dialogue exemption,
  word-count drop guard, AUD-04 forceOverwrite/force_overwrite schemas, hunk apply/reject/rollback/conflict,
  revision pagination beyond 20 (AC-10 ~ AC-14, B-04)
- WorkflowService multi-paragraph material aggregation & read-only surrounding context (AC-14, B-04)
- TxtImportService: UTF-16/UTF-8/GB18030, heading variants, 4 dialogue anti-mis-split guardrails,
  P0 upward merge & skip notice, >2000 limit, expired preview, zero LLM storm (AC-23, B-05)
- Multi-conversation CRUD + auto-title & 100-chapter lazy workspace < 120 KB (AC-24, AC-25)
"""

from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path

import pytest

from apps.api.writer_agent_api.knowledge.context_blocks import (
    _est_tokens,
    build_context_blocks,
)
from apps.api.writer_agent_api.knowledge.store import RealKnowledgeStore
from apps.api.writer_agent_api.llm import BaseLLMClient, LLMResponse
from apps.api.writer_agent_api.schemas import (
    DiagnoseRequest,
    DiagnoseResponse,
    FusionWorkflowRequest,
    MaterialHit,
    MaterialSearchRequest,
    MaterialSearchResponse,
    ParagraphDiagnosis,
    RevisionApplyRequest,
    RevisionRollbackRequest,
    TxtImportCommitChapterItem,
    TxtImportCommitRequest,
)
from apps.api.writer_agent_api.services.creation_service import (
    ChapterLockedError,
    CreationService,
)
from apps.api.writer_agent_api.services.diagnosis_service import DiagnosisService
from apps.api.writer_agent_api.services.diff_service import (
    DiffService,
    RevisionConflictError,
    RevisionInvalidStateError,
    RevisionRollbackUnavailableError,
    SegmentAmbiguousError,
    SegmentNotFoundError,
    WordCountDropGuardError,
    split_paragraphs,
)
from apps.api.writer_agent_api.services.material_library_service import MaterialLibraryService
from apps.api.writer_agent_api.services.memory_sync_service import MemorySyncService
from apps.api.writer_agent_api.services.revision_service import RevisionService
from apps.api.writer_agent_api.services.style_service import _split_paragraphs as style_split_paragraphs
from apps.api.writer_agent_api.services.summary_service import ChapterSummarizer
from apps.api.writer_agent_api.services.txt_import_service import (
    ImportChapterLimitExceededError,
    ImportEmptyFileError,
    ImportEncodingUnsupportedError,
    ImportPreviewExpiredError,
    TxtImportService,
)
from apps.api.writer_agent_api.services.verify_service import ConsistencyVerifier
from apps.api.writer_agent_api.services.workflow_service import WorkflowService
from apps.api.writer_agent_api.services.workspace_service import (
    LoreInvalidCategoryError,
    RelationshipDuplicateError,
    RelationshipSelfLoopError,
    WorkspaceService,
)


def _make_ws(tmp_path: Path, name: str = "workspace.db") -> tuple[WorkspaceService, MaterialLibraryService]:
    ms = MaterialLibraryService(tmp_path / "materials.db")
    ws = WorkspaceService(tmp_path / name, ms)
    return ws, ms


class _CountingFakeLLM(BaseLLMClient):
    is_real = True
    is_stub = False

    def __init__(self, reply: str = "{}") -> None:
        self.reply = reply
        self.calls: int = 0

    def chat(self, messages, *, temperature: float = 0.7, max_tokens: int | None = None) -> LLMResponse:
        self.calls += 1
        return LLMResponse(text=self.reply)


# ── 1. Legacy v4 DB -> _migrate_v5 Idempotent Upgrade (AC-31, ADR #2) ─────────


def test_migrate_v5_from_legacy_v4_db_is_lossless_and_idempotent(tmp_path: Path):
    db_path = tmp_path / "legacy_v4.db"
    conn = sqlite3.connect(db_path)
    conn.executescript(
        """
        CREATE TABLE projects (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, genre TEXT NOT NULL DEFAULT '',
            state TEXT NOT NULL DEFAULT '', story_core TEXT NOT NULL DEFAULT '',
            intake_status TEXT NOT NULL DEFAULT 'not_started', intake_data TEXT NOT NULL DEFAULT '{}',
            current_phase TEXT, phase_updated_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE chapters (
            id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
            chapter_order INTEGER NOT NULL DEFAULT 0, content TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'draft', volume_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE story_assets (
            id TEXT PRIMARY KEY, project_id TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL,
            content TEXT NOT NULL DEFAULT '', subtype TEXT NOT NULL DEFAULT '', parent_id TEXT,
            structured_data TEXT NOT NULL DEFAULT '{}', sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE characters (
            id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL,
            aliases TEXT NOT NULL DEFAULT '[]', story_role TEXT NOT NULL DEFAULT 'supporting',
            faction TEXT NOT NULL DEFAULT '', primary_function TEXT NOT NULL DEFAULT '',
            secondary_function TEXT NOT NULL DEFAULT '', entry_necessity TEXT NOT NULL DEFAULT '',
            external_goal TEXT NOT NULL DEFAULT '', internal_gap TEXT NOT NULL DEFAULT '',
            fear_loss TEXT NOT NULL DEFAULT '', false_belief TEXT NOT NULL DEFAULT '',
            true_need TEXT NOT NULL DEFAULT '', default_strategy TEXT NOT NULL DEFAULT '',
            decision_bias TEXT NOT NULL DEFAULT '', bottom_line TEXT NOT NULL DEFAULT '',
            breakdown_trigger TEXT NOT NULL DEFAULT '', pressure_default TEXT NOT NULL DEFAULT '',
            arc_start TEXT NOT NULL DEFAULT '', arc_vol1 TEXT NOT NULL DEFAULT '',
            arc_mid TEXT NOT NULL DEFAULT '', arc_end TEXT NOT NULL DEFAULT '',
            world_rule_refs TEXT NOT NULL DEFAULT '[]', sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE character_states (
            id TEXT PRIMARY KEY, project_id TEXT NOT NULL, character_id TEXT NOT NULL, chapter_id TEXT NOT NULL,
            current_identity TEXT NOT NULL DEFAULT '', current_goal TEXT NOT NULL DEFAULT '',
            current_resource TEXT NOT NULL DEFAULT '', current_relationship_change TEXT NOT NULL DEFAULT '',
            current_public_image TEXT NOT NULL DEFAULT '', current_secret TEXT NOT NULL DEFAULT '',
            last_major_change_chapter TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            UNIQUE(character_id, chapter_id)
        );
        CREATE TABLE foreshadows (
            id TEXT PRIMARY KEY, project_id TEXT NOT NULL, code TEXT NOT NULL DEFAULT '',
            layer TEXT NOT NULL DEFAULT 'mid', foreshadow_type TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL DEFAULT '', surface_trace TEXT NOT NULL DEFAULT '',
            true_pointer TEXT NOT NULL DEFAULT '', misdirection TEXT NOT NULL DEFAULT '',
            bound_characters TEXT NOT NULL DEFAULT '[]', bound_world_rule TEXT NOT NULL DEFAULT '',
            resolve_target_emotion TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'untriggered',
            planted_chapter_id TEXT, advance_nodes TEXT NOT NULL DEFAULT '[]',
            target_resolve_chapter_id TEXT, sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE foreshadowing_events (
            id TEXT PRIMARY KEY, project_id TEXT NOT NULL, chapter_id TEXT NOT NULL,
            chapter_order INTEGER, action TEXT NOT NULL, description TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE agent_runs (
            id TEXT PRIMARY KEY, project_id TEXT NOT NULL, chapter_id TEXT, kind TEXT NOT NULL,
            status TEXT NOT NULL, goal TEXT NOT NULL DEFAULT '', context_snapshot TEXT NOT NULL DEFAULT '{}',
            input_payload TEXT NOT NULL DEFAULT '{}', result_payload TEXT NOT NULL DEFAULT '{}',
            result_summary TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE revisions (
            id TEXT PRIMARY KEY, run_id TEXT NOT NULL, project_id TEXT NOT NULL, chapter_id TEXT,
            source_text TEXT NOT NULL, revised_text TEXT NOT NULL, change_summary TEXT NOT NULL DEFAULT '[]',
            used_material_ids TEXT NOT NULL DEFAULT '[]', risk_warnings TEXT NOT NULL DEFAULT '[]',
            diagnosis_payload TEXT NOT NULL DEFAULT '{}', retrieval_payload TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL
        );
        CREATE TABLE conversations (
            id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE messages (
            id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, project_id TEXT NOT NULL,
            role TEXT NOT NULL, content TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL
        );
        INSERT INTO projects VALUES ('proj-old', '老书', '玄幻', '连载中', '旧核', 'completed', '{}', 'body', NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        INSERT INTO chapters VALUES ('ch-old-1', 'proj-old', '第1章', 1, '老正文内容', 'draft', NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        INSERT INTO characters (id, project_id, name, story_role, created_at, updated_at) VALUES ('char-old-1', 'proj-old', '韩立', 'protagonist', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        INSERT INTO character_states VALUES ('cs-old-1', 'proj-old', 'char-old-1', 'ch-old-1', '外门弟子', '筑基', '掌天瓶', '', '', '小绿瓶秘密', NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        INSERT INTO foreshadows (id, project_id, code, title, status, created_at, updated_at) VALUES ('fs-old-1', 'proj-old', 'F001', '掌天瓶来历', 'planted', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        INSERT INTO foreshadowing_events VALUES ('fe-old-1', 'proj-old', 'ch-old-1', 1, 'planted', '神秘绿瓶', '2026-01-01T00:00:00Z');
        INSERT INTO agent_runs (id, project_id, chapter_id, kind, status, created_at, updated_at) VALUES ('run-old-1', 'proj-old', 'ch-old-1', 'fusion', 'succeeded', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        INSERT INTO revisions VALUES ('rev-old-1', 'run-old-1', 'proj-old', 'ch-old-1', '旧文', '新文', '["润色"]', '[]', '[]', '{}', '{}', '2026-01-01T00:00:00Z');
        INSERT INTO conversations VALUES ('conv-old-1', 'proj-old', '老会话', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        """
    )
    conn.commit()
    conn.close()

    ms = MaterialLibraryService(tmp_path / "materials.db")
    ws = WorkspaceService(db_path, ms)
    try:
        # Idempotent re-run must not raise
        ws._migrate_v5()
        ws._migrate_v5()

        # Verify legacy revision defaults to status='applied' (ADR #2)
        old_rev = ws.get_revision("rev-old-1", project_id="proj-old")
        assert old_rev.status == "applied"
        assert old_rev.source_text == "旧文"

        # Verify legacy character_state retained & new columns populated with defaults
        old_states = ws.list_character_states_for_chapter("ch-old-1", project_id="proj-old")
        assert len(old_states) == 1
        assert old_states[0]["currentIdentity"] == "外门弟子"
        assert old_states[0]["currentLocation"] == ""
        assert old_states[0]["currentStatus"] == ""
        assert old_states[0]["isFlashback"] is False

        # Verify legacy foreshadow has actualResolveChapterId
        old_fs = ws.list_foreshadows("proj-old")
        assert len(old_fs) == 1
        assert "actualResolveChapterId" in old_fs[0]

        # Verify legacy foreshadowing_event has sync_status='pending'
        old_events = ws.list_foreshadowing_events("proj-old")
        assert old_events[0]["sync_status"] == "pending"

        # Verify new v5 tables work + FTS auto-rebuild when out of sync
        ws.upsert_lore_entry("proj-old", "lore-1", {"category": "power_system", "name": "金丹", "aliases": ["内丹"], "summary": "修仙大境界"})
        with ws.conn:
            ws.conn.execute("DELETE FROM lore_entries_fts")
        ws._migrate_v5()
        fts_cnt = ws.conn.execute("SELECT COUNT(*) AS cnt FROM lore_entries_fts").fetchone()["cnt"]
        assert fts_cnt == 1

        # Verify cascade cleanup on delete_chapter and delete_project
        ws.upsert_timeline_event("proj-old", "tl-1", {"title": "初入宗门", "chapterId": "ch-old-1", "storyTime": "元年"})
        ws.upsert_foreshadow("proj-old", "fs-old-1", {"plantedChapterId": "ch-old-1", "targetResolveChapterId": "ch-old-1", "actualResolveChapterId": "ch-old-1"})
        ws.delete_chapter("proj-old", "ch-old-1")
        tl_after = ws.get_timeline_event("proj-old", "tl-1")
        assert tl_after["chapterId"] is None
        fs_after = ws.list_foreshadows("proj-old")[0]
        assert fs_after["plantedChapterId"] is None
        assert fs_after["targetResolveChapterId"] is None
        assert fs_after["actualResolveChapterId"] is None

        ws.delete_project("proj-old")
        assert ws.conn.execute("SELECT COUNT(*) FROM lore_entries_fts WHERE project_id = 'proj-old'").fetchone()[0] == 0
        assert ws.conn.execute("SELECT COUNT(*) FROM timeline_events WHERE project_id = 'proj-old'").fetchone()[0] == 0
    finally:
        ws.close_all()
        ms.close_all()


# ── 2. AC-01 & AC-02: Character States Incremental Merge, Alias Compat, Flashback & Deceased ──


def test_ac01_ac02_character_states_incremental_merge_rollback_flashback_and_deceased(tmp_path: Path):
    ws, ms = _make_ws(tmp_path)
    try:
        pid = ws.create_project("长篇状态测试").project.id
        linqi = ws.upsert_character(pid, "char-linqi", {"name": "林栖", "storyRole": "protagonist"})
        laozhao = ws.upsert_character(pid, "char-laozhao", {"name": "老赵", "storyRole": "supporting"})

        ch1 = ws.create_chapter(pid, "第1章 报务室", chapter_order=1, content="第1章正文。" * 80)
        ch2 = ws.create_chapter(pid, "第2章 童年回忆", chapter_order=2, content="十年前的童年回忆。" * 80)
        ch3 = ws.create_chapter(pid, "第3章 拿到密钥", chapter_order=3, content="林栖拿到旧电台密钥。" * 80)
        ch4 = ws.create_chapter(pid, "第4章 老赵牺牲", chapter_order=4, content="老赵在码头掩护撤退阵亡。" * 80)
        ch5 = ws.create_chapter(pid, "第5章 调查推进", chapter_order=5, content="第5章推进线索。" * 80)

        # AC-02: 4-arg convenience overload + alias compatibility + incremental merge without wiping
        s1 = ws.upsert_character_state(
            pid,
            linqi["id"],
            ch1.id,
            {
                "currentIdentity": "夜班报务员",
                "currentGoal": "寻找姐姐",
                "secret": "左眼可见电波",
                "publicImage": "沉默寡言的新人",
            },
        )
        assert s1["currentIdentity"] == "夜班报务员"
        assert s1["currentSecret"] == "左眼可见电波"
        assert s1["currentPublicImage"] == "沉默寡言的新人"
        assert s1["publicImage"] == "沉默寡言的新人"

        # Partial update via 3-arg API using aliases -> must preserve existing identity/goal/secret!
        s1_updated = ws.upsert_character_state(
            pid,
            "cstate-partial",
            {
                "characterId": linqi["id"],
                "chapterId": ch1.id,
                "currentLocation": "灯塔",
                "relationshipChange": "与沈砚结盟",
            },
        )
        assert s1_updated["currentIdentity"] == "夜班报务员"
        assert s1_updated["currentGoal"] == "寻找姐姐"
        assert s1_updated["currentSecret"] == "左眼可见电波"
        assert s1_updated["currentLocation"] == "灯塔"
        assert s1_updated["currentRelationshipChange"] == "与沈砚结盟"

        # Ch2 flashback state (isFlashback=True) must NOT pollute later mainline chapters
        s2_fb = ws.upsert_character_state(
            pid,
            linqi["id"],
            ch2.id,
            {"currentLocation": "老家村口", "isFlashback": True},
        )
        assert s2_fb["isFlashback"] is True

        # Ch3 partial update using currentResources alias
        s3 = ws.upsert_character_state(
            pid,
            linqi["id"],
            ch3.id,
            {"currentResources": "旧电台密钥"},
        )
        assert s3["currentResource"] == "旧电台密钥"
        assert s3["currentResources"] == "旧电台密钥"

        # Ch4 老赵 deceased
        s4 = ws.upsert_character_state(
            pid,
            laozhao["id"],
            ch4.id,
            {"currentStatus": "阵亡（已死亡）"},
        )
        assert s4["isDeceased"] is True

        # Insert new chapter between Ch1 and Ch2 and reorder -> real-time JOIN chapters still works!
        ch_insert = ws.create_chapter(pid, "插章 暗潮", chapter_order=6, content="插章内容。" * 60)
        ws.reorder_chapters(pid, [ch1.id, ch_insert.id, ch2.id, ch3.id, ch4.id, ch5.id])
        ch5_reloaded = ws.get_chapter(pid, ch5.id)
        assert ch5_reloaded.chapter_order == 6

        eff = ws.get_effective_character_states_before(pid, target_chapter_order=ch5_reloaded.chapter_order)
        by_cid = {e["characterId"]: e for e in eff}
        lq = by_cid[linqi["id"]]
        assert lq["currentIdentity"] == "夜班报务员"
        assert lq["currentGoal"] == "寻找姐姐"
        assert lq["currentSecret"] == "左眼可见电波"
        assert lq["currentLocation"] == "灯塔"  # NOT polluted by Ch2 flashback "老家村口"!
        assert lq["currentResource"] == "旧电台密钥"
        assert lq["currentResources"] == "旧电台密钥"
        assert lq["currentRelationshipChange"] == "与沈砚结盟"

        lz = by_cid[laozhao["id"]]
        assert lz["isDeceased"] is True

        # Context V2 renders all fields & deceased guardrail
        asm = build_context_blocks(pid, ws, chapter_id=ch5.id, token_budget=6000)
        assert "夜班报务员" in asm.text
        assert "左眼可见电波" in asm.text
        assert "旧电台密钥" in asm.text
        assert "与沈砚结盟" in asm.text
        assert "老家村口" not in asm.text
        assert "严禁复活串场" in asm.text
    finally:
        ws.close_all()
        ms.close_all()


# ── 3. AC-03 ~ AC-06 + AUD-01: Dynamic Context V2, Caps, 2-Char Dual-Path Lore, Anti-Spoiler & Cross-Volume ──


def test_ac03_ac04_ac05_ac06_context_v2_budget_lore_chars_spoiler_and_cross_volume(tmp_path: Path):
    ws, ms = _make_ws(tmp_path)
    try:
        pid = ws.create_project("百章长篇").project.id
        ws.create_story_asset(pid, "story_core", "故事核", "废柴修士靠残破铜镜逆天改命。")
        ws.create_story_asset(pid, "worldbuilding", "超长世界观", "灵气复苏后的九大洲规则详解。" * 700)
        ws.create_story_asset(pid, "note", "创作雷区禁忌", "严禁给主角加系统外挂，禁止降智反派。")

        # 15 lore entries including 2-char 金丹 (alias 内丹), 2-char 灵石, and 4-char 雾境三阶
        ws.upsert_lore_entry(pid, "lore-core", {"category": "rule", "name": "天道反噬", "summary": "越阶强行突破必遭天劫反噬", "isCoreRule": True})
        ws.upsert_lore_entry(pid, "lore-jindan", {"category": "战力", "name": "金丹", "aliases": ["内丹"], "summary": "筑基之后凝聚大道金丹"})
        ws.upsert_lore_entry(pid, "lore-lingshi", {"category": "道具", "name": "灵石", "summary": "修真界通用高纯度灵气晶石"})
        ws.upsert_lore_entry(pid, "lore-wujing", {"category": "power_system", "name": "雾境三阶", "summary": "雾境第三层可御雾飞行"})
        for i in range(11):
            ws.upsert_lore_entry(pid, f"lore-extra-{i}", {"category": "location", "name": f"秘境{i}号地标", "summary": f"第{i}号秘境说明"})

        # 18 characters -> 15th character 老周 must be recalled when in participants (AC-05)
        ws.upsert_character(pid, "char-0", {"name": "主角陈凡", "storyRole": "protagonist", "sortOrder": 0})
        for i in range(1, 18):
            cname = "老周" if i == 14 else f"配角{i:02d}"
            ws.upsert_character(pid, f"char-{i}", {"name": cname, "storyRole": "supporting", "primaryFunction": f"功能{i}", "sortOrder": i})

        # 2 volumes x 5 chapters (2500 chars each + summaries)
        v1 = ws.upsert_volume(pid, "vol-1", {"title": "第一卷 初入雾港", "volumeOrder": 1, "volumeGoal": "站稳脚跟"})
        v2 = ws.upsert_volume(pid, "vol-2", {"title": "第二卷 宗门风云", "volumeOrder": 2, "volumeGoal": "夺回传承"})
        chapters = []
        for idx in range(1, 11):
            vol_id = v1["id"] if idx <= 5 else v2["id"]
            body = "".join(f"第{idx}章第{p}段推进了关键冲突，人物在雨夜里做出了艰难抉择。\n\n" for p in range(1, 90))
            ch = ws.create_chapter(pid, f"第{idx}章 章节{idx}", chapter_order=idx, content=body, volume_id=vol_id)
            ws.save_chapter_summary(ch.id, pid, f"第{idx}章核心摘要标记_S{idx}", [f"事件{idx}"], ["主角陈凡"], [], len(body))
            chapters.append(ch)

        # Outline for Ch5 mentioning 老周 & "耗尽灵石冲击内丹"
        ws.upsert_chapter_outline(
            pid,
            chapters[4].id,
            {
                "chapterFunction": "突破境界",
                "protagonistGoal": "耗尽灵石冲击内丹",
                "participants": [{"name": "老周", "role": "助攻"}],
            },
        )

        # AC-03 + AC-04 + AC-05 + AC-06 + AUD-01 on Ch5 under 6000 budget
        asm5 = build_context_blocks(pid, ws, chapter_id=chapters[4].id, token_budget=6000)
        blocks_by_id = {b.id: b for b in asm5.blocks}

        # AC-03: author_notes 100% kept even under tight 4000 budget
        assert "author_notes" in blocks_by_id
        assert "author_notes" not in asm5.dropped
        assert "严禁给主角加系统外挂" in blocks_by_id["author_notes"].text
        asm5_tight = build_context_blocks(pid, ws, chapter_id=chapters[4].id, token_budget=4000)
        assert any(b.id == "author_notes" for b in asm5_tight.blocks)
        assert "author_notes" not in asm5_tight.dropped

        # AUD-01 + AC-04: world_iron_rules <= 800 tokens (and story_core + world_iron_rules <= 800)
        assert "world_iron_rules" in blocks_by_id
        assert blocks_by_id["world_iron_rules"].est_tokens <= 800
        combined_core_world = blocks_by_id["world_iron_rules"].est_tokens + (
            blocks_by_id["story_core"].est_tokens if "story_core" in blocks_by_id else 0
        )
        assert combined_core_world <= 800

        # P2 previous_tail & P3 characters/recent_summaries preserved (not crowded out by long worldbuilding!)
        assert "previous_tail" in blocks_by_id
        assert "characters" in blocks_by_id
        assert "recent_summaries" in blocks_by_id

        # AC-04: dual-path lore recall hits 2-char 灵石 and alias-matched 金丹 (内丹)
        assert "lore_recall" in blocks_by_id
        assert "灵石" in blocks_by_id["lore_recall"].text
        assert "金丹" in blocks_by_id["lore_recall"].text

        # AC-05: 15th character 老周 recalled via outline participants
        assert "老周" in blocks_by_id["characters"].text

        # AC-06: anti-future-spoiler (only S1..S4, zero S5..S10)
        sum_text = blocks_by_id["recent_summaries"].text
        for past_i in range(1, 5):
            assert f"S{past_i}" in sum_text
        for future_i in range(5, 11):
            assert f"S{future_i}" not in sum_text

        # AC-06: previous_tail from Ch4 is 600-800 chars (body excluding header) & ends cleanly without mid-sentence start
        tail_body_5 = blocks_by_id["previous_tail"].text.split("\n", 1)[1]
        assert 580 <= len(tail_body_5) <= 820
        assert tail_body_5.startswith("第4章")

        # AC-06 + B-02: Ch6 is first chapter of Vol2 -> cross-volume transition ~300 chars + transition marker
        asm6 = build_context_blocks(pid, ws, chapter_id=chapters[5].id, token_budget=6000)
        tail_blk_6 = next(b for b in asm6.blocks if b.id == "previous_tail")
        assert "[上卷尾声，注意卷间转场或时间跳跃]" in tail_blk_6.text
        tail_lines_6 = tail_blk_6.text.split("\n", 2)[2]
        assert len(tail_lines_6) <= 380

        # Unvolumed chapter must NOT inject volume 1 outline
        ch_unvol = ws.create_chapter(pid, "番外 未分卷", chapter_order=11, content="番外正文", volume_id=None)
        asm_unvol = build_context_blocks(pid, ws, chapter_id=ch_unvol.id, token_budget=6000)
        assert not any(b.id == "volume_outline" for b in asm_unvol.blocks)
    finally:
        ws.close_all()
        ms.close_all()


# ── 4. AC-07 + B-03: Foreshadow Dual-Table Sync, Anti-False-Close Resolved Guard & Overdue Top-Sort ──


def test_ac07_foreshadow_dual_table_sync_anti_false_close_and_overdue_priority(tmp_path: Path):
    ws, ms = _make_ws(tmp_path)
    try:
        pid = ws.create_project("伏笔闭环测试").project.id
        chs = [ws.create_chapter(pid, f"第{i}章", chapter_order=i, content=f"第{i}章正文") for i in range(1, 16)]

        f1 = ws.upsert_foreshadow(
            pid,
            "fore-f001",
            {
                "code": "F001",
                "layer": "long",
                "title": "消失的灯塔守卫",
                "surfaceTrace": "旧日志缺了三页",
                "truePointer": "守卫被关在地下室",
                "status": "planted",
                "plantedChapterId": chs[0].id,
                "targetResolveChapterId": chs[5].id,  # target Ch6
            },
        )
        ws.upsert_foreshadow(
            pid,
            "fore-f002",
            {
                "code": "F002",
                "layer": "mid",
                "title": "暗码纸条",
                "surfaceTrace": "纸条背面有暗纹",
                "truePointer": "指向老港仓库",
                "status": "planted",
                "plantedChapterId": chs[1].id,
                "targetResolveChapterId": chs[14].id,  # target Ch15
            },
        )

        # Ch7 advancing event -> auto-advances F001 & appends advance_nodes
        ws.replace_foreshadowing_events(
            chs[6].id,
            pid,
            [{"chapter_order": 7, "action": "advancing", "description": "F001 消失的灯塔守卫留下新的血迹线索"}],
            sync_to_ledger=True,
        )
        f1_after_adv = next(f for f in ws.list_foreshadows(pid) if f["id"] == f1["id"])
        assert f1_after_adv["status"] == "advancing"
        assert len(f1_after_adv["advanceNodes"]) == 1

        # Ch8 resolved event -> B-03 HARD GUARD: MUST NOT auto-close F001! Must stay pending!
        ws.replace_foreshadowing_events(
            chs[7].id,
            pid,
            [
                {"chapter_order": 8, "action": "resolved", "description": "F001 消失的灯塔守卫似乎终于揭晓真相"},
                {"chapter_order": 8, "action": "planted", "description": "码头老钟在十一点倒转了三格"},
            ],
            sync_to_ledger=True,
        )
        f1_after_res_ev = next(f for f in ws.list_foreshadows(pid) if f["id"] == f1["id"])
        assert f1_after_res_ev["status"] == "advancing"  # Still NOT resolved!

        evs_ch8 = [e for e in ws.list_foreshadowing_events(pid) if e["chapter_id"] == chs[7].id]
        res_ev = next(e for e in evs_ch8 if e["action"] == "resolved")
        new_clue_ev = next(e for e in evs_ch8 if e["action"] == "planted")
        assert res_ev["foreshadow_id"] == f1["id"]
        assert res_ev["sync_status"] == "pending"
        assert new_clue_ev["sync_status"] == "pending"

        # Context for Ch8 BEFORE approval: overdue F001 tagged [已逾期] and ranked ABOVE F002!
        asm8 = build_context_blocks(pid, ws, chapter_id=chs[7].id, token_budget=6000)
        fs_blk = next(b for b in asm8.blocks if b.id == "active_foreshadows")
        assert "[已逾期]" in fs_blk.text
        assert fs_blk.text.index("消失的灯塔守卫") < fs_blk.text.index("暗码纸条")

        # Author chooses confirm_resolve -> F001 becomes resolved, actualResolveChapterId set, exits active_foreshadows!
        resolved_out = ws.resolve_foreshadow_event_sync(pid, res_ev["id"], "confirm_resolve")
        assert resolved_out["foreshadow"]["status"] == "resolved"
        assert resolved_out["foreshadow"]["actualResolveChapterId"] == chs[7].id
        assert len(resolved_out["foreshadow"]["advanceNodes"]) == 2  # Appended, NOT overwritten!
        assert resolved_out["event"]["sync_status"] == "synced"

        asm9 = build_context_blocks(pid, ws, chapter_id=chs[8].id, token_budget=6000)
        fs_blk_9 = next(b for b in asm9.blocks if b.id == "active_foreshadows")
        assert "消失的灯塔守卫" not in fs_blk_9.text
        assert "暗码纸条" in fs_blk_9.text

        # Author promotes unmatched clue to a new foreshadow ledger entry
        promoted = ws.resolve_foreshadow_event_sync(pid, new_clue_ev["id"], "promote", title="码头倒转老钟", layer="short")
        assert promoted["foreshadow"]["title"] == "码头倒转老钟"
        assert promoted["foreshadow"]["layer"] == "short"
        assert promoted["event"]["sync_status"] == "synced"
    finally:
        ws.close_all()
        ms.close_all()


# ── 5. AC-08: verify_service & creation_service Read New Tables + Legacy Fallback ──


def test_ac08_verify_and_creation_read_v12_tables_and_legacy_fallback(tmp_path: Path):
    ws, ms = _make_ws(tmp_path)
    try:
        # Case A: New project with ONLY v1.2 structured tables (no story_assets character/foreshadow)
        pid_new = ws.create_project("新表项目").project.id
        ch1 = ws.create_chapter(pid_new, "第1章", chapter_order=1, content="老赵已经阵亡。")
        ch2 = ws.create_chapter(pid_new, "第2章", chapter_order=2, content="老赵突然出现在门口。")
        c1 = ws.upsert_character(pid_new, "c-lz", {"name": "老赵", "storyRole": "supporting", "primaryFunction": "守夜人"})
        ws.upsert_character_state(pid_new, c1["id"], ch1.id, {"currentStatus": "阵亡"})
        ws.upsert_volume(pid_new, "v-1", {"title": "第一卷 雾港", "volumeGoal": "揭露真相"})
        ws.upsert_foreshadow(pid_new, "f-1", {"title": "铜钥匙秘密", "status": "planted", "surfaceTrace": "生锈铜钥匙"})
        ws.upsert_lore_entry(pid_new, "l-1", {"category": "rule", "name": "黑雾禁律", "summary": "黑雾降临时不可点灯", "isCoreRule": True})
        ws.upsert_timeline_event(pid_new, "t-1", {"storyTime": "大渊历三年", "chapterId": ch1.id, "title": "码头惨案", "description": "老赵牺牲"})
        ws.create_story_asset(pid_new, "note", "雷区", "禁止复活已死配角")

        verifier = ConsistencyVerifier(ws, None)
        v_ctx = verifier.build_verify_context(pid_new, ch2.id)
        assert "老赵" in v_ctx["characters"]
        assert "严禁复活串场" in v_ctx["characters"]
        assert "铜钥匙秘密" in v_ctx["unresolved_foreshadowing"]
        assert "黑雾禁律" in v_ctx["worldbuilding"]
        assert "码头惨案" in v_ctx["worldbuilding"]
        assert "禁止复活已死配角" in v_ctx["worldbuilding"]

        creator = CreationService(ws, RealKnowledgeStore(ws), None)
        o_ctx = creator._build_outline_inputs(pid_new)
        assert "老赵" in o_ctx["characters"]
        assert "黑雾禁律" in o_ctx["worldbuilding"]
        assert "第一卷 雾港" in o_ctx["worldbuilding"]
        assert "铜钥匙秘密" in o_ctx["worldbuilding"]
        assert "码头惨案" in o_ctx["worldbuilding"]

        # Case B: Legacy project with ONLY story_assets (zero rows in new tables)
        pid_old = ws.create_project("老表项目").project.id
        ch_old = ws.create_chapter(pid_old, "第1章", chapter_order=1, content="正文")
        ws.create_story_asset(pid_old, "character", "旧角色苏晚", "行动派女主")
        ws.create_story_asset(pid_old, "foreshadow", "旧伏笔怀表", "怀表停在三点")
        ws.create_story_asset(pid_old, "worldbuilding", "旧世界观", "蒸汽朋克世界")

        v_old = verifier.build_verify_context(pid_old, ch_old.id)
        assert "旧角色苏晚" in v_old["characters"]
        assert "旧伏笔怀表" in v_old["unresolved_foreshadowing"]
        assert "蒸汽朋克世界" in v_old["worldbuilding"]

        o_old = creator._build_outline_inputs(pid_old)
        assert "旧角色苏晚" in o_old["characters"]
        assert "蒸汽朋克世界" in o_old["worldbuilding"]
    finally:
        ws.close_all()
        ms.close_all()


# ── 6. AC-09, AC-16, AC-19: Lore/Timeline CRUD + IDOR, Volume Ownership & Lock Compat, Relationship Constraints ──


def test_ac09_ac16_ac19_lore_timeline_volume_lock_and_relationship_constraints(tmp_path: Path):
    ws, ms = _make_ws(tmp_path)
    try:
        pid_a = ws.create_project("项目A").project.id
        pid_b = ws.create_project("项目B").project.id

        # AC-09: Invalid lore category -> 400 LORE_INVALID_CATEGORY
        with pytest.raises(LoreInvalidCategoryError) as exc_lore:
            ws.upsert_lore_entry(pid_a, "lore-bad", {"category": "invalid_cat", "name": "非法词条"})
        assert exc_lore.value.code == "LORE_INVALID_CATEGORY"
        assert exc_lore.value.status_code == 400

        # Valid Chinese alias normalization + IDOR isolation
        saved_lore = ws.upsert_lore_entry(pid_a, "lore-ok", {"category": "势力宗门", "name": "青云宗", "aliases": ["青云"], "summary": "正道第一大宗"})
        assert saved_lore["category"] == "faction"
        with pytest.raises(KeyError):
            ws.upsert_lore_entry(pid_b, "lore-ok", {"name": "越权修改"})
        hits = ws.search_lore_entries(pid_a, "青云")
        assert any(h["id"] == "lore-ok" for h in hits)
        ws.delete_lore_entry(pid_a, "lore-ok")
        assert ws.search_lore_entries(pid_a, "青云") == []

        # AC-16: Volume ownership IDOR + locked chapter allows volume/order but blocks content/title
        vol_a1 = ws.upsert_volume(pid_a, "vol-a1", {"title": "卷一"})
        vol_a2 = ws.upsert_volume(pid_a, "vol-a2", {"title": "卷二"})
        vol_b1 = ws.upsert_volume(pid_b, "vol-b1", {"title": "他项目卷"})

        with pytest.raises(KeyError):
            ws.create_chapter(pid_a, "非法归卷章", volume_id=vol_b1["id"])

        ch = ws.create_chapter(pid_a, "锁定章", content="定稿正文", status="locked", volume_id=vol_a1["id"])
        assert ch.volume_id == vol_a1["id"]

        # Moving locked chapter to vol_a2 or unassigning (None) or changing order is ALLOWED
        moved = ws.update_chapter(pid_a, ch.id, volume_id=vol_a2["id"], chapter_order=3)
        assert moved.volume_id == vol_a2["id"]
        assert moved.chapter_order == 3
        unassigned = ws.update_chapter(pid_a, ch.id, volume_id=None)
        assert unassigned.volume_id is None

        # Mutating content or title on locked chapter is STILL BLOCKED with 409 CHAPTER_LOCKED
        with pytest.raises(ChapterLockedError):
            ws.update_chapter(pid_a, ch.id, content="篡改正文")
        with pytest.raises(ChapterLockedError):
            ws.update_chapter(pid_a, ch.id, title="篡改标题")

        # AC-19: Relationship constraints (validate_constraints=True vs backward-compat False)
        c1 = ws.upsert_character(pid_a, "c1", {"name": "甲"})
        c2 = ws.upsert_character(pid_a, "c2", {"name": "乙"})
        with pytest.raises(RelationshipSelfLoopError) as exc_self:
            ws.upsert_relationship(pid_a, "rel-self", {"characterIdA": c1["id"], "characterIdB": c1["id"], "relType": "宿敌"}, validate_constraints=True)
        assert exc_self.value.code == "RELATIONSHIP_SELF_LOOP"
        assert exc_self.value.status_code == 400

        r1 = ws.upsert_relationship(pid_a, "rel-1", {"characterIdA": c1["id"], "characterIdB": c2["id"], "relType": "宿敌", "tension": 5}, validate_constraints=True)
        assert r1["strength"] == 5 and r1["tension"] == 5

        with pytest.raises(RelationshipDuplicateError) as exc_dup:
            ws.upsert_relationship(pid_a, "rel-2", {"characterIdA": c2["id"], "characterIdB": c1["id"], "relType": "宿敌"}, validate_constraints=True)
        assert exc_dup.value.code == "RELATIONSHIP_DUPLICATE"
        assert exc_dup.value.status_code == 409
    finally:
        ws.close_all()
        ms.close_all()


# ── 7. AC-10 ~ AC-14 + AUD-04 + AUD-06: DiffService, Patch Segment, Drop Guard, Rollback & Pagination ──


def test_ac10_ac11_ac12_ac13_diff_patch_drop_guard_rollback_and_aud04_aud06(tmp_path: Path):
    # AUD-04: Both camelCase & snake_case accepted on /apply and /rollback Pydantic schemas
    req_apply_camel = RevisionApplyRequest.model_validate({"acceptedHunkIds": ["hunk-1"], "forceOverwrite": True, "force": True})
    req_apply_snake = RevisionApplyRequest.model_validate({"accepted_hunk_ids": ["hunk-1"], "force_overwrite": True})
    assert req_apply_camel.force_overwrite is True and req_apply_camel.force is True
    assert req_apply_snake.force_overwrite is True and req_apply_snake.accepted_hunk_ids == ["hunk-1"]

    req_rb_camel = RevisionRollbackRequest.model_validate({"forceOverwrite": True})
    req_rb_snake = RevisionRollbackRequest.model_validate({"force": True})
    assert req_rb_camel.effective_force is True and req_rb_snake.effective_force is True

    # Unified 1-based paragraph split parity with style_service._split_paragraphs
    sample = "第一段。\r\n\r\n第二段。\n   \n第三段。"
    assert split_paragraphs(sample) == style_split_paragraphs(sample) == ["第一段。", "第二段。", "第三段。"]

    ws, ms = _make_ws(tmp_path)
    diff_svc = DiffService(ws)
    try:
        pid = ws.create_project("Diff测试").project.id
        six_paras = "\n\n".join(
            [
                "第1段：林栖推开木门。",
                "第2段：空气仿佛凝固了。",
                "嗯。",
                "第4段：沈砚转身看着窗外。",
                "嗯。",
                "第6段：雨声越来越大。",
            ]
        )
        ch = ws.create_chapter(pid, "第1章", content=six_paras)

        # Ambiguous short dialogue without disambiguation -> 409 SEGMENT_AMBIGUOUS
        with pytest.raises(SegmentAmbiguousError) as exc_amb:
            diff_svc.patch_chapter_segment(pid, ch.id, mode="anchor_text", anchor_text="嗯。", replacement_text="好吧。")
        assert exc_amb.value.code == "SEGMENT_AMBIGUOUS"

        # AUD-06: <4 char short dialogue exempted when paired with valid paragraph_index (and context)!
        res_short = diff_svc.patch_chapter_segment(
            pid,
            ch.id,
            mode="anchor_text",
            paragraph_index=3,
            anchor_text="嗯。",
            context_before="空气仿佛凝固了",
            replacement_text="“先别动。”",
            apply_mode="candidate",
        )
        assert res_short.ok is True
        assert res_short.revision.status == "pending"
        assert res_short.revision.scope == "segment"
        assert len(res_short.diff.hunks) == 1
        assert res_short.diff.hunks[0].paragraph_index == 3
        # Original 5th para "嗯。" remains untouched!
        assert split_paragraphs(res_short.revision.revised_text)[4] == "嗯。"

        # Out-of-range paragraph_index -> 404 SEGMENT_NOT_FOUND
        with pytest.raises(SegmentNotFoundError) as exc_nf:
            diff_svc.patch_chapter_segment(pid, ch.id, mode="paragraph_index", paragraph_index=99, replacement_text="越界")
        assert exc_nf.value.code == "SEGMENT_NOT_FOUND"

        # AC-10: Multi-segment single-snapshot batch (edit para 2 & para 5 simultaneously -> zero index drift)
        res_multi = diff_svc.patch_chapter_segment(
            pid,
            ch.id,
            patches=[
                {"mode": "paragraph_index", "paragraphIndex": 2, "replacementText": "第2段：挂钟咔嗒响了一声。"},
                {"mode": "paragraph_index", "paragraphIndex": 5, "replacementText": "“走！”"},
            ],
            reason="批量去除套话与短对白精修",
            apply_mode="candidate",
        )
        assert len(res_multi.diff.hunks) == 2
        assert res_multi.diff.hunks[0].paragraph_index == 2
        assert res_multi.diff.hunks[1].paragraph_index == 5

        # AC-12: Selective hunk apply (accept hunk-1 ONLY, keep hunk-2 original!)
        applied = diff_svc.apply_revision(pid, res_multi.revision.id, accepted_hunk_ids=["hunk-1"])
        assert applied.revision.status == "applied"
        assert applied.revision.before_snapshot == six_paras
        applied_paras = split_paragraphs(applied.chapter.content)
        assert applied_paras[1] == "第2段：挂钟咔嗒响了一声。"
        assert applied_paras[4] == "嗯。"  # hunk-2 rejected!

        # Direct rollback without post-apply edits -> clean restore to six_paras
        rolled = diff_svc.rollback_revision(pid, res_multi.revision.id)
        assert rolled.revision.status == "rolled_back"
        assert rolled.chapter.content == six_paras

        # Cannot reject an already rolled_back revision -> 409 REVISION_INVALID_STATE
        with pytest.raises(RevisionInvalidStateError) as exc_state:
            diff_svc.reject_revision(pid, res_multi.revision.id)
        assert exc_state.value.code == "REVISION_INVALID_STATE"

        # B-04 Rollback conflict guard: apply -> manual edit -> rollback(force=False) raises 409 REVISION_CONFLICT
        applied2 = diff_svc.apply_revision(pid, res_short.revision.id)
        ws.update_chapter(pid, ch.id, content=applied2.chapter.content + "\n\n作者手动追加新段。")
        with pytest.raises(RevisionConflictError) as exc_conf:
            diff_svc.rollback_revision(pid, res_short.revision.id, force=False)
        assert exc_conf.value.code == "REVISION_CONFLICT"
        # With force=True -> restores pre-apply snapshot
        forced_rb = diff_svc.rollback_revision(pid, res_short.revision.id, force=True)
        assert forced_rb.revision.status == "rolled_back"
        assert forced_rb.chapter.content == six_paras

        # AC-11: Word-count drop guard (>40% drop on >=500-char chapter) & Diff panel force_overwrite=True release
        long_body = "雾港的夜晚总是潮湿而漫长，每一个脚步声都在石板路上回响。" * 40  # >1100 chars
        ch_long = ws.create_chapter(pid, "第2章 长章", content=long_body)
        short_draft = "雾港今夜无事。" * 20  # ~140 chars (>80% drop)

        guarded, guard_rev, guard_payload = diff_svc.guard_chapter_overwrite(pid, ch_long.id, short_draft)
        assert guarded is True
        assert guard_rev is not None and guard_rev.status == "pending"
        assert guard_payload["code"] == "WORD_COUNT_DROP_GUARD"
        assert ws.get_chapter(pid, ch_long.id).content == long_body  # Original intact!

        # Applying without force_overwrite raises 409 WORD_COUNT_DROP_GUARD
        with pytest.raises(WordCountDropGuardError) as exc_drop:
            diff_svc.apply_revision(pid, guard_rev.id, force_overwrite=False)
        assert exc_drop.value.code == "WORD_COUNT_DROP_GUARD"

        # Human confirms in Diff panel -> force_overwrite=True succeeds cleanly (no loop!)
        applied_drop = diff_svc.apply_revision(pid, guard_rev.id, force_overwrite=True)
        assert applied_drop.revision.status == "applied"
        assert applied_drop.chapter.content == short_draft

        # AC-13: Locked chapter blocks direct patch, apply, and rollback, but allows candidate patch
        ws.set_chapter_status(pid, ch_long.id, "locked")
        with pytest.raises(ChapterLockedError):
            diff_svc.patch_chapter_segment(pid, ch_long.id, mode="paragraph_index", paragraph_index=1, replacement_text="改写", apply_mode="direct")
        cand_locked = diff_svc.patch_chapter_segment(pid, ch_long.id, mode="paragraph_index", paragraph_index=1, replacement_text="只读建议", apply_mode="candidate")
        assert cand_locked.revision.status == "pending"
        with pytest.raises(ChapterLockedError):
            diff_svc.apply_revision(pid, cand_locked.revision.id, force_overwrite=True)
        with pytest.raises(ChapterLockedError):
            diff_svc.rollback_revision(pid, applied_drop.revision.id, force=True)

        # Legacy applied revision without before_snapshot -> 400 REVISION_ROLLBACK_UNAVAILABLE
        ws.set_chapter_status(pid, ch_long.id, "draft")
        run = ws.create_run(pid, ch_long.id, "legacy", "old", None, {})
        legacy_rev = ws.save_revision(run.id, pid, ch_long.id, "old", "new", [], [], [], {}, {}, status="applied", before_snapshot="", applied_content_hash="")
        with pytest.raises(RevisionRollbackUnavailableError) as exc_rb_na:
            diff_svc.rollback_revision(pid, legacy_rev.id)
        assert exc_rb_na.value.code == "REVISION_ROLLBACK_UNAVAILABLE"

        # AC-14: Revision pagination beyond 20 (35 revisions)
        for i in range(35):
            r_run = ws.create_run(pid, ch.id, "fusion", f"g{i}", None, {})
            ws.save_revision(r_run.id, pid, ch.id, f"src-{i}", f"rev-{i}", [f"c{i}"], [], [], {}, {}, status="pending")
        page1, has_more1, cursor1, total = ws.list_revisions_page(pid, chapter_id=ch.id, status="pending", limit=20)
        assert total >= 35
        assert len(page1) == 20 and has_more1 is True and cursor1 is not None
        page2, has_more2, _, _ = ws.list_revisions_page(pid, chapter_id=ch.id, status="pending", before=cursor1, limit=20)
        assert len(page2) >= 15
        assert not (set(r.id for r in page1) & set(r.id for r in page2))
    finally:
        ws.close_all()
        ms.close_all()


# ── 8. AC-14 + B-04: WorkflowService Multi-Paragraph Material Aggregation & Read-Only Context ──


def test_ac14_workflow_multi_paragraph_fusion_aggregates_all_paragraphs(tmp_path: Path):
    ws, ms = _make_ws(tmp_path)
    try:
        pid = ws.create_project("多段融合测试").project.id
        ch = ws.create_chapter(pid, "第1章", content="第一段。\n\n第二段。\n\n第三段。")

        class _FakeDiag(DiagnosisService):
            def __init__(self):
                pass

            def diagnose(self, request: DiagnoseRequest) -> DiagnoseResponse:
                return DiagnoseResponse(
                    diagnosisId="diag-multi",
                    paragraphs=[
                        ParagraphDiagnosis(paragraphId="p1", scene="战斗", function="推进", emotion="紧张", pacing="快", problems=["动作单薄"], needCategories=["action"], needTypes=["word"], materialQuery="刀光剑影", rewriteGoal="增强动作"),
                        ParagraphDiagnosis(paragraphId="p2", scene="心理", function="铺垫", emotion="焦虑", pacing="中", problems=["情绪直白"], needCategories=["psychology"], needTypes=["sentence"], materialQuery="心跳骤停", rewriteGoal="具象情绪"),
                        ParagraphDiagnosis(paragraphId="p3", scene="环境", function="转折", emotion="压抑", pacing="慢", problems=["场景空"], needCategories=["environment"], needTypes=["paragraph-template"], materialQuery="铁锈海雾", rewriteGoal="补足感官"),
                    ],
                )

        seen_queries: list[str] = []

        class _FakeMaterials(MaterialLibraryService):
            def __init__(self):
                pass

            def search(self, request: MaterialSearchRequest) -> MaterialSearchResponse:
                seen_queries.append(request.query)
                hits = []
                if "刀光剑影" in request.query:
                    hits.append(MaterialHit(id="m1", libraryId="lib1", type="word", text="横刀斩落", category="action", score=9.0))
                if "心跳骤停" in request.query:
                    hits.append(MaterialHit(id="m2", libraryId="lib1", type="sentence", text="指尖发冷", category="psychology", score=8.5))
                if "铁锈海雾" in request.query:
                    hits.append(MaterialHit(id="m3", libraryId="lib1", type="paragraph-template", text="咸腥海雾贴地", category="environment", score=8.0))
                return MaterialSearchResponse(hits=hits, fusionHints=[f"hint:{request.query}"], wordBank={}, sentencePatterns=[])

            def list_libraries(self):
                return []

            def list_libraries_for_project(self, project_id: str):
                return []

        ws.material_service = _FakeMaterials()
        wf = WorkflowService(ws, _FakeDiag(), ws.material_service, RevisionService(None))
        res = wf.run_fusion(
            FusionWorkflowRequest(
                projectId=pid,
                chapterId=ch.id,
                sourceText="第一段。\n\n第二段。\n\n第三段。",
                contextBefore="前一段只读上文。",
                contextAfter="后一段只读下文。",
            )
        )
        hit_ids = {h.id for h in res.material_result.hits}
        assert hit_ids == {"m1", "m2", "m3"}
        assert any("刀光剑影" in q and "心跳骤停" in q and "铁锈海雾" in q for q in seen_queries)
        assert res.revision_record.status == "pending"
        assert res.revision_record.anchor_meta.get("contextBefore") == "前一段只读上文。"
        assert res.revision_record.anchor_meta.get("contextAfter") == "后一段只读下文。"
    finally:
        ws.close_all()
        ms.close_all()


# ── 9. AC-23 + B-05 + PMO Ruling #4: Legacy .txt Import Service ──────────────


def test_ac23_txt_import_encodings_guardrails_merge_limits_and_zero_llm(tmp_path: Path):
    ws, ms = _make_ws(tmp_path)
    importer = TxtImportService(ws, preview_ttl_seconds=60.0)
    try:
        novel_txt = (
            "上架感言\n"
            "求首订求月票谢谢大家。\n\n"
            "第一卷 雾港起风\n"
            "001 雾港来信\n"
            "林栖推开窗，海雾漫进了屋子，桌上放着一封泛黄的电报。\n"
            "“第一章的计划失败了。”沈砚低声说道。\n"
            "第2章的方案必须立刻修改，否则后果不堪设想。\n"
            "她没有接话，只是把纸条收进抽屉。\n\n"
            "第１２章 午夜电台\n"
            "短碎片片段。\n\n"
            "123、夜袭\n"
            + ("老码头传来汽笛声，铁门被人从外面狠狠撞开，所有人瞬间进入戒备状态。" * 3)
        )

        # Test UTF-16 LE BOM, UTF-16 BE BOM, UTF-8-SIG, UTF-8, GB18030
        for enc_label, raw_bytes in [
            ("utf-16-le", novel_txt.encode("utf-16-le") if False else b"\xff\xfe" + novel_txt.encode("utf-16-le")),
            ("utf-16-be", b"\xfe\xff" + novel_txt.encode("utf-16-be")),
            ("utf-8-sig", novel_txt.encode("utf-8-sig")),
            ("utf-8", novel_txt.encode("utf-8")),
            ("gb18030", novel_txt.encode("gb18030")),
        ]:
            prev = importer.preview_txt(raw_bytes, filename="雾港旧稿.txt")
            assert prev.encoding == enc_label
            assert prev.book_name == "雾港旧稿"
            assert prev.volume_count == 1
            # 4 headings ONLY: 上架感言, 001 雾港来信, 第１２章 午夜电台, 123、夜袭
            # The quote line “第一章的计划失败了。” and period-ending line 第2章的方案... MUST NOT split!
            assert prev.chapter_count == 4
            assert prev.chapters[0].is_short_or_notice is True
            assert prev.chapters[1].title == "001 雾港来信"
            assert prev.chapters[2].is_short_or_notice is True

        # Commit: skip 上架感言 (included=False) + upward-merge 第１２章 into 001 (mergeWithPrev=True)
        prev = importer.preview_txt(novel_txt.encode("utf-8"), filename="雾港旧稿.txt")
        commit_res = importer.commit_import(
            TxtImportCommitRequest(
                previewId=prev.preview_id,
                name="雾港续写版",
                genre="都市悬疑",
                chapters=[
                    TxtImportCommitChapterItem(tempId=prev.chapters[0].temp_id, included=False, title=prev.chapters[0].title),
                    TxtImportCommitChapterItem(tempId=prev.chapters[1].temp_id, included=True, title="第1章 雾港来信", volumeTitle="第一卷 雾港起风"),
                    TxtImportCommitChapterItem(tempId=prev.chapters[2].temp_id, included=True, title=prev.chapters[2].title, mergeWithPrev=True),
                    TxtImportCommitChapterItem(tempId=prev.chapters[3].temp_id, included=True, title="第2章 夜袭", volumeTitle="第一卷 雾港起风"),
                ],
            )
        )
        assert commit_res.project.name == "雾港续写版"
        assert len(commit_res.chapters) == 2
        # Lightweight workspace response: chapters[] content not loaded, activeChapter full!
        assert commit_res.chapters[0].content_loaded is False
        assert commit_res.chapters[0].content == ""
        assert commit_res.active_chapter is not None
        assert commit_res.active_chapter.content_loaded is True
        assert "短碎片片段" in commit_res.active_chapter.content
        assert "“第一章的计划失败了。”" in commit_res.active_chapter.content
        assert all(c.status == "draft" for c in commit_res.chapters)

        # Re-using consumed previewId -> 404 IMPORT_PREVIEW_EXPIRED
        with pytest.raises(ImportPreviewExpiredError) as exc_exp:
            importer.commit_import(TxtImportCommitRequest(previewId=prev.preview_id, name="重复"))
        assert exc_exp.value.code == "IMPORT_PREVIEW_EXPIRED"

        # Empty file -> 400 IMPORT_EMPTY_FILE
        with pytest.raises(ImportEmptyFileError) as exc_empty:
            importer.preview_txt(b"   \n\n  ", filename="empty.txt")
        assert exc_empty.value.code == "IMPORT_EMPTY_FILE"

        # Invalid binary encoding -> 400 IMPORT_ENCODING_UNSUPPORTED
        with pytest.raises(ImportEncodingUnsupportedError) as exc_enc:
            importer.preview_txt(b"\x80\xff\xfe\xfd\x80\xff", filename="broken.txt")
        assert exc_enc.value.code == "IMPORT_ENCODING_UNSUPPORTED"

        # >2000 chapters -> 400 IMPORT_CHAPTER_LIMIT_EXCEEDED
        huge_chapters = "\n".join(f"第{i}章 标题{i}\n正文内容。" for i in range(1, 2005)).encode("utf-8")
        with pytest.raises(ImportChapterLimitExceededError) as exc_lim:
            importer.preview_txt(huge_chapters, filename="huge.txt")
        assert exc_lim.value.code == "IMPORT_CHAPTER_LIMIT_EXCEEDED"

        # MemorySyncService bulk-import suppression skips scheduling cleanly (zero LLM storm)
        fake_llm = _CountingFakeLLM()
        sync_svc = MemorySyncService(ws, ChapterSummarizer(ws, fake_llm), fake_llm, debounce_sec=0.01)
        rec = sync_svc.schedule(commit_res.project.id, commit_res.chapters[0].id, "正文", source="import")
        assert rec.status == "idle"
        with sync_svc.suppress_project(commit_res.project.id):
            rec2 = sync_svc.schedule(commit_res.project.id, commit_res.chapters[0].id, "正文")
            assert rec2.status == "idle"
        assert fake_llm.calls == 0
    finally:
        ws.close_all()
        ms.close_all()


# ── 10. AC-24 & AC-25: Multi-Conversation CRUD + Auto-Title & 100-Chapter Lazy Workspace < 120 KB ──


def test_ac24_ac25_multi_conversation_and_100_chapter_lazy_workspace_budget(tmp_path: Path):
    ws, ms = _make_ws(tmp_path)
    try:
        pid = ws.create_project("百章性能与多会话").project.id

        # AC-24: Multi-conversation create, auto-title, rename, delete + fallback
        c1 = ws.create_conversation(pid)
        assert c1.title == "新对话"
        ws.add_message(pid, c1.id, "user", "帮我梳理第一卷的核心矛盾和反派动机，谢谢！")
        c1_after = ws.get_conversation(pid, c1.id)
        assert c1_after.title == "帮我梳理第一卷的核心矛盾和反派动机，谢谢"
        assert c1_after.message_count == 1

        c1_renamed = ws.rename_conversation(pid, c1.id, "第一卷脑暴")
        assert c1_renamed.title == "第一卷脑暴"

        c2 = ws.create_conversation(pid, title="第20章精修")
        convs = ws.list_conversations(pid)
        assert len(convs) >= 2
        assert ws.get_context(pid).conversation_id == c2.id

        # Deleting active conversation falls back to another existing conversation
        next_active = ws.delete_conversation(pid, c2.id)
        assert next_active != c2.id
        assert ws.get_context(pid).conversation_id == next_active

        # AC-25: 100 chapters x 3000 chars -> lazy workspace JSON < 120 KB
        chapter_text = "这是一段用于压测百章性能的中文网文正文内容，描写雾港夜色与人物博弈。" * 95  # ~3040 chars
        for i in range(1, 101):
            ws.create_chapter(pid, f"第 {i} 章 雾港夜色", chapter_order=i, content=chapter_text)

        t0 = time.perf_counter()
        lazy_snap = ws.get_workspace(pid, include_chapter_content=False)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        payload_bytes = len(json.dumps(lazy_snap.model_dump(by_alias=True), ensure_ascii=False).encode("utf-8"))

        assert len(lazy_snap.chapters) == 100
        assert all(c.content == "" and c.content_loaded is False and c.word_count == len(chapter_text) for c in lazy_snap.chapters)
        assert lazy_snap.active_chapter is not None
        assert lazy_snap.active_chapter.content_loaded is True
        assert len(lazy_snap.active_chapter.content) == len(chapter_text)
        assert payload_bytes < 120 * 1024, f"Lazy workspace payload too large: {payload_bytes} bytes"
        assert elapsed_ms < 500.0

        # Backward-compatible include_chapter_content=True still returns full chapter content
        full_snap = ws.get_workspace(pid, include_chapter_content=True)
        assert full_snap.chapters[0].content_loaded is True
        assert len(full_snap.chapters[0].content) == len(chapter_text)
    finally:
        ws.close_all()
        ms.close_all()


def test_qa_p2_04_lore_recall_falls_back_to_chapter_body_tail_without_outline(tmp_path: Path):
    """QA P2-04: When chapter has no outline and scene_query is empty, lore_recall samples last 400 chars of chapter body."""
    ws, ms = _make_ws(tmp_path)
    try:
        pid = ws.create_project("无章纲词条兜底测试").project.id
        ws.upsert_lore_entry(
            pid,
            "lore-thunder",
            {
                "category": "power_system",
                "name": "九霄玄雷诀",
                "aliases": ["雷诀"],
                "summary": "以灵石引天雷淬体之秘法。",
                "isCoreRule": False,
            },
        )
        # 无章纲，标题不含关键词，但正文尾部 400 字内出现「雷诀」
        padding = "夜雨漫过青石街，远处的灯火在雾里忽明忽暗。" * 40
        ch = ws.create_chapter(
            pid,
            "第 1 章 寻常夜色",
            chapter_order=1,
            content=padding + "\n\n林栖深吸一口气，暗中催动雷诀迎敌。",
        )
        asm = build_context_blocks(pid, ws, chapter_id=ch.id, scene_query="")
        lore_block = next((b for b in asm.blocks if b.id == "lore_recall"), None)
        assert lore_block is not None, "无章纲且 scene_query 为空时应采样当前章正文尾部召回词条"
        assert "九霄玄雷诀" in lore_block.text
    finally:
        ws.close_all()
        ms.close_all()
