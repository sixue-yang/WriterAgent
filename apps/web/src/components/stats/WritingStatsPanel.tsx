'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  Info,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Target,
  Trash2
} from 'lucide-react';
import {
  clearLocalStats,
  emitLocalEvent,
  getLocalStats,
  getReadableErrorMessage
} from '@/lib/api/writer-agent-api';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import type { DailyWritingStat, LocalStatsResponse } from '@/types/workspace';

export const STATS_PRIVACY_BANNER_COPY =
  '所有创作统计 100% 留存本机，零云端上传，绝不记录小说正文、书名与密钥。';
export const STATS_TODAY_TOOLTIP_COPY =
  '仅统计编辑器内真实新增字数，导入旧稿与体验示例书不计入';
export const STATS_EMPTY_COPY =
  '写下第一段正文或完成一次精修后，这里会记录你的日更成长曲线';
export const STATS_CLEAR_CONFIRM_TITLE = '清空全部本地创作统计？';
export const STATS_CLEAR_CONFIRM_BODY =
  '仅清空码字与效能统计记录，已保存的小说正文、设定、素材与风格包不受任何影响。';
export const STATS_CLEARED_TOAST_COPY = '已清空本地创作统计记录';

export function isStatsEmpty(stats: LocalStatsResponse | null): boolean {
  if (!stats) return true;
  const hasWords =
    stats.todayWords > 0 ||
    stats.periodTotalWords > 0 ||
    stats.dailySeries.some((d) => d.wordsAdded > 0 || d.netWords !== 0 || d.savesCount > 0);
  const hasCoCreation =
    stats.diffTotalCount > 0 ||
    stats.deAiSampleCount > 0 ||
    stats.plagiarismInterceptCount > 0 ||
    stats.styleUsageCount > 0 ||
    stats.topMaterialCategories.length > 0;
  return !hasWords && !hasCoCreation;
}

export function formatTodayDeltaLabel(delta: number): string {
  if (delta > 0) return `较昨日 +${delta.toLocaleString('zh-CN')}`;
  if (delta < 0) return `较昨日 ${delta.toLocaleString('zh-CN')}`;
  return '较昨日 +0';
}

export function formatDeAiImprovement(
  before: number | null,
  after: number | null
): { text: string; delta: number | null } {
  if (typeof before !== 'number' || typeof after !== 'number') {
    return { text: '暂无精修样本', delta: null };
  }
  const b = Math.round(before);
  const a = Math.round(after);
  const delta = a - b;
  const sign = delta >= 0 ? `+${delta}` : String(delta);
  return { text: `${b} → ${a}（${sign}）`, delta };
}

