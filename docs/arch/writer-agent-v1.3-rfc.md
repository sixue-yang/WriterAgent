# WriterAgent v1.3 架构技术方案（RFC）与 Worktree 文件边界白名单

| 文档属性 | 内容 |
| --- | --- |
| **文档版本** | `v1.1.0`（Stage 2 联合评审增量定稿：已对齐 PRD `v1.1.0` `B-01~B-05`/`Q1~Q4`/`S-01~S-04` 与 UI `DESIGN.md v1.3.0` 27 组件暗色清单） |
| **创建日期** | 2026-12-26 |
| **责任人** | 系统架构师（`bot:系统架构师ARCH-AGY-DEV`） |
| **目标项目** | `C:\Project\WriterAgent`（仓库：`sixue-yang/WriterAgent`，基线：`main @ cc9a0d3` / `tag v1.2.0`） |
| **上游 PRD** | `docs/prd/writer-agent-v1.3-prd.md`（`v1.1.0`，覆盖 `M3-1 ~ M3-5`、`AC-01 ~ AC-32` 及总编 `B-01~B-05`） |
| **对齐设计** | `docs/design/DESIGN.md`（`v1.3.0`）& `docs/design/writer-agent-v1.3-ui-spec.md`（`UI-15 ~ UI-21` + 27 组件暗色清理清单） |
| **关联追踪** | `item:22`（WriterAgent 现象级优化 · 三期 v1.3） |
| **评审结论** | **`[通过]`**（锁死 7 项新增错误码、6 项关键 ADR、双引擎/防洗稿/审稿单完整契约与 4 路零重叠 Worktree 白名单，无 PRD 阻塞项） |

---

## 一、架构评估与技术选型

### 1.1 收官期架构目标与零重依赖原则

一/二期已建成「单一 LLM 真相源 + SQLite 三库并发基座 + 百章级动态记忆 V2 + 段落级红绿 Diff + 懒加载性能基线」体系。三期 v1.3 聚焦头号命题 **「标杆原文双提炼 → 风格+素材双引擎联合增文笔去 AI 味 → 溯源卡与防洗稿护栏 → 红绿 Diff 安全落盘」**，并补齐网文创作参数、主编四维审稿、夜间墨纸与窄屏抽屉、纯本地创作统计、Feature Flag 热开关与 ESLint 工程门禁。

**技术选型与零新增第三方依赖评估**：

| 能力域 | 选型决策 | 复用现有模块 / 标准库 | 为什么不引入新依赖 |
| --- | --- | --- | --- |
| **标杆原文双提炼（M3-1）** | 新增 `SourceExtractService`（`.txt`/`.md` 复用三编码探测 + `.docx` 复用 `python-docx` 纯文本抽取；规则 0-Token + 分块 LLM 双模式 + 30min TTL 预览缓存） | `txt_import_service.py`、`python-docx`、`StyleService`、`MaterialLibraryService`、`DynamicLLMClient` | 复用已有上传限额与编解码基础设施，零新包；预览缓存避免 commit 二次传大文件 |
| **双引擎融合修订（M3-1）** | `WorkflowService` + `RevisionService` 联合消费 `StyleService`（声音宪法/指纹/范例）与 `MaterialLibraryService`（6↔16 双向映射聚合召回+星标加权），透传 3 档 `polishIntensity`（`deep` 强制 5 禁改红线，全走 v1.2 Diff 护栏） | 既有 `WorkflowService`、`RevisionService`、`DiffService`、`DiagnosisService` | 通过可选依赖注入解耦，单库缺失自动降级为单引擎，兼容旧库 16 类与新库 6 类及全部既有测试 |
| **单一防洗稿引擎（M3-1 · B-01）** | 新增 `PlagiarismGuard` 作为全站唯一防洗稿引擎（`StyleService.scan_text` 统一复用并废弃旧 10 字孤立逻辑）：中文归一化 + 8-gram 倒排索引 + LCCS + 常见成语 & 本书专有名词白名单 + `<40` 字短段豁免重叠率 | Python 标准库 `re` / `collections` | 对 20–120 条参考片段单次校验 `< 15ms`（远低于 30ms 目标），消除 10 字/12 字双标准撕裂，零外部 NLP 依赖 |
| **每千字归一化 0-Token 计分（M3-1 · B-03）** | 升级 `StyleService.scan_text`：基数 `max(300, non_ws_chars)` + 每千字加权密度 + 现代大模型结构性 AI 腔三级赋权（含总编新增 10 条高频一级规则与 `「」『』`/`——` 兼容） | `services/style_service.py` | 确定性纯正则/统计，0 Token、毫秒级，兼容旧响应结构并向后兼容扩充字段 |
| **主编四维审稿单（M3-3 · B-05）** | 新增 `EditorReviewService` + `chapter_editor_reviews`（含 `chapter_content_hash` + 批注 20 字 `targetExcerpt` 防漂移）+ 三段字数门禁（`<100` 拦 / `100~299` 0-Token 快览 / `≥300` 完整四维）+ `chapterTag` 特殊章开关 | `DynamicLLMClient`、`WorkspaceService`、`WorkflowService`、`DiffService` | 与段落 Diff 共用 1-based 非空自然段切分、`locked` 409 门禁及 `409 REVISION_CONFLICT` 漂移校验，零重复造轮子 |
| **本地统计与 Feature Flag（M3-5）** | `workspace.db` 增量表 `writing_stats_daily` + `local_metric_events`（写章同事务 `< 0.5ms` 增量统计）；`<runtime_root>/feature_flags.json` 原子热读；前端纯 SVG 轻量图表 | `sqlite3`、复用 `LlmSettingsService` 版本号+mtime 热刷新模式、纯 React SVG | 严格遵守本地隐私红线（0 云端/0 第三方遥测 SDK），前端不引入 ECharts/Recharts 避免包体积膨胀 |
| **前端非交互 ESLint（M3-5）** | 新增 `apps/web/eslint.config.mjs`（基于已安装的 `eslint@9.17.0` + `eslint-config-next@15.1.0` + `@eslint/eslintrc` `FlatCompat`） | 既有 `apps/web/node_modules` | **零新增 npm 包**，非交互式直接跑通 `npm --prefix apps/web run lint` 0 Error |

### 1.2 针对 PRD `v1.1.0` 与总编 `B-01~B-05` 的 7 项关键架构锁死决议（ADR）

1. **数据库表/列名唯一口径锁死（对齐 PRD AC-26）**：
   - 网文创作参数：`projects.writing_params_json`（书级）与 `chapter_outlines.writing_params_override_json`（章级覆写），JSON 统一承载 `targetWordsPerChapter`、`povMode`、`povCharacterName`（S-01 支持章级覆写）、`platformPacing`、`goldenThreeChaptersGuard`、`customStyleNote`、`chapterPacingRole`（对外兼容 `chapterTag`：`regular | transition | volume_finale | book_finale`）；
   - 修订溯源与洗稿报告：`revisions.polish_intensity`（`light | medium | deep`）+ `revisions.provenance_json`（统一结构化 JSON，内含 `styleProfile`、`usedMaterials`、`beforeDeAiScore`/`afterDeAiScore`/`scoreDelta`、`resolvedCliches`、`plagiarismGuard`）；
   - 主编审稿表：`chapter_editor_reviews`（含 `chapter_content_hash` 与批注 `targetExcerpt` 前 20 字防漂移校验）；
   - 本地隐私统计表：`writing_stats_daily` + `local_metric_events`；
   - 本地功能开关：`<runtime_root>/feature_flags.json`（与 `llm_settings.json` 同目录、同原子写 + 版本号热生效架构）。
