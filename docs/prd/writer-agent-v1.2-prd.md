# WriterAgent v1.2 二期产品需求文档（PRD）：百章防吃设定动态记忆引擎与 Diff 共创闭环

| 文档属性 | 内容 |
| --- | --- |
| **文档版本** | `v1.1.0`（Stage 2 第 1 轮修订：完整吸收小说总编 B-01~B-05 与 ARCH/OPS 口径对齐） |
| **创建日期** | 2026-12-26 |
| **责任人** | 资深产品经理（`bot:资深产品经理PM-AGY-DEV`） |
| **目标项目** | `C:\Project\WriterAgent`（仓库：`sixue-yang/WriterAgent`，基线：`main @ ec47e7e` / `tag v1.1.0`） |
| **产品最高定位** | **作者个人的 AI 小说生成助手**（本地隐私优先 · 对标「现象级产品」标准滚动打磨） |
| **关联追踪** | PMO 派单 `item:13` / PM PRD 卡 `item:14` / 上游路线图：`docs/prd/writer-agent-v1.1-prd.md` |

---

## 一、背景与业务目标

### 1.1 背景与核心痛点

一期 v1.1 已完成「止血与信任底线」建设（统一模型真相源、编辑器防丢稿与 `locked` 真定稿锁、异步记忆解耦、对话分页、安全加固与基础 TXT/MD 导出），解决了作者“敢不敢用”的问题。

但当独立中文网文作者真正用 WriterAgent 进入 **30～100+ 章长篇连载** 后，当前系统存在 4 类决定产品口碑与留存的**核心护城河短板**：

1. **长篇“吃设定”与上下文装配失真**：
   - 写第 N 章时，`context_blocks.py` 查的是尚未写完的第 N 章空状态表，且 `DEF-03` 键名错位（读取 `relationshipChange`/`secret` 而非 `currentRelationshipChange`/`currentSecret`）且未透传 `project_id`；`upsert_character_state` 使用 `INSERT OR REPLACE` 局部更新会抹空旧字段；
   - 世界观整块硬塞进 `required=True` 导致长世界观（>5000 字）直接挤爆 4000 Token 预算，将角色、伏笔、近章摘要与前章尾段全部挤丢；
   - 角色硬截断 `chars[:8]`、无时间线与战力/道具/势力词条、禁忌便签（`note`）未被列为必保块、修改前章时近章摘要未按 `chapter_order < 当前章` 隔离导致“未来剧透”、前章尾段仅 200 字衔接断气；
   - 伏笔规划台账 `foreshadows` 与写后事件流 `foreshadowing_events` 彻底割裂，已回收伏笔反复催收；`verify_service.py` 与 `creation_service.py` 大纲生成仍只读老旧 `story_assets`。
2. **人机共创精修缺乏安全闭环**：
   - 局部润色只有整章覆写或纯文本预览，缺少段落级安全修改（`patch_chapter_segment`）与字数突降护栏，一次误覆可能毁掉半章心血；
   - 缺乏原文 vs 修订稿的**可视化红绿 Diff 逐段采纳/拒绝/一键回滚**，修订历史被硬截断在全书 20 条，多段融合只检索第 1 段素材；编辑器内 6 个润色/诊断/去 AI 味入口重叠、心智混乱。
3. **关键设定视图存在“只读死胡同”与卷章断层**：
   - 伏笔看板（`ForeshadowBoard`）与关系图谱（`RelationsGraphPanel`）完全只读，建完伏笔无法改名改状态、无法手动连线增删人物关系；章节无法手动归卷，写作页「卷纲」Tab 空态要求跨页去「设定」选卷；`BookOutlineEditor` 缺脏态保护与删除确认，`CharacterEditDrawer` 别名输入逗号被吞。
4. **老作者迁移成本高、多会话缺失与百章性能瓶颈**：
   - 老书 `.txt` 存稿无法一键自动分章导入续写；缺少 `.docx` 与设定集备份导出及 MCP 同步导出；「新对话」只清后端 session 不建新会话不清空视图；`GET /api/workspace` 全量下发所有章节正文、SSE `workspace_update` 每次全量序列化整本书，百章长篇必然卡顿雪崩。

### 1.2 本期成功衡量指标（v1.2 退出门槛）

| 指标维度 | 量化验收目标 |
| --- | --- |
| **百章防吃设定能力** | 模拟 50~100 章长篇（含 >6000 字世界观、20+ 角色、15+ 伏笔、时间线与战力词条）：写第 N 章时前 `N-1` 章出场角色状态回溯命中率 **100%**、禁忌便签被裁剪率 **= 0%**、回头改前章未来剧透事件 **= 0**、已回收伏笔误催收率 **= 0%** |
| **人机 Diff 共创闭环** | 局部修改误覆整章事件 **= 0**；整章字数骤降 >40% 拦截率 **100%**；红绿 Diff 逐段采纳/拒绝/应用/回滚闭环通过率 **100%**；对 `locked` 章 Diff 写回与 `patch_chapter_segment` 拦截率 **100%** |
| **只读死胡同清零** | 伏笔看板、关系图谱、卷章归属、总纲/卷纲/章纲/正文四级联动 100% 支持可视化 CRUD，无跨页死胡同 |
| **进出自由与百章性能** | 100 章 × 3000 字项目 `GET /api/workspace` 响应体 **< 120 KB**（正文懒加载）、加载耗时 **< 300ms**；整书/单章 DOCX 与设定集 MD/JSON 导出成功率 **100%**；标准中文老书 `.txt` 自动分章导入预览与事务落库成功率 **100%** |
| **工程与兼容性底线** | 旧版 v1.1 SQLite 数据库零手动干预自动平滑迁移（不丢旧数据）；后端 `pytest`（默认+stub 双模式）、前端单测、`tsc --noEmit`、`npm run build` **100% 全绿**；`AC-01 ~ AC-32` 全部 PASS |

---

## 二、范围界定

### 2.1 必做范围（P0 — 五大核心模块，缺一不可）

| 模块编号 | 模块名称 | 核心交付内容 |
| --- | --- | --- |
| **M2-1** | **百章级动态记忆引擎（核心护城河）** | 根治 `DEF-03` 角色状态跨章回溯（前 `N-1` 章）+ 字段级增量合并 + `camelCase` 统一；伏笔 `foreshadows` ↔ `foreshadowing_events` 双表联动闭环；`verify_service` & `creation_service` 升级读新版结构化表；写前动态上下文装配引擎 V2（禁忌便签必保、世界观核心铁律常驻 + 词条 FTS5 按需召回、动态角色召回破 `[:8]`、防未来剧透隔离、600–800 字尾段衔接）；新增 `timeline_events`（时间线）与 `lore_entries`（战力/境界/道具/势力词条）全栈支持（DB + REST + MCP + 前端） |
| **M2-2** | **人机共创 Diff 闭环与润色入口收口** | 新增段落级修改 `patch_chapter_segment`（REST + MCP）与整章覆盖字数突降（>40%）保护；候选修订稿机制 + 可视化红绿 Diff 逐段采纳/拒绝/一键应用写回/一键回滚（严格受 `locked` 保护）；取消全书 20 条修订上限改为按章/分页查询；修复多段融合仅检索首段素材；升级 `RevisionsClient.tsx` 支持按章筛选/Diff/直接恢复；编辑器 6 入口收口为清晰 2 层（0-Token 秒检点热点定位高亮正文 → 定点精修统一进 Diff 确认写回） |
| **M2-3** | **卷章联动与只读死胡同变真编辑器** | 章节支持新建选卷、手动改卷与跨卷拖拽；写作页「卷纲」Tab 空态提供直接选卷下拉与一键新建卷，打通总纲→卷纲→章纲→正文联动；`ForeshadowBoard.tsx` 升级为可编辑详情抽屉 + 关联写后伏笔事件轨迹 + 订阅 `assetVersion`；`RelationsGraphPanel.tsx` 支持缩放/平移/点节点跳编辑/手动增删改关系；`BookOutlineEditor.tsx` 补齐脏态保护、删除二次确认与响应 AI 更新；修复 `CharacterEditDrawer` 别名/列表输入逗号被吞（QA P1-7 剩余项） |
| **M2-4** | **进出自由、多会话管理与长篇性能优化** | 新增整书/单章 `.docx` 导出 + 设定集 `.md`/`.json` 导出 + MCP `export_project`；书架新增老书 `.txt` 存稿自动分卷分章导入与预览微调入库；完整「新对话」真建新 `conversationId` + 多会话切换/重命名/删除；百章性能优化（列表与正文分离按章懒加载 + SSE `workspace_update` 改轻量变更域事件增量刷新）；修复 `navigateCanvas` 持久化短路；统一 `SettingsClient` 素材库关联状态 |
| **M2-5** | **v1.1 非阻塞留档尾项顺手清零** | `ConfirmDialog` `Esc` 捕获阶段拦截防三层穿透；全局弹窗统一委托 `handleGlobalModalEscape`；`streamDshChat` 兼容 `\r\n\r\n` 与流尾 flush；`ChapterOutlineEditor` 切章同步 `setOutline(null)`；`import_upload` 保留清洗后原始文件名；`shouldOfferDraftRecovery` 自动清理过期非失败草稿；连续双 Toast 堆叠优化 |

### 2.2 选做范围（P1 — 仅在 P0 全绿且不拖期时顺带交付）

1. **红绿 Diff 视图模式切换**：支持在「行内对比（Inline）」与「双栏对比（Side-by-Side）」之间一键切换（默认行内对比，适配双栏工作台窄画布）。
2. **设定集导出模块勾选**：导出设定集弹窗支持勾选要包含的模块（故事核/世界观与词条/角色与关系/卷章纲/伏笔/时间线，默认全选）。
*(注：老书导入预览中的「向上合并至上一章」已根据小说总编 B-05 意见由 P1 提升至 **M2-4 P0 必做**。)*

### 2.3 本期明确不做（Out of Scope — 严守边界，留待三期 v1.3）

以下能力明确归属三期 v1.3 或永久不做，**v1.2 研发严禁偷渡扩张**：

- ❌ 项目/章纲级显式网文生产参数控制面（单章目标字数、POV 视角强约束、起点/番茄/晋江平台节奏模板、黄金三章钩子强约束）——归属 **v1.3**
- ❌ `skill_refs/` 27 份写作指南体系重构与瘦身——归属 **v1.3**
- ❌ 归一化升级版去 AI 味评分引擎与「主编级审稿单」（OOC / 水字数 / 爽点节奏 / 章尾钩子多维打分）——归属 **v1.3**
- ❌ 夜间护眼暗色主题切换与窄屏（≤1024px）抽屉式响应式重做——归属 **v1.3**
- ❌ 全站其余历史页面文案彻底去黑话、本地可视化数据统计面板、Feature Flag 开关管理后台、完整 Playwright CI 流水线——归属 **v1.3**
- ❌ `.epub` / `.pdf` 出版排版导出、云端多端同步、多人实时协作、网文平台自动发布爬虫——**永久不做**

