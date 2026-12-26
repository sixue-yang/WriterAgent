"""WriterAgent v1.2 WT-2 integration & contract tests (API routes, MCP tools & sandbox, DOCX/Bible export, DSH lightweight SSE, T-05)."""

from __future__ import annotations

import asyncio
import io
import json
from pathlib import Path

import docx
import pytest
from fastapi.testclient import TestClient

from apps.api.writer_agent_api import deps
from apps.api.writer_agent_api.main import app
from apps.api.writer_agent_api.mcp.server import build_mcp_server
from apps.api.writer_agent_api.services.dsh_runner import (
    DshRunner,
    build_workspace_update_event,
)
from apps.api.writer_agent_api.schemas import WorkspaceContext


def _clear_dep_caches() -> None:
    try:
        deps.workspace_service().close_all()
    except Exception:
        pass
    try:
        deps.material_service().close_all()
    except Exception:
        pass
    try:
        deps.style_service().close_all()
    except Exception:
        pass
    for fn in (
        deps.runtime_dir,
        deps.material_service,
        deps.workspace_service,
        deps.llm_client,
        deps.summarizer,
        deps.verifier,
        deps.knowledge_store,
        deps.diagnosis_service,
        deps.revision_service,
        deps.workflow_service,
        deps.creation_service,
        deps.gate_service,
        deps.style_service,
        deps.llm_settings_service,
        deps.dsh_runner,
        deps.memory_sync_service,
        deps.export_service,
        deps.diff_service,
        deps.txt_import_service,
    ):
        fn.cache_clear()


@pytest.fixture(autouse=True)
def _isolated_v12_runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("WRITER_AGENT_RUNTIME", str(tmp_path / "rt"))
    monkeypatch.setenv("WRITER_ENABLE_AUTO_MEMORY_SYNC", "0")
    monkeypatch.delenv("WRITER_UPLOAD_MAX_BYTES", raising=False)
    _clear_dep_caches()
    yield tmp_path
    _clear_dep_caches()


def _tool_dict(result) -> dict:
    structured = getattr(result, "structured_content", None)
    if isinstance(structured, dict):
        return structured
    content = getattr(result, "content", None)
    if isinstance(content, list) and content:
        text = getattr(content[0], "text", "")
        if text:
            return json.loads(text)
    if isinstance(result, tuple) and len(result) >= 2 and isinstance(result[1], dict):
        return result[1]
    raise AssertionError(f"Unexpected MCP tool result: {result!r}")


# ── 1. AC-25: 100-chapter lazy workspace load & single-chapter detail ──


def test_workspace_100_chapters_lazy_load_and_chapter_detail_idor():
    client = TestClient(app)
    pid_a = client.post("/api/projects", json={"name": "百章性能测试书"}).json()["project"]["id"]
    pid_b = client.post("/api/projects", json={"name": "隔离书B"}).json()["project"]["id"]
    ws = deps.workspace_service()

    body_3k = "海雾漫过灯塔石阶，旧电台发出沙沙的电流杂音。" * 130  # ~2990 chars
    first_cid = ""
    mid_cid = ""
    for i in range(1, 101):
        ch = ws.create_chapter(pid_a, f"第 {i} 章 雾港节点", chapter_order=i, content=body_3k)
        if i == 1:
            first_cid = ch.id
        if i == 50:
            mid_cid = ch.id
    ws.update_context(pid_a, chapterId=first_cid)

    # Default GET /api/workspace: lazy-loaded chapters[], activeChapter carries full content, payload < 120KB
    resp = client.get("/api/workspace", params={"project_id": pid_a})
    assert resp.status_code == 200
    assert len(resp.content) < 120 * 1024
    data = resp.json()
    assert len(data["chapters"]) == 100
    assert all(ch["content"] == "" and ch["contentLoaded"] is False for ch in data["chapters"])
    assert data["activeChapter"]["id"] == first_cid
    assert data["activeChapter"]["contentLoaded"] is True
    assert len(data["activeChapter"]["content"]) == len(body_3k)

    # Query alias includeChapterContent=true returns full content for all chapters
    resp_full = client.get("/api/workspace", params={"project_id": pid_a, "includeChapterContent": "true"})
    assert resp_full.status_code == 200
    assert all(ch["contentLoaded"] is True and len(ch["content"]) == len(body_3k) for ch in resp_full.json()["chapters"])

    # On-demand single-chapter detail fetch + cross-project IDOR 404
    r_ch = client.get(f"/api/projects/{pid_a}/chapters/{mid_cid}")
    assert r_ch.status_code == 200
    assert r_ch.json()["contentLoaded"] is True
    assert r_ch.json()["content"] == body_3k

    r_idor = client.get(f"/api/projects/{pid_b}/chapters/{mid_cid}")
    assert r_idor.status_code == 404
    assert r_idor.json()["code"] == "RESOURCE_NOT_FOUND"


# ── 2. AC-16: Chapter volumeId CRUD, explicit null unassign, locked compatibility ──


def test_chapter_volume_assignment_explicit_null_and_locked_compat():
    client = TestClient(app)
    pid_a = client.post("/api/projects", json={"name": "卷章归属书A"}).json()["project"]["id"]
    pid_b = client.post("/api/projects", json={"name": "卷章归属书B"}).json()["project"]["id"]

    vol1 = client.post(f"/api/projects/{pid_a}/volumes", json={"title": "第一卷 起风"}).json()
    vol2 = client.post(f"/api/projects/{pid_a}/volumes", json={"title": "第二卷 破局"}).json()
    vol_b = client.post(f"/api/projects/{pid_b}/volumes", json={"title": "B书第一卷"}).json()

    # Create chapter assigned to vol1
    ch = client.post(
        f"/api/projects/{pid_a}/chapters",
        json={"title": "第 1 章", "content": "定稿内容", "volumeId": vol1["id"]},
    )
    assert ch.status_code == 200
    cid = ch.json()["id"]
    assert ch.json()["volumeId"] == vol1["id"]

    # Patch title without volumeId -> preserves volumeId
    r_title = client.patch(f"/api/projects/{pid_a}/chapters/{cid}", json={"title": "第 1 章 改名"})
    assert r_title.status_code == 200
    assert r_title.json()["volumeId"] == vol1["id"]

    # Lock chapter -> still allows moving to vol2 and explicit null unassign, blocks content/title
    assert client.patch(f"/api/projects/{pid_a}/chapters/{cid}", json={"status": "locked"}).status_code == 200

    r_move = client.patch(f"/api/projects/{pid_a}/chapters/{cid}", json={"volumeId": vol2["id"]})
    assert r_move.status_code == 200
    assert r_move.json()["volumeId"] == vol2["id"]

    r_unassign = client.patch(f"/api/projects/{pid_a}/chapters/{cid}", json={"volumeId": None})
    assert r_unassign.status_code == 200
    assert r_unassign.json()["volumeId"] is None

    r_locked_edit = client.patch(f"/api/projects/{pid_a}/chapters/{cid}", json={"content": "非法覆盖"})
    assert r_locked_edit.status_code == 409
    assert r_locked_edit.json()["code"] == "CHAPTER_LOCKED"

    # Cross-project volumeId -> 404 RESOURCE_NOT_FOUND
    r_idor_vol = client.patch(f"/api/projects/{pid_a}/chapters/{cid}", json={"volumeId": vol_b["id"]})
    assert r_idor_vol.status_code == 404
    assert r_idor_vol.json()["code"] == "RESOURCE_NOT_FOUND"


