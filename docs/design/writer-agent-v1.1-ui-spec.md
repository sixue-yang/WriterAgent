# WriterAgent v1.1 页面交互与 UI 规格书

| 文档属性 | 内容 |
| --- | --- |
| **文档版本** | `v1.1.0` |
| **创建日期** | 2026-12-25 |
| **责任人** | UI 设计师（`bot:UI设计师UI-AGY-DEV`） |
| **上游 PRD** | `docs/prd/writer-agent-v1.1-prd.md`（`v1.0.0`，AC-01 ~ AC-32） |
| **设计系统** | `docs/design/DESIGN.md`（`v1.1.0`） |
| **下游协作** | 研发主管（编码实现）、运营增长专家（文案长度与口径）、测试工程师（QA 验收）、UI Stage 6 像素级终验 |

---

## 一、v1.1 UI 改造范围与组件映射

本期围绕「**止血与信任底线**」聚焦以下 7 个高优先级 UI/UX 改造域（严守 PRD 2.3 节 Out of Scope，不引入 v1.2/v1.3 功能蔓延）：

| 编号 | 改造域 | 对应 PRD / AC | 涉及前端组件（参考路径） |
| --- | --- | --- | --- |
| **UI-01** | 编辑器保存五态机、本地草稿恢复条与脏状态拦截 | M1-2 / AC-04 ~ AC-09 | `ChapterEditorClient.tsx`、`AppShell.tsx`、`WorkbenchMain.tsx` |
| **UI-02** | 定稿 `locked` 真只读态、锁定横幅与显式解锁 | M1-2 / AC-10, AC-11 | `ChapterEditorClient.tsx`、`AppShell.tsx`（含 `ChapterStatusStrip`） |
| **UI-03** | 未配 API Key 拦截引导（Toast Action + 抽屉空错态）与安全导入/清 Key 确认 | M1-1, M1-2, M1-4 / AC-01, AC-02, AC-16, AC-22, AC-23 | `toast.tsx`、`ChapterEditorClient.tsx`、`ModelApiSettingsPanel.tsx`、`MaterialImportClient.tsx` |
| **UI-04** | 危险确认弹窗默认聚焦「取消」与全站弹窗/抽屉无障碍基线 | M1-2 / AC-16 | `confirm-dialog.tsx`、`ChapterEditorClient.tsx`、`AppShell.tsx`、`ModelApiSettingsPanel.tsx` |
| **UI-05** | 单章与整书导出（TXT / MD）入口、弹窗与四态规范 | M1-5 / AC-29, AC-30 | `BookshelfHome.tsx`、`AppShell.tsx`、`ChapterEditorClient.tsx`、新增 `ExportModal` |
| **UI-06** | 聊天区停止生成保留态、历史向上分页与记忆同步轻状态 | M1-2, M1-3 / AC-14, AC-15, AC-18, AC-19 | `ContextChatPanel.tsx`、`ChapterEditorClient.tsx`（摘要抽屉） |
| **UI-07** | 角色卡深层字段不失焦、关系图谱空态恢复与节能渲染 | M1-2, M1-4 / AC-12, AC-28 | `CharacterEditDrawer.tsx`、`RelationsGraphPanel.tsx` |

---

## 二、UI-01：编辑器保存五态机、本地草稿恢复与脏状态拦截

### 2.1 编辑器顶部布局线框（Desktop 1440px / Narrow 1024px）

