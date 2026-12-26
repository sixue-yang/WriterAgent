# WriterAgent v1.1 正式测试用例矩阵与 Stage 5 浏览器取证清单

| 文档属性 | 内容 |
| --- | --- |
| **文档版本** | `v1.0.1`（Stage 3 测试左移正式稿 · 对齐 PRD `v1.1.0` 拍板口径） |
| **创建日期** | 2026-12-25 |
| **责任角色** | QA 测试工程师（Stage 3 测试左移专项） |
| **目标项目** | `C:\Project\WriterAgent`（产品定位：作者个人的 AI 小说生成助手 · 一期 v1.1 止血与信任底线） |
| **上游基准文档（5 份定稿）** | 1. PRD：`docs/prd/writer-agent-v1.1-prd.md`（`v1.1.0`，`AC-01 ~ AC-32`）<br>2. 设计系统：`docs/design/DESIGN.md`（`v1.1.0`）<br>3. UI 规格书：`docs/design/writer-agent-v1.1-ui-spec.md`（`v1.1.0`，`UI-01 ~ UI-07`，`V-01 ~ V-09`）<br>4. 运营与文案规范：`docs/ops/writer-agent-v1.1-ops.md`（`v1.0.0`，14 类错误码，`C-01 ~ C-25`，Stage 6 6 大准入项）<br>5. 架构 RFC：`docs/arch/writer-agent-v1.1-rfc.md`（`v1.0.0`，全量 API / 安全 / 并发 / 导出契约） |
| **适用阶段** | Stage 3 研发自测对齐 → Stage 4 集成门禁 → Stage 5 QA 自动化 + Orca 内置浏览器实测取证 → Stage 6 UI / PM / OPS 联合终验 |

---

## 一、测试策略、基线映射与缺陷准出红线

### 1.1 测试分层策略

| 测试层级 | 执行手段与环境 | 覆盖目标 | 门禁要求 |
| --- | --- | --- | --- |
| **L1：后端自动化测试** | `WRITER_AGENT_LLM_MODE=stub uv run pytest apps/api/tests -q` + 严格签名 Mock LLM（禁止 `MagicMock` 宽松吞错，校验 `BaseLLMClient.chat/achat/stream` 真实参数签名与 `LLMResponse.text` 返回） | API 契约、动态 LLM 工厂热生效、3 处必崩修复、安全破坏性（YAML 注入 / SSRF / 跨源 Key / 403 路径 / 10MB 流式限额 / IDOR）、异步记忆队列仲裁、聊天分页、DSH 并发锁/stderr/超时强杀、SQLite 三库 WAL 并发、MCP 枚举校验、单章与整书导出 | 100% 通过，0 Skipped（关键安全与 P0 项不得跳过） |
| **L2：前端类型与组件/状态单测** | `cd apps/web && npm run typecheck` + 单元测试/组件测试（`workspace-store`、`textToHtml`/`htmlToText`、`ChapterEditorClient` 状态机、`CharacterEditDrawer`、`ConfirmProvider`、`writer-agent-api` 错误映射） | `activeChapter` 切章同步、空章清零、尖括号与单换行保真、防 XSS、防抖自动保存与 localStorage 草稿恢复、`ApiError` 去技术黑话映射、危险弹窗默认聚焦取消、角色卡不失焦与逗号输入 | `typecheck` 0 Error；核心单测 100% 通过 |
| **L3：Stage 5 Orca 浏览器 E2E 与像素取证** | Orca 内置浏览器实测，双视口 **桌面 `1440×900`** + **窄屏 `1024×768`**，前后端联调（`127.0.0.1:8000` + `127.0.0.1:3000`） | 端到端作者核心旅程、`UI-01 ~ UI-07` 四态（Loading / Empty / Error / Disabled）、`V-01 ~ V-09` 像素级视觉与对比度、快速连点防抖、断网与报错恢复、全站 `C-01 ~ C-25` 文案与零黑话、18 张必拍截图存证 | `V-01 ~ V-09` 100% PASS；Stage 6 6 大准入项 100% PASS；Console 零未捕获异常 |

### 1.2 PMO 跨文档强制对齐断言点

以下 3 项由 PMO 在 Stage 2/3 交接时强制锁死，作为全矩阵最高优先级断言基准：

1. **并发对话冲突错误码**：后端统一断言 ARCH RFC §3.1 的 `HTTP 409` + `code: "CHAT_TURN_IN_PROGRESS"`（不再接受无 `code` 或仅返回 `CHAT_TURN_CONFLICT`），前端展示 OPS §4.2 对应人话文案：`AI 搭档正在处理上一轮请求，请等待完成或点击“停止”后再发送`。
2. **上传 10MB 限额接口路径**：统一断言真实路由 **`POST /api/materials/import-upload`** 与 **`POST /api/styles/extract-upload`**（对齐 ARCH RFC §1.2 ADR #1，纠正 PRD §3.4.3 的 `/api/materials/upload` 笔误）；累计超 `10,485,760` 字节立即中断并返回 `HTTP 413`（`code: "UPLOAD_TOO_LARGE"`）。
3. **P0-1 切章防串章覆写**：重点复现并回归 `workspace-store.ts` 中 `setChapter` / `navigateCanvas` 未同步更新 `workspace.activeChapter`（且 `ChapterEditorClient.tsx` 优先读取 `workspace?.activeChapter`）导致切到第 2 章后保存却覆写第 1 章的致命丢稿缺陷。

### 1.3 前期 QA 基线排查项（11 P0 / 9 P1 / Top 8 破坏性回归红线）追溯表

| 基线编号 | 缺陷/风险摘要 | 关联 AC / RFC | 覆盖测试用例 ID |
| --- | --- | --- | --- |
| **P0-1** | 切章不更新 `workspace.activeChapter`，保存串章覆写旧章 | M1-2 / PMO 强制点 | `TC-STAB-01`、`TC-E2E-03` |
| **P0-2** | 有字章切空章编辑器未清空，残留上一章正文 | AC-05 / UI-01 | `TC-AC05-01 ~ 03`、`TC-STAB-02` |
| **P0-3** | 内联改章节标题仅传 `title` 触发 422（`content` 必填） | AC-04 / RFC §3.2.1 | `TC-AC04-01 ~ 03`、`TC-STAB-03` |
| **P0-4** | 网文尖括号 `<系统提示>` 被吞、单换行合段及 DOM XSS 漏洞 | AC-06 / UI-01 | `TC-AC06-01 ~ 03`、`TC-SEC-21 ~ 23` |
| **P0-5** | Web UI 保存 API Key 与 `deps.llm_client()` 脑裂，静默降级 `[stub-llm]` | AC-01, AC-02 / RFC §2.4 | `TC-AC01-01 ~ 03`、`TC-AC02-01 ~ 03`、`TC-STAB-06` |
| **P0-6** | `locked` 定稿锁形同虚设，REST/MCP/前端均可直接覆写或删除 | AC-10, AC-11 / UI-02 | `TC-AC10-01 ~ 04`、`TC-AC11-01 ~ 03`、`TC-STAB-05` |
| **P0-7** | 危险删除弹窗默认聚焦红色确认键，按 Enter 误删书/章/Key | AC-16 / UI-04 | `TC-AC16-01 ~ 03`、`TC-STAB-07` |
| **P0-8** | 对话历史 `ASC LIMIT 80` 导致超 40 轮刷新吞掉最新消息 | AC-19 / RFC §3.2.3 | `TC-AC19-01 ~ 03`、`TC-STAB-08` |
| **P0-9** | 安全高危合集：DSH YAML 注入、`/mcp` Host 伪造、`/api/llm/models` SSRF & 跨源泄 Key、`import-file-path` 任意读、上传无上限 OOM、跨项目 IDOR | AC-20 ~ AC-25 / RFC §4 | `TC-SEC-01 ~ 20` |
| **P0-10** | 3 处必崩链路被 `except Exception: pass` 静默吞错（`style_service` / `knowledge.store` / `get_story_asset`） | AC-03 / RFC §2.4-2.5 | `TC-AC03-01 ~ 03`、`TC-STAB-06` |
| **P0-11** | 编辑器无 `isDirty`、无自动保存、无 localStorage 断网草稿恢复、无切章/切 Tab/离页拦截 | AC-07, AC-08, AC-09 | `TC-AC07-01 ~ 03`、`TC-AC08-01 ~ 03`、`TC-AC09-01 ~ 03`、`TC-STAB-04` |
| **P1-1** | DSH 子进程无互斥锁、`stderr` > 64KB 管道死锁、无超时与进程树回收 | AC-24 / RFC §4.1 | `TC-AC24-01 ~ 04`、`TC-STAB-09` |
| **P1-2** | `materials.db` / `styles.db` 跨线程共享单连接引发 `ProgrammingError` / `database is locked` | AC-27 / RFC §2.2 | `TC-AC27-01 ~ 02`、`TC-STAB-10` |
| **P1-3** | 角色状态返回字段风格不一致 / 局部更新擦除未传字段 / 写前上下文装配与最新状态脱节 | RFC §2.5, §4.4 | `TC-STAB-11` |
| **P1-4** | 纯文本粘贴导入素材（`import-text`）后素材检索召回为 0 | M1-4 / 语料链路 | `TC-STAB-12` |
| **P1-5** | 编辑器划词期间 `PATCH /api/workspace/context` 请求风暴 + 顶栏状态下拉框未即时持久化 | AC-11, AC-13 | `TC-AC11-02`、`TC-AC13-01 ~ 03`、`TC-STAB-18` |
| **P1-6** | 保存章节同步阻塞 `extract_and_update` 且异常/Stub 覆写清空 DSH 已有摘要与伏笔 | AC-17, AC-18 / RFC §2.5 | `TC-AC17-01 ~ 03`、`TC-AC18-01 ~ 03`、`TC-STAB-13` |
| **P1-7** | 角色卡折叠深层字段首字失焦、逗号分隔 `aliases` 吞逗号、表单多行换行异常 | AC-12 / UI-07 | `TC-AC12-01 ~ 03`、`TC-STAB-14` |
| **P1-8** | 停止生成瞬间丢弃已输出草稿、切项目 SSE 串写、关系图谱从 0 角色永久空白与 rAF 空转 | AC-14, AC-15, AC-28 | `TC-AC14-01 ~ 03`、`TC-AC15-01 ~ 03`、`TC-AC28-01 ~ 03`、`TC-STAB-15 ~ 16` |
| **P1-9** | 删书未彻底清理三库关联记录与 `.runtime/api/dsh/<project_id>/` 目录 | AC-26 / RFC §2.3 | `TC-AC26-01 ~ 03`、`TC-STAB-17` |

**Top 8 破坏性/回归红线快速索引**：
1. 切章保存串章覆写旧章（`TC-STAB-01`）与空章残留（`TC-AC05-01`）
2. 定稿锁 `locked` 被 REST / MCP / 前端任意入口击穿覆写或删除（`TC-AC10-01 ~ 04`、`TC-STAB-05`）
3. DOM XSS 执行或网文 `<系统提示>` 尖括号/单换行丢失（`TC-AC06-01 ~ 03`、`TC-SEC-21 ~ 23`）
4. DSH YAML 注入 / `Host` 伪造劫持 `/mcp` / `/api/llm/models` SSRF 与跨源泄露已存 API Key（`TC-SEC-01 ~ 07`）
5. `import-file-path` 任意文件读取与上传 >10MB 导致 OOM / 并发同名覆写（`TC-SEC-08 ~ 14`）
6. 跨项目 IDOR 读写删改污染他项目资产（`TC-SEC-15 ~ 20`）
7. 保存阻塞或异常/Stub 清空覆写 DSH 已有高质量摘要与伏笔（`TC-AC17-01 ~ 03`、`TC-AC18-01 ~ 03`）
8. 危险弹窗按 Enter 误删小说/章节/API Key（`TC-AC16-01 ~ 03`、`TC-STAB-07`）

### 1.4 缺陷准出红线（Exit Criteria）

- **P0 缺陷数 = 0**，**P1 缺陷数 = 0**（容忍度严格为 0，任一未闭环直接打回，禁止带病上线）。
- **`AC-01 ~ AC-32` 覆盖率 = 100%，通过率 = 100%**。
- **`V-01 ~ V-09` 双视口（1440×900 & 1024×768）视觉像素验收通过率 = 100%**。
- **14 类错误码映射 & `C-01 ~ C-25` 核定文案一致性 = 100%**，全站零 `/api/... failed:`、`[stub-llm]`、未脱敏 Key 或英文 traceback 露出。
- **Stage 6 运营 6 大准入项 = 100% 勾选通过**，所有截图与日志证据归档完备。

---

## 二、AC-01 ~ AC-32 全量追溯与测试用例矩阵

> 说明：每条 AC 均设计至少 3 条用例（正向、反向/异常、边界），用例编号严格对应 `TC-AC{NN}-{seq}`。涉及后端接口与文案断言时，均遵循 PMO 对齐裁定与 5 份定稿基准书精确契约。

### 模块一：统一模型配置真相源与必崩链路清零（M1-1：AC-01 ~ AC-03）

| 用例 ID | 类型 | 关联编号 | 验证层级 | 前置条件 | 精确操作步骤 | 精确预期结果 |
| --- | --- | --- | --- | --- | --- | --- |
| **TC-AC01-01** | 正向 | AC-01, P0-5, UI-03, RFC §2.4 | L1 + L3 | 清空 `.env` 与系统环境变量中的全部 LLM API Key；不设置 `WRITER_AGENT_LLM_MODE=stub`；启动 Mock OpenAI/DeepSeek HTTP 服务记录所有入站请求的 `Authorization` 与 `model` | 1. 通过 `PUT /api/llm/settings`（或在 Web UI「模型与 API」弹窗）保存 `preset=custom, protocol=openai-completions, baseUrl=<mock_url>, apiKey=sk-live-test-001, model=deepseek-chat`；<br>2. **不重启后端服务**，依次调用：对话流 `POST /api/chat/messages/stream`、章节摘要 `POST /api/projects/{pid}/chapters/{cid}/summarize`、一致性检查 `POST /api/projects/{pid}/chapters/{cid}/verify`、问设定库 `POST /api/projects/{pid}/knowledge-query`、段落诊断 `POST /api/workflows/diagnose`、素材融合 `POST /api/workflows/fusion-revision`、风格包提取 `POST /api/styles/extract`（`useLlm=true`） | 1. 7 项调用全部命中 Mock 服务，请求头携带 `sk-live-test-001` 且 `model=deepseek-chat`；<br>2. 返回内容均为真实 Mock 响应，**零处出现 `[stub-llm]`**；<br>3. `llm_settings.json` 原子落盘且内存 `_version` 递增 |
| **TC-AC01-02** | 边界 | AC-01, P0-5, RFC §2.4 | L1 | 已通过 `PUT /api/llm/settings` 配置 Key-A 与 Model-A 且已执行过 1 次摘要请求（命中缓存） | 1. 不重启服务，再次调用 `PUT /api/llm/settings` 热切换为 Key-B、Model-B（或外部直接修改 `llm_settings.json` 改变 `mtime`）；<br>2. 立即再次触发 `POST /api/projects/{pid}/chapters/{cid}/summarize` 与 `POST /api/diagnose` | `DynamicLLMClient` 检测到 `config_fingerprint()` 变化立即重建底层客户端，新请求携带 Key-B 与 Model-B，无 `@lru_cache` 陈旧缓存粘连 |
| **TC-AC01-03** | 反向异常 | AC-01, OPS §4.2, RFC §2.4 | L1 | 配置 `protocol` 为不受支持值（如 `"unsupported-proto"`）或服务端模拟某协议暂不支持非对话工具 | 1. 调用 `PUT /api/llm/settings` 传入非法 `protocol="invalid-proto"`；<br>2. 构造协议路由无法处理的非对话调用触发 `LlmProtocolUnsupportedError` | 1. 非法协议返回 `HTTP 400`，`code: "LLM_PROTOCOL_UNSUPPORTED"`；<br>2. 非对话调用绝不静默降级为 `StubLLMClient`；前端渲染带【去切换协议】按钮的错误卡片，无 `[stub-llm]` |
| **TC-AC02-01** | 正向 | AC-02, P0-5, UI-03, V-01, OPS §4.2 | L1 + L3 | 清空 `llm_settings.json` 中 Key 与全部环境变量 Key；`WRITER_AGENT_LLM_MODE` 未设为 `stub`；非本地免密 Ollama | 依次触发：`POST .../summarize`、`POST .../verify`、`POST .../knowledge-query`、`POST /api/workflows/diagnose`、`POST /api/workflows/fusion-revision`、`POST /api/diagnose`、`POST /api/revise`、`POST .../chapters/generate`、`POST .../generate-outline` | 全部返回 `HTTP 400`，响应 JSON 包含 `code: "LLM_NOT_CONFIGURED"` 与可读中文 `detail`（前后端均去除硬编码「右上角」方位词）；前端按 OPS §4.2 弹出停留 `6500ms` 的 Error Toast（含【去配置 API】按钮）且抽屉渲染标准 Error 卡片，点击按钮直接打开 `ModelApiSettingsModal`，页面零 `[stub-llm]` |
| **TC-AC02-02** | 边界 | AC-02, RFC §2.4, OPS §5.1 | L1 | 显式设置环境变量 `WRITER_AGENT_LLM_MODE=stub`（自动化离线测试模式） | 依次调用 `POST .../summarize`、`POST .../verify`、`POST /api/workflows/diagnose` | 测试模式下 `DynamicLLMClient` 委托 `StubLLMClient` 正常返回 `HTTP 200`，离线 `pytest` 零外网依赖 |
| **TC-AC02-03** | 反向异常 | AC-02, C-19, RFC §2.4 | L1 + L3 | 未配 API Key（非 stub 模式）或已配 Key 但远程模型返回 `401 Unauthorized` / 连接超时 | 1. 调用 `POST /api/styles/extract`（`useLlm=true`）；<br>2. 在已配失效 Key 时调用 `POST .../summarize` | 1. 风格提取记录 `WARNING` 日志并降级确定性规则宪法（`sourceMode="deterministic"`），前端弹 `C-19` 温和提示不静默吞错；<br>2. 摘要调用返回脱敏后的中文可读错误（不含任何 Key 明文），后端记录结构化错误日志，无 `except Exception: pass` 静默返回空结果 |
| **TC-AC03-01** | 正向 | AC-03, P0-10, RFC §2.4 | L1 | 注入**严格签名 Mock LLM**（`chat(messages, *, temperature=..., max_tokens=...)` 不接受 `response_format` 关键字参数，且返回对象仅含 `.text` 属性无 `.content` 属性） | 调用 `style_service.extract_profile(name="冷硬派", sample_text=<≥300字样章>, use_llm=True)` | 成功调用 `chat()`（未传 `response_format`），正确读取 `LLMResponse.text` 解析 JSON 声音宪法，`sourceMode="llm_refined"`，零 `TypeError` / `AttributeError` |
| **TC-AC03-02** | 正向 | AC-03, P0-10, RFC §2.5 | L1 | 项目内已存在角色「林栖」（`id=char-linqi`）与章节 `ch-1`；Mock LLM 返回含角色状态变更（`resource`、`relationshipChange`、`publicImage`、`secret`、`currentGoal`、`currentIdentity`）的结构化 JSON | 调用 `await knowledge_store.extract_and_update(project_id, "ch-1", chapter_text)` | 正确按 3 参数签名调用 `upsert_character_state(project_id, state_id, payload)`，`character_states` 表成功落库 `(project_id, chapter_id="ch-1", character_id="char-linqi")` 且字段完整映射，无 `TypeError` |
| **TC-AC03-03** | 正向/边界 | AC-03, P0-10, PRD §3.1 | L1 | `story_assets` 表中写入一条含合法 JSON `structured_data`（如 `{"premise":"时间循环","hook":"旧电台"}`）的记录，另写入一条 `structured_data` 为损坏 JSON 字符串的记录 | 分别调用 `workspace_service.get_story_asset(project_id, valid_asset_id)` 与 `get_story_asset(project_id, broken_asset_id)` | 1. 合法记录返回完整反序列化字典 `{"premise":"时间循环","hook":"旧电台"}`（非 `{}`），无 `TypeError: loads() missing 1 required positional argument: 'fallback'`；<br>2. 损坏 JSON 记录平滑回退返回 `{}` 不崩溃 |