# ── 3. AC-19 / AC-01 / AC-07 / AC-09: Relationships, Effective States, Timeline, Lore & Foreshadow Sync ──


def test_relationships_constraints_and_memory_timeline_lore_foreshadow_routes():
    client = TestClient(app)
    pid_a = client.post("/api/projects", json={"name": "动态记忆路由书A"}).json()["project"]["id"]
    pid_b = client.post("/api/projects", json={"name": "动态记忆路由书B"}).json()["project"]["id"]

    c1 = client.post(f"/api/projects/{pid_a}/characters", json={"name": "林栖", "storyRole": "protagonist"}).json()
    c2 = client.post(f"/api/projects/{pid_a}/characters", json={"name": "沈砚", "storyRole": "deuteragonist"}).json()

    # Self-loop -> 400 RELATIONSHIP_SELF_LOOP
    r_self = client.post(
        f"/api/projects/{pid_a}/relationships",
        json={"characterIdA": c1["id"], "characterIdB": c1["id"], "relType": "宿敌"},
    )
    assert r_self.status_code == 400
    assert r_self.json()["code"] == "RELATIONSHIP_SELF_LOOP"

    # Valid relationship with tension alias
    r_ok = client.post(
        f"/api/projects/{pid_a}/relationships",
        json={"characterIdA": c1["id"], "characterIdB": c2["id"], "relType": "宿敌", "tension": 5},
    )
    assert r_ok.status_code == 200
    assert r_ok.json()["strength"] == 5

    # Duplicate active same-type (reversed pair) -> 409 RELATIONSHIP_DUPLICATE
    r_dup = client.post(
        f"/api/projects/{pid_a}/relationships",
        json={"characterIdA": c2["id"], "characterIdB": c1["id"], "relType": "宿敌"},
    )
    assert r_dup.status_code == 409
    assert r_dup.json()["code"] == "RELATIONSHIP_DUPLICATE"

    # Effective character states across chapters (flashback excluded)
    ch1 = client.post(f"/api/projects/{pid_a}/chapters", json={"title": "第1章", "chapterOrder": 1, "content": "c1"}).json()
    ch2 = client.post(f"/api/projects/{pid_a}/chapters", json={"title": "第2章 回忆", "chapterOrder": 2, "content": "c2"}).json()
    client.post(
        f"/api/projects/{pid_a}/chapters/{ch1['id']}/character-states",
        json={"characterId": c1["id"], "currentIdentity": "报务员", "currentLocation": "雾港灯塔"},
    )
    client.post(
        f"/api/projects/{pid_a}/chapters/{ch2['id']}/character-states",
        json={"characterId": c1["id"], "currentLocation": "童年老屋", "isFlashback": True},
    )
    r_eff = client.get(
        f"/api/projects/{pid_a}/character-states/effective",
        params={"chapterOrder": 3, "characterIds": c1["id"]},
    )
    assert r_eff.status_code == 200
    eff = r_eff.json()
    assert len(eff) == 1
    assert eff[0]["currentIdentity"] == "报务员"
    assert eff[0]["currentLocation"] == "雾港灯塔"

    # Timeline CRUD + chapterOrderMax + IDOR 404
    t1 = client.post(
        f"/api/projects/{pid_a}/timeline",
        json={"storyTime": "大渊历三年秋", "chapterId": ch1["id"], "title": "电台失联", "participants": ["林栖"]},
    )
    assert t1.status_code == 200
    tl_id = t1.json()["id"]
    assert client.put(f"/api/projects/{pid_b}/timeline/{tl_id}", json={"title": "越权篡改"}).status_code == 404
    assert client.delete(f"/api/projects/{pid_b}/timeline/{tl_id}").status_code == 404
    assert len(client.get(f"/api/projects/{pid_a}/timeline", params={"chapterOrderMax": 1}).json()) == 1
    assert client.delete(f"/api/projects/{pid_a}/timeline/{tl_id}").status_code == 200

    # Lore CRUD + invalid category 400 + 2-char search + IDOR 404
    r_bad_cat = client.post(
        f"/api/projects/{pid_a}/lore",
        json={"category": "not_a_real_cat", "name": "非法词条"},
    )
    assert r_bad_cat.status_code == 400
    assert r_bad_cat.json()["code"] == "LORE_INVALID_CATEGORY"

    l1 = client.post(
        f"/api/projects/{pid_a}/lore",
        json={"category": "战力", "name": "金丹", "aliases": ["内丹"], "summary": "筑基之后凝结金丹", "isCoreRule": True},
    )
    assert l1.status_code == 200
    lore_id = l1.json()["id"]
    assert l1.json()["category"] == "power_system"
    hits = client.get(f"/api/projects/{pid_a}/lore", params={"q": "内丹", "coreOnly": "true"}).json()
    assert any(item["id"] == lore_id for item in hits)
    assert client.put(f"/api/projects/{pid_b}/lore/{lore_id}", json={"summary": "越权"}).status_code == 404
    assert client.delete(f"/api/projects/{pid_b}/lore/{lore_id}").status_code == 404
    assert client.delete(f"/api/projects/{pid_a}/lore/{lore_id}").status_code == 200

    # Foreshadowing event resolve-sync (confirm_resolve / mark_advancing / ignore)
    fore = client.post(
        f"/api/projects/{pid_a}/foreshadows",
        json={"code": "F001", "title": "消失的灯塔守卫", "layer": "long", "status": "planted"},
    ).json()
    ws = deps.workspace_service()
    ws.replace_foreshadowing_events(
        ch2["id"],
        pid_a,
        [{"chapter_order": 2, "action": "resolved", "description": "F001 消失的灯塔守卫 揭晓"}],
        sync_to_ledger=True,
    )
    tracking = client.get(f"/api/projects/{pid_a}/foreshadowing").json()
    assert len(tracking["events"]) == 1
    ev = tracking["events"][0]
    assert ev["syncStatus"] == "pending"  # B-03: resolved never auto-closes ledger

    r_resolve = client.post(
        f"/api/projects/{pid_a}/foreshadowing-events/{ev['id']}/resolve-sync",
        json={"action": "confirm_resolve", "foreshadowId": fore["id"]},
    )
    assert r_resolve.status_code == 200
    assert r_resolve.json()["foreshadow"]["status"] == "resolved"
    assert r_resolve.json()["foreshadow"]["actualResolveChapterId"] == ch2["id"]


# ── 4. AC-10 ~ AC-14: Revisions, Segment Patch, Diff Apply/Reject/Rollback & Pagination ──


