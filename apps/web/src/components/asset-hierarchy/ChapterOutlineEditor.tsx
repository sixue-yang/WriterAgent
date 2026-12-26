'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Check, ClipboardList, Loader2, RefreshCw, Save } from 'lucide-react';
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
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const loadOutline = useCallback(async () => {
    setOutline(null);
    setLoading(true);
    setLoadError(null);
    setDirty(false);
    setMultilineDrafts(buildMultilineDrafts(null));
    try {
      const o = await getChapterOutline(projectId, chapterId);
      const nextOutline: ChapterOutline = o ?? { chapterId, projectId, status: 'draft' };
      setOutline(nextOutline);
      setMultilineDrafts(buildMultilineDrafts(nextOutline));
    } catch (e) {
      const msg = getReadableErrorMessage(e);
      setLoadError(msg);
      show(msg, { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [projectId, chapterId, show]);

  // T-04 (AC-29): 切换 chapterId 首行立即 setOutline(null) 清空旧章纲并展示加载态，彻底消除切章残影闪烁
  useEffect(() => {
    setOutline(null);
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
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
        if (cancelled) return;
        const msg = getReadableErrorMessage(e);
        setLoadError(msg);
        show(msg, { type: 'error' });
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

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-paper text-ink-muted">
        <div className="flex items-center gap-2 text-xs">
          <Loader2 size={16} className="animate-spin text-accent" />
          <span>正在加载章纲…</span>
        </div>
      </div>
    );
  }

  if (loadError || !outline) {
    return (
      <div className="grid h-full place-items-center bg-paper p-6">
        <div className="w-full max-w-sm rounded-2xl border border-danger-border bg-danger-soft p-5 text-center">
          <AlertCircle size={22} className="mx-auto text-danger" />
          <p className="mt-2 text-[13px] font-medium text-danger-ink">
            {loadError || '加载章纲失败，请稍后重试'}
          </p>
          <button
            type="button"
            onClick={() => void loadOutline()}
            className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-border-strong bg-card px-3.5 py-1.5 text-xs font-medium text-ink transition hover:bg-sunken"
          >
            <RefreshCw size={12} />
            重试加载
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-paper">
      <header className="flex items-center justify-between border-b border-border bg-card px-6 py-3">
        <div className="flex items-center gap-2">
          <ClipboardList size={15} className="text-accent" />
          <span className="text-sm font-semibold text-ink">章纲</span>
          {dirty && (
            <span className="inline-flex items-center gap-1 rounded-full border border-warn-border bg-warn-soft px-2 py-0.5 text-[11px] font-medium text-warn-ink">
              <span className="size-1.5 rounded-full bg-warn" />
              未保存
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={!dirty || saving}
          title={saving ? '正在保存章纲…' : !dirty ? '暂无未保存修改' : '保存章纲'}
          className="inline-flex items-center gap-1.5 rounded-xl bg-ink px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-[#292524] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {saving ? <Loader2 size={13} className="animate-spin" /> : dirty ? <Save size={13} /> : <Check size={13} />}
          <span>{dirty ? '保存' : '已保存'}</span>
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-6">
        <div className="mx-auto max-w-[680px] space-y-4 rounded-2xl border border-border bg-card p-6 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
          <Field label="章节功能"><input value={outline.chapterFunction ?? ''} onChange={(e) => patch('chapterFunction', e.target.value)} className={inputCls} /></Field>
          <Field label="主角目标"><input value={outline.protagonistGoal ?? ''} onChange={(e) => patch('protagonistGoal', e.target.value)} className={inputCls} /></Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
