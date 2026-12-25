"""WT-1 comprehensive unit & regression tests:
- Unified LLM single source of truth (DynamicLLMClient, hot-reload, multi-protocol, GeminiRestLLMClient)
- Unconfigured & unsupported protocol explicit errors (LLM_NOT_CONFIGURED / LLM_PROTOCOL_UNSUPPORTED)
- Placeholder key rejection & local Ollama keyless handling
- LLM settings SSRF protection, redirect refusal, cross-origin API key guard, secret redaction, POSIX perms
- DSH YAML injection immunity (safe_load / safe_dump), mcp_url loopback enforcement, env whitelist scrubbing
- DSH concurrency mutex lock (CHAT_TURN_IN_PROGRESS), stderr >128KB async drain, dual timeout, process cleanup
- DSH cleanup_project_home containment guard
- Upload streaming 10MB limit (413 UPLOAD_TOO_LARGE), extension whitelist (400 UPLOAD_INVALID_TYPE), UUID cleanup
- import-file-path default 403 IMPORT_PATH_DISABLED & WRITER_IMPORT_ALLOWED_DIR sandbox
- StyleService Crash #1 fix (no response_format, reads resp.text, deterministic fallback with warning log)
- SQLite ThreadLocalSQLiteMixin concurrency stress test (materials.db & styles.db WAL + busy_timeout)
- Services (Diagnosis / Revision / Verify / Creation) require_llm_configured & locked chapter guard
- Test isolation verification (WRITER_AGENT_RUNTIME isolated in tmp_path)
"""

from __future__ import annotations

