# Stage 5 第 1 轮（Phase B）真机前后端拉起 + Orca 内置浏览器双视口 E2E 实测报告

- **待测工作区**：`C:\Users\WINDOWS\orca\workspaces\WriterAgent\feat-v11-integration`（`sixue-yang/feat/v11-integration` @ `5f7ab31`）
- **运行环境**：默认生产模式（未设 `WRITER_AGENT_LLM_MODE=stub`，无 LLM API Key），独立临时运行态 `%TEMP%\qa-v11-r1-browser-rt`（已清理），后端 `http://127.0.0.1:8000` + 前端 `http://127.0.0.1:3000`
- **结论判定**：**不通过（NO-GO，检出 1 个 P0 + 1 个 P1 + 1 个 P2 缺陷）**；核心编辑器防丢稿/防串章/XSS/锁章/弹窗焦点/分页/导出/双视口布局均通过，但存在 **1 个严重导航锁死 P0** 与 **1 个章纲吞换行 P1** 必须修复后进入 Round 2 复测。
- **工作区卫生核验**：`feat-v11-integration` 的 `git status --short` 完全为空，浏览器标签页与临时终端均已关闭，端口 `8000`/`3000` 已释放，临时运行态目录已删除。

---

## 一、8 大场景与双视口（1440×900 & 1024×768）实测表