2. **`context_blocks.py` 6000 Token 预算与视角/平台硬锚点（B-04 / S-01 / Q3）**：
   - `writing_params` 以 **`P1 (required=True, <= 180 tokens)`** 注入，内含 `third_limited` 3 条铁律（禁切非 POV 角色不可见场景、禁写非 POV 角色未言明心理独白、非 POV 意图仅通过动作/表情/语气外化）与三大平台硬锚点（`qidian_deep` 重世界观细节与伏笔铺陈/禁廉价装逼打脸、`fanqie_fast` 开局 300 字亮冲突与每 800 字有小爽点、`jjwxc_emotion` 重情感拉扯与潜台词）；
   - P0（`constitution <= 300` + `author_notes <= 800`）+ P1（`writing_params <= 180` + `style_anchor <= 600` + `chapter_outline`）后留足 `> 4000 tokens` 给 P2（`story_core+world_iron_rules <= 800` + `previous_tail <= 550`）与 P3（`characters+character_states <= 1100` + `recent_summaries <= 600`，合计 `3050 tokens`），数学保证 **P0~P3 绝不互相挤出**。
3. **单一防洗稿引擎与高危 Hunk 熔断（B-01）**：
   - `PlagiarismGuard` 为全站唯一防洗稿引擎，统一读取 `FeatureFlagsService.plagiarismMaxConsecutiveChars`（默认 `12`，可配 `8..20`）；`style_service.scan_text` 必须复用 `PlagiarismGuard`，**废弃旧 10 字孤立 N-gram 逻辑**；
   - 命中 `level == "high"` 且开启 `plagiarismGuard` + `plagiarismAutoRewrite` 时，**严格最多触发 1 次**带重合片段黑名单的 LLM 避重重写并复检；若仍高危则如实下发 `level="high"`，并在 Diff 每个 Hunk 上标注 `plagiarismLevel`（前端默认取消勾选 `level="high"` Hunk 且排除在【全部采纳】外，仅允许作者显式确认或触发【一键避重重写】）。
4. **防洗稿短段与专有名词免误杀白名单（B-01）**：
   - `< 40` 个有效字符的短段（如单句对话/短动作句）**豁免 8-gram 重叠率判定**，仅按连续匹配字数判定；
   - 自动将当前项目的 `characters.name`、`characters.aliases`、`lore_entries.name`、`lore_entries.aliases`（本书自有角色名/别名/地名/词条专名）与内置 4 字及以下常见中文成语/套语（如 `不由自主`、`毫不犹豫`、`小心翼翼`、`若无其事`、`大吃一惊`、`面色一变` 等）加入免误杀白名单，彻底避免正常对话与同书专名触发假高危。
5. **体验示例书幂等安全**：`POST /api/projects/seed-demo` 始终创建独立 `project-<uuid>` 副本（重名自动追加序号，如 `雾港回声（体验版）`、`雾港回声（体验版）(2)`），绝不覆盖或清空用户已有任何项目，且不触发后台 LLM 摘要提取，创建章节传 `record_stats=False` 严禁虚增当日码字统计。
6. **`context_blocks.py` 与 27 份 `skill_refs/*.md` 双上限统一（B-04）**：
   - 保留全部 27 个原文件名与 `PHASE_REFS` 索引 100% 向后兼容；
   - 将 `context_blocks.py` 中 `load_phase_refs` 的截断上限从 `max_chars=450` 放宽至 **`max_chars=600`**，并将全部 27 份 `skill_refs/*.md` 顶部「必守铁律短卡」严格压缩至 **`≤ 500` 字**，数学保证 `context_blocks.py(600)` 与 `prompt_loader.py(2400)` 双路径 **100% 零腰斩**，且 `writing_params` 与 27 份指南零规则冲突。
7. **6↔16 素材分类全兼容、`deep` 五禁改红线与审稿三段门槛（B-02 / B-03 / B-05）**：
   - 锁死 6↔16 双向完整映射表（`环境渲染` 含 `感官描写`），`DiagnosisService` 与 `MaterialLibraryService.search()` 同步双向展开，实现旧库 16 类与新库 6 类混合召回 0 漏查；
   - `deep` 档强制锁死 5 条禁改红线（事实时间线 / 已埋伏笔与关键道具 / 角色生死伤势境界 / 当前章 POV / 核心对白立场与信息量），全部 3 档写回统一走 v1.2 Diff 护栏（N-1/N+1 语境 + `>40%` 骤降拦截 + `before_snapshot` 回滚 + `locked` 409）；
   - 主编审稿单落实 `<100` 报错 / `100~299` 0-Token 免费快览 / `≥300` 完整四维 LLM 审稿三段门禁，并以 `chapter_content_hash` + 批注 `targetExcerpt` 校验防正文漂移错位精修（失配返 `409 REVISION_CONFLICT`）。

---

## 二、数据模型与存储变更

### 2.1 `workspace.db` 幂等迁移（`_migrate_v6`）

在 `WorkspaceService._init_schema()` 紧接 `_migrate_v5()` 后追加 `_migrate_v6()`，全部采用 `PRAGMA table_info` 探测与 `CREATE TABLE/INDEX IF NOT EXISTS`，对 v1.2 存量库 100% 无损平滑升级（AC-26）。

#### 1. 存量表扩列
| 表名 | 增量变更（幂等 `ADD COLUMN`） | 说明 |
| --- | --- | --- |
| `projects` | `writing_params_json TEXT NOT NULL DEFAULT '{}'` | 书级默认网文创作参数 JSON |
| `chapter_outlines` | `writing_params_override_json TEXT NOT NULL DEFAULT '{}'` | 章级覆写网文参数 JSON（缺省字段自动继承书级） |
| `revisions` | `polish_intensity TEXT NOT NULL DEFAULT 'medium'`<br>`provenance_json TEXT NOT NULL DEFAULT '{}'` | 润色力度与借鉴溯源/防洗稿/改前改后 AI 味得分审计元数据 |

