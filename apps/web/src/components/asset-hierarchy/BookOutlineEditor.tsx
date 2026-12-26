'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Loader2, Plus, Save, ScrollText, Trash2 } from 'lucide-react';
import { getReadableErrorMessage, updateStoryAsset } from '@/lib/api/writer-agent-api';
import type { OutlineItem } from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import { useConfirm, useConfirmDanger } from '@/components/ui/confirm-dialog';

type Props = {
  projectId: string;
  assetType?: 'outline' | 'story_core' | 'worldbuilding' | 'note';
  assetId?: string;
};

export const OUTLINE_AI_CONFLICT_BANNER_COPY = 'AI 搭档已更新此大纲，是否加载最新版本？';

export function parseOutline(content: string): OutlineItem[] {
  try {
    const data = JSON.parse(content);
    if (Array.isArray(data)) {
      return data.map((it: unknown) => {
        const item = it as Record<string, unknown>;
        return {
          chapter: typeof item.chapter === 'number' ? item.chapter : null,
          title: String(item.title ?? ''),
          summary: String(item.summary ?? ''),
          keyEvents: Array.isArray(item.keyEvents) ? item.keyEvents.map((e) => String(e)) : []
        };
      });
    }
  } catch {
    /* 兼容自由文本 */
  }
  return content.trim() ? [{ chapter: null, title: '既有大纲', summary: content, keyEvents: [] }] : [];
}

/** 构造远端资产内容签名，用于检测外部 AI 更新冲突。 */
export function buildAssetSignature(title: string, content: string): string {
  return `${title}\u0000${content}`;
}

/** AC-20：判定外部 AI 更新动作应自动同步、展示冲突横幅还是无操作。 */
export function detectExternalOutlineConflict(opts: {
  lastSyncedSignature: string;
  remoteSignature: string;
  isDirty: boolean;
}): 'none' | 'auto_sync' | 'conflict' {
  if (!opts.lastSyncedSignature || opts.lastSyncedSignature === opts.remoteSignature) {
    return 'none';
  }
  return opts.isDirty ? 'conflict' : 'auto_sync';
}

