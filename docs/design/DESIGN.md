# WriterAgent 设计系统与视觉规范（DESIGN.md）

| 文档属性 | 内容 |
| --- | --- |
| **文档版本** | `v1.3.0`（完整锁定 `.dark` 温润墨纸夜间护眼主题、主按钮双主题反色 Token 与 Canvas/SVG 暗色读取契约） |
| **创建日期** | 2026-12-25（2026-12-26 升级至 v1.3.0） |
| **责任人** | UI 设计师（`bot:UI设计师UI-AGY-DEV`） |
| **适用范围** | `apps/web` 全站前端 UI（双主题正式生效：Warm Paper 浅色暖纸 + Warm Ink 夜间墨纸） |
| **关联文档** | `docs/prd/writer-agent-v1.3-prd.md`、`docs/design/writer-agent-v1.3-ui-spec.md`（及 v1.1 / v1.2 历史规格） |

---

## 一、设计哲学与产品审美定位

WriterAgent 是**面向独立中文网文作者的个人 AI 小说生成助手**。视觉系统围绕「**Warm Paper（暖白纸感书房）**」建立，遵循四条核心原则：

1. **纸面沉浸优先**：以温润米白纸面承载长篇中文正文，剥离工程师后台感与高饱和荧光色，让作者可连续码字数小时不疲劳。
2. **克制的品牌强调**：以陶土棕（Terracotta `#C25934`）标识品牌、AI 协作与激活状态；以墨黑（Ink `#1C1917`）承载高置信度主行动点，避免页面色彩失焦。
3. **渐进式显露（Progressive Disclosure）**：先给清爽核心操作，将辅助工具（摘要、历史、一致性、伏笔、体检）收口于按需滑出的抽屉，避免信息过载。
4. **安全感与可预期性**：保存态、锁章保护、AI 中断、危险操作确认均具备一目了然的语义色与焦点反馈，绝不静默丢稿或误删数据。

---

## 二、语义色板与 Token 体系

> **强制约束**：自 v1.1 起，所有新增与重构组件**严禁直接硬编码散落 hex 色值**，优先消费语义 CSS 变量或对应的 Tailwind 语义类。

### 2.1 双主题完整语义色板（Warm Paper 浅色暖纸 & Warm Ink `.dark` 夜间墨纸，v1.3 正式生效）

