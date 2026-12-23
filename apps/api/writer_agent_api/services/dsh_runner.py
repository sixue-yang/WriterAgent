"""DeepSeek Harness (`@deepseek-ai/dsh`) headless runner for WriterAgent.

Invokes `dsh headless --patch ... --json` as an isolated async subprocess with
only `mcp__novel__*` tools enabled, translating DSH JSON events into WriterAgent
SSE events and triggering live workspace refreshes when mutations occur.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import secrets
import shutil
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from .workspace_service import WorkspaceService

logger = logging.getLogger(__name__)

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
    "read_chapter": "读取章节正文与章纲",
    "save_chapter_draft": "保存章节正文草稿",
    "save_chapter_revision": "保存章节去AI味修订稿",
    "get_writing_brief": "装配写前长篇创作记忆",
    "sync_chapter_memory": "同步写后摘要与角色状态",
    "search_materials": "检索网文描写素材库",
    "audit_project_health": "执行非阻塞式作品体检",
    "read_writing_guide": "读取网文写作方法论指南",
    "extract_style_profile": "提取作品风格包",
    "get_style_guide": "读取本书风格锚点与范例",
    "scan_text_deai": "0-Token 风格与 AI 味体检",
    "skill": "按需加载阶段技能",
}

MUTATING_TOOLS: dict[str, str] = {
    "create_project": "project_meta",
    "update_project_meta": "project_meta",
    "upsert_story_spec": "story_asset",
    "upsert_character": "character",
    "upsert_relationship": "relationship",
    "upsert_volume": "volume",
    "upsert_chapter_outline": "chapter_outline",
    "upsert_foreshadow": "foreshadow",
    "save_chapter_draft": "chapter",
    "save_chapter_revision": "chapter",
    "sync_chapter_memory": "character_state",
}

_STRIP_ENV_PREFIXES = (
    "OPENAI_",
    "ANTHROPIC_",
    "LANGCHAIN_",
    "LANGSMITH_",
    "WRITER_",
)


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
    if "chapter" in parsed and isinstance(parsed["chapter"], dict):
        ch = parsed["chapter"]
        return f"《{ch.get('title', '')}》（{ch.get('wordCount', 0)} 字）", parsed
    if "revisionId" in parsed:
        return f"修订已保存（{parsed.get('wordCount', 0)} 字）", parsed
    if "hits" in parsed and isinstance(parsed["hits"], list):
        return f"命中 {len(parsed['hits'])} 条参考素材", parsed
    if "profile" in parsed and isinstance(parsed["profile"], dict):
        prof = parsed["profile"]
        return f"风格包「{prof.get('name', '')}」（{prof.get('exemplarCount', 0)} 段范例）", parsed
    if "deAiScore" in parsed:
        style_part = f" · 贴合 {parsed['styleMatchScore']}" if parsed.get("styleMatchScore") is not None else ""
        return f"去AI分 {parsed['deAiScore']}{style_part} · 热点段 {len(parsed.get('hotspotParagraphs') or [])}", parsed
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
    if "chapter" in parsed and isinstance(parsed["chapter"], dict):
        ch = parsed["chapter"]
        return str(ch.get("id") or ""), str(ch.get("title") or "")
    if "asset" in parsed and isinstance(parsed["asset"], dict):
        a = parsed["asset"]
        return str(a.get("id") or ""), str(a.get("title") or "")
    if "project" in parsed and isinstance(parsed["project"], dict):
        p = parsed["project"]
        return str(p.get("id") or ""), str(p.get("name") or "")
    return "", ""


def _clean_stderr_error(stderr_text: str, rc: int | None) -> str:
    """Extract a readable, stack-free error summary from DSH stderr."""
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
    cleaned = re.sub(r"\bsk-[A-Za-z0-9_-]{8,}", "[REDACTED]", cleaned)
    return cleaned[:240]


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
    ) -> None:
        self._ws = workspace
        self._dsh_root = runtime_root.resolve() / "dsh"
        self._dsh_root.mkdir(parents=True, exist_ok=True)
        self._provider = os.environ.get("WRITER_DSH_PROVIDER", "deepseek-official")
        self._model = os.environ.get("WRITER_DSH_MODEL", "deepseek-chat")
        self._llm_settings = llm_settings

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
        has_key = bool(cfg.get("api_key"))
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

    def _capture_creation_state(self, project_id: str) -> dict[str, Any]:
        proj = self._ws.get_project(project_id)
        assets = self._ws.list_story_assets(project_id)
        wb_parts = [str(a.content or "").strip() for a in assets if a.type == "worldbuilding" and str(a.content or "").strip()]
        worldbuilding = "\n".join(wb_parts)[:350]
        chars = []
        for c in self._ws.list_characters(project_id)[:12]:
            chars.append(
                {
                    "id": str(c.get("id") or ""),
                    "name": str(c.get("name") or "").strip(),
                    "role": str(c.get("storyRole") or "").strip(),
                    "func": str(c.get("primaryFunction") or "").strip()[:60],
                    "goal": str(c.get("externalGoal") or "").strip()[:60],
                }
            )
        vols = [
            {
                "id": str(v.get("id") or ""),
                "title": str(v.get("title") or "").strip()[:60],
                "goal": str(v.get("volumeGoal") or "").strip()[:60],
            }
            for v in self._ws.list_volumes(project_id)[:8]
        ]
        chapters = self._ws.list_chapters(project_id)
        written_cnt = sum(1 for ch in chapters if (ch.word_count or 0) > 0)
        return {
            "name": proj.name,
            "genre": proj.genre,
            "state": proj.state,
            "storyCore": (proj.story_core or "")[:400],
            "worldbuilding": worldbuilding,
            "characters": chars,
            "volumes": vols,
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

    def _prepare_project_home(self, project_id: str) -> Path:
        safe_id = re.sub(r"[^A-Za-z0-9_.-]", "_", project_id or "default")
        home = self._dsh_root / safe_id
        home.mkdir(parents=True, exist_ok=True)
        if _DEFAULT_AGENTS_MD.is_file():
            shutil.copyfile(_DEFAULT_AGENTS_MD, home / "AGENTS.md")
        return home

    def _write_turn_patch(self, target: Path, mcp_url: str, effective_cfg: dict[str, Any] | None = None) -> None:
        cfg = effective_cfg or self._effective_llm_config()
        protocol = str(cfg.get("protocol") or "deepseek-official")
        base_url = str(cfg.get("base_url") or "").strip()
        model = str(cfg.get("model") or self._model).strip() or "deepseek-chat"
        use_official = protocol == "deepseek-official" and _is_official_deepseek_url(base_url)

        provider_key = "deepseek-official" if use_official else "writer-custom"
        template = _DEFAULT_PATCH_TEMPLATE.read_text(encoding="utf-8")
        skills_dir = (_DSH_DIR / "skills").resolve().as_posix()
        content = template.replace("__SKILLS_DIR__", skills_dir)
        content = re.sub(r"(^\s*url:\s*).*$", rf"\g<1>{mcp_url}", content, flags=re.MULTILINE)
        content = re.sub(r"(^\s*provider:\s*).*$", rf"\g<1>{provider_key}", content, flags=re.MULTILINE)
        content = re.sub(r"(^\s*model:\s*).*$", rf"\g<1>{model}", content, flags=re.MULTILINE)

        if not use_official:
            pi_api = "openai-completions" if protocol == "deepseek-official" else protocol
            effective_base = base_url or "https://api.openai.com/v1"
            content += (
                "\n\n# 动态挂载作者配置的自定义 API / 模型\n"
                "- insert:\n"
                "    - id: llm-writer-custom\n"
                "      name: '@deepseek-ai/dsh-llm-pi-ai'\n"
                "      config:\n"
                "        providers:\n"
                "          writer-custom:\n"
                "            apiKeyEnv: WRITER_CUSTOM_API_KEY\n"
                "            displayName: Custom API\n"
                f"            api: {json.dumps(pi_api)}\n"
                f"            baseURL: {json.dumps(effective_base)}\n"
                "            defaultContextWindow: 131072\n"
                "            defaultMaxTokens: 8192\n"
                "            models:\n"
                f"              - id: {json.dumps(model)}\n"
            )
        target.write_text(content, encoding="utf-8")

    def _build_prompt(
        self,
        project_id: str,
        user_message: str,
        context: Any,
        conversation_id: str = "",
    ) -> str:
        lines: list[str] = ["[当前工作区上下文]"]
        try:
            curr_state = self._capture_creation_state(project_id)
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
                for c in curr_state["characters"][:8]:
                    meta = "/".join(x for x in (c["role"], c["func"] or c["goal"]) if x)
                    char_bits.append(f"{c['name']}({meta})" if meta else c["name"])
                lines.append(f"- ③ 核心角色 [已确认 · {len(curr_state['characters'])}人]: " + "、".join(char_bits))
            else:
                lines.append("- ③ 核心角色 [待定]")
            vol_cnt = len(curr_state["volumes"])
            ch_cnt = curr_state["chapterCount"]
            step4_tag = "已确认" if (vol_cnt > 0 or ch_cnt > 0) else "待定"
            vol_titles = "、".join(v["title"] for v in curr_state["volumes"][:3] if v["title"])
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
                pass
        except Exception:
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

        lines.append("")
        lines.append("[作者本轮指令]")
        lines.append(user_message)
        return "\n".join(lines)

    def _workspace_snapshot(self, project_id: str) -> dict[str, Any]:
        snap = self._ws.get_workspace(project_id)
        return snap.model_dump(by_alias=True)

    async def stream_turn(
        self,
        *,
        project_id: str,
        conversation_id: str,
        user_message: str,
        context: Any,
        mcp_url: str,
    ) -> AsyncIterator[dict[str, Any]]:
        """Execute one DSH agent turn and yield normalized SSE event dicts."""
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
        protocol = str(effective_cfg.get("protocol") or "deepseek-official")
        base_url = str(effective_cfg.get("base_url") or "")
        use_official = protocol == "deepseek-official" and _is_official_deepseek_url(base_url)
        if not api_key:
            yield {"type": "error", "error": "未检测到 API Key，请点击右上角「模型与 API」填写并保存后重试。"}
            return

        dsh_home = self._prepare_project_home(project_id)
        nonce = secrets.token_hex(12)
        ephemeral_patch = dsh_home / f"novel-headless.{nonce}.yml"
        self._write_turn_patch(ephemeral_patch, mcp_url, effective_cfg=effective_cfg)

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

        child_env = {
            k: v
            for k, v in os.environ.items()
            if not k.upper().startswith(_STRIP_ENV_PREFIXES)
        }
        child_env["PYTHONIOENCODING"] = "utf-8"
        child_env["DSH_HOME"] = str(dsh_home)
        if use_official:
            child_env["DEEPSEEK_API_KEY"] = api_key
        else:
            child_env["WRITER_CUSTOM_API_KEY"] = api_key

        proc: asyncio.subprocess.Process | None = None
        got_final = False
        last_text_block = ""
        emitted_any_text = False
        tool_call_names: dict[str, str] = {}
        tool_call_args: dict[str, dict[str, Any]] = {}

        try:
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                cwd=str(_DSH_DIR),
                env=child_env,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                limit=4 * 1024 * 1024,
            )
            assert proc.stdin is not None
            assert proc.stdout is not None
            proc.stdin.write(prompt_text.encode("utf-8"))
            await proc.stdin.drain()
            proc.stdin.close()

            while True:
                raw_line = await proc.stdout.readline()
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
                    mutating_kind = MUTATING_TOOLS.get(short_name) if not failed else None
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
                    if mutating_kind:
                        try:
                            yield {
                                "type": "workspace_update",
                                "kind": mutating_kind,
                                "workspace": self._workspace_snapshot(project_id),
                            }
                        except Exception:
                            logger.warning("Failed to build workspace snapshot after %s", short_name, exc_info=True)
                    continue

                if ev_type == "final":
                    got_final = True
                    if ev.get("sessionId"):
                        self._save_dsh_session_id(project_id, conversation_id, str(ev["sessionId"]))
                    try:
                        self._save_last_turn_state(project_id, conversation_id, self._capture_creation_state(project_id))
                    except Exception:
                        pass
                    final_text = str(ev.get("text") or "").strip()
                    if final_text and final_text != last_text_block.strip():
                        prefix = "\n\n" if emitted_any_text else ""
                        yield {"type": "delta", "delta": prefix + final_text}
                    yield {"type": "final", "text": final_text or last_text_block}
                    continue

                if ev_type == "error":
                    msg = str(ev.get("message") or "DeepSeek Harness 执行异常")
                    if dsh_session_id and "session" in msg.lower():
                        self._save_dsh_session_id(project_id, conversation_id, None)
                    yield {"type": "error", "error": msg}
                    return

            stderr_bytes = await proc.stderr.read() if proc.stderr else b""
            rc = await proc.wait()
            if not got_final:
                stderr_text = stderr_bytes.decode("utf-8", errors="replace")
                err_msg = _clean_stderr_error(stderr_text, rc)
                if dsh_session_id and "session" in err_msg.lower():
                    self._save_dsh_session_id(project_id, conversation_id, None)
                yield {"type": "error", "error": err_msg}
        finally:
            if proc is not None and proc.returncode is None:
                try:
                    proc.terminate()
                    await asyncio.wait_for(proc.wait(), timeout=2.0)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass
            ephemeral_patch.unlink(missing_ok=True)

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
                pass
        reply = f"【DSH Stub】已收到你的请求（{len(user_message)} 字），已读取 {summary} 的工作区上下文。"
        yield {"type": "delta", "delta": reply}
        yield {"type": "final", "text": reply}
