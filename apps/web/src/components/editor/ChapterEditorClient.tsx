'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import {
  AlertCircle,
  AlertTriangle,
  Bookmark,
  ChevronDown,
  ClipboardCheck,
  Crosshair,
  Download,
  FileCheck2,
  FileDiff,
  FileText,
  History,
  KeyRound,
  Lightbulb,
  Loader2,
  Lock,
  LockOpen,
  Plus,
  RefreshCw,
  Save,
  ScanSearch,
  Send,
  SlidersHorizontal,
  Sparkles,
  WandSparkles,
  X
} from 'lucide-react';
import {
  createChapter,
  downloadChapterExport,
  downloadLocalTextExport,
  emitLocalEvent,
  getChapterMemorySyncStatus,
  getChapterSummary,
  getProjectStyleBinding,
  getReadableErrorMessage,
  getWritingParams,
  isApiError,
  knowledgeQuery,
  listForeshadowing,
  listRevisionsPage,
  runFusionRevision,
  saveChapterContent,
  scanChapterDeAi,
  summarizeChapter,
  updateChapterStatus,
  verifyChapter,
  type ChapterSummary as ChapterSummaryDTO,
  type ConsistencyIssue,
  type DeAiScanResult,
  type ForeshadowingTracking
} from '@/lib/api/writer-agent-api';
import { ESCAPE_PRIORITY, useModalEscape } from '@/lib/modal-escape-stack';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import { useConfirm } from '@/components/ui/confirm-dialog';
import {
  RevisionDiffPanel,
  formatRevisionStatusMeta,
  splitNonEmptyParagraphs
} from '@/components/diff/RevisionDiffPanel';
import { EditorReviewDrawer } from '@/components/editor/EditorReviewDrawer';
import type {
  ChapterSummary,
  MemorySyncStatus,
  PolishIntensity,
  RevisionRecordSummary,
  WritingParams
} from '@/types/workspace';

type ChapterStatus = ChapterSummary['status'];
type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error' | 'locked';
type AiFeature = 'summary' | 'consistency' | 'qa' | 'diagnose' | 'fusion';
type DrawerErrorState = {
  kind: 'unconfigured' | 'unsupported' | 'feature_disabled' | 'error';
  message: string;
};

export const POLISH_INTENSITY_OPTIONS: ReadonlyArray<{
  value: PolishIntensity;
  label: string;
  fullLabel: string;
  hint: string;
}> = [
  {
    value: 'light',
    label: '轻度',
    fullLabel: '轻度去 AI 味',
    hint: '仅去 AI 味套话，尽量保留原句'
  },
  {
    value: 'medium',
    label: '中度',
    fullLabel: '中度增文笔',
    hint: '融入素材描写技法，提升画面感'
  },
  {
    value: 'deep',
    label: '深度',
    fullLabel: '深度贴风格',
    hint: '强对齐风格包节奏与文风（严守五条剧情事实红线）'
  }
];

/** PMO QA 审计 G-02 锁定：编辑器目标字数进度条超长警示阈值为 > 130%（保留 30% 爆更弹性空间）。 */
export const WORD_PROGRESS_OVER_THRESHOLD_PCT = 130;

const POV_LABELS: Record<string, string> = {
  first_person: '第一人称',
  third_limited: '有限第三人称',
  multi_pov: '多视角'
};

const PACING_LABELS: Record<string, string> = {
  qidian_deep: '起点深沉铺垫',
  fanqie_fast: '番茄快节奏',
  jjwxc_emotion: '晋江情感流',
  custom: '自定义节奏'
};

/** 计算编辑器顶栏目标字数进度微条语义色与悬停提示（UI-17 §4.2 · OPS C-68 · G-02）。 */
export function computeWordProgressMeta(
  wordCount: number,
  params?: Partial<WritingParams> | null
): {
  current: number;
  target: number;
  pct: number;
  clampedPct: number;
  barColorClass: string;
  tooltipText: string;
} {
  const target = Math.max(500, Number(params?.targetWordsPerChapter ?? 3000) || 3000);
  const current = Math.max(0, wordCount);
  const pct = Math.round((current / target) * 100);
  const clampedPct = Math.min(100, Math.max(0, pct));
  const barColorClass =
    pct > WORD_PROGRESS_OVER_THRESHOLD_PCT
      ? 'bg-warn'
      : pct >= 90
        ? 'bg-success'
        : 'bg-accent/70';
  const povLabel = POV_LABELS[params?.povMode ?? 'third_limited'] ?? '有限第三人称';
  const pacingLabel = PACING_LABELS[params?.platformPacing ?? 'custom'] ?? '自定义节奏';
  const overSuffix =
    pct > WORD_PROGRESS_OVER_THRESHOLD_PCT ? ' · 已超出目标字数，注意节奏紧凑' : '';
  const tooltipText = `目标 ${target.toLocaleString()} 字（已达 ${pct}%）· ${povLabel} · ${pacingLabel}${overSuffix}`;
  return { current, target, pct, clampedPct, barColorClass, tooltipText };
}

export type LocalChapterDraft = {
  content: string;
  updatedAt: string;
  baseChapterUpdatedAt?: string;
  savedFailed?: boolean;
};

const LOCAL_DRAFT_DEBOUNCE_MS = 500;
const AUTOSAVE_DEBOUNCE_MS = 2000;
const SELECTION_DEBOUNCE_MS = 300;
const MAX_TITLE_LENGTH = 120;
export const PARAGRAPH_HIGHLIGHT_DURATION_MS = 2500;

export type ParagraphHighlightPluginState = {
  paragraphIndex: number | null;
  nonce: number;
};

export const HIGHLIGHT_PLUGIN_KEY = new PluginKey<ParagraphHighlightPluginState>(
  'waParagraphHighlight'
);

/**
 * 按与 `splitNonEmptyParagraphs` 同源的 1-based 非空自然段序号，
 * 在 ProseMirror 文档中查找目标块级节点的 `(from, to)` 区间。
 */
export function findNonEmptyParagraphRange(
  doc: {
    forEach: (
      cb: (node: { textContent?: string; nodeSize: number }, offset: number) => void
    ) => void;
  },
  paragraphIndex: number
): { from: number; to: number } | null {
  if (!Number.isInteger(paragraphIndex) || paragraphIndex < 1) return null;
  let nonEmptyCount = 0;
  let matched: { from: number; to: number } | null = null;
  doc.forEach((node, offset) => {
    if (matched) return;
    if ((node.textContent ?? '').trim().length > 0) {
      nonEmptyCount += 1;
      if (nonEmptyCount === paragraphIndex) {
        matched = { from: offset, to: offset + node.nodeSize };
      }
    }
  });
  return matched;
}

/**
 * P1-01：托管于 ProseMirror `Decoration.node` 的段落脉冲高亮扩展。
 * 由事务 `tr.setMeta(HIGHLIGHT_PLUGIN_KEY, { paragraphIndex })` 驱动，
 * 避免直接操作受管 `<p>` DOM 被 ProseMirror `DOMObserver` 立即抹除，且不影响文档脏态与撤销栈。
 */
export const ParagraphHighlightExtension = Extension.create({
  name: 'waParagraphHighlight',
  addProseMirrorPlugins() {
    return [
      new Plugin<ParagraphHighlightPluginState>({
        key: HIGHLIGHT_PLUGIN_KEY,
        state: {
          init: () => ({ paragraphIndex: null, nonce: 0 }),
          apply(tr, value) {
            const meta = tr.getMeta(HIGHLIGHT_PLUGIN_KEY) as
              | { paragraphIndex: number | null; nonce?: number }
              | undefined;
            if (meta !== undefined) {
              return {
                paragraphIndex: meta.paragraphIndex,
                nonce: meta.nonce ?? value.nonce + 1
              };
            }
            return value;
          }
        },
        props: {
          decorations(state) {
            const pluginState = HIGHLIGHT_PLUGIN_KEY.getState(state);
            if (!pluginState || pluginState.paragraphIndex === null) {
              return DecorationSet.empty;
            }
            const range = findNonEmptyParagraphRange(state.doc, pluginState.paragraphIndex);
            if (!range) return DecorationSet.empty;
            return DecorationSet.create(state.doc, [
              Decoration.node(range.from, range.to, {
                class: 'wa-para-highlight',
                'data-highlight-nonce': String(pluginState.nonce)
              })
            ]);
          }
        }
      })
    ];
  }
});

const chapterStatusOptions: Array<{ value: ChapterStatus; label: string }> = [
  { value: 'draft', label: '草稿' },
  { value: 'reviewing', label: '审阅中' },
  { value: 'revised', label: '已修订' },
  { value: 'locked', label: '已锁定' }
];

