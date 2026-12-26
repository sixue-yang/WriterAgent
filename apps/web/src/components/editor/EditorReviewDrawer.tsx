'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Crosshair,
  Info,
  KeyRound,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  WandSparkles,
  X
} from 'lucide-react';
import {
  emitLocalEvent,
  getEditorReview,
  getReadableErrorMessage,
  isApiError,
  polishEditorReviewAnnotation,
  runEditorReview
} from '@/lib/api/writer-agent-api';
import { ESCAPE_PRIORITY, useModalEscape } from '@/lib/modal-escape-stack';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import { splitNonEmptyParagraphs } from '@/components/diff/RevisionDiffPanel';
import type {
  ChapterPacingRole,
  EditorReviewAnnotation,
  EditorReviewDimensionKey,
  EditorReviewQuickMetrics,
  EditorReviewRecord,
  PolishIntensity,
  RevisionRecordSummary
} from '@/types/workspace';

export const CHAPTER_TAG_OPTIONS: ReadonlyArray<{
  value: ChapterPacingRole;
  label: string;
  hint: string;
}> = [
  { value: 'regular', label: '常规', hint: '常规连载章：严查爽点兑现与末 300 字追读钩子' },
  { value: 'transition', label: '日常过渡', hint: '日常过渡章：侧重情感铺垫与自然节奏，不强求高潮强钩子' },
  { value: 'volume_finale', label: '卷末收束', hint: '卷末收束章：侧重本卷伏笔回收与余韵收口' },
  { value: 'book_finale', label: '大结局', hint: '大结局章：侧重终章圆满度与余韵留白' }
];

export const EDITOR_REVIEW_DIMENSIONS: ReadonlyArray<{
  key: EditorReviewDimensionKey;
  label: string;
  weightLabel: string;
}> = [
  { key: 'ooc', label: '角色 OOC', weightLabel: '25%' },
  { key: 'pacing_payoff', label: '爽点节奏', weightLabel: '30%' },
  { key: 'density_bloat', label: '信息密度', weightLabel: '25%' },
  { key: 'ending_hook', label: '追读钩子', weightLabel: '20%' }
];

export const MIN_REVIEW_CHARS = 100;
export const FULL_LLM_REVIEW_CHARS = 300;

export function countNonWhitespaceChars(text: string): number {
  return (text || '').replace(/\s+/g, '').length;
}

/**
 * M3-3 B-05 三段字数门槛判定：
 * - `< 100`：`too_short`（拦截提示，不调 LLM）
 * - `100 ~ 299`：`quick_preview`（0-Token 免费基础快览，不调 LLM）
 * - `>= 300`：`full_llm`（完整主编四维 LLM 审稿）
 */
export function classifyReviewWordGate(
  nonWhitespaceChars: number
): 'too_short' | 'quick_preview' | 'full_llm' {
  if (nonWhitespaceChars < MIN_REVIEW_CHARS) return 'too_short';
  if (nonWhitespaceChars < FULL_LLM_REVIEW_CHARS) return 'quick_preview';
  return 'full_llm';
}

/**
 * M3-3 B-05 客户端防漂移校验：核对 1-based 目标自然段是否仍与批注 `targetExcerpt` 匹配。
 */
export function checkAnnotationExcerptMatch(
  chapterContent: string,
  paragraphIndex: number,
  targetExcerpt?: string
): boolean {
  const paras = splitNonEmptyParagraphs(chapterContent);
  if (paragraphIndex < 1 || paragraphIndex > paras.length) return false;
  const excerpt = (targetExcerpt || '').trim();
  if (!excerpt) return true;
  const targetPara = paras[paragraphIndex - 1].replace(/\s+/g, '');
  const normalizedExcerpt = excerpt.replace(/\s+/g, '');
  const probe = normalizedExcerpt.slice(0, Math.min(12, normalizedExcerpt.length));
  return targetPara.includes(probe);
}

/** OPS C-74：上轮总分对比徽标文案。 */
export function formatReviewScoreDelta(
  current: number,
  previous?: number | null
): string | null {
  if (typeof previous !== 'number' || Number.isNaN(previous)) return null;
  const delta = Math.round(current - previous);
  if (delta > 0) return `较上次 +${delta} 分`;
  if (delta < 0) return `较上次 ${delta} 分`;
  return '与上次持平';
}

