"""WT-2 comprehensive unit & integration regression tests (v1.1 core fixes, async memory sync, pagination, export, wiring).

Covers:
- AC-01 / AC-02: deps.llm_client() wired to DynamicLLMClient, hot-reload via PUT /api/llm/settings,
  and HTTP 400 LLM_NOT_CONFIGURED across all explicit AI endpoints in default real mode.
- AC-03: Crash #2 (knowledge/store.py 3-arg upsert_character_state + field normalization) &
  Crash #3 (workspace_service.get_story_asset structured_data deserialization).
- AC-04: PATCH /chapters/{id} title-only update without content (no 422, content preserved, no memory sync),
  plus title length (1..120) and chapterOrder >= 1 validation.
- AC-10 / AC-11 / PMO Q-05: locked chapter 409 CHAPTER_LOCKED across PATCH, DELETE, generate,
  generate-stream, MCP save_chapter_draft, MCP save_chapter_revision(apply_to_chapter=True),
  and explicit unlock flow.
- AC-17 / AC-18: Non-blocking PATCH save, zero asyncio.run in routers/workspace.py & mcp/server.py,
  debounced coalescing, memory-sync-status endpoint, and anti-overwrite arbitration (never wipe DSH
  summaries/foreshadowing on unconfigured/failed/stub LLM).
- AC-19: > 80 messages cursor pagination (default latest 50 reversed to ASC, GET /api/chat/messages).
- AC-21 / AC-24: routers/chat.py ignores spoofed Host header, enforces CHAT_TURN_IN_PROGRESS 409 before
  writing user message, emits fallback SSE error and releases lock on unexpected exception.
- AC-25: Cross-project IDOR isolation across characters/volumes/relationships/foreshadows/outlines/
  character-states/summaries/export/memory-sync-status.
- AC-26: Cross-DB + filesystem delete_project_cascade (workspace.db + materials.db + styles.db + dsh/<pid>).
- AC-27: MCP enum validation + synonym normalization, read-side defensive fallback, save_chapter_revision
  fail_run fallback, and WorkspaceService concurrent stress test.
- AC-29 / AC-30: Full-book & single-chapter .txt / .md export, volume ordering, includeVolumes/skipEmpty,
  UTF-8 no-BOM, RFC 5987 Content-Disposition, filename sanitization, empty book 400, empty chapter 200,
  and CORS expose_headers.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from apps.api.writer_agent_api import deps
from apps.api.writer_agent_api.knowledge import RealKnowledgeStore
from apps.api.writer_agent_api.llm import DynamicLLMClient, LLMResponse
from apps.api.writer_agent_api.llm import dynamic_client as dynamic_mod
from apps.api.writer_agent_api.main import app
from apps.api.writer_agent_api.mcp import server as mcp_mod
from apps.api.writer_agent_api.mcp.server import build_mcp_server
from apps.api.writer_agent_api.routers import workspace as workspace_router_mod
from apps.api.writer_agent_api.services.export_service import (
    build_content_disposition,
    sanitize_export_filename,
)
from apps.api.writer_agent_api.services.gate_service import GateService
from apps.api.writer_agent_api.services.material_library_service import MaterialLibraryService
from apps.api.writer_agent_api.services.memory_sync_service import MemorySyncService
from apps.api.writer_agent_api.services.summary_service import ChapterSummarizer, compute_content_hash
from apps.api.writer_agent_api.services.verify_service import ConsistencyVerifier
from apps.api.writer_agent_api.services.workspace_service import WorkspaceService, format_updated_label


class _FakeRealLLM:
    def __init__(self, reply: str = "", *, fail: bool = False, delay: float = 0.0) -> None:
        self.reply = reply
        self.fail = fail
        self.delay = delay
        self.calls: list[dict[str, Any]] = []

    @property
    def is_real(self) -> bool:
        return True

    @property
    def is_stub(self) -> bool:
        return False

    def require_configured(self) -> None:
        return None

    def chat(self, messages, *, temperature=None, max_tokens=None, timeout=None) -> LLMResponse:
        if self.delay > 0:
            time.sleep(self.delay)
        self.calls.append({"messages": messages, "temperature": temperature})
        if self.fail:
            raise RuntimeError("upstream timeout")
        return LLMResponse(text=self.reply, model="fake-real-model", finish_reason="stop")

    async def achat(self, messages, *, temperature=None, max_tokens=None, timeout=None) -> LLMResponse:
        return self.chat(messages, temperature=temperature, max_tokens=max_tokens, timeout=timeout)


def _tool_dict(res) -> dict:
    structured = getattr(res, "structured_content", None)
    if isinstance(structured, dict):
        return structured
    content = getattr(res, "content", None)
    if isinstance(content, list) and content:
        text = getattr(content[0], "text", "")
        if text:
            return json.loads(text)
    raise AssertionError(f"Unexpected MCP tool result: {res!r}")


# ── AC-01 / AC-02: Unified DynamicLLMClient wiring & 400 LLM_NOT_CONFIGURED ──


def test_deps_llm_client_is_dynamic_and_hot_reloads(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("WRITER_AGENT_LLM_MODE", raising=False)
    client = deps.llm_client()
    assert isinstance(client, DynamicLLMClient)
    assert client.is_real is False

    built_cfgs: list[dict[str, Any]] = []

    def _fake_builder(cfg: dict[str, Any]):
        built_cfgs.append(dict(cfg))
        return _FakeRealLLM(reply=f"from:{cfg['model']}:{cfg['api_key']}")

    monkeypatch.setattr(dynamic_mod, "_build_client_for_config", _fake_builder)

    http = TestClient(app)
    r_save = http.put(
        "/api/llm/settings",
        json={
            "preset": "deepseek",
            "protocol": "deepseek-official",
            "baseUrl": "https://api.deepseek.com/v1",
            "model": "deepseek-chat",
            "apiKey": "sk-live-key-one-123456",
        },
    )
    assert r_save.status_code == 200
    assert client.is_real is True
    resp1 = client.chat([{"role": "user", "content": "hi"}])
    assert resp1.text == "from:deepseek-chat:sk-live-key-one-123456"

    # Update model + key via REST API -> immediate hot reload without restart
    r_save2 = http.put(
        "/api/llm/settings",
        json={
            "preset": "deepseek",
            "protocol": "deepseek-official",
            "baseUrl": "https://api.deepseek.com/v1",
            "model": "deepseek-reasoner",
            "apiKey": "sk-live-key-two-654321",
        },
    )
    assert r_save2.status_code == 200
    resp2 = client.chat([{"role": "user", "content": "hi"}])
    assert resp2.text == "from:deepseek-reasoner:sk-live-key-two-654321"
    assert len(built_cfgs) == 2

    # Clear key -> immediately unconfigured
    r_clear = http.put("/api/llm/settings", json={"clearApiKey": True})
    assert r_clear.status_code == 200
    assert client.is_real is False


def test_unconfigured_llm_returns_400_across_explicit_ai_endpoints(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("WRITER_AGENT_LLM_MODE", raising=False)
    client = TestClient(app)
    created = client.post("/api/projects", json={"name": "未配Key验证", "genre": "悬疑"})
    assert created.status_code == 200
    pid = created.json()["project"]["id"]
    ch = client.post(
        f"/api/projects/{pid}/chapters",
        json={"title": "第 1 章", "content": "雨夜旧电台响起一段陌生频率。"},
    )
    assert ch.status_code == 200
    cid = ch.json()["id"]

    endpoints = [
        ("POST", f"/api/projects/{pid}/chapters/{cid}/summarize", None),
        ("POST", f"/api/projects/{pid}/summarize-all", None),
        ("POST", f"/api/projects/{pid}/chapters/{cid}/verify", None),
        ("POST", f"/api/projects/{pid}/knowledge-query", {"question": "主角是谁？"}),
        ("POST", "/api/diagnose", {"projectId": pid, "chapterId": cid, "sourceText": "她很震惊。"}),
        ("POST", "/api/revise", {"projectId": pid, "chapterId": cid, "sourceText": "她很震惊。"}),
        ("POST", "/api/workflows/diagnose", {"projectId": pid, "chapterId": cid, "sourceText": "她很震惊。"}),
        ("POST", "/api/workflows/fusion-revision", {"projectId": pid, "chapterId": cid, "sourceText": "她很震惊。"}),
        ("POST", f"/api/projects/{pid}/chapters/generate", {"projectId": pid, "userGoal": "续写"}),
        ("POST", f"/api/projects/{pid}/chapters/generate-stream", {"projectId": pid, "userGoal": "续写"}),
        ("POST", f"/api/projects/{pid}/generate-outline", {"projectId": pid, "targetCount": 3}),
    ]
    for method, path, payload in endpoints:
        resp = client.request(method, path, json=payload)
        assert resp.status_code == 400, f"{method} {path} expected 400, got {resp.status_code}: {resp.text}"
        body = resp.json()
        assert body.get("code") == "LLM_NOT_CONFIGURED", f"{path} missing LLM_NOT_CONFIGURED: {body}"
        assert "[stub-llm]" not in resp.text


# ── AC-03: Crash #2 & Crash #3 fixes ──


def test_crash3_get_story_asset_deserializes_structured_data(tmp_path: Path):
    ms = MaterialLibraryService(tmp_path / "materials.db")
    ws = WorkspaceService(tmp_path / "workspace.db", ms)
    try:
        pid = ws.create_project("Crash3测试").project.id
        saved = ws.write_specification(
            pid,
            "specify",
            subtype="genre",
            structured_data={"platform": "起点", "reader": "男频", "main_genre": "悬疑"},
            content="题材定位说明",
            title="题材定位",
        )
        fetched = ws.get_story_asset(pid, saved.id)
        assert fetched.structured_data == {"platform": "起点", "reader": "男频", "main_genre": "悬疑"}
    finally:
        ws.close_all()
        ms.close_all()


def test_crash2_extract_and_update_writes_character_states_in_camelcase(tmp_path: Path):
    ms = MaterialLibraryService(tmp_path / "materials.db")
    ws = WorkspaceService(tmp_path / "workspace.db", ms)
    try:
        pid = ws.create_project("Crash2测试").project.id
        char = ws.upsert_character(pid, "char-linqi", {"name": "林栖", "story_role": "protagonist"})
        ch = ws.create_chapter(pid, "第 1 章", content="林栖在阁楼找到了生锈钥匙并决定隐瞒沈砚。")
        fake_llm = _FakeRealLLM(
            reply=json.dumps(
                {
                    "summary": "林栖在阁楼发现钥匙并对沈砚隐瞒真相。",
                    "keyEvents": ["发现生锈钥匙"],
                    "charactersPresent": ["林栖"],
                    "foreshadowingProgress": [{"action": "planted", "description": "生锈钥匙的来历"}],
                    "characterStateChanges": [
                        {
                            "name": "林栖",
                            "currentIdentity": "值夜电台员",
                            "currentGoal": "查明钥匙对应的保险柜",
                            "resource": "一把带编号的生锈钥匙",
                            "relationshipChange": "开始对沈砚有所保留",
                            "publicImage": "冷静克制的记录者",
                            "secret": "私藏了旧电台原始磁带",
                        }
                    ],
                },
                ensure_ascii=False,
            )
        )
        summarizer = ChapterSummarizer(ws, fake_llm)
        ks = RealKnowledgeStore(ws, summarizer, ConsistencyVerifier(ws, fake_llm), fake_llm)
        res = asyncio.run(ks.extract_and_update(pid, ch.id, ch.content))
        assert res.updated is True
        assert "1 个角色状态变化" in res.notes

        states = ws.list_character_states_for_chapter(ch.id, project_id=pid)
        assert len(states) == 1
        st = states[0]
        assert st["characterId"] == char["id"]
        assert st["currentIdentity"] == "值夜电台员"
        assert st["currentGoal"] == "查明钥匙对应的保险柜"
        assert st["currentResource"] == "一把带编号的生锈钥匙"
        assert st["currentRelationshipChange"] == "开始对沈砚有所保留"
        assert st["currentPublicImage"] == "冷静克制的记录者"
        assert st["currentSecret"] == "私藏了旧电台原始磁带"

        # Direct upsert_character_state also returns camelCase consistently
        upserted = ws.upsert_character_state(
            pid,
            "cstate-direct",
            {"character_id": char["id"], "chapter_id": ch.id, "current_goal": "验证新目标"},
        )
        assert upserted["characterId"] == char["id"]
        assert upserted["chapterId"] == ch.id
        assert upserted["currentGoal"] == "验证新目标"
    finally:
        ws.close_all()
        ms.close_all()


# ── AC-04: Title-only update without content & validation ──


def test_patch_chapter_title_only_without_content_and_validation():
    client = TestClient(app)
    pid = client.post("/api/projects", json={"name": "改标题测试"}).json()["project"]["id"]
    ch = client.post(
        f"/api/projects/{pid}/chapters",
        json={"title": "第 1 章 原标题", "content": "这是绝对不能被覆盖的正文内容。"},
    ).json()
    cid = ch["id"]

    # Clear any status from create_chapter to verify title-only PATCH does not schedule sync
    deps.memory_sync_service().cancel_chapter(pid, cid)

    r = client.patch(f"/api/projects/{pid}/chapters/{cid}", json={"title": "第 1 章 改后标题"})
    assert r.status_code == 200
    updated = r.json()
    assert updated["title"] == "第 1 章 改后标题"
    assert updated["content"] == "这是绝对不能被覆盖的正文内容。"

    sync_st = client.get(f"/api/projects/{pid}/chapters/{cid}/memory-sync-status")
    assert sync_st.status_code == 200
    assert sync_st.json()["status"] == "idle"

    # Empty title -> 422
    r_empty = client.patch(f"/api/projects/{pid}/chapters/{cid}", json={"title": "   "})
    assert r_empty.status_code == 422

    # Title > 120 chars -> 422
    r_long = client.patch(f"/api/projects/{pid}/chapters/{cid}", json={"title": "字" * 121})
    assert r_long.status_code == 422

    # chapterOrder < 1 -> 422
    r_order = client.patch(f"/api/projects/{pid}/chapters/{cid}", json={"chapterOrder": 0})
    assert r_order.status_code == 422


# ── AC-10 / AC-11 / PMO Q-05: Locked chapter full-path 409 guard & unlock ──


def test_locked_chapter_guard_all_paths_and_unlock():
    client = TestClient(app)
    pid = client.post("/api/projects", json={"name": "定稿锁测试"}).json()["project"]["id"]
    ch = client.post(
        f"/api/projects/{pid}/chapters",
        json={"title": "第 1 章 定稿", "content": "不可篡改的定稿正文。"},
    ).json()
    cid = ch["id"]

    # Lock via /status
    r_lock = client.patch(f"/api/projects/{pid}/chapters/{cid}/status", json={"status": "locked"})
    assert r_lock.status_code == 200
    assert r_lock.json()["status"] == "locked"

    # 1) PATCH content -> 409 CHAPTER_LOCKED
    r_content = client.patch(f"/api/projects/{pid}/chapters/{cid}", json={"content": "恶意覆盖"})
    assert r_content.status_code == 409
    assert r_content.json()["code"] == "CHAPTER_LOCKED"

    # 2) PATCH title -> 409 CHAPTER_LOCKED
    r_title = client.patch(f"/api/projects/{pid}/chapters/{cid}", json={"title": "恶意改标题"})
    assert r_title.status_code == 409
    assert r_title.json()["code"] == "CHAPTER_LOCKED"

    # 3) DELETE locked chapter -> 409 CHAPTER_LOCKED
    r_del = client.delete(f"/api/projects/{pid}/chapters/{cid}")
    assert r_del.status_code == 409
    assert r_del.json()["code"] == "CHAPTER_LOCKED"

    # 4) POST /chapters/generate targeting locked chapter -> 409 CHAPTER_LOCKED
    r_gen = client.post(
        f"/api/projects/{pid}/chapters/generate",
        json={"projectId": pid, "targetChapterId": cid, "userGoal": "重写"},
    )
    assert r_gen.status_code == 409
    assert r_gen.json()["code"] == "CHAPTER_LOCKED"

    # 5) POST /chapters/generate-stream targeting locked chapter -> 409 CHAPTER_LOCKED
    r_stream = client.post(
        f"/api/projects/{pid}/chapters/generate-stream",
        json={"projectId": pid, "targetChapterId": cid, "userGoal": "重写"},
    )
    assert r_stream.status_code == 409
    assert r_stream.json()["code"] == "CHAPTER_LOCKED"

    # 6) MCP save_chapter_draft & save_chapter_revision(apply_to_chapter=True) blocked
    mcp = build_mcp_server(
        deps.workspace_service,
        deps.material_service,
        deps.knowledge_store,
        deps.gate_service,
        deps.style_service,
    )
    draft_blocked = _tool_dict(
        asyncio.run(
            mcp.call_tool(
                "save_chapter_draft",
                {"project_id": pid, "chapter_id": cid, "title": "新标题", "content": "覆盖"},
            )
        )
    )
    assert draft_blocked["ok"] is False
    assert draft_blocked["code"] == "CHAPTER_LOCKED"

    rev_blocked = _tool_dict(
        asyncio.run(
            mcp.call_tool(
                "save_chapter_revision",
                {
                    "project_id": pid,
                    "chapter_id": cid,
                    "revised_text": "覆写正文",
                    "change_summary": ["改写"],
                    "apply_to_chapter": True,
                },
            )
        )
    )
    assert rev_blocked["ok"] is False
    assert rev_blocked["code"] == "CHAPTER_LOCKED"

    # apply_to_chapter=False is allowed to record revision without touching content
    rev_record = _tool_dict(
        asyncio.run(
            mcp.call_tool(
                "save_chapter_revision",
                {
                    "project_id": pid,
                    "chapter_id": cid,
                    "revised_text": "留存修订稿",
                    "change_summary": ["仅留存"],
                    "apply_to_chapter": False,
                },
            )
        )
    )
    assert rev_record["ok"] is True

    # Verify original content untouched (v1.2 default lazy load: activeChapter carries full content)
    ws_after = client.get("/api/workspace", params={"project_id": pid}).json()
    assert ws_after["activeChapter"]["content"] == "不可篡改的定稿正文。"

    # 7) Explicit unlock via PATCH /chapters/{cid} with status="revised" succeeds
    r_unlock = client.patch(f"/api/projects/{pid}/chapters/{cid}", json={"status": "revised"})
    assert r_unlock.status_code == 200
    assert r_unlock.json()["status"] == "revised"

    # Now editing and deleting succeed
    r_edit = client.patch(f"/api/projects/{pid}/chapters/{cid}", json={"content": "解锁后已修改。"})
    assert r_edit.status_code == 200
    assert r_edit.json()["content"] == "解锁后已修改。"

    r_del_ok = client.delete(f"/api/projects/{pid}/chapters/{cid}")
    assert r_del_ok.status_code == 200


# ── AC-17 / AC-18: Non-blocking async debounced memory sync & anti-overwrite ──


def test_no_asyncio_run_in_workspace_router_or_mcp_server():
    ws_src = inspect.getsource(workspace_router_mod)
    mcp_src = inspect.getsource(mcp_mod)
    assert "asyncio.run(" not in ws_src
    assert "asyncio.run(" not in mcp_src


def test_async_memory_sync_nonblocking_debounce_and_anti_overwrite(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("WRITER_MEMORY_SYNC_DEBOUNCE_SEC", "0.08")

    # 1) Non-blocking HTTP PATCH even with slow LLM, and 3 rapid saves coalesce into 1 LLM call
    slow_llm = _FakeRealLLM(
        reply=json.dumps(
            {
                "summary": "最新第3版摘要",
                "keyEvents": ["事件3"],
                "charactersPresent": ["林栖"],
                "foreshadowingProgress": [{"action": "planted", "description": "新线索"}],
                "characterStateChanges": [],
            },
            ensure_ascii=False,
        ),
        delay=0.05,
    )
    ms = MaterialLibraryService(tmp_path / "materials.db")
    ws = WorkspaceService(tmp_path / "workspace.db", ms)
    try:
        pid = ws.create_project("异步记忆测试").project.id
        ch = ws.create_chapter(pid, "第 1 章", content="初始内容")

        summarizer = ChapterSummarizer(ws, slow_llm)
        sync_svc = MemorySyncService(ws, summarizer, slow_llm, debounce_sec=0.08)

        async def _run_debounce():
            sync_svc.attach_loop(asyncio.get_running_loop())
            t0 = time.monotonic()
            for i in range(1, 4):
                text = f"第 {i} 次连续保存的正文内容。"
                ws.update_chapter(pid, ch.id, content=text)
                rec = sync_svc.schedule(pid, ch.id, text)
                assert rec.status == "pending"
                await asyncio.sleep(0.02)
            schedule_elapsed = time.monotonic() - t0
            assert schedule_elapsed < 0.3
            await asyncio.sleep(0.35)
            await sync_svc.shutdown()

        asyncio.run(_run_debounce())
        assert len(slow_llm.calls) == 1
        saved_sum = ws.get_chapter_summary(ch.id, project_id=pid)
        assert saved_sum is not None
        assert saved_sum["summary"] == "最新第3版摘要"
        assert saved_sum["source"] == "auto"

        # 2) AC-18: DSH summary & 3 foreshadowing events must NEVER be overwritten on failed/unconfigured LLM
        dsh_text = "微调标点后的正文。"
        ws.update_chapter(pid, ch.id, content=dsh_text)
        ws.save_chapter_summary(
            ch.id,
            pid,
            "DSH 高质量摘要",
            ["核心事件"],
            ["林栖"],
            [],
            len(dsh_text),
            source="dsh",
            content_hash=compute_content_hash(dsh_text),
        )
        ws.replace_foreshadowing_events(
            ch.id,
            pid,
            [
                {"chapter_order": 1, "action": "planted", "description": "伏笔一"},
                {"chapter_order": 1, "action": "planted", "description": "伏笔二"},
                {"chapter_order": 1, "action": "planted", "description": "伏笔三"},
            ],
        )

        # 2a) Unconfigured LLM -> skipped_unconfigured, preserves DSH summary & 3 events
        unconf_sync = MemorySyncService(ws, ChapterSummarizer(ws, None), None, debounce_sec=0.01)
        rec_unconf = asyncio.run(unconf_sync.run_now(pid, ch.id, dsh_text))
        assert rec_unconf.status == "skipped_unconfigured"
        assert ws.get_chapter_summary(ch.id, project_id=pid)["summary"] == "DSH 高质量摘要"
        assert len(ws.list_foreshadowing_events(pid)) == 3

        # 2b) Failing LLM on new text -> failed, preserves DSH summary & 3 events
        edited_text = "微调标点后的正文！"
        ws.update_chapter(pid, ch.id, content=edited_text)
        failing_llm = _FakeRealLLM(fail=True)
        fail_sync = MemorySyncService(ws, ChapterSummarizer(ws, failing_llm), failing_llm, debounce_sec=0.01)
        rec_fail = asyncio.run(fail_sync.run_now(pid, ch.id, edited_text))
        assert rec_fail.status == "failed"
        assert ws.get_chapter_summary(ch.id, project_id=pid)["summary"] == "DSH 高质量摘要"
        assert len(ws.list_foreshadowing_events(pid)) == 3

        # 2c) Same content_hash as DSH summary -> skips calling LLM and preserves source="dsh"
        ws.update_chapter(pid, ch.id, content=dsh_text)
        probe_llm = _FakeRealLLM(reply='{"summary": "不应覆盖"}')
        dsh_guard_sync = MemorySyncService(ws, ChapterSummarizer(ws, probe_llm), probe_llm, debounce_sec=0.01)
        rec_same = asyncio.run(dsh_guard_sync.run_now(pid, ch.id, dsh_text))
        assert rec_same.status == "synced"
        assert len(probe_llm.calls) == 0
        assert ws.get_chapter_summary(ch.id, project_id=pid)["summary"] == "DSH 高质量摘要"
        assert ws.get_chapter_summary(ch.id, project_id=pid)["source"] == "dsh"
    finally:
        ws.close_all()
        ms.close_all()


# ── AC-19: Chat message cursor pagination (> 80 messages) ──


def test_chat_messages_cursor_pagination_over_120_messages():
    client = TestClient(app)
    created = client.post("/api/projects", json={"name": "长对话分页测试"}).json()
    pid = created["project"]["id"]
    conv_id = created["context"]["conversationId"]
    ws = deps.workspace_service()

    for i in range(1, 121):
        ws.add_message(pid, conv_id, "user" if i % 2 else "assistant", f"message-{i:03d}")

    # Initial /api/workspace returns latest 50 messages (71..120) in chronological ASC order
    snap = client.get("/api/workspace", params={"project_id": pid}).json()
    msgs1 = snap["messages"]
    assert len(msgs1) == 50
    assert msgs1[0]["content"] == "message-071"
    assert msgs1[-1]["content"] == "message-120"
    assert snap["hasMoreMessages"] is True
    assert snap["messagesBeforeCursor"] == msgs1[0]["id"]

    # Page 2 via GET /api/chat/messages?before=... -> messages 21..70
    page2 = client.get(
        "/api/chat/messages",
        params={"projectId": pid, "conversationId": conv_id, "before": snap["messagesBeforeCursor"], "limit": 50},
    )
    assert page2.status_code == 200
    p2 = page2.json()
    assert len(p2["messages"]) == 50
    assert p2["messages"][0]["content"] == "message-021"
    assert p2["messages"][-1]["content"] == "message-070"
    assert p2["hasMore"] is True

    # Page 3 -> messages 1..20, hasMore=False
    page3 = client.get(
        "/api/chat/messages",
        params={"projectId": pid, "conversationId": conv_id, "before": p2["beforeCursor"], "limit": 50},
    )
    assert page3.status_code == 200
    p3 = page3.json()
    assert len(p3["messages"]) == 20
    assert p3["messages"][0]["content"] == "message-001"
    assert p3["messages"][-1]["content"] == "message-020"
    assert p3["hasMore"] is False


# ── AC-21 & AC-24: routers/chat.py loopback /mcp, CHAT_TURN_IN_PROGRESS 409, SSE error fallback ──


def test_chat_router_loopback_mcp_turn_conflict_and_sse_error_fallback(monkeypatch: pytest.MonkeyPatch):
    client = TestClient(app)
    created = client.post("/api/projects", json={"name": "聊天安全与互斥测试"}).json()
    pid = created["project"]["id"]
    conv_id = created["context"]["conversationId"]
    runner = deps.dsh_runner()

    # 1) Spoofed Host header must NOT leak into mcp_url
    captured_urls: list[str] = []
    orig_stream = runner.stream_turn

    async def _spy_stream_turn(**kwargs):
        captured_urls.append(kwargs["mcp_url"])
        async for ev in orig_stream(**kwargs):
            yield ev

    monkeypatch.setattr(runner, "stream_turn", _spy_stream_turn)
    with client.stream(
        "POST",
        "/api/chat/messages/stream",
        headers={"Host": "evil.example.com"},
        json={"projectId": pid, "conversationId": conv_id, "content": "检查回调地址"},
    ) as resp:
        assert resp.status_code == 200
        _ = "".join(resp.iter_text())
    assert len(captured_urls) == 1
    assert captured_urls[0].startswith("http://127.0.0.1:")
    assert captured_urls[0].endswith("/mcp")
    assert "evil.example.com" not in captured_urls[0]

    # 2) Concurrent turn conflict -> 409 CHAT_TURN_IN_PROGRESS and NO user message written
    before_count = len(deps.workspace_service().list_messages(pid, conv_id, limit=200))
    lock = runner.get_turn_lock(pid, conv_id)
    asyncio.run(lock.acquire())
    try:
        r_conflict = client.post(
            "/api/chat/messages/stream",
            json={"projectId": pid, "conversationId": conv_id, "content": "并发消息"},
        )
        assert r_conflict.status_code == 409
        assert r_conflict.json()["code"] == "CHAT_TURN_IN_PROGRESS"
        after_count = len(deps.workspace_service().list_messages(pid, conv_id, limit=200))
        assert after_count == before_count
    finally:
        runner.release_turn_lock(pid, conv_id)

    # 3) Unhandled stream error emits SSE error event and releases turn lock
    async def _exploding_stream(**kwargs):
        if False:
            yield {}
        raise RuntimeError("boom inside stream")

    monkeypatch.setattr(runner, "stream_turn", _exploding_stream)
    with client.stream(
        "POST",
        "/api/chat/messages/stream",
        json={"projectId": pid, "conversationId": conv_id, "content": "触发异常"},
    ) as resp_err:
        assert resp_err.status_code == 200
        body_err = "".join(resp_err.iter_text())
    assert '"type": "error"' in body_err
    assert '"code": "INTERNAL_ERROR"' in body_err
    assert runner.is_turn_in_progress(pid, conv_id) is False


# ── AC-25: Cross-project IDOR isolation ──


def test_cross_project_idor_isolation():
    client = TestClient(app)
    pid_a = client.post("/api/projects", json={"name": "项目A"}).json()["project"]["id"]
    pid_b = client.post("/api/projects", json={"name": "项目B"}).json()["project"]["id"]

    ch_a = client.post(
        f"/api/projects/{pid_a}/chapters",
        json={"title": "A的第一章", "content": "A的私密正文"},
    ).json()
    cid_a = ch_a["id"]
    char_a = client.post(
        f"/api/projects/{pid_a}/characters",
        json={"name": "林栖A", "storyRole": "protagonist"},
    ).json()
    char_a2 = client.post(
        f"/api/projects/{pid_a}/characters",
        json={"name": "沈砚A", "storyRole": "deuteragonist"},
    ).json()
    vol_a = client.post(f"/api/projects/{pid_a}/volumes", json={"title": "A的第一卷"}).json()
    rel_a = client.post(
        f"/api/projects/{pid_a}/relationships",
        json={"characterIdA": char_a["id"], "characterIdB": char_a2["id"], "relType": "搭档"},
    ).json()
    fore_a = client.post(
        f"/api/projects/{pid_a}/foreshadows",
        json={"title": "A的伏笔", "layer": "mid", "status": "planted"},
    ).json()
    client.put(
        f"/api/projects/{pid_a}/chapters/{cid_a}/outline",
        json={"chapterFunction": "A的章纲功能"},
    )
    client.post(
        f"/api/projects/{pid_a}/chapters/{cid_a}/character-states",
        json={"characterId": char_a["id"], "currentGoal": "A的目标"},
    )
    deps.workspace_service().save_chapter_summary(
        cid_a, pid_a, "A的摘要", [], [], [], 10, source="manual"
    )

    # Project B tries to read/overwrite/delete Project A's resources -> ALL 404
    idor_attempts = [
        ("PUT", f"/api/projects/{pid_b}/characters/{char_a['id']}", {"name": "被劫持"}),
        ("DELETE", f"/api/projects/{pid_b}/characters/{char_a['id']}", None),
        ("PUT", f"/api/projects/{pid_b}/volumes/{vol_a['id']}", {"title": "被劫持卷"}),
        ("DELETE", f"/api/projects/{pid_b}/volumes/{vol_a['id']}", None),
        ("PUT", f"/api/projects/{pid_b}/relationships/{rel_a['id']}", {"relType": "篡改"}),
        ("DELETE", f"/api/projects/{pid_b}/relationships/{rel_a['id']}", None),
        ("PUT", f"/api/projects/{pid_b}/foreshadows/{fore_a['id']}", {"title": "被劫持伏笔"}),
        ("DELETE", f"/api/projects/{pid_b}/foreshadows/{fore_a['id']}", None),
        ("GET", f"/api/projects/{pid_b}/chapters/{cid_a}/outline", None),
        ("PUT", f"/api/projects/{pid_b}/chapters/{cid_a}/outline", {"chapterFunction": "篡改"}),
        ("GET", f"/api/projects/{pid_b}/chapters/{cid_a}/character-states", None),
        (
            "POST",
            f"/api/projects/{pid_b}/chapters/{cid_a}/character-states",
            {"characterId": char_a["id"], "currentGoal": "篡改"},
        ),
        ("GET", f"/api/projects/{pid_b}/chapters/{cid_a}/summary", None),
        ("GET", f"/api/projects/{pid_b}/chapters/{cid_a}/export", None),
        ("GET", f"/api/projects/{pid_b}/chapters/{cid_a}/memory-sync-status", None),
    ]
    for method, path, body in idor_attempts:
        resp = client.request(method, path, json=body)
        assert resp.status_code == 404, f"IDOR {method} {path} returned {resp.status_code}: {resp.text}"

    # Confirm Project A's characters and chapter are completely intact
    chars_a = client.get(f"/api/projects/{pid_a}/characters").json()
    assert len(chars_a) == 2
    assert any(c["name"] == "林栖A" for c in chars_a)
    assert all(c["projectId"] == pid_a for c in chars_a)


# ── AC-26: Cross-DB + filesystem cascade delete ──


def test_delete_project_cascades_across_three_dbs_and_dsh_dir(tmp_path: Path):
    client = TestClient(app)
    pid = client.post("/api/projects", json={"name": "级联删除测试"}).json()["project"]["id"]
    ch = client.post(
        f"/api/projects/{pid}/chapters",
        json={"title": "第 1 章", "content": "测试级联删除正文。"},
    ).json()
    cid = ch["id"]

    # 1) workspace.db extra tables
    ws = deps.workspace_service()
    ws.record_phase_history(pid, from_phase=None, to_phase="story_core", triggered_by="test")
    ws.create_draft(pid, None, "story_core", title="草案", draft_data={"a": 1})

    # 2) materials.db link
    ms = deps.material_service()
    pkg = tmp_path / "mat.json"
    pkg.write_text(
        json.dumps(
            {
                "packageInfo": {"id": "lib-cascade", "name": "级联素材库"},
                "materials": [{"id": "m1", "type": "word", "text": "压迫感", "category": "环境"}],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    ms.import_file_path(str(pkg), project_id=pid)
    assert any(lib.id == "lib-cascade" for lib in ms.list_libraries_for_project(pid))

    # 3) styles.db binding
    ss = deps.style_service()
    sample = "雨砸在铁皮檐上，啪啪作响。" * 25
    ss.extract_profile(
        name="级联风格",
        sample_text=sample,
        project_id=pid,
        bind_to_project=True,
        use_llm=False,
    )
    assert ss.get_project_binding(pid) is not None

    # 4) DSH runtime dir
    dsh_dir = deps.dsh_runner()._prepare_project_home(pid)
    (dsh_dir / "session.txt").write_text("temp", encoding="utf-8")
    assert dsh_dir.is_dir()

    # Delete project via REST endpoint
    r_del = client.delete(f"/api/projects/{pid}")
    assert r_del.status_code == 200

    # Assert all 4 layers cleaned up
    assert client.get("/api/workspace", params={"project_id": pid}).status_code == 404
    assert ms.list_libraries_for_project(pid) == []
    assert ss.get_project_binding(pid) is None
    assert not dsh_dir.exists()
    assert deps.memory_sync_service().get_status(pid, cid).status == "idle"


# ── AC-27: MCP enum validation, synonym normalization, defensive read fallback, fail_run ──


def test_mcp_enum_validation_defensive_read_and_revision_fail_run():
    client = TestClient(app)
    pid = client.post("/api/projects", json={"name": "枚举与回滚测试"}).json()["project"]["id"]
    ch = client.post(f"/api/projects/{pid}/chapters", json={"title": "第 1 章", "content": "原文"}).json()
    cid = ch["id"]

    mcp = build_mcp_server(
        deps.workspace_service,
        deps.material_service,
        deps.knowledge_store,
        deps.gate_service,
        deps.style_service,
    )

    # Invalid enums rejected cleanly
    bad_role = _tool_dict(
        asyncio.run(mcp.call_tool("upsert_character", {"project_id": pid, "name": "龙傲天", "story_role": "god_mode"}))
    )
    assert bad_role["ok"] is False and "story_role" in bad_role["error"]

    bad_layer = _tool_dict(
        asyncio.run(mcp.call_tool("upsert_foreshadow", {"project_id": pid, "title": "伏笔", "layer": "infinite"}))
    )
    assert bad_layer["ok"] is False and "layer" in bad_layer["error"]

    bad_fstatus = _tool_dict(
        asyncio.run(mcp.call_tool("upsert_foreshadow", {"project_id": pid, "title": "伏笔", "status": "unknown"}))
    )
    assert bad_fstatus["ok"] is False and "status" in bad_fstatus["error"]

    bad_cstatus = _tool_dict(
        asyncio.run(
            mcp.call_tool(
                "save_chapter_draft",
                {"project_id": pid, "title": "新章", "content": "正文", "status": "published"},
            )
        )
    )
    assert bad_cstatus["ok"] is False and "status" in bad_cstatus["error"]

    bad_atype = _tool_dict(
        asyncio.run(
            mcp.call_tool(
                "upsert_story_spec",
                {"project_id": pid, "asset_type": "invalid_type", "title": "t", "content": "c"},
            )
        )
    )
    assert bad_atype["ok"] is False and "asset_type" in bad_atype["error"]

    # Valid Chinese synonyms normalize cleanly
    ok_char = _tool_dict(
        asyncio.run(mcp.call_tool("upsert_character", {"project_id": pid, "name": "沈砚", "story_role": "主角"}))
    )
    assert ok_char["ok"] is True
    assert ok_char["character"]["storyRole"] == "protagonist"

    ok_fore = _tool_dict(
        asyncio.run(
            mcp.call_tool(
                "upsert_foreshadow",
                {"project_id": pid, "title": "旧钟表", "layer": "长期", "status": "已回收"},
            )
        )
    )
    assert ok_fore["ok"] is True
    assert ok_fore["foreshadow"]["layer"] == "long"
    assert ok_fore["foreshadow"]["status"] == "resolved"

    # Legacy dirty DB row must not break GET /api/workspace (defensive read fallback)
    ws = deps.workspace_service()
    with ws._lock:
        with ws.conn:
            ws.conn.execute("UPDATE chapters SET status = 'corrupt_legacy' WHERE id = ?", (cid,))
    r_ws = client.get("/api/workspace", params={"project_id": pid})
    assert r_ws.status_code == 200
    assert r_ws.json()["chapters"][0]["status"] == "draft"

    # save_chapter_revision fail_run fallback when save_revision raises
    orig_save_rev = ws.save_revision

    def _boom(*args, **kwargs):
        raise RuntimeError("disk full simulated")

    ws.save_revision = _boom  # type: ignore[method-assign]
    try:
        rev_err = _tool_dict(
            asyncio.run(
                mcp.call_tool(
                    "save_chapter_revision",
                    {
                        "project_id": pid,
                        "chapter_id": cid,
                        "revised_text": "新稿",
                        "change_summary": ["改写"],
                        "apply_to_chapter": False,
                    },
                )
            )
        )
        assert rev_err["ok"] is False
        runs = ws.list_agent_runs(pid)
        assert runs and runs[0].status == "failed"
    finally:
        ws.save_revision = orig_save_rev  # type: ignore[method-assign]


# ── AC-29 / AC-30: Single-chapter & full-book TXT/MD export + CORS + sanitization ──


def test_export_filename_sanitization_and_headers():
    assert sanitize_export_filename('雾港:回声*测试/书名?"<>|', "untitled-novel") == "雾港_回声_测试_书名_"
    assert sanitize_export_filename("...///:::", "untitled-novel") == "untitled-novel"
    assert len(sanitize_export_filename("很长" * 60, "untitled-novel")) <= 80

    cd = build_content_disposition("雾港回声", "txt", fallback_ascii="untitled-novel")
    assert 'filename="untitled-novel.txt"' in cd
    assert f"filename*=UTF-8''{urllib.parse.quote('雾港回声.txt', safe='')}" in cd


def test_book_and_chapter_export_txt_md_volumes_empty_and_cors():
    client = TestClient(app)
    # 1) Empty book -> 400 EXPORT_EMPTY_BOOK
    empty_pid = client.post("/api/projects", json={"name": "空白之书"}).json()["project"]["id"]
    r_empty = client.get(f"/api/projects/{empty_pid}/export", params={"format": "txt"})
    assert r_empty.status_code == 400
    assert r_empty.json()["code"] == "EXPORT_EMPTY_BOOK"

    # Invalid format -> 400 EXPORT_INVALID_FORMAT (v1.2 supports txt/md/docx; pdf remains unsupported)
    r_fmt = client.get(f"/api/projects/{empty_pid}/export", params={"format": "pdf"})
    assert r_fmt.status_code == 400
    assert r_fmt.json()["code"] == "EXPORT_INVALID_FORMAT"

    # 2) Multi-volume book with unassigned chapter & empty chapter
    created = client.post(
        "/api/projects",
        json={
            "name": "雾港:回声*集",
            "genre": "都市悬疑",
            "storyCore": "旧电台连通十年前的失踪案。",
        },
    ).json()
    pid = created["project"]["id"]
    ws = deps.workspace_service()

    v2 = ws.upsert_volume(pid, "vol-2", {"title": "破晓频段", "volume_order": 2})
    v1 = ws.upsert_volume(pid, "vol-1", {"title": "第一卷 静默频率", "volume_order": 1})

    ch_v1_2 = ws.create_chapter(pid, "第 2 章 纸条", chapter_order=2, content="第二章正文。", volume_id=v1["id"])
    ch_v1_1 = ws.create_chapter(pid, "第 1 章 雾夜", chapter_order=1, content="第一章第一段。\r\n第一章第二段。", volume_id=v1["id"])
    ch_v2_1 = ws.create_chapter(pid, "第 3 章 空章占位", chapter_order=3, content="", volume_id=v2["id"])
    ch_loose = ws.create_chapter(pid, "番外 未分卷章节", chapter_order=4, content="番外正文。")

    # Full-book TXT with volumes
    r_txt = client.get(
        f"/api/projects/{pid}/export",
        params={"format": "txt", "includeVolumes": "true", "skipEmpty": "false"},
        headers={"Origin": "http://localhost:3000"},
    )
    assert r_txt.status_code == 200
    assert r_txt.headers["content-type"].startswith("text/plain")
    assert "utf-8" in r_txt.headers["content-type"].lower()
    assert not r_txt.content.startswith(b"\xef\xbb\xbf")  # UTF-8 without BOM
    assert b"\r" not in r_txt.content  # normalized \n line endings
    assert r_txt.headers["x-export-chapter-count"] == "4"
    assert "filename*=UTF-8''" in r_txt.headers["content-disposition"]
    # CORS expose_headers check
    expose = r_txt.headers.get("access-control-expose-headers", "")
    assert "Content-Disposition" in expose
    assert "X-Export-Chapter-Count" in expose
    assert "X-Export-Total-Chars" in expose

    txt_body = r_txt.text
    assert "《雾港:回声*集》" in txt_body
    assert "第一卷 静默频率" in txt_body
    assert "第 2 卷 破晓频段" in txt_body
    # Ordering: ch_v1_1 < ch_v1_2 < ch_v2_1 < ch_loose
    assert txt_body.index("第 1 章 雾夜") < txt_body.index("第 2 章 纸条") < txt_body.index("第 3 章 空章占位") < txt_body.index("番外 未分卷章节")

    # Full-book Markdown with skipEmpty=true
    r_md = client.get(
        f"/api/projects/{pid}/export",
        params={"format": "md", "includeVolumes": "true", "skipEmpty": "true"},
    )
    assert r_md.status_code == 200
    assert r_md.headers["content-type"].startswith("text/markdown")
    assert r_md.headers["x-export-chapter-count"] == "3"
    md_body = r_md.text
    assert "# 雾港:回声*集" in md_body
    assert "> 旧电台连通十年前的失踪案。" in md_body
    assert "## 第一卷 静默频率" in md_body
    assert "### 第 1 章 雾夜" in md_body
    assert "第 3 章 空章占位" not in md_body

    # includeVolumes=false omits volume headings
    r_novol = client.get(
        f"/api/projects/{pid}/export",
        params={"format": "md", "includeVolumes": "false", "skipEmpty": "true"},
    )
    assert r_novol.status_code == 200
    assert "## 第一卷 静默频率" not in r_novol.text

    # Single-chapter export (.md & empty chapter .txt)
    r_ch_md = client.get(
        f"/api/projects/{pid}/chapters/{ch_v1_1.id}/export",
        params={"format": "md"},
    )
    assert r_ch_md.status_code == 200
    assert r_ch_md.text == "# 第 1 章 雾夜\n\n第一章第一段。\n第一章第二段。\n"

    r_ch_empty = client.get(
        f"/api/projects/{pid}/chapters/{ch_v2_1.id}/export",
        params={"format": "txt"},
    )
    assert r_ch_empty.status_code == 200
    assert r_ch_empty.text == "第 3 章 空章占位\n"
    assert r_ch_empty.headers["x-export-chapter-count"] == "1"
    assert r_ch_empty.headers["x-export-total-chars"] == "0"


# ── Dynamic updatedLabel & WorkspaceService concurrency ──


def test_dynamic_updated_label_and_workspace_concurrency(tmp_path: Path):
    two_days_ago = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    assert format_updated_label(two_days_ago) == "2 天前"
    ten_mins_ago = (datetime.now(timezone.utc) - timedelta(minutes=10)).isoformat()
    assert format_updated_label(ten_mins_ago) == "10 分钟前"

    ms = MaterialLibraryService(tmp_path / "materials.db")
    ws = WorkspaceService(tmp_path / "workspace.db", ms)
    try:
        pid = ws.create_project("并发测试书").project.id
        with ws._lock:
            with ws.conn:
                ws.conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (two_days_ago, pid))
        proj = ws.get_project(pid)
        assert proj.updated_label == "2 天前"

        def _worker(idx: int) -> None:
            ctx = ws.get_context(pid)
            ws.add_message(pid, ctx.conversation_id, "user", f"concurrent-{idx}")
            ws.list_messages_page(pid, ctx.conversation_id, limit=10)

        with ThreadPoolExecutor(max_workers=10) as pool:
            futs = [pool.submit(_worker, i) for i in range(50)]
            for fut in futs:
                fut.result()

        msgs, has_more, _ = ws.list_messages_page(pid, limit=50)
        assert len(msgs) == 50
        assert has_more is False
    finally:
        ws.close_all()
        ms.close_all()


def test_chapter_summary_response_serializes_token_count_camel_case():
    client = TestClient(app)
    pid = client.post("/api/projects", json={"name": "摘要契约测试"}).json()["project"]["id"]
    ch = client.post(
        f"/api/projects/{pid}/chapters",
        json={"title": "第 1 章 契约", "content": "林雾推开铁门，看到桌上的电台正在发报。"},
    ).json()
    cid = ch["id"]

    ws = deps.workspace_service()
    ws.save_chapter_summary(
        cid,
        pid,
        "主角林雾进入旧电台，发现异常摩斯电码信号并触发主线悬念。",
        ["发现发报电台"],
        ["林雾"],
        [],
        source_text_length=20,
        source="manual",
        content_hash="abc123",
    )

    r_get = client.get(f"/api/projects/{pid}/chapters/{cid}/summary")
    assert r_get.status_code == 200
    body = r_get.json()
    assert "tokenCount" in body
    assert isinstance(body["tokenCount"], int)
    assert body["tokenCount"] > 0
    assert body["source"] == "manual"
    assert body["contentHash"] == "abc123"


# ── Stage 5 QA R1 回归：DEF-01 (import-text 检索召回) & DEF-02 (404 code + verify 404) ──


def test_def01_import_text_search_recall_with_problems_and_mcp(tmp_path: Path):
    client = TestClient(app)
    pid = client.post("/api/projects", json={"name": "纯文本语料召回测试"}).json()["project"]["id"]

    # 1) 通过 /api/materials/import-text 导入纯文本语料（入库 category="文本导入"）
    r_imp = client.post(
        "/api/materials/import-text",
        json={
            "projectId": pid,
            "fileName": "去AI味动作样本.txt",
            "textContent": (
                "他指节猛地一收，茶杯在桌面磕出一声闷响。\n"
                "喉结滚了滚，话到嘴边却硬生生咽了回去。"
            ),
            "libraryName": "纯文本动作库",
        },
    )
    assert r_imp.status_code == 200
    lib_id = r_imp.json()["id"]
    assert r_imp.json()["itemCount"] == 2

    # 2) REST /api/materials/search 带 problems=["AI味重"] 必须稳定召回（不再返回 0 条）
    r_search = client.post(
        "/api/materials/search",
        json={
            "libraryIds": [lib_id],
            "problems": ["AI味重"],
            "query": "茶杯 动作",
            "limit": 8,
        },
    )
    assert r_search.status_code == 200
    hits = r_search.json()["hits"]
    assert len(hits) == 2
    assert any("茶杯" in h["text"] for h in hits)

    # 3) MCP search_materials 带 problems=["AI味重"] 同样可稳定召回
    mcp = build_mcp_server(
        deps.workspace_service,
        deps.material_service,
        deps.knowledge_store,
        deps.gate_service,
        deps.style_service,
    )
    mcp_res = _tool_dict(
        asyncio.run(
            mcp.call_tool(
                "search_materials",
                {
                    "project_id": pid,
                    "query": "茶杯 闷响",
                    "problems": ["AI味重"],
                    "limit": 8,
                },
            )
        )
    )
    assert len(mcp_res["hits"]) >= 2
    assert any("茶杯" in h["text"] for h in mcp_res["hits"])

    # 4) 当同时存在精确分类（动作描写）与文本导入素材时，精确分类仍享受 +30 优先级加分排在前面
    pkg = tmp_path / "exact_cat.json"
    pkg.write_text(
        json.dumps(
            {
                "packageInfo": {"id": "lib-exact-cat", "name": "精确分类库"},
                "materials": [
                    {
                        "id": "m-exact",
                        "type": "sentence",
                        "text": "他抬腕一扣，茶杯稳稳停在半空。",
                        "category": "动作描写",
                        "usage": "用短促动作替代抽象情绪",
                    }
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    deps.material_service().import_file_path(str(pkg), project_id=pid)
    r_mixed = client.post(
        "/api/materials/search",
        json={
            "libraryIds": [lib_id, "lib-exact-cat"],
            "problems": ["AI味重"],
            "query": "茶杯",
            "limit": 8,
        },
    )
    assert r_mixed.status_code == 200
    mixed_hits = r_mixed.json()["hits"]
    assert len(mixed_hits) == 3
    assert mixed_hits[0]["category"] == "动作描写"


def test_def02_workspace_404_structured_code_and_verify_nonexistent_chapter():
    client = TestClient(app)
    pid_a = client.post("/api/projects", json={"name": "作品A"}).json()["project"]["id"]
    pid_b = client.post("/api/projects", json={"name": "作品B"}).json()["project"]["id"]
    ch_a = client.post(f"/api/projects/{pid_a}/chapters", json={"title": "A第1章", "content": "正文"}).json()

    not_found_calls = [
        ("PATCH", "/api/projects/no-such-proj", {"name": "改名"}),
        ("POST", "/api/projects/no-such-proj/generate-outline", {"projectId": "no-such-proj", "targetCount": 3}),
        ("PUT", "/api/projects/no-such-proj/chapters/reorder", {"chapterIds": ["c1"]}),
        ("PATCH", f"/api/projects/{pid_b}/chapters/{ch_a['id']}/status", {"status": "revised"}),
        ("POST", "/api/projects/no-such-proj/context-preview", {}),
        ("POST", f"/api/projects/{pid_a}/chapters/no-such-ch/verify", {}),
        ("POST", f"/api/projects/{pid_b}/chapters/{ch_a['id']}/verify", {}),
        ("POST", "/api/projects/no-such-proj/chapters/no-such-ch/verify", {}),
        ("GET", "/api/projects/no-such-proj/foreshadowing", None),
    ]

    for method, url, payload in not_found_calls:
        resp = client.request(method, url, json=payload) if payload is not None else client.request(method, url)
        assert resp.status_code == 404, f"{method} {url} expected 404, got {resp.status_code} ({resp.text})"
        body = resp.json()
        assert body.get("code") == "RESOURCE_NOT_FOUND", f"{method} {url} missing RESOURCE_NOT_FOUND: {body}"
        assert body.get("detail")
