import { create } from 'zustand';
import {
  getProjects,
  getReadableErrorMessage,
  getWorkspace,
  updateWorkspaceContext
} from '@/lib/api/writer-agent-api';
import type {
  ActivePanel,
  AssetSelection,
  ChapterSummary,
  MaterialLibrarySummary,
  WorkbenchTab,
  WorkspaceContext,
  WorkspaceSnapshot
} from '@/types/workspace';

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
  /** LLM API / Key / 模型配置更新后 +1，触发顶栏状态与模型徽标刷新 */
  llmConfigVersion: number;
  bumpLlmConfigVersion: () => void;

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

  hydrateWorkspace: (projectId?: string) => Promise<void>;
  applyWorkspace: (workspace: WorkspaceSnapshot) => void;
  updateChapterInWorkspace: (chapter: ChapterSummary) => void;
  persistContext: (patch: Partial<WorkspaceContext>) => Promise<void>;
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

/** 始终基于 chapters 与目标 chapterId 解析唯一的 activeChapter，彻底杜绝切章串文。 */
export function resolveActiveChapter(
  workspace: WorkspaceSnapshot | undefined,
  chapterId?: string
): ChapterSummary | null {
  if (!workspace) return null;
  if (chapterId) {
    const matched = workspace.chapters.find((chapter) => chapter.id === chapterId);
    if (matched) return matched;
    if (workspace.activeChapter?.id === chapterId) return workspace.activeChapter;
    return null;
  }
  if (workspace.activeChapter) {
    const fresh = workspace.chapters.find((chapter) => chapter.id === workspace.activeChapter?.id);
    return fresh ?? workspace.activeChapter;
  }
  return workspace.chapters[0] ?? null;
}

let contextPersistSeq = 0;
let hydrateSeq = 0;
let registeredLeaveGuard: LeaveGuardFn | null = null;

export const useWorkspaceStore = create<WorkspaceStore>((set, get) => {
  const applyProjectSwitch = (projectId: string) => {
    // 立即作废旧项目在途的 hydrate 与 context 写回请求
    hydrateSeq += 1;
    contextPersistSeq += 1;
    set((state) => ({
      workspace: undefined,
      editorDirty: false,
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
      const nextActiveChapter = resolveActiveChapter(state.workspace, chapterId);
      return {
        editorDirty: false,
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
    void get().persistContext({
      chapterId,
      activePanel: 'editor',
      selectedText: '',
      selectedParagraphIds: []
    });
  };

  return {
    context: initialContext,
    materialLibraries: [],
    availableMaterialLibraries: [],
    isWorkspaceLoading: false,
    assetVersion: 0,
    bumpAssetVersion: (_kind) => set((s) => ({ assetVersion: s.assetVersion + 1 })),
    llmConfigVersion: 0,
    bumpLlmConfigVersion: () => set((s) => ({ llmConfigVersion: s.llmConfigVersion + 1 })),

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
    setAutoFollowCanvas: (autoFollowCanvas) => set({ autoFollowCanvas }),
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
      set((s) => {
        const nextLayout = s.studioLayout === 'chat' ? 'split' : s.studioLayout;
        const nextContext: WorkspaceContext = {
          ...s.context,
          activePanel: target.panel,
          ...(target.chapterId ? { chapterId: target.chapterId } : {})
        };
        const nextWorkspace = s.workspace
          ? {
              ...s.workspace,
              context: nextContext,
              ...(target.chapterId
                ? { activeChapter: resolveActiveChapter(s.workspace, target.chapterId) }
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
      void get().persistContext({
        activePanel: target.panel,
        ...(target.chapterId ? { chapterId: target.chapterId } : {})
      });
    },

    hydrateWorkspace: async (projectId = get().context.projectId) => {
      const seq = ++hydrateSeq;
      set({ isWorkspaceLoading: true, workspaceError: undefined });
      if (!projectId) {
        try {
          const projects = await getProjects();
          if (seq !== hydrateSeq) return;
          if (projects.length > 0) {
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
        const syncedActiveChapter = resolveActiveChapter(workspace, mergedContext.chapterId);
        return {
          workspace: {
            ...workspace,
            activeChapter: syncedActiveChapter,
            context: mergedContext
          },
          context: mergedContext,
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
        const exists = state.workspace.chapters.some((item) => item.id === chapter.id);
        const nextChapters = exists
          ? state.workspace.chapters.map((item) => (item.id === chapter.id ? chapter : item))
          : [...state.workspace.chapters, chapter];
        const isCurrentActive =
          state.context.chapterId === chapter.id ||
          state.workspace.activeChapter?.id === chapter.id;
        return {
          workspace: {
            ...state.workspace,
            chapters: nextChapters,
            activeChapter: isCurrentActive ? chapter : state.workspace.activeChapter
          }
        };
      }),

    persistContext: async (patch) => {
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
                  ? { activeChapter: resolveActiveChapter(state.workspace, targetChapterId) }
                  : {})
              }
            : state.workspace
        }));
      }

      if (!nextContext.projectId) return;
      if (samePatch && !patch.chapterId) return;

      const reqProjectId = nextContext.projectId;
      const seq = ++contextPersistSeq;
      try {
        const saved = await updateWorkspaceContext(reqProjectId, patch);
        if (seq !== contextPersistSeq || get().context.projectId !== reqProjectId) return;
        set((state) => {
          const syncedChapter =
            saved.chapterId && state.workspace
              ? resolveActiveChapter(state.workspace, saved.chapterId)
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
