'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Check, ChevronDown, ChevronRight, Loader2, RefreshCw, Save, User } from 'lucide-react';
import { getCharacter, updateCharacter } from './hier-loaders';
import { getReadableErrorMessage } from '@/lib/api/writer-agent-api';
import { useToast } from '@/components/ui/toast';
import { useWorkspaceStore } from '@/stores/workspace-store';
import type { CharacterCard } from '@/types/workspace';

type Props = {
  projectId: string;
  characterId: string;
};

const ROLE_OPTIONS: Array<{ value: CharacterCard['storyRole']; label: string }> = [
  { value: 'protagonist', label: '主角' },
  { value: 'deuteragonist', label: '重要配角' },
  { value: 'antagonist', label: '反派' },
  { value: 'supporting', label: '配角' },
  { value: 'minor', label: '龙套' }
];

const DEEP_STRING_FIELD_META: ReadonlyArray<{
  key: keyof Pick<
    CharacterCard,
    | 'internalGap'
    | 'fearLoss'
    | 'falseBelief'
    | 'trueNeed'
    | 'defaultStrategy'
    | 'decisionBias'
    | 'bottomLine'
    | 'arcStart'
    | 'arcVol1'
    | 'arcMid'
    | 'arcEnd'
  >;
  label: string;
}> = [
  { key: 'internalGap', label: '内在缺口' },
  { key: 'fearLoss', label: '恐惧/失去' },
  { key: 'falseBelief', label: '错误信念' },
  { key: 'trueNeed', label: '真正需要' },
  { key: 'defaultStrategy', label: '默认策略' },
  { key: 'decisionBias', label: '决策偏好' },
  { key: 'bottomLine', label: '底线' },
  { key: 'arcStart', label: '弧光起点' },
  { key: 'arcVol1', label: '第一卷弧光' },
  { key: 'arcMid', label: '中段弧光' },
  { key: 'arcEnd', label: '弧光结局' }
];

/**
 * 仅在加载完成或保存成功后采集一次“已填深层字段”快照，
 * 确保用户输入过程中所有深层字段的父容器与 DOM 节点位置绝对稳定，彻底根治输入 1 字即失焦。
 */
export function computeInitialFilledKeys(character: CharacterCard): Set<string> {
  const filled = new Set<string>();
  if ((character.aliases ?? []).some((item) => item.trim().length > 0)) {
    filled.add('aliases');
  }
  for (const field of DEEP_STRING_FIELD_META) {
    const val = character[field.key];
    if (typeof val === 'string' && val.trim().length > 0) {
      filled.add(field.key);
    }
  }
  return filled;
}

