---
name: novel-outline
description: 卷纲、黄金三章细纲、单章章纲与伏笔脉络规划技能。
whenToUse: 当规划分卷结构、黄金三章细纲、单章场景节拍或埋设/调整伏笔时调用。
---

# 节奏与大纲渐进规划

1. **每次最多读取 1 份最相关指南**：
   - 排开篇前三章 → `read_writing_guide("opening-three-chapters", max_chars=2200)`
   - 排分卷脉络 → `read_writing_guide("outline-execution", max_chars=2200)`
   - 排伏笔结构 → `read_writing_guide("foreshadow-execution", max_chars=2200)`
   严禁一次性全量拉取多份指南浪费上下文。
2. **先议节奏骨架，再落库**：先用简练的 3–5 个冲突节拍与章尾钩子同作者对齐，确认后再调 `upsert_volume` / `upsert_chapter_outline` / `upsert_foreshadow`。
3. **轻量落盘**：章纲优先写 `chapter_function`、`protagonist_goal`、`chapter_end_hook` 与精简 `scene_sequence`；未定字段留空，不强行编造冗余细节。
