'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Loader2, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import {
  emitLocalEvent,
  getFeatureFlags,
  getReadableErrorMessage
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import type { FeatureFlags } from '@/types/workspace';

export const DEFAULT_FEATURE_FLAGS: FeatureFlags = {
  autoMemorySync: true,
  wordCountDropGuard: true,
  wordCountDropThresholdPct: 40,
  llmDeepExtraction: true,
  plagiarismGuard: true,
  plagiarismAutoRewrite: true,
  plagiarismMaxConsecutiveChars: 12,
  autoFollowCanvas: true,
  editorReviewEnabled: true
};

export const WORD_DROP_MIN_PCT = 20;
export const WORD_DROP_MAX_PCT = 70;
export const PLAGIARISM_MIN_CHARS = 8;
export const PLAGIARISM_MAX_CHARS = 20;

export const FEATURE_FLAGS_TITLE = '功能开关与护栏';
export const FEATURE_FLAGS_SUBTITLE =
  '按需开启或关闭高成本 AI 能力与防误改护栏，保存后立即生效，无需重启';
export const FEATURE_FLAGS_SAVED_COPY = '功能开关已保存并立即生效';

export type FeatureFlagToggleKey =
  | 'autoMemorySync'
  | 'wordCountDropGuard'
  | 'llmDeepExtraction'
  | 'plagiarismGuard'
  | 'autoFollowCanvas'
  | 'editorReviewEnabled';

export const FEATURE_FLAG_ITEMS: ReadonlyArray<{
  key: FeatureFlagToggleKey;
  title: string;
  description: string;
}> = [
  {
    key: 'autoMemorySync',
    title: '写后自动整理记忆',
    description: '关闭后保存章节不再后台调 AI 提取摘要与伏笔，可省额度'
  },
  {
    key: 'wordCountDropGuard',
    title: '整章覆写字数突降保护',
    description: '覆盖正文骤降超阈值时自动转待审 Diff 防误删'
  },
  {
    key: 'llmDeepExtraction',
    title: '原文上传启用 AI 深度技法提炼',
    description: '关闭后默认仅走免费的 0-Token 规则快速提取'
  },
  {
    key: 'plagiarismGuard',
    title: '修订稿防照搬洗稿护栏',
    description: '自动比对参考原文与素材防抄句，命中高危时高亮拦截'
  },
  {
    key: 'autoFollowCanvas',
    title: 'AI 写入时自动跟随画布',
    description: '与对话顶栏「跟随画布」实时同步，关闭后不自动跳转右侧视图'
  },
  {
    key: 'editorReviewEnabled',
    title: '主编级四维审稿单',
    description: '控制编辑器「主编审稿」功能启停'
  }
];

export function validateFeatureFlagsDraft(
  draft: FeatureFlags
): { ok: true } | { ok: false; message: string } {
  const dropPct = Number(draft.wordCountDropThresholdPct);
  if (
    !Number.isFinite(dropPct) ||
    !Number.isInteger(dropPct) ||
    dropPct < WORD_DROP_MIN_PCT ||
    dropPct > WORD_DROP_MAX_PCT
  ) {
    return {
      ok: false,
      message: `字数突降保护阈值需在 ${WORD_DROP_MIN_PCT}%～${WORD_DROP_MAX_PCT}% 之间`
    };
  }
  const maxChars = Number(draft.plagiarismMaxConsecutiveChars);
  if (
    !Number.isFinite(maxChars) ||
    !Number.isInteger(maxChars) ||
    maxChars < PLAGIARISM_MIN_CHARS ||
    maxChars > PLAGIARISM_MAX_CHARS
  ) {
    return {
      ok: false,
      message: `防洗稿连续重合阈值需在 ${PLAGIARISM_MIN_CHARS}～${PLAGIARISM_MAX_CHARS} 字之间`
    };
  }
  return { ok: true };
}