---

## 三、核心业务流程与异常分支

### 3.1 M2-1：百章级动态记忆引擎（防吃设定核心护城河）

#### 主流程 A：角色动态状态跨章回溯、字段对齐与闪回隔离（B-02）
1. **字段对齐与幂等迁移**：
   - `character_states` 完整保留现网已有字段 `current_identity`（马甲/官职/明面身份），同时通过幂等 `ALTER TABLE` 迁移补齐 `current_location`（当前位置）、`current_status`（生死/伤势/修为境界等核心状态）与 `is_flashback INTEGER NOT NULL DEFAULT 0`（闪回/回忆章标记）；
   - 统一 REST、MCP 与内部数据结构输出标准 `camelCase` 字段：`characterId`、`chapterId`、`currentIdentity`、`currentGoal`、`currentLocation`、`currentStatus`、`currentResources`、`publicImage`、`currentRelationshipChange`、`currentSecret`、`isFlashback`、`updatedAt`，并在写入层向下兼容旧别名入参（如 `relationshipChange` → `currentRelationshipChange`、`secret` → `currentSecret`）。
2. **字段级增量合并（告别覆写抹空）**：
   - 重构 `WorkspaceService.upsert_character_state(project_id, character_id, chapter_id, payload)`：先按 `(project_id, character_id, chapter_id)` 查询已有记录，仅对本次 `payload` 中显式传入且非 `None` 的字段执行更新（未传字段 **100% 保留原值**），彻底废除 `INSERT OR REPLACE` 抹空旧字段行为。
3. **写第 N 章时的前 `N-1` 章实时跨章状态回溯（兼容插章/重排与闪回隔离）**：
   - 新增聚合查询 `get_effective_character_states_before(project_id, target_chapter_order, character_ids=None)`：
     - **实时 `JOIN chapters`** 按当前最新 `chapters.chapter_order < target_chapter_order` 过滤（彻底兼容作者中途插章或拖拽重排章节顺序，不依赖静态冗余章号）；
     - **闪回/回忆章隔离**：过滤排除 `is_flashback = 1` 的回忆/闪回章状态记录，避免回忆过去的章节状态倒灌污染后续主线章；
     - 对每位角色按 `chapters.chapter_order DESC` 回溯每个状态维度，取**最近一次非空有效值**拼装「进入第 N 章前该角色的真实当前状态快照」；
     - **已死亡/永久退场角色护栏**：当某角色最新 `currentStatus` 含死亡/阵亡/已故/永久退场状态时，在写前上下文中显式高亮标注 `[已死亡/退场 · 严禁复活串场，除非写明确回忆/闪回]`。
   - 根治 `knowledge/context_blocks.py` 中 `DEF-03`：透传 `project_id`、正确读取 `currentIdentity`/`currentLocation`/`currentStatus`/`currentRelationshipChange`/`currentSecret` 等全部有效字段。

#### 主流程 B：伏笔双表联动闭环与防误关 `resolved` 护栏（B-03）
1. **数据关联增强**：`foreshadowing_events` 新增可选关联字段 `foreshadow_id TEXT NULL` 与确认态 `sync_status TEXT DEFAULT 'pending'`（`pending | synced | ignored`），启动时幂等 `ALTER TABLE` 兼容旧库不丢数据。
2. **写后自动关联与防误关权限收紧**：
   - 章节写后记忆同步（DSH `sync_chapter_memory` 或后台异步队列）提取到伏笔事件（`planted` / `advancing` / `resolved`）时：
     - 精确命中台账（显式传 `foreshadow_id` 或编号/标题完全命中）且动作为 `planted` 或 `advancing`：允许自动单向推进台账状态（`untriggered → planted → advancing`），同时以**追加模式记录历次推进章节轨迹，严禁覆盖抹除早期埋设/推进记录**（若台账已为 `resolved`/`abandoned` 则不倒退）；
     - **防 AI 误关长线伏笔红线**：任何将伏笔置为 `resolved` 的写后提取事件（至少所有 `mid` 中线 / `long` 长线伏笔，推荐全层级统一确认）**严禁自动静默关闭台账**，一律挂为 `sync_status='pending'` 待作者审批；
     - **模糊/新建线索**：同样挂为 `sync_status='pending'`，在伏笔看板与编辑器伏笔抽屉展示待确认条，分别提供：
       - 对命中台账的疑似回收事件：**【确认回收】【仅记为阶段推进】【忽略】**；
       - 对未匹配的新线索：**【关联已有伏笔】【转为新伏笔台账】【忽略】**。
3. **逾期置顶与已回收退出催收**：
   - `active_foreshadows` 仅包含状态为 `planted`/`advancing` 的活跃伏笔，按优先级排序：**① 已超过 `targetResolveChapterOrder` 的逾期伏笔（显式标注 `[已逾期]`）→ ② 距离计划回收章 ≤ 5 章的临近伏笔 → ③ 其余活跃伏笔**（上限 10 条）；
   - 一旦台账经作者确认变为 `resolved` 或 `abandoned`，写前上下文与一致性检查清单**立即剔除**，杜绝已回收伏笔反复催收。

#### 主流程 C：写前动态上下文装配引擎 V2（B-01 重排优先级 + 2 字短词双路召回 + B-02 跨卷转场）
按以下经过网文长篇实测校准的优先级与默认 **6000 tokens** 总预算硬帽装配写前上下文（确保 `previous_tail` 与 `recent_summaries` 绝不被前段长块挤掉，同时输出 `blocks` 明细与 `dropped` 列表供可观测调试）：

| 优先级 | Block ID | 是否必保 (`required`) | 预算硬帽与装配规则 |
| :---: | --- | :---: | --- |
| **P0** | `constitution` | ✅ 必保 | 精简创作宪法核心约束（**≤ 300 tokens**） |
| **P0** | `author_notes`（禁忌/雷区便签） | ✅ **必保** | 读取 `story_assets(type='note')` 创作便签/禁忌雷区（**≤ 800 tokens**，按置顶/最新优先排序，极端超长仅对尾部裁剪并附提示，**绝不整体丢弃**） |
| **P1** | `chapter_outline` | ✅ 必保（有章纲时） | 当前目标章的完整章纲（含出场角色 `participants`、冲突、兑现点、章尾钩子） |
| **P1** | `style_anchor` | ✅ 必保（绑定风格时） | 绑定风格包的声音宪法 + 当前场景 FTS5 微范例（**≤ 600 tokens**） |
| **P2** | `story_core` + `world_iron_rules` | ✅ 必保（严格限额） | 故事核 + 世界观核心铁律常驻摘要（优先取 `lore_entries(is_core_rule=1)`，剩余额度再截取 `story_assets(type='worldbuilding')`，**合计硬限 ≤ 800 tokens**） |
| **P2** | `previous_tail` | 高优保底 | **严格取紧邻前章（`chapter_order < 当前章序` 最大有效非空章）的结尾 600–800 字**（**≤ 550 tokens**，按自然句界/段界切分不腰斩半句）；**跨卷转场隔离**：若 `prev.volume_id != curr.volume_id`（跨卷首章），自动缩至 **~300 字** 并附引导标记 `[上卷尾声，注意卷间转场或时间跳跃]` |
| **P3** | `characters` + `character_states` | 高优保底 | **打破 `chars[:8]` 硬截断**，总计 **≤ 1100 tokens**：① 当前章纲 `participants` 命中角色 + 所有 `protagonist` 主角输出完整核心档案与前 `N-1` 章跨章动态状态（含死亡/退场红标）；② 近 5 章高频出场配角以单行精简格式补充（总上限 15 人） |
| **P3** | `recent_summaries` | 高优保底 | **严格按 `chapter_order < 当前章序` 过滤**（绝不剧透未来章节），**≤ 600 tokens**（预算紧时保底最近 **3 章**，预算充足自动扩至最近 **5 章**） |
| **P4** | `lore_recall`（词条双路召回） | 视预算按需 | **≤ 600 tokens，Top-5**。采用**双路合并去重召回**解决 SQLite FTS5 `trigram` 对 2 字词盲区：① **直击路（高优先）**：扫描当前章纲/场景查询串，对项目内所有 `lore_entries.name` 及 `aliases` 执行直接子串匹配（100% 精准召回「金丹」「灵石」「宗门」等 2 字短词与别称）；② **全文路（补全）**：对 ≥3 字词元走 `lore_entries_fts`（FTS5 `trigram`）补齐全文相关词条 |
| **P4** | `active_foreshadows` | 视预算按需 | **≤ 450 tokens，上限 10 条**；已逾期（标 `[已逾期]`）与临近 5 章回收的活跃伏笔绝对置顶，已 `resolved`/`abandoned` 严禁入列 |
| **P5** | `volume_outline` + `timeline_recent` | 视预算按需 | 当前章所属卷纲 + 截至当前章（`chapter_order <= 当前章`）的最近 **8 条** 关键时间线事件（**合计 ≤ 500 tokens**） |

> 注：以上 P0~P5 满载硬帽合计约 5,900 tokens（留足章纲弹性空间），可确保在默认 6,000 tokens 预算下，`P0~P3`（含禁忌便签、前章尾段、角色动态状态与近章摘要）在任何长世界观场景下均**100% 稳定保留不被挤掉**。

#### 主流程 D：新旧表一致性统一 + 时间线与词条全栈支持
1. **升级旧引擎读新表**：
   - `verify_service.py`（一致性检查）：同时读取 `characters` 表、`get_effective_character_states_before` 最新状态、未回收 `foreshadows` 表、`lore_entries` 相关词条、`timeline_events` 近期节点及 `story_assets(type='note')` 禁忌便签；若老项目新表为空则无缝回退兼容 `story_assets` 旧数据。
   - `creation_service.py`（`generate_outline` 大纲生成）：读取 `characters` 表、`volumes` 表、`foreshadows` 表、`lore_entries` 关键铁律与 `timeline_events`，不再仅依赖 `story_assets`。
