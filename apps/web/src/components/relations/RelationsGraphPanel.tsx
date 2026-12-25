'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, Network, RefreshCw, Users } from 'lucide-react';
import {
  getReadableErrorMessage,
  listCharacters,
  listRelationships
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import type { CharacterCard, CharacterRelationship } from '@/types/workspace';

const REPULSION = 6500;
const SPRING_LENGTH = 195;
const SPRING_STRENGTH = 0.038;
const DAMPING = 0.88;
const CENTER_PULL = 0.012;
export const SLEEP_SPEED_THRESHOLD = 0.15;
export const SLEEP_CALM_FRAMES = 15;

const ROLE_COLOR: Record<string, string> = {
  protagonist: '#C25934',
  deuteragonist: '#D97706',
  antagonist: '#C0394D',
  supporting: '#4F46E5',
  minor: '#78716C'
};
const ROLE_LABEL: Record<string, string> = {
  protagonist: '主角',
  antagonist: '反派',
  supporting: '配角',
  minor: '龙套'
};

export type SimNode = {
  id: string;
  name: string;
  role: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  pinned: boolean;
};

/** 计算力导向图当前总动能，用于判断是否已收敛并进入休眠（停止 60fps rAF 空转）。 */
export function computeTotalKineticEnergy(nodes: ReadonlyArray<SimNode>): number {
  let total = 0;
  for (const nd of nodes) {
    if (nd.pinned) continue;
    total += Math.abs(nd.vx) + Math.abs(nd.vy);
  }
  return total;
}

/** 单步物理推进（纯函数，便于单测验证收敛与休眠阈值）。 */
export function stepForceSimulation(
  nodes: SimNode[],
  rels: ReadonlyArray<CharacterRelationship>,
  width: number,
  height: number
): number {
  const w = Math.max(120, width);
  const h = Math.max(120, height);
  const cx = w / 2;
  const cy = h / 2;

  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      let dist2 = dx * dx + dy * dy;
      if (dist2 < 0.01) {
        dist2 = 0.01;
        dx = 0.5;
        dy = 0.5;
      }
      const dist = Math.sqrt(dist2);
      const force = REPULSION / dist2;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;
    }
  }

  const idx = new Map(nodes.map((nd) => [nd.id, nd]));
  for (const r of rels) {
    const a = idx.get(r.characterIdA);
    const b = idx.get(r.characterIdB);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
    const diff = dist - SPRING_LENGTH;
    const force = diff * SPRING_STRENGTH;
    const fx = (dx / dist) * force;
    const fy = (dy / dist) * force;
    a.vx += fx;
    a.vy += fy;
    b.vx -= fx;
    b.vy -= fy;
  }

  const pad = 56;
  for (const nd of nodes) {
    if (nd.pinned) {
      nd.vx = 0;
      nd.vy = 0;
      continue;
    }
    nd.vx += (cx - nd.x) * CENTER_PULL;
    nd.vy += (cy - nd.y) * CENTER_PULL;
    nd.vx *= DAMPING;
    nd.vy *= DAMPING;
    nd.x += nd.vx;
    nd.y += nd.vy;
    nd.x = Math.min(Math.max(pad, w - pad), Math.max(pad, nd.x));
    nd.y = Math.min(Math.max(pad, h - pad), Math.max(pad, nd.y));
  }

  return computeTotalKineticEnergy(nodes);
}

