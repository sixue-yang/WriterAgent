# WriterAgent v1.2 Stage 5 质量实测与双视口浏览器取证报告（第 2 轮最终版）

| 属性 | 内容 |
| --- | --- |
| **最终测试结论** | **`[QA PASS 准予终验]`**（PMO 统一标签：**`[QA 通过]`**） |
| **测试轮次** | 二期 v1.2 Stage 5 第 2 轮回归完成（R1 `[QA 打回修改]` → DEV 修复并获 REV 第 3 轮 `[LGTM]` → R2 全绿放行） |
| **最终验收分支与 Commit** | `sixue-yang/feat/v12-integration` @ `d72a0f368d61552fc446b7eb612102038cf2dc56` |
| **待测 Worktree** | `C:\Users\WINDOWS\orca\workspaces\WriterAgent\feat-v12-integration`（全程零业务源码修改，结束 `git status --short` 完全干净） |
| **测试矩阵基准** | `C:\Project\WriterAgent\docs\qa\writer-agent-v1.2-test-matrix.md`（142 用例 + 19 张双视口截图规范） |
| **最终缺陷统计** | **P0：0 个 · P1：0 个 · 残余 P2：1 个（`P2-03`，不阻塞发布，记入后续体验打磨）** |
| **截图证据目录** | R1（19 张）：`C:\Project\WriterAgent\docs\qa\evidence\v1.2-r1\`<br>R2（2 张）：`C:\Project\WriterAgent\docs\qa\evidence\v1.2-r2\`（累计 21 张） |

---

## 一、测试结论

**`[QA PASS 准予终验]` / `[QA 通过]`**

第 2 轮定向回归已对 `sixue-yang/feat/v12-integration @ d72a0f368d61552fc446b7eb612102038cf2dc56` 完成全量自动化复跑、`P2-02` / `P2-04` 独立探针复验及隔离运行态真机拉起 + Orca 内置浏览器双视口（`1440×900` & `1024×768`）定向复验与补截取证：
- 第 1 轮全部阻断项（**`P1-01`**、**`P1-02`**）与顺手清理项（**`P2-01`**、**`P2-02`**、**`P2-04`**）已 **100% 实测闭环**，零新增缺陷、零回退；
- **AC-01 ~ AC-32 全部 32/32 条 PASS**，P0/P1 清零（0 P0 / 0 P1），满足 Stage 6（PM / UI / OPS + 小说-总编主编四方终验）放行标准。

---

## 二、自动化测试、性能基准与构建结果（第 2 轮全绿）

| 校验项 | 执行环境 / 方式 | 总数 | 通过 | 失败 | 跳过 | 耗时 | 结果 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | :---: |
| **后端 pytest（默认非 stub 模式）** | 隔离 `WRITER_AGENT_RUNTIME` + `pytest apps/api/tests -v -p no:cacheprovider` | 75 | 75 | 0 | 0 | 5.58s | **PASS** |
| **后端 pytest（`WRITER_AGENT_LLM_MODE=stub`）** | 同上，显式设 `WRITER_AGENT_LLM_MODE=stub` | 75 | 75 | 0 | 0 | 5.70s | **PASS** |
| **前端单测（4 套全部）** | `node --experimental-strip-types --test`（`v12-assets-import-chat` / `v12-core-diff-m25` / `wt3-editor-safe` / `wt4-chat-export`） | 61 | 61 | 0 | 0 | 0.89s | **PASS** |
| **前端 TypeScript 检查** | `npx tsc --noEmit` | — | — | 0 | — | — | **PASS** |
| **前端生产构建** | `NEXT_PUBLIC_WRITER_AGENT_API=http://127.0.0.1:8000 npm run build`（6/6 静态页） | — | — | 0 | — | — | **PASS** |
| **独立破坏性 / 迁移 / 百章性能探针** | R1 8 项 + R2 `P2-02`/`P2-04` 复验 | 10 | 10 | 0 | 0 | — | **PASS** |
| **内置浏览器双视口 E2E** | R1 8 场景 + R2 `P1-01`/`P2-01` & `P1-02` 定向复验（`1440×900` + `1024×768`） | 10 | 10 | 0 | 0 | — | **PASS** |

