'use client';

import { useEffect, useState } from 'react';
import { Loader2, Plus, Save, ScrollText, Trash2 } from 'lucide-react';
import { updateStoryAsset } from '@/lib/api/writer-agent-api';
import type { OutlineItem } from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';

type Props = {
  projectId: string;
  assetType?: 'outline' | 'story_core' | 'worldbuilding' | 'note';
  assetId?: string;
};

function parseOutline(content: string): OutlineItem[] {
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

export function BookOutlineEditor({ projectId, assetType = 'outline', assetId }: Props) {
  const { workspace, hydrateWorkspace } = useWorkspaceStore();
  const { show } = useToast();
  const isOutline = assetType === 'outline';
  const items = (workspace?.storyAssets ?? []).filter((a) => a.type === assetType);
  const emptyHint = isOutline ? '尚无全书总纲，可以让左侧 AI 搭档帮你先拟一份骨架。' : '尚无内容，可在左侧目录点「+」新建。';

  const [activeId, setActiveId] = useState<string | null>(assetId ?? null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [outline, setOutline] = useState<OutlineItem[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (assetId && assetId !== activeId) {
      setActiveId(assetId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetId]);

  useEffect(() => {
    if (!activeId) {
      if (!assetId && items.length) setActiveId(items[0].id);
      return;
    }
    const o = items.find((a) => a.id === activeId);
    if (!o) return;
    setTitle(o.title);
    if (isOutline) setOutline(parseOutline(o.content));
    else setContent(o.content);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  function patchItem(idx: number, patch: Partial<OutlineItem>) {
    setOutline((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  }

  function addItem() {
    setOutline((prev) => [...prev, { chapter: null, title: '新章节', summary: '', keyEvents: [] }]);
  }

  function removeItem(idx: number) {
    setOutline((prev) => prev.filter((_, i) => i !== idx));
  }

  async function handleSave() {
    if (!projectId || !activeId || saving) return;
    setSaving(true);
    try {
      const payloadContent = isOutline ? JSON.stringify(outline, null, 2) : content;
      await updateStoryAsset(projectId, activeId, { title: title.trim() || '未命名', content: payloadContent });
      await hydrateWorkspace(projectId);
      show('已保存', { type: 'success' });
    } catch (e) {
      show('保存失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex h-full bg-[#FBF9F5]">
      {isOutline && (
        <aside className="w-52 shrink-0 overflow-auto border-r border-[#E8E3D9] bg-[#F4F1EA] p-2.5">
          <div className="px-2 py-1 text-[11px] font-semibold text-[#57534E]">总纲列表</div>
          {items.map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => setActiveId(o.id)}
              className={[
                'block w-full truncate rounded-lg px-2 py-1.5 text-left text-[12.5px] transition',
                activeId === o.id ? 'bg-white font-medium text-[#1C1917] shadow-sm' : 'text-[#57534E] hover:bg-[#EAE5DC]'
              ].join(' ')}
            >
              <ScrollText size={11} className="mr-1.5 inline text-[#C25934]" />
              {o.title || '未命名'}
            </button>
          ))}
          {!items.length && <div className="px-2 py-2 text-[11px] leading-5 text-[#8C857B]">{emptyHint}</div>}
        </aside>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-auto p-6">
        <div className="mx-auto flex w-full max-w-[720px] flex-1 flex-col">
          {!isOutline && items.length > 1 && (
            <select
              value={activeId ?? ''}
              onChange={(e) => setActiveId(e.target.value)}
              className="mb-3 w-full rounded-xl border border-[#DDD6C9] bg-white px-3 py-2 text-sm text-[#1C1917] outline-none focus:border-[#C25934]/60"
            >
              {items.map((o) => (
                <option key={o.id} value={o.id}>{o.title || '未命名'}</option>
              ))}
            </select>
          )}

          {activeId ? (
            <div className="flex flex-1 flex-col rounded-2xl border border-[#E8E3D9] bg-white p-6 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
              <div className="flex items-center justify-between gap-3 border-b border-[#F0ECE4] pb-3">
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="min-w-0 flex-1 bg-transparent text-lg font-semibold text-[#1C1917] outline-none placeholder:text-[#A8A29E]"
                  placeholder="标题"
                />
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={saving}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#1C1917] px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-[#292524] disabled:opacity-40"
                >
                  {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}保存
                </button>
              </div>

              {isOutline ? (
                <div className="mt-4 space-y-3">
                  {outline.map((it, idx) => (
                    <div key={idx} className="rounded-xl border border-[#E8E3D9] bg-[#FBF9F5] p-3.5">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] text-[#8C857B]">第</span>
                        <input
                          type="number"
                          value={it.chapter ?? ''}
                          onChange={(e) => patchItem(idx, { chapter: e.target.value === '' ? null : Number(e.target.value) })}
                          className="w-16 rounded-lg border border-[#DDD6C9] bg-white px-2 py-1 text-xs text-[#1C1917] outline-none focus:border-[#C25934]/60"
                          placeholder="章号"
                        />
                        <span className="text-[11px] text-[#8C857B]">章</span>
                        <input
                          value={it.title}
                          onChange={(e) => patchItem(idx, { title: e.target.value })}
                          className="min-w-0 flex-1 rounded-lg border border-[#DDD6C9] bg-white px-2.5 py-1 text-xs font-medium text-[#1C1917] outline-none focus:border-[#C25934]/60"
                          placeholder="章节标题"
                        />
                        <button
                          type="button"
                          onClick={() => removeItem(idx)}
                          className="rounded p-1 text-[#8C857B] hover:bg-[#FDF2F4] hover:text-[#C0394D]"
                          title="删除条目"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                      <textarea
                        value={it.summary}
                        onChange={(e) => patchItem(idx, { summary: e.target.value })}
                        rows={2}
                        className="mt-2 w-full resize-none rounded-lg border border-[#DDD6C9] bg-white px-2.5 py-1.5 text-xs leading-5 text-[#44403C] outline-none focus:border-[#C25934]/60"
                        placeholder="本章核心摘要"
                      />
                      <input
                        value={it.keyEvents.join('；')}
                        onChange={(e) =>
                          patchItem(idx, { keyEvents: e.target.value.split(/[；;]/).map((s) => s.trim()).filter(Boolean) })
                        }
                        className="mt-2 w-full rounded-lg border border-[#DDD6C9] bg-white px-2.5 py-1.5 text-xs text-[#44403C] outline-none focus:border-[#C25934]/60"
                        placeholder="关键事件（用「；」分隔）"
                      />
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={addItem}
                    className="inline-flex items-center gap-1 rounded-xl border border-dashed border-[#D6CFC2] px-3 py-2 text-xs text-[#57534E] transition hover:bg-[#F7F5F0] hover:text-[#1C1917]"
                  >
                    <Plus size={12} />添加大纲条目
                  </button>
                </div>
              ) : (
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  rows={18}
                  className="mt-4 w-full flex-1 resize-none bg-transparent text-[14.5px] leading-8 text-[#1C1917] outline-none placeholder:text-[#A8A29E]"
                  placeholder="在这里记录你的设定、规则或创作备忘…"
                />
              )}
            </div>
          ) : (
            <div className="grid h-full place-items-center text-sm text-[#8C857B]">
              <div className="text-center">
                <ScrollText size={32} className="mx-auto text-[#C7BFAF]" />
                <p className="mt-2 text-xs">{emptyHint}</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
