"""Idempotent, zero-LLM demo project seeder (v1.3 M3-4 / AC-21).

Creates an independent editable copy of 《雾港回声（体验版）》 on every call
(appending ``(2)``, ``(3)``... when the name already exists):
- NEVER modifies or deletes existing user projects
- NEVER invokes any LLM or MemorySync
- Always passes ``record_stats=False`` so today's real writing stats are never inflated
"""

from __future__ import annotations

import uuid
from typing import Any

from ..schemas import WorkspaceResponse
from .diff_service import compute_text_hash
from .style_service import scan_prose_deterministic
from .workspace_service import WorkspaceService, now_iso

_DEMO_BASE_NAME = "雾港回声（体验版）"

_CH1_CONTENT = (
    "雾港的雨砸在铁皮檐上，老电台的指示灯隔三秒闪一下红光。"
    "林栖站在操作台前，空气仿佛凝固了，她不由得深吸一口气，眼神微冷地盯着桌面上的旧纸条。\n\n"
    "纸条背面的日期是明天。字迹却是沈砚亲手写下的，笔锋收尾时微微向左撇，像他签了七年的巡查单。\n\n"
    "“别碰旋钮。”门外传来沈砚的声音，潮湿的鞋底在水泥地上停了半拍，“三点零七分之前，楼里没有活人。”\n\n"
    "林栖嘴角勾起一抹不易察觉的弧度，没有回头，指节却在铜旋钮旁停住了。"
    "电流刺啦炸开，听筒里先响起的，竟是她自己刚才那声压低的呼吸。\n\n"
    "这一刻，她终于明白，命运的齿轮已经悄然转动，一切才刚刚开始。"
)

_CH1_DEMO_REVISED = (
    "雾港的雨砸在铁皮檐上，老电台的指示灯隔三秒闪一下红光。"
    "林栖的手指悬在操作台上方，铁皮檐滴下的水声一下一下敲进死寂里，她死死盯着桌面上的旧纸条。\n\n"
    "纸条背面的日期是明天。字迹却是沈砚亲手写下的，笔锋收尾时微微向左撇，像他签了七年的巡查单。\n\n"
    "“别碰旋钮。”门外传来沈砚的声音，潮湿的鞋底在水泥地上停了半拍，“三点零七分之前，楼里没有活人。”\n\n"
    "林栖没有回头，指节抵在冰冷的铜旋钮边缘，顿了半秒。"
    "电流刺啦炸开，听筒里先响起的，竟是她自己刚才那声压低的呼吸。\n\n"
    "走廊尽头的电闸啪地跳落，整座灯塔瞬间沉入漆黑，只有听筒里的倒计时还在一下一下往回跳。"
)

_CH2_CONTENT = (
    "灯灭了四秒，备用煤油灯才在楼梯转角擦亮。火苗矮下去一寸，映出沈砚袖口沾着的白霜。\n\n"
    "“你刚才根本没在三楼。”林栖把纸条拍在铁盒盖上，“纸条是谁塞进门缝的？”\n\n"
    "沈砚没有答话，只从大衣内袋摸出半截断掉的铜钥匙。钥齿缺了最末一格，与老灯塔地下室的暗锁正好吻合。"
)

_CH3_CONTENT = (
    "三点零七分准点到来时，港外传来一声闷沉的汽笛。雾气贴着铁栏杆往里灌，像一条没有声音的河。\n\n"
    "老电台的指针猛地甩到底，磁带自行倒转起来，吐出一段十年前被港务局彻底抹除的求救频道。\n\n"
    "“若有人听见这段录音，”磁带里的声音沙哑得几乎失真，“千万别在起雾的夜里应答灯塔的呼号。”"
)


