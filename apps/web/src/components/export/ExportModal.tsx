'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookMarked,
  Download,
  FileCode2,
  FileJson2,
  FileText,
  FileType2,
  Loader2,
  RefreshCw,
  X
} from 'lucide-react';
import {
  downloadProjectExport,
  downloadStoryBibleExport,
  getReadableErrorMessage,
  getWorkspace,
  listVolumes
} from '@/lib/api/writer-agent-api';
import { ESCAPE_PRIORITY, useModalEscape } from '@/lib/modal-escape-stack';
import type { ChapterSummary } from '@/types/workspace';
import { useToast } from '@/components/ui/toast';

export type ExportScope = 'book' | 'bible';
export type ExportFormat = 'txt' | 'md' | 'docx';
export type BibleExportFormat = 'md' | 'json';

export const BIBLE_SECTION_OPTIONS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'story_core', label: '故事核' },
  { key: 'worldbuilding', label: '世界观与词条' },
  { key: 'characters', label: '角色与关系' },
  { key: 'outlines', label: '卷章纲' },
  { key: 'foreshadows', label: '伏笔' },
  { key: 'timeline', label: '时间线' },
  { key: 'notes', label: '创作便签' }
];

/** 将 UI 分组勾选键展开为后端 `GET /export-bible?sections=` 对应的完整区块键集合。 */
export function expandBibleSectionKeys(keys: ReadonlyArray<string>): string[] {
  const expanded = new Set<string>();
  for (const key of keys) {
    expanded.add(key);
    if (key === 'worldbuilding') expanded.add('lore');
    if (key === 'characters') expanded.add('relationships');
    if (key === 'outlines') expanded.add('volumes');
  }
  return Array.from(expanded);
}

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
  if (opts.format !== 'txt' && opts.format !== 'md' && opts.format !== 'docx') {
    return { canExport: false, reason: '仅支持导出 txt、md 或 docx 格式' };
  }
  if (stats.chapterCount <= 0) {
    return { canExport: false, reason: EXPORT_EMPTY_BOOK_COPY };
  }
  if (opts.skipEmpty && stats.nonEmptyChapterCount <= 0) {
    return { canExport: false, reason: EXPORT_ALL_EMPTY_SKIPPED_COPY };
  }
  return { canExport: true };
}

