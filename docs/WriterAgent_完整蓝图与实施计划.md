# WriterAgent 完整蓝图与实施计划

本文档是后续实现的权威执行蓝图。原 `小说创作复合智能体系统_实现方案.md` 保留为架构构想与参考资料；本文负责把总体能力、模块边界、数据契约、测试策略和实施顺序统一起来。

## 0. 当前代码基线

当前仓库已经具备以下基础：

- `novel_agent/llm/`：已完成基于 LangChain 的 LLM 薄封装。
- `novel_agent/config.py`：已支持 `llm_profiles.yaml`、`.env`、多模型 profile。
- `novel_agent/cli/`：已有最小 REPL，可流式调用默认 profile。
- `novel_agent/domain/`、`core/`、`knowledge/`、`tools/`、`agents/`：目录已建立，主体未实现。
- `test_llm.py`：已有 LLM 连接测试脚本。

当前需要先修正的工程基线：

- `pyproject.toml` 需要补齐当前代码实际依赖：`langchain-core`、`langchain-openai`、`langchain-anthropic`、`python-dotenv`、`PyYAML`。
- `llm/base.py` 的 provider 命名需要稳定为：`openai`、`claude`、后续可扩展 `openai-compatible` 或通过 `base_url` 兼容。
- LLM 响应需要统一 usage、model、finish_reason、raw 字段，方便后续预算、日志、审计和成本统计。

## 1. 总体目标

WriterAgent 是一个 Python 多 Agent 小说创作系统，目标覆盖从参考书拆解、知识库建设、设定生成、大纲生成、章节写作、审核修订、去 AI 味、版本管理到持续连载追踪的完整流程。

系统原则：

1. 先 CLI 后 Web。
2. SQLite 是业务主事实源。
3. Kuzu 和 Milvus 是可重建的派生索引。
4. 所有关键对象必须使用统一 Domain Model。
5. 所有写入必须版本化，不允许直接覆盖历史事实。
6. 所有 Agent 通过工具访问状态，不直接绕过工具写存储。
7. 所有长任务必须有进度、心跳、checkpoint 和可恢复机制。
8. 审核循环使用统一 Findings Schema，避免自由文本难以执行。

## 2. 分层架构

系统分为 10 层：

| 层级 | 目录 | 职责 |
|---|---|---|
| Domain | `domain/` | 统一领域模型与状态枚举 |
| Config | `config.py`、`llm_profiles.yaml` | 配置、模型 profile、路径 |
| LLM | `llm/` | 统一模型调用、流式输出、usage 统计 |
| Core | `core/` | Agent loop、工具执行、权限、状态机、版本、compact |
| Knowledge | `knowledge/` | SQLite/Kuzu/Milvus、RAG、分块、同步、索引 |
| Tools | `tools/` | Agent 可调用工具，唯一写入入口 |
| Agents | `agents/` | 工作者、审核者、辅助 Agent |
| Workflow | `workflow/` | LangGraph 状态图、阶段子图、审核循环、质量门控 |
| Harness | `harness/` | 项目初始化、规则部署、缺口检测、会话恢复 |
| CLI | `cli/` | 命令行交互、斜杠命令、进度展示 |

## 3. 统一领域模型

所有存储、工具、Agent 和工作流必须围绕以下对象建模：

| 对象 | 说明 |
|---|---|
| `Project` | 创作项目 |
| `Novel` | 小说主体 |
| `ReferenceBook` | 参考书 |
| `Chapter` | 章节主记录 |
| `ChapterDraft` | 草稿 |
| `ChapterSnapshot` | 章节版本快照 |
| `Volume` | 分卷 |
| `Character` | 人物主档案 |
| `CharacterState` | 人物在章节范围内的状态 |
| `Relation` | 人物/组织/设定之间的关系 |
| `Event` | 剧情事件 |
| `PlotLine` | 剧情线 |
| `Foreshadowing` | 伏笔 |
| `SettingBase` | 设定目录索引 |
| `WorldSetting` | 世界基础设定 |
| `PowerSystem` | 力量体系 |
| `PowerStage` | 境界/阶段 |
| `ItemSystem` | 武器/装备/道具体系 |
| `EconomySystem` | 货币/经济体系 |
| `OrganizationSystem` | 组织体系 |
| `RuleSystem` | 规则体系 |
| `TimelineEvent` | 时间线事件 |
| `WritingTechnique` | 写作技法 |
| `PlotPattern` | 剧情设计模式 |
| `GoldenSentence` | 金句 |
| `ReviewResult` | 审核结果 |
| `Finding` | 审核发现 |
| `Task` | 后台任务 |
| `Version` | 版本记录 |
| `MemoryItem` | 长期记忆 |