2. **新增两张结构化表与双端入口**：
   - **`timeline_events`（时间线事件表）**：字段含 `id`、`project_id`、`story_time`（故事内时间点，如“大渊历三年秋”）、`chapter_id`（关联章节，可选）、`chapter_order`（用于排序与防剧透隔离）、`title`（事件标题）、`description`（事件详情）、`participants`（关联角色列表 JSON）、`impact`（后果影响）、`sort_order`、`created_at`、`updated_at`。
   - **`lore_entries`（结构化词条百科表）**：字段含 `id`、`project_id`、`category`（枚举：`power_system` 战力境界 / `item` 道具宝物 / `faction` 势力宗门 / `location` 地理场景 / `rule` 世界铁律 / `other` 其他）、`name`（词条名）、`aliases`（别名 JSON）、`summary`（一句话核心规则/等级）、`detail`（详细设定）、`is_core_rule`（布尔：是否作为核心铁律常驻写前上下文）、`tags`（标签 JSON）、`created_at`、`updated_at`；同步建立 **SQLite FTS5 `trigram` 虚拟表索引**支撑写前精准按需召回。
   - **MCP 工具同步暴露**：新增 `upsert_timeline_event`、`list_timeline_events`、`upsert_lore_entry`、`search_lore_entries`（均带严格枚举校验与跨项目隔离）。
   - **前端管理入口**：在「设定 → 设定目录（`AssetTree`）」新增「世界词条（战力/道具/势力）」与「时间线」两个分组，支持卡片/列表查看、分类筛选、新建、编辑保存、危险删除，并响应 `assetVersion` 实时同步 AI 写入。

#### 异常分支（M2-1）
- **旧版 v1.1 数据库升级**：后端启动初始化时自动幂等执行建表（`timeline_events`、`lore_entries`、`lore_entries_fts`）与缺列补充（`foreshadowing_events.foreshadow_id` 等），老项目 0 报错直接可用，既有 `story_assets` 世界观无词条时自动按段落切分并限额截断注入 `world_iron_rules`。
- **修改第 1 章或无前章**：`previous_tail` 与 `recent_summaries` 为空不注入，`get_effective_character_states_before` 返回空列表不报错。
- **超长世界观（20,000 字）**：`world_iron_rules` 强制不超过 900 tokens 预算上限，其余通过 FTS5 按需召回，确保 `characters`/`active_foreshadows`/`recent_summaries`/`previous_tail` 不会被挤丢。

---

### 3.2 M2-2：人机共创 Diff 闭环与润色入口收口

#### 主流程 A：统一段落契约、局部修改工具与字数突降保护（B-04）
1. **统一自然段切分契约（防三端索引漂移）**：
   - 后端 `patch_chapter_segment`、0-Token 体检（`style_service.py`）与前端编辑器定位逻辑必须共用同一套**非空自然段 1-based 切分规则**（先统一 `\r\n` / `\r` → `\n`，按换行拆行后过滤空白行，第 `k` 条非空段即「第 `k` 段」，与中文网文单/双换行分段完全对齐）。
2. **段落级修改能力（`patch_chapter_segment`）**：
   - 新增后端服务与 MCP 工具 `patch_chapter_segment(project_id, chapter_id, mode, target_anchor_or_index, replacement_text, reason, apply_mode="candidate"|"direct", context_before?, context_after?)`：
     - 支持按「段落序号（1-based `paragraph_index`）」或「原文精确唯一片段（`anchor_text`）」定位局部区间；
     - **短对话段兜底定位**：对短对话/高频重复短句（如“嗯。”“好。”），允许同时传 `paragraph_index` + 相邻上下段锚点（`context_before` / `context_after`）联合精准定位，避免反复触发 `SEGMENT_AMBIGUOUS`；
     - **一次多段精修单快照合并**：当一轮对话需同时修改同一章节的多个段落（如批量修 3 处热点段）时，支持在一次调用或同一批次内**基于同一份原稿快照合并产出单份 `pending` 候选修订稿**（按原稿索引倒序应用替换），彻底杜绝连改多段导致的后续段落索引偏移错位；
     - 校验 `locked` 定稿锁（`locked` 章节若 `apply_mode="direct"` 直接拒绝返回 `409 CHAPTER_LOCKED`，仅允许 `apply_mode="candidate"` 生成只读修订建议）；
     - 锚点在正文中未命中返回 `404 SEGMENT_NOT_FOUND`，命中多处且无唯一段落/邻段锚点返回 `409 SEGMENT_AMBIGUOUS`，严禁静默盲改。
3. **整章覆写字数突降保护**：
   - `save_chapter_draft`（MCP）与整章写回接口在更新已有章节正文时：若原章节长度 **≥ 500 字**，且新正文长度 **< 原长度 × 60%**（字数骤降超过 40%），且调用方未显式传 `force_overwrite=True`：
     - **拦截直接覆盖正文**，自动将新内容保存为一条 `status="pending"` 的候选修订稿，并返回告警 `{"ok": False, "code": "WORD_COUNT_DROP_GUARD", "revisionId": "...", "originalChars": ..., "newChars": ..., "error": "新稿字数比原文少了超过 40%，为防误覆已转为待审修订稿，请在对比面板确认后应用。"}`。

#### 主流程 B：可视化红绿 Diff 修订闭环与修订页升级（B-04）
1. **候选修订稿状态机**：`revisions` 表新增字段 `status`（`pending` 待确认 / `applied` 已应用 / `rejected` 已拒绝 / `rolled_back` 已回滚）、`scope`（`segment` 局部段 / `chapter` 整章）、`before_snapshot`（应用前整章原文快照，用于一键回滚）、`base_content_hash`（生成修订时的原文哈希）、`source_engine`（`dsh` / `fusion` / `manual`）。
2. **取消全书 20 条硬上限**：`list_revisions` 改为支持按 `chapterId`、`status` 筛选与游标分页（默认单页 30 条，不截断历史记录）。
3. **修复多段融合只查首段 Bug**：`workflow_service.py` 在多段落诊断（`len(diagnosis.paragraphs) > 1`）时，聚合全部诊断段落的 `problems`、`need_categories` 与 `material_query`（去重合并后检索并合并去重命中素材），不再硬编码只取 `diagnosis.paragraphs[0]`。
4. **前端红绿 Diff 审阅面板（编辑器内 + `RevisionsClient.tsx` 共用组件）**：
   - 当某章节存在 `pending` 候选修订稿（或用户点击任意历史修订「对比 Diff」）时，展开 **Diff 审阅面板**：
     - 将原文与修订稿按段落/句子级进行红（删除 `-`）绿（新增 `+`）高亮对比；**默认折叠连续未改动段落**（仅展示变更段前后各 1 段语境，点击「展开 N 段未改正文」可展开）；
     - 顶部工具条提供：**【全部采纳】/【全部保留】** 一键批选、**【上一处】/【下一处】** 变更块快速跳转（展示 `当前第 X / 共 Y 处改动`）；
     - 每个变更块（Hunk）提供独立【采纳此段】/【保留原文】切换开关；
     - **字数突降预警放行闭环**：若该候选稿由 `WORD_COUNT_DROP_GUARD` 触发（或所选结果较原文减少 >40%），面板顶部展示醒目琥珀警告条（明示原字数 vs 新字数差值）；作者核对后点击【应用所选改动到正文】即视为人工明确确认，前端调用 `POST /revisions/{rid}/apply` 时**透传 `force_overwrite=True` 放行写回**，避免死循环拦截；
     - 应用成功后自动留存 `before_snapshot`、写入正文、标记修订稿为 `applied`，并弹出带【撤销回滚】操作按钮的 Toast；
     - **回滚防覆盖人工新改**：点击【撤销回滚】前，服务端比对当前章节正文与该修订应用后的内容哈希；若应用后作者又手动编辑过正文，返回冲突提示并弹窗二次确认「应用该修订后你又手动修改过正文，回滚将覆盖这些新改动，确认回滚？【取消】（默认焦点）/【确认回滚】」，用户确认后方可带 `force=True` 还原 `before_snapshot` 并标记 `rolled_back`。
   - **独立「修订记录」页（`RevisionsClient.tsx`）升级**：顶部新增「按章节筛选」下拉与「按状态筛选」胶囊（全部 / 待确认 / 已应用 / 已拒绝 / 已回滚），每条记录展示改动摘要 + 红绿 Diff 预览，提供【查看完整 Diff】【恢复此版本】按钮（目标章 `locked` 时禁用并附提示）。

#### 主流程 C：编辑器 6 入口收口为清晰 2 层 + 前后文只读语境（B-04）
将 v1.1 编辑器中重复分散的 6 个入口（划词 4 按钮 + 抽屉 2 套流程）收口重构为作者一眼看懂的两层体系：
1. **第一层：0-Token 秒检（零成本、实时定位）**
   - 编辑器工具栏保留「**去 AI 味体检**」（原「诊断融合」更名收口）独立入口；
   - 点击 0-Token 扫描出的「第 N 段」热点卡片时，**编辑器自动平滑滚动至正文第 N 段并施加 2.5 秒暖琥珀脉冲高亮定位**（同时提供【精修此段】快捷按钮直接进入第二层）。
2. **第二层：定点精修（附前后只读语境 → 统一产出候选稿 → 红绿 Diff 确认写回）**
   - **前后文只读语境约束（防改完上下脱节）**：无论是点击 0-Token 热点「精修此段」还是划词点击【AI 搭档精修】/【素材融合去 AI 味】，发给 AI 的请求必须自动附带目标段前后的**只读语境（第 `N-1` 段与第 `N+1` 段，最多前后各 1~2 段）**，并在指令中硬性约束「仅重写目标段，上下文仅供衔接人称、语气与场景，严禁改动上下文任何一字」；
   - **划词浮条精简为 2 个主动作**：
     - 【AI 搭档精修】（发送给左侧 DSH 搭档，要求调用 `patch_chapter_segment(..., apply_mode="candidate")` 产出候选修订稿，自动唤醒右侧 Diff 审阅面板）；
     - 【素材融合去 AI 味】（走一键诊断→全段素材检索→融合修订，同样直接产出 `pending` 候选修订稿并打开 Diff 审阅面板，告别抽屉纯文本 `<pre>` 只看不改）。
   - 抽屉内移除与划词重复的纯文本 `<pre>` 预览区，整章或选区执行「素材融合」后直接无缝切换至红绿 Diff 审阅面板。

#### 异常分支（M2-2）
- **`locked` 定稿章触发 Diff 应用或历史恢复**：前端按钮禁用 + Tooltip 提示，后端返回 `HTTP 409 CHAPTER_LOCKED`，严禁破坏 v1.1 定稿锁。
- **候选修订稿基于旧正文生成，应用前作者又手改了正文**：应用前比对 `base_content_hash`（或 `sourceText` 仍是否存在于正文）；若正文已被大幅改动导致局部段无法自动匹配，弹出温和冲突提示「原文在生成修订稿后已发生改动，无法自动精准替换」，提供【查看对比手动复制】与【整章替换确认（危险）】选项，绝不静默错位覆盖。
- **回滚后再修改**：点击【撤销回滚】后若章节在此期间被锁定，同样返回 `409 CHAPTER_LOCKED` 阻断。

---

### 3.3 M2-3：卷章联动与只读死胡同变真编辑器

