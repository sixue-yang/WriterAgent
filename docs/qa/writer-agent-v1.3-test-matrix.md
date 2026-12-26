# WriterAgent v1.3 测试左移正式测试用例矩阵与双主题×双视口截图取证清单

| 文档属性 | 内容 |
| --- | --- |
| **文档版本** | `v1.0.0`（Stage 3 测试左移正式定稿） |
| **创建日期** | 2026-12-26 |
| **责任人** | 测试工程师（QA） |
| **目标项目** | `C:\Project\WriterAgent`（主干基线：`main @ cc9a0d3` / `tag v1.2.0`） |
| **产品定位** | 作者个人的 AI 小说生成助手 · 三期 v1.3 收官期（本地隐私优先 · 现象级产品标准） |
| **头号验收命题** | 上传标杆原文一键双提炼 + 风格包×素材库双引擎联合修订（3 档力度 / 单一 `PlagiarismGuard` 防抄袭 / 归一化去 AI 味）端到端闭环 |

---

## 一、基准书溯源、PMO 统一裁定、测试分层策略与收官准出红线

### 1.1 上游 5 份终版基准书对照（100% 忠实追溯）

| 序号 | 基准书名称 | 路径 | 锁定版本 | 核心验收范围 |
| :---: | --- | --- | :---: | --- |
| 1 | PRD 产品需求文档 | `docs/prd/writer-agent-v1.3-prd.md` | `v1.1.0` | `M3-1 ~ M3-5`、`AC-01 ~ AC-32`、总编 `B-01 ~ B-05`、`Q1 ~ Q4`、`S-01 ~ S-04` |
| 2 | 设计系统规范 | `docs/design/DESIGN.md` | `v1.3.0` | Warm Paper + `.dark` Warm Ink 语义色板、`bg-btn-primary` 反色 Token、WCAG AA、Canvas/SVG 暗色契约 |
| 3 | UI 交互规格书 | `docs/design/writer-agent-v1.3-ui-spec.md` | `v1.1.0` | `UI-15 ~ UI-21`、30 视图暗色清理清单、文案长度约束、Stage 6 终验 `V-19 ~ V-27` |
| 4 | 运营与上线规范 | `docs/ops/writer-agent-v1.3-ops.md` | `v1.0.0` | 全站 34 项错误码（v1.3 新增 7 项）、`C-56 ~ C-85`、9 项增量隐私事件（全站 26 项）、Stage 6 八大准入项 |
| 5 | 架构技术方案 RFC | `docs/arch/writer-agent-v1.3-rfc.md` | `v1.1.0` | `_migrate_v6` / `_migrate_v2`、7 项锁死 ADR、REST/MCP 契约、4 路零重叠 Worktree（WT-1~WT-4） |

### 1.2 PMO 统一对齐强制裁定（全阶段唯一验收口径）

1. **`skill_refs/*.md` 与 `context_blocks.py` 截断上限**：全部 27 份 `skill_refs/*.md` 顶部「必守铁律短卡」按 **`≤ 500 字`**、`context_blocks.py` `load_phase_refs` 按 **`max_chars=600`** 验收（忽略 `PRD §2.1` 概览表残留的 `≤900/1200` 旧注）。
2. **全站 34 项错误码唯一键名**：沿用 v1.1（13 项）+ v1.2（14 项）共 27 项 + v1.3 新增 7 项（`SOURCE_TEXT_TOO_SHORT`、`EXTRACT_PREVIEW_EXPIRED`、`MATERIAL_INVALID_CATEGORY`、`WRITING_PARAMS_INVALID`、`CHAPTER_TOO_SHORT_FOR_REVIEW`、`EDITOR_REVIEW_ANNOTATION_NOT_FOUND`、`FEATURE_DISABLED`）+ 3 项前端通用兜底，严格按 `ARCH RFC §3.1` 键名逐字断言。
3. **单一 `PlagiarismGuard` 防抄袭闭环**：`StyleService.scan_text` 必须复用 `PlagiarismGuard`（默认 `12` 字，可配 `8..20`），彻底废除旧 10 字孤立逻辑；`<40` 字短段豁免 8-gram 重叠率；本书自有角色/别名/地名/词条与高频四字成语免误杀；`level="high"` Hunk 默认未勾选且排除出【全部采纳】。
4. **双主题视觉与隐私底线**：色值真相源以 `DESIGN.md v1.3.0` 为准（主按钮 `bg-btn-primary` 对比度 Light ~17:1 / Dark ~15.8:1 ≥ 15:1）；本地统计与日志 0 云端外发、0 正文/书名/Key 明文，`record_stats=False` 严防旧稿导入与示例书虚增当日码字量。

### 1.3 L1 / L2 / L3 测试分层策略

| 层级 | 执行范围与载体 | 覆盖重点 | 门禁要求 |
| :---: | --- | --- | --- |
| **L1 单元与静态门禁** | `uv run pytest`（默认 + `WRITER_AGENT_LLM_MODE=stub` 双模式）、前端单测、`tsc --noEmit`、`npm --prefix apps/web run lint`、`npm --prefix apps/web run build`、27 份 `skill_refs` 静态扫描脚本 | 算法正确性（归一化计分、10 条 AI 腔、`PlagiarismGuard`、6↔16 映射、权重与封顶）、`_migrate_v6`/`_migrate_v2`、P1 `<=180t` 预算、MCP 契约、ESLint 0 Error | 100% PASS，0 Error，0 跳错 |
| **L2 集成与破坏性探针** | FastAPI `TestClient` / 真实本地服务 `127.0.0.1:8000` + SQLite 三库升级验证 + 安全/性能/并发/IDOR/锁章探针 | M3-1~M3-5 端到端接口闭环、总编 `B-01~B-05` 破坏性注入、34 项错误码、9 项增量隐私事件落库脱敏、百章性能（`<120KB`/`<300ms`）、`PlagiarismGuard <30ms` | 100% PASS，P0/P1 缺陷 = 0 |
| **L3 浏览器双主题×双视口 E2E** | Orca 内置浏览器（`127.0.0.1:3000` + `127.0.0.1:8000`），`浅色暖纸 + 夜间墨纸` × `1440×900 + 1024×768` | `UI-15 ~ UI-21` 全交互闭环、`V-19 ~ V-27` 必拍截图、首屏零白闪、30 视图零亮白残块、WCAG AA、`≤1024px` 抽屉与正文宽 `≥640px`、零横向溢出、Console 0 Error、Network 0 外部请求 | 全部截图取证 PASS，0 阻塞视觉/交互缺陷 |

### 1.4 v1.3 收官准出红线（一票否决项）

- **缺陷零容忍**：遗留 `P0 = 0`、`P1 = 0`；`AC-01 ~ AC-32` 达成率 **32/32 (100%)**；`B-01 ~ B-05` 达成率 **5/5 (100%)**。
- **数据与安全红线**：v1.2 老库 `_migrate_v6`/`_migrate_v2` 损坏 = 0；高危照搬（≥12 字）静默放行 = 0；`locked` 定稿章覆写 = 0；跨项目 IDOR 越权 = 0；外部遥测请求与统计表敏感明文 = 0。
- **构建与体验红线**：`pytest` 双模式 + 前端单测 + `tsc` + `lint` (0 Error) + `build` 全绿；100 章首屏 `<120 KB / <300ms`；双主题×双视口零白闪、零横向溢出、Console 0 Error。

---

## 二、`AC-01 ~ AC-32` 全量追溯与正/反/边界用例矩阵

> 全量覆盖 `PRD v1.1.0` `AC-01 ~ AC-32`（32/32，每项含正向核心路径与反向/边界断言，共计 68 条核心追溯用例）。