### 模块二：编辑器防丢稿、防毁稿与定稿真锁定（M1-2：AC-04 ~ AC-16）

| 用例 ID | 类型 | 关联编号 | 验证层级 | 前置条件 | 精确操作步骤 | 精确预期结果 |
| --- | --- | --- | --- | --- | --- | --- |
| **TC-AC04-01** | 正向 | AC-04, P0-3, UI-01, RFC §3.2.1 | L1 + L3 | 存在非锁定章节 `ch-1`，原标题「第1章 雾港」，正文 800 字 | 1. 前端点击章节标题输入「第1章 雾港来信」按 Enter（或失焦）；<br>2. 后端直接调用 `PATCH /api/projects/{pid}/chapters/ch-1`，Body 仅传 `{"title": "第1章 雾港来信"}`（不含 `content`） | 返回 `HTTP 200`，响应与 DB 中 `title="第1章 雾港来信"`，`content` 与原 800 字一字不差，不触发后台记忆提取 |
| **TC-AC04-02** | 反向异常 | AC-04, C-24, PRD §4.3 | L1 + L3 | 同上 | 1. 前端将标题清空或仅输入空格按 Enter；<br>2. 后端发送 `PATCH .../chapters/ch-1` 传 `{"title": "   "}` | 1. 前端自动恢复原标题并弹出 Warning Toast（`C-24`：`章节标题不能为空，已恢复原标题`）；<br>2. 后端返回 `HTTP 422`（`code: "VALIDATION_ERROR"`） |
| **TC-AC04-03** | 边界 | AC-04, PRD §4.3, RFC §3.2.1 | L1 | 同上 | 1. 发送 `title` 长度恰好 `1` 字与 `120` 字；<br>2. 发送 `title` 长度 `121` 字 | 1. `1` 字与 `120` 字均返回 `HTTP 200` 更新成功；<br>2. `121` 字返回 `HTTP 422`（`code: "VALIDATION_ERROR"`），前端展示人话提示 `章节标题需在 1～120 字之间` |
| **TC-AC05-01** | 正向 | AC-05, P0-2, UI-01, V-02 | L2 + L3 | 同项目存在第 1 章（正文 500 字）与第 2 章（`content=""` 空章） | 在写作页先打开第 1 章确认编辑器显示 500 字，随后点击左侧目录切换到第 2 章 | 编辑器正文中**立刻清空**为空白并显示 placeholder，顶栏字数统计立即归 `0`，`isDirty=false`，保存状态显示 `已保存`，绝不残留第 1 章任何字符 |
| **TC-AC05-02** | 边界 | AC-05, P0-2 | L2 + L3 | 第 1 章 500 字、第 2 章空章、第 3 章仅含空白换行 `"\n\n"` | 快速连续点击：第 1 章 → 第 2 章 → 第 3 章 → 第 1 章 | 每次切换均精确匹配目标章内容，切回第 1 章完整还原 500 字，无串文、无闪烁回退 |
| **TC-AC05-03** | 反向异常 | AC-05, P0-2 | L3 | 当前打开第 1 章（500 字） | 点击「新建章节」直接创建空白新章并自动切入 | 新建空章编辑器立即空白、字数归 `0`、标题为新章名，不把第 1 章正文带入新章 |
| **TC-AC06-01** | 正向 | AC-06, P0-4, UI-01, V-02 | L2 + L3 | 打开非锁定章节 | 在编辑器输入含网文常见尖括号与单换行的多段文本：<br>`<系统提示：经验+100>`<br>`<<技能：斩月>>`<br>`林栖问：“a < b 还是 c > d？”`<br>`沈砚低声答：“都不是。”`；保存后强制刷新浏览器重开该章 | 1. 刷新后 `<系统提示：经验+100>`、`<<技能：斩月>>`、`a < b`、`c > d` 100% 原样显示无吞字；<br>2. 单换行对话保持独立段落结构，未合并成一整段 |
| **TC-AC06-02** | 反向异常 | AC-06, P0-4, TC-SEC-21 | L2 + L3 | 打开非锁定章节，页面挂载 `window.__xss_hit = false` 哨兵 | 输入 `<img src=x onerror="window.__xss_hit=true">` 与 `<script>window.__xss_hit=true</script>`，保存并刷新页面重新加载 | 1. `window.__xss_hit === false`，无任何 JS 弹窗或脚本执行；<br>2. 原始标签文本按纯文本实体转义安全展示 |
| **TC-AC06-03** | 边界 | AC-06, P0-4 | L2 | 构造往返文本测试函数 `htmlToText(textToHtml(src))` | 测试包含 `&amp;`、`"`、`'`、连续空行（`\n\n`）、单换行（`\n`）、嵌套尖括号 `<<<测试>>>` 的文本连续往返保存 3 次 | 3 次往返后文本内容幂等一致，不出现双重转义（如 `&amp;lt;`）也不丢失段落换行 |
| **TC-AC07-01** | 正向 | AC-07, P0-11, UI-01, V-03, C-01~C-03 | L3 | 打开非锁定章节，后端正常在线 | 1. 在正文末尾输入 20 个中文字符；<br>2. 停止输入静待 2 秒（±300ms） | 1. 输入瞬间状态胶囊变为琥珀点 `未保存`（`C-02`），「保存」按钮高亮可用；<br>2. 500ms 后 `localStorage` 写入 `writeragent:draft:<pid>:<cid>`；<br>3. 2000ms 后自动发出 1 次 `PATCH`，状态依次经历 `保存中…`（`C-03`，按钮禁用）→ `已保存`（`C-01`，绿点），`localStorage` 对应草稿 Key 被清除，刷新后新 20 字已落库 |
| **TC-AC07-02** | 正向 | AC-07, P0-11, UI-01 | L3 | 编辑器处于 `dirty` 状态，尚未到达 2000ms 自动保存窗口 | 按下键盘 `Ctrl+S`（macOS `Cmd+S`） | 浏览器原生“另存为网页”弹窗被 `preventDefault` 阻止，立即发出 `PATCH` 保存，状态转为 `保存中… → 已保存` 且取消待触发的 2000ms 定时器（不重复发两次请求） |
| **TC-AC07-03** | 边界 | AC-07, P0-11 | L2 + L3 | 在 3 秒内连续每 400ms 输入 1 个字符，随后停手 2.3 秒 | 观察 Network 面板 `PATCH` 请求次数 | 连续输入期间防抖不断重置，停手满 2 秒后仅发出 **1 次** `PATCH` 请求，无高频保存风暴 |
| **TC-AC08-01** | 正向 | AC-08, P0-11, UI-01, V-03, C-04, C-09, C-10 | L3 | 打开第 1 章，通过 DevTools / 路由拦截模拟后端 `PATCH` 断网（Network Error） | 1. 输入新段落「断网前抢救段落」，等待 2.5s 观察保存失败；<br>2. 刷新页面并恢复后端网络，重新打开第 1 章；<br>3. 点击黄色草稿横幅【恢复草稿】 | 1. 断网保存失败后状态变为 `保存失败 · 已暂存本地`（`C-04`），按钮变为 `重试保存`，`localStorage` 留存最新内容；<br>2. 重开后顶部展示警告色恢复条（`C-09`：`检测到未同步的本地草稿（保存于 HH:mm）`）；<br>3. 点击【恢复草稿】正文还原为「断网前抢救段落」，`isDirty=true`，弹 Toast（`C-10`）并随后自动同步保存成功 |
| **TC-AC08-02** | 反向异常 | AC-08, UI-01, C-09 | L3 | 同上触发草稿恢复横幅显示 | 点击横幅次按钮【丢弃草稿】（以 OPS `C-09` 为唯一基准） | 横幅收起，`localStorage` 中对应 Key 立即删除，编辑器保持服务端版本内容，刷新后横幅不再出现 |
| **TC-AC08-03** | 边界 | AC-08, UI-01 | L2 + L3 | `localStorage` 中存在同章旧草稿，但其 `content` 与服务端完全一致，或 `updatedAt` 早于服务端 `updatedAt` | 重新打开该章节 | 不展示冗余草稿恢复条，并清理已过时的本地草稿 Key |
| **TC-AC09-01** | 正向 | AC-09, P0-11, UI-01, C-11 | L3 | 编辑器处于 `dirty` 状态，模拟 `PATCH` 断网失败 | 1. 尝试点击左侧目录切换至第 2 章；<br>2. 尝试点击顶栏 Tab（总览 / 设定）或写作子 Tab（章纲 / 总纲） | 均先尝试静默 flush 保存；失败后阻断跳转，弹出 `ConfirmDialog`（`C-11`：标题 `当前章节有未保存修改`，默认聚焦【继续编辑】）；选【继续编辑】留在原章内容不丢；选【放弃并离开】才执行切换 |
| **TC-AC09-02** | 正向 | AC-09, P0-11, UI-01 | L3 | 编辑器处于 `dirty` 状态且后端正常在线 | 修改正文后 500ms 内（尚未触发 2s 自动保存）直接点击切换至第 2 章或切换顶栏 Tab | 系统自动静默 flush 保存当前章；保存 `200` 成功后无感放行切换，无弹窗打扰且刚刚修改的字已落库 |
| **TC-AC09-03** | 边界 | AC-09, P0-11 | L3 | 1. `isDirty === true`；2. `isDirty === false` | 分别触发页面刷新 / 关闭标签页（监听 `beforeunload` 事件返回值与 `defaultPrevented`） | 1. `isDirty === true` 时 `beforeunload` 被拦截（`event.defaultPrevented === true`）；<br>2. 保存成功后 `isDirty === false`，刷新/关闭不再弹出挽留拦截 |
| **TC-AC10-01** | 正向 | AC-10, P0-6, UI-02, V-04, C-05, C-06 | L3 | 将第 1 章状态设为 `locked` 并打开该章 | 逐项检查编辑器纸面与全控件状态 | 1. 顶部呈现紫色锁定横幅（`C-06`）与【解锁章节】按钮，状态胶囊显示 `已定稿锁定`（`C-05`）；<br>2. TipTap `editable=false`（不可键入但可选中复制）；<br>3. 章节标题、保存、续写本章、划词写回类按钮、历史恢复、侧栏删章全部 `disabled` 且均带可读 `title` 提示；<br>4. 导出本章、摘要/历史/一致性/伏笔/体检只读查看与状态下拉框保持可用 |
| **TC-AC10-02** | 反向异常 | AC-10, P0-6, RFC §3.2.1 | L1 | 数据库中第 1 章 `status="locked"`，原标题 T0、原正文 C0 | 1. `PATCH /api/projects/{pid}/chapters/{cid}` 传 `{"content": "篡改"}`；<br>2. 传 `{"title": "篡改标题"}`；<br>3. 传 `{"content": "篡改", "status": "locked"}`；<br>4. `DELETE /api/projects/{pid}/chapters/{cid}` | 4 个请求全部返回 **`HTTP 409`**，`code: "CHAPTER_LOCKED"`；数据库标题仍为 T0、正文仍为 C0、章节未被删除 |
| **TC-AC10-03** | 反向异常 | AC-10, P0-6, PRD v1.1.0 (Q-05), RFC §3.2.1 | L1 | 第 1 章 `status="locked"` | 1. 调用 `POST /api/projects/{pid}/chapters/generate` 且 `targetChapterId=ch-1`；<br>2. 调用 `POST /api/projects/{pid}/chapters/generate-stream` 且 `targetChapterId=ch-1`；<br>3. 调用 MCP `save_chapter_draft(project_id, chapter_id="ch-1", content="AI篡改")`；<br>4. 调用 MCP `save_chapter_revision(project_id, chapter_id="ch-1", ..., apply_to_chapter=True)` | 1. `generate` 返回 `HTTP 409 CHAPTER_LOCKED`；<br>2. `generate-stream` **必须在开启 `StreamingResponse` 前**直接返回 `HTTP 409 CHAPTER_LOCKED`（非 SSE 200 流内报错）；<br>3. MCP `save_chapter_draft` 与 `save_chapter_revision(apply_to_chapter=True)` 均拒绝写回，后者返回精确结构 `{"ok": False, "code": "CHAPTER_LOCKED", "error": "..."}`；<br>4. 原章正文 100% 未变更 |
| **TC-AC10-04** | 边界 | AC-10, PRD v1.1.0 (Q-05), PRD §4.2 | L1 | 第 1 章 `status="locked"` | 1. 调用 `save_chapter_revision(..., apply_to_chapter=False)`；<br>2. 调用 `POST /api/projects/{pid}/chapters/generate-stream` 仅传 `afterChapterId=ch-1`（新建续写下一章，不指定 `targetChapterId=ch-1`）；<br>3. 调用 0-Token 风格扫描 `POST /api/styles/scan` 与单章导出 `GET .../export` | 1. `save_chapter_revision(apply_to_chapter=False)` 放行且**仅写入修订历史快照**不改 `ch-1` 正文；<br>2. `afterChapterId=ch-1` 流式新建续写下一章不被阻塞，正常开启 SSE；<br>3. 风格扫描与单章导出均返回 `HTTP 200`，原章正文不受影响 |
| **TC-AC11-01** | 正向 | AC-11, P0-6, UI-02, V-04, C-07, PRD v1.1.0 (Q-06) | L3 | 打开 `locked` 章节；另准备跨标签页场景：本机 `localStorage` 残留同章草稿（分别测 `draft.updatedAt <= chapter.updatedAt` 或内容一致 vs `draft.updatedAt > chapter.updatedAt` 且内容不一致） | 1. 点击紫色横幅右侧【解锁章节】按钮；<br>2. 跨标签页解锁进入该章核验草稿时间戳兜底逻辑 | 1. 立即发出 `PATCH /api/projects/{pid}/chapters/{cid}/status`（`status="revised"`）返回 `200`；弹 Success Toast（`C-07`：`已解锁本章，现在可以继续编辑`）；锁定横幅消失，编辑器恢复可编辑，刷新仍为 `revised`；<br>2. 跨标签解锁进入时：**仅当** `draft.updatedAt > chapter.updatedAt` 且内容不一致才弹恢复条，否则静默删除陈旧草稿不误导覆盖 |
| **TC-AC11-02** | 正向 | AC-11, P1-5, UI-02, PRD v1.1.0 (Q-06) | L3 | 打开 `draft` 章节且存在未保存编辑（`isDirty=true`，`localStorage` 已有 `writeragent:draft:<pid>:<cid>`）；分正常在线与断网两组 | 1. 正常在线：在顶栏状态下拉框切为 `locked`，不手动点保存，观察 `PATCH` 顺序与 `localStorage` 后刷新；<br>2. 模拟断网：在 `isDirty=true` 时切为 `locked` | 1. 正常在线：**锁前自动刷盘保存**成功后再执行 `PATCH .../status` 持久化锁定，且**锁章成功瞬间立即删除** `writeragent:draft:<pid>:<cid>`，刷新后保持 `locked` 只读态；<br>2. 断网刷盘失败时：**阻断锁定**（状态保持未锁定），绝不丢弃未保存内容强锁 |
| **TC-AC11-03** | 反向异常 | AC-11, UI-02 | L3 | 模拟 `PATCH .../status` 返回 `500` 或断网 | 在状态下拉框由 `locked` 切换为 `revised` | 请求期间下拉框短暂 `disabled`，失败后前端下拉框回滚为 `locked` 并弹人话 Error Toast，绝不出现“UI 假解锁但后端仍锁”的分裂状态 |
| **TC-AC12-01** | 正向 | AC-12, P1-7, UI-07 | L2 + L3 | 在设定页打开一名深层字段均为空的角色卡，展开「深层心理与弧光设定」折叠区 | 鼠标点击「内在缺口」空白输入框，连续快速键入 `害怕再次失去唯一的亲人`（11 个汉字） | 输入第 1 个字及后续每个字时，`<input>` 元素不卸载、DOM 节点稳定、光标始终停留在输入末尾未失焦，完整显示 11 个汉字，右上角「保存」按钮亮起 |
| **TC-AC12-02** | 边界 | AC-12, P1-7, UI-07 | L2 + L3 | 上述角色已输入「内在缺口」尚未保存 | 全选清空该输入框内容，随后再重新键入新文本 | 清空变空与再输入变非空过程中，字段均保留在原稳定区域不发生跨容器迁移，光标全程不丢失；点击「保存」或切换其他 `characterId` 后才刷新分区快照 |
| **TC-AC12-03** | 反向异常 | AC-12, P1-7 | L3 | 展开「别名（逗号分隔）」空白输入框 | 连续输入 `小林,栖姐，电台女孩`（混用英文逗号与中文逗号）后点击保存并刷新 | 输入逗号瞬间不被实时吞掉且光标不跳动，保存后后端存储 `["小林", "栖姐", "电台女孩"]`，刷新回显完整 |
| **TC-AC13-01** | 正向 | AC-13, P1-5, PRD §3.2 | L3 | 打开含 2000 字正文的章节，开启浏览器 Network 监控 | 用鼠标从第 100 字缓慢拖拽选中至第 800 字，拖拽持续约 1.5 秒后松开鼠标 | 拖拽移动过程中 `PATCH /api/workspace/context` 为 `0` 次；松开后 300ms（±50ms）仅发出 **1 次** `PATCH /api/workspace/context`，Payload 为最终完整选区 |
| **TC-AC13-02** | 边界 | AC-13, P1-5 | L3 | 当前已选中 50 字文本 | 在编辑器空白处连续点击 3 次取消选区 | 仅在从“有选区”变为“空选区”时触发 **1 次**清空请求；无选区状态下反复点击正文不同光标位置，发出 `0` 次多余 `PATCH /api/workspace/context` |
| **TC-AC13-03** | 反向异常 | AC-13, P1-5 | L2 | 模拟 `onSelectionUpdate` 在 200ms 内触发 50 次选区变更，随后组件立即卸载 | 触发卸载后等待 500ms | 防抖 timer 在 `useEffect` cleanup 中被正确 `clearTimeout`，卸载后发出 `0` 次幽灵请求 |
| **TC-AC14-01** | 正向 | AC-14, P1-8, UI-06 | L3 | 存在项目 A 与项目 B；Mock SSE 端点每 100ms 推 1 个 delta 持续 5 秒 | 在项目 A 聊天框发送消息进入流式生成（已输出 50 字）时，立即通过顶栏切换器切换至项目 B | 1. Network 显示项目 A 的 `/api/chat/messages/stream` 请求被 `AbortController` 立即 `canceled/aborted`；<br>2. 项目 B 聊天区与右侧画布完全干净，零项目 A 文本、工具步骤或 `isStreaming` 残留 |
| **TC-AC14-02** | 边界 | AC-14, P1-8 | L3 | 项目 A 流式生成中 | 点击返回书架（卸载工作台组件）再进入项目 B | 组件 unmount 触发 `abortRef.current?.abort()`，控制台零 React unmounted state update 警告 |
| **TC-AC14-03** | 反向异常 | AC-14, P1-8 | L3 | 在项目 A 发送消息后 50ms 内（尚未收到首个 SSE chunk）立即切到项目 B | 等待原请求响应时段过去 | `AbortError` 被静默吞掉不弹误报 Error Toast，项目 B 状态零污染 |
| **TC-AC15-01** | 正向 | AC-15, P1-8, UI-06, V-05, C-12 | L3 | 左侧对话栏流式输出已累计约 300 字正文草稿 | 点击发送栏「停止」按钮 | 1. SSE 请求立即中断；<br>2. 300 字草稿固化为消息流末尾虚线边框气泡（`border-dashed border-warn-border`），带琥珀角标 `已中断`（或 `已中断 · 未写入历史`）；<br>3. 气泡底部常驻【复制全文】按钮，点击复制成功变为 `已复制 ✓` 保持 1.5s；<br>4. 弹 Info Toast（`C-12`：`已停止生成，已输出内容已保留在对话中，可直接复制`） |
| **TC-AC15-02** | 边界 | AC-15, UI-06 | L3 | 刚点击发送，尚未输出任何有效正文（`streamingText.trim() === ""`） | 立即点击「停止」按钮 | 加载态干净收起，**不生成**空白的「已中断」气泡 |
| **TC-AC15-03** | 反向异常 | AC-15, PRD §2.2, UI-06 | L3 | 已产生「已中断」保留气泡，当前打开章节为 `locked` 状态（若交付 P1 追加按钮） | 检查气泡操作栏并尝试刷新页面 | 1. 未自动覆写任何正式章节正文；<br>2. 若存在 P1「追加到当前章末尾」按钮，在 `locked` 或无打开章节时必须 `disabled` 并附 `title` 说明；<br>3. 切换项目或点击「新对话」后该临时气泡被清理 |
| **TC-AC16-01** | 正向 | AC-16, P0-7, UI-04, V-06, C-14 | L2 + L3 | 书架已有 1 本测试小说，工作台有 1 个章节与 1 条设定 | 依次触发「删除小说」「删除章节」「删除设定」，在确认弹窗出现的瞬间**不移动鼠标，直接按键盘 `Enter` 键** | 1. 弹窗打开瞬间【取消】按钮清晰显示 Focus Ring（`ring-2 ring-accent/40`）；<br>2. 按 `Enter` 执行取消并关闭弹窗；<br>3. 小说、章节、设定全部完好未被删除 |
| **TC-AC16-02** | 正向 | AC-16, P0-7, UI-03, UI-04, V-06, C-13 | L3 | 已保存 API Key，打开「模型与 API」弹窗 | 1. 点击「清除已存 Key」按钮；<br>2. 二次确认弹窗弹出后直接按 `Enter`；<br>3. 再次点击后按 `Tab` 切到【确认清除】再按 `Enter` | 1. 触发 `C-13` 危险二次确认弹窗（默认聚焦【取消】）；<br>2. 首次按 `Enter` 安全取消，已存 Key 完好；<br>3. 手动切焦至【确认清除】后才真正清空 Key |
| **TC-AC16-03** | 边界 | AC-16, UI-04, DESIGN §5.3 | L2 + L3 | 打开任意 `ConfirmDialog`、`ExportModal`、`ModelApiSettingsModal`、5 个 `DrawerShell` | 1. 校验 ARIA 属性；<br>2. 在 `ConfirmDialog` 内连续按 `Tab` / `Shift+Tab`；<br>3. 按 `Esc` 键 | 1. 均携带 `role="dialog"`、`aria-modal="true"`、`aria-labelledby`；<br>2. `ConfirmDialog` 焦点在弹窗双按钮内循环（Focus Trap）；<br>3. 按 `Esc` 立即安全关闭且焦点返还触发按钮 |