| 语义分类 | CSS Variable | Light 浅色暖纸 | Dark 夜间墨纸（`.dark`） | 典型用途 |
| --- | --- | --- | --- | --- |
| **画布底色** | `--paper` | `#FBF9F5` | `#171513` | 页面与画布主背景 |
| **侧栏/次级底色** | `--parchment` | `#F4F1EA` | `#1F1C19` | 左侧对话栏、章节树、设定树底色 |
| **卡片/纸面底色** | `--card` | `#FFFFFF` | `#24201C` | 正文纸面、悬浮卡片、弹窗、抽屉背景 |
| **下沉控件底色** | `--sunken` | `#F7F5F0` | `#2B2622` | 输入框默认底色、次级 Hover 背景 |
| **分段器/胶囊槽** | `--track` | `#EFECE5` | `#2F2A25` | 顶栏导航槽、二级 Tab 槽、微标槽 |
| **用户对话气泡底（v1.3）** | `--bubble-user` | `#E9E4DA` | `#312B25` | 左侧对话区「我」气泡底色（替换硬编码 `#E9E4DA`） |
| **主文字（墨黑/暖白）** | `--ink` | `#1C1917` | `#F5F2EC` | 标题、正文、强视觉层级文字（注意：主按钮禁用 `bg-ink text-white`，改用下方 `--btn-primary-*`） |
| **次级文字** | `--ink-secondary` | `#57534E` | `#C7C0B6` | 副标题、标签、次按钮文字 |
| **辅助说明文字** | `--ink-muted` | `#6E6860` | `#A69E93` | 时间戳、字数统计、次要提示（深浅均满足 WCAG AA ≥ 5.2:1） |
| **占位符文字** | `--ink-placeholder` | `#78716C` | `#948C82` | Input / Textarea / TipTap placeholder（深浅均 ≥ 4.5:1） |
| **主按钮底色（v1.3 必用）** | `--btn-primary-bg` | `#1C1917` | `#F0EAE0` | Primary 主行动按钮背景（彻底解决 `.dark` 下 `bg-ink text-white` 白底白字不可见缺陷） |
| **主按钮悬浮底（v1.3）** | `--btn-primary-hover` | `#292524` | `#FFFFFF` | Primary 主行动按钮 Hover 态 |
| **主按钮文字（v1.3 必用）** | `--btn-primary-fg` | `#FFFFFF` | `#171513` | Primary 主行动按钮文字（Light ~17:1 / Dark ~15.8:1） |
| **默认边框** | `--border` | `#E8E3D9` | `#36302A` | 卡片描边、区域分割线 |
| **强边框** | `--border-strong` | `#DDD6C9` | `#474038` | 输入框边框、按钮描边 |
| **品牌主色** | `--accent` | `#C25934` | `#E68560` | 品牌标识、AI 动作、选中态高亮（Dark 在 `--accent-soft` 上 ≥ 5.2:1） |
| **品牌悬浮色** | `--accent-hover` | `#AA4928` | `#F09673` | 品牌主色 Hover 态 |
| **品牌浅底** | `--accent-soft` | `#FAF0EA` | `#3A241B` | AI 胶囊底色、划词浮条、激活微标底色 |
| **品牌浅边** | `--accent-border` | `#EED2C3` | `#63392A` | 品牌浅底卡片与胶囊描边 |
| **成功色** | `--success` | `#2F7D57` | `#4ADE80` | 已保存圆点、服务在线、环境就绪 |
| **成功浅底** | `--success-soft` | `#ECF7F1` | `#162E23` | 已完成步骤、就绪胶囊底色 |
| **成功浅边** | `--success-border` | `#CBEAD9` | `#244F3B` | 成功态胶囊/卡片描边 |
| **警告色** | `--warn` | `#B45309` | `#F59E0B` | 未保存圆点、环境提醒、本地草稿提示 |
| **警告深字** | `--warn-ink` | `#92400E` | `#FCD34D` | 警告横幅标题与正文 |
| **警告浅底** | `--warn-soft` | `#FEFBF3` | `#332614` | 本地草稿恢复条、未就绪提示条底色 |
| **警告浅边** | `--warn-border` | `#EED9A8` | `#5C431E` | 警告横幅描边 |
| **危险色（主按钮底）** | `--danger` | `#C0394D` | `#D93850` | 永久删除按钮底色、报错图标（Dark 白字对比度 ≥ 5.0:1） |
| **危险悬浮色** | `--danger-hover` | `#A82E40` | `#E5485F` | 危险主按钮 Hover 态 |
| **危险深字** | `--danger-ink` | `#9F1239` | `#FDA4AF` | 报错卡片、防洗稿高危告警高对比文字 |
| **危险浅底** | `--danger-soft` | `#FDF2F4` | `#38181F` | 报错条、防洗稿高危告警底色 |
| **危险浅边** | `--danger-border` | `#F3CFD5` | `#6B2837` | 报错条、高危告警描边 |
| **定稿锁定色** | `--locked` | `#6D28D9` | `#C4B5FD` | `locked` 章节锁图标、状态点与文字（Dark ≥ 8.0:1） |
| **定稿锁定浅底** | `--locked-soft` | `#F5F3FF` | `#261E3B` | `locked` 顶部只读提示横幅底色 |
| **定稿锁定浅边** | `--locked-border` | `#DDD6FE` | `#4C3A78` | `locked` 横幅与状态胶囊描边 |
| **Diff 新增行底** | `--diff-add-bg` | `#EAF6EF` | `#143022` | 红绿 Diff 新增段落/行底色（深浅均 WCAG AA ≥ 6.2:1） |
| **Diff 新增词强调** | `--diff-add-strong` | `#C2E8D2` | `#1F4D35` | 红绿 Diff 词级新增高亮底色 |
| **Diff 新增文字** | `--diff-add-ink` | `#165B38` | `#86EFAC` | 红绿 Diff 新增标记与文字色 |
| **Diff 删除行底** | `--diff-del-bg` | `#FDECEE` | `#3B171E` | 红绿 Diff 删除段落/行底色（深浅均 WCAG AA ≥ 6.0:1） |
| **Diff 删除词强调** | `--diff-del-strong` | `#F8C9D0` | `#61222E` | 红绿 Diff 词级删除高亮底色 |
| **Diff 删除文字** | `--diff-del-ink` | `#9F1239` | `#FDA4AF` | 红绿 Diff 删除标记与删除线文字色 |
| **段落脉冲高亮** | `--highlight-pulse` | `rgba(194, 89, 52, 0.18)` | `rgba(230, 133, 96, 0.26)` | 0-Token / 主编审稿点击定位正文 2.5s 柔和脉冲 |
| **滚动条滑块（v1.3）** | `--scrollbar-thumb` | `#D6CFC2` | `#474038` | 全局细滚动条默认色（Hover：`#BDB5A6` / `#5E564C`） |
| **Canvas / 图表辅助（v1.3）** | `--canvas-edge` / `--canvas-label-bg` / `--chart-grid` | `rgba(120,113,108,0.35)` / `rgba(251,249,245,0.92)` / `#E8E3D9` | `rgba(199,192,182,0.34)` / `rgba(23,21,19,0.92)` / `#36302A` | 关系图谱 Canvas 连线与标签底、本地统计 SVG 网格线（通过 `getComputedStyle` 动态读取） |

