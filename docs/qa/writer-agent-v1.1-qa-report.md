# WriterAgent v1.1 Stage 5 质量实测与内置浏览器取证报告（第 3 轮定向补截最终版）

| 属性 | 内容 |
| --- | --- |
| **最终测试结论** | **`[QA PASS 准予终验]`**（PMO 统一标签：**`[QA 通过]`**） |
| **测试轮次** | Stage 5 第 3 轮定向复验完成（R1 `[QA 打回修改]` → R2 全绿 `[QA 通过]` → R3 针对 UI 终验 `UI-BLOCKER-01` & 导出下拉单行定向极速复验 `[QA 通过]`） |
| **最终验收分支与 Commit** | `sixue-yang/feat/v11-integration` @ `99598c13629dc4fb7e28ba75f17b3d42444e7f1f` |
| **待测 Worktree** | `C:\Users\WINDOWS\orca\workspaces\WriterAgent\feat-v11-integration`（全程零业务源码修改，结束 `git status --short` 完全干净） |
| **测试矩阵基准** | `C:\Project\WriterAgent\docs\qa\writer-agent-v1.1-test-matrix.md`（v1.0.1，对齐 PRD v1.1.0 / UI v1.1.0 / OPS v1.0.0 / ARCH RFC v1.0.0） |
| **最终缺陷统计** | **P0：0 个 · P1：0 个 · 残余 P2：1 个（`DEF-03`，不阻塞发布，记入后续优化项）** |
| **截图证据目录** | R1（18 张）：`C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\`<br>R2（8 张）：`C:\Project\WriterAgent\docs\qa\evidence\v1.1-r2\`<br>R3（2 张）：`C:\Project\WriterAgent\docs\qa\evidence\v1.1-r3\`（累计 28 张） |

---

## 一、测试结论

**`[QA PASS 准予终验]` / `[QA 通过]`**

第 2 轮回归验证已对 `sixue-yang/feat/v11-integration @ e8ce6cb114c3a227638885fd5bd46bd55af392d1` 完成全量自动化回归、独立 API 破坏性复验及隔离运行态真机拉起 + Orca 内置浏览器双视口（`1440×900` & `1024×768`）实测取证：
- 第 1 轮全部阻断缺陷（**`BUG-P0-01`**、**`BUG-P1-01`**、**`DEF-01`**）及顺手修复项（**`DEF-02`**、**`BUG-P2-01`**、**`REV MINOR-1`**）均已 **100% 实测关闭**，无新增缺陷与功能回退；
- **AC-01 ~ AC-32 全部 32/32 条 PASS**，P0/P1 清零（0 P0 / 0 P1），满足 Stage 6（PM / UI / OPS + 小说总编联合终验）放行标准。

---

## 二、自动化测试与构建结果（第 2 轮全绿）

| 校验项 | 执行命令 / 环境 | 总数 | 通过 | 失败 | 跳过 | 耗时 | 结果 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | :---: |
| **后端 pytest（默认非 stub 模式）** | 隔离 `WRITER_AGENT_RUNTIME` + `pytest apps/api/tests -v -p no:cacheprovider` | 51 | 51 | 0 | 0 | 3.62s | **PASS** |
| **后端 pytest（`WRITER_AGENT_LLM_MODE=stub`）** | 同上，显式设 `WRITER_AGENT_LLM_MODE=stub` | 51 | 51 | 0 | 0 | 3.66s | **PASS** |
| **前端单测** | `node --test src/__tests__/wt3-editor-safe.test.ts src/__tests__/wt4-chat-export.test.ts` | 31 | 31 | 0 | 0 | — | **PASS** |
| **前端 TypeScript 检查** | `npx tsc --noEmit` | — | — | 0 | — | — | **PASS** |
| **前端生产构建** | `npm run build`（Next.js 15.5.19，6/6 静态页） | — | — | 0 | — | 2.7s | **PASS** |
| **安全/破坏性契约探针（R1 11 项 + R2 `DEF-01`/`DEF-02` 复验）** | 隔离临时 DB + FastAPI app，默认非 stub 模式 | 12 | 12 | 0 | 0 | — | **PASS** |
| **内置浏览器双视口 E2E（R1 8 场景 + R2 5 回归场景）** | Orca 内置浏览器 `1440×900` + `1024×768` | 13 | 13 | 0 | 0 | — | **PASS** |

> 第 2 轮 Console 与 Network 核验：Console **0 error / 0 warning**（仅预期本地隐私脱敏调试事件 `[writeragent:event]`）；Network **0 个 5xx**，素材页非法文件/超大文件前端预检发送 `/api/materials/import-upload` 请求数为 **0**。

---

## 三、AC-01 ~ AC-32 逐条最终核验表（32/32 PASS）

| AC 编号 | 核验主题 | 验证方式 | 结果 | 实测证据 / 截图说明 |
| --- | --- | --- | :---: | --- |
| **AC-01** | API Key 保存后直连 LLM 热生效 | API 探针 + pytest | **PASS** | `PUT /api/llm/settings` 后 `deps.llm_client().is_real` 实时 `False → True → False`，无需重启 |
| **AC-02** | 未配 Key 拦截（零 `[stub-llm]`、去配置直达） | API 探针 + 内置浏览器 | **PASS** | `summarize`/`verify`/`diagnose` 均返 `400 LLM_NOT_CONFIGURED`，Toast+抽屉 Error 卡片直达设置弹窗；R1 `SHOT-02`、`SHOT-03` |
| **AC-03** | 3 处静默失效修复（`get_story_asset`/记忆回写/风格 LLM 签名） | pytest + API 探针 | **PASS** | `get_story_asset` 返回真实 `structured_data`；pytest 51/51 含严格签名 Mock 校验通过 |
| **AC-04** | 内联修改章节标题（仅传 `title`） | API 探针 + 内置浏览器 | **PASS** | `PATCH {"title":"..."}` 返回 200 且正文完好；空白/超长返 422；R1 `SHOT-04` |
| **AC-05** | 切空章清空编辑器 + 切章防串章（P0-1/P0-2） | 内置浏览器（R1+R2） | **PASS** | 切空白第 2 章立即清空归 0；第 1↔2 章来回切换独立保存零串写；R1 `SHOT-05`、R2 `R2-5` 复检通过 |
| **AC-06** | 尖括号/单换行保真 + 防 DOM XSS（P0-4） | 单测 + 内置浏览器 | **PASS** | `<系统提示：经验+100>`、单换行与 `<img src=x onerror=window.__qa_xss=1>` 原样保真，`window.__qa_xss === undefined`；R1 `SHOT-04` |
| **AC-07** | 自动防抖保存与五态微标 | 单测 + 内置浏览器 | **PASS** | 实测 `未保存 → 保存中 → 已保存` 及断网 `保存失败 · 已暂存本地` + `重试保存`（C-04）；R1 `SHOT-05`、`SHOT-06` |
| **AC-08** | 本地草稿恢复横幅（C-09/C-10） | 单测 + 内置浏览器 | **PASS** | 断网保存失败重载后展示琥珀色 C-09 横幅，点【恢复草稿】完整还原并弹 C-10；R1 `SHOT-06` |
| **AC-09** | 未保存切章/切 Tab/离页拦截（C-11） | 单测 + 内置浏览器 | **PASS** | 脏状态下切章弹出 C-11 确认框（默认聚焦【继续编辑】）；R1 `SHOT-06` |
| **AC-10** | `locked` 锁章全入口 409 拦截（含 `generate-stream` & MCP） | API 探针 + pytest | **PASS** | REST `PATCH`/`DELETE`/`generate-stream`(开流前)、MCP `save_chapter_draft`/`save_chapter_revision(apply=True)` 全返 `409/CHAPTER_LOCKED`；`apply=False` 放行 |
| **AC-11** | `locked` 前端只读横幅、禁改/禁删、显式解锁与草稿清理 | 内置浏览器（R1+R2） | **PASS** | 紫色横幅 C-06、TipTap `contenteditable="false"`、标题/保存/续写/删章全禁、解锁弹 C-07 恢复可写；R1 `SHOT-07`、`SHOT-16`、R2 `R2-5` 复检通过 |
| **AC-12** | 表单输入修复与工作台面板导航（角色抽屉/章纲/面板切换） | 内置浏览器（R1+R2） | **PASS** | R1 角色抽屉不失焦与逗号别名通过（`SHOT-09`）；R2 复测 **`BUG-P0-01` 已闭环**（写作→设定/总览自由切换不反弹，直达路由正常，`SHOT-R2-03`、`SHOT-R2-04`），**`BUG-P1-01` 已闭环**（章纲多行敲回车保存刷新完整保留 3 行，`SHOT-R2-05`） |
| **AC-13** | 关系图谱从 0 角色动态渲染与 rAF 休眠 | 内置浏览器 | **PASS** | 空态正常（R1 `SHOT-10a`），新增 2 角色后 `<canvas>` `1007×756` 正常渲染，稳定后 rAF=0（R1 `SHOT-10`） |
| **AC-14** | 角色状态保存 `camelCase` 与局部更新 | API 探针 + pytest | **PASS** | `POST /character-states` 返回 `camelCase` 且局部更新保留旧字段（写前上下文键名偏差留档 P2 `DEF-03`） |
| **AC-15** | 粘贴文本导入语料参与诊断/融合检索 | API 探针 + pytest（R2） | **PASS** | R2 复测 **`DEF-01` 已闭环**：`import-text` 导入 2 条中文语料后，REST `POST /api/materials/search` 与 MCP `search_materials` 传 `problems=["AI味重"]` 均精确命中 `hits=2` |
| **AC-16** | 高危弹窗默认聚焦【取消】防误删 | 内置浏览器 | **PASS** | 「删除小说」弹窗 `document.activeElement` 为【取消】，按 `Enter` 安全关闭不误删；R1 `SHOT-08` |
| **AC-17** | 保存章节异步记忆提取非阻塞且不覆写 DSH 摘要 | API 探针 + pytest | **PASS** | 保存耗时 `0ms`，异步同步不覆写 `source="dsh"` 摘要与伏笔事件 |
| **AC-18** | DSH 并发锁（`CHAT_TURN_IN_PROGRESS`）+ `stderr` drain + 超时 | API 探针 + pytest | **PASS** | 同会话并发聊天返回 `409 CHAT_TURN_IN_PROGRESS`，pytest 覆盖 `stderr` 排空与超时回收 |
| **AC-19** | 聊天 >80 条游标分页（默认最新页 + 向前翻页） | API 探针 + 内置浏览器 | **PASS** | 120 条 API 探针与 85 条浏览器实测均默认展示最新 50 条并支持「加载更早的对话」无漏翻页；R1 `SHOT-12` |
| **AC-20** | 停止生成保留草稿片段 + 切书 `abort` 防串写 | 单测 + 代码核验 | **PASS** | `wt4-chat-export.test.ts` 前端单测 31/31 通过 |
| **AC-21** | SQLite 并发读写稳态（WAL + 线程隔离连接） | pytest + 探针 | **PASS** | 并发读测试与并发同名上传探针全绿 |
| **AC-22** | DSH YAML/正则注入防护 + `mcp_url` 校验 | API 探针 + pytest | **PASS** | `!!js`、`\n- id: injected`、`\2` 均按纯标量安全写入无注入；恶意 `mcp_url` 拦截 `MCP_URL_BLOCKED` |
| **AC-23** | 禁用 `import-file-path`（403）且前端移除「本机路径」Tab | API 探针 + 内置浏览器 | **PASS** | 后端返回 `403 IMPORT_PATH_DISABLED`；前端语料页已移除「本机路径」Tab；R1 `SHOT-11` |
| **AC-24** | SSRF 防护与更换 `baseUrl` 不泄露旧 API Key | API 探针 + pytest | **PASS** | `127.0.0.1`/`169.254.169.254`/`file://` 全返 `400 LLM_BASE_URL_BLOCKED`；换源未传 Key 返 `400 LLM_API_KEY_REQUIRED_FOR_NEW_BASE` |
| **AC-25** | 10MB 上传限额（413）+ 扩展名校验 + 并发同名隔离 + 前端预检 | API 探针 + 内置浏览器（R1+R2） | **PASS** | 后端 >10MB 返 `413 UPLOAD_TOO_LARGE`、非法后缀 `400 UPLOAD_INVALID_TYPE`、4 并发同名零覆写；R2 实测 **`REV MINOR-1` 已闭环**：前端选 `.exe` 与 11.01MB 文件零网络请求直接拦截（`SHOT-R2-06`） |
| **AC-26** | 跨项目 IDOR 越权全量拦截 & 404 错误码统一 | API 探针 + pytest（R1+R2） | **PASS** | 14 路跨项目越权全返 404 且原书完好；R2 复测 **`DEF-02` 已闭环**：`PATCH` 不存在项目/跨项目章状态及 `/verify` 不存在章均返 `404` + `"code": "RESOURCE_NOT_FOUND"` |
| **AC-27** | 14 类错误码前后端人话映射对齐 | 静态 + API + 内置浏览器 | **PASS** | `writer-agent-api.ts` 完整映射全部 14 类 ARCH 错误码并兼容 OPS 别名；前端实测无技术黑话 |
| **AC-28** | 核定文案 C-01 ~ C-25 与「风格包与语料库」统一命名 | 静态 + 内置浏览器（R1+R2） | **PASS** | 顶栏导航、锁章、草稿恢复、语料页文案达标；R2 复测 **`BUG-P2-01` 已闭环**：0 书空态底部正常展示 C-21，顶部提示条已去除「右侧」方位词（`SHOT-R2-01`、`SHOT-R2-02`） |
| **AC-29** | 整书导出 TXT / Markdown（卷章顺序/空书拦截/文件名清洗） | API 探针 + 内置浏览器（R1+R2） | **PASS** | 空书 `400 EXPORT_EMPTY_BOOK`、禁用态 C-16；多卷多章 UTF-8 无 BOM/LF；非法字符清洗为 `《雾港_回声_测试》.txt`；R1 `SHOT-13`、R2 `R2-5` 复检 200 |
| **AC-30** | 单章导出 TXT / Markdown + 未保存刷盘/本地导出兜底 | 单测 + API + 内置浏览器（R1+R2） | **PASS** | 单章 TXT/MD 返回 200 内容一致，离线 ConfirmDialog 与本地 Blob 逻辑前端单测全过；R1 `SHOT-13`、R2 `R2-5` 复检 200 |
| **AC-31** | 双视口响应式（`1440×900` & `1024×768`）零溢出 | 内置浏览器（R1+R2） | **PASS** | R1 与 R2 全部双视口页面 `scrollWidth <= innerWidth` 成立，无横向溢出与按钮折行遮挡；R1 `SHOT-14~16`、R2 `SHOT-R2-02`、`SHOT-R2-07`、`SHOT-R2-08` |
| **AC-32** | 本地日志隐私脱敏 & 默认非 `stub` 模式 | 静态 + 内置浏览器（R1+R2） | **PASS** | Console 仅输出脱敏事件无正文/Key 明文；默认环境 `is_stub=False` |