| 用例 ID | 对应 AC | 模块 | 层级 | 场景类型 | 测试步骤与前置输入 | 预期断言结果 |
| --- | :---: | :---: | :---: | :---: | --- | --- |
| `TC-V13-AC01-01` | AC-01 | M3-1 | L2 | 正向 | 分别上传 3000 字 UTF-8 `.md`、GB18030 `.txt`、UTF-16 `.txt` 及标准 `.docx` 至 `POST /api/materials/extract-from-source/preview` | 4 种格式均返回 `200`，零 `U+FFFD` 乱码，解析字数准确，`.docx` 仅抽取纯段落文本，系统临时目录无 UUID 临时文件残留 |
| `TC-V13-AC01-02` | AC-01 | M3-1 | L2/L3 | 反向/边界 | 分别提交 11MB `.txt`、`.exe` 伪装文件、80 字短文本及损坏二进制 `.docx` | 前端对 `>10MB` / 非法扩展名执行 0 请求预检拦截；后端流式分块拦截 11MB 返 `413 UPLOAD_TOO_LARGE`，`.exe` 返 `400 UPLOAD_INVALID_TYPE`，80 字返 `400 SOURCE_TEXT_TOO_SHORT`，坏文件返 `400 IMPORT_ENCODING_UNSUPPORTED` |
| `TC-V13-AC02-01` | AC-02 | M3-1 | L2/L3 | 正向 | 清空 API Key（离线），上传 3000 字标杆原文，勾选「风格包 + 素材库」，选 `mode="rule"` 预览，取消低质条后调用 `commit`（`autoBindToProject=true`） | 零报错预览并落库：`styles.db` 生成风格包，`materials.db` 生成 6 大标准类素材库（`source_mode="rule_extract"`），当前小说自动绑定风格包并激活该素材库 |
| `TC-V13-AC02-02` | AC-02 | M3-1 | L2 | 边界 | 预览生成后模拟 `previewId` 超 30 分钟过期或传入伪造 `previewId` 调用 `commit`；以及勾选 `extractStyle=false, extractMaterials=false` | 过期/不存在 `previewId` 返回 `404 EXTRACT_PREVIEW_EXPIRED`；未选任何提炼目标前端禁用提交且后端校验拒绝，不产生半成品脏数据 |
| `TC-V13-AC03-01` | AC-03 | M3-1 | L2 | 正向 | 配置有效 LLM 替身且 `llmDeepExtraction=true`，以 `mode="llm"` 提炼 5000 字样章（候选段 >40 段） | 规则初筛上限 40 段分批提炼；每条素材产出真实中文 `usage`、`painPoints`、`avoidAiWords`、去专名化 `<=80` 字微示例与质量分，零 `[stub-llm]` 占位符 |
| `TC-V13-AC03-02` | AC-03 | M3-1 | L2/L3 | 反向/降级 | ① 未配 Key 强点 `mode="llm"`；② 已配 Key 模拟 LLM 超时/单批异常 | ① 返 `400 LLM_NOT_CONFIGURED`，UI 展【去配置 API】与【改用 0-Token 快速提取】双按钮；② 返 `llmFallbackSuggested: true` 并保留规则预览与已上传原文不重传，一键切换 0-Token 续跑 |
| `TC-V13-AC04-01` | AC-04 | M3-1 | L1/L2 | 正向 | 项目绑定风格包「民国冷峻」，同时启用旧 16 子类库（含 `感官描写`/`动作描写`）与新 6 类库（含 `环境渲染`/`动作打斗`），调用 `POST /api/workflows/fusion-revision` | `RevisionService` 组装的 Prompt 同时包含风格包声音宪法/节奏目标/Top-2 范例，以及通过 6↔16 双向映射从新旧双库混合召回的素材（`感官描写` 与 `环境渲染` 均 0 漏查） |
| `TC-V13-AC04-02` | AC-04 | M3-1 | L2 | 降级 | ① 仅启用素材库无风格包；② 仅绑定风格包无素材库；调用融合修订 | 均平滑降级为单引擎正常产出 `pending` 候选稿不报错；`provenance.missingEngineHint` 准确返回温和提示并在溯源卡对应栏位展示 |
| `TC-V13-AC05-01` | AC-05 | M3-1 | L1/L2 | 正向 | 对同一含 AI 腔段落分别传 `polishIntensity="light" / "medium" / "deep"` 调用融合修订 | 前后端透传 `polishIntensity` 并落库 `revisions.polish_intensity` 与 `provenance.polishIntensity`；`deep` 档 Prompt 强制包含 5 条禁改红线；3 档均 100% 生成 `pending` 候选稿，绝不静默直写正文 |
| `TC-V13-AC05-02` | AC-05 | M3-1 | L2 | 反向/边界 | ① 传非法 `polishIntensity="extreme"`；② 在 `deep` 档下触发字数骤降 `>40%` 或对 `locked` 章应用 Diff | ① 返 `422 VALIDATION_ERROR`；② 严格执行 v1.2 Diff 护栏（附 `N-1`/`N+1` 只读语境、`>40%` 骤降保护、`before_snapshot` 6.5s 回滚、`locked` 章应用返 `409 CHAPTER_LOCKED`） |
| `TC-V13-AC06-01` | AC-06 | M3-1 | L2/L3 | 正向 | 展开双引擎产出的 `safe` 态 `pending` 修订稿红绿 Diff 面板，再展开 `medium` 态修订稿 Diff 面板 | `safe` 态溯源卡**默认折叠**为单行紧凑摘要（显示 `AI 味净度 前 → 后 (+差)` 与素材数），展开后可见消除 AI 腔、风格包名、命中素材分类/技法；`medium` 态自动展开 |
| `TC-V13-AC06-02` | AC-06 | M3-1 | L2/L3 | 边界 | 在 Diff 面板逐段采纳应用并点击 6.5s 撤销回滚；对 `locked` 章尝试应用/回滚 | 正常章写回正文并留存 `before_snapshot`，6.5s 撤销完整还原；`locked` 章应用/回滚均被 `409 CHAPTER_LOCKED` 拦截 |
| `TC-V13-AC07-01` | AC-07 | M3-1 | L1/L2 | 正向 | 构造修订稿连续照搬参考素材 14 字：① 开启 `plagiarismAutoRewrite=true`；② 关闭自动避重（或模拟复检仍命中 `level="high"`） | ① `PlagiarismGuard` 100% 检出并严格最多触发 1 次附重合黑名单的避重重写；② 仍高危时 Hunk 标 `plagiarismLevel="high"`，前端默认未勾选且排除出【全部采纳】，顶部红色告警高亮重合子串并附【一键避重重写】 |
| `TC-V13-AC07-02` | AC-07 | M3-1 | L1/L2 | 边界/防误报 | ① `<40` 字短句仅 4 字重合；② 正文含本书角色/词条名「雾港老灯塔」；③ 含常见四字成语；④ 调用 `POST /api/styles/scan` 检测 11 字 vs 12 字重合 | ①②③ 均判定 `safe` 零误报；④ `scan_text` 复用同一 `PlagiarismGuard`（默认 12 字阈值，11 字为 `medium`、12 字为 `high`，彻底废弃旧 10 字逻辑） |
| `TC-V13-AC08-01` | AC-08 | M3-1 | L1/L2 | 正向 | 构造 4000 字干净网文长章（仅含 2 处「不由得/忍不住」）与 500 字堆砌 5 处致命 AI 腔短章，调用 `POST /api/styles/scan` | 4000 字长章归一化得分 `>= 88`（`effectiveChars=4000`，误报率 0%）；500 字 AI 腔文本得分 `<= 55`；响应含 `scoringVersion="v1.3-per1k"`、`weightedDensityPer1k`、`tier`、`exempt` |
| `TC-V13-AC08-02` | AC-08 | M3-1 | L1 | 边界 | 构造 150 字极短文本（`<300` 字）与含每千字 `>=3` 次密集堆砌「不由得/忍不住」的长章 | 极短文本按 `effective_chars = max(300, non_ws)` 兜底不爆分；三级衔接词每千字 `<=1` 次 `exempt=true`，每千字 `>=3` 次取消豁免按密度告警 |
| `TC-V13-AC09-01` | AC-09 | M3-1 | L1/L2 | 正向 | 构造含高频「不是……而是……」（≥2/千字）、「眼神微冷」「嘴角勾起一抹弧度」及末段「他知道，命运的齿轮悄然转动」的章节执行 0-Token 扫描 | 全部精准命中并标记 `tier=1` 致命扣分；章末升华段标出「章末升华」热点，点击【定位正文】抽屉收起且 ProseMirror 2.5s 高亮无脏态 |
| `TC-V13-AC09-02` | AC-09 | M3-1 | L1 | 边界 | 构造通篇采用直角引号 `「」`/`『』` 与破折号 `——` 对白的 1500 字轻小说样章执行 `scan_text` | 对话占比与均句长准确识别（不再误判 0% 对话），连续 ≥3 句同构对白标签精准命中一级 AI 腔 |
| `TC-V13-AC10-01` | AC-10 | M3-2 | L2/L3 | 正向 | 书级设置 `targetWordsPerChapter=3000`、`povMode="third_limited"`、`povCharacterName="沈砚"`、`platformPacing="fanqie_fast"`、`goldenThreeChaptersGuard=true`；第 1 章不覆写，第 2 章覆写 `targetWordsPerChapter=4500`、`povMode="multi_pov"`、`povCharacterName="陆沉"` 并刷新 | 持久化生效；`GET /writing-params?chapterId=ch1` 继承 `3000/third_limited/沈砚`；`ch2` 返回 `4500/multi_pov/陆沉`；点击【恢复继承全书】传 `null` 还原 |
| `TC-V13-AC10-02` | AC-10 | M3-2 | L2 | 反向/边界 | 提交 `targetWordsPerChapter=499` / `15001`、`povMode="omniscient"`、`platformPacing="unknown"`、`customStyleNote` 201 字、`povCharacterName` 41 字 | 非法枚举返 `400 WRITING_PARAMS_INVALID`；数值或长度越界返 `422 VALIDATION_ERROR`，数据库不被污染 |
| `TC-V13-AC11-01` | AC-11 | M3-2 | L3 | 正向 | 第 1 章目标字数设为 3000 字，依次将正文编辑为 1500 字（50%）、2900 字（97%）、4200 字（140%） | 顶栏进度微条（`w-12 h-1.5`）实时更新 `1,500 / 3,000 字` 等数值与语义色（`<90%` 陶土/暖灰、`90%~120%` 绿、`>120%` 琥珀且进度条封顶 100% 不溢出），Hover `title` 展示完成度+POV+节奏 |
| `TC-V13-AC11-02` | AC-11 | M3-2 | L3 | 边界 | 在 `1024×768` 视口下打开长章节标题 + 目标字数进度微条 | 顶栏微标 `whitespace-nowrap tabular-nums` 不折行，不挤压状态胶囊、导出与保存按钮 |
| `TC-V13-AC12-01` | AC-12 | M3-2 | L1/L2 | 正向 | 配置完整参数后对第 1 章（黄金三章）与第 10 章分别调用 `build_context_blocks` / `get_writing_brief` 及 MCP `get_writing_params`/`update_writing_params` | `writing_params` 块以 `P1 (required=True)` 注入且 `est_tokens <= 180`；总预算 `<=6000t`，不挤占 `previous_tail`/`recent_summaries`；第 1~3 章自动含黄金三章强约束，第 10 章不含 |
| `TC-V13-AC12-02` | AC-12 | M3-2 | L1 | 边界 | 验证 `third_limited` 与 3 大平台节奏（`qidian_deep`/`fanqie_fast`/`jjwxc_emotion`）注入文案 | `writing_params` 明确含 `third_limited` 3 条防视角越界铁律及对应平台硬锚点，且 `dsh_runner.py` 同步注入生效 |
| `TC-V13-AC13-01` | AC-13 | M3-2 | L1 | 静态/正向 | 自动化脚本扫描 `apps/api/writer_agent_api/llm/skill_refs/` 全部 27 份 `.md` 与 `context_blocks.py` | ① 0 条残留 `project_drafts`/旧 9 阶段门/失效 `.md` 引用；② `context_blocks.py` `load_phase_refs` `max_chars=600`；③ 全部 27 份顶部「必守铁律短卡」均 `<= 500 字`，双路径（600 / 2400）100% 完整读入零腰斩 |
| `TC-V13-AC13-02` | AC-13 | M3-2 | L1/L2 | 兼容性 | 遍历全部 27 个原主题名调用 MCP `read_writing_guide(topic=...)` | 27/27 全部返回 `ok=True` 与非空指南内容，零 404 或键名断裂 |
| `TC-V13-AC14-01` | AC-14 | M3-3 | L2 | 正向 | 准备 `>=300` 字章节（项目含禁忌便签 `author_notes` + 活跃伏笔 + 角色死亡状态），调用 `POST /editor-review` 及 MCP `review_chapter_as_editor` | 审稿 Prompt 必注 `author_notes` + 本章活跃伏笔 + 前 `N-1` 状态；返回按 `25/30/25/20` 加权总分、四维分项、总评、`chapter_content_hash`、合法 1-based `paragraphIndex` 与 20 字 `targetExcerpt`；刷新后 `GET /editor-review` 完整读出 |
| `TC-V13-AC14-02` | AC-14 | M3-3 | L1/L2 | 边界/容错 | ① Mock LLM 检出 `critical` 级 OOC 但四维均分 85；② Mock LLM 返回越界 `paragraphIndex=999` 或带 Markdown 围栏的半畸形 JSON | ① 后端强制封顶 `overallScore <= 65`；② 健壮提取 JSON 并将 `paragraphIndex` 夹紧至 `[1, total_paragraphs]`，绝不抛 500 |
| `TC-V13-AC15-01` | AC-15 | M3-3 | L2/L3 | 正向 | 对未修改正文的审稿单第 3 段批注，依次点击【定位正文】与【按批注精修】，并在 Diff 采纳写回 | 【定位正文】自动收起抽屉，2.5s `Decoration.node` 脉冲高亮零脏态；【按批注精修】带 `N-1`/`N+1` 语境与 `actionableAdvice` 直通 M3-1 双引擎生成带溯源卡 Diff；写回后展示「正文已更新，点击重新审稿查看提分变化」提示 |
| `TC-V13-AC15-02` | AC-15 | M3-3 | L2/L3 | 反向/防错位 | ① 审稿后大幅修改正文删插段落使 `chapter_content_hash` 与第 3 段 `targetExcerpt` 失配，再点【按批注精修】；② 对 `locked` 章或不存在 `annotationId` 调用 | ① 后端拦截返 `409 REVISION_CONFLICT`，绝不错位改错段，前端显【重新审稿】引导；② `locked` 返 `409 CHAPTER_LOCKED`（前端按钮禁用带 `title`），越权/缺失返 `404 EDITOR_REVIEW_ANNOTATION_NOT_FOUND` |
| `TC-V13-AC16-01` | AC-16 | M3-3 | L2/L3 | 边界/三段门槛 | 分别对 80 字章、200 字短章、500 字选 `transition`/`volume_finale`/`book_finale` 标签章触发主编审稿 | ① 80 字返 `400 CHAPTER_TOO_SHORT_FOR_REVIEW`；② 200 字返 `200 reviewMode="quick_preview"`（不调 LLM，展 0-Token 快览 + 满 300 字提示）；③ 特殊章标签透传 Prompt 动态校准爽点与钩子标准 |
| `TC-V13-AC16-02` | AC-16 | M3-3 | L2/L3 | 反向/降级 | ① `>=300` 字章但未配 API Key；② 关闭 `editorReviewEnabled=false` 后触发 REST/MCP | ① 返 `400 LLM_NOT_CONFIGURED`，抽屉展【去配置 API】+ 0-Token 快览；② 返 `403 FEATURE_DISABLED`，Toast 与提示卡附【去功能开关】按钮直达设置页 |
| `TC-V13-AC17-01` | AC-17 | M3-4 | L3 | 正向 | 书架与工作室顶栏依次切换「浅色暖纸 / 夜间墨纸 / 跟随系统」，选定「夜间墨纸」后强刷页面（`F5`） | `localStorage['writeragent.theme']` 持久化；`<head>` 同步脚本在首绘前挂载 `html.dark`，**零白闪（0 FOUC）**；纸面 `#24201C`、侧栏 `#1F1C19`、画布 `#171513`、Diff/锁章/高亮/Canvas 关系图谱全切换为暗色语义色 |
| `TC-V13-AC17-02` | AC-17 | M3-4 | L1/L3 | 边界 | 手动往 `localStorage['writeragent.theme']` 写入非法值 `"neon"` 并刷新 | 静默回退至 `light`（浅色暖纸），不抛 Console Error |
| `TC-V13-AC18-01` | AC-18 | M3-4 | L3 | 正向 | 在浅色与暗色双主题下抽检书架、总览、写作纸面、Diff 面板、锁章横幅、主编审稿抽屉、关系图谱与统计页计算色值 | 正文与可交互文字对比度 `>= 4.5:1`、大标题与图标 `>= 3.0:1`、主按钮 `bg-btn-primary`（Light `#1C1917/#FFF` ~17:1；Dark `#F0EAE0/#171513` ~15.8:1 `>= 15:1`）、Diff 红绿 `>= 6.0:1` |
| `TC-V13-AC18-02` | AC-18 | M3-4 | L1/L3 | 静态审计 | 扫描 `apps/web/src` 全部 30 个视图文件与新建组件，并暗色巡检全部弹窗/抽屉 | 零遗留 `bg-ink text-white` 主按钮（白底白字缺陷=0），零大面积刺眼硬编码 `bg-white`/`bg-[#FBF9F5]`/`text-[#1C1917]` 亮块 |
| `TC-V13-AC19-01` | AC-19 | M3-4 | L3 | 正向 | 将浏览器视口调至 `1024×768` 与 `900×768` 进入写作页，打开【AI 搭档】左侧抽屉与【目录】抽屉，逐次按 `Esc` | 隐藏宽屏三态分段器，主纸面默认占满且宽度 `>= 640px`；抽屉以覆盖层滑出并接入 `handleGlobalModalEscape` LIFO 栈关闭；`scrollWidth <= innerWidth` 零横向溢出 |
| `TC-V13-AC19-02` | AC-19 | M3-4 | L3 | 回归 | 切回 `1440×900` 宽屏桌面 | 100% 保持既有「双栏 / 对话 / 画布」三态自由拖拽分栏布局不变 |
| `TC-V13-AC20-01` | AC-20 | M3-4 | L3 | 正向 | 未配置 API Key 且未就绪 `dsh` 时访问书架与工作台，检查默认可见 DOM 文本 | 书架副标题为「中文长篇 AI 共创工作台」；默认可见区 **0 处** `DeepSeek Harness`、`apps/dsh`、`npm install`、`uv run`、`.runtime/api`、`SQLite` |
| `TC-V13-AC20-02` | AC-20 | M3-4 | L3 | 正向 | 点击展开「如何获取 API Key？」与「环境排查详情（开发者）」，点击命令旁【复制】按钮 | 新手指引 3 步人话清晰（含 Ollama）；排查详情默认折叠，展开后每条命令一键复制成功并反馈「已复制」 |
| `TC-V13-AC21-01` | AC-21 | M3-4 | L2/L3 | 正向 | 空书架（0 作品）且未配 Key，点击【加载体验示例书】触发 `POST /api/projects/seed-demo` | 1 秒内创建《雾港回声（体验版）》（1 卷 3 章含 AI 味可测段 + 预置 `pending` Diff + 2 角色/1 关系/2 伏笔/2 词条）并直达工作台；免 Key 跑通 0-Token 体检定位、Diff 采纳与 TXT/MD/DOCX 导出 |
| `TC-V13-AC21-02` | AC-21 | M3-4 | L2 | 幂等/边界 | 已有用户作品时再次重复调用 `POST /api/projects/seed-demo` 2 次 | 每次生成独立 `project-<uuid>` 副本（重名自动追加序号），绝不覆盖或清空用户已有作品，不调 LLM，且写章 `record_stats=False` 不虚增当日码字量 |
| `TC-V13-AC22-01` | AC-22 | M3-5 | L2/L3 | 正向 | 在编辑器真实码字 500 字、应用 1 份 Diff（带 AI 味改善）、复用素材，打开「创作统计」页切换 7 日/30 日，检查 Network 与数据库 | 4 张概览卡 + SVG 柱状图 + 共创效能区准确渲染（浅/暗双主题清晰）；**外部网络请求数 = 0**；`writing_stats_daily` 与 `local_metric_events` 及后端日志零正文/书名/Key 明文 |
| `TC-V13-AC22-02` | AC-22 | M3-5 | L2/L3 | 危险确认 | 点击【清空本地统计记录】查看弹窗焦点，按回车测试，再点击【确认清空】 | 走 `useConfirmDanger` 默认聚焦【取消】（回车不清空）；确认清空后 `DELETE /api/stats/local` 仅清 2 张统计表，小说正文/设定/素材/风格 100% 完好 |
| `TC-V13-AC23-01` | AC-23 | M3-5 | L2/L3 | 正向 | 在设置页依次修改 `autoMemorySync=false`、`wordCountDropThresholdPct=30`、`plagiarismMaxConsecutiveChars=10`、`editorReviewEnabled=false` 保存 | 原子写入 `<runtime_root>/feature_flags.json`，**无需重启后端热生效**（写章不调度后台记忆、30% 字数突降拦截、10 字高危洗稿、审稿返 403），刷新页面状态保留 |
| `TC-V13-AC23-02` | AC-23 | M3-5 | L2 | 反向/边界 | 提交 `wordCountDropThresholdPct=19` 或 `71`、`plagiarismMaxConsecutiveChars=7` 或 `21` | 均返 `422 VALIDATION_ERROR`，原 `feature_flags.json` 不被破坏 |
| `TC-V13-AC24-01` | AC-24 | M3-5 | L1 | 正向 | 在 `C:\Project\WriterAgent` 非交互执行 `npm --prefix apps/web run lint` | 依托 `apps/web/eslint.config.mjs`（`FlatCompat`）直接运行结束，不弹交互向导，退出码 `0`（**0 Error**） |
| `TC-V13-AC25-01` | AC-25 | M3-5 | L3 | 正向 | 依次检查：① 含孤立节点的关系图谱与多会话首帧；② `ExportModal`；③ `1024×768` 下 `ForeshadowBoard` 待确认横幅 | ① 孤立节点无文字/边标签重叠，会话胶囊首帧即显示真实标题不闪「新对话」；② `ExportModal` 宽度 `500px`，`Markdown (.md)` 单行不折行；③ 伏笔「收起」按钮单行横向完整不竖排 |
| `TC-V13-AC26-01` | AC-26 | 全局 | L2 | 正向/幂等 | 取真实 v1.2 结构 `workspace.db` + `materials.db` + `styles.db`（含存量书/章/设定/素材），启动 v1.3 后端并重复重启 2 次 | `_migrate_v6` 与 `_migrate_v2` 幂等成功零报错，新增表与列就绪，存量数据 100% 完好可读可写 |
| `TC-V13-AC26-02` | AC-26 | 全局 | L2 | 级联清理 | 删除含主编审稿单与本地统计数据的章节及项目 | `delete_chapter` 同步清理 `chapter_editor_reviews`；`delete_project` 同步清理 `chapter_editor_reviews`、`writing_stats_daily`、`local_metric_events`，无孤儿脏行 |
| `TC-V13-AC27-01` | AC-27 | 全局 | L2 | 性能 | 构造 100 章 × 3000 字长篇项目，测量 `GET /api/workspace`、`build_context_blocks`（含 `writing_params`）、轻量 SSE、`PlagiarismGuard.check()` 与写章统计钩子 | `GET /api/workspace` `< 120 KB` 且 `< 300ms`；轻量 SSE `< 512 B`；`PlagiarismGuard < 30ms`；写章统计增量 `< 0.5ms` |
| `TC-V13-AC28-01` | AC-28 | 全局 | L2 | 安全探针 | 对 v1.3 全部新增/变更端点执行跨项目 IDOR（用项目 A 查/改项目 B 的参数、审稿批注、避重重写）、`locked` 章写回、上传 10MB 限额与危险弹窗焦点检查 | 跨项目越权均返 `404 RESOURCE_NOT_FOUND`（批注返 `404 EDITOR_REVIEW_ANNOTATION_NOT_FOUND`）；`locked` 写回均返 `409 CHAPTER_LOCKED`；上传流式限额与 UUID 清理完好；危险确认默认聚焦【取消】 |
| `TC-V13-AC29-01` | AC-29 | 全局 | L2/L3 | 正向 | 逐一触发 v1.3 新增 7 项错误码并检查 `writer-agent-api.ts` 映射结果与 UI 提示 | 7 项错误码键名与 `ARCH RFC §3.1`、`OPS §3.2` 100% 逐字一致，UI 呈现人话文案与行动按钮，零 `/api/... failed:` 或 Pydantic 原文透出 |
| `TC-V13-AC30-01` | AC-30 | 全局 | L1/L2 | 正向/反向 | 通过 MCP 分别调用 `get_writing_params`、`update_writing_params`、`review_chapter_as_editor`、`extract_materials_from_text`（传合法入参与非法枚举/越界值/<150字/>80条） | 合法入参返回完整结构化结果并落库；非法入参返回 `{ ok: False, code, error }`，绝不抛未捕获异常或污染数据库 |
| `TC-V13-AC31-01` | AC-31 | 全局 | L3 | E2E 门禁 | 在 Orca 内置浏览器按 `浅色暖纸 + 夜间墨纸` × `1440×900 + 1024×768` 完整走查并拍摄 `V-19 ~ V-27` 全部场景 | 全部页面零横向溢出、零重叠遮挡、零白闪、Console 0 Error、Network 0 非预期 5xx 且 0 外部遥测请求 |
| `TC-V13-AC32-01` | AC-32 | 全局 | L1 | 构建门禁 | 在集成 Worktree 执行全量 6 项构建与自动化测试命令（后端默认 `pytest` + `stub` `pytest` + 前端单测 + `tsc --noEmit` + `npm run lint` + `npm run build`） | 6/6 全部退出码 `0`，100% PASS，无失败无跳错 |