export type SvgBarPoint = {
  date: string;
  shortDate: string;
  value: number;
  netWords: number;
  savesCount: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export function buildSvgBarLayout(
  series: ReadonlyArray<DailyWritingStat>,
  chartWidth = 760,
  chartHeight = 190
): { maxValue: number; bars: SvgBarPoint[]; baselineY: number; plotHeight: number } {
  const padLeft = 40;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 28;
  const plotWidth = Math.max(100, chartWidth - padLeft - padRight);
  const plotHeight = Math.max(60, chartHeight - padTop - padBottom);
  const baselineY = padTop + plotHeight;

  const values = series.map((item) => Math.max(0, item.wordsAdded || item.netWords || 0));
  const rawMax = values.length > 0 ? Math.max(...values) : 0;
  const maxValue = rawMax > 0 ? Math.ceil(rawMax / 100) * 100 : 1000;

  const count = Math.max(1, series.length);
  const slotWidth = plotWidth / count;
  const barWidth = Math.max(6, Math.min(34, slotWidth * 0.56));

  const bars: SvgBarPoint[] = series.map((item, idx) => {
    const val = Math.max(0, item.wordsAdded || item.netWords || 0);
    const barH = val > 0 ? Math.max(3, (val / maxValue) * plotHeight) : 2;
    const x = padLeft + idx * slotWidth + (slotWidth - barWidth) / 2;
    const y = baselineY - barH;
    const shortDate = item.date.length >= 10 ? item.date.slice(5) : item.date;
    return {
      date: item.date,
      shortDate,
      value: val,
      netWords: item.netWords,
      savesCount: item.savesCount,
      x,
      y,
      width: barWidth,
      height: barH
    };
  });

  return { maxValue, bars, baselineY, plotHeight };
}

type Props = {
  projectId?: string;
};

export function WritingStatsPanel({ projectId }: Props) {
  const confirm = useConfirm();
  const { show } = useToast();

  const [days, setDays] = useState<7 | 30>(7);
  const [stats, setStats] = useState<LocalStatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const loadStats = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await getLocalStats({ days, projectId });
      setStats(data);
    } catch (error) {
      setErrorMsg(getReadableErrorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [days, projectId]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const empty = useMemo(() => isStatsEmpty(stats), [stats]);
  const chartLayout = useMemo(
    () => buildSvgBarLayout(stats?.dailySeries ?? [], 760, 190),
    [stats?.dailySeries]
  );
  const deAiMeta = useMemo(
    () => formatDeAiImprovement(stats?.deAiAvgBefore ?? null, stats?.deAiAvgAfter ?? null),
    [stats?.deAiAvgBefore, stats?.deAiAvgAfter]
  );
  const maxCategoryCount = useMemo(() => {
    const list = stats?.topMaterialCategories ?? [];
    return Math.max(1, ...list.map((c) => c.count));
  }, [stats?.topMaterialCategories]);

  async function handleClearStats() {
    if (clearing) return;
    const ok = await confirm({
      title: STATS_CLEAR_CONFIRM_TITLE,
      body: STATS_CLEAR_CONFIRM_BODY,
      confirmLabel: '确认清空',
      cancelLabel: '取消',
      danger: true,
      defaultFocus: 'cancel'
    });
    if (!ok) return;
    setClearing(true);
    try {
      await clearLocalStats();
      emitLocalEvent('local_stats_cleared', { ok: true });
      show(STATS_CLEARED_TOAST_COPY, { type: 'success' });
      await loadStats();
    } catch (error) {
      emitLocalEvent('local_stats_cleared', { ok: false });
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setClearing(false);
    }
  }

  const hoveredBar = hoveredIdx !== null ? chartLayout.bars[hoveredIdx] ?? null : null;

  return (
    <div className="mx-auto max-w-[900px] space-y-5 px-6 py-7">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-[24px] font-semibold tracking-tight text-ink">创作统计</h1>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-success-border bg-success-soft px-2.5 py-0.5 text-[11px] font-medium text-success">
            <Lock size={11} />
            纯本地统计 · 零云端上传
          </span>
        </div>

        <div className="flex items-center gap-1 rounded-xl bg-track p-1">
          {([7, 30] as const).map((d) => {
            const active = days === d;
            return (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={[
                  'whitespace-nowrap rounded-lg px-3 py-1 text-xs font-medium transition',
                  active ? 'bg-card text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
                ].join(' ')}
              >
                近 {d} 日
              </button>
            );
          })}
        </div>
      </div>

      {/* 绿色隐私声明横幅（OPS C-80） */}
      <div className="flex items-start gap-2.5 rounded-xl border border-success-border bg-success-soft px-4 py-2.5 text-xs text-success">
        <ShieldCheck size={15} className="mt-0.5 shrink-0" />
        <span className="leading-5">{STATS_PRIVACY_BANNER_COPY}</span>
      </div>

      {loading ? (
        <div className="space-y-4" aria-label="正在加载本地创作统计">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="h-28 animate-pulse rounded-2xl border border-border bg-card" />
            ))}
          </div>
          <div className="h-56 animate-pulse rounded-2xl border border-border bg-card" />
        </div>
      ) : errorMsg ? (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-danger-border bg-danger-soft px-5 py-4 text-xs text-danger-ink">
          <div className="flex min-w-0 items-center gap-2">
            <AlertCircle size={15} className="shrink-0 text-danger" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadStats()}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-danger-border bg-card px-3 py-1.5 text-xs font-medium text-danger-ink transition hover:bg-sunken"
          >
            <RefreshCw size={12} />
            重试
          </button>
        </div>
      ) : empty ? (
        <div className="rounded-2xl border border-dashed border-border-strong bg-card px-6 py-14 text-center">
          <BarChart3 size={28} className="mx-auto text-ink-muted" />
          <p className="mt-3 text-sm font-medium text-ink">{STATS_EMPTY_COPY}</p>
          <p className="mt-1 text-xs text-ink-muted">{STATS_TODAY_TOOLTIP_COPY}</p>
        </div>
      ) : (
        stats && (
          <>
            {/* 4 张核心指标概览卡（OPS C-81） */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-2xl border border-border bg-card p-4 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
                <div className="flex items-center justify-between gap-1 text-xs font-medium text-ink-muted">
                  <span>今日码字</span>
                  <span
                    title={STATS_TODAY_TOOLTIP_COPY}
                    aria-label={STATS_TODAY_TOOLTIP_COPY}
                    className="inline-flex cursor-help items-center text-ink-muted hover:text-ink"
                  >
                    <Info size={13} />
                  </span>
                </div>
                <div className="mt-2 text-2xl font-semibold text-ink tabular-nums">
                  {stats.todayWords.toLocaleString('zh-CN')}
                  <span className="ml-1 text-xs font-normal text-ink-muted">字</span>
                </div>
                <div className="mt-1 text-[11px] font-medium text-ink-secondary tabular-nums">
                  {formatTodayDeltaLabel(stats.todayDelta)}
                </div>
                <p className="mt-1.5 text-[10.5px] leading-4 text-ink-muted">
                  {STATS_TODAY_TOOLTIP_COPY}
                </p>
              </div>

              <div className="rounded-2xl border border-border bg-card p-4 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
                <div className="text-xs font-medium text-ink-muted">近 {days} 日累计</div>
                <div className="mt-2 text-2xl font-semibold text-ink tabular-nums">
                  {stats.periodTotalWords.toLocaleString('zh-CN')}
                  <span className="ml-1 text-xs font-normal text-ink-muted">字</span>
                </div>
                <div className="mt-1 text-[11px] text-ink-muted">
                  共记录 {stats.dailySeries.length} 天本地码字轨迹
                </div>
              </div>

              <div className="rounded-2xl border border-border bg-card p-4 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
                <div className="flex items-center gap-1 text-xs font-medium text-ink-muted">
                  <Target size={12} className="text-accent" />
                  <span>目标字数达成率</span>
                </div>
                <div className="mt-2 text-2xl font-semibold text-ink tabular-nums">
                  {Math.round(stats.chapterTargetHitRate)}%
                </div>
                <div className="mt-1 text-[11px] text-ink-muted">
                  达到单章目标字数的章节占比
                </div>
              </div>

              <div className="rounded-2xl border border-border bg-card p-4 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
                <div className="flex items-center gap-1 text-xs font-medium text-ink-muted">
                  <Sparkles size={12} className="text-accent" />
                  <span>AI 味平均改善</span>
                </div>
                <div className="mt-2 text-lg font-semibold leading-8 text-ink tabular-nums">
                  {deAiMeta.text}
                </div>
                <div className="mt-1 text-[11px] text-ink-muted">
                  共 {stats.deAiSampleCount} 次双引擎精修样本
                </div>
              </div>
            </div>

            {/* 原生轻量 SVG 码字趋势柱状图 */}
            <section className="rounded-2xl border border-border bg-card p-5 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-ink">近 {days} 日码字趋势</h2>
                  <p className="text-[11px] text-ink-muted">
                    悬停柱体查看当日新增字数与保存次数
                  </p>
                </div>
                {hoveredBar && (
                  <div className="rounded-lg border border-border bg-paper px-2.5 py-1 text-[11px] text-ink tabular-nums">
                    <span className="font-medium">{hoveredBar.date}</span>
                    <span className="mx-1.5 text-ink-muted">·</span>
                    <span className="font-semibold text-accent">
                      +{hoveredBar.value.toLocaleString('zh-CN')} 字
                    </span>
                    <span className="mx-1.5 text-ink-muted">·</span>
                    <span className="text-ink-secondary">保存 {hoveredBar.savesCount} 次</span>
                  </div>
                )}
              </div>

              <div className="w-full overflow-x-auto">
                <svg
                  viewBox="0 0 760 190"
                  role="img"
                  aria-label={`近 ${days} 日码字趋势柱状图`}
                  className="h-48 w-full min-w-[480px]"
                >
                  {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                    const y = chartLayout.baselineY - ratio * chartLayout.plotHeight;
                    const labelVal = Math.round(chartLayout.maxValue * ratio);
                    return (
                      <g key={ratio}>
                        <line
                          x1={40}
                          x2={746}
                          y1={y}
                          y2={y}
                          stroke="var(--chart-grid)"
                          strokeDasharray={ratio === 0 ? undefined : '3 3'}
                          strokeWidth={1}
                        />
                        <text
                          x={34}
                          y={y + 3}
                          textAnchor="end"
                          fontSize={10}
                          fill="var(--ink-muted)"
                        >
                          {labelVal}
                        </text>
                      </g>
                    );
                  })}

                  {chartLayout.bars.map((bar, idx) => {
                    const showTick =
                      chartLayout.bars.length <= 10 ||
                      idx === 0 ||
                      idx === chartLayout.bars.length - 1 ||
                      idx % 5 === 0;
                    const isHovered = hoveredIdx === idx;
                    return (
                      <g
                        key={bar.date}
                        onMouseEnter={() => setHoveredIdx(idx)}
                        onMouseLeave={() => setHoveredIdx(null)}
                        className="cursor-pointer"
                      >
                        <rect
                          x={bar.x}
                          y={bar.y}
                          width={bar.width}
                          height={bar.height}
                          rx={4}
                          fill="var(--accent)"
                          opacity={isHovered ? 1 : bar.value > 0 ? 0.82 : 0.22}
                        />
                        {showTick && (
                          <text
                            x={bar.x + bar.width / 2}
                            y={chartLayout.baselineY + 16}
                            textAnchor="middle"
                            fontSize={10}
                            fill="var(--ink-muted)"
                          >
                            {bar.shortDate}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
            </section>

            {/* 共创效能双卡 */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
                <h2 className="text-sm font-semibold text-ink">共创修订与护栏效能</h2>
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl border border-border bg-paper p-3">
                    <div className="text-[11px] text-ink-muted">Diff 采纳率</div>
                    <div className="mt-1 text-xl font-semibold text-success tabular-nums">
                      {Math.round(stats.diffAcceptRate)}%
                    </div>
                  </div>
                  <div className="rounded-xl border border-border bg-paper p-3">
                    <div className="text-[11px] text-ink-muted">回滚率</div>
                    <div className="mt-1 text-xl font-semibold text-ink tabular-nums">
                      {Math.round(stats.diffRollbackRate)}%
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-border bg-paper px-3.5 py-2.5 text-xs">
                  <span className="text-ink-secondary">防洗稿拦截次数</span>
                  <span className="font-semibold text-ink tabular-nums">
                    防洗稿拦截 {stats.plagiarismInterceptCount} 次
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-border bg-paper px-3.5 py-2.5 text-xs">
                  <span className="text-ink-secondary">累计候选修订记录</span>
                  <span className="font-semibold text-ink tabular-nums">
                    {stats.diffTotalCount} 次
                  </span>
                </div>
              </section>

              <section className="space-y-3 rounded-2xl border border-border bg-card p-5 shadow-[0_1px_3px_rgba(28,25,23,0.03)]">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-ink">最常复用素材分类 Top-5</h2>
                  <span className="rounded-full border border-accent-border bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent tabular-nums">
                    风格包调用 {stats.styleUsageCount} 次
                  </span>
                </div>

                {stats.topMaterialCategories.length > 0 ? (
                  <div className="space-y-2.5">
                    {stats.topMaterialCategories.slice(0, 5).map((item) => {
                      const pct = Math.max(8, Math.round((item.count / maxCategoryCount) * 100));
                      return (
                        <div key={item.category} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium text-ink">{item.category}</span>
                            <span className="text-ink-muted tabular-nums">{item.count} 次</span>
                          </div>
                          <div className="h-2 overflow-hidden rounded-full bg-track">
                            <div
                              className="h-full rounded-full bg-accent transition-all"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="rounded-xl border border-dashed border-border-strong py-6 text-center text-xs text-ink-muted">
                    使用双引擎融合精修后，这里会自动统计高频文笔素材分类。
                  </p>
                )}
              </section>
            </div>
          </>
        )
      )}

      {/* 页脚危险区（OPS C-82） */}
      <footer className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card px-5 py-4">
        <div className="text-xs text-ink-muted">
          数据自主权：可随时清空本地统计计数，不会影响任何已保存的小说正文、设定、素材或风格包。
        </div>
        <button
          type="button"
          disabled={clearing}
          onClick={() => void handleClearStats()}
          title="清空本地码字与效能统计记录（不影响小说内容）"
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-danger-border bg-danger-soft px-3.5 py-1.5 text-xs font-medium text-danger-ink transition hover:bg-danger hover:text-white disabled:cursor-not-allowed disabled:opacity-45"
        >
          {clearing ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
          清空本地统计记录
        </button>
      </footer>
    </div>
  );
}