#### 主流程 A：卷章归属与四级大纲联动
1. **章节分卷归属 CRUD**：
   - 后端 `ChapterCreateRequest` 与 `ChapterUpdateRequest` 支持可选 `volumeId: str | None`（允许传入明确 `null` 移回“未分卷”）；校验目标 `volumeId` 必须属于当前 `project_id`，跨项目或不存在返回 `404 RESOURCE_NOT_FOUND`。
   - **锁章兼容规则**：`locked` 章节**允许**调整 `volumeId` 归卷与 `chapterOrder` 排序（属于书稿目录编排，不改文字），但**严禁**修改 `content` 与 `title`（继续返回 `409 CHAPTER_LOCKED`）。
   - 前端「新章」操作：若当前激活章节属于某卷，新建章节默认归入同一卷；章节目录树（`ChapterTreeByVolume`）支持拖拽章节跨卷调整归属，且每章操作菜单提供「移至分卷…」快捷选项。
2. **写作页「卷纲」Tab 直达（消灭跨页迷宫）**：
   - 在「写作 → 卷纲」Tab：
     - 若当前已打开章节且该章节已归属某卷，**自动选中并展示该卷卷纲**；
     - 顶部始终提供**分卷切换下拉框**（可一键切换全书任意分卷编辑卷纲，并附【+ 新建分卷】按钮）；
     - 若全书尚无分卷（0 卷空态），展示清晰引导与【新建第一卷】按钮，**彻底删除旧版“请去设定中点击某一卷”的跨页死胡同提示**。

#### 主流程 B：伏笔看板（`ForeshadowBoard.tsx`）变真编辑器
1. **全量可编辑详情抽屉**：点击看板任意伏笔卡片（或左侧设定树点击伏笔）打开右侧编辑抽屉（或分栏编辑面板），支持完整编辑：
   - 标题（必填，1~120 字）、编号（如 `F001`）、层级（`short` 短线 / `mid` 中线 / `long` 长线）、状态（6 态下拉快速流转：`untriggered` / `planted` / `advancing` / `resolved` / `deferred` / `abandoned`）；
   - 表层线索（`surfaceTrace`）、真实指向（`truePointer`）、计划埋设章（章节下拉选择）、预期回收章（章节下拉选择）、实际回收章；
   - 底部展示**关联的正文提取伏笔事件轨迹**（来自 `foreshadowing_events`），若有 `pending` 同步建议，提供一键【采纳同步状态】按钮。
2. **新建、删除与实时同步**：看板顶栏提供【+ 新建伏笔】按钮；详情抽屉提供【删除伏笔】（走 `useConfirmDanger` 默认聚焦取消）；`ForeshadowBoard` 订阅 `assetVersion`，AI 通过 MCP 写入/更新伏笔后看板立即刷新无需手动刷新页面。

#### 主流程 C：关系图谱（`RelationsGraphPanel.tsx`）变真交互面板
1. **画布交互增强**：
   - 支持鼠标滚轮缩放（范围 `0.4x ~ 2.2x`）与空白区域拖拽平移，顶栏提供【放大】【缩小】【重置视图】按钮；保留 v1.1 的 rAF 静止休眠节能特性（缩放/平移/拖拽瞬间唤醒，静止后休眠）。
2. **节点与连线真交互**：
   - **单击角色节点**：高亮该角色及其一跳关联边，浮现轻量角色速览卡（姓名/角色定位/当前状态摘要），附【编辑角色卡】按钮直达 `CharacterEditDrawer` 及【以此角色新增关系】快捷入口；
   - **手动新增关系**：顶栏提供【+ 新增关系】弹窗，选择「源角色」「目标角色」（禁止自连，校验重复边）、关系类型（如宿敌/师徒/盟友/血亲/暗恋/上下级，支持预设+自定义）、关系描述、张力强度（1~5）、双向/单向；
   - **点击连线（或关系列表项）**：展开关系编辑浮层，支持修改关系类型/描述/张力或删除关系（走 `useConfirmDanger` 默认聚焦取消）。
   - 同时在图谱侧边/底部提供可折叠的「关系列表」视图，避免连线密集时在 Canvas 上难以精准点击细线。

#### 主流程 D：大纲与角色表单体验修复
1. **`BookOutlineEditor.tsx` 完善**：
   - 补齐 `isDirty` 脏状态追踪与切条目/离开未保存确认拦截（复用 OPS `C-11` 口径）；
   - 点击删除某条大纲项前弹出 `useConfirmDanger`（默认聚焦取消），不再一点即删；
   - 监听 `workspace.storyAssets` / `assetVersion` 变更：当 `isDirty === false` 时自动同步 AI 新写入的大纲内容；当 `isDirty === true` 且远端版本更新时顶部弹出温和提示条「AI 已更新此设定，是否加载最新版本？【保留我的编辑】【加载最新】」，绝不无声覆盖用户正在输入的内容。
2. **`CharacterEditDrawer.tsx` 逗号输入修复（QA P1-7 剩余项）**：
   - 修复「别名（逗号分隔）」及同类数组输入字段因 `onChange` 实时 `.split(/[,，]/).filter(Boolean)` 导致无法输入中文/英文逗号的缺陷：改为独立维护受控字符串草稿 `aliasesText`，允许自由键入任意逗号与空格，仅在失焦或点击保存时规范化拆分为字符串数组并写库。

---

### 3.4 M2-4：进出自由、多会话管理与长篇性能优化

#### 主流程 A：DOCX 导出、设定集导出、未分卷序章排序修正与 MCP `export_project`（B-05）
1. **整书与单章 `.docx` 导出（含原生缩进与零泄密护栏）**：
   - 扩展 `GET /api/projects/{project_id}/export?format=txt|md|docx` 与 `GET /api/projects/{project_id}/chapters/{chapter_id}/export?format=txt|md|docx`；
   - 使用标准库（`python-docx`）生成规范 Word 文档（`.docx`，MIME：`application/vnd.openxmlformats-officedocument.wordprocessingml.document`）：书名 Heading 1、卷名 Heading 2、章名 Heading 3；
   - **原生首行缩进硬约束**：正文段落必须使用 Word 原生段落格式 **`paragraph_format.first_line_indent`**（等效 2 字符中文首行缩进，如 `Pt(24)`），**严禁往正文文本里硬塞全角空格 `\u3000\u3000`**（避免作者复制到起点/番茄后台排版错乱）；
   - **纯正文零泄密硬约束**：正文整书与单章导出（`.txt`/`.md`/`.docx`）仅输出正式章节标题与 `chapters.content`，**严禁混入章纲、创作便签（`note`）、未应用的 `pending` 候选修订稿或内部字段**；
   - **修正未分卷序章/楔子排序（全格式生效）**：整书导出时，若存在未分卷章节，按其 `chapter_order` 分区摆放——**`chapter_order` 小于第一卷首章 `chapter_order` 的未分卷章节（如序章/楔子/引子）必须排在第一卷之前**；其余未分卷章节（如后记/未归卷尾章）排在末卷之后，彻底杜绝楔子掉到大结局后面的网文致命错序；
   - 同样遵守空书 `400 EXPORT_EMPTY_BOOK` 与文件名清洗规则。
2. **设定集导出（Story Bible Export）**：
   - 新增端点 `GET /api/projects/{project_id}/export-bible?format=md|json`：
     - `format=md`：按清晰目录结构导出人类可读的《书名-设定集.md》（涵盖：作品信息与故事核、世界观铁律与词条百科、角色档案与最新状态、人物关系表、卷纲与章纲、伏笔台账、时间线事件、创作便签）；
     - `format=json`：导出完整结构化 JSON 快照（含 `schemaVersion: "1.2"` 与导出时间戳），方便作者本地备份与二次处理。
   - 前端 `ExportModal.tsx` 升级：提供「导出范围」切换（`正文整书` / `设定集备份`）；导出正文时格式选项为 `.txt` / `.md` / `.docx`；导出设定集时格式选项为 `.md` / `.json`。编辑器单章导出下拉同步新增「导出为 Word (.docx)」。书架底部隐私与导出声明同步升级为 OPS `C-51`（「数据保存在本机，支持随时导出 TXT / Markdown / Word 及设定集备份，或接入外部 MCP 客户端」）。
3. **MCP 工具同步暴露 `export_project`**：
   - 新增 MCP 工具 `export_project(project_id, scope="book"|"bible", format="txt"|"md"|"docx"|"json", output_filename="")`：
     - 纯文本格式（`txt`/`md`/`json`）支持直接落盘至受控目录 `<runtime_root>/exports/<safe_project_id>/` 并返回文件元信息（及可选预览片段）；`.docx` 落盘至同受控导出目录并返回绝对路径与字数统计；
     - **安全红线**：严禁接受外部任意绝对路径或 `..` 路径穿越（返回 `EXPORT_PATH_FORBIDDEN`），`output_filename` 强制执行 basename 清洗，确保所有导出文件严格位于受控导出目录内部。

#### 主流程 B：老书 `.txt` 存稿自动分章导入续写（B-05 强化编码、变体、对话防误切与 P0 合并）
1. **入口与上传校验**：
   - 书架页（`BookshelfHome.tsx`）在「开一本新书」旁新增次级按钮【导入旧稿开书】；
   - 支持上传 `.txt` 文件（沿用 v1.1 安全基线：流式限额 **≤ 10 MB**、仅 `.txt` 扩展名、UUID 临时文件、前端零请求预检）；
   - **编码探测链（兼容全部中文老存稿）**：按 **`UTF-16 BOM（utf-16-le / utf-16-be）→ UTF-8-SIG / UTF-8 → GB18030`** 顺序自动探测解码，全部失败返回明确 `400 IMPORT_ENCODING_UNSUPPORTED`。
