'use client';

import { useEffect, useState } from 'react';
import { Check, ClipboardList, Loader2, Save } from 'lucide-react';
import {
  getChapterOutline,
  getReadableErrorMessage,
  updateChapterOutline
} from '@/lib/api/writer-agent-api';
import { useToast } from '@/components/ui/toast';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { Field, inputCls } from './CharacterEditDrawer';
import type { ChapterOutline } from '@/types/workspace';

export type MultilineArrayField = 'sceneSequence' | 'infoRelease' | 'foreshadowActions';
export type MultilineDrafts = Record<MultilineArrayField, string>;

export function arrayToText(arr?: Array<unknown>): string {
  if (!arr) return '';
  return arr.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('\n');
}

export function textToArray(text: string): string[] {
  return (text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function buildMultilineDrafts(outline?: Partial<ChapterOutline> | null): MultilineDrafts {
  return {
    sceneSequence: arrayToText(outline?.sceneSequence),
    infoRelease: arrayToText(outline?.infoRelease),
    foreshadowActions: arrayToText(outline?.foreshadowActions)
  };
}

export function applyMultilineDraftsToOutline(
  outline: ChapterOutline,
  drafts: MultilineDrafts
): ChapterOutline {
  return {
    ...outline,
    sceneSequence: textToArray(drafts.sceneSequence),
    infoRelease: textToArray(drafts.infoRelease),
    foreshadowActions: textToArray(drafts.foreshadowActions)
  };
}

type Props = { projectId: string; chapterId: string };

export function ChapterOutlineEditor({ projectId, chapterId }: Props) {
  const { show } = useToast();
  const hydrateWorkspace = useWorkspaceStore((state) => state.hydrateWorkspace);
  const [outline, setOutline] = useState<ChapterOutline | null>(null);
  const [multilineDrafts, setMultilineDrafts] = useState<MultilineDrafts>(() =>
    buildMultilineDrafts(null)
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setDirty(false);
    setMultilineDrafts(buildMultilineDrafts(null));
    void getChapterOutline(projectId, chapterId)
      .then((o) => {
        if (cancelled) return;
        const nextOutline: ChapterOutline = o ?? { chapterId, projectId, status: 'draft' };
        setOutline(nextOutline);
        setMultilineDrafts(buildMultilineDrafts(nextOutline));
      })
      .catch((e) => {
        if (!cancelled) show(getReadableErrorMessage(e), { type: 'error' });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, chapterId, show]);

  function patch<K extends keyof ChapterOutline>(key: K, value: ChapterOutline[K]) {
    setOutline((prev) => (prev ? { ...prev, [key]: value } : prev));
    setDirty(true);
  }

  function handleMultilineChange(field: MultilineArrayField, rawValue: string) {
    setMultilineDrafts((prev) => ({ ...prev, [field]: rawValue }));
    setDirty(true);
  }

  function commitMultilineField(field: MultilineArrayField) {
    setOutline((prev) => (prev ? { ...prev, [field]: textToArray(multilineDrafts[field]) } : prev));
  }

  async function handleSave() {
    if (!outline || saving) return;
    setSaving(true);
    try {
      const payload = applyMultilineDraftsToOutline(outline, multilineDrafts);
      const updated = await updateChapterOutline(projectId, chapterId, payload);
      setOutline(updated);
      setMultilineDrafts(buildMultilineDrafts(updated));
      setDirty(false);
      await hydrateWorkspace(projectId);
      show('章纲已保存', { type: 'success' });
    } catch (e) {
      show(getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <div className="flex h-full items-center justify-center text-[#8C857B]"><Loader2 className="animate-spin text-[#C25934]" /></div>;
  if (!outline) return <div className="p-6 text-sm text-[#8C857B]">加载失败。</div>;

  return (
    <div className="flex h-full flex-col bg-[#FBF9F5]">
      <header className="flex items-center justify-between border-b border-[#E8E3D9] bg-white px-6 py-3">
        <div className="flex items-center gap-2">
          <ClipboardList size={15} className="text-[#C25934]" />
          <span className="text-sm font-semibold text-[#1C1917]">章纲</span>
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={!dirty || saving}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-[#292524] disabled:opacity-35"
        >
          {saving ? <Loader2 size={13} className="animate-spin" /> : dirty ? <Save size={13} /> : <Check size={13} />}
          <span>{dirty ? '保存' : '已保存'}</span>
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-6">
        <div className="mx-auto max-w-[680px] space-y-4 rounded-2xl border border-[#E8E3D9] bg-white p-6 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
          <Field label="章节功能"><input value={outline.chapterFunction ?? ''} onChange={(e) => patch('chapterFunction', e.target.value)} className={inputCls} /></Field>
          <Field label="主角目标"><input value={outline.protagonistGoal ?? ''} onChange={(e) => patch('protagonistGoal', e.target.value)} className={inputCls} /></Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="外部障碍"><input value={outline.externalObstacle ?? ''} onChange={(e) => patch('externalObstacle', e.target.value)} className={inputCls} /></Field>
            <Field label="内部障碍"><input value={outline.internalObstacle ?? ''} onChange={(e) => patch('internalObstacle', e.target.value)} className={inputCls} /></Field>
          </div>
          <Field label="场景序列（每行一条）">
            <textarea
              value={multilineDrafts.sceneSequence}
              onChange={(e) => handleMultilineChange('sceneSequence', e.target.value)}
              onBlur={() => commitMultilineField('sceneSequence')}
              rows={4}
              className={inputCls + ' resize-y'}
            />
          </Field>
          <Field label="信息释放（每行一条）">
            <textarea
              value={multilineDrafts.infoRelease}
              onChange={(e) => handleMultilineChange('infoRelease', e.target.value)}
              onBlur={() => commitMultilineField('infoRelease')}
              rows={3}
              className={inputCls + ' resize-y'}
            />
          </Field>
          <Field label="回报节拍"><input value={outline.payoffBeat ?? ''} onChange={(e) => patch('payoffBeat', e.target.value)} className={inputCls} /></Field>
          <Field label="伏笔动作（每行一条）">
            <textarea
              value={multilineDrafts.foreshadowActions}
              onChange={(e) => handleMultilineChange('foreshadowActions', e.target.value)}
              onBlur={() => commitMultilineField('foreshadowActions')}
              rows={3}
              className={inputCls + ' resize-y'}
            />
          </Field>
          <Field label="章末钩子"><input value={outline.chapterEndHook ?? ''} onChange={(e) => patch('chapterEndHook', e.target.value)} className={inputCls} /></Field>
          <Field label="状态变化"><input value={outline.stateChange ?? ''} onChange={(e) => patch('stateChange', e.target.value)} className={inputCls} /></Field>
        </div>
      </div>
    </div>
  );
}
