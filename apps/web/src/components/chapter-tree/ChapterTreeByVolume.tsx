'use client';

import { useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight, GripVertical, Inbox, Layers } from 'lucide-react';
import type { ChapterSummary, Volume } from '@/types/workspace';

type ChapterTreeByVolumeProps = {
  volumes: Volume[];
  chapters: ChapterSummary[];
  activeChapterId?: string | null;
  onSelectChapter: (chapterId: string) => void;
  onReorder: (orderedChapterIds: string[]) => Promise<void>;
};

const statusDotClass: Record<ChapterSummary['status'], string> = {
  draft: 'bg-[#A8A29E]',
  reviewing: 'bg-[#D97706]',
  revised: 'bg-[#2F7D57]',
  locked: 'bg-[#6D28D9]'
};

export function ChapterTreeByVolume({
  volumes,
  chapters,
  activeChapterId,
  onSelectChapter,
  onReorder
}: ChapterTreeByVolumeProps) {
  const dragIdRef = useRef<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [collapsedVolumes, setCollapsedVolumes] = useState<Set<string>>(new Set());

  const groups = useMemo(() => {
    const byVolume = new Map<string, ChapterSummary[]>();
    for (const v of volumes) byVolume.set(v.id, []);
    byVolume.set('__unassigned__', []);
    for (const c of chapters) {
      const key = c.volumeId && volumes.some((v) => v.id === c.volumeId) ? c.volumeId : '__unassigned__';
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

  function handleDragOver(event: React.DragEvent<HTMLDivElement>, chapterId: string) {
    event.preventDefault();
    if (dragIdRef.current && dragIdRef.current !== chapterId) {
      setDragOverId(chapterId);
    }
  }

  async function handleDrop(targetChapterId: string) {
    const sourceId = dragIdRef.current;
    dragIdRef.current = null;
    setDragOverId(null);
    if (!sourceId || sourceId === targetChapterId) return;
    const orderedIds: string[] = [];
    for (const c of chapters) {
      if (c.id === sourceId) continue;
      orderedIds.push(c.id);
      if (c.id === targetChapterId) orderedIds.push(sourceId);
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
    return (
      <div
        key={chapter.id}
        draggable
        onDragStart={() => handleDragStart(chapter.id)}
        onDragOver={(e) => handleDragOver(e, chapter.id)}
        onDragLeave={() => setDragOverId((prev) => (prev === chapter.id ? null : prev))}
        onDrop={() => handleDrop(chapter.id)}
        onDragEnd={() => { dragIdRef.current = null; setDragOverId(null); }}
        onClick={() => onSelectChapter(chapter.id)}
        className={[
          'group flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1.5 transition',
          active
            ? 'border-[#EED2C3] bg-white shadow-[0_1px_2px_rgba(28,25,23,0.04)]'
            : 'border-transparent hover:bg-[#EAE5DC]/70',
          isDragOver ? 'ring-2 ring-[#C25934]/40' : ''
        ].join(' ')}
      >
        <GripVertical
          size={11}
          className="shrink-0 cursor-grab text-[#A8A29E] opacity-0 transition group-hover:opacity-100"
          aria-label="拖拽排序"
        />
        <span className={['size-1.5 shrink-0 rounded-full', statusDotClass[chapter.status]].join(' ')} />
        <div className="min-w-0 flex-1">
          <div className="text-[10px] text-[#8C857B]">第 {chapter.chapterOrder} 章</div>
          <div className={['truncate text-[12.5px]', active ? 'font-medium text-[#1C1917]' : 'text-[#44403C]'].join(' ')}>
            {chapter.title}
          </div>
        </div>
        <span className="shrink-0 text-[10px] text-[#8C857B]">{chapter.wordCount.toLocaleString('zh-CN')}</span>
      </div>
    );
  }

  function renderGroup(volume: Volume | null, items: ChapterSummary[]) {
    const key = volume ? volume.id : '__unassigned__';
    const isCollapsed = collapsedVolumes.has(key);
    const header = volume
      ? `第 ${volume.volumeOrder} 卷 · ${volume.title || '未命名'}`
      : '未分卷';
    return (
      <section key={key} className="space-y-1">
        <button
          type="button"
          onClick={() => toggleVolume(key)}
          className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-[11.5px] font-semibold text-[#57534E] transition hover:bg-[#EAE5DC]/70 hover:text-[#1C1917]"
        >
          {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          {volume ? <Layers size={12} className="text-[#C25934]" /> : <Inbox size={12} className="text-[#8C857B]" />}
          <span className="truncate">{header}</span>
          <span className="ml-auto text-[10px] font-normal text-[#8C857B]">{items.length}</span>
        </button>
        {!isCollapsed && (
          <div className="space-y-0.5 pl-2">
            {items.map(renderChapter)}
            {!items.length && (
              <div className="px-2 py-1 text-[11px] text-[#8C857B]">暂无章节</div>
            )}
          </div>
        )}
      </section>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-[#E8E3D9] px-3.5 py-2.5 text-[12.5px] font-semibold text-[#1C1917]">
        <BookOpen size={13} className="text-[#C25934]" />
        <span>章节目录</span>
        <span className="ml-auto text-[11px] font-normal text-[#8C857B]">{chapters.length} 章</span>
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-2.5">
        {groups.map((g) => renderGroup(g.volume, g.items))}
        {!chapters.length && (
          <div className="rounded-xl border border-dashed border-[#DDD6C9] bg-white/60 p-3.5 text-center text-[11px] leading-5 text-[#8C857B]">
            还没有章节。点右上「新章」或「AI 续写」开始。
          </div>
        )}
      </div>
    </div>
  );
}