2. **中文网文分卷分章解析 + 正文对话防误切硬护栏（两步提交）**：
   - **Step 1 预览解析（`POST /api/projects/import-txt/preview`）**：不立即写库，识别：
     - **高频卷/章标题变体**：
       - 卷：`第[零一二三四五六七八九十百千0-9０-９]+卷...`、`卷[一二三四五六七八九十0-9０-９]+...`；
       - 章：`(?:正文\s+)?第[零一二三四五六七八九十百千0-9０-９]+[章回节话]...`、`[0-9]{1,4}[\s、\.．\-\:：]+[^\s].*`（如 `001 雾港来信`、`123、夜袭`）、`Chapter\s+\d+...`、以及独立特例章名 `序章`/`楔子`/`引子`/`终章`/`尾声`/`后记`/`番外...`/`上架感言`/`完本感言`/`请假条`；
     - **正文对话防误切硬护栏（必须全部满足方可判为章标题）**：
       1. 必须**独占一整行**；
       2. 去除行首空白后**严禁以中文/英文引号开头**（`“`、`「`、`『`、`"`、`‘`）；
       3. `trim()` 后总长度 **≤ 45 字符**；
       4. 去除行尾空白后**严禁以句号 `。` 或逗号 `，` 结尾**（防止对话台词“第一章的计划失败了。”被误切成新章）；
     - 返回推断书名、编码、总字数、卷章列表（含 `tempId`、`volumeTitle`、`title`、`charCount`、`previewSnippet` 及短章 `< 50 字`/感言疑似标记与超长章 `> 20,000 字` 预警）；若整本未命中任何章标题则提供「单章导入」或「按约 3000 字按段落自动切章」兜底。
   - **Step 2 预览微调（含 P0 合并与一键剔除）与确认入库（`POST /api/projects/import-txt/commit`）**：
     - 预览弹窗（**P0 必做**）：支持修改书名/题材、修改卷/章标题、勾选剔除单章、**一键【取消勾选疑似目录/感言短章】**（自动取消所有标记为 `< 50 字` 或 `上架感言/完本感言/请假条` 的条目），以及**单章【向上合并至上一章】**（把误拆的碎片章节正文直接拼接回上一章末尾，实时刷新章节数与字数）；
     - 预览弹窗底部明确展示安抚文案（OPS `C-47`）：**「导入后默认以草稿入库，不会一次性消耗 AI 额度生成全书摘要。」**；
     - 点击【确认导入并开书】后后端在单事务（`atomic_write`）内一次性建书、建卷、建章，成功后直达工作台。

#### 主流程 C：完整「新对话」与多会话管理
1. **后端多会话 REST 契约**：
   - `GET /api/projects/{project_id}/conversations`：按 `updated_at DESC` 返回该项目全部会话列表（`id`、`title`、`messageCount`、`updatedAt`、`createdAt`）。
   - `POST /api/projects/{project_id}/conversations`：新建独立 `conversation_id`（可传可选 `title`，默认 `新对话`），并切换项目 `context.conversationId` 为新会话。
   - `PATCH /api/projects/{project_id}/conversations/{conversation_id}`：重命名会话标题（1~60 字，校验跨项目归属）。
   - `DELETE /api/projects/{project_id}/conversations/{conversation_id}`：删除指定会话及其消息与关联 DSH session（若当前正在流式生成中则拒绝返回 `409 CHAT_TURN_IN_PROGRESS`；删除当前激活会话后自动回退至最近会话，若已无会话则自动新建一个空会话）。
2. **前端多会话体验（`ContextChatPanel.tsx`）**：
   - 点击顶栏【新对话】：若当前会话无任何消息则轻提示「当前已是空白新对话」不制造空壳会话；若已有消息则真实调用创建新会话 API，立即清空消息流、展示 4 张启动引导卡，并保持旧会话完整留在历史列表中随时回看；
   - 对话顶栏新增「历史会话」下拉选择器（展示会话标题、消息条数、相对时间），支持一键切换会话（切换前若正在流式输出则先 abort SSE）、内联重命名、删除会话（走 `useConfirmDanger` 默认聚焦取消）；
   - 首轮用户消息发出后，若会话标题仍为默认 `新对话`，后端自动取首条用户消息前 20 字（去换行）作为会话标题。

#### 主流程 D：百章级性能优化与状态一致性修复
1. **章节列表与正文分离（按章懒加载）**：
   - `GET /api/workspace?project_id=...` 返回的 `chapters` 数组仅包含轻量元数据（`id`、`projectId`、`volumeId`、`title`、`chapterOrder`、`status`、`wordCount`、`createdAt`、`updatedAt`），**不再全量携带每章 `content` 正文**（向后兼容：仅 `activeChapter` 对象携带当前激活章的完整 `content`，或由前端按需请求 `GET /api/projects/{project_id}/chapters/{chapter_id}` 加载正文）；
   - 切换章节时若本地缓存未命中或版本更新，按需拉取单章正文并展示柔和加载骨架，避免切换闪烁；编辑保存后局部更新本地正文与元数据，不再重拉整本书大包。
2. **SSE `workspace_update` 改轻量变更域事件**：
   - `dsh_runner.py` 与 `routers/chat.py` 推送 `workspace_update` 时，不再每次工具调用都序列化完整 `WorkspaceSnapshot` 整书 JSON，改为发送轻量事件：`{"type": "workspace_update", "domains": ["chapters" | "characters" | "relationships" | "volumes" | "foreshadows" | "timeline" | "lore" | "story_assets" | "project"], "targetId": "..."}`；
   - 前端按 `domains` 精确递增对应域版本号或触发局部拉取（仅在 `done` 时同步核心轻量状态），彻底消除百章长篇一次对话连调 5 个 MCP 工具引发 5 次 MB 级全量传输与卡顿。
3. **前端状态一致性 2 项根治**：
   - 修复 `workspace-store.ts` 的 `navigateCanvas`：先调用 `persistContext` 对比旧 `context`（或让 `persistContext` 接受 `force` 标识），再同步更新 `studioLayout` 与 `canvasFocus`，彻底修复先改本地 `context` 导致 `isSameContextPatch` 误判跳过服务端持久化的问题；
   - 统一 `SettingsClient.tsx` 与总览页/语料库页素材库状态：在项目设置页勾选启用某个未关联的语料库时，自动同步调用 `toggleLibraryAssociation(projectId, libId, true)` 落库关联，确保三个页面状态 100% 一致。

---

### 3.5 M2-5：v1.1 非阻塞留档尾项顺手清零

| 尾项编号 | 来源 | 明确规格与验收行为 |
| :---: | --- | --- |
| **T-01** | v1.1 REV/UI | `ConfirmDialog` 的 `Esc` 键盘监听迁至 `capture`（捕获阶段）并调用 `event.stopPropagation()`，确保在「抽屉 → 设置弹窗 → 危险确认弹窗」三层叠加按 `Esc` 时**仅关闭最顶层确认弹窗**，不穿透误关底层弹窗 |
| **T-02** | v1.1 UI | 全局所有弹窗/抽屉（模型配置、新建书、导出弹窗、关系新增弹窗、编辑器各抽屉）统一注册至栈式 `handleGlobalModalEscape` 管理器，按 `Esc` 严格遵循 LIFO（后开先关）单层关闭 |
| **T-03** | v1.1 REV | `writer-agent-api.ts` 中 `streamDshChat` 的 SSE 解析器同时兼容 `\r\n\r\n` 与 `\n\n` 帧分隔符，并在可读流结束（`done: true`）时 flush 解析缓冲区中残余未以空行结尾的最后一条 `data:` 帧，杜绝尾部 `done`/`error` 事件静默丢失 |
| **T-04** | v1.1 UI | `ChapterOutlineEditor.tsx` 切换 `chapterId` 时立即执行 `setOutline(null)` 并显示加载态，彻底消除切章瞬间短暂闪烁上一章章纲内容的现象 |
| **T-05** | v1.1 REV | `routers/materials.py` 与 `styles.py` 上传接口使用 UUID 临时文件防并发覆写的同时，将**清洗后的原始上传文件名**传给入库元数据（作为默认库名/来源文件名），不再把随机 UUID 暴露给用户看到 |
| **T-06** | v1.1 UI | `shouldOfferDraftRecovery` 检测本地草稿时，若草稿时间早于/等于服务端 `updatedAt` 且非保存失败态（已过期草稿），**自动调用 `removeLocalDraft` 静默清理 `localStorage`**，防止长期累积陈旧脏键 |
| **T-07** | v1.1 UI | `ToastProvider` 支持同时展示最多 3 条 Toast 垂直有序堆叠（间距 `8px`，新消息在下方或顶部平滑入场，超 3 条挤出最早一条），杜绝连续触发双 Toast 时后一条重叠遮挡或瞬间冲掉前一条 |

---

## 四、交互细节、状态流转与字段规则

### 4.1 关键状态流转规则

#### 1. 候选修订稿（`RevisionRecord.status`）状态机
- `pending`（待审阅）→ 用户点击【应用所选改动】→ `applied`（已应用，写入 `before_snapshot`，弹出带【撤销回滚】Toast）；
- `pending`（待审阅）→ 用户点击【全部拒绝】→ `rejected`（已拒绝，正文不变）；
- `applied`（已应用）→ 用户点击【撤销回滚】→ `rolled_back`（已回滚，正文还原为 `before_snapshot`；若当前章已被 `locked` 则拒绝返回 `409 CHAPTER_LOCKED`）。

#### 2. 伏笔双表同步状态流转（B-03 防误关）
- 正文提取到伏笔事件 → 写入 `foreshadowing_events(sync_status)`：
  - 精确命中台账且为 `planted` / `advancing` → 台账按 `untriggered → planted → advancing` 单向推进（追加推进轨迹不覆盖旧记录），`sync_status = 'synced'`；
  - 任何 `resolved` 疑似回收事件（至少全部 `mid`/`long` 伏笔）→ **禁止自动静默关单**，一律置 `sync_status = 'pending'`，前端提供【确认回收】【仅记为阶段推进】【忽略】；
  - 模糊/未匹配新线索 → `sync_status = 'pending'`，展示在看板待确认条 → 作者点击【关联已有伏笔】或【转为新伏笔台账】变为 `synced`，或点击【忽略】变为 `ignored`。

### 4.2 新增关键字段校验规则、枚举白名单与锁定错误码（对齐 ARCH RFC §3.1）

> **全站错误码唯一真相源**：沿用 v1.1 13 项错误码，v1.2 新增锁定 **14 项错误码**（严禁跨文档自造别名）：
> `SEGMENT_NOT_FOUND (404)`、`SEGMENT_AMBIGUOUS (409)`、`WORD_COUNT_DROP_GUARD (409/MCP)`、`REVISION_CONFLICT (409)`、`REVISION_INVALID_STATE (409)`、`REVISION_ROLLBACK_UNAVAILABLE (400)`、`RELATIONSHIP_SELF_LOOP (400)`、`RELATIONSHIP_DUPLICATE (409)`、`LORE_INVALID_CATEGORY (400)`、`EXPORT_PATH_FORBIDDEN (400/MCP)`、`IMPORT_ENCODING_UNSUPPORTED (400)`、`IMPORT_EMPTY_FILE (400)`、`IMPORT_CHAPTER_LIMIT_EXCEEDED (400)`、`IMPORT_PREVIEW_EXPIRED (404)`。

