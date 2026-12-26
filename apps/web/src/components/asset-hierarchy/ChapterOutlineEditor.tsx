'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  Sliders
} from 'lucide-react';
import {
  emitLocalEvent,
  getChapterOutline,
  getReadableErrorMessage,
  getWritingParams,
  listCharacters,
  updateChapterOutline,
  updateChapterWritingParams
} from '@/lib/api/writer-agent-api';
import { useToast } from '@/components/ui/toast';
import { useWorkspaceStore } from '@/stores/workspace-store';
import {
  CHAPTER_PACING_ROLE_OPTIONS,
  DEFAULT_WRITING_PARAMS,
  formatWritingParamsSummary,
  PLATFORM_PACING_OPTIONS,
  POV_MODE_OPTIONS,
  POV_NAME_MAX_LEN,
  STYLE_NOTE_MAX_LEN,
  TARGET_WORDS_MAX,
  TARGET_WORDS_MIN,
  validateWritingParamsDraft,
  WRITING_PARAMS_CHAPTER_SAVED_COPY
} from '@/components/settings/WritingParamsCard';
import { Field, inputCls } from './CharacterEditDrawer';
import type {
  ChapterOutline,
  ChapterPacingRole,
  CharacterCard,
  PlatformPacing,
  PovMode,
  WritingParams,
  WritingParamsOverride
} from '@/types/workspace';

export type MultilineArrayField = 'sceneSequence' | 'infoRelease' | 'foreshadowActions';
export type MultilineDrafts = Record<MultilineArrayField, string>;

export function arrayToText(arr?: Array<unknown>): string {
  if (!arr) return '';
  return arr.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('\n');
}

