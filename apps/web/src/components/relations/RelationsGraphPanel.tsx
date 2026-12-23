'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2, Network, RefreshCw, Users } from 'lucide-react';
import { listCharacters, listRelationships } from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import type { CharacterCard, CharacterRelationship } from '@/types/workspace';

const REPULSION = 6500;
const SPRING_LENGTH = 195;
const SPRING_STRENGTH = 0.038;
const DAMPING = 0.88;
const CENTER_PULL = 0.012;

const ROLE_COLOR: Record<string, string> = {
  protagonist: '#C25934',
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

type SimNode = {
  id: string;
  name: string;
  role: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  pinned: boolean;
};

/** 暖白纸感角色关系力导向图。 */
export function RelationsGraphPanel() {
  const { context, assetVersion } = useWorkspaceStore();
  const projectId = context.projectId;
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nodesRef = useRef<SimNode[]>([]);
  const relsRef = useRef<CharacterRelationship[]>([]);
  const dragRef = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const rafRef = useRef<number | null>(null);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [nodeCount, setNodeCount] = useState(0);
  const [relCount, setRelCount] = useState(0);

  async function loadData() {
    if (!projectId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const [c, r] = await Promise.all([
        listCharacters(projectId).catch(() => [] as CharacterCard[]),
        listRelationships(projectId).catch(() => [] as CharacterRelationship[])
      ]);
      const rect = containerRef.current?.getBoundingClientRect();
      const cx = (rect?.width ?? 760) / 2;
      const cy = (rect?.height ?? 520) / 2;
      const n = c.length;
      const old = new Map(nodesRef.current.map((node) => [node.id, node]));
      nodesRef.current = c.map((ch, i) => {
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
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    if (assetVersion > 0) void loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetVersion]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    function resize() {
      if (!canvas || !container) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = container.clientWidth * dpr;
      canvas.height = container.clientHeight * dpr;
      canvas.style.width = container.clientWidth + 'px';
      canvas.style.height = container.clientHeight + 'px';
      ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    function step() {
      const nodes = nodesRef.current;
      const rels = relsRef.current;
      const w = container!.clientWidth;
      const h = container!.clientHeight;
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
        const pad = 56;
        nd.x = Math.min(Math.max(pad, w - pad), Math.max(pad, nd.x));
        nd.y = Math.min(Math.max(pad, h - pad), Math.max(pad, nd.y));
      }

      ctx!.clearRect(0, 0, w, h);

      // 连线
      for (const r of rels) {
        const a = idx.get(r.characterIdA);
        const b = idx.get(r.characterIdB);
        if (!a || !b) continue;
        ctx!.beginPath();
        ctx!.moveTo(a.x, a.y);
        ctx!.lineTo(b.x, b.y);
        ctx!.strokeStyle = 'rgba(120,113,108,0.32)';
        ctx!.lineWidth = Math.max(1.2, Math.min(3.5, Number(r.strength ?? 3) * 0.6));
        ctx!.stroke();
        if (r.relLabel) {
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          ctx!.font = '11px "PingFang SC", "Microsoft YaHei", sans-serif';
          const tw = ctx!.measureText(r.relLabel).width;
          ctx!.fillStyle = 'rgba(251,249,245,0.92)';
          ctx!.fillRect(mx - tw / 2 - 5, my - 9, tw + 10, 17);
          ctx!.fillStyle = '#57534E';
          ctx!.textAlign = 'center';
          ctx!.textBaseline = 'middle';
          ctx!.fillText(r.relLabel, mx, my);
        }
      }

      // 节点
      for (const nd of nodes) {
        const color = ROLE_COLOR[nd.role] ?? '#78716C';
        ctx!.beginPath();
        ctx!.arc(nd.x, nd.y, 18, 0, Math.PI * 2);
        ctx!.fillStyle = color;
        ctx!.fill();
        ctx!.lineWidth = 3;
        ctx!.strokeStyle = '#FFFFFF';
        ctx!.stroke();
        ctx!.fillStyle = '#1C1917';
        ctx!.font = '600 12.5px "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx!.textAlign = 'center';
        ctx!.textBaseline = 'top';
        ctx!.fillText(nd.name, nd.x, nd.y + 24);
      }

      rafRef.current = requestAnimationFrame(step);
    }
    rafRef.current = requestAnimationFrame(step);

    return () => {
      ro.disconnect();
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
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
    }
  }

  function onPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    const d = dragRef.current;
    if (d) {
      const node = nodesRef.current.find((nd) => nd.id === d.id);
      if (node) node.pinned = false;
      dragRef.current = null;
    }
    const canvas = e.target as HTMLCanvasElement;
    canvas.releasePointerCapture?.(e.pointerId);
  }

  return (
    <div className="flex h-full flex-col bg-[#FBF9F5]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E8E3D9] bg-white px-5 py-2.5">
        <div className="flex items-center gap-2 text-xs text-[#57534E]">
          <Network size={13} className="text-[#C25934]" />
          <span className="font-semibold text-[#1C1917]">关系网络</span>
          <span className="text-[#8C857B]">{nodeCount} 位角色 · {relCount} 条关系</span>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-[#57534E]">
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
            className="inline-flex items-center gap-1 rounded-lg border border-[#E8E3D9] bg-[#FBF9F5] px-2 py-1 text-[#57534E] transition hover:bg-[#F4F1EA] hover:text-[#1C1917] disabled:opacity-40"
          >
            {loading ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}刷新
          </button>
        </div>
      </div>

      <div ref={containerRef} className="relative min-h-0 flex-1">
        {!loading && nodeCount === 0 ? (
          <div className="grid h-full place-items-center text-center">
            <div className="space-y-2 text-[#8C857B]">
              <Users size={30} className="mx-auto text-[#C7BFAF]" />
              <div className="text-xs">还没有角色关系。在左侧聊出几位人物并建立联系后，这里会自动连线。</div>
            </div>
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            className="absolute inset-0 cursor-grab active:cursor-grabbing"
          />
        )}
        {errorMsg && (
          <div className="absolute bottom-3 left-3 rounded-xl border border-[#F3CFD5] bg-[#FDF2F4] px-3 py-1.5 text-xs text-[#C0394D]">{errorMsg}</div>
        )}
      </div>
    </div>
  );
}