#### 2. 新增 3 张持久化表
```sql
-- 1) 主编级四维审稿单持久化表（M3-3）
CREATE TABLE IF NOT EXISTS chapter_editor_reviews (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    chapter_id TEXT NOT NULL,
    chapter_content_hash TEXT NOT NULL DEFAULT '',
    overall_score INTEGER NOT NULL DEFAULT 0,
    dimensions_json TEXT NOT NULL DEFAULT '{}',
    summary TEXT NOT NULL DEFAULT '',
    annotations_json TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL DEFAULT 'llm',
    created_at TEXT NOT NULL,
    FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY(chapter_id) REFERENCES chapters(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_editor_reviews_proj_ch_created
    ON chapter_editor_reviews(project_id, chapter_id, created_at DESC);

-- 2) 纯本地每日码字增量统计表（M3-5 · 零正文/零书名）
CREATE TABLE IF NOT EXISTS writing_stats_daily (
    date_key TEXT NOT NULL,
    project_id TEXT NOT NULL,
    words_added INTEGER NOT NULL DEFAULT 0,
    words_deleted INTEGER NOT NULL DEFAULT 0,
    net_words INTEGER NOT NULL DEFAULT 0,
    saves_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(date_key, project_id)
);
CREATE INDEX IF NOT EXISTS idx_writing_stats_date
    ON writing_stats_daily(date_key DESC);

-- 3) 纯本地脱敏效能事件计数表（M3-5 · 零正文/零书名/零密钥）
CREATE TABLE IF NOT EXISTS local_metric_events (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    project_id TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    numeric_value REAL NOT NULL DEFAULT 0,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_local_metrics_type_created
    ON local_metric_events(event_type, created_at DESC);
```

- **增量码字记录低开销钩子**：在 `WorkspaceService.create_chapter` 与 `update_chapter` 同一写事务内计算 `delta = new_non_ws_chars - old_non_ws_chars`，当 `delta != 0` 时 `UPSERT writing_stats_daily`（耗时 `< 0.5ms`，绝不拖慢保存接口，且导入旧稿/示例书可传 `record_stats=False` 避免虚增当日码字量！）。
- **级联清理补齐**：
  - `delete_project(project_id)` 事务内追加清理 `chapter_editor_reviews`、`writing_stats_daily`、`local_metric_events`；
  - `delete_chapter(project_id, chapter_id)` 事务内追加清理 `chapter_editor_reviews`。

### 2.2 `materials.db` 幂等迁移（`MaterialLibraryService._migrate_v2`）

| 表名 | 增量变更 | 说明 |
| --- | --- | --- |
| `material_libraries` | `source_mode TEXT NOT NULL DEFAULT 'import'`<br>`source_work TEXT NOT NULL DEFAULT ''` | 区分 `import` / `rule_extract` / `llm_extract` 来源与源书名 |
| `materials` | `source_type TEXT NOT NULL DEFAULT 'import'`<br>`pain_points TEXT NOT NULL DEFAULT '[]'`<br>`is_starred INTEGER NOT NULL DEFAULT 0` | 来源类型、适用痛点标签数组、星标置顶（P1 检索加权 `+8`） |

### 2.3 `<runtime_root>/feature_flags.json`（`FeatureFlagsService`）

```json
{
  "autoMemorySync": true,
  "wordCountDropGuard": true,
  "wordCountDropThresholdPct": 40,
  "llmDeepExtraction": true,
  "plagiarismGuard": true,
  "plagiarismAutoRewrite": true,
  "plagiarismMaxConsecutiveChars": 12,
  "autoFollowCanvas": true,
  "editorReviewEnabled": true
}
```
- 采用 `threading.RLock` + 临时文件原子替换（`tmp.replace(path)`）+ 内存版本号/`mtime_ns` 校验实现跨服务零重启热生效；未落盘时由默认值 + 环境变量（如 `WRITER_ENABLE_AUTO_MEMORY_SYNC=0`）合成初始态。

---

## 三、接口与通信契约（REST / MCP / 错误码唯一真相源）

### 3.1 全站错误码清单（v1.3 新增 7 项，总计 34 项零增量漂移）

> 沿用 v1.1（13 项）+ v1.2（14 项）共 27 项错误码保持不变（其中正文漂移失配直接复用既有 `409 REVISION_CONFLICT`，不增新码）；v1.3 新增锁定 **7 项错误码**，统一响应体 `{"detail": "可读中文说明", "code": "ERROR_CODE"}`：

| HTTP 状态码 | 锁定错误码 `code` | 触发场景 | 建议默认中文 `detail`（已与 OPS 终审口径对齐） |
| :---: | --- | --- | --- |
| `400` | `SOURCE_TEXT_TOO_SHORT` | 标杆原文上传/粘贴有效字符 `< 150` 字 | 参考原文不足 150 字，请上传或粘贴更完整的样章片段后再提炼。 |
| `404` | `EXTRACT_PREVIEW_EXPIRED` | 原文提炼 `commit` 传入的 `previewId` 不存在或超 30min 过期 | 本次提炼预览已过期，请重新上传原文生成预览。 |
| `400` | `MATERIAL_INVALID_CATEGORY` | 提交素材条目的 `category` 不在 6 大标准类及兼容白名单 | 素材分类无效，请从六大标准文笔分类中选择。 |
| `400` | `WRITING_PARAMS_INVALID` | `povMode`、`platformPacing` 或 `chapterPacingRole`/`chapterTag` 枚举值非法 | 创作参数设置无效，请检查视角、平台节奏或章节定位选项。 |
| `400` | `CHAPTER_TOO_SHORT_FOR_REVIEW` | 触发主编审稿时章节非空白正文 `< 100` 字 | 当前章节不足 100 字，先多写几段再请主编审稿吧。 |
| `404` | `EDITOR_REVIEW_ANNOTATION_NOT_FOUND` | 按批注精修传入的 `reviewId`/`annotationId` 不存在或跨项目越权 | 未找到对应的审稿批注，请刷新审稿单后重试。 |
| `403` | `FEATURE_DISABLED` | 调用已被作者在「功能开关与护栏」关闭的能力（如 `editorReviewEnabled=false`） | 该功能已在设置中被关闭，如需使用请前往「功能开关与护栏」开启。 |

### 3.2 新增与变更 REST API 契约

