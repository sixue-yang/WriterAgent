'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { BookOpen, ClipboardList, FileText, Info, Layers, Loader2, PanelLeft, Plus } from 'lucide-react';
import { BookOutlineEditor } from '@/components/asset-hierarchy/BookOutlineEditor';
import { ChapterOutlineEditor } from '@/components/asset-hierarchy/ChapterOutlineEditor';
import { VolumeOutlineEditor } from '@/components/asset-hierarchy/VolumeOutlineEditor';
import {
  createVolume,
  getReadableErrorMessage,
  listVolumes
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import { useConfirm } from '@/components/ui/confirm-dialog';
import type { AssetSelection, ChapterSummary, Volume, WorkbenchTab } from '@/types/workspace';

export const VOLUME_UNASSIGNED_FALLBACK_HINT = '当前章节暂未分卷，正在展示第 1 卷卷纲';
export const VOLUME_EMPTY_STATE_COPY = '这本书还没有分卷，建一卷来统筹主线节奏吧';

/**
 * AC-17 / UI-09 §3.2：写作页「卷纲」Tab 自动定位目标分卷。
 * 优先级：显式选中的分卷 > 当前章节所属分卷 > 第一卷（并提示当前章未分卷）。
 */
export function resolveVolumeTabSelection(opts: {
  volumes: ReadonlyArray<Pick<Volume, 'id' | 'volumeOrder'>>;
  chapters: ReadonlyArray<Pick<ChapterSummary, 'id' | 'volumeId'>>;
  activeChapterId?: string | null;
  explicitVolumeId?: string | null;
}): { volumeId: string | null; usedFirstVolumeFallback: boolean } {
  const { volumes, chapters, activeChapterId, explicitVolumeId } = opts;
  if (volumes.length === 0) {
    return { volumeId: null, usedFirstVolumeFallback: false };
  }
  if (explicitVolumeId && volumes.some((v) => v.id === explicitVolumeId)) {
    return { volumeId: explicitVolumeId, usedFirstVolumeFallback: false };
  }
  const activeChapter = activeChapterId
    ? chapters.find((ch) => ch.id === activeChapterId)
    : undefined;
  if (activeChapter?.volumeId && volumes.some((v) => v.id === activeChapter.volumeId)) {
    return { volumeId: activeChapter.volumeId, usedFirstVolumeFallback: false };
  }
  const sorted = [...volumes].sort((a, b) => a.volumeOrder - b.volumeOrder);
  return {
    volumeId: sorted[0]?.id ?? null,
    usedFirstVolumeFallback: Boolean(activeChapter && !activeChapter.volumeId)
  };
}

type WorkbenchMainProps = {
  projectId: string;
  chapterId?: string | null;
  selection: AssetSelection | null;
  volumes?: Volume[];
  chapters?: ChapterSummary[];
  onCreateVolume?: () => Promise<Volume | null>;
  bodyContent: ReactNode;
  outlineHeaderExtra?: ReactNode;
  bodyHeaderExtra?: ReactNode;
  tab?: WorkbenchTab;
  onTabChange?: (tab: WorkbenchTab) => void;
  chapterTreeOpen?: boolean;
  onToggleChapterTree?: () => void;
};

const TABS: Array<{ key: WorkbenchTab; label: string; icon: typeof FileText }> = [
  { key: 'body', label: '正文', icon: FileText },
  { key: 'chapterOutline', label: '章纲', icon: ClipboardList },
  { key: 'volumeOutline', label: '卷纲', icon: Layers },
  { key: 'bookOutline', label: '总纲', icon: BookOpen }
];

/** 暖白纸感写作主区：切 Tab 保活正文编辑器 + 脏态拦截 + 卷纲直达选卷无死胡同。 */
export function WorkbenchMain({
  projectId,
  chapterId,
  selection,
  volumes: volumesProp,
  chapters: chaptersProp,
  onCreateVolume,
  bodyContent,
  outlineHeaderExtra,
  bodyHeaderExtra,
  tab: tabProp,
  onTabChange,
  chapterTreeOpen,
  onToggleChapterTree
}: WorkbenchMainProps) {
  const { workspace, assetVersion, bumpAssetVersion } = useWorkspaceStore();
  const { show } = useToast();
  const confirm = useConfirm();

  const [internalTab, setInternalTab] = useState<WorkbenchTab>('body');
  const [isSwitchingTab, setIsSwitchingTab] = useState(false);
  const [fetchedVolumes, setFetchedVolumes] = useState<Volume[]>([]);
  const [selectedVolumeId, setSelectedVolumeId] = useState<string | null>(null);
  const [volumeDirty, setVolumeDirty] = useState(false);
  const [creatingVolume, setCreatingVolume] = useState(false);

  const tab = tabProp ?? internalTab;
  const chapters = chaptersProp ?? workspace?.chapters ?? [];
  const volumes = useMemo(
    () =>
      [...(volumesProp ?? fetchedVolumes)].sort((a, b) => a.volumeOrder - b.volumeOrder),
    [volumesProp, fetchedVolumes]
  );

  // 若父组件未传 volumes，则自行拉取并随 assetVersion 同步
  useEffect(() => {
    if (volumesProp !== undefined || !projectId) return;
    let cancelled = false;
    void listVolumes(projectId)
      .then((list) => {
        if (!cancelled) setFetchedVolumes(list);
      })
      .catch(() => {
        if (!cancelled) setFetchedVolumes([]);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, volumesProp, assetVersion]);

  const commitTab = (next: WorkbenchTab) => {
    onTabChange?.(next);
    setInternalTab(next);
  };

  const requestTabChange = async (next: WorkbenchTab) => {
    if (next === tab || isSwitchingTab) return;
    if (tab === 'body' && next !== 'body') {
      const store = useWorkspaceStore.getState();
      if (store.editorDirty) {
        setIsSwitchingTab(true);
        try {
          const allowed = await store.confirmLeaveIfDirty();
          if (!allowed) return;
        } finally {
          setIsSwitchingTab(false);
        }
      }
    }
    if (tab === 'volumeOutline' && next !== 'volumeOutline' && volumeDirty) {
      const allowed = await confirm({
        title: '离开卷纲编辑？',
        body: '当前卷纲尚有未保存的修改，切换视图将丢失未保存内容。',
        confirmLabel: '放弃并离开',
        cancelLabel: '继续编辑',
        danger: true
      });
      if (!allowed) return;
      setVolumeDirty(false);
    }
    commitTab(next);
  };

  useEffect(() => {
    if (selection?.kind === 'volume') {
      setSelectedVolumeId(selection.id);
      void requestTabChange('volumeOutline');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);

  useEffect(() => {
    if (tabProp) setInternalTab(tabProp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabProp]);

  // 切章或切到卷纲 Tab 时自动定位到当前章所属卷
  useEffect(() => {
    if (tab !== 'volumeOutline') return;
    const resolved = resolveVolumeTabSelection({
      volumes,
      chapters,
      activeChapterId: chapterId,
      explicitVolumeId:
        selection?.kind === 'volume'
          ? selection.id
          : selectedVolumeId && volumes.some((v) => v.id === selectedVolumeId)
            ? selectedVolumeId
            : null
    });
    if (resolved.volumeId !== selectedVolumeId) {
      setSelectedVolumeId(resolved.volumeId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, chapterId, volumes]);

  const resolvedVolume = useMemo(
    () =>
      resolveVolumeTabSelection({
        volumes,
        chapters,
        activeChapterId: chapterId,
        explicitVolumeId: selectedVolumeId
      }),
    [volumes, chapters, chapterId, selectedVolumeId]
  );

  const chapterCountByVolume = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ch of chapters) {
      if (ch.volumeId) {
        counts.set(ch.volumeId, (counts.get(ch.volumeId) ?? 0) + 1);
      }
    }
    return counts;
  }, [chapters]);

  const handleSelectVolume = useCallback(
    async (nextVolumeId: string) => {
      if (!nextVolumeId || nextVolumeId === resolvedVolume.volumeId) return;
      if (volumeDirty) {
        const allowed = await confirm({
          title: '切换正在编辑的分卷？',
          body: '当前卷纲尚有未保存的修改，切换分卷将丢失未保存内容。',
          confirmLabel: '放弃并切换',
          cancelLabel: '继续编辑',
          danger: true
        });
        if (!allowed) return;
      }
      setVolumeDirty(false);
      setSelectedVolumeId(nextVolumeId);
    },
    [confirm, resolvedVolume.volumeId, volumeDirty]
  );

  const handleCreateNewVolume = useCallback(async () => {
    if (!projectId || creatingVolume) return;
    if (volumeDirty) {
      const allowed = await confirm({
        title: '新建分卷并切换？',
        body: '当前卷纲尚有未保存的修改，继续将丢失未保存内容。',
        confirmLabel: '放弃并新建',
        cancelLabel: '继续编辑',
        danger: true
      });
      if (!allowed) return;
    }
    setCreatingVolume(true);
    try {
      let created: Volume | null = null;
      if (onCreateVolume) {
        created = await onCreateVolume();
      } else {
        const nextOrder = volumes.reduce((max, v) => Math.max(max, v.volumeOrder || 0), 0) + 1;
        created = await createVolume(projectId, {
          title: `第${nextOrder}卷`,
          volumeOrder: nextOrder
        });
        setFetchedVolumes((prev) => [...prev, created!]);
        bumpAssetVersion('volumes');
        show(`已新建第 ${created.volumeOrder} 卷`, { type: 'success' });
      }
      if (created) {
        setVolumeDirty(false);
        setSelectedVolumeId(created.id);
      }
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setCreatingVolume(false);
    }
  }, [bumpAssetVersion, confirm, creatingVolume, onCreateVolume, projectId, show, volumeDirty, volumes]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-paper px-4">
        {onToggleChapterTree && (
          <button
            type="button"
            onClick={onToggleChapterTree}
            title={chapterTreeOpen ? '收起章节目录' : '展开章节目录'}
            className={[
              'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-xs font-medium transition',
              chapterTreeOpen
                ? 'bg-parchment text-ink'
                : 'text-ink-secondary hover:bg-track hover:text-ink'
            ].join(' ')}
          >
            <PanelLeft size={13} />
            <span>目录</span>
          </button>
        )}

        <div className="flex items-center gap-0.5 rounded-lg bg-track p-0.5 text-xs">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                disabled={isSwitchingTab}
                onClick={() => void requestTabChange(t.key)}
                title={isSwitchingTab ? '正在保存当前章节，请稍候…' : undefined}
                className={[
                  'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition disabled:cursor-not-allowed disabled:opacity-50',
                  active ? 'bg-card text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
                ].join(' ')}
              >
                <Icon size={12} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          {tab === 'body' && bodyHeaderExtra}
          {tab === 'chapterOutline' && outlineHeaderExtra}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-hidden">
        {/* 正文编辑器保持常驻挂载，切换至大纲子 Tab 时仅隐藏不卸载，避免丢失编辑器态与草稿 */}
        <div
          className={tab === 'body' ? 'h-full overflow-auto' : 'hidden'}
          aria-hidden={tab !== 'body'}
        >
          {bodyContent}
        </div>

        {tab === 'chapterOutline' &&
          (chapterId ? (
            <ChapterOutlineEditor projectId={projectId} chapterId={chapterId} />
          ) : (
            <EmptyState
              icon={<ClipboardList size={26} className="text-border-strong" />}
              text="先点左上「目录」选择章节，或点击「新章」创建第一章。"
            />
          ))}

        {/* AC-17 / UI-09 §3.2：写作页「卷纲」Tab 直达头栏与 0 卷空态（彻底消灭跨页死胡同） */}
        {tab === 'volumeOutline' &&
          (volumes.length > 0 && resolvedVolume.volumeId ? (
            <div className="flex h-full min-h-0 flex-col bg-paper">
              <div className="flex flex-wrap items-center gap-2.5 border-b border-border bg-card px-5 py-2.5">
                <span className="text-xs font-medium text-ink-secondary">正在编辑分卷：</span>
                <select
                  value={resolvedVolume.volumeId}
                  onChange={(e) => void handleSelectVolume(e.target.value)}
                  aria-label="选择要编辑的分卷"
                  className="max-w-[280px] rounded-xl border border-border-strong bg-paper px-3 py-1.5 text-xs font-medium text-ink outline-none focus:border-accent/60"
                >
                  {volumes.map((v) => {
                    const count = chapterCountByVolume.get(v.id) ?? 0;
                    return (
                      <option key={v.id} value={v.id}>
                        第 {v.volumeOrder} 卷 · {v.title || '未命名'} ({count}章)
                      </option>
                    );
                  })}
                </select>
                <button
                  type="button"
                  onClick={() => void handleCreateNewVolume()}
                  disabled={creatingVolume}
                  title={creatingVolume ? '正在创建新分卷…' : '新建一个分卷'}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-border bg-paper px-2.5 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {creatingVolume ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Plus size={12} />
                  )}
                  新建分卷
                </button>
                {resolvedVolume.usedFirstVolumeFallback && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-border bg-parchment px-2.5 py-0.5 text-[11px] text-ink-muted">
                    <Info size={11} className="shrink-0 text-accent" />
                    {VOLUME_UNASSIGNED_FALLBACK_HINT}
                  </span>
                )}
              </div>
              <div className="min-h-0 flex-1 overflow-hidden">
                <VolumeOutlineEditor
                  projectId={projectId}
                  volumeId={resolvedVolume.volumeId}
                  hideHeader
                  onDirtyChange={setVolumeDirty}
                />
              </div>
            </div>
          ) : (
            <div className="grid h-full place-items-center bg-paper p-6">
              <div className="max-w-sm rounded-2xl border border-border bg-card p-6 text-center shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
                <span className="mx-auto grid size-10 place-items-center rounded-xl bg-accent-soft text-accent">
                  <Layers size={18} />
                </span>
                <p className="mt-3 text-[13px] leading-6 text-ink-secondary">
                  {VOLUME_EMPTY_STATE_COPY}
                </p>
                <button
                  type="button"
                  onClick={() => void handleCreateNewVolume()}
                  disabled={creatingVolume || !projectId}
                  title={!projectId ? '请先打开一部作品' : '创建本书第一卷'}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {creatingVolume ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Plus size={13} />
                  )}
                  新建第一卷
                </button>
              </div>
            </div>
          ))}

        {tab === 'bookOutline' && <BookOutlineEditor projectId={projectId} assetType="outline" />}
      </div>
    </div>
  );
}

function EmptyState({ icon, text }: { icon: ReactNode; text: string }) {
  return (
    <div className="grid h-full place-items-center p-6 text-center">
      <div className="space-y-2">
        <div className="flex justify-center">{icon}</div>
        <div className="text-xs leading-5 text-ink-muted">{text}</div>
      </div>
    </div>
  );
}
