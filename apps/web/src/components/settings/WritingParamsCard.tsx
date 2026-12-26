'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Loader2, RefreshCw, Save, Sliders } from 'lucide-react';
import {
  emitLocalEvent,
  getReadableErrorMessage,
  getWritingParams,
  listCharacters,
  updateBookWritingParams
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import type {
  ChapterPacingRole,
  CharacterCard,
  PlatformPacing,
  PovMode,
  WritingParams
} from '@/types/workspace';

export const DEFAULT_WRITING_PARAMS: WritingParams = {
  targetWordsPerChapter: 3000,
  povMode: 'third_limited',
  povCharacterName: '',
  platformPacing: 'custom',
  goldenThreeChaptersGuard: true,
  customStyleNote: ''
};

export const TARGET_WORD_PRESETS = [2000, 3000, 4000] as const;
export const TARGET_WORDS_MIN = 500;
export const TARGET_WORDS_MAX = 15000;
export const POV_NAME_MAX_LEN = 40;
export const STYLE_NOTE_MAX_LEN = 200;

export const POV_MODE_OPTIONS: ReadonlyArray<{
  value: PovMode;
  label: string;
  shortLabel: string;
}> = [
  { value: 'first_person', label: '第一人称（我）', shortLabel: '第一人称' },
  { value: 'third_limited', label: '有限第三人称（锁主视角）', shortLabel: '有限第三人称' },
  { value: 'multi_pov', label: '多视角切换', shortLabel: '多视角' }
];

export const PLATFORM_PACING_OPTIONS: ReadonlyArray<{
  value: PlatformPacing;
  label: string;
  shortLabel: string;
}> = [
  { value: 'qidian_deep', label: '起点深沉铺垫', shortLabel: '起点深沉' },
  { value: 'fanqie_fast', label: '番茄快节奏强爽点', shortLabel: '番茄快节奏' },
  { value: 'jjwxc_emotion', label: '晋江细腻情感流', shortLabel: '晋江情感流' },
  { value: 'custom', label: '自定义自由发挥', shortLabel: '自定义' }
];

export const CHAPTER_PACING_ROLE_OPTIONS: ReadonlyArray<{
  value: ChapterPacingRole;
  label: string;
}> = [
  { value: 'regular', label: '常规' },
  { value: 'transition', label: '日常过渡' },
  { value: 'volume_finale', label: '卷末收束' },
  { value: 'book_finale', label: '大结局' }
];

export const WRITING_PARAMS_BOOK_SAVED_COPY = '全书创作参数已保存，下一轮 AI 写作立即生效';
export const WRITING_PARAMS_CHAPTER_SAVED_COPY = '本章专属创作参数已保存';

export function validateWritingParamsDraft(
  draft: Partial<WritingParams>
): { ok: true } | { ok: false; message: string } {
  if (draft.targetWordsPerChapter !== undefined) {
    const num = Number(draft.targetWordsPerChapter);
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < TARGET_WORDS_MIN || num > TARGET_WORDS_MAX) {
      return {
        ok: false,
        message: `单章目标字数需在 ${TARGET_WORDS_MIN}～${TARGET_WORDS_MAX} 字之间`
      };
    }
  }
  if (
    draft.povMode !== undefined &&
    !POV_MODE_OPTIONS.some((opt) => opt.value === draft.povMode)
  ) {
    return {
      ok: false,
      message: '创作参数设置无效，请重新选择叙事视角或平台节奏'
    };
  }
  if (
    draft.platformPacing !== undefined &&
    !PLATFORM_PACING_OPTIONS.some((opt) => opt.value === draft.platformPacing)
  ) {
    return {
      ok: false,
      message: '创作参数设置无效，请重新选择叙事视角或平台节奏'
    };
  }
  if (draft.povCharacterName && draft.povCharacterName.trim().length > POV_NAME_MAX_LEN) {
    return {
      ok: false,
      message: `主视角角色名不能超过 ${POV_NAME_MAX_LEN} 字`
    };
  }
  if (draft.customStyleNote && draft.customStyleNote.length > STYLE_NOTE_MAX_LEN) {
    return {
      ok: false,
      message: `补充行文备注不能超过 ${STYLE_NOTE_MAX_LEN} 字`
    };
  }
  return { ok: true };
}

export function formatWritingParamsSummary(params?: Partial<WritingParams> | null): string {
  const words = params?.targetWordsPerChapter ?? DEFAULT_WRITING_PARAMS.targetWordsPerChapter;
  const pov =
    POV_MODE_OPTIONS.find((o) => o.value === (params?.povMode ?? DEFAULT_WRITING_PARAMS.povMode))
      ?.shortLabel ?? '有限第三人称';
  const pacing =
    PLATFORM_PACING_OPTIONS.find(
      (o) => o.value === (params?.platformPacing ?? DEFAULT_WRITING_PARAMS.platformPacing)
    )?.shortLabel ?? '自定义';
  const povName = params?.povCharacterName?.trim();
  return `${words.toLocaleString('zh-CN')} 字 · ${pov}${povName ? `（${povName}）` : ''} · ${pacing}`;
}

