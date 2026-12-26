'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Check,
  FileText,
  Filter,
  Loader2,
  Pencil,
  Sparkles,
  Upload,
  X
} from 'lucide-react';
import {
  commitSourceExtraction,
  emitLocalEvent,
  getLlmSettings,
  getReadableErrorMessage,
  isApiError,
  previewSourceExtraction
} from '@/lib/api/writer-agent-api';
import { ESCAPE_PRIORITY, useModalEscape } from '@/lib/modal-escape-stack';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import type {
  MaterialStandardCategory,
  SourceExtractCommitResponse,
  SourceExtractMaterialItem,
  SourceExtractMode,
  SourceExtractPreviewResponse
} from '@/types/workspace';

export const SOURCE_EXTRACT_MAX_BYTES = 10 * 1024 * 1024;
export const SOURCE_EXTRACT_MIN_CHARS = 150;
export const SOURCE_EXTRACT_MAX_COMMIT_ITEMS = 80;
export const SOURCE_EXTRACT_NOISE_SCORE_THRESHOLD = 45;

export const STANDARD_MATERIAL_CATEGORIES: ReadonlyArray<MaterialStandardCategory> = [
  '环境渲染',
  '动作打斗',
  '神态心理',
  '对话潜台词',
  '情绪张力与反转',
  '金句比喻'
];

export const SOURCE_EXTRACT_UPLOAD_HINT_COPY =
  '支持 .txt / .md / .docx 或直接粘贴样章（≥ 150 字，单文件 ≤ 10 MB）';
export const SOURCE_EXTRACT_NO_KEY_COPY =
  '当前未配置模型 API Key，已自动选用“0-Token 规则快速提取”，免联网即可提炼。';
export const SOURCE_EXTRACT_LLM_FALLBACK_COPY =
  'AI 深度提炼暂不可用，已保留原文内容，可一键改用“0-Token 快速提取”';

const ALLOWED_SOURCE_EXTS = ['.txt', '.md', '.docx'] as const;

export function detectSourceFileExt(
  file: Pick<File, 'name'> | null | undefined,
  inputTab: 'upload' | 'paste'
): 'txt' | 'md' | 'docx' | 'paste' {
  if (inputTab === 'paste' || !file) return 'paste';
  const lower = (file.name || '').toLowerCase().trim();
  if (lower.endsWith('.md')) return 'md';
  if (lower.endsWith('.docx')) return 'docx';
  return 'txt';
}

export function preflightSourceExtractFile(
  file: Pick<File, 'name' | 'size'>
): { ok: true } | { ok: false; code: string; message: string } {
  const lower = (file.name || '').toLowerCase().trim();
  if (!ALLOWED_SOURCE_EXTS.some((ext) => lower.endsWith(ext))) {
    emitLocalEvent('security_guard_triggered', { guard: 'upload_ext', http_status: 400 });
    return {
      ok: false,
      code: 'UPLOAD_INVALID_TYPE',
      message: '仅支持上传 .txt、.md 或 .docx 标杆原文文件'
    };
  }
  if (file.size <= 0) {
    return {
      ok: false,
      code: 'SOURCE_TEXT_TOO_SHORT',
      message: '参考原文不足 150 字，请上传或粘贴更完整的样章片段后再提炼'
    };
  }
  if (file.size > SOURCE_EXTRACT_MAX_BYTES) {
    emitLocalEvent('security_guard_triggered', { guard: 'upload_limit', http_status: 413 });
    return {
      ok: false,
      code: 'UPLOAD_TOO_LARGE',
      message: '文件超过 10MB 上限，请拆分后再上传'
    };
  }
  return { ok: true };
}

export function countEffectiveChars(text: string): number {
  return (text || '').replace(/\s+/g, '').length;
}

export function validateSourcePasteText(
  text: string
): { ok: true; effectiveChars: number } | { ok: false; code: string; message: string; effectiveChars: number } {
  const effectiveChars = countEffectiveChars(text);
  if (effectiveChars < SOURCE_EXTRACT_MIN_CHARS) {
    return {
      ok: false,
      code: 'SOURCE_TEXT_TOO_SHORT',
      message: '参考原文不足 150 字，请上传或粘贴更完整的样章片段后再提炼',
      effectiveChars
    };
  }
  return { ok: true, effectiveChars };
}

export function isNoiseExtractItem(
  item: Pick<SourceExtractMaterialItem, 'isNoise' | 'qualityScore' | 'text'>
): boolean {
  if (item.isNoise) return true;
  if (typeof item.qualityScore === 'number' && item.qualityScore < SOURCE_EXTRACT_NOISE_SCORE_THRESHOLD) {
    return true;
  }
  return countEffectiveChars(item.text) < 15;
}

/** 质量门禁归一化：质量分 <45 或疑似噪点默认取消勾选（B-02 / Q1）。 */
export function normalizePreviewMaterialItems(
  items: ReadonlyArray<SourceExtractMaterialItem>
): SourceExtractMaterialItem[] {
  return items.map((item) => {
    const noise = isNoiseExtractItem(item);
    return {
      ...item,
      isNoise: noise,
      selected: noise ? false : item.selected !== false
    };
  });
}