### 2.2 WCAG AA 对比度底线（硬约束）

- **正文与可交互文案**：对比度 **≥ 4.5:1**。
- **大号标题（≥ 18px 粗体 / ≥ 24px 常规）与功能图标**：对比度 **≥ 3.0:1**。
- **已废弃低对比色值**：旧版中广泛用于辅助说明与占位符的 `#A8A29E`（在 `#FBF9F5` 上约 2.4:1）与 `#C7BFAF`（约 1.7:1）**禁止再用于可读文字**，仅允许用于纯装饰性图标或虚线边框；所有文字级提示统一迁移至 `--ink-muted`（`#6E6860`，在 `#FBF9F5` 上对比度约 **5.2:1**）或 `--ink-placeholder`（`#78716C`，约 **4.6:1**）。

### 2.3 Tailwind 映射补齐契约

旧版 `tailwind.config.ts` 引用了未定义的 `--bg / --fg / --surface / --font-body / --font-mono`。v1.1 须在 `globals.css` 与 `tailwind.config.ts` 中对齐以下映射（保持向下兼容）：

```css
/* globals.css :root 补充与统一别名 */
:root {
  --font-body: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", Inter, system-ui, -apple-system, sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;

  /* 语义别名（与 tailwind.config.ts 精确对应） */
  --bg: var(--paper);
  --fg: var(--ink);
  --surface: var(--card);
}
```

```ts
// tailwind.config.ts theme.extend.colors 推荐语义扩展
colors: {
  paper: 'var(--paper)',
  parchment: 'var(--parchment)',
  card: 'var(--card)',
  sunken: 'var(--sunken)',
  track: 'var(--track)',
  ink: {
    DEFAULT: 'var(--ink)',
    secondary: 'var(--ink-secondary)',
    muted: 'var(--ink-muted)',
    placeholder: 'var(--ink-placeholder)',
  },
  border: {
    DEFAULT: 'var(--border)',
    strong: 'var(--border-strong)',
  },
  accent: {
    DEFAULT: 'var(--accent)',
    hover: 'var(--accent-hover)',
    soft: 'var(--accent-soft)',
    border: 'var(--accent-border)',
  },
  success: { DEFAULT: 'var(--success)', soft: 'var(--success-soft)', border: 'var(--success-border)' },
  warn: { DEFAULT: 'var(--warn)', ink: 'var(--warn-ink)', soft: 'var(--warn-soft)', border: 'var(--warn-border)' },
  danger: { DEFAULT: 'var(--danger)', hover: 'var(--danger-hover)', ink: 'var(--danger-ink)', soft: 'var(--danger-soft)', border: 'var(--danger-border)' },
  locked: { DEFAULT: 'var(--locked)', soft: 'var(--locked-soft)', border: 'var(--locked-border)' },
  // 保留兼容别名
  background: 'var(--bg)',
  foreground: 'var(--fg)',
  surface: 'var(--surface)',
}
```