/** 严格转义 HTML 特殊字符，彻底杜绝 DOM XSS 与网文尖括号（如 <系统提示>）被吞。 */
export function escapeHtml(raw: string): string {
  return (raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function unescapeHtml(raw: string): string {
  return (raw || '')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

/**
 * 纯文本转安全编辑器 HTML：
 * - 先归一化换行符为 \n
 * - 空文本返回空串（确保空章清空编辑器并显示占位文案）
 * - 按单换行拆分为独立 <p> 段落，保留空行结构，所有字符经严格 HTML 实体转义
 */
export function textToHtml(text: string): string {
  const normalized = (text || '').replace(/\r\n?/g, '\n');
  if (normalized.length === 0) return '';
  return normalized
    .split('\n')
    .map((line) => (line.length === 0 ? '<p></p>' : '<p>' + escapeHtml(line) + '</p>'))
    .join('');
}

/**
 * 安全 HTML 转纯文本（绝不触发 innerHTML 脚本执行），
 * 与 textToHtml 严格对称往返，完整保留单换行与尖括号文本。
 */
export function htmlToText(html: string): string {
  if (!html) return '';
  const paragraphs: string[] = [];
  const pRegex = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let match: RegExpExecArray | null;
  let foundParagraph = false;
  while ((match = pRegex.exec(html)) !== null) {
    foundParagraph = true;
    const inner = match[1]
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    paragraphs.push(unescapeHtml(inner));
  }
  if (foundParagraph) {
    return paragraphs.join('\n');
  }
  const stripped = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(div|h[1-6]|li|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return unescapeHtml(stripped).replace(/\r\n?/g, '\n');
}

function getEditorPlainText(editor: Editor | null): string {
  if (!editor) return '';
  return editor.getText({ blockSeparator: '\n' }).replace(/\r\n?/g, '\n');
}

export function buildLocalDraftKey(projectId: string, chapterId: string): string {
  return `writeragent:draft:${projectId}:${chapterId}`;
}

export function readLocalDraft(projectId: string, chapterId: string): LocalChapterDraft | null {
  if (typeof window === 'undefined' || !projectId || !chapterId) return null;
  try {
    const raw = window.localStorage.getItem(buildLocalDraftKey(projectId, chapterId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalChapterDraft>;
    if (typeof parsed.content !== 'string' || typeof parsed.updatedAt !== 'string') return null;
    return {
      content: parsed.content,
      updatedAt: parsed.updatedAt,
      baseChapterUpdatedAt: parsed.baseChapterUpdatedAt,
      savedFailed: Boolean(parsed.savedFailed)
    };
  } catch {
    return null;
  }
}

export function writeLocalDraft(projectId: string, chapterId: string, draft: LocalChapterDraft): void {
  if (typeof window === 'undefined' || !projectId || !chapterId) return;
  try {
    window.localStorage.setItem(buildLocalDraftKey(projectId, chapterId), JSON.stringify(draft));
  } catch {
    // 忽略浏览器存储配额异常
  }
}

export function removeLocalDraft(projectId: string, chapterId: string): void {
  if (typeof window === 'undefined' || !projectId || !chapterId) return;
  try {
    window.localStorage.removeItem(buildLocalDraftKey(projectId, chapterId));
  } catch {
    // noop
  }
}

/** Q-06：章节状态成功切换为 locked 时立即清除本地草稿缓存，防止解锁后弹出过期草稿覆写定稿。 */
export function clearLocalDraftOnLock(
  projectId: string,
  chapterId: string,
  nextStatus: ChapterStatus
): boolean {
  if (nextStatus !== 'locked' || !projectId || !chapterId) return false;
  removeLocalDraft(projectId, chapterId);
  return true;
}

/**
 * 判断打开章节时是否应弹出本地草稿恢复横幅（locked 章节不弹出）。
 * T-06：若传入 cleanupCtx，当草稿与服务端一致或早于/等于服务端 updatedAt 且非保存失败态时，
 * 自动调用 removeLocalDraft 静默清理 localStorage，杜绝陈旧脏键累积。
 */
export function shouldOfferDraftRecovery(
  draft: LocalChapterDraft | null,
  serverContent: string,
  serverUpdatedAt?: string,
  isLocked?: boolean,
  cleanupCtx?: { projectId: string; chapterId: string }
): boolean {
  if (!draft || isLocked) return false;
  const normalizedServer = (serverContent || '').replace(/\r\n?/g, '\n');
  const normalizedDraft = draft.content.replace(/\r\n?/g, '\n');
  if (normalizedDraft === normalizedServer) {
    if (cleanupCtx) removeLocalDraft(cleanupCtx.projectId, cleanupCtx.chapterId);
    return false;
  }
  if (draft.savedFailed) return true;
  if (!serverUpdatedAt) return true;
  const draftMs = Date.parse(draft.updatedAt);
  const serverMs = Date.parse(serverUpdatedAt);
  if (Number.isNaN(draftMs) || Number.isNaN(serverMs)) return true;
  if (draftMs <= serverMs) {
    if (cleanupCtx) removeLocalDraft(cleanupCtx.projectId, cleanupCtx.chapterId);
    return false;
  }
  return true;
}

/**
 * B-04：基于统一 1-based 非空自然段规则，提取目标段落前后各 1~2 段作为只读衔接语境，
 * 供「AI 搭档精修」「素材融合去 AI 味」与 0-Token 热点「精修此段」透传，防止改完上下脱节。
 */
export function extractSurroundingParagraphContext(
  fullText: string,
  target: { paragraphIndex?: number; selectedText?: string },
  windowSize = 2
): { paragraphIndex: number | null; contextBefore: string; contextAfter: string } {
  const paragraphs = splitNonEmptyParagraphs(fullText);
  if (paragraphs.length === 0) {
    return { paragraphIndex: null, contextBefore: '', contextAfter: '' };
  }

  let idx0 = -1;
  if (
    typeof target.paragraphIndex === 'number' &&
    target.paragraphIndex >= 1 &&
    target.paragraphIndex <= paragraphs.length
  ) {
    idx0 = target.paragraphIndex - 1;
  } else if (target.selectedText?.trim()) {
    const selParas = splitNonEmptyParagraphs(target.selectedText);
    const firstNeedle = selParas[0] ?? target.selectedText.trim();
    const lastNeedle = selParas[selParas.length - 1] ?? firstNeedle;
    const startIdx = paragraphs.findIndex((p) => p.includes(firstNeedle) || firstNeedle.includes(p));
    if (startIdx !== -1) {
      let endIdx = startIdx;
      if (selParas.length > 1) {
        const foundEnd = paragraphs.findIndex(
          (p, i) => i >= startIdx && (p.includes(lastNeedle) || lastNeedle.includes(p))
        );
        if (foundEnd !== -1) endIdx = foundEnd;
      }
      const beforeStart = Math.max(0, startIdx - windowSize);
      const afterEnd = Math.min(paragraphs.length, endIdx + 1 + windowSize);
      return {
        paragraphIndex: startIdx + 1,
        contextBefore: paragraphs.slice(beforeStart, startIdx).join('\n'),
        contextAfter: paragraphs.slice(endIdx + 1, afterEnd).join('\n')
      };
    }
  }

  if (idx0 === -1) {
    return { paragraphIndex: null, contextBefore: '', contextAfter: '' };
  }
  const beforeStart = Math.max(0, idx0 - windowSize);
  const afterEnd = Math.min(paragraphs.length, idx0 + 1 + windowSize);
  return {
    paragraphIndex: idx0 + 1,
    contextBefore: paragraphs.slice(beforeStart, idx0).join('\n'),
    contextAfter: paragraphs.slice(idx0 + 1, afterEnd).join('\n')
  };
}

function getSelectionText(): string {
  if (typeof window === 'undefined') return '';
  return window.getSelection()?.toString().trim() ?? '';
}

function formatClockTime(isoOrDate: string | Date, includeSeconds = false): string {
  const date = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(date.getTime())) return typeof isoOrDate === 'string' ? isoOrDate : '';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  if (!includeSeconds) return `${hh}:${mm}`;
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffMs = Date.now() - date.getTime();
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return '刚刚';
  const min = Math.floor(sec / 60);
  if (min < 60) return min + ' 分钟前';
  const hour = Math.floor(min / 60);
  if (hour < 24) return hour + ' 小时前';
  const day = Math.floor(hour / 24);
  if (day < 30) return day + ' 天前';
  return date.toISOString().slice(0, 16).replace('T', ' ');
}

/** 暖白居中纸面安全编辑器：尖括号/单换行保真、五态自动保存、本地草稿恢复、真锁定只读与单章导出。 */
export function ChapterEditorClient() {
  const {
    context,
    workspace,
    applyWorkspace,
    updateChapterInWorkspace,
    chapterContentCache,
    chapterLoadingId,
    chapterLoadError,
    loadChapterContent,
    patchLocalChapterContent,
    revisionVersion,
    bumpRevisionVersion,
    assetVersion,
    polishIntensity,
    setPolishIntensity,
    featureFlags,
    loadFeatureFlags,
    navigateToSettingsSection,
    setChapter,
    setSelection,
    clearSelection,
    hydrateWorkspace,
    sendPromptToAgent,
    setEditorDirty,
    registerLeaveGuard,
    requestOpenLlmSettings
  } = useWorkspaceStore();
  const { show: showToast } = useToast();
  const confirm = useConfirm();

  const activeChapter = useMemo(() => {
    if (!workspace) return null;
    if (context.chapterId) {
      return (
        workspace.chapters.find((chapter) => chapter.id === context.chapterId) ??
        (workspace.activeChapter?.id === context.chapterId ? workspace.activeChapter : null)
      );
    }
    return workspace.activeChapter ?? workspace.chapters[0] ?? null;
  }, [workspace, context.chapterId]);

  const activeChapterId = activeChapter?.id ?? null;
  const cachedEntry = activeChapterId ? chapterContentCache[activeChapterId] : undefined;
  const needsLazyLoad = Boolean(
    activeChapter &&
      activeChapter.contentLoaded === false &&
      cachedEntry === undefined
  );
  const isChapterBodyLoading = Boolean(
    activeChapterId && (chapterLoadingId === activeChapterId || needsLazyLoad) && !chapterLoadError
  );
  const chapterContent = (
    cachedEntry?.content ??
    activeChapter?.content ??
    ''
  ).replace(/\r\n?/g, '\n');

  const [deAiScan, setDeAiScan] = useState<DeAiScanResult | null>(null);
  const [scanningDeAi, setScanningDeAi] = useState(false);

  // v1.2 红绿 Diff 审阅抽屉与按章待审修订列表
  const [chapterRevisionItems, setChapterRevisionItems] = useState<RevisionRecordSummary[] | null>(null);
  const [diffRevision, setDiffRevision] = useState<RevisionRecordSummary | null>(null);
  const editorContainerRef = useRef<HTMLDivElement | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeHighlightParaRef = useRef<number | null>(null);

  const [isBusy, setIsBusy] = useState(false);
  const [statusUpdating, setStatusUpdating] = useState(false);
  const [exportingChapter, setExportingChapter] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  const [chapterStatus, setChapterStatus] = useState<ChapterStatus>(activeChapter?.status ?? 'draft');
  const isLocked = chapterStatus === 'locked';

  const [saveStatus, setSaveStatus] = useState<SaveStatus>(
    activeChapter?.status === 'locked' ? 'locked' : 'saved'
  );
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [wordCount, setWordCount] = useState(chapterContent.length);
  const [pendingLocalDraft, setPendingLocalDraft] = useState<LocalChapterDraft | null>(null);

  // 标题内联编辑
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(activeChapter?.title ?? '');
  const titleInputRef = useRef<HTMLInputElement>(null);

  // 右侧滑出抽屉与错误恢复卡片状态
  const [isToolsDrawerOpen, setIsToolsDrawerOpen] = useState(false);
  const [toolsError, setToolsError] = useState<DrawerErrorState | null>(null);

  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [expandedRevisionId, setExpandedRevisionId] = useState<string | null>(null);

  const [isSummaryOpen, setIsSummaryOpen] = useState(false);
  const [summaryData, setSummaryData] = useState<ChapterSummaryDTO | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryGenerating, setSummaryGenerating] = useState(false);
  const [summaryError, setSummaryError] = useState<DrawerErrorState | null>(null);
  const [memorySyncStatus, setMemorySyncStatus] = useState<MemorySyncStatus>('idle');

  const [isConsistencyOpen, setIsConsistencyOpen] = useState(false);
  const [consistencyTab, setConsistencyTab] = useState<'issues' | 'qa'>('issues');
  const [consistencyIssues, setConsistencyIssues] = useState<ConsistencyIssue[] | null>(null);
  const [consistencyLoading, setConsistencyLoading] = useState(false);
  const [consistencyError, setConsistencyError] = useState<DrawerErrorState | null>(null);
  const [qaQuestion, setQaQuestion] = useState('');
  const [qaAnswer, setQaAnswer] = useState('');
  const [qaLoading, setQaLoading] = useState(false);
  const [qaError, setQaError] = useState<DrawerErrorState | null>(null);

  const [isForeshadowingOpen, setIsForeshadowingOpen] = useState(false);
  const [foreshadowingData, setForeshadowingData] = useState<ForeshadowingTracking | null>(null);
  const [foreshadowingLoading, setForeshadowingLoading] = useState(false);

  // v1.3：网文创作参数（目标字数进度条）、绑定风格包摘要、主编审稿抽屉与复审引导
  const [effectiveWritingParams, setEffectiveWritingParams] = useState<WritingParams | null>(null);
  const [boundStyleName, setBoundStyleName] = useState<string | null>(null);
  const [isReviewDrawerOpen, setIsReviewDrawerOpen] = useState(false);
  const [reviewNeedsReCheck, setReviewNeedsReCheck] = useState(false);
  const diffFromReviewRef = useRef(false);

  // Refs 用于防竞态、防抖与稳定回调
  const loadedChapterIdRef = useRef<string | null>(null);
  const isHydratingEditorRef = useRef(false);
  const isDirtyRef = useRef(false);
  const isLockedRef = useRef(isLocked);
  const lastSyncedContentRef = useRef(chapterContent);
  const activeChapterRef = useRef<ChapterSummary | null>(activeChapter);
  const projectIdRef = useRef(context.projectId);
  const localDraftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDispatchedSelectionRef = useRef('');
  const savingPromiseRef = useRef<Promise<boolean> | null>(null);
  const persistChapterRef = useRef<
    (trigger?: 'manual' | 'autosave' | 'shortcut' | 'flush') => Promise<boolean>
  >(async () => true);

  activeChapterRef.current = activeChapter;
  projectIdRef.current = context.projectId;
  isLockedRef.current = isLocked;
  isDirtyRef.current = isDirty;

  const clearPendingTimers = useCallback(() => {
    if (localDraftTimerRef.current) {
      clearTimeout(localDraftTimerRef.current);
      localDraftTimerRef.current = null;
    }
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
  }, []);

  const markDirtyState = useCallback(
    (dirty: boolean) => {
      isDirtyRef.current = dirty;
      setIsDirty(dirty);
      setEditorDirty(dirty);
    },
    [setEditorDirty]
  );

  const scheduleDraftAndAutosave = useCallback(
    (projectId: string, chapterId: string, content: string, baseUpdatedAt?: string) => {
      if (localDraftTimerRef.current) clearTimeout(localDraftTimerRef.current);
      localDraftTimerRef.current = setTimeout(() => {
        localDraftTimerRef.current = null;
        writeLocalDraft(projectId, chapterId, {
          content,
          updatedAt: new Date().toISOString(),
          baseChapterUpdatedAt: baseUpdatedAt,
          savedFailed: false
        });
      }, LOCAL_DRAFT_DEBOUNCE_MS);

      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = setTimeout(() => {
        autosaveTimerRef.current = null;
        if (!isLockedRef.current && isDirtyRef.current) {
          void persistChapterRef.current('autosave');
        }
      }, AUTOSAVE_DEBOUNCE_MS);
    },
    []
  );

  const editor = useEditor({
    extensions: [
      StarterKit,
      Placeholder.configure({
        placeholder: '在这里落笔写正文。选中任意段落，会自动浮现精修、诊断与去 AI 味操作条…'
      }),
      ParagraphHighlightExtension
    ],
    content: textToHtml(chapterContent),
    editable: !isLocked,
    editorProps: {
      attributes: {
        class: 'min-h-[calc(100vh-240px)] outline-none'
      }
    },
    immediatelyRender: false,
    onUpdate: ({ editor: instance }) => {
      const plain = getEditorPlainText(instance);
      setWordCount(plain.length);
      if (isHydratingEditorRef.current) return;
      const ch = activeChapterRef.current;
      const pid = projectIdRef.current;
      if (!ch || !pid) return;
      if (isLockedRef.current) {
        emitLocalEvent('chapter_lock_blocked', { source: 'editor_ui', action: 'edit' });
        return;
      }
      if (plain === lastSyncedContentRef.current) {
        clearPendingTimers();
        markDirtyState(false);
        setSaveStatus('saved');
        return;
      }
      markDirtyState(true);
      setSaveStatus('dirty');
      scheduleDraftAndAutosave(pid, ch.id, plain, ch.updatedAt);
    },
    onSelectionUpdate: () => {
      if (selectionTimerRef.current) clearTimeout(selectionTimerRef.current);
      selectionTimerRef.current = setTimeout(() => {
        selectionTimerRef.current = null;
        const selected = getSelectionText();
        if (selected === lastDispatchedSelectionRef.current) return;
        lastDispatchedSelectionRef.current = selected;
        if (selected) {
          setSelection(selected, ['selection-current']);
        } else {
          clearSelection();
        }
      }, SELECTION_DEBOUNCE_MS);
    }
  });

  // 同步 TipTap 可编辑状态（locked 态严格只读）
  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!isLocked);
  }, [editor, isLocked]);

  // BUG-P0-01: Keep-Alive 保活状态下严禁随 workspace 变化抢占 activePanel，
  // 仅当工作区尚未水合且已知 projectId 时按需触发 hydrateWorkspace。
  useEffect(() => {
    if (!workspace && context.projectId) {
      void hydrateWorkspace(context.projectId);
    }
  }, [context.projectId, hydrateWorkspace, workspace]);

  // v1.2 百章正文懒加载：若当前章节未携带正文且不在缓存，按需拉取单章正文（AC-25）
  useEffect(() => {
    if (!context.projectId || !activeChapterId) return;
    if (!needsLazyLoad) return;
    void loadChapterContent(context.projectId, activeChapterId).catch(() => {
      // 错误状态已由 store 写入 chapterLoadError 并由纸面错误卡展示重试
    });
  }, [activeChapterId, context.projectId, loadChapterContent, needsLazyLoad]);

  // 刷新当前章节修订记录（供顶栏「待审修订」胶囊与历史抽屉使用）
  const refreshChapterRevisions = useCallback(async () => {
    if (!context.projectId || !activeChapterId) {
      setChapterRevisionItems(null);
      return;
    }
    try {
      const page = await listRevisionsPage(context.projectId, {
        chapterId: activeChapterId,
        limit: 30
      });
      setChapterRevisionItems(page.items);
    } catch {
      // 后端尚未升级 v1.2 分页接口时回退 workspace.revisions
      setChapterRevisionItems(null);
    }
  }, [activeChapterId, context.projectId]);

  useEffect(() => {
    void refreshChapterRevisions();
  }, [refreshChapterRevisions, revisionVersion, workspace?.revisions]);

  // v1.3：懒加载 Feature Flags、当前章节生效网文创作参数与项目绑定风格包名
  useEffect(() => {
    void loadFeatureFlags();
  }, [loadFeatureFlags]);

  useEffect(() => {
    let cancelled = false;
    if (!context.projectId) {
      setEffectiveWritingParams(null);
      setBoundStyleName(null);
      return;
    }
    void getWritingParams(context.projectId, activeChapterId ?? undefined)
      .then((res) => {
        if (!cancelled) setEffectiveWritingParams(res.effectiveParams);
      })
      .catch(() => {
        // 后端尚未启动或旧版本时静默回退默认 3000 字
      });
    void getProjectStyleBinding(context.projectId)
      .then((binding) => {
        if (!cancelled) {
          setBoundStyleName(binding?.enabled ? (binding.profile?.name ?? null) : null);
        }
      })
      .catch(() => {
        if (!cancelled) setBoundStyleName(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeChapterId, assetVersion, context.projectId]);

  // 切章 / 空章强制同步内容，彻底消灭“有字章切空章残留上章正文”
  useEffect(() => {
    if (!editor) return;
    const nextChapterId = activeChapter?.id ?? null;
    const chapterChanged = nextChapterId !== loadedChapterIdRef.current;

    if (!activeChapter) {
      clearPendingTimers();
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
      if (activeHighlightParaRef.current !== null && !editor.isDestroyed) {
        activeHighlightParaRef.current = null;
        editor.view.dispatch(
          editor.state.tr.setMeta(HIGHLIGHT_PLUGIN_KEY, { paragraphIndex: null })
        );
      }
      loadedChapterIdRef.current = null;
      lastSyncedContentRef.current = '';
      isHydratingEditorRef.current = true;
      editor.commands.setContent('', false);
      isHydratingEditorRef.current = false;
      setWordCount(0);
      markDirtyState(false);
      setSaveStatus('saved');
      setPendingLocalDraft(null);
      return;
    }

    if (chapterChanged) {
      clearPendingTimers();
      if (selectionTimerRef.current) {
        clearTimeout(selectionTimerRef.current);
        selectionTimerRef.current = null;
      }
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
      if (activeHighlightParaRef.current !== null && !editor.isDestroyed) {
        activeHighlightParaRef.current = null;
        editor.view.dispatch(
          editor.state.tr.setMeta(HIGHLIGHT_PLUGIN_KEY, { paragraphIndex: null })
        );
      }
      lastDispatchedSelectionRef.current = '';

      isHydratingEditorRef.current = true;
      editor.commands.setContent(needsLazyLoad ? '' : textToHtml(chapterContent), false);
      isHydratingEditorRef.current = false;

      loadedChapterIdRef.current = activeChapter.id;
      lastSyncedContentRef.current = needsLazyLoad ? '' : chapterContent;
      setWordCount(needsLazyLoad ? (activeChapter.wordCount ?? 0) : chapterContent.length);
      setChapterStatus(activeChapter.status);
      setTitleDraft(activeChapter.title ?? '');
      setIsEditingTitle(false);
      markDirtyState(false);
      setSaveStatus(activeChapter.status === 'locked' ? 'locked' : 'saved');
      setLastSavedAt(activeChapter.updatedAt ? new Date(activeChapter.updatedAt) : null);

      // 重置各抽屉章节相关状态
      setConsistencyIssues(null);
      setConsistencyError(null);
      setQaQuestion('');
      setQaAnswer('');
      setQaError(null);
      setForeshadowingData(null);
      setSummaryData(null);
      setSummaryError(null);
      setMemorySyncStatus('idle');
      setToolsError(null);
      setDeAiScan(null);
      setDiffRevision(null);
      setIsReviewDrawerOpen(false);
      setReviewNeedsReCheck(false);
      diffFromReviewRef.current = false;
      setConsistencyLoading(false);
      setQaLoading(false);
      setForeshadowingLoading(false);

      if (!needsLazyLoad) {
        // 检测是否存在未同步本地草稿（T-06 自动清理过期非失败草稿；locked 章节不弹出恢复条）
        const draft = readLocalDraft(context.projectId, activeChapter.id);
        if (
          shouldOfferDraftRecovery(
            draft,
            chapterContent,
            activeChapter.updatedAt,
            activeChapter.status === 'locked',
            { projectId: context.projectId, chapterId: activeChapter.id }
          )
        ) {
          setPendingLocalDraft(draft);
        } else {
          setPendingLocalDraft(null);
        }
      } else {
        setPendingLocalDraft(null);
      }
      return;
    }

    // 同一章节：若服务端内容在非脏态下发生变化（例如懒加载完成或 AI 搭档写回），同步到编辑器
    if (activeChapter.status !== chapterStatus && !statusUpdating) {
      setChapterStatus(activeChapter.status);
      if (activeChapter.status === 'locked') {
        clearPendingTimers();
        clearLocalDraftOnLock(context.projectId, activeChapter.id, activeChapter.status);
        setPendingLocalDraft(null);
        setSaveStatus('locked');
      } else if (!isDirtyRef.current) {
        setSaveStatus('saved');
      }
    }
    if (!needsLazyLoad && !isDirtyRef.current && chapterContent !== lastSyncedContentRef.current) {
      isHydratingEditorRef.current = true;
      editor.commands.setContent(textToHtml(chapterContent), false);
      isHydratingEditorRef.current = false;
      lastSyncedContentRef.current = chapterContent;
      setWordCount(chapterContent.length);

      const draft = readLocalDraft(context.projectId, activeChapter.id);
      if (
        shouldOfferDraftRecovery(
          draft,
          chapterContent,
          activeChapter.updatedAt,
          activeChapter.status === 'locked',
          { projectId: context.projectId, chapterId: activeChapter.id }
        )
      ) {
        setPendingLocalDraft(draft);
      }
    }
  }, [
    activeChapter,
    chapterContent,
    chapterStatus,
    clearPendingTimers,
    context.projectId,
    editor,
    markDirtyState,
    needsLazyLoad,
    statusUpdating
  ]);

  useEffect(() => {
    if (!isEditingTitle && activeChapter?.title !== undefined) {
      setTitleDraft(activeChapter.title);
    }
  }, [activeChapter?.title, isEditingTitle]);

  useEffect(() => {
    if (isEditingTitle) titleInputRef.current?.focus();
  }, [isEditingTitle]);

  // 组件卸载清理所有防抖计时器、脉冲高亮与离开守卫
  useEffect(() => {
    return () => {
      clearPendingTimers();
      if (selectionTimerRef.current) clearTimeout(selectionTimerRef.current);
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
      activeHighlightParaRef.current = null;
      registerLeaveGuard(null);
      setEditorDirty(false);
    };
  }, [clearPendingTimers, registerLeaveGuard, setEditorDirty]);

  const handleAiError = useCallback(
    (error: unknown, feature: AiFeature): DrawerErrorState => {
      const code = isApiError(error) ? error.code : undefined;
      const readable = getReadableErrorMessage(error);
      if (code === 'LLM_NOT_CONFIGURED') {
        emitLocalEvent('llm_unconfigured_blocked', { feature });
        showToast(readable, {
          type: 'error',
          duration: 6500,
          action: {
            label: '去配置 API',
            onClick: () => {
              emitLocalEvent('llm_unconfigured_blocked', {
                feature,
                entry_action_clicked: true
              });
              requestOpenLlmSettings();
            }
          }
        });
        return { kind: 'unconfigured', message: readable };
      }
      if (code === 'LLM_PROTOCOL_UNSUPPORTED') {
        emitLocalEvent('llm_protocol_unsupported', { protocol: 'unsupported', feature });
        showToast(readable, {
          type: 'error',
          duration: 6500,
          action: {
            label: '去切换协议',
            onClick: () => requestOpenLlmSettings()
          }
        });
        return { kind: 'unsupported', message: readable };
      }
      if (code === 'FEATURE_DISABLED') {
        showToast(readable, {
          type: 'warning',
          duration: 6500,
          action: {
            label: '去功能开关',
            onClick: () => navigateToSettingsSection('feature-flags')
          }
        });
        return { kind: 'feature_disabled', message: readable };
      }
      showToast(readable, { type: 'error' });
      return { kind: 'error', message: readable };
    },
    [navigateToSettingsSection, requestOpenLlmSettings, showToast]
  );

  const persistChapter = useCallback(
    async (trigger: 'manual' | 'autosave' | 'shortcut' | 'flush' = 'manual'): Promise<boolean> => {
      const ch = activeChapterRef.current;
      const pid = projectIdRef.current;
      if (!editor || !ch || !pid) return false;
      if (isLockedRef.current) {
        emitLocalEvent('chapter_lock_blocked', { source: 'editor_ui', action: 'edit' });
        if (trigger === 'manual' || trigger === 'shortcut') {
          showToast('本章已定稿锁定，为保护定稿已阻止修改', { type: 'warning' });
        }
        return false;
      }
      if (savingPromiseRef.current) {
        if (trigger === 'flush') return savingPromiseRef.current;
        return false;
      }

      clearPendingTimers();
      const targetProjectId = pid;
      const targetChapterId = ch.id;
      const contentToSave = getEditorPlainText(editor);
      const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

      const task = (async () => {
        setIsBusy(true);
        setSaveStatus('saving');
        try {
          const saved = await saveChapterContent(targetProjectId, targetChapterId, {
            content: contentToSave
          });
          const latencyMs = Math.round(
            (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
          );
          emitLocalEvent('chapter_autosave_result', {
            trigger,
            ok: true,
            http_status: 200,
            latency_ms: latencyMs
          });
          removeLocalDraft(targetProjectId, targetChapterId);
          updateChapterInWorkspace(saved);

          // 确认当前编辑器仍停留在该章节，避免切章后的回包污染新章状态
          if (
            activeChapterRef.current?.id === targetChapterId &&
            projectIdRef.current === targetProjectId
          ) {
            lastSyncedContentRef.current = contentToSave;
            setLastSavedAt(new Date());
            setPendingLocalDraft(null);
            const latestPlain = getEditorPlainText(editor);
            if (latestPlain !== contentToSave) {
              markDirtyState(true);
              setSaveStatus('dirty');
              scheduleDraftAndAutosave(
                targetProjectId,
                targetChapterId,
                latestPlain,
                saved.updatedAt
              );
            } else {
              markDirtyState(false);
              setSaveStatus(saved.status === 'locked' ? 'locked' : 'saved');
            }
          }
          if (trigger === 'manual' || trigger === 'shortcut') {
            showToast('正文已保存', { type: 'success' });
          }
          return true;
        } catch (error) {
          const latencyMs = Math.round(
            (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
          );
          const status = isApiError(error) ? error.status : 0;
          const code = isApiError(error) ? error.code : 'NETWORK_ERROR';
          emitLocalEvent('chapter_autosave_result', {
            trigger,
            ok: false,
            http_status: status,
            latency_ms: latencyMs,
            error_code: code
          });

          // 失败时立即落盘本地草稿，保障断网不丢稿（409 CHAPTER_LOCKED 定稿拦截则清除本地草稿防止误覆写定稿）
          if (status === 409 || code === 'CHAPTER_LOCKED') {
            clearLocalDraftOnLock(targetProjectId, targetChapterId, 'locked');
            if (
              activeChapterRef.current?.id === targetChapterId &&
              projectIdRef.current === targetProjectId
            ) {
              emitLocalEvent('chapter_lock_blocked', { source: 'rest_patch', action: 'edit' });
              setChapterStatus('locked');
              setSaveStatus('locked');
              setPendingLocalDraft(null);
              showToast('本章已定稿锁定，为保护定稿已阻止修改', { type: 'warning' });
            }
          } else {
            writeLocalDraft(targetProjectId, targetChapterId, {
              content: contentToSave,
              updatedAt: new Date().toISOString(),
              baseChapterUpdatedAt: ch.updatedAt,
              savedFailed: true
            });

            if (
              activeChapterRef.current?.id === targetChapterId &&
              projectIdRef.current === targetProjectId
            ) {
              setSaveStatus('error');
              showToast(getReadableErrorMessage(error, { context: 'editor' }), { type: 'error' });
            }
          }
          return false;
        } finally {
          setIsBusy(false);
          savingPromiseRef.current = null;
        }
      })();

      savingPromiseRef.current = task;
      return task;
    },
    [
      clearPendingTimers,
      editor,
      markDirtyState,
      scheduleDraftAndAutosave,
      showToast,
      updateChapterInWorkspace
    ]
  );

  persistChapterRef.current = persistChapter;

  // 注册未保存离开守卫（供切章 / 切写作子 Tab / 切顶栏 Tab / 切项目共用）
  useEffect(() => {
    registerLeaveGuard(async () => {
      if (!isDirtyRef.current || isLockedRef.current) return true;
      const savedOk = await persistChapterRef.current('flush');
      if (savedOk) return true;
      const leaveAnyway = await confirm({
        title: '当前章节有未保存修改',
        body: '现在离开可能会丢失刚刚修改的内容，建议先返回保存。',
        cancelLabel: '继续编辑',
        confirmLabel: '放弃并离开',
        danger: true
      });
      if (leaveAnyway) {
        clearPendingTimers();
        markDirtyState(false);
      }
      return leaveAnyway;
    });
    return () => registerLeaveGuard(null);
  }, [clearPendingTimers, confirm, markDirtyState, registerLeaveGuard]);

  // 快捷键 Ctrl/Cmd + S 立即保存
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        if (!activeChapterRef.current) return;
        event.preventDefault();
        void persistChapterRef.current('shortcut');
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // 关闭/刷新浏览器标签页防丢拦截
  useEffect(() => {
    if (!isDirty) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  // 导出下拉菜单点击外部关闭，Esc 接入全局栈
  useModalEscape(exportMenuOpen, () => setExportMenuOpen(false), {
    priority: ESCAPE_PRIORITY.MODAL
  });

  useEffect(() => {
    if (!exportMenuOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as Node)) {
        setExportMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [exportMenuOpen]);

  const chapterRevisions = useMemo<RevisionRecordSummary[]>(() => {
    if (!activeChapter?.id) return [];
    const sourceList =
      chapterRevisionItems !== null
        ? chapterRevisionItems
        : (workspace?.revisions ?? []).filter((revision) => revision.chapterId === activeChapter.id);
    return sourceList
      .slice()
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  }, [chapterRevisionItems, workspace?.revisions, activeChapter?.id]);

  const pendingRevisions = useMemo(
    () => chapterRevisions.filter((revision) => revision.status === 'pending'),
    [chapterRevisions]
  );

  async function handleStatusChange(nextStatus: ChapterStatus) {
    if (!activeChapter || !context.projectId || statusUpdating) return;
    const prevStatus = chapterStatus;
    if (nextStatus === prevStatus) return;

    // 设为锁定前若有未保存内容，先落库保存防止丢稿
    if (nextStatus === 'locked' && isDirtyRef.current) {
      const saved = await persistChapter('flush');
      if (!saved) return;
    }

    setStatusUpdating(true);
    setChapterStatus(nextStatus);
    try {
      const updated = await updateChapterStatus(context.projectId, activeChapter.id, nextStatus);
      updateChapterInWorkspace(updated);
      if (nextStatus === 'locked') {
        clearPendingTimers();
        clearLocalDraftOnLock(context.projectId, activeChapter.id, nextStatus);
        setSaveStatus('locked');
        setPendingLocalDraft(null);
      } else {
        setSaveStatus(isDirtyRef.current ? 'dirty' : 'saved');
        if (prevStatus === 'locked') {
          showToast('已解锁本章，现在可以继续编辑', { type: 'success' });
        }
      }
    } catch (error) {
      setChapterStatus(prevStatus);
      setSaveStatus(prevStatus === 'locked' ? 'locked' : isDirtyRef.current ? 'dirty' : 'saved');
      showToast(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setStatusUpdating(false);
    }
  }

  async function commitTitleEdit() {
    if (!activeChapter) return;
    if (isLocked) {
      emitLocalEvent('chapter_lock_blocked', { source: 'editor_ui', action: 'edit' });
      setTitleDraft(activeChapter.title ?? '');
      setIsEditingTitle(false);
      return;
    }
    const trimmed = titleDraft.trim();
    if (!trimmed) {
      setTitleDraft(activeChapter.title ?? '');
      setIsEditingTitle(false);
      showToast('章节标题不能为空，已恢复原标题', { type: 'warning' });
      return;
    }
    if (trimmed.length > MAX_TITLE_LENGTH) {
      showToast('章节标题需在 1～120 字之间', { type: 'warning' });
      return;
    }
    if (trimmed === activeChapter.title) {
      setTitleDraft(activeChapter.title ?? '');
      setIsEditingTitle(false);
      return;
    }
    setIsBusy(true);
    try {
      const updated = await saveChapterContent(context.projectId, activeChapter.id, {
        title: trimmed
      });
      updateChapterInWorkspace(updated);
      showToast('章节标题已更新', { type: 'success' });
    } catch (error) {
      setTitleDraft(activeChapter.title ?? '');
      if (isApiError(error) && (error.status === 409 || error.code === 'CHAPTER_LOCKED')) {
        emitLocalEvent('chapter_lock_blocked', { source: 'rest_patch', action: 'edit' });
        setChapterStatus('locked');
        setSaveStatus('locked');
      }
      showToast(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setIsEditingTitle(false);
      setIsBusy(false);
    }
  }

  function handleRestoreLocalDraft() {
    if (!editor || !activeChapter || !pendingLocalDraft || isLocked) return;
    const ageSec = Math.max(
      0,
      Math.round((Date.now() - Date.parse(pendingLocalDraft.updatedAt)) / 1000) || 0
    );
    isHydratingEditorRef.current = true;
    editor.commands.setContent(textToHtml(pendingLocalDraft.content), false);
    isHydratingEditorRef.current = false;
    setWordCount(pendingLocalDraft.content.length);
    markDirtyState(true);
    setSaveStatus('dirty');
    setPendingLocalDraft(null);
    scheduleDraftAndAutosave(
      context.projectId,
      activeChapter.id,
      pendingLocalDraft.content,
      activeChapter.updatedAt
    );
    emitLocalEvent('chapter_draft_recovered', { action: 'restore', age_sec: ageSec });
    showToast('已恢复本地草稿，确认无误后将自动保存', { type: 'info' });
  }

  function handleDiscardLocalDraft() {
    if (!activeChapter || !pendingLocalDraft) return;
    const ageSec = Math.max(
      0,
      Math.round((Date.now() - Date.parse(pendingLocalDraft.updatedAt)) / 1000) || 0
    );
    removeLocalDraft(context.projectId, activeChapter.id);
    setPendingLocalDraft(null);
    emitLocalEvent('chapter_draft_recovered', { action: 'discard', age_sec: ageSec });
    showToast('已丢弃本地草稿', { type: 'info' });
  }

  async function handleExportChapter(format: 'txt' | 'md' | 'docx') {
    if (!activeChapter || !context.projectId || exportingChapter) return;
    setExportMenuOpen(false);
    setExportingChapter(true);
    try {
      const currentPlain = getEditorPlainText(editor);
      if (isDirtyRef.current && !isLocked) {
        const savedOk = await persistChapter('flush');
        if (!savedOk) {
          if (format === 'docx') {
            showToast('暂无法连接本地服务，Word (.docx) 导出需先恢复本地服务后重试', {
              type: 'warning'
            });
            return;
          }
          const exportLocal = await confirm({
            title: '暂无法同步到本机服务',
            body: '当前修改尚未保存，是否直接导出编辑器里正在写的内容？',
            cancelLabel: '取消',
            confirmLabel: '直接导出本地内容',
            danger: false,
            defaultFocus: 'confirm'
          });
          if (!exportLocal) return;
          downloadLocalTextExport(activeChapter.title, currentPlain, format);
          if (!currentPlain.trim()) {
            showToast('当前章节正文为空，已仅导出章节标题', { type: 'info' });
          } else {
            showToast(`已导出《${activeChapter.title}》(.${format})`, { type: 'success' });
          }
          return;
        }
      }

      await downloadChapterExport(context.projectId, activeChapter.id, format);
      if (!currentPlain.trim()) {
        showToast('当前章节正文为空，已仅导出章节标题', { type: 'info' });
      } else {
        showToast(`已导出《${activeChapter.title}》(.${format})`, { type: 'success' });
      }
    } catch (error) {
      showToast(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setExportingChapter(false);
    }
  }

  async function restoreRevision(revisedText: string) {
    if (!editor || !revisedText || !activeChapter) return;
    if (isLocked) {
      emitLocalEvent('chapter_lock_blocked', { source: 'editor_ui', action: 'edit' });
      showToast('本章已定稿锁定，为保护定稿已阻止修改', { type: 'warning' });
      return;
    }
    if (isDirtyRef.current) {
      const ok = await confirm({
        title: '替换当前未保存内容？',
        body: '恢复此历史版本将覆盖编辑器中尚未保存的修改。',
        cancelLabel: '取消',
        confirmLabel: '恢复此版本',
        danger: true
      });
      if (!ok) return;
    }
    const normalized = revisedText.replace(/\r\n?/g, '\n');
    isHydratingEditorRef.current = true;
    editor.commands.setContent(textToHtml(normalized), false);
    isHydratingEditorRef.current = false;
    setWordCount(normalized.length);
    markDirtyState(true);
    setSaveStatus('dirty');
    scheduleDraftAndAutosave(
      context.projectId,
      activeChapter.id,
      normalized,
      activeChapter.updatedAt
    );
    showToast('已填入历史版本，确认后将自动保存或点击「保存」', { type: 'info' });
    setIsHistoryOpen(false);
    setExpandedRevisionId(null);
  }

  async function loadSummary(chapterId: string) {
    if (!context.projectId) return;
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      const [data, syncInfo] = await Promise.all([
        getChapterSummary(context.projectId, chapterId),
        getChapterMemorySyncStatus(context.projectId, chapterId).catch(() => ({
          status: 'idle' as MemorySyncStatus
        }))
      ]);
      setSummaryData(data);
      setMemorySyncStatus(syncInfo.status);
    } catch (error) {
      const errState = handleAiError(error, 'summary');
      setSummaryError(errState);
    } finally {
      setSummaryLoading(false);
    }
  }

  async function regenerateSummary() {
    if (!activeChapter || !context.projectId) return;
    setSummaryGenerating(true);
    setSummaryError(null);
    try {
      const data = await summarizeChapter(context.projectId, activeChapter.id);
      setSummaryData(data);
      setMemorySyncStatus('synced');
      showToast('章节摘要已生成', { type: 'success' });
    } catch (error) {
      const errState = handleAiError(error, 'summary');
      setSummaryError(errState);
    } finally {
      setSummaryGenerating(false);
    }
  }

  async function runConsistencyCheck() {
    if (!activeChapter) return;
    setConsistencyLoading(true);
    setConsistencyError(null);
    try {
      const result = await verifyChapter(context.projectId, activeChapter.id);
      setConsistencyIssues(result.issues);
    } catch (error) {
      const errState = handleAiError(error, 'consistency');
      setConsistencyError(errState);
    } finally {
      setConsistencyLoading(false);
    }
  }

  async function submitKnowledgeQuery() {
    const trimmed = qaQuestion.trim();
    if (!trimmed) return;
    setQaLoading(true);
    setQaAnswer('');
    setQaError(null);
    try {
      const result = await knowledgeQuery(context.projectId, trimmed);
      setQaAnswer(result.answer);
    } catch (error) {
      const errState = handleAiError(error, 'qa');
      setQaError(errState);
    } finally {
      setQaLoading(false);
    }
  }

  async function loadForeshadowing() {
    setForeshadowingLoading(true);
    try {
      const data = await listForeshadowing(context.projectId);
      setForeshadowingData(data);
    } catch (error) {
      showToast(getReadableErrorMessage(error), { type: 'error' });
      setForeshadowingData(null);
    } finally {
      setForeshadowingLoading(false);
    }
  }

  const selectedText = context.selectedText ?? '';
  const sourceForAction = selectedText || (editor ? getEditorPlainText(editor) : chapterContent);

  /**
   * UI-08 §2.1 / OPS C-28 / P1-01 & P2-01：点击 0-Token 体检热点「第 N 段」关闭体检抽屉避免遮罩模糊，
   * 平滑滚至目标非空自然段并通过 ProseMirror Decoration.node 托管施加 2.5s 暖陶土脉冲高亮（绝不被 DOMObserver 抹除）。
   */
  const scrollToAndHighlightParagraph = useCallback(
    (paragraphIndex: number) => {
      if (!editor || editor.isDestroyed || paragraphIndex < 1) return;
      const range = findNonEmptyParagraphRange(editor.state.doc, paragraphIndex);
      if (!range) return;

      // P2-01：同步关闭「去 AI 味体检」抽屉，避免 backdrop-blur 遮挡刚定位到的目标段落
      setIsToolsDrawerOpen(false);

      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }

      const domNode = editor.view.nodeDOM(range.from);
      const targetEl =
        domNode instanceof HTMLElement
          ? domNode
          : Array.from(
              editorContainerRef.current?.querySelectorAll<HTMLElement>('.ProseMirror p') ?? []
            ).filter((el) => (el.textContent ?? '').trim().length > 0)[paragraphIndex - 1] ?? null;

      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }

      // 重复点击同一段时先清空 Decoration 再强制重排，确保脉冲关键帧重新播放
      if (activeHighlightParaRef.current === paragraphIndex) {
        editor.view.dispatch(
          editor.state.tr.setMeta(HIGHLIGHT_PLUGIN_KEY, { paragraphIndex: null })
        );
        if (targetEl) {
          void targetEl.offsetWidth;
        }
      }

      activeHighlightParaRef.current = paragraphIndex;
      editor.view.dispatch(
        editor.state.tr.setMeta(HIGHLIGHT_PLUGIN_KEY, { paragraphIndex })
      );

      highlightTimerRef.current = setTimeout(() => {
        highlightTimerRef.current = null;
        if (activeHighlightParaRef.current === paragraphIndex) {
          activeHighlightParaRef.current = null;
        }
        if (!editor.isDestroyed) {
          editor.view.dispatch(
            editor.state.tr.setMeta(HIGHLIGHT_PLUGIN_KEY, { paragraphIndex: null })
          );
        }
      }, PARAGRAPH_HIGHLIGHT_DURATION_MS);
    },
    [editor]
  );

  /** B-04：组装附带前后 1~2 段只读语境的 AI 搭档精修指令（统一要求产出 candidate 进红绿 Diff）。 */
  const sendPartnerPolishWithContext = useCallback(
    (opts: { targetText: string; paragraphIndex?: number; reasons?: string[] }) => {
      if (!activeChapter) return;
      if (isLocked) {
        emitLocalEvent('chapter_lock_blocked', { source: 'editor_ui', action: 'ai_write' });
        showToast('本章已定稿锁定，为保护定稿已阻止修改', { type: 'warning' });
        return;
      }
      const fullPlain = editor ? getEditorPlainText(editor) : chapterContent;
      const ctx = extractSurroundingParagraphContext(fullPlain, {
        paragraphIndex: opts.paragraphIndex,
        selectedText: opts.targetText
      });
      const intensityMeta =
        POLISH_INTENSITY_OPTIONS.find((opt) => opt.value === polishIntensity) ??
        POLISH_INTENSITY_OPTIONS[1];
      const paraLabel = ctx.paragraphIndex ? `第 ${ctx.paragraphIndex} 段` : '选中片段';
      const sections: string[] = [
        `请针对《${activeChapter.title}》(chapter_id=${activeChapter.id})的${paraLabel}做精准去 AI 味与节奏精修（润色力度：${intensityMeta.fullLabel} — ${intensityMeta.hint}），并调用 patch_chapter_segment(..., apply_mode="candidate") 生成待审候选修订稿（严禁直接覆盖整章）。`,
        '【硬性约束】仅重写目标段内容，下方提供的上下文仅供衔接人称、语气与场景，严禁改动上下文任何一字。'
      ];
      if (polishIntensity === 'deep') {
        sections.push(
          '【深度贴风格五禁改红线】① 禁改既定事实与时间线；② 禁改已埋伏笔与关键道具；③ 禁改角色生死、伤势与修为境界；④ 禁改当前章 POV 视角；⑤ 禁改核心对白立场与信息量。'
        );
      }
      if (opts.reasons && opts.reasons.length > 0) {
        sections.push(`问题诊断：${opts.reasons.join('；')}`);
      }
      if (ctx.contextBefore) {
        sections.push(`【只读上文语境（严禁改动）】\n${ctx.contextBefore}`);
      }
      sections.push(`【目标精修段】\n${opts.targetText}`);
      if (ctx.contextAfter) {
        sections.push(`【只读下文语境（严禁改动）】\n${ctx.contextAfter}`);
      }
      sendPromptToAgent(sections.join('\n\n'), true);
    },
    [activeChapter, chapterContent, editor, isLocked, polishIntensity, sendPromptToAgent, showToast]
  );

  async function runDeAiScan() {
    const raw = (editor ? getEditorPlainText(editor) : chapterContent).trim();
    if (!raw) {
      showToast('当前章节暂无可检测的正文内容', { type: 'warning' });
      return;
    }
    setScanningDeAi(true);
    try {
      const report = await scanChapterDeAi({
        projectId: context.projectId,
        chapterId: activeChapter?.id,
        text: raw
      });
      setDeAiScan(report);
    } catch (error) {
      showToast(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setScanningDeAi(false);
    }
  }

  async function runFusion(customTargetText?: string) {
    const targetText = customTargetText ?? sourceForAction;
    if (!targetText || !activeChapter) return;
    if (isLocked) {
      emitLocalEvent('chapter_lock_blocked', { source: 'editor_ui', action: 'ai_write' });
      showToast('本章已定稿锁定，为保护定稿已阻止修改', { type: 'warning' });
      return;
    }
    setIsBusy(true);
    setToolsError(null);
    try {
      const fullPlain = editor ? getEditorPlainText(editor) : chapterContent;
      const surrounding =
        selectedText || customTargetText
          ? extractSurroundingParagraphContext(fullPlain, { selectedText: targetText })
          : { contextBefore: '', contextAfter: '' };
      const result = await runFusionRevision(
        targetText,
        context.selectedParagraphIds,
        '降低AI味，融合素材修订，让文字更有吸引力（仅重写目标段，严禁改动上下文）',
        context.activeMaterialLibraryIds,
        context,
        {
          contextBefore: surrounding.contextBefore || undefined,
          contextAfter: surrounding.contextAfter || undefined,
          polishIntensity
        }
      );
      applyWorkspace(result.workspace);
      bumpRevisionVersion();
      // 第二层闭环：融合生成候选稿后无缝切换至红绿 Diff 审阅抽屉（UI-08 §2.1）
      setIsToolsDrawerOpen(false);
      diffFromReviewRef.current = false;
      if (result.revisionRecord) {
        setDiffRevision({
          ...result.revisionRecord,
          status: result.revisionRecord.status ?? 'pending'
        });
      }
      void refreshChapterRevisions();
    } catch (error) {
      const errState = handleAiError(error, 'fusion');
      setToolsError(errState);
    } finally {
      setIsBusy(false);
    }
  }

  async function handleQuickCreateFirstChapter() {
    if (!context.projectId || isBusy) return;
    setIsBusy(true);
    try {
      const nextOrder =
        (workspace?.chapters ?? []).reduce((m, c) => Math.max(m, c.chapterOrder), 0) + 1;
      const ch = await createChapter(context.projectId, {
        title: `第${nextOrder}章`,
        chapterOrder: nextOrder
      });
      await hydrateWorkspace(context.projectId);
      setChapter(ch.id);
      showToast(`已创建「${ch.title}」`, { type: 'success' });
    } catch (error) {
      showToast(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  if (!activeChapter) {
    return (
      <div className="grid min-h-full place-items-center bg-paper p-6">
        <div className="w-full max-w-md rounded-3xl border border-border bg-card p-8 text-center shadow-[0_6px_20px_rgba(28,25,23,0.06)]">
          <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-accent-soft text-accent">
            <FileText size={22} />
          </span>
          <h2 className="mt-4 text-[18px] font-semibold text-ink">还没有打开的章节</h2>
          <p className="mt-2 text-[13px] leading-6 text-ink-muted">
            新建第一章开始落笔，或直接让左侧 AI 搭档试写开篇一场戏。
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleQuickCreateFirstChapter()}
              disabled={isBusy || !context.projectId}
              title={!context.projectId ? '请先选择或新建作品' : undefined}
              className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isBusy ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
              新建第 1 章
            </button>
            <button
              type="button"
              onClick={() =>
                sendPromptToAgent(
                  '基于现有设定，先试写一段约 600 字的开篇冲突场景让我看看文风和节奏，确认对味了再正式存章。',
                  true
                )
              }
              disabled={!context.projectId}
              title={!context.projectId ? '请先选择或新建作品' : undefined}
              className="inline-flex items-center gap-1.5 rounded-xl border border-accent-border bg-accent-soft px-4 py-2 text-xs font-medium text-accent transition hover:bg-accent-border/40 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Sparkles size={13} />
              让 AI 试写开篇一场戏
            </button>
          </div>
        </div>
      </div>
    );
  }

  const wordProgress = computeWordProgressMeta(wordCount, effectiveWritingParams);
  const editorReviewEnabled = featureFlags?.editorReviewEnabled !== false;

  return (
    <div className="min-h-full bg-paper">
      <div className="mx-auto w-full max-w-[780px] px-6 py-6">
        {/* 顶部标题 + 保存五态微标 + 紧凑操作栏 */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            {isEditingTitle && !isLocked ? (
              <input
                ref={titleInputRef}
                value={titleDraft}
                maxLength={MAX_TITLE_LENGTH}
                onChange={(event) => setTitleDraft(event.target.value)}
                onBlur={() => void commitTitleEdit()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void commitTitleEdit();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    setTitleDraft(activeChapter.title ?? '');
                    setIsEditingTitle(false);
                  }
                }}
                disabled={isBusy}
                placeholder="输入章节标题"
                className="w-full rounded-lg border border-accent-border bg-card px-2.5 py-1 text-[22px] font-semibold text-ink outline-none focus:border-accent/60"
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (isLocked) return;
                  setTitleDraft(activeChapter.title ?? '');
                  setIsEditingTitle(true);
                }}
                disabled={isLocked}
                title={
                  isLocked
                    ? '本章已定稿锁定，请先解锁后再修改标题'
                    : `${activeChapter.title}（点击编辑标题）`
                }
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg px-1 py-0.5 text-left text-[22px] font-semibold tracking-tight text-ink transition hover:bg-parchment disabled:cursor-not-allowed disabled:hover:bg-transparent"
              >
                <span className="truncate">{activeChapter.title || '未命名章节'}</span>
                {isLocked && <Lock size={14} className="shrink-0 text-locked" />}
              </button>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <SaveStatusPill status={saveStatus} lastSavedAt={lastSavedAt} />

            {/* UI-17 §4.2 / OPS C-68 / G-02：轻量目标字数进度微条 */}
            <div
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-1.5 text-[11px] font-medium tabular-nums text-ink-muted"
              title={wordProgress.tooltipText}
            >
              <span>
                {wordProgress.current.toLocaleString()} / {wordProgress.target.toLocaleString()} 字
              </span>
              <span
                aria-hidden="true"
                className="h-1.5 w-12 overflow-hidden rounded-full bg-track"
              >
                <span
                  className={`block h-full rounded-full transition-all ${wordProgress.barColorClass}`}
                  style={{ width: `${wordProgress.clampedPct}%` }}
                />
              </span>
            </div>

            <select
              value={chapterStatus}
              onChange={(event) => void handleStatusChange(event.target.value as ChapterStatus)}
              disabled={statusUpdating}
              title="切换状态将立即生效"
              aria-label="章节状态"
              className="rounded-lg border border-border bg-card px-2 py-1 text-[11px] font-medium text-ink-secondary outline-none transition hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-45"
            >
              {chapterStatusOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>

            {/* 单章导出下拉菜单 */}
            <div ref={exportMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setExportMenuOpen((v) => !v)}
                disabled={exportingChapter}
                title="导出当前章节"
                aria-expanded={exportMenuOpen}
                aria-haspopup="menu"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-card px-2.5 py-1 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
              >
                {exportingChapter ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Download size={12} />
                )}
                <span>导出</span>
                <ChevronDown size={11} />
              </button>
              {exportMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-full z-[60] mt-1 w-48 rounded-xl border border-border bg-card p-1 shadow-[0_12px_32px_rgba(28,25,23,0.10)]"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleExportChapter('txt')}
                    className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs text-ink transition hover:bg-sunken"
                  >
                    <FileText size={12} className="shrink-0 text-ink-muted" />
                    <span>导出为纯文本 (.txt)</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleExportChapter('md')}
                    className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs text-ink transition hover:bg-sunken"
                  >
                    <FileText size={12} className="shrink-0 text-ink-muted" />
                    <span>导出为 Markdown (.md)</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleExportChapter('docx')}
                    className="flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs text-ink transition hover:bg-sunken"
                  >
                    <FileText size={12} className="shrink-0 text-ink-muted" />
                    <span>导出为 Word (.docx)</span>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => void persistChapter('manual')}
              disabled={!editor || isLocked || isBusy || saveStatus === 'saving'}
              title={
                isLocked
                  ? '本章已定稿锁定，请先解锁后再保存'
                  : saveStatus === 'error'
                    ? '重试将正文保存到本地服务'
                    : '保存正文（Ctrl+S）'
              }
              className={[
                'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-3 py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-45',
                saveStatus === 'dirty' || saveStatus === 'error'
                  ? 'bg-btn-primary text-btn-primary-fg hover:bg-btn-primary-hover'
                  : 'border border-border bg-card text-ink-secondary hover:bg-sunken hover:text-ink'
              ].join(' ')}
            >
              {saveStatus === 'saving' ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Save size={12} />
              )}
              <span>
                {saveStatus === 'saving'
                  ? '保存中…'
                  : saveStatus === 'error'
                    ? '重试保存'
                    : '保存'}
              </span>
            </button>
          </div>
        </div>

        {/* 轻巧辅助动作栏 */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <div className="flex flex-wrap items-center gap-1">
            <ToolPill
              icon={FileText}
              label="摘要"
              onClick={() => {
                setIsSummaryOpen(true);
                void loadSummary(activeChapter.id);
              }}
            />
            <ToolPill
              icon={History}
              label="历史"
              onClick={() => {
                setExpandedRevisionId(null);
                setIsHistoryOpen(true);
              }}
            />
            <ToolPill
              icon={ScanSearch}
              label="一致性"
              onClick={() => {
                setIsConsistencyOpen(true);
                setConsistencyTab('issues');
                if (consistencyIssues === null && !consistencyError) {
                  void runConsistencyCheck();
                }
              }}
            />
            <ToolPill
              icon={Bookmark}
              label="伏笔"
              onClick={() => {
                setIsForeshadowingOpen(true);
                if (foreshadowingData === null) void loadForeshadowing();
              }}
            />
            <ToolPill
              icon={ClipboardCheck}
              label="去 AI 味体检"
              onClick={() => setIsToolsDrawerOpen(true)}
            />
            {editorReviewEnabled && (
              <ToolPill
                icon={FileCheck2}
                label="主编审稿"
                onClick={() => setIsReviewDrawerOpen(true)}
              />
            )}
            {pendingRevisions.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  diffFromReviewRef.current = false;
                  setDiffRevision(pendingRevisions[0]);
                }}
                title="查看并逐段确认 AI 生成的待审修订稿"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-accent-border bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-accent-border/40"
              >
                <FileDiff size={11} />
                <span>待审修订 ({pendingRevisions.length})</span>
              </button>
            )}
          </div>

          {!selectedText && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  sendPromptToAgent(
                    `请读取《${activeChapter.title}》(chapter_id=${activeChapter.id})正文，提取摘要、伏笔与角色状态变化并调用 sync_chapter_memory 落库。`,
                    true
                  )
                }
                className="whitespace-nowrap rounded-lg px-2 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-track hover:text-ink"
              >
                同步记忆
              </button>
              <button
                type="button"
                disabled={isLocked}
                title={isLocked ? '本章已定稿锁定，请先解锁后再续写' : '让 AI 搭档沿当前剧情续写本章'}
                onClick={() => {
                  if (isLocked) {
                    emitLocalEvent('chapter_lock_blocked', {
                      source: 'editor_ui',
                      action: 'ai_write'
                    });
                    return;
                  }
                  sendPromptToAgent(
                    `请读取《${activeChapter.title}》(chapter_id=${activeChapter.id})并装配写前上下文，帮我沿当前剧情继续往下写或扩写本章草稿，写完同步记忆。`,
                    true
                  );
                }}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-accent-border bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-accent-border/40 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Sparkles size={11} />
                续写本章
              </button>
            </div>
          )}
        </div>

        {/* 定稿锁定只读横幅（与草稿恢复条互斥，locked 态优先展示） */}
        {isLocked && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-locked-border bg-locked-soft px-4 py-2.5 text-xs text-locked">
            <div className="flex min-w-0 items-center gap-2">
              <Lock size={14} className="shrink-0" />
              <span>本章已定稿锁定，手动编辑与 AI 写回均已保护。</span>
            </div>
            <button
              type="button"
              onClick={() => void handleStatusChange('revised')}
              disabled={statusUpdating}
              title={statusUpdating ? '正在解锁章节…' : '解除定稿锁定并恢复编辑'}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-locked-border bg-card px-3 py-1 text-xs font-medium text-locked transition hover:bg-locked-soft disabled:cursor-not-allowed disabled:opacity-45"
            >
              {statusUpdating ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <LockOpen size={12} />
              )}
              <span>解锁章节</span>
            </button>
          </div>
        )}

        {/* 本地草稿恢复横幅（仅非锁定章节展示） */}
        {!isLocked && pendingLocalDraft && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn-border bg-warn-soft px-4 py-2.5 text-xs text-warn-ink">
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle size={14} className="shrink-0 text-warn" />
              <span>
                检测到未同步的本地草稿（保存于 {formatClockTime(pendingLocalDraft.updatedAt)}）
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={handleDiscardLocalDraft}
                className="whitespace-nowrap rounded-lg border border-warn-border bg-card px-2.5 py-1 text-xs font-medium text-warn-ink transition hover:bg-sunken"
              >
                丢弃草稿
              </button>
              <button
                type="button"
                onClick={handleRestoreLocalDraft}
                className="whitespace-nowrap rounded-lg bg-btn-primary px-3 py-1 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
              >
                恢复草稿
              </button>
            </div>
          </div>
        )}

        {/* 划词上下文浮条：3 档润色力度 + 2 个清晰主动作（UI-16 §3.1 / OPS C-59），统一产出 pending 候选稿进 Diff */}
        {selectedText && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-accent-border bg-accent-soft px-3.5 py-2 text-xs">
            <span className="whitespace-nowrap font-medium text-warn-ink">
              已选 {selectedText.length} 字
            </span>
            <div
              className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-accent-border/70 bg-card/80 p-0.5 text-[11px]"
              role="group"
              aria-label="润色力度"
            >
              {POLISH_INTENSITY_OPTIONS.map((opt) => {
                const active = polishIntensity === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    title={`${opt.fullLabel}：${opt.hint}`}
                    onClick={() => setPolishIntensity(opt.value)}
                    className={[
                      'shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 font-medium transition',
                      active
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-ink-secondary hover:text-ink'
                    ].join(' ')}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              disabled={isLocked}
              title={
                isLocked
                  ? '本章已定稿锁定，请先解锁后再修改'
                  : '附前后只读语境，让 AI 搭档生成候选修订稿进 Diff 确认'
              }
              onClick={() => sendPartnerPolishWithContext({ targetText: selectedText })}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-btn-primary px-2.5 py-1 text-[11px] font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Sparkles size={11} />
              AI 搭档精修
            </button>
            <button
              type="button"
              onClick={() => void runFusion(selectedText)}
              disabled={isBusy || isLocked}
              title={
                isLocked
                  ? '本章已定稿锁定，请先解锁后再修改'
                  : '全段检索素材融合生成待审修订稿并打开红绿 Diff 面板'
              }
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-accent-border bg-card px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-paper disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isBusy ? <Loader2 size={11} className="animate-spin" /> : <WandSparkles size={11} />}
              素材融合去 AI 味
            </button>
            <button
              type="button"
              onClick={() => {
                lastDispatchedSelectionRef.current = '';
                clearSelection();
              }}
              className="ml-auto rounded p-1 text-warn-ink/80 transition hover:bg-card/70 hover:text-warn-ink"
              title="取消选区"
              aria-label="取消选区"
            >
              <X size={12} />
            </button>
          </div>
        )}

        {/* 沉浸式纯白纸面正文编辑器（百章正文懒加载骨架 / 加载失败重试卡 / locked 紫边只读纸面） */}
        <article
          ref={editorContainerRef}
          className={[
            'rounded-2xl border px-8 py-8 shadow-[0_1px_4px_rgba(28,25,23,0.03)] transition-colors sm:px-12 sm:py-10',
            isLocked ? 'border-locked-border/70 bg-paper/80' : 'border-border bg-card'
          ].join(' ')}
        >
          {chapterLoadError && activeChapter ? (
            <div className="flex min-h-[320px] flex-col items-center justify-center gap-3 text-center">
              <span className="grid size-11 place-items-center rounded-2xl bg-danger-soft text-danger">
                <AlertCircle size={20} />
              </span>
              <p className="max-w-sm text-[13.5px] leading-6 text-danger-ink">
                加载本章正文失败，请确认本地服务正常运行后重试
              </p>
              <button
                type="button"
                onClick={() => {
                  if (context.projectId && activeChapter.id) {
                    void loadChapterContent(context.projectId, activeChapter.id, true).catch(() => {
                      // 错误态由 store 维护
                    });
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
              >
                <RefreshCw size={12} />
                重试加载
              </button>
            </div>
          ) : isChapterBodyLoading ? (
            <div
              aria-label="正在加载章节正文"
              className="min-h-[calc(100vh-280px)] animate-pulse space-y-5 py-2"
            >
              <div className="h-4 w-[92%] rounded-md bg-track" />
              <div className="h-4 w-full rounded-md bg-track" />
              <div className="h-4 w-[84%] rounded-md bg-track" />
              <div className="h-4 w-[96%] rounded-md bg-track" />
              <div className="h-4 w-[60%] rounded-md bg-track" />
            </div>
          ) : (
            <EditorContent editor={editor} />
          )}
        </article>
      </div>

      {/* 第一层：0-Token 去 AI 味体检抽屉（点击第 N 段定位脉冲高亮 + 精修直通 Diff，移除重复 <pre> 预览） */}
      {isToolsDrawerOpen && (
        <DrawerShell
          title="去 AI 味体检"
          subtitle="De-AI & Style Scan"
          onClose={() => setIsToolsDrawerOpen(false)}
        >
          <div className="space-y-4">
            {/* 0-Token 工程体检区 */}
            <section className="space-y-3 rounded-2xl border border-border bg-paper p-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[13px] font-semibold text-ink">0-Token 风格与 AI 味体检</div>
                  <div className="text-[11px] text-ink-muted">
                    毫秒级本地扫描 · 每千字密度归一化 · 查现代 AI 腔与防洗稿重叠
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void runDeAiScan()}
                  disabled={scanningDeAi}
                  title={scanningDeAi ? '正在扫描正文…' : '立即执行本地 0-Token 体检'}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-btn-primary px-3 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {scanningDeAi ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <ScanSearch size={12} />
                  )}
                  立即体检
                </button>
              </div>

              {deAiScan && (
                <div className="space-y-3 pt-1">
                  <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-xl border border-border bg-card p-2.5 text-center">
                      <div className="text-[11px] text-ink-muted">去 AI 味得分</div>
                      <div
                        className={[
                          'mt-0.5 text-lg font-semibold tabular-nums',
                          deAiScan.deAiScore >= 80
                            ? 'text-success'
                            : deAiScan.deAiScore >= 60
                              ? 'text-warn'
                              : 'text-danger'
                        ].join(' ')}
                      >
                        {deAiScan.deAiScore}
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-card p-2.5 text-center">
                      <div className="text-[11px] text-ink-muted">风格贴合度</div>
                      <div className="mt-0.5 text-lg font-semibold tabular-nums text-ink">
                        {deAiScan.styleMatchScore !== null ? deAiScan.styleMatchScore : '未绑定'}
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-card p-2.5 text-center">
                      <div className="text-[11px] text-ink-muted">防洗稿护栏</div>
                      <div
                        className={[
                          'mt-0.5 pt-1.5 text-xs font-semibold',
                          deAiScan.plagiarismRisk === 'high'
                            ? 'text-danger'
                            : deAiScan.plagiarismRisk === 'medium' || deAiScan.plagiarismRisk === 'low'
                              ? 'text-warn'
                              : 'text-success'
                        ].join(' ')}
                      >
                        {deAiScan.plagiarismRisk === 'high'
                          ? '高重叠'
                          : deAiScan.plagiarismRisk === 'medium' || deAiScan.plagiarismRisk === 'low'
                            ? '有重叠'
                            : '安全'}
                      </div>
                    </div>
                  </div>

                  {/* UI-16 §3.2 / OPS C-63：每千字归一化计分说明 */}
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card/70 px-2.5 py-1.5 text-[11px] text-ink-muted"
                    title="按每千字 AI 腔加权密度计算得分，长章节不会因字数多被误判低分；高频正常衔接词每千字 ≤1 次不扣重分。"
                  >
                    <span className="font-medium text-ink-secondary">每千字密度评分</span>
                    <span className="tabular-nums">
                      每千字密度归一化 · 有效字数{' '}
                      {(
                        deAiScan.effectiveChars ??
                        deAiScan.draftFingerprint?.totalChars ??
                        wordCount
                      ).toLocaleString()}{' '}
                      字
                    </span>
                  </div>

                  {deAiScan.boundProfileName && (
                    <div className="text-[11px] text-ink-secondary">
                      对照风格包：
                      <span className="font-medium text-accent">{deAiScan.boundProfileName}</span>
                    </div>
                  )}

                  {deAiScan.aiHits.length > 0 && (
                    <div className="space-y-2 rounded-xl border border-warn-border bg-warn-soft p-3 text-xs">
                      <div className="font-semibold text-warn-ink">命中的 AI 腔与衔接词明细</div>
                      <div className="flex flex-wrap gap-1.5">
                        {deAiScan.aiHits.slice(0, 12).map((h) => {
                          const tier = h.tier ?? (h.weight >= 10 ? 1 : h.weight >= 5 ? 2 : 3);
                          const tierMeta =
                            tier === 1
                              ? {
                                  label: '致命 AI 腔',
                                  cls: 'border-danger-border bg-danger-soft text-danger-ink'
                                }
                              : tier === 2
                                ? {
                                    label: '中度 AI 味',
                                    cls: 'border-warn-border bg-card text-warn-ink'
                                  }
                                : {
                                    label: '高频衔接词',
                                    cls: 'border-border bg-paper text-ink-secondary'
                                  };
                          return (
                            <span
                              key={h.pattern}
                              title={h.advice || tierMeta.label}
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${tierMeta.cls}`}
                            >
                              <span className="opacity-75">{tierMeta.label}</span>
                              <span>
                                {h.pattern} ×{h.count}
                              </span>
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {deAiScan.styleDeviations.length > 0 && (
                    <div className="space-y-1.5 rounded-xl border border-border bg-card p-3 text-xs">
                      <div className="font-semibold text-ink">风格节奏偏差</div>
                      {deAiScan.styleDeviations.map((d) => (
                        <div key={d.metric} className="text-[11.5px] leading-5 text-ink-secondary">
                          <span className="font-medium text-ink">{d.metric}</span>：草稿 {d.draft}
                          （目标 {d.target}）· {d.advice}
                        </div>
                      ))}
                    </div>
                  )}

                  {deAiScan.hotspotParagraphs.length > 0 ? (
                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-ink">
                        建议微创重写的段落（{deAiScan.hotspotParagraphs.length}）
                      </div>
                      {deAiScan.hotspotParagraphs.map((hp) => (
                        <div
                          key={hp.index}
                          onClick={() => scrollToAndHighlightParagraph(hp.index)}
                          className="cursor-pointer space-y-2 rounded-xl border border-accent-border bg-card p-3 text-xs transition hover:border-accent/60 hover:bg-paper/60"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span className="font-medium text-warn-ink">第 {hp.index} 段</span>
                              {hp.reasons.some((r) => /章末升华|结尾升华|升华收尾/.test(r)) && (
                                <span className="rounded-full border border-danger-border bg-danger-soft px-1.5 py-0.5 text-[10px] font-semibold text-danger-ink">
                                  章末升华
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  scrollToAndHighlightParagraph(hp.index);
                                }}
                                title={`滚动至正文第 ${hp.index} 段并高亮提示`}
                                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-paper px-2 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
                              >
                                <Crosshair size={10} />
                                定位正文
                              </button>
                              <button
                                type="button"
                                disabled={isLocked}
                                title={
                                  isLocked
                                    ? '本章已定稿锁定，请先解锁后再修改'
                                    : '附前后只读语境精修此段并生成 Diff 候选稿'
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isLocked) return;
                                  setIsToolsDrawerOpen(false);
                                  sendPartnerPolishWithContext({
                                    targetText: hp.text,
                                    paragraphIndex: hp.index,
                                    reasons: hp.reasons
                                  });
                                }}
                                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-accent-border/40 disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                <WandSparkles size={10} />
                                精修此段
                              </button>
                            </div>
                          </div>
                          <p className="line-clamp-3 leading-5 text-ink-secondary">{hp.preview}</p>
                          <div className="flex flex-wrap gap-1">
                            {hp.reasons.map((r) => (
                              <span
                                key={r}
                                className="rounded bg-parchment px-1.5 py-0.5 text-[11px] text-ink-secondary"
                              >
                                {r}
                              </span>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-success-border bg-success-soft p-3 text-xs text-success">
                      本章未检出明显 AI 套话、升华收尾或范例重叠，质感很好！
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* 第二层入口：双引擎素材融合（3 档力度 + 生效引擎微标，直通红绿 Diff） */}
            <section className="space-y-3 rounded-2xl border border-border bg-card p-4">
              <div>
                <div className="text-[13px] font-semibold text-ink">
                  {selectedText ? `选区双引擎融合（${selectedText.length} 字）` : '整章双引擎融合去 AI 味'}
                </div>
                <p className="mt-1 text-[11.5px] leading-5 text-ink-muted">
                  联合注入风格包与已启用文笔素材库生成候选修订稿，完成后自动进入红绿 Diff 面板逐段确认写回。
                </p>
              </div>

              <div className="space-y-2 rounded-xl border border-border bg-paper p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink-secondary">润色力度</span>
                  <div className="inline-flex items-center gap-0.5 rounded-lg bg-track p-0.5 text-[11px]">
                    {POLISH_INTENSITY_OPTIONS.map((opt) => {
                      const active = polishIntensity === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          title={`${opt.fullLabel}：${opt.hint}`}
                          onClick={() => setPolishIntensity(opt.value)}
                          className={[
                            'shrink-0 whitespace-nowrap rounded-md px-2.5 py-0.5 font-medium transition',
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
                <div className="text-[11px] text-ink-muted">
                  当前生效：
                  {boundStyleName ? `风格包「${boundStyleName}」` : '未绑定风格包'} · 素材库{' '}
                  {context.activeMaterialLibraryIds.length} 个
                </div>
                {polishIntensity === 'deep' && !boundStyleName && (
                  <div className="rounded-lg border border-warn-border bg-warn-soft px-2.5 py-1.5 text-[11px] leading-4 text-warn-ink">
                    本书暂未绑定风格包，当前将按通用高质感网文文风深度润色
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => void runFusion()}
                disabled={!sourceForAction || isBusy || isLocked}
                title={
                  isLocked
                    ? '本章已定稿锁定，请先解锁后再修改'
                    : !sourceForAction
                      ? '当前章节正文为空，无法融合修订'
                      : '双引擎联合检索素材与风格包并生成待审 Diff 修订稿'
                }
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-btn-primary px-3.5 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {isBusy ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <WandSparkles size={13} />
                )}
                <span>{isBusy ? '正在生成候选修订稿…' : '素材融合去 AI 味（进 Diff 审阅）'}</span>
              </button>

              {toolsError && (
                <ApiConfigErrorCard
                  error={toolsError}
                  onOpenSettings={requestOpenLlmSettings}
                  onGoFeatureFlags={() => navigateToSettingsSection('feature-flags')}
                  onRetry={() => void runFusion()}
                />
              )}
            </section>

            {pendingRevisions.length > 0 && (
              <section className="rounded-2xl border border-accent-border bg-accent-soft/60 p-3.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-ink">
                    本章有 {pendingRevisions.length} 份待审修订稿
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setIsToolsDrawerOpen(false);
                      diffFromReviewRef.current = false;
                      setDiffRevision(pendingRevisions[0]);
                    }}
                    className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-btn-primary px-2.5 py-1 text-[11px] font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
                  >
                    <FileDiff size={11} />
                    去对比确认
                  </button>
                </div>
              </section>
            )}
          </div>
        </DrawerShell>
      )}

      {/* 历史版本抽屉（接入 Diff 对比与状态微标） */}
      {isHistoryOpen && (
        <DrawerShell
          title="历史版本"
          subtitle="Revision History"
          onClose={() => setIsHistoryOpen(false)}
        >
          {chapterRevisions.length === 0 ? (
            <DrawerEmpty
              icon={<History size={28} className="text-border-strong" />}
              text="该章节暂无修订记录"
              sub="使用“AI 搭档精修”或“素材融合”后可在此对比回溯"
            />
          ) : (
            <ul className="space-y-2.5">
              {chapterRevisions.map((revision) => {
                const expanded = expandedRevisionId === revision.id;
                const statusMeta = formatRevisionStatusMeta(revision.status);
                return (
                  <li key={revision.id} className="rounded-xl border border-border bg-card">
                    <button
                      type="button"
                      onClick={() => setExpandedRevisionId(expanded ? null : revision.id)}
                      className="flex w-full items-start gap-3 px-4 py-3 text-left"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-muted">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${statusMeta.badgeCls}`}
                          >
                            {statusMeta.label}
                          </span>
                          <span>{formatRelativeTime(revision.createdAt)}</span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[13px] leading-5 text-ink">
                          {revision.changeSummary.length > 0
                            ? revision.changeSummary.join('；')
                            : '（无改动说明）'}
                        </p>
                      </div>
                      <span className="mt-0.5 shrink-0 text-xs font-medium text-accent">
                        {expanded ? '收起' : '展开'}
                      </span>
                    </button>
                    {expanded && (
                      <div className="border-t border-border bg-paper px-4 py-3">
                        {revision.riskWarnings.length > 0 && (
                          <div className="mb-2 rounded-lg border border-warn-border bg-warn-soft px-3 py-2 text-xs text-warn-ink">
                            风险提示：{revision.riskWarnings.join('；')}
                          </div>
                        )}
                        <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border bg-card p-3 text-xs leading-6 text-ink">
                          {revision.revisedText}
                        </pre>
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setIsHistoryOpen(false);
                              diffFromReviewRef.current = false;
                              setDiffRevision(revision);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-accent-border bg-accent-soft px-3 py-1.5 text-xs font-medium text-accent transition hover:bg-accent-border/40"
                          >
                            <FileDiff size={12} />
                            查看完整 Diff
                          </button>
                          <button
                            type="button"
                            disabled={isLocked}
                            title={
                              isLocked
                                ? '本章已定稿锁定，请先解锁后再恢复历史版本'
                                : '将该版本正文填入当前编辑器'
                            }
                            onClick={() => void restoreRevision(revision.revisedText)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-btn-primary px-3 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <WandSparkles size={12} />
                            恢复此版本
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </DrawerShell>
      )}

      {/* v1.2 可视化红绿 Diff 审阅抽屉 */}
      <RevisionDiffPanel
        open={Boolean(diffRevision)}
        projectId={context.projectId}
        revision={diffRevision}
        chapterTitle={activeChapter.title}
        chapterLocked={isLocked}
        currentChapterContent={editor ? getEditorPlainText(editor) : chapterContent}
        hasUnsavedEditorChanges={isDirty}
        onSyncBeforeApply={() => persistChapter('flush')}
        onApplied={({ chapter }) => {
          const nextText = (chapter.content ?? '').replace(/\r\n?/g, '\n');
          if (editor) {
            isHydratingEditorRef.current = true;
            editor.commands.setContent(textToHtml(nextText), false);
            isHydratingEditorRef.current = false;
          }
          lastSyncedContentRef.current = nextText;
          setWordCount(nextText.length);
          markDirtyState(false);
          setSaveStatus(chapter.status === 'locked' ? 'locked' : 'saved');
          setLastSavedAt(new Date());
          removeLocalDraft(context.projectId, chapter.id);
          updateChapterInWorkspace({ ...chapter, contentLoaded: true });
          patchLocalChapterContent(chapter.id, nextText, chapter.updatedAt);
          bumpRevisionVersion();
          void refreshChapterRevisions();
          if (diffFromReviewRef.current) {
            diffFromReviewRef.current = false;
            setReviewNeedsReCheck(true);
            showToast('已按批注完成修改，可重新审稿核验提分变化', {
              type: 'info',
              duration: 6500,
              action: {
                label: '重新审稿',
                onClick: () => setIsReviewDrawerOpen(true)
              }
            });
          }
        }}
        onRejected={() => {
          diffFromReviewRef.current = false;
          bumpRevisionVersion();
          void refreshChapterRevisions();
        }}
        onRolledBack={({ chapter }) => {
          const nextText = (chapter.content ?? '').replace(/\r\n?/g, '\n');
          if (editor) {
            isHydratingEditorRef.current = true;
            editor.commands.setContent(textToHtml(nextText), false);
            isHydratingEditorRef.current = false;
          }
          lastSyncedContentRef.current = nextText;
          setWordCount(nextText.length);
          markDirtyState(false);
          setSaveStatus(chapter.status === 'locked' ? 'locked' : 'saved');
          setLastSavedAt(new Date());
          removeLocalDraft(context.projectId, chapter.id);
          updateChapterInWorkspace({ ...chapter, contentLoaded: true });
          patchLocalChapterContent(chapter.id, nextText, chapter.updatedAt);
          bumpRevisionVersion();
          void refreshChapterRevisions();
        }}
        onClose={() => {
          diffFromReviewRef.current = false;
          setDiffRevision(null);
        }}
      />

      {/* v1.3 M3-3：主编级四维审稿抽屉 */}
      <EditorReviewDrawer
        open={isReviewDrawerOpen}
        projectId={context.projectId}
        chapterId={activeChapter.id}
        chapterTitle={activeChapter.title}
        chapterContent={editor ? getEditorPlainText(editor) : chapterContent}
        chapterLocked={isLocked}
        targetWordsPerChapter={effectiveWritingParams?.targetWordsPerChapter ?? 3000}
        initialChapterTag={
          effectiveWritingParams?.chapterTag ??
          effectiveWritingParams?.chapterPacingRole ??
          'regular'
        }
        polishIntensity={polishIntensity}
        needsReReviewAfterApply={reviewNeedsReCheck}
        onClearReReviewNotice={() => setReviewNeedsReCheck(false)}
        onLocateParagraph={(paragraphIndex) => {
          setIsReviewDrawerOpen(false);
          scrollToAndHighlightParagraph(paragraphIndex);
        }}
        onOpenDiff={(rev) => {
          diffFromReviewRef.current = true;
          setDiffRevision(rev);
          void refreshChapterRevisions();
        }}
        onClose={() => setIsReviewDrawerOpen(false)}
      />

      {/* 章节摘要抽屉（含后台记忆同步轻状态） */}
      {isSummaryOpen && (
        <DrawerShell
          title="章节摘要"
          subtitle="Chapter Summary"
          onClose={() => setIsSummaryOpen(false)}
          headerExtra={
            summaryData ? (
              <button
                type="button"
                onClick={() => void regenerateSummary()}
                disabled={summaryGenerating}
                title={summaryGenerating ? '正在重新生成摘要…' : '重新生成本章摘要'}
                className="inline-flex items-center gap-1 rounded-lg border border-accent-border bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent transition hover:bg-accent-border/40 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {summaryGenerating ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <RefreshCw size={12} />
                )}
                重新生成
              </button>
            ) : null
          }
        >
          {/* 后台异步记忆同步状态提示条（OPS C-23） */}
          {(memorySyncStatus === 'pending' || memorySyncStatus === 'syncing') && (
            <div className="mb-3 flex items-center gap-2 rounded-xl border border-warn-border bg-warn-soft px-3 py-2 text-xs text-warn-ink">
              <Loader2 size={12} className="shrink-0 animate-spin text-warn" />
              <span>正在后台整理本章记忆…</span>
            </div>
          )}
          {memorySyncStatus === 'failed' && (
            <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-ink">
              <div className="flex min-w-0 items-center gap-1.5">
                <AlertCircle size={13} className="shrink-0 text-danger" />
                <span>后台记忆同步失败，已保留上次摘要</span>
              </div>
              <button
                type="button"
                onClick={() => void regenerateSummary()}
                disabled={summaryGenerating}
                className="shrink-0 rounded-md border border-danger-border bg-card px-2 py-0.5 text-[11px] font-medium text-danger-ink hover:bg-sunken disabled:opacity-45"
              >
                重试
              </button>
            </div>
          )}
          {memorySyncStatus === 'skipped_unconfigured' && (
            <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-warn-border bg-warn-soft px-3 py-2 text-xs text-warn-ink">
              <span>未配置模型 API，已跳过自动摘要</span>
              <button
                type="button"
                onClick={requestOpenLlmSettings}
                className="shrink-0 rounded-md border border-warn-border bg-card px-2 py-0.5 text-[11px] font-medium text-warn-ink hover:bg-sunken"
              >
                去配置 API
              </button>
            </div>
          )}

          {summaryError && !summaryData ? (
            <ApiConfigErrorCard
              error={summaryError}
              onOpenSettings={requestOpenLlmSettings}
              onGoFeatureFlags={() => navigateToSettingsSection('feature-flags')}
              onRetry={() => void regenerateSummary()}
            />
          ) : summaryLoading ? (
            <DrawerLoading text="正在加载摘要…" />
          ) : summaryData ? (
            <div className="space-y-4">
              {summaryError && (
                <ApiConfigErrorCard
                  error={summaryError}
                  onOpenSettings={requestOpenLlmSettings}
                  onGoFeatureFlags={() => navigateToSettingsSection('feature-flags')}
                  onRetry={() => void regenerateSummary()}
                />
              )}
              <section>
                <div className="mb-1.5 text-xs font-medium text-ink-secondary">摘要正文</div>
                <pre className="whitespace-pre-wrap rounded-xl border border-border bg-paper p-3.5 text-[13.5px] leading-6 text-ink">
                  {summaryData.summary}
                </pre>
                <div className="mt-1 text-right text-[11px] text-ink-muted">
                  {summaryData.tokenCount} tokens
                </div>
              </section>

              {summaryData.keyEvents.length > 0 && (
                <section>
                  <div className="mb-1.5 text-xs font-medium text-ink-secondary">关键事件</div>
                  <ul className="space-y-1.5">
                    {summaryData.keyEvents.map((event, idx) => (
                      <li
                        key={idx}
                        className="rounded-lg border border-border bg-card px-3 py-2 text-xs leading-5 text-ink"
                      >
                        {event}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {summaryData.charactersPresent.length > 0 && (
                <section>
                  <div className="mb-1.5 text-xs font-medium text-ink-secondary">出场人物</div>
                  <div className="flex flex-wrap gap-1.5">
                    {summaryData.charactersPresent.map((character, idx) => (
                      <span
                        key={idx}
                        className="rounded-full border border-accent-border bg-accent-soft px-2.5 py-0.5 text-[11px] font-medium text-accent"
                      >
                        {character}
                      </span>
                    ))}
                  </div>
                </section>
              )}

              {summaryData.foreshadowingProgress.length > 0 && (
                <section>
                  <div className="mb-1.5 text-xs font-medium text-ink-secondary">伏笔进展</div>
                  <ul className="space-y-1.5">
                    {summaryData.foreshadowingProgress.map((item, idx) => {
                      const resolved = item.action.toLowerCase() === 'resolved';
                      return (
                        <li
                          key={idx}
                          className={[
                            'rounded-lg border px-3 py-2 text-xs leading-5',
                            resolved
                              ? 'border-border bg-parchment text-ink-secondary'
                              : 'border-success-border bg-success-soft text-success'
                          ].join(' ')}
                        >
                          <span className="mr-1.5 font-medium">
                            {resolved ? '✓ 已回收' : '✦ 已埋下'}：
                          </span>
                          {item.description}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </div>
          ) : (
            <div className="mt-12 flex flex-col items-center justify-center gap-3 text-center">
              <FileText size={28} className="text-border-strong" />
              <p className="text-sm text-ink-secondary">本章还没有摘要</p>
              <button
                type="button"
                onClick={() => void regenerateSummary()}
                disabled={summaryGenerating}
                title={summaryGenerating ? '正在生成摘要…' : '调用模型生成本章摘要'}
                className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {summaryGenerating ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <WandSparkles size={12} />
                )}
                生成摘要
              </button>
            </div>
          )}
        </DrawerShell>
      )}

      {/* 一致性检查 / 知识问答抽屉 */}
      {isConsistencyOpen && (
        <DrawerShell
          title="一致性检查与问答"
          subtitle="Consistency & QA"
          onClose={() => setIsConsistencyOpen(false)}
          headerExtra={
            consistencyTab === 'issues' ? (
              <button
                type="button"
                onClick={() => void runConsistencyCheck()}
                disabled={consistencyLoading}
                title={consistencyLoading ? '正在检查一致性…' : '重新检查本章与设定一致性'}
                className="inline-flex items-center gap-1 rounded-lg border border-accent-border bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent transition hover:bg-accent-border/40 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {consistencyLoading ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <RefreshCw size={12} />
                )}
                重新检查
              </button>
            ) : null
          }
        >
          <div className="mb-4 flex gap-1 border-b border-border">
            <button
              type="button"
              onClick={() => setConsistencyTab('issues')}
              className={[
                'inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition',
                consistencyTab === 'issues'
                  ? 'border-accent text-accent'
                  : 'border-transparent text-ink-secondary hover:text-ink'
              ].join(' ')}
            >
              <ScanSearch size={13} />
              一致性
            </button>
            <button
              type="button"
              onClick={() => setConsistencyTab('qa')}
              className={[
                'inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition',
                consistencyTab === 'qa'
                  ? 'border-accent text-accent'
                  : 'border-transparent text-ink-secondary hover:text-ink'
              ].join(' ')}
            >
              <Lightbulb size={13} />
              问设定库
            </button>
          </div>

          {consistencyTab === 'issues' ? (
            consistencyError ? (
              <ApiConfigErrorCard
                error={consistencyError}
                onOpenSettings={requestOpenLlmSettings}
                onGoFeatureFlags={() => navigateToSettingsSection('feature-flags')}
                onRetry={() => void runConsistencyCheck()}
              />
            ) : consistencyLoading ? (
              <DrawerLoading text="正在检查一致性…" />
            ) : consistencyIssues === null ? (
              <DrawerEmpty
                icon={<ScanSearch size={28} className="text-border-strong" />}
                text="尚未执行一致性检查"
                sub="点击右上角「重新检查」开始"
              />
            ) : consistencyIssues.length === 0 ? (
              <div className="mt-12 flex flex-col items-center justify-center gap-2 text-center text-sm text-success">
                <ScanSearch size={28} />
                <p>未发现冲突，本章与设定及伏笔一致</p>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {consistencyIssues.map((issue, idx) => {
                  const sev = (['error', 'warning', 'info'] as const).includes(issue.severity)
                    ? issue.severity
                    : 'info';
                  const palette = {
                    error: 'border-danger-border bg-danger-soft text-danger-ink',
                    warning: 'border-warn-border bg-warn-soft text-warn-ink',
                    info: 'border-border bg-paper text-ink-secondary'
                  }[sev];
                  const label = { error: '冲突', warning: '提示', info: '建议' }[sev];
                  return (
                    <li
                      key={idx}
                      className={['rounded-xl border px-3.5 py-2.5 text-[13px] leading-6', palette].join(
                        ' '
                      )}
                    >
                      <span className="mr-2 rounded bg-card/80 px-1.5 py-0.5 text-[11px] font-semibold">
                        {label}
                      </span>
                      {issue.message}
                    </li>
                  );
                })}
              </ul>
            )
          ) : (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <input
                  value={qaQuestion}
                  onChange={(event) => setQaQuestion(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void submitKnowledgeQuery();
                    }
                  }}
                  placeholder="例如：主角目前的底牌是什么？"
                  className="min-w-0 flex-1 rounded-xl border border-border-strong bg-paper px-3 py-2 text-[13px] text-ink placeholder:text-ink-placeholder outline-none focus:border-accent/60 focus:bg-card"
                />
                <button
                  type="button"
                  onClick={() => void submitKnowledgeQuery()}
                  disabled={qaLoading || !qaQuestion.trim()}
                  title={!qaQuestion.trim() ? '请先输入要查询的问题' : '向设定与章节记忆库提问'}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-btn-primary px-3 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {qaLoading ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                  提问
                </button>
              </div>
              {qaError ? (
                <ApiConfigErrorCard
                  error={qaError}
                  onOpenSettings={requestOpenLlmSettings}
                  onGoFeatureFlags={() => navigateToSettingsSection('feature-flags')}
                  onRetry={() => void submitKnowledgeQuery()}
                />
              ) : qaLoading ? (
                <div className="flex items-center gap-2 text-xs text-ink-muted">
                  <Loader2 size={13} className="animate-spin text-accent" />
                  正在查询设定与章节记忆…
                </div>
              ) : qaAnswer ? (
                <pre className="whitespace-pre-wrap rounded-xl border border-border bg-paper p-4 text-[13px] leading-6 text-ink">
                  {qaAnswer}
                </pre>
              ) : (
                <p className="rounded-xl border border-dashed border-border-strong p-4 text-xs text-ink-muted">
                  输入问题后点击提问，将基于本项目设定与正文记忆作答。
                </p>
              )}
            </div>
          )}
        </DrawerShell>
      )}

      {/* 伏笔追踪抽屉 */}
      {isForeshadowingOpen && (
        <DrawerShell
          title="伏笔追踪"
          subtitle="Foreshadowing"
          onClose={() => setIsForeshadowingOpen(false)}
          headerExtra={
            <button
              type="button"
              onClick={() => void loadForeshadowing()}
              disabled={foreshadowingLoading}
              title={foreshadowingLoading ? '正在刷新伏笔…' : '刷新伏笔追踪列表'}
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1 text-xs text-ink-secondary transition hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-45"
            >
              {foreshadowingLoading ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <RefreshCw size={12} />
              )}
              刷新
            </button>
          }
        >
          {foreshadowingLoading ? (
            <DrawerLoading text="正在加载伏笔…" />
          ) : !foreshadowingData ||
            (foreshadowingData.unresolved.length === 0 && foreshadowingData.events.length === 0) ? (
            <DrawerEmpty
              icon={<Bookmark size={28} className="text-border-strong" />}
              text="还没有伏笔事件"
              sub="写完章节并同步记忆后会自动记录"
            />
          ) : (
            <div className="space-y-5">
              {foreshadowingData.unresolved.length > 0 && (
                <section>
                  <div className="mb-2 text-xs font-semibold text-warn-ink">
                    待回收伏笔（{foreshadowingData.unresolved.length}）
                  </div>
                  <ul className="space-y-2">
                    {foreshadowingData.unresolved.map((event) => (
                      <li
                        key={event.id}
                        className="rounded-xl border border-warn-border bg-warn-soft px-3.5 py-2.5 text-[13px] leading-6 text-warn-ink"
                      >
                        <p>{event.description}</p>
                        <p className="mt-1 text-[11px] text-warn">
                          埋设于第 {event.chapterOrder ?? '?'} 章
                        </p>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section>
                <div className="mb-2 text-xs font-semibold text-ink-secondary">
                  全部伏笔事件（{foreshadowingData.events.length}）
                </div>
                <ul className="space-y-1.5">
                  {foreshadowingData.events.map((event) => {
                    const resolved = event.action === 'resolved';
                    return (
                      <li
                        key={event.id}
                        className="flex items-start gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs leading-5 text-ink"
                      >
                        <span
                          className={[
                            'mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium',
                            resolved
                              ? 'bg-parchment text-ink-secondary'
                              : 'bg-success-soft text-success'
                          ].join(' ')}
                        >
                          {resolved ? '已回收' : '已埋下'}
                        </span>
                        <span className="min-w-0 flex-1">
                          {event.description}
                          <span className="ml-1.5 text-[11px] text-ink-muted">
                            （第 {event.chapterOrder ?? '?'} 章）
                          </span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            </div>
          )}
        </DrawerShell>
      )}
    </div>
  );
}

/** 编辑器保存五态微标胶囊（OPS C-01 ~ C-05 / UI-01 §2.2）。 */
function SaveStatusPill({
  status,
  lastSavedAt
}: {
  status: SaveStatus;
  lastSavedAt: Date | null;
}) {
  if (status === 'locked') {
    return (
      <span
        className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-locked-border bg-locked-soft px-2.5 py-0.5 text-[11px] font-medium text-locked"
        title="本章已定稿锁定，解除锁定后方可修改"
      >
        <Lock size={11} className="shrink-0" />
        <span>已定稿锁定</span>
      </span>
    );
  }
  if (status === 'saving') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-card px-2.5 py-0.5 text-[11px] font-medium text-ink-secondary">
        <Loader2 size={11} className="shrink-0 animate-spin text-accent" />
        <span>保存中…</span>
      </span>
    );
  }
  if (status === 'dirty') {
    return (
      <span
        className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-warn-border bg-warn-soft px-2.5 py-0.5 text-[11px] font-medium text-warn-ink"
        title="停止输入 2 秒后自动保存，也可按 Ctrl+S"
      >
        <span className="size-1.5 shrink-0 rounded-full bg-warn" />
        <span>未保存</span>
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span
        className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-danger-border bg-danger-soft px-2.5 py-0.5 text-[11px] font-medium text-danger-ink"
        title="保存失败 · 最新正文已暂存本机，恢复后点击「重试保存」"
      >
        <span className="size-1.5 shrink-0 rounded-full bg-danger" />
        <span>保存失败 · 已暂存本地</span>
      </span>
    );
  }
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-transparent bg-transparent px-2 py-0.5 text-[11px] font-medium text-ink-muted"
      title={lastSavedAt ? `上次保存于 ${formatClockTime(lastSavedAt, true)}` : '内容已保存'}
    >
      <span className="size-1.5 shrink-0 rounded-full bg-success" />
      <span>已保存</span>
    </span>
  );
}

/** 未配 API Key / 协议不兼容 / 功能开关关闭 / AI 异常标准错误恢复卡片（UI-03 §4.1 / OPS C-85）。 */
function ApiConfigErrorCard({
  error,
  onOpenSettings,
  onGoFeatureFlags,
  onRetry
}: {
  error: DrawerErrorState;
  onOpenSettings: () => void;
  onGoFeatureFlags?: () => void;
  onRetry?: () => void;
}) {
  if (error.kind === 'feature_disabled') {
    return (
      <div className="rounded-2xl border border-warn-border bg-warn-soft p-5 text-center">
        <SlidersHorizontal size={20} className="mx-auto text-warn" />
        <div className="mt-2 text-[13.5px] font-semibold text-warn-ink">该功能已在设置中被关闭</div>
        <p className="mt-1.5 text-xs leading-5 text-warn-ink">{error.message}</p>
        {onGoFeatureFlags && (
          <button
            type="button"
            onClick={onGoFeatureFlags}
            className="mt-4 inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-btn-primary px-4 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
          >
            <SlidersHorizontal size={12} />
            去功能开关
          </button>
        )}
      </div>
    );
  }

  if (error.kind === 'unconfigured') {
    return (
      <div className="rounded-2xl border border-accent-border bg-accent-soft/60 p-5 text-center">
        <span className="mx-auto grid size-10 place-items-center rounded-xl bg-card text-accent shadow-sm">
          <KeyRound size={18} />
        </span>
        <div className="mt-3 text-[14px] font-semibold text-ink">尚未配置模型 API Key</div>
        <p className="mt-1.5 text-xs leading-5 text-ink-secondary">
          配置后即可使用章节摘要、一致性检查与深度诊断功能。
        </p>
        <button
          type="button"
          onClick={onOpenSettings}
          className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
        >
          <KeyRound size={13} />
          立即配置模型与 API
        </button>
      </div>
    );
  }

  if (error.kind === 'unsupported') {
    return (
      <div className="rounded-2xl border border-warn-border bg-warn-soft p-5 text-center">
        <AlertTriangle size={20} className="mx-auto text-warn" />
        <div className="mt-2 text-[13.5px] font-semibold text-warn-ink">当前协议暂不支持此工具</div>
        <p className="mt-1.5 text-xs leading-5 text-warn-ink">{error.message}</p>
        <button
          type="button"
          onClick={onOpenSettings}
          className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-warn-border bg-card px-4 py-1.5 text-xs font-medium text-warn-ink transition hover:bg-sunken"
        >
          调整模型配置
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-danger-border bg-danger-soft p-4 text-center">
      <AlertCircle size={18} className="mx-auto text-danger" />
      <p className="mt-2 text-xs leading-5 text-danger-ink">{error.message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 inline-flex items-center gap-1 rounded-lg border border-danger-border bg-card px-3 py-1 text-xs font-medium text-danger-ink transition hover:bg-sunken"
        >
          <RefreshCw size={12} />
          重试
        </button>
      )}
    </div>
  );
}

function ToolPill({
  icon: Icon,
  label,
  disabled,
  onClick
}: {
  icon: typeof FileText;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[11.5px] font-medium text-ink-secondary transition hover:bg-track hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
    >
      <Icon size={12} />
      <span>{label}</span>
    </button>
  );
}

function DrawerShell({
  title,
  subtitle,
  onClose,
  headerExtra,
  children
}: {
  title: string;
  subtitle: string;
  onClose: () => void;
  headerExtra?: React.ReactNode;
  children: React.ReactNode;
}) {
  const titleId = useId();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const prevActiveRef = useRef<HTMLElement | null>(null);

  // T-02：抽屉接入全局 LIFO Escape 栈（Drawer 优先级 200），三层叠加时绝不被误关
  useModalEscape(true, onClose, { priority: ESCAPE_PRIORITY.DRAWER });

  useEffect(() => {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      prevActiveRef.current = document.activeElement;
    }
    closeButtonRef.current?.focus();

    return () => {
      const prev = prevActiveRef.current;
      if (prev && typeof prev.focus === 'function') {
        requestAnimationFrame(() => {
          try {
            if (document.contains(prev)) prev.focus();
          } catch {
            // noop
          }
        });
      }
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-[200] flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <button
        type="button"
        aria-label={`关闭${title}`}
        onClick={onClose}
        className="absolute inset-0 bg-black/30 backdrop-blur-[2px] dark:bg-black/60"
      />
      <aside className="relative flex h-full w-[min(92vw,480px)] flex-col border-l border-border bg-card shadow-[0_20px_50px_rgba(28,25,23,0.16)] dark:shadow-[0_24px_60px_rgba(0,0,0,0.55)]">
        <header className="flex items-center justify-between border-b border-border px-5 py-4">
          <div>
            <div className="text-[10px] font-medium uppercase tracking-[0.2em] text-ink-muted">
              {subtitle}
            </div>
            <h4 id={titleId} className="mt-0.5 text-[16px] font-semibold text-ink">
              {title}
            </h4>
          </div>
          <div className="flex items-center gap-2">
            {headerExtra}
            <button
              ref={closeButtonRef}
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="rounded-lg p-1.5 text-ink-muted transition hover:bg-parchment hover:text-ink"
            >
              <X size={16} />
            </button>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </aside>
    </div>
  );
}

function DrawerLoading({ text }: { text: string }) {
  return (
    <div className="mt-12 flex flex-col items-center justify-center gap-2 text-center text-xs text-ink-muted">
      <Loader2 size={22} className="animate-spin text-accent" />
      <p>{text}</p>
    </div>
  );
}

function DrawerEmpty({
  icon,
  text,
  sub
}: {
  icon: React.ReactNode;
  text: string;
  sub?: string;
}) {
  return (
    <div className="mt-12 flex flex-col items-center justify-center gap-2 text-center">
      {icon}
      <p className="text-sm text-ink-secondary">{text}</p>
      {sub && <p className="text-xs text-ink-muted">{sub}</p>}
    </div>
  );
}