所有核心对象必须包含：

- `id`
- `project_id` 或 `scope_id`
- `status`
- `version`
- `source`
- `metadata`
- `created_at`
- `updated_at`

## 4. 状态机

### 4.1 章节状态

```text
INIT
-> CONTEXT_READY
-> DRAFTING
-> DRAFT_DONE
-> REVIEWING
-> REVISION_REQUIRED
-> APPROVED
-> PERSISTED
-> ARCHIVED
```

规则：

- `DRAFTING` 之前必须完成写前上下文装配。
- `DRAFT_DONE` 之后必须进入审核。
- `APPROVED` 之前不能归档。
- 每次进入 `REVISION_REQUIRED` 都必须记录 review id 和修改目标。

### 4.2 任务状态

```text
QUEUED -> RUNNING -> WAITING_REVIEW -> SUCCESS
       -> RETRYING -> RUNNING
       -> FAILED
       -> CANCELLED
```

规则：

- 长任务必须有 checkpoint。
- 失败任务必须保存错误类型、错误摘要、可重试标记。
- 重试必须有上限和退避策略。

### 4.3 设定状态

```text
DRAFT -> UNDER_REVIEW -> APPROVED -> DEPRECATED -> ARCHIVED
```

规则：

- 设定只允许逻辑废弃，不物理删除历史。
- 已批准设定修改必须新建版本。
- 影响章节、人物、关系的设定修改必须触发影响范围分析。

## 5. 数据架构

### 5.1 SQLite 主事实源

SQLite 保存业务真相：

- 项目、小说、参考书
- 章节、大纲、草稿、摘要、快照
- 人物、人物状态、设定主表与子表
- 事件、伏笔、剧情线
- 审核结果、Finding、任务、版本、日志
- 同步 outbox、重试队列、索引状态

SQLite 提交成功即表示业务状态提交成功。

### 5.2 Kuzu 派生关系索引

Kuzu 保存可推理关系：

- 人物关系网
- 组织/阵营关系
- 事件因果链
- 伏笔与回收关系
- 设定依赖与冲突关系
- 时间线关联

Kuzu 不作为主事实源。任何 Kuzu 数据都必须能从 SQLite 重建。

### 5.3 Milvus 派生语义索引

Milvus 保存语义召回数据：

- 参考书原文分块
- 章节摘要
- 风格样本
- 相似场景
- 写作技法
- 剧情模式
- 金句
- 已写章节分块

Milvus 不保存业务真相。向量记录必须包含 SQLite 主键引用。

### 5.4 文件系统

文件系统用于：

- 导出
- 备份
- 人工审阅
- 调试快照
- 项目追踪文件

文件系统不是唯一事实源。

## 6. 跨存储同步规则

所有跨库写入采用 outbox 模式：

1. SQLite 事务写入主数据。
2. 同一事务写入 `sync_outbox`。
3. 后台同步器消费 outbox。
4. 同步 Kuzu/Milvus。
5. 成功后标记 synced。
6. 失败后记录错误并重试。
7. 超过重试上限后标记 `rebuild_required`。

同步器必须满足：

- 幂等。
- 可重试。
- 可重建。
- 不反向覆盖 SQLite。
- 支持按 project、chapter、reference_book 局部重建。

## 7. 工具契约

工具是 Agent 访问系统状态的唯一入口。每个工具必须定义：

- `name`
- `description`
- `parameters`
- `is_read_only`
- `side_effects`
- `requires_confirmation`
- `execute()`
- `ToolResult.content`
- `ToolResult.metadata`
- `ToolResult.error`

### 7.1 第一批必须实现的工具

| 工具 | 读写 | 作用 |
|---|---|---|
| `read_file` | 读 | 读取文件 |
| `write_file` | 写 | 写文件 |
| `edit_file` | 写 | 编辑文件 |
| `glob_files` | 读 | 文件枚举 |
| `create_project` | 写 | 创建项目 |
| `get_project` | 读 | 读取项目 |
| `create_chapter` | 写 | 创建章节 |
| `get_chapter` | 读 | 读取章节 |
| `update_chapter_status` | 写 | 章节状态流转 |
| `create_version` | 写 | 创建版本 |
| `rollback_version` | 写 | 回滚版本 |
| `query_knowledge` | 读 | RAG 统一查询 |
| `save_to_kb` | 写 | 写入知识库主事实与 outbox |
| `retrieve_reference_snippets` | 读 | 参考书语义召回 |
| `retrieve_style_samples` | 读 | 风格样本召回 |
| `review_structure` | 读 | 结构审核 |
| `review_character_logic` | 读 | 角色审核 |
| `review_consistency` | 读 | 一致性审核 |
| `review_style` | 读 | 文字审核 |
| `show_progress` | 读 | 进度展示 |
| `ask_user` | 交互 | 请求用户决策 |

