from __future__ import annotations

import json
import re
import sqlite3
import threading
import uuid
from collections import Counter, defaultdict
from collections.abc import Iterable
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ..schemas import (
    DomainError,
    MaterialHit,
    MaterialLibraryResponse,
    MaterialSearchRequest,
    MaterialSearchResponse,
)
from .sqlite_utils import ThreadLocalSQLiteMixin


# ─── v1.3 6 大标准文笔分类 ↔ 存量 16 细分类型完整双向映射（RFC §3.2 B-02） ───

STANDARD_MATERIAL_CATEGORIES: tuple[str, ...] = (
    "环境渲染",
    "动作打斗",
    "神态心理",
    "对话潜台词",
    "情绪张力与反转",
    "金句比喻",
)

STANDARD_TO_LEGACY_CATEGORIES: dict[str, tuple[str, ...]] = {
    "环境渲染": ("环境描写", "环境烘托", "感官描写"),
    "动作打斗": ("动作描写", "状态描写"),
    "神态心理": ("心理描写", "人物描写", "情感表达"),
    "对话潜台词": ("对话标签", "对话技巧"),
    "情绪张力与反转": ("转折铺垫", "高潮描写", "开篇引入", "结尾收束"),
    "金句比喻": ("修辞技巧", "侧面烘托"),
}

LEGACY_TO_STANDARD_CATEGORY: dict[str, str] = {
    legacy: standard
    for standard, legacy_list in STANDARD_TO_LEGACY_CATEGORIES.items()
    for legacy in legacy_list
}

VALID_MATERIAL_CATEGORIES: frozenset[str] = frozenset(
    set(STANDARD_MATERIAL_CATEGORIES) | set(LEGACY_TO_STANDARD_CATEGORY.keys())
)


class MaterialInvalidCategoryError(DomainError):
    """Raised when a submitted material category is not in the 6 standard or 16 legacy allowlist."""

    status_code: int = 400
    code: str = "MATERIAL_INVALID_CATEGORY"

    def __init__(self, detail: str = "素材分类无效，请从六大标准文笔分类中选择。") -> None:
        super().__init__(detail)


def expand_material_categories(categories: Iterable[str]) -> set[str]:
    """Expand categories bidirectionally across v1.3 6-class and legacy 16-class taxonomy (0 missed recall)."""
    expanded: set[str] = set()
    for raw in categories or []:
        cat = str(raw or "").strip()
        if not cat:
            continue
        expanded.add(cat)
        if cat in STANDARD_TO_LEGACY_CATEGORIES:
            expanded.update(STANDARD_TO_LEGACY_CATEGORIES[cat])
        elif cat in LEGACY_TO_STANDARD_CATEGORY:
            std = LEGACY_TO_STANDARD_CATEGORY[cat]
            expanded.add(std)
            expanded.update(STANDARD_TO_LEGACY_CATEGORIES[std])
    return expanded


def validate_material_category(category: str) -> str:
    """Validate category against 6 standard + 16 legacy allowlist (raises MaterialInvalidCategoryError)."""
    cat = str(category or "").strip()
    if cat in VALID_MATERIAL_CATEGORIES:
        return cat
    raise MaterialInvalidCategoryError()


PROBLEM_TO_CATEGORIES: dict[str, list[str]] = {
    "AI味重": ["动作描写", "心理描写", "人物描写", "修辞技巧", "动作打斗", "神态心理", "金句比喻"],
    "情绪直白": ["情感表达", "心理描写", "人物描写", "神态心理"],
    "动作单薄": ["动作描写", "状态描写", "人物描写", "动作打斗"],
    "对话干": ["对话标签", "对话技巧", "人物描写", "对话潜台词"],
    "节奏平": ["转折铺垫", "高潮描写", "结尾收束", "情绪张力与反转"],
    "转折生硬": ["转折铺垫", "环境烘托", "心理描写", "情绪张力与反转"],
    "场景空": ["环境描写", "环境烘托", "感官描写", "环境渲染"],
    "爽点不足": ["高潮描写", "侧面烘托", "心理描写", "情绪张力与反转", "金句比喻"],
    "开头平": ["开篇引入", "环境烘托", "转折铺垫", "情绪张力与反转", "环境渲染"],
    "结尾弱": ["结尾收束", "转折铺垫", "心理描写", "情绪张力与反转"],
    "信息解释生硬": ["对话技巧", "心理描写", "转折铺垫", "对话潜台词"],
}