| 场景 | 视口 | 覆盖验收项 | 结果 | 关键实测结论 | 对应截图 |
| --- | --- | --- | --- | --- | --- |
| **场景 1：书架首页、C-21 承诺文案与开书** | `1440×900` | C-21 / C-22 / 开书流 | **PASS**（含 P2 文案微瑕） | 顶栏导航统一为「风格包与语料库」（C-22）；成功创建测试小说《雾港回声》；有书态书架底部精确呈现 C-21（`数据保存在本机，支持随时导出 TXT / Markdown 或接入外部 MCP 客户端`）。注：0 书态引导页未展示 C-21 底部声明，且配置提示条仍含「右侧」方位词（见 P2-01）。 | `SHOT-01-home-1440.png` |
| **场景 2：未配 API Key 拦截与配置直达** | `1440×900` | V-01 / AC-02 / UI-03 | **PASS** | 依次触发「摘要」「一致性」「诊断问题」，全部返回 HTTP 400 `LLM_NOT_CONFIGURED`；顶部弹出 Error Toast（`尚未配置模型 API Key，完成配置后即可使用该功能` + 【去配置 API】）且抽屉渲染标准 Error 卡片；全页零 `[stub-llm]`、零「右上角」、零 `/api/` 技术黑话；点击【去配置 API】直达 `模型与 API 设置` 弹窗。 | `SHOT-02-llm-unconfigured-1440.png`<br>`SHOT-03-llm-modal-1440.png` |
| **场景 3：编辑器核心防丢稿与 P0-1~P0-4 / P0-11** | `1440×900` | V-02 / V-03 / P0-1~P0-4 / P0-11 | **PASS** | ① 内联改名第 1 章为「第1章 雾港来信」回车返回 200 且正文完好（P0-3）；② 新建并切入空白第 2 章瞬间编辑器清空、字数归 0（P0-2）；③ 第 1 章↔第 2 章来回切换标题与正文严格随 `context.chapterId` 切换，DB 双章独立零串写（P0-1）；④ 重载后 `<系统提示：经验+100>`、单换行两行对话（4 个独立 `<p>`）与 `<img src=x onerror=window.__qa_xss=1>` 按纯文本保真展示，`window.__qa_xss === undefined`（P0-4）；⑤ 自动保存经历 `未保存 → 已保存` 并清除 `localStorage` 草稿；模拟 `PATCH` 断网后呈现 `保存失败 · 已暂存本地` + `重试保存`（C-04），尝试切章弹出 `C-11` 确认框（默认聚焦【继续编辑】），重载后展示琥珀色 `C-09` 草稿恢复横幅，点击【恢复草稿】完整还原正文并弹 `C-10` Toast 自动同步（P0-11）。 | `SHOT-04-editor-fidelity-1440.png`<br>`SHOT-05-chapter-switch-1440.png`<br>`SHOT-06-draft-recovery-1440.png` |
| **场景 4：锁定章节 `locked` 全交互** | `1440×900` | V-04 / V-05 / AC-10~11 / P0-6 | **PASS** | 顶栏切换为 `已锁定` 后持久化 `status="locked"`；展示紫色锁定横幅（C-06）与 `已定稿锁定` 胶囊（C-05）；TipTap `contenteditable="false"`；标题按钮、保存、续写本章及侧栏删章按钮全部 `disabled` 且带清晰 `title` 提示；点击【解锁章节】立即持久化 `status="revised"`，弹 C-07 Toast 并恢复可编辑。 | `SHOT-07-locked-banner-1440.png` |
| **场景 5：高危弹窗防误删默认焦点** | `1440×900` | V-06 / AC-16 / P0-7 | **PASS** | 触发「删除《雾港回声》？」弹窗，JS 校验 `role="dialog"`、`aria-modal="true"`、`aria-labelledby="confirm-dialog-title"`，`document.activeElement` 精确落在 `<BUTTON> 取消`（带清晰 Focus Ring）；直接按 `Enter` 安全关闭弹窗且小说完好未被删除。 | `SHOT-08-danger-dialog-focus-1440.png` |
| **场景 6：表单输入、关系图谱与素材页** | `1440×900` | V-07 / P1-7 / P1-8 / AC-12 / AC-23 / AC-28 | **FAIL**（检出 **BUG-P0-01** & **BUG-P1-01**） | ❌ **FAIL 1（BUG-P0-01）**：进入「写作」Tab 后，点击顶栏「总览」或「设定」均无法离开写作页（被 Keep-Alive 的 `ChapterEditorClient` 强制拉回 `editor`）；借助后端重置 `activePanel=assets` + 刷新绕过后完成其余子项验证。<br>❌ **FAIL 2（BUG-P1-01）**：章纲编辑器「场景序列（每行一条）」敲 `Enter` 换行被即时吞掉，三行黏连为单行。<br>✅ 角色编辑抽屉：展开深层心理折叠区空字段「内在缺口」输入首字及整句 `sameNode=true` 零失焦；「别名」输入 `小林,栖姐，电台女孩` 逗号不被吞且落库为 `["小林","栖姐","电台女孩"]`。<br>✅ 关系图谱：0 角色空态正常，新增 2 角色后 `<canvas>` 尺寸 `1007×756` 正常绘制双节点，静置稳定后 rAF 回调降为 `0`。<br>✅ 语料库页面：已彻底移除「本机路径」Tab（仅保留「上传 JSON」「粘贴文本」），展示 C-20 与 C-25 文案。 | `SHOT-09-character-drawer-1440.png`<br>`SHOT-10a-relations-empty-1440.png`<br>`SHOT-10-relations-graph-1440.png`<br>`SHOT-11-materials-no-localpath-1440.png`<br>`SHOT-BUG-01-outline-enter-swallowed-1440.png` |
| **场景 7：聊天 >80 条历史分页与单章/整书导出** | `1440×900` | V-08 / V-09 / AC-19 / AC-29~30 / P0-8 | **PASS** | 写入 85 条历史消息后刷新：默认展示最新 50 条（`#36 ~ #85`，含第 85 条）且顶部展示「加载更早的对话」按钮；点击向前翻页成功加载 `#01 ~ #35` 并展示 `已加载全部对话`。单章「导出」下拉菜单（`.txt`/`.md`）与整书 `ExportModal` 正常可用；0 章节空书弹窗展示 C-16 且【下载文件】禁用；4 个导出接口均返回 HTTP 200、UTF-8 无 BOM、LF 换行及 RFC 5987 中文文件名，内容与正文一字不差。 | `SHOT-12-chat-pagination-1440.png`<br>`SHOT-13-export-menu-1440.png` |
| **场景 8：窄屏 `1024×768` 双视口全查** | `1024×768` | V-01~V-09 响应式布局 | **PASS** | 依次走查书架首页、写作双栏工作台、锁定章节横幅、单章导出菜单与模型配置弹窗：`document.documentElement.scrollWidth === 1024 <= window.innerWidth (1024)`，零横向溢出、顶栏零折行按钮、锁定横幅与【解锁章节】单行清晰对齐无遮挡。 | `SHOT-14-home-1024.png`<br>`SHOT-15-workbench-1024.png`<br>`SHOT-16-locked-1024.png` |