def test_revisions_patch_segment_diff_apply_rollback_and_pagination():
    client = TestClient(app)
    pid = client.post("/api/projects", json={"name": "Diff共创书"}).json()["project"]["id"]
    paras = [
        "第一段：海雾从码头涌进老街。",
        "嗯。",
        "第三段：他把电报纸按在桌角。",
        "嗯。",
        "第五段：灯塔钟声敲了三下。",
    ]
    ch = client.post(f"/api/projects/{pid}/chapters", json={"title": "第 1 章", "content": "\n\n".join(paras)}).json()
    cid = ch["id"]

    # Ambiguous anchor_text without paragraph_index -> 409 SEGMENT_AMBIGUOUS
    r_amb = client.post(
        f"/api/projects/{pid}/chapters/{cid}/patch-segment",
        json={"mode": "anchor_text", "anchorText": "嗯。", "replacementText": "好。"},
    )
    assert r_amb.status_code == 409
    assert r_amb.json()["code"] == "SEGMENT_AMBIGUOUS"

    # AUD-06: <4 char dialogue WITH valid paragraph_index succeeds!
    r_short = client.post(
        f"/api/projects/{pid}/chapters/{cid}/patch-segment",
        json={
            "mode": "anchor_text",
            "paragraphIndex": 4,
            "anchorText": "嗯。",
            "replacementText": "“好。”他低声应了一句。",
            "applyMode": "candidate",
        },
    )
    assert r_short.status_code == 200
    assert r_short.json()["applied"] is False
    assert r_short.json()["revision"]["status"] == "pending"

    # Reject first revision
    rid_first = r_short.json()["revision"]["id"]
    r_rej = client.post(f"/api/projects/{pid}/revisions/{rid_first}/reject")
    assert r_rej.status_code == 200
    assert r_rej.json()["revision"]["status"] == "rejected"

    # Multi-segment single-snapshot batch patch (paragraphs 1 and 5 -> 2 hunks)
    r_batch = client.post(
        f"/api/projects/{pid}/chapters/{cid}/patch-segment",
        json={
            "patches": [
                {"mode": "paragraph_index", "paragraphIndex": 1, "replacementText": "第一段改写：浓雾压低了防波堤。"},
                {"mode": "paragraph_index", "paragraphIndex": 5, "replacementText": "第五段改写：锈蚀铜钟沉闷地撞响三声。"},
            ],
            "reason": "增强画面感",
            "applyMode": "candidate",
        },
    )
    assert r_batch.status_code == 200
    rid_batch = r_batch.json()["revision"]["id"]

    diff_data = client.get(f"/api/projects/{pid}/revisions/{rid_batch}/diff").json()
    assert len(diff_data["hunks"]) == 2
    assert diff_data["hasConflict"] is False

    # Partial apply: accept hunk-1 only
    r_apply = client.post(
        f"/api/projects/{pid}/revisions/{rid_batch}/apply",
        json={"acceptedHunkIds": [diff_data["hunks"][0]["id"]]},
    )
    assert r_apply.status_code == 200
    applied_body = r_apply.json()["chapter"]["content"]
    assert "第一段改写：浓雾压低了防波堤。" in applied_body
    assert "第五段：灯塔钟声敲了三下。" in applied_body

    # Manual edit after apply -> rollback without force returns 409 REVISION_CONFLICT, with force=True succeeds
    client.patch(f"/api/projects/{pid}/chapters/{cid}", json={"content": applied_body + "\n\n作者手动补了一句。"})
    r_rb_conflict = client.post(f"/api/projects/{pid}/revisions/{rid_batch}/rollback", json={"force": False})
    assert r_rb_conflict.status_code == 409
    assert r_rb_conflict.json()["code"] == "REVISION_CONFLICT"

    r_rb_ok = client.post(f"/api/projects/{pid}/revisions/{rid_batch}/rollback", json={"force": True})
    assert r_rb_ok.status_code == 200
    assert r_rb_ok.json()["revision"]["status"] == "rolled_back"
    assert "第一段：海雾从码头涌进老街。" in r_rb_ok.json()["chapter"]["content"]

    # Locked chapter blocks direct patch-segment, apply, and rollback with 409 CHAPTER_LOCKED
    r_cand_lock = client.post(
        f"/api/projects/{pid}/chapters/{cid}/patch-segment",
        json={"mode": "paragraph_index", "paragraphIndex": 3, "replacementText": "锁定测试改写", "applyMode": "candidate"},
    )
    rid_lock = r_cand_lock.json()["revision"]["id"]
    client.patch(f"/api/projects/{pid}/chapters/{cid}", json={"status": "locked"})

    r_dir_locked = client.post(
        f"/api/projects/{pid}/chapters/{cid}/patch-segment",
        json={"mode": "paragraph_index", "paragraphIndex": 3, "replacementText": "非法直写", "applyMode": "direct"},
    )
    assert r_dir_locked.status_code == 409
    assert r_dir_locked.json()["code"] == "CHAPTER_LOCKED"

    r_app_locked = client.post(f"/api/projects/{pid}/revisions/{rid_lock}/apply", json={})
    assert r_app_locked.status_code == 409
    assert r_app_locked.json()["code"] == "CHAPTER_LOCKED"

    # Revision pagination > 20 cap (create 25 revisions, paginate with limit=10)
    ws = deps.workspace_service()
    ctx = ws.get_context(pid)
    for idx in range(25):
        run = ws.create_run(pid, cid, "test_rev", f"g-{idx}", ctx, {})
        ws.save_revision(run.id, pid, cid, "a", f"b-{idx}", ["s"], [], [], {}, {}, status="applied")
    p1 = client.get(f"/api/projects/{pid}/revisions", params={"chapterId": cid, "limit": 10}).json()
    assert len(p1["items"]) == 10
    assert p1["hasMore"] is True
    assert p1["total"] >= 28
    p2 = client.get(
        f"/api/projects/{pid}/revisions",
        params={"chapterId": cid, "limit": 10, "before": p1["beforeCursor"]},
    ).json()
    assert len(p2["items"]) == 10
    assert {i["id"] for i in p1["items"]}.isdisjoint({i["id"] for i in p2["items"]})


# ── 5. AC-24: Multi-conversation CRUD & active turn 409 guard ──


def test_conversations_crud_active_turn_guard_and_idor():
    client = TestClient(app)
    pid_a = client.post("/api/projects", json={"name": "多会话书A"}).json()["project"]["id"]
    pid_b = client.post("/api/projects", json={"name": "多会话书B"}).json()["project"]["id"]

    initial_list = client.get(f"/api/projects/{pid_a}/conversations").json()
    assert len(initial_list) == 1
    conv1_id = initial_list[0]["id"]

    # Create a new conversation -> becomes active context conversation
    c2 = client.post(f"/api/projects/{pid_a}/conversations", json={"title": "第一卷脑暴"}).json()
    conv2_id = c2["id"]
    assert c2["title"] == "第一卷脑暴"
    ws_snap = client.get("/api/workspace", params={"project_id": pid_a}).json()
    assert ws_snap["context"]["conversationId"] == conv2_id

    # Rename + IDOR check
    r_ren = client.patch(f"/api/projects/{pid_a}/conversations/{conv2_id}", json={"title": "灯塔伏笔讨论"})
    assert r_ren.status_code == 200
    assert r_ren.json()["title"] == "灯塔伏笔讨论"
    assert client.patch(f"/api/projects/{pid_b}/conversations/{conv2_id}", json={"title": "越权"}).status_code == 404
    assert client.delete(f"/api/projects/{pid_b}/conversations/{conv2_id}").status_code == 404

    # Deleting conversation with active streaming turn -> 409 CHAT_TURN_IN_PROGRESS
    runner = deps.dsh_runner()
    lock = runner.get_turn_lock(pid_a, conv2_id)
    asyncio.run(lock.acquire())
    try:
        r_busy = client.delete(f"/api/projects/{pid_a}/conversations/{conv2_id}")
        assert r_busy.status_code == 409
        assert r_busy.json()["code"] == "CHAT_TURN_IN_PROGRESS"
    finally:
        runner.release_turn_lock(pid_a, conv2_id)

    # Delete active conv2 -> falls back to conv1
    r_del2 = client.delete(f"/api/projects/{pid_a}/conversations/{conv2_id}")
    assert r_del2.status_code == 200
    assert r_del2.json()["activeConversationId"] == conv1_id

    # Delete last remaining conv1 -> auto-creates a fresh empty conversation
    r_del1 = client.delete(f"/api/projects/{pid_a}/conversations/{conv1_id}")
    assert r_del1.status_code == 200
    new_active = r_del1.json()["activeConversationId"]
    assert new_active != conv1_id
    assert len(client.get(f"/api/projects/{pid_a}/conversations").json()) == 1