```text
+------------------------------------------------------------------------------+
| [第 1 章 雾港来信 (点击内联编辑)]     [● 已保存]  [1,240 字] [草稿 ▾] [导出 ▾] [保存] |
+------------------------------------------------------------------------------+
| [摘要] [历史] [一致性] [伏笔] [诊断融合]                 [同步记忆] [✨ 续写本章] |
+------------------------------------------------------------------------------+
| (条件显示 A · 检测到本地草稿时出现，位于工具栏下方、纸面卡片上方)                   |
| +--------------------------------------------------------------------------+ |
| | ⚠ 检测到本地暂存草稿（保存于 23:14），与当前版本不一致。   [忽略并丢弃] [恢复草稿] | |
| +--------------------------------------------------------------------------+ |
| (条件显示 B · 章节为 locked 状态时出现，与草稿条互斥，locked 时优先展示锁章条)      |
| +--------------------------------------------------------------------------+ |
| | 🔒 本章已定稿锁定（只读保护，AI 与手动编辑均不可覆盖）            [解锁章节] | |
| +--------------------------------------------------------------------------+ |
|                                                                              |
| +--------------------------------------------------------------------------+ |
| |                                                                          | |
| |   居中纯白纸面编辑器（max-w-[780px]，16px / line-height 1.95）              | |
| |   · 正常态：白底 bg-card，正常光标可编辑                                    | |
| |   · 锁定态：bg-paper/80 + border-locked-border/70，只读可选中复制但不可输入  | |
| |                                                                          | |
| +--------------------------------------------------------------------------+ |
+------------------------------------------------------------------------------+
```

### 2.2 保存五态微标规范（Status Pill）

固定位于编辑器顶栏右侧、字数统计左侧，使用 `inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium`：

| 状态 | 视觉微标 | 显示文案 | 边框 / 背景 / 文字 Token | 「保存」按钮行为 |
| --- | --- | --- | --- | --- |
| `saved` | 6px 实心圆点 `bg-success` | `已保存`（`title="上次保存于 HH:mm:ss"`） | `border-transparent bg-transparent text-ink-muted` | 可点击次级态或置灰提示「已保存」（快捷键 `Ctrl+S` 仍可手动触发一次） |
| `dirty` | 6px 实心圆点 `bg-warn` | `未保存` | `border-warn-border bg-warn-soft text-warn-ink` | Primary 高亮可用（`保存`）；启动 500ms 本地暂存 + 2000ms 自动保存 |
| `saving` | 11px 旋转 `Loader2` (`text-accent`) | `保存中…` | `border-border bg-card text-ink-secondary` | 禁用防重入（`disabled`），显示旋转图标 |
| `error` | 6px 实心圆点 `bg-danger` | `保存失败（已暂存本地）` | `border-danger-border bg-danger-soft text-danger-ink` | 变为「重试保存」（Primary 高亮）；若是 `409` 锁章错误则切换至 `locked` 态并提示解锁 |
| `locked` | 11px `Lock` 图标 (`text-locked`) | `已定稿锁定` | `border-locked-border bg-locked-soft text-locked` | 禁用（`disabled`，`title="本章已定稿锁定，请先解锁后再保存"`） |

### 2.3 本地草稿恢复横幅（Draft Recovery Banner）

- **触发条件**：打开章节时检测到 `localStorage`（`writeragent:draft:<projectId>:<chapterId>`）存在与服务端正文不一致且更新更晚的草稿，且章节**非 `locked`**。
- **视觉样式**：`rounded-xl border border-warn-border bg-warn-soft px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-warn-ink`。
- **双按钮层级**：
  - 次要动作（左）：`忽略并丢弃`（Ghost/Secondary 描边按钮，点击清除该章本地草稿并收起横幅，Toast：`已丢弃本地草稿`）。
  - 主要动作（右）：`恢复草稿`（Primary `bg-ink text-white` 或 Accent 实底按钮，点击后将草稿填入编辑器、置 `isDirty = true`、收起横幅并 Toast：`已恢复本地草稿，正在同步保存`）。

### 2.4 脏状态切换与离开拦截

- **切顶栏 Tab（总览 / 设定 / 写作）或切写作子 Tab（正文 / 章纲 / 卷纲 / 总纲）**：
  - 若 `isDirty === true`：先静默调用一次 flush 保存；保存成功则无感放行切换；若保存失败（或正在保存超时），弹出 `ConfirmDialog`：
    - 标题：`当前章节有未保存的修改`
    - 正文：`离开前建议保存正文，避免刚刚写的内容丢失。`
    - 默认聚焦按钮（左/安全）：`继续编辑`（取消离开）
    - 确认离开按钮（右/Danger）：`放弃修改并离开`
