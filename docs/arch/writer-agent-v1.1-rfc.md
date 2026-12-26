# WriterAgent v1.1 架构技术方案（RFC）与 Worktree 文件边界白名单

| 文档属性 | 内容 |
| --- | --- |
| **文档版本** | `v1.0.0`（Stage 2 联合评审正式定稿） |
| **创建日期** | 2026-12-25 |
| **责任人** | 系统架构师（`bot:系统架构师ARCH-AGY-DEV`） |
| **目标项目** | `C:\Project\WriterAgent`（仓库：`sixue-yang/WriterAgent`，基准提交：`main @ 70a977f`） |
| **上游 PRD** | `docs/prd/writer-agent-v1.1-prd.md`（`v1.0.0`，覆盖 `M1-1 ~ M1-5`、`AC-01 ~ AC-32`） |
| **关联追踪** | `item:4`（WriterAgent 现象级优化 · 一期 v1.1） |
| **评审结论** | **`[通过]`**（含 4 项技术口径锁死说明，无阻塞级 PRD 冲突） |

---

## 一、架构评估与技术选型

### 1.1 总体架构方向与零新增依赖原则

WriterAgent v1 已收口为 **Next.js 15（Warm Paper 工作台）+ FastAPI（REST & Streamable HTTP MCP）+ DeepSeek Harness (`@deepseek-ai/dsh`) 子进程 + 3 个本地 SQLite 库（`workspace.db` / `materials.db` / `styles.db`）**。

v1.1 定位为「止血与信任底线」，架构演进严格遵循 **“零新增第三方重依赖、最小侵入、单一真相源、向后兼容现有测试”** 原则：

| 能力域 | 选型决策 | 复用现有模块 / 标准库 | 为什么不引入新依赖 |
| --- | --- | --- | --- |
| **统一 LLM 动态工厂** | `DynamicLLMClient` 代理模式（实现 `BaseLLMClient`） | 复用 `LlmSettingsService`、`LangChainLLMClient`、`httpx`（`openai`/`anthropic`/`mcp` 已传递安装） | 无需引入 `langchain-google-genai` 或重型 DI 框架；通过代理对象透明注入既有 8 个服务单例，不破坏构造函数签名与 `WRITER_AGENT_LLM_MODE=stub` 测试路径 |
| **Google Gemini 协议支持** | 内置轻量 `GeminiRestLLMClient`（基于 `httpx` 直调 `/v1beta/models/{model}:generateContent`） | `httpx` + `BaseLLMClient` 协议 | 避免新增依赖包，同时兼容官方与第三方 Gemini 代理端点；未知协议统一抛 `LLM_PROTOCOL_UNSUPPORTED`（HTTP 400） |
| **后台异步记忆提取队列** | 进程内 `asyncio` 章节级防抖队列 `MemorySyncService` | Python 标准库 `asyncio` + `hashlib` + FastAPI `lifespan` | 个人单机工作台无需 Celery/Redis；通过 `lifespan` 绑定主事件循环、防抖 10s 合并连续保存、并在关闭时优雅取消/排水 |
| **DSH 安全 YAML 渲染** | `yaml.safe_load` + 结构化字典修改 + `yaml.safe_dump` | 已装依赖 `pyyaml>=6.0.0` | 彻底消灭字符串拼接与 `re.sub` 反向引用注入（`\1`/`\g`/`!!js/function`） |
| **SQLite 并发基座** | 共享 `ThreadLocalSQLiteMixin`（每线程独立连接 + WAL + `busy_timeout=5000` + `foreign_keys=ON`） | Python 标准库 `sqlite3` + `threading` | 不引入 SQLAlchemy/Alembic 增加迁移风险；复用 `WorkspaceService` 已验证的 `threading.local` + `atomic_write` 真事务模型，补齐 `materials.db` 与 `styles.db` 短板 |
| **单章/整书导出** | 独立 `ExportService` + `routers/export.py` 流式纯文本响应 | Python 标准库 `urllib.parse.quote` + FastAPI `Response` | v1.1 仅交付 `.txt`/`.md` UTF-8 纯文本，零外部文档库依赖 |

### 1.2 针对 PRD 的 4 项技术口径锁死（ADR）

1. **上传路径兼容锁死**：PRD §3.4.3 写作 `/api/materials/upload`，代码仓库既有正式路由为 **`POST /api/materials/import-upload`**（`routers/materials.py:44`）。v1.1 锁死保持 `/api/materials/import-upload` 不改路径以兼容前端与测试，同时对其与 `/api/styles/extract-upload` 统一施加 10MB 流式限额与 UUID 临时文件清理。
2. **锁定章节删除锁死**：对齐 PRD §4.2 权限矩阵，`DELETE /api/projects/{project_id}/chapters/{chapter_id}` 在目标章节 `status == 'locked'` 时，后端必须返回 **`HTTP 409 Conflict`（`code: "CHAPTER_LOCKED"`）**。
3. **导出可选参数锁死**：整书导出端点 `GET /api/projects/{project_id}/export` 同时支持查询参数 `includeVolumes: bool = True` 与 `skipEmpty: bool = False`，使 P0 默认行为（保留空章标题、含卷标题）与 P1 可选复选框共用同一后端契约。
4. **MCP `export_project` 延后决议**：响应 PRD §6.3 #5，**v1.1 不新增 MCP `export_project` 工具**（延至 v1.2 评估）。理由：外部 MCP 客户端已具备 `get_project_overview` 与 `read_chapter` 能力，v1.1 应锁定核心止血范围，避免扩散 MCP 协议测试面。

---

## 二、数据模型与存储变更

### 2.1 `workspace.db` 增量迁移（`_migrate_v4`，幂等可重跑）

在 `WorkspaceService._init_schema()` 末尾追加 `_migrate_v4()`，沿用 `PRAGMA table_info` 探测列存在性的幂等模式，**完全向后兼容老库数据**：