---

## 二、浏览器控制台与网络报错核验摘要

- **Console 日志**：全程 **0 条 `console.error`**、**0 条 `Uncaught Error`**、**0 条 React Hydration / Unmounted State Update 警告**；仅输出预期的本地隐私脱敏调试事件（`[debug] [writeragent:event]`：`chapter_autosave_result`、`llm_unconfigured_blocked`、`chapter_draft_recovered`、`chapter_lock_blocked`），无任何正文/书名/API Key 明文泄露。
- **Network 请求**：
  - 静态资源与常规业务 API 全部 `HTTP 200`；
  - 场景 2 未配 Key 触发的 `summarize`/`verify`/`diagnose` 按预期返回 `HTTP 400 LLM_NOT_CONFIGURED`；
  - **检出异常请求序列（关联 `BUG-P0-01`）**：在「写作」Tab 点击顶栏「设定」时，浏览器依次发出 `PATCH /api/workspace/context {"activePanel":"assets"}`（200），紧接着下一 tick 自动补发 `PATCH /api/workspace/context {"activePanel":"editor"}`（200），导致页面被强制拽回写作页。

---

## 三、完整截图证据清单（`C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\`）

共落盘 **18 张 PNG**（16 张必拍清单 + 2 张补充证据：关系图谱空态 & P1 缺陷实证）：

1. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-01-home-1440.png` — 书架首页、作品卡片、C-22 导航与底部 C-21 承诺（1440×900）
2. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-02-llm-unconfigured-1440.png` — 未配 API Key 触发摘要抽屉 Error 卡片 + Error Toast【去配置 API】（1440×900）
3. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-03-llm-modal-1440.png` — 点击【去配置 API】直达「模型与 API 设置」弹窗（1440×900）
4. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-04-editor-fidelity-1440.png` — 内联改名 + 重载后尖括号/单换行/转义 XSS 保真展示（1440×900）
5. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-05-chapter-switch-1440.png` — 新建第 2 章清空隔离、自动保存与章节目录切换（1440×900）
6. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-06-draft-recovery-1440.png` — 断网保存失败重载后顶部琥珀色本地草稿恢复横幅 C-09（1440×900）
7. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-07-locked-banner-1440.png` — `locked` 定稿锁定紫色横幅、只读纸面与禁用写按钮（1440×900）
8. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-08-danger-dialog-focus-1440.png` — 「删除小说」高危确认弹窗默认聚焦【取消】清晰 Focus Ring（1440×900）
9. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-09-character-drawer-1440.png` — 角色编辑抽屉深层折叠字段不失焦 & 逗号别名保真（1440×900）
10. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-10a-relations-empty-1440.png` — 关系图谱 0 角色空态提示（1440×900）
11. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-10-relations-graph-1440.png` — 新增 2 角色后关系图谱 Canvas 正常渲染节点（1440×900）
12. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-11-materials-no-localpath-1440.png` — 语料库导入页移除「本机路径」Tab 及 C-20/C-25 文案（1440×900）
13. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-12-chat-pagination-1440.png` — 85 条对话默认展示最新 50 条与顶部「加载更早的对话」分页控件（1440×900）
14. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-13-export-menu-1440.png` — 编辑器顶栏单章「导出」下拉菜单（TXT/MD）（1440×900）
15. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-14-home-1024.png` — 窄屏 1024×768 书架首页无横向溢出（1024×768）
16. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-15-workbench-1024.png` — 窄屏 1024×768 双栏写作主工作台无溢出不折行（1024×768）
17. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-16-locked-1024.png` — 窄屏 1024×768 定稿锁定紫色横幅与只读编辑器排版正常（1024×768）
18. `C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\SHOT-BUG-01-outline-enter-swallowed-1440.png` — **缺陷取证（BUG-P1-01）**：章纲「场景序列（每行一条）」敲回车换行被吞、三行黏连为单行

---

## 四、Phase B 检出缺陷清单（P0: 1 / P1: 1 / P2: 1）

### 1. `[P0 · 阻塞]` `BUG-P0-01`：进入「写作」Tab 后顶栏导航锁死，无法切回「总览」或「设定」
- **根因定位**：`apps/web/src/components/app-shell/AppShell.tsx` 采用 Keep-Alive 面板保活（`visitedPanels.editor = true`），访问写作页后 `ChapterEditorClient` 保持挂载；而 `apps/web/src/components/editor/ChapterEditorClient.tsx:466-469` 存在：
  ```tsx
  useEffect(() => {
    setActivePanel('editor');
    if (!workspace) void hydrateWorkspace(context.projectId);
  }, [context.projectId, hydrateWorkspace, setActivePanel, workspace]);
  ```
  当用户点击顶栏「设定」或「总览」触发 `setActivePanel('assets' | 'dashboard')` 时，`workspace-store.ts` 会更新 `workspace` 引用，触发仍处于挂载态的 `ChapterEditorClient` 重跑该 `useEffect`，立刻调用 `setActivePanel('editor')` 把面板强行拽回写作页。
- **复现步骤**：
  1. 进入任意项目工作台，点击顶栏「写作」并打开任意章节（保证已保存无脏状态）；
  2. 点击顶栏「设定」或「总览」。
- **实际结果**：先发出 `PATCH /api/workspace/context {"activePanel":"assets"}` (200)，随后立刻发出 `PATCH /api/workspace/context {"activePanel":"editor"}` (200)，画面保持在「写作」页无法切换，用户被永久困在写作 Tab（除非跳转 `/import-board` 或返回书架）。
- **预期结果**：点击「总览」「设定」立即切换至对应画布，不被已保活的 `ChapterEditorClient` 抢回 `activePanel`。
- **修复建议**：移除 `ChapterEditorClient.tsx:466-469` 中随 `workspace` 变化无条件调用 `setActivePanel('editor')` 的逻辑（或仅在独立 `/chapters/[chapterId]` 路由挂载时执行一次，且不要把 `workspace` 放入该 effect 依赖）。

### 2. `[P1 · 阻断准出]` `BUG-P1-01`：章纲编辑器多行数组 `textarea` 敲回车被吞换行（P1-7 / TC-STAB-14 未闭环）
- **根因定位**：`apps/web/src/components/asset-hierarchy/ChapterOutlineEditor.tsx:81-121` 中，「场景序列（每行一条）」「信息释放（每行一条）」「伏笔动作（每行一条）」三个 `<textarea>` 直接受控绑定 `value={arrayToText(...)}` 且 `onChange={(e) => patch(..., textToArray(e.target.value))}`；`textToArray` 在每次按键时执行 `text.split('\n').map((s) => s.trim()).filter(Boolean)`，用户输入回车产生的末尾空行立刻被 `.filter(Boolean)` 过滤掉，导致无法换行。
- **复现步骤**：
  1. 进入「写作 → 章纲」；
  2. 点击「场景序列（每行一条）」输入框，依次输入 `场景1：码头旧电台响起失踪名单` → 按 `Enter` → 输入 `场景2：林栖与沈砚在灯塔下汇合` → 按 `Enter` → 输入 `场景3：发现明日失踪者竟是林栖本人`。
- **实际结果**：回车被即时吞掉，`textarea.value` 黏连为单行 `场景1：码头旧电台响起失踪名单场景2：林栖与沈砚在灯塔下汇合场景3：发现明日失踪者竟是林栖本人`（`newlineCount === 0`）。
- **预期结果**：允许自由回车换行、保留草稿字符串，仅在保存提交或失焦时按行拆分清洗为字符串数组。
- **证据截图**：`SHOT-BUG-01-outline-enter-swallowed-1440.png`

### 3. `[P2 · 体验优化]` `BUG-P2-01`：书架首页 0 书态缺失底部 C-21 声明 & 环境配置提示文案含失准方位词「右侧」
- **现象与复现**：
  1. 首次启动（0 部小说）访问 `/` 时，底部未渲染 C-21 隐私与导出承诺文案（创建第 1 部小说返回书架后才显示）；
  2. 书架顶部环境配置提示条文案写「可点击右侧『立即配置 API 与模型』」，但实际在 `1440×900` 与 `1024×768` 下按钮均位于列表下方而非右侧。
- **预期结果**：0 书态与有书态书架页均展示 C-21 声明；提示条文案去掉「右侧」方位词（改为「可点击下方『立即配置 API 与模型』」或「可点击『立即配置 API 与模型』」）。
- **证据截图**：`SHOT-01-home-1440.png`、`SHOT-14-home-1024.png`