- **切换章节**：先自动 flush 保存当前章；成功后再切目标章；失败时阻断切换、弹 Error Toast 提示「已暂存本地」，并通过同款 `ConfirmDialog` 询问是否放弃未同步修改强制切换。
- **关闭/刷新页签**：`isDirty === true` 时绑定 `window.beforeunload` 触发浏览器原生挽留提示。
- **空章节切入保底（AC-05）**：切到正文为空的新章/空章时，编辑器**必须立刻清空**并显示占位文案，字数归零，严禁残留上一章文本。
- **文本保真（AC-06）**：`<系统提示>`、`<<技能>>`、`a < b` 等尖括号文本原样显示，单换行分段保留独立段落间距，严禁 HTML 注入执行。

---

## 三、UI-02：定稿 `locked` 真只读态与显式解锁

### 3.1 定稿锁定横幅（Locked Banner）
- **样式**：`rounded-xl border border-locked-border bg-locked-soft px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-locked`。
- **文案**：左侧 `Lock` 图标（14px）+ `本章已定稿锁定（只读保护，AI 与手动编辑均不可覆盖）`。
- **动作按钮**：右侧【解锁章节】（`LockOpen` 图标 + `解锁章节`，`rounded-lg border border-locked-border bg-card px-3 py-1 text-xs font-medium text-locked hover:bg-white`），点击立即调用 `PATCH /status` 设为 `revised`，成功后弹 Success Toast：`已解锁，可继续编辑`。

### 3.2 `locked` 状态下全控件禁用清单（逐项核验）

| 区域 | 控件 | `locked` 状态表现 | `title` 提示文案 |
| --- | --- | --- | --- |
| 编辑器纸面 | TipTap 正文区 | `editable = false`，底色微调为 `bg-paper/60`，边框 `border-locked-border/70`（允许选中复制） | — |
| 编辑器顶栏 | 章节标题按钮 | `disabled`，移除 hover 背景，右侧可显示小锁图标 | `本章已定稿锁定，请先解锁后再修改标题` |
| 编辑器顶栏 | 状态下拉框 | **可用**，选择非 `locked` 状态立即调用 `PATCH /status` 完成解锁 | `切换状态将立即生效` |
| 编辑器顶栏 | 保存按钮 | `disabled` | `本章已定稿锁定，请先解锁后再保存` |
| 编辑器顶栏 | 导出本章 | **可用**（只读导出不受限） | `导出当前章节` |
| 辅助工具栏 | 摘要 / 历史 / 一致性 / 伏笔 / 体检 | **可用**（只读查看与体检不受限） | — |
| 辅助工具栏 | 续写本章 | `disabled` | `本章已定稿锁定，请先解锁后再续写` |
| 划词浮条 | 搭档精修 / 去 AI 味 / 一键融合 | `locked` 时仅允许「诊断」（只读），其余写回类按钮 `disabled` 或隐藏 | `本章已定稿锁定，请先解锁后再修改` |
| 历史版本抽屉 | 恢复此版本 | `disabled`（点击前若非锁定且当前 `isDirty`，应弹确认防冲掉未保存新稿） | `本章已定稿锁定，请先解锁后再恢复历史版本` |
| 左侧章节状态条 | 删除该章节（`ChapterStatusStrip`） | `disabled`（图标置浅灰不可点） | `定稿章节受保护，请先解锁后再删除` |

> **状态切换一致性**：编辑器顶栏状态下拉框变更时**立即请求 `PATCH /status` 持久化**（不再等用户点「保存」），请求期间下拉框短暂 `disabled`，失败时回滚原值并弹 Error Toast。

---

## 四、UI-03：未配 API Key 拦截引导与安全导入/清 Key 确认

