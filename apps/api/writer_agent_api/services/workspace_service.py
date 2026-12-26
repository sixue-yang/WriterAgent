from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ..schemas import (
    AgentRunResponse,
    ChapterResponse,
    ConversationMessageResponse,
    ConversationSummaryResponse,
    DomainError,
    ProjectResponse,
    RevisionRecordResponse,
    StoryAssetResponse,
    WorkspaceContext,
    WorkspaceResponse,
)
from .creation_service import ChapterLockedError
from .material_library_service import MaterialLibraryService

logger = logging.getLogger(__name__)

_UNSET: Any = object()


class WritingParamsInvalidError(DomainError):
    status_code: int = 400
    code: str = "WRITING_PARAMS_INVALID"

    def __init__(self, detail: str = "创作参数设置无效，请检查视角、平台节奏或章节定位选项。") -> None:
        super().__init__(detail)


DEFAULT_WRITING_PARAMS: dict[str, Any] = {
    "targetWordsPerChapter": 3000,
    "povMode": "third_limited",
    "povCharacterName": "",
    "platformPacing": "custom",
    "goldenThreeChaptersGuard": True,
    "customStyleNote": "",
    "chapterPacingRole": "regular",
}

VALID_POV_MODES = frozenset({"first_person", "third_limited", "multi_pov"})
VALID_PLATFORM_PACING = frozenset({"qidian_deep", "fanqie_fast", "jjwxc_emotion", "custom"})
VALID_CHAPTER_PACING_ROLES = frozenset({"regular", "transition", "volume_finale", "book_finale"})

_WRITING_PARAM_KEY_MAP = {
    "target_words_per_chapter": "targetWordsPerChapter",
    "pov_mode": "povMode",
    "pov_character_name": "povCharacterName",
    "platform_pacing": "platformPacing",
    "golden_three_chapters_guard": "goldenThreeChaptersGuard",
    "custom_style_note": "customStyleNote",
    "chapter_pacing_role": "chapterPacingRole",
    "chapter_tag": "chapterPacingRole",
    "chapterTag": "chapterPacingRole",
    "pacing_role": "chapterPacingRole",
    "pacingRole": "chapterPacingRole",
}


def normalize_writing_params(data: dict[str, Any], *, partial: bool = False) -> dict[str, Any]:
    """Validate and normalize writing params payload (raises WritingParamsInvalidError 400 / VALIDATION_ERROR 422)."""
    out: dict[str, Any] = {} if partial else dict(DEFAULT_WRITING_PARAMS)
    for raw_k, raw_v in (data or {}).items():
        key = _WRITING_PARAM_KEY_MAP.get(raw_k, raw_k)
        if key not in DEFAULT_WRITING_PARAMS:
            continue
        if raw_v is None:
            if partial:
                out[key] = None
            continue
        if key == "targetWordsPerChapter":
            try:
                val = int(raw_v)
            except (TypeError, ValueError) as exc:
                raise DomainError("单章目标字数需为 500～15000 之间的整数。", code="VALIDATION_ERROR", status_code=422) from exc
            if val < 500 or val > 15000:
                raise DomainError("单章目标字数需在 500～15000 字之间。", code="VALIDATION_ERROR", status_code=422)
            out[key] = val
        elif key == "povMode":
            s = str(raw_v).strip()
            if s not in VALID_POV_MODES:
                raise WritingParamsInvalidError(f"叙事视角无效：{s}，仅支持 first_person/third_limited/multi_pov。")
            out[key] = s
        elif key == "platformPacing":
            s = str(raw_v).strip()
            if s not in VALID_PLATFORM_PACING:
                raise WritingParamsInvalidError(f"平台节奏无效：{s}，仅支持 qidian_deep/fanqie_fast/jjwxc_emotion/custom。")
            out[key] = s
        elif key == "chapterPacingRole":
            s = str(raw_v).strip()
            if s not in VALID_CHAPTER_PACING_ROLES:
                raise WritingParamsInvalidError(f"章节定位无效：{s}，仅支持 regular/transition/volume_finale/book_finale。")
            out[key] = s
        elif key == "goldenThreeChaptersGuard":
            out[key] = bool(raw_v)
        elif key == "povCharacterName":
            s = str(raw_v).strip()
            if len(s) > 40:
                raise DomainError("主视角角色名不能超过 40 字。", code="VALIDATION_ERROR", status_code=422)
            out[key] = s
        elif key == "customStyleNote":
            s = str(raw_v).strip()
            if len(s) > 200:
                raise DomainError("补充行文备注不能超过 200 字。", code="VALIDATION_ERROR", status_code=422)
            out[key] = s
    return out


def _count_non_ws_chars(text: str | None) -> int:
    return len(re.sub(r"\s+", "", text or ""))


class RelationshipSelfLoopError(DomainError):
    status_code: int = 400
    code: str = "RELATIONSHIP_SELF_LOOP"

    def __init__(self, detail: str = "不能将角色与自己建立关系。") -> None:
        super().__init__(detail)


class RelationshipDuplicateError(DomainError):
    status_code: int = 409
    code: str = "RELATIONSHIP_DUPLICATE"

    def __init__(self, detail: str = "这两位角色之间已存在相同类型的关系，可直接编辑原关系。") -> None:
        super().__init__(detail)


class LoreInvalidCategoryError(DomainError):
    status_code: int = 400
    code: str = "LORE_INVALID_CATEGORY"

    def __init__(
        self,
        detail: str = "词条分类无效，仅支持战力境界、道具宝物、势力宗门、地理场景、世界铁律或其他。",
    ) -> None:
        super().__init__(detail)


VALID_STORY_ROLES = frozenset({"protagonist", "antagonist", "deuteragonist", "supporting", "minor"})
STORY_ROLE_ALIASES = {
    "主角": "protagonist",
    "反派": "antagonist",
    "配角": "supporting",
    "次要": "minor",
}

VALID_FORESHADOW_LAYERS = frozenset({"short", "mid", "long"})
FORESHADOW_LAYER_ALIASES = {
    "短期": "short",
    "短线": "short",
    "中期": "mid",
    "中线": "mid",
    "长期": "long",
    "长线": "long",
}

VALID_FORESHADOW_STATUSES = frozenset({"untriggered", "planted", "advancing", "resolved", "deferred", "abandoned"})
FORESHADOW_STATUS_ALIASES = {
    "未埋": "untriggered",
    "未触发": "untriggered",
    "已埋": "planted",
    "推进中": "advancing",
    "已回收": "resolved",
    "延期": "deferred",
    "废弃": "abandoned",
}

VALID_FORESHADOW_EVENT_ACTIONS = frozenset({"planted", "advancing", "resolved"})
VALID_FORESHADOW_SYNC_STATUSES = frozenset({"pending", "synced", "ignored"})
VALID_REVISION_STATUSES = frozenset({"pending", "applied", "rejected", "rolled_back"})
VALID_REVISION_SCOPES = frozenset({"segment", "chapter"})

VALID_LORE_CATEGORIES = frozenset({"power_system", "item", "faction", "location", "rule", "other"})
LORE_CATEGORY_ALIASES = {
    "战力": "power_system",
    "境界": "power_system",
    "战力境界": "power_system",
    "修为": "power_system",
    "功法": "power_system",
    "道具": "item",
    "宝物": "item",
    "道具宝物": "item",
    "法宝": "item",
    "物品": "item",
    "势力": "faction",
    "宗门": "faction",
    "势力宗门": "faction",
    "组织": "faction",
    "阵营": "faction",
    "地理": "location",
    "场景": "location",
    "地理场景": "location",
    "地点": "location",
    "铁律": "rule",
    "规则": "rule",
    "世界铁律": "rule",
    "世界规则": "rule",
    "其他": "other",
    "其它": "other",
}

DECEASED_STATUS_RE = re.compile(r"死亡|阵亡|已故|身亡|战死|殒命|永久退场|已死")
_LORE_QUERY_TOKEN_RE = re.compile(r"[\u4e00-\u9fffA-Za-z0-9]{2,}")

VALID_CHAPTER_STATUSES = frozenset({"draft", "reviewing", "revised", "locked"})

VALID_STORY_ASSET_TYPES = frozenset({
    "story_core",
    "worldbuilding",
    "outline",
    "character",
    "foreshadow",
    "note",
    "specify",
    "plan",
    "constitution",
})


def normalize_lore_category(value: Any) -> str:
    """Validate and normalize a lore_entries.category value against the 6-item allowlist."""
    raw = str(value or "").strip()
    mapped = LORE_CATEGORY_ALIASES.get(raw, LORE_CATEGORY_ALIASES.get(raw.lower(), raw))
    if mapped in VALID_LORE_CATEGORIES:
        return mapped
    if mapped.lower() in VALID_LORE_CATEGORIES:
        return mapped.lower()
    raise LoreInvalidCategoryError()


def _text_sha256(text: str | None) -> str:
    normalized = (text or "").replace("\r\n", "\n").replace("\r", "\n")
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def normalize_enum_value(
    field: str,
    value: Any,
    allowed: frozenset[str],
    aliases: dict[str, str] | None = None,
) -> str:
    """Validate and normalize an enum value against an allowlist and optional synonyms."""
    raw = str(value or "").strip()
    if aliases:
        raw = aliases.get(raw, aliases.get(raw.lower(), raw))
    if raw in allowed:
        return raw
    if raw.lower() in allowed:
        return raw.lower()
    raise ValueError(f"{field} 取值非法: {value!r}，允许取值: {', '.join(sorted(allowed))}")