export function normalizeAvoidAiWords(raw?: string | string[] | null): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((w) => String(w ?? '').trim()).filter(Boolean);
  }
  return String(raw)
    .split(/[、,，;；\n]+/)
    .map((w) => w.trim())
    .filter(Boolean);
}

export function serializeAvoidAiWords(raw?: string | string[] | null): string {
  if (!raw) return '';
  if (typeof raw === 'string') return raw.trim();
  return normalizeAvoidAiWords(raw).join('、');
}

export function uncheckAllNoiseItems(
  items: ReadonlyArray<SourceExtractMaterialItem>
): SourceExtractMaterialItem[] {
  return items.map((item) => (isNoiseExtractItem(item) ? { ...item, selected: false } : item));
}

export function validateCommitSelection(opts: {
  extractStyle: boolean;
  extractMaterials: boolean;
  items: ReadonlyArray<SourceExtractMaterialItem>;
}): { ok: true; selectedCount: number } | { ok: false; reason: string; selectedCount: number } {
  const selectedCount = opts.items.filter((item) => item.selected).length;
  if (!opts.extractStyle && !opts.extractMaterials) {
    return { ok: false, reason: '请至少勾选一项提炼目标（风格包或文笔素材库）', selectedCount };
  }
  if (opts.extractMaterials) {
    if (selectedCount === 0 && !opts.extractStyle) {
      return { ok: false, reason: '请至少勾选 1 条文笔素材后再入库', selectedCount };
    }
    if (selectedCount > SOURCE_EXTRACT_MAX_COMMIT_ITEMS) {
      return {
        ok: false,
        reason: `单次最多入库 ${SOURCE_EXTRACT_MAX_COMMIT_ITEMS} 条素材（当前已选 ${selectedCount} 条），请先取消部分条目`,
        selectedCount
      };
    }
  }
  return { ok: true, selectedCount };
}

type Props = {
  open: boolean;
  onClose: () => void;
  projectId?: string;
  projectName?: string;
  onCommitted?: (result: SourceExtractCommitResponse) => void;
};

