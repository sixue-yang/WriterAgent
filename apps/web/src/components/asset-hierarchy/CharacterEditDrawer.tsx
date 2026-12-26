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

export const ALIASES_INPUT_PLACEHOLDER = '例如：林小栖，雾港幽灵（中英文逗号均可分隔）';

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
 * AC-20：将用户自由键入的别名草稿字符串（支持中英文逗号 `，` / `,`、顿号 `、` 与空格）
 * 规范化拆分为去重非空字符串数组；仅在失焦或保存时调用，输入过程绝不吞字。
 */
export function parseAliasesText(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of (raw || '').split(/[,，、]/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function formatAliasesText(aliases?: ReadonlyArray<string>): string {
  return (aliases ?? []).filter((s) => s.trim().length > 0).join('，');
}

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

/** 暖白纸感角色卡编辑器（深层字段快照分区稳定渲染 + 别名独立草稿不吞逗号）。 */
export function CharacterEditDrawer({ projectId, characterId }: Props) {
  const { show } = useToast();
  const hydrateWorkspace = useWorkspaceStore((state) => state.hydrateWorkspace);
  const [character, setCharacter] = useState<CharacterCard | null>(null);
  const [aliasesText, setAliasesText] = useState('');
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
      setAliasesText(formatAliasesText(c.aliases));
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
        setAliasesText(formatAliasesText(c.aliases));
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

  /** AC-20：输入过程仅更新受控字符串状态，严禁实时 split/trim 吞逗号。 */
  function handleAliasesChange(raw: string) {
    setAliasesText(raw);
    setDirty(true);
  }

  function handleAliasesBlur() {
    const parsed = parseAliasesText(aliasesText);
    setCharacter((prev) => (prev ? { ...prev, aliases: parsed } : prev));
  }

  async function handleSave() {
    if (!character || saving) return;
    setSaving(true);
    try {
      const parsedAliases = parseAliasesText(aliasesText);
      const payload: CharacterCard = {
        ...character,
        aliases: parsedAliases
      };
      const updated = await updateCharacter(projectId, characterId, payload);
      setCharacter(updated);
      setAliasesText(formatAliasesText(updated.aliases));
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
  const liveAliasesCount = parseAliasesText(aliasesText).length;
  const liveFilledCount =
    DEEP_STRING_FIELD_META.filter((f) => Boolean((character[f.key] ?? '').trim())).length +
    (liveAliasesCount > 0 ? 1 : 0);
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
          onClick={() => void handleSave()}
          disabled={!dirty || saving}
          title={saving ? '正在保存角色卡…' : !dirty ? '暂无未保存修改' : '保存角色卡修改'}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-btn-primary px-3.5 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
        >
          {saving ? <Loader2 size={13} className="animate-spin" /> : dirty ? <Save size={13} /> : <Check size={13} />}
          <span>{dirty ? '保存' : '已保存'}</span>
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-6">
        <div className="mx-auto max-w-[680px] space-y-5 rounded-2xl border border-border bg-card p-6 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
                      value={aliasesText}
                      onChange={(e) => handleAliasesChange(e.target.value)}
                      onBlur={handleAliasesBlur}
                      placeholder={ALIASES_INPUT_PLACEHOLDER}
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
                          value={aliasesText}
                          onChange={(e) => handleAliasesChange(e.target.value)}
                          onBlur={handleAliasesBlur}
                          placeholder={ALIASES_INPUT_PLACEHOLDER}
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