#### A. M3-1 原文双提炼、6↔16 双向映射、双引擎修订、单一防洗稿与归一化体检（B-01 / B-02 / B-03 / S-02 / S-04）
| 方法与路径 | 入参 | 出参与关键约束 |
| --- | --- | --- |
| `POST /api/materials/extract-from-source/preview` | `multipart/form-data`：`file?`（`.txt`/`.md`/`.docx`，流式 ≤10MB）或 `textContent?`；`mode: "rule"\|"llm" = "rule"`；`extractStyle: bool = True`；`extractMaterials: bool = True`；`name?`；`sourceWork?`；`projectId?` | 校验扩展名（`400 UPLOAD_INVALID_TYPE`）、流式 10MB（`413 UPLOAD_TOO_LARGE`）、解码（`400 IMPORT_ENCODING_UNSUPPORTED`）、有效长度 ≥150 字（`400 SOURCE_TEXT_TOO_SHORT`）；`mode="llm"` 未配 Key 返 `400 LLM_NOT_CONFIGURED`（LLM 超时/单批异常返 `llmFallbackSuggested: true` 不丢规则结果）；**质量门禁（B-02 / S-04）**：0-Token 规则兼容 `“”`/`「」`/`『』` 与破折号 `——`，`qualityScore < 45` 条目默认 `isNoise=true, selected=false`；LLM 模式仅输出 `<= 80` 字且**去专名化**（剥离原书人名/地名/功法名）的技法微示例；返回 `{ previewId, mode, sourceName, charCount, llmCandidateCount, stylePreview, materialItems: [{ tempId, category, text, usage, painPoints, avoidAiWords, qualityScore, copyRisk, isNoise, noiseReason, selected }], categoryCounts, noiseCount, llmWarning? }` |
| `POST /api/materials/extract-from-source/commit` | `{ previewId, projectId?, autoBindToProject?: bool = True, extractStyle: bool, styleName?, extractMaterials: bool, libraryName?, items: [{ tempId, selected, category, text, usage, painPoints?, avoidAiWords? }] }` | 校验 `previewId`（`404 EXTRACT_PREVIEW_EXPIRED`）、所有选中条目分类（`400 MATERIAL_INVALID_CATEGORY`）及**单次入库选中条数 `<= 80` 条**（超限返 `422 VALIDATION_ERROR`，B-02）；分别落库 `styles.db` 与 `materials.db`；若提供 `projectId` 且 `autoBindToProject=true` 自动绑定风格包 + 关联并激活素材库；返回 `{ ok: true, styleProfile?, materialLibrary?, boundToProject: bool }` |
| `PATCH /api/materials/items/{item_id}/star` | `{ starred: bool }` | P1 单条文笔素材星标置顶（检索加权 `+8`），返回 `{ id, isStarred }` |
| `POST /api/workflows/fusion-revision` *(扩展)* | 既有字段 + `polishIntensity?: "light"\|"medium"\|"deep" = "medium"` + `styleProfileId?: str` + `reviewAdvice?: str` | 联合检索 `styles.db` + `materials.db`（6↔16 双向映射零漏查）；**`deep` 档强制注入 5 条不可篡改红线**（禁改既定事实与时间线 / 禁改已埋伏笔与关键道具 / 禁改角色生死伤势境界 / 禁改当前章 POV / 禁改核心对白立场与信息量）；**全部 3 档强制走 v1.2 Diff 护栏**（N-1/N+1 只读语境 + `>40%` 骤降拦截 + `before_snapshot` 6.5s 回滚 + `409 CHAPTER_LOCKED`，严禁静默覆盖）；执行单一 `PlagiarismGuard`（必要时最多 1 次自动避重）并计算改前/改后归一化 AI 味得分，写入 `revisions.polish_intensity` 与 `provenance_json`；响应 `revisionRecord` 与 `GET /revisions/{rid}/diff` 均带完整 `provenance` 及 **每条 Hunk 级 `plagiarismLevel` / `plagiarismMatches`** |
| `POST /api/projects/{pid}/revisions/{rid}/rewrite-plagiarism` *(新增 · B-01)* | `{ hunkIds?: string[] }`（空则默认重写全部 `plagiarismLevel="high"` Hunk） | 校验跨项目 IDOR（`404`）与 `locked`（`409 CHAPTER_LOCKED`）、未配 Key（`400 LLM_NOT_CONFIGURED`）；携带重合片段黑名单针对高危 Hunk 执行**一键避重重写**并经 `PlagiarismGuard` 复检，生成/更新对应 `pending` 修订稿的 Diff 与 `provenance`，返回 `{ revision, diff }` |
| `POST /api/styles/scan` *(向后兼容扩展 · B-01 / B-03 / S-04)* | 既有 `ScanStyleRequest` | 升级为每千字归一化计分 + 3 级现代大模型结构性 AI 腔规则（含总编新增 10 条高频一级规则与 `「」『』`/`——` 标点兼容）；**防洗稿校验统一复用 `PlagiarismGuard`**（废弃旧 10 字孤立逻辑，同步读取 `plagiarismMaxConsecutiveChars`、短段 `<40` 字豁免重叠率与本书角色/词条专名白名单）；保留全部既有字段，新增 `effectiveChars: int`、`weightedDensityPer1k: float`、`scoringVersion: "v1.3-per1k"`，每条 `aiHits[]` 增 `tier: 1\|2\|3`、`densityPer1k: float`、`exempt: bool` |

**B-02 锁死：6 大标准文笔分类 ↔ 旧库 16 细分类型完整双向映射表**（`DiagnosisService` 与 `MaterialLibraryService.search()` 强制共用，确保混合召回 0 漏查）：

| v1.3 6 大标准类 | 双向映射的存量 16 细分类型 |
| --- | --- |
| `环境渲染` | `环境描写`、`环境烘托`、`感官描写` |
| `动作打斗` | `动作描写`、`状态描写` |
| `神态心理` | `心理描写`、`人物描写`、`情感表达` |
| `对话潜台词` | `对话标签`、`对话技巧` |
| `情绪张力与反转` | `转折铺垫`、`高潮描写`、`开篇引入`、`结尾收束` |
| `金句比喻` | `修辞技巧`、`侧面烘托` |

**B-03 锁死：`style_service.py` 新增 10 条现代大模型高频一级 AI 腔规则**（单次权重 `10 ~ 14`，计入每千字归一化密度）：
1. `这不仅仅是一次[^，。！？]{1,18}更是一场`（及 `不仅是…更是…` 高频递进总结）
2. `唇角微微上扬` / `嘴角勾起一抹`
3. `眼底闪过一抹`
4. `空气中弥漫着一种[^，。！？]{1,12}的气息`
5. `仿佛在诉说着什么`
6. `一时间，整个[^，。！？]{1,10}陷入了死一般的寂静`
7. `心中涌起一股难以言喻的`
8. 连续 `>= 3` 句同构对话标签（如连续出现 `某某说道`/`某某开口道`/`某某淡淡道`）
9. 高频 `喉结上下滚动`（每千字出现 `>= 2` 次触发）
10. 章末升华总结段（末段出现 `命运的齿轮`、`新的征程`、`一切才刚刚开始`、`终将` 等总括式尾句）
> 同步要求（S-04）：`style_service.py` 与 `diagnosis_service.py` 的对话占比/短句切分规则同时识别双引号 `“”`、直角引号 `「」『』` 与破折号对话 `——`。

**`provenance` 与 Hunk 级防洗稿结构化契约（`RevisionRecordResponse.provenance` & `RevisionDiffResponse`）**：
```json
{
  "provenance": {
    "polishIntensity": "medium",
    "beforeDeAiScore": 62,
    "afterDeAiScore": 89,
    "scoreDelta": 27,
    "resolvedCliches": ["眼神微冷", "空气仿佛凝固"],
    "styleProfile": { "id": "style-xxx", "name": "民国冷峻", "keyRules": ["短句切镜", "克制留白"] },
    "usedMaterials": [
      { "id": "mat-1", "libraryName": "雾港描写集", "category": "动作打斗", "usage": "用动作停顿替代直说紧张", "snippetPreview": "他指节在枪托上顿了半秒…" }
    ],
    "missingEngineHint": null,
    "plagiarismGuard": {
      "level": "safe | medium | high",
      "maxConsecutiveChars": 4,
      "overlapRatio": 0.03,
      "autoRewritten": false,
      "thresholdChars": 12,
      "matches": [
        { "sourceType": "style | material", "sourceName": "民国冷峻", "matchedText": "...", "charLen": 14 }
      ]
    }
  },
  "hunks": [
    {
      "id": "hunk-1",
      "plagiarismLevel": "safe | medium | high",
      "plagiarismMatches": [
        { "sourceType": "style | material", "sourceName": "民国冷峻", "matchedText": "...", "charLen": 14 }
      ]
    }
  ]
}
```
> **前端联动契约（B-01 / S-02）**：溯源卡在 `plagiarismGuard.level === "safe"` 时默认折叠为单行摘要，`medium`/`high` 自动展开；`plagiarismLevel === "high"` 的 Hunk 在 Diff 面板默认**取消勾选**并自动排除在【全部采纳】之外。