---

## 四、破坏性与边界测试闭环记录

1. **安全破坏性（全绿）**：YAML `!!js`/换行/反斜杠注入（PASS）、SSRF 内网/云元数据/`file://` 与换源漏 Key 防护（PASS）、`import-file-path` 403 拦截（PASS）、10MB+1B 后端 413 + 前端 0 请求预检 + 4 并发同名上传隔离零临时残留（PASS）、14 路跨项目 IDOR 越权与统一 `RESOURCE_NOT_FOUND`（PASS）、`<img src=x onerror=...>` DOM XSS 防护与 `<系统提示>` 尖括号/单换行保真（PASS）。
2. **并发与中断稳态（全绿）**：同会话并发聊天 `409 CHAT_TURN_IN_PROGRESS`（PASS）、SQLite 多线程并发读（PASS）、模拟断网保存失败 → 本地暂存 → 离页拦截 → 刷新草稿恢复（PASS）、120 条/85 条长程对话向前分页（PASS）、关系图谱从空态新增节点动态挂载与 rAF 收敛（PASS）。
3. **第 2 轮重点闭环验证（全绿）**：写作 Tab 切「设定/总览」等待 1.6s 无回写反弹 + 直达章节路由正常（`BUG-P0-01` CLOSED）、章纲「场景序列」真实敲 `Enter` 3 行保存并刷新保留（`BUG-P1-01` CLOSED）、`import-text` 语料经 REST/MCP `problems=["AI味重"]` 均召回 2 条（`DEF-01` CLOSED）、404 与 `/verify` 统一 `RESOURCE_NOT_FOUND`（`DEF-02` CLOSED）、0 书空态 C-21 与去「右侧」方位词（`BUG-P2-01` CLOSED）、素材上传前端预检 0 网络请求（`REV MINOR-1` CLOSED）。

