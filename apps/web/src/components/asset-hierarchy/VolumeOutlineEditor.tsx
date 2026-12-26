'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Check, Layers, Loader2, RefreshCw, Save } from 'lucide-react';
import { getVolume, updateVolume } from './hier-loaders';
import { getReadableErrorMessage } from '@/lib/api/writer-agent-api';
import { useToast } from '@/components/ui/toast';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { Field, inputCls } from './CharacterEditDrawer';
import type { Volume } from '@/types/workspace';

type Props = {
  projectId: string;
  volumeId: string;
  hideHeader?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved?: (volume: Volume) => void;
};

export function VolumeOutlineEditor({
  projectId,
  volumeId,
  hideHeader = false,
  onDirtyChange,
  onSaved
}: Props) {
  const { show } = useToast();
  const { hydrateWorkspace, bumpAssetVersion } = useWorkspaceStore();
  const [volume, setVolume] = useState<Volume | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const updateDirty = useCallback(
    (next: boolean) => {
      setDirty(next);
      onDirtyChange?.(next);
    },
    [onDirtyChange]
  );

  const loadVolume = useCallback(async () => {
    setVolume(null);
    setLoading(true);
    setLoadError(null);
    updateDirty(false);
    try {
      const v = await getVolume(projectId, volumeId);
      setVolume(v);
    } catch (e) {
      const msg = getReadableErrorMessage(e);
      setLoadError(msg);
      show('加载卷失败：' + msg, { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [projectId, volumeId, show, updateDirty]);

  useEffect(() => {
    let cancelled = false;
    setVolume(null);
    setLoading(true);
    setLoadError(null);
    updateDirty(false);
    void getVolume(projectId, volumeId)
      .then((v) => {
        if (!cancelled) setVolume(v);
      })
      .catch((e) => {
        if (cancelled) return;
        const msg = getReadableErrorMessage(e);
        setLoadError(msg);
        show('加载卷失败：' + msg, { type: 'error' });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, volumeId, show, updateDirty]);

  function patch<K extends keyof Volume>(key: K, value: Volume[K]) {
    setVolume((prev) => (prev ? { ...prev, [key]: value } : prev));
    updateDirty(true);
  }

  async function handleSave() {
    if (!volume || saving) return;
    setSaving(true);
    try {
      const updated = await updateVolume(projectId, volumeId, volume);
      setVolume(updated);
      updateDirty(false);
      onSaved?.(updated);
      bumpAssetVersion('volumes');
      await hydrateWorkspace(projectId);
      show('卷纲已保存', { type: 'success' });
    } catch (e) {
      show('保存失败：' + getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-paper text-ink-muted">
        <div className="flex items-center gap-2 text-xs">
          <Loader2 size={16} className="animate-spin text-accent" />
          <span>正在加载卷纲…</span>
        </div>
      </div>
    );
  }

  if (loadError || !volume) {
    return (
      <div className="grid h-full place-items-center bg-paper p-6">
        <div className="w-full max-w-sm rounded-2xl border border-danger-border bg-danger-soft p-5 text-center">
          <AlertCircle size={22} className="mx-auto text-danger" />
          <p className="mt-2 text-[13px] font-medium text-danger-ink">
            {loadError || '未找到对应分卷，可能已被删除。'}
          </p>
          <button
            type="button"
            onClick={() => void loadVolume()}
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
      {!hideHeader && (
        <header className="flex items-center justify-between border-b border-border bg-card px-6 py-3">
          <div className="flex items-center gap-2">
            <Layers size={15} className="text-accent" />
            <span className="text-sm font-semibold text-ink">卷纲 · 第 {volume.volumeOrder} 卷</span>
          </div>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={!dirty || saving}
            title={saving ? '正在保存卷纲…' : !dirty ? '暂无未保存修改' : '保存卷纲'}
            className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-3.5 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
          >
            {saving ? <Loader2 size={13} className="animate-spin" /> : dirty ? <Save size={13} /> : <Check size={13} />}
            <span>{dirty ? '保存' : '已保存'}</span>
          </button>
        </header>
      )}
      <div className="min-h-0 flex-1 overflow-auto p-6">
        <div className="mx-auto max-w-[680px] space-y-4 rounded-2xl border border-border bg-card p-6 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
          {hideHeader && (
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                <Layers size={14} className="text-accent" />
                <span>第 {volume.volumeOrder} 卷 · {volume.title || '未命名分卷'}</span>
              </div>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={!dirty || saving}
                title={saving ? '正在保存卷纲…' : !dirty ? '暂无未保存修改' : '保存卷纲'}
                className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-3.5 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {saving ? <Loader2 size={13} className="animate-spin" /> : dirty ? <Save size={13} /> : <Check size={13} />}
                <span>{dirty ? '保存' : '已保存'}</span>
              </button>
            </div>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