| 字段 / 参数 | 校验规则 | 超限 / 非法处理 |
| --- | --- | --- |
| **词条分类（`lore_entries.category`）** | 白名单：`power_system`、`item`、`faction`、`location`、`rule`、`other`（支持中文同义词归一化：战力/境界→`power_system`、道具/宝物→`item`、势力/宗门→`faction`、地理/场景→`location`、铁律/规则→`rule`） | 返回 `400 LORE_INVALID_CATEGORY` / MCP `{ok: false}` |
| **词条名称（`lore_entries.name`）** | 非空，trim 后 `1 ~ 80` 字符 | 返回 `422 VALIDATION_ERROR` / 前端禁用保存 |
| **时间线标题（`timeline_events.title`）** | 非空，trim 后 `1 ~ 120` 字符；`storyTime` 最长 `60` 字符 | 返回 `422 VALIDATION_ERROR` / 前端提示 |
| **段落修改定位（`patch_chapter_segment`）** | 统一非空自然段 1-based 切分；`paragraph_index >= 1` 且不越界；或 `anchor_text` 非空（≥ 4 字符，短对话支持联合 `paragraph_index` + `context_before`/`context_after` 唯一命中） | 未命中返 `404 SEGMENT_NOT_FOUND`；多命中返 `409 SEGMENT_AMBIGUOUS` |
| **字数突降护栏阈值** | 原文 `>= 500` 字且新正文 `< 原文长度 * 0.6` 且 `force_overwrite != True` | 拦截覆写，自动转 `pending` 候选稿并返 `409 WORD_COUNT_DROP_GUARD`；Diff 面板人工点击应用时透传 `force_overwrite=True` 放行 |
| **老书 `.txt` 导入文件** | 仅 `.txt`，流式大小 `<= 10 MB`，编码 `UTF-16 BOM → UTF-8-SIG/UTF-8 → GB18030`，最大章节数 `<= 2000` 章 | 超 10MB 返 `413 UPLOAD_TOO_LARGE`；非法后缀 `400 UPLOAD_INVALID_TYPE`；编码失败 `400 IMPORT_ENCODING_UNSUPPORTED`；超 2000 章 `400 IMPORT_CHAPTER_LIMIT_EXCEEDED` |
| **导出范围与格式** | 正文导出：`txt` / `md` / `docx`；设定集导出：`md` / `json` | 非法格式返 `400 EXPORT_INVALID_FORMAT`；非法 MCP 文件名返 `400 EXPORT_PATH_FORBIDDEN` |
| **会话标题（`conversations.title`）** | 非空，trim 后 `1 ~ 60` 字符 | 为空恢复原标题并弹 Warning Toast |
| **关系张力强度（`tension`）** | 整数 `1 ~ 5`（默认 `3`）；源角色 `!==` 目标角色 | 自连返 `400 RELATIONSHIP_SELF_LOOP`；重复活跃同类型返 `409 RELATIONSHIP_DUPLICATE` |

### 4.3 前端文案唯一真相源校准（对齐 OPS `C-01 ~ C-55`）

> **唯一文案真相源**：v1.2 全站前端提示文案统一以 `docs/ops/writer-agent-v1.2-ops.md`（`C-01 ~ C-55`）为唯一验收基准，彻底去除硬编码方位词与技术黑话。核心代表文案如下：

- **字数突降保护提示**：`「新稿字数比原文少了超过 40%，为防误覆已转为待审修订稿，请在对比面板确认后应用。」`
- **Diff 应用成功 Toast（带撤销）**：`「已将所选修订写入正文」` + 按钮 `【撤销回滚】`
- **Diff 冲突 / 回滚冲突提示**：应用冲突 `「正文在生成修订稿后已被修改，无法自动精准替换，请查看对比后手动处理。」`；回滚冲突 `「应用该修订后你又手动修改过正文，回滚将覆盖这些新改动，确认回滚？」` + `【取消】`（默认焦点）/ `【确认回滚】`
- **锁章禁止 Diff 写回**：`「本章已定稿锁定，请先解锁后再应用修订。」`
- **空白新对话防重复创建**：`「当前已是空白新对话，直接开始聊即可。」`
- **删除会话危险确认（OPS `C-53`，去方位词）**：标题 `「删除对话“{标题}”？」`，正文 `「删除后该对话的聊天记录无法恢复，已保存的小说设定与正文不受影响。」`，按钮 `【取消】`（默认焦点）/ `【确认删除】`
- **老书导入防烧 Token 安抚提示（OPS `C-47`）**：`「导入后默认以草稿入库，不会一次性消耗 AI 额度生成全书摘要。」`
- **首页底部导出声明升级（OPS `C-51`）**：`「数据保存在本机，支持随时导出 TXT / Markdown / Word 及设定集备份，或接入外部 MCP 客户端」`
- **大纲外部 AI 更新冲突条**：`「AI 搭档已更新此大纲，是否加载最新版本？」` + 按钮 `【保留我的编辑】` / `【加载最新】`

---

## 五、验收标准（Acceptance Criteria：`AC-01` ~ `AC-32`）

> 所有 AC 严格遵循 `Given - When - Then` 格式，可直接转为后端 `pytest`、前端单测与 Orca 内置浏览器 E2E 验收用例。

### 模块一：百章级动态记忆引擎（M2-1）

- **AC-01（`DEF-03` 根治、跨章前 `N-1` 实时回溯与闪回/死亡隔离）**：Given 角色「林栖」在第 1 章记录 `currentIdentity="夜班报务员"`、`currentGoal="寻找姐姐"`、`currentSecret="左眼可见电波"`，第 2 章（标记 `isFlashback=true` 回忆十年前童年）记录 `currentLocation="老家村口"`，第 3 章仅局部更新 `currentResources="旧电台密钥"`，另配角「老赵」在第 4 章记录 `currentStatus="阵亡（已死亡）"`；中途在第 1~2 章之间插入新章并重排章序；When 写第 6 章调用 `build_context_blocks` / `get_writing_brief`；Then `get_effective_character_states_before` 实时按最新 `chapter_order` 回溯，完整保留「林栖」的 `currentIdentity`/`currentGoal`/`currentSecret`/`currentResources`（不被第 2 章闪回污染，且正确读取 `currentRelationshipChange`/`currentSecret`），并对「老赵」显式高亮标注死亡/退场禁止复活串场提示。
- **AC-02（`upsert_character_state` 字段级增量合并与 `camelCase` + 旧别名兼容）**：Given 已有 `(projectA, char1, ch1)` 状态记录含 `currentIdentity="报务员"`、`currentGoal="A"`、`currentSecret="B"`；When 调用 `upsert_character_state` 仅传 `{"currentLocation": "灯塔", "relationshipChange": "与沈砚结盟"}`；Then 返回体字段全为标准 `camelCase`（含 `currentIdentity`/`currentLocation`/`currentStatus`/`currentRelationshipChange`/`currentSecret`/`isFlashback`），数据库保留原有字段未抹空并新增位置与关系变化。
- **AC-03（禁忌便签必保永不裁剪）**：Given 项目含 8000 字长世界观、20 名角色与 1 条 `note` 禁忌便签（内容含「严禁给主角加系统外挂」）；When 在默认 6000 Token（及压缩 4000 Token）预算下装配写前上下文；Then `author_notes` 块 100% 保留在最终装配文本中，不出现在 `dropped` 列表中。
- **AC-04（优先级防倒挂 + 2 字短词/别名双路词条召回）**：Given 项目有 8000 字长世界观与 15 条 `lore_entries`（含 2 字词条「金丹」（别名 `内丹`）、「灵石」与 4 字词条「雾境三阶」），当前章纲场景提及「耗尽灵石冲击内丹」；When 在 6000 Token 预算下装配写前上下文；Then `world_iron_rules` 不超过 800 tokens 硬帽，`previous_tail`（P2）与 `recent_summaries`（P3）及角色状态（P3）均稳居高优先级不被挤丢；`lore_recall` 通过双路召回精确命中 2 字词条「灵石」与通过别名命中的「金丹」（克服 FTS5 `trigram` 2 字盲区）。
- **AC-05（打破 `chars[:8]` 动态角色召回）**：Given 项目共有 18 名角色，第 15 位创建的配角「老周」出现在第 20 章章纲的 `participants` 中；When 装配第 20 章写前上下文；Then「老周」的角色档案与最新动态状态成功进入 `characters` / `character_states` 块（不被前 8 人截断丢弃）。
- **AC-06（防未来剧透隔离 + 600–800 字尾段衔接 + 跨卷首章转场）**：Given 书稿共 2 卷 10 章（第 1~5 章属第一卷，第 6~10 章属第二卷，每章 2500 字且均有摘要）；When（1）回头打开第 5 章装配写前上下文；（2）打开第二卷首章第 6 章装配写前上下文；Then（1）`recent_summaries` 仅包含第 1~4 章摘要（绝不含第 5~10 章），`previous_tail` 取自第 4 章结尾 600~800 字且按句界/段界切分不断半句；（2）第 6 章跨卷首章自动将 `previous_tail` 缩至 ~300 字并附 `[上卷尾声，注意卷间转场或时间跳跃]` 提示。
- **AC-07（伏笔双表联动、防误关 `resolved` 审批与逾期置顶）**：Given 规划台账 `foreshadows` 存在长线伏笔「F001 消失的灯塔守卫」（`layer="long"`、`status="planted"`、计划第 6 章回收）与「F002 暗码纸条」（计划第 15 章回收）；When（1）第 7 章写后记忆提取产出「F001」的 `advancing` 事件与随后第 8 章的疑似 `resolved` 事件；（2）在写第 8 章前装配上下文；Then（1）`advancing` 自动推进台账并追加推进轨迹不覆盖旧记录，但 `resolved` 事件**不会自动关闭 F001**，而是挂为 `sync_status='pending'`，前端展示【确认回收】【仅记为阶段推进】【忽略】，仅在作者点【确认回收】后 F001 才变为 `resolved` 并在后续章节退出催收；（2）未确认前写第 8 章装配上下文时，已逾期的 F001 显式标 `[已逾期]` 并置顶排在 F002 之前。
- **AC-08（`verify_service` 与 `creation_service` 读新表 + 旧库平滑兼容）**：Given 项目仅在 `characters`/`foreshadows`/`lore_entries`/`timeline_events` 新表建有设定（`story_assets` 中无 `character` 类型）；When 分别执行章节一致性检查与生成大纲；Then 均正确注入新表结构化设定而非空值；对仅有旧 `story_assets` 数据的遗留项目亦无缝兼容无 500 报错。
- **AC-09（时间线与战力/道具/势力词条全栈闭环）**：Given 用户或 AI（经 MCP `upsert_timeline_event` / `upsert_lore_entry`）新建 1 条时间线事件与 1 条 `power_system` 词条；When 在前端「设定目录」查看、编辑、搜索并删除；Then REST/MCP 枚举校验生效（非法分类返 `400 LORE_INVALID_CATEGORY`），前端列表实时同步（响应 `assetVersion`），跨项目访问返回 `404`。

### 模块二：人机共创 Diff 闭环与润色入口收口（M2-2）