### 4.1 未配 Key 统一拦截交互（AC-02）
1. **全局 Toast 动作化**：扩展 `ToastOptions` 支持 `action?: { label: string; onClick: () => void }`。当任意 AI 接口返回 `HTTP 400` 且错误码为 `LLM_NOT_CONFIGURED` 时：
   - 弹出 Error Toast（停留 `6500ms`）：`尚未配置模型 API Key，请先完成配置后再使用该功能。`
   - Toast 右侧附带动作按钮：`去配置`（点击立即打开 `ModelApiSettingsModal` 并关闭该 Toast）。
2. **抽屉内错误恢复态**：在「章节摘要」「一致性检查」「问设定库」「诊断融合」抽屉中触发 `LLM_NOT_CONFIGURED` 时，除 Toast 外，抽屉内容区必须渲染标准 Error 卡片（**绝不渲染 `[stub-llm]`**）：
   ```text
   +-------------------------------------------------------+
   |  [KeyRound 图标]  尚未配置模型 API Key                  |
   |  配置后即可使用章节摘要、一致性检查与深度诊断功能。        |
   |                                                       |
   |              [ 立即配置模型与 API ]                     |
   +-------------------------------------------------------+
   ```
3. **非对话协议不兼容（`LLM_PROTOCOL_UNSUPPORTED`）**：同款 Error 卡片展示后端可读中文提示，附【调整模型配置】按钮直达配置弹窗。

### 4.2 安全边界相关 UI 调整（AC-16, AC-22, AC-23）
- **清除已存 Key 二次确认**：`ModelApiSettingsPanel.tsx` 点击「清除已存 Key」前，必须调用 `useConfirmDanger`：
  - 标题：`清除已保存的 API Key？`
  - 正文：`清除后页面将不再保存此 Key；若本机未配置环境变量，AI 功能将暂停直到重新填写。`
  - 确认按钮文案：`确认清除`（Danger 红），**默认焦点在【取消】**。
- **更改 `baseUrl` 拉取模型缺 Key 提示**：后端返回 `400` 时，在模型选择区红色提示框完整展示中文指引，并自动聚焦到 API Key 输入框（方便用户直接粘贴新 Key）。
- **移除「本机路径」导入 Tab**：`MaterialImportClient.tsx` 语料库导入面板仅保留「上传 JSON」与「粘贴文本」两个 Tab，彻底移除「本机路径」Tab 及相关本地路径输入框。
- **上传超 10MB（HTTP 413）反馈**：上传区域下方或副标题明确标注 `支持单文件最大 10 MB`；后端返回 `413` 时清空 `<input type="file">`，展示红色 Error 横幅与 Error Toast：`文件大小超过 10MB 上限，请拆分后重新上传。`

---

## 五、UI-04：危险确认弹窗默认焦点与无障碍（A11y）基线

### 5.1 `ConfirmProvider`（`confirm-dialog.tsx`）焦点规则
- 新增 `cancelButtonRef` 绑定至【取消】按钮。
- 弹窗打开的 `useEffect`：
  - 当 `options.danger === true` 时，**强制执行 `cancelButtonRef.current?.focus()`**（默认聚焦【取消】按钮）。
  - 为确保视觉上一眼可辨焦点位于【取消】，【取消】按钮添加明显聚焦样式：`focus-visible:outline-2 focus-visible:outline-accent/60 focus-visible:outline-offset-2 focus:ring-2 focus:ring-accent/40`。
  - 支持 `Tab` / `Shift+Tab` 在弹窗内两个按钮间循环（Focus Trap），按 `Esc` 等同点击【取消】。
- 确认弹窗关闭后尽量将焦点返还至触发元素（`previousActiveElement?.focus()`）。

### 5.2 全站弹窗与抽屉无障碍统一补齐
- `ChapterEditorClient.tsx` 的 `DrawerShell`（5 个抽屉）：
  - 绑定全局 `keydown` 监听，按 `Esc` 立即关闭当前抽屉；
  - 容器添加 `role="dialog"`、`aria-modal="true"`、`aria-labelledby`；
  - 抽屉打开时自动将焦点移至抽屉容器或关闭按钮。
