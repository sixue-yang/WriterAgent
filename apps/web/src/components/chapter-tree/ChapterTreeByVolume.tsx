'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  GripVertical,
  Inbox,
  Layers,
  Lock,
  MoreHorizontal
} from 'lucide-react';
import type { ChapterSummary, Volume } from '@/types/workspace';

export type ChapterTreeByVolumeProps = {
  volumes: Volume[];
  chapters: ChapterSummary[];
  activeChapterId?: string | null;
  onSelectChapter: (chapterId: string) => void;
  onReorder: (orderedChapterIds: string[]) => Promise<void>;
  onMoveChapterToVolume?: (chapterId: string, volumeId: string | null) => Promise<void>;
};

const statusDotClass: Record<ChapterSummary['status'], string> = {
  draft: 'bg-ink-muted',
  reviewing: 'bg-warn',
  revised: 'bg-success',
  locked: 'bg-locked'
};

const DUPLICATE_CHAPTER_PREFIX_RE =
  /^第\s*[0-9一二三四五六七八九十百千两]+\s*章[\s：:·\-—]*/;

/**
 * 5B-P2-7：展示层剥离重复「第 N 章」前缀（仅用于旁侧已有章节序号徽标的目录/列表展示，严禁改写数据库原标题）。
 * 若剥离后为空（如纯「第一章」），安全回退原标题。
 */
export function formatChapterDisplayTitle(title: string): string {
  const raw = (title || '').trim();
  if (!raw) return '';
  const stripped = raw.replace(DUPLICATE_CHAPTER_PREFIX_RE, '').trim();
  return stripped || raw;
}

/** AC-16：新建章节默认归入当前激活章节所属分卷（未分卷或无激活章则返回 null）。 */
export function resolveDefaultVolumeIdForNewChapter(
  chapters: ReadonlyArray<Pick<ChapterSummary, 'id' | 'volumeId'>>,
  activeChapterId?: string | null
): string | null {
  if (!activeChapterId) return null;
  const active = chapters.find((ch) => ch.id === activeChapterId);
  return active?.volumeId ?? null;
}

