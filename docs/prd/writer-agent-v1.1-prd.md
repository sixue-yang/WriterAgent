# WriterAgent v1.1 一期产品需求文档（PRD）与三期演进路线图

| 文档属性 | 内容 |
| --- | --- |
| **文档版本** | `v1.1.0`（Stage 3 测试左移裁定定稿） |
| **创建日期** | 2026-12-25 |
| **责任人** | 资深产品经理（`bot:资深产品经理PM-AGY-DEV`） |
| **目标项目** | `C:\Project\WriterAgent`（仓库：`sixue-yang/WriterAgent`，基准提交：`main @ 70a977f`） |
| **产品最高定位** | **作者个人的 AI 小说生成助手**（本地隐私优先 · 对标「现象级产品」标准持续打磨） |
| **关联追踪** | PMO 审查总卡 `item:1` / Stage 1 派单 `item:2` / PM PRD 卡 `item:5` |

---

## 一、背景、产品愿景与三期演进路线图总览

### 1.1 背景与核心用户痛点

WriterAgent v1 已具备差异化骨架：支持纯 MCP（22 工具）与 Warm Paper 双栏可视化工作台两种形态，跑通了「书架开书 → 五步触发式共创 → 样章风格包（FTS5 `trigram` 节奏指纹）→ 0-Token 去 AI 味体检」主线。

但经过全员 7 个专业角色（产品、UI、运营、架构、研发、代码审查、小说总编主编）对基准版本 `main @ 70a977f` 的只读深审，当前版本距离「独立中文网文作者可放心日更托付的现象级个人助手」存在致命信任缺口：

1. **配置脑裂与静默假 AI**：页面「模型与 API」配置仅接入左侧 DSH 聊天，编辑器内摘要、一致性、诊断、融合、风格宪法提炼仍读旧配置并静默降级为 `[stub-llm]`；另有 3 处代码 100% 必崩却被 `except Exception: pass` 静默吞错。
2. **丢稿、串文与毁稿风险**：编辑器无自动保存与脏状态拦截、改标题必报 422、有字章切空章残留上章正文、网文常见 `<系统提示>` 尖括号被吞且单换行糊团、定稿锁（`locked`）前端可随意覆盖、危险删除弹窗默认焦点在红色确认键上回车即删书。
3. **长对话失忆与数据破坏**：聊天历史按 `ASC LIMIT 80` 加载导致超 40 轮刷新吞掉最新消息；保存正文同步触发记忆提取，不仅阻塞卡顿，更会在异常/Stub 降级时用空数据覆写或清空 DSH 刚写好的高质量摘要与伏笔事件。
4. **本地运行安全与稳定性隐患**：DSH 动态 YAML Patch 存在注入风险、`/api/llm/models` 存在 SSRF 与跨源复用已存密钥外泄风险、`import-file-path` 可读取本机任意路径、上传接口无大小上限可致 OOM、DSH 子进程缺少互斥锁与超时清理、存在跨项目 IDOR 越权与 SQLite 跨线程并发隐患。
5. **交付闭环断裂**：首页承诺“支持随时导出”，但全站无导出入口，作者写完无法将正文直接带去连载平台发稿。

### 1.2 成功衡量指标（v1.1 退出门槛）

| 指标维度 | 验收量化目标 |
| --- | --- |
| **止血与信任底线** | 全员汇总的 P0 / `[BLOCKER]` 级缺陷清零率 **100%**；静默吞错 `except Exception: pass` 关键链路清零率 **100%** |
| **防丢稿与数据安全** | 模拟切章、切 Tab、关页、断网保存、改标题、锁章编辑、停止生成、超 40 轮对话刷新场景下，丢稿/串文/吞消息事件 **= 0** |
| **配置一致性** | 仅通过页面「模型与 API」配置 Key（清空 `.env`），全站 7 类 AI 能力（聊天/摘要/一致性/问设定库/诊断/融合/风格宪法提炼）100% 命中同一实时配置且热生效，未配 Key 时 100% 明确拦截引导 |
| **基础交付闭环** | 单章导出与整书导出（`.txt` / `.md`）在空书、空章、分卷、未分卷、含特殊字符书名场景下成功率 **100%** |
| **自动化验证** | 后端 `pytest` 新增覆盖全部 P0 修复与安全边界回归测试且 **100% 通过**；前端 `npm run typecheck` **0 Error**；QA 逐条核验 `AC-01 ~ AC-32` 全绿 |

### 1.3 三期产品演进路线图总览（M1 / M2 / M3）

| 阶段 | 版本代号 | 阶段定位 | 核心交付范围 | 退出门槛 |
| --- | --- | --- | --- | --- |
| **一期（本期 PRD）** | **v1.1** | **止血与信任底线** | 统一模型配置真相源与 3 处必崩清零；编辑器防丢稿/防串文/真定稿锁；保存与记忆提取异步解耦与对话分页；安全边界（防注入/SSRF/OOM/IDOR/子进程/SQLite）加固；最小可用单章与整书 TXT/MD 导出；危险弹窗默认焦点与关系图谱空态修复 | 全部 P0 / `[BLOCKER]` 清零，作者敢于日常连载不丢稿、写完能带走 |
| **二期（规划锚定）** | **v1.2** | **核心护城河** | 百章防吃设定动态记忆引擎（分层压缩、时间线/人物状态/势力冲突自动校验）；段落级内联 Diff 共创闭环（精修/去 AI 味一键对比接受或拒绝，收口重叠入口）；伏笔看板与人物关系图谱全量可视化编辑 + `foreshadows`/`foreshadowing_events` 双表合一；卷纲直达与章节拖拽归卷；旧稿批量导入智能分章；多会话切换与管理 | 50~100 章长篇连载一致性显著提升，设定/关系/伏笔/正文双向闭环打通 |
| **三期（规划锚定）** | **v1.3** | **现象级体验跃迁** | 网文创作参数控制面（视角/节奏/爽点密度/单章字数目标/情绪曲线）；主编级审稿单与多维度评分体检；`DESIGN.md` 暗色护眼模式与桌面/窄屏响应式打磨；全站错误提示“去技术黑话”重构；本地匿名使用统计与 Feature Flag 开关体系 | 形成强口碑传播的个人长篇网文创作首选桌面/Web 工作台 |

---

## 二、一期（v1.1）范围界定

### 2.1 必做范围（P0 — 缺一不可）

| 模块编号 | 模块名称 | 核心交付内容 |
| --- | --- | --- |
| **M1-1** | **统一模型配置真相源与必崩链路清零** | 动态读取 `llm_settings.json` 热生效；废除静态 `@lru_cache` LLM 脑裂；修复 `style_service.py` / `knowledge/store.py` / `workspace_service.py` 3 处必崩；未配 Key 时明确报错与直达配置引导，彻底杜绝静默 `[stub-llm]` |
| **M1-2** | **编辑器防丢稿、防毁稿与定稿真锁定** | 修改标题 422、切空章残留上章正文、尖括号吞字/单换行糊团/DOM XSS；补齐 `isDirty`、防抖自动保存、本地草稿恢复、`Ctrl/Cmd+S`、离开防丢拦截、切 Tab 保活；落地前后端 `locked` 409 真锁定与显式解锁；修角色卡深层字段失焦、划词请求风暴、切项目 SSE 串态、停止生成丢片段；危险弹窗默认焦点改为「取消」（含清 Key 二次确认） |
| **M1-3** | **保存与记忆提取异步解耦 & 对话分页** | 章节保存与后台记忆提取彻底异步防抖解耦、记录任务状态与失败日志、严禁异常/Stub 覆写或清空已有高质量摘要/伏笔；修复 `list_messages` 改为最新 N 条 + 向上分页加载历史 |
| **M1-4** | **安全边界与底层稳定性加固** | DSH YAML Patch 防注入与安全替换；`/mcp` 固定走 loopback / 显式配置；`/api/llm/models` 防 SSRF、变更 `baseUrl` 不复用旧 Key、禁跨源重定向、密钥全脱敏与文件权限收紧；下线/沙箱化 `import-file-path`；上传流式限额 ≤10MB + UUID 临时文件；DSH 子进程互斥锁/stderr 并发 drain/超时强杀防僵尸/环境变量清理；修跨项目 IDOR 与 `delete_project` 跨三库及 `dsh/` 清理；统一 SQLite 线程安全 + WAL + `busy_timeout`；MCP 强校验枚举；修关系图谱空态永久空白与 rAF 空转 |
| **M1-5** | **最小可用单章与整书导出（TXT / MD）** | 彻底兑现首页“支持随时导出”承诺：支持按卷/章序导出整书（`.txt` / `.md`）及编辑器内导出当前单章（`.txt` / `.md`），含空书/空章/非法文件名兜底 |

