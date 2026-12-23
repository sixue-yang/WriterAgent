'use client';

import { ChangeEvent, useEffect, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Database,
  FileJson,
  FileText,
  FolderInput,
  Link2,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import {
  bindProjectStyle,
  deleteMaterialLibrary,
  deleteStyleProfile,
  extractStyleProfile,
  extractStyleUpload,
  getMaterialLibraries,
  getProjectStyleBinding,
  getStyleProfile,
  importMaterialFile,
  importMaterialText,
  importMaterialUpload,
  listLibrarySamples,
  listProjectMaterialLibraries,
  listStyleProfiles,
  searchMaterials,
  toggleLibraryAssociation,
  unbindProjectStyle,
  type MaterialLibraryResponse,
  type MaterialSample,
  type MaterialSearchResponse,
  type ParagraphDiagnosis,
  type StyleProfileDetail,
  type StyleProfileSummary
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import type { MaterialLibrarySummary } from '@/types/workspace';
import { useToast } from '@/components/ui/toast';
import { useConfirmDanger } from '@/components/ui/confirm-dialog';

const LAST_MATERIAL_PATH_KEY = 'writer-agent:last-material-path';

type BoardView = 'styles' | 'corpus';
type ImportTab = 'upload' | 'text' | 'path';
type StyleExtractTab = 'paste' | 'file';

function toSummary(library: MaterialLibraryResponse, projectId: string): MaterialLibrarySummary {
  return {
    id: library.id,
    projectId,
    name: library.name,
    itemCount: library.itemCount,
    state: 'ready'
  };
}

const sampleDiagnosis: ParagraphDiagnosis = {
  paragraphId: 'material-board-sample',
  scene: '素材库试检索',
  function: '验证素材库是否可被检索',
  emotion: '紧张',
  pacing: '中速',
  problems: ['AI味重', '场景空', '节奏平'],
  needCategories: ['动作描写', '心理描写', '环境烘托', '转折铺垫'],
  needTypes: ['word', 'sentence', 'paragraph-template'],
  materialQuery: '紧张 震惊 压迫 转折 动作 心理 环境',
  rewriteGoal: '验证素材库能否召回可借鉴的词汇、句式和技巧'
};

/** 暖白纸感「风格包 & 语料库」双视图管理页。 */
export function MaterialImportClient() {
  const {
    context,
    workspace,
    availableMaterialLibraries,
    hydrateWorkspace,
    setActivePanel,
    setMaterialLibraries,
    setMaterialLibrarySummaries,
    upsertMaterialLibrary
  } = useWorkspaceStore();
  const { show } = useToast();
  const confirmDanger = useConfirmDanger();

  const [boardView, setBoardView] = useState<BoardView>('styles');
  const [error, setError] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  // ── 风格包状态 ──
  const [profiles, setProfiles] = useState<StyleProfileSummary[]>([]);
  const [boundProfileId, setBoundProfileId] = useState<string | null>(null);
  const [extractOpen, setExtractOpen] = useState(false);
  const [extractTab, setExtractTab] = useState<StyleExtractTab>('paste');
  const [styleName, setStyleName] = useState('');
  const [sourceWork, setSourceWork] = useState('');
  const [sampleText, setSampleText] = useState('');
  const [expandedProfile, setExpandedProfile] = useState<StyleProfileDetail | null>(null);
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);

  // ── 语料库状态 ──
  const [filePath, setFilePath] = useState(() => {
    if (typeof window === 'undefined') return '';
    return window.localStorage.getItem(LAST_MATERIAL_PATH_KEY) ?? '';
  });
  const [importOpen, setImportOpen] = useState(false);
  const [importTab, setImportTab] = useState<ImportTab>('upload');
  const [textFileName, setTextFileName] = useState('灵感语料.txt');
  const [textLibraryName, setTextLibraryName] = useState('');
  const [textContent, setTextContent] = useState('');
  const [linkedIds, setLinkedIds] = useState<Set<string>>(new Set());
  const [browseLibraryId, setBrowseLibraryId] = useState<string | null>(null);
  const [browseSamples, setBrowseSamples] = useState<MaterialSample[]>([]);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [searchResult, setSearchResult] = useState<MaterialSearchResponse | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);

  const activeProjectId = workspace?.project.id ?? context.projectId;

  async function refreshStyles() {
    const [list, binding] = await Promise.all([
      listStyleProfiles().catch(() => [] as StyleProfileSummary[]),
      activeProjectId ? getProjectStyleBinding(activeProjectId).catch(() => null) : Promise.resolve(null)
    ]);
    setProfiles(list);
    setBoundProfileId(binding?.profileId ?? null);
    if (list.length === 0) setExtractOpen(true);
  }

  async function refreshLibraries() {
    const libraries = await getMaterialLibraries();
    const summaries = libraries.map((library) => toSummary(library, activeProjectId || 'global'));
    setMaterialLibrarySummaries(summaries);
    if (summaries.length === 0) setImportOpen(true);
    if (!activeProjectId) {
      setLinkedIds(new Set());
      return;
    }
    try {
      const linked = await listProjectMaterialLibraries(activeProjectId);
      setLinkedIds(new Set(linked.map((item) => item.id)));
    } catch {
      /* 容忍旧数据 */
    }
  }

  useEffect(() => {
    setActivePanel('materials');
    void Promise.all([refreshStyles(), refreshLibraries()]).catch((caught) => {
      setError(caught instanceof Error ? caught.message : String(caught));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId]);

  // ── 风格包操作 ──
  async function handleExtractPaste() {
    if (sampleText.trim().length < 80) {
      show('样章内容至少需要约 80 字，越完整节奏越准确', { type: 'warning' });
      return;
    }
    setIsBusy(true);
    setError('');
    try {
      const created = await extractStyleProfile({
        projectId: activeProjectId || undefined,
        name: styleName.trim() || sourceWork.trim() || '自定义风格包',
        sourceWork: sourceWork.trim(),
        sampleText: sampleText.trim(),
        bindToProject: Boolean(activeProjectId),
        useLlm: true
      });
      setStyleName('');
      setSourceWork('');
      setSampleText('');
      setExtractOpen(false);
      await refreshStyles();
      setExpandedProfile(created);
      show(
        activeProjectId
          ? `已提取并绑定风格「${created.name}」（${created.exemplarCount} 段微场景范例）`
          : `已提取风格「${created.name}」（${created.exemplarCount} 段微场景范例）`,
        { type: 'success' }
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      show('提取风格包失败', { type: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  async function handleExtractFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setIsBusy(true);
    setError('');
    try {
      const created = await extractStyleUpload(file, {
        name: styleName.trim() || undefined,
        sourceWork: sourceWork.trim() || undefined,
        projectId: activeProjectId || undefined,
        bindToProject: Boolean(activeProjectId)
      });
      setStyleName('');
      setSourceWork('');
      setExtractOpen(false);
      await refreshStyles();
      setExpandedProfile(created);
      show(activeProjectId ? `已从文件提取并绑定「${created.name}」` : `已从文件提取「${created.name}」`, { type: 'success' });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      show('文件提取失败', { type: 'error' });
    } finally {
      setIsBusy(false);
      event.target.value = '';
    }
  }

  async function handleToggleBindStyle(profile: StyleProfileSummary) {
    if (!activeProjectId) {
      show('请先在书架创建或选择一本小说后再绑定', { type: 'warning' });
      return;
    }
    setIsBusy(true);
    setError('');
    try {
      if (boundProfileId === profile.id) {
        await unbindProjectStyle(activeProjectId);
        setBoundProfileId(null);
        show(`已取消绑定「${profile.name}」`, { type: 'info' });
      } else {
        await bindProjectStyle(activeProjectId, profile.id);
        setBoundProfileId(profile.id);
        show(`已设为本书风格：「${profile.name}」（写前将自动植入）`, { type: 'success' });
      }
    } catch (caught) {
      show(caught instanceof Error ? caught.message : '操作失败', { type: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  async function handleToggleProfileDetail(profileId: string) {
    if (expandedProfile?.id === profileId) {
      setExpandedProfile(null);
      return;
    }
    setDetailLoadingId(profileId);
    try {
      setExpandedProfile(await getStyleProfile(profileId, 16));
    } catch (caught) {
      show(caught instanceof Error ? caught.message : '加载详情失败', { type: 'error' });
    } finally {
      setDetailLoadingId(null);
    }
  }

  async function handleDeleteStyle(profile: StyleProfileSummary) {
    const ok = await confirmDanger(`删除风格包「${profile.name}」？`, '删除后将解除所有小说的绑定，无法撤销。');
    if (!ok) return;
    setIsBusy(true);
    try {
      await deleteStyleProfile(profile.id);
      if (expandedProfile?.id === profile.id) setExpandedProfile(null);
      await refreshStyles();
      show(`已删除「${profile.name}」`, { type: 'success' });
    } catch (caught) {
      show(caught instanceof Error ? caught.message : '删除失败', { type: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  // ── 语料库操作 ──
  async function handleFileUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setIsBusy(true);
    setError('');
    try {
      const targetPid = activeProjectId || 'global';
      const library = await importMaterialUpload(file, targetPid);
      upsertMaterialLibrary(toSummary(library, targetPid), Boolean(activeProjectId));
      if (activeProjectId) {
        setLinkedIds((prev) => new Set(prev).add(library.id));
        await hydrateWorkspace(activeProjectId);
      }
      setImportOpen(false);
      show(`已导入「${library.name}」（${library.itemCount.toLocaleString('zh-CN')} 条）`, { type: 'success' });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      show('上传导入失败', { type: 'error' });
    } finally {
      setIsBusy(false);
      event.target.value = '';
    }
  }

  async function handleTextImport() {
    if (!textContent.trim()) {
      show('请先粘贴文本内容', { type: 'warning' });
      return;
    }
    setIsBusy(true);
    setError('');
    try {
      const targetPid = activeProjectId || 'global';
      const library = await importMaterialText({
        projectId: targetPid,
        fileName: textFileName.trim() || '粘贴文本.txt',
        textContent,
        libraryName: textLibraryName.trim() || undefined
      });
      upsertMaterialLibrary(toSummary(library, targetPid), Boolean(activeProjectId));
      if (activeProjectId) {
        setLinkedIds((prev) => new Set(prev).add(library.id));
        await hydrateWorkspace(activeProjectId);
      }
      setTextContent('');
      setImportOpen(false);
      show(`已导入「${library.name}」（${library.itemCount.toLocaleString('zh-CN')} 条）`, { type: 'success' });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      show('文本导入失败', { type: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  async function handlePathImport() {
    if (!filePath.trim()) return;
    setIsBusy(true);
    setError('');
    try {
      const targetPid = activeProjectId || 'global';
      const library = await importMaterialFile(filePath.trim(), targetPid);
      upsertMaterialLibrary(toSummary(library, targetPid), Boolean(activeProjectId));
      if (activeProjectId) {
        setLinkedIds((prev) => new Set(prev).add(library.id));
      }
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(LAST_MATERIAL_PATH_KEY, filePath.trim());
      }
      if (activeProjectId) {
        await hydrateWorkspace(activeProjectId);
      }
      setImportOpen(false);
      show(`已导入「${library.name}」（${library.itemCount.toLocaleString('zh-CN')} 条）`, { type: 'success' });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      show('路径导入失败', { type: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  async function handleToggleLinkAndActive(library: MaterialLibrarySummary) {
    if (!activeProjectId) {
      show('请先在书架创建或选择一本小说后再绑定', { type: 'warning' });
      return;
    }
    const isLinked = linkedIds.has(library.id);
    const isActive = context.activeMaterialLibraryIds.includes(library.id);
    const shouldEnable = !(isLinked && isActive);
    setIsBusy(true);
    setError('');
    try {
      if (shouldEnable && !isLinked) {
        await toggleLibraryAssociation(activeProjectId, library.id, true);
        setLinkedIds((prev) => new Set(prev).add(library.id));
      } else if (!shouldEnable && isLinked) {
        await toggleLibraryAssociation(activeProjectId, library.id, false);
        setLinkedIds((prev) => {
          const next = new Set(prev);
          next.delete(library.id);
          return next;
        });
      }
      const nextActive = shouldEnable
        ? Array.from(new Set([...context.activeMaterialLibraryIds, library.id]))
        : context.activeMaterialLibraryIds.filter((id) => id !== library.id);
      setMaterialLibraries(nextActive);
      show(shouldEnable ? `已为本书启用「${library.name}」` : `已取消关联「${library.name}」`, { type: 'success' });
    } catch (caught) {
      show(caught instanceof Error ? caught.message : String(caught), { type: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  async function handleDeleteLibrary(library: MaterialLibrarySummary) {
    const ok = await confirmDanger(`删除素材库「${library.name}」？`, '该库所有语料将被永久移除，无法恢复。');
    if (!ok) return;
    setIsBusy(true);
    try {
      await deleteMaterialLibrary(library.id);
      setMaterialLibraries(context.activeMaterialLibraryIds.filter((id) => id !== library.id));
      setLinkedIds((prev) => {
        const next = new Set(prev);
        next.delete(library.id);
        return next;
      });
      if (browseLibraryId === library.id) setBrowseLibraryId(null);
      await refreshLibraries();
      await hydrateWorkspace(activeProjectId);
      show(`已删除「${library.name}」`, { type: 'success' });
    } catch (caught) {
      show(caught instanceof Error ? caught.message : String(caught), { type: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  async function handleBrowse(library: MaterialLibrarySummary) {
    if (browseLibraryId === library.id) {
      setBrowseLibraryId(null);
      return;
    }
    setBrowseLibraryId(library.id);
    setBrowseLoading(true);
    setBrowseSamples([]);
    try {
      setBrowseSamples(await listLibrarySamples(library.id, 40));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBrowseLoading(false);
    }
  }

  async function handleProbeSearch(libraryId?: string) {
    const ids = libraryId ? [libraryId] : context.activeMaterialLibraryIds;
    if (!ids.length) {
      show('请先为当前小说启用至少一个语料库', { type: 'warning' });
      return;
    }
    setIsBusy(true);
    setSearchOpen(true);
    setError('');
    try {
      setSearchResult(await searchMaterials(sampleDiagnosis, ids));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <div className="wa-container min-h-full bg-[#FBF9F5]">
      <div className="mx-auto max-w-[900px] space-y-6 px-6 py-8">
        {/* 顶部标题 + 双视图切换 */}
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-0.5 rounded-xl bg-[#EFECE5] p-1 text-xs">
              <button
                type="button"
                onClick={() => setBoardView('styles')}
                className={[
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-medium transition',
                  boardView === 'styles' ? 'bg-white text-[#1C1917] shadow-sm' : 'text-[#57534E] hover:text-[#1C1917]'
                ].join(' ')}
              >
                <Sparkles size={12} className={boardView === 'styles' ? 'text-[#C25934]' : ''} />
                风格包
              </button>
              <button
                type="button"
                onClick={() => setBoardView('corpus')}
                className={[
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-medium transition',
                  boardView === 'corpus' ? 'bg-white text-[#1C1917] shadow-sm' : 'text-[#57534E] hover:text-[#1C1917]'
                ].join(' ')}
              >
                <Database size={12} />
                语料库
              </button>
            </div>
            <h1 className="mt-3 text-[24px] font-semibold tracking-tight text-[#1C1917]">
              {boardView === 'styles' ? '风格包（自动植入文风）' : '语料库（局部检索）'}
            </h1>
            <p className="mt-1 text-[13px] text-[#78716C]">
              {boardView === 'styles'
                ? '从样章提取客观节奏指纹、声音宪法与微场景范例；绑定后写正文自动植入，去 AI 味更彻底。'
                : '导入参考语料或好句碎片；为当前小说启用后，润色去 AI 味时按需检索借鉴。'}
            </p>
          </div>

          {boardView === 'styles' ? (
            <button
              type="button"
              onClick={() => setExtractOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-3.5 py-2 text-xs font-medium text-white transition hover:bg-[#292524]"
            >
              {extractOpen ? <ChevronUp size={13} /> : <Plus size={13} />}
              {extractOpen ? '收起提取' : '提取作品风格'}
            </button>
          ) : (
            <div className="flex items-center gap-2">
              {availableMaterialLibraries.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleProbeSearch()}
                  disabled={isBusy || context.activeMaterialLibraryIds.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E8E3D9] bg-white px-3 py-2 text-xs font-medium text-[#57534E] transition hover:bg-[#F7F5F0] hover:text-[#1C1917] disabled:opacity-40"
                >
                  <Search size={13} />试检索
                </button>
              )}
              <button
                type="button"
                onClick={() => setImportOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-3.5 py-2 text-xs font-medium text-white transition hover:bg-[#292524]"
              >
                {importOpen ? <ChevronUp size={13} /> : <Plus size={13} />}
                {importOpen ? '收起导入' : '导入素材'}
              </button>
            </div>
          )}
        </header>

        {error && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-[#F3CFD5] bg-[#FDF2F4] px-4 py-2.5 text-xs text-[#C0394D]">
            <span>{error}</span>
            <button type="button" onClick={() => setError('')} className="rounded p-0.5 hover:bg-white/60"><X size={13} /></button>
          </div>
        )}

        {/* ══════════════ 风格包视图 ══════════════ */}
        {boardView === 'styles' && (
          <>
            {extractOpen && (
              <section className="space-y-4 rounded-2xl border border-[#E8E3D9] bg-white p-5 shadow-[0_1px_4px_rgba(28,25,23,0.04)]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="inline-flex items-center gap-0.5 rounded-lg bg-[#EFECE5] p-0.5 text-xs">
                    <ImportTabButton active={extractTab === 'paste'} icon={FileText} label="粘贴样章" onClick={() => setExtractTab('paste')} />
                    <ImportTabButton active={extractTab === 'file'} icon={Upload} label="上传 .txt / .md" onClick={() => setExtractTab('file')} />
                  </div>
                  <span className="text-[11px] text-[#8C857B]">提取后自动绑定到当前小说</span>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <input
                    value={styleName}
                    onChange={(e) => setStyleName(e.target.value)}
                    placeholder="风格包名称（如：冷峻短句悬疑）"
                    className="rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-sm text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
                  />
                  <input
                    value={sourceWork}
                    onChange={(e) => setSourceWork(e.target.value)}
                    placeholder="参考来源作品（选填，仅作标注）"
                    className="rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-sm text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
                  />
                </div>

                {extractTab === 'paste' ? (
                  <>
                    <textarea
                      value={sampleText}
                      onChange={(e) => setSampleText(e.target.value)}
                      rows={6}
                      placeholder="粘贴 1–5 章代表性原文（推荐 500–8000 字）。系统会自动计算句长/对话指纹、提炼声音宪法，并按场景切分完整微范例建立 FTS5 索引…"
                      className="w-full resize-y rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] p-3 text-sm leading-6 text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
                    />
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-[#8C857B]">当前 {sampleText.length.toLocaleString('zh-CN')} 字</span>
                      <button
                        type="button"
                        onClick={() => void handleExtractPaste()}
                        disabled={isBusy || sampleText.trim().length < 80}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-medium text-white transition hover:bg-[#292524] disabled:opacity-40"
                      >
                        {isBusy ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                        提取并设为本书风格
                      </button>
                    </div>
                  </>
                ) : (
                  <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-[#D6CFC2] bg-[#FBF9F5] px-6 py-8 text-center transition hover:border-[#C25934]/50 hover:bg-[#FAF0EA]/40">
                    <Upload size={24} className="text-[#C25934]" />
                    <span className="mt-2 text-sm font-medium text-[#1C1917]">点击上传样章文件（.txt / .md）</span>
                    <span className="mt-1 text-xs text-[#8C857B]">自动按场景切分微范例并建立中文检索索引</span>
                    <input
                      type="file"
                      accept=".txt,.md,text/plain,text/markdown"
                      onChange={handleExtractFile}
                      disabled={isBusy}
                      className="sr-only"
                    />
                  </label>
                )}
              </section>
            )}

            {profiles.length > 0 ? (
              <section className="wa-card-grid gap-4">
                {profiles.map((profile) => {
                  const isBound = boundProfileId === profile.id;
                  const fp = profile.fingerprint;
                  const isExpanded = expandedProfile?.id === profile.id;
                  return (
                    <article
                      key={profile.id}
                      className={[
                        'group rounded-2xl border bg-white p-5 shadow-[0_1px_3px_rgba(28,25,23,0.03)] transition',
                        isBound ? 'border-[#EED2C3] ring-1 ring-[#EED2C3]/60' : 'border-[#E8E3D9] hover:border-[#D6CFC2]'
                      ].join(' ')}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-[15px] font-semibold text-[#1C1917]">{profile.name}</h3>
                          {profile.sourceWork && (
                            <p className="mt-0.5 text-[11px] text-[#8C857B]">来源：《{profile.sourceWork}》</p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteStyle(profile)}
                          title="删除风格包"
                          className="rounded-lg p-1.5 text-[#A8A29E] opacity-0 transition hover:bg-[#FDF2F4] hover:text-[#C0394D] group-hover:opacity-100"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
                        <span className="rounded-full bg-[#F4F1EA] px-2.5 py-0.5 text-[#44403C]">均句 {fp.avgSentenceLen} 字</span>
                        <span className="rounded-full bg-[#F4F1EA] px-2.5 py-0.5 text-[#44403C]">短句 {Math.round(fp.shortSentenceRatio * 100)}%</span>
                        <span className="rounded-full bg-[#F4F1EA] px-2.5 py-0.5 text-[#44403C]">对话 {Math.round(fp.dialogueRatio * 100)}%</span>
                        <span className="rounded-full bg-[#FAF0EA] px-2.5 py-0.5 text-[#C25934]">{profile.exemplarCount} 段范例</span>
                      </div>

                      <p className="mt-3 line-clamp-2 text-xs leading-5 text-[#57534E]">
                        {profile.voiceConstitution.toneSummary}
                      </p>

                      <div className="mt-4 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleToggleBindStyle(profile)}
                          disabled={isBusy}
                          className={[
                            'inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition disabled:opacity-40',
                            isBound
                              ? 'border-[#EED2C3] bg-[#FAF0EA] text-[#C25934] hover:bg-[#F3DFD3]'
                              : 'border-[#E8E3D9] bg-[#FBF9F5] text-[#1C1917] hover:bg-[#F0ECE4]'
                          ].join(' ')}
                        >
                          {isBound ? <Check size={12} /> : <Sparkles size={12} />}
                          {isBound ? '本书当前风格（已启用）' : '设为本书风格'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleProfileDetail(profile.id)}
                          className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs text-[#57534E] transition hover:bg-[#F4F1EA] hover:text-[#1C1917]"
                        >
                          {detailLoadingId === profile.id ? (
                            <Loader2 size={12} className="animate-spin text-[#C25934]" />
                          ) : isExpanded ? (
                            <ChevronUp size={12} />
                          ) : (
                            <ChevronDown size={12} />
                          )}
                          {isExpanded ? '收起详情' : '查看宪法与范例'}
                        </button>
                      </div>

                      {isExpanded && expandedProfile && (
                        <div className="mt-4 space-y-3 border-t border-[#F0ECE4] pt-3.5 text-xs">
                          <div className="space-y-1.5 rounded-xl border border-[#E8E3D9] bg-[#FBF9F5] p-3">
                            <div className="font-semibold text-[#1C1917]">声音宪法</div>
                            {(expandedProfile.voiceConstitution.rhythmRules || []).map((r, i) => (
                              <div key={`r-${i}`} className="leading-5 text-[#44403C]">· {r}</div>
                            ))}
                            {(expandedProfile.voiceConstitution.emotionRules || []).map((r, i) => (
                              <div key={`e-${i}`} className="leading-5 text-[#44403C]">· {r}</div>
                            ))}
                            {(expandedProfile.voiceConstitution.forbiddenPatterns || []).length > 0 && (
                              <div className="pt-1 text-[11px] text-[#9A3412]">
                                禁用 AI 腔：{expandedProfile.voiceConstitution.forbiddenPatterns.join('；')}
                              </div>
                            )}
                          </div>

                          {(expandedProfile.exemplars || []).length > 0 && (
                            <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                              {expandedProfile.exemplars!.slice(0, 6).map((ex) => (
                                <div key={ex.id} className="rounded-xl border border-[#E8E3D9] bg-white p-2.5">
                                  <div className="mb-1 flex items-center gap-1.5 text-[10px] text-[#8C857B]">
                                    <span className="rounded bg-[#FAF0EA] px-1.5 py-0.5 font-medium text-[#C25934]">{ex.sceneType}</span>
                                    <span className="truncate">{ex.techniqueNote}</span>
                                  </div>
                                  <p className="whitespace-pre-wrap text-[12px] leading-5 text-[#1C1917]">{ex.text}</p>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </section>
            ) : (
              <div className="rounded-2xl border border-dashed border-[#D6CFC2] bg-white px-6 py-12 text-center">
                <Sparkles size={26} className="mx-auto text-[#C25934]/70" />
                <p className="mt-3 text-sm font-medium text-[#1C1917]">还没有提取过作品风格包</p>
                <p className="mt-1 text-xs text-[#8C857B]">贴入几段你喜欢的样章原文，系统会自动提取节奏指纹与可复用的微场景范例。</p>
              </div>
            )}
          </>
        )}

        {/* ══════════════ 语料库视图 ══════════════ */}
        {boardView === 'corpus' && (
          <>
            {importOpen && (
              <section className="rounded-2xl border border-[#E8E3D9] bg-white p-5 shadow-[0_1px_4px_rgba(28,25,23,0.04)]">
                <div className="mb-4 inline-flex items-center gap-0.5 rounded-lg bg-[#EFECE5] p-0.5 text-xs">
                  <ImportTabButton active={importTab === 'upload'} icon={FileJson} label="上传 JSON" onClick={() => setImportTab('upload')} />
                  <ImportTabButton active={importTab === 'text'} icon={FileText} label="粘贴文本" onClick={() => setImportTab('text')} />
                  <ImportTabButton active={importTab === 'path'} icon={FolderInput} label="本机路径" onClick={() => setImportTab('path')} />
                </div>

                {importTab === 'upload' && (
                  <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-[#D6CFC2] bg-[#FBF9F5] px-6 py-8 text-center transition hover:border-[#C25934]/50 hover:bg-[#FAF0EA]/40">
                    <FileJson size={26} className="text-[#C25934]" />
                    <span className="mt-2 text-sm font-medium text-[#1C1917]">点击选择 JSON 素材包文件</span>
                    <span className="mt-1 text-xs text-[#8C857B]">导入后将自动关联并启用到当前小说</span>
                    <input type="file" accept="application/json,.json" onChange={handleFileUpload} disabled={isBusy} className="sr-only" />
                  </label>
                )}

                {importTab === 'text' && (
                  <div className="space-y-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <input
                        value={textLibraryName}
                        onChange={(e) => setTextLibraryName(e.target.value)}
                        placeholder="素材库名（如：都市压迫感描写）"
                        className="rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-sm text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
                      />
                      <input
                        value={textFileName}
                        onChange={(e) => setTextFileName(e.target.value)}
                        placeholder="来源标记（如：灵感笔记.txt）"
                        className="rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-sm text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
                      />
                    </div>
                    <textarea
                      value={textContent}
                      onChange={(e) => setTextContent(e.target.value)}
                      rows={5}
                      placeholder="粘贴你想积累的片段或范文，系统会自动按标点与换行切分语料…"
                      className="w-full resize-y rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] p-3 text-sm leading-6 text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
                    />
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-[#8C857B]">
                        {textContent.length.toLocaleString('zh-CN')} 字 · 预估约{' '}
                        {Math.max(0, textContent.split(/[。！？\n\r]+/).filter((s) => s.trim().length >= 4).length)} 条
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleTextImport()}
                        disabled={isBusy || !textContent.trim()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-40"
                      >
                        {isBusy ? <Loader2 size={13} className="animate-spin" /> : <Database size={13} />}切分并导入
                      </button>
                    </div>
                  </div>
                )}

                {importTab === 'path' && (
                  <div className="flex flex-col gap-3 sm:flex-row">
                    <input
                      value={filePath}
                      onChange={(e) => setFilePath(e.target.value)}
                      placeholder="例如：E:/materials/素材包.json"
                      className="min-w-0 flex-1 rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-sm text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
                    />
                    <button
                      type="button"
                      onClick={() => void handlePathImport()}
                      disabled={isBusy || !filePath.trim()}
                      className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-40"
                    >
                      {isBusy ? <Loader2 size={13} className="animate-spin" /> : <FolderInput size={13} />}导入
                    </button>
                  </div>
                )}
              </section>
            )}

            {searchOpen && (
              <section className="rounded-2xl border border-[#E8E3D9] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
                <div className="mb-3 flex items-center justify-between">
                  <div className="text-sm font-semibold text-[#1C1917]">
                    试检索结果
                    <span className="ml-2 text-xs font-normal text-[#8C857B]">
                      {searchResult ? `命中 ${searchResult.hits.length} 条` : '检索中…'}
                    </span>
                  </div>
                  <button type="button" onClick={() => setSearchOpen(false)} className="rounded-lg p-1 text-[#8C857B] hover:bg-[#F4F1EA] hover:text-[#1C1917]">
                    <X size={14} />
                  </button>
                </div>
                {searchResult ? (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {searchResult.hits.slice(0, 6).map((hit) => (
                      <div key={hit.id} className="rounded-xl border border-[#E8E3D9] bg-[#FBF9F5] p-3 text-xs leading-5">
                        <div className="mb-1 flex items-center gap-1.5 text-[10px] text-[#8C857B]">
                          <span className="rounded bg-[#EAE5DC] px-1.5 py-0.5 text-[#57534E]">{hit.category || hit.type}</span>
                          <span className="ml-auto">得分 {Math.round(hit.score)}</span>
                        </div>
                        <p className="line-clamp-3 text-[#1C1917]">{hit.text}</p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center gap-2 text-xs text-[#8C857B]">
                    <Loader2 size={13} className="animate-spin text-[#C25934]" />正在检索…
                  </div>
                )}
              </section>
            )}

            {availableMaterialLibraries.length > 0 ? (
              <section className="wa-card-grid gap-3.5">
                {availableMaterialLibraries.map((library) => {
                  const linked = linkedIds.has(library.id);
                  const active = context.activeMaterialLibraryIds.includes(library.id);
                  const enabled = linked && active;
                  const isBrowsing = browseLibraryId === library.id;
                  return (
                    <article
                      key={library.id}
                      className={[
                        'group rounded-2xl border bg-white p-5 shadow-[0_1px_3px_rgba(28,25,23,0.03)] transition',
                        enabled ? 'border-[#CBEAD9]' : 'border-[#E8E3D9] hover:border-[#D6CFC2]'
                      ].join(' ')}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="truncate text-[15px] font-semibold text-[#1C1917]">{library.name}</h3>
                          <p className="mt-1 text-xs text-[#8C857B]">{library.itemCount.toLocaleString('zh-CN')} 条语料</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteLibrary(library)}
                          title="删除素材库"
                          className="rounded-lg p-1.5 text-[#A8A29E] opacity-0 transition hover:bg-[#FDF2F4] hover:text-[#C0394D] group-hover:opacity-100"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      <div className="mt-4 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleToggleLinkAndActive(library)}
                          disabled={isBusy}
                          className={[
                            'inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition disabled:opacity-40',
                            enabled
                              ? 'border-[#CBEAD9] bg-[#ECF7F1] text-[#2F7D57] hover:bg-[#DCF1E5]'
                              : 'border-[#E8E3D9] bg-[#FBF9F5] text-[#1C1917] hover:bg-[#F0ECE4]'
                          ].join(' ')}
                        >
                          <Link2 size={12} />
                          {enabled ? '本书已启用' : '关联并启用'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleBrowse(library)}
                          className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs text-[#57534E] transition hover:bg-[#F4F1EA] hover:text-[#1C1917]"
                        >
                          <BookOpen size={12} />
                          {isBrowsing ? '收起预览' : '浏览语料'}
                          {isBrowsing ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleProbeSearch(library.id)}
                          className="ml-auto rounded-xl px-2 py-1.5 text-xs text-[#8C857B] transition hover:bg-[#F4F1EA] hover:text-[#C25934]"
                        >
                          试检索
                        </button>
                      </div>

                      {isBrowsing && (
                        <div className="mt-4 border-t border-[#F0ECE4] pt-3">
                          {browseLoading ? (
                            <div className="flex items-center gap-2 text-xs text-[#8C857B]">
                              <Loader2 size={12} className="animate-spin text-[#C25934]" />加载预览…
                            </div>
                          ) : browseSamples.length === 0 ? (
                            <p className="text-xs text-[#8C857B]">该库暂无可预览语料。</p>
                          ) : (
                            <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                              {browseSamples.map((sample) => (
                                <div key={sample.id} className="rounded-xl border border-[#E8E3D9] bg-[#FBF9F5] p-2.5 text-xs leading-5">
                                  <div className="mb-1 flex items-center gap-1.5 text-[10px] text-[#8C857B]">
                                    <span className="rounded bg-[#EAE5DC] px-1.5 py-0.5 text-[#57534E]">{sample.subcategory || sample.type}</span>
                                    <span className="ml-auto">质量 {Math.round(sample.score)}</span>
                                  </div>
                                  <p className="text-[#1C1917]">{sample.text}</p>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </section>
            ) : (
              <div className="rounded-2xl border border-dashed border-[#D6CFC2] bg-white px-6 py-12 text-center">
                <Sparkles size={26} className="mx-auto text-[#C25934]/70" />
                <p className="mt-3 text-sm font-medium text-[#1C1917]">还没有导入任何语料库</p>
                <p className="mt-1 text-xs text-[#8C857B]">在上方上传 JSON 素材包或粘贴好句片段，随时供 AI 润色参考。</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function ImportTabButton({
  active,
  icon: Icon,
  label,
  onClick
}: {
  active: boolean;
  icon: typeof FileJson;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        'inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition',
        active ? 'bg-white text-[#1C1917] shadow-sm' : 'text-[#57534E] hover:text-[#1C1917]'
      ].join(' ')}
    >
      <Icon size={12} />{label}
    </button>
  );
}