function extractScoreValue(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (raw && typeof raw === 'object' && 'score' in raw) {
    const score = Number((raw as { score?: unknown }).score);
    return Number.isFinite(score) ? score : 0;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : 0;
}

export function resolveDimensionScore(
  review: EditorReviewRecord,
  key: EditorReviewDimensionKey
): number {
  const dims = review.dimensions ?? {};
  if (key === 'ooc') return extractScoreValue(dims.ooc ?? 0);
  if (key === 'pacing_payoff') return extractScoreValue(dims.pacingPayoff ?? dims.pacing_payoff ?? 0);
  if (key === 'density_bloat') return extractScoreValue(dims.densityBloat ?? dims.density_bloat ?? 0);
  return extractScoreValue(dims.endingHook ?? dims.ending_hook ?? 0);
}

function getDimensionLabel(raw: string): string {
  if (raw === 'ooc') return '角色 OOC';
  if (raw === 'pacing_payoff' || raw === 'pacingPayoff') return '爽点节奏';
  if (raw === 'density_bloat' || raw === 'densityBloat') return '信息密度';
  if (raw === 'ending_hook' || raw === 'endingHook') return '追读钩子';
  return raw;
}

function getSeverityMeta(severity: string): { label: string; cls: string } {
  if (severity === 'critical') {
    return {
      label: '必改',
      cls: 'border-danger-border bg-danger-soft text-danger-ink'
    };
  }
  if (severity === 'warning') {
    return {
      label: '建议',
      cls: 'border-warn-border bg-warn-soft text-warn-ink'
    };
  }
  return {
    label: '加分',
    cls: 'border-success-border bg-success-soft text-success'
  };
}

function formatReviewTime(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const sec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (sec < 60) return '刚刚审阅';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前审阅`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前审阅`;
  return `${Math.floor(hour / 24)} 天前审阅`;
}

function buildLocalQuickMetrics(
  chapterContent: string,
  targetWords = 3000
): EditorReviewQuickMetrics {
  const wordCount = countNonWhitespaceChars(chapterContent);
  const safeTarget = Math.max(500, targetWords || 3000);
  const targetProgressPct = Math.round((wordCount / safeTarget) * 100);
  const tail = chapterContent.slice(-300);
  const hasEndingHookSignal = /[？?！!……—]|突然|忽然|却见|竟|秘密|匿名|倒计时/.test(tail);
  return {
    wordCount,
    targetWords: safeTarget,
    targetProgressPct,
    deAiScore: 85,
    hasEndingHookSignal
  };
}

export type EditorReviewDrawerProps = {
  open: boolean;
  projectId: string;
  chapterId: string;
  chapterTitle?: string;
  chapterContent: string;
  chapterLocked?: boolean;
  targetWordsPerChapter?: number;
  initialChapterTag?: ChapterPacingRole;
  polishIntensity: PolishIntensity;
  needsReReviewAfterApply?: boolean;
  onClearReReviewNotice?: () => void;
  onLocateParagraph: (paragraphIndex: number) => void;
  onOpenDiff: (revision: RevisionRecordSummary) => void;
  onClose: () => void;
};

type ReviewErrorKind = 'none' | 'unconfigured' | 'feature_disabled' | 'too_short' | 'error';

/**
 * 主编级四维审稿抽屉（UI-18 · AC-14 ~ AC-16 · B-05 · Q4 · S-03 · OPS C-70 ~ C-74 & C-85）。
 */
export function EditorReviewDrawer({
  open,
  projectId,
  chapterId,
  chapterTitle,
  chapterContent,
  chapterLocked = false,
  targetWordsPerChapter = 3000,
  initialChapterTag = 'regular',
  polishIntensity,
  needsReReviewAfterApply = false,
  onClearReReviewNotice,
  onLocateParagraph,
  onOpenDiff,
  onClose
}: EditorReviewDrawerProps) {
  const titleId = useId();
  const { show: showToast } = useToast();
  const requestOpenLlmSettings = useWorkspaceStore((s) => s.requestOpenLlmSettings);
  const navigateToSettingsSection = useWorkspaceStore((s) => s.navigateToSettingsSection);

  const [chapterTag, setChapterTag] = useState<ChapterPacingRole>(initialChapterTag);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [polishingId, setPolishingId] = useState<string | null>(null);
  const [review, setReview] = useState<EditorReviewRecord | null>(null);
  const [previousOverallScore, setPreviousOverallScore] = useState<number | null>(null);
  const [quickMetrics, setQuickMetrics] = useState<EditorReviewQuickMetrics | null>(null);
  const [contentDrifted, setContentDrifted] = useState(false);
  const [driftConflict, setDriftConflict] = useState(false);
  const [quickPreviewHint, setQuickPreviewHint] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<ReviewErrorKind>('none');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useModalEscape(open, onClose, {
    priority: ESCAPE_PRIORITY.DRAWER,
    canClose: !running && !polishingId
  });

  useEffect(() => {
    setChapterTag(initialChapterTag);
  }, [initialChapterTag, chapterId]);

  const nonWhitespaceChars = useMemo(
    () => countNonWhitespaceChars(chapterContent),
    [chapterContent]
  );
  const wordGate = useMemo(
    () => classifyReviewWordGate(nonWhitespaceChars),
    [nonWhitespaceChars]
  );

  const handleGoFeatureFlags = useCallback(() => {
    onClose();
    navigateToSettingsSection('feature-flags');
  }, [navigateToSettingsSection, onClose]);

  const loadLatestReview = useCallback(async () => {
    if (!open || !projectId || !chapterId) return;
    setLoading(true);
    setErrorKind('none');
    setErrorMessage(null);
    setDriftConflict(false);
    try {
      const res = await getEditorReview(projectId, chapterId);
      setReview(res.review ?? null);
      setPreviousOverallScore(res.previousOverallScore ?? null);
      setContentDrifted(Boolean(res.contentDrifted));
      setQuickMetrics(res.quickMetrics ?? buildLocalQuickMetrics(chapterContent, targetWordsPerChapter));
      setQuickPreviewHint(res.hint ?? null);
      if (res.review?.chapterTag) {
        setChapterTag(res.review.chapterTag);
      }
    } catch (error) {
      const code = isApiError(error) ? error.code : undefined;
      const readable = getReadableErrorMessage(error);
      setQuickMetrics(buildLocalQuickMetrics(chapterContent, targetWordsPerChapter));
      if (code === 'FEATURE_DISABLED') {
        setErrorKind('feature_disabled');
        setErrorMessage(readable);
      } else if (isApiError(error) && error.status === 404) {
        setReview(null);
      } else {
        setErrorKind('error');
        setErrorMessage(readable);
      }
    } finally {
      setLoading(false);
    }
  }, [chapterContent, chapterId, open, projectId, targetWordsPerChapter]);

  useEffect(() => {
    if (open) {
      void loadLatestReview();
      closeBtnRef.current?.focus();
    }
  }, [loadLatestReview, open]);

  const handleRunReview = useCallback(async () => {
    if (!projectId || !chapterId || running) return;
    if (wordGate === 'too_short') {
      const msg = '当前章节不足 100 字，先多写几段再请主编审稿吧';
      setErrorKind('too_short');
      setErrorMessage(msg);
      showToast(msg, { type: 'warning' });
      return;
    }

    setRunning(true);
    setErrorKind('none');
    setErrorMessage(null);
    setDriftConflict(false);
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const res = await runEditorReview(projectId, chapterId, { chapterTag });
      const latencyMs = Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
      );
      setQuickMetrics(res.quickMetrics ?? buildLocalQuickMetrics(chapterContent, targetWordsPerChapter));
      setQuickPreviewHint(res.hint ?? null);
      if (res.reviewMode === 'quick_preview' || !res.review) {
        setReview(null);
        setContentDrifted(false);
        onClearReReviewNotice?.();
        showToast(
          res.hint || '当前正文不足 300 字，已展示 0-Token 基础快览；写满 300 字后可开启主编四维深度审稿',
          { type: 'info' }
        );
      } else {
        if (review && typeof review.overallScore === 'number') {
          setPreviousOverallScore(review.overallScore);
        } else if (typeof res.previousOverallScore === 'number') {
          setPreviousOverallScore(res.previousOverallScore);
        }
        setReview(res.review);
        setContentDrifted(false);
        onClearReReviewNotice?.();
        const criticalCount = (res.review.annotations ?? []).filter(
          (a) => a.severity === 'critical'
        ).length;
        emitLocalEvent('editor_review_completed', {
          overall_score: res.review.overallScore,
          annotation_count: (res.review.annotations ?? []).length,
          critical_count: criticalCount,
          latency_ms: latencyMs
        });
        showToast(`主编审稿完成，综合评分 ${res.review.overallScore} 分`, { type: 'success' });
      }
    } catch (error) {
      const code = isApiError(error) ? error.code : undefined;
      const readable = getReadableErrorMessage(error);
      setQuickMetrics((prev) => prev ?? buildLocalQuickMetrics(chapterContent, targetWordsPerChapter));
      if (code === 'LLM_NOT_CONFIGURED') {
        setErrorKind('unconfigured');
        setErrorMessage(readable);
        emitLocalEvent('llm_unconfigured_blocked', { feature: 'editor_review' });
        showToast(readable, {
          type: 'error',
          duration: 6500,
          action: {
            label: '去配置 API',
            onClick: () => {
              emitLocalEvent('llm_unconfigured_blocked', {
                feature: 'editor_review',
                entry_action_clicked: true
              });
              requestOpenLlmSettings();
            }
          }
        });
      } else if (code === 'FEATURE_DISABLED') {
        setErrorKind('feature_disabled');
        setErrorMessage(readable);
        showToast(readable, {
          type: 'warning',
          duration: 6500,
          action: { label: '去功能开关', onClick: handleGoFeatureFlags }
        });
      } else if (code === 'CHAPTER_TOO_SHORT_FOR_REVIEW') {
        setErrorKind('too_short');
        setErrorMessage(readable);
        showToast(readable, { type: 'warning' });
      } else {
        setErrorKind('error');
        setErrorMessage(readable);
        showToast(readable, { type: 'error' });
      }
    } finally {
      setRunning(false);
    }
  }, [
    chapterContent,
    chapterId,
    chapterTag,
    handleGoFeatureFlags,
    onClearReReviewNotice,
    projectId,
    requestOpenLlmSettings,
    review,
    running,
    showToast,
    targetWordsPerChapter,
    wordGate
  ]);

  const handleLocateAnnotation = useCallback(
    (ann: EditorReviewAnnotation) => {
      const matched = checkAnnotationExcerptMatch(
        chapterContent,
        ann.paragraphIndex,
        ann.targetExcerpt
      );
      if (!matched) {
        setContentDrifted(true);
        showToast('正文已修改，批注位置可能偏移，建议重新审稿', { type: 'warning' });
      }
      onClose();
      onLocateParagraph(ann.paragraphIndex);
    },
    [chapterContent, onClose, onLocateParagraph, showToast]
  );

  const handlePolishAnnotation = useCallback(
    async (ann: EditorReviewAnnotation) => {
      if (!review || !projectId || !chapterId || polishingId) return;
      if (chapterLocked) {
        emitLocalEvent('chapter_lock_blocked', { source: 'editor_ui', action: 'ai_write' });
        showToast('本章已定稿锁定，请先解锁后再按批注精修', { type: 'warning' });
        return;
      }
      setPolishingId(ann.id);
      setDriftConflict(false);
      try {
        const res = await polishEditorReviewAnnotation(projectId, chapterId, {
          reviewId: review.id,
          annotationId: ann.id,
          polishIntensity
        });
        emitLocalEvent('editor_review_annotation_polished', {
          dimension: ann.dimension,
          polish_intensity: polishIntensity
        });
        showToast('已按主编批注生成候选修订稿，请对比确认', { type: 'success' });
        onClose();
        onOpenDiff({
          ...res.revision,
          status: res.revision.status ?? 'pending'
        });
      } catch (error) {
        const code = isApiError(error) ? error.code : undefined;
        const readable = getReadableErrorMessage(error);
        if (code === 'REVISION_CONFLICT' || (isApiError(error) && error.status === 409 && !code)) {
          setDriftConflict(true);
          showToast('正文已改动导致原段落位置变化，请重新审稿后再精修', { type: 'warning' });
        } else if (code === 'FEATURE_DISABLED') {
          setErrorKind('feature_disabled');
          setErrorMessage(readable);
          showToast(readable, {
            type: 'warning',
            duration: 6500,
            action: { label: '去功能开关', onClick: handleGoFeatureFlags }
          });
        } else if (code === 'LLM_NOT_CONFIGURED') {
          showToast(readable, {
            type: 'error',
            duration: 6500,
            action: { label: '去配置 API', onClick: () => requestOpenLlmSettings() }
          });
        } else if (code === 'EDITOR_REVIEW_ANNOTATION_NOT_FOUND') {
          showToast(readable, {
            type: 'warning',
            action: { label: '刷新审稿单', onClick: () => void loadLatestReview() }
          });
        } else {
          showToast(readable, { type: 'error' });
        }
      } finally {
        setPolishingId(null);
      }
    },
    [
      chapterId,
      chapterLocked,
      handleGoFeatureFlags,
      loadLatestReview,
      onClose,
      onOpenDiff,
      polishIntensity,
      polishingId,
      projectId,
      requestOpenLlmSettings,
      review,
      showToast
    ]
  );

  if (!open) return null;

  const effectiveQuick = quickMetrics ?? buildLocalQuickMetrics(chapterContent, targetWordsPerChapter);
  const deltaBadge = review
    ? formatReviewScoreDelta(review.overallScore, previousOverallScore)
    : null;
  const annotations = review?.annotations ?? [];

  return (
    <div
      className="fixed inset-0 z-[200] flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <button
        type="button"
        aria-label="关闭主编级四维审稿单"
        onClick={() => {
          if (!running && !polishingId) onClose();
        }}
        className="absolute inset-0 bg-black/30 backdrop-blur-[2px] dark:bg-black/60"
      />

      <aside className="relative flex h-full w-[min(94vw,520px)] flex-col border-l border-border bg-card shadow-[0_20px_50px_rgba(28,25,23,0.16)] dark:shadow-[0_24px_60px_rgba(0,0,0,0.55)]">
        {/* 抽屉顶栏 */}
        <header className="border-b border-border px-5 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-[10px] font-medium uppercase tracking-[0.2em] text-ink-muted">
                EDITOR REVIEW
              </div>
              <h3 id={titleId} className="mt-0.5 text-[16px] font-semibold text-ink">
                主编级四维审稿单
              </h3>
              <p className="mt-0.5 text-[11.5px] leading-5 text-ink-muted">
                从网文责编视角体检角色 OOC、爽点节奏、注水与末段钩子
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-secondary">
                {chapterTitle && <span className="truncate font-medium text-ink">{chapterTitle}</span>}
                <span className="text-ink-muted">·</span>
                <span className="tabular-nums">{nonWhitespaceChars.toLocaleString()} 字</span>
                {review?.createdAt && (
                  <>
                    <span className="text-ink-muted">·</span>
                    <span className="text-ink-muted">{formatReviewTime(review.createdAt)}</span>
                  </>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={running || loading || wordGate === 'too_short'}
                title={
                  wordGate === 'too_short'
                    ? '当前章节不足 100 字，先多写几段再请主编审稿吧'
                    : running
                      ? '主编正在通读本章并逐段批注…'
                      : review
                        ? '按当前正文与章节定位重新审稿'
                        : '开始主编级四维审稿'
                }
                onClick={() => void handleRunReview()}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-btn-primary px-2.5 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {running ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <RefreshCw size={12} />
                )}
                <span>{review ? '重新审稿' : '开始主编审稿'}</span>
              </button>
              <button
                ref={closeBtnRef}
                type="button"
                disabled={running || Boolean(polishingId)}
                onClick={onClose}
                aria-label="关闭"
                className="rounded-lg p-1.5 text-ink-muted transition hover:bg-parchment hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          {/* B-05：特殊章定位标签（4 档紧凑胶囊，whitespace-nowrap shrink-0） */}
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-ink-secondary">章节定位：</span>
            <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-track p-0.5">
              {CHAPTER_TAG_OPTIONS.map((opt) => {
                const active = chapterTag === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={running}
                    title={opt.hint}
                    onClick={() => setChapterTag(opt.value)}
                    className={[
                      'shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium transition disabled:opacity-50',
                      active
                        ? 'bg-card text-ink shadow-sm'
                        : 'text-ink-secondary hover:text-ink'
                    ].join(' ')}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </header>

        {/* 主内容滚动区 */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* S-03：应用批注精修 Diff 后复审提分引导条 */}
          {needsReReviewAfterApply && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent-border bg-accent-soft px-3.5 py-2.5 text-xs text-accent">
              <div className="flex min-w-0 items-center gap-1.5">
                <Info size={14} className="shrink-0" />
                <span>正文已更新，点击重新审稿查看提分变化</span>
              </div>
              <button
                type="button"
                disabled={running || wordGate === 'too_short'}
                onClick={() => void handleRunReview()}
                className="shrink-0 whitespace-nowrap rounded-lg border border-accent-border bg-card px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-sunken disabled:opacity-45"
              >
                重新审稿
              </button>
            </div>
          )}

          {/* B-05：正文漂移 / 409 REVISION_CONFLICT 警示条 */}
          {(driftConflict || contentDrifted) && review && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn-border bg-warn-soft px-3.5 py-2.5 text-xs text-warn-ink">
              <div className="flex min-w-0 items-center gap-1.5">
                <AlertTriangle size={14} className="shrink-0 text-warn" />
                <span>正文已改动导致原段落位置变化，请重新审稿后再精修</span>
              </div>
              <button
                type="button"
                disabled={running || wordGate === 'too_short'}
                onClick={() => void handleRunReview()}
                className="shrink-0 whitespace-nowrap rounded-lg border border-warn-border bg-card px-2.5 py-1 text-[11px] font-medium text-warn-ink transition hover:bg-sunken disabled:opacity-45"
              >
                重新审稿
              </button>
            </div>
          )}

          {/* OPS C-85：403 FEATURE_DISABLED 提示卡 + 【去功能开关】 */}
          {errorKind === 'feature_disabled' && (
            <div className="rounded-2xl border border-warn-border bg-warn-soft p-5 text-center">
              <SlidersHorizontal size={20} className="mx-auto text-warn" />
              <div className="mt-2 text-[14px] font-semibold text-warn-ink">
                主编级四维审稿单已在设置中被关闭
              </div>
              <p className="mt-1 text-xs leading-5 text-warn-ink">
                {errorMessage || '该功能已在设置中被关闭，如需使用请先前往开启'}
              </p>
              <button
                type="button"
                onClick={handleGoFeatureFlags}
                className="mt-3.5 inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-btn-primary px-4 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
              >
                <SlidersHorizontal size={12} />
                去功能开关
              </button>
            </div>
          )}

          {/* OPS C-73：未配置 API Key 引导卡 */}
          {errorKind === 'unconfigured' && (
            <div className="rounded-2xl border border-accent-border bg-accent-soft/70 p-4">
              <div className="flex items-start gap-3">
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-card text-accent shadow-sm">
                  <KeyRound size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-semibold text-ink">
                    尚未配置模型 API Key，完成配置后即可启用主编四维深度审稿
                  </p>
                  <button
                    type="button"
                    onClick={requestOpenLlmSettings}
                    className="mt-2.5 inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-btn-primary px-3 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
                  >
                    <KeyRound size={12} />
                    去配置 API
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 常规错误卡 */}
          {errorKind === 'error' && errorMessage && (
            <div className="rounded-2xl border border-danger-border bg-danger-soft p-4 text-center">
              <AlertCircle size={18} className="mx-auto text-danger" />
              <p className="mt-2 text-xs leading-5 text-danger-ink">{errorMessage}</p>
              <button
                type="button"
                onClick={() => void handleRunReview()}
                className="mt-3 inline-flex items-center gap-1 rounded-lg border border-danger-border bg-card px-3 py-1 text-xs font-medium text-danger-ink transition hover:bg-sunken"
              >
                <RefreshCw size={12} />
                重试
              </button>
            </div>
          )}

          {/* Loading 态：四维骨架 + 安抚文案（OPS C-70） */}
          {running || loading ? (
            <div className="space-y-3">
              <div className="flex items-center gap-2 rounded-xl border border-accent-border bg-accent-soft/60 px-3.5 py-2.5 text-xs text-accent">
                <Loader2 size={14} className="shrink-0 animate-spin" />
                <span>
                  {running ? '主编正在通读本章并逐段批注…' : '正在加载最近一次审稿单…'}
                </span>
              </div>
              <div className="animate-pulse space-y-3 rounded-2xl border border-border bg-paper p-4">
                <div className="h-5 w-32 rounded bg-track" />
                <div className="h-10 w-full rounded-xl bg-track" />
                <div className="grid grid-cols-2 gap-2.5">
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="h-11 rounded-xl bg-track" />
                  ))}
                </div>
              </div>
            </div>
          ) : wordGate === 'too_short' ? (
            /* < 100 字门槛空态（B-05） */
            <div className="rounded-2xl border border-dashed border-border-strong bg-paper px-6 py-10 text-center">
              <Sparkles size={24} className="mx-auto text-border-strong" />
              <p className="mt-3 text-sm font-medium text-ink-secondary">
                当前章节不足 100 字，先多写几段再请主编审稿吧
              </p>
              <p className="mt-1 text-xs text-ink-muted">
                当前有效字数 {nonWhitespaceChars} 字（满 100 字可看 0-Token 快览，满 300 字开启四维深度审稿）
              </p>
            </div>
          ) : (
            <>
              {/* 100~299 字短章引导条，或无 Key 时展示 0-Token 基础快览（B-05 / OPS C-73） */}
              {(wordGate === 'quick_preview' ||
                errorKind === 'unconfigured' ||
                (!review && errorKind !== 'feature_disabled')) && (
                <section className="space-y-3 rounded-2xl border border-border bg-paper p-4">
                  {wordGate === 'quick_preview' && (
                    <div className="flex items-start gap-2 rounded-xl border border-warn-border bg-warn-soft px-3 py-2 text-xs leading-5 text-warn-ink">
                      <Info size={14} className="mt-0.5 shrink-0 text-warn" />
                      <span>
                        {quickPreviewHint ||
                          '当前正文不足 300 字，已展示 0-Token 基础快览；写满 300 字后可开启主编四维深度审稿'}
                      </span>
                    </div>
                  )}
                  <div className="text-xs font-semibold text-ink">
                    0-Token 基础快览（免 Key 立即查看）
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-xl border border-border bg-card p-2.5 text-center">
                      <div className="text-[11px] text-ink-muted">目标字数达成</div>
                      <div className="mt-0.5 text-base font-semibold tabular-nums text-ink">
                        {effectiveQuick.targetProgressPct}%
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-card p-2.5 text-center">
                      <div className="text-[11px] text-ink-muted">AI 味净度</div>
                      <div className="mt-0.5 text-base font-semibold tabular-nums text-ink">
                        {effectiveQuick.deAiScore}
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-card p-2.5 text-center">
                      <div className="text-[11px] text-ink-muted">末段钩子信号</div>
                      <div
                        className={[
                          'mt-1 text-[11px] font-semibold',
                          effectiveQuick.hasEndingHookSignal ? 'text-success' : 'text-warn-ink'
                        ].join(' ')}
                      >
                        {effectiveQuick.hasEndingHookSignal ? '已检测到钩子' : '末段偏平'}
                      </div>
                    </div>
                  </div>
                  <p className="text-[11.5px] leading-5 text-ink-secondary">
                    {effectiveQuick.hasEndingHookSignal
                      ? '已检测到追读钩子信号，写满 300 字后可调用主编深度核验剧情张力与 OOC。'
                      : '末段偏平，建议补充悬念或反转后再进入下一章。'}
                  </p>
                </section>
              )}

              {/* 完整四维审稿单结果卡 */}
              {review && (
                <>
                  <section className="space-y-3 rounded-2xl border border-border bg-paper p-4">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="flex items-baseline gap-2">
                        <span className="text-xs font-medium text-ink-secondary">综合评分</span>
                        <span
                          className={[
                            'text-2xl font-bold tabular-nums',
                            review.overallScore >= 80
                              ? 'text-success'
                              : review.overallScore >= 65
                                ? 'text-warn'
                                : 'text-danger'
                          ].join(' ')}
                        >
                          {review.overallScore}
                        </span>
                        <span className="text-xs text-ink-muted">/ 100</span>
                      </div>
                      {deltaBadge && (
                        <span className="whitespace-nowrap rounded-full border border-accent-border bg-accent-soft px-2.5 py-0.5 text-[11px] font-medium text-accent">
                          {deltaBadge}
                        </span>
                      )}
                    </div>

                    {review.summary && (
                      <p className="rounded-xl border border-border bg-card px-3.5 py-2.5 text-[12.5px] leading-6 text-ink">
                        <span className="font-semibold text-accent">主编总评：</span>
                        {review.summary}
                      </p>
                    )}

                    <div className="grid grid-cols-2 gap-2.5">
                      {EDITOR_REVIEW_DIMENSIONS.map((dim) => {
                        const score = Math.max(
                          0,
                          Math.min(100, Math.round(resolveDimensionScore(review, dim.key)))
                        );
                        const barCls =
                          score >= 80
                            ? 'bg-success'
                            : score >= 65
                              ? 'bg-warn'
                              : 'bg-danger';
                        return (
                          <div
                            key={dim.key}
                            className="rounded-xl border border-border bg-card p-2.5"
                          >
                            <div className="flex items-center justify-between gap-1 text-[11.5px]">
                              <span className="whitespace-nowrap font-medium text-ink">
                                {dim.label}
                              </span>
                              <span className="font-semibold tabular-nums text-ink">{score}</span>
                            </div>
                            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-track">
                              <div
                                className={`h-full rounded-full transition-all ${barCls}`}
                                style={{ width: `${score}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>

                  {/* 逐段批注清单 */}
                  <section className="space-y-2.5">
                    <div className="flex items-center justify-between text-xs font-semibold text-ink">
                      <span>批注清单（{annotations.length} 条 · 按段落序）</span>
                    </div>

                    {annotations.length === 0 ? (
                      <div className="flex items-center gap-2 rounded-xl border border-success-border bg-success-soft px-3.5 py-3 text-xs text-success">
                        <CheckCircle2 size={15} className="shrink-0" />
                        <span>本章四维整体表现稳健，暂无必改问题！</span>
                      </div>
                    ) : (
                      annotations.map((ann) => {
                        const sevMeta = getSeverityMeta(ann.severity);
                        const isPolishing = polishingId === ann.id;
                        return (
                          <article
                            key={ann.id}
                            className="space-y-2 rounded-2xl border border-border bg-card p-3.5 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${sevMeta.cls}`}
                                >
                                  {sevMeta.label}
                                </span>
                                <span className="whitespace-nowrap rounded-full border border-border bg-paper px-2 py-0.5 text-[10.5px] font-medium text-ink-secondary">
                                  {getDimensionLabel(ann.dimension)}
                                </span>
                              </div>
                              <span className="whitespace-nowrap font-mono text-[11px] font-medium text-ink-muted">
                                第 {ann.paragraphIndex} 段
                              </span>
                            </div>

                            <h4 className="text-[13px] font-semibold leading-5 text-ink">
                              {ann.issueTitle}
                            </h4>
                            <p className="leading-5 text-ink-secondary">
                              <span className="font-medium text-ink">诊断：</span>
                              {ann.diagnosis}
                            </p>
                            <p className="rounded-lg border border-border bg-paper px-2.5 py-2 leading-5 text-ink">
                              <span className="font-medium text-accent">改法：</span>
                              {ann.actionableAdvice}
                            </p>

                            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => handleLocateAnnotation(ann)}
                                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-paper px-2.5 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
                              >
                                <Crosshair size={11} />
                                定位正文
                              </button>
                              <button
                                type="button"
                                disabled={chapterLocked || Boolean(polishingId)}
                                title={
                                  chapterLocked
                                    ? '本章已定稿锁定，请先解锁后再按批注精修'
                                    : isPolishing
                                      ? '正在按批注生成候选修订稿…'
                                      : '携带上下文与批注改法生成候选稿并进入红绿 Diff'
                                }
                                onClick={() => void handlePolishAnnotation(ann)}
                                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-accent-border bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-accent-border/40 disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                {isPolishing ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <WandSparkles size={11} />
                                )}
                                <span>{isPolishing ? '精修中…' : '按批注精修'}</span>
                              </button>
                            </div>
                          </article>
                        );
                      })
                    )}
                  </section>
                </>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