- **AC-10（统一段落切分、`patch_chapter_segment` 精准修改与多段单快照合并）**：Given 第 1 章含 6 个非空自然段（含 2 处重复短对话「嗯。」）；When（1）调用 `patch_chapter_segment` 按第 3 段索引或联合 `paragraph_index` + 相邻锚点替换其中一个「嗯。」；（2）一次批处理修改第 2 段与第 5 段生成候选稿；Then（1）0-Token 扫描与补丁接口 1-based 段落号严格一致，其余段落一字不差；未命中返 `404 SEGMENT_NOT_FOUND`，多命中无消歧返 `409 SEGMENT_AMBIGUOUS`；（2）多段修改基于同一原稿快照合并产出单份 `pending` 候选稿，无索引偏移错位。
- **AC-11（整章覆写字数突降 >40% 保护与 Diff 面板确认放行）**：Given 第 1 章原有正文 2000 字；When（1）MCP `save_chapter_draft` 未传 `force_overwrite=True` 且试图以 600 字覆写该章；（2）随后作者在 Diff 面板核对字数骤降预警后点击【应用所选改动到正文】；Then（1）后端拦截覆写，自动生成 `status="pending"` 候选修订稿并返回 `WORD_COUNT_DROP_GUARD`，原 2000 字正文完好；（2）作者在 Diff 面板点击应用时前端透传 `force_overwrite=True` 成功写回正文，不出现死循环拦截。
- **AC-12（可视化红绿 Diff 折叠/批选/跳转/采纳与回滚冲突保护）**：Given 某章有 1 份修改了 2 个段落且保留 8 个未改段的 `pending` 候选修订稿；When 作者在 Diff 面板确认默认折叠未改段、使用【上一处/下一处】定位、仅采纳第 1 处拒绝第 2 处并点击【应用所选改动到正文】；随后（a）直接点 Toast【撤销回滚】；（b）另一场景下应用后又手动修改正文再点回滚；Then 应用成功写回第 1 处改动并留存 `before_snapshot`；（a）直接回滚无损还原原文并置 `rolled_back`；（b）检测到应用后有人工新改时弹出二次确认（默认聚焦【取消】），确认后方才覆盖回滚。
- **AC-13（`locked` 章节全面阻断 Diff 写回与局部覆盖）**：Given 某章节状态为 `locked`；When 尝试对其执行 `patch_chapter_segment(apply_mode="direct")`、在 Diff 面板应用候选稿或点击修订历史恢复/回滚；Then 前端操作按钮禁用提示需先解锁，后端全部返回 `HTTP 409 CHAPTER_LOCKED`，正文一字未改；`apply_mode="candidate"` 允许仅留存审阅建议。
- **AC-14（修订历史去 20 条硬上限 + 多段融合全段检索 + 修订页升级）**：Given 项目累积 35 条跨章修订记录，且对包含 3 个不同问题段落的选区执行素材融合；Then 修订页按章节与状态筛选可完整分页查看全部 35 条记录（不再截断于 20 条）并展示红绿 Diff 与直接恢复入口；多段融合合并检索全部 3 段的关键词与需求类别（非仅首段）。
- **AC-15（编辑器 6 入口收口 2 层 + 热点定位高亮 + 前后只读语境）**：Given 打开包含 AI 味套话的第 1 章执行 0-Token 体检；When 点击体检结果中的「第 4 段」热点卡片并触发【精修此段】或划词触发【AI 搭档精修】/【素材融合去 AI 味】；Then 点击热点后正文平滑滚动至第 4 段并呈现 2.5s 暖琥珀脉冲高亮；划词浮条精简为 2 个主动作；发给 AI 的精修请求自动附带第 3 段与第 5 段（前后 1~2 段）作为只读语境且不改动上下文，结果统一产出候选稿进入 Diff 面板。

### 模块三：卷章联动与只读死胡同变真编辑器（M2-3）

- **AC-16（章节新建选卷、跨卷移动与锁章兼容）**：Given 项目存在「第一卷」「第二卷」与 1 个 `locked` 章节；When 在「第一卷」内新建章节、将普通章拖拽移至「第二卷」、将 `locked` 章调整归属至「第二卷」；Then 均持久化成功且刷新后目录树归属一致，且 `locked` 章的正文与标题仍受 409 保护不可改动；传入他项目 `volumeId` 返回 `404`。
- **AC-17（写作页「卷纲」Tab 直接选卷与四级联动）**：Given 打开归属于「第一卷」的第 2 章后点击「写作 → 卷纲」Tab；When 查看界面并切换至「第二卷」或对 0 卷空项目点击「卷纲」Tab；Then 有卷时自动加载当前章所属「第一卷」卷纲并可通过顶栏下拉自由切卷编辑；0 卷时直接提供【新建第一卷】按钮，不再出现“请去设定页点击某一卷”的跨页死胡同提示。
- **AC-18（伏笔看板真编辑器与实时响应 AI）**：Given 打开「设定 → 伏笔看板」；When 点击【+ 新建伏笔】、点击卡片打开详情抽屉修改标题/层级/表层线索/真实指向/预期回收章/状态并保存，或由 AI 经 MCP 新增伏笔；Then 所有修改持久化成功并在看板列间实时移动，AI 写入后无需刷新即刻呈现在看板中，删除操作走默认聚焦取消的危险确认弹窗。
- **AC-19（关系图谱真交互：缩放/平移/点节点跳编辑/手工关系 CRUD）**：Given 打开「设定 → 关系图谱」含 3 名角色；When（1）滚轮缩放与拖拽空白平移并点【重置视图】；（2）点击「林栖」节点并点【编辑角色卡】；（3）点击【+ 新增关系】创建「林栖 → 沈砚（搭档）」并随后点击连线编辑与删除；Then 缩放/平移顺滑且静止后 rAF 休眠；点节点可直达角色编辑；手动增删改关系持久化成功且画布实时更新；尝试自连被拦截提示。
- **AC-20（`BookOutlineEditor` 保护与 `CharacterEditDrawer` 逗号修复）**：Given 在 `BookOutlineEditor` 编辑大纲未保存、点击删除大纲条目或外部 AI 更新了该大纲；以及在 `CharacterEditDrawer`「别名」输入框输入 `林小栖，雾港幽灵, 07号`；Then `BookOutlineEditor` 具备脏态保护、删除二次确认（默认聚焦取消）与外部更新冲突提示不冲掉本地输入；角色卡「别名」可顺畅键入中英文逗号，保存刷新后完整保留 3 个别名。

### 模块四：进出自由、多会话管理与长篇性能优化（M2-4）

- **AC-21（整书/单章 DOCX 导出、原生缩进、序章排序与零泄密）**：Given 作品含未分卷「楔子」（`chapter_order=1`）、第一卷（2 章）、第二卷（1 章）、未分卷「后记」（`chapter_order=5`），且包含章纲、创作便签、`pending` 候选稿及 `<系统提示>` 尖括号；When 分别触发整书 `.docx`/`.txt`/`.md` 与单章 `.docx` 导出；Then「楔子」排在第一卷之前、「后记」排在第二卷之后；`.docx` 返回规范 Word MIME 头且正文段落使用 Word 原生 `first_line_indent`（绝无硬塞 `\u3000\u3000` 全角空格），完整保留 `<系统提示>` 且绝不泄露任何章纲、便签或未应用修订稿；空书返 `400 EXPORT_EMPTY_BOOK`。
- **AC-22（设定集 MD/JSON 导出与 MCP `export_project` 安全暴露）**：Given 作品含角色、关系、词条、时间线、伏笔与卷章纲；When 在前端导出设定集 `.md` 与 `.json`，并经 MCP 调用 `export_project`（含尝试传入 `../../evil.txt` 路径穿越）；Then `.md` 与 `.json`（含 `schemaVersion`）完整覆盖全量设定资产；MCP 正常导出落盘于受控导出目录内，路径穿越返 `EXPORT_PATH_FORBIDDEN` 绝不越界写盘。
- **AC-23（老书 `.txt` 存稿全编码/变体识别、防对话误切、P0 合并与一键剔除）**：Given 分别准备 UTF-16 BOM、UTF-8、GB18030 编码的中文网文 `.txt`（含「上架感言」短章、`001 标题`、`第１２章`、以及正文内以引号开头或句号结尾的对话行 `“第一章的计划失败了。”`）；When 在书架点击【导入旧稿开书】上传并预览、点击【取消勾选疑似目录/感言短章】、对误拆短段执行【向上合并至上一章】并点击【确认导入并开书】；Then 3 种编码均零乱码解析，对话行不被误切为新章，预览底栏展示 OPS `C-47` 不烧 Token 说明，合并与一键取消勾选实时生效，确认后单事务建书进入工作台且不触发批量 LLM 摘要风暴；超 10MB 返 `413 UPLOAD_TOO_LARGE`。
- **AC-24（完整「新对话」与多会话切换/重命名/删除）**：Given 项目当前会话已有 4 条对话消息；When 点击【新对话】、发送新消息、在会话下拉菜单重命名、切回旧会话并删除废弃会话；Then 点【新对话】真建新 `conversationId` 并清空当前对话视图，首条消息自动生成默认标题，历史会话完整保留可自由切换且切换前 abort 进行中的 SSE，空白新对话重复点不产生空壳，删除走危险确认默认聚焦取消。
- **AC-25（百章正文懒加载与 SSE 轻量变更域增量刷新）**：Given 数据库构造 100 章 × 3000 字（约 30 万字）长篇项目；When 调用 `GET /api/workspace` 与执行一轮调用 3 个 MCP 工具的对话；Then `GET /api/workspace` 的 `chapters` 列表不携带每章 `content`（响应体 `< 120 KB`），仅 `activeChapter` 或单章接口按需加载正文；SSE `workspace_update` 仅推送轻量 `domains` 变更事件（单帧 `< 2 KB`），前端按域精准刷新无全量重载卡顿。
- **AC-26（`navigateCanvas` 持久化与 `SettingsClient` 素材库状态统一）**：Given 在聊天区点击工具同步芯片触发 `navigateCanvas` 跳转至设定页某角色，以及在「项目设置」勾选启用一个尚未关联的语料库；When 刷新页面重新进入项目与总览页；Then 面板与上下文状态已真实持久化到后端不跳回旧页；「项目设置」「总览」「语料库」三处的关联与启用状态 100% 一致。

### 模块五：v1.1 留档尾项清零与全局门禁（M2-5）