> **v1.3 暗色主题首屏防白闪与 Canvas 规范**：
> 1. `apps/web/src/app/layout.tsx` 须移除 `<body>` 硬编码 `bg-[#FBF9F5] text-[#1C1917]` 改为 `bg-paper text-ink`，并在 `<head>` 注入同步内联初始化脚本（读 `localStorage['writeragent.theme']` 及 `matchMedia('(prefers-color-scheme: dark)')` 立即切换 `document.documentElement.classList.toggle('dark', ...)`），并给 `<html>` 加 `suppressHydrationWarning`，实现夜间刷新零白闪（0 FOUC）；
> 2. Tailwind 同步新增 `bubble-user: 'var(--bubble-user)'` 与 `btn-primary: { DEFAULT: 'var(--btn-primary-bg)', hover: 'var(--btn-primary-hover)', fg: 'var(--btn-primary-fg)' }`；
> 3. `RelationsGraphPanel.tsx` 等 Canvas 绘制组件须通过 `MutationObserver` 监听 `document.documentElement` 的 `class` 变化并实时调用 `getComputedStyle(document.documentElement)` 读取 `--ink`、`--ink-secondary`、`--card`、`--canvas-edge`、`--canvas-label-bg` 重绘，严禁写死 `#1C1917` / `#FFFFFF` / `rgba(251,249,245,0.92)`。

---

## 三、字体、字阶与排版规范

### 3.1 字体栈
- **UI 与正文**：`var(--font-body)`（优先苹方/冬青黑/微软雅黑，保证 Windows 与 macOS 中文清晰度）。
- **代码/模型 ID/编号**：`var(--font-mono)`（仅用于 `baseUrl`、`model ID`、伏笔编号 `F001`、快捷键徽标 `Ctrl+S` 等）。

### 3.2 字阶与行高

| 层级 | 字号 | 字重 | 行高 | 适用场景 |
| --- | --- | --- | --- | --- |
| **Display / 书名题头** | `24px ~ 28px` | `600` | `1.3` | 书架标题、总览书名 `H1` |
| **Chapter / 章节标题** | `22px` | `600` | `1.35` | 编辑器章节主标题 |
| **Section / 弹窗标题** | `16px ~ 18px` | `600` | `1.4` | 模态框标题、抽屉标题、分节标题 |
| **Editor Prose / 小说正文** | `16px` | `400` | `1.95` | TipTap 居中纸面正文（`letter-spacing: 0.01em`，单栏最大宽度 `780px`） |
| **Body UI / 常规界面** | `13px ~ 14px` | `400 / 500` | `1.6` | 对话气泡、表单输入、列表项、卡片正文 |
| **Control / 按钮与工具栏** | `12px` | `500` | `1.4` | 按钮、Tab、下拉菜单项、横幅文案 |
| **Meta / 状态微标** | `11px` | `500` | `1.4` | 保存状态胶囊、字数、时间戳、角色标签 |

> **最小字号底线**：可读信息与交互按钮文字**不得小于 `11px`**；`10px` 仅限纯装饰性英文副标题（如抽屉 `subtitle`）。

---

## 四、间距栅格、圆角、阴影与层级（Z-Index）