1. **`chapter_summaries` 表扩列**（用于异步提取防覆盖仲裁）：
   - `source TEXT NOT NULL DEFAULT 'auto'` — 枚举：`dsh`（MCP `sync_chapter_memory` 写入）| `manual`（用户手动点「生成摘要」写入）| `auto`（后台防抖队列写入）。
   - `content_hash TEXT NOT NULL DEFAULT ''` — 摘要生成时刻章节正文的 SHA-256 十六进制摘要（`hashlib.sha256(content.encode("utf-8")).hexdigest()`）。
2. **`messages` 表补索引**（支撑最新 N 条倒序分页查询）：
   - `CREATE INDEX IF NOT EXISTS idx_messages_project_conv_created ON messages(project_id, conversation_id, created_at DESC);`
3. **`chapter_summaries` / `foreshadowing_events` / `character_states` 级联清理**：
   - 因 SQLite 不支持对既有表 `ALTER TABLE ADD CONSTRAINT FOREIGN KEY`，在 `delete_chapter(project_id, chapter_id)` 中显式同事务删除：
     - `DELETE FROM chapter_summaries WHERE project_id = ? AND chapter_id = ?`
     - `DELETE FROM foreshadowing_events WHERE project_id = ? AND chapter_id = ?`
     - `DELETE FROM character_states WHERE project_id = ? AND chapter_id = ?`
     - `DELETE FROM chapter_outlines WHERE project_id = ? AND chapter_id = ?`
   - 在 `delete_project(project_id)` 事务内补齐清理 `phase_history`、`project_drafts`、`conversation_runtime_states`、`volumes`、`characters`、`character_relationships`、`project_material_libraries` 等全部表记录。

### 2.2 三库统一 SQLite 并发基座（`services/sqlite_utils.py`）

新增 `apps/api/writer_agent_api/services/sqlite_utils.py`，提供 `ThreadLocalSQLiteStore` 基类/工具：

- **连接隔离**：每个线程通过 `threading.local()` 持有独立 `sqlite3.Connection`（禁止跨线程共享单个连接对象），同时维护线程连接注册表支持 `close_all()`（保障 Windows 下测试临时目录可被干净删除）。
- **统一 PRAGMA 初始化**（每条新连接建立时强制执行）：
  ```sql
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;
  ```
  （`WorkspaceService` 保留 `busy_timeout = 30000` 以兼容批量写操作，同步补齐 `synchronous = NORMAL`。）
- **接入范围**：
  - `MaterialLibraryService`（`materials.db`）：移除单连接 `check_same_thread=False`，改为继承/组合 `ThreadLocalSQLiteStore` + `self._lock` 写串行化；新增 `delete_project_links(project_id: str) -> int`。
  - `StyleService`（`styles.db`）：移除单连接 `check_same_thread=False`，改为组合 `ThreadLocalSQLiteStore` + `self._lock` 写串行化；保留 FTS5 `trigram` 虚表与 `unbind_project_style(project_id)`。

### 2.3 跨三库与文件系统级联删除编排（`delete_project`）

为避免 `WorkspaceService` 与 `StyleService`/`DshRunner` 循环依赖，在 `routers/workspace.py`（或 `deps.py` 编排函数 `delete_project_cascade(project_id)`）按以下顺序执行完整清理：

1. `memory_sync_service().cancel_project(project_id)` — 取消该项目所有待执行/防抖中的异步记忆提取任务；
2. `workspace_service().delete_project(project_id)` — 删除 `workspace.db` 全部项目数据（不存在时抛 `KeyError` -> 404）；
3. `material_service().delete_project_links(project_id)` — 删除 `materials.db` 中 `project_material_libraries` 绑定；
4. `style_service().unbind_project_style(project_id)` — 删除 `styles.db` 中 `project_style_bindings` 绑定；
5. `dsh_runner().cleanup_project_home(project_id)` — 计算 `target = (self._dsh_root / safe_id).resolve()`，严格断言 `target.is_relative_to(self._dsh_root.resolve())` 且 `target != self._dsh_root.resolve()` 后执行 `shutil.rmtree(target, ignore_errors=True)`。

### 2.4 单一 LLM 配置真相源与动态客户端工厂

#### 配置版本与热刷新机制
- `LlmSettingsService` 新增单调递增整型版本号 `_version: int = 0`（受 `self._lock` 保护），每次 `update_settings()` 成功落盘后 `_version += 1`。
- `LlmSettingsService.config_fingerprint() -> tuple` 返回 `(version, file_mtime_ns, preset, protocol, base_url, model, api_key)`，既响应同进程 API 热更新，也感知外部直接编辑 `llm_settings.json`。

#### `DynamicLLMClient`（`apps/api/writer_agent_api/llm/dynamic_client.py`）
实现 `BaseLLMClient` 协议，作为 `deps.llm_client()` 返回的唯一代理对象注入全部服务（`summarizer` / `verifier` / `knowledge_store` / `diagnosis_service` / `revision_service` / `workflow_service` / `creation_service` / `style_service`）：

1. **测试桩判定**：若 `os.environ.get("WRITER_AGENT_LLM_MODE", "").lower() in ("stub", "off", "0")`，始终委托给 `StubLLMClient()`（`is_real=False`），保障 `pytest` 离线回归零外网请求。
2. **动态解析与缓存**：非 stub 模式下，读取 `LlmSettingsService.resolve_effective()`：
   - 若 `api_key` 为空（且非本地免密 `key_source == "local"`）：
     - `is_real` 返回 `False`；
     - `require_configured()` / `chat()` / `achat()` / `stream()` 抛出 **`LlmNotConfiguredError`**（不再静默构造 `StubLLMClient`）。
   - 按 `protocol` 路由构造真实客户端（并按 fingerprint 缓存至下次配置变更）：
     - `deepseek-official` → `LangChainLLMClient(ChatOpenAI, base_url=base_url or "https://api.deepseek.com/v1")`
     - `openai-completions` → `LangChainLLMClient(ChatOpenAI, base_url=base_url)`
     - `anthropic-messages` → `LangChainLLMClient(ChatAnthropic, base_url=base_url)`
     - `google-generative-ai` → `GeminiRestLLMClient(base_url=base_url or "https://generativelanguage.googleapis.com", api_key=api_key, model=model)`
     - 其他未知协议 → 抛出 **`LlmProtocolUnsupportedError`**。
