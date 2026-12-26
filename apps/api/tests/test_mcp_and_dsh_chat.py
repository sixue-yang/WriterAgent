from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from apps.api.writer_agent_api.knowledge import RealKnowledgeStore
from apps.api.writer_agent_api.llm import StubLLMClient
from apps.api.writer_agent_api.main import app
from apps.api.writer_agent_api.mcp.server import build_mcp_server
from apps.api.writer_agent_api.services.gate_service import GateService
from apps.api.writer_agent_api.services.material_library_service import MaterialLibraryService
from apps.api.writer_agent_api.services.summary_service import ChapterSummarizer
from apps.api.writer_agent_api.services.verify_service import ConsistencyVerifier
from apps.api.writer_agent_api.services.workspace_service import WorkspaceService


def _build_isolated_mcp(tmp_path: Path):
    ms = MaterialLibraryService(tmp_path / "materials.db")
    ws = WorkspaceService(tmp_path / "workspace.db", ms)
    llm = StubLLMClient()
    ks = RealKnowledgeStore(ws, ChapterSummarizer(ws, llm), ConsistencyVerifier(ws, llm), llm)
    gate = GateService(ws)
    server = build_mcp_server(lambda: ws, lambda: ms, lambda: ks, lambda: gate)
    return server, ws, ms


def _tool_result_dict(res) -> dict:
    structured = getattr(res, "structured_content", None)
    if isinstance(structured, dict):
        return structured
    content = getattr(res, "content", None)
    if isinstance(content, list) and content:
        text = getattr(content[0], "text", "")
        if text:
            return json.loads(text)
    if isinstance(res, tuple) and len(res) == 2 and isinstance(res[1], dict):
        return res[1]
    if isinstance(res, dict):
        return res
    if isinstance(res, list) and res:
        text = getattr(res[0], "text", "")
        if text:
            return json.loads(text)
    raise AssertionError(f"Unexpected tool result shape: {res!r}")


