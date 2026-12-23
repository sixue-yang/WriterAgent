# WriterAgent

> 面向中文网文长篇创作的 **DeepSeek Harness + 22-Tool MCP** 双栏共创工作台  
> 工程化文风植入 · 0-Token 去 AI 味体检 · 五步触发式共创 · 本地 SQLite 隐私优先

[![Python >= 3.12](https://img.shields.io/badge/Python-%3E%3D3.12-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![Node >= 24](https://img.shields.io/badge/Node.js-%3E%3D24-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![MCP 22 Tools](https://img.shields.io/badge/MCP-22%20Tools-C25934)](apps/api/writer_agent_api/mcp/server.py)
[![License Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-1C1917)](LICENSE)

![WriterAgent Demo](docs/assets/demo.gif)

---

## 两种极速使用方式（按需二选一）

| 模式 | 适合谁 | 前置依赖 | 启动方式 |
| --- | --- | --- | --- |
| **方式 A：纯 MCP 插件直连（免 Clone）** | 已经在用 **Claude Code / Cursor / Cherry Studio / Windsurf / DeepSeek Harness** 的用户 | 仅需 **`uv`**（免装 Node、免启动前后端） | 复制下方配置，`uvx` 10 秒直连 **22** 个工具 |
| **方式 B：完整双栏可视化工作台** | 想要书架、五步蓝图、关系力导向图、纸面编辑器与可视化模型配置 | Python `>= 3.12` + `uv` + Node `>= 24` | `git clone` 后运行 `./start.ps1` / `./start.sh` |

### 方式 A：10 秒免 Clone 挂入你的智能体（推荐极客用户）

**1. Claude Code（一行命令接入）：**

```bash
claude mcp add writer-agent -- uvx --from git+https://github.com/sixue-yang/WriterAgent.git writer-agent-mcp --transport stdio
```

**2. Cursor / Windsurf / Cherry Studio / Claude Desktop（粘贴 JSON）：**

```json
{
  "mcpServers": {
    "writer-agent": {
      "command": "uvx",
      "args": [
        "--from",
        "git+https://github.com/sixue-yang/WriterAgent.git",
        "writer-agent-mcp",
        "--transport",
        "stdio"
      ]
    }
  }
}
```

> 默认将全部小说数据、素材库与风格包安全保存在 `~/.writer-agent/api/*.db`（纯本地 SQLite，不上传云端）。如需自定义目录，在 `args` 末尾追加 `"--data-dir", "/path/to/your-novels"` 即可。

**3. DeepSeek Harness (`dsh`)：**

直接参考 [apps/dsh/cordis.patch.example.yml](apps/dsh/cordis.patch.example.yml)（内置 `uvx` 零克隆与 `http://127.0.0.1:8000/mcp` 两种模板）。

接入后直接对你的智能体说一句话即可开写：

> “用 writer-agent 新建一部都市悬疑小说《零点三七分》，先和我聊 3 个高反差故事核方向。”

纯 MCP 模式完整包含 **22 个工具**：`create_project`、`list_projects`、`get_project_overview`、`update_project_meta`、角色/关系/卷纲/章纲/伏笔管理、写前记忆装配、写后摘要与状态同步、风格包提取（FTS5 `trigram`）、**0-Token 去 AI 味体检**（`scan_text_deai`）以及 **27 份中文网文写作指南**。

---

### 方式 B：完整双栏可视化工作台（一键启动）

```bash
git clone https://github.com/sixue-yang/WriterAgent.git WriterAgent
cd WriterAgent
# Windows PowerShell: .\start.ps1
# macOS / Linux:      chmod +x start.sh && ./start.sh
```

打开 **http://127.0.0.1:3000** 即可进入书架，同时后端自动开放 `http://127.0.0.1:8000/mcp` 与外部 Agent 共用同一份本地数据库。

---

WriterAgent 用原生开源 Agent 运行时 [DeepSeek Harness (`@deepseek-ai/dsh`)](https://github.com/deepseek-ai/deepseek-harness) 取代传统脆弱的手工状态机编排，将小说资产、关系网、卷纲/章纲、记忆同步、风格提取与语料检索全部暴露为标准 **MCP Server**，并配套暖白纸感（Warm Paper）双栏可视化工作台。

---

## 核心特性

- **原生 Agent 运行时**：由 `@deepseek-ai/dsh` 驱动多步工具循环、会话持久化、上下文自动压缩（`compaction-basic`）与工具结果裁剪（`tool-result-pruner`）。
- **标准化小说 MCP 服务**：基于 Python `mcp`（`MCPServer`）封装 **22** 个领域工具，同时支持 `uvx` 免 Clone `stdio` 直连、FastAPI 内嵌 Streamable HTTP（`/mcp`）和本地 CLI（`writer-agent-mcp`）。
- **触发式阶段技能（省 Token）**：5 个隔离按需加载的创作技能（`novel-spark`、`novel-character`、`novel-outline`、`novel-draft`、`novel-deslop`），避免每轮对话灌入全量规则。
- **工程化文风提取与去 AI 味引擎**：
  - 基于 SQLite **FTS5 `trigram`** 对参考样章切分微场景范例并建立中文检索索引；
  - 自动测算句长分布、短句率、对话占比等客观节奏指纹，提炼声音宪法；
  - 项目绑定风格包后，写前 `get_writing_brief` 自动植入 `style_anchor` 与匹配微范例；
  - 内置 **0-Token** 扫描器，毫秒级检测 40+ AI 套话、风格漂移与 10 字 N-gram 防抄袭风险，支持单段定点精修。
- **Warm Paper 双栏工作台**：书架欢迎向导（拒绝冷启动《未命名小说》）、AI 对话与右侧画布实时联动（总览 / 设定与关系图谱 / 正文与章纲 / 风格包与语料库）、三态布局（双栏 / 对话 / 画布）。

---

## 系统架构

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    Next.js Web Studio (apps/web)                        │
│   书架开书向导 (/)  ·  双栏共创 (/projects/[id])  ·  风格/语料 (/import-board)  │
└────────────────────────────────┬────────────────────────────────────────┘
                                 │ REST API + SSE (/api/chat/messages/stream)
                                 ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                   FastAPI Backend (apps/api)                            │
│  ┌───────────────────────┬──────────────────────┬────────────────────┐  │
│  │  REST Routers (/api)  │  MCP Server (/mcp)   │  StyleService      │  │
│  │  workspace/materials  │  22 domain tools     │  FTS5 trigram      │  │
│  │  styles/chat          │  stdio / HTTP        │  0-Token de-AI     │  │
│  └───────────┬───────────┴──────────┬───────────┴─────────┬──────────┘  │
│              └──────────────────────┼─────────────────────┘             │
│                                     ▼                                   │
│             SQLite (WAL) · .runtime/api/{workspace,materials,styles}.db │
└────────────────────────────────┬────────────────────────────────────────┘
                                 │ spawn / resume session
                                 ▼
┌─────────────────────────────────────────────────────────────────────────┐
│            DeepSeek Harness (@deepseek-ai/dsh, apps/dsh)                │
│  novel-headless.yml · compaction-basic · 5 on-demand novel-* skills     │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 环境前置条件

| 依赖 | 最低版本 | 说明 |
| --- | --- | --- |
| **Python** | `>= 3.12` | 后端 FastAPI、MCP Server 与 SQLite 服务（本地已验证 `3.14.5`） |
| **uv** | 最新稳定版 | Python 包与虚拟环境管理（[安装指南](https://docs.astral.sh/uv/getting-started/installation/)） |
| **Node.js** | `>= 24.x` | `@deepseek-ai/dsh` 与 Next.js 前端运行时（本地已验证 `v24.15.0`） |
| **npm** | 随 Node 安装 | 安装 `apps/dsh` 与 `apps/web` 依赖 |
| **DeepSeek API Key** | — | 前往 [DeepSeek 开放平台](https://platform.deepseek.com/) 申请 |

检查本机版本：

```bash
python --version   # >= 3.12
uv --version
node -v            # >= v24.x
```

---

## 快速启动（一键脚本）

> 仓库已提供自动检查环境、安装依赖并同时启动前后端的一键脚本（首次运行需联网下载依赖）：

- **Windows (PowerShell)**：
  ```powershell
  .\start.ps1
  ```
- **macOS / Linux (Bash)**：
  ```bash
  chmod +x start.sh && ./start.sh
  ```

启动后访问 **http://127.0.0.1:3000**，即可在右上角 **模型与 API** 中直接填写 API Key 并动态拉取模型列表。

---

## 完整安装步骤（手动）

### Windows (PowerShell)

```powershell
# 1. 克隆仓库
git clone https://github.com/sixue-yang/WriterAgent.git WriterAgent
cd WriterAgent

# 2. 安装 Python 后端与 MCP 依赖
uv sync

# 3. 安装 DeepSeek Harness 运行时（需要 Node.js >= 24）
Push-Location apps\dsh
npm install
Pop-Location

# 4. 安装 Next.js 前端依赖
Push-Location apps\web
npm install
Pop-Location

# 5. 创建环境变量配置并填入 DEEPSEEK_API_KEY
Copy-Item .env.example .env
# 编辑 .env，设置 DEEPSEEK_API_KEY=sk-your-key
```

### macOS / Linux (Bash)

```bash
# 1. 克隆仓库
git clone https://github.com/sixue-yang/WriterAgent.git WriterAgent
cd WriterAgent

# 2. 安装 Python 后端与 MCP 依赖
uv sync

# 3. 安装 DeepSeek Harness 运行时（需要 Node.js >= 24）
(cd apps/dsh && npm install)

# 4. 安装 Next.js 前端依赖
(cd apps/web && npm install)

# 5. 创建环境变量配置并填入 DEEPSEEK_API_KEY
cp .env.example .env
# 编辑 .env，设置 DEEPSEEK_API_KEY=sk-your-key
```

### API Key 配置说明

推荐直接启动后在页面右上角 **模型与 API** 弹窗中配置服务商预设、API Base URL、API Key 并点击 **拉取模型列表** 动态选择模型（保存于 `.runtime/api/llm_settings.json`，下一轮对话即时生效，无需重启）。

也可以在项目根目录 `.env` 中通过环境变量预置（二选一）：

```dotenv
# 方式一：直接填写 Key（推荐）
DEEPSEEK_API_KEY=sk-your-deepseek-api-key

# 方式二：指向本机密钥文件路径（适合多项目共享密钥）
# DEEPSEEK_API_KEY_FILE=/path/to/deepseek.key

WRITER_DSH_PROVIDER=deepseek-official
WRITER_DSH_MODEL=deepseek-chat
```

> 如需在初始化空数据库时自动灌入示例书《雾城回响》，可在 `.env` 中设置 `WRITER_AGENT_SEED_DEMO=1`；默认为 `0`，保持干净空书架。

---

## 启动与健康检查

需要打开**两个终端窗口**分别启动后端和前端：

### 终端 1：启动 FastAPI + `/mcp` + DSH 后端

```bash
uv run uvicorn apps.api.writer_agent_api.main:app --host 127.0.0.1 --port 8000 --reload
```

### 终端 2：启动 Next.js 前端工作台

Windows PowerShell：

```powershell
Set-Location apps\web
$env:NEXT_PUBLIC_WRITER_AGENT_API = "http://127.0.0.1:8000"
npm run dev -- --port 3000
```

macOS / Linux Bash：

```bash
cd apps/web
NEXT_PUBLIC_WRITER_AGENT_API=http://127.0.0.1:8000 npm run dev -- --port 3000
```

### 环境自检

访问以下端点确认服务和 DSH 运行时已就绪：

- `GET http://127.0.0.1:8000/api/health` → `{"status": "ok"}`
- `GET http://127.0.0.1:8000/api/chat/status` → 预期包含 `"configured": true` 且 `"dshReady": true`

打开浏览器访问 **http://127.0.0.1:3000** 即可进入书架欢迎页。顶栏右上角会实时显示环境就绪状态；若缺少 Key 或未安装 `apps/dsh` 依赖，页面会直接弹出对应修复指令。

---

## 核心使用指南

### 1. 从书架开书与渐进式对话

1. 首次进入 `/` 会看到干净的 **书架 / 开一本新书** 向导（不会默认生成《未命名小说》）。
2. 输入书名（可选填题材、一句话故事核及预设风格包），点击 **创建并进入工作台**。
3. 在左侧 AI 搭档中直接聊点子（或点击快捷引导卡），AI 会按需触发 `novel-spark`、`novel-character`、`novel-outline`、`novel-draft`、`novel-deslop` 技能并实时同步到右侧画布。
4. 点击顶栏左上角 **W** 图标或书名下拉菜单中的 **返回全部书架** 可随时切换或管理多部作品。

### 2. 提取目标作品风格包（自动植入文风）

1. 点击顶栏 **素材**（或书架右上角 **风格包与语料库**），停留在 **风格包** 视图。
2. 点击 **提取作品风格**，粘贴 1–5 章代表性原文（推荐 500–8000 字）或上传 `.txt` / `.md` 文件。
3. 系统自动计算句长/短句率/对话比指纹、生成声音宪法，并将微场景范例写入 FTS5 `trigram` 索引。
4. 绑定到当前小说后，每次 AI 调用 `get_writing_brief` 写正文时会自动植入 `style_anchor` 与同场景微范例。

### 3. 0-Token 去 AI 味扫描与单段精修

1. 在 **写作** 视图打开章节正文，点击编辑器工具栏中的 **风格 / 去 AI 扫描**（零 Token 消耗）。
2. 即时查看：
   - 去 AI 味得分与命中的套话明细；
   - 与目标风格包的节奏偏差（句长、短句率、对话比）；
   - 防抄袭 10 字 N-gram 重合告警；
   - 热点问题段落列表，支持一键发送至左侧 AI 搭档做定点精修。

### 4. 外部 MCP 客户端独立接入

WriterAgent 的小说创作能力可独立挂载到外部 `dsh`（Web / Desktop / CLI）、Claude Code、Cursor、Cherry Studio 等任意 MCP 客户端：

- **零克隆 `uvx` 直连**（推荐，无需 Node 或启动 FastAPI）：
  ```bash
  uvx --from git+https://github.com/sixue-yang/WriterAgent.git writer-agent-mcp --transport stdio
  ```
- **Streamable HTTP**（可视化工作台后端已启动时推荐）：挂载 `http://127.0.0.1:8000/mcp`
- **本地仓库 `stdio` CLI**：`uv run writer-agent-mcp --transport stdio`
- 支持 `--data-dir <path>` 指定 SQLite 数据目录（`uvx` 模式下默认 `~/.writer-agent`）；DeepSeek Harness 外部挂载模板见 [apps/dsh/cordis.patch.example.yml](apps/dsh/cordis.patch.example.yml)。

---

## 目录结构与数据存储

```text
apps/
  api/                  FastAPI 后端、22 工具 MCP Server (/mcp)、StyleService
    writer_agent_api/
      mcp/              MCP 工具定义与 stdio/HTTP 入口
      routers/          REST 路由 (workspace / materials / styles / chat)
      services/         Workspace / Material / Style / DshRunner 核心服务
    tests/              pytest 单元与冒烟测试
  dsh/                  DeepSeek Harness 运行时配置
    novel-headless.yml  精简插件、隔离技能、压缩与裁剪策略
    AGENTS.md           渐进式共创运行时约束
    skills/             5 个按需加载的阶段技能 (novel-*)
    cordis.patch.example.yml
  web/                  Next.js App Router 前端 (Warm Paper Editorial UI)
    src/app/            路由 (书架 /, 工作室 /projects/[id], 素材 /import-board)
    src/components/     双栏壳、对话面板、书架、编辑器、资产/图谱/素材组件
    src/stores/         Zustand 工作区与画布联动状态
.runtime/api/           本机 SQLite 持久化（已在 .gitignore 忽略）
  workspace.db          项目、章节、角色、关系、卷/章纲、伏笔、对话
  materials.db          语料库与素材项
  styles.db             风格包、项目绑定与 FTS5 trigram 微范例索引
```

---

## 开发验证命令

```bash
# 后端全量测试（stub 模式，不消耗真实 API Token）
WRITER_AGENT_LLM_MODE=stub uv run pytest apps/api/tests -q

# 前端 TypeScript 类型检查
cd apps/web && npm run typecheck
```

Windows PowerShell 运行后端测试：

```powershell
$env:WRITER_AGENT_LLM_MODE = "stub"
uv run pytest apps/api/tests -q
```

> **提示**：执行 `apps/api/tests/test_phase1_api_smoke.py` 时会向默认运行库写入 `crud-smoke` / `workflow-smoke` 等测试项目；测试结束后可在书架中直接删除，或使用独立测试数据库路径。

---

## 常见问题排查

| 问题 | 排查与解决 |
| --- | --- |
| `dshReady: false` | 检查 `node -v` 是否 `>= v24.x`，并确认已在 `apps/dsh` 目录执行过 `npm install`（存在 `apps/dsh/node_modules/@deepseek-ai/dsh`）。 |
| `configured: false` | 检查项目根目录 `.env` 是否已配置 `DEEPSEEK_API_KEY`（或有效的 `DEEPSEEK_API_KEY_FILE`），修改后需重启 FastAPI 后端。 |
| 前端提示后端未连接 | 确认后端运行在 `http://127.0.0.1:8000` 且未被占用，前端启动时正确设置了 `NEXT_PUBLIC_WRITER_AGENT_API`。 |
| 端口 `3000` / `8000` 冲突 | 修改启动参数 `--port`，并同步调整 `NEXT_PUBLIC_WRITER_AGENT_API`。 |
| 想重置全部本地数据 | 停止后端后删除 `.runtime/api/*.db`（会清空本机全部小说、素材与风格包，请先备份）。 |
| Windows 中文编码异常 | 编辑中文文档请使用 UTF-8 编辑器、Node `fs.writeFileSync(..., "utf8")` 或 Python `Path.write_text(..., encoding="utf-8")`，避免在 PowerShell 字符串中直接内嵌大段中文。 |

---

## 参与贡献与许可证

- 贡献流程与提交规范见 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 本项目采用 [Apache License 2.0](LICENSE) 开源许可。
