"""Unified single-source anti-plagiarism guard engine (v1.3 M3-1 / B-01 / AC-07).

Replaces all legacy ad-hoc 10-char overlap checks across the codebase:
- Chinese/alphanumeric normalization with original-span mapping
- 8-gram inverted index + longest common contiguous substring (LCCS) seed-and-extend (< 15ms)
- Built-in <=4-char common Chinese idiom / stock-phrase whitelist
- Project-level proper-noun whitelist (characters, aliases, lore entries)
- Short-paragraph (< 40 normalized chars) exemption from 8-gram overlap ratio
- Unified threshold from FeatureFlagsService (default 12 chars, configurable 8..20)
- Per-Hunk annotation setting defaultAccepted=False on level=="high"
"""

from __future__ import annotations

import re
from collections import defaultdict
from typing import Any

_NORM_CHAR_RE = re.compile(r"[\u4e00-\u9fffA-Za-z0-9]")

# Built-in common <=4-char Chinese idioms and narrative stock phrases to avoid false positives
COMMON_IDIOM_WHITELIST: frozenset[str] = frozenset({
    "不由自主", "毫不犹豫", "小心翼翼", "若无其事", "大吃一惊", "面色一变",
    "眉头一皱", "微微一笑", "冷笑一声", "一言不发", "无可奈何", "不可思议",
    "目瞪口呆", "心照不宣", "沉默片刻", "转过身去", "回过头来", "摇了摇头",
    "点了点头", "深吸一口", "咬了咬牙", "攥紧拳头", "缓缓开口", "沉声说道",
    "低声说道", "不知所措", "恍然大悟", "不动声色", "一动不动", "面无表情",
    "神色不变", "脸色微变", "心神一震", "下意识地", "紧接着", "与此同时",
    "毫无疑问", "话音刚落", "话音未落", "不由得", "忍不住", "猛地一震",
    "不约而同", "鸦雀无声", "死一般的", "一瞬间", "下一秒", "片刻之后",
    "半晌之后", "转眼之间", "电光火石", "千钧一发", "不寒而栗", "毛骨悚然",
    "心如刀绞", "怒火中烧", "咬牙切齿", "气急败坏", "惊慌失措", "落荒而逃",
    "不以为然", "不以为意", "若有所思", "意味深长", "居高临下", "不置可否",
    "嗤笑一声", "叹了口气", "长舒一口", "目光一沉", "眼神一冷", "脸色一沉",
})

_NGRAM_SIZE = 8
_SHORT_TEXT_EXEMPT_CHARS = 40
_HIGH_OVERLAP_RATIO = 0.15
_MEDIUM_OVERLAP_RATIO = 0.10


def normalize_with_map(text: str) -> tuple[str, list[int]]:
    """Strip whitespace & punctuation, returning (normalized_str, orig_index_per_char)."""
    chars: list[str] = []
    idx_map: list[int] = []
    for idx, ch in enumerate(text or ""):
        if _NORM_CHAR_RE.match(ch):
            chars.append(ch.lower())
            idx_map.append(idx)
    return "".join(chars), idx_map


def _mask_proper_nouns(norm_text: str, terms: list[str], sentinel: str) -> str:
    """Replace whitelisted proper nouns with non-matching sentinel chars of identical length.

    Using distinct sentinels for candidate vs. reference guarantees proper nouns
    never match and never bridge two adjacent fragments into a false long match.
    """
    if not norm_text or not terms:
        return norm_text
    masked = norm_text
    for term in terms:
        if term and term in masked:
            masked = masked.replace(term, sentinel * len(term))
    return masked


def _is_idiom_only_match(snippet: str, *, min_residual_chars: int = 4) -> bool:
    """Return True if stripping built-in common idioms leaves < min_residual_chars."""
    if not snippet:
        return True
    residual = snippet
    for idiom in COMMON_IDIOM_WHITELIST:
        if idiom in residual:
            residual = residual.replace(idiom, "")
            if len(residual) < min_residual_chars:
                return True
    return len(residual) < min_residual_chars


def _split_paragraphs_1based(text: str) -> list[str]:
    normalized = (text or "").replace("\r\n", "\n").replace("\r", "\n")
    return [p.strip() for p in re.split(r"\n+", normalized) if p.strip()]


