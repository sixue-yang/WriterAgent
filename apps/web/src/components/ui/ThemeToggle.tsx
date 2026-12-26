'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Monitor, Moon, Sun } from 'lucide-react';
import {
  applyTheme,
  getStoredTheme,
  initTheme,
  subscribeThemeChange,
  type ThemeMode
} from '@/lib/theme';
import { ESCAPE_PRIORITY, useModalEscape } from '@/lib/modal-escape-stack';

export const THEME_OPTIONS: ReadonlyArray<{
  mode: ThemeMode;
  label: string;
}> = [
  { mode: 'light', label: '浅色暖纸' },
  { mode: 'dark', label: '夜间墨纸' },
  { mode: 'system', label: '跟随系统' }
];

function ThemeIcon({ mode, size = 14 }: { mode: ThemeMode; size?: number }) {
  if (mode === 'dark') return <Moon size={size} />;
  if (mode === 'system') return <Monitor size={size} />;
  return <Sun size={size} />;
}

export type ThemeToggleProps = {
  className?: string;
  align?: 'left' | 'right';
};

/**
 * 顶栏三态主题切换器（UI-19 §6.1 · OPS C-75 · AC-17）：
 * 支持「浅色暖纸 / 夜间墨纸 / 跟随系统」轻下拉切换，平滑切换零冗余 Toast。
 */
export function ThemeToggle({ className = '', align = 'right' }: ThemeToggleProps) {
  const [mode, setMode] = useState<ThemeMode>('light');
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const initial = initTheme();
    setMode(initial.mode);
    return subscribeThemeChange((_resolved, nextMode) => {
      setMode(nextMode);
    });
  }, []);

  useModalEscape(open, () => setOpen(false), { priority: ESCAPE_PRIORITY.MODAL });

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  function handleSelect(nextMode: ThemeMode) {
    applyTheme(nextMode);
    setMode(getStoredTheme());
    setOpen(false);
  }

  const currentLabel = THEME_OPTIONS.find((opt) => opt.mode === mode)?.label ?? '浅色暖纸';

  return (
    <div ref={menuRef} className={`relative ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="切换界面主题"
        aria-haspopup="menu"
        aria-expanded={open}
        title={`界面主题：${currentLabel}`}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-ink-secondary transition hover:bg-sunken hover:text-ink"
      >
        <ThemeIcon mode={mode} size={14} />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="界面主题选项"
          className={[
            'absolute top-full z-[60] mt-1.5 w-36 rounded-xl border border-border bg-card p-1 shadow-[0_12px_32px_rgba(28,25,23,0.12)] dark:shadow-[0_14px_36px_rgba(0,0,0,0.48)]',
            align === 'left' ? 'left-0' : 'right-0'
          ].join(' ')}
        >
          {THEME_OPTIONS.map((opt) => {
            const active = mode === opt.mode;
            return (
              <button
                key={opt.mode}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => handleSelect(opt.mode)}
                className={[
                  'flex w-full items-center justify-between gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition',
                  active
                    ? 'bg-accent-soft text-accent'
                    : 'text-ink-secondary hover:bg-sunken hover:text-ink'
                ].join(' ')}
              >
                <span className="inline-flex items-center gap-2 whitespace-nowrap">
                  <ThemeIcon mode={opt.mode} size={13} />
                  <span>{opt.label}</span>
                </span>
                {active && <Check size={12} className="shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
