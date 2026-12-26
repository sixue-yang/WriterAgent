# WriterAgent v1.2 正式测试用例矩阵与 V-10 ~ V-18 双视口截图取证清单

## 1. 文档元信息、测试分层策略与 v1.2 准出红线

### 1.1 文档元信息与上游基准对齐

| 文档属性 | 内容 |
| --- | --- |
| **文档版本** | `v1.0.0`（Stage 3 测试左移正式基线） |
| **创建日期** | 2026-12-26 |
| **责任阶段** | Stage 3 测试左移 → 支撑 Stage 4 自测 / Stage 5 集成测试 / Stage 6 终验 |
| **目标项目** | `C:\Project\WriterAgent`（主干基线：`main @ ec47e7e` / `tag v1.1.0`） |
| **产品定位** | 作者个人的 AI 小说生成助手 · 二期 v1.2 核心护城河 |
| **上游基准（5 份终版）** | 1. PRD：`docs/prd/writer-agent-v1.2-prd.md`（`v1.1.0`，AC-01 ~ AC-32，含 B-01 ~ B-05）<br>2. 设计系统：`docs/design/DESIGN.md`（`v1.2.0`）<br>3. UI 规格书：`docs/design/writer-agent-v1.2-ui-spec.md`（`v1.1.0`，UI-08 ~ UI-14，V-10 ~ V-18）<br>4. 运营与文案规范：`docs/ops/writer-agent-v1.2-ops.md`（`v1.0.0`，27 项错误码、C-26 ~ C-55、7 项增量事件、Stage 6 七大准入）<br>5. 架构 RFC：`docs/arch/writer-agent-v1.2-rfc.md`（`v1.1.0`，`_migrate_v5`、REST/MCP/SSE 契约与 4 路 Worktree 白名单） |

### 1.2 PMO 统一对齐强制断言点（红线锁死）

| 强制断言项 | 锁死验收标准 | 关联编号 |
| --- | --- | --- |
| `world_iron_rules` 预算硬帽 | 严格按 **`≤ 800 tokens`**（故事核 + 世界观铁律合计）断言，绝不放宽至 900 | B-01 / AC-04 / RFC §2.5 |
| 14 项 v1.2 新增错误码 | 100% 逐字对齐 ARCH RFC v1.1.0 §3.1 唯一键名（与 OPS v1.0.0 §3.2 零漂移），连同 v1.1 13 项共 27 项 | OPS §3 / RFC §3.1 |
| 小说总编 B-01 ~ B-05 场景 | 预算防挤压、2 字短词+别名召回、保留 `currentIdentity`、闪回隔离、插章实时回溯、死人防复活、跨卷首章 ~300 字转场、伏笔 `advancing` 追加 vs `resolved` 挂 `pending` 3 按钮人工确认、`[已逾期]` 置顶、三端 1-based 段落切分、短对话联合定位、多段单快照防偏移、>40% 字数突降 `pending` + `forceOverwrite=True`、`409 REVISION_CONFLICT` 回滚二次确认、N-1/N+1 只读语境、三编码探测与 4 条防误切护栏、向上合并与一键去勾短章、序章排首卷前、`.docx` 原生 `first_line_indent` 零 `\u3000\u3000` 零泄密、MCP `EXPORT_PATH_FORBIDDEN` | B-01 ~ B-05 / AC-01 ~ AC-23 |
| 百章性能与轻量 SSE | 100~150 章 × 3000 字：`GET /api/workspace` payload **`< 120 KB`** & 耗时 `< 300ms`；SSE `workspace_update` 典型单帧 **`< 512 B`**（极限兜底 `< 2 KB`） | AC-25 / RFC §3.4 & §4 |
| `_migrate_v5` 老库平滑升级 | 从真实 v1.1 SQLite 库原地幂等升级零报错、零丢数据，存量 `revisions` 默认 `status='applied'` | AC-31 / RFC §2 / OPS §6.2 |
| M2-5 尾项全量清零 | `T-01 ~ T-07` 全部 7 项逐条实测通过（栈式 `Esc`、SSE `\r\n\r\n` + 流尾 flush、切章纲清零、上传原名、过期草稿清理、3-Toast 堆叠） | AC-27 ~ AC-30 / M2-5 |

### 1.3 测试分层策略（L1 / L2 / L3）

| 层级 | 覆盖范围 | 核心工具与执行方式 | 准入门禁 |
| --- | --- | --- | --- |
| **L1 后端自动测试** | DB `_migrate_v5` 幂等迁移、动态记忆 V2（B-01~B-03）、Diff/Patch（B-04）、`.txt` 导入与 DOCX/Bible 导出（B-05）、REST/MCP/IDOR 契约、27 错误码、百章性能压测 | `uv run pytest`（**默认非 stub 模式 + `WRITER_AGENT_LLM_MODE=stub` 双模式**）；`apps/api/tests/test_v12_*.py` + 全量回归 | 100% PASS，0 Skip（除显式外网隔离用例），0 5xx |
| **L2 前端单元与组件测试** | `writer-agent-api.ts` 27 错误码映射 & SSE `\r\n\r\n`/流尾 flush、`modal-escape-stack.ts` LIFO 栈、`workspace-store.ts` 懒加载 & `navigateCanvas`、`RevisionDiffPanel` / `ToastProvider` / `CharacterEditDrawer` 等组件逻辑 | `npm run test`（Vitest）、`npx tsc --noEmit`、`npm run build` | 100% PASS，0 TS Error，生产构建零告警阻断 |
| **L3 浏览器双视口 E2E & 取证** | `UI-08 ~ UI-14` 全链路交互、四态（Loading/Empty/Error/Normal）、快速连点防抖、超长输入折行、双视口（`1440×900` & `1024×768`）零横向溢出、`V-10 ~ V-18` 截图取证、OPS Stage 6 七大准入 | Stage 5 Orca 内置浏览器（真实 FastAPI + Next.js 联调环境，严禁 Mock 跳过后端） | 0 Console Error、0 Network 5xx、0 横向溢出、`V-10 ~ V-18` 全量截图留证 |

### 1.4 v1.2 发布准出红线（任一不满足直接打回）

1. **缺陷零容忍**：**P0 缺陷 = 0、P1 缺陷 = 0**；`AC-01 ~ AC-32` **100% PASS**。
2. **安全与数据零事故**：`locked` 章节越权写回 = 0、跨项目 IDOR 越权 = 0、MCP 路径穿越写盘 = 0、`_migrate_v5` 老库升级报错/丢数 = 0、`.txt` 批量导入触发并发 LLM 摘要烧 Token = 0、正文导出泄密内部设定/未应用稿 = 0。
3. **契约与体验零漂移**：27 项错误码人话映射 100% 匹配（零 `/api/... failed:` 与堆栈透出）、`C-26 ~ C-55` 核定文案零越界、17 项本地隐私事件零外传零原文泄露、双视口 `V-10 ~ V-18` 全部通过。

---

## 2. AC-01 ~ AC-32 全量追溯与正/反/边界用例矩阵

> 字段说明：验证层级 `L1`=后端 pytest/契约、`L2`=前端 Vitest/静态核验、`L3`=Orca 内置浏览器 E2E；类型 `正向`/`反向`/`边界`。

### 2.1 M2-1 百章级动态记忆引擎（AC-01 ~ AC-09）

| 用例 ID | AC / 关联编号 | 类型 | 层级 | 前置条件 | 精确测试步骤 | 强制断言 |
| --- | --- | :---: | :---: | --- | --- | --- |
| `TC-V12-AC01-01` | AC-01 / B-02 / RFC §2.4 | 正向 | L1 | 角色「林栖」Ch1 记 `currentIdentity="夜班报务员"`、`currentGoal="寻找姐姐"`、`currentSecret="左眼可见电波"`；Ch2 标记 `isFlashback=true` 记 `currentLocation="老家村口"`；Ch3 局部更新 `currentResources="旧电台密钥"`；配角「老赵」Ch4 记 `currentStatus="阵亡（已死亡）"` | 在 Ch1~Ch2 间插入新章并重排章序；针对第 6 章调用 `get_effective_character_states_before` 与 `build_context_blocks` | 「林栖」保留 `currentIdentity`/`currentGoal`/`currentSecret`/`currentResources` 且不含 Ch2 闪回 `老家村口`；正确读取 `currentRelationshipChange`/`currentSecret`；「老赵」标记 `isDeceased=True` 且文本高亮 `[已死亡/退场 · 严禁复活串场，除非写明确回忆/闪回]` |
| `TC-V12-AC01-02` | AC-01 / B-02 | 反向 | L1 | 同项目存在跨项目 B 的角色状态记录，且 A 项目 Ch1 状态为空 | 对项目 A 第 1 章调用 `GET /api/projects/{pidA}/character-states/effective?chapterOrder=1` 及用项目 B ID 查项目 A 角色 | 第 1 章返回 `[]` 零报错；跨项目访问严格隔离不返回项目 B 状态（越权返 `404 RESOURCE_NOT_FOUND`） |
| `TC-V12-AC01-03` | AC-01 / B-02 | 边界 | L1 | Ch1 有状态，Ch2 与 Ch3 均为 `is_flashback=1`，Ch4 无任何状态 | 对 Ch5 调用回溯查询 | 穿透跳过 Ch2/Ch3 闪回记录，精准回溯至 Ch1 有效状态；`lastUpdatedChapterOrder` 指向 Ch1 |
| `TC-V12-AC02-01` | AC-02 / B-02 / RFC §1.2 | 正向 | L1 | 已有 `(projA, char1, ch1)` 记录含 `currentIdentity="报务员"`、`currentGoal="A"`、`currentSecret="B"` | 调用 `upsert_character_state` 仅传 `{"currentLocation": "灯塔", "relationshipChange": "与沈砚结盟"}` | 响应全字段为标准 `camelCase`（含 `currentIdentity`/`currentLocation`/`currentStatus`/`currentRelationshipChange`/`currentSecret`/`isFlashback` 及镜像键）；库中原有 `currentIdentity`/`currentGoal`/`currentSecret` 100% 保留未抹空 |
| `TC-V12-AC02-02` | AC-02 / RFC §1.2 | 边界 | L1 | 同上记录 | 分别传入旧别名 `{"secret": "新秘密", "resource": "铜钥", "publicImage": "沉默寡言"}` 及 `{"currentGoal": None}` | 别名正确写入 `current_secret`/`current_resource`/`current_public_image`；显式 `None` 字段被忽略不清空原 `currentGoal="A"` |
| `TC-V12-AC03-01` | AC-03 / B-01 / RFC §2.5 | 正向 | L1 | 项目含 8000 字长世界观、20 名角色、1 条 `note` 便签「严禁给主角加系统外挂」 | 分别在 `token_budget=6000` 与压缩预算 `4000` 下调用 `build_context_blocks` | `author_notes` 100% 出现在 `blocks` 最终文本中，绝不出现在 `dropped` 列表；日志 `author_notes_kept=True` |
| `TC-V12-AC03-02` | AC-03 / B-01 | 边界 | L1 | 项目含 3 条 `note` 便签总计 >2000 字（超 800 tokens 单块上限） | 在 `token_budget=6000` 下装配上下文 | 按置顶/最新优先保留头部并在 `≤ 800 tokens` 处尾部截断附提示，仍保留在 `blocks` 中绝不整体进入 `dropped` |
| `TC-V12-AC04-01` | AC-04 / B-01 / RFC §2.5 | 正向 | L1 | 8000 字长世界观 + 15 条 `lore_entries`（含 2 字「金丹」别名 `["内丹"]`、「灵石」、4 字「雾境三阶」）；章纲提及「耗尽灵石冲击内丹」 | 在 `token_budget=6000` 下调用 `build_context_blocks` | `story_core + world_iron_rules` 估算 **`≤ 800 tokens`**；`previous_tail`(P2)、`characters`/`character_states`(P3)、`recent_summaries`(P3) 全在 `blocks` 中未被挤丢；`lore_recall` 精准召回「灵石」与「金丹」（别名命中） |
| `TC-V12-AC04-02` | AC-04 / B-01 | 边界 | L1 | 项目无任何 `lore_entries` 记录，仅有 20,000 字 `story_assets(type='worldbuilding')` | 装配写前上下文 | `world_iron_rules` 硬截断 **`≤ 800 tokens`**；`lore_recall` 自动回退长 `worldbuilding` 段落打分 Top-3；`previous_tail` 与 `recent_summaries` 完好保留 |
| `TC-V12-AC05-01` | AC-05 / B-01 / RFC §2.5 | 正向 | L1 | 项目含 18 名角色，第 15 位创建的配角「老周」在 Ch20 章纲 `participants` 中 | 装配 Ch20 写前上下文 | 「老周」完整档案与前 19 章有效状态进入 `characters`/`character_states` 块（打破 `chars[:8]` 截断） |
| `TC-V12-AC05-02` | AC-05 / B-01 | 边界 | L1 | 项目含 30 名角色（3 主角 + 5 章纲出场 + 22 配角，其中 10 位近 5 章出场） | 装配 Ch20 写前上下文 | 主角 + 章纲 `participants` 输出完整档案，近 5 章高频配角以单行精简格式补齐，总人数 `≤ 15` 且总预算 `≤ 1100 tokens` |
| `TC-V12-AC06-01` | AC-06 / B-02 / RFC §2.5 | 正向 | L1 | 2 卷 10 章（Vol1: Ch1~5，Vol2: Ch6~10，每章 2500 字均有摘要） | （1）回头对 Ch5 装配写前上下文；（2）对跨卷首章 Ch6 装配写前上下文 | （1）`recent_summaries` 仅含 Ch1~4（零 Ch5~10 剧透），`previous_tail` 取 Ch4 尾 600~800 字且按自然段/句末标点切分不腰斩半句；（2）Ch6 跨卷首章 `previous_tail` 自动缩至 ~300 字并含 `[上卷尾声，注意卷间转场或时间跳跃]` |
| `TC-V12-AC06-02` | AC-06 / B-02 | 边界 | L1 | Ch1 无前章；另构造 Ch4 正文为空、Ch3 非空 | 分别对 Ch1 与 Ch5 装配上下文 | Ch1 `previous_tail` 与 `recent_summaries` 为空不报错；Ch5 自动向前跳过空章 Ch4，取最大非空前章 Ch3 尾段 |
| `TC-V12-AC07-01` | AC-07 / B-03 / UI-10 | 正向 | L1+L3 | 台账有 F001（`long`/`planted`/计划 Ch6 回收）与 F002（计划 Ch15 回收） | （1）Ch7 提取 F001 `advancing` 事件；（2）Ch8 提取 F001 疑似 `resolved` 事件；（3）审批前装配 Ch8 上下文；（4）人工点击【确认回收】后装配 Ch9 上下文 | （1）`advancing` 自动推台账为 `advancing` 并**追加** `advance_nodes` 不覆盖旧记录，`sync_status='synced'`；（2）`resolved` 严禁静默关单，挂 `sync_status='pending'`，前端显 3 按钮；（3）Ch8 `active_foreshadows` 中 F001 标 `[已逾期]` 排在 F002 前；（4）确认回收后 F001 变 `resolved` 填 `actualResolveChapterId`，Ch9 不再催收 |
| `TC-V12-AC07-02` | AC-07 / B-03 | 反向 | L1 | F001 已为 `resolved` 或 `abandoned`；另有一条未命中台账的新线索事件 | （1）Ch9 再次提取 F001 `advancing` 事件；（2）在前端分别对疑似回收点击【仅记为阶段推进】/【忽略】 | （1）已回收/废弃台账绝不倒退回 `advancing`；（2）【仅记为阶段推进】仅追加轨迹不关闭 F001；【忽略】置事件 `ignored` 台账不变 |
| `TC-V12-AC08-01` | AC-08 / RFC §2.5 | 正向 | L1 | 新项目仅在 `characters`/`foreshadows`/`lore_entries`/`timeline_events` 建数据，`story_assets` 无旧角色/伏笔 | 分别执行 `verify_service` 一致性检查与 `creation_service.generate_outline` | 两者均完整注入新表结构化数据（含死亡角色状态、未回收伏笔、铁律词条、时间线），无空上下文 |
| `TC-V12-AC08-02` | AC-08 / RFC §2.5 | 边界 | L1 | 遗留老项目新表全空，仅 `story_assets` 有旧 `character`/`foreshadow`/`worldbuilding` | 执行一致性检查与大纲生成 | 自动无缝回退读取 `story_assets`，返回正常结果，零 500 报错 |
| `TC-V12-AC09-01` | AC-09 / UI-12 / OPS C-41,C-42 | 正向 | L1+L3 | 项目已打开「设定」页 | 经 REST/MCP 新增 1 条 `timeline_event` 与 1 条 `power_system` `lore_entry`；前端「设定目录」查看、搜索、编辑、删除 | 列表实时同步（响应 `assetVersion` 无需刷新），搜索命中，删除弹默认聚焦取消确认框并同步清理 `lore_entries_fts` |
| `TC-V12-AC09-02` | AC-09 / RFC §3.1 | 反向 | L1 | 项目 A 与项目 B 均存在 | （1）`POST /lore` 传非法 `category="magic_invalid"`；（2）用项目 A 路由访问/修改/删除项目 B 的词条或时间线；（3）传空 `name` 或超 80 字词条名 | （1）返 `400 LORE_INVALID_CATEGORY`；（2）返 `404 RESOURCE_NOT_FOUND`；（3）返 `422 VALIDATION_ERROR` |