# ── 6. AC-21 / AC-22 / PMO #4 / B-05: Native DOCX, Prologue Ordering, Zero-Leakage & Story Bible Export ──


def test_docx_native_indent_prologue_ordering_zero_leakage_and_story_bible():
    client = TestClient(app)
    created = client.post(
        "/api/projects",
        json={"name": "雾港长夜", "genre": "悬疑", "storyCore": "旧电台收到了十年前的求救信号。"},
    ).json()
    pid = created["project"]["id"]
    ws = deps.workspace_service()

    v1 = ws.upsert_volume(pid, "vol-1", {"title": "第一卷 起风", "volume_order": 1})
    v2 = ws.upsert_volume(pid, "vol-2", {"title": "第二卷 落潮", "volume_order": 2})

    # B-05 prologue (unassigned, order=1) before Vol 1 (orders 2,3), Vol 2 (order=4), postscript (unassigned, order=5)
    ch0 = ws.create_chapter(pid, "楔子 海雾前夜", chapter_order=1, content="楔子正文第一段。\n\n包含<系统提示>原样保留。")
    ch1 = ws.create_chapter(pid, "第 1 章 报务室", chapter_order=2, content="第一卷第一章正文。", volume_id=v1["id"])
    ch2 = ws.create_chapter(pid, "第 2 章 灯塔", chapter_order=3, content="第一卷第二章正文。", volume_id=v1["id"])
    ch3 = ws.create_chapter(pid, "第 3 章 退潮", chapter_order=4, content="第二卷第三章正文。", volume_id=v2["id"])
    ch4 = ws.create_chapter(pid, "后记 尾声", chapter_order=5, content="后记尾声正文。")
    ch_empty = ws.create_chapter(pid, "第 6 章 空白占位", chapter_order=6, content="")

    # Sensitive internal metadata that MUST NEVER leak into body exports
    ws.upsert_chapter_outline(pid, ch1.id, {"chapterFunction": "秘密章纲内容不可泄露"})
    ws.create_story_asset(pid, "note", "禁忌便签", "秘密便签内容不可泄露")
    ctx = ws.get_context(pid)
    run = ws.create_run(pid, ch1.id, "seg", "pending", ctx, {})
    ws.save_revision(run.id, pid, ch1.id, ch1.content, "秘密未应用修订稿不可泄露", ["s"], [], [], {}, {}, status="pending")

    # 1) Full-book DOCX export
    r_docx = client.get(f"/api/projects/{pid}/export", params={"format": "docx", "includeVolumes": "true", "skipEmpty": "true"})
    assert r_docx.status_code == 200
    assert "wordprocessingml.document" in r_docx.headers["content-type"]
    assert r_docx.headers["x-export-chapter-count"] == "5"

    parsed_doc = docx.Document(io.BytesIO(r_docx.content))
    all_texts = [p.text for p in parsed_doc.paragraphs if p.text.strip()]
    joined = "\n".join(all_texts)

    # Prologue before Vol 1, postscript after Vol 2
    assert joined.index("楔子 海雾前夜") < joined.index("第一卷 起风") < joined.index("第二卷 落潮") < joined.index("后记 尾声")
    # Zero leakage + verbatim angle brackets
    assert "<系统提示>" in joined
    assert "秘密章纲内容不可泄露" not in joined
    assert "秘密便签内容不可泄露" not in joined
    assert "秘密未应用修订稿不可泄露" not in joined

    # Native Word first_line_indent (Pt(24)) and NO hard-coded full-width spaces \u3000
    body_paras = [p for p in parsed_doc.paragraphs if p.text == "楔子正文第一段。"]
    assert len(body_paras) == 1
    assert body_paras[0].paragraph_format.first_line_indent is not None
    assert round(body_paras[0].paragraph_format.first_line_indent.pt) == 24
    assert "\u3000" not in joined

    # TXT and MD also obey B-05 prologue ordering
    for fmt in ("txt", "md"):
        r_text = client.get(f"/api/projects/{pid}/export", params={"format": fmt, "includeVolumes": "true", "skipEmpty": "true"})
        assert r_text.status_code == 200
        body = r_text.text
        assert body.index("楔子 海雾前夜") < body.index("第一卷 起风") < body.index("后记 尾声")

    # 2) Single-chapter DOCX (including empty chapter exports heading only)
    r_ch_docx = client.get(f"/api/projects/{pid}/chapters/{ch0.id}/export", params={"format": "docx"})
    assert r_ch_docx.status_code == 200
    single_doc = docx.Document(io.BytesIO(r_ch_docx.content))
    assert any(p.text == "楔子 海雾前夜" for p in single_doc.paragraphs)
    assert any(p.text == "包含<系统提示>原样保留。" and p.paragraph_format.first_line_indent is not None for p in single_doc.paragraphs)

    r_empty_ch_docx = client.get(f"/api/projects/{pid}/chapters/{ch_empty.id}/export", params={"format": "docx"})
    assert r_empty_ch_docx.status_code == 200

    # 3) Story Bible export (.md and .json) including 0-chapter book
    ws.upsert_lore_entry(pid, "lore-1", {"category": "power_system", "name": "金丹", "summary": "核心境界", "isCoreRule": True})
    ws.upsert_timeline_event(pid, "tl-1", {"storyTime": "大渊历三年", "title": "雾港封锁"})

    r_bible_json = client.get(f"/api/projects/{pid}/export-bible", params={"format": "json"})
    assert r_bible_json.status_code == 200
    bible_obj = r_bible_json.json()
    assert bible_obj["schemaVersion"] == "1.2"
    assert bible_obj["exportedAt"]
    assert len(bible_obj["loreEntries"]) == 1
    assert len(bible_obj["timelineEvents"]) == 1

    r_bible_md = client.get(f"/api/projects/{pid}/export-bible", params={"format": "md"})
    assert r_bible_md.status_code == 200
    assert "导出时间" in r_bible_md.text
    assert "金丹" in r_bible_md.text
    assert "雾港封锁" in r_bible_md.text

    # 0-chapter book can STILL export Story Bible
    zero_pid = client.post("/api/projects", json={"name": "纯设定无章书"}).json()["project"]["id"]
    assert client.get(f"/api/projects/{zero_pid}/export-bible", params={"format": "json"}).status_code == 200


# ── 7. AC-23: Legacy .txt Import REST (UTF-16/UTF-8/GB18030, guardrails, merge, zero LLM storm) ──