export function ChapterTreeByVolume({
  volumes,
  chapters,
  activeChapterId,
  onSelectChapter,
  onReorder,
  onMoveChapterToVolume
}: ChapterTreeByVolumeProps) {
  const dragIdRef = useRef<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [dragOverVolumeKey, setDragOverVolumeKey] = useState<string | null>(null);
  const [collapsedVolumes, setCollapsedVolumes] = useState<Set<string>>(new Set());
  const [menuOpenChapterId, setMenuOpenChapterId] = useState<string | null>(null);
  const [movingChapterId, setMovingChapterId] = useState<string | null>(null);

  useEffect(() => {
    if (!menuOpenChapterId) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setMenuOpenChapterId(null);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuOpenChapterId]);

  const groups = useMemo(() => {
    const byVolume = new Map<string, ChapterSummary[]>();
    for (const v of volumes) byVolume.set(v.id, []);
    byVolume.set('__unassigned__', []);
    for (const c of chapters) {
      const key =
        c.volumeId && volumes.some((v) => v.id === c.volumeId) ? c.volumeId : '__unassigned__';
      const list = byVolume.get(key) ?? [];
      list.push(c);
      byVolume.set(key, list);
    }
    for (const list of byVolume.values()) {
      list.sort((a, b) => a.chapterOrder - b.chapterOrder);
    }
    const result: Array<{ volume: Volume | null; items: ChapterSummary[] }> = volumes.map((v) => ({
      volume: v,
      items: byVolume.get(v.id) ?? []
    }));
    result.push({ volume: null, items: byVolume.get('__unassigned__') ?? [] });
    return result;
  }, [volumes, chapters]);

  function toggleVolume(volumeId: string) {
    setCollapsedVolumes((prev) => {
      const next = new Set(prev);
      if (next.has(volumeId)) next.delete(volumeId);
      else next.add(volumeId);
      return next;
    });
  }

  function handleDragStart(chapterId: string) {
    dragIdRef.current = chapterId;
  }

  function handleDragOverChapter(event: React.DragEvent<HTMLDivElement>, chapterId: string) {
    event.preventDefault();
    if (dragIdRef.current && dragIdRef.current !== chapterId) {
      setDragOverId(chapterId);
    }
  }

  function handleDragOverVolume(event: React.DragEvent<HTMLElement>, volumeKey: string) {
    event.preventDefault();
    if (dragIdRef.current) {
      setDragOverVolumeKey(volumeKey);
    }
  }

  async function moveChapter(chapterId: string, targetVolumeId: string | null) {
    if (!onMoveChapterToVolume || movingChapterId) return;
    const ch = chapters.find((c) => c.id === chapterId);
    const currentVolId = ch?.volumeId && volumes.some((v) => v.id === ch.volumeId) ? ch.volumeId : null;
    if (currentVolId === targetVolumeId) return;
    setMovingChapterId(chapterId);
    setMenuOpenChapterId(null);
    try {
      await onMoveChapterToVolume(chapterId, targetVolumeId);
    } catch {
      /* 上层已弹 toast */
    } finally {
      setMovingChapterId(null);
    }
  }

  async function handleDropOnVolume(targetVolumeId: string | null) {
    const sourceId = dragIdRef.current;
    dragIdRef.current = null;
    setDragOverId(null);
    setDragOverVolumeKey(null);
    if (!sourceId) return;
    await moveChapter(sourceId, targetVolumeId);
  }

  async function handleDropOnChapter(targetChapter: ChapterSummary) {
    const sourceId = dragIdRef.current;
    dragIdRef.current = null;
    setDragOverId(null);
    setDragOverVolumeKey(null);
    if (!sourceId || sourceId === targetChapter.id) return;

    const sourceChapter = chapters.find((c) => c.id === sourceId);
    const sourceVolId =
      sourceChapter?.volumeId && volumes.some((v) => v.id === sourceChapter.volumeId)
        ? sourceChapter.volumeId
        : null;
    const targetVolId =
      targetChapter.volumeId && volumes.some((v) => v.id === targetChapter.volumeId)
        ? targetChapter.volumeId
        : null;

    if (onMoveChapterToVolume && sourceVolId !== targetVolId) {
      await moveChapter(sourceId, targetVolId);
    }

    const orderedIds: string[] = [];
    for (const c of chapters) {
      if (c.id === sourceId) continue;
      orderedIds.push(c.id);
      if (c.id === targetChapter.id) orderedIds.push(sourceId);
    }
    try {
      await onReorder(orderedIds);
    } catch {
      /* 上层已弹 toast */
    }
  }

  function renderChapter(chapter: ChapterSummary) {
    const active = activeChapterId === chapter.id;
    const isDragOver = dragOverId === chapter.id;
    const isMenuOpen = menuOpenChapterId === chapter.id;
    const currentVolId =
      chapter.volumeId && volumes.some((v) => v.id === chapter.volumeId) ? chapter.volumeId : null;

    return (
      <div
        key={chapter.id}
        draggable
        onDragStart={() => handleDragStart(chapter.id)}
        onDragOver={(e) => handleDragOverChapter(e, chapter.id)}
        onDragLeave={() => setDragOverId((prev) => (prev === chapter.id ? null : prev))}
        onDrop={(e) => {
          e.stopPropagation();
          void handleDropOnChapter(chapter);
        }}
        onDragEnd={() => {
          dragIdRef.current = null;
          setDragOverId(null);
          setDragOverVolumeKey(null);
        }}
        onClick={() => onSelectChapter(chapter.id)}
        className={[
          'group relative flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1.5 transition',
          active
            ? 'border-accent-border bg-card shadow-[0_1px_2px_rgba(28,25,23,0.04)]'
            : 'border-transparent hover:bg-track/80',
          isDragOver ? 'ring-2 ring-accent/40' : ''
        ].join(' ')}
      >
        <GripVertical
          size={11}
          className="shrink-0 cursor-grab text-ink-muted opacity-0 transition group-hover:opacity-100"
          aria-label="拖拽排序或跨卷移动"
        />
        {chapter.status === 'locked' ? (
          <Lock size={10} className="shrink-0 text-locked" aria-label="已定稿锁定" />
        ) : (
          <span className={['size-1.5 shrink-0 rounded-full', statusDotClass[chapter.status]].join(' ')} />
        )}
        <div className="min-w-0 flex-1">
          <div className="text-[11px] text-ink-muted">第 {chapter.chapterOrder} 章</div>
          <div className={['truncate text-[12.5px]', active ? 'font-medium text-ink' : 'text-ink-secondary'].join(' ')}>
            {formatChapterDisplayTitle(chapter.title)}
          </div>
        </div>
        <span className="shrink-0 text-[11px] text-ink-muted">
          {chapter.wordCount.toLocaleString('zh-CN')}
        </span>

        {onMoveChapterToVolume && (
          <div
            className="relative shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setMenuOpenChapterId(isMenuOpen ? null : chapter.id)}
              disabled={movingChapterId === chapter.id}
              aria-label={`更多操作：${chapter.title}`}
              title="移至分卷…"
              className="rounded p-0.5 text-ink-muted opacity-100 transition hover:bg-parchment hover:text-ink focus-visible:opacity-100 disabled:cursor-not-allowed disabled:opacity-45 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100"
            >
              <MoreHorizontal size={13} />
            </button>

            {isMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-50"
                  onClick={() => setMenuOpenChapterId(null)}
                />
                <div
                  role="menu"
                  className="absolute right-0 top-full z-[60] mt-1 w-44 overflow-hidden rounded-xl border border-border bg-card py-1 shadow-[0_12px_32px_rgba(28,25,23,0.12)]"
                >
                  <div className="px-2.5 py-1 text-[11px] font-medium text-ink-muted">
                    移至分卷…
                  </div>
                  <div className="max-h-48 overflow-auto">
                    {volumes.map((v) => {
                      const isCurrent = currentVolId === v.id;
                      return (
                        <button
                          key={v.id}
                          type="button"
                          role="menuitem"
                          onClick={() => void moveChapter(chapter.id, v.id)}
                          className={[
                            'flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition hover:bg-sunken',
                            isCurrent ? 'font-medium text-accent' : 'text-ink'
                          ].join(' ')}
                        >
                          <span className="truncate">
                            第 {v.volumeOrder} 卷 · {v.title || '未命名'}
                          </span>
                          {isCurrent && <Check size={11} className="shrink-0 text-accent" />}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void moveChapter(chapter.id, null)}
                      className={[
                        'flex w-full items-center justify-between gap-2 border-t border-border px-2.5 py-1.5 text-left text-xs transition hover:bg-sunken',
                        currentVolId === null ? 'font-medium text-accent' : 'text-ink-secondary'
                      ].join(' ')}
                    >
                      <span>移至未分卷</span>
                      {currentVolId === null && <Check size={11} className="shrink-0 text-accent" />}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  function renderGroup(volume: Volume | null, items: ChapterSummary[]) {
    const key = volume ? volume.id : '__unassigned__';
    const isCollapsed = collapsedVolumes.has(key);
    const isVolumeDragOver = dragOverVolumeKey === key;
    const header = volume
      ? `第 ${volume.volumeOrder} 卷 · ${volume.title || '未命名'}`
      : '未分卷';

    return (
      <section
        key={key}
        onDragOver={(e) => handleDragOverVolume(e, key)}
        onDragLeave={() => setDragOverVolumeKey((prev) => (prev === key ? null : prev))}
        onDrop={() => void handleDropOnVolume(volume ? volume.id : null)}
        className={[
          'space-y-1 rounded-xl p-1 transition',
          isVolumeDragOver ? 'bg-accent-soft/40 ring-2 ring-accent/45' : ''
        ].join(' ')}
      >
        <button
          type="button"
          onClick={() => toggleVolume(key)}
          className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-[11.5px] font-semibold text-ink-secondary transition hover:bg-track/80 hover:text-ink"
        >
          {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          {volume ? (
            <Layers size={12} className="shrink-0 text-accent" />
          ) : (
            <Inbox size={12} className="shrink-0 text-ink-muted" />
          )}
          <span className="truncate">{header}</span>
          <span className="ml-auto text-[11px] font-normal text-ink-muted">{items.length}</span>
        </button>
        {!isCollapsed && (
          <div className="space-y-0.5 pl-2">
            {items.map(renderChapter)}
            {!items.length && (
              <div className="px-2 py-1 text-[11px] text-ink-muted">
                {isVolumeDragOver ? '松开即可移入此分卷' : '暂无章节'}
              </div>
            )}
          </div>
        )}
      </section>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-border px-3.5 py-2.5 text-[12.5px] font-semibold text-ink">
        <BookOpen size={13} className="text-accent" />
        <span>章节目录</span>
        <span className="ml-auto text-[11px] font-normal text-ink-muted">{chapters.length} 章</span>
      </header>
      <div className="min-h-0 flex-1 space-y-2.5 overflow-auto p-2">
        {groups.map((g) => renderGroup(g.volume, g.items))}
        {!chapters.length && (
          <div className="rounded-xl border border-dashed border-border-strong bg-card/60 p-3.5 text-center text-[11px] leading-5 text-ink-muted">
            还没有章节。点右上「新章」或「AI 续写」开始。
          </div>
        )}
      </div>
    </div>
  );
}
