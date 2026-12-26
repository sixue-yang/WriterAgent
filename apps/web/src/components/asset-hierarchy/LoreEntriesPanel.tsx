'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookMarked,
  Check,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Search,
  Star,
  Trash2,
  X
} from 'lucide-react';
import {
  createLoreEntry,
  deleteLoreEntry,
  getReadableErrorMessage,
  listLoreEntries,
  updateLoreEntry
} from '@/lib/api/writer-agent-api';
import { ESCAPE_PRIORITY, useModalEscape } from '@/lib/modal-escape-stack';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import { useConfirm, useConfirmDanger } from '@/components/ui/confirm-dialog';
import { Field, inputCls } from './CharacterEditDrawer';
import type { LoreCategory, LoreEntry } from '@/types/workspace';

export type LoreFilterCategory = 'all' | LoreCategory;

export const LORE_CATEGORIES: ReadonlyArray<{ key: LoreCategory; label: string }> = [
  { key: 'power_system', label: '战力境界' },
  { key: 'item', label: '道具宝物' },
  { key: 'faction', label: '势力宗门' },
  { key: 'location', label: '地理场景' },
  { key: 'rule', label: '世界铁律' },
  { key: 'other', label: '其他' }
];

export const LORE_CATEGORY_LABEL: Record<LoreCategory, string> = {
  power_system: '战力境界',
  item: '道具宝物',
  faction: '势力宗门',
  location: '地理场景',
  rule: '世界铁律',
  other: '其他'
};

export const LORE_EMPTY_LIBRARY_COPY =
  '还没有世界词条，记录战力境界、道具或势力规则防吃设定';
export const LORE_EMPTY_FILTER_COPY = '没有找到匹配的词条';
export const LORE_CORE_RULE_TOOLTIP =
  '勾选后每章写前自动注入，建议仅勾选最重要的规则';
export const CORE_RULE_TOKEN_WARN_THRESHOLD = 650;

