'use client';

import { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Globe2,
  Layers,
  Loader2,
  Pencil,
  Plus,
  Save,
  ScrollText,
  Sparkles,
  StickyNote,
  Trash2,
  Users,
  Zap
} from 'lucide-react';
import {
  createStoryAsset,
  getProjectStyleBinding,
  listCharacters,
  listForeshadows,
  listProjectMaterialLibraries,
  listVolumes,
  toggleLibraryAssociation,
  updateProject,
  updateStoryAsset,
  type ProjectStyleBinding
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import type { CharacterCard, Foreshadow, MaterialLibrarySummary, Volume } from '@/types/workspace';

type Props = {
  projectId: string;
  onJumpAssets: () => void;
  onJumpMaterials: () => void;
};

const GENRE_PRESETS = ['都市悬疑', '玄幻修仙', '科幻末世', '历史权谋', '现实情感', '轻小说'];

const ROLE_LABEL: Record<string, string> = {
  protagonist: '主角',
  antagonist: '反派',
  deuteragonist: '核心配角',
  supporting: '配角',
  minor: '龙套'
};

/** 暖白纸感项目总览：五步触发式创作蓝图 + 原位编辑 + 双向同步给 AI 搭档。 */
export function ProjectDashboard({ projectId, onJumpAssets, onJumpMaterials }: Props) {
  const { workspace, context, setMaterialLibraries, assetVersion, navigateCanvas, sendPromptToAgent, hydrateWorkspace } = useWorkspaceStore();
  const { show } = useToast();
  const project = workspace?.project;
  const chapters = workspace?.chapters ?? [];
  const runs = workspace?.agentRuns ?? [];
  const libraries = workspace?.availableMaterialLibraries ?? [];

  const [volumes, setVolumes] = useState<Volume[]>([]);
  const [characters, setCharacters] = useState<CharacterCard[]>([]);
  const [foreshadows, setForeshadows] = useState<Foreshadow[]>([]);
  const [linkedIds, setLinkedIds] = useState<Set<string>>(new Set());
  const [importId, setImportId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyLib, setBusyLib] = useState<string | null>(null);
  const [libsExpanded, setLibsExpanded] = useState(false);
  const [styleBinding, setStyleBinding] = useState<ProjectStyleBinding | null>(null);

  // 原位编辑状态
  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);

  const [editingStep1, setEditingStep1] = useState(false);
  const [s1Name, setS1Name] = useState('');
  const [s1Genre, setS1Genre] = useState('');
  const [s1Core, setS1Core] = useState('');
  const [savingStep1, setSavingStep1] = useState(false);

  const [editingStep2, setEditingStep2] = useState(false);
  const [s2Content, setS2Content] = useState('');
  const [savingStep2, setSavingStep2] = useState(false);

  const activeIds = new Set(context.activeMaterialLibraryIds);
  const noteAssets = (workspace?.storyAssets ?? []).filter((a) => a.type === 'note');
  const wbAssets = (workspace?.storyAssets ?? []).filter((a) => a.type === 'worldbuilding');
  const primaryWb = wbAssets[0];
  const worldbuildingText = wbAssets.map((a) => a.content).filter(Boolean).join('\n\n');

  const step1Done = Boolean(project?.storyCore?.trim() || project?.genre?.trim());
  const step2Done = Boolean(worldbuildingText.trim());
  const step3Done = characters.length > 0;
  const step4Done = volumes.length > 0 || chapters.length > 0;
  const step5Done = chapters.some((c) => (c.wordCount || 0) > 0);
  const isSprout = !step1Done && !step2Done && !step3Done && !step4Done;

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([
      listVolumes(projectId).catch(() => [] as Volume[]),
      listCharacters(projectId).catch(() => [] as CharacterCard[]),
      listForeshadows(projectId).catch(() => [] as Foreshadow[]),
      listProjectMaterialLibraries(projectId).catch(() => []),
      getProjectStyleBinding(projectId).catch(() => null)
    ]).then(([v, c, f, linked, binding]) => {
      if (cancelled) return;
      setVolumes(v);
      setCharacters(c);
      setForeshadows(f);
      setLinkedIds(new Set(linked.map((l) => l.id)));
      setStyleBinding(binding);
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, assetVersion]);

  const totalWords = chapters.reduce((s, c) => s + (c.wordCount || 0), 0);
  const statusCount = chapters.reduce((acc, c) => {
    acc[c.status] = (acc[c.status] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  function openTitleEdit() {
    setDraftTitle(project?.name ?? '');
    setEditingTitle(true);
  }

  async function handleSaveTitle() {
    const trimmed = draftTitle.trim();
    if (!trimmed || savingTitle) return;
    setSavingTitle(true);
    try {
      await updateProject(projectId, { name: trimmed });
      await hydrateWorkspace(projectId);
      setEditingTitle(false);
      show('已更新书名，后续 AI 对话将自动沿用', { type: 'success' });
    } catch (e) {
      show('保存书名失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' });
    } finally {
      setSavingTitle(false);
    }
  }

  function openStep1Edit() {
    setS1Name(project?.name ?? '');
    setS1Genre(project?.genre ?? '');
    setS1Core(project?.storyCore ?? '');
    setEditingStep1(true);
  }

  async function handleSaveStep1() {
    if (savingStep1) return;
    setSavingStep1(true);
    try {
      await updateProject(projectId, {
        name: s1Name.trim() || project?.name,
        genre: s1Genre.trim(),
        storyCore: s1Core.trim()
      });
      await hydrateWorkspace(projectId);
      setEditingStep1(false);
      show('已保存，下一轮 AI 对话将自动沿用此修改', { type: 'success' });
    } catch (e) {
      show('保存失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' });
    } finally {
      setSavingStep1(false);
    }
  }

  function openStep2Edit() {
    setS2Content(primaryWb?.content ?? worldbuildingText);
    setEditingStep2(true);
  }

  async function handleSaveStep2() {
    if (savingStep2) return;
    setSavingStep2(true);
    try {
      if (primaryWb) {
        await updateStoryAsset(projectId, primaryWb.id, { content: s2Content.trim() });
      } else if (s2Content.trim()) {
        await createStoryAsset(projectId, {
          type: 'worldbuilding',
          title: '世界观规则',
          content: s2Content.trim()
        });
      }
      await hydrateWorkspace(projectId);
      setEditingStep2(false);
      show('已保存，下一轮 AI 对话将自动沿用此修改', { type: 'success' });
    } catch (e) {
      show('保存失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' });
    } finally {
      setSavingStep2(false);
    }
  }

  async function handleToggleLink(libId: string) {
    if (!projectId || busyLib) return;
    const isLinked = linkedIds.has(libId);
    setBusyLib(libId);
    try {
      await toggleLibraryAssociation(projectId, libId, !isLinked);
      setLinkedIds((prev) => {
        const next = new Set(prev);
        if (isLinked) next.delete(libId);
        else next.add(libId);
        return next;
      });
      if (isLinked && activeIds.has(libId)) {
        setMaterialLibraries(context.activeMaterialLibraryIds.filter((id) => id !== libId));
      }
      show(isLinked ? '已取消关联' : '已关联到本书', { type: 'success' });
    } catch (e) {
      show('关联切换失败：' + (e instanceof Error ? e.message : String(e)), { type: 'error' });
    } finally {
      setBusyLib(null);
    }
  }

  async function handleImportLink() {
    if (!importId || busyLib) return;
    await handleToggleLink(importId);
    setImportId(null);
  }

  function handleToggleActive(libId: string) {
    if (busyLib) return;
    if (!linkedIds.has(libId)) {
      show('请先关联该素材库', { type: 'warning' });
      return;
    }
    const isActive = activeIds.has(libId);
    const next = isActive
      ? context.activeMaterialLibraryIds.filter((id) => id !== libId)
      : Array.from(new Set([...context.activeMaterialLibraryIds, libId]));
    setMaterialLibraries(next);
    show(isActive ? '已暂停用于装配' : '已启用用于装配', { type: 'success' });
  }

  const linkedLibs: MaterialLibrarySummary[] = libraries.filter((l) => linkedIds.has(l.id));
  const unlinkedLibs: MaterialLibrarySummary[] = libraries.filter((l) => !linkedIds.has(l.id));

  const steps = [
    { key: 's1', num: '1', label: '定名与故事核', done: step1Done, onClick: openStep1Edit },
    { key: 's2', num: '2', label: '世界观规则', done: step2Done, onClick: openStep2Edit },
    {
      key: 's3',
      num: '3',
      label: '核心角色',
      done: step3Done,
      onClick: () =>
        step3Done
          ? onJumpAssets()
          : sendPromptToAgent('结合目前已确认的书名、故事核和世界观规则，帮我构思 2 个核心主角方向，我拍板后立即落盘。', true)
    },
    {
      key: 's4',
      num: '4',
      label: '卷纲与章纲',
      done: step4Done,
      onClick: () =>
        step4Done
          ? navigateCanvas({ panel: 'editor', workbenchTab: 'bookOutline' })
          : sendPromptToAgent('基于目前已确认的设定和角色，帮我规划第一卷主线和黄金三章细纲骨架。', true)
    },
    {
      key: 's5',
      num: '5',
      label: '正文连载',
      done: step5Done,
      onClick: () => navigateCanvas({ panel: 'editor', workbenchTab: 'body' })
    }
  ];
  const nextPendingIndex = steps.findIndex((s) => !s.done);

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto max-w-[820px] space-y-6 px-6 py-8">
        {/* 书籍题头（支持直接点改书名） */}
        <section className="space-y-3">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <div className="text-[11px] font-medium tracking-[0.14em] text-[#8C857B]">作品概览 · 创作蓝图</div>
              {editingTitle ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <input
                    autoFocus
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSaveTitle();
                      if (e.key === 'Escape') setEditingTitle(false);
                    }}
                    className="min-w-[200px] max-w-md flex-1 rounded-xl border border-[#C25934]/60 bg-white px-3 py-1.5 text-[22px] font-semibold tracking-tight text-[#1C1917] outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveTitle()}
                    disabled={savingTitle || !draftTitle.trim()}
                    className="inline-flex items-center gap-1 rounded-xl bg-[#1C1917] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
                  >
                    {savingTitle ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}保存
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingTitle(false)}
                    className="rounded-xl border border-[#E8E3D9] bg-white px-2.5 py-1.5 text-xs text-[#57534E]"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <div className="mt-1 flex items-center gap-2">
                  <h1 className="truncate text-[28px] font-semibold tracking-tight text-[#1C1917]">
                    《{project?.name ?? '加载中'}》
                  </h1>
                  {project && (
                    <button
                      type="button"
                      onClick={openTitleEdit}
                      title="修改书名（后续对话自动同步）"
                      className="shrink-0 rounded-lg p-1.5 text-[#A8A29E] transition hover:bg-[#EFECE5] hover:text-[#1C1917]"
                    >
                      <Pencil size={14} />
                    </button>
                  )}
                </div>
              )}

              <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-[#57534E]">
                <span>{project?.genre || '未设定题材'}</span>
                {project?.state && (
                  <>
                    <span className="text-[#D6CFC2]">·</span>
                    <span className="rounded-full bg-[#F4F1EA] px-2.5 py-0.5 text-[11px] text-[#57534E]">{project.state}</span>
                  </>
                )}
                {styleBinding?.profile && (
                  <button
                    type="button"
                    onClick={onJumpMaterials}
                    title="查看或切换本书绑定的风格包"
                    className="inline-flex items-center gap-1 rounded-full border border-[#EED2C3] bg-[#FAF0EA] px-2.5 py-0.5 text-[11px] font-medium text-[#C25934] transition hover:bg-[#F3DFD3]"
                  >
                    <Sparkles size={10} />风格：{styleBinding.profile.name}
                  </button>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={onJumpAssets}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[#E8E3D9] bg-white px-3 py-1.5 text-xs font-medium text-[#1C1917] shadow-[0_1px_2px_rgba(28,25,23,0.03)] transition hover:bg-[#F7F5F0]"
            >
              <Layers size={13} className="text-[#C25934]" />管理设定
            </button>
          </div>
        </section>

        {/* 五步触发式创作进度条 */}
        <section className="rounded-2xl border border-[#E8E3D9] bg-white p-4 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="text-[12.5px] font-semibold text-[#1C1917]">五步触发式创作进度</div>
            <div className="text-[11px] text-[#8C857B]">问答敲定即落盘 · 右侧随时改，下轮对话自动沿用</div>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {steps.map((s, idx) => {
              const isNext = !s.done && idx === nextPendingIndex;
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={s.onClick}
                  className={[
                    'flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-xs transition',
                    s.done
                      ? 'border-[#CBEAD9] bg-[#ECF7F1] text-[#1E5B3E] hover:bg-[#E1F3E8]'
                      : isNext
                        ? 'border-[#EED2C3] bg-[#FAF0EA] text-[#C25934] hover:bg-[#F5E4DA]'
                        : 'border-[#E8E3D9] bg-[#FBF9F5] text-[#78716C] hover:border-[#D6CFC2] hover:text-[#1C1917]'
                  ].join(' ')}
                >
                  <span
                    className={[
                      'grid size-5 shrink-0 place-items-center rounded-full text-[10px] font-semibold',
                      s.done
                        ? 'bg-[#2F7D57] text-white'
                        : isNext
                          ? 'bg-[#C25934] text-white'
                          : 'bg-[#E8E3D9] text-[#57534E]'
                    ].join(' ')}
                  >
                    {s.done ? <Check size={11} /> : s.num}
                  </span>
                  <span className="truncate font-medium">{s.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* 已确认细节卡片（支持原位编辑并同步给后续 AI 问答） */}
        <div className="space-y-4">
          {/* Step 1: 书名、题材与故事核 */}
          <section className="rounded-2xl border border-[#E8E3D9] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <StepBadge num="1" done={step1Done} />
                <h2 className="text-[14px] font-semibold text-[#1C1917]">定名、题材与故事核</h2>
                <StatusTag done={step1Done} />
              </div>
              {!editingStep1 && (
                <button
                  type="button"
                  onClick={openStep1Edit}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[#57534E] transition hover:bg-[#F4F1EA] hover:text-[#1C1917]"
                >
                  <Pencil size={11} />编辑
                </button>
              )}
            </div>

            {editingStep1 ? (
              <div className="mt-4 space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="block text-[11px] font-medium text-[#57534E]">书名</span>
                    <input
                      value={s1Name}
                      onChange={(e) => setS1Name(e.target.value)}
                      className="w-full rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-sm text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="block text-[11px] font-medium text-[#57534E]">题材</span>
                    <input
                      value={s1Genre}
                      onChange={(e) => setS1Genre(e.target.value)}
                      placeholder="例如：都市悬疑 / 赛博修仙"
                      className="w-full rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-sm text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
                    />
                  </label>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {GENRE_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setS1Genre(s1Genre === preset ? '' : preset)}
                      className={[
                        'rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition',
                        s1Genre === preset
                          ? 'border-[#EED2C3] bg-[#FAF0EA] text-[#C25934]'
                          : 'border-[#E8E3D9] bg-[#FBF9F5] text-[#57534E] hover:text-[#1C1917]'
                      ].join(' ')}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <label className="block space-y-1">
                  <span className="block text-[11px] font-medium text-[#57534E]">一句话故事核</span>
                  <textarea
                    value={s1Core}
                    onChange={(e) => setS1Core(e.target.value)}
                    rows={3}
                    placeholder="核心反差 + 主角困境 + 读者期待感…"
                    className="w-full resize-y rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] p-3 text-sm leading-6 text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
                  />
                </label>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingStep1(false)}
                    className="rounded-xl border border-[#E8E3D9] bg-white px-3 py-1.5 text-xs text-[#57534E] hover:bg-[#F7F5F0]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveStep1()}
                    disabled={savingStep1}
                    className="inline-flex items-center gap-1 rounded-xl bg-[#1C1917] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-40"
                  >
                    {savingStep1 ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}保存并同步给 AI
                  </button>
                </div>
              </div>
            ) : step1Done ? (
              <div className="mt-3 space-y-2.5 text-[13.5px]">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-[#57534E]">
                  <span>书名：<strong className="font-semibold text-[#1C1917]">《{project?.name}》</strong></span>
                  <span>题材：<strong className="font-semibold text-[#1C1917]">{project?.genre || '未定'}</strong></span>
                </div>
                {project?.storyCore && (
                  <blockquote className="rounded-r-xl border-l-[3px] border-[#C25934] bg-[#FAF8F4] px-4 py-2.5 leading-7 text-[#44403C]">
                    {project.storyCore}
                  </blockquote>
                )}
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[#DDD6C9] bg-[#FBF9F5] p-3.5">
                <span className="text-xs text-[#78716C]">尚未敲定题材与一句话故事核。</span>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => sendPromptToAgent('先聊 3 个有网感、反差强的故事核点子和备选书名，我拍板后立即同步落盘。', true)}
                    className="inline-flex items-center gap-1 rounded-xl bg-[#1C1917] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#292524]"
                  >
                    <Sparkles size={12} />和 AI 聊定名与故事核
                  </button>
                  <button
                    type="button"
                    onClick={openStep1Edit}
                    className="rounded-xl border border-[#E8E3D9] bg-white px-3 py-1.5 text-xs font-medium text-[#57534E] hover:text-[#1C1917]"
                  >
                    手动填写
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Step 2: 世界观与核心规则 */}
          <section className="rounded-2xl border border-[#E8E3D9] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <StepBadge num="2" done={step2Done} />
                <h2 className="text-[14px] font-semibold text-[#1C1917]">世界观与核心规则</h2>
                <StatusTag done={step2Done} />
              </div>
              {!editingStep2 && (
                <button
                  type="button"
                  onClick={openStep2Edit}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[#57534E] transition hover:bg-[#F4F1EA] hover:text-[#1C1917]"
                >
                  <Pencil size={11} />{step2Done ? '编辑' : '填写'}
                </button>
              )}
            </div>

            {editingStep2 ? (
              <div className="mt-3 space-y-3">
                <textarea
                  autoFocus
                  value={s2Content}
                  onChange={(e) => setS2Content(e.target.value)}
                  rows={4}
                  placeholder="写清世界运转的核心规则、力量体系边界或主角付出的代价…"
                  className="w-full resize-y rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] p-3 text-sm leading-6 text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
                />
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingStep2(false)}
                    className="rounded-xl border border-[#E8E3D9] bg-white px-3 py-1.5 text-xs text-[#57534E] hover:bg-[#F7F5F0]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveStep2()}
                    disabled={savingStep2}
                    className="inline-flex items-center gap-1 rounded-xl bg-[#1C1917] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-40"
                  >
                    {savingStep2 ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}保存并同步给 AI
                  </button>
                </div>
              </div>
            ) : step2Done ? (
              <div className="mt-3 flex items-start gap-2.5 rounded-xl bg-[#FAF8F4] px-4 py-3 text-[13.5px] leading-7 text-[#44403C]">
                <Globe2 size={15} className="mt-1.5 shrink-0 text-[#C25934]" />
                <p className="whitespace-pre-wrap">{worldbuildingText}</p>
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[#DDD6C9] bg-[#FBF9F5] p-3.5">
                <span className="text-xs text-[#78716C]">还没定下关键规则与代价限制。</span>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => sendPromptToAgent('结合当前故事核，帮我设计 2–3 条最抓人的世界观核心规则与代价限制，确认后立即落盘。', true)}
                    className="inline-flex items-center gap-1 rounded-xl border border-[#E8E3D9] bg-white px-3 py-1.5 text-xs font-medium text-[#1C1917] hover:bg-[#F7F5F0]"
                  >
                    <Globe2 size={12} className="text-[#C25934]" />和 AI 聊世界观规则
                  </button>
                  <button
                    type="button"
                    onClick={openStep2Edit}
                    className="rounded-xl border border-[#E8E3D9] bg-white px-3 py-1.5 text-xs font-medium text-[#57534E] hover:text-[#1C1917]"
                  >
                    手动填写
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Step 3: 核心角色 */}
          <section className="rounded-2xl border border-[#E8E3D9] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <StepBadge num="3" done={step3Done} />
                <h2 className="text-[14px] font-semibold text-[#1C1917]">核心角色</h2>
                <StatusTag done={step3Done} extra={step3Done ? `${characters.length} 人` : undefined} />
              </div>
              <button
                type="button"
                onClick={() => sendPromptToAgent('基于目前已确认的书名、故事核和世界观规则，帮我再构思一位与主角形成张力的新角色。', true)}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[#C25934] transition hover:bg-[#FAF0EA]"
              >
                <Users size={11} />和 AI 共创角色
              </button>
            </div>

            {step3Done ? (
              <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                {characters.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => navigateCanvas({ panel: 'assets', selection: { kind: 'character', id: ch.id } })}
                    className="group rounded-xl border border-[#E8E3D9] bg-[#FBF9F5] p-3 text-left transition hover:border-[#C25934]/45 hover:bg-white"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13.5px] font-semibold text-[#1C1917]">{ch.name}</span>
                      <span className="shrink-0 rounded-full bg-[#EFECE5] px-2 py-0.5 text-[10px] font-medium text-[#57534E]">
                        {ROLE_LABEL[ch.storyRole || ''] || ch.storyRole || '角色'}
                      </span>
                    </div>
                    {(ch.primaryFunction || ch.externalGoal) && (
                      <p className="mt-1 line-clamp-2 text-xs leading-5 text-[#57534E]">
                        {ch.primaryFunction || ch.externalGoal}
                      </p>
                    )}
                  </button>
                ))}
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[#DDD6C9] bg-[#FBF9F5] p-3.5">
                <span className="text-xs text-[#78716C]">点击左侧或按钮与 AI 搭档先立核心主角。</span>
                <button
                  type="button"
                  onClick={() => sendPromptToAgent('结合目前已确认的设定，先帮我构思 2 个不同味道的主角人设反差和眼下困境，我选定后再落盘。', true)}
                  className="inline-flex items-center gap-1 rounded-xl border border-[#E8E3D9] bg-white px-3 py-1.5 text-xs font-medium text-[#1C1917] hover:bg-[#F7F5F0]"
                >
                  <Users size={12} className="text-[#C25934]" />先聊核心主角
                </button>
              </div>
            )}
          </section>

          {/* Step 4 & 5: 卷纲章纲与正文连载 */}
          <section className="rounded-2xl border border-[#E8E3D9] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <StepBadge num="4·5" done={step5Done || step4Done} />
                <h2 className="text-[14px] font-semibold text-[#1C1917]">卷纲章纲与正文进度</h2>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => sendPromptToAgent('基于目前已确认的设定，帮我排一份黄金三章细纲骨架。', true)}
                  className="rounded-lg border border-[#E8E3D9] bg-[#FBF9F5] px-2.5 py-1 text-[11px] font-medium text-[#57534E] hover:bg-[#F0ECE4] hover:text-[#1C1917]"
                >
                  排黄金三章
                </button>
                <button
                  type="button"
                  onClick={() => sendPromptToAgent('基于现有想法，先试写一段约 600 字的开篇冲突场景让我看看文风和节奏。', true)}
                  className="rounded-lg bg-[#1C1917] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#292524]"
                >
                  试写开篇一场戏
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <StatCard icon={FileText} label="章节" value={chapters.length} sub={`${totalWords.toLocaleString('zh-CN')} 字`} onClick={() => navigateCanvas({ panel: 'editor', workbenchTab: 'body' })} />
              <StatCard icon={Layers} label="分卷" value={volumes.length} sub="卷纲结构" onClick={() => navigateCanvas({ panel: 'assets' })} />
              <StatCard icon={Users} label="角色" value={characters.length} sub="人物卡片" onClick={() => navigateCanvas({ panel: 'assets' })} />
              <StatCard icon={ScrollText} label="伏笔" value={foreshadows.length} sub="线索追踪" onClick={() => navigateCanvas({ panel: 'assets' })} />
            </div>

            {chapters.length > 0 && !loading && (
              <div className="mt-3 flex flex-wrap gap-2">
                {(['draft', 'reviewing', 'revised', 'locked'] as const).map((s) => (
                  <div key={s} className="inline-flex items-center gap-2 rounded-full border border-[#E8E3D9] bg-[#FBF9F5] px-3 py-1 text-xs">
                    <span className="text-[#57534E]">{statusLabel(s)}</span>
                    <span className="font-semibold text-[#1C1917]">{statusCount[s] || 0}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* 创作便签 / 风格备忘（长期记忆） */}
        {noteAssets.length > 0 && (
          <section className="rounded-2xl border border-[#EED9A8] bg-[#FEFBF3] p-5">
            <div className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-[#92400E]">
              <StickyNote size={14} className="text-[#B45309]" />
              <span>创作便签 / 风格备忘</span>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {noteAssets.map((note) => (
                <button
                  key={note.id}
                  type="button"
                  onClick={() => navigateCanvas({ panel: 'assets', selection: { kind: 'note', id: note.id } })}
                  className="rounded-xl border border-[#EFE3C4] bg-white p-3 text-left transition hover:border-[#D97706]/50"
                >
                  <div className="truncate text-[13px] font-medium text-[#1C1917]">{note.title}</div>
                  {note.content && (
                    <div className="mt-1 line-clamp-2 text-[12px] leading-5 text-[#57534E]">{note.content}</div>
                  )}
                </button>
              ))}
            </div>
          </section>
        )}

        {/* 关联素材库 */}
        <section className="rounded-2xl border border-[#E8E3D9] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
          {isSprout && !libsExpanded && linkedLibs.length === 0 ? (
            <button
              type="button"
              onClick={() => setLibsExpanded(true)}
              className="flex w-full items-center justify-between text-left text-[13px] text-[#57534E] transition hover:text-[#1C1917]"
            >
              <span className="inline-flex items-center gap-1.5">
                <ChevronRight size={14} className="text-[#8C857B]" />
                参考素材库（可选，写作润色阶段再挂载也行 · {libraries.length} 本可用）
              </span>
              <span className="text-xs font-medium text-[#C25934]">展开</span>
            </button>
          ) : (
            <>
              <div className="mb-1 flex items-center justify-between">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-[#1C1917]">
                  {isSprout && (
                    <button
                      type="button"
                      onClick={() => setLibsExpanded(false)}
                      className="text-[#8C857B] hover:text-[#1C1917]"
                      title="收起"
                    >
                      <ChevronDown size={14} />
                    </button>
                  )}
                  <span>关联素材库</span>
                </div>
                <div className="text-xs text-[#8C857B]">已关联 {linkedLibs.length} · 启用 {activeIds.size}</div>
              </div>
              <p className="mb-3 text-xs text-[#8C857B]">关联后可供 AI 搭档检索描写参考，用于润色与去 AI 味。</p>

              {linkedLibs.length ? (
                <div className="mb-3 grid gap-2.5 sm:grid-cols-2">
                  {linkedLibs.map((lib) => {
                    const active = activeIds.has(lib.id);
                    return (
                      <div key={lib.id} className="flex items-center justify-between gap-3 rounded-xl border border-[#E8E3D9] bg-[#FBF9F5] px-3.5 py-2.5">
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-medium text-[#1C1917]">{lib.name}</div>
                          <div className="text-[11px] text-[#8C857B]">{lib.itemCount.toLocaleString('zh-CN')} 条</div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleToggleActive(lib.id)}
                            disabled={!!busyLib}
                            className={[
                              'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition',
                              active
                                ? 'border-[#CBEAD9] bg-[#ECF7F1] text-[#2F7D57]'
                                : 'border-[#DDD6C9] bg-white text-[#57534E] hover:text-[#1C1917]'
                            ].join(' ')}
                          >
                            <Zap size={10} />
                            {active ? '已启用' : '启用'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleLink(lib.id)}
                            disabled={!!busyLib}
                            title="取消关联"
                            className="rounded p-1 text-[#8C857B] transition hover:bg-[#FDF2F4] hover:text-[#C0394D] disabled:opacity-40"
                          >
                            {busyLib === lib.id ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="mb-3 rounded-xl border border-dashed border-[#DDD6C9] p-3.5 text-xs text-[#8C857B]">
                  本书尚未关联素材库。
                </div>
              )}

              {unlinkedLibs.length ? (
                <div className="flex items-center gap-2">
                  <select
                    value={importId ?? ''}
                    onChange={(e) => setImportId(e.target.value || null)}
                    className="min-w-0 flex-1 rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-1.5 text-[13px] text-[#1C1917] outline-none focus:border-[#C25934]/60"
                  >
                    <option value="">选择已有素材库关联到本书…（{unlinkedLibs.length} 本可用）</option>
                    {unlinkedLibs.map((lib) => (
                      <option key={lib.id} value={lib.id}>{lib.name}（{lib.itemCount.toLocaleString('zh-CN')} 条）</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleImportLink}
                    disabled={!importId || !!busyLib}
                    className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#1C1917] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#292524] disabled:opacity-40"
                  >
                    {busyLib === importId && importId ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
                    关联
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={onJumpMaterials}
                  className="text-xs font-medium text-[#C25934] hover:underline"
                >
                  前往素材库导入更多参考书 →
                </button>
              )}
            </>
          )}
        </section>

        {/* 最近活动 */}
        {runs.length > 0 && !isSprout && (
          <section className="rounded-2xl border border-[#E8E3D9] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
            <div className="mb-3 text-[13px] font-semibold text-[#1C1917]">最近动态</div>
            <div className="space-y-2">
              {runs.slice(0, 5).map((r) => (
                <div key={r.id} className="flex items-center gap-2 text-xs">
                  <Sparkles size={12} className="shrink-0 text-[#C25934]/70" />
                  <span className="truncate text-[#44403C]">{r.resultSummary || r.goal || r.kind}</span>
                  <span className="ml-auto shrink-0 text-[#A8A29E]">{r.updatedAt}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function StepBadge({ num, done }: { num: string; done: boolean }) {
  return (
    <span
      className={[
        'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[10px] font-semibold',
        done ? 'bg-[#2F7D57] text-white' : 'bg-[#EFECE5] text-[#57534E]'
      ].join(' ')}
    >
      {done ? <Check size={11} /> : num}
    </span>
  );
}

function StatusTag({ done, extra }: { done: boolean; extra?: string }) {
  return (
    <span
      className={[
        'rounded-full px-2 py-0.5 text-[10.5px] font-medium',
        done ? 'bg-[#ECF7F1] text-[#1E5B3E]' : 'bg-[#F4F1EA] text-[#8C857B]'
      ].join(' ')}
    >
      {done ? (extra ? `已确认 · ${extra}` : '已确认') : '待定'}
    </span>
  );
}

function StatCard({ icon: Icon, label, value, sub, onClick }: { icon: typeof FileText; label: string; value: number; sub: string; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-xl border border-[#E8E3D9] bg-[#FBF9F5] p-3.5 text-left transition hover:border-[#D6CFC2] hover:bg-white"
    >
      <div className="flex items-center gap-1.5 text-[#8C857B]">
        <Icon size={13} className="text-[#C25934]" />
        <span className="text-[11px] font-medium">{label}</span>
      </div>
      <div className="mt-1 text-xl font-semibold tracking-tight text-[#1C1917]">{value}</div>
      <div className="text-[11px] text-[#8C857B]">{sub}</div>
    </button>
  );
}

function statusLabel(s: string) {
  return ({ draft: '草稿', reviewing: '审阅中', revised: '已修订', locked: '已锁定' } as Record<string, string>)[s] ?? s;
}