---

## 五、Bug 清单与关闭状态追踪

| Bug ID | 级别 | 标题 | 定位 | 当前状态 | 复测证据 |
| --- | :---: | --- | --- | :---: | --- |
| **BUG-P0-01** | **P0** | 进入「写作」Tab 后顶栏导航锁死无法切「总览/设定」 | `ChapterEditorClient.tsx` | **已关闭（R2 PASS）** | `SHOT-R2-03`、`SHOT-R2-04`，Network 仅 1 次 `PATCH` 无反弹 |
| **BUG-P1-01** | **P1** | 章纲多行 `textarea` 敲回车换行被吞 | `ChapterOutlineEditor.tsx` | **已关闭（R2 PASS）** | `SHOT-R2-05`，3 行 2 个 `\n` 保存刷新完整保留 |
| **DEF-01** | **P1** | `import-text` 语料按 `problems=["AI味重"]` 检索召回为 0 | `material_library_service.py` | **已关闭（R2 PASS）** | R2 探针 REST & MCP 均命中 `hits=2` |
| **DEF-02** | **P2** | 部分 `workspace.py` 404 缺 `code` 且 `/verify` 返 200 | `routers/workspace.py`、`verify_service.py` | **已关闭（R2 PASS）** | R2 探针 3 处均返 `404 RESOURCE_NOT_FOUND` |
| **BUG-P2-01** | **P2** | 0 书空态缺底部 C-21 声明、配置提示条含「右侧」 | `BookshelfHome.tsx` | **已关闭（R2 PASS）** | `SHOT-R2-01`、`SHOT-R2-02` |
| **REV MINOR-1** | **P2** | 素材上传非法类型/超 10MB 缺少前端预检 | `MaterialImportClient.tsx` | **已关闭（R2 PASS）** | `SHOT-R2-06`，Network 请求数 = 0 |
| **DEF-03** | **P2** | `context_blocks.py` 读角色状态键名与 `camelCase` 不一致且未透传 `project_id` | `knowledge/context_blocks.py:165-167` | **留档观察（不阻塞 v1.1 发布）** | `e8ce6cb` 未修改，建议纳入 v1.2 上下文精度优化一并清理 |