def format_updated_label(updated_at: str | None) -> str:
    """Format an ISO timestamp into a human-friendly Chinese relative update label."""
    if not updated_at:
        return "刚刚更新"
    try:
        dt = datetime.fromisoformat(updated_at.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        delta_sec = max(0.0, (datetime.now(timezone.utc) - dt).total_seconds())
        if delta_sec < 60:
            return "刚刚更新"
        if delta_sec < 3600:
            return f"{int(delta_sec // 60)} 分钟前"
        if delta_sec < 86400:
            return f"{int(delta_sec // 3600)} 小时前"
        if delta_sec < 7 * 86400:
            return f"{int(delta_sec // 86400)} 天前"
        return dt.strftime("%Y-%m-%d")
    except Exception:
        return "最近更新"


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def dumps(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False)


def loads(text: str | None, fallback: Any) -> Any:
    if not text:
        return fallback
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return fallback


class _DeferredCommitConnection:
    """连接代理：在外层事务期间把 ``with conn:`` 的提交/回滚变成空操作。

    为什么需要它：本类有 37 处 ``with self.conn:``，每处都会在退出时自行提交。
    草案确认要"多步全或无"，但内层各自提交会让外层事务形同虚设——这正是原
    ``atomic_write`` 不得不改用"整库快照 + 恢复"的原因，而快照会抹掉并发请求
    已提交的数据（实测复现过）。

    代理掉事务边界后，确认期间所有写入累积在同一个隐式事务里，由
    ``atomic_write`` 统一 commit 或 rollback，37 个调用点无需改动。
    """

    def __init__(self, conn: sqlite3.Connection) -> None:
        self._conn = conn

    def __enter__(self) -> sqlite3.Connection:
        return self._conn

    def __exit__(self, exc_type, exc, tb) -> bool:
        return False  # 不提交也不回滚：事务边界由 atomic_write 掌管

    def commit(self) -> None:
        """显式 commit 也要压制——否则单点提交会切断外层事务。"""

    def rollback(self) -> None:
        """回滚同样交给外层，避免内层把整个确认动作提前作废。"""

    def __getattr__(self, name):
        # execute / executescript / cursor 等一律转发给真实连接
        return getattr(self._conn, name)


def camelize(d: dict) -> dict:
    """dict 的 snake_case 键 → camelCase（对齐前端 CharacterCard/Volume/Foreshadow 契约）。"""
    out: dict = {}
    for k, v in d.items():
        seg = k.split('_')
        out[seg[0] + ''.join(s.title() for s in seg[1:])] = v
    return out


DEMO_CHAPTER_CONTENT = '\u6797\u6816\u7ad9\u5728\u65e7\u7535\u53f0\u524d\uff0c\u611f\u89c9\u4e8b\u60c5\u53d8\u5f97\u975e\u5e38\u590d\u6742\u3002\u5979\u5f88\u9707\u60ca\uff0c\u4e5f\u5f88\u5bb3\u6015\uff0c\u56e0\u4e3a\u90a3\u5f20\u7eb8\u6761\u4e0a\u7684\u7b14\u8ff9\u548c\u6c88\u781a\u7684\u4e00\u6a21\u4e00\u6837\u3002\n\n\u6c88\u781a\u6ca1\u6709\u8bf4\u8bdd\u3002\u4ed6\u53ea\u662f\u770b\u7740\u7535\u53f0\u5c4f\u5e55\u4e0a\u8df3\u52a8\u7684\u65e5\u671f\uff0c\u5fc3\u91cc\u6709\u4e00\u79cd\u4e0d\u597d\u7684\u9884\u611f\u3002\n\n\u7a97\u5916\u7684\u96fe\u8d8a\u6765\u8d8a\u5927\uff0c\u6574\u4e2a\u623f\u95f4\u90fd\u663e\u5f97\u5f88\u538b\u6291\u3002\u6797\u6816\u89c9\u5f97\uff0c\u5982\u679c\u7ee7\u7eed\u8c03\u67e5\u4e0b\u53bb\uff0c\u4ed6\u4eec\u53ef\u80fd\u4f1a\u5931\u53bb\u66f4\u591a\u4e1c\u897f\u3002'


class WorkspaceService:
    """SQLite-backed workspace service for the phase-1 workbench."""

    def __init__(self, db_path: Path, material_service: MaterialLibraryService) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._connections = threading.local()
        self._lock = threading.RLock()
        self._conns_lock = threading.Lock()
        self._all_conns: set[sqlite3.Connection] = set()
        self._connections.value = self._new_connection()
        self._demo_seed_ready = False
        self.material_service = material_service
        self._init_schema()
        if os.environ.get("WRITER_AGENT_SEED_DEMO", "0") == "1":
            self.ensure_seed_data()

    def _new_connection(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.db_path, timeout=30)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA busy_timeout = 30000")
        connection.execute("PRAGMA journal_mode = WAL")
        connection.execute("PRAGMA synchronous = NORMAL")
        connection.execute("PRAGMA foreign_keys = ON")
        with self._conns_lock:
            self._all_conns.add(connection)
        return connection

    def close_all(self) -> None:
        """Close all tracked thread-local SQLite connections (Windows test cleanup safety)."""
        with self._conns_lock:
            conns = list(self._all_conns)
            self._all_conns.clear()
        for connection in conns:
            try:
                connection.close()
            except Exception:
                pass
        self._connections = threading.local()

    @property
    def conn(self) -> sqlite3.Connection:
        connection = getattr(self._connections, "value", None)
        if connection is None:
            connection = self._new_connection()
            self._connections.value = connection
        # 外层事务进行中：返回代理，压制内层 with-block 的自行提交
        deferred = getattr(self._connections, "deferred", None)
        if deferred is not None:
            return deferred
        return connection

    @property
    def _raw_conn(self) -> sqlite3.Connection:
        """绕过延迟提交代理的真实连接（仅事务管理自身使用）。"""
        connection = getattr(self._connections, "value", None)
        if connection is None:
            connection = self._new_connection()
            self._connections.value = connection
        return connection

    @contextmanager
    def atomic_write(self):
        """真正的多步事务：全部成功才提交，任一失败整体回滚。

        实现要点（2026-07-28 重写）：
        - 用 ``BEGIN IMMEDIATE`` 开写事务，失败 ``ROLLBACK``，成功 ``COMMIT``。
        - 期间 ``self.conn`` 返回 ``_DeferredCommitConnection`` 代理，压制 37 处
          ``with self.conn:`` 的自行提交——否则内层提交会让本事务形同虚设。

        取代的旧实现是"整库 backup 到内存 → 失败整库 restore"，它会连并发请求
        已提交的数据一起抹掉（实测：A 失败恢复后，已向用户报告成功的 B 落盘为空）。
        真事务只回滚本次的写入，不触碰其他连接的数据。

        注意：只回滚 SQLite 主库。``material_service`` 是独立库，不在本事务内。
        """
        with self._lock:
            raw = self._raw_conn
            if getattr(self._connections, "deferred", None) is not None:
                # 已在事务中（嵌套调用）：直接复用外层事务，不重复开启
                yield
                return
            raw.execute("BEGIN IMMEDIATE")
            self._connections.deferred = _DeferredCommitConnection(raw)
            try:
                yield
            except Exception:
                self._connections.deferred = None
                raw.rollback()
                raise
            else:
                self._connections.deferred = None
                raw.commit()

    def _init_schema(self) -> None:
        self.conn.executescript(
            """
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                genre TEXT NOT NULL DEFAULT '',
                state TEXT NOT NULL DEFAULT '',
                story_core TEXT NOT NULL DEFAULT '',
                intake_status TEXT NOT NULL DEFAULT 'not_started',
                intake_data TEXT NOT NULL DEFAULT '{}',
                current_phase TEXT,
                phase_updated_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chapters (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                title TEXT NOT NULL,
                chapter_order INTEGER NOT NULL DEFAULT 0,
                content TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'draft',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS story_assets (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                type TEXT NOT NULL,
                title TEXT NOT NULL,
                content TEXT NOT NULL DEFAULT '',
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS project_material_libraries (
                project_id TEXT NOT NULL,
                library_id TEXT NOT NULL,
                purpose TEXT NOT NULL DEFAULT 'fusion',
                created_at TEXT NOT NULL,
                PRIMARY KEY(project_id, library_id),
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS workspace_contexts (
                project_id TEXT PRIMARY KEY,
                chapter_id TEXT,
                active_panel TEXT NOT NULL DEFAULT 'dashboard',
                conversation_id TEXT,
                selected_text TEXT,
                selected_paragraph_ids TEXT NOT NULL DEFAULT '[]',
                active_material_library_ids TEXT NOT NULL DEFAULT '[]',
                active_agent_run_id TEXT,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS conversations (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                project_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                metadata TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS agent_runs (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                chapter_id TEXT,
                kind TEXT NOT NULL,
                status TEXT NOT NULL,
                goal TEXT NOT NULL DEFAULT '',
                context_snapshot TEXT NOT NULL DEFAULT '{}',
                input_payload TEXT NOT NULL DEFAULT '{}',
                result_payload TEXT NOT NULL DEFAULT '{}',
                result_summary TEXT NOT NULL DEFAULT '',
                error TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS diagnoses (
                id TEXT PRIMARY KEY,
                run_id TEXT NOT NULL,
                project_id TEXT NOT NULL,
                chapter_id TEXT,
                source_text TEXT NOT NULL,
                result_payload TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY(run_id) REFERENCES agent_runs(id) ON DELETE CASCADE,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS retrieval_runs (
                id TEXT PRIMARY KEY,
                run_id TEXT NOT NULL,
                project_id TEXT NOT NULL,
                chapter_id TEXT,
                query TEXT NOT NULL DEFAULT '',
                library_ids TEXT NOT NULL DEFAULT '[]',
                result_payload TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY(run_id) REFERENCES agent_runs(id) ON DELETE CASCADE,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS revisions (
                id TEXT PRIMARY KEY,
                run_id TEXT NOT NULL,
                project_id TEXT NOT NULL,
                chapter_id TEXT,
                source_text TEXT NOT NULL,
                revised_text TEXT NOT NULL,
                change_summary TEXT NOT NULL DEFAULT '[]',
                used_material_ids TEXT NOT NULL DEFAULT '[]',
                risk_warnings TEXT NOT NULL DEFAULT '[]',
                diagnosis_payload TEXT NOT NULL DEFAULT '{}',
                retrieval_payload TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                FOREIGN KEY(run_id) REFERENCES agent_runs(id) ON DELETE CASCADE,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );

            -- ─── 里程碑 3 L4 滚动记忆：章节摘要 ──────────────────────
            CREATE TABLE IF NOT EXISTS chapter_summaries (
                chapter_id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                summary TEXT NOT NULL,
                key_events TEXT,
                characters_present TEXT,
                foreshadowing_progress TEXT,
                token_count INTEGER DEFAULT 0,
                source_text_length INTEGER DEFAULT 0,
                source TEXT NOT NULL DEFAULT 'auto',
                content_hash TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_chapter_summaries_project
                ON chapter_summaries(project_id);

            -- ─── 里程碑 4：伏笔事件流（提取落库，一致性检查消费） ────
            CREATE TABLE IF NOT EXISTS foreshadowing_events (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                chapter_id TEXT NOT NULL,
                chapter_order INTEGER,
                action TEXT NOT NULL,
                description TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_foreshadow_events_project
                ON foreshadowing_events(project_id);

            -- ─── 里程碑 5-2：资产层级化 ──────────────────────────
            -- 卷（组织章的容器 + 卷级蓝图）
            CREATE TABLE IF NOT EXISTS volumes (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                volume_order INTEGER NOT NULL DEFAULT 1,
                title TEXT NOT NULL DEFAULT '',
                volume_function TEXT NOT NULL DEFAULT '',
                start_state TEXT NOT NULL DEFAULT '',
                volume_goal TEXT NOT NULL DEFAULT '',
                volume_obstacle TEXT NOT NULL DEFAULT '',
                climax_payoff TEXT NOT NULL DEFAULT '',
                volume_end_change TEXT NOT NULL DEFAULT '',
                emotion_curve TEXT NOT NULL DEFAULT '[]',
                arc_changes TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_volumes_project ON volumes(project_id);

            -- 章纲（与 chapter 1:1，写正文前的章级蓝图）
            CREATE TABLE IF NOT EXISTS chapter_outlines (
                chapter_id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                chapter_function TEXT NOT NULL DEFAULT '',
                protagonist_goal TEXT NOT NULL DEFAULT '',
                external_obstacle TEXT NOT NULL DEFAULT '',
                internal_obstacle TEXT NOT NULL DEFAULT '',
                scene_sequence TEXT NOT NULL DEFAULT '[]',
                info_release TEXT NOT NULL DEFAULT '[]',
                payoff_beat TEXT NOT NULL DEFAULT '',
                foreshadow_actions TEXT NOT NULL DEFAULT '[]',
                chapter_end_hook TEXT NOT NULL DEFAULT '',
                state_change TEXT NOT NULL DEFAULT '',
                participants TEXT NOT NULL DEFAULT '[]',
                status TEXT NOT NULL DEFAULT 'draft',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(chapter_id) REFERENCES chapters(id) ON DELETE CASCADE,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_chapter_outlines_project ON chapter_outlines(project_id);

            -- 角色卡（强结构，老 character 资产迁移过来）
            CREATE TABLE IF NOT EXISTS characters (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                name TEXT NOT NULL,
                aliases TEXT NOT NULL DEFAULT '[]',
                story_role TEXT NOT NULL DEFAULT 'supporting',
                faction TEXT NOT NULL DEFAULT '',
                primary_function TEXT NOT NULL DEFAULT '',
                secondary_function TEXT NOT NULL DEFAULT '',
                entry_necessity TEXT NOT NULL DEFAULT '',
                external_goal TEXT NOT NULL DEFAULT '',
                internal_gap TEXT NOT NULL DEFAULT '',
                fear_loss TEXT NOT NULL DEFAULT '',
                false_belief TEXT NOT NULL DEFAULT '',
                true_need TEXT NOT NULL DEFAULT '',
                default_strategy TEXT NOT NULL DEFAULT '',
                decision_bias TEXT NOT NULL DEFAULT '',
                bottom_line TEXT NOT NULL DEFAULT '',
                breakdown_trigger TEXT NOT NULL DEFAULT '',
                pressure_default TEXT NOT NULL DEFAULT '',
                arc_start TEXT NOT NULL DEFAULT '',
                arc_vol1 TEXT NOT NULL DEFAULT '',
                arc_mid TEXT NOT NULL DEFAULT '',
                arc_end TEXT NOT NULL DEFAULT '',
                world_rule_refs TEXT NOT NULL DEFAULT '[]',
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_characters_project ON characters(project_id);

            -- 角色关系（4 维张力：利益/情感/权力/信息）
            CREATE TABLE IF NOT EXISTS character_relationships (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                character_id_a TEXT NOT NULL,
                character_id_b TEXT NOT NULL,
                rel_type TEXT NOT NULL DEFAULT 'other',
                rel_label TEXT NOT NULL DEFAULT '',
                interest TEXT NOT NULL DEFAULT '',
                emotion TEXT NOT NULL DEFAULT '',
                power TEXT NOT NULL DEFAULT '',
                information TEXT NOT NULL DEFAULT '',
                strength INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'active',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_relationships_project ON character_relationships(project_id);

            -- 每章角色状态（动态演进，写后由 extract 回写）
            CREATE TABLE IF NOT EXISTS character_states (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                character_id TEXT NOT NULL,
                chapter_id TEXT NOT NULL,
                current_identity TEXT NOT NULL DEFAULT '',
                current_goal TEXT NOT NULL DEFAULT '',
                current_resource TEXT NOT NULL DEFAULT '',
                current_relationship_change TEXT NOT NULL DEFAULT '',
                current_public_image TEXT NOT NULL DEFAULT '',
                current_secret TEXT NOT NULL DEFAULT '',
                last_major_change_chapter TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(character_id, chapter_id)
            );
            CREATE INDEX IF NOT EXISTS idx_char_states_chapter ON character_states(chapter_id);

            -- 伏笔主表（作者/AI 维护；foreshadowing_events 仍是提取事件流）
            CREATE TABLE IF NOT EXISTS foreshadows (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                code TEXT NOT NULL DEFAULT '',
                layer TEXT NOT NULL DEFAULT 'mid',
                foreshadow_type TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL DEFAULT '',
                surface_trace TEXT NOT NULL DEFAULT '',
                true_pointer TEXT NOT NULL DEFAULT '',
                misdirection TEXT NOT NULL DEFAULT '',
                bound_characters TEXT NOT NULL DEFAULT '[]',
                bound_world_rule TEXT NOT NULL DEFAULT '',
                resolve_target_emotion TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'untriggered',
                planted_chapter_id TEXT,
                advance_nodes TEXT NOT NULL DEFAULT '[]',
                target_resolve_chapter_id TEXT,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_foreshadows_project ON foreshadows(project_id, status);

            -- ─── 架构重构（2026-07-07）：阶段真相源 + 草案 + 恢复协议 ──
            -- 阶段流转审计（§20.2）
            CREATE TABLE IF NOT EXISTS phase_history (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                from_phase TEXT,
                to_phase TEXT NOT NULL,
                triggered_by TEXT NOT NULL,
                trigger_payload TEXT NOT NULL DEFAULT '{}',
                advanced_at TEXT NOT NULL,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_phase_history_project
                ON phase_history(project_id, advanced_at);

            -- 阶段草案（§20.3）：未确认的中间产物，确认后才写正式资产
            CREATE TABLE IF NOT EXISTS project_drafts (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                conversation_id TEXT,
                phase TEXT NOT NULL,
                title TEXT NOT NULL,
                summary TEXT NOT NULL DEFAULT '',
                draft_data TEXT NOT NULL,
                write_plan TEXT NOT NULL DEFAULT '[]',
                status TEXT NOT NULL,
                version INTEGER NOT NULL DEFAULT 1,
                parent_draft_id TEXT,
                revision_prompt TEXT NOT NULL DEFAULT '',
                created_by TEXT NOT NULL DEFAULT 'agent',
                created_at TEXT NOT NULL,
                confirmed_at TEXT,
                rejected_at TEXT,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
                FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE SET NULL,
                FOREIGN KEY(parent_draft_id) REFERENCES project_drafts(id) ON DELETE SET NULL
            );
            CREATE INDEX IF NOT EXISTS idx_project_drafts_project
                ON project_drafts(project_id, phase, status);

            -- 会话运行时恢复状态（§20.4）：pending_action 持久化，刷新/重启不丢
            CREATE TABLE IF NOT EXISTS conversation_runtime_states (
                conversation_id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL,
                active_graph TEXT NOT NULL,
                pending_action TEXT NOT NULL DEFAULT 'null',
                checkpoint_ref TEXT,
                metadata TEXT NOT NULL DEFAULT '{}',
                updated_at TEXT NOT NULL,
                FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
                FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
            );
            """
        )
        self.conn.commit()
        self._migrate_v2()
        self._migrate_v3()
        self._migrate_v4()
        self._migrate_v5()
        self._migrate_v6()

    def _migrate_v2(self) -> None:
        """里程碑 5-2 幂等迁移：给 story_assets / chapters 加列（层级化）。

        SQLite 的 ALTER TABLE ADD COLUMN 不支持 IF NOT EXISTS，故用 PRAGMA
        table_info 探测列是否已存在；重复执行安全。
        """
        def _has_column(table: str, column: str) -> bool:
            cols = self.conn.execute(f"PRAGMA table_info({table})").fetchall()
            return any(c["name"] == column for c in cols)

        with self._lock:
            # 1) story_assets 扩列：subtype / parent_id / structured_data
            if not _has_column("story_assets", "subtype"):
                self.conn.execute("ALTER TABLE story_assets ADD COLUMN subtype TEXT NOT NULL DEFAULT ''")
            if not _has_column("story_assets", "parent_id"):
                self.conn.execute("ALTER TABLE story_assets ADD COLUMN parent_id TEXT")
            if not _has_column("story_assets", "structured_data"):
                self.conn.execute("ALTER TABLE story_assets ADD COLUMN structured_data TEXT NOT NULL DEFAULT '{}'")
            # 2) chapters 加 volume_id（老数据 NULL = 未分卷）
            if not _has_column("chapters", "volume_id"):
                self.conn.execute("ALTER TABLE chapters ADD COLUMN volume_id TEXT")
            # 3) chapter_outlines 加 participants（spike-B：章级出场角色，正文装配用）
            if not _has_column("chapter_outlines", "participants"):
                self.conn.execute(
                    "ALTER TABLE chapter_outlines ADD COLUMN participants TEXT NOT NULL DEFAULT '[]'"
                )
            self.conn.commit()
            # 3) 老 character / foreshadow 资产迁到新表（幂等：按 name/title 查重）
            self._migrate_v2_assets()

    def _migrate_v2_assets(self) -> None:
        """老的 character / foreshadow story_assets 迁到新表（首次启动一次性）。

        保守策略：content 自由文本整体塞等价字段，不丢原文；按 name/title 查重防重跑。
        迁移后保留老 story_assets 行不动（双写期，RealKnowledgeStore 老装配路径仍可用）。
        """
        timestamp = now_iso()
        # character → characters（content 塞 internal_gap + arc_start 兜底）
        char_rows = self.conn.execute(
            "SELECT id, project_id, title, content FROM story_assets WHERE type = 'character'"
        ).fetchall()
        for r in char_rows:
            exists = self.conn.execute(
                "SELECT 1 FROM characters WHERE project_id = ? AND name = ?",
                (r["project_id"], r["title"]),
            ).fetchone()
            if exists:
                continue
            char_id = f"char-{uuid.uuid4().hex[:10]}"
            self.conn.execute(
                """INSERT INTO characters (id, project_id, name, story_role, internal_gap,
                   arc_start, sort_order, created_at, updated_at)
                   VALUES (?, ?, ?, 'supporting', ?, ?, 0, ?, ?)""",
                (char_id, r["project_id"], r["title"], r["content"] or "", r["content"] or "", timestamp, timestamp),
            )
        # foreshadow → foreshadows（标题 "F-014 纸条笔迹" 拆 code + title）
        fore_rows = self.conn.execute(
            "SELECT id, project_id, title, content FROM story_assets WHERE type = 'foreshadow'"
        ).fetchall()
        for r in fore_rows:
            code = ""
            title = r["title"] or ""
            if " " in title:
                head, rest = title.split(" ", 1)
                if head.startswith("F-"):
                    code, title = head, rest
            exists = self.conn.execute(
                "SELECT 1 FROM foreshadows WHERE project_id = ? AND title = ?",
                (r["project_id"], title or r["title"]),
            ).fetchone()
            if exists:
                continue
            f_id = f"fore-{uuid.uuid4().hex[:10]}"
            self.conn.execute(
                """INSERT INTO foreshadows (id, project_id, code, title, surface_trace, status,
                   sort_order, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, 'planted', 0, ?, ?)""",
                (f_id, r["project_id"], code, title or r["title"], r["content"] or "", timestamp, timestamp),
            )
        self.conn.commit()

    def _migrate_v3(self) -> None:
        """架构重构迁移（2026-07-07）：给老 projects 表补 intake/phase 4 列。

        SQLite ALTER TABLE ADD COLUMN 不支持 IF NOT EXISTS，用 PRAGMA table_info 探测；
        重复执行安全。新库 projects 建表已含这些列，此处只对老库补齐。
        """
        def _has_column(table: str, column: str) -> bool:
            cols = self.conn.execute(f"PRAGMA table_info({table})").fetchall()
            return any(c["name"] == column for c in cols)

        with self._lock:
            if not _has_column("projects", "intake_status"):
                self.conn.execute(
                    "ALTER TABLE projects ADD COLUMN intake_status TEXT NOT NULL DEFAULT 'not_started'"
                )
            if not _has_column("projects", "intake_data"):
                self.conn.execute(
                    "ALTER TABLE projects ADD COLUMN intake_data TEXT NOT NULL DEFAULT '{}'"
                )
            if not _has_column("projects", "current_phase"):
                self.conn.execute("ALTER TABLE projects ADD COLUMN current_phase TEXT")
            if not _has_column("projects", "phase_updated_at"):
                self.conn.execute("ALTER TABLE projects ADD COLUMN phase_updated_at TEXT")
            self.conn.commit()

    def _migrate_v4(self) -> None:
        """v1.1 幂等迁移：chapter_summaries 扩列 source/content_hash + messages 倒序分页索引。"""
        def _has_column(table: str, column: str) -> bool:
            cols = self.conn.execute(f"PRAGMA table_info({table})").fetchall()
            return any(c["name"] == column for c in cols)

        with self._lock:
            if not _has_column("chapter_summaries", "source"):
                self.conn.execute(
                    "ALTER TABLE chapter_summaries ADD COLUMN source TEXT NOT NULL DEFAULT 'auto'"
                )
            if not _has_column("chapter_summaries", "content_hash"):
                self.conn.execute(
                    "ALTER TABLE chapter_summaries ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''"
                )
            self.conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_messages_project_conv_created "
                "ON messages(project_id, conversation_id, created_at DESC)"
            )
            self.conn.commit()

    def _migrate_v5(self) -> None:
        """v1.2 幂等迁移（RFC v1.1.0 §2）：
        - 新建 timeline_events、lore_entries、lore_entries_fts(trigram) 表与索引；
        - 扩列 character_states(current_location, current_status, is_flashback)、
          foreshadows(actual_resolve_chapter_id)、
          foreshadowing_events(foreshadow_id, sync_status)、
          revisions(status DEFAULT 'applied', scope, before_snapshot, base_content_hash,
                    applied_content_hash, source_engine, anchor_meta, updated_at)；
        - 补齐多会话、角色状态、伏笔同步、修订分页索引；
        - 校验 lore_entries_fts 行数一致性并在失步时全量重建。
        """
        def _has_column(table: str, column: str) -> bool:
            cols = self.conn.execute(f"PRAGMA table_info({table})").fetchall()
            return any(c["name"] == column for c in cols)

        with self._lock:
            self.conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS timeline_events (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL,
                    story_time TEXT NOT NULL DEFAULT '',
                    chapter_id TEXT,
                    chapter_order INTEGER,
                    title TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    participants TEXT NOT NULL DEFAULT '[]',
                    impact TEXT NOT NULL DEFAULT '',
                    sort_order INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_timeline_project_order
                    ON timeline_events(project_id, chapter_order ASC, sort_order ASC, created_at ASC);

                CREATE TABLE IF NOT EXISTS lore_entries (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL,
                    category TEXT NOT NULL DEFAULT 'other',
                    name TEXT NOT NULL,
                    aliases TEXT NOT NULL DEFAULT '[]',
                    summary TEXT NOT NULL DEFAULT '',
                    detail TEXT NOT NULL DEFAULT '',
                    is_core_rule INTEGER NOT NULL DEFAULT 0,
                    tags TEXT NOT NULL DEFAULT '[]',
                    sort_order INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_lore_project_cat_core
                    ON lore_entries(project_id, is_core_rule DESC, category, sort_order ASC);

                CREATE VIRTUAL TABLE IF NOT EXISTS lore_entries_fts USING fts5(
                    entry_id UNINDEXED,
                    project_id UNINDEXED,
                    category UNINDEXED,
                    name,
                    aliases_text,
                    summary,
                    detail,
                    tags_text,
                    tokenize='trigram'
                );
                """
            )

            # character_states 扩列（保留 current_identity，补齐位置/状态/闪回隔离）
            if not _has_column("character_states", "current_location"):
                self.conn.execute(
                    "ALTER TABLE character_states ADD COLUMN current_location TEXT NOT NULL DEFAULT ''"
                )
            if not _has_column("character_states", "current_status"):
                self.conn.execute(
                    "ALTER TABLE character_states ADD COLUMN current_status TEXT NOT NULL DEFAULT ''"
                )
            if not _has_column("character_states", "is_flashback"):
                self.conn.execute(
                    "ALTER TABLE character_states ADD COLUMN is_flashback INTEGER NOT NULL DEFAULT 0"
                )
            self.conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_char_states_proj_char_ch "
                "ON character_states(project_id, character_id, chapter_id)"
            )

            # foreshadows 扩列
            if not _has_column("foreshadows", "actual_resolve_chapter_id"):
                self.conn.execute(
                    "ALTER TABLE foreshadows ADD COLUMN actual_resolve_chapter_id TEXT"
                )

            # foreshadowing_events 扩列与索引
            if not _has_column("foreshadowing_events", "foreshadow_id"):
                self.conn.execute(
                    "ALTER TABLE foreshadowing_events ADD COLUMN foreshadow_id TEXT"
                )
            if not _has_column("foreshadowing_events", "sync_status"):
                self.conn.execute(
                    "ALTER TABLE foreshadowing_events ADD COLUMN sync_status TEXT NOT NULL DEFAULT 'pending'"
                )
            self.conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_foreshadow_events_proj_sync "
                "ON foreshadowing_events(project_id, sync_status)"
            )

            # revisions 扩列与索引（老库历史记录默认 status='applied'，ADR #2）
            if not _has_column("revisions", "status"):
                self.conn.execute(
                    "ALTER TABLE revisions ADD COLUMN status TEXT NOT NULL DEFAULT 'applied'"
                )
            if not _has_column("revisions", "scope"):
                self.conn.execute(
                    "ALTER TABLE revisions ADD COLUMN scope TEXT NOT NULL DEFAULT 'chapter'"
                )
            if not _has_column("revisions", "before_snapshot"):
                self.conn.execute(
                    "ALTER TABLE revisions ADD COLUMN before_snapshot TEXT NOT NULL DEFAULT ''"
                )
            if not _has_column("revisions", "base_content_hash"):
                self.conn.execute(
                    "ALTER TABLE revisions ADD COLUMN base_content_hash TEXT NOT NULL DEFAULT ''"
                )
            if not _has_column("revisions", "applied_content_hash"):
                self.conn.execute(
                    "ALTER TABLE revisions ADD COLUMN applied_content_hash TEXT NOT NULL DEFAULT ''"
                )
            if not _has_column("revisions", "source_engine"):
                self.conn.execute(
                    "ALTER TABLE revisions ADD COLUMN source_engine TEXT NOT NULL DEFAULT 'fusion'"
                )
            if not _has_column("revisions", "anchor_meta"):
                self.conn.execute(
                    "ALTER TABLE revisions ADD COLUMN anchor_meta TEXT NOT NULL DEFAULT '{}'"
                )
            if not _has_column("revisions", "updated_at"):
                self.conn.execute(
                    "ALTER TABLE revisions ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''"
                )
            self.conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_revisions_proj_ch_status "
                "ON revisions(project_id, chapter_id, status, created_at DESC)"
            )

            # character_relationships 扩列（补齐关系说明与双向/单向标记）
            if not _has_column("character_relationships", "description"):
                self.conn.execute(
                    "ALTER TABLE character_relationships ADD COLUMN description TEXT NOT NULL DEFAULT ''"
                )
            if not _has_column("character_relationships", "bidirectional"):
                self.conn.execute(
                    "ALTER TABLE character_relationships ADD COLUMN bidirectional INTEGER NOT NULL DEFAULT 1"
                )

            # conversations / messages 索引
            self.conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_conversations_proj_updated "
                "ON conversations(project_id, updated_at DESC)"
            )
            self.conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_messages_conv_id "
                "ON messages(conversation_id)"
            )

            # 校验 lore_entries_fts 与 lore_entries 行数一致，否则全量重建
            main_count_row = self.conn.execute("SELECT COUNT(*) AS cnt FROM lore_entries").fetchone()
            fts_count_row = self.conn.execute("SELECT COUNT(*) AS cnt FROM lore_entries_fts").fetchone()
            main_cnt = int(main_count_row["cnt"]) if main_count_row else 0
            fts_cnt = int(fts_count_row["cnt"]) if fts_count_row else 0
            if main_cnt != fts_cnt:
                self._rebuild_lore_fts_locked()
            self.conn.commit()

    def _migrate_v6(self) -> None:
        """v1.3 幂等迁移（RFC §2.1）：
        - projects 扩列 writing_params_json
        - chapter_outlines 扩列 writing_params_override_json
        - revisions 扩列 polish_intensity / provenance_json
        - 新建 chapter_editor_reviews / writing_stats_daily / local_metric_events 三表与索引
        """
        def _has_column(table: str, column: str) -> bool:
            cols = self.conn.execute(f"PRAGMA table_info({table})").fetchall()
            return any(c["name"] == column for c in cols)

        with self._lock:
            if not _has_column("projects", "writing_params_json"):
                self.conn.execute(
                    "ALTER TABLE projects ADD COLUMN writing_params_json TEXT NOT NULL DEFAULT '{}'"
                )
            if not _has_column("chapter_outlines", "writing_params_override_json"):
                self.conn.execute(
                    "ALTER TABLE chapter_outlines ADD COLUMN writing_params_override_json TEXT NOT NULL DEFAULT '{}'"
                )
            if not _has_column("revisions", "polish_intensity"):
                self.conn.execute(
                    "ALTER TABLE revisions ADD COLUMN polish_intensity TEXT NOT NULL DEFAULT 'medium'"
                )
            if not _has_column("revisions", "provenance_json"):
                self.conn.execute(
                    "ALTER TABLE revisions ADD COLUMN provenance_json TEXT NOT NULL DEFAULT '{}'"
                )
            self.conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS chapter_editor_reviews (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL,
                    chapter_id TEXT NOT NULL,
                    chapter_content_hash TEXT NOT NULL DEFAULT '',
                    overall_score INTEGER NOT NULL DEFAULT 0,
                    dimensions_json TEXT NOT NULL DEFAULT '{}',
                    summary TEXT NOT NULL DEFAULT '',
                    annotations_json TEXT NOT NULL DEFAULT '[]',
                    source TEXT NOT NULL DEFAULT 'llm',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
                    FOREIGN KEY(chapter_id) REFERENCES chapters(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_editor_reviews_proj_ch_created
                    ON chapter_editor_reviews(project_id, chapter_id, created_at DESC);

                CREATE TABLE IF NOT EXISTS writing_stats_daily (
                    date_key TEXT NOT NULL,
                    project_id TEXT NOT NULL,
                    words_added INTEGER NOT NULL DEFAULT 0,
                    words_deleted INTEGER NOT NULL DEFAULT 0,
                    net_words INTEGER NOT NULL DEFAULT 0,
                    saves_count INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY(date_key, project_id)
                );
                CREATE INDEX IF NOT EXISTS idx_writing_stats_date
                    ON writing_stats_daily(date_key DESC);

                CREATE TABLE IF NOT EXISTS local_metric_events (
                    id TEXT PRIMARY KEY,
                    event_type TEXT NOT NULL,
                    project_id TEXT NOT NULL DEFAULT '',
                    category TEXT NOT NULL DEFAULT '',
                    numeric_value REAL NOT NULL DEFAULT 0,
                    meta_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_local_metrics_type_created
                    ON local_metric_events(event_type, created_at DESC);
                """
            )
            self.conn.commit()

    def _record_writing_stats_locked(self, project_id: str, old_content: str, new_content: str) -> None:
        delta = _count_non_ws_chars(new_content) - _count_non_ws_chars(old_content)
        if delta == 0:
            return
        added = delta if delta > 0 else 0
        deleted = -delta if delta < 0 else 0
        date_key = datetime.now().strftime("%Y-%m-%d")
        ts = now_iso()
        self.conn.execute(
            """
            INSERT INTO writing_stats_daily (date_key, project_id, words_added, words_deleted, net_words, saves_count, updated_at)
            VALUES (?, ?, ?, ?, ?, 1, ?)
            ON CONFLICT(date_key, project_id) DO UPDATE SET
                words_added = words_added + excluded.words_added,
                words_deleted = words_deleted + excluded.words_deleted,
                net_words = net_words + excluded.net_words,
                saves_count = saves_count + 1,
                updated_at = excluded.updated_at
            """,
            (date_key, project_id, added, deleted, delta, ts),
        )

    def _rebuild_lore_fts_locked(self) -> None:
        self.conn.execute("DELETE FROM lore_entries_fts")
        rows = self.conn.execute("SELECT * FROM lore_entries").fetchall()
        for row in rows:
            self._insert_lore_fts_row_locked(row)

    def _insert_lore_fts_row_locked(self, row: sqlite3.Row) -> None:
        aliases_list = loads(row["aliases"], [])
        tags_list = loads(row["tags"], [])
        aliases_text = " ".join(str(x) for x in aliases_list) if isinstance(aliases_list, list) else ""
        tags_text = " ".join(str(x) for x in tags_list) if isinstance(tags_list, list) else ""
        self.conn.execute(
            """
            INSERT INTO lore_entries_fts
                (entry_id, project_id, category, name, aliases_text, summary, detail, tags_text)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                row["id"],
                row["project_id"],
                row["category"] or "other",
                row["name"] or "",
                aliases_text,
                row["summary"] or "",
                row["detail"] or "",
                tags_text,
            ),
        )

    def ensure_seed_data(self) -> None:
        import os

        with self._lock:
            self._ensure_demo_workspace_shell_locked()
            if self._demo_seed_ready:
                return
            # 示例内容（章节/角色/伏笔/对话）仅在显式开启 WRITER_AGENT_SEED_DEMO=1 时灌入，
            # 默认不灌 —— 这样 rm workspace.db 重启后得到干净工作台，测试数据不再自动复活。
            if os.environ.get("WRITER_AGENT_SEED_DEMO", "0") != "1":
                self._demo_seed_ready = True
                return
            seeded = self.conn.execute(
                """
                SELECT 1
                FROM projects p
                WHERE p.id = ?
                  AND EXISTS (SELECT 1 FROM chapters WHERE project_id = p.id)
                  AND EXISTS (SELECT 1 FROM story_assets WHERE project_id = p.id)
                  AND EXISTS (SELECT 1 FROM workspace_contexts WHERE project_id = p.id)
                """,
                ("demo-project",),
            ).fetchone()
            if seeded:
                self._demo_seed_ready = True
                return
            timestamp = now_iso()
            with self.conn:
                self.conn.execute(
                    "INSERT OR IGNORE INTO projects (id, name, genre, state, story_core, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (
                        "demo-project",
                        '\u96fe\u57ce\u56de\u54cd',
                        '\u60ac\u7591\u5e7b\u60f3 \xb7 \u957f\u7bc7\u8fde\u8f7d',
                        '\u4e00\u9636\u6bb5\u539f\u578b \xb7 \u6570\u636e\u9a71\u52a8\u5de5\u4f5c\u53f0\u9a8c\u8bc1',
                        '\u65e7\u7535\u53f0\u80fd\u542c\u89c1\u672a\u6765\uff0c\u4f46\u6bcf\u6b21\u6539\u5199\u90fd\u4f1a\u62b9\u53bb\u4e00\u6bb5\u5173\u7cfb\u8bb0\u5fc6\u3002',
                        timestamp,
                        timestamp,
                    ),
                )
                chapters = [
                    ("chapter-005", '\u7b2c 05 \u7ae0 \u65e7\u7535\u53f0', 5, '\u9501\u5b9a\u7ae0\u8282\u793a\u4f8b\u3002', "locked"),
                    ("chapter-006", '\u7b2c 06 \u7ae0 \u9519\u8bef\u65e5\u671f', 6, '\u5df2\u4fee\u8ba2\u7ae0\u8282\u793a\u4f8b\u3002', "revised"),
                    ("chapter-007", '\u7b2c 07 \u7ae0 \u7eb8\u6761\u4e0a\u7684\u7b2c\u4e8c\u7b14\u8ff9', 7, DEMO_CHAPTER_CONTENT, "draft"),
                ]
                for chapter_id, title, order, content, status in chapters:
                    self.conn.execute(
                        "INSERT OR IGNORE INTO chapters (id, project_id, title, chapter_order, content, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        (chapter_id, "demo-project", title, order, content, status, timestamp, timestamp),
                    )
                assets = [
                    ("asset-core", "story_core", '\u6545\u4e8b\u6838', '\u65e7\u7535\u53f0\u80fd\u542c\u89c1\u672a\u6765\uff0c\u4f46\u6bcf\u6b21\u6539\u5199\u90fd\u4f1a\u62b9\u53bb\u4e00\u6bb5\u5173\u7cfb\u8bb0\u5fc6\u3002', 1),
                    ("asset-world", "worldbuilding", '\u4e16\u754c\u89c2\u89c4\u5219', '\u96fe\u57ce\u4f1a\u541e\u6389\u88ab\u6539\u5199\u8fc7\u7684\u5173\u7cfb\u8bb0\u5fc6\uff0c\u65e7\u7535\u53f0\u662f\u5c11\u6570\u80fd\u7559\u4e0b\u75d5\u8ff9\u7684\u5a92\u4ecb\u3002', 2),
                    ("asset-character-linqi", "character", '\u6797\u6816', '\u884c\u52a8\u578b\u5973\u4e3b\uff0c\u5bf9\u5f02\u5e38\u7ebf\u7d22\u654f\u611f\uff0c\u6050\u60e7\u65f6\u4f1a\u5148\u786e\u8ba4\u7269\u8bc1\u3002', 3),
                    ("asset-character-shenyan", "character", '\u6c88\u781a', '\u6c89\u9ed8\u3001\u514b\u5236\uff0c\u548c\u65e7\u7535\u53f0\u65e5\u671f\u5f02\u5e38\u5b58\u5728\u9690\u79d8\u5173\u8054\u3002', 4),
                    ("asset-foreshadow-f014", "foreshadow", 'F-014 \u7eb8\u6761\u7b14\u8ff9', '\u7eb8\u6761\u4e0a\u7684\u7b2c\u4e8c\u7b14\u8ff9\u4e0e\u6c88\u781a\u4e00\u81f4\uff0c\u9700\u8981\u5728\u540e\u7eed\u89e3\u91ca\u6765\u6e90\u3002', 5),
                ]
                for asset_id, asset_type, title, content, sort_order in assets:
                    self.conn.execute(
                        "INSERT OR IGNORE INTO story_assets (id, project_id, type, title, content, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        (asset_id, "demo-project", asset_type, title, content, sort_order, timestamp, timestamp),
                    )
                self.conn.execute(
                    "INSERT OR IGNORE INTO conversations (id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                    ("demo-conversation", "demo-project", '\u9ed8\u8ba4\u5de5\u4f5c\u53f0\u4f1a\u8bdd', timestamp, timestamp),
                )
                self.conn.execute(
                    "INSERT OR IGNORE INTO messages (id, conversation_id, project_id, role, content, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (
                        "msg-seed-assistant",
                        "demo-conversation",
                        "demo-project",
                        "assistant",
                        '\u6211\u4f1a\u8bfb\u53d6\u5f53\u524d\u5c0f\u8bf4\u3001\u7ae0\u8282\u3001\u9009\u533a\u548c\u6fc0\u6d3b\u7d20\u6750\u5e93\u3002\u540e\u7eed\u53ef\u4ee5\u8ba9\u6211\u8bca\u65ad\u3001\u68c0\u7d22\u7d20\u6750\u3001\u878d\u5408\u4fee\u8ba2\u6216\u4fdd\u5b58\u7248\u672c\u3002',
                        "{}",
                        timestamp,
                    ),
                )
                self.conn.execute(
                    """
                    INSERT OR IGNORE INTO workspace_contexts (
                        project_id, chapter_id, active_panel, conversation_id, selected_text,
                        selected_paragraph_ids, active_material_library_ids, active_agent_run_id, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    ("demo-project", "chapter-007", "editor", "demo-conversation", None, "[]", "[]", None, timestamp),
                )
            self._demo_seed_ready = True

    def _ensure_demo_workspace_shell_locked(self) -> None:
        """保证默认工作台最小壳始终存在。"""
        timestamp = now_iso()
        if not self.conn.execute("SELECT 1 FROM projects WHERE id = ?", ("demo-project",)).fetchone():
            self.conn.execute(
                "INSERT INTO projects (id, name, genre, state, story_core, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                ("demo-project", "未命名小说", "", "筹备中", "", timestamp, timestamp),
            )
        self.conn.execute(
            """
            INSERT OR IGNORE INTO workspace_contexts (
                project_id, chapter_id, active_panel, conversation_id, selected_text,
                selected_paragraph_ids, active_material_library_ids, active_agent_run_id, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            ("demo-project", None, "dashboard", None, None, "[]", "[]", None, timestamp),
        )
        self.conn.commit()

    def get_workspace(
        self,
        project_id: str = "demo-project",
        *,
        include_chapter_content: bool = True,
    ) -> WorkspaceResponse:
        with self._lock:
            self.ensure_project(project_id)
            project = self.get_project(project_id)
            chapters = self.list_chapters(project_id, include_content=include_chapter_content)
            context = self.get_context(project_id)
            active_meta = next(
                (chapter for chapter in chapters if chapter.id == context.chapter_id),
                chapters[0] if chapters else None,
            )
            active_chapter: ChapterResponse | None = None
            if active_meta is not None:
                if include_chapter_content:
                    active_chapter = active_meta
                else:
                    try:
                        active_chapter = self.get_chapter(project_id, active_meta.id)
                    except KeyError:
                        active_chapter = active_meta
            linked_library_ids = self.get_project_library_ids(project_id)
            all_libraries = self.material_service.list_libraries()
            material_libraries = [library for library in all_libraries if library.id in linked_library_ids]
            messages, has_more_messages, messages_before_cursor = self.list_messages_page(
                project_id,
                context.conversation_id,
                limit=50,
            )
            recent_revisions = self.list_revisions(project_id, limit=10)
            if active_chapter is not None:
                pending_for_active = self.list_revisions(
                    project_id,
                    chapter_id=active_chapter.id,
                    status="pending",
                    limit=20,
                )
                seen_rev_ids = {r.id for r in recent_revisions}
                for rev in pending_for_active:
                    if rev.id not in seen_rev_ids:
                        recent_revisions.append(rev)
                        seen_rev_ids.add(rev.id)
                recent_revisions.sort(key=lambda r: r.created_at, reverse=True)
            return WorkspaceResponse(
                projects=self.list_projects(),
                project=project,
                chapters=chapters,
                activeChapter=active_chapter,
                storyAssets=self.list_story_assets(project_id),
                materialLibraries=material_libraries,
                availableMaterialLibraries=all_libraries,
                context=context,
                messages=messages,
                hasMoreMessages=has_more_messages,
                messagesBeforeCursor=messages_before_cursor,
                conversations=self.list_conversations(project_id),
                agentRuns=self.list_agent_runs(project_id),
                revisions=recent_revisions,
            )

    def ensure_project(self, project_id: str) -> None:
        if project_id == "demo-project":
            self.ensure_seed_data()
            return
        row = self.conn.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise KeyError(f"Project not found: {project_id}")

    def list_projects(self) -> list[ProjectResponse]:
        with self._lock:
            rows = self.conn.execute("SELECT * FROM projects ORDER BY updated_at DESC").fetchall()
            out: list[ProjectResponse] = []
            for row in rows:
                keys = row.keys()
                updated_at = row["updated_at"] if "updated_at" in keys else ""
                out.append(
                    ProjectResponse(
                        id=row["id"],
                        name=row["name"],
                        genre=row["genre"],
                        state=row["state"],
                        storyCore=row["story_core"],
                        intakeStatus=row["intake_status"] if "intake_status" in keys else "not_started",
                        currentPhase=row["current_phase"] if "current_phase" in keys else None,
                        writingParams={
                            **DEFAULT_WRITING_PARAMS,
                            **(loads(row["writing_params_json"], {}) if "writing_params_json" in keys else {}),
                        },
                        updatedAt=updated_at or "",
                        updatedLabel=format_updated_label(updated_at),
                    )
                )
            return out

    def create_project(self, name: str, genre: str = "", state: str = "筹备中", story_core: str = "") -> WorkspaceResponse:
        with self._lock:
            timestamp = now_iso()
            project_id = f"project-{uuid.uuid4().hex[:10]}"
            with self.conn:
                self.conn.execute(
                    "INSERT INTO projects (id, name, genre, state, story_core, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (project_id, name.strip() or "我的新书", genre.strip(), state.strip() or "筹备中", story_core.strip(), timestamp, timestamp),
                )
                # 空小说：不预建章节（正文阶段未开始），章节由聊天「写下一章」或正文页「新建」按需添加。
                # 这样阶段门「正文」在真正有章节前不会误判完成，进度条对空小说正确显示 0%。
                conversation_id = f"conv-{uuid.uuid4().hex[:12]}"
                self.conn.execute(
                    "INSERT INTO conversations (id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                    (conversation_id, project_id, "默认工作台会话", timestamp, timestamp),
                )
                self.conn.execute(
                    """
                    INSERT INTO workspace_contexts (
                        project_id, chapter_id, active_panel, conversation_id, selected_text,
                        selected_paragraph_ids, active_material_library_ids, active_agent_run_id, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (project_id, None, "dashboard", conversation_id, None, "[]", "[]", None, timestamp),
                )
                if story_core.strip():
                    self.conn.execute(
                        "INSERT INTO story_assets (id, project_id, type, title, content, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        (f"asset-{uuid.uuid4().hex[:10]}", project_id, "story_core", "故事核", story_core.strip(), 1, timestamp, timestamp),
                    )
            return self.get_workspace(project_id)

    def update_project(self, project_id: str, name: str | None = None, genre: str | None = None, state: str | None = None, story_core: str | None = None) -> ProjectResponse:
        with self._lock:
            current = self.get_project(project_id)
            timestamp = now_iso()
            next_name = current.name if name is None else (name.strip() or current.name)
            next_genre = current.genre if genre is None else genre.strip()
            next_state = current.state if state is None else state.strip()
            next_story_core = current.story_core if story_core is None else story_core.strip()
            with self.conn:
                self.conn.execute(
                    "UPDATE projects SET name = ?, genre = ?, state = ?, story_core = ?, updated_at = ? WHERE id = ?",
                    (next_name, next_genre, next_state, next_story_core, timestamp, project_id),
                )
                if story_core is not None:
                    existing_core = self.conn.execute(
                        "SELECT id FROM story_assets WHERE project_id = ? AND type = 'story_core' ORDER BY sort_order ASC LIMIT 1",
                        (project_id,),
                    ).fetchone()
                    if existing_core:
                        self.conn.execute(
                            "UPDATE story_assets SET content = ?, updated_at = ? WHERE id = ?",
                            (next_story_core, timestamp, existing_core["id"]),
                        )
                    elif next_story_core:
                        self.conn.execute(
                            "INSERT INTO story_assets (id, project_id, type, title, content, sort_order, created_at, updated_at) VALUES (?, ?, 'story_core', '故事核', ?, 1, ?, ?)",
                            (f"asset-{uuid.uuid4().hex[:10]}", project_id, next_story_core, timestamp, timestamp),
                        )
            return self.get_project(project_id)

    def _validate_volume_ownership_locked(self, project_id: str, volume_id: str | None) -> str | None:
        if volume_id is None:
            return None
        cleaned = str(volume_id).strip()
        if not cleaned:
            return None
        row = self.conn.execute(
            "SELECT project_id FROM volumes WHERE id = ?", (cleaned,)
        ).fetchone()
        if row is None or row["project_id"] != project_id:
            logger.warning(
                "security_guard_triggered guard=idor http_status=404 table=volumes project_id=%s",
                project_id,
            )
            raise KeyError(f"Volume not found in project: {cleaned}")
        return cleaned

    def create_chapter(
        self,
        project_id: str,
        title: str,
        chapter_order: int | None = None,
        content: str = "",
        status: str = "draft",
        volume_id: str | None = None,
        *,
        record_stats: bool = True,
    ) -> ChapterResponse:
        status = normalize_enum_value("status", status, VALID_CHAPTER_STATUSES)
        with self._lock:
            self.ensure_project(project_id)
            validated_volume_id = self._validate_volume_ownership_locked(project_id, volume_id)
            timestamp = now_iso()
            if chapter_order is None:
                row = self.conn.execute("SELECT COALESCE(MAX(chapter_order), 0) + 1 AS next_order FROM chapters WHERE project_id = ?", (project_id,)).fetchone()
                chapter_order = int(row["next_order"] if row else 1)
            chapter_id = f"chapter-{uuid.uuid4().hex[:10]}"
            with self.conn:
                self.conn.execute(
                    "INSERT INTO chapters (id, project_id, title, chapter_order, content, status, volume_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (chapter_id, project_id, title.strip() or f"第 {chapter_order} 章", chapter_order, content, status, validated_volume_id, timestamp, timestamp),
                )
                self.conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (timestamp, project_id))
                if record_stats and content:
                    self._record_writing_stats_locked(project_id, "", content)
            self.update_context(project_id, chapterId=chapter_id, activePanel="editor")
            return self.get_chapter(project_id, chapter_id)

    def create_story_asset(self, project_id: str, asset_type: str, title: str, content: str = "", sort_order: int | None = None) -> StoryAssetResponse:
        asset_type = normalize_enum_value("asset_type", asset_type, VALID_STORY_ASSET_TYPES)
        with self._lock:
            self.ensure_project(project_id)
            timestamp = now_iso()
            if sort_order is None:
                row = self.conn.execute("SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_order FROM story_assets WHERE project_id = ?", (project_id,)).fetchone()
                sort_order = int(row["next_order"] if row else 1)
            asset_id = f"asset-{uuid.uuid4().hex[:10]}"
            with self.conn:
                self.conn.execute(
                    "INSERT INTO story_assets (id, project_id, type, title, content, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (asset_id, project_id, asset_type, title.strip() or "未命名资产", content, sort_order, timestamp, timestamp),
                )
            return self.get_story_asset(project_id, asset_id)

    def get_story_asset(self, project_id: str, asset_id: str) -> StoryAssetResponse:
        with self._lock:
            row = self.conn.execute("SELECT * FROM story_assets WHERE project_id = ? AND id = ?", (project_id, asset_id)).fetchone()
        if not row:
            raise KeyError(f"Story asset not found: {asset_id}")
        keys = row.keys()
        sd_raw = row["structured_data"] if "structured_data" in keys else None
        sd = loads(sd_raw, {}) if sd_raw else {}
        if not isinstance(sd, dict):
            sd = {}
        raw_type = row["type"]
        safe_type = raw_type if raw_type in VALID_STORY_ASSET_TYPES else "note"
        return StoryAssetResponse(
            id=row["id"], projectId=row["project_id"], type=safe_type, title=row["title"],
            content=row["content"],
            subtype=row["subtype"] if "subtype" in keys else "",
            structured_data=sd, sortOrder=row["sort_order"],
        )

    def write_specification(self, project_id: str, asset_type: str, subtype: str = "",
                            structured_data: dict | None = None, content: str = "",
                            title: str | None = None) -> StoryAssetResponse:
        """规格层 upsert（P0.1/P0.2）：按 (project_id, type, subtype) 写 structured_data。

        - type=specify + subtype=genre/story_core：存阶段门字段 JSON，供 gate_check 读。
        - type=worldbuilding：存核心规则结构化数据（+content 叙述）。
        幂等：同 (type,subtype) 已存在则更新，否则新建。
        """
        import json as _json
        asset_type = normalize_enum_value("asset_type", asset_type, VALID_STORY_ASSET_TYPES)
        sd_json = _json.dumps(structured_data or {}, ensure_ascii=False)
        self.ensure_project(project_id)
        with self._lock:
            ts = now_iso()
            row = self.conn.execute(
                "SELECT id FROM story_assets WHERE project_id=? AND type=? AND subtype=?",
                (project_id, asset_type, subtype),
            ).fetchone()
            if row:
                aid = row["id"]
                self.conn.execute(
                    "UPDATE story_assets SET structured_data=?, content=CASE WHEN ?<>'' THEN ? ELSE content END, updated_at=? WHERE id=? AND project_id=?",
                    (sd_json, content, content, ts, aid, project_id),
                )
            else:
                aid = f"asset-{uuid.uuid4().hex[:10]}"
                t = title or {"specify": "规格", "worldbuilding": "世界观",
                              "constitution": "创作宪法", "plan": "计划"}.get(asset_type, "规格")
                order = self.conn.execute(
                    "SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM story_assets WHERE project_id=?",
                    (project_id,),
                ).fetchone()
                sort_order = int(order["n"]) if order else 1
                self.conn.execute(
                    "INSERT INTO story_assets (id,project_id,type,subtype,title,content,structured_data,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (aid, project_id, asset_type, subtype, t, content, sd_json, sort_order, ts, ts),
                )
            self.conn.commit()
        return self.get_story_asset(project_id, aid)

    def update_story_asset(self, project_id: str, asset_id: str, asset_type: str | None = None, title: str | None = None, content: str | None = None, sort_order: int | None = None) -> StoryAssetResponse:
        if asset_type is not None:
            asset_type = normalize_enum_value("asset_type", asset_type, VALID_STORY_ASSET_TYPES)
        with self._lock:
            current = self.get_story_asset(project_id, asset_id)
            timestamp = now_iso()
            with self.conn:
                self.conn.execute(
                    "UPDATE story_assets SET type = ?, title = ?, content = ?, sort_order = ?, updated_at = ? WHERE project_id = ? AND id = ?",
                    (asset_type or current.type, current.title if title is None else (title.strip() or current.title), current.content if content is None else content, current.sort_order if sort_order is None else sort_order, timestamp, project_id, asset_id),
                )
            return self.get_story_asset(project_id, asset_id)

    def delete_story_asset(self, project_id: str, asset_id: str) -> None:
        with self._lock:
            with self.conn:
                cursor = self.conn.execute("DELETE FROM story_assets WHERE project_id = ? AND id = ?", (project_id, asset_id))
            if cursor.rowcount == 0:
                raise KeyError(f"Story asset not found: {asset_id}")

    # 注：旧的 phase_status（8 道门、status="todo"）已于 2026-07-29 删除。
    # 它无调用方，且门数与状态语义都已过时（现为 9 阶段 5 态）。
    # 活的实现是 GateService.to_phase_status，由 /projects/{pid}/phase-status 使用。

    def get_project(self, project_id: str) -> ProjectResponse:
        with self._lock:
            row = self.conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise KeyError(f"Project not found: {project_id}")
        keys = row.keys()
        updated_at = row["updated_at"] if "updated_at" in keys else ""
        return ProjectResponse(
            id=row["id"], name=row["name"], genre=row["genre"], state=row["state"],
            story_core=row["story_core"],
            intake_status=row["intake_status"] if "intake_status" in keys else "not_started",
            current_phase=row["current_phase"] if "current_phase" in keys else None,
            writing_params={
                **DEFAULT_WRITING_PARAMS,
                **(loads(row["writing_params_json"], {}) if "writing_params_json" in keys else {}),
            },
            updated_at=updated_at or "",
            updated_label=format_updated_label(updated_at),
        )

    # ─── v1.3 网文创作参数（书级 + 章级覆写） ──────────────────────

    def _read_project_writing_params_locked(self, project_id: str) -> dict[str, Any]:
        row = self.conn.execute(
            "SELECT writing_params_json FROM projects WHERE id = ?",
            (project_id,),
        ).fetchone()
        if not row:
            raise KeyError(f"Project not found: {project_id}")
        raw = loads(row["writing_params_json"], {})
        if not isinstance(raw, dict):
            raw = {}
        return {**DEFAULT_WRITING_PARAMS, **raw}

    def _read_chapter_writing_override_locked(self, project_id: str, chapter_id: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT writing_params_override_json FROM chapter_outlines WHERE project_id = ? AND chapter_id = ?",
            (project_id, chapter_id),
        ).fetchone()
        if not row:
            return None
        raw = loads(row["writing_params_override_json"], {})
        if not isinstance(raw, dict) or not raw:
            return None
        return raw

    def get_writing_params(self, project_id: str, chapter_id: str | None = None) -> dict[str, Any]:
        with self._lock:
            self.ensure_project(project_id)
            book_params = self._read_project_writing_params_locked(project_id)
            chapter_override: dict[str, Any] | None = None
            if chapter_id:
                self.get_chapter(project_id, chapter_id)
                chapter_override = self._read_chapter_writing_override_locked(project_id, chapter_id)
            effective = dict(book_params)
            if chapter_override:
                for k, v in chapter_override.items():
                    if v is not None and k in DEFAULT_WRITING_PARAMS:
                        effective[k] = v
            return {
                "bookParams": book_params,
                "chapterOverride": chapter_override,
                "effectiveParams": effective,
            }

    def update_book_writing_params(self, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            self.ensure_project(project_id)
            current = self._read_project_writing_params_locked(project_id)
            patch = normalize_writing_params(payload, partial=True)
            for k, v in patch.items():
                if v is None:
                    current[k] = DEFAULT_WRITING_PARAMS[k]
                else:
                    current[k] = v
            timestamp = now_iso()
            with self.conn:
                self.conn.execute(
                    "UPDATE projects SET writing_params_json = ?, updated_at = ? WHERE id = ?",
                    (dumps(current), timestamp, project_id),
                )
            return {
                "bookParams": current,
                "effectiveParams": dict(current),
            }

    def update_chapter_writing_params(
        self,
        project_id: str,
        chapter_id: str,
        payload: dict[str, Any] | None,
        *,
        clear_override: bool = False,
    ) -> dict[str, Any]:
        with self._lock:
            self.ensure_project(project_id)
            self.get_chapter(project_id, chapter_id)
            book_params = self._read_project_writing_params_locked(project_id)
            timestamp = now_iso()
            if clear_override or payload is None:
                next_override: dict[str, Any] = {}
            else:
                existing = self._read_chapter_writing_override_locked(project_id, chapter_id) or {}
                patch = normalize_writing_params(payload, partial=True)
                next_override = dict(existing)
                for k, v in patch.items():
                    if v is None:
                        next_override.pop(k, None)
                    else:
                        next_override[k] = v
            with self.conn:
                row = self.conn.execute(
                    "SELECT chapter_id FROM chapter_outlines WHERE project_id = ? AND chapter_id = ?",
                    (project_id, chapter_id),
                ).fetchone()
                if row:
                    self.conn.execute(
                        "UPDATE chapter_outlines SET writing_params_override_json = ?, updated_at = ? WHERE project_id = ? AND chapter_id = ?",
                        (dumps(next_override), timestamp, project_id, chapter_id),
                    )
                elif next_override:
                    self.conn.execute(
                        """
                        INSERT INTO chapter_outlines (
                            chapter_id, project_id, writing_params_override_json, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?)
                        """,
                        (chapter_id, project_id, dumps(next_override), timestamp, timestamp),
                    )
            effective = dict(book_params)
            for k, v in next_override.items():
                if v is not None and k in DEFAULT_WRITING_PARAMS:
                    effective[k] = v
            return {
                "bookParams": book_params,
                "chapterOverride": next_override or None,
                "effectiveParams": effective,
            }

    # ─── 显式阶段真相源（架构重构 2026-07-07）──────────────────

    def get_project_phase_state(self, project_id: str) -> dict:
        """读取显式阶段状态：intake_status / intake_data / current_phase / phase_updated_at。"""
        row = self.conn.execute(
            "SELECT intake_status, intake_data, current_phase, phase_updated_at FROM projects WHERE id = ?",
            (project_id,),
        ).fetchone()
        if not row:
            raise KeyError(f"Project not found: {project_id}")
        intake_data = loads(row["intake_data"], {})
        return {
            "intake_status": row["intake_status"] or "not_started",
            "intake_data": intake_data if isinstance(intake_data, dict) else {},
            "current_phase": row["current_phase"],
            "phase_updated_at": row["phase_updated_at"],
        }

    def update_project_phase(
        self, project_id: str, *,
        current_phase: str | None = None,
        intake_status: str | None = None,
        intake_data: dict | None = None,
    ) -> None:
        """更新显式阶段状态；只写非 None 字段，统一刷新 phase_updated_at + updated_at。"""
        sets: list[str] = ["phase_updated_at = ?"]
        params: list[Any] = [now_iso()]
        if current_phase is not None:
            sets.append("current_phase = ?")
            params.append(current_phase)
        if intake_status is not None:
            sets.append("intake_status = ?")
            params.append(intake_status)
        if intake_data is not None:
            sets.append("intake_data = ?")
            params.append(dumps(intake_data))
        params.append(now_iso())
        params.append(project_id)
        with self._lock:
            with self.conn:
                self.conn.execute(
                    f"UPDATE projects SET {', '.join(sets)}, updated_at = ? WHERE id = ?",
                    params,
                )

    def record_phase_history(
        self, project_id: str, *, from_phase: str | None, to_phase: str,
        triggered_by: str, payload: dict | None = None,
    ) -> None:
        """记录一次阶段流转（user_confirm_draft / user_manual_jump / user_manual_rollback / system_backfill）。"""
        hid = f"ph-{uuid.uuid4().hex[:12]}"
        with self._lock:
            with self.conn:
                self.conn.execute(
                    """INSERT INTO phase_history
                       (id, project_id, from_phase, to_phase, triggered_by, trigger_payload, advanced_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?)""",
                    (hid, project_id, from_phase, to_phase, triggered_by,
                     dumps(payload or {}), now_iso()),
                )

    def list_phase_history(self, project_id: str) -> list[dict]:
        rows = self.conn.execute(
            "SELECT * FROM phase_history WHERE project_id = ? ORDER BY advanced_at ASC",
            (project_id,),
        ).fetchall()
        out: list[dict] = []
        for r in rows:
            out.append({
                "id": r["id"], "from_phase": r["from_phase"], "to_phase": r["to_phase"],
                "triggered_by": r["triggered_by"],
                "payload": loads(r["trigger_payload"], {}),
                "advanced_at": r["advanced_at"],
            })
        return out

    # ─── 会话运行时恢复状态（架构重构 2026-07-07 · §20.4）────────

    def get_runtime_state(self, conversation_id: str) -> dict | None:
        """读取会话运行时状态：active_graph / pending_action / checkpoint_ref / metadata。

        这是"断线/刷新/重启后能恢复 pending_action"的真相源（§7.4、§22.1）。
        """
        row = self.conn.execute(
            "SELECT * FROM conversation_runtime_states WHERE conversation_id = ?",
            (conversation_id,),
        ).fetchone()
        if not row:
            return None
        metadata_raw = loads(row["metadata"], {})
        pa_raw = loads(row["pending_action"], None)
        return {
            "conversation_id": row["conversation_id"],
            "project_id": row["project_id"],
            "active_graph": row["active_graph"],
            "pending_action": pa_raw if isinstance(pa_raw, dict) else None,
            "checkpoint_ref": row["checkpoint_ref"],
            "metadata": metadata_raw if isinstance(metadata_raw, dict) else {},
            "updated_at": row["updated_at"],
        }

    def upsert_runtime_state(
        self, conversation_id: str, project_id: str, *,
        active_graph: str = "phase",
        pending_action: dict | None = None,
        checkpoint_ref: str | None = None,
        metadata: dict | None = None,
    ) -> None:
        """upsert 会话运行时状态。pending_action=None 表示清空（写 'null'）。"""
        pa = "null" if pending_action is None else dumps(pending_action)
        md = dumps(metadata or {})
        ts = now_iso()
        with self._lock:
            with self.conn:
                self.conn.execute(
                    """INSERT INTO conversation_runtime_states
                       (conversation_id, project_id, active_graph, pending_action,
                        checkpoint_ref, metadata, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT(conversation_id) DO UPDATE SET
                         active_graph=excluded.active_graph,
                         pending_action=excluded.pending_action,
                         checkpoint_ref=excluded.checkpoint_ref,
                         metadata=excluded.metadata,
                         updated_at=excluded.updated_at""",
                    (conversation_id, project_id, active_graph, pa, checkpoint_ref, md, ts),
                )

    def clear_pending_action(self, conversation_id: str) -> None:
        """清空会话的 pending_action（保留 active_graph/metadata）。"""
        with self._lock:
            with self.conn:
                self.conn.execute(
                    "UPDATE conversation_runtime_states SET pending_action='null', updated_at=? WHERE conversation_id=?",
                    (now_iso(), conversation_id),
                )

    # ─── 阶段草案（架构重构 2026-07-07 · §20.3）────────────

    def create_draft(self, project_id: str, conversation_id: str | None, phase: str,
                     *, title: str, summary: str = "", draft_data: dict,
                     write_plan: list | None = None, status: str = "pending",
                     version: int = 1, parent_draft_id: str | None = None,
                     revision_prompt: str = "", created_by: str = "agent") -> str:
        did = f"draft-{uuid.uuid4().hex[:12]}"
        ts = now_iso()
        with self._lock:
            with self.conn:
                self.conn.execute(
                    """INSERT INTO project_drafts
                       (id, project_id, conversation_id, phase, title, summary, draft_data,
                        write_plan, status, version, parent_draft_id, revision_prompt,
                        created_by, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (did, project_id, conversation_id, phase, title, summary,
                     dumps(draft_data), dumps(write_plan or []), status, version,
                     parent_draft_id, revision_prompt, created_by, ts),
                )
        return did

    def get_draft(self, draft_id: str) -> dict | None:
        row = self.conn.execute("SELECT * FROM project_drafts WHERE id=?", (draft_id,)).fetchone()
        return self._draft_from_row(row)

    def list_drafts(self, project_id: str, phase: str | None = None, status: str | None = None) -> list[dict]:
        sql = "SELECT * FROM project_drafts WHERE project_id=?"
        params: list = [project_id]
        if phase:
            sql += " AND phase=?"
            params.append(phase)
        if status:
            sql += " AND status=?"
            params.append(status)
        sql += " ORDER BY version ASC"
        rows = self.conn.execute(sql, params).fetchall()
        return [d for d in (self._draft_from_row(r) for r in rows) if d]

    def update_draft(self, draft_id: str, **fields) -> None:
        allowed = {"status", "title", "summary", "draft_data", "write_plan",
                   "revision_prompt", "confirmed_at", "rejected_at"}
        sets, params = [], []
        for k, v in fields.items():
            if k not in allowed:
                continue
            if k in ("draft_data", "write_plan"):
                v = dumps(v)
            sets.append(f"{k}=?")
            params.append(v)
        if not sets:
            return
        params.append(draft_id)
        with self._lock:
            with self.conn:
                self.conn.execute(f"UPDATE project_drafts SET {', '.join(sets)} WHERE id=?", params)

    def supersede_pending_drafts(self, project_id: str, phase: str, except_id: str | None = None) -> int:
        """把同 phase 的 pending 草案转为 superseded（生成新版本时调用，§13）。返回受影响行数。"""
        sql = "UPDATE project_drafts SET status='superseded' WHERE project_id=? AND phase=? AND status='pending'"
        params: list = [project_id, phase]
        if except_id:
            sql += " AND id<>?"
            params.append(except_id)
        with self._lock:
            with self.conn:
                cur = self.conn.execute(sql, params)
                return cur.rowcount

    @staticmethod
    def _draft_from_row(row) -> dict | None:
        if not row:
            return None
        keys = row.keys()
        dd_raw = loads(row["draft_data"], {})
        wp_raw = loads(row["write_plan"], [])
        return {
            "id": row["id"], "project_id": row["project_id"],
            "conversation_id": row["conversation_id"], "phase": row["phase"],
            "title": row["title"], "summary": row["summary"],
            "draft_data": dd_raw if isinstance(dd_raw, dict) else {},
            "write_plan": wp_raw if isinstance(wp_raw, list) else [],
            "status": row["status"], "version": row["version"],
            "parent_draft_id": row["parent_draft_id"], "revision_prompt": row["revision_prompt"],
            "created_by": row["created_by"], "created_at": row["created_at"],
            "confirmed_at": row["confirmed_at"] if "confirmed_at" in keys else None,
            "rejected_at": row["rejected_at"] if "rejected_at" in keys else None,
        }

    def list_chapters(self, project_id: str, *, include_content: bool = True) -> list[ChapterResponse]:
        with self._lock:
            if include_content:
                rows = self.conn.execute(
                    "SELECT * FROM chapters WHERE project_id = ? ORDER BY chapter_order ASC",
                    (project_id,),
                ).fetchall()
                return [self._chapter_from_row(row, include_content=True) for row in rows]
            rows = self.conn.execute(
                """
                SELECT id, project_id, title, chapter_order,
                       LENGTH(COALESCE(content, '')) AS word_count,
                       status, volume_id, updated_at
                FROM chapters
                WHERE project_id = ?
                ORDER BY chapter_order ASC
                """,
                (project_id,),
            ).fetchall()
            return [self._chapter_from_row(row, include_content=False) for row in rows]

    def get_chapter(self, project_id: str, chapter_id: str) -> ChapterResponse:
        with self._lock:
            row = self.conn.execute("SELECT * FROM chapters WHERE project_id = ? AND id = ?", (project_id, chapter_id)).fetchone()
            if not row:
                raise KeyError(f"Chapter not found: {chapter_id}")
            return self._chapter_from_row(row, include_content=True)

    def update_chapter(
        self,
        project_id: str,
        chapter_id: str,
        content: str | None = None,
        status: str | None = None,
        title: str | None = None,
        chapter_order: int | None = None,
        volume_id: Any = _UNSET,
        *,
        record_stats: bool = True,
    ) -> ChapterResponse:
        if status is not None:
            status = normalize_enum_value("status", status, VALID_CHAPTER_STATUSES)
        if title is not None:
            stripped_title = title.strip()
            if not stripped_title or len(stripped_title) > 120:
                raise ValueError("章节标题需在 1～120 字之间")
        else:
            stripped_title = None
        if chapter_order is not None and int(chapter_order) < 1:
            raise ValueError("章节序号必须大于等于 1")

        with self._lock:
            timestamp = now_iso()
            current = self.get_chapter(project_id, chapter_id)
            # AC-16 锁章兼容规则：locked 章节允许调整 volume_id / chapter_order（目录编排）或解锁 status，
            # 但严禁修改正文 content 或标题 title。
            is_mutating_text_fields = content is not None or stripped_title is not None
            if current.status == "locked" and is_mutating_text_fields and (status is None or status == "locked"):
                logger.warning(
                    "chapter_lock_blocked source=workspace_service action=edit project_id=%s chapter_id=%s",
                    project_id,
                    chapter_id,
                )
                raise ChapterLockedError()

            next_volume_id = current.volume_id
            if volume_id is not _UNSET:
                next_volume_id = self._validate_volume_ownership_locked(project_id, volume_id)

            next_content = current.content if content is None else content
            next_status = current.status if status is None else status
            next_title = current.title if stripped_title is None else stripped_title
            next_order = current.chapter_order if chapter_order is None else int(chapter_order)
            with self.conn:
                self.conn.execute(
                    "UPDATE chapters SET content = ?, status = ?, title = ?, chapter_order = ?, volume_id = ?, updated_at = ? WHERE project_id = ? AND id = ?",
                    (next_content, next_status, next_title, next_order, next_volume_id, timestamp, project_id, chapter_id),
                )
                self.conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (timestamp, project_id))
                if record_stats and content is not None:
                    self._record_writing_stats_locked(project_id, current.content or "", next_content)
            return self.get_chapter(project_id, chapter_id)

    def reorder_chapters(self, project_id: str, ordered_chapter_ids: list[str]) -> list[ChapterResponse]:
        """按传入顺序批量更新各章 chapter_order（1..N），事务内完成保证一致性。

        - 项目不存在抛 KeyError；
        - 传入的 id 集合必须与项目当前章节 id 集合完全一致，否则抛 ValueError；
        - 空列表合法（项目本身无章节时）。
        """
        with self._lock:
            self.ensure_project(project_id)
            existing_rows = self.conn.execute(
                "SELECT id FROM chapters WHERE project_id = ?",
                (project_id,),
            ).fetchall()
            existing_ids = {row["id"] for row in existing_rows}
            ordered_ids = [cid for cid in ordered_chapter_ids if cid]
            if set(ordered_ids) != existing_ids:
                raise ValueError("ordered_chapter_ids must match existing chapter ids exactly")
            timestamp = now_iso()
            with self.conn:
                for index, chapter_id in enumerate(ordered_ids, start=1):
                    self.conn.execute(
                        "UPDATE chapters SET chapter_order = ?, updated_at = ? WHERE project_id = ? AND id = ?",
                        (index, timestamp, project_id, chapter_id),
                    )
            return self.list_chapters(project_id)

    def set_chapter_status(self, project_id: str, chapter_id: str, status: str) -> ChapterResponse:
        """便捷方法：仅切换章节状态。状态取值限定为 draft/reviewing/revised/locked。

        章节不存在抛 KeyError；非法状态值抛 ValueError。
        """
        allowed = {"draft", "reviewing", "revised", "locked"}
        if status not in allowed:
            raise ValueError(f"invalid status: {status}; allowed: {sorted(allowed)}")
        with self._lock:
            current = self.get_chapter(project_id, chapter_id)
            timestamp = now_iso()
            with self.conn:
                self.conn.execute(
                    "UPDATE chapters SET status = ?, updated_at = ? WHERE project_id = ? AND id = ?",
                    (status, timestamp, project_id, chapter_id),
                )
            return self.get_chapter(project_id, chapter_id)

    def delete_project(self, project_id: str) -> None:
        """删除项目及其全部关联数据。

        关联表（均按 project_id 过滤）全部在同一事务中清理，最后删 projects 主表。
        项目不存在抛 KeyError。
        """
        with self._lock:
            row = self.conn.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
            if not row:
                raise KeyError(f"Project not found: {project_id}")
            with self.conn:
                self.conn.execute("DELETE FROM messages WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM conversation_runtime_states WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM project_drafts WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM phase_history WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM retrieval_runs WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM chapter_editor_reviews WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM writing_stats_daily WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM local_metric_events WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM revisions WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM diagnoses WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM agent_runs WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM story_assets WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM lore_entries_fts WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM lore_entries WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM timeline_events WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM chapter_summaries WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM foreshadowing_events WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM foreshadows WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM chapter_outlines WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM character_states WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM character_relationships WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM characters WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM chapters WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM volumes WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM conversations WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM workspace_contexts WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM project_material_libraries WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
            if project_id == "demo-project":
                self._demo_seed_ready = False

    def delete_chapter(self, project_id: str, chapter_id: str) -> None:
        """删除章节，并清理按 (project_id, chapter_id) 关联的全部派生记录。

        - 若目标章节处于 locked 定稿状态，抛 ChapterLockedError（409 CHAPTER_LOCKED）；
        - 如果 workspace_contexts 中该项目的 chapter_id 指向被删章节，将其重置为
          该项目剩余章节的第一章 id（无剩余章节则为 None）。章节不存在抛 KeyError。
        """
        with self._lock:
            row = self.conn.execute(
                "SELECT id, status FROM chapters WHERE project_id = ? AND id = ?",
                (project_id, chapter_id),
            ).fetchone()
            if not row:
                raise KeyError(f"Chapter not found: {chapter_id}")
            if row["status"] == "locked":
                logger.warning(
                    "chapter_lock_blocked source=workspace_service action=delete project_id=%s chapter_id=%s",
                    project_id,
                    chapter_id,
                )
                raise ChapterLockedError("本章已定稿锁定，请先解锁后再删除。")
            context_row = self.conn.execute(
                "SELECT chapter_id FROM workspace_contexts WHERE project_id = ?",
                (project_id,),
            ).fetchone()
            need_reset_context = bool(context_row and context_row["chapter_id"] == chapter_id)
            with self.conn:
                self.conn.execute("DELETE FROM retrieval_runs WHERE project_id = ? AND chapter_id = ?", (project_id, chapter_id))
                self.conn.execute("DELETE FROM chapter_editor_reviews WHERE project_id = ? AND chapter_id = ?", (project_id, chapter_id))
                self.conn.execute("DELETE FROM revisions WHERE project_id = ? AND chapter_id = ?", (project_id, chapter_id))
                self.conn.execute("DELETE FROM diagnoses WHERE project_id = ? AND chapter_id = ?", (project_id, chapter_id))
                self.conn.execute("DELETE FROM chapter_summaries WHERE project_id = ? AND chapter_id = ?", (project_id, chapter_id))
                self.conn.execute("DELETE FROM foreshadowing_events WHERE project_id = ? AND chapter_id = ?", (project_id, chapter_id))
                self.conn.execute("DELETE FROM chapter_outlines WHERE project_id = ? AND chapter_id = ?", (project_id, chapter_id))
                self.conn.execute("DELETE FROM character_states WHERE project_id = ? AND chapter_id = ?", (project_id, chapter_id))
                self.conn.execute("UPDATE timeline_events SET chapter_id = NULL WHERE project_id = ? AND chapter_id = ?", (project_id, chapter_id))
                self.conn.execute("UPDATE foreshadows SET planted_chapter_id = NULL WHERE project_id = ? AND planted_chapter_id = ?", (project_id, chapter_id))
                self.conn.execute("UPDATE foreshadows SET target_resolve_chapter_id = NULL WHERE project_id = ? AND target_resolve_chapter_id = ?", (project_id, chapter_id))
                self.conn.execute("UPDATE foreshadows SET actual_resolve_chapter_id = NULL WHERE project_id = ? AND actual_resolve_chapter_id = ?", (project_id, chapter_id))
                self.conn.execute("DELETE FROM chapters WHERE project_id = ? AND id = ?", (project_id, chapter_id))
                if need_reset_context:
                    next_chapter_row = self.conn.execute(
                        "SELECT id FROM chapters WHERE project_id = ? ORDER BY chapter_order ASC LIMIT 1",
                        (project_id,),
                    ).fetchone()
                    next_chapter_id = next_chapter_row["id"] if next_chapter_row else None
                    self.conn.execute(
                        "UPDATE workspace_contexts SET chapter_id = ?, updated_at = ? WHERE project_id = ?",
                        (next_chapter_id, now_iso(), project_id),
                    )

    def _chapter_from_row(self, row: sqlite3.Row, *, include_content: bool = True) -> ChapterResponse:
        keys = row.keys()
        if include_content:
            content = row["content"] or ""
            word_count = len(content)
            content_loaded = True
        else:
            content = ""
            word_count = int(row["word_count"] or 0) if "word_count" in keys else len(row["content"] or "")
            content_loaded = False
        volume_id = row["volume_id"] if "volume_id" in keys else None
        raw_status = row["status"]
        safe_status = raw_status if raw_status in VALID_CHAPTER_STATUSES else "draft"
        return ChapterResponse(
            id=row["id"],
            projectId=row["project_id"],
            title=row["title"],
            chapterOrder=row["chapter_order"],
            wordCount=word_count,
            status=safe_status,
            content=content,
            contentLoaded=content_loaded,
            volumeId=volume_id,
            updatedAt=row["updated_at"],
        )

    # ─── 章节摘要（里程碑 3 L4 滚动记忆） ──────────────────

    def get_chapter_summary(self, chapter_id: str, project_id: str | None = None) -> dict | None:
        """读取单章摘要，key_events/characters_present/foreshadowing_progress 解析为 JSON。
        无则返回 None。传入 project_id 时强制校验项目归属。"""
        with self._lock:
            if project_id is not None:
                row = self.conn.execute(
                    "SELECT * FROM chapter_summaries WHERE chapter_id = ? AND project_id = ?",
                    (chapter_id, project_id),
                ).fetchone()
            else:
                row = self.conn.execute(
                    "SELECT * FROM chapter_summaries WHERE chapter_id = ?",
                    (chapter_id,),
                ).fetchone()
        if not row:
            return None
        keys = row.keys()
        return {
            "chapter_id": row["chapter_id"],
            "project_id": row["project_id"],
            "summary": row["summary"] or "",
            "key_events": loads(row["key_events"], []),
            "characters_present": loads(row["characters_present"], []),
            "foreshadowing_progress": loads(row["foreshadowing_progress"], []),
            "token_count": int(row["token_count"] or 0),
            "source_text_length": int(row["source_text_length"] or 0),
            "source": row["source"] if "source" in keys and row["source"] else "auto",
            "content_hash": row["content_hash"] if "content_hash" in keys and row["content_hash"] else "",
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def save_chapter_summary(
        self,
        chapter_id: str,
        project_id: str,
        summary: str,
        key_events: list,
        characters_present: list,
        foreshadowing_progress: list,
        source_text_length: int,
        *,
        source: str = "auto",
        content_hash: str = "",
    ) -> dict:
        """INSERT OR REPLACE 一章摘要。token_count 按中文经验 len/1.5 估算。"""
        safe_source = source if source in ("dsh", "manual", "auto") else "auto"
        with self._lock:
            timestamp = now_iso()
            token_count = int(len(summary or "") / 1.5)
            with self.conn:
                self.conn.execute(
                    """
                    INSERT OR REPLACE INTO chapter_summaries
                        (chapter_id, project_id, summary, key_events, characters_present,
                         foreshadowing_progress, token_count, source_text_length,
                         source, content_hash, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        chapter_id,
                        project_id,
                        (summary or "").strip(),
                        dumps(key_events or []),
                        dumps(characters_present or []),
                        dumps(foreshadowing_progress or []),
                        token_count,
                        int(source_text_length or 0),
                        safe_source,
                        str(content_hash or ""),
                        timestamp,
                        timestamp,
                    ),
                )
            return {
                "chapter_id": chapter_id,
                "project_id": project_id,
                "summary": (summary or "").strip(),
                "key_events": key_events or [],
                "characters_present": characters_present or [],
                "foreshadowing_progress": foreshadowing_progress or [],
                "token_count": token_count,
                "source_text_length": int(source_text_length or 0),
                "source": safe_source,
                "content_hash": str(content_hash or ""),
            }

    def list_chapter_summaries(self, project_id: str) -> list[dict]:
        """JOIN chapters 拿 chapter_order，按 order 升序返回。无摘要的章节不出现。"""
        with self._lock:
            rows = self.conn.execute(
                """
                SELECT s.*, c.chapter_order AS chapter_order, c.title AS chapter_title
                FROM chapter_summaries s
                    JOIN chapters c ON c.id = s.chapter_id AND c.project_id = s.project_id
                WHERE s.project_id = ?
                ORDER BY c.chapter_order ASC
                """,
                (project_id,),
            ).fetchall()
        out: list[dict] = []
        for row in rows:
            keys = row.keys()
            out.append(
                {
                    "chapter_id": row["chapter_id"],
                    "project_id": row["project_id"],
                    "summary": row["summary"] or "",
                    "key_events": loads(row["key_events"], []),
                    "characters_present": loads(row["characters_present"], []),
                    "foreshadowing_progress": loads(row["foreshadowing_progress"], []),
                    "token_count": int(row["token_count"] or 0),
                    "source_text_length": int(row["source_text_length"] or 0),
                    "source": row["source"] if "source" in keys and row["source"] else "auto",
                    "content_hash": row["content_hash"] if "content_hash" in keys and row["content_hash"] else "",
                    "chapter_order": int(row["chapter_order"] or 0),
                    "chapter_title": row["chapter_title"] or "",
                }
            )
        return out

    def list_story_assets(self, project_id: str) -> list[StoryAssetResponse]:
        with self._lock:
            rows = self.conn.execute("SELECT * FROM story_assets WHERE project_id = ? ORDER BY sort_order ASC", (project_id,)).fetchall()
        def _struct(d):
            if isinstance(d, dict):
                return d
            if not isinstance(d, str) or not d:
                return {}
            val = loads(d, {})
            return val if isinstance(val, dict) else {}
        return [StoryAssetResponse(
            id=row["id"], projectId=row["project_id"],
            type=row["type"] if row["type"] in VALID_STORY_ASSET_TYPES else "note",
            title=row["title"], content=row["content"],
            subtype=row["subtype"] if "subtype" in row.keys() else "",
            structured_data=_struct(row["structured_data"] if "structured_data" in row.keys() else None),
            sortOrder=row["sort_order"],
        ) for row in rows]

    # ─── 里程碑 5-2：层级资产 CRUD（卷/角色/关系/角色状态/章纲/伏笔） ────

    _HIER_JSON_COLUMNS: dict[str, tuple[str, ...]] = {
        "volumes": ("emotion_curve", "arc_changes"),
        "characters": ("aliases", "world_rule_refs"),
        "chapter_outlines": ("scene_sequence", "info_release", "foreshadow_actions", "participants"),
        "foreshadows": ("bound_characters", "advance_nodes"),
        "timeline_events": ("participants",),
        "lore_entries": ("aliases", "tags"),
    }

    @staticmethod
    def _row_dict(row: sqlite3.Row | None) -> dict:
        return {k: row[k] for k in row.keys()} if row else {}

    @staticmethod
    def _camel_to_snake(s: str) -> str:
        import re
        return re.sub(r'([A-Z])', r'_\1', s).lower()

    def _hier_decode(self, table: str, d: dict) -> dict:
        for col in self._HIER_JSON_COLUMNS.get(table, ()):
            if col in d and isinstance(d[col], str):
                d[col] = loads(d[col], {} if col == "arc_changes" else [])
        return camelize(d)

    def _hier_upsert(self, table: str, id_col: str, project_id: str, row_id: str,
                     payload: dict, allowed: tuple[str, ...]) -> dict:
        """通用层级表 upsert。按 allowed 白名单写入；JSON 列自动序列化；强制校验 project_id 防跨项目 IDOR。"""
        json_cols = self._HIER_JSON_COLUMNS.get(table, ())
        payload = {self._camel_to_snake(k): v for k, v in payload.items()}
        with self._lock:
            self.ensure_project(project_id)
            timestamp = now_iso()
            existing = self.conn.execute(
                f"SELECT project_id FROM {table} WHERE {id_col} = ?", (row_id,)
            ).fetchone()
            if existing is not None and existing["project_id"] != project_id:
                logger.warning(
                    "security_guard_triggered guard=idor http_status=404 table=%s project_id=%s",
                    table,
                    project_id,
                )
                raise KeyError("Resource not found in project")
            values: dict = {id_col: row_id, "project_id": project_id}
            for col in allowed:
                if col in payload and payload[col] is not None:
                    values[col] = dumps(payload[col]) if col in json_cols else payload[col]
            with self.conn:
                if existing is not None:
                    update_fields = {k: v for k, v in values.items() if k not in (id_col, "project_id")}
                    update_fields["updated_at"] = timestamp
                    set_sql = ", ".join(f"{k} = ?" for k in update_fields)
                    self.conn.execute(
                        f"UPDATE {table} SET {set_sql} WHERE {id_col} = ? AND project_id = ?",
                        tuple(update_fields.values()) + (row_id, project_id),
                    )
                else:
                    values["created_at"] = timestamp
                    values["updated_at"] = timestamp
                    cols_sql = ", ".join(values.keys())
                    self.conn.execute(
                        f"INSERT INTO {table} ({cols_sql}) VALUES ({', '.join('?' for _ in values)})",
                        tuple(values.values()),
                    )
            row = self.conn.execute(
                f"SELECT * FROM {table} WHERE {id_col} = ? AND project_id = ?",
                (row_id, project_id),
            ).fetchone()
            return self._hier_decode(table, self._row_dict(row))

    # ── 卷 ──
    def list_volumes(self, project_id: str) -> list[dict]:
        with self._lock:
            rows = self.conn.execute("SELECT * FROM volumes WHERE project_id = ? ORDER BY volume_order ASC", (project_id,)).fetchall()
            return [self._hier_decode("volumes", self._row_dict(r)) for r in rows]

    def upsert_volume(self, project_id: str, volume_id: str, payload: dict) -> dict:
        return self._hier_upsert("volumes", "id", project_id, volume_id, payload,
            ("title", "volume_order", "volume_function", "start_state", "volume_goal",
             "volume_obstacle", "climax_payoff", "volume_end_change", "emotion_curve", "arc_changes"))

    def delete_volume(self, project_id: str, volume_id: str) -> None:
        with self._lock:
            with self.conn:
                cur = self.conn.execute("DELETE FROM volumes WHERE project_id = ? AND id = ?", (project_id, volume_id))
            if cur.rowcount == 0:
                raise KeyError(f"Volume not found: {volume_id}")

    # ── 角色卡 ──
    def list_characters(self, project_id: str) -> list[dict]:
        with self._lock:
            rows = self.conn.execute("SELECT * FROM characters WHERE project_id = ? ORDER BY sort_order ASC", (project_id,)).fetchall()
        # 按 id 去重：防御历史脏数据（同 id 重复行），避免前端 React key 撞车
        seen: set[str] = set()
        result = []
        for r in rows:
            item = self._hier_decode("characters", self._row_dict(r))
            cid = item.get("id")
            if cid:
                if cid in seen:
                    continue
                seen.add(cid)
            result.append(item)
        return result

    def upsert_character(self, project_id: str, character_id: str, payload: dict) -> dict:
        normalized = dict(payload)
        for key in ("story_role", "storyRole"):
            if key in normalized and normalized[key] is not None:
                normalized[key] = normalize_enum_value(
                    "story_role", normalized[key], VALID_STORY_ROLES, STORY_ROLE_ALIASES
                )
        return self._hier_upsert("characters", "id", project_id, character_id, normalized,
            ("name", "story_role", "faction", "primary_function", "secondary_function",
             "entry_necessity", "external_goal", "internal_gap", "fear_loss", "false_belief",
             "true_need", "default_strategy", "decision_bias", "bottom_line",
             "breakdown_trigger", "pressure_default", "arc_start", "arc_vol1", "arc_mid",
             "arc_end", "aliases", "world_rule_refs", "sort_order"))

    def delete_character(self, project_id: str, character_id: str) -> None:
        with self._lock:
            with self.conn:
                cur = self.conn.execute("DELETE FROM characters WHERE project_id = ? AND id = ?", (project_id, character_id))
            if cur.rowcount == 0:
                raise KeyError(f"Character not found: {character_id}")

    # ── 角色关系（4 维张力） ──
    @staticmethod
    def _format_relationship_row(row_dict: dict) -> dict:
        out = camelize(row_dict)
        strength = int(out.get("strength") or 0)
        out["strength"] = strength
        out["tension"] = strength
        out["description"] = str(out.get("description") or "")
        raw_bi = out.get("bidirectional")
        out["bidirectional"] = True if raw_bi is None else bool(int(raw_bi) if isinstance(raw_bi, (int, str)) and str(raw_bi).isdigit() else raw_bi)
        return out

    def list_relationships(self, project_id: str) -> list[dict]:
        with self._lock:
            rows = self.conn.execute("SELECT * FROM character_relationships WHERE project_id = ?", (project_id,)).fetchall()
            return [self._format_relationship_row(self._row_dict(r)) for r in rows]

    def upsert_relationship(
        self,
        project_id: str,
        rel_id: str,
        payload: dict,
        *,
        validate_constraints: bool = False,
    ) -> dict:
        normalized = dict(payload)
        if "tension" in normalized and normalized["tension"] is not None:
            if normalized.get("strength") is None:
                normalized["strength"] = normalized["tension"]
        if "strength" in normalized and normalized["strength"] is not None:
            try:
                normalized["strength"] = int(normalized["strength"])
            except (TypeError, ValueError) as exc:
                raise ValueError("关系张力强度必须为整数") from exc
        if "bidirectional" in normalized and normalized["bidirectional"] is not None:
            raw_bi = normalized["bidirectional"]
            if isinstance(raw_bi, str):
                normalized["bidirectional"] = 0 if raw_bi.strip().lower() in ("0", "false", "no") else 1
            else:
                normalized["bidirectional"] = 1 if bool(raw_bi) else 0

        snake = {self._camel_to_snake(k): v for k, v in normalized.items()}
        with self._lock:
            self.ensure_project(project_id)
            existing_row = self.conn.execute(
                "SELECT * FROM character_relationships WHERE id = ?", (rel_id,)
            ).fetchone()
            if existing_row is not None and existing_row["project_id"] != project_id:
                logger.warning(
                    "security_guard_triggered guard=idor http_status=404 table=character_relationships project_id=%s",
                    project_id,
                )
                raise KeyError("Resource not found in project")

            for key in ("character_id_a", "character_id_b"):
                cid = snake.get(key)
                if cid:
                    row = self.conn.execute(
                        "SELECT project_id FROM characters WHERE id = ?", (str(cid),)
                    ).fetchone()
                    if row is not None and row["project_id"] != project_id:
                        logger.warning(
                            "security_guard_triggered guard=idor http_status=404 table=characters project_id=%s",
                            project_id,
                        )
                        raise KeyError("Resource not found in project")

            if validate_constraints:
                char_a = str(
                    snake.get("character_id_a")
                    or (existing_row["character_id_a"] if existing_row else "")
                    or ""
                ).strip()
                char_b = str(
                    snake.get("character_id_b")
                    or (existing_row["character_id_b"] if existing_row else "")
                    or ""
                ).strip()
                rel_type = str(
                    snake.get("rel_type")
                    or (existing_row["rel_type"] if existing_row else "other")
                    or "other"
                ).strip()
                rel_status = str(
                    snake.get("status")
                    or (existing_row["status"] if existing_row else "active")
                    or "active"
                ).strip()

                if char_a and char_b and char_a == char_b:
                    raise RelationshipSelfLoopError()

                if char_a and char_b and rel_status == "active":
                    dup = self.conn.execute(
                        """
                        SELECT id FROM character_relationships
                        WHERE project_id = ?
                          AND id <> ?
                          AND status = 'active'
                          AND rel_type = ?
                          AND (
                              (character_id_a = ? AND character_id_b = ?)
                              OR (character_id_a = ? AND character_id_b = ?)
                          )
                        LIMIT 1
                        """,
                        (project_id, rel_id, rel_type, char_a, char_b, char_b, char_a),
                    ).fetchone()
                    if dup is not None:
                        raise RelationshipDuplicateError()

        saved = self._hier_upsert(
            "character_relationships",
            "id",
            project_id,
            rel_id,
            normalized,
            (
                "character_id_a",
                "character_id_b",
                "rel_type",
                "rel_label",
                "description",
                "interest",
                "emotion",
                "power",
                "information",
                "strength",
                "bidirectional",
                "status",
            ),
        )
        return self._format_relationship_row(saved)

    def delete_relationship(self, project_id: str, rel_id: str) -> None:
        with self._lock:
            with self.conn:
                cur = self.conn.execute("DELETE FROM character_relationships WHERE project_id = ? AND id = ?", (project_id, rel_id))
            if cur.rowcount == 0:
                raise KeyError(f"Relationship not found: {rel_id}")

    # ── 每章角色状态（动态演进 + B-02 字段级增量合并 + 跨章实时回溯 + 闪回/死亡隔离） ──

    _CHAR_STATE_ALIAS_MAP: dict[str, str] = {
        "character_id": "character_id",
        "chapter_id": "chapter_id",
        "current_identity": "current_identity",
        "identity": "current_identity",
        "current_goal": "current_goal",
        "goal": "current_goal",
        "current_location": "current_location",
        "location": "current_location",
        "current_status": "current_status",
        "status": "current_status",
        "current_resource": "current_resource",
        "current_resources": "current_resource",
        "resource": "current_resource",
        "resources": "current_resource",
        "current_relationship_change": "current_relationship_change",
        "relationship_change": "current_relationship_change",
        "current_public_image": "current_public_image",
        "public_image": "current_public_image",
        "current_secret": "current_secret",
        "secret": "current_secret",
        "is_flashback": "is_flashback",
        "last_major_change_chapter": "last_major_change_chapter",
    }

    @staticmethod
    def _format_character_state_row(row_dict: dict) -> dict:
        out = camelize(row_dict)
        is_fb = bool(int(row_dict.get("is_flashback") or 0))
        out["isFlashback"] = is_fb
        res_val = str(out.get("currentResource") or "")
        pub_val = str(out.get("currentPublicImage") or "")
        out["currentResource"] = res_val
        out["currentResources"] = res_val
        out["currentPublicImage"] = pub_val
        out["publicImage"] = pub_val
        out.setdefault("currentIdentity", "")
        out.setdefault("currentGoal", "")
        out.setdefault("currentLocation", "")
        out.setdefault("currentStatus", "")
        out.setdefault("currentRelationshipChange", "")
        out.setdefault("currentSecret", "")
        out["isDeceased"] = bool(DECEASED_STATUS_RE.search(str(out.get("currentStatus") or "")))
        return out

    def list_character_states_for_chapter(self, chapter_id: str, project_id: str | None = None) -> list[dict]:
        with self._lock:
            if project_id is not None:
                self.get_chapter(project_id, chapter_id)
                rows = self.conn.execute(
                    "SELECT * FROM character_states WHERE chapter_id = ? AND project_id = ?",
                    (chapter_id, project_id),
                ).fetchall()
            else:
                rows = self.conn.execute(
                    "SELECT * FROM character_states WHERE chapter_id = ?",
                    (chapter_id,),
                ).fetchall()
            return [self._format_character_state_row(self._row_dict(r)) for r in rows]

    def upsert_character_state(
        self,
        project_id: str,
        state_id_or_char_id: str,
        payload_or_chapter_id: dict | str,
        maybe_payload: dict | None = None,
    ) -> dict:
        """写入或字段级增量更新单章角色状态（兼容 3 参 `(project_id, state_id, payload)` 与 4 参 `(project_id, character_id, chapter_id, payload)`）。
        - 严格别名兼容：`currentResource`/`currentResources`/`resource`、`currentPublicImage`/`publicImage`、`relationshipChange`、`secret`、`isFlashback`；
        - 未传入或值为 None 的字段绝不覆写（绝不使用 INSERT OR REPLACE 抹空旧值）；
        - 输出统一 camelCase，并附 `currentResource`+`currentResources`、`currentPublicImage`+`publicImage` 兼容镜像键。
        """
        if maybe_payload is not None and isinstance(payload_or_chapter_id, str):
            state_id = f"cstate-{uuid.uuid4().hex[:10]}"
            raw_payload = dict(maybe_payload)
            raw_payload["character_id"] = state_id_or_char_id
            raw_payload["chapter_id"] = payload_or_chapter_id
        elif isinstance(payload_or_chapter_id, dict):
            state_id = state_id_or_char_id
            raw_payload = dict(payload_or_chapter_id)
        else:
            raise ValueError("upsert_character_state 参数格式非法")

        normalized: dict[str, Any] = {}
        for k, v in raw_payload.items():
            snake_k = self._camel_to_snake(str(k))
            mapped = self._CHAR_STATE_ALIAS_MAP.get(snake_k, snake_k)
            if v is not None:
                normalized[mapped] = v

        with self._lock:
            self.ensure_project(project_id)
            chapter_id = str(normalized.get("chapter_id") or "").strip()
            character_id = str(normalized.get("character_id") or "").strip()
            if not chapter_id or not character_id:
                raise ValueError("character_id 和 chapter_id 不能为空")
            # 校验章节和角色归属同一项目（防 IDOR）
            self.get_chapter(project_id, chapter_id)
            char_row = self.conn.execute(
                "SELECT project_id FROM characters WHERE id = ?", (character_id,)
            ).fetchone()
            if char_row is None or char_row["project_id"] != project_id:
                logger.warning(
                    "security_guard_triggered guard=idor http_status=404 table=character_states project_id=%s",
                    project_id,
                )
                raise KeyError("Character not found in project")
            existing_id_row = self.conn.execute(
                "SELECT project_id FROM character_states WHERE id = ?", (state_id,)
            ).fetchone()
            if existing_id_row is not None and existing_id_row["project_id"] != project_id:
                logger.warning(
                    "security_guard_triggered guard=idor http_status=404 table=character_states project_id=%s",
                    project_id,
                )
                raise KeyError("Resource not found in project")

            timestamp = now_iso()
            values: dict[str, Any] = {
                "id": state_id,
                "project_id": project_id,
                "character_id": character_id,
                "chapter_id": chapter_id,
            }
            mutable_cols = (
                "current_identity",
                "current_goal",
                "current_location",
                "current_status",
                "current_resource",
                "current_relationship_change",
                "current_public_image",
                "current_secret",
                "is_flashback",
                "last_major_change_chapter",
            )
            for col in mutable_cols:
                if col in normalized and normalized[col] is not None:
                    if col == "is_flashback":
                        raw_fb = normalized[col]
                        if isinstance(raw_fb, str):
                            values[col] = 1 if raw_fb.strip().lower() in ("1", "true", "yes", "on") else 0
                        else:
                            values[col] = 1 if bool(raw_fb) else 0
                    else:
                        values[col] = normalized[col]
            values["created_at"] = timestamp
            values["updated_at"] = timestamp
            cols_sql = ", ".join(values.keys())
            update_cols = [c for c in mutable_cols if c in values]
            update_sql = ", ".join(
                [f"{c} = excluded.{c}" for c in update_cols] + ["updated_at = excluded.updated_at"]
            )
            with self.conn:
                self.conn.execute(
                    f"""
                    INSERT INTO character_states ({cols_sql})
                    VALUES ({', '.join('?' for _ in values)})
                    ON CONFLICT(character_id, chapter_id) DO UPDATE SET {update_sql}
                    """,
                    tuple(values.values()),
                )
            row = self.conn.execute(
                "SELECT * FROM character_states WHERE project_id = ? AND character_id = ? AND chapter_id = ?",
                (project_id, character_id, chapter_id),
            ).fetchone()
            return self._format_character_state_row(self._row_dict(row))

    def get_effective_character_states_before(
        self,
        project_id: str,
        target_chapter_order: int | None = None,
        character_ids: list[str] | None = None,
    ) -> list[dict]:
        """前 N-1 章实时跨章角色状态回溯（B-02 / DEF-03 根治）：
        - 实时 JOIN chapters 按最新 chapter_order < target_chapter_order 过滤，天然兼容插章/重排；
        - 严格排除 is_flashback = 1 的回忆/闪回章记录；
        - 8 个状态字段分别取倒序遇到的首个非空值折叠；
        - 自动识别死亡/永久退场状态标记 isDeceased = True。
        """
        with self._lock:
            self.ensure_project(project_id)
            char_rows = self.conn.execute(
                "SELECT id, name, story_role FROM characters WHERE project_id = ? ORDER BY sort_order ASC",
                (project_id,),
            ).fetchall()
            char_meta = {
                r["id"]: {"name": r["name"] or "", "storyRole": r["story_role"] or "supporting"}
                for r in char_rows
            }

            params: list[Any] = [project_id, target_chapter_order, target_chapter_order]
            sql = """
                SELECT cs.*, ch.chapter_order AS _ch_order, ch.title AS _ch_title
                FROM character_states cs
                JOIN chapters ch ON cs.chapter_id = ch.id AND cs.project_id = ch.project_id
                WHERE cs.project_id = ?
                  AND (? IS NULL OR ch.chapter_order < ?)
                  AND COALESCE(cs.is_flashback, 0) = 0
            """
            clean_ids = [str(cid).strip() for cid in (character_ids or []) if str(cid).strip()]
            if clean_ids:
                placeholders = ", ".join("?" for _ in clean_ids)
                sql += f" AND cs.character_id IN ({placeholders})"
                params.extend(clean_ids)
            sql += " ORDER BY ch.chapter_order DESC, cs.updated_at DESC"
            rows = self.conn.execute(sql, params).fetchall()

        fold_cols = (
            ("current_identity", "currentIdentity"),
            ("current_goal", "currentGoal"),
            ("current_location", "currentLocation"),
            ("current_status", "currentStatus"),
            ("current_resource", "currentResource"),
            ("current_public_image", "currentPublicImage"),
            ("current_relationship_change", "currentRelationshipChange"),
            ("current_secret", "currentSecret"),
        )
        by_char: dict[str, dict[str, Any]] = {}
        order_seen: list[str] = []
        for row in rows:
            cid = str(row["character_id"])
            ch_order = int(row["_ch_order"]) if row["_ch_order"] is not None else 0
            if cid not in by_char:
                meta = char_meta.get(cid, {})
                by_char[cid] = {
                    "characterId": cid,
                    "name": meta.get("name", ""),
                    "storyRole": meta.get("storyRole", "supporting"),
                    "chapterId": row["chapter_id"],
                    "lastUpdatedChapterOrder": ch_order,
                    "currentIdentity": "",
                    "currentGoal": "",
                    "currentLocation": "",
                    "currentStatus": "",
                    "currentResource": "",
                    "currentResources": "",
                    "currentPublicImage": "",
                    "publicImage": "",
                    "currentRelationshipChange": "",
                    "currentSecret": "",
                    "isFlashback": False,
                    "isDeceased": False,
                    "fieldSources": {},
                    "updatedAt": row["updated_at"] or "",
                }
                order_seen.append(cid)
            entry = by_char[cid]
            row_keys = row.keys()
            for snake_col, camel_key in fold_cols:
                if entry[camel_key]:
                    continue
                val = str(row[snake_col] or "").strip() if snake_col in row_keys else ""
                if val:
                    entry[camel_key] = val
                    entry["fieldSources"][camel_key] = ch_order

        result: list[dict] = []
        for cid in order_seen:
            entry = by_char[cid]
            entry["currentResources"] = entry["currentResource"]
            entry["publicImage"] = entry["currentPublicImage"]
            entry["isDeceased"] = bool(DECEASED_STATUS_RE.search(entry["currentStatus"]))
            result.append(entry)
        return result

    # ── 时间线事件（timeline_events，M2-1 / AC-09） ──

    def list_timeline_events(
        self,
        project_id: str,
        *,
        chapter_order_max: int | None = None,
    ) -> list[dict]:
        with self._lock:
            self.ensure_project(project_id)
            if chapter_order_max is not None:
                rows = self.conn.execute(
                    """
                    SELECT * FROM timeline_events
                    WHERE project_id = ?
                      AND (chapter_order IS NULL OR chapter_order <= ?)
                    ORDER BY chapter_order ASC, sort_order ASC, created_at ASC
                    """,
                    (project_id, int(chapter_order_max)),
                ).fetchall()
            else:
                rows = self.conn.execute(
                    """
                    SELECT * FROM timeline_events
                    WHERE project_id = ?
                    ORDER BY chapter_order ASC, sort_order ASC, created_at ASC
                    """,
                    (project_id,),
                ).fetchall()
        return [self._hier_decode("timeline_events", self._row_dict(r)) for r in rows]

    def get_timeline_event(self, project_id: str, event_id: str) -> dict:
        with self._lock:
            row = self.conn.execute(
                "SELECT * FROM timeline_events WHERE project_id = ? AND id = ?",
                (project_id, event_id),
            ).fetchone()
        if not row:
            raise KeyError(f"Timeline event not found: {event_id}")
        return self._hier_decode("timeline_events", self._row_dict(row))

    def upsert_timeline_event(self, project_id: str, event_id: str, payload: dict) -> dict:
        normalized = dict(payload)
        snake = {self._camel_to_snake(k): v for k, v in normalized.items()}
        with self._lock:
            self.ensure_project(project_id)
            existing = self.conn.execute(
                "SELECT project_id FROM timeline_events WHERE id = ?", (event_id,)
            ).fetchone()
            if existing is not None and existing["project_id"] != project_id:
                logger.warning(
                    "security_guard_triggered guard=idor http_status=404 table=timeline_events project_id=%s",
                    project_id,
                )
                raise KeyError("Resource not found in project")

            if "title" in snake and snake["title"] is not None:
                title = str(snake["title"]).strip()
                if not title or len(title) > 120:
                    raise ValueError("时间线事件标题需在 1～120 字之间")
                normalized["title"] = title
            elif existing is None:
                raise ValueError("时间线事件标题不能为空")

            if "story_time" in snake and snake["story_time"] is not None:
                st = str(snake["story_time"]).strip()
                if len(st) > 60:
                    raise ValueError("故事内时间不能超过 60 字")
                normalized["story_time"] = st

            ch_id = snake.get("chapter_id")
            if ch_id is not None and str(ch_id).strip():
                ch = self.get_chapter(project_id, str(ch_id).strip())
                normalized["chapter_id"] = ch.id
                if snake.get("chapter_order") is None:
                    normalized["chapter_order"] = ch.chapter_order
            elif "chapter_id" in snake and (ch_id is None or not str(ch_id).strip()):
                normalized["chapter_id"] = None

        return self._hier_upsert(
            "timeline_events",
            "id",
            project_id,
            event_id,
            normalized,
            (
                "story_time",
                "chapter_id",
                "chapter_order",
                "title",
                "description",
                "participants",
                "impact",
                "sort_order",
            ),
        )

    def delete_timeline_event(self, project_id: str, event_id: str) -> None:
        with self._lock:
            with self.conn:
                cur = self.conn.execute(
                    "DELETE FROM timeline_events WHERE project_id = ? AND id = ?",
                    (project_id, event_id),
                )
            if cur.rowcount == 0:
                raise KeyError(f"Timeline event not found: {event_id}")

    # ── 结构化词条百科（lore_entries + FTS5 trigram + 双路召回，B-01 / AC-04 / AC-09） ──

    def _format_lore_row(self, row: sqlite3.Row) -> dict:
        item = self._hier_decode("lore_entries", self._row_dict(row))
        item["isCoreRule"] = bool(int(row["is_core_rule"] or 0))
        if not isinstance(item.get("aliases"), list):
            item["aliases"] = []
        if not isinstance(item.get("tags"), list):
            item["tags"] = []
        return item

    def get_lore_entry(self, project_id: str, entry_id: str) -> dict:
        with self._lock:
            row = self.conn.execute(
                "SELECT * FROM lore_entries WHERE project_id = ? AND id = ?",
                (project_id, entry_id),
            ).fetchone()
        if not row:
            raise KeyError(f"Lore entry not found: {entry_id}")
        return self._format_lore_row(row)

    def list_lore_entries(
        self,
        project_id: str,
        *,
        category: str = "",
        query: str = "",
        core_only: bool = False,
        limit: int = 50,
    ) -> list[dict]:
        norm_cat = normalize_lore_category(category) if (category or "").strip() else ""
        if (query or "").strip():
            return self.search_lore_entries(
                project_id,
                query=query,
                category=norm_cat,
                core_only=core_only,
                limit=limit,
            )
        safe_limit = max(1, min(200, int(limit or 50)))
        with self._lock:
            self.ensure_project(project_id)
            where = ["project_id = ?"]
            params: list[Any] = [project_id]
            if norm_cat:
                where.append("category = ?")
                params.append(norm_cat)
            if core_only:
                where.append("is_core_rule = 1")
            sql = (
                "SELECT * FROM lore_entries WHERE "
                + " AND ".join(where)
                + " ORDER BY is_core_rule DESC, sort_order ASC, updated_at DESC LIMIT ?"
            )
            rows = self.conn.execute(sql, [*params, safe_limit]).fetchall()
        return [self._format_lore_row(r) for r in rows]

    @staticmethod
    def _build_lore_fts_query(raw_query: str) -> str:
        tokens = _LORE_QUERY_TOKEN_RE.findall(raw_query or "")
        seen: list[str] = []
        for tok in tokens:
            clean = tok.replace('"', "").strip()
            if len(clean) >= 3:
                if clean not in seen:
                    seen.append(clean)
                if len(clean) > 4:
                    # 滑动 3-gram 切片提升长中文句子的 trigram 命中率
                    for start in range(0, min(len(clean) - 2, 9), 2):
                        piece = clean[start : start + 3]
                        if piece not in seen:
                            seen.append(piece)
            if len(seen) >= 12:
                break
        if not seen:
            return ""
        return " OR ".join(f'"{t}"' for t in seen[:12])

    def search_lore_entries(
        self,
        project_id: str,
        query: str = "",
        *,
        category: str = "",
        core_only: bool = False,
        limit: int = 10,
    ) -> list[dict]:
        """双路合并去重召回（B-01 / AC-04，彻底消除 FTS5 trigram 对 2 字中文短词与别名的盲区）：
        1. 直击路（最高优先）：词条名/别名与查询文本双向子串匹配（100% 精准召回「金丹」「内丹」「灵石」等 2 字短词）；
        2. 全文路（FTS5 trigram + 2 字 LIKE 兜底）：对 >=3 字词元走 lore_entries_fts，对 2 字词补 LIKE 兜底。
        """
        norm_cat = normalize_lore_category(category) if (category or "").strip() else ""
        safe_limit = max(1, min(100, int(limit or 10)))
        q_raw = (query or "").strip()
        if not q_raw:
            return self.list_lore_entries(
                project_id,
                category=norm_cat,
                core_only=core_only,
                limit=safe_limit,
            )
        q_lower = q_raw.lower()

        with self._lock:
            self.ensure_project(project_id)
            where = ["project_id = ?"]
            params: list[Any] = [project_id]
            if norm_cat:
                where.append("category = ?")
                params.append(norm_cat)
            if core_only:
                where.append("is_core_rule = 1")
            all_rows = self.conn.execute(
                "SELECT * FROM lore_entries WHERE "
                + " AND ".join(where)
                + " ORDER BY is_core_rule DESC, sort_order ASC, updated_at DESC",
                params,
            ).fetchall()
            row_by_id = {r["id"]: r for r in all_rows}

            # 路 1：词条名 / 别名直击路（高优）
            direct_scored: list[tuple[int, str]] = []
            for r in all_rows:
                name = str(r["name"] or "").strip()
                name_low = name.lower()
                aliases_raw = loads(r["aliases"], [])
                aliases = [str(a).strip() for a in aliases_raw if str(a).strip()] if isinstance(aliases_raw, list) else []
                score = 0
                if name_low:
                    if name_low == q_lower:
                        score += 100
                    elif name_low in q_lower:
                        score += 80 + min(len(name_low), 10)
                    elif q_lower in name_low:
                        score += 70
                for al in aliases:
                    al_low = al.lower()
                    if al_low == q_lower:
                        score += 95
                    elif al_low in q_lower:
                        score += 75 + min(len(al_low), 10)
                    elif q_lower in al_low:
                        score += 65
                if score > 0:
                    direct_scored.append((score, r["id"]))
            direct_scored.sort(key=lambda pair: -pair[0])

            # 路 2A：FTS5 trigram 全文检索（>=3 字符词元）
            fts_ids: list[str] = []
            fts_q = self._build_lore_fts_query(q_raw)
            if fts_q:
                try:
                    fts_where = ["project_id = ?", "lore_entries_fts MATCH ?"]
                    fts_params: list[Any] = [project_id, fts_q]
                    if norm_cat:
                        fts_where.append("category = ?")
                        fts_params.append(norm_cat)
                    fts_rows = self.conn.execute(
                        "SELECT entry_id FROM lore_entries_fts WHERE "
                        + " AND ".join(fts_where)
                        + " ORDER BY bm25(lore_entries_fts) LIMIT ?",
                        [*fts_params, safe_limit * 3],
                    ).fetchall()
                    for fr in fts_rows:
                        eid = str(fr["entry_id"])
                        if eid in row_by_id and eid not in fts_ids:
                            fts_ids.append(eid)
                except sqlite3.OperationalError:
                    logger.debug("FTS5 lore query fallback for query=%r", fts_q, exc_info=True)

            # 路 2B：2 字短词 / 标签 / 摘要 LIKE 兜底（覆盖 FTS5 trigram 无法命中的 2 字词全文检索）
            short_tokens = [
                tok.lower()
                for tok in _LORE_QUERY_TOKEN_RE.findall(q_raw)
                if len(tok) == 2
            ]
            if len(q_lower) <= 2 and q_lower not in short_tokens:
                short_tokens.append(q_lower)
            like_ids: list[str] = []
            if short_tokens:
                for r in all_rows:
                    haystack = " ".join(
                        [
                            str(r["name"] or ""),
                            str(r["aliases"] or ""),
                            str(r["summary"] or ""),
                            str(r["detail"] or ""),
                            str(r["tags"] or ""),
                        ]
                    ).lower()
                    if any(tok in haystack for tok in short_tokens):
                        like_ids.append(r["id"])

            # 合并去重：直击路优先 → FTS5 全文路 → 2 字 LIKE 兜底路
            merged_ids: list[str] = []
            seen: set[str] = set()
            for eid in [x[1] for x in direct_scored] + fts_ids + like_ids:
                if eid in row_by_id and eid not in seen:
                    seen.add(eid)
                    merged_ids.append(eid)
                    if len(merged_ids) >= safe_limit:
                        break
            return [self._format_lore_row(row_by_id[eid]) for eid in merged_ids]

    def upsert_lore_entry(self, project_id: str, entry_id: str, payload: dict) -> dict:
        normalized = dict(payload)
        snake = {self._camel_to_snake(k): v for k, v in normalized.items()}
        with self._lock:
            self.ensure_project(project_id)
            existing = self.conn.execute(
                "SELECT * FROM lore_entries WHERE id = ?", (entry_id,)
            ).fetchone()
            if existing is not None and existing["project_id"] != project_id:
                logger.warning(
                    "security_guard_triggered guard=idor http_status=404 table=lore_entries project_id=%s",
                    project_id,
                )
                raise KeyError("Resource not found in project")

            if "category" in snake and snake["category"] is not None:
                category = normalize_lore_category(snake["category"])
            elif existing is not None:
                category = existing["category"]
            else:
                category = "other"

            if "name" in snake and snake["name"] is not None:
                name = str(snake["name"]).strip()
                if not name or len(name) > 80:
                    raise ValueError("词条名称需在 1～80 字之间")
            elif existing is not None:
                name = existing["name"]
            else:
                raise ValueError("词条名称不能为空")

            def _clean_str_list(val: Any) -> list[str]:
                if isinstance(val, list):
                    return [str(x).strip() for x in val if str(x).strip()]
                if isinstance(val, str):
                    return [s.strip() for s in re.split(r"[,，\n]+", val) if s.strip()]
                return []

            timestamp = now_iso()
            values: dict[str, Any] = {
                "id": entry_id,
                "project_id": project_id,
                "category": category,
                "name": name,
            }
            if "aliases" in snake and snake["aliases"] is not None:
                values["aliases"] = dumps(_clean_str_list(snake["aliases"]))
            if "summary" in snake and snake["summary"] is not None:
                values["summary"] = str(snake["summary"])
            if "detail" in snake and snake["detail"] is not None:
                values["detail"] = str(snake["detail"])
            if "is_core_rule" in snake and snake["is_core_rule"] is not None:
                raw_core = snake["is_core_rule"]
                if isinstance(raw_core, str):
                    values["is_core_rule"] = 1 if raw_core.strip().lower() in ("1", "true", "yes", "on") else 0
                else:
                    values["is_core_rule"] = 1 if bool(raw_core) else 0
            if "tags" in snake and snake["tags"] is not None:
                values["tags"] = dumps(_clean_str_list(snake["tags"]))
            if "sort_order" in snake and snake["sort_order"] is not None:
                values["sort_order"] = int(snake["sort_order"])

            with self.conn:
                if existing is not None:
                    update_fields = {k: v for k, v in values.items() if k not in ("id", "project_id")}
                    update_fields["updated_at"] = timestamp
                    set_sql = ", ".join(f"{k} = ?" for k in update_fields)
                    self.conn.execute(
                        f"UPDATE lore_entries SET {set_sql} WHERE id = ? AND project_id = ?",
                        tuple(update_fields.values()) + (entry_id, project_id),
                    )
                else:
                    values["created_at"] = timestamp
                    values["updated_at"] = timestamp
                    cols_sql = ", ".join(values.keys())
                    self.conn.execute(
                        f"INSERT INTO lore_entries ({cols_sql}) VALUES ({', '.join('?' for _ in values)})",
                        tuple(values.values()),
                    )
                saved_row = self.conn.execute(
                    "SELECT * FROM lore_entries WHERE id = ? AND project_id = ?",
                    (entry_id, project_id),
                ).fetchone()
                self.conn.execute("DELETE FROM lore_entries_fts WHERE entry_id = ?", (entry_id,))
                if saved_row is not None:
                    self._insert_lore_fts_row_locked(saved_row)
            return self._format_lore_row(saved_row)

    def delete_lore_entry(self, project_id: str, entry_id: str) -> None:
        with self._lock:
            with self.conn:
                cur = self.conn.execute(
                    "DELETE FROM lore_entries WHERE project_id = ? AND id = ?",
                    (project_id, entry_id),
                )
                if cur.rowcount == 0:
                    raise KeyError(f"Lore entry not found: {entry_id}")
                self.conn.execute(
                    "DELETE FROM lore_entries_fts WHERE entry_id = ? AND project_id = ?",
                    (entry_id, project_id),
                )

    # ── 章纲（与 chapter 1:1） ──
    def get_chapter_outline(self, chapter_id: str, project_id: str | None = None) -> dict | None:
        with self._lock:
            if project_id is not None:
                row = self.conn.execute(
                    "SELECT * FROM chapter_outlines WHERE chapter_id = ? AND project_id = ?",
                    (chapter_id, project_id),
                ).fetchone()
            else:
                row = self.conn.execute(
                    "SELECT * FROM chapter_outlines WHERE chapter_id = ?",
                    (chapter_id,),
                ).fetchone()
        if not row:
            return None
        decoded = self._hier_decode("chapter_outlines", self._row_dict(row))
        override_raw = loads(row["writing_params_override_json"], {}) if "writing_params_override_json" in row.keys() else {}
        decoded["writingParamsOverride"] = override_raw if isinstance(override_raw, dict) else {}
        return decoded

    def upsert_chapter_outline(self, project_id: str, chapter_id: str, payload: dict) -> dict:
        with self._lock:
            self.get_chapter(project_id, chapter_id)
        return self._hier_upsert("chapter_outlines", "chapter_id", project_id, chapter_id, payload,
            ("chapter_function", "protagonist_goal", "external_obstacle", "internal_obstacle",
             "scene_sequence", "info_release", "payoff_beat", "foreshadow_actions",
             "chapter_end_hook", "state_change", "participants", "status"))

    # ── 伏笔主表 ──
    def list_foreshadows(self, project_id: str) -> list[dict]:
        with self._lock:
            rows = self.conn.execute("SELECT * FROM foreshadows WHERE project_id = ? ORDER BY sort_order ASC", (project_id,)).fetchall()
        # 按 id 去重：防御历史脏数据（同 id 重复行），避免前端 React key 撞车
        seen: set[str] = set()
        result = []
        for r in rows:
            item = self._hier_decode("foreshadows", self._row_dict(r))
            fid = item.get("id")
            if fid:
                if fid in seen:
                    continue
                seen.add(fid)
            result.append(item)
        return result

    def upsert_foreshadow(self, project_id: str, foreshadow_id: str, payload: dict) -> dict:
        normalized = dict(payload)
        if "layer" in normalized and normalized["layer"] is not None:
            normalized["layer"] = normalize_enum_value(
                "layer", normalized["layer"], VALID_FORESHADOW_LAYERS, FORESHADOW_LAYER_ALIASES
            )
        if "status" in normalized and normalized["status"] is not None:
            normalized["status"] = normalize_enum_value(
                "status", normalized["status"], VALID_FORESHADOW_STATUSES, FORESHADOW_STATUS_ALIASES
            )
        return self._hier_upsert("foreshadows", "id", project_id, foreshadow_id, normalized,
            ("code", "layer", "foreshadow_type", "title", "surface_trace", "true_pointer",
             "misdirection", "bound_characters", "bound_world_rule", "resolve_target_emotion",
             "status", "planted_chapter_id", "advance_nodes", "target_resolve_chapter_id",
             "actual_resolve_chapter_id", "sort_order"))

    def delete_foreshadow(self, project_id: str, foreshadow_id: str) -> None:
        with self._lock:
            with self.conn:
                cur = self.conn.execute("DELETE FROM foreshadows WHERE project_id = ? AND id = ?", (project_id, foreshadow_id))
            if cur.rowcount == 0:
                raise KeyError(f"Foreshadow not found: {foreshadow_id}")

    def get_context(self, project_id: str) -> WorkspaceContext:
        with self._lock:
            self.ensure_project(project_id)
            row = self.conn.execute("SELECT * FROM workspace_contexts WHERE project_id = ?", (project_id,)).fetchone()
            if not row:
                timestamp = now_iso()
                conversation_id = f"conv-{uuid.uuid4().hex[:12]}"
                with self.conn:
                    self.conn.execute(
                        "INSERT OR IGNORE INTO conversations (id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                        (conversation_id, project_id, "默认会话", timestamp, timestamp),
                    )
                    self.conn.execute(
                        """
                        INSERT OR IGNORE INTO workspace_contexts
                            (project_id, active_panel, conversation_id, selected_paragraph_ids, active_material_library_ids, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (project_id, "dashboard", conversation_id, "[]", "[]", timestamp),
                    )
                row = self.conn.execute("SELECT * FROM workspace_contexts WHERE project_id = ?", (project_id,)).fetchone()
            if not row:
                raise KeyError(f"Workspace context not found: {project_id}")
            if not row["chapter_id"] or not row["conversation_id"]:
                default_chapter = row["chapter_id"] or self._default_chapter_id(project_id)
                default_conversation = row["conversation_id"] or self._ensure_conversation(project_id)
                timestamp = now_iso()
                with self.conn:
                    self.conn.execute(
                        """
                        UPDATE workspace_contexts
                        SET chapter_id = ?, conversation_id = ?, updated_at = ?
                        WHERE project_id = ?
                        """,
                        (default_chapter, default_conversation, timestamp, project_id),
                    )
                row = self.conn.execute("SELECT * FROM workspace_contexts WHERE project_id = ?", (project_id,)).fetchone()
            return WorkspaceContext(projectId=row["project_id"], chapterId=row["chapter_id"], activePanel=row["active_panel"], conversationId=row["conversation_id"], selectedText=row["selected_text"], selectedParagraphIds=loads(row["selected_paragraph_ids"], []), activeMaterialLibraryIds=loads(row["active_material_library_ids"], []), activeAgentRunId=row["active_agent_run_id"])

    def _default_chapter_id(self, project_id: str) -> str | None:
        row = self.conn.execute(
            "SELECT id FROM chapters WHERE project_id = ? ORDER BY chapter_order DESC LIMIT 1",
            (project_id,),
        ).fetchone()
        return row["id"] if row else None

    def _ensure_conversation(self, project_id: str) -> str:
        with self._lock:
            row = self.conn.execute(
                "SELECT id FROM conversations WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1",
                (project_id,),
            ).fetchone()
            if row:
                return row["id"]
            timestamp = now_iso()
            conversation_id = f"conv-{uuid.uuid4().hex[:12]}"
            with self.conn:
                self.conn.execute(
                    "INSERT INTO conversations (id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                    (conversation_id, project_id, "默认会话", timestamp, timestamp),
                )
            return conversation_id

    def update_context(self, project_id: str, **updates: Any) -> WorkspaceContext:
        with self._lock:
            self.ensure_project(project_id)
            current = self.get_context(project_id)
            data = current.model_dump(by_alias=True)
            for key, value in updates.items():
                if value is not None:
                    data[key] = value
            timestamp = now_iso()
            with self.conn:
                self.conn.execute(
                    """
                    UPDATE workspace_contexts
                    SET chapter_id = ?, active_panel = ?, conversation_id = ?, selected_text = ?,
                        selected_paragraph_ids = ?, active_material_library_ids = ?, active_agent_run_id = ?, updated_at = ?
                    WHERE project_id = ?
                    """,
                    (data.get("chapterId"), data.get("activePanel") or "dashboard", data.get("conversationId"), data.get("selectedText"), dumps(data.get("selectedParagraphIds") or []), dumps(data.get("activeMaterialLibraryIds") or []), data.get("activeAgentRunId"), timestamp, project_id),
                )
            return self.get_context(project_id)

    def sync_project_libraries(self, project_id: str, library_ids: list[str]) -> None:
        with self._lock:
            timestamp = now_iso()
            with self.conn:
                self.conn.execute("DELETE FROM project_material_libraries WHERE project_id = ?", (project_id,))
                for library_id in library_ids:
                    self.conn.execute("INSERT OR IGNORE INTO project_material_libraries (project_id, library_id, purpose, created_at) VALUES (?, ?, ?, ?)", (project_id, library_id, "fusion", timestamp))
        # TODO 统一关联表为单一真相源（里程碑后续）

    def get_project_library_ids(self, project_id: str) -> list[str]:
        # 关联表单一真相源在 materials.db（material_service 维护），workspace 侧只读引用，
        # 不再自己维护 project_material_libraries，避免双写不同步（修问题7）。
        try:
            return [lib.id for lib in self.material_service.list_libraries_for_project(project_id)]
        except Exception:
            return []

    # ─── 多会话管理（M2-4 / AC-24） ─────────────────────────

    _DEFAULT_CONVERSATION_TITLES = frozenset({"", "新对话", "默认会话", "默认工作台会话", "工作台会话"})

    def list_conversations(self, project_id: str) -> list[ConversationSummaryResponse]:
        with self._lock:
            self.ensure_project(project_id)
            rows = self.conn.execute(
                """
                SELECT c.id, c.project_id, c.title, c.created_at, c.updated_at,
                       COALESCE(m.cnt, 0) AS message_count
                FROM conversations c
                LEFT JOIN (
                    SELECT conversation_id, COUNT(*) AS cnt
                    FROM messages
                    WHERE project_id = ?
                    GROUP BY conversation_id
                ) m ON m.conversation_id = c.id
                WHERE c.project_id = ?
                ORDER BY c.updated_at DESC, c.created_at DESC
                """,
                (project_id, project_id),
            ).fetchall()
        return [
            ConversationSummaryResponse(
                id=r["id"],
                projectId=r["project_id"],
                title=r["title"] or "新对话",
                messageCount=int(r["message_count"] or 0),
                createdAt=r["created_at"] or "",
                updatedAt=r["updated_at"] or "",
            )
            for r in rows
        ]

    def get_conversation(self, project_id: str, conversation_id: str) -> ConversationSummaryResponse:
        with self._lock:
            self.ensure_project(project_id)
            row = self.conn.execute(
                """
                SELECT c.id, c.project_id, c.title, c.created_at, c.updated_at,
                       (SELECT COUNT(*) FROM messages WHERE project_id = c.project_id AND conversation_id = c.id) AS message_count
                FROM conversations c
                WHERE c.project_id = ? AND c.id = ?
                """,
                (project_id, conversation_id),
            ).fetchone()
        if not row:
            raise KeyError(f"Conversation not found: {conversation_id}")
        return ConversationSummaryResponse(
            id=row["id"],
            projectId=row["project_id"],
            title=row["title"] or "新对话",
            messageCount=int(row["message_count"] or 0),
            createdAt=row["created_at"] or "",
            updatedAt=row["updated_at"] or "",
        )

    def create_conversation(
        self,
        project_id: str,
        *,
        title: str | None = None,
        switch_context: bool = True,
    ) -> ConversationSummaryResponse:
        clean_title = (title or "").strip()[:60] or "新对话"
        with self._lock:
            self.ensure_project(project_id)
            timestamp = now_iso()
            conv_id = f"conv-{uuid.uuid4().hex[:12]}"
            with self.conn:
                self.conn.execute(
                    "INSERT INTO conversations (id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                    (conv_id, project_id, clean_title, timestamp, timestamp),
                )
                if switch_context:
                    self.conn.execute(
                        "UPDATE workspace_contexts SET conversation_id = ?, updated_at = ? WHERE project_id = ?",
                        (conv_id, timestamp, project_id),
                    )
            return self.get_conversation(project_id, conv_id)

    def rename_conversation(self, project_id: str, conversation_id: str, title: str) -> ConversationSummaryResponse:
        clean_title = (title or "").strip()
        if not clean_title or len(clean_title) > 60:
            raise ValueError("对话标题需在 1～60 字之间")
        with self._lock:
            self.ensure_project(project_id)
            row = self.conn.execute(
                "SELECT project_id FROM conversations WHERE id = ?", (conversation_id,)
            ).fetchone()
            if row is None or row["project_id"] != project_id:
                logger.warning(
                    "security_guard_triggered guard=idor http_status=404 table=conversations project_id=%s",
                    project_id,
                )
                raise KeyError(f"Conversation not found: {conversation_id}")
            timestamp = now_iso()
            with self.conn:
                self.conn.execute(
                    "UPDATE conversations SET title = ?, updated_at = ? WHERE id = ? AND project_id = ?",
                    (clean_title, timestamp, conversation_id, project_id),
                )
            return self.get_conversation(project_id, conversation_id)

    def delete_conversation(self, project_id: str, conversation_id: str) -> str:
        """删除指定会话及其消息与运行时状态；若为当前激活会话则自动切至最新剩余会话（无则新建空会话）。"""
        with self._lock:
            self.ensure_project(project_id)
            row = self.conn.execute(
                "SELECT project_id FROM conversations WHERE id = ?", (conversation_id,)
            ).fetchone()
            if row is None or row["project_id"] != project_id:
                logger.warning(
                    "security_guard_triggered guard=idor http_status=404 table=conversations project_id=%s",
                    project_id,
                )
                raise KeyError(f"Conversation not found: {conversation_id}")
            ctx_row = self.conn.execute(
                "SELECT conversation_id FROM workspace_contexts WHERE project_id = ?",
                (project_id,),
            ).fetchone()
            was_active = bool(ctx_row and ctx_row["conversation_id"] == conversation_id)
            timestamp = now_iso()
            with self.conn:
                self.conn.execute(
                    "DELETE FROM messages WHERE project_id = ? AND conversation_id = ?",
                    (project_id, conversation_id),
                )
                self.conn.execute(
                    "DELETE FROM conversation_runtime_states WHERE project_id = ? AND conversation_id = ?",
                    (project_id, conversation_id),
                )
                self.conn.execute(
                    "DELETE FROM conversations WHERE project_id = ? AND id = ?",
                    (project_id, conversation_id),
                )
                next_conv_id = ctx_row["conversation_id"] if ctx_row and not was_active else None
                if was_active or not next_conv_id:
                    rem = self.conn.execute(
                        "SELECT id FROM conversations WHERE project_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT 1",
                        (project_id,),
                    ).fetchone()
                    if rem:
                        next_conv_id = rem["id"]
                    else:
                        next_conv_id = f"conv-{uuid.uuid4().hex[:12]}"
                        self.conn.execute(
                            "INSERT INTO conversations (id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                            (next_conv_id, project_id, "新对话", timestamp, timestamp),
                        )
                    self.conn.execute(
                        "UPDATE workspace_contexts SET conversation_id = ?, updated_at = ? WHERE project_id = ?",
                        (next_conv_id, timestamp, project_id),
                    )
            return str(next_conv_id)

    def add_message(self, project_id: str, conversation_id: str | None, role: str, content: str, metadata: dict[str, Any] | None = None) -> ConversationMessageResponse:
        with self._lock:
            timestamp = now_iso()
            content = (content or "").strip()
            max_chars = 12000
            if len(content) > max_chars:
                content = content[:max_chars] + "\n\n[系统提示：消息超过上下文上限，已截断。]"
                metadata = {**(metadata or {}), "truncated": True, "maxChars": max_chars}
            if not conversation_id:
                conversation_id = self.get_context(project_id).conversation_id or f"conv-{uuid.uuid4().hex[:12]}"
            conv_row = self.conn.execute("SELECT id, project_id, title FROM conversations WHERE id = ?", (conversation_id,)).fetchone()
            if conv_row is not None and conv_row["project_id"] != project_id:
                raise KeyError("Conversation not found in project")
            if conv_row is None:
                with self.conn:
                    self.conn.execute("INSERT INTO conversations (id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", (conversation_id, project_id, "新对话", timestamp, timestamp))
                current_title = "新对话"
            else:
                current_title = str(conv_row["title"] or "")

            should_auto_title = False
            if role == "user" and current_title.strip() in self._DEFAULT_CONVERSATION_TITLES:
                existing_user_msg = self.conn.execute(
                    "SELECT 1 FROM messages WHERE project_id = ? AND conversation_id = ? AND role = 'user' LIMIT 1",
                    (project_id, conversation_id),
                ).fetchone()
                should_auto_title = existing_user_msg is None

            message_id = f"msg-{uuid.uuid4().hex[:12]}"
            with self.conn:
                self.conn.execute("INSERT INTO messages (id, conversation_id, project_id, role, content, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (message_id, conversation_id, project_id, role, content, dumps(metadata or {}), timestamp))
                if should_auto_title:
                    auto_title = re.sub(r"\s+", " ", content).strip()[:20]
                    if auto_title:
                        self.conn.execute(
                            "UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?",
                            (auto_title, timestamp, conversation_id),
                        )
                    else:
                        self.conn.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", (timestamp, conversation_id))
                else:
                    self.conn.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", (timestamp, conversation_id))
            row = self.conn.execute("SELECT * FROM messages WHERE id = ?", (message_id,)).fetchone()
            return self._message_from_row(row)

    def list_messages_page(
        self,
        project_id: str,
        conversation_id: str | None = None,
        *,
        before: str | None = None,
        limit: int = 50,
    ) -> tuple[list[ConversationMessageResponse], bool, str | None]:
        """倒序游标分页读取对话历史：默认取最新 N 条再反转为正序（最旧 → 最新）。

        返回 ``(messages, has_more, before_cursor)``，其中 ``before_cursor`` 为本页最早一条消息 id。
        """
        safe_limit = max(1, min(200, int(limit or 50)))
        with self._lock:
            where_parts = ["project_id = ?"]
            params: list[Any] = [project_id]
            if conversation_id:
                where_parts.append("conversation_id = ?")
                params.append(conversation_id)

            if before:
                cursor_sql = (
                    "SELECT rowid, created_at FROM messages WHERE id = ? AND "
                    + " AND ".join(where_parts)
                )
                cursor_row = self.conn.execute(cursor_sql, [before, *params]).fetchone()
                if not cursor_row:
                    return [], False, None
                where_parts.append("(created_at < ? OR (created_at = ? AND rowid < ?))")
                params.extend([cursor_row["created_at"], cursor_row["created_at"], cursor_row["rowid"]])

            sql = (
                "SELECT * FROM messages WHERE "
                + " AND ".join(where_parts)
                + " ORDER BY created_at DESC, rowid DESC LIMIT ?"
            )
            rows = self.conn.execute(sql, [*params, safe_limit + 1]).fetchall()

        has_more = len(rows) > safe_limit
        page_rows = rows[:safe_limit]
        page_rows.reverse()
        messages = [self._message_from_row(row) for row in page_rows]
        before_cursor = messages[0].id if messages else None
        return messages, has_more, before_cursor

    def list_messages(
        self,
        project_id: str,
        conversation_id: str | None = None,
        *,
        limit: int = 50,
    ) -> list[ConversationMessageResponse]:
        messages, _, _ = self.list_messages_page(project_id, conversation_id, limit=limit)
        return messages

    def _message_from_row(self, row: sqlite3.Row) -> ConversationMessageResponse:
        return ConversationMessageResponse(id=row["id"], conversationId=row["conversation_id"], projectId=row["project_id"], role=row["role"], content=row["content"], createdAt=row["created_at"], metadata=loads(row["metadata"], {}))

    def create_run(self, project_id: str, chapter_id: str | None, kind: str, goal: str, context: WorkspaceContext | None, input_payload: dict[str, Any]) -> AgentRunResponse:
        with self._lock:
            timestamp = now_iso()
            run_id = f"run-{uuid.uuid4().hex[:12]}"
            snapshot = context.model_dump(by_alias=True) if context else self.get_context(project_id).model_dump(by_alias=True)
            with self.conn:
                self.conn.execute(
                    """
                    INSERT INTO agent_runs (id, project_id, chapter_id, kind, status, goal, context_snapshot, input_payload, result_payload, result_summary, error, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (run_id, project_id, chapter_id, kind, "running", goal, dumps(snapshot), dumps(input_payload), "{}", "", "", timestamp, timestamp),
                )
            self.update_context(project_id, activeAgentRunId=run_id)
            return self.get_run(run_id)

    def complete_run(self, run_id: str, result_payload: dict[str, Any], result_summary: str) -> AgentRunResponse:
        with self._lock:
            timestamp = now_iso()
            with self.conn:
                self.conn.execute("UPDATE agent_runs SET status = ?, result_payload = ?, result_summary = ?, updated_at = ? WHERE id = ?", ("succeeded", dumps(result_payload), result_summary, timestamp, run_id))
            return self.get_run(run_id)

    def fail_run(self, run_id: str, error: str) -> AgentRunResponse:
        with self._lock:
            timestamp = now_iso()
            with self.conn:
                self.conn.execute("UPDATE agent_runs SET status = ?, error = ?, result_summary = ?, updated_at = ? WHERE id = ?", ("failed", error, error, timestamp, run_id))
            return self.get_run(run_id)

    def get_run(self, run_id: str) -> AgentRunResponse:
        row = self.conn.execute("SELECT * FROM agent_runs WHERE id = ?", (run_id,)).fetchone()
        if not row:
            raise KeyError(f"Run not found: {run_id}")
        return self._run_from_row(row)

    def list_agent_runs(self, project_id: str) -> list[AgentRunResponse]:
        rows = self.conn.execute("SELECT * FROM agent_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 20", (project_id,)).fetchall()
        return [self._run_from_row(row) for row in rows]

    def _run_from_row(self, row: sqlite3.Row) -> AgentRunResponse:
        return AgentRunResponse(id=row["id"], projectId=row["project_id"], chapterId=row["chapter_id"], kind=row["kind"], status=row["status"], goal=row["goal"], resultSummary=row["result_summary"], createdAt=row["created_at"], updatedAt=row["updated_at"])

    def save_diagnosis(self, run_id: str, project_id: str, chapter_id: str | None, source_text: str, diagnosis: dict[str, Any]) -> None:
        with self._lock:
            with self.conn:
                self.conn.execute("INSERT INTO diagnoses (id, run_id, project_id, chapter_id, source_text, result_payload, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", (diagnosis.get("diagnosisId") or f"diag-{uuid.uuid4().hex[:12]}", run_id, project_id, chapter_id, source_text, dumps(diagnosis), now_iso()))

    def save_retrieval(self, run_id: str, project_id: str, chapter_id: str | None, query: str, library_ids: list[str], result: dict[str, Any]) -> None:
        with self._lock:
            with self.conn:
                self.conn.execute("INSERT INTO retrieval_runs (id, run_id, project_id, chapter_id, query, library_ids, result_payload, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (f"retrieval-{uuid.uuid4().hex[:12]}", run_id, project_id, chapter_id, query, dumps(library_ids), dumps(result), now_iso()))

    def save_revision(
        self,
        run_id: str,
        project_id: str,
        chapter_id: str | None,
        source_text: str,
        revised_text: str,
        change_summary: list[str],
        used_material_ids: list[str],
        risk_warnings: list[str],
        diagnosis: dict[str, Any],
        retrieval: dict[str, Any],
        *,
        status: str = "pending",
        scope: str = "chapter",
        before_snapshot: str = "",
        base_content_hash: str = "",
        applied_content_hash: str = "",
        source_engine: str = "fusion",
        anchor_meta: dict[str, Any] | None = None,
        polish_intensity: str = "medium",
        provenance: dict[str, Any] | None = None,
    ) -> RevisionRecordResponse:
        safe_status = status if status in VALID_REVISION_STATUSES else "pending"
        safe_scope = scope if scope in VALID_REVISION_SCOPES else "chapter"
        safe_intensity = polish_intensity if polish_intensity in ("light", "medium", "deep") else "medium"
        computed_base_hash = base_content_hash or _text_sha256(source_text)
        with self._lock:
            revision_id = f"rev-{uuid.uuid4().hex[:12]}"
            timestamp = now_iso()
            with self.conn:
                self.conn.execute(
                    """
                    INSERT INTO revisions (
                        id, run_id, project_id, chapter_id, source_text, revised_text,
                        change_summary, used_material_ids, risk_warnings,
                        diagnosis_payload, retrieval_payload,
                        status, scope, before_snapshot, base_content_hash,
                        applied_content_hash, source_engine, anchor_meta,
                        polish_intensity, provenance_json,
                        created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        revision_id,
                        run_id,
                        project_id,
                        chapter_id,
                        source_text,
                        revised_text,
                        dumps(change_summary),
                        dumps(used_material_ids),
                        dumps(risk_warnings),
                        dumps(diagnosis),
                        dumps(retrieval),
                        safe_status,
                        safe_scope,
                        before_snapshot,
                        computed_base_hash,
                        applied_content_hash,
                        source_engine or "fusion",
                        dumps(anchor_meta or {}),
                        safe_intensity,
                        dumps(provenance or {}),
                        timestamp,
                        timestamp,
                    ),
                )
            return self.get_revision(revision_id, project_id=project_id)

    def update_revision_content(
        self,
        project_id: str,
        revision_id: str,
        *,
        revised_text: str,
        provenance: dict[str, Any] | None = None,
        risk_warnings: list[str] | None = None,
        change_summary: list[str] | None = None,
    ) -> RevisionRecordResponse:
        with self._lock:
            self.get_revision(revision_id, project_id=project_id)
            timestamp = now_iso()
            sets = ["revised_text = ?", "updated_at = ?"]
            params: list[Any] = [revised_text, timestamp]
            if provenance is not None:
                sets.append("provenance_json = ?")
                params.append(dumps(provenance))
            if risk_warnings is not None:
                sets.append("risk_warnings = ?")
                params.append(dumps(risk_warnings))
            if change_summary is not None:
                sets.append("change_summary = ?")
                params.append(dumps(change_summary))
            params.extend([revision_id, project_id])
            with self.conn:
                self.conn.execute(
                    f"UPDATE revisions SET {', '.join(sets)} WHERE id = ? AND project_id = ?",
                    params,
                )
            return self.get_revision(revision_id, project_id=project_id)

    def get_revision(self, revision_id: str, *, project_id: str | None = None) -> RevisionRecordResponse:
        with self._lock:
            if project_id is not None:
                row = self.conn.execute(
                    "SELECT * FROM revisions WHERE id = ? AND project_id = ?",
                    (revision_id, project_id),
                ).fetchone()
            else:
                row = self.conn.execute("SELECT * FROM revisions WHERE id = ?", (revision_id,)).fetchone()
        if not row:
            raise KeyError(f"Revision not found: {revision_id}")
        return self._revision_from_row(row)

    def update_revision_state(
        self,
        project_id: str,
        revision_id: str,
        *,
        status: str,
        before_snapshot: str | None = None,
        applied_content_hash: str | None = None,
    ) -> RevisionRecordResponse:
        safe_status = normalize_enum_value("status", status, VALID_REVISION_STATUSES)
        with self._lock:
            self.get_revision(revision_id, project_id=project_id)
            timestamp = now_iso()
            sets = ["status = ?", "updated_at = ?"]
            params: list[Any] = [safe_status, timestamp]
            if before_snapshot is not None:
                sets.append("before_snapshot = ?")
                params.append(before_snapshot)
            if applied_content_hash is not None:
                sets.append("applied_content_hash = ?")
                params.append(applied_content_hash)
            params.extend([revision_id, project_id])
            with self.conn:
                self.conn.execute(
                    f"UPDATE revisions SET {', '.join(sets)} WHERE id = ? AND project_id = ?",
                    params,
                )
            return self.get_revision(revision_id, project_id=project_id)

    def list_revisions_page(
        self,
        project_id: str,
        *,
        chapter_id: str | None = None,
        status: str | None = None,
        before: str | None = None,
        limit: int = 30,
    ) -> tuple[list[RevisionRecordResponse], bool, str | None, int]:
        """游标分页查询修订记录（取消全书 20 条上限，支持按 chapter_id / status 筛选）。"""
        safe_limit = max(1, min(100, int(limit or 30)))
        with self._lock:
            self.ensure_project(project_id)
            base_where = ["project_id = ?"]
            base_params: list[Any] = [project_id]
            if chapter_id:
                base_where.append("chapter_id = ?")
                base_params.append(chapter_id)
            if status:
                base_where.append("status = ?")
                base_params.append(status)

            total_row = self.conn.execute(
                "SELECT COUNT(*) AS cnt FROM revisions WHERE " + " AND ".join(base_where),
                base_params,
            ).fetchone()
            total = int(total_row["cnt"]) if total_row else 0

            where_parts = list(base_where)
            params = list(base_params)
            if before:
                cursor_row = self.conn.execute(
                    "SELECT rowid, created_at FROM revisions WHERE id = ? AND " + " AND ".join(base_where),
                    [before, *base_params],
                ).fetchone()
                if not cursor_row:
                    return [], False, None, total
                where_parts.append("(created_at < ? OR (created_at = ? AND rowid < ?))")
                params.extend([cursor_row["created_at"], cursor_row["created_at"], cursor_row["rowid"]])

            sql = (
                "SELECT * FROM revisions WHERE "
                + " AND ".join(where_parts)
                + " ORDER BY created_at DESC, rowid DESC LIMIT ?"
            )
            rows = self.conn.execute(sql, [*params, safe_limit + 1]).fetchall()

        has_more = len(rows) > safe_limit
        page_rows = rows[:safe_limit]
        items = [self._revision_from_row(row) for row in page_rows]
        before_cursor = items[-1].id if items and has_more else None
        return items, has_more, before_cursor, total

    def list_revisions(
        self,
        project_id: str,
        *,
        limit: int = 20,
        chapter_id: str | None = None,
        status: str | None = None,
    ) -> list[RevisionRecordResponse]:
        items, _, _, _ = self.list_revisions_page(
            project_id,
            chapter_id=chapter_id,
            status=status,
            limit=limit,
        )
        return items

    def _revision_from_row(self, row: sqlite3.Row) -> RevisionRecordResponse:
        keys = row.keys()
        raw_status = row["status"] if "status" in keys and row["status"] else "applied"
        safe_status = raw_status if raw_status in VALID_REVISION_STATUSES else "applied"
        raw_scope = row["scope"] if "scope" in keys and row["scope"] else "chapter"
        safe_scope = raw_scope if raw_scope in VALID_REVISION_SCOPES else "chapter"
        anchor_raw = loads(row["anchor_meta"], {}) if "anchor_meta" in keys else {}
        if not isinstance(anchor_raw, dict):
            anchor_raw = {}
        raw_intensity = row["polish_intensity"] if "polish_intensity" in keys and row["polish_intensity"] else "medium"
        safe_intensity = raw_intensity if raw_intensity in ("light", "medium", "deep") else "medium"
        prov_raw = loads(row["provenance_json"], {}) if "provenance_json" in keys else {}
        if not isinstance(prov_raw, dict):
            prov_raw = {}
        return RevisionRecordResponse(
            id=row["id"],
            runId=row["run_id"],
            projectId=row["project_id"],
            chapterId=row["chapter_id"],
            sourceText=row["source_text"],
            revisedText=row["revised_text"],
            changeSummary=loads(row["change_summary"], []),
            usedMaterialIds=loads(row["used_material_ids"], []),
            riskWarnings=loads(row["risk_warnings"], []),
            status=safe_status,
            scope=safe_scope,
            beforeSnapshot=row["before_snapshot"] if "before_snapshot" in keys and row["before_snapshot"] else "",
            baseContentHash=row["base_content_hash"] if "base_content_hash" in keys and row["base_content_hash"] else "",
            appliedContentHash=row["applied_content_hash"] if "applied_content_hash" in keys and row["applied_content_hash"] else "",
            sourceEngine=row["source_engine"] if "source_engine" in keys and row["source_engine"] else "fusion",
            anchorMeta=anchor_raw,
            polishIntensity=safe_intensity,
            provenance=prov_raw,
            createdAt=row["created_at"],
            updatedAt=row["updated_at"] if "updated_at" in keys and row["updated_at"] else row["created_at"],
        )

    # ─── 伏笔事件（里程碑 4 提取/一致性 + v1.2 B-03 双表联动闭环） ────

    def record_foreshadowing_event(
        self,
        project_id: str,
        chapter_id: str,
        chapter_order: int | None,
        action: str,
        description: str,
        *,
        foreshadow_id: str | None = None,
        sync_status: str = "pending",
    ) -> str:
        """记录一条伏笔事件（planted/advancing/resolved），返回事件 id。"""
        safe_sync = sync_status if sync_status in VALID_FORESHADOW_SYNC_STATUSES else "pending"
        with self._lock:
            event_id = f"foreshadow-{uuid.uuid4().hex[:12]}"
            timestamp = now_iso()
            with self.conn:
                self.conn.execute(
                    """
                    INSERT INTO foreshadowing_events
                        (id, project_id, chapter_id, chapter_order, action, description, foreshadow_id, sync_status, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        event_id,
                        project_id,
                        chapter_id,
                        int(chapter_order) if chapter_order is not None else None,
                        action,
                        (description or "").strip(),
                        foreshadow_id,
                        safe_sync,
                        timestamp,
                    ),
                )
            return event_id

    def clear_foreshadowing_events(self, chapter_id: str, project_id: str | None = None) -> None:
        """删除指定章节的全部伏笔事件（供 extract_and_update 幂等重写本章事件）。

        P1-1：extract_and_update 每次全量回写本章事件，写前必须先清旧记录，
        否则重复 extract 会把 foreshadowingProgress 翻倍累积。
        """
        with self._lock:
            with self.conn:
                if project_id is not None:
                    self.conn.execute(
                        "DELETE FROM foreshadowing_events WHERE project_id = ? AND chapter_id = ?",
                        (project_id, chapter_id),
                    )
                else:
                    self.conn.execute(
                        "DELETE FROM foreshadowing_events WHERE chapter_id = ?",
                        (chapter_id,),
                    )

    def replace_foreshadowing_events(
        self,
        chapter_id: str,
        project_id: str,
        events: list[dict],
        *,
        sync_to_ledger: bool = True,
    ) -> None:
        """单事务内全量替换本章伏笔事件（P1-1 + v1.2 B-03 双表联动）。

        action 合法集扩展为 {planted, advancing, resolved}；落库后默认触发
        sync_foreshadow_events_to_ledger（planted/advancing 精确匹配单向推进且追加轨迹，
        resolved 一律保留台账原态并挂 sync_status='pending' 严防 AI 误关）。
        """
        with self._lock:
            timestamp = now_iso()
            with self.conn:
                self.conn.execute(
                    "DELETE FROM foreshadowing_events WHERE project_id = ? AND chapter_id = ?",
                    (project_id, chapter_id),
                )
                for ev in events or []:
                    action = str(ev.get("action") or "").strip().lower()
                    description = (ev.get("description") or "").strip()
                    if action not in VALID_FORESHADOW_EVENT_ACTIONS or not description:
                        continue
                    order = ev.get("chapter_order")
                    if order is None:
                        order = ev.get("chapterOrder")
                    raw_fid = ev.get("foreshadow_id") or ev.get("foreshadowId")
                    fid = str(raw_fid).strip() if raw_fid else None
                    raw_sync = str(ev.get("sync_status") or ev.get("syncStatus") or "pending").strip().lower()
                    sync_st = raw_sync if raw_sync in VALID_FORESHADOW_SYNC_STATUSES else "pending"
                    event_id = f"foreshadow-{uuid.uuid4().hex[:12]}"
                    self.conn.execute(
                        """
                        INSERT INTO foreshadowing_events
                            (id, project_id, chapter_id, chapter_order, action, description, foreshadow_id, sync_status, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            event_id,
                            project_id,
                            chapter_id,
                            int(order) if order is not None else None,
                            action,
                            description,
                            fid,
                            sync_st,
                            timestamp,
                        ),
                    )
        if sync_to_ledger:
            self.sync_foreshadow_events_to_ledger(project_id, chapter_id=chapter_id)

    @staticmethod
    def _append_advance_node(
        existing_nodes: list,
        *,
        chapter_id: str | None,
        chapter_order: int | None,
        action: str,
        note: str,
        recorded_at: str,
    ) -> list:
        """追加去重模式写入伏笔推进轨迹，严禁覆盖抹除早期埋设与推进记录（B-03）。"""
        nodes = list(existing_nodes) if isinstance(existing_nodes, list) else []
        clean_note = (note or "").strip()
        for item in nodes:
            if (
                isinstance(item, dict)
                and item.get("chapterId") == chapter_id
                and str(item.get("note") or "").strip() == clean_note
                and str(item.get("action") or "") == action
            ):
                return nodes
        nodes.append(
            {
                "chapterId": chapter_id,
                "chapterOrder": chapter_order,
                "action": action,
                "note": clean_note,
                "recordedAt": recorded_at,
            }
        )
        return nodes

    def sync_foreshadow_events_to_ledger(
        self,
        project_id: str,
        *,
        chapter_id: str | None = None,
    ) -> dict[str, int]:
        """伏笔双表联动闭环（RFC v1.1.0 §2.6 / B-03 / AC-07）：
        1. 精确命中台账（显式 foreshadow_id 或唯一命中非空 code / 完整 title）且 action ∈ {planted, advancing}：
           单向推进 untriggered → planted → advancing（已 resolved/abandoned 绝不倒退），
           以追加去重模式写入 advance_nodes，首次埋设回填 planted_chapter_id，事件置 synced；
        2. 任何 action == 'resolved' 的提取事件：严禁自动关闭台账！保留台账原状态，
           关联 foreshadow_id（若命中）并保持 sync_status = 'pending' 待作者审批；
        3. 模糊/未匹配新线索：保持 sync_status = 'pending' 待前端人工处理。
        """
        synced_count = 0
        pending_count = 0
        resolved_pending = 0
        timestamp = now_iso()

        with self._lock:
            self.ensure_project(project_id)
            where = ["project_id = ?", "sync_status = 'pending'"]
            params: list[Any] = [project_id]
            if chapter_id is not None:
                where.append("chapter_id = ?")
                params.append(chapter_id)
            ev_rows = self.conn.execute(
                "SELECT * FROM foreshadowing_events WHERE "
                + " AND ".join(where)
                + " ORDER BY COALESCE(chapter_order, 0) ASC, created_at ASC",
                params,
            ).fetchall()
            if not ev_rows:
                return {"synced": 0, "pending": 0, "resolvedPendingApproval": 0}

            ledger_rows = self.conn.execute(
                "SELECT * FROM foreshadows WHERE project_id = ?",
                (project_id,),
            ).fetchall()
            ledger_by_id: dict[str, dict[str, Any]] = {}
            for lr in ledger_rows:
                item = self._hier_decode("foreshadows", self._row_dict(lr))
                ledger_by_id[str(item["id"])] = item

            def _match_ledger(ev_row: sqlite3.Row) -> dict[str, Any] | None:
                explicit_fid = str(ev_row["foreshadow_id"] or "").strip() if "foreshadow_id" in ev_row.keys() else ""
                if explicit_fid and explicit_fid in ledger_by_id:
                    return ledger_by_id[explicit_fid]
                desc = str(ev_row["description"] or "").strip()
                if not desc:
                    return None
                # 1) 精确命中非空 code（如 F001 / F-014）
                code_hits: list[dict[str, Any]] = []
                for f in ledger_by_id.values():
                    code = str(f.get("code") or "").strip()
                    if code and re.search(rf"(?<![A-Za-z0-9]){re.escape(code)}(?![A-Za-z0-9])", desc, flags=re.IGNORECASE):
                        code_hits.append(f)
                if len(code_hits) == 1:
                    return code_hits[0]
                if len(code_hits) > 1:
                    return None
                # 2) 唯一命中完整 title
                title_hits: list[dict[str, Any]] = []
                for f in ledger_by_id.values():
                    ftitle = str(f.get("title") or "").strip()
                    if ftitle and len(ftitle) >= 2 and ftitle in desc:
                        title_hits.append(f)
                if len(title_hits) == 1:
                    return title_hits[0]
                return None

            with self.conn:
                for ev in ev_rows:
                    matched = _match_ledger(ev)
                    action = str(ev["action"] or "").strip().lower()
                    if matched is None:
                        pending_count += 1
                        continue
                    fid = str(matched["id"])

                    # B-03 防 AI 误关 resolved 硬红线：绝不自动关闭台账！
                    if action == "resolved":
                        self.conn.execute(
                            "UPDATE foreshadowing_events SET foreshadow_id = ?, sync_status = 'pending' WHERE id = ? AND project_id = ?",
                            (fid, ev["id"], project_id),
                        )
                        pending_count += 1
                        resolved_pending += 1
                        continue

                    if action in ("planted", "advancing"):
                        cur_status = str(matched.get("status") or "untriggered")
                        next_status = cur_status
                        if cur_status not in ("resolved", "abandoned"):
                            if action == "planted" and cur_status == "untriggered":
                                next_status = "planted"
                            elif action == "advancing" and cur_status in ("untriggered", "planted", "deferred"):
                                next_status = "advancing"
                        next_planted_ch = matched.get("plantedChapterId")
                        if not next_planted_ch and action == "planted":
                            next_planted_ch = ev["chapter_id"]
                        next_nodes = self._append_advance_node(
                            matched.get("advanceNodes") or [],
                            chapter_id=ev["chapter_id"],
                            chapter_order=ev["chapter_order"],
                            action=action,
                            note=ev["description"],
                            recorded_at=timestamp,
                        )
                        self.conn.execute(
                            """
                            UPDATE foreshadows
                            SET status = ?, planted_chapter_id = ?, advance_nodes = ?, updated_at = ?
                            WHERE id = ? AND project_id = ?
                            """,
                            (next_status, next_planted_ch, dumps(next_nodes), timestamp, fid, project_id),
                        )
                        matched["status"] = next_status
                        matched["plantedChapterId"] = next_planted_ch
                        matched["advanceNodes"] = next_nodes
                        self.conn.execute(
                            "UPDATE foreshadowing_events SET foreshadow_id = ?, sync_status = 'synced' WHERE id = ? AND project_id = ?",
                            (fid, ev["id"], project_id),
                        )
                        synced_count += 1
                        logger.info(
                            "foreshadow_sync_resolved action=auto_synced to_status=%s project_id=%s",
                            next_status,
                            project_id,
                        )
                    else:
                        pending_count += 1

        return {
            "synced": synced_count,
            "pending": pending_count,
            "resolvedPendingApproval": resolved_pending,
        }

    def resolve_foreshadow_event_sync(
        self,
        project_id: str,
        event_id: str,
        action: str,
        *,
        foreshadow_id: str | None = None,
        title: str | None = None,
        layer: str | None = None,
    ) -> dict[str, Any]:
        """人工审批 pending 伏笔事件（RFC v1.1.0 §3.2 B / B-03 / AC-07）：
        - confirm_resolve：确认回收（台账置 resolved + 回填 actual_resolve_chapter_id + 追加轨迹 + 事件置 synced）
        - mark_advancing：仅记为阶段推进（台账推进/保持 advancing + 追加轨迹 + 事件置 synced）
        - link：关联已有台账（安全单向推进 + 追加轨迹 + 事件置 synced）
        - promote：转为新伏笔台账（新建 foreshadows 行 + 事件置 synced）
        - ignore：忽略该线索（事件置 ignored，台账不动）
        """
        allowed_actions = {"confirm_resolve", "mark_advancing", "link", "promote", "ignore"}
        if action not in allowed_actions:
            raise ValueError(f"不支持的伏笔同步动作: {action}")
        timestamp = now_iso()

        with self._lock:
            self.ensure_project(project_id)
            ev_row = self.conn.execute(
                "SELECT * FROM foreshadowing_events WHERE id = ? AND project_id = ?",
                (event_id, project_id),
            ).fetchone()
            if not ev_row:
                logger.warning(
                    "security_guard_triggered guard=idor http_status=404 table=foreshadowing_events project_id=%s",
                    project_id,
                )
                raise KeyError(f"Foreshadowing event not found: {event_id}")

            updated_foreshadow: dict[str, Any] | None = None
            target_fid = str(foreshadow_id or ev_row["foreshadow_id"] or "").strip()

            def _load_target_ledger(fid_val: str) -> dict[str, Any]:
                if not fid_val:
                    raise ValueError("必须指定目标 foreshadowId")
                lr = self.conn.execute(
                    "SELECT * FROM foreshadows WHERE id = ? AND project_id = ?",
                    (fid_val, project_id),
                ).fetchone()
                if not lr:
                    logger.warning(
                        "security_guard_triggered guard=idor http_status=404 table=foreshadows project_id=%s",
                        project_id,
                    )
                    raise KeyError(f"Foreshadow not found: {fid_val}")
                return self._hier_decode("foreshadows", self._row_dict(lr))

            with self.conn:
                if action == "ignore":
                    self.conn.execute(
                        "UPDATE foreshadowing_events SET sync_status = 'ignored' WHERE id = ? AND project_id = ?",
                        (event_id, project_id),
                    )
                    logger.info(
                        "foreshadow_sync_resolved action=ignore to_status=ignored project_id=%s",
                        project_id,
                    )
                elif action == "confirm_resolve":
                    ledger = _load_target_ledger(target_fid)
                    next_nodes = self._append_advance_node(
                        ledger.get("advanceNodes") or [],
                        chapter_id=ev_row["chapter_id"],
                        chapter_order=ev_row["chapter_order"],
                        action="resolved",
                        note=ev_row["description"],
                        recorded_at=timestamp,
                    )
                    self.conn.execute(
                        """
                        UPDATE foreshadows
                        SET status = 'resolved', actual_resolve_chapter_id = ?, advance_nodes = ?, updated_at = ?
                        WHERE id = ? AND project_id = ?
                        """,
                        (ev_row["chapter_id"], dumps(next_nodes), timestamp, target_fid, project_id),
                    )
                    self.conn.execute(
                        "UPDATE foreshadowing_events SET foreshadow_id = ?, sync_status = 'synced' WHERE id = ? AND project_id = ?",
                        (target_fid, event_id, project_id),
                    )
                    lr = self.conn.execute(
                        "SELECT * FROM foreshadows WHERE id = ? AND project_id = ?",
                        (target_fid, project_id),
                    ).fetchone()
                    updated_foreshadow = self._hier_decode("foreshadows", self._row_dict(lr))
                    logger.info(
                        "foreshadow_sync_resolved action=confirm_resolve to_status=resolved project_id=%s",
                        project_id,
                    )
                elif action == "mark_advancing":
                    ledger = _load_target_ledger(target_fid)
                    cur_status = str(ledger.get("status") or "untriggered")
                    next_status = cur_status if cur_status in ("resolved", "abandoned") else "advancing"
                    next_nodes = self._append_advance_node(
                        ledger.get("advanceNodes") or [],
                        chapter_id=ev_row["chapter_id"],
                        chapter_order=ev_row["chapter_order"],
                        action="advancing",
                        note=ev_row["description"],
                        recorded_at=timestamp,
                    )
                    self.conn.execute(
                        """
                        UPDATE foreshadows
                        SET status = ?, advance_nodes = ?, updated_at = ?
                        WHERE id = ? AND project_id = ?
                        """,
                        (next_status, dumps(next_nodes), timestamp, target_fid, project_id),
                    )
                    self.conn.execute(
                        "UPDATE foreshadowing_events SET foreshadow_id = ?, sync_status = 'synced' WHERE id = ? AND project_id = ?",
                        (target_fid, event_id, project_id),
                    )
                    lr = self.conn.execute(
                        "SELECT * FROM foreshadows WHERE id = ? AND project_id = ?",
                        (target_fid, project_id),
                    ).fetchone()
                    updated_foreshadow = self._hier_decode("foreshadows", self._row_dict(lr))
                    logger.info(
                        "foreshadow_sync_resolved action=mark_advancing to_status=%s project_id=%s",
                        next_status,
                        project_id,
                    )
                elif action == "link":
                    ledger = _load_target_ledger(target_fid)
                    ev_act = str(ev_row["action"] or "planted").lower()
                    cur_status = str(ledger.get("status") or "untriggered")
                    next_status = cur_status
                    if cur_status not in ("resolved", "abandoned"):
                        if ev_act == "planted" and cur_status == "untriggered":
                            next_status = "planted"
                        elif ev_act == "advancing" and cur_status in ("untriggered", "planted", "deferred"):
                            next_status = "advancing"
                    next_planted = ledger.get("plantedChapterId") or (ev_row["chapter_id"] if ev_act == "planted" else None)
                    next_nodes = self._append_advance_node(
                        ledger.get("advanceNodes") or [],
                        chapter_id=ev_row["chapter_id"],
                        chapter_order=ev_row["chapter_order"],
                        action=ev_act,
                        note=ev_row["description"],
                        recorded_at=timestamp,
                    )
                    self.conn.execute(
                        """
                        UPDATE foreshadows
                        SET status = ?, planted_chapter_id = ?, advance_nodes = ?, updated_at = ?
                        WHERE id = ? AND project_id = ?
                        """,
                        (next_status, next_planted, dumps(next_nodes), timestamp, target_fid, project_id),
                    )
                    self.conn.execute(
                        "UPDATE foreshadowing_events SET foreshadow_id = ?, sync_status = 'synced' WHERE id = ? AND project_id = ?",
                        (target_fid, event_id, project_id),
                    )
                    lr = self.conn.execute(
                        "SELECT * FROM foreshadows WHERE id = ? AND project_id = ?",
                        (target_fid, project_id),
                    ).fetchone()
                    updated_foreshadow = self._hier_decode("foreshadows", self._row_dict(lr))
                    logger.info(
                        "foreshadow_sync_resolved action=link to_status=%s project_id=%s",
                        next_status,
                        project_id,
                    )
                elif action == "promote":
                    new_fid = f"fore-{uuid.uuid4().hex[:10]}"
                    norm_layer = (
                        normalize_enum_value("layer", layer, VALID_FORESHADOW_LAYERS, FORESHADOW_LAYER_ALIASES)
                        if layer
                        else "mid"
                    )
                    ev_act = str(ev_row["action"] or "planted").lower()
                    init_status = "advancing" if ev_act == "advancing" else "planted"
                    new_title = (title or "").strip()[:120] or str(ev_row["description"] or "新伏笔")[:80]
                    init_nodes = self._append_advance_node(
                        [],
                        chapter_id=ev_row["chapter_id"],
                        chapter_order=ev_row["chapter_order"],
                        action=ev_act,
                        note=ev_row["description"],
                        recorded_at=timestamp,
                    )
                    self.conn.execute(
                        """
                        INSERT INTO foreshadows (
                            id, project_id, code, layer, title, surface_trace,
                            status, planted_chapter_id, advance_nodes, sort_order, created_at, updated_at
                        ) VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, 0, ?, ?)
                        """,
                        (
                            new_fid,
                            project_id,
                            norm_layer,
                            new_title,
                            ev_row["description"],
                            init_status,
                            ev_row["chapter_id"],
                            dumps(init_nodes),
                            timestamp,
                            timestamp,
                        ),
                    )
                    self.conn.execute(
                        "UPDATE foreshadowing_events SET foreshadow_id = ?, sync_status = 'synced' WHERE id = ? AND project_id = ?",
                        (new_fid, event_id, project_id),
                    )
                    lr = self.conn.execute(
                        "SELECT * FROM foreshadows WHERE id = ? AND project_id = ?",
                        (new_fid, project_id),
                    ).fetchone()
                    updated_foreshadow = self._hier_decode("foreshadows", self._row_dict(lr))
                    logger.info(
                        "foreshadow_sync_resolved action=promote to_status=%s project_id=%s",
                        init_status,
                        project_id,
                    )

            updated_ev_row = self.conn.execute(
                "SELECT * FROM foreshadowing_events WHERE id = ? AND project_id = ?",
                (event_id, project_id),
            ).fetchone()
            ev_keys = updated_ev_row.keys()
            updated_ev = {
                "id": updated_ev_row["id"],
                "project_id": updated_ev_row["project_id"],
                "chapter_id": updated_ev_row["chapter_id"],
                "chapter_order": updated_ev_row["chapter_order"],
                "action": updated_ev_row["action"],
                "description": updated_ev_row["description"],
                "foreshadow_id": updated_ev_row["foreshadow_id"] if "foreshadow_id" in ev_keys else None,
                "sync_status": updated_ev_row["sync_status"] if "sync_status" in ev_keys else "pending",
                "created_at": updated_ev_row["created_at"],
            }
            return {"event": updated_ev, "foreshadow": updated_foreshadow}

    def list_foreshadowing_events(self, project_id: str) -> list[dict]:
        """按 chapter_order、created_at 升序返回全部伏笔事件。"""
        rows = self.conn.execute(
            """
            SELECT * FROM foreshadowing_events
            WHERE project_id = ?
            ORDER BY COALESCE(chapter_order, 0) ASC, created_at ASC
            """,
            (project_id,),
        ).fetchall()
        out: list[dict] = []
        for row in rows:
            keys = row.keys()
            out.append(
                {
                    "id": row["id"],
                    "project_id": row["project_id"],
                    "chapter_id": row["chapter_id"],
                    "chapter_order": row["chapter_order"],
                    "action": row["action"],
                    "description": row["description"],
                    "foreshadow_id": row["foreshadow_id"] if "foreshadow_id" in keys else None,
                    "sync_status": row["sync_status"] if "sync_status" in keys and row["sync_status"] else "pending",
                    "created_at": row["created_at"],
                }
            )
        return out

    def list_unresolved_foreshadowing(self, project_id: str) -> list[dict]:
        """返回所有未回收的 planted 事件：planted 列表 − 已在 resolved 中匹配的。

        匹配规则（宽松）：planted.description 与某 resolved.description 文本相似
        （一方包含另一方，或子串重合），即视为已回收。简化逻辑即可。
        """
        events = self.list_foreshadowing_events(project_id)
        planted = [e for e in events if e.get("action") == "planted"]
        resolved = [e for e in events if e.get("action") == "resolved"]

        def _similar(a: str, b: str) -> bool:
            # P1-2：放宽匹配以减少漏报——token 长度阈值 4→3，命中数 ≥2→≥1，
            # 让“纸条上的笔迹” vs “纸条”这类短词也能匹配上，避免伏笔被误判为未回收。
            # 整串互为子串仍算相似。
            a = (a or "").strip()
            b = (b or "").strip()
            if not a or not b:
                return False
            if a in b or b in a:
                return True
            toks_a = [t for t in re.split(r"[，,\s。；;！!？?\-—]+", a) if t and len(t) >= 3]
            hits = sum(1 for tok in toks_a if tok in b)
            return hits >= 1

        unresolved: list[dict] = []
        for p in planted:
            pdesc = p.get("description", "")
            if not any(_similar(pdesc, r.get("description", "")) for r in resolved):
                unresolved.append(p)
        return unresolved

    # ─── v1.3 主编审稿持久化 CRUD（M3-3） ────────────────────────

    def save_editor_review(
        self,
        *,
        project_id: str,
        chapter_id: str,
        chapter_content_hash: str,
        overall_score: int,
        dimensions: dict[str, Any],
        summary: str,
        annotations: list[dict[str, Any]],
        source: str = "llm",
    ) -> dict[str, Any]:
        review_id = f"erev-{uuid.uuid4().hex[:12]}"
        timestamp = now_iso()
        with self._lock:
            self.get_chapter(project_id, chapter_id)
            with self.conn:
                self.conn.execute(
                    """
                    INSERT INTO chapter_editor_reviews (
                        id, project_id, chapter_id, chapter_content_hash,
                        overall_score, dimensions_json, summary, annotations_json,
                        source, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        review_id,
                        project_id,
                        chapter_id,
                        chapter_content_hash,
                        max(0, min(100, int(overall_score))),
                        dumps(dimensions),
                        summary,
                        dumps(annotations),
                        source or "llm",
                        timestamp,
                    ),
                )
        return self.get_editor_review(project_id, review_id, chapter_id=chapter_id)

    def _editor_review_from_row(self, row: sqlite3.Row) -> dict[str, Any]:
        dims = loads(row["dimensions_json"], {})
        if not isinstance(dims, dict):
            dims = {}
        anns = loads(row["annotations_json"], [])
        if not isinstance(anns, list):
            anns = []
        chapter_tag = "regular"
        meta = dims.get("_meta")
        if isinstance(meta, dict) and meta.get("chapterTag"):
            chapter_tag = str(meta["chapterTag"])
            dims = {k: v for k, v in dims.items() if k != "_meta"}
        return {
            "id": row["id"],
            "projectId": row["project_id"],
            "chapterId": row["chapter_id"],
            "chapterContentHash": row["chapter_content_hash"] or "",
            "chapterTag": chapter_tag,
            "reviewMode": "full_llm",
            "overallScore": int(row["overall_score"] or 0),
            "dimensions": dims,
            "summary": row["summary"] or "",
            "annotations": anns,
            "source": row["source"] or "llm",
            "createdAt": row["created_at"] or "",
        }

    def get_editor_review(
        self,
        project_id: str,
        review_id: str,
        *,
        chapter_id: str | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            if chapter_id is not None:
                row = self.conn.execute(
                    "SELECT * FROM chapter_editor_reviews WHERE id = ? AND project_id = ? AND chapter_id = ?",
                    (review_id, project_id, chapter_id),
                ).fetchone()
            else:
                row = self.conn.execute(
                    "SELECT * FROM chapter_editor_reviews WHERE id = ? AND project_id = ?",
                    (review_id, project_id),
                ).fetchone()
        if not row:
            raise KeyError(f"Editor review not found: {review_id}")
        return self._editor_review_from_row(row)

    def list_editor_reviews(
        self,
        project_id: str,
        chapter_id: str,
        *,
        limit: int = 5,
    ) -> list[dict[str, Any]]:
        safe_limit = max(1, min(50, int(limit or 5)))
        with self._lock:
            self.get_chapter(project_id, chapter_id)
            rows = self.conn.execute(
                """
                SELECT * FROM chapter_editor_reviews
                WHERE project_id = ? AND chapter_id = ?
                ORDER BY created_at DESC, rowid DESC
                LIMIT ?
                """,
                (project_id, chapter_id, safe_limit),
            ).fetchall()
        return [self._editor_review_from_row(r) for r in rows]
