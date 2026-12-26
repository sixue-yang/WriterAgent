'use client';

import { useEffect, useId, useRef } from 'react';

/**
 * 全局 Modal / Drawer / ConfirmDialog Escape 栈管理器（RFC v1.1.0 §5.3 · T-01 / T-02 · AC-27）。
 *
 * 规则：
 * 1. 全局仅挂载单个 `window` capture 阶段 keydown 监听器；
 * 2. 栈内按 `priority`（ConfirmDialog=1000 > Modal=300 > Drawer=200）优先、同优先级严格 LIFO（后开先关）；
 * 3. 单次按 `Esc` 仅触发栈顶项的 `onClose` 并调用 `preventDefault + stopPropagation + stopImmediatePropagation`，
 *    确保「抽屉 → 业务弹窗 → ConfirmDialog」三层叠加按 Esc 严格逐层关闭，绝不穿透误关底层浮层。
 */

export const ESCAPE_PRIORITY = {
  DRAWER: 200,
  MODAL: 300,
  CONFIRM: 1000
} as const;

export type ModalEscapeOptions = {
  /** 层级优先级：默认 MODAL(300)，Drawer 用 DRAWER(200)，ConfirmDialog 用 CONFIRM(1000)。 */
  priority?: number;
  /** 返回 false 时阻止关闭（如不可中断的提交 Loading 态），但仍消费 Esc 防止穿透到底层。 */
  canClose?: () => boolean;
};

type StackEntry = {
  id: string;
  seq: number;
  priority: number;
  onClose: () => void;
  canClose?: () => boolean;
};

export type EscapeKeyEventLike = Pick<
  KeyboardEvent,
  'key' | 'preventDefault' | 'stopPropagation' | 'stopImmediatePropagation'
>;

let entrySeq = 0;
const escapeStack: StackEntry[] = [];
let listenerAttached = false;

function getTopEntry(): StackEntry | null {
  if (escapeStack.length === 0) return null;
  let top = escapeStack[0];
  for (let i = 1; i < escapeStack.length; i += 1) {
    const candidate = escapeStack[i];
    if (
      candidate.priority > top.priority ||
      (candidate.priority === top.priority && candidate.seq > top.seq)
    ) {
      top = candidate;
    }
  }
  return top;
}

/** 内部统一处理函数（亦导出供单元测试直接驱动）。 */
export function dispatchModalEscapeEvent(event: EscapeKeyEventLike): boolean {
  if (event.key !== 'Escape') return false;
  const top = getTopEntry();
  if (!top) return false;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
  const allowed = top.canClose ? top.canClose() : true;
  if (allowed) {
    top.onClose();
  }
  return true;
}

function onWindowKeyDownCapture(event: KeyboardEvent) {
  dispatchModalEscapeEvent(event);
}

function syncWindowListener() {
  if (typeof window === 'undefined') return;
  if (escapeStack.length > 0 && !listenerAttached) {
    window.addEventListener('keydown', onWindowKeyDownCapture, true);
    listenerAttached = true;
  } else if (escapeStack.length === 0 && listenerAttached) {
    window.removeEventListener('keydown', onWindowKeyDownCapture, true);
    listenerAttached = false;
  }
}

/**
 * 向全局 LIFO 栈注册一个可按 Esc 关闭的浮层，返回注销函数。
 * 若同 id 重复注册，会先移除旧项再压入栈顶（保证后打开者居顶）。
 */
export function registerModalEscape(
  id: string,
  onClose: () => void,
  opts?: ModalEscapeOptions
): () => void {
  const existingIdx = escapeStack.findIndex((item) => item.id === id);
  if (existingIdx !== -1) {
    escapeStack.splice(existingIdx, 1);
  }
  const entry: StackEntry = {
    id,
    seq: ++entrySeq,
    priority: opts?.priority ?? ESCAPE_PRIORITY.MODAL,
    onClose,
    canClose: opts?.canClose
  };
  escapeStack.push(entry);
  syncWindowListener();

  return () => {
    const idx = escapeStack.indexOf(entry);
    if (idx !== -1) {
      escapeStack.splice(idx, 1);
      syncWindowListener();
    }
  };
}

/**
 * React Hook 封装：当 `active === true` 时自动入栈，失活或卸载时自动出栈。
 * 回调通过 ref 保持最新，不会因 onClose 引用变化导致频繁重排栈序。
 */
export function useModalEscape(
  active: boolean,
  onClose: () => void,
  opts?: { id?: string; priority?: number; canClose?: boolean }
): void {
  const autoId = useId();
  const id = opts?.id ?? `modal-esc-${autoId}`;
  const priority = opts?.priority ?? ESCAPE_PRIORITY.MODAL;
  const onCloseRef = useRef(onClose);
  const canCloseRef = useRef(opts?.canClose ?? true);

  onCloseRef.current = onClose;
  canCloseRef.current = opts?.canClose ?? true;

  useEffect(() => {
    if (!active) return;
    return registerModalEscape(id, () => onCloseRef.current(), {
      priority,
      canClose: () => canCloseRef.current
    });
  }, [active, id, priority]);
}

/** 检测更高层级的 ConfirmDialog（z-[10000]）是否处于打开态。 */
export function isConfirmDialogOpen(): boolean {
  if (escapeStack.some((item) => item.priority >= ESCAPE_PRIORITY.CONFIRM)) {
    return true;
  }
  if (typeof document === 'undefined') return false;
  return Boolean(
    document.querySelector('[role="dialog"][aria-labelledby="confirm-dialog-title"]') ||
      document.querySelector('[role="alertdialog"][aria-modal="true"]') ||
      document.getElementById('confirm-dialog-title')
  );
}

/**
 * 兼容型捕获阶段 Escape 处理工具（供 WT-4 弹窗直接委托，或独立事件处理器调用）。
 * - ConfirmDialog 打开时直接让行返回 false；
 * - 否则消费 Esc 事件并按 `canClose` 执行 `onClose`。
 */
export function handleGlobalModalEscape(
  event: EscapeKeyEventLike,
  onClose: () => void,
  canClose = true
): boolean {
  if (event.key !== 'Escape') return false;
  if (isConfirmDialogOpen()) return false;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
  if (canClose) onClose();
  return true;
}

/** 查询当前栈深度（调试与单测辅助）。 */
export function getModalEscapeStackSize(): number {
  return escapeStack.length;
}

/** 清空栈并解绑监听器（仅用于单元测试环境清理）。 */
export function clearModalEscapeStack(): void {
  escapeStack.length = 0;
  syncWindowListener();
}
