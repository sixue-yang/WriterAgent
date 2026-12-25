'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { BookHeart, BookOpen, ClipboardList, FileText, Layers, PanelLeft } from 'lucide-react';
import { BookOutlineEditor } from '@/components/asset-hierarchy/BookOutlineEditor';
import { ChapterOutlineEditor } from '@/components/asset-hierarchy/ChapterOutlineEditor';
import { VolumeOutlineEditor } from '@/components/asset-hierarchy/VolumeOutlineEditor';
import { useWorkspaceStore } from '@/stores/workspace-store';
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

/** 暖白纸感写作主区：切 Tab 保活正文编辑器 + 脏态拦截保护。 */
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
  const [isSwitchingTab, setIsSwitchingTab] = useState(false);
  const tab = tabProp ?? internalTab;

  const commitTab = (next: WorkbenchTab) => {
    onTabChange?.(next);
    setInternalTab(next);
  };

  const requestTabChange = async (next: WorkbenchTab) => {
    if (next === tab || isSwitchingTab) return;
    if (tab === 'body' && next !== 'body') {
      const store = useWorkspaceStore.getState();
      if (store.editorDirty) {
        setIsSwitchingTab(true);
        try {
          const allowed = await store.confirmLeaveIfDirty();
          if (!allowed) return;
        } finally {
          setIsSwitchingTab(false);
        }
      }
    }
    commitTab(next);
  };

  useEffect(() => {
    if (selection?.kind === 'volume') {
      void requestTabChange('volumeOutline');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);

  useEffect(() => {
    if (tabProp) setInternalTab(tabProp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabProp]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-paper px-4">
        {onToggleChapterTree && (
          <button
            type="button"
            onClick={onToggleChapterTree}
            title={chapterTreeOpen ? '收起章节目录' : '展开章节目录'}
            className={[
              'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-xs font-medium transition',
              chapterTreeOpen
                ? 'bg-parchment text-ink'
                : 'text-ink-secondary hover:bg-track hover:text-ink'
            ].join(' ')}
          >
            <PanelLeft size={13} />
            <span>目录</span>
          </button>
        )}

        <div className="flex items-center gap-0.5 rounded-lg bg-track p-0.5 text-xs">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                disabled={isSwitchingTab}
                onClick={() => void requestTabChange(t.key)}
                title={isSwitchingTab ? '正在保存当前章节，请稍候…' : undefined}
                className={[
                  'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition disabled:cursor-not-allowed disabled:opacity-50',
                  active ? 'bg-card text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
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
        {/* 正文编辑器保持常驻挂载，切换至大纲子 Tab 时仅隐藏不卸载，避免丢失编辑器态与草稿 */}
        <div
          className={tab === 'body' ? 'h-full overflow-auto' : 'hidden'}
          aria-hidden={tab !== 'body'}
        >
          {bodyContent}
        </div>
        {tab === 'chapterOutline' && (
          chapterId ? (
            <ChapterOutlineEditor projectId={projectId} chapterId={chapterId} />
          ) : (
            <EmptyState
              icon={<ClipboardList size={26} className="text-border-strong" />}
              text="先点左上「目录」选择章节，或在右侧新建一章。"
            />
          )
        )}
        {tab === 'volumeOutline' && (
          selection?.kind === 'volume' ? (
            <VolumeOutlineEditor projectId={projectId} volumeId={selection.id} />
          ) : (
            <EmptyState
              icon={<BookHeart size={26} className="text-border-strong" />}
              text="请在「设定」中点击某一卷以编辑卷纲。"
            />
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
        <div className="text-xs leading-5 text-ink-muted">{text}</div>
      </div>
    </div>
  );
}