### 7.2 工具注册一致性规则

`AGENT_TOOL_MAP` 中出现的每个工具名，必须在 `ToolRegistry` 中注册。CI 测试必须检查：

- 无未注册工具。
- 无重复工具名。
- 只读 Agent 不持有写工具。
- 审核者 Agent 不直接修改主状态。

## 8. Agent 设计

### 8.1 工作者 Agent

| Agent | 职责 | 默认 profile |
|---|---|---|
| `BookAnalyst` | 拆解参考书、提取技法/模式/金句 | smart |
| `SettingArchitect` | 生成与修订设定 | smart |
| `OutlineGenerator` | 生成卷纲、章纲、细纲 | smart |
| `Writer` | 章节正文写作 | default |
| `Editor` | 去 AI 味、润色、格式修正 | fast |

### 8.2 审核者 Agent

| Agent | 职责 | 写权限 |
|---|---|---|
| `ArchitectReviewer` | 结构、节奏、钩子、反转 | 无 |
| `CharacterReviewer` | 人物语言、动机、关系推进 | 无 |
| `ProseReviewer` | 文风、AI 味、格式、句式 | 无 |
| `ConsistencyChecker` | 事实、时间线、伏笔、设定冲突 | 无 |

### 8.3 辅助 Agent

| Agent | 职责 |
|---|---|
| `MarketAnalyst` | 扫榜和题材趋势分析 |
| `Importer` | 逆向导入已有小说 |
| `Researcher` | 外部资料研究 |
| `Explorer` | 项目上下文查询 |

## 9. 审核循环

统一 Findings Schema：

```yaml
severity: S1 | S2 | S3 | S4
category: structure | character | prose | consistency | factual | format | worldbuilding
location: string
evidence: string
issue: string
fix: string
confidence: float
source_agent: string
```

审核裁决：

| 条件 | 裁决 |
|---|---|
| 任一 S1 | `REJECT` |
| S2 数量超过阈值 | `REVISE` |
| 只有 S3/S4 | `APPROVE_WITH_NOTES` |
| 无问题 | `APPROVE` |
| 审核者冲突 | `ASK_USER` 或主审核器裁决 |
| 超过最大修订轮次 | `ASK_USER` |

默认修订上限：3 轮。

## 10. RAG 与上下文装配

写前上下文装配顺序：

1. SQLite 查询当前章节目标、人物状态、设定状态。
2. Kuzu 查询人物关系、事件链、伏笔链、设定依赖。
3. Milvus 召回参考书相似片段、风格样本、已写章节相似场景。
4. Context Assembler 按 token 预算压缩和排序。
5. 输出最小可用上下文包。

上下文预算策略：

- 60%：预警。
- 70%：自动 compact。
- 85%：强制 compact 或拆分任务。

## 11. 工作流

主流程：

```text
setup
-> import_reference_books
-> analyze_reference_books
-> create_project
-> design_settings
-> review_settings
-> generate_outline
-> review_outline
-> write_chapter
-> review_chapter
-> revise_chapter
-> polish_chapter
-> final_review
-> persist_state
-> sync_indexes
```

每个阶段都是可 checkpoint 的子图。

## 12. 韧性引擎

必须实现：

- 进度仪表盘。
- LLM 调用超时。
- 流式心跳。
- 工具调用计数器。
- 熔断器。
- checkpoint。
- 降级策略。

降级规则：

- 多审核者并行失败 -> lean 模式。
- lean 模式失败 -> solo 模式。
- solo 模式失败 -> 保存状态并请求用户决策。

## 13. CLI 命令规划

第一批命令：

| 命令 | 作用 |
|---|---|
| `/help` | 帮助 |
| `/profile` | 查看/切换模型 profile |
| `/setup` | 初始化项目 |
| `/import` | 导入参考书或已有小说 |
| `/analyze` | 拆书分析 |
| `/outline` | 生成/修订大纲 |
| `/write` | 写章节 |
| `/review` | 审核当前内容 |
| `/compact` | 压缩上下文 |
| `/status` | 查看项目状态 |
| `/versions` | 查看版本 |
| `/rollback` | 回滚 |
| `/quit` | 退出 |

## 14. 测试策略

### 14.1 单元测试