### 2.2 M2-2 人机共创 Diff 闭环与润色入口收口（AC-10 ~ AC-15）

| 用例 ID | AC / 关联编号 | 类型 | 层级 | 前置条件 | 精确测试步骤 | 强制断言 |
| --- | --- | :---: | :---: | --- | --- | --- |
| `TC-V12-AC10-01` | AC-10 / B-04 / RFC §3.2 C | 正向 | L1 | Ch1 含 6 个非空自然段（含 `\r\n` 混合换行与空行，且第 3、5 段均为短对话「嗯。」） | （1）对比 `style_service` 体检段落号与 `diff_service` 切段结果；（2）调用 `patch_chapter_segment` 联合 `paragraphIndex=3` + `contextBefore`/`contextAfter` 替换第 3 段；（3）多段批处理 `patches` 同时改第 2 段与第 5 段 | （1）三端 1-based 段落号严格一致；（2）精准仅改第 3 段，其余 5 段一字不差；（3）多段批处理基于同一原稿快照倒序应用，合并产出单份 `pending` 候选稿，零索引偏移错位 |
| `TC-V12-AC10-02` | AC-10 / B-04 / RFC §3.1 | 反向 | L1 | 同上 Ch1 | （1）传 `paragraphIndex=99` 或不存在 `anchorText`；（2）仅传 `anchorText="嗯。"` 不传段落号与邻段锚点 | （1）返 `404 SEGMENT_NOT_FOUND`；（2）返 `409 SEGMENT_AMBIGUOUS`，正文一字未改 |
| `TC-V12-AC11-01` | AC-11 / B-04 / OPS C-30 | 正向 | L1+L3 | Ch1 原文 2000 字 | （1）MCP `save_chapter_draft`（`force_overwrite=False`）尝试以 600 字覆写；（2）前端打开该候选稿 Diff 面板，核对琥珀警告条后点击【应用所选改动到正文】 | （1）拦截覆写，自动生成 `status='pending'` 候选稿并返 `WORD_COUNT_DROP_GUARD`（含 `revisionId`/`originalChars=2000`/`newChars=600`），原 2000 字完好；（2）前端请求 `POST /revisions/{rid}/apply` 透传 `forceOverwrite=True` 成功写回，不死循环 |
| `TC-V12-AC11-02` | AC-11 / B-04 | 边界 | L1 | （a）Ch1 原文 499 字覆写为 100 字；（b）Ch1 原文 2000 字覆写为 1200 字（降 40.0%）；（c）原文 2000 字覆写为 1199 字（降 >40%） | 分别调用 `save_chapter_draft(..., force_overwrite=False)` | （a）原长 <500 字不触发拦阻；（b）恰好 60%（未超过 40%）正常通过；（c）<60% 触发 `WORD_COUNT_DROP_GUARD` 转 `pending` |
| `TC-V12-AC12-01` | AC-12 / B-04 / UI-08 / OPS C-29,C-33 | 正向 | L1+L3 | Ch1 共 10 段，存在 1 份修改第 3、8 段的 `pending` 候选稿 | 打开 Diff 面板：验证未改段默认折叠 → 点【下一处】跳转 → 仅采纳第 1 处拒绝第 2 处 → 点【应用所选改动到正文】→ 立即点 6.5s Toast【撤销回滚】 | 仅第 3 段写入正文、第 8 段保持原样，留存 `before_snapshot` 与 `applied_content_hash`；点【撤销回滚】无损还原原文并置 `status='rolled_back'`，弹 `C-33` 成功 Toast |
| `TC-V12-AC12-02` | AC-12 / B-04 / UI-08 | 反向 | L1+L3 | 上述修订刚被应用至正文，作者又手动向正文追加 20 字保存 | 点击【撤销回滚】触发 `POST /revisions/{rid}/rollback`（`force=False`） | 后端比对 `applied_content_hash` 不一致返 `409 REVISION_CONFLICT`；前端弹危险确认框（默认聚焦【取消】），点【取消】不覆盖新改，点【确认回滚】传 `force=True` 才还原 |
| `TC-V12-AC12-03` | AC-12 / RFC §3.1 | 反向 | L1 | 对已 `applied` 修订重复调用 `/apply` 或 `/reject`；对已 `rejected` 修订调用 `/rollback`；对无 `before_snapshot` 的 v1.1 老 `applied` 修订调用 `/rollback` | 依次请求对应接口 | 状态不合法均返 `409 REVISION_INVALID_STATE`；缺快照返 `400 REVISION_ROLLBACK_UNAVAILABLE` |
| `TC-V12-AC13-01` | AC-13 / UI-08 / OPS C-31 | 反向 | L1+L3 | Ch1 状态置为 `locked`，且已有 1 条 `pending` 候选稿和 1 条 `applied` 历史修订 | （1）调 `patch_chapter_segment(apply_mode="direct")`；（2）调 `POST /revisions/{rid}/apply`；（3）调 `POST /revisions/{rid}/rollback`；（4）前端 Diff 面板与修订页查看按钮态 | 后端全部返 `409 CHAPTER_LOCKED`，正文一字未改；前端 Diff 显紫色锁横幅 `C-31`、应用与恢复按钮 `disabled` 且带 `title` 提示；仅 `apply_mode="candidate"` 允许生成只读建议 |
| `TC-V12-AC14-01` | AC-14 / UI-08 / OPS C-34 | 正向 | L1+L3 | 项目跨 3 章累积 35 条修订记录；另准备含 3 个不同问题段落的选区 | （1）调用 `GET /revisions?limit=30` 及游标翻页、按 `chapterId`/`status` 筛选并在 `RevisionsClient` 点「加载更多」；（2）执行多段融合 `workflow_service` | （1）完整分页读出全部 35 条（突破 20 条上限），展示红绿 Diff 预览与受 `locked` 保护的【恢复此版本】；（2）多段融合聚合全部 3 段的 `problems`/`need_categories`/`material_query` 合并去重检索素材 |
| `TC-V12-AC15-01` | AC-15 / B-04 / UI-08 / OPS C-26~C-28 | 正向 | L2+L3 | Ch1 含 6 段（第 4 段含明显 AI 套话） | 工具栏点【去 AI 味体检】→ 点击热点「第 4 段」→ 点击【精修此段】；另划词选中第 4 段观察浮条并点击【AI 搭档精修】/【素材融合去 AI 味】 | 抽屉无旧版 `<pre>` 纯文本重复区；点热点平滑滚至第 4 段并呈现 2.5s `wa-para-highlight` 脉冲（`reduced-motion` 静态高亮）；划词浮条仅 2 主动作；发往后端/AI 请求自动附 `contextBefore`(第 3 段)与 `contextAfter`(第 5 段)只读语境，结果统一产出 `pending` 候选稿进 Diff 面板 |

### 2.3 M2-3 卷章联动与只读死胡同变真编辑器（AC-16 ~ AC-20）

