'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Download, FileCode2, FileText, Loader2, RefreshCw, X } from 'lucide-react';
import {
  downloadProjectExport,
  getReadableErrorMessage,
  getWorkspace,
  listVolumes
} from '@/lib/api/writer-agent-api';
import type { ChapterSummary } from '@/types/workspace';
import { useToast } from '@/components/ui/toast';
import { isConfirmDialogOpen } from '@/components/settings/ModelApiSettingsPanel';

export type ExportFormat = 'txt' | 'md';

export interface ExportBookOptions {
  format: ExportFormat;
  includeVolumes: boolean;
  skipEmpty: boolean;
}

export interface ExportBookStats {
  chapterCount: number;
  nonEmptyChapterCount: number;
  totalChars: number;
  volumeCount: number;
}

export const EXPORT_EMPTY_BOOK_COPY = '本书暂无章节，先写下第一章再导出吧';
export const EXPORT_ALL_EMPTY_SKIPPED_COPY =
  '当前所有章节正文均为空，取消勾选“跳过空白章节”后可仅导出标题';

export function computeExportStats(
  chapters: ReadonlyArray<Pick<ChapterSummary, 'content' | 'wordCount'>>,
  volumeCount = 0
): ExportBookStats {
  let nonEmptyChapterCount = 0;
  let totalChars = 0;

  for (const chapter of chapters) {
    const text = (chapter.content ?? '').trim();
    const charLen = text.length > 0 ? text.length : Math.max(0, chapter.wordCount ?? 0);
    if (charLen > 0) {
      nonEmptyChapterCount += 1;
      totalChars += charLen;
    }
  }

  return {
    chapterCount: chapters.length,
    nonEmptyChapterCount,
    totalChars,
    volumeCount: Math.max(0, volumeCount)
  };
}

export function validateExportOptions(
  stats: Pick<ExportBookStats, 'chapterCount' | 'nonEmptyChapterCount'>,
  opts: ExportBookOptions
): { canExport: boolean; reason?: string } {
  if (opts.format !== 'txt' && opts.format !== 'md') {
    return { canExport: false, reason: '仅支持导出 txt 或 md 格式' };
  }
  if (stats.chapterCount <= 0) {
    return { canExport: false, reason: EXPORT_EMPTY_BOOK_COPY };
  }
  if (opts.skipEmpty && stats.nonEmptyChapterCount <= 0) {
    return { canExport: false, reason: EXPORT_ALL_EMPTY_SKIPPED_COPY };
  }
  return { canExport: true };
}

export type ExportModalProps = {
  open: boolean;
  projectId: string;
  projectName: string;
  chapters?: ChapterSummary[];
  volumeCount?: number;
  onClose: () => void;
};

