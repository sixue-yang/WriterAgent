'use client';

import { usePathname, useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BarChart3,
  BookOpen,
  ChevronDown,
  Columns2,
  Database,
  Download,
  FileText,
  GitBranch,
  Home,
  KeyRound,
  Layers3,
  Loader2,
  Lock,
  MessageSquare,
  MoreHorizontal,
  Network,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  Trash2,
  WandSparkles,
  X
} from 'lucide-react';
import { AssetTree } from '@/components/asset-hierarchy/AssetTree';
import { AssetsOverview } from '@/components/asset-hierarchy/AssetsOverview';
import { BookOutlineEditor } from '@/components/asset-hierarchy/BookOutlineEditor';
import { CharacterEditDrawer } from '@/components/asset-hierarchy/CharacterEditDrawer';
import { ForeshadowBoard } from '@/components/asset-hierarchy/ForeshadowBoard';
import { LoreEntriesPanel } from '@/components/asset-hierarchy/LoreEntriesPanel';
import { TimelinePanel } from '@/components/asset-hierarchy/TimelinePanel';
import { VolumeOutlineEditor } from '@/components/asset-hierarchy/VolumeOutlineEditor';
import {
  ChapterTreeByVolume,
  formatChapterDisplayTitle,
  resolveDefaultVolumeIdForNewChapter
} from '@/components/chapter-tree/ChapterTreeByVolume';
import { CharacterStatePanel } from '@/components/chapter-tree/CharacterStatePanel';
import { ContextChatPanel } from '@/components/chat/ContextChatPanel';
import { ProjectDashboard } from '@/components/dashboard/ProjectDashboard';
import { ChapterEditorClient, clearLocalDraftOnLock } from '@/components/editor/ChapterEditorClient';
import { ExportModal } from '@/components/export/ExportModal';
import { RelationsGraphPanel } from '@/components/relations/RelationsGraphPanel';
import { WorkbenchMain } from '@/components/workbench/WorkbenchMain';
import {
  createChapter,
  createProject,
  createVolume,
  deleteChapter,
  deleteProject,
  emitLocalEvent,
  getApiHealth,
  getReadableErrorMessage,
  isApiError,
  listVolumes,
  reorderChapters,
  saveChapterContent,
  seedDemoProject,
  updateChapterStatus
} from '@/lib/api/writer-agent-api';
import { ESCAPE_PRIORITY, useModalEscape } from '@/lib/modal-escape-stack';
import { useWorkspaceStore, type StudioLayout } from '@/stores/workspace-store';
import type {
  ActivePanel,
  AssetSelection,
  ChapterSummary,
  Volume,
  WorkbenchTab
} from '@/types/workspace';
import { useToast } from '@/components/ui/toast';
import { useConfirmDanger } from '@/components/ui/confirm-dialog';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { ModelApiSettingsModal } from '@/components/settings/ModelApiSettingsPanel';

export type ServiceHealthState = 'checking' | 'online' | 'offline';
export const NARROW_VIEWPORT_MAX_WIDTH = 1024;

export function isNarrowViewportWidth(width: number): boolean {
  return width <= NARROW_VIEWPORT_MAX_WIDTH;
}

export function deriveHealthDisplay(
  health: ServiceHealthState,
  isWorkspaceLoading: boolean
): { tone: 'success' | 'warn' | 'danger'; label: string } {
  if (health === 'offline') {
    return { tone: 'danger', label: '后端未连接' };
  }
  if (isWorkspaceLoading) {
    return { tone: 'warn', label: '正在同步工作区…' };
  }
  if (health === 'checking') {
    return { tone: 'warn', label: '正在检测服务…' };
  }
  return { tone: 'success', label: '服务在线' };
}

export function shouldHydrateProject(
  currentWorkspaceProjectId: string | undefined,
  targetProjectId: string,
  inFlightProjectId: string | null
): boolean {
  const key = targetProjectId || '__default__';
  if (inFlightProjectId === key) return false;
  if (targetProjectId) {
    return currentWorkspaceProjectId !== targetProjectId;
  }
  return !currentWorkspaceProjectId;
}

export function isChapterDeleteDisabled(status: ChapterSummary['status']): boolean {
  return status === 'locked';
}

type AppShellProps = {
  children?: ReactNode;
  projectId?: string;
  chapterId?: string;
};

type TopNavKey = 'dashboard' | 'settings_assets' | 'editor' | 'materials';
type KeepAlivePanelKey = 'dashboard' | 'settings_assets' | 'editor';

const LAYOUT_OPTIONS: Array<{ key: StudioLayout; label: string; icon: typeof Columns2 }> = [
  { key: 'split', label: '双栏', icon: Columns2 },
  { key: 'chat', label: '对话', icon: MessageSquare },
  { key: 'canvas', label: '画布', icon: PanelRight }
];

const GENRE_PRESETS = ['都市悬疑', '玄幻修仙', '科幻末世', '历史权谋', '现实情感', '轻小说'];

const SPLIT_WIDTH_KEY = 'writeragent.splitChatWidth';
const SPLIT_WIDTH_DEFAULT = 430;
const SPLIT_WIDTH_MIN = 360;
const HEALTH_POLL_MS = 30_000;

const statusText = {
  draft: '草稿',
  reviewing: '审阅中',
  revised: '已修订',
  locked: '已锁定'
} as const;

type ChapterStatus = ChapterSummary['status'];
const STATUS_OPTIONS: ReadonlyArray<ChapterStatus> = ['draft', 'reviewing', 'revised', 'locked'];

const statusDotClass: Record<ChapterStatus, string> = {
  draft: 'bg-ink-muted',
  reviewing: 'bg-warn',
  revised: 'bg-success',
  locked: 'bg-locked'
};

