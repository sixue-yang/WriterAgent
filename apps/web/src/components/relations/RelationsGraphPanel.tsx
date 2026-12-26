'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Loader2,
  Minus,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  UserCog,
  Users,
  X
} from 'lucide-react';
import {
  deleteRelationship,
  getReadableErrorMessage,
  listCharacters,
  listEffectiveCharacterStates,
  listRelationships
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { subscribeThemeChange } from '@/lib/theme';
import { useToast } from '@/components/ui/toast';
import { useConfirmDanger } from '@/components/ui/confirm-dialog';
import { RelationshipModal } from './RelationshipModal';
import type { CharacterCard, CharacterRelationship, CharacterState } from '@/types/workspace';

const REPULSION = 6500;
const SPRING_LENGTH = 195;
const SPRING_STRENGTH = 0.038;
const DAMPING = 0.88;
const CENTER_PULL = 0.012;
export const SLEEP_SPEED_THRESHOLD = 0.15;
export const SLEEP_CALM_FRAMES = 15;
export const MIN_GRAPH_ZOOM = 0.4;
export const MAX_GRAPH_ZOOM = 2.2;
export const RELATIONS_MIN_CHAR_TOOLTIP = '至少需要 2 位角色才能建立关系';

const ROLE_TOKEN_VAR: Record<string, string> = {
  protagonist: '--accent',
  deuteragonist: '--warn',
  antagonist: '--danger',
  supporting: '--locked',
  minor: '--ink-muted'
};
const ROLE_LABEL: Record<string, string> = {
  protagonist: '主角',
  deuteragonist: '重要配角',
  antagonist: '反派',
  supporting: '配角',
  minor: '龙套'
};

export type CanvasThemeTokens = {
  ink: string;
  inkSecondary: string;
  inkMuted: string;
  card: string;
  accent: string;
  warn: string;
  danger: string;
  locked: string;
  canvasEdge: string;
  canvasLabelBg: string;
  highlightPulse: string;
};

/** 从 document.documentElement 实时读取 DESIGN.md v1.3.0 双主题 CSS 变量（供 Canvas 渲染动态响应暗色切换）。 */
export function readCanvasThemeTokens(): CanvasThemeTokens {
  const readVar = (name: string, fallback: string): string => {
    if (typeof window === 'undefined' || typeof document === 'undefined' || !document.documentElement) {
      return fallback;
    }
    const val = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return val || fallback;
  };
  return {
    ink: readVar('--ink', 'rgb(28, 25, 23)'),
    inkSecondary: readVar('--ink-secondary', 'rgb(87, 83, 78)'),
    inkMuted: readVar('--ink-muted', 'rgb(110, 104, 96)'),
    card: readVar('--card', 'rgb(255, 255, 255)'),
    accent: readVar('--accent', 'rgb(194, 89, 52)'),
    warn: readVar('--warn', 'rgb(180, 83, 9)'),
    danger: readVar('--danger', 'rgb(192, 57, 77)'),
    locked: readVar('--locked', 'rgb(109, 40, 217)'),
    canvasEdge: readVar('--canvas-edge', 'rgba(120, 113, 108, 0.35)'),
    canvasLabelBg: readVar('--canvas-label-bg', 'rgba(251, 249, 245, 0.92)'),
    highlightPulse: readVar('--highlight-pulse', 'rgba(194, 89, 52, 0.18)')
  };
}

function resolveRoleCanvasColor(role: string, tokens: CanvasThemeTokens): string {
  switch (role) {
    case 'protagonist':
      return tokens.accent;
    case 'deuteragonist':
      return tokens.warn;
    case 'antagonist':
      return tokens.danger;
    case 'supporting':
      return tokens.locked;
    default:
      return tokens.inkMuted;
  }
}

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

export type GraphViewport = {
  zoom: number;
  panX: number;
  panY: number;
};

export function clampZoom(zoom: number): number {
  return Math.min(MAX_GRAPH_ZOOM, Math.max(MIN_GRAPH_ZOOM, Math.round(zoom * 100) / 100));
}

export function screenToWorld(
  sx: number,
  sy: number,
  viewport: GraphViewport
): { x: number; y: number } {
  return {
    x: (sx - viewport.panX) / viewport.zoom,
    y: (sy - viewport.panY) / viewport.zoom
  };
}

export function worldToScreen(
  wx: number,
  wy: number,
  viewport: GraphViewport
): { x: number; y: number } {
  return {
    x: wx * viewport.zoom + viewport.panX,
    y: wy * viewport.zoom + viewport.panY
  };
}

/** 计算节点速览浮卡位置并自动避让画布右/下/左/上边界。 */
export function computeQuickCardPosition(
  screenX: number,
  screenY: number,
  canvasWidth: number,
  canvasHeight: number,
  cardWidth = 264,
  cardHeight = 148
): { left: number; top: number } {
  const gap = 22;
  let left = screenX + gap;
  if (left + cardWidth > canvasWidth - 12) {
    left = Math.max(12, screenX - cardWidth - gap);
  }
  let top = screenY - 24;
  if (top + cardHeight > canvasHeight - 12) {
    top = Math.max(12, canvasHeight - cardHeight - 12);
  }
  if (top < 12) top = 12;
  return { left, top };
}

/** 计算点到线段的最短距离（用于点击选中关系连线）。 */
export function pointToSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 < 0.0001) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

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

  const connectedIds = new Set<string>();
  for (const r of rels) {
    connectedIds.add(r.characterIdA);
    connectedIds.add(r.characterIdB);
  }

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
      const hasIsolated = !connectedIds.has(a.id) || !connectedIds.has(b.id);
      const force = (hasIsolated ? REPULSION * 1.45 : REPULSION) / dist2;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;
    }
  }

  const idx = new Map(nodes.map((nd) => [nd.id, nd]));
  const edgeMidpoints: Array<{ mx: number; my: number }> = [];
  for (const r of rels) {
    const a = idx.get(r.characterIdA);
    const b = idx.get(r.characterIdB);
    if (!a || !b) continue;
    edgeMidpoints.push({ mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 });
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

  // v1.3 P2-03：孤立无连线节点避开关系连线中点标签区域，防止节点名与边标签重叠
  if (edgeMidpoints.length > 0) {
    const labelAvoidRadius = 76;
    for (const nd of nodes) {
      if (nd.pinned || connectedIds.has(nd.id)) continue;
      for (const mid of edgeMidpoints) {
        let dx = nd.x - mid.mx;
        let dy = nd.y - mid.my;
        const dist = Math.hypot(dx, dy);
        if (dist < labelAvoidRadius) {
          if (dist < 0.5) {
            dx = 1;
            dy = -1;
          }
          const norm = Math.hypot(dx, dy) || 1;
          const push = ((labelAvoidRadius - dist) / labelAvoidRadius) * 2.4;
          nd.vx += (dx / norm) * push;
          nd.vy += (dy / norm) * push;
        }
      }
    }
  }

  const pad = 56;
  for (const nd of nodes) {
    if (nd.pinned) {
      nd.vx = 0;
      nd.vy = 0;
      continue;
    }
    const pull = connectedIds.has(nd.id) ? CENTER_PULL : CENTER_PULL * 0.45;
    nd.vx += (cx - nd.x) * pull;
    nd.vy += (cy - nd.y) * pull;
    nd.vx *= DAMPING;
    nd.vy *= DAMPING;
    nd.x += nd.vx;
    nd.y += nd.vy;
    nd.x = Math.min(Math.max(pad, w - pad), Math.max(pad, nd.x));
    nd.y = Math.min(Math.max(pad, h - pad), Math.max(pad, nd.y));
  }

  return computeTotalKineticEnergy(nodes);
}

