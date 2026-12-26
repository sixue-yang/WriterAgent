"""WriterAgent v1.3 WT-2 full API, DI, DSH & MCP wiring regression tests."""

from __future__ import annotations

import asyncio
import io
import json
from pathlib import Path

import docx
import pytest
from fastapi.testclient import TestClient

from apps.api.writer_agent_api import deps
from apps.api.writer_agent_api.llm import BaseLLMClient, LLMResponse
from apps.api.writer_agent_api.main import app, mcp_server
from apps.api.writer_agent_api.schemas import WorkspaceContext

SAMPLE_PROSE = (
    "雾港的雨砸在铁皮檐上，老电台的指示灯隔三秒闪一下红光。"
    "林栖把湿透的袖口拧紧，指节抵住冰冷的铜旋钮，盯着桌上那张署名明天的纸条。\n\n"
    "“别碰频率开关。”门外传来沈砚低哑的声音，雨鞋在水泥地上停了半拍，“三点零七分之前，楼里不许亮灯。”\n\n"
    "走廊尽头的铁门咔哒锁死，海风灌进窄梯，带着一股生锈的铁腥味。"
    "林栖没有回头，反手按下录音机倒带键，磁带沙沙转过两圈，吐出十年前那道早已被抹除的求救呼号。\n\n"
    "灯塔外的海雾像一堵潮湿的灰墙压向崖边，汽笛闷沉地响了一声，窗玻璃随之震颤。"
    "她摸出大衣内袋里的半截断钥，钥齿缺了最末一格，与地下室暗锁严丝合缝。"
)


class _FakeLLM(BaseLLMClient):
    is_real = True
    is_stub = False

    def __init__(self, replies: list[str] | str) -> None:
        self._replies = [replies] if isinstance(replies, str) else list(replies)
        self.calls: list[list[dict]] = []

    def chat(self, messages, *, temperature: float = 0.7, max_tokens: int | None = None) -> LLMResponse:
        self.calls.append(list(messages))
        idx = min(len(self.calls) - 1, len(self._replies) - 1)
        return LLMResponse(text=self._replies[idx])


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


def _make_docx_bytes(paragraphs: list[str]) -> bytes:
    document = docx.Document()
    for para in paragraphs:
        document.add_paragraph(para)
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


def test_deps_wiring_cache_reset_and_feature_flags_api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    client = TestClient(app)

    # Verify DI wiring across all v1.3 singletons
    ff = deps.feature_flags_service()
    pg = deps.plagiarism_guard()
    ss = deps.style_service()
    wf = deps.workflow_service()
    ds = deps.diff_service()
    msync = deps.memory_sync_service()
    assert ss._plagiarism_guard is pg
    assert ss._feature_flags is ff
    assert wf._styles is ss
    assert wf._plagiarism_guard is pg
    assert ds._feature_flags is ff
    assert ds._plagiarism_guard is pg
    assert msync._feature_flags is ff
    assert deps.source_extract_service()._feature_flags is ff
    assert deps.editor_review_service()._feature_flags is ff

    # GET & PUT /api/settings/feature-flags + 422 range validation
    r_get = client.get("/api/settings/feature-flags")
    assert r_get.status_code == 200
    assert r_get.json()["plagiarismMaxConsecutiveChars"] == 12
    assert r_get.json()["wordCountDropThresholdPct"] == 40

    r_bad = client.put("/api/settings/feature-flags", json={"wordCountDropThresholdPct": 85})
    assert r_bad.status_code == 422
    assert r_bad.json()["code"] == "VALIDATION_ERROR"

    r_bad2 = client.put("/api/settings/feature-flags", json={"plagiarismMaxConsecutiveChars": 5})
    assert r_bad2.status_code == 422
    assert r_bad2.json()["code"] == "VALIDATION_ERROR"

    r_put = client.put(
        "/api/settings/feature-flags",
        json={"autoMemorySync": False, "wordCountDropThresholdPct": 25, "plagiarismMaxConsecutiveChars": 9},
    )
    assert r_put.status_code == 200
    assert r_put.json()["autoMemorySync"] is False
    assert r_put.json()["plagiarismMaxConsecutiveChars"] == 9
    assert ff.get_flags().plagiarism_max_consecutive_chars == 9

    # Verify runtime_dir.cache_clear() cascades to all v1.3 tracked singletons
    old_ff = deps.feature_flags_service()
    monkeypatch.setenv("WRITER_AGENT_RUNTIME", str(tmp_path / "rt2"))
    deps.runtime_dir.cache_clear()
    new_ff = deps.feature_flags_service()
    assert new_ff is not old_ff
    assert new_ff.get_flags().plagiarism_max_consecutive_chars == 12


