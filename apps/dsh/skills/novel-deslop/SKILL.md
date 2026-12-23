---
name: novel-deslop
description: 文本诊断、去 AI 味、素材库动作神态融合与润色修订技能。
whenToUse: 当诊断章节问题、去除 AI 味套话、或检索素材库精修段落质感时调用。
---

# 诊断与去 AI 味精修（0-Token 定位 + 局部微创）

1. **先跑 0-Token 工程体检**：优先调用 `scan_text_deai(project_id, chapter_id=...)` 毫秒级定位 AI 高频套话、结尾升华、与目标风格的节奏偏差及 10 字重叠风险，锁定最需重写的 2–4 个具体段落。
2. **按需对齐与读取规范**：默认先列出最关键的 2–3 处问题和改法方向对齐；若作者明确要求直接改稿，再只针对问题段落读取 `get_style_guide` 或 `search_materials` 借鉴感官动作节奏（严禁照抄高风险原句）。
3. **局部微创重写**：只重写命中的问题段落，保留好段落不动；严禁把整章洗成另一种均匀 AI 腔。
4. **留痕落库**：用 `save_chapter_revision` 保存修改后正文与改动摘要；遇 `locked` 章改用 `apply_to_chapter=False`。
