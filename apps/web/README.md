# WriterAgent Web

## 定位
WriterAgent 前端界面。Next.js 15 + React + TypeScript，提供小说项目管理、Agent 对话、资产层级编辑、素材库管理、阶段门进度等 UI。

## 前置依赖
```bash
cd apps/web
npm install
```

## 环境变量
在 `apps/web/.env.local` 中设置（不设置则默认 `http://127.0.0.1:8000`）：
```
NEXT_PUBLIC_WRITER_AGENT_API=http://127.0.0.1:8000
```

## 启动
```bash
cd apps/web

# 开发模式（热更新）
npm run dev

# 生产模式（需先 build）
npm run build
npm start
```

访问 http://localhost:3000

## 技术栈
- Next.js 15 App Router
- React 19 + TypeScript
- Tailwind CSS
- Zustand 全局状态 / TanStack Query

## 页面路由
- `/` — 项目列表 + 全局导航
- `/projects/[projectId]` — 项目仪表盘 + 设定资产
- `/projects/[projectId]/editor/[chapterId]` — 章节编辑器（Tiptap）

## 主要模块
- `src/lib/api/writer-agent-api.ts` — API 客户端（SSE 流式聊天、CRUD、评分）
- `src/stores/workspace-store.ts` — Zustand 全局状态（上下文 + 资产版本联动 F7）
- `src/components/chat/ContextChatPanel.tsx` — Agent 聊天面板（含 Plan/Score/Approval UI）
- `src/components/chat/PhaseGuide.tsx` — 阶段动态引导条
- `src/components/app-shell/StageGateBar.tsx` — 9 阶段门进度条（硬 gating）
- `src/components/asset-hierarchy/AssetTree.tsx` — 资产层级树（卷/角色/伏笔/大纲）
- `src/components/relations/RelationsGraphPanel.tsx` — 角色关系力导向图
- `src/components/editor/ChapterEditorClient.tsx` — 章节编辑器（Tiptap 富文本）
- `src/components/dashboard/ProjectDashboard.tsx` — 项目总览统计

## 验证
```bash
npm run typecheck    # TypeScript 类型检查
npm run lint         # ESLint
```
