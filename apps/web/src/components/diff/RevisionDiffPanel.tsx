'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Columns2,
  Copy,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Rows3,
  X
} from 'lucide-react';
import {
  applyRevision,
  emitLocalEvent,
  getReadableErrorMessage,
  getRevisionDiff,
  isApiError,
  rejectRevision,
  rollbackRevision
} from '@/lib/api/writer-agent-api';
import { ESCAPE_PRIORITY, useModalEscape } from '@/lib/modal-escape-stack';
import { useConfirm, useConfirmDanger } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import type {
  ChapterSummary,
  DiffWordToken,
  RevisionDiffHunk,
  RevisionDiffResponse,
  RevisionRecordSummary,
  RevisionStatus
} from '@/types/workspace';

export const SIDE_BY_SIDE_MIN_VIEWPORT = 1280;
export const WORD_DROP_MIN_ORIGINAL_CHARS = 500;
export const WORD_DROP_RATIO_THRESHOLD = 0.4;

/**
 * 三端统一自然段切分契约（PRD B-04 / RFC §3.2）：
 * 统一 `\r\n` / `\r` → `\n`，按换行拆分并过滤空白行，第 k 条非空行即 1-based 第 k 段。
 */
export function splitNonEmptyParagraphs(text: string): string[] {
  const normalized = (text || '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return [];
  return normalized
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
}

/** P1 双栏视图仅在视口宽 >= 1280px 时允许启用（OPS C-55）。 */
export function isSideBySideAllowed(viewportWidth: number): boolean {
  return viewportWidth >= SIDE_BY_SIDE_MIN_VIEWPORT;
}

/** 轻量词/字级差异高亮（支持中文逐字与英文单词），保障性能与零外部依赖。 */
export function computeWordDiffTokens(
  oldStr: string,
  newStr: string
): { oldTokens: DiffWordToken[]; newTokens: DiffWordToken[] } {
  if (oldStr === newStr) {
    const equalToken: DiffWordToken[] = oldStr ? [{ type: 'equal', text: oldStr }] : [];
    return { oldTokens: equalToken, newTokens: equalToken };
  }
  if (!oldStr) {
    return { oldTokens: [], newTokens: [{ type: 'add', text: newStr }] };
  }
  if (!newStr) {
    return { oldTokens: [{ type: 'del', text: oldStr }], newTokens: [] };
  }

  // 拆分为按英文词块或单个中文/标点字符的切片
  const tokenize = (s: string): string[] => s.match(/[A-Za-z0-9_]+|\s+|[\s\S]/g) ?? [];
  const a = tokenize(oldStr);
  const b = tokenize(newStr);

  // 先收拢共同前后缀，降低 DP 尺寸
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) prefix += 1;

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  const prefixText = a.slice(0, prefix).join('');
  const suffixText = suffix > 0 ? a.slice(a.length - suffix).join('') : '';

  const oldTokens: DiffWordToken[] = [];
  const newTokens: DiffWordToken[] = [];
  const pushToken = (list: DiffWordToken[], type: DiffWordToken['type'], text: string) => {
    if (!text) return;
    const prev = list[list.length - 1];
    if (prev && prev.type === type) {
      prev.text += text;
    } else {
      list.push({ type, text });
    }
  };

  if (prefixText) {
    pushToken(oldTokens, 'equal', prefixText);
    pushToken(newTokens, 'equal', prefixText);
  }

  // 超长差异段直接整段标红/标绿，避免 O(N*M) 内存抖动
  if (midA.length * midB.length > 40_000) {
    pushToken(oldTokens, 'del', midA.join(''));
    pushToken(newTokens, 'add', midB.join(''));
  } else {
    const m = midA.length;
    const n = midB.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midA[i] === midB[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        pushToken(oldTokens, 'equal', midA[i]);
        pushToken(newTokens, 'equal', midB[j]);
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        pushToken(oldTokens, 'del', midA[i]);
        i += 1;
      } else {
        pushToken(newTokens, 'add', midB[j]);
        j += 1;
      }
    }
    while (i < m) {
      pushToken(oldTokens, 'del', midA[i]);
      i += 1;
    }
    while (j < n) {
      pushToken(newTokens, 'add', midB[j]);
      j += 1;
    }
  }

  if (suffixText) {
    pushToken(oldTokens, 'equal', suffixText);
    pushToken(newTokens, 'equal', suffixText);
  }

  return { oldTokens, newTokens };
}

/**
 * 基于统一 1-based 段落切分的本地结构化 Diff 计算器（用于后端 diff 接口不可达时的平滑回退与历史卡片折叠摘要）。
 */