---

## 三、专项一：M3-1 风格×素材×防抄袭闭环 & 小说总编 `B-01 ~ B-05` 高危破坏性测试矩阵

### 3.1 M3-1 一键双提炼、双引擎联合修订、单一防洗稿与升级版去 AI 味深度用例（`TC-M31-*`）

| 用例 ID | 细分能力域 | 层级 | 破坏性 / 边界输入构造 | 强制断言结果 |
| --- | --- | :---: | --- | --- |
| `TC-M31-01` | 三编码与 `.docx` 安全抽取 | L2 | ① UTF-16 LE BOM `.txt`；② UTF-8-SIG `.md`；③ GB18030 生僻字 `.txt`；④ 含内嵌图片/页眉的 `.docx`；⑤ 恰好 `10 MB` vs `10 MB + 1 B` `.txt` | ①~④ 零乱码、`.docx` 仅抽 `doc.paragraphs` 忽略二进制对象、临时文件清理率 100%；`10 MB` 放行，`10 MB + 1 B` 流式拦截返 `413 UPLOAD_TOO_LARGE` |
| `TC-M31-02` | 质量门禁 `<45`、长度 `150` 与单次 `≤80` 限额 | L2 | ① 149 字 vs 150 字边界文本；② 含 3 条 `<15` 字短句与 4 条 AI 腔流水账（`qualityScore < 45`）的样章；③ `commit` 勾选 `80` 条 vs `81` 条；④ 传非法分类 `武侠杂谈` | 149 字返 `400 SOURCE_TEXT_TOO_SHORT`，150 字放行；`<45` 分条目默认 `isNoise=true, selected=false`；80 条入库成功，81 条返 `422 VALIDATION_ERROR`；非法分类返 `400 MATERIAL_INVALID_CATEGORY` |
| `TC-M31-03` | 提炼预览缓存 TTL 与驱逐防泄漏 | L1/L2 | 连续发起 25 次 `preview` 请求（超上限 20 条）；另将 1 条缓存时间戳拨过 30 分钟后调 `commit` | 内存预览缓存长度稳定 `<= 20`（LRU/FIFO 自动驱逐最早项）；过期/被驱逐 `previewId` 调 `commit` 返 `404 EXTRACT_PREVIEW_EXPIRED` |
| `TC-M31-04` | LLM 深度提炼去专名化与单条星标加权（P1） | L1/L2 | ① 样章含密集原书专名「叶孤城」「紫禁之巅」「天外飞仙」，走 `mode="llm"`；② 调 `PATCH /api/materials/items/{id}/star` 将某条素材标星后触发融合修订检索 | ① LLM 输出微示例 `<= 80` 字且剥离原书人名/地名/功法名，含有效 `usage`/`painPoints`/`avoidAiWords`；② 标星素材 `isStarred=true`，检索得分获得 `+8` 加权优先召回 |
| `TC-M31-05` | 单库缺失平滑降级与双引擎协同 | L2 | ① 有风格包 + 无素材库；② 无风格包 + 有素材库；③ 无风格包选 `deep` 档；④ 双库齐全选 `medium` 档 | ①②③ 均不报错，平滑产出 `pending` Diff 并在 `provenance.missingEngineHint` 给出温和提示；④ `provenance.styleProfile` 与 `provenance.usedMaterials` 均非空 |
| `TC-M31-06` | `POST .../rewrite-plagiarism` 一键避重重写全分支 | L2 | ① 正常对含 2 个 `high` Hunk 的 `pending` 修订稿调 `rewrite-plagiarism`（空 `hunkIds` 与指定单个 `hunkIds`）；② 对 `applied` 状态修订稿调用；③ 跨项目 IDOR 调用；④ `locked` 章调用；⑤ 未配 Key 调用 | ① 附重合黑名单针对高危 Hunk 重写并二次 `PlagiarismGuard` 复检，返回更新后 `{ revision, diff }`；② 返 `409 REVISION_INVALID_STATE`；③ 返 `404 RESOURCE_NOT_FOUND`；④ 返 `409 CHAPTER_LOCKED`；⑤ 返 `400 LLM_NOT_CONFIGURED` |
| `TC-M31-07` | 升级版 0-Token 10 条现代大模型一级 AI 腔全检出 | L1 | 分别构造 10 段独立测试文本，逐条精准触发 RFC §3.2 列出的全部 10 条一级 AI 腔规则（`这不仅仅是一次…更是一场`、`唇角微微上扬`/`嘴角勾起一抹`、`眼底闪过一抹`、`空气中弥漫着一种…的气息`、`仿佛在诉说着什么`、`一时间，整个…陷入了死一般的寂静`、`心中涌起一股难以言喻的`、连续 `>=3` 句同构对话标签、每千字 `>=2` 次 `喉结上下滚动`、章末 `命运的齿轮`/`一切才刚刚开始` 升华尾段） | **10/10 全部 100% 精准检出**且 `tier=1`（单次权重 `10~14`）；第 10 条仅在章末最后 2 段命中并标为章末升华热点；`effectiveChars` 与 `weightedDensityPer1k` 数学公式精确匹配 |
| `TC-M31-08` | 二级情绪标签与三级衔接词密度豁免边界 | L1 | ① 1000 字章节含「感到一阵深深的绝望」「不仅如此」；② 1000 字章节含 1 次「不由得」；③ 1000 字章节含 3 次「不由得/忍不住/不禁」 | ① 命中 `tier=2`（权重 `5~7`）；② `densityPer1k=1.0 <= 1`，`exempt=true` 不扣重分；③ `densityPer1k=3.0 >= 3`，`exempt=false` 触发密度告警扣分 |
| `TC-M31-09` | 直角引号 `「」`/`『』` 与破折号 `——` 全链路兼容（S-04） | L1/L2 | 构造通篇使用 `「你好。」`、`『我听见了』` 与 `——你从哪里来？` 对白的 2000 字样章，分别执行 `SourceExtractService(mode="rule")`、`DiagnosisService` 与 `StyleService.scan_text` | 三大服务均正确统计对话占比与均句长，规则提炼可归类至 `对话潜台词`，零因标点不识别导致对话比跌为 0% |

