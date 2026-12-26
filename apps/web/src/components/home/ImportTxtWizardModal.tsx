'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowUpFromLine,
  Check,
  FileText,
  Info,
  Loader2,
  Pencil,
  Upload,
  X
} from 'lucide-react';
import {
  commitImportTxt,
  emitLocalEvent,
  getReadableErrorMessage,
  isApiError,
  previewImportTxt
} from '@/lib/api/writer-agent-api';
import { ESCAPE_PRIORITY, useModalEscape } from '@/lib/modal-escape-stack';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import type {
  TxtImportCommitChapter,
  TxtImportPreviewChapter,
  TxtImportPreviewResponse
} from '@/types/workspace';

export const TXT_IMPORT_MAX_BYTES = 10 * 1024 * 1024;
export const TXT_IMPORT_UPLOAD_HINT =
  '支持 UTF-16 / UTF-8 / GB18030 中文 .txt，单文件 ≤ 10 MB，最多 2000 章';
export const TXT_IMPORT_NO_TOKEN_BURN_COPY =
  '导入后默认以草稿入库，不会一次性消耗 AI 额度生成全书摘要。';
export const TXT_IMPORT_SHORT_WARNING_COPY =
  '字数较少，疑似目录或感言，可取消勾选跳过';
export const TXT_IMPORT_LONG_WARNING_COPY =
  '单章超过 2 万字，建议确认是否漏拆';

const NOTICE_TITLE_RE = /(?:上架感言|完本感言|请假条|目录|内容简介|作者的话|感言|公告)/;

export type EditablePreviewChapter = TxtImportPreviewChapter & {
  included: boolean;
  /** 被向上合并进本章的原始章节项（提交 commit 时按原序以 mergeWithPrev=true 展开）。 */
  mergedChildren: Array<{
    tempId: string;
    title: string;
    volumeTitle?: string | null;
    charCount: number;
  }>;
};

/** 0 请求前端预检：拦截非 .txt、空文件与 > 10MB 文件，并记录脱敏安全事件。 */
export function preflightTxtImportFile(
  file: Pick<File, 'name' | 'size'>
): { ok: true } | { ok: false; code: string; message: string } {
  const lower = (file.name || '').toLowerCase().trim();
  if (!lower.endsWith('.txt')) {
    emitLocalEvent('security_guard_triggered', { guard: 'upload_ext', http_status: 400 });
    return {
      ok: false,
      code: 'UPLOAD_INVALID_TYPE',
      message: '仅支持上传 .txt 格式文本文件'
    };
  }
  if (file.size <= 0) {
    return {
      ok: false,
      code: 'IMPORT_EMPTY_FILE',
      message: '文件内容为空，没有检测到可导入的小说正文'
    };
  }
  if (file.size > TXT_IMPORT_MAX_BYTES) {
    emitLocalEvent('security_guard_triggered', { guard: 'upload_limit', http_status: 413 });
    return {
      ok: false,
      code: 'UPLOAD_TOO_LARGE',
      message: '文件超过 10MB 上限，请拆分后再上传'
    };
  }
  return { ok: true };
}

export function isShortOrNoticePreviewChapter(
  chapter: Pick<TxtImportPreviewChapter, 'title' | 'charCount' | 'isShortOrNotice'>
): boolean {
  if (chapter.isShortOrNotice) return true;
  if (chapter.charCount < 50) return true;
  return NOTICE_TITLE_RE.test(chapter.title || '');
}

export function isOverlongPreviewChapter(
  chapter: Pick<TxtImportPreviewChapter, 'charCount'>
): boolean {
  return chapter.charCount > 20_000;
}

export function toEditablePreviewChapters(
  chapters: ReadonlyArray<TxtImportPreviewChapter>
): EditablePreviewChapter[] {
  return chapters.map((ch) => ({
    ...ch,
    included: true,
    mergedChildren: []
  }));
}

/** B-05 P0：一键取消勾选全部疑似目录/感言/短章条目。 */
export function uncheckShortOrNoticeChapters(
  items: ReadonlyArray<EditablePreviewChapter>
): EditablePreviewChapter[] {
  return items.map((item) =>
    isShortOrNoticePreviewChapter(item) ? { ...item, included: false } : item
  );
}

/**
 * B-05 P0：将第 `index` 章（index >= 1）向上合并至第 `index - 1` 章，
 * 累加字数并记录 `mergedChildren` 以便提交时携带 `mergeWithPrev: true` 无损拼接正文。
 */
