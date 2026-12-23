'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { BookHeart, BookOpen, ClipboardList, FileText, Layers, PanelLeft } from 'lucide-react';
import { BookOutlineEditor } from '@/components/asset-hierarchy/BookOutlineEditor';
import { ChapterOutlineEditor } from '@/components/asset-hierarchy/ChapterOutlineEditor';
import { VolumeOutlineEditor } from '@/components/asset-hierarchy/VolumeOutlineEditor';
import type { AssetSelection, WorkbenchTab } from '@/types/workspace';

type WorkbenchMainProps = {
  projectId: string;
  chapterId?: string | null;
  selection: AssetSelection | null;
  bodyContent: ReactNode;
  outlineHeaderExtra?: ReactNode;
  bodyHeaderExtra?: ReactNode;
  tab?: WorkbenchTab;
  onTabChange?: (tab: WorkbenchTab) => void;
  chapterTreeOpen?: boolean;
  onToggleChapterTree?: () => void;
};

const TABS: Array<{ key: WorkbenchTab; label: string; icon: typeof FileText }> = [
  { key: 'body', label: '正文', icon: FileText },
  { key: 'chapterOutline', label: '章纲', icon: ClipboardList },
  { key: 'volumeOutline', label: '卷纲', icon: Layers },
  { key: 'bookOutline', label: '总纲', icon: BookOpen }
];

/** 暖白纸感写作主区：顶部极简目录开关 + 4 Tab + 右侧新建/续写动作。 */
export function WorkbenchMain({
  projectId,
  chapterId,
  selection,
  bodyContent,
  outlineHeaderExtra,
  bodyHeaderExtra,
  tab: tabProp,
  onTabChange,
  chapterTreeOpen,
  onToggleChapterTree
}: WorkbenchMainProps) {
  const [internalTab, setInternalTab] = useState<WorkbenchTab>('body');
  const tab = tabProp ?? internalTab;
  const setTab = (next: WorkbenchTab) => {
    onTabChange?.(next);
    setInternalTab(next);
  };

  useEffect(() => {
    if (selection?.kind === 'volume') setTab('volumeOutline');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);

  useEffect(() => {
    if (tabProp) setInternalTab(tabProp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabProp]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#FBF9F5]">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-[#E8E3D9] bg-[#FBF9F5] px-4">
        {onToggleChapterTree && (
          <button
            type="button"
            onClick={onToggleChapterTree}
            title={chapterTreeOpen ? '收起章节目录' : '展开章节目录'}
            className={[
              'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition',
              chapterTreeOpen
                ? 'bg-[#EAE5DC] text-[#1C1917]'
                : 'text-[#57534E] hover:bg-[#EFECE5] hover:text-[#1C1917]'
            ].join(' ')}
          >
            <PanelLeft size={13} />
            <span>目录</span>
          </button>
        )}

        <div className="flex items-center gap-0.5 rounded-lg bg-[#EFECE5] p-0.5 text-xs">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={[
                  'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition',
                  active ? 'bg-white text-[#1C1917] shadow-sm' : 'text-[#57534E] hover:text-[#1C1917]'
                ].join(' ')}
              >
                <Icon size={12} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          {tab === 'body' && bodyHeaderExtra}
          {tab === 'chapterOutline' && outlineHeaderExtra}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-hidden">
        {tab === 'body' && <div className="h-full overflow-auto">{bodyContent}</div>}
        {tab === 'chapterOutline' && (
          chapterId ? (
            <ChapterOutlineEditor projectId={projectId} chapterId={chapterId} />
          ) : (
            <EmptyState icon={<ClipboardList size={26} className="text-[#C7BFAF]" />} text="先点左上「目录」选择章节，或在右侧新建一章。" />
          )
        )}
        {tab === 'volumeOutline' && (
          selection?.kind === 'volume' ? (
            <VolumeOutlineEditor projectId={projectId} volumeId={selection.id} />
          ) : (
            <EmptyState icon={<BookHeart size={26} className="text-[#C7BFAF]" />} text="请在「设定」中点击某一卷以编辑卷纲。" />
          )
        )}
        {tab === 'bookOutline' && <BookOutlineEditor projectId={projectId} assetType="outline" />}
      </div>
    </div>
  );
}

function EmptyState({ icon, text }: { icon: ReactNode; text: string }) {
  return (
    <div className="grid h-full place-items-center p-6 text-center">
      <div className="space-y-2">
        <div className="flex justify-center">{icon}</div>
        <div className="text-xs leading-5 text-[#8C857B]">{text}</div>
      </div>
    </div>
  );
}