| 用例 ID | AC / 关联编号 | 类型 | 层级 | 前置条件 | 精确测试步骤 | 强制断言 |
| --- | --- | :---: | :---: | --- | --- | --- |
| `TC-V12-AC16-01` | AC-16 / UI-09 / OPS C-36 | 正向 | L1+L3 | 项目有「第一卷」「第二卷」，含普通章 Ch1（第一卷）与 `locked` 章 Ch2（第一卷） | （1）激活 Ch1 点「新章」；（2）将 Ch1 拖拽或通过菜单「移至分卷…」移至第二卷；（3）将 `locked` 章 Ch2 归卷至第二卷并传入 `volumeId: null` 移回未分卷 | （1）新章自动归入第一卷；（2）Ch1 归属第二卷持久化且刷新一致；（3）`locked` 章允许改 `volumeId`/`chapterOrder`（保留紫色锁标），仅 `content`/`title` 修改继续返 `409 CHAPTER_LOCKED` |
| `TC-V12-AC16-02` | AC-16 / RFC §3.2 A | 反向 | L1 | 存在项目 B 的分卷 `volB` | 调用 `PATCH /api/projects/{pidA}/chapters/{cidA}` 传 `volumeId=volB`；另不传 `volumeId` 仅改其他字段 | 跨项目 `volumeId` 返 `404 RESOURCE_NOT_FOUND`；未传 `volumeId`（不在 `model_fields_set`）不清空原分卷归属 |
| `TC-V12-AC17-01` | AC-17 / UI-09 / OPS C-35 | 正向 | L3 | 作品有「第一卷」「第二卷」，当前打开归属第一卷的 Ch2 | 切换至「写作 → 卷纲」Tab → 核验自动选中第一卷 → 通过顶栏下拉切换第二卷并点【+ 新建分卷】 | 自动加载第一卷卷纲；切卷顺畅（若 `isDirty` 先保存/确认防丢）；彻底无“去设定页选卷”跨页死胡同文案 |
| `TC-V12-AC17-02` | AC-17 / UI-09 / OPS C-35 | 边界 | L3 | （a）0 卷空项目；（b）有 2 卷但当前打开未分卷章节 | 分别点击「写作 → 卷纲」Tab | （a）展示居中空态 `C-35` 与【新建第一卷】按钮，点击直接建卷进入编辑；（b）默认展示第 1 卷并显示轻提示「当前章节暂未分卷，正在展示第 1 卷卷纲」 |
| `TC-V12-AC18-01` | AC-18 / UI-10 / OPS C-37,C-38 | 正向 | L1+L3 | 打开「设定 → 伏笔看板」 | 点【+ 新建伏笔】创建 F010 → 点击卡片打开详情抽屉修改标题/层级/表层线索/真实指向/预期回收章/状态（6 态切换）保存 → MCP 新增 F011 → 点删除 | 修改持久化并在 6 列间实时移列；AI 写入后订阅 `assetVersion` 无需刷新即刻显现；空标题红边拦截 `C-38`；删除走 `useConfirmDanger` 默认聚焦【取消】 |
| `TC-V12-AC19-01` | AC-19 / UI-11 / OPS C-39,C-40 | 正向 | L1+L3 | 「设定 → 关系图谱」含 3 位角色（林栖、沈砚、老周） | （1）滚轮缩放（0.4x~2.2x）、空白拖拽平移、点【重置视图】；（2）单击「林栖」节点浮现速览卡并点【编辑角色卡】；（3）点【+ 新增关系】建「林栖 ↔ 沈砚（搭档，张力 4）」；（4）在底栏可折叠关系列表编辑并删除该关系 | 缩放平移顺滑且静止后 rAF 休眠；速览卡自动避让边界且直达角色抽屉；弹窗含 11 项网文预设类型；增删改持久化且画布/列表实时同步，删除默认聚焦【取消】 |
| `TC-V12-AC19-02` | AC-19 / RFC §3.1 / OPS C-39,C-40 | 反向 | L1+L3 | （a）仅 1 位角色的项目；（b）已存在「林栖 → 沈砚（搭档）」 | （a）查看【+ 新增关系】按钮；（b）尝试建「林栖 → 林栖」自连及重复「林栖 → 沈砚（搭档）」 | （a）按钮 `disabled` 且 `title="至少需要 2 位角色才能建立关系"`；（b）前端行内红字 `C-40` 拦自连，后端返 `400 RELATIONSHIP_SELF_LOOP`；重复同类型返 `409 RELATIONSHIP_DUPLICATE` |
| `TC-V12-AC20-01` | AC-20 / UI-12 / OPS C-43,C-44 | 正向 | L2+L3 | 打开 `BookOutlineEditor` 与 `CharacterEditDrawer` | （1）修改大纲未保存时切条目/离页；（2）点击单条大纲删除图标；（3）在 `isDirty=true` 时由外部 AI 更新大纲触发 `assetVersion`；（4）在角色别名框连续键入 `林小栖，雾港幽灵, 07号` 并失焦保存刷新 | （1）显示 `● 未保存` 并拦截确认；（2）删除弹 `useConfirmDanger`（`C-43`，默认聚焦取消）；（3）顶部现琥珀冲突条 `C-43`（选【保留我的编辑】不冲掉本地输入，选【加载最新】同步）；（4）别名输入中英文逗号零吞字，保存刷新保留 3 项数组 |

### 2.4 M2-4 进出自由、多会话管理与长篇性能优化（AC-21 ~ AC-26）

| 用例 ID | AC / 关联编号 | 类型 | 层级 | 前置条件 | 精确测试步骤 | 强制断言 |
| --- | --- | :---: | :---: | --- | --- | --- |
| `TC-V12-AC21-01` | AC-21 / B-05 / UI-13 / OPS C-49,C-50 | 正向 | L1+L3 | 作品含未分卷「楔子」(`order=1`)、Vol1(Ch2~3)、Vol2(Ch4)、未分卷「后记」(`order=5`)，且含章纲、创作便签、`pending` 候选稿与 `<系统提示>` 尖括号 | 分别下载整书 `.docx`/`.txt`/`.md` 与单章 `.docx`，用 `python-docx` 解析 `.docx` XML | 全部格式严格按「楔子 → Vol1 → Vol2 → 后记」排序；`.docx` MIME 为 OOXML、Heading 1/2/3 层级规范、正文段落使用原生 `first_line_indent`（绝无 `\u3000\u3000` 全角空格）；完整保留 `<系统提示>` 且零泄密章纲/便签/`pending` 稿 |
| `TC-V12-AC21-02` | AC-21 / RFC §3.1 | 反向 | L1+L3 | 0 章节空书；另传非法格式 `format=pdf` | 请求整书导出与检查前端 `ExportModal` | 空书后端返 `400 EXPORT_EMPTY_BOOK`，前端正文下载禁用；非法格式返 `400 EXPORT_INVALID_FORMAT`；0 章作品切至「设定集备份」仍允许导出 |
| `TC-V12-AC22-01` | AC-22 / B-05 / UI-13 | 正向 | L1+L3 | 作品含故事核、词条、时间线、角色、关系、伏笔、卷章纲、便签 | 前端导出设定集 `.md` 与 `.json`；MCP 调用 `export_project(scope="book"/"bible", format="docx"/"json"/"md")` | `.md` 目录全量覆盖；`.json` 含 `schemaVersion: "1.2"` 与 `exportedAt` 及全量结构化实体；MCP 落盘于 `<runtime_root>/exports/<safe_project_id>/` 内且返回路径与统计 |
| `TC-V12-AC22-02` | AC-22 / B-05 / RFC §1.2 | 反向 | L1 | 调用 MCP `export_project` | `output_filename` 分别传 `../../evil.txt`、`sub/a.txt`、`a\b.txt`、`C:\evil.txt` | 全部显式拒绝返回 `{"ok": False, "code": "EXPORT_PATH_FORBIDDEN"}`，绝不静默改写或越界写盘 |
| `TC-V12-AC23-01` | AC-23 / B-05 / UI-13 / OPS C-45~C-48 | 正向 | L1+L3 | 准备 UTF-16 LE BOM、UTF-8、GB18030 三份 `.txt`（含「上架感言」短章、`001 标题`、`第１２章`、及对话行 `“第一章的计划失败了。”`） | 书架点【导入旧稿开书】上传预览 → 点【取消勾选疑似目录/感言短章】→ 对碎段点【合并至上一章】→ 确认底栏 `C-47` → 点【确认导入并开书】 | 3 种编码零乱码；对话行不被误切；一键去勾与向上合并实时重算章数与字数；单事务开书全部 `status='draft'` 且**严禁触发并发 LLM 摘要** |
| `TC-V12-AC23-02` | AC-23 / B-05 / RFC §3.1 | 反向/边界 | L1+L3 | （a）>10MB `.txt`；（b）`.pdf` 非法后缀；（c）空文件；（d）>2000 章文件；（e）无标题纯文本；（f）过期 `previewId` | 分别走前端选文件与后端接口 | （a）前端 0 请求拦截，后端 `413 UPLOAD_TOO_LARGE`；（b）前端 0 请求拦截，后端 `400 UPLOAD_INVALID_TYPE`；（c）`400 IMPORT_EMPTY_FILE`；（d）`400 IMPORT_CHAPTER_LIMIT_EXCEEDED`；（e）展示无标题兜底单选（单章/按 3000 字切章）；（f）`404 IMPORT_PREVIEW_EXPIRED` |
| `TC-V12-AC24-01` | AC-24 / UI-14 / OPS C-52,C-53 | 正向 | L1+L3 | 当前会话已有 4 条消息 | 点【+ 新对话】→ 发送首条消息 → 在下拉菜单内联重命名（Enter 保存）→ 切回旧会话 → 删除废弃会话 | 真建新 `conversationId` 并清空视图显 4 启动卡与 `S-07` 安抚文案；首条消息前 20 字自动命名；旧会话完整保留；删除走 `useConfirmDanger`（`C-53` 无“右侧”方位词，默认聚焦取消） |
| `TC-V12-AC24-02` | AC-24 / UI-14 / OPS C-52,C-53 | 反向/边界 | L1+L3 | （a）当前会话 0 条消息；（b）会话正在 SSE 流式输出中；（c）重命名置空 | （a）连点【+ 新对话】；（b）尝试删除流式会话 & 切换会话；（c）清空标题按 Enter | （a）弹 Info Toast `C-52` 不建空壳；（b）删除按钮禁用且后端返 `409 CHAT_TURN_IN_PROGRESS`，切换会话前先 abort SSE；（c）恢复原标题并弹 Warning Toast `C-53` |
| `TC-V12-AC25-01` | AC-25 / UI-14 / RFC §3.2,§3.4 | 正向 | L1+L3 | 构造 100 章 × 3000 字项目（~30 万字） | 调用 `GET /api/workspace?project_id=...`；在浏览器切至未缓存章节；执行触发 3 个 MCP 工具的一轮对话抓包 SSE | `GET /api/workspace` 响应体 **`< 120 KB`**（`< 300ms`），`chapters[]` 为 `content=""` + `contentLoaded=false`，仅 `activeChapter` 含正文；切章显 5 行骨架屏按需请求 `GET /chapters/{cid}` 无上章残影；SSE `workspace_update` 单帧 **`< 512 B`**（极限 `< 2 KB`） |
| `TC-V12-AC26-01` | AC-26 / RFC §5.3 | 正向 | L2+L3 | 聊天区含工具同步芯片；项目设置页存在未关联语料库 L1 | （1）点芯片触发 `navigateCanvas` 跳至设定页某角色后强刷页面；（2）在「项目设置」勾选启用未关联语料库 L1 后检查总览页与语料库页并刷新 | （1）`persistContext` 真实落库不短路，刷新后停留在目标设定与角色；（2）自动调用 `toggleLibraryAssociation(pid, L1, true)`，三页关联/启用态 100% 一致 |

### 2.5 M2-5 留档尾项清零与全局门禁（AC-27 ~ AC-32）

| 用例 ID | AC / 关联编号 | 类型 | 层级 | 前置条件 | 精确测试步骤 | 强制断言 |
| --- | --- | :---: | :---: | --- | --- | --- |
| `TC-V12-AC27-01` | AC-27 / T-01,T-02 / UI-14 | 正向 | L2+L3 | 打开编辑器抽屉 → 抽屉内打开弹窗 → 触发危险 `ConfirmDialog`（三层叠加） | 连续按 3 次 `Esc` 键，每次间隔观察层级变化 | 第 1 次 `Esc` **仅关闭 `ConfirmDialog`**（capture 阶段 `stopImmediatePropagation`），第 2 次关闭中层弹窗，第 3 次关闭底层抽屉，严格 LIFO 无穿透 |
| `TC-V12-AC28-01` | AC-28 / T-03 | 正向/边界 | L2 | 构造模拟 SSE 响应流：采用 `\r\n\r\n` 分隔多条 `delta` 帧，且最后一条 `data: {"type":"done",...}` 结尾**无尾随空行** | 前端 `streamDshChat` 消费该可读流 | 全部 `delta` 与流尾 `done`（及 `error` 场景）完整回调解析，无挂起、无丢尾帧 |
| `TC-V12-AC29-01` | AC-29 / T-04,T-05 / UI-14 | 正向 | L1+L3 | （a）Ch1 有章纲、Ch2 慢响应加载章纲；（b）上传素材文件 `悬疑描写集.json` 与风格文件 `冷峻文风.txt` | （a）从 Ch1 切至 Ch2 观察 `ChapterOutlineEditor` 首帧；（b）通过 `routers/materials.py` 与 `styles.py` 上传并检查入库元数据 | （a）切章瞬间立即 `setOutline(null)` 进入 Loading 态，零旧章纲残影；（b）临时盘文件用 UUID 防冲突，但入库名称/来源保留清洗后原名「悬疑描写集」/「冷峻文风」 |
| `TC-V12-AC30-01` | AC-30 / T-06,T-07 / UI-14 | 正向 | L2+L3 | （a）`localStorage` 预置 `savedAt <= chapter.updatedAt` 且非保存失败态的过期草稿；（b）1 秒内连续触发 4 条 Toast（含 1 条带【撤销回滚】Action） | （a）打开该章并检查 `localStorage`；（b）观察右上角 Toast 容器 | （a）不弹误导恢复条，且自动调用 `removeLocalDraft` 静默清键；（b）最多展示 3 条、`gap-2`（8px）垂直堆叠零重叠，第 4 条挤出最早无 Action 的 Toast，保留带 Action 通知 |
| `TC-V12-AC31-01` | AC-31 / RFC §2 / OPS §6.2 | 正向 | L1 | 准备真实 v1.1 生产结构 SQLite 三库（含项目、章节、角色/状态、伏笔、历史修订、多条对话） | 启动 v1.2 `WorkspaceService` 连续初始化 2 次（验证幂等）并执行读写查询 | `_migrate_v5` 零 `OperationalError`；新表与新列/索引全部就位；存量业务数据 100% 完整；历史 `revisions` 默认 `status='applied'` 不误报待审红点 |
| `TC-V12-AC32-01` | AC-32 / V-10~V-18 | 门禁 | L1+L2+L3 | 集成 Worktree 合入全部 4 路分支 | 执行 `uv run pytest`（默认 + `WRITER_AGENT_LLM_MODE=stub`）、`npm run test`、`npx tsc --noEmit`、`npm run build`、Orca 浏览器 `1440×900` & `1024×768` 全量走查 | 后端双模式 pytest 100% 绿、前端单测/类型检查/构建 100% 绿、双视口零横向溢出、Console 零 Error、Network 零 5xx、`V-10 ~ V-18` 全量 PASS |

