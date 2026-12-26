'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  ScrollText,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import {
  createForeshadow,
  deleteForeshadow,
  emitLocalEvent,
  getReadableErrorMessage,
  listForeshadowing,
  listForeshadows,
  resolveForeshadowEventSync,
  updateForeshadow
} from '@/lib/api/writer-agent-api';
import { ESCAPE_PRIORITY, useModalEscape } from '@/lib/modal-escape-stack';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import { useConfirm, useConfirmDanger } from '@/components/ui/confirm-dialog';
import { Field, inputCls } from './CharacterEditDrawer';
import { formatChapterDisplayTitle } from '@/components/chapter-tree/ChapterTreeByVolume';
import type {
  ChapterSummary,
  Foreshadow,
  ForeshadowSyncAction,
  ForeshadowingEventRecord
} from '@/types/workspace';

type Props = {
  projectId: string;
  selectedId?: string | null;
  onSelect: (foreshadowId: string) => void;
};

export const FORESHADOW_EMPTY_COPY =
  '还没有伏笔记录，建一条长短线伏笔让剧情环环相扣';
export const FORESHADOW_TITLE_REQUIRED_COPY = '请填写伏笔标题（1～120 字）';
export const FORESHADOW_OVERDUE_BADGE = '已逾期';

export const STATUS_COLUMNS: ReadonlyArray<{
  key: Foreshadow['status'];
  label: string;
  dot: string;
}> = [
  { key: 'untriggered', label: '未触发', dot: 'bg-ink-muted' },
  { key: 'planted', label: '已埋', dot: 'bg-accent' },
  { key: 'advancing', label: '推进中', dot: 'bg-warn' },
  { key: 'resolved', label: '已回收', dot: 'bg-success' },
  { key: 'deferred', label: '延期', dot: 'bg-locked' },
  { key: 'abandoned', label: '废弃', dot: 'bg-danger' }
];

export const LAYER_OPTIONS: ReadonlyArray<{ key: 'short' | 'mid' | 'long'; label: string }> = [
  { key: 'short', label: '短线' },
  { key: 'mid', label: '中线' },
  { key: 'long', label: '长线' }
];

const LAYER_LABEL: Record<string, string> = {
  short: '短线',
  mid: '中线',
  long: '长线'
};

const EVENT_ACTION_LABEL: Record<string, string> = {
  planted: '埋设',
  advancing: '推进',
  resolved: '疑似回收'
};

/** 判定某条伏笔是否已逾期（优先读取后端 isOverdue，否则基于章节序实时推导）。 */
export function isForeshadowOverdue(
  foreshadow: Pick<Foreshadow, 'status' | 'isOverdue' | 'targetResolveChapterId'>,
  chapters: ReadonlyArray<Pick<ChapterSummary, 'id' | 'chapterOrder'>>
): boolean {
  if (foreshadow.status !== 'planted' && foreshadow.status !== 'advancing') {
    return false;
  }
  if (foreshadow.isOverdue) return true;
  if (!foreshadow.targetResolveChapterId || chapters.length === 0) return false;
  const targetChapter = chapters.find((ch) => ch.id === foreshadow.targetResolveChapterId);
  if (!targetChapter) return false;
  const maxOrder = chapters.reduce((max, ch) => Math.max(max, ch.chapterOrder), 0);
  return maxOrder > targetChapter.chapterOrder;
}

/** B-03：将已逾期伏笔自动置顶，再按 sortOrder / code 稳定排序。 */
export function sortForeshadowsWithOverdueFirst(
  items: ReadonlyArray<Foreshadow>,
  chapters: ReadonlyArray<Pick<ChapterSummary, 'id' | 'chapterOrder'>>
): Foreshadow[] {
  return [...items].sort((a, b) => {
    const aOverdue = isForeshadowOverdue(a, chapters) ? 1 : 0;
    const bOverdue = isForeshadowOverdue(b, chapters) ? 1 : 0;
    if (aOverdue !== bOverdue) return bOverdue - aOverdue;
    const aSort = a.sortOrder ?? 0;
    const bSort = b.sortOrder ?? 0;
    if (aSort !== bSort) return aSort - bSort;
    return (a.code ?? '').localeCompare(b.code ?? '');
  });
}

/** 判定待确认写后伏笔事件是否属于「疑似回收」审批流（需展示确认回收/仅记为阶段推进/忽略 3 按钮）。 */
export function isSuspectedResolveEvent(ev: Pick<ForeshadowingEventRecord, 'action'>): boolean {
  return ev.action === 'resolved';
}