### 2.2 选做范围（P1 — 仅在 P0 全绿且不延误排期时纳入）

1. **停止生成片段一键追加到当前章节**：在被用户中断的 AI 回复气泡下方，除「复制」外提供一个「追加到当前章末尾」快捷按钮（锁定章节禁用）。
2. **导出可选开关**：整书导出弹窗中提供「包含卷标题」「跳过空白章节」两个轻量勾选框（默认均勾选）。

### 2.3 本期明确不做（Out of Scope — 严禁需求蔓延）

以下内容明确归属后续版本或永久不在产品边界内，**v1.1 研发阶段严禁私自扩展**：

- ❌ 百章动态记忆图谱重构、时间线冲突自动推理引擎（归属 **v1.2**）
- ❌ 编辑器内联段落级 Diff 高亮视图与划词/抽屉多引擎入口合并重构（归属 **v1.2**）
- ❌ 伏笔看板可视化编辑表单、人物关系图谱手动连线编辑、`foreshadows` 与 `foreshadowing_events` 双表结构合并（归属 **v1.2**）
- ❌ 章节拖拽归卷、写作页「卷纲」Tab 直达重构、旧稿 TXT/DOCX 批量导入与智能拆章（归属 **v1.2**）
- ❌ 多会话列表创建/切换/重命名（归属 **v1.2**；本期仅修复单会话历史吞消息与重置提示）
- ❌ 网文参数控制面、主编审稿单、暗色护眼主题与移动端响应式改造（归属 **v1.3**）
- ❌ 多人实时协同编辑、云端账号体系、第三方网文平台（起点/番茄/晋江等）自动发稿对接（永久不做）
- ❌ `.docx` / `.epub` 复杂排版导出与富文本插图/表格（v1.1 仅交付 `.txt` / `.md` 纯文本导出）

---

## 三、核心流程与异常分支

### 3.1 M1-1：统一模型配置真相源与必崩链路清零

#### 主流程
1. 作者在书架顶栏、工作室「更多 → 模型与 API 设置」或对话顶栏点击模型徽标，打开配置面板并保存服务商、协议、Base URL、API Key、模型 ID。
2. 后端 `LlmSettingsService` 原子写入 `<runtime_root>/llm_settings.json` 并递增内存配置版本号（或文件 mtime 校验）。
3. 后端所有 LLM 调用方（`DshRunner`、章节摘要、一致性检查、问设定库、段落诊断、融合修订、大纲/续写、风格包声音宪法 LLM 提炼）统一通过动态工厂读取当前生效配置，**无需重启后端即可在下一请求立即生效**。
4. 同步修复 3 处代码级必崩点：
   - `style_service.py`：移除 `BaseLLMClient.chat()` 不支持的 `response_format="json"` 传参，改读 `LLMResponse.text`（而非不存在的 `resp.content`），在 prompt 中约束 JSON 输出并做健壮解析，失败时记录 warning 日志并降级为确定性规则宪法（不中断风格提取）。
   - `knowledge/store.py`：修正 `upsert_character_state` 调用参数顺序与函数签名一致，确保写后提取的角色状态变化真实落表。
   - `workspace_service.py`：`get_story_asset` 中 `loads(sd_raw, {})` 补全必需的 `fallback` 参数，确保 `structured_data` 正常反序列化而非每次抛 `TypeError` 返回 `{}`。

#### 异常分支
- **未配置 API Key（非本地免密模型且非测试模式 `WRITER_AGENT_LLM_MODE=stub`）**：
  - 严禁静默降级为 `StubLLMClient` 输出 `[stub-llm]` 伪内容。
  - 后端非对话 AI 接口统一返回 `HTTP 400`（错误码 `LLM_NOT_CONFIGURED`，消息：`「尚未配置模型 API Key，请先点击右上角“模型与 API”完成配置。」`）。
  - 前端捕获后弹 Toast 并提供一键打开「模型与 API」配置弹窗的入口。
- **测试环境（`WRITER_AGENT_LLM_MODE=stub`）**：显式保留 `StubLLMClient` 仅用于自动化测试，前端非测试环境绝不触发。
- **配置保存后 Key 失效 / 401 / 超时 / 断网**：返回可读中文错误信息（脱敏后不含任何 Key 明文），并记录后端错误日志，禁止 `except Exception: pass` 静默吞错。
- **协议不兼容非对话接口（如选择 `google-generative-ai` 或 `anthropic-messages`）**：动态工厂必须按协议路由到对应客户端或 OpenAI 兼容适配层；若某协议暂不支持直连非对话工具，后端返回明确 `400`（错误码 `LLM_PROTOCOL_UNSUPPORTED`）而非静默降级 Stub。

---

### 3.2 M1-2：编辑器防丢稿、防毁稿与定稿真锁定

#### 主流程 A：文本保真渲染与标题保存
1. **文本安全渲染**：彻底重构 `ChapterEditorClient.tsx` 中的 `textToHtml` / `htmlToText`：
   - 所有用户输入与后端读取的正文在转换为编辑器 HTML 前必须执行严格 HTML 实体转义（`&`、`<`、`>`、`"`、`'`），彻底杜绝 DOM XSS 及 `<系统提示>`、`<<技能>>`、`a < b` 被吞。
   - 兼容中文网文高频使用的**单换行分段**与双换行分段：每个非空行转为独立 `<p>` 段落，保留空行结构，读写往返（`text → html → text`）不丢失尖括号、不把单换行糊成一整段。
2. **章节切换无串文**：
   - 修复 `useEffect` 对 `if (!chapterContent) return` 的错误短路判断：切换 `activeChapter.id` 时，**无论目标章节正文为空字符串还是非空**，均强制同步编辑器内容为空或对应正文，并重置 `wordCount`、`isDirty=false`、`saveState='已保存'`。
3. **改标题独立生效**：
   - 后端 `ChapterUpdateRequest.content` 改为可选字段 `str | None = None`；仅传 `{ title }` 时后端只更新标题与 `updated_at`，不覆盖正文、不触发 422。

#### 主流程 B：自动保存、本地防丢与离开拦截
1. **脏状态追踪（`isDirty`）**：编辑器正文发生真实文本变更时立即将 `isDirty` 置为 `true`，状态栏显示「有未保存修改」。
2. **双层防丢机制**：
   - **本地草稿层（500ms 防抖）**：正文变更后 500ms 写入 `localStorage`（Key 规范：`writeragent:draft:<projectId>:<chapterId>`，含 `content`、`updatedAt`、`baseChapterUpdatedAt`）。服务端保存成功后立即清除该本地草稿。
   - **服务端自动保存层（2000ms 防抖）**：停止输入 2000ms 后自动调用 `PATCH /api/projects/{projectId}/chapters/{chapterId}`（前提：章节未 `locked` 且当前不在保存中）。
   - **快捷键保存**：编辑器聚焦或页面内按 `Ctrl+S`（macOS `Cmd+S`）阻止浏览器默认保存弹窗，立即触发一次保存。
