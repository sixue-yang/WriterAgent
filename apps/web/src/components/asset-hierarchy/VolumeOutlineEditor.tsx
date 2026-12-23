'use client';

import { useEffect, useState } from 'react';
import { Check, Layers, Loader2, Save } from 'lucide-react';
import { getVolume, updateVolume } from './hier-loaders';
import { useToast } from '@/components/ui/toast';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { Field, inputCls } from './CharacterEditDrawer';
import type { Volume } from '@/types/workspace';

type Props = { projectId: string; volumeId: string };

export function VolumeOutlineEditor({ projectId, volumeId }: Props) {
  const { show } = useToast();
  const hydrateWorkspace = useWorkspaceStore((state) => state.hydrateWorkspace);
  const [volume, setVolume] = useState<Volume | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setDirty(false);
    void getVolume(projectId, volumeId)
      .then((v) => { if (!cancelled) setVolume(v); })
      .catch((e) => { if (!cancelled) show('加载卷失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' }); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [projectId, volumeId, show]);

  function patch<K extends keyof Volume>(key: K, value: Volume[K]) {
    setVolume((prev) => (prev ? { ...prev, [key]: value } : prev));
    setDirty(true);
  }

  async function handleSave() {
    if (!volume || saving) return;
    setSaving(true);
    try {
      const updated = await updateVolume(projectId, volumeId, volume);
      setVolume(updated);
      setDirty(false);
      await hydrateWorkspace(projectId);
      show('卷纲已保存', { type: 'success' });
    } catch (e) {
      show('保存失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <div className="flex h-full items-center justify-center text-[#8C857B]"><Loader2 className="animate-spin text-[#C25934]" /></div>;
  if (!volume) return <div className="p-6 text-sm text-[#8C857B]">未找到卷。</div>;

  return (
    <div className="flex h-full flex-col bg-[#FBF9F5]">
      <header className="flex items-center justify-between border-b border-[#E8E3D9] bg-white px-6 py-3">
        <div className="flex items-center gap-2">
          <Layers size={15} className="text-[#C25934]" />
          <span className="text-sm font-semibold text-[#1C1917]">卷纲 · 第 {volume.volumeOrder} 卷</span>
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
          <div className="grid grid-cols-2 gap-4">
            <Field label="卷标题"><input value={volume.title} onChange={(e) => patch('title', e.target.value)} className={inputCls} /></Field>
            <Field label="卷序号"><input type="number" value={volume.volumeOrder} onChange={(e) => patch('volumeOrder', Number(e.target.value))} className={inputCls} /></Field>
          </div>
          <Field label="卷功能（起/承/转/合）"><input value={volume.volumeFunction ?? ''} onChange={(e) => patch('volumeFunction', e.target.value)} className={inputCls} /></Field>
          <Field label="起点状态"><input value={volume.startState ?? ''} onChange={(e) => patch('startState', e.target.value)} className={inputCls} /></Field>
          <Field label="卷目标"><input value={volume.volumeGoal ?? ''} onChange={(e) => patch('volumeGoal', e.target.value)} className={inputCls} /></Field>
          <Field label="卷障碍"><input value={volume.volumeObstacle ?? ''} onChange={(e) => patch('volumeObstacle', e.target.value)} className={inputCls} /></Field>
          <Field label="高潮回报"><input value={volume.climaxPayoff ?? ''} onChange={(e) => patch('climaxPayoff', e.target.value)} className={inputCls} /></Field>
          <Field label="卷末变化"><input value={volume.volumeEndChange ?? ''} onChange={(e) => patch('volumeEndChange', e.target.value)} className={inputCls} /></Field>
        </div>
      </div>
    </div>
  );
}
