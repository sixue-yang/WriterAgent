'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { AlertTriangle } from 'lucide-react';
import { ESCAPE_PRIORITY, registerModalEscape } from '@/lib/modal-escape-stack';

export type ConfirmOptions = {
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  defaultFocus?: 'cancel' | 'confirm';
};

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

type ConfirmContextValue = {
  confirm: ConfirmFn;
};

const ConfirmContext = createContext<ConfirmContextValue | null>(null);

type PendingState = {
  options: ConfirmOptions;
  resolve: (value: boolean) => void;
};

/** 判定确认弹窗的默认聚焦目标：高危操作（danger: true）默认焦点强制落在「取消」按钮上。 */
export function resolveConfirmDefaultFocus(options: ConfirmOptions): 'cancel' | 'confirm' {
  if (options.danger) return 'cancel';
  if (options.defaultFocus) return options.defaultFocus;
  return 'confirm';
}

/** 暖白纸感应用内确认弹窗。 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingState | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);

  const confirm = useCallback<ConfirmFn>((options) => {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      previousActiveElementRef.current = document.activeElement;
    } else {
      previousActiveElementRef.current = null;
    }
    return new Promise<boolean>((resolve) => {
      setPending({ options, resolve });
    });
  }, []);

  const settle = useCallback((value: boolean) => {
    setPending((current) => {
      current?.resolve(value);
      return null;
    });
    const prevEl = previousActiveElementRef.current;
    previousActiveElementRef.current = null;
    if (prevEl && typeof prevEl.focus === 'function') {
      requestAnimationFrame(() => {
        try {
          if (document.contains(prevEl)) prevEl.focus();
        } catch {
          // 忽略不可聚焦元素异常
        }
      });
    }
  }, []);

  const handleConfirm = useCallback(() => settle(true), [settle]);
  const handleCancel = useCallback(() => settle(false), [settle]);

  useEffect(() => {
    if (!pending) return;
    const focusTarget = resolveConfirmDefaultFocus(pending.options);
    if (focusTarget === 'cancel') {
      cancelButtonRef.current?.focus();
    } else {
      confirmButtonRef.current?.focus();
    }

    // T-01：ConfirmDialog 在捕获阶段以最高优先级注册到全局 Esc 栈，按 Esc 仅关闭确认弹窗不穿透底层
    const unregisterEscape = registerModalEscape('confirm-dialog', handleCancel, {
      priority: ESCAPE_PRIORITY.CONFIRM
    });

    function onKeyDownCapture(event: KeyboardEvent) {
      if (event.key === 'Tab') {
        const cancelEl = cancelButtonRef.current;
        const confirmEl = confirmButtonRef.current;
        if (!cancelEl || !confirmEl) return;
        event.preventDefault();
        if (document.activeElement === cancelEl) {
          confirmEl.focus();
        } else {
          cancelEl.focus();
        }
      }
    }
    window.addEventListener('keydown', onKeyDownCapture, true);
    return () => {
      unregisterEscape();
      window.removeEventListener('keydown', onKeyDownCapture, true);
    };
  }, [pending, handleCancel]);

  const value = useMemo<ConfirmContextValue>(() => ({ confirm }), [confirm]);
  const options = pending?.options;
  const focusOnCancel = options ? resolveConfirmDefaultFocus(options) === 'cancel' : false;

  return (
    <ConfirmContext.Provider value={value}>
      {children}
      {pending && options && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-dialog-title"
          aria-describedby={options.body ? 'confirm-dialog-body' : undefined}
        >
          <div
            className="absolute inset-0 bg-black/30 backdrop-blur-[2px] dark:bg-black/60"
            onClick={handleCancel}
          />
          <div className="relative w-[min(92vw,420px)] overflow-hidden rounded-2xl border border-border bg-card shadow-[0_20px_50px_rgba(28,25,23,0.16)] dark:shadow-[0_24px_60px_rgba(0,0,0,0.55)]">
            <div className="flex items-start gap-3 p-5">
              {options.danger && (
                <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-danger-soft text-danger">
                  <AlertTriangle size={16} />
                </span>
              )}
              <div className="min-w-0 flex-1">
                <h2
                  id="confirm-dialog-title"
                  className="truncate text-[16px] font-semibold leading-6 text-ink"
                >
                  {options.title}
                </h2>
                {options.body && (
                  <p
                    id="confirm-dialog-body"
                    className="mt-1.5 whitespace-pre-wrap text-[13px] leading-5 text-ink-secondary"
                  >
                    {options.body}
                  </p>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-border bg-paper px-5 py-3">
              <button
                ref={cancelButtonRef}
                type="button"
                onClick={handleCancel}
                className={[
                  'rounded-xl border border-border-strong bg-card px-3.5 py-1.5 text-[13px] font-medium text-ink-secondary transition hover:bg-parchment hover:text-ink',
                  'focus-visible:outline-2 focus-visible:outline-accent/60 focus-visible:outline-offset-2',
                  focusOnCancel ? 'focus:ring-2 focus:ring-accent/40 focus:ring-offset-1' : ''
                ].join(' ')}
              >
                {options.cancelLabel ?? '取消'}
              </button>
              <button
                ref={confirmButtonRef}
                type="button"
                onClick={handleConfirm}
                className={[
                  'rounded-xl px-3.5 py-1.5 text-[13px] font-medium transition focus-visible:outline-2 focus-visible:outline-accent/60 focus-visible:outline-offset-2',
                  options.danger
                    ? 'bg-danger text-white hover:bg-danger-hover'
                    : 'bg-btn-primary text-btn-primary-fg hover:bg-btn-primary-hover'
                ].join(' ')}
              >
                {options.confirmLabel ?? '确定'}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  if (!ctx) {
    throw new Error('useConfirm 必须在 <ConfirmProvider> 内部使用');
  }
  return ctx.confirm;
}

export function useConfirmDanger() {
  const confirm = useConfirm();
  return useCallback(
    async (title: string, body?: string, confirmLabel = '删除') => {
      return confirm({ title, body, danger: true, confirmLabel });
    },
    [confirm]
  );
}
