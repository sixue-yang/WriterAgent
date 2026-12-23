from __future__ import annotations

import asyncio
import json
from pathlib import Path

from fastapi.testclient import TestClient

from apps.api.writer_agent_api.knowledge import RealKnowledgeStore
from apps.api.writer_agent_api.llm import StubLLMClient
from apps.api.writer_agent_api.main import app
from apps.api.writer_agent_api.mcp.server import build_mcp_server
from apps.api.writer_agent_api.services.gate_service import GateService
from apps.api.writer_agent_api.services.material_library_service import MaterialLibraryService
from apps.api.writer_agent_api.services.style_service import StyleService
from apps.api.writer_agent_api.services.summary_service import ChapterSummarizer
from apps.api.writer_agent_api.services.verify_service import ConsistencyVerifier
from apps.api.writer_agent_api.services.workspace_service import WorkspaceService

SAMPLE_PROSE = """
雨砸在铁皮檐上，啪啪作响。
陈默没有开灯。他攥着那张浸了油渍的调频纸条，指节泛白，喉结滚了一下。
“三点零七分。”身后响起一声冷笑，“你真敢拧开它？”
他没回头。反手扣住桌沿，把老电台的铜旋钮拧过半格。电流刺啦炸开，像生锈的锯片划过铁皮。
“我怕的不是接通。”陈默哑着嗓子，“我怕接通以后，对面喊的还是我自己的名字。”
门外的铁锁咔哒一响。影子从门缝底下挤进来，拉得很长，停在他脚边三寸处。
“把纸条给我。”对方往前压了一步，呼吸带着湿冷的焦味，“不然今夜这栋楼，没人能记住你。”
陈默瞥了眼墙上的老挂钟。秒针卡在十二上，颤了一下，往回跳了一格。
他笑了。笑声干涩，像砂纸擦过骨头。
“你来晚了。”他一把甩开抽屉，露出底下闪烁红光的录音磁带，“这东西，十年前我就存好了备份。”
对面那人猛地僵住。灯光噼啪闪了两下，整间审讯室陷入死寂。
""".strip()


def _tool_dict(res) -> dict:
    structured = getattr(res, "structured_content", None)
    if isinstance(structured, dict):
        return structured
    content = getattr(res, "content", None)
    if isinstance(content, list) and content:
        text = getattr(content[0], "text", "")
        if text:
            return json.loads(text)
    raise AssertionError(f"Unexpected tool result: {res!r}")


def test_style_extract_retrieve_and_inject(tmp_path: Path):
    svc = StyleService(tmp_path / "styles.db", llm=StubLLMClient())
    profile = svc.extract_profile(
        name="冷峻悬疑风",
        source_work="雾港样章",
        sample_text=SAMPLE_PROSE,
        project_id="proj-1",
        bind_to_project=True,
        use_llm=False,
    )
    assert profile["id"].startswith("style-")
    assert profile["exemplarCount"] >= 2
    fp = profile["fingerprint"]
    assert fp["totalChars"] >= 250
    assert fp["avgSentenceLen"] > 0
    assert fp["dialogueRatio"] > 0.15
    assert profile["voiceConstitution"]["rhythmRules"]

    # FTS5 trigram Chinese retrieval + punctuation resilience
    hits = svc.retrieve_exemplars(profile["id"], query="审讯室 录音磁带！？\"'", limit=2)
    assert len(hits) >= 1
    assert any("录音" in h["text"] or "审讯室" in h["text"] for h in hits)

    # Very short query fallback must not crash
    short_hits = svc.retrieve_exemplars(profile["id"], query="刀", limit=2)
    assert len(short_hits) >= 1

    # Injection block for bound project
    block = svc.build_style_injection_block("proj-1", scene_query="雨夜对峙试探", limit=2)
    assert block is not None
    assert "冷峻悬疑风" in block["text"]
    assert "同场景节奏范例" in block["text"]
    assert "严禁照抄" in block["text"]


