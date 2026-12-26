import { create } from 'zustand';
import {
  fetchChatMessages,
  getChapterDetail,
  getFeatureFlags,
  getProjects,
  getReadableErrorMessage,
  getWorkspace,
  listConversations,
  updateFeatureFlags,
  updateWorkspaceContext
} from '@/lib/api/writer-agent-api';
import type {
  ActivePanel,
  AssetSelection,
  ChapterSummary,
  ConversationSummary,
  FeatureFlags,
  FeatureFlagsUpdatePayload,
  MaterialLibrarySummary,
  NarrowDrawerState,
  PolishIntensity,
  SettingsFocusSection,
  WorkbenchTab,
  WorkspaceContext,
  WorkspaceSnapshot
} from '@/types/workspace';

export const POLISH_INTENSITY_STORAGE_KEY = 'writeragent.polishIntensity';

function readStoredPolishIntensity(): PolishIntensity {
  if (typeof window === 'undefined') return 'medium';
  try {
    const raw = window.localStorage.getItem(POLISH_INTENSITY_STORAGE_KEY);
    if (raw === 'light' || raw === 'medium' || raw === 'deep') return raw;
  } catch {
    // 忽略存储读取异常
  }
  return 'medium';
}

export type StudioLayout = 'split' | 'chat' | 'canvas';

export type CanvasFocusTarget = {
  panel: ActivePanel;
  selection?: AssetSelection | null;
  workbenchTab?: WorkbenchTab;
  chapterId?: string;
};

export type LeaveGuardFn = () => Promise<boolean>;

const initialContext: WorkspaceContext = {
  projectId: '',
  activePanel: 'dashboard',
  selectedParagraphIds: [],
  activeMaterialLibraryIds: []
};

export type ChapterContentCacheEntry = {
  content: string;
  updatedAt?: string;
};

type WorkspaceStore = {
  context: WorkspaceContext;
  workspace?: WorkspaceSnapshot;
  materialLibraries: MaterialLibrarySummary[];
  availableMaterialLibraries: MaterialLibrarySummary[];
  isWorkspaceLoading: boolean;
  workspaceError?: string;
  /** 任何资产变更后 +1，面板订阅此版本号触发 re-fetch */
  assetVersion: number;
  bumpAssetVersion: (kind?: string) => void;
  /** 修订记录变更后 +1，触发编辑器待审角标与修订页刷新 */
  revisionVersion: number;
  bumpRevisionVersion: () => void;
  /** LLM API / Key / 模型配置更新后 +1，触发顶栏状态与模型徽标刷新 */
  llmConfigVersion: number;
  bumpLlmConfigVersion: () => void;

  /** v1.2 百章正文按需懒加载缓存（RFC §5.3） */
  chapterContentCache: Record<string, ChapterContentCacheEntry>;
  chapterLoadingId: string | null;
  chapterLoadError: string | null;
  loadChapterContent: (projectId: string, chapterId: string, force?: boolean) => Promise<string>;
  patchLocalChapterContent: (chapterId: string, content: string, updatedAt?: string) => void;

  /** v1.2 轻量 SSE workspace_update 变更域消费（RFC §3.4 & §5.3） */
  applyWorkspaceDomains: (domains: string[], targetId?: string) => void;

  /** v1.2 多会话管理契约（RFC §5.3，供 WT-4 ContextChatPanel 消费） */
  conversations: ConversationSummary[];
  conversationsProjectId?: string | null;
  targetProjectId?: string | null;
  refreshConversations: (projectId: string) => Promise<void>;
  switchConversation: (projectId: string, conversationId: string) => Promise<void>;

  /** v1.1 WT-3 / WT-4 共享契约：编辑器脏态、离开守卫、全局唤起模型设置 */
  editorDirty: boolean;
  setEditorDirty: (dirty: boolean) => void;
  registerLeaveGuard: (fn: LeaveGuardFn | null) => void;
  confirmLeaveIfDirty: () => Promise<boolean>;
  openLlmSettingsModalTrigger: number;
  requestOpenLlmSettings: () => void;

  /** Studio 双栏协同状态 */
  studioLayout: StudioLayout;
  setStudioLayout: (layout: StudioLayout) => void;
  autoFollowCanvas: boolean;
  setAutoFollowCanvas: (follow: boolean) => void;
  queuedPrompt: { id: number; text: string; autoSend: boolean } | null;
  sendPromptToAgent: (text: string, autoSend?: boolean) => void;
  clearQueuedPrompt: () => void;
  canvasFocus: (CanvasFocusTarget & { seq: number }) | null;
  navigateCanvas: (target: CanvasFocusTarget) => void;

  /** v1.3 WT-3 / WT-4 共享契约（RFC §5.3）：润色力度、Feature Flags 热同步、窄屏抽屉与设置区定位 */
  polishIntensity: PolishIntensity;
  setPolishIntensity: (intensity: PolishIntensity) => void;
  featureFlags: FeatureFlags | null;
  featureFlagsLoading: boolean;
  loadFeatureFlags: (force?: boolean) => Promise<FeatureFlags | null>;
  saveFeatureFlags: (patch: FeatureFlagsUpdatePayload) => Promise<FeatureFlags>;
  narrowDrawer: NarrowDrawerState;
  setNarrowDrawer: (drawer: NarrowDrawerState) => void;
  settingsFocusSection: SettingsFocusSection | null;
  navigateToSettingsSection: (section: SettingsFocusSection) => void;
  clearSettingsFocusSection: () => void;

  hydrateWorkspace: (projectId?: string) => Promise<void>;
  applyWorkspace: (workspace: WorkspaceSnapshot) => void;
  updateChapterInWorkspace: (chapter: ChapterSummary) => void;
  persistContext: (patch: Partial<WorkspaceContext>, opts?: { force?: boolean }) => Promise<void>;
  setActivePanel: (activePanel: ActivePanel) => void;
  setProject: (projectId: string) => void;
  setChapter: (chapterId: string) => void;
  setSelection: (selectedText: string, selectedParagraphIds?: string[]) => void;
  clearSelection: () => void;
  setMaterialLibraries: (libraryIds: string[]) => void;
  setMaterialLibrarySummaries: (libraries: MaterialLibrarySummary[], activateIds?: string[]) => void;
  upsertMaterialLibrary: (library: MaterialLibrarySummary, activate?: boolean) => void;
  setAgentRun: (agentRunId?: string) => void;
};

