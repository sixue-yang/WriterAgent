/**
 * WriterAgent v1.3 温润墨纸双主题管理（RFC §5.3 / DESIGN.md v1.3.0 / AC-17）。
 * 供 ThemeToggle、layout.tsx 首屏防白闪脚本与 RelationsGraphPanel Canvas 实时订阅复用。
 */

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
export type ThemeChangeListener = (resolved: ResolvedTheme, mode: ThemeMode) => void;

export const THEME_STORAGE_KEY = 'writeragent.theme';

/**
 * 首屏防白闪同步内联脚本（注入 layout.tsx `<head>`）：
 * 在首次绘制前同步读取 `localStorage['writeragent.theme']` 或系统深色偏好并挂载 `html.dark`。
 */
export const THEME_INIT_SCRIPT = `(function(){try{var k='${THEME_STORAGE_KEY}';var m=window.localStorage.getItem(k);var d=m==='dark'||(m==='system'&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);var el=document.documentElement;el.classList.toggle('dark',!!d);el.dataset.theme=d?'dark':'light';}catch(e){}})();`;

const listeners = new Set<ThemeChangeListener>();
let mediaCleanup: (() => void) | null = null;

/** 校验并归一化主题模式，非法值静默回退 `light`（PRD §4.1）。 */
export function normalizeThemeMode(raw: unknown): ThemeMode {
  if (raw === 'light' || raw === 'dark' || raw === 'system') {
    return raw;
  }
  return 'light';
}

/** 读取本机持久化的主题偏好（服务端或不可访问时默认 `light`）。 */
export function getStoredTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    return normalizeThemeMode(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'light';
  }
}

/** 检测系统当前是否处于深色偏好。 */
export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

/** 根据模式与系统偏好计算最终生效的浅/暗主题。 */
export function resolveTheme(mode: ThemeMode, systemPrefersDark?: boolean): ResolvedTheme {
  const normalized = normalizeThemeMode(mode);
  if (normalized === 'dark') return 'dark';
  if (normalized === 'system') {
    const prefers =
      typeof systemPrefersDark === 'boolean' ? systemPrefersDark : getSystemPrefersDark();
    return prefers ? 'dark' : 'light';
  }
  return 'light';
}

function notifyListeners(resolved: ResolvedTheme, mode: ThemeMode): void {
  listeners.forEach((cb) => {
    try {
      cb(resolved, mode);
    } catch {
      // 单个订阅者异常不影响其他主题响应器
    }
  });
}

function syncDocumentClass(resolved: ResolvedTheme): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  document.documentElement.classList.toggle('dark', resolved === 'dark');
  if (document.documentElement.dataset) {
    document.documentElement.dataset.theme = resolved;
  }
}

function detachSystemMediaListener(): void {
  if (mediaCleanup) {
    mediaCleanup();
    mediaCleanup = null;
  }
}

function attachSystemMediaListener(): void {
  detachSystemMediaListener();
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = (event?: MediaQueryListEvent) => {
    const currentMode = getStoredTheme();
    if (currentMode !== 'system') return;
    const isDark = typeof event?.matches === 'boolean' ? event.matches : mq.matches;
    const resolved: ResolvedTheme = isDark ? 'dark' : 'light';
    syncDocumentClass(resolved);
    notifyListeners(resolved, currentMode);
  };
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', onChange);
    mediaCleanup = () => mq.removeEventListener('change', onChange);
  } else if (typeof mq.addListener === 'function') {
    mq.addListener(onChange);
    mediaCleanup = () => mq.removeListener(onChange);
  }
}

/**
 * 切换并持久化主题模式，立即同步 `html.dark` class 并通知所有订阅者（含 Canvas 关系图谱）。
 */
export function applyTheme(mode: ThemeMode): ResolvedTheme {
  const normalized = normalizeThemeMode(mode);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, normalized);
    } catch {
      // 忽略浏览器存储配额或隐私模式异常
    }
  }
  const resolved = resolveTheme(normalized);
  syncDocumentClass(resolved);

  if (normalized === 'system') {
    attachSystemMediaListener();
  } else {
    detachSystemMediaListener();
  }

  notifyListeners(resolved, normalized);
  return resolved;
}

/** 读取已持久化主题并同步 DOM 与系统偏好监听（适合组件挂载时调用）。 */
export function initTheme(): { mode: ThemeMode; resolved: ResolvedTheme } {
  const mode = getStoredTheme();
  const resolved = resolveTheme(mode);
  syncDocumentClass(resolved);
  if (mode === 'system') {
    attachSystemMediaListener();
  } else {
    detachSystemMediaListener();
  }
  return { mode, resolved };
}

/**
 * 订阅主题切换（RFC §5.3，供 WT-4 `RelationsGraphPanel` Canvas 与 `ThemeToggle` 复用）：
 * 同时响应应用内 `applyTheme`、跨标签页 `storage` 变更以及 `document.documentElement.class` 变更。
 */
export function subscribeThemeChange(cb: ThemeChangeListener): () => void {
  listeners.add(cb);

  let removeStorageListener: (() => void) | null = null;
  let disconnectObserver: (() => void) | null = null;

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      const mode = normalizeThemeMode(event.newValue);
      const resolved = resolveTheme(mode);
      syncDocumentClass(resolved);
      cb(resolved, mode);
    };
    window.addEventListener('storage', onStorage);
    removeStorageListener = () => window.removeEventListener('storage', onStorage);
  }

  if (
    typeof document !== 'undefined' &&
    document.documentElement &&
    typeof MutationObserver !== 'undefined'
  ) {
    let lastDark = document.documentElement.classList.contains('dark');
    const observer = new MutationObserver(() => {
      const nextDark = document.documentElement.classList.contains('dark');
      if (nextDark === lastDark) return;
      lastDark = nextDark;
      cb(nextDark ? 'dark' : 'light', getStoredTheme());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class']
    });
    disconnectObserver = () => observer.disconnect();
  }

  return () => {
    listeners.delete(cb);
    removeStorageListener?.();
    disconnectObserver?.();
  };
}