export function countChangedFeatureFlagKeys(prev: FeatureFlags, next: FeatureFlags): number {
  const keys = Object.keys(DEFAULT_FEATURE_FLAGS) as Array<keyof FeatureFlags>;
  let count = 0;
  for (const key of keys) {
    if (prev[key] !== next[key]) count += 1;
  }
  return count;
}

type Props = {
  highlighted?: boolean;
};

export function FeatureFlagsPanel({ highlighted = false }: Props) {
  const { featureFlags, saveFeatureFlags } = useWorkspaceStore();
  const { show } = useToast();

  const [draft, setDraft] = useState<FeatureFlags>({
    ...DEFAULT_FEATURE_FLAGS,
    ...(featureFlags ?? {})
  });
  const [savedSnapshot, setSavedSnapshot] = useState<FeatureFlags>({
    ...DEFAULT_FEATURE_FLAGS,
    ...(featureFlags ?? {})
  });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const fetchFlags = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const fresh = await getFeatureFlags();
      const merged = { ...DEFAULT_FEATURE_FLAGS, ...fresh };
      setDraft(merged);
      setSavedSnapshot(merged);
      useWorkspaceStore.setState({
        featureFlags: merged,
        autoFollowCanvas: merged.autoFollowCanvas
      });
    } catch (error) {
      setErrorMsg(getReadableErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchFlags();
  }, [fetchFlags]);

  useEffect(() => {
    if (!featureFlags) return;
    setDraft((prev) => ({
      ...prev,
      autoFollowCanvas: featureFlags.autoFollowCanvas
    }));
  }, [featureFlags]);

  async function handleSave() {
    if (saving) return;
    setValidationError(null);
    const check = validateFeatureFlagsDraft(draft);
    if (!check.ok) {
      setValidationError(check.message);
      return;
    }
    setSaving(true);
    try {
      const payload: FeatureFlags = {
        ...draft,
        wordCountDropThresholdPct: Math.round(Number(draft.wordCountDropThresholdPct)),
        plagiarismMaxConsecutiveChars: Math.round(Number(draft.plagiarismMaxConsecutiveChars))
      };
      const updated = await saveFeatureFlags(payload);
      const merged = { ...DEFAULT_FEATURE_FLAGS, ...updated };
      const changedKeysCount = countChangedFeatureFlagKeys(savedSnapshot, merged);
      setDraft(merged);
      setSavedSnapshot(merged);
      emitLocalEvent('feature_flags_updated', {
        changed_keys_count: changedKeysCount,
        auto_memory_sync: merged.autoMemorySync,
        plagiarism_guard: merged.plagiarismGuard,
        word_count_drop_guard: merged.wordCountDropGuard
      });
      show(FEATURE_FLAGS_SAVED_COPY, { type: 'success' });
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      id="settings-feature-flags"
      className={[
        'space-y-4 rounded-2xl border bg-card p-6 shadow-[0_1px_3px_rgba(28,25,23,0.03)] transition',
        highlighted ? 'border-accent ring-2 ring-accent/25' : 'border-border'
      ].join(' ')}
    >
      <div>
        <div className="flex items-center gap-2 text-sm font-semibold text-ink">
          <ShieldCheck size={15} className="text-accent" />
          {FEATURE_FLAGS_TITLE}
        </div>
        <p className="mt-1 text-xs text-ink-muted">{FEATURE_FLAGS_SUBTITLE}</p>
      </div>

      {loading ? (
        <div className="space-y-2.5" aria-label="正在加载功能开关">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="h-14 animate-pulse rounded-xl bg-parchment" />
          ))}
        </div>
      ) : errorMsg ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-ink">
          <div className="flex min-w-0 items-center gap-2">
            <AlertCircle size={14} className="shrink-0 text-danger" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => void fetchFlags()}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-danger-border bg-card px-2.5 py-1 text-[11px] font-medium text-danger-ink transition hover:bg-sunken"
          >
            <RefreshCw size={11} />
            重试
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
          {validationError && (
            <div className="rounded-xl border border-danger-border bg-danger-soft px-3.5 py-2 text-xs text-danger-ink">
              {validationError}
            </div>
          )}

          {FEATURE_FLAG_ITEMS.map((item) => {
            const enabled = Boolean(draft[item.key]);
            return (
              <div
                key={item.key}
                className="rounded-xl border border-border bg-paper px-4 py-3 transition"
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-ink">{item.title}</div>
                    <p className="mt-0.5 text-[11.5px] leading-5 text-ink-muted">
                      {item.description}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    aria-label={item.title}
                    onClick={() => {
                      setValidationError(null);
                      setDraft((prev) => ({ ...prev, [item.key]: !prev[item.key] }));
                    }}
                    className={[
                      'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition',
                      enabled ? 'bg-accent' : 'bg-border-strong'
                    ].join(' ')}
                  >
                    <span
                      className={[
                        'inline-block h-4 w-4 rounded-full bg-card shadow-sm transition-transform',
                        enabled ? 'translate-x-6' : 'translate-x-1'
                      ].join(' ')}
                    />
                  </button>
                </div>

                {item.key === 'wordCountDropGuard' && enabled && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/80 pt-2.5 text-xs">
                    <span className="text-ink-secondary">字数突降触发阈值（默认 40%）</span>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={WORD_DROP_MIN_PCT}
                        max={WORD_DROP_MAX_PCT}
                        value={draft.wordCountDropThresholdPct}
                        onChange={(e) => {
                          setValidationError(null);
                          setDraft((prev) => ({
                            ...prev,
                            wordCountDropThresholdPct: Number(e.target.value) || 0
                          }));
                        }}
                        aria-label="字数突降保护阈值百分比"
                        className="w-20 rounded-lg border border-border-strong bg-card px-2.5 py-1 text-xs text-ink tabular-nums outline-none focus:border-accent/60"
                      />
                      <span className="text-ink-muted">%（20～70）</span>
                    </div>
                  </div>
                )}

                {item.key === 'plagiarismGuard' && enabled && (
                  <div className="mt-3 space-y-2.5 border-t border-border/80 pt-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-ink-secondary">高危连续重合字数阈值（默认 12 字）</span>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="number"
                          min={PLAGIARISM_MIN_CHARS}
                          max={PLAGIARISM_MAX_CHARS}
                          value={draft.plagiarismMaxConsecutiveChars}
                          onChange={(e) => {
                            setValidationError(null);
                            setDraft((prev) => ({
                              ...prev,
                              plagiarismMaxConsecutiveChars: Number(e.target.value) || 0
                            }));
                          }}
                          aria-label="防洗稿连续重合字数阈值"
                          className="w-20 rounded-lg border border-border-strong bg-card px-2.5 py-1 text-xs text-ink tabular-nums outline-none focus:border-accent/60"
                        />
                        <span className="text-ink-muted">字（8～20）</span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-3">
                      <span className="text-ink-secondary">命中高危时自动避重重写一次</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={draft.plagiarismAutoRewrite}
                        aria-label="命中高危时自动避重重写一次"
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            plagiarismAutoRewrite: !prev.plagiarismAutoRewrite
                          }))
                        }
                        className={[
                          'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition',
                          draft.plagiarismAutoRewrite ? 'bg-accent' : 'bg-border-strong'
                        ].join(' ')}
                      >
                        <span
                          className={[
                            'inline-block h-3.5 w-3.5 rounded-full bg-card shadow-sm transition-transform',
                            draft.plagiarismAutoRewrite ? 'translate-x-[18px]' : 'translate-x-1'
                          ].join(' ')}
                        />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          <div className="flex justify-end pt-2">
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving}
              title="保存功能开关与护栏设置并立即生效"
              className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
            >
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              保存开关设置
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