function sameStringArray(left?: string[], right?: string[]) {
  const a = left ?? [];
  const b = right ?? [];
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function isSameContextPatch(context: WorkspaceContext, patch: Partial<WorkspaceContext>) {
  return Object.entries(patch).every(([key, value]) => {
    if (value === undefined) return true;
    const current = context[key as keyof WorkspaceContext];
    if (Array.isArray(value)) return sameStringArray(current as string[] | undefined, value as string[]);
    return current === value;
  });
}

function toMaterialSummary(
  library: WorkspaceSnapshot['availableMaterialLibraries'][number],
  projectId: string
): MaterialLibrarySummary {
  return { ...library, projectId, state: library.state ?? 'ready' };
}

/** 始终基于 chapters 与目标 chapterId 解析唯一的 activeChapter，并优先合并已加载正文，彻底杜绝切章串文。 */
export function resolveActiveChapter(
  workspace: WorkspaceSnapshot | undefined,
  chapterId?: string,
  cache?: Record<string, ChapterContentCacheEntry>
): ChapterSummary | null {
  if (!workspace) return null;
  const enrichWithCache = (chapter: ChapterSummary | null): ChapterSummary | null => {
    if (!chapter) return null;
    if (workspace.activeChapter?.id === chapter.id && workspace.activeChapter.contentLoaded !== false) {
      if (chapter.contentLoaded === false && typeof workspace.activeChapter.content === 'string') {
        return {
          ...chapter,
          content: workspace.activeChapter.content,
          contentLoaded: true
        };
      }
    }
    const cached = cache?.[chapter.id];
    if (
      cached &&
      chapter.contentLoaded === false &&
      (!chapter.updatedAt || !cached.updatedAt || cached.updatedAt === chapter.updatedAt)
    ) {
      return {
        ...chapter,
        content: cached.content,
        contentLoaded: true
      };
    }
    return chapter;
  };

  if (chapterId) {
    const matched = workspace.chapters.find((chapter) => chapter.id === chapterId);
    if (matched) return enrichWithCache(matched);
    if (workspace.activeChapter?.id === chapterId) return enrichWithCache(workspace.activeChapter);
    return null;
  }
  if (workspace.activeChapter) {
    const fresh = workspace.chapters.find((chapter) => chapter.id === workspace.activeChapter?.id);
    return enrichWithCache(fresh ?? workspace.activeChapter);
  }
  return enrichWithCache(workspace.chapters[0] ?? null);
}

let contextPersistSeq = 0;
let hydrateSeq = 0;
let chapterLoadSeq = 0;
let conversationsSeq = 0;
let registeredLeaveGuard: LeaveGuardFn | null = null;

const ASSET_DOMAINS = new Set([
  'project',
  'story_assets',
  'characters',
  'relationships',
  'volumes',
  'chapters',
  'chapter_outlines',
  'foreshadows',
  'timeline',
  'lore',
  'character_states',
  'writing_params'
]);

export const useWorkspaceStore = create<WorkspaceStore>((set, get) => {
  const applyProjectSwitch = (projectId: string) => {
    // 立即作废旧项目在途的 hydrate、懒加载与 context 写回请求
    hydrateSeq += 1;
    contextPersistSeq += 1;
    chapterLoadSeq += 1;
    conversationsSeq += 1;
    set((state) => ({
      workspace: undefined,
      editorDirty: false,
      chapterContentCache: {},
      chapterLoadingId: null,
      chapterLoadError: null,
      conversations: [],
      conversationsProjectId: null,
      targetProjectId: projectId || null,
      context: {
        ...state.context,
        projectId,
        chapterId: undefined,
        conversationId: undefined,
        selectedText: '',
        selectedParagraphIds: [],
        activeMaterialLibraryIds: [],
        activeAgentRunId: undefined,
        activePanel: 'dashboard'
      }
    }));
    void get().hydrateWorkspace(projectId);
  };

  const applyChapterSwitch = (chapterId: string) => {
    set((state) => {
      const nextContext: WorkspaceContext = {
        ...state.context,
        chapterId,
        activePanel: 'editor',
        selectedText: '',
        selectedParagraphIds: []
      };
      const nextActiveChapter = resolveActiveChapter(
        state.workspace,
        chapterId,
        state.chapterContentCache
      );
      return {
        editorDirty: false,
        chapterLoadError: null,
        context: nextContext,
        workspace: state.workspace
          ? {
              ...state.workspace,
              activeChapter: nextActiveChapter,
              context: nextContext
            }
          : state.workspace
      };
    });
    void get().persistContext(
      {
        chapterId,
        activePanel: 'editor',
        selectedText: '',
        selectedParagraphIds: []
      },
      { force: true }
    );
  };

  return {
    context: initialContext,
    materialLibraries: [],
    availableMaterialLibraries: [],
    isWorkspaceLoading: false,
    assetVersion: 0,
    bumpAssetVersion: (_kind) => set((s) => ({ assetVersion: s.assetVersion + 1 })),
    revisionVersion: 0,
    bumpRevisionVersion: () => set((s) => ({ revisionVersion: s.revisionVersion + 1 })),
    llmConfigVersion: 0,
    bumpLlmConfigVersion: () => set((s) => ({ llmConfigVersion: s.llmConfigVersion + 1 })),

    chapterContentCache: {},
    chapterLoadingId: null,
    chapterLoadError: null,

    loadChapterContent: async (projectId, chapterId, force = false) => {
      const state = get();
      const cached = state.chapterContentCache[chapterId];
      const meta = state.workspace?.chapters.find((c) => c.id === chapterId);
      if (!force) {
        if (
          cached &&
          (!meta?.updatedAt || !cached.updatedAt || cached.updatedAt === meta.updatedAt)
        ) {
          if (state.workspace?.activeChapter?.id === chapterId && state.workspace.activeChapter.contentLoaded === false) {
            get().patchLocalChapterContent(chapterId, cached.content, cached.updatedAt);
          }
          return cached.content;
        }
        if (meta && meta.contentLoaded !== false && typeof meta.content === 'string') {
          const content = meta.content;
          set((s) => ({
            chapterContentCache: {
              ...s.chapterContentCache,
              [chapterId]: { content, updatedAt: meta.updatedAt }
            },
            chapterLoadError: null
          }));
          return content;
        }
      }

      const seq = ++chapterLoadSeq;
      set({ chapterLoadingId: chapterId, chapterLoadError: null });
      try {
        const detail = await getChapterDetail(projectId, chapterId);
        if (seq !== chapterLoadSeq || get().context.projectId !== projectId) {
          return detail.content ?? '';
        }
        const normalizedContent = detail.content ?? '';
        const enriched: ChapterSummary = {
          ...detail,
          content: normalizedContent,
          contentLoaded: true
        };
        set((s) => {
          const nextCache: Record<string, ChapterContentCacheEntry> = {
            ...s.chapterContentCache,
            [chapterId]: { content: normalizedContent, updatedAt: detail.updatedAt }
          };
          if (!s.workspace || s.workspace.project.id !== projectId) {
            return {
              chapterContentCache: nextCache,
              chapterLoadingId: s.chapterLoadingId === chapterId ? null : s.chapterLoadingId,
              chapterLoadError: null
            };
          }
          const nextChapters = s.workspace.chapters.map((item) =>
            item.id === chapterId ? { ...item, ...enriched } : item
          );
          const isCurrentActive =
            s.context.chapterId === chapterId || s.workspace.activeChapter?.id === chapterId;
          return {
            chapterContentCache: nextCache,
            chapterLoadingId: s.chapterLoadingId === chapterId ? null : s.chapterLoadingId,
            chapterLoadError: null,
            workspace: {
              ...s.workspace,
              chapters: nextChapters,
              activeChapter: isCurrentActive ? enriched : s.workspace.activeChapter
            }
          };
        });
        return normalizedContent;
      } catch (error) {
        if (seq === chapterLoadSeq && get().context.projectId === projectId) {
          set({
            chapterLoadingId: null,
            chapterLoadError: getReadableErrorMessage(error)
          });
        }
        throw error;
      }
    },

    patchLocalChapterContent: (chapterId, content, updatedAt) =>
      set((s) => {
        const nextCache: Record<string, ChapterContentCacheEntry> = {
          ...s.chapterContentCache,
          [chapterId]: { content, updatedAt: updatedAt ?? s.chapterContentCache[chapterId]?.updatedAt }
        };
        if (!s.workspace) {
          return { chapterContentCache: nextCache };
        }
        const nextChapters = s.workspace.chapters.map((item) =>
          item.id === chapterId
            ? {
                ...item,
                content,
                contentLoaded: true,
                wordCount: content.length,
                ...(updatedAt ? { updatedAt } : {})
              }
            : item
        );
        const isCurrentActive =
          s.context.chapterId === chapterId || s.workspace.activeChapter?.id === chapterId;
        const nextActive = isCurrentActive
          ? nextChapters.find((item) => item.id === chapterId) ??
            (s.workspace.activeChapter
              ? {
                  ...s.workspace.activeChapter,
                  content,
                  contentLoaded: true,
                  wordCount: content.length,
                  ...(updatedAt ? { updatedAt } : {})
                }
              : s.workspace.activeChapter)
          : s.workspace.activeChapter;
        return {
          chapterContentCache: nextCache,
          workspace: {
            ...s.workspace,
            chapters: nextChapters,
            activeChapter: nextActive
          }
        };
      }),

    applyWorkspaceDomains: (domains, targetId) => {
      if (!Array.isArray(domains) || domains.length === 0) return;
      const shouldBumpAssets = domains.some((d) => ASSET_DOMAINS.has(d));
      const shouldBumpRevisions = domains.includes('revisions');
      const hasChaptersDomain = domains.includes('chapters');
      const hasConversationsDomain = domains.includes('conversations');

      set((s) => {
        let nextCache = s.chapterContentCache;
        if (hasChaptersDomain) {
          const invalidateId = targetId ?? s.context.chapterId;
          if (invalidateId && invalidateId in s.chapterContentCache) {
            nextCache = { ...s.chapterContentCache };
            delete nextCache[invalidateId];
          }
        }
        return {
          chapterContentCache: nextCache,
          assetVersion: shouldBumpAssets ? s.assetVersion + 1 : s.assetVersion,
          revisionVersion: shouldBumpRevisions ? s.revisionVersion + 1 : s.revisionVersion
        };
      });

      const current = get();
      const pid = current.context.projectId;
      if (hasChaptersDomain && pid) {
        const activeId = current.context.chapterId ?? current.workspace?.activeChapter?.id;
        if (targetId && activeId && targetId === activeId) {
          void current.loadChapterContent(pid, targetId, true).catch(() => {
            // 局部刷新失败时交由编辑器重试态处理
          });
        }
      }
      if (hasConversationsDomain && pid) {
        void current.refreshConversations(pid).catch(() => {
          // 忽略后台列表刷新瞬时异常
        });
      }
    },

    conversations: [],
    conversationsProjectId: null,
    targetProjectId: null,
    refreshConversations: async (projectId) => {
      if (!projectId) return;
      const seq = ++conversationsSeq;
      try {
        const list = await listConversations(projectId);
        const st = get();
        const liveTarget =
          st.targetProjectId || st.workspace?.project.id || st.context.projectId;
        if (seq !== conversationsSeq || (liveTarget && liveTarget !== projectId)) return;
        set({ conversations: list, conversationsProjectId: projectId });
      } catch {
        // 保持旧列表，由调用方按需展示错误
      }
    },

    switchConversation: async (projectId, conversationId) => {
      if (!projectId || !conversationId) return;
      set((s) => ({
        context: { ...s.context, conversationId },
        workspace: s.workspace
          ? {
              ...s.workspace,
              context: { ...s.workspace.context, conversationId }
            }
          : s.workspace
      }));
      await get().persistContext({ projectId, conversationId }, { force: true });
      try {
        const page = await fetchChatMessages(projectId, { conversationId, limit: 50 });
        if (get().context.projectId !== projectId || get().context.conversationId !== conversationId) {
          return;
        }
        set((s) => ({
          workspace: s.workspace
            ? {
                ...s.workspace,
                messages: page.messages,
                hasMoreMessages: page.hasMore,
                messagesBeforeCursor: page.beforeCursor
              }
            : s.workspace
        }));
      } catch (error) {
        set({ workspaceError: getReadableErrorMessage(error) });
      }
    },

    editorDirty: false,
    setEditorDirty: (editorDirty) => set({ editorDirty }),
    registerLeaveGuard: (fn) => {
      registeredLeaveGuard = fn;
    },
    confirmLeaveIfDirty: async () => {
      if (!get().editorDirty) return true;
      if (!registeredLeaveGuard) return true;
      return registeredLeaveGuard();
    },
    openLlmSettingsModalTrigger: 0,
    requestOpenLlmSettings: () =>
      set((s) => ({ openLlmSettingsModalTrigger: s.openLlmSettingsModalTrigger + 1 })),

    studioLayout: 'split',
    setStudioLayout: (studioLayout) => {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('writeragent.studioLayout', studioLayout);
      }
      set({ studioLayout });
    },
    autoFollowCanvas: true,
    setAutoFollowCanvas: (autoFollowCanvas) =>
      set((s) => ({
        autoFollowCanvas,
        featureFlags: s.featureFlags
          ? { ...s.featureFlags, autoFollowCanvas }
          : s.featureFlags
      })),
    polishIntensity: readStoredPolishIntensity(),
    setPolishIntensity: (polishIntensity) => {
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(POLISH_INTENSITY_STORAGE_KEY, polishIntensity);
        } catch {
          // 忽略浏览器存储异常
        }
      }
      set({ polishIntensity });
    },
    featureFlags: null,
    featureFlagsLoading: false,
    loadFeatureFlags: async (force = false) => {
      const current = get();
      if (!force && current.featureFlags) {
        return current.featureFlags;
      }
      set({ featureFlagsLoading: true });
      try {
        const flags = await getFeatureFlags();
        set({
          featureFlags: flags,
          featureFlagsLoading: false,
          autoFollowCanvas:
            typeof flags.autoFollowCanvas === 'boolean'
              ? flags.autoFollowCanvas
              : get().autoFollowCanvas
        });
        return flags;
      } catch {
        set({ featureFlagsLoading: false });
        return get().featureFlags;
      }
    },
    saveFeatureFlags: async (patch) => {
      const updated = await updateFeatureFlags(patch);
      set({
        featureFlags: updated,
        autoFollowCanvas:
          typeof updated.autoFollowCanvas === 'boolean'
            ? updated.autoFollowCanvas
            : get().autoFollowCanvas
      });
      return updated;
    },
    narrowDrawer: 'none',
    setNarrowDrawer: (narrowDrawer) => set({ narrowDrawer }),
    settingsFocusSection: null,
    navigateToSettingsSection: (section) => {
      set({ settingsFocusSection: section });
      get().navigateCanvas({ panel: 'settings' });
    },
    clearSettingsFocusSection: () => set({ settingsFocusSection: null }),
    queuedPrompt: null,
    sendPromptToAgent: (text, autoSend = true) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      set((s) => ({
        studioLayout: s.studioLayout === 'canvas' ? 'split' : s.studioLayout,
        queuedPrompt: { id: Date.now() + Math.random(), text: trimmed, autoSend }
      }));
    },
    clearQueuedPrompt: () => set({ queuedPrompt: null }),
    canvasFocus: null,
    navigateCanvas: (target) => {
      const patch: Partial<WorkspaceContext> = {
        activePanel: target.panel,
        ...(target.chapterId ? { chapterId: target.chapterId } : {})
      };
      // AC-26：先以 force: true 触发后端持久化，再同步更新本地 studioLayout / canvasFocus，
      // 彻底修复旧版先改本地 context 导致 isSameContextPatch 短路跳过持久化的问题。
      void get().persistContext(patch, { force: true });
      set((s) => {
        const nextLayout = s.studioLayout === 'chat' ? 'split' : s.studioLayout;
        const nextContext: WorkspaceContext = {
          ...s.context,
          ...patch
        };
        const nextWorkspace = s.workspace
          ? {
              ...s.workspace,
              context: nextContext,
              ...(target.chapterId
                ? {
                    activeChapter: resolveActiveChapter(
                      s.workspace,
                      target.chapterId,
                      s.chapterContentCache
                    )
                  }
                : {})
            }
          : s.workspace;
        return {
          studioLayout: nextLayout,
          context: nextContext,
          workspace: nextWorkspace,
          canvasFocus: { ...target, seq: (s.canvasFocus?.seq ?? 0) + 1 }
        };
      });
    },

    hydrateWorkspace: async (projectId = get().context.projectId) => {
      const seq = ++hydrateSeq;
      set({
        isWorkspaceLoading: true,
        workspaceError: undefined,
        targetProjectId: projectId || null
      });
      if (!projectId) {
        try {
          const projects = await getProjects();
          if (seq !== hydrateSeq) return;
          if (projects.length > 0) {
            set({ targetProjectId: projects[0].id });
            const workspace = await getWorkspace(projects[0].id);
            if (seq !== hydrateSeq) return;
            get().applyWorkspace(workspace);
            set({ isWorkspaceLoading: false });
            return;
          }
          set({
            workspace: undefined,
            context: { ...initialContext },
            materialLibraries: [],
            isWorkspaceLoading: false,
            workspaceError: undefined
          });
        } catch (error) {
          if (seq !== hydrateSeq) return;
          set({ isWorkspaceLoading: false, workspaceError: getReadableErrorMessage(error) });
        }
        return;
      }
      try {
        const workspace = await getWorkspace(projectId);
        if (seq !== hydrateSeq) return;
        get().applyWorkspace(workspace);
        set({ isWorkspaceLoading: false });
      } catch (error) {
        if (seq !== hydrateSeq) return;
        try {
          const projects = await getProjects();
          if (seq !== hydrateSeq) return;
          const fallbackProjectId =
            projects.find((project) => project.id !== projectId)?.id ?? projects[0]?.id;
          if (fallbackProjectId) {
            set({ targetProjectId: fallbackProjectId });
            const workspace = await getWorkspace(fallbackProjectId);
            if (seq !== hydrateSeq) return;
            get().applyWorkspace(workspace);
            set({ isWorkspaceLoading: false, workspaceError: undefined });
            return;
          }
          set({
            workspace: undefined,
            context: { ...initialContext },
            materialLibraries: [],
            isWorkspaceLoading: false,
            workspaceError: undefined
          });
          return;
        } catch {
          // 忽略 fallback 失败，保留原始错误信息。
        }
        if (seq !== hydrateSeq) return;
        set({ isWorkspaceLoading: false, workspaceError: getReadableErrorMessage(error) });
      }
    },

    applyWorkspace: (workspace) =>
      set((s) => {
        const sameProject =
          (s.workspace?.project.id || s.context.projectId) === workspace.project.id;
        const baseCache: Record<string, ChapterContentCacheEntry> = sameProject
          ? { ...s.chapterContentCache }
          : {};
        for (const ch of workspace.chapters) {
          if (ch.contentLoaded !== false && typeof ch.content === 'string') {
            baseCache[ch.id] = { content: ch.content, updatedAt: ch.updatedAt };
          }
        }
        if (
          workspace.activeChapter &&
          workspace.activeChapter.contentLoaded !== false &&
          typeof workspace.activeChapter.content === 'string'
        ) {
          baseCache[workspace.activeChapter.id] = {
            content: workspace.activeChapter.content,
            updatedAt: workspace.activeChapter.updatedAt
          };
        }

        const preferredChapterId = sameProject
          ? s.context.chapterId &&
            workspace.chapters.some((c) => c.id === s.context.chapterId)
            ? s.context.chapterId
            : workspace.context.chapterId ?? workspace.activeChapter?.id
          : workspace.context.chapterId ?? workspace.activeChapter?.id;
        const mergedContext: WorkspaceContext = sameProject
          ? {
              ...workspace.context,
              activePanel: s.context.activePanel || workspace.context.activePanel,
              ...(preferredChapterId ? { chapterId: preferredChapterId } : {})
            }
          : {
              ...workspace.context,
              ...(preferredChapterId ? { chapterId: preferredChapterId } : {})
            };
        const syncedActiveChapter = resolveActiveChapter(workspace, mergedContext.chapterId, baseCache);
        const nextConversations = Array.isArray(workspace.conversations)
          ? workspace.conversations
          : sameProject || s.conversationsProjectId === workspace.project.id
            ? s.conversations
            : [];
        return {
          workspace: {
            ...workspace,
            activeChapter: syncedActiveChapter,
            context: mergedContext
          },
          context: mergedContext,
          targetProjectId: workspace.project.id,
          chapterContentCache: baseCache,
          chapterLoadError: sameProject ? s.chapterLoadError : null,
          chapterLoadingId: sameProject ? s.chapterLoadingId : null,
          conversations: nextConversations,
          conversationsProjectId: workspace.project.id,
          materialLibraries: workspace.materialLibraries.map((library) =>
            toMaterialSummary(library, workspace.project.id)
          ),
          availableMaterialLibraries: workspace.availableMaterialLibraries.map((library) =>
            toMaterialSummary(library, workspace.project.id)
          ),
          workspaceError: undefined,
          assetVersion: s.assetVersion + 1
        };
      }),

    updateChapterInWorkspace: (chapter) =>
      set((state) => {
        if (!state.workspace || state.workspace.project.id !== chapter.projectId) {
          return state;
        }
        const normalizedChapter: ChapterSummary =
          chapter.content !== undefined && chapter.contentLoaded === undefined
            ? { ...chapter, contentLoaded: true }
            : chapter;
        const nextCache =
          normalizedChapter.contentLoaded !== false && typeof normalizedChapter.content === 'string'
            ? {
                ...state.chapterContentCache,
                [normalizedChapter.id]: {
                  content: normalizedChapter.content,
                  updatedAt: normalizedChapter.updatedAt
                }
              }
            : state.chapterContentCache;
        const exists = state.workspace.chapters.some((item) => item.id === normalizedChapter.id);
        const nextChapters = exists
          ? state.workspace.chapters.map((item) =>
              item.id === normalizedChapter.id ? normalizedChapter : item
            )
          : [...state.workspace.chapters, normalizedChapter];
        const isCurrentActive =
          state.context.chapterId === normalizedChapter.id ||
          state.workspace.activeChapter?.id === normalizedChapter.id;
        return {
          chapterContentCache: nextCache,
          workspace: {
            ...state.workspace,
            chapters: nextChapters,
            activeChapter: isCurrentActive ? normalizedChapter : state.workspace.activeChapter
          }
        };
      }),

    persistContext: async (patch, opts) => {
      const currentContext = get().context;
      const samePatch = isSameContextPatch(currentContext, patch);
      const nextContext = samePatch
        ? currentContext
        : ({ ...currentContext, ...patch } as WorkspaceContext);
      const targetChapterId = patch.chapterId ?? nextContext.chapterId;

      if (!samePatch || (patch.chapterId && get().workspace?.activeChapter?.id !== patch.chapterId)) {
        set((state) => ({
          context: nextContext,
          workspace: state.workspace
            ? {
                ...state.workspace,
                context: nextContext,
                ...(patch.chapterId !== undefined
                  ? {
                      activeChapter: resolveActiveChapter(
                        state.workspace,
                        targetChapterId,
                        state.chapterContentCache
                      )
                    }
                  : {})
              }
            : state.workspace
        }));
      }

      if (!nextContext.projectId) return;
      if (!opts?.force && samePatch && !patch.chapterId) return;

      const reqProjectId = nextContext.projectId;
      const seq = ++contextPersistSeq;
      try {
        const saved = await updateWorkspaceContext(reqProjectId, patch);
        if (seq !== contextPersistSeq || get().context.projectId !== reqProjectId) return;
        set((state) => {
          const syncedChapter =
            saved.chapterId && state.workspace
              ? resolveActiveChapter(state.workspace, saved.chapterId, state.chapterContentCache)
              : state.workspace?.activeChapter;
          return {
            context: saved,
            workspace: state.workspace
              ? {
                  ...state.workspace,
                  activeChapter: syncedChapter ?? null,
                  context: saved
                }
              : state.workspace
          };
        });
      } catch (error) {
        if (seq !== contextPersistSeq || get().context.projectId !== reqProjectId) return;
        set({ workspaceError: getReadableErrorMessage(error) });
      }
    },

    setActivePanel: (activePanel) => {
      const state = get();
      if (state.context.activePanel === activePanel) return;
      if (state.context.activePanel === 'editor' && activePanel !== 'editor' && state.editorDirty) {
        void get()
          .confirmLeaveIfDirty()
          .then((allowed) => {
            if (!allowed) return;
            set({ editorDirty: false });
            void get().persistContext({ activePanel });
          });
        return;
      }
      void get().persistContext({ activePanel });
    },

    setProject: (projectId) => {
      const state = get();
      if (state.context.projectId === projectId) return;
      if (state.editorDirty) {
        void get()
          .confirmLeaveIfDirty()
          .then((allowed) => {
            if (!allowed) return;
            applyProjectSwitch(projectId);
          });
        return;
      }
      applyProjectSwitch(projectId);
    },

    setChapter: (chapterId) => {
      const state = get();
      const alreadyOnChapter =
        state.context.chapterId === chapterId &&
        state.context.activePanel === 'editor' &&
        state.workspace?.activeChapter?.id === chapterId;
      if (alreadyOnChapter) return;

      const switchingDifferentChapter =
        Boolean(state.context.chapterId) && state.context.chapterId !== chapterId;
      if (switchingDifferentChapter && state.editorDirty) {
        void get()
          .confirmLeaveIfDirty()
          .then((allowed) => {
            if (!allowed) return;
            applyChapterSwitch(chapterId);
          });
        return;
      }
      applyChapterSwitch(chapterId);
    },

    setSelection: (selectedText, selectedParagraphIds = []) => {
      const context = get().context;
      if (
        context.selectedText === selectedText &&
        sameStringArray(context.selectedParagraphIds, selectedParagraphIds)
      ) {
        return;
      }
      void get().persistContext({ selectedText, selectedParagraphIds });
    },

    clearSelection: () => {
      const context = get().context;
      if (!context.selectedText && sameStringArray(context.selectedParagraphIds, [])) return;
      void get().persistContext({ selectedText: '', selectedParagraphIds: [] });
    },

    setMaterialLibraries: (libraryIds) => {
      if (sameStringArray(get().context.activeMaterialLibraryIds, libraryIds)) return;
      void get().persistContext({ activeMaterialLibraryIds: libraryIds });
    },

    setMaterialLibrarySummaries: (libraries, activateIds) =>
      set((state) => {
        const activeMaterialLibraryIds = activateIds ?? state.context.activeMaterialLibraryIds;
        return {
          availableMaterialLibraries: libraries,
          materialLibraries: libraries.filter((library) =>
            activeMaterialLibraryIds.includes(library.id)
          ),
          context: activateIds
            ? { ...state.context, activeMaterialLibraryIds }
            : state.context
        };
      }),

    upsertMaterialLibrary: (library, activate = true) =>
      set((state) => {
        const availableOthers = state.availableMaterialLibraries.filter(
          (item) => item.id !== library.id
        );
        const activeMaterialLibraryIds = activate
          ? Array.from(new Set([library.id, ...state.context.activeMaterialLibraryIds]))
          : state.context.activeMaterialLibraryIds;
        void get().persistContext({ activeMaterialLibraryIds });
        return {
          availableMaterialLibraries: [library, ...availableOthers],
          materialLibraries: [
            library,
            ...state.materialLibraries.filter((item) => item.id !== library.id)
          ],
          context: { ...state.context, activeMaterialLibraryIds }
        };
      }),

    setAgentRun: (agentRunId) => {
      void get().persistContext({ activeAgentRunId: agentRunId });
    }
  };
});