export function AppShell({ children, projectId, chapterId }: AppShellProps) {
  const {
    applyWorkspace,
    assetVersion,
    canvasFocus,
    confirmLeaveIfDirty,
    context,
    workspace,
    isWorkspaceLoading,
    workspaceError,
    hydrateWorkspace,
    openLlmSettingsModalTrigger,
    persistContext,
    setActivePanel,
    setChapter,
    setProject,
    studioLayout,
    setStudioLayout,
    narrowDrawer,
    setNarrowDrawer,
    loadFeatureFlags,
    sendPromptToAgent,
    updateChapterInWorkspace
  } = useWorkspaceStore();

  const router = useRouter();
  const pathname = usePathname() ?? '';
  const routeProjectId = projectId ?? context.projectId;
  const { show } = useToast();
  const confirmDanger = useConfirmDanger();

  const [isCreatingChapter, setIsCreatingChapter] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [newBookOpen, setNewBookOpen] = useState(false);
  const [newBookName, setNewBookName] = useState('');
  const [newBookGenre, setNewBookGenre] = useState('');
  const [newBookCore, setNewBookCore] = useState('');
  const [busyProjectAction, setBusyProjectAction] = useState<string | null>(null);
  const [selection, setSelection] = useState<AssetSelection | null>(null);
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [chatWidth, setChatWidth] = useState(SPLIT_WIDTH_DEFAULT);
  const [isResizing, setIsResizing] = useState(false);
  const [workbenchTab, setWorkbenchTab] = useState<WorkbenchTab | undefined>(undefined);
  const [statusMenuOpenFor, setStatusMenuOpenFor] = useState<string | null>(null);
  const [chapterTreeOpen, setChapterTreeOpen] = useState(false);
  const [assetTreeOpen, setAssetTreeOpen] = useState(true);
  const [isNarrowViewport, setIsNarrowViewport] = useState(false);
  const [seedingDemo, setSeedingDemo] = useState(false);
  const [healthState, setHealthState] = useState<ServiceHealthState>('checking');
  const [visitedPanels, setVisitedPanels] = useState<Record<KeepAlivePanelKey, boolean>>({
    dashboard: true,
    settings_assets: false,
    editor: false
  });

  const inFlightHydrateRef = useRef<string | null>(null);
  const lastLlmTriggerRef = useRef(openLlmSettingsModalTrigger);

  const project = workspace?.project;
  const projects = workspace?.projects ?? [];
  const chapters = workspace?.chapters ?? [];
  const activeProjectId = projectId ?? project?.id ?? routeProjectId;
  const activeChapterId =
    context.chapterId ?? workspace?.activeChapter?.id ?? chapterId ?? chapters[0]?.id;

  const isMaterialsRoute = pathname === '/import-board';
  const isRevisionsRoute = pathname.endsWith('/revisions');
  const isSettingsRoute = pathname.endsWith('/settings');
  const isStandaloneSubpage = isMaterialsRoute || isRevisionsRoute || isSettingsRoute;

  const activePanel = context.activePanel;
  const activeKeepAlivePanel: KeepAlivePanelKey =
    activePanel === 'dashboard'
      ? 'dashboard'
      : activePanel === 'editor'
        ? 'editor'
        : 'settings_assets';

  useEffect(() => {
    void loadFeatureFlags();
  }, [loadFeatureFlags]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncNarrow = () => {
      const narrow = isNarrowViewportWidth(window.innerWidth);
      setIsNarrowViewport(narrow);
      if (!narrow) {
        setNarrowDrawer('none');
      }
    };
    syncNarrow();
    window.addEventListener('resize', syncNarrow);
    return () => window.removeEventListener('resize', syncNarrow);
  }, [setNarrowDrawer]);

  useModalEscape(isNarrowViewport && narrowDrawer !== 'none', () => setNarrowDrawer('none'), {
    id: 'app-shell-narrow-drawer',
    priority: ESCAPE_PRIORITY.DRAWER
  });

  // 订阅全局 requestOpenLlmSettings() 触发器（WT-3 / WT-4 Toast Action 与抽屉错误卡片共用）
  useEffect(() => {
    if (openLlmSettingsModalTrigger > lastLlmTriggerRef.current) {
      lastLlmTriggerRef.current = openLlmSettingsModalTrigger;
      setApiModalOpen(true);
    }
  }, [openLlmSettingsModalTrigger]);

  // 记录已访问的画布面板，实现无卸载保活；切换项目时重置保活集合
  useEffect(() => {
    setVisitedPanels({
      dashboard: activeKeepAlivePanel === 'dashboard',
      settings_assets: activeKeepAlivePanel === 'settings_assets',
      editor: activeKeepAlivePanel === 'editor'
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId]);

  useEffect(() => {
    if (isStandaloneSubpage) return;
    setVisitedPanels((prev) =>
      prev[activeKeepAlivePanel] ? prev : { ...prev, [activeKeepAlivePanel]: true }
    );
  }, [activeKeepAlivePanel, isStandaloneSubpage]);

  // 真实后端健康状态检测
  const checkHealth = useCallback(async (silent = false) => {
    if (!silent) {
      setHealthState((prev) => (prev === 'online' ? prev : 'checking'));
    }
    try {
      const res = await getApiHealth();
      setHealthState(res?.status ? 'online' : 'offline');
    } catch {
      setHealthState('offline');
    }
  }, []);

  useEffect(() => {
    void checkHealth();
    const timer = window.setInterval(() => {
      void checkHealth(true);
    }, HEALTH_POLL_MS);
    const onFocus = () => void checkHealth(true);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [checkHealth]);

  useEffect(() => {
    if (moreMenuOpen) {
      void checkHealth(true);
    }
  }, [moreMenuOpen, checkHealth]);

  useEffect(() => {
    if (project?.name) {
      document.title = `《${project.name}》 · WriterAgent`;
    } else {
      document.title = 'WriterAgent · 小说共创工作台';
    }
  }, [project?.name]);

  useEffect(() => {
    if (studioLayout === 'canvas') {
      setChapterTreeOpen(true);
    } else if (studioLayout === 'split') {
      setChapterTreeOpen(false);
    }
  }, [studioLayout]);

  const refreshVolumes = useCallback(async (targetPid: string) => {
    if (!targetPid) {
      setVolumes([]);
      return;
    }
    try {
      setVolumes(await listVolumes(targetPid));
    } catch {
      setVolumes([]);
    }
  }, []);

  useEffect(() => {
    if (activeProjectId) {
      void refreshVolumes(activeProjectId);
    }
  }, [activeProjectId, assetVersion, refreshVolumes]);

  async function guardAndRun(action: () => void | Promise<void>) {
    const allowed = await confirmLeaveIfDirty();
    if (!allowed) return;
    await action();
  }

  async function handleNavigateHref(href: string) {
    await guardAndRun(() => {
      setProjectMenuOpen(false);
      setMoreMenuOpen(false);
      router.push(href);
    });
  }

  async function handleSwitchProject(pid: string) {
    setProjectMenuOpen(false);
    if (pid === activeProjectId) return;
    await guardAndRun(() => {
      setSelection(null);
      setWorkbenchTab(undefined);
      router.push(`/projects/${pid}`);
    });
  }

  function handleOpenNewBookModal() {
    setProjectMenuOpen(false);
    setNewBookName('');
    setNewBookGenre('');
    setNewBookCore('');
    setNewBookOpen(true);
  }

  async function handleSeedDemoFromMenu() {
    if (seedingDemo) return;
    const allowed = await confirmLeaveIfDirty();
    if (!allowed) return;
    setProjectMenuOpen(false);
    setSeedingDemo(true);
    try {
      const ws = await seedDemoProject();
      emitLocalEvent('demo_project_seeded', {
        ok: true,
        existing_project_count: projects.length
      });
      applyWorkspace(ws);
      show('已加载《雾港回声（体验版）》，现在可以直接体验体检与 Diff 精修', {
        type: 'success'
      });
      router.push(`/projects/${ws.project.id}`);
    } catch (err) {
      emitLocalEvent('demo_project_seeded', {
        ok: false,
        existing_project_count: projects.length
      });
      show(getReadableErrorMessage(err), { type: 'error' });
    } finally {
      setSeedingDemo(false);
    }
  }

  async function handleSubmitNewBook(e: FormEvent) {
    e.preventDefault();
    const trimmed = newBookName.trim();
    if (!trimmed) {
      show('请先输入书名', { type: 'warning' });
      return;
    }
    if (busyProjectAction) return;
    const allowed = await confirmLeaveIfDirty();
    if (!allowed) return;
    setBusyProjectAction('create');
    setSelection(null);
    setWorkbenchTab(undefined);
    try {
      const ws = await createProject({
        name: trimmed,
        genre: newBookGenre.trim(),
        storyCore: newBookCore.trim()
      });
      setNewBookOpen(false);
      applyWorkspace(ws);
      show(`已新建《${ws.project.name}》`, { type: 'success' });
      router.push(`/projects/${ws.project.id}`);
    } catch (err) {
      show(getReadableErrorMessage(err), { type: 'error' });
    } finally {
      setBusyProjectAction(null);
    }
  }

  async function handleDeleteProject(pid: string, pname: string) {
    if (busyProjectAction) return;
    const ok = await confirmDanger(
      `删除《${pname}》？`,
      '这本书的所有资产、章节和聊天记录都会永久丢失，无法撤销。',
      '永久删除'
    );
    if (!ok) return;
    setBusyProjectAction('delete-' + pid);
    try {
      await deleteProject(pid);
      const remaining =
        useWorkspaceStore.getState().workspace?.projects?.filter((p) => p.id !== pid) ?? [];
      if (pid === activeProjectId) {
        setSelection(null);
        setWorkbenchTab(undefined);
        if (remaining.length) {
          setProject(remaining[0].id);
          router.push(`/projects/${remaining[0].id}`);
        } else {
          useWorkspaceStore.setState({ workspace: undefined });
          router.push('/');
        }
      } else if (activeProjectId) {
        await hydrateWorkspace(activeProjectId);
      }
      show(`已删除《${pname}》`, { type: 'success' });
    } catch (err) {
      show(getReadableErrorMessage(err), { type: 'error' });
    } finally {
      setBusyProjectAction(null);
    }
  }

  async function handleCreateChapter() {
    if (isCreatingChapter || !activeProjectId) return;
    const allowed = await confirmLeaveIfDirty();
    if (!allowed) return;
    setIsCreatingChapter(true);
    try {
      const order = chapters.reduce((max, c) => Math.max(max, c.chapterOrder), 0) + 1;
      const defaultVolumeId = resolveDefaultVolumeIdForNewChapter(chapters, activeChapterId);
      const chapter = await createChapter(activeProjectId, {
        title: `第${order}章`,
        chapterOrder: order,
        ...(defaultVolumeId ? { volumeId: defaultVolumeId } : {})
      });
      await hydrateWorkspace(activeProjectId);
      setChapter(chapter.id);
      setWorkbenchTab('body');
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setIsCreatingChapter(false);
    }
  }

  async function handleMoveChapterToVolume(chId: string, volumeId: string | null) {
    if (!activeProjectId) return;
    try {
      const updated = await saveChapterContent(activeProjectId, chId, { volumeId });
      updateChapterInWorkspace(updated);
      const targetVol = volumeId ? volumes.find((v) => v.id === volumeId) : null;
      show(
        targetVol ? `已移至《${targetVol.title || `第${targetVol.volumeOrder}卷`}》` : '已移至未分卷',
        { type: 'success' }
      );
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    }
  }

  async function handleCreateVolumeFromWorkbench(): Promise<Volume | null> {
    if (!activeProjectId) return null;
    try {
      const nextOrder = volumes.reduce((max, v) => Math.max(max, v.volumeOrder || 0), 0) + 1;
      const created = await createVolume(activeProjectId, {
        title: `第${nextOrder}卷`,
        volumeOrder: nextOrder
      });
      setVolumes((prev) => [...prev, created]);
      useWorkspaceStore.getState().bumpAssetVersion('volumes');
      show(`已新建第 ${created.volumeOrder} 卷`, { type: 'success' });
      return created;
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
      return null;
    }
  }

  async function handleDeleteChapter(chId: string) {
    if (!activeProjectId) return;
    const chapter = chapters.find((item) => item.id === chId);
    if (chapter && isChapterDeleteDisabled(chapter.status)) {
      emitLocalEvent('chapter_lock_blocked', { source: 'editor_ui', action: 'delete' });
      show('本章已定稿锁定，请先解锁后再删除', { type: 'warning' });
      return;
    }
    const ok = await confirmDanger(
      chapter ? `删除「${chapter.title}」？` : '删除该章节？',
      '章节正文和它的章纲会一起删除，无法撤销。'
    );
    if (!ok) return;
    try {
      await deleteChapter(activeProjectId, chId);
      await hydrateWorkspace(activeProjectId);
      show('已删除章节', { type: 'success' });
    } catch (error) {
      if (isApiError(error) && (error.status === 409 || error.code === 'CHAPTER_LOCKED')) {
        emitLocalEvent('chapter_lock_blocked', { source: 'rest_patch', action: 'delete' });
        show('本章已定稿锁定，请先解锁后再删除', { type: 'warning' });
        return;
      }
      show(getReadableErrorMessage(error), { type: 'error' });
    }
  }

  async function handleStatusChange(chId: string, nextStatus: ChapterStatus) {
    if (!activeProjectId) return;
    const prevChapter = chapters.find((item) => item.id === chId);
    const wasLocked = prevChapter?.status === 'locked';
    setStatusMenuOpenFor(null);
    try {
      const updated = await updateChapterStatus(activeProjectId, chId, nextStatus);
      updateChapterInWorkspace(updated);
      clearLocalDraftOnLock(activeProjectId, chId, nextStatus);
      if (wasLocked && nextStatus !== 'locked') {
        show('已解锁本章，现在可以继续编辑', { type: 'success' });
      }
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    }
  }

  async function handleReorder(orderedIds: string[]) {
    if (!activeProjectId) return;
    try {
      await reorderChapters(activeProjectId, orderedIds);
      await hydrateWorkspace(activeProjectId);
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    }
  }

  // 去重项目切换与路由同步：同一个目标项目只触发一次 hydrateWorkspace
  useEffect(() => {
    const targetPid = projectId ?? routeProjectId ?? '';
    let cancelled = false;

    async function syncRouteContext() {
      const state = useWorkspaceStore.getState();
      const needsHydrate = shouldHydrateProject(
        state.workspace?.project.id,
        targetPid,
        inFlightHydrateRef.current
      );

      if (needsHydrate) {
        const key = targetPid || '__default__';
        inFlightHydrateRef.current = key;
        try {
          await hydrateWorkspace(targetPid);
        } finally {
          if (inFlightHydrateRef.current === key) {
            inFlightHydrateRef.current = null;
          }
        }
      }

      if (cancelled) return;

      if (projectId && chapterId) {
        const latestState = useWorkspaceStore.getState();
        if (
          latestState.context.chapterId !== chapterId ||
          latestState.context.activePanel !== 'editor'
        ) {
          await persistContext({
            projectId,
            chapterId,
            activePanel: 'editor' as ActivePanel
          });
        }
      }
    }

    void syncRouteContext();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, chapterId]);

  // T-02: 新建小说全局弹窗（z-[300]）委托全局 LIFO Escape 栈（MODAL 优先级，自动对 ConfirmDialog 让行且不穿透 DrawerShell）
  useModalEscape(newBookOpen, () => setNewBookOpen(false), {
    id: 'app-shell-new-book-modal',
    priority: ESCAPE_PRIORITY.MODAL,
    canClose: busyProjectAction !== 'create'
  });

  useEffect(() => {
    if (!projectMenuOpen && !moreMenuOpen && !statusMenuOpenFor) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setProjectMenuOpen(false);
        setMoreMenuOpen(false);
        setStatusMenuOpenFor(null);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [projectMenuOpen, moreMenuOpen, statusMenuOpenFor]);

  useEffect(() => {
    if (!canvasFocus) return;
    if (canvasFocus.selection !== undefined) {
      setSelection(canvasFocus.selection);
    }
    if (canvasFocus.workbenchTab !== undefined) {
      setWorkbenchTab(canvasFocus.workbenchTab);
    }
    if (canvasFocus.panel === 'settings' && activeProjectId) {
      if (!isSettingsRoute) {
        router.push(`/projects/${activeProjectId}/settings`);
      }
      return;
    }
    if (isStandaloneSubpage && activeProjectId) {
      router.push(`/projects/${activeProjectId}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasFocus?.seq]);

  useEffect(() => {
    const savedLayout = window.localStorage.getItem('writeragent.studioLayout');
    if (savedLayout === 'split' || savedLayout === 'chat' || savedLayout === 'canvas') {
      setStudioLayout(savedLayout);
    }
    const savedWidth = Number(window.localStorage.getItem(SPLIT_WIDTH_KEY));
    const maxW = Math.max(SPLIT_WIDTH_MIN + 120, Math.round(window.innerWidth * 0.55));
    if (Number.isFinite(savedWidth) && savedWidth >= SPLIT_WIDTH_MIN && savedWidth <= maxW) {
      setChatWidth(savedWidth);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isResizing) return;
    function onMove(event: MouseEvent) {
      const maxW = Math.max(SPLIT_WIDTH_MIN + 120, Math.round(window.innerWidth * 0.58));
      const next = Math.min(maxW, Math.max(SPLIT_WIDTH_MIN, event.clientX));
      setChatWidth(next);
    }
    function onUp() {
      setIsResizing(false);
      setChatWidth((current) => {
        window.localStorage.setItem(SPLIT_WIDTH_KEY, String(current));
        return current;
      });
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
  }, [isResizing]);

  const activeTopNav: TopNavKey | null = isMaterialsRoute
    ? 'materials'
    : isStandaloneSubpage
      ? null
      : activePanel === 'dashboard'
        ? 'dashboard'
        : activePanel === 'editor'
          ? 'editor'
          : 'settings_assets';

  async function handleTopNav(key: TopNavKey) {
    if (key === 'materials') {
      await guardAndRun(() => {
        if (studioLayout === 'chat') setStudioLayout('split');
        router.push('/import-board');
      });
      return;
    }

    const targetPanel: ActivePanel = key === 'settings_assets' ? 'assets' : key;
    if (activePanel === 'editor' && targetPanel !== 'editor') {
      const allowed = await confirmLeaveIfDirty();
      if (!allowed) return;
      useWorkspaceStore.getState().setEditorDirty(false);
    }

    if (studioLayout === 'chat') {
      setStudioLayout('split');
    }
    setActivePanel(targetPanel);
    if (targetPanel === 'dashboard') setSelection(null);
    if (isStandaloneSubpage && activeProjectId) {
      router.push(`/projects/${activeProjectId}`);
    }
  }

  function renderAssetEditor() {
    if (!selection) {
      return <AssetsOverview projectId={activeProjectId} onSelect={setSelection} />;
    }
    if (selection.kind === 'character') {
      return <CharacterEditDrawer projectId={activeProjectId} characterId={selection.id} />;
    }
    if (selection.kind === 'lore') {
      return (
        <LoreEntriesPanel
          projectId={activeProjectId}
          selectedId={selection.id}
          onSelect={(entryId) =>
            setSelection(entryId ? { kind: 'lore', id: entryId } : { kind: 'lore', id: '__all__' })
          }
        />
      );
    }
    if (selection.kind === 'timeline') {
      return (
        <TimelinePanel
          projectId={activeProjectId}
          selectedId={selection.id}
          onSelect={(eventId) =>
            setSelection(
              eventId ? { kind: 'timeline', id: eventId } : { kind: 'timeline', id: '__all__' }
            )
          }
        />
      );
    }
    if (selection.kind === 'foreshadow') {
      return (
        <ForeshadowBoard
          projectId={activeProjectId}
          selectedId={selection.id === '__board__' ? null : selection.id}
          onSelect={(fid) => setSelection({ kind: 'foreshadow', id: fid })}
        />
      );
    }
    if (
      selection.kind === 'story_core' ||
      selection.kind === 'worldbuilding' ||
      selection.kind === 'note'
    ) {
      const assetType =
        selection.kind === 'story_core'
          ? 'story_core'
          : selection.kind === 'worldbuilding'
            ? 'worldbuilding'
            : 'note';
      return (
        <BookOutlineEditor
          projectId={activeProjectId}
          assetType={assetType}
          assetId={selection.id}
        />
      );
    }
    if (selection.kind === 'volume') {
      return <VolumeOutlineEditor projectId={activeProjectId} volumeId={selection.id} />;
    }
    return <AssetsOverview projectId={activeProjectId} onSelect={setSelection} />;
  }

  function renderSettingsAssetsCanvas() {
    const isRelations = activePanel === 'relations';
    return (
      <div className="flex h-full min-h-0 flex-col bg-paper">
        {/* 极简二级视图条：设定目录 | 关系图谱 */}
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-paper px-4">
          {!isRelations && (
            <button
              type="button"
              onClick={() => {
                if (isNarrowViewport) {
                  setNarrowDrawer(narrowDrawer === 'sidebar' ? 'none' : 'sidebar');
                } else {
                  setAssetTreeOpen((v) => !v);
                }
              }}
              title={
                isNarrowViewport
                  ? narrowDrawer === 'sidebar'
                    ? '收起设定目录'
                    : '展开设定目录'
                  : assetTreeOpen
                    ? '收起设定目录'
                    : '展开设定目录'
              }
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-xs text-ink-secondary transition hover:bg-track hover:text-ink"
            >
              <PanelLeft size={13} />
              <span>{isNarrowViewport ? '设定目录' : '目录'}</span>
            </button>
          )}
          <div className="flex items-center gap-0.5 rounded-lg bg-track p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setActivePanel('assets')}
              className={[
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition',
                !isRelations ? 'bg-card text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
              ].join(' ')}
            >
              <Database size={12} />
              设定目录
            </button>
            <button
              type="button"
              onClick={() => setActivePanel('relations')}
              className={[
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition',
                isRelations ? 'bg-card text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
              ].join(' ')}
            >
              <Network size={12} />
              关系图谱
            </button>
          </div>
          {!isRelations && selection && (
            <button
              type="button"
              onClick={() => setSelection(null)}
              className="ml-auto text-xs text-ink-muted transition hover:text-ink"
            >
              返回设定概览
            </button>
          )}
        </div>

        {isRelations ? (
          <div className="min-h-0 flex-1">
            <RelationsGraphPanel />
          </div>
        ) : (
          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            {!isNarrowViewport && assetTreeOpen && (
              <aside className="flex w-[216px] shrink-0 flex-col overflow-hidden border-r border-border bg-parchment">
                <AssetTree
                  projectId={activeProjectId}
                  selection={selection}
                  onSelect={(s) => setSelection(s)}
                />
              </aside>
            )}
            {isNarrowViewport && narrowDrawer === 'sidebar' && (
              <div className="fixed inset-0 z-[200] flex" role="dialog" aria-modal="true" aria-label="设定目录抽屉">
                <div
                  className="absolute inset-0 bg-black/40 dark:bg-black/60"
                  onClick={() => setNarrowDrawer('none')}
                />
                <aside className="relative flex h-full w-[min(84vw,260px)] shrink-0 flex-col overflow-hidden border-r border-border bg-parchment shadow-[0_20px_50px_rgba(28,25,23,0.18)]">
                  <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-3.5">
                    <span className="text-xs font-semibold text-ink">设定目录</span>
                    <button
                      type="button"
                      onClick={() => setNarrowDrawer('none')}
                      aria-label="关闭设定目录抽屉"
                      className="rounded-lg p-1 text-ink-muted hover:bg-track hover:text-ink"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <div className="min-h-0 flex-1 overflow-hidden">
                    <AssetTree
                      projectId={activeProjectId}
                      selection={selection}
                      onSelect={(s) => {
                        setSelection(s);
                        setNarrowDrawer('none');
                      }}
                    />
                  </div>
                </aside>
              </div>
            )}
            <div className="min-h-0 min-w-0 flex-1 overflow-hidden bg-paper">
              {renderAssetEditor()}
            </div>
          </div>
        )}
      </div>
    );
  }

  function renderEditorCanvas() {
    const isEditorRoute = pathname.includes('/editor/');
    const chapterSidebarBody = (
      <>
        <div className="min-h-0 flex-1 overflow-hidden">
          <ChapterTreeByVolume
            volumes={volumes}
            chapters={chapters}
            activeChapterId={activeChapterId}
            onSelectChapter={(chId) => {
              setChapter(chId);
              setSelection(null);
              if (isNarrowViewport) setNarrowDrawer('none');
            }}
            onReorder={handleReorder}
            onMoveChapterToVolume={handleMoveChapterToVolume}
          />
        </div>
        <CharacterStatePanel projectId={activeProjectId} chapterId={activeChapterId} />
        <ChapterStatusStrip
          chapters={chapters}
          statusMenuOpenFor={statusMenuOpenFor}
          setStatusMenuOpenFor={setStatusMenuOpenFor}
          onStatusChange={handleStatusChange}
          onDelete={handleDeleteChapter}
        />
      </>
    );

    return (
      <div className="relative flex h-full min-w-0 overflow-hidden bg-paper">
        {!isNarrowViewport && chapterTreeOpen && (
          <aside className="flex w-[224px] shrink-0 flex-col overflow-hidden border-r border-border bg-parchment">
            {chapterSidebarBody}
          </aside>
        )}
        {isNarrowViewport && narrowDrawer === 'sidebar' && (
          <div className="fixed inset-0 z-[200] flex" role="dialog" aria-modal="true" aria-label="章节目录抽屉">
            <div
              className="absolute inset-0 bg-black/40 dark:bg-black/60"
              onClick={() => setNarrowDrawer('none')}
            />
            <aside className="relative flex h-full w-[min(84vw,260px)] shrink-0 flex-col overflow-hidden border-r border-border bg-parchment shadow-[0_20px_50px_rgba(28,25,23,0.18)]">
              <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-3.5">
                <span className="text-xs font-semibold text-ink">章节目录</span>
                <button
                  type="button"
                  onClick={() => setNarrowDrawer('none')}
                  aria-label="关闭章节目录抽屉"
                  className="rounded-lg p-1 text-ink-muted hover:bg-track hover:text-ink"
                >
                  <X size={14} />
                </button>
              </div>
              {chapterSidebarBody}
            </aside>
          </div>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-paper">
          <WorkbenchMain
            projectId={activeProjectId}
            chapterId={activeChapterId}
            selection={selection}
            volumes={volumes}
            chapters={chapters}
            onCreateVolume={handleCreateVolumeFromWorkbench}
            tab={workbenchTab}
            onTabChange={setWorkbenchTab}
            chapterTreeOpen={isNarrowViewport ? narrowDrawer === 'sidebar' : chapterTreeOpen}
            onToggleChapterTree={() => {
              if (isNarrowViewport) {
                setNarrowDrawer(narrowDrawer === 'sidebar' ? 'none' : 'sidebar');
              } else {
                setChapterTreeOpen((v) => !v);
              }
            }}
            bodyContent={isEditorRoute && children ? children : <ChapterEditorClient />}
            bodyHeaderExtra={
              <>
                <button
                  type="button"
                  onClick={() => void handleCreateChapter()}
                  disabled={isCreatingChapter || !activeProjectId}
                  title={!activeProjectId ? '请先选择一部小说' : '新建下一章节'}
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-card px-2.5 py-1 text-xs font-medium text-ink-secondary transition hover:bg-parchment hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {isCreatingChapter ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : (
                    <Plus size={11} />
                  )}
                  <span>新章</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (isNarrowViewport) setNarrowDrawer('chat');
                    sendPromptToAgent(
                      '请先装配当前上下文并参考正文写作规范，为本书续写下一章正文草稿并同步本章记忆。',
                      true
                    );
                  }}
                  disabled={!activeProjectId}
                  title={!activeProjectId ? '请先选择一部小说' : '让 AI 搭档沿当前剧情写下一章'}
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-btn-primary px-2.5 py-1 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <WandSparkles size={11} />
                  AI 续写
                </button>
              </>
            }
          />
        </div>
      </div>
    );
  }

  const showChat = isNarrowViewport ? narrowDrawer === 'chat' : studioLayout !== 'canvas';
  const showCanvas = isNarrowViewport ? true : studioLayout !== 'chat';
  const healthDisplay = deriveHealthDisplay(healthState, isWorkspaceLoading);

  const topTabs: Array<{ key: TopNavKey; label: string; title: string; icon: typeof Home }> = [
    { key: 'dashboard', label: '总览', title: '作品总览', icon: Home },
    { key: 'settings_assets', label: '设定', title: '世界观、角色与大纲设定', icon: Database },
    { key: 'editor', label: '写作', title: '章节正文与章纲编辑', icon: FileText },
    { key: 'materials', label: '素材', title: '风格包与语料库', icon: Layers3 }
  ];

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-paper text-ink">
      {/* 极简 52px 顶栏（relative z-50 确保下拉菜单浮于下方双栏之上） */}
      <header className="relative z-50 flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-border bg-paper/95 px-4 backdrop-blur-sm">
        {/* 左：品牌标识 + 小说切换 */}
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleNavigateHref('/')}
            title="返回书架"
            aria-label="返回书架"
            className="grid size-7 shrink-0 place-items-center rounded-lg bg-accent text-xs font-bold tracking-tight text-white shadow-sm transition hover:bg-accent-hover"
          >
            W
          </button>
          <div className="relative">
            <button
              type="button"
              onClick={() => setProjectMenuOpen((v) => !v)}
              title="切换 / 新建小说"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1 text-[13px] font-medium text-ink shadow-[0_1px_2px_rgba(28,25,23,0.03)] transition hover:bg-sunken"
            >
              <BookOpen size={13} className="text-accent" />
              <span className="max-w-[148px] truncate">
                {project?.name ? `《${project.name}》` : '尚未选择小说'}
              </span>
              <ChevronDown size={12} className="text-ink-muted" />
            </button>
            {projectMenuOpen && (
              <>
                <div className="fixed inset-0 z-50" onClick={() => setProjectMenuOpen(false)} />
                <div className="absolute left-0 z-[60] mt-1.5 w-64 overflow-hidden rounded-xl border border-border bg-card py-1 shadow-[0_12px_32px_rgba(28,25,23,0.1)]">
                  <button
                    type="button"
                    onClick={() => void handleNavigateHref('/')}
                    className="flex w-full items-center gap-2 border-b border-border px-3 py-2 text-left text-[13px] font-medium text-ink transition hover:bg-sunken"
                  >
                    <Home size={13} className="text-accent" />
                    返回全部书架
                  </button>
                  <div className="px-3 py-1.5 text-[11px] font-medium tracking-wider text-ink-muted">
                    我的小说
                  </div>
                  <div className="max-h-64 overflow-auto">
                    {projects.map((p) => (
                      <div key={p.id} className="group flex items-center">
                        <button
                          type="button"
                          onClick={() => void handleSwitchProject(p.id)}
                          className={[
                            'flex flex-1 items-center justify-between gap-2 px-3 py-2 text-left text-[13px] transition hover:bg-sunken',
                            p.id === activeProjectId ? 'font-medium text-accent' : 'text-ink'
                          ].join(' ')}
                        >
                          <span className="truncate">《{p.name}》</span>
                          <span className="shrink-0 text-[11px] text-ink-muted">
                            {p.genre || '未分类'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteProject(p.id, p.name);
                          }}
                          disabled={busyProjectAction === 'delete-' + p.id}
                          title="删除小说"
                          aria-label={`删除《${p.name}》`}
                          className="mr-1.5 shrink-0 rounded-md p-1 text-ink-muted opacity-100 transition hover:bg-danger-soft hover:text-danger focus-visible:opacity-100 disabled:cursor-not-allowed disabled:opacity-45 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100"
                        >
                          {busyProjectAction === 'delete-' + p.id ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <Trash2 size={12} />
                          )}
                        </button>
                      </div>
                    ))}
                    {!projects.length && (
                      <div className="px-3 py-2 text-xs text-ink-muted">暂无小说，点击下方新建。</div>
                    )}
                  </div>
                  <div className="mt-1 border-t border-border pt-1">
                    <button
                      type="button"
                      onClick={handleOpenNewBookModal}
                      disabled={busyProjectAction === 'create'}
                      title={busyProjectAction === 'create' ? '正在创建小说…' : '新建一部小说'}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] font-medium text-accent transition hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Plus size={13} />
                      新建小说…
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSeedDemoFromMenu()}
                      disabled={seedingDemo}
                      title="免配 API Key 体验示范书、去 AI 味体检与 Diff 精修"
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12.5px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {seedingDemo ? (
                        <Loader2 size={13} className="animate-spin text-accent" />
                      ) : (
                        <Sparkles size={13} className="text-accent" />
                      )}
                      {seedingDemo ? '正在准备体验示例书…' : '加载体验示例书'}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* 中：4 个核心视图 Tab */}
        <nav className="flex shrink-0 items-center gap-0.5 rounded-xl bg-track p-1">
          {topTabs.map((tab) => {
            const Icon = tab.icon;
            const active = showCanvas && activeTopNav === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                title={tab.title}
                onClick={() => void handleTopNav(tab.key)}
                className={[
                  'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1 text-[12px] font-medium transition',
                  active
                    ? 'bg-card text-ink shadow-[0_1px_2px_rgba(28,25,23,0.06)]'
                    : 'text-ink-secondary hover:text-ink'
                ].join(' ')}
              >
                <Icon size={13} className={active ? 'text-accent' : ''} />
                <span className="hidden sm:inline">{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* 右：窄屏 AI 搭档抽屉入口 / 宽屏三态布局 + 主题切换 + 更多菜单 */}
        <div className="flex shrink-0 items-center gap-2">
          {isNarrowViewport ? (
            <button
              type="button"
              onClick={() => setNarrowDrawer(narrowDrawer === 'chat' ? 'none' : 'chat')}
              title={narrowDrawer === 'chat' ? '收起 AI 搭档抽屉' : '展开 AI 搭档抽屉'}
              className={[
                'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 py-1.5 text-xs font-medium transition',
                narrowDrawer === 'chat'
                  ? 'border-accent bg-accent-soft text-accent'
                  : 'border-border bg-card text-ink-secondary hover:bg-sunken hover:text-ink'
              ].join(' ')}
            >
              <MessageSquare size={13} className="text-accent" />
              <span>AI 搭档</span>
            </button>
          ) : (
            <div className="flex items-center gap-0.5 rounded-xl bg-track p-1">
              {LAYOUT_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = studioLayout === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setStudioLayout(opt.key)}
                    title={opt.label}
                    className={[
                      'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[11px] font-medium transition',
                      active
                        ? 'bg-card text-ink shadow-[0_1px_2px_rgba(28,25,23,0.06)]'
                        : 'text-ink-secondary hover:text-ink'
                    ].join(' ')}
                  >
                    <Icon size={12} />
                    <span className="hidden lg:inline">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          <ThemeToggle />

          <div className="relative">
            <button
              type="button"
              onClick={() => setMoreMenuOpen((v) => !v)}
              title="更多选项"
              aria-label="更多选项"
              className="grid size-8 place-items-center rounded-lg border border-border bg-card text-ink-secondary transition hover:bg-sunken hover:text-ink"
            >
              <MoreHorizontal size={15} />
            </button>
            {moreMenuOpen && (
              <>
                <div className="fixed inset-0 z-50" onClick={() => setMoreMenuOpen(false)} />
                <div className="absolute right-0 z-[60] mt-1.5 w-48 overflow-hidden rounded-xl border border-border bg-card py-1 shadow-[0_12px_32px_rgba(28,25,23,0.1)]">
                  <button
                    type="button"
                    disabled={!activeProjectId}
                    title={!activeProjectId ? '请先选择一部小说' : '导出整书或设定集（TXT / MD / Word）'}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setExportModalOpen(true);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-ink transition hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Download size={13} className="text-accent" />
                    导出整书
                  </button>
                  <button
                    type="button"
                    disabled={!activeProjectId}
                    title={!activeProjectId ? '请先选择一部小说' : '查看本项目修订记录'}
                    onClick={() => {
                      if (studioLayout === 'chat') setStudioLayout('split');
                      void handleNavigateHref(`/projects/${activeProjectId}/revisions`);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-ink transition hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <GitBranch size={13} className="text-ink-secondary" />
                    修订记录
                  </button>
                  <button
                    type="button"
                    disabled={!activeProjectId}
                    title={!activeProjectId ? '请先选择一部小说' : '查看项目设置'}
                    onClick={() => {
                      if (studioLayout === 'chat') setStudioLayout('split');
                      void handleNavigateHref(`/projects/${activeProjectId}/settings`);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-ink transition hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Settings size={13} className="text-ink-secondary" />
                    项目设置
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleNavigateHref('/stats')}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-ink transition hover:bg-sunken"
                  >
                    <BarChart3 size={13} className="text-accent" />
                    创作统计
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setApiModalOpen(true);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-ink transition hover:bg-sunken"
                  >
                    <KeyRound size={13} className="text-accent" />
                    模型与 API 设置
                  </button>
                  <div className="my-1 border-t border-border" />
                  <div className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px] text-ink-secondary">
                    <span className="inline-flex items-center gap-2">
                      <span
                        className={[
                          'size-2 rounded-full',
                          healthDisplay.tone === 'success'
                            ? 'bg-success'
                            : healthDisplay.tone === 'danger'
                              ? 'bg-danger'
                              : 'bg-warn'
                        ].join(' ')}
                      />
                      <span>{healthDisplay.label}</span>
                    </span>
                    {healthState === 'offline' && (
                      <button
                        type="button"
                        onClick={() => {
                          void checkHealth();
                          if (activeProjectId) void hydrateWorkspace(activeProjectId);
                        }}
                        className="inline-flex items-center gap-0.5 text-[11px] font-medium text-accent hover:underline"
                      >
                        <RefreshCw size={10} />
                        重试
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {workspaceError && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-danger-border bg-danger-soft px-4 py-1.5 text-xs text-danger-ink">
          <span className="min-w-0 flex-1 truncate">{workspaceError}</span>
          {activeProjectId && (
            <button
              type="button"
              onClick={() => {
                void checkHealth();
                void hydrateWorkspace(activeProjectId);
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-danger-border bg-card px-2 py-0.5 text-[11px] font-medium text-danger hover:bg-danger-soft"
            >
              <RefreshCw size={10} />
              重试
            </button>
          )}
        </div>
      )}

      {/* 极简双栏主体：宽屏左 AI 搭档 ↔ 右清雅画布；≤1024px 窄屏左侧滑出 AI 搭档抽屉 */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {isNarrowViewport && narrowDrawer === 'chat' && (
          <div
            className="fixed inset-0 z-[195] bg-black/40 backdrop-blur-[1px] dark:bg-black/60"
            onClick={() => setNarrowDrawer('none')}
          />
        )}
        <section
          role={isNarrowViewport && narrowDrawer === 'chat' ? 'dialog' : undefined}
          aria-modal={isNarrowViewport && narrowDrawer === 'chat' ? 'true' : undefined}
          aria-label={isNarrowViewport && narrowDrawer === 'chat' ? 'AI 搭档抽屉' : undefined}
          style={!isNarrowViewport && studioLayout === 'split' ? { width: chatWidth } : undefined}
          className={[
            'min-h-0 flex-col bg-parchment',
            isNarrowViewport
              ? narrowDrawer === 'chat'
                ? 'fixed inset-y-0 left-0 z-[200] flex w-[min(90vw,420px)] border-r border-border shadow-[0_20px_50px_rgba(28,25,23,0.2)]'
                : 'hidden'
              : [
                  showChat ? 'flex' : 'hidden',
                  studioLayout === 'chat' ? 'w-full' : 'shrink-0 border-r border-border',
                  isResizing ? '' : 'transition-[width] duration-150'
                ].join(' ')
          ].join(' ')}
        >
          {isNarrowViewport && narrowDrawer === 'chat' && (
            <div className="flex h-11 shrink-0 items-center justify-between border-b border-border bg-paper px-4">
              <span className="text-xs font-semibold text-ink">AI 搭档</span>
              <button
                type="button"
                onClick={() => setNarrowDrawer('none')}
                aria-label="关闭 AI 搭档抽屉"
                className="rounded-lg p-1 text-ink-muted hover:bg-track hover:text-ink"
              >
                <X size={14} />
              </button>
            </div>
          )}
          <div
            className={[
              'flex min-h-0 flex-1 flex-col p-3.5',
              !isNarrowViewport && studioLayout === 'chat' ? 'mx-auto w-full max-w-3xl py-5' : ''
            ].join(' ')}
          >
            {activeProjectId ? (
              <ContextChatPanel projectId={activeProjectId} />
            ) : (
              <div className="flex h-full flex-col items-center justify-center rounded-2xl border border-dashed border-border-strong bg-card/70 p-6 text-center">
                <span className="grid size-10 place-items-center rounded-xl bg-accent-soft text-accent">
                  <BookOpen size={18} />
                </span>
                <div className="mt-3 text-[14px] font-semibold text-ink">还没有打开的小说</div>
                <p className="mt-1.5 text-xs leading-5 text-ink-muted">
                  先在书架创建一本小说，即可开启 AI 搭档对话；你也可以先在右侧配置风格包或导入语料库。
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={handleOpenNewBookModal}
                    className="inline-flex items-center gap-1 rounded-xl bg-btn-primary px-3.5 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
                  >
                    <Plus size={12} />
                    新建小说
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleNavigateHref('/')}
                    className="inline-flex items-center gap-1 rounded-xl border border-border bg-card px-3.5 py-2 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
                  >
                    前往书架
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>

        {!isNarrowViewport && studioLayout === 'split' && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整对话与画布比例"
            onMouseDown={() => setIsResizing(true)}
            onDoubleClick={() => {
              setChatWidth(SPLIT_WIDTH_DEFAULT);
              window.localStorage.setItem(SPLIT_WIDTH_KEY, String(SPLIT_WIDTH_DEFAULT));
            }}
            title="拖动调整比例（双击重置）"
            className={[
              'group relative w-[3px] shrink-0 cursor-col-resize bg-transparent transition hover:bg-accent/35',
              isResizing ? 'bg-accent/55' : ''
            ].join(' ')}
          >
            <span className="absolute inset-y-0 -left-1 -right-1" />
          </div>
        )}

        <main
          className={[
            'min-h-0 min-w-0 flex-1 overflow-hidden bg-paper',
            showCanvas ? 'block' : 'hidden'
          ].join(' ')}
        >
          {isStandaloneSubpage ? (
            <div className="h-full overflow-auto bg-paper">{children}</div>
          ) : (
            <div key={activeProjectId || 'empty-project'} className="h-full min-h-0">
              {visitedPanels.dashboard && (
                <div
                  className={
                    activeKeepAlivePanel === 'dashboard'
                      ? 'h-full overflow-auto bg-paper'
                      : 'hidden'
                  }
                >
                  <ProjectDashboard
                    projectId={activeProjectId}
                    onJumpAssets={() => void handleTopNav('settings_assets')}
                    onJumpMaterials={() => void handleTopNav('materials')}
                  />
                </div>
              )}

              {visitedPanels.settings_assets && (
                <div
                  className={
                    activeKeepAlivePanel === 'settings_assets' ? 'h-full min-h-0' : 'hidden'
                  }
                >
                  {renderSettingsAssetsCanvas()}
                </div>
              )}

              {visitedPanels.editor && (
                <div
                  className={activeKeepAlivePanel === 'editor' ? 'h-full min-h-0' : 'hidden'}
                >
                  {renderEditorCanvas()}
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* 轻量级新建小说弹窗 */}
      {newBookOpen && (
        <div
          className="fixed inset-0 z-[300] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px] dark:bg-black/65"
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-book-modal-title"
          onClick={() => setNewBookOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-[0_20px_50px_rgba(28,25,23,0.16)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-start justify-between gap-2">
              <div>
                <h2 id="new-book-modal-title" className="text-[17px] font-semibold text-ink">
                  新建小说
                </h2>
                <p className="mt-0.5 text-xs text-ink-muted">
                  起个书名即可进入工作台，其他设定随时在对话中补充。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setNewBookOpen(false)}
                aria-label="关闭新建小说弹窗"
                className="rounded-lg p-1 text-ink-muted hover:bg-parchment hover:text-ink"
              >
                <X size={15} />
              </button>
            </div>
            <form onSubmit={handleSubmitNewBook} className="space-y-4">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-ink-secondary">
                  书名 <span className="text-accent">*</span>
                </label>
                <input
                  autoFocus
                  value={newBookName}
                  onChange={(e) => setNewBookName(e.target.value)}
                  placeholder="例如：雾港回声、赛博问道…"
                  className="w-full rounded-xl border border-border-strong bg-paper px-3 py-2 text-[13.5px] text-ink outline-none placeholder:text-ink-placeholder focus:border-accent/60 focus:bg-card"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-ink-secondary">题材（选填）</label>
                <div className="flex flex-wrap gap-1.5">
                  {GENRE_PRESETS.map((preset) => {
                    const active = newBookGenre === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setNewBookGenre(active ? '' : preset)}
                        className={[
                          'rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition',
                          active
                            ? 'border-accent-border bg-accent-soft text-accent'
                            : 'border-border bg-paper text-ink-secondary hover:text-ink'
                        ].join(' ')}
                      >
                        {preset}
                      </button>
                    );
                  })}
                </div>
                <input
                  value={newBookGenre}
                  onChange={(e) => setNewBookGenre(e.target.value)}
                  placeholder="或输入自定义题材"
                  className="w-full rounded-xl border border-border-strong bg-paper px-3 py-1.5 text-xs text-ink outline-none placeholder:text-ink-placeholder focus:border-accent/60 focus:bg-card"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-ink-secondary">
                  一句话故事核（选填）
                </label>
                <textarea
                  value={newBookCore}
                  onChange={(e) => setNewBookCore(e.target.value)}
                  rows={2}
                  placeholder="主角困境或核心反差…"
                  className="w-full resize-none rounded-xl border border-border-strong bg-paper px-3 py-2 text-xs leading-5 text-ink outline-none placeholder:text-ink-placeholder focus:border-accent/60 focus:bg-card"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setNewBookOpen(false)}
                  className="rounded-xl border border-border bg-card px-3.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-sunken"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={busyProjectAction === 'create'}
                  title={busyProjectAction === 'create' ? '正在创建小说…' : '创建并进入工作台'}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-1.5 text-xs font-medium text-btn-primary-fg hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {busyProjectAction === 'create' && <Loader2 size={12} className="animate-spin" />}
                  创建并打开
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ModelApiSettingsModal open={apiModalOpen} onClose={() => setApiModalOpen(false)} />

      <ExportModal
        open={exportModalOpen}
        projectId={activeProjectId}
        projectName={project?.name ?? ''}
        chapters={chapters}
        volumeCount={volumes.length}
        onClose={() => setExportModalOpen(false)}
      />
    </div>
  );
}

function ChapterStatusStrip({
  chapters,
  statusMenuOpenFor,
  setStatusMenuOpenFor,
  onStatusChange,
  onDelete
}: {
  chapters: ChapterSummary[];
  statusMenuOpenFor: string | null;
  setStatusMenuOpenFor: (id: string | null) => void;
  onStatusChange: (chapterId: string, status: ChapterStatus) => void;
  onDelete: (chapterId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!chapters.length) return null;
  return (
    <div className="shrink-0 border-t border-border">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between px-3.5 py-2 text-[11px] font-medium text-ink-secondary transition hover:bg-track/70"
      >
        <span>章节状态管理</span>
        <span className="text-ink-muted">{expanded ? '收起' : '展开'}</span>
      </button>
      {expanded && (
        <div className="max-h-[36vh] space-y-1.5 overflow-y-auto px-2.5 pb-3">
          {chapters.map((ch) => {
            const locked = isChapterDeleteDisabled(ch.status);
            return (
              <div
                key={ch.id}
                className="group flex items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5"
              >
                <span className="flex-1 truncate text-[12px] text-ink" title={ch.title}>
                  第 {ch.chapterOrder} 章 · {formatChapterDisplayTitle(ch.title)}
                </span>
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setStatusMenuOpenFor(statusMenuOpenFor === ch.id ? null : ch.id)}
                    title="切换章节状态"
                    className={[
                      'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px]',
                      statusBadge(ch.status)
                    ].join(' ')}
                  >
                    {locked ? (
                      <Lock size={9} className="text-locked" />
                    ) : (
                      <span
                        className={['size-1.5 rounded-full', statusDotClass[ch.status]].join(' ')}
                      />
                    )}
                    {statusText[ch.status]}
                  </button>
                  {statusMenuOpenFor === ch.id && (
                    <>
                      <div
                        className="fixed inset-0 z-50"
                        onClick={() => setStatusMenuOpenFor(null)}
                      />
                      {/* 向上弹出（bottom-full mb-1），避免侧栏底部容器裁切 */}
                      <div className="absolute bottom-full right-0 z-[60] mb-1 w-24 overflow-hidden rounded-xl border border-border bg-card py-1 shadow-[0_12px_32px_rgba(28,25,23,0.12)]">
                        {STATUS_OPTIONS.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => onStatusChange(ch.id, opt)}
                            className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] text-ink transition hover:bg-sunken"
                          >
                            <span
                              className={['size-1.5 rounded-full', statusDotClass[opt]].join(' ')}
                            />
                            {statusText[opt]}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => onDelete(ch.id)}
                  aria-label={locked ? '定稿章节不可删除' : `删除第 ${ch.chapterOrder} 章`}
                  title={locked ? '定稿章节受保护，请先解锁后再删除' : '删除章节'}
                  className={[
                    'rounded p-1 transition',
                    locked
                      ? 'cursor-not-allowed text-ink-muted/40 opacity-60'
                      : 'text-ink-muted opacity-100 hover:bg-danger-soft hover:text-danger focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100'
                  ].join(' ')}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function statusBadge(status: ChapterStatus) {
  switch (status) {
    case 'draft':
      return 'border-border-strong bg-parchment text-ink-secondary';
    case 'reviewing':
      return 'border-warn-border bg-warn-soft text-warn-ink';
    case 'revised':
      return 'border-success-border bg-success-soft text-success';
    case 'locked':
      return 'border-locked-border bg-locked-soft text-locked';
  }
}