3. **服务侧未配 Key 行为统一**：
   - 显式 AI 端点（`/chapters/{cid}/summarize`、`/summarize-all`、`/chapters/{cid}/verify`、`/knowledge-query`、`/diagnose`、`/revise`、`/workflows/diagnose`、`/workflows/fusion-revision`、`/chapters/generate`、`/chapters/generate-stream`、`/generate-outline`）：若非 stub 模式且未配 Key，调用 `llm.require_configured()` 抛出 `LlmNotConfiguredError` → 全局异常处理器返回 **`HTTP 400`**（`code: "LLM_NOT_CONFIGURED"`）。
   - `StyleService.extract_profile(use_llm=True)`：若未配 Key 或 LLM 调用失败，按 PRD §3.1 记录 `WARNING` 日志并降级为确定性规则宪法（`sourceMode="deterministic"`，不中断样章提取）；若已配 Key，使用真实 LLM（移除非法参数 `response_format="json"`，读取 `resp.text` 而非 `resp.content`），成功时 `sourceMode="llm_refined"`。
   - `MemorySyncService`（后台自动记忆提取）：捕获 `LlmNotConfiguredError` 标记 `skipped_unconfigured` 并写 `WARNING` 日志，**绝不覆写数据库**。

### 2.5 后台异步记忆提取队列架构（`services/memory_sync_service.py`）

- **数据结构**：
  ```python
  @dataclass
  class MemorySyncRecord:
      project_id: str
      chapter_id: str
      status: Literal["idle", "pending", "syncing", "synced", "failed", "skipped_unconfigured"]
      content_hash: str = ""
      queued_at: str = ""
      updated_at: str = ""
      error: str | None = None
  ```
- **防抖合并流程**：
  1. `PATCH/POST /chapters` 在 SQLite 事务提交后，仅当 `content` 非空且发生变更时调用 `memory_sync_service().schedule(project_id, chapter_id, content)`，耗时 `< 1ms`，不阻塞 HTTP 返回。
  2. `schedule()` 以 `(project_id, chapter_id)` 为键，取消同一章尚未触发的旧 `asyncio.TimerHandle`，重新设定 `debounce_sec`（默认 `10.0s`，支持环境变量 `WRITER_MEMORY_SYNC_DEBOUNCE_SEC` 覆盖以便自动化测试设为 `0.05s`）后投递后台协程 `_run_sync()`，状态置为 `pending`。
  3. 同一章通过 per-chapter `asyncio.Lock` 串行执行 `_run_sync()`，状态流转 `pending -> syncing -> synced | failed | skipped_unconfigured`。
- **防覆写硬仲裁规则**（保障 AC-18）：
  1. 检查 `llm.is_real`（且非 stub）：未配 Key 或 stub 模式 → 直接标记 `skipped_unconfigured`，**严禁写 `chapter_summaries` / `foreshadowing_events`**。
  2. 调用 `summarizer.summarize_via_llm_only(...)`（后台路径严禁走 `_rule_fallback`！）：异常或解析失败或 `summary` 为空 → 记录 `logger.warning(...)` + 标记 `failed`，**严禁清空或覆写已有记录**。
  3. 二次校验最新章正文哈希：若章节已被删除或正文再次被修改（`sha256(latest.content) != task.content_hash`）→ 放弃过期结果，等待新一轮任务。
  4. 校验现有摘要来源：若 `existing = ws.get_chapter_summary(chapter_id)` 存在且 `existing["source"] == "dsh"` 且 `existing["content_hash"] == task.content_hash` → 跳过覆盖（保留 DSH 高质量结果），状态置为 `synced`。
  5. 仅当全部仲裁通过，原子写入 `chapter_summaries(..., source="auto", content_hash=task.content_hash)`、仅在解析出有效伏笔列表或正文发生实质变化时更新 `foreshadowing_events`，并用修正后的 3 参数签名回写 `character_states`。
- **生命周期管理**：
  - `main.py` 的 `lifespan` 启动时调用 `memory_sync_service().attach_loop(asyncio.get_running_loop())`，退出时调用 `await memory_sync_service().shutdown()` 取消所有定时句柄与在途任务。
- **修复 `knowledge/store.py` 必崩点（Crash #2）**：
  - `extract_and_update` 回写角色状态时，按 `mcp/server.py:807-827` 规范化字段映射（`resource -> current_resource`、`relationshipChange -> current_relationship_change`、`publicImage -> current_public_image`、`secret -> current_secret`、`currentGoal -> current_goal`、`currentIdentity -> current_identity`），并写入 `payload["character_id"] = str(matched["id"])`、`payload["chapter_id"] = chapter_id`，按正确 3 参数调用 `self._ws.upsert_character_state(project_id, f"cstate-{uuid.uuid4().hex[:10]}", payload)`。

---

## 三、接口与通信契约（API / Schema）

### 3.1 统一错误响应 Schema 与状态码枚举

所有新增及加固接口的异常均返回统一 JSON 结构（向后兼容 FastAPI 默认 `detail` 字段，前端 `readErrorMessage` 无需破坏性改动即可同时读取 `detail` 与 `code`）：

```json
{
  "detail": "人类可读中文错误说明",
  "code": "ERROR_CODE_ENUM"
}
```