def collect_project_whitelist(workspace: Any, project_id: str | None) -> list[str]:
    """Collect current project's character names/aliases and lore entry names/aliases."""
    if workspace is None or not project_id:
        return []
    terms: set[str] = set()
    try:
        for ch in workspace.list_characters(project_id) or []:
            name = str(ch.get("name") or "").strip()
            if len(name) >= 2:
                terms.add(name)
            for al in ch.get("aliases") or []:
                al_s = str(al or "").strip()
                if len(al_s) >= 2:
                    terms.add(al_s)
    except Exception:
        pass
    try:
        for entry in workspace.list_lore_entries(project_id, limit=200) or []:
            name = str(entry.get("name") or "").strip()
            if len(name) >= 2:
                terms.add(name)
            for al in entry.get("aliases") or []:
                al_s = str(al or "").strip()
                if len(al_s) >= 2:
                    terms.add(al_s)
    except Exception:
        pass
    return sorted(terms, key=len, reverse=True)


class PlagiarismGuard:
    """Single authoritative anti-plagiarism guard for style scanning and dual-engine revision."""

    def __init__(self, feature_flags: Any = None, *, default_threshold_chars: int = 12) -> None:
        self._feature_flags = feature_flags
        self._default_threshold_chars = max(8, min(20, int(default_threshold_chars)))

    def resolve_config(self, threshold_override: int | None = None) -> tuple[bool, bool, int]:
        if self._feature_flags is not None:
            enabled, auto_rw, max_chars = self._feature_flags.plagiarism_guard_config()
        else:
            enabled, auto_rw, max_chars = True, True, self._default_threshold_chars
        if threshold_override is not None:
            max_chars = max(8, min(20, int(threshold_override)))
        return enabled, auto_rw, max_chars

    @staticmethod
    def _prepare_whitelist(whitelist_terms: list[str] | None) -> list[str]:
        if not whitelist_terms:
            return []
        cleaned: set[str] = set()
        for raw in whitelist_terms:
            norm, _ = normalize_with_map(str(raw or ""))
            if len(norm) >= 2:
                cleaned.add(norm)
        return sorted(cleaned, key=len, reverse=True)

    @staticmethod
    def _build_ref_index(
        references: list[dict[str, Any]],
        norm_whitelist: list[str],
    ) -> tuple[list[dict[str, Any]], dict[str, list[tuple[int, int]]]]:
        prepared_refs: list[dict[str, Any]] = []
        ngram_index: dict[str, list[tuple[int, int]]] = defaultdict(list)

        for ref in references or []:
            raw_text = str(ref.get("text") or "").strip()
            if not raw_text:
                continue
            norm_ref, _ = normalize_with_map(raw_text)
            if len(norm_ref) < _NGRAM_SIZE:
                continue
            masked_ref = _mask_proper_nouns(norm_ref, norm_whitelist, "\x02")
            ref_idx = len(prepared_refs)
            prepared_refs.append({
                "sourceType": "style" if ref.get("sourceType") == "style" else "material",
                "sourceName": str(ref.get("sourceName") or ref.get("libraryName") or "参考原文"),
                "sceneType": str(ref.get("sceneType") or ref.get("category") or ""),
                "norm": masked_ref,
                "raw_norm": norm_ref,
            })
            limit = len(masked_ref) - _NGRAM_SIZE + 1
            for pos in range(limit):
                ng = masked_ref[pos : pos + _NGRAM_SIZE]
                if "\x02" in ng:
                    continue
                if _is_idiom_only_match(ng):
                    continue
                bucket = ngram_index[ng]
                if len(bucket) < 16:
                    bucket.append((ref_idx, pos))

        return prepared_refs, ngram_index

    def _scan_single_paragraph(
        self,
        para_text: str,
        para_index: int,
        prepared_refs: list[dict[str, Any]],
        ngram_index: dict[str, list[tuple[int, int]]],
        norm_whitelist: list[str],
    ) -> tuple[int, float, bool, list[dict[str, Any]]]:
        """Scan one paragraph against pre-built reference index.

        Returns (max_consecutive_chars, overlap_ratio, short_exempt, matches).
        """
        norm_cand, idx_map = normalize_with_map(para_text)
        n = len(norm_cand)
        if n == 0 or not prepared_refs:
            return 0, 0.0, n < _SHORT_TEXT_EXEMPT_CHARS, []

        masked_cand = _mask_proper_nouns(norm_cand, norm_whitelist, "\x01")
        effective_len = sum(1 for ch in masked_cand if ch != "\x01")
        short_exempt = effective_len < _SHORT_TEXT_EXEMPT_CHARS

        if n < _NGRAM_SIZE or not ngram_index:
            return 0, 0.0, short_exempt, []

        total_valid_ngrams = 0
        matched_ngram_positions: set[int] = set()
        # Track maximal intervals (start_c, end_c) -> (ref_idx, length)
        best_spans: dict[tuple[int, int], tuple[int, int]] = {}
        visited_diag_end: dict[tuple[int, int], int] = {}

        for i in range(n - _NGRAM_SIZE + 1):
            ng = masked_cand[i : i + _NGRAM_SIZE]
            if "\x01" in ng:
                continue
            total_valid_ngrams += 1
            postings = ngram_index.get(ng)
            if not postings:
                continue
            matched_ngram_positions.add(i)
            for ref_idx, r_pos in postings:
                diag = (ref_idx, i - r_pos)
                if visited_diag_end.get(diag, -1) > i:
                    continue
                ref_norm = prepared_refs[ref_idx]["norm"]
                r_len = len(ref_norm)
                # Extend left
                lc, lr = i, r_pos
                while lc > 0 and lr > 0 and masked_cand[lc - 1] == ref_norm[lr - 1] and masked_cand[lc - 1] != "\x01":
                    lc -= 1
                    lr -= 1
                # Extend right
                rc, rr = i + _NGRAM_SIZE, r_pos + _NGRAM_SIZE
                while rc < n and rr < r_len and masked_cand[rc] == ref_norm[rr] and masked_cand[rc] != "\x01":
                    rc += 1
                    rr += 1
                if rc > visited_diag_end.get(diag, -1):
                    visited_diag_end[diag] = rc
                span_norm = masked_cand[lc:rc]
                span_len = rc - lc
                if span_len < _NGRAM_SIZE or _is_idiom_only_match(span_norm):
                    continue
                for p in range(lc, max(lc + 1, rc - _NGRAM_SIZE + 1)):
                    matched_ngram_positions.add(p)
                prev = best_spans.get((lc, rc))
                if prev is None or span_len > prev[1]:
                    best_spans[(lc, rc)] = (ref_idx, span_len)

        overlap_ratio = 0.0
        if not short_exempt and total_valid_ngrams > 0:
            overlap_ratio = round(len(matched_ngram_positions) / total_valid_ngrams, 4)

        # Deduplicate overlapping spans (keep longest non-contained spans)
        sorted_spans = sorted(best_spans.items(), key=lambda kv: (kv[1][1], -kv[0][0]), reverse=True)
        chosen: list[tuple[int, int, int, int]] = []
        for (lc, rc), (ref_idx, span_len) in sorted_spans:
            if any(lc >= c_lc and rc <= c_rc for c_lc, c_rc, _, _ in chosen):
                continue
            chosen.append((lc, rc, ref_idx, span_len))
            if len(chosen) >= 8:
                break

        max_consecutive = chosen[0][3] if chosen else 0
        matches: list[dict[str, Any]] = []
        for lc, rc, ref_idx, span_len in chosen:
            ref_meta = prepared_refs[ref_idx]
            orig_start = idx_map[lc]
            orig_end = idx_map[rc - 1] + 1
            raw_snippet = para_text[orig_start:orig_end].strip()
            matches.append({
                "sourceType": ref_meta["sourceType"],
                "sourceName": ref_meta["sourceName"],
                "matchedText": raw_snippet,
                "snippet": raw_snippet,
                "charLen": span_len,
                "paragraphIndex": para_index,
                "sceneType": ref_meta["sceneType"],
            })

        return max_consecutive, overlap_ratio, short_exempt, matches

    @staticmethod
    def _classify_level(
        max_consecutive: int,
        overlap_ratio: float,
        *,
        threshold_chars: int,
        short_exempt: bool,
    ) -> str:
        medium_chars = max(8, threshold_chars - 4)
        if max_consecutive >= threshold_chars:
            return "high"
        if not short_exempt and overlap_ratio >= _HIGH_OVERLAP_RATIO:
            return "high"
        if max_consecutive >= medium_chars:
            return "medium"
        if not short_exempt and overlap_ratio >= _MEDIUM_OVERLAP_RATIO:
            return "medium"
        return "safe"

    def check(
        self,
        candidate_text: str,
        references: list[dict[str, Any]],
        *,
        threshold_chars: int | None = None,
        whitelist_terms: list[str] | None = None,
        respect_feature_flag: bool = True,
    ) -> dict[str, Any]:
        """Run unified anti-plagiarism check across all paragraphs of ``candidate_text``."""
        enabled, _auto_rw, eff_threshold = self.resolve_config(threshold_chars)
        if respect_feature_flag and not enabled:
            return {
                "level": "safe",
                "maxConsecutiveChars": 0,
                "overlapRatio": 0.0,
                "autoRewritten": False,
                "thresholdChars": eff_threshold,
                "shortTextExempt": False,
                "guardDisabled": True,
                "matches": [],
            }

        paras = _split_paragraphs_1based(candidate_text)
        if not paras or not references:
            norm_all, _ = normalize_with_map(candidate_text)
            return {
                "level": "safe",
                "maxConsecutiveChars": 0,
                "overlapRatio": 0.0,
                "autoRewritten": False,
                "thresholdChars": eff_threshold,
                "shortTextExempt": len(norm_all) < _SHORT_TEXT_EXEMPT_CHARS,
                "guardDisabled": False,
                "matches": [],
            }

        norm_whitelist = self._prepare_whitelist(whitelist_terms)
        prepared_refs, ngram_index = self._build_ref_index(references, norm_whitelist)

        all_matches: list[dict[str, Any]] = []
        max_consec = 0
        max_overlap = 0.0
        any_non_exempt = False
        level_rank = {"safe": 0, "medium": 1, "high": 2}
        overall_level = "safe"

        for idx, para in enumerate(paras, start=1):
            p_consec, p_overlap, p_exempt, p_matches = self._scan_single_paragraph(
                para, idx, prepared_refs, ngram_index, norm_whitelist
            )
            if not p_exempt:
                any_non_exempt = True
            if p_consec > max_consec:
                max_consec = p_consec
            if not p_exempt and p_overlap > max_overlap:
                max_overlap = p_overlap
            p_level = self._classify_level(
                p_consec, p_overlap, threshold_chars=eff_threshold, short_exempt=p_exempt
            )
            if level_rank[p_level] > level_rank[overall_level]:
                overall_level = p_level
            all_matches.extend(p_matches)

        # Deduplicate matches across paragraphs by (paragraphIndex, matchedText), keep highest charLen
        seen_keys: set[tuple[int, str]] = set()
        deduped_matches: list[dict[str, Any]] = []
        for m in sorted(all_matches, key=lambda x: (-x["charLen"], x["paragraphIndex"])):
            key = (m["paragraphIndex"], m["matchedText"])
            if key in seen_keys:
                continue
            seen_keys.add(key)
            deduped_matches.append(m)
            if len(deduped_matches) >= 12:
                break

        return {
            "level": overall_level,
            "maxConsecutiveChars": max_consec,
            "overlapRatio": round(max_overlap, 4),
            "autoRewritten": False,
            "thresholdChars": eff_threshold,
            "shortTextExempt": not any_non_exempt,
            "guardDisabled": False,
            "matches": deduped_matches,
        }

    def annotate_hunks(
        self,
        hunks: list[Any],
        references: list[dict[str, Any]] | None = None,
        *,
        provenance_matches: list[dict[str, Any]] | None = None,
        threshold_chars: int | None = None,
        whitelist_terms: list[str] | None = None,
    ) -> list[Any]:
        """Annotate each DiffHunk with plagiarismLevel, plagiarismMatches, and defaultAccepted=False for high."""
        enabled, _auto_rw, eff_threshold = self.resolve_config(threshold_chars)
        if not enabled or not hunks:
            return hunks

        if references:
            for hunk in hunks:
                rev_txt = getattr(hunk, "revised_text", "") or ""
                if not rev_txt.strip():
                    continue
                report = self.check(
                    rev_txt,
                    references,
                    threshold_chars=eff_threshold,
                    whitelist_terms=whitelist_terms,
                    respect_feature_flag=False,
                )
                hunk.plagiarism_level = report["level"]
                hunk.plagiarism_matches = report["matches"]
                if report["level"] == "high":
                    hunk.default_accepted = False
            return hunks

        # Fallback annotation using persisted provenance matches when raw references were not reloaded
        if provenance_matches:
            medium_chars = max(8, eff_threshold - 4)
            for hunk in hunks:
                rev_txt = getattr(hunk, "revised_text", "") or ""
                if not rev_txt.strip():
                    continue
                norm_hunk, _ = normalize_with_map(rev_txt)
                matched_for_hunk: list[dict[str, Any]] = []
                max_len = 0
                for m in provenance_matches:
                    mt = str(m.get("matchedText") or m.get("snippet") or "").strip()
                    if not mt:
                        continue
                    norm_mt, _ = normalize_with_map(mt)
                    if mt in rev_txt or (norm_mt and norm_mt in norm_hunk):
                        matched_for_hunk.append(m)
                        clen = int(m.get("charLen") or len(norm_mt))
                        if clen > max_len:
                            max_len = clen
                if matched_for_hunk:
                    hunk.plagiarism_matches = matched_for_hunk
                    if max_len >= eff_threshold:
                        hunk.plagiarism_level = "high"
                        hunk.default_accepted = False
                    elif max_len >= medium_chars:
                        hunk.plagiarism_level = "medium"
        return hunks
