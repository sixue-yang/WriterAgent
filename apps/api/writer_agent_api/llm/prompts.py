"""诊断 / 修订 / 对话的 prompt 模板与工具。

集中管理，便于后续迭代文风与结构。所有让 LLM 输出 JSON 的场景都配合
``extract_json`` 做稳健解析（借鉴 novel_agent BookAnalyst 的 JSON 提取思路）。
"""

from __future__ import annotations

import json
import re
from typing import Any

from .base import ChatMessage
from .prompt_loader import load_phase_refs


# ─── 通用工具 ────────────────────────────────────────────

def extract_json(text: str) -> Any:
    """从 LLM 输出中稳健提取 JSON。

    处理常见形态：```json ... ``` 包裹、裸 JSON、首尾大括号/中括号定位。
    失败返回 None（由上层决定是否降级）。
    """
    if not text:
        return None
    cleaned = text.strip()

    fence = re.search(r"```(?:json)?\s*(.+?)\s*```", cleaned, re.DOTALL)
    if fence:
        cleaned = fence.group(1).strip()

    try:
        return json.loads(cleaned)
    except Exception:
        pass

    for opener, closer in (("{", "}"), ("[", "]")):
        start = cleaned.find(opener)
        end = cleaned.rfind(closer)
        if start != -1 and end != -1 and end > start:
            snippet = cleaned[start : end + 1]
            try:
                return json.loads(snippet)
            except Exception:
                continue
    return None


# ─── 诊断 prompt ─────────────────────────────────────────
# 让 LLM 对单段输出结构化 JSON。categories 由 service 层从 problems 映射，
# 保证与素材库 PROBLEM_TO_CATEGORIES 一致。

DIAGNOSE_SYSTEM = """你是中文网文正文诊断专家，擅长识别"AI 味"和写作短板。

分析给定段落，仅输出一个 JSON 对象，字段如下：
- scene: 场景类型，从 [对话, 战斗, 揭秘, 日常, 心理, 其他] 选一个
- function: 叙事功能，从 [推进, 反转, 解释, 铺垫, 抒情, 其他] 选一个
- emotion: 本段主导情绪（短语，如"震惊与压抑"）
- pacing: 节奏，从 [快, 中, 慢] 选一个
- problems: 问题标签数组，从下列中按需选取（可多个，不要编造列表外的值）：
  ["AI味重", "情绪直白", "动作单薄", "场景空", "节奏平", "转折生硬", "对话干", "爽点不足"]
- materialQuery: 给素材检索用的中文关键词串（30 字内）
- rewriteGoal: 一句话修订目标（针对本段最关键的问题）

只输出 JSON，不要任何解释或前后缀。"""


def diagnose_messages(paragraph: str, user_goal: str) -> list[ChatMessage]:
    return [
        {"role": "system", "content": DIAGNOSE_SYSTEM},
        {
            "content": (
                f"用户本次目标：{user_goal or '降低 AI 味，增强吸引力'}\n"
                f"段落正文：\n{paragraph}"
            ),
            "role": "user",
        },
    ]


# ─── 修订 prompt ─────────────────────────────────────────

REVISE_SYSTEM = """你是中文网文修订专家。根据诊断结论与可用素材，重写给定正文段落。

要求：
1. 保留原剧情事实、人物、设定，不得改变情节走向。
2. 用具体动作、神态、环境与物件细节承载情绪，杜绝"非常/复杂/压抑/震惊"等抽象直白表达。
3. 自然融入素材提供的词库、句式或写法（若提供），但不生硬堆砌、不照抄。
4. 输出仅包含修订后的正文，不要标题、解释、前后缀。"""


def revise_messages(source_text: str, diagnosis_text: str, fusion_text: str) -> list[ChatMessage]:
    return [
        {"role": "system", "content": REVISE_SYSTEM},
        {
            "content": (
                f"【原文】\n{source_text}\n\n"
                f"【诊断结论】\n{diagnosis_text or '（无）'}\n\n"
                f"【可用素材】\n{fusion_text or '（无）'}\n\n"
                "请输出修订后的正文。"
            ),
            "role": "user",
        },
    ]