3. **草稿恢复流程**：打开某章节时，若存在本地草稿且其 `content` 与服务端当前正文不一致且 `updatedAt` 晚于服务端 `updatedAt`（或上次保存失败残留），在编辑器顶部展示柔和黄色恢复条：「检测到上次未同步的本地草稿（时间）」，提供【恢复本地草稿】与【丢弃草稿】两个操作。
4. **切章 / 切 Tab / 关闭页面防丢保护**：
   - **切顶栏 Tab（总览/设定/写作）或切写作子 Tab（正文/章纲/卷纲/总纲）**：若当前有未保存修改，优先静默触发立即保存；若保存中或保存失败，弹窗二次确认「当前章节仍有未保存修改，确认离开？【继续编辑】【放弃修改并离开】」。
   - **切换章节**：先自动 flush 保存当前章，保存成功后再切换；若保存失败（如断网），阻断切换并弹 Toast 提示已暂存本地，询问是否仍要切换。
   - **关闭/刷新浏览器标签页**：`isDirty === true` 时注册 `beforeunload` 拦截提示。

#### 主流程 C：定稿真锁定（`locked`）闭环
1. **后端强门禁**：
   - `PATCH /api/projects/{projectId}/chapters/{chapterId}`：若章节当前状态为 `locked`，且本次请求试图修改 `content` 或 `title`（且未同时将 `status` 改为非 `locked`），后端**必须拒绝并返回 `HTTP 409 Conflict`**（错误码 `CHAPTER_LOCKED`，消息：`「当前章节已锁定定稿，请先解锁后再修改正文或标题。」`）。
   - 若请求仅变更 `status`（例如从 `locked` 改为 `revised` / `draft`），后端放行解锁。
   - **全写入入口一致拦截（含流式生成与 MCP 修订）**：
     - `DELETE /api/projects/{projectId}/chapters/{chapterId}` 目标为 `locked` 时返回 `HTTP 409 CHAPTER_LOCKED`；
     - `POST /api/projects/{projectId}/chapters/generate` 与 **`POST /api/projects/{projectId}/chapters/generate-stream`** 若指定了 `targetChapterId` 且目标章为 `locked`，**必须在开启 `StreamingResponse` 之前直接拒绝并返回 `HTTP 409 CHAPTER_LOCKED`**（若为 `afterChapterId` 之后新建续写下一章而非覆盖已锁章节，则不受前章锁定阻塞）；
     - MCP `save_chapter_draft` 与 `save_chapter_revision(apply_to_chapter=True)` 指向 `locked` 章节时，统一拒绝写回并返回结构化错误 `{"ok": False, "code": "CHAPTER_LOCKED", "error": "..."}`；MCP `save_chapter_revision(apply_to_chapter=False)` 允许放行，仅在修订历史表留存非破坏性建议快照而不改动正文。
2. **前端真只读、即时状态同步与本地草稿清理**：
   - 当 `activeChapter.status === 'locked'` 时，Tiptap 编辑器设置 `editable = false`，标题不可内联编辑，自动保存暂停，「保存」「续写本章」「划词精修/去AI味/一键融合」按钮置灰禁用，编辑器顶部展示锁定提示条（文案以 OPS `C-06` 为唯一基准）并附【解锁章节】按钮。
   - 点击编辑器顶栏状态下拉框切换状态（`draft`/`reviewing`/`revised`/`locked`）时，**立即调用 `PATCH /status` 持久化**（与左侧目录树语义一致）；若由 `locked` 切为其他状态即完成解锁，弹 Toast（OPS `C-07`）。
   - **锁章与本地草稿生命周期（防陈旧草稿回滚定稿）**：
     - 当章节处于 `dirty`（有未保存修改）状态且用户点击切换为 `locked` 时，前端先自动保存一次；保存成功后再执行锁定，若保存失败则阻断锁定并提示「请先保存当前修改后再锁定定稿」。
     - 章节成功变更为 `locked` 的瞬间，前端**立即清除该章节对应的 `localStorage` 本地草稿键**（`writeragent:draft:<projectId>:<chapterId>`）。
     - 跨标签页兜底：后续解锁重新进入该章时，仅当存在本地草稿且 `draft.updatedAt > chapter.updatedAt` 且内容与服务端不一致时才弹出草稿恢复条；早于或等于定稿时间的旧草稿一律静默删除。

#### 主流程 D：高频交互 Bug 修复与防误删
1. **角色卡深层字段不失焦（`CharacterEditDrawer.tsx`）**：修复字段在 `filledDeep` 与 `emptyDeep` 之间动态迁移导致 `<input>` 卸载失焦的问题——所有深层字段固定在稳定分组/稳定 DOM 位置渲染（折叠开关仅控制整个「深层设定」区显隐，或按加载快照固定已填/未填分区直至下次保存或切换角色），输入任意字符均保持焦点不抖动。
2. **划词请求防抖**：`ChapterEditorClient.tsx` 中 `onSelectionUpdate` 更新上下文选区增加 **300ms 防抖**，且仅在选中非空文本或从有选区清空时触发一次 `persistContext`，彻底消除拖拽选字期间高频触发 `PATCH /api/workspace/context` 请求风暴。
3. **切项目/卸载取消 SSE**：`ContextChatPanel.tsx` 在 `projectId` 变化或组件卸载时，必须调用 `abortRef.current?.abort()` 中断正在进行的 SSE 流并清理 `streamingText`/`liveSteps`/`optimisticUser`/`isStreaming`，彻底杜绝 A 项目的流式结果串写到 B 项目工作区。
4. **停止生成保留草稿片段**：用户点击「停止生成」且 `streamingText.trim()` 非空时，**严禁清空已生成文本**——前端将该片段固化为一条带「已中断」标识的助手消息（或保留在可复制/可保存的临时卡片中，带【复制全文】按钮；不自动覆写服务端正式正文，若用户刷新前希望留存可一键复制），若 `streamingText` 为空则干净收起加载态。
5. **危险操作弹窗默认焦点防误删**：
   - `ConfirmProvider`（`confirm-dialog.tsx`）：当 `options.danger === true` 时，弹窗打开后默认将键盘焦点置于【取消】按钮而非红色危险确认按钮，避免回车误删整本书/章节/设定/风格包。
   - `ModelApiSettingsPanel.tsx` 点击「清除已存 Key」前，必须先通过 `useConfirmDanger` 弹出二次确认（「清除已保存的 API Key？」「清除后页面将不再保存此 Key；若本机未配置环境变量，AI 功能将暂停直到重新填写。」）。

---

### 3.3 M1-3：保存与记忆提取异步解耦 & 对话历史分页

#### 主流程 A：章节保存与记忆提取异步解耦
1. `PATCH /api/projects/{projectId}/chapters/{chapterId}` 与 `POST /api/projects/{projectId}/chapters` 仅负责校验与事务落库章节正文，**响应耗时目标 ≤ 150ms**，彻底移除在 HTTP 同步请求中调用 `asyncio.run(knowledge_store().extract_and_update(...))` 的阻塞逻辑。
2. 章节正文保存成功后，后端向项目/章节级**后台异步防抖队列**投递记忆提取任务（同一章节 10 秒内连续保存自动合并为最新一次任务，避免自动保存高频重复调用 LLM 烧 Token）。
3. **防覆盖保护规则（硬约束）**：
   - 若当前 LLM 未配置、处于 Stub 模式、或本次提取发生网络/解析异常，后台任务必须记录结构化错误日志与状态（`failed` / `skipped_unconfigured`），**严禁写入空摘要，更严禁执行 `DELETE` 清空已有的 `chapter_summaries` 与 `foreshadowing_events`**。
   - 若 DSH 刚通过 `sync_chapter_memory` 写入了更新时间戳更新的摘要/伏笔，且章节正文未发生新变更，后台任务不得用旧版本或低质量结果倒灌覆写。