---

## 六、完整双视口截图证据索引（共 26 张，供 Stage 6 PM / UI / OPS 终验复用）

### R1 全量场景截图（`C:\Project\WriterAgent\docs\qa\evidence\v1.1-r1\`，18 张）
1. `SHOT-01-home-1440.png` — 书架首页、作品卡片、C-22 导航与 C-21 承诺（1440×900）
2. `SHOT-02-llm-unconfigured-1440.png` — 未配 API Key 摘要抽屉 Error 卡 + Toast【去配置 API】（1440×900）
3. `SHOT-03-llm-modal-1440.png` — 【去配置 API】直达模型与 API 设置弹窗（1440×900）
4. `SHOT-04-editor-fidelity-1440.png` — 内联改名 + 尖括号/单换行/转义 XSS 保真展示（1440×900）
5. `SHOT-05-chapter-switch-1440.png` — 新建第 2 章清空隔离、自动保存与章节切换（1440×900）
6. `SHOT-06-draft-recovery-1440.png` — 断网保存失败重载后琥珀色草稿恢复横幅 C-09（1440×900）
7. `SHOT-07-locked-banner-1440.png` — `locked` 定稿锁定紫色横幅与只读编辑器（1440×900）
8. `SHOT-08-danger-dialog-focus-1440.png` — 删除小说弹窗默认聚焦【取消】清晰 Focus Ring（1440×900）
9. `SHOT-09-character-drawer-1440.png` — 角色编辑抽屉折叠区不失焦 & 逗号别名保真（1440×900）
10. `SHOT-10a-relations-empty-1440.png` — 关系图谱 0 角色空态（1440×900）
11. `SHOT-10-relations-graph-1440.png` — 关系图谱动态新增 2 角色 Canvas 渲染（1440×900）
12. `SHOT-11-materials-no-localpath-1440.png` — 语料库页面已移除「本机路径」Tab 及 C-20/C-25 文案（1440×900）
13. `SHOT-12-chat-pagination-1440.png` — 85 条聊天默认最新 50 条与「加载更早的对话」分页（1440×900）
14. `SHOT-13-export-menu-1440.png` — 编辑器单章「导出」TXT/MD 下拉菜单（1440×900）
15. `SHOT-14-home-1024.png` — 窄屏 1024×768 书架首页无横向溢出（1024×768）
16. `SHOT-15-workbench-1024.png` — 窄屏 1024×768 写作双栏主工作台无溢出不折行（1024×768）
17. `SHOT-16-locked-1024.png` — 窄屏 1024×768 定稿锁定横幅排版正常（1024×768）
18. `SHOT-BUG-01-outline-enter-swallowed-1440.png` — R1 `BUG-P1-01` 缺陷留证（已在 R2 关闭）