def test_import_txt_preview_commit_and_guardrails(monkeypatch: pytest.MonkeyPatch):
    client = TestClient(app)

    # Track MemorySyncService.schedule calls -> MUST remain 0 during import!
    sync_calls: list[tuple] = []
    monkeypatch.setattr(deps.memory_sync_service(), "schedule", lambda *a, **kw: sync_calls.append((a, kw)))

    sample_text = (
        "上架感言\n感谢大家一直以来的支持！\n\n"
        "第一卷 雾港初现\n\n"
        "第 1 章 午夜电台\n"
        "海雾笼罩码头，林栖按下发报键。\n"
        "“第一章的计划失败了。”他低声说道。\n\n"
        "第 2 章 碎片补段\n"
        "旧电台继续闪烁着微弱的绿光，指针微微抖动。\n"
    )

    # UTF-16 BOM, UTF-8, GB18030 all decode cleanly
    for enc_label, raw_bytes in (
        ("utf-16-le", sample_text.encode("utf-16")),
        ("utf-8", sample_text.encode("utf-8")),
        ("gb18030", sample_text.encode("gb18030")),
    ):
        r_prev = client.post(
            "/api/projects/import-txt/preview",
            files={"file": (f"雾港旧稿-{enc_label}.txt", raw_bytes, "text/plain")},
        )
        assert r_prev.status_code == 200, r_prev.text
        prev = r_prev.json()
        # Dialogue line "“第一章的计划失败了。”" MUST NOT be mis-split as a chapter!
        titles = [c["title"] for c in prev["chapters"]]
        assert not any("计划失败" in t for t in titles)
        assert any(c["isShortOrNotice"] for c in prev["chapters"])

    # Commit with notice excluded + ch2 merged upward into ch1
    r_prev_final = client.post(
        "/api/projects/import-txt/preview",
        files={"file": ("雾港旧稿.txt", sample_text.encode("utf-8"), "text/plain")},
    ).json()
    commit_chapters = []
    for c in r_prev_final["chapters"]:
        if c["isShortOrNotice"]:
            commit_chapters.append({"tempId": c["tempId"], "included": False, "title": c["title"], "volumeTitle": c["volumeTitle"]})
        elif "碎片" in c["title"]:
            commit_chapters.append({"tempId": c["tempId"], "included": True, "title": c["title"], "volumeTitle": c["volumeTitle"], "mergeWithPrev": True})
        else:
            commit_chapters.append({"tempId": c["tempId"], "included": True, "title": c["title"], "volumeTitle": c["volumeTitle"]})

    r_commit = client.post(
        "/api/projects/import-txt/commit",
        json={"previewId": r_prev_final["previewId"], "name": "导入成功的雾港", "genre": "悬疑", "chapters": commit_chapters},
    )
    assert r_commit.status_code == 200
    snap = r_commit.json()
    assert snap["project"]["name"] == "导入成功的雾港"
    assert len(snap["chapters"]) == 1
    assert "旧电台继续闪烁" in snap["activeChapter"]["content"]
    assert len(sync_calls) == 0  # Zero LLM/MemorySync storm!

    # Expired/unknown previewId -> 404 IMPORT_PREVIEW_EXPIRED
    r_exp = client.post(
        "/api/projects/import-txt/commit",
        json={"previewId": "imp-nonexistent", "name": "过期书", "chapters": []},
    )
    assert r_exp.status_code == 404
    assert r_exp.json()["code"] == "IMPORT_PREVIEW_EXPIRED"

    # Invalid ext -> 400 UPLOAD_INVALID_TYPE; Empty file -> 400 IMPORT_EMPTY_FILE; Oversize -> 413 UPLOAD_TOO_LARGE
    r_bad_ext = client.post("/api/projects/import-txt/preview", files={"file": ("bad.pdf", b"hello", "application/pdf")})
    assert r_bad_ext.status_code == 400
    assert r_bad_ext.json()["code"] == "UPLOAD_INVALID_TYPE"

    r_empty = client.post("/api/projects/import-txt/preview", files={"file": ("empty.txt", b"", "text/plain")})
    assert r_empty.status_code == 400
    assert r_empty.json()["code"] == "IMPORT_EMPTY_FILE"

    monkeypatch.setenv("WRITER_UPLOAD_MAX_BYTES", "64")
    r_big = client.post("/api/projects/import-txt/preview", files={"file": ("big.txt", b"a" * 200, "text/plain")})
    assert r_big.status_code == 413
    assert r_big.json()["code"] == "UPLOAD_TOO_LARGE"


# ── 8. MCP v1.2 Tools, AUD-06, WORD_COUNT_DROP_GUARD & Sandbox Export Path Traversal ──


