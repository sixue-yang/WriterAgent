'use client';

import { useEffect, useState } from 'react';
import { Database, KeyRound, Loader2, Save } from 'lucide-react';
import { updateProject } from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import { ModelApiSettingsPanel } from '@/components/settings/ModelApiSettingsPanel';

export function SettingsClient() {
  const { context, workspace, hydrateWorkspace, setActivePanel, setMaterialLibraries } = useWorkspaceStore();
  const { show } = useToast();

  const [name, setName] = useState('');
  const [genre, setGenre] = useState('');
  const [stateText, setStateText] = useState('');
  const [storyCore, setStoryCore] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setActivePanel('settings');
    if (!workspace) void hydrateWorkspace(context.projectId);
  }, [context.projectId, hydrateWorkspace, setActivePanel, workspace]);

  useEffect(() => {
    if (!workspace?.project) return;
    setName(workspace.project.name ?? '');
    setGenre(workspace.project.genre ?? '');
    setStateText(workspace.project.state ?? '');
    setStoryCore(workspace.project.storyCore ?? '');
  }, [workspace?.project]);

  async function handleSave() {
    if (!workspace?.project || saving) return;
    setSaving(true);
    try {
      await updateProject(workspace.project.id, {
        name: name.trim() || workspace.project.name,
        genre: genre.trim(),
        state: stateText.trim(),
        storyCore: storyCore.trim()
      });
      await hydrateWorkspace(workspace.project.id);
      show('作品信息已保存', { type: 'success' });
    } catch (e) {
      show(e instanceof Error ? e.message : '保存失败', { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  const libraries = workspace?.availableMaterialLibraries ?? [];

  return (
    <div className="min-h-full bg-[#FBF9F5]">
      <div className="mx-auto max-w-[720px] space-y-6 px-6 py-8">
        <header>
          <h1 className="text-[24px] font-semibold tracking-tight text-[#1C1917]">设置</h1>
          <p className="mt-1 text-[13px] text-[#78716C]">配置模型接口与 API Key，并编辑当前小说的核心信息与默认素材库。</p>
        </header>

        <section className="space-y-4 rounded-2xl border border-[#E8E3D9] bg-white p-6 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#1C1917]">
            <KeyRound size={15} className="text-[#C25934]" />
            模型与 API 配置
          </div>
          <ModelApiSettingsPanel />
        </section>

        <section className="space-y-4 rounded-2xl border border-[#E8E3D9] bg-white p-6 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
          <div className="text-sm font-semibold text-[#1C1917]">作品信息</div>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-[#57534E]">书名</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-sm text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-[#57534E]">题材</span>
              <input
                value={genre}
                onChange={(e) => setGenre(e.target.value)}
                placeholder="如：赛博修仙 / 都市悬疑"
                className="w-full rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-sm text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
              />
            </label>
          </div>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-[#57534E]">当前状态</span>
            <input
              value={stateText}
              onChange={(e) => setStateText(e.target.value)}
              placeholder="如：构思中 / 连载中"
              className="w-full rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-sm text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-[#57534E]">一句话故事核</span>
            <textarea
              value={storyCore}
              onChange={(e) => setStoryCore(e.target.value)}
              rows={3}
              className="w-full resize-y rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] p-3 text-sm leading-6 text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
            />
          </label>
          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving || !workspace?.project}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-medium text-white transition hover:bg-[#292524] disabled:opacity-40"
            >
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}保存更改
            </button>
          </div>
        </section>

        <section className="rounded-2xl border border-[#E8E3D9] bg-white p-6 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-[#1C1917]">
            <Database size={15} className="text-[#C25934]" />
            本书启用的素材库
          </div>
          <div className="space-y-2">
            {libraries.map((library) => {
              const active = context.activeMaterialLibraryIds.includes(library.id);
              return (
                <label key={library.id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-[#E8E3D9] bg-[#FBF9F5] px-3.5 py-2.5 text-sm transition hover:bg-[#F4F1EA]">
                  <input
                    type="checkbox"
                    checked={active}
                    onChange={(event) => {
                      const next = event.target.checked
                        ? Array.from(new Set([...context.activeMaterialLibraryIds, library.id]))
                        : context.activeMaterialLibraryIds.filter((id) => id !== library.id);
                      setMaterialLibraries(next);
                    }}
                    className="accent-[#C25934]"
                  />
                  <span className="flex-1 truncate font-medium text-[#1C1917]">{library.name}</span>
                  <span className="text-xs text-[#8C857B]">{library.itemCount.toLocaleString('zh-CN')} 条</span>
                </label>
              );
            })}
            {!libraries.length && (
              <p className="rounded-xl border border-dashed border-[#D6CFC2] p-4 text-center text-xs text-[#8C857B]">
                暂无可用素材库，请先前往「素材」页导入。
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