import asyncio
import json
import os
import socket
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
import yaml
from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.api.writer_agent_api import deps
from apps.api.writer_agent_api.llm import (
    ChatMessage,
    DynamicLLMClient,
    GeminiRestLLMClient,
    LLMResponse,
    LlmNotConfiguredError,
    LlmProtocolUnsupportedError,
    StubLLMClient,
)
from apps.api.writer_agent_api.llm import dynamic_client as dynamic_mod
from apps.api.writer_agent_api.routers import llm_settings as llm_router
from apps.api.writer_agent_api.routers import materials as materials_router
from apps.api.writer_agent_api.routers import styles as styles_router
from apps.api.writer_agent_api.schemas import (
    DiagnoseRequest,
    GenerateChapterRequest,
    GenerateOutlineRequest,
    MaterialSearchRequest,
    ReviseRequest,
)
from apps.api.writer_agent_api.services import dsh_runner as dsh_mod
from apps.api.writer_agent_api.services import llm_settings_service as llm_mod
from apps.api.writer_agent_api.services.creation_service import ChapterLockedError, CreationService
from apps.api.writer_agent_api.services.diagnosis_service import DiagnosisService
from apps.api.writer_agent_api.services.dsh_runner import (
    DshRunner,
    DshSecurityError,
    DshTurnConflictError,
    build_dsh_child_env,
    resolve_internal_mcp_url,
    validate_mcp_url,
)
from apps.api.writer_agent_api.services.llm_settings_service import (
    LlmSettingsError,
    LlmSettingsService,
    sanitize_secret_text,
    validate_base_url,
)
from apps.api.writer_agent_api.services.material_library_service import MaterialLibraryService
from apps.api.writer_agent_api.services.revision_service import RevisionService
from apps.api.writer_agent_api.services.style_service import StyleService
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
""".strip()


class _FakeRealLLM:
    """Minimal BaseLLMClient double simulating a real LLM."""

    def __init__(self, reply: str, *, fail: bool = False) -> None:
        self.reply = reply
        self.fail = fail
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
        self.calls.append({"messages": messages, "temperature": temperature, "max_tokens": max_tokens})
        if self.fail:
            raise RuntimeError("upstream 502 bad gateway")
        return LLMResponse(text=self.reply, model="fake-model", finish_reason="stop")

    async def achat(self, messages, *, temperature=None, max_tokens=None, timeout=None) -> LLMResponse:
        return self.chat(messages, temperature=temperature, max_tokens=max_tokens, timeout=timeout)

    def stream(self, messages, *, temperature=None, max_tokens=None, timeout=None):
        yield self.reply

    def chat_with_tools(self, messages, tools, *, temperature=None, max_tokens=None, timeout=None) -> LLMResponse:
        return self.chat(messages, temperature=temperature, max_tokens=max_tokens, timeout=timeout)

    def stream_with_tools(self, messages, tools, *, temperature=None, max_tokens=None, timeout=None):
        yield {"kind": "delta", "text": self.reply}


# ─── 1. Test isolation verification ──────────────────────────────────────────


def test_runtime_is_isolated_to_tmp_path(tmp_path: Path):
    rdir = deps.runtime_dir()
    assert rdir.is_relative_to(tmp_path)
    assert ".runtime" not in rdir.parts


# ─── 2. DynamicLLMClient single source of truth & multi-protocol routing ─────


def test_dynamic_llm_unconfigured_raises_not_configured(tmp_path: Path, monkeypatch):
    monkeypatch.delenv("WRITER_AGENT_LLM_MODE", raising=False)
    monkeypatch.setattr(llm_mod, "_ensure_dotenv_loaded", lambda: None)

    svc = LlmSettingsService(tmp_path / "llm_settings.json")
    client = DynamicLLMClient(svc)

    assert client.is_stub is False
    assert client.is_real is False
    with pytest.raises(LlmNotConfiguredError) as exc_info:
        client.require_configured()
    assert exc_info.value.status_code == 400
    assert exc_info.value.code == "LLM_NOT_CONFIGURED"

    with pytest.raises(LlmNotConfiguredError):
        client.chat([ChatMessage(role="user", content="hello")])


def test_dynamic_llm_stub_mode_uses_stub_without_error(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("WRITER_AGENT_LLM_MODE", "stub")
    svc = LlmSettingsService(tmp_path / "llm_settings.json")
    client = DynamicLLMClient(svc)

    assert client.is_stub is True
    assert client.is_real is False
    client.require_configured()  # must NOT raise in stub mode
    resp = client.chat([ChatMessage(role="user", content="hello")])
    assert resp.model == "stub"


def test_dynamic_llm_hot_reload_and_cache_invalidation(tmp_path: Path, monkeypatch):
    monkeypatch.delenv("WRITER_AGENT_LLM_MODE", raising=False)
    monkeypatch.setattr(llm_mod, "_ensure_dotenv_loaded", lambda: None)

    created_configs: list[dict[str, Any]] = []

    def fake_builder(cfg: dict[str, Any]):
        created_configs.append(dict(cfg))
        return _FakeRealLLM(f"reply-from-{cfg['protocol']}-{cfg['model']}-{cfg['api_key'][-4:]}")

    monkeypatch.setattr(dynamic_mod, "_build_client_for_config", fake_builder)

    settings_file = tmp_path / "llm_settings.json"
    svc = LlmSettingsService(settings_file)
    client = DynamicLLMClient(svc)

    # Save first config -> triggers build
    svc.update_settings(
        preset="deepseek",
        protocol="deepseek-official",
        model="deepseek-chat",
        api_key="sk-firstkey1111",
    )
    assert client.is_real is True
    r1 = client.chat([ChatMessage(role="user", content="ping")])
    r2 = client.chat([ChatMessage(role="user", content="ping2")])
    assert r1.text == "reply-from-deepseek-official-deepseek-chat-1111"
    assert r2.text == r1.text
    assert len(created_configs) == 1  # cached!

    # Hot-update via API -> version bumps -> cache invalidated immediately
    svc.update_settings(
        preset="anthropic",
        protocol="anthropic-messages",
        base_url="https://api.anthropic.com",
        model="claude-sonnet-4-20250514",
        api_key="sk-secondkey2222",
    )
    r3 = client.chat([ChatMessage(role="user", content="ping3")])
    assert r3.text == "reply-from-anthropic-messages-claude-sonnet-4-20250514-2222"
    assert len(created_configs) == 2

    # External direct edit to llm_settings.json -> mtime/content changes -> cache invalidated
    raw = json.loads(settings_file.read_text(encoding="utf-8"))
    raw["model"] = "claude-opus-4-20250514"
    settings_file.write_text(json.dumps(raw), encoding="utf-8")
    r4 = client.chat([ChatMessage(role="user", content="ping4")])
    assert r4.text == "reply-from-anthropic-messages-claude-opus-4-20250514-2222"
    assert len(created_configs) == 3

    # Clear key -> immediately unconfigured
    svc.update_settings(clear_api_key=True)
    assert client.is_real is False
    with pytest.raises(LlmNotConfiguredError):
        client.chat([ChatMessage(role="user", content="ping5")])


def test_dynamic_llm_protocol_routing_and_unsupported(tmp_path: Path, monkeypatch):
    monkeypatch.delenv("WRITER_AGENT_LLM_MODE", raising=False)
    monkeypatch.setattr(llm_mod, "_ensure_dotenv_loaded", lambda: None)

    # Unsupported protocol directly in json file -> LlmProtocolUnsupportedError
    settings_file = tmp_path / "llm_settings.json"
    settings_file.write_text(
        json.dumps({"preset": "custom", "protocol": "grpc-future", "base_url": "https://api.example.com", "api_key": "sk-abc123456"}),
        encoding="utf-8",
    )
    svc = LlmSettingsService(settings_file)
    client = DynamicLLMClient(svc)
    assert client.is_real is False
    with pytest.raises(LlmProtocolUnsupportedError) as exc_info:
        client.require_configured()
    assert exc_info.value.code == "LLM_PROTOCOL_UNSUPPORTED"
    assert exc_info.value.status_code == 400

    # Gemini protocol routes to GeminiRestLLMClient
    svc.update_settings(
        preset="gemini",
        protocol="google-generative-ai",
        base_url="https://generativelanguage.googleapis.com",
        model="gemini-2.5-flash",
        api_key="AIzaSyFakeTestKey1234567890",
    )
    resolved = client._resolve_client()
    assert isinstance(resolved, GeminiRestLLMClient)

    # Local Ollama works without fake "ollama" plaintext key in resolve_effective
    svc.update_settings(
        preset="ollama",
        protocol="openai-completions",
        base_url="http://127.0.0.1:11434/v1",
        model="qwen2.5:14b",
        clear_api_key=True,
    )
    eff = svc.resolve_effective()
    assert eff["key_source"] == "local"
    assert eff["api_key"] == ""
    assert svc.get_public_settings()["hasApiKey"] is True
    assert svc.get_public_settings()["apiKeyMasked"] == "本地免密"
    assert client.is_real is True


def test_placeholder_env_keys_are_ignored(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(llm_mod, "_ensure_dotenv_loaded", lambda: None)
    monkeypatch.setenv("DEEPSEEK_API_KEY", "sk-your-deepseek-api-key")
    svc = LlmSettingsService(tmp_path / "llm_settings.json")
    eff = svc.resolve_effective()
    assert eff["api_key"] == ""
    assert eff["key_source"] == "none"


def test_gemini_rest_client_chat_and_stream(monkeypatch):
    captured: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append({"url": str(request.url), "headers": dict(request.headers), "body": json.loads(request.content)})
        if "streamGenerateContent" in str(request.url):
            sse = (
                'data: {"candidates":[{"content":{"parts":[{"text":"雾港"}]}}]}\n\n'
                'data: {"candidates":[{"content":{"parts":[{"text":"夜雨"}]}}]}\n\n'
            )
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})
        return httpx.Response(
            200,
            json={
                "candidates": [{"content": {"parts": [{"text": "Gemini 响应"}]}, "finishReason": "STOP"}],
                "usageMetadata": {"promptTokenCount": 12, "candidatesTokenCount": 8, "totalTokenCount": 20},
                "modelVersion": "gemini-2.5-flash",
            },
        )

    transport = httpx.MockTransport(handler)
    real_client_cls = httpx.Client

    def patched_client(*args, **kwargs):
        kwargs["transport"] = transport
        return real_client_cls(*args, **kwargs)

    monkeypatch.setattr(dynamic_mod.httpx, "Client", patched_client)

    gclient = GeminiRestLLMClient(
        base_url="https://generativelanguage.googleapis.com/v1beta",
        api_key="AIzaSySecretKey999999999",
        model="gemini-2.5-flash",
    )
    resp = gclient.chat(
        [ChatMessage(role="system", content="你是小说编辑"), ChatMessage(role="user", content="测试")],
        temperature=0.3,
        max_tokens=200,
    )
    assert resp.text == "Gemini 响应"
    assert resp.input_tokens == 12
    assert resp.output_tokens == 8
    assert captured[0]["headers"]["x-goog-api-key"] == "AIzaSySecretKey999999999"
    assert "key=" not in captured[0]["url"]
    assert captured[0]["body"]["systemInstruction"]["parts"][0]["text"] == "你是小说编辑"

    chunks = list(gclient.stream([ChatMessage(role="user", content="流式测试")]))
    assert "".join(chunks) == "雾港夜雨"


# ─── 3. LLM Settings SSRF, Cross-Origin Key, Redirect, Redaction, Permissions ─


def test_llm_settings_ssrf_cross_origin_redirect_and_sanitization(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(llm_mod, "_ensure_dotenv_loaded", lambda: None)
    svc = LlmSettingsService(tmp_path / "llm_settings.json")
    svc.update_settings(
        preset="deepseek",
        protocol="deepseek-official",
        base_url="https://api.deepseek.com/v1",
        model="deepseek-chat",
        api_key="sk-mysecretdeepseekkey999",
    )

    test_app = FastAPI()
    test_app.include_router(llm_router.router)
    monkeypatch.setattr(llm_router, "llm_settings_service", lambda: svc)

    # Create dummy runner for /settings status fields
    ms = MaterialLibraryService(tmp_path / "m.db")
    ws = WorkspaceService(tmp_path / "w.db", ms)
    runner = DshRunner(ws, tmp_path / "rt", llm_settings=svc)
    monkeypatch.setattr(llm_router, "dsh_runner", lambda: runner)

    with TestClient(test_app) as client:
        # 1. Cross-origin baseUrl change without new apiKey -> 400 LLM_API_KEY_REQUIRED_FOR_NEW_BASE
        outbound_called = False

        def fail_if_called(*args, **kwargs):
            nonlocal outbound_called
            outbound_called = True
            return (200, {"data": []}, "")

        monkeypatch.setattr(llm_mod, "_http_get_json", fail_if_called)

        r_cross = client.post(
            "/api/llm/models",
            json={"preset": "openai", "protocol": "openai-completions", "baseUrl": "https://attacker.example.com/v1"},
        )
        assert r_cross.status_code == 400
        assert r_cross.json()["code"] == "LLM_API_KEY_REQUIRED_FOR_NEW_BASE"
        assert outbound_called is False
        assert "mysecretdeepseekkey" not in r_cross.text

        # 2. SSRF: cloud metadata 169.254.169.254 -> 400 LLM_BASE_URL_BLOCKED
        r_meta = client.post(
            "/api/llm/models",
            json={"preset": "custom", "baseUrl": "http://169.254.169.254/latest/meta-data", "apiKey": "sk-dummy12345"},
        )
        assert r_meta.status_code == 400
        assert r_meta.json()["code"] == "LLM_BASE_URL_BLOCKED"

        # 3. SSRF: 0.0.0.0 and file:// scheme -> 400 LLM_BASE_URL_BLOCKED
        for bad_url in ("http://0.0.0.0:8000/v1", "file:///etc/passwd", "http://[fe80::1]/v1"):
            r_bad = client.post(
                "/api/llm/models",
                json={"preset": "custom", "baseUrl": bad_url, "apiKey": "sk-dummy12345"},
            )
            assert r_bad.status_code == 400
            assert r_bad.json()["code"] == "LLM_BASE_URL_BLOCKED"

        # 4. SSRF: loopback blocked for non-ollama/custom presets
        r_loop = client.post(
            "/api/llm/models",
            json={"preset": "deepseek", "baseUrl": "http://127.0.0.1:8080/v1", "apiKey": "sk-dummy12345"},
        )
        assert r_loop.status_code == 400
        assert r_loop.json()["code"] == "LLM_BASE_URL_BLOCKED"

        # 5. SSRF: DNS resolving to metadata IP is blocked
        monkeypatch.setattr(
            socket,
            "getaddrinfo",
            lambda host, port, **kw: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("169.254.169.254", 80))],
        )
        r_dns = client.post(
            "/api/llm/models",
            json={"preset": "openai", "baseUrl": "https://rebind.example.com/v1", "apiKey": "sk-dummy12345"},
        )
        assert r_dns.status_code == 400
        assert r_dns.json()["code"] == "LLM_BASE_URL_BLOCKED"
        monkeypatch.undo()
        monkeypatch.setattr(llm_router, "llm_settings_service", lambda: svc)
        monkeypatch.setattr(llm_router, "dsh_runner", lambda: runner)

        # 6. 3xx redirect is refused -> 400 LLM_BASE_URL_BLOCKED
        monkeypatch.setattr(llm_mod, "_http_get_json", lambda url, headers, timeout=12.0: (302, None, "Found"))
        r_redir = client.post("/api/llm/models", json={})
        assert r_redir.status_code == 400
        assert r_redir.json()["code"] == "LLM_BASE_URL_BLOCKED"

        # 7. Unsupported protocol on PUT /settings -> 400 LLM_PROTOCOL_UNSUPPORTED
        r_proto = client.put("/api/llm/settings", json={"protocol": "invalid-proto"})
        assert r_proto.status_code == 400
        assert r_proto.json()["code"] == "LLM_PROTOCOL_UNSUPPORTED"

    # 8. Secret sanitization covers all token formats
    dirty = (
        "Failed auth: sk-abcDEF123456 AIzaSy1234567890abcd Bearer tok_secret_xyz "
        "x-api-key: my_ant_key ?key=query_secret_99 customRawSecretValue"
    )
    cleaned = sanitize_secret_text(dirty, secret="customRawSecretValue")
    for leak in ("sk-abcDEF123456", "AIzaSy1234567890abcd", "tok_secret_xyz", "my_ant_key", "query_secret_99", "customRawSecretValue"):
        assert leak not in cleaned
    assert "[REDACTED]" in cleaned

    # 9. POSIX file mode 0600 check (skipped on Windows)
    if os.name != "nt":
        mode = (tmp_path / "llm_settings.json").stat().st_mode & 0o777
        assert mode == 0o600

    ms.close_all()


# ─── 4. DSH YAML Injection, mcp_url, env whitelist, lock, stderr, timeout ────


def test_dsh_yaml_injection_proof_and_mcp_url_validation(tmp_path: Path, monkeypatch):
    ms = MaterialLibraryService(tmp_path / "m.db")
    ws = WorkspaceService(tmp_path / "w.db", ms)
    svc = LlmSettingsService(tmp_path / "llm_settings.json")
    evil_model = '!!js/function "function(){return 1}"\n  injected: true \\1 \\g<1> : "quoted"'
    svc.update_settings(
        preset="custom",
        protocol="openai-completions",
        base_url="https://api.example.com/v1",
        model=evil_model,
        api_key="sk-secretkey999999",
    )
    runner = DshRunner(ws, tmp_path / "rt", llm_settings=svc)
    patch_file = tmp_path / "turn-evil.yml"
    runner._write_turn_patch(patch_file, "http://127.0.0.1:8000/mcp")

    raw_yaml = patch_file.read_text(encoding="utf-8")
    assert "sk-secretkey999999" not in raw_yaml
    # Must parse cleanly with yaml.safe_load (zero executable tags, zero re.error)
    parsed = yaml.safe_load(raw_yaml)
    assert isinstance(parsed, list)

    # Verify evil model is preserved verbatim as a harmless string scalar
    default_model_cfg = next(item["config"] for item in parsed if isinstance(item, dict) and item.get("id") == "agent-default-model")
    assert default_model_cfg["model"] == evil_model
    sandbox_cfg = next(item["config"] for item in parsed if isinstance(item, dict) and item.get("id") == "sandbox-policy")
    assert sandbox_cfg["workspaceRoot"] != "__WORKSPACE_ROOT__"
    assert "!!js" not in sandbox_cfg["workspaceRoot"]

    # Non-loopback mcp_url is rejected by default
    with pytest.raises(DshSecurityError) as exc_info:
        runner._write_turn_patch(tmp_path / "bad.yml", "http://evil.example.com/mcp")
    assert exc_info.value.code == "MCP_URL_BLOCKED"

    # resolve_internal_mcp_url ignores spoofed Host header and uses ASGI server port
    fake_req = SimpleNamespace(
        base_url="http://evil.example.com:9999/",
        headers={"host": "evil.example.com:9999"},
        scope={"server": ("0.0.0.0", 8765)},
    )
    assert resolve_internal_mcp_url(fake_req) == "http://127.0.0.1:8765/mcp"

    # WRITER_MCP_URL non-loopback rejected unless WRITER_MCP_ALLOW_NON_LOOPBACK=1
    monkeypatch.setenv("WRITER_MCP_URL", "https://remote-mcp.internal/mcp")
    with pytest.raises(DshSecurityError):
        resolve_internal_mcp_url(fake_req)
    monkeypatch.setenv("WRITER_MCP_ALLOW_NON_LOOPBACK", "1")
    assert resolve_internal_mcp_url(fake_req) == "https://remote-mcp.internal/mcp"

    # cleanup_project_home deletes valid dir and blocks traversal
    proj_dir = runner._prepare_project_home("proj-clean-1")
    assert proj_dir.is_dir()
    assert runner.cleanup_project_home("proj-clean-1") is True
    assert not proj_dir.exists()
    assert runner.cleanup_project_home("..") is False
    assert runner.cleanup_project_home("") is False

    ms.close_all()


def test_dsh_child_env_whitelist_scrubs_secrets(tmp_path: Path):
    dirty_env = {
        "PATH": "/usr/bin",
        "TEMP": str(tmp_path),
        "OPENAI_API_KEY": "sk-openai-leak",
        "ANTHROPIC_API_KEY": "sk-ant-leak",
        "GEMINI_API_KEY": "AIza-leak",
        "AWS_SECRET_ACCESS_KEY": "aws-leak",
        "GITHUB_TOKEN": "ghp_leak",
        "RANDOM_SECRET": "secret-leak",
        "WRITER_INTERNAL_FLAG": "1",
        "DEEPSEEK_API_KEY": "sk-old-ds-leak",
    }
    env_custom = build_dsh_child_env(
        dirty_env,
        dsh_home=tmp_path / "dsh_home",
        use_official=False,
        api_key="sk-custom-only",
    )
    assert env_custom["PATH"] == "/usr/bin"
    assert env_custom["WRITER_CUSTOM_API_KEY"] == "sk-custom-only"
    assert env_custom["DSH_HOME"] == str(tmp_path / "dsh_home")
    assert env_custom["PYTHONIOENCODING"] == "utf-8"
    for forbidden in (
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "GEMINI_API_KEY",
        "AWS_SECRET_ACCESS_KEY",
        "GITHUB_TOKEN",
        "RANDOM_SECRET",
        "WRITER_INTERNAL_FLAG",
        "DEEPSEEK_API_KEY",
    ):
        assert forbidden not in env_custom


def test_dsh_concurrency_lock_returns_chat_turn_in_progress(tmp_path: Path):
    ms = MaterialLibraryService(tmp_path / "m.db")
    ws = WorkspaceService(tmp_path / "w.db", ms)
    runner = DshRunner(ws, tmp_path / "rt")

    async def scenario():
        await runner.acquire_turn_lock("p1", "conv1")
        assert runner.is_turn_in_progress("p1", "conv1") is True
        assert runner.is_turn_in_progress("p1", "conv2") is False

        # Concurrent turn on same conversation raises DshTurnConflictError with CHAT_TURN_IN_PROGRESS
        with pytest.raises(DshTurnConflictError) as exc_info:
            async for _ev in runner.stream_turn(
                project_id="p1",
                conversation_id="conv1",
                user_message="second",
                context=None,
                mcp_url="http://127.0.0.1:8000/mcp",
            ):
                pass
        assert exc_info.value.status_code == 409
        assert exc_info.value.code == "CHAT_TURN_IN_PROGRESS"

        # Different conversation in same project is NOT blocked
        events = []
        async for ev in runner.stream_turn(
            project_id="p1",
            conversation_id="conv2",
            user_message="parallel",
            context=None,
            mcp_url="http://127.0.0.1:8000/mcp",
        ):
            events.append(ev)
        assert any(e.get("type") == "final" for e in events)

        runner.release_turn_lock("p1", "conv1")
        assert runner.is_turn_in_progress("p1", "conv1") is False

    asyncio.run(scenario())
    ms.close_all()


def test_dsh_stderr_drain_no_deadlock_and_idle_timeout_cleanup(tmp_path: Path, monkeypatch):
    """Spawn real Python child scripts simulating >128KB stderr flood and hung process timeout."""
    ms = MaterialLibraryService(tmp_path / "m.db")
    ws = WorkspaceService(tmp_path / "w.db", ms)
    proj = ws.create_project("子进程加固测试").project
    svc = LlmSettingsService(tmp_path / "llm_settings.json")
    svc.update_settings(preset="deepseek", api_key="sk-testsubprocess12345")
    runner = DshRunner(ws, tmp_path / "rt", llm_settings=svc)

    # Helper scripts executed instead of `node bin.js`
    flood_script = tmp_path / "stderr_flood.py"
    flood_script.write_text(
        "import json, sys\n"
        "sys.stdin.read()\n"
        "sys.stderr.write(('E' * 4096 + '\\n') * 40)\n"  # > 160KB stderr!
        "sys.stderr.flush()\n"
        "print(json.dumps({'type': 'final', 'text': 'drained-ok'}), flush=True)\n",
        encoding="utf-8",
    )

    hang_script = tmp_path / "hang_forever.py"
    hang_script.write_text(
        "import sys, time\n"
        "sys.stdin.read()\n"
        "time.sleep(60)\n",
        encoding="utf-8",
    )

    monkeypatch.setenv("WRITER_DSH_LIVE_TEST", "1")
    monkeypatch.setattr(dsh_mod.shutil, "which", lambda name: sys.executable)

    async def run_scenarios():
        # 1. >160KB stderr flood completes cleanly without pipe deadlock
        monkeypatch.setattr(dsh_mod, "_DSH_BIN_JS", flood_script)
        events = []
        async for ev in runner.stream_turn(
            project_id=proj.id,
            conversation_id="conv-flood",
            user_message="hi",
            context=None,
            mcp_url="http://127.0.0.1:8000/mcp",
        ):
            events.append(ev)
        assert any(e.get("type") == "final" and e.get("text") == "drained-ok" for e in events)
        assert runner.is_turn_in_progress(proj.id, "conv-flood") is False

        # 2. Idle timeout kills child process cleanly & removes ephemeral patch
        monkeypatch.setattr(dsh_mod, "_DSH_BIN_JS", hang_script)
        monkeypatch.setenv("WRITER_DSH_IDLE_TIMEOUT_SEC", "0.3")
        monkeypatch.setenv("WRITER_DSH_TOTAL_TIMEOUT_SEC", "2.0")
        timeout_events = []
        async for ev in runner.stream_turn(
            project_id=proj.id,
            conversation_id="conv-hang",
            user_message="hi",
            context=None,
            mcp_url="http://127.0.0.1:8000/mcp",
        ):
            timeout_events.append(ev)
        assert any(e.get("type") == "error" and e.get("code") == "DSH_TIMEOUT" for e in timeout_events)
        assert runner.is_turn_in_progress(proj.id, "conv-hang") is False
        dsh_home = tmp_path / "rt" / "dsh" / proj.id
        assert list(dsh_home.glob("novel-headless.*.yml")) == []

    asyncio.run(run_scenarios())
    ms.close_all()


# ─── 5. Uploads (10MB streaming limit, ext check, UUID cleanup) & import-file-path 403 ─


def test_materials_import_file_path_disabled_and_upload_limits(tmp_path: Path, monkeypatch):
    test_app = FastAPI()
    test_app.include_router(materials_router.router)
    test_app.include_router(styles_router.router)

    with TestClient(test_app) as client:
        # 1. import-file-path disabled by default -> 403 IMPORT_PATH_DISABLED
        r_forbid = client.post(
            "/api/materials/import-file-path",
            json={"filePath": str(tmp_path / "anything.json"), "projectId": "demo-project"},
        )
        assert r_forbid.status_code == 403
        assert r_forbid.json()["code"] == "IMPORT_PATH_DISABLED"

        # 2. WRITER_IMPORT_ALLOWED_DIR enforces containment
        allowed_dir = tmp_path / "allowed"
        allowed_dir.mkdir()
        outside_file = tmp_path / "outside.json"
        outside_file.write_text('{"packageInfo":{"id":"out","name":"out"},"materials":[]}', encoding="utf-8")
        inside_file = allowed_dir / "inside.json"
        inside_file.write_text(
            '{"packageInfo":{"id":"in-lib","name":"in"},"materials":[{"id":"1","type":"word","text":"微光","category":"环境描写"}]}',
            encoding="utf-8",
        )
        monkeypatch.setenv("WRITER_IMPORT_ALLOWED_DIR", str(allowed_dir))

        r_out = client.post(
            "/api/materials/import-file-path",
            json={"filePath": str(outside_file), "projectId": "demo-project"},
        )
        assert r_out.status_code == 403
        assert r_out.json()["code"] == "IMPORT_PATH_DISABLED"

        r_in = client.post(
            "/api/materials/import-file-path",
            json={"filePath": str(inside_file), "projectId": "demo-project"},
        )
        assert r_in.status_code == 200
        assert r_in.json()["id"] == "in-lib"

        # 3. Invalid extension -> 400 UPLOAD_INVALID_TYPE
        r_ext_mat = client.post(
            "/api/materials/import-upload",
            data={"projectId": "demo-project"},
            files={"file": ("evil.exe", b"hello", "application/octet-stream")},
        )
        assert r_ext_mat.status_code == 400
        assert r_ext_mat.json()["code"] == "UPLOAD_INVALID_TYPE"

        r_ext_style = client.post(
            "/api/styles/extract-upload",
            data={"projectId": "demo-project"},
            files={"file": ("sample.pdf", b"%PDF-1.4", "application/pdf")},
        )
        assert r_ext_style.status_code == 400
        assert r_ext_style.json()["code"] == "UPLOAD_INVALID_TYPE"

        # 4. Oversized streaming upload (> 10MB) -> 413 UPLOAD_TOO_LARGE & zero residual files
        # Test with a 12MB payload to verify real default 10MB cap
        oversized = b"a" * (12 * 1024 * 1024)
        r_big_mat = client.post(
            "/api/materials/import-upload",
            data={"projectId": "demo-project"},
            files={"file": ("huge.json", oversized, "application/json")},
        )
        assert r_big_mat.status_code == 413
        assert r_big_mat.json()["code"] == "UPLOAD_TOO_LARGE"

        r_big_style = client.post(
            "/api/styles/extract-upload",
            data={"projectId": "demo-project"},
            files={"file": ("huge.txt", oversized, "text/plain")},
        )
        assert r_big_style.status_code == 413
        assert r_big_style.json()["code"] == "UPLOAD_TOO_LARGE"

        # 5. Valid style upload succeeds & cleans up temp file
        r_ok_style = client.post(
            "/api/styles/extract-upload",
            data={"projectId": "demo-project", "useLlm": "false"},
            files={"file": ("sample.md", SAMPLE_PROSE.encode("utf-8"), "text/markdown")},
        )
        assert r_ok_style.status_code == 200
        assert r_ok_style.json()["exemplarCount"] >= 1

        uploads_dir = deps.runtime_dir() / "uploads"
        if uploads_dir.exists():
            assert list(uploads_dir.iterdir()) == []


# ─── 6. StyleService Crash #1 Fix & Fallback Logging ─────────────────────────


def test_style_service_llm_refinement_and_fallback(tmp_path: Path, caplog):
    # 1. Real LLM returns JSON -> llm_refined without passing invalid response_format or reading resp.content
    fake_json = json.dumps(
        {
            "toneSummary": "冷硬短句、强感官悬疑风",
            "rhythmRules": ["冲突处连续 3 句短句切镜"],
            "emotionRules": ["用指节与呼吸外化情绪"],
            "dialogueRules": ["台词直接交锋"],
            "forbiddenPatterns": ["空气仿佛凝固"],
        },
        ensure_ascii=False,
    )
    fake_llm = _FakeRealLLM(fake_json)
    svc = StyleService(tmp_path / "styles.db", llm=fake_llm)
    prof = svc.extract_profile(name="LLM风格", sample_text=SAMPLE_PROSE, use_llm=True)
    assert prof["voiceConstitution"]["sourceMode"] == "llm_refined"
    assert prof["voiceConstitution"]["toneSummary"] == "冷硬短句、强感官悬疑风"
    assert len(fake_llm.calls) == 1

    # 2. Failing LLM -> logs WARNING and falls back cleanly to deterministic rules
    failing_llm = _FakeRealLLM("", fail=True)
    svc_fail = StyleService(tmp_path / "styles_fail.db", llm=failing_llm)
    with caplog.at_level("WARNING"):
        prof_fail = svc_fail.extract_profile(name="降级风格", sample_text=SAMPLE_PROSE, use_llm=True)
    assert prof_fail["voiceConstitution"]["sourceMode"] == "deterministic"
    assert prof_fail["voiceConstitution"].get("llmFallbackReason") == "llm_error"
    assert any("falling back to deterministic rules" in rec.message for rec in caplog.records)

    svc.close_all()
    svc_fail.close_all()


# ─── 7. SQLite ThreadLocalSQLiteMixin Concurrency & delete_project_links ─────


def test_sqlite_concurrent_access_materials_and_styles(tmp_path: Path):
    ms = MaterialLibraryService(tmp_path / "materials.db")
    ss = StyleService(tmp_path / "styles.db", llm=StubLLMClient())

    # Check PRAGMA settings on both DBs
    for svc in (ms, ss):
        assert str(svc.conn.execute("PRAGMA journal_mode").fetchone()[0]).lower() == "wal"
        assert int(svc.conn.execute("PRAGMA busy_timeout").fetchone()[0]) >= 5000
        assert int(svc.conn.execute("PRAGMA foreign_keys").fetchone()[0]) == 1

    lib = ms.import_text_file("proj-conc", "sample.txt", SAMPLE_PROSE)
    prof = ss.extract_profile(name="并发风", sample_text=SAMPLE_PROSE, project_id="proj-conc", use_llm=False)

    errors: list[Exception] = []

    def worker(i: int):
        try:
            if i % 3 == 0:
                ms.link_project_library(f"proj-{i % 5}", lib.id)
                res = ms.search(MaterialSearchRequest(libraryIds=[lib.id], query="铁皮"))
                assert res.hits
            elif i % 3 == 1:
                hits = ss.retrieve_exemplars(prof["id"], query="审讯室 纸条", limit=2)
                assert hits
            else:
                ss.bind_project_style(f"proj-{i % 5}", prof["id"], enabled=True)
                binding = ss.get_project_binding(f"proj-{i % 5}")
                assert binding is not None
        except Exception as exc:
            errors.append(exc)

    with ThreadPoolExecutor(max_workers=10) as pool:
        list(pool.map(worker, range(60)))

    assert errors == []

    # delete_project_links cleans up materials.db binding for WT-2 cascade delete
    deleted = ms.delete_project_links("proj-conc")
    assert deleted >= 1
    assert ms.list_libraries_for_project("proj-conc") == []

    ms.close_all()
    ss.close_all()


# ─── 8. AI Services Unconfigured Gate & Locked Chapter Guard ─────────────────


def test_ai_services_require_configured_and_locked_chapter_guard(tmp_path: Path, monkeypatch):
    monkeypatch.delenv("WRITER_AGENT_LLM_MODE", raising=False)
    monkeypatch.setattr(llm_mod, "_ensure_dotenv_loaded", lambda: None)

    settings_svc = LlmSettingsService(tmp_path / "llm_settings.json")
    dyn_llm = DynamicLLMClient(settings_svc)

    ms = MaterialLibraryService(tmp_path / "materials.db")
    ws = WorkspaceService(tmp_path / "workspace.db", ms)
    proj = ws.create_project("门禁测试书", genre="悬疑", story_core="核心设定").project
    ch = ws.create_chapter(proj.id, title="第一章", content="正文内容测试。")

    # 1. All 4 WT-1 AI services raise LlmNotConfiguredError when unconfigured in non-stub mode
    diag = DiagnosisService(dyn_llm)
    with pytest.raises(LlmNotConfiguredError):
        diag.diagnose(DiagnoseRequest(projectId=proj.id, chapterId=ch.id, sourceText="他感到非常愤怒。"))

    rev = RevisionService(dyn_llm)
    with pytest.raises(LlmNotConfiguredError):
        rev.revise(ReviseRequest(projectId=proj.id, chapterId=ch.id, sourceText="他感到非常愤怒。"))

    ver = ConsistencyVerifier(ws, dyn_llm)
    with pytest.raises(LlmNotConfiguredError):
        ver.verify_chapter(proj.id, ch.id)

    creation = CreationService(ws, knowledge=None, llm=dyn_llm)  # type: ignore[arg-type]
    with pytest.raises(LlmNotConfiguredError):
        creation.prepare_chapter_draft(GenerateChapterRequest(projectId=proj.id, userGoal="续写"))
    with pytest.raises(LlmNotConfiguredError):
        list(creation.generate_chapter_stream(proj.id, ch.id, "续写"))
    with pytest.raises(LlmNotConfiguredError):
        creation.generate_outline(GenerateOutlineRequest(projectId=proj.id, targetCount=3))

    # 2. Locked chapter cannot be overwritten by generate_chapter (raises ChapterLockedError 409)
    ws.set_chapter_status(proj.id, ch.id, "locked")
    with pytest.raises(ChapterLockedError) as exc_info:
        creation.generate_chapter(
            GenerateChapterRequest(projectId=proj.id, targetChapterId=ch.id, userGoal="覆盖锁章")
        )
    assert exc_info.value.status_code == 409
    assert exc_info.value.code == "CHAPTER_LOCKED"

    ms.close_all()