/** 暖白纸感角色关系力导向图：常驻 Canvas 防空态恢复失效 + 静止自动休眠 rAF。 */
export function RelationsGraphPanel() {
  const { context, assetVersion } = useWorkspaceStore();
  const projectId = context.projectId;
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nodesRef = useRef<SimNode[]>([]);
  const relsRef = useRef<CharacterRelationship[]>([]);
  const dragRef = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const rafRef = useRef<number | null>(null);
  const calmFramesRef = useRef(0);
  const wakeRef = useRef<() => void>(() => {});
  const drawOnceRef = useRef<() => void>(() => {});
  const loadSeqRef = useRef(0);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [nodeCount, setNodeCount] = useState(0);
  const [relCount, setRelCount] = useState(0);

  const loadData = useCallback(async () => {
    if (!projectId) {
      nodesRef.current = [];
      relsRef.current = [];
      setNodeCount(0);
      setRelCount(0);
      setLoading(false);
      return;
    }
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setErrorMsg('');
    try {
      const [c, r] = await Promise.all([
        listCharacters(projectId),
        listRelationships(projectId)
      ]);
      if (seq !== loadSeqRef.current) return;
      const rect = containerRef.current?.getBoundingClientRect();
      const cx = (rect?.width && rect.width > 0 ? rect.width : 760) / 2;
      const cy = (rect?.height && rect.height > 0 ? rect.height : 520) / 2;
      const n = c.length;
      const old = new Map(nodesRef.current.map((node) => [node.id, node]));
      nodesRef.current = c.map((ch: CharacterCard, i: number) => {
        const angle = (i / Math.max(1, n)) * Math.PI * 2;
        const prev = old.get(ch.id);
        return {
          id: ch.id,
          name: ch.name || '未命名',
          role: String(ch.storyRole || 'supporting'),
          x: prev?.x ?? cx + Math.cos(angle) * 160,
          y: prev?.y ?? cy + Math.sin(angle) * 160,
          vx: 0,
          vy: 0,
          pinned: false
        };
      });
      relsRef.current = r;
      setNodeCount(c.length);
      setRelCount(r.length);
      wakeRef.current();
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setErrorMsg(getReadableErrorMessage(e));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadData();
  }, [loadData, assetVersion]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    function isReducedMotion(): boolean {
      return typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    function resize() {
      if (!canvas || !container) return;
      const dpr = window.devicePixelRatio || 1;
      const w = container.clientWidth;
      const h = container.clientHeight;
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function renderFrame() {
      if (!container || !ctx) return;
      const nodes = nodesRef.current;
      const rels = relsRef.current;
      const w = container.clientWidth;
      const h = container.clientHeight;
      ctx.clearRect(0, 0, w, h);
      if (nodes.length === 0) return;

      const idx = new Map(nodes.map((nd) => [nd.id, nd]));

      // 连线
      for (const r of rels) {
        const a = idx.get(r.characterIdA);
        const b = idx.get(r.characterIdB);
        if (!a || !b) continue;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = 'rgba(120,113,108,0.32)';
        ctx.lineWidth = Math.max(1.2, Math.min(3.5, Number(r.strength ?? 3) * 0.6));
        ctx.stroke();
        if (r.relLabel) {
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          ctx.font = '11px "PingFang SC", "Microsoft YaHei", sans-serif';
          const tw = ctx.measureText(r.relLabel).width;
          ctx.fillStyle = 'rgba(251,249,245,0.94)';
          ctx.fillRect(mx - tw / 2 - 5, my - 9, tw + 10, 17);
          ctx.fillStyle = '#57534E';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(r.relLabel, mx, my);
        }
      }

      // 节点
      for (const nd of nodes) {
        const color = ROLE_COLOR[nd.role] ?? '#78716C';
        ctx.beginPath();
        ctx.arc(nd.x, nd.y, 18, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#FFFFFF';
        ctx.stroke();
        ctx.fillStyle = '#1C1917';
        ctx.font = '600 12.5px "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(nd.name, nd.x, nd.y + 24);
      }
    }

    function stopLoop() {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    }

    function step() {
      rafRef.current = null;
      if (!container) return;
      const nodes = nodesRef.current;
      if (nodes.length === 0) {
        renderFrame();
        return;
      }
      const totalSpeed = stepForceSimulation(
        nodes,
        relsRef.current,
        container.clientWidth,
        container.clientHeight
      );
      renderFrame();

      if (dragRef.current !== null) {
        calmFramesRef.current = 0;
        rafRef.current = requestAnimationFrame(step);
        return;
      }

      if (totalSpeed < SLEEP_SPEED_THRESHOLD) {
        calmFramesRef.current += 1;
        if (calmFramesRef.current >= SLEEP_CALM_FRAMES) {
          // 物理模拟已静止收敛，自动停止 rAF 循环进入休眠
          return;
        }
      } else {
        calmFramesRef.current = 0;
      }

      rafRef.current = requestAnimationFrame(step);
    }

    function wake() {
      resize();
      const nodes = nodesRef.current;
      if (nodes.length === 0) {
        stopLoop();
        renderFrame();
        return;
      }
      // 遵守 prefers-reduced-motion：静态收敛后单帧绘制，不启动连续动画循环
      if (isReducedMotion() && dragRef.current === null) {
        stopLoop();
        for (let i = 0; i < 120; i++) {
          const speed = stepForceSimulation(
            nodes,
            relsRef.current,
            container!.clientWidth,
            container!.clientHeight
          );
          if (speed < SLEEP_SPEED_THRESHOLD) break;
        }
        renderFrame();
        return;
      }
      calmFramesRef.current = 0;
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(step);
      }
    }

    wakeRef.current = wake;
    drawOnceRef.current = renderFrame;

    resize();
    const ro = new ResizeObserver(() => {
      resize();
      wake();
    });
    ro.observe(container);
    wake();

    return () => {
      ro.disconnect();
      stopLoop();
    };
  }, []);

  function getHit(x: number, y: number): SimNode | null {
    for (const nd of nodesRef.current) {
      if ((nd.x - x) ** 2 + (nd.y - y) ** 2 <= 20 * 20) return nd;
    }
    return null;
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = e.target as HTMLCanvasElement;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = getHit(x, y);
    if (hit) {
      hit.pinned = true;
      dragRef.current = { id: hit.id, dx: hit.x - x, dy: hit.y - y };
      canvas.setPointerCapture(e.pointerId);
      wakeRef.current();
    }
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const d = dragRef.current;
    if (!d) return;
    const rect = (e.target as HTMLCanvasElement).getBoundingClientRect();
    const node = nodesRef.current.find((nd) => nd.id === d.id);
    if (node) {
      node.x = e.clientX - rect.left + d.dx;
      node.y = e.clientY - rect.top + d.dy;
      drawOnceRef.current();
      wakeRef.current();
    }
  }

  function onPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    const d = dragRef.current;
    if (d) {
      const node = nodesRef.current.find((nd) => nd.id === d.id);
      if (node) node.pinned = false;
      dragRef.current = null;
      wakeRef.current();
    }
    const canvas = e.target as HTMLCanvasElement;
    canvas.releasePointerCapture?.(e.pointerId);
  }

  return (
    <div className="flex h-full flex-col bg-paper">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-5 py-2.5">
        <div className="flex items-center gap-2 text-xs text-ink-secondary">
          <Network size={13} className="text-accent" />
          <span className="font-semibold text-ink">关系网络</span>
          <span className="text-ink-muted">{nodeCount} 位角色 · {relCount} 条关系</span>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-ink-secondary">
          {Object.entries(ROLE_LABEL).map(([k, v]) => (
            <span key={k} className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full" style={{ backgroundColor: ROLE_COLOR[k] }} />
              {v}
            </span>
          ))}
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            title={loading ? '正在刷新关系图谱…' : '刷新角色与关系数据'}
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-paper px-2 py-1 text-ink-secondary transition hover:bg-parchment hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
          >
            {loading ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
            刷新
          </button>
        </div>
      </div>

      <div ref={containerRef} className="relative min-h-0 flex-1">
        {/* Canvas 始终保持挂载，空态/加载态以覆盖层呈现，彻底避免 0 角色新增后永久空白 */}
        <canvas
          ref={canvasRef}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          className={[
            'absolute inset-0 cursor-grab active:cursor-grabbing',
            nodeCount === 0 ? 'pointer-events-none opacity-0' : 'opacity-100'
          ].join(' ')}
        />

        {loading && nodeCount === 0 && (
          <div className="absolute inset-0 grid place-items-center bg-paper/80 text-center">
            <div className="flex items-center gap-2 text-xs text-ink-muted">
              <Loader2 size={16} className="animate-spin text-accent" />
              <span>正在加载角色关系…</span>
            </div>
          </div>
        )}

        {!loading && nodeCount === 0 && !errorMsg && (
          <div className="absolute inset-0 grid place-items-center text-center">
            <div className="space-y-2 text-ink-muted">
              <Users size={30} className="mx-auto text-border-strong" />
              <div className="text-xs">还没有角色关系。在左侧聊出几位人物并建立联系后，这里会自动连线。</div>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="absolute bottom-3 left-3 flex items-center gap-2 rounded-xl border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-ink">
            <AlertCircle size={13} className="shrink-0 text-danger" />
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => void loadData()}
              className="ml-1 shrink-0 rounded-md border border-danger-border bg-card px-2 py-0.5 text-[11px] font-medium text-danger-ink hover:bg-white"
            >
              重试
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
