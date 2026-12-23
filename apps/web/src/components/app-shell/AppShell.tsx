'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { FormEvent, useEffect, useState, type ReactNode } from 'react';
import {
  BookOpen,
  ChevronDown,
  Columns2,
  Database,
  FileText,
  GitBranch,
  Home,
  KeyRound,
  Layers3,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Network,
  PanelLeft,
  PanelRight,
  Plus,
  Settings,
  Trash2,
  WandSparkles,
  X
} from 'lucide-react';
import { AssetTree } from '@/components/asset-hierarchy/AssetTree';
import { AssetsOverview } from '@/components/asset-hierarchy/AssetsOverview';
import { BookOutlineEditor } from '@/components/asset-hierarchy/BookOutlineEditor';
import { CharacterEditDrawer } from '@/components/asset-hierarchy/CharacterEditDrawer';
import { ForeshadowBoard } from '@/components/asset-hierarchy/ForeshadowBoard';
import { VolumeOutlineEditor } from '@/components/asset-hierarchy/VolumeOutlineEditor';
import { ChapterTreeByVolume } from '@/components/chapter-tree/ChapterTreeByVolume';
import { CharacterStatePanel } from '@/components/chapter-tree/CharacterStatePanel';
import { ContextChatPanel } from '@/components/chat/ContextChatPanel';
import { ProjectDashboard } from '@/components/dashboard/ProjectDashboard';
import { ChapterEditorClient } from '@/components/editor/ChapterEditorClient';
import { RelationsGraphPanel } from '@/components/relations/RelationsGraphPanel';
import { WorkbenchMain } from '@/components/workbench/WorkbenchMain';
import {
  createChapter,
  createProject,
  deleteChapter,
  deleteProject,
  listVolumes,
  reorderChapters,
  updateChapterStatus
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore, type StudioLayout } from '@/stores/workspace-store';
import type { ActivePanel, AssetSelection, ChapterSummary, Volume, WorkbenchTab } from '@/types/workspace';
import { useToast } from '@/components/ui/toast';
import { useConfirmDanger } from '@/components/ui/confirm-dialog';
import { ModelApiSettingsModal } from '@/components/settings/ModelApiSettingsPanel';

type AppShellProps = {
  children?: ReactNode;
  projectId?: string;
  chapterId?: string;
};

type TopNavKey = 'dashboard' | 'settings_assets' | 'editor' | 'materials';

const LAYOUT_OPTIONS: Array<{ key: StudioLayout; label: string; icon: typeof Columns2 }> = [
  { key: 'split', label: '双栏', icon: Columns2 },
  { key: 'chat', label: '对话', icon: MessageSquare },
  { key: 'canvas', label: '画布', icon: PanelRight }
];

const GENRE_PRESETS = ['都市悬疑', '玄幻修仙', '科幻末世', '历史权谋', '现实情感', '轻小说'];

const SPLIT_WIDTH_KEY = 'writeragent.splitChatWidth';
const SPLIT_WIDTH_DEFAULT = 430;
const SPLIT_WIDTH_MIN = 360;

const statusText = {
  draft: '草稿',
  reviewing: '审阅中',
  revised: '已修订',
  locked: '已锁定'
} as const;

type ChapterStatus = ChapterSummary['status'];
const STATUS_OPTIONS: ReadonlyArray<ChapterStatus> = ['draft', 'reviewing', 'revised', 'locked'];

const statusDotClass: Record<ChapterStatus, string> = {
  draft: 'bg-[#A8A29E]',
  reviewing: 'bg-[#D97706]',
  revised: 'bg-[#2F7D57]',
  locked: 'bg-[#6D28D9]'
};