- `AppShell.tsx` 新建小说弹窗、`ModelApiSettingsModal`、新增 `ExportModal`：统一补齐 `role="dialog"`、`aria-modal="true"`、`aria-labelledby` 与 `Esc` 关闭。
- `AppShell.tsx` 底部 `ChapterStatusStrip` 状态弹出菜单：改为向上弹出（`bottom-full mb-1`）或固定视口定位，避免在侧栏最底部被滚动容器裁切。

---

## 六、UI-05：单章与整书导出（TXT / MD）交互规范

### 6.1 入口布局与可达性
1. **书架卡片操作区（`BookshelfHome.tsx`）**：
   ```text
   +-------------------------------------------------------+
   | [📖] 《雾港回声》                       [⬇ 导出] [🗑]  |
   | [都市悬疑] [连载中]                                    |
   | 故事核摘要两行截断……                                   |
   | ----------------------------------------------------- |
   | 最近更新                                   进入写作 →  |
   +-------------------------------------------------------+
   ```
   - 导出按钮（`Download` 图标 13px，`aria-label="导出整书"`，`title="导出整书（TXT / MD）"`）：常驻柔和可见（`text-ink-muted hover:bg-accent-soft hover:text-accent`），点击调用 `e.stopPropagation()` 打开 `ExportModal`，不误跳转工作台。
   - 删除按钮：`opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100`，保证触屏与键盘可达。
2. **工作室顶栏「更多（`...`）」菜单（`AppShell.tsx`）**：在「修订记录」上方增加「导出整书」（`Download` 图标），点击打开 `ExportModal`。
3. **编辑器顶栏「导出本章」（`ChapterEditorClient.tsx`）**：置于状态下拉框与「保存」按钮之间，点击展开轻量下拉菜单：
   - `导出为纯文本 (.txt)`
   - `导出为 Markdown (.md)`
   - 支持点击外部与 `Esc` 关闭。

### 6.2 整书导出弹窗（`ExportModal`）线框与四态

```text
+-------------------------------------------------------+
| [⬇] 导出整书                                      [✕] |
|     《雾港回声》 · 共 2 卷 12 章 · 约 36,400 字        |
+-------------------------------------------------------+
| 选择导出格式                                           |
| +-------------------------+ +-----------------------+ |
| | (●) 纯文本 (.txt)       | | ( ) Markdown (.md)    | |
| |     适合发稿与通用阅读   | |     保留卷/章标题层级  | |
| +-------------------------+ +-----------------------+ |
|                                                       |
| (P1 可选)                                             |
| [✓] 包含分卷标题     [✓] 跳过空白章节                   |
|                                                       |
| (若为 0 章节空书，此处展示柔和琥珀提示条)                |
| ⚠ 本书暂无章节可导出，先在工作台创建并撰写章节后再导出。  |
+-------------------------------------------------------+
|                                  [取消]  [⬇ 下载文件] |
+-------------------------------------------------------+
```

### 6.3 导出四态规范

| 状态 | 表现与交互 |
| --- | --- |
| **Loading（元数据拉取中）** | 从书架打开弹窗若需补拉章节数/字数，副标题区展示骨架占位条（`h-3.5 w-40 animate-pulse rounded bg-track`），【下载文件】按钮暂禁用并显示加载中。 |
| **Empty（空书：0 章节）** | 弹窗内展示提示条「本书暂无章节可导出」，【下载文件】按钮 `disabled`（`title="本书暂无章节可导出"`）。 |
| **Downloading（下载中）** | 按钮变为 `Loader2` 旋转 + `正在生成文件…`，禁止重复点击；完成后触发原生下载并关闭弹窗，弹 Success Toast：`已导出《书名》(.txt)`。 |
| **Error（导出失败）** | 弹窗内顶部展示红色 Error 提示条（不自动关闭弹窗），按钮恢复可点并允许重试。 |
| **特殊边界（单章未保存/空章）** | 单章导出若当前 `isDirty === true`，先自动保存，保存成功后再下载；若保存失败，弹出提示阻断导出旧稿并引导「重试保存」。空章单章导出允许下载并弹 Info Toast：`当前章节正文为空，已仅导出标题`。 |