/** OPS C-49 / UI-13 §7.2：设定集备份不受 0 章节空书拦截，只要选择了至少一个模块即可导出。 */
export function validateBibleExportOptions(opts: {
  format: BibleExportFormat;
  sections: ReadonlyArray<string>;
}): { canExport: boolean; reason?: string } {
  if (opts.format !== 'md' && opts.format !== 'json') {
    return { canExport: false, reason: '设定集仅支持导出 md 或 json 格式' };
  }
  if (opts.sections.length === 0) {
    return { canExport: false, reason: '请至少勾选 1 个要导出的设定模块' };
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

  const [scope, setScope] = useState<ExportScope>('book');
  const [format, setFormat] = useState<ExportFormat>('txt');
  const [bibleFormat, setBibleFormat] = useState<BibleExportFormat>('md');
  const [bibleSections, setBibleSections] = useState<string[]>(() =>
    BIBLE_SECTION_OPTIONS.map((opt) => opt.key)
  );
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
    setScope('book');
    setFormat('txt');
    setBibleFormat('md');
    setBibleSections(BIBLE_SECTION_OPTIONS.map((opt) => opt.key));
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

  // T-02：委托全局 LIFO Escape 栈（MODAL 优先级，下载进行中禁止关闭）
  useModalEscape(open, onClose, {
    id: 'export-modal',
    priority: ESCAPE_PRIORITY.MODAL,
    canClose: !downloading
  });

  const effectiveChapters = hasExternalChapters ? externalChapters : (fetchedChapters ?? []);
  const effectiveVolumeCount = hasExternalChapters
    ? (externalVolumeCount ?? 0)
    : fetchedVolumeCount;

  const stats = useMemo(
    () => computeExportStats(effectiveChapters, effectiveVolumeCount),
    [effectiveChapters, effectiveVolumeCount]
  );

  const bookValidation = useMemo(
    () => validateExportOptions(stats, { format, includeVolumes, skipEmpty }),
    [stats, format, includeVolumes, skipEmpty]
  );

  const bibleValidation = useMemo(
    () => validateBibleExportOptions({ format: bibleFormat, sections: bibleSections }),
    [bibleFormat, bibleSections]
  );

  const activeValidation = scope === 'book' ? bookValidation : bibleValidation;

  function toggleBibleSection(key: string) {
    setBibleSections((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
    );
  }

  async function handleDownload() {
    if (!projectId || downloading || !activeValidation.canExport) return;
    if (scope === 'book' && (loadingMeta || metaError)) return;
    setDownloading(true);
    setExportError('');
    try {
      if (scope === 'book') {
        await downloadProjectExport(projectId, {
          format,
          includeVolumes,
          skipEmpty
        });
        show(`已导出《${projectName || '未命名作品'}》(.${format})`, { type: 'success' });
      } else {
        await downloadStoryBibleExport(projectId, {
          format: bibleFormat,
          sections: expandBibleSectionKeys(bibleSections)
        });
        show(`已导出《${projectName || '未命名作品'}》设定集 (.${bibleFormat})`, {
          type: 'success'
        });
      }
      onClose();
    } catch (error) {
      const msg = getReadableErrorMessage(error);
      setExportError(msg);
    } finally {
      setDownloading(false);
    }
  }

  if (!open) return null;

  const displayTitle = projectName ? `导出《${projectName}》` : '导出作品与设定';
  const subtitle =
    stats.volumeCount > 0
      ? `共 ${stats.volumeCount} 卷 ${stats.chapterCount} 章 · 约 ${stats.totalChars.toLocaleString('zh-CN')} 字`
      : `共 ${stats.chapterCount} 章 · 约 ${stats.totalChars.toLocaleString('zh-CN')} 字`;

  const downloadDisabledReason =
    scope === 'book' && loadingMeta
      ? '正在加载作品章节统计…'
      : scope === 'book' && metaError
        ? '作品信息加载失败，请先重试'
        : downloading
          ? '正在生成导出文件…'
          : !activeValidation.canExport
            ? activeValidation.reason
            : undefined;

  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px] dark:bg-black/65"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
      onClick={() => {
        if (!downloading) onClose();
      }}
    >
      <div
        className="w-[min(94vw,540px)] overflow-hidden rounded-2xl border border-border bg-card shadow-[0_20px_50px_rgba(28,25,23,0.16)]"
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
          {/* 顶部两段范围切换器（OPS C-49 / UI-13 §7.2） */}
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-track p-1 text-xs">
            <button
              type="button"
              disabled={downloading}
              onClick={() => {
                setScope('book');
                setExportError('');
              }}
              className={[
                'inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium transition',
                scope === 'book' ? 'bg-card text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
              ].join(' ')}
            >
              <FileText size={13} className={scope === 'book' ? 'text-accent' : ''} />
              正文整书
            </button>
            <button
              type="button"
              disabled={downloading}
              onClick={() => {
                setScope('bible');
                setExportError('');
              }}
              className={[
                'inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium transition',
                scope === 'bible' ? 'bg-card text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
              ].join(' ')}
            >
              <BookMarked size={13} className={scope === 'bible' ? 'text-accent' : ''} />
              设定集备份
            </button>
          </div>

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

          {scope === 'book' ? (
            <>
              {/* 正文导出 3 格式单选卡片（TXT / MD / DOCX） */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-ink-secondary">选择正文导出格式</div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  {(
                    [
                      {
                        key: 'txt',
                        label: '纯文本 (.txt)',
                        desc: '适合发稿与通用阅读',
                        icon: FileText
                      },
                      {
                        key: 'md',
                        label: 'Markdown (.md)',
                        desc: '保留卷章标题层级',
                        icon: FileCode2
                      },
                      {
                        key: 'docx',
                        label: 'Word (.docx)',
                        desc: '标准排版与中文缩进',
                        icon: FileType2
                      }
                    ] as const
                  ).map((item) => {
                    const Icon = item.icon;
                    const active = format === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={downloading}
                        onClick={() => {
                          setFormat(item.key);
                          setExportError('');
                        }}
                        className={[
                          'flex flex-col items-start rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50',
                          active
                            ? 'border-accent-border bg-accent-soft text-ink ring-1 ring-accent/25'
                            : 'border-border bg-paper text-ink-secondary hover:border-border-strong hover:bg-sunken'
                        ].join(' ')}
                      >
                        <div className="flex w-full items-center justify-between gap-1.5">
                          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12.5px] font-semibold text-ink">
                            <Icon size={13} className={active ? 'text-accent' : 'text-ink-muted'} />
                            {item.label}
                          </span>
                          <span
                            className={[
                              'grid size-3.5 shrink-0 place-items-center rounded-full border',
                              active ? 'border-accent bg-accent' : 'border-border-strong bg-card'
                            ].join(' ')}
                          >
                            {active && <span className="size-1.5 rounded-full bg-card" />}
                          </span>
                        </div>
                        <span className="mt-1.5 text-[11px] leading-4 text-ink-muted">
                          {item.desc}
                        </span>
                      </button>
                    );
                  })}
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
            </>
          ) : (
            <>
              {/* 设定集导出 2 格式单选卡片（MD / JSON） */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-ink-secondary">选择设定集导出格式</div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={bibleFormat === 'md'}
                    disabled={downloading}
                    onClick={() => {
                      setBibleFormat('md');
                      setExportError('');
                    }}
                    className={[
                      'flex flex-col items-start rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50',
                      bibleFormat === 'md'
                        ? 'border-accent-border bg-accent-soft text-ink ring-1 ring-accent/25'
                        : 'border-border bg-paper text-ink-secondary hover:border-border-strong hover:bg-sunken'
                    ].join(' ')}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                        <FileCode2
                          size={14}
                          className={bibleFormat === 'md' ? 'text-accent' : 'text-ink-muted'}
                        />
                        Markdown 设定集 (.md)
                      </span>
                      <span
                        className={[
                          'grid size-4 shrink-0 place-items-center rounded-full border',
                          bibleFormat === 'md'
                            ? 'border-accent bg-accent'
                            : 'border-border-strong bg-card'
                        ].join(' ')}
                      >
                        {bibleFormat === 'md' && <span className="size-1.5 rounded-full bg-card" />}
                      </span>
                    </div>
                    <span className="mt-1.5 text-[11px] leading-4 text-ink-muted">
                      人类可读完整设定档
                    </span>
                  </button>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={bibleFormat === 'json'}
                    disabled={downloading}
                    onClick={() => {
                      setBibleFormat('json');
                      setExportError('');
                    }}
                    className={[
                      'flex flex-col items-start rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50',
                      bibleFormat === 'json'
                        ? 'border-accent-border bg-accent-soft text-ink ring-1 ring-accent/25'
                        : 'border-border bg-paper text-ink-secondary hover:border-border-strong hover:bg-sunken'
                    ].join(' ')}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                        <FileJson2
                          size={14}
                          className={bibleFormat === 'json' ? 'text-accent' : 'text-ink-muted'}
                        />
                        结构化快照 (.json)
                      </span>
                      <span
                        className={[
                          'grid size-4 shrink-0 place-items-center rounded-full border',
                          bibleFormat === 'json'
                            ? 'border-accent bg-accent'
                            : 'border-border-strong bg-card'
                        ].join(' ')}
                      >
                        {bibleFormat === 'json' && (
                          <span className="size-1.5 rounded-full bg-card" />
                        )}
                      </span>
                    </div>
                    <span className="mt-1.5 text-[11px] leading-4 text-ink-muted">
                      完整数据备份 · v1.2
                    </span>
                  </button>
                </div>
              </div>

              {/* P1 选做：包含模块勾选（默认全选） */}
              <div className="space-y-2 rounded-xl border border-border bg-paper px-3.5 py-2.5">
                <div className="text-[11px] font-medium text-ink-secondary">包含设定模块</div>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {BIBLE_SECTION_OPTIONS.map((opt) => (
                    <label
                      key={opt.key}
                      className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-ink-secondary"
                    >
                      <input
                        type="checkbox"
                        checked={bibleSections.includes(opt.key)}
                        disabled={downloading}
                        onChange={() => toggleBibleSection(opt.key)}
                        className="size-3.5 rounded accent-accent"
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* 不可导出温和提示条 */}
          {!loadingMeta && !metaError && !activeValidation.canExport && activeValidation.reason && (
            <div className="flex items-start gap-2 rounded-xl border border-warn-border bg-warn-soft px-3.5 py-2.5 text-xs leading-5 text-warn-ink">
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" />
              <span>{activeValidation.reason}</span>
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
            title={
              downloadDisabledReason ??
              (scope === 'book'
                ? `下载正文 .${format} 文件`
                : `下载设定集 .${bibleFormat} 文件`)
            }
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-btn-primary px-4 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
          >
            {downloading || (scope === 'book' && loadingMeta) ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Download size={13} />
            )}
            <span>
              {downloading
                ? '正在生成文件…'
                : scope === 'book' && loadingMeta
                  ? '加载中…'
                  : '下载文件'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

export const ExportBookModal = ExportModal;
