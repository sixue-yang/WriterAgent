'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

export type ToastType = 'info' | 'success' | 'warning' | 'error';

export type ToastOptions = {
  type?: ToastType;
  duration?: number;
};

type ShowToast = (message: string, opts?: ToastOptions) => void;

type ToastContextValue = {
  show: ShowToast;
};

type ToastItem = {
  id: number;
  message: string;
  type: ToastType;
  duration: number;
};

const DEFAULT_DURATION = 3200;
const ERROR_DURATION = 5500;

const ToastContext = createContext<ToastContextValue | null>(null);

const typeIcon: Record<ToastType, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  error: AlertCircle
};

const typeAccent: Record<ToastType, { bar: string; icon: string }> = {
  info: { bar: 'bg-[#C25934]', icon: 'text-[#C25934]' },
  success: { bar: 'bg-[#2F7D57]', icon: 'text-[#2F7D57]' },
  warning: { bar: 'bg-[#B45309]', icon: 'text-[#B45309]' },
  error: { bar: 'bg-[#C0394D]', icon: 'text-[#C0394D]' }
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
      const duration = opts?.duration ?? (type === 'error' ? ERROR_DURATION : DEFAULT_DURATION);
      const item: ToastItem = { id, message, type, duration };
      setToasts((prev) => [...prev, item]);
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
                'pointer-events-auto relative flex items-start gap-2.5 overflow-hidden rounded-xl border border-[#E8E3D9] bg-white p-3 pl-4 shadow-[0_8px_24px_rgba(28,25,23,0.08)] transition-all duration-200 ease-out',
                entered ? 'translate-x-0 opacity-100' : 'translate-x-3 opacity-0'
              ].join(' ')}
            >
              <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1 ${accent.bar}`} />
              <Icon size={16} className={`mt-0.5 shrink-0 ${accent.icon}`} />
              <p className="min-w-0 flex-1 break-words text-[13px] leading-5 text-[#1C1917]">{item.message}</p>
              <button
                type="button"
                onClick={() => dismiss(item.id)}
                aria-label="关闭通知"
                className="shrink-0 rounded-md p-0.5 text-[#8C857B] transition hover:bg-[#F4F1EA] hover:text-[#1C1917]"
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
