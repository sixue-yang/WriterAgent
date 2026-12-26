'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Users,
  X
} from 'lucide-react';
import {
  createTimelineEvent,
  deleteTimelineEvent,
  getReadableErrorMessage,
  listCharacters,
  listTimelineEvents,
  updateTimelineEvent
} from '@/lib/api/writer-agent-api';
import { ESCAPE_PRIORITY, useModalEscape } from '@/lib/modal-escape-stack';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import { useConfirm, useConfirmDanger } from '@/components/ui/confirm-dialog';
import { Field, inputCls } from './CharacterEditDrawer';
import { formatChapterDisplayTitle } from '@/components/chapter-tree/ChapterTreeByVolume';
import { parseCommaList } from './LoreEntriesPanel';
import type { CharacterCard, ChapterSummary, TimelineEvent } from '@/types/workspace';

export const TIMELINE_NO_CHAPTER_BADGE = '背景史';
export const TIMELINE_EMPTY_COPY = '还没有时间线事件，按故事时间记录关键节点防止前后矛盾';

/** 按章序（无章序背景史排在最前）、sortOrder 与创建时间稳定排序时间线。 */
export function sortTimelineEvents(events: ReadonlyArray<TimelineEvent>): TimelineEvent[] {
  return [...events].sort((a, b) => {
    const ao = typeof a.chapterOrder === 'number' ? a.chapterOrder : -1;
    const bo = typeof b.chapterOrder === 'number' ? b.chapterOrder : -1;
    if (ao !== bo) return ao - bo;
    const aso = a.sortOrder ?? 0;
    const bso = b.sortOrder ?? 0;
    if (aso !== bso) return aso - bso;
    return (a.createdAt ?? '').localeCompare(b.createdAt ?? '');
  });
}

export function formatTimelineChapterBadge(
  event: Pick<TimelineEvent, 'chapterId' | 'chapterOrder'>,
  chapters: ReadonlyArray<Pick<ChapterSummary, 'id' | 'chapterOrder' | 'title'>>
): string {
  if (event.chapterId) {
    const matched = chapters.find((ch) => ch.id === event.chapterId);
    if (matched) return `第 ${matched.chapterOrder} 章`;
  }
  if (typeof event.chapterOrder === 'number') {
    return `第 ${event.chapterOrder} 章`;
  }
  return TIMELINE_NO_CHAPTER_BADGE;
}

type TimelineDraft = {
  id: string | null;
  storyTime: string;
  chapterId: string;
  title: string;
  description: string;
  participantsText: string;
  impact: string;
};

function makeEmptyTimelineDraft(): TimelineDraft {
  return {
    id: null,
    storyTime: '',
    chapterId: '',
    title: '',
    description: '',
    participantsText: '',
    impact: ''
  };
}

function eventToDraft(ev: TimelineEvent): TimelineDraft {
  return {
    id: ev.id,
    storyTime: ev.storyTime ?? '',
    chapterId: ev.chapterId ?? '',
    title: ev.title ?? '',
    description: ev.description ?? '',
    participantsText: (ev.participants ?? []).join('，'),
    impact: ev.impact ?? ''
  };
}

type Props = {
  projectId: string;
  selectedId?: string | null;
  onSelect?: (eventId: string | null) => void;
};