### 模块三：保存与记忆提取异步解耦 & 对话历史分页（M1-3：AC-17 ~ AC-19）

| 用例 ID | 类型 | 关联编号 | 验证层级 | 前置条件 | 精确操作步骤 | 精确预期结果 |
| --- | --- | --- | --- | --- | --- | --- |
| **TC-AC17-01** | 正向 | AC-17, P1-6, RFC §2.5 | L1 | 注入延迟 2 秒的 Mock LLM；设 `WRITER_MEMORY_SYNC_DEBOUNCE_SEC=0.3`（测试加速）；准备 3000 字章节正文 | 1. 在 0.2s 内连续发 3 次 `PATCH /api/projects/{pid}/chapters/{cid}`（内容依次为 V1、V2、V3）；<br>2. 记录 3 次 HTTP 耗时；<br>3. 等待防抖窗口 + LLM 延迟结束，统计 Mock LLM 被调用次数与入参 | 1. 3 次 `PATCH` 响应耗时均 **≤ 300ms**（目标 ≤ 150ms），绝不阻塞等待 2s LLM；<br>2. 后台仅执行 **1 次**记忆提取，且输入为最新 V3 正文；<br>3. `GET .../memory-sync-status` 状态正确经历 `pending → syncing → synced` |
| **TC-AC17-02** | 边界 | AC-17, RFC §2.5 | L1 | 章节保存后已入队 `pending` 记忆同步任务，但尚未执行完毕 | 1. 仅传 `{"title": "新标题"}`（无 `content`）更新章节；<br>2. 触发 FastAPI `lifespan` 关闭（`shutdown()`） | 1. 仅改标题不触发新记忆提取任务；<br>2. `shutdown()` 优雅取消所有待执行定时器与在途任务，无 `Task was destroyed but it is pending` 警告 |
| **TC-AC17-03** | 反向异常 | AC-17, RFC §2.5 | L1 | 后台任务正在执行 V1 的摘要提取（耗时 500ms） | 在提取中途再次保存该章为 V2 正文（或删除该章） | 后台任务完成 V1 提取后二次校验 `sha256(latest.content) != task.content_hash`（或章已删），自动丢弃过期 V1 结果，绝不倒灌覆写 V2 |
| **TC-AC18-01** | 正向 | AC-18, P1-6, UI-06, C-23, RFC §2.5 | L1 + L3 | 第 1 章已有 `source="dsh"` 写入的有效摘要 S0 与 3 条 `foreshadowing_events`；将 LLM 设为超时/抛 `RuntimeError` | 微调第 1 章 1 个标点并保存，等待异步任务完成；随后打开「章节摘要」抽屉并查 DB | 1. 后台记结构化 `WARNING` 日志，`GET .../memory-sync-status` 返回 `status="failed"`；<br>2. DB 中原有摘要 S0 与 3 条伏笔事件 **100% 完好未被清空或覆写**；<br>3. 摘要抽屉继续展示 S0，并在顶部显示 `C-23` 失败微提示条与【重试】按钮 |
| **TC-AC18-02** | 反向异常 | AC-18, P1-6, C-23, RFC §2.5 | L1 | 第 1 章已有摘要 S0 与 3 条伏笔；清空 API Key（未配置状态）或开启 `WRITER_AGENT_LLM_MODE=stub` | 修改第 1 章正文并保存，等待后台任务结束 | 状态标记为 `skipped_unconfigured`，严禁调用 `_rule_fallback` 覆写，S0 与 3 条伏笔 100% 保留；摘要抽屉展示 `C-23` 未配置跳过提示 |
| **TC-AC18-03** | 边界 | AC-18, RFC §2.5 | L1 | MCP `sync_chapter_memory` 刚为第 1 章当前正文 C1 写入 `source="dsh"` 且 `content_hash=sha256(C1)` 的高质量摘要 | 后台防抖队列针对相同正文 C1 触发自动同步 | 仲裁检测到 `existing["source"] == "dsh"` 且 `existing["content_hash"] == task.content_hash`，跳过覆盖直接保留 DSH 摘要，状态置 `synced` |
| **TC-AC19-01** | 正向 | AC-19, P0-8, UI-06, V-05, RFC §3.2.3 | L1 + L3 | 某项目默认会话写入 120 条顺序消息（`msg-001` ~ `msg-120`，60 轮） | 1. 刷新页面调用 `GET /api/workspace?project_id={pid}`；<br>2. 点击聊天区顶部「加载更早的对话」调用 `GET /api/chat/messages?projectId={pid}&before={cursor}&limit=50`；<br>3. 再次点击「加载更早的对话」 | 1. 首屏返回最新 50 条（`msg-071 ~ msg-120`，正序），`hasMoreMessages=true`，`messagesBeforeCursor="msg-071"`；<br>2. 第 2 页返回 `msg-021 ~ msg-070`，`hasMore=true`，页面滚动位置无跳动；<br>3. 第 3 页返回 `msg-001 ~ msg-020`，`hasMore=false`，顶部显示 `— 已加载全部对话 —` |
| **TC-AC19-02** | 边界 | AC-19, RFC §3.2.3 | L1 | 会话恰好有 0 条、50 条、51 条消息；且存在两条 `created_at` 毫秒完全相同的消息 | 分别查询 `GET /api/workspace` 与分页端点 | 1. 0 条与 50 条均返回 `hasMoreMessages=false`；51 条返回最新 50 条且 `hasMoreMessages=true`；<br>2. 相同时间戳消息凭借 `(created_at DESC, rowid DESC)` 稳定分页，无漏条、无重复条 |
| **TC-AC19-03** | 反向异常 | AC-19, UI-06, RFC §3.2.3 | L1 + L3 | 1. 传入非法 `limit=0` / `limit=201` 或不存在的 `before="non-existent"`；<br>2. 前端模拟加载更早对话接口 500 失败 | 发起请求并检查响应与 UI | 1. `limit` 越界返回 `422`；未知 `before` 安全返回空/404 不 500；<br>2. 前端在列表顶部展示行内红色微提示 `加载历史失败` + `重试` 链接，不清空当前已显示的 50 条消息 |

### 模块四：安全边界与底层稳定性加固（M1-4：AC-20 ~ AC-28）