class DemoSeedService:
    """Creates independent, ready-to-explore demo books without touching LLM or stats."""

    def __init__(self, workspace: WorkspaceService, *, stats_service: Any = None) -> None:
        self._ws = workspace
        self._stats = stats_service

    def _next_demo_name(self) -> str:
        existing_names = {p.name for p in self._ws.list_projects()}
        if _DEMO_BASE_NAME not in existing_names:
            return _DEMO_BASE_NAME
        idx = 2
        while f"{_DEMO_BASE_NAME}({idx})" in existing_names:
            idx += 1
        return f"{_DEMO_BASE_NAME}({idx})"

    def seed_demo_project(self) -> WorkspaceResponse:
        existing_count = len(self._ws.list_projects())
        name = self._next_demo_name()
        created = self._ws.create_project(
            name=name,
            genre="悬疑幻想",
            state="体验版",
            story_core="老灯塔报务员林栖收到署名未来的警告纸条，每逢三点零七分旧电台都会连通十年前的失踪之夜。",
        )
        pid = created.project.id

        # Seed story core, worldbuilding, author note (P0)
        self._ws.create_story_asset(pid, "story_core", "核心悬念", "林栖必须在七夜之内查明电台呼号真相，否则将被困在起雾的旧时间线。")
        self._ws.create_story_asset(pid, "worldbuilding", "雾港铁律", "三点零七分之后灯塔不得开灯；凡回应未知呼号者，会在天亮前被抹除户籍记录。")
        self._ws.create_story_asset(pid, "note", "行文禁忌便签", "严禁直接写“他感到害怕/震惊”；保持冷峻悬疑节奏，不提前剧透沈砚真实身份。")

        # Seed 1 volume + 3 chapters (record_stats=False -> never inflates today's writing stats!)
        vol = self._ws.upsert_volume(pid, f"vol-{uuid.uuid4().hex[:8]}", {"title": "第一卷 午夜频率", "volumeOrder": 1, "volumeGoal": "揭开电台纸条来源"})
        ch1 = self._ws.create_chapter(pid, "第 1 章 午夜频率", chapter_order=1, content=_CH1_CONTENT, status="draft", volume_id=vol["id"], record_stats=False)
        self._ws.create_chapter(pid, "第 2 章 半截铜钥", chapter_order=2, content=_CH2_CONTENT, status="draft", volume_id=vol["id"], record_stats=False)
        self._ws.create_chapter(pid, "第 3 章 抹除的呼号", chapter_order=3, content=_CH3_CONTENT, status="draft", volume_id=vol["id"], record_stats=False)

        # Seed 2 characters + 1 relationship
        c1 = self._ws.upsert_character(pid, f"char-{uuid.uuid4().hex[:8]}", {"name": "林栖", "storyRole": "protagonist", "primaryFunction": "追查真相的报务员", "bottomLine": "绝不丢下失踪同伴线索"})
        c2 = self._ws.upsert_character(pid, f"char-{uuid.uuid4().hex[:8]}", {"name": "沈砚", "storyRole": "deuteragonist", "primaryFunction": "知道内情的前任巡查员", "bottomLine": "守住地下室封存档案"})
        self._ws.upsert_relationship(pid, f"rel-{uuid.uuid4().hex[:8]}", {"characterIdA": c1["id"], "characterIdB": c2["id"], "relType": "trust_tension", "relLabel": "互相试探的旧搭档", "strength": 72, "tension": 65})

        # Seed 2 active foreshadows + 2 lore entries (1 core rule)
        self._ws.upsert_foreshadow(pid, f"fore-{uuid.uuid4().hex[:8]}", {"code": "F001", "layer": "mid", "title": "明天日期的纸条", "surfaceTrace": "笔迹酷似沈砚", "truePointer": "来自三天后的回溯电波", "status": "planted", "plantedChapterId": ch1.id})
        self._ws.upsert_foreshadow(pid, f"fore-{uuid.uuid4().hex[:8]}", {"code": "F002", "layer": "long", "title": "断格铜钥匙", "surfaceTrace": "沈砚随身携带", "truePointer": "开启老灯塔封存录音室", "status": "advancing", "plantedChapterId": ch1.id})
        self._ws.upsert_lore_entry(pid, f"lore-{uuid.uuid4().hex[:8]}", {"category": "rule", "name": "三点零七分禁令", "aliases": ["午夜铁律"], "summary": "雾港夜航绝对禁令，违者会被时间潮汐吞没。", "isCoreRule": True})
        self._ws.upsert_lore_entry(pid, f"lore-{uuid.uuid4().hex[:8]}", {"category": "location", "name": "雾港老灯塔", "aliases": ["旧电台"], "summary": "建于四十年前的海崖废弃信号站，地下室藏有失踪案磁带。", "isCoreRule": False})

        # Pre-seed 1 pending Diff candidate on Chapter 1 with complete v1.3 provenance
        before_sc = scan_prose_deterministic(_CH1_CONTENT)
        after_sc = scan_prose_deterministic(_CH1_DEMO_REVISED)
        run = self._ws.create_run(pid, ch1.id, "fusion_revision", "去 AI 味示范修订", None, {"demo": True})
        self._ws.save_revision(
            run.id, pid, ch1.id, _CH1_CONTENT, _CH1_DEMO_REVISED,
            ["示例：消除 3 处高频 AI 腔与章末升华", "以动作停顿和跳闸声响重写结尾钩子"],
            [], [], {}, {}, status="pending", scope="chapter",
            base_content_hash=compute_text_hash(_CH1_CONTENT),
            source_engine="fusion", polish_intensity="medium",
            provenance={
                "polishIntensity": "medium",
                "beforeDeAiScore": int(before_sc["deAiScore"]),
                "afterDeAiScore": int(after_sc["deAiScore"]),
                "scoreDelta": int(after_sc["deAiScore"]) - int(before_sc["deAiScore"]),
                "resolvedCliches": ["空气仿佛凝固", "眼神微冷", "命运的齿轮"],
                "styleProfile": None,
                "usedMaterials": [],
                "missingEngineHint": "体验示例书预置修订稿，绑定风格包或素材库后可生成专属润色。",
                "plagiarismGuard": {"level": "safe", "maxConsecutiveChars": 0, "overlapRatio": 0.0, "autoRewritten": False, "thresholdChars": 12, "matches": []},
            },
        )
        self._ws.complete_run(run.id, {"demo": True}, "已预置示例 Diff 候选修订稿")
        self._ws.update_context(pid, chapterId=ch1.id, activePanel="editor")

        if self._stats is not None:
            try:
                self._stats.record_event("demo_project_seeded", project_id=pid, numeric_value=1.0, meta={"ok": True, "existing_project_count": existing_count})
            except Exception:
                pass
        return self._ws.get_workspace(pid, include_chapter_content=False)