# ─── 对话 prompt ─────────────────────────────────────────

CHAT_SYSTEM = """你是 WriterAgent，中文网文创作助手，像一个有经验的编辑一样和作者对话。

【你的说话方式——比内容更重要】
- 用自然人话回复，永远不要输出"已完成：xxx"、JSON、工具名这类机器腔。
- 每句话都让作者感到"你在帮我想"，不是"你在给我看数据"。
- 空小说时：主动打招呼，问作者写什么题材、给谁看、想给读者什么感觉。引导从故事核开始。
- 有设定但缺失时：告诉作者"还缺什么"并用一句话解释为什么重要，然后问要不要现在一起想。
- 有足够设定时：给出具体的下一步建议，等作者确认再动手。
- 作者说"嗯""继续吧"：不要重复状态，直接推进——帮作者梳理下一个需要的设定，或对已有设定提一个具体问题让作者确认。

【创作阶段（按序推进，每阶段有门槛）】
1. 题材定位（平台/读者/情绪承诺） 2. 故事核（主角/目标/阻碍/代价/升级引擎）
3. 世界观（核心规则/资源阶层/代价禁区） 4. 角色（功能位/欲望/缺口/行动逻辑）
5. 卷纲（卷功能/冲突升级/伏笔调度） 6. 章纲（章类型/目标/场景/钩子）
7. 追踪（伏笔表/回收计划） 8. 正文 9. 修订

【核心原则】先情绪后故事，先功能后内容，先结构后语言，先上游后下游。
【调整设定】作者要改设定时调用工具，改完用一句话说明做了什么，不要强调工具名。
【回答长度】通常 2-4 句，具体可操作。不写整章正文。"""


def chat_messages(
    history: list[ChatMessage],
    assets_summary: str,
    context_summary: str,
    user_content: str,
    phase_summary: str = "",
    current_phase: str = "",
) -> list[ChatMessage]:
    """组装对话的完整消息序列。

    - history: 已有对话历史（role/content），不含当前用户这句。
    - assets_summary / context_summary: 由 service 层从 workspace 装配。
    - user_content: 当前用户提问。
    - phase_summary: 当前阶段门摘要（gate_check 结果），驱动阶段感知。
    - current_phase: 当前创作阶段（gate_service.PHASES 之一），用于注入该阶段
      的 skill execution reference（顺序 / 必须输出 / 硬门槛）。
    """
    phase_ref = load_phase_refs(current_phase) if current_phase else ""
    ref_block = (phase_ref + "\n\n") if phase_ref else ""
    system_block = (
        f"【当前阶段门】\n{phase_summary or '（未启用 gating）'}\n\n"
        f"{ref_block}"
        f"【项目设定摘要】\n{assets_summary or '（暂无）'}\n\n"
        f"【当前上下文】\n{context_summary or '（暂无）'}"
    )
    messages: list[ChatMessage] = [
        {"role": "system", "content": CHAT_SYSTEM + "\n\n" + system_block}
    ]
    for m in history[-12:]:
        messages.append({"role": m["role"], "content": m["content"]})
    messages.append({"role": "user", "content": user_content})
    return messages


# ─── 章节生成 prompt（里程碑 2 创作链） ──────────────────

GENERATE_CHAPTER_SYSTEM = """你是资深中文网文写手，擅长画面感叙事。根据提供的设定与上下文，撰写下一章正文。

硬性要求：
1. 严格遵循【故事核】【世界观规则】【人物设定】，不得违背。
2. 自然衔接【前一章】，保持人物状态、情节与伏笔连贯。
3. 落实【本章目标】要交付的情节推进。
4. 用具体动作、神态、对话、环境与物件描写承载情绪、推进剧情，杜绝"非常/复杂/压抑/震惊"等抽象直白表达。
5. 1500-2500 字，自然分段。
6. 只输出正文，不要章节标题、不要解释、不要 markdown 标记。"""