4. 对外暴露轻量化查询状态（如在章节摘要抽屉或章节元数据中反映 `memorySyncStatus: idle | pending | syncing | synced | failed`），失败时可由用户点击「重新生成」手动重试。

#### 主流程 B：对话历史分页修复
1. `WorkspaceService.list_messages` 彻底废除 `ORDER BY created_at ASC LIMIT 80`。
2. 改为支持游标/偏移分页：默认返回**最新 50 条消息**（SQL 按 `created_at DESC, rowid DESC LIMIT :limit` 取出后再正序返回前端），同时返回 `hasMoreMessages: boolean` 与最早一条消息的游标 `beforeId` / `beforeCreatedAt`。
3. 新增分页拉取端点 `GET /api/chat/messages?projectId=...&conversationId=...&before=...&limit=50`。
4. 前端消息列表顶部在 `hasMoreMessages === true` 时显示「加载更早的对话」按钮（或滚动至顶部按需加载），拉取后保持当前阅读滚动位置不跳动。

---

### 3.4 M1-4：安全边界与底层稳定性加固（REV `[BLOCKER]` + ARCH P0 全清零）

#### 1. DSH 动态 YAML Patch 安全防注入与 `/mcp` 固定 Loopback
- **YAML 渲染安全**：`dsh_runner.py` 构造运行时 Patch 配置时，严禁字符串拼接或非安全正则反向引用替换（杜绝 `!!js/function` 等 YAML 标签注入及 `\1`/`\g` 触发 `re.error`）；必须对 `protocol`、`preset` 执行严格白名单校验，使用 `yaml.safe_dump`（或已验证安全的纯数据结构序列化）输出配置，所有用户可控字符串均按纯标量安全转义；正则替换改用函数式 `lambda _m: safe_val`。
- **内部回调隔离**：`routers/chat.py` 传给 DSH 的 `mcp_url` **严禁从 HTTP `Host` / `http_request.base_url` 信任推导**；固定使用环境变量 `WRITER_MCP_URL`（仅允许 loopback 地址或显式白名单）或服务端启动绑定的本机 loopback `http://127.0.0.1:<port>/mcp`。

#### 2. `/api/llm/models` 防 SSRF 与密钥零外泄
- **防跨源密钥外泄**：前端在「模型与 API」中修改了 `baseUrl`（与当前已保存 `baseUrl` 的 `scheme + host + port` 不一致）而未新填 `apiKey` 时，后端 `POST /api/llm/models` **严禁回退复用已保存的旧 Key 或本机环境变量 Key**，直接返回 `HTTP 400`（`「已更改接口地址，请填写该地址对应的 API Key 后再拉取模型列表。」`）。
- **防 SSRF 与重定向劫持**：
  - `baseUrl` 仅允许 `http://` 或 `https://` 协议；
  - 禁止访问云元数据及链路本地危险地址（如 `169.254.169.254`、`0.0.0.0`、IPv6 链路本地等），仅 `ollama`/`custom` 明确指向本机常见模型端口时允许 loopback，且对所有远程拉取请求**关闭自动跨源重定向（`follow_redirects=False`）**；
  - 错误日志与接口报错执行全量密钥脱敏（覆盖 `sk-`、`AIza`、`x-api-key`、Bearer Token 及任意用户传入的 `apiKey` 原文）；
  - `<runtime_root>/llm_settings.json` 写入时在类 Unix 系统收紧权限为 `0600`（Windows 保持当前用户目录隔离并在日志中零明文打印）。

#### 3. 文件导入与上传安全限额
- **`import-file-path` 处理**：默认**下线禁用** `POST /api/materials/import-file-path`（返回 `HTTP 403`：`「出于安全考虑，本机任意路径导入已停用，请使用“上传文件”或“粘贴文本”导入素材。」`），同步在前端 `MaterialImportClient.tsx` 移除「本机路径」导入 Tab；如未来需要本机目录同步，仅在显式配置白名单环境变量 `WRITER_IMPORT_ALLOWED_DIR` 并严格校验 `Path.resolve().is_relative_to(...)` 时方可启用。
- **上传流式限额与防覆写竞态**：所有文件上传端点（`/api/materials/upload`、`/api/styles/extract-upload`）必须：
  - 校验扩展名白名单（素材库仅 `.json`；风格包仅 `.txt` / `.md`）；
  - 采用**流式分块读取**，累计超过 **10 MB（10 * 1024 * 1024 字节）** 立即中止读取、删除临时文件并返回 `HTTP 413 Payload Too Large`（`「文件大小超过 10MB 上限，请拆分后重新上传。」`）；
  - 临时文件统一使用 `uuid4().hex` 命名并放在 `try ... finally` 中确保清理，彻底消除并发上传同名覆写竞态与磁盘残留。

#### 4. DSH 子进程可靠性加固
- **会话级互斥锁**：同一 `(project_id, conversation_id)` 严禁并发拉起多个 DSH 子进程；并发到达时返回 `HTTP 409 Conflict`（`「当前对话正在生成中，请等待本轮完成或点击停止后再发送。」`）。
- **防管道死锁**：并发异步 drain `stderr`（独立后台 task 持续读取有限环形缓冲），杜绝 `stderr` 超过 64KB 导致子进程与父进程互相卡死。
- **双重超时与防僵尸进程**：增加单轮空闲超时（默认 120s 无任何事件输出）与单轮总超时（默认 300s，支持环境变量覆盖）；超时、客户端断开（SSE cancel）或异常退出时，先 `terminate()`，等待 3s 未退出则 `kill()`，并**始终执行 `await proc.wait()`** 回收进程，杜绝僵尸进程残留。
- **子进程环境变量最小化**：启动 DSH 子进程时构造干净的环境白名单，清理宿主机无关敏感变量与非目标模型厂商的 `*_API_KEY` / `*_TOKEN` / `*_SECRET` 前缀变量，仅注入当前所选服务商必需的凭据。

#### 5. 数据隔离（防 IDOR）、级联清理、SQLite 并发与枚举校验
- **修复跨项目越权（IDOR）**：
  - `WorkspaceService._hier_upsert` 更新记录时，查询与 `UPDATE` 条件必须同时带 `WHERE {id_col} = ? AND project_id = ?`，若目标 `id` 属于其他项目则拒绝返回 `404` / `403`，严禁覆盖或迁移他项目数据。
  - 所有按资源 ID 读取/更新/删除的单条接口（角色、关系、卷、章纲、伏笔、资产、章节、摘要等）必须同时校验 `project_id` 归属。
- **项目级联删除完整清理**：`delete_project(project_id)` 必须依次清理：
  1. `workspace.db` 内该项目全部关联表记录；
  2. `materials.db` 中该项目的关联映射与项目私有库绑定；
  3. `styles.db` 中 `project_style_bindings` 的绑定记录；
  4. `<runtime_root>/dsh/<safe_project_id>/` 运行目录（校验路径严格位于 `dsh_root` 内部后删除）。