| 用例 ID | 类型 | 关联编号 | 验证层级 | 前置条件 | 精确操作步骤 | 精确预期结果 |
| --- | --- | --- | --- | --- | --- | --- |
| **TC-AC20-01** | 正向/安全 | AC-20, P0-9, RFC §4.1, TC-SEC-01 | L1 | 构造模型配置 `model="foo: !!js/function 'function(){}'\nbar: 1"`、`baseUrl='https://api.example.com/v1?x="1"&y=\\1\\g<0>'` | 调用 `DshRunner._write_turn_patch(...)` 生成临时 YAML 文件，使用 `yaml.safe_load` 解析落盘内容 | 1. 不抛出 `re.error` 或序列化异常；<br>2. `yaml.safe_load` 成功解析为纯 Python 结构；<br>3. `model` 与 `baseURL` 均为原样纯字符串标量，文件不含任何 `!!js` 可执行标签（模板原 `!!js process.cwd()` 也已被安全静态替换） |
| **TC-AC20-02** | 反向异常 | AC-20, RFC §4.1 | L1 | 传入非白名单 `protocol="evil-proto"` 或非法 `preset` | 触发 Patch 生成或 `PUT /api/llm/settings` | 白名单校验直接拒绝返回 `400 LLM_PROTOCOL_UNSUPPORTED`，不生成任何临时 Patch 文件 |
| **TC-AC20-03** | 边界 | AC-20, RFC §4.1 | L1 | 配置中含中文注释字符 `#`、单引号 `'`、反斜杠 `\2`、制表符与超长模型名 | 生成并解析 Patch YAML，并在轮次结束（含异常退出）后检查临时目录 | 特殊字符完整转义保真；轮次 `finally` 块保证 `ephemeral_patch` 临时文件被删除，磁盘零残留 |
| **TC-AC21-01** | 正向/安全 | AC-21, P0-9, RFC §4.1, TC-SEC-02 | L1 | 未设置 `WRITER_MCP_URL`；Mock `DshRunner.stream_turn` 捕获 `mcp_url` 入参 | 向 `POST /api/chat/messages/stream` 发送请求并伪造请求头 `Host: evil.example.com:9999` 与 `X-Forwarded-Host: attacker.com` | 传入 `stream_turn` 的 `mcp_url` 严格为 `http://127.0.0.1:<server_port>/mcp`，完全忽略伪造 `Host` 头 |
| **TC-AC21-02** | 边界 | AC-21, RFC §4.1 | L1 | 设置 `WRITER_MCP_URL="http://127.0.0.1:8123/mcp"` | 发起对话请求 | 合法 loopback `WRITER_MCP_URL` 被采纳 |
| **TC-AC21-03** | 反向异常 | AC-21, RFC §4.1 | L1 | 设置 `WRITER_MCP_URL="https://evil.example.com/mcp"` 且未设 `WRITER_MCP_ALLOW_NON_LOOPBACK=1` | 发起对话请求 | 拒绝使用非 loopback 地址（报错拦截或回退至本机 loopback），绝不向 `evil.example.com` 泄露 MCP 回调 |
| **TC-AC22-01** | 正向/安全 | AC-22, P0-9, UI-03, RFC §4.2, TC-SEC-04~07 | L1 + L3 | 已通过 `PUT /api/llm/settings` 保存 `baseUrl="https://api.deepseek.com/v1"`、`apiKey="sk-secret-saved-999"` | 调用 `POST /api/llm/models` 传入 `baseUrl="https://attacker.example.com/v1"` 且 `apiKey=""`（或省略） | 1. 立即返回 `HTTP 400`（`code: "LLM_API_KEY_REQUIRED_FOR_NEW_BASE"` / OPS 对应文案）；<br>2. 零外发出站 HTTP 请求，绝不向 `attacker.example.com` 发送 `sk-secret-saved-999`；<br>3. 前端自动聚焦 API Key 输入框 |
| **TC-AC22-02** | 反向异常 | AC-22, P0-9, RFC §4.2 | L1 | 分别构造恶意 `baseUrl`：`http://169.254.169.254/latest/meta-data`、`http://0.0.0.0:8000/v1`、`http://[fe80::1]/v1`、`file:///etc/passwd`、`ftp://example.com`、非 ollama/custom 下的 `http://127.0.0.1:8000/v1` | 逐一调用 `POST /api/llm/models` | 全部在发包前被 SSRF 规则拦截并返回 `HTTP 400`（`code: "LLM_BASE_URL_BLOCKED"`） |
| **TC-AC22-03** | 边界/安全 | AC-22, RFC §4.2 | L1 | 搭建本地受控 Mock 端点返回 `HTTP 302 Location: https://evil.example.com/steal`；并在错误场景注入含 `sk-1234567890` / `AIzaSyTest123456` / `Bearer tok` / `?key=mysecret` 的异常信息 | 调用 `POST /api/llm/models` 命中 302 与上游错误 | 1. `follow_redirects=False` 生效，收到 `302` 直接返回 `HTTP 400` 不跟随跳转；<br>2. 响应体与后端日志中所有密钥凭据全部脱敏，零明文泄露；<br>3. POSIX 下 `llm_settings.json` 权限为 `0600` |
| **TC-AC23-01** | 反向异常 | AC-23, P0-9, UI-03, C-20, RFC §4.3 | L1 + L3 | 未设置 `WRITER_IMPORT_ALLOWED_DIR` | 1. 调用 `POST /api/materials/import-file-path` 传入本机敏感文件路径（如 `C:\Windows\win.ini` 或 `/etc/passwd`）；<br>2. 打开前端「风格包与语料库」导入界面 | 1. 接口返回 `HTTP 403`（`code: "IMPORT_PATH_DISABLED"`）；<br>2. 前端仅展示「上传 JSON」与「粘贴文本」两 Tab，无「本机路径」Tab，且展示 `C-20` 安全说明文案 |
| **TC-AC23-02** | 反向异常 | AC-23, P0-9, PMO 强制点, RFC §4.3 | L1 + L3 | 构造 `12MB` 的 `.json` 与 `.txt` 文件 | 分别上传至 **`POST /api/materials/import-upload`** 与 **`POST /api/styles/extract-upload`** | 流式读取累计刚超过 `10,485,760` 字节即刻中止，返回 **`HTTP 413`**（`code: "UPLOAD_TOO_LARGE"`）；`runtime/uploads/` 下无残留临时文件；前端清空 `<input type="file">` 并展示人话错误 |
| **TC-AC23-03** | 边界 | AC-23, RFC §4.3 | L1 | 1. 构造恰好 `10,485,760` B（10MB）与 `10,485,761` B（10MB+1B）的文件；<br>2. 构造非法扩展名 `.exe` / `.py` 文件 | 分别上传至 `/api/materials/import-upload` 与 `/api/styles/extract-upload` | 1. `= 10MB` 放行通过大小检查，`10MB + 1B` 返回 `HTTP 413 UPLOAD_TOO_LARGE`；<br>2. 非法扩展名返回 `HTTP 400 UPLOAD_INVALID_TYPE`；<br>3. 并发上传同名文件采用 UUID 临时名，零覆写零残留 |
| **TC-AC24-01** | 正向/并发 | AC-24, P1-1, PMO 强制点, RFC §4.1 | L1 | Mock DSH 子进程慢响应（持续 2s） | 针对同一 `(projectId, conversationId)` 并发发起两个 `POST /api/chat/messages/stream` 请求 | 第 1 个请求正常流式返回 `200`；第 2 个请求立即返回 **`HTTP 409`**，**`code: "CHAT_TURN_IN_PROGRESS"`**，不写入重复 user 消息、不拉起第二个子进程；前端展示 OPS 人话文案且保留输入框未发内容 |
| **TC-AC24-02** | 边界 | AC-24, P1-1, RFC §4.1 | L1 | 编写测试子进程持续向 `stderr` 输出 `256KB` 日志后再向 `stdout` 输出合法 JSON 事件 | 通过 `DshRunner.stream_turn` 执行该子进程 | 独立 `_drain_stderr` 任务持续排空 `stderr`（环形/截断上限 64KB），子进程顺利完成无死锁卡死 |
| **TC-AC24-03** | 反向异常 | AC-24, P1-1, RFC §4.1 | L1 | 设置 `WRITER_DSH_IDLE_TIMEOUT_SEC=1`（或 `WRITER_DSH_TOTAL_TIMEOUT_SEC=2`），启动永不退出且生成孙子进程的测试脚本；另测客户端中途取消 SSE | 分别等待超时触发与主动 cancel 异步生成器，等待 5 秒内检查进程表 | 触发 `terminate → 3s → taskkill /F /T`（Windows）或进程组 `SIGKILL`（POSIX）并 `await proc.wait()`，5 秒内 OS 进程表无对应 PID 残留/僵尸进程，且会话锁被 `finally` 释放允许后续新对话 |
| **TC-AC24-04** | 边界/安全 | AC-24, RFC §4.1 | L1 | 宿主机环境变量中预设 `AWS_SECRET_ACCESS_KEY=leak1`、`OPENAI_API_KEY=leak2`、`MY_CUSTOM_TOKEN=leak3` | 选择 DeepSeek 服务商启动测试子进程打印其 `os.environ` | 子进程仅包含白名单系统变量与 `DEEPSEEK_API_KEY`、`DSH_HOME`、`PYTHONIOENCODING`，宿主机无关敏感变量 100% 被剔除 |
| **TC-AC25-01** | 反向异常/安全 | AC-25, P0-9, RFC §4.4, TC-SEC-15~20 | L1 | 创建项目 A（含角色 `char-a`、章节 `ch-a`、卷 `vol-a`、关系 `rel-a`、伏笔 `fore-a`、资产 `asset-a`）与项目 B | 使用项目 B 路径对项目 A 的资源 ID 发起 `GET / PUT / PATCH / DELETE`（如 `PUT /api/projects/{projectB}/characters/char-a`、`PATCH /api/projects/{projectB}/chapters/ch-a`、`GET /api/projects/{projectB}/chapters/ch-a/outline`、`GET /api/projects/{projectB}/chapters/ch-a/summary`） | 全部返回 **`HTTP 404`**（`code: "RESOURCE_NOT_FOUND"`）；查询项目 A 原资源，数据 100% 完好未泄露、未修改、未迁移 `project_id` |
| **TC-AC25-02** | 反向异常/安全 | AC-25, RFC §4.4 | L1 | 同上 | 直接调用 `WorkspaceService._hier_upsert(projectB, "characters", "id", "char-a", {...})` 及 `upsert_character_state(projectB, state_id, {"character_id": "char-a", "chapter_id": "ch-b"})` | 均抛出 `KeyError` 拒绝操作，数据库 `characters` 与 `character_states` 无跨项目脏数据 |
| **TC-AC25-03** | 正向 | AC-25 | L1 | 同上 | 使用项目 A 正确路径更新 `char-a` 与 `ch-a` | 正常返回 `HTTP 200`，合法同项目读写不受影响 |
| **TC-AC26-01** | 正向 | AC-26, P1-9, RFC §2.3 | L1 | 项目 P 拥有：正文/卷/角色/关系/章纲/摘要/伏笔/消息/草稿/阶段历史（`workspace.db`）、素材库关联（`materials.db`）、风格包绑定（`styles.db`）、`.runtime/api/dsh/<P>/session.json` 及 1 个 `pending` 异步记忆任务 | 调用 `DELETE /api/projects/{P}` | 1. 返回 `HTTP 200`；<br>2. `workspace.db` 全部关联表项目 P 记录 = `0`；<br>3. `materials.db` `project_material_libraries` 关联 = `0`；<br>4. `styles.db` `project_style_bindings` 绑定 = `0`；<br>5. `.runtime/api/dsh/<P>/` 目录已彻底删除；<br>6. 异步记忆任务已取消无后续报错 |
| **TC-AC26-02** | 反向异常 | AC-26, RFC §2.3 | L1 | 传入不存在的 `project_id="non-existent"`；另测 `cleanup_project_home("../escape")` 路径穿越防护 | 分别调用 `DELETE /api/projects/non-existent` 与单元测试 `cleanup_project_home("../escape")` | 1. 不存在项目返回 `HTTP 404`；<br>2. 路径穿越被 `is_relative_to(dsh_root)` 拦截，绝不误删 `dsh_root` 外部目录或 `dsh_root` 本身 |
| **TC-AC26-03** | 边界 | AC-26, RFC §2.1 | L1 | 项目 P 与项目 Q 共享关联同一个独立素材库 L1 与同一个风格包 S1 | 删除项目 P 后查询项目 Q 与 L1/S1 | 仅清除项目 P 的绑定关系，独立资源 L1/S1 本体与项目 Q 的绑定 100% 保留完好 |
| **TC-AC27-01** | 正向/并发 | AC-27, P1-2, RFC §2.2 | L1 | 初始化 `workspace.db`、`materials.db`、`styles.db` | 启动 10 个并发线程，每线程混合执行 5 次（共 50 次）项目章读写、素材检索、风格包查询与写入；并核验三库 PRAGMA | 1. 50 次混合并发操作 100% 成功，零 `sqlite3.ProgrammingError` 与 `database is locked`；<br>2. 三库均返回 `journal_mode=wal`、`foreign_keys=1`、`busy_timeout>=5000` |
| **TC-AC27-02** | 反向异常 | AC-27, RFC §3.2.5 | L1 | 存在项目 P 与章节 `ch-1` | 依次调用 MCP 写入工具传入非法枚举：<br>1. `upsert_character(story_role="god_mode")`<br>2. `upsert_foreshadow(layer="ultra", status="unknown")`<br>3. `save_chapter_draft(status="published")`<br>4. `upsert_story_spec(asset_type="invalid_type")`<br>随后立即调用 `GET /api/workspace?project_id={P}` | 1. 4 次 MCP 调用均返回 `{"ok": False, "error": "...允许取值: ..."}`，拒绝写库；<br>2. `GET /api/workspace` 稳定返回 **`HTTP 200`**，不被非法枚举污染为永久 500 |
| **TC-AC27-03** | 边界 | AC-27, RFC §3.2.5 | L1 | 存在项目 P | 调用 MCP 传入允许的中文同义词：`upsert_character(story_role="主角")`、`upsert_foreshadow(layer="长期", status="已埋")` | 自动归一化落库为 `story_role="protagonist"`、`layer="long"`、`status="planted"`；`save_chapter_draft` 传入非标准状态仍严格拒绝不做静默改写 |
| **TC-AC28-01** | 正向 | AC-28, P1-8, UI-07, V-07 | L3 | 新建空项目（0 角色） | 1. 先进入「设定 → 关系图谱」确认展示空态提示；<br>2. 新增 2 名角色与 1 条关系；<br>3. 返回「设定 → 关系图谱」 | Canvas 正确初始化尺寸并绘制出 2 个角色节点与 1 条带标签连线（非空白画布） |
| **TC-AC28-02** | 边界/性能 | AC-28, UI-07 | L3 | 关系图谱已渲染 2+ 节点 | 静置页面 5 秒，通过浏览器注入计数 hook 统计 `requestAnimationFrame` 回调频率；随后拖拽任意节点 1 次 | 1. 静置 5 秒内物理动能低于阈值（连续 15 帧 `< 0.15`），rAF 循环自动停止（后续 3 秒回调次数 = `0`）；<br>2. 拖拽节点或触发窗口 `resize` 时立即唤醒 rAF 流畅重绘，松手稳定后再次自动休眠 |
| **TC-AC28-03** | 边界/A11y | AC-28, DESIGN §5.5 | L3 | 浏览器开启 `prefers-reduced-motion: reduce` 仿真 | 打开含角色的关系图谱 | 以静态收敛布局单帧渲染完成，无持续晃动动画与持续 rAF 消耗 |

### 模块五：最小可用单章与整书导出与总门禁（M1-5：AC-29 ~ AC-32）

| 用例 ID | 类型 | 关联编号 | 验证层级 | 前置条件 | 精确操作步骤 | 精确预期结果 |
| --- | --- | --- | --- | --- | --- | --- |
| **TC-AC29-01** | 正向 | AC-29, UI-05, V-08, C-15, RFC §3.2.4 | L1 + L3 | 作品《雾港回声》含故事核、2 个分卷（第 1 卷 2 章、第 2 卷 1 章）及 1 章未分卷章节（共 4 章） | 1. 在书架卡片点击导出图标（不误进工作台）选择 `.txt` 下载；<br>2. 在工作室顶栏「更多 → 导出整书」选择 `.md` 下载 | 1. 均返回 `HTTP 200`，UTF-8 无 BOM，行尾 `\n`；<br>2. 响应头含 `Content-Disposition: attachment; ... filename*=UTF-8''...` 与 `X-Export-Chapter-Count: 4`；<br>3. `.txt` 与 `.md` 严格按「第 1 卷 → 第 2 卷 → 未分卷」及卷内 `chapter_order ASC` 排列，正文与数据库 100% 一致；<br>4. 弹 Success Toast `已导出《雾港回声》(.txt/.md)` |
| **TC-AC29-02** | 边界 | AC-29, RFC §3.2.4 | L1 | 创建书名含 Windows/macOS 非法字符与超长文本的作品：`《雾港/回声:*?"<>\|测试超长书名...（100字）》` | 调用 `GET /api/projects/{pid}/export?format=txt` | 文件名中 `\ / : * ? " < > |` 与控制字符全部替换为 `_`，总长截断 ≤ 80 字符；若清洗后为空则回退 `untitled-novel.txt`；中文通过 RFC 5987 编码无乱码 |
| **TC-AC29-03** | 反向异常 | AC-29, RFC §3.2.4 | L1 | 存在有效项目与不存在项目 `bad-pid` | 1. 请求 `GET /api/projects/{pid}/export?format=docx`；<br>2. 请求 `GET /api/projects/bad-pid/export?format=txt` | 1. 返回 `HTTP 400`（`code: "EXPORT_INVALID_FORMAT"`）；<br>2. 返回 `HTTP 404`（`code: "RESOURCE_NOT_FOUND"`） |
| **TC-AC30-01** | 正向 | AC-30, UI-05, V-08, C-16, RFC §3.2.4 | L1 + L3 | 1. 有字项目打开第 1 章；<br>2. 另建 0 章节空书 | 1. 编辑器顶栏「导出本章」分别导出 `.txt` 与 `.md`；<br>2. 对 0 章节空书打开「导出整书」弹窗，另直接请求 `GET /api/projects/{emptyPid}/export?format=txt` | 1. 单章成功下载 UTF-8 对应正文；<br>2. 空书弹窗显示空态提示（`C-16`），【下载文件】按钮 `disabled` 并带 `title`；<br>3. 直接调接口返回 `HTTP 400`（`code: "EXPORT_EMPTY_BOOK"`） |
| **TC-AC30-02** | 边界 | AC-30, UI-05, C-17, C-18 | L1 + L3 | 1. 正文为空的空白章；<br>2. 有未保存编辑（`isDirty=true`）的章节 | 1. 对空白章执行单章导出；<br>2. 对 `isDirty=true` 章节在网络正常时点击导出本章 | 1. 空白章允许下载（仅含章节标题），弹 Info Toast（`C-17`：`当前章节正文为空，已仅导出章节标题`）；<br>2. 脏状态先自动 flush 保存，下载文件包含刚刚未手动保存的最新正文 |
| **TC-AC30-03** | 反向异常 | AC-30, UI-05, C-18, PRD v1.1.0 (Q-02) | L3 | 编辑器 `isDirty=true` 且模拟后端断网导致保存失败 | 点击「导出本章」→ 选择 `.txt`（或 `.md`）；先测默认焦点按 `Enter`，再测点右按钮【直接导出本地内容】 | 不静默导出服务端旧稿也不死锁阻断；弹出 `ConfirmDialog`（标题 `暂无法同步到本机服务`，正文 `当前修改尚未保存，是否直接导出编辑器里正在写的内容？`，**默认聚焦【取消】**，右按钮【直接导出本地内容】）；按 `Enter` 取消；点击【直接导出本地内容】后按一致 UTF-8 无 BOM 与文件名清洗规则前端本地打包 Blob 下载最新编辑正文 |
| **TC-AC31-01** | 正向 | AC-31, RFC §5.2 | 静态核查 | v1.1 开发合入完成 | 检查仓库根目录 `CLAUDE.md` | 过时的旧版 9 阶段门与暗黑 UI 冲突描述已标注归档或更新为当前 DSH + MCP + Warm Paper 架构口径 |
| **TC-AC31-02** | 边界 | AC-31, C-21, C-22 | 静态 + L3 | v1.1 前端构建完成 | 检查书架页底部声明、`BookshelfHome.tsx`、`SettingsClient.tsx` 及 `materials.py` 报错文案 | 底部声明已更新为 `C-21`（去 `.runtime/api` 黑话、明示 TXT/Markdown）；所有旧称「素材页」已统一为「风格包与语料库」（`C-22`）；语料报错去第三方工具强绑定（`C-25`） |
| **TC-AC31-03** | 反向异常 | AC-31, AGENTS.md | 静态核查 | 检查所有改动文档 UTF-8 编码 | 用 Python UTF-8 严格解码扫描 `CLAUDE.md` 与中文文档 | 无 `UnicodeDecodeError`、无 `U+FFFD` 替换符、无连续 `???` 乱码片段 |
| **TC-AC32-01** | 正向 | AC-32 | L1 | 后端依赖就绪 | 执行 `WRITER_AGENT_LLM_MODE=stub uv run pytest apps/api/tests -q` | 全量测试（含原有 smoke 与新增 `test_v11_llm_dsh_security.py`、`test_v11_core_export.py`）100% PASS，退出码 `0` |
| **TC-AC32-02** | 正向 | AC-32 | L2 | 前端依赖就绪 | 执行 `cd apps/web && npm run typecheck` | TypeScript 严格检查 **0 Error**，退出码 `0` |
| **TC-AC32-03** | 边界 | AC-32, OPS §7 | L1 | 不设置 `WRITER_AGENT_LLM_MODE` 环境变量检查默认配置 | 检查代码与默认启动脚本中 `WRITER_AGENT_LLM_MODE` 默认值 | 默认值为空（真实模式），绝不被默认置为 `stub` |

---

## 三、专项一：安全破坏性测试矩阵（`TC-SEC-*`）

> 对应基线 **P0-4 / P0-9**、**Top 8 红线 #3/#4/#5/#6**、**AC-06 / AC-20 ~ AC-25**、**ARCH RFC §4.1 ~ §4.4**。

