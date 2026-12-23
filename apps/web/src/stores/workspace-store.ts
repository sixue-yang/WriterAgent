import { create } from 'zustand';
import { getProjects, getWorkspace, updateWorkspaceContext } from '@/lib/api/writer-agent-api';
import type {
  ActivePanel,
  AssetSelection,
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

function toMaterialSummary(library: WorkspaceSnapshot['availableMaterialLibraries'][number], projectId: string): MaterialLibrarySummary {
  return { ...library, projectId, state: library.state ?? 'ready' };
}

let contextPersistSeq = 0;

export const useWorkspaceStore = create<WorkspaceStore>((set, get) => ({
  context: initialContext,
  materialLibraries: [],
  availableMaterialLibraries: [],
  isWorkspaceLoading: false,
  assetVersion: 0,
  bumpAssetVersion: (_kind) => set((s) => ({ assetVersion: s.assetVersion + 1 })),
  llmConfigVersion: 0,
  bumpLlmConfigVersion: () => set((s) => ({ llmConfigVersion: s.llmConfigVersion + 1 })),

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
      queuedPrompt: { id: Date.now() + Math.random(), text: trimmed, autoSend },
    }));
  },
  clearQueuedPrompt: () => set({ queuedPrompt: null }),
  canvasFocus: null,
  navigateCanvas: (target) => {
    set((s) => {
      const nextLayout = s.studioLayout === 'chat' ? 'split' : s.studioLayout;
      const nextContext = {
        ...s.context,
        activePanel: target.panel,
        ...(target.chapterId ? { chapterId: target.chapterId } : {}),
      };
      return {
        studioLayout: nextLayout,
        context: nextContext,
        canvasFocus: { ...target, seq: (s.canvasFocus?.seq ?? 0) + 1 },
      };
    });
    void get().persistContext({
      activePanel: target.panel,
      ...(target.chapterId ? { chapterId: target.chapterId } : {}),
    });
  },

  hydrateWorkspace: async (projectId = get().context.projectId) => {
    set({ isWorkspaceLoading: true, workspaceError: undefined });
    if (!projectId) {
      try {
        const projects = await getProjects();
        if (projects.length > 0) {
          const workspace = await getWorkspace(projects[0].id);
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
        set({ isWorkspaceLoading: false, workspaceError: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    try {
      const workspace = await getWorkspace(projectId);
      get().applyWorkspace(workspace);
      set({ isWorkspaceLoading: false });
    } catch (error) {
      try {
        const projects = await getProjects();
        const fallbackProjectId = projects.find((project) => project.id !== projectId)?.id ?? projects[0]?.id;
        if (fallbackProjectId) {
          const workspace = await getWorkspace(fallbackProjectId);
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
      set({ isWorkspaceLoading: false, workspaceError: error instanceof Error ? error.message : String(error) });
    }
  },
  applyWorkspace: (workspace) => set((s) => {
    const sameProject = (s.workspace?.project.id || s.context.projectId) === workspace.project.id;
    const mergedContext = sameProject
      ? {
          ...workspace.context,
          activePanel: s.context.activePanel || workspace.context.activePanel,
          ...(s.context.chapterId && !workspace.context.chapterId ? { chapterId: s.context.chapterId } : {}),
        }
      : workspace.context;
    return {
      workspace: { ...workspace, context: mergedContext },
      context: mergedContext,
      materialLibraries: workspace.materialLibraries.map((library) => toMaterialSummary(library, workspace.project.id)),
      availableMaterialLibraries: workspace.availableMaterialLibraries.map((library) => toMaterialSummary(library, workspace.project.id)),
      workspaceError: undefined,
      assetVersion: s.assetVersion + 1,
    };
  }),
  persistContext: async (patch) => {
    const currentContext = get().context;
    if (isSameContextPatch(currentContext, patch)) return;
    const nextContext = { ...currentContext, ...patch } as WorkspaceContext;
    set((state) => ({
      context: nextContext,
      workspace: state.workspace ? { ...state.workspace, context: nextContext } : state.workspace,
    }));
    if (!nextContext.projectId) return;
    const seq = ++contextPersistSeq;
    try {
      const saved = await updateWorkspaceContext(nextContext.projectId, patch);
      if (seq !== contextPersistSeq) return;
      set((state) => ({
        context: saved,
        workspace: state.workspace ? { ...state.workspace, context: saved } : state.workspace,
      }));
    } catch (error) {
      if (seq !== contextPersistSeq) return;
      set({ workspaceError: error instanceof Error ? error.message : String(error) });
    }
  },
  setActivePanel: (activePanel) => {
    if (get().context.activePanel === activePanel) return;
    void get().persistContext({ activePanel });
  },
  setProject: (projectId) => {
    if (get().context.projectId === projectId) return;
    set((state) => ({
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
  },
  setChapter: (chapterId) => {
    if (get().context.chapterId === chapterId && get().context.activePanel === 'editor') return;
    void get().persistContext({ chapterId, activePanel: 'editor' });
  },
  setSelection: (selectedText, selectedParagraphIds = []) => {
    const context = get().context;
    if (context.selectedText === selectedText && sameStringArray(context.selectedParagraphIds, selectedParagraphIds)) return;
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
  setMaterialLibrarySummaries: (libraries, activateIds) => set((state) => {
    const activeMaterialLibraryIds = activateIds ?? state.context.activeMaterialLibraryIds;
    return {
      availableMaterialLibraries: libraries,
      materialLibraries: libraries.filter((library) => activeMaterialLibraryIds.includes(library.id)),
      context: activateIds ? { ...state.context, activeMaterialLibraryIds } : state.context
    };
  }),
  upsertMaterialLibrary: (library, activate = true) => set((state) => {
    const availableOthers = state.availableMaterialLibraries.filter((item) => item.id !== library.id);
    const activeMaterialLibraryIds = activate
      ? Array.from(new Set([library.id, ...state.context.activeMaterialLibraryIds]))
      : state.context.activeMaterialLibraryIds;
    void get().persistContext({ activeMaterialLibraryIds });
    return {
      availableMaterialLibraries: [library, ...availableOthers],
      materialLibraries: [library, ...state.materialLibraries.filter((item) => item.id !== library.id)],
      context: { ...state.context, activeMaterialLibraryIds }
    };
  }),
  setAgentRun: (agentRunId) => {
    void get().persistContext({ activeAgentRunId: agentRunId });
  }
}));
