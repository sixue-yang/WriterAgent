'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

export type ToastType = 'info' | 'success' | 'warning' | 'error';

export type ToastAction = {
  label: string;
  onClick: () => void;
};

export type ToastOptions = {
  type?: ToastType;
  duration?: number;
  action?: ToastAction;
};

type ShowToast = (message: string, opts?: ToastOptions) => void;

type ToastContextValue = {
  show: ShowToast;
};

export type ToastItem = {
  id: number;
  message: string;
  type: ToastType;
  duration: number;
  action?: ToastAction;
};

export const MAX_VISIBLE_TOASTS = 3;
const DEFAULT_DURATION = 3200;
const ERROR_DURATION = 5500;
const ACTION_DURATION = 6500;

/**
 * T-07 多 Toast 有序堆叠队列规则（DESIGN.md §5.4）：
 * 同时最多展示 3 条；超限时优先挤出最早一条无 action 的通知，保留待撤销/可点击动作通知。
 */
export function enqueueToast(
  prev: ReadonlyArray<ToastItem>,
  nextItem: ToastItem,
  maxVisible = MAX_VISIBLE_TOASTS
): { nextList: ToastItem[]; evictedIds: number[] } {
  const limit = Math.max(1, maxVisible);
  const working = [...prev];
  const evictedIds: number[] = [];

  while (working.length >= limit) {
    const oldestNonActionIdx = working.findIndex((item) => !item.action);
    const removeIdx = oldestNonActionIdx !== -1 ? oldestNonActionIdx : 0;
    const [removed] = working.splice(removeIdx, 1);
    if (removed) evictedIds.push(removed.id);
  }

  working.push(nextItem);
  return { nextList: working, evictedIds };
}

const ToastContext = createContext<ToastContextValue | null>(null);

const typeIcon: Record<ToastType, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  error: AlertCircle
};

const typeAccent: Record<ToastType, { bar: string; icon: string }> = {
  info: { bar: 'bg-accent', icon: 'text-accent' },
  success: { bar: 'bg-success', icon: 'text-success' },
  warning: { bar: 'bg-warn', icon: 'text-warn' },
  error: { bar: 'bg-danger', icon: 'text-danger' }
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [enteredIds, setEnteredIds] = useState<Set<number>>(new Set());
  const idRef = useRef(0);
  const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
    setEnteredIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
  }, []);

  const show = useCallback<ShowToast>(
    (message, opts) => {
      const id = (idRef.current += 1);
      const type = opts?.type ?? 'info';
      const action = opts?.action;
      const duration = opts?.duration ?? (action ? ACTION_DURATION : type === 'error' ? ERROR_DURATION : DEFAULT_DURATION);
      const item: ToastItem = { id, message, type, duration, action };
      let evicted: number[] = [];
      setToasts((prev) => {
        const result = enqueueToast(prev, item, MAX_VISIBLE_TOASTS);
        evicted = result.evictedIds;
        for (const evictedId of evicted) {
          const oldTimer = timersRef.current.get(evictedId);
          if (oldTimer) {
            clearTimeout(oldTimer);
            timersRef.current.delete(evictedId);
          }
        }
        return result.nextList;
      });
      if (evicted.length > 0) {
        setEnteredIds((prev) => {
          const next = new Set(prev);
          for (const evictedId of evicted) next.delete(evictedId);
          return next;
        });
      }
      requestAnimationFrame(() => {
        setEnteredIds((prev) => new Set(prev).add(id));
      });
      const timer = setTimeout(() => dismiss(id), duration);
      timersRef.current.set(id, timer);
    },
    [dismiss]
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, []);

  const value = useMemo<ToastContextValue>(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="true"
        className="pointer-events-none fixed right-4 top-16 z-[9999] flex w-[min(92vw,340px)] flex-col gap-2"
      >
        {toasts.map((item) => {
          const Icon = typeIcon[item.type];
          const accent = typeAccent[item.type];
          const entered = enteredIds.has(item.id);
          return (
            <div
              key={item.id}
              role="status"
              className={[
                'pointer-events-auto relative flex items-start gap-2.5 overflow-hidden rounded-xl border border-border bg-card p-3 pl-4 shadow-[0_8px_24px_rgba(28,25,23,0.08)] transition-all duration-200 ease-out dark:shadow-[0_12px_28px_rgba(0,0,0,0.45)]',
                entered ? 'translate-x-0 opacity-100' : 'translate-x-3 opacity-0'
              ].join(' ')}
            >
              <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1 ${accent.bar}`} />
              <Icon size={16} className={`mt-0.5 shrink-0 ${accent.icon}`} />
              <p className="min-w-0 flex-1 break-words text-[13px] leading-5 text-ink">{item.message}</p>
              {item.action && (
                <button
                  type="button"
                  onClick={() => {
                    const cb = item.action?.onClick;
                    dismiss(item.id);
                    cb?.();
                  }}
                  className="shrink-0 whitespace-nowrap rounded-lg border border-border-strong bg-paper px-2.5 py-1 text-[12px] font-medium text-ink transition hover:bg-accent-soft hover:text-accent"
                >
                  {item.action.label}
                </button>
              )}
              <button
                type="button"
                onClick={() => dismiss(item.id)}
                aria-label="关闭通知"
                className="shrink-0 rounded-md p-0.5 text-ink-muted transition hover:bg-parchment hover:text-ink"
              >
                <X size={13} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast 必须在 <ToastProvider> 内部使用');
  }
  return ctx;
}