### 3.2 小说总编 `B-01 ~ B-05` 高危破坏性专项测试矩阵（`TC-B01-*` ~ `TC-B05-*`）

| 用例 ID | 对应阻断项 | 层级 | 高危破坏性测试场景 | 强制断言结果 |
| --- | :---: | :---: | --- | --- |
| `TC-B01-01` | **B-01** 单一引擎废除旧 10 字 | L1/L2 | 构造含恰好 **10 字**、**11 字**、**12 字** 连续照搬片段的修订稿与章节，分别调用 `PlagiarismGuard.check()` 与 `StyleService.scan_text()`（默认阈值 `12`） | 两处引擎返回**完全一致**的风险分级：10 字与 11 字均为 `medium`（不再被旧 10 字逻辑误判为 `high`），12 字为 `high`；调低 Feature Flag `plagiarismMaxConsecutiveChars=10` 后两处同步在 10 字升为 `high` |
| `TC-B01-02` | **B-01** 短段 `<40` 字豁免重叠率 | L1 | 构造 28 字短对话段（`<40` 字），其中 9 字不连续词汇与参考素材重合（8-gram 重叠率数学上达 22% `>=15%`，但最长连续重合仅 6 字 `<8`） | `PlagiarismGuard` 对 `<40` 字短段豁免 8-gram 重叠率判定，仅按连续字数评估，判定为 **`safe`**（不触发误杀高危） |
| `TC-B01-03` | **B-01** 自有专名与常见成语免误杀 | L1 | 项目含角色「沈砚舟」（别名「雾港收报人」）、词条「黑潮旧灯塔」，素材含相同专名及成语「不由自主」「毫不犹豫」「小心翼翼」「若无其事」「大吃一惊」「面色一变」拼接 | 本书自有专名白名单与 4 字及以下高频成语被自动豁免，不计入高危连续重合，输出 `level="safe"` |
| `TC-B01-04` | **B-01** 高危 Hunk 默认禁选与排除【全部采纳】 | L2/L3 | 构造含 3 个 Hunk 的 Diff（`hunk-1` `safe`、`hunk-2` `high` 14 字重合、`hunk-3` `safe`）：① 打开 Diff 面板查初始勾选态；② 点击【全部采纳】；③ 手动点 `hunk-2`【采纳此段】 | ① `hunk-2` **默认未勾选（rejected）**，带红标「高危重合 · 已默认排除」且溯源卡自动展开；② 点【全部采纳】仅勾选 `hunk-1` 与 `hunk-3`，**自动跳过 `hunk-2`** 并弹 Toast 提示跳过 1 处高危；③ 手动强选 `hunk-2` 弹出 `ConfirmDialog(danger=true)` 且**默认聚焦【取消】**，确认后方可勾选 |
| `TC-B01-05` | **B-01** 自动避重上限 1 次防死循环 | L1/L2 | 开启 `plagiarismAutoRewrite=true`，Mock LLM 连续 3 次均返回含 15 字照搬的顽固改稿 | 后端严格**最多触发 1 次**自动避重重写并复检，绝不无限重试烧 Token；复检仍高危时如实落库 `level="high", autoRewritten=true` 交由前端默认禁选拦截 |
| `TC-B02-01` | **B-02** 6↔16 含 `感官描写` 完整双向映射 | L1/L2 | 建立旧 16 子类库（逐一放入 `环境描写`、`环境烘托`、`感官描写`、`动作描写`、`状态描写`、`心理描写`、`人物描写`、`情感表达`、`对话标签`、`对话技巧`、`转折铺垫`、`高潮描写`、`开篇引入`、`结尾收束`、`修辞技巧`、`侧面烘托` 共 16 条素材）与新 6 类库（6 条），用 `DiagnosisService` 与 `MaterialLibraryService.search()` 双向查询 | 全部 **6 ↔ 16 映射 100% 互召 0 漏查**，重点断言查 `环境渲染` 必命中旧类 `感官描写`、查 `感官描写` 必命中新类 `环境渲染` |
| `TC-B03-01` | **B-03** `deep` 档 5 条不可篡改铁律 | L1/L2 | 触发 `polishIntensity="deep"` 融合修订，拦截检查发给 `DynamicLLMClient` 的完整 Prompt | Prompt 明确注入全部 **5 条禁改铁律**：① 禁改既定事实与时间线；② 禁改已埋伏笔与关键道具；③ 禁改角色生死/伤势/修为境界；④ 禁改当前章 POV 视角；⑤ 禁改核心对白立场与信息量 |
| `TC-B03-02` | **B-03** 全套 v1.2 Diff 护栏零旁路 | L2 | 分别在 `light` / `medium` / `deep` 3 档下：① 验证返回值必为 `pending` 而非直接改写 `chapters.content`；② 构造删减 `45%` 字数的改写稿；③ 对 `locked` 章提交应用 | ① 3 档 100% 走 `pending` Diff 且携带 `N-1`/`N+1` 只读语境，正文未被静默覆写；② `>40%` 字数骤降拦截生效；③ 应用留存 `before_snapshot` 支持回滚，`locked` 章返 `409 CHAPTER_LOCKED` |
| `TC-B04-01` | **B-04** 双路径零腰斩与 `P1` 预算铁律 | L1 | ① 静态检测 `context_blocks.py` `load_phase_refs` `max_chars == 600`；② 校验全部 27 份 `skill_refs/*.md` 顶部必守铁律短卡字数均 `<= 500`；③ 塞满 P0~P3 极限长度内容调用 `build_context_blocks` | ①② 27/27 顶部短卡在 `600` 与 `2400` 双路径下 100% 完整读入零截断；③ `writing_params` 恒为 `P1 (required=True)` 且 `est_tokens <= 180`，总预算 `<= 6000t`，`previous_tail` 与 `recent_summaries` 绝不被挤出 |
| `TC-B05-01` | **B-05** 主编审稿必注禁忌便签与活跃伏笔 | L1/L2 | 项目设禁忌便签「主角沈砚绝不可杀害无辜孩童」、活跃伏笔「F001 怀表刻字」与角色死亡状态「老周已于第 2 章身亡」，正文 `>=300` 字违背上述设定触发 `POST /editor-review` | 拦截发送给 LLM 的审稿 Prompt，确认 100% 完整包含全部 `author_notes`、本章相关活跃伏笔摘要、前 `N-1` 动态状态、章纲 `payoffBeat`/`chapterEndHook`、`writing_params` 与 `chapterTag` |
| `TC-B05-02` | **B-05** 四维权重、致命 OOC 封顶与伪钩子倒扣 | L1 | ① 正常分项 `OOC=80, Pacing=90, Density=80, Hook=70`；② 同分项但存在 `severity="critical"` 的 `ooc` 批注；③ `regular` 常规章末 300 字为「他攥紧拳头，发誓一定要变强」伪钩子 | ① 加权总分精确按 `0.25*80 + 0.30*90 + 0.25*80 + 0.20*70 = 81`；② 触发致命 OOC 硬封顶，总分强制夹紧为 `<= 65`；③ 伪钩子在常规章扣分并在 Prompt/评分逻辑中显式识别 |
| `TC-B05-03` | **B-05** 审稿后正文漂移 `409 REVISION_CONFLICT` 防错位 | L2 | 对第 3 段生成审稿批注（持久化 `chapter_content_hash` 与 `targetExcerpt` 前 20 字），随后：① 在第 1 段前插入 2 个新段落并修改第 3 段文字，再点【按批注精修】；② 仅在文末第 10 段追加 10 字（第 3 段 `targetExcerpt` 仍精准匹配）再点【按批注精修】 | ① `chapter_content_hash` 与第 3 段 `targetExcerpt` 均失配，立即拦截返 **`409 REVISION_CONFLICT`**，严禁错位改错段；② 定位前段摘录仍精准命中时可安全放行或按 hash 漂移策略显式提示，绝不静默误改他段 |

---

## 四、专项二：M3-2/M3-3 创作参数、27 份指南、主编审稿 & M3-5 统计/开关/迁移/Lint/v1.2 P2 矩阵

### 4.1 M3-2 网文创作参数与 27 份 `skill_refs/` 指南专项（`TC-M32-*`）