/** 暖白纸感角色关系力导向图：缩放平移 + 节点速览浮卡 + 手工关系 CRUD + 可折叠关系列表 + rAF 静止休眠。 */
export function RelationsGraphPanel() {
  const { context, assetVersion, bumpAssetVersion, navigateCanvas } = useWorkspaceStore();
  const { show } = useToast();
  const confirmDanger = useConfirmDanger();
  const projectId = context.projectId;

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nodesRef = useRef<SimNode[]>([]);
  const relsRef = useRef<CharacterRelationship[]>([]);
  const viewportRef = useRef<GraphViewport>({ zoom: 1, panX: 0, panY: 0 });
  const selectedNodeIdRef = useRef<string | null>(null);
  const dragNodeRef = useRef<{
    id: string;
    dx: number;
    dy: number;
    startClientX: number;
    startClientY: number;
    moved: boolean;
  } | null>(null);
  const panDragRef = useRef<{
    startClientX: number;
    startClientY: number;
    startPanX: number;
    startPanY: number;
    moved: boolean;
  } | null>(null);
  const rafRef = useRef<number | null>(null);
  const calmFramesRef = useRef(0);
  const wakeRef = useRef<() => void>(() => {});
  const drawOnceRef = useRef<() => void>(() => {});
  const loadSeqRef = useRef(0);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [characters, setCharacters] = useState<CharacterCard[]>([]);
  const [relationships, setRelationships] = useState<CharacterRelationship[]>([]);
  const [effectiveStates, setEffectiveStates] = useState<Map<string, CharacterState>>(new Map());
  const [zoomPct, setZoomPct] = useState(100);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [quickCardPos, setQuickCardPos] = useState<{ left: number; top: number } | null>(null);
  const [listExpanded, setListExpanded] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingRel, setEditingRel] = useState<CharacterRelationship | null>(null);
  const [modalSourceId, setModalSourceId] = useState<string | null>(null);
  const [deletingRelId, setDeletingRelId] = useState<string | null>(null);

  selectedNodeIdRef.current = selectedNodeId;

  const syncQuickCardPosition = useCallback((nodeId: string | null) => {
    if (!nodeId || !containerRef.current) {
      setQuickCardPos(null);
      return;
    }
    const nd = nodesRef.current.find((item) => item.id === nodeId);
    if (!nd) {
      setQuickCardPos(null);
      return;
    }
    const screen = worldToScreen(nd.x, nd.y, viewportRef.current);
    setQuickCardPos(
      computeQuickCardPosition(
        screen.x,
        screen.y,
        containerRef.current.clientWidth,
        containerRef.current.clientHeight
      )
    );
  }, []);

  const loadData = useCallback(async () => {
    if (!projectId) {
      nodesRef.current = [];
      relsRef.current = [];
      setCharacters([]);
      setRelationships([]);
      setEffectiveStates(new Map());
      setSelectedNodeId(null);
      setQuickCardPos(null);
      setLoading(false);
      return;
    }
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setErrorMsg('');
    try {
      const [c, r, states] = await Promise.all([
        listCharacters(projectId),
        listRelationships(projectId),
        listEffectiveCharacterStates(projectId).catch(() => [] as CharacterState[])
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
      setCharacters(c);
      setRelationships(r);
      setEffectiveStates(new Map(states.map((st) => [st.characterId, st])));
      if (selectedNodeIdRef.current && !c.some((ch) => ch.id === selectedNodeIdRef.current)) {
        setSelectedNodeId(null);
        setQuickCardPos(null);
      }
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
      return (
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      );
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
      const vp = viewportRef.current;
      const activeNodeId = selectedNodeIdRef.current;
      const themeTokens = readCanvasThemeTokens();

      ctx.clearRect(0, 0, w, h);
      if (nodes.length === 0) return;

      const idx = new Map(nodes.map((nd) => [nd.id, nd]));
      const oneHopSet = new Set<string>();
      if (activeNodeId) {
        oneHopSet.add(activeNodeId);
        for (const r of rels) {
          if (r.characterIdA === activeNodeId) oneHopSet.add(r.characterIdB);
          if (r.characterIdB === activeNodeId) oneHopSet.add(r.characterIdA);
        }
      }

      ctx.save();
      ctx.translate(vp.panX, vp.panY);
      ctx.scale(vp.zoom, vp.zoom);

      // 连线
      for (const r of rels) {
        const a = idx.get(r.characterIdA);
        const b = idx.get(r.characterIdB);
        if (!a || !b) continue;
        const isHighlighted =
          !activeNodeId || r.characterIdA === activeNodeId || r.characterIdB === activeNodeId;

        ctx.save();
        ctx.globalAlpha = isHighlighted ? 1 : 0.25;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle =
          activeNodeId && isHighlighted ? themeTokens.accent : themeTokens.canvasEdge;
        const tensionVal = Number(r.tension ?? r.strength ?? 3);
        ctx.lineWidth = Math.max(1.2, Math.min(3.5, tensionVal * 0.6));
        ctx.stroke();

        // 单向箭头
        if (r.bidirectional === false) {
          const angle = Math.atan2(b.y - a.y, b.x - a.x);
          const tipX = b.x - Math.cos(angle) * 21;
          const tipY = b.y - Math.sin(angle) * 21;
          const headLen = 8;
          ctx.beginPath();
          ctx.moveTo(tipX, tipY);
          ctx.lineTo(
            tipX - headLen * Math.cos(angle - Math.PI / 6),
            tipY - headLen * Math.sin(angle - Math.PI / 6)
          );
          ctx.lineTo(
            tipX - headLen * Math.cos(angle + Math.PI / 6),
            tipY - headLen * Math.sin(angle + Math.PI / 6)
          );
          ctx.closePath();
          ctx.fillStyle = activeNodeId && isHighlighted ? themeTokens.accent : themeTokens.inkMuted;
          ctx.fill();
        }

        const label = r.relLabel || r.relType;
        if (label) {
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          ctx.font = '11px "PingFang SC", "Microsoft YaHei", sans-serif';
          const tw = ctx.measureText(label).width;
          ctx.fillStyle = themeTokens.canvasLabelBg;
          ctx.fillRect(mx - tw / 2 - 5, my - 9, tw + 10, 17);
          ctx.fillStyle =
            activeNodeId && isHighlighted ? themeTokens.accent : themeTokens.inkSecondary;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, mx, my);
        }
        ctx.restore();
      }

      // 节点
      for (const nd of nodes) {
        const isDimmed = Boolean(activeNodeId && !oneHopSet.has(nd.id));
        const isSelected = activeNodeId === nd.id;
        const color = resolveRoleCanvasColor(nd.role, themeTokens);

        ctx.save();
        ctx.globalAlpha = isDimmed ? 0.35 : 1;
        if (isSelected) {
          ctx.beginPath();
          ctx.arc(nd.x, nd.y, 24, 0, Math.PI * 2);
          ctx.fillStyle = themeTokens.highlightPulse;
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(nd.x, nd.y, 18, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = isSelected ? 3.5 : 3;
        ctx.strokeStyle = isSelected ? themeTokens.accent : themeTokens.card;
        ctx.stroke();
        ctx.fillStyle = themeTokens.ink;
        ctx.font = '600 12.5px "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(nd.name, nd.x, nd.y + 24);
        ctx.restore();
      }

      ctx.restore();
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

      if (dragNodeRef.current !== null) {
        calmFramesRef.current = 0;
        rafRef.current = requestAnimationFrame(step);
        return;
      }

      if (totalSpeed < SLEEP_SPEED_THRESHOLD) {
        calmFramesRef.current += 1;
        if (calmFramesRef.current >= SLEEP_CALM_FRAMES) {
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
      if (isReducedMotion() && dragNodeRef.current === null) {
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
    const unsubTheme = subscribeThemeChange(() => {
      renderFrame();
    });
    wake();

    return () => {
      unsubTheme();
      ro.disconnect();
      stopLoop();
    };
  }, []);

  useEffect(() => {
    drawOnceRef.current();
    syncQuickCardPosition(selectedNodeId);
  }, [selectedNodeId, syncQuickCardPosition]);

  function applyZoomAroundPoint(nextZoomRaw: number, pivotScreenX: number, pivotScreenY: number) {
    const prev = viewportRef.current;
    const nextZoom = clampZoom(nextZoomRaw);
    if (nextZoom === prev.zoom) return;
    const worldPivot = screenToWorld(pivotScreenX, pivotScreenY, prev);
    viewportRef.current = {
      zoom: nextZoom,
      panX: pivotScreenX - worldPivot.x * nextZoom,
      panY: pivotScreenY - worldPivot.y * nextZoom
    };
    setZoomPct(Math.round(nextZoom * 100));
    drawOnceRef.current();
    syncQuickCardPosition(selectedNodeIdRef.current);
  }

  function handleZoomButton(delta: number) {
    const container = containerRef.current;
    const cx = (container?.clientWidth ?? 720) / 2;
    const cy = (container?.clientHeight ?? 480) / 2;
    applyZoomAroundPoint(viewportRef.current.zoom + delta, cx, cy);
  }

  function handleResetView() {
    viewportRef.current = { zoom: 1, panX: 0, panY: 0 };
    setZoomPct(100);
    drawOnceRef.current();
    syncQuickCardPosition(selectedNodeIdRef.current);
  }

  function handleWheel(e: React.WheelEvent<HTMLCanvasElement>) {
    e.preventDefault();
    const rect = (e.target as HTMLCanvasElement).getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    applyZoomAroundPoint(viewportRef.current.zoom * factor, sx, sy);
  }

  function getHitNode(wx: number, wy: number): SimNode | null {
    for (const nd of nodesRef.current) {
      if ((nd.x - wx) ** 2 + (nd.y - wy) ** 2 <= 21 * 21) return nd;
    }
    return null;
  }

  function getHitRelationship(wx: number, wy: number): CharacterRelationship | null {
    const idx = new Map(nodesRef.current.map((nd) => [nd.id, nd]));
    let best: { rel: CharacterRelationship; dist: number } | null = null;
    for (const r of relsRef.current) {
      const a = idx.get(r.characterIdA);
      const b = idx.get(r.characterIdB);
      if (!a || !b) continue;
      const dist = pointToSegmentDistance(wx, wy, a.x, a.y, b.x, b.y);
      if (dist <= 9 && (!best || dist < best.dist)) {
        best = { rel: r, dist };
      }
    }
    return best?.rel ?? null;
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = e.target as HTMLCanvasElement;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = screenToWorld(sx, sy, viewportRef.current);
    const hit = getHitNode(world.x, world.y);

    if (hit) {
      hit.pinned = true;
      dragNodeRef.current = {
        id: hit.id,
        dx: hit.x - world.x,
        dy: hit.y - world.y,
        startClientX: e.clientX,
        startClientY: e.clientY,
        moved: false
      };
      canvas.setPointerCapture(e.pointerId);
      wakeRef.current();
    } else {
      panDragRef.current = {
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: viewportRef.current.panX,
        startPanY: viewportRef.current.panY,
        moved: false
      };
      canvas.setPointerCapture(e.pointerId);
    }
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const nodeDrag = dragNodeRef.current;
    if (nodeDrag) {
      const movedDist = Math.hypot(
        e.clientX - nodeDrag.startClientX,
        e.clientY - nodeDrag.startClientY
      );
      if (movedDist > 4) nodeDrag.moved = true;
      const rect = (e.target as HTMLCanvasElement).getBoundingClientRect();
      const world = screenToWorld(
        e.clientX - rect.left,
        e.clientY - rect.top,
        viewportRef.current
      );
      const node = nodesRef.current.find((nd) => nd.id === nodeDrag.id);
      if (node) {
        node.x = world.x + nodeDrag.dx;
        node.y = world.y + nodeDrag.dy;
        drawOnceRef.current();
        if (selectedNodeIdRef.current === node.id) {
          syncQuickCardPosition(node.id);
        }
        wakeRef.current();
      }
      return;
    }

    const panDrag = panDragRef.current;
    if (panDrag) {
      const dx = e.clientX - panDrag.startClientX;
      const dy = e.clientY - panDrag.startClientY;
      if (Math.hypot(dx, dy) > 4) panDrag.moved = true;
      viewportRef.current = {
        ...viewportRef.current,
        panX: panDrag.startPanX + dx,
        panY: panDrag.startPanY + dy
      };
      drawOnceRef.current();
      syncQuickCardPosition(selectedNodeIdRef.current);
    }
  }

  function onPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = e.target as HTMLCanvasElement;
    const rect = canvas.getBoundingClientRect();

    const nodeDrag = dragNodeRef.current;
    if (nodeDrag) {
      const node = nodesRef.current.find((nd) => nd.id === nodeDrag.id);
      if (node) node.pinned = false;
      if (!nodeDrag.moved) {
        setSelectedNodeId((prev) => (prev === nodeDrag.id ? null : nodeDrag.id));
      }
      dragNodeRef.current = null;
      wakeRef.current();
    }

    const panDrag = panDragRef.current;
    if (panDrag) {
      if (!panDrag.moved) {
        const world = screenToWorld(
          e.clientX - rect.left,
          e.clientY - rect.top,
          viewportRef.current
        );
        const hitRel = getHitRelationship(world.x, world.y);
        if (hitRel) {
          setEditingRel(hitRel);
          setModalSourceId(null);
          setModalOpen(true);
        } else {
          setSelectedNodeId(null);
          setQuickCardPos(null);
        }
      }
      panDragRef.current = null;
    }

    canvas.releasePointerCapture?.(e.pointerId);
  }

  async function handleDeleteRelFromList(rel: CharacterRelationship) {
    if (!projectId || deletingRelId) return;
    const nameA = charMap.get(rel.characterIdA)?.name ?? '角色A';
    const nameB = charMap.get(rel.characterIdB)?.name ?? '角色B';
    const ok = await confirmDanger(
      `删除「${nameA} ↔ ${nameB}」的关系？`,
      '删除后将从关系图谱中移除该连线，角色设定本身不受影响。',
      '确认删除'
    );
    if (!ok) return;
    setDeletingRelId(rel.id);
    try {
      await deleteRelationship(projectId, rel.id);
      show('已删除人物关系', { type: 'success' });
      bumpAssetVersion('relationships');
      await loadData();
    } catch (error) {
      show(getReadableErrorMessage(error), { type: 'error' });
    } finally {
      setDeletingRelId(null);
    }
  }

  const charMap = useMemo(() => new Map(characters.map((c) => [c.id, c])), [characters]);
  const selectedCharacter = selectedNodeId ? charMap.get(selectedNodeId) ?? null : null;
  const selectedState = selectedNodeId ? effectiveStates.get(selectedNodeId) : undefined;
  const selectedSummary =
    selectedState?.currentGoal ||
    selectedState?.currentStatus ||
    selectedCharacter?.externalGoal ||
    selectedCharacter?.primaryFunction ||
    '暂无近期状态摘要，点击编辑完善角色卡。';

  const canCreateRelationship = characters.length >= 2;

  return (
    <div className="flex h-full flex-col bg-paper">
      {/* 顶栏（缩放 / 重置 / 新增关系 / 刷新，1024px 不折行挤压） */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-5 py-2.5">
        <div className="flex items-center gap-2 text-xs text-ink-secondary">
          <Network size={14} className="shrink-0 text-accent" />
          <span className="font-semibold text-ink">关系网络</span>
          <span className="text-ink-muted">
            {characters.length} 位角色 · {relationships.length} 条关系
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-secondary">
          <div className="hidden items-center gap-2.5 xl:flex">
            {(['protagonist', 'antagonist', 'supporting', 'minor'] as const).map((k) => (
              <span key={k} className="inline-flex items-center gap-1">
                <span
                className="size-2 rounded-full"
                style={{ backgroundColor: `var(${ROLE_TOKEN_VAR[k] ?? '--ink-muted'})` }}
              />
                {ROLE_LABEL[k]}
              </span>
            ))}
          </div>

          <div className="flex items-center gap-0.5 rounded-lg border border-border bg-paper p-0.5">
            <button
              type="button"
              onClick={() => handleZoomButton(-0.2)}
              disabled={zoomPct <= Math.round(MIN_GRAPH_ZOOM * 100)}
              title="缩小视图"
              aria-label="缩小视图"
              className="rounded-md p-1 text-ink-secondary transition hover:bg-track hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Minus size={11} />
            </button>
            <span className="min-w-[40px] text-center font-mono text-[11px] text-ink">
              {zoomPct}%
            </span>
            <button
              type="button"
              onClick={() => handleZoomButton(0.2)}
              disabled={zoomPct >= Math.round(MAX_GRAPH_ZOOM * 100)}
              title="放大视图"
              aria-label="放大视图"
              className="rounded-md p-1 text-ink-secondary transition hover:bg-track hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus size={11} />
            </button>
            <button
              type="button"
              onClick={handleResetView}
              title="重置缩放与居中视图"
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium text-ink-secondary transition hover:bg-track hover:text-ink"
            >
              <RotateCcw size={10} />
              重置视图
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setEditingRel(null);
              setModalSourceId(null);
              setModalOpen(true);
            }}
            disabled={!canCreateRelationship}
            title={!canCreateRelationship ? RELATIONS_MIN_CHAR_TOOLTIP : '手动建立两位角色之间的关系'}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-btn-primary px-2.5 py-1 text-[11px] font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Plus size={11} />
            新增关系
          </button>

          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            title={loading ? '正在刷新关系图谱…' : '刷新角色与关系数据'}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-paper px-2 py-1 text-ink-secondary transition hover:bg-parchment hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
          >
            {loading ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
            刷新
          </button>
        </div>
      </div>

      {/* 画布容器 */}
      <div ref={containerRef} className="relative min-h-0 flex-1 overflow-hidden">
        <canvas
          ref={canvasRef}
          onWheel={handleWheel}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          className={[
            'absolute inset-0 cursor-grab active:cursor-grabbing',
            characters.length === 0 ? 'pointer-events-none opacity-0' : 'opacity-100'
          ].join(' ')}
        />

        {/* 单击节点轻量速览浮卡（自动避让画布边缘） */}
        {selectedCharacter && quickCardPos && (
          <div
            style={{ left: quickCardPos.left, top: quickCardPos.top }}
            className="absolute z-20 w-[264px] rounded-2xl border border-border bg-card p-3.5 shadow-[0_12px_32px_rgba(28,25,23,0.12)]"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{
                    backgroundColor: `var(${ROLE_TOKEN_VAR[selectedCharacter.storyRole] ?? '--ink-muted'})`
                  }}
                  />
                  <span className="truncate text-[13.5px] font-semibold text-ink">
                    {selectedCharacter.name}
                  </span>
                  <span className="shrink-0 rounded-full bg-parchment px-1.5 py-0.5 text-[10px] font-medium text-ink-secondary">
                    {ROLE_LABEL[selectedCharacter.storyRole] ?? selectedCharacter.storyRole}
                  </span>
                </div>
                <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-5 text-ink-secondary">
                  {selectedSummary}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedNodeId(null);
                  setQuickCardPos(null);
                }}
                aria-label="关闭角色速览卡"
                className="shrink-0 rounded p-0.5 text-ink-muted hover:bg-parchment hover:text-ink"
              >
                <X size={12} />
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border pt-2.5">
              <button
                type="button"
                onClick={() =>
                  navigateCanvas({
                    panel: 'assets',
                    selection: { kind: 'character', id: selectedCharacter.id }
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg bg-btn-primary px-2.5 py-1 text-[11px] font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
              >
                <UserCog size={11} />
                编辑角色卡
              </button>
              <button
                type="button"
                disabled={!canCreateRelationship}
                title={!canCreateRelationship ? RELATIONS_MIN_CHAR_TOOLTIP : '以该角色为起点建立新关系'}
                onClick={() => {
                  setEditingRel(null);
                  setModalSourceId(selectedCharacter.id);
                  setModalOpen(true);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-accent-border bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent transition hover:bg-accent-soft/80 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Plus size={11} />
                以此角色新增关系
              </button>
            </div>
          </div>
        )}

        {loading && characters.length === 0 && (
          <div className="absolute inset-0 grid place-items-center bg-paper/80 text-center">
            <div className="flex items-center gap-2 text-xs text-ink-muted">
              <Loader2 size={16} className="animate-spin text-accent" />
              <span>正在加载角色关系…</span>
            </div>
          </div>
        )}

        {!loading && characters.length === 0 && !errorMsg && (
          <div className="absolute inset-0 grid place-items-center text-center">
            <div className="space-y-2 text-ink-muted">
              <Users size={30} className="mx-auto text-border-strong" />
              <div className="text-xs">
                还没有角色关系。先在设定目录或左侧对话创建至少 2 位角色，即可建立人物关系网。
              </div>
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
              className="ml-1 shrink-0 rounded-md border border-danger-border bg-card px-2 py-0.5 text-[11px] font-medium text-danger-ink hover:bg-sunken"
            >
              重试
            </button>
          </div>
        )}
      </div>

      {/* 底部可折叠「关系列表」（无障碍 & 高密度连线兜底） */}
      <div className="shrink-0 border-t border-border bg-card">
        <button
          type="button"
          onClick={() => setListExpanded((v) => !v)}
          className="flex h-9 w-full items-center justify-between px-5 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
        >
          <span>关系列表（{relationships.length} 条）</span>
          <span className="inline-flex items-center gap-1 text-[11px] text-ink-muted">
            {listExpanded ? '收起' : '展开'}
            {listExpanded ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          </span>
        </button>

        {listExpanded && (
          <div className="max-h-[220px] overflow-auto border-t border-border bg-paper px-5 py-2.5">
            {relationships.length === 0 ? (
              <div className="py-2 text-center text-xs text-ink-muted">
                暂无连线，可点击顶栏「新增关系」手动添加。
              </div>
            ) : (
              <div className="space-y-1.5">
                {relationships.map((rel) => {
                  const nameA = charMap.get(rel.characterIdA)?.name ?? '未知角色';
                  const nameB = charMap.get(rel.characterIdB)?.name ?? '未知角色';
                  const label = rel.relLabel || rel.relType || '关联';
                  const tensionVal = Number(rel.tension ?? rel.strength ?? 3);
                  return (
                    <div
                      key={rel.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs"
                    >
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                        <span className="font-medium text-ink">{nameA}</span>
                        {rel.bidirectional === false ? (
                          <ArrowRight size={11} className="text-ink-muted" />
                        ) : (
                          <ArrowLeftRight size={11} className="text-ink-muted" />
                        )}
                        <span className="font-medium text-ink">{nameB}</span>
                        <span className="rounded-full border border-accent-border bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent">
                          {label}
                        </span>
                        <span className="text-[11px] text-ink-muted">张力 ★{tensionVal}</span>
                        {rel.description && (
                          <span className="truncate text-[11px] text-ink-muted">
                            · {rel.description}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingRel(rel);
                            setModalSourceId(null);
                            setModalOpen(true);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-border bg-paper px-2 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
                        >
                          <Pencil size={10} />
                          编辑
                        </button>
                        <button
                          type="button"
                          disabled={deletingRelId === rel.id}
                          onClick={() => void handleDeleteRelFromList(rel)}
                          className="inline-flex items-center gap-1 rounded-lg border border-border bg-paper px-2 py-1 text-[11px] font-medium text-ink-secondary transition hover:border-danger-border hover:bg-danger-soft hover:text-danger disabled:opacity-45"
                        >
                          {deletingRelId === rel.id ? (
                            <Loader2 size={10} className="animate-spin" />
                          ) : (
                            <Trash2 size={10} />
                          )}
                          删除
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      <RelationshipModal
        open={modalOpen}
        projectId={projectId}
        characters={characters}
        editingRelationship={editingRel}
        initialSourceId={modalSourceId}
        onClose={() => setModalOpen(false)}
        onSaved={() => {
          bumpAssetVersion('relationships');
          void loadData();
        }}
      />
    </div>
  );
}