#### B. M3-2 网文创作参数控制面（B-04 / S-01 / Q3）
| 方法与路径 | 入参 | 出参与关键约束 |
| --- | --- | --- |
| `GET /api/projects/{pid}/writing-params` | `?chapterId=` | 校验项目/章节归属（`404`），返回 `{ bookParams, chapterOverride, effectiveParams }` |
| `PUT /api/projects/{pid}/writing-params` | `{ targetWordsPerChapter(500..15000), povMode, povCharacterName(<=40), platformPacing, goldenThreeChaptersGuard, customStyleNote(<=200) }` | 非法枚举返 `400 WRITING_PARAMS_INVALID`，数值越界返 `422 VALIDATION_ERROR`，返回更新后 `{ bookParams, effectiveParams }` |
| `PUT /api/projects/{pid}/chapters/{cid}/writing-params` | 全字段可选（支持 `povCharacterName` 与 `chapterPacingRole`/`chapterTag: "regular"\|"transition"\|"volume_finale"\|"book_finale"` 章级覆写；传 `null` 清除覆写恢复继承） | 同上校验 + 跨项目 IDOR 校验（`404`），返回 `{ bookParams, chapterOverride, effectiveParams }` |

#### C. M3-3 主编级四维审稿单（B-05 / Q4 / S-03）
| 方法与路径 | 入参 | 出参与关键约束 |
| --- | --- | --- |
| `GET /api/projects/{pid}/chapters/{cid}/editor-review` | — | 返回 `{ review: EditorReviewResponse \| null, previousOverallScore: int \| null, contentDrifted: bool, quickMetrics: { wordCount, targetWords, targetProgressPct, deAiScore, hasEndingHookSignal } }` |
| `POST /api/projects/{pid}/chapters/{cid}/editor-review` | `{ chapterTag?: "regular"\|"transition"\|"volume_finale"\|"book_finale" }` *(别名兼容 `chapterPacingRole`，缺省继承章级参数或 `"regular"`)* | 若 `editorReviewEnabled=false` 返 `403 FEATURE_DISABLED`；**三段字数门槛（B-05）**：① 非空白正文 `< 100` 字返 `400 CHAPTER_TOO_SHORT_FOR_REVIEW`；② **`100 ~ 299` 字不调用 LLM**，直接返 `200 { reviewMode: "quick_preview", review: null, quickMetrics, hint: "正文满 300 字后可开启主编四维深度审稿" }`；③ **`≥ 300` 字**校验 Key（`400 LLM_NOT_CONFIGURED`）后执行完整四维 LLM 审稿（上下文强制注入：1-based 编号正文 + 章纲 + 角色及前 `N-1` 状态 + **全部 `author_notes` 禁忌便签** + **本章活跃伏笔摘要** + `writing_params` + `chapterTag`）。**评分权重与封顶**：OOC `25%`（存在 `critical` 级 OOC 则 `overallScore` 强制封顶 `<= 65`）、节奏爽点 `30%`、密度注水 `25%`、末 300 字钩子 `20%`（`regular` 对伪钩子倒扣；`volume_finale`/`book_finale` 自动切换为收束余韵标准）。落库 `chapter_editor_reviews` 时强制写入 `chapter_content_hash`（SHA-256）及每条批注 `targetExcerpt`（目标段前 20 字）与 `reviewMode: "full_llm"` |
| `POST /api/projects/{pid}/chapters/{cid}/editor-review/polish-annotation` | `{ reviewId, annotationId, polishIntensity?: "light"\|"medium"\|"deep" = "medium" }` | 校验 `locked`（`409 CHAPTER_LOCKED`）与批注归属（`404 EDITOR_REVIEW_ANNOTATION_NOT_FOUND`）；**正文漂移校验（B-05）**：比对当前章节 `chapter_content_hash` 或 `paragraphIndex` 对应段落前缀与 `targetExcerpt`——若均失配则严禁错位改段，立即返回 **`409 REVISION_CONFLICT`** 提示重新审稿；校验通过后取目标段 + `N-1`/`N+1` 只读语境 + `actionableAdvice` 调用 M3-1 双引擎产出 `pending` 候选稿，返回 `{ revision, diff }` |

#### D. M3-4 示例书 & M3-5 本地统计、Feature Flag
| 方法与路径 | 入参 | 出参与关键约束 |
| --- | --- | --- |
| `POST /api/projects/seed-demo` | `{}` | 幂等创建独立可编辑示例书副本《雾港回声（体验版）》（含 1 卷 3 章 + AI 味可测段 + 预置 `pending` 候选 Diff + 2 角色/1 关系/2 伏笔/2 词条，不覆盖已有书稿，不触 LLM，写章传 `record_stats=False` 不虚增统计），返回轻量 `WorkspaceResponse` |
| `GET /api/stats/local` | `?days=7\|30&projectId=` | 纯本地 SQLite 聚合，返回 `{ days, todayWords, yesterdayWords, todayDelta, periodTotalWords, dailySeries: [{ date, netWords, wordsAdded, savesCount }], chapterTargetHitRate, deAiAvgBefore, deAiAvgAfter, deAiSampleCount, diffTotalCount, diffAcceptRate, diffRollbackRate, plagiarismInterceptCount, topMaterialCategories: [{ category, count }], styleUsageCount }` |
| `DELETE /api/stats/local` | — | 仅清空 `writing_stats_daily` 与 `local_metric_events`，返回 `{"status": "cleared"}`（零触碰小说业务表） |
| `GET /api/settings/feature-flags` | — | 返回完整 `FeatureFlagsResponse` |
| `PUT /api/settings/feature-flags` | 局部或全量 `FeatureFlagsUpdateRequest` | 校验 `wordCountDropThresholdPct ∈ [20, 70]`、`plagiarismMaxConsecutiveChars ∈ [8, 20]`（越界 `422`），原子写盘并即时热生效 |

### 3.3 新增 MCP 工具契约（`mcp/server.py`）
1. `get_writing_params(project_id: str, chapter_id: str = "")` → 返回 `{ ok, bookParams, chapterOverride, effectiveParams }`。
2. `update_writing_params(project_id: str, chapter_id: str = "", target_words_per_chapter: int | None = None, pov_mode: str | None = None, pov_character_name: str | None = None, platform_pacing: str | None = None, golden_three_chapters_guard: bool | None = None, custom_style_note: str | None = None, chapter_pacing_role: str | None = None)` → 严格枚举/范围校验，非法返 `{ ok: False, code, error }`。
3. `review_chapter_as_editor(project_id: str, chapter_id: str, pacing_role: str = "regular")` → 复用 `EditorReviewService`，严格遵循 `editorReviewEnabled`、`chapterTag`/`pacing_role`、`100/300` 三段门槛与 `LLM_NOT_CONFIGURED` 约束。
4. `extract_materials_from_text(project_id: str, sample_text: str, name: str = "", mode: str = "rule", extract_style: bool = True, extract_materials: bool = True)` → 供外部 MCP 客户端直接体验标杆文本双提炼，受 ≥150 字、≤80 条与分类枚举校验。