---

## 3. 专项一：小说总编 B-01 ~ B-05 高危网文业务破坏性测试矩阵

> 面向百章真实中文网文长篇连载中最致命的 5 类业务破坏场景，执行定向极限破坏性验收。

### 3.1 B-01：上下文预算防倒挂与 2 字短词/别名双路召回

| 用例 ID | 关联 | 层级 | 破坏性场景构造 | 强制断言 |
| --- | --- | :---: | --- | --- |
| `TC-B01-01` | B-01 / AC-04 | L1 | 注入 20,000 字长世界观 + 10 条超长 `is_core_rule=1` 词条（合计 4000 字）+ 20 名角色 + 5 章摘要 + 前章 1500 字尾段；`token_budget=6000` | `story_core + world_iron_rules` 严格 **`≤ 800 tokens`**；P2 `previous_tail`（≤550t）与 P3 `recent_summaries`（≤600t，至少保底 3 章）及 P3 `characters/character_states` 100% 存活，绝不出现在 `dropped` |
| `TC-B01-02` | B-01 / AC-03 | L1 | 极限压缩预算 `token_budget=2500` + 5000 字世界观 + 1 条禁忌便签「女主绝对不失忆」 | P0 `author_notes` 100% 保留于最终上下文文本，绝不进 `dropped`；P4/P5 按优先级有序降级裁剪 |
| `TC-B01-03` | B-01 / AC-04 | L1 | 词条库含 2 字词「灵石」「金丹」（别名 `["内丹","妖丹"]`）「宗门」与 3 字词「青云诀」；章纲与 `scene_query` 仅提「取灵石凝妖丹」 | 双路合并去重直击路 100% 命中「灵石」与「金丹」（克服 SQLite FTS5 `trigram` 2 字词盲区），且按 `entry_id` 去重无重复条目，总条数 `≤ 5` 且 `≤ 600 tokens` |
| `TC-B01-04` | B-01 / AC-04 | L1 | REST `GET /api/projects/{pid}/lore?q=灵石` 与 MCP `search_lore_entries(query="内丹")` 独立检索 2 字短词与英文大小写混合别名（如 `AI芯片` / `ai芯片`） | 2 字词 via 直击/`LIKE` 兜底 100% 返回目标词条，别名大小写不敏感匹配 |
| `TC-B01-05` | B-01 / S-03 (RFC) | L1 | 百章项目含 30 位角色、12 个分卷，当前激活第 95 章（属第 10 卷），章纲 `participants` 含第 28 位创建的配角 | 验证 `dsh_runner.py` `_capture_creation_state`/`_build_prompt` 打破 `chars[:12]`/`vols[:8]` 朴素切片，优先注入全部主角 + 第 28 位出场配角 + 第 10 卷 |

### 3.2 B-02：角色状态跨章实时回溯、闪回隔离、死人防复活与跨卷转场

| 用例 ID | 关联 | 层级 | 破坏性场景构造 | 强制断言 |
| --- | --- | :---: | --- | --- |
| `TC-B02-01` | B-02 / AC-01,AC-02 | L1 | 角色「林栖」Ch1 设 `currentIdentity="伪装医生"`；Ch2 仅更新 `currentLocation="码头"`；Ch3 仅更新 `currentStatus="左臂中弹"` | Ch4 回溯快照同时包含 `currentIdentity="伪装医生"`、`currentLocation="码头"`、`currentStatus="左臂中弹"`，字段级增量合并零抹空 |
| `TC-B02-02` | B-02 / AC-01 | L1 | 角色「林栖」Ch3 设 `currentStatus="重伤濒死"`、`currentLocation="地牢"`；Ch4 标记 `is_flashback=1`（回忆三年前在学院，设 `currentStatus="完好无损"`、`currentLocation="青云学院"`） | 写 Ch5 时 `get_effective_character_states_before` 硬过滤 `is_flashback=1`，回溯结果仍为「重伤濒死 / 地牢」，绝不被闪回章倒灌污染 |
| `TC-B02-03` | B-02 / AC-01 | L1 | 原序 Ch1(A)、Ch2(B)、Ch3(C)；在 Ch1 与 Ch2 间插入新章并重排章序使原 Ch2 变为 order=3、原 Ch3 变为 order=2 | 写 order=3 章节时实时 `JOIN chapters` 按最新 `chapters.chapter_order < 3` 回溯，正确读取 order=1 与新 order=2 状态，绝不依赖静态旧章号错位 |
| `TC-B02-04` | B-02 / AC-01 | L1 | 分别构造 8 位配角最新 `currentStatus` 含关键词：`死亡` / `阵亡` / `已故` / `身亡` / `战死` / `殒命` / `永久退场` / `已死` | 全部标记 `isDeceased=True`，写前上下文均强制高亮标注 `[已死亡/退场 · 严禁复活串场，除非写明确回忆/闪回]` |
| `TC-B02-05` | B-02 / AC-06 | L1 | Vol1 末章 Ch5 结尾 2000 字；Vol2 首章 Ch6（`prev.volume_id != curr.volume_id`）；另测 Vol1 内 Ch4（同卷）与未分卷章切至 Vol1 首章 | 同卷 Ch4 `previous_tail` 取 600~800 字且不断半句；跨卷首章 Ch6 自动缩至 ~300 字并附引导标记 `[上卷尾声，注意卷间转场或时间跳跃]` |

### 3.3 B-03：伏笔双表联动防误关 `resolved` 与 `[已逾期]` 置顶

| 用例 ID | 关联 | 层级 | 破坏性场景构造 | 强制断言 |
| --- | --- | :---: | --- | --- |
| `TC-B03-01` | B-03 / AC-07 | L1 | 台账 F001（`layer="long"`，`status="planted"`）；Ch3 提取 `advancing`（线索 A），Ch5 再提取 `advancing`（线索 B） | F001 自动推进至 `advancing`，`advance_nodes` 完整保留 Ch3 与 Ch5 **两条追加轨迹**，严禁覆盖抹除早期记录；重复同步同条幂等去重 |
| `TC-B03-02` | B-03 / AC-07 | L1+L3 | 分别对 `short`/`mid`/`long` 三层级伏笔在写后记忆同步提取 `action="resolved"`（精确命中编号与标题） | **全部层级严禁自动关闭台账**！台账保持原状，事件写 `foreshadow_id=matched.id` 且 `sync_status='pending'`；前端看板待确认条展示 3 层权重按钮【确认回收】【仅记为阶段推进】【忽略】 |
| `TC-B03-03` | B-03 / AC-07 | L1+L3 | 对上述 `pending` 疑似回收事件分别走 `resolve-sync`：`mark_advancing` → 再测 `ignore` → 再测 `confirm_resolve` | `mark_advancing` 仅追加 `advance_nodes` 置 `advancing` 不关闭；`ignore` 置事件 `ignored` 台账不变；`confirm_resolve` 置台账 `resolved` 并填 `actual_resolve_chapter_id`，后续章节写前上下文立即剔除 |
| `TC-B03-04` | B-03 / AC-07 / UI-10 | L1+L3 | 活跃伏笔共 12 条：2 条逾期（`targetOrder < 当前章`）、3 条临近（`差值 ≤ 5`）、7 条远期，外加 2 条已 `resolved` | 写前 `active_foreshadows` 截断上限 10 条（≤450t）：逾期 2 条显式标 `[已逾期]` 绝对置顶 → 临近 3 条次之 → 远期补齐 5 条；已 `resolved` 严禁入列；前端看板对应列内逾期卡片同步置顶并显红色 `[已逾期]` 徽标 |

### 3.4 B-04：三端同源切段、短对话消歧、单快照多段合并、字数突降放行与回滚防覆盖

| 用例 ID | 关联 | 层级 | 破坏性场景构造 | 强制断言 |
| --- | --- | :---: | --- | --- |
| `TC-B04-01` | B-04 / AC-10 | L1+L2 | 正文混合 `\r\n`、`\r`、连续空行、仅含全角/半角空格的空白行，共 6 条非空自然段 | `diff_service`、`style_service`（0-Token 体检）与前端 `ChapterEditorClient` 切分结果 1-based 索引 1~6 完全同源，空行均不占段落号 |
| `TC-B04-02` | B-04 / AC-10 | L1 | 第 2 段与第 5 段内容完全相同，均为 2 字短对话「嗯。」（第 1 段「他问好了吗」、第 4 段「她轻声问走吗」） | 仅传 `anchor_text="嗯。"` 返 `409 SEGMENT_AMBIGUOUS`；联合传 `paragraph_index=5` + `context_before="她轻声问走吗"` 精准定位并仅替换第 5 段，不被 4 字符下限误拒 |
| `TC-B04-03` | B-04 / AC-10 | L1 | 一轮精修调用 `patch_chapter_segment` 传入 `patches` 批量修改第 2 段（拉长为 3 倍）、第 4 段（缩短）、第 6 段 | 后端基于同一份原稿快照按原稿索引倒序（6→4→2）替换，合并产出**单份 `pending` 候选修订稿**，3 处变更 Hunk 均精准对应原第 2/4/6 段，零偏移错位 |
| `TC-B04-04` | B-04 / AC-11 | L1+L3 | 原章 2000 字，MCP `save_chapter_draft` 写入 640 字（降 68%）触发 `WORD_COUNT_DROP_GUARD` 转 `pending`；作者打开 Diff 面板确认后点击【应用所选改动到正文】 | 第 1 步拦截覆写并保留原 2000 字；第 2 步前端 Diff 顶栏展示琥珀预警条 `C-30`，人工确认后调用 `POST /revisions/{rid}/apply` **透传 `forceOverwrite=True`** 成功写回 640 字，绝不陷入再次 409 死循环；若未传 `forceOverwrite=True` 直接调 `/apply` 仍返 `409 WORD_COUNT_DROP_GUARD` |
| `TC-B04-05` | B-04 / AC-12 | L1+L3 | 候选稿应用后留存 `applied_content_hash`；作者手动编辑正文追加一句话并保存；随后点击撤销回滚 | 第 1 次 `POST /rollback`（`force=False`）返 `409 REVISION_CONFLICT`；前端**弹危险二次确认弹窗**（标题「确认回滚正文？」、正文「应用该修订后你又手动修改过正文，回滚将覆盖这些新改动，确认回滚？」、**默认聚焦【取消】**）；点取消保留手改，点【确认回滚】传 `force=True` 还原 `before_snapshot` |
| `TC-B04-06` | B-04 / AC-15 | L1+L2+L3 | 在 6 段正文中对第 3 段触发 0-Token 热点【精修此段】与划词【AI 搭档精修】/【素材融合去 AI 味】；另测第 1 段（无上文）与末段（无下文） | 请求体/Prompt 强制附带只读语境 `contextBefore`（第 2 段）与 `contextAfter`（第 4 段）及禁改上下文硬约束；产出候选稿仅改目标段，第 2/4 段一字不差；首/末段缺一侧语境不报错 |

### 3.5 B-05：三编码探测、4 条防误切护栏、向上合并、序章排序、DOCX 原生缩进与沙箱拦截