def test_materials_dual_extract_preview_commit_and_star(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("WRITER_AGENT_LLM_MODE", raising=False)
    client = TestClient(app)
    pid = client.post("/api/projects", json={"name": "双提炼测试书"}).json()["project"]["id"]

    # 1) Invalid extension -> 400 UPLOAD_INVALID_TYPE
    r_ext = client.post(
        "/api/materials/extract-from-source/preview",
        files={"file": ("malware.exe", b"abc" * 100, "application/octet-stream")},
    )
    assert r_ext.status_code == 400
    assert r_ext.json()["code"] == "UPLOAD_INVALID_TYPE"

    # 2) Oversized upload -> 413 UPLOAD_TOO_LARGE
    monkeypatch.setenv("WRITER_UPLOAD_MAX_BYTES", "128")
    r_big = client.post(
        "/api/materials/extract-from-source/preview",
        files={"file": ("big.txt", ("雾港雨夜" * 60).encode("utf-8"), "text/plain")},
    )
    assert r_big.status_code == 413
    assert r_big.json()["code"] == "UPLOAD_TOO_LARGE"
    monkeypatch.delenv("WRITER_UPLOAD_MAX_BYTES", raising=False)

    # 3) Short pasted text < 150 chars -> 400 SOURCE_TEXT_TOO_SHORT
    r_short = client.post(
        "/api/materials/extract-from-source/preview",
        data={"textContent": "太短了不足一百五十字。", "mode": "rule"},
    )
    assert r_short.status_code == 400
    assert r_short.json()["code"] == "SOURCE_TEXT_TOO_SHORT"

    # 4) mode=llm when llmDeepExtraction=False -> 403 FEATURE_DISABLED
    client.put("/api/settings/feature-flags", json={"llmDeepExtraction": False})
    r_dis = client.post(
        "/api/materials/extract-from-source/preview",
        data={"textContent": SAMPLE_PROSE, "mode": "llm"},
    )
    assert r_dis.status_code == 403
    assert r_dis.json()["code"] == "FEATURE_DISABLED"

    # 5) mode=llm enabled without API key -> 400 LLM_NOT_CONFIGURED
    client.put("/api/settings/feature-flags", json={"llmDeepExtraction": True})
    r_nokey = client.post(
        "/api/materials/extract-from-source/preview",
        data={"textContent": SAMPLE_PROSE, "mode": "llm"},
    )
    assert r_nokey.status_code == 400
    assert r_nokey.json()["code"] == "LLM_NOT_CONFIGURED"

    # 6) Valid .docx upload preview (rule mode) & temp upload dir stays clean
    docx_bytes = _make_docx_bytes(SAMPLE_PROSE.split("\n\n"))
    r_prev = client.post(
        "/api/materials/extract-from-source/preview",
        files={"file": ("雾港样章.docx", docx_bytes, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
        data={"mode": "rule", "extractStyle": "true", "extractMaterials": "true", "projectId": pid},
    )
    assert r_prev.status_code == 200
    prev_data = r_prev.json()
    assert prev_data["previewId"].startswith("sext-")
    assert prev_data["stylePreview"] is not None
    assert len(prev_data["materialItems"]) >= 1
    upload_dir = deps.runtime_dir() / "uploads"
    assert not upload_dir.exists() or list(upload_dir.iterdir()) == []

    # 7) Commit guards: expired preview -> 404, invalid category -> 400, >80 items -> 422, missing project -> 404
    r_exp = client.post(
        "/api/materials/extract-from-source/commit",
        json={"previewId": "sext-missing", "extractStyle": False, "extractMaterials": False, "items": []},
    )
    assert r_exp.status_code == 404
    assert r_exp.json()["code"] == "EXTRACT_PREVIEW_EXPIRED"

    r_bad_proj = client.post(
        "/api/materials/extract-from-source/commit",
        json={"previewId": prev_data["previewId"], "projectId": "proj-nonexistent", "items": []},
    )
    assert r_bad_proj.status_code == 404
    assert r_bad_proj.json()["code"] == "RESOURCE_NOT_FOUND"

    r_bad_cat = client.post(
        "/api/materials/extract-from-source/commit",
        json={
            "previewId": prev_data["previewId"],
            "projectId": pid,
            "extractStyle": False,
            "extractMaterials": True,
            "items": [{"tempId": "ext-1", "selected": True, "category": "胡编分类", "text": "测试文本片段"}],
        },
    )
    assert r_bad_cat.status_code == 400
    assert r_bad_cat.json()["code"] == "MATERIAL_INVALID_CATEGORY"

    r_too_many = client.post(
        "/api/materials/extract-from-source/commit",
        json={
            "previewId": prev_data["previewId"],
            "projectId": pid,
            "extractStyle": False,
            "extractMaterials": True,
            "items": [
                {"tempId": f"ext-{i}", "selected": True, "category": "环境渲染", "text": f"测试片段{i}"}
                for i in range(81)
            ],
        },
    )
    assert r_too_many.status_code == 422
    assert r_too_many.json()["code"] == "VALIDATION_ERROR"

    # 8) Happy path commit + auto-bind style & active material library + star toggle
    r_commit = client.post(
        "/api/materials/extract-from-source/commit",
        json={
            "previewId": prev_data["previewId"],
            "projectId": pid,
            "autoBindToProject": True,
            "extractStyle": True,
            "styleName": "雾港冷峻风格",
            "extractMaterials": True,
            "libraryName": "雾港文笔库",
            "items": [
                {
                    "tempId": it["tempId"],
                    "selected": True,
                    "category": it["category"],
                    "text": it["text"],
                    "usage": it["usage"],
                    "painPoints": it["painPoints"],
                }
                for it in prev_data["materialItems"]
                if not it["isNoise"]
            ],
        },
    )
    assert r_commit.status_code == 200
    c_data = r_commit.json()
    assert c_data["ok"] is True
    assert c_data["boundToProject"] is True
    assert c_data["styleProfile"]["name"] == "雾港冷峻风格"
    lib_id = c_data["materialLibrary"]["id"]
    assert lib_id in deps.workspace_service().get_context(pid).active_material_library_ids

    samples = client.get(f"/api/materials/libraries/{lib_id}/samples").json()
    assert len(samples) >= 1
    first_item_id = samples[0]["id"]
    r_star = client.patch(f"/api/materials/items/{first_item_id}/star", json={"starred": True})
    assert r_star.status_code == 200
    assert r_star.json() == {"id": first_item_id, "isStarred": True}

    samples_after = client.get(f"/api/materials/libraries/{lib_id}/samples").json()
    assert samples_after[0]["id"] == first_item_id and samples_after[0]["isStarred"] is True

    r_star_404 = client.patch("/api/materials/items/not-exist/star", json={"starred": True})
    assert r_star_404.status_code == 404
    assert r_star_404.json()["code"] == "RESOURCE_NOT_FOUND"


def test_revisions_plagiarism_diff_rewrite_g06_and_styles_scan(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("WRITER_AGENT_LLM_MODE", raising=False)
    client = TestClient(app)

    pid = client.post("/api/projects", json={"name": "防洗稿测试书"}).json()["project"]["id"]
    other_pid = client.post("/api/projects", json={"name": "隔离书B"}).json()["project"]["id"]
    ws = deps.workspace_service()
    copied_sentence = "海雾贴着锈蚀的铁栏杆缓缓向下淌落，像一截发潮的旧缆绳拖过甲板。"
    ch = ws.create_chapter(
        pid,
        "第 1 章 铁栏杆",
        chapter_order=1,
        content="原始第一段，用来占位保持上下文完整。\n\n他站在原地，空气仿佛凝固了，眼神微冷。",
        record_stats=False,
    )

    # Create a pending revision with high-risk plagiarism reference stored in anchor_meta
    run = ws.create_run(pid, ch.id, "fusion_revision", "测试防洗稿", None, {})
    rev = ws.save_revision(
        run.id,
        pid,
        ch.id,
        ch.content,
        f"原始第一段，用来占位保持上下文完整。\n\n他低头看着地面，{copied_sentence}",
        ["测试改写"],
        [],
        ["学技法不抄原句：检测到高危重合"],
        {},
        {},
        status="pending",
        scope="chapter",
        anchor_meta={"plagiarismReferences": [{"sourceType": "material", "sourceName": "参考集", "text": copied_sentence}]},
        polish_intensity="medium",
        provenance={
            "polishIntensity": "medium",
            "beforeDeAiScore": 65,
            "afterDeAiScore": 85,
            "scoreDelta": 20,
            "plagiarismGuard": {
                "level": "high",
                "maxConsecutiveChars": 20,
                "overlapRatio": 0.4,
                "autoRewritten": False,
                "thresholdChars": 12,
                "matches": [{"sourceType": "material", "sourceName": "参考集", "matchedText": copied_sentence, "charLen": 20}],
            },
        },
    )

    # 1) GET /diff annotates high-risk hunk with defaultAccepted=False & provenance
    r_diff = client.get(f"/api/projects/{pid}/revisions/{rev.id}/diff")
    assert r_diff.status_code == 200
    diff_data = r_diff.json()
    assert diff_data["provenance"]["plagiarismGuard"]["level"] == "high"
    high_hunks = [h for h in diff_data["hunks"] if h["plagiarismLevel"] == "high"]
    assert len(high_hunks) == 1
    assert high_hunks[0]["defaultAccepted"] is False
    assert len(high_hunks[0]["plagiarismMatches"]) >= 1

    # 2) Cross-project IDOR -> 404 RESOURCE_NOT_FOUND
    r_idor = client.post(f"/api/projects/{other_pid}/revisions/{rev.id}/rewrite-plagiarism", json={})
    assert r_idor.status_code == 404
    assert r_idor.json()["code"] == "RESOURCE_NOT_FOUND"

    # 3) No LLM key configured -> 400 LLM_NOT_CONFIGURED
    r_nokey = client.post(f"/api/projects/{pid}/revisions/{rev.id}/rewrite-plagiarism", json={})
    assert r_nokey.status_code == 400
    assert r_nokey.json()["code"] == "LLM_NOT_CONFIGURED"

    # 4) Locked chapter -> 409 CHAPTER_LOCKED
    ws.set_chapter_status(pid, ch.id, "locked")
    r_locked = client.post(f"/api/projects/{pid}/revisions/{rev.id}/rewrite-plagiarism", json={})
    assert r_locked.status_code == 409
    assert r_locked.json()["code"] == "CHAPTER_LOCKED"
    ws.set_chapter_status(pid, ch.id, "draft")

    # 5) Inject fake LLM & run one-click rewrite-plagiarism -> clean revised text
    fake_llm = _FakeLLM("湿冷的海风卷着煤烟味掠过廊道，他攥紧手里的铜钥匙，指尖微微泛白。")
    monkeypatch.setattr(deps.workflow_service(), "_llm", fake_llm)
    monkeypatch.setattr(deps.revision_service(), "_llm", fake_llm)

    r_rw = client.post(
        f"/api/projects/{pid}/revisions/{rev.id}/rewrite-plagiarism",
        json={"hunkIds": [high_hunks[0]["id"]]},
    )
    assert r_rw.status_code == 200
    rw_data = r_rw.json()
    assert rw_data["revision"]["provenance"]["plagiarismGuard"]["level"] == "safe"
    assert rw_data["revision"]["provenance"]["plagiarismGuard"]["autoRewritten"] is True
    assert all(h["plagiarismLevel"] == "safe" for h in rw_data["diff"]["hunks"])

    # 6) Apply revision -> G-06: rewrite-plagiarism on applied or rolled_back -> 409 REVISION_INVALID_STATE
    r_apply = client.post(f"/api/projects/{pid}/revisions/{rev.id}/apply", json={"force": True})
    assert r_apply.status_code == 200
    r_g06_applied = client.post(f"/api/projects/{pid}/revisions/{rev.id}/rewrite-plagiarism", json={})
    assert r_g06_applied.status_code == 409
    assert r_g06_applied.json()["code"] == "REVISION_INVALID_STATE"

    r_rb = client.post(f"/api/projects/{pid}/revisions/{rev.id}/rollback", json={"force": True})
    assert r_rb.status_code == 200
    r_g06_rb = client.post(f"/api/projects/{pid}/revisions/{rev.id}/rewrite-plagiarism", json={})
    assert r_g06_rb.status_code == 409
    assert r_g06_rb.json()["code"] == "REVISION_INVALID_STATE"

    # 7) POST /api/styles/scan uses unified PlagiarismGuard + dynamic threshold + proper-noun whitelist
    ws.upsert_character(pid, "char-noun", {"name": "雾港老灯塔信号站", "storyRole": "supporting"})
    deps.style_service().extract_profile(
        name="冷峻测试风",
        sample_text=SAMPLE_PROSE,
        project_id=pid,
        bind_to_project=True,
        use_llm=False,
    )
    r_scan = client.post(
        "/api/styles/scan",
        json={"projectId": pid, "text": "她沿着湿滑的石阶走进雾港老灯塔信号站，雨点打在铁皮檐上发出沉闷声响。"},
    )
    assert r_scan.status_code == 200
    scan_data = r_scan.json()
    assert scan_data["scoringVersion"] == "v1.3-per1k"
    assert "plagiarismGuard" in scan_data
    assert scan_data["plagiarismGuard"]["thresholdChars"] == 12


def test_writing_params_and_editor_review_g04_and_polish_annotation(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("WRITER_AGENT_LLM_MODE", raising=False)
    client = TestClient(app)
    pid = client.post("/api/projects", json={"name": "参数与审稿测试书"}).json()["project"]["id"]
    other_pid = client.post("/api/projects", json={"name": "他书隔离"}).json()["project"]["id"]
    ws = deps.workspace_service()

    ch_short = ws.create_chapter(pid, "第 1 章 极短", chapter_order=1, content="不足一百字。", record_stats=False)
    ch_mid = ws.create_chapter(pid, "第 2 章 快览", chapter_order=2, content="海雾漫过灯塔铁门，林栖按住旋钮听见门外脚步声。" * 8, record_stats=False)
    ch_full = ws.create_chapter(
        pid,
        "第 3 章 完整审稿",
        chapter_order=3,
        content=(
            "雾港的雨砸在铁皮檐上，老电台的指示灯隔三秒闪一下红光，林栖拧紧袖口盯着旧纸条。\n\n"
            "沈砚推开半掩的木门，湿冷的风灌进来吹得煤油灯火苗猛地一矮，他把半截断钥按在桌面。\n\n"
            "“三点零七分之前，楼里谁也不许应答那个频率。”沈砚声音发哑，袖口还沾着港口的盐霜。\n\n"
            + ("林栖没有立刻接话，只反手拧开磁带倒带键，十年前被港务局抹除的求救信号在窄小房间里缓缓响起。\n\n" * 4)
        ),
        record_stats=False,
    )

    # 1) M3-2 Book & chapter writing params + G-04 aliases + clear override + error codes
    r_bad_enum = client.put(f"/api/projects/{pid}/writing-params", json={"povMode": "god_mode"})
    assert r_bad_enum.status_code == 400
    assert r_bad_enum.json()["code"] == "WRITING_PARAMS_INVALID"

    r_bad_range = client.put(f"/api/projects/{pid}/writing-params", json={"targetWordsPerChapter": 99999})
    assert r_bad_range.status_code == 422
    assert r_bad_range.json()["code"] == "VALIDATION_ERROR"

    r_book = client.put(
        f"/api/projects/{pid}/writing-params",
        json={
            "targetWordsPerChapter": 4000,
            "povMode": "third_limited",
            "povCharacterName": "林栖",
            "platformPacing": "fanqie_fast",
            "goldenThreeChaptersGuard": True,
            "customStyleNote": "短句切镜，拒绝说教",
        },
    )
    assert r_book.status_code == 200
    assert r_book.json()["bookParams"]["targetWordsPerChapter"] == 4000
    assert r_book.json()["effectiveParams"]["platformPacing"] == "fanqie_fast"

    # Chapter override with G-04 pacing_role & povCharacterName
    r_ch_ov = client.put(
        f"/api/projects/{pid}/chapters/{ch_full.id}/writing-params",
        json={"povCharacterName": "沈砚", "pacing_role": "volume_finale"},
    )
    assert r_ch_ov.status_code == 200
    assert r_ch_ov.json()["effectiveParams"]["povCharacterName"] == "沈砚"
    assert r_ch_ov.json()["effectiveParams"]["chapterPacingRole"] == "volume_finale"
    assert r_ch_ov.json()["effectiveParams"]["targetWordsPerChapter"] == 4000

    # IDOR 404 check
    assert client.get(f"/api/projects/{other_pid}/writing-params", params={"chapterId": ch_full.id}).status_code == 404

    # Empty body clears chapter override back to inherited book params
    r_clear = client.put(f"/api/projects/{pid}/chapters/{ch_full.id}/writing-params", json={})
    assert r_clear.status_code == 200
    assert r_clear.json()["chapterOverride"] is None
    assert r_clear.json()["effectiveParams"]["povCharacterName"] == "林栖"

    # 2) M3-3 Editor Review: 403 FEATURE_DISABLED, <100 400, 100..299 quick_preview (0 LLM), >=300 LLM_NOT_CONFIGURED
    client.put("/api/settings/feature-flags", json={"editorReviewEnabled": False})
    r_fdis = client.post(f"/api/projects/{pid}/chapters/{ch_mid.id}/editor-review")
    assert r_fdis.status_code == 403
    assert r_fdis.json()["code"] == "FEATURE_DISABLED"
    client.put("/api/settings/feature-flags", json={"editorReviewEnabled": True})

    r_too_short = client.post(f"/api/projects/{pid}/chapters/{ch_short.id}/editor-review")
    assert r_too_short.status_code == 400
    assert r_too_short.json()["code"] == "CHAPTER_TOO_SHORT_FOR_REVIEW"

    # G-04 compatibility across empty body, chapterTag, chapterPacingRole, pacing_role, pacingRole
    for body_payload in (None, {"chapterTag": "transition"}, {"chapterPacingRole": "volume_finale"}, {"pacing_role": "book_finale"}, {"pacingRole": "regular"}):
        r_qp = client.post(f"/api/projects/{pid}/chapters/{ch_mid.id}/editor-review", json=body_payload)
        assert r_qp.status_code == 200
        assert r_qp.json()["reviewMode"] == "quick_preview"
        assert r_qp.json()["review"] is None
        assert r_qp.json()["quickMetrics"]["wordCount"] >= 100

    r_full_nokey = client.post(f"/api/projects/{pid}/chapters/{ch_full.id}/editor-review", json={"pacing_role": "regular"})
    assert r_full_nokey.status_code == 400
    assert r_full_nokey.json()["code"] == "LLM_NOT_CONFIGURED"

    # 3) Full LLM editor review + GET latest + polish-annotation guards (404, 409 locked, 409 drift, 200 success)
    review_json = json.dumps(
        {
            "dimensions": {
                "ooc": {"score": 88, "comment": "人设稳定", "hasCriticalOoc": False},
                "pacing_payoff": {"score": 82, "comment": "节奏紧绷"},
                "density_bloat": {"score": 80, "comment": "画面具体"},
                "ending_hook": {"score": 84, "comment": "尾声有悬念", "fakeHookPenalized": False},
            },
            "summary": "整体紧绷，第 2 段可增强环境压迫。",
            "annotations": [
                {
                    "id": "ann-1",
                    "dimension": "pacing_payoff",
                    "severity": "warning",
                    "paragraphIndex": 2,
                    "issueTitle": "动作过渡偏快",
                    "diagnosis": "断钥拍桌缺少呼吸停顿",
                    "actionableAdvice": "补足铁锈触感与视线交锋",
                }
            ],
        },
        ensure_ascii=False,
    )
    fake_llm = _FakeLLM([review_json, "{}", "沈砚推开半掩的木门，咸湿的海风卷进狭廊，煤油灯火苗压低半寸，他将那截缺齿铜钥重重扣在桌面。"])
    monkeypatch.setattr(deps.editor_review_service(), "_llm", fake_llm)
    monkeypatch.setattr(deps.workflow_service(), "_llm", fake_llm)
    monkeypatch.setattr(deps.diagnosis_service(), "_llm", fake_llm)
    monkeypatch.setattr(deps.revision_service(), "_llm", fake_llm)

    r_full = client.post(f"/api/projects/{pid}/chapters/{ch_full.id}/editor-review", json={"chapterTag": "volume_finale"})
    assert r_full.status_code == 200
    rev_obj = r_full.json()["review"]
    assert rev_obj["chapterTag"] == "volume_finale"
    review_id = rev_obj["id"]

    r_get_rev = client.get(f"/api/projects/{pid}/chapters/{ch_full.id}/editor-review")
    assert r_get_rev.status_code == 200
    assert r_get_rev.json()["review"]["id"] == review_id
    assert r_get_rev.json()["contentDrifted"] is False

    # Missing annotation -> 404 EDITOR_REVIEW_ANNOTATION_NOT_FOUND
    r_ann404 = client.post(
        f"/api/projects/{pid}/chapters/{ch_full.id}/editor-review/polish-annotation",
        json={"reviewId": review_id, "annotationId": "ann-missing"},
    )
    assert r_ann404.status_code == 404
    assert r_ann404.json()["code"] == "EDITOR_REVIEW_ANNOTATION_NOT_FOUND"

    # Locked chapter -> 409 CHAPTER_LOCKED
    ws.set_chapter_status(pid, ch_full.id, "locked")
    r_ann_lock = client.post(
        f"/api/projects/{pid}/chapters/{ch_full.id}/editor-review/polish-annotation",
        json={"reviewId": review_id, "annotationId": "ann-1"},
    )
    assert r_ann_lock.status_code == 409
    assert r_ann_lock.json()["code"] == "CHAPTER_LOCKED"
    ws.set_chapter_status(pid, ch_full.id, "draft")

    # Happy path polish-annotation -> returns {revision, diff}
    r_pol = client.post(
        f"/api/projects/{pid}/chapters/{ch_full.id}/editor-review/polish-annotation",
        json={"reviewId": review_id, "annotationId": "ann-1", "polishIntensity": "medium"},
    )
    assert r_pol.status_code == 200
    assert r_pol.json()["revision"]["status"] == "pending"
    assert len(r_pol.json()["diff"]["hunks"]) >= 1

    # Content drift -> 409 REVISION_CONFLICT
    ws.update_chapter(pid, ch_full.id, content="完全重写后的第一章段落。\n\n彻底改变的第二段开头不再匹配。", record_stats=False)
    r_drift = client.post(
        f"/api/projects/{pid}/chapters/{ch_full.id}/editor-review/polish-annotation",
        json={"reviewId": review_id, "annotationId": "ann-1"},
    )
    assert r_drift.status_code == 409
    assert r_drift.json()["code"] == "REVISION_CONFLICT"


def test_seed_demo_import_txt_no_stats_inflation_and_local_stats_api():
    client = TestClient(app)

    # Create user book first -> seed-demo must NEVER overwrite or delete it
    user_proj = client.post("/api/projects", json={"name": "作者自己的书"}).json()["project"]

    r_demo1 = client.post("/api/projects/seed-demo")
    assert r_demo1.status_code == 200
    d1 = r_demo1.json()
    assert d1["project"]["name"] == "雾港回声（体验版）"
    assert len(d1["chapters"]) == 3
    assert all(ch["contentLoaded"] is False for ch in d1["chapters"])
    assert d1["activeChapter"]["contentLoaded"] is True

    r_demo2 = client.post("/api/projects/seed-demo")
    assert r_demo2.status_code == 200
    assert r_demo2.json()["project"]["name"] == "雾港回声（体验版）(2)"
    all_names = {p["name"] for p in client.get("/api/projects").json()}
    assert {"作者自己的书", "雾港回声（体验版）", "雾港回声（体验版）(2)"} <= all_names

    # Legacy .txt import commit also must NOT inflate todayWords (C-81)
    txt_bytes = "第一章 雾夜\n海风吹过码头，旧灯塔发出低沉的汽笛声。\n\n第二章 断钥\n他把铜钥匙放回抽屉。".encode("utf-8")
    r_imp_prev = client.post(
        "/api/projects/import-txt/preview",
        files={"file": ("老书导入.txt", txt_bytes, "text/plain")},
    )
    assert r_imp_prev.status_code == 200
    imp_prev = r_imp_prev.json()
    r_imp_commit = client.post(
        "/api/projects/import-txt/commit",
        json={"previewId": imp_prev["previewId"], "name": "老书导入测试"},
    )
    assert r_imp_commit.status_code == 200

    # Today words still 0 after both demo seed and legacy txt import
    r_stats0 = client.get("/api/stats/local", params={"days": 7})
    assert r_stats0.status_code == 200
    assert r_stats0.json()["todayWords"] == 0

    # Invalid days -> 422 VALIDATION_ERROR
    r_bad_days = client.get("/api/stats/local", params={"days": 14})
    assert r_bad_days.status_code == 422
    assert r_bad_days.json()["code"] == "VALIDATION_ERROR"

    # Real chapter write increments todayWords, and days=30 returns 30-day series
    r_ch = client.post(
        f"/api/projects/{user_proj['id']}/chapters",
        json={"title": "第 1 章 真实码字", "content": "这是作者在编辑器内真实写下的正文内容，用于校验本地统计。"},
    )
    assert r_ch.status_code == 200
    r_stats30 = client.get("/api/stats/local", params={"days": 30})
    assert r_stats30.status_code == 200
    assert r_stats30.json()["todayWords"] > 0
    assert len(r_stats30.json()["dailySeries"]) == 30

    # DELETE /api/stats/local clears only stats tables and preserves novels/chapters
    r_clr = client.delete("/api/stats/local")
    assert r_clr.status_code == 200
    assert r_clr.json() == {"status": "cleared"}
    assert client.get("/api/stats/local").json()["todayWords"] == 0
    assert any(p["id"] == user_proj["id"] for p in client.get("/api/projects").json())


def test_dsh_prompt_writing_params_injection_and_4_new_v13_mcp_tools(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("WRITER_AGENT_LLM_MODE", raising=False)
    client = TestClient(app)

    pid = client.post("/api/projects", json={"name": "DSH与MCP联动测试书", "genre": "都市悬疑"}).json()["project"]["id"]
    ws = deps.workspace_service()
    ch = ws.create_chapter(
        pid,
        "第 1 章 开局",
        chapter_order=1,
        content="海雾漫过灯塔石阶，林栖攥紧铜钥匙听见门外脚步声停顿了一拍。" * 6,
        record_stats=False,
    )

    # 1) DshRunner._build_prompt injects P1 writing_params block
    ws.update_book_writing_params(
        pid,
        {
            "targetWordsPerChapter": 3500,
            "povMode": "third_limited",
            "povCharacterName": "林栖",
            "platformPacing": "qidian_deep",
            "goldenThreeChaptersGuard": True,
            "customStyleNote": "多用短句与环境留白",
        },
    )
    ctx = WorkspaceContext(projectId=pid, chapterId=ch.id, activePanel="editor")
    prompt = deps.dsh_runner()._build_prompt(pid, "帮我构思开场冲突", ctx)
    assert "[网文创作参数与视角节奏约束（P1 必守）]" in prompt
    assert "目标约3500字" in prompt
    assert "视角=third_limited(林栖)" in prompt
    assert "视角铁律" in prompt
    assert "起点锚点" in prompt
    assert "黄金三章" in prompt

    # 2) Verify all 33 MCP tools exposed on mcp_server & test 4 new v1.3 tools
    async def _run_mcp_tools():
        listed = await mcp_server.list_tools()
        names = {t.name for t in listed}
        assert len(names) == 33
        assert {
            "get_writing_params",
            "update_writing_params",
            "review_chapter_as_editor",
            "extract_materials_from_text",
        } <= names

        gp = _tool_dict(await mcp_server.call_tool("get_writing_params", {"project_id": pid, "chapter_id": ch.id}))
        assert gp["ok"] is True
        assert gp["effectiveParams"]["targetWordsPerChapter"] == 3500

        up_bad = _tool_dict(await mcp_server.call_tool("update_writing_params", {"project_id": pid, "pov_mode": "bad_pov"}))
        assert up_bad["ok"] is False and up_bad["code"] == "WRITING_PARAMS_INVALID"

        up_ok = _tool_dict(
            await mcp_server.call_tool(
                "update_writing_params",
                {
                    "project_id": pid,
                    "chapter_id": ch.id,
                    "pov_character_name": "沈砚",
                    "chapter_pacing_role": "volume_finale",
                },
            )
        )
        assert up_ok["ok"] is True
        assert up_ok["effectiveParams"]["povCharacterName"] == "沈砚"
        assert up_ok["effectiveParams"]["chapterPacingRole"] == "volume_finale"

        # review_chapter_as_editor: 100..299 chars -> quick_preview (0 LLM)
        rev_qp = _tool_dict(
            await mcp_server.call_tool(
                "review_chapter_as_editor",
                {"project_id": pid, "chapter_id": ch.id, "pacing_role": "volume_finale"},
            )
        )
        assert rev_qp["ok"] is True
        assert rev_qp["reviewMode"] == "quick_preview"

        # Disabled flag -> FEATURE_DISABLED
        deps.feature_flags_service().update_flags({"editorReviewEnabled": False})
        rev_dis = _tool_dict(await mcp_server.call_tool("review_chapter_as_editor", {"project_id": pid, "chapter_id": ch.id}))
        assert rev_dis["ok"] is False and rev_dis["code"] == "FEATURE_DISABLED"
        deps.feature_flags_service().update_flags({"editorReviewEnabled": True})

        # extract_materials_from_text: short -> SOURCE_TEXT_TOO_SHORT; valid -> ok + bound
        ext_short = _tool_dict(
            await mcp_server.call_tool(
                "extract_materials_from_text",
                {"project_id": pid, "sample_text": "太短不足一百五十字。"},
            )
        )
        assert ext_short["ok"] is False and ext_short["code"] == "SOURCE_TEXT_TOO_SHORT"

        ext_ok = _tool_dict(
            await mcp_server.call_tool(
                "extract_materials_from_text",
                {"project_id": pid, "sample_text": SAMPLE_PROSE, "name": "MCP雾港样本", "mode": "rule"},
            )
        )
        assert ext_ok["ok"] is True
        assert ext_ok["boundToProject"] is True
        assert ext_ok["styleProfile"]["name"] == "MCP雾港样本"
        assert ext_ok["materialLibrary"] is not None

    asyncio.run(_run_mcp_tools())


def test_v13_integration_contract_regression_avoid_ai_words_and_g04_pydantic():
    from writer_agent_api.schemas import (
        ChapterWritingParamsUpdateRequest,
        SourceExtractCommitItem,
        WritingParamsUpdateRequest,
    )

    # Contract #1/#2: SourceExtractCommitItem accepts both str and list[str] for avoidAiWords
    item_from_str = SourceExtractCommitItem.model_validate(
        {
            "tempId": "ext-1",
            "category": "环境渲染",
            "text": "夜雨敲在锈蚀铁门上。",
            "avoidAiWords": "眼神坚定、嘴角勾起",
        }
    )
    assert item_from_str.avoid_ai_words == "眼神坚定、嘴角勾起"

    item_from_list = SourceExtractCommitItem.model_validate(
        {
            "tempId": "ext-2",
            "category": "动作打斗",
            "text": "他反手扣住对方手腕。",
            "avoidAiWords": ["眼神坚定", "嘴角勾起"],
        }
    )
    assert item_from_list.avoid_ai_words == "眼神坚定、嘴角勾起"

    # G-04: WritingParamsUpdateRequest & ChapterWritingParamsUpdateRequest support all 4 role aliases
    for key in ("chapterTag", "chapterPacingRole", "pacingRole", "pacing_role"):
        req = ChapterWritingParamsUpdateRequest.model_validate({key: "transition"})
        assert (req.chapter_tag or req.chapter_pacing_role or req.pacing_role) == "transition"
        base_req = WritingParamsUpdateRequest.model_validate({key: "volume_finale"})
        assert (base_req.chapter_tag or base_req.chapter_pacing_role or base_req.pacing_role) == "volume_finale"


def test_qa_r1_p1_workspace_lightweight_conversations_and_100ch_budget(monkeypatch: pytest.MonkeyPatch):
    """QA-R1 [BUG-V13-5A-01 | P1]: GET /api/workspace includes lightweight conversations (no bodies) & 100ch < 120KB."""
    monkeypatch.setenv("WRITER_AGENT_LLM_MODE", "stub")
    client = TestClient(app)
    pid = client.post("/api/projects", json={"name": "百章会话首屏测试", "genre": "都市悬疑"}).json()["project"]["id"]
    ws = deps.workspace_service()
    c1 = ws.create_conversation(pid, title="主线构思会话")
    c2 = ws.create_conversation(pid, title="人设推演会话")
    ws.add_message(pid, c1.id, "user", "这是一段较长的会话正文，严禁出现在 conversations 元数据里。" * 5)
    for i in range(1, 101):
        ws.create_chapter(
            pid,
            f"第 {i} 章 雾港夜行",
            chapter_order=i,
            content=("海雾漫过石阶与锈蚀铁门，林栖按紧腰间短刀。" * 80),
            record_stats=False,
        )

    r_ws = client.get("/api/workspace", params={"project_id": pid, "include_chapter_content": "false"})
    assert r_ws.status_code == 200
    assert len(r_ws.content) < 120 * 1024
    data = r_ws.json()
    convs = data.get("conversations")
    assert isinstance(convs, list) and len(convs) >= 2
    titles = {c["title"] for c in convs}
    assert {"主线构思会话", "人设推演会话"} <= titles
    for c in convs:
        assert "messages" not in c and "content" not in c


def test_qa_r1_p1_p2_style_anchor_stream_target_outline_and_knowledge_query(monkeypatch: pytest.MonkeyPatch):
    """QA-R1 [5B-01 P1 + 5B-P2-1/2/3]: REST style_anchor DI, stream target_chapter_id, outline infoRelease/chapterId, v1.2 knowledge-query."""
    from writer_agent_api.llm import BaseLLMClient, LLMResponse
    from writer_agent_api.schemas import GenerateOutlineRequest
    from writer_agent_api.services.creation_service import CreationService
    from writer_agent_api.knowledge.store import RealKnowledgeStore

    monkeypatch.setenv("WRITER_AGENT_LLM_MODE", "stub")
    client = TestClient(app)
    pid = client.post("/api/projects", json={"name": "创作链联调书", "genre": "都市悬疑"}).json()["project"]["id"]

    # P1-2: Bind style profile and verify POST /api/projects/{pid}/context-preview includes style_anchor
    style_prof = deps.style_service().extract_profile(
        name="冷峻悬疑风",
        sample_text=SAMPLE_PROSE,
        source_work="雾港样本",
        project_id=pid,
        bind_to_project=True,
        use_llm=False,
    )
    assert style_prof["id"]
    r_prev = client.post(f"/api/projects/{pid}/context-preview", json={"userGoal": "夜雨暗道对峙"})
    assert r_prev.status_code == 200
    sections = r_prev.json()["sections"]
    style_sec = next((s for s in sections if s["key"] == "style_anchor"), None)
    assert style_sec is not None and "冷峻悬疑风" in style_sec["text"]

    # P2-1 & P2-2: generate-outline normalizes string infoRelease & sets chapterId; stream uses target_chapter_id
    class _FakeCreationLLM(BaseLLMClient):
        is_real = True
        is_stub = False

        def __init__(self) -> None:
            self.last_stream_messages: list[dict] = []
            self.last_query_messages: list[dict] = []

        def chat(self, messages, *, temperature: float = 0.7, max_tokens: int | None = None) -> LLMResponse:
            if "缺齿铜印" in messages[-1]["content"]:
                self.last_query_messages = list(messages)
                return LLMResponse(text="铜印属于雾港商会暗印，由林栖保管。")
            return LLMResponse(
                text=json.dumps(
                    [
                        {
                            "chapter": 1,
                            "title": "第 1 章 暗道铜印",
                            "chapterFunction": "建立开篇危机",
                            "infoRelease": "揭露铜印暗记；交代沉船名单失踪",
                            "participants": "林栖；顾沉",
                        }
                    ],
                    ensure_ascii=False,
                )
            )

        def stream(self, messages, *, temperature: float = 0.7, max_tokens: int | None = None):
            self.last_stream_messages = list(messages)
            yield "夜雨落满铁门。"

    fake_llm = _FakeCreationLLM()
    ws = deps.workspace_service()
    ks = RealKnowledgeStore(ws, llm=fake_llm)
    creator = CreationService(ws, ks, fake_llm, style_service=deps.style_service())

    out_res = creator.generate_outline(GenerateOutlineRequest(projectId=pid, targetCount=1))
    assert out_res.source == "llm" and len(out_res.outline) == 1
    item0 = out_res.outline[0]
    assert item0.chapter_id is not None
    assert item0.key_events == ["揭露铜印暗记", "交代沉船名单失踪"]

    # Set chapter-specific writing_params override on created chapter & stream with target_chapter_id
    ws.update_chapter_writing_params(pid, item0.chapter_id, {"povCharacterName": "顾沉", "targetWordsPerChapter": 4200})
    chunks = list(creator.generate_chapter_stream(pid, None, "推进对峙", target_chapter_id=item0.chapter_id))
    assert "".join(chunks) == "夜雨落满铁门。"
    stream_prompt = "\n".join(m["content"] for m in fake_llm.last_stream_messages)
    assert "建立开篇危机" in stream_prompt
    assert "顾沉" in stream_prompt
    assert "冷峻悬疑风" in stream_prompt

    # P2-3: RealKnowledgeStore.query reads v1.2 structured tables (characters, relationships, lore, foreshadows)
    ws.upsert_character(pid, "c-lin", {"name": "林栖", "storyRole": "protagonist", "bottomLine": "绝不出卖同伴"})
    ws.upsert_character(pid, "c-gu", {"name": "顾沉", "storyRole": "antagonist"})
    ws.upsert_relationship(pid, "rel-1", {"characterIdA": "c-lin", "characterIdB": "c-gu", "relType": "enemy", "relLabel": "旧敌", "description": "三年前码头决裂"})
    ws.upsert_lore_entry(pid, "lore-1", {"category": "item", "name": "缺齿铜印", "summary": "雾港商会暗印信物", "isCoreRule": True})
    ws.upsert_foreshadow(pid, "fs-1", {"code": "F009", "title": "沉船暗账", "status": "planted", "surfaceTrace": "泛黄收据", "truePointer": "指向会长"})
    ws.save_chapter_summary(item0.chapter_id, pid, "林栖在暗道发现缺齿铜印与旧账线索。", ["发现铜印"], ["林栖"], [], 320)
    ans = asyncio.run(ks.query(pid, "缺齿铜印和沉船暗账是什么？"))
    assert "铜印" in ans.text
    query_prompt = "\n".join(m["content"] for m in fake_llm.last_query_messages)
    assert "缺齿铜印" in query_prompt
    assert "沉船暗账" in query_prompt
    assert "三年前码头决裂" in query_prompt
    assert "绝不出卖同伴" in query_prompt
    assert "林栖在暗道发现缺齿铜印与旧账线索" in query_prompt