- **AC-27（`ConfirmDialog` `Esc` 捕获与全局弹窗栈式关闭）**：Given 在抽屉内打开弹窗并触发危险确认弹窗（三层叠加）；When 按第 1 次 `Esc`、第 2 次 `Esc`、第 3 次 `Esc`；Then 严格按 LIFO 逐层仅关闭最顶层弹窗，第 1 次 `Esc` 绝不穿透关闭底层设置弹窗或抽屉。
- **AC-28（SSE `\r\n\r\n` 兼容与流尾 flush）**：Given 后端/代理使用 `\r\n\r\n` 分隔 SSE 帧且最后一帧 `done` 末尾无额外空行；When 前端 `streamDshChat` 消费该流；Then 所有 `delta` 与流尾 `done` 事件完整解析，不挂起也不丢最后一条消息。
- **AC-29（`ChapterOutlineEditor` 切章无闪烁 & `import_upload` 保留清洗原名）**：Given 从有章纲的第 1 章切至第 2 章；以及上传中文素材文件 `悬疑描写集.json`；Then 切章瞬间清空旧章纲显示加载态无残影闪烁；导入后的素材库名称保留清洗后的原名「悬疑描写集」而非随机 UUID。
- **AC-30（过期草稿自动清理 & 双 Toast 堆叠优化）**：Given `localStorage` 存在早于服务端 `updatedAt` 的非失败过期草稿，以及 1 秒内连续触发 2 条 Toast；Then 打开章节时静默清理过期草稿不弹误导恢复条；2 条 Toast 垂直间距有序堆叠展示不相互重叠遮挡。
- **AC-31（旧库平滑升级零丢数据）**：Given 一份真实的 v1.1 生产结构 SQLite 三库（含项目、章节、角色、伏笔、修订与对话）；When 启动 v1.2 后端服务；Then 自动完成表结构幂等迁移，既有数据 100% 完好可读可写，零 `OperationalError`。
- **AC-32（质量与双视口回归门禁全绿）**：Given v1.2 全部代码完成合入集成 Worktree；When 执行后端全量 `pytest`（默认非 stub + `WRITER_AGENT_LLM_MODE=stub` 双模式）、前端单测、`npx tsc --noEmit`、`npm run build` 及 Orca 内置浏览器双视口（`1440×900` / `1024×768`）实测；Then 自动化测试与构建 100% 全绿，新增 Diff 面板、伏笔编辑抽屉、关系图谱工具栏、导入预览弹窗、多会话下拉与设定词条/时间线面板均零横向溢出、Console 零报错、Network 零 5xx。

*(注：AC 编号共 32 条 `AC-01 ~ AC-32`，完整一一覆盖 M2-1 ~ M2-5 与全局兼容/构建门禁。)*

---

## 六、待下游 Stage 2 四方联合评审重点清单

### 6.1 致小说-总编主编（`bot:小说-总编主编-AGY-NOVEL`）——核心业务深度把关
1. **百章防吃设定上下文优先级（M2-1）**：复核第 3.1 节 Token 预算分配（默认 6000 tokens：`author_notes` 禁忌便签必保、世界观核心铁律 ≤ 900 tokens + FTS5 词条 Top-5、动态召回最多 15 名角色 + 前 `N-1` 章跨章状态回溯、最近 5 章摘要、前章 600~800 字尾段）是否贴合真实长篇网文日更刚需，有无遗漏高危“吃设定”维度（如角色生死/重伤/底牌消耗）？
2. **伏笔双表联动策略**：自动推进与人工待确认的分界（精确匹配自动推、模糊匹配挂 `pending` 待人工确认）是否既省事又防 AI 乱改已埋伏笔状态？
3. **人机 Diff 共创与字数突降阈值（M2-2）**：40% 字数骤降拦截阈值（针对原章 ≥ 500 字）是否合理？编辑器 6 入口收口为「0-Token 秒检 + 定点精修（进 Diff 写回）」是否符合网文作者修稿习惯？
4. **老书 `.txt` 导入分章正则覆盖度（M2-4）**：中文网文常见卷/章标题变体（如 `001 标题`、`第一章`、`第1章`、`楔子`、`卷一`）有哪些高频格式需优先支持？

### 6.2 致 UI 设计师（`bot:UI设计师UI-AGY-DEV`）
1. **可视化红绿 Diff 面板（M2-2）**：设计 Warm Paper 暖白纸感下的红绿 Diff 配色与逐段【采纳/保留】交互控件（确保双栏 520px~800px 窄画布不拥挤，与 `DESIGN.md` 对比度规范一致）；设计 0-Token 热点点击定位正文的 2.5s 脉冲高亮动效。
2. **只读死胡同改造（M2-3）**：输出 `ForeshadowBoard` 编辑抽屉、`RelationsGraphPanel` 缩放/平移工具栏 + 节点速览浮卡 + 关系新增/编辑弹窗 + 可折叠关系列表、写作页「卷纲」Tab 选卷头栏、以及「世界词条 / 时间线」设定子视图的线框与四态规范。
3. **老书 `.txt` 导入预览弹窗 & 导出弹窗升级（M2-4）**：设计导入分卷分章预览树（含短章/超长章警告标识与勾选剔除）、升级版 `ExportModal`（正文 TXT/MD/DOCX + 设定集 MD/JSON）、多会话顶栏下拉菜单及连续多 Toast 堆叠布局。
4. **弹窗栈式 `Esc` 与编辑器 2 层收口（M2-2/M2-5）**：确认划词浮条精简为 2 主动作后的视觉层级与 `handleGlobalModalEscape` 交互反馈。

### 6.3 致运营增长专家（`bot:运营增长专家OPS-AGY-DEV`）
1. **v1.2 新增文案核定（延续 `C-01 ~ C-25` 唯一真相源）**：复核第 4.3 节字数突降保护、Diff 应用/回滚/冲突、多会话管理、老书导入异常章预警、大纲冲突条及设定词条/时间线的全套去黑话中文文案，增补至 v1.2 文案基线表。
2. **新增本地隐私脱敏事件契约**：为 v1.2 核心护城河动作（Diff 采纳率/回滚率、字数突降拦截、老书导入成功率、DOCX/设定集导出、多会话创建、动态上下文块命中/裁剪统计）定义纯本地脱敏事件规范（零正文/零书名/零外传）。
3. **老作者迁移与升级引导**：核定「导入旧稿开书」首次引导文案与 v1.2 Release Notes 重点卖点口径。

### 6.4 致系统架构师（`bot:系统架构师ARCH-AGY-DEV`）
1. **SQLite 幂等 Schema 迁移与 FTS5 词条检索（M2-1）**：设计 `timeline_events`、`lore_entries`、`lore_entries_fts`（`trigram`）、`foreshadowing_events` 扩展列与 `revisions` 状态/快照扩展列的无损自动迁移方案，确保 v1.1 老库零报错升级。
2. **动态上下文装配 V2 与跨章状态回溯性能（M2-1）**：设计 `get_effective_character_states_before` 的高效 SQL 索引与聚合查询（支持 100+ 章 × 50 角色 < 20ms），以及 `world_iron_rules` 预算硬截断与 FTS5 召回契约。
3. **Diff 算法与 `patch_chapter_segment` 契约（M2-2）**：确定后端/前端段落级 Diff 数据结构（Hunk ID、原文/新文、锚点哈希冲突检测）与 `patch_chapter_segment` REST/MCP 双端契约及 `WORD_COUNT_DROP_GUARD` 触发规范。
4. **百章正文懒加载与 SSE 轻量域事件（M2-4）**：审定 `GET /api/workspace` 去除 `chapters[].content` 后的前后端兼容契约、单章正文接口缓存策略、`workspace_update` 轻量 `domains` 事件协议与并发竞态处理。
5. **DOCX 依赖选型与 `.txt` 导入安全架构（M2-4）**：确认 `python-docx` 依赖引入、`export_project` MCP 沙箱路径校验、`import-txt` 编码探测（`utf-8`/`gb18030`）与单事务批量入库上限护栏。

---

## 七、建议体验优化附注（小说-总编主编非阻塞建议 `S-01 ~ S-08`，供下游按需顺手吸收）

> 以下 8 项为 Stage 2 评审中小说-总编主编提出的非阻塞增光建议，不作为 v1.2 阻塞验收门禁，ARCH / UI / DEV 可在对应模块开发中顺手吸收或留作 v1.3 精细打磨：

- **S-01（角色状态面板直达）**：写前或写后查看角色动态状态时，支持在「本章角色状态」面板直观看到跨章继承来源（如“继承自第 12 章”），增强作者对记忆引擎的信任感。
- **S-02（伏笔回收距今间隔提示）**：伏笔看板卡片与写前装配中可附带“已埋设 N 章”间隔提示，帮助长篇作者掌控埋伏笔与回收的节奏张力。
- **S-03（词条核心铁律数量引导）**：世界词条编辑时若标记为 `isCoreRule=true` 的核心铁律累计字数临近 800 tokens 预算上限，给予温和字数提醒，避免作者把百科全书全勾成核心铁律。
- **S-04（Diff 面板字数变化徽标）**：在红绿 Diff 面板顶栏直接展示 `原 {X} 字 → 新 {Y} 字（±{Z} 字）` 实时统计，方便网文作者直观控制单章字数节奏。
- **S-05（老书导入后快速引导补建设定）**：老书 `.txt` 导入开书进入工作台后，可在左侧对话欢迎卡提供「帮我从前 3 章自动提炼故事核与主角档案」快捷启动提示词。
- **S-06（会话按卷/阶段快捷命名建议）**：新建或重命名多会话时，提供轻量占位提示如「第一卷剧情脑暴」「第 20-30 章精修」，引导作者自然养成按卷分会话习惯。
- **S-07（关系图谱按阵营/主角一跳筛选）**：百章长篇角色超过 20 人时，关系图谱可顺手提供「仅看核心角色」或点击节点高亮一跳邻接弱化无关节点，降低视觉噪音。
- **S-08（设定集导出包含最后更新时间）**：设定集 `.md` 顶部附带导出时间戳与当前总章数/总字数元信息，方便作者多次本地归档对比。

---

## 修订记录

| 版本 | 日期 | 修订人 | 修订说明 |
| --- | --- | --- | --- |
| `v1.0.0` | 2026-12-26 | 资深产品经理PM-AGY-DEV | v1.2 二期 Stage 1 初版完稿：完整覆盖 M2-1~M2-5 五大模块规格、边界异常与兼容策略、AC-01~AC-32 验收标准及面向 UI/OPS/ARCH/小说总编的四方联合评审清单 |
| `v1.1.0` | 2026-12-26 | 资深产品经理PM-AGY-DEV | Stage 2 第 1 轮修订：完整吸收小说-总编主编 B-01~B-05 全部阻断项（重排 P0~P5 预算防倒挂 + 2 字词条双路召回；保留 `currentIdentity` + 死亡/闪回隔离 + 跨卷转场 + 实时 JOIN 兼容插章重排；伏笔 `resolved` 防误关审批与逾期置顶；统一 1-based 切段/多段单快照/Diff `force_overwrite` 放行/前后文只读语境/回滚冲突确认；`.txt` 全编码与对话防误切护栏/P0 向上合并/未分卷序章排序/Word 原生 `first_line_indent` 与零泄密），同步锁定 ARCH 14 项错误码与 OPS `C-47/C-51/C-53` 文案并附 `S-01~S-08` 体验建议 |