export function BookOutlineEditor({ projectId, assetType = 'outline', assetId }: Props) {
  const { workspace, hydrateWorkspace, assetVersion } = useWorkspaceStore();
  const { show } = useToast();
  const confirm = useConfirm();
  const confirmDanger = useConfirmDanger();

  const isOutline = assetType === 'outline';
  const items = useMemo(
    () => (workspace?.storyAssets ?? []).filter((a) => a.type === assetType),
    [workspace?.storyAssets, assetType]
  );
  const emptyHint = isOutline
    ? '尚无全书总纲，可以让左侧 AI 搭档帮你先拟一份骨架。'
    : '尚无内容，可在左侧目录点「+」新建。';

  const [activeId, setActiveId] = useState<string | null>(assetId ?? null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [hasExternalConflict, setHasExternalConflict] = useState(false);
  const lastSyncedSigRef = useRef<string>('');
  const loadedAssetIdRef = useRef<string | null>(null);

  const activeAsset = useMemo(
    () => items.find((a) => a.id === activeId) ?? null,
    [items, activeId]
  );

  function loadAssetIntoLocal(asset: { id: string; title: string; content: string }) {
    setTitle(asset.title);
    if (isOutline) setOutline(parseOutline(asset.content));
    else setContent(asset.content);
    setIsDirty(false);
    setHasExternalConflict(false);
    loadedAssetIdRef.current = asset.id;
    lastSyncedSigRef.current = buildAssetSignature(asset.title, asset.content);
  }

  // 响应外部 prop assetId 切换
  useEffect(() => {
    if (assetId && assetId !== activeId) {
      setActiveId(assetId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetId]);

  // 初始选中第一条
  useEffect(() => {
    if (!activeId && !assetId && items.length > 0) {
      setActiveId(items[0].id);
    }
  }, [activeId, assetId, items]);

  // 切换 activeId 或远端 storyAssets / assetVersion 变更时的同步与冲突检测（AC-20）
  useEffect(() => {
    if (!activeAsset) return;
    const remoteSig = buildAssetSignature(activeAsset.title, activeAsset.content);
    if (loadedAssetIdRef.current !== activeAsset.id) {
      loadAssetIntoLocal(activeAsset);
      return;
    }
    const decision = detectExternalOutlineConflict({
      lastSyncedSignature: lastSyncedSigRef.current,
      remoteSignature: remoteSig,
      isDirty
    });
    if (decision === 'auto_sync') {
      loadAssetIntoLocal(activeAsset);
    } else if (decision === 'conflict') {
      setHasExternalConflict(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAsset, assetVersion]);

  async function handleSelectAsset(nextId: string) {
    if (nextId === activeId) return;
    if (isDirty) {
      const ok = await confirm({
        title: '离开当前编辑内容？',
        body: '当前尚有未保存的修改，切换条目将丢失这些未保存内容。',
        confirmLabel: '放弃并切换',
        cancelLabel: '继续编辑',
        danger: true
      });
      if (!ok) return;
    }
    setActiveId(nextId);
  }

  function patchItem(idx: number, patch: Partial<OutlineItem>) {
    setOutline((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
    setIsDirty(true);
  }

  function addItem() {
    setOutline((prev) => [...prev, { chapter: null, title: '新章节', summary: '', keyEvents: [] }]);
    setIsDirty(true);
  }

  async function removeItem(idx: number) {
    const ok = await confirmDanger(
      '删除该大纲条目？',
      '删除后需点击保存生效，保存前刷新仍可恢复。',
      '确认删除'
    );
    if (!ok) return;
    setOutline((prev) => prev.filter((_, i) => i !== idx));
    setIsDirty(true);
  }

  async function handleSave() {
    if (!projectId || !activeId || saving) return;
    setSaving(true);
    try {
      const payloadTitle = title.trim() || '未命名';
      const payloadContent = isOutline ? JSON.stringify(outline, null, 2) : content;
      await updateStoryAsset(projectId, activeId, { title: payloadTitle, content: payloadContent });
      lastSyncedSigRef.current = buildAssetSignature(payloadTitle, payloadContent);
      setIsDirty(false);
      setHasExternalConflict(false);
      await hydrateWorkspace(projectId);
      show('已保存', { type: 'success' });
    } catch (e) {
      show('保存失败：' + getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex h-full bg-paper">
      {isOutline && (
        <aside className="w-52 shrink-0 overflow-auto border-r border-border bg-parchment p-2.5">
          <div className="px-2 py-1 text-[11px] font-semibold text-ink-secondary">总纲列表</div>
          {items.map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => void handleSelectAsset(o.id)}
              className={[
                'block w-full truncate rounded-lg px-2 py-1.5 text-left text-[12.5px] transition',
                activeId === o.id
                  ? 'bg-card font-medium text-ink shadow-sm'
                  : 'text-ink-secondary hover:bg-track'
              ].join(' ')}
            >
              <ScrollText size={11} className="mr-1.5 inline text-accent" />
              {o.title || '未命名'}
            </button>
          ))}
          {!items.length && (
            <div className="px-2 py-2 text-[11px] leading-5 text-ink-muted">{emptyHint}</div>
          )}
        </aside>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-auto p-6">
        <div className="mx-auto flex w-full max-w-[720px] flex-1 flex-col space-y-3">
          {/* AC-20 / OPS C-43：外部 AI 更新冲突横幅 */}
          {hasExternalConflict && activeAsset && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn-border bg-warn-soft px-4 py-2.5 text-xs text-warn-ink">
              <div className="flex items-center gap-2">
                <AlertTriangle size={14} className="shrink-0 text-warn" />
                <span className="font-medium">{OUTLINE_AI_CONFLICT_BANNER_COPY}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    lastSyncedSigRef.current = buildAssetSignature(activeAsset.title, activeAsset.content);
                    setHasExternalConflict(false);
                  }}
                  className="whitespace-nowrap rounded-lg border border-warn-border bg-card px-2.5 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
                >
                  保留我的编辑
                </button>
                <button
                  type="button"
                  onClick={() => loadAssetIntoLocal(activeAsset)}
                  className="whitespace-nowrap rounded-lg bg-btn-primary px-2.5 py-1 text-[11px] font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
                >
                  加载最新
                </button>
              </div>
            </div>
          )}

          {!isOutline && items.length > 1 && (
            <select
              value={activeId ?? ''}
              onChange={(e) => void handleSelectAsset(e.target.value)}
              className="w-full rounded-xl border border-border-strong bg-card px-3 py-2 text-sm text-ink outline-none focus:border-accent/60"
            >
              {items.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title || '未命名'}
                </option>
              ))}
            </select>
          )}

          {activeId ? (
            <div className="flex flex-1 flex-col rounded-2xl border border-border bg-card p-6 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
              <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
                <input
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setIsDirty(true);
                  }}
                  className="min-w-0 flex-1 bg-transparent text-lg font-semibold text-ink outline-none placeholder:text-ink-placeholder"
                  placeholder="标题"
                />
                <div className="flex shrink-0 items-center gap-2">
                  {isDirty && (
                    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-warn-border bg-warn-soft px-2 py-0.5 text-[11px] font-medium text-warn-ink">
                      <span className="size-1.5 rounded-full bg-warn" />
                      未保存
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleSave()}
                    disabled={saving || !isDirty}
                    title={saving ? '正在保存…' : !isDirty ? '暂无未保存修改' : '保存修改'}
                    className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-btn-primary px-3.5 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {saving ? <Loader2 size={13} className="animate-spin" /> : isDirty ? <Save size={13} /> : <Check size={13} />}
                    <span>{isDirty ? '保存' : '已保存'}</span>
                  </button>
                </div>
              </div>

              {isOutline ? (
                <div className="mt-4 space-y-3">
                  {outline.map((it, idx) => (
                    <div key={idx} className="rounded-xl border border-border bg-paper p-3.5">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-ink-muted">第</span>
                        <input
                          type="number"
                          value={it.chapter ?? ''}
                          onChange={(e) =>
                            patchItem(idx, {
                              chapter: e.target.value === '' ? null : Number(e.target.value)
                            })
                          }
                          className="w-16 rounded-lg border border-border-strong bg-card px-2 py-1 text-xs text-ink outline-none focus:border-accent/60"
                          placeholder="章号"
                        />
                        <span className="text-[11px] text-ink-muted">章</span>
                        <input
                          value={it.title}
                          onChange={(e) => patchItem(idx, { title: e.target.value })}
                          className="min-w-0 flex-1 rounded-lg border border-border-strong bg-card px-2.5 py-1 text-xs font-medium text-ink outline-none focus:border-accent/60"
                          placeholder="章节标题"
                        />
                        <button
                          type="button"
                          onClick={() => void removeItem(idx)}
                          className="rounded p-1 text-ink-muted transition hover:bg-danger-soft hover:text-danger"
                          title="删除条目"
                          aria-label={`删除第 ${idx + 1} 条大纲`}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                      <textarea
                        value={it.summary}
                        onChange={(e) => patchItem(idx, { summary: e.target.value })}
                        rows={2}
                        className="mt-2 w-full resize-none rounded-lg border border-border-strong bg-card px-2.5 py-1.5 text-xs leading-5 text-ink-secondary outline-none focus:border-accent/60"
                        placeholder="本章核心摘要"
                      />
                      <input
                        value={it.keyEvents.join('；')}
                        onChange={(e) =>
                          patchItem(idx, {
                            keyEvents: e.target.value
                              .split(/[；;]/)
                              .map((s) => s.trim())
                              .filter(Boolean)
                          })
                        }
                        className="mt-2 w-full rounded-lg border border-border-strong bg-card px-2.5 py-1.5 text-xs text-ink-secondary outline-none focus:border-accent/60"
                        placeholder="关键事件（用「；」分隔）"
                      />
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={addItem}
                    className="inline-flex items-center gap-1 rounded-xl border border-dashed border-border-strong px-3 py-2 text-xs text-ink-secondary transition hover:bg-sunken hover:text-ink"
                  >
                    <Plus size={12} />
                    添加大纲条目
                  </button>
                </div>
              ) : (
                <textarea
                  value={content}
                  onChange={(e) => {
                    setContent(e.target.value);
                    setIsDirty(true);
                  }}
                  rows={18}
                  className="mt-4 w-full flex-1 resize-none bg-transparent text-[14.5px] leading-8 text-ink outline-none placeholder:text-ink-placeholder"
                  placeholder="在这里记录你的设定、规则或创作备忘…"
                />
              )}
            </div>
          ) : (
            <div className="grid h-full place-items-center text-sm text-ink-muted">
              <div className="text-center">
                <ScrollText size={32} className="mx-auto text-border-strong" />
                <p className="mt-2 text-xs">{emptyHint}</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
