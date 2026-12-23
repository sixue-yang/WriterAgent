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

export type ConfirmOptions = {
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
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

/** 暖白纸感应用内确认弹窗。 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingState | null>(null);
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null);

  const confirm = useCallback<ConfirmFn>((options) => {
    return new Promise<boolean>((resolve) => {
      setPending({ options, resolve });
    });
  }, []);

  const settle = useCallback((value: boolean) => {
    setPending((current) => {
      current?.resolve(value);
      return null;
    });
  }, []);

  const handleConfirm = useCallback(() => settle(true), [settle]);
  const handleCancel = useCallback(() => settle(false), [settle]);

  useEffect(() => {
    if (!pending) return;
    confirmButtonRef.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleCancel();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pending, handleCancel]);

  const value = useMemo<ConfirmContextValue>(() => ({ confirm }), [confirm]);
  const options = pending?.options;

  return (
    <ConfirmContext.Provider value={value}>
      {children}
      {pending && options && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-dialog-title"
        >
          <div
            className="absolute inset-0 bg-[#1C1917]/30 backdrop-blur-[2px]"
            onClick={handleCancel}
          />
          <div className="relative w-[min(92vw,420px)] overflow-hidden rounded-2xl border border-[#E8E3D9] bg-white shadow-[0_20px_50px_rgba(28,25,23,0.14)]">
            <div className="flex items-start gap-3 p-5">
              {options.danger && (
                <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-[#FDF2F4] text-[#C0394D]">
                  <AlertTriangle size={16} />
                </span>
              )}
              <div className="min-w-0 flex-1">
                <h2
                  id="confirm-dialog-title"
                  className="text-[15px] font-semibold leading-6 text-[#1C1917]"
                >
                  {options.title}
                </h2>
                {options.body && (
                  <p className="mt-1.5 whitespace-pre-wrap text-[13px] leading-5 text-[#57534E]">
                    {options.body}
                  </p>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-[#E8E3D9] bg-[#FBF9F5] px-5 py-3">
              <button
                type="button"
                onClick={handleCancel}
                className="rounded-xl border border-[#E8E3D9] bg-white px-3.5 py-1.5 text-[13px] font-medium text-[#57534E] transition hover:bg-[#F4F1EA] hover:text-[#1C1917]"
              >
                {options.cancelLabel ?? '取消'}
              </button>
              <button
                ref={confirmButtonRef}
                type="button"
                onClick={handleConfirm}
                className={[
                  'rounded-xl px-3.5 py-1.5 text-[13px] font-medium text-white transition',
                  options.danger
                    ? 'bg-[#C0394D] hover:bg-[#A82E40]'
                    : 'bg-[#1C1917] hover:bg-[#292524]'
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
