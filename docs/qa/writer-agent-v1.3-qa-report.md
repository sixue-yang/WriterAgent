# WriterAgent v1.3 Stage 5 质量实测与双主题双视口取证报告（第 2 轮最终全绿版）

| 属性 | 内容 |
| --- | --- |
| **最终测试结论** | **`[QA PASS 准予终验]`**（PMO 统一标签：**`[QA 通过]`**） |
| **测试轮次** | 三期 v1.3 Stage 5 第 2 轮回归完成（R1 `[QA 打回修改]` → DEV 修复并获 REV 第 3 轮 `[LGTM]` → R2 全绿放行） |
| **最终验收分支与 Commit** | `sixue-yang/feat/v13-integration` @ `e32d8a85feec858a22f0e3e94695b4e0601b5e11` |
| **待测 Worktree** | `C:\Users\WINDOWS\orca\workspaces\WriterAgent\feat-v13-integration`（全程零业务源码修改，结束 `git status --short` 为空，`Test-Path .runtime` 为 `False`） |
| **权威基准与 PMO 裁定** | `C:\Project\WriterAgent\docs\qa\writer-agent-v1.3-test-matrix.md`（138 TC + 22 截图），按 PMO 锁定口径验收：`G-01`（27 份 `skill_refs/*.md` 顶部短卡 `<=500` 字 / `max_chars=600`）、`G-02`（目标字数超长琥珀警示阈值 `>130%`）、`G-03`（`DESIGN.md v1.3.0` `#E68560` / `#C4B5FD`）、`G-04`（字段别名兼容均 200）、`G-06`（`rewrite-plagiarism` 非 `pending` 返 `409 REVISION_INVALID_STATE` / 锁章返 `409 CHAPTER_LOCKED`） |
| **最终缺陷统计** | **P0：0 个 · P1：0 个 · 留档观察 P2：3 个（不阻塞发布）** |
| **截图与实战详报** | R1 双主题×双视口（22 张）：`C:\Project\WriterAgent\docs\qa\evidence\v1.3-r1\`<br>5B 真实 DeepSeek 脱敏（3 张）：`C:\Project\WriterAgent\docs\qa\evidence\v1.3-live\`<br>R2 闭环补截（3 张）：`C:\Project\WriterAgent\docs\qa\evidence\v1.3-r2\`（累计 28 张）<br>5B 脱敏实战详报：`C:\Project\WriterAgent\docs\qa\writer-agent-v1.3-live-llm-report.md` |

---

## 一、测试结论

**`[QA PASS 准予终验]` / `[QA 通过]`**

第 2 轮定向回归已对 `sixue-yang/feat/v13-integration @ e32d8a85feec858a22f0e3e94695b4e0601b5e11` 完成 L1 全量自动化回归、100 章含轻量 `conversations` 首屏体积复验、Stage 5A 双视口浏览器补截取证及 Stage 5B 真实 `deepseek-flash` 聚焦复验：
- 第 1 轮全部 **3 项阻断 P1**（`BUG-V13-5A-01`、`BUG-V13-5B-01`、`BUG-V13-5B-02`）与 **8 项已修复 P2** 均已 **100% 实测闭环**，零新增缺陷、零回退；
- **P0 = 0 / P1 = 0**，**`AC-01 ~ AC-32` 全部 32/32 PASS**，**`V-19 ~ V-27` 全部 9/9 PASS**，正式放行进入 **Stage 6（PM / UI / OPS + 小说-总编主编四方联合终验）**。

---

## 二、第 2 轮 L1 全量自动化门禁与性能/探针结果

### 2.1 第 2 轮 L1 全量自动化门禁（7/7 全部 PASS）

| 门禁项 | 执行命令 / 范围 | 精确结果 | 耗时 | 判定 |
| --- | --- | --- | ---: | :---: |
| **L1-1 `compileall`** | `.venv\Scripts\python.exe -m compileall -q apps/api/writer_agent_api apps/api/tests` | exit `0`，无语法/编译错误 | — | **PASS** |
| **L1-2 后端 pytest（默认非 stub）** | 隔离 `WRITER_AGENT_RUNTIME` + `pytest apps/api/tests -v -p no:cacheprovider` | **100/100 PASSED** | 7.50s | **PASS** |
| **L1-3 后端 pytest（显式 `stub`）** | `WRITER_AGENT_LLM_MODE=stub`，隔离运行态 | **100/100 PASSED** | 7.47s | **PASS** |
| **L1-4 前端 6 套单测** | `node --experimental-strip-types --test src/__tests__/*.test.ts` | **77/77 PASS**（0 fail，0 skip） | 1.05s | **PASS** |
| **L1-5 前端 ESLint** | `npm --prefix apps/web run lint` | **0 errors**，7 warnings | — | **PASS** |
| **L1-6 前端 TypeScript** | `npx tsc --noEmit`（in `apps/web`） | **0 errors** | — | **PASS** |
| **L1-7 前端生产构建** | `NEXT_PUBLIC_WRITER_AGENT_API=http://127.0.0.1:18013; npm run build` | **PASS**（exit `0`） | 3.0s | **PASS** |

> 另 R1 已全绿通过且零退化：27 份 `skill_refs/*.md` 顶部短卡 `114~215` 字、全文最大 `366` 字（`<=500`）、0 旧词、`load_phase_refs(max_chars=600)` 9 阶段 0 截断、MCP `read_writing_guide` 27/27 完整可读；CORS 放行 `localhost`/`127.0.0.1` 任意端口。

### 2.2 L2 独立破坏性 / 迁移 / 百章性能探针（R1 22/22 + R2 百章含 `conversations` 复验全绿）

| 探针组 | 实测精确指标与验证结论 | 判定 |
| --- | --- | :---: |
| **1. 百章首屏（R2 含 `conversations` 复验）** | 100 章（每章 2904 字，全量懒加载）+ 3 自定义会话（共 4 条轻量元数据且无消息体）：`GET /api/workspace` 体积 **`35,627 bytes`（`34.79 KB < 120 KB`）**，冷耗时 **`7.02 ms`**、中位 **`5.59 ms`**（min `5.04 ms` / p95 `6.20 ms < 300 ms`） | **PASS** |
| **2. 老库迁移与级联清理（R1）** | v1.2(v5) `workspace.db` + v1 `materials.db` 首次触发 `_migrate_v6` / `_migrate_v2` 全部新表新列就绪、存量零丢失、二次幂等；`DELETE /api/projects/proj-legacy-1` 返 `200`，三库残留行 `= 0`（`leftovers={}`） | **PASS** |
| **3. 单一 `PlagiarismGuard` 性能与防抄袭（R1）** | 3068 字扫描均值 **`1.49 ms`** / 峰值 **`1.76 ms`**（`<30ms`）；默认阈值 12 与 `StyleService.scan_text` 同步一致；`<40` 字短段豁免；专名/成语零误报；9+1+29 照抄高危命中；`G-06` `rewrite-plagiarism` 非 `pending` 返 `409 REVISION_INVALID_STATE`、锁章返 `409 CHAPTER_LOCKED` | **PASS** |
| **4. `.docx` 安全边界与 ZIP 炸弹（R1）** | 51 MB 解压 ZIP 炸弹与 505 条目 ZIP 炸弹均拦截返 `413 UPLOAD_TOO_LARGE`；坏 `.docx` 返 `400 IMPORT_ENCODING_UNSUPPORTED`；`<150` 字返 `400 SOURCE_TEXT_TOO_SHORT`；临时残留 `= 0` | **PASS** |
| **5. M3-1 ~ M3-5 后端契约与安全（R1）** | 6↔16 双向混合召回 0 漏查；34/34 错误码前后端逐字对齐；26 本地事件零 PII 零外网埋点；IDOR `404` / 锁章 `409` / Feature Flag 热关停 `403 FEATURE_DISABLED`；`record_stats=False` 防虚增；`G-04` 别名均 `200`；`<100` 字审稿返 `400 CHAPTER_TOO_SHORT_FOR_REVIEW` | **PASS** |

---

## 三、`V-19 ~ V-27` 双主题×双视口（9/9 全绿）与 v1.2 P2 清零核验

| 验收项 | 覆盖截图 | 实测关键数值与行为断言 | 结论 |
| --- | --- | --- | :---: |
| **V-19 / UI-15 原文双提炼向导** | `SHOT-V13-01` (Light 1440×900)<br>`SHOT-V13-02` (Dark 1024×768) | `.png` 0 请求预检拦截；无 Key 自动选 0-Token；6 分类全命中（32 条），2 条 `<45` 分噪点默认未勾；入库 Toast 附【去写作精修】；`Esc` 关闭；`sw=iw` | **PASS** |
| **V-20 / UI-16 3 档力度/溯源卡/防洗稿** | `SHOT-V13-03`/`04`/`05`<br>**R2** `SHOT-V13-R2-03` | 轻/中/深单行持久化；`safe` 溯源默认折叠；`high` 默认排除【全部采纳】并展开【一键避重重写】；**R2 `BUG-V13-5A-02` & `5B-P2-8` 闭环**：缺 `keyRules` 零白屏，6 条素材溯源卡命中 `max-h-[32vh] overflow-y-auto`（computed `maxHeight=288px`、`overflowY=auto`、`rectHeight=288px`、`scrollHeight=460px`），下方红绿 Diff 列表实测可视高 **`312.4px`（`clientHeight=312px` / `scrollHeight=941px >= 300px`）** | **PASS** |
| **V-21 / UI-16 0-Token 归一化体检与定位** | `SHOT-V13-06` (Light 1440×900)<br>`SHOT-V13-07` (Dark 1440×900) | 「每千字密度评分 · 有效字数 480 字」与热点卡；点【定位正文】自动收起抽屉，触发 `wa-para-highlight` 脉冲且保持已保存无脏态 | **PASS** |
| **V-22 / UI-17 创作参数与字数进度微条** | `SHOT-V13-08` (Light 1440×900)<br>`SHOT-V13-09` (Dark 1024×768) | 0 技术枚举暴露，`povCharacterName=沈知微` +【恢复继承全书】；**`G-02` 精确核验**：91% 绿、130% 绿、140% 切换琥珀；1024px 顶栏无折行 | **PASS** |
| **V-23 / UI-18 主编四维审稿单** | `SHOT-V13-10` (Light 1440×900)<br>`SHOT-V13-11` (Dark 1024×768) | 4 档特殊章标签单行，4 维评分+较上次+8分+批注定位/精修；`<100` 字 400；`100~299` 字 `quick_preview`；改文漂移 `409` 显【重新审稿】 | **PASS** |
| **V-24 / UI-19 夜间墨纸双主题与全站巡检** | `SHOT-V13-12`/`13`/`14`<br>**R2** `SHOT-V13-R2-01` | `FOUC=0`；**`G-03`** 精准命中（`--accent #E68560`, `--locked #C4B5FD`）；主按钮对比度 Light **`17.49:1`** / Dark **`15.22:1`**（`>=15:1`）；全站 0 亮白残块；Canvas 动态切主题重绘 | **PASS** |
| **V-25 / UI-20 窄屏专注单画布与抽屉** | `SHOT-V13-15`/`16`/`17`<br>**R2** `SHOT-V13-R2-02` | 1024×768 与 900×768 抽屉收起正文编辑区宽 **`732px >= 640px`**，`scrollWidth=innerWidth` 零横向溢出；抽屉展开/收起正常 | **PASS** |
| **V-26 / UI-20 空书架去黑话与示例书** | `SHOT-V13-18` (Light 1440×900)<br>`SHOT-V13-19` (Dark 1024×768) | 0 书空书架 6 类黑话命中 `=0`；3 步指引与折叠开发者详情正常；免 Key 一键【加载体验示例书】`<1s` 直达工作台 | **PASS** |
| **V-27 / UI-21 本地统计、6 开关与 P2 回归** | `SHOT-V13-20`/`21`/`22`<br>**R2** `SHOT-V13-R2-01`/`02` | `/stats` 与 6 项中文热开关（`403 FEATURE_DISABLED` 附【去功能开关】）PASS；**R2 `BUG-V13-5A-01` & `P2-03` 闭环**：Dark 1440/1024 冷开与硬刷新首帧均精准显示自定义会话名（有消息「主线伏笔讨论(2条)」/ 空会话「人设打磨专线(0条)」零回退），作品 A/B 快切严格隔离（`leakedA=[]` / `leakedB=[]`），`5B-P2-7` 5 处均零重复章节前缀 | **PASS** |

### v1.2 3 项 P2 清零核验（3/3 全部 PASS）
1. `ExportModal` 500px（实测 540px）格式卡不折行：**PASS**（`SHOT-V13-22.png` 上半）。
2. `ForeshadowBoard` `1024×768`「收起」不折行：**PASS**（`SHOT-V13-22.png` 下半）。
3. `P2-03` 关系图谱孤立节点零重叠 + 多会话首帧胶囊防闪：**PASS**（R1 `SHOT-V13-14.png` 孤立节点零重叠 + R2 `SHOT-V13-R2-01`/`02` 冷开与硬刷新自定义会话名零回退）。

> 第 2 轮 Console / Network 健康摘要：Console **0 Error / 0 Warning**；Network **258/258 均为 HTTP 200**，**0 外部遥测请求**、**0 5xx**、**0 4xx**。

---

## 四、`AC-01 ~ AC-32` 逐条最终验收表（32/32 全部 PASS）

| AC 组别 | 覆盖 AC | 结果 | 实测依据与 R2 闭环证据 |
| --- | --- | :---: | --- |
| **M3-1 原文双提炼与 6↔16 混合召回** | AC-01 ~ AC-04 | **PASS** | 5A L1/L2/L3（`V-19`）与 5B 真实 `deepseek-flash`（2086 字 39.96s、27 条、6 分类全覆盖、0 乱码）均全绿 |
| **M3-1 双引擎联合修订与长章稳态** | AC-05 ~ AC-06 | **PASS** | R2 闭环 **`BUG-V13-5B-01`**（风格包 `style-b80353a9a0` 经 `context-preview`/`generate`/`generate-stream` 全通道注入 `style_anchor`）与 **`BUG-V13-5B-02`**（32 段/1441 字长章 `diagnose` **`9.76s`**、`fusion-revision` **`40.16s`** 含 1 次 `autoRewritten=true`，较 R1 `76.35~89.59s` 降幅 47%~55%）；高 AI 样本 `deAiScore 34→100` |
| **M3-1 防洗稿 `PlagiarismGuard` 与溯源卡** | AC-07 ~ AC-09 | **PASS** | 1.49ms 扫描、9+1+29 高危命中、默认排除【全部采纳】、安全态折叠、`rewrite-plagiarism` 409 守卫与 R2 `5B-P2-8` 溯源卡限高 288px 内滚（Diff 可视高 312.4px）全绿 |
| **M3-1 0-Token 归一化体检** | AC-10 ~ AC-11 | **PASS** | `V-21`（`SHOT-V13-06`/`07`）与 5B 得分对比实测通过 |
| **M3-2 创作参数、覆写与 27 份写作指南** | AC-12 ~ AC-15 | **PASS** | `G-01`/`G-02`/`G-04` 均命中（`V-22`），27/27 `skill_refs` 短卡 `<=500` 字、0 截断；5B 第 5 章覆写陆三视角生效；R2 `generate`/`generate-stream` 传 `targetChapterId` 均正确生效 |
| **M3-3 主编四维审稿单** | AC-16 ~ AC-19 | **PASS** | `V-23`（`SHOT-V13-10`/`11`）及 5B Ch1(86)/Ch10(79) 真实审稿（`SHOT-LIVE-02`）全绿 |
| **M3-4 `.dark` 夜间墨纸与对比度/FOUC** | AC-20 ~ AC-22 | **PASS** | `FOUC=0`，对比度 Light `17.49:1` / Dark `15.22:1`，`G-03` 精确命中，全站 0 亮白残块 |
| **M3-4 窄屏专注抽屉与书架冷启动去黑话** | AC-23 ~ AC-25 | **PASS** | `V-25`/`V-26` 正文宽 `732px >= 640px`，零横向溢出，6 类黑话 0 命中，一键示例书 `<1s` 直达 |
| **M3-5 本地统计、Feature Flag、Lint、迁移** | AC-26 ~ AC-30 | **PASS** | `/stats` 真实渲染 + `record_stats=False` 防虚增 + 6 开关热生效 `403` + `npm run lint` 0 error + `_migrate_v6`/`_migrate_v2` 幂等与级联清理 `leftovers={}` |
| **v1.2 留档 P2 清零与多会话首帧** | AC-31 | **PASS** | `ExportModal` 540px 单行、`ForeshadowBoard` 1024「收起」单行、关系图谱孤立节点零重叠及 R2 **`BUG-V13-5A-01`/`P2-03` 闭环**（冷开与硬刷新首帧自定义会话名零回退、作品 A/B 快切严格隔离） |
| **34 错误码、26 隐私事件与全端无遥测** | AC-32 | **PASS** | 34/34 逐字对齐，26 事件零 PII，5A(R1+R2) 与 5B 外部网络请求均为 `0` |

---

## 五、Bug 闭环追踪总表（R1 3 项 P1 + 8 项 P2 全部闭环）

| Bug ID | 级别 | 标题 | 当前状态 | R2 闭环实测证据 |
| --- | :---: | --- | :---: | --- |
| **`BUG-V13-5A-01`** | **P1** | 多会话冷加载竞态丢弃与重置导致历史会话不可切 & `P2-03` 失效 | **已关闭（R2 PASS）** | `GET /api/workspace` 返回轻量 `conversations`（100 章仍 `34.79 KB`）；Dark 1440/1024 冷开与硬刷新首帧即显示自定义会话名，作品 A/B 快切零串写（`SHOT-V13-R2-01`/`02`） |
| **`BUG-V13-5B-01`** | **P1** | REST 续写/流式生成与 `context-preview` 漏注入 `style_anchor` | **已关闭（R2 PASS）** | `style-b80353a9a0` 绑定后 `context-preview`/`generate`（14.53s/1376 字）/`generate-stream`（21.24s/957 delta）均已注入 `style_anchor` |
| **`BUG-V13-5B-02`** | **P1** | 整章 `fusion-revision` / `/api/diagnose` 串行诊断耗时 76~90s | **已关闭（R2 PASS）** | 32 段/1441 字长章 `diagnose` **`9.76s`**、`fusion-revision` **`40.16s`**（含 1 次 `autoRewritten=true`，降幅 47%~55%） |
| **`BUG-V13-5A-02`** | P2 | `RevisionProvenanceCard` 缺 `keyRules` 可选链防护 | **已关闭（R2 PASS）** | 缺失 `styleProfile.keyRules` 修订打开零白屏、Console 0 Error |
| **`5B-P2-1`** | P2 | `generate-outline` 字符串 `infoRelease` 拆字及缺 `chapterId` | **已关闭（R2 PASS）** | 3 章大纲回填有效 `chapterId`，9 条 `keyEvents` 均为完整语义句，单字拆裂 `= 0` |
| **`5B-P2-2`** | P2 | `generate-stream` 未透传 `targetChapterId` | **已关闭（R2 PASS）** | `generate` 与 `generate-stream` 传 `targetChapterId` 均生效（注：`context-preview` 留档见下） |
| **`5B-P2-3`** | P2 | `knowledge-query` 未读 v1.2 新结构化表 | **已关闭（R2 PASS）** | `knowledge-query` `0.78s` 精准答出 `character_states`/`foreshadows` 陆三旧银牌编号秘密 |
| **`5B-P2-4`** | P2 | 摘要 Prompt 缺 `currentLocation`/`currentStatus` | **已关闭（R2 PASS）** | 第 7 章 `memory_sync` 精准提取落库 `currentLocation` 与 `currentStatus`（注：手动 `summarize` 留档见下） |
| **`5B-P2-5`** | P2 | 异步摘要偶发 JSON 解析失败缺 1 次自动重试 | **已关闭（R2 PASS）** | `summary_service.py:118-154` 实现 1 次 `temperature=0.1` 严格 JSON 纠偏重试，`memory_sync` 自动复用 |
| **`5B-P2-7`** | P2 | 章节徽标后重复显示「第 N 章」前缀 | **已关闭（R2 PASS）** | 章节目录、编辑器顶栏、时间线、伏笔抽屉与修订列表 5 处均零重复前缀（`SHOT-V13-R2-01`） |
| **`5B-P2-8`** | P2 | Diff 溯源卡展开 6 条后下方 Diff 可视高仅余 133px | **已关闭（R2 PASS）** | 溯源卡 `maxHeight=288px / scrollHeight=460px` 内滚，下方 Diff 列表可视高 **`312.4px >= 300px`**（`SHOT-V13-R2-03`） |

### 留档观察的非阻塞 P2（3 项，不阻塞 v1.3 发布，建议后续小迭代顺手收口）
1. **`POST /api/projects/{pid}/context-preview`**（`apps/api/writer_agent_api/routers/workspace.py:635`）：仅读取 `afterChapterId` 未读取 `targetChapterId`（生产生成通道 `generate` / `generate-stream` 已双支持不受影响）。
2. **手动 `POST .../chapters/{cid}/summarize`**（`apps/api/writer_agent_api/routers/workspace.py:550`）：仅写 `chapter_summaries` 未同步调用 `apply_character_state_changes`（自动 `memory_sync` 与 `generate_chapter->extract_and_update` 已完整回写 `character_states`）。
3. **`5B-P2-6`**（`dsh_runner.py:61, 778-779`）：当前独立测试 Worktree 未安装 `apps/dsh/node_modules`，`dshReady=false`（不影响核心 API-SSE 与 MCP 33 工具健康）。

---

## 六、完整 28 张双主题×双视口截图证据索引（供 Stage 6 四方终验复用）

### R1 全量双主题×双视口截图（`C:\Project\WriterAgent\docs\qa\evidence\v1.3-r1\`，22 张）
1. `SHOT-V13-01.png` (109,791 B) — V-19 原文双提炼向导（Light 1440×900）
2. `SHOT-V13-02.png` (115,807 B) — V-19 原文双提炼向导（Dark 1024×768）
3. `SHOT-V13-03.png` (260,933 B) — V-20 3 档力度/溯源卡/防洗稿（Light 1440×900）
4. `SHOT-V13-04.png` (256,004 B) — V-20 双引擎 Diff 与高危防洗稿默认排除（Dark 1440×900）
5. `SHOT-V13-05.png` (168,940 B) — V-20 溯源与防洗稿（Dark 1024×768）
6. `SHOT-V13-06.png` (281,298 B) — V-21 0-Token 归一化体检与定位（Light 1440×900）
7. `SHOT-V13-07.png` (115,581 B) — V-21 0-Token 归一化体检脉冲定位（Dark 1440×900）
8. `SHOT-V13-08.png` (81,139 B) — V-22 网文创作参数与进度微条（Light 1440×900）
9. `SHOT-V13-09.png` (98,583 B) — V-22 创作参数与 G-02 进度条（Dark 1024×768）
10. `SHOT-V13-10.png` (323,823 B) — V-23 主编四维审稿单（Light 1440×900）
11. `SHOT-V13-11.png` (186,725 B) — V-23 主编四维审稿单（Dark 1024×768）
12. `SHOT-V13-12.png` (76,207 B) — V-24 夜间墨纸书架/全局暗色巡检（Dark 1440×900）
13. `SHOT-V13-13.png` (126,155 B) — R1 `BUG-V13-5A-01` 留证（已在 R2 关闭，见 `SHOT-V13-R2-01`）
14. `SHOT-V13-14.png` (95,033 B) — V-24 关系图谱孤立节点零重叠（Dark 1440×900）
15. `SHOT-V13-15.png` (71,196 B) — V-25 窄屏专注单画布与抽屉（Light 1024×768）
16. `SHOT-V13-16.png` (137,565 B) — V-25 窄屏暗色正文宽 732px 零溢出（Dark 1024×768）
17. `SHOT-V13-17.png` (68,982 B) — V-25 超窄屏专注画布（Dark 900×768）
18. `SHOT-V13-18.png` (80,653 B) — V-26 空书架去黑话与示例书引导（Light 1440×900）
19. `SHOT-V13-19.png` (66,897 B) — V-26 空书架与开发者折叠详情（Dark 1024×768）
20. `SHOT-V13-20.png` (81,027 B) — V-27 本地创作统计 `/stats`（Light 1440×900）
21. `SHOT-V13-21.png` (266,004 B) — V-27 `/stats` 与 6 项功能开关（Dark 1440×900）
22. `SHOT-V13-22.png` (181,289 B) — V-27 v1.2 P2 回归：`ExportModal` 540px & `ForeshadowBoard`「收起」单行（1024×768）

### Stage 5B 真实 DeepSeek 脱敏实战截图（`C:\Project\WriterAgent\docs\qa\evidence\v1.3-live\`，3 张）
1. `SHOT-LIVE-01-ten-chapters-workbench-1440.png` (105,511 B) — 《白鹭夜行录》10 章写作台实况（1440×900）
2. `SHOT-LIVE-02-editor-review-4d-1440.png` (267,130 B) — 第 10 章真实 `deepseek-flash` 主编四维审稿单 79/100（1440×900）
3. `SHOT-LIVE-03-dual-engine-diff-source-1440.png` (251,268 B) — 第 3 章真实双引擎红绿 Diff（11 Hunk）与溯源卡（1440×900）

### R2 定向闭环补截截图（`C:\Project\WriterAgent\docs\qa\evidence\v1.3-r2\`，3 张）
1. `SHOT-V13-R2-01-multisession-dark-1440.png` (119,080 B) — **`BUG-V13-5A-01` & `5B-P2-7` 闭环**：Dark 1440×900 冷开/硬刷新首帧自定义会话名零回退、5 处零重复章节前缀
2. `SHOT-V13-R2-02-multisession-dark-1024.png` (131,586 B) — **窄屏多会话闭环**：Dark 1024×768 冷刷新多会话与抽屉零横向溢出（`scrollWidth=1024`）
3. `SHOT-V13-R2-03-diff-provenance-scroll-1440.png` (234,086 B) — **`5B-P2-8` & `BUG-V13-5A-02` 闭环**：6 素材溯源卡 288px 内滚、下方 Diff 列表可视高 `312.4px >= 300px`、缺 `keyRules` 零白屏（1440×900）