/** 解析写后伏笔事件审批的目标台账 ID（兼容已自动命中与下拉手动选择）。 */
export function resolveEffectiveEventForeshadowId(
  ev: Pick<ForeshadowingEventRecord, 'id' | 'foreshadowId'>,
  action: ForeshadowSyncAction,
  selectedMap: Readonly<Record<string, string>>,
  explicitForeshadowId?: string
): string | undefined {
  if (explicitForeshadowId?.trim()) return explicitForeshadowId.trim();
  if (action === 'link' || action === 'confirm_resolve' || action === 'mark_advancing') {
    return (ev.foreshadowId || selectedMap[ev.id] || '').trim() || undefined;
  }
  return (ev.foreshadowId || '').trim() || undefined;
}

/** 判定疑似回收事件是否需要作者先选择目标伏笔台账，以及对应动作按钮禁用态与 promote 入口。 */
export function getSuspectedResolveControls(
  ev: Pick<ForeshadowingEventRecord, 'id' | 'action' | 'foreshadowId'>,
  selectedMap: Readonly<Record<string, string>>,
  foreshadowCount: number
): {
  needsTargetSelector: boolean;
  effectiveForeshadowId?: string;
  canConfirmOrAdvance: boolean;
  disabledReason?: string;
  showPromote: boolean;
} {
  const effectiveForeshadowId = resolveEffectiveEventForeshadowId(ev, 'confirm_resolve', selectedMap);
  const needsTargetSelector = !ev.foreshadowId && foreshadowCount > 0;
  const canConfirmOrAdvance = Boolean(effectiveForeshadowId);
  const disabledReason = canConfirmOrAdvance
    ? undefined
    : foreshadowCount > 0
      ? '请先在下拉框中选择要同步的目标伏笔台账'
      : '当前尚无伏笔台账，可点击「转为新伏笔台账」建档或忽略';
  return {
    needsTargetSelector,
    effectiveForeshadowId,
    canConfirmOrAdvance,
    disabledReason,
    showPromote: !ev.foreshadowId
  };
}

/** S-02：计算已埋设距今间隔章数。 */
export function computePlantedGapChapters(
  foreshadow: Pick<Foreshadow, 'status' | 'plantedChapterId'>,
  chapters: ReadonlyArray<Pick<ChapterSummary, 'id' | 'chapterOrder'>>
): number | null {
  if (foreshadow.status !== 'planted' && foreshadow.status !== 'advancing') return null;
  if (!foreshadow.plantedChapterId || chapters.length === 0) return null;
  const planted = chapters.find((ch) => ch.id === foreshadow.plantedChapterId);
  if (!planted) return null;
  const maxOrder = chapters.reduce((max, ch) => Math.max(max, ch.chapterOrder), 0);
  const gap = maxOrder - planted.chapterOrder;
  return gap >= 0 ? gap : null;
}