| 用例 ID | 关联 | 层级 | 破坏性场景构造 | 强制断言 |
| --- | --- | :---: | --- | --- |
| `TC-B05-01` | B-05 / AC-23 | L1 | 分别构造 `UTF-16 LE BOM`、`UTF-16 BE BOM`、`UTF-8-SIG`、`UTF-8`、`GB18030` 5 份含中文生僻字（如「堃」「喆」）的 `.txt` 以及 1 份随机二进制乱码文件 | 前 5 份 100% 无损解码（无 `U+FFFD` 乱码），正确识别 `encoding` 字段；二进制乱码返 `400 IMPORT_ENCODING_UNSUPPORTED` |
| `TC-B05-02` | B-05 / AC-23 | L1 | `.txt` 内混入 4 类陷阱正文行：① `“第一章的计划失败了。”`（引号开头）；② `「第2章必须拿下。」`（直角引号）；③ `第一章关于雾港码头电台失踪人员调查档案及全部线索汇总的完整记录报告超过了四十五个字`（>45 字）；④ `第3章的结果还不确定。` / `第4章，我们再出发，`（句号/逗号结尾）；以及合法变体 `正文 第１２章 午夜`、`001 雾港`、`123、夜袭`、`Chapter 5`、`楔子`、`上架感言` | 4 条陷阱正文行 **0 误切**（全部留在所属章正文中）；所有合法卷/章变体与特例章名 100% 精准识别，`上架感言` 标 `isShortOrNotice=True` |
| `TC-B05-03` | B-05 / AC-23 / UI-13 | L1+L3 | 预览结果含 1 条 32 字「上架感言」、1 条 28 字目录碎章、1 处误拆碎段（Ch2 拆为 Ch2a+Ch2b）与 1 条 24,500 字超长章 | 点击【取消勾选疑似目录/感言短章】自动取消 2 条短章/感言；点击 Ch2b 行内【合并至上一章】实时将 Ch2b 正文拼接回 Ch2a 末尾并更新章数与字数；24,500 字章显超长预警；提交入库 `mergeWithPrev` 正确合并落盘 |
| `TC-B05-04` | B-05 / AC-21 | L1 | 作品含：未分卷「楔子」(`order=1`)、Vol1(Ch2, Ch3)、Vol2(Ch4)、未分卷「番外/后记」(`order=5`)；且项目含章纲、便签「秘密大纲」、`pending` 候选稿「绝密未用草稿」、正文含 `<系统提示>` | 导出 `.txt` / `.md` / `.docx` 全格式均严格按「楔子 → Vol1 → Vol2 → 后记」顺序输出；正文全格式**零出现**章纲/便签/`pending` 文本；`<系统提示>` 完整保留不被误脱敏 |
| `TC-B05-05` | B-05 / AC-21 | L1 | 用 `python-docx` 打开导出的整书与单章 `.docx` 检查每个正文段落 `paragraph.text` 与 `paragraph.paragraph_format.first_line_indent` | 书名 Heading 1 / 卷名 Heading 2 / 章名 Heading 3 层级完整；所有正文段落 `first_line_indent` 为有效原生缩进值（约 `Pt(24)`），且每个正文段落 **`not text.startswith("\u3000")`**（零硬塞全角空格） |
| `TC-B05-06` | B-05 / AC-22 | L1 | MCP `export_project` 传入恶意路径：`../escape.txt`、`..\..\win.txt`、`/etc/passwd`、`C:\temp\evil.docx`、`sub/dir.md`；及正常文件名 `我的书稿.docx` | 全部恶意路径 100% 显式拒绝返 `EXPORT_PATH_FORBIDDEN`（受控目录外零文件生成）；正常文件名落盘于 `<runtime_root>/exports/<safe_project_id>/` 内并通过 `is_relative_to` 校验 |

---

## 4. 专项二：性能压测、老库迁移与 M2-5 尾项清零矩阵

### 4.1 百章级性能与轻量 SSE 压测矩阵（`TC-PERF-*`）

| 用例 ID | 关联 | 层级 | 压测基线与步骤 | 强制性能/体积红线 |
| --- | --- | :---: | --- | --- |
| `TC-PERF-01` | AC-25 / RFC §3.2,§4 | L1 | 预置 100 章 × 3000 字（30 万字）与 150 章 × 3000 字（45 万字）两组项目；连续 10 次调用 `GET /api/workspace?project_id={pid}`（默认 `include_chapter_content=false`） | 100 章响应体 **`< 120 KB`**（预期 `< 80 KB`）、P95 耗时 **`< 300ms`**；150 章响应体 `< 120 KB`（`revisions` 仅返近 10 条 + 当前章 `pending`）；`chapters[]` 均为 `content=""`、`contentLoaded=false`，仅 `activeChapter` 含完整 `content` 与 `contentLoaded=true` |
| `TC-PERF-02` | AC-25 / RFC §3.2 A | L1+L3 | 150 章项目下按需调用 `GET /api/projects/{pid}/chapters/{cid}` 切换 5 个不同章节；在浏览器快速连续切换章节 | 单章正文接口 P95 `< 80ms`；本地 `chapterContentCache` 命中后二次切回不重复发全量请求；编辑保存后 `patchLocalChapterContent` 局部更新不重拉整书大包；快速切章无乱序串文（后发先至不覆盖当前章） |
| `TC-PERF-03` | AC-25 / RFC §3.4 | L1+L2 | 100 章项目一轮对话连续调用 5 个 MCP 写工具（覆盖 `upsert_character`、`upsert_lore_entry`、`upsert_timeline_event`、`patch_chapter_segment`、`sync_chapter_memory`），抓取全部 SSE `workspace_update` 帧 | 每帧载荷严格为轻量 `domains` 事件（典型单帧 **`< 512 B`**，极端长标题兜底 **`< 2 KB`**），绝不再序列化整书 `WorkspaceSnapshot`；工具到 `domains` 映射 100% 匹配 RFC §3.4 表；前端按 `domains` 精准递增 `assetVersion`/`revisionVersion` 或仅失效当前 `targetId` 缓存 |
| `TC-PERF-04` | AC-01 / RFC §2.4,§4 | L1 | 预置 100 章 × 50 角色 × 500 条 `character_states`（含 15% 闪回章）；对第 100 章执行 `get_effective_character_states_before` 10 次 | 单次查询 + Python 线性字段折叠耗时 **`< 20ms`**（目标 `< 5ms`），`EXPLAIN QUERY PLAN` 命中复合索引 `idx_char_states_proj_char_ch` |
| `TC-PERF-05` | AC-23 / OPS §6.1 | L1 | 通过 `import-txt/commit` 单事务一次性导入 150 章（45 万字）老书，对 `MemorySyncService` 与 LLM 客户端打桩计数 | 单事务入库耗时 `< 3s`，全部章节 `status='draft'`；`MemorySyncService` 并发摘要触发次数与 LLM 请求次数 **严格 = `0`**（零烧 Token 风暴） |
| `TC-PERF-06` | AC-23 / RFC §4 | L1 | 连续提交 25 次 `import-txt/preview` 验证预览缓存淘汰；模拟 30 分钟 TTL 过期后提交 `commit` | 内存预览缓存上限严格 `≤ 20` 条（LRU/FIFO 自动淘汰防泄漏）；过期或被淘汰 `previewId` 调 `commit` 明确返 `404 IMPORT_PREVIEW_EXPIRED` |

### 4.2 `_migrate_v5` 老库无损平滑迁移与级联清理矩阵（`TC-MIG-*`）

| 用例 ID | 关联 | 层级 | 场景与步骤 | 强制断言 |
| --- | --- | :---: | --- | --- |
| `TC-MIG-01` | AC-31 / RFC §2 | L1 | 构造真实 v1.1（`tag v1.1.0` 结构）SQLite `workspace.db`：含 2 个项目、5 章（含 1 锁章）、角色与 `character_states`（仅含 `current_identity`/`current_resource` 等旧列）、`foreshadows`、`foreshadowing_events`、12 条历史 `revisions`、3 轮对话；启动 v1.2 `WorkspaceService` | 零 `OperationalError`；成功创建 `timeline_events`、`lore_entries`、`lore_entries_fts` 及全部 5 个新索引（`idx_timeline_project_order`、`idx_lore_project_cat_core`、`idx_char_states_proj_char_ch`、`idx_foreshadow_events_proj_sync`、`idx_revisions_proj_ch_status`、`idx_conversations_proj_updated`、`idx_messages_conv_id`） |
| `TC-MIG-02` | AC-31 / RFC §1.2 / OPS §6.1 | L1 | 检查 `TC-MIG-01` 升级后的存量表列默认值与历史数据完整性 | `character_states` 保留全部旧 `current_identity` 且新列 `current_location=""`、`current_status=""`、`is_flashback=0`；`foreshadowing_events` 新列 `sync_status='pending'`；**12 条存量 `revisions` 全部默认 `status='applied'`**（零误报待审红点）；既有正文/角色/对话 100% 无损可读可写 |
| `TC-MIG-03` | AC-31 / RFC §2 | L1 | 对已完成 v5 迁移的库再次重启初始化 3 次（验证幂等性）；另人工清空 `lore_entries_fts` 使之与 `lore_entries` 行数不一致后重启初始化 | 重复执行 `_migrate_v5()` 零报错、不重复建列、不覆盖已有数据；检测到 FTS5 行数不一致时自动全量重建 `lore_entries_fts`，检索恢复 100% 命中 |
| `TC-MIG-04` | RFC §2.3 | L1 | 在含词条、时间线、伏笔（绑定 `planted/target/actual_resolve_chapter_id`）的项目上：（1）删除某章 `delete_chapter`；（2）删除整个项目 `delete_project` | （1）删章后关联 `timeline_events.chapter_id` 与 `foreshadows` 三个章节外键全部置 `NULL`，记录本身保留不报错；（2）删项目后 `lore_entries_fts`、`lore_entries`、`timeline_events` 均彻底清零，无孤儿 FTS5 索引残留 |

### 4.3 M2-5 留档尾项全量清零矩阵（`TC-M25-*`：T-01 ~ T-07）

| 用例 ID | 尾项 | 关联 AC | 层级 | 精确步骤 | 强制断言 |
| --- | :---: | :---: | :---: | --- | --- |
| `TC-M25-01` | **T-01** | AC-27 | L2+L3 | 打开编辑器「伏笔/Diff 抽屉」→ 在抽屉内唤起「设置/关系弹窗」→ 触发危险 `ConfirmDialog`（三层叠加），按第 1 次 `Esc` | `ConfirmDialog` 在 `capture` 阶段捕获 `Esc` 并 `stopImmediatePropagation()`，**仅关闭最顶层 `ConfirmDialog`**，底层弹窗与抽屉完好开启；危险确认框打开瞬间默认焦点落在【取消】且可见清晰 Focus Ring |
| `TC-M25-02` | **T-02** | AC-27 | L2+L3 | 依次测试模型配置弹窗、新建小说弹窗、导出弹窗、导入旧稿向导（非提交 Loading 态）、新增关系弹窗、各编辑器抽屉在单层与多层叠加下按 `Esc` | 全部统一注册至 `modal-escape-stack.ts`（`registerModalEscape`/`useModalEscape`），严格 LIFO 逐层关闭；不可中断提交态（如 `.txt` 正在 commit 入库）按 `Esc` 不关闭弹窗 |
| `TC-M25-03` | **T-03** | AC-28 | L2 | Vitest 喂给 `streamDshChat` 3 组流：① 标准 `\n\n` 分隔；② Windows/代理 `\r\n\r\n` 分隔；③ 流尾 `data: {"type":"done",...}` 或 `data: {"type":"error",...}` 后无空行直接 EOF | 3 组流全部完整解析所有 `delta` 与流尾 `done`/`error` 帧，流尾 buffer flush 零丢帧、零永久挂起 |
| `TC-M25-04` | **T-04** | AC-29 | L2+L3 | 在写作页「章纲」Tab 打开已有章纲的第 1 章，切至第 2 章（人为延迟第 2 章章纲接口 400ms） | `chapterId` 变化首帧立即执行 `setOutline(null)` 并呈现居中 Loading 态，肉眼与 DOM 均零第 1 章旧章纲残影闪烁 |
| `TC-M25-05` | **T-05** | AC-29 | L1 | 通过 `routers/materials.py` 与 `routers/styles.py` 分别上传 `悬疑描写集.json`、`冷峻文风 (终版).txt` 与含特殊字符文件名 `../恶意<名>.txt` | 临时落盘使用 UUID 隔离防并发覆写；入库 `library_name`/`source_file_name`/`name` 保留清洗后的原始文件名（如「悬疑描写集」），绝不把随机 UUID 暴露给用户，且恶意路径字符被安全清洗 |
| `TC-M25-06` | **T-06** | AC-30 | L2 | `localStorage` 预置 3 种草稿：① `savedAt <= server.updatedAt` 且 `saveFailed=false`（过期非失败）；② `savedAt > server.updatedAt`（较新未同步）；③ `saveFailed=true`（保存失败） | 打开章节调用 `shouldOfferDraftRecovery`：① 静默调用 `removeLocalDraft` 自动清理 `localStorage` 且不弹恢复条；②③ 正常弹出草稿恢复横幅，不误删未同步稿件 |
| `TC-M25-07` | **T-07** | AC-30 | L2+L3 | 1 秒内连续触发 2 条 Toast，再继续触发至 4 条（其中第 1 条为 Diff 应用成功带【撤销回滚】6500ms Action Toast） | 右上角容器 `z-[9999] flex flex-col gap-2`（8px 间距）垂直有序堆叠、零重叠；同时最多展示 3 条；超 3 条时优先保留带 `action` 的未过期撤销 Toast，挤出最早无 Action 通知 |