/** 拆分中英文逗号/顿号分隔字符串为去重非空数组（失焦或保存时调用，输入过程不吞逗号）。 */
export function parseCommaList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const seg of (raw || '').split(/[,，、]/)) {
    const trimmed = seg.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** 按分类与关键词（词条名、别名、一句话摘要、标签）过滤词条列表。 */
export function filterLoreEntries(
  entries: ReadonlyArray<LoreEntry>,
  category: LoreFilterCategory,
  query: string
): LoreEntry[] {
  const q = (query || '').trim().toLowerCase();
  return entries.filter((entry) => {
    if (category !== 'all' && entry.category !== category) return false;
    if (!q) return true;
    if (entry.name.toLowerCase().includes(q)) return true;
    if ((entry.summary || '').toLowerCase().includes(q)) return true;
    if ((entry.aliases ?? []).some((a) => a.toLowerCase().includes(q))) return true;
    if ((entry.tags ?? []).some((t) => t.toLowerCase().includes(q))) return true;
    return false;
  });
}

/** S-03：估算所有 `isCoreRule=true` 核心铁律词条的总 Token 占用（与后端 1.5 字/token 口径一致）。 */
export function estimateCoreRulesTokens(entries: ReadonlyArray<LoreEntry>): number {
  let chars = 0;
  for (const entry of entries) {
    if (!entry.isCoreRule) continue;
    chars += (entry.name || '').length + (entry.summary || '').length + Math.min(200, (entry.detail || '').length);
  }
  if (chars === 0) return 0;
  return Math.max(1, Math.floor((chars * 2) / 3));
}

type LoreDraft = {
  id: string | null;
  category: LoreCategory;
  name: string;
  aliasesText: string;
  summary: string;
  detail: string;
  isCoreRule: boolean;
  tagsText: string;
};

function makeEmptyDraft(): LoreDraft {
  return {
    id: null,
    category: 'power_system',
    name: '',
    aliasesText: '',
    summary: '',
    detail: '',
    isCoreRule: false,
    tagsText: ''
  };
}

function entryToDraft(entry: LoreEntry): LoreDraft {
  return {
    id: entry.id,
    category: entry.category ?? 'other',
    name: entry.name ?? '',
    aliasesText: (entry.aliases ?? []).join('，'),
    summary: entry.summary ?? '',
    detail: entry.detail ?? '',
    isCoreRule: Boolean(entry.isCoreRule),
    tagsText: (entry.tags ?? []).join('，')
  };
}

type Props = {
  projectId: string;
  selectedId?: string | null;
  onSelect?: (entryId: string | null) => void;
};

export function LoreEntriesPanel({ projectId, selectedId, onSelect }: Props) {
  const { assetVersion, bumpAssetVersion } = useWorkspaceStore();
  const { show } = useToast();
  const confirm = useConfirm();
  const confirmDanger = useConfirmDanger();

  const [entries, setEntries] = useState<LoreEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [filterCategory, setFilterCategory] = useState<LoreFilterCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [draft, setDraft] = useState<LoreDraft>(() => makeEmptyDraft());
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [nameError, setNameError] = useState('');

  const loadEntries = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setLoadError('');
    try {
      const list = await listLoreEntries(projectId, { limit: 200 });
      setEntries(list);
    } catch (error) {
      setLoadError(getReadableErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries, assetVersion]);

  // 响应左侧设定目录选中指定词条或「+ 新建词条」
  useEffect(() => {
    if (!selectedId || selectedId === '__all__') return;
    if (selectedId === '__new__') {
      setDraft(makeEmptyDraft());
      setDirty(false);
      setNameError('');
      setDrawerOpen(true);
      return;
    }
    const found = entries.find((item) => item.id === selectedId);
    if (found && (!drawerOpen || draft.id !== found.id)) {
      setDraft(entryToDraft(found));
      setDirty(false);
      setNameError('');
      setDrawerOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, entries]);

  const requestCloseDrawer = useCallback(async () => {
    if (saving || deleting) return;
    if (dirty) {
      const ok = await confirm({
        title: '放弃未保存的词条修改？',
        body: '关闭抽屉后，当前尚未保存的词条内容将会丢失。',
        confirmLabel: '放弃修改',
        cancelLabel: '继续编辑',
        danger: true
      });
      if (!ok) return;
    }
    setDrawerOpen(false);
    setDirty(false);
    setNameError('');
    onSelect?.('__all__');
  }, [confirm, deleting, dirty, onSelect, saving]);

  useModalEscape(drawerOpen, () => void requestCloseDrawer(), {
    id: 'lore-entry-drawer',
    priority: ESCAPE_PRIORITY.DRAWER,
    canClose: !saving && !deleting
  });

  async function openCreateDrawer() {
    if (drawerOpen && dirty) {
      const ok = await confirm({
        title: '放弃未保存的词条修改？',
        body: '切换到新建词条后，当前尚未保存的内容将会丢失。',
        confirmLabel: '放弃修改',
        cancelLabel: '继续编辑',
        danger: true
      });
      if (!ok) return;
    }
    setDraft(makeEmptyDraft());
    setDirty(false);
    setNameError('');
    setDrawerOpen(true);
  }

  async function openEditDrawer(entry: LoreEntry) {
    if (drawerOpen && dirty && draft.id !== entry.id) {
      const ok = await confirm({
        title: '放弃未保存的词条修改？',
        body: '切换词条后，当前尚未保存的内容将会丢失。',
        confirmLabel: '放弃修改',
        cancelLabel: '继续编辑',
        danger: true
      });
      if (!ok) return;
    }
    setDraft(entryToDraft(entry));
    setDirty(false);
    setNameError('');
    setDrawerOpen(true);
    onSelect?.(entry.id);
  }

  function patchDraft<K extends keyof LoreDraft>(key: K, value: LoreDraft[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setDirty(true);
    if (key === 'name') setNameError('');
  }

  async function handleSave() {
    if (saving || deleting) return;
    const trimmedName = draft.name.trim();
    if (!trimmedName || trimmedName.length > 80) {
      setNameError('请填写词条名称（1～80 字）');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        category: draft.category,
        name: trimmedName,
        aliases: parseCommaList(draft.aliasesText),
        summary: draft.summary.trim(),
        detail: draft.detail.trim(),
        isCoreRule: draft.isCoreRule,
        tags: parseCommaList(draft.tagsText)
      };
      if (draft.id) {
        const updated = await updateLoreEntry(projectId, draft.id, payload);
        setEntries((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        setDraft(entryToDraft(updated));
        show('词条已保存', { type: 'success' });
      } else {
        const created = await createLoreEntry(projectId, payload);
        setEntries((prev) => [created, ...prev]);
        setDraft(entryToDraft(created));
        onSelect?.(created.id);
        show('已新建词条', { type: 'success' });
      }
      setDirty(false);
      bumpAssetVersion('lore');
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(entry: { id: string; name: string }) {
    if (deleting) return;
    const displayName = entry.name.length > 24 ? `${entry.name.slice(0, 24)}…` : entry.name;
    const ok = await confirmDanger(
      `删除词条「${displayName}」？`,
      '删除后无法撤销，写前上下文将不再召回该词条。',
      '确认删除'
    );
    if (!ok) return;
    setDeleting(true);
    try {
      await deleteLoreEntry(projectId, entry.id);
      setEntries((prev) => prev.filter((item) => item.id !== entry.id));
      if (draft.id === entry.id) {
        setDrawerOpen(false);
        setDirty(false);
        onSelect?.('__all__');
      }
      bumpAssetVersion('lore');
      show('已删除词条', { type: 'success' });
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setDeleting(false);
    }
  }

  const filteredEntries = useMemo(
    () => filterLoreEntries(entries, filterCategory, searchQuery),
    [entries, filterCategory, searchQuery]
  );

  const coreRuleTokens = useMemo(() => estimateCoreRulesTokens(entries), [entries]);
  const isFiltered = filterCategory !== 'all' || searchQuery.trim().length > 0;
  const saveDisabled = saving || deleting || !draft.name.trim() || draft.name.trim().length > 80;

  return (
    <div className="flex h-full flex-col bg-paper">
      {/* 顶栏 */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-6 py-3">
        <div className="flex items-center gap-2">
          <BookMarked size={15} className="text-accent" />
          <span className="text-sm font-semibold text-ink">世界词条（战力 / 道具 / 势力）</span>
          <span className="text-xs text-ink-muted">共 {entries.length} 条</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadEntries()}
            disabled={loading}
            title={loading ? '正在刷新词条列表…' : '刷新词条'}
            className="inline-flex items-center gap-1 rounded-xl border border-border bg-paper px-2.5 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
          >
            {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            刷新
          </button>
          <button
            type="button"
            onClick={() => void openCreateDrawer()}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-btn-primary px-3.5 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
          >
            <Plus size={13} />
            新建词条
          </button>
        </div>
      </header>

      {/* 筛选与搜索行 */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border bg-paper px-6 py-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setFilterCategory('all')}
            className={[
              'whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium transition',
              filterCategory === 'all'
                ? 'border-accent-border bg-accent-soft text-accent'
                : 'border-border bg-card text-ink-secondary hover:border-border-strong hover:text-ink'
            ].join(' ')}
          >
            全部
          </button>
          {LORE_CATEGORIES.map((cat) => {
            const active = filterCategory === cat.key;
            return (
              <button
                key={cat.key}
                type="button"
                onClick={() => setFilterCategory(cat.key)}
                className={[
                  'whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium transition',
                  active
                    ? 'border-accent-border bg-accent-soft text-accent'
                    : 'border-border bg-card text-ink-secondary hover:border-border-strong hover:text-ink'
                ].join(' ')}
              >
                {cat.label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-56">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-muted" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索词条名、别名或规则…"
            className="w-full rounded-xl border border-border-strong bg-card py-1.5 pl-8 pr-7 text-xs text-ink outline-none placeholder:text-ink-placeholder focus:border-accent/60"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="清空搜索"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-muted hover:text-ink"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* S-03 核心铁律预算柔和提醒 */}
      {coreRuleTokens >= CORE_RULE_TOKEN_WARN_THRESHOLD && (
        <div className="mx-6 mt-3 flex items-center gap-2 rounded-xl border border-warn-border bg-warn-soft px-3.5 py-2 text-xs text-warn-ink">
          <AlertTriangle size={14} className="shrink-0 text-warn" />
          <span>
            当前常驻「核心铁律」词条约占 {coreRuleTokens} tokens（写前预算上限约 800 tokens），建议仅对最关键的底层法则勾选核心铁律，其余词条会在写前按场景自动召回。
          </span>
        </div>
      )}

      {/* 内容区（Loading / Error / Empty / List 四态） */}
      <div className="min-h-0 flex-1 overflow-auto p-6">
        {loadError && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-ink">
            <div className="flex items-center gap-2">
              <AlertCircle size={15} className="shrink-0 text-danger" />
              <span>{loadError}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadEntries()}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-danger-border bg-card px-2.5 py-1 text-[11px] font-medium text-danger transition hover:bg-danger-soft"
            >
              <RefreshCw size={11} />
              重试
            </button>
          </div>
        )}

        {loading && entries.length === 0 ? (
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="h-32 animate-pulse rounded-2xl border border-border bg-card p-4"
              >
                <div className="h-4 w-24 rounded bg-track" />
                <div className="mt-3 h-3 w-full rounded bg-track" />
                <div className="mt-2 h-3 w-2/3 rounded bg-track" />
              </div>
            ))}
          </div>
        ) : !loadError && entries.length === 0 ? (
          <div className="grid h-full min-h-[260px] place-items-center">
            <div className="max-w-sm rounded-2xl border border-border bg-card p-6 text-center shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
              <span className="mx-auto grid size-10 place-items-center rounded-xl bg-accent-soft text-accent">
                <BookMarked size={18} />
              </span>
              <p className="mt-3 text-[13px] leading-6 text-ink-secondary">{LORE_EMPTY_LIBRARY_COPY}</p>
              <button
                type="button"
                onClick={() => void openCreateDrawer()}
                className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
              >
                <Plus size={13} />
                新建第一条词条
              </button>
            </div>
          </div>
        ) : filteredEntries.length === 0 && isFiltered ? (
          <div className="grid h-full min-h-[220px] place-items-center">
            <div className="text-center">
              <p className="text-xs text-ink-muted">{LORE_EMPTY_FILTER_COPY}</p>
              <button
                type="button"
                onClick={() => {
                  setFilterCategory('all');
                  setSearchQuery('');
                }}
                className="mt-3 rounded-xl border border-border bg-card px-3.5 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
              >
                清除筛选
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            {filteredEntries.map((entry) => {
              const isSelected = drawerOpen && draft.id === entry.id;
              return (
                <article
                  key={entry.id}
                  onClick={() => void openEditDrawer(entry)}
                  className={[
                    'group relative flex cursor-pointer flex-col rounded-2xl border bg-card p-4 shadow-[0_1px_3px_rgba(28,25,23,0.03)] transition',
                    isSelected
                      ? 'border-accent/60 ring-1 ring-accent-border'
                      : 'border-border hover:border-border-strong hover:shadow-[0_6px_20px_rgba(28,25,23,0.06)]'
                  ].join(' ')}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="whitespace-nowrap rounded-full bg-parchment px-2 py-0.5 text-[11px] font-medium text-ink-secondary">
                        {LORE_CATEGORY_LABEL[entry.category] ?? '其他'}
                      </span>
                      {entry.isCoreRule && (
                        <span
                          title={LORE_CORE_RULE_TOOLTIP}
                          className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-accent-border bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent"
                        >
                          <Star size={10} className="fill-current" />
                          核心铁律
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDelete({ id: entry.id, name: entry.name });
                      }}
                      aria-label={`删除词条 ${entry.name}`}
                      title="删除词条"
                      className="rounded-lg p-1 text-ink-muted opacity-100 transition hover:bg-danger-soft hover:text-danger focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>

                  <h3 className="mt-2 truncate text-[14px] font-semibold text-ink">{entry.name}</h3>
                  {entry.aliases && entry.aliases.length > 0 && (
                    <div className="mt-0.5 truncate text-[11px] text-ink-muted">
                      别名：{entry.aliases.join(' / ')}
                    </div>
                  )}
                  <p className="mt-2 line-clamp-2 text-[12.5px] leading-5 text-ink-secondary">
                    {entry.summary || entry.detail || '点击补充核心规则与详细设定…'}
                  </p>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* 词条编辑抽屉（z-[200]，接入全局 Esc 栈 DRAWER 优先级） */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-[200] flex justify-end bg-black/35 backdrop-blur-[1px] dark:bg-black/60"
          role="dialog"
          aria-modal="true"
          aria-labelledby="lore-drawer-title"
          onClick={() => void requestCloseDrawer()}
        >
          <div
            className="flex h-full w-[min(94vw,480px)] flex-col border-l border-border bg-card shadow-[0_20px_50px_rgba(28,25,23,0.16)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-3.5">
              <div className="min-w-0">
                <h2 id="lore-drawer-title" className="truncate text-[15px] font-semibold text-ink">
                  {draft.id ? `编辑词条 · ${draft.name || '未命名'}` : '新建世界词条'}
                </h2>
                <p className="text-[11px] text-ink-muted">
                  写前按名称/别名双路精准召回，防止百章吃设定
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {draft.id && (
                  <button
                    type="button"
                    onClick={() => void handleDelete({ id: draft.id!, name: draft.name || '该词条' })}
                    disabled={deleting || saving}
                    title="删除词条"
                    aria-label="删除词条"
                    className="rounded-lg p-1.5 text-ink-muted transition hover:bg-danger-soft hover:text-danger disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={saveDisabled}
                  title={
                    saving
                      ? '正在保存词条…'
                      : !draft.name.trim()
                        ? '请先填写词条名称（1～80 字）'
                        : '保存词条'
                  }
                  className="inline-flex items-center gap-1 rounded-xl bg-btn-primary px-3 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {saving ? <Loader2 size={12} className="animate-spin" /> : dirty || !draft.id ? <Save size={12} /> : <Check size={12} />}
                  <span>{dirty || !draft.id ? '保存' : '已保存'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void requestCloseDrawer()}
                  aria-label="关闭词条编辑抽屉"
                  className="rounded-lg p-1.5 text-ink-muted transition hover:bg-parchment hover:text-ink"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-auto p-5">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <Field label="词条名称（必填，1～80 字）">
                  <input
                    value={draft.name}
                    maxLength={80}
                    onChange={(e) => patchDraft('name', e.target.value)}
                    placeholder="例如：金丹境、青铜灯塔"
                    className={[
                      inputCls,
                      nameError ? 'border-danger focus:border-danger' : ''
                    ].join(' ')}
                  />
                  {nameError && <p className="mt-1 text-[11px] text-danger-ink">{nameError}</p>}
                </Field>
                <Field label="词条分类">
                  <select
                    value={draft.category}
                    onChange={(e) => patchDraft('category', e.target.value as LoreCategory)}
                    className={inputCls}
                  >
                    {LORE_CATEGORIES.map((cat) => (
                      <option key={cat.key} value={cat.key}>
                        {cat.label}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <Field label="别名（中英文逗号均可分隔）">
                <input
                  value={draft.aliasesText}
                  onChange={(e) => patchDraft('aliasesText', e.target.value)}
                  placeholder="例如：内丹，金丹大道（用于写前精准召回）"
                  className={inputCls}
                />
              </Field>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-paper p-3">
                <input
                  type="checkbox"
                  checked={draft.isCoreRule}
                  onChange={(e) => patchDraft('isCoreRule', e.target.checked)}
                  className="mt-0.5 size-4 rounded accent-accent"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-ink">设为世界核心铁律（写前常驻）</div>
                  <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
                    勾选后每章写前自动注入，请控制在核心规则内。
                  </p>
                </div>
              </label>

              <Field label="一句话核心规则 / 简介">
                <input
                  value={draft.summary}
                  onChange={(e) => patchDraft('summary', e.target.value)}
                  placeholder="高度凝练的规则或作用，便于写前快速注入"
                  className={inputCls}
                />
              </Field>

              <Field label="详细设定">
                <textarea
                  value={draft.detail}
                  onChange={(e) => patchDraft('detail', e.target.value)}
                  rows={6}
                  placeholder="等级划分、副作用、来历、限制条件等完整设定…"
                  className={inputCls + ' resize-y leading-6'}
                />
              </Field>

              <Field label="标签（中英文逗号均可分隔）">
                <input
                  value={draft.tagsText}
                  onChange={(e) => patchDraft('tagsText', e.target.value)}
                  placeholder="例如：第一卷，禁物，核心体系"
                  className={inputCls}
                />
              </Field>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