- **统一 SQLite 并发基座**：`workspace.db`、`materials.db`、`styles.db` 三个库统一开启 `PRAGMA journal_mode=WAL`、`PRAGMA busy_timeout=5000`、`PRAGMA foreign_keys=ON`，所有读写操作统一在线程安全锁或每请求/连接池上下文中执行，消除 FastAPI 线程池下跨线程共享单连接引发的 `sqlite3.ProgrammingError` / `database is locked`。
- **MCP 写入枚举强校验**：`mcp/server.py` 中 `upsert_character`（`story_role`）、`upsert_foreshadow`（`layer`/`status`）、`save_chapter_draft`（`status`）、`upsert_story_spec`（`asset_type`）对枚举参数执行严格校验（含常见同义词规范化映射，非法值直接返回结构化错误 `{ok: false, error: "允许取值: ..."}`），严禁将非法枚举写入数据库导致后续 Pydantic 序列化 `GET /api/workspace` 永久 500。

#### 6. 关系图谱空态恢复与渲染节能
- 修复 `RelationsGraphPanel.tsx`：当项目初始角色数为 0（空态隐藏 `<canvas>`）后，通过 AI 或设定树新增角色时，`<canvas>` 挂载后必须正确重新初始化尺寸与绘制循环，严禁永久空白。
- 修复 `requestAnimationFrame` 永不停机问题：力导向物理模拟在系统动能低于阈值（所有节点速度趋近于 0 且未处于拖拽态）后**自动停止 rAF 循环**，仅在用户拖拽节点、窗口 resize 或数据刷新时重新唤醒，消除静置页面 CPU/GPU 持续高占用。

---

### 3.5 M1-5：最小可用单章与整书导出（TXT / Markdown）

#### 产品决策说明
书架底部已公开承诺「支持随时导出」，且「写完能带走发稿」是作者个人小说助手的底线信任闭环。本期将**最小可用单章与整书导出（`.txt` / `.md`）**纳入 P0，不拖延至二期。

#### 主流程
1. **整书导出入口**：
   - 书架卡片操作区增加「导出」图标按钮（hover/常驻清晰可达，阻止冒泡不误进工作台）；
   - 工作室内顶栏「更多（`...`）」菜单增加「导出整书」选项。
   - 点击后弹出轻量导出弹窗：选择格式（`纯文本 (.txt)` / `Markdown (.md)`，默认 `.txt`），展示章节数与总字数预览，点击【下载文件】触发浏览器原生文件下载。
2. **单章导出入口**：
   - 编辑器顶栏（保存按钮旁或工具栏）提供「导出本章」动作，点击下拉选择 `导出为 .txt` / `导出为 .md`。
3. **导出内容格式规范**：
   - **编码**：统一 `UTF-8`（无 BOM），行尾统一 `\n`（后端 HTTP 响应头 `Content-Type: text/plain; charset=utf-8` 或 `text/markdown; charset=utf-8`，附 RFC 5987 编码 `Content-Disposition: attachment; filename*=UTF-8''...` 避免中文文件名乱码）。
   - **章节排序**：优先按分卷 `volume_order ASC` 分组输出卷内章节（按 `chapter_order ASC`），未分卷章节按 `chapter_order ASC` 附于末尾（若全书无分卷则直接按 `chapter_order ASC` 输出）。
   - **TXT 格式**：首行书名（`《书名》`）+ 题材/简介（如有）→ 空两行 → 分卷标题（如有，`第 X 卷 卷名`）→ 每章标题 + 空一行 + 正文段落 + 章节间空两行。
   - **Markdown 格式**：`# 书名` → `> 故事核`（如有）→ `## 第 X 卷 卷名`（如有）→ `### 章节标题` → 正文段落。

#### 异常分支
- **空书（0 章节）**：点击导出整书时，导出弹窗显示提示「本书暂无章节可导出」，【下载文件】按钮置灰禁用；直接调用导出 API 返回 `HTTP 400`（`「当前作品暂无章节，无法导出。」`）。
- **空章导出**：单章导出允许导出空章（仅包含标题），并弹轻量提示「当前章节正文为空，已仅导出标题」；整书导出中遇到空白章默认保留标题或按可选开关跳过（不报错中断）。
- **未保存修改时导出单章（最终裁定：采纳 OPS `C-18`）**：若当前编辑器 `isDirty === true`，点击导出单章前先自动尝试静默刷盘保存，保存成功后再调用服务端接口下载；若保存失败（如断网或服务端暂不可用），**严禁静默导出服务端旧稿，也不得死锁阻断作者带走最新稿件**——弹出标准 `ConfirmDialog`（文案严格遵循 OPS `C-18`：标题「暂无法同步到本机服务」、正文「当前修改尚未保存，是否直接导出编辑器里正在写的内容？」、按钮【取消】（默认焦点）/【直接导出本地内容】），用户确认后前端按同等 UTF-8 排版与文件名清洗规则直接打包本地编辑器正文为 `.txt` / `.md` Blob 下载。
- **特殊字符书名/章名**：文件名自动清洗 Windows/macOS 非法字符（`\ / : * ? " < > |` 替换为 `_`），长度截断至 80 字符内，清洗后为空则回退为 `untitled-novel`。

---

## 四、交互细节、状态流转与字段规则

### 4.1 编辑器保存状态机

| 状态 | 触发条件 | 顶栏显示文案 | 视觉标识 | 按钮状态 |
| --- | --- | --- | --- | --- |
| `saved` | 加载完成或保存成功 | `已保存`（hover 显示具体保存时间） | 绿色圆点 | 保存按钮可用（次级态）或显示已保存 |
| `dirty` | 编辑器内容与服务端不一致 | `未保存` | 琥珀色圆点 | 保存按钮高亮可用；启动 500ms 本地暂存 + 2000ms 自动保存 |
| `saving` | 正在请求 `PATCH /chapters/{id}` | `保存中…` | 旋转 Loader | 保存按钮禁用防重复提交 |
| `error` | 保存失败（断网/500/409） | `保存失败 · 已暂存本地` | 红色圆点 | 保存按钮变为「重试保存」（409 锁章除外，409 提示先解锁） |
| `locked` | 章节状态为 `locked` | `已定稿锁定` | 紫色锁图标 | 编辑器只读；保存/续写/精修禁用；显示【解锁章节】按钮 |

### 4.2 章节状态流转与权限矩阵

| 章节状态 | 手动改正文/标题 | 自动保存 | AI 写回正文 (`save_chapter_draft` / `apply_to_chapter=True`) | 留存修订稿 (`apply_to_chapter=False`) | 0-Token 体检 / 导出 | 删除章节 |
| --- | --- | --- | --- | --- | --- | --- |
| `draft`（草稿） | ✅ 允许 | ✅ 开启 | ✅ 允许 | ✅ 允许 | ✅ 允许 | ✅ 允许（危险确认，默认取消） |
| `reviewing`（审阅中） | ✅ 允许 | ✅ 开启 | ✅ 允许 | ✅ 允许 | ✅ 允许 | ✅ 允许（危险确认，默认取消） |
| `revised`（已修订） | ✅ 允许 | ✅ 开启 | ✅ 允许 | ✅ 允许 | ✅ 允许 | ✅ 允许（危险确认，默认取消） |
| `locked`（已锁定） | ❌ 禁止（前端只读 + 后端 409） | ❌ 暂停 | ❌ 禁止（后端 409 / MCP 拒绝） | ✅ 允许 | ✅ 允许 | ❌ 需先解锁后方可删除 |

### 4.3 关键字段校验规则与枚举白名单