CATEGORY_HINTS: dict[str, str] = {
    "环境渲染": "用光线、声音、气味、温度与物件锚点侧面烘托气氛，避免空泛氛围形容词。",
    "动作打斗": "用短促动词与连续身体反应替代抽象说明，拉升画面感与节奏速度。",
    "神态心理": "用微表情、停顿、呼吸与反问外化内心波动，杜绝直白情绪标签。",
    "对话潜台词": "给对白配上动作停顿、话锋试探与言外之意，避免百科式问答。",
    "情绪张力与反转": "先压低预期或制造信息差，再以反差结果与余波放大爽点或悬念。",
    "金句比喻": "用具体原创意象与精准对比提升辨识度，拒绝陈旧套话比喻。",
    "感官描写": "调动听觉、触觉、嗅觉与温度细节，让场景落地可感。",
    "动作描写": "用短促动作替代抽象说明，让人物反应更有画面。",
    "心理描写": "用推理、迟疑、反问或微表情承载心理变化。",
    "人物描写": "用神态、姿态和旁观者反应凸显人物状态。",
    "情感表达": "避免直接说情绪，改用动作停顿和细节反应。",
    "对话标签": "为对白补充语气、动作和停顿，避免问答感。",
    "对话技巧": "让对白同时推进信息、关系和潜台词。",
    "转折铺垫": "先压低预期或建立常识，再制造反差转折。",
    "高潮描写": "用数量级、旁观者震惊和反常识结果放大爽点。",
    "环境描写": "补充光线、声音、物件和空间锚点。",
    "环境烘托": "让环境变化服务于情绪和悬念升级。",
    "结尾收束": "用悬念、余味或新问题结束段落。",
    "修辞技巧": "用比喻、反差和节奏变化降低模板感。",
    "开篇引入": "用异常、冲突或问题钩住读者。",
    "侧面烘托": "用他人的反应反衬核心事件的冲击。",
}

TOKEN_PATTERN = re.compile(r"[\u4e00-\u9fffA-Za-z0-9]+")


def normalize_avoid_ai_words(value: Any) -> str:
    """Normalize LLM/JSON avoidAiWords (str or list/tuple) into clean '、'-joined text."""
    if value is None:
        return ""
    if isinstance(value, (list, tuple)):
        return "、".join(s for item in value if (s := str(item or "").strip()))
    return str(value).strip()