export function SourceDualExtractModal({
  open,
  onClose,
  projectId,
  projectName,
  onCommitted
}: Props) {
  const {
    featureFlags,
    loadFeatureFlags,
    requestOpenLlmSettings,
    navigateToSettingsSection,
    navigateCanvas,
    bumpAssetVersion,
    hydrateWorkspace
  } = useWorkspaceStore();
  const { show } = useToast();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [step, setStep] = useState<1 | 2>(1);
  const [inputTab, setInputTab] = useState<'upload' | 'paste'>('upload');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [pasteText, setPasteText] = useState('');
  const [dragActive, setDragActive] = useState(false);

  const [extractStyle, setExtractStyle] = useState(true);
  const [extractMaterials, setExtractMaterials] = useState(true);
  const [mode, setMode] = useState<SourceExtractMode>('rule');
  const [hasApiKey, setHasApiKey] = useState<boolean | null>(null);

  const [previewing, setPreviewing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [errorCode, setErrorCode] = useState<string | undefined>(undefined);
  const [llmFallbackBanner, setLlmFallbackBanner] = useState<string | null>(null);

  const [preview, setPreview] = useState<SourceExtractPreviewResponse | null>(null);
  const [styleName, setStyleName] = useState('');
  const [libraryName, setLibraryName] = useState('');
  const [items, setItems] = useState<SourceExtractMaterialItem[]>([]);
  const [activeCategory, setActiveCategory] = useState<string>('全部');
  const [onlyNoise, setOnlyNoise] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [autoBindToProject, setAutoBindToProject] = useState(Boolean(projectId));

  const llmFlagEnabled = featureFlags ? featureFlags.llmDeepExtraction !== false : true;

  const resetModal = useCallback(() => {
    setStep(1);
    setInputTab('upload');
    setSelectedFile(null);
    setPasteText('');
    setDragActive(false);
    setExtractStyle(true);
    setExtractMaterials(true);
    setMode('rule');
    setPreviewing(false);
    setCommitting(false);
    setErrorMsg('');
    setErrorCode(undefined);
    setLlmFallbackBanner(null);
    setPreview(null);
    setStyleName('');
    setLibraryName('');
    setItems([]);
    setActiveCategory('全部');
    setOnlyNoise(false);
    setEditingId(null);
    setAutoBindToProject(Boolean(projectId));
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [projectId]);

  useEffect(() => {
    if (!open) return;
    resetModal();
    let cancelled = false;
    void loadFeatureFlags();
    void getLlmSettings()
      .then((res) => {
        if (cancelled) return;
        const ready = Boolean(res.hasApiKey);
        setHasApiKey(ready);
        if (!ready) {
          setMode('rule');
        }
      })
      .catch(() => {
        if (cancelled) return;
        setHasApiKey(false);
        setMode('rule');
      });
    return () => {
      cancelled = true;
    };
  }, [open, resetModal, loadFeatureFlags]);

  useEffect(() => {
    if (!llmFlagEnabled && mode === 'llm') {
      setMode('rule');
    }
  }, [llmFlagEnabled, mode]);

  useModalEscape(open, onClose, {
    id: 'source-dual-extract-modal',
    priority: ESCAPE_PRIORITY.MODAL,
    canClose: !previewing && !committing
  });

  function handleSelectFile(file: File | null | undefined) {
    if (!file || previewing || committing) return;
    setErrorMsg('');
    setErrorCode(undefined);
    setLlmFallbackBanner(null);
    const check = preflightSourceExtractFile(file);
    if (!check.ok) {
      setErrorCode(check.code);
      setErrorMsg(check.message);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setSelectedFile(file);
    const base = file.name.replace(/\.(txt|md|docx)$/i, '').trim();
    if (base) {
      setStyleName((prev) => prev || `${base}风格`);
      setLibraryName((prev) => prev || `${base}文笔素材库`);
    }
  }

  const runPreview = useCallback(
    async (overrideMode?: SourceExtractMode) => {
      const targetMode = overrideMode ?? mode;
      if (previewing || committing) return;
      if (!extractStyle && !extractMaterials) {
        setErrorMsg('请至少勾选一项提炼目标（风格包或文笔素材库）');
        return;
      }

      setErrorMsg('');
      setErrorCode(undefined);
      setLlmFallbackBanner(null);

      if (inputTab === 'upload') {
        if (!selectedFile) {
          setErrorMsg('请先选择或拖入 .txt / .md / .docx 标杆原文文件');
          return;
        }
        const check = preflightSourceExtractFile(selectedFile);
        if (!check.ok) {
          setErrorCode(check.code);
          setErrorMsg(check.message);
          return;
        }
      } else {
        const textCheck = validateSourcePasteText(pasteText);
        if (!textCheck.ok) {
          setErrorCode(textCheck.code);
          setErrorMsg(textCheck.message);
          textareaRef.current?.focus();
          return;
        }
      }

      if (targetMode === 'llm' && !llmFlagEnabled) {
        setErrorCode('FEATURE_DISABLED');
        setErrorMsg('该功能已在设置中被关闭，如需使用请先前往开启');
        setLlmFallbackBanner(SOURCE_EXTRACT_LLM_FALLBACK_COPY);
        return;
      }
      if (targetMode === 'llm' && hasApiKey === false) {
        setErrorCode('LLM_NOT_CONFIGURED');
        setErrorMsg('尚未配置模型 API Key，完成配置后即可使用该功能');
        setLlmFallbackBanner(SOURCE_EXTRACT_LLM_FALLBACK_COPY);
        return;
      }

      setPreviewing(true);
      try {
        const sourceWork =
          inputTab === 'upload' && selectedFile
            ? selectedFile.name.replace(/\.(txt|md|docx)$/i, '').trim()
            : '粘贴样章';
        const res = await previewSourceExtraction({
          file: inputTab === 'upload' ? (selectedFile ?? undefined) : undefined,
          textContent: inputTab === 'paste' ? pasteText : undefined,
          mode: targetMode,
          extractStyle,
          extractMaterials,
          name: styleName.trim() || undefined,
          sourceWork,
          projectId
        });

        const normalizedItems = normalizePreviewMaterialItems(res.materialItems ?? []);
        const noiseCount = normalizedItems.filter((it) => isNoiseExtractItem(it)).length;
        setPreview(res);
        setItems(normalizedItems);
        setStyleName(
          (prev) =>
            prev.trim() ||
            res.stylePreview?.suggestedName ||
            res.stylePreview?.name ||
            `${res.sourceName || sourceWork}风格`
        );
        setLibraryName((prev) => prev.trim() || `${res.sourceName || sourceWork}文笔素材库`);
        setActiveCategory('全部');
        setOnlyNoise(false);
        setEditingId(null);
        if (res.llmFallbackSuggested || res.llmWarning) {
          setLlmFallbackBanner(res.llmWarning || SOURCE_EXTRACT_LLM_FALLBACK_COPY);
        }
        setStep(2);

        emitLocalEvent('source_extract_previewed', {
          file_ext: detectSourceFileExt(selectedFile, inputTab),
          mode: res.mode || targetMode,
          char_count: res.charCount ?? countEffectiveChars(pasteText),
          item_count: normalizedItems.length,
          noise_count: res.noiseCount ?? noiseCount,
          fallback_suggested: Boolean(res.llmFallbackSuggested)
        });
      } catch (error) {
        const code = isApiError(error) ? error.code : undefined;
        setErrorCode(code);
        setErrorMsg(getReadableErrorMessage(error));
        if (targetMode === 'llm') {
          setLlmFallbackBanner(SOURCE_EXTRACT_LLM_FALLBACK_COPY);
        }
      } finally {
        setPreviewing(false);
      }
    },
    [
      committing,
      extractMaterials,
      extractStyle,
      hasApiKey,
      inputTab,
      llmFlagEnabled,
      mode,
      pasteText,
      previewing,
      projectId,
      selectedFile,
      styleName
    ]
  );

  const pasteEffectiveChars = useMemo(() => countEffectiveChars(pasteText), [pasteText]);
  const noiseCount = useMemo(() => items.filter((item) => isNoiseExtractItem(item)).length, [items]);
  const categoryCountMap = useMemo(() => {
    const counts: Record<string, number> = { 全部: items.length };
    for (const cat of STANDARD_MATERIAL_CATEGORIES) counts[cat] = 0;
    for (const item of items) {
      counts[item.category] = (counts[item.category] ?? 0) + 1;
    }
    return counts;
  }, [items]);

  const visibleItems = useMemo(() => {
    return items.filter((item) => {
      if (onlyNoise && !isNoiseExtractItem(item)) return false;
      if (activeCategory !== '全部' && item.category !== activeCategory) return false;
      return true;
    });
  }, [items, activeCategory, onlyNoise]);

  const commitCheck = useMemo(
    () => validateCommitSelection({ extractStyle, extractMaterials, items }),
    [extractStyle, extractMaterials, items]
  );

  const step1DisabledReason = previewing
    ? '正在分析标杆原文…'
    : !extractStyle && !extractMaterials
      ? '请至少勾选一项提炼目标'
      : inputTab === 'upload'
        ? !selectedFile
          ? '请先选择 .txt / .md / .docx 原文文件'
          : undefined
        : pasteEffectiveChars < SOURCE_EXTRACT_MIN_CHARS
          ? '请至少输入 150 字代表性样章'
          : undefined;

  async function handleCommit() {
    if (!preview || committing || !commitCheck.ok) return;
    setCommitting(true);
    setErrorMsg('');
    setErrorCode(undefined);
    try {
      const res = await commitSourceExtraction({
        previewId: preview.previewId,
        projectId,
        autoBindToProject: Boolean(projectId && autoBindToProject),
        extractStyle,
        styleName:
          styleName.trim() ||
          preview.stylePreview?.suggestedName ||
          preview.stylePreview?.name ||
          '未命名风格包',
        extractMaterials,
        libraryName: libraryName.trim() || `${preview.sourceName || '标杆原文'}文笔素材库`,
        items: items.map((item) => ({
          tempId: item.tempId,
          selected: item.selected,
          category: item.category,
          text: item.text,
          usage: item.usage,
          painPoints: item.painPoints,
          avoidAiWords: serializeAvoidAiWords(item.avoidAiWords)
        }))
      });

      emitLocalEvent('source_extract_committed', {
        extract_style: extractStyle,
        extract_materials: extractMaterials,
        selected_items: commitCheck.selectedCount,
        bound_to_project: Boolean(res.boundToProject)
      });

      bumpAssetVersion('materials');
      if (projectId) {
        void hydrateWorkspace(projectId);
      }
      onCommitted?.(res);

      if (res.boundToProject && projectId) {
        show(`已生成风格包与 ${commitCheck.selectedCount} 条文笔素材，并自动启用至本书`, {
          type: 'success',
          action: {
            label: '去写作精修',
            onClick: () => navigateCanvas({ panel: 'editor' })
          }
        });
      } else {
        show(`已入库 ${commitCheck.selectedCount} 条文笔素材，可在作品中随时启用`, {
          type: 'success'
        });
      }
      onClose();
    } catch (error) {
      const code = isApiError(error) ? error.code : undefined;
      setErrorCode(code);
      setErrorMsg(getReadableErrorMessage(error));
    } finally {
      setCommitting(false);
    }
  }

  function handleToggleItem(tempId: string) {
    setItems((prev) =>
      prev.map((item) => (item.tempId === tempId ? { ...item, selected: !item.selected } : item))
    );
  }

  function handleUpdateItem(tempId: string, patch: Partial<SourceExtractMaterialItem>) {
    setItems((prev) => prev.map((item) => (item.tempId === tempId ? { ...item, ...patch } : item)));
  }

  function handleSelectVisibleCategory(checked: boolean) {
    const visibleIds = new Set(visibleItems.map((it) => it.tempId));
    setItems((prev) =>
      prev.map((item) => (visibleIds.has(item.tempId) ? { ...item, selected: checked } : item))
    );
  }

  if (!open) return null;

  const avgSentLen =
    preview?.stylePreview?.fingerprint &&
    typeof preview.stylePreview.fingerprint.avgSentenceLen === 'number'
      ? Math.round(preview.stylePreview.fingerprint.avgSentenceLen)
      : null;

  const styleSummaryText =
    preview?.stylePreview?.summary ||
    (typeof preview?.stylePreview?.voiceConstitution?.toneSummary === 'string'
      ? preview.stylePreview.voiceConstitution.toneSummary
      : '');

  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px] dark:bg-black/65"
      role="dialog"
      aria-modal="true"
      aria-labelledby="source-dual-extract-title"
      onClick={() => {
        if (!previewing && !committing) onClose();
      }}
    >
      <div
        className="flex max-h-[88vh] w-[min(94vw,760px)] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-[0_20px_50px_rgba(28,25,23,0.16)] dark:shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-paper px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles size={16} className="shrink-0 text-accent" />
            <h2 id="source-dual-extract-title" className="truncate text-[16px] font-semibold text-ink">
              {step === 1 ? '上传标杆原文一键提炼' : '提炼结果预览与筛选'}
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-2.5">
            <span className="whitespace-nowrap rounded-full border border-border bg-card px-2.5 py-0.5 text-[11px] font-medium text-ink-muted">
              {step === 1 ? '步骤 1/2 · 导入原文' : '步骤 2/2 · 确认入库'}
            </span>
            <button
              type="button"
              onClick={onClose}
              disabled={previewing || committing}
              title={previewing || committing ? '正在处理中，请稍候' : '关闭窗口'}
              aria-label="关闭原文提炼向导"
              className="rounded-lg p-1 text-ink-muted transition hover:bg-track hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {errorMsg && (
            <div className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs text-danger-ink">
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <AlertCircle size={14} className="mt-0.5 shrink-0 text-danger" />
                <span className="leading-5">{errorMsg}</span>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {errorCode === 'EXTRACT_PREVIEW_EXPIRED' && (
                  <button
                    type="button"
                    onClick={() => {
                      setStep(1);
                      setErrorMsg('');
                      setErrorCode(undefined);
                    }}
                    className="whitespace-nowrap rounded-lg border border-danger-border bg-card px-2.5 py-1 text-[11px] font-medium text-danger-ink transition hover:bg-sunken"
                  >
                    重新提炼
                  </button>
                )}
                {errorCode === 'FEATURE_DISABLED' && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      navigateToSettingsSection('feature-flags');
                    }}
                    className="whitespace-nowrap rounded-lg border border-danger-border bg-card px-2.5 py-1 text-[11px] font-medium text-danger-ink transition hover:bg-sunken"
                  >
                    去功能开关
                  </button>
                )}
                {errorCode === 'LLM_NOT_CONFIGURED' && (
                  <button
                    type="button"
                    onClick={() => requestOpenLlmSettings()}
                    className="whitespace-nowrap rounded-lg border border-danger-border bg-card px-2.5 py-1 text-[11px] font-medium text-danger-ink transition hover:bg-sunken"
                  >
                    去配置 API
                  </button>
                )}
              </div>
            </div>
          )}

          {llmFallbackBanner && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-warn-border bg-warn-soft px-3.5 py-2.5 text-xs text-warn-ink">
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" />
                <span className="leading-5">{llmFallbackBanner}</span>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {errorCode === 'FEATURE_DISABLED' ? (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      navigateToSettingsSection('feature-flags');
                    }}
                    className="whitespace-nowrap rounded-lg border border-warn-border bg-card px-2.5 py-1 text-[11px] font-medium text-warn-ink transition hover:bg-sunken"
                  >
                    去功能开关
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => requestOpenLlmSettings()}
                    className="whitespace-nowrap rounded-lg border border-warn-border bg-card px-2.5 py-1 text-[11px] font-medium text-warn-ink transition hover:bg-sunken"
                  >
                    去配置 API
                  </button>
                )}
                {step === 1 && (
                  <button
                    type="button"
                    disabled={previewing}
                    onClick={() => {
                      setMode('rule');
                      setLlmFallbackBanner(null);
                      setErrorMsg('');
                      setErrorCode(undefined);
                      void runPreview('rule');
                    }}
                    className="whitespace-nowrap rounded-lg bg-btn-primary px-2.5 py-1 text-[11px] font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:opacity-45"
                  >
                    改用 0-Token 提取
                  </button>
                )}
              </div>
            </div>
          )}

          {step === 1 ? (
            <>
              <div className="flex items-center gap-1 rounded-xl bg-track p-1">
                <button
                  type="button"
                  onClick={() => {
                    setInputTab('upload');
                    setErrorMsg('');
                  }}
                  className={[
                    'flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition',
                    inputTab === 'upload'
                      ? 'bg-card text-ink shadow-sm'
                      : 'text-ink-secondary hover:text-ink'
                  ].join(' ')}
                >
                  <Upload size={13} />
                  上传文件 (.txt / .md / .docx)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInputTab('paste');
                    setErrorMsg('');
                  }}
                  className={[
                    'flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition',
                    inputTab === 'paste'
                      ? 'bg-card text-ink shadow-sm'
                      : 'text-ink-secondary hover:text-ink'
                  ].join(' ')}
                >
                  <FileText size={13} />
                  粘贴样章原文
                </button>
              </div>

              {inputTab === 'upload' ? (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragActive(false);
                    handleSelectFile(e.dataTransfer.files?.[0]);
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  className={[
                    'cursor-pointer rounded-2xl border-2 border-dashed p-6 text-center transition',
                    dragActive
                      ? 'border-accent bg-accent-soft/60'
                      : 'border-border-strong bg-paper hover:border-accent/60 hover:bg-sunken'
                  ].join(' ')}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".txt,.md,.docx"
                    className="hidden"
                    onChange={(e) => handleSelectFile(e.target.files?.[0])}
                  />
                  <Upload size={22} className="mx-auto text-accent" />
                  <p className="mt-2 text-[13.5px] font-medium text-ink">
                    {selectedFile ? selectedFile.name : '拖拽或点击上传标杆原文（≤ 10MB，≥ 150 字）'}
                  </p>
                  <p className="mt-1 text-xs text-ink-muted">{SOURCE_EXTRACT_UPLOAD_HINT_COPY}</p>
                  <p className="mt-0.5 text-[11px] text-ink-muted">
                    自动识别 UTF-16 / UTF-8 / GB18030 或 Word 纯文本，仅留本机
                  </p>
                  {selectedFile && (
                    <span className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-success-border bg-success-soft px-3 py-0.5 text-[11px] font-medium text-success">
                      <Check size={11} />
                      已就绪 · {(selectedFile.size / 1024).toFixed(1)} KB
                    </span>
                  )}
                </div>
              ) : (
                <div className="space-y-1.5">
                  <textarea
                    ref={textareaRef}
                    value={pasteText}
                    onChange={(e) => {
                      setPasteText(e.target.value);
                      if (errorCode === 'SOURCE_TEXT_TOO_SHORT') {
                        setErrorMsg('');
                        setErrorCode(undefined);
                      }
                    }}
                    rows={7}
                    placeholder="粘贴代表性标杆样章正文（支持弯引号“”、直角引号「」『』与破折号——，不少于 150 字）…"
                    className="w-full resize-y rounded-xl border border-border-strong bg-paper p-3 text-[13.5px] leading-6 text-ink placeholder:text-ink-placeholder outline-none focus:border-accent/60 focus:bg-card"
                  />
                  <div className="flex items-center justify-between text-[11px] text-ink-muted">
                    <span>{SOURCE_EXTRACT_UPLOAD_HINT_COPY}</span>
                    <span
                      className={
                        pasteEffectiveChars >= SOURCE_EXTRACT_MIN_CHARS
                          ? 'font-medium text-success tabular-nums'
                          : 'text-ink-muted tabular-nums'
                      }
                    >
                      当前有效字数：{pasteEffectiveChars.toLocaleString('zh-CN')} / 150 字
                    </span>
                  </div>
                </div>
              )}

              <div className="space-y-2 rounded-xl border border-border bg-paper p-3.5">
                <div className="text-xs font-semibold text-ink">提炼目标（至少勾选 1 项）</div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-xs text-ink transition hover:border-border-strong">
                    <input
                      type="checkbox"
                      checked={extractStyle}
                      onChange={(e) => setExtractStyle(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span>生成作品风格包（节奏指纹与声音宪法）</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-xs text-ink transition hover:border-border-strong">
                    <input
                      type="checkbox"
                      checked={extractMaterials}
                      onChange={(e) => setExtractMaterials(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span>提炼 6 类结构化文笔素材库</span>
                  </label>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-ink">提炼模式</div>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('rule');
                      setLlmFallbackBanner(null);
                    }}
                    className={[
                      'rounded-xl border p-3 text-left transition',
                      mode === 'rule'
                        ? 'border-accent bg-accent-soft'
                        : 'border-border bg-paper hover:border-border-strong hover:bg-sunken'
                    ].join(' ')}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-ink">0-Token 规则快速提取</span>
                      <span className="rounded-full border border-success-border bg-success-soft px-2 py-0.5 text-[10px] font-medium text-success">
                        免费离线
                      </span>
                    </div>
                    <p className="mt-1 text-[11.5px] leading-5 text-ink-secondary">
                      免费离线，毫秒提取风格指纹与 6 类高质感片段
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (!llmFlagEnabled) {
                        setErrorCode('FEATURE_DISABLED');
                        setErrorMsg('该功能已在设置中被关闭，如需使用请先前往开启');
                        return;
                      }
                      setMode('llm');
                    }}
                    title={!llmFlagEnabled ? '已在功能开关关闭 AI 深度提炼' : '使用模型提炼描写技法与避雷词'}
                    className={[
                      'rounded-xl border p-3 text-left transition',
                      mode === 'llm'
                        ? 'border-accent bg-accent-soft'
                        : 'border-border bg-paper hover:border-border-strong hover:bg-sunken',
                      !llmFlagEnabled ? 'opacity-65' : ''
                    ].join(' ')}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-ink">LLM 深度技法提炼</span>
                      <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[10px] font-medium text-ink-muted">
                        ≤ 40 段
                      </span>
                    </div>
                    <p className="mt-1 text-[11.5px] leading-5 text-ink-secondary">
                      最多精提 40 段，附描写技法与避雷词，消耗少量额度
                    </p>
                  </button>
                </div>

                {hasApiKey === false && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-parchment px-3 py-2 text-[11.5px] text-ink-secondary">
                    <span>{SOURCE_EXTRACT_NO_KEY_COPY}</span>
                    <button
                      type="button"
                      onClick={() => requestOpenLlmSettings()}
                      className="shrink-0 whitespace-nowrap font-medium text-accent hover:underline"
                    >
                      去配置 API
                    </button>
                  </div>
                )}

                {!llmFlagEnabled && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-warn-border bg-warn-soft px-3 py-2 text-[11.5px] text-warn-ink">
                    <span>已在功能开关关闭 AI 深度提炼，当前默认走免费的 0-Token 规则快速提取。</span>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        navigateToSettingsSection('feature-flags');
                      }}
                      className="shrink-0 whitespace-nowrap rounded-lg border border-warn-border bg-card px-2 py-0.5 text-[11px] font-medium text-warn-ink hover:bg-sunken"
                    >
                      去功能开关
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="grid gap-3 rounded-xl border border-border bg-paper p-3.5 sm:grid-cols-2">
                {extractStyle && (
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-ink-secondary">
                      风格包名称
                    </span>
                    <input
                      value={styleName}
                      onChange={(e) => setStyleName(e.target.value)}
                      placeholder="例如：民国冷峻短句"
                      className="w-full rounded-lg border border-border-strong bg-card px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent/60"
                    />
                  </label>
                )}
                {extractMaterials && (
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-medium text-ink-secondary">
                      文笔素材库名称
                    </span>
                    <input
                      value={libraryName}
                      onChange={(e) => setLibraryName(e.target.value)}
                      placeholder="例如：雾港描写素材集"
                      className="w-full rounded-lg border border-border-strong bg-card px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent/60"
                    />
                  </label>
                )}
                {extractStyle && preview?.stylePreview && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-muted sm:col-span-2">
                    <span className="rounded-full border border-accent-border bg-accent-soft px-2 py-0.5 font-medium text-accent">
                      风格摘要
                    </span>
                    {avgSentLen !== null && <span>均句约 {avgSentLen} 字</span>}
                    {styleSummaryText && <span className="truncate">{styleSummaryText}</span>}
                    <span>有效样本 {preview.charCount.toLocaleString('zh-CN')} 字</span>
                  </div>
                )}
              </div>

              {extractMaterials && (
                <>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(['全部', ...STANDARD_MATERIAL_CATEGORIES] as const).map((cat) => {
                      const active = activeCategory === cat;
                      const cnt = categoryCountMap[cat] ?? 0;
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setActiveCategory(cat)}
                          className={[
                            'whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium transition',
                            active
                              ? 'border-accent bg-accent-soft text-accent'
                              : 'border-border bg-paper text-ink-secondary hover:bg-sunken hover:text-ink'
                          ].join(' ')}
                        >
                          {cat} ({cnt})
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-parchment px-3 py-2 text-[11.5px]">
                    <div className="flex flex-wrap items-center gap-2 text-ink-secondary">
                      <span className="font-medium text-ink tabular-nums">
                        已选 {commitCheck.selectedCount} / {items.length} 条
                      </span>
                      {noiseCount > 0 && (
                        <span className="text-ink-muted">
                          已自动剔除 {noiseCount} 条过短或含 AI 腔片段，可按需手动勾选
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setOnlyNoise((v) => !v)}
                        className={[
                          'inline-flex items-center gap-1 whitespace-nowrap rounded-lg border px-2 py-1 text-[11px] font-medium transition',
                          onlyNoise
                            ? 'border-warn-border bg-warn-soft text-warn-ink'
                            : 'border-border bg-card text-ink-secondary hover:bg-sunken'
                        ].join(' ')}
                      >
                        <Filter size={11} />
                        仅看噪点 ({noiseCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setItems((prev) => uncheckAllNoiseItems(prev))}
                        className="whitespace-nowrap rounded-lg border border-border bg-card px-2 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
                      >
                        取消勾选全部噪点
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectVisibleCategory(true)}
                        className="whitespace-nowrap rounded-lg border border-border bg-card px-2 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
                      >
                        全选当前视图
                      </button>
                    </div>
                  </div>

                  {commitCheck.selectedCount > SOURCE_EXTRACT_MAX_COMMIT_ITEMS && (
                    <div className="rounded-xl border border-warn-border bg-warn-soft px-3.5 py-2 text-xs text-warn-ink">
                      单次入库上限为 {SOURCE_EXTRACT_MAX_COMMIT_ITEMS} 条素材（当前已选{' '}
                      {commitCheck.selectedCount} 条），请取消勾选部分条目后再提交。
                    </div>
                  )}

                  <div className="space-y-2">
                    {visibleItems.map((item) => {
                      const noise = isNoiseExtractItem(item);
                      const isEditing = editingId === item.tempId;
                      return (
                        <div
                          key={item.tempId}
                          className={[
                            'rounded-xl border p-3 transition',
                            noise
                              ? 'border-warn-border/80 bg-warn-soft/50'
                              : item.selected
                                ? 'border-border bg-paper'
                                : 'border-border/70 bg-parchment/50 opacity-75'
                          ].join(' ')}
                        >
                          <div className="flex items-start gap-2.5">
                            <input
                              type="checkbox"
                              checked={item.selected}
                              onChange={() => handleToggleItem(item.tempId)}
                              className="mt-1 shrink-0 accent-[var(--accent)]"
                            />
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {isEditing ? (
                                    <select
                                      value={item.category}
                                      onChange={(e) =>
                                        handleUpdateItem(item.tempId, { category: e.target.value })
                                      }
                                      className="rounded-lg border border-border-strong bg-card px-2 py-0.5 text-[11px] font-medium text-ink outline-none"
                                    >
                                      {STANDARD_MATERIAL_CATEGORIES.map((cat) => (
                                        <option key={cat} value={cat}>
                                          {cat}
                                        </option>
                                      ))}
                                    </select>
                                  ) : (
                                    <span className="rounded-full border border-accent-border bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent">
                                      {item.category}
                                    </span>
                                  )}
                                  <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[10.5px] text-ink-muted tabular-nums">
                                    质量分 {Math.round(item.qualityScore ?? 0)}
                                  </span>
                                  {noise && (
                                    <span className="rounded-full border border-warn-border bg-warn-soft px-2 py-0.5 text-[10.5px] font-medium text-warn-ink">
                                      疑似噪点{item.noiseReason ? ` · ${item.noiseReason}` : ''}
                                    </span>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setEditingId(isEditing ? null : item.tempId)}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-medium text-ink-secondary transition hover:bg-track hover:text-ink"
                                >
                                  <Pencil size={11} />
                                  {isEditing ? '完成' : '编辑'}
                                </button>
                              </div>

                              {isEditing ? (
                                <div className="space-y-1.5 pt-1">
                                  <input
                                    value={item.usage}
                                    onChange={(e) =>
                                      handleUpdateItem(item.tempId, { usage: e.target.value })
                                    }
                                    placeholder="技法说明（例如：用动作停顿替代直白情绪）"
                                    className="w-full rounded-lg border border-border-strong bg-card px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent/60"
                                  />
                                  <textarea
                                    value={item.text}
                                    onChange={(e) =>
                                      handleUpdateItem(item.tempId, { text: e.target.value })
                                    }
                                    rows={2}
                                    className="w-full resize-y rounded-lg border border-border-strong bg-card p-2 text-xs leading-5 text-ink outline-none focus:border-accent/60"
                                  />
                                </div>
                              ) : (
                                <>
                                  {item.usage && (
                                    <p className="text-xs font-medium text-ink">技法：{item.usage}</p>
                                  )}
                                  <p className="text-xs leading-5 text-ink-secondary">
                                    原文摘录：“{item.text}”
                                  </p>
                                </>
                              )}

                              {(() => {
                                const avoidWords = normalizeAvoidAiWords(item.avoidAiWords);
                                if (avoidWords.length === 0) return null;
                                return (
                                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                    <span className="text-[10.5px] text-ink-muted">可替换 AI 套话：</span>
                                    {avoidWords.slice(0, 4).map((w) => (
                                      <span
                                        key={w}
                                        className="rounded border border-border bg-card px-1.5 py-0.5 text-[10.5px] text-ink-muted"
                                      >
                                        {w}
                                      </span>
                                    ))}
                                  </div>
                                );
                              })()}
                            </div>
                          </div>
                        </div>
                      );
                    })}

                    {visibleItems.length === 0 && (
                      <div className="rounded-xl border border-dashed border-border-strong py-8 text-center text-xs text-ink-muted">
                        当前筛选条件下没有素材条目，可切换分类或关闭「仅看噪点」查看全部。
                      </div>
                    )}
                  </div>
                </>
              )}

              {projectId && (
                <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-border bg-paper px-3.5 py-2.5 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={autoBindToProject}
                    onChange={(e) => setAutoBindToProject(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>
                    入库后自动绑定并启用至当前书稿{projectName ? `《${projectName}》` : ''}
                  </span>
                </label>
              )}
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-paper px-5 py-3">
          {step === 2 ? (
            <button
              type="button"
              disabled={committing}
              onClick={() => {
                setStep(1);
                setErrorMsg('');
                setErrorCode(undefined);
              }}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:opacity-45"
            >
              <ArrowLeft size={13} />
              返回修改
            </button>
          ) : (
            <span className="text-[11px] text-ink-muted">纯本地解析，不向第三方上传原文</span>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={previewing || committing}
              onClick={onClose}
              className="whitespace-nowrap rounded-xl border border-border bg-card px-3.5 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:opacity-45"
            >
              取消
            </button>

            {step === 1 ? (
              <button
                type="button"
                disabled={Boolean(step1DisabledReason)}
                title={step1DisabledReason ?? '解析标杆原文并预览提炼结果'}
                onClick={() => void runPreview()}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-btn-primary px-4 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {previewing && <Loader2 size={13} className="animate-spin" />}
                {previewing ? '正在分析原文…' : '开始分析预览 →'}
              </button>
            ) : (
              <button
                type="button"
                disabled={committing || !commitCheck.ok}
                title={!commitCheck.ok ? commitCheck.reason : '提交入库'}
                onClick={() => void handleCommit()}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-btn-primary px-4 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {committing && <Loader2 size={13} className="animate-spin" />}
                {projectId && autoBindToProject
                  ? `确认入库并启用至当前书稿${extractMaterials ? ` (${commitCheck.selectedCount}条)` : ''}`
                  : `确认入库${extractMaterials ? ` (${commitCheck.selectedCount}条)` : ''}`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