### 4.1 间距与圆角
- **基准步长**：`4px`（常用 `gap-1.5` 6px、`gap-2` 8px、`gap-3` 12px、`gap-4` 16px、`p-5` 20px、`p-6` 24px）。
- **顶栏高度**：工作台主顶栏 `52px`（`h-[52px]`），书架顶栏 `56px`（`h-14`），工作区二级工具栏 `44px`（`h-11`）。
- **圆角体系**：
  - 欢迎大卡片：`rounded-3xl`（`24px`）
  - 常规卡片 / 弹窗 / 正文纸面：`rounded-2xl`（`16px`）
  - 输入框 / 按钮 / 下拉菜单 / 横幅：`rounded-xl`（`12px`）
  - 紧凑工具栏按钮 / 列表行：`rounded-lg`（`8px`）
  - 状态胶囊 / 题材标签：`rounded-full`

### 4.2 阴影（暖色低对比）
- **卡片微投影**：`shadow-[0_1px_3px_rgba(28,25,23,0.03)]`
- **悬浮卡片投影**：`shadow-[0_6px_20px_rgba(28,25,23,0.06)]`
- **下拉菜单投影**：`shadow-[0_12px_32px_rgba(28,25,23,0.10)]`
- **模态框 / 抽屉投影**：`shadow-[0_20px_50px_rgba(28,25,23,0.16)]`

### 4.3 Z-Index 层级契约

| 层级 | Z-Index | 组件 |
| --- | --- | --- |
| Sticky 顶栏 | `z-40` / `z-50` | `BookshelfHome` header / `AppShell` header |
| 顶栏下拉菜单 & 遮罩 | `z-50`（遮罩）/ `z-60`（菜单） | 切书菜单、更多菜单、单章导出菜单 |
| 编辑器/设定滑出抽屉 | `z-[200]` | `DrawerShell`（摘要 / 历史 / 一致性 / 伏笔 / 体检 / 红绿 Diff 审阅抽屉 / 伏笔详情抽屉） |
| 全局业务弹窗（Modal） | `z-[300]` | 新建小说弹窗、模型与 API 弹窗、导出整书/设定集弹窗、老书 `.txt` 导入向导弹窗、新增/编辑人物关系弹窗（支持从抽屉内唤起并浮于抽屉之上） |
| 全局通知条（Toast） | `z-[9999]` | `ToastProvider`（支持带动作按钮，最多 3 条垂直有序堆叠，不被抽屉与弹窗遮挡） |
| 确认/危险拦截弹窗 | `z-[10000]` | `ConfirmProvider`（最高层，覆盖所有抽屉与业务弹窗；`Esc` 捕获阶段优先拦截） |

> **v1.2 全局栈式 `Esc` 契约（`handleGlobalModalEscape`）**：所有抽屉、全局弹窗与 `ConfirmDialog` 统一注册至全局 LIFO 栈管理器；单次按 `Esc` 仅关闭当前栈顶一层（例如「抽屉 → 设置弹窗 → 危险确认弹窗」三层叠加时，第 1 次 `Esc` 仅关闭 `ConfirmDialog`，绝不穿透误关底层弹窗或抽屉）。

---

## 五、基础组件原语与复用约束

v1.1 编码阶段须收敛重复样式，禁止跨业务模块反向导入样式（如 `VolumeOutlineEditor` 不应从 `CharacterEditDrawer` 导入 `inputCls`），建议统一在 `components/ui/` 中沉淀以下原语规范：

### 5.1 按钮层级（Button Hierarchy）

| 变体 | 背景 / 边框 / 文字 | 使用场景 | 禁用态 |
| --- | --- | --- | --- |
| **Primary（主行动）** | `bg-btn-primary text-btn-primary-fg hover:bg-btn-primary-hover`（Light 墨黑底白字 / Dark 暖白底深墨字） | 保存、创建、下载文件、确认提交（单区域最多 1 个） | `disabled:opacity-45 disabled:cursor-not-allowed` |
| **Accent（AI / 品牌协作）** | `bg-accent-soft border-accent-border text-accent hover:bg-[#F3DFD3]` | AI 续写本章、去 AI 味、恢复本地草稿等引导态动作 | 同上 |
| **Secondary（次要动作）** | `bg-card border-border text-ink-secondary hover:bg-sunken hover:text-ink` | 取消、导出本章、刷新、辅助操作 | 同上 |
| **Ghost（轻量工具）** | `bg-transparent text-ink-secondary hover:bg-track hover:text-ink` | 抽屉图标、工具条 Pill、关闭按钮 | 同上 |
| **Danger（高危破坏）** | `bg-danger text-white hover:bg-danger-hover` | 永久删除确认按钮（仅限二次确认弹窗内） | 同上 |
| **Locked-Unlock（解锁动作）** | `bg-card border-locked-border text-locked hover:bg-locked-soft` | 定稿锁定横幅内的「解锁章节」按钮 | 同上 |