def test_mcp_tools_end_to_end(tmp_path: Path):
    import asyncio

    server, ws, ms = _build_isolated_mcp(tmp_path)
    proj = ws.create_project("雾港回声", genre="都市悬疑", story_core="旧电台接通十年前的失踪案。").project
    pid = proj.id

    async def run():
        # 1. Overview & meta
        ov = _tool_result_dict(await server.call_tool("get_project_overview", {"project_id": pid}))
        assert ov["project"]["name"] == "雾港回声"

        meta = _tool_result_dict(await server.call_tool("update_project_meta", {
            "project_id": pid,
            "story_core": "林栖在旧电台收到十年前搭档沈砚的求救广播。",
        }))
        assert meta["ok"] is True
        assert "沈砚" in meta["project"]["storyCore"]

        # 2. Story spec & worldbuilding
        spec = _tool_result_dict(await server.call_tool("upsert_story_spec", {
            "project_id": pid,
            "asset_type": "worldbuilding",
            "title": "雾港规则",
            "content": "每天凌晨三点零七分，雾港的短波电台会短暂接通十年前的频率，每次通话都会消耗操盘手的记忆碎片。",
        }))
        assert spec["ok"] is True

        # 3. Characters & relationship by name
        c1 = _tool_result_dict(await server.call_tool("upsert_character", {
            "project_id": pid,
            "name": "林栖",
            "story_role": "protagonist",
            "primary_function": "真相追查者",
            "external_goal": "找回失踪的搭档沈砚",
            "internal_gap": "不敢面对十年前自己挂断最后一通电话的愧疚",
        }))
        c2 = _tool_result_dict(await server.call_tool("upsert_character", {
            "project_id": pid,
            "name": "沈砚",
            "story_role": "supporting",
            "primary_function": "时间线对端线索人",
        }))
        assert c1["ok"] and c2["ok"]

        rel = _tool_result_dict(await server.call_tool("upsert_relationship", {
            "project_id": pid,
            "character_a": "林栖",
            "character_b": "沈砚",
            "relation_type": "跨时空搭档",
            "interest": "互为唯一可信的真相拼图",
            "strength": 5,
        }))
        assert rel["ok"] is True
        assert rel["relationship"]["characterIdA"] == c1["character"]["id"]
        assert rel["relationship"]["characterIdB"] == c2["character"]["id"]

        # 4. Volume, chapter outline, foreshadow
        vol = _tool_result_dict(await server.call_tool("upsert_volume", {
            "project_id": pid,
            "title": "第一卷 静默频率",
            "volume_goal": "在记忆被彻底抹除前锁定十年前的发射源",
        }))
        assert vol["ok"] is True

        co = _tool_result_dict(await server.call_tool("upsert_chapter_outline", {
            "project_id": pid,
            "chapter_title": "第 1 章 凌晨三点零七分",
            "volume_id": vol["volume"]["id"],
            "chapter_function": "开篇入局并抛出核心异常",
            "protagonist_goal": "检修老电台并确认杂音来源",
            "scene_sequence": ["雨夜电台室", "异常短波响起", "纸条笔迹对照"],
            "participants": ["林栖", "沈砚"],
        }))
        assert co["ok"] is True
        cid = co["chapterId"]

        fs = _tool_result_dict(await server.call_tool("upsert_foreshadow", {
            "project_id": pid,
            "title": "带焦痕的调频纸条",
            "layer": "mid",
            "surface_trace": "抽屉里压着的旧纸条",
            "true_pointer": "沈砚十年前留下的反向校验密码",
            "planted_chapter_id": cid,
        }))
        assert fs["ok"] is True

        # 5. Writing brief -> save draft -> sync memory
        brief = _tool_result_dict(await server.call_tool("get_writing_brief", {
            "project_id": pid,
            "chapter_id": cid,
        }))
        assert "林栖" in brief["brief"]

        draft = _tool_result_dict(await server.call_tool("save_chapter_draft", {
            "project_id": pid,
            "chapter_id": cid,
            "title": "第 1 章 凌晨三点零七分",
            "content": "雨点砸在铁皮窗檐上，林栖旋开旧电台的旋钮，电流声里突然挤进一个熟悉的名字。",
        }))
        assert draft["ok"] is True
        assert draft["chapter"]["wordCount"] > 20

        mem = _tool_result_dict(await server.call_tool("sync_chapter_memory", {
            "project_id": pid,
            "chapter_id": cid,
            "summary": "林栖在旧电台听到沈砚的声音，并发现抽屉里的纸条。",
            "key_events": ["电台响起十年前的声音"],
            "characters_present": ["林栖"],
            "foreshadow_events": [{"action": "planted", "description": "带焦痕的调频纸条"}],
            "character_state_changes": [{"name": "林栖", "currentGoal": "破解纸条上的频率"}],
        }))
        assert mem["ok"] is True
        assert mem["foreshadowEventsCount"] == 1
        assert mem["characterStatesUpdated"] == 1

        # 6. Locked chapter protection & revision
        ws.set_chapter_status(pid, cid, "locked")
        blocked = _tool_result_dict(await server.call_tool("save_chapter_draft", {
            "project_id": pid,
            "chapter_id": cid,
            "title": "第 1 章 凌晨三点零七分",
            "content": "尝试覆盖锁定章节",
        }))
        assert blocked["ok"] is False
        assert "locked" in blocked["error"]

        rev_only = _tool_result_dict(await server.call_tool("save_chapter_revision", {
            "project_id": pid,
            "chapter_id": cid,
            "revised_text": "雨点抽打铁皮窗檐，林栖指节发白地旋开旧电台，沙沙噪点里骤然切入一道十年前的呼吸声。",
            "change_summary": ["删去直接情绪词，改为动作细节"],
            "apply_to_chapter": False,
        }))
        assert rev_only["ok"] is True

        # 7. Material search, guide reading, and non-blocking health audit
        pkg = tmp_path / "pkg.json"
        pkg.write_text(json.dumps({
            "packageInfo": {"id": "lib-1", "name": "悬疑描写库"},
            "materials": [
                {"id": "m1", "type": "sentence", "text": "指节泛白地抵住门框", "category": "动作描写", "usage": "压迫感"}
            ],
        }, ensure_ascii=False), encoding="utf-8")
        ms.import_file_path(str(pkg), project_id=pid)

        mat = _tool_result_dict(await server.call_tool("search_materials", {
            "project_id": pid,
            "problems": ["动作单薄"],
            "query": "指节",
        }))
        assert mat["hits"]

        guides = _tool_result_dict(await server.call_tool("read_writing_guide", {}))
        assert "revision-deslop" in guides["availableGuides"]

        guide = _tool_result_dict(await server.call_tool("read_writing_guide", {"topic": "revision-deslop"}))
        assert guide["ok"] is True and len(guide["content"]) > 100

        guide_capped = _tool_result_dict(await server.call_tool("read_writing_guide", {"topic": "revision-deslop", "max_chars": 200}))
        assert guide_capped["ok"] is True and guide_capped["truncated"] is True and len(guide_capped["content"]) <= 240

        from apps.api.writer_agent_api.services.dsh_runner import DshRunner
        runner = DshRunner(ws, tmp_path / "rt")
        patch_out = tmp_path / "turn.yml"
        runner._write_turn_patch(patch_out, "http://127.0.0.1:8000/mcp")
        patch_text = patch_out.read_text(encoding="utf-8")
        assert "__SKILLS_DIR__" not in patch_text
        assert "apps/dsh/skills" in patch_text

        health = _tool_result_dict(await server.call_tool("audit_project_health", {"project_id": pid}))
        assert "completionPercent" in health
        assert len(health["chapterWordCounts"]) == 1

    asyncio.run(run())


