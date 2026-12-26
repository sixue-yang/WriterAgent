'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  FileDiff,
  GitBranch,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw
} from 'lucide-react';
import {
  emitLocalEvent,
  getReadableErrorMessage,
  listRevisionsPage,
  saveChapterContent
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import { useConfirmDanger } from '@/components/ui/confirm-dialog';
import { formatChapterDisplayTitle } from '@/components/chapter-tree/ChapterTreeByVolume';
import {
  RevisionDiffPanel,
  RevisionProvenanceCard,
  computeLocalRevisionDiff,
  formatPolishIntensityLabel,
  formatRevisionStatusMeta,
  formatSourceEngineLabel
} from '@/components/diff/RevisionDiffPanel';
import type { RevisionRecordSummary, RevisionStatus } from '@/types/workspace';

type StatusFilter = 'all' | RevisionStatus;

const STATUS_FILTER_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'pending', label: '待确认' },
  { value: 'applied', label: '已应用' },
  { value: 'rejected', label: '已拒绝' },
  { value: 'rolled_back', label: '已回滚' }
];

const PAGE_SIZE = 30;

function formatRelativeTime(iso?: string): string {
  if (!iso) return '刚刚';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '刚刚';
  const diffMs = Date.now() - date.getTime();
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return '刚刚';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day < 30) return `${day} 天前`;
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

