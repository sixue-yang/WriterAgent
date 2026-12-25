'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  Trash2,
  X
} from 'lucide-react';
import {
  emitLocalEvent,
  fetchLlmModels,
  getLlmSettings,
  getReadableErrorMessage,
  isApiError,
  saveLlmSettings,
  type LlmProtocol,
  type LlmProviderPreset,
  type LlmRemoteModel,
  type LlmSettingsResponse
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import { useConfirmDanger } from '@/components/ui/confirm-dialog';

const PROTOCOL_OPTIONS: Array<{ value: LlmProtocol; label: string }> = [
  { value: 'deepseek-official', label: 'DeepSeek 官方协议' },
  { value: 'openai-completions', label: 'OpenAI 兼容（/chat/completions）' },
  { value: 'anthropic-messages', label: 'Anthropic Messages' },
  { value: 'google-generative-ai', label: 'Google Gemini' }
];

const KEY_SOURCE_LABELS: Record<LlmSettingsResponse['keySource'], string> = {
  saved: '页面已保存',
  env: '环境变量',
  file: '本地密钥文件',
  local: '本地免密',
  none: '未配置'
};

export function extractUrlOrigin(rawUrl: string): string | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const scheme = parsed.protocol.toLowerCase();
    if (scheme !== 'http:' && scheme !== 'https:') return null;
    const port = parsed.port || (scheme === 'https:' ? '443' : '80');
    return `${scheme}//${parsed.hostname.toLowerCase()}:${port}`;
  } catch {
    return null;
  }
}

export function hasBaseUrlOriginChanged(savedUrl: string, currentUrl: string): boolean {
  const savedOrigin = extractUrlOrigin(savedUrl);
  const currentOrigin = extractUrlOrigin(currentUrl);
  if (!savedOrigin || !currentOrigin) {
    return Boolean(savedUrl.trim() && currentUrl.trim() && savedUrl.trim() !== currentUrl.trim());
  }
  return savedOrigin !== currentOrigin;
}