type Props = {
  projectId?: string;
  highlighted?: boolean;
};

export function WritingParamsCard({ projectId, highlighted = false }: Props) {
  const { bumpAssetVersion } = useWorkspaceStore();
  const { show } = useToast();

  const [params, setParams] = useState<WritingParams>({ ...DEFAULT_WRITING_PARAMS });
  const [characters, setCharacters] = useState<CharacterCard[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const loadParams = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const [res, chars] = await Promise.all([
        getWritingParams(projectId),
        listCharacters(projectId).catch(() => [] as CharacterCard[])
      ]);
      setParams({ ...DEFAULT_WRITING_PARAMS, ...(res.bookParams ?? res.effectiveParams) });
      setCharacters(chars);
    } catch (error) {
      setErrorMsg(getReadableErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadParams();
  }, [loadParams]);

  async function handleSave() {
    if (!projectId || saving) return;
    setValidationError(null);
    const check = validateWritingParamsDraft(params);
    if (!check.ok) {
      setValidationError(check.message);
      return;
    }
    setSaving(true);
    try {
      const payload: Partial<WritingParams> = {
        targetWordsPerChapter: Math.round(Number(params.targetWordsPerChapter)),
        povMode: params.povMode,
        povCharacterName: params.povCharacterName.trim(),
        platformPacing: params.platformPacing,
        goldenThreeChaptersGuard: params.goldenThreeChaptersGuard,
        customStyleNote: params.customStyleNote.trim()
      };
      const updated = await updateBookWritingParams(projectId, payload);
      setParams({ ...DEFAULT_WRITING_PARAMS, ...(updated.bookParams ?? updated.effectiveParams) });
      bumpAssetVersion('writing_params');
      emitLocalEvent('writing_params_updated', {
        scope: 'book',
        pov_mode: payload.povMode ?? DEFAULT_WRITING_PARAMS.povMode,
        platform_pacing: payload.platformPacing ?? DEFAULT_WRITING_PARAMS.platformPacing,
        target_words: payload.targetWordsPerChapter ?? DEFAULT_WRITING_PARAMS.targetWordsPerChapter,
        golden_three_guard: Boolean(payload.goldenThreeChaptersGuard)
      });
      show(WRITING_PARAMS_BOOK_SAVED_COPY, { type: 'success' });
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      id="settings-writing-params"
      className={[
        'space-y-4 rounded-2xl border bg-card p-6 shadow-[0_1px_3px_rgba(28,25,23,0.03)] transition',
        highlighted ? 'border-accent ring-2 ring-accent/25' : 'border-border'
      ].join(' ')}
    >
      <div>
        <div className="flex items-center gap-2 text-sm font-semibold text-ink">
          <Sliders size={15} className="text-accent" />
          网文创作参数
        </div>
        <p className="mt-1 text-xs text-ink-muted">
          设置后自动注入写前上下文，让 AI 严守你的字数、视角与节奏
        </p>
      </div>

      {!projectId ? (
        <div className="rounded-xl border border-dashed border-border-strong bg-paper p-4 text-center text-xs text-ink-muted">
          请先打开或创建一部作品，再配置该书的默认创作参数。
        </div>
      ) : loading ? (
        <div className="space-y-3" aria-label="正在加载网文创作参数">
          <div className="h-10 animate-pulse rounded-xl bg-parchment" />
          <div className="h-10 animate-pulse rounded-xl bg-parchment" />
          <div className="h-16 animate-pulse rounded-xl bg-parchment" />
        </div>
      ) : errorMsg ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-ink">
          <div className="flex min-w-0 items-center gap-2">
            <AlertCircle size={14} className="shrink-0 text-danger" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadParams()}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-danger-border bg-card px-2.5 py-1 text-[11px] font-medium text-danger-ink transition hover:bg-sunken"
          >
            <RefreshCw size={11} />
            重试
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {validationError && (
            <div className="rounded-xl border border-danger-border bg-danger-soft px-3.5 py-2 text-xs text-danger-ink">
              {validationError}
            </div>
          )}

          {/* 单章目标字数 */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-ink-secondary">单章目标字数</span>
            <div className="flex flex-wrap items-center gap-2">
              {TARGET_WORD_PRESETS.map((preset) => {
                const active = params.targetWordsPerChapter === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setValidationError(null);
                      setParams((p) => ({ ...p, targetWordsPerChapter: preset }));
                    }}
                    className={[
                      'whitespace-nowrap rounded-xl border px-3 py-1.5 text-xs font-medium transition tabular-nums',
                      active
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border bg-paper text-ink-secondary hover:bg-sunken hover:text-ink'
                    ].join(' ')}
                  >
                    {preset} 字
                  </button>
                );
              })}
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-ink-muted">自定义</span>
                <input
                  type="number"
                  min={TARGET_WORDS_MIN}
                  max={TARGET_WORDS_MAX}
                  step={100}
                  value={params.targetWordsPerChapter}
                  onChange={(e) => {
                    setValidationError(null);
                    setParams((p) => ({
                      ...p,
                      targetWordsPerChapter: Number(e.target.value) || 0
                    }));
                  }}
                  aria-label="自定义单章目标字数"
                  className="w-24 rounded-xl border border-border-strong bg-paper px-2.5 py-1.5 text-xs text-ink tabular-nums outline-none focus:border-accent/60 focus:bg-card"
                />
                <span className="text-xs text-ink-muted">字（500～15000）</span>
              </div>
            </div>
          </div>

          {/* 叙事视角 POV */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-ink-secondary">叙事视角（POV）</span>
            <div className="grid gap-2 sm:grid-cols-3">
              {POV_MODE_OPTIONS.map((opt) => {
                const active = params.povMode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setValidationError(null);
                      setParams((p) => ({ ...p, povMode: opt.value }));
                    }}
                    className={[
                      'rounded-xl border px-3 py-2 text-left text-xs font-medium transition',
                      active
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border bg-paper text-ink-secondary hover:bg-sunken hover:text-ink'
                    ].join(' ')}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <label className="mt-2 block">
              <span className="mb-1 block text-[11.5px] text-ink-muted">
                主视角角色名（可选，留空不锁固定角色；单章可在章纲顶部单独覆写）
              </span>
              <input
                list="writing-params-pov-chars"
                maxLength={POV_NAME_MAX_LEN}
                value={params.povCharacterName}
                onChange={(e) => setParams((p) => ({ ...p, povCharacterName: e.target.value }))}
                placeholder="例如：林栖"
                className="w-full rounded-xl border border-border-strong bg-paper px-3 py-2 text-[13px] text-ink placeholder:text-ink-placeholder outline-none focus:border-accent/60 focus:bg-card"
              />
              {characters.length > 0 && (
                <datalist id="writing-params-pov-chars">
                  {characters.map((ch) => (
                    <option key={ch.id} value={ch.name} />
                  ))}
                </datalist>
              )}
            </label>
          </div>

          {/* 平台节奏模板 */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-ink-secondary">平台节奏模板</span>
            <div className="grid gap-2 sm:grid-cols-2">
              {PLATFORM_PACING_OPTIONS.map((opt) => {
                const active = params.platformPacing === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setValidationError(null);
                      setParams((p) => ({ ...p, platformPacing: opt.value }));
                    }}
                    className={[
                      'rounded-xl border px-3 py-2 text-left text-xs font-medium transition',
                      active
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border bg-paper text-ink-secondary hover:bg-sunken hover:text-ink'
                    ].join(' ')}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 黄金三章钩子强约束 */}
          <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-paper px-3.5 py-3">
            <div className="min-w-0">
              <div className="text-xs font-medium text-ink">
                黄金三章强约束（第 1～3 章强化冲突、人设与章尾钩子）
              </div>
              <p className="mt-0.5 text-[11px] text-ink-muted">
                写第 1~3 章时自动强化开篇冲突、人设亮明与章尾强钩子
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={params.goldenThreeChaptersGuard}
              aria-label="黄金三章强约束"
              onClick={() =>
                setParams((p) => ({
                  ...p,
                  goldenThreeChaptersGuard: !p.goldenThreeChaptersGuard
                }))
              }
              className={[
                'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition',
                params.goldenThreeChaptersGuard ? 'bg-accent' : 'bg-border-strong'
              ].join(' ')}
            >
              <span
                className={[
                  'inline-block h-4 w-4 rounded-full bg-card shadow-sm transition-transform',
                  params.goldenThreeChaptersGuard ? 'translate-x-6' : 'translate-x-1'
                ].join(' ')}
              />
            </button>
          </div>

          {/* 补充行文备注 */}
          <label className="block">
            <div className="mb-1 flex items-center justify-between text-xs font-medium text-ink-secondary">
              <span>补充行文备注（可选）</span>
              <span className="text-[11px] text-ink-muted tabular-nums">
                {params.customStyleNote.length} / {STYLE_NOTE_MAX_LEN}
              </span>
            </div>
            <textarea
              rows={2}
              maxLength={STYLE_NOTE_MAX_LEN}
              value={params.customStyleNote}
              onChange={(e) => setParams((p) => ({ ...p, customStyleNote: e.target.value }))}
              placeholder="例如：对话多用短句、少景物大段铺陈，避免说教式结尾"
              className="w-full resize-y rounded-xl border border-border-strong bg-paper p-2.5 text-[13px] leading-5 text-ink placeholder:text-ink-placeholder outline-none focus:border-accent/60 focus:bg-card"
            />
          </label>

          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving}
              title="保存全书默认网文创作参数"
              className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
            >
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              保存创作参数
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