def test_mcp_v12_tools_constraints_word_drop_guard_and_export_sandbox():
    mcp = build_mcp_server(
        deps.workspace_service,
        deps.material_service,
        deps.knowledge_store,
        deps.gate_service,
        deps.style_service,
        diff_fn=deps.diff_service,
        export_fn=deps.export_service,
        runtime_dir_fn=deps.runtime_dir,
    )

    async def _run():
        proj = _tool_dict(await mcp.call_tool("create_project", {"name": "MCP二期测试书", "genre": "修仙"}))
        pid = proj["project"]["id"]

        # Character + self-loop relationship constraint
        c1 = _tool_dict(await mcp.call_tool("upsert_character", {"project_id": pid, "name": "林栖", "story_role": "protagonist"}))
        self_rel = _tool_dict(
            await mcp.call_tool(
                "upsert_relationship",
                {"project_id": pid, "character_a": c1["character"]["id"], "character_b": "林栖", "relation_type": "宿敌"},
            )
        )
        assert self_rel["ok"] is False
        assert self_rel["code"] == "RELATIONSHIP_SELF_LOOP"

        # Lore entry + invalid category + 2-char alias search
        bad_lore = _tool_dict(await mcp.call_tool("upsert_lore_entry", {"project_id": pid, "name": "坏词条", "category": "bogus"}))
        assert bad_lore["ok"] is False
        assert bad_lore["code"] == "LORE_INVALID_CATEGORY"

        ok_lore = _tool_dict(
            await mcp.call_tool(
                "upsert_lore_entry",
                {"project_id": pid, "name": "金丹", "category": "战力", "aliases": ["内丹"], "summary": "金丹期核心规则", "is_core_rule": True},
            )
        )
        assert ok_lore["ok"] is True
        found_lore = _tool_dict(await mcp.call_tool("search_lore_entries", {"project_id": pid, "query": "内丹"}))
        assert any(e["name"] == "金丹" for e in found_lore["items"])

        # Timeline event
        tl = _tool_dict(await mcp.call_tool("upsert_timeline_event", {"project_id": pid, "title": "宗门大比", "story_time": "元历五年"}))
        assert tl["ok"] is True
        tl_list = _tool_dict(await mcp.call_tool("list_timeline_events", {"project_id": pid}))
        assert len(tl_list["items"]) == 1

        # Save chapter >= 500 chars -> overwrite with <60% triggers WORD_COUNT_DROP_GUARD
        long_body = ("夜雨打湿了青石台阶，林栖握紧了手中的旧铜铃。\n\n" * 30) + "好。\n\n尾声段落。"
        ch = _tool_dict(await mcp.call_tool("save_chapter_draft", {"project_id": pid, "title": "第 1 章", "content": long_body}))
        cid = ch["chapter"]["id"]

        guarded = _tool_dict(
            await mcp.call_tool(
                "save_chapter_draft",
                {"project_id": pid, "chapter_id": cid, "title": "第 1 章", "content": "太短了直接腰斩。"},
            )
        )
        assert guarded["ok"] is False
        assert guarded["code"] == "WORD_COUNT_DROP_GUARD"
        assert guarded["revisionId"]
        assert deps.workspace_service().get_chapter(pid, cid).content == long_body

        # AUD-06: patch_chapter_segment allows <4 char short dialogue ("好。") with valid paragraph_index
        patch_res = _tool_dict(
            await mcp.call_tool(
                "patch_chapter_segment",
                {
                    "project_id": pid,
                    "chapter_id": cid,
                    "mode": "anchor_text",
                    "paragraph_index": 31,
                    "anchor_text": "好。",
                    "replacement_text": "“好。”林栖终于松开了铜铃。",
                    "apply_mode": "candidate",
                },
            )
        )
        assert patch_res["ok"] is True
        assert patch_res["applied"] is False

        # Export sandbox: reject all path traversal patterns with EXPORT_PATH_FORBIDDEN
        for evil_name in ("../../evil.txt", "../escape.docx", "sub/file.txt", "sub\\file.txt", "C:evil.txt"):
            blocked = _tool_dict(
                await mcp.call_tool(
                    "export_project",
                    {"project_id": pid, "scope": "book", "format": "txt", "output_filename": evil_name},
                )
            )
            assert blocked["ok"] is False
            assert blocked["code"] == "EXPORT_PATH_FORBIDDEN"

        # Valid sandbox exports (book docx + bible json) stay strictly inside <runtime_dir>/exports/<safe_pid>/
        export_root = (deps.runtime_dir() / "exports").resolve()
        ok_docx = _tool_dict(
            await mcp.call_tool(
                "export_project",
                {"project_id": pid, "scope": "book", "format": "docx", "output_filename": "初稿合集"},
            )
        )
        assert ok_docx["ok"] is True
        out_path = Path(ok_docx["filePath"]).resolve()
        assert out_path.is_file()
        assert out_path.is_relative_to(export_root)

        ok_bible = _tool_dict(
            await mcp.call_tool(
                "export_project",
                {"project_id": pid, "scope": "bible", "format": "json", "output_filename": "设定备份"},
            )
        )
        assert ok_bible["ok"] is True
        bible_path = Path(ok_bible["filePath"]).resolve()
        assert bible_path.is_file()
        assert json.loads(bible_path.read_text(encoding="utf-8"))["schemaVersion"] == "1.2"

    asyncio.run(_run())


# ── 9. AUD-05 / S-03 / T-05: Lightweight SSE workspace_update, Active Priority Prompt & Upload Filename ──


def test_dsh_lightweight_workspace_update_s03_priority_and_t05_upload_filenames():
    # 1) AUD-05: Lightweight workspace_update domain events (< 512B typical, no full workspace blob)
    ev_char = build_workspace_update_event(
        "upsert_character",
        {"ok": True, "character": {"id": "char-1", "name": "林栖"}},
    )
    assert ev_char is not None
    assert ev_char["domains"] == ["characters"]
    assert "workspace" not in ev_char
    assert len(json.dumps(ev_char, ensure_ascii=False).encode("utf-8")) < 512

    ev_guard = build_workspace_update_event(
        "save_chapter_draft",
        {"ok": False, "code": "WORD_COUNT_DROP_GUARD", "revisionId": "rev-123"},
        failed=True,
    )
    assert ev_guard is not None
    assert ev_guard["domains"] == ["revisions"]
    assert ev_guard["targetId"] == "rev-123"

    ev_patch_direct = build_workspace_update_event(
        "patch_chapter_segment",
        {"ok": True, "applied": True, "revision": {"id": "rev-1", "chapterId": "ch-1"}, "chapter": {"id": "ch-1", "title": "第1章"}},
    )
    assert ev_patch_direct is not None
    assert ev_patch_direct["domains"] == ["chapters", "revisions"]

    # 2) S-03: DshRunner prioritizes protagonists + active chapter participants + active volume over naive [:12]/[:8]
    ws = deps.workspace_service()
    pid = ws.create_project("S03优先测试书").project.id
    for i in range(1, 16):
        ws.upsert_character(pid, f"char-{i:02d}", {"name": f"路人{i:02d}", "storyRole": "minor"})
    ws.upsert_character(pid, "char-protag", {"name": "主角林栖", "storyRole": "protagonist"})
    ws.upsert_character(pid, "char-guest", {"name": "第十六号关键配角", "storyRole": "supporting"})

    for i in range(1, 11):
        ws.upsert_volume(pid, f"vol-{i:02d}", {"title": f"第{i}卷", "volumeOrder": i})
    ch = ws.create_chapter(pid, "第100章", chapter_order=100, content="正文", volume_id="vol-10")
    ws.upsert_chapter_outline(pid, ch.id, {"participants": ["第十六号关键配角"]})

    runner = DshRunner(ws, deps.runtime_dir())
    ctx = WorkspaceContext(projectId=pid, chapterId=ch.id)
    prompt = runner._build_prompt(pid, "帮我写这一章", ctx)
    assert "主角林栖" in prompt
    assert "第十六号关键配角" in prompt
    assert "第10卷[当前卷]" in prompt

    # 3) T-05 (AC-29): Material & Style uploads preserve sanitized original filename instead of UUID
    client = TestClient(app)
    mat_payload = json.dumps(
        {"materials": [{"id": "m1", "type": "word", "text": "压迫感", "category": "环境描写"}]},
        ensure_ascii=False,
    ).encode("utf-8")
    r_mat = client.post(
        "/api/materials/import-upload",
        data={"projectId": pid},
        files={"file": ("悬疑描写集.json", mat_payload, "application/json")},
    )
    assert r_mat.status_code == 200
    assert r_mat.json()["name"] == "悬疑描写集"

    style_sample = ("雨点敲打着玻璃窗，像有人在门外轻叩。他没有回头，只把桌上的灯拧亮了一格。\n\n" * 15).encode("utf-8")
    r_style = client.post(
        "/api/styles/extract-upload",
        data={"projectId": pid, "useLlm": "false"},
        files={"file": ("冷硬侦探风样章.txt", style_sample, "text/plain")},
    )
    assert r_style.status_code == 200
    assert r_style.json()["name"] == "冷硬侦探风样章"