| 用例 ID | 能力点 | 层级 | 测试步骤与边界输入 | 强制断言结果 |
| --- | --- | :---: | --- | --- |
| `TC-M32-01` | 书级/章级继承与 `povCharacterName` 覆写（S-01） | L2 | 书级设 `povMode="third_limited", povCharacterName="沈砚", targetWordsPerChapter=3000`；第 4 章（反派番外）仅覆写 `povCharacterName="陆沉"`、`chapterPacingRole="transition"`；随后调 `PUT` 传 `null` 清除覆写 | 第 4 章 `effectiveParams` 精准返回 `targetWords=3000`（继承）、`povCharacterName="陆沉"`（覆写）、`chapterPacingRole="transition"`；清除后完整回退书级默认值 |
| `TC-M32-02` | `third_limited` 三铁律 & 三大平台节奏硬锚点（Q3） | L1 | 分别将 `platformPacing` 设为 `qidian_deep`、`fanqie_fast`、`jjwxc_emotion`（配合 `povMode="third_limited"`），调用 `build_context_blocks` 与 `dsh_runner` 上下文注入 | `writing_params` P1 块恒 `<= 180 tokens`，准确输出：① `third_limited` 3 条铁律（禁切视角外隐秘场景/禁写非视角内心独白/仅动作表情外化）；② 对应平台专属硬锚点（起点逻辑铺陈/番茄 300 字冲突+800 字爽点/晋江微表情潜台词拉扯） |
| `TC-M32-03` | 黄金三章开关自动生效边界 | L1 | 设 `goldenThreeChaptersGuard=true`，分别对第 1、2、3、4 章调用 `build_context_blocks`；再将开关设为 `false` 测第 1 章 | 开启时第 1~3 章注入黄金三章强冲突/人设亮明/章尾强钩子硬约束，第 4 章不注入；关闭时第 1 章亦不注入 |
| `TC-M32-04` | 27 份 `skill_refs/*.md` 零冲突、零旧引用、短卡 `<=500` 字 | L1 | 编写静态检查覆盖 `apps/api/writer_agent_api/llm/skill_refs/` 全部 27 份 `.md` 文件及 `PHASE_REFS` | ① 文件数与原 27 份文件名 100% 保留；② 0 条命中 `project_drafts`、旧 9 阶段门、字段汇报清单或失效 `.md` 相对链接；③ 顶部「必守铁律短卡」长度 27/27 均 `<= 500 字`；④ `context_blocks.py` `load_phase_refs` 为 `max_chars=600` 零截断 |
| `TC-M32-05` | MCP `get/update_writing_params` 全字段校验 | L1/L2 | 通过 MCP 依次执行合法更新（含 `chapter_id`、`pov_character_name`、`chapter_pacing_role`）与非法更新（`pov_mode="bad"`、`target_words_per_chapter=200`、跨项目 `chapter_id`） | 合法调用持久化成功并与 REST 返回一致；非法调用返回 `{ ok: False, code, error }` 不写脏数据 |

### 4.2 M3-3 主编级四维审稿单专项（`TC-M33-*`）

| 用例 ID | 能力点 | 层级 | 测试步骤与边界输入 | 强制断言结果 |
| --- | --- | :---: | --- | --- |
| `TC-M33-01` | 三段字数门槛精确边界（99 / 100 / 299 / 300 字） | L2 | 构造非空白字符数分别为 `99`、`100`、`299`、`300` 的 4 个章节，依次调 `POST /editor-review` | `99` 字返 `400 CHAPTER_TOO_SHORT_FOR_REVIEW`；`100` 与 `299` 字均**不调用 LLM**（LLM 调用计数 = 0），返 `200 reviewMode="quick_preview"` + `quickMetrics` + 满 300 字提示；`300` 字正常进入 `reviewMode="full_llm"` |
| `TC-M33-02` | 4 档特殊章标签与参数别名兼容 | L1/L2 | 分别传 `chapterTag="regular" / "transition" / "volume_finale" / "book_finale"` 及别名 `chapterPacingRole="transition"` 与非法值 `"invalid_tag"` 调用 `POST /editor-review` | `chapterTag` 与 `chapterPacingRole` 均正常解析并透传审稿 Prompt（过渡章不强求高潮强钩子，卷末/大结局切换为收束完整性与余韵评估）；非法值返 `400 WRITING_PARAMS_INVALID` |
| `TC-M33-03` | 上轮总分对比（P1）与采纳批注后一键复审（S-03） | L2/L3 | 第 1 轮审稿总分 71 → 点第 3 段【按批注精修】→ Diff 采纳写回 → 再次打开审稿抽屉 → 点【重新审稿】得 82 分 | 采纳后审稿抽屉/Toast 显示「正文已更新，点击重新审稿查看提分变化」及【重新审稿】按钮；复审后 `GET /editor-review` 返回 `previousOverallScore=71`、当前 `82`（`+11`）且 `contentDrifted=false` |
| `TC-M33-04` | MCP `review_chapter_as_editor` 门禁一致性 | L1/L2 | 通过 MCP 分别在 `editorReviewEnabled=false`、`<100` 字、`200` 字、未配 Key 与正常 `>=300` 字（带 `pacing_role="volume_finale"`）下调用 | 与 REST 端 100% 遵循同一 `EditorReviewService` 门禁与输出结构，零绕过 |

### 4.3 M3-5 纯本地创作统计、Feature Flag 热开关与 ESLint 专项（`TC-M35-*`）

| 用例 ID | 能力点 | 层级 | 测试步骤与边界输入 | 强制断言结果 |
| --- | --- | :---: | --- | --- |
| `TC-M35-01` | `record_stats=False` 防虚增当日码字量 | L2 | ① 清空统计；② 执行老书 `.txt` 导入（3 章共 9000 字）；③ 执行 `POST /api/projects/seed-demo`（3 章共 4000 字）；④ 查 `GET /api/stats/local`；⑤ 在编辑器手动新增 320 字保存后再查 | 步骤 ④ `todayWords == 0`（导入旧稿与体验示例书绝不虚增）；步骤 ⑤ `todayWords == 320`、`netWords == 320`、`savesCount == 1` |
| `TC-M35-02` | 统计表 7/30 日聚合与效能指标准确性 | L2 | 写入跨 10 天 `writing_stats_daily` 与 `local_metric_events`（含 Diff 采纳 3 次、回滚 1 次、防洗稿拦截 2 次、6 类素材复用记录、改前/改后 AI 味得分），分别查 `days=7` 与 `days=30` | `todayDelta`、`periodTotalWords`、`dailySeries` 长度（7 vs 30）、`chapterTargetHitRate`、`deAiAvgBefore/After`、`diffAcceptRate(75%)`、`diffRollbackRate(25%)`、`plagiarismInterceptCount(2)`、`topMaterialCategories` Top-5 全部精确一致 |
| `TC-M35-03` | 6 项 Feature Flag 全量热生效矩阵 | L2/L3 | 逐一将 6 项开关设为 `false` 并验证实际行为：① `autoMemorySync=false` 写章保存；② `wordCountDropGuard=false` 整章删减 60%；③ `llmDeepExtraction=false` 调 `mode="llm"` 提炼；④ `plagiarismGuard=false` 与 `plagiarismAutoRewrite=false` 修订；⑤ `autoFollowCanvas=false` 与对话顶栏同步；⑥ `editorReviewEnabled=false` 调审稿 | ① 不触发后台 LLM 记忆提取（手动生成摘要仍可用）；② 不触发 `WORD_COUNT_DROP_GUARD` 转待审；③ 提炼向导锁定 0-Token 或提示开关已关闭；④ 跳过洗稿检测或命中高危不自动重写直出告警；⑤ 与对话顶栏「跟随画布」双向同步；⑥ REST/MCP 返 `403 FEATURE_DISABLED`，UI 隐藏按钮且 Toast 附【去功能开关】 |
| `TC-M35-04` | `feature_flags.json` 原子写与环境变量初始默认值 | L1 | ① 删除 `feature_flags.json` 并设 `WRITER_ENABLE_AUTO_MEMORY_SYNC=0` 初始化服务；② 并发 10 线程执行 `PUT /api/settings/feature-flags` | ① 初始态合成 `autoMemorySync=false`；② 临时文件原子替换（`tmp.replace`）+ `RLock` 保护，无 JSON 截断损坏，`mtime_ns`/版本号跨服务即时刷新 |
| `TC-M35-05` | `apps/web` 非交互 ESLint 0 Error 门禁 | L1 | 在仓库根目录非交互执行 `npm --prefix apps/web run lint`（重定向 stdin 为空），随后执行 `npx tsc --noEmit` 与 `npm run build` | `eslint.config.mjs` 生效，无交互式配置提示，**0 Error**，退出码 `0`，且不破坏既有前端单测与生产构建 |

### 4.4 `_migrate_v6` / `_migrate_v2` 升级迁移 & v1.2 留档 3 项 P2 清零专项（`TC-MIG-*` / `TC-P2-*`）

| 用例 ID | 能力点 | 层级 | 测试步骤与前置输入 | 强制断言结果 |
| --- | --- | :---: | --- | --- |
| `TC-MIG-01` | v1.2 存量三库升级 `_migrate_v6` + `_migrate_v2` 幂等验证 | L2 | 使用 `v1.2.0` (`cc9a0d3`) 真实结构生成的 `workspace.db`、`materials.db`、`styles.db`（含存量项目、章节、修订、16 类素材），以 v1.3 服务连续初始化 3 次 | `projects.writing_params_json`、`chapter_outlines.writing_params_override_json`、`revisions.polish_intensity`/`provenance_json`、`chapter_editor_reviews`、`writing_stats_daily`、`local_metric_events` 与 `material_libraries.source_mode`/`source_work`、`materials.source_type`/`pain_points`/`is_starred` 全部创建成功，3 次重启 0 报错，存量数据读写 100% 完好 |
| `TC-MIG-02` | v1.3 升级后回滚 v1.2 前向兼容核验 | L2 | 对已执行 `_migrate_v6` / `_migrate_v2` 的 SQLite 数据库，仅按 v1.2 列集执行查询/读取验证 | 因全部为增量加表与带 `DEFAULT` 增量加列，不破坏旧表列序与既有外键约束，回退 `v1.2.0` 读取不崩库 |
| `TC-P2-01` | `P2-03` 关系图谱孤立节点避让（浅/暗双主题） | L3 | 打开含 4 个有连线角色 + 2 个无连线孤立角色的关系图谱面板，在浅色与暗色模式下检查 Canvas 渲染与拖拽 | 孤立节点具备温和斥力与边标签避让边界，节点文字与连线中点关系标签**零重叠**；Canvas 在主题切换后即时重绘为暗色语义色且 `reduced-motion` 下单帧收敛 |
| `TC-P2-02` | `P2-03` 多会话首帧会话胶囊防闪 | L3 | 创建 2 个带自定义标题的会话，选中第 2 个会话后整页强制刷新（`F5`），录屏/DOM 观测首帧 | 会话胶囊首帧优先从 `workspace.conversations` 同步匹配真实标题，**消除首帧短暂闪现「新对话」** |
| `TC-P2-03` | `ExportModal` 扩宽至 `500px` 格式卡不折行 | L3 | 在 `1440×900` 与 `1024×768` 双视口、浅/暗双主题下打开导出弹窗查看 3 格式卡片 | 弹窗宽度达 `min(92vw, 500px)`，`纯文本 (.txt)`、`Markdown (.md)`、`Word (.docx)` 全部**单行工整展示零折行** |
| `TC-P2-04` | `ForeshadowBoard` `1024×768` 窄屏「收起」不竖排 | L3 | 在 `1024×768` 视口打开含待确认伏笔横幅的 `ForeshadowBoard` | 「收起」按钮应用 `whitespace-nowrap shrink-0`，计算高度为单行高度（不竖排拆分为两行），零文字挤压溢出 |

---

## 五、专项三：全站 34 项错误码、`C-56 ~ C-85` 核定文案、9 项增量隐私事件与 Stage 6 八大准入核验表

### 5.1 全站 34 项锁定错误码逐字核验表（`TC-OPS-ERR-*`）

> 校验对象：后端统一响应 `{"detail": "可读中文说明", "code": "ERROR_CODE"}` + 前端 `apps/web/src/lib/api/writer-agent-api.ts` `mapApiErrorMessage()` + `TECHNICAL_LEAK_RE`（严禁透出 `/api/... failed:`、HTTP 状态码、Pydantic 原文与英文堆栈）。