### 关键性能、迁移与运行态健康指标
- **100 章首屏工作台体积**：100 章共计 `296,600` 字 → `GET /api/workspace` 仅 **`34,729 bytes`（`33.92 KB < 120 KB`）**，耗时 **`6.05 ms`**，`contentLoaded=False`（0 条非空正文）。
- **轻量 SSE `workspace_update` 体积**：实测 **`108 ~ 129 bytes`**（远低于 `< 512 B` 典型上限与 `< 2 KB` 硬上限）。
- **`_migrate_v5` 老库升级**：从手造 v1.1（schema v4）老库原地升级并二次打开验证幂等，老数据 100% 完好，存量修订默认 `status="applied"`，FTS5 召回立即可用。
- **Console / Network（R1 + R2）**：Console **0 Error / 0 Uncaught Exception**；Network **0 非预期 5xx / 4xx**（R2 20/20 请求均为 HTTP 200）、**0 外部网络/遥测请求**。

---

## 三、AC-01 ~ AC-32 逐条最终核验表（32/32 PASS）

| AC 编号 | 核验主题 | 验证方式 | 结果 | 实测证据 / 截图说明 |
| --- | --- | --- | :---: | --- |
| **AC-01** | 上下文 6000 token 预算 + `world_iron_rules <= 800 tokens` 硬帽 | API 探针 + pytest | **PASS** | `world_iron_rules=786 tokens <= 800`，`total=1782 <= 6000`，`previous_tail`(P2) 与 `recent_summaries`(P3) 保留不被挤掉 |
| **AC-02** | 世界词条 2 字中文与别名双路召回（含正文尾部兜底） | API 探针（R1+R2）+ 浏览器 | **PASS** | 章纲/REST 100% 召回；R2 复测 **`P2-04` 闭环**：无章纲且 `scene_query=""` 时正文末尾 39 字含「灵石」「金丹」，`lore_hits=2` 精准召回 |
| **AC-03** | 世界词条 6 类筛选、核心铁律星标与 CRUD | API + 内置浏览器 | **PASS** | 7 分类胶囊与核心铁律星标切换正常，`LORE_INVALID_CATEGORY` 400 校验通过；R1 `SHOT-V12-13` |
| **AC-04** | 时间线事件面板与背景史标记 | API + 内置浏览器 | **PASS** | 4 事件与 `背景史` 徽标正常渲染；R1 `SHOT-V12-13` |
| **AC-05** | 角色 `currentIdentity` 保留与退场/死亡防复活高亮 | API 探针 + pytest | **PASS** | `currentIdentity=外门叛徒` 保留；死亡导师在 `characters` 与 `character_states` 块均触发防复活高亮 |
| **AC-06** | `is_flashback=1` 闪回隔离不污染后续主线 | API 探针 + pytest | **PASS** | Ch2 闪回态完全隔离于 Ch3 有效状态，主线保持 Ch1 状态 |
| **AC-07** | 插章/重排实时按 `chapter_order` 回溯状态 | API 探针 + pytest | **PASS** | 调整 `chapter_order` 后主角有效位置即时从北境冰原回溯为黑风谷 |
| **AC-08** | 跨卷首章 `previous_tail` ~300 字 + 卷间转场提示 | API 探针 + pytest | **PASS** | 跨卷首章 Ch4 `previous_tail` 正文 292 字并附 `[上卷尾声，注意卷间转场或时间跳跃]` |
| **AC-09** | 卷纲 Tab 顶部选卷、一键新建卷与 0 卷空态引导 | 内置浏览器 | **PASS** | 顶部选卷下拉、一键新建第 3 卷、0 卷空态「新建第一卷」无跨页死胡同；R1 `SHOT-V12-08` |
| **AC-10** | 新建章节继承卷与目录跨卷归属调整（保留锁章态） | 内置浏览器 | **PASS** | 锁章第 6 章跨卷移动后保留锁标，新章继承当前卷；R1 `SHOT-V12-08` |
| **AC-11** | 伏笔精确命中仅自动推进 `advancing`（追加轨迹不覆盖） | API 探针 + pytest | **PASS** | `synced=1`，F001 推进至 `advancing` 且 `advanceNodes` 从 1 增至 2 保留历史 |
| **AC-12** | 伏笔 `→ resolved` 一律挂 `pending` 待 3 按钮人工确认 + 未命中匹配/转新 | API + 内置浏览器（R1+R2） | **PASS** | R1 1440 功能全过（`SHOT-V12-09`）；R2 复测 **`P1-02` 闭环**：1024 双栏+目录下文案自然 3 行折行，`<select>` 与全部 4 按钮均在卡片内 100% 可见可点（`SHOT-V12-R2-02`） |
| **AC-13** | 伏笔 `[已逾期]` 置顶与详情抽屉编辑 | API + 内置浏览器 | **PASS** | F001 标记 `[已逾期]` 并置顶于上下文与看板，详情抽屉编辑保存正常；R1 `SHOT-V12-09`、`SHOT-V12-10` |
| **AC-14** | 人物关系图谱缩放平移、节点速览浮卡、新增弹窗（预设+自连拦截）与无障碍列表 | API + 内置浏览器 | **PASS** | 缩放 100%→120% 重置、点击节点弹浮卡、11 项网文预设、自连拦截 `RELATIONSHIP_SELF_LOOP`、重边 `409 RELATIONSHIP_DUPLICATE` 与可折叠无障碍列表全通过；R1 `SHOT-V12-11`、`SHOT-V12-12` |
| **AC-15** | 0-Token 秒检点击「定位正文」滚动定位并 2.5s 脉冲高亮 | 内置浏览器（R2） | **PASS** | R2 复测 **`P1-01` & `P2-01` 闭环**：点击「定位正文」后体检抽屉自动收起零 `backdrop-blur` 遮挡；ProseMirror `Decoration.node` 高亮在 `51ms/251ms/651ms/1201ms` 全程稳定挂载（暖陶土 `rgba(194,89,52,0.18)`），`3051ms` 自动清除，全程 `saveStatus="saved"` 零脏态；R2 `SHOT-V12-R2-01` |
| **AC-16** | 编辑器划词浮条 2 主动作 + 单段融合回拼整章不丢其余段 | API 探针 + 内置浏览器 | **PASS** | 划词弹 2 主动作；单段融合回拼 6 段章后其余 5 段 100% 原样保留 |
| **AC-17** | 红绿 Diff 审阅面板（折叠未改段/逐段采纳/全部采纳/上下跳转/窄屏单栏 C-55） | 内置浏览器 | **PASS** | 全部交互通过，1024 窄屏自动禁用双栏并提示 C-55；R1 `SHOT-V12-05`、`SHOT-V12-17` |
| **AC-18** | 三端同源 1-based 段落切分、短对话联合定位与多段单快照防偏移 | API 探针 + 单测 | **PASS** | 歧义短对话返 `409 SEGMENT_AMBIGUOUS`，`contextBefore/After` 精确消歧 p4，多段 `[1,6]` 零偏移 |
| **AC-19** | >40% 字数突降 `WORD_COUNT_DROP_GUARD` 转 `pending` + `forceOverwrite=True` 放行 | API 探针 + 内置浏览器 | **PASS** | MCP 腰斩 934→11 字返 `ok=False, code=WORD_COUNT_DROP_GUARD` 不改正文；REST `/apply` 返 409 后透传 `forceOverwrite=True` 放行 |
| **AC-20** | 应用后 6.5s Toast 撤销、原子回滚与 `409 REVISION_CONFLICT` 二次确认 | API 探针 + 内置浏览器 | **PASS** | 撤销恢复原文；手改后回滚触发 `409 REVISION_CONFLICT` 危险确认框（默认聚焦「取消」），确认后强制恢复；R1 `SHOT-V12-06` |
| **AC-21** | 独立修订历史页 5 态/章节筛选、分页与锁章禁恢复 | 内置浏览器 | **PASS** | 5 态与章节筛选、30→35 分页、锁章禁恢复全通过；R1 `SHOT-V12-07` |
| **AC-22** | 书架【导入旧稿开书】三编码探测 + 4 条正文对话防误切护栏 | API 探针 + 内置浏览器 | **PASS** | UTF-16 BOM / UTF-8 / GB18030 零乱码，引号对话/>45 字/句末标点均未误切；R1 `SHOT-V12-02`、`SHOT-V12-03` |
| **AC-23** | 导入预览 P0「向上合并至上一章」、一键去勾短章与 C-47 不烧 Token 提示 | 内置浏览器 | **PASS** | 全流程实测通过并成功入库进入新书工作台；R1 `SHOT-V12-03`、`SHOT-V12-19` |
| **AC-24** | 整书导出未分卷序章排首卷前 + `.docx` 原生 `first_line_indent` 零泄密 | API 探针 + 内置浏览器 | **PASS** | 序章排在 Vol 1 前；python-docx 验证全部 6 段正文 `first_line_indent=304800 EMU` 无全角空格，0/5 内部金丝雀泄密；R1 `SHOT-V12-14` |
| **AC-25** | 设定集 Story Bible MD / JSON 导出 | API 探针 + 内置浏览器 | **PASS** | MD 与 JSON（`schemaVersion=1.2`）均 200 下载正常；R1 `SHOT-V12-14` |
| **AC-26** | MCP `export_project` 路径穿越沙箱拦截 | API 探针 + pytest | **PASS** | 4 路越界路径全部严格拦截返回 `EXPORT_PATH_FORBIDDEN` |
| **AC-27** | 书架底部 C-51 声明、多会话 CRUD（C-53 去方位词 / S-07 共享记忆 / C-52 防空壳） | API + 内置浏览器 | **PASS** | 全部文案与切换/重命名/删除交互通过；R1 `SHOT-V12-01`、`SHOT-V12-15` |
| **AC-28** | 百章工作台懒加载 `<120KB` + 轻量 SSE `<512B` | 性能探针 | **PASS** | 100 章首屏 `33.92 KB`（6.05 ms），轻量 SSE `108~129 B` |
| **AC-29** | `_migrate_v5` 老库平滑升级（幂等 + 存量修订默认 `applied`） | 迁移探针 + pytest | **PASS** | v1.1 (v4) 老库升级与二次打开 0 报错，数据完好，存量修订默认 `applied` |
| **AC-30** | M2-5 7 项尾项清零（含 3 层 Esc LIFO、3-Toast 堆叠、总纲脏态/删确认、角色卡逗号） | 内置浏览器 + 单测 | **PASS** | 3 层叠层 `Esc` `3→2→1→0` LIFO 零穿透、连触 4 Toast 封顶 3 条零重叠、总纲脏态与角色卡中英逗号均 PASS；R1 `SHOT-V12-13`、`SHOT-V12-16` |
| **AC-31** | 27 项错误码前后端对齐 & C-26 ~ C-55 核定文案 | 静态 + API（R1+R2）+ 浏览器 | **PASS** | 27/27 错误码前后端逐字一致；R2 复测 **`P2-02` 闭环**：`PATCH /api/workspace/context` 不存在项目返 `404 RESOURCE_NOT_FOUND` |
| **AC-32** | 双视口响应式（`1440×900` & `1024×768`）零溢出无遮挡 | 内置浏览器（R1+R2） | **PASS** | R1+R2 全量双视口页面 `scrollWidth <= innerWidth` 成立，R2 `1024×768` 伏笔待确认横幅完全修复零裁切；R1 `SHOT-V12-17`/`19`、R2 `SHOT-V12-R2-02` |

