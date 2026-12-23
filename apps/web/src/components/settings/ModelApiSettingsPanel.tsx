'use client';

import { useEffect, useState } from 'react';
import {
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
  fetchLlmModels,
  getLlmSettings,
  saveLlmSettings,
  type LlmProtocol,
  type LlmProviderPreset,
  type LlmRemoteModel,
  type LlmSettingsResponse
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';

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

export function ModelApiSettingsPanel({
  onSaved,
  compact = false
}: {
  onSaved?: (next: LlmSettingsResponse) => void;
  compact?: boolean;
}) {
  const { bumpLlmConfigVersion } = useWorkspaceStore();
  const { show } = useToast();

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
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function handleSelectPreset(p: LlmProviderPreset) {
    setPreset(p.id);
    setProtocol(p.protocol);
    setBaseUrl(p.baseUrl);
    if (p.defaultModel) setModel(p.defaultModel);
    setRemoteModels([]);
    setFetchError('');
    setModelsSourceUrl('');
  }

  async function handleFetchModels() {
    if (fetchingModels) return;
    setFetchingModels(true);
    setFetchError('');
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
      const msg = e instanceof Error ? e.message : String(e);
      setFetchError(msg);
      show('拉取模型失败', { type: 'error' });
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
      onSaved?.(updated);
      show(`已保存：${updated.model}（下一轮对话立即生效）`, { type: 'success' });
    } catch (e) {
      show(e instanceof Error ? e.message : '保存失败', { type: 'error' });
    } finally {
      setSaving(false);
    }
  }

  async function handleClearSavedKey() {
    if (clearingKey) return;
    setClearingKey(true);
    try {
      const updated = await saveLlmSettings({ clearApiKey: true });
      setSettings(updated);
      setApiKeyInput('');
      bumpLlmConfigVersion();
      show('已清除页面保存的 API Key（若本机仍有环境变量则自动回退）', { type: 'info' });
    } catch (e) {
      show(e instanceof Error ? e.message : '清除失败', { type: 'error' });
    } finally {
      setClearingKey(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-xs text-[#8C857B]">
        <Loader2 size={14} className="animate-spin text-[#C25934]" />
        正在加载模型与 API 配置…
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="space-y-2 rounded-xl border border-[#F3CFD5] bg-[#FDF2F4] p-4 text-xs text-[#9F1239]">
        <div>无法连接配置接口：{loadError}</div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1 rounded-lg border border-[#F3CFD5] bg-white px-2.5 py-1 font-medium text-[#C0394D]"
        >
          <RefreshCw size={11} />重试
        </button>
      </div>
    );
  }

  const topModels = remoteModels.slice(0, 8);

  return (
    <div className={compact ? 'space-y-4' : 'space-y-5'}>
      {/* 服务商预设 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <label className="text-xs font-medium text-[#44403C]">服务商预设</label>
          {settings && (
            <span
              className={[
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium',
                settings.hasApiKey
                  ? 'bg-[#ECF7F1] text-[#1E5B3E]'
                  : 'bg-[#FDF2F4] text-[#9F1239]'
              ].join(' ')}
            >
              <span className={['size-1.5 rounded-full', settings.hasApiKey ? 'bg-[#2F7D57]' : 'bg-[#C0394D]'].join(' ')} />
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
                    ? 'border-[#EED2C3] bg-[#FAF0EA] text-[#C25934]'
                    : 'border-[#E8E3D9] bg-[#FBF9F5] text-[#57534E] hover:border-[#D6CFC2] hover:text-[#1C1917]'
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
          <span className="block text-xs font-medium text-[#44403C]">API Base URL</span>
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.deepseek.com/v1"
            className="w-full rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 font-mono text-[12px] text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
          />
        </label>
        <label className="block space-y-1">
          <span className="block text-xs font-medium text-[#44403C]">接口协议</span>
          <select
            value={protocol}
            onChange={(e) => setProtocol(e.target.value as LlmProtocol)}
            className="w-full rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-[12.5px] text-[#1C1917] outline-none focus:border-[#C25934]/60 focus:bg-white"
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
          <label className="text-xs font-medium text-[#44403C]">API Key</label>
          {settings?.hasSavedKey && (
            <button
              type="button"
              onClick={() => void handleClearSavedKey()}
              disabled={clearingKey}
              className="inline-flex items-center gap-1 text-[11px] text-[#8C857B] transition hover:text-[#C0394D]"
            >
              {clearingKey ? <Loader2 size={10} className="animate-spin" /> : <Trash2 size={10} />}
              清除已存 Key
            </button>
          )}
        </div>
        <div className="relative flex items-center">
          <input
            type={showKey ? 'text' : 'password'}
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
            placeholder={
              settings?.hasApiKey
                ? `留空则继续使用当前 Key（${settings.apiKeyMasked}）`
                : preset === 'ollama'
                  ? '本地 Ollama 可留空'
                  : 'sk-...'
            }
            autoComplete="new-password"
            className="w-full rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] py-2 pl-3 pr-10 font-mono text-[12px] text-[#1C1917] outline-none placeholder:font-sans focus:border-[#C25934]/60 focus:bg-white"
          />
          <button
            type="button"
            onClick={() => setShowKey((v) => !v)}
            title={showKey ? '隐藏 Key' : '显示 Key'}
            className="absolute right-2.5 rounded p-1 text-[#8C857B] hover:text-[#1C1917]"
          >
            {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
        </div>
        <p className="text-[11px] text-[#8C857B]">
          仅保存于本机 <code className="rounded bg-[#F4F1EA] px-1 font-mono text-[10px]">.runtime/api/llm_settings.json</code>，不会上传至任何第三方或写入 Git。
        </p>
      </div>

      {/* 拉取模型与选择 */}
      <div className="space-y-2.5 rounded-xl border border-[#E8E3D9] bg-[#FAF8F4] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-medium text-[#1C1917]">模型选择</div>
            {modelsSourceUrl && (
              <div className="text-[10.5px] text-[#8C857B]">已从接口拉取 {remoteModels.length} 个模型</div>
            )}
          </div>
          <button
            type="button"
            onClick={() => void handleFetchModels()}
            disabled={fetchingModels}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#DDD6C9] bg-white px-3 py-1.5 text-xs font-medium text-[#1C1917] transition hover:border-[#C25934]/50 hover:bg-[#FAF0EA] hover:text-[#C25934] disabled:opacity-50"
          >
            {fetchingModels ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            拉取模型列表
          </button>
        </div>

        {fetchError && (
          <div className="rounded-lg border border-[#F3CFD5] bg-[#FDF2F4] px-3 py-2 text-[11.5px] text-[#9F1239]">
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
              className="w-full rounded-xl border border-[#DDD6C9] bg-white px-3 py-2 font-mono text-[12px] text-[#1C1917] outline-none focus:border-[#C25934]/60"
            >
              <option value="">从已拉取的 {remoteModels.length} 个模型中选择…</option>
              {remoteModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id}{m.ownedBy ? ` (${m.ownedBy})` : ''}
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
                        ? 'border-[#EED2C3] bg-[#FAF0EA] font-medium text-[#C25934]'
                        : 'border-[#E8E3D9] bg-white text-[#57534E] hover:border-[#D6CFC2] hover:text-[#1C1917]'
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
          <span className="block text-[11px] text-[#78716C]">当前模型 ID（可直接手动输入或覆盖）</span>
          <input
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="例如：deepseek-chat / deepseek-reasoner / gpt-4o"
            className="w-full rounded-xl border border-[#DDD6C9] bg-white px-3 py-2 font-mono text-[12px] text-[#1C1917] outline-none focus:border-[#C25934]/60"
          />
        </label>
      </div>

      {/* 保存 */}
      <div className="flex items-center justify-between gap-3 pt-1">
        <span className="text-[11px] text-[#8C857B]">保存后无需重启服务，下一轮 AI 对话直接生效。</span>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving || !model.trim()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-medium text-white transition hover:bg-[#292524] disabled:opacity-40"
        >
          {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
          保存并立即生效
        </button>
      </div>
    </div>
  );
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
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-[#1C1917]/35 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-[#E8E3D9] bg-white p-6 shadow-[0_24px_60px_rgba(28,25,23,0.18)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="grid size-9 place-items-center rounded-xl bg-[#FAF0EA] text-[#C25934]">
              <KeyRound size={17} />
            </span>
            <div>
              <h2 className="text-[17px] font-semibold text-[#1C1917]">模型与 API 设置</h2>
              <p className="text-xs text-[#78716C]">配置接口地址与 API Key，并从服务端拉取可用模型列表。</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#8C857B] hover:bg-[#F4F1EA] hover:text-[#1C1917]"
          >
            <X size={16} />
          </button>
        </div>

        <ModelApiSettingsPanel compact onSaved={() => onClose()} />
      </div>
    </div>
  );
}
