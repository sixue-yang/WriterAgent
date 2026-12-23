# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

WriterAgent 是中文网文写作 Agent，产品形态是 FastAPI 后端 + Next.js 前端的 Web 工作台。
核心能力：探索对话（intake）→ 9 阶段创作门 → 草案确认后落表 → 章节正文生成与修订。

交流用中文，代码标识符用英文。依赖用 `requirements.txt` 管理。

> 历史说明：仓库曾有一个 `novel_agent/` CLI 架构（LangGraph 编排 + Milvus + Kuzu），
> 已于 2026-07-29 删除——它与 `apps/` 无任何 import 关系，长期无人维护。
> 需要查阅可从 git 历史取（`git show 6320749:novel_agent/...`）。

## Commands

```bash
# 安装依赖
pip install -r requirements.txt

# 后端（端口 8000）
cd apps/api && PYTHONPATH=. ../../.venv/Scripts/python.exe -m uvicorn writer_agent_api.main:app --reload --port 8000

# 前端（Next.js 15 + turbo）
npm --prefix apps/web run dev

# 后端测试（stub 模式，不调真实 LLM）
WRITER_AGENT_LLM_MODE=stub PYTHONPATH=apps/api pytest apps/api/tests -q

# 单个测试
WRITER_AGENT_LLM_MODE=stub PYTHONPATH=apps/api pytest apps/api/tests/test_phase_contracts.py -v

# 前端类型检查（必须零错误）
npm --prefix apps/web run typecheck

# 重置开发数据（慎用）
rm .runtime/api/workspace.db*
```

注意：`npm run lint` 目前不可用——仓库从未有 eslint 配置文件，`next lint` 会弹交互式向导。

## Architecture

```
apps/api/writer_agent_api/
├── main.py              # FastAPI app + CORS
├── deps.py              # lru_cache 单例 DI 容器
├── routers/
│   ├── chat.py          # SSE 聊天：/api/chat/messages/stream、/resume、/state
│   ├── workspace.py     # 项目/章节/资产/层级 REST（48 个端点）
│   └── materials.py     # 素材库
├── services/
│   ├── intake_graph.py  # 探索对话图：五要素提取 → confirm_start
│   ├── phase_graph.py   # 阶段创作图：草案生成 → 确认/拒绝/重生成/跳转/回退
│   ├── phase_manager.py # current_phase 唯一权威读写点
│   ├── gate_service.py  # PhaseValidator：某阶段是否达标 / 缺什么
│   ├── draft_service.py # project_drafts 生命周期 + 确认后批量落表
│   ├── agent_runtime.py # Planner（规划）+ Executor（执行）+ PhaseDialogueAgent
│   ├── scoring_service.py     # 草案自检评分（软门 + 一票否决）
│   ├── conversation_service.py # pending_action 持久化 + 活跃图判定
│   ├── harness_service.py     # 意图路由：讨论 vs 出草案 vs 元问题
│   ├── creation_service.py    # 正文生成（同步 + 流式）+ 大纲
│   ├── workspace_service.py   # SQLite 全表 CRUD（约 1770 行）
│   └── workflow_service.py    # 诊断 + 融合修订
├── knowledge/
│   ├── store.py         # RealKnowledgeStore：装配/提取/查询/一致性
│   └── context_blocks.py # 写前上下文分块装配（token 预算）
└── llm/
    ├── config.py        # llm_profiles.yaml + .env 加载
    ├── langchain_client.py # chat/achat/stream/*_with_tools
    ├── prompts.py       # 各任务 prompt + extract_json
    └── skill_refs/      # 9 阶段执行规约（md，按阶段注入）
```

前端 `apps/web/src/`：`components/app-shell/AppShell.tsx` 是主框架（按 panel 切换总览/资产/正文/关系图），
`components/chat/` 是聊天与草案卡，`lib/api/writer-agent-api.ts` 收拢所有 API 调用，
`stores/workspace-store.ts` 是 zustand 全局状态。

## Key Patterns

### 阶段真相源
`projects.current_phase` 是唯一真相源，只能由 `PhaseManager` 读写。
`GateService` 只负责纯校验（某阶段达标否），**不决定**当前阶段是什么。
资产存在与否不能自动改写阶段——只有用户确认草案或手动跳转/回退才能推进。

```python
phase = phase_manager().get_current_phase(project_id)   # 权威读
missing = gate_service().validate_phase(project_id, phase)  # 纯校验
```

### 草案确认才落表
Agent 产出的是 `project_drafts` 里的待确认草案（含 `write_plan`），
用户确认后才由 `DraftService.batch_write_assets` 执行写入。
未确认时**禁止**写正式资产。

确认写入是真事务：`WorkspaceService.atomic_write` 用 `BEGIN IMMEDIATE` +
`_DeferredCommitConnection` 压制内层 `with self.conn:` 的自行提交，任一步失败整体回滚。
并发确认由 `draft_service._confirm_lock()`（按事件循环惰性创建的 `asyncio.Lock`）串行化。

> 不要改回"整库快照 + 失败恢复"：那样会抹掉并发请求已提交的数据。
> 回归测试见 `apps/api/tests/test_concurrent_confirm_safety.py`。

### async 路径必须用 achat
LLM 的 `chat()` 是阻塞的。在 async SSE 生成器里直接调用会占住事件循环，
单个用户生成期间所有其他请求（含读接口）全部排队。

```python
resp = await llm.achat(messages, temperature=0.5)   # async 路径
resp = llm.chat(messages)                            # 仅同步 REST 端点
```

同理，同步代码里跑协程要用 `creation_service.run_coro_blocking`，
不要裸用 `asyncio.run`（已有运行中的 loop 时会抛 RuntimeError）。

### LLM 多 profile
`llm_profiles.yaml` 定义端点，`.env` 存 key。`default_profile` 决定用哪个。
`provider: claude` 走 ChatAnthropic，其余走 ChatOpenAI（兼容任意 OpenAI 兼容端点）。
缺 key 或构造失败会**静默降级**为 `StubLLMClient`（`is_real=False`），
所以配错不会报错，只会让回复变成 `[stub-llm] ...`。

`WRITER_AGENT_LLM_MODE=stub` 可强制走桩（CI/测试用）。

### 意图路由
`HarnessService.awants_phase_draft` 两级判定：关键词快路径命中即 true，
未命中调一次 LLM 三分类（draft/discuss/meta）兜底。LLM 不可用时回退关键词。
否定词检测（`_has_negation`）防止"我不确定"被当成确认。

### 层级资产 upsert
层级表（volumes/characters/chapter_outlines/foreshadows 等）走 `_hier_upsert`：
dict body、camelCase → snake_case 规范化、按白名单列写入、JSON 列自动序列化。

## Storage

- SQLite：`.runtime/api/workspace.db`（业务主库）+ `materials.db`（素材库）
- 路径可用 `WRITER_AGENT_RUNTIME` 覆盖（测试用）

## Conventions

- **不破坏现有功能**：项目切换、章节 CRUD/拖拽/状态、聊天流式、生成下一章、诊断修订、面板布局。
- **Tailwind 风格**：深色底 `#080d18`/`#0d1728`、cyan-300 强调、`rounded-2xl`、`border-white/10`、中文 UI。
- **确认弹窗**：用 `components/ui/confirm-dialog.tsx` 的 `useConfirm` / `useConfirmDanger`，
  不要用 `window.confirm` / `window.prompt`。
- **提交**：里程碑结束统一 commit，message 含改动摘要 + 验证结果。