def test_fastapi_mcp_http_and_dsh_chat_stub():
    with TestClient(app) as client:
        status = client.get("/api/chat/status")
        assert status.status_code == 200
        assert status.json()["engine"] == "deepseek-harness"

        headers = {"Accept": "application/json, text/event-stream"}
        init = client.post(
            "/mcp",
            headers=headers,
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {},
                    "clientInfo": {"name": "pytest", "version": "1.0"},
                },
            },
        )
        assert init.status_code == 200
        assert init.json()["result"]["serverInfo"]["name"] == "writer-agent-novel"

        tools = client.post(
            "/mcp",
            headers=headers,
            json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        )
        assert tools.status_code == 200
        names = {t["name"] for t in tools.json()["result"]["tools"]}
        assert len(names) == 29
        assert {
            "create_project",
            "get_project_overview",
            "upsert_character",
            "save_chapter_draft",
            "read_writing_guide",
            "extract_style_profile",
            "get_style_guide",
            "scan_text_deai",
        } <= names

        mcp_create = client.post(
            "/mcp",
            headers=headers,
            json={
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "create_project",
                    "arguments": {"name": "MCP直建测试书", "genre": "悬疑", "story_core": "纯 MCP 建书校验。"},
                },
            },
        )
        assert mcp_create.status_code == 200
        mcp_created_payload = mcp_create.json()["result"].get("structuredContent") or json.loads(
            mcp_create.json()["result"]["content"][0]["text"]
        )
        assert mcp_created_payload["ok"] is True
        assert mcp_created_payload["project"]["name"] == "MCP直建测试书"
        client.delete(f"/api/projects/{mcp_created_payload['project']['id']}")

        created = client.post("/api/projects", json={"name": "MCP聊天验证", "genre": "科幻"})
        assert created.status_code == 200
        pid = created.json()["project"]["id"]
        conv_id = created.json()["context"]["conversationId"]

        with client.stream(
            "POST",
            "/api/chat/messages/stream",
            json={"projectId": pid, "conversationId": conv_id, "content": "帮我看看当前项目"},
        ) as resp:
            assert resp.status_code == 200
            body = "".join(resp.iter_text())

        assert '"type": "user_message"' in body
        assert '"type": "tool_call"' in body
        assert '"type": "tool_result"' in body
        assert '"type": "delta"' in body
        assert '"type": "done"' in body
        assert "toolSteps" in body

        reset = client.post("/api/chat/reset", json={"projectId": pid, "conversationId": conv_id})
        assert reset.status_code == 200
        assert reset.json()["ok"] is True

        client.delete(f"/api/projects/{pid}")


def test_fresh_workspace_has_no_unnamed_demo_project(tmp_path: Path):
    ms = MaterialLibraryService(tmp_path / "materials.db")
    ws = WorkspaceService(tmp_path / "fresh.db", ms)
    assert ws.list_projects() == []


