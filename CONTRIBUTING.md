# Contributing to WriterAgent

感谢关注并参与 WriterAgent 开源建设！

## 目录约定

- `apps/api/` — FastAPI 后端、21 工具 MCP Server（`/mcp` 与 `stdio`）、`StyleService`（SQLite FTS5 `trigram` 与 0-Token 扫描）、`LlmSettingsService`
- `apps/dsh/` — DeepSeek Harness 运行时配置、触发式阶段技能（`novel-*`）
- `apps/web/` — Next.js App Router 前端工作台（Warm Paper Editorial UI）

## 本地开发与验证

1. 安装依赖：
   ```bash
   uv sync
   (cd apps/dsh && npm install)
   (cd apps/web && npm install)
   cp .env.example .env
   ```
2. 提交前请确保以下检查全部通过：
   ```bash
   # 后端测试（stub 模式，无需真实 API Key）
   WRITER_AGENT_LLM_MODE=stub uv run pytest apps/api/tests -q

   # 前端类型检查
   cd apps/web && npm run typecheck
   ```
3. Windows PowerShell 下运行测试：
   ```powershell
   $env:WRITER_AGENT_LLM_MODE = "stub"
   uv run pytest apps/api/tests -q
   ```

## 提交规范

- 不要提交 `.env`、API Key、`.runtime/` 本地数据库或任何第三方版权文本。
- 编辑中文文档时请确保文件保存为 **UTF-8**（避免在 PowerShell 双引号字符串里内嵌大段中文）。
- 风格包与示例素材请使用原创测试文本，遵守版权合规要求。
- 改动尽量聚焦最小范围，并在 PR 描述中附上验证命令及结果（涉及 UI 改动建议附截图）。