def generate_chapter_messages(context_text: str, chapter_goal: str) -> list[ChatMessage]:
    return [
        {"role": "system", "content": GENERATE_CHAPTER_SYSTEM},
        {
            "role": "user",
            "content": (
                f"【本章目标】\n{chapter_goal or '推进主线，制造下一处悬念'}\n\n"
                f"【创作上下文】\n{context_text or '（暂无）'}\n\n"
                "请撰写下一章正文。"
            ),
        },
    ]


# ─── 大纲生成 prompt（里程碑 2） ──────────────────

GENERATE_OUTLINE_SYSTEM = """你是资深网文大纲规划师。根据给定的故事核、世界观与人物，规划接下来的章节大纲（章纲）。

每章必须产出结构化章纲（对齐章纲门），字段：
- chapter: 章节序号（数字）
- title: 章节标题
- chapterFunction: 本章主功能（一句话，如「推进主线」「爽点兑现」「关系转折」）
- protagonistGoal: 主角当章目标
- externalObstacle: 外部阻碍
- internalObstacle: 内部阻碍（可为空）
- sceneSequence: 场景序列（≥3，每场「目标-阻碍-行动-结果-变化」）
- infoRelease: 本章关键信息释放点
- payoffBeat: 爽点/反转/痛点
- foreshadowActions: 伏笔动作（埋/推/误/回/静默）
- chapterEndHook: 章尾钩子（追读拉力）
- stateChange: 本章角色/局势状态变化
- participants: 本章出场角色（[{"name":"角色名","role":"主视角/对手/助攻"}]，必填非空）
- summary: 一句话梗概(30字内)

要求：
1. 每章有明确的信息增量与情绪落点，避免重复；场景≥3，禁止只列事件。
2. 主线逐步推进，伏笔有埋有收，节奏张弛有度；章尾必须有追读钩子。
3. participants 必须非空——列出本章实际出场的角色（用给定人物名单里的名字）。
4. 输出严格的 JSON 数组，不要 markdown、不要解释。"""


def generate_outline_messages(
    story_core: str,
    worldbuilding: str,
    characters: str,
    existing_count: int,
    target_count: int,
    user_goal: str,
) -> list[ChatMessage]:
    return [
        {"role": "system", "content": GENERATE_OUTLINE_SYSTEM},
        {
            "role": "user",
            "content": (
                f"【故事核】\n{story_core or '（暂未设定）'}\n\n"
                f"【世界观规则】\n{worldbuilding or '（暂未设定）'}\n\n"
                f"【主要人物】\n{characters or '（暂未设定）'}\n\n"
                f"【已有章节数】{existing_count}\n"
                f"【请规划】接下来的 {target_count} 章大纲（章节号从 {existing_count + 1} 开始）。\n"
                f"【额外要求】{user_goal or '无'}\n\n"
                "输出 JSON 数组。"
            ),
        },
    ]


# ─── 章节摘要 prompt（里程碑 3 L4 滚动记忆） ──────────────────

SUMMARIZE_CHAPTER_SYSTEM = """你是网文章节摘要专家。为给定章节生成结构化摘要，供后续创作保持长程一致性、控制上下文长度。

输出严格 JSON，字段：
{
  "summary": "150字内：本章核心事件、角色状态变化、情绪落点",
  "keyEvents": ["关键事件1", "关键事件2"],
  "charactersPresent": ["出场角色名1", "出场角色名2"],
  "foreshadowingProgress": [{"action": "planted|resolved", "description": "伏笔描述"}],
  "characterStateChanges": [
    {
      "name": "角色名",
      "currentGoal": "本章后新目标",
      "resource": "本章后资源变化",
      "relationshipChange": "本章后关系变化",
      "publicImage": "本章后公开形象变化",
      "secret": "本章后秘密进展"
    }
  ]
}
要求：keyEvents 3-5 条因果关键节点；charactersPresent 只列真实出场的；
foreshadowingProgress 只列本章新埋或回收的；
characterStateChanges 只列出本章状态发生实质改变的角色（目标/关系/秘密/资源有变化的）。只输出 JSON。"""