export function AppShell({ children, projectId, chapterId }: AppShellProps) {
  const {
    applyWorkspace,
    canvasFocus,
    context,
    workspace,
    isWorkspaceLoading,
    workspaceError,
    hydrateWorkspace,
    persistContext,
    setActivePanel,
    setChapter,
    setProject,
    studioLayout,
    setStudioLayout,
    sendPromptToAgent,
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
  // 双栏写作模式下默认收起章节目录，留出宽阔纸面；聚焦画布时默认展开。
  const [chapterTreeOpen, setChapterTreeOpen] = useState(false);
  const [assetTreeOpen, setAssetTreeOpen] = useState(true);

  const project = workspace?.project;
  const projects = workspace?.projects ?? [];
  const chapters = workspace?.chapters ?? [];
  const activeProjectId = projectId ?? project?.id ?? routeProjectId;
  const activeChapterId = context.chapterId ?? workspace?.activeChapter?.id ?? chapterId ?? chapters[0]?.id;

  const isMaterialsRoute = pathname === '/import-board';
  const isRevisionsRoute = pathname.endsWith('/revisions');
  const isSettingsRoute = pathname.endsWith('/settings');
  const isStandaloneSubpage = isMaterialsRoute || isRevisionsRoute || isSettingsRoute;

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

  async function refreshVolumes() {
    if (!activeProjectId) return;
    try {
      setVolumes(await listVolumes(activeProjectId));
    } catch {
      setVolumes([]);
    }
  }

  function handleSwitchProject(pid: string) {
    setProjectMenuOpen(false);
    if (pid === activeProjectId) return;
    setSelection(null);
    setWorkbenchTab(undefined);
    setActivePanel('dashboard');
    setProject(pid);
    router.push(`/projects/${pid}`);
  }

  function handleOpenNewBookModal() {
    setProjectMenuOpen(false);
    setNewBookName('');
    setNewBookGenre('');
    setNewBookCore('');
    setNewBookOpen(true);
  }

  async function handleSubmitNewBook(e: FormEvent) {
    e.preventDefault();
    const trimmed = newBookName.trim();
    if (!trimmed) {
      show('请先输入书名', { type: 'warning' });
      return;
    }
    if (busyProjectAction) return;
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
    } catch (e) {
      show('新建失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' });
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
      const remaining = useWorkspaceStore.getState().workspace?.projects?.filter((p) => p.id !== pid) ?? [];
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
    } catch (e) {
      show('删除失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' });
    } finally {
      setBusyProjectAction(null);
    }
  }

  async function handleCreateChapter() {
    if (isCreatingChapter || !activeProjectId) return;
    setIsCreatingChapter(true);
    try {
      const order = chapters.reduce((max, c) => Math.max(max, c.chapterOrder), 0) + 1;
      const chapter = await createChapter(activeProjectId, { title: `第${order}章`, chapterOrder: order });
      await hydrateWorkspace(activeProjectId);
      setChapter(chapter.id);
      setWorkbenchTab('body');
    } catch (error) {
      show('新建章节失败：' + (error instanceof Error ? error.message : String(error)), { type: 'error' });
    } finally {
      setIsCreatingChapter(false);
    }
  }

  async function handleDeleteChapter(chId: string) {
    if (!activeProjectId) return;
    const chapter = chapters.find((item) => item.id === chId);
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
      show('删除章节失败：' + (error instanceof Error ? error.message : String(error)), { type: 'error' });
    }
  }

  async function handleStatusChange(chId: string, nextStatus: ChapterStatus) {
    if (!activeProjectId) return;
    setStatusMenuOpenFor(null);
    try {
      await updateChapterStatus(activeProjectId, chId, nextStatus);
      await hydrateWorkspace(activeProjectId);
    } catch (error) {
      show('切换章节状态失败：' + (error instanceof Error ? error.message : String(error)), { type: 'error' });
    }
  }

  async function handleReorder(orderedIds: string[]) {
    if (!activeProjectId) return;
    try {
      await reorderChapters(activeProjectId, orderedIds);
      await hydrateWorkspace(activeProjectId);
    } catch (error) {
      show('拖拽排序失败：' + (error instanceof Error ? error.message : String(error)), { type: 'error' });
    }
  }

  useEffect(() => {
    async function syncRouteContext() {
      if (projectId) {
        const patch = {
          projectId,
          ...(chapterId ? { chapterId, activePanel: 'editor' as ActivePanel } : {})
        };
        await persistContext(patch);
      }
      await hydrateWorkspace(routeProjectId || '');
      if (projectId || routeProjectId) {
        await refreshVolumes();
      }
    }
    void syncRouteContext();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, chapterId, routeProjectId]);

  useEffect(() => {
    if (!projectMenuOpen && !moreMenuOpen && !newBookOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setProjectMenuOpen(false);
        setMoreMenuOpen(false);
        setNewBookOpen(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [projectMenuOpen, moreMenuOpen, newBookOpen]);

  useEffect(() => {
    if (!canvasFocus) return;
    if (canvasFocus.selection !== undefined) {
      setSelection(canvasFocus.selection);
    }
    if (canvasFocus.workbenchTab !== undefined) {
      setWorkbenchTab(canvasFocus.workbenchTab);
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

  const activePanel = context.activePanel;
  const activeTopNav: TopNavKey | null = isMaterialsRoute
    ? 'materials'
    : isStandaloneSubpage
      ? null
      : activePanel === 'dashboard'
        ? 'dashboard'
        : activePanel === 'editor'
          ? 'editor'
          : 'settings_assets';

  function handleTopNav(key: TopNavKey) {
    if (studioLayout === 'chat') {
      setStudioLayout('split');
    }
    if (key === 'materials') {
      router.push('/import-board');
      return;
    }
    const targetPanel: ActivePanel = key === 'settings_assets' ? 'assets' : key;
    setActivePanel(targetPanel);
    if (targetPanel === 'dashboard') setSelection(null);
    if (isStandaloneSubpage && activeProjectId) {
      router.push(`/projects/${activeProjectId}`);
    }
  }

  function renderAssetEditor() {
    if (!selection) return <AssetsOverview projectId={activeProjectId} onSelect={setSelection} />;
    if (selection.kind === 'character') return <CharacterEditDrawer projectId={activeProjectId} characterId={selection.id} />;
    if (selection.kind === 'foreshadow') {
      return (
        <ForeshadowBoard
          projectId={activeProjectId}
          selectedId={selection.id}
          onSelect={(fid) => setSelection({ kind: 'foreshadow', id: fid })}
        />
      );
    }
    if (selection.kind === 'story_core' || selection.kind === 'worldbuilding' || selection.kind === 'note') {
      const assetType = selection.kind === 'story_core' ? 'story_core' : selection.kind === 'worldbuilding' ? 'worldbuilding' : 'note';
      return <BookOutlineEditor projectId={activeProjectId} assetType={assetType} assetId={selection.id} />;
    }
    if (selection.kind === 'volume') return <VolumeOutlineEditor projectId={activeProjectId} volumeId={selection.id} />;
    return <AssetsOverview projectId={activeProjectId} onSelect={setSelection} />;
  }

  function renderSettingsAssetsCanvas() {
    const isRelations = activePanel === 'relations';
    return (
      <div className="flex h-full min-h-0 flex-col bg-[#FBF9F5]">
        {/* 极简二级视图条：设定目录 | 关系图谱 */}
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[#E8E3D9] bg-[#FBF9F5] px-4">
          {!isRelations && (
            <button
              type="button"
              onClick={() => setAssetTreeOpen((v) => !v)}
              title={assetTreeOpen ? '收起设定目录' : '展开设定目录'}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[#57534E] transition hover:bg-[#EFECE5] hover:text-[#1C1917]"
            >
              <PanelLeft size={13} />
              <span>目录</span>
            </button>
          )}
          <div className="flex items-center gap-0.5 rounded-lg bg-[#EFECE5] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setActivePanel('assets')}
              className={[
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition',
                !isRelations ? 'bg-white text-[#1C1917] shadow-sm' : 'text-[#57534E] hover:text-[#1C1917]'
              ].join(' ')}
            >
              <Database size={12} />设定目录
            </button>
            <button
              type="button"
              onClick={() => setActivePanel('relations')}
              className={[
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition',
                isRelations ? 'bg-white text-[#1C1917] shadow-sm' : 'text-[#57534E] hover:text-[#1C1917]'
              ].join(' ')}
            >
              <Network size={12} />关系图谱
            </button>
          </div>
          {!isRelations && selection && (
            <button
              type="button"
              onClick={() => setSelection(null)}
              className="ml-auto text-xs text-[#8C857B] transition hover:text-[#1C1917]"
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
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {assetTreeOpen && (
              <aside className="flex w-[216px] shrink-0 flex-col overflow-hidden border-r border-[#E8E3D9] bg-[#F4F1EA]">
                <AssetTree
                  projectId={activeProjectId}
                  selection={selection}
                  onSelect={(s) => setSelection(s)}
                />
              </aside>
            )}
            <div className="min-h-0 min-w-0 flex-1 overflow-hidden bg-[#FBF9F5]">
              {renderAssetEditor()}
            </div>
          </div>
        )}
      </div>
    );
  }

  function renderCanvas() {
    if (isStandaloneSubpage) {
      return <div className="h-full overflow-auto bg-[#FBF9F5]">{children}</div>;
    }
    if (activePanel === 'dashboard') {
      return (
        <div className="h-full overflow-auto bg-[#FBF9F5]">
          <ProjectDashboard
            projectId={activeProjectId}
            onJumpAssets={() => setActivePanel('assets')}
            onJumpMaterials={() => router.push('/import-board')}
          />
        </div>
      );
    }
    if (activePanel === 'assets' || activePanel === 'relations') {
      return renderSettingsAssetsCanvas();
    }
    const isEditorRoute = pathname.includes('/editor/');
    return (
      <div className="flex h-full min-w-0 overflow-hidden bg-[#FBF9F5]">
        {chapterTreeOpen && (
          <aside className="flex w-[224px] shrink-0 flex-col overflow-hidden border-r border-[#E8E3D9] bg-[#F4F1EA]">
            <div className="min-h-0 flex-1 overflow-hidden">
              <ChapterTreeByVolume
                volumes={volumes}
                chapters={chapters}
                activeChapterId={activeChapterId}
                onSelectChapter={(chId) => {
                  setChapter(chId);
                  setSelection(null);
                }}
                onReorder={handleReorder}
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
          </aside>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#FBF9F5]">
          <WorkbenchMain
            projectId={activeProjectId}
            chapterId={activeChapterId}
            selection={selection}
            tab={workbenchTab}
            onTabChange={setWorkbenchTab}
            chapterTreeOpen={chapterTreeOpen}
            onToggleChapterTree={() => setChapterTreeOpen((v) => !v)}
            bodyContent={isEditorRoute && children ? children : <ChapterEditorClient />}
            bodyHeaderExtra={
              <>
                <button
                  type="button"
                  onClick={handleCreateChapter}
                  disabled={isCreatingChapter || !activeProjectId}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#E8E3D9] bg-white px-2.5 py-1 text-xs font-medium text-[#57534E] transition hover:bg-[#F4F1EA] hover:text-[#1C1917] disabled:opacity-40"
                >
                  {isCreatingChapter ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />}
                  <span>新章</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    sendPromptToAgent(
                      '请先装配当前上下文并参考正文写作规范，为本书续写下一章正文草稿并同步本章记忆。',
                      true
                    )
                  }
                  disabled={!activeProjectId}
                  title="让 AI 搭档沿当前剧情写下一章"
                  className="inline-flex items-center gap-1 rounded-lg bg-[#1C1917] px-2.5 py-1 text-xs font-medium text-white transition hover:bg-[#292524] disabled:opacity-40"
                >
                  <WandSparkles size={11} />AI 续写
                </button>
              </>
            }
          />
        </div>
      </div>
    );
  }

  const showChat = studioLayout !== 'canvas';
  const showCanvas = studioLayout !== 'chat';

  const topTabs: Array<{ key: TopNavKey; label: string; icon: typeof Home }> = [
    { key: 'dashboard', label: '总览', icon: Home },
    { key: 'settings_assets', label: '设定', icon: Database },
    { key: 'editor', label: '写作', icon: FileText },
    { key: 'materials', label: '素材', icon: Layers3 }
  ];

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#FBF9F5] text-[#1C1917]">
      {/* 极简 52px 顶栏（relative z-50 确保下拉菜单浮于下方双栏之上） */}
      <header className="relative z-50 flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-[#E8E3D9] bg-[#FBF9F5]/95 px-4 backdrop-blur-sm">
        {/* 左：品牌标识 + 小说切换 */}
        <div className="flex min-w-0 items-center gap-2.5">
          <Link
            href="/"
            title="返回书架"
            className="grid size-7 shrink-0 place-items-center rounded-lg bg-[#C25934] text-xs font-bold tracking-tight text-white shadow-sm transition hover:bg-[#AA4928]"
          >
            W
          </Link>
          <div className="relative">
            <button
              type="button"
              onClick={() => setProjectMenuOpen((v) => !v)}
              title="切换 / 新建小说"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E8E3D9] bg-white px-2.5 py-1 text-[13px] font-medium text-[#1C1917] shadow-[0_1px_2px_rgba(28,25,23,0.03)] transition hover:bg-[#F7F5F0]"
            >
              <BookOpen size={13} className="text-[#C25934]" />
              <span className="max-w-[148px] truncate">{project?.name ? `《${project.name}》` : '尚未选择小说'}</span>
              <ChevronDown size={12} className="text-[#8C857B]" />
            </button>
            {projectMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setProjectMenuOpen(false)} />
                <div className="absolute left-0 z-40 mt-1.5 w-64 overflow-hidden rounded-xl border border-[#E8E3D9] bg-white py-1 shadow-[0_12px_32px_rgba(28,25,23,0.1)]">
                  <Link
                    href="/"
                    onClick={() => setProjectMenuOpen(false)}
                    className="flex items-center gap-2 border-b border-[#E8E3D9] px-3 py-2 text-[13px] font-medium text-[#1C1917] transition hover:bg-[#F7F5F0]"
                  >
                    <Home size={13} className="text-[#C25934]" />
                    返回全部书架
                  </Link>
                  <div className="px-3 py-1.5 text-[10px] font-medium uppercase tracking-wider text-[#8C857B]">我的小说</div>
                  <div className="max-h-64 overflow-auto">
                    {projects.map((p) => (
                      <div key={p.id} className="group flex items-center">
                        <button
                          type="button"
                          onClick={() => handleSwitchProject(p.id)}
                          className={[
                            'flex flex-1 items-center justify-between gap-2 px-3 py-2 text-left text-[13px] transition hover:bg-[#F7F5F0]',
                            p.id === activeProjectId ? 'font-medium text-[#C25934]' : 'text-[#1C1917]'
                          ].join(' ')}
                        >
                          <span className="truncate">《{p.name}》</span>
                          <span className="shrink-0 text-[10px] text-[#8C857B]">{p.genre || '未分类'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); void handleDeleteProject(p.id, p.name); }}
                          disabled={busyProjectAction === 'delete-' + p.id}
                          title="删除小说"
                          className="mr-1.5 shrink-0 rounded-md p-1 text-[#8C857B] opacity-0 transition hover:bg-[#FDF2F4] hover:text-[#C0394D] group-hover:opacity-100 disabled:opacity-40"
                        >
                          {busyProjectAction === 'delete-' + p.id ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                        </button>
                      </div>
                    ))}
                    {!projects.length && <div className="px-3 py-2 text-xs text-[#8C857B]">暂无小说，点击下方新建。</div>}
                  </div>
                  <div className="mt-1 border-t border-[#E8E3D9] pt-1">
                    <button
                      type="button"
                      onClick={handleOpenNewBookModal}
                      disabled={busyProjectAction === 'create'}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] font-medium text-[#C25934] transition hover:bg-[#FAF0EA] disabled:opacity-50"
                    >
                      <Plus size={13} />
                      新建小说…
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* 中：4 个核心视图 Tab */}
        <nav className="flex shrink-0 items-center gap-0.5 rounded-xl bg-[#EFECE5] p-1">
          {topTabs.map((tab) => {
            const Icon = tab.icon;
            const active = showCanvas && activeTopNav === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleTopNav(tab.key)}
                className={[
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-[12px] font-medium transition',
                  active
                    ? 'bg-white text-[#1C1917] shadow-[0_1px_2px_rgba(28,25,23,0.06)]'
                    : 'text-[#57534E] hover:text-[#1C1917]'
                ].join(' ')}
              >
                <Icon size={13} className={active ? 'text-[#C25934]' : ''} />
                <span className="hidden sm:inline">{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* 右：三态布局 + 更多菜单 */}
        <div className="flex shrink-0 items-center gap-2">
          <div className="flex items-center gap-0.5 rounded-xl bg-[#EFECE5] p-1">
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
                    'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition',
                    active
                      ? 'bg-white text-[#1C1917] shadow-[0_1px_2px_rgba(28,25,23,0.06)]'
                      : 'text-[#57534E] hover:text-[#1C1917]'
                  ].join(' ')}
                >
                  <Icon size={12} />
                  <span className="hidden lg:inline">{opt.label}</span>
                </button>
              );
            })}
          </div>

          <div className="relative">
            <button
              type="button"
              onClick={() => setMoreMenuOpen((v) => !v)}
              title="更多选项"
              className="grid size-8 place-items-center rounded-lg border border-[#E8E3D9] bg-white text-[#57534E] transition hover:bg-[#F7F5F0] hover:text-[#1C1917]"
            >
              <MoreHorizontal size={15} />
            </button>
            {moreMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setMoreMenuOpen(false)} />
                <div className="absolute right-0 z-40 mt-1.5 w-44 overflow-hidden rounded-xl border border-[#E8E3D9] bg-white py-1 shadow-[0_12px_32px_rgba(28,25,23,0.1)]">
                  <Link
                    href={`/projects/${activeProjectId}/revisions`}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      if (studioLayout === 'chat') setStudioLayout('split');
                    }}
                    className="flex items-center gap-2 px-3 py-2 text-[13px] text-[#1C1917] transition hover:bg-[#F7F5F0]"
                  >
                    <GitBranch size={13} className="text-[#57534E]" />
                    修订记录
                  </Link>
                  <Link
                    href={`/projects/${activeProjectId}/settings`}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      if (studioLayout === 'chat') setStudioLayout('split');
                    }}
                    className="flex items-center gap-2 px-3 py-2 text-[13px] text-[#1C1917] transition hover:bg-[#F7F5F0]"
                  >
                    <Settings size={13} className="text-[#57534E]" />
                    项目设置
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setApiModalOpen(true);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-[#1C1917] transition hover:bg-[#F7F5F0]"
                  >
                    <KeyRound size={13} className="text-[#C25934]" />
                    模型与 API 设置
                  </button>
                  <div className="my-1 border-t border-[#E8E3D9]" />
                  <div className="flex items-center gap-2 px-3 py-1.5 text-[11px] text-[#57534E]">
                    <span
                      className={[
                        'size-2 rounded-full',
                        isWorkspaceLoading ? 'bg-[#D97706]' : 'bg-[#2F7D57]'
                      ].join(' ')}
                    />
                    {isWorkspaceLoading ? '正在同步工作区…' : '服务在线'}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {workspaceError && (
        <div className="shrink-0 border-b border-[#F3CFD5] bg-[#FDF2F4] px-4 py-1.5 text-xs text-[#C0394D]">
          {workspaceError}
        </div>
      )}

      {/* 极简双栏主体：左 AI 搭档 ↔ 右 清爽画布 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {showChat && (
          <section
            style={studioLayout === 'split' ? { width: chatWidth } : undefined}
            className={[
              'flex min-h-0 flex-col bg-[#F4F1EA]',
              studioLayout === 'chat' ? 'w-full' : 'shrink-0 border-r border-[#E8E3D9]',
              isResizing ? '' : 'transition-[width] duration-150'
            ].join(' ')}
          >
            <div className={['flex min-h-0 flex-1 flex-col p-3.5', studioLayout === 'chat' ? 'mx-auto w-full max-w-3xl py-5' : ''].join(' ')}>
              {activeProjectId ? (
                <ContextChatPanel projectId={activeProjectId} />
              ) : (
                <div className="flex h-full flex-col items-center justify-center rounded-2xl border border-dashed border-[#D6CFC2] bg-white/70 p-6 text-center">
                  <span className="grid size-10 place-items-center rounded-xl bg-[#FAF0EA] text-[#C25934]">
                    <BookOpen size={18} />
                  </span>
                  <div className="mt-3 text-[14px] font-semibold text-[#1C1917]">还没有打开的小说</div>
                  <p className="mt-1.5 text-xs leading-5 text-[#78716C]">
                    先在书架创建一本小说，即可开启 AI 搭档对话；你也可以先在右侧配置风格包或导入语料库。
                  </p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    <button
                      type="button"
                      onClick={handleOpenNewBookModal}
                      className="inline-flex items-center gap-1 rounded-xl bg-[#1C1917] px-3.5 py-2 text-xs font-medium text-white transition hover:bg-[#292524]"
                    >
                      <Plus size={12} />新建小说
                    </button>
                    <Link
                      href="/"
                      className="inline-flex items-center gap-1 rounded-xl border border-[#E8E3D9] bg-white px-3.5 py-2 text-xs font-medium text-[#57534E] transition hover:bg-[#F7F5F0] hover:text-[#1C1917]"
                    >
                      前往书架
                    </Link>
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        {studioLayout === 'split' && (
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
              'group relative w-[3px] shrink-0 cursor-col-resize bg-transparent transition hover:bg-[#C25934]/35',
              isResizing ? 'bg-[#C25934]/55' : ''
            ].join(' ')}
          >
            <span className="absolute inset-y-0 -left-1 -right-1" />
          </div>
        )}

        {showCanvas && (
          <main key={isStandaloneSubpage ? pathname : activePanel} className="min-h-0 min-w-0 flex-1 overflow-hidden bg-[#FBF9F5]">
            {renderCanvas()}
          </main>
        )}
      </div>

      {/* 轻量级新建小说弹窗 */}
      {newBookOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-[#1C1917]/30 p-4 backdrop-blur-[2px]"
          onClick={() => setNewBookOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-[#E8E3D9] bg-white p-6 shadow-[0_20px_50px_rgba(28,25,23,0.16)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-start justify-between gap-2">
              <div>
                <h2 className="text-[17px] font-semibold text-[#1C1917]">新建小说</h2>
                <p className="mt-0.5 text-xs text-[#78716C]">起个书名即可进入工作台，其他设定随时在对话中补充。</p>
              </div>
              <button
                type="button"
                onClick={() => setNewBookOpen(false)}
                className="rounded-lg p-1 text-[#8C857B] hover:bg-[#F4F1EA] hover:text-[#1C1917]"
              >
                <X size={15} />
              </button>
            </div>
            <form onSubmit={handleSubmitNewBook} className="space-y-4">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-[#44403C]">
                  书名 <span className="text-[#C25934]">*</span>
                </label>
                <input
                  autoFocus
                  value={newBookName}
                  onChange={(e) => setNewBookName(e.target.value)}
                  placeholder="例如：雾港回声、赛博问道…"
                  className="w-full rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-[13.5px] text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[#44403C]">题材（选填）</label>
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
                            ? 'border-[#EED2C3] bg-[#FAF0EA] text-[#C25934]'
                            : 'border-[#E8E3D9] bg-[#FBF9F5] text-[#57534E] hover:text-[#1C1917]'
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
                  className="w-full rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-1.5 text-xs text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-[#44403C]">一句话故事核（选填）</label>
                <textarea
                  value={newBookCore}
                  onChange={(e) => setNewBookCore(e.target.value)}
                  rows={2}
                  placeholder="主角困境或核心反差…"
                  className="w-full resize-none rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-xs leading-5 text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setNewBookOpen(false)}
                  className="rounded-xl border border-[#E8E3D9] bg-white px-3.5 py-1.5 text-xs font-medium text-[#57534E] hover:bg-[#F7F5F0]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={busyProjectAction === 'create'}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-40"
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
    <div className="shrink-0 border-t border-[#E8E3D9]">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between px-3.5 py-2 text-[11px] font-medium text-[#57534E] transition hover:bg-[#EAE5DC]/60"
      >
        <span>章节状态管理</span>
        <span className="text-[#8C857B]">{expanded ? '收起' : '展开'}</span>
      </button>
      {expanded && (
        <div className="max-h-[36vh] space-y-1.5 overflow-auto px-2.5 pb-3">
          {chapters.map((ch) => (
            <div key={ch.id} className="group flex items-center gap-2 rounded-lg border border-[#E8E3D9] bg-white px-2.5 py-1.5">
              <span className="flex-1 truncate text-[12px] text-[#1C1917]">第 {ch.chapterOrder} 章 · {ch.title}</span>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setStatusMenuOpenFor(statusMenuOpenFor === ch.id ? null : ch.id)}
                  className={['inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px]', statusBadge(ch.status)].join(' ')}
                >
                  <span className={['size-1.5 rounded-full', statusDotClass[ch.status]].join(' ')} />
                  {statusText[ch.status]}
                </button>
                {statusMenuOpenFor === ch.id && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setStatusMenuOpenFor(null)} />
                    <div className="absolute right-0 z-40 mt-1 w-24 overflow-hidden rounded-xl border border-[#E8E3D9] bg-white py-1 shadow-lg">
                      {STATUS_OPTIONS.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => onStatusChange(ch.id, opt)}
                          className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] text-[#1C1917] hover:bg-[#F7F5F0]"
                        >
                          <span className={['size-1.5 rounded-full', statusDotClass[opt]].join(' ')} />
                          {statusText[opt]}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => onDelete(ch.id)}
                className="rounded p-1 text-[#8C857B] opacity-0 transition hover:bg-[#FDF2F4] hover:text-[#C0394D] group-hover:opacity-100"
                title="删除章节"
              >
                <Trash2 size={11} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function statusBadge(status: ChapterStatus) {
  switch (status) {
    case 'draft': return 'border-[#DDD6C9] bg-[#F4F1EA] text-[#57534E]';
    case 'reviewing': return 'border-[#F1D59B] bg-[#FEF8EC] text-[#B45309]';
    case 'revised': return 'border-[#CBEAD9] bg-[#ECF7F1] text-[#2F7D57]';
    case 'locked': return 'border-[#DDD6FE] bg-[#F5F3FF] text-[#6D28D9]';
  }
}
