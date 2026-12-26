'use client';

import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, Save, Users, X } from 'lucide-react';
import { listCharacterStates, listCharacters, upsertCharacterState } from '@/lib/api/writer-agent-api';
import { useToast } from '@/components/ui/toast';
import { useWorkspaceStore } from '@/stores/workspace-store';
import type { CharacterCard, CharacterState } from '@/types/workspace';

type Props = {
  projectId: string;
  chapterId?: string | null;
};

type Draft = {
  currentGoal: string;
  currentResource: string;
  currentRelationshipChange: string;
  currentPublicImage: string;
  currentSecret: string;
};

function toDraft(s: CharacterState | undefined): Draft {
  return {
    currentGoal: s?.currentGoal ?? '',
    currentResource: s?.currentResource ?? '',
    currentRelationshipChange: s?.currentRelationshipChange ?? '',
    currentPublicImage: s?.currentPublicImage ?? '',
    currentSecret: s?.currentSecret ?? ''
  };
}

const FIELDS: Array<{ key: keyof Draft; label: string; placeholder: string }> = [
  { key: 'currentGoal', label: '当前目标', placeholder: '本章想达成什么' },
  { key: 'currentResource', label: '当前资源', placeholder: '掌握的筹码/能力' },
  { key: 'currentRelationshipChange', label: '关系变化', placeholder: '与他人的推进' },
  { key: 'currentPublicImage', label: '公众形象', placeholder: '外界如何看待他' },
  { key: 'currentSecret', label: '隐秘信息', placeholder: '揭示/隐藏的秘密' }
];

export function CharacterStatePanel({ projectId, chapterId }: Props) {
  const { show } = useToast();
  const { assetVersion } = useWorkspaceStore();
  const [expanded, setExpanded] = useState(false);
  const [characters, setCharacters] = useState<CharacterCard[]>([]);
  const [states, setStates] = useState<CharacterState[]>([]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<Record<string, Draft>>({});
  const [savingId, setSavingId] = useState<string | null>(null);

  useEffect(() => {
    if (!projectId || !chapterId) {
      setCharacters([]);
      setStates([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    Promise.all([
      listCharacters(projectId).catch(() => [] as CharacterCard[]),
      listCharacterStates(projectId, chapterId).catch(() => [] as CharacterState[])
    ]).then(([c, s]) => {
      if (cancelled) return;
      setCharacters(c);
      setStates(s);
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, chapterId, assetVersion]);

  const stateByChar = new Map(states.map((s) => [s.characterId, s]));

  function beginEdit(charId: string) {
    setEditing((prev) => ({ ...prev, [charId]: toDraft(stateByChar.get(charId)) }));
  }

  function cancelEdit(charId: string) {
    setEditing((prev) => {
      const next = { ...prev };
      delete next[charId];
      return next;
    });
  }

  function patchDraft(charId: string, key: keyof Draft, value: string) {
    setEditing((prev) => ({
      ...prev,
      [charId]: { ...(prev[charId] ?? toDraft(undefined)), [key]: value }
    }));
  }

  async function save(char: CharacterCard) {
    const draft = editing[char.id];
    if (!draft || !chapterId) return;
    setSavingId(char.id);
    try {
      const saved = await upsertCharacterState(projectId, chapterId, { characterId: char.id, ...draft });
      setStates((prev) => [...prev.filter((s) => s.characterId !== char.id), saved]);
      cancelEdit(char.id);
      show('已保存「' + (char.name || '角色') + '」本章状态', { type: 'success' });
    } catch (e) {
      show('保存失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' });
    } finally {
      setSavingId(null);
    }
  }

  if (!chapterId) return null;

  return (
    <div className="shrink-0 border-t border-border">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between px-3.5 py-2 text-[11px] font-medium text-ink-secondary transition hover:bg-track/60"
      >
        <span className="inline-flex items-center gap-1.5">
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <Users size={12} className="text-accent" />
          本章角色状态
        </span>
        <span className="text-[10px] text-ink-muted">{characters.length} 人</span>
      </button>

      {expanded && (
        <div className="max-h-[38vh] space-y-2 overflow-auto px-2.5 pb-3">
          {loading && (
            <div className="flex items-center gap-2 px-1 py-2 text-[11px] text-ink-muted">
              <Loader2 size={11} className="animate-spin" />加载中…
            </div>
          )}
          {!loading && !characters.length && (
            <div className="px-1 py-2 text-[11px] leading-5 text-ink-muted">尚无角色。可在「设定」中新建或让搭档创建。</div>
          )}
          {characters.map((char) => {
            const st = stateByChar.get(char.id);
            const draft = editing[char.id];
            const isEditing = !!draft;
            return (
              <div key={char.id} className="rounded-lg border border-border bg-card px-2.5 py-2">
                <div className="flex items-center gap-1.5">
                  <span className="size-1.5 shrink-0 rounded-full bg-accent/70" />
                  <span className="truncate text-[12px] font-medium text-ink">{char.name || '未命名'}</span>
                  {char.storyRole && <span className="text-[10px] text-ink-muted">{roleLabel(char.storyRole)}</span>}
                  {!isEditing && (
                    <button
                      type="button"
                      onClick={() => beginEdit(char.id)}
                      className="ml-auto rounded px-1.5 py-0.5 text-[10px] font-medium text-accent hover:bg-accent-soft"
                    >
                      {st ? '编辑' : '设定'}
                    </button>
                  )}
                </div>

                {!isEditing && (
                  <div className="mt-1 line-clamp-2 text-[11px] leading-4 text-ink-secondary">
                    {st?.currentGoal ? '目标：' + st.currentGoal : '尚未记录本章状态'}
                  </div>
                )}

                {isEditing && (
                  <div className="mt-2 space-y-1.5">
                    {FIELDS.map((f) => (
                      <label key={f.key} className="block">
                        <span className="text-[10px] text-ink-muted">{f.label}</span>
                        <input
                          value={draft[f.key]}
                          onChange={(e) => patchDraft(char.id, f.key, e.target.value)}
                          placeholder={f.placeholder}
                          className="mt-0.5 w-full rounded-md border border-border-strong bg-paper px-2 py-1 text-[11px] text-ink outline-none focus:border-accent/60"
                        />
                      </label>
                    ))}
                    <div className="flex items-center justify-end gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => cancelEdit(char.id)}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10px] text-ink-secondary hover:bg-parchment"
                      >
                        <X size={10} />取消
                      </button>
                      <button
                        type="button"
                        onClick={() => save(char)}
                        disabled={savingId === char.id}
                        className="inline-flex items-center gap-1 rounded-md bg-btn-primary px-2 py-1 text-[10px] font-medium text-btn-primary-fg hover:bg-btn-primary-hover disabled:opacity-40"
                      >
                        {savingId === char.id ? <Loader2 size={10} className="animate-spin" /> : <Save size={10} />}保存
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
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
