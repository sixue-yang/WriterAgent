'use client';

import { useEffect, useState } from 'react';
import {
  BookHeart,
  BookMarked,
  Clock,
  Globe2,
  Layers,
  ScrollText,
  Sparkles,
  Users
} from 'lucide-react';
import {
  listCharacters,
  listForeshadows,
  listLoreEntries,
  listTimelineEvents,
  listVolumes
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import type {
  AssetNodeKind,
  AssetSelection,
  CharacterCard,
  Foreshadow,
  LoreEntry,
  TimelineEvent,
  Volume
} from '@/types/workspace';

type Props = {
  projectId: string;
  onSelect: (selection: AssetSelection) => void;
};

export function AssetsOverview({ projectId, onSelect }: Props) {
  const { workspace, assetVersion, sendPromptToAgent } = useWorkspaceStore();
  const storyAssets = workspace?.storyAssets ?? [];
  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [characters, setCharacters] = useState<CharacterCard[]>([]);
  const [foreshadows, setForeshadows] = useState<Foreshadow[]>([]);
  const [loreEntries, setLoreEntries] = useState<LoreEntry[]>([]);
  const [timelineEvents, setTimelineEvents] = useState<TimelineEvent[]>([]);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    void Promise.all([
      listVolumes(projectId).catch(() => [] as Volume[]),
      listCharacters(projectId).catch(() => [] as CharacterCard[]),
      listForeshadows(projectId).catch(() => [] as Foreshadow[]),
      listLoreEntries(projectId, { limit: 50 }).catch(() => [] as LoreEntry[]),
      listTimelineEvents(projectId).catch(() => [] as TimelineEvent[])
    ]).then(([v, c, f, l, t]) => {
      if (cancelled) return;
      setVolumes(v);
      setCharacters(c);
      setForeshadows(f);
      setLoreEntries(l);
      setTimelineEvents(t);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, assetVersion]);

  const storyCore = storyAssets.filter((a) => a.type === 'story_core');
  const world = storyAssets.filter((a) => a.type === 'worldbuilding');
  const notes = storyAssets.filter((a) => a.type === 'note');

  return (
    <div className="h-full overflow-auto bg-paper">
      <div className="mx-auto max-w-[840px] space-y-5 px-6 py-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-ink">设定概览</h2>
            <p className="mt-0.5 text-xs text-ink-muted">设定随写随长即可，点击卡片可编辑微调。</p>
          </div>
          <button
            type="button"
            onClick={() =>
              sendPromptToAgent(
                '帮我看看当前设定里最影响开写的那 1–2 个关键缺口，先给建议，等我拍板再补。',
                true
              )
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-accent-border bg-accent-soft px-3 py-1.5 text-xs font-medium text-accent transition hover:bg-accent-soft/80"
          >
            <Sparkles size={12} />
            看看关键缺口
          </button>
        </div>

        <div className="grid gap-3.5 sm:grid-cols-2">
          <AssetGroup
            icon={BookHeart}
            title="故事核"
            items={storyCore.map((a) => ({ id: a.id, label: a.title, kind: 'story_core' as const }))}
            onSelect={onSelect}
          />
          <AssetGroup
            icon={Globe2}
            title="世界观"
            items={world.map((a) => ({ id: a.id, label: a.title, kind: 'worldbuilding' as const }))}
            onSelect={onSelect}
          />
          <AssetGroup
            icon={BookMarked}
            title="世界词条"
            items={loreEntries.slice(0, 6).map((l) => ({
              id: l.id,
              label: l.isCoreRule ? `★ ${l.name}` : l.name,
              kind: 'lore' as const
            }))}
            totalCount={loreEntries.length}
            onHeaderClick={() => onSelect({ kind: 'lore', id: '__all__' })}
            onSelect={onSelect}
          />
          <AssetGroup
            icon={Clock}
            title="时间线"
            items={timelineEvents.slice(0, 6).map((t) => ({
              id: t.id,
              label: t.storyTime ? `${t.storyTime} · ${t.title}` : t.title,
              kind: 'timeline' as const
            }))}
            totalCount={timelineEvents.length}
            onHeaderClick={() => onSelect({ kind: 'timeline', id: '__all__' })}
            onSelect={onSelect}
          />
          <AssetGroup
            icon={Users}
            title="角色"
            items={characters.map((c) => ({ id: c.id, label: c.name, kind: 'character' as const }))}
            onSelect={onSelect}
          />
          <AssetGroup
            icon={Layers}
            title="分卷"
            items={volumes.map((v) => ({
              id: v.id,
              label: `第${v.volumeOrder}卷 ${v.title}`,
              kind: 'volume' as const
            }))}
            onSelect={onSelect}
          />
          <AssetGroup
            icon={ScrollText}
            title="伏笔"
            items={foreshadows.map((f) => ({
              id: f.id,
              label: `${f.code} ${f.title}`,
              kind: 'foreshadow' as const
            }))}
            onHeaderClick={() => onSelect({ kind: 'foreshadow', id: '__board__' })}
            onSelect={onSelect}
          />
          <AssetGroup
            icon={Sparkles}
            title="便签"
            items={notes.map((a) => ({ id: a.id, label: a.title, kind: 'note' as const }))}
            onSelect={onSelect}
          />
        </div>
      </div>
    </div>
  );
}

function AssetGroup({
  icon: Icon,
  title,
  items,
  totalCount,
  onHeaderClick,
  onSelect
}: {
  icon: typeof Users;
  title: string;
  items: Array<{ id: string; label: string; kind: AssetNodeKind }>;
  totalCount?: number;
  onHeaderClick?: () => void;
  onSelect: (s: AssetSelection) => void;
}) {
  const count = totalCount ?? items.length;
  return (
    <section className="rounded-2xl border border-border bg-card p-4 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
      <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-ink-secondary">
        <Icon size={13} className="text-accent" />
        {onHeaderClick ? (
          <button
            type="button"
            onClick={onHeaderClick}
            className="transition hover:text-accent"
          >
            {title}
          </button>
        ) : (
          <span>{title}</span>
        )}
        <span className="ml-auto text-[11px] font-normal text-ink-muted">{count}</span>
      </div>
      <div className="space-y-0.5">
        {items.length ? (
          items.map((it) => (
            <button
              key={it.id}
              type="button"
              onClick={() => onSelect({ kind: it.kind, id: it.id })}
              className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-[13px] text-ink transition hover:bg-sunken hover:text-accent"
            >
              {it.label || '未命名'}
            </button>
          ))
        ) : onHeaderClick ? (
          <button
            type="button"
            onClick={onHeaderClick}
            className="block w-full rounded-lg px-2 py-1 text-left text-[11px] text-ink-muted transition hover:bg-sunken hover:text-accent"
          >
            暂无 · 点击管理
          </button>
        ) : (
          <div className="px-2 py-1 text-[11px] text-ink-muted">暂无</div>
        )}
      </div>
    </section>
  );
}