def test_v12_integration_openapi_contract_regressions():
    """Stage 3 integration regressions: relationship description/bidirectional, camelCase resolve-sync, AUD-04 force."""
    client = TestClient(app)
    pid = client.post("/api/projects", json={"name": "契约回归书"}).json()["project"]["id"]
    c1 = client.post(f"/api/projects/{pid}/characters", json={"name": "林栖", "storyRole": "protagonist"}).json()
    c2 = client.post(f"/api/projects/{pid}/characters", json={"name": "苏晚", "storyRole": "supporting"}).json()

    # 1) Relationship persists description, bidirectional=False, and tension/strength
    r_rel = client.post(
        f"/api/projects/{pid}/relationships",
        json={
            "characterIdA": c1["id"],
            "characterIdB": c2["id"],
            "relType": "暗恋",
            "relLabel": "暗恋",
            "description": "暗中守护多年",
            "tension": 5,
            "bidirectional": False,
        },
    )
    assert r_rel.status_code == 200
    rel = r_rel.json()
    assert rel["description"] == "暗中守护多年"
    assert rel["bidirectional"] is False
    assert rel["tension"] == 5 and rel["strength"] == 5

    rels = client.get(f"/api/projects/{pid}/relationships").json()
    assert len(rels) == 1
    assert rels[0]["description"] == "暗中守护多年"
    assert rels[0]["bidirectional"] is False

    # 2) Foreshadowing resolve-sync returns camelCase event fields
    ch = client.post(
        f"/api/projects/{pid}/chapters",
        json={"title": "第1章", "content": "正文。" * 250},
    ).json()
    fore = client.post(
        f"/api/projects/{pid}/foreshadows",
        json={"code": "F9", "title": "旧怀表", "layer": "mid", "status": "planted"},
    ).json()
    deps.workspace_service().replace_foreshadowing_events(
        ch["id"],
        pid,
        [{"chapter_order": 1, "action": "resolved", "description": "F9 旧怀表 揭晓"}],
        sync_to_ledger=True,
    )
    ev = client.get(f"/api/projects/{pid}/foreshadowing").json()["events"][0]
    r_sync = client.post(
        f"/api/projects/{pid}/foreshadowing-events/{ev['id']}/resolve-sync",
        json={"action": "mark_advancing", "foreshadowId": fore["id"]},
    )
    assert r_sync.status_code == 200
    sync_body = r_sync.json()
    assert sync_body["event"]["syncStatus"] == "synced"
    assert sync_body["event"]["foreshadowId"] == fore["id"]
    assert sync_body["foreshadow"]["status"] == "advancing"

    # 3) AUD-04: /apply honors force=True on word-count drop guard AND /rollback honors forceOverwrite/force_overwrite/force
    r_cand = client.post(
        f"/api/projects/{pid}/chapters/{ch['id']}/patch-segment",
        json={
            "mode": "paragraph_index",
            "paragraphIndex": 1,
            "replacementText": "极短新稿。",
            "reason": "drop-test",
            "applyMode": "candidate",
        },
    )
    assert r_cand.status_code == 200
    cand_id = r_cand.json()["revision"]["id"]
    r_drop_blocked = client.post(f"/api/projects/{pid}/revisions/{cand_id}/apply", json={})
    assert r_drop_blocked.status_code == 409
    assert r_drop_blocked.json()["code"] == "WORD_COUNT_DROP_GUARD"

    r_drop_force = client.post(f"/api/projects/{pid}/revisions/{cand_id}/apply", json={"force": True})
    assert r_drop_force.status_code == 200
    assert r_drop_force.json()["revision"]["status"] == "applied"

    # Edit after apply -> rollback without force returns 409 REVISION_CONFLICT, with force_overwrite succeeds
    client.patch(f"/api/projects/{pid}/chapters/{ch['id']}", json={"content": "人工二次修改正文。"})
    r_rb_conflict = client.post(f"/api/projects/{pid}/revisions/{cand_id}/rollback", json={})
    assert r_rb_conflict.status_code == 409
    assert r_rb_conflict.json()["code"] == "REVISION_CONFLICT"

    r_rb_force = client.post(f"/api/projects/{pid}/revisions/{cand_id}/rollback", json={"force_overwrite": True})
    assert r_rb_force.status_code == 200
    assert r_rb_force.json()["revision"]["status"] == "rolled_back"


def test_rev_blocker1_segment_fusion_splices_full_chapter_and_guards_errors(monkeypatch):
    """REV BLOCKER #1: 5-para chapter segment fusion splices back into full chapter, preserves paras 1/2/4/5, supports Diff/Apply/Rollback, and rejects missing/ambiguous anchors."""
    from apps.api.writer_agent_api.schemas import ReviseResponse

    monkeypatch.setenv("WRITER_AGENT_LLM_MODE", "stub")
    client = TestClient(app)

    pid = client.post("/api/projects", json={"name": "单段融合防截断测试"}).json()["project"]["id"]
    paras = [
        "第一段：海雾从老码头漫进青石长街。",
        "第二段：林栖停在钟楼底下，指腹摩挲着冰冷的铜钥匙。",
        "第三段：他觉得心里非常紧张，事情一下子变得复杂起来。",
        "第四段：远处传来汽笛低鸣，像某种迟到的警告。",
        "第五段：她推开铁门，把那盘旧磁带放进了风衣内袋。",
    ]
    revised_para3 = "第三段：他的指节在暗处攥紧，窗外潮声拍岸，旧案的线头正一寸寸绷紧。"
    full_content = "\n\n".join(paras)
    ch = client.post(
        f"/api/projects/{pid}/chapters",
        json={"title": "第 1 章 雾港", "content": full_content},
    ).json()
    cid = ch["id"]

    wf = deps.workflow_service()
    monkeypatch.setattr(
        wf.revision,
        "revise",
        lambda _req: ReviseResponse(
            revisedText=revised_para3,
            changeSummary=["第 3 段去 AI 味精修"],
            usedMaterialIds=[],
            riskWarnings=[],
        ),
    )

    # 1) Select ONLY paragraph 3 -> fusion-revision must splice revised para 3 back into full 5-para chapter
    r_fusion = client.post(
        "/api/workflows/fusion-revision",
        json={
            "projectId": pid,
            "chapterId": cid,
            "sourceText": paras[2],
            "paragraphIds": [],
            "userGoal": "去 AI 味并增强细节描写",
            "contextBefore": paras[1],
            "contextAfter": paras[3],
        },
    )
    assert r_fusion.status_code == 200, r_fusion.text
    fusion_body = r_fusion.json()
    rev = fusion_body["revisionRecord"]
    assert rev["status"] == "pending"
    assert rev["scope"] == "segment"
    assert rev["sourceText"] == full_content
    assert rev["anchorMeta"]["splicedIntoChapter"] is True
    assert rev["anchorMeta"]["matchedParagraphIndices"] == [3]
    for untouched in (paras[0], paras[1], paras[3], paras[4]):
        assert untouched in rev["revisedText"]

    # 2) GET /diff validates context folding & single hunk at paragraph 3
    r_diff = client.get(f"/api/projects/{pid}/revisions/{rev['id']}/diff")
    assert r_diff.status_code == 200
    diff = r_diff.json()
    assert diff["hasConflict"] is False
    assert diff["stats"]["unchangedParagraphs"] == 4
    assert len(diff["hunks"]) == 1
    assert diff["hunks"][0]["paragraphIndex"] == 3
    assert diff["hunks"][0]["contextBefore"] == [paras[1]]
    assert diff["hunks"][0]["contextAfter"] == [paras[3]]

    # 3) POST /apply(forceOverwrite=True) preserves paras 1/2/4/5 verbatim and updates ONLY para 3
    r_apply = client.post(
        f"/api/projects/{pid}/revisions/{rev['id']}/apply",
        json={"forceOverwrite": True},
    )
    assert r_apply.status_code == 200
    applied_content = r_apply.json()["chapter"]["content"]
    applied_paras = [p.strip() for p in applied_content.splitlines() if p.strip()]
    assert applied_paras == [paras[0], paras[1], revised_para3, paras[3], paras[4]]

    # 4) POST /rollback restores exact original 5 paragraphs verbatim
    r_rb = client.post(f"/api/projects/{pid}/revisions/{rev['id']}/rollback", json={})
    assert r_rb.status_code == 200
    assert r_rb.json()["chapter"]["content"] == full_content

    # 5) Unmatched sub-segment -> 404 SEGMENT_NOT_FOUND and does NOT persist a broken revision
    before_count = client.get(f"/api/projects/{pid}/revisions?chapterId={cid}").json()["total"]
    r_missing = client.post(
        "/api/workflows/fusion-revision",
        json={
            "projectId": pid,
            "chapterId": cid,
            "sourceText": "这是一段完全不存在于本章正文中的伪造片段。",
            "userGoal": "去 AI 味",
        },
    )
    assert r_missing.status_code == 404
    assert r_missing.json()["code"] == "SEGMENT_NOT_FOUND"
    assert client.get(f"/api/projects/{pid}/revisions?chapterId={cid}").json()["total"] == before_count

    # 6) Ambiguous duplicate paragraph without context -> 409 SEGMENT_AMBIGUOUS and no broken revision saved
    dup_content = "\n\n".join([
        "第一段：开场。",
        "风停了。",
        "第三段：转场。",
        "风停了。",
        "第五段：收尾。",
    ])
    ch_dup = client.post(
        f"/api/projects/{pid}/chapters",
        json={"title": "第 2 章 重复锚点", "content": dup_content},
    ).json()
    r_amb = client.post(
        "/api/workflows/fusion-revision",
        json={
            "projectId": pid,
            "chapterId": ch_dup["id"],
            "sourceText": "风停了。",
            "userGoal": "去 AI 味",
        },
    )
    assert r_amb.status_code == 409
    assert r_amb.json()["code"] == "SEGMENT_AMBIGUOUS"
    assert client.get(f"/api/projects/{pid}/revisions?chapterId={ch_dup['id']}").json()["total"] == 0