| 用例 ID | 阶段 | HTTP | 锁定错误码 `code`（ARCH RFC §3.1 唯一键） | 断言要点（触发方式与前端人话/动作校验） |
| --- | :---: | :---: | --- | --- |
| `TC-OPS-ERR-01` | v1.3 新增 (1/7) | `400` | `SOURCE_TEXT_TOO_SHORT` | 标杆原文 `<150` 字；前端人话 `参考原文不足 150 字，请上传或粘贴更完整的样章片段后再提炼`，留在 Step 1 聚焦并显示当前字数 |
| `TC-OPS-ERR-02` | v1.3 新增 (2/7) | `404` | `EXTRACT_PREVIEW_EXPIRED` | `commit` 传过期/不存在 `previewId`；人话 `本次提炼预览已过期，请重新上传原文生成预览` + 按钮【重新提炼】（不清空已填库名） |
| `TC-OPS-ERR-03` | v1.3 新增 (3/7) | `400` | `MATERIAL_INVALID_CATEGORY` | 提交非法素材 `category`；人话 `素材分类无效，请从六大标准文笔分类中重新选择`，高亮异常分类下拉框 |
| `TC-OPS-ERR-04` | v1.3 新增 (4/7) | `400` | `WRITING_PARAMS_INVALID` | 非法 `povMode` / `platformPacing` / `chapterPacingRole` / `chapterTag`；人话 `创作参数设置无效，请重新选择叙事视角或平台节奏`，保持编辑态高亮对应项 |
| `TC-OPS-ERR-05` | v1.3 新增 (5/7) | `400` | `CHAPTER_TOO_SHORT_FOR_REVIEW` | 非空白正文 `<100` 字触发主编审稿；人话 `当前章节不足 100 字，先多写几段再请主编审稿吧`，不发 LLM 请求 |
| `TC-OPS-ERR-06` | v1.3 新增 (6/7) | `404` | `EDITOR_REVIEW_ANNOTATION_NOT_FOUND` | 按批注精修传无效或跨项目 `reviewId`/`annotationId`；人话 `未找到对应的审稿批注，请刷新审稿单后重试` + 【刷新审稿单】 |
| `TC-OPS-ERR-07` | v1.3 新增 (7/7) | `403` | `FEATURE_DISABLED` | 触发被关闭的 Feature Flag（如 `editorReviewEnabled=false`）；人话 `该功能已在设置中被关闭，如需使用请先前往开启` + Action **【去功能开关】**（≤5字）直达设置页 |
| `TC-OPS-ERR-08` | v1.1 沿用 (13 项) | `400/403/404/409/413/422` | `LLM_NOT_CONFIGURED (400)`、`LLM_PROTOCOL_UNSUPPORTED (400)`、`LLM_BASE_URL_BLOCKED (400)`、`LLM_API_KEY_REQUIRED_FOR_NEW_BASE (400)`、`EXPORT_EMPTY_BOOK (400)`、`EXPORT_INVALID_FORMAT (400)`、`UPLOAD_INVALID_TYPE (400)`、`IMPORT_PATH_DISABLED (403)`、`RESOURCE_NOT_FOUND (404)`、`CHAPTER_LOCKED (409)`、`CHAT_TURN_IN_PROGRESS (409)`、`UPLOAD_TOO_LARGE (413)`、`VALIDATION_ERROR (422)` | 13/13 键名在 `writer-agent-api.ts` 完整保留零回退；v1.3 新链路复用（如 `LLM_NOT_CONFIGURED`、`UPLOAD_INVALID_TYPE`、`UPLOAD_TOO_LARGE`、`CHAPTER_LOCKED`、`RESOURCE_NOT_FOUND`、`VALIDATION_ERROR`）全部命中人话映射与行动引导 |
| `TC-OPS-ERR-09` | v1.2 沿用 (14 项) + 通用兜底 (3 项) | `400/404/409` | `SEGMENT_NOT_FOUND (404)`、`SEGMENT_AMBIGUOUS (409)`、`WORD_COUNT_DROP_GUARD (409)`、`REVISION_CONFLICT (409)`、`REVISION_INVALID_STATE (409)`、`REVISION_ROLLBACK_UNAVAILABLE (400)`、`RELATIONSHIP_SELF_LOOP (400)`、`RELATIONSHIP_DUPLICATE (409)`、`LORE_INVALID_CATEGORY (400)`、`EXPORT_PATH_FORBIDDEN (400)`、`IMPORT_ENCODING_UNSUPPORTED (400)`、`IMPORT_EMPTY_FILE (400)`、`IMPORT_CHAPTER_LIMIT_EXCEEDED (400)`、`IMPORT_PREVIEW_EXPIRED (404)`；通用兜底：`NETWORK_ERROR`、`DSH_TIMEOUT`、`INTERNAL_ERROR` | 14+3 项完整保留零漂移；重点核验 v1.3 复用 `409 REVISION_CONFLICT`（主编批注正文漂移失配）、`400 IMPORT_ENCODING_UNSUPPORTED`（损坏 `.docx`/乱码原文）及 `409 REVISION_INVALID_STATE`（非 `pending` 调 `rewrite-plagiarism`） |

### 5.2 `C-56 ~ C-85` 核定文案与 UI 长度/去黑话核验表（`TC-OPS-COPY-*`）

| 用例 ID | 覆盖文案编号 | 归属场景 | 核心文案与布局红线断言 |
| --- | :---: | --- | --- |
| `TC-OPS-COPY-01` | `C-56` ~ `C-58` | 原文双提炼 Step 1 / Step 2 | 主按钮「上传标杆原文提炼」；双模式透明提示「0-Token 规则快速提取（免费离线，毫秒完成）」vs「LLM 深度技法提炼（最多精提 40 段，消耗少量额度）」；无 Key 自动选 0-Token；LLM 失败保留文件附【改用 0-Token 提取】；6 分类 Tab 名称精确、`疑似噪点` 4 字且默认取消勾选 |
| `TC-OPS-COPY-02` | `C-59` ~ `C-65` | 3 档力度、溯源卡、防洗稿、0-Token 归一化、入库引导与星标 | 力度选项 `轻度`/`中度`/`深度`（≤2字 `whitespace-nowrap`）；溯源卡标题「本次借鉴素材与风格依据」、得分徽标 `AI 味净度 {前} → {后}（+{差}）`（≤18字符 `tabular-nums`）；高危红色告警呈**「学技法不抄原句」**正向措辞 + 【一键避重重写】（≤6字）+ 高危默认不选排除全采说明；中度琥珀提醒与自动避重成功提示；0-Token 展示「每千字密度评分」与三级标签；入库 Toast 附【去写作精修】（5字）；星标提示（P1） |
| `TC-OPS-COPY-03` | `C-66` ~ `C-69` | 网文创作参数与字数进度微条 | 卡片标题「网文创作参数」，POV/平台选项全用作者行话（零 `third_limited`/`fanqie_fast` 枚举暴露）；章级覆写附【恢复继承全书】（6字）；顶栏进度微条 `{当前} / {目标} 字`（≤16字符 `tabular-nums`）与 Hover 完成度+POV+节奏提示；书级/章级保存成功反馈 ≤22 字 |
| `TC-OPS-COPY-04` | `C-70` ~ `C-74` | 主编级四维审稿单 | 入口「主编审稿」（4字）；四维短名 `角色 OOC`/`爽点节奏`/`信息密度`/`追读钩子`（4字）、级别 `必改`/`建议`/`加分`（2字）；4 档特殊章标签 `常规`/`日常过渡`/`卷末收束`/`大结局`（≤4字）；按钮 `定位正文`/`按批注精修`（≤5字）及锁章 Tooltip；无 Key 引导 +「0-Token 基础快览」；上轮对比徽标 `较上次 +{N} 分`（P1） |
| `TC-OPS-COPY-05` | `C-75` ~ `C-79` | 主题、窄屏、去黑话、Key 指引与示例书 | 主题选项 `浅色暖纸`/`夜间墨纸`/`跟随系统`（4字）；窄屏按钮 `AI 搭档`/`目录`/`设定目录`（≤4字）；书架副标题「中文长篇 AI 共创工作台」；默认视图 **0 处** `DeepSeek Harness`/`apps/dsh`/`npm install`/`uv run`/`.runtime/api`/`SQLite`；3 步「如何获取 API Key？」指引；「环境排查详情（开发者）」默认折叠带【复制】；空书架【加载体验示例书】（7字）及成功 Toast |
| `TC-OPS-COPY-06` | `C-80` ~ `C-85` | 本地创作统计与 6 项 Feature Flag | 顶部绿色隐私横幅「所有创作统计 100% 留存本机，零云端上传，绝不记录小说正文、书名与密钥。」；4 概览卡含 `C-81` 导入/示例书不虚增 Tooltip；清空确认弹窗标题/正文/默认聚焦【取消】；6 项开关全部自然中文（零内部变量名暴露）点明省额度/防误改；`C-85` 关停触发附【去功能开关】（5字） |

### 5.3 9 项增量隐私事件白名单与零敏感落盘核验表（`TC-OPS-EVT-*`）

> 接续 v1.2 17 项，全站累计 26 项纯本地事件。强约束：外部网络请求数 = **0**；`writing_stats_daily`、`local_metric_events`、`emitLocalEvent` 与后端日志**严禁落盘小说正文、书名、角色名、素材/批注原文、API Key 或本机绝对路径**。

| 用例 ID | 增量事件名（1~9） | 触发操作 | 必传脱敏属性白名单校验 | 隐私零泄密负向探针 |
| --- | --- | --- | --- | --- |
| `TC-OPS-EVT-01` | `source_extract_previewed` | 原文双提炼 Step 1 完成 | `file_ext` (`txt\|md\|docx\|paste`)、`mode` (`rule\|llm`)、`char_count`、`item_count`、`noise_count`、`fallback_suggested` | 原文含绝密特征串 `SECRET_NOVEL_BODY_999` 与本机路径，扫描事件表与日志 = 0 命中 |
| `TC-OPS-EVT-02` | `source_extract_committed` | 原文双提炼 Step 2 确认入库 | `extract_style`、`extract_materials`、`selected_items`、`bound_to_project` | 不含风格包名、素材库名或任意片段原文 |
| `TC-OPS-EVT-03` | `plagiarism_guard_triggered` | 双引擎修订完成防洗稿检测 | `level` (`safe\|medium\|high`)、`max_consecutive_chars`、`auto_rewritten`、`threshold_chars` | 不含重合句子原文 `matchedText` 或源书名 |
| `TC-OPS-EVT-04` | `editor_review_completed` | 主编级四维审稿单生成完毕 | `overall_score`、`annotation_count`、`critical_count`、`latency_ms` | 不含审稿总评、批注内容或章节标题 |
| `TC-OPS-EVT-05` | `editor_review_annotation_polished` | 点击批注【按批注精修】产出候选稿 | `dimension` (`ooc\|pacing_payoff\|density_bloat\|ending_hook`)、`polish_intensity` (`light\|medium\|deep`) | 不含 `actionableAdvice` 或段落原文 |
| `TC-OPS-EVT-06` | `writing_params_updated` | 保存书级或章级创作参数 | `scope` (`book\|chapter`)、`pov_mode`、`platform_pacing`、`target_words`、`golden_three_guard` | 不含 `povCharacterName` 角色名或 `customStyleNote` 自由文本 |
| `TC-OPS-EVT-07` | `demo_project_seeded` | 点击【加载体验示例书】成功 | `ok`、`existing_project_count` | 不含项目书名与用户目录路径 |
| `TC-OPS-EVT-08` | `feature_flags_updated` | 保存功能开关与护栏 | `changed_keys_count`、`auto_memory_sync`、`plagiarism_guard`、`word_count_drop_guard` | 仅布尔/计数白名单字段，无多余敏感键 |
| `TC-OPS-EVT-09` | `local_stats_cleared` | 二次确认清空本地统计 | `ok` | 清空时零外部请求、不删业务数据 |

### 5.4 Stage 6 运营与上线八大准入项 QA 核验映射（`TC-OPS-GATE-*`）