| 字段 / 参数 | 校验规则 | 超限 / 非法处理 |
| --- | --- | --- |
| **章节标题**（`title`） | 非空（trim 后 `1 ~ 120` 字符）；允许仅传 `title` 局部更新 | 为空时恢复原标题并提示「章节标题不能为空」；超 120 字截断或报 `422` |
| **上传文件大小** | 严格流式计数 `<= 10 MB`（`10,485,760` 字节） | 立即中止并返回 `413`：「文件大小超过 10MB 上限，请拆分后重新上传。」 |
| **上传文件类型** | 语料库仅 `.json`；风格包仅 `.txt` / `.md` | 返回 `400`：「仅支持上传 .json（或 .txt/.md）格式文件。」 |
| **模型协议**（`protocol`） | 白名单：`deepseek-official`、`openai-completions`、`anthropic-messages`、`google-generative-ai` | 返回 `400`：「不支持的接口协议。」 |
| **模型 `baseUrl`** | 仅 `http://` 或 `https://`；禁止 `169.254.169.254`、`0.0.0.0` 及链路本地地址 | 返回 `400`：「接口地址格式无效或命中安全拦截规则。」 |
| **MCP `story_role`** | 白名单：`protagonist`、`antagonist`、`deuteragonist`、`supporting`、`minor` | 返回 `{ok: false, error: "..."}` 拒绝写库 |
| **MCP 伏笔 `status`** | 白名单：`untriggered`、`planted`、`advancing`、`resolved`、`deferred`、`abandoned` | 返回 `{ok: false, error: "..."}` 拒绝写库 |
| **MCP 章节 `status`** | 白名单：`draft`、`reviewing`、`revised`、`locked` | 返回 `{ok: false, error: "..."}` 拒绝写库 |
| **导出格式**（`format`） | 白名单：`txt`、`md` | 返回 `400`：「仅支持导出 txt 或 md 格式。」 |

### 4.4 前端文案唯一真相源与错误提示基准（Stage 3 裁定）

> **唯一文案真相源裁定**：v1.1 全部前端状态微标、按钮文案、提示横幅、确认弹窗及错误人话提示，**统一以 `docs/ops/writer-agent-v1.1-ops.md` 第 4.1 节（`C-01 ~ C-25`）与第 4.2 节人话映射表为唯一验收真相源**；后端接口错误 `detail` 同步去除「右上角」等硬编码方位词，避免工作室内方位失准。

核心代表文案（已与 OPS `C-01 ~ C-25` 对齐）：
- **未配 API Key 拦截**：`「尚未配置模型 API Key，完成配置后即可使用该功能」` + 行动按钮 `【去配置 API】`（直接唤起模型配置弹窗，不再硬编码“右上角”）
- **锁定态顶部横幅（`C-06`）**：`「本章已定稿锁定，手动编辑与 AI 写回均已保护。」` + 按钮 `【解锁章节】`
- **编辑器失败态微标（`C-04`）**：`「保存失败 · 已暂存本地」` + 按钮 `【重试保存】`
- **检测到本地未同步草稿（`C-09`）**：`「检测到未同步的本地草稿（保存于 {时间}）」` + 按钮 `【恢复草稿】` / `【丢弃草稿】`
- **未保存离开确认（`C-11`）**：标题 `「当前章节有未保存修改」`，正文 `「现在离开可能会丢失刚刚修改的内容，建议先返回保存。」`，按钮：`【继续编辑】`（默认焦点）/ `【放弃并离开】`
- **未保存且离线单章导出确认（`C-18`）**：标题 `「暂无法同步到本机服务」`，正文 `「当前修改尚未保存，是否直接导出编辑器里正在写的内容？」`，按钮：`【取消】`（默认焦点）/ `【直接导出本地内容】`
- **更改 Base URL 拉模型缺 Key**：`「接口地址已变更，为保护密钥安全不会复用原 Key，请填写新地址对应的 API Key 后重试。」`
- **并发发送对话冲突**：`「AI 搭档正在处理上一轮请求，请等待完成或点击“停止”后再发送。」`
- **停止生成保留片段提示（`C-12`）**：气泡角标 `已中断`，Toast `「已停止生成，已输出内容已保留在对话中，可直接复制」`

---

## 五、验收标准（Acceptance Criteria）

> 所有 AC 均遵循 `Given - When - Then` 格式，可供 QA 直接转化为自动化测试与实测检查清单。

### 模块一：统一模型配置真相源与必崩链路清零（M1-1）

- **AC-01（热生效配置统一）**：Given 本地 `.env` 中无任何 API Key 且未设置 `WRITER_AGENT_LLM_MODE=stub`；When 作者在页面「模型与 API」配置有效 Key 与模型并保存，不重启后端服务，依次触发左侧聊天、章节摘要、一致性检查、问设定库、段落诊断、素材融合、风格包提取；Then 全部 7 项请求均使用页面最新配置的 `baseUrl`、`apiKey` 与 `model` 发起真实调用，零请求回退到 `StubLLMClient`。
- **AC-02（未配 Key 明确拦截）**：Given 未配置任何 Key（页面无存量 Key、环境变量无 Key 且非本地 Ollama）；When 用户点击「生成摘要」「一致性检查」「诊断问题」「一键融合」任意按钮；Then 后端返回 `HTTP 400`（含 `LLM_NOT_CONFIGURED`），前端弹出中文提示引导配置模型 API，页面不出现 `[stub-llm]` 占位文本。
- **AC-03（3 处必崩点清零）**：Given 已配置真实 LLM 或测试替身；When 分别执行（1）提取风格包（`use_llm=True`）、（2）对含角色状态变化的章节执行 `extract_and_update`、（3）调用 `get_story_asset` 读取含非空 `structured_data` 的资产；Then（1）风格包成功调用 `chat()` 且正常解析 `LLMResponse.text` 无 `TypeError/AttributeError`；（2）`character_states` 表成功写入对应 `(project_id, chapter_id, character_id)` 状态记录；（3）`get_story_asset` 返回完整反序列化后的 `structuredData` 字典而非 `{}`。

### 模块二：编辑器防丢稿、防毁稿与定稿真锁定（M1-2）