function truncateTitle(title: string, maxLen = 24): string {
  const clean = (title || '未命名伏笔').trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

type ForeshadowDraft = {
  id: string | null;
  code: string;
  title: string;
  layer: string;
  status: string;
  surfaceTrace: string;
  truePointer: string;
  plantedChapterId: string;
  targetResolveChapterId: string;
  actualResolveChapterId: string;
};

function makeEmptyDraft(existing: ReadonlyArray<Foreshadow>): ForeshadowDraft {
  const nextOrder = existing.reduce((max, f) => Math.max(max, f.sortOrder || 0), 0) + 1;
  return {
    id: null,
    code: 'F' + String(nextOrder).padStart(3, '0'),
    title: '',
    layer: 'mid',
    status: 'untriggered',
    surfaceTrace: '',
    truePointer: '',
    plantedChapterId: '',
    targetResolveChapterId: '',
    actualResolveChapterId: ''
  };
}

function foreshadowToDraft(f: Foreshadow): ForeshadowDraft {
  return {
    id: f.id,
    code: f.code ?? '',
    title: f.title ?? '',
    layer: f.layer ?? 'mid',
    status: f.status ?? 'untriggered',
    surfaceTrace: f.surfaceTrace ?? '',
    truePointer: f.truePointer ?? '',
    plantedChapterId: f.plantedChapterId ?? '',
    targetResolveChapterId: f.targetResolveChapterId ?? '',
    actualResolveChapterId: f.actualResolveChapterId ?? ''
  };
}

export function ForeshadowBoard({ projectId, selectedId, onSelect }: Props) {
  const { workspace, assetVersion, bumpAssetVersion } = useWorkspaceStore();
  const { show } = useToast();
  const confirm = useConfirm();
  const confirmDanger = useConfirmDanger();

  const chapters = useMemo(
    () =>
      [...(workspace?.chapters ?? [])].sort((a, b) => a.chapterOrder - b.chapterOrder),
    [workspace?.chapters]
  );

  const [foreshadows, setForeshadows] = useState<Foreshadow[]>([]);
  const [events, setEvents] = useState<ForeshadowingEventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [layerFilter, setLayerFilter] = useState<'all' | 'short' | 'mid' | 'long'>('all');
  const [pendingExpanded, setPendingExpanded] = useState(true);
  const [resolvingEventId, setResolvingEventId] = useState<string | null>(null);
  const [linkTargetByEvent, setLinkTargetByEvent] = useState<Record<string, string>>({});

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [draft, setDraft] = useState<ForeshadowDraft>(() => makeEmptyDraft([]));
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [titleError, setTitleError] = useState('');

  const loadData = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setLoadError('');
    try {
      const [list, tracking] = await Promise.all([
        listForeshadows(projectId),
        listForeshadowing(projectId).catch(() => ({ events: [], unresolved: [] }))
      ]);
      setForeshadows(list);
      setEvents(tracking.events ?? []);
    } catch (error) {
      setLoadError(getReadableErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadData();
  }, [loadData, assetVersion]);

  // 响应外部 selectedId（如从左侧 AssetTree 点击某条伏笔）打开编辑抽屉
  useEffect(() => {
    if (!selectedId || selectedId === '__board__') return;
    if (selectedId === '__new__') {
      setDraft(makeEmptyDraft(foreshadows));
      setDirty(false);
      setTitleError('');
      setDrawerOpen(true);
      return;
    }
    const found = foreshadows.find((f) => f.id === selectedId);
    if (found && (!drawerOpen || (draft.id !== found.id && !dirty))) {
      setDraft(foreshadowToDraft(found));
      setDirty(false);
      setTitleError('');
      setDrawerOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, foreshadows]);

  const requestCloseDrawer = useCallback(async () => {
    if (saving || deleting) return;
    if (dirty) {
      const ok = await confirm({
        title: '放弃未保存的伏笔修改？',
        body: '关闭抽屉后，当前尚未保存的伏笔内容将会丢失。',
        confirmLabel: '放弃修改',
        cancelLabel: '继续编辑',
        danger: true
      });
      if (!ok) return;
    }
    setDrawerOpen(false);
    setDirty(false);
    setTitleError('');
  }, [confirm, deleting, dirty, saving]);

  useModalEscape(drawerOpen, () => void requestCloseDrawer(), {
    id: 'foreshadow-detail-drawer',
    priority: ESCAPE_PRIORITY.DRAWER,
    canClose: !saving && !deleting
  });

  async function openCreateDrawer() {
    if (drawerOpen && dirty) {
      const ok = await confirm({
        title: '放弃未保存的伏笔修改？',
        body: '切换到新建伏笔后，当前尚未保存的修改将会丢失。',
        confirmLabel: '放弃修改',
        cancelLabel: '继续编辑',
        danger: true
      });
      if (!ok) return;
    }
    setDraft(makeEmptyDraft(foreshadows));
    setDirty(false);
    setTitleError('');
    setDrawerOpen(true);
  }

  async function openEditDrawer(f: Foreshadow) {
    if (drawerOpen && dirty && draft.id !== f.id) {
      const ok = await confirm({
        title: '放弃未保存的伏笔修改？',
        body: '切换伏笔卡片后，当前尚未保存的修改将会丢失。',
        confirmLabel: '放弃修改',
        cancelLabel: '继续编辑',
        danger: true
      });
      if (!ok) return;
    }
    setDraft(foreshadowToDraft(f));
    setDirty(false);
    setTitleError('');
    setDrawerOpen(true);
    onSelect(f.id);
  }

  function patchDraft<K extends keyof ForeshadowDraft>(key: K, value: ForeshadowDraft[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setDirty(true);
    if (key === 'title') setTitleError('');
  }

  async function handleSave() {
    if (saving || deleting) return;
    const trimmedTitle = draft.title.trim();
    if (!trimmedTitle || trimmedTitle.length > 120) {
      setTitleError(FORESHADOW_TITLE_REQUIRED_COPY);
      return;
    }
    setSaving(true);
    try {
      const payload: Partial<Foreshadow> = {
        code: draft.code.trim() || undefined,
        title: trimmedTitle,
        layer: draft.layer,
        status: draft.status,
        surfaceTrace: draft.surfaceTrace.trim(),
        truePointer: draft.truePointer.trim(),
        plantedChapterId: draft.plantedChapterId || null,
        targetResolveChapterId: draft.targetResolveChapterId || null,
        actualResolveChapterId: draft.actualResolveChapterId || null
      };
      if (draft.id) {
        const updated = await updateForeshadow(projectId, draft.id, payload);
        setForeshadows((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        setDraft(foreshadowToDraft(updated));
        show('伏笔已保存', { type: 'success' });
      } else {
        const order = foreshadows.reduce((max, f) => Math.max(max, f.sortOrder || 0), 0) + 1;
        const created = await createForeshadow(projectId, { ...payload, sortOrder: order });
        setForeshadows((prev) => [...prev, created]);
        setDraft(foreshadowToDraft(created));
        onSelect(created.id);
        show('已新建伏笔', { type: 'success' });
      }
      setDirty(false);
      bumpAssetVersion('foreshadows');
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(f: { id: string; title: string }) {
    if (deleting) return;
    const ok = await confirmDanger(
      `删除伏笔「${truncateTitle(f.title, 24)}」？`,
      '删除后无法撤销，已提取的正文线索记录将解除关联。',
      '确认删除'
    );
    if (!ok) return;
    setDeleting(true);
    try {
      await deleteForeshadow(projectId, f.id);
      setForeshadows((prev) => prev.filter((item) => item.id !== f.id));
      if (draft.id === f.id) {
        setDrawerOpen(false);
        setDirty(false);
      }
      bumpAssetVersion('foreshadows');
      show('已删除伏笔', { type: 'success' });
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setDeleting(false);
    }
  }

  async function handleResolveEvent(
    ev: ForeshadowingEventRecord,
    action: ForeshadowSyncAction,
    explicitForeshadowId?: string
  ) {
    if (resolvingEventId) return;
    const targetForeshadowId = resolveEffectiveEventForeshadowId(
      ev,
      action,
      linkTargetByEvent,
      explicitForeshadowId
    );
    if (
      (action === 'link' || action === 'confirm_resolve' || action === 'mark_advancing') &&
      !targetForeshadowId
    ) {
      show('请先选择要关联的目标伏笔台账', { type: 'warning' });
      return;
    }
    setResolvingEventId(ev.id);
    try {
      const res = await resolveForeshadowEventSync(projectId, ev.id, {
        action,
        ...(targetForeshadowId ? { foreshadowId: targetForeshadowId } : {})
      });
      const toStatus =
        res.foreshadow?.status ??
        (action === 'confirm_resolve'
          ? 'resolved'
          : action === 'mark_advancing'
            ? 'advancing'
            : action === 'promote'
              ? 'planted'
              : action === 'ignore'
                ? 'ignored'
                : 'synced');
      emitLocalEvent('foreshadow_sync_resolved', {
        action,
        to_status: toStatus
      });
      if (action === 'confirm_resolve') {
        show('已确认回收伏笔并更新台账', { type: 'success' });
      } else if (action === 'mark_advancing') {
        show('已记为阶段推进，伏笔保持活跃', { type: 'success' });
      } else if (action === 'link') {
        show('已关联伏笔并同步状态', { type: 'success' });
      } else if (action === 'promote') {
        show('已转为新伏笔台账', { type: 'success' });
      } else {
        show('已忽略该条线索', { type: 'info' });
      }
      await loadData();
      bumpAssetVersion('foreshadows');
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setResolvingEventId(null);
    }
  }

  const pendingEvents = useMemo(
    () => events.filter((ev) => ev.syncStatus === 'pending'),
    [events]
  );
  const suspectedResolveCount = useMemo(
    () => pendingEvents.filter((ev) => isSuspectedResolveEvent(ev)).length,
    [pendingEvents]
  );

  const visibleForeshadows = useMemo(() => {
    if (layerFilter === 'all') return foreshadows;
    return foreshadows.filter((f) => f.layer === layerFilter);
  }, [foreshadows, layerFilter]);

  const grouped = useMemo(() => {
    const map = new Map<string, Foreshadow[]>();
    for (const col of STATUS_COLUMNS) map.set(col.key, []);
    map.set('__other__', []);
    for (const f of visibleForeshadows) {
      const list = map.get(f.status) ?? map.get('__other__')!;
      list.push(f);
    }
    return STATUS_COLUMNS.map((col) => ({
      col,
      items: sortForeshadowsWithOverdueFirst(map.get(col.key) ?? [], chapters)
    }))
      .concat([
        {
          col: { key: '__other__', label: '其它', dot: 'bg-ink-muted' },
          items: sortForeshadowsWithOverdueFirst(map.get('__other__') ?? [], chapters)
        }
      ])
      .filter((g) => g.col.key !== '__other__' || g.items.length > 0);
  }, [visibleForeshadows, chapters]);

  const linkedEventsForDrawer = useMemo(() => {
    if (!draft.id) return [];
    return events.filter((ev) => ev.foreshadowId === draft.id);
  }, [draft.id, events]);

  const chapterMap = useMemo(
    () => new Map(chapters.map((ch) => [ch.id, ch])),
    [chapters]
  );
  const foreshadowMap = useMemo(
    () => new Map(foreshadows.map((f) => [f.id, f])),
    [foreshadows]
  );

  const saveDisabled = saving || deleting || !draft.title.trim() || draft.title.trim().length > 120;

  return (
    <div className="flex h-full flex-col bg-paper">
      {/* 顶栏 */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-6 py-3">
        <div className="flex items-center gap-2">
          <ScrollText size={15} className="text-accent" />
          <span className="text-sm font-semibold text-ink">伏笔看板</span>
          <span className="text-xs text-ink-muted">共 {foreshadows.length} 条</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={layerFilter}
            onChange={(e) => setLayerFilter(e.target.value as 'all' | 'short' | 'mid' | 'long')}
            aria-label="筛选伏笔层级"
            className="rounded-xl border border-border-strong bg-paper px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent/60"
          >
            <option value="all">全部层级</option>
            <option value="short">短线</option>
            <option value="mid">中线</option>
            <option value="long">长线</option>
          </select>
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            title={loading ? '正在刷新伏笔看板…' : '刷新伏笔与待确认线索'}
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
            新建伏笔
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-5">
        {/* Error 态（严禁静默吞错伪装为空态） */}
        {loadError && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-ink">
            <div className="flex items-center gap-2">
              <AlertCircle size={15} className="shrink-0 text-danger" />
              <span>{loadError}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadData()}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-danger-border bg-card px-2.5 py-1 text-[11px] font-medium text-danger transition hover:bg-danger-soft"
            >
              <RefreshCw size={11} />
              重试
            </button>
          </div>
        )}

        {/* B-03 / AUD-02：写后待确认伏笔线索条 */}
        {pendingEvents.length > 0 && (
          <section className="overflow-hidden rounded-2xl border border-accent-border bg-accent-soft/60 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
            <button
              type="button"
              onClick={() => setPendingExpanded((v) => !v)}
              className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-xs font-semibold text-ink transition hover:bg-accent-soft"
            >
              <span className="inline-flex items-center gap-2">
                <Sparkles size={13} className="shrink-0 text-accent" />
                <span>
                  有 {pendingEvents.length} 条正文伏笔线索待确认
                  {suspectedResolveCount > 0 ? `（含 ${suspectedResolveCount} 条疑似回收）` : ''}
                </span>
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-ink-secondary">
                {pendingExpanded ? '收起' : '展开'}
                {pendingExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </span>
            </button>

            {pendingExpanded && (
              <div className="divide-y divide-accent-border/70 border-t border-accent-border/80 bg-card/90">
                {pendingEvents.map((ev) => {
                  const suspectedResolve = isSuspectedResolveEvent(ev);
                  const matchedForeshadow = ev.foreshadowId
                    ? foreshadowMap.get(ev.foreshadowId)
                    : undefined;
                  const busy = resolvingEventId === ev.id;
                  const chLabel =
                    typeof ev.chapterOrder === 'number'
                      ? `第 ${ev.chapterOrder} 章`
                      : chapterMap.get(ev.chapterId)
                        ? `第 ${chapterMap.get(ev.chapterId)!.chapterOrder} 章`
                        : '正文';
                  return (
                    <div
                      key={ev.id}
                      className="flex flex-col gap-2.5 px-4 py-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span
                            className={[
                              'rounded-full border px-2 py-0.5 font-medium',
                              suspectedResolve
                                ? 'border-warn-border bg-warn-soft text-warn-ink'
                                : 'border-accent-border bg-accent-soft text-accent'
                            ].join(' ')}
                          >
                            {suspectedResolve ? '疑似回收' : '新线索'}
                          </span>
                          {matchedForeshadow && (
                            <span className="max-w-full truncate rounded bg-parchment px-1.5 py-0.5 font-mono text-ink-secondary">
                              {matchedForeshadow.code || '·'} {matchedForeshadow.title}
                            </span>
                          )}
                          <span className="text-ink-muted">{chLabel}</span>
                        </div>
                        <p className="min-w-0 break-words text-xs leading-5 text-ink">{ev.description}</p>
                      </div>

                      {suspectedResolve ? (() => {
                        const resolveCtrl = getSuspectedResolveControls(
                          ev,
                          linkTargetByEvent,
                          foreshadows.length
                        );
                        return (
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            {resolveCtrl.needsTargetSelector && (
                              <select
                                value={linkTargetByEvent[ev.id] ?? ''}
                                onChange={(e) =>
                                  setLinkTargetByEvent((prev) => ({
                                    ...prev,
                                    [ev.id]: e.target.value
                                  }))
                                }
                                aria-label="选择要同步的目标伏笔"
                                className="min-w-0 w-full max-w-full rounded-lg border border-border-strong bg-paper px-2 py-1 text-[11px] text-ink outline-none focus:border-accent/60"
                              >
                                <option value="">选择目标伏笔…</option>
                                {foreshadows.map((f) => (
                                  <option key={f.id} value={f.id}>
                                    {f.code} {f.title}
                                  </option>
                                ))}
                              </select>
                            )}
                            <button
                              type="button"
                              disabled={busy || !resolveCtrl.canConfirmOrAdvance}
                              onClick={() => void handleResolveEvent(ev, 'confirm_resolve')}
                              title={
                                resolveCtrl.disabledReason ??
                                '确认该伏笔已在本章彻底回收并关闭后续催收'
                              }
                              className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-btn-primary px-2.5 py-1.5 text-[11px] font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              {busy && <Loader2 size={11} className="animate-spin" />}
                              确认回收
                            </button>
                            <button
                              type="button"
                              disabled={busy || !resolveCtrl.canConfirmOrAdvance}
                              onClick={() => void handleResolveEvent(ev, 'mark_advancing')}
                              title={
                                resolveCtrl.disabledReason ??
                                '仅追加推进轨迹并保持伏笔活跃，不关闭长线伏笔'
                              }
                              className="whitespace-nowrap rounded-lg border border-accent-border bg-accent-soft px-2.5 py-1.5 text-[11px] font-medium text-accent transition hover:bg-accent-soft/80 disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              仅记为阶段推进
                            </button>
                            {resolveCtrl.showPromote && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleResolveEvent(ev, 'promote')}
                                title="将该线索直接建档为一条新的伏笔台账"
                                className="whitespace-nowrap rounded-lg border border-border-strong bg-card px-2.5 py-1.5 text-[11px] font-medium text-ink transition hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                转为新伏笔台账
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleResolveEvent(ev, 'ignore')}
                              title="忽略该条正文线索，台账保持原状"
                              className="whitespace-nowrap rounded-lg px-2 py-1.5 text-[11px] font-medium text-ink-muted transition hover:bg-track hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              忽略
                            </button>
                          </div>
                        );
                      })() : (
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          {foreshadows.length > 0 && (
                            <div className="flex min-w-0 w-full flex-wrap items-center gap-1.5">
                              <select
                                value={linkTargetByEvent[ev.id] ?? ''}
                                onChange={(e) =>
                                  setLinkTargetByEvent((prev) => ({
                                    ...prev,
                                    [ev.id]: e.target.value
                                  }))
                                }
                                aria-label="选择要关联的已有伏笔"
                                className="min-w-0 w-full max-w-full rounded-lg border border-border-strong bg-paper px-2 py-1 text-[11px] text-ink outline-none focus:border-accent/60"
                              >
                                <option value="">选择已有伏笔…</option>
                                {foreshadows.map((f) => (
                                  <option key={f.id} value={f.id}>
                                    {f.code} {f.title}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                disabled={busy || !linkTargetByEvent[ev.id]}
                                title={!linkTargetByEvent[ev.id] ? '请先在下拉框中选择已有伏笔' : '关联已有伏笔并同步状态'}
                                onClick={() => void handleResolveEvent(ev, 'link')}
                                className="whitespace-nowrap rounded-lg border border-border-strong bg-card px-2.5 py-1 text-[11px] font-medium text-ink transition hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                关联已有伏笔
                              </button>
                            </div>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResolveEvent(ev, 'promote')}
                            className="whitespace-nowrap rounded-lg border border-accent-border bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-accent-soft/80 disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            转为新伏笔台账
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResolveEvent(ev, 'ignore')}
                            className="whitespace-nowrap rounded-lg px-2 py-1 text-[11px] font-medium text-ink-muted transition hover:bg-track hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            忽略
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Loading 骨架态 / Empty 态 / 6 列看板 */}
        {loading && foreshadows.length === 0 ? (
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="space-y-2.5 rounded-2xl border border-border bg-parchment/70 p-3.5"
              >
                <div className="h-4 w-20 animate-pulse rounded bg-track" />
                <div className="h-20 animate-pulse rounded-xl bg-card" />
                <div className="h-20 animate-pulse rounded-xl bg-card" />
              </div>
            ))}
          </div>
        ) : !loadError && foreshadows.length === 0 ? (
          <div className="grid min-h-[260px] place-items-center">
            <div className="max-w-sm rounded-2xl border border-border bg-card p-6 text-center shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
              <span className="mx-auto grid size-10 place-items-center rounded-xl bg-accent-soft text-accent">
                <ScrollText size={18} />
              </span>
              <p className="mt-3 text-[13px] leading-6 text-ink-secondary">{FORESHADOW_EMPTY_COPY}</p>
              <button
                type="button"
                onClick={() => void openCreateDrawer()}
                className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
              >
                <Plus size={13} />
                新建第一条伏笔
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            {grouped.map(({ col, items }) => (
              <div key={col.key} className="rounded-2xl border border-border bg-parchment/70 p-3.5">
                <div className="mb-2.5 flex items-center gap-2 text-xs font-semibold text-ink-secondary">
                  <span className={['size-2 rounded-full', col.dot].join(' ')} />
                  <span>{col.label}</span>
                  <span className="ml-auto font-normal text-ink-muted">{items.length}</span>
                </div>
                <div className="space-y-2">
                  {items.map((f) => {
                    const active = (drawerOpen && draft.id === f.id) || selectedId === f.id;
                    const overdue = isForeshadowOverdue(f, chapters);
                    const targetCh = f.targetResolveChapterId
                      ? chapterMap.get(f.targetResolveChapterId)
                      : undefined;
                    const gapChapters = computePlantedGapChapters(f, chapters);
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => void openEditDrawer(f)}
                        className={[
                          'block w-full rounded-xl border bg-card p-3 text-left shadow-[0_1px_2px_rgba(28,25,23,0.03)] transition',
                          active
                            ? 'border-accent/60 ring-1 ring-accent-border'
                            : overdue
                              ? 'border-danger-border/80 hover:border-danger/60'
                              : 'border-border hover:border-border-strong'
                        ].join(' ')}
                      >
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                          <span className="rounded bg-parchment px-1.5 py-0.5 font-mono text-ink-secondary">
                            {f.code || '·'}
                          </span>
                          <span>{LAYER_LABEL[f.layer] ?? f.layer}</span>
                          {overdue && (
                            <span
                              title={
                                targetCh
                                  ? `计划第 ${targetCh.chapterOrder} 章回收，当前已超出`
                                  : '已超出计划回收章节'
                              }
                              className="ml-auto shrink-0 whitespace-nowrap rounded-full border border-danger-border bg-danger-soft px-1.5 py-0.5 text-[11px] font-medium text-danger-ink"
                            >
                              {FORESHADOW_OVERDUE_BADGE}
                            </span>
                          )}
                        </div>
                        <div className="mt-1.5 truncate text-[13px] font-medium text-ink">
                          {f.title || '未命名'}
                        </div>
                        {(f.surfaceTrace || gapChapters !== null) && (
                          <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                            <span className="min-w-0 flex-1 truncate">
                              {f.surfaceTrace || '点击补充表层线索与真实指向'}
                            </span>
                            {gapChapters !== null && (
                              <span className="shrink-0 whitespace-nowrap text-[11px] text-ink-muted">
                                已埋 {gapChapters} 章
                              </span>
                            )}
                          </div>
                        )}
                      </button>
                    );
                  })}
                  {!items.length && (
                    <div className="px-1 py-1 text-[11px] text-ink-muted">暂无</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 伏笔详情编辑抽屉（z-[200]，接入全局 Esc 栈 DRAWER 优先级） */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-[200] flex justify-end bg-black/35 backdrop-blur-[1px] dark:bg-black/60"
          role="dialog"
          aria-modal="true"
          aria-labelledby="foreshadow-drawer-title"
          onClick={() => void requestCloseDrawer()}
        >
          <div
            className="flex h-full w-[min(94vw,500px)] flex-col border-l border-border bg-card shadow-[0_20px_50px_rgba(28,25,23,0.16)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-3.5">
              <div className="flex min-w-0 items-center gap-2">
                {draft.code && (
                  <span className="shrink-0 rounded bg-parchment px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink-secondary">
                    {draft.code}
                  </span>
                )}
                <h2 id="foreshadow-drawer-title" className="truncate text-[15px] font-semibold text-ink">
                  {draft.id ? draft.title || '编辑伏笔' : '新建伏笔'}
                </h2>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {draft.id && (
                  <button
                    type="button"
                    onClick={() => void handleDelete({ id: draft.id!, title: draft.title || '该伏笔' })}
                    disabled={deleting || saving}
                    title="删除伏笔"
                    aria-label="删除伏笔"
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
                      ? '正在保存伏笔…'
                      : !draft.title.trim()
                        ? FORESHADOW_TITLE_REQUIRED_COPY
                        : '保存伏笔修改'
                  }
                  className={[
                    'inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-45',
                    dirty || !draft.id
                      ? 'bg-accent text-white hover:bg-accent-hover'
                      : 'bg-btn-primary text-btn-primary-fg hover:bg-btn-primary-hover'
                  ].join(' ')}
                >
                  {saving ? <Loader2 size={12} className="animate-spin" /> : dirty || !draft.id ? <Save size={12} /> : <Check size={12} />}
                  <span>{dirty || !draft.id ? '保存' : '已保存'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void requestCloseDrawer()}
                  aria-label="关闭伏笔详情抽屉"
                  className="rounded-lg p-1.5 text-ink-muted transition hover:bg-parchment hover:text-ink"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-auto p-5">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <Field label="伏笔标题（必填，1～120 字）">
                    <input
                      value={draft.title}
                      maxLength={120}
                      onChange={(e) => patchDraft('title', e.target.value)}
                      placeholder="例如：消失的灯塔守卫"
                      className={[
                        inputCls,
                        titleError ? 'border-danger focus:border-danger' : ''
                      ].join(' ')}
                    />
                    {titleError && <p className="mt-1 text-[11px] text-danger-ink">{titleError}</p>}
                  </Field>
                </div>
                <Field label="编号">
                  <input
                    value={draft.code}
                    onChange={(e) => patchDraft('code', e.target.value)}
                    placeholder="F001"
                    className={inputCls + ' font-mono'}
                  />
                </Field>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div>
                  <span className="mb-1.5 block text-[11px] font-medium text-ink-secondary">层级</span>
                  <div className="grid grid-cols-3 gap-1 rounded-xl bg-track p-1">
                    {LAYER_OPTIONS.map((opt) => {
                      const active = draft.layer === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => patchDraft('layer', opt.key)}
                          className={[
                            'rounded-lg py-1.5 text-xs font-medium transition',
                            active ? 'bg-card text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
                          ].join(' ')}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <Field label="当前状态">
                  <select
                    value={draft.status}
                    onChange={(e) => patchDraft('status', e.target.value)}
                    className={inputCls}
                  >
                    {STATUS_COLUMNS.map((col) => (
                      <option key={col.key} value={col.key}>
                        {col.label}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <Field label="表层线索（读者看到的细节）">
                <textarea
                  value={draft.surfaceTrace}
                  onChange={(e) => patchDraft('surfaceTrace', e.target.value)}
                  rows={2}
                  placeholder="例如：老电台底部的铜牌刻着十年前失踪守卫的工号…"
                  className={inputCls + ' resize-y'}
                />
              </Field>

              <Field label="真实指向（幕后真相与回收目标）">
                <textarea
                  value={draft.truePointer}
                  onChange={(e) => patchDraft('truePointer', e.target.value)}
                  rows={2}
                  placeholder="例如：守卫并非失踪，而是潜入码头地下室保存证据…"
                  className={inputCls + ' resize-y'}
                />
              </Field>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label="计划埋设章">
                  <select
                    value={draft.plantedChapterId}
                    onChange={(e) => patchDraft('plantedChapterId', e.target.value)}
                    className={inputCls + ' text-xs'}
                  >
                    <option value="">暂未指定</option>
                    {chapters.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        第{ch.chapterOrder}章 {formatChapterDisplayTitle(ch.title)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="预期回收章">
                  <select
                    value={draft.targetResolveChapterId}
                    onChange={(e) => patchDraft('targetResolveChapterId', e.target.value)}
                    className={inputCls + ' text-xs'}
                  >
                    <option value="">暂未指定</option>
                    {chapters.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        第{ch.chapterOrder}章 {formatChapterDisplayTitle(ch.title)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="实际回收章">
                  <select
                    value={draft.actualResolveChapterId}
                    onChange={(e) => patchDraft('actualResolveChapterId', e.target.value)}
                    className={inputCls + ' text-xs'}
                  >
                    <option value="">尚未回收</option>
                    {chapters.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        第{ch.chapterOrder}章 {formatChapterDisplayTitle(ch.title)}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              {/* 关联正文线索轨迹 */}
              {draft.id && (
                <div className="space-y-2.5 border-t border-border pt-4">
                  <div className="flex items-center justify-between text-xs font-semibold text-ink">
                    <span>关联正文线索轨迹</span>
                    <span className="text-[11px] font-normal text-ink-muted">
                      {linkedEventsForDrawer.length} 条记录
                    </span>
                  </div>
                  {linkedEventsForDrawer.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border-strong bg-paper px-3.5 py-3 text-[11px] text-ink-muted">
                      暂无已关联的正文提取记录；写完章节并同步记忆后，相关埋设/推进/回收线索会自动汇总于此。
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {linkedEventsForDrawer.map((ev) => {
                        const pending = ev.syncStatus === 'pending';
                        const suspectedResolve = isSuspectedResolveEvent(ev);
                        const busy = resolvingEventId === ev.id;
                        return (
                          <div
                            key={ev.id}
                            className="rounded-xl border border-border bg-paper p-3 text-xs"
                          >
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                              <span className="rounded-full bg-parchment px-2 py-0.5 font-medium text-ink-secondary">
                                {typeof ev.chapterOrder === 'number'
                                  ? `第 ${ev.chapterOrder} 章`
                                  : '正文'}
                              </span>
                              <span className="rounded-full border border-accent-border bg-accent-soft px-2 py-0.5 font-medium text-accent">
                                {EVENT_ACTION_LABEL[ev.action] ?? ev.action}
                              </span>
                              {pending && (
                                <span className="rounded-full border border-warn-border bg-warn-soft px-2 py-0.5 font-medium text-warn-ink">
                                  待确认
                                </span>
                              )}
                            </div>
                            <p className="mt-1.5 leading-5 text-ink-secondary">{ev.description}</p>
                            {pending && suspectedResolve && (
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleResolveEvent(ev, 'confirm_resolve', draft.id!)}
                                  className="rounded-lg bg-btn-primary px-2.5 py-1 text-[11px] font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:opacity-45"
                                >
                                  确认回收
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleResolveEvent(ev, 'mark_advancing', draft.id!)}
                                  className="rounded-lg border border-accent-border bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-accent-soft/80 disabled:opacity-45"
                                >
                                  仅记为阶段推进
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleResolveEvent(ev, 'ignore')}
                                  className="rounded-lg px-2 py-1 text-[11px] font-medium text-ink-muted hover:bg-track hover:text-ink disabled:opacity-45"
                                >
                                  忽略
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