/** 独立「修订记录」页（UI-08 §2.3 · AC-14 · OPS C-34）。 */
export function RevisionsClient() {
  const {
    context,
    workspace,
    revisionVersion,
    bumpRevisionVersion,
    hydrateWorkspace,
    setActivePanel,
    updateChapterInWorkspace,
    patchLocalChapterContent
  } = useWorkspaceStore();
  const { show: showToast } = useToast();
  const confirmDanger = useConfirmDanger();

  const [chapterFilter, setChapterFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [items, setItems] = useState<RevisionRecordSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [beforeCursor, setBeforeCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [expandedPreviewIds, setExpandedPreviewIds] = useState<Set<string>>(new Set());
  const [expandedProvenanceIds, setExpandedProvenanceIds] = useState<Set<string>>(new Set());
  const [activeDiffRevision, setActiveDiffRevision] = useState<RevisionRecordSummary | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  useEffect(() => {
    setActivePanel('revisions');
    if (!workspace && context.projectId) void hydrateWorkspace(context.projectId);
  }, [context.projectId, hydrateWorkspace, setActivePanel, workspace]);

  const projectId = workspace?.project.id || context.projectId;
  const chapters = useMemo(() => workspace?.chapters ?? [], [workspace?.chapters]);
  const chapterById = useMemo(() => {
    const map = new Map<string, (typeof chapters)[number]>();
    for (const ch of chapters) map.set(ch.id, ch);
    return map;
  }, [chapters]);

  const fetchFirstPage = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const page = await listRevisionsPage(projectId, {
        chapterId: chapterFilter || undefined,
        status: statusFilter === 'all' ? undefined : statusFilter,
        limit: PAGE_SIZE
      });
      setItems(page.items);
      setTotal(page.total);
      setHasMore(page.hasMore);
      setBeforeCursor(page.beforeCursor);
    } catch (error) {
      // 若处于旧后端无分页端点环境，优雅回退 workspace.revisions 本地筛选
      if (workspace?.revisions) {
        const filtered = workspace.revisions.filter((r) => {
          if (chapterFilter && r.chapterId !== chapterFilter) return false;
          if (statusFilter !== 'all' && (r.status ?? 'applied') !== statusFilter) return false;
          return true;
        });
        setItems(filtered);
        setTotal(filtered.length);
        setHasMore(false);
        setBeforeCursor(null);
      } else {
        setLoadError(getReadableErrorMessage(error));
      }
    } finally {
      setLoading(false);
    }
  }, [chapterFilter, projectId, statusFilter, workspace?.revisions]);

  useEffect(() => {
    void fetchFirstPage();
  }, [fetchFirstPage, revisionVersion]);

  async function handleLoadMore() {
    if (!projectId || !hasMore || !beforeCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await listRevisionsPage(projectId, {
        chapterId: chapterFilter || undefined,
        status: statusFilter === 'all' ? undefined : statusFilter,
        before: beforeCursor,
        limit: PAGE_SIZE
      });
      setItems((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const next = [...prev];
        for (const item of page.items) {
          if (!seen.has(item.id)) next.push(item);
        }
        return next;
      });
      setTotal(page.total);
      setHasMore(page.hasMore);
      setBeforeCursor(page.beforeCursor);
    } catch (error) {
      showToast(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleRestoreVersion(revision: RevisionRecordSummary) {
    if (!projectId || !revision.chapterId || restoringId) return;
    const targetChapter = chapterById.get(revision.chapterId);
    if (targetChapter?.status === 'locked') {
      emitLocalEvent('chapter_lock_blocked', { source: 'editor_ui', action: 'edit' });
      showToast('目标章节已定稿锁定，请先解锁后再恢复', { type: 'warning' });
      return;
    }

    // OPS C-34：恢复此版本走危险确认（默认焦点落「取消」）
    const confirmed = await confirmDanger(
      '恢复此历史版本到正文？',
      '当前正文将被该版本替换，建议先确认已保存最新内容。',
      '确认恢复'
    );
    if (!confirmed) return;

    setRestoringId(revision.id);
    try {
      const updated = await saveChapterContent(projectId, revision.chapterId, {
        content: revision.revisedText
      });
      updateChapterInWorkspace({ ...updated, contentLoaded: true });
      patchLocalChapterContent(updated.id, revision.revisedText, updated.updatedAt);
      bumpRevisionVersion();
      showToast(`已恢复版本至《${targetChapter?.title ?? '目标章节'}》`, { type: 'success' });
    } catch (error) {
      showToast(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setRestoringId(null);
    }
  }

  const activeDiffChapter = activeDiffRevision?.chapterId
    ? chapterById.get(activeDiffRevision.chapterId)
    : undefined;

  return (
    <div className="min-h-full bg-paper">
      <div className="mx-auto max-w-[860px] space-y-5 px-6 py-8">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold tracking-tight text-ink">修订记录</h1>
            <p className="mt-1 text-[13px] text-ink-muted">
              按章节与状态筛选历次 AI 搭档精修与素材融合快照，随时对比红绿 Diff 或回溯正文。
            </p>
          </div>
          <span className="rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-ink-secondary">
            共 {total} 条记录
          </span>
        </header>

        {/* 顶部筛选条：左侧按章节下拉 + 右侧 5 态筛选胶囊（UI-08 §2.3 / OPS C-34） */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
          <div className="flex items-center gap-2">
            <label htmlFor="revisions-chapter-filter" className="text-xs font-medium text-ink-secondary">
              章节
            </label>
            <select
              id="revisions-chapter-filter"
              value={chapterFilter}
              onChange={(event) => setChapterFilter(event.target.value)}
              className="max-w-[240px] rounded-xl border border-border-strong bg-paper px-3 py-1.5 text-xs font-medium text-ink outline-none transition focus:border-accent/60 focus:bg-card"
            >
              <option value="">全部章节</option>
              {chapters.map((chapter) => (
                <option key={chapter.id} value={chapter.id}>
                  第 {chapter.chapterOrder} 章 · {formatChapterDisplayTitle(chapter.title)}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-xl bg-track p-1">
            {STATUS_FILTER_OPTIONS.map((opt) => {
              const active = statusFilter === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setStatusFilter(opt.value)}
                  className={[
                    'whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-medium transition',
                    active
                      ? 'bg-card text-ink shadow-sm'
                      : 'text-ink-secondary hover:text-ink'
                  ].join(' ')}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 四态内容区：Loading / Error / Empty / 卡片列表 */}
        {loading ? (
          <div className="space-y-3" aria-label="正在加载修订记录">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="animate-pulse space-y-3 rounded-2xl border border-border bg-card p-5"
              >
                <div className="flex items-center justify-between">
                  <div className="h-4 w-48 rounded bg-track" />
                  <div className="h-4 w-20 rounded bg-track" />
                </div>
                <div className="h-12 w-full rounded-xl bg-paper" />
                <div className="flex justify-end gap-2">
                  <div className="h-7 w-24 rounded-lg bg-track" />
                  <div className="h-7 w-24 rounded-lg bg-track" />
                </div>
              </div>
            ))}
          </div>
        ) : loadError ? (
          <div className="rounded-2xl border border-danger-border bg-danger-soft p-6 text-center">
            <AlertCircle size={22} className="mx-auto text-danger" />
            <p className="mt-2 text-xs leading-5 text-danger-ink">{loadError}</p>
            <button
              type="button"
              onClick={() => void fetchFirstPage()}
              className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-danger-border bg-card px-3.5 py-1.5 text-xs font-medium text-danger-ink transition hover:bg-sunken"
            >
              <RefreshCw size={12} />
              重试加载
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border-strong bg-card px-6 py-14 text-center">
            <GitBranch size={26} className="mx-auto text-border-strong" />
            <p className="mt-3 text-sm font-medium text-ink-secondary">
              暂无修订记录，使用“AI 搭档精修”或“素材融合”后可在此对比回溯
            </p>
            {(chapterFilter || statusFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setChapterFilter('');
                  setStatusFilter('all');
                }}
                className="mt-4 inline-flex items-center gap-1 rounded-xl border border-border-strong bg-paper px-3.5 py-1.5 text-xs font-medium text-ink transition hover:bg-sunken"
              >
                清除筛选条件
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {items.map((revision) => {
              const statusMeta = formatRevisionStatusMeta(revision.status);
              const chapter = revision.chapterId ? chapterById.get(revision.chapterId) : undefined;
              const targetLocked = chapter?.status === 'locked';
              const expanded = expandedPreviewIds.has(revision.id);
              const localDiff = expanded ? computeLocalRevisionDiff(revision) : null;
              const firstHunk = localDiff?.hunks[0];
              const isRestoring = restoringId === revision.id;

              return (
                <article
                  key={revision.id}
                  className="rounded-2xl border border-border bg-card p-5 shadow-[0_1px_3px_rgba(28,25,23,0.03)]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${statusMeta.badgeCls}`}
                      >
                        {statusMeta.label}
                      </span>
                      <span className="text-[13px] font-semibold text-ink">
                        {chapter
                          ? `第 ${chapter.chapterOrder} 章 · ${formatChapterDisplayTitle(chapter.title)}`
                          : '未关联章节'}
                      </span>
                      {targetLocked && (
                        <span
                          className="inline-flex items-center gap-1 rounded-full border border-locked-border bg-locked-soft px-2 py-0.5 text-[11px] font-medium text-locked"
                          title="该章节已定稿锁定"
                        >
                          <Lock size={10} />
                          已锁定
                        </span>
                      )}
                      <span className="rounded-full border border-border bg-paper px-2 py-0.5 text-[11px] text-ink-secondary">
                        {formatSourceEngineLabel(revision.sourceEngine)}
                      </span>
                      {(revision.polishIntensity ?? revision.provenance?.polishIntensity) && (
                        <span className="rounded-full border border-border bg-paper px-2 py-0.5 text-[11px] text-ink-muted">
                          {formatPolishIntensityLabel(
                            revision.polishIntensity ?? revision.provenance?.polishIntensity
                          )}
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-ink-muted">
                      {formatRelativeTime(revision.createdAt)}
                    </span>
                  </div>

                  {/* 精简改动摘要 */}
                  <div className="mt-2.5">
                    {revision.changeSummary.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {revision.changeSummary.slice(0, 4).map((item, idx) => (
                          <span
                            key={`${item}-${idx}`}
                            className="rounded-full border border-success-border bg-success-soft px-2.5 py-0.5 text-[11px] text-success"
                          >
                            {item}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="line-clamp-2 text-[13px] leading-6 text-ink-secondary">
                        {revision.revisedText}
                      </p>
                    )}
                  </div>

                  {/* v1.3 复用借鉴溯源卡（默认折叠单行摘要） */}
                  {revision.provenance && (
                    <div className="mt-3">
                      <RevisionProvenanceCard
                        provenance={revision.provenance}
                        expanded={expandedProvenanceIds.has(revision.id)}
                        onToggleExpand={() =>
                          setExpandedProvenanceIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(revision.id)) next.delete(revision.id);
                            else next.add(revision.id);
                            return next;
                          })
                        }
                        compact
                      />
                    </div>
                  )}

                  {/* 折叠态红绿 Diff 摘要预览 */}
                  <div className="mt-3">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedPreviewIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(revision.id)) next.delete(revision.id);
                          else next.add(revision.id);
                          return next;
                        })
                      }
                      className="inline-flex items-center gap-1 text-xs font-medium text-accent transition hover:text-accent-hover"
                    >
                      {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                      <span>{expanded ? '收起红绿 Diff 预览' : '展开红绿 Diff 摘要'}</span>
                    </button>

                    {expanded && (
                      <div className="mt-2 overflow-hidden rounded-xl border border-border text-xs leading-6">
                        {firstHunk ? (
                          <>
                            {firstHunk.oldText && (
                              <div className="bg-diff-del-bg px-3.5 py-2 text-diff-del-ink">
                                <span className="mr-1.5 font-mono font-semibold">−</span>
                                <span className="line-clamp-3">{firstHunk.oldText}</span>
                              </div>
                            )}
                            {firstHunk.newText && (
                              <div className="border-t border-border/60 bg-diff-add-bg px-3.5 py-2 text-diff-add-ink">
                                <span className="mr-1.5 font-mono font-semibold">+</span>
                                <span className="line-clamp-3">{firstHunk.newText}</span>
                              </div>
                            )}
                            {localDiff && localDiff.hunks.length > 1 && (
                              <div className="border-t border-border bg-paper px-3.5 py-1.5 text-[11px] text-ink-muted">
                                共 {localDiff.hunks.length} 处段落变更，点击下方「查看完整 Diff」逐段审阅
                              </div>
                            )}
                          </>
                        ) : (
                          <div className="bg-paper px-3.5 py-2 text-ink-muted">
                            修订内容与原文无段落级文字差异
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* 操作按钮栏 */}
                  <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
                    <button
                      type="button"
                      onClick={() => setActiveDiffRevision(revision)}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-accent-border bg-accent-soft px-3 py-1.5 text-xs font-medium text-accent transition hover:bg-accent-border/40"
                    >
                      <FileDiff size={12} />
                      查看完整 Diff
                    </button>
                    <button
                      type="button"
                      disabled={targetLocked || !revision.chapterId || isRestoring}
                      title={
                        targetLocked
                          ? '目标章节已定稿锁定，请先解锁后再恢复'
                          : !revision.chapterId
                            ? '该修订未关联具体章节，无法直接恢复'
                            : '将该历史修订版本写回目标章节正文'
                      }
                      onClick={() => void handleRestoreVersion(revision)}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-border-strong bg-card px-3 py-1.5 text-xs font-medium text-ink transition hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {isRestoring ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <RotateCcw size={12} />
                      )}
                      恢复此版本
                    </button>
                  </div>
                </article>
              );
            })}

            {/* 游标分页加载更多（解除 20 条上限，OPS C-34） */}
            {hasMore && (
              <div className="pt-2 text-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void handleLoadMore()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-border-strong bg-card px-4 py-2 text-xs font-medium text-ink transition hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {loadingMore && <Loader2 size={13} className="animate-spin" />}
                  加载更多修订（已加载 {items.length} / 共 {total}）
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 共用可视化红绿 Diff 审阅抽屉 */}
      {projectId && (
        <RevisionDiffPanel
          open={Boolean(activeDiffRevision)}
          projectId={projectId}
          revision={activeDiffRevision}
          chapterTitle={activeDiffChapter?.title}
          chapterLocked={activeDiffChapter?.status === 'locked'}
          currentChapterContent={activeDiffChapter?.content}
          onApplied={({ chapter }) => {
            updateChapterInWorkspace({ ...chapter, contentLoaded: true });
            patchLocalChapterContent(chapter.id, chapter.content ?? '', chapter.updatedAt);
            bumpRevisionVersion();
            void fetchFirstPage();
          }}
          onRejected={() => {
            bumpRevisionVersion();
            void fetchFirstPage();
          }}
          onRolledBack={({ chapter }) => {
            updateChapterInWorkspace({ ...chapter, contentLoaded: true });
            patchLocalChapterContent(chapter.id, chapter.content ?? '', chapter.updatedAt);
            bumpRevisionVersion();
            void fetchFirstPage();
          }}
          onClose={() => setActiveDiffRevision(null)}
        />
      )}
    </div>
  );
}