export function textToArray(text: string): string[] {
  return (text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function buildMultilineDrafts(outline?: Partial<ChapterOutline> | null): MultilineDrafts {
  return {
    sceneSequence: arrayToText(outline?.sceneSequence),
    infoRelease: arrayToText(outline?.infoRelease),
    foreshadowActions: arrayToText(outline?.foreshadowActions)
  };
}

export function applyMultilineDraftsToOutline(
  outline: ChapterOutline,
  drafts: MultilineDrafts
): ChapterOutline {
  return {
    ...outline,
    sceneSequence: textToArray(drafts.sceneSequence),
    infoRelease: textToArray(drafts.infoRelease),
    foreshadowActions: textToArray(drafts.foreshadowActions)
  };
}

type Props = { projectId: string; chapterId: string };

export function ChapterOutlineEditor({ projectId, chapterId }: Props) {
  const { show } = useToast();
  const hydrateWorkspace = useWorkspaceStore((state) => state.hydrateWorkspace);
  const bumpAssetVersion = useWorkspaceStore((state) => state.bumpAssetVersion);
  const [outline, setOutline] = useState<ChapterOutline | null>(null);
  const [multilineDrafts, setMultilineDrafts] = useState<MultilineDrafts>(() =>
    buildMultilineDrafts(null)
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  // M3-2 / S-01 / B-05：章级网文创作参数覆写
  const [paramsOpen, setParamsOpen] = useState(false);
  const [bookParams, setBookParams] = useState<WritingParams>({ ...DEFAULT_WRITING_PARAMS });
  const [chapterOverride, setChapterOverride] = useState<WritingParamsOverride>({});
  const [characters, setCharacters] = useState<CharacterCard[]>([]);
  const [savingParams, setSavingParams] = useState(false);
  const [paramsValidationError, setParamsValidationError] = useState<string | null>(null);

  const loadOutline = useCallback(async () => {
    setOutline(null);
    setLoading(true);
    setLoadError(null);
    setDirty(false);
    setMultilineDrafts(buildMultilineDrafts(null));
    try {
      const o = await getChapterOutline(projectId, chapterId);
      const nextOutline: ChapterOutline = o ?? { chapterId, projectId, status: 'draft' };
      setOutline(nextOutline);
      setMultilineDrafts(buildMultilineDrafts(nextOutline));
    } catch (e) {
      const msg = getReadableErrorMessage(e);
      setLoadError(msg);
      show(msg, { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [projectId, chapterId, show]);

  // T-04 (AC-29): 切换 chapterId 首行立即 setOutline(null) 清空旧章纲并展示加载态，彻底消除切章残影闪烁
  useEffect(() => {
    setOutline(null);
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setDirty(false);
    setMultilineDrafts(buildMultilineDrafts(null));
    void getChapterOutline(projectId, chapterId)
      .then((o) => {
        if (cancelled) return;
        const nextOutline: ChapterOutline = o ?? { chapterId, projectId, status: 'draft' };
        setOutline(nextOutline);
        setMultilineDrafts(buildMultilineDrafts(nextOutline));
      })
      .catch((e) => {
        if (cancelled) return;
        const msg = getReadableErrorMessage(e);
        setLoadError(msg);
        show(msg, { type: 'error' });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, chapterId, show]);

  useEffect(() => {
    let cancelled = false;
    setParamsValidationError(null);
    void Promise.all([
      getWritingParams(projectId, chapterId).catch(() => null),
      listCharacters(projectId).catch(() => [] as CharacterCard[])
    ]).then(([paramsRes, charList]) => {
      if (cancelled) return;
      if (paramsRes) {
        setBookParams({ ...DEFAULT_WRITING_PARAMS, ...(paramsRes.bookParams ?? paramsRes.effectiveParams) });
        setChapterOverride(paramsRes.chapterOverride ?? {});
      } else {
        setBookParams({ ...DEFAULT_WRITING_PARAMS });
        setChapterOverride({});
      }
      setCharacters(charList);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, chapterId]);

  const hasChapterOverride = Object.values(chapterOverride).some(
    (v) => v !== undefined && v !== null && v !== ''
  );

  async function handleSaveChapterParams() {
    if (savingParams) return;
    setParamsValidationError(null);
    const cleaned: WritingParamsOverride = {};
    if (typeof chapterOverride.targetWordsPerChapter === 'number' && chapterOverride.targetWordsPerChapter > 0) {
      cleaned.targetWordsPerChapter = Math.round(chapterOverride.targetWordsPerChapter);
    }
    if (chapterOverride.povMode) cleaned.povMode = chapterOverride.povMode;
    if (chapterOverride.povCharacterName?.trim()) {
      cleaned.povCharacterName = chapterOverride.povCharacterName.trim();
    }
    if (chapterOverride.platformPacing) cleaned.platformPacing = chapterOverride.platformPacing;
    const tag = chapterOverride.chapterTag ?? chapterOverride.chapterPacingRole;
    if (tag) {
      cleaned.chapterTag = tag;
      cleaned.chapterPacingRole = tag;
    }
    if (chapterOverride.customStyleNote?.trim()) {
      cleaned.customStyleNote = chapterOverride.customStyleNote.trim();
    }

    const check = validateWritingParamsDraft(cleaned);
    if (!check.ok) {
      setParamsValidationError(check.message);
      return;
    }

    const wirePayload =
      Object.keys(cleaned).length === 0
        ? null
        : {
            targetWordsPerChapter: cleaned.targetWordsPerChapter ?? null,
            povMode: cleaned.povMode ?? null,
            povCharacterName: cleaned.povCharacterName ?? null,
            platformPacing: cleaned.platformPacing ?? null,
            customStyleNote: cleaned.customStyleNote ?? null,
            ...(cleaned.chapterTag
              ? { chapterTag: cleaned.chapterTag, chapterPacingRole: cleaned.chapterTag }
              : { chapterPacingRole: null })
          };

    setSavingParams(true);
    try {
      const updated = await updateChapterWritingParams(projectId, chapterId, wirePayload);
      setBookParams({ ...DEFAULT_WRITING_PARAMS, ...(updated.bookParams ?? bookParams) });
      setChapterOverride(updated.chapterOverride ?? {});
      bumpAssetVersion('writing_params');
      emitLocalEvent('writing_params_updated', {
        scope: 'chapter',
        pov_mode: updated.effectiveParams.povMode,
        platform_pacing: updated.effectiveParams.platformPacing,
        target_words: updated.effectiveParams.targetWordsPerChapter,
        golden_three_guard: Boolean(updated.effectiveParams.goldenThreeChaptersGuard)
      });
      show(WRITING_PARAMS_CHAPTER_SAVED_COPY, { type: 'success' });
    } catch (e) {
      show(getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setSavingParams(false);
    }
  }

  async function handleResetChapterParams() {
    if (savingParams) return;
    setSavingParams(true);
    setParamsValidationError(null);
    try {
      const updated = await updateChapterWritingParams(projectId, chapterId, null);
      setBookParams({ ...DEFAULT_WRITING_PARAMS, ...(updated.bookParams ?? bookParams) });
      setChapterOverride(updated.chapterOverride ?? {});
      bumpAssetVersion('writing_params');
      show('已恢复继承全书默认创作参数', { type: 'success' });
    } catch (e) {
      show(getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setSavingParams(false);
    }
  }

  function patch<K extends keyof ChapterOutline>(key: K, value: ChapterOutline[K]) {
    setOutline((prev) => (prev ? { ...prev, [key]: value } : prev));
    setDirty(true);
  }

  function handleMultilineChange(field: MultilineArrayField, rawValue: string) {
    setMultilineDrafts((prev) => ({ ...prev, [field]: rawValue }));
    setDirty(true);
  }

  function commitMultilineField(field: MultilineArrayField) {
    setOutline((prev) => (prev ? { ...prev, [field]: textToArray(multilineDrafts[field]) } : prev));
  }

  async function handleSave() {
    if (!outline || saving) return;
    setSaving(true);
    try {
      const payload = applyMultilineDraftsToOutline(outline, multilineDrafts);
      const updated = await updateChapterOutline(projectId, chapterId, payload);
      setOutline(updated);
      setMultilineDrafts(buildMultilineDrafts(updated));
      setDirty(false);
      await hydrateWorkspace(projectId);
      show('章纲已保存', { type: 'success' });
    } catch (e) {
      show(getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-paper text-ink-muted">
        <div className="flex items-center gap-2 text-xs">
          <Loader2 size={16} className="animate-spin text-accent" />
          <span>正在加载章纲…</span>
        </div>
      </div>
    );
  }

  if (loadError || !outline) {
    return (
      <div className="grid h-full place-items-center bg-paper p-6">
        <div className="w-full max-w-sm rounded-2xl border border-danger-border bg-danger-soft p-5 text-center">
          <AlertCircle size={22} className="mx-auto text-danger" />
          <p className="mt-2 text-[13px] font-medium text-danger-ink">
            {loadError || '加载章纲失败，请稍后重试'}
          </p>
          <button
            type="button"
            onClick={() => void loadOutline()}
            className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-border-strong bg-card px-3.5 py-1.5 text-xs font-medium text-ink transition hover:bg-sunken"
          >
            <RefreshCw size={12} />
            重试加载
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-paper">
      <header className="flex items-center justify-between border-b border-border bg-card px-6 py-3">
        <div className="flex items-center gap-2">
          <ClipboardList size={15} className="text-accent" />
          <span className="text-sm font-semibold text-ink">章纲</span>
          {dirty && (
            <span className="inline-flex items-center gap-1 rounded-full border border-warn-border bg-warn-soft px-2 py-0.5 text-[11px] font-medium text-warn-ink">
              <span className="size-1.5 rounded-full bg-warn" />
              未保存
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={!dirty || saving}
          title={saving ? '正在保存章纲…' : !dirty ? '暂无未保存修改' : '保存章纲'}
          className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-3.5 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
        >
          {saving ? <Loader2 size={13} className="animate-spin" /> : dirty ? <Save size={13} /> : <Check size={13} />}
          <span>{dirty ? '保存' : '已保存'}</span>
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-6">
        <div className="mx-auto max-w-[680px] space-y-4">
          {/* UI-17 / OPS C-67 / S-01 / B-05：章级网文创作参数覆写折叠区 */}
          <section className="rounded-2xl border border-border bg-card shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
            <button
              type="button"
              onClick={() => setParamsOpen((v) => !v)}
              className="flex w-full items-center justify-between gap-2 px-5 py-3 text-left transition hover:bg-sunken/70"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Sliders size={14} className="shrink-0 text-accent" />
                <span className="text-xs font-semibold text-ink">本章参数覆写</span>
                <span className="truncate text-[11px] text-ink-muted">
                  {hasChapterOverride
                    ? `已覆写 · ${formatWritingParamsSummary({ ...bookParams, ...chapterOverride })}`
                    : `当前继承全书：${formatWritingParamsSummary(bookParams)}`}
                </span>
              </div>
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-accent">
                {paramsOpen ? '收起覆写' : '展开覆写'}
                {paramsOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              </span>
            </button>

            {paramsOpen && (
              <div className="space-y-3 border-t border-border px-5 py-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-ink-muted">
                    当前沿用全书默认参数，可为加更章、番外或反派视角章单独调整
                  </span>
                  <button
                    type="button"
                    disabled={savingParams || !hasChapterOverride}
                    onClick={() => void handleResetChapterParams()}
                    title={hasChapterOverride ? '清除本章覆写并恢复继承全书默认参数' : '当前已完全继承全书默认参数'}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-paper px-2.5 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <RotateCcw size={11} />
                    恢复继承全书
                  </button>
                </div>

                {paramsValidationError && (
                  <div className="rounded-xl border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-ink">
                    {paramsValidationError}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="block text-[11px] font-medium text-ink-secondary">
                      单章目标字数（留空继承 {bookParams.targetWordsPerChapter} 字）
                    </span>
                    <input
                      type="number"
                      min={TARGET_WORDS_MIN}
                      max={TARGET_WORDS_MAX}
                      step={100}
                      value={chapterOverride.targetWordsPerChapter ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setChapterOverride((prev) => ({
                          ...prev,
                          targetWordsPerChapter: raw === '' ? undefined : Number(raw)
                        }));
                      }}
                      placeholder={`继承全书（${bookParams.targetWordsPerChapter}）`}
                      className={inputCls}
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="block text-[11px] font-medium text-ink-secondary">
                      叙事视角（POV）
                    </span>
                    <select
                      value={chapterOverride.povMode ?? ''}
                      onChange={(e) =>
                        setChapterOverride((prev) => ({
                          ...prev,
                          povMode: (e.target.value || undefined) as PovMode | undefined
                        }))
                      }
                      className={inputCls}
                    >
                      <option value="">继承全书设置</option>
                      {POV_MODE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="block text-[11px] font-medium text-ink-secondary">
                      本章主视角角色名（留空继承全书）
                    </span>
                    <input
                      list="chapter-outline-pov-chars"
                      maxLength={POV_NAME_MAX_LEN}
                      value={chapterOverride.povCharacterName ?? ''}
                      onChange={(e) =>
                        setChapterOverride((prev) => ({
                          ...prev,
                          povCharacterName: e.target.value
                        }))
                      }
                      placeholder={
                        bookParams.povCharacterName
                          ? `继承全书（${bookParams.povCharacterName}）`
                          : '如：番外视角角色名'
                      }
                      className={inputCls}
                    />
                    {characters.length > 0 && (
                      <datalist id="chapter-outline-pov-chars">
                        {characters.map((ch) => (
                          <option key={ch.id} value={ch.name} />
                        ))}
                      </datalist>
                    )}
                  </label>

                  <label className="block space-y-1">
                    <span className="block text-[11px] font-medium text-ink-secondary">
                      平台节奏模板
                    </span>
                    <select
                      value={chapterOverride.platformPacing ?? ''}
                      onChange={(e) =>
                        setChapterOverride((prev) => ({
                          ...prev,
                          platformPacing: (e.target.value || undefined) as PlatformPacing | undefined
                        }))
                      }
                      className={inputCls}
                    >
                      <option value="">继承全书设置</option>
                      {PLATFORM_PACING_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="space-y-1.5">
                  <span className="block text-[11px] font-medium text-ink-secondary">
                    本章定位标签（影响主编审稿爽点与钩子口径）
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {CHAPTER_PACING_ROLE_OPTIONS.map((opt) => {
                      const currentTag =
                        chapterOverride.chapterTag ?? chapterOverride.chapterPacingRole ?? 'regular';
                      const active = currentTag === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() =>
                            setChapterOverride((prev) => ({
                              ...prev,
                              chapterTag: opt.value as ChapterPacingRole,
                              chapterPacingRole: opt.value as ChapterPacingRole
                            }))
                          }
                          className={[
                            'whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11px] font-medium transition',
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

                <label className="block space-y-1">
                  <span className="block text-[11px] font-medium text-ink-secondary">
                    本章补充行文备注（≤ {STYLE_NOTE_MAX_LEN} 字）
                  </span>
                  <input
                    maxLength={STYLE_NOTE_MAX_LEN}
                    value={chapterOverride.customStyleNote ?? ''}
                    onChange={(e) =>
                      setChapterOverride((prev) => ({
                        ...prev,
                        customStyleNote: e.target.value
                      }))
                    }
                    placeholder="例如：本章为雨夜潜入戏，多用短句与环境留白"
                    className={inputCls}
                  />
                </label>

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={savingParams}
                    onClick={() => void handleSaveChapterParams()}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-btn-primary px-3.5 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {savingParams ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
                    保存本章参数
                  </button>
                </div>
              </div>
            )}
          </section>

          <div className="space-y-4 rounded-2xl border border-border bg-card p-6 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
          <Field label="章节功能"><input value={outline.chapterFunction ?? ''} onChange={(e) => patch('chapterFunction', e.target.value)} className={inputCls} /></Field>
          <Field label="主角目标"><input value={outline.protagonistGoal ?? ''} onChange={(e) => patch('protagonistGoal', e.target.value)} className={inputCls} /></Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="外部障碍"><input value={outline.externalObstacle ?? ''} onChange={(e) => patch('externalObstacle', e.target.value)} className={inputCls} /></Field>
            <Field label="内部障碍"><input value={outline.internalObstacle ?? ''} onChange={(e) => patch('internalObstacle', e.target.value)} className={inputCls} /></Field>
          </div>
          <Field label="场景序列（每行一条）">
            <textarea
              value={multilineDrafts.sceneSequence}
              onChange={(e) => handleMultilineChange('sceneSequence', e.target.value)}
              onBlur={() => commitMultilineField('sceneSequence')}
              rows={4}
              className={inputCls + ' resize-y'}
            />
          </Field>
          <Field label="信息释放（每行一条）">
            <textarea
              value={multilineDrafts.infoRelease}
              onChange={(e) => handleMultilineChange('infoRelease', e.target.value)}
              onBlur={() => commitMultilineField('infoRelease')}
              rows={3}
              className={inputCls + ' resize-y'}
            />
          </Field>
          <Field label="回报节拍"><input value={outline.payoffBeat ?? ''} onChange={(e) => patch('payoffBeat', e.target.value)} className={inputCls} /></Field>
          <Field label="伏笔动作（每行一条）">
            <textarea
              value={multilineDrafts.foreshadowActions}
              onChange={(e) => handleMultilineChange('foreshadowActions', e.target.value)}
              onBlur={() => commitMultilineField('foreshadowActions')}
              rows={3}
              className={inputCls + ' resize-y'}
            />
          </Field>
          <Field label="章末钩子"><input value={outline.chapterEndHook ?? ''} onChange={(e) => patch('chapterEndHook', e.target.value)} className={inputCls} /></Field>
          <Field label="状态变化"><input value={outline.stateChange ?? ''} onChange={(e) => patch('stateChange', e.target.value)} className={inputCls} /></Field>
          </div>
        </div>
      </div>
    </div>
  );
}