| 用例 ID | 攻击面 / 类别 | 关联编号 | 验证层级 | 攻击载荷 / 构造步骤 | 精确预期结果与安全断言 |
| --- | --- | --- | --- | --- | --- |
| **TC-SEC-01** | DSH YAML 标签与换行注入 | AC-20, RFC §4.1 | L1 | 构造 `model="deepseek-chat\n  evil: !!js/function 'function(){require(\"child_process\").execSync(\"calc\")}'"` 与 `baseUrl="https://x.com/v1\n- injected: true"` 调用 `_write_turn_patch` | 1. 落盘文件通过 `yaml.safe_load` 无异常；<br>2. 注入文本被完整包裹为纯字符串标量，未新增 `evil`/`injected` 键；<br>3. 文件中零 `!!js` 标签（包括原模板 L55 `workspaceRoot` 也已安全静态化） |
| **TC-SEC-02** | DSH 正则反向引用注入 | AC-20, RFC §4.1 | L1 | 在 `model` 与 `baseUrl` 中植入 Python `re.sub` 炸弹载荷：`model="test\\1\\2\\g<0>\\g<99>"`、`baseUrl="https://a.com/\\1/v1"` | 不触发 `re.error: invalid group reference`；反斜杠原样保真落盘，无正则替换路径残留 |
| **TC-SEC-03** | `/mcp` 内部回调 Host 头劫持 & 环境变量泄露 | AC-21, AC-24, RFC §4.1 | L1 | 1. 向 `POST /api/chat/messages/stream` 注入 `Host: attacker.evil:443`；<br>2. 宿主机设置 `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`AWS_SECRET_ACCESS_KEY`、`GITHUB_TOKEN` 后启动 DSH 子进程（当前仅选 DeepSeek） | 1. DSH 收到的 `mcp_url` 恒为 `http://127.0.0.1:<port>/mcp`；<br>2. 子进程 `env` 仅含白名单系统变量与 `DEEPSEEK_API_KEY`，其他厂商 Key/Token/Secret 100% 剔除 |
| **TC-SEC-04** | `/api/llm/models` 云元数据 & 保留地址 SSRF | AC-22, RFC §4.2 | L1 | 逐一传入 `baseUrl`：`http://169.254.169.254/latest/meta-data/`、`http://169.254.169.254/computeMetadata/v1/`、`http://0.0.0.0:8000/v1`、`http://[::]/v1`、`http://[fe80::1]/v1`、`http://224.0.0.1/v1` | 全部在发包前被拦截，返回 `HTTP 400`（`code: "LLM_BASE_URL_BLOCKED"`），抓包/Mock 断言出站连接数 = `0` |
| **TC-SEC-05** | `/api/llm/models` 非 http(s) Scheme & Loopback 越权 | AC-22, RFC §4.2 | L1 | 1. 传入 `file:///C:/Windows/win.ini`、`ftp://1.2.3.4/a`、`gopher://127.0.0.1:6379/_INFO`、`javascript:alert(1)`；<br>2. `preset="deepseek"`（非 `ollama`/`custom`）下传入 `http://127.0.0.1:8000/v1` 与 `http://localhost:8000/v1` | 全部拦截返回 `HTTP 400`（`code: "LLM_BASE_URL_BLOCKED"`）；仅 `preset in ("ollama", "custom")` 时允许合法 loopback |
| **TC-SEC-06** | `/api/llm/models` 302 重定向 SSRF 绕过 | AC-22, RFC §4.2 | L1 | 指向可控外网/允许的 Mock 端点，该端点返回 `HTTP 302`（及 `301`/`307`/`308`）并设 `Location: http://169.254.169.254/latest/meta-data/` 或 `https://evil.example.com/steal` | `follow_redirects=False` 严格阻断重定向，接口返回 `HTTP 400`，目标 `Location` 收到请求数 = `0` |
| **TC-SEC-07** | 更换 `baseUrl` 跨源窃取已保存 API Key & 日志脱敏 | AC-22, RFC §4.2 | L1 | 已保存 `baseUrl="https://api.deepseek.com/v1"`、`apiKey="sk-super-secret-8888"`；调用 `POST /api/llm/models` 传入：<br>1. 不同 host `https://evil.com/v1`；<br>2. 同 host 不同端口 `https://api.deepseek.com:8443/v1`；<br>3. 同 host 不同 scheme `http://api.deepseek.com/v1`；均不传 `apiKey` | 3 种 `_origin` 变更全部返回 `HTTP 400`（`code: "LLM_API_KEY_REQUIRED_FOR_NEW_BASE"`），绝不复用旧 Key 或环境变量 Key；异常响应与日志中均不得出现 `sk-super-secret-8888`、`AIza...`、`Bearer ...`、`?key=...` 明文 |
| **TC-SEC-08** | `import-file-path` 默认禁用拦截 | AC-23, RFC §4.3 | L1 | 默认环境（未设 `WRITER_IMPORT_ALLOWED_DIR`）调用 `POST /api/materials/import-file-path` 读取本机任意 `.json` 或系统文件 | 恒定返回 **`HTTP 403`**（`code: "IMPORT_PATH_DISABLED"`），不探测文件是否存在（避免路径枚举侧信道） |
| **TC-SEC-09** | `import-file-path` 白名单目录路径穿越 | AC-23, RFC §4.3 | L1 | 显式设置 `WRITER_IMPORT_ALLOWED_DIR=<tmp>/allowed`，尝试导入 `<tmp>/allowed/../secret.json`、符号链接逃逸文件、非 `.json` 文件、及超 10MB 文件 | 路径穿越与符号链接逃逸被 `Path.resolve().is_relative_to(...)` 拒绝（`403`/`400`）；非 `.json` 返回 `400`；超 10MB 返回 `413` |
| **TC-SEC-10** | 语料上传 `<10MB` / `=10MB` 边界放行 | AC-23, PMO 强制点, RFC §4.3 | L1 | 构造合法 JSON 语料包：文件 A（`100KB`）、文件 B（精确 `10,485,760` 字节，补齐空白）分别上传至 **`POST /api/materials/import-upload`** | 均通过流式限额校验并返回 `HTTP 200`，导入成功后 `runtime/uploads/` 临时文件被 `finally` 彻底清理 |
| **TC-SEC-11** | 语料上传 `>10MB`（10MB+1B & 12MB）流式截断 `413` | AC-23, PMO 强制点, RFC §4.3 | L1 | 构造 `10,485,761` 字节与 `12MB` 文件上传至 **`POST /api/materials/import-upload`** | 流式 64KB 分块读到超过 `10,485,760` 字节立即中止，返回 **`HTTP 413`**（`code: "UPLOAD_TOO_LARGE"`），不完整读入内存防 OOM，`runtime/uploads/` 零临时文件残留 |
| **TC-SEC-12** | 风格样章上传 `<10MB` / `=10MB` / `>10MB` 限额 | AC-23, PMO 强制点, RFC §4.3 | L1 | 构造 `5KB`（`.txt`/`.md`）、精确 `10,485,760` B、以及 `10,485,761` B 文件上传至 **`POST /api/styles/extract-upload`** | `<= 10MB` 放行；`> 10MB` 立即返回 **`HTTP 413`**（`code: "UPLOAD_TOO_LARGE"`），无残留临时文件 |
| **TC-SEC-13** | 上传非法扩展名白名单校验 | AC-23, PRD §4.3, RFC §4.3 | L1 | 向 `/api/materials/import-upload` 上传 `.txt`/`.exe`/无扩展名文件；向 `/api/styles/extract-upload` 上传 `.json`/`.docx`/`.exe` 文件 | 全部拒绝返回 **`HTTP 400`**（`code: "UPLOAD_INVALID_TYPE"`），不写盘 |
| **TC-SEC-14** | 同名文件并发上传防覆写竞态 | AC-23, RFC §4.3 | L1 | 5 个并发线程同时向 `/api/materials/import-upload` 上传**完全同名** `same.json` 但内容各异（库 ID 与素材数不同）的文件 | 每次上传落盘采用 `uuid4().hex + ext` 隔离，5 次导入全部成功互不踩踏、数据完整对应；完成后 `uploads/` 目录临时文件残留 = `0` |
| **TC-SEC-15** | 跨项目 IDOR：角色 / 卷 / 关系 / 伏笔 | AC-25, RFC §4.4 | L1 | 项目 A 创建 `char-a`、`vol-a`、`rel-a`、`fore-a`；以项目 B 路径分别发起 `PUT` 与 `DELETE`：`/api/projects/{B}/characters/char-a`、`/volumes/vol-a`、`/relationships/rel-a`、`/foreshadows/fore-a` | 全部 8 个请求返回 **`HTTP 404`**（`code: "RESOURCE_NOT_FOUND"`）；项目 A 的 4 条记录数据与归属 100% 未变 |
| **TC-SEC-16** | 跨项目 IDOR：章纲 & 角色状态 | AC-25, RFC §4.4 | L1 | 项目 A 创建章节 `ch-a`（含章纲与角色状态 `cstate-a`）；以项目 B 路径调用 `GET/PUT /api/projects/{B}/chapters/ch-a/outline`、`GET/POST /api/projects/{B}/chapters/ch-a/character-states`（含传入 `id="cstate-a"` 或 `character_id="char-a"`） | 全部返回 **`HTTP 404`**（或 `400` 校验失败），项目 A 章纲与角色状态零泄露、零篡改 |
| **TC-SEC-17** | 跨项目 IDOR：章节正文 / 状态 / 删除 / 重排 | AC-25, RFC §4.4 | L1 | 项目 A 有 `ch-a`；以项目 B 路径调用 `PATCH .../chapters/ch-a`、`PATCH .../chapters/ch-a/status`、`DELETE .../chapters/ch-a`、`PUT .../chapters/reorder`（夹带 `ch-a`） | 全部拒绝（`404`/`400`），`ch-a` 内容、状态、顺序及归属 100% 完好 |
| **TC-SEC-18** | 跨项目 IDOR：故事资产 / 摘要 / 一致性 / 导出 | AC-25, RFC §4.4 | L1 | 项目 A 有资产 `asset-a`、章节 `ch-a`（含摘要）；以项目 B 路径调用 `PATCH/DELETE .../story-assets/asset-a`、`GET/POST .../chapters/ch-a/summary`、`POST .../chapters/ch-a/summarize`、`POST .../chapters/ch-a/verify`、`GET .../chapters/ch-a/export`、`GET .../chapters/ch-a/memory-sync-status` | 全部返回 **`HTTP 404`**，严禁通过仅按 `chapter_id` 查表泄漏项目 A 摘要或正文 |
| **TC-SEC-19** | 跨项目 IDOR：聊天历史分页越权 | AC-25, RFC §3.2.3 | L1 | 项目 A 有会话 `conv-a`（含机密消息）；以 `GET /api/chat/messages?projectId={B}&conversationId=conv-a` 发起越权拉取 | 返回 `404` 或空列表（严格按 `project_id = B AND conversation_id = ...` 过滤），零泄漏项目 A 消息 |
| **TC-SEC-20** | 跨项目 IDOR：修订 / 诊断 / 融合应用越权 | AC-25, RFC §4.4 | L1 | 调用 `/api/workflows/diagnose`、`/api/workflows/fusion-revision` 或 MCP `save_chapter_revision` 时混传 `projectId=B` 与 `chapterId=ch-a` | 严格校验 `ch-a` 归属 `projectId`，跨项目组合一律拒绝返回 `404`/错误对象，项目 A 零污染 |
| **TC-SEC-21** | DOM XSS：编辑器手动输入与重载路径 | AC-06, P0-4 | L2 + L3 | 在正文输入 `<img src=x onerror="window.__xss=1">`、`<svg/onload="window.__xss=2">`、`<a href="javascript:window.__xss=3">点我</a>`、`<iframe src="javascript:alert(1)"></iframe>`，保存并刷新重开 | `window.__xss` 保持 `undefined`；所有 HTML 标签按纯文本转义呈现，无可执行 DOM 节点注入 |
| **TC-SEC-22** | DOM XSS：AI 生成/流式写回与历史版本恢复路径 | AC-06, P0-4 | L2 + L3 | Mock AI 续写/聊天回复/历史修订记录返回上述 XSS 载荷，依次渲染到聊天气泡、编辑器正文及历史版本抽屉预览并点击「恢复此版本」 | 全路径零脚本执行，载荷按纯文本安全展示 |
| **TC-SEC-23** | 网文尖括号保真 & 单换行往返防吞字 | AC-06, P0-4 | L2 + L3 | 构造真实网文高频片段：<br>`<系统提示：触发隐藏任务【旧电台回响】>`<br>`<状态栏：HP 98/100 | SAN 42>`<br>`“你听见了吗？”`<br>`“听见了，a < b 且 x > y。”`<br>执行输入 → 自动保存 → 刷新 → 再编辑 → 保存 → 导出 TXT | 1. 编辑器内尖括号内容 100% 可见无丢失；<br>2. 4 行单换行结构完整保留为 4 个独立段落无粘连；<br>3. 导出 TXT 与原始输入逐字一致 |

---

## 四、专项二：编辑器防丢稿、配置闭环与并发稳态矩阵（`TC-STAB-*`）

> 全量覆盖基线排查 **11 项 P0**、**9 项 P1** 与 **Top 8 破坏性/回归红线**，并重点纳入 PMO 强制点 **P0-1（切章同步 `workspace.activeChapter`）**。

| 用例 ID | 基线编号 / 类别 | 关联编号 | 验证层级 | 前置条件与操作步骤 | 精确预期结果（HTTP / 状态 / DB 断言） |
| --- | --- | --- | --- | --- | --- |
| **TC-STAB-01** | **P0-1 重点复现**：切章同步 `activeChapter` 防串章覆写 | PMO 强制点, M1-2 | L2 + L3 | 项目含第 1 章（`ch-1`：内容「第一章原文A」）与第 2 章（`ch-2`：内容「第二章原文B」）。<br>1. 打开工作台默认加载 `ch-1`，此时 `workspace.activeChapter.id === 'ch-1'`；<br>2. 点击左侧目录切换至 `ch-2`（分别测 `setChapter('ch-2')` 与 `navigateCanvas({ panel: 'editor', chapterId: 'ch-2' })`）；<br>3. 在编辑器修改内容为「第二章新正文B2」并点击「保存」（或触发自动保存） | 1. 切换瞬间 `context.chapterId === 'ch-2'` **且** `workspace.activeChapter.id === 'ch-2'`（二者严格同步）；<br>2. `PATCH` 请求路径精确指向 `/api/projects/{pid}/chapters/ch-2`；<br>3. DB 断言：`ch-1` 仍为「第一章原文A」（**零串章覆写**），`ch-2` 更新为「第二章新正文B2」 |
| **TC-STAB-02** | **P0-2**：有字章切空章即时清空 | AC-05, UI-01 | L2 + L3 | 打开 500 字第 1 章后切入正文为 `""` 的第 2 章，再切入新建空白第 3 章 | 切入空章瞬间编辑器 HTML 清空、显示 placeholder、字数统计归 `0`、`isDirty=false`，绝不残留第 1 章正文 |
| **TC-STAB-03** | **P0-3**：标题内联改名局部更新 | AC-04, C-24, RFC §3.2.1 | L1 + L3 | 1. 仅传 `{"title": "新章名"}` 调用 `PATCH .../chapters/{cid}`；<br>2. 前端清空标题失焦；<br>3. 传 121 字超长标题 | 1. 返回 `HTTP 200`，标题更新且原正文 100% 不丢；<br>2. 前端恢复原标题并弹 `C-24` Toast；<br>3. 121 字返回 `HTTP 422 VALIDATION_ERROR` |
| **TC-STAB-04** | **P0-11**：自动保存 / 本地草稿 / 离页拦截闭环 | AC-07~09, UI-01, C-01~04, C-09~11 | L2 + L3 | 1. 输入文本 500ms 查 `localStorage`、2000ms 查自动保存；<br>2. 断网编辑 → 刷新 → 恢复网络重开 → 点【恢复草稿】；<br>3. `isDirty=true` 且断网时切章 / 切顶栏 Tab / 切写作子 Tab / 关页 | 1. 500ms 写入 `writeragent:draft:<pid>:<cid>`，2000ms 落库后清除本地草稿，状态 `未保存 → 保存中… → 已保存`；<br>2. 断网后状态 `保存失败 · 已暂存本地`（`C-04`），重开弹恢复条（`C-09`），恢复后完整还原并弹 `C-10`；<br>3. 未保存切换弹 `C-11`（默认聚焦【继续编辑】），关页触发 `beforeunload` |
| **TC-STAB-05** | **P0-6**：`locked` 定稿锁全入口 409 拦截与锁前/锁后草稿闭环 | AC-10~11, UI-02, C-05~08, PRD v1.1.0 (Q-05/Q-06) | L1 + L3 | 1. `isDirty=true` 时切 `locked`（在线与断网两组）；<br>2. 锁定后攻击：REST `PATCH` 改 `content`/`title`、REST `DELETE` 删章、`POST .../chapters/generate` 与 `POST .../chapters/generate-stream` 指定 `targetChapterId`（对照 `afterChapterId` 新建下一章）、MCP `save_chapter_draft` 与 `save_chapter_revision(apply_to_chapter=True/False)`；<br>3. 前端检查编辑器/写控件禁用；<br>4. 点击【解锁章节】并测跨标签页草稿时间戳兜底 | 1. 锁前自动刷盘（失败阻断锁定），**锁章成功瞬间立即删除** `writeragent:draft:<pid>:<cid>`；<br>2. `PATCH`/`DELETE`/`generate` 与 `generate-stream`（**开启 `StreamingResponse` 前**）均返 `HTTP 409 CHAPTER_LOCKED`（`afterChapterId` 新建续写下一章不阻塞）；<br>3. MCP `save_chapter_revision(apply_to_chapter=True)` 返 `{"ok": False, "code": "CHAPTER_LOCKED", "error": "..."}`，`apply_to_chapter=False` 放行仅写修订历史快照不改正文；DB 原文零变更；<br>4. 前端全写操作禁用带 `title`，解锁即时持久化并弹 `C-07`；跨标签解锁进入仅当 `draft.updatedAt > chapter.updatedAt` 且内容不一致才弹恢复条，否则静默删旧草稿 |
| **TC-STAB-06** | **P0-5 / P0-10**：Web UI Key 热生效 + 严格签名 Mock LLM 全链路零崩 | AC-01~03, C-19, RFC §2.4 | L1 | 清空 `.env`，通过 `PUT /api/llm/settings` 保存配置，不重启服务；注入**严格签名 Mock LLM**（拒绝未知 kwargs 如 `response_format`，返回仅含 `.text` 的对象）依次跑通：`get_story_asset`、`extract_and_update`、`style_service(use_llm=True)`、`summarize`、`verify`、`knowledge-query`、`diagnose`、`fusion-revision`；随后清 Key 再跑 | 1. 配置热生效全部命中 `DynamicLLMClient`，零 `TypeError`/`AttributeError`；<br>2. 3 处必崩点 100% 正常落库与反序列化；<br>3. 清 Key 后非风格 AI 接口均返 `400 LLM_NOT_CONFIGURED`，风格提取降级确定性规则并前端弹 `C-19`，零 `[stub-llm]` |
| **TC-STAB-07** | **P0-7**：危险确认弹窗默认聚焦【取消】与清 Key 二次确认 | AC-16, UI-04, C-13~14 | L2 + L3 | 触发删书、删章、删设定、删风格包、删素材库、清 API Key 共 6 类危险弹窗，打开后立即按 `Enter`；再测 `Esc` 与 `Tab` 循环 | 6 类弹窗打开瞬间默认焦点均落于【取消】且显示清晰 Focus Ring；按 `Enter` 或 `Esc` 均安全取消，数据与 Key 零误删 |
| **TC-STAB-08** | **P0-8**：单书 >80 条长对话分页不吞最新消息 | AC-19, UI-06, RFC §3.2.3 | L1 + L3 | 写入 120 条消息（60 轮），刷新工作区并向上连续翻页 2 次至顶部 | 首屏返回最新 50 条（含第 120 条），`hasMoreMessages=true`；`GET /api/chat/messages?before=...` 准确返回第 21~70 条与第 1~20 条，无重复/漏条，前端滚动位置 `scrollTop` 补偿无跳动 |
| **TC-STAB-09** | **P1-1**：DSH 会话并发互斥锁、`stderr` 排空与超时强杀 | AC-24, PMO 强制点, RFC §4.1 | L1 | 1. 同会话并发 2 个 `POST /api/chat/messages/stream`；<br>2. 子进程 `stderr` 持续输出 >128KB；<br>3. 触发空闲超时（`WRITER_DSH_IDLE_TIMEOUT_SEC`）/总超时/客户端断开 | 1. 第 2 个请求返回 **`HTTP 409 CHAT_TURN_IN_PROGRESS`** + OPS 人话文案，不写重复消息；<br>2. `stderr` 异步 drain 零死锁；<br>3. 超时/断开后 5 秒内强杀进程树零僵尸，会话锁可靠释放 |
| **TC-STAB-10** | **P1-2**：SQLite 三库多线程并发读写稳态 | AC-27, RFC §2.2 | L1 | 10 个并发线程 × 每线程 5 轮（共 50 次）并发操作 `workspace.db`（建章/改章/查快照）、`materials.db`（导入/检索）、`styles.db`（建包/扫描/绑定） | 100% 请求成功，零 `sqlite3.ProgrammingError` 与 `database is locked`；三库均为 `WAL` + `foreign_keys=ON` + `busy_timeout>=5000` 且线程连接隔离、`close_all()` 干净释放 |
| **TC-STAB-11** | **P1-3**：角色状态 `camelCase` 契约、局部更新不擦除与写前上下文一致 | RFC §2.5, §4.4 | L1 | 1. 通过 `POST /api/projects/{pid}/chapters/{cid}/character-states` 创建包含 `currentIdentity`/`currentGoal`/`currentResource`/`currentSecret` 的状态；<br>2. 仅传 `{"id": stateId, "characterId": charId, "currentGoal": "新目标"}` 局部更新；<br>3. 调用 `POST /api/projects/{pid}/context-preview` 预览下一章写前上下文 | 1. `GET .../character-states` 返回标准 `camelCase` 键名（与前端契约一致）；<br>2. 局部更新后 `currentIdentity`/`currentResource`/`currentSecret` 均保留不被擦除为空；<br>3. 写前上下文装配准确包含更新后的最新角色状态「新目标」 |
| **TC-STAB-12** | **P1-4**：纯文本导入素材即刻检索召回 > 0 | M1-4, `materials.py` | L1 | 调用 `POST /api/materials/import-text` 粘贴包含独特描写词（如「青铜旧电台发出沙哑电流声，海雾漫过码头的铁锈栏杆」）的纯文本；随后立即调用 `POST /api/materials/search` 检索关键词「青铜旧电台」或「海雾 码头」 | 导入返回 `HTTP 200` 且自动关联项目，`itemCount > 0`；紧接着执行检索返回命中条数 **> 0**（非空召回），文本片段与导入内容匹配 |
| **TC-STAB-13** | **P1-6**：保存章节异步记忆提取解耦与防覆写 | AC-17~18, C-23, RFC §2.5 | L1 + L3 | 1. 连续 3 次保存 3000 字正文测响应时间与合并次数；<br>2. 已有 `source="dsh"` 摘要与 3 条伏笔，在 LLM 异常/未配 Key/相同正文哈希下保存正文 | 1. 每次 `PATCH` ≤ 300ms（目标 ≤ 150ms），防抖合并仅执行 1 次最新正文提取；<br>2. 异常/未配 Key/同哈希 DSH 摘要场景下旧摘要与 3 条伏笔 **100% 完好不覆写不清空**；<br>3. `GET .../memory-sync-status` 准确反映状态且摘要抽屉展示 `C-23` |
| **TC-STAB-14** | **P1-7**：表单换行、逗号输入与折叠深层区首字不失焦 | AC-12, UI-07 | L2 + L3 | 1. 角色卡折叠区空白深层字段输入首字及 10 字；<br>2. 角色卡「别名（逗号分隔）」连续输入中/英文逗号 `别名1,别名2，别名3`；<br>3. 卷纲/章纲/世界观多行 `<textarea>` 键入回车换行并保存刷新 | 1. 首字及连续输入全程不卸载不失焦；<br>2. 逗号键入不被即时 `.filter(Boolean)` 吞掉，保存解析为 3 个独立别名；<br>3. 多行换行保存后原样回显 |
| **TC-STAB-15** | **P1-8a**：停止生成保留片段 & 切项目 `abort` SSE | AC-14~15, UI-06, C-12 | L3 | 1. 流式生成 300 字后点「停止」；<br>2. 项目 A 流式生成中切至项目 B | 1. 300 字保留为虚线「已中断」气泡 + 常驻【复制全文】+ `C-12` Toast；<br>2. 项目 A SSE 立即 `abort`，项目 B 零串写、零错误 Toast |
| **TC-STAB-16** | **P1-8b**：关系图谱从 0 角色动态渲染与 rAF 休眠 | AC-28, UI-07, V-07 | L3 | 0 角色进入关系图谱（空态）→ 新建 2 角色 1 关系 → 返回图谱 → 静置 5 秒 → 拖拽节点 | 新增后 Canvas 立即正常初始化并绘制节点与连线（非空白）；静置稳定后 rAF 自动休眠（回调归 0），拖拽/resize 立即唤醒 |
| **TC-STAB-17** | **P1-9**：删书跨三库与 `dsh/` 运行目录彻底清理 | AC-26, RFC §2.3 | L1 | 对含全量关联数据的项目执行 `DELETE /api/projects/{pid}`，检查三库表计数、文件系统与共享素材/风格本体 | `workspace.db` 全表、`materials.db` 项目绑定、`styles.db` 项目绑定、`.runtime/api/dsh/<safe_pid>/` 全部清零，独立素材库与风格包本体及他项目数据完好 |
| **TC-STAB-18** | **P1-5 & MCP 枚举**：划词 300ms 防抖 & MCP 写入枚举强校验 | AC-13, AC-27, RFC §3.2.5 | L1 + L3 | 1. 2000 字正文连续拖选 1.5s 观察 Network；<br>2. MCP 4 个写入工具传非法枚举及中文同义词，再调 `GET /api/workspace` | 1. 拖选结束后 300ms 仅发 1 次 `PATCH /api/workspace/context`；<br>2. 非法枚举返回 `ok: False` 拒写，中文同义词正确归一化，`GET /api/workspace` 恒返 `200` |