---

## 七、UI-06：聊天区停止生成保留态、历史分页与记忆同步轻状态

### 7.1 停止生成保留气泡（AC-15）
当用户点击「停止」且 `streamingText.trim()` 非空时，将当前文本固化为一条临时助手消息保留在消息流末尾（直到刷新页面、切换项目或点击「新对话」）：
- **视觉区分**：白底 + 柔和虚线边框 `border-dashed border-warn-border bg-card`，气泡头部左侧显示 `搭档` + 琥珀胶囊 `已中断 · 未写入历史`。
- **操作栏常驻（不隐藏在 hover 里）**：气泡底部提供紧凑操作条：
  - `复制全文`（点击变为 `已复制 ✓` 保持 1.5s）；
  - （P1 选做）`追加到当前章末尾`（当无打开章节或当前章节为 `locked` 时 `disabled` 并附 `title` 说明）。
- 同步弹出 Info Toast：`已停止生成，已输出内容保留在对话中可供复制。`

### 7.2 聊天历史向上分页（AC-19）
- **位置**：消息列表滚动容器最顶部居中。
- **四态**：
  - `hasMoreMessages === true`（默认）：胶囊按钮 `border border-border bg-card px-3 py-1 text-[11px] font-medium text-ink-secondary hover:bg-sunken hover:text-ink`，文案 `加载更早的对话`。
  - 加载中：`Loader2` 旋转 + `正在加载更早对话…`（按钮禁用）。
  - 加载失败：行内红色微提示 `加载历史失败` + `重试` 链接按钮。
  - 全部加载完成（`hasMoreMessages === false` 且历史 > 50 条）：显示柔和分隔文字 `— 已加载全部对话 —`。
- **防滚动跳动**：请求前记录 `prevScrollHeight = el.scrollHeight` 与 `prevScrollTop = el.scrollTop`，新消息前插渲染后在 `useLayoutEffect` 中立即设置 `el.scrollTop = prevScrollTop + (el.scrollHeight - prevScrollHeight)`，保持用户视线不偏移。

### 7.3 章节摘要抽屉 `memorySyncStatus` 轻状态（AC-18）
- 在「章节摘要」抽屉标题下方或摘要卡片顶部增加极简状态条：
  - `pending` / `syncing`：琥珀点/小菊花 + `后台正在同步本章摘要与伏笔…`
  - `failed`：红色微提示条 `上次自动同步记忆失败，已保留原有摘要与伏笔` + `重新生成` 按钮（严禁清空已有摘要展示）。

---

## 八、UI-07：角色卡深层字段不失焦 & 关系图谱空态恢复

### 8.1 角色卡深层字段稳定渲染（`CharacterEditDrawer.tsx`，AC-12）
- **禁止**在用户输入时按 `Boolean(value.trim())` 动态将字段在 `filledDeep` 与 `emptyDeep` 两个容器间搬移。
- **推荐方案**：按 `characterId` 加载完成时记录一次初始 `initialFilledKeys` 快照（仅在切换 `characterId` 或点击「保存」后刷新快照），输入过程中所有 `<input>` 的父容器与 `key` 绝对稳定，彻底消除输入 1 字即失焦。

### 8.2 关系图谱空态恢复与节能渲染（`RelationsGraphPanel.tsx`，AC-28）
- **DOM 挂载契约**：Canvas 的初始化与 `ResizeObserver` 必须响应 `nodeCount > 0` 的变化（或保持 `<canvas>` 始终挂载、空态使用绝对定位覆盖层覆盖其上），确保从 0 角色新增角色后立即可见图形。
- **rAF 自动休眠**：物理模拟每帧累加节点总动能 `totalSpeed = sum(|vx| + |vy|)`；连续 15 帧低于阈值（如 `< 0.15`）且未处于拖拽态时停止 `requestAnimationFrame`；拖拽开始、窗口 resize、数据刷新时重新唤醒。