export function ModelApiSettingsPanel({
  onSaved,
  compact = false
}: {
  onSaved?: (next: LlmSettingsResponse) => void;
  compact?: boolean;
}) {
  const { bumpLlmConfigVersion } = useWorkspaceStore();
  const { show } = useToast();
  const confirmDanger = useConfirmDanger();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [clearingKey, setClearingKey] = useState(false);

  const [settings, setSettings] = useState<LlmSettingsResponse | null>(null);
  const [presets, setPresets] = useState<LlmProviderPreset[]>([]);

  const [preset, setPreset] = useState('deepseek');
  const [protocol, setProtocol] = useState<LlmProtocol>('deepseek-official');
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com/v1');
  const [model, setModel] = useState('deepseek-chat');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);

  const [remoteModels, setRemoteModels] = useState<LlmRemoteModel[]>([]);
  const [modelsSourceUrl, setModelsSourceUrl] = useState('');
  const [fetchError, setFetchError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [fieldErrorTarget, setFieldErrorTarget] = useState<'apiKey' | 'baseUrl' | null>(null);

  const baseUrlInputRef = useRef<HTMLInputElement | null>(null);
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);

  async function load() {
    setLoading(true);
    setLoadError('');
    try {
      const data = await getLlmSettings();
      setSettings(data);
      setPresets(data.presets || []);
      setPreset(data.preset || 'deepseek');
      setProtocol(data.protocol || 'deepseek-official');
      setBaseUrl(data.baseUrl || '');
      setModel(data.model || '');
    } catch (e) {
      setLoadError(getReadableErrorMessage(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const originChangedWithoutKey = useMemo(() => {
    if (!settings?.hasApiKey || preset === 'ollama') return false;
    if (apiKeyInput.trim()) return false;
    return hasBaseUrlOriginChanged(settings.baseUrl || '', baseUrl);
  }, [apiKeyInput, baseUrl, preset, settings?.baseUrl, settings?.hasApiKey]);

  function handleSecurityErrorFocus(error: unknown) {
    if (!isApiError(error)) return;
    const code = (error.code || '').toUpperCase();
    if (code === 'LLM_API_KEY_REQUIRED_FOR_NEW_BASE' || code === 'LLM_BASE_URL_KEY_REQUIRED') {
      emitLocalEvent('security_guard_triggered', { guard: 'key_origin', http_status: error.status });
      setFieldErrorTarget('apiKey');
      requestAnimationFrame(() => apiKeyInputRef.current?.focus());
      return;
    }
    if (code === 'LLM_BASE_URL_BLOCKED' || code === 'LLM_SSRF_BLOCKED') {
      emitLocalEvent('security_guard_triggered', { guard: 'ssrf', http_status: error.status });
      setFieldErrorTarget('baseUrl');
      requestAnimationFrame(() => baseUrlInputRef.current?.focus());
    }
  }

  function handleSelectPreset(p: LlmProviderPreset) {
    setPreset(p.id);
    setProtocol(p.protocol);
    setBaseUrl(p.baseUrl);
    if (p.defaultModel) setModel(p.defaultModel);
    setRemoteModels([]);
    setFetchError('');
    setFieldErrorTarget(null);
    setModelsSourceUrl('');
  }

  async function handleFetchModels() {
    if (fetchingModels) return;
    setFetchingModels(true);
    setFetchError('');
    setFieldErrorTarget(null);
    try {
      const res = await fetchLlmModels({
        preset,
        protocol,
        baseUrl: baseUrl.trim(),
        apiKey: apiKeyInput.trim() || undefined
      });
      setRemoteModels(res.models || []);
      setModelsSourceUrl(res.sourceUrl || '');
      if (res.models.length > 0 && !model.trim()) {
        setModel(res.models[0].id);
      }
      show(`已成功拉取 ${res.models.length} 个可用模型`, { type: 'success' });
    } catch (e) {
      const msg = getReadableErrorMessage(e);
      setFetchError(msg);
      handleSecurityErrorFocus(e);
      show(msg, { type: 'error' });
    } finally {
      setFetchingModels(false);
    }
  }

  async function handleSave() {
    if (saving) return;
    if (!model.trim()) {
      show('请先选择或输入模型名', { type: 'warning' });
      return;
    }
    setSaving(true);
    setFetchError('');
    setFieldErrorTarget(null);
    try {
      const updated = await saveLlmSettings({
        preset,
        protocol,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKeyInput.trim() || undefined
      });
      setSettings(updated);
      setApiKeyInput('');
      bumpLlmConfigVersion();
      emitLocalEvent('llm_config_saved', {
        preset: updated.preset,
        protocol: updated.protocol,
        has_key: updated.hasApiKey,
        key_source: updated.keySource
      });
      onSaved?.(updated);
      show(`已保存：${updated.model}（全站 AI 功能立即生效）`, { type: 'success' });
    } catch (e) {
      const msg = getReadableErrorMessage(e);
      setFetchError(msg);
      handleSecurityErrorFocus(e);
      show(msg, { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  async function handleClearSavedKey() {
    if (clearingKey) return;
    const confirmed = await confirmDanger(
      '清除已保存的 API Key？',
      '清除后页面将不再保存此密钥；若本机未配置环境变量，AI 功能将暂停直到重新填写。',
      '确认清除'
    );
    if (!confirmed) return;

    setClearingKey(true);
    setFetchError('');
    try {
      const updated = await saveLlmSettings({ clearApiKey: true });
      setSettings(updated);
      setApiKeyInput('');
      setFieldErrorTarget(null);
      bumpLlmConfigVersion();
      show('已清除页面保存的 API Key（若本机仍有环境变量则自动回退）', { type: 'info' });
    } catch (e) {
      show(getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setClearingKey(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-xs text-ink-muted">
        <Loader2 size={14} className="animate-spin text-accent" />
        正在加载模型与 API 配置…
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="space-y-2 rounded-xl border border-danger-border bg-danger-soft p-4 text-xs text-danger-ink">
        <div>{loadError}</div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1 rounded-lg border border-danger-border bg-card px-2.5 py-1 font-medium text-danger transition hover:bg-danger-soft"
        >
          <RefreshCw size={11} />
          重试
        </button>
      </div>
    );
  }

  const topModels = remoteModels.slice(0, 8);

  return (
    <div className={compact ? 'space-y-4' : 'space-y-5'}>
      {/* 服务商预设 */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-xs font-medium text-ink-secondary">服务商预设</label>
          {settings && (
            <span
              className={[
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                settings.hasApiKey
                  ? 'border border-success-border bg-success-soft text-success'
                  : 'border border-danger-border bg-danger-soft text-danger-ink'
              ].join(' ')}
            >
              <span
                className={[
                  'size-1.5 rounded-full',
                  settings.hasApiKey ? 'bg-success' : 'bg-danger'
                ].join(' ')}
              />
              {settings.hasApiKey
                ? `已配置 ${settings.apiKeyMasked} · ${KEY_SOURCE_LABELS[settings.keySource]}`
                : '尚未配置 API Key'}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => {
            const active = preset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => handleSelectPreset(p)}
                className={[
                  'rounded-full border px-3 py-1 text-xs font-medium transition',
                  active
                    ? 'border-accent-border bg-accent-soft text-accent'
                    : 'border-border bg-paper text-ink-secondary hover:border-border-strong hover:text-ink'
                ].join(' ')}
              >
                {p.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Base URL & Protocol */}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1">
          <span className="block text-xs font-medium text-ink-secondary">API Base URL</span>
          <input
            ref={baseUrlInputRef}
            value={baseUrl}
            onChange={(e) => {
              setBaseUrl(e.target.value);
              if (fieldErrorTarget === 'baseUrl') setFieldErrorTarget(null);
            }}
            placeholder="https://api.deepseek.com/v1"
            className={[
              'w-full rounded-xl border bg-paper px-3 py-2 font-mono text-[12px] text-ink outline-none placeholder:text-ink-placeholder focus:bg-card',
              fieldErrorTarget === 'baseUrl'
                ? 'border-danger focus:border-danger'
                : 'border-border-strong focus:border-accent/60'
            ].join(' ')}
          />
        </label>
        <label className="block space-y-1">
          <span className="block text-xs font-medium text-ink-secondary">接口协议</span>
          <select
            value={protocol}
            onChange={(e) => setProtocol(e.target.value as LlmProtocol)}
            className="w-full rounded-xl border border-border-strong bg-paper px-3 py-2 text-[12.5px] text-ink outline-none focus:border-accent/60 focus:bg-card"
          >
            {PROTOCOL_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* API Key */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label className="text-xs font-medium text-ink-secondary">API Key</label>
          {settings?.hasSavedKey && (
            <button
              type="button"
              onClick={() => void handleClearSavedKey()}
              disabled={clearingKey}
              title={clearingKey ? '正在清除密钥…' : '清除页面已保存的 API Key'}
              className="inline-flex items-center gap-1 text-[11px] text-ink-muted transition hover:text-danger disabled:cursor-not-allowed disabled:opacity-45"
            >
              {clearingKey ? <Loader2 size={11} className="animate-spin" /> : <Trash2 size={11} />}
              清除已存 Key
            </button>
          )}
        </div>
        <div className="relative flex items-center">
          <input
            ref={apiKeyInputRef}
            type={showKey ? 'text' : 'password'}
            value={apiKeyInput}
            onChange={(e) => {
              setApiKeyInput(e.target.value);
              if (fieldErrorTarget === 'apiKey') setFieldErrorTarget(null);
            }}
            placeholder={
              originChangedWithoutKey
                ? '接口地址已变更，请填写新地址对应的 API Key'
                : settings?.hasApiKey
                  ? `留空则继续使用当前 Key（${settings.apiKeyMasked}）`
                  : preset === 'ollama'
                    ? '本地 Ollama 可留空'
                    : 'sk-...'
            }
            autoComplete="new-password"
            className={[
              'w-full rounded-xl border bg-paper py-2 pl-3 pr-10 font-mono text-[12px] text-ink outline-none placeholder:font-sans placeholder:text-ink-placeholder focus:bg-card',
              fieldErrorTarget === 'apiKey'
                ? 'border-danger focus:border-danger'
                : 'border-border-strong focus:border-accent/60'
            ].join(' ')}
          />
          <button
            type="button"
            onClick={() => setShowKey((v) => !v)}
            title={showKey ? '隐藏 Key' : '显示 Key'}
            aria-label={showKey ? '隐藏 Key' : '显示 Key'}
            className="absolute right-2.5 rounded p-1 text-ink-muted transition hover:text-ink"
          >
            {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
        </div>

        {originChangedWithoutKey && (
          <div className="flex items-start gap-1.5 rounded-lg border border-warn-border bg-warn-soft px-2.5 py-1.5 text-[11px] leading-4 text-warn-ink">
            <AlertTriangle size={12} className="mt-0.5 shrink-0 text-warn" />
            <span>接口地址已变更，为保护密钥安全不会复用原 Key，请填写新地址对应的 API Key。</span>
          </div>
        )}

        <p className="text-[11px] text-ink-muted">
          仅保存于本机配置目录，不会上传至任何第三方或写入 Git。
        </p>
      </div>

      {/* 拉取模型与选择 */}
      <div className="space-y-2.5 rounded-xl border border-border bg-paper p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-medium text-ink">模型选择</div>
            {modelsSourceUrl && (
              <div className="text-[11px] text-ink-muted">
                已从接口拉取 {remoteModels.length} 个模型
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => void handleFetchModels()}
            disabled={fetchingModels}
            title={fetchingModels ? '正在拉取模型列表…' : '从当前接口地址拉取可用模型列表'}
            className="inline-flex items-center gap-1.5 rounded-xl border border-border-strong bg-card px-3 py-1.5 text-xs font-medium text-ink transition hover:border-accent/50 hover:bg-accent-soft hover:text-accent disabled:cursor-not-allowed disabled:opacity-45"
          >
            {fetchingModels ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            拉取模型列表
          </button>
        </div>

        {fetchError && (
          <div className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs leading-5 text-danger-ink">
            {fetchError}
          </div>
        )}

        {remoteModels.length > 0 && (
          <div className="space-y-2">
            <select
              value={remoteModels.some((m) => m.id === model) ? model : ''}
              onChange={(e) => {
                if (e.target.value) setModel(e.target.value);
              }}
              className="w-full rounded-xl border border-border-strong bg-card px-3 py-2 font-mono text-[12px] text-ink outline-none focus:border-accent/60"
            >
              <option value="">从已拉取的 {remoteModels.length} 个模型中选择…</option>
              {remoteModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id}
                  {m.ownedBy ? ` (${m.ownedBy})` : ''}
                </option>
              ))}
            </select>

            <div className="flex flex-wrap gap-1.5">
              {topModels.map((m) => {
                const active = model === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setModel(m.id)}
                    className={[
                      'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[11px] transition',
                      active
                        ? 'border-accent-border bg-accent-soft font-medium text-accent'
                        : 'border-border bg-card text-ink-secondary hover:border-border-strong hover:text-ink'
                    ].join(' ')}
                  >
                    {active && <Check size={10} />}
                    {m.id}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <label className="block space-y-1">
          <span className="block text-[11px] text-ink-muted">当前模型 ID（可直接手动输入或覆盖）</span>
          <input
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="例如：deepseek-chat / deepseek-reasoner / gpt-4o"
            className="w-full rounded-xl border border-border-strong bg-card px-3 py-2 font-mono text-[12px] text-ink outline-none placeholder:text-ink-placeholder focus:border-accent/60"
          />
        </label>
      </div>

      {/* 保存 */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <span className="text-[11px] text-ink-muted">
          保存后无需重启服务，对话、摘要、诊断等全站 AI 功能立即生效。
        </span>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving || !model.trim()}
          title={!model.trim() ? '请先选择或输入模型 ID' : '保存模型与 API 配置'}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-ink px-4 py-2 text-xs font-medium text-white transition hover:bg-[#292524] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
          保存并立即生效
        </button>
      </div>
    </div>
  );
}

/**
 * 检测更高层级的 ConfirmDialog（z-[10000]）是否正处于打开态，
 * 以便全局业务弹窗（z-[300]）在捕获阶段对 Esc 让行而不吞掉确认弹窗的键盘关闭。
 */
export function isConfirmDialogOpen(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(
    document.querySelector('[role="dialog"][aria-labelledby="confirm-dialog-title"]') ||
      document.querySelector('[role="alertdialog"][aria-modal="true"]') ||
      document.getElementById('confirm-dialog-title')
  );
}

/**
 * 全局业务弹窗（z-[300]）捕获阶段 Escape 处理工具：
 * - ConfirmDialog（z-[10000]）打开时直接让行，返回 false；
 * - 否则拦截事件（preventDefault + stopPropagation + stopImmediatePropagation）避免穿透到底层 DrawerShell（z-[200]）。
 */
export function handleGlobalModalEscape(
  event: Pick<KeyboardEvent, 'key' | 'preventDefault' | 'stopPropagation' | 'stopImmediatePropagation'>,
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

export function ModelApiSettingsModal({
  open,
  onClose
}: {
  open: boolean;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if (isConfirmDialogOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      onClose();
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center bg-ink/35 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="llm-settings-modal-title"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-border bg-card p-6 shadow-[0_20px_50px_rgba(28,25,23,0.16)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
              <KeyRound size={17} />
            </span>
            <div>
              <h2
                id="llm-settings-modal-title"
                className="text-[17px] font-semibold text-ink"
              >
                模型与 API 设置
              </h2>
              <p className="text-xs text-ink-muted">
                配置接口地址与 API Key，并从服务端拉取可用模型列表。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭模型与 API 设置弹窗"
            className="rounded-lg p-1.5 text-ink-muted transition hover:bg-parchment hover:text-ink"
          >
            <X size={16} />
          </button>
        </div>

        <ModelApiSettingsPanel compact onSaved={() => onClose()} />
      </div>
    </div>
  );
}
