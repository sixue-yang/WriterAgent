"""DeepSeek Harness (`@deepseek-ai/dsh`) headless runner for WriterAgent.

Invokes `dsh headless --patch ... --json` as an isolated async subprocess with
only `mcp__novel__*` tools enabled, translating DSH JSON events into WriterAgent
SSE events and triggering live workspace refreshes when mutations occur.
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import os
import re
import secrets
import shutil
import signal
import threading
import time
import urllib.parse
from collections.abc import AsyncIterator, Mapping
from pathlib import Path
from typing import Any

import yaml

from .llm_settings_service import SUPPORTED_PROTOCOLS, sanitize_secret_text
from .workspace_service import WorkspaceService

logger = logging.getLogger(__name__)


class DshTurnConflictError(RuntimeError):
    """Raised when a second turn is started concurrently for the same conversation."""

    status_code: int = 409
    code: str = "CHAT_TURN_IN_PROGRESS"

    def __init__(
        self,
        detail: str = "AI 搭档正在处理上一轮请求，请等待完成或点击“停止”后再发送。",
    ) -> None:
        super().__init__(detail)
        self.detail = detail


class DshSecurityError(ValueError):
    """Raised when DSH runtime parameters fail security validation."""

    status_code: int = 400
    code: str = "DSH_SECURITY_BLOCKED"

    def __init__(self, detail: str, *, code: str = "DSH_SECURITY_BLOCKED") -> None:
        super().__init__(detail)
        self.detail = detail
        self.code = code

_REPO_ROOT = Path(__file__).resolve().parents[4]
_DSH_DIR = _REPO_ROOT / "apps" / "dsh"
_DSH_BIN_JS = _DSH_DIR / "node_modules" / "@deepseek-ai" / "dsh" / "lib" / "bin.js"
_DEFAULT_PATCH_TEMPLATE = _DSH_DIR / "novel-headless.yml"
_DEFAULT_AGENTS_MD = _DSH_DIR / "AGENTS.md"

FRIENDLY_TOOL_TITLES: dict[str, str] = {
    "list_projects": "列出小说项目",
    "create_project": "新建小说项目",
    "get_project_overview": "读取项目设定与目录概览",
    "update_project_meta": "更新书名/题材/故事核",
    "upsert_story_spec": "写入核心设定资产",
    "list_project_assets": "查询项目资产列表",
    "upsert_character": "写入/更新角色卡",
    "upsert_relationship": "写入/更新角色关系",
    "upsert_volume": "写入/更新卷纲",
    "upsert_chapter_outline": "写入/更新章纲",
    "upsert_foreshadow": "写入/更新伏笔",
    "upsert_timeline_event": "写入/更新故事时间线",
    "list_timeline_events": "查询故事时间线",
    "upsert_lore_entry": "写入/更新世界词条",
    "search_lore_entries": "检索世界词条百科",
    "get_effective_character_states": "回溯角色当前有效状态",
    "read_chapter": "读取章节正文与章纲",
    "save_chapter_draft": "保存章节正文草稿",
    "save_chapter_revision": "保存章节去AI味修订稿",
    "patch_chapter_segment": "局部精修章节段落",
    "get_writing_brief": "装配写前长篇创作记忆",
    "sync_chapter_memory": "同步写后摘要与角色状态",
    "search_materials": "检索网文描写素材库",
    "audit_project_health": "执行非阻塞式作品体检",
    "read_writing_guide": "读取网文写作方法论指南",
    "extract_style_profile": "提取作品风格包",
    "get_style_guide": "读取本书风格锚点与范例",
    "scan_text_deai": "0-Token 风格与 AI 味体检",
    "export_project": "导出书稿或设定集",
    "get_writing_params": "读取网文创作参数",
    "update_writing_params": "更新网文创作参数",
    "review_chapter_as_editor": "执行主编四维审稿",
    "extract_materials_from_text": "从标杆原文双提炼素材与风格",
    "skill": "按需加载阶段技能",
}

MUTATING_TOOLS: dict[str, str] = {
    "create_project": "project_meta",
    "update_project_meta": "project_meta",
    "update_writing_params": "project_meta",
    "upsert_story_spec": "story_asset",
    "upsert_character": "character",
    "upsert_relationship": "relationship",
    "upsert_volume": "volume",
    "upsert_chapter_outline": "chapter_outline",
    "upsert_foreshadow": "foreshadow",
    "upsert_timeline_event": "timeline",
    "upsert_lore_entry": "lore",
    "save_chapter_draft": "chapter",
    "save_chapter_revision": "revision",
    "patch_chapter_segment": "revision",
    "sync_chapter_memory": "character_state",
    "extract_materials_from_text": "material_library",
}

TOOL_DOMAINS: dict[str, list[str]] = {
    "create_project": ["project"],
    "update_project_meta": ["project"],
    "update_writing_params": ["project"],
    "upsert_story_spec": ["story_assets"],
    "upsert_character": ["characters"],
    "upsert_relationship": ["relationships"],
    "upsert_volume": ["volumes"],
    "upsert_chapter_outline": ["chapters", "chapter_outlines"],
    "upsert_foreshadow": ["foreshadows"],
    "upsert_timeline_event": ["timeline"],
    "upsert_lore_entry": ["lore"],
    "save_chapter_draft": ["chapters"],
    "save_chapter_revision": ["revisions"],
    "patch_chapter_segment": ["revisions"],
    "sync_chapter_memory": ["character_states", "foreshadows"],
    "extract_materials_from_text": ["materials", "styles"],
}


def build_workspace_update_event(
    short_name: str,
    parsed: dict[str, Any] | None,
    *,
    failed: bool = False,
) -> dict[str, Any] | None:
    """Build a lightweight (<512B typical, <2KB max) SSE workspace_update domain event (AUD-05 / RFC §3.4)."""
    # Special case: save_chapter_draft triggered WORD_COUNT_DROP_GUARD -> created a pending revision
    if short_name == "save_chapter_draft" and parsed and parsed.get("code") == "WORD_COUNT_DROP_GUARD":
        return {
            "type": "workspace_update",
            "kind": "revision",
            "domains": ["revisions"],
            "targetId": str(parsed.get("revisionId") or ""),
            "targetTitle": "",
        }
    if failed:
        return None
    kind = MUTATING_TOOLS.get(short_name)
    base_domains = TOOL_DOMAINS.get(short_name)
    if not kind or not base_domains:
        return None

    domains = list(base_domains)
    if short_name == "patch_chapter_segment":
        if parsed and parsed.get("applied") is True:
            kind = "chapter"
            domains = ["chapters", "revisions"]
        else:
            kind = "revision"
            domains = ["revisions"]
    elif short_name == "save_chapter_revision":
        if parsed and parsed.get("appliedToChapter") is True:
            kind = "chapter"
            domains = ["chapters", "revisions"]
        else:
            kind = "revision"
            domains = ["revisions"]

    target_id, target_title = _extract_tool_target(parsed)
    return {
        "type": "workspace_update",
        "kind": kind,
        "domains": domains,
        "targetId": target_id[:120],
        "targetTitle": target_title[:120],
    }

_CHILD_ENV_ALLOWLIST = frozenset({
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "NODE_OPTIONS",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
})

_STRIP_ENV_PREFIXES = (
    "AWS_",
    "OPENAI_",
    "ANTHROPIC_",
    "GEMINI_",
    "GOOGLE_",
    "DEEPSEEK_",
    "OPENROUTER_",
    "SILICONFLOW_",
    "LANGCHAIN_",
    "LANGSMITH_",
    "WRITER_",
)

_STRIP_ENV_SUFFIXES = (
    "_API_KEY",
    "_TOKEN",
    "_SECRET",
    "_PASSWORD",
)


def _float_env(name: str, default: float, *, minimum: float = 0.05) -> float:
    raw = (os.environ.get(name) or "").strip()
    if not raw:
        return default
    try:
        val = float(raw)
        return val if val >= minimum else default
    except ValueError:
        return default


def _is_loopback_host(host: str) -> bool:
    h = (host or "").strip().lower()
    if h == "localhost":
        return True
    try:
        ip = ipaddress.ip_address(h)
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        return ip.is_loopback
    except ValueError:
        return False


def validate_mcp_url(url: str) -> str:
    """Validate that the internal MCP callback URL is safe (loopback unless explicitly overridden)."""
    raw = (url or "").strip()
    if not raw or any(ch.isspace() or ord(ch) < 32 for ch in raw):
        raise DshSecurityError("无效的内部 MCP 回调地址。", code="MCP_URL_BLOCKED")
    try:
        parsed = urllib.parse.urlparse(raw)
        scheme = (parsed.scheme or "").lower()
        host = (parsed.hostname or "").lower()
        _ = parsed.port
    except Exception as exc:
        raise DshSecurityError("无效的内部 MCP 回调地址。", code="MCP_URL_BLOCKED") from exc

    if scheme not in ("http", "https") or not host or parsed.username or parsed.password:
        raise DshSecurityError("无效的内部 MCP 回调地址。", code="MCP_URL_BLOCKED")

    allow_non_loopback = (os.environ.get("WRITER_MCP_ALLOW_NON_LOOPBACK") or "").strip() == "1"
    if not allow_non_loopback and not _is_loopback_host(host):
        logger.warning("security_guard_triggered guard=mcp_url http_status=400 host=%s", host)
        raise DshSecurityError(
            "MCP 回调地址仅允许本机 loopback 地址（如需放开请显式设置 WRITER_MCP_ALLOW_NON_LOOPBACK=1）。",
            code="MCP_URL_BLOCKED",
        )
    return raw


def resolve_internal_mcp_url(http_request: Any = None) -> str:
    """Resolve trusted internal /mcp URL without trusting the HTTP Host header."""
    env_url = (os.environ.get("WRITER_MCP_URL") or "").strip()
    if env_url:
        return validate_mcp_url(env_url)

    port = 8000
    if http_request is not None:
        scope = getattr(http_request, "scope", None)
        if isinstance(scope, Mapping):
            server = scope.get("server")
            if isinstance(server, (tuple, list)) and len(server) >= 2:
                try:
                    candidate_port = int(server[1])
                    if 1 <= candidate_port <= 65535:
                        port = candidate_port
                except (TypeError, ValueError):
                    pass
    else:
        raw_port = (os.environ.get("WRITER_API_PORT") or "").strip()
        if raw_port.isdigit() and 1 <= int(raw_port) <= 65535:
            port = int(raw_port)
    return f"http://127.0.0.1:{port}/mcp"


def build_dsh_child_env(
    source_env: Mapping[str, str],
    *,
    dsh_home: Path,
    use_official: bool,
    api_key: str,
    key_source: str = "",
) -> dict[str, str]:
    """Construct a minimal, secret-scrubbed environment dict for DSH child processes."""
    child_env: dict[str, str] = {}
    for k, v in source_env.items():
        ku = k.upper()
        if ku not in _CHILD_ENV_ALLOWLIST:
            continue
        if ku.startswith(_STRIP_ENV_PREFIXES) or ku.endswith(_STRIP_ENV_SUFFIXES):
            continue
        child_env[k] = v

    child_env["PYTHONIOENCODING"] = "utf-8"
    child_env["DSH_HOME"] = str(dsh_home)
    if use_official:
        if api_key:
            child_env["DEEPSEEK_API_KEY"] = api_key
    else:
        effective_key = api_key or ("ollama" if key_source == "local" else "")
        if effective_key:
            child_env["WRITER_CUSTOM_API_KEY"] = effective_key
    return child_env


async def _drain_stderr(stream: asyncio.StreamReader | None, max_bytes: int = 65536) -> bytes:
    """Continuously drain child stderr into a bounded head+tail buffer to prevent pipe deadlock."""
    if stream is None:
        return b""
    half = max(1024, max_bytes // 2)
    head = bytearray()
    tail = bytearray()
    truncated = False
    try:
        while True:
            chunk = await stream.read(4096)
            if not chunk:
                break
            if not truncated and len(head) + len(chunk) <= max_bytes:
                head.extend(chunk)
            else:
                if not truncated:
                    truncated = True
                    overflow = bytes(head[half:])
                    del head[half:]
                    tail.extend(overflow)
                tail.extend(chunk)
                if len(tail) > half:
                    del tail[: len(tail) - half]
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.debug("Error while draining DSH stderr", exc_info=True)
    if not truncated:
        return bytes(head)
    return bytes(head) + b"\n...[stderr truncated]...\n" + bytes(tail)


async def _terminate_process_tree(proc: asyncio.subprocess.Process, *, grace_sec: float = 3.0) -> None:
    """Terminate a subprocess and its descendants cleanly across Windows and POSIX, always reaping."""
    if proc.returncode is not None:
        return

    pid = proc.pid
    if os.name != "nt":
        try:
            os.killpg(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        except Exception:
            try:
                proc.terminate()
            except ProcessLookupError:
                pass
        try:
            await asyncio.wait_for(proc.wait(), timeout=grace_sec)
            return
        except asyncio.TimeoutError:
            pass
        try:
            os.killpg(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        except Exception:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
        try:
            await asyncio.wait_for(proc.wait(), timeout=5.0)
        except Exception:
            logger.debug("Wait after SIGKILL timed out or failed for pid=%s", pid, exc_info=True)
        return

    # Windows: attempt graceful terminate first, then force-kill entire process tree via taskkill /F /T
    try:
        proc.terminate()
    except ProcessLookupError:
        return
    except Exception:
        logger.debug("proc.terminate() raised on Windows for pid=%s", pid, exc_info=True)
    try:
        await asyncio.wait_for(proc.wait(), timeout=grace_sec)
        return
    except asyncio.TimeoutError:
        pass

    try:
        killer = await asyncio.create_subprocess_exec(
            "taskkill",
            "/F",
            "/T",
            "/PID",
            str(pid),
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
        )
        await asyncio.wait_for(killer.wait(), timeout=5.0)
    except Exception:
        try:
            proc.kill()
        except ProcessLookupError:
            pass
    try:
        await asyncio.wait_for(proc.wait(), timeout=5.0)
    except Exception:
        logger.debug("Final proc.wait() after taskkill failed for pid=%s", pid, exc_info=True)


def _short_tool_name(raw_name: str) -> str:
    name = (raw_name or "").strip()
    for prefix in ("mcp__novel__", "mcp__writer-agent-novel__"):
        if name.startswith(prefix):
            return name[len(prefix) :]
    return name


def _friendly_title(short_name: str) -> str:
    return FRIENDLY_TOOL_TITLES.get(short_name, f"调用 {short_name}")


def _summarize_tool_result(
    raw: Any,
    short_name: str = "",
    args: dict[str, Any] | None = None,
) -> tuple[str, dict[str, Any] | None]:
    if short_name == "skill":
        skill_name = str((args or {}).get("name") or "").strip()
        if not skill_name and isinstance(raw, str):
            m = re.search(r'"name"\s*:\s*"([^"]+)"', raw)
            if m:
                skill_name = m.group(1)
        return (f"已激活「{skill_name}」" if skill_name else "已加载阶段技能"), None
    parsed: dict[str, Any] | None = None
    if isinstance(raw, dict):
        parsed = raw
    elif isinstance(raw, str):
        text = raw.strip()
        if text:
            try:
                obj = json.loads(text)
                if isinstance(obj, dict):
                    parsed = obj
            except json.JSONDecodeError:
                return text[:120], None
    if not parsed:
        return "完成", None
    if parsed.get("ok") is False and parsed.get("error"):
        return str(parsed["error"])[:140], parsed
    if "character" in parsed and isinstance(parsed["character"], dict):
        c = parsed["character"]
        return f"角色「{c.get('name', '未命名')}」已同步", parsed
    if "relationship" in parsed and isinstance(parsed["relationship"], dict):
        r = parsed["relationship"]
        return f"关系「{r.get('relLabel') or r.get('relType') or '已建立'}」已同步", parsed
    if "volume" in parsed and isinstance(parsed["volume"], dict):
        return f"卷纲「{parsed['volume'].get('title', '')}」已同步", parsed
    if "chapterTitle" in parsed and "outline" in parsed:
        return f"章纲「{parsed.get('chapterTitle', '')}」已同步", parsed
    if "foreshadow" in parsed and isinstance(parsed["foreshadow"], dict):
        return f"伏笔「{parsed['foreshadow'].get('title', '')}」已同步", parsed
    if "timelineEvent" in parsed and isinstance(parsed["timelineEvent"], dict):
        return f"时间线「{parsed['timelineEvent'].get('title', '')}」已同步", parsed
    if "loreEntry" in parsed and isinstance(parsed["loreEntry"], dict):
        return f"词条「{parsed['loreEntry'].get('name', '')}」已同步", parsed
    if "revision" in parsed and isinstance(parsed["revision"], dict):
        rev = parsed["revision"]
        status_label = "已应用" if parsed.get("applied") else "已转待审修订"
        return f"局部精修{status_label}（{rev.get('id', '')}）", parsed
    if "chapter" in parsed and isinstance(parsed["chapter"], dict):
        ch = parsed["chapter"]
        return f"《{ch.get('title', '')}》（{ch.get('wordCount', 0)} 字）", parsed
    if "revisionId" in parsed:
        return f"修订已保存（{parsed.get('wordCount', 0)} 字）", parsed
    if "filename" in parsed and "filePath" in parsed:
        return f"已导出 {parsed['filename']}（{parsed.get('totalChars', 0)} 字）", parsed
    if "hits" in parsed and isinstance(parsed["hits"], list):
        return f"命中 {len(parsed['hits'])} 条参考素材", parsed
    if "profile" in parsed and isinstance(parsed["profile"], dict):
        prof = parsed["profile"]
        return f"风格包「{prof.get('name', '')}」（{prof.get('exemplarCount', 0)} 段范例）", parsed
    if "deAiScore" in parsed:
        style_part = f" · 贴合 {parsed['styleMatchScore']}" if parsed.get("styleMatchScore") is not None else ""
        return f"去AI分 {parsed['deAiScore']}{style_part} · 热点段 {len(parsed.get('hotspotParagraphs') or [])}", parsed
    if "effectiveParams" in parsed and isinstance(parsed["effectiveParams"], dict):
        ep = parsed["effectiveParams"]
        return f"参数已同步（目标 {ep.get('targetWordsPerChapter', 3000)} 字 · {ep.get('povMode', '')} · {ep.get('platformPacing', '')}）", parsed
    if "reviewMode" in parsed:
        rev_obj = parsed.get("review") if isinstance(parsed.get("review"), dict) else None
        if rev_obj is not None:
            return f"主编审稿 {rev_obj.get('overallScore', 0)} 分（{len(rev_obj.get('annotations') or [])} 条批注）", parsed
        return "已完成 0-Token 快速审稿快览", parsed
    if "materialLibrary" in parsed or "styleProfile" in parsed:
        cnt = int(parsed.get("extractedCount") or 0)
        return f"标杆双提炼完成（入库 {cnt} 条素材）", parsed
    if "guide" in parsed:
        return f"已读取《{parsed['guide']}》", parsed
    if "availableGuides" in parsed and isinstance(parsed["availableGuides"], list):
        return f"共 {len(parsed['availableGuides'])} 份写作指南", parsed
    if "brief" in parsed:
        return f"已装配约 {parsed.get('tokenEstimate', 0)} tokens 上下文", parsed
    if "asset" in parsed and isinstance(parsed["asset"], dict):
        return f"已更新「{parsed['asset'].get('title', '')}」", parsed
    if "project" in parsed and isinstance(parsed["project"], dict) and "counts" not in parsed:
        p = parsed["project"]
        parts = [f"《{p.get('name', '')}》"] if p.get("name") else []
        if p.get("genre"):
            parts.append(str(p["genre"]))
        return (f"已同步立项：{' · '.join(parts)}" if parts else "已更新作品信息"), parsed
    if "project" in parsed and isinstance(parsed["project"], dict) and "counts" in parsed:
        cnt = parsed["counts"]
        return (
            f"角色 {cnt.get('characters', 0)} · 章节 {cnt.get('chapters', 0)} · 伏笔 {cnt.get('foreshadows', 0)}",
            parsed,
        )
    if "items" in parsed and isinstance(parsed["items"], list):
        return f"返回 {len(parsed['items'])} 条记录", parsed
    return "执行完成", parsed


def _extract_tool_target(parsed: dict[str, Any] | None) -> tuple[str, str]:
    """Return (target_id, target_title) from a structured MCP tool result."""
    if not parsed:
        return "", ""
    if "character" in parsed and isinstance(parsed["character"], dict):
        c = parsed["character"]
        return str(c.get("id") or ""), str(c.get("name") or "")
    if "relationship" in parsed and isinstance(parsed["relationship"], dict):
        r = parsed["relationship"]
        return str(r.get("id") or ""), str(r.get("relLabel") or r.get("relType") or "")
    if "volume" in parsed and isinstance(parsed["volume"], dict):
        v = parsed["volume"]
        return str(v.get("id") or ""), str(v.get("title") or "")
    if "chapterId" in parsed and "outline" in parsed:
        return str(parsed.get("chapterId") or ""), str(parsed.get("chapterTitle") or "")
    if "foreshadow" in parsed and isinstance(parsed["foreshadow"], dict):
        f = parsed["foreshadow"]
        return str(f.get("id") or ""), str(f.get("title") or "")
    if "timelineEvent" in parsed and isinstance(parsed["timelineEvent"], dict):
        t = parsed["timelineEvent"]
        return str(t.get("id") or ""), str(t.get("title") or "")
    if "loreEntry" in parsed and isinstance(parsed["loreEntry"], dict):
        l = parsed["loreEntry"]
        return str(l.get("id") or ""), str(l.get("name") or "")
    if "revision" in parsed and isinstance(parsed["revision"], dict):
        rev = parsed["revision"]
        ch_obj = parsed.get("chapter") if isinstance(parsed.get("chapter"), dict) else None
        if parsed.get("applied") and ch_obj and ch_obj.get("id"):
            return str(ch_obj.get("id") or ""), str(ch_obj.get("title") or "")
        return str(rev.get("chapterId") or rev.get("id") or ""), ""
    if "chapter" in parsed and isinstance(parsed["chapter"], dict):
        ch = parsed["chapter"]
        return str(ch.get("id") or ""), str(ch.get("title") or "")
    if "revisionId" in parsed:
        return str(parsed.get("chapterId") or parsed.get("revisionId") or ""), ""
    if "asset" in parsed and isinstance(parsed["asset"], dict):
        a = parsed["asset"]
        return str(a.get("id") or ""), str(a.get("title") or "")
    if "project" in parsed and isinstance(parsed["project"], dict):
        p = parsed["project"]
        return str(p.get("id") or ""), str(p.get("name") or "")
    return "", ""


def _clean_stderr_error(stderr_text: str, rc: int | None, secret: str = "") -> str:
    """Extract a readable, stack-free, secret-redacted error summary from DSH stderr."""
    lines = [line.strip() for line in (stderr_text or "").splitlines() if line.strip()]
    meaningful = [
        line
        for line in lines
        if not line.startswith("at ")
        and not line.startswith("Node.js v")
        and not line.startswith("file:///")
    ]
    picked = ""
    for line in meaningful:
        if any(tok in line.lower() for tok in ("error", "enoent", "failed", "cannot", "invalid", "dsh:")):
            picked = line
            break
    if not picked and meaningful:
        picked = meaningful[0]
    if not picked:
        return f"DeepSeek Harness 进程异常退出 (code={rc})"
    cleaned = re.sub(r"file:///[^\s)]+", "[path]", picked)
    return sanitize_secret_text(cleaned, secret)


def _is_official_deepseek_url(base_url: str) -> bool:
    u = (base_url or "").strip().lower().rstrip("/")
    if not u:
        return True
    return u in (
        "https://api.deepseek.com",
        "https://api.deepseek.com/v1",
        "https://api.deepseek.com/anthropic",
    )


def _diff_creation_states(prev: dict[str, Any] | None, curr: dict[str, Any]) -> list[str]:
    """Compare previous turn creation snapshot against current DB truth."""
    if not prev:
        return []
    diffs: list[str] = []
    if prev.get("name") != curr.get("name"):
        diffs.append(f"书名: 「{prev.get('name') or '未命名'}」→「{curr.get('name') or '未命名'}」")
    if prev.get("genre") != curr.get("genre"):
        diffs.append(f"题材: 「{prev.get('genre') or '未定'}」→「{curr.get('genre') or '未定'}」")
    if prev.get("storyCore") != curr.get("storyCore"):
        new_core = str(curr.get("storyCore") or "").strip()
        if new_core:
            diffs.append(f"故事核已手动修改为: 「{new_core[:160]}」")
        else:
            diffs.append("故事核已被作者清空")
    if prev.get("worldbuilding") != curr.get("worldbuilding"):
        new_wb = str(curr.get("worldbuilding") or "").strip()
        if new_wb:
            diffs.append(f"世界观规则已手动修改为: 「{new_wb[:160]}」")
        else:
            diffs.append("世界观规则已被作者清空")

    prev_chars = {str(c.get("id") or c.get("name")): c for c in (prev.get("characters") or []) if isinstance(c, dict)}
    curr_chars = {str(c.get("id") or c.get("name")): c for c in (curr.get("characters") or []) if isinstance(c, dict)}
    for cid, c in curr_chars.items():
        if cid not in prev_chars:
            diffs.append(f"新增角色: 「{c.get('name') or cid}」")
        elif prev_chars[cid] != c:
            diffs.append(f"角色「{c.get('name') or cid}」设定已修改")
    for cid, c in prev_chars.items():
        if cid not in curr_chars:
            diffs.append(f"移除角色: 「{c.get('name') or cid}」")

    if (
        prev.get("volumes") != curr.get("volumes")
        or prev.get("chapterCount") != curr.get("chapterCount")
        or prev.get("chapterTitles") != curr.get("chapterTitles")
    ):
        diffs.append("分卷或章节目录已由作者手动调整")
    return diffs


class DshRunner:
    """Manages DeepSeek Harness subprocess execution and session mapping."""

    def __init__(
        self,
        workspace: WorkspaceService,
        runtime_root: Path,
        llm_settings: Any | None = None,
        feature_flags: Any | None = None,
    ) -> None:
        self._ws = workspace
        self._dsh_root = runtime_root.resolve() / "dsh"
        self._dsh_root.mkdir(parents=True, exist_ok=True)
        self._provider = os.environ.get("WRITER_DSH_PROVIDER", "deepseek-official")
        self._model = os.environ.get("WRITER_DSH_MODEL", "deepseek-chat")
        self._llm_settings = llm_settings
        self._feature_flags = feature_flags
        self._turn_locks: dict[tuple[str, str], asyncio.Lock] = {}
        self._turn_locks_guard = threading.Lock()

    def _turn_key(self, project_id: str, conversation_id: str) -> tuple[str, str]:
        return (str(project_id or ""), str(conversation_id or ""))

    def get_turn_lock(self, project_id: str, conversation_id: str) -> asyncio.Lock:
        key = self._turn_key(project_id, conversation_id)
        with self._turn_locks_guard:
            lock = self._turn_locks.get(key)
            if lock is None:
                lock = asyncio.Lock()
                self._turn_locks[key] = lock
            return lock

    def is_turn_in_progress(self, project_id: str, conversation_id: str) -> bool:
        key = self._turn_key(project_id, conversation_id)
        with self._turn_locks_guard:
            lock = self._turn_locks.get(key)
            return bool(lock is not None and lock.locked())

    def is_turn_active(self, project_id: str, conversation_id: str) -> bool:
        return self.is_turn_in_progress(project_id, conversation_id)

    async def acquire_turn_lock(self, project_id: str, conversation_id: str) -> asyncio.Lock:
        """Non-blocking acquire of the per-conversation turn lock; raises DshTurnConflictError if busy."""
        lock = self.get_turn_lock(project_id, conversation_id)
        if lock.locked():
            raise DshTurnConflictError()
        await lock.acquire()
        return lock

    def release_turn_lock(self, project_id: str, conversation_id: str) -> None:
        """Release the per-conversation turn lock and prune idle entry."""
        key = self._turn_key(project_id, conversation_id)
        with self._turn_locks_guard:
            lock = self._turn_locks.get(key)
            if lock is not None and lock.locked():
                lock.release()
            if lock is not None and not lock.locked():
                self._turn_locks.pop(key, None)

    def _effective_llm_config(self) -> dict[str, Any]:
        if self._llm_settings is not None:
            return dict(self._llm_settings.resolve_effective())
        return {
            "preset": "deepseek",
            "protocol": self._provider if self._provider in ("deepseek-official", "openai-completions", "anthropic-messages", "google-generative-ai") else "deepseek-official",
            "base_url": "",
            "api_key": self._resolve_api_key(),
            "model": self._model,
            "key_source": "env" if self._resolve_api_key() else "none",
        }

    @staticmethod
    def _is_stub_mode() -> bool:
        if os.environ.get("WRITER_DSH_LIVE_TEST") == "1":
            return False
        if os.environ.get("WRITER_DSH_MODE", "").lower() in ("stub", "off", "0"):
            return True
        if os.environ.get("WRITER_AGENT_LLM_MODE", "").lower() in ("stub", "off", "0"):
            return True
        if os.environ.get("PYTEST_CURRENT_TEST"):
            return True
        return False

    @staticmethod
    def _resolve_api_key() -> str:
        from ..llm.config import _ensure_dotenv_loaded

        _ensure_dotenv_loaded()
        direct = (os.environ.get("DEEPSEEK_API_KEY") or "").strip()
        if direct:
            return direct
        for env_name in ("DEEPSEEK_API_KEY_FILE", "WRITER_DSH_API_KEY_FILE"):
            p = (os.environ.get(env_name) or "").strip()
            if p and Path(p).is_file():
                val = Path(p).read_text(encoding="utf-8").strip()
                if val:
                    return val
        return ""

    def status(self) -> dict[str, Any]:
        node_bin = shutil.which("node")
        dsh_ready = bool(node_bin) and _DSH_BIN_JS.is_file() and _DEFAULT_PATCH_TEMPLATE.is_file()
        cfg = self._effective_llm_config()
        has_key = bool(cfg.get("api_key")) or cfg.get("key_source") == "local"
        stub = self._is_stub_mode()
        protocol = str(cfg.get("protocol") or "deepseek-official")
        base_url = str(cfg.get("base_url") or "")
        use_official = protocol == "deepseek-official" and _is_official_deepseek_url(base_url)
        return {
            "engine": "deepseek-harness",
            "mode": "stub" if stub else "live",
            "configured": has_key or stub,
            "dshReady": dsh_ready,
            "provider": "deepseek-official" if use_official else "writer-custom",
            "protocol": protocol,
            "baseUrl": base_url,
            "model": str(cfg.get("model") or self._model),
        }

    def _get_dsh_session_id(self, conversation_id: str) -> str | None:
        if not conversation_id:
            return None
        rt = self._ws.get_runtime_state(conversation_id) or {}
        md = rt.get("metadata") or {}
        sid = md.get("dsh_session_id")
        return str(sid).strip() if sid else None

    def _get_last_turn_state(self, conversation_id: str) -> dict[str, Any] | None:
        if not conversation_id:
            return None
        rt = self._ws.get_runtime_state(conversation_id) or {}
        md = rt.get("metadata") or {}
        st = md.get("last_turn_state")
        return dict(st) if isinstance(st, dict) else None

    def _save_last_turn_state(self, project_id: str, conversation_id: str, state: dict[str, Any]) -> None:
        if not conversation_id:
            return
        try:
            rt = self._ws.get_runtime_state(conversation_id) or {}
            md = dict(rt.get("metadata") or {})
            md["last_turn_state"] = state
            self._ws.upsert_runtime_state(
                conversation_id,
                project_id,
                active_graph="dsh",
                pending_action=None,
                metadata=md,
            )
        except Exception:
            logger.debug("Could not persist last_turn_state", exc_info=True)

    def _capture_creation_state(
        self,
        project_id: str,
        *,
        active_chapter_id: str | None = None,
    ) -> dict[str, Any]:
        proj = self._ws.get_project(project_id)
        assets = self._ws.list_story_assets(project_id)
        wb_parts = [str(a.content or "").strip() for a in assets if a.type == "worldbuilding" and str(a.content or "").strip()]
        worldbuilding = "\n".join(wb_parts)[:350]

        # S-03: Prioritize all protagonists + active chapter outline participants before filling up to 12
        all_chars = self._ws.list_characters(project_id)
        participant_tokens: set[str] = set()
        active_volume_id: str | None = None
        if active_chapter_id:
            try:
                active_ch = self._ws.get_chapter(project_id, active_chapter_id)
                active_volume_id = active_ch.volume_id
            except KeyError:
                active_volume_id = None
            try:
                outline = self._ws.get_chapter_outline(active_chapter_id, project_id=project_id)
                if isinstance(outline, dict):
                    for p in outline.get("participants") or []:
                        tok = str(p or "").strip().lower()
                        if tok:
                            participant_tokens.add(tok)
            except Exception:
                logger.debug("Could not load chapter outline for S-03 priority", exc_info=True)

        prioritized_chars: list[dict[str, Any]] = []
        seen_char_ids: set[str] = set()

        def _append_char(c: dict[str, Any]) -> None:
            cid = str(c.get("id") or "")
            if cid and cid in seen_char_ids:
                return
            if cid:
                seen_char_ids.add(cid)
            prioritized_chars.append(c)

        for c in all_chars:
            if str(c.get("storyRole") or "").strip().lower() == "protagonist":
                _append_char(c)
        if participant_tokens:
            for c in all_chars:
                cid = str(c.get("id") or "").strip().lower()
                cname = str(c.get("name") or "").strip().lower()
                aliases = {str(a or "").strip().lower() for a in (c.get("aliases") or []) if str(a or "").strip()}
                if cid in participant_tokens or cname in participant_tokens or (aliases & participant_tokens):
                    _append_char(c)
        for c in all_chars:
            if len(prioritized_chars) >= 12:
                break
            _append_char(c)

        chars = [
            {
                "id": str(c.get("id") or ""),
                "name": str(c.get("name") or "").strip(),
                "role": str(c.get("storyRole") or "").strip(),
                "func": str(c.get("primaryFunction") or "").strip()[:60],
                "goal": str(c.get("externalGoal") or "").strip()[:60],
            }
            for c in prioritized_chars[:12]
        ]

        # S-03: Prioritize active chapter's volume before filling up to 8
        all_vols = self._ws.list_volumes(project_id)
        prioritized_vols: list[dict[str, Any]] = []
        if active_volume_id:
            for v in all_vols:
                if str(v.get("id") or "") == active_volume_id:
                    prioritized_vols.append(v)
                    break
        seen_vol_ids = {str(v.get("id") or "") for v in prioritized_vols}
        for v in all_vols:
            if len(prioritized_vols) >= 8:
                break
            vid = str(v.get("id") or "")
            if vid not in seen_vol_ids:
                prioritized_vols.append(v)
                seen_vol_ids.add(vid)

        vols = [
            {
                "id": str(v.get("id") or ""),
                "title": str(v.get("title") or "").strip()[:60],
                "goal": str(v.get("volumeGoal") or "").strip()[:60],
                "isActive": bool(active_volume_id and str(v.get("id") or "") == active_volume_id),
            }
            for v in prioritized_vols
        ]
        chapters = self._ws.list_chapters(project_id, include_content=False)
        written_cnt = sum(1 for ch in chapters if (ch.word_count or 0) > 0)
        return {
            "name": proj.name,
            "genre": proj.genre,
            "state": proj.state,
            "storyCore": (proj.story_core or "")[:400],
            "worldbuilding": worldbuilding,
            "characters": chars,
            "totalCharacterCount": len(all_chars),
            "volumes": vols,
            "totalVolumeCount": len(all_vols),
            "chapterCount": len(chapters),
            "chapterTitles": [ch.title for ch in chapters[-5:]],
            "writtenChapterCount": written_cnt,
            "foreshadowCount": len(self._ws.list_foreshadows(project_id)),
        }

    def _save_dsh_session_id(self, project_id: str, conversation_id: str, session_id: str | None) -> None:
        if not conversation_id:
            return
        rt = self._ws.get_runtime_state(conversation_id) or {}
        md = dict(rt.get("metadata") or {})
        if session_id:
            md["dsh_session_id"] = session_id
        else:
            md.pop("dsh_session_id", None)
        self._ws.upsert_runtime_state(
            conversation_id,
            project_id,
            active_graph="dsh",
            pending_action=None,
            metadata=md,
        )

    def reset_session(self, project_id: str, conversation_id: str) -> None:
        self._save_dsh_session_id(project_id, conversation_id, None)

    def _safe_project_dir_name(self, project_id: str) -> str:
        safe_id = re.sub(r"[^A-Za-z0-9_.-]", "_", (project_id or "").strip())
        if not safe_id or safe_id in (".", ".."):
            return "default"
        return safe_id

    def _prepare_project_home(self, project_id: str) -> Path:
        root = self._dsh_root.resolve()
        safe_id = self._safe_project_dir_name(project_id)
        home = (root / safe_id).resolve()
        if not home.is_relative_to(root) or home == root:
            raise DshSecurityError("无效的项目运行目录路径。", code="DSH_SECURITY_BLOCKED")
        home.mkdir(parents=True, exist_ok=True)
        if _DEFAULT_AGENTS_MD.is_file():
            shutil.copyfile(_DEFAULT_AGENTS_MD, home / "AGENTS.md")
        return home

    def cleanup_project_home(self, project_id: str) -> bool:
        """Safely delete ``<dsh_root>/<safe_project_id>`` with strict root containment assertion."""
        safe_id = re.sub(r"[^A-Za-z0-9_.-]", "_", (project_id or "").strip())
        if not safe_id or safe_id in (".", ".."):
            return False
        root = self._dsh_root.resolve()
        target = (root / safe_id).resolve()
        if not target.is_relative_to(root) or target == root:
            logger.warning("Blocked unsafe DSH project home cleanup path for project_id=%s", project_id)
            return False
        if not target.exists():
            return False
        shutil.rmtree(target, ignore_errors=True)
        return not target.exists()

    def _write_turn_patch(self, target: Path, mcp_url: str, effective_cfg: dict[str, Any] | None = None) -> None:
        cfg = effective_cfg or self._effective_llm_config()
        protocol = str(cfg.get("protocol") or "deepseek-official").strip()
        if protocol not in SUPPORTED_PROTOCOLS:
            logger.warning("security_guard_triggered guard=yaml_invalid http_status=400 protocol=%s", protocol)
            raise DshSecurityError(f"不支持的接口协议：{protocol}", code="LLM_PROTOCOL_UNSUPPORTED")

        validated_mcp_url = validate_mcp_url(mcp_url)
        base_url = str(cfg.get("base_url") or "").strip()
        model = str(cfg.get("model") or self._model).strip() or "deepseek-chat"
        use_official = protocol == "deepseek-official" and _is_official_deepseek_url(base_url)

        provider_key = "deepseek-official" if use_official else "writer-custom"
        template_text = _DEFAULT_PATCH_TEMPLATE.read_text(encoding="utf-8")
        # Back-compat safeguard if any custom template still has !!js process.cwd()
        if "!!js" in template_text:
            template_text = re.sub(r"!!js[^\r\n]*", "'__WORKSPACE_ROOT__'", template_text)
        docs = yaml.safe_load(template_text)
        if not isinstance(docs, list):
            raise DshSecurityError("DSH 配置模板格式无效。", code="DSH_SECURITY_BLOCKED")

        skills_dir = (_DSH_DIR / "skills").resolve().as_posix()
        workspace_root = str(_DSH_DIR.resolve())

        for item in docs:
            if not isinstance(item, dict):
                continue
            item_id = item.get("id")
            item_cfg = item.get("config")
            if item_id == "agent-default-model" and isinstance(item_cfg, dict):
                item_cfg["provider"] = provider_key
                item_cfg["model"] = model
            elif item_id == "sandbox-policy" and isinstance(item_cfg, dict):
                if item_cfg.get("workspaceRoot") == "__WORKSPACE_ROOT__":
                    item_cfg["workspaceRoot"] = workspace_root
            elif item_id == "skill-filesystem" and isinstance(item_cfg, dict):
                dirs = item_cfg.get("customSkillDirs")
                if isinstance(dirs, list):
                    item_cfg["customSkillDirs"] = [
                        skills_dir if d == "__SKILLS_DIR__" else d for d in dirs
                    ]
            inserts = item.get("insert")
            if isinstance(inserts, list):
                for entry in inserts:
                    if isinstance(entry, dict) and entry.get("id") == "mcp-novel":
                        ecfg = entry.get("config")
                        if isinstance(ecfg, dict):
                            ecfg["url"] = validated_mcp_url

        if not use_official:
            pi_api = "openai-completions" if protocol == "deepseek-official" else protocol
            effective_base = base_url or "https://api.openai.com/v1"
            docs.append(
                {
                    "insert": [
                        {
                            "id": "llm-writer-custom",
                            "name": "@deepseek-ai/dsh-llm-pi-ai",
                            "config": {
                                "providers": {
                                    "writer-custom": {
                                        "apiKeyEnv": "WRITER_CUSTOM_API_KEY",
                                        "displayName": "Custom API",
                                        "api": pi_api,
                                        "baseURL": effective_base,
                                        "defaultContextWindow": 131072,
                                        "defaultMaxTokens": 8192,
                                        "models": [{"id": model}],
                                    }
                                }
                            },
                        }
                    ]
                }
            )

        rendered = yaml.safe_dump(docs, allow_unicode=True, sort_keys=False)
        target.write_text(rendered, encoding="utf-8")

    def _format_writing_params_block(self, project_id: str, chapter_id: str | None) -> str:
        """Format compact P1 writing_params block (<= 180 tokens) aligned with context_blocks.py (M3-2)."""
        from ..knowledge.context_blocks import _truncate_to_tokens

        try:
            wp_payload = self._ws.get_writing_params(project_id, chapter_id)
        except Exception:
            return ""
        eff = wp_payload.get("effectiveParams") or {}
        if not isinstance(eff, dict):
            return ""

        target_order: int | None = None
        if chapter_id:
            try:
                ch = self._ws.get_chapter(project_id, chapter_id)
                target_order = getattr(ch, "chapter_order", None)
            except Exception:
                target_order = None

        pov_mode = str(eff.get("povMode") or "third_limited")
        pov_char = str(eff.get("povCharacterName") or "").strip()
        pacing = str(eff.get("platformPacing") or "custom")
        target_words = int(eff.get("targetWordsPerChapter") or 3000)
        golden_three = bool(eff.get("goldenThreeChaptersGuard", True))
        pacing_role = str(eff.get("chapterPacingRole") or "regular")
        custom_note = str(eff.get("customStyleNote") or "").strip()

        wp_lines = [
            f"网文参数：目标约{target_words}字｜视角={pov_mode}"
            + (f"({pov_char})" if pov_char else "")
            + f"｜节奏={pacing}"
        ]
        if pov_mode == "third_limited":
            wp_lines.append("视角铁律：①禁切非POV角色不可见场景 ②禁直写非POV角色未言明心理 ③意图仅靠动作表情语气外化")
        if pacing == "qidian_deep":
            wp_lines.append("起点锚点：逻辑自洽与草蛇灰线优先，重世界观细节与伏笔铺陈，禁廉价装逼打脸")
        elif pacing == "fanqie_fast":
            wp_lines.append("番茄锚点：开局300字亮冲突，每800字有小爽点或反转，短段高对白，章尾强钩子")
        elif pacing == "jjwxc_emotion":
            wp_lines.append("晋江锚点：重情感拉扯、微表情与潜台词张力，情绪递进自然")
        if golden_three and (target_order is None or target_order <= 3):
            wp_lines.append("黄金三章：强冲突开篇、人设亮明、章尾必留强追读钩子")
        if pacing_role != "regular":
            wp_lines.append(f"本章定位：{pacing_role}")
        if custom_note:
            wp_lines.append(f"备注：{custom_note[:60]}")
        return _truncate_to_tokens("\n".join(wp_lines), 180)

    def _build_prompt(
        self,
        project_id: str,
        user_message: str,
        context: Any,
        conversation_id: str = "",
    ) -> str:
        lines: list[str] = ["[当前工作区上下文]"]
        chapter_id = getattr(context, "chapter_id", None)
        try:
            curr_state = self._capture_creation_state(project_id, active_chapter_id=chapter_id)
            prev_state = self._get_last_turn_state(conversation_id)
            lines.append(f"- project_id: {project_id}")
            lines.append(f"- 书名: {curr_state['name']}")
            if curr_state["genre"]:
                lines.append(f"- 题材: {curr_state['genre']}")

            lines.append("")
            lines.append("[当前已确认创作进度（右侧画布实时真相源）]")
            step1_done = bool(curr_state["genre"] or curr_state["storyCore"])
            step1_tag = "已确认" if step1_done else "待定"
            core_preview = (curr_state["storyCore"][:280] if curr_state["storyCore"] else "待定")
            lines.append(
                f"- ① 定名与故事核 [{step1_tag}]: 书名《{curr_state['name']}》 · 题材「{curr_state['genre'] or '未定'}」 · 故事核: {core_preview}"
            )
            step2_tag = "已确认" if curr_state["worldbuilding"] else "待定"
            wb_preview = curr_state["worldbuilding"][:240] if curr_state["worldbuilding"] else "待定"
            lines.append(f"- ② 世界观规则 [{step2_tag}]: {wb_preview}")
            if curr_state["characters"]:
                char_bits = []
                for c in curr_state["characters"][:12]:
                    meta = "/".join(x for x in (c["role"], c["func"] or c["goal"]) if x)
                    char_bits.append(f"{c['name']}({meta})" if meta else c["name"])
                total_chars_cnt = int(curr_state.get("totalCharacterCount") or len(curr_state["characters"]))
                lines.append(f"- ③ 核心与活跃角色 [已确认 · {total_chars_cnt}人]: " + "、".join(char_bits))
            else:
                lines.append("- ③ 核心角色 [待定]")
            vol_cnt = int(curr_state.get("totalVolumeCount") or len(curr_state["volumes"]))
            ch_cnt = curr_state["chapterCount"]
            step4_tag = "已确认" if (vol_cnt > 0 or ch_cnt > 0) else "待定"
            vol_titles = "、".join(
                (f"{v['title']}[当前卷]" if v.get("isActive") else v["title"])
                for v in curr_state["volumes"][:4]
                if v["title"]
            )
            lines.append(
                f"- ④ 卷纲与章纲 [{step4_tag}]: {vol_cnt} 卷"
                + (f"（{vol_titles}）" if vol_titles else "")
                + f" · {ch_cnt} 章框架"
            )
            written_cnt = curr_state["writtenChapterCount"]
            step5_tag = "进行中" if written_cnt > 0 else "待定"
            lines.append(f"- ⑤ 正文连载 [{step5_tag}]: 已写正文 {written_cnt} / {ch_cnt} 章")

            diffs = _diff_creation_states(prev_state, curr_state)
            if diffs:
                lines.append("")
                lines.append("[作者刚在右侧画布手动修改了以下设定（最高优先级真相源，后续问答与落盘必须立即继承这些改动）]")
                for item in diffs:
                    lines.append(f"- {item}")

            notes = [a.title for a in self._ws.list_story_assets(project_id) if a.type == "note" and a.title]
            if notes:
                note_summary = "、".join(notes[-2:])[:80]
                lines.append(f"- 已有创作便签: {note_summary}")
            try:
                from ..deps import style_service as _get_style_service

                binding = _get_style_service().get_project_binding(project_id)
                if binding and binding.get("profile"):
                    lines.append(f"- 绑定风格包: {binding['profile'].get('name', '')}")
            except Exception:
                logger.warning("Failed to load project style binding for prompt project_id=%s", project_id, exc_info=True)
        except Exception:
            logger.warning("Failed to capture creation state for prompt project_id=%s", project_id, exc_info=True)
            lines.append(f"- project_id: {project_id}")

        chapter_id = getattr(context, "chapter_id", None)
        if chapter_id:
            try:
                ch = self._ws.get_chapter(project_id, chapter_id)
                lines.append(
                    f"- 当前打开章节: 《{ch.title}》(chapter_id={ch.id}, status={ch.status}, {ch.word_count} 字)"
                )
            except Exception:
                lines.append(f"- 当前打开章节 ID: {chapter_id}")

        selected = (getattr(context, "selected_text", None) or "").strip()
        if selected:
            lines.append(f"- 作者划词选区（{len(selected)} 字）:\n\"\"\"\n{selected[:1200]}\n\"\"\"")

        wp_block = self._format_writing_params_block(project_id, chapter_id)
        if wp_block:
            lines.append("")
            lines.append("[网文创作参数与视角节奏约束（P1 必守）]")
            lines.append(wp_block)

        lines.append("")
        lines.append("[作者本轮指令]")
        lines.append(user_message)
        return "\n".join(lines)

    def _workspace_snapshot(self, project_id: str) -> dict[str, Any]:
        snap = self._ws.get_workspace(project_id, include_chapter_content=False)
        return snap.model_dump(by_alias=True)

    async def stream_turn(
        self,
        *,
        project_id: str,
        conversation_id: str,
        user_message: str,
        context: Any,
        mcp_url: str,
        lock_already_held: bool = False,
    ) -> AsyncIterator[dict[str, Any]]:
        """Execute one DSH agent turn and yield normalized SSE event dicts."""
        acquired_locally = False
        if not lock_already_held:
            await self.acquire_turn_lock(project_id, conversation_id)
            acquired_locally = True

        try:
            if self._is_stub_mode():
                async for ev in self._stream_stub(project_id, user_message, conversation_id=conversation_id):
                    yield ev
                return

            node_bin = shutil.which("node")
            if not node_bin or not _DSH_BIN_JS.is_file():
                yield {"type": "error", "error": "DeepSeek Harness 运行时未就绪，请先在 apps/dsh 执行 npm install。"}
                return

            effective_cfg = self._effective_llm_config()
            api_key = str(effective_cfg.get("api_key") or "").strip()
            key_source = str(effective_cfg.get("key_source") or "none").strip()
            protocol = str(effective_cfg.get("protocol") or "deepseek-official").strip()
            base_url = str(effective_cfg.get("base_url") or "")
            use_official = protocol == "deepseek-official" and _is_official_deepseek_url(base_url)
            if not api_key and key_source != "local":
                yield {
                    "type": "error",
                    "code": "LLM_NOT_CONFIGURED",
                    "error": "尚未配置模型 API Key，请先打开“模型与 API”完成配置后再使用该功能。",
                }
                return

            dsh_home = self._prepare_project_home(project_id)
            nonce = secrets.token_hex(12)
            ephemeral_patch = dsh_home / f"novel-headless.{nonce}.yml"
            try:
                self._write_turn_patch(ephemeral_patch, mcp_url, effective_cfg=effective_cfg)
            except DshSecurityError as exc:
                ephemeral_patch.unlink(missing_ok=True)
                yield {"type": "error", "code": exc.code, "error": exc.detail}
                return

            dsh_session_id = self._get_dsh_session_id(conversation_id)
            prompt_text = self._build_prompt(project_id, user_message, context, conversation_id=conversation_id)

            cmd = [
                node_bin,
                str(_DSH_BIN_JS),
                "headless",
                "--patch",
                str(ephemeral_patch),
                "--json",
            ]
            if dsh_session_id:
                cmd.extend(["--session-id", dsh_session_id])
            cmd.append("-")

            child_env = build_dsh_child_env(
                os.environ,
                dsh_home=dsh_home,
                use_official=use_official,
                api_key=api_key,
                key_source=key_source,
            )

            idle_timeout = _float_env("WRITER_DSH_IDLE_TIMEOUT_SEC", 120.0)
            total_timeout = _float_env("WRITER_DSH_TOTAL_TIMEOUT_SEC", 300.0)
            deadline = time.monotonic() + total_timeout

            proc: asyncio.subprocess.Process | None = None
            stderr_task: asyncio.Task[bytes] | None = None
            got_final = False
            timed_out = False
            last_text_block = ""
            emitted_any_text = False
            tool_call_names: dict[str, str] = {}
            tool_call_args: dict[str, dict[str, Any]] = {}

            try:
                spawn_kwargs: dict[str, Any] = {
                    "cwd": str(_DSH_DIR),
                    "env": child_env,
                    "stdin": asyncio.subprocess.PIPE,
                    "stdout": asyncio.subprocess.PIPE,
                    "stderr": asyncio.subprocess.PIPE,
                    "limit": 4 * 1024 * 1024,
                }
                if os.name != "nt":
                    spawn_kwargs["start_new_session"] = True

                proc = await asyncio.create_subprocess_exec(*cmd, **spawn_kwargs)
                assert proc.stdin is not None
                assert proc.stdout is not None
                # Start draining stderr immediately so >64KB stderr output never deadlocks the pipe
                stderr_task = asyncio.create_task(_drain_stderr(proc.stderr, max_bytes=65536))

                proc.stdin.write(prompt_text.encode("utf-8"))
                await proc.stdin.drain()
                proc.stdin.close()

                while True:
                    remaining_total = deadline - time.monotonic()
                    if remaining_total <= 0:
                        timed_out = True
                        break
                    step_timeout = min(idle_timeout, remaining_total)
                    try:
                        raw_line = await asyncio.wait_for(proc.stdout.readline(), timeout=step_timeout)
                    except asyncio.TimeoutError:
                        timed_out = True
                        break
                    if not raw_line:
                        break
                    line = raw_line.decode("utf-8", errors="replace").strip()
                    if not line:
                        continue
                    try:
                        ev = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(ev, dict):
                        continue

                    ev_type = ev.get("type")
                    if ev_type == "session" and ev.get("sessionId"):
                        self._save_dsh_session_id(project_id, conversation_id, str(ev["sessionId"]))
                        continue

                    if ev_type == "status":
                        yield {"type": "status", "phase": str(ev.get("phase") or "")}
                        continue

                    if ev_type == "thinking":
                        text = str(ev.get("text") or "")
                        if text:
                            yield {"type": "thinking", "text": text}
                        continue

                    if ev_type == "text":
                        text = str(ev.get("text") or "")
                        if text:
                            prefix = "\n\n" if emitted_any_text else ""
                            last_text_block = text
                            emitted_any_text = True
                            yield {"type": "delta", "delta": prefix + text}
                        continue

                    if ev_type == "tool_call":
                        call_id = str(ev.get("callId") or f"call_{secrets.token_hex(6)}")
                        short_name = _short_tool_name(str(ev.get("tool") or ""))
                        args_obj = ev.get("input") if isinstance(ev.get("input"), dict) else {}
                        tool_call_names[call_id] = short_name
                        tool_call_args[call_id] = args_obj
                        yield {
                            "type": "tool_call",
                            "callId": call_id,
                            "tool": short_name,
                            "title": _friendly_title(short_name),
                            "args": args_obj,
                        }
                        continue

                    if ev_type == "tool_result":
                        call_id = str(ev.get("callId") or "")
                        short_name = tool_call_names.get(call_id, "")
                        failed = ev.get("status") == "error"
                        summary, parsed = _summarize_tool_result(
                            ev.get("result"),
                            short_name=short_name,
                            args=tool_call_args.get(call_id),
                        )
                        if parsed and parsed.get("ok") is False:
                            failed = True
                        update_event = build_workspace_update_event(short_name, parsed, failed=failed)
                        mutating_kind = update_event["kind"] if update_event else None
                        target_id, target_title = _extract_tool_target(parsed)
                        yield {
                            "type": "tool_result",
                            "callId": call_id,
                            "tool": short_name,
                            "title": _friendly_title(short_name),
                            "ok": not failed,
                            "summary": summary,
                            "kind": mutating_kind or "",
                            "targetId": target_id,
                            "targetTitle": target_title,
                        }
                        if update_event is not None:
                            yield update_event
                        continue

                    if ev_type == "final":
                        got_final = True
                        if ev.get("sessionId"):
                            self._save_dsh_session_id(project_id, conversation_id, str(ev["sessionId"]))
                        try:
                            self._save_last_turn_state(project_id, conversation_id, self._capture_creation_state(project_id))
                        except Exception:
                            logger.warning(
                                "Failed to save last_turn_state for project_id=%s conversation_id=%s",
                                project_id,
                                conversation_id,
                                exc_info=True,
                            )
                        final_text = str(ev.get("text") or "").strip()
                        if final_text and final_text != last_text_block.strip():
                            prefix = "\n\n" if emitted_any_text else ""
                            yield {"type": "delta", "delta": prefix + final_text}
                        yield {"type": "final", "text": final_text or last_text_block}
                        continue

                    if ev_type == "error":
                        msg = sanitize_secret_text(str(ev.get("message") or "DeepSeek Harness 执行异常"), api_key)
                        if dsh_session_id and "session" in msg.lower():
                            self._save_dsh_session_id(project_id, conversation_id, None)
                        yield {"type": "error", "error": msg}
                        return

                if timed_out:
                    logger.warning(
                        "DSH subprocess timed out project_id=%s conversation_id=%s idle_sec=%.1f total_sec=%.1f",
                        project_id,
                        conversation_id,
                        idle_timeout,
                        total_timeout,
                    )
                    await _terminate_process_tree(proc)
                    yield {
                        "type": "error",
                        "code": "DSH_TIMEOUT",
                        "error": "AI 响应超时已自动中止，请重试或精简本轮指令。",
                    }
                    return

                rc = await proc.wait()
                stderr_bytes = await stderr_task if stderr_task is not None else b""
                if not got_final:
                    stderr_text = stderr_bytes.decode("utf-8", errors="replace")
                    err_msg = _clean_stderr_error(stderr_text, rc, secret=api_key)
                    if dsh_session_id and "session" in err_msg.lower():
                        self._save_dsh_session_id(project_id, conversation_id, None)
                    yield {"type": "error", "error": err_msg}
            finally:
                if proc is not None and proc.returncode is None:
                    try:
                        await _terminate_process_tree(proc)
                    except Exception:
                        logger.warning("Error during DSH subprocess tree cleanup", exc_info=True)
                        try:
                            proc.kill()
                            await proc.wait()
                        except Exception:
                            logger.debug("Fallback proc.kill() failed during cleanup", exc_info=True)
                if stderr_task is not None and not stderr_task.done():
                    stderr_task.cancel()
                    try:
                        await stderr_task
                    except (asyncio.CancelledError, Exception):
                        pass
                ephemeral_patch.unlink(missing_ok=True)
        finally:
            if acquired_locally:
                self.release_turn_lock(project_id, conversation_id)

    async def _stream_stub(
        self,
        project_id: str,
        user_message: str,
        conversation_id: str = "",
    ) -> AsyncIterator[dict[str, Any]]:
        call_id = f"stub-{secrets.token_hex(4)}"
        yield {
            "type": "tool_call",
            "callId": call_id,
            "tool": "get_project_overview",
            "title": FRIENDLY_TOOL_TITLES["get_project_overview"],
            "args": {"project_id": project_id},
        }
        try:
            proj = self._ws.get_project(project_id)
            summary = f"《{proj.name}》（{proj.genre or '未定题材'}）"
        except Exception:
            logger.debug("Stub turn could not load project=%s", project_id, exc_info=True)
            summary = f"项目 {project_id}"
        yield {
            "type": "tool_result",
            "callId": call_id,
            "tool": "get_project_overview",
            "title": FRIENDLY_TOOL_TITLES["get_project_overview"],
            "ok": True,
            "summary": summary,
            "kind": "",
        }
        if conversation_id:
            try:
                self._save_last_turn_state(project_id, conversation_id, self._capture_creation_state(project_id))
            except Exception:
                logger.debug("Stub turn could not persist last_turn_state for project=%s", project_id, exc_info=True)
        reply = f"【DSH Stub】已收到你的请求（{len(user_message)} 字），已读取 {summary} 的工作区上下文。"
        yield {"type": "delta", "delta": reply}
        yield {"type": "final", "text": reply}
