'use client';

import { useEffect, useState } from 'react';
import {
  BookHeart,
  ChevronDown,
  ChevronRight,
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
  deleteVolume,
  listCharacters,
  listForeshadows,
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
  StoryAssetSummary,
  Volume
} from '@/types/workspace';

type AssetTreeProps = {
  projectId: string;
  selection: AssetSelection | null;
  onSelect: (selection: AssetSelection) => void;
};

type SectionKey = 'story_core' | 'worldbuilding' | 'character' | 'volume' | 'foreshadow' | 'note';
type StoryAssetType = 'story_core' | 'worldbuilding' | 'note';

const SECTION_LABEL: Record<SectionKey, string> = {
  story_core: '故事核',
  worldbuilding: '世界观',
  character: '角色',
  volume: '卷纲',
  foreshadow: '伏笔',
  note: '便签'
};

const SECTION_ICON: Record<SectionKey, typeof Sparkles> = {
  story_core: BookHeart,
  worldbuilding: Globe2,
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
      ? 'bg-white font-medium text-[#1C1917] shadow-[0_1px_2px_rgba(28,25,23,0.05)] ring-1 ring-[#EED2C3]'
      : 'text-[#44403C] hover:bg-[#EAE5DC]/70'
  ].join(' ');
}

export function AssetTree({ projectId, selection, onSelect }: AssetTreeProps) {
  const { workspace, hydrateWorkspace, assetVersion } = useWorkspaceStore();
  const { show } = useToast();
  const confirmDanger = useConfirmDanger();

  const storyAssets = workspace?.storyAssets ?? [];

  const [collapsed, setCollapsed] = useState<Set<SectionKey>>(new Set());
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [characters, setCharacters] = useState<CharacterCard[]>([]);
  const [foreshadows, setForeshadows] = useState<Foreshadow[]>([]);
  const [isLoadingHier, setIsLoadingHier] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  async function refreshAll() {
    if (!projectId) return;
    setIsLoadingHier(true);
    try {
      const [v, c, f] = await Promise.all([
        listVolumes(projectId).catch(() => [] as Volume[]),
        listCharacters(projectId).catch(() => [] as CharacterCard[]),
        listForeshadows(projectId).catch(() => [] as Foreshadow[])
      ]);
      setVolumes(v);
      setCharacters(c);
      setForeshadows(f);
    } finally {
      setIsLoadingHier(false);
    }
  }

  useEffect(() => {
    if (workspace?.project.id === projectId) void refreshAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, workspace?.project.id, assetVersion]);

  function toggleSection(key: SectionKey) {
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
      void hydrateWorkspace(projectId);
      onSelect({ kind: 'volume', id: created.id });
      show('已新建卷', { type: 'success' });
    } catch (e) {
      show('新建卷失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' });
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
      void hydrateWorkspace(projectId);
      onSelect({ kind: 'character', id: created.id });
      show('已新建角色', { type: 'success' });
    } catch (e) {
      show('新建角色失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' });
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
      void hydrateWorkspace(projectId);
      onSelect({ kind: 'foreshadow', id: created.id });
      show('已新建伏笔', { type: 'success' });
    } catch (e) {
      show('新建伏笔失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' });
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
      show(`新建${label}失败：` + (e instanceof Error ? e.message : String(e)), { type: 'error' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDelete(kind: AssetNodeKind, id: string, label: string) {
    if (!projectId) return;
    const ok = await confirmDanger(`删除「${label}」？`, '此操作不可撤销。');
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
      }
      await hydrateWorkspace(projectId);
      show('已删除', { type: 'success' });
    } catch (e) {
      show('删除失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' });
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
        <span className="size-1.5 shrink-0 rounded-full bg-[#C25934]/60" />
        <span className="truncate">{asset.title || '未命名'}</span>
      </button>
    );
  }

  function sectionHeader(key: SectionKey, count: number, onAdd?: () => void, addLabel?: string) {
    const Icon = SECTION_ICON[key];
    const isCollapsed = collapsed.has(key);
    return (
      <div className="flex items-center justify-between px-1.5 py-1">
        <button
          type="button"
          onClick={() => toggleSection(key)}
          className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#57534E] transition hover:text-[#1C1917]"
        >
          {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          <Icon size={12} className="text-[#8C857B]" />
          <span>{SECTION_LABEL[key]}</span>
          <span className="font-normal text-[#A8A29E]">{count}</span>
        </button>
        {onAdd && (
          <button
            type="button"
            onClick={onAdd}
            disabled={!!busyAction}
            title={addLabel ?? '新增'}
            className="rounded p-0.5 text-[#8C857B] transition hover:bg-[#EAE5DC] hover:text-[#C25934] disabled:opacity-40"
          >
            <Plus size={12} />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b border-[#E8E3D9] px-3.5 py-2.5">
        <span className="text-[12.5px] font-semibold text-[#1C1917]">设定目录</span>
        <button
          type="button"
          onClick={refreshAll}
          disabled={isLoadingHier}
          title="刷新"
          className="rounded p-1 text-[#8C857B] transition hover:bg-[#EAE5DC] hover:text-[#1C1917]"
        >
          {isLoadingHier ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-auto p-2">
        <section className="space-y-0.5">
          {sectionHeader('story_core', storyCoreAssets.length, () => handleAddStoryAsset('story_core'), '新建故事核')}
          {!collapsed.has('story_core') && (
            <div className="space-y-0.5 pl-1">
              {storyCoreAssets.map((asset) => renderStoryAssetRow(asset, 'story_core'))}
              {!storyCoreAssets.length && <div className="px-2 py-0.5 text-[11px] text-[#A8A29E]">暂无</div>}
            </div>
          )}
        </section>

        <section className="space-y-0.5">
          {sectionHeader('worldbuilding', worldAssets.length, () => handleAddStoryAsset('worldbuilding'), '新建世界观')}
          {!collapsed.has('worldbuilding') && (
            <div className="space-y-0.5 pl-1">
              {worldAssets.map((asset) => renderStoryAssetRow(asset, 'worldbuilding'))}
              {!worldAssets.length && <div className="px-2 py-0.5 text-[11px] text-[#A8A29E]">暂无</div>}
            </div>
          )}
        </section>

        <section className="space-y-0.5">
          {sectionHeader('character', characters.length, handleAddCharacter, '新建角色')}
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
                      <span className="size-1.5 shrink-0 rounded-full bg-[#C0394D]/65" />
                      <span className="truncate">{c.name || '未命名'}</span>
                      {c.storyRole && (
                        <span className="ml-auto text-[10px] text-[#A8A29E]">{roleLabel(c.storyRole)}</span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete('character', c.id, c.name || '该角色')}
                      className="ml-0.5 rounded p-1 text-[#8C857B] opacity-0 transition hover:bg-[#FDF2F4] hover:text-[#C0394D] group-hover:opacity-100"
                      title="删除角色"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })}
              {!characters.length && <div className="px-2 py-0.5 text-[11px] text-[#A8A29E]">暂无</div>}
            </div>
          )}
        </section>

        <section className="space-y-0.5">
          {sectionHeader('volume', volumes.length, handleAddVolume, '新建卷')}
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
                      <span className="size-1.5 shrink-0 rounded-full bg-[#4F46E5]/65" />
                      <span className="truncate">第 {v.volumeOrder} 卷 · {v.title || '未命名'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete('volume', v.id, v.title || '该卷')}
                      className="ml-0.5 rounded p-1 text-[#8C857B] opacity-0 transition hover:bg-[#FDF2F4] hover:text-[#C0394D] group-hover:opacity-100"
                      title="删除卷"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })}
              {!volumes.length && <div className="px-2 py-0.5 text-[11px] text-[#A8A29E]">暂无</div>}
            </div>
          )}
        </section>

        <section className="space-y-0.5">
          {sectionHeader('foreshadow', foreshadows.length, handleAddForeshadow, '新建伏笔')}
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
                      onClick={() => handleDelete('foreshadow', f.id, f.title || '该伏笔')}
                      className="ml-0.5 rounded p-1 text-[#8C857B] opacity-0 transition hover:bg-[#FDF2F4] hover:text-[#C0394D] group-hover:opacity-100"
                      title="删除伏笔"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })}
              {!foreshadows.length && <div className="px-2 py-0.5 text-[11px] text-[#A8A29E]">暂无</div>}
            </div>
          )}
        </section>

        <section className="space-y-0.5">
          {sectionHeader('note', noteAssets.length, () => handleAddStoryAsset('note'), '新建便签')}
          {!collapsed.has('note') && (
            <div className="space-y-0.5 pl-1">
              {noteAssets.map((asset) => renderStoryAssetRow(asset, 'note'))}
              {!noteAssets.length && <div className="px-2 py-0.5 text-[11px] text-[#A8A29E]">暂无</div>}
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
    case 'antagonist': return '反派';
    case 'supporting': return '配角';
    case 'minor': return '龙套';
    default: return role;
  }
}

function foreshadowDot(status: string) {
  switch (status) {
    case 'resolved': return 'bg-[#2F7D57]';
    case 'planted': return 'bg-[#C25934]';
    case 'advancing': return 'bg-[#D97706]';
    case 'abandoned':
    case 'deferred': return 'bg-[#A8A29E]';
    default: return 'bg-[#C7BFAF]';
  }
}
