'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import {
  AlertCircle,
  AlertTriangle,
  Bookmark,
  ChevronDown,
  ClipboardCheck,
  Download,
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
  getReadableErrorMessage,
  isApiError,
  knowledgeQuery,
  listForeshadowing,
  runDiagnoseWorkflow,
  runFusionRevision,
  saveChapterContent,
  scanChapterDeAi,
  summarizeChapter,
  updateChapterStatus,
  verifyChapter,
  type ChapterSummary as ChapterSummaryDTO,
  type ConsistencyIssue,
  type DeAiScanResult,
  type DiagnoseResponse,
  type ForeshadowingTracking,
  type MaterialSearchResponse
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import { useConfirm } from '@/components/ui/confirm-dialog';
import type { ChapterSummary, MemorySyncStatus, RevisionRecordSummary } from '@/types/workspace';

type ChapterStatus = ChapterSummary['status'];
type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error' | 'locked';
type AiFeature = 'summary' | 'consistency' | 'qa' | 'diagnose' | 'fusion';
type DrawerErrorState = {
  kind: 'unconfigured' | 'unsupported' | 'error';
  message: string;
};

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

/** 判断打开章节时是否应弹出本地草稿恢复横幅（locked 章节不弹出）。 */
export function shouldOfferDraftRecovery(
  draft: LocalChapterDraft | null,
  serverContent: string,
  serverUpdatedAt?: string,
  isLocked?: boolean
): boolean {
  if (!draft || isLocked) return false;
  const normalizedServer = (serverContent || '').replace(/\r\n?/g, '\n');
  const normalizedDraft = draft.content.replace(/\r\n?/g, '\n');
  if (normalizedDraft === normalizedServer) return false;
  if (draft.savedFailed) return true;
  if (!serverUpdatedAt) return true;
  const draftMs = Date.parse(draft.updatedAt);
  const serverMs = Date.parse(serverUpdatedAt);
  if (Number.isNaN(draftMs) || Number.isNaN(serverMs)) return true;
  return draftMs > serverMs;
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

  const chapterContent = (activeChapter?.content ?? '').replace(/\r\n?/g, '\n');

  const [revisionPreview, setRevisionPreview] = useState('');
  const [fusion, setFusion] = useState<MaterialSearchResponse | null>(null);
  const [, setDiagnosis] = useState<DiagnoseResponse | null>(null);
  const [deAiScan, setDeAiScan] = useState<DeAiScanResult | null>(null);
  const [scanningDeAi, setScanningDeAi] = useState(false);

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
      })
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

  // 切章 / 空章强制同步内容，彻底消灭“有字章切空章残留上章正文”
  useEffect(() => {
    if (!editor) return;
    const nextChapterId = activeChapter?.id ?? null;
    const chapterChanged = nextChapterId !== loadedChapterIdRef.current;

    if (!activeChapter) {
      clearPendingTimers();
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
      lastDispatchedSelectionRef.current = '';

      isHydratingEditorRef.current = true;
      editor.commands.setContent(textToHtml(chapterContent), false);
      isHydratingEditorRef.current = false;

      loadedChapterIdRef.current = activeChapter.id;
      lastSyncedContentRef.current = chapterContent;
      setWordCount(chapterContent.length);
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
      setConsistencyLoading(false);
      setQaLoading(false);
      setForeshadowingLoading(false);

      // 检测是否存在未同步本地草稿（locked 章节不弹出恢复条）
      const draft = readLocalDraft(context.projectId, activeChapter.id);
      if (
        shouldOfferDraftRecovery(
          draft,
          chapterContent,
          activeChapter.updatedAt,
          activeChapter.status === 'locked'
        )
      ) {
        setPendingLocalDraft(draft);
      } else {
        if (draft && draft.content.replace(/\r\n?/g, '\n') === chapterContent) {
          removeLocalDraft(context.projectId, activeChapter.id);
        }
        setPendingLocalDraft(null);
      }
      return;
    }

    // 同一章节：若服务端内容在非脏态下发生变化（例如 AI 搭档写回），同步到编辑器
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
    if (!isDirtyRef.current && chapterContent !== lastSyncedContentRef.current) {
      isHydratingEditorRef.current = true;
      editor.commands.setContent(textToHtml(chapterContent), false);
      isHydratingEditorRef.current = false;
      lastSyncedContentRef.current = chapterContent;
      setWordCount(chapterContent.length);
    }
  }, [
    activeChapter,
    chapterContent,
    chapterStatus,
    clearPendingTimers,
    context.projectId,
    editor,
    markDirtyState,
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

  // 组件卸载清理所有防抖计时器与离开守卫
  useEffect(() => {
    return () => {
      clearPendingTimers();
      if (selectionTimerRef.current) clearTimeout(selectionTimerRef.current);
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
      showToast(readable, { type: 'error' });
      return { kind: 'error', message: readable };
    },
    [requestOpenLlmSettings, showToast]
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

  // 导出下拉菜单点击外部或 Esc 关闭
  useEffect(() => {
    if (!exportMenuOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as Node)) {
        setExportMenuOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setExportMenuOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [exportMenuOpen]);

  const chapterRevisions = useMemo<RevisionRecordSummary[]>(() => {
    if (!workspace?.revisions || !activeChapter?.id) return [];
    return workspace.revisions
      .filter((revision) => revision.chapterId === activeChapter.id)
      .slice()
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  }, [workspace?.revisions, activeChapter?.id]);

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

  async function handleExportChapter(format: 'txt' | 'md') {
    if (!activeChapter || !context.projectId || exportingChapter) return;
    setExportMenuOpen(false);
    setExportingChapter(true);
    try {
      const currentPlain = getEditorPlainText(editor);
      if (isDirtyRef.current && !isLocked) {
        const savedOk = await persistChapter('flush');
        if (!savedOk) {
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

  async function runDiagnose() {
    if (!sourceForAction) return null;
    setIsToolsDrawerOpen(true);
    setIsBusy(true);
    setToolsError(null);
    setRevisionPreview('正在诊断段落问题…');
    try {
      const result = await runDiagnoseWorkflow(
        sourceForAction,
        context.selectedParagraphIds,
        '降低AI味，增强冲击',
        context
      );
      applyWorkspace(result.workspace);
      setDiagnosis(result.diagnosis);
      const first = result.diagnosis.paragraphs[0];
      if (first) {
        setRevisionPreview(
          [
            '诊断结果：' + first.problems.join('、'),
            '素材需求：' + first.needCategories.join('、'),
            '检索关键词：' + first.materialQuery,
            '修订目标：' + first.rewriteGoal
          ].join('\n')
        );
      } else {
        setRevisionPreview('已完成诊断，未发现明显段落问题。');
      }
      return result.diagnosis;
    } catch (error) {
      const errState = handleAiError(error, 'diagnose');
      setToolsError(errState);
      setRevisionPreview('');
      return null;
    } finally {
      setIsBusy(false);
    }
  }

  async function runFusion() {
    if (!sourceForAction) return;
    if (isLocked) {
      emitLocalEvent('chapter_lock_blocked', { source: 'editor_ui', action: 'ai_write' });
      showToast('本章已定稿锁定，为保护定稿已阻止修改', { type: 'warning' });
      return;
    }
    setIsToolsDrawerOpen(true);
    setIsBusy(true);
    setToolsError(null);
    setRevisionPreview('正在执行：诊断 → 素材检索 → 融合修订…');
    try {
      const result = await runFusionRevision(
        sourceForAction,
        context.selectedParagraphIds,
        '降低AI味，融合素材修订，让文字更有吸引力',
        context.activeMaterialLibraryIds,
        context
      );
      applyWorkspace(result.workspace);
      setDiagnosis(result.diagnosis);
      setFusion(result.materialResult);
      setRevisionPreview(
        [
          '修订结果：',
          result.revision.revisedText,
          '',
          '改动说明：',
          ...result.revision.changeSummary.map((item) => '· ' + item),
          '',
          '参考素材：' + result.materialResult.hits.length + ' 条',
          ...result.materialResult.fusionHints.slice(0, 4).map((item) => '· ' + item)
        ].join('\n')
      );
    } catch (error) {
      const errState = handleAiError(error, 'fusion');
      setToolsError(errState);
      setRevisionPreview('');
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
              className="inline-flex items-center gap-1.5 rounded-xl bg-ink px-4 py-2 text-xs font-medium text-white transition hover:bg-[#292524] disabled:cursor-not-allowed disabled:opacity-45"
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
              className="inline-flex items-center gap-1.5 rounded-xl border border-accent-border bg-accent-soft px-4 py-2 text-xs font-medium text-accent transition hover:bg-[#F3DFD3] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Sparkles size={13} />
              让 AI 试写开篇一场戏
            </button>
          </div>
        </div>
      </div>
    );
  }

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

            <span className="whitespace-nowrap px-1.5 text-[11px] font-medium text-ink-muted">
              {wordCount.toLocaleString()} 字
            </span>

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
                  ? 'bg-ink text-white hover:bg-[#292524]'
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
              label="诊断融合"
              onClick={() => setIsToolsDrawerOpen(true)}
            />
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
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-accent-border bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-[#F3DFD3] disabled:cursor-not-allowed disabled:opacity-45"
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
                className="whitespace-nowrap rounded-lg bg-ink px-3 py-1 text-xs font-medium text-white transition hover:bg-[#292524]"
              >
                恢复草稿
              </button>
            </div>
          </div>
        )}

        {/* 划词上下文浮条：仅选中文本时柔和出现 */}
        {selectedText && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-accent-border bg-accent-soft px-3.5 py-2 text-xs">
            <span className="font-medium text-warn-ink">已选 {selectedText.length} 字</span>
            <button
              type="button"
              disabled={isLocked}
              title={isLocked ? '本章已定稿锁定，请先解锁后再修改' : '让 AI 搭档精修选中段落'}
              onClick={() => {
                if (isLocked) {
                  emitLocalEvent('chapter_lock_blocked', {
                    source: 'editor_ui',
                    action: 'ai_write'
                  });
                  return;
                }
                sendPromptToAgent(
                  `请针对我在《${activeChapter.title}》选中的这段内容做结构与节奏精修，保留原有伏笔与人物性格：\n\n${selectedText}`,
                  true
                );
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-ink px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-[#292524] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <WandSparkles size={11} />
              搭档精修
            </button>
            <button
              type="button"
              disabled={isLocked}
              title={isLocked ? '本章已定稿锁定，请先解锁后再修改' : '按风格包去 AI 味润色'}
              onClick={() => {
                if (isLocked) {
                  emitLocalEvent('chapter_lock_blocked', {
                    source: 'editor_ui',
                    action: 'ai_write'
                  });
                  return;
                }
                sendPromptToAgent(
                  `请读取去AI味规范并检索素材库，帮我把《${activeChapter.title}》里选中的这段文字去AI味润色并保存修订记录：\n\n${selectedText}`,
                  true
                );
              }}
              className="rounded-lg border border-accent-border bg-card px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-paper disabled:cursor-not-allowed disabled:opacity-45"
            >
              去 AI 味
            </button>
            <button
              type="button"
              onClick={() => void runDiagnose()}
              disabled={isBusy}
              title={isBusy ? '正在处理中…' : '只读诊断所选段落问题'}
              className="rounded-lg border border-border bg-card px-2.5 py-1 text-[11px] text-ink-secondary transition hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
            >
              诊断
            </button>
            <button
              type="button"
              onClick={() => void runFusion()}
              disabled={isBusy || isLocked}
              title={isLocked ? '本章已定稿锁定，请先解锁后再修改' : '检索素材并生成融合修订'}
              className="rounded-lg border border-border bg-card px-2.5 py-1 text-[11px] text-ink-secondary transition hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
            >
              一键融合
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

        {/* 沉浸式纯白纸面正文编辑器（locked 时切柔和紫边只读纸面，仍可选中复制） */}
        <article
          className={[
            'rounded-2xl border px-8 py-8 shadow-[0_1px_4px_rgba(28,25,23,0.03)] transition-colors sm:px-12 sm:py-10',
            isLocked ? 'border-locked-border/70 bg-paper/80' : 'border-border bg-card'
          ].join(' ')}
        >
          <EditorContent editor={editor} />
        </article>
      </div>

      {/* 诊断与融合修订抽屉（含 0-Token 风格与 AI 味体检） */}
      {isToolsDrawerOpen && (
        <DrawerShell
          title="体检与素材融合"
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
                    毫秒级本地扫描 · 查套话、节奏偏差与 10 字防抄袭重叠
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void runDeAiScan()}
                  disabled={scanningDeAi}
                  title={scanningDeAi ? '正在扫描正文…' : '立即执行本地 0-Token 体检'}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-ink px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#292524] disabled:cursor-not-allowed disabled:opacity-45"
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
                          'mt-0.5 text-lg font-semibold',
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
                      <div className="mt-0.5 text-lg font-semibold text-ink">
                        {deAiScan.styleMatchScore !== null ? deAiScan.styleMatchScore : '未绑定'}
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-card p-2.5 text-center">
                      <div className="text-[11px] text-ink-muted">防抄袭护栏</div>
                      <div
                        className={[
                          'mt-0.5 pt-1.5 text-xs font-semibold',
                          deAiScan.plagiarismRisk === 'high'
                            ? 'text-danger'
                            : deAiScan.plagiarismRisk === 'low'
                              ? 'text-warn'
                              : 'text-success'
                        ].join(' ')}
                      >
                        {deAiScan.plagiarismRisk === 'high'
                          ? '高重叠'
                          : deAiScan.plagiarismRisk === 'low'
                            ? '有重叠'
                            : '安全'}
                      </div>
                    </div>
                  </div>

                  {deAiScan.boundProfileName && (
                    <div className="text-[11px] text-ink-secondary">
                      对照风格包：
                      <span className="font-medium text-accent">{deAiScan.boundProfileName}</span>
                    </div>
                  )}

                  {deAiScan.aiHits.length > 0 && (
                    <div className="rounded-xl border border-warn-border bg-warn-soft p-3 text-xs">
                      <div className="mb-1.5 font-semibold text-warn-ink">命中的高频 AI 套话</div>
                      <div className="flex flex-wrap gap-1.5">
                        {deAiScan.aiHits.slice(0, 8).map((h) => (
                          <span
                            key={h.pattern}
                            className="rounded-full border border-warn-border bg-card px-2 py-0.5 text-[11px] text-warn-ink"
                          >
                            {h.pattern} ×{h.count}
                          </span>
                        ))}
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
                          className="space-y-2 rounded-xl border border-accent-border bg-card p-3 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-warn-ink">第 {hp.index} 段</span>
                            <button
                              type="button"
                              disabled={isLocked}
                              title={
                                isLocked
                                  ? '本章已定稿锁定，请先解锁后再修改'
                                  : '让 AI 搭档仅微创重写此段'
                              }
                              onClick={() => {
                                if (isLocked) return;
                                setIsToolsDrawerOpen(false);
                                sendPromptToAgent(
                                  `请只针对《${activeChapter.title}》第 ${hp.index} 段做微创去 AI 味重写（保留其他段落一字不动）。\n\n问题诊断：${hp.reasons.join('；')}\n\n原段内容：\n${hp.text}\n\n要求：贴合本书绑定风格包的节奏，去掉套话，用具体动作/感官/对白替代直白情绪说明，禁止照抄参考范例原句。`,
                                  true
                                );
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-[#F3DFD3] disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              <WandSparkles size={10} />
                              让搭档微创重写此段
                            </button>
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

            <div className="space-y-3 border-t border-border pt-4">
              <div className="text-[12px] font-semibold text-ink-secondary">
                {selectedText ? `选区分析（${selectedText.length} 字）` : '整章深度诊断与素材融合'}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void runDiagnose()}
                  disabled={!sourceForAction || isBusy}
                  title={!sourceForAction ? '当前章节正文为空，无法诊断' : '执行 AI 段落诊断'}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-border-strong bg-card px-3 py-2 text-xs font-medium text-ink transition hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <ClipboardCheck size={14} />
                  诊断问题
                </button>
                <button
                  type="button"
                  onClick={() => void runFusion()}
                  disabled={!sourceForAction || isBusy || isLocked}
                  title={
                    isLocked
                      ? '本章已定稿锁定，请先解锁后再修改'
                      : !sourceForAction
                        ? '当前章节正文为空，无法融合修订'
                        : '检索素材库并执行融合修订'
                  }
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-ink px-3 py-2 text-xs font-medium text-white transition hover:bg-[#292524] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <WandSparkles size={14} />
                  一键融合
                </button>
              </div>
            </div>

            {toolsError ? (
              <ApiConfigErrorCard
                error={toolsError}
                onOpenSettings={requestOpenLlmSettings}
                onRetry={() => void runDiagnose()}
              />
            ) : (
              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-ink-secondary">
                  <span>诊断 / 修订结果</span>
                  <span className="text-[11px] font-normal text-ink-muted">
                    {fusion ? `${fusion.hits.length} 条参考素材` : '未检索'}
                  </span>
                </div>
                <pre className="min-h-48 whitespace-pre-wrap rounded-xl border border-border bg-paper p-3.5 text-[13px] leading-6 text-ink">
                  {revisionPreview || '点击上方「诊断问题」或「一键融合」即可查看结果。'}
                </pre>
              </div>
            )}

            <div>
              <div className="mb-2 text-xs font-medium text-ink-secondary">最近修订</div>
              <div className="space-y-2">
                {(workspace?.revisions ?? []).slice(0, 3).map((revision) => (
                  <div
                    key={revision.id}
                    className="rounded-xl border border-border bg-paper p-3 text-xs leading-5 text-ink-secondary"
                  >
                    <div className="font-mono text-[11px] text-accent">{revision.id}</div>
                    <p className="mt-1 line-clamp-3 text-ink">{revision.revisedText}</p>
                  </div>
                ))}
                {!workspace?.revisions?.length && (
                  <div className="rounded-xl border border-dashed border-border-strong p-3 text-xs text-ink-muted">
                    暂无修订版本。
                  </div>
                )}
              </div>
            </div>
          </div>
        </DrawerShell>
      )}

      {/* 历史版本抽屉 */}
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
              sub="执行融合或让搭档润色后会自动记录"
            />
          ) : (
            <ul className="space-y-2.5">
              {chapterRevisions.map((revision) => {
                const expanded = expandedRevisionId === revision.id;
                return (
                  <li key={revision.id} className="rounded-xl border border-border bg-card">
                    <button
                      type="button"
                      onClick={() => setExpandedRevisionId(expanded ? null : revision.id)}
                      className="flex w-full items-start gap-3 px-4 py-3 text-left"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-[11px] text-ink-muted">
                          <span>{formatRelativeTime(revision.createdAt)}</span>
                          <span>·</span>
                          <span className="truncate font-mono text-accent">{revision.id}</span>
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
                        <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border bg-card p-3 text-xs leading-6 text-ink">
                          {revision.revisedText}
                        </pre>
                        <button
                          type="button"
                          disabled={isLocked}
                          title={
                            isLocked
                              ? '本章已定稿锁定，请先解锁后再恢复历史版本'
                              : '将该版本正文填入当前编辑器'
                          }
                          onClick={() => void restoreRevision(revision.revisedText)}
                          className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#292524] disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <WandSparkles size={12} />
                          恢复此版本
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </DrawerShell>
      )}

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
                className="inline-flex items-center gap-1 rounded-lg border border-accent-border bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent transition hover:bg-[#F3DFD3] disabled:cursor-not-allowed disabled:opacity-45"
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
                className="shrink-0 rounded-md border border-danger-border bg-card px-2 py-0.5 text-[11px] font-medium text-danger-ink hover:bg-white disabled:opacity-45"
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
                className="shrink-0 rounded-md border border-warn-border bg-card px-2 py-0.5 text-[11px] font-medium text-warn-ink hover:bg-white"
              >
                去配置 API
              </button>
            </div>
          )}

          {summaryError && !summaryData ? (
            <ApiConfigErrorCard
              error={summaryError}
              onOpenSettings={requestOpenLlmSettings}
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
                className="inline-flex items-center gap-1.5 rounded-xl bg-ink px-4 py-1.5 text-xs font-medium text-white transition hover:bg-[#292524] disabled:cursor-not-allowed disabled:opacity-45"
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
                className="inline-flex items-center gap-1 rounded-lg border border-accent-border bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent transition hover:bg-[#F3DFD3] disabled:cursor-not-allowed disabled:opacity-45"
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
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-ink px-3 py-2 text-xs font-medium text-white transition hover:bg-[#292524] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {qaLoading ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                  提问
                </button>
              </div>
              {qaError ? (
                <ApiConfigErrorCard
                  error={qaError}
                  onOpenSettings={requestOpenLlmSettings}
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

/** 未配 API Key / 协议不兼容 / AI 异常标准错误恢复卡片（UI-03 §4.1）。 */
function ApiConfigErrorCard({
  error,
  onOpenSettings,
  onRetry
}: {
  error: DrawerErrorState;
  onOpenSettings: () => void;
  onRetry?: () => void;
}) {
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
          className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-ink px-4 py-2 text-xs font-medium text-white transition hover:bg-[#292524]"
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
          className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-warn-border bg-card px-4 py-1.5 text-xs font-medium text-warn-ink transition hover:bg-white"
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
          className="mt-3 inline-flex items-center gap-1 rounded-lg border border-danger-border bg-card px-3 py-1 text-xs font-medium text-danger-ink transition hover:bg-white"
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

  useEffect(() => {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      prevActiveRef.current = document.activeElement;
    }
    closeButtonRef.current?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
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
  }, [onClose]);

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
        className="absolute inset-0 bg-ink/25 backdrop-blur-[2px]"
      />
      <aside className="relative flex h-full w-[min(92vw,480px)] flex-col border-l border-border bg-card shadow-[0_20px_50px_rgba(28,25,23,0.16)]">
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