| 用例 ID | Stage 6 准入项（OPS §八） | 自动化 + 人工交叉验证手段 | 放行判定 |
| --- | --- | --- | --- |
| `TC-OPS-GATE-01` | ① 34 项锁定错误码零漂移 & 默认视图零工程黑话 | AST/正则核验 `writer-agent-api.ts` 34 键名 + 浏览器 DOM 全文扫描 6 类禁用工程词与 `/api/... failed:` | 34/34 精确匹配，黑话命中数 = 0 |
| `TC-OPS-GATE-02` | ② M3-1 原文双提炼、3 档力度、溯源卡与防洗稿文案实测 | 对应 `TC-OPS-COPY-01/02` + `SHOT-V13-01 ~ 05` 实测截图核验 | `C-56 ~ C-65` 全达标，高危不无声放行 |
| `TC-OPS-GATE-03` | ③ M3-2 网文参数与 M3-3 主编审稿文案实测 | 对应 `TC-OPS-COPY-03/04` + `SHOT-V13-06 ~ 09` 实测核验 | `C-66 ~ C-74` 全达标，三段门槛与锁章提示完备 |
| `TC-OPS-GATE-04` | ④ M3-4 夜间墨纸、窄屏抽屉与一键示例书冷启动实测 | 对应 `TC-OPS-COPY-05` + `SHOT-V13-10 ~ 14` 双主题双视口核验 | `C-75 ~ C-79` 全达标，无白闪、示例书免 Key 可用 |
| `TC-OPS-GATE-05` | ⑤ M3-5 本地创作统计与隐私红线实测 | `TC-M35-01/02` + `TC-OPS-COPY-06` + DevTools Network 抓包 | 外部请求 = 0，导入/示例书不虚增，清空聚焦取消 |
| `TC-OPS-GATE-06` | ⑥ 6 项 Feature Flag 文案、热生效与 `FEATURE_DISABLED` 引导 | `TC-M35-03` + `TC-OPS-ERR-07` + `SHOT-V13-15` | 6 开关零变量名暴露、热生效、403 附【去功能开关】 |
| `TC-OPS-GATE-07` | ⑦ 26 项本地隐私事件白名单与数据库脱敏只读核验 | `TC-OPS-EVT-01 ~ 09` + SQLite 全表关键词审计脚本 | 9 项新增事件白名单精确，数据库/日志 0 敏感明文 |
| `TC-OPS-GATE-08` | ⑧ `_migrate_v6`/`_migrate_v2` 备份提示与 `v1.3.0` 回滚清单 | `TC-MIG-01/02` + 核对 `v1.3.0` Release Notes / `CHANGELOG` 草案与回滚至 `cc9a0d3` 步骤 | 老库升级 0 报错，备份提示与回滚方案完备 |

---

## 六、专项四：Stage 5 Orca 内置浏览器双主题 × 双视口 E2E 与 `V-19 ~ V-27` 必拍截图取证清单

### 6.1 浏览器自动化硬门禁与环境基线

- **运行环境**：后端 `http://127.0.0.1:8000` + 前端 `http://127.0.0.1:3000`（使用隔离 `.runtime` 数据目录，覆盖「无 Key 冷启动」与「Mock/真实 LLM 全闭环」双态）。
- **四象限测试矩阵**：`Light（浅色暖纸 Warm Paper）` + `Dark（夜间墨纸 Warm Ink .dark）` × `1440×900（宽屏桌面）` + `1024×768（窄屏笔记本，辅测 900×768 分屏）`。
- **全局不变量（每条 E2E 必检）**：
  1. `document.documentElement.scrollWidth <= window.innerWidth`（**零横向溢出**）；
  2. Browser Console **0 Error**（无 React Hydration Warning、无未捕获 Promise 拒绝）；
  3. Network 面板 **0 非预期 5xx**，且**外部域名请求数 = 0**；
  4. 主按钮 `bg-btn-primary`（Light `#1C1917/#FFFFFF` ~17:1 / Dark `#F0EAE0/#171513` ~15.8:1）对比度 **≥ 15:1**，全站正文对比度 **≥ 4.5:1**，Diff 红绿 **≥ 6.0:1**；
  5. `.dark` 刷新首绘前挂载 `html.dark`（**0 白闪 FOUC**），`apps/web/src` 全部 **30 个视图文件**（28 组件 + `layout.tsx` + `not-found.tsx`）+ 新增 7 组件零残余硬编码亮白块。

### 6.2 端到端交互 E2E 用例矩阵（`TC-E2E-*`，100% 覆盖 `UI-15 ~ UI-21`）

| 用例 ID | 对应 UI / V | 主题 × 视口 | E2E 操作脚本与状态流转 | 强制浏览器断言 |
| --- | :---: | :---: | --- | --- |
| `TC-E2E-01` | UI-15 / V-19 | Light + Dark / 1440 & 1024 | 未配 Key 打开「风格包与语料库」→ 点【上传标杆原文提炼】→ 测试超 10MB/非白名单文件 0 请求预检 → 上传 3000 字 `.docx`/`.txt` → Step 1 核验自动选 0-Token → Step 2 切换 6 分类 Tab、核验 `qualityScore < 45` 默认未勾选 → 确认入库并点 Toast【去写作精修】 | 0 请求预检拦截生效；Step 2 噪点默认未勾选；原子落库自动绑定至当前书并跳转写作页；弹窗头尾固定无溢出，`Esc` 正常关闭 |
| `TC-E2E-02` | UI-16 / V-20 | Light + Dark / 1440 & 1024 | 划词选段 → 切换力度 `轻度`/`中度`/`深度`（核验刷新持久化与未绑风格包提示）→ 触发双引擎精修分别进入 `safe` 态与 `high` 洗稿态红绿 Diff 面板 → 点【全部采纳】→ 手动强选高危 Hunk → 点【一键避重重写】→ 采纳并点 6.5s 撤销 | 3 档胶囊不撑爆划词浮条；`safe` 溯源卡默认折叠单行、`high` 自动展开；高危 Hunk 默认未勾选且【全部采纳】自动跳过；强选弹出默认聚焦【取消】的危险确认框；【一键避重重写】更新 Diff；双主题告警对比度 `>= 6.0:1` |
| `TC-E2E-03` | UI-16 / V-21 | Light + Dark / 1440 | 打开含 4000 字长章与含现代大模型一级 AI 腔+章末升华句的章节 → 展开 0-Token 体检抽屉 → 点击「章末升华」热点卡片【定位正文】 | 得分卡展「每千字密度评分 · 有效字数」与红/琥珀/灰三级 AI 腔胶囊；点击定位自动收起抽屉、平滑滚动并触发 2.5s `Decoration.node` 脉冲高亮且编辑器保持无未保存脏态 |
| `TC-E2E-04` | UI-17 / V-22 | Light + Dark / 1440 & 1024 | 设置页配置书级网文参数保存 → 项目总览核验参数胶囊 → 章纲顶部展开覆写 `targetWordsPerChapter` 与 `povCharacterName` → 写作页实时增删字数经 `50% / 97% / 140%` 观测顶栏进度微条与 Hover | 书/章继承与覆写持久化无误；进度微条 3 态语义色清晰（`<90%` / `90%~120%` 绿 / `>120%` 琥珀不溢出），`1024px` 下顶栏无挤压折行 |
| `TC-E2E-05` | UI-18 / V-23 | Light + Dark / 1440 & 1024 | 在「主编审稿」抽屉依次实测：① `<100` 字禁用提示；② `200` 字 0-Token 短章快览；③ 未配 Key 引导卡+快览；④ `>=300` 字切换 4 档特殊章标签执行审稿 → 点【定位正文】与【按批注精修】→ Diff 应用后查复审提示；⑤ 改文制造漂移再点【按批注精修】；⑥ 关闭 `editorReviewEnabled` 触发 403 | 三段门槛与 4 档特殊章标签无折行；定位收起抽屉零 `backdrop-blur` 遮挡；漂移拦截 `409 REVISION_CONFLICT` 顶栏显【重新审稿】；采纳后显提分复审引导；`403 FEATURE_DISABLED` 附【去功能开关】直达设置页 |
| `TC-E2E-06` | UI-19 / V-24 | Dark / 1440 | 切换「夜间墨纸」→ 连续强刷页面观测首屏 → 逐一巡检书架、总览（`ProjectDashboard` 109 处）、写作纸面、红绿 Diff、锁章紫横幅、关系图谱 Canvas（动态切主题重绘）、人物状态面板、创作统计 SVG、弹窗与 `not-found` 页 | 首绘前即挂 `html.dark` 零白闪；30 个存量视图 + 7 个新组件零亮白残块；`bg-btn-primary` 暖白底深墨字对比度 `>=15:1`；`ContextChatPanel` 用户气泡使用 `bg-bubble-user`；Canvas 与 SVG 实时重绘高可读 |
| `TC-E2E-07` | UI-20 / V-25 | Light + Dark / 1024 & 900 | 视口调至 `1024×768` 与 `900×768` 进入写作与设定页 → 测主写作纸面计算宽度 → 打开左侧【AI 搭档】抽屉（`w-[min(90vw,420px)]`）与【目录】抽屉 → 叠加打开设置弹窗与危险确认框，连按 3 次 `Esc` | 主写作纸面有效宽度 **`>= 640px`**，全页 `scrollWidth <= innerWidth`；抽屉互斥滑出平滑；LIFO 栈式 `Esc` 每次严格仅关闭栈顶 1 层不穿透 |
| `TC-E2E-08` | UI-20 / V-26 | Light + Dark / 1440 & 1024 | 0 作品空书架（无 Key）巡检默认可见文案 → 展开「如何获取 API Key？」与「环境排查详情（开发者）」并点【复制】→ 点【加载体验示例书】→ 免 Key 执行 0-Token 体检定位、审阅预置 Diff 并导出 `.docx` | 默认可见区零 6 类工程黑话；复制按钮反馈「已复制」；示例书 1 秒创建直达工作台，免 Key 跑通体检/Diff/导出；再次点击不覆写已有作品 |
| `TC-E2E-09` | UI-21 / V-27 | Light + Dark / 1440 & 1024 | ① 打开「创作统计」切 7/30 日、Hover SVG 柱体与 `C-81` Tooltip、点【清空本地统计记录】测默认聚焦取消并清空；② 设置页「功能开关与护栏」操作 6 开关与阈值子行热保存；③ 实测 v1.2 3 项 P2（`ExportModal 500px`、`ForeshadowBoard 1024px` 收起按钮、关系图谱孤立节点与多会话首帧防闪） | 统计页 Network 外部请求 = 0、清空默认聚焦【取消】且业务数据完好；6 开关中文无变量名且热生效；`ExportModal` `Markdown (.md)` 单行、伏笔「收起」单行不竖排、孤立节点零重叠、会话胶囊首帧无「新对话」闪烁 |

### 6.3 `V-19 ~ V-27` 双主题 × 双视口必拍截图取证清单（`SHOT-V13-01 ~ SHOT-V13-22`，共 22 张）