### R2 回归闭环截图（`C:\Project\WriterAgent\docs\qa\evidence\v1.1-r2\`，8 张）
1. `SHOT-R2-01-empty-home-1440.png` — 0 书空态书架 C-21 声明与无「右侧」方位词（1440×900）
2. `SHOT-R2-02-empty-home-1024.png` — 窄屏 1024×768 0 书空态书架零横向溢出（1024×768）
3. `SHOT-R2-03-nav-editor-to-assets-1440.png` — `BUG-P0-01` 修复复验：写作 Tab 切「设定」稳定停留不反弹（1440×900）
4. `SHOT-R2-04-nav-to-dashboard-1440.png` — `BUG-P0-01` 修复复验：切「总览」稳定停留不反弹（1440×900）
5. `SHOT-R2-05-outline-multiline-saved-1440.png` — `BUG-P1-01` 修复复验：章纲多行敲回车保存刷新完整保留 3 行（1440×900）
6. `SHOT-R2-06-upload-precheck-1440.png` — `REV MINOR-1` 修复复验：非法后缀/超 10MB 前端预检 0 网络请求拦截（1440×900）
7. `SHOT-R2-07-workbench-1024.png` — 窄屏 1024×768 写作主工作台回归零横向溢出（1024×768）
8. `SHOT-R2-08-assets-1024.png` — 窄屏 1024×768 设定页回归零横向溢出（1024×768）