---

## 5. 专项三：27 项错误码、C-26 ~ C-55 核定文案、7 项增量本地事件与 Stage 6 七大准入核验表

### 5.1 全站 27 项锁定错误码核验表（v1.1 13 项 + v1.2 新增 14 项）

> **全局防泄露红线**：前端 `writer-agent-api.ts` 的 `mapApiErrorMessage()` 必须 100% 映射以下全部 27 项键名（外加通用兜底 `NETWORK_ERROR`/`DSH_TIMEOUT`/`INTERNAL_ERROR`），任何场景下严禁出现 `/api/... failed:`、原始 HTTP 状态码、Pydantic 原文或英文异常堆栈。

| 用例 ID | HTTP | 锁定错误码 `code`（ARCH RFC §3.1 唯一键） | 分类 | 层级 | 触发方式与前端/后端双重断言 |
| --- | :---: | --- | :---: | :---: | --- |
| `TC-OPS-ERR-01` | `400/403/404/409/413/422` | **v1.1 沿用 13 项全量回归**：`LLM_NOT_CONFIGURED (400)`、`LLM_PROTOCOL_UNSUPPORTED (400)`、`LLM_BASE_URL_BLOCKED (400)`、`LLM_API_KEY_REQUIRED_FOR_NEW_BASE (400)`、`EXPORT_EMPTY_BOOK (400)`、`EXPORT_INVALID_FORMAT (400)`、`UPLOAD_INVALID_TYPE (400)`、`IMPORT_PATH_DISABLED (403)`、`RESOURCE_NOT_FOUND (404)`、`CHAPTER_LOCKED (409)`、`CHAT_TURN_IN_PROGRESS (409)`、`UPLOAD_TOO_LARGE (413)`、`VALIDATION_ERROR (422)` | v1.1 存量 (13) | L1+L2 | 逐项验证后端返回 `{"detail": "...", "code": "..."}` 与前端 `mapApiErrorMessage(code)` 无退化回归，人话文案完整、零英文堆栈透出 |
| `TC-OPS-ERR-02` | `404` | `SEGMENT_NOT_FOUND` | v1.2 新增 #1 | L1+L2 | `patch-segment` 段落号越界或 `anchorText` 未命中 → 人话「未在当前正文中找到要修改的段落，可能正文刚被改动过」 |
| `TC-OPS-ERR-03` | `409` | `SEGMENT_AMBIGUOUS` | v1.2 新增 #2 | L1+L2 | `anchorText` 命中多处且无唯一段落/邻段消歧 → 人话「这段内容在文中出现了多处，请多选中前后几句再精修」，正文不变 |
| `TC-OPS-ERR-04` | `409` *(MCP `ok:false`)* | `WORD_COUNT_DROP_GUARD` | v1.2 新增 #3 | L1+L2+L3 | 原章 ≥500 字覆写减少 >40% 且未强覆 → 自动转 `pending` 候选稿，人话「新稿字数比原文少了超过 40%，为防误覆已转为待审修订稿」，工具栏高亮「待审修订」角标附【去对比】 |
| `TC-OPS-ERR-05` | `409` | `REVISION_CONFLICT` | v1.2 新增 #4 | L1+L2+L3 | **双场景区分**：(a) `POST /apply` 哈希冲突 → 显 Diff 冲突横幅 `C-32`（`查看对比复制`/`整章替换`）；(b) `POST /rollback` 哈希冲突 → 弹回滚二次确认框（默认聚焦【取消】），确认传 `force=True` 放行 |
| `TC-OPS-ERR-06` | `409` | `REVISION_INVALID_STATE` | v1.2 新增 #5 | L1+L2 | 对非 `pending` 执行 apply/reject 或对非 `applied` 执行 rollback → 人话「这条修订记录状态已更新，当前无法重复执行该操作」，自动刷新列表 |
| `TC-OPS-ERR-07` | `400` | `REVISION_ROLLBACK_UNAVAILABLE` | v1.2 新增 #6 | L1+L2 | 对缺少 `beforeSnapshot` 的 v1.1 历史 `applied` 修订执行 rollback → 人话「这条早期修订缺少应用前原文快照，暂不支持一键回滚」 |
| `TC-OPS-ERR-08` | `400` | `RELATIONSHIP_SELF_LOOP` | v1.2 新增 #7 | L1+L2+L3 | 新增/编辑关系 `characterIdA == characterIdB` → 人话「不能将角色与自己建立关系，请选择另一位角色」，保持弹窗高亮目标下拉 |
| `TC-OPS-ERR-09` | `409` | `RELATIONSHIP_DUPLICATE` | v1.2 新增 #8 | L1+L2 | 同项目两角色重复建同类型活跃关系 → 人话「这两位角色之间已有同类型关系，可直接编辑原关系」 |
| `TC-OPS-ERR-10` | `400` | `LORE_INVALID_CATEGORY` | v1.2 新增 #9 | L1+L2 | 词条 `category` 不在 6 白名单且非可归一中文同义词 → 人话「词条分类无效，请选择战力、道具、势力、地理、铁律或其他」 |
| `TC-OPS-ERR-11` | `400` *(MCP `ok:false`)* | `EXPORT_PATH_FORBIDDEN` | v1.2 新增 #10 | L1+L2 | MCP `export_project` 文件名含 `..`/`/`/`\`/`:` → 人话「导出文件名不能包含路径符号，请仅填写纯文件名后重试」，零越界落盘 |
| `TC-OPS-ERR-12` | `400` | `IMPORT_ENCODING_UNSUPPORTED` | v1.2 新增 #11 | L1+L2 | `.txt` 无法按 UTF-16 BOM / UTF-8 / GB18030 解码 → 人话「暂无法识别该文件的字符编码，请用记事本另存为 UTF-8 后重传」，留 Step 1 清空选择 |
| `TC-OPS-ERR-13` | `400` | `IMPORT_EMPTY_FILE` | v1.2 新增 #12 | L1+L2 | 上传 0 字节或纯空白 `.txt` → 人话「文件内容为空，没有检测到可导入的小说正文」，留 Step 1 |
| `TC-OPS-ERR-14` | `400` | `IMPORT_CHAPTER_LIMIT_EXCEEDED` | v1.2 新增 #13 | L1+L2 | `.txt` 自动分章总数 >2000 章 → 人话「单次导入不能超过 2000 章，建议按分卷拆分成多个文件导入」，不写库 |
| `TC-OPS-ERR-15` | `404` | `IMPORT_PREVIEW_EXPIRED` | v1.2 新增 #14 | L1+L2+L3 | `commit` 传入不存在或 >30min 过期 `previewId` → 人话「本次导入预览已过期，请重新选择文件生成预览」，附【重新选文件】回 Step 1 |

### 5.2 `C-26 ~ C-55` 核定文案与 UI 字数/布局硬约束核验表

| 用例 ID | 覆盖文案编号 | 层级 | 关键定稿文案与布局字数硬断言 |
| --- | --- | :---: | --- |
| `TC-OPS-COPY-01` | `C-26 ~ C-28` | L2+L3 | 工具栏 `去 AI 味体检`（6 字）、角标 `待审修订 ({N})`（无待审隐藏）；划词浮条 `AI 搭档精修` / `素材融合去 AI 味`（≤8 字 `whitespace-nowrap`）；热点动作 `定位正文` / `精修此段`（各 4 字，点击定位不弹多余 Toast） |
| `TC-OPS-COPY-02` | `C-29 ~ C-33` | L2+L3 | Diff 开关 `采纳此段`/`保留原文`（4 字）、顶栏 `全部采纳`/`全部保留`/`上一处`/`下一处`（≤4 字）、底部 `应用所选改动到正文 ({X})`（≤12 字）、0 选禁提示；琥珀横幅 `C-30`、紫锁横幅 `C-31`、应用冲突横幅 `C-32` + 整章替换 `useConfirmDanger`（默认聚焦取消）；应用 Toast `已将所选修订写入正文` + 4 字 `撤销回滚`（`6500ms`）、回滚成功与全部拒绝 Toast `C-33` |
| `TC-OPS-COPY-03` | `C-34` | L2+L3 | `RevisionsClient` 5 态筛选胶囊（`全部`/`待确认`/`已应用`/`已拒绝`/`已回滚` ≤3 字）、分页 `加载更多修订（已加载 {X} / 共 {Y}）`、空态文案、恢复确认（默认聚焦取消）、锁章 Tooltip；严禁裸显 ISO 时间与无意义长 UUID |
| `TC-OPS-COPY-04` | `C-35 ~ C-38` | L2+L3 | 卷纲未分卷提示与 0 卷空态 `新建第一卷`（零“去设定页选卷”死胡同）；目录树 `移至分卷…`/`移至未分卷` 与成功 Toast；伏笔待确认线索条（疑似回收 3 按钮 `确认回收`/`仅记为阶段推进`/`忽略` ≤7 字 + `[已逾期]` ≤3 字；新线索 `关联已有伏笔`/`转为新伏笔台账`/`忽略`）、0 伏笔空态与删除确认 `C-38`（标题超 24 字截断 + 默认聚焦取消） |
| `TC-OPS-COPY-05` | `C-39 ~ C-44` | L2+L3 | 关系图谱 <2 人禁建 Tooltip、速览卡 `编辑角色卡`/`以此角色新增关系`、底栏 `关系列表（{N} 条）`、自连红字与删除确认 `C-40`；世界词条 7 分类胶囊（≤4 字）、`核心铁律` 徽标、全库/筛选双空态与删除确认 `C-41`；时间线 `背景史`（3 字）与空态/删除 `C-42`；总纲冲突横幅 `保留我的编辑`/`加载最新` 与删除确认 `C-43`；角色别名 placeholder `C-44` |
| `TC-OPS-COPY-06` | `C-45 ~ C-51` | L2+L3 | 书架 `导入旧稿开书`、0 书辅链、Step 1 说明（按 v1.1.0 含 `UTF-16 / UTF-8 / GB18030`）、Step 2 短章/超长章预警与无标题兜底 `C-46` + 一键 `取消勾选疑似目录/感言短章` & `合并至上一章`（≤14 字）、底栏防烧 Token 必显安抚 `C-47`、禁用 Tooltip 与失败保留预览 `C-48`；`ExportModal` 双范围 3+2 卡片 `C-49`（0 章可导设定集）；单章导出 3 项 `C-50`（`w-48 whitespace-nowrap` 单行）；书架底部声明升级为 **`C-51`**（含 `TXT / Markdown / Word 及设定集备份`，0 书与有书均显） |
| `TC-OPS-COPY-07` | `C-52 ~ C-55` | L2+L3 | 空白新对话拦截与创建成功 Toast `C-52` + 多会话空态记忆共享安抚提示（UI §8.1）；重命名空值校验、流式禁删 Tooltip 与删除会话危险确认 **`C-53`**（**彻底无「右侧」方位词**，默认聚焦取消）；单章懒加载失败 Error 卡 `C-54`；`<1280px` Diff 双栏禁用 Tooltip `C-55` |

### 5.3 7 项增量本地隐私事件 + 2 项扩展事件核验表（共 17 项白名单）