def test_rev_major2_mcp_save_chapter_revision_guard_hash_and_atomicity(monkeypatch):
    """REV MAJOR #2: MCP save_chapter_revision enforces WORD_COUNT_DROP_GUARD, writes hashes, and uses atomic_write."""
    mcp = build_mcp_server(
        deps.workspace_service,
        deps.material_service,
        deps.knowledge_store,
        deps.gate_service,
        deps.style_service,
        diff_fn=deps.diff_service,
        export_fn=deps.export_service,
        runtime_dir_fn=deps.runtime_dir,
    )
    client = TestClient(app)
    pid = client.post("/api/projects", json={"name": "MCP修订防腰斩测试"}).json()["project"]["id"]
    orig_body = "海风卷着潮湿的盐味掠过长街，林栖将手里的旧笔记本翻到最后一页，逐字核对那串数字。" * 20
    ch = client.post(
        f"/api/projects/{pid}/chapters",
        json={"title": "第 1 章 潮声", "content": orig_body},
    ).json()
    cid = ch["id"]

    async def _run_mcp_checks():
        # 1) >40% drop with apply_to_chapter=True & force_overwrite=False -> WORD_COUNT_DROP_GUARD (pending, chapter untouched)
        res_guard = _tool_dict(
            await mcp.call_tool(
                "save_chapter_revision",
                {
                    "project_id": pid,
                    "chapter_id": cid,
                    "revised_text": "极短腰斩新稿。",
                    "change_summary": ["大幅删减"],
                    "apply_to_chapter": True,
                },
            )
        )
        assert res_guard["ok"] is False
        assert res_guard["code"] == "WORD_COUNT_DROP_GUARD"
        assert res_guard["revisionId"]
        assert deps.workspace_service().get_chapter(pid, cid).content == orig_body
        pending_rev = deps.workspace_service().get_revision(res_guard["revisionId"], project_id=pid)
        assert pending_rev.status == "pending"

        # 2) force_overwrite=True succeeds, persists base_content_hash + applied_content_hash + before_snapshot
        short_forced = "经作者确认的精简版本正文内容。"
        res_force = _tool_dict(
            await mcp.call_tool(
                "save_chapter_revision",
                {
                    "project_id": pid,
                    "chapter_id": cid,
                    "revised_text": short_forced,
                    "change_summary": ["作者确认精简"],
                    "apply_to_chapter": True,
                    "force_overwrite": True,
                },
            )
        )
        assert res_force["ok"] is True
        applied_rev_id = res_force["revisionId"]
        applied_rev = deps.workspace_service().get_revision(applied_rev_id, project_id=pid)
        assert applied_rev.status == "applied"
        assert applied_rev.base_content_hash != ""
        assert applied_rev.applied_content_hash != ""
        assert applied_rev.before_snapshot == orig_body
        assert deps.workspace_service().get_chapter(pid, cid).content == short_forced

        # 3) Manual edit after MCP apply -> rollback detects applied_content_hash mismatch -> 409 REVISION_CONFLICT
        client.patch(f"/api/projects/{pid}/chapters/{cid}", json={"content": "作者二次手动修改后的正文。"})
        r_conflict = client.post(f"/api/projects/{pid}/revisions/{applied_rev_id}/rollback", json={})
        assert r_conflict.status_code == 409
        assert r_conflict.json()["code"] == "REVISION_CONFLICT"

        r_rb = client.post(f"/api/projects/{pid}/revisions/{applied_rev_id}/rollback", json={"force": True})
        assert r_rb.status_code == 200
        assert r_rb.json()["chapter"]["content"] == orig_body

        # 4) Atomicity: if update_chapter fails mid-transaction, save_revision is rolled back (no orphan applied revision)
        ws = deps.workspace_service()
        before_revs = ws.list_revisions(pid, limit=100)
        original_update = ws.update_chapter

        def _boom(*args, **kwargs):
            raise RuntimeError("simulated disk error")

        monkeypatch.setattr(ws, "update_chapter", _boom)
        try:
            res_fail = _tool_dict(
                await mcp.call_tool(
                    "save_chapter_revision",
                    {
                        "project_id": pid,
                        "chapter_id": cid,
                        "revised_text": orig_body + "\n\n补充尾段。",
                        "change_summary": ["事务回滚测试"],
                        "apply_to_chapter": True,
                    },
                )
            )
            assert res_fail["ok"] is False
        finally:
            monkeypatch.setattr(ws, "update_chapter", original_update)

        after_revs = ws.list_revisions(pid, limit=100)
        assert len(after_revs) == len(before_revs)
        assert ws.get_chapter(pid, cid).content == orig_body

    asyncio.run(_run_mcp_checks())


def test_qa_p2_02_patch_workspace_context_nonexistent_project_returns_404():
    """QA P2-02: PATCH /api/workspace/context with nonexistent project_id returns 404 RESOURCE_NOT_FOUND instead of 500 IntegrityError."""
    client = TestClient(app)
    r = client.patch(
        "/api/workspace/context",
        params={"project_id": "nonexistent-project-qa-p2-02"},
        json={"activePanel": "editor"},
    )
    assert r.status_code == 404, r.text
    body = r.json()
    assert body["code"] == "RESOURCE_NOT_FOUND"
