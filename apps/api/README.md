# WriterAgent API

## 定位
这是 WriterAgent 一阶段后端。它用 FastAPI 对外提供 HTTP API、用 SQLite 保存项目、章节、设定资产、聊天记录、素材库和修订记录。

## 前置依赖
项目使用 `uv` 管理虚拟环境和依赖（`pyproject.toml` + `uv.lock`）：
```bash
cd E:\01_project\WriterAgent
uv sync
```

LLM 配置在项目根目录的两个文件中：
- `llm_profiles.yaml` — 端点地址 / 模型名 / provider
- `.env` — API Key

## 启动
```bash
cd E:\01_project\WriterAgent
uv run uvicorn apps.api.writer_agent_api.main:app --host 127.0.0.1 --port 8000 --reload
```

启动后访问 http://127.0.0.1:8000/docs 查看 Swagger 文档。

## 主要模块
- `writer_agent_api/main.py`: FastAPI app, CORS and router registration.
- `routers/workspace.py`: projects, chapters, story assets, phase-status, score endpoints.
- `routers/chat.py`: SSE 聊天入口（stream / resume / state），分派 IntakeGraph 或 PhaseGraph。
- `routers/materials.py`: material library import and search endpoints.
- `services/workspace_service.py`: SQLite 数据层（18 表）。
- `services/gate_service.py`: 9 阶段硬门控（P0.1）。
- `services/agent_runtime.py`: Plan-then-Execute Agent 运行时（P0.2）。
- `services/intake_graph.py` / `services/phase_graph.py`: 探索对话图 / 阶段创作图。
- `services/phase_manager.py`: current_phase 唯一权威读写点。
- `services/draft_service.py`: 草案生命周期 + 确认后事务化批量落表。
- `services/scoring_service.py`: LLM 评分引擎（P0.8），含草案自检 `ascore_draft`。
- `llm/prompt_loader.py`: 按阶段加载 skill 提示词（P0.7）。
- `knowledge/context_blocks.py`: 上下文装配（P0.5）。

## API 入口
- `GET  /api/health` — 健康检查
- `GET  /api/workspace?project_id=` — 读工作区快照
- `POST /api/projects` — 新建小说
- `POST /api/projects/{id}/chapters` — 新建章节
- `POST /api/projects/{id}/generate-outline` — 生成大纲
- `POST /api/chat/messages/stream` — 流式 Agent 聊天（SSE）
- `GET  /api/projects/{id}/phase-status` — 9 阶段门状态
- `GET  /api/projects/{id}/score?phase=` — LLM 评分
- `POST /api/projects/{id}/characters` — 创建角色
- `POST /api/projects/{id}/relationships` — 创建角色关系
- `POST /api/materials/import-file-path` — 导入素材库

## 验证
```bash
curl http://127.0.0.1:8000/api/health
```