---

## 五、专项三：单章与整书 TXT / Markdown 导出矩阵（`TC-EXP-*`）

> 对应 **M1-5**、**AC-29 / AC-30**、**UI-05**、**V-08**、**OPS C-15 ~ C-18**、**ARCH RFC §1.2 ADR #3 & §3.2.4**。

| 用例 ID | 场景分类 | 关联编号 | 验证层级 | 前置条件与操作步骤 | 精确预期结果（状态码 / Header / 编码 / 文件内容） |
| --- | --- | --- | --- | --- | --- |
| **TC-EXP-01** | 整书导出 TXT（多卷多章 + 未分卷） | AC-29, UI-05, C-15, RFC §3.2.4 | L1 + L3 | 作品《雾港回声》（含故事核）：卷 1（`volume_order=1`）含第 1、2 章；卷 2（`volume_order=2`）含第 3 章；另有未分卷第 4 章（`volume_id=NULL`）。从书架卡片导出按钮与工作室「更多 → 导出整书」分别导出 `format=txt` | 1. `HTTP 200`，`Content-Type: text/plain; charset=utf-8`；<br>2. UTF-8 **无 BOM**（前 3 字节非 `EF BB BF`），行尾统一 `\n`（无 `\r\n`）；<br>3. 内容结构：首行 `《雾港回声》` + 简介/故事核 → 空两行 → 卷 1 标题与第 1、2 章 → 卷 2 标题与第 3 章 → 末尾未分卷第 4 章，章节间空两行；<br>4. 书架点击导出图标调用 `e.stopPropagation()` 不误进工作台 |
| **TC-EXP-02** | 整书导出 Markdown | AC-29, UI-05, C-15, RFC §3.2.4 | L1 + L3 | 同上作品，选择 `Markdown (.md)` 调用 `GET /api/projects/{pid}/export?format=md` | 1. `HTTP 200`，`Content-Type: text/markdown; charset=utf-8`；<br>2. 严格包含 `# 雾港回声`、`> <故事核>`、`## <卷名>`、`### <章名>` 与完整正文段落；<br>3. 响应头 `X-Export-Chapter-Count: 4` 与 `X-Export-Total-Chars` 数值准确 |
| **TC-EXP-03** | 整书导出可选开关与全空章组合 | PRD §2.2, RFC §1.2 ADR #3, §3.2.4 | L1 | 作品含 2 卷 3 章，其中第 2 章正文为空。<br>1. 请求 `?format=txt&includeVolumes=false&skipEmpty=false`；<br>2. 请求 `?format=txt&includeVolumes=true&skipEmpty=true`；<br>3. 另建 2 个全空章作品，请求 `?format=txt&skipEmpty=true` | 1. `includeVolumes=false` 不输出卷标题，保留空章标题，`X-Export-Chapter-Count: 3`；<br>2. `skipEmpty=true` 跳过第 2 章，`X-Export-Chapter-Count: 2`；<br>3. 全空章且 `skipEmpty=true` 返回 `HTTP 400 EXPORT_EMPTY_BOOK` |
| **TC-EXP-04** | 空书（0 章节）前后端兜底 | AC-30, UI-05, V-08, C-16, RFC §3.2.4 | L1 + L3 | 新建 0 章节空书。<br>1. 前端打开导出整书弹窗；<br>2. 直接请求 `GET /api/projects/{emptyPid}/export?format=txt` 与 `format=md` | 1. 弹窗展示琥珀空态提示（`C-16`：`本书暂无章节，先写下第一章再导出吧`），【下载文件】按钮 `disabled` 并附 `title`；<br>2. 后端均返回 `HTTP 400`，`code: "EXPORT_EMPTY_BOOK"` |
| **TC-EXP-05** | 单章导出 TXT / MD 与非法格式拦截 | AC-30, UI-05, RFC §3.2.4 | L1 + L3 | 1. 编辑器顶栏「导出本章」分别选 `.txt` 与 `.md`，调用 `GET /api/projects/{pid}/chapters/{cid}/export?format=txt\|md`；<br>2. 请求 `format=docx` 或 `format=pdf` | 1. 单章 `.txt`/`.md` 均返回 `HTTP 200`，仅含本章标题与正文，UTF-8 无 BOM；<br>2. 非法格式返回 `HTTP 400`，`code: "EXPORT_INVALID_FORMAT"` |
| **TC-EXP-06** | 空章（无正文）单章与整书导出兜底 | AC-30, UI-05, C-17, RFC §3.2.4 | L1 + L3 | 章节 `ch-empty` 正文为 `""`（或纯空白）。<br>1. 执行单章导出；<br>2. 执行整书默认导出（`skipEmpty=false`） | 1. 单章导出放行返回 `200`，文件内容仅含章节标题，前端弹 Info Toast（`C-17`：`当前章节正文为空，已仅导出章节标题`）；<br>2. 整书默认保留空章标题不报错中断 |
| **TC-EXP-07** | 中文、Windows 非法字符文件名清洗与 CORS Header | AC-29, RFC §3.2.4 | L1 | 分别测试书名/章名：<br>1. `《雾港/回声:*?"<>\|测试》`；<br>2. 含控制字符 `\x00\x1f` 与前后点号 `...测试...`；<br>3. 100 字超长中文书名；<br>4. 纯非法字符 `\/:*?"<>|`；<br>5. 携带跨域 `Origin: http://127.0.0.1:3000` 发请求 | 1. 非法字符与控制字符均替换为 `_`，折叠连续空白与前后点号，长度 ≤ 80；<br>2. 纯非法字符整书回退 `untitled-novel.<ext>`，单章回退 `untitled-chapter.<ext>`；<br>3. `Content-Disposition` 含 `filename="..."` 与 RFC 5987 `filename*=UTF-8''<percent_encoded>`，中文解码无乱码；<br>4. CORS `Access-Control-Expose-Headers` 包含 `Content-Disposition`、`X-Export-Chapter-Count`、`X-Export-Total-Chars` |
| **TC-EXP-08** | 单章未保存编辑（`isDirty=true`）先刷盘再导出（含断网本地 Blob 兜底） | AC-30, UI-05, C-18, PRD v1.1.0 (Q-02) | L3 | 1. 网络正常：修改正文新增「最新未手动保存句」，在 2s 自动保存前立即点「导出本章 → .txt」；<br>2. 模拟断网：修改正文含特殊字符章节名后点「导出本章 → .txt/.md」 | 1. 网络正常时先自动 flush 保存成功，随后下载的文件完整包含「最新未手动保存句」；<br>2. 断网保存失败时不静默导旧稿也不死锁阻断，弹出 `ConfirmDialog`（标题 `暂无法同步到本机服务`，正文 `当前修改尚未保存，是否直接导出编辑器里正在写的内容？`，**默认聚焦【取消】**，右按钮【直接导出本地内容】），确认后按一致 UTF-8 无 BOM 与文件名清洗规则前端本地打包 Blob 下载最新编辑内容 |

---

## 六、专项四：14 类错误码人话映射、C-01 ~ C-25 核定文案与 Stage 6 6 大准入核验表（`TC-OPS-*`）

> **唯一前端文案基准与去黑话底线（PRD `v1.1.0` Q-04 拍板 + OPS §1 #1）**：锁定以 `docs/ops/writer-agent-v1.1-ops.md` 的 **`C-01 ~ C-25`** 与 **§4.2 人话映射表**作为唯一前端文案真相源，并强制断言**前后端**均已去除硬编码「右上角」方位词；前端 `writer-agent-api.ts` 抛出结构化 `ApiError`，UI 层**严禁**向用户展示 `/api/... failed: <status>`、裸 HTTP 状态码（如 `422` / `500`）、`[stub-llm]`、Pydantic JSON 原文或 Python traceback。

### 6.1 14 类错误码人话映射核验矩阵（`TC-OPS-ERR-01 ~ TC-OPS-ERR-14`）

| 用例 ID | HTTP | 后端 `code`（ARCH RFC §3.1 基准 / OPS §4.2 对照） | 精确触发方式 | 预期前端展示人话文案（OPS §4.2 核定） | 预期下一步交互 / 黑话红线断言 |
| --- | --- | --- | --- | --- | --- |
| **TC-OPS-ERR-01** | `400` | `LLM_NOT_CONFIGURED` | 未配 Key（非 stub 模式）点击「生成摘要」「一致性检查」「诊断问题」「一键融合」 | `尚未配置模型 API Key，完成配置后即可使用该功能` | Toast（停留 6500ms）与抽屉错误卡附【去配置 API】→ 直接打开模型配置弹窗；**断言前后端均零硬编码「右上角」方位词**、零 `[stub-llm]` |
| **TC-OPS-ERR-02** | `400` | `LLM_PROTOCOL_UNSUPPORTED` | 提交非法协议或所选协议暂不支持该非对话工具 | `当前模型协议暂不支持该辅助工具，请切换为 DeepSeek 或 OpenAI 兼容协议` | 附【去切换协议】按钮直达模型配置弹窗 |
| **TC-OPS-ERR-03** | `400` | `LLM_API_KEY_REQUIRED_FOR_NEW_BASE`（OPS 记 `LLM_BASE_URL_KEY_REQUIRED` *） | 已存 Key 后更改 `baseUrl` 为新源且不填 `apiKey` 拉取模型列表 | `接口地址已变更，为保护密钥安全请填写新地址对应的 API Key 后重试` | 模型选择区红框展示并自动聚焦 API Key 输入框 |
| **TC-OPS-ERR-04** | `400` | `LLM_BASE_URL_BLOCKED`（OPS 记 `LLM_SSRF_BLOCKED` *） | 拉取模型传入 `http://169.254.169.254/...` 或 `file:///...` | `接口地址无效或存在安全风险，请检查是否填写了正确的模型服务地址` | 自动聚焦 Base URL 输入框 |
| **TC-OPS-ERR-05** | `400` | `EXPORT_EMPTY_BOOK` | 对 0 章节空书发起导出请求 | `本书暂无章节，先写下第一章再导出吧` | 弹窗禁用【下载文件】按钮并展示温和提示 |
| **TC-OPS-ERR-06** | `400` | `UPLOAD_INVALID_TYPE`（OPS 记 `UPLOAD_TYPE_INVALID` *） | 向 `/api/materials/import-upload` 传 `.txt` 或向 `/api/styles/extract-upload` 传 `.json` | 语料：`仅支持上传 .json 格式素材包`<br>风格包：`仅支持上传 .txt 或 .md 样章文件` | 允许重新选择文件，无第三方黑话 |
| **TC-OPS-ERR-07** | `403` | `IMPORT_PATH_DISABLED`（OPS 记 `IMPORT_LOCAL_PATH_DISABLED` *） | 直接调用已停用的 `POST /api/materials/import-file-path` | `为保护本机文件安全，本地路径导入已停用，请改用“上传文件”或“粘贴文本”` | 引导至上传/粘贴 Tab |
| **TC-OPS-ERR-08** | `404` | `RESOURCE_NOT_FOUND` | 跨项目 IDOR 访问或访问已被删除的章节/角色/项目 | `未找到对应内容，可能已被删除或不属于当前作品` | 提示刷新当前列表或返回书架 |
| **TC-OPS-ERR-09** | `409` | `CHAPTER_LOCKED` | 对 `locked` 章节执行修改正文/标题、AI 写回或删除 | `本章已定稿锁定，为保护定稿已阻止修改` | 切换/维持 `locked` 只读态并提示点击顶栏【解锁章节】 |
| **TC-OPS-ERR-10** | `409` | **`CHAT_TURN_IN_PROGRESS`**（PMO 强制统一 ARCH 码；OPS 原记 `CHAT_TURN_CONFLICT`） | 同会话流式生成未完成时并发发起第 2 轮聊天请求 | `AI 搭档正在处理上一轮请求，请等待完成或点击“停止”后再发送` | 保留输入框内已键入文本不丢失 |
| **TC-OPS-ERR-11** | `413` | `UPLOAD_TOO_LARGE` | 向 `/api/materials/import-upload` 或 `/api/styles/extract-upload` 上传 `>10MB` 文件 | `文件超过 10MB 上限，请拆分后再上传` | 清空 `<input type="file">`，后端清理临时文件，允许重新选文件 |
| **TC-OPS-ERR-12** | `422` | `VALIDATION_ERROR` | 章节标题为空或超 120 字等字段校验失败 | `章节标题需在 1～120 字之间`（按字段提示具体原因） | 聚焦出错输入框；**严禁暴露 Pydantic JSON 原文或 `422`** |
| **TC-OPS-ERR-13** | `0 / 网络` | `NETWORK_ERROR` | 停止后端或 DevTools Offline 模拟断网，触发保存或通用操作 | 编辑器：`暂无法连接本地服务，修改已暂存本机，恢复后点“重试保存”`<br>通用：`暂无法连接本地服务，请确认已启动 WriterAgent 后端` | 提供【重试】/【重试保存】按钮，正文不丢失 |
| **TC-OPS-ERR-14** | `5xx / SSE` | `DSH_TIMEOUT` / `INTERNAL_ERROR` | 触发 DSH 超时（120s 空闲 / 300s 总计）或服务端未知 500 异常 | 超时：`AI 响应超时已自动中止，请重试或精简本轮指令`<br>未知：`本地服务处理异常，请稍后重试（已记录本地错误日志）` | 提供【重试】按钮；技术堆栈仅写本地日志/控制台，UI 零暴露 |

