"""Pure local privacy-first writing statistics & event service (v1.3 M3-5 / AC-22).

STRICT PRIVACY GUARANTEE:
- Zero network calls, zero external SDKs.
- Strips forbidden prose, book titles, character names, API keys, and file paths
  before persisting to ``local_metric_events``.
- ``clear_local_stats()`` only clears ``writing_stats_daily`` and ``local_metric_events``.
"""

from __future__ import annotations

import json
import logging
import uuid
from collections import Counter
from datetime import datetime, timedelta
from typing import Any

from ..schemas import (
    DailyWritingStatPoint,
    LocalStatsClearResponse,
    LocalStatsResponse,
    TopMaterialCategoryStat,
)
from .workspace_service import WorkspaceService, now_iso

logger = logging.getLogger(__name__)

_FORBIDDEN_META_KEYS = frozenset({
    "content", "text", "sourcetext", "revisedtext", "source_text", "revised_text",
    "title", "bookname", "book_name", "projectname", "project_name",
    "charactername", "character_name", "apikey", "api_key", "key", "secret",
    "path", "filepath", "file_path", "excerpt", "diagnosis", "advice", "snippet",
})


def _sanitize_meta(meta: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(meta, dict):
        return {}
    clean: dict[str, Any] = {}
    for k, v in meta.items():
        ks = str(k or "").strip()
        if not ks or ks.lower() in _FORBIDDEN_META_KEYS:
            continue
        if isinstance(v, (bool, int, float)):
            clean[ks] = v
        elif isinstance(v, str):
            clean[ks] = v[:40]
    return clean


class StatsService:
    """Aggregates purely local SQLite writing metrics and sanitized event counts."""

    def __init__(self, workspace: WorkspaceService) -> None:
        self._ws = workspace

    def record_event(
        self,
        event_type: str,
        *,
        project_id: str = "",
        category: str = "",
        numeric_value: float = 0.0,
        meta: dict[str, Any] | None = None,
    ) -> None:
        clean_type = str(event_type or "").strip()[:60]
        if not clean_type:
            return
        safe_meta = _sanitize_meta(meta)
        with self._ws._lock:
            with self._ws.conn:
                self._ws.conn.execute(
                    """
                    INSERT INTO local_metric_events (
                        id, event_type, project_id, category, numeric_value, meta_json, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        f"evt-{uuid.uuid4().hex[:12]}",
                        clean_type,
                        str(project_id or "")[:64],
                        str(category or "")[:32],
                        float(numeric_value or 0.0),
                        json.dumps(safe_meta, ensure_ascii=False),
                        now_iso(),
                    ),
                )

    def get_local_stats(self, *, days: int = 7, project_id: str | None = None) -> LocalStatsResponse:
        safe_days = 30 if int(days or 7) >= 30 else 7
        today_dt = datetime.now().date()
        today_key = today_dt.strftime("%Y-%m-%d")
        yesterday_key = (today_dt - timedelta(days=1)).strftime("%Y-%m-%d")
        start_key = (today_dt - timedelta(days=safe_days - 1)).strftime("%Y-%m-%d")

        with self._ws._lock:
            conn = self._ws.conn
            if project_id:
                daily_rows = conn.execute(
                    """
                    SELECT date_key, SUM(net_words) AS net_w, SUM(words_added) AS add_w, SUM(saves_count) AS saves
                    FROM writing_stats_daily
                    WHERE project_id = ? AND date_key >= ?
                    GROUP BY date_key
                    """,
                    (project_id, min(start_key, yesterday_key)),
                ).fetchall()
            else:
                daily_rows = conn.execute(
                    """
                    SELECT date_key, SUM(net_words) AS net_w, SUM(words_added) AS add_w, SUM(saves_count) AS saves
                    FROM writing_stats_daily
                    WHERE date_key >= ?
                    GROUP BY date_key
                    """,
                    (min(start_key, yesterday_key),),
                ).fetchall()

            by_date: dict[str, tuple[int, int, int]] = {
                str(r["date_key"]): (int(r["net_w"] or 0), int(r["add_w"] or 0), int(r["saves"] or 0))
                for r in daily_rows
            }
            series: list[DailyWritingStatPoint] = []
            period_total = 0
            for offset in range(safe_days - 1, -1, -1):
                dk = (today_dt - timedelta(days=offset)).strftime("%Y-%m-%d")
                nw, aw, sc = by_date.get(dk, (0, 0, 0))
                period_total += nw
                series.append(DailyWritingStatPoint(date=dk, netWords=nw, wordsAdded=aw, savesCount=sc))

            today_words = by_date.get(today_key, (0, 0, 0))[0]
            yesterday_words = by_date.get(yesterday_key, (0, 0, 0))[0]
            # Chapter target hit rate
            p_where = "WHERE id = ?" if project_id else ""
            p_args: tuple[Any, ...] = (project_id,) if project_id else ()
            proj_rows = conn.execute(f"SELECT id, writing_params_json FROM projects {p_where}", p_args).fetchall()
            targets_by_proj: dict[str, int] = {}
            for pr in proj_rows:
                try:
                    raw = json.loads(pr["writing_params_json"] or "{}")
                    targets_by_proj[str(pr["id"])] = max(500, int(raw.get("targetWordsPerChapter") or 3000))
                except Exception:
                    targets_by_proj[str(pr["id"])] = 3000

            ch_where = "WHERE project_id = ?" if project_id else ""
            ch_rows = conn.execute(f"SELECT project_id, content FROM chapters {ch_where}", p_args).fetchall()
            non_empty = 0
            hit_count = 0
            for ch in ch_rows:
                eff_len = len("".join((ch["content"] or "").split()))
                if eff_len > 0:
                    non_empty += 1
                    if eff_len >= targets_by_proj.get(str(ch["project_id"]), 3000):
                        hit_count += 1
            hit_rate = round((hit_count / non_empty) * 100.0, 1) if non_empty > 0 else 0.0

            # Revision stats & De-AI score delta
            rev_rows = conn.execute(
                f"SELECT status, provenance_json FROM revisions {ch_where}", p_args
            ).fetchall()
            diff_total = len(rev_rows)
            applied_cnt = sum(1 for r in rev_rows if r["status"] == "applied")
            rollback_cnt = sum(1 for r in rev_rows if r["status"] == "rolled_back")
            before_scores: list[float] = []
            after_scores: list[float] = []
            for r in rev_rows:
                try:
                    prov = json.loads(r["provenance_json"] or "{}")
                except Exception:
                    continue
                if isinstance(prov, dict) and prov.get("beforeDeAiScore") is not None and prov.get("afterDeAiScore") is not None:
                    before_scores.append(float(prov["beforeDeAiScore"]))
                    after_scores.append(float(prov["afterDeAiScore"]))

            ev_where = "WHERE project_id = ?" if project_id else ""
            ev_rows = conn.execute(
                f"SELECT event_type, category, meta_json FROM local_metric_events {ev_where}", p_args
            ).fetchall()
            plag_intercepts = 0
            style_usage = 0
            cat_counter: Counter[str] = Counter()
            for ev in ev_rows:
                et = str(ev["event_type"] or "")
                if et == "plagiarism_guard_triggered":
                    try:
                        m = json.loads(ev["meta_json"] or "{}")
                        if m.get("level") in ("medium", "high"):
                            plag_intercepts += 1
                    except Exception:
                        pass
                elif et == "material_used" and ev["category"]:
                    cat_counter[str(ev["category"])] += 1
                elif et == "style_used":
                    style_usage += 1

        return LocalStatsResponse(
            days=safe_days,
            todayWords=today_words,
            yesterdayWords=yesterday_words,
            todayDelta=today_words - yesterday_words,
            periodTotalWords=period_total,
            dailySeries=series,
            chapterTargetHitRate=hit_rate,
            deAiAvgBefore=round(sum(before_scores) / len(before_scores), 1) if before_scores else None,
            deAiAvgAfter=round(sum(after_scores) / len(after_scores), 1) if after_scores else None,
            deAiSampleCount=len(before_scores),
            diffTotalCount=diff_total,
            diffAcceptRate=round((applied_cnt / diff_total) * 100.0, 1) if diff_total > 0 else 0.0,
            diffRollbackRate=round((rollback_cnt / max(1, applied_cnt + rollback_cnt)) * 100.0, 1)
            if (applied_cnt + rollback_cnt) > 0
            else 0.0,
            plagiarismInterceptCount=plag_intercepts,
            topMaterialCategories=[
                TopMaterialCategoryStat(category=cat, count=cnt)
                for cat, cnt in cat_counter.most_common(5)
            ],
            styleUsageCount=style_usage,
        )

    def clear_local_stats(self) -> LocalStatsClearResponse:
        with self._ws._lock:
            with self._ws.conn:
                self._ws.conn.execute("DELETE FROM writing_stats_daily")
                self._ws.conn.execute("DELETE FROM local_metric_events")
        return LocalStatsClearResponse(status="cleared")