---

## 四、安全、性能与可观测性要求

1. **上传与解析安全**：`POST /api/materials/extract-from-source/preview` 严守 10MB 流式分块计数（`413`）、扩展名白名单（`.txt`/`.md`/`.docx`）、UUID 临时文件 `finally` 清理、`.docx` 仅抽取 `doc.paragraphs` 纯文本；预览缓存上限 20 条 / 30min TTL 自动驱逐防内存泄漏。
2. **隐私红线与本地零外传**：`writing_stats_daily` 与 `local_metric_events` 严禁存入章节正文、书名、角色名、API Key 或文件路径；前端统计页零第三方脚本、零外部网络请求（AC-22）。
3. **跨项目隔离与定稿锁零回退**：所有新增端点强制校验 `project_id` 归属（越权 `404 RESOURCE_NOT_FOUND`）；`polish-annotation`、`fusion-revision` Diff 应用与回滚 100% 受 `409 CHAPTER_LOCKED` 保护（AC-28）。
4. **性能底线**：
   - `PlagiarismGuard.check()` 单次耗时 `< 30ms`；
   - `writing_stats_daily` 写章增量聚合耗时 `< 0.5ms`；
   - 100 章 × 3000 字项目 `GET /api/workspace` 保持 `< 120 KB` / `< 300ms`，轻量 SSE `< 512 B`（AC-27）。
5. **非交互 ESLint 基线**：`apps/web/eslint.config.mjs` 使用 `FlatCompat` 继承 `next/core-web-vitals` 与 `next/typescript`，合理配置 `react-hooks/exhaustive-deps` 等规则级别确保全仓 `npm --prefix apps/web run lint` 退出码 `0`（0 Error）且不破坏现有 61 条前端单测与 `npm run build`（AC-24/AC-32）。

---

## 五、Orca Worktree 拆分与文件边界矩阵（Stage 3 零冲突铁律）

### 5.1 两波四 Worktree 零重叠拓扑

```mermaid
flowchart LR
    M["main @ cc9a0d3 (v1.2.0)"] --> W1["WT-1: feat/v13-be-core-engines\n(v6迁移+双提炼/双引擎/防洗稿/归一化+主编审稿+参数/统计/Flags+27份skill_refs)"]
    M --> W3["WT-3: feat/v13-fe-theme-core-lint\n(ESLint基线+.dark墨纸主题+Types/API/Store+Diff溯源防洗稿+编辑器力度/进度/审稿抽屉)"]
    W1 -->|"合入1"| M1["整合点 A"]
    W3 -->|"合入2"| M1
    M1 --> W2["WT-2: feat/v13-be-api-mcp-wiring\n(deps/main总装+全部新增与变更Routers+DSH参数注入+MCP v1.3工具)"]
    M1 --> W4["WT-4: feat/v13-fe-wizards-stats-polish\n(原文双提炼向导+参数/统计/Flags面板+去黑话/示例书/窄屏抽屉+全站暗色与v1.2 P2清零)"]
    W2 -->|"合入3"| FIN["v1.3 集成验收 (pytest双模式 + 前端单测 + lint + tsc + build + 双主题双视口QA)"]
    W4 -->|"合入4"| FIN
```

> **零冲突铁律**：4 个子 Worktree 的 Allowed Paths **完全互斥（零文件交集）**。Wave 1（WT-1 + WT-3）基于 `main @ cc9a0d3` 并行启动并各自独立过测；Wave 2（WT-2 + WT-4）在 Wave 1 合入后 Rebase 并行启动，彻底杜绝并发合入冲突。

### 5.2 文件边界白名单矩阵（已核验 100% 覆盖 B-01~B-05 与 UI 27 组件暗色清单，零交集）