---

## 四、Bug 闭环追踪总表

| Bug ID | 级别 | 标题 | 定位 | 状态 | R2 闭环实测证据 |
| --- | :---: | --- | --- | :---: | --- |
| **P1-01** | **P1** | 0-Token 体检「定位正文」`.wa-para-highlight` 被 ProseMirror 1ms 抹除 | `ChapterEditorClient.tsx` | **已关闭（R2 PASS）** | `Decoration.node` 驱动，`51/251/651/1201ms` 全程 `highlightCount=1`，`3051ms` 自动清除，零脏态（`SHOT-V12-R2-01`） |
| **P1-02** | **P1** | `1024×768` 双栏+目录下 `ForeshadowBoard` 待确认横幅挤压裁切 | `ForeshadowBoard.tsx` | **已关闭（R2 PASS）** | `scrollWidth=1024`，卡片 `323.7px`/文案自然 3 行折行，`<select>` 与 4 按钮坐标全部在边界内且 `elementFromPoint` 命中自身（`SHOT-V12-R2-02`） |
| **P2-01** | **P2** | 「去 AI 味体检」抽屉全屏 `backdrop-blur` 遮挡刚定位的正文 | `ChapterEditorClient.tsx` | **已关闭（R2 PASS）** | 点击「定位正文」立即收起抽屉（`drawerOpen=false`），正文零遮挡（`SHOT-V12-R2-01`） |
| **P2-02** | **P2** | `PATCH /api/workspace/context` 不存在项目返 500 | `workspace_service.py` | **已关闭（R2 PASS）** | 探针实测返 `HTTP 404` + `"code": "RESOURCE_NOT_FOUND"` |
| **P2-04** | **P2** | 无章纲且 `scene_query=""` 未采样正文尾部兜底召回词条 | `context_blocks.py` | **已关闭（R2 PASS）** | 探针实测末尾 39 字含「灵石」「金丹」，`lore_hits=2` 全部召回 |
| **P2-03** | **P2** | 关系图谱孤立节点文字轻度重叠边标签 & 首帧会话胶囊短暂回退「新对话」 | `RelationsGraphPanel` / 会话胶囊 | **留档观察（不阻塞 v1.2 发布）** | 已在 R1 抄报 UI 留意，建议纳入后续微调 |