export function TimelinePanel({ projectId, selectedId, onSelect }: Props) {
  const { workspace, assetVersion, bumpAssetVersion } = useWorkspaceStore();
  const { show } = useToast();
  const confirm = useConfirm();
  const confirmDanger = useConfirmDanger();

  const chapters = useMemo(
    () =>
      [...(workspace?.chapters ?? [])].sort((a, b) => a.chapterOrder - b.chapterOrder),
    [workspace?.chapters]
  );

  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [characters, setCharacters] = useState<CharacterCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [draft, setDraft] = useState<TimelineDraft>(() => makeEmptyTimelineDraft());
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [titleError, setTitleError] = useState('');

  const loadData = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setLoadError('');
    try {
      const [evList, charList] = await Promise.all([
        listTimelineEvents(projectId),
        listCharacters(projectId).catch(() => [] as CharacterCard[])
      ]);
      setEvents(sortTimelineEvents(evList));
      setCharacters(charList);
    } catch (error) {
      setLoadError(getReadableErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadData();
  }, [loadData, assetVersion]);

  useEffect(() => {
    if (!selectedId || selectedId === '__all__') return;
    if (selectedId === '__new__') {
      setDraft(makeEmptyTimelineDraft());
      setDirty(false);
      setTitleError('');
      setDrawerOpen(true);
      return;
    }
    const found = events.find((item) => item.id === selectedId);
    if (found && (!drawerOpen || draft.id !== found.id)) {
      setDraft(eventToDraft(found));
      setDirty(false);
      setTitleError('');
      setDrawerOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, events]);

  const requestCloseDrawer = useCallback(async () => {
    if (saving || deleting) return;
    if (dirty) {
      const ok = await confirm({
        title: '放弃未保存的时间线修改？',
        body: '关闭抽屉后，当前尚未保存的时间线内容将会丢失。',
        confirmLabel: '放弃修改',
        cancelLabel: '继续编辑',
        danger: true
      });
      if (!ok) return;
    }
    setDrawerOpen(false);
    setDirty(false);
    setTitleError('');
    onSelect?.('__all__');
  }, [confirm, deleting, dirty, onSelect, saving]);

  useModalEscape(drawerOpen, () => void requestCloseDrawer(), {
    id: 'timeline-event-drawer',
    priority: ESCAPE_PRIORITY.DRAWER,
    canClose: !saving && !deleting
  });

  async function openCreateDrawer() {
    if (drawerOpen && dirty) {
      const ok = await confirm({
        title: '放弃未保存的时间线修改？',
        body: '切换到新建事件后，当前尚未保存的内容将会丢失。',
        confirmLabel: '放弃修改',
        cancelLabel: '继续编辑',
        danger: true
      });
      if (!ok) return;
    }
    setDraft(makeEmptyTimelineDraft());
    setDirty(false);
    setTitleError('');
    setDrawerOpen(true);
  }

  async function openEditDrawer(ev: TimelineEvent) {
    if (drawerOpen && dirty && draft.id !== ev.id) {
      const ok = await confirm({
        title: '放弃未保存的时间线修改？',
        body: '切换事件后，当前尚未保存的内容将会丢失。',
        confirmLabel: '放弃修改',
        cancelLabel: '继续编辑',
        danger: true
      });
      if (!ok) return;
    }
    setDraft(eventToDraft(ev));
    setDirty(false);
    setTitleError('');
    setDrawerOpen(true);
    onSelect?.(ev.id);
  }

  function patchDraft<K extends keyof TimelineDraft>(key: K, value: TimelineDraft[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setDirty(true);
    if (key === 'title') setTitleError('');
  }

  function toggleParticipantChip(name: string) {
    const current = parseCommaList(draft.participantsText);
    const exists = current.includes(name);
    const next = exists ? current.filter((item) => item !== name) : [...current, name];
    patchDraft('participantsText', next.join('，'));
  }

  async function handleSave() {
    if (saving || deleting) return;
    const trimmedTitle = draft.title.trim();
    if (!trimmedTitle || trimmedTitle.length > 120) {
      setTitleError('请填写事件标题（1～120 字）');
      return;
    }
    setSaving(true);
    try {
      const matchedChapter = draft.chapterId
        ? chapters.find((ch) => ch.id === draft.chapterId) ?? null
        : null;
      const payload: Partial<TimelineEvent> = {
        storyTime: draft.storyTime.trim().slice(0, 60),
        chapterId: matchedChapter ? matchedChapter.id : null,
        chapterOrder: matchedChapter ? matchedChapter.chapterOrder : null,
        title: trimmedTitle,
        description: draft.description.trim(),
        participants: parseCommaList(draft.participantsText),
        impact: draft.impact.trim()
      };
      if (draft.id) {
        const updated = await updateTimelineEvent(projectId, draft.id, payload);
        setEvents((prev) =>
          sortTimelineEvents(prev.map((item) => (item.id === updated.id ? updated : item)))
        );
        setDraft(eventToDraft(updated));
        show('时间线事件已保存', { type: 'success' });
      } else {
        const created = await createTimelineEvent(projectId, payload);
        setEvents((prev) => sortTimelineEvents([...prev, created]));
        setDraft(eventToDraft(created));
        onSelect?.(created.id);
        show('已新建时间线事件', { type: 'success' });
      }
      setDirty(false);
      bumpAssetVersion('timeline');
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(ev: { id: string; title: string }) {
    if (deleting) return;
    const displayTitle = ev.title.length > 24 ? `${ev.title.slice(0, 24)}…` : ev.title;
    const ok = await confirmDanger(
      `删除时间线事件「${displayTitle}」？`,
      '删除后无法撤销，写前上下文将不再引用该历史节点。',
      '确认删除'
    );
    if (!ok) return;
    setDeleting(true);
    try {
      await deleteTimelineEvent(projectId, ev.id);
      setEvents((prev) => prev.filter((item) => item.id !== ev.id));
      if (draft.id === ev.id) {
        setDrawerOpen(false);
        setDirty(false);
        onSelect?.('__all__');
      }
      bumpAssetVersion('timeline');
      show('已删除时间线事件', { type: 'success' });
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setDeleting(false);
    }
  }

  const selectedParticipantSet = useMemo(
    () => new Set(parseCommaList(draft.participantsText)),
    [draft.participantsText]
  );

  const saveDisabled = saving || deleting || !draft.title.trim() || draft.title.trim().length > 120;

  return (
    <div className="flex h-full flex-col bg-paper">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-6 py-3">
        <div className="flex items-center gap-2">
          <Clock size={15} className="text-accent" />
          <span className="text-sm font-semibold text-ink">时间线</span>
          <span className="text-xs text-ink-muted">共 {events.length} 个节点</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            title={loading ? '正在刷新时间线…' : '刷新时间线'}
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
            新建时间线事件
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-auto p-6">
        <div className="mx-auto max-w-[740px]">
          {loadError && (
            <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-ink">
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

          {loading && events.length === 0 ? (
            <div className="space-y-4 pl-6">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="h-28 animate-pulse rounded-2xl border border-border bg-card p-4">
                  <div className="h-4 w-32 rounded bg-track" />
                  <div className="mt-3 h-3 w-2/3 rounded bg-track" />
                  <div className="mt-2 h-3 w-1/2 rounded bg-track" />
                </div>
              ))}
            </div>
          ) : !loadError && events.length === 0 ? (
            <div className="grid min-h-[280px] place-items-center">
              <div className="max-w-sm rounded-2xl border border-border bg-card p-6 text-center shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
                <span className="mx-auto grid size-10 place-items-center rounded-xl bg-accent-soft text-accent">
                  <Clock size={18} />
                </span>
                <p className="mt-3 text-[13px] leading-6 text-ink-secondary">{TIMELINE_EMPTY_COPY}</p>
                <button
                  type="button"
                  onClick={() => void openCreateDrawer()}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
                >
                  <Plus size={13} />
                  新建时间线事件
                </button>
              </div>
            </div>
          ) : (
            <div className="relative space-y-4 pl-7">
              {/* 垂直时间轴线 */}
              <div
                aria-hidden="true"
                className="absolute bottom-3 left-[11px] top-3 w-[2px] bg-border-strong"
              />
              {events.map((ev) => {
                const chapterBadge = formatTimelineChapterBadge(ev, chapters);
                const isSelected = drawerOpen && draft.id === ev.id;
                return (
                  <div key={ev.id} className="relative">
                    {/* 节点圆点 */}
                    <span
                      aria-hidden="true"
                      className="absolute -left-[22px] top-5 size-3 rounded-full border-2 border-paper bg-accent shadow-sm"
                    />
                    <article
                      onClick={() => void openEditDrawer(ev)}
                      className={[
                        'group cursor-pointer rounded-2xl border bg-card p-4 shadow-[0_1px_3px_rgba(28,25,23,0.03)] transition',
                        isSelected
                          ? 'border-accent/60 ring-1 ring-accent-border'
                          : 'border-border hover:border-border-strong hover:shadow-[0_6px_20px_rgba(28,25,23,0.06)]'
                      ].join(' ')}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        {ev.storyTime && (
                          <span className="rounded-full border border-accent-border bg-accent-soft px-2.5 py-0.5 text-[11px] font-medium text-accent">
                            {ev.storyTime}
                          </span>
                        )}
                        <span className="rounded-full bg-parchment px-2 py-0.5 text-[11px] font-medium text-ink-secondary">
                          {chapterBadge}
                        </span>
                        <div className="ml-auto flex items-center gap-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void openEditDrawer(ev);
                            }}
                            title="编辑时间线事件"
                            aria-label={`编辑时间线事件 ${ev.title}`}
                            className="rounded-lg p-1 text-ink-muted transition hover:bg-parchment hover:text-ink focus-visible:opacity-100"
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDelete({ id: ev.id, title: ev.title });
                            }}
                            title="删除时间线事件"
                            aria-label={`删除时间线事件 ${ev.title}`}
                            className="rounded-lg p-1 text-ink-muted transition hover:bg-danger-soft hover:text-danger focus-visible:opacity-100"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>

                      <h3 className="mt-2 text-[14px] font-semibold text-ink">{ev.title}</h3>
                      {ev.description && (
                        <p className="mt-1.5 whitespace-pre-wrap text-[13px] leading-6 text-ink-secondary">
                          {ev.description}
                        </p>
                      )}

                      {ev.participants && ev.participants.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                          <Users size={11} className="text-ink-muted" />
                          {ev.participants.map((person) => (
                            <span
                              key={person}
                              className="rounded-full border border-border bg-paper px-2 py-0.5 text-[11px] text-ink-secondary"
                            >
                              {person}
                            </span>
                          ))}
                        </div>
                      )}

                      {ev.impact && (
                        <div className="mt-3 rounded-xl border border-border bg-paper px-3 py-2 text-xs leading-5 text-ink-secondary">
                          <span className="font-medium text-ink">后果影响：</span>
                          {ev.impact}
                        </div>
                      )}
                    </article>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 时间线编辑抽屉（z-[200]，接入全局 Esc 栈 DRAWER 优先级） */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-[200] flex justify-end bg-black/35 backdrop-blur-[1px] dark:bg-black/60"
          role="dialog"
          aria-modal="true"
          aria-labelledby="timeline-drawer-title"
          onClick={() => void requestCloseDrawer()}
        >
          <div
            className="flex h-full w-[min(94vw,480px)] flex-col border-l border-border bg-card shadow-[0_20px_50px_rgba(28,25,23,0.16)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-3.5">
              <div className="min-w-0">
                <h2 id="timeline-drawer-title" className="truncate text-[15px] font-semibold text-ink">
                  {draft.id ? '编辑时间线事件' : '新建时间线事件'}
                </h2>
                <p className="text-[11px] text-ink-muted">
                  按故事时间与关联章序记录关键事件，写前防剧透自动排序注入
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {draft.id && (
                  <button
                    type="button"
                    onClick={() => void handleDelete({ id: draft.id!, title: draft.title || '该事件' })}
                    disabled={deleting || saving}
                    title="删除时间线事件"
                    aria-label="删除时间线事件"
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
                      ? '正在保存…'
                      : !draft.title.trim()
                        ? '请先填写事件标题（1～120 字）'
                        : '保存时间线事件'
                  }
                  className="inline-flex items-center gap-1 rounded-xl bg-btn-primary px-3 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {saving ? <Loader2 size={12} className="animate-spin" /> : dirty || !draft.id ? <Save size={12} /> : <Check size={12} />}
                  <span>{dirty || !draft.id ? '保存' : '已保存'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void requestCloseDrawer()}
                  aria-label="关闭时间线编辑抽屉"
                  className="rounded-lg p-1.5 text-ink-muted transition hover:bg-parchment hover:text-ink"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-auto p-5">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <Field label="故事内时间（≤ 60 字）">
                  <input
                    value={draft.storyTime}
                    maxLength={60}
                    onChange={(e) => patchDraft('storyTime', e.target.value)}
                    placeholder="例如：大渊历三年秋、十年前冬夜"
                    className={inputCls}
                  />
                </Field>
                <Field label="关联章节（用于防剧透排序）">
                  <select
                    value={draft.chapterId}
                    onChange={(e) => patchDraft('chapterId', e.target.value)}
                    className={inputCls}
                  >
                    <option value="">背景史（不绑定具体章节）</option>
                    {chapters.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        第 {ch.chapterOrder} 章 · {formatChapterDisplayTitle(ch.title)}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <Field label="事件标题（必填，1～120 字）">
                <input
                  value={draft.title}
                  maxLength={120}
                  onChange={(e) => patchDraft('title', e.target.value)}
                  placeholder="例如：灯塔旧电台失踪案爆发"
                  className={[
                    inputCls,
                    titleError ? 'border-danger focus:border-danger' : ''
                  ].join(' ')}
                />
                {titleError && <p className="mt-1 text-[11px] text-danger-ink">{titleError}</p>}
              </Field>

              <Field label="事件详情">
                <textarea
                  value={draft.description}
                  onChange={(e) => patchDraft('description', e.target.value)}
                  rows={4}
                  placeholder="发生了什么、关键转折与细节…"
                  className={inputCls + ' resize-y leading-6'}
                />
              </Field>

              <div className="space-y-2">
                <Field label="参与角色（可点选下方角色或逗号分隔输入）">
                  <input
                    value={draft.participantsText}
                    onChange={(e) => patchDraft('participantsText', e.target.value)}
                    placeholder="例如：林栖，沈砚"
                    className={inputCls}
                  />
                </Field>
                {characters.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {characters.slice(0, 16).map((c) => {
                      const active = selectedParticipantSet.has(c.name);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => toggleParticipantChip(c.name)}
                          className={[
                            'rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition',
                            active
                              ? 'border-accent-border bg-accent-soft text-accent'
                              : 'border-border bg-paper text-ink-secondary hover:border-border-strong hover:text-ink'
                          ].join(' ')}
                        >
                          {c.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <Field label="后果影响">
                <textarea
                  value={draft.impact}
                  onChange={(e) => patchDraft('impact', e.target.value)}
                  rows={3}
                  placeholder="这一事件对后续主线、人物关系或格局的长期影响…"
                  className={inputCls + ' resize-y leading-6'}
                />
              </Field>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
