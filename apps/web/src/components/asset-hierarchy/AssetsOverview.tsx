'use client';

import { useEffect, useState } from 'react';
import { BookHeart, Globe2, Layers, ScrollText, Sparkles, Users } from 'lucide-react';
import { listCharacters, listForeshadows, listVolumes } from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import type { AssetNodeKind, AssetSelection, CharacterCard, Foreshadow, Volume } from '@/types/workspace';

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

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    Promise.all([
      listVolumes(projectId).catch(() => [] as Volume[]),
      listCharacters(projectId).catch(() => [] as CharacterCard[]),
      listForeshadows(projectId).catch(() => [] as Foreshadow[])
    ]).then(([v, c, f]) => {
      if (cancelled) return;
      setVolumes(v); setCharacters(c); setForeshadows(f);
    });
    return () => { cancelled = true; };
  }, [projectId, assetVersion]);

  const storyCore = storyAssets.filter((a) => a.type === 'story_core');
  const world = storyAssets.filter((a) => a.type === 'worldbuilding');
  const notes = storyAssets.filter((a) => a.type === 'note');

  return (
    <div className="h-full overflow-auto bg-[#FBF9F5]">
      <div className="mx-auto max-w-[820px] space-y-5 px-6 py-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[#1C1917]">设定概览</h2>
            <p className="mt-0.5 text-xs text-[#78716C]">设定随写随长即可，点击卡片可编辑微调。</p>
          </div>
          <button
            type="button"
            onClick={() => sendPromptToAgent('帮我看看当前设定里最影响开写的那 1–2 个关键缺口，先给建议，等我拍板再补。', true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#EED2C3] bg-[#FAF0EA] px-3 py-1.5 text-xs font-medium text-[#C25934] transition hover:bg-[#F3DFD3]"
          >
            <Sparkles size={12} />看看关键缺口
          </button>
        </div>

        <div className="grid gap-3.5 sm:grid-cols-2">
          <AssetGroup icon={BookHeart} title="故事核" items={storyCore.map((a) => ({ id: a.id, label: a.title, kind: 'story_core' as const }))} onSelect={onSelect} />
          <AssetGroup icon={Globe2} title="世界观" items={world.map((a) => ({ id: a.id, label: a.title, kind: 'worldbuilding' as const }))} onSelect={onSelect} />
          <AssetGroup icon={Users} title="角色" items={characters.map((c) => ({ id: c.id, label: c.name, kind: 'character' as const }))} onSelect={onSelect} />
          <AssetGroup icon={Layers} title="分卷" items={volumes.map((v) => ({ id: v.id, label: `第${v.volumeOrder}卷 ${v.title}`, kind: 'volume' as const }))} onSelect={onSelect} />
          <AssetGroup icon={ScrollText} title="伏笔" items={foreshadows.map((f) => ({ id: f.id, label: `${f.code} ${f.title}`, kind: 'foreshadow' as const }))} onSelect={onSelect} />
          <AssetGroup icon={Sparkles} title="便签" items={notes.map((a) => ({ id: a.id, label: a.title, kind: 'note' as const }))} onSelect={onSelect} />
        </div>
      </div>
    </div>
  );
}

function AssetGroup({ icon: Icon, title, items, onSelect }: {
  icon: typeof Users;
  title: string;
  items: Array<{ id: string; label: string; kind: AssetNodeKind }>;
  onSelect: (s: AssetSelection) => void;
}) {
  return (
    <section className="rounded-2xl border border-[#E8E3D9] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
      <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-[#57534E]">
        <Icon size={13} className="text-[#C25934]" />
        <span>{title}</span>
        <span className="ml-auto text-[11px] font-normal text-[#A8A29E]">{items.length}</span>
      </div>
      <div className="space-y-0.5">
        {items.length ? items.map((it) => (
          <button
            key={it.id}
            type="button"
            onClick={() => onSelect({ kind: it.kind, id: it.id })}
            className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-[13px] text-[#1C1917] transition hover:bg-[#F7F5F0] hover:text-[#C25934]"
          >
            {it.label || '未命名'}
          </button>
        )) : <div className="px-2 py-1 text-[11px] text-[#A8A29E]">暂无</div>}
      </div>
    </section>
  );
}