---

## 五、完整双视口截图证据索引（共 21 张，供 Stage 6 四方终验复用）

### R1 全量场景截图（`C:\Project\WriterAgent\docs\qa\evidence\v1.2-r1\`，19 张）
1. `SHOT-V12-01-home-c51-1440.png` — 书架首页与底部 C-51 声明（1440×900）
2. `SHOT-V12-02-import-wizard-step1-1440.png` — 导入旧稿向导步骤 1 编码探测（1440×900）
3. `SHOT-V12-03-import-wizard-step2-1440.png` — 导入旧稿步骤 2 分章预览、向上合并与 C-47（1440×900）
4. `SHOT-V12-04-quick-check-jump-1440.png` — R1 `P1-01` 留证（已在 R2 关闭，见 `SHOT-V12-R2-01`）
5. `SHOT-V12-05-diff-review-panel-1440.png` — 红绿 Diff 审阅面板折叠未改段、逐段/全部采纳与跳转（1440×900）
6. `SHOT-V12-06-diff-rollback-conflict-1440.png` — 手改后回滚 `409 REVISION_CONFLICT` 危险确认框（1440×900）
7. `SHOT-V12-07-revisions-page-1440.png` — 独立修订历史页 5 态/章节筛选与分页（1440×900）
8. `SHOT-V12-08-volume-outline-1440.png` — 卷纲 Tab 顶部选卷、新建卷与跨卷归属（1440×900）
9. `SHOT-V12-09-foreshadow-pending-overdue-1440.png` — 伏笔台账 `[已逾期]` 置顶与疑似回收 3 按钮（1440×900）
10. `SHOT-V12-10-foreshadow-drawer-1440.png` — 伏笔详情抽屉编辑保存（1440×900）
11. `SHOT-V12-11-relations-graph-card-1440.png` — 人物关系图谱缩放平移与节点速览浮卡（1440×900）
12. `SHOT-V12-12-relations-modal-a11y-1440.png` — 新增关系弹窗 11 项网文预设、自连拦截与无障碍列表（1440×900）
13. `SHOT-V12-13-lore-timeline-1440.png` — 世界词条 7 分类/铁律星标与时间线 `背景史`（1440×900）
14. `SHOT-V12-14-export-modal-docx-bible-1440.png` — 导出弹窗 TXT/MD/DOCX 与设定集 MD/JSON（1440×900）
15. `SHOT-V12-15-multi-session-1440.png` — 多会话切换/重命名/删除与 S-07/C-52/C-53（1440×900）
16. `SHOT-V12-16-esc-lifo-toast-1440.png` — M2-5 三层叠层 `Esc` LIFO 与 3-Toast 堆叠封顶（1440×900）
17. `SHOT-V12-17-workbench-diff-1024.png` — 窄屏 `1024×768` 工作台与 Diff 单栏 C-55（1024×768）
18. `SHOT-V12-18-assets-foreshadow-1024.png` — R1 `P1-02` 留证（已在 R2 关闭，见 `SHOT-V12-R2-02`）
19. `SHOT-V12-19-import-export-1024.png` — 窄屏 `1024×768` 导入旧稿向导零横向溢出（1024×768）

### R2 闭环补截截图（`C:\Project\WriterAgent\docs\qa\evidence\v1.2-r2\`，2 张）
1. `SHOT-V12-R2-01-quick-check-jump-highlight-1440.png`（529,687 bytes）— **`P1-01` & `P2-01` 闭环**：点击「定位正文」体检抽屉自动收起零遮挡，目标段 ProseMirror `Decoration.node` 暖陶土脉冲高亮清晰发光且零脏态（1440×900）
2. `SHOT-V12-R2-02-assets-foreshadow-1024.png`（355,133 bytes）— **`P1-02` 闭环**：`1024×768` 双栏+展开设定目录下伏笔待确认线索自然 3 行折行、`<select>` 与全部 4 按钮 100% 在卡片内完整可见可点击、零横向溢出（1024×768）