- **AC-04（单独修改章节标题不报 422）**：Given 已打开任意非锁定章节；When 作者点击标题输入新标题并按 Enter 或失焦提交；Then `PATCH /api/projects/{id}/chapters/{cid}` 仅携带 `title` 返回 `HTTP 200`，章节标题更新成功且原正文保持一字不差。
- **AC-05（有字章切空章不串文）**：Given 第 1 章正文有 500 字，第 2 章正文为空；When 作者先打开第 1 章再点击切换到第 2 章；Then 编辑器正文中立即清空为空白（显示占位提示，字数归零），绝不残留第 1 章内容。
- **AC-06（尖括号保真、单换行保留与防 XSS）**：Given 作者在章节中输入包含 `<系统提示：经验+100>`、单换行对话段落以及 `<img src=x onerror=alert(1)>` 的文本；When 保存后刷新页面重新打开该章节；Then 浏览器未触发任何 JS 弹窗（无 XSS），`<系统提示：经验+100>` 完整显示未被吞，单换行分段结构完整保留未合并成一整段。
- **AC-07（防抖自动保存与快捷键）**：Given 作者在未锁定章节输入新文本；When 停止输入 2 秒（±300ms）后，或主动按下 `Ctrl+S` / `Cmd+S`；Then 状态栏依次呈现 `未保存 → 保存中… → 已保存`，后端数据库已持久化最新正文且本地暂存草稿被清理。
- **AC-08（断网本地暂存与草稿恢复）**：Given 作者在章节中输入新段落但后端断网导致保存失败；When 刷新页面且后端恢复后重新打开该章节；Then 编辑器顶部显示本地草稿恢复条，点击【恢复草稿】后正文完整恢复为断网前输入内容且标记为 `未保存`。
- **AC-09（切章/切 Tab/关页未保存拦截）**：Given 编辑器处于 `未保存` 状态且后端保存受阻；When 用户尝试切换章节、点击顶栏其他视图 Tab 或关闭浏览器页签；Then 切章/切 Tab 弹出二次确认避免静默丢稿，关闭页签触发浏览器 `beforeunload` 挽留提示。
- **AC-10（`locked` 定稿真锁定前后端与全写入入口闭环）**：Given 某章节状态为 `locked`；When（1）在前端打开该章节；（2）直接调用 `PATCH /api/projects/{id}/chapters/{cid}` 传入新 `content` 或 `title`；（3）调用 `POST /api/projects/{id}/chapters/generate` 或 `POST /api/projects/{id}/chapters/generate-stream` 指定该 `locked` 目标章；（4）调用 MCP `save_chapter_draft` 或 `save_chapter_revision(apply_to_chapter=True)` 指向该章；（5）调用 MCP `save_chapter_revision(apply_to_chapter=False)` 指向该章；Then（1）编辑器置为只读、标题不可编辑、保存/续写/精修按钮禁用并展示 OPS `C-06` 解锁栏；（2）（3）REST 接口均在写库或开启 SSE 流前直接返回 `HTTP 409 CHAPTER_LOCKED` 且数据库内容未变；（4）MCP 返回 `{"ok": False, "code": "CHAPTER_LOCKED", "error": "..."}` 且内容未变；（5）`apply_to_chapter=False` 正常留存修订建议记录且不修改章节正文。
- **AC-11（状态即时保存、显式解锁与锁章清草稿）**：Given 某章节在锁章前曾有 `localStorage` 本地草稿，或当前处于 `locked`；When（1）作者将非脏章节状态切换为 `locked`（若有未保存修改则先自动刷盘保存成功后再锁定）；（2）点击【解锁章节】或将顶栏状态下拉框切为 `revised`；Then（1）锁章成功瞬间即删除该章 `localStorage` 草稿，且后续解锁重新进入时不会误弹陈旧草稿恢复条（早于或等于定稿时间的跨标签页残留草稿亦静默清理）；（2）解锁状态立即持久化，刷新页面后仍为 `revised` 且编辑器恢复可编辑态。
- **AC-12（角色卡深层字段输入不失焦）**：Given 在设定页打开任意角色卡并展开空白深层字段（如「内在缺口」）；When 在空白输入框连续键入 10 个中文字符；Then 输入过程中输入框不卸载、光标不丢失，10 个字符完整输入且「保存」按钮亮起。
- **AC-13（划词防抖消除请求风暴）**：Given 在 2000 字章节中用鼠标连续拖选文本持续 1.5 秒；When 观察浏览器 Network 面板；Then 拖拽结束后 300ms 内仅发出 1 次 `PATCH /api/workspace/context` 请求（而非每次指针移动触发数十次）。
- **AC-14（切项目中断 SSE 防串态）**：Given 在项目 A 发起一轮流式对话尚未结束；When 用户通过顶栏切换至项目 B；Then 项目 A 的 SSE Fetch 请求立即被 abort，项目 B 的聊天流与右侧画布不出现任何来自项目 A 的文本或资产更新。
- **AC-15（停止生成保留已输出草稿）**：Given AI 搭档流式输出了 300 字正文草稿时；When 用户点击「停止」按钮；Then 流式请求立即中止，已生成的 300 字内容仍保留在对话区并带有「已中断」标识与【复制】按钮，不会瞬间消失。
- **AC-16（危险确认弹窗默认焦点与清 Key 二次确认）**：Given 触发删除小说、删除章节、删除设定或点击「清除已存 Key」；When 确认弹窗出现后直接按下键盘 `Enter` 键；Then 弹窗默认聚焦在【取消】按钮，按 Enter 执行取消操作，目标数据或 Key 保持完好未被删除。

### 模块三：保存与记忆提取异步解耦 & 对话历史分页（M1-3）

- **AC-17（保存非阻塞与后台防抖合并）**：Given 某章有 3000 字正文；When 5 秒内连续触发 3 次保存请求；Then 每次 `PATCH /chapters/{id}` 响应时间 ≤ 300ms（不等待 LLM），且后台异步记忆提取仅在静默窗口结束后执行 1 次最新提取。
- **AC-18（异常/Stub 严禁覆写已有高质量记忆）**：Given 第 1 章已有 DSH 写入的有效摘要与 3 条伏笔事件；When 在 LLM 超时或未配置 Key 状态下微调第 1 章标点并保存；Then 后台任务标记失败/跳过并记录日志，数据库原有的摘要正文与 3 条伏笔事件 **100% 保留不被清空或覆写**。
- **AC-19（超 40 轮长对话不吞最新消息）**：Given 某会话已累积写入 120 条消息（60 轮）；When 刷新浏览器页面重新加载工作区；Then 聊天区默认展示**最新的 50 条消息**（包含第 120 条最新回复），顶部展示「加载更早的对话」按钮；点击后加载第 21~70 条更早消息且不丢失最新内容。

### 模块四：安全边界与底层稳定性加固（M1-4）

- **AC-20（DSH YAML Patch 防注入与特殊字符安全）**：Given 用户在模型配置中填入包含 `!!js/function`、换行符、冒号、反斜杠 `\1`、双引号的 `model` 或 `baseUrl`；When 触发一轮对话生成运行时 YAML Patch；Then YAML 可被 `yaml.safe_load` 无异常解析为纯字符串标量，不触发 `re.error` 且不包含可执行 YAML 标签。
- **AC-21（内部 `/mcp` 回调不信任 Host 头）**：Given 客户端在请求 `POST /api/chat/messages/stream` 时伪造恶意 `Host: evil.example.com` 请求头；When DSH 进程启动；Then 传给 DSH 的 MCP URL 仍指向本机 loopback `127.0.0.1`（或服务端显式环境变量 `WRITER_MCP_URL`），绝不向 `evil.example.com` 发起请求。
- **AC-22（`/api/llm/models` 防 SSRF 与密钥不外泄）**：Given 系统已保存 DeepSeek API Key；When 请求 `POST /api/llm/models` 将 `baseUrl` 改为 `https://attacker.example.com/v1` 且 `apiKey` 留空，或将 `baseUrl` 改为 `http://169.254.169.254/latest/meta-data`；Then 前者返回 `HTTP 400` 且绝不向外发送已存 Key；后者被 SSRF 规则直接拦截返回 `HTTP 400`；任何 3xx 跨源重定向不被跟随，响应与日志中均不出现 Key 明文。
- **AC-23（`import-file-path` 禁用与上传 10MB 流式限额）**：Given 恶意请求调用 `POST /api/materials/import-file-path` 读取本机敏感文件，或上传 12MB 的 `.txt`/`.json` 文件至上传接口；Then `import-file-path` 返回 `HTTP 403` 拒绝访问（前端不展示本机路径 Tab）；12MB 上传在流式读取超 10MB 时即刻中断并返回 `HTTP 413`，磁盘无残留临时文件。
- **AC-24（DSH 进程并发互斥、防死锁与超时回收）**：Given 同一会话已有一轮 DSH 进程运行中；When 并发发起第二轮消息请求；Then 第二个请求返回 `HTTP 409`；当子进程向 `stderr` 持续输出超过 128KB 时不发生死锁；当客户端主动断开或触发超时阈值后 5 秒内，OS 进程表中无对应残留/僵尸 DSH 进程。
- **AC-25（跨项目 IDOR 修复）**：Given 存在项目 A（含角色 `char-a`、章节 `ch-a`）与项目 B；When 携带项目 B 的路径请求 `PUT/GET/DELETE /api/projects/{projectB}/characters/char-a` 或通过 `_hier_upsert` 用 `char-a` 更新项目 B；Then 全部返回 `HTTP 404`（或 `403`），项目 A 的 `char-a` 数据未被读取、修改或迁移。
- **AC-26（`delete_project` 全链路清理）**：Given 项目 P 拥有正文、素材库关联、风格包绑定以及 `.runtime/api/dsh/<P>/` 目录；When 删除项目 P；Then `workspace.db`、`materials.db`、`styles.db` 中项目 P 的记录与绑定全部清除，且 `.runtime/api/dsh/<P>/` 目录已被彻底删除。
- **AC-27（SQLite 并发稳健与 MCP 枚举强校验）**：Given 10 个并发线程同时执行项目读写与素材/风格查询；When 持续压测 50 次混合请求；Then 零 `sqlite3.ProgrammingError` 与 `database is locked` 报错；且当 MCP `upsert_character` 传入非法 `story_role="god_mode"` 或 `upsert_foreshadow` 传入非法 `status="unknown"` 时，工具返回 `ok: false` 拒绝落库，随后 `GET /api/workspace` 仍返回 `HTTP 200`。
- **AC-28（关系图谱空态恢复与静止降耗）**：Given 新建空项目（0 角色）打开「设定 → 关系图谱」；When 新增 2 名角色与 1 条关系并返回关系图谱；Then Canvas 正常渲染 2 个节点与连线（非空白）；静置 5 秒后物理引擎稳定，rAF 自动停止不再持续触发重绘。

