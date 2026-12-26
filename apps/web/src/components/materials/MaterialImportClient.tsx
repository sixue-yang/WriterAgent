'use client';

import { ChangeEvent, useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Database,
  FileJson,
  FileText,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import {
  bindProjectStyle,
  deleteMaterialLibrary,
  deleteStyleProfile,
  emitLocalEvent,
  extractStyleProfile,
  extractStyleUpload,
  getMaterialLibraries,
  getProjectStyleBinding,
  getReadableErrorMessage,
  getStyleProfile,
  importMaterialText,
  importMaterialUpload,
  isApiError,
  listLibrarySamples,
  listProjectMaterialLibraries,
  listStyleProfiles,
  searchMaterials,
  toggleLibraryAssociation,
  toggleMaterialStar,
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
import { SourceDualExtractModal } from '@/components/materials/SourceDualExtractModal';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const CORPUS_SECURITY_NOTICE =
  '为保护本机文件安全，请通过“上传文件”或“粘贴文本”导入语料（单个文件 ≤ 10MB）。';
export const CORPUS_JSON_FORMAT_HINT =
  '请上传标准 JSON 格式素材包（兼容蛙趣拼文导出格式），支持单文件最大 10 MB';
export const STYLE_DETERMINISTIC_FALLBACK_COPY =
  '风格包已生成；AI 声音宪法提炼暂不可用，已自动采用基础节奏规则';

export type UploadValidationResult =
  | { ok: true }
  | { ok: false; code: 'UPLOAD_TOO_LARGE' | 'UPLOAD_INVALID_TYPE'; message: string };

export function validateUploadFile(
  file: { name: string; size: number },
  kind: 'material' | 'style'
): UploadValidationResult {
  const lowerName = (file.name || '').trim().toLowerCase();
  const validExt =
    kind === 'material'
      ? lowerName.endsWith('.json')
      : lowerName.endsWith('.txt') || lowerName.endsWith('.md');
  if (!validExt) {
    return {
      ok: false,
      code: 'UPLOAD_INVALID_TYPE',
      message:
        kind === 'style'
          ? '仅支持上传 .txt 或 .md 样章文件'
          : '仅支持上传 .json 格式素材包'
    };
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      code: 'UPLOAD_TOO_LARGE',
      message: '文件超过 10MB 上限，请拆分后再上传'
    };
  }
  return { ok: true };
}

/** REV MINOR-1: 上传前本地预检，短路超大（>10MB）或非法扩展名文件并记录安全护栏本地事件。 */
export function preflightUploadFile(
  file: { name: string; size: number },
  kind: 'material' | 'style'
): UploadValidationResult {
  const result = validateUploadFile(file, kind);
  if (!result.ok) {
    emitLocalEvent('security_guard_triggered', {
      guard: result.code === 'UPLOAD_TOO_LARGE' ? 'upload_limit' : 'upload_ext',
      http_status: result.code === 'UPLOAD_TOO_LARGE' ? 413 : 400
    });
  }
  return result;
}

type BoardView = 'styles' | 'corpus';
type ImportTab = 'upload' | 'text';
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
    requestOpenLlmSettings,
    setActivePanel,
    setMaterialLibraries,
    setMaterialLibrarySummaries,
    upsertMaterialLibrary
  } = useWorkspaceStore();
  const { show } = useToast();
  const confirmDanger = useConfirmDanger();

  const [boardView, setBoardView] = useState<BoardView>('styles');
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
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
  const [dualExtractOpen, setDualExtractOpen] = useState(false);
  const [starringId, setStarringId] = useState<string | null>(null);

  const activeProjectId = workspace?.project.id ?? context.projectId;

  const refreshStyles = useCallback(async () => {
    const [list, binding] = await Promise.all([
      listStyleProfiles(),
      activeProjectId ? getProjectStyleBinding(activeProjectId).catch(() => null) : Promise.resolve(null)
    ]);
    setProfiles(list);
    setBoundProfileId(binding?.profileId ?? null);
    if (list.length === 0) setExtractOpen(true);
  }, [activeProjectId]);

  const refreshLibraries = useCallback(async () => {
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
  }, [activeProjectId, setMaterialLibrarySummaries]);

  const loadAll = useCallback(async () => {
    setInitialLoading(true);
    setLoadFailed(false);
    setError('');
    try {
      await Promise.all([refreshStyles(), refreshLibraries()]);
    } catch (caught) {
      setLoadFailed(true);
      setError(getReadableErrorMessage(caught));
    } finally {
      setInitialLoading(false);
    }
  }, [refreshLibraries, refreshStyles]);

  useEffect(() => {
    setActivePanel('materials');
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId]);

  function handleActionError(caught: unknown) {
    const msg = getReadableErrorMessage(caught);
    setError(msg);
    if (isApiError(caught)) {
      const code = (caught.code || '').toUpperCase();
      if (caught.status === 413 || code === 'UPLOAD_TOO_LARGE') {
        emitLocalEvent('security_guard_triggered', { guard: 'upload_limit', http_status: 413 });
        show(msg, { type: 'error' });
        return;
      }
      if (code === 'UPLOAD_INVALID_TYPE' || code === 'UPLOAD_TYPE_INVALID') {
        emitLocalEvent('security_guard_triggered', {
          guard: 'upload_ext',
          http_status: caught.status
        });
        show(msg, { type: 'error' });
        return;
      }
      if (code === 'LLM_NOT_CONFIGURED') {
        emitLocalEvent('llm_unconfigured_blocked', { feature: 'style' });
        show(msg, {
          type: 'error',
          duration: 6500,
          action: {
            label: '去配置 API',
            onClick: () => {
              emitLocalEvent('llm_unconfigured_blocked', {
                feature: 'style',
                entry_action_clicked: true
              });
              requestOpenLlmSettings();
            }
          }
        });
        return;
      }
      if (code === 'LLM_PROTOCOL_UNSUPPORTED') {
        emitLocalEvent('llm_protocol_unsupported', { protocol: 'unknown', feature: 'style' });
        show(msg, {
          type: 'error',
          duration: 6500,
          action: {
            label: '去切换协议',
            onClick: () => requestOpenLlmSettings()
          }
        });
        return;
      }
    }
    show(msg, { type: 'error' });
  }

  function notifyStyleExtractionSuccess(created: StyleProfileDetail, fromFile: boolean) {
    if (created.voiceConstitution?.sourceMode === 'deterministic') {
      show(STYLE_DETERMINISTIC_FALLBACK_COPY, {
        type: 'warning',
        duration: 6500,
        action: {
          label: '去配置 API',
          onClick: () => requestOpenLlmSettings()
        }
      });
      return;
    }
    if (fromFile) {
      show(
        activeProjectId
          ? `已从文件提取并绑定「${created.name}」`
          : `已从文件提取「${created.name}」`,
        { type: 'success' }
      );
      return;
    }
    show(
      activeProjectId
        ? `已提取并绑定风格「${created.name}」（${created.exemplarCount} 段微场景范例）`
        : `已提取风格「${created.name}」（${created.exemplarCount} 段微场景范例）`,
      { type: 'success' }
    );
  }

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
      notifyStyleExtractionSuccess(created, false);
    } catch (caught) {
      handleActionError(caught);
    } finally {
      setIsBusy(false);
    }
  }

  async function handleExtractFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const preflight = preflightUploadFile(file, 'style');
    if (!preflight.ok) {
      setError(preflight.message);
      show(preflight.message, { type: 'error' });
      event.target.value = '';
      return;
    }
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
      notifyStyleExtractionSuccess(created, true);
    } catch (caught) {
      handleActionError(caught);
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
      show(getReadableErrorMessage(caught), { type: 'error' });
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
      show(getReadableErrorMessage(caught), { type: 'error' });
    } finally {
      setDetailLoadingId(null);
    }
  }

  async function handleDeleteStyle(profile: StyleProfileSummary) {
    const ok = await confirmDanger(
      `删除风格包「${profile.name}」？`,
      '删除后将解除所有小说的绑定，无法撤销。'
    );
    if (!ok) return;
    setIsBusy(true);
    try {
      await deleteStyleProfile(profile.id);
      if (expandedProfile?.id === profile.id) setExpandedProfile(null);
      await refreshStyles();
      show(`已删除「${profile.name}」`, { type: 'success' });
    } catch (caught) {
      show(getReadableErrorMessage(caught), { type: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  // ── 语料库操作 ──
  async function handleFileUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const preflight = preflightUploadFile(file, 'material');
    if (!preflight.ok) {
      setError(preflight.message);
      show(preflight.message, { type: 'error' });
      event.target.value = '';
      return;
    }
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
      show(`已导入「${library.name}」（${library.itemCount.toLocaleString('zh-CN')} 条）`, {
        type: 'success'
      });
    } catch (caught) {
      handleActionError(caught);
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
      show(`已导入「${library.name}」（${library.itemCount.toLocaleString('zh-CN')} 条）`, {
        type: 'success'
      });
    } catch (caught) {
      handleActionError(caught);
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
      show(
        shouldEnable ? `已为本书启用「${library.name}」` : `已取消关联「${library.name}」`,
        { type: 'success' }
      );
    } catch (caught) {
      show(getReadableErrorMessage(caught), { type: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  async function handleDeleteLibrary(library: MaterialLibrarySummary) {
    const ok = await confirmDanger(
      `删除素材库「${library.name}」？`,
      '该库所有语料将被永久移除，无法恢复。'
    );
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
      if (activeProjectId) await hydrateWorkspace(activeProjectId);
      show(`已删除「${library.name}」`, { type: 'success' });
    } catch (caught) {
      show(getReadableErrorMessage(caught), { type: 'error' });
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
      setError(getReadableErrorMessage(caught));
    } finally {
      setBrowseLoading(false);
    }
  }

  async function handleToggleStarSample(sample: MaterialSample) {
    if (starringId) return;
    const nextStar = !sample.isStarred;
    setStarringId(sample.id);
    try {
      const updated = await toggleMaterialStar(sample.id, nextStar);
      setBrowseSamples((prev) =>
        prev.map((item) =>
          item.id === sample.id ? { ...item, isStarred: updated.isStarred } : item
        )
      );
      show(updated.isStarred ? '已星标，润色时将优先借鉴该技法' : '已取消星标', {
        type: 'success'
      });
    } catch (caught) {
      show(getReadableErrorMessage(caught), { type: 'error' });
    } finally {
      setStarringId(null);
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
      setError(getReadableErrorMessage(caught));
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <div className="wa-container min-h-full bg-paper">
      <div className="mx-auto max-w-[900px] space-y-6 px-6 py-8">
        {/* 顶部标题 + 双视图切换 */}
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-0.5 rounded-xl bg-track p-1 text-xs">
              <button
                type="button"
                onClick={() => setBoardView('styles')}
                className={[
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-medium transition',
                  boardView === 'styles'
                    ? 'bg-card text-ink shadow-sm'
                    : 'text-ink-secondary hover:text-ink'
                ].join(' ')}
              >
                <Sparkles size={12} className={boardView === 'styles' ? 'text-accent' : ''} />
                风格包
              </button>
              <button
                type="button"
                onClick={() => setBoardView('corpus')}
                className={[
                  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-medium transition',
                  boardView === 'corpus'
                    ? 'bg-card text-ink shadow-sm'
                    : 'text-ink-secondary hover:text-ink'
                ].join(' ')}
              >
                <Database size={12} />
                语料库
              </button>
            </div>
            <h1 className="mt-3 text-[24px] font-semibold tracking-tight text-ink">
              {boardView === 'styles' ? '风格包（自动植入文风）' : '语料库（局部检索）'}
            </h1>
            <p className="mt-1 text-[13px] text-ink-muted">
              {boardView === 'styles'
                ? '从样章提取客观节奏指纹、声音宪法与微场景范例；绑定后写正文自动植入，去 AI 味更彻底。'
                : '导入参考语料或好句碎片；为当前小说启用后，润色去 AI 味时按需检索借鉴。'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setDualExtractOpen(true)}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-btn-primary px-3.5 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
            >
              <Sparkles size={13} />
              上传标杆原文提炼
            </button>
            {boardView === 'styles' ? (
              <button
                type="button"
                onClick={() => setExtractOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-border bg-card px-3 py-2 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
              >
                {extractOpen ? <ChevronUp size={13} /> : <Plus size={13} />}
                {extractOpen ? '收起提取' : '提取作品风格'}
              </button>
            ) : (
              <>
                {availableMaterialLibraries.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleProbeSearch()}
                    disabled={isBusy || context.activeMaterialLibraryIds.length === 0}
                    title={
                      context.activeMaterialLibraryIds.length === 0
                        ? '请先为本书启用至少一个语料库'
                        : '使用典型场景测试当前启用语料库的召回效果'
                    }
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-border bg-card px-3 py-2 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Search size={13} />
                    试检索
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setImportOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-border bg-card px-3 py-2 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
                >
                  {importOpen ? <ChevronUp size={13} /> : <Plus size={13} />}
                  {importOpen ? '收起导入' : '导入素材'}
                </button>
              </>
            )}
          </div>
        </header>

        {error && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-danger-border bg-danger-soft px-4 py-2.5 text-xs text-danger-ink">
            <span className="min-w-0 flex-1 break-words">{error}</span>
            <div className="flex shrink-0 items-center gap-1.5">
              {loadFailed && (
                <button
                  type="button"
                  onClick={() => void loadAll()}
                  className="inline-flex items-center gap-1 rounded-lg border border-danger-border bg-card px-2 py-0.5 text-[11px] font-medium text-danger hover:bg-danger-soft"
                >
                  <RefreshCw size={11} />
                  重试
                </button>
              )}
              <button
                type="button"
                onClick={() => setError('')}
                aria-label="关闭错误提示"
                className="rounded p-0.5 hover:bg-card/60"
              >
                <X size={13} />
              </button>
            </div>
          </div>
        )}

        {initialLoading && (
          <div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-card py-14 text-xs text-ink-muted">
            <Loader2 size={15} className="animate-spin text-accent" />
            <span>正在加载风格包与语料库…</span>
          </div>
        )}

        {/* ══════════════ 风格包视图 ══════════════ */}
        {!initialLoading && boardView === 'styles' && (
          <>
            {extractOpen && (
              <section className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-[0_1px_4px_rgba(28,25,23,0.04)]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="inline-flex items-center gap-0.5 rounded-lg bg-track p-0.5 text-xs">
                    <ImportTabButton
                      active={extractTab === 'paste'}
                      icon={FileText}
                      label="粘贴样章"
                      onClick={() => setExtractTab('paste')}
                    />
                    <ImportTabButton
                      active={extractTab === 'file'}
                      icon={Upload}
                      label="上传 .txt / .md"
                      onClick={() => setExtractTab('file')}
                    />
                  </div>
                  <span className="text-[11px] text-ink-muted">
                    提取后自动绑定到当前小说 · 单文件上限 10 MB
                  </span>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <input
                    value={styleName}
                    onChange={(e) => setStyleName(e.target.value)}
                    placeholder="风格包名称（如：冷峻短句悬疑）"
                    className="rounded-xl border border-border-strong bg-paper px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-placeholder focus:border-accent/60 focus:bg-card"
                  />
                  <input
                    value={sourceWork}
                    onChange={(e) => setSourceWork(e.target.value)}
                    placeholder="参考来源作品（选填，仅作标注）"
                    className="rounded-xl border border-border-strong bg-paper px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-placeholder focus:border-accent/60 focus:bg-card"
                  />
                </div>

                {extractTab === 'paste' ? (
                  <>
                    <textarea
                      value={sampleText}
                      onChange={(e) => setSampleText(e.target.value)}
                      rows={6}
                      placeholder="粘贴 1–5 章代表性原文（推荐 500–8000 字）。系统会自动计算句长/对话指纹、提炼声音宪法，并按场景切分完整微范例建立 FTS5 索引…"
                      className="w-full resize-y rounded-xl border border-border-strong bg-paper p-3 text-sm leading-6 text-ink outline-none placeholder:text-ink-placeholder focus:border-accent/60 focus:bg-card"
                    />
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-ink-muted">
                        当前 {sampleText.length.toLocaleString('zh-CN')} 字
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleExtractPaste()}
                        disabled={isBusy || sampleText.trim().length < 80}
                        title={
                          sampleText.trim().length < 80
                            ? '样章正文需至少 80 字才可提取'
                            : '提取节奏指纹与声音宪法'
                        }
                        className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {isBusy ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                        提取并设为本书风格
                      </button>
                    </div>
                  </>
                ) : (
                  <label
                    className={[
                      'flex flex-col items-center justify-center rounded-xl border border-dashed border-border-strong bg-paper px-6 py-8 text-center transition',
                      isBusy
                        ? 'cursor-wait opacity-60'
                        : 'cursor-pointer hover:border-accent/50 hover:bg-accent-soft/40'
                    ].join(' ')}
                  >
                    {isBusy ? (
                      <Loader2 size={24} className="animate-spin text-accent" />
                    ) : (
                      <Upload size={24} className="text-accent" />
                    )}
                    <span className="mt-2 text-sm font-medium text-ink">
                      {isBusy ? '正在解析样章并提取风格…' : '点击上传样章文件（.txt / .md）'}
                    </span>
                    <span className="mt-1 text-xs text-ink-muted">
                      自动按场景切分微范例并建立中文检索索引 · 支持单文件最大 10 MB
                    </span>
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
                        'group rounded-2xl border bg-card p-5 shadow-[0_1px_3px_rgba(28,25,23,0.03)] transition',
                        isBound
                          ? 'border-accent-border ring-1 ring-accent-border/60'
                          : 'border-border hover:border-border-strong'
                      ].join(' ')}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-[15px] font-semibold text-ink">
                            {profile.name}
                          </h3>
                          {profile.sourceWork && (
                            <p className="mt-0.5 text-[11px] text-ink-muted">
                              来源：《{profile.sourceWork}》
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteStyle(profile)}
                          title="删除风格包"
                          aria-label={`删除风格包 ${profile.name}`}
                          className="rounded-lg p-1.5 text-ink-muted opacity-100 transition hover:bg-danger-soft hover:text-danger focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
                        <span className="rounded-full bg-parchment px-2.5 py-0.5 text-ink-secondary">
                          均句 {fp.avgSentenceLen} 字
                        </span>
                        <span className="rounded-full bg-parchment px-2.5 py-0.5 text-ink-secondary">
                          短句 {Math.round(fp.shortSentenceRatio * 100)}%
                        </span>
                        <span className="rounded-full bg-parchment px-2.5 py-0.5 text-ink-secondary">
                          对话 {Math.round(fp.dialogueRatio * 100)}%
                        </span>
                        <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-accent">
                          {profile.exemplarCount} 段范例
                        </span>
                      </div>

                      <p className="mt-3 line-clamp-2 text-xs leading-5 text-ink-secondary">
                        {profile.voiceConstitution.toneSummary}
                      </p>

                      <div className="mt-4 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleToggleBindStyle(profile)}
                          disabled={isBusy}
                          title={isBusy ? '正在处理请求…' : isBound ? '点击解除本书风格绑定' : '将此风格包设为本书写作风格'}
                          className={[
                            'inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-45',
                            isBound
                              ? 'border-accent-border bg-accent-soft text-accent hover:bg-accent-soft/80'
                              : 'border-border bg-paper text-ink hover:bg-track'
                          ].join(' ')}
                        >
                          {isBound ? <Check size={12} /> : <Sparkles size={12} />}
                          {isBound ? '本书当前风格（已启用）' : '设为本书风格'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleProfileDetail(profile.id)}
                          className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs text-ink-secondary transition hover:bg-parchment hover:text-ink"
                        >
                          {detailLoadingId === profile.id ? (
                            <Loader2 size={12} className="animate-spin text-accent" />
                          ) : isExpanded ? (
                            <ChevronUp size={12} />
                          ) : (
                            <ChevronDown size={12} />
                          )}
                          {isExpanded ? '收起详情' : '查看宪法与范例'}
                        </button>
                      </div>

                      {isExpanded && expandedProfile && (
                        <div className="mt-4 space-y-3 border-t border-border pt-3.5 text-xs">
                          <div className="space-y-1.5 rounded-xl border border-border bg-paper p-3">
                            <div className="font-semibold text-ink">声音宪法</div>
                            {(expandedProfile.voiceConstitution.rhythmRules || []).map((r, i) => (
                              <div key={`r-${i}`} className="leading-5 text-ink-secondary">
                                · {r}
                              </div>
                            ))}
                            {(expandedProfile.voiceConstitution.emotionRules || []).map((r, i) => (
                              <div key={`e-${i}`} className="leading-5 text-ink-secondary">
                                · {r}
                              </div>
                            ))}
                            {(expandedProfile.voiceConstitution.forbiddenPatterns || []).length >
                              0 && (
                              <div className="pt-1 text-[11px] text-danger-ink">
                                禁用 AI 腔：
                                {expandedProfile.voiceConstitution.forbiddenPatterns.join('；')}
                              </div>
                            )}
                          </div>

                          {(expandedProfile.exemplars || []).length > 0 && (
                            <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                              {expandedProfile.exemplars!.slice(0, 6).map((ex) => (
                                <div
                                  key={ex.id}
                                  className="rounded-xl border border-border bg-card p-2.5"
                                >
                                  <div className="mb-1 flex items-center gap-1.5 text-[11px] text-ink-muted">
                                    <span className="rounded bg-accent-soft px-1.5 py-0.5 font-medium text-accent">
                                      {ex.sceneType}
                                    </span>
                                    <span className="truncate">{ex.techniqueNote}</span>
                                  </div>
                                  <p className="whitespace-pre-wrap text-[12px] leading-5 text-ink">
                                    {ex.text}
                                  </p>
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
              <div className="rounded-2xl border border-dashed border-border-strong bg-card px-6 py-12 text-center">
                <Sparkles size={26} className="mx-auto text-accent/70" />
                <p className="mt-3 text-sm font-medium text-ink">还没有提取过作品风格包</p>
                <p className="mt-1 text-xs text-ink-muted">
                  贴入几段你喜欢的样章原文，系统会自动提取节奏指纹与可复用的微场景范例。
                </p>
              </div>
            )}
          </>
        )}

        {/* ══════════════ 语料库视图 ══════════════ */}
        {!initialLoading && boardView === 'corpus' && (
          <>
            {importOpen && (
              <section className="space-y-4 rounded-2xl border border-border bg-card p-5 shadow-[0_1px_4px_rgba(28,25,23,0.04)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-0.5 rounded-lg bg-track p-0.5 text-xs">
                    <ImportTabButton
                      active={importTab === 'upload'}
                      icon={FileJson}
                      label="上传 JSON"
                      onClick={() => setImportTab('upload')}
                    />
                    <ImportTabButton
                      active={importTab === 'text'}
                      icon={FileText}
                      label="粘贴文本"
                      onClick={() => setImportTab('text')}
                    />
                  </div>
                  <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted">
                    <ShieldCheck size={12} className="shrink-0 text-success" />
                    <span>{CORPUS_SECURITY_NOTICE}</span>
                  </span>
                </div>

                {importTab === 'upload' && (
                  <label
                    className={[
                      'flex flex-col items-center justify-center rounded-xl border border-dashed border-border-strong bg-paper px-6 py-8 text-center transition',
                      isBusy
                        ? 'cursor-wait opacity-60'
                        : 'cursor-pointer hover:border-accent/50 hover:bg-accent-soft/40'
                    ].join(' ')}
                  >
                    {isBusy ? (
                      <Loader2 size={26} className="animate-spin text-accent" />
                    ) : (
                      <FileJson size={26} className="text-accent" />
                    )}
                    <span className="mt-2 text-sm font-medium text-ink">
                      {isBusy ? '正在导入素材包…' : '点击选择 JSON 素材包文件'}
                    </span>
                    <span className="mt-1 text-xs text-ink-muted">{CORPUS_JSON_FORMAT_HINT}</span>
                    <input
                      type="file"
                      accept="application/json,.json"
                      onChange={handleFileUpload}
                      disabled={isBusy}
                      className="sr-only"
                    />
                  </label>
                )}

                {importTab === 'text' && (
                  <div className="space-y-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <input
                        value={textLibraryName}
                        onChange={(e) => setTextLibraryName(e.target.value)}
                        placeholder="素材库名（如：都市压迫感描写）"
                        className="rounded-xl border border-border-strong bg-paper px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-placeholder focus:border-accent/60 focus:bg-card"
                      />
                      <input
                        value={textFileName}
                        onChange={(e) => setTextFileName(e.target.value)}
                        placeholder="来源标记（如：灵感笔记.txt）"
                        className="rounded-xl border border-border-strong bg-paper px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-placeholder focus:border-accent/60 focus:bg-card"
                      />
                    </div>
                    <textarea
                      value={textContent}
                      onChange={(e) => setTextContent(e.target.value)}
                      rows={5}
                      placeholder="粘贴你想积累的片段或范文，系统会自动按标点与换行切分语料…"
                      className="w-full resize-y rounded-xl border border-border-strong bg-paper p-3 text-sm leading-6 text-ink outline-none placeholder:text-ink-placeholder focus:border-accent/60 focus:bg-card"
                    />
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-ink-muted">
                        {textContent.length.toLocaleString('zh-CN')} 字 · 预估约{' '}
                        {Math.max(
                          0,
                          textContent
                            .split(/[。！？\n\r]+/)
                            .filter((s) => s.trim().length >= 4).length
                        )}{' '}
                        条
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleTextImport()}
                        disabled={isBusy || !textContent.trim()}
                        title={!textContent.trim() ? '请先粘贴语料文本' : '切分并导入为新语料库'}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-4 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {isBusy ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <Database size={13} />
                        )}
                        切分并导入
                      </button>
                    </div>
                  </div>
                )}
              </section>
            )}

            {searchOpen && (
              <section className="rounded-2xl border border-border bg-card p-5 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
                <div className="mb-3 flex items-center justify-between">
                  <div className="text-sm font-semibold text-ink">
                    试检索结果
                    <span className="ml-2 text-xs font-normal text-ink-muted">
                      {searchResult ? `命中 ${searchResult.hits.length} 条` : '检索中…'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSearchOpen(false)}
                    aria-label="关闭试检索结果"
                    className="rounded-lg p-1 text-ink-muted hover:bg-parchment hover:text-ink"
                  >
                    <X size={14} />
                  </button>
                </div>
                {searchResult ? (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {searchResult.hits.slice(0, 6).map((hit) => (
                      <div
                        key={hit.id}
                        className="rounded-xl border border-border bg-paper p-3 text-xs leading-5"
                      >
                        <div className="mb-1 flex items-center gap-1.5 text-[11px] text-ink-muted">
                          <span className="rounded bg-track px-1.5 py-0.5 text-ink-secondary">
                            {hit.category || hit.type}
                          </span>
                          <span className="ml-auto">得分 {Math.round(hit.score)}</span>
                        </div>
                        <p className="line-clamp-3 text-ink">{hit.text}</p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center gap-2 text-xs text-ink-muted">
                    <Loader2 size={13} className="animate-spin text-accent" />
                    正在检索…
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
                        'group rounded-2xl border bg-card p-5 shadow-[0_1px_3px_rgba(28,25,23,0.03)] transition',
                        enabled ? 'border-success-border' : 'border-border hover:border-border-strong'
                      ].join(' ')}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="truncate text-[15px] font-semibold text-ink">
                            {library.name}
                          </h3>
                          <p className="mt-1 text-xs text-ink-muted">
                            {library.itemCount.toLocaleString('zh-CN')} 条语料
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteLibrary(library)}
                          title="删除素材库"
                          aria-label={`删除素材库 ${library.name}`}
                          className="rounded-lg p-1.5 text-ink-muted opacity-100 transition hover:bg-danger-soft hover:text-danger focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      <div className="mt-4 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleToggleLinkAndActive(library)}
                          disabled={isBusy}
                          title={isBusy ? '正在处理请求…' : enabled ? '点击取消本书关联' : '关联并启用到当前小说'}
                          className={[
                            'inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-45',
                            enabled
                              ? 'border-success-border bg-success-soft text-success hover:bg-success-soft/80'
                              : 'border-border bg-paper text-ink hover:bg-track'
                          ].join(' ')}
                        >
                          <Link2 size={12} />
                          {enabled ? '本书已启用' : '关联并启用'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleBrowse(library)}
                          className="inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs text-ink-secondary transition hover:bg-parchment hover:text-ink"
                        >
                          <BookOpen size={12} />
                          {isBrowsing ? '收起预览' : '浏览语料'}
                          {isBrowsing ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleProbeSearch(library.id)}
                          className="ml-auto rounded-xl px-2 py-1.5 text-xs text-ink-muted transition hover:bg-parchment hover:text-accent"
                        >
                          试检索
                        </button>
                      </div>

                      {isBrowsing && (
                        <div className="mt-4 border-t border-border pt-3">
                          {browseLoading ? (
                            <div className="flex items-center gap-2 text-xs text-ink-muted">
                              <Loader2 size={12} className="animate-spin text-accent" />
                              加载预览…
                            </div>
                          ) : browseSamples.length === 0 ? (
                            <p className="text-xs text-ink-muted">该库暂无可预览语料。</p>
                          ) : (
                            <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                              {browseSamples.map((sample) => (
                                <div
                                  key={sample.id}
                                  className="rounded-xl border border-border bg-paper p-2.5 text-xs leading-5"
                                >
                                  <div className="mb-1 flex items-center gap-1.5 text-[11px] text-ink-muted">
                                    <span className="rounded bg-track px-1.5 py-0.5 text-ink-secondary">
                                      {sample.category || sample.subcategory || sample.type}
                                    </span>
                                    <span className="ml-auto tabular-nums">质量 {Math.round(sample.score)}</span>
                                    <button
                                      type="button"
                                      disabled={starringId === sample.id}
                                      onClick={() => void handleToggleStarSample(sample)}
                                      title="星标置顶（润色检索时优先推荐）"
                                      aria-label={sample.isStarred ? '取消星标置顶' : '星标置顶'}
                                      className={[
                                        'rounded p-0.5 transition disabled:opacity-45',
                                        sample.isStarred
                                          ? 'text-warn hover:bg-warn-soft'
                                          : 'text-ink-muted hover:bg-track hover:text-warn'
                                      ].join(' ')}
                                    >
                                      <Star
                                        size={12}
                                        className={sample.isStarred ? 'fill-current' : ''}
                                      />
                                    </button>
                                  </div>
                                  <p className="text-ink">{sample.text}</p>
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
              <div className="rounded-2xl border border-dashed border-border-strong bg-card px-6 py-12 text-center">
                <Sparkles size={26} className="mx-auto text-accent/70" />
                <p className="mt-3 text-sm font-medium text-ink">还没有导入任何语料库</p>
                <p className="mt-1 text-xs text-ink-muted">
                  在上方上传 JSON 素材包或粘贴好句片段，随时供 AI 润色参考。
                </p>
              </div>
            )}
          </>
        )}
      </div>

      <SourceDualExtractModal
        open={dualExtractOpen}
        onClose={() => setDualExtractOpen(false)}
        projectId={activeProjectId || undefined}
        projectName={workspace?.project.name}
        onCommitted={() => {
          void loadAll();
        }}
      />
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
        active ? 'bg-card text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
      ].join(' ')}
    >
      <Icon size={12} />
      {label}
    </button>
  );
}