> **禁用态必填规则**：所有可能进入 `disabled` 状态的按钮，**必须通过 `title` 属性明确说明不可点击原因**（如「本章已定稿锁定，请先解锁」「本书暂无章节可导出」），避免用户困惑。

### 5.2 输入框与表单（Form Inputs）
- 默认态：`rounded-xl border border-border-strong bg-paper px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-placeholder`
- 聚焦态：`focus:border-accent/60 focus:bg-card focus:outline-none`
- 只读/禁用态：`disabled:bg-parchment/70 disabled:text-ink-muted disabled:cursor-not-allowed`
- 校验报错态：`border-danger focus:border-danger` + 下方 `text-[11px] text-danger-ink` 明确原因。

### 5.3 弹窗（Modal & ConfirmDialog）与抽屉（DrawerShell）
- 必须携带无障碍属性：`role="dialog"`、`aria-modal="true"`、`aria-labelledby`。
- 必须支持 **`Esc` 键关闭**（除非正在执行不可中断的提交操作）。
- **危险确认弹窗铁律**：当 `danger === true` 或涉及「放弃未保存修改」时，**默认键盘焦点必须落在【取消 / 继续编辑】安全按钮上**，并呈现清晰可见的 Focus Ring（`focus-visible:outline-2 focus-visible:outline-accent/60 focus-visible:outline-offset-2`），确保误敲回车绝不触发破坏操作。

### 5.4 全局通知（Toast）
- 支持可选动作按钮 `action?: { label: string; onClick: () => void }`，用于「未配 API Key」「Diff 应用后撤销回滚」等可一步响应的场景（带 Action 的 Toast 默认停留 `6500ms`）。
- **多 Toast 有序堆叠规范（v1.2）**：容器位于右上角 `fixed right-4 top-16 z-[9999] flex flex-col gap-2`（间距 `8px`），**同时最多展示 3 条**；新 Toast 平滑入场，超过 3 条时自动挤出最早一条（优先保留带 `action` 的未过期待撤销通知），严禁重叠遮挡或瞬间冲掉前一条。
- 视觉规范：白底 + 左侧 `4px` 语义色条 + 图标 + 文案 + 右侧紧凑圆角 Action 按钮（`border-border-strong bg-paper text-ink font-medium hover:bg-accent-soft hover:text-accent`）+ 关闭 `X`。

### 5.5 无障碍（A11y）与动效约束
- **Focus Ring 统一**：所有可聚焦元素沿用全局 `:focus-visible { outline: 2px solid rgba(194, 89, 52, 0.55); outline-offset: 2px; }`；危险确认弹窗默认聚焦按钮额外使用 `ring-2 ring-accent/40 ring-offset-1` 确保弹窗打开瞬间肉眼可见焦点所在。
- **Hover-only 控件禁用原则**：任何删除、导出、复制等图标按钮**严禁纯 `opacity-0 group-hover:opacity-100`**；至少必须满足 `focus-visible:opacity-100`，且在触屏/窄屏下默认可见（`opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100`）；高频核心操作（如导出、已中断气泡复制）常驻可见（静态态可用柔和灰度，hover 加深）。
- **动效节制**：微交互过渡统一 `150ms ~ 200ms ease-out`；全局遵守 `@media (prefers-reduced-motion: reduce)`；Canvas 力导向图在静止后自动停止 `requestAnimationFrame`，在 `reduced-motion` 下以静态收敛布局单帧渲染。