- Domain Model 字段校验。
- 状态机合法/非法流转。
- ToolRegistry 注册一致性。
- LLM profile 加载。
- 文件工具读写。
- SQLite repository CRUD。
- outbox 幂等处理。

### 14.2 集成测试

- 创建项目。
- 导入小样本文本。
- 分块并写 SQLite。
- 构建最小向量索引。
- 运行 `query_knowledge`。
- 生成章节草稿。
- 审核并写入 `ReviewResult`。

### 14.3 失败注入测试

- LLM 超时。
- 工具异常。
- Milvus 不可用。
- Kuzu 不可用。
- outbox 重试。
- checkpoint 恢复。

### 14.4 端到端测试

固定使用 `oh-story-claudecode/demo` 中的小型拆文材料作为样本，先跑通：

```text
setup -> import -> analyze -> setting -> outline -> write 1 chapter -> review -> persist
```

## 15. 实施计划

### Phase 0：工程基线修正

目标：让当前代码和依赖稳定。

任务：

1. 补齐 `pyproject.toml` 依赖。
2. 增强 `LLMResponse`。
3. 增加 LLM profile 单元测试。
4. 保留现有 REPL，补 `/help`、`/profile` 测试。

验收：

- `python test_llm.py` 能正确检查配置。
- 不调用真实 API 时，配置加载测试能通过。

### Phase 1：Domain + Core 基础

目标：建立领域模型、状态机、版本基础。

任务：

1. 实现 `domain/` 模型。
2. 实现 `core/state_machine.py`。
3. 实现 `core/versioning.py`。
4. 实现 `tools/base.py` 和 `ToolRegistry`。

验收：

- 所有模型可实例化。
- 状态机测试覆盖合法/非法流转。
- 工具注册一致性测试通过。

### Phase 2：SQLite 主事实源

目标：先用 SQLite 承载核心业务。

任务：

1. 实现 `knowledge/store.py`。
2. 实现数据库 schema 初始化。
3. 实现 project/chapter/version/review/task 基础 CRUD。
4. 实现 outbox 表。

验收：

- 可创建项目、章节、版本、审核记录。
- 可从 SQLite 导出项目快照。

### Phase 3：工具层

目标：让 Agent 只能通过工具访问系统状态。

任务：

1. 文件工具。
2. 项目/章节工具。
3. 版本工具。
4. 审核结果保存工具。
5. 工具权限检查。

验收：

- `AGENT_TOOL_MAP` 与注册表一致。
- 审核者无写工具。

### Phase 4：最小 RAG

目标：先跑通 SQLite + 本地向量或 Milvus Lite 的最小检索。

任务：

1. 文本分块。
2. Embedding 接口。
3. 参考书分块入库。
4. `query_knowledge`。
5. `retrieve_reference_snippets`。

验收：

- 导入样本文本后能按查询召回片段。
- 召回结果带 source、chunk_id、score。

### Phase 5：Agent 基类与审核循环

目标：实现最小多 Agent 协作。

任务：

1. `agents/base.py`。
2. `Writer`。
3. `ArchitectReviewer`。
4. `ConsistencyChecker`。
5. `workflow/review_loop.py`。

验收：

- 可写一段章节草稿。
- 可生成统一 Findings。
- S1 可触发修订。

### Phase 6：Workflow + CLI 命令

目标：把流程串起来。

任务：

1. `/setup`。
2. `/import`。
3. `/write`。
4. `/review`。
5. `/status`。
6. checkpoint。

验收：

- CLI 能跑通单章闭环。

### Phase 7：三存储完整化

目标：补 Kuzu、Milvus、同步器和重建机制。

任务：

1. `graph_store.py`。
2. `milvus_store.py`。
3. `sync.py`。
4. `rebuild_kuzu_index`。
5. `rebuild_milvus_index`。

验收：

- SQLite 数据可重建 Kuzu/Milvus。
- 模拟同步失败可恢复。

### Phase 8：高级能力

目标：补齐完整蓝图能力。

任务：

1. 参考书深度拆解。
2. 技法/剧情模式/金句提取。
3. 设定 8 子系统。
4. 大纲生成与审核。
5. 去 AI 味 6 Gate。
6. 梦境整合。
7. 市场扫描。
8. Web 入口。

验收：

- 端到端长篇创作流程可持续运行。

## 16. 后续执行约定

后续每个实现阶段都遵循：

1. 先补测试。
2. 再实现最小功能。
3. 运行测试。
4. 更新本文档的完成状态。
5. 不跨阶段引入大模块，除非当前阶段被阻塞。