| 用例 ID | 事件名 | 类型 | 层级 | 必传脱敏字段与零隐私泄露断言 |
| --- | --- | :---: | :---: | --- |
| `TC-OPS-EVT-01` | `context_v2_assembled` | v1.2 新增 #1 | L1 | 触发 V2 装配；核验仅含 `token_budget`, `token_estimate`, `dropped_count`, `lore_hits`, `char_count`, `author_notes_kept`；严禁含正文/便签/世界观原文 |
| `TC-OPS-EVT-02` | `word_count_drop_guarded` | v1.2 新增 #2 | L1+L2 | 触发 >40% 突降拦截；核验含 `source`, `original_chars`, `new_chars`, `drop_ratio_pct`, `forced`；严禁含章节标题或正文 |
| `TC-OPS-EVT-03` | `revision_diff_decided` | v1.2 新增 #3 | L1+L2 | 分别执行应用、拒绝、回滚、冲突；核验含 `action`, `scope`, `source_engine`, `total_hunks`, `accepted_hunks`；严禁含 Diff 文本 |
| `TC-OPS-EVT-04` | `foreshadow_sync_resolved` | v1.2 新增 #4 | L1+L2 | 自动推进及人工确认/关联/转化/忽略；核验含 `action`, `to_status`；严禁含伏笔标题/正文线索原文 |
| `TC-OPS-EVT-05` | `txt_import_previewed` & `txt_import_committed` | v1.2 新增 #5,#6 | L1+L2 | 预览与提交入库；核验含 `encoding`, `total_chars`, `volume_count`, `chapter_count`/`included_chapters`, `skipped_chapters`, `warning_count`, `used_fallback_split`, `ok`, `error_code?`；严禁含书名/文件名/章节名/本机绝对路径 |
| `TC-OPS-EVT-06` | `conversation_action` | v1.2 新增 #7 | L1+L2 | 会话创建/切换/重命名/删除；核验含 `action` (`created\|switched\|renamed\|deleted`), `message_count?`；严禁含会话标题或对话原文 |
| `TC-OPS-EVT-07` | `export_completed` & `security_guard_triggered`（扩展） + 零外传审计 | v1.1 扩展 (2) + 隐私红线 | L1+L2+L3 | 核验 `export_completed` 新增 `scope='bible'`, `format='docx'\|'json'`, `channel='web'\|'mcp'`；`security_guard_triggered` 新增 `guard='export_path'\|'import_chapter_limit'\|'segment_ambiguous'`；浏览器 Network 抓包证实全站事件 **0 外部遥测请求**、仅本地 `console.debug` 环形缓冲与本机结构化日志、**零 API Key / 绝对路径 / 书名 / 正文泄露** |

### 5.4 Stage 6 运营、文案与上线七大准入项核验映射表

| 准入编号 | Stage 6 准入项（OPS §8） | 对应执行用例与核验手段 | 准入红线 |
| :---: | --- | --- | --- |
| `TC-OPS-S6-01` | 1. 27 项错误码人话映射零漂移 | `TC-OPS-ERR-01 ~ 15` + 静态只读核对 `writer-agent-api.ts` | 13+14 键名 100% 精确匹配，零 `/api/... failed:` 与堆栈 |
| `TC-OPS-S6-02` | 2. 红绿 Diff 与 0-Token 热点文案布局实测 | `TC-OPS-COPY-01 ~ 03` + `SHOT-V12-01 ~ 04`（1440/1024） | 按钮字数达标、6500ms 撤销 Toast、突降/冲突/锁章横幅零挤压 |
| `TC-OPS-S6-03` | 3. 伏笔/关系/卷纲/词条/时间线/大纲文案与防误删 | `TC-OPS-COPY-04 ~ 05` + `SHOT-V12-05 ~ 10`（1440/1024） | 无跨页死胡同、所有危险弹窗默认聚焦【取消】 |
| `TC-OPS-S6-04` | 4. 老书 `.txt` 导入与 DOCX/设定集导出闭环 | `TC-OPS-COPY-06` + `TC-B05-01 ~ 06` + `SHOT-V12-11 ~ 13` | 书架 `C-51`、导入 `C-47`/`C-46`、0 请求预检、0 章可导设定集、单章 3 项单行 |
| `TC-OPS-S6-05` | 5. 多会话与百章懒加载/M2-5 文案实测 | `TC-OPS-COPY-07` + `TC-M25-01 ~ 07` + `SHOT-V12-14 ~ 16` | `C-53` 去「右侧」、空白不建空壳、3 层 `Esc`、3-Toast 8px 堆叠 |
| `TC-OPS-S6-06` | 6. 17 项本地隐私事件与零外传核验 | `TC-OPS-EVT-01 ~ 07` + 只读审计 `emitLocalEvent` 与日志调用 | 零书名/正文/角色名/词条原文/Key/绝对路径、零外部上报 |
| `TC-OPS-S6-07` | 7. 6 项新增护栏与 `_migrate_v5` 升级回滚就绪度 | `TC-B04-04`、`TC-PERF-05`、`TC-B05-06`、`TC-MIG-01 ~ 04` | 6 项护栏全部默认生效、老库升级零报错且 `revisions` 默认 `applied`、Release Notes 含备份提示 |

---

## 6. 专项四：Stage 5 Orca 内置浏览器双视口 E2E 与 `V-10 ~ V-18` 截图取证清单

> **统一执行环境**：真实 FastAPI（`127.0.0.1:8000`）+ Next.js（`127.0.0.1:3000`）联调环境；严禁 Mock 后端响应。每个 E2E 用例均强制执行通用页面健康断言：**`document.documentElement.scrollWidth <= window.innerWidth`（零横向溢出）**、**Console 0 Error**、**Network 0 5xx**、**WCAG AA 对比度达标**（无已废弃 `#A8A29E`/`#C7BFAF` 可读文字）。

### 6.1 `UI-08 ~ UI-14` 全链路双视口 E2E 测试矩阵（`TC-E2E-*`）

| 用例 ID | 对应 UI / V / AC | 视口 | 覆盖维度（四态/防抖/超长输入/溢出）与实测步骤 | 强制断言 |
| --- | --- | :---: | --- | --- |
| `TC-E2E-01` | UI-08 / V-10 / AC-12,13,15 | 1440 / 1024 | 写作页执行「去 AI 味体检」→ 点第 4 段热点观察滚屏与 2.5s 脉冲高亮 → 划词核验仅 2 主按钮 → 触发精修打开 Diff 抽屉：核验未改段默认折叠、`展开 N 段未改正文`、顶栏【上一处/下一处】与【全部采纳/全部保留】→ 逐段选 1 拒 1 → 连续快速双击【应用所选改动到正文】防抖 → 6.5s 内点 Toast【撤销回滚】→ 切至 `locked` 章复查 Diff 面板 | 热点滚屏居中且 2.5s 自动清高亮；Diff 红绿配色消耗 `--diff-add-*`/`--diff-del-*` 温润清晰；快速连点仅发 1 次 apply 不重放；`locked` 章显紫锁横幅 `C-31` 且应用禁用；1024px 窄屏无横向溢出与按钮挤压 |
| `TC-E2E-02` | UI-08 / V-10 / AC-11,12 | 1440 / 1024 | 触发 >40% 字数突降候选稿打开 Diff 面板确认应用放行；应用后手改正文 10 字保存再点回滚；另测生成候选稿后手改正文触发 `apply` 冲突 | 突降横幅 `C-30` 清晰且点击应用透传 `forceOverwrite=True` 成功写回；回滚冲突弹危险确认框（默认聚焦【取消】）；应用冲突显横幅 `C-32`（【整章替换】走 `useConfirmDanger`） |
| `TC-E2E-03` | UI-08 / V-11 / AC-14 | 1440 / 1024 | 进入「修订记录」页（35 条跨章修订）：测空态/Loading 骨架/断网 Error 重试 → 切章节下拉与 5 态筛选胶囊 → 点「加载更多修订」→ 点【查看完整 Diff】→ 对普通章点【恢复此版本】核验默认聚焦取消 → 对 `locked` 章核验禁用 Tooltip | 5 态胶囊对齐零溢出；完整加载 35 条；卡片无裸 ISO 时间与长 UUID；普通章恢复走危险确认，`locked` 章按钮禁用带 `C-34` Tooltip |
| `TC-E2E-04` | UI-09 / V-12 / AC-16,17 | 1440 / 1024 | 目录树验证「新章」继承当前卷 → 拖拽章节跨卷观察 `ring-2 ring-accent/45` 高亮 → 使用键盘 Tab + `⋯` 菜单「移至分卷…」归卷（含超长卷名 30 字截断 + `locked` 章归卷保锁标）→ 切至「写作 → 卷纲」Tab 测有卷自动定位、下拉切卷、新建分卷、未分卷提示与 0 卷空态 | 双路径（拖拽+菜单）跨卷归属刷新一致；`locked` 章归卷后仍只读；「卷纲」Tab 零跨页死胡同提示，0 卷空态直达【新建第一卷】 |
| `TC-E2E-05` | UI-10 / V-13 / AC-07,18 | 1440 / 1024 | 「设定 → 伏笔看板」：测 Loading 3 列骨架 / 0 伏笔空态 / 断网 Error 重试（严禁伪空态）→ 核验顶部「待确认线索」疑似回收 3 按钮与新线索 3 按钮 → 核验逾期伏笔在列内置顶并显 `[已逾期]` 徽标 → 新建/编辑长标题（120 字）6 态移列 → 模拟 AI MCP 写入无刷同步 → 点删除验证默认聚焦取消 | 疑似回收 3 按钮层级分明、窄屏整组折行不破版；逾期置顶红标清晰；详情抽屉未保存切换有拦截；删除弹窗标题超 24 字优雅截断且默认聚焦【取消】 |
| `TC-E2E-06` | UI-11 / V-14 / AC-19 | 1440 / 1024 | 「设定 → 关系图谱」：测 <2 角色禁用态 → 滚轮缩放（40%~220%）/空白拖拽/点【重置视图】→ 单击靠近画布右下角的节点核验速览浮卡自动反向避让不溢出 → 点【编辑角色卡】直达抽屉 → 打开【+ 新增关系】测自连拦截、11 项网文预设胶囊、连点提交防抖 → 展开底部「关系列表」编辑与删除 | 顶栏在 1024px 不折行挤压；速览卡不裁切；自连红字禁提；底栏列表键盘可达，删除走 `useConfirmDanger` 默认聚焦取消 |
| `TC-E2E-07` | UI-12 / V-15 / AC-09,20 | 1440 / 1024 | 设定目录核验 8 分组顺序 → 世界词条测 7 分类筛选/2 字搜索/空态与筛选无结果双空态/核心铁律星标/超长 80 字词条名折行/删除 → 时间线测垂直轴对齐、`背景史` 徽标与 CRUD → `BookOutlineEditor` 测脏态拦截、删除确认与 `isDirty=true` 时 AI 外部更新冲突条 → `CharacterEditDrawer` 别名框输入 `林小栖，雾港幽灵, 07号` 保存刷新 | 词条与时间线四态齐全且对齐工整；总纲冲突条【保留我的编辑】不丢草稿；角色卡中英文逗号零吞字 |
| `TC-E2E-08` | UI-13 / V-16 / AC-21~23 | 1440 / 1024 | 书架核验【导入旧稿开书】与底部 `C-51`（0 书 & 有书态）→ 导入弹窗测非法 `.pdf` & `>10MB` 0 请求红条 → 上传含短章/超长章/对话陷阱的 `.txt` → 核验 `C-47` 安抚条 → 点【取消勾选疑似目录/感言短章】与行内【合并至上一章】→ 连点提交防抖 & 模拟提交失败保留勾选列表 → 切 `ExportModal` 测正文 3 格式（0 章禁下）与设定集 2 格式（0 章可下）→ 测编辑器单章导出 3 项单行 | 导入两步流畅、失败不丢勾选结果、提交中禁 `Esc`/遮罩关闭；`ExportModal` 切换自然；单章导出 3 项 `w-48 whitespace-nowrap` 零折行 |
| `TC-E2E-09` | UI-14 / V-17 / AC-24,25 | 1440 / 1024 | 双栏对话栏（430px / 1024px 窄屏）测多会话下拉不挤压顶栏 → 空白会话点【+ 新对话】防空壳 → 发消息自动命名 → 建新对话核验 `S-07` 记忆共享安抚提示 → 长标题（60 字）内联重命名 `truncate` + `title` 全显 → 流式输出中禁删 & 切会话先 abort → 删除核验 `C-53`（无「右侧」）→ 百章项目切未缓存章测 5 行骨架屏 & 断网 `C-54` 重试卡 | 顶栏与会话胶囊分层无截断挤爆；流式安全中断；切章零上一章正文残影、断网纸面 Error 卡可重试 |
| `TC-E2E-10` | UI-14 / V-18 / AC-27,29,30 | 1440 / 1024 | （1）构造「抽屉 → 弹窗 → 危险确认框」三层叠加连按 3 次 `Esc`；（2）写作页「章纲」Tab 从 Ch1 切至 Ch2 录帧验证无旧纲闪烁；（3）1 秒内连续触发 3 条 Toast（含带【撤销回滚】Action 条） | 3 次 `Esc` 严格 LIFO 逐层关闭零穿透；章纲切章瞬间清空进入 Loading；3 条 Toast `gap-2`（8px）垂直清晰堆叠零重叠 |

### 6.2 `V-10 ~ V-18` 必拍双视口截图取证清单（`SHOT-V12-*`）

> **文件落盘规范**：Stage 5 集成测试截图统一存入 `<artifact_dir>/screenshots/v1.2/`，严格按下方文件名命名以便 Stage 6 UI/OPS 逐帧复核。

