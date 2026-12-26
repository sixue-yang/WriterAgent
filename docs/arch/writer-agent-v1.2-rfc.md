# WriterAgent v1.2 架构技术方案（RFC）与 Worktree 文件边界白名单

| 文档属性 | 内容 |
| --- | --- |
| **文档版本** | `v1.1.0`（Stage 2 联合评审增量对齐定稿，已吸收 PRD v1.1.0 `B-01 ~ B-05` + `S-03`） |
| **创建日期** | 2026-12-26 |
| **责任人** | 系统架构师（`bot:系统架构师ARCH-AGY-DEV`） |
| **目标项目** | `C:\Project\WriterAgent`（仓库：`sixue-yang/WriterAgent`，基线：`main @ ec47e7e` / `tag v1.1.0`） |
| **上游 PRD** | `docs/prd/writer-agent-v1.2-prd.md`（`v1.1.0`，覆盖 `M2-1 ~ M2-5`、`AC-01 ~ AC-32`、`B-01 ~ B-05`） |
| **关联追踪** | `item:13`（WriterAgent 现象级优化 · 二期 v1.2） |
| **评审结论** | **`[通过]`**（含 5 项关键架构锁死决议 + `B-01 ~ B-05` / `S-03` 增量对齐，零白名单扩域） |

---

## 一、架构评估与技术选型

### 1.1 总体架构演进与极简依赖原则

一期 v1.1 已夯实「单一 LLM 真相源 + SQLite 三库并发基座 + 安全沙箱 + 异步记忆队列 + TXT/MD 导出」底座。二期 v1.2 围绕 **「百章防吃设定动态记忆引擎 + 人机 Diff 共创闭环 + 全设定可视化编辑 + 进出自由与百章性能」** 进行架构升级，遵循 **“最小新增依赖、零停机幂等迁移、契约前后端强锁死、严格零冲突并行切分”** 原则：

| 能力域 | 选型决策 | 复用现有模块 / 标准库 | 为什么不引入更重依赖 |
| --- | --- | --- | --- |
| **词条百科检索 (`lore_entries`)** | **双路合并去重**：词条名/别名子串直击路优先 + SQLite **FTS5 `trigram` 独立虚表**全文兜底 | 复用 `StyleService` 已验证的 SQLite FTS5 `trigram` 模式与 `workspace.db` 同事务同步 | 彻底消灭 FTS5 `trigram` 对 2 字中文短词（「金丹」「灵石」「宗门」）与别名的检索盲区；零向量库运维负担 |
| **跨章状态回溯 (`DEF-03`)** | 单条 SQL 实时 `JOIN chapters` 倒序扫描（排除 `is_flashback=1`）+ Python 线性字段折叠 | `workspace_service.py` + 新增复合索引 `idx_char_states_proj_char_ch` | 兼容插章/重排与回忆章隔离，100 章 × 50 角色全量扫描折叠 < 5ms，无需复杂物化表 |
| **段落级 Diff & Segment Patch** | 统一非空自然段 1-based 切分 + Python `difflib.SequenceMatcher` + 单快照多段合并与哈希冲突校验 | `difflib` + `hashlib` + `WorkspaceService.atomic_write` | 零外部 Diff 库依赖；三端段落号严格同源；后端掌握 `base_content_hash`/`applied_content_hash` 与 `locked` 409 门禁 |
| **DOCX 导出（ADR）** | 引入轻量标准库 **`python-docx>=1.1.2`**（写入 `pyproject.toml` 与 `requirements.txt`） | 扩展既有 `services/export_service.py` 与 `routers/export.py` | 纯 Python + `lxml` 生成标准 OOXML，强制采用 Word 原生 `first_line_indent`（严禁塞全角空格 `\u3000\u3000`），100% 满足 Word/WPS/`python-docx` 打开校验（AC-21） |
| **老书 `.txt` 分章导入** | 标准库编解码探测链（`UTF-16 BOM → UTF-8-SIG/UTF-8 → GB18030`）+ 中文网文正则引擎与 4 条对话防误切护栏 + TTL 预览缓存（30min） | `re` + `WorkspaceService.atomic_write` + 既有 10MB 流式限额逻辑 | 不引入 `chardet`/`cchardet`；两步提交用 `previewId` 缓存解析结果，支持 P0 单章向上合并与一键剔除短章/感言 |
| **百章性能瘦身** | `GET /api/workspace` 去除 `chapters[].content`（仅 `activeChapter` 携正文）+ SSE `workspace_update` 改轻量 `domains` 事件 | `workspace_service.py` + `dsh_runner.py` + `workspace-store.ts` | 100 章 × 3000 字项目快照从 ~950KB 降至 < 80KB（远低于 120KB 红线），彻底消除多工具连调时的 MB 级 SSE 序列化风暴 |

### 1.2 针对 PRD 的 5 项关键架构锁死决议（ADR）