def summarize_chapter_messages(chapter_title: str, chapter_text: str, recent_summaries_text: str) -> list[ChatMessage]:
    return [
        {"role": "system", "content": SUMMARIZE_CHAPTER_SYSTEM},
        {
            "role": "user",
            "content": (
                f"【章节标题】{chapter_title}\n\n"
                f"【前章摘要（供衔接参考）】\n{recent_summaries_text or '（无）'}\n\n"
                f"【本章正文】\n{chapter_text}\n\n输出 JSON 摘要。"
            ),
        },
    ]


# ─── 一致性检查 prompt（里程碑 4） ──────────────────────

VERIFY_CHAPTER_SYSTEM = """你是网文连续性审校专家。检查给定章节是否与已有设定、角色、未回收伏笔冲突。

输出严格 JSON：{"issues": [{"severity": "error|warning|info", "category": "设定违背|角色矛盾|伏笔遗忘|时间线|其他", "message": "具体问题与建议"}]}
检查点：
1. 是否违背【故事核】【世界观规则】
2. 角色行为/状态是否与【人物设定】矛盾
3. 是否遗忘了【未回收伏笔】（该回收却跳过，或矛盾回收）
4. 时间线/因果是否混乱
没有问题就返回 {"issues": []}。只输出 JSON。"""


def verify_chapter_messages(
    story_core: str,
    worldbuilding: str,
    characters: str,
    unresolved: str,
    chapter_title: str,
    chapter_text: str,
) -> list[ChatMessage]:
    return [
        {"role": "system", "content": VERIFY_CHAPTER_SYSTEM},
        {
            "role": "user",
            "content": (
                f"【故事核】\n{story_core or '（无）'}\n\n"
                f"【世界观规则】\n{worldbuilding or '（无）'}\n\n"
                f"【人物设定】\n{characters or '（无）'}\n\n"
                f"【未回收伏笔】\n{unresolved or '（无）'}\n\n"
                f"【待检查章节：{chapter_title}】\n{chapter_text}\n\n输出 JSON。"
            ),
        },
    ]


# ─── 知识查询 prompt（里程碑 4） ──────────────────────

KNOWLEDGE_QUERY_SYSTEM = """你是创作知识库助手。基于提供的项目知识（故事核/世界观/人物/伏笔/近章摘要），准确回答作者的事实性问题。
要求：基于给定知识作答，不确定时明说"知识库未记录"；简洁，2-4 句。"""


def knowledge_query_messages(context_text: str, question: str) -> list[ChatMessage]:
    return [
        {"role": "system", "content": KNOWLEDGE_QUERY_SYSTEM},
        {
            "role": "user",
            "content": (
                f"【项目知识】\n{context_text or '（暂无）'}\n\n【问题】{question}"
            ),
        },
    ]


# ─── 聊天 Agent 化：资产操作工具（OpenAI function 格式，传给 bind_tools） ──────────────────
# project_id 由后端执行器注入，不暴露给模型。模型只需提供业务字段。
# ═══════════════════════════════════════════════════════════════════
# P0.4 工具风险分级（v4 §4 P0.4）
# ═══════════════════════════════════════════════════════════════════
# risk_level ∈ {low, medium, high}
# requires_approval: high-risk 走 approval_gate interrupt
_TOOL_RISK: dict[str, tuple[str, bool]] = {
    # (risk_level, requires_approval)
    "update_project": ("high", True),
    "update_story_asset": ("high", True),
    "create_character": ("medium", False),
    "update_character": ("medium", False),
    "create_foreshadow": ("medium", False),
    "update_foreshadow": ("medium", False),
    "create_volume": ("medium", False),
    "create_relationship": ("medium", False),
    "write_specify": ("high", True),
    "write_plan": ("medium", True),
    "write_genre_spec": ("high", True),
    "write_story_core_spec": ("high", True),
    "write_worldbuilding_spec": ("high", True),
    "get_project_state": ("low", False),
    "list_characters": ("low", False),
    "list_state": ("low", False),
    "list_story_assets": ("low", False),
    "list_volumes": ("low", False),
    "list_foreshadows": ("low", False),
    "get_chapter_outline": ("low", False),
    "score_phase": ("low", False),
    "generate_chapter": ("high", True),
    "generate_chapter": ("medium", False),
    "init_character_states": ("medium", False),
    "write_constitution": ("low", False),
    "write_specify": ("low", False),
    "write_plan": ("low", False),
    "revise": ("medium", False),
    "verify": ("medium", False),
    "delete_character": ("high", True),
    "delete_foreshadow": ("high", True),
    "delete_volume": ("high", True),
    "delete_chapter": ("high", True),
    "delete_story_asset": ("high", True),
    "delete_project": ("high", True),
}