| 子任务 ID | 子 Worktree 分支名 | 允许修改/新建的文件白名单（Allowed Paths） | 禁止触碰范围（Forbidden Paths） | 依赖关系 |
| --- | --- | --- | --- | --- |
| **WT-1** | `feat/v13-be-core-engines` | `apps/api/writer_agent_api/schemas.py`<br>`apps/api/writer_agent_api/services/feature_flags_service.py` *(新建)*<br>`apps/api/writer_agent_api/services/plagiarism_guard.py` *(新建 · 单一防洗稿引擎)*<br>`apps/api/writer_agent_api/services/source_extract_service.py` *(新建 · 0-Token/LLM 质量门禁+S-04)*<br>`apps/api/writer_agent_api/services/editor_review_service.py` *(新建 · 三段门槛+防漂移)*<br>`apps/api/writer_agent_api/services/stats_service.py` *(新建)*<br>`apps/api/writer_agent_api/services/demo_seed_service.py` *(新建)*<br>`apps/api/writer_agent_api/services/workspace_service.py`<br>`apps/api/writer_agent_api/services/material_library_service.py` *(6↔16 双向映射)*<br>`apps/api/writer_agent_api/services/diagnosis_service.py` *(B-02 6↔16 双向映射 + S-04 `「」『』`)*<br>`apps/api/writer_agent_api/services/style_service.py` *(复用 `PlagiarismGuard` + 新增 10 条一级 AI 腔)*<br>`apps/api/writer_agent_api/services/revision_service.py`<br>`apps/api/writer_agent_api/services/workflow_service.py` *(`deep` 五禁改红线 + 全走 v1.2 Diff)*<br>`apps/api/writer_agent_api/services/diff_service.py` *(每 Hunk `plagiarismLevel`/`plagiarismMatches`)*<br>`apps/api/writer_agent_api/services/memory_sync_service.py`<br>`apps/api/writer_agent_api/knowledge/context_blocks.py` *(`load_phase_refs` `max_chars=600` + P1 参数/视角/平台硬锚点)*<br>`apps/api/writer_agent_api/llm/prompts.py`<br>`apps/api/writer_agent_api/llm/skill_refs/*.md` *(全部 27 份保留原名，顶部必守铁律短卡压缩至 `≤ 500` 字)*<br>`apps/api/tests/test_v13_engines_and_migration.py` *(新建)* | 严禁修改：`deps.py`、`main.py`、`dsh_runner.py`、`mcp/server.py`、全部 `routers/**`、全部 `apps/web/**`、`docs/**` | 无（基于 `main @ cc9a0d3` 立即启动，Wave 1 合入） |
| **WT-3** | `feat/v13-fe-theme-core-lint` | `apps/web/eslint.config.mjs` *(新建)*<br>`apps/web/tailwind.config.ts` *(含 `btn-primary` / `bubble-user` 等 `.dark` 语义 Token)*<br>`apps/web/src/app/globals.css`<br>`apps/web/src/app/layout.tsx` *(防白闪 + 暗色语义类)*<br>`apps/web/src/app/not-found.tsx` *(暗色语义类清理 6 处)*<br>`apps/web/src/lib/theme.ts` *(新建)*<br>`apps/web/src/types/workspace.ts`<br>`apps/web/src/lib/api/writer-agent-api.ts`<br>`apps/web/src/stores/workspace-store.ts`<br>`apps/web/src/components/ui/ThemeToggle.tsx` *(新建)*<br>`apps/web/src/components/ui/confirm-dialog.tsx` *(暗色 + `bg-btn-primary` 适配)*<br>`apps/web/src/components/ui/toast.tsx` *(暗色语义类适配)*<br>`apps/web/src/components/diff/RevisionDiffPanel.tsx` *(溯源卡默认折叠 + 高危 Hunk 默认不选/排除全采 + 一键避重重写 + 暗色)*<br>`apps/web/src/components/editor/EditorReviewDrawer.tsx` *(新建 · 特殊章标签 + 100~299 快览 + 409 漂移重审 + 复审引导)*<br>`apps/web/src/components/editor/ChapterEditorClient.tsx` *(3 档力度 + 字数进度 + 暗色 23 处与 `bg-btn-primary`)*<br>`apps/web/src/components/workspace/RevisionsClient.tsx` *(暗色语义类 + 溯源卡复用)*<br>`apps/web/src/__tests__/v13-theme-diff-review.test.ts` *(新建)* | 严禁修改：全部 `apps/api/**`、`apps/dsh/**`、WT-4 全部前端业务组件（含 `CharacterStatePanel.tsx`、`BookshelfHome.tsx`、`AppShell.tsx`、`WorkbenchMain.tsx`、`ContextChatPanel.tsx`、`MaterialImportClient.tsx`、`SettingsClient.tsx`、`ProjectDashboard.tsx`、`RelationsGraphPanel.tsx`、`ExportModal.tsx`、`ForeshadowBoard.tsx`、`ChapterOutlineEditor.tsx` 等）、`docs/**` | 无（与 WT-1 并行启动；严格按本 RFC 第三章与 `DESIGN.md v1.3.0` 暴露全部 v1.3 API、Store、主题 Token 与 ESLint 基线，Wave 1 合入） |
| **WT-2** | `feat/v13-be-api-mcp-wiring` | `apps/api/writer_agent_api/deps.py` *(总装含 `PlagiarismGuard` 注入 `StyleService`)*<br>`apps/api/writer_agent_api/main.py`<br>`apps/api/writer_agent_api/services/dsh_runner.py`<br>`apps/api/writer_agent_api/mcp/server.py` *(含 `pacing_role` 等新工具)*<br>`apps/api/writer_agent_api/routers/materials.py`<br>`apps/api/writer_agent_api/routers/workspace.py`<br>`apps/api/writer_agent_api/routers/revisions.py` *(新增 `POST .../rewrite-plagiarism` + Diff 透出 Hunk `plagiarismLevel` + 接入 `FeatureFlags`/`Stats`)*<br>`apps/api/writer_agent_api/routers/editor_review.py` *(新建)*<br>`apps/api/writer_agent_api/routers/stats.py` *(新建)*<br>`apps/api/writer_agent_api/routers/feature_flags.py` *(新建)*<br>`apps/api/tests/test_v13_api_mcp_wiring.py` *(新建)* | 严禁修改：WT-1 白名单内任何文件（仅通过导入调用其公开方法）、全部 `apps/web/**`、`docs/**` | 依赖 **WT-1** 合入（总装全部新服务、挂载路由、接线 FeatureFlags/PlagiarismGuard 与 MCP 新工具） |
| **WT-4** | `feat/v13-fe-wizards-stats-polish` | `apps/web/src/app/stats/page.tsx` *(新建)*<br>`apps/web/src/components/materials/SourceDualExtractModal.tsx` *(新建 · 对齐 UI-15)*<br>`apps/web/src/components/materials/MaterialImportClient.tsx` *(暗色 7 处 + 双提炼入口)*<br>`apps/web/src/components/stats/WritingStatsPanel.tsx` *(新建 · 对齐 UI-21)*<br>`apps/web/src/components/settings/FeatureFlagsPanel.tsx` *(新建)*<br>`apps/web/src/components/settings/WritingParamsCard.tsx` *(新建)*<br>`apps/web/src/components/settings/ModelApiSettingsPanel.tsx` *(暗色 + `bg-btn-primary` + Key 指引)*<br>`apps/web/src/components/workspace/SettingsClient.tsx` *(暗色 + 参数/Flags 卡片)*<br>`apps/web/src/components/dashboard/ProjectDashboard.tsx` *(重点清理 109 处硬编码暗色)*<br>`apps/web/src/components/home/BookshelfHome.tsx` *(去黑话/示例书/暗色 7 处/`bg-btn-primary`)*<br>`apps/web/src/components/home/ImportTxtWizardModal.tsx` *(暗色 + `bg-btn-primary`)*<br>`apps/web/src/components/app-shell/AppShell.tsx` *(主题切换/统计入口/≤1024px 抽屉/暗色)*<br>`apps/web/src/components/workbench/WorkbenchMain.tsx` *(≤1024px 抽屉/暗色)*<br>`apps/web/src/components/chat/ContextChatPanel.tsx` *(去黑话/P2-03 防闪/暗色 11 处 `bg-bubble-user`)*<br>`apps/web/src/components/relations/RelationsGraphPanel.tsx` *(暗色 Canvas 12 处动态 Token + P2-03 孤立节点避让)*<br>`apps/web/src/components/relations/RelationshipModal.tsx` *(暗色适配)*<br>`apps/web/src/components/export/ExportModal.tsx` *(扩宽 500px + 暗色 4 处 + `bg-btn-primary`)*<br>`apps/web/src/components/asset-hierarchy/ForeshadowBoard.tsx` *(1024px 收起防竖排 + 暗色 8 处 + `bg-btn-primary`)*<br>`apps/web/src/components/asset-hierarchy/ChapterOutlineEditor.tsx` *(章级参数含 `povCharacterName`/`chapterTag` 覆写 + 暗色)*<br>`apps/web/src/components/asset-hierarchy/AssetTree.tsx` *(暗色适配)*<br>`apps/web/src/components/asset-hierarchy/AssetsOverview.tsx` *(暗色适配)*<br>`apps/web/src/components/asset-hierarchy/BookOutlineEditor.tsx` *(暗色 2 处)*<br>`apps/web/src/components/asset-hierarchy/VolumeOutlineEditor.tsx` *(暗色 2 处)*<br>`apps/web/src/components/asset-hierarchy/CharacterEditDrawer.tsx` *(暗色适配)*<br>`apps/web/src/components/asset-hierarchy/LoreEntriesPanel.tsx` *(暗色 3 处 + `bg-btn-primary`)*<br>`apps/web/src/components/asset-hierarchy/TimelinePanel.tsx` *(暗色 3 处 + `bg-btn-primary`)*<br>`apps/web/src/components/chapter-tree/ChapterTreeByVolume.tsx` *(暗色适配)*<br>`apps/web/src/components/chapter-tree/CharacterStatePanel.tsx` *(重点清理 16 处硬编码暗色)*<br>`apps/web/src/__tests__/v13-wizards-stats-polish.test.ts` *(新建)* | 严禁修改：全部 `apps/api/**`、`apps/dsh/**`、WT-3 白名单内任何文件、`docs/**` | 依赖 **WT-3** 合入（复用 v1.3 类型/API、Store、`.dark` 与 `bg-btn-primary` Token、`ThemeToggle`、`RevisionDiffPanel` 与 ESLint 门禁） |