| HTTP 状态码 | `code` 枚举 | 触发场景 | 确定性中文文案（对齐 PRD §4.4） |
| --- | --- | --- | --- |
| `400` | `LLM_NOT_CONFIGURED` | 非 stub 模式下调用 AI 能力但未配 API Key | `尚未配置模型 API Key，请先点击右上角“模型与 API”完成配置后再使用该功能。` |
| `400` | `LLM_PROTOCOL_UNSUPPORTED` | `protocol` 不在白名单或暂不支持 | `不支持的接口协议。` |
| `400` | `LLM_BASE_URL_BLOCKED` | `baseUrl` 非 `http/https` 或命中 SSRF 拦截 | `接口地址格式无效或命中安全拦截规则。` |
| `400` | `LLM_API_KEY_REQUIRED_FOR_NEW_BASE` | 变更 `baseUrl` 拉模型但未传新 `apiKey` | `接口地址已变更，为保护密钥安全不会复用原 Key，请填写新地址对应的 API Key 后重试。` |
| `400` | `EXPORT_EMPTY_BOOK` | 导出整书时项目 0 章节 | `当前作品暂无章节，无法导出。` |
| `400` | `EXPORT_INVALID_FORMAT` | `format` 不在 `txt \| md` | `仅支持导出 txt 或 md 格式。` |
| `400` | `UPLOAD_INVALID_TYPE` | 上传文件扩展名不在白名单 | `仅支持上传 .json（或 .txt/.md）格式文件。` |
| `403` | `IMPORT_PATH_DISABLED` | 调用已下线的 `POST /api/materials/import-file-path` | `出于安全考虑，本机任意路径导入已停用，请使用“上传文件”或“粘贴文本”导入素材。` |
| `404` | `RESOURCE_NOT_FOUND` | 项目/章节/资产不存在或跨项目 IDOR 越权访问 | `资源不存在或无权访问。` |
| `409` | `CHAPTER_LOCKED` | 对 `locked` 章节修改正文/标题/删除/AI 覆写 | `本章已定稿锁定，为保护定稿已阻止修改。如需改动，请先点击“解锁章节”。` |
| `409` | `CHAT_TURN_IN_PROGRESS` | 同会话并发拉起第二轮 DSH 对话 | `AI 搭档正在处理上一轮请求，请等待完成或点击“停止”后再发送。` |
| `413` | `UPLOAD_TOO_LARGE` | 流式读取上传文件超过 10MB（`10,485,760` B） | `文件大小超过 10MB 上限，请拆分后重新上传。` |
| `422` | `VALIDATION_ERROR` | 章节标题为空/超 120 字或字段类型非法 | FastAPI/Pydantic 结构化字段校验详情 |

### 3.2 变更与新增 REST 端点契约

#### 1. 章节局部更新与定稿锁定门禁
- **端点**：`PATCH /api/projects/{project_id}/chapters/{chapter_id}`
- **入参 `ChapterUpdateRequest`**（camelCase / snake_case 双兼容）：
  | 字段 | 类型 | 必填 | 约束 |
  | --- | --- | --- | --- |
  | `content` | `string \| null` | 否（默认 `None`） | 为 `None` 时保持原正文不变，不触发记忆提取 |
  | `title` | `string \| null` | 否 | 非 `None` 时 `strip()` 后长度必须 `1..120`，否则 `422` |
  | `status` | `"draft" \| "reviewing" \| "revised" \| "locked" \| null` | 否 | 允许从 `locked` 切为非 `locked` 实现解锁 |
  | `chapterOrder` | `int \| null` | 否 | `>= 1` |
- **锁定校验逻辑**：
  - 若 `current.status == "locked"`：
    - 若请求包含非 `None` 的 `content` 或 `title` 或 `chapter_order`，且 `request.status` 为 `None` 或 `"locked"` → 返回 **`409 CHAPTER_LOCKED`**；
    - 仅更新 `status` 为非 `"locked"`（解锁）→ 放行并返回 `200 ChapterResponse`。
- **同步扩展**：
  - `DELETE /api/projects/{project_id}/chapters/{chapter_id}`：若 `current.status == "locked"` → 返回 **`409 CHAPTER_LOCKED`**。
  - `POST /api/projects/{project_id}/chapters/generate`：若 `targetChapterId` 指向 `locked` 章节 → 返回 **`409 CHAPTER_LOCKED`**。

#### 2. 章节异步记忆同步状态查询（新增）
- **端点**：`GET /api/projects/{project_id}/chapters/{chapter_id}/memory-sync-status`
- **出参（`200`）**：
  ```json
  {
    "projectId": "project-xxx",
    "chapterId": "ch-xxx",
    "status": "idle | pending | syncing | synced | failed | skipped_unconfigured",
    "updatedAt": "2026-12-25T15:00:00+00:00",
    "error": null
  }
  ```
- **前端四态支持**：`pending`/`syncing` 显示同步中、`synced` 显示已同步、`failed`/`skipped_unconfigured` 显示原因并允许点击「重新生成」手动触发 `POST .../summarize`。

#### 3. 对话历史分页（新增端点 + `WorkspaceResponse` 向后兼容扩展）
- **`GET /api/workspace?project_id=...`**：
  - `messages` 默认返回**最新 50 条**（按 `created_at ASC` 正序排列，含最新一条）；
  - 新增字段：`hasMoreMessages: boolean`（默认 `false`）、`messagesBeforeCursor: string | null`（最早一条消息的 `id`）。
- **新增端点**：`GET /api/chat/messages`
  - **Query 参数**：
    | 参数 | 类型 | 必填 | 默认值 | 说明 |
    | --- | --- | --- | --- | --- |
    | `projectId` | `string` | 是 | - | 项目 ID |
    | `conversationId` | `string` | 否 | 当前项目默认会话 | 会话 ID |
    | `before` | `string` | 否 | `None` | 上一页最早一条消息的 `id`（服务端解析其 `(created_at, rowid)` 作严格倒序游标） |
    | `limit` | `int` | 否 | `50` | 范围 `1..200` |
  - **出参（`200`）**：
    ```json
    {
      "conversationId": "conv-xxx",
      "messages": [ /* ConversationMessageResponse[], 正序 */ ],
      "hasMore": true,
      "beforeCursor": "msg-oldest-in-page"
    }
    ```

#### 4. 单章与整书导出（M1-5 新增）
- **整书导出**：`GET /api/projects/{project_id}/export`
  - Query：`format: "txt" | "md" = "txt"`，`includeVolumes: bool = True`，`skipEmpty: bool = False`。
  - 错误：`404`（项目不存在）、`400 EXPORT_INVALID_FORMAT`、`400 EXPORT_EMPTY_BOOK`（项目 0 章，或 `skipEmpty=True` 时全部为空章）。
