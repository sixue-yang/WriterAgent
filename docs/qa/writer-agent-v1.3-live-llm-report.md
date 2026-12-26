# WriterAgent v1.3 Stage 5B · 真实 DeepSeek 轻量模型前 10 章实战模拟报告（脱敏版）

| 属性 | 内容 |
| --- | --- |
| **测试基线** | `sixue-yang/feat/v13-integration` @ `61d8324`（零源码改动，`git status --short` 为空，`Test-Path .runtime` 为 `False`） |
| **测试模式与模型** | 真实生产非 stub 模式 · 选用 **`deepseek-flash`**（从 `GET https://api.deepseek.com/models` 返回的 2 个可用模型 `deepseek-flash` [DeepSeek-V4.1-Flash, 1M ctx] 与 `deepseek-v4-pro` 中按轻量高速原则选定；未使用 `deepseek-reasoner`） |
| **测试作品** | 《白鹭夜行录》（`project-791f4c76f7`，古风悬疑，共 10 章 / 13,271 字） |
| **密钥与运行态安全** | API Key 仅内存读取并经本机 `PUT /api/llm/settings` 注入隔离运行态 `wa_v13_stage5b_rt`；接口与界面全程仅返回掩码（零明文泄露）；**临时运行态 `wa_v13_stage5b_rt` 已在截图完成后彻底销毁（`Test-Path=False`）**，外部密钥文件未触碰交由 PMO 统一销毁 |
| **结论摘要** | **0 P0 / 2 P1 / 8 P2（API 6 项 + Browser 2 项）**；真实大模型前 10 章连贯生成、主编四维审稿、双引擎润色/避重、全书 10 章导出与本地统计全流程跑通 |
| **脱敏实战截图** | `C:\Project\WriterAgent\docs\qa\evidence\v1.3-live\`（3 张 PNG，1440×900，0 明文 Key，0 `NaN`） |

---

## 一、Step 1 ~ Step 5 逐项实测结论

| 步骤 | 实测内容 | 判定 | 核心数据与说明 |
| --- | --- | :---: | --- |
| **Step 0 / 热配置** | `/api/health`、`GET/PUT /api/llm/settings`、`POST /api/llm/models` | **PASS** | 零重启热生效；读取仅返掩码字段 `apiKeyMasked`；`/api/chat/status` 同步 `configured=true, model="deepseek-flash"`；前端弹窗为 `type=password` 空框配掩码占位符 |
| **Step 1（M3-1 双提炼）** | 2086 字古风悬疑标杆原文上传 `extract-from-source/preview`（`mode="llm"`）+ `commit` | **PASS** | 耗时 **`39.96s`**；产出 27 条（24 候选 + 3 过滤噪音），**6 大分类全覆盖**（环境渲染 6 / 对话潜台词 10 / 神态心理 2 / 情绪张力与反转 5 / 动作打斗 3 / 金句比喻 1），质量分 `25~92`，`avoidAiWords` **0 条方括号/单引号乱码**，`llmFallbackSuggested=false`；`commit` 生成风格包 `style-1551fa240a` 与素材库 `lib-ext-abe147924c`（24 条）并自动绑定 |
| **Step 2（设定 + M3-2 参数）** | 卷纲 + 3 角色 + 2 关系 + 世界观铁律/3 词条 + 2 伏笔 + `author_notes` + 全书参数 + 第 5 章覆写 + 10 章大纲 | **PASS（含 P1/P2）** | 全书参数（800 字 / `third_limited`(沈砚) / `fanqie_fast` / `goldenThreeChaptersGuard=true`）与第 5 章覆写（850 字 / 陆三视角 / `transition`）精准生效；真实大纲生成 10 章（`61.04s`）；检出 `BUG-V13-5B-01` 与 `5B-P2-1` |
| **Step 3（连贯创作 1~10 章）** | 8 章 REST + 2 章 API-SSE 真实生成 + 跨章记忆/伏笔/禁忌/PATCH 防覆写/一致性检查/知识查询 | **PASS（含 P2）** | 10 章全部生成成功（`932~2060` 字/章）、**10 章禁忌词 0 命中**、跨章 `character_states` 合并至 Ch9、44 条伏笔事件并成功 `resolve-sync`、PATCH 改字 `2.1ms` 不覆写旧摘要、Ch10 `verify` 200 OK；检出 `5B-P2-2 ~ 5B-P2-5` |
| **Step 4（主编审稿 + 双引擎润色）** | 0-Token 体检 → Ch1/Ch10 真实主编四维审稿 → `medium`/`deep` 润色 → Diff/溯源卡/`PlagiarismGuard`/`rewrite-plagiarism`/采纳回滚/锁章 | **PASS（含 P1）** | Ch1（86 分/4 批注）与 Ch10（79 分/6 批注，`volume_finale`）均 `full_llm` 零 `NaN`；`polish-annotation(medium)` `6.68s`、逐段采纳与回滚 100% 精准还原原文；`fusion-revision(deep)` 与 `rewrite-plagiarism`（`7.20s`）均 200 OK；Ch9 锁章全返 `409 Conflict`；检出 **`BUG-V13-5B-02`** |
| **Step 5（10 章导出 + `/stats`）** | 全书 TXT/MD/DOCX + 设定集 MD/JSON + `/api/stats/local` 浏览器渲染 | **PASS** | 10 章导出完整（13,271 字）、UTF-8 0 乱码、DOCX 原生首行缩进 0 内部字段泄漏；`/stats` 显示今日 12,791 字、近 7 日 12,791 字、达成率 100%、3 次双引擎精修、采纳率 25%、回滚率 50%、防洗稿拦截 0 次、无 `NaN`、0 外部请求；`seed-demo` 与 `import-txt` 均不虚增今日字数（12791 → 12791） |

---

## 二、10 章连贯性与防吃设定核验表

| 章序 | 章节标题 | 通道 | 耗时 | 字数 | 摘要状态 | 跨章角色状态同步 | 伏笔/禁忌/铁律核验 |
| ---: | --- | :---: | ---: | ---: | --- | --- | --- |
| 1 | 第 1 章 井底无面 | REST | 11.08s | 1043 | OK（`auto`, 213 字） | 沈/陆/谢=Ch1 | 禁忌 0 命中；落笔连雨七年、寒毒右腕、朱砂蜡、铜灯芯、陆三银牌 |
| 2 | 第 2 章 蜡痕与锯齿 | REST | 20.44s | 1415 | OK（`auto`, 186 字） | 沈/陆=Ch2, 谢=Ch1 | 禁忌 0 命中；承接无面尸线索与听雨当铺踩点，陆三摩挲银牌 |
| 3 | 第 3 章 听雨当铺 | REST | 16.80s | 1647 | OK（`auto`, 129 字） | 沈/陆/谢=Ch3 | 禁忌 0 命中；正面交锋谢玄青、兽骨算盘、透骨蓝钉、右腕旧伤发作 |
| 4 | 第 4 章 蜡册缺页 | REST | 13.06s | 1104 | OK（`auto`, 133 字） | 沈/陆=Ch4, 谢=Ch3 | 禁忌 0 命中；追查寒鸦草灰与礼部领料帖，承接第 3 章暗伤 |
| 5 | 第 5 章 陆三·沉井 | REST | 27.03s | 932 | OK（`auto`, 186 字） | 陆=Ch5, 沈=Ch4, 谢=Ch3 | 禁忌 0 命中；**精准切陆三视角 + `transition` 节奏**，写姜酒/左耳背/旧银牌回忆 |
| 6 | 第 6 章 火场旧卷 | REST | 14.53s | 1040 | OK（`auto`, 118 字） | 沈/陆=Ch6, 谢=Ch3 | 禁忌 0 命中；寒鸦草药铺灭口、兽骨算盘珠、盲契残页与毒针机关 |
| 7 | 第 7 章 半块银牌 | REST | 21.45s | 1427 | OK（`auto`, 173 字） | 沈/陆=Ch7, 谢=Ch3 | 禁忌 0 命中；陆三坦白七年前假格目与旧银牌真相，拼出灯芯暗纹 |
| 8 | 第 8 章 寒毒危局 | **API-SSE** | 8.57s | 1161 | OK（`auto`, 148 字, 异步 `synced`） | 沈/陆=Ch8, 谢=Ch3 | 禁忌 0 命中；908 块流式零错误（TTFB `2.91s`），写温酒泡灯芯与寒毒发作 |
| 9 | 第 9 章 百瓶断指 | REST | 15.23s | 1212 | OK（`auto`, 147 字） | 沈/陆/谢=Ch9 | 禁忌 0 命中；入地下密库见百瓶断指与蓝布总册，谢玄青软剑截杀 |
| 10 | 第 10 章 暗阁一角 | **API-SSE** | 12.46s | 2060 | 异步首轮 JSON 失败 → 手动 OK（`manual`, 171 字） | 沈/陆/谢=Ch9 | 禁忌 0 命中；1661 块流式零错误（TTFB `2.44s`），火烧密库夺半册收束卷一 |

- **PATCH 防覆写（Ch2）**：小幅改正文 HTTP 耗时 `2.1ms`，立即读摘要保持原文不清空，防抖期满后异步 LLM 同步 `synced` 并平滑刷新 `contentHash`。
- **伏笔联动**：累计提取 `44` 条 `foreshadowing_events`（37 条未回收），通过 `resolve-sync`（`mark_advancing` 关联 `F-01`）成功回写主表 `status="advancing"` 与 `advanceNodes`。

---

## 三、润色前后 0-Token AI 味得分对比与真实样本节选

### 3.1 0-Token 评分对比（`/api/styles/scan`）
- **第 1 章**（初始生成质量高）：`deAiScore: 100 → 100`；`styleMatchScore: 73 → 74（medium）→ 76（deep, +3）`。
- **第 3 章**（`pending` 双引擎 `deep` 修订）：`deAiScore: 100 → 100`；`styleMatchScore: 70 → 79（+9）`。
- **高 AI 味对照样本**（含“难以言喻的复杂情绪/微微一笑/眼神如鹰隼/不易察觉的冷笑/空气凝固/不寒而栗”，经 `style-1551fa240a` `deep` 档修订）：**`deAiScore: 34 → 100（+66）`**、**`styleMatchScore: 40 → 64（+24）`**。

### 3.2 真实实测样本节选

**样本 1（第 1 章 · 主编批注 `medium` 档局部润色）**
- **原文**：
  > “蜡料只有一个来路。”沈砚把灯芯收回袖中，指腹上沾着的那点暗红在雨里像一滴不肯流的血，“白鹭街尾，听雨当铺。昼闭夜开，封死契用的正是这种蜡。”
- **润色后**：
  > “蜡料只有一个来路。”沈砚将灯芯收进袖中，指腹上沾着的那点暗红在雨里洇开又被水冲淡，像一滴不肯流的血，“白鹭街尾，听雨当铺。昼闭夜开，封死契用的正是这种蜡。”
  > 陆三搁在柜台上的手往蜡印册子旁挪了半寸，指尖没碰着册子，倒先碰着了那盏姜酒。“沈司直这话说得急了些，”他嗓音不高，杯沿凑近唇边又停住，“白鹭街口往东不过百步，有家李家蜡坊，近得很。若论来路，难道不近便些？”
  > 沈砚没去接那杯酒。他把灯芯抽出来，就着窗外漏进的雨光，将芯头上那点暗红凑近鼻端。蜡气混着雨水，甜里带一丝腥。

**样本 2（第 1 章 · 风格×素材双引擎 `deep` 档融合润色）**
- **原文**：
  > 雨下了七年，城西这口枯井也阴了七年。尸身从井底吊上来时，绳索在井沿磨出一声湿响。沈砚右手握绳，腕骨里那道寒毒旧伤陡然抽了一下，像有根冰针顺着筋络往上爬。他指节发白，没吭声，只用左手换过绳尾，把尸首拖上塌了半边的井台。
- **润色后**：
  > 七个年头，雨脚没断过。城西那口枯井的井沿也跟着暗下去，井台上的青苔早泡成了黑褐色。麻绳从苔面上蹭过，刮开一道青泥，黏黏地擦出一声湿响。沈砚右手扣着绳，腕骨里那道旧伤被这一拽扯了起来，麻意从虎口一路窜到小臂。他没吭声，指节按在石沿上白得发青，换左手攥紧绳尾往回倒了一把，膝盖顶住那截缺了半边的石台，把尸首一点一点往上挪。泥水从石缝里渗回井底，滴答，滴答，没个完。

---

## 四、DSH / MCP / API-SSE 稳定性与 10 章导出核验

- **DSH**：`GET /api/chat/status` 返回 `dshReady: false`；因当前 Worktree 未安装 `apps/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`，`POST /api/chat/messages/stream` 返回 SSE 错误提示 `DeepSeek Harness 运行时未就绪，请先在 apps/dsh 执行 npm install。`（记录为 `5B-P2-6`）。
- **MCP Streamable HTTP（`POST /mcp`）**：`tools/list` 200 OK 返回全部 **33 个工具**；真实调用 `get_writing_brief` 返 `10,232 B` 完整上下文（`isError=false`）。
- **API-SSE 流式生成**：第 8 章（908 块 / TTFB `2.91s` / `8.57s`）与第 10 章（1661 块 / TTFB `2.44s` / `12.46s`）均完整收到 `done: true`，零断流、零乱码、零 500。
- **10 章全书导出与设定集**：
  - `.txt`：`200 OK`，`X-Export-Chapter-Count=10`，`13,271` 字，`39,440 B`，UTF-8 0 替换符；
  - `.md`：`200 OK`，`39,434 B`，UTF-8 0 替换符；
  - `.docx`：`200 OK`，`56,105 B`，262 段，原生 `firstLine`/`firstLineChars` 缩进，**0 条内部字段泄漏**；
  - 设定集：`md`（`9,556 B`）与 `json`（`55,239 B`, `schemaVersion="1.2"`, 15 顶层键）均 200 OK。

---

## 五、脱敏实战截图与浏览器核验（`C:\Project\WriterAgent\docs\qa\evidence\v1.3-live\`）

- **Console**：0 Error；**Network**：127 条请求，0 外部域名/遥测请求（100% 指向 `127.0.0.1:13013` / `18013`），正式挂载后全部 API 均返回 200 OK。
1. `SHOT-LIVE-01-ten-chapters-workbench-1440.png`（105,511 B）— 10 章写作台实况（《白鹭夜行录》第 1~10 章、第 9 章锁标、绑定风格包与素材库、1250/800 进度条、`scrollW=1440`）
2. `SHOT-LIVE-02-editor-review-4d-1440.png`（267,130 B）— 第 10 章真实 `deepseek-flash` 主编四维审稿单（79/100，OOC 79 / 节奏 73 / 密度 84 / 钩子 82，0 `NaN`，`volume_finale`，6 条批注）
3. `SHOT-LIVE-03-dual-engine-diff-source-1440.png`（251,268 B）— 第 3 章真实双引擎红绿 Diff（11 Hunk，1647→2101 字）与风格/素材溯源卡 + `PlagiarismGuard` 安全态

---

## 六、真实大模型暴露的问题清单（0 P0 / 2 P1 / 8 P2）

- **P0（0 项）**：无崩溃、无 500、无密钥泄露、无锁章穿透。
- **P1（2 项，阻断放行）**：
  1. **`[BUG-V13-5B-01 | P1]`** REST 续写/流式生成与 `context-preview` 漏注入 `style_anchor`（`apps/api/writer_agent_api/services/creation_service.py:124-130`，对比 `mcp/server.py:937`）。
  2. **`[BUG-V13-5B-02 | P1]`** 整章 `fusion-revision` / `/api/diagnose` 串行逐段调诊断 LLM，长章耗时 `76.35s`（24 段）~ `89.59s`（36 段）易触发 60s 超时（`diagnosis_service.py:39-48`、`workflow_service.py:228-237`）。
- **P2（8 项，非阻断）**：
  - API 6 项：`5B-P2-1` `generate-outline` 字符串 `infoRelease` 拆字及缺 `chapterId`（`creation_service.py:445,470`）；`5B-P2-2` `generate-stream` 未透传 `targetChapterId`（`routers/workspace.py:318-331`）；`5B-P2-3` `knowledge-query` 未读 v1.2 新表（`knowledge/store.py:497`）；`5B-P2-4` 异步摘要偶发 JSON 失败缺 1 次自动重试（`summary_service.py:114-123` / `memory_sync_service.py:341-365`）；`5B-P2-5` 摘要 Prompt 未提取 `currentLocation`/`currentStatus`（`prompts.py:397-406`）；`5B-P2-6` worktree 未装 `apps/dsh/node_modules`（`dsh_runner.py:61,778-779`）。
  - Browser 2 项：`5B-P2-7` 目录项重复「第 N 章」前缀易早截断；`5B-P2-8` Diff 抽屉溯源卡展开 6 条后 1440×900 下方 Diff 可视高度仅约 133px，建议限高内滚或联滚。


---

## 七、第 2 轮（`e32d8a8`）真实 `deepseek-flash` 定向闭环复验（0 P0 / 0 P1）

- **测试基线**：`sixue-yang/feat/v13-integration` @ `e32d8a85feec858a22f0e3e94695b4e0601b5e11`（端口 `127.0.0.1:18023`，非 stub 模式，零业务代码修改，`git status --short` 为空，`Test-Path .runtime` 为 `False`）。
- **安全与清理**：API Key 仅内存读取注入隔离运行态 `wa_v13_stage5b_r2_rt`（零明文泄露）；复验结束后 `18023` 进程已停服释放，**`wa_v13_stage5b_r2_rt` 已彻底销毁（`Test-Path=False`）**，外部密钥文件完好待 PMO 统一销毁。
- **综合判定**：**0 P0 / 0 P1（R1 全部 P1 已真实 DeepSeek 闭环通过）**。

| 复验项 | 判定 | R2 真实 `deepseek-flash` 实测证据 |
| --- | :---: | --- |
| **热配置与掩码安全** | **PASS** | `/api/health` 200；`PUT /api/llm/settings` 热写入 `deepseek-flash` 零重启生效；`GET` 仅返掩码字段无明文泄露 |
| **`BUG-V13-5B-01`（P1 `style_anchor` 注入）** | **PASS** | 绑定风格包「冷铁残烛古风白描」（`style-b80353a9a0`）后，`context-preview`、`chapters/generate`（`200`, `14.53s`, `1376` 字，含 `style_anchor`）与 `chapters/generate-stream`（`200`, `21.24s`, `957` delta + `done:true`, `1176` 字）均实测注入成功；代码确认 `deps.py:146-153`、`creation_service.py:140-147/217/314` 全通道注入 `style_service` |
| **`BUG-V13-5B-02`（P1 长章诊断与融合耗时）** | **PASS** | **32 段 / 1441 字**古风悬疑长章（绑定风格包与素材库）：`POST /api/diagnose` 200 耗时 **`9.76s`**（32/32 段批量并发诊断，检出 28 段问题）；整章 `POST /api/workflows/fusion-revision` 200 耗时 **`40.16s`**（显著低于 `60s`，较 R1 `76.35~89.59s` **降幅 47%~55%**，且含 1 次 `PlagiarismGuard` 自动避重 `autoRewritten=true`），0 个 500、0 超时；溯源卡展示 `deAiScore 80→100 (+20)`、消除 4 类 AI 套话、命中 6 条素材与绑定风格包，`PlagiarismGuard` `level=medium`（`maxConsecutiveChars=8, thresholdChars=12`） |
| **`5B-P2-1`（`generate-outline`）** | **PASS** | `200`（`source=llm`, `25.96s`），3 章大纲全部回填有效 `chapterId`，9 条 `keyEvents` 均为完整语义句，单字拆裂 `= 0` |
| **`5B-P2-2`（预建章 `targetChapterId`）** | **PASS**（含低风险观察） | `generate` 与 `generate-stream` 传 `targetChapterId` 均精确生效（命中 `chapter_outline` 与覆写参数「陆三 / transition / 850」）；*留档观察*：仅 `POST /api/projects/{pid}/context-preview`（`routers/workspace.py:635`）只读 `afterChapterId` 未兼容 `targetChapterId` |
| **`5B-P2-3`（`knowledge-query` 读 v1.2 表）** | **PASS** | 仅在 v1.2 `character_states`/`foreshadows` 录入陆三旧银牌沉井案编号秘密，`knowledge-query` `200`（`0.78s`）精准答出编号与伏笔出处 |
| **`5B-P2-4`（提取 `currentLocation`/`currentStatus`）** | **PASS**（含低风险观察） | 第 7 章 `memory_sync` 达 `synced` 后，`GET /character-states/effective` 准确返回陆三/沈七的 `currentLocation` 与 `currentStatus`；*留档观察*：手动 `POST .../summarize`（`routers/workspace.py:550`）未同步调 `apply_character_state_changes` |
| **`5B-P2-5`（摘要 JSON 失败自动重试）** | **PASS** | 代码核查 `summary_service.py:118-154` 已实现首轮 JSON 无效自动 1 次 `temperature=0.1` 严格 JSON 纠偏重试，`memory_sync_service.py:341-346` 复用并维持失败不覆写护栏 |