> **27 组件暗色清理 100% 覆写核验结论**：`apps/web/src/components/` 现有全部 28 个 `.tsx` 组件 + `app/layout.tsx` + `app/not-found.tsx` 共 **30 个视图文件**已 100% 切分至 WT-3（8 个）与 WT-4（22 个），覆盖 `DESIGN.md v1.3.0` 与 `writer-agent-v1.3-ui-spec.md` 第 6.2 节列出的全部 27 处硬编码亮色清理目标及全站 `bg-btn-primary` 主按钮迁移，**零漏项、零文件交集**。

### 5.3 WT-3 须向 WT-4 预暴露的最小前端契约（防跨波返工）
1. **`apps/web/src/lib/theme.ts` & `ThemeToggle.tsx`**：导出 `ThemeMode = 'light' | 'dark' | 'system'`、`getStoredTheme()`、`applyTheme(mode)`、`subscribeThemeChange(cb)`（供 `RelationsGraphPanel` Canvas 实时响应暗色切换）。
2. **`apps/web/src/stores/workspace-store.ts`**：
   - `polishIntensity: 'light' | 'medium' | 'deep'` + `setPolishIntensity`（持久化至 `localStorage`）；
   - `featureFlags: FeatureFlags | null` + `loadFeatureFlags()` + `saveFeatureFlags(patch)`（使 `autoFollowCanvas`、`editorReviewEnabled` 跨组件即时联动）；
   - `narrowDrawer: 'none' | 'chat' | 'sidebar'` + `setNarrowDrawer`（供 `AppShell` 与 `WorkbenchMain` 在 ≤1024px 互斥滑出抽屉）。
3. **`apps/web/src/lib/api/writer-agent-api.ts`**：完整导出 `previewSourceExtraction`、`commitSourceExtraction`、`toggleMaterialStar`、`rewriteRevisionPlagiarism`、`getWritingParams`、`updateBookWritingParams`、`updateChapterWritingParams`、`getEditorReview`、`runEditorReview`、`polishEditorReviewAnnotation`、`seedDemoProject`、`getLocalStats`、`clearLocalStats`、`getFeatureFlags`、`updateFeatureFlags`。

---

## 六、AC-01 ~ AC-32 覆盖闭环校验

- **M3-1（AC-01 ~ AC-09 · 含 B-01/B-02/B-03/S-02/S-04）**：WT-1（`SourceExtractService` 质量门禁+S-04、`PlagiarismGuard` 单一引擎、`DiagnosisService`+`MaterialLibraryService` 6↔16 双向映射、归一化 0-Token + 新增 10 条一级 AI 腔、双引擎 `RevisionService`/`WorkflowService` `deep` 五禁改红线 + Diff Hunk 洗稿分级）+ WT-2（`routers/materials.py`、`routers/revisions.py` 一键避重重写、`deps.py` 注入、MCP）+ WT-3（Diff 溯源卡默认折叠/高危 Hunk 默认不选与排除全采/一键避重、编辑器 3 档力度）+ WT-4（`SourceDualExtractModal`、`MaterialImportClient`）。
- **M3-2（AC-10 ~ AC-13 · 含 B-04/S-01/Q3）**：WT-1（`writing_params` 迁移、`context_blocks.py` P1 ≤180t 视角/平台硬锚点 + `load_phase_refs` `max_chars=600`、27 份 `skill_refs/*.md` `≤ 500` 字铁律短卡）+ WT-2（`routers/workspace.py` 参数端点、`dsh_runner.py` 注入、MCP 参数工具）+ WT-3（编辑器目标字数进度条）+ WT-4（`WritingParamsCard`、`SettingsClient`、`ProjectDashboard`、`ChapterOutlineEditor` 章级 `povCharacterName`/`chapterTag` 覆写）。
- **M3-3（AC-14 ~ AC-16 · 含 B-05/Q4/S-03）**：WT-1（`EditorReviewService` 三段门槛 + `author_notes`/伏笔上下文 + 权重与 OOC 封顶 + `chapter_content_hash`/`targetExcerpt` 防漂移）+ WT-2（`routers/editor_review.py` + MCP `review_chapter_as_editor`）+ WT-3（`EditorReviewDrawer` 特殊章标签/短章快览/409 漂移重审/复审引导 + 定位/一键精修直通 Diff）。
- **M3-4（AC-17 ~ AC-21）**：WT-1/WT-2（`DemoSeedService` `record_stats=False` + `POST /projects/seed-demo`）+ WT-3（`.dark` 与 `bg-btn-primary` Token、`layout.tsx` 防白闪、`not-found.tsx`、`ThemeToggle`、编辑器/Diff/弹窗暗色适配）+ WT-4（≤1024px 抽屉、去黑话与排查折叠、示例书按钮、`ProjectDashboard`/`CharacterStatePanel`/Canvas 等全站剩余 22 组件暗色清理）。
- **M3-5 & 门禁（AC-22 ~ AC-32）**：WT-1（`StatsService`、`FeatureFlagsService`、写章增量统计钩子）+ WT-2（`routers/stats.py`、`routers/feature_flags.py`、`routers/revisions.py` 统计/护栏接线）+ WT-3（`eslint.config.mjs` 非交互 Lint 门禁）+ WT-4（`WritingStatsPanel`、`FeatureFlagsPanel`、v1.2 留档 3 项 P2 清零）。

---

## 七、修订记录

| 版本 | 日期 | 修订内容 |
| --- | --- | --- |
| `v1.0.0` | 2026-12-26 | Stage 2 Batch 1 正式定稿：锁死 `_migrate_v6`、7 项新增错误码、M3-1~M3-5 全量 REST/MCP 契约与 4 路零重叠 Worktree 白名单。 |
| `v1.1.0` | 2026-12-26 | 同步 PRD `v1.1.0`（`B-01~B-05`、`Q1~Q4`、`S-01~S-04`）与 UI `DESIGN.md v1.3.0`：统一 `PlagiarismGuard` 单一防洗稿引擎与 Hunk 级标记 + `rewrite-plagiarism` 端点；锁死 6↔16 含 `感官描写` 双向映射及提炼质量门禁；补齐 `deep` 5 禁改红线、全套 Diff 护栏与 10 条新增一级 AI 腔；统一 `context_blocks.py(600)` + `skill_refs/(<=500)` 双上限与章级 `povCharacterName`；完善主编审稿三段门槛、`chapterTag`、`author_notes`/伏笔上下文及 `chapter_content_hash`/`targetExcerpt` 防漂移 `409 REVISION_CONFLICT`；补充 WT-1（`diagnosis_service.py`）、WT-2（`routers/revisions.py`）、WT-3（`app/not-found.tsx`）、WT-4（`CharacterStatePanel.tsx` 及 `SourceDualExtractModal.tsx`/`WritingStatsPanel.tsx` 命名对齐），确认 27 组件暗色清理清单 100% 互斥覆盖。 |