| 截图 ID | 对应 V 项 | 对应 UI / AC | 视口 | 必拍文件名规范 | 截图关键取证内容（缺一重拍） |
| :---: | :---: | --- | :---: | --- | --- |
| `SHOT-V12-01` | **V-10** | UI-08 / AC-15 | `1440×900` | `v10-1440-editor-2layer-highlight.png` | 工具栏「去 AI 味体检」+「待审修订」角标 + 精简 2 按钮划词浮条 + 第 N 段 2.5s 暖陶土脉冲高亮 |
| `SHOT-V12-02` | **V-10** | UI-08 / AC-11~13 | `1440×900` | `v10-1440-diff-panel-hunks-toast.png` | 红绿 Diff 抽屉（折叠未改段 + 顶栏上一处/下一处/全部采纳/全部保留 + 突降/锁章横幅 + 应用后带【撤销回滚】Toast） |
| `SHOT-V12-03` | **V-10** | UI-08 / AC-12,13 | `1024×768` | `v10-1024-diff-panel-rollback-confirm.png` | 1024 窄屏 Diff 行内对比零横向溢出 + 回滚人工新改冲突确认框（清晰可见【取消】默认 Focus Ring） |
| `SHOT-V12-04` | **V-11** | UI-08 / AC-14 | `1440×900` & `1024×768` | `v11-1440-revisions-page.png`<br>`v11-1024-revisions-page.png` | 独立修订记录页：按章下拉 + 5 态胶囊 + 红绿 Diff 预览 + 「加载更多修订（已加载 X / 共 35）」+ 锁章禁恢复态 |
| `SHOT-V12-05` | **V-12** | UI-09 / AC-16,17 | `1440×900` | `v12-1440-volume-tab-and-tree-menu.png` | 目录树「移至分卷…」菜单 + 写作页「卷纲」Tab 顶栏选卷下拉与【+ 新建分卷】 |
| `SHOT-V12-06` | **V-12** | UI-09 / AC-17 | `1024×768` | `v12-1024-volume-tab-empty.png` | 1024 窄屏 0 卷空态卡片 + 【新建第一卷】（证实无跨页死胡同提示） |
| `SHOT-V12-07` | **V-13** | UI-10 / AC-07,18 | `1440×900` | `v13-1440-foreshadow-board-pending-overdue.png` | 伏笔看板：顶部疑似回收【确认回收】【仅记为阶段推进】【忽略】3 按钮 + 逾期卡片置顶 `[已逾期]` 徽标 + 右侧详情编辑抽屉 |
| `SHOT-V12-08` | **V-13** | UI-10 / AC-07,18 | `1024×768` | `v13-1024-foreshadow-board-narrow.png` | 1024 窄屏伏笔看板 3 按钮折行规整、零溢出 + 删除危险弹窗默认聚焦【取消】 |
| `SHOT-V12-09` | **V-14** | UI-11 / AC-19 | `1440×900` | `v14-1440-relations-graph-popover-modal.png` | 关系图谱顶栏缩放工具组 + 单击节点速览浮卡 + 新增关系弹窗（11 项网文预设 & 自连红字） |
| `SHOT-V12-10` | **V-14** | UI-11 / AC-19 | `1024×768` | `v14-1024-relations-graph-list.png` | 1024 窄屏顶栏不折行挤压 + 底部展开「关系列表」无遮挡 |
| `SHOT-V12-11` | **V-15** | UI-12 / AC-09,20 | `1440×900` | `v15-1440-lore-timeline-panels.png` | 设定目录 8 分组 + 世界词条（7 分类胶囊 & 核心铁律星标）与时间线（垂直轴对齐 & `背景史`） |
| `SHOT-V12-12` | **V-15** | UI-12 / AC-20 | `1024×768` | `v15-1024-outline-conflict-char-alias.png` | 1024 窄屏总纲外部 AI 冲突横幅 `C-43` + 角色卡别名框 `林小栖，雾港幽灵, 07号` 无吞逗号 |
| `SHOT-V12-13` | **V-16** | UI-13 / AC-23 | `1440×900` & `1024×768` | `v16-1440-bookshelf-import-wizard.png`<br>`v16-1024-import-wizard-step2.png` | 书架【导入旧稿开书】+ 底部 `C-51` + 导入预览 Step 2（一键取消勾选短章、行内【合并至上一章】、短/长章预警、`C-47` 不烧 Token 安抚条） |
| `SHOT-V12-14` | **V-16** | UI-13 / AC-21,22 | `1440×900` | `v16-1440-export-modal-and-chapter-menu.png` | `ExportModal` 正文（TXT/MD/DOCX）与设定集（MD/JSON）双范围 + 单章导出 3 项单行无折行 |
| `SHOT-V12-15` | **V-17** | UI-14 / AC-24,25 | `1440×900` & `1024×768` | `v17-1440-multichat-skeleton.png`<br>`v17-1024-multichat-delete-confirm.png` | 左侧对话栏多会话下拉 + 空态记忆共享安抚提示 + 删除确认 `C-53`（无「右侧」）+ 切章正文 5 行骨架屏 |
| `SHOT-V12-16` | **V-18** | UI-14 / AC-27,30 | `1440×900` | `v18-1440-esc-stack-and-toast-stack.png` | 三层叠加按 `Esc` 后剩余两层取证 + 右上角 3 条 Toast 8px 垂直间距清晰堆叠零重叠 |

---

## 7. 测试左移跨文档审计结论与统计总览

### 7.1 用例与取证统计总览

| 模块 / 专项 | 用例编号前缀 | 用例数 | 覆盖基线范围 | 覆盖核验 |
| --- | --- | :---: | --- | :---: |
| **第 2 节：AC-01 ~ AC-32 全量追溯矩阵** | `TC-V12-AC01-*` ~ `TC-V12-AC32-*` | **53** | PRD `AC-01 ~ AC-32`（32/32，0 遗漏） | ✅ 100% |
| **第 3 节：专项一 B-01 ~ B-05 破坏性测试** | `TC-B01-*` ~ `TC-B05-*` | **26** | B-01(5) / B-02(5) / B-03(4) / B-04(6) / B-05(6) | ✅ 100% |
| **第 4 节：专项二 性能 / 老库迁移 / M2-5** | `TC-PERF-*` / `TC-MIG-*` / `TC-M25-*` | **17** | 性能压测(6) + `_migrate_v5`(4) + M2-5 `T-01~T-07`(7) | ✅ 100% |
| **第 5 节：专项三 OPS 运营与准入核验** | `TC-OPS-ERR/COPY/EVT/S6-*` | **36** | 27 错误码(15) + `C-26~C-55`(7) + 7+2 事件(7) + Stage 6 七大准入(7) | ✅ 100% |
| **第 6 节：专项四 双视口 E2E 矩阵** | `TC-E2E-01` ~ `TC-E2E-10` | **10** | `UI-08 ~ UI-14` & `V-10 ~ V-18`（`1440×900` & `1024×768`） | ✅ 100% |
| **用例总计** | — | **142** | 全量覆盖 L1 / L2 / L3 与正/反/边界场景 | ✅ 100% |
| **第 6.2 节：双视口必拍截图取证** | `SHOT-V12-01` ~ `SHOT-V12-16` | **16 组（19 张 PNG）** | `V-10 ~ V-18`（9/9 项全覆盖双视口） | ✅ 100% |

### 7.2 测试左移文档审计与待裁定清单（共发现 6 项跨文档细微漂移/边缘防坑点，无架构阻断冲突）

经逐行交叉比对全部 5 份终版基准书（PRD `v1.1.0`、DESIGN `v1.2.0`、UI `v1.1.0`、OPS `v1.0.0`、ARCH RFC `v1.1.0`），核心数据模型、27 项错误码键名与 4 路 Worktree 文件白名单 **0 阻断冲突**；同时发现以下 **6 项跨文档残余漂移或接口边缘防坑点**（多源于 OPS `v1.0.0` 尚未同步 PRD/UI/RFC `v1.1.0` 的 B-01 ~ B-05 增量修订），已在本矩阵按从严口径锁定测试断言，提请 PMO 与 DEV（WT-1 ~ WT-4）开发前对齐确认：

| 审计编号 | 涉及文档与定位 | 跨文档差异 / 边缘歧义描述 | QA 左移裁定与 DEV 防坑建议 |
| :---: | --- | --- | --- |
| **AUD-01** | PRD §3.1 L141 & §6.1 L418、OPS §6.1 L168 vs PRD §3.1 L118 / AC-04 / RFC §2.5 | `world_iron_rules` 硬帽在 PRD 主表/AC-04/RFC §2.5 已更新为 **`≤ 800 tokens`**，但 PRD 异常分支（L141）、评审清单（L418）与 OPS §6.1（L168）仍残留旧值 `900 tokens` | **已按 PMO 口径锁死 `≤ 800 tokens`**（WT-1 编码与 L1 断言严格按 `≤ 800 tokens` 验收）；建议顺手同步修正三处残余文字 |
| **AUD-02** | OPS `v1.0.0`（`C-37`/`C-45`/`C-46`、`foreshadow_sync_resolved`）vs PRD/UI/RFC `v1.1.0` | OPS `v1.0.0` 滞后于 B-03/B-05 增量修订：① `C-45` 与错误码描述仅写 `UTF-8 / GB18030` 未含 `UTF-16`；② `C-37` 未收录伏笔疑似回收 3 动作（`确认回收`/`仅记为阶段推进`/`忽略`）与 `[已逾期]` 徽标，且 `foreshadow_sync_resolved.action` 枚举（`auto_synced\|link\|promote\|ignore`）缺 `confirm_resolve`/`mark_advancing`；③ `C-46` 仍写旧词 `仅剔除预警章` 而 UI/PRD 已定稿 `取消勾选疑似目录/感言短章` + `合并至上一章` | **以 PRD/UI/RFC `v1.1.0` 增量定稿为准**（本矩阵已按最新文案与枚举验收）；建议 OPS 补齐 `foreshadow_sync_resolved` 的 `confirm_resolve`/`mark_advancing` 枚举并在 Stage 6 验收时以 `v1.1.0` 增量为准 |
| **AUD-03** | OPS §3.2 `REVISION_CONFLICT` & `C-32` vs RFC §3.2 C（L235/L237）& UI §2.2（L110） | 同一错误码 `409 REVISION_CONFLICT` 在 **`POST /apply`** 与 **`POST /rollback`** 具有**不同前端交互分支**：`apply` 冲突弹 Diff 横幅 `C-32`（查看对比复制/整章替换），而 `rollback` 冲突须弹危险确认框（`应用该修订后你又手动修改过正文，回滚将覆盖这些新改动，确认回滚？`，默认聚焦【取消】，确认后传 `force=True`） | **WT-3 必须按调用接口分流处理 `409 REVISION_CONFLICT`**，严禁在回滚冲突时复用 `C-32` 应用横幅或静默覆盖；本矩阵 `TC-OPS-ERR-05` 与 `TC-B04-05` 已双向锁定 |
| **AUD-04** | PRD §3.2 L170 / AC-11（`force_overwrite`）vs RFC §3.2 C L235（`forceOverwrite`） | REST `POST /revisions/{rid}/apply` 在 RFC 契约为 camelCase `forceOverwrite`，而 PRD 正文与 MCP `save_chapter_draft` 写法为 snake_case `force_overwrite` | **WT-1/WT-2 Pydantic Schema 须同时接受 `forceOverwrite`（主字段）并兼容 `force_overwrite` alias**，WT-3 前端按 RFC 透传 `forceOverwrite: true`，杜绝联调时参数被忽略导致死循环 409 |
| **AUD-05** | PRD AC-25 / RFC §4（`< 2 KB`）vs RFC §3.4 L263（`< 512 B`） | 轻量 SSE `workspace_update` 单帧载荷上限在 RFC §3.4 为 `< 512 B`，在 AC-25 与 RFC §4 为 `< 2 KB` | **从严双门槛验收**：典型单帧（常规中文标题）按 **`< 512 B`** 断言（`TC-PERF-03`），极端长 `targetTitle` 截断/兜底按 **`< 2 KB`** 断言，同时满足两处基线 |
| **AUD-06** | PRD §4.2 L337（`anchor_text ≥ 4 字符`）vs PRD AC-10 / B-04（短对话 `「嗯。」` 仅 2 字符）& `S-03/S-05/S-07` 编号复用 | ① 若校验器对所有场景硬拦 `len(anchor_text) < 4`，会误杀 B-04 短对话「嗯。」联合定位；② PRD §7 的 `S-03/S-05/S-07` 编号与 RFC/UI 中引用的 `S-03`（DSH 活跃角色/当前卷优先）、`S-05`（11 项网文预设关系）、`S-07`（多会话记忆共享安抚提示）存在编号重排差异 | ① WT-1/WT-2 当传入 `paragraphIndex`（或联合 `contextBefore`/`contextAfter`）时放行 `< 4` 字符短对话锚点，仅纯 `anchor_text` 无消歧模式保留长度保护；② 编号复用无功能冲突，相关能力均已按实际功能项纳入本矩阵核验 |