- **单章导出**：`GET /api/projects/{project_id}/chapters/{chapter_id}/export`
  - Query：`format: "txt" | "md" = "txt"`。
  - 空章允许导出（仅输出章节标题，不报错）；章节不存在或跨项目返回 `404`。
- **响应头规范**：
  - `Content-Type`: `text/plain; charset=utf-8`（`.txt`）或 `text/markdown; charset=utf-8`（`.md`）
  - `Content-Disposition`: `attachment; filename="<ascii_safe>.<ext>"; filename*=UTF-8''<percent_encoded_utf8>.<ext>`
  - `X-Export-Chapter-Count`: 实际导出章节数
  - `X-Export-Total-Chars`: 导出正文总字符数
  - **CORS 强制补充**：`main.py` 的 `CORSMiddleware` 必须增加 `expose_headers=["Content-Disposition", "X-Export-Chapter-Count", "X-Export-Total-Chars"]`，确保前端跨域读取文件名。
- **文件名清洗规则**：将 `\ / : * ? " < > |` 与控制字符（`\x00-\x1f`）替换为 `_`，折叠连续空白与前后点号，截断至 80 字符内，清洗后为空回退为 `untitled-novel`（单章回退 `untitled-chapter`）。
- **整书排序与排版**：
  - 分卷按 `volume_order ASC`，卷内章节按 `chapter_order ASC`；未分卷章节（`volume_id IS NULL` 或对应卷已删）按 `chapter_order ASC` 附于末尾；无卷时直接按 `chapter_order ASC`。
  - 统一 UTF-8 无 BOM，行尾 `\n`。

#### 5. MCP 工具枚举强校验契约（`mcp/server.py`）
所有写入类 MCP 工具入库前必须通过统一校验函数 `_validate_enum(field, value, allowed, aliases)`，非法值直接返回 `{"ok": False, "error": f"{field} 取值非法: {value!r}，允许取值: {', '.join(sorted(allowed))}"}`：

| MCP 工具 | 字段 | 白名单（严格对齐 PRD §4.3 与 Pydantic `Literal`） | 允许同义词归一化 |
| --- | --- | --- | --- |
| `upsert_character` | `story_role` | `protagonist`, `antagonist`, `deuteragonist`, `supporting`, `minor` | `主角→protagonist`, `反派→antagonist`, `配角→supporting`, `次要→minor` |
| `upsert_foreshadow` | `layer` | `short`, `mid`, `long` | `短期→short`, `中期→mid`, `长期→long` |
| `upsert_foreshadow` | `status` | `untriggered`, `planted`, `advancing`, `resolved`, `deferred`, `abandoned` | `未埋→untriggered`, `已埋→planted`, `推进中→advancing`, `已回收→resolved` |
| `save_chapter_draft` | `status` | `draft`, `reviewing`, `revised`, `locked` | 无（严禁静默改写） |
| `upsert_story_spec` | `asset_type` | `story_core`, `worldbuilding`, `outline`, `character`, `foreshadow`, `note`, `specify`, `plan`, `constitution` | 无 |

同时：`mcp/server.py:755` 禁止裸调 `asyncio.run(...)`，统一复用 `services.creation_service.run_coro_blocking(...)`；`sync_chapter_memory` 调用 `save_chapter_summary` 时传入 `source="dsh"` 与 `content_hash=sha256(ch.content)`。

---

## 四、安全、性能与可观测性要求

### 4.1 DSH 安全沙箱与子进程可靠性（`services/dsh_runner.py` & `routers/chat.py`）

1. **防 YAML 注入**：
   - 废除 `_write_turn_patch` 中基于 `re.sub` 和 f-string 拼接修改 YAML 的做法；
   - 改为 `docs = yaml.safe_load(template_text)` 加载 `novel-headless.yml` 为纯 Python `list[dict]`（注：模板 L55 原有 `workspaceRoot: !!js process.cwd()` 需在 `apps/dsh/novel-headless.yml` 或加载前替换为安全静态占位符 `__WORKSPACE_ROOT__`，由 Python 写入 `str(_DSH_DIR.resolve())`，确保全程 100% 兼容 `yaml.safe_load` / `yaml.safe_dump` 且无任何可执行标签！），对 `protocol`/`provider`/`model`/`baseURL`/`url` 做结构化赋值后通过 `yaml.safe_dump(docs, allow_unicode=True, sort_keys=False)` 落盘。
2. **内部 `/mcp` 回调不信任 `Host` 头**：
   - `routers/chat.py` 废除 `http_request.base_url` 拼装；
   - 改用 `_resolve_internal_mcp_url(http_request)`：优先读取 `WRITER_MCP_URL`（默认校验为 loopback，除非显式设置 `WRITER_MCP_ALLOW_NON_LOOPBACK=1`）；否则从 ASGI `http_request.scope.get("server")` 取实际监听端口 `port`（默认 `8000`），强制构造 `f"http://127.0.0.1:{port}/mcp"`。
3. **会话级并发互斥锁**：
   - `DshRunner` 维护 `self._turn_locks: dict[tuple[str, str], asyncio.Lock]`（按 `(project_id, conversation_id)` 分桶）。
   - 请求进入 `POST /api/chat/messages/stream` 前先非阻塞检测 `lock.locked()`（或在 `try_acquire` 失败时直接返回 `HTTP 409 CHAT_TURN_IN_PROGRESS`，**不写入 user 消息、不启动子进程**），执行完毕在 `finally` 中释放锁。
