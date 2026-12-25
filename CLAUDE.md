# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

WriterAgent 是面向独立中文网文作者的个人 AI 小说生成助手，采用 **Next.js 15（Warm Paper 暖白纸感双栏工作台）+ FastAPI（REST & Streamable HTTP MCP）+ DeepSeek Harness（`@deepseek-ai/dsh`）+ 本地三库 SQLite（`workspace.db` / `materials.db` / `styles.db`）** 架构。

核心能力：书架开书 → 左侧 AI 搭档（DSH + 22 个 MCP 工具）与右侧可视化画布实时联动 → 角色/关系/卷纲/章纲/伏笔层级设定 → 样章风格包（FTS5 `trigram` 节奏指纹 + 声音宪法）→ 0-Token 去 AI 味体检与融合精修 → 定稿锁定与单章/整书 TXT/Markdown 导出。

交流用中文，代码标识符用英文。Python 依赖使用 `uv` + `pyproject.toml` 管理，前端依赖使用 `apps/web/package.json`。

> **已归档旧架构说明**：
> - 旧版 `9 阶段创作门 / intake_graph / phase_graph / project_drafts` 与暗黑 UI（`#080d18` / `cyan-300`）已在当前版本中下线归档，不再作为开发基准。
> - 旧版 `llm_profiles.yaml` 静态缓存与静默回退 `StubLLMClient` 行为已在 v1.1 废除，统一改由动态配置真相源 `llm_settings.json` + `DynamicLLMClient` 驱动。
> - 早期 `novel_agent/` CLI 架构已删除（如需查阅可从 git 历史获取：`git show 6320749:novel_agent/...`）。

## Commands

```bash
# 安装后端依赖（uv）
uv sync

# 安装 DeepSeek Harness 运行时（需 Node.js >= 24）
cd apps/dsh && npm install

# 启动后端 API（端口 8000，含 /mcp 端点）
uv run uvicorn apps.api.writer_agent_api.main:app --host 127.0.0.1 --port 8000 --reload

# 启动前端（Next.js 15 + Warm Paper 工作台）
cd apps/web && npm install
NEXT_PUBLIC_WRITER_AGENT_API=http://127.0.0.1:8000 npm run dev -- --port 3000

# 后端回归测试（显式 stub 模式，不发起外部 LLM 请求）
WRITER_AGENT_LLM_MODE=stub uv run pytest apps/api/tests -q

# 前端类型检查（必须 0 Error）
npm --prefix apps/web run typecheck

# 前端生产构建校验
npm --prefix apps/web run build

# 前端单元测试（Node 24 内置 node:test）
node --test apps/web/src/__tests__/wt3-editor-safe.test.ts apps/web/src/__tests__/wt4-chat-export.test.ts
```

注意：`npm run lint` 未配置 eslint 规则文件，`next lint` 会弹出交互式向导；质量门禁以 `npm run typecheck`、`npm run build`、`node --test` 与 `pytest` 为准。

## Architecture