---

## 九、文案长度上限与 OPS 协同约束

为防止中文按钮折行或撑爆窄栏，所有 UI 文本遵循以下长度上限（与 `bot:运营增长专家OPS-AGY-DEV` 共同守护）：

| UI 元素 | 最大建议字数（中文） | 溢出处理规则 |
| --- | --- | --- |
| 顶栏主导航 / 按钮文案 | ≤ 6 字（如 `导出整书`、`保存`、`解锁章节`） | `whitespace-nowrap shrink-0` |
| 状态微标胶囊 | ≤ 10 字（如 `保存失败（已暂存本地）`） | `whitespace-nowrap`，1024px 下可收敛为短文案 `保存失败` + `title` 补全 |
| 恢复/锁定横幅主句 | ≤ 32 字 | 允许柔和 `flex-wrap` 折行，右侧按钮 `shrink-0` 始终靠右对齐 |
| 模态框标题 | ≤ 18 字 | 单行显示，必要时 `truncate` |
| Toast 通知正文 | ≤ 36 字（≤ 2 行） | `break-words`，带 Action 时文字区 `min-w-0 flex-1` |
| 书名 / 章节标题 | 不限（业务数据） | 列表与胶囊一律 `truncate` + `title` 悬停展示完整名称 |

---

## 十、桌面 / 窄屏视口底线与 Stage 6 像素级终验清单

v1.1 虽不做移动端重构（归属 v1.3），但须保证在 **桌面标准视口（`1440 × 900`）** 与 **桌面窄屏视口（`1024 × 768`）** 下所有新增/改造 UI 达到零重叠、零溢出、零裁切。Stage 6 UI 视觉走查将逐项使用 Orca 内置浏览器截图核验：

| 验收编号 | 对应 AC | 检查页面 / 视口 | 像素级验收标准 |
| --- | --- | --- | --- |
| **V-01** | AC-02 | 编辑器抽屉 + 全局 Toast（1440 / 1024） | 未配 Key 触发 AI 能力时 Toast 带【去配置】按钮不换行错位，抽屉呈现规范 Error 卡片，零 `[stub-llm]` |
| **V-02** | AC-05, AC-06 | 写作页正文纸面（1440 / 1024） | 有字章切空章纸面完全空白；`<系统提示>` 完整渲染、单换行分段清晰，无水平滚动条 |
| **V-03** | AC-07, AC-08 | 写作页顶栏与草稿横幅（1440 / 1024） | 五态保存微标清晰对齐无挤压；断网后恢复条颜色克制、双按钮层级分明 |
| **V-04** | AC-10, AC-11 | 写作页 `locked` 态 + 侧栏（1440 / 1024） | 紫色锁定横幅协调呈现，正文只读，保存/续写/恢复/删章全部禁用且有 Tooltip，解锁后立即恢复 |
| **V-05** | AC-15, AC-19 | 左侧对话栏（双栏 430px 宽） | 停止生成保留气泡有清晰「已中断」标识与常驻复制按钮；顶部「加载更早的对话」不遮挡首条消息且无滚动跳动 |
| **V-06** | AC-16 | 危险删除弹窗 & 清 Key 弹窗（1440） | 打开瞬间【取消】按钮清晰显示 Focus Ring，按 Enter 安全关闭 |
| **V-07** | AC-28 | 设定 → 关系图谱（1440） | 空态新增角色后正常渲染节点与连线，无空白画布 |
| **V-08** | AC-29, AC-30 | 书架页 + 导出弹窗 + 编辑器顶栏（1440 / 1024） | 书架卡片导出图标清晰可达不挤压书名；导出弹窗在有书/空书两种状态下样式与禁用提示准确 |
| **V-09** | 全局 | Token 与对比度抽检 | 新增组件遵守 `DESIGN.md` 语义色变量，无 `#A8A29E`/`#C7BFAF` 低对比可读文字，侧栏底部状态菜单不被裁切 |