1. **`character_states` 命名双兼容与闪回隔离锁死（B-02）**：存量 v1.1 列保留 `current_identity`、`current_resource`、`current_public_image` 等，`_migrate_v5` 幂等补列 `current_location`、`current_status`、`is_flashback INTEGER NOT NULL DEFAULT 0`。**入参接受全部单复数与旧别名**（`resource`/`currentResource`/`currentResources` → `current_resource`；`publicImage`/`currentPublicImage` → `current_public_image`；`relationshipChange` → `current_relationship_change`；`secret` → `current_secret`）；**出参统一 `camelCase`**（含 `currentIdentity`/`currentLocation`/`currentStatus`/`isFlashback`，并提供 `currentResource`+`currentResources`、`currentPublicImage`+`publicImage` 兼容镜像键），确保 v1.1 测试与 v1.2 AC-01/AC-02 100% 全绿。
2. **`revisions.status` 存量迁移默认值锁死**：`_migrate_v5` 为 `revisions` 扩列 `status TEXT NOT NULL DEFAULT 'applied'`（老库历史记录默认视为 `applied`，避免升级后满屏误报待审红点）；v1.2 新建候选修订稿在 `INSERT` 时显式写入 `status = 'pending'`。
3. **`GET /api/workspace` 懒加载与单测兼容锁死**：`GET /api/workspace` 默认 `include_chapter_content: bool = False`，`chapters[]` 返回 `content: ""` + `contentLoaded: false`，而 `activeChapter` 始终返回完整 `content` + `contentLoaded: true`；同时新增 `GET /api/projects/{project_id}/chapters/{chapter_id}` 按章懒加载正文。`test_v11_core_export.py:419` 同步调整为读取 `ws_after["activeChapter"]["content"]` 对齐新契约。
4. **MCP `export_project` 路径穿越处理锁死**：传入的 `output_filename` 若包含 `..`、`/`、`\` 或驱动器冒号 `:`，**直接显式拒绝并返回 `{"ok": False, "code": "EXPORT_PATH_FORBIDDEN", ...}`**，绝不静默改写后落盘；合法文件名经 `sanitize_export_filename` 清洗并双断言 `target.resolve().is_relative_to(export_root)` 后落盘至 `<runtime_root>/exports/<safe_project_id>/`。
5. **DOCX 依赖锁死**：确认引入 `python-docx>=1.1.2`（同步更新 `pyproject.toml` 与 `requirements.txt`），不引入其他任何重型二进制或服务端依赖。

---

## 二、数据模型与存储变更（`workspace.db` 幂等迁移 `_migrate_v5`）

在 `WorkspaceService._init_schema()` 末尾紧接 `_migrate_v4()` 后追加幂等迁移方法 **`_migrate_v5()`**。所有新表采用 `CREATE TABLE IF NOT EXISTS`，所有扩列均通过 `PRAGMA table_info` 探测，保证对任意 v1.1 存量 `workspace.db` **100% 无损平滑升级**（AC-31）。

### 2.1 新增表结构与索引

#### 1. `timeline_events`（时间线事件表）
```sql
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
```

#### 2. `lore_entries`（结构化词条百科表）与 `lore_entries_fts`（FTS5 `trigram` 虚表）
```sql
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
```
- **FTS5 同步策略**：在 `WorkspaceService.upsert_lore_entry`、`delete_lore_entry`、`delete_project` 同一 SQLite 写事务内同步 `DELETE FROM lore_entries_fts WHERE entry_id = ?` + `INSERT INTO lore_entries_fts (...)`；启动迁移 `_migrate_v5` 若发现 `lore_entries_fts` 行数与 `lore_entries` 不一致则自动全量重建索引。
- **双路合并去重召回策略（B-01，根治 2 字中文盲区）**：
  1. **直击路（高优先）**：扫描当前章纲与 `scene_query` 文本，对项目内所有 `lore_entries.name` 及 `aliases` 列表执行直接子串匹配（不区分大小写，100% 精准召回「金丹」「内丹」「灵石」「宗门」等 2 字短词与别称，权重优先排序）；
  2. **全文路（FTS5 `trigram` 兜底）**：提取查询中长度 `>= 3` 字符的词元查 `lore_entries_fts`（对 2 字词独立搜索接口补充 `LIKE` 兜底），与直击路结果按 `entry_id` 合并去重后输出 Top-N。

### 2.2 存量表无损扩列与索引补齐（`_migrate_v5`）

| 表名 | 增量变更（幂等 `ADD COLUMN` / `CREATE INDEX`） | 语义与兼容说明 |
| --- | --- | --- |
| `character_states` | `current_location TEXT NOT NULL DEFAULT ''`<br>`current_status TEXT NOT NULL DEFAULT ''`<br>`is_flashback INTEGER NOT NULL DEFAULT 0`<br>`CREATE INDEX IF NOT EXISTS idx_char_states_proj_char_ch ON character_states(project_id, character_id, chapter_id)` | 保留现网 `current_identity`，补齐位置、生死/伤势/修为状态与闪回章标记（B-02）；支撑百章跨章实时回溯 |
| `foreshadows` | `actual_resolve_chapter_id TEXT` | 记录实际回收章节 ID（区分计划回收 `target_resolve_chapter_id`） |
| `foreshadowing_events` | `foreshadow_id TEXT`<br>`sync_status TEXT NOT NULL DEFAULT 'pending'`<br>`CREATE INDEX IF NOT EXISTS idx_foreshadow_events_proj_sync ON foreshadowing_events(project_id, sync_status)` | 关联规划台账 `foreshadows.id`；`sync_status ∈ {pending, synced, ignored}`；`action` 合法集扩展为 `{planted, advancing, resolved}` |
| `revisions` | `status TEXT NOT NULL DEFAULT 'applied'`<br>`scope TEXT NOT NULL DEFAULT 'chapter'`<br>`before_snapshot TEXT NOT NULL DEFAULT ''`<br>`base_content_hash TEXT NOT NULL DEFAULT ''`<br>`applied_content_hash TEXT NOT NULL DEFAULT ''`<br>`source_engine TEXT NOT NULL DEFAULT 'fusion'`<br>`anchor_meta TEXT NOT NULL DEFAULT '{}'`<br>`updated_at TEXT NOT NULL DEFAULT ''`<br>`CREATE INDEX IF NOT EXISTS idx_revisions_proj_ch_status ON revisions(project_id, chapter_id, status, created_at DESC)` | 历史行默认 `applied`，新候选稿写入 `pending`；`applied_content_hash` 用于回滚前检测人工二次修改冲突（B-04） |
| `conversations` / `messages` | `CREATE INDEX IF NOT EXISTS idx_conversations_proj_updated ON conversations(project_id, updated_at DESC)`<br>`CREATE INDEX IF NOT EXISTS idx_messages_conv_id ON messages(conversation_id)` | 支撑多会话按最近活跃排序与 `messageCount` 快速聚合 |

### 2.3 级联清理补齐
- `delete_project(project_id)` 事务内追加：`DELETE FROM lore_entries_fts WHERE project_id = ?`、`DELETE FROM lore_entries WHERE project_id = ?`、`DELETE FROM timeline_events WHERE project_id = ?`（注意 FTS5 虚表不支持外键级联，必须显式删除）。
- `delete_chapter(project_id, chapter_id)` 事务内追加：将指向该章的 `timeline_events.chapter_id`、`foreshadows.planted_chapter_id`、`foreshadows.target_resolve_chapter_id`、`foreshadows.actual_resolve_chapter_id` 置 `NULL`。

### 2.4 跨章状态回溯、字段级增量合并与闪回/死亡隔离（B-02）

1. **字段级增量合并（`WorkspaceService.upsert_character_state`）**：
   - 保持现有签名兼容 `upsert_character_state(project_id, state_id, payload)` 并提供便捷重载支持 `(project_id, character_id, chapter_id, payload)`。
   - 对 `payload` 执行别名规范化（含 `isFlashback` → `is_flashback` 布尔/0-1 归一）后，仅把显式传入且 `value is not None` 的列纳入 `ON CONFLICT(character_id, chapter_id) DO UPDATE SET` 子句；**未传入字段绝不覆写、绝不使用 `INSERT OR REPLACE`**。
2. **前 `N-1` 章实时跨章状态回溯（`get_effective_character_states_before`）**：
   ```sql
   SELECT cs.*, ch.chapter_order AS _ch_order, ch.title AS _ch_title
   FROM character_states cs
   JOIN chapters ch ON cs.chapter_id = ch.id AND cs.project_id = ch.project_id
   WHERE cs.project_id = ?
     AND (? IS NULL OR ch.chapter_order < ?)
     AND COALESCE(cs.is_flashback, 0) = 0
   ORDER BY ch.chapter_order DESC, cs.updated_at DESC
   ```
   - **实时 `JOIN chapters`**：严格依据当前最新 `chapters.chapter_order` 过滤（彻底兼容作者中途插章或拖拽重排章序），且硬性排除 `is_flashback = 1` 的闪回/回忆章记录，防止过去状态倒灌污染后续主线章；
   - 在内存中按 `character_id` 分组，对 8 个状态字段（`currentIdentity`, `currentGoal`, `currentLocation`, `currentStatus`, `currentResource`, `currentPublicImage`, `currentRelationshipChange`, `currentSecret`）分别取**倒序遇到的首个非空值**，拼装出截至第 `N-1` 章的完整状态快照（附 `lastUpdatedChapterOrder`、`isDeceased: bool`）。100 章 × 50 角色耗时预算 `< 5ms`；
   - **已死亡/永久退场护栏**：当最新 `currentStatus` 命中死亡/退场关键词（`死亡|阵亡|已故|身亡|战死|殒命|永久退场|已死`）时，标记 `isDeceased = True`，在上下文渲染中强制显式高亮 `[已死亡/退场 · 严禁复活串场，除非写明确回忆/闪回]`。

### 2.5 百章级动态上下文装配引擎 V2（B-01 重排 P0~P5 + B-02 跨卷转场）

默认总预算提升为 **`token_budget: int = 6000`**（兼容显式传 `4000` 等预算，统一按 `_est_tokens(t) = max(1, (len(t) * 2) // 3)` 约 1.5 字/token 估算）。严格按 PRD `v1.1.0` 校准后的 **P0 ~ P5** 优先级与硬限额（满载硬帽合计 ~5900 tokens）装配，确保 **`previous_tail`（P2）与 `recent_summaries`/`character_states`（P3）绝不被长世界观挤丢**：

| 优先级 | Block ID | `required` / 保底级别 | 硬帽与装配规则 |
| :---: | --- | :---: | --- |
| **P0** | `constitution` | ✅ 必保 | 精简创作宪法核心约束（**≤ 300 tokens**） |
| **P0** | `author_notes` | ✅ **必保（永不裁剪）** | 读取 `story_assets(type='note')` 禁忌雷区/风格便签（**≤ 800 tokens**，按置顶/最新优先，超长仅尾部截断附提示，**永不进入 `dropped`**，AC-03） |
| **P1** | `chapter_outline` | ✅ 必保（有章纲时） | 目标章完整章纲（含 `participants`、冲突、兑现点、钩子；调用 `get_chapter_outline(project_id, chapter_id)` 修复 IDOR） |
| **P1** | `style_anchor` | ✅ 必保（绑定风格时） | 绑定风格包声音宪法 + 场景 FTS5 微范例（**≤ 600 tokens**） |
| **P2** | `story_core` + `world_iron_rules` | ✅ 必保（**严格限额**） | 故事核 + 世界观核心铁律常驻摘要（优先 `lore_entries(is_core_rule=1)`，剩余额度截取 `story_assets(type='worldbuilding')`，**合计硬限 ≤ 800 tokens**，AC-04） |
| **P2** | `previous_tail` | 高优保底 | **≤ 550 tokens**：严格取 `chapter_order < target_order` 中章序最大的非空正文卷章末尾 **600–800 字**（向前对齐至自然段 `\n` 或句末标点 `。！？!?`，绝不腰斩半句）；**跨卷转场隔离（B-02）**：若 `prev.volume_id != curr.volume_id`（跨卷首章），自动缩至 **~300 字** 并附引导标记 `[上卷尾声，注意卷间转场或时间跳跃]`（AC-06） |
| **P3** | `characters` + `character_states` | 高优保底 | **打破 `chars[:8]`，总计 ≤ 1100 tokens**：① 当前章纲 `participants` 命中角色 + 所有 `protagonist` 主角输出完整核心档案与前 `N-1` 章跨章回溯状态（含死亡/退场红标）；② 近 5 章（`chapter_order < target_order`）摘要高频出场配角以单行精简格式补充，总上限 **15 人**（AC-01/AC-05） |
| **P3** | `recent_summaries` | 高优保底 | **严格按 `chapter_order < target_order` 过滤**（零未来剧透），**≤ 600 tokens**（预算紧时保底最近 **3 章**，充足时自动扩至最近 **5 章**，AC-06） |
| **P4** | `lore_recall` | 视预算按需 | **≤ 600 tokens，Top-5**（B-01 双路合并去重）：① 直击路扫描章纲/`scene_query` 直接子串命中 `lore_entries.name`/`aliases`（100% 召回 2 字短词与别称）；② 全文路对 `>= 3` 字词元走 `lore_entries_fts` 补齐；无词条时回退长 `worldbuilding` 段落打分 Top-3（AC-04） |
| **P4** | `active_foreshadows` | 视预算按需 | **≤ 450 tokens，上限 10 条**（B-03 逾期置顶）：仅含 `status IN ('planted', 'advancing')`（严禁含 `resolved`/`abandoned`）；排序优先级：**① 已超过 `targetResolveChapterOrder` 的逾期伏笔（显式标 `[已逾期]`）→ ② 距计划回收章 `<= 5` 章的临近伏笔 → ③ 其余活跃伏笔**（AC-07） |
| **P5** | `volume_outline` + `timeline_recent` | 视预算按需 | **合计 ≤ 500 tokens**：当前章 `volume_id` 对应卷纲（未分卷时不误塞首卷）+ 截至当前章（`chapter_order IS NULL OR chapter_order <= target_order`）的最近 **8 条** `timeline_events` |

- **同步升级 `verify_service.py` 与 `creation_service.py`**：
  - `verify_service.py`：构建检查上下文时优先聚合 `characters` + `get_effective_character_states_before`（含死亡/退场状态）+ `foreshadows(status in planted/advancing)` + `lore_entries` + `timeline_events(<= target_order)` + `story_assets(type='note')`；仅在新表均为空时回退读取旧 `story_assets(type='character'|'foreshadow')`（AC-08）。
  - `creation_service.py`（`generate_outline`）：优先注入 `characters`、`volumes`、`foreshadows`、`lore_entries(is_core_rule=1)`、`timeline_events`，旧项目无缝回退（AC-08）。

### 2.6 伏笔双表联动与防误关 `resolved` 护栏（B-03，`sync_foreshadow_events_to_ledger`）
在 `mcp/server.py`（`sync_chapter_memory`）与 `MemorySyncService` 落库 `foreshadowing_events` 后统一触发：
1. **单向推进与追加轨迹**：精确命中台账（显式传 `foreshadow_id` 或唯一命中非空 `code` / 完整 `title`）且动作为 `planted` 或 `advancing` 时：
   - 仅允许单向推进 `untriggered → planted → advancing`（若台账已为 `resolved` 或 `abandoned` 绝不倒退）；
   - 将本次推进章节与说明以**追加去重模式**写入 `foreshadows.advance_nodes`（`[{"chapterId", "chapterOrder", "note", "recordedAt"}]`），**严禁覆盖抹除早期埋设与推进轨迹**；回填 `planted_chapter_id`（首次埋设时），事件置 `sync_status = 'synced'` + `foreshadow_id = matched.id`。
2. **防 AI 误关 `resolved` 硬红线**：任何写后提取出的 `action == 'resolved'` 事件（全层级统一确认，至少覆盖全部 `mid`/`long` 伏笔）**严禁自动将台账改为 `resolved`**！一律保留台账原状态，写入 `foreshadow_id = matched.id`（若命中）并置 `sync_status = 'pending'` 待作者审批。
3. **模糊/未匹配新线索**：置 `sync_status = 'pending'`，由前端看板/抽屉提供一键审批动作。

---

## 三、接口与通信契约（REST / MCP / SSE / 错误码唯一真相源）

### 3.1 全站错误码清单（v1.2 新增 14 项，供 OPS 文案唯一对齐）

> 统一错误响应体：`{"detail": "可读中文说明", "code": "ERROR_CODE"}`（必要时在 `WORD_COUNT_DROP_GUARD` / `REVISION_CONFLICT` 附扩展字段）。

#### 沿用 v1.1 错误码（13 项，保持不变）
`LLM_NOT_CONFIGURED (400)`、`LLM_PROTOCOL_UNSUPPORTED (400)`、`LLM_BASE_URL_BLOCKED (400)`、`LLM_API_KEY_REQUIRED_FOR_NEW_BASE (400)`、`EXPORT_EMPTY_BOOK (400)`、`EXPORT_INVALID_FORMAT (400)`、`UPLOAD_INVALID_TYPE (400)`、`IMPORT_PATH_DISABLED (403)`、`RESOURCE_NOT_FOUND (404)`、`CHAPTER_LOCKED (409)`、`CHAT_TURN_IN_PROGRESS (409)`、`UPLOAD_TOO_LARGE (413)`、`VALIDATION_ERROR (422)`。

#### v1.2 新增锁定错误码（14 项，严禁跨文档自造别名）

| HTTP 状态码 | 锁定错误码 `code` | 触发场景 | 建议默认中文 `detail`（待 OPS 统一润色口径） |
| :---: | --- | --- | --- |
| `404` | `SEGMENT_NOT_FOUND` | `patch_chapter_segment` 段落序号越界或 `anchor_text` 未命中 | 未在当前正文中找到指定段落或原文片段，请刷新后重试。 |
| `409` | `SEGMENT_AMBIGUOUS` | `patch_chapter_segment` 的 `anchor_text` 命中多处不唯一 | 指定的原文片段在正文中出现多次，请提供更长的上下文片段定位。 |
| `409` *(MCP `ok:false`)* | `WORD_COUNT_DROP_GUARD` | 原章 ≥500 字且整章覆写骤降 >40% 且未 `force_overwrite` | 新稿字数比原文少了超过 40%，为防误覆已转为待审修订稿，请在对比面板确认后应用。 |
| `409` | `REVISION_CONFLICT` | 应用修订稿时章节当前哈希与 `baseContentHash` 不一致且未 `force` | 正文在生成修订稿后已被修改，无法自动精准替换，请查看对比后手动处理。 |
| `409` | `REVISION_INVALID_STATE` | 对非 `pending` 修订执行应用/拒绝，或对非 `applied` 执行回滚 | 当前修订记录状态不允许执行该操作。 |
| `400` | `REVISION_ROLLBACK_UNAVAILABLE` | `applied` 记录缺少 `beforeSnapshot` 无法回滚 | 该历史修订缺少应用前原文快照，无法自动回滚。 |
| `400` | `RELATIONSHIP_SELF_LOOP` | 新增/编辑角色关系时 `characterIdA == characterIdB` | 不能将角色与自己建立关系。 |
| `409` | `RELATIONSHIP_DUPLICATE` | 同项目两角色间已存在同类型活跃关系 | 这两位角色之间已存在相同类型的关系，可直接编辑原关系。 |
| `400` | `LORE_INVALID_CATEGORY` | 词条分类不在 6 项白名单内 | 词条分类无效，仅支持战力境界、道具宝物、势力宗门、地理场景、世界铁律或其他。 |
| `400` *(MCP `ok:false`)* | `EXPORT_PATH_FORBIDDEN` | MCP `export_project` 的 `output_filename` 含 `..`/`/`/`\`/`:` | 导出文件名包含非法路径字符，已拒绝写入受控目录之外。 |
| `400` | `IMPORT_ENCODING_UNSUPPORTED` | `.txt` 旧稿无法按 UTF-8 / GB18030 解码 | 无法识别该文本文件的字符编码，请另存为 UTF-8 格式后重试。 |
| `400` | `IMPORT_EMPTY_FILE` | 上传 `.txt` 为空或无可导入正文 | 文件内容为空，未识别到可导入的章节正文。 |
| `400` | `IMPORT_CHAPTER_LIMIT_EXCEEDED` | 自动分章总数超过 2000 章上限 | 单次导入超过 2000 章上限，请按分卷拆分后分批导入。 |
| `404` | `IMPORT_PREVIEW_EXPIRED` | `commit` 传入的 `previewId` 不存在或已超时（>30 分钟） | 导入预览已过期，请重新上传文件生成预览。 |

### 3.2 新增与变更 REST API 契约

#### A. 懒加载工作区与单章正文（M2-4）
1. **`GET /api/workspace?project_id={id}&include_chapter_content=false`**
   - `chapters`: `ChapterResponse[]`，当 `include_chapter_content=false`（默认）时，`content` 为 `""`、`contentLoaded` 为 `false`，保留 `wordCount`、`volumeId`、`status`、`chapterOrder`、`updatedAt`。
   - `activeChapter`: 始终含完整 `content` 与 `contentLoaded: true`。
   - `revisions`: 仅返回最近 10 条（含当前章所有 `pending` 候选稿），防止大包膨胀。
2. **`GET /api/projects/{project_id}/chapters/{chapter_id}`**（新增）
   - 校验 `project_id` 归属（越权 `404 RESOURCE_NOT_FOUND`），返回完整 `ChapterResponse`（含 `content`、`contentLoaded: true`）。
3. **章节分卷归属与锁章兼容（M2-3）**：
   - `POST /api/projects/{project_id}/chapters` 与 `PATCH /api/projects/{project_id}/chapters/{chapter_id}` 新增可选字段 `volumeId: str | None`（使用 Pydantic `model_fields_set` 区分“未传字段不改”与“显式传 `null` 移回未分卷”！）。
   - 若传入非空 `volumeId`，校验归属当前 `project_id`（否则 `404 RESOURCE_NOT_FOUND`）。
   - **锁章规则更新**：当 `current.status == "locked"` 时，允许仅更新 `volumeId` / `chapterOrder`（书稿目录编排）或解锁 `status`，但任何修改 `content` 或 `title` 的请求仍严格返回 **`409 CHAPTER_LOCKED`**（AC-16）。

#### B. 动态记忆、时间线、词条与伏笔事件关联（M2-1）
| 方法与路径 | 入参 / Query | 出参 / 说明 |
| --- | --- | --- |
| `GET /api/projects/{pid}/character-states/effective` | `?chapterOrder={int}&characterIds=a,b` | 返回前 `N-1` 章跨章回溯后的 `camelCase` 角色状态数组 |
| `GET /api/projects/{pid}/timeline` | `?chapterOrderMax={int}` | 返回按 `chapterOrder ASC, sortOrder ASC` 排序的 `TimelineEventResponse[]` |
| `POST /api/projects/{pid}/timeline` | `{ storyTime, chapterId?, chapterOrder?, title(1..120), description?, participants?, impact? }` | `200 TimelineEventResponse` |
| `PUT /api/projects/{pid}/timeline/{event_id}` | 同上局部更新 | 校验跨项目 IDOR（`404`），返回更新后对象 |
| `DELETE /api/projects/{pid}/timeline/{event_id}` | — | `{"status": "ok"}`（越权 `404`） |
| `GET /api/projects/{pid}/lore` | `?category=&q=&coreOnly=false&limit=50` | `q` 非空时走 FTS5 `trigram` + 2 字 `LIKE` 排序返回 `LoreEntryResponse[]` |
| `POST /api/projects/{pid}/lore` | `{ category, name(1..80), aliases?, summary?, detail?, isCoreRule?, tags? }` | 强校验 `category` 白名单（非法 `400 LORE_INVALID_CATEGORY`），同步更新 FTS5 |
| `PUT /api/projects/{pid}/lore/{entry_id}` | 同上局部更新 | 校验 IDOR（`404`）与分类，同步更新 FTS5 |
| `DELETE /api/projects/{pid}/lore/{entry_id}` | — | 同步删除主表与 `lore_entries_fts` |
| `POST /api/projects/{pid}/foreshadowing-events/{event_id}/resolve-sync` | `{ action: "confirm_resolve" \| "mark_advancing" \| "link" \| "promote" \| "ignore", foreshadowId?: string }` | 处理 `pending` 伏笔事件（B-03）：`confirm_resolve` 确认回收（台账置 `resolved` + 填 `actual_resolve_chapter_id` + 事件 `synced`）；`mark_advancing` 仅记阶段推进（追加 `advance_nodes` 并置 `advancing` + 事件 `synced`）；`link` 关联指定台账；`promote` 自动新建台账；`ignore` 置 `ignored` |
| `POST / PUT /api/projects/{pid}/relationships` | 既有字段 + `strength` / `tension`（别名互通 `1..5`） | 新增校验：`characterIdA == characterIdB` → `400 RELATIONSHIP_SELF_LOOP`；重复活跃同类型关系 → `409 RELATIONSHIP_DUPLICATE` |

#### C. 统一段落切分、段落级 Patch、Diff 审阅与修订分页（M2-2 + B-04，`routers/revisions.py`）
- **三端统一自然段切分契约**：后端 `diff_service.py`、0-Token 体检 `style_service.py`（现网 `_split_paragraphs` 已同源实现）与前端 `ChapterEditorClient.tsx` 共用同一规则：先统一 `\r\n`/`\r` → `\n`，按换行拆分并过滤空白行，第 `k` 条非空行即 **1-based 第 `k` 段**。
- **定点精修前后只读语境**：`FusionWorkflowRequest` 与前端 AI 精修 Prompt 新增可选只读语境字段 `contextBefore?: string`、`contextAfter?: string`（目标段前后各 1~2 段），强约束仅重写目标段、严禁改动上下语境。

| 方法与路径 | 入参 | 出参与关键约束 |
| --- | --- | --- |
| `POST /api/projects/{pid}/chapters/{cid}/patch-segment` | 单段：`{ mode: "paragraph_index" \| "anchor_text", paragraphIndex?: int, anchorText?: str, contextBefore?: str, contextAfter?: str, replacementText: str, reason?: str, applyMode?: "candidate" \| "direct" }`<br>或多段批处理：`{ patches: [...], reason?: str, applyMode?: "candidate" \| "direct" }` | 短对话支持 `paragraphIndex` + 相邻 `contextBefore`/`contextAfter` 联合定位；多段 `patches` 基于**同一原稿快照**按原稿索引倒序应用并合并产出**单份 `pending` 候选稿**（零偏移错位）；`direct` 受 `locked` 409 拦截；未命中 `404 SEGMENT_NOT_FOUND`；多命中 `409 SEGMENT_AMBIGUOUS`；返回 `{ ok, revision, diff, applied }` |
| `GET /api/projects/{pid}/revisions` | `?chapterId=&status=&before=&limit=30` (`limit: 1..100`) | `{ items: RevisionRecordResponse[], hasMore: bool, beforeCursor: str \| null, total: int }`（彻底取消 20 条硬上限） |
| `GET /api/projects/{pid}/revisions/{rid}/diff` | — | 返回 `RevisionDiffResponse`（`hunks[]`, `hasConflict`, `baseContentHash`, `wordDropTriggered`, `stats`） |
| `POST /api/projects/{pid}/revisions/{rid}/apply` | `{ acceptedHunkIds?: string[] \| null, force?: bool, forceOverwrite?: bool }` | 校验 `locked`（`409 CHAPTER_LOCKED`）、`status=='pending'`（`409 REVISION_INVALID_STATE`）、哈希冲突（`409 REVISION_CONFLICT`）；当所选结果较原文骤降 >40% 且 `forceOverwrite=False` 时返 `409 WORD_COUNT_DROP_GUARD`，**Diff 面板作者人工点击应用时透传 `forceOverwrite=True` 放行写回**；原子写入 `before_snapshot` + `applied_content_hash` + 更新章节正文 + 置 `applied` + 调度后台防抖记忆同步；返回 `{ revision, chapter }` |
| `POST /api/projects/{pid}/revisions/{rid}/reject` | — | 置 `status='rejected'`，正文不变 |
| `POST /api/projects/{pid}/revisions/{rid}/rollback` | `{ force?: bool = False }` | 校验 `locked`（`409 CHAPTER_LOCKED`）、`status=='applied'` 与 `before_snapshot`；比对当前正文哈希与 `applied_content_hash`，若应用后被人工二次编辑且 `not force` 返 `409 REVISION_CONFLICT`（前端弹危险确认后传 `force=True` 放行）；还原正文并置 `status='rolled_back'`；返回 `{ revision, chapter }` |

#### D. 多会话管理、DOCX/设定集导出与 `.txt` 旧稿导入（M2-4 + B-05）
| 方法与路径 | 入参 | 出参与关键约束 |
| --- | --- | --- |
| `GET /api/projects/{pid}/conversations` | — | `ConversationSummaryResponse[]`（`id, projectId, title, messageCount, createdAt, updatedAt`，`updated_at DESC`） |
| `POST /api/projects/{pid}/conversations` | `{ title?: str }` | 新建会话并切换 `workspace_contexts.conversation_id`，返回 `ConversationSummaryResponse` |
| `PATCH /api/projects/{pid}/conversations/{conv_id}` | `{ title: str (1..60) }` | 校验项目归属（`404`），重命名 |
| `DELETE /api/projects/{pid}/conversations/{conv_id}` | — | 若 `dsh_runner.is_turn_active(pid, conv_id)` 返回 `409 CHAT_TURN_IN_PROGRESS`；删除会话、消息与 `conversation_runtime_states`；若为当前会话则切换至最新剩余会话（无则新建空会话），返回 `{ status: "deleted", activeConversationId }` |
| `GET /api/projects/{pid}/export` | `?format=txt\|md\|docx&includeVolumes=true&skipEmpty=false` | **B-05 序章排序修正（全格式生效）**：未分卷章节中 `chapter_order < 第一卷首章 chapter_order` 的序章/楔子排在第一卷之前，其余未分卷尾章排在末卷之后；**纯正文零泄密**（严禁混入章纲/便签/`pending` 修订稿）；`.docx` 强制采用 Word 原生 `paragraph_format.first_line_indent = Pt(24)`（严禁塞 `\u3000\u3000` 全角空格）；空书 `400 EXPORT_EMPTY_BOOK` |
| `GET /api/projects/{pid}/chapters/{cid}/export` | `?format=txt\|md\|docx` | 单章导出（含 `.docx` 原生缩进），空章允许仅导出标题 |
| `GET /api/projects/{pid}/export-bible` | `?format=md\|json&sections=...` | 导出设定集备份（JSON 含 `schemaVersion: "1.2"`、`exportedAt` 及全量结构化实体） |
| `POST /api/projects/import-txt/preview` | `multipart/form-data` (`file` ≤ 10MB `.txt`, `fallbackSplitChars=3000`) | 流式限额 10MB（`413`）；**B-05 编码探测链**：`UTF-16 BOM (le/be) → UTF-8-SIG/UTF-8 → GB18030`（失败 `400 IMPORT_ENCODING_UNSUPPORTED`）；覆盖中文全角数字、`正文 第X章`、`001 标题`、`123、夜袭`、`上架感言`/`完本感言`/`请假条` 等变体，并强制 **4 条正文对话防误切护栏**（独占整行、去首空不以 `“「『"‘` 开头、去空总长 `<= 45` 字、去尾空不以 `。` 或 `，` 结尾）；返回 `{ previewId, bookName, encoding, totalChars, volumeCount, chapterCount, chapters: [{ tempId, volumeTitle, title, charCount, previewSnippet, warning, isShortOrNotice }] }` |
| `POST /api/projects/import-txt/commit` | `{ previewId, name, genre?, state?, chapters: [{ tempId, included, title, volumeTitle?, mergeWithPrev? }] }` | 支持 P0 一键剔除短章/感言与 `mergeWithPrev` 向上合并正文；在 `atomic_write()` 单事务内创建项目、分卷、章节（`status='draft'`），**严禁触发批量 LLM 摘要**，返回轻量 `WorkspaceResponse` |

### 3.3 新增与增强 MCP 工具契约（`mcp/server.py`）
1. `upsert_timeline_event(project_id, title, story_time="", chapter_id=None, chapter_order=None, description="", participants=None, impact="", event_id=None)`
2. `list_timeline_events(project_id, chapter_order_max=None)`
3. `upsert_lore_entry(project_id, name, category="other", summary="", detail="", is_core_rule=False, aliases=None, tags=None, entry_id=None)` — 强校验 `category` 白名单 + 中文同义词归一化。
4. `search_lore_entries(project_id, query="", category="", core_only=False, limit=10)` — 走双路合并去重（名称/别名子串直击优先 + FTS5 `trigram` 兜底）。
5. `patch_chapter_segment(project_id, chapter_id, mode, replacement_text="", paragraph_index=None, anchor_text="", context_before="", context_after="", patches=None, reason="", apply_mode="candidate")` — 同 REST 契约（支持单段与单快照多段 `patches`）；`locked` 章仅放行 `apply_mode="candidate"`。
6. `save_chapter_draft(..., force_overwrite: bool = False)` — 新增 `WORD_COUNT_DROP_GUARD` 拦截：原章 ≥500 字且新稿 <60% 且 `not force_overwrite` 时，转存 `pending` 修订稿并返回 `{"ok": False, "code": "WORD_COUNT_DROP_GUARD", "revisionId": ..., "originalChars": ..., "newChars": ..., "error": ...}`。
7. `export_project(project_id, scope="book", format="txt", output_filename="", include_volumes=True, skip_empty=False)` — 受控写入 `<runtime_root>/exports/<safe_project_id>/`，拦截任何 `..`/`/`/`\`/`:` 返回 `EXPORT_PATH_FORBIDDEN`。

### 3.4 轻量 SSE `workspace_update` 与 DSH 提示上下文优化（M2-4 + S-03）
- **S-03（`dsh_runner.py` 活跃角色与当前卷优先注入）**：`_capture_creation_state` / `_build_prompt` 不再对角色与分卷执行朴素 `chars[:12]` / `vols[:8]` 硬切片，改为优先收录**全部主角（`protagonist`）+ 当前打开章节章纲 `participants` 命中角色 + 当前激活章节所属分卷**，再按剩余名额补齐其他角色与分卷，避免百章长篇中 DSH 聊天侧看不到当前活跃角色与当前卷。
- **轻量 SSE `workspace_update`**：`dsh_runner.py` 不再在每次写工具完成后调用 `_workspace_snapshot(project_id)` 序列化整书 JSON，改为发送单帧 `< 512 B` 的轻量域变更事件：
```json
{
  "type": "workspace_update",
  "kind": "character",
  "domains": ["characters"],
  "targetId": "char-xxx",
  "targetTitle": "林栖"
}
```
- **工具到 `domains` 映射表**：
  - `create_project` / `update_project_meta` → `["project"]`
  - `upsert_story_spec` → `["story_assets"]`
  - `upsert_character` → `["characters"]`
  - `upsert_relationship` → `["relationships"]`
  - `upsert_volume` → `["volumes"]`
  - `upsert_chapter_outline` → `["chapters", "chapter_outlines"]`
  - `upsert_foreshadow` → `["foreshadows"]`
  - `upsert_timeline_event` → `["timeline"]`
  - `upsert_lore_entry` → `["lore"]`
  - `save_chapter_draft` → `["chapters"]`（若触发 `WORD_COUNT_DROP_GUARD` 降级候选稿则 `["revisions"]`）
  - `patch_chapter_segment` / `save_chapter_revision` → `["revisions"]`（`direct`/`apply_to_chapter=True` 时 `["chapters", "revisions"]`）
  - `sync_chapter_memory` → `["character_states", "foreshadows"]`
- **前端消费策略**：收到 `workspace_update` 后，按 `domains` 递增对应轻量版本号（`assetVersion` / `revisionVersion` / 仅当 `domains` 含 `"chapters"` 且 `targetId === activeChapterId` 时刷新单章正文）；流结束 `done` 事件下发的 `workspace` 已移除 `chapters[].content`，保持 `< 120 KB`。

---

## 四、安全、性能与可观测性要求

1. **防路径穿越与上传安全**：
   - MCP `export_project` 严守受控目录 `<runtime_root>/exports/<safe_project_id>/`，拒绝一切含 `..`/路径分隔符/盘符的文件名并做 `is_relative_to` 二次断言（AC-22）。
   - `.txt` 导入沿用 10MB 流式分块限额（`413 UPLOAD_TOO_LARGE`）+ `.txt` 扩展名白名单 + `<= 2000` 章硬上限 + 单次预览缓存上限（20 条 / 30 分钟 TTL 自动淘汰，防内存泄漏）。
   - `T-05` 上传文件名修复：`routers/materials.py` 与 `routers/styles.py` 保留 UUID 临时文件防并发覆写，同时将清洗后的原始上传文件名传入 `library_name` / `source_file_name` / `name` 元数据（AC-29）。
2. **跨项目 IDOR 全覆盖**：
   - 所有新增端点（`GET /chapters/{cid}`、`timeline`、`lore`、`revisions`、`conversations`、`foreshadowing-events`、`export-bible`）及 `volumeId` 归卷操作均强制校验 `project_id` 归属，越权统一返回 `404 RESOURCE_NOT_FOUND` 并记录 `security_guard_triggered guard=idor`。
3. **百章性能指标底线**：
   - 100 章 × 3000 字项目：`GET /api/workspace` 响应体 `< 120 KB`、耗时 `< 300ms`；
   - `get_effective_character_states_before`（100 章 × 50 角色）耗时 `< 20ms`；
   - 单帧 SSE `workspace_update` 载荷 `< 2 KB`；
   - 老书 `.txt` 批量导入严禁触发批量 LLM 摘要风暴。
4. **可观测性事件日志（为 OPS 本地统计预留，零正文/零书名）**：
   - 后端记录结构化 INFO/WARNING 日志事件：`context_v2_assembled(token_estimate, dropped_count, lore_hits, char_count)`、`word_count_drop_guarded(original_chars, new_chars)`、`revision_applied(scope, accepted_hunks)`、`revision_rolled_back`、`txt_import_committed(volume_count, chapter_count)`、`export_completed(scope, format, total_chars)`。

---

## 五、Orca Worktree 拆分与文件边界矩阵（Stage 3 零冲突铁律）

### 5.1 两波四 Worktree 零重叠拓扑

```mermaid
flowchart LR
    M["main @ ec47e7e (v1.1.0)"] --> W1["WT-1: feat/v12-be-memory-storage\n(DB v5迁移+动态记忆V2+Diff/Import服务+多段融合)"]
    M --> W3["WT-3: feat/v12-fe-core-ui-m25\n(Types/API/Store+Esc栈/Toast+Diff面板+编辑器2层+修订/设置页)"]
    W1 -->|"合入1"| M1["整合点 A"]
    W3 -->|"合入2"| M1
    M1 --> W2["WT-2: feat/v12-be-api-mcp-export\n(路由/DOCX+Bible导出/MCP工具/轻量SSE/T-05)"]
    M1 --> W4["WT-4: feat/v12-fe-assets-import-chat\n(伏笔/关系/卷章/词条/时间线/大纲+多会话+导出/导入弹窗)"]
    W2 -->|"合入3"| FIN["v1.2 集成验收 (pytest双模式 + vitest + tsc + build + 双视口QA)"]
    W4 -->|"合入4"| FIN
```

> **零冲突铁律与 `v1.1.0` 白名单零扩域核验**：4 个子 Worktree 之间的 Allowed Paths **完全互斥（零文件交集）**。本次吸收 PRD `v1.1.0` 的 `B-01 ~ B-05` 与 `S-03` 全部增量均落在既有白名单内，**无需新增或跨组移动任何文件**（`B-01`/`B-02`/`B-03`/`B-04`/`B-05` 后端核心逻辑归 WT-1；`B-05` 导出序章排序/原生缩进、`S-03` `dsh_runner.py` 活跃角色与当前卷优先及路由/MCP 归 WT-2；`B-04` Diff 折叠/批选/`forceOverwrite`/前后只读语境归 WT-3；`B-03` 伏笔 `confirm_resolve`/`mark_advancing` 与 `B-05` `ImportTxtWizardModal` P0 合并/一键剔除归 WT-4）。Wave 1（WT-1 + WT-3）可基于 `main @ ec47e7e` 立即并行启动并独立过测；Wave 2（WT-2 + WT-4）在 Wave 1 合入后 Rebase 并行启动。

### 5.2 文件边界白名单矩阵

| 子任务 ID | 子 Worktree 分支名 | 允许修改/新建的文件白名单（Allowed Paths） | 禁止触碰范围（Forbidden Paths） | 依赖关系 |
| --- | --- | --- | --- | --- |
| **WT-1** | `feat/v12-be-memory-storage` | `apps/api/writer_agent_api/schemas.py`<br>`apps/api/writer_agent_api/services/workspace_service.py`<br>`apps/api/writer_agent_api/services/diff_service.py` *(新建)*<br>`apps/api/writer_agent_api/services/txt_import_service.py` *(新建)*<br>`apps/api/writer_agent_api/knowledge/context_blocks.py`<br>`apps/api/writer_agent_api/knowledge/store.py`<br>`apps/api/writer_agent_api/services/verify_service.py`<br>`apps/api/writer_agent_api/services/creation_service.py`<br>`apps/api/writer_agent_api/services/memory_sync_service.py`<br>`apps/api/writer_agent_api/services/workflow_service.py`<br>`apps/api/tests/test_v12_memory_diff_import.py` *(新建)* | 严禁修改：`pyproject.toml`、`requirements.txt`、`deps.py`、`main.py`、`export_service.py`、`dsh_runner.py`、`mcp/server.py`、全部 `routers/**`、全部 `apps/web/**`、`docs/**` | 无（基于 `main @ ec47e7e` 立即启动，Wave 1 合入） |
| **WT-3** | `feat/v12-fe-core-ui-m25` | `apps/web/tailwind.config.ts`<br>`apps/web/src/app/globals.css`<br>`apps/web/src/types/workspace.ts`<br>`apps/web/src/lib/api/writer-agent-api.ts`<br>`apps/web/src/lib/modal-escape-stack.ts` *(新建，T-02)*<br>`apps/web/src/stores/workspace-store.ts`<br>`apps/web/src/components/ui/confirm-dialog.tsx` *(T-01)*<br>`apps/web/src/components/ui/toast.tsx` *(T-07)*<br>`apps/web/src/components/diff/RevisionDiffPanel.tsx` *(新建)*<br>`apps/web/src/components/editor/ChapterEditorClient.tsx` *(M2-2 + T-06 + 懒加载 + 单章docx)*<br>`apps/web/src/components/workspace/RevisionsClient.tsx`<br>`apps/web/src/components/workspace/SettingsClient.tsx`<br>`apps/web/src/__tests__/v12-core-diff-m25.test.ts` *(新建)* | 严禁修改：全部 `apps/api/**`、`apps/dsh/**`、`AssetTree.tsx`、`ForeshadowBoard.tsx`、`BookOutlineEditor.tsx`、`ChapterOutlineEditor.tsx`、`VolumeOutlineEditor.tsx`、`CharacterEditDrawer.tsx`、`ChapterTreeByVolume.tsx`、`RelationsGraphPanel.tsx`、`RelationshipModal.tsx`、`WorkbenchMain.tsx`、`ContextChatPanel.tsx`、`ExportModal.tsx`、`ImportTxtWizardModal.tsx`、`BookshelfHome.tsx`、`AppShell.tsx`、`ModelApiSettingsPanel.tsx`、`docs/**` | 无（与 WT-1 并行启动；严格按本 RFC 第三章及 `docs/design/writer-agent-v1.2-ui-spec.md` 暴露全部客户端 API、Store、`DESIGN.md` Diff/Pulse Token 与 `modal-escape-stack.ts` 契约，Wave 1 合入） |
| **WT-2** | `feat/v12-be-api-mcp-export` | `pyproject.toml`<br>`requirements.txt`<br>`apps/api/writer_agent_api/deps.py`<br>`apps/api/writer_agent_api/main.py`<br>`apps/api/writer_agent_api/services/export_service.py`<br>`apps/api/writer_agent_api/services/dsh_runner.py`<br>`apps/api/writer_agent_api/mcp/server.py`<br>`apps/api/writer_agent_api/routers/workspace.py`<br>`apps/api/writer_agent_api/routers/export.py`<br>`apps/api/writer_agent_api/routers/chat.py`<br>`apps/api/writer_agent_api/routers/materials.py` *(T-05)*<br>`apps/api/writer_agent_api/routers/styles.py` *(T-05)*<br>`apps/api/writer_agent_api/routers/revisions.py` *(新建)*<br>`apps/api/writer_agent_api/routers/conversations.py` *(新建)*<br>`apps/api/writer_agent_api/routers/import_txt.py` *(新建)*<br>`apps/api/tests/test_v11_core_export.py` *(仅更新 L419 对齐懒加载契约)*<br>`apps/api/tests/test_v12_api_mcp_export.py` *(新建)* | 严禁修改：WT-1 白名单内任何文件（仅导入调用公开方法）、全部 `apps/web/**`、`docs/**` | 依赖 **WT-1** 合入（复用 v5 表方法、`DiffService`、`TxtImportService`、V2 上下文与新 Schemas） |
| **WT-4** | `feat/v12-fe-assets-import-chat` | `apps/web/src/components/asset-hierarchy/hier-loaders.ts`<br>`apps/web/src/components/asset-hierarchy/AssetsOverview.tsx`<br>`apps/web/src/components/asset-hierarchy/AssetTree.tsx`<br>`apps/web/src/components/asset-hierarchy/LoreEntriesPanel.tsx` *(新建)*<br>`apps/web/src/components/asset-hierarchy/TimelinePanel.tsx` *(新建)*<br>`apps/web/src/components/asset-hierarchy/ForeshadowBoard.tsx`<br>`apps/web/src/components/asset-hierarchy/BookOutlineEditor.tsx`<br>`apps/web/src/components/asset-hierarchy/ChapterOutlineEditor.tsx` *(T-04)*<br>`apps/web/src/components/asset-hierarchy/VolumeOutlineEditor.tsx`<br>`apps/web/src/components/asset-hierarchy/CharacterEditDrawer.tsx`<br>`apps/web/src/components/chapter-tree/ChapterTreeByVolume.tsx`<br>`apps/web/src/components/relations/RelationsGraphPanel.tsx`<br>`apps/web/src/components/relations/RelationshipModal.tsx` *(新建)*<br>`apps/web/src/components/workbench/WorkbenchMain.tsx`<br>`apps/web/src/components/chat/ContextChatPanel.tsx`<br>`apps/web/src/components/settings/ModelApiSettingsPanel.tsx` *(T-02 委托统一栈)*<br>`apps/web/src/components/export/ExportModal.tsx`<br>`apps/web/src/components/home/ImportTxtWizardModal.tsx` *(新建)*<br>`apps/web/src/components/home/BookshelfHome.tsx`<br>`apps/web/src/components/app-shell/AppShell.tsx`<br>`apps/web/src/__tests__/v12-assets-import-chat.test.ts` *(新建)* | 严禁修改：全部 `apps/api/**`、`apps/dsh/**`、WT-3 白名单内任何文件（直接消费 WT-3 的 API、Store、`modal-escape-stack.ts`、`RevisionDiffPanel` 与 `Toast`/`ConfirmDialog`）、`docs/**` | 依赖 **WT-3** 合入（复用 v1.2 类型/API、懒加载 Store、`modal-escape-stack.ts` 栈与 Diff 面板） |

### 5.3 WT-3 须向 WT-4 预暴露的最小前端契约（防跨波返工）

1. **`apps/web/src/lib/modal-escape-stack.ts`**（T-02）：
   - `registerModalEscape(id: string, onClose: () => void): () => void`（维护全局 LIFO 栈；在 `window` 捕获阶段仅触发栈顶 `onClose` 并 `stopImmediatePropagation()`；`ConfirmDialog` 在捕获阶段处于最高优先级）。
   - `useModalEscape(active: boolean, onClose: () => void): void`（React Hook 封装）。
2. **`apps/web/src/stores/workspace-store.ts`**：
   - `chapterContentCache: Record<string, { content: string; updatedAt?: string }>` + `loadChapterContent(projectId: string, chapterId: string, force?: boolean): Promise<string>` + `patchLocalChapterContent(chapterId: string, content: string, updatedAt?: string): void`
   - `applyWorkspaceDomains(domains: string[], targetId?: string): void`（处理轻量 SSE `workspace_update`：递增 `assetVersion` / `revisionVersion` 并按需失效 `chapterContentCache[targetId]`）
   - `conversations: ConversationSummary[]` + `refreshConversations(projectId: string): Promise<void>` + `switchConversation(projectId: string, conversationId: string): Promise<void>`
   - 修复 `navigateCanvas`：先调用 `persistContext(..., { force: true })` 再更新本地 layout/focus，根治短路跳持久化。
3. **`apps/web/src/lib/api/writer-agent-api.ts`**：
   - 完整导出 v1.2 全部 REST 客户端函数：`getChapterDetail`、`listTimelineEvents` / `createTimelineEvent` / `updateTimelineEvent` / `deleteTimelineEvent`、`listLoreEntries` / `createLoreEntry` / `updateLoreEntry` / `deleteLoreEntry`、`resolveForeshadowEventSync`、`createRelationship` / `updateRelationship` / `deleteRelationship`、`listRevisionsPage` / `getRevisionDiff` / `patchChapterSegment` / `applyRevision` / `rejectRevision` / `rollbackRevision`、`listConversations` / `createConversation` / `renameConversation` / `deleteConversation`、`downloadProjectExport`（支持 `docx`）、`downloadChapterExport`（支持 `docx`）、`downloadStoryBibleExport`（`md`/`json`）、`previewImportTxt` / `commitImportTxt`。

---

## 六、AC-01 ~ AC-32 与 M2-5 尾项覆盖闭环校验

- **M2-1（AC-01 ~ AC-09）**：WT-1（v5 迁移、`character_states` 增量合并与前 `N-1` 回溯、V2 动态上下文、`lore_entries`+FTS5、`timeline_events`、伏笔双表联动、`verify_service`/`creation_service` 升级）+ WT-2（REST + MCP 工具与枚举/IDOR 校验）+ WT-4（`AssetTree`/`LoreEntriesPanel`/`TimelinePanel`/`ForeshadowBoard`）。
- **M2-2（AC-10 ~ AC-15）**：WT-1（`DiffService`、多段融合聚合、候选修订）+ WT-2（`routers/revisions.py`、MCP `patch_chapter_segment` + `WORD_COUNT_DROP_GUARD`）+ WT-3（`RevisionDiffPanel`、编辑器 2 层收口与 0-Token 热点定位高亮、`RevisionsClient` 升级）。
- **M2-3（AC-16 ~ AC-20）**：WT-1/WT-2（`volumeId` 归卷与锁章兼容、关系自连/重复校验）+ WT-4（`ChapterTreeByVolume` 拖拽归卷、`WorkbenchMain`/`VolumeOutlineEditor` 直达选卷、`ForeshadowBoard` 真编辑、`RelationsGraphPanel` 缩放平移连线 CRUD、`BookOutlineEditor` 保护、`CharacterEditDrawer` 逗号修复）。
- **M2-4（AC-21 ~ AC-26）**：WT-1（`TxtImportService`、多会话 DB、懒加载 `get_workspace`）+ WT-2（`python-docx` + Bible 导出、沙箱 MCP `export_project`、`routers/import_txt.py`、`routers/conversations.py`、轻量 SSE `domains`）+ WT-3（懒加载 Store、`navigateCanvas`、`SettingsClient` 关联统一）+ WT-4（`ExportModal`、`ImportTxtWizardModal`/`BookshelfHome`、`ContextChatPanel` 多会话）。
- **M2-5 & 门禁（AC-27 ~ AC-32）**：T-01/T-02/T-03/T-06/T-07 归属 WT-3，T-05 归属 WT-2，T-02 委托与 T-04 归属 WT-4；全量单测、旧库迁移测试与双视口回归由 Wave 2 合入后统一验收。

---

## 修订记录

| 版本 | 日期 | 修订人 | 修订说明 |
| --- | --- | --- | --- |
| `v1.0.0` | 2026-12-26 | 系统架构师ARCH-AGY-DEV | Stage 2 初版 RFC：锁死 v5 无损迁移、动态上下文 V2、Diff/Patch 契约、14 项新增错误码、DOCX/Bible 导出、`.txt` 导入、百章懒加载与 4 路零重叠 Worktree 白名单 |
| `v1.1.0` | 2026-12-26 | 系统架构师ARCH-AGY-DEV | 极速增量对齐 PRD `v1.1.0`（吸收小说总编 `B-01 ~ B-05` + `S-03`）：重排上下文 P0~P5 预算与 2 字短词双路召回；补列 `character_states.is_flashback` 与死亡/跨卷隔离；收紧伏笔防误关 `resolved` 审批接口；补全统一段落切分、单快照多段合并、`applied_content_hash` 回滚冲突、`forceOverwrite` 放行与前后只读语境；补齐 UTF-16 探测/4 条对话防误切护栏/序章排序/`.docx` 原生缩进及 `dsh_runner.py` 活跃角色/当前卷优先；确认 4 路 Worktree 白名单零扩域 |
