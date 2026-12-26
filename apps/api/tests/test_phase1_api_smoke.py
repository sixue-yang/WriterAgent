from __future__ import annotations

import os
from pathlib import Path

from fastapi.testclient import TestClient

from apps.api.writer_agent_api.main import app


def test_phase1_api_smoke(monkeypatch):
    monkeypatch.setenv("WRITER_AGENT_LLM_MODE", "stub")
    client = TestClient(app)
    assert client.get("/api/health").json()["status"] == "ok"

    source = "林栖站在旧电台前，感觉事情变得非常复杂。她很震惊，也很害怕，因为那张纸条上的笔迹和沈砚的一模一样。"
    diagnosis = client.post(
        "/api/diagnose",
        json={
            "projectId": "demo-project",
            "chapterId": "chapter-007",
            "sourceText": source,
            "paragraphIds": ["p1"],
            "userGoal": "降低AI味，增强冲击",
        },
    )
    assert diagnosis.status_code == 200
    diagnosis_json = diagnosis.json()
    assert diagnosis_json["paragraphs"]

    smoke_file_env = os.environ.get("WRITER_AGENT_SMOKE_MATERIAL_FILE", "").strip()
    material_file = Path(smoke_file_env) if smoke_file_env else None
    if not material_file or not material_file.exists():
        return

    imported = client.post(
        "/api/materials/import-file-path",
        json={"filePath": str(material_file), "projectId": "demo-project"},
    )
    assert imported.status_code == 200
    library_id = imported.json()["id"]

    paragraph = diagnosis_json["paragraphs"][0]
    search = client.post(
        "/api/materials/search",
        json={
            "libraryIds": [library_id],
            "problems": paragraph["problems"],
            "needCategories": paragraph["needCategories"],
            "needTypes": paragraph["needTypes"],
            "query": paragraph["materialQuery"],
            "limit": 6,
        },
    )
    assert search.status_code == 200
    assert search.json()["hits"]

    revised = client.post(
        "/api/revise",
        json={
            "projectId": "demo-project",
            "chapterId": "chapter-007",
            "sourceText": source,
            "diagnosis": diagnosis_json,
            "fusionHints": search.json(),
        },
    )
    assert revised.status_code == 200
    assert revised.json()["revisedText"]



def test_material_upload_imports_json_package(tmp_path):
    client = TestClient(app)
    package = tmp_path / "materials.json"
    package.write_text(
        """
        {
          "packageInfo": {"id": "test-upload-library", "name": "upload smoke materials", "description": "upload smoke"},
          "materials": [
            {"id": "w1", "type": "word", "text": "pressure", "category": "environment", "usage": "increase scene pressure"},
            {"id": "s1", "type": "sentence", "text": "the fog lowered the light", "category": "environment", "usage": "use scene to carry emotion"}
          ]
        }
        """,
        encoding="utf-8",
    )

    with package.open("rb") as handle:
        response = client.post(
            "/api/materials/import-upload",
            data={"projectId": "demo-project"},
            files={"file": ("materials.json", handle, "application/json")},
        )

    assert response.status_code == 200
    data = response.json()
    assert data["id"] == "test-upload-library"
    assert data["itemCount"] == 2



def test_workspace_and_fusion_workflow_are_database_driven(monkeypatch):
    monkeypatch.setenv("WRITER_AGENT_LLM_MODE", "stub")
    client = TestClient(app)

    created = client.post(
        "/api/projects",
        json={"name": "workflow-smoke", "genre": "都市悬疑", "storyCore": "主角在旧城区追查一段失踪录音。"},
    )
    assert created.status_code == 200
    workspace_json = created.json()
    project_id = workspace_json["project"]["id"]
    assert workspace_json["project"]["id"] == project_id
    assert workspace_json["activeChapter"] is None

    chapter = client.post(
        f"/api/projects/{project_id}/chapters",
        json={"title": "第 1 章 旧录音", "content": "林栖在旧城区的录音店里翻出一盘来历不明的磁带。"},
    )
    assert chapter.status_code == 200
    chapter_id = chapter.json()["id"]

    context_update = client.patch(
        "/api/workspace/context",
        params={"project_id": project_id},
        json={"activePanel": "editor", "chapterId": chapter_id, "selectedText": "测试片段", "selectedParagraphIds": ["p-test"]},
    )
    assert context_update.status_code == 200
    assert context_update.json()["selectedText"] == "测试片段"

    with client.stream(
        "POST", "/api/chat/messages/stream",
        json={"projectId": project_id, "chapterId": chapter_id, "content": "请帮我梳理故事核。", "context": context_update.json()},
    ) as chat_resp:
        chat_body = "".join(chat_resp.iter_text())
    assert chat_resp.status_code == 200
    # 架构重构（2026-07-07）：聊天走流式新协议（IntakeGraph/PhaseGraph），返回 SSE done
    assert '"type": "done"' in chat_body or '"type":"done"' in chat_body

    fusion = client.post(
        "/api/workflows/fusion-revision",
        json={
            "projectId": project_id,
            "chapterId": chapter_id,
            "sourceText": "她站在柜台前，觉得事情一下子复杂起来。",
            "paragraphIds": ["p1"],
            "userGoal": "降低 AI 味并增强画面感",
            "context": context_update.json(),
        },
    )
    assert fusion.status_code == 200
    fusion_json = fusion.json()
    assert fusion_json["run"]["status"] == "succeeded"
    assert fusion_json["revisionRecord"]["revisedText"]
    assert fusion_json["workspace"]["agentRuns"]
    assert fusion_json["workspace"]["revisions"]