export function ExportModal({
  open,
  projectId,
  projectName,
  chapters: externalChapters,
  volumeCount: externalVolumeCount,
  onClose
}: ExportModalProps) {
  const { show } = useToast();

  const [format, setFormat] = useState<ExportFormat>('txt');
  const [includeVolumes, setIncludeVolumes] = useState(true);
  const [skipEmpty, setSkipEmpty] = useState(false);

  const [fetchedChapters, setFetchedChapters] = useState<ChapterSummary[] | null>(null);
  const [fetchedVolumeCount, setFetchedVolumeCount] = useState<number>(0);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [metaError, setMetaError] = useState('');

  const [downloading, setDownloading] = useState(false);
  const [exportError, setExportError] = useState('');

  const hasExternalChapters = Array.isArray(externalChapters);

  const loadMetadata = useCallback(async () => {
    if (!projectId || hasExternalChapters) return;
    setLoadingMeta(true);
    setMetaError('');
    try {
      const [ws, volumes] = await Promise.all([
        getWorkspace(projectId),
        listVolumes(projectId).catch(() => [])
      ]);
      setFetchedChapters(ws.chapters ?? []);
      setFetchedVolumeCount(volumes.length);
    } catch (error) {
      setMetaError(getReadableErrorMessage(error));
    } finally {
      setLoadingMeta(false);
    }
  }, [hasExternalChapters, projectId]);

  useEffect(() => {
    if (!open) return;
    setFormat('txt');
    setIncludeVolumes(true);
    setSkipEmpty(false);
    setExportError('');
    setMetaError('');
    setDownloading(false);

    if (hasExternalChapters) {
      setFetchedChapters(null);
      setLoadingMeta(false);
      return;
    }

    let cancelled = false;
    setLoadingMeta(true);
    void Promise.all([
      getWorkspace(projectId),
      listVolumes(projectId).catch(() => [])
    ])
      .then(([ws, volumes]) => {
        if (cancelled) return;
        setFetchedChapters(ws.chapters ?? []);
        setFetchedVolumeCount(volumes.length);
      })
      .catch((error) => {
        if (cancelled) return;
        setMetaError(getReadableErrorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setLoadingMeta(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, projectId, hasExternalChapters]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if (isConfirmDialogOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (!downloading) {
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, downloading, onClose]);

  const effectiveChapters = hasExternalChapters ? externalChapters : (fetchedChapters ?? []);
  const effectiveVolumeCount = hasExternalChapters
    ? (externalVolumeCount ?? 0)
    : fetchedVolumeCount;

  const stats = useMemo(
    () => computeExportStats(effectiveChapters, effectiveVolumeCount),
    [effectiveChapters, effectiveVolumeCount]
  );

  const validation = useMemo(
    () => validateExportOptions(stats, { format, includeVolumes, skipEmpty }),
    [stats, format, includeVolumes, skipEmpty]
  );

  async function handleDownload() {
    if (!projectId || downloading || loadingMeta || metaError || !validation.canExport) return;
    setDownloading(true);
    setExportError('');
    try {
      await downloadProjectExport(projectId, {
        format,
        includeVolumes,
        skipEmpty
      });
      show(`已导出《${projectName || '未命名作品'}》(.${format})`, { type: 'success' });
      onClose();
    } catch (error) {
      const msg = getReadableErrorMessage(error);
      setExportError(msg);
    } finally {
      setDownloading(false);
    }
  }

  if (!open) return null;

  const displayTitle = projectName ? `导出《${projectName}》` : '导出整书';
  const subtitle =
    stats.volumeCount > 0
      ? `共 ${stats.volumeCount} 卷 ${stats.chapterCount} 章 · 约 ${stats.totalChars.toLocaleString('zh-CN')} 字（UTF-8 编码）`
      : `共 ${stats.chapterCount} 章 · 约 ${stats.totalChars.toLocaleString('zh-CN')} 字（UTF-8 编码）`;

  const downloadDisabledReason = loadingMeta
    ? '正在加载作品章节统计…'
    : metaError
      ? '作品信息加载失败，请先重试'
      : downloading
        ? '正在生成导出文件…'
        : !validation.canExport
          ? validation.reason
          : undefined;

  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center bg-ink/35 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
      onClick={() => {
        if (!downloading) onClose();
      }}
    >
      <div
        className="w-[min(92vw,440px)] overflow-hidden rounded-2xl border border-border bg-card shadow-[0_20px_50px_rgba(28,25,23,0.16)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
              <Download size={17} />
            </span>
            <div className="min-w-0">
              <h2
                id="export-modal-title"
                title={displayTitle}
                className="truncate text-[16px] font-semibold leading-6 text-ink"
              >
                {displayTitle}
              </h2>
              {loadingMeta ? (
                <div
                  aria-label="正在加载章节信息"
                  className="mt-1 h-3.5 w-44 animate-pulse rounded bg-track"
                />
              ) : metaError ? (
                <p className="mt-0.5 text-[11px] text-danger-ink">未能获取章节统计</p>
              ) : (
                <p className="mt-0.5 truncate text-[12px] text-ink-muted" title={subtitle}>
                  {subtitle}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={downloading}
            aria-label="关闭导出弹窗"
            title={downloading ? '正在生成文件，请稍候' : '关闭'}
            className="shrink-0 rounded-lg p-1.5 text-ink-muted transition hover:bg-parchment hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
          >
            <X size={15} />
          </button>
        </div>

        {/* 主体 */}
        <div className="space-y-4 px-5 py-4">
          {/* 错误横幅（加载失败或导出失败，不自动关闭弹窗） */}
          {(metaError || exportError) && (
            <div className="flex items-start justify-between gap-2 rounded-xl border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-5 text-danger-ink">
              <span className="min-w-0 flex-1 break-words">{metaError || exportError}</span>
              {metaError && (
                <button
                  type="button"
                  onClick={() => void loadMetadata()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-danger-border bg-card px-2 py-0.5 text-[11px] font-medium text-danger transition hover:bg-danger-soft"
                >
                  <RefreshCw size={11} />
                  重试
                </button>
              )}
            </div>
          )}

          {/* 导出格式单选卡片 */}
          <div className="space-y-2">
            <div className="text-xs font-medium text-ink-secondary">选择导出格式</div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                role="radio"
                aria-checked={format === 'txt'}
                disabled={downloading}
                onClick={() => {
                  setFormat('txt');
                  setExportError('');
                }}
                className={[
                  'flex flex-col items-start rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50',
                  format === 'txt'
                    ? 'border-accent-border bg-accent-soft text-ink ring-1 ring-accent/25'
                    : 'border-border bg-paper text-ink-secondary hover:border-border-strong hover:bg-sunken'
                ].join(' ')}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                    <FileText size={14} className={format === 'txt' ? 'text-accent' : 'text-ink-muted'} />
                    纯文本 (.txt)
                  </span>
                  <span
                    className={[
                      'grid size-4 shrink-0 place-items-center rounded-full border',
                      format === 'txt' ? 'border-accent bg-accent' : 'border-border-strong bg-card'
                    ].join(' ')}
                  >
                    {format === 'txt' && <span className="size-1.5 rounded-full bg-white" />}
                  </span>
                </div>
                <span className="mt-1.5 text-[11px] leading-4 text-ink-muted">适合发稿与通用阅读</span>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={format === 'md'}
                disabled={downloading}
                onClick={() => {
                  setFormat('md');
                  setExportError('');
                }}
                className={[
                  'flex flex-col items-start rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50',
                  format === 'md'
                    ? 'border-accent-border bg-accent-soft text-ink ring-1 ring-accent/25'
                    : 'border-border bg-paper text-ink-secondary hover:border-border-strong hover:bg-sunken'
                ].join(' ')}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                    <FileCode2 size={14} className={format === 'md' ? 'text-accent' : 'text-ink-muted'} />
                    Markdown (.md)
                  </span>
                  <span
                    className={[
                      'grid size-4 shrink-0 place-items-center rounded-full border',
                      format === 'md' ? 'border-accent bg-accent' : 'border-border-strong bg-card'
                    ].join(' ')}
                  >
                    {format === 'md' && <span className="size-1.5 rounded-full bg-white" />}
                  </span>
                </div>
                <span className="mt-1.5 text-[11px] leading-4 text-ink-muted">保留卷/章标题层级</span>
              </button>
            </div>
          </div>

          {/* 可选排版开关 */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-border bg-paper px-3.5 py-2.5">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink-secondary">
              <input
                type="checkbox"
                checked={includeVolumes}
                disabled={downloading}
                onChange={(e) => setIncludeVolumes(e.target.checked)}
                className="size-3.5 rounded accent-accent"
              />
              <span>包含分卷标题</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink-secondary">
              <input
                type="checkbox"
                checked={skipEmpty}
                disabled={downloading}
                onChange={(e) => setSkipEmpty(e.target.checked)}
                className="size-3.5 rounded accent-accent"
              />
              <span>跳过空白章节</span>
            </label>
          </div>

          {/* 空书 / 全空章温和提示条 */}
          {!loadingMeta && !metaError && !validation.canExport && validation.reason && (
            <div className="flex items-start gap-2 rounded-xl border border-warn-border bg-warn-soft px-3.5 py-2.5 text-xs leading-5 text-warn-ink">
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" />
              <span>{validation.reason}</span>
            </div>
          )}
        </div>

        {/* 底部按钮 */}
        <div className="flex items-center justify-end gap-2 border-t border-border bg-paper px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={downloading}
            title={downloading ? '正在生成文件，请稍候' : '取消'}
            className="rounded-xl border border-border bg-card px-3.5 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void handleDownload()}
            disabled={Boolean(downloadDisabledReason)}
            title={downloadDisabledReason ?? `下载 .${format} 文件`}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-ink px-4 py-1.5 text-xs font-medium text-white transition hover:bg-[#292524] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {downloading || loadingMeta ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Download size={13} />
            )}
            <span>{downloading ? '正在生成文件…' : loadingMeta ? '加载中…' : '下载文件'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export const ExportBookModal = ExportModal;