def _normalize_text(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


def _tokens(text: str) -> list[str]:
    raw = TOKEN_PATTERN.findall(text or "")
    words: list[str] = []
    for item in raw:
        if len(item) <= 2:
            words.append(item)
        else:
            words.append(item)
            for i in range(0, max(0, len(item) - 1), 2):
                words.append(item[i:i + 2])
    return [w for w in words if w]


def _copy_risk(material_type: str, text: str) -> str:
    length = len(text)
    if material_type == "word":
        return "low"
    if material_type == "paragraph-template":
        return "high"
    if length > 20:
        return "high"
    return "medium"


def _quality_score(material: dict[str, Any], duplicate_count: int = 1) -> int:
    text = str(material.get("text") or "")
    usage = str(material.get("usage") or "")
    examples = material.get("examples") or []
    score = 50
    if usage:
        score += 15
    if examples:
        score += 10
    if material.get("category"):
        score += 10
    if 2 <= len(text) <= 40:
        score += 10
    if len(text) <= 1 and not usage:
        score -= 20
    if len(text) > 60:
        score -= 10
    if duplicate_count > 10:
        score -= 10
    return max(0, min(100, score))


class MaterialLibraryService(ThreadLocalSQLiteMixin):
    """一阶段素材库服务：导入素材包、去重、评分和本地检索。"""

    def __init__(self, db_path: Path):
        self.db_path = db_path
        self._init_sqlite_store(self.db_path, busy_timeout_ms=5000)
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            with self.conn:
                self.conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS material_libraries (
                        id TEXT PRIMARY KEY,
                        project_id TEXT NOT NULL,
                        name TEXT NOT NULL,
                        description TEXT NOT NULL DEFAULT '',
                        source_file_name TEXT NOT NULL DEFAULT '',
                        item_count INTEGER NOT NULL DEFAULT 0,
                        type_counts TEXT NOT NULL DEFAULT '{}',
                        category_counts TEXT NOT NULL DEFAULT '{}',
                        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );

                    CREATE TABLE IF NOT EXISTS materials (
                        id TEXT PRIMARY KEY,
                        library_id TEXT NOT NULL,
                        external_id TEXT NOT NULL DEFAULT '',
                        type TEXT NOT NULL,
                        text TEXT NOT NULL,
                        category TEXT NOT NULL,
                        subcategory TEXT NOT NULL DEFAULT '',
                        usage TEXT NOT NULL DEFAULT '',
                        avoid_ai_words TEXT NOT NULL DEFAULT '',
                        examples TEXT NOT NULL DEFAULT '[]',
                        normalized_text TEXT NOT NULL,
                        quality_score INTEGER NOT NULL DEFAULT 0,
                        copy_risk TEXT NOT NULL DEFAULT 'unknown',
                        duplicate_count INTEGER NOT NULL DEFAULT 1,
                        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        FOREIGN KEY(library_id) REFERENCES material_libraries(id)
                    );

                    CREATE INDEX IF NOT EXISTS idx_materials_library ON materials(library_id);
                    CREATE INDEX IF NOT EXISTS idx_materials_category ON materials(category);
                    CREATE INDEX IF NOT EXISTS idx_materials_type ON materials(type);
                    CREATE UNIQUE INDEX IF NOT EXISTS idx_materials_unique ON materials(library_id, type, normalized_text, category);

                    CREATE TABLE IF NOT EXISTS project_material_libraries (
                        project_id TEXT NOT NULL,
                        library_id TEXT NOT NULL,
                        purpose TEXT NOT NULL DEFAULT 'fusion',
                        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        PRIMARY KEY(project_id, library_id)
                    );
                    CREATE INDEX IF NOT EXISTS idx_pml_project ON project_material_libraries(project_id);
                    CREATE INDEX IF NOT EXISTS idx_pml_library ON project_material_libraries(library_id);
                    """
                )
        self._migrate_v2()

    def _migrate_v2(self) -> None:
        """v1.3 幂等迁移（RFC §2.2）：扩列 source_mode / source_work / source_type / pain_points / is_starred。"""
        def _has_column(table: str, column: str) -> bool:
            cols = self.conn.execute(f"PRAGMA table_info({table})").fetchall()
            return any(c["name"] == column for c in cols)

        with self._lock:
            with self.conn:
                if not _has_column("material_libraries", "source_mode"):
                    self.conn.execute(
                        "ALTER TABLE material_libraries ADD COLUMN source_mode TEXT NOT NULL DEFAULT 'import'"
                    )
                if not _has_column("material_libraries", "source_work"):
                    self.conn.execute(
                        "ALTER TABLE material_libraries ADD COLUMN source_work TEXT NOT NULL DEFAULT ''"
                    )
                if not _has_column("materials", "source_type"):
                    self.conn.execute(
                        "ALTER TABLE materials ADD COLUMN source_type TEXT NOT NULL DEFAULT 'import'"
                    )
                if not _has_column("materials", "pain_points"):
                    self.conn.execute(
                        "ALTER TABLE materials ADD COLUMN pain_points TEXT NOT NULL DEFAULT '[]'"
                    )
                if not _has_column("materials", "is_starred"):
                    self.conn.execute(
                        "ALTER TABLE materials ADD COLUMN is_starred INTEGER NOT NULL DEFAULT 0"
                    )

    def import_file_path(self, file_path: str, project_id: str = "demo-project") -> MaterialLibraryResponse:
        path = Path(file_path)
        if not path.exists():
            raise FileNotFoundError(f"素材包不存在: {file_path}")
        data = json.loads(path.read_text(encoding="utf-8"))
        materials = data.get("materials", [])
        package = data.get("packageInfo", {})
        library_id = str(package.get("id") or f"library-{uuid.uuid4().hex[:12]}")
        name = str(package.get("name") or path.stem)
        description = str(package.get("description") or "")

        dedupe_counter: Counter[tuple[str, str, str]] = Counter()
        for item in materials:
            key = (str(item.get("type") or ""), _normalize_text(str(item.get("text") or "")), str(item.get("category") or ""))
            if key[1]:
                dedupe_counter[key] += 1

        type_counts: Counter[str] = Counter()
        category_counts: Counter[str] = Counter()
        inserted = 0
        with self._lock:
            with self.conn:
                self.conn.execute("DELETE FROM materials WHERE library_id = ?", (library_id,))
                self.conn.execute(
                    """
                    INSERT INTO material_libraries (
                        id, project_id, name, description, source_file_name, item_count, type_counts, category_counts
                    ) VALUES (?, ?, ?, ?, ?, 0, '{}', '{}')
                    ON CONFLICT(id) DO UPDATE SET
                        project_id = excluded.project_id,
                        name = excluded.name,
                        description = excluded.description,
                        source_file_name = excluded.source_file_name,
                        item_count = 0,
                        type_counts = '{}',
                        category_counts = '{}'
                    """,
                    (
                        library_id,
                        project_id,
                        name,
                        description,
                        path.name,
                    ),
                )
                for item in materials:
                    text = str(item.get("text") or "").strip()
                    material_type = str(item.get("type") or "custom").strip() or "custom"
                    category = str(item.get("category") or "未分类").strip() or "未分类"
                    normalized = _normalize_text(text)
                    if not normalized:
                        continue
                    duplicate_count = dedupe_counter[(material_type, normalized, category)]
                    examples = item.get("examples") if isinstance(item.get("examples"), list) else []
                    material_id = f"{library_id}:{material_type}:{inserted}"
                    try:
                        self.conn.execute(
                            """
                            INSERT INTO materials (
                                id, library_id, external_id, type, text, category, subcategory, usage,
                                avoid_ai_words, examples, normalized_text, quality_score, copy_risk, duplicate_count
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                material_id,
                                library_id,
                                str(item.get("id") or ""),
                                material_type,
                                text,
                                category,
                                str(item.get("subcategory") or ""),
                                str(item.get("usage") or ""),
                                normalize_avoid_ai_words(item.get("avoidAIWords") or item.get("avoidAiWords") or item.get("avoid_ai_words")),
                                json.dumps(examples, ensure_ascii=False),
                                normalized,
                                _quality_score(item, duplicate_count),
                                _copy_risk(material_type, text),
                                duplicate_count,
                            ),
                        )
                    except sqlite3.IntegrityError:
                        continue
                    inserted += 1
                    type_counts[material_type] += 1
                    category_counts[category] += 1

                self.conn.execute(
                    """
                    UPDATE material_libraries
                    SET item_count = ?, type_counts = ?, category_counts = ?
                    WHERE id = ?
                    """,
                    (
                        inserted,
                        json.dumps(dict(type_counts), ensure_ascii=False),
                        json.dumps(dict(category_counts), ensure_ascii=False),
                        library_id,
                    ),
                )
                # 导入即自动关联到当前项目
                self.conn.execute(
                    "INSERT OR IGNORE INTO project_material_libraries (project_id, library_id, purpose, created_at) VALUES (?, ?, ?, ?)",
                    (project_id, library_id, "fusion", datetime.now(timezone.utc).isoformat()),
                )
        return self.get_library(library_id)

    def get_library(self, library_id: str) -> MaterialLibraryResponse:
        row = self.conn.execute("SELECT * FROM material_libraries WHERE id = ?", (library_id,)).fetchone()
        if row is None:
            raise KeyError(f"素材库不存在: {library_id}")
        return self._row_to_library(row)

    def list_libraries(self) -> list[MaterialLibraryResponse]:
        rows = self.conn.execute("SELECT * FROM material_libraries ORDER BY created_at DESC").fetchall()
        return [self._row_to_library(row) for row in rows]

    def get_library_names(self, library_ids: Iterable[str]) -> dict[str, str]:
        ids = [str(lid).strip() for lid in (library_ids or []) if str(lid).strip()]
        if not ids:
            return {}
        placeholders = ",".join("?" for _ in ids)
        rows = self.conn.execute(
            f"SELECT id, name FROM material_libraries WHERE id IN ({placeholders})",
            ids,
        ).fetchall()
        return {str(r["id"]): str(r["name"]) for r in rows}

    def delete_library(self, library_id: str) -> None:
        """删除素材库及其全部素材。

        删除 material_libraries 表中该 id 的行 + materials 表中该 library_id
        的所有素材行。库不存在抛 KeyError。
        """
        row = self.conn.execute("SELECT id FROM material_libraries WHERE id = ?", (library_id,)).fetchone()
        if row is None:
            raise KeyError(f"素材库不存在: {library_id}")
        with self._lock:
            with self.conn:
                self.conn.execute("DELETE FROM materials WHERE library_id = ?", (library_id,))
                self.conn.execute("DELETE FROM material_libraries WHERE id = ?", (library_id,))
                self.conn.execute("DELETE FROM project_material_libraries WHERE library_id = ?", (library_id,))

    def _query_material_rows(
        self,
        library_ids: list[str],
        categories: set[str],
        need_types: set[str],
    ) -> list[sqlite3.Row]:
        sql = "SELECT * FROM materials"
        params: list[Any] = []
        clauses: list[str] = []
        if library_ids:
            clauses.append("library_id IN (%s)" % ",".join("?" for _ in library_ids))
            params.extend(library_ids)
        if categories:
            clauses.append("category IN (%s)" % ",".join("?" for _ in categories))
            params.extend(sorted(categories))
        if need_types:
            clauses.append("type IN (%s)" % ",".join("?" for _ in need_types))
            params.extend(sorted(need_types))
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        sql += " LIMIT 2000"
        return self.conn.execute(sql, params).fetchall()

    def search(self, request: MaterialSearchRequest) -> MaterialSearchResponse:
        raw_categories = set(request.need_categories)
        for problem in request.problems:
            raw_categories.update(PROBLEM_TO_CATEGORIES.get(problem, []))
        # B-02: 6大标准类 ↔ 存量16细分类型双向展开，保证新旧双库混合召回 0 漏查
        categories = expand_material_categories(raw_categories)
        need_types = set(request.need_types or ["word", "sentence", "paragraph-template"])
        query_tokens = set(_tokens(" ".join([request.query, " ".join(request.problems), " ".join(categories)])))

        # DEF-01: 纯文本导入（import-text）统一写 category="文本导入"，检索带 problems/needCategories 时
        # 纳入放行白名单（同时保留 _score_row 对精确分类的 +30 优先级加分）；若仍无命中则回退全分类关键词检索。
        sql_categories = (categories | {"文本导入"}) if categories else set()
        rows = self._query_material_rows(request.library_ids, sql_categories, need_types)
        if not rows and categories:
            rows = self._query_material_rows(request.library_ids, set(), need_types)

        scored: list[tuple[float, sqlite3.Row]] = []
        for row in rows:
            score = self._score_row(row, categories, need_types, query_tokens)
            scored.append((score, row))
        scored.sort(key=lambda item: item[0], reverse=True)
        selected = scored[: max(1, min(request.limit, 50))]
        hits = [self._row_to_hit(row, score) for score, row in selected]
        return MaterialSearchResponse(
            hits=hits,
            fusionHints=self._build_fusion_hints(hits, categories),
            wordBank=self._build_word_bank(hits),
            sentencePatterns=self._build_sentence_patterns(hits),
        )

    def _score_row(self, row: sqlite3.Row, categories: set[str], need_types: set[str], query_tokens: set[str]) -> float:
        haystack = " ".join([row["text"], row["usage"], " ".join(json.loads(row["examples"]))])
        row_tokens = set(_tokens(haystack))
        overlap = len(query_tokens & row_tokens)
        score = float(row["quality_score"])
        if row["category"] in categories:
            score += 30
        if row["type"] in need_types:
            score += 10
        score += overlap * 5
        keys = row.keys()
        if "is_starred" in keys and int(row["is_starred"] or 0):
            score += 8
        if row["copy_risk"] == "high":
            score -= 8
        if row["duplicate_count"] > 20:
            score -= 5
        if len(row["text"]) > 80:
            score -= 5
        return score

    def _row_to_hit(self, row: sqlite3.Row, score: float) -> MaterialHit:
        keys = row.keys()
        pain_points_raw = row["pain_points"] if "pain_points" in keys and row["pain_points"] else "[]"
        try:
            pain_points = json.loads(pain_points_raw)
            if not isinstance(pain_points, list):
                pain_points = []
        except Exception:
            pain_points = []
        return MaterialHit(
            id=row["id"],
            libraryId=row["library_id"],
            type=row["type"],
            text=row["text"],
            category=row["category"],
            subcategory=row["subcategory"],
            usage=row["usage"],
            examples=json.loads(row["examples"]),
            score=round(score, 3),
            copyRisk=row["copy_risk"],
            sourceType=row["source_type"] if "source_type" in keys and row["source_type"] else "import",
            painPoints=[str(p) for p in pain_points if str(p).strip()],
            isStarred=bool(int(row["is_starred"] or 0)) if "is_starred" in keys else False,
        )

    def _build_fusion_hints(self, hits: list[MaterialHit], categories: set[str]) -> list[str]:
        hints: list[str] = []
        for category in categories:
            hint = CATEGORY_HINTS.get(category)
            if hint and hint not in hints:
                hints.append(hint)
        for hit in hits:
            if hit.usage and hit.usage not in hints and len(hints) < 8:
                hints.append(hit.usage)
        return hints[:8]

    def _build_word_bank(self, hits: list[MaterialHit]) -> dict[str, list[str]]:
        bank: dict[str, list[str]] = defaultdict(list)
        for hit in hits:
            if hit.type != "word":
                continue
            if len(bank[hit.category]) < 8:
                bank[hit.category].append(hit.text)
        return dict(bank)

    def _build_sentence_patterns(self, hits: list[MaterialHit]) -> list[str]:
        patterns: list[str] = []
        for hit in hits:
            if hit.type in {"sentence", "paragraph-template"} and hit.usage:
                patterns.append(hit.usage)
            if len(patterns) >= 6:
                break
        return patterns

    # ─── 多格式导入 / 项目关联 ───────────────────────────────

    _SENTENCE_SPLIT = re.compile(r"[。！？\n\r！？]+")

    def import_text_file(
        self,
        project_id: str,
        file_name: str,
        text_content: str,
        library_name: str | None = None,
    ) -> MaterialLibraryResponse:
        """把纯文本/Markdown 按句号、问号、叹号、换行切成 sentence 素材入库。

        切分后过滤空串和长度 < 4 的碎片，统一以 type='sentence'、category='文本导入'
        入库。library_name 缺省时取 file_name 的词干。
        """
        library_id = f"lib-text-{uuid.uuid4().hex[:10]}"
        name = (library_name or "").strip() or Path(file_name).stem or "文本导入素材库"
        raw_pieces = self._SENTENCE_SPLIT.split(text_content or "")
        pieces = [p.strip() for p in raw_pieces if p and len(p.strip()) >= 4]

        type_counts: Counter[str] = Counter()
        category_counts: Counter[str] = Counter()
        inserted = 0
        with self._lock:
            with self.conn:
                self.conn.execute("DELETE FROM materials WHERE library_id = ?", (library_id,))
                self.conn.execute(
                    """
                    INSERT INTO material_libraries (
                        id, project_id, name, description, source_file_name, item_count, type_counts, category_counts
                    ) VALUES (?, ?, ?, ?, ?, 0, '{}', '{}')
                    ON CONFLICT(id) DO UPDATE SET
                        project_id = excluded.project_id,
                        name = excluded.name,
                        description = excluded.description,
                        source_file_name = excluded.source_file_name,
                        item_count = 0,
                        type_counts = '{}',
                        category_counts = '{}'
                    """,
                    (
                        library_id,
                        project_id,
                        name,
                        f"由 {file_name} 切分生成的语料库",
                        file_name,
                    ),
                )
                for index, piece in enumerate(pieces):
                    normalized = _normalize_text(piece)
                    if not normalized:
                        continue
                    material_id = f"{library_id}:sentence:{index}"
                    try:
                        self.conn.execute(
                            """
                            INSERT INTO materials (
                                id, library_id, external_id, type, text, category, subcategory, usage,
                                avoid_ai_words, examples, normalized_text, quality_score, copy_risk, duplicate_count
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                material_id,
                                library_id,
                                "",
                                "sentence",
                                piece,
                                "文本导入",
                                "",
                                f"来自 {file_name} 的语料片段",
                                "",
                                "[]",
                                normalized,
                                _quality_score({"text": piece, "usage": "", "examples": [], "category": "文本导入"}),
                                _copy_risk("sentence", piece),
                                1,
                            ),
                        )
                    except sqlite3.IntegrityError:
                        continue
                    inserted += 1
                    type_counts["sentence"] += 1
                    category_counts["文本导入"] += 1

                self.conn.execute(
                    """
                    UPDATE material_libraries
                    SET item_count = ?, type_counts = ?, category_counts = ?
                    WHERE id = ?
                    """,
                    (
                        inserted,
                        json.dumps(dict(type_counts), ensure_ascii=False),
                        json.dumps(dict(category_counts), ensure_ascii=False),
                        library_id,
                    ),
                )
                self.conn.execute(
                    "INSERT OR IGNORE INTO project_material_libraries (project_id, library_id, purpose, created_at) VALUES (?, ?, ?, ?)",
                    (project_id, library_id, "fusion", datetime.now(timezone.utc).isoformat()),
                )
        return self.get_library(library_id)

    def list_libraries_for_project(self, project_id: str) -> list[MaterialLibraryResponse]:
        """返回该项目在 materials.db 关联表里关联的素材库。"""
        rows = self.conn.execute(
            """
            SELECT ml.* FROM material_libraries ml
            INNER JOIN project_material_libraries pml ON pml.library_id = ml.id
            WHERE pml.project_id = ?
            ORDER BY pml.created_at DESC
            """,
            (project_id,),
        ).fetchall()
        return [self._row_to_library(row) for row in rows]

    def link_project_library(self, project_id: str, library_id: str) -> None:
        """把素材库关联到项目（幂等）。库不存在抛 KeyError。"""
        row = self.conn.execute("SELECT id FROM material_libraries WHERE id = ?", (library_id,)).fetchone()
        if row is None:
            raise KeyError(f"素材库不存在: {library_id}")
        with self._lock:
            with self.conn:
                self.conn.execute(
                    "INSERT OR IGNORE INTO project_material_libraries (project_id, library_id, purpose, created_at) VALUES (?, ?, ?, ?)",
                    (project_id, library_id, "fusion", datetime.now(timezone.utc).isoformat()),
                )

    def unlink_project_library(self, project_id: str, library_id: str) -> None:
        with self._lock:
            with self.conn:
                self.conn.execute(
                    "DELETE FROM project_material_libraries WHERE project_id = ? AND library_id = ?",
                    (project_id, library_id),
                )

    def delete_project_links(self, project_id: str) -> int:
        """Delete all material library bindings for a deleted project."""
        with self._lock:
            with self.conn:
                cur = self.conn.execute(
                    "DELETE FROM project_material_libraries WHERE project_id = ?",
                    (project_id,),
                )
                return int(cur.rowcount or 0)

    def list_material_samples(self, library_id: str, limit: int = 50) -> list[MaterialHit]:
        """列出指定库的前 N 条素材（用于前端浏览区，星标置顶优先）。"""
        rows = self.conn.execute(
            "SELECT * FROM materials WHERE library_id = ? ORDER BY is_starred DESC, quality_score DESC, created_at ASC LIMIT ?",
            (library_id, max(1, min(limit, 200))),
        ).fetchall()
        return [self._row_to_hit(row, float(row["quality_score"])) for row in rows]

    def set_material_starred(self, item_id: str, starred: bool) -> dict[str, Any]:
        """P1 单条文笔素材星标置顶（检索加权 +8）。素材不存在抛 KeyError。"""
        with self._lock:
            row = self.conn.execute("SELECT id FROM materials WHERE id = ?", (item_id,)).fetchone()
            if row is None:
                raise KeyError(f"素材条目不存在: {item_id}")
            with self.conn:
                self.conn.execute(
                    "UPDATE materials SET is_starred = ? WHERE id = ?",
                    (1 if starred else 0, item_id),
                )
        return {"id": item_id, "isStarred": bool(starred)}

    def create_extracted_library(
        self,
        *,
        name: str,
        items: list[dict[str, Any]],
        project_id: str | None = None,
        source_mode: str = "rule_extract",
        source_work: str = "",
        description: str = "",
        link_to_project: bool = True,
    ) -> MaterialLibraryResponse:
        """写入原文双提炼产出的结构化文笔素材库（校验 6 大标准类及兼容白名单）。"""
        validated_items: list[dict[str, Any]] = []
        for raw in items:
            text = str(raw.get("text") or "").strip()
            if not text:
                continue
            category = validate_material_category(str(raw.get("category") or ""))
            validated_items.append({**raw, "text": text, "category": category})

        library_id = f"lib-ext-{uuid.uuid4().hex[:10]}"
        clean_name = (name or "").strip() or (source_work.strip() or "标杆原文素材库")
        clean_mode = source_mode if source_mode in ("import", "rule_extract", "llm_extract") else "rule_extract"
        desc = (description or "").strip() or f"由标杆原文提炼的结构化文笔素材库（{clean_mode}）"

        type_counts: Counter[str] = Counter()
        category_counts: Counter[str] = Counter()
        inserted = 0
        with self._lock:
            with self.conn:
                self.conn.execute(
                    """
                    INSERT INTO material_libraries (
                        id, project_id, name, description, source_file_name,
                        item_count, type_counts, category_counts, source_mode, source_work
                    ) VALUES (?, ?, ?, ?, ?, 0, '{}', '{}', ?, ?)
                    """,
                    (
                        library_id,
                        project_id or "",
                        clean_name,
                        desc,
                        source_work.strip(),
                        clean_mode,
                        source_work.strip(),
                    ),
                )
                for idx, item in enumerate(validated_items):
                    text = item["text"]
                    category = item["category"]
                    material_type = str(item.get("type") or "sentence").strip() or "sentence"
                    normalized = _normalize_text(text)
                    if not normalized:
                        continue
                    usage = str(item.get("usage") or "").strip()
                    avoid_ai = normalize_avoid_ai_words(
                        item.get("avoidAiWords") if item.get("avoidAiWords") is not None else item.get("avoid_ai_words")
                    )
                    pain_points = item.get("painPoints") or item.get("pain_points") or []
                    if not isinstance(pain_points, list):
                        pain_points = []
                    q_score = int(item.get("qualityScore") or item.get("quality_score") or _quality_score(item))
                    c_risk = str(item.get("copyRisk") or item.get("copy_risk") or _copy_risk(material_type, text))
                    if c_risk not in ("low", "medium", "high", "unknown"):
                        c_risk = "medium"
                    mat_id = f"{library_id}:{material_type}:{idx}"
                    try:
                        self.conn.execute(
                            """
                            INSERT INTO materials (
                                id, library_id, external_id, type, text, category, subcategory, usage,
                                avoid_ai_words, examples, normalized_text, quality_score, copy_risk,
                                duplicate_count, source_type, pain_points, is_starred
                            ) VALUES (?, ?, '', ?, ?, ?, '', ?, ?, '[]', ?, ?, ?, 1, ?, ?, 0)
                            """,
                            (
                                mat_id,
                                library_id,
                                material_type,
                                text,
                                category,
                                usage,
                                avoid_ai,
                                normalized,
                                max(0, min(100, q_score)),
                                c_risk,
                                clean_mode,
                                json.dumps([str(p) for p in pain_points if str(p).strip()], ensure_ascii=False),
                            ),
                        )
                    except sqlite3.IntegrityError:
                        continue
                    inserted += 1
                    type_counts[material_type] += 1
                    category_counts[category] += 1

                self.conn.execute(
                    """
                    UPDATE material_libraries
                    SET item_count = ?, type_counts = ?, category_counts = ?
                    WHERE id = ?
                    """,
                    (
                        inserted,
                        json.dumps(dict(type_counts), ensure_ascii=False),
                        json.dumps(dict(category_counts), ensure_ascii=False),
                        library_id,
                    ),
                )
                if project_id and link_to_project:
                    self.conn.execute(
                        "INSERT OR IGNORE INTO project_material_libraries (project_id, library_id, purpose, created_at) VALUES (?, ?, ?, ?)",
                        (project_id, library_id, "fusion", datetime.now(timezone.utc).isoformat()),
                    )
        return self.get_library(library_id)

    def _row_to_library(self, row: sqlite3.Row) -> MaterialLibraryResponse:
        keys = row.keys()
        return MaterialLibraryResponse(
            id=row["id"],
            name=row["name"],
            description=row["description"],
            itemCount=row["item_count"],
            typeCounts=json.loads(row["type_counts"]),
            categoryCounts=json.loads(row["category_counts"]),
            sourceMode=row["source_mode"] if "source_mode" in keys and row["source_mode"] else "import",
            sourceWork=row["source_work"] if "source_work" in keys and row["source_work"] else "",
        )