export function computeLocalRevisionDiff(
  revision: RevisionRecordSummary,
  currentChapterContent?: string
): RevisionDiffResponse {
  const beforeSource = revision.beforeSnapshot || revision.sourceText || '';
  const afterSource = revision.revisedText || '';
  const parasBefore = splitNonEmptyParagraphs(beforeSource);
  const parasAfter = splitNonEmptyParagraphs(afterSource);

  // LCS 段落级对齐
  const m = parasBefore.length;
  const n = parasAfter.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (parasBefore[i] === parasAfter[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const hunks: RevisionDiffHunk[] = [];
  let i = 0;
  let j = 0;
  let unchangedCount = 0;

  while (i < m || j < n) {
    if (i < m && j < n && parasBefore[i] === parasAfter[j]) {
      unchangedCount += 1;
      i += 1;
      j += 1;
      continue;
    }
    const startI = i;
    const startJ = j;
    while (i < m || j < n) {
      if (i < m && j < n && parasBefore[i] === parasAfter[j]) break;
      if (i < m && (j >= n || dp[i + 1][j] >= dp[i][j + 1])) {
        i += 1;
      } else {
        j += 1;
      }
    }
    const oldParagraphs = parasBefore.slice(startI, i);
    const newParagraphs = parasAfter.slice(startJ, j);
    const kind: RevisionDiffHunk['kind'] =
      oldParagraphs.length === 0
        ? 'insert'
        : newParagraphs.length === 0
          ? 'delete'
          : 'replace';
    const hunkIndex = hunks.length;
    hunks.push({
      id: `hunk-${hunkIndex + 1}`,
      hunkIndex,
      kind,
      startParagraph: startI + 1,
      endParagraph: Math.max(startI + 1, i),
      oldParagraphs,
      newParagraphs,
      oldText: oldParagraphs.join('\n'),
      newText: newParagraphs.join('\n'),
      contextBefore: startI > 0 ? [parasBefore[startI - 1]] : [],
      contextAfter: i < m ? [parasBefore[i]] : []
    });
  }

  const originalChars = beforeSource.length;
  const revisedChars = afterSource.length;
  const deltaChars = revisedChars - originalChars;
  const dropRatioPct =
    originalChars > 0 && revisedChars < originalChars
      ? Math.round(((originalChars - revisedChars) / originalChars) * 100)
      : 0;
  const wordDropTriggered =
    originalChars >= WORD_DROP_MIN_ORIGINAL_CHARS &&
    revisedChars < originalChars * (1 - WORD_DROP_RATIO_THRESHOLD);

  const normalizedCurrent =
    typeof currentChapterContent === 'string'
      ? currentChapterContent.replace(/\r\n?/g, '\n')
      : undefined;
  const normalizedBase = beforeSource.replace(/\r\n?/g, '\n');
  const hasConflict = Boolean(
    revision.status === 'pending' &&
      normalizedCurrent !== undefined &&
      normalizedBase &&
      normalizedCurrent !== normalizedBase &&
      !normalizedCurrent.includes(normalizedBase)
  );

  return {
    revisionId: revision.id,
    chapterId: revision.chapterId,
    status: revision.status ?? 'applied',
    scope: revision.scope ?? 'chapter',
    sourceEngine: revision.sourceEngine ?? 'fusion',
    createdAt: revision.createdAt,
    hasConflict,
    baseContentHash: revision.baseContentHash,
    wordDropTriggered,
    hunks,
    paragraphsBefore: parasBefore,
    paragraphsAfter: parasAfter,
    stats: {
      originalChars,
      revisedChars,
      deltaChars,
      dropRatioPct,
      totalHunks: hunks.length,
      changedParagraphs: m - unchangedCount,
      unchangedParagraphs: unchangedCount
    }
  };
}

export type DiffDisplaySegment =
  | {
      type: 'context';
      key: string;
      paragraphNumber: number;
      text: string;
    }
  | {
      type: 'fold';
      key: string;
      startParagraph: number;
      count: number;
      paragraphs: Array<{ paragraphNumber: number; text: string }>;
      expanded: boolean;
    }
  | {
      type: 'hunk';
      key: string;
      hunk: RevisionDiffHunk;
      hunkOrder: number;
    };

/**
 * B-04 长章默认折叠未改动段落：仅展示每个变更块前后各 1 段只读上下文语境，
 * 其余连续未改动段落收拢为可点击展开/收起的折叠区。
 */
export function buildFoldedDiffSegments(
  paragraphsBefore: ReadonlyArray<string>,
  hunks: ReadonlyArray<RevisionDiffHunk>,
  expandedFoldKeys: ReadonlySet<string>
): DiffDisplaySegment[] {
  if (hunks.length === 0) return [];

  // 若无完整 paragraphsBefore（例如仅返回了 hunks 列表），直接按 hunk 自身 contextBefore/contextAfter 渲染
  if (paragraphsBefore.length === 0) {
    const out: DiffDisplaySegment[] = [];
    hunks.forEach((hunk, idx) => {
      const beforeCtx = hunk.contextBefore?.[hunk.contextBefore.length - 1];
      if (beforeCtx) {
        out.push({
          type: 'context',
          key: `ctx-before-${hunk.id}`,
          paragraphNumber: Math.max(1, hunk.startParagraph - 1),
          text: beforeCtx
        });
      }
      out.push({
        type: 'hunk',
        key: `hunk-${hunk.id}`,
        hunk,
        hunkOrder: idx
      });
      const afterCtx = hunk.contextAfter?.[0];
      if (afterCtx) {
        out.push({
          type: 'context',
          key: `ctx-after-${hunk.id}`,
          paragraphNumber: (hunk.endParagraph ?? hunk.startParagraph) + 1,
          text: afterCtx
        });
      }
    });
    return out;
  }

  const segments: DiffDisplaySegment[] = [];
  let cursor0 = 0; // 0-based index into paragraphsBefore

  const emitUnchangedRange = (
    start0: number,
    end0: number,
    keepLeadingOne: boolean,
    keepTrailingOne: boolean
  ) => {
    if (start0 >= end0) return;
    const total = end0 - start0;
    const leadCount = keepLeadingOne ? 1 : 0;
    const trailCount = keepTrailingOne ? 1 : 0;

    if (total <= leadCount + trailCount) {
      for (let p = start0; p < end0; p += 1) {
        segments.push({
          type: 'context',
          key: `ctx-${p + 1}`,
          paragraphNumber: p + 1,
          text: paragraphsBefore[p]
        });
      }
      return;
    }

    if (leadCount > 0) {
      segments.push({
        type: 'context',
        key: `ctx-${start0 + 1}`,
        paragraphNumber: start0 + 1,
        text: paragraphsBefore[start0]
      });
    }

    const foldStart0 = start0 + leadCount;
    const foldEnd0 = end0 - trailCount;
    const foldKey = `fold-${foldStart0 + 1}-${foldEnd0}`;
    const foldParagraphs: Array<{ paragraphNumber: number; text: string }> = [];
    for (let p = foldStart0; p < foldEnd0; p += 1) {
      foldParagraphs.push({ paragraphNumber: p + 1, text: paragraphsBefore[p] });
    }
    segments.push({
      type: 'fold',
      key: foldKey,
      startParagraph: foldStart0 + 1,
      count: foldParagraphs.length,
      paragraphs: foldParagraphs,
      expanded: expandedFoldKeys.has(foldKey)
    });

    if (trailCount > 0) {
      segments.push({
        type: 'context',
        key: `ctx-${end0}`,
        paragraphNumber: end0,
        text: paragraphsBefore[end0 - 1]
      });
    }
  };

  hunks.forEach((hunk, idx) => {
    const hunkStart0 = Math.max(cursor0, Math.min(paragraphsBefore.length, hunk.startParagraph - 1));
    const oldCount = hunk.oldParagraphs.length;
    const hunkEnd0 = Math.min(paragraphsBefore.length, hunkStart0 + oldCount);

    emitUnchangedRange(cursor0, hunkStart0, idx > 0, true);
    segments.push({
      type: 'hunk',
      key: `hunk-${hunk.id}`,
      hunk,
      hunkOrder: idx
    });
    cursor0 = Math.max(cursor0, hunkEnd0);
  });

  emitUnchangedRange(cursor0, paragraphsBefore.length, true, false);
  return segments;
}

/** 预览按当前勾选 Hunk 集合应用后的文本（用于实时计算字数差与突降预警）。 */
export function buildAppliedPreviewText(
  paragraphsBefore: ReadonlyArray<string>,
  hunks: ReadonlyArray<RevisionDiffHunk>,
  acceptedIds: ReadonlySet<string>
): string {
  if (paragraphsBefore.length === 0) {
    return hunks
      .map((h) => (acceptedIds.has(h.id) ? h.newText : h.oldText))
      .filter(Boolean)
      .join('\n');
  }
  const result: string[] = [];
  let cursor0 = 0;
  for (const hunk of hunks) {
    const start0 = Math.max(cursor0, Math.min(paragraphsBefore.length, hunk.startParagraph - 1));
    for (let i = cursor0; i < start0; i += 1) {
      result.push(paragraphsBefore[i]);
    }
    const oldLen = hunk.oldParagraphs.length;
    if (acceptedIds.has(hunk.id)) {
      result.push(...hunk.newParagraphs);
    } else {
      result.push(...paragraphsBefore.slice(start0, Math.min(paragraphsBefore.length, start0 + oldLen)));
    }
    cursor0 = Math.min(paragraphsBefore.length, start0 + oldLen);
  }
  for (let i = cursor0; i < paragraphsBefore.length; i += 1) {
    result.push(paragraphsBefore[i]);
  }
  return result.join('\n');
}

/**
 * AUD-03：`/apply` 与 `/rollback` 共用 `409 REVISION_CONFLICT` 时，按调用路径严格区分冲突确认分支：
 * - `apply`：展示「正文在生成修订稿后已被修改」冲突横幅与整章替换危险确认（默认聚焦「取消」）；
 * - `rollback`：展示「覆盖人工新改」二次危险确认弹窗（danger: true，默认聚焦「取消」）。
 */
export function resolveRevisionConflictDialog(branch: 'apply' | 'rollback'): {
  title: string;
  body: string;
  cancelLabel: string;
  confirmLabel: string;
  danger: true;
} {
  if (branch === 'rollback') {
    return {
      title: '确认回滚正文？',
      body: '应用该修订后你又手动修改过正文，回滚将覆盖这些新改动，确认回滚？',
      cancelLabel: '取消',
      confirmLabel: '确认回滚',
      danger: true
    };
  }
  return {
    title: '确认用修订稿整章替换当前正文？',
    body: '替换后将覆盖你刚刚手动修改的内容，应用后仍可在提示条点击撤销回滚。',
    cancelLabel: '取消',
    confirmLabel: '确认替换',
    danger: true
  };
}

export function formatSourceEngineLabel(engine?: string): string {
  if (engine === 'dsh') return 'AI 搭档精修';
  if (engine === 'fusion') return '素材融合';
  if (engine === 'manual') return '手动修订';
  return 'AI 修订';
}

export function formatRevisionStatusMeta(status?: RevisionStatus): {
  label: string;
  badgeCls: string;
} {
  switch (status) {
    case 'pending':
      return {
        label: '待确认',
        badgeCls: 'border-accent-border bg-accent-soft text-accent'
      };
    case 'rejected':
      return {
        label: '已拒绝',
        badgeCls: 'border-border bg-parchment text-ink-muted'
      };
    case 'rolled_back':
      return {
        label: '已回滚',
        badgeCls: 'border-warn-border bg-warn-soft text-warn-ink'
      };
    case 'applied':
    default:
      return {
        label: '已应用',
        badgeCls: 'border-success-border bg-success-soft text-success'
      };
  }
}

function formatRelativeTime(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffMs = Date.now() - date.getTime();
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return '刚刚';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day < 30) return `${day} 天前`;
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

export type RevisionDiffPanelProps = {
  open: boolean;
  projectId: string;
  revision: RevisionRecordSummary | null;
  chapterTitle?: string;
  chapterLocked?: boolean;
  currentChapterContent?: string;
  hasUnsavedEditorChanges?: boolean;
  onSyncBeforeApply?: () => Promise<boolean>;
  onApplied?: (result: { revision: RevisionRecordSummary; chapter: ChapterSummary }) => void;
  onRejected?: (revision: RevisionRecordSummary) => void;
  onRolledBack?: (result: { revision: RevisionRecordSummary; chapter: ChapterSummary }) => void;
  onClose: () => void;
};

/**
 * 可视化红绿 Diff 审阅面板（UI-08 §2.2 · AC-11/AC-12/AC-13 · B-04 · OPS C-29~C-33/C-55）。
 * 编辑器抽屉与独立修订记录页共用此组件。
 */
export function RevisionDiffPanel({
  open,
  projectId,
  revision,
  chapterTitle,
  chapterLocked = false,
  currentChapterContent,
  hasUnsavedEditorChanges = false,
  onSyncBeforeApply,
  onApplied,
  onRejected,
  onRolledBack,
  onClose
}: RevisionDiffPanelProps) {
  const titleId = useId();
  const { show: showToast } = useToast();
  const confirm = useConfirm();
  const confirmDanger = useConfirmDanger();

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [diff, setDiff] = useState<RevisionDiffResponse | null>(null);
  const [acceptedIds, setAcceptedIds] = useState<Set<string>>(new Set());
  const [expandedFolds, setExpandedFolds] = useState<Set<string>>(new Set());
  const [activeHunkIndex, setActiveHunkIndex] = useState(0);
  const [viewMode, setViewMode] = useState<'inline' | 'split'>('inline');
  const [viewportWidth, setViewportWidth] = useState<number>(
    typeof window !== 'undefined' ? window.innerWidth : 1440
  );
  const [submitting, setSubmitting] = useState(false);
  const [conflictDetected, setConflictDetected] = useState(false);

  const hunkElementRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  // 接入全局 LIFO Escape 栈（Drawer 优先级 200；提交中禁用关闭但仍拦截防穿透）
  useModalEscape(open, onClose, {
    priority: ESCAPE_PRIORITY.DRAWER,
    canClose: !submitting
  });

  // 视口宽度监听：窄屏自动降级行内对比（OPS C-55）
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setViewportWidth(window.innerWidth);
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const sideBySideAllowed = isSideBySideAllowed(viewportWidth);
  const effectiveViewMode = sideBySideAllowed ? viewMode : 'inline';

  const loadDiffData = useCallback(async () => {
    if (!open || !revision || !projectId) return;
    setLoading(true);
    setLoadError(null);
    setConflictDetected(false);
    setExpandedFolds(new Set());
    setActiveHunkIndex(0);
    try {
      const serverDiff = await getRevisionDiff(projectId, revision.id);
      setDiff(serverDiff);
      setAcceptedIds(new Set(serverDiff.hunks.map((h) => h.id)));
      setConflictDetected(Boolean(serverDiff.hasConflict));
    } catch (error) {
      // 若接口暂不可达或老修订无 diff 接口，自动平滑回退本地结构化 Diff
      const status = isApiError(error) ? error.status : 0;
      if (status === 404 || status === 405 || status === 501) {
        const localDiff = computeLocalRevisionDiff(revision, currentChapterContent);
        setDiff(localDiff);
        setAcceptedIds(new Set(localDiff.hunks.map((h) => h.id)));
        setConflictDetected(Boolean(localDiff.hasConflict));
      } else {
        setLoadError(getReadableErrorMessage(error));
        setDiff(null);
      }
    } finally {
      setLoading(false);
    }
  }, [currentChapterContent, open, projectId, revision]);

  useEffect(() => {
    if (open) {
      void loadDiffData();
      closeButtonRef.current?.focus();
    }
  }, [loadDiffData, open]);

  const hunks = useMemo(() => diff?.hunks ?? [], [diff?.hunks]);
  const paragraphsBefore = useMemo(() => {
    if (diff?.paragraphsBefore && diff.paragraphsBefore.length > 0) return diff.paragraphsBefore;
    if (revision) {
      return splitNonEmptyParagraphs(revision.beforeSnapshot || revision.sourceText || '');
    }
    return [];
  }, [diff?.paragraphsBefore, revision]);

  const segments = useMemo(
    () => buildFoldedDiffSegments(paragraphsBefore, hunks, expandedFolds),
    [paragraphsBefore, hunks, expandedFolds]
  );

  const isPending = (diff?.status ?? revision?.status ?? 'applied') === 'pending';
  const isApplied = (diff?.status ?? revision?.status ?? 'applied') === 'applied';
  const acceptedCount = useMemo(
    () => hunks.filter((h) => acceptedIds.has(h.id)).length,
    [hunks, acceptedIds]
  );

  const previewStats = useMemo(() => {
    const origChars = diff?.stats.originalChars ?? (revision?.sourceText?.length ?? 0);
    const revisedChars = isPending
      ? buildAppliedPreviewText(paragraphsBefore, hunks, acceptedIds).length
      : (diff?.stats.revisedChars ?? (revision?.revisedText?.length ?? 0));
    const delta = revisedChars - origChars;
    const dropPct =
      origChars > 0 && revisedChars < origChars
        ? Math.round(((origChars - revisedChars) / origChars) * 100)
        : 0;
    const dropTriggered =
      Boolean(diff?.wordDropTriggered) ||
      (origChars >= WORD_DROP_MIN_ORIGINAL_CHARS &&
        revisedChars < origChars * (1 - WORD_DROP_RATIO_THRESHOLD));
    return { origChars, revisedChars, delta, dropPct, dropTriggered };
  }, [acceptedIds, diff, hunks, isPending, paragraphsBefore, revision]);

  const scrollToHunk = useCallback(
    (nextIndex: number) => {
      if (hunks.length === 0) return;
      const clamped = Math.max(0, Math.min(hunks.length - 1, nextIndex));
      setActiveHunkIndex(clamped);
      const targetHunk = hunks[clamped];
      const el = targetHunk ? hunkElementRefs.current.get(targetHunk.id) : null;
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
    [hunks]
  );

  const executeRollback = useCallback(
    async (targetRevision: RevisionRecordSummary, totalHunkCount: number) => {
      if (chapterLocked) {
        emitLocalEvent('chapter_lock_blocked', { source: 'editor_ui', action: 'edit' });
        showToast('本章已定稿锁定，请先解锁后再应用修订', { type: 'warning' });
        return;
      }
      try {
        const res = await rollbackRevision(projectId, targetRevision.id, { force: false });
        emitLocalEvent('revision_diff_decided', {
          action: 'rolled_back',
          scope: targetRevision.scope === 'segment' ? 'segment' : 'chapter',
          source_engine: targetRevision.sourceEngine ?? 'fusion',
          total_hunks: totalHunkCount,
          accepted_hunks: 0
        });
        onRolledBack?.(res);
        showToast('已撤销本次修订，正文已恢复至应用前版本', { type: 'success' });
      } catch (error) {
        // AUD-03 & B-04：仅针对 /rollback 返回的 409 REVISION_CONFLICT 弹「覆盖人工新改」二次危险确认（默认聚焦「取消」）
        const isRollbackConflict =
          isApiError(error) &&
          (error.code === 'REVISION_CONFLICT' || (!error.code && error.status === 409));
        if (isRollbackConflict) {
          const dialog = resolveRevisionConflictDialog('rollback');
          const confirmed = await confirm(dialog);
          if (!confirmed) return;
          try {
            const forcedRes = await rollbackRevision(projectId, targetRevision.id, { force: true });
            emitLocalEvent('revision_diff_decided', {
              action: 'rolled_back',
              scope: targetRevision.scope === 'segment' ? 'segment' : 'chapter',
              source_engine: targetRevision.sourceEngine ?? 'fusion',
              total_hunks: totalHunkCount,
              accepted_hunks: 0
            });
            onRolledBack?.(forcedRes);
            showToast('已撤销本次修订，正文已恢复至应用前版本', { type: 'success' });
          } catch (forcedError) {
            showToast(getReadableErrorMessage(forcedError), { type: 'error' });
          }
          return;
        }
        showToast(getReadableErrorMessage(error), { type: 'error' });
      }
    },
    [chapterLocked, confirm, onRolledBack, projectId, showToast]
  );

  const handleApply = async (opts?: { forceFullReplace?: boolean }) => {
    if (!revision || submitting) return;
    if (chapterLocked) {
      emitLocalEvent('chapter_lock_blocked', { source: 'editor_ui', action: 'edit' });
      showToast('本章已定稿锁定，请先解锁后再应用修订', { type: 'warning' });
      return;
    }
    const forceFull = Boolean(opts?.forceFullReplace);
    if (!forceFull && acceptedCount === 0) return;

    if (forceFull) {
      // AUD-03 & OPS C-32：/apply 冲突后的整章替换走默认聚焦「取消」的危险确认
      const dialog = resolveRevisionConflictDialog('apply');
      const ok = await confirmDanger(dialog.title, dialog.body, dialog.confirmLabel);
      if (!ok) return;
    }

    if (hasUnsavedEditorChanges && onSyncBeforeApply) {
      const synced = await onSyncBeforeApply();
      if (!synced) return;
    }

    setSubmitting(true);
    try {
      const acceptedHunkIds = forceFull
        ? null
        : hunks.filter((h) => acceptedIds.has(h.id)).map((h) => h.id);
      // B-04：Diff 面板作者人工点击应用时显式透传 forceOverwrite=true 放行字数突降护栏
      const res = await applyRevision(projectId, revision.id, {
        acceptedHunkIds,
        force: forceFull,
        forceOverwrite: true
      });
      emitLocalEvent('revision_diff_decided', {
        action: 'applied',
        scope: (diff?.scope ?? revision.scope) === 'segment' ? 'segment' : 'chapter',
        source_engine: diff?.sourceEngine ?? revision.sourceEngine ?? 'fusion',
        total_hunks: hunks.length,
        accepted_hunks: forceFull ? hunks.length : acceptedCount
      });
      if (previewStats.dropTriggered) {
        emitLocalEvent('word_count_drop_guarded', {
          source: 'rest_save',
          original_chars: previewStats.origChars,
          new_chars: previewStats.revisedChars,
          drop_ratio_pct: previewStats.dropPct,
          forced: true
        });
      }
      onApplied?.(res);
      onClose();
      // OPS C-33：6500ms 带「撤销回滚」动作按钮的 Success Toast
      showToast('已将所选修订写入正文', {
        type: 'success',
        duration: 6500,
        action: {
          label: '撤销回滚',
          onClick: () => {
            void executeRollback(res.revision, hunks.length);
          }
        }
      });
    } catch (error) {
      if (isApiError(error) && error.code === 'REVISION_CONFLICT') {
        setConflictDetected(true);
        emitLocalEvent('revision_diff_decided', {
          action: 'conflict',
          scope: (diff?.scope ?? revision.scope) === 'segment' ? 'segment' : 'chapter',
          source_engine: diff?.sourceEngine ?? revision.sourceEngine ?? 'fusion',
          total_hunks: hunks.length,
          accepted_hunks: acceptedCount
        });
        showToast(getReadableErrorMessage(error), { type: 'warning' });
      } else {
        showToast(getReadableErrorMessage(error), { type: 'error' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async () => {
    if (!revision || submitting) return;
    setSubmitting(true);
    try {
      const res = await rejectRevision(projectId, revision.id);
      emitLocalEvent('revision_diff_decided', {
        action: 'rejected',
        scope: (diff?.scope ?? revision.scope) === 'segment' ? 'segment' : 'chapter',
        source_engine: diff?.sourceEngine ?? revision.sourceEngine ?? 'fusion',
        total_hunks: hunks.length,
        accepted_hunks: 0
      });
      onRejected?.(res.revision);
      onClose();
      showToast('已拒绝本次修订建议，原文保持不变', { type: 'info' });
    } catch (error) {
      showToast(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyRevised = async () => {
    if (!revision?.revisedText) return;
    try {
      await navigator.clipboard.writeText(revision.revisedText);
      showToast('已复制修订稿内容，可手动粘贴到正文', { type: 'info' });
    } catch {
      showToast('复制失败，请手动选中复制', { type: 'warning' });
    }
  };

  if (!open || !revision) return null;

  const statusMeta = formatRevisionStatusMeta(diff?.status ?? revision.status);
  const deltaSign = previewStats.delta > 0 ? `+${previewStats.delta}` : `${previewStats.delta}`;
  const drawerWidthClass =
    effectiveViewMode === 'split' ? 'w-[min(94vw,860px)]' : 'w-[min(94vw,640px)]';

  return (
    <div
      className="fixed inset-0 z-[200] flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <button
        type="button"
        aria-label="关闭候选修订审阅"
        onClick={() => {
          if (!submitting) onClose();
        }}
        className="absolute inset-0 bg-ink/25 backdrop-blur-[2px]"
      />

      <aside
        className={`relative flex h-full ${drawerWidthClass} flex-col border-l border-border bg-card shadow-[0_20px_50px_rgba(28,25,23,0.16)] transition-[width] duration-150 ease-out`}
      >
        {/* 顶栏标题与模式切换 */}
        <header className="border-b border-border px-5 py-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-medium uppercase tracking-[0.2em] text-ink-muted">
                  REVISION DIFF
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusMeta.badgeCls}`}
                >
                  {statusMeta.label}
                </span>
                {chapterTitle && (
                  <span className="truncate text-[11px] text-ink-muted">· {chapterTitle}</span>
                )}
              </div>
              <h3 id={titleId} className="mt-0.5 text-[16px] font-semibold text-ink">
                {isPending ? '候选修订审阅' : '修订对比详情'}
              </h3>
              {/* S-04：字数变化徽标与来源 */}
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-ink-secondary">
                <span>来源：{formatSourceEngineLabel(diff?.sourceEngine ?? revision.sourceEngine)}</span>
                <span className="text-ink-muted">·</span>
                <span className="font-medium text-ink">
                  原 {previewStats.origChars.toLocaleString()} 字 → 新{' '}
                  {previewStats.revisedChars.toLocaleString()} 字（{deltaSign}）
                </span>
                {revision.createdAt && (
                  <>
                    <span className="text-ink-muted">·</span>
                    <span className="text-ink-muted">{formatRelativeTime(revision.createdAt)}</span>
                  </>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {/* P1 行内 / 双栏切换器（窄屏禁用并展示 OPS C-55 提示） */}
              <div className="inline-flex items-center rounded-lg border border-border bg-track p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setViewMode('inline')}
                  className={[
                    'inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 font-medium transition',
                    effectiveViewMode === 'inline'
                      ? 'bg-card text-ink shadow-sm'
                      : 'text-ink-secondary hover:text-ink'
                  ].join(' ')}
                >
                  <Rows3 size={11} />
                  行内
                </button>
                <button
                  type="button"
                  disabled={!sideBySideAllowed}
                  title={
                    sideBySideAllowed
                      ? '切换为左右双栏对比'
                      : '当前窗口较窄，已自动使用行内对比'
                  }
                  onClick={() => setViewMode('split')}
                  className={[
                    'inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 font-medium transition disabled:cursor-not-allowed disabled:opacity-45',
                    effectiveViewMode === 'split'
                      ? 'bg-card text-ink shadow-sm'
                      : 'text-ink-secondary hover:text-ink'
                  ].join(' ')}
                >
                  <Columns2 size={11} />
                  双栏
                </button>
              </div>

              <button
                ref={closeButtonRef}
                type="button"
                disabled={submitting}
                title={submitting ? '正在处理修订，请稍候' : '关闭审阅面板（Esc）'}
                onClick={onClose}
                aria-label="关闭"
                className="rounded-lg p-1.5 text-ink-muted transition hover:bg-parchment hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          {/* B-04 顶栏快捷操作条：上一处/下一处跳转 + 全部采纳/全部保留 */}
          {!loading && !loadError && hunks.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-paper px-3 py-2 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="whitespace-nowrap font-medium text-ink">
                  第 {Math.min(activeHunkIndex + 1, hunks.length)} / {hunks.length} 处改动
                </span>
                <button
                  type="button"
                  disabled={activeHunkIndex <= 0}
                  title={activeHunkIndex <= 0 ? '已经是第一处改动' : '跳至上一处改动'}
                  onClick={() => scrollToHunk(activeHunkIndex - 1)}
                  className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border border-border bg-card px-2 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <ArrowUp size={11} />
                  上一处
                </button>
                <button
                  type="button"
                  disabled={activeHunkIndex >= hunks.length - 1}
                  title={activeHunkIndex >= hunks.length - 1 ? '已经是最后一处改动' : '跳至下一处改动'}
                  onClick={() => scrollToHunk(activeHunkIndex + 1)}
                  className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-lg border border-border bg-card px-2 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <ArrowDown size={11} />
                  下一处
                </button>
              </div>

              {isPending && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setAcceptedIds(new Set(hunks.map((h) => h.id)))}
                    className="shrink-0 whitespace-nowrap rounded-lg border border-success-border bg-success-soft px-2.5 py-1 text-[11px] font-medium text-success transition hover:bg-success-soft/80 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    全部采纳
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setAcceptedIds(new Set())}
                    className="shrink-0 whitespace-nowrap rounded-lg border border-border bg-card px-2.5 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    全部保留
                  </button>
                </div>
              )}
            </div>
          )}
        </header>

        {/* 条件横幅区：A 字数骤降 / B 锁章保护 / C 并发冲突 */}
        <div className="space-y-2 px-5 pt-3">
          {previewStats.dropTriggered && (
            <div className="flex items-start gap-2 rounded-xl border border-warn-border bg-warn-soft px-3.5 py-2.5 text-xs leading-5 text-warn-ink">
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" />
              <span>
                新稿字数比原文少了 {previewStats.dropPct}%（
                {previewStats.origChars.toLocaleString()} → {previewStats.revisedChars.toLocaleString()}{' '}
                字），已转待审，请逐段核对后应用
              </span>
            </div>
          )}

          {chapterLocked && (
            <div className="flex items-center gap-2 rounded-xl border border-locked-border bg-locked-soft px-3.5 py-2.5 text-xs text-locked">
              <Lock size={14} className="shrink-0" />
              <span>本章已定稿锁定，请先解锁后再应用修订（仅支持只读对比）</span>
            </div>
          )}

          {conflictDetected && isPending && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn-border bg-warn-soft px-3.5 py-2.5 text-xs text-warn-ink">
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle size={14} className="shrink-0 text-warn" />
                <span>正文在生成修订稿后已被修改，无法自动精准替换</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleCopyRevised()}
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-warn-border bg-card px-2.5 py-1 text-[11px] font-medium text-warn-ink transition hover:bg-white"
                >
                  <Copy size={11} />
                  查看对比复制
                </button>
                <button
                  type="button"
                  disabled={chapterLocked || submitting}
                  title={
                    chapterLocked
                      ? '本章已定稿锁定，请先解锁后再应用修订'
                      : '忽略冲突并用修订稿整章替换当前正文'
                  }
                  onClick={() => void handleApply({ forceFullReplace: true })}
                  className="whitespace-nowrap rounded-lg bg-danger px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-danger-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  整章替换
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Diff 主滚动体（四态：Loading / Error / Empty / Diff 列表） */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="space-y-3">
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="animate-pulse space-y-2.5 rounded-2xl border border-border bg-paper p-4"
                >
                  <div className="h-3.5 w-32 rounded bg-track" />
                  <div className="h-12 w-full rounded-lg bg-diff-del-bg/60" />
                  <div className="h-12 w-full rounded-lg bg-diff-add-bg/60" />
                </div>
              ))}
            </div>
          ) : loadError ? (
            <div className="rounded-2xl border border-danger-border bg-danger-soft p-5 text-center">
              <AlertCircle size={20} className="mx-auto text-danger" />
              <p className="mt-2 text-xs leading-5 text-danger-ink">{loadError}</p>
              <button
                type="button"
                onClick={() => void loadDiffData()}
                className="mt-3 inline-flex items-center gap-1 rounded-lg border border-danger-border bg-card px-3 py-1.5 text-xs font-medium text-danger-ink transition hover:bg-white"
              >
                <RefreshCw size={12} />
                重试加载
              </button>
            </div>
          ) : hunks.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border-strong bg-paper px-6 py-12 text-center">
              <p className="text-sm font-medium text-ink-secondary">本次修订与原文内容完全一致</p>
              <p className="mt-1 text-xs text-ink-muted">未检测到段落级文字差异。</p>
            </div>
          ) : (
            <div className="space-y-3">
              {revision.changeSummary && revision.changeSummary.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {revision.changeSummary.slice(0, 6).map((summary, i) => (
                    <span
                      key={`${summary}-${i}`}
                      className="rounded-full border border-border bg-paper px-2.5 py-0.5 text-[11px] text-ink-secondary"
                    >
                      {summary}
                    </span>
                  ))}
                </div>
              )}

              {segments.map((seg) => {
                if (seg.type === 'context') {
                  return (
                    <div
                      key={seg.key}
                      className="rounded-xl border border-transparent bg-paper/70 px-3.5 py-2 text-[13px] leading-6 text-ink-muted"
                    >
                      <span className="mr-2 select-none font-mono text-[11px] text-ink-placeholder">
                        P{seg.paragraphNumber}
                      </span>
                      <span>{seg.text}</span>
                    </div>
                  );
                }

                if (seg.type === 'fold') {
                  return (
                    <div key={seg.key} className="space-y-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedFolds((prev) => {
                            const next = new Set(prev);
                            if (next.has(seg.key)) next.delete(seg.key);
                            else next.add(seg.key);
                            return next;
                          })
                        }
                        className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-border-strong bg-parchment/60 px-3 py-1.5 text-[11.5px] font-medium text-ink-secondary transition hover:bg-parchment hover:text-ink"
                      >
                        {seg.expanded ? (
                          <>
                            <ChevronUp size={13} />
                            <span>收起 {seg.count} 段未改正文</span>
                          </>
                        ) : (
                          <>
                            <ChevronDown size={13} />
                            <span>展开 {seg.count} 段未改正文</span>
                          </>
                        )}
                      </button>
                      {seg.expanded && (
                        <div className="space-y-1 rounded-xl border border-border bg-paper/60 p-2.5">
                          {seg.paragraphs.map((p) => (
                            <p
                              key={p.paragraphNumber}
                              className="text-[13px] leading-6 text-ink-muted"
                            >
                              <span className="mr-2 select-none font-mono text-[11px] text-ink-placeholder">
                                P{p.paragraphNumber}
                              </span>
                              {p.text}
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                }

                const { hunk, hunkOrder } = seg;
                const accepted = acceptedIds.has(hunk.id);
                const isFocused = activeHunkIndex === hunkOrder;
                const { oldTokens, newTokens } = computeWordDiffTokens(hunk.oldText, hunk.newText);

                return (
                  <div
                    key={seg.key}
                    ref={(el) => {
                      if (el) hunkElementRefs.current.set(hunk.id, el);
                      else hunkElementRefs.current.delete(hunk.id);
                    }}
                    onClick={() => setActiveHunkIndex(hunkOrder)}
                    className={[
                      'overflow-hidden rounded-2xl border transition',
                      accepted ? 'border-success-border bg-card' : 'border-border bg-card opacity-70',
                      isFocused ? 'ring-2 ring-accent/30' : ''
                    ].join(' ')}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-paper px-3.5 py-2">
                      <span className="text-[12px] font-semibold text-ink">
                        变更块 #{hunkOrder + 1} · 第 {hunk.startParagraph} 段
                      </span>
                      {isPending && (
                        <div className="inline-flex items-center rounded-lg border border-border bg-track p-0.5 text-[11px]">
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={(e) => {
                              e.stopPropagation();
                              setAcceptedIds((prev) => new Set(prev).add(hunk.id));
                            }}
                            className={[
                              'inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-0.5 font-medium transition',
                              accepted
                                ? 'bg-success text-white shadow-sm'
                                : 'text-ink-secondary hover:text-ink'
                            ].join(' ')}
                          >
                            {accepted && <Check size={10} />}
                            采纳此段
                          </button>
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={(e) => {
                              e.stopPropagation();
                              setAcceptedIds((prev) => {
                                const next = new Set(prev);
                                next.delete(hunk.id);
                                return next;
                              });
                            }}
                            className={[
                              'whitespace-nowrap rounded-md px-2.5 py-0.5 font-medium transition',
                              !accepted
                                ? 'bg-card text-ink shadow-sm'
                                : 'text-ink-secondary hover:text-ink'
                            ].join(' ')}
                          >
                            保留原文
                          </button>
                        </div>
                      )}
                    </div>

                    {effectiveViewMode === 'split' ? (
                      <div className="grid grid-cols-2 divide-x divide-border text-[13.5px] leading-7">
                        <div className="bg-diff-del-bg px-3.5 py-2.5 text-diff-del-ink">
                          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider opacity-75">
                            原文（-）
                          </div>
                          {hunk.oldText ? (
                            <p className="whitespace-pre-wrap break-words">
                              {oldTokens.map((tok, i) => (
                                <span
                                  key={i}
                                  className={
                                    tok.type === 'del'
                                      ? 'rounded bg-diff-del-strong px-0.5 line-through decoration-diff-del-ink/60'
                                      : ''
                                  }
                                >
                                  {tok.text}
                                </span>
                              ))}
                            </p>
                          ) : (
                            <span className="text-xs italic opacity-60">（新增段落）</span>
                          )}
                        </div>
                        <div className="bg-diff-add-bg px-3.5 py-2.5 text-diff-add-ink">
                          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider opacity-75">
                            修订稿（+）
                          </div>
                          {hunk.newText ? (
                            <p className="whitespace-pre-wrap break-words">
                              {newTokens.map((tok, i) => (
                                <span
                                  key={i}
                                  className={
                                    tok.type === 'add'
                                      ? 'rounded bg-diff-add-strong px-0.5 font-medium'
                                      : ''
                                  }
                                >
                                  {tok.text}
                                </span>
                              ))}
                            </p>
                          ) : (
                            <span className="text-xs italic opacity-60">（删除该段）</span>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="divide-y divide-border/60 text-[13.5px] leading-7">
                        {hunk.oldText && (
                          <div className="flex gap-2 bg-diff-del-bg px-3.5 py-2.5 text-diff-del-ink">
                            <span className="select-none font-mono font-semibold">−</span>
                            <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                              {oldTokens.map((tok, i) => (
                                <span
                                  key={i}
                                  className={
                                    tok.type === 'del'
                                      ? 'rounded bg-diff-del-strong px-0.5 line-through decoration-diff-del-ink/60'
                                      : ''
                                  }
                                >
                                  {tok.text}
                                </span>
                              ))}
                            </p>
                          </div>
                        )}
                        {hunk.newText && (
                          <div className="flex gap-2 bg-diff-add-bg px-3.5 py-2.5 text-diff-add-ink">
                            <span className="select-none font-mono font-semibold">+</span>
                            <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                              {newTokens.map((tok, i) => (
                                <span
                                  key={i}
                                  className={
                                    tok.type === 'add'
                                      ? 'rounded bg-diff-add-strong px-0.5 font-medium'
                                      : ''
                                  }
                                >
                                  {tok.text}
                                </span>
                              ))}
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 底部动作条（OPS C-29 / C-31 / C-33） */}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-paper px-5 py-3.5">
          {isPending ? (
            <>
              <span className="text-xs font-medium text-ink-secondary">
                已选采纳 {acceptedCount} / {hunks.length} 处改动
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleReject()}
                  className="whitespace-nowrap rounded-xl border border-border-strong bg-card px-3.5 py-2 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
                >
                  全部拒绝
                </button>
                <button
                  type="button"
                  disabled={submitting || chapterLocked || acceptedCount === 0}
                  title={
                    chapterLocked
                      ? '本章已定稿锁定，请先解锁后再应用修订'
                      : acceptedCount === 0
                        ? '请至少选择 1 处要采纳的改动'
                        : '将所选改动写入当前章节正文'
                  }
                  onClick={() => void handleApply()}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-ink px-4 py-2 text-xs font-medium text-white transition hover:bg-[#292524] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {submitting && <Loader2 size={13} className="animate-spin" />}
                  应用所选改动到正文 ({acceptedCount})
                </button>
              </div>
            </>
          ) : (
            <>
              <span className="text-xs text-ink-muted">
                {isApplied ? '该修订已应用至正文' : '当前为只读历史对比视图'}
              </span>
              <div className="flex items-center gap-2">
                {isApplied && (
                  <button
                    type="button"
                    disabled={submitting || chapterLocked || !revision.beforeSnapshot}
                    title={
                      chapterLocked
                        ? '本章已定稿锁定，请先解锁后再应用修订'
                        : !revision.beforeSnapshot
                          ? '这条早期修订缺少应用前原文快照，暂不支持一键回滚'
                          : '撤销本次修订并还原应用前原文'
                    }
                    onClick={() => void executeRollback(revision, hunks.length)}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-border-strong bg-card px-3.5 py-2 text-xs font-medium text-ink transition hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <RotateCcw size={12} />
                    撤销回滚
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  className="whitespace-nowrap rounded-xl bg-ink px-4 py-2 text-xs font-medium text-white transition hover:bg-[#292524]"
                >
                  关闭
                </button>
              </div>
            </>
          )}
        </footer>
      </aside>
    </div>
  );
}
