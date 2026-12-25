"""Engineering style extraction, FTS5 micro-scene retrieval, auto-injection,
and deterministic 0-token de-AI / style-drift / anti-plagiarism scanning.
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
import sqlite3
import uuid
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ..llm import BaseLLMClient, ChatMessage, StubLLMClient
from .sqlite_utils import ThreadLocalSQLiteMixin

logger = logging.getLogger(__name__)

_SENT_SPLIT_RE = re.compile(r"(?<=[。！？!?…])")
_QUOTE_RE = re.compile(r"[“「『\"]([^”」』\"]{1,300})[”」』\"]")
_CJK_RUN_RE = re.compile(r"[\u4e00-\u9fff]{2,}")
_QUERY_TOKEN_RE = re.compile(r"[\u4e00-\u9fffA-Za-z0-9]{3,}")
_NORM_CJK_RE = re.compile(r"[^\u4e00-\u9fffA-Za-z0-9]")

_SCENE_KEYWORDS: dict[str, tuple[str, ...]] = {
    "打斗冲突": (
        "拳", "刀", "剑", "枪", "砸", "劈", "闪", "撞", "扑", "踢", "血", "骨裂",
        "倒退", "暴退", "轰", "炸", "破空", "咽喉", "反手", "压制", "杀气", "出招",
    ),
    "对话拉扯": (
        "开口", "打断", "冷笑", "挑眉", "问道", "反问", "哼", "笑", "说", "嘴角",
        "低声", "沉默", "话锋", "接话", "眼神", "逼问", "试探", "谈判", "报价",
    ),
    "心理博弈": (
        "盘算", "权衡", "念头", "算计", "怀疑", "试探", "底牌", "筹码", "谎话",
        "心底", "冷静", "逻辑", "漏洞", "破绽", "退路", "赌", "局", "真假",
    ),
    "环境压迫": (
        "暗", "冷", "潮湿", "锈", "压迫", "死寂", "灯光", "影子", "雨", "雾",
        "霓虹", "铁门", "狭小", "焦味", "回声", "闷热", "风声", "寒意", "废墟",
    ),
    "反转爽点": (
        "僵住", "变色", "失声", "不可能", "竟然", "居然", "鸦雀无声", "炸开",
        "愣住", "瞬间", "全场", "震撼", "反杀", "翻盘", "底牌", "跪", "傻眼",
    ),
    "悬疑铺垫": (
        "线索", "异常", "纸条", "失踪", "尸体", "密码", "录音", "指纹", "消失",
        "不对劲", "奇怪", "秘密", "真相", "跟踪", "监控", "档案", "门缝", "血迹",
    ),
}

_ACTION_SENSORY_WORDS = (
    "攥", "掐", "抵", "扣", "扯", "甩", "扫", "瞥", "咬", "咽", "敲", "拧",
    "喘", "颤", "僵", "沉", "锈", "腥", "烫", "冷", "湿", "哑", "咔", "砰",
    "滴", "闪", "晃", "刺", "裂", "压", "滑", "拽", "瞪",
)

# 40+ deterministic Chinese AI-prose cliché patterns
_AI_CLICHE_PATTERNS: list[tuple[str, str, int]] = [
    ("不由得", "弱化主体动作，改为直接写行为", 6),
    ("不禁", "弱化主体动作，改为直接写行为", 6),
    ("忍不住", "高频 AI 过渡词，改为具体反应", 5),
    ("一丝不易察觉", "典型 AI 模板神态，改用具体动作", 10),
    ("不易察觉的", "典型 AI 模板神态，改用具体细节", 8),
    ("空气仿佛凝固", "陈旧氛围套话，用声音/动作停顿替代", 10),
    ("仿佛凝固了", "陈旧氛围套话，用环境变化替代", 9),
    ("时间仿佛静止", "陈旧节奏套话，改写感官锚点", 9),
    ("深吸一口气", "过度泛滥的 AI 起手动作", 7),
    ("缓缓开口", "高频AI对话标签，直接给动作或裸对白", 7),
    ("淡淡地道", "高频模板化对话标签", 6),
    ("嘴角微微上扬", "高频模板化微表情", 8),
    ("嘴角勾起一抹", "高频模板化微表情", 9),
    ("眼神微微一凝", "高频模板化神态", 8),
    ("眸光微闪", "高频模板化神态", 8),
    ("眼底闪过一丝", "高频模板化神态", 9),
    ("瞳孔猛地一缩", "高频模板化震惊描写", 7),
    ("心中涌起一股", "情绪直白灌输，改为身体或动作反应", 9),
    ("心中一凛", "模板化心理标签", 6),
    ("心头一震", "模板化心理标签", 6),
    ("五味杂陈", "抽象情绪总结，展开具体矛盾反应", 9),
    ("难以言喻", "偷懒形容词，删掉或写具体感受", 8),
    ("说不清道不明", "模糊套话，改用具体画面", 8),
    ("与此同时", "说明书式转场词，直接切场景", 6),
    ("然而就在这时", "机械转折词，删掉直接入冲突", 7),
    ("毫无疑问", "议论文腔调，删除", 8),
    ("值得一提的是", "说明文腔调，删除", 9),
    ("某种意义上", "说明文腔调，删除", 8),
    ("如潮水般涌来", "陈旧比喻，换用原创感官意象", 8),
    ("宛如一头沉睡的", "高频 AI 比喻", 9),
    ("无形的压力", "抽象概括，改为呼吸/环境/他人反应", 6),
    ("命运的齿轮", "高频结尾升华套话", 10),
    ("从这一刻起", "典型 AI 升华收尾", 9),
    ("他知道，从今以后", "强行点题收束，改留动作或悬念", 10),
    ("她知道，一切才刚刚开始", "强行升华收尾", 10),
    ("真正的较量才刚刚开始", "强行升华收尾", 10),
    ("一场风暴正在酝酿", "陈旧悬念套话", 9),
    ("一切都回不去了", "直白抒情收尾", 8),
    ("这一刻，他终于明白", "强行感悟收尾，删掉让读者悟", 10),
    ("声音低沉而富有磁性", "古早 AI 外貌/声线套话", 9),
    ("仿佛在诉说着", "典型 AI 拟人升华", 8),
    ("在昏暗的灯光下", "万能开头模板，补具体物件细节", 5),
    ("不仅如此", "说明文连接词", 7),
    ("换句话说", "说明文解释腔", 8),
]

_ENDING_WRAP_RE = re.compile(
    r"(这一切|一切才刚刚开始|才刚刚开始|从这一刻起|他终于明白|她终于明白|命运的齿轮|真正的好戏|无声地诉说|注定不平凡|再也回不去)"
)

_EMOTION_TELL_RE = re.compile(
    r"(他感到|她感到|心里非常|无比愤怒|十分紧张|一阵恐惧|极其震惊|感到深深|心中充满了|内心无比)"
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _safe_norm(text: str) -> str:
    return _NORM_CJK_RE.sub("", text or "")


def _split_paragraphs(text: str) -> list[str]:
    return [p.strip() for p in re.split(r"\n+", text or "") if p.strip()]


def _split_sentences(text: str) -> list[str]:
    raw = _SENT_SPLIT_RE.split((text or "").replace("\n", ""))
    return [s.strip() for s in raw if len(_safe_norm(s)) >= 2]


def _classify_scene(text: str) -> str:
    best_type = "日常节奏"
    best_score = 0
    for stype, kws in _SCENE_KEYWORDS.items():
        score = sum(text.count(kw) for kw in kws)
        if stype == "对话拉扯":
            quotes = len(_QUOTE_RE.findall(text))
            score += quotes * 2
        if score > best_score:
            best_score = score
            best_type = stype
    return best_type if best_score >= 2 else "日常节奏"


def _infer_query_scene(query: str) -> str:
    q = (query or "").strip()
    if not q:
        return ""
    for stype in _SCENE_KEYWORDS:
        if stype in q or stype[:2] in q:
            return stype
    classified = _classify_scene(q)
    return classified if classified != "日常节奏" else ""


def _build_fts_query(raw_query: str) -> str:
    """Build a safe SQLite FTS5 trigram OR query (tokens must be >= 3 chars)."""
    tokens = _QUERY_TOKEN_RE.findall(raw_query or "")
    seen: list[str] = []
    for tok in tokens:
        clean = tok.replace('"', "").strip()
        if len(clean) >= 3 and clean not in seen:
            seen.append(clean)
            if len(seen) >= 8:
                break
        elif len(clean) > 4:
            # extra 3-char slice for broader recall
            piece = clean[:3]
            if piece not in seen:
                seen.append(piece)
    if not seen:
        return ""
    return " OR ".join(f'"{t}"' for t in seen[:8])


def _extract_json_dict(raw: str) -> dict[str, Any] | None:
    text = (raw or "").strip()
    if not text:
        return None
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, flags=re.DOTALL)
    candidate = fenced.group(1) if fenced else text
    start = candidate.find("{")
    end = candidate.rfind("}")
    if start == -1 or end == -1 or end <= start:
        return None
    try:
        obj = json.loads(candidate[start : end + 1])
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        return None


def compute_fingerprint(text: str) -> dict[str, Any]:
    """Compute objective, 0-token stylistic fingerprint metrics for Chinese prose."""
    cleaned_text = (text or "").strip()
    paras = _split_paragraphs(cleaned_text)
    sents = _split_sentences(cleaned_text)
    total_chars = len(_safe_norm(cleaned_text))
    sent_lens = [len(_safe_norm(s)) for s in sents]
    para_lens = [len(_safe_norm(p)) for p in paras]

    if sent_lens:
        avg_sent = sum(sent_lens) / len(sent_lens)
        var_sent = sum((x - avg_sent) ** 2 for x in sent_lens) / len(sent_lens)
        std_sent = math.sqrt(var_sent)
        short_ratio = sum(1 for x in sent_lens if x <= 15) / len(sent_lens)
        long_ratio = sum(1 for x in sent_lens if x >= 35) / len(sent_lens)
    else:
        avg_sent = std_sent = short_ratio = long_ratio = 0.0

    if paras:
        single_para = sum(1 for p in paras if len(_split_sentences(p)) <= 1) / len(paras)
        avg_para = sum(para_lens) / len(para_lens)
    else:
        single_para = avg_para = 0.0

    quote_chars = sum(len(_safe_norm(m.group(1))) for m in _QUOTE_RE.finditer(cleaned_text))
    dialogue_ratio = (quote_chars / total_chars) if total_chars > 0 else 0.0
    scale = max(1.0, total_chars / 1000.0)

    excl_count = cleaned_text.count("！") + cleaned_text.count("!")
    ques_count = cleaned_text.count("？") + cleaned_text.count("?")
    elli_count = cleaned_text.count("……") + cleaned_text.count("...")

    return {
        "totalChars": total_chars,
        "sentenceCount": len(sents),
        "paragraphCount": len(paras),
        "avgSentenceLen": round(avg_sent, 1),
        "stdSentenceLen": round(std_sent, 1),
        "shortSentenceRatio": round(short_ratio, 3),
        "longSentenceRatio": round(long_ratio, 3),
        "singleSentenceParaRatio": round(single_para, 3),
        "dialogueRatio": round(min(1.0, dialogue_ratio), 3),
        "avgParaLen": round(avg_para, 1),
        "exclamationPer1k": round(excl_count / scale, 2),
        "questionPer1k": round(ques_count / scale, 2),
        "ellipsisPer1k": round(elli_count / scale, 2),
    }


def _build_technique_note(scene_type: str, fp: dict[str, Any]) -> str:
    bits: list[str] = [f"场景={scene_type}"]
    if fp["shortSentenceRatio"] >= 0.45:
        bits.append("短句急促切镜")
    elif fp["avgSentenceLen"] >= 26:
        bits.append("长短句铺陈舒缓")
    if fp["dialogueRatio"] >= 0.35:
        bits.append("高密度对白推进")
    if fp["singleSentenceParaRatio"] >= 0.55:
        bits.append("短段强网感呼吸")
    return " · ".join(bits)


def extract_micro_scenes(text: str, max_exemplars: int = 120) -> list[dict[str, Any]]:
    """Slice source prose into intact 140-320 char micro-scenes preserving rhythm."""
    paras = _split_paragraphs(text)
    if not paras:
        return []

    chunks: list[str] = []
    buf: list[str] = []
    buf_len = 0

    for p in paras:
        plen = len(p)
        if buf and buf_len + plen > 320:
            joined = "\n".join(buf).strip()
            if len(_safe_norm(joined)) >= 90:
                chunks.append(joined)
            buf = [p]
            buf_len = plen
        else:
            buf.append(p)
            buf_len += plen
            if buf_len >= 190:
                joined = "\n".join(buf).strip()
                if len(_safe_norm(joined)) >= 90:
                    chunks.append(joined)
                buf = []
                buf_len = 0

    if buf:
        joined = "\n".join(buf).strip()
        if len(_safe_norm(joined)) >= 80 or (not chunks and len(_safe_norm(joined)) >= 40):
            chunks.append(joined)

    # Dedupe & score
    seen_norms: set[str] = set()
    scored: list[dict[str, Any]] = []
    for chunk in chunks:
        norm = _safe_norm(chunk)
        if not norm or norm in seen_norms:
            continue
        seen_norms.add(norm)
        fp = compute_fingerprint(chunk)
        scene_type = _classify_scene(chunk)
        sensory = sum(chunk.count(w) for w in _ACTION_SENSORY_WORDS)
        score = 50.0
        # Reward rhythm variety (std of sentence lengths)
        score += min(18.0, fp["stdSentenceLen"] * 1.4)
        # Reward action/sensory concreteness
        score += min(18.0, sensory * 3.0)
        # Reward balanced micro-scene length
        if 140 <= len(chunk) <= 320:
            score += 12.0
        # Slight penalty for AI clichés in source sample
        cliche_hits = sum(chunk.count(pat) for pat, _, _ in _AI_CLICHE_PATTERNS)
        score -= cliche_hits * 4.0

        scored.append(
            {
                "sceneType": scene_type,
                "text": chunk,
                "techniqueNote": _build_technique_note(scene_type, fp),
                "charCount": len(chunk),
                "avgSentLen": fp["avgSentenceLen"],
                "dialogueRatio": fp["dialogueRatio"],
                "qualityScore": round(max(10.0, min(100.0, score)), 1),
            }
        )

    scored.sort(key=lambda item: item["qualityScore"], reverse=True)
    # Keep balanced diversity across scene types
    selected: list[dict[str, Any]] = []
    per_scene: Counter[str] = Counter()
    cap_per_scene = max(6, max_exemplars // 4)
    for item in scored:
        st = item["sceneType"]
        if per_scene[st] < cap_per_scene:
            selected.append(item)
            per_scene[st] += 1
        if len(selected) >= max_exemplars:
            break
    if len(selected) < max_exemplars:
        picked_texts = {s["text"] for s in selected}
        for item in scored:
            if item["text"] in picked_texts:
                continue
            selected.append(item)
            if len(selected) >= max_exemplars:
                break
    return selected


def synthesize_voice_constitution(
    fingerprint: dict[str, Any],
    exemplars: list[dict[str, Any]],
    source_work: str = "",
    llm: BaseLLMClient | None = None,
    use_llm: bool = True,
) -> dict[str, Any]:
    """Build deterministic Voice Constitution rules, optionally refined by LLM."""
    avg_s = fingerprint["avgSentenceLen"]
    short_pct = round(fingerprint["shortSentenceRatio"] * 100)
    dial_pct = round(fingerprint["dialogueRatio"] * 100)
    single_pct = round(fingerprint["singleSentenceParaRatio"] * 100)

    rhythm_rules = [
        f"单句均长控制在 {max(8, int(avg_s - 4))}–{int(avg_s + 5)} 字（目标均值 {avg_s} 字），短句（≤15字）占比约 {short_pct}%。",
        (
            f"保持强网感短段呼吸（单句成段率约 {single_pct}%），冲突处连用短句加速。"
            if single_pct >= 0.45 * 100
            else f"段落平均约 {int(fingerprint['avgParaLen'])} 字，动作与信息穿插，避免大段闷叙述。"
        ),
    ]
    emotion_rules = [
        "严禁直接写“他感到愤怒/紧张/恐惧”，一律外化为停顿、呼吸、手部动作或物件声响。",
        "段落末尾留动作或悬念钩子，严禁在段尾强行做人生感悟或“命运齿轮”式总结。",
    ]
    if dial_pct >= 30:
        dialogue_rules = [
            f"对白占比维持约 {dial_pct}%，优先用裸对白与动作打断接话，少用“缓缓道/淡淡地道”。",
            "每句台词尽量同时推进信息、试探立场或制造反差，避免百科式解释。",
        ]
    else:
        dialogue_rules = [
            f"对白克制精炼（占比约 {dial_pct}%），重点靠行动、观察与潜台词撑起张力。",
            "开口即有目的，能用动作回答就不多写解释性台词。",
        ]

    forbidden_patterns = [
        "不由得 / 不禁 / 忍不住",
        "空气仿佛凝固 / 时间仿佛静止 / 无形的压力",
        "一丝不易察觉 / 嘴角勾起一抹 / 眼底闪过一丝 / 眸光微闪",
        "命运的齿轮 / 从这一刻起 / 他终于明白 / 一切才刚刚开始",
    ]

    tone_desc = "凌厉快节奏" if avg_s <= 17 else ("冷峻克制" if dial_pct < 25 else "明快有张力")
    src_label = f"《{source_work}》" if source_work else "样章"
    constitution: dict[str, Any] = {
        "toneSummary": f"{src_label}风格指纹：{tone_desc}，均句 {avg_s} 字，短句 {short_pct}%，对白 {dial_pct}%。",
        "rhythmRules": rhythm_rules,
        "emotionRules": emotion_rules,
        "dialogueRules": dialogue_rules,
        "forbiddenPatterns": forbidden_patterns,
        "sourceMode": "deterministic",
    }

    # Optional single-pass LLM refinement when real LLM is configured
    allow_fallback = (os.environ.get("WRITER_STYLE_LLM_FALLBACK", "true").strip().lower() not in ("0", "false", "no"))
    if use_llm and llm is not None and exemplars:
        is_real = bool(getattr(llm, "is_real", False))
        is_stub = bool(getattr(llm, "is_stub", isinstance(llm, StubLLMClient)))
        if not is_real:
            if not is_stub:
                logger.warning(
                    "Style voice constitution LLM refinement skipped: LLM not configured; "
                    "falling back to deterministic rules"
                )
                constitution["llmFallbackReason"] = "unconfigured"
        else:
            picked: list[dict[str, Any]] = []
            used_types: set[str] = set()
            for ex in exemplars:
                if ex["sceneType"] not in used_types:
                    picked.append(ex)
                    used_types.add(ex["sceneType"])
                if len(picked) >= 4:
                    break
            if len(picked) < 3:
                picked = exemplars[:3]

            samples_block = "\n\n".join(
                f"[范例{i+1} · {ex['sceneType']}]\n{ex['text'][:280]}" for i, ex in enumerate(picked)
            )
            prompt = (
                "你是资深中文网文文风分析专家。请根据统计指纹与代表片段，提炼可直接用于写作约束的「声音宪法」。\n"
                f"统计指纹：均句={avg_s}字，短句占比={short_pct}%，对话占比={dial_pct}%，单句成段率={single_pct}%\n\n"
                f"{samples_block}\n\n"
                "仅输出严格 JSON（不要 markdown 多余文字），键名为：\n"
                '{"toneSummary":"一句话概括文风气质(<=40字)",'
                '"rhythmRules":["可量化节奏规则1","规则2"],'
                '"emotionRules":["情绪外化技法1","技法2"],'
                '"dialogueRules":["对白与潜台词规则1","规则2"],'
                '"forbiddenPatterns":["该文风严禁的AI腔或违和表达1","表达2"]}'
            )
            try:
                resp = llm.chat(
                    [ChatMessage(role="user", content=prompt)],
                    temperature=0.2,
                    max_tokens=500,
                )
                parsed = _extract_json_dict(resp.text)
                if parsed:
                    if isinstance(parsed.get("toneSummary"), str) and parsed["toneSummary"].strip():
                        constitution["toneSummary"] = parsed["toneSummary"].strip()[:120]
                    for key in ("rhythmRules", "emotionRules", "dialogueRules", "forbiddenPatterns"):
                        val = parsed.get(key)
                        if isinstance(val, list) and val:
                            cleaned_list = [str(x).strip()[:120] for x in val if str(x).strip()]
                            if cleaned_list:
                                constitution[key] = cleaned_list[:5]
                    constitution["sourceMode"] = "llm_refined"
                else:
                    logger.warning(
                        "Style voice constitution LLM returned non-JSON payload; falling back to deterministic rules"
                    )
                    constitution["llmFallbackReason"] = "invalid_json"
            except Exception:
                logger.warning(
                    "Style voice constitution LLM refinement failed; falling back to deterministic rules",
                    exc_info=True,
                )
                if not allow_fallback:
                    raise
                constitution["llmFallbackReason"] = "llm_error"

    return constitution


def _scan_cliches_non_overlapping(text: str) -> list[tuple[str, str, int, int]]:
    """Match AI cliché patterns longest-first without double-counting overlapping substrings."""
    masked = text
    hits: list[tuple[str, str, int, int]] = []
    for pat, advice, weight in sorted(_AI_CLICHE_PATTERNS, key=lambda item: len(item[0]), reverse=True):
        cnt = masked.count(pat)
        if cnt > 0:
            hits.append((pat, advice, weight, cnt))
            masked = masked.replace(pat, "\x00" * len(pat))
    return hits


class StyleService(ThreadLocalSQLiteMixin):
    """SQLite + FTS5 trigram style profile store, injector, and 0-token scanner."""

    def __init__(self, db_path: Path, llm: BaseLLMClient | None = None) -> None:
        self.db_path = db_path
        self._llm = llm
        self._init_sqlite_store(self.db_path, busy_timeout_ms=5000)
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            with self.conn:
                self.conn.executescript(
                    """
                    CREATE TABLE IF NOT EXISTS style_profiles (
                        id TEXT PRIMARY KEY,
                        name TEXT NOT NULL,
                        source_work TEXT NOT NULL DEFAULT '',
                        author_tag TEXT NOT NULL DEFAULT '',
                        description TEXT NOT NULL DEFAULT '',
                        fingerprint_json TEXT NOT NULL,
                        voice_constitution_json TEXT NOT NULL,
                        exemplar_count INTEGER NOT NULL DEFAULT 0,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS style_exemplars (
                        id TEXT PRIMARY KEY,
                        profile_id TEXT NOT NULL,
                        scene_type TEXT NOT NULL,
                        text TEXT NOT NULL,
                        technique_note TEXT NOT NULL DEFAULT '',
                        char_count INTEGER NOT NULL DEFAULT 0,
                        avg_sent_len REAL NOT NULL DEFAULT 0,
                        dialogue_ratio REAL NOT NULL DEFAULT 0,
                        quality_score REAL NOT NULL DEFAULT 0,
                        created_at TEXT NOT NULL,
                        FOREIGN KEY(profile_id) REFERENCES style_profiles(id)
                    );
                    CREATE INDEX IF NOT EXISTS idx_style_ex_profile ON style_exemplars(profile_id);
                    CREATE INDEX IF NOT EXISTS idx_style_ex_scene ON style_exemplars(profile_id, scene_type);

                    CREATE VIRTUAL TABLE IF NOT EXISTS style_exemplars_fts USING fts5(
                        exemplar_id UNINDEXED,
                        profile_id UNINDEXED,
                        scene_type,
                        text,
                        technique_note,
                        tokenize='trigram'
                    );

                    CREATE TABLE IF NOT EXISTS project_style_bindings (
                        project_id TEXT PRIMARY KEY,
                        profile_id TEXT NOT NULL,
                        enabled INTEGER NOT NULL DEFAULT 1,
                        updated_at TEXT NOT NULL,
                        FOREIGN KEY(profile_id) REFERENCES style_profiles(id)
                    );
                    """
                )

    def extract_profile(
        self,
        *,
        name: str,
        sample_text: str,
        source_work: str = "",
        author_tag: str = "",
        description: str = "",
        project_id: str | None = None,
        bind_to_project: bool = True,
        use_llm: bool = True,
        max_exemplars: int = 120,
    ) -> dict[str, Any]:
        """Extract a complete dual-layer style profile from raw sample prose."""
        text = (sample_text or "").strip()
        if len(_safe_norm(text)) < 80:
            raise ValueError("样章有效字数过少（至少需要 80 字中文/正文），请粘贴更完整的片段。")

        profile_id = f"style-{uuid.uuid4().hex[:10]}"
        clean_name = (name or "").strip() or (source_work.strip() or "未命名风格包")
        now = _now_iso()

        fingerprint = compute_fingerprint(text)
        exemplars = extract_micro_scenes(text, max_exemplars=max_exemplars)
        constitution = synthesize_voice_constitution(
            fingerprint,
            exemplars,
            source_work=source_work or clean_name,
            llm=self._llm,
            use_llm=use_llm,
        )

        with self._lock:
            with self.conn:
                self.conn.execute(
                    """
                    INSERT INTO style_profiles (
                        id, name, source_work, author_tag, description,
                        fingerprint_json, voice_constitution_json, exemplar_count,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        profile_id,
                        clean_name,
                        source_work.strip(),
                        author_tag.strip(),
                        description.strip() or constitution["toneSummary"],
                        json.dumps(fingerprint, ensure_ascii=False),
                        json.dumps(constitution, ensure_ascii=False),
                        len(exemplars),
                        now,
                        now,
                    ),
                )
                for ex in exemplars:
                    ex_id = f"{profile_id}-ex-{uuid.uuid4().hex[:8]}"
                    self.conn.execute(
                        """
                        INSERT INTO style_exemplars (
                            id, profile_id, scene_type, text, technique_note,
                            char_count, avg_sent_len, dialogue_ratio, quality_score, created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            ex_id,
                            profile_id,
                            ex["sceneType"],
                            ex["text"],
                            ex["techniqueNote"],
                            ex["charCount"],
                            ex["avgSentLen"],
                            ex["dialogueRatio"],
                            ex["qualityScore"],
                            now,
                        ),
                    )
                    self.conn.execute(
                        """
                        INSERT INTO style_exemplars_fts (
                            exemplar_id, profile_id, scene_type, text, technique_note
                        ) VALUES (?, ?, ?, ?, ?)
                        """,
                        (ex_id, profile_id, ex["sceneType"], ex["text"], ex["techniqueNote"]),
                    )

                if bind_to_project and project_id:
                    self.conn.execute(
                        """
                        INSERT OR REPLACE INTO project_style_bindings (project_id, profile_id, enabled, updated_at)
                        VALUES (?, ?, 1, ?)
                        """,
                        (project_id, profile_id, now),
                    )

        return self.get_profile(profile_id, include_exemplars=True)

    def _row_to_profile(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "name": row["name"],
            "sourceWork": row["source_work"],
            "authorTag": row["author_tag"],
            "description": row["description"],
            "fingerprint": json.loads(row["fingerprint_json"]),
            "voiceConstitution": json.loads(row["voice_constitution_json"]),
            "exemplarCount": row["exemplar_count"],
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
        }

    def list_profiles(self) -> list[dict[str, Any]]:
        rows = self.conn.execute("SELECT * FROM style_profiles ORDER BY updated_at DESC").fetchall()
        return [self._row_to_profile(r) for r in rows]

    def get_profile(self, profile_id: str, include_exemplars: bool = True, exemplar_limit: int = 30) -> dict[str, Any]:
        row = self.conn.execute("SELECT * FROM style_profiles WHERE id = ?", (profile_id,)).fetchone()
        if row is None:
            raise KeyError(f"风格包不存在: {profile_id}")
        profile = self._row_to_profile(row)
        if include_exemplars:
            ex_rows = self.conn.execute(
                """
                SELECT * FROM style_exemplars
                WHERE profile_id = ?
                ORDER BY quality_score DESC, created_at ASC
                LIMIT ?
                """,
                (profile_id, max(1, min(exemplar_limit, 120))),
            ).fetchall()
            profile["exemplars"] = [self._row_to_exemplar(r) for r in ex_rows]
        return profile

    def _row_to_exemplar(self, row: sqlite3.Row, score: float | None = None) -> dict[str, Any]:
        return {
            "id": row["id"],
            "profileId": row["profile_id"],
            "sceneType": row["scene_type"],
            "text": row["text"],
            "techniqueNote": row["technique_note"],
            "charCount": row["char_count"],
            "avgSentLen": row["avg_sent_len"],
            "dialogueRatio": row["dialogue_ratio"],
            "qualityScore": round(score if score is not None else float(row["quality_score"]), 2),
        }

    def delete_profile(self, profile_id: str) -> None:
        row = self.conn.execute("SELECT id FROM style_profiles WHERE id = ?", (profile_id,)).fetchone()
        if row is None:
            raise KeyError(f"风格包不存在: {profile_id}")
        with self._lock:
            with self.conn:
                self.conn.execute("DELETE FROM style_exemplars_fts WHERE profile_id = ?", (profile_id,))
                self.conn.execute("DELETE FROM style_exemplars WHERE profile_id = ?", (profile_id,))
                self.conn.execute("DELETE FROM project_style_bindings WHERE profile_id = ?", (profile_id,))
                self.conn.execute("DELETE FROM style_profiles WHERE id = ?", (profile_id,))

    def bind_project_style(self, project_id: str, profile_id: str, enabled: bool = True) -> dict[str, Any]:
        profile = self.get_profile(profile_id, include_exemplars=False)
        now = _now_iso()
        with self._lock:
            with self.conn:
                self.conn.execute(
                    """
                    INSERT OR REPLACE INTO project_style_bindings (project_id, profile_id, enabled, updated_at)
                    VALUES (?, ?, ?, ?)
                    """,
                    (project_id, profile_id, 1 if enabled else 0, now),
                )
        return {"projectId": project_id, "profileId": profile_id, "enabled": enabled, "profile": profile}

    def unbind_project_style(self, project_id: str) -> None:
        with self._lock:
            with self.conn:
                self.conn.execute("DELETE FROM project_style_bindings WHERE project_id = ?", (project_id,))

    def get_project_binding(self, project_id: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            """
            SELECT b.project_id, b.profile_id, b.enabled, b.updated_at
            FROM project_style_bindings b
            WHERE b.project_id = ?
            """,
            (project_id,),
        ).fetchone()
        if row is None or not row["enabled"]:
            return None
        try:
            profile = self.get_profile(row["profile_id"], include_exemplars=False)
        except KeyError:
            return None
        return {
            "projectId": row["project_id"],
            "profileId": row["profile_id"],
            "enabled": bool(row["enabled"]),
            "updatedAt": row["updated_at"],
            "profile": profile,
        }

    def retrieve_exemplars(
        self,
        profile_id: str,
        *,
        query: str = "",
        scene_type: str = "",
        limit: int = 2,
    ) -> list[dict[str, Any]]:
        """Retrieve scene-matched micro-scene exemplars via SQLite FTS5 trigram."""
        target_scene = (scene_type or "").strip() or _infer_query_scene(query)
        k = max(1, min(limit, 8))
        picked: list[dict[str, Any]] = []
        picked_ids: set[str] = set()

        fts_q = _build_fts_query(f"{target_scene} {query}".strip())
        if fts_q:
            try:
                rows = self.conn.execute(
                    """
                    SELECT e.*, bm25(style_exemplars_fts) AS rank
                    FROM style_exemplars_fts
                    JOIN style_exemplars e ON e.id = style_exemplars_fts.exemplar_id
                    WHERE style_exemplars_fts MATCH ? AND style_exemplars_fts.profile_id = ?
                    ORDER BY rank ASC, e.quality_score DESC
                    LIMIT ?
                    """,
                    (fts_q, profile_id, k * 3),
                ).fetchall()
                for row in rows:
                    bonus = 15.0 if target_scene and row["scene_type"] == target_scene else 0.0
                    score = float(row["quality_score"]) + bonus - float(row["rank"] or 0.0)
                    ex = self._row_to_exemplar(row, score=score)
                    if ex["id"] not in picked_ids:
                        picked.append(ex)
                        picked_ids.add(ex["id"])
                picked.sort(key=lambda x: x["qualityScore"], reverse=True)
                picked = picked[:k]
            except sqlite3.OperationalError:
                picked = []
                picked_ids = set()

        # Fallback 1: exact scene_type match
        if len(picked) < k and target_scene:
            rows = self.conn.execute(
                """
                SELECT * FROM style_exemplars
                WHERE profile_id = ? AND scene_type = ?
                ORDER BY quality_score DESC
                LIMIT ?
                """,
                (profile_id, target_scene, k * 2),
            ).fetchall()
            for row in rows:
                if row["id"] not in picked_ids:
                    picked.append(self._row_to_exemplar(row))
                    picked_ids.add(row["id"])
                if len(picked) >= k:
                    break

        # Fallback 2: highest quality exemplars in profile
        if len(picked) < k:
            rows = self.conn.execute(
                """
                SELECT * FROM style_exemplars
                WHERE profile_id = ?
                ORDER BY quality_score DESC
                LIMIT ?
                """,
                (profile_id, k * 2),
            ).fetchall()
            for row in rows:
                if row["id"] not in picked_ids:
                    picked.append(self._row_to_exemplar(row))
                    picked_ids.add(row["id"])
                if len(picked) >= k:
                    break

        return picked[:k]

    def build_style_injection_block(
        self,
        project_id: str,
        *,
        scene_query: str = "",
        scene_type: str = "",
        limit: int = 2,
    ) -> dict[str, Any] | None:
        """Build the compact prompt-ready Style Anchor block for auto-injection."""
        binding = self.get_project_binding(project_id)
        if not binding:
            return None
        profile = binding["profile"]
        fp = profile["fingerprint"]
        vc = profile["voiceConstitution"]
        exemplars = self.retrieve_exemplars(
            profile["id"],
            query=scene_query,
            scene_type=scene_type,
            limit=limit,
        )

        lines: list[str] = [
            f"【本书风格锚点：{profile['name']}】",
            f"- 目标节奏指纹：均句 {fp['avgSentenceLen']} 字 / 短句占比 {round(fp['shortSentenceRatio']*100)}% / 对白占比 {round(fp['dialogueRatio']*100)}% / 单句成段率 {round(fp['singleSentenceParaRatio']*100)}%",
        ]
        if vc.get("toneSummary"):
            lines.append(f"- 气质：{vc['toneSummary']}")
        for rule in (vc.get("rhythmRules") or [])[:2]:
            lines.append(f"- 节奏：{rule}")
        for rule in (vc.get("emotionRules") or [])[:2]:
            lines.append(f"- 情绪外化：{rule}")
        for rule in (vc.get("dialogueRules") or [])[:1]:
            lines.append(f"- 对白：{rule}")
        forbidden = vc.get("forbiddenPatterns") or []
        if forbidden:
            lines.append(f"- 禁用 AI 腔：{'；'.join(forbidden[:4])}")

        if exemplars:
            lines.append("\n[同场景节奏范例（严禁照抄原句或情节，仅模仿断句节奏、视角距离与留白方式）]")
            for idx, ex in enumerate(exemplars, 1):
                lines.append(f"范例{idx}（{ex['sceneType']} | {ex['techniqueNote']}）：\n{ex['text'][:280]}")

        block_text = "\n".join(lines)
        return {
            "profileId": profile["id"],
            "profileName": profile["name"],
            "fingerprint": fp,
            "voiceConstitution": vc,
            "exemplars": exemplars,
            "text": block_text,
            "estTokens": len(block_text) // 2,
        }

    def scan_text(
        self,
        text: str,
        *,
        project_id: str | None = None,
        profile_id: str | None = None,
    ) -> dict[str, Any]:
        """Deterministic 0-token scanner for AI clichés, style drift, and 10-char N-gram overlap."""
        draft = (text or "").strip()
        paras = _split_paragraphs(draft)
        draft_fp = compute_fingerprint(draft)

        # Resolve target style profile
        target_profile: dict[str, Any] | None = None
        if profile_id:
            try:
                target_profile = self.get_profile(profile_id, include_exemplars=True, exemplar_limit=120)
            except KeyError:
                target_profile = None
        elif project_id:
            binding = self.get_project_binding(project_id)
            if binding:
                target_profile = self.get_profile(binding["profileId"], include_exemplars=True, exemplar_limit=120)

        target_fp = target_profile["fingerprint"] if target_profile else None

        # 1. AI cliché scanning (longest-first non-overlapping)
        ai_hits: list[dict[str, Any]] = []
        total_penalty = 0
        for pat, advice, weight, cnt in _scan_cliches_non_overlapping(draft):
            ai_hits.append({"pattern": pat, "count": cnt, "advice": advice, "weight": weight})
            total_penalty += min(weight * 2, weight * cnt)

        emotion_tell_hits = _EMOTION_TELL_RE.findall(draft)
        if emotion_tell_hits:
            total_penalty += min(16, len(emotion_tell_hits) * 4)
            ai_hits.append(
                {
                    "pattern": "直白情绪说明（" + "、".join(sorted(set(emotion_tell_hits))[:3]) + "）",
                    "count": len(emotion_tell_hits),
                    "advice": "改为动作停顿、生理反应或物件细节外化",
                    "weight": 4,
                }
            )

        de_ai_score = max(0, min(100, 100 - total_penalty))

        # 2. Style deviation check
        style_deviations: list[dict[str, Any]] = []
        style_match_score: int | None = None
        if target_fp and draft_fp["totalChars"] >= 60:
            drift = 0.0
            diff_avg = draft_fp["avgSentenceLen"] - target_fp["avgSentenceLen"]
            if abs(diff_avg) >= 5.0:
                direction = "偏长" if diff_avg > 0 else "偏短"
                style_deviations.append(
                    {
                        "metric": "平均句长",
                        "draft": f"{draft_fp['avgSentenceLen']} 字",
                        "target": f"{target_fp['avgSentenceLen']} 字",
                        "advice": f"句子整体{direction}，建议拆短或合并调整断句呼吸。",
                    }
                )
                drift += min(30.0, abs(diff_avg) * 2.2)

            diff_dial = draft_fp["dialogueRatio"] - target_fp["dialogueRatio"]
            if abs(diff_dial) >= 0.16:
                direction = "偏少" if diff_dial < 0 else "偏多"
                style_deviations.append(
                    {
                        "metric": "对白占比",
                        "draft": f"{round(draft_fp['dialogueRatio']*100)}%",
                        "target": f"{round(target_fp['dialogueRatio']*100)}%",
                        "advice": f"当前对白{direction}，建议增减人物交锋台词贴近目标节奏。",
                    }
                )
                drift += min(28.0, abs(diff_dial) * 70.0)

            diff_short = draft_fp["shortSentenceRatio"] - target_fp["shortSentenceRatio"]
            if diff_short <= -0.18:
                style_deviations.append(
                    {
                        "metric": "短句占比",
                        "draft": f"{round(draft_fp['shortSentenceRatio']*100)}%",
                        "target": f"{round(target_fp['shortSentenceRatio']*100)}%",
                        "advice": "短句不足，显得偏平偏AI；可在冲突处插入 4–10 字短句切镜。",
                    }
                )
                drift += min(24.0, abs(diff_short) * 65.0)

            diff_para = draft_fp["avgParaLen"] - target_fp["avgParaLen"]
            if diff_para >= 45:
                style_deviations.append(
                    {
                        "metric": "平均段长",
                        "draft": f"{round(draft_fp['avgParaLen'])} 字",
                        "target": f"{round(target_fp['avgParaLen'])} 字",
                        "advice": "段落偏厚，建议在动作转折处换行分镜。",
                    }
                )
                drift += min(18.0, diff_para * 0.2)

            style_match_score = max(0, min(100, round(100 - drift)))

        # 3. 10-char continuous CJK N-gram anti-plagiarism guard
        plagiarism_matches: list[dict[str, Any]] = []
        ngram_size = 10
        if target_profile and target_profile.get("exemplars"):
            source_ngrams: dict[str, str] = {}
            for ex in target_profile["exemplars"]:
                norm_ex = _safe_norm(ex["text"])
                for i in range(0, max(0, len(norm_ex) - ngram_size + 1)):
                    ng = norm_ex[i : i + ngram_size]
                    if ng not in source_ngrams:
                        source_ngrams[ng] = ex["sceneType"]

            seen_snippets: set[str] = set()
            for idx, para in enumerate(paras):
                norm_p = _safe_norm(para)
                for i in range(0, max(0, len(norm_p) - ngram_size + 1)):
                    ng = norm_p[i : i + ngram_size]
                    if ng in source_ngrams and ng not in seen_snippets:
                        seen_snippets.add(ng)
                        plagiarism_matches.append(
                            {
                                "paragraphIndex": idx + 1,
                                "snippet": ng,
                                "sceneType": source_ngrams[ng],
                            }
                        )
                        if len(plagiarism_matches) >= 8:
                            break
                if len(plagiarism_matches) >= 8:
                    break

        if len(plagiarism_matches) >= 3:
            plagiarism_risk = "high"
        elif plagiarism_matches:
            plagiarism_risk = "low"
        else:
            plagiarism_risk = "none"

        # 4. Hotspot paragraphs (top 4 paragraphs needing surgical rewrite)
        hotspot_candidates: list[tuple[int, dict[str, Any]]] = []
        overlap_para_idxs = {m["paragraphIndex"] for m in plagiarism_matches}
        for idx, para in enumerate(paras):
            reasons: list[str] = []
            severity = 0
            for pat, _advice, weight, _cnt in _scan_cliches_non_overlapping(para):
                reasons.append(f"含AI套话「{pat}」")
                severity += weight
            if _EMOTION_TELL_RE.search(para):
                reasons.append("直白说明情绪（建议动作外化）")
                severity += 6
            if _ENDING_WRAP_RE.search(para[-40:]):
                reasons.append("段尾疑似强行升华/总结")
                severity += 8
            if idx + 1 in overlap_para_idxs:
                reasons.append("与参考范例存在连续10字重叠，须重写避重")
                severity += 18
            para_fp = compute_fingerprint(para)
            if target_fp and para_fp["avgSentenceLen"] - target_fp["avgSentenceLen"] >= 10:
                reasons.append(f"均句偏长（{para_fp['avgSentenceLen']}字）")
                severity += 5
            elif not target_fp and para_fp["avgSentenceLen"] >= 38:
                reasons.append(f"单句偏长（均值{para_fp['avgSentenceLen']}字）")
                severity += 4

            if severity > 0:
                hotspot_candidates.append(
                    (
                        severity,
                        {
                            "index": idx + 1,
                            "preview": para[:88] + ("…" if len(para) > 88 else ""),
                            "text": para,
                            "severity": severity,
                            "reasons": list(dict.fromkeys(reasons))[:4],
                        },
                    )
                )

        hotspot_candidates.sort(key=lambda item: item[0], reverse=True)
        hotspot_paragraphs = [item[1] for item in hotspot_candidates[:4]]

        return {
            "deAiScore": de_ai_score,
            "styleMatchScore": style_match_score,
            "plagiarismRisk": plagiarism_risk,
            "boundProfileId": target_profile["id"] if target_profile else None,
            "boundProfileName": target_profile["name"] if target_profile else None,
            "draftFingerprint": draft_fp,
            "targetFingerprint": target_fp,
            "aiHits": sorted(ai_hits, key=lambda x: x["weight"] * x["count"], reverse=True),
            "styleDeviations": style_deviations,
            "plagiarismMatches": plagiarism_matches,
            "hotspotParagraphs": hotspot_paragraphs,
        }
