---
name: novel-character
description: 角色人设塑造、人物反差与关系张力渐进搭建技能。
whenToUse: 当构思新角色、补全人物细节、设计人物冲突或调整人物关系网时调用。
---

# 角色与关系渐进塑造（Sketch-First）

1. **先画草图，留白优于瞎编**：新建角色调用 `upsert_character` 时，默认只传 `name`、`story_role`、`primary_function` 以及当前明确讨论过的核心冲突（`external_goal` 选填）。
2. **十余项深层心理与弧光字段刻意留空**：`internal_gap`、`fear_loss`、`false_belief`、`true_need`、`arc_start` 等字段除非作者主动探讨或剧情已推进到这里，否则一律不填，留待后续写作反哺。
3. **关系连线只写核心张力**：`upsert_relationship` 只填当前最鲜明的 `relation_type` 与 1–2 个张力维度（如 `interest` 或 `emotion`），其余留空。
4. **方法论按需取用**：仅在需要深度自检人物立体度时，调用 `read_writing_guide("character-execution")`。