> Stage 5 自动化/人工走查产物统一保存至 `C:\Project\WriterAgent\.runtime\qa-evidence\v1.3\`（不入 Git），文件名严格对应下表 `截图编号` 供 Stage 6 UI & OPS 联合像素终验。

| 截图编号 | 对应 `V-xx` | 主题 | 视口 | 页面与状态 | 必拍取证核验点 |
| --- | :---: | :---: | :---: | --- | --- |
| `SHOT-V13-01` | **V-19** | Light | `1440×900` | 原文双提炼向导 Step 1（无 Key 默认 0-Token） | 双目标勾选、双模式透明提示、无 Key 自动默认 0-Token 横幅 |
| `SHOT-V13-02` | **V-19** | Dark | `1024×768` | 原文双提炼向导 Step 2（6 分类 + `<45` 噪点未勾选） | 暗色语义 Token、6 分类 Tab 无溢出、低质噪点默认取消勾选 |
| `SHOT-V13-03` | **V-20** | Light | `1440×900` | 编辑器划词 3 档力度 + Diff `safe` 态默认折叠溯源卡 | 3 档微控件紧凑不撑爆；`safe` 溯源卡默认单行摘要 `AI 味 前→后` |
| `SHOT-V13-04` | **V-20** | Dark | `1440×900` | Diff `high` 防洗稿告警自动展开 + 高危 Hunk 默认禁选 | 「学技法不抄原句」红色告警 + 重合高亮（≥6.0:1）+ 【一键避重重写】+ 高危 Hunk 未勾选 |
| `SHOT-V13-05` | **V-20** | Dark | `1024×768` | 强选高危 Hunk 触发危险确认弹窗 | `ConfirmDialog` 暗色清晰、默认聚焦【取消】焦点环肉眼可见 |
| `SHOT-V13-06` | **V-21** | Light | `1440×900` | 0-Token 每千字归一化体检抽屉 | 每千字密度说明、三级 AI 腔胶囊、「章末升华」热点卡片 |
| `SHOT-V13-07` | **V-21** | Dark | `1440×900` | 0-Token 定位正文 2.5s 脉冲高亮态 | 抽屉自动收起、暗色暖陶土高亮 `rgba(230,133,96,0.26)` 清晰可见 |
| `SHOT-V13-08` | **V-22** | Light | `1440×900` | 设置页书级网文参数卡 + 章纲顶部覆写区（含 `povCharacterName`） | 作者行话无技术枚举、章级覆写展开规整、附【恢复继承全书】 |
| `SHOT-V13-09` | **V-22** | Dark | `1024×768` | 编辑器顶栏目标字数进度微条（达标绿 / 超标琥珀） | 顶栏紧凑不挤压标题与保存按钮、暗色进度条与 `bg-btn-primary` 高对比 |
| `SHOT-V13-10` | **V-23** | Light | `1440×900` | 主编审稿抽屉（4 档特殊章标签 + 四维评分 + 批注双按钮） | 四维短名与 4 档标签零折行、批注【定位正文】【按批注精修】规整 |
| `SHOT-V13-11` | **V-23** | Dark | `1024×768` | 主编审稿短章 `100~299` 字 0-Token 快览 / 漂移 `409` 提示态 | 短章免 LLM 快览清晰；漂移 `409` 顶栏【重新审稿】引导醒目 |
| `SHOT-V13-12` | **V-24** | Dark | `1440×900` | 夜间墨纸 · 书架与项目总览（`ProjectDashboard` 109 处清理） | 零硬编码亮白块、主按钮 `bg-btn-primary` 暖白底深墨字 ≥15:1 |
| `SHOT-V13-13` | **V-24** | Dark | `1440×900` | 夜间墨纸 · 写作页（锁章紫横幅 + 对话 `bg-bubble-user`） | 纸面 `#24201C`、锁章 `#261E3B`/`#C4B5FD`、气泡 `#312B25` 全达 WCAG AA |
| `SHOT-V13-14` | **V-24** | Dark | `1440×900` | 夜间墨纸 · 关系图谱 Canvas（含孤立节点 `P2-03`） | Canvas 动态 Token 重绘无糊底黑字、孤立节点与边标签零重叠 |
| `SHOT-V13-15` | **V-25** | Light | `1024×768` | 窄屏专注单画布写作工作台（关闭抽屉态） | 主写作纸面计算宽 `>= 640px`、顶栏现【AI 搭档】【目录】、零横向溢出 |
| `SHOT-V13-16` | **V-25** | Dark | `1024×768` | 窄屏滑出【AI 搭档】左侧抽屉 + 遮罩（暗色） | 覆盖层宽度 `min(90vw,420px)` 平滑滑出、主画布不挤压变形 |
| `SHOT-V13-17` | **V-25** | Dark | `900×768` | 极窄分屏窗口写作画布与目录抽屉 | 仍满足正文宽 `>= 640px`、零横向溢出与顶栏按钮不重叠 |
| `SHOT-V13-18` | **V-26** | Light | `1440×900` | 0 书空书架去黑话默认态 + 【加载体验示例书】 | 零 6 类工程黑话、主次按钮层级清晰、【如何获取 API Key？】可展开 |
| `SHOT-V13-19` | **V-26** | Dark | `1024×768` | 展开「环境排查详情（开发者）」折叠区 + 一键复制 | 命令默认折叠、展开后暗色代码块与【复制】按钮清晰无溢出 |
| `SHOT-V13-20` | **V-27** | Light | `1440×900` | 纯本地创作统计页（4 概览卡 + SVG 柱图 + 隐私声明 + `C-81` 说明） | 绿色本机隐私声明、SVG 柱状图与 Top-5 素材分类清晰 |
| `SHOT-V13-21` | **V-27** | Dark | `1440×900` | 暗色本地创作统计（清空统计默认聚焦取消弹窗）+ Feature Flag 6 开关 | 暗色 SVG 网格与弹窗清晰；6 开关中文+阈值子行规整无变量名 |
| `SHOT-V13-22` | **V-27** | Light + Dark | `1024×768` | v1.2 留档 P2 回归合拍：`ExportModal(500px)` & `ForeshadowBoard` 收起按钮 | `Markdown (.md)` 单行不折行；伏笔待确认横幅「收起」单行横向不竖排 |

---

## 七、测试左移跨文档审计与护栏清单、执行命令基线与全量统计总览

### 7.1 测试左移跨文档审计与待裁定/护栏清单（5 份终版基准书交叉核验）

经交叉核验 `PRD v1.1.0`、`DESIGN.md v1.3.0`、`UI Spec v1.1.0`、`OPS v1.0.0` 与 `ARCH RFC v1.1.0`，**5 份基准书在核心业务逻辑、34 项错误码键名、6↔16 分类映射、单一 `PlagiarismGuard`、`writing_params` 结构、主编审稿三段门槛与 4 路 Worktree 文件边界上无任何 P0 阻塞冲突**。以下识别出 **6 项边缘口径漂移/研发护栏项**，提前交底 Stage 4 DEV 与 Stage 5/6 验收规避踩坑：

| 护栏编号 | 涉及文档 | 发现的边缘漂移 / 潜在歧义 | 测试左移裁定与 DEV/QA 统一执行护栏 |
| :---: | --- | --- | --- |
| **G-01** | `PRD §2.1` vs `PRD §3.2 / AC-13 / RFC §1.2` | `PRD §2.1` M3-2 概览表残留旧注「短卡化 ≤900 字防 `max_chars=1200` 截断」，而 `PRD §3.2 / AC-13` 与 `ARCH RFC §1.2 ADR-6` 已收口为 `≤ 500 字` + `max_chars=600` | **已按 PMO 统一裁定锁定**：27 份 `skill_refs/*.md` 顶部必守铁律短卡严格按 **`≤ 500 字`**、`context_blocks.py` `load_phase_refs` 按 **`max_chars=600`** 验收（忽略 `PRD §2.1` 概览表残留旧注） |
| **G-02** | `UI Spec §4.2` vs `PRD §3.2 / OPS C-68` | 编辑器顶栏目标字数进度条超标琥珀色阈值：`PRD §3.2` 与 `OPS C-68` 描述 `90%~120%` 绿、**超 `130%` 琥珀**（`121%~129%` 无定义）；`UI Spec §4.2` 定义 `<90%` / `90%~120%` / **`>120%` 琥珀**（无状态真空带） | **建议 DEV 按 `UI Spec §4.2` 连续区间实现**（`>120%` 即切 `bg-warn`，消除 `121%~129%` 颜色空洞），Hover 超标文案在 `>120%`（且在 `AC-11` 140% 实测点必现）稳定展示 |
| **G-03** | `DESIGN.md v1.3.0` vs `PRD §3.4` | `.dark` 语义色在 `PRD §3.4` 概览提及 `#E07A54` / `rgba(224,122,84,0.24)` / `#A78BFA`，而 `DESIGN.md v1.3.0 §2.1` 为保证 WCAG AA 升级锁定为 `--accent: #E68560`、`--highlight-pulse: rgba(230,133,96,0.26)`、`--locked: #C4B5FD` | **视觉色值唯一真相源为 `DESIGN.md v1.3.0`**，DEV 与 Stage 5/6 对比度核验统一以 `DESIGN.md v1.3.0` Token 值断言 |
| **G-04** | `ARCH RFC §3.2` vs `PRD / MCP` | 特殊章定位标签字段存在三个同义名：章级参数与 PRD 使用 `chapterPacingRole`，`POST /editor-review` 主字段写 `chapterTag`（兼容 `chapterPacingRole`），MCP 使用 `pacing_role` | **DEV 护栏**：Pydantic Schema 须使用 `AliasChoices("chapterTag", "chapterPacingRole")` 实现双向无损兼容；响应体字段名需在 WT-1/WT-2 与 WT-3/WT-4 之间严格对齐 |
| **G-05** | `OPS v1.0.0` vs `PRD v1.1.0 / UI Spec v1.1.0` | `OPS v1.0.0` 撰写于 B-01/B-05 增补前，因此 `C-61` / `C-70~C-73` 未单列高危 Hunk 排除全采 Toast、`100~299` 字短章快览提示、4 档特殊章标签与 `409 REVISION_CONFLICT` 漂移重审提示 | **零冲突补全**：主干文案严格执行 `OPS C-56 ~ C-85`，上述 B-01/B-05 增量提示统一以 `UI Spec v1.1.0`（§3.2、§5.2、§5.3）定稿文案验收 |
| **G-06** | `ARCH RFC §3.2 A` | `POST /api/projects/{pid}/revisions/{rid}/rewrite-plagiarism` 未显式写明「对非 `pending` 态修订调用」与「`plagiarismGuard=false` 时显式点击避重」的响应码 | **DEV 护栏**：非 `pending` 态调用须返既有 `409 REVISION_INVALID_STATE`；保留跨项目 `404`、`locked` `409 CHAPTER_LOCKED` 与无 Key `400 LLM_NOT_CONFIGURED` 拦截；用户手动显式点击【一键避重重写】应正常执行避重（不受自动检测总开关阻塞） |

### 7.2 Stage 5 自动化构建与回归命令基线（AC-32 全绿必跑）

```powershell
# 1. 后端全量测试（默认非 stub 模式）
uv run pytest apps/api/tests -q

# 2. 后端全量测试（stub 模式）
$env:WRITER_AGENT_LLM_MODE = "stub"; uv run pytest apps/api/tests -q; Remove-Item Env:WRITER_AGENT_LLM_MODE

# 3. 前端全部单元测试
npm --prefix apps/web test

# 4. 前端 TypeScript 严格类型检查
npm --prefix apps/web run typecheck

# 5. 前端非交互 ESLint 零错误门禁（AC-24）
npm --prefix apps/web run lint

# 6. 前端 Next.js 生产构建
npm --prefix apps/web run build
```

### 7.3 全量测试用例与截图覆盖统计总览

| 统计维度 | 分项明细 | 数量 / 覆盖率 |
| --- | --- | :---: |
| **第 2 节 `AC-01 ~ AC-32` 全量追溯矩阵** | `TC-V13-AC01-*` ~ `TC-V13-AC32-*`（正/反/边界全覆盖） | **56 条**（AC 32/32 = **100%**） |
| **第 3 节 专项一（M3-1 & 总编 `B-01 ~ B-05`）** | `TC-M31-*`（9 条）+ `TC-B01-* ~ TC-B05-*`（12 条） | **21 条**（B 5/5 = **100%**） |
| **第 4 节 专项二（M3-2 / M3-3 / M3-5 / 迁移 / P2）** | `TC-M32`（5）+ `TC-M33`（4）+ `TC-M35`（5）+ `TC-MIG`（2）+ `TC-P2`（4） | **20 条**（v1.2 P2 3/3 = **100%**） |
| **第 5 节 专项三（OPS 34 错误码 / 文案 / 事件 / 准入）** | `TC-OPS-ERR`（9）+ `TC-OPS-COPY`（6）+ `TC-OPS-EVT`（9）+ `TC-OPS-GATE`（8） | **32 条**（34 码 + 30 文案 + 9 事件 + 8 准入 = **100%**） |
| **第 6 节 专项四（浏览器双主题×双视口 E2E）** | `TC-E2E-01 ~ TC-E2E-09`（覆盖 `UI-15 ~ UI-21` 与 `V-19 ~ V-27`） | **9 条**（UI 7/7 = **100%**） |
| **唯一可执行测试用例总计** | 全量 `TC-*` 唯一定义（零重复编号） | **138 条** |
| **双主题 × 双视口 `V-19 ~ V-27` 必拍截图清单** | `SHOT-V13-01 ~ SHOT-V13-22`（Light+Dark × 1440+1024/900） | **22 张**（V 9/9 = **100%**） |
| **跨文档审计结论** | P0 冲突 = **0**；已记录边缘口径护栏项 `G-01 ~ G-06`（6 项） | **0 阻断冲突** |