export function mergePreviewChapterUp(
  items: ReadonlyArray<EditablePreviewChapter>,
  index: number
): EditablePreviewChapter[] {
  if (index <= 0 || index >= items.length) return [...items];
  const prev = items[index - 1];
  const curr = items[index];
  const mergedNode: EditablePreviewChapter = {
    ...prev,
    charCount: prev.charCount + curr.charCount,
    isShortOrNotice: prev.isShortOrNotice && prev.charCount + curr.charCount < 50,
    mergedChildren: [
      ...prev.mergedChildren,
      {
        tempId: curr.tempId,
        title: curr.title,
        volumeTitle: curr.volumeTitle ?? null,
        charCount: curr.charCount
      },
      ...curr.mergedChildren
    ]
  };
  return [...items.slice(0, index - 1), mergedNode, ...items.slice(index + 1)];
}

/** 展开为后端 `POST /api/projects/import-txt/commit` 所需的 `TxtImportCommitChapter[]`。 */
export function buildCommitChaptersPayload(
  items: ReadonlyArray<EditablePreviewChapter>
): TxtImportCommitChapter[] {
  const out: TxtImportCommitChapter[] = [];
  for (const item of items) {
    out.push({
      tempId: item.tempId,
      included: item.included,
      title: item.title.trim() || '未命名章节',
      volumeTitle: item.volumeTitle ?? null,
      mergeWithPrev: false
    });
    for (const child of item.mergedChildren) {
      out.push({
        tempId: child.tempId,
        included: item.included,
        title: child.title,
        volumeTitle: item.volumeTitle ?? child.volumeTitle ?? null,
        mergeWithPrev: true
      });
    }
  }
  return out;
}

type Props = {
  open: boolean;
  onClose: () => void;
};