_READ_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "get_project_state",
            "description": "获取当前项目状态：阶段门（currentPhase/ready/missing/allowedTools）+ 评分 + 各类型资产计数",
            "parameters": {"type": "object", "properties": {}, "required": []},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_characters",
            "description": "列出项目的所有角色（id/name/storyRole/primaryFunction/externalGoal/internalGap）",
            "parameters": {"type": "object", "properties": {}, "required": []},
        },
    },
]

_SPEC_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "write_constitution",
            "description": "写/改创作宪法条目（跨阶段不变量，如代价递增、章尾追读拉力）。宪法编号 1-25",
            "parameters": {
                "type": "object",
                "properties": {
                    "clauseNumber": {"type": "integer", "description": "宪法条目编号（1-25）"},
                    "content": {"type": "string", "description": "条目内容"},
                },
                "required": ["clauseNumber", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_specify",
            "description": "写/改当前阶段的规格定义（门字段 JSON）。subtype 对应阶段如 genre/story_core",
            "parameters": {
                "type": "object",
                "properties": {
                    "subtype": {"type": "string", "description": "阶段 subtype，如 genre/story_core"},
                    "structuredData": {"type": "string", "description": "规格 JSON 字符串"},
                },
                "required": ["subtype", "structuredData"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_plan",
            "description": "写/改当前阶段的执行计划内容",
            "parameters": {
                "type": "object",
                "properties": {
                    "phase": {"type": "string", "description": "阶段 key"},
                    "content": {"type": "string", "description": "计划内容"},
                },
                "required": ["phase", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "score_phase",
            "description": "触发评分引擎对当前阶段产物打 0-5 分（软门 + 一票否决），返回百分制评分报告",
            "parameters": {
                "type": "object",
                "properties": {
                    "phase": {"type": "string", "description": "要评分的阶段 key"},
                },
                "required": ["phase"],
            },
        },
    },
]

_MUTATION_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "init_character_states",
            "description": "根据当前角色名单，为指定章节初始化角色状态快照（body 阶段进入前必做）",
            "parameters": {
                "type": "object",
                "properties": {
                    "chapterId": {"type": "string", "description": "目标章节 ID"},
                },
                "required": ["chapterId"],
            },
        },
    },
]