```text
apps/
├── api/writer_agent_api/
│   ├── main.py                     # FastAPI app + CORS（暴露导出响应头）+ lifespan
│   ├── deps.py                     # 动态 LLM 代理与服务依赖装配
│   ├── schemas.py                  # Pydantic 统一请求/响应 Schema 与结构化错误码
│   ├── mcp/
│   │   └── server.py               # Streamable HTTP MCP 服务端（22 工具 + 写入枚举强校验）
│   ├── routers/
│   │   ├── chat.py                 # DSH SSE 流式对话、历史游标分页（GET /api/chat/messages）、重置与状态
│   │   ├── workspace.py            # 项目/章节/资产/层级 REST（含 locked 409 保护与记忆同步状态）
│   │   ├── export.py               # 单章与整书 TXT / Markdown 导出（RFC 5987 中文文件名）
│   │   ├── llm_settings.py         # 运行时模型与 API Key 配置及远程模型拉取
│   │   ├── materials.py            # 语料库上传（≤10MB 流式限额）、粘贴导入、检索与绑定
│   │   ├── styles.py               # 风格包样章提取、绑定与 0-Token 去 AI 味体检
│   │   ├── diagnose.py / revise.py # 段落诊断与素材融合修订
│   │   └── health.py               # 服务健康探测（/api/health）
│   ├── services/
│   │   ├── dsh_runner.py           # DSH 子进程管理（安全 YAML、会话互斥锁、stderr 并发消费、超时回收）
│   │   ├── llm_settings_service.py # llm_settings.json 原子持久化、热版本号、SSRF 与跨源 Key 防护
│   │   ├── workspace_service.py    # workspace.db CRUD、atomic_write 事务、IDOR 隔离与分页查询
│   │   ├── memory_sync_service.py  # 章节保存后异步防抖记忆提取队列（防覆写 DSH 高质量摘要）
│   │   ├── export_service.py       # 按卷/章序排版输出 UTF-8 TXT / Markdown
│   │   ├── sqlite_utils.py         # 三库统一线程隔离 SQLite 基座（WAL + busy_timeout + foreign_keys）
│   │   ├── style_service.py        # 节奏指纹、声音宪法提炼（失败显式降级提示）与 FTS5 trigram 检索
│   │   ├── material_library_service.py # materials.db 语料库管理与检索
│   │   ├── summary_service.py / verify_service.py / creation_service.py
│   │   └── diagnosis_service.py / revision_service.py / workflow_service.py
│   ├── knowledge/
│   │   ├── store.py                # RealKnowledgeStore：装配/提取/查询/一致性
│   │   └── context_blocks.py       # 写前上下文分块装配（token 预算）
│   └── llm/
│       ├── base.py                 # BaseLLMClient 协议与 LlmNotConfiguredError / LlmProtocolUnsupportedError
│       ├── dynamic_client.py       # DynamicLLMClient 热刷新代理 + GeminiRestLLMClient
│       ├── langchain_client.py     # DeepSeek / OpenAI 兼容 / Anthropic 客户端封装
│       └── prompts.py / skill_refs/# 任务 Prompt 与写作规约模板
├── dsh/                            # DeepSeek Harness 运行时与无头配置（novel-headless.yml）
└── web/src/
    ├── app/                        # Next.js App Router 路由与 Warm Paper 语义 Token（globals.css）
    ├── stores/workspace-store.ts   # Zustand 全局状态（切章同步、跨项目竞态防护、脏态守卫、模型弹窗触发器）
    ├── lib/api/writer-agent-api.ts # API 客户端、结构化 ApiError 人话映射、导出下载与本地隐私事件 Hook
    └── components/
        ├── app-shell/AppShell.tsx          # 双栏主框架（面板保活、脏态拦截、真实健康检测、导出入口）
        ├── chat/ContextChatPanel.tsx       # AI 搭档对话（历史游标分页、停止保字、切项目 abort SSE、安全 Markdown）
        ├── editor/ChapterEditorClient.tsx  # TipTap 纸面编辑器（文本保真防 XSS、自动保存、本地草稿、定稿锁定）
        ├── export/ExportModal.tsx          # 整书 TXT / Markdown 导出弹窗（四态与可选开关）
        ├── home/BookshelfHome.tsx          # 暖白纸感书架首页（开书、整书导出、环境自检）
        ├── settings/ModelApiSettingsPanel.tsx # 模型与 API 配置面板（清 Key 危险确认、换源/SSRF 指引）
        ├── materials/MaterialImportClient.tsx # 风格包与语料库管理（上传/粘贴导入，已停用本机路径）
        ├── asset-hierarchy/                # 设定树、角色卡、卷纲、章纲、伏笔看板
        ├── relations/RelationsGraphPanel.tsx # 人物关系力导向图（空态恢复与 rAF 休眠）
        └── ui/                             # Toast（支持 Action 按钮）与 ConfirmDialog（危险操作默认聚焦取消）
```

## Key Patterns