export function ImportTxtWizardModal({ open, onClose }: Props) {
  const router = useRouter();
  const { applyWorkspace } = useWorkspaceStore();
  const { show } = useToast();

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [step, setStep] = useState<1 | 2>(1);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fallbackSplitMode, setFallbackSplitMode] = useState<'auto_3000' | 'single'>('auto_3000');
  const [previewing, setPreviewing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [errorCode, setErrorCode] = useState<string | undefined>(undefined);

  const [preview, setPreview] = useState<TxtImportPreviewResponse | null>(null);
  const [bookName, setBookName] = useState('');
  const [genre, setGenre] = useState('');
  const [items, setItems] = useState<EditablePreviewChapter[]>([]);
  const [renamingTempId, setRenamingTempId] = useState<string | null>(null);

  const resetWizard = useCallback(() => {
    setStep(1);
    setSelectedFile(null);
    setFallbackSplitMode('auto_3000');
    setPreviewing(false);
    setCommitting(false);
    setDragActive(false);
    setErrorMsg('');
    setErrorCode(undefined);
    setPreview(null);
    setBookName('');
    setGenre('');
    setItems([]);
    setRenamingTempId(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, []);

  useEffect(() => {
    if (open) {
      resetWizard();
    }
  }, [open, resetWizard]);

  useModalEscape(open, onClose, {
    id: 'import-txt-wizard-modal',
    priority: ESCAPE_PRIORITY.MODAL,
    canClose: !committing && !previewing
  });

  const runPreview = useCallback(
    async (file: File, mode: 'auto_3000' | 'single') => {
      setPreviewing(true);
      setErrorMsg('');
      setErrorCode(undefined);
      try {
        const res = await previewImportTxt(file, {
          fallbackSplitChars: mode === 'single' ? 0 : 3000
        });
        setPreview(res);
        setBookName((prev) => prev || res.bookName || file.name.replace(/\.txt$/i, ''));
        setItems(toEditablePreviewChapters(res.chapters ?? []));
        setStep(2);
        emitLocalEvent('txt_import_previewed', {
          encoding: res.encoding || 'unknown',
          total_chars: res.totalChars ?? 0,
          volume_count: res.volumeCount ?? 0,
          chapter_count: res.chapterCount ?? res.chapters.length,
          warning_count:
            res.warningCount ??
            res.chapters.filter(
              (c) => Boolean(c.warning) || isShortOrNoticePreviewChapter(c) || isOverlongPreviewChapter(c)
            ).length,
          used_fallback_split: Boolean(res.usedFallbackSplit)
        });
      } catch (error) {
        if (isApiError(error)) {
          setErrorCode(error.code);
          if (error.code === 'IMPORT_CHAPTER_LIMIT_EXCEEDED') {
            emitLocalEvent('security_guard_triggered', {
              guard: 'import_chapter_limit',
              http_status: error.status
            });
          }
        }
        setErrorMsg(getReadableErrorMessage(error));
        if (fileInputRef.current) fileInputRef.current.value = '';
      } finally {
        setPreviewing(false);
      }
    },
    []
  );

  function handleSelectFile(file: File | null | undefined) {
    if (!file || previewing || committing) return;
    setErrorMsg('');
    setErrorCode(undefined);
    const check = preflightTxtImportFile(file);
    if (!check.ok) {
      setErrorCode(check.code);
      setErrorMsg(check.message);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setSelectedFile(file);
    setBookName('');
    void runPreview(file, fallbackSplitMode);
  }

  function handleSwitchFallbackMode(nextMode: 'auto_3000' | 'single') {
    setFallbackSplitMode(nextMode);
    if (selectedFile && !previewing && !committing) {
      void runPreview(selectedFile, nextMode);
    }
  }

  function handleToggleInclude(tempId: string) {
    setItems((prev) =>
      prev.map((item) => (item.tempId === tempId ? { ...item, included: !item.included } : item))
    );
  }

  function handleRename(tempId: string, nextTitle: string) {
    setItems((prev) =>
      prev.map((item) => (item.tempId === tempId ? { ...item, title: nextTitle } : item))
    );
  }

  function handleMergeUp(index: number) {
    setItems((prev) => mergePreviewChapterUp(prev, index));
    setRenamingTempId(null);
  }

  const includedItems = useMemo(() => items.filter((item) => item.included), [items]);
  const shortNoticeCount = useMemo(
    () => items.filter((item) => item.included && isShortOrNoticePreviewChapter(item)).length,
    [items]
  );
  const includedTotalChars = useMemo(
    () => includedItems.reduce((sum, item) => sum + item.charCount, 0),
    [includedItems]
  );
  const volumeSetCount = useMemo(() => {
    const vols = new Set<string>();
    for (const item of includedItems) {
      if (item.volumeTitle?.trim()) vols.add(item.volumeTitle.trim());
    }
    return vols.size;
  }, [includedItems]);

  const commitDisabledReason = committing
    ? '正在创建作品并写入章节…'
    : previewing
      ? '正在解析文件…'
      : !bookName.trim()
        ? '请先填写书名'
        : includedItems.length === 0
          ? '请至少勾选 1 个要导入的章节'
          : undefined;

  async function handleCommit() {
    if (!preview || commitDisabledReason) return;
    setCommitting(true);
    setErrorMsg('');
    setErrorCode(undefined);
    try {
      const chaptersPayload = buildCommitChaptersPayload(items);
      const ws = await commitImportTxt({
        previewId: preview.previewId,
        name: bookName.trim(),
        genre: genre.trim() || undefined,
        chapters: chaptersPayload
      });
      emitLocalEvent('txt_import_committed', {
        ok: true,
        volume_count: volumeSetCount,
        included_chapters: includedItems.length,
        skipped_chapters: items.length - includedItems.length,
        total_chars: includedTotalChars
      });
      applyWorkspace(ws);
      show(`已导入《${ws.project.name}》（共 ${includedItems.length} 章），现在可以继续创作了`, {
        type: 'success'
      });
      onClose();
      router.push(`/projects/${ws.project.id}`);
    } catch (error) {
      const code = isApiError(error) ? error.code : 'UNKNOWN';
      setErrorCode(code);
      setErrorMsg(getReadableErrorMessage(error));
      emitLocalEvent('txt_import_committed', {
        ok: false,
        volume_count: volumeSetCount,
        included_chapters: includedItems.length,
        skipped_chapters: items.length - includedItems.length,
        total_chars: includedTotalChars,
        error_code: code
      });
    } finally {
      setCommitting(false);
    }
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px] dark:bg-black/65"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-txt-modal-title"
      onClick={() => {
        if (!committing && !previewing) onClose();
      }}
    >
      <div
        className="flex max-h-[86vh] w-[min(94vw,680px)] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-[0_20px_50px_rgba(28,25,23,0.16)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶部固定头 */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
              <Upload size={17} />
            </span>
            <div>
              <h2 id="import-txt-modal-title" className="text-[16px] font-semibold text-ink">
                导入旧稿开书（.txt）
              </h2>
              <p className="text-xs text-ink-muted">
                步骤 {step}/2 · {step === 1 ? '选择文本文件并自动识别卷章' : '预览微调并确认入库'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={committing || previewing}
            aria-label="关闭导入旧稿弹窗"
            title={committing || previewing ? '处理中，请稍候' : '关闭'}
            className="rounded-lg p-1.5 text-ink-muted transition hover:bg-parchment hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
          >
            <X size={15} />
          </button>
        </div>

        {/* 中部内容区 */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {errorMsg && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-5 text-danger-ink">
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <AlertCircle size={14} className="mt-0.5 shrink-0 text-danger" />
                <span className="break-words">{errorMsg}</span>
              </div>
              {errorCode === 'IMPORT_PREVIEW_EXPIRED' && (
                <button
                  type="button"
                  onClick={() => {
                    setStep(1);
                    setErrorMsg('');
                    setErrorCode(undefined);
                  }}
                  className="shrink-0 rounded-lg border border-danger-border bg-card px-2.5 py-1 text-[11px] font-medium text-danger transition hover:bg-danger-soft"
                >
                  重新选文件
                </button>
              )}
            </div>
          )}

          {step === 1 ? (
            <div className="space-y-4">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  const dropped = e.dataTransfer.files?.[0];
                  handleSelectFile(dropped);
                }}
                onClick={() => !previewing && fileInputRef.current?.click()}
                className={[
                  'flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-12 text-center transition',
                  dragActive
                    ? 'border-accent bg-accent-soft/50'
                    : 'border-border-strong bg-paper hover:border-accent/60 hover:bg-sunken'
                ].join(' ')}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,text/plain"
                  className="hidden"
                  onChange={(e) => handleSelectFile(e.target.files?.[0])}
                />
                {previewing ? (
                  <div className="space-y-3">
                    <Loader2 size={28} className="mx-auto animate-spin text-accent" />
                    <div className="text-sm font-medium text-ink">正在识别编码与分卷分章…</div>
                    <div className="mx-auto h-1.5 w-48 overflow-hidden rounded-full bg-track">
                      <div className="h-full w-2/3 animate-pulse rounded-full bg-accent" />
                    </div>
                  </div>
                ) : (
                  <>
                    <span className="grid size-12 place-items-center rounded-2xl bg-accent-soft text-accent">
                      <FileText size={22} />
                    </span>
                    <div className="mt-3 text-sm font-semibold text-ink">
                      点击选择或拖拽老书 .txt 文件到此处
                    </div>
                    <p className="mt-1.5 text-xs text-ink-muted">{TXT_IMPORT_UPLOAD_HINT}</p>
                    <p className="mt-2 text-[11px] text-ink-muted">
                      自动兼容中文全角数字、001 标题、楔子/序章，并内置对话防误切护栏
                    </p>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* 书名、题材与编码元信息 */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                <label className="block space-y-1 sm:col-span-5">
                  <span className="block text-[11px] font-medium text-ink-secondary">
                    书名 <span className="text-accent">*</span>
                  </span>
                  <input
                    value={bookName}
                    onChange={(e) => setBookName(e.target.value)}
                    disabled={committing}
                    placeholder="填写作品书名"
                    className="w-full rounded-xl border border-border-strong bg-paper px-3 py-1.5 text-[13px] font-medium text-ink outline-none focus:border-accent/60 focus:bg-card"
                  />
                </label>
                <label className="block space-y-1 sm:col-span-4">
                  <span className="block text-[11px] font-medium text-ink-secondary">题材（选填）</span>
                  <input
                    value={genre}
                    onChange={(e) => setGenre(e.target.value)}
                    disabled={committing}
                    placeholder="例如：都市悬疑、玄幻修仙"
                    className="w-full rounded-xl border border-border-strong bg-paper px-3 py-1.5 text-[13px] text-ink outline-none focus:border-accent/60 focus:bg-card"
                  />
                </label>
                <div className="flex flex-col justify-end sm:col-span-3">
                  <div className="rounded-xl border border-border bg-parchment px-2.5 py-1.5 text-[11px] text-ink-secondary">
                    <div className="font-mono font-medium text-ink">
                      编码：{preview?.encoding || 'UTF-8'}
                    </div>
                    <div className="text-ink-muted">
                      约 {includedTotalChars.toLocaleString('zh-CN')} 字
                    </div>
                  </div>
                </div>
              </div>

              {/* 无标准章节标题兜底切换（OPS C-46） */}
              {Boolean(preview && (preview.usedFallbackSplit || preview.hasDetectedHeadings === false)) && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn-border bg-warn-soft px-3.5 py-2.5 text-xs text-warn-ink">
                  <span className="font-medium">未检测到标准章节标题，请选择切分方式：</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={previewing || committing}
                      onClick={() => handleSwitchFallbackMode('single')}
                      className={[
                        'rounded-lg border px-2.5 py-1 text-[11px] font-medium transition',
                        fallbackSplitMode === 'single'
                          ? 'border-accent-border bg-card text-accent'
                          : 'border-warn-border bg-transparent text-warn-ink hover:bg-card/60'
                      ].join(' ')}
                    >
                      作为单章导入
                    </button>
                    <button
                      type="button"
                      disabled={previewing || committing}
                      onClick={() => handleSwitchFallbackMode('auto_3000')}
                      className={[
                        'rounded-lg border px-2.5 py-1 text-[11px] font-medium transition',
                        fallbackSplitMode === 'auto_3000'
                          ? 'border-accent-border bg-card text-accent'
                          : 'border-warn-border bg-transparent text-warn-ink hover:bg-card/60'
                      ].join(' ')}
                    >
                      按约 3,000 字自然段自动切章
                    </button>
                  </div>
                </div>
              )}

              {/* 预览统计与 P0 批操作条 */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-paper px-3.5 py-2 text-xs">
                <span className="text-ink-secondary">
                  识别结果：共 <strong className="text-ink">{volumeSetCount}</strong> 卷 ·{' '}
                  <strong className="text-ink">{items.length}</strong> 章（已选{' '}
                  <strong className="text-accent">{includedItems.length}</strong> 章）
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={committing || items.length === 0}
                    onClick={() => setItems((prev) => prev.map((it) => ({ ...it, included: true })))}
                    className="whitespace-nowrap rounded-lg border border-border bg-card px-2.5 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:opacity-45"
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    disabled={committing || shortNoticeCount === 0}
                    title={
                      shortNoticeCount === 0
                        ? '当前没有已勾选的疑似目录/感言短章'
                        : `取消勾选 ${shortNoticeCount} 条疑似目录、感言或不足 50 字短章`
                    }
                    onClick={() => setItems((prev) => uncheckShortOrNoticeChapters(prev))}
                    className="whitespace-nowrap rounded-lg border border-accent-border bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-accent-soft/80 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    取消勾选疑似目录/感言短章
                  </button>
                </div>
              </div>

              {/* 章节预览列表 */}
              <div className="max-h-[300px] space-y-1.5 overflow-y-auto rounded-xl border border-border bg-paper p-2.5">
                {items.map((item, idx) => {
                  const prevVol = idx > 0 ? items[idx - 1].volumeTitle ?? null : null;
                  const currVol = item.volumeTitle ?? null;
                  const showVolDivider = Boolean(currVol && currVol !== prevVol);
                  const isShort = isShortOrNoticePreviewChapter(item);
                  const isLong = isOverlongPreviewChapter(item);
                  const warningText =
                    item.warning ||
                    (isShort
                      ? TXT_IMPORT_SHORT_WARNING_COPY
                      : isLong
                        ? TXT_IMPORT_LONG_WARNING_COPY
                        : null);
                  const isRenaming = renamingTempId === item.tempId;

                  return (
                    <div key={item.tempId} className="space-y-1.5">
                      {showVolDivider && (
                        <div className="flex items-center gap-2 px-1 pt-1.5 text-[11px] font-semibold text-accent">
                          <span className="shrink-0">{currVol}</span>
                          <span className="h-px flex-1 bg-accent-border/80" />
                        </div>
                      )}
                      <div
                        className={[
                          'rounded-xl border px-3 py-2 transition',
                          item.included
                            ? 'border-border bg-card'
                            : 'border-border/60 bg-parchment/50 opacity-65'
                        ].join(' ')}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="checkbox"
                            checked={item.included}
                            disabled={committing}
                            onChange={() => handleToggleInclude(item.tempId)}
                            aria-label={`选择导入 ${item.title}`}
                            className="size-3.5 shrink-0 rounded accent-accent"
                          />

                          {isRenaming ? (
                            <div className="flex min-w-0 flex-1 items-center gap-1">
                              <input
                                autoFocus
                                value={item.title}
                                onChange={(e) => handleRename(item.tempId, e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === 'Escape') {
                                    e.preventDefault();
                                    setRenamingTempId(null);
                                  }
                                }}
                                onBlur={() => setRenamingTempId(null)}
                                className="min-w-0 flex-1 rounded-lg border border-accent/60 bg-paper px-2 py-0.5 text-xs font-medium text-ink outline-none"
                              />
                              <button
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => setRenamingTempId(null)}
                                aria-label="完成重命名"
                                className="rounded p-1 text-success hover:bg-success-soft"
                              >
                                <Check size={12} />
                              </button>
                            </div>
                          ) : (
                            <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink">
                              {item.title}
                            </span>
                          )}

                          <span className="shrink-0 font-mono text-[11px] text-ink-muted">
                            {item.charCount.toLocaleString('zh-CN')} 字
                          </span>

                          {item.mergedChildren.length > 0 && (
                            <span className="shrink-0 rounded-full border border-success-border bg-success-soft px-1.5 py-0.5 text-[10px] font-medium text-success">
                              已合并 {item.mergedChildren.length} 段
                            </span>
                          )}

                          <div className="flex shrink-0 items-center gap-1">
                            {idx > 0 && (
                              <button
                                type="button"
                                disabled={committing}
                                onClick={() => handleMergeUp(idx)}
                                title="将本章正文拼接至上一章末尾并移除本条"
                                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-paper px-2 py-0.5 text-[11px] font-medium text-ink-secondary transition hover:border-accent-border hover:bg-accent-soft hover:text-accent disabled:opacity-45"
                              >
                                <ArrowUpFromLine size={11} />
                                合并至上一章
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={committing}
                              onClick={() =>
                                setRenamingTempId(isRenaming ? null : item.tempId)
                              }
                              title="重命名章节标题"
                              aria-label={`重命名 ${item.title}`}
                              className="rounded-lg p-1 text-ink-muted transition hover:bg-parchment hover:text-ink disabled:opacity-45"
                            >
                              <Pencil size={11} />
                            </button>
                          </div>
                        </div>

                        {warningText && (
                          <div className="mt-1.5 flex items-start gap-1.5 text-[11px] text-warn-ink">
                            <AlertTriangle size={12} className="mt-0.5 shrink-0 text-warn" />
                            <span>{warningText}</span>
                          </div>
                        )}

                        {item.previewSnippet && (
                          <p className="mt-1 truncate text-[11px] text-ink-muted">
                            前文：{item.previewSnippet}
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })}
                {items.length === 0 && (
                  <div className="py-8 text-center text-xs text-ink-muted">
                    未解析出任何可导入章节，请返回重新选择文件。
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 底部固定栏 */}
        <div className="shrink-0 border-t border-border bg-paper px-5 py-3">
          {step === 2 && (
            <div className="mb-2.5 flex items-center gap-1.5 text-[11px] text-ink-secondary">
              <Info size={12} className="shrink-0 text-accent" />
              <span>{TXT_IMPORT_NO_TOKEN_BURN_COPY}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {step === 2 ? (
              <button
                type="button"
                disabled={committing || previewing}
                onClick={() => {
                  setStep(1);
                  setErrorMsg('');
                  setErrorCode(undefined);
                }}
                className="inline-flex items-center gap-1 rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
              >
                <ArrowLeft size={12} />
                重新选文件
              </button>
            ) : (
              <span className="text-[11px] text-ink-muted">仅在本机 SQLite 事务入库，零云端上传</span>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={committing || previewing}
                className="rounded-xl border border-border bg-card px-3.5 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
              >
                取消
              </button>
              {step === 2 && (
                <button
                  type="button"
                  onClick={() => void handleCommit()}
                  disabled={Boolean(commitDisabledReason)}
                  title={commitDisabledReason ?? `导入 ${includedItems.length} 章并立即进入工作台`}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-btn-primary px-4 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {committing ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                  <span>
                    {committing
                      ? '正在创建作品并写入章节…'
                      : `确认导入并开书 (${includedItems.length}章)`}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