4. **防 `stderr` 管道死锁 & 双重超时 & 跨平台进程树回收**：
   - 子进程启动后立即创建并发任务 `_drain_stderr(proc.stderr, max_bytes=65536)` 持续消费 `stderr` 到有限缓冲（保留首尾摘要），杜绝 64KB 管道写满死锁。
   - **双重超时**：
     - 空闲超时 `WRITER_DSH_IDLE_TIMEOUT_SEC`（默认 `120` 秒）：每次 `asyncio.wait_for(proc.stdout.readline(), timeout=remaining)`；
     - 总时长超时 `WRITER_DSH_TOTAL_TIMEOUT_SEC`（默认 `300` 秒）：基于 `time.monotonic()` 计算剩余总预算。
   - **跨平台防僵尸强杀**：在 `finally` 块中，若 `proc.returncode is None`：
     - Windows 上优先调用 `proc.terminate()`，超时 3s 后执行 `taskkill /F /T /PID <pid>`（或 `proc.kill()`）杀掉整棵 Node 子进程树；
     - POSIX 上通过 `start_new_session=True` 启动并向进程组发 `SIGTERM` → 3s 后 `SIGKILL`；
     - **无论成功或异常，最终必须执行 `await proc.wait()` 与 `await stderr_task`** 完成回收，随后删除 `ephemeral_patch`。
5. **最小化子进程环境变量**：
   - 启动 `child_env` 时采用**白名单 + 显式剔除策略**：仅透传运行 Node/DSH 必需的基础系统变量（`PATH`, `PATHEXT`, `SYSTEMROOT`, `COMSPEC`, `TEMP`, `TMP`, `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `LANG`, `LC_ALL`, `NODE_OPTIONS`, `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`），剔除所有 `*_API_KEY` / `*_TOKEN` / `*_SECRET` / `AWS_*` / `OPENAI_*` / `ANTHROPIC_*` / `GEMINI_*` / `DEEPSEEK_*` / `WRITER_*` 变量，最后**仅注入**当前选中服务商对应的单个 `DEEPSEEK_API_KEY` 或 `WRITER_CUSTOM_API_KEY` 与 `DSH_HOME`、`PYTHONIOENCODING=utf-8`。

### 4.2 `/api/llm/models` 防 SSRF 与密钥零外泄（`services/llm_settings_service.py`）

1. **变更 `baseUrl` 禁复用旧 Key**：
   - 提取归一化源 `_origin(url) -> tuple[str, str, int]`（`(scheme.lower(), host.lower(), effective_port)`）。
   - 若请求显式传入 `base_url` 且 `_origin(eff_base) != _origin(saved_base_url)`，且请求未传入新的 `api_key`（且非本地免密 Ollama）：立即抛出 `ValueError` → 返回 `HTTP 400`（`code: "LLM_API_KEY_REQUIRED_FOR_NEW_BASE"`），绝不回退读取已存 Key 或环境变量 Key。
2. **SSRF 与重定向防护**：
   - `base_url` 严格校验 `scheme in ("http", "https")` 且含有效 `hostname`。
   - 解析目标 host（含 IP 字面量与 `socket.getaddrinfo` DNS 解析结果），拦截：
     - 云元数据/链路本地地址（`169.254.0.0/16`, `fe80::/10`）、未指定地址（`0.0.0.0/8`, `::`）、多播/保留地址；
     - Loopback（`127.0.0.0/8`, `::1`, `localhost`）仅在 `preset in ("ollama", "custom")` 时放行。
   - `_http_get_json` 强制设置 **`follow_redirects=False`**（`httpx.Client(follow_redirects=False)`；`urllib` 兜底使用自定义 `NoRedirectHandler`）；收到 `3xx` 响应直接返回 `400` 拒绝跟随。
3. **全量密钥脱敏与落盘权限**：
   - `_sanitize_error(msg, secret)` 覆盖任意传入 `secret` 原文、以及正则 `sk-[A-Za-z0-9_-]{6,}`、`AIza[A-Za-z0-9_-]{10,}`、`Bearer\s+\S+`、`x-api-key[:=]\s*\S+`、`[?&]key=[^&\s]+`。
   - `_write_raw` 写入 `llm_settings.json` 临时文件时，在 POSIX 上执行 `os.chmod(tmp, 0o600)` 后原子 `replace`；全链路日志严禁打印 `api_key`。

### 4.3 上传流式限额与 `import-file-path` 下线（`routers/materials.py` & `routers/styles.py`）

- **`POST /api/materials/import-file-path`**：
  - 默认直接返回 **`HTTP 403`**（`code: "IMPORT_PATH_DISABLED"`）；
  - 仅当运维显式设置环境变量 `WRITER_IMPORT_ALLOWED_DIR` 时启用，且强制校验 `Path(request.file_path).resolve().is_relative_to(Path(allowed_dir).resolve())`、文件存在、后缀为 `.json`、大小 `<= 10MB`。
- **流式分块限额（公共辅助函数）**：
  - `MAX_UPLOAD_BYTES = 10 * 1024 * 1024`（10MB），按 `64KB` 分块 `await file.read(65536)` 写入 `runtime_dir() / "uploads" / f"{uuid.uuid4().hex}{ext}"`；
  - 累计字节 `> MAX_UPLOAD_BYTES` 立即关闭并删除临时文件，返回 **`HTTP 413`**（`code: "UPLOAD_TOO_LARGE"`）；
  - 解析导入全程包裹 `try ... finally: tmp_path.unlink(missing_ok=True)`，杜绝并发同名覆写与磁盘残留。

### 4.4 跨项目 IDOR 鉴权边界（`workspace_service.py` & `routers/workspace.py`）

- `WorkspaceService._hier_upsert`：
  1. 先执行 `self.ensure_project(project_id)`；
  2. 查重时查 `SELECT project_id FROM {table} WHERE {id_col} = ?`：若记录存在但 `row["project_id"] != project_id` → 立即抛 `KeyError("Resource not found in project")`（映射 `404`），严禁跨项目覆写或改写 `project_id`！
  3. `UPDATE` 语句强制带 `WHERE {id_col} = ? AND project_id = ?`。
- 单条读取/写入/删除方法全部增加 `project_id` 约束与校验：
  - `get_chapter_outline(project_id, chapter_id)`（兼容旧签名可提供可选 `project_id` 并在路由层必传）
  - `list_character_states_for_chapter(project_id, chapter_id)`（校验章节归属 `project_id`）
  - `upsert_character_state(project_id, state_id, payload)`（校验 `chapter_id`/`character_id` 均属于 `project_id`，且已有 `state_id` 归属 `project_id`）
  - `get_chapter_summary(chapter_id, project_id=...)`（路由层强制传 `project_id` 过滤）
  - `routers/workspace.py` 所有层级 REST 端点统一捕获 `KeyError -> 404`、`ValueError -> 400`、`sqlite3.IntegrityError -> 400`。

### 4.5 可观测性与日志要求

- 彻底清零关键业务链路中的 `except Exception: pass`（`routers/workspace.py`、`services/style_service.py`、`services/summary_service.py`、`knowledge/store.py`、`services/dsh_runner.py`），统一使用模块级 `logger.warning(..., exc_info=True)` / `logger.error(...)` 并附结构化上下文字段（`project_id`, `chapter_id`, `conversation_id`, `code`），日志内容必须经密钥脱敏。

---

## 五、Orca Worktree 拆分与文件边界矩阵（Stage 3 并行开发铁律）

### 5.1 并行拓扑与合入顺序

为了在保证 **绝对零文件合并冲突** 的同时最大化并行效率，Stage 3 拆分为 **4 个严格文件互斥的子 Worktree**，分 **两波（Wave 1 并行 → Wave 2 Rebase 并行）** 推进：

```mermaid
flowchart LR
    M["main @ 70a977f"] --> W1A["WT-1: feat/v11-be-llm-sec\n(LLM动态工厂+DSH安全+上传+SQLite基座)"]
    M --> W1B["WT-3: feat/v11-fe-editor-safe\n(编辑器防丢/真锁+角色卡+关系图谱+Store)"]
    W1A -->|"合入1"| M1["整合点 A"]
    W1B -->|"合入2"| M1
    M1 --> W2A["WT-2: feat/v11-be-core-export\n(IDOR+异步记忆+消息分页+MCP枚举+导出+总装)"]
    M1 --> W2B["WT-4: feat/v11-fe-chat-export\n(聊天分页/中断+清Key确认+导出UI+CLAUDE.md)"]
    W2A -->|"合入3"| FIN["v1.1 集成验收 (pytest + typecheck + QA)"]
    W2B -->|"合入4"| FIN