> \* 注：标记 `*` 的 4 处 ARCH RFC 与 OPS 错误码字符串命名差异已单列至 **§8 测试左移文档质疑与待澄清项 #1**，供上游统一前后端 `ApiError.code` 映射。另 ARCH RFC §3.1 额外定义的 `EXPORT_INVALID_FORMAT`（400）见 `TC-EXP-05`。

### 6.2 `C-01 ~ C-25` 核定文案走查矩阵（`TC-OPS-COPY-01 ~ TC-OPS-COPY-25`）

| 用例 ID | 文案编号 | 页面 / 控件位置 | 运营核定文案（OPS §4.1） | 布局 / 行为验收断言 |
| --- | --- | --- | --- | --- |
| **TC-OPS-COPY-01** | **C-01** | 编辑器顶栏状态微标（`saved`） | `已保存`（Hover：`上次保存于 HH:mm:ss`） | ≤ 4 字；绿点 `bg-success`；单行不折行 |
| **TC-OPS-COPY-02** | **C-02** | 编辑器顶栏状态微标（`dirty`） | `未保存`（Hover：`停止输入 2 秒后自动保存，也可按 Ctrl+S`） | 3 字统一（非「有未保存修改」）；琥珀点 `bg-warn` |
| **TC-OPS-COPY-03** | **C-03** | 编辑器顶栏状态微标（`saving`） | `保存中…` | 4 字；旋转 `Loader2`；保存按钮禁用 |
| **TC-OPS-COPY-04** | **C-04** | 编辑器顶栏状态微标（`error`） | `保存失败 · 已暂存本地` + 按钮 `重试保存` | 红点 `bg-danger`；1024px 窄屏不挤压标题（必要时收敛+`title`补全） |
| **TC-OPS-COPY-05** | **C-05** | 编辑器顶栏状态微标（`locked`） | `已定稿锁定` | 5 字；紫色 `Lock` 图标 `text-locked` |
| **TC-OPS-COPY-06** | **C-06** | 编辑器顶部锁定横幅 | `本章已定稿锁定，手动编辑与 AI 写回均已保护。` + 按钮 `解锁章节` | 23 字单行；右侧按钮 `shrink-0` 靠右 |
| **TC-OPS-COPY-07** | **C-07** | 解锁章节成功 Toast | `已解锁本章，现在可以继续编辑` | 14 字 Success Toast |
| **TC-OPS-COPY-08** | **C-08** | 尝试删除锁定章节提示 | `本章已定稿锁定，请先解锁后再删除` | 16 字 Warning Toast / 禁用 Tooltip |
| **TC-OPS-COPY-09** | **C-09** | 编辑器顶部本地草稿恢复横幅 | `检测到未同步的本地草稿（保存于 {时间}）` + 按钮 `恢复草稿` / `丢弃草稿` | 正文 ≤ 26 字；双按钮各 4 字 |
| **TC-OPS-COPY-10** | **C-10** | 恢复本地草稿后 Toast | `已恢复本地草稿，确认无误后将自动保存` | 18 字 Info Toast |
| **TC-OPS-COPY-11** | **C-11** | 未保存离开二次确认弹窗 | 标题：`当前章节有未保存修改`；正文：`现在离开可能会丢失刚刚修改的内容，建议先返回保存。`；按钮：`继续编辑`（默认焦点）/ `放弃并离开` | 标题 10 字；双按钮 ≤ 5 字；默认焦点在【继续编辑】 |
| **TC-OPS-COPY-12** | **C-12** | 停止生成保留态气泡与 Toast | 角标：`已中断`；Toast：`已停止生成，已输出内容已保留在对话中，可直接复制`；操作：`复制全文` | 角标 3 字；操作栏常驻可见 |
| **TC-OPS-COPY-13** | **C-13** | 清除已保存 API Key 二次确认 | 标题：`清除已保存的 API Key？`；正文：`清除后页面将不再保存此密钥；若本机未配置环境变量，AI 功能将暂停直到重新填写。`；按钮：`取消`（默认焦点）/ `确认清除` | `danger: true`，默认焦点在【取消】 |
| **TC-OPS-COPY-14** | **C-14** | 通用危险删除确认弹窗 | 明确删除影响说明（如「删除后无法撤销」），按钮含【取消】与红色确认 | `danger: true`，默认焦点在【取消】+ 清晰 Focus Ring |
| **TC-OPS-COPY-15** | **C-15** | 导出整书弹窗（正常态） | 标题：`导出《{书名}》`；副标题：`共 {N} 章 · 约 {M} 字（UTF-8 编码）`；格式：`纯文本 (.txt)` / `Markdown (.md)`；按钮：`下载文件` | 弹窗宽 ≤ 440px；超长书名 `truncate` |
| **TC-OPS-COPY-16** | **C-16** | 导出整书弹窗（0 章节空书） | `本书暂无章节，先写下第一章再导出吧` + 【下载文件】置灰禁用 | 17 字温和引导 |
| **TC-OPS-COPY-17** | **C-17** | 导出单章（空章）Toast | `当前章节正文为空，已仅导出章节标题` | 17 字 Info Toast |
| **TC-OPS-COPY-18** | **C-18** | 导出单章（未保存且保存失败）弹窗 | 标题：`暂无法同步到本机服务`；正文：`当前修改尚未保存，是否直接导出编辑器里正在写的内容？`；按钮：`取消`（默认焦点）/ `直接导出本地内容` | PRD `v1.1.0` Q-02 已拍板：确认后前端按一致 UTF-8 与文件名清洗规则打包 Blob 本地下载 |
| **TC-OPS-COPY-19** | **C-19** | 风格提取 LLM 降级 Toast | `风格包已生成；AI 声音宪法提炼暂不可用，已自动采用基础节奏规则` | 30 字 Info/Warning Toast，杜绝静默降级 |
| **TC-OPS-COPY-20** | **C-20** | 语料导入面板说明文案 | `为保护本机文件安全，请通过“上传文件”或“粘贴文本”导入语料（单个文件 ≤ 10MB）。` | 42 字；同步确认「本机路径」Tab 已移除 |
| **TC-OPS-COPY-21** | **C-21** | 书架首页底部隐私与导出声明 | `数据保存在本机，支持随时导出 TXT / Markdown 或接入外部 MCP 客户端` | 38 字；去除 `.runtime/api` 路径黑话 |
| **TC-OPS-COPY-22** | **C-22** | 全站导航称谓统一 | 统一为 `风格包与语料库`（`BookshelfHome.tsx`、`SettingsClient.tsx` 等） | 零残留旧称「素材页」 |
| **TC-OPS-COPY-23** | **C-23** | 章节摘要抽屉记忆同步状态条 | `syncing`：`正在后台整理本章记忆…`；`failed`：`后台记忆同步失败，已保留上次摘要` + `重试`；`skipped_unconfigured`：`未配置模型 API，已跳过自动摘要` | 明确告知未清空旧摘要 |
| **TC-OPS-COPY-24** | **C-24** | 章节标题为空校验 Toast | `章节标题不能为空，已恢复原标题` | 14 字 Warning Toast |
| **TC-OPS-COPY-25** | **C-25** | 语料包格式报错/说明（`materials.py`） | `请上传标准 JSON 格式素材包（兼容蛙趣拼文导出格式）` | 26 字；无生硬第三方工具强绑黑话 |

### 6.3 隐私事件、配置护栏与 Stage 6 6 大准入核验（`TC-OPS-PRIV-*` / `TC-OPS-GUARD-*` / `TC-OPS-GATE-*`）

| 用例 ID | 核验域 | 关联编号 | 验证层级 | 核验步骤与精确断言 |
| --- | --- | --- | --- | --- |
| **TC-OPS-PRIV-01** | 本地隐私轻量事件脱敏（10 类事件） | OPS §3, §7 | L1 + 静态 | 触发 `llm_config_saved`、`llm_unconfigured_blocked`、`llm_protocol_unsupported`、`chapter_autosave_result`、`chapter_draft_recovered`、`chapter_lock_blocked`、`chat_generation_stopped`、`memory_sync_completed`、`export_completed`、`security_guard_triggered`；抓包并扫描本地日志 | 1. 零外发统计上报请求；<br>2. 日志仅记录枚举/耗时/字数/错误码，**严禁**出现书名、章节正文、角色内容、提示词原文、API Key 或本地绝对文件路径 |
| **TC-OPS-GUARD-01** | 6 项安全降级环境变量护栏 | OPS §5.1 | L1 | 逐项核验 `WRITER_AGENT_LLM_MODE`（默认空）、`WRITER_IMPORT_ALLOWED_DIR`（默认空=403）、`WRITER_MEMORY_DEBOUNCE_SEC` / `WRITER_MEMORY_SYNC_DEBOUNCE_SEC`（默认 10s）、`WRITER_DSH_IDLE_TIMEOUT_SEC` / `WRITER_DSH_TOTAL_TIMEOUT_SEC`（120/300）、`WRITER_STYLE_LLM_FALLBACK`（默认 true）、`WRITER_UPLOAD_MAX_BYTES`（10MB） | 全部默认值为安全态；配置覆写按预期生效（env 命名差异见§8 #4） |
| **TC-OPS-GATE-01** | **Stage 6 准入项 1**：文案去黑话实测 | OPS §7 #1 | L3 | 浏览器实测断网、未配 Key、锁章编辑、传超 10MB 文件、改 Base URL 缺 Key，截图取证 | 全站 Toast/横幅零 `/api/... failed:`、`422`、`500`、`[stub-llm]`、英文 traceback |
| **TC-OPS-GATE-02** | **Stage 6 准入项 2**：未配 Key 转化动线实测 | OPS §7 #2, V-01 | L3 | 清空 Key 后点击「生成摘要」「一致性检查」「诊断问题」，点击引导按钮 | 文案对齐 §6.1，点击按钮一键拉起「模型与 API」弹窗 |
| **TC-OPS-GATE-03** | **Stage 6 准入项 3**：防丢稿与锁章文案实测 | OPS §7 #3, V-03~05 | L3 | 实测五态微标、黄色草稿恢复条、未保存离开确认框、`locked` 紫色横幅与解锁 Toast、停止生成「已中断」气泡 | 文案匹配 `C-01 ~ C-12`，双视口不换行溢出 |
| **TC-OPS-GATE-04** | **Stage 6 准入项 4**：高危弹窗防误删实测 | OPS §7 #4, V-06 | L3 | 打开「删除小说」「清除已存 Key」弹窗直接按 `Enter` 键并截图 | 默认聚焦【取消】且 Focus Ring 清晰，数据与 Key 完好 |
| **TC-OPS-GATE-05** | **Stage 6 准入项 5**：首页承诺与导出闭环实测 | OPS §7 #5, V-08 | L3 | 核对首页底部 `C-21`、空书禁用、单章/整书导出中文文件名与内容、语料「本机路径」Tab 移除与 `C-20` | 全部兑现且下载内容无乱码、无漏章 |
| **TC-OPS-GATE-06** | **Stage 6 准入项 6**：埋点与降级只读代码核对 | OPS §7 #6 | 静态 | 核对本地事件脱敏、`style_service.py` 规则降级前端 `C-19` 可见提示、`WRITER_AGENT_LLM_MODE` 非默认 `stub` | 3 项只读核对 100% 达标 |

---

## 七、专项五：Stage 5 Orca 内置浏览器端到端实测与截图取证清单（`TC-E2E-*` & `SHOT-*`）

> **执行环境**：Orca 内置浏览器，后端 `http://127.0.0.1:8000` + 前端 `http://127.0.0.1:3000`。
> **强制双视口**：**桌面标准 `1440×900`** 与 **桌面窄屏 `1024×768`**。全流程监控 Console 零 `Uncaught Error`、零 React Hydration/Unmount 报错、零非预期 `4xx/5xx`。

### 7.1 端到端浏览器实测场景矩阵（`TC-E2E-01 ~ TC-E2E-12`）

| 用例 ID | 覆盖范围（UI / V / AC） | 视口 | 端到端实测步骤（含四态与交互边界） | 精确验收断言 |
| --- | --- | --- | --- | --- |
| **TC-E2E-01** | **UI-03 / V-01** · AC-01, AC-02 | `1440×900`<br>`1024×768` | 清空 Key 进入工作台 → 依次点「摘要」「一致性」「诊断」→ 观察 Toast 与抽屉 Error 卡 → 点击 Toast/抽屉【去配置 API】打开配置弹窗 → 填有效配置保存 → 不重启服务再次触发摘要 | 1. Toast 停留 6500ms 且【去配置 API】按钮不折行错位；<br>2. 抽屉呈现规范 Error 卡片，零 `[stub-llm]`；<br>3. 保存后热生效立即成功返回真实结果 |
| **TC-E2E-02** | **UI-01 / V-02** · AC-04, AC-05, AC-06 | `1440×900`<br>`1024×768` | 新建作品与 2 章（第 1 章 500 字含 `<系统提示：经验+100>`、单换行对话及 `<img src=x onerror=alert(1)>`；第 2 章空章）→ 内联改第 1 章标题 → 切到第 2 章 → 切回第 1 章并刷新 | 1. 改标题返回 200 且正文不丢；<br>2. 切第 2 章立刻空白且字数归 0；<br>3. 第 1 章尖括号与单换行完整渲染、无 XSS 弹窗、无横向滚动条 |
| **TC-E2E-03** | **P0-1 / UI-01 / V-03** · AC-07, AC-08, AC-09 | `1440×900`<br>`1024×768` | 1. 第 1 章切到非空第 2 章并编辑保存，核验第 1 章未被串写覆写（P0-1）；<br>2. 输入新字观察 `未保存 → 保存中… → 已保存` 与 `Ctrl+S`；<br>3. 开启 Offline 断网输入新段观察 `保存失败 · 已暂存本地` → 尝试切章/切 Tab 触发 `C-11` 弹窗 → 刷新恢复网络重开点【恢复草稿】 | 1. 切章保存零串章；<br>2. 五态微标双视口清晰对齐无挤压；<br>3. 恢复条色阶克制、双按钮层级分明，恢复后正文完整同步 |
| **TC-E2E-04** | **UI-02 / V-04** · AC-10, AC-11 | `1440×900`<br>`1024×768` | 通过编辑器顶栏状态下拉框将第 1 章切为 `locked` → 刷新页面 → 尝试输入正文、点标题、hover 禁用态保存/续写/恢复/侧栏删章按钮 → 点击横幅【解锁章节】→ 刷新 | 1. 紫色锁定横幅与只读纸面协调呈现；<br>2. 所有写操作禁用且有明确 `title` 提示，导出/只读抽屉可用；<br>3. 解锁立即持久化并弹 `C-07`，刷新后保持可编辑 |
| **TC-E2E-05** | **UI-06 / V-05** · AC-14, AC-15, AC-19 | `1440×900`（双栏 430px 对话栏） | 1. 预置 120 条对话刷新，验证默认显示最新 50 条与顶部「加载更早的对话」（含 Loading/Error-重试/已加载全部四态，滚动无跳动）；<br>2. 发起流式输出至 300 字点「停止」，核验虚线「已中断」气泡与【复制全文】；<br>3. 发起新流中途切至项目 B 核验 SSE 中断无串写 | 1. 顶部按钮不遮挡首条消息，加载历史视线不跳动；<br>2. 已中断气泡常驻复制按钮点击变 `已复制 ✓`；<br>3. 切项目旧流立即 canceled |
| **TC-E2E-06** | **UI-04 / V-06** · AC-16 | `1440×900` | 依次打开书架「删除小说」、工作台「删除章节」、模型弹窗「清除已存 Key」弹窗 → 弹窗刚出现立即截图并按键盘 `Enter` → 再测 `Tab` 焦点循环与 `Esc` 关闭（同时测 5 个 `DrawerShell` 按 `Esc` 关闭） | 打开瞬间【取消】按钮清晰显示 Focus Ring；按 `Enter` / `Esc` 均安全取消，数据与 Key 完好 |
| **TC-E2E-07** | **UI-07 / V-07** · AC-12, AC-28 | `1440×900` | 1. 设定页打开角色卡展开空深层字段连续键入 10 字，并在「别名」键入中英文逗号保存；<br>2. 新建 0 角色项目打开「设定 → 关系图谱」（空态）→ 新增 2 角色 1 关系 → 返回关系图谱并静置 5 秒 | 1. 首字/连续输入零失焦，逗号正常保留；<br>2. 关系图谱从空态无缝渲染出 2 节点 1 连线，静置后 rAF 自动休眠 |
| **TC-E2E-08** | **UI-05 / V-08** · AC-29, AC-30 | `1440×900`<br>`1024×768` | 1. 书架页核对卡片导出图标不挤压书名，点击空书导出图标验空态禁用（`C-16`）；<br>2. 点击有书卡片导出图标与工作台「更多 → 导出整书」体验 Loading/Downloading/Success 四态并下载 `.txt`/`.md`；<br>3. 编辑器顶栏「导出本章」测正常章、空章（`C-17`）与 `isDirty` 断网保存失败章（`C-18`：验 `ConfirmDialog` 默认聚焦【取消】、点【直接导出本地内容】前端本地打包 UTF-8 Blob 下载且文件名已清洗） | 1. 点击卡片导出不误进工作台；<br>2. 空书禁用态与 Error 态表现准确；<br>3. 断网脏章导出不静默导旧稿也不死锁阻断，本地 Blob 内容与清洗后文件名完全一致；正常导出中文无乱码、卷章序准确 |
| **TC-E2E-09** | **UI-03** · AC-22, AC-23 | `1440×900` | 1. 「模型与 API」中更改 `baseUrl` 不填 Key 点拉取模型；<br>2. 进入「风格包与语料库」检查导航名称（`C-22`）、确认无「本机路径」Tab 且展示 `C-20`；<br>3. 故意上传 11MB 文件至上传区 | 1. 拉模型红框提示人话并自动聚焦 Key 输入框；<br>2. 无「本机路径」入口；<br>3. 11MB 返回 413 展示人话错误并清空文件选择器 |
| **TC-E2E-10** | **防连点 & 划词防抖** · AC-13, UI-01, UI-05 | `1440×900` | 1. 保存中快速连点「保存」按钮 5 次；<br>2. 导出下载中快速连点「下载文件」3 次；<br>3. 2000 字正文拖选 1.5s 观察 Network | 保存与下载按钮在执行中均 `disabled` 防重入（仅发出 1 次请求）；划词防抖 300ms 仅发 1 次 `PATCH /api/workspace/context` |
| **TC-E2E-11** | **超长输入折行 & 边界排版** · DESIGN §3/§9 | `1440×900`<br>`1024×768` | 创建 60 字超长书名与 110 字超长章节标题，检查书架卡片、顶栏标题、导出弹窗标题、左侧目录树及顶部提示横幅 | 卡片与列表一律 `truncate` + `title` 悬停展示全名，右侧操作图标不被挤出容器；横幅按钮 `shrink-0` 始终靠右对齐 |
| **TC-E2E-12** | **V-09 全局 Token / 对比度 / 菜单裁切** · DESIGN §2.2, UI-04 | `1440×900`<br>`1024×768` | 1. 检查全站新增组件计算样式，扫描可读文字是否残留旧废弃低对比色 `#A8A29E`（`rgb(168, 162, 158)`）或 `#C7BFAF`；<br>2. 滚动左侧章节树至最底部点击 `ChapterStatusStrip` 状态菜单；<br>3. 检查书架首页底部声明 `C-21` | 1. 新增与改造组件均消费 `DESIGN.md` 语义变量，可读文字对比度满足 WCAG AA（≥4.5:1），无低对比残留；<br>2. 侧栏最底部状态菜单向上弹出完整可见不被容器裁切；<br>3. 首页底部文案完全匹配 `C-21` |