def test_manual_ui_edits_feed_back_into_next_prompt_and_project_meta_sync(tmp_path: Path):
    from apps.api.writer_agent_api.schemas import WorkspaceContext
    from apps.api.writer_agent_api.services.dsh_runner import (
        DshRunner,
        MUTATING_TOOLS,
        _summarize_tool_result,
    )

    ms = MaterialLibraryService(tmp_path / "materials.db")
    ws = WorkspaceService(tmp_path / "workspace.db", ms)
    created = ws.create_project("临时书名")
    pid = created.project.id
    conv_id = created.context.conversation_id or ""
    runner = DshRunner(ws, tmp_path / "rt")

    # Save baseline snapshot before manual UI edits
    runner._save_last_turn_state(pid, conv_id, runner._capture_creation_state(pid))

    # Simulate manual edits from right canvas
    ws.update_project(pid, name="静默频率", genre="都市悬疑", story_core="旧电台接通十年前的失踪案。")
    assets = ws.list_story_assets(pid)
    assert any(a.type == "story_core" and "旧电台" in a.content for a in assets)

    ws.create_story_asset(pid, "worldbuilding", "世界观规则", "每次通话都会抹去操盘手一段真实记忆。")
    ws.upsert_character(pid, "char-linqi", {"name": "林栖", "story_role": "protagonist", "primary_function": "追查者"})

    ctx = WorkspaceContext(projectId=pid, activePanel="dashboard", conversationId=conv_id)
    prompt = runner._build_prompt(pid, "接下来聊主角困境", ctx, conversation_id=conv_id)
    assert "作者刚在右侧画布手动修改" in prompt
    assert "「临时书名」→「静默频率」" in prompt
    assert "都市悬疑" in prompt
    assert "旧电台接通十年前的失踪案" in prompt
    assert "抹去操盘手一段真实记忆" in prompt
    assert "林栖" in prompt

    assert MUTATING_TOOLS["update_project_meta"] == "project_meta"
    summary, _ = _summarize_tool_result(
        {"ok": True, "project": {"id": pid, "name": "静默频率", "genre": "都市悬疑"}},
        "update_project_meta",
    )
    assert "《静默频率》" in summary


def test_llm_settings_service_masking_and_custom_dsh_patch(tmp_path: Path, monkeypatch):
    from fastapi import FastAPI
    from apps.api.writer_agent_api.routers import llm_settings as llm_router
    from apps.api.writer_agent_api.services.dsh_runner import DshRunner
    from apps.api.writer_agent_api.services import llm_settings_service as llm_mod
    from apps.api.writer_agent_api.services.llm_settings_service import LlmSettingsService

    svc = LlmSettingsService(tmp_path / "llm_settings.json")
    saved = svc.update_settings(
        preset="openai",
        protocol="openai-completions",
        base_url="https://api.example.com/v1",
        model="gpt-4o-mini",
        api_key="sk-testsecret9876",
    )
    assert saved["hasApiKey"] is True
    assert saved["hasSavedKey"] is True
    assert "testsecret" not in json.dumps(saved)
    assert saved["apiKeyMasked"] == "sk-****9876"

    # Preserves saved key when api_key omitted
    updated = svc.update_settings(model="gpt-4o")
    assert updated["model"] == "gpt-4o"
    assert svc.resolve_effective()["api_key"] == "sk-testsecret9876"

    # Dynamic custom patch uses @deepseek-ai/dsh-llm-pi-ai without embedding plaintext key
    ms = MaterialLibraryService(tmp_path / "materials.db")
    ws = WorkspaceService(tmp_path / "workspace.db", ms)
    runner = DshRunner(ws, tmp_path / "rt", llm_settings=svc)
    patch_file = tmp_path / "custom-turn.yml"
    runner._write_turn_patch(patch_file, "http://127.0.0.1:8000/mcp")
    patch_text = patch_file.read_text(encoding="utf-8")
    assert "@deepseek-ai/dsh-llm-pi-ai" in patch_text
    assert "WRITER_CUSTOM_API_KEY" in patch_text
    assert "https://api.example.com/v1" in patch_text
    assert "gpt-4o" in patch_text
    assert "testsecret" not in patch_text

    # Mock remote model fetch + router endpoints
    monkeypatch.setattr(
        llm_mod,
        "_http_get_json",
        lambda url, headers, timeout=12.0: (
            200,
            {"data": [{"id": "gpt-4o", "owned_by": "openai"}, {"id": "text-embedding-3-small", "owned_by": "openai"}]},
            "",
        ),
    )
    monkeypatch.setattr(llm_router, "llm_settings_service", lambda: svc)
    monkeypatch.setattr(llm_router, "dsh_runner", lambda: runner)

    test_app = FastAPI()
    test_app.include_router(llm_router.router)
    with TestClient(test_app) as client:
        r_get = client.get("/api/llm/settings")
        assert r_get.status_code == 200
        assert r_get.json()["model"] == "gpt-4o"
        assert "testsecret" not in r_get.text

        r_models = client.post("/api/llm/models", json={})
        assert r_models.status_code == 200
        ids = [m["id"] for m in r_models.json()["models"]]
        assert ids == ["gpt-4o", "text-embedding-3-small"]

    # Clearing saved key removes it from disk
    svc.update_settings(clear_api_key=True)
    assert svc.get_public_settings()["hasSavedKey"] is False