/** 暖白纸感角色卡编辑器（深层字段快照分区稳定渲染，输入全程不失焦）。 */
export function CharacterEditDrawer({ projectId, characterId }: Props) {
  const { show } = useToast();
  const hydrateWorkspace = useWorkspaceStore((state) => state.hydrateWorkspace);
  const [character, setCharacter] = useState<CharacterCard | null>(null);
  const [aliasesDraft, setAliasesDraft] = useState('');
  const [initialFilledKeys, setInitialFilledKeys] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [showAllDeep, setShowAllDeep] = useState(false);

  const loadCharacter = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setDirty(false);
    setShowAllDeep(false);
    try {
      const c = await getCharacter(projectId, characterId);
      setCharacter(c);
      setAliasesDraft((c.aliases ?? []).join(', '));
      setInitialFilledKeys(computeInitialFilledKeys(c));
    } catch (e) {
      const msg = getReadableErrorMessage(e);
      setLoadError(msg);
      setCharacter(null);
      show('加载角色失败：' + msg, { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [projectId, characterId, show]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    setDirty(false);
    setShowAllDeep(false);
    void getCharacter(projectId, characterId)
      .then((c) => {
        if (!active) return;
        setCharacter(c);
        setAliasesDraft((c.aliases ?? []).join(', '));
        setInitialFilledKeys(computeInitialFilledKeys(c));
      })
      .catch((e) => {
        if (!active) return;
        const msg = getReadableErrorMessage(e);
        setLoadError(msg);
        setCharacter(null);
        show('加载角色失败：' + msg, { type: 'error' });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, characterId, show]);

  function patch<K extends keyof CharacterCard>(key: K, value: CharacterCard[K]) {
    setCharacter((prev) => (prev ? { ...prev, [key]: value } : prev));
    setDirty(true);
  }

  function handleAliasesChange(raw: string) {
    setAliasesDraft(raw);
    const parsed = raw
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    patch('aliases', parsed);
  }

  async function handleSave() {
    if (!character || saving) return;
    setSaving(true);
    try {
      const updated = await updateCharacter(projectId, characterId, character);
      setCharacter(updated);
      setAliasesDraft((updated.aliases ?? []).join(', '));
      setInitialFilledKeys(computeInitialFilledKeys(updated));
      setDirty(false);
      await hydrateWorkspace(projectId);
      show('角色已保存', { type: 'success' });
    } catch (e) {
      show('保存失败：' + getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-paper text-ink-muted">
        <Loader2 className="animate-spin text-accent" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="grid h-full place-items-center bg-paper p-6">
        <div className="w-full max-w-sm rounded-2xl border border-danger-border bg-danger-soft p-5 text-center">
          <AlertCircle size={22} className="mx-auto text-danger" />
          <p className="mt-2 text-[13px] font-medium text-danger-ink">{loadError}</p>
          <button
            type="button"
            onClick={() => void loadCharacter()}
            className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-border-strong bg-card px-3.5 py-1.5 text-xs font-medium text-ink transition hover:bg-sunken"
          >
            <RefreshCw size={12} />
            重试加载
          </button>
        </div>
      </div>
    );
  }

  if (!character) {
    return (
      <div className="grid h-full place-items-center bg-paper p-6 text-sm text-ink-muted">
        未找到对应角色，可能已被删除。
      </div>
    );
  }

  // 严格按加载/保存时的 initialFilledKeys 稳定分区，输入过程中不搬移 DOM
  const topAliases = initialFilledKeys.has('aliases');
  const topDeepFields = DEEP_STRING_FIELD_META.filter((f) => initialFilledKeys.has(f.key));
  const collapsibleDeepFields = DEEP_STRING_FIELD_META.filter((f) => !initialFilledKeys.has(f.key));

  // 统计当前实际已填数量用于展示进度，不触发容器迁移
  const liveFilledCount =
    DEEP_STRING_FIELD_META.filter((f) => Boolean((character[f.key] ?? '').trim())).length +
    ((character.aliases ?? []).length > 0 ? 1 : 0);
  const totalDeepCount = DEEP_STRING_FIELD_META.length + 1;

  const hasCurrentRoleOption = ROLE_OPTIONS.some((opt) => opt.value === character.storyRole);

  return (
    <div className="flex h-full flex-col bg-paper">
      <header className="flex items-center justify-between border-b border-border bg-card px-6 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <User size={15} className="shrink-0 text-accent" />
          <span className="truncate text-sm font-semibold text-ink">{character.name || '未命名角色'}</span>
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={!dirty || saving}
          title={saving ? '正在保存角色卡…' : !dirty ? '暂无未保存修改' : '保存角色卡修改'}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-ink px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-[#292524] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {saving ? <Loader2 size={13} className="animate-spin" /> : dirty ? <Save size={13} /> : <Check size={13} />}
          <span>{dirty ? '保存' : '已保存'}</span>
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-6">
        <div className="mx-auto max-w-[680px] space-y-5 rounded-2xl border border-border bg-card p-6 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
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
                {!hasCurrentRoleOption && character.storyRole && (
                  <option value={character.storyRole}>{character.storyRole}</option>
                )}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Field label="阵营">
              <input value={character.faction ?? ''} onChange={(e) => patch('faction', e.target.value)} className={inputCls} />
            </Field>
            <Field label="核心功能">
              <input value={character.primaryFunction ?? ''} onChange={(e) => patch('primaryFunction', e.target.value)} className={inputCls} />
            </Field>
          </div>
          <Field label="外部目标 / 当前执念">
            <input
              value={character.externalGoal ?? ''}
              onChange={(e) => patch('externalGoal', e.target.value)}
              placeholder="留白也可，随剧情再补"
              className={inputCls}
            />
          </Field>

          {(topAliases || topDeepFields.length > 0) && (
            <div className="grid grid-cols-1 gap-4 border-t border-border pt-4 sm:grid-cols-2">
              {topAliases && (
                <div className="sm:col-span-2">
                  <Field label="别名（逗号分隔）">
                    <input
                      value={aliasesDraft}
                      onChange={(e) => handleAliasesChange(e.target.value)}
                      className={inputCls}
                    />
                  </Field>
                </div>
              )}
              {topDeepFields.map((f) => (
                <Field key={f.key} label={f.label}>
                  <input
                    value={character[f.key] ?? ''}
                    onChange={(e) => patch(f.key, e.target.value)}
                    className={inputCls}
                  />
                </Field>
              ))}
            </div>
          )}

          {(collapsibleDeepFields.length > 0 || !topAliases) && (
            <div className="rounded-xl border border-border bg-paper p-3.5">
              <button
                type="button"
                onClick={() => setShowAllDeep((v) => !v)}
                className="flex w-full items-center gap-2 text-left text-xs font-medium text-ink-secondary transition hover:text-ink"
              >
                {showAllDeep ? (
                  <ChevronDown size={13} className="shrink-0 text-accent" />
                ) : (
                  <ChevronRight size={13} className="shrink-0 text-ink-muted" />
                )}
                <span>深层心理与弧光设定（已填 {liveFilledCount} / {totalDeepCount}，可随剧情推进再补）</span>
              </button>
              {showAllDeep && (
                <div className="mt-3.5 grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  {!topAliases && (
                    <div className="sm:col-span-2">
                      <Field label="别名（逗号分隔）">
                        <input
                          value={aliasesDraft}
                          onChange={(e) => handleAliasesChange(e.target.value)}
                          placeholder="多个别名请用逗号分隔"
                          className={inputCls}
                        />
                      </Field>
                    </div>
                  )}
                  {collapsibleDeepFields.map((f) => (
                    <Field key={f.key} label={f.label}>
                      <input
                        value={character[f.key] ?? ''}
                        onChange={(e) => patch(f.key, e.target.value)}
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
  'w-full rounded-xl border border-border-strong bg-paper px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-placeholder transition focus:border-accent/60 focus:bg-card focus:outline-none disabled:cursor-not-allowed disabled:bg-parchment/70 disabled:text-ink-muted';

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[11px] font-medium text-ink-secondary">{label}</span>
      {children}
    </label>
  );
}