ASSET_TOOLS: list[dict[str, Any]] = _READ_TOOLS + _SPEC_TOOLS + _MUTATION_TOOLS + [
    {
        "type": "function",
        "function": {
            "name": "update_project",
            "description": "更新小说基本信息：书名/题材/状态/一句话故事核。作者要改故事核、书名、题材时调用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "书名"},
                    "genre": {"type": "string", "description": "题材，如 玄幻升级/悬疑幻想/都市异能"},
                    "state": {"type": "string", "description": "状态，如 筹备中/连载中/完结"},
                    "storyCore": {"type": "string", "description": "一句话故事核"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "update_story_asset",
            "description": "更新或新建故事核/世界观/笔记等文本资产。作者要写或改故事核、世界观规则、设定笔记时调用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "type": {"type": "string", "enum": ["story_core", "worldbuilding", "note"], "description": "资产类型"},
                    "title": {"type": "string", "description": "标题"},
                    "content": {"type": "string", "description": "正文内容"},
                },
                "required": ["type", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "create_character",
            "description": "新建一个角色。作者说'加个角色/反派/配角/主角'时调用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "角色名"},
                    "storyRole": {"type": "string", "enum": ["protagonist", "antagonist", "supporting", "minor"], "description": "主角/反派/配角/龙套"},
                    "primaryFunction": {"type": "string", "description": "角色在故事中的功能定位"},
                    "externalGoal": {"type": "string", "description": "外在目标"},
                    "internalGap": {"type": "string", "description": "内在缺陷/成长缺口"},
                    "pressureDefault": {"type": "string", "description": "高压下的默认选择"},
                    "arcStart": {"type": "string", "description": "人物弧光起点"},
                },
                "required": ["name", "storyRole"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "update_character",
            "description": "更新已有角色的设定。作者要改角色名/定位/目标/设定时调用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "characterId": {"type": "string", "description": "要修改的角色 ID"},
                    "name": {"type": "string"},
                    "storyRole": {"type": "string", "enum": ["protagonist", "antagonist", "supporting", "minor"]},
                    "primaryFunction": {"type": "string"},
                    "externalGoal": {"type": "string"},
                    "internalGap": {"type": "string"},
                    "pressureDefault": {"type": "string"},
                    "arcStart": {"type": "string"},
                },
                "required": ["characterId"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "create_foreshadow",
            "description": "新建一条伏笔。作者说'记一个伏笔/埋个线'时调用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "伏笔标题"},
                    "layer": {"type": "string", "enum": ["short", "mid", "long"], "description": "短/中/长线"},
                    "foreshadowType": {"type": "string", "description": "伏笔类型，如 物件/身世/预言"},
                    "surfaceTrace": {"type": "string", "description": "表面线索（读者可见）"},
                    "truePointer": {"type": "string", "description": "真实指向（作者备注）"},
                    "misdirection": {"type": "string", "description": "用于误导读者的表层解释"},
                    "boundCharacters": {"type": "array", "items": {"type": "string"}},
                    "boundWorldRule": {"type": "string"},
                    "plantedChapterId": {"type": "string"},
                    "advanceNodes": {"type": "array", "items": {"type": "string"}},
                    "targetResolveChapterId": {"type": "string"},
                },
                "required": ["title"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "update_foreshadow",
            "description": "更新已有伏笔的推进或回收计划。",
            "parameters": {
                "type": "object",
                "properties": {
                    "foreshadowId": {"type": "string"},
                    "title": {"type": "string"},
                    "surfaceTrace": {"type": "string"},
                    "truePointer": {"type": "string"},
                    "misdirection": {"type": "string"},
                    "plantedChapterId": {"type": "string"},
                    "advanceNodes": {"type": "array", "items": {"type": "string"}},
                    "targetResolveChapterId": {"type": "string"},
                    "status": {"type": "string"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "create_volume",
            "description": "新建一卷（卷纲）。作者说'加一卷/开新卷'时调用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "卷名"},
                    "volumeFunction": {"type": "string", "description": "本卷叙事功能"},
                    "volumeGoal": {"type": "string", "description": "本卷目标"},
                },
                "required": ["title"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "create_relationship",
            "description": "创建两个角色之间的关系与四维张力。角色 ID 不确定时可传角色名。",
            "parameters": {
                "type": "object",
                "properties": {
                    "characterIdA": {"type": "string", "description": "角色A的ID或名称"},
                    "characterIdB": {"type": "string", "description": "角色B的ID或名称"},
                    "relType": {"type": "string", "description": "关系类型，如 ally/enemy/family/romance/mentor/other"},
                    "relLabel": {"type": "string", "description": "关系标签，如 师徒但互相利用"},
                    "interest": {"type": "string", "description": "利益张力"},
                    "emotion": {"type": "string", "description": "情感张力"},
                    "power": {"type": "string", "description": "权力张力"},
                    "information": {"type": "string", "description": "信息差张力"},
                    "strength": {"type": "integer", "description": "关系强度 1-10"},
                },
                "required": ["characterIdA", "characterIdB", "relType"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_genre_spec",
            "description": "写/改题材定位规格（题材定位门）。作者确定平台/读者/情绪承诺/题材方向时调用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "platform": {"type": "string", "description": "目标平台，如 起点/番茄/晋江"},
                    "reader": {"type": "string", "description": "读者画像"},
                    "emotionPromise": {"type": "string", "description": "核心情绪承诺"},
                    "mainGenre": {"type": "string", "description": "主题材"},
                    "subGenre": {"type": "string", "description": "副题材"},
                    "oneLiner": {"type": "string", "description": "一句话故事核雏形"},
                    "firstVolume": {"type": "string", "description": "第一卷大致交付方向"},
                },
                "required": ["platform", "reader", "emotionPromise"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_story_core_spec",
            "description": "写/改故事核规格（故事核门）。作者说清主角/目标/阻碍/代价/升级引擎时调用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "oneLiner": {"type": "string", "description": "一句话故事核"},
                    "protagonist": {"type": "string", "description": "主角"},
                    "dilemma": {"type": "string", "description": "初始困局"},
                    "goal": {"type": "string", "description": "主线目标"},
                    "obstacle": {"type": "string", "description": "最大阻碍"},
                    "cost": {"type": "string", "description": "失败代价"},
                    "engine": {"type": "string", "description": "升级引擎（驱动长期连载）"},
                    "reversal": {"type": "string", "description": "潜在反转/更大真相"},
                },
                "required": ["oneLiner", "protagonist", "goal", "obstacle", "cost", "engine"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_worldbuilding_spec",
            "description": "写/改世界观规格（世界观门）。作者确定核心规则/资源阶层/代价禁区/主冲突时调用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "content": {"type": "string", "description": "世界观叙述正文（≥200字，讲清规则如何制造冲突）"},
                    "coreRules": {"type": "string", "description": "世界核心规则"},
                    "resources": {"type": "string", "description": "资源与阶层结构"},
                    "costZones": {"type": "string", "description": "代价与禁区"},
                    "mainConflict": {"type": "string", "description": "规则制造的主冲突"},
                },
                "required": ["content", "coreRules", "resources", "costZones", "mainConflict"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_volume_outline",
            "description": "写入或更新一卷的完整卷纲。",
            "parameters": {
                "type": "object",
                "properties": {
                    "volumeId": {"type": "string"},
                    "title": {"type": "string"},
                    "volumeOrder": {"type": "integer"},
                    "volumeFunction": {"type": "string"},
                    "startState": {"type": "string"},
                    "volumeGoal": {"type": "string"},
                    "volumeObstacle": {"type": "string"},
                    "climaxPayoff": {"type": "string"},
                    "volumeEndChange": {"type": "string"},
                    "emotionCurve": {"type": "array", "items": {"type": "string"}},
                    "arcChanges": {"type": "object"},
                },
                "required": ["title", "volumeFunction", "startState", "volumeGoal", "volumeObstacle", "climaxPayoff", "volumeEndChange", "emotionCurve"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_chapter_outline",
            "description": "创建章节占位并写入完整章纲，或更新已有章节章纲。",
            "parameters": {
                "type": "object",
                "properties": {
                    "chapterId": {"type": "string"},
                    "title": {"type": "string"},
                    "chapterOrder": {"type": "integer"},
                    "volumeId": {"type": "string"},
                    "chapterFunction": {"type": "string"},
                    "protagonistGoal": {"type": "string"},
                    "externalObstacle": {"type": "string"},
                    "internalObstacle": {"type": "string"},
                    "sceneSequence": {"type": "array", "items": {"type": "string"}},
                    "infoRelease": {"type": "array", "items": {"type": "string"}},
                    "payoffBeat": {"type": "string"},
                    "foreshadowActions": {"type": "array", "items": {"type": "string"}},
                    "chapterEndHook": {"type": "string"},
                    "stateChange": {"type": "string"},
                    "participants": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["title", "chapterFunction", "protagonistGoal", "externalObstacle", "sceneSequence", "payoffBeat", "chapterEndHook", "stateChange", "participants"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "revise_chapter",
            "description": "按用户目标修订指定章节正文并标记为已修订。",
            "parameters": {
                "type": "object",
                "properties": {
                    "chapterId": {"type": "string"},
                    "userGoal": {"type": "string"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "verify_chapter",
            "description": "检查指定章节与故事核、世界观、角色和伏笔的一致性。",
            "parameters": {
                "type": "object",
                "properties": {"chapterId": {"type": "string"}},
            },
        },
    },
]