def test_project_chapter_asset_crud_and_chat_limits_are_database_driven():
    client = TestClient(app)

    created = client.post(
        "/api/projects",
        json={"name": "crud-smoke", "genre": "都市", "storyCore": "主角在深夜直播间遇见改变命运的听众。"},
    )
    assert created.status_code == 200
    workspace = created.json()
    project_id = workspace["project"]["id"]
    assert workspace["project"]["name"] == "crud-smoke"
    assert workspace["context"]["projectId"] == project_id
    assert workspace["context"]["chapterId"] is None
    assert any(asset["type"] == "story_core" for asset in workspace["storyAssets"])

    listed = client.get("/api/projects")
    assert listed.status_code == 200
    assert any(project["id"] == project_id for project in listed.json())

    updated_project = client.patch(
        f"/api/projects/{project_id}",
        json={"state": "连载准备中", "storyCore": "主角在深夜直播间通过一道甜品重新接上失落的人生。"},
    )
    assert updated_project.status_code == 200
    assert updated_project.json()["state"] == "连载准备中"

    chapter = client.post(
        f"/api/projects/{project_id}/chapters",
        json={"title": "第 1 章 直播前夜", "content": "她在凌晨一点调试好了最后一盏补光灯。"},
    )
    assert chapter.status_code == 200
    chapter_json = chapter.json()
    assert chapter_json["projectId"] == project_id
    assert chapter_json["chapterOrder"] == 1

    saved_chapter = client.patch(
        f"/api/projects/{project_id}/chapters/{chapter_json['id']}",
        json={"content": "她在凌晨一点调试好了最后一盏补光灯，准备开始今晚的深夜甜品直播。", "status": "reviewing"},
    )
    assert saved_chapter.status_code == 200
    assert saved_chapter.json()["status"] == "reviewing"
    assert saved_chapter.json()["wordCount"] > chapter_json["wordCount"]

    asset = client.post(
        f"/api/projects/{project_id}/story-assets",
        json={"type": "character", "title": "苏晚", "content": "擅长做甜品，外柔内韧，遇到压力会先把厨房收拾干净。"},
    )
    assert asset.status_code == 200
    asset_json = asset.json()
    assert asset_json["projectId"] == project_id

    updated_asset = client.patch(
        f"/api/projects/{project_id}/story-assets/{asset_json['id']}",
        json={"content": "擅长做甜品，外柔内韧，压力越大越会把厨房收拾得一尘不染。"},
    )
    assert updated_asset.status_code == 200
    assert "一尘不染" in updated_asset.json()["content"]

    reloaded = client.get("/api/workspace", params={"project_id": project_id})
    assert reloaded.status_code == 200
    reloaded_json = reloaded.json()
    assert reloaded_json["project"]["id"] == project_id
    assert {chapter["projectId"] for chapter in reloaded_json["chapters"]} == {project_id}
    assert {asset["projectId"] for asset in reloaded_json["storyAssets"]} == {project_id}
    assert any(chapter["id"] == chapter_json["id"] for chapter in reloaded_json["chapters"])
    assert any(asset["id"] == asset_json["id"] for asset in reloaded_json["storyAssets"])

    long_content = "测试消息" * 5000
    with client.stream(
        "POST", "/api/chat/messages/stream",
        json={
            "projectId": project_id,
            "chapterId": chapter_json["id"],
            "content": long_content,
            "context": reloaded_json["context"],
        },
    ) as chat_resp:
        chat_body = "".join(chat_resp.iter_text())
    assert chat_resp.status_code == 200
    # 架构重构（2026-07-07）：聊天走流式新协议；超长输入不崩，返回 SSE done
    assert '"type": "done"' in chat_body or '"type":"done"' in chat_body

