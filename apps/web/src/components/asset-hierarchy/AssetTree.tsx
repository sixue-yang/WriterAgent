'use client';

import { useEffect, useState } from 'react';
import {
  BookHeart,
  BookMarked,
  ChevronDown,
  ChevronRight,
  Clock,
  Globe2,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  ScrollText,
  Sparkles,
  Trash2,
  Users
} from 'lucide-react';
import {
  createCharacter,
  createForeshadow,
  createStoryAsset,
  createVolume,
  deleteCharacter,
  deleteForeshadow,
  deleteLoreEntry,
  deleteTimelineEvent,
  deleteVolume,
  getReadableErrorMessage,
  listCharacters,
  listForeshadows,
  listLoreEntries,
  listTimelineEvents,
  listVolumes
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import { useConfirmDanger } from '@/components/ui/confirm-dialog';
import type {
  AssetNodeKind,
  AssetSelection,
  CharacterCard,
  Foreshadow,
  LoreEntry,
  StoryAssetSummary,
  TimelineEvent,
  Volume
} from '@/types/workspace';

type AssetTreeProps = {
  projectId: string;
  selection: AssetSelection | null;
  onSelect: (selection: AssetSelection) => void;
};

export type AssetSectionKey =
  | 'story_core'
  | 'worldbuilding'
  | 'lore'
  | 'timeline'
  | 'character'
  | 'volume'
  | 'foreshadow'
  | 'note';
type StoryAssetType = 'story_core' | 'worldbuilding' | 'note';

/** UI-12 §6.1 锁定 8 分组创作心智顺位 */
export const ASSET_TREE_SECTIONS: ReadonlyArray<AssetSectionKey> = [
  'story_core',
  'worldbuilding',
  'lore',
  'timeline',
  'character',
  'volume',
  'foreshadow',
  'note'
];

export const SECTION_LABEL: Record<AssetSectionKey, string> = {
  story_core: '故事核',
  worldbuilding: '世界观',
  lore: '世界词条',
  timeline: '时间线',
  character: '角色',
  volume: '卷纲',
  foreshadow: '伏笔',
  note: '便签'
};

const SECTION_ICON: Record<AssetSectionKey, typeof Sparkles> = {
  story_core: BookHeart,
  worldbuilding: Globe2,
  lore: BookMarked,
  timeline: Clock,
  character: Users,
  volume: Layers,
  foreshadow: ScrollText,
  note: Sparkles
};

const STORY_ASSET_LABEL: Record<StoryAssetType, string> = {
  story_core: '故事核',
  worldbuilding: '世界观',
  note: '便签'
};

function rowClass(active: boolean) {
  return [
    'group flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] transition',
    active
      ? 'bg-card font-medium text-ink shadow-[0_1px_2px_rgba(28,25,23,0.05)] ring-1 ring-accent-border'
      : 'text-ink-secondary hover:bg-track/80 hover:text-ink'
  ].join(' ');
}

export function AssetTree({ projectId, selection, onSelect }: AssetTreeProps) {
  const { workspace, hydrateWorkspace, assetVersion, bumpAssetVersion } = useWorkspaceStore();
  const { show } = useToast();
  const confirmDanger = useConfirmDanger();

  const storyAssets = workspace?.storyAssets ?? [];

  const [collapsed, setCollapsed] = useState<Set<AssetSectionKey>>(new Set());
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [characters, setCharacters] = useState<CharacterCard[]>([]);
  const [foreshadows, setForeshadows] = useState<Foreshadow[]>([]);
  const [loreEntries, setLoreEntries] = useState<LoreEntry[]>([]);
  const [timelineEvents, setTimelineEvents] = useState<TimelineEvent[]>([]);
  const [isLoadingHier, setIsLoadingHier] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  async function refreshAll() {
    if (!projectId) return;
    setIsLoadingHier(true);
    try {
      const [v, c, f, l, t] = await Promise.all([
        listVolumes(projectId).catch(() => [] as Volume[]),
        listCharacters(projectId).catch(() => [] as CharacterCard[]),
        listForeshadows(projectId).catch(() => [] as Foreshadow[]),
        listLoreEntries(projectId, { limit: 200 }).catch(() => [] as LoreEntry[]),
        listTimelineEvents(projectId).catch(() => [] as TimelineEvent[])
      ]);
      setVolumes(v);
      setCharacters(c);
      setForeshadows(f);
      setLoreEntries(l);
      setTimelineEvents(t);
    } finally {
      setIsLoadingHier(false);
    }
  }

  useEffect(() => {
    if (workspace?.project.id === projectId) void refreshAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, workspace?.project.id, assetVersion]);

  function toggleSection(key: AssetSectionKey) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function assetsByType(type: StoryAssetSummary['type']) {
    return storyAssets
      .filter((asset) => asset.type === type)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }

  const storyCoreAssets = assetsByType('story_core');
  const worldAssets = assetsByType('worldbuilding');
  const noteAssets = assetsByType('note');

  async function handleAddVolume() {
    if (!projectId || busyAction) return;
    setBusyAction('volume');
    try {
      const order = volumes.reduce((max, v) => Math.max(max, v.volumeOrder || 0), 0) + 1;
      const created = await createVolume(projectId, { title: `新卷 ${order}`, volumeOrder: order });
      setVolumes((prev) => [...prev, created]);
      bumpAssetVersion('volumes');
      void hydrateWorkspace(projectId);
      onSelect({ kind: 'volume', id: created.id });
      show('已新建卷', { type: 'success' });
    } catch (e) {
      show('新建卷失败：' + getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleAddCharacter() {
    if (!projectId || busyAction) return;
    setBusyAction('character');
    try {
      const created = await createCharacter(projectId, { name: '新角色', storyRole: 'supporting' });
      setCharacters((prev) => [...prev, created]);
      bumpAssetVersion('characters');
      void hydrateWorkspace(projectId);
      onSelect({ kind: 'character', id: created.id });
      show('已新建角色', { type: 'success' });
    } catch (e) {
      show('新建角色失败：' + getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleAddForeshadow() {
    if (!projectId || busyAction) return;
    setBusyAction('foreshadow');
    try {
      const order = foreshadows.reduce((max, f) => Math.max(max, f.sortOrder || 0), 0) + 1;
      const created = await createForeshadow(projectId, {
        title: '新伏笔',
        code: 'F' + String(order).padStart(3, '0'),
        layer: 'mid',
        status: 'untriggered',
        sortOrder: order
      });
      setForeshadows((prev) => [...prev, created]);
      bumpAssetVersion('foreshadows');
      void hydrateWorkspace(projectId);
      onSelect({ kind: 'foreshadow', id: created.id });
      show('已新建伏笔', { type: 'success' });
    } catch (e) {
      show('新建伏笔失败：' + getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleAddStoryAsset(type: StoryAssetType) {
    if (!projectId || busyAction) return;
    setBusyAction(type);
    const label = STORY_ASSET_LABEL[type];
    try {
      const created = await createStoryAsset(projectId, { type, title: `新${label}`, content: '' });
      void hydrateWorkspace(projectId);
      onSelect({ kind: type, id: created.id });
      show(`已新建${label}`, { type: 'success' });
    } catch (e) {
      show(`新建${label}失败：` + getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDelete(kind: AssetNodeKind, id: string, label: string) {
    if (!projectId) return;
    const title =
      kind === 'lore'
        ? `删除词条「${label}」？`
        : kind === 'timeline'
          ? `删除时间线事件「${label}」？`
          : kind === 'foreshadow'
            ? `删除伏笔「${label}」？`
            : `删除「${label}」？`;
    const ok = await confirmDanger(title, '此操作不可撤销。', '确认删除');
    if (!ok) return;
    setBusyAction(id);
    try {
      if (kind === 'volume') {
        await deleteVolume(projectId, id);
        setVolumes((prev) => prev.filter((v) => v.id !== id));
      } else if (kind === 'character') {
        await deleteCharacter(projectId, id);
        setCharacters((prev) => prev.filter((c) => c.id !== id));
      } else if (kind === 'foreshadow') {
        await deleteForeshadow(projectId, id);
        setForeshadows((prev) => prev.filter((f) => f.id !== id));
      } else if (kind === 'lore') {
        await deleteLoreEntry(projectId, id);
        setLoreEntries((prev) => prev.filter((l) => l.id !== id));
      } else if (kind === 'timeline') {
        await deleteTimelineEvent(projectId, id);
        setTimelineEvents((prev) => prev.filter((t) => t.id !== id));
      }
      bumpAssetVersion(kind);
      await hydrateWorkspace(projectId);
      show('已删除', { type: 'success' });
    } catch (e) {
      show('删除失败：' + getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setBusyAction(null);
    }
  }

  function renderStoryAssetRow(asset: StoryAssetSummary, kind: AssetNodeKind) {
    const active = selection?.kind === kind && selection.id === asset.id;
    return (
      <button
        key={asset.id}
        type="button"
        onClick={() => onSelect({ kind, id: asset.id })}
        className={rowClass(active)}
      >
        <span className="size-1.5 shrink-0 rounded-full bg-accent/65" />
        <span className="truncate">{asset.title || '未命名'}</span>
      </button>
    );
  }

  function sectionHeader(
    key: AssetSectionKey,
    count: number,
    onAdd?: () => void,
    addLabel?: string,
    onOpenPanel?: () => void
  ) {
    const Icon = SECTION_ICON[key];
    const isCollapsed = collapsed.has(key);
    return (
      <div className="flex items-center justify-between gap-1 px-1.5 py-1">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <button
            type="button"
            onClick={() => toggleSection(key)}
            aria-label={isCollapsed ? `展开${SECTION_LABEL[key]}` : `收起${SECTION_LABEL[key]}`}
            className="rounded p-0.5 text-ink-muted transition hover:bg-track hover:text-ink"
          >
            {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          </button>
          <button
            type="button"
            onClick={() => (onOpenPanel ? onOpenPanel() : toggleSection(key))}
            className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-semibold text-ink-secondary transition hover:text-ink"
          >
            <Icon size={12} className="shrink-0 text-ink-muted" />
            <span className="truncate">{SECTION_LABEL[key]}</span>
            <span className="font-normal text-ink-muted">{count}</span>
          </button>
        </div>
        {onAdd && (
          <button
            type="button"
            onClick={onAdd}
            disabled={!!busyAction}
            title={addLabel ?? '新增'}
            aria-label={addLabel ?? '新增'}
            className="shrink-0 rounded p-0.5 text-ink-muted transition hover:bg-track hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Plus size={12} />
          </button>
        )}
      </div>
    );
  }

  const deleteBtnCls =
    'ml-0.5 shrink-0 rounded p-1 text-ink-muted opacity-100 transition hover:bg-danger-soft hover:text-danger focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100';

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
        <span className="text-[12.5px] font-semibold text-ink">设定目录</span>
        <button
          type="button"
          onClick={() => void refreshAll()}
          disabled={isLoadingHier}
          title={isLoadingHier ? '正在刷新设定目录…' : '刷新'}
          aria-label="刷新设定目录"
          className="rounded p-1 text-ink-muted transition hover:bg-track hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
        >
          {isLoadingHier ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-auto p-2">
        {/* 1. 故事核 */}
        <section className="space-y-0.5">
          {sectionHeader('story_core', storyCoreAssets.length, () => void handleAddStoryAsset('story_core'), '新建故事核')}
          {!collapsed.has('story_core') && (
            <div className="space-y-0.5 pl-1">
              {storyCoreAssets.map((asset) => renderStoryAssetRow(asset, 'story_core'))}
              {!storyCoreAssets.length && <div className="px-2 py-0.5 text-[11px] text-ink-muted">暂无</div>}
            </div>
          )}
        </section>

        {/* 2. 世界观 */}
        <section className="space-y-0.5">
          {sectionHeader('worldbuilding', worldAssets.length, () => void handleAddStoryAsset('worldbuilding'), '新建世界观')}
          {!collapsed.has('worldbuilding') && (
            <div className="space-y-0.5 pl-1">
              {worldAssets.map((asset) => renderStoryAssetRow(asset, 'worldbuilding'))}
              {!worldAssets.length && <div className="px-2 py-0.5 text-[11px] text-ink-muted">暂无</div>}
            </div>
          )}
        </section>

        {/* 3. 世界词条（v1.2 UI-12） */}
        <section className="space-y-0.5">
          {sectionHeader(
            'lore',
            loreEntries.length,
            () => onSelect({ kind: 'lore', id: '__new__' }),
            '新建世界词条',
            () => onSelect({ kind: 'lore', id: '__all__' })
          )}
          {!collapsed.has('lore') && (
            <div className="space-y-0.5 pl-1">
              {loreEntries.map((entry) => {
                const active = selection?.kind === 'lore' && selection.id === entry.id;
                return (
                  <div key={entry.id} className="group flex items-center">
                    <button
                      type="button"
                      onClick={() => onSelect({ kind: 'lore', id: entry.id })}
                      className={rowClass(active) + ' flex-1'}
                    >
                      <span
                        className={[
                          'size-1.5 shrink-0 rounded-full',
                          entry.isCoreRule ? 'bg-accent' : 'bg-ink-muted/70'
                        ].join(' ')}
                      />
                      <span className="truncate">{entry.name || '未命名词条'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete('lore', entry.id, entry.name || '该词条')}
                      className={deleteBtnCls}
                      title="删除词条"
                      aria-label={`删除词条 ${entry.name}`}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })}
              {!loreEntries.length && (
                <button
                  type="button"
                  onClick={() => onSelect({ kind: 'lore', id: '__all__' })}
                  className="block w-full rounded-lg px-2 py-0.5 text-left text-[11px] text-ink-muted transition hover:bg-track/70 hover:text-accent"
                >
                  暂无 · 点击管理词条
                </button>
              )}
            </div>
          )}
        </section>

        {/* 4. 时间线（v1.2 UI-12） */}
        <section className="space-y-0.5">
          {sectionHeader(
            'timeline',
            timelineEvents.length,
            () => onSelect({ kind: 'timeline', id: '__new__' }),
            '新建时间线事件',
            () => onSelect({ kind: 'timeline', id: '__all__' })
          )}
          {!collapsed.has('timeline') && (
            <div className="space-y-0.5 pl-1">
              {timelineEvents.map((ev) => {
                const active = selection?.kind === 'timeline' && selection.id === ev.id;
                return (
                  <div key={ev.id} className="group flex items-center">
                    <button
                      type="button"
                      onClick={() => onSelect({ kind: 'timeline', id: ev.id })}
                      className={rowClass(active) + ' flex-1'}
                    >
                      <span className="size-1.5 shrink-0 rounded-full bg-warn/80" />
                      <span className="truncate">{ev.title || '未命名事件'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete('timeline', ev.id, ev.title || '该事件')}
                      className={deleteBtnCls}
                      title="删除时间线事件"
                      aria-label={`删除时间线事件 ${ev.title}`}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })}
              {!timelineEvents.length && (
                <button
                  type="button"
                  onClick={() => onSelect({ kind: 'timeline', id: '__all__' })}
                  className="block w-full rounded-lg px-2 py-0.5 text-left text-[11px] text-ink-muted transition hover:bg-track/70 hover:text-accent"
                >
                  暂无 · 点击打开时间线
                </button>
              )}
            </div>
          )}
        </section>

        {/* 5. 角色 */}
        <section className="space-y-0.5">
          {sectionHeader('character', characters.length, () => void handleAddCharacter(), '新建角色')}
          {!collapsed.has('character') && (
            <div className="space-y-0.5 pl-1">
              {characters.map((c) => {
                const active = selection?.kind === 'character' && selection.id === c.id;
                return (
                  <div key={c.id} className="group flex items-center">
                    <button
                      type="button"
                      onClick={() => onSelect({ kind: 'character', id: c.id })}
                      className={rowClass(active) + ' flex-1'}
                    >
                      <span className="size-1.5 shrink-0 rounded-full bg-danger/70" />
                      <span className="truncate">{c.name || '未命名'}</span>
                      {c.storyRole && (
                        <span className="ml-auto text-[11px] text-ink-muted">{roleLabel(c.storyRole)}</span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete('character', c.id, c.name || '该角色')}
                      className={deleteBtnCls}
                      title="删除角色"
                      aria-label={`删除角色 ${c.name}`}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })}
              {!characters.length && <div className="px-2 py-0.5 text-[11px] text-ink-muted">暂无</div>}
            </div>
          )}
        </section>

        {/* 6. 卷纲 */}
        <section className="space-y-0.5">
          {sectionHeader('volume', volumes.length, () => void handleAddVolume(), '新建卷')}
          {!collapsed.has('volume') && (
            <div className="space-y-0.5 pl-1">
              {volumes.map((v) => {
                const active = selection?.kind === 'volume' && selection.id === v.id;
                return (
                  <div key={v.id} className="group flex items-center">
                    <button
                      type="button"
                      onClick={() => onSelect({ kind: 'volume', id: v.id })}
                      className={rowClass(active) + ' flex-1'}
                    >
                      <span className="size-1.5 shrink-0 rounded-full bg-locked/70" />
                      <span className="truncate">第 {v.volumeOrder} 卷 · {v.title || '未命名'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete('volume', v.id, v.title || '该卷')}
                      className={deleteBtnCls}
                      title="删除卷"
                      aria-label={`删除第 ${v.volumeOrder} 卷`}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })}
              {!volumes.length && <div className="px-2 py-0.5 text-[11px] text-ink-muted">暂无</div>}
            </div>
          )}
        </section>

        {/* 7. 伏笔 */}
        <section className="space-y-0.5">
          {sectionHeader(
            'foreshadow',
            foreshadows.length,
            () => void handleAddForeshadow(),
            '新建伏笔',
            () => onSelect({ kind: 'foreshadow', id: '__board__' })
          )}
          {!collapsed.has('foreshadow') && (
            <div className="space-y-0.5 pl-1">
              {foreshadows.map((f) => {
                const active = selection?.kind === 'foreshadow' && selection.id === f.id;
                return (
                  <div key={f.id} className="group flex items-center">
                    <button
                      type="button"
                      onClick={() => onSelect({ kind: 'foreshadow', id: f.id })}
                      className={rowClass(active) + ' flex-1'}
                    >
                      <span className={['size-1.5 shrink-0 rounded-full', foreshadowDot(f.status)].join(' ')} />
                      <span className="truncate">{f.code || '·'} {f.title || '未命名'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete('foreshadow', f.id, f.title || '该伏笔')}
                      className={deleteBtnCls}
                      title="删除伏笔"
                      aria-label={`删除伏笔 ${f.title}`}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })}
              {!foreshadows.length && (
                <button
                  type="button"
                  onClick={() => onSelect({ kind: 'foreshadow', id: '__board__' })}
                  className="block w-full rounded-lg px-2 py-0.5 text-left text-[11px] text-ink-muted transition hover:bg-track/70 hover:text-accent"
                >
                  暂无 · 点击打开伏笔看板
                </button>
              )}
            </div>
          )}
        </section>

        {/* 8. 便签 */}
        <section className="space-y-0.5">
          {sectionHeader('note', noteAssets.length, () => void handleAddStoryAsset('note'), '新建便签')}
          {!collapsed.has('note') && (
            <div className="space-y-0.5 pl-1">
              {noteAssets.map((asset) => renderStoryAssetRow(asset, 'note'))}
              {!noteAssets.length && <div className="px-2 py-0.5 text-[11px] text-ink-muted">暂无</div>}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function roleLabel(role: string) {
  switch (role) {
    case 'protagonist': return '主角';
    case 'deuteragonist': return '重要配角';
    case 'antagonist': return '反派';
    case 'supporting': return '配角';
    case 'minor': return '龙套';
    default: return role;
  }
}

function foreshadowDot(status: string) {
  switch (status) {
    case 'resolved': return 'bg-success';
    case 'planted': return 'bg-accent';
    case 'advancing': return 'bg-warn';
    case 'deferred': return 'bg-locked';
    case 'abandoned': return 'bg-danger';
    default: return 'bg-ink-muted';
  }
}
