"""P0.1 规格层 gate_check：9 阶段结构化判据（v4 §4 P0.1）。

每阶段硬 gate = 结构化字段非空 / 数量达标（程序化、可靠，无 LLM 依赖）。
评分软门 + 一票否决留 P0.8（score=None）。
阶段判据对齐用户 skill 9 阶段门 + v4 阶段判据表。
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field

from .workspace_service import WorkspaceService
from ..schemas import PhaseStatusItem, PhaseStatusResponse

# 9 阶段（用户 skill 主线）
PHASES = [
    "genre_positioning", "story_core", "worldbuilding", "character",
    "volume_outline", "chapter_outline", "tracking", "body", "revision",
]

# 评分阈值（软门合格线，百分制）。评分引擎与 gate 共用这一份，避免两处副本漂移。
#
# 75 而非 90：评分是 N 个维度各 0-5 分求平均再 ×20，90 分要求平均 4.5/5。
# LLM 自评很难稳定给出这么高的分，阈值定 90 会导致几乎每轮都判"不合格"，
# 自动修复轮次白烧 token 且最终仍拦不住——实际效果等于没有软门。
PHASE_THRESHOLDS = {
    "genre_positioning": 75, "story_core": 75, "worldbuilding": 75,
    "character": 75, "volume_outline": 75, "chapter_outline": 75,
    "tracking": 75, "body": 75, "revision": 75,
}

# 9 阶段中文标签（前端 StageGateBar 展示）
PHASE_LABELS = {
    "genre_positioning": "题材定位",
    "story_core": "故事核",
    "worldbuilding": "世界观",
    "character": "角色",
    "volume_outline": "卷纲",
    "chapter_outline": "章纲",
    "tracking": "追踪",
    "body": "正文",
    "revision": "修订",
}

# PhaseGraph 生成的是“待确认写入计划”，这里只允许本阶段的写工具。
# 查询上下文由 Planner 在规划前装配，不应混进用户确认的 write_plan。
PHASE_ALLOWED_TOOLS = {
    "genre_positioning": {"write_genre_spec"},
    "story_core": {"write_story_core_spec"},
    "worldbuilding": {"write_worldbuilding_spec"},
    "character": {"create_character", "update_character", "create_relationship"},
    "volume_outline": {"write_volume_outline"},
    "chapter_outline": {"write_chapter_outline"},
    "tracking": {"create_foreshadow", "update_foreshadow"},
    "body": {"generate_chapter"},
    "revision": {"revise_chapter"},
}

SETTING_TOOLS = set().union(*PHASE_ALLOWED_TOOLS.values())


@dataclass
class GateState:
    """单次 gate_check 结果。score 留 P0.8 接入。"""
    current_phase: str
    ready: bool
    missing: list[str] = field(default_factory=list)
    allowed_tools: list[str] = field(default_factory=list)
    score: dict | None = None


def _loads_struct(s) -> dict:
    """story_assets.structured_data（TEXT JSON）→ dict。"""
    if isinstance(s, dict):
        return s
    if not s:
        return {}
    try:
        v = json.loads(s)
        return v if isinstance(v, dict) else {}
    except Exception:
        return {}


class GateService:
    """阶段门服务：按 9 阶段顺序找第一个未达标阶段，给 allowed_tools/missing。"""

    def __init__(self, workspace: WorkspaceService) -> None:
        self.workspace = workspace

    def _load_phase_inputs(self, project_id: str) -> tuple:
        ws = self.workspace
        project = ws.get_project(project_id)
        assets = ws.list_story_assets(project_id)
        characters = ws.list_characters(project_id)
        volumes = ws.list_volumes(project_id)
        chapters = ws.list_chapters(project_id)
        foreshadows = ws.list_foreshadows(project_id)
        return project, assets, characters, volumes, chapters, foreshadows

    def validate_phase(self, project_id: str, phase: str) -> list[str]:
        """PhaseValidator 职责：返回指定阶段的缺失字段列表（空=达标）。纯校验，不改状态。

        架构重构后，gate 不再决定"当前阶段是什么"，只负责"某阶段是否达标/缺什么"。
        当前阶段真相源在 projects.current_phase，由 PhaseManager 管理。
        """
        if phase not in PHASES:
            return [f"未知阶段：{phase}"]
        project, assets, characters, volumes, chapters, foreshadows = self._load_phase_inputs(project_id)
        return self._check_phase(
            phase, project, assets, characters, volumes, chapters, foreshadows, project_id,
        )

    def derive_current_phase(self, project_id: str) -> str:
        """纯推导当前阶段：遍历 9 阶段找第一个未达标；全达标停在 revision。无副作用。

        ⚠️ 这是推导结果，不是真相源。真相源是 projects.current_phase（PhaseManager 管理）。
        本方法仅供 PhaseManager 懒回填、phase-status 展示分界、旧调用方兼容使用。
        """
        project, assets, characters, volumes, chapters, foreshadows = self._load_phase_inputs(project_id)
        for phase in PHASES:
            missing = self._check_phase(
                phase, project, assets, characters, volumes, chapters, foreshadows, project_id,
            )
            if missing:
                return phase
        return "revision"

    def gate_check(self, project_id: str) -> GateState:
        """兼容入口：derive + validate 组合。

        ⚠️ GateState.current_phase 是推导结果，非真相源。权威阶段请读
        PhaseManager.get_current_phase()。保留此方法供 to_phase_status 与旧调用方兼容。
        """
        phase = self.derive_current_phase(project_id)
        missing = self.validate_phase(project_id, phase)
        ready = (not missing) and phase == "revision"
        return GateState(
            current_phase=phase,
            ready=ready,
            missing=missing,
            allowed_tools=sorted(PHASE_ALLOWED_TOOLS.get(phase, SETTING_TOOLS)),
        )

    def to_phase_status(self, project_id: str, current_phase: str | None = None) -> PhaseStatusResponse:
        """构建 9 阶段 5 态总览（供前端 StageGateBar）。

        current_phase 优先用传入的显式真相源（PhaseManager.get_current_phase）；
        未传则用 derive 兜底。intake_status 从 projects 读。
        status：current 之前=done；==current=in_progress；之后=locked。
        """
        try:
            intake_status = self.workspace.get_project_phase_state(project_id)["intake_status"]
        except Exception:
            intake_status = "not_started"
        phase = current_phase or self.derive_current_phase(project_id)
        current_allowed = sorted(PHASE_ALLOWED_TOOLS.get(phase, SETTING_TOOLS))
        current_idx = PHASES.index(phase) if phase in PHASES else 0
        items: list[PhaseStatusItem] = []
        for i, key in enumerate(PHASES):
            missing = self.validate_phase(project_id, key)
            if i > current_idx:
                st = "locked"
            elif i == current_idx:
                st = "in_progress"
            else:
                st = "done" if not missing else "blocked"
            items.append(PhaseStatusItem(
                key=key, label=PHASE_LABELS[key], status=st,
                missing=missing if i == current_idx or st == "blocked" else [],
                allowed_tools=current_allowed if i == current_idx else [],
                threshold=PHASE_THRESHOLDS[key],
            ))
        done_count = sum(1 for it in items if it.status == "done")
        completion = round(done_count / len(PHASES) * 100) if PHASES else 0
        current_missing = self.validate_phase(project_id, phase) if phase in PHASES else []
        ready = (phase == "revision") and (not current_missing)
        return PhaseStatusResponse(
            phases=items,
            current_phase=phase,
            intake_status=intake_status,
            completion=completion,
            ready=ready,
            current_missing=current_missing,
            current_allowed_tools=current_allowed,
        )

    # ── 各阶段判据（返回 missing 字段列表；空 = 达标）──

    def _check_phase(self, phase, project, assets, characters, volumes,
                     chapters, foreshadows, project_id) -> list[str]:
        missing: list[str] = []

        if phase == "genre_positioning":
            if not (project.genre or "").strip():
                missing.append("project.genre")
            # 同时检查 specify.genre 资产的结构化字段
            genre_spec = self._spec_data(assets, "genre")
            if not genre_spec.get("platform"):
                missing.append("specify.genre.platform")
            if not genre_spec.get("reader"):
                missing.append("specify.genre.reader")
            if not genre_spec.get("emotion_promise"):
                missing.append("specify.genre.emotion_promise")
            if not genre_spec.get("main_genre"):
                missing.append("specify.genre.main_genre")
            if not genre_spec.get("one_liner"):
                missing.append("specify.genre.one_liner")

        elif phase == "story_core":
            if not (project.story_core or "").strip():
                missing.append("project.story_core")
            # 同时检查 specify.story_core 资产的结构化字段
            core_spec = self._spec_data(assets, "story_core")
            if not core_spec.get("one_liner"):
                missing.append("specify.story_core.one_liner")
            if not core_spec.get("protagonist"):
                missing.append("specify.story_core.protagonist")
            if not core_spec.get("goal"):
                missing.append("specify.story_core.goal")
            if not core_spec.get("obstacle"):
                missing.append("specify.story_core.obstacle")
            if not core_spec.get("cost"):
                missing.append("specify.story_core.cost")
            if not core_spec.get("engine"):
                missing.append("specify.story_core.engine")

        elif phase == "worldbuilding":
            wb = next((a for a in assets if a.type == "worldbuilding"), None)
            content = (wb.content if wb else "") or ""
            if len(content) < 200:
                missing.append("worldbuilding.content≥200字")
            sd = _loads_struct(wb.structured_data) if wb else {}
            for f in ("core_rules", "resources", "cost_zones", "main_conflict"):
                if not sd.get(f):
                    missing.append(f"worldbuilding.{f}")

        elif phase == "character":
            if len(characters) < 5:
                missing.append("characters≥5")
            for c in characters:
                for f in ("storyRole", "primaryFunction", "externalGoal", "internalGap", "pressureDefault"):
                    if not c.get(f):
                        missing.append(f"character[{c.get('name', '?')}].{f}")
                        break
            try:
                rels = self.workspace.list_relationships(project_id)
            except Exception:
                rels = []
            if not rels:
                missing.append("relationships≥1")

        elif phase == "volume_outline":
            if not volumes:
                missing.append("volumes≥1")
            for v in volumes:
                for field_name in (
                    "volumeFunction", "startState", "volumeGoal", "volumeObstacle",
                    "climaxPayoff", "volumeEndChange",
                ):
                    if not str(v.get(field_name) or "").strip():
                        missing.append(f"volume[{v.get('title', '?')}].{field_name}")
                if len(v.get("emotionCurve") or []) < 3:
                    missing.append(f"volume[{v.get('title', '?')}].emotionCurve≥3")

        elif phase == "chapter_outline":
            if not chapters:
                missing.append("chapters≥1")
            for ch in chapters:
                co = self._safe_outline(ch.id)
                if not co:
                    missing.append(f"chapter[{ch.title}].无章纲")
                    continue
                if not (co.get("chapterFunction") or "").strip():
                    missing.append(f"chapter[{ch.title}].chapterFunction")
                if not (co.get("protagonistGoal") or "").strip():
                    missing.append(f"chapter[{ch.title}].protagonistGoal")
                if not (co.get("externalObstacle") or "").strip():
                    missing.append(f"chapter[{ch.title}].externalObstacle")
                if len(co.get("sceneSequence") or []) < 3:
                    missing.append(f"chapter[{ch.title}].sceneSequence≥3")
                if not (co.get("payoffBeat") or "").strip():
                    missing.append(f"chapter[{ch.title}].payoffBeat")
                if not (co.get("chapterEndHook") or "").strip():
                    missing.append(f"chapter[{ch.title}].chapterEndHook")
                if not (co.get("stateChange") or "").strip():
                    missing.append(f"chapter[{ch.title}].stateChange")
                if not co.get("participants"):
                    missing.append(f"chapter[{ch.title}].participants")

        elif phase == "tracking":
            if not foreshadows:
                missing.append("foreshadows≥1")
            for fs in foreshadows:
                if not fs.get("targetResolveChapterId"):
                    missing.append(f"foreshadow[{fs.get('title', '?')}].targetResolveChapterId")
            # character_states 初版：P0.6 在 body 首章自动初始化，此处不硬卡（注释明示）

        elif phase == "body":
            if not chapters:
                missing.append("chapters≥1")
            for ch in chapters:
                co = self._safe_outline(ch.id)
                if co and not co.get("participants"):
                    missing.append(f"chapter[{ch.title}].participants")
                if len((ch.content or "").strip()) < 500:
                    missing.append(f"chapter[{ch.title}].content≥500字")

        elif phase == "revision":
            if not chapters:
                missing.append("chapters≥1")
            for ch in chapters:
                if ch.status not in ("revised", "locked"):
                    missing.append(f"chapter[{ch.title}].status=revised|locked")

        return missing

    # ── 辅助 ──

    @staticmethod
    def _spec_data(assets, subtype: str) -> dict:
        """取 story_assets(type=specify, subtype=*) 的 structured_data。"""
        for a in assets:
            if a.type == "specify" and (a.subtype or "") == subtype:
                return _loads_struct(a.structured_data)
        return {}

    def _safe_outline(self, chapter_id: str) -> dict:
        try:
            return self.workspace.get_chapter_outline(chapter_id) or {}
        except Exception:
            return {}