```

> **并行保障说明**：WT-1 与 WT-3、WT-2 与 WT-4 之间 **零文件交集**；且 WT-1/WT-2、WT-3/WT-4 之间同样 **零文件交集**。Wave 2 在 Wave 1 合并后创建分支（或 rebase 到 Wave 1 最新提交），即可在各自 Worktree 内独立通过完整 `pytest` / `npm run typecheck`，实现零冲突快速合入。

### 5.2 文件边界白名单矩阵

| 子任务 ID | 子 Worktree 分支名 | 允许修改/新建的文件白名单（Allowed Paths） | 禁止触碰范围（Forbidden Paths） | 依赖关系 |
| --- | --- | --- | --- | --- |
| **WT-1** | `feat/v11-be-llm-sec` | `apps/api/writer_agent_api/llm/base.py`<br>`apps/api/writer_agent_api/llm/dynamic_client.py` *(新建)*<br>`apps/api/writer_agent_api/llm/langchain_client.py`<br>`apps/api/writer_agent_api/llm/__init__.py`<br>`apps/api/writer_agent_api/services/sqlite_utils.py` *(新建)*<br>`apps/api/writer_agent_api/services/llm_settings_service.py`<br>`apps/api/writer_agent_api/services/dsh_runner.py`<br>`apps/api/writer_agent_api/services/style_service.py`<br>`apps/api/writer_agent_api/services/material_library_service.py`<br>`apps/api/writer_agent_api/services/diagnosis_service.py`<br>`apps/api/writer_agent_api/services/revision_service.py`<br>`apps/api/writer_agent_api/services/verify_service.py`<br>`apps/api/writer_agent_api/services/creation_service.py`<br>`apps/api/writer_agent_api/routers/llm_settings.py`<br>`apps/api/writer_agent_api/routers/materials.py`<br>`apps/api/writer_agent_api/routers/styles.py`<br>`apps/dsh/novel-headless.yml`<br>`apps/api/tests/test_v11_llm_dsh_security.py` *(新建)* | 严禁修改：`workspace_service.py`、`schemas.py`、`deps.py`、`main.py`、`routers/workspace.py`、`routers/chat.py`、`mcp/server.py`、`knowledge/store.py`、`summary_service.py`、全部 `apps/web/**`、`docs/**` | 无（基于 `main` 立即启动，Wave 1 第一个合入） |
| **WT-3** | `feat/v11-fe-editor-safe` | `apps/web/tailwind.config.ts`<br>`apps/web/src/app/globals.css`<br>`apps/web/src/types/workspace.ts`<br>`apps/web/src/lib/api/writer-agent-api.ts`<br>`apps/web/src/stores/workspace-store.ts`<br>`apps/web/src/components/ui/confirm-dialog.tsx`<br>`apps/web/src/components/ui/toast.tsx`<br>`apps/web/src/components/editor/ChapterEditorClient.tsx`<br>`apps/web/src/components/workbench/WorkbenchMain.tsx`<br>`apps/web/src/components/asset-hierarchy/CharacterEditDrawer.tsx`<br>`apps/web/src/components/relations/RelationsGraphPanel.tsx` | 严禁修改：全部 `apps/api/**`、`apps/dsh/**`、`ContextChatPanel.tsx`、`ModelApiSettingsPanel.tsx`、`MaterialImportClient.tsx`、`BookshelfHome.tsx`、`AppShell.tsx`、`CLAUDE.md` | 无（与 WT-1 并行启动；前端 API 类型、Toast Action 与 `DESIGN.md` 语义 Token 与本 RFC 及 `docs/design/writer-agent-v1.1-ui-spec.md` 严格对齐，Wave 1 合入） |
| **WT-2** | `feat/v11-be-core-export` | `apps/api/writer_agent_api/schemas.py`<br>`apps/api/writer_agent_api/deps.py`<br>`apps/api/writer_agent_api/main.py`<br>`apps/api/writer_agent_api/services/workspace_service.py`<br>`apps/api/writer_agent_api/services/memory_sync_service.py` *(新建)*<br>`apps/api/writer_agent_api/services/summary_service.py`<br>`apps/api/writer_agent_api/services/export_service.py` *(新建)*<br>`apps/api/writer_agent_api/knowledge/store.py`<br>`apps/api/writer_agent_api/routers/workspace.py`<br>`apps/api/writer_agent_api/routers/chat.py`<br>`apps/api/writer_agent_api/routers/export.py` *(新建)*<br>`apps/api/writer_agent_api/mcp/server.py`<br>`apps/api/tests/test_v11_core_export.py` *(新建)* | 严禁修改：WT-1 白名单内任何文件（仅通过导入调用其公开接口）、全部 `apps/web/**`、`docs/**` | 依赖 **WT-1** 合入（复用 `DynamicLLMClient`、`LlmNotConfiguredError`、`DshTurnConflictError`、`sqlite_utils`、`delete_project_links`、`cleanup_project_home`） |
| **WT-4** | `feat/v11-fe-chat-export` | `apps/web/src/components/export/ExportModal.tsx` *(新建)*<br>`apps/web/src/components/chat/ContextChatPanel.tsx`<br>`apps/web/src/components/settings/ModelApiSettingsPanel.tsx`<br>`apps/web/src/components/materials/MaterialImportClient.tsx`<br>`apps/web/src/components/home/BookshelfHome.tsx`<br>`apps/web/src/components/app-shell/AppShell.tsx`<br>`CLAUDE.md` | 严禁修改：全部 `apps/api/**`、`apps/dsh/**`、WT-3 白名单内任何文件（直接消费 WT-3 在 `writer-agent-api.ts` / `workspace-store.ts` / `confirm-dialog.tsx` / `toast.tsx` 中提供的契约） | 依赖 **WT-3** 合入（复用 `workspace-store.ts` 的 `editorDirty`/离开拦截、`writer-agent-api.ts` 的分页与导出客户端函数、`toast.tsx` Action 与 `confirm-dialog.tsx` 焦点修复） |

### 5.3 WT-3 需为 WT-4 预暴露的最小前端契约（防止跨 Worktree 返工）

WT-3 在 `apps/web/src/lib/api/writer-agent-api.ts` 与 `apps/web/src/stores/workspace-store.ts` 中必须按以下精确签名暴露接口，供 WT-4 直接调用：

1. `writer-agent-api.ts`：
   - `ApiError` 类（继承 `Error`，带 `status: number` 与 `code?: string` 字段，解析后端 `{ detail, code }`，用于识别 `LLM_NOT_CONFIGURED` / `CHAPTER_LOCKED` / `CHAT_TURN_IN_PROGRESS` / `UPLOAD_TOO_LARGE`）。
   - `fetchChatMessages(projectId: string, opts?: { conversationId?: string; before?: string; limit?: number }): Promise<{ conversationId: string; messages: ChatMessage[]; hasMore: boolean; beforeCursor: string | null }>`
   - `downloadProjectExport(projectId: string, opts: { format: 'txt' | 'md'; includeVolumes?: boolean; skipEmpty?: boolean }): Promise<{ filename: string; chapterCount: number; totalChars: number }>`
   - `downloadChapterExport(projectId: string, chapterId: string, format: 'txt' | 'md'): Promise<{ filename: string }>`
   - `getChapterMemorySyncStatus(projectId: string, chapterId: string): Promise<{ status: 'idle' | 'pending' | 'syncing' | 'synced' | 'failed' | 'skipped_unconfigured'; updatedAt?: string; error?: string | null }>`
2. `workspace-store.ts`：
   - `editorDirty: boolean` + `setEditorDirty: (dirty: boolean) => void`
   - `registerLeaveGuard: (fn: (() => Promise<boolean>) | null) => void` + `confirmLeaveIfDirty: () => Promise<boolean>`（供 `AppShell.tsx` 切换顶栏 Tab / 切换项目前调用）
   - `openLlmSettingsModalTrigger: number` + `requestOpenLlmSettings: () => void`（供全站捕到 `LLM_NOT_CONFIGURED` 时一键唤起 `ModelApiSettingsPanel`）

---

## 六、AC 覆盖与架构验收映射校验

- **M1-1（AC-01 ~ AC-03）**：WT-1（`DynamicLLMClient` + `style_service.py` Crash #1）+ WT-2（`knowledge/store.py` Crash #2 + `workspace_service.py` Crash #3 + `deps.py`/`main.py` 400 映射）+ WT-3/WT-4（前端 `LLM_NOT_CONFIGURED` 引导）。
- **M1-2（AC-04 ~ AC-16）**：WT-2（可选 `content` + `locked` 409）+ WT-3（编辑器保真/防串文/自动保存/本地草稿/真锁定/角色卡不失焦/划词防抖/危险弹窗焦点）+ WT-4（切项目 abort SSE/停止保留草稿/清 Key 二次确认/顶栏切 Tab 守卫）。
- **M1-3（AC-17 ~ AC-19）**：WT-2（`MemorySyncService` 异步防抖+防覆写 + `list_messages_page` + `GET /api/chat/messages`）+ WT-4（顶部「加载更早的对话」与滚动位置保持）。
- **M1-4（AC-20 ~ AC-28）**：WT-1（YAML 安全序列化、SSRF/跨源 Key/权限、`import-file-path` 403、10MB 流式上传+UUID、DSH 互斥锁/stderr drain/双重超时/进程树强杀/env 白名单、三库 WAL+线程隔离）+ WT-2（loopback `/mcp`、IDOR 修复、`delete_project` 全链路清理、MCP 枚举校验）+ WT-3（关系图谱空态恢复与 rAF 休眠）+ WT-4（前端移除本机路径 Tab）。
- **M1-5 & 门禁（AC-29 ~ AC-32）**：WT-2（`ExportService` + `routers/export.py` + CORS `expose_headers`）+ WT-3（导出 API 封装 & 单章导出入口）+ WT-4（书架/顶栏整书导出弹窗 & `CLAUDE.md` 基准更新）。