### 单一模型配置真相源（热生效，零静默 Stub）
- 页面「模型与 API 设置」写入 `<runtime_root>/llm_settings.json` 并递增内存配置版本号；所有 AI 能力（聊天、摘要、一致性、问设定库、诊断、融合、风格宪法）统一通过 `DynamicLLMClient` 实时读取，无需重启后端。
- 未配置 API Key（且非本地免密 Ollama、非显式 `WRITER_AGENT_LLM_MODE=stub`）时，后端直接返回 `HTTP 400`（`code: "LLM_NOT_CONFIGURED"`），前端通过带「去配置 API」按钮的 Toast/错误卡片直达配置弹窗，**绝不静默降级为 `[stub-llm]`**。

### 编辑器防丢稿与定稿锁定闭环
- 正文文本经 HTML 实体转义与单换行分段保真往返，杜绝 `<系统提示>` 被吞及 DOM XSS。
- 编辑器具备 500ms 本地 `localStorage` 草稿暂存、2000ms 防抖自动保存、`Ctrl/Cmd+S` 快捷键以及切章/切 Tab/切项目/关页离开守卫。
- 章节状态为 `locked` 时，后端对修改正文/标题/删除/AI 覆写返回 `HTTP 409 CHAPTER_LOCKED`，前端置为只读并展示顶部锁定横幅与【解锁章节】入口。

### 异步记忆解耦与对话历史分页
- 章节保存不再阻塞等待 LLM 提取，保存提交后投递至 `MemorySyncService` 10s 防抖队列；异常或未配置 Key 时仅记录日志与状态，严禁清空或覆写 DSH 已写入的高质量摘要与伏笔。
- 对话历史默认返回最新 50 条并支持顶部「加载更早的对话」游标分页（`GET /api/chat/messages`），加载后自动锚定滚动位置防跳动。

### 安全与并发基座
- `workspace.db`、`materials.db`、`styles.db` 统一启用线程隔离连接、`WAL` 模式、`busy_timeout` 与 `foreign_keys=ON`。
- 上传端点（`/api/materials/import-upload`、`/api/styles/extract-upload`）执行扩展名白名单与 10MB 流式限额；`POST /api/materials/import-file-path` 默认禁用（`403`），前端已移除「本机路径」导入 Tab。
- `/api/llm/models` 禁止跨源复用已存 Key、拦截 SSRF 与 3xx 重定向、全链路密钥脱敏。
- DSH 子进程通过 `yaml.safe_dump` 安全序列化、会话互斥锁（`409 CHAT_TURN_IN_PROGRESS`）、并发 drain `stderr` 与双重超时强杀回收防僵尸。

## Storage

- 本地 SQLite 数据库位于 `.runtime/api/`（可通过 `WRITER_AGENT_RUNTIME` 覆盖）：
  - `workspace.db`（项目、章节、设定、对话、摘要、伏笔、修订记录）
  - `materials.db`（语料库与项目关联）
  - `styles.db`（风格包与 FTS5 trigram 范例索引）
- 模型配置持久化于 `<runtime_root>/llm_settings.json`（POSIX 权限 `0600`，忽略 Git 提交）。

## Conventions

- **设计系统（Warm Paper）**：严格遵循 `docs/design/DESIGN.md` 与 `docs/design/writer-agent-v1.1-ui-spec.md`，使用语义 Tailwind Token（`bg-paper` / `bg-parchment` / `bg-card` / `text-ink` / `text-ink-secondary` / `text-ink-muted` / `text-accent` 等），严禁使用低对比 `#A8A29E`/`#C7BFAF` 可读文字或已归档的旧暗黑样式。
- **人话文案与去技术黑话**：全站错误提示统一走 `writer-agent-api.ts` 的 `getReadableErrorMessage()`，严禁向作者暴露 `/api/... failed: <status>` 或堆栈原文；交互文案以 `docs/ops/writer-agent-v1.1-ops.md` 核定表为准。
- **确认弹窗**：统一使用 `components/ui/confirm-dialog.tsx` 的 `useConfirm` / `useConfirmDanger`（`danger: true` 默认聚焦「取消」防回车误删），禁止使用 `window.confirm` / `window.prompt`。
- **本地隐私埋点**：仅使用 `emitLocalEvent()` 写本机调试日志，严禁外发任何网络请求或记录书名/正文/密钥/本机绝对路径。