def test_scan_deai_drift_and_plagiarism(tmp_path: Path):
    svc = StyleService(tmp_path / "styles.db", llm=StubLLMClient())
    profile = svc.extract_profile(
        name="快节奏样本",
        sample_text=SAMPLE_PROSE,
        project_id="proj-2",
        bind_to_project=True,
        use_llm=False,
    )

    slop_draft = (
        "在昏暗的灯光下，空气仿佛凝固了一般，他不禁深吸一口气，感到无比愤怒与难以言喻的压迫感。"
        "他嘴角勾起一抹冷笑，眼底闪过一丝不易察觉的光芒，缓缓开口说着一些冗长无比却没有任何具体动作锚点也没有任何环境细节支撑的解释性独白。\n\n"
        "电流刺啦炸开，像生锈的锯片划过铁皮。\n\n"
        "这一刻，他终于明白命运的齿轮已经悄然转动，一切才刚刚开始，而他再也回不去了。"
    )

    report = svc.scan_text(slop_draft, project_id="proj-2")
    assert report["boundProfileId"] == profile["id"]
    assert report["deAiScore"] < 70
    assert report["plagiarismRisk"] in ("low", "high")
    assert any("电流刺啦炸开" in m["snippet"] for m in report["plagiarismMatches"])
    assert len(report["aiHits"]) >= 4
    assert len(report["hotspotParagraphs"]) >= 2
    assert any("重叠" in r for hp in report["hotspotParagraphs"] for r in hp["reasons"])
    assert any("升华" in r or "AI套话" in r for hp in report["hotspotParagraphs"] for r in hp["reasons"])

    # Overlapping clichés must not double-count the same span
    single = svc.scan_text("空气仿佛凝固了。", project_id="proj-2")
    patterns = [h["pattern"] for h in single["aiHits"]]
    assert patterns == ["空气仿佛凝固"]


def test_mcp_style_auto_injection_and_scan(tmp_path: Path):
    ms = MaterialLibraryService(tmp_path / "materials.db")
    ws = WorkspaceService(tmp_path / "workspace.db", ms)
    llm = StubLLMClient()
    ks = RealKnowledgeStore(ws, ChapterSummarizer(ws, llm), ConsistencyVerifier(ws, llm), llm)
    gate = GateService(ws)
    ss = StyleService(tmp_path / "styles.db", llm=llm)
    server = build_mcp_server(lambda: ws, lambda: ms, lambda: ks, lambda: gate, lambda: ss)

    proj = ws.create_project("风格测试书", genre="悬疑", story_core="老电台连接十年前。").project
    pid = proj.id

    async def run():
        extracted = _tool_dict(await server.call_tool("extract_style_profile", {
            "project_id": pid,
            "name": "硬冷短句",
            "sample_text": SAMPLE_PROSE,
            "source_work": "雾港",
            "bind_to_project": True,
        }))
        assert extracted["ok"] is True

        brief = _tool_dict(await server.call_tool("get_writing_brief", {
            "project_id": pid,
            "goal": "审讯室录音磁带对峙",
        }))
        assert "【本书风格锚点：硬冷短句】" in brief["brief"]
        assert "同场景节奏范例" in brief["brief"]

        scan = _tool_dict(await server.call_tool("scan_text_deai", {
            "project_id": pid,
            "text": "空气仿佛凝固了，他不由得深吸一口气，心中涌起一股难以言喻的情绪。这一刻，他终于明白一切才刚刚开始。",
        }))
        assert scan["ok"] is True
        assert scan["deAiScore"] < 80
        assert len(scan["hotspotParagraphs"]) >= 1

    asyncio.run(run())


def test_styles_http_router_lifecycle(tmp_path: Path, monkeypatch):
    from fastapi import FastAPI
    from apps.api.writer_agent_api.routers import styles as styles_router

    isolated_svc = StyleService(tmp_path / "styles_http.db", llm=StubLLMClient())
    monkeypatch.setattr(styles_router, "style_service", lambda: isolated_svc)

    test_app = FastAPI()
    test_app.include_router(styles_router.router)

    with TestClient(test_app) as client:
        r_extract = client.post(
            "/api/styles/extract",
            json={
                "projectId": "demo-project",
                "name": "HTTP冒烟风格",
                "sourceWork": "测试样章",
                "sampleText": SAMPLE_PROSE,
                "bindToProject": True,
                "useLlm": False,
            },
        )
        assert r_extract.status_code == 200
        pid = r_extract.json()["id"]
        try:
            r_list = client.get("/api/styles/profiles")
            assert r_list.status_code == 200
            assert any(p["id"] == pid for p in r_list.json())

            r_bind = client.get("/api/styles/projects/demo-project/binding")
            assert r_bind.status_code == 200
            assert r_bind.json()["binding"]["profileId"] == pid

            r_scan = client.post(
                "/api/styles/scan",
                json={
                    "projectId": "demo-project",
                    "text": "他不由得深吸一口气，空气仿佛凝固了，这一刻，他终于明白一切才刚刚开始。",
                },
            )
            assert r_scan.status_code == 200
            assert r_scan.json()["deAiScore"] < 85
            assert r_scan.json()["hotspotParagraphs"]
        finally:
            client.delete("/api/styles/projects/demo-project/bind")
            client.delete(f"/api/styles/profiles/{pid}")