### 模块五：最小可用单章与整书导出（M1-5）

- **AC-29（整书导出 TXT / Markdown）**：Given 作品《雾港回声》包含 2 卷共 4 章（含 1 章未分卷）；When 在书架或工作室点击导出整书并分别选择 `.txt` 与 `.md`；Then 成功下载 UTF-8 编码文件，文件名正确展示中文书名（非法字符已清洗），正文按卷序与章序完整排列，内容与数据库一致。
- **AC-30（单章导出、离线本地草稿导出与空书/空章兜底）**：Given（1）打开第 1 章（已保存）点击导出单章（`.txt`/`.md`）；（2）第 1 章存在未保存修改且后端断网导致刷盘保存失败时点击导出单章；（3）对 0 章节空书点击导出整书；Then（1）单章成功下载对应正文；（2）弹出 OPS `C-18` 确认弹窗（默认聚焦【取消】），用户点击【直接导出本地内容】后前端直接打包编辑器当前最新正文为 UTF-8 `.txt`/`.md` Blob 下载，绝不静默导出旧稿也不卡死带走；（3）空书导出按钮在弹窗中置灰并展示 OPS `C-16` 引导提示，直接调用导出接口返回 `HTTP 400`。
- **AC-31（文档基准对齐）**：Given 本期 v1.1 开发完成；When 检查仓库根目录文档；Then `CLAUDE.md` 中过时的旧版 9 阶段门/暗黑 UI 冲突描述已标注归档或更新为当前 DSH + MCP + Warm Paper 架构口径，避免误导后续协作。
- **AC-32（质量门禁全绿）**：Given 本期代码变更全部完成；When 执行 `WRITER_AGENT_LLM_MODE=stub uv run pytest apps/api/tests -q` 与 `cd apps/web && npm run typecheck`；Then 后端全量测试（含本期新增 P0/安全回归用例）100% 通过，前端 TypeScript 严格检查 0 Error。

---

## 六、待下游协同评审清单（Stage 2 三方联合评审重点）

### 6.1 致 UI 设计师（`bot:UI设计师UI-AGY-DEV`）
1. **编辑器状态栏与锁定态**：审定「已保存 / 未保存 / 保存中 / 保存失败（已暂存本地）/ 已定稿锁定」五态微标样式，以及 `locked` 顶部只读提示横幅与【解锁章节】按钮布局（确保与 Warm Paper 暖白纸感克制美学一致）。
2. **本地草稿恢复条 & 未保存离开弹窗**：审定草稿恢复提示条位置与双按钮层级；确认危险弹窗默认聚焦【取消】时的清晰 Focus Ring 视觉反馈，避免用户误判回车行为。
3. **单章/整书导出交互**：审定书架卡片导出入口、工作室「更多」菜单入口及导出格式选择弹窗的四态（加载/空书禁用/下载中/成功提示）。
4. **停止生成保留态 & 未配 Key 拦截引导**：审定「已中断」助手气泡视觉区分与【复制】操作条，以及未配 Key 报错时一键打开配置弹窗的引导动线。

### 6.2 致运营增长专家（`bot:运营增长专家OPS-AGY-DEV`）
1. **全站提示文案去技术黑话**：复核第 4.4 节全部错误与状态提示文案（如 409 锁章、413 超限、403 下线路径导入、未配 Key、更改 Base URL 拦截），确保对非技术网文作者自然友好、行动指引明确。
2. **首页承诺与下线能力口径**：核对首页“支持随时导出”与本期 TXT/MD 导出能力的文案一致性；审核移除「本机路径导入」Tab 后的替代引导说明与 v1.1 Release Notes 变更摘要。
3. **后续 v1.2/v1.3 埋点预留建议**：评估本期是否需要为导出、自动保存失败、未配 Key 拦截预留本地轻量日志事件字段，便于 v1.3 接入本地使用统计。

### 6.3 致系统架构师（`bot:系统架构师ARCH-AGY-DEV`）
1. **动态 LLM 客户端工厂与热刷新**：评估 `deps.py` 移除静态 `@lru_cache` 后，如何优雅实现按 `llm_settings.json` 版本号/mtime 缓存与重建客户端，同时兼容 4 种协议（含 `anthropic-messages` / `google-generative-ai` 直连或明确降级策略）。
2. **后台异步记忆提取队列架构**：审定章节保存后的异步防抖队列实现方式（进程内 `asyncio` 任务队列 vs SQLite 轻量任务表）、优雅关闭、以及「不覆写 DSH 新摘要」的时间戳/来源（`source: dsh | auto`）仲裁机制。
3. **SQLite 并发基座重构范围**：确认 `workspace.db` / `materials.db` / `styles.db` 统一 WAL + `busy_timeout` + 线程安全连接方案，确保不破坏 `atomic_write` 事务语义与现有测试隔离。
4. **DSH 安全沙箱与进程管理**：复核 YAML 安全生成方案、loopback `/mcp` 端口获取机制、跨平台（Windows + POSIX）子进程树强杀回收策略及环境变量白名单清单。
5. **导出接口契约**：审定 `GET /api/projects/{project_id}/export?format=txt|md` 与 `GET /api/projects/{project_id}/chapters/{chapter_id}/export?format=txt|md` 响应契约，并评估是否在一期同步新增 MCP 工具 `export_project`（或留至二期）。

---

## 修订记录

| 版本 | 日期 | 修订人 | 修订说明 |
| --- | --- | --- | --- |
| `v1.0.0` | 2026-12-25 | 资深产品经理PM-AGY-DEV | Stage 1 初版完稿：锚定 M1/M2/M3 三期路线图，完整覆盖一期 v1.1 全部 P0/BLOCKER 需求、状态流转、字段校验与 AC-01~AC-32 验收标准 |
| `v1.1.0` | 2026-12-26 | 资深产品经理PM-AGY-DEV | 响应 QA Stage 3 测试左移质询（Q-02/Q-04/Q-05/Q-06）：拍板采纳 OPS C-18 离线本地单章导出；补全 `generate-stream` 与 MCP `save_chapter_revision` 锁章边界；明确锁章瞬间清理 `localStorage` 草稿与解锁时间比对规则；锁定 OPS `C-01~C-25` 及 §4.2 为前端唯一文案真相源 |
