'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Database, KeyRound, Link2, Loader2, RefreshCw, Save } from 'lucide-react';
import {
  getReadableErrorMessage,
  listProjectMaterialLibraries,
  toggleLibraryAssociation,
  updateProject
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { ModelApiSettingsPanel } from '@/components/settings/ModelApiSettingsPanel';
import { WritingParamsCard } from '@/components/settings/WritingParamsCard';
import { FeatureFlagsPanel } from '@/components/settings/FeatureFlagsPanel';
import type { SettingsFocusSection } from '@/types/workspace';

/**
 * 项目与全局设置页（DESIGN.md v1.2 语义 Token + AC-26 素材库关联与启用状态三页统一）。
 */
export function SettingsClient() {
  const {
    context,
    workspace,
    assetVersion,
    bumpAssetVersion,
    hydrateWorkspace,
    setActivePanel,
    setMaterialLibraries,
    settingsFocusSection,
    clearSettingsFocusSection
  } = useWorkspaceStore();
  const { show } = useToast();

  const [highlightedSection, setHighlightedSection] = useState<SettingsFocusSection | null>(null);

  const [name, setName] = useState('');
  const [genre, setGenre] = useState('');
  const [stateText, setStateText] = useState('');
  const [storyCore, setStoryCore] = useState('');
  const [saving, setSaving] = useState(false);

  // AC-26：与总览页 / 语料库页统一素材库项目关联状态
  const [linkedLibIds, setLinkedLibIds] = useState<Set<string>>(new Set());
  const [loadingLinkedLibs, setLoadingLinkedLibs] = useState(false);
  const [linkedLibsError, setLinkedLibsError] = useState<string | null>(null);
  const [busyLibId, setBusyLibId] = useState<string | null>(null);

  const projectId = workspace?.project.id || context.projectId;

  useEffect(() => {
    setActivePanel('settings');
    if (!workspace && context.projectId) void hydrateWorkspace(context.projectId);
  }, [context.projectId, hydrateWorkspace, setActivePanel, workspace]);

  useEffect(() => {
    if (!settingsFocusSection) return;
    setHighlightedSection(settingsFocusSection);
    const idMap: Record<SettingsFocusSection, string> = {
      api: 'settings-api',
      'writing-params': 'settings-writing-params',
      'feature-flags': 'settings-feature-flags'
    };
    const targetId = idMap[settingsFocusSection];
    if (typeof document !== 'undefined') {
      requestAnimationFrame(() => {
        document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
    clearSettingsFocusSection();
  }, [settingsFocusSection, clearSettingsFocusSection]);

  useEffect(() => {
    if (!highlightedSection) return;
    const timer = setTimeout(() => setHighlightedSection(null), 3200);
    return () => clearTimeout(timer);
  }, [highlightedSection]);

  useEffect(() => {
    if (!workspace?.project) return;
    setName(workspace.project.name ?? '');
    setGenre(workspace.project.genre ?? '');
    setStateText(workspace.project.state ?? '');
    setStoryCore(workspace.project.storyCore ?? '');
  }, [workspace?.project]);

  const loadLinkedLibraries = useCallback(async () => {
    if (!projectId) {
      setLinkedLibIds(new Set());
      return;
    }
    setLoadingLinkedLibs(true);
    setLinkedLibsError(null);
    try {
      const linked = await listProjectMaterialLibraries(projectId);
      setLinkedLibIds(new Set(linked.map((lib) => lib.id)));
    } catch (error) {
      setLinkedLibsError(getReadableErrorMessage(error));
    } finally {
      setLoadingLinkedLibs(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadLinkedLibraries();
  }, [loadLinkedLibraries, assetVersion]);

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
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  /**
   * AC-26：在设置页勾选启用一个尚未关联本书的素材库时，先自动落库调用
   * `toggleLibraryAssociation(projectId, libraryId, true)` 建立项目关联，
   * 确保「项目设置」「项目总览」「语料库」三处状态 100% 一致。
   */
  async function handleToggleMaterialLibrary(libraryId: string, checked: boolean) {
    if (!projectId || busyLibId) return;
    setBusyLibId(libraryId);
    try {
      let autoLinked = false;
      if (checked && !linkedLibIds.has(libraryId)) {
        await toggleLibraryAssociation(projectId, libraryId, true);
        setLinkedLibIds((prev) => new Set(prev).add(libraryId));
        autoLinked = true;
      }
      const nextIds = checked
        ? Array.from(new Set([...context.activeMaterialLibraryIds, libraryId]))
        : context.activeMaterialLibraryIds.filter((id) => id !== libraryId);
      setMaterialLibraries(nextIds);
      if (autoLinked) {
        bumpAssetVersion('materials');
        show('已关联并启用该素材库', { type: 'success' });
      }
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setBusyLibId(null);
    }
  }

  const libraries = workspace?.availableMaterialLibraries ?? [];

  return (
    <div className="min-h-full bg-paper">
      <div className="mx-auto max-w-[720px] space-y-6 px-6 py-8">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-[24px] font-semibold tracking-tight text-ink">设置</h1>
            <p className="mt-1 text-[13px] text-ink-muted">
              配置模型接口与 API Key、网文创作参数、功能开关与护栏，并编辑当前小说的核心信息。
            </p>
          </div>
          <ThemeToggle />
        </header>

        <section
          id="settings-api"
          className={[
            'space-y-4 rounded-2xl border bg-card p-6 shadow-[0_1px_3px_rgba(28,25,23,0.03)] transition',
            highlightedSection === 'api' ? 'border-accent ring-2 ring-accent/25' : 'border-border'
          ].join(' ')}
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <KeyRound size={15} className="text-accent" />
            模型与 API 配置
          </div>
          <ModelApiSettingsPanel />
        </section>

        <WritingParamsCard
          projectId={projectId || undefined}
          highlighted={highlightedSection === 'writing-params'}
        />

        <FeatureFlagsPanel highlighted={highlightedSection === 'feature-flags'} />

        <section className="space-y-4 rounded-2xl border border-border bg-card p-6 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
          <div className="text-sm font-semibold text-ink">作品信息</div>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-ink-secondary">书名</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={!workspace?.project}
                className="w-full rounded-xl border border-border-strong bg-paper px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-placeholder outline-none focus:border-accent/60 focus:bg-card disabled:cursor-not-allowed disabled:bg-parchment/70 disabled:text-ink-muted"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-ink-secondary">题材</span>
              <input
                value={genre}
                onChange={(e) => setGenre(e.target.value)}
                disabled={!workspace?.project}
                placeholder="如：赛博修仙 / 都市悬疑"
                className="w-full rounded-xl border border-border-strong bg-paper px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-placeholder outline-none focus:border-accent/60 focus:bg-card disabled:cursor-not-allowed disabled:bg-parchment/70 disabled:text-ink-muted"
              />
            </label>
          </div>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-ink-secondary">当前状态</span>
            <input
              value={stateText}
              onChange={(e) => setStateText(e.target.value)}
              disabled={!workspace?.project}
              placeholder="如：构思中 / 连载中"
              className="w-full rounded-xl border border-border-strong bg-paper px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-placeholder outline-none focus:border-accent/60 focus:bg-card disabled:cursor-not-allowed disabled:bg-parchment/70 disabled:text-ink-muted"
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-ink-secondary">一句话故事核</span>
            <textarea
              value={storyCore}
              onChange={(e) => setStoryCore(e.target.value)}
              disabled={!workspace?.project}
              rows={3}
              className="w-full resize-y rounded-xl border border-border-strong bg-paper p-3 text-[13.5px] leading-6 text-ink placeholder:text-ink-placeholder outline-none focus:border-accent/60 focus:bg-card disabled:cursor-not-allowed disabled:bg-parchment/70 disabled:text-ink-muted"
            />
          </label>
          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving || !workspace?.project}
              title={!workspace?.project ? '请先打开或创建一部作品' : '保存当前作品信息'}
              className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
            >
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              保存更改
            </button>
          </div>
        </section>

        <section className="rounded-2xl border border-border bg-card p-6 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-ink">
              <Database size={15} className="text-accent" />
              本书启用的素材库
            </div>
            <span className="text-[11px] text-ink-muted">
              勾选未关联素材库将自动关联到本书并同步至总览与语料库页
            </span>
          </div>

          {loadingLinkedLibs && libraries.length > 0 ? (
            <div className="space-y-2" aria-label="正在同步素材库关联状态">
              {[0, 1].map((idx) => (
                <div
                  key={idx}
                  className="h-11 animate-pulse rounded-xl border border-border bg-paper"
                />
              ))}
            </div>
          ) : linkedLibsError ? (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-xs text-danger-ink">
              <div className="flex min-w-0 items-center gap-2">
                <AlertCircle size={14} className="shrink-0 text-danger" />
                <span>{linkedLibsError}</span>
              </div>
              <button
                type="button"
                onClick={() => void loadLinkedLibraries()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-danger-border bg-card px-2.5 py-1 text-[11px] font-medium text-danger-ink transition hover:bg-sunken"
              >
                <RefreshCw size={11} />
                重试
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {libraries.map((library) => {
                const active = context.activeMaterialLibraryIds.includes(library.id);
                const linked = linkedLibIds.has(library.id);
                const isBusy = busyLibId === library.id;
                return (
                  <label
                    key={library.id}
                    className={[
                      'flex cursor-pointer items-center gap-3 rounded-xl border border-border bg-paper px-3.5 py-2.5 text-sm transition hover:bg-parchment',
                      isBusy ? 'opacity-65' : ''
                    ].join(' ')}
                  >
                    {isBusy ? (
                      <Loader2 size={14} className="shrink-0 animate-spin text-accent" />
                    ) : (
                      <input
                        type="checkbox"
                        checked={active}
                        disabled={Boolean(busyLibId) || !projectId}
                        onChange={(event) =>
                          void handleToggleMaterialLibrary(library.id, event.target.checked)
                        }
                        className="accent-[var(--accent)]"
                      />
                    )}
                    <span className="min-w-0 flex-1 truncate font-medium text-ink">
                      {library.name}
                    </span>
                    <span
                      className={[
                        'inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium',
                        linked
                          ? 'border-success-border bg-success-soft text-success'
                          : 'border-border bg-card text-ink-muted'
                      ].join(' ')}
                    >
                      {linked && <Link2 size={10} />}
                      {linked ? '已关联' : '勾选自动关联'}
                    </span>
                    <span className="shrink-0 text-xs text-ink-muted">
                      {library.itemCount.toLocaleString('zh-CN')} 条
                    </span>
                  </label>
                );
              })}
              {!libraries.length && (
                <p className="rounded-xl border border-dashed border-border-strong p-4 text-center text-xs text-ink-muted">
                  暂无可用素材库，请先前往「素材」页导入。
                </p>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
