'use client';

import { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Loader2, Save, User } from 'lucide-react';
import { getCharacter, updateCharacter } from './hier-loaders';
import { useToast } from '@/components/ui/toast';
import { useWorkspaceStore } from '@/stores/workspace-store';
import type { CharacterCard } from '@/types/workspace';

type Props = {
  projectId: string;
  characterId: string;
};

const ROLE_OPTIONS: Array<{ value: CharacterCard['storyRole']; label: string }> = [
  { value: 'protagonist', label: '主角' },
  { value: 'antagonist', label: '反派' },
  { value: 'supporting', label: '配角' },
  { value: 'minor', label: '龙套' }
];

/** 暖白纸感角色卡编辑器（渐进式显露：核心字段 + 已填深层字段直接显示，空字段折叠）。 */
export function CharacterEditDrawer({ projectId, characterId }: Props) {
  const { show } = useToast();
  const hydrateWorkspace = useWorkspaceStore((state) => state.hydrateWorkspace);
  const [character, setCharacter] = useState<CharacterCard | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [showAllDeep, setShowAllDeep] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setDirty(false);
    setShowAllDeep(false);
    void getCharacter(projectId, characterId)
      .then((c) => { if (!cancelled) setCharacter(c); })
      .catch((e) => { if (!cancelled) show('加载角色失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' }); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [projectId, characterId, show]);

  function patch<K extends keyof CharacterCard>(key: K, value: CharacterCard[K]) {
    setCharacter((prev) => (prev ? { ...prev, [key]: value } : prev));
    setDirty(true);
  }

  async function handleSave() {
    if (!character || saving) return;
    setSaving(true);
    try {
      const updated = await updateCharacter(projectId, characterId, character);
      setCharacter(updated);
      setDirty(false);
      await hydrateWorkspace(projectId);
      show('角色已保存', { type: 'success' });
    } catch (e) {
      show('保存失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <div className="flex h-full items-center justify-center text-[#8C857B]"><Loader2 className="animate-spin text-[#C25934]" /></div>;
  }
  if (!character) {
    return <div className="p-6 text-sm text-[#8C857B]">未找到角色。</div>;
  }

  const deepStringFields: Array<{
    key: keyof CharacterCard;
    label: string;
    value: string;
  }> = [
    { key: 'internalGap', label: '内在缺口', value: character.internalGap ?? '' },
    { key: 'fearLoss', label: '恐惧/失去', value: character.fearLoss ?? '' },
    { key: 'falseBelief', label: '错误信念', value: character.falseBelief ?? '' },
    { key: 'trueNeed', label: '真正需要', value: character.trueNeed ?? '' },
    { key: 'defaultStrategy', label: '默认策略', value: character.defaultStrategy ?? '' },
    { key: 'decisionBias', label: '决策偏好', value: character.decisionBias ?? '' },
    { key: 'bottomLine', label: '底线', value: character.bottomLine ?? '' },
    { key: 'arcStart', label: '弧光起点', value: character.arcStart ?? '' },
    { key: 'arcVol1', label: '第一卷弧光', value: character.arcVol1 ?? '' },
    { key: 'arcMid', label: '中段弧光', value: character.arcMid ?? '' },
    { key: 'arcEnd', label: '弧光结局', value: character.arcEnd ?? '' },
  ];
  const hasAliases = (character.aliases ?? []).length > 0;
  const filledDeep = deepStringFields.filter((f) => Boolean(f.value.trim()));
  const emptyDeep = deepStringFields.filter((f) => !f.value.trim());
  const filledCount = filledDeep.length + (hasAliases ? 1 : 0);
  const totalDeepCount = deepStringFields.length + 1;

  return (
    <div className="flex h-full flex-col bg-[#FBF9F5]">
      <header className="flex items-center justify-between border-b border-[#E8E3D9] bg-white px-6 py-3">
        <div className="flex items-center gap-2">
          <User size={15} className="text-[#C25934]" />
          <span className="text-sm font-semibold text-[#1C1917]">{character.name || '未命名角色'}</span>
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={!dirty || saving}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-[#292524] disabled:opacity-35"
        >
          {saving ? <Loader2 size={13} className="animate-spin" /> : dirty ? <Save size={13} /> : <Check size={13} />}
          <span>{dirty ? '保存' : '已保存'}</span>
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-6">
        <div className="mx-auto max-w-[680px] space-y-5 rounded-2xl border border-[#E8E3D9] bg-white p-6 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
          <div className="grid grid-cols-2 gap-4">
            <Field label="姓名">
              <input value={character.name} onChange={(e) => patch('name', e.target.value)} className={inputCls} />
            </Field>
            <Field label="故事角色">
              <select
                value={character.storyRole}
                onChange={(e) => patch('storyRole', e.target.value)}
                className={inputCls}
              >
                {ROLE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Field label="阵营"><input value={character.faction ?? ''} onChange={(e) => patch('faction', e.target.value)} className={inputCls} /></Field>
            <Field label="核心功能"><input value={character.primaryFunction ?? ''} onChange={(e) => patch('primaryFunction', e.target.value)} className={inputCls} /></Field>
          </div>
          <Field label="外部目标 / 当前执念">
            <input
              value={character.externalGoal ?? ''}
              onChange={(e) => patch('externalGoal', e.target.value)}
              placeholder="留白也可，随剧情再补"
              className={inputCls}
            />
          </Field>

          {(hasAliases || filledDeep.length > 0) && (
            <div className="grid grid-cols-1 gap-4 border-t border-[#F0ECE4] pt-4 sm:grid-cols-2">
              {hasAliases && (
                <div className="sm:col-span-2">
                  <Field label="别名（逗号分隔）">
                    <input
                      value={(character.aliases ?? []).join(', ')}
                      onChange={(e) => patch('aliases', e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean))}
                      className={inputCls}
                    />
                  </Field>
                </div>
              )}
              {filledDeep.map((f) => (
                <Field key={f.key} label={f.label}>
                  <input
                    value={f.value}
                    onChange={(e) => patch(f.key, e.target.value as CharacterCard[typeof f.key])}
                    className={inputCls}
                  />
                </Field>
              ))}
            </div>
          )}

          {(emptyDeep.length > 0 || !hasAliases) && (
            <div className="rounded-xl border border-[#E8E3D9] bg-[#FBF9F5] p-3.5">
              <button
                type="button"
                onClick={() => setShowAllDeep((v) => !v)}
                className="flex w-full items-center gap-2 text-left text-xs font-medium text-[#57534E] transition hover:text-[#1C1917]"
              >
                {showAllDeep ? <ChevronDown size={13} className="text-[#C25934]" /> : <ChevronRight size={13} className="text-[#8C857B]" />}
                <span>深层心理与弧光设定（已填 {filledCount} / {totalDeepCount}，可随剧情推进再补）</span>
              </button>
              {showAllDeep && (
                <div className="mt-3.5 grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  {!hasAliases && (
                    <div className="sm:col-span-2">
                      <Field label="别名（逗号分隔）">
                        <input
                          value={(character.aliases ?? []).join(', ')}
                          onChange={(e) => patch('aliases', e.target.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean))}
                          className={inputCls}
                        />
                      </Field>
                    </div>
                  )}
                  {emptyDeep.map((f) => (
                    <Field key={f.key} label={f.label}>
                      <input
                        value={f.value}
                        onChange={(e) => patch(f.key, e.target.value as CharacterCard[typeof f.key])}
                        className={inputCls}
                      />
                    </Field>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export const inputCls =
  'w-full rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-[13.5px] text-[#1C1917] placeholder:text-[#A8A29E] transition focus:border-[#C25934]/60 focus:bg-white focus:outline-none';

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[11px] font-medium text-[#57534E]">{label}</span>
      {children}
    </label>
  );
}