---

## 七、Stage 5 第 3 轮定向补截验证结论（`99598c1` · `UI-BLOCKER-01` & 导出下拉单行）

- **测试结论**：**`[QA PASS 准予终验]` / `[QA 通过]`**（0 P0 / 0 P1，前端定向变更全绿通过）
- **待测 Commit**：`sixue-yang/feat/v11-integration` @ `99598c13629dc4fb7e28ba75f17b3d42444e7f1f`（工作区 `git status --short` 清理完毕为空）
- **前端校验**：
  - `node --test src/__tests__/wt3-editor-safe.test.ts src/__tests__/wt4-chat-export.test.ts`：**34/34 PASS**（8 suites，0 fail）
  - `npx tsc --noEmit`：**0 error**
  - `NEXT_PUBLIC_WRITER_AGENT_API=http://127.0.0.1:8000 npm run build`：**PASS**（2.6s，6/6 静态页）
- **Orca 内置浏览器 `1440×900` 定向复验**：
  1. **`UI-BLOCKER-01`（弹窗层级与 `Esc` 防穿透）**：**PASS**
     - 从右侧「章节摘要」抽屉（`z-index=200`）点击打开「模型与 API 设置」弹窗（`z-index=300`），弹窗卡片 `576×566` 严格居中（`centerDeltaX=0, centerDeltaY=0`），无虚化（`filter=none`, `backdropFilter=none`, `opacity=1`）；
     - 右上角关闭 `×`（`[955,192,983,220]`）与【保存并立即生效】（`[848,676,983,708]`）完全在视口内且 `document.elementFromPoint` 命中弹窗按钮自身（`hitInModal=true, hitInBtn=true, hitInDrawer=false`）；
     - 按 **一次 `Escape`** 前后精确 DOM 状态：`dialogCount: 2 (hasModal=true, hasDrawer=true, zIndices=["200","300"])` → `dialogCount: 1 (hasModal=false, hasDrawer=true, zIndices=["200"])`，仅关闭设置弹窗而底层抽屉保持打开，零穿透。
  2. **单章导出下拉单行不折行**：**PASS**
     - 菜单宽度 `w-48`（`192px`），「导出为 Markdown (.md)」与「导出为纯文本 (.txt)」均为 `white-space: nowrap`、高 `28px`、`scrollWidth=183 === clientWidth=183` 无溢出，`Range.getClientRects().length === 1`（`134.4×16` 与 `101.7×16`），严格单行不折行。
  3. **Console / Network**：Console **0 error / 0 warning**；Network **0 个 5xx**。

### R3 定向补截截图索引（`C:\Project\WriterAgent\docs\qa\evidence\v1.1-r3\`，2 张）
1. `SHOT-R3-01-llm-modal-above-drawer-1440.png`（335,496 bytes）— `UI-BLOCKER-01` 闭环：「模型与 API 设置」弹窗（`z-index=300`）清晰居中浮于「章节摘要」抽屉（`z-index=200`）之上，右上角 `×` 与【保存并立即生效】完整可见可点（1440×900）
2. `SHOT-R3-02-export-menu-singleline-1440.png`（250,206 bytes）— 编辑器顶栏单章导出下拉菜单 `w-48`，「导出为 Markdown (.md)」与「导出为纯文本 (.txt)」严格单行不折行（1440×900）