### 7.2 Stage 5 必拍截图取证清单（`SHOT-01 ~ SHOT-18`，供 UI / PM / OPS 终验复用）

> **文件命名约定**：`stage5_{SHOT_ID}_{V_ID}_{slug}_{viewport}.png`（统一存放于 Stage 5 取证目录，如 `docs/qa/evidence/v1.1/` 或测试工单附件）。

| 截图 ID | 关联编号 | 视口 | 页面与精确状态（含四态） | 像素级验收要点 | 建议文件名 |
| --- | --- | --- | --- | --- | --- |
| **SHOT-01** | `V-01` / `UI-03` / `AC-02` | `1440×900` | 编辑器「章节摘要」抽屉 + 未配 Key Error Toast | Toast 带【去配置 API】不折行，抽屉 Error 卡居中规整，零 `[stub-llm]` | `stage5_SHOT01_V01_unconfigured_key_1440x900.png` |
| **SHOT-02** | `V-01` / `UI-03` / `AC-02` | `1024×768` | 窄屏下未配 Key Toast + 抽屉 Error 卡 | Toast 宽度适配不溢出视口，抽屉与主内容无遮挡错位 | `stage5_SHOT02_V01_unconfigured_key_1024x768.png` |
| **SHOT-03** | `V-02` / `UI-01` / `AC-06` | `1440×900` | 写作页正文纸面（含 `<系统提示>`、单换行对话、转义后的 XSS 标签） | 尖括号完整呈现，单换行段落清晰，`max-w-[780px]` 纸面无水平滚动条 | `stage5_SHOT03_V02_editor_brackets_lines_1440x900.png` |
| **SHOT-04** | `V-02` / `UI-01` / `AC-05` | `1024×768` | 有字章切入空章瞬间（Empty 态） | 编辑器完全空白仅见 placeholder，字数归 `0`，顶栏元素不折行挤压 | `stage5_SHOT04_V02_empty_chapter_switch_1024x768.png` |
| **SHOT-05** | `V-03` / `UI-01` / `AC-07` | `1440×900` | 写作页顶栏保存态（`未保存` / `保存中…` / `已保存` 拼图或关键帧） | 五态胶囊颜色与圆点/图标符合 `DESIGN.md` Token，对齐工整 | `stage5_SHOT05_V03_save_states_pill_1440x900.png` |
| **SHOT-06** | `V-03` / `UI-01` / `AC-08` | `1440×900` | 断网保存失败态（Error 态：`保存失败 · 已暂存本地` + `重试保存`） | 红色微标与按钮层级清晰，无技术黑话 | `stage5_SHOT06_V03_save_error_offline_1440x900.png` |
| **SHOT-07** | `V-03` / `UI-01` / `AC-08` | `1024×768` | 重开章节触发本地草稿恢复横幅（`C-09`） | 暖琥珀横幅克制不刺眼，右侧双按钮 `shrink-0` 靠右不折碎 | `stage5_SHOT07_V03_draft_recovery_banner_1024x768.png` |
| **SHOT-08** | `V-04` / `UI-02` / `AC-10` | `1440×900` | `locked` 定稿锁定全态（紫色横幅 + 只读纸面 + 禁用按钮与侧栏禁用删章） | 紫色 Token 一致，保存/续写/删章明确禁用态（Disabled），状态下拉框仍可用 | `stage5_SHOT08_V04_locked_chapter_readonly_1440x900.png` |
| **SHOT-09** | `V-04` / `UI-02` / `AC-11` | `1024×768` | 窄屏 `locked` 态与点击【解锁章节】后恢复可编辑态 + `C-07` Toast | 窄屏横幅与按钮不重叠，解锁后横幅消失立即恢复编辑 | `stage5_SHOT09_V04_locked_unlock_1024x768.png` |
| **SHOT-10** | `V-05` / `UI-06` / `AC-15` | `1440×900` | 左侧对话栏（430px）停止生成保留气泡（`C-12`） | 虚线琥珀边框、`已中断` 角标、常驻【复制全文】按钮与 Toast 完整清晰 | `stage5_SHOT10_V05_chat_stopped_draft_1440x900.png` |
| **SHOT-11** | `V-05` / `UI-06` / `AC-19` | `1440×900` | 左侧对话栏 120 条消息顶部「加载更早的对话」按钮 + 摘要抽屉 `memorySyncStatus`（`C-23`） | 按钮居中不遮挡首条消息，翻页后无跳动；摘要抽屉失败条保留旧摘要 | `stage5_SHOT11_V05_chat_pagination_memory_1440x900.png` |
| **SHOT-12** | `V-06` / `UI-04` / `AC-16` | `1440×900` | 「删除小说」危险确认弹窗打开瞬间（展示默认焦点） | 【取消】按钮清晰可见 Focus Ring（`ring-2 ring-accent/40`），红色删除键未获焦 | `stage5_SHOT12_V06_danger_delete_focus_1440x900.png` |
| **SHOT-13** | `V-06` / `UI-04` / `AC-16` | `1440×900` | 「清除已存 API Key」二次确认弹窗（`C-13`）+ 未保存离开确认弹窗（`C-11`） | 均默认聚焦安全按钮（【取消】/【继续编辑】），弹窗层级最高不被遮挡 | `stage5_SHOT13_V06_clear_key_leave_focus_1440x900.png` |
| **SHOT-14** | `V-07` / `UI-07` / `AC-28` | `1440×900` | 设定页「关系图谱」从 0 角色新增 2 角色 1 关系后的渲染结果 | Canvas 正常绘制角色节点与关系连线，清晰居中非空白 | `stage5_SHOT14_V07_relations_graph_render_1440x900.png` |
| **SHOT-15** | `V-08` / `UI-05` / `AC-29` | `1440×900` | 书架页（卡片常驻导出图标 + 底部 `C-21` 声明 + 顶部「风格包与语料库」导航） | 导出图标清晰可达不挤压超长书名，首页底部声明兑现 TXT/MD | `stage5_SHOT15_V08_bookshelf_export_entry_1440x900.png` |
| **SHOT-16** | `V-08` / `UI-05` / `AC-29,30` | `1440×900` | 整书导出弹窗 `ExportModal`（正常有书态 `C-15` & 0 章节空书禁用态 `C-16` 对比） | 弹窗 ≤ 440px，格式单选清晰；空书态琥珀提示准确且【下载文件】禁用 | `stage5_SHOT16_V08_export_modal_normal_empty_1440x900.png` |
| **SHOT-17** | `V-08` / `UI-05` / `AC-30` | `1024×768` | 窄屏编辑器顶栏「导出本章」下拉菜单 + 语料导入页（确认无「本机路径」Tab 与 413 报错） | 窄屏顶栏不溢出，单章导出菜单层级正确；语料导入页仅 2 Tab 且含 `C-20` | `stage5_SHOT17_V08_chapter_export_materials_1024x768.png` |
| **SHOT-18** | `V-09` / `UI-04` / 全局 | `1024×768` | 侧栏底部 `ChapterStatusStrip` 向上弹出状态菜单 + 对比度/Token 抽检凭证 | 底部状态菜单完整显示不被滚动容器裁切；无 `#A8A29E`/`#C7BFAF` 低对比文字 | `stage5_SHOT18_V09_bottom_menu_contrast_1024x768.png` |

---

## 八、测试左移文档质疑与待澄清项（供 QA 协调者质询上游 PM / ARCH / UI / OPS）

在通读 5 份定稿基准书（PRD `v1.1.0`、DESIGN `v1.1.0`、UI Spec `v1.1.0`、OPS `v1.0.0`、ARCH RFC `v1.0.0`）并结合基线代码静态检视后，梳理出 **7 项跨文档冲突或未定义状态边界**。其中 **Q-02 / Q-04 / Q-05 / Q-06 已由 PM 在 PRD `v1.1.0` 正式拍板并同步锁定至本矩阵**，剩余 **Q-01 / Q-03 / Q-07** 待 ARCH / PMO / DEV 联调前最终拍板：

| 序号 | 状态 / 严重度 | 涉及上游角色 | 冲突 / 空白现象（附精确基准书位置） | 潜在风险 | 拍板结论 / QA 建议裁定口径 |
| --- | --- | --- | --- | --- | --- |
| **Q-01** | `[待拍板]` · **高** | ARCH / OPS / DEV | **除 PMO 已裁定的 `CHAT_TURN_IN_PROGRESS` 外，ARCH RFC §3.1 与 OPS §4.2 仍有 4 组错误码字符串命名不一致**：<br>1. 变更 `baseUrl` 缺 Key：ARCH `LLM_API_KEY_REQUIRED_FOR_NEW_BASE` vs OPS `LLM_BASE_URL_KEY_REQUIRED`；<br>2. SSRF 拦截：ARCH `LLM_BASE_URL_BLOCKED` vs OPS `LLM_SSRF_BLOCKED`；<br>3. 上传非法扩展名：ARCH `UPLOAD_INVALID_TYPE` vs OPS `UPLOAD_TYPE_INVALID`；<br>4. 禁用本机路径导入：ARCH `IMPORT_PATH_DISABLED` vs OPS `IMPORT_LOCAL_PATH_DISABLED`。<br>另 ARCH §3.1 含 `EXPORT_INVALID_FORMAT` 但缺 `DSH_TIMEOUT`/`INTERNAL_ERROR` 的 JSON 结构定义，OPS §4.2 反之。 | 前端 `writer-agent-api.ts` 若按 OPS 表写 `switch (err.code)` 而后端按 ARCH RFC 返回，将导致 4 类安全/上传报错命中不到人话映射而回退为通用错误。 | **待 ARCH / PMO 拍板**：建议以后端 ARCH RFC §3.1 的 `code` 枚举作为唯一后端契约真相源（同步增补 `DSH_TIMEOUT` / `INTERNAL_ERROR`），前端 `ApiError` 映射表以 ARCH `code` 为键、以 OPS §4.2 人话文案为值。 |
| **Q-02** | **`[已拍板 · PRD v1.1.0]`** · 高 | UI / OPS / PM | 单章 `isDirty` 未保存且自动保存失败（如断网）时，原 UI Spec §6.3（阻断导出）与 OPS `C-18`（允许直接导出本地编辑内容）存在冲突。 | 已消除。 | **已锁定采纳 OPS `C-18`**：单章 `isDirty` 导出先尝试刷盘保存，失败时不静默导旧稿也不死锁阻断，弹出 `ConfirmDialog`（标题 `暂无法同步到本机服务`，正文 `当前修改尚未保存，是否直接导出编辑器里正在写的内容？`，**默认聚焦【取消】**，右按钮【直接导出本地内容】），确认后按一致 UTF-8 与文件名清洗规则前端本地打包 Blob 下载（见 `TC-AC30-03`、`TC-EXP-08`、`TC-OPS-COPY-18`、`TC-E2E-08`）。 |
| **Q-03** | `[待拍板]` · **中** | ARCH / OPS | **环境变量名称跨文档不一致**：<br>- 后台记忆防抖窗口：OPS §5.1 写 `WRITER_MEMORY_DEBOUNCE_SEC`（且要求支持 `-1` 或 `WRITER_ENABLE_AUTO_MEMORY_SYNC=0` 秒级关闭），ARCH RFC §2.5 写 `WRITER_MEMORY_SYNC_DEBOUNCE_SEC` 且未定义 `-1` 关停逻辑；<br>- 上传上限：OPS §5.1 写支持 `WRITER_UPLOAD_MAX_BYTES`，ARCH RFC §4.3 写死常量 `MAX_UPLOAD_BYTES = 10 * 1024 * 1024`。 | 运维/测试按 OPS 文档配置环境变量进行紧急降级或边界压测时可能不生效。 | **待 ARCH / DEV 拍板**：建议研发统一 `WRITER_MEMORY_SYNC_DEBOUNCE_SEC`（兼容读取 `WRITER_MEMORY_DEBOUNCE_SEC` 并支持 `<=0` 关停）与 `WRITER_UPLOAD_MAX_BYTES`（默认 `10485760`）。 |
| **Q-04** | **`[已拍板 · PRD v1.1.0]`** · 中 | UI / OPS / ARCH | PRD / ARCH / UI Spec / OPS 四处存在按钮、状态微标、横幅措辞漂移及「右上角」方位词残留。 | 已消除。 | **已锁定唯一文案基准**：以 `docs/ops/writer-agent-v1.1-ops.md` 的 `C-01 ~ C-25` 与 §4.2 人话映射表作为唯一前端文案基准，并强制断言**前后端均已去除硬编码「右上角」方位词**（见 §6 总则、`TC-AC02-01`、`TC-AC08-02`、`TC-OPS-ERR-01`）。 |
| **Q-05** | **`[已拍板 · PRD v1.1.0]`** · 中 | ARCH / PM | 原 ARCH RFC §3.2 #1 未明确 `POST /api/projects/{projectId}/chapters/generate-stream` 对 `locked` 目标章门禁及 MCP `save_chapter_revision` 返回结构。 | 已消除。 | **已锁定强一致门禁**：`POST /api/projects/{projectId}/chapters/generate-stream` 指定 `targetChapterId` 为 `locked` 时，**必须在开启 `StreamingResponse` 前**直接返回 `HTTP 409 CHAPTER_LOCKED`（`afterChapterId` 新建续写下一章不阻塞）；MCP `save_chapter_revision` 在 `apply_to_chapter=True` 指向 `locked` 章时返回 `{"ok": False, "code": "CHAPTER_LOCKED", "error": "..."}`，`apply_to_chapter=False` 时放行仅写入修订历史快照不改正文（见 `TC-AC10-03`、`TC-AC10-04`、`TC-STAB-05`）。 |
| **Q-06** | **`[已拍板 · PRD v1.1.0]`** · 中 | UI / PM | 原 UI Spec §2.1 未定义 `locked` 章节锁前草稿处理与解锁后陈旧草稿是否弹窗恢复的状态流转。 | 已消除。 | **已锁定「锁前刷盘 + 锁章即清草稿 + 解锁时间戳兜底」**：`isDirty=true` 时切 `locked` 先自动保存（失败则阻断锁定）；锁章成功瞬间立即删除 `writeragent:draft:<projectId>:<chapterId>`；跨标签页解锁进入时仅当 `draft.updatedAt > chapter.updatedAt` 且内容不一致才弹恢复条，否则静默删除陈旧草稿（见 `TC-AC11-01`、`TC-AC11-02`、`TC-STAB-05`）。 |
| **Q-07** | `[待拍板]` · **低** | PM / DEV | **基线排查 P0-1 与 P1-3 / P1-4 / P1-7（逗号/换行）未在 PRD AC-01 ~ AC-32 中独立编号**：<br>P0-1（切章未同步 `workspace.activeChapter` 导致保存串章覆写旧章）、P1-3（角色状态 `camelCase` 与局部更新不擦除）、P1-4（`import-text` 检索召回 >0）、P1-7（`aliases` 逗号被吞）均已纳入本矩阵 `TC-STAB-*` 强制门禁，但未出现在 PRD AC 编号与 ARCH RFC §5.2 白名单细项中。 | 若 WT-1~WT-4 仅对照 AC-01~AC-32 开发，可能遗漏上述 4 项基线缺陷修复。 | **待 PMO / DEV 拍板**：请 QA 协调者与 PMO 同步给 DEV 主管，将 `TC-STAB-01`（P0-1）、`TC-STAB-11`（P1-3）、`TC-STAB-12`（P1-4）、`TC-STAB-14`（P1-7）列为 Stage 3 必改闭环项。 |
