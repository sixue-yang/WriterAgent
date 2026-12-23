'use client';

import { FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  Copy,
  Eye,
  Feather,
  Loader2,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Users,
  Wand2,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { fetchChatStatus, resetChatSession, sendChatMessageStream } from '@/lib/api/writer-agent-api';
import type { ChatStatusResponse, ChatToolStep } from '@/lib/api/writer-agent-api';
import { useWorkspaceStore, type CanvasFocusTarget } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import { ModelApiSettingsModal } from '@/components/settings/ModelApiSettingsPanel';

type OptimisticUser = { id: string; content: string };

const STICK_TO_BOTTOM_PX = 80;
const TEXTAREA_MAX_ROWS = 8;

const LAUNCHPAD_CARDS = [
  {
    icon: Compass,
    title: '聊个开篇脑洞',
    desc: '先抛出 3 个强反差故事核方向，挑中意再落盘',
    prompt: '先别急着建设定表，结合当前书名或题材，帮我聊 3 个有网感、反差强的故事核点子，我挑一个再往下定。',
  },
  {
    icon: Users,
    title: '先立核心主角',
    desc: '聊聊主角的核心人设与当下困境，留白慢慢长',
    prompt: '我们只聚焦主角，先帮我构思 2 个不同味道的主角人设反差和眼下麻烦，让我选定后再轻落一份角色草稿。',
  },
  {
    icon: Feather,
    title: '试写开篇一场戏',
    desc: '先写第 1 章开头约 600 字冲突钩子测手感',
    prompt: '基于现有想法，先试写一段约 600 字的开篇冲突场景让我看看文风和节奏，确认对味了再正式存章。',
  },
  {
    icon: Wand2,
    title: '局部诊断去 AI 味',
    desc: '先挑出最生硬的 2 处问题，对齐改法再精修',
    prompt: '读取当前打开的章节正文，先挑出最影响阅读感、AI 味最重的 2 处问题并给出改法方向，等我确认再检索素材库精修。',
  },
];

function mapToolTarget(step: ChatToolStep): CanvasFocusTarget | null {
  const kind = step.kind || '';
  const tid = step.targetId || undefined;
  if (kind === 'project_meta') {
    return { panel: 'dashboard' };
  }
  if (kind === 'character') {
    return { panel: 'assets', selection: tid ? { kind: 'character', id: tid } : null };
  }
  if (kind === 'relationship') {
    return { panel: 'relations' };
  }
  if (kind === 'story_asset') {
    return { panel: 'assets', selection: tid ? { kind: 'story_core', id: tid } : null };
  }
  if (kind === 'volume') {
    return { panel: 'assets', selection: tid ? { kind: 'volume', id: tid } : null };
  }
  if (kind === 'foreshadow') {
    return { panel: 'assets', selection: tid ? { kind: 'foreshadow', id: tid } : null };
  }
  if (kind === 'chapter') {
    return { panel: 'editor', workbenchTab: 'body', chapterId: tid };
  }
  if (kind === 'chapter_outline') {
    return { panel: 'editor', workbenchTab: 'chapterOutline', chapterId: tid };
  }
  if (kind === 'character_state') {
    return { panel: 'editor', workbenchTab: 'body', chapterId: tid };
  }
  return null;
}

function renderFormattedText(text: string) {
  const parts = (text || '').split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx} className="font-semibold text-[#1C1917]">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={idx} className="rounded bg-[#F4F1EA] px-1 py-0.5 font-mono text-[12px] text-[#9A3412]">{part.slice(1, -1)}</code>;
    }
    return <span key={idx}>{part}</span>;
  });
}

function parseToolSteps(metadata?: Record<string, unknown>): ChatToolStep[] {
  const raw = metadata?.toolSteps;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => ({
      callId: String(item.callId ?? ''),
      tool: String(item.tool ?? ''),
      title: String(item.title ?? item.tool ?? '调用工具'),
      status: item.status === 'error' ? 'error' : item.status === 'running' ? 'running' : 'done',
      summary: typeof item.summary === 'string' ? item.summary : '',
      kind: typeof item.kind === 'string' ? item.kind : '',
      targetId: typeof item.targetId === 'string' ? item.targetId : '',
      targetTitle: typeof item.targetTitle === 'string' ? item.targetTitle : '',
    }));
}

function ToolStepsBlock({
  steps,
  defaultOpen = false,
  onNavigate,
}: {
  steps: ChatToolStep[];
  defaultOpen?: boolean;
  onNavigate: (target: CanvasFocusTarget) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);

  if (!steps.length) return null;
  const runningCount = steps.filter((s) => s.status === 'running').length;
  const errorCount = steps.filter((s) => s.status === 'error').length;
  const syncSteps = steps.filter((s) => s.status === 'done' && mapToolTarget(s) !== null);

  return (
    <div className="space-y-1.5">
      <div className="rounded-xl border border-[#E8E3D9] bg-[#FAF8F4] text-xs text-[#57534E]">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left transition hover:bg-[#F0ECE4]"
        >
          {open ? <ChevronDown size={12} className="text-[#8C857B]" /> : <ChevronRight size={12} className="text-[#8C857B]" />}
          <Wrench size={11} className="text-[#C25934]" />
          <span className="font-medium text-[#44403C]">协作步骤（{steps.length}）</span>
          {runningCount > 0 ? (
            <span className="ml-auto inline-flex items-center gap-1 text-[10px] text-[#C25934]">
              <Loader2 size={10} className="animate-spin" />执行中
            </span>
          ) : errorCount > 0 ? (
            <span className="ml-auto text-[10px] text-[#B45309]">{errorCount} 项异常</span>
          ) : (
            <span className="ml-auto text-[10px] text-[#2F7D57]">已完成</span>
          )}
        </button>

        {open && (
          <div className="space-y-1.5 border-t border-[#E8E3D9] px-3 py-2">
            {steps.map((step, idx) => {
              const target = step.status === 'done' ? mapToolTarget(step) : null;
              return (
                <div key={step.callId || `${step.tool}-${idx}`} className="flex items-start gap-2 text-[11px] leading-5">
                  <span className="mt-1 shrink-0">
                    {step.status === 'running' ? (
                      <Loader2 size={11} className="animate-spin text-[#C25934]" />
                    ) : step.status === 'error' ? (
                      <XCircle size={11} className="text-[#C0394D]" />
                    ) : (
                      <Check size={11} className="text-[#2F7D57]" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1 break-words">
                    <span className="font-medium text-[#1C1917]">{step.title}</span>
                    {step.summary && <span className="ml-1.5 text-[#78716C]">· {step.summary}</span>}
                  </div>
                  {target && (
                    <button
                      type="button"
                      onClick={() => onNavigate(target)}
                      className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-[#EED2C3] bg-[#FAF0EA] px-1.5 py-0.5 text-[10px] font-medium text-[#C25934] transition hover:bg-[#F4E1D6]"
                    >
                      查看<ArrowUpRight size={10} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {!open && syncSteps.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {syncSteps.map((step, idx) => {
            const target = mapToolTarget(step);
            if (!target) return null;
            return (
              <button
                key={step.callId || `chip-${idx}`}
                type="button"
                onClick={() => onNavigate(target)}
                className="inline-flex items-center gap-1 rounded-full border border-[#CBEAD9] bg-[#ECF7F1] px-2.5 py-0.5 text-[11px] font-medium text-[#1E5B3E] transition hover:border-[#C25934]/40 hover:bg-[#FAF0EA] hover:text-[#C25934]"
              >
                <Check size={10} className="text-[#2F7D57]" />
                <span className="max-w-[180px] truncate">{step.summary || step.title}</span>
                <ArrowUpRight size={10} className="opacity-70" />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ContextChatPanel({ projectId }: { projectId: string }) {
  const {
    autoFollowCanvas,
    clearQueuedPrompt,
    clearSelection,
    context,
    llmConfigVersion,
    navigateCanvas,
    persistContext,
    queuedPrompt,
    setAutoFollowCanvas,
    workspace,
    applyWorkspace,
  } = useWorkspaceStore();
  const { show } = useToast();
  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [input, setInput] = useState('');
  const [optimisticUser, setOptimisticUser] = useState<OptimisticUser | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [thinkingText, setThinkingText] = useState('');
  const [liveSteps, setLiveSteps] = useState<ChatToolStep[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState('');
  const [lastSentPrompt, setLastSentPrompt] = useState('');
  const [status, setStatus] = useState<ChatStatusResponse | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [waitSeconds, setWaitSeconds] = useState(0);
  const [chapterBannerDismissed, setChapterBannerDismissed] = useState<string | null>(null);
  const prevChapterIdRef = useRef<string | undefined>(context.chapterId);
  const [switchedChapterId, setSwitchedChapterId] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [isPinnedToBottom, setIsPinnedToBottom] = useState(true);
  const [hasNewBelow, setHasNewBelow] = useState(false);

  const projectWorkspace = workspace?.project.id === projectId ? workspace : undefined;
  const activeChapter = projectWorkspace?.chapters.find((chapter) => chapter.id === context.chapterId);
  const messages = projectWorkspace?.messages ?? [];
  const activeConversationId = context.projectId === projectId
    ? context.conversationId ?? projectWorkspace?.context.conversationId ?? ''
    : projectWorkspace?.context.conversationId ?? '';

  useEffect(() => {
    fetchChatStatus().then(setStatus).catch(() => setStatus(null));
  }, [llmConfigVersion]);

  useEffect(() => {
    if (!isStreaming || streamingText) {
      setWaitSeconds(0);
      return;
    }
    const timer = window.setInterval(() => {
      setWaitSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isStreaming, streamingText]);

  useEffect(() => {
    const prev = prevChapterIdRef.current;
    const curr = context.chapterId;
    if (prev && curr && prev !== curr && context.activePanel === 'editor') {
      setSwitchedChapterId(curr);
      setChapterBannerDismissed(null);
    }
    prevChapterIdRef.current = curr;
  }, [context.chapterId, context.activePanel]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    setIsPinnedToBottom(true);
    setHasNewBelow(false);
  }, []);

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const pinned = distance <= STICK_TO_BOTTOM_PX;
    setIsPinnedToBottom(pinned);
    if (pinned) setHasNewBelow(false);
  }

  useLayoutEffect(() => {
    if (isPinnedToBottom) {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    } else if (streamingText || liveSteps.length || messages.length) {
      setHasNewBelow(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages.length, optimisticUser, streamingText, liveSteps.length, isStreaming]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxHeight = 20 * TEXTAREA_MAX_ROWS;
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, [input]);

  const sendText = useCallback(async (rawText: string) => {
    const value = rawText.trim();
    if (!value || isStreaming) return;
    setLastSentPrompt(value);
    setInput('');
    setOptimisticUser({ id: 'optimistic-' + messages.length + '-' + value.length, content: value });
    setStreamingText('');
    setThinkingText('');
    setLiveSteps([]);
    setError('');
    setIsStreaming(true);
    scrollToBottom('auto');
    abortRef.current = new AbortController();

    await sendChatMessageStream(projectId, value, { ...context, projectId }, {
      signal: abortRef.current.signal,
      onUserMessage: (_message, conversationId) => {
        if (conversationId && conversationId !== activeConversationId) {
          void persistContext({ projectId, conversationId });
        }
      },
      onThinking: (text) => {
        setThinkingText((prev) => (prev ? `${prev}\n${text}` : text));
      },
      onToolCall: (step) => {
        setLiveSteps((prev) => [...prev, step]);
      },
      onToolResult: (step) => {
        setLiveSteps((prev) => {
          const idx = prev.findIndex((s) => s.callId === step.callId);
          if (idx === -1) return [...prev, step];
          const next = [...prev];
          next[idx] = step;
          return next;
        });
        if (step.status === 'done' && step.kind) {
          useWorkspaceStore.getState().bumpAssetVersion(step.kind);
          if (useWorkspaceStore.getState().autoFollowCanvas) {
            const target = mapToolTarget(step);
            if (target) {
              navigateCanvas(target);
            }
          }
        }
      },
      onWorkspaceUpdate: (kind, ws) => {
        applyWorkspace(ws);
        if (kind) useWorkspaceStore.getState().bumpAssetVersion(kind);
      },
      onDelta: (delta) => setStreamingText((prev) => prev + delta),
      onDone: (_assistantMessage, ws) => {
        applyWorkspace(ws);
        setOptimisticUser(null);
        setStreamingText('');
        setThinkingText('');
        setLiveSteps([]);
        setIsStreaming(false);
        abortRef.current = null;
      },
      onError: (msg) => {
        setError(msg);
        setOptimisticUser(null);
        setStreamingText('');
        setThinkingText('');
        setIsStreaming(false);
        abortRef.current = null;
      },
    });
  }, [
    activeConversationId,
    applyWorkspace,
    context,
    isStreaming,
    messages.length,
    navigateCanvas,
    persistContext,
    projectId,
    scrollToBottom,
  ]);

  useEffect(() => {
    if (!queuedPrompt || isStreaming) return;
    const { text, autoSend } = queuedPrompt;
    clearQueuedPrompt();
    if (autoSend) {
      void sendText(text);
    } else {
      setInput(text);
      textareaRef.current?.focus();
    }
  }, [queuedPrompt, isStreaming, clearQueuedPrompt, sendText]);

  async function handleSubmit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    await sendText(input);
  }

  function handleStop() {
    const controller = abortRef.current;
    if (!controller) return;
    controller.abort();
    abortRef.current = null;
    setIsStreaming(false);
    setLiveSteps([]);
    if (streamingText.trim()) {
      show('已中断执行，保留当前输出片段', { type: 'info' });
    } else {
      show('已停止生成', { type: 'info' });
      setOptimisticUser(null);
    }
  }

  async function handleResetSession() {
    if (isStreaming || resetBusy) return;
    setResetBusy(true);
    try {
      await resetChatSession(projectId, activeConversationId);
      show('已开启新的对话上下文（已保留右侧全部设定与正文）', { type: 'success' });
    } catch (e) {
      show(e instanceof Error ? e.message : '重置失败', { type: 'error' });
    } finally {
      setResetBusy(false);
    }
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void handleSubmit();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setInput('');
    }
  }

  async function handleCopy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((current) => (current === id ? null : current)), 1500);
    } catch {
      show('复制失败，请手动选中文本', { type: 'error' });
    }
  }

  function handleResend(content: string) {
    setInput(content);
    textareaRef.current?.focus();
  }

  const showOptimistic = !!optimisticUser && !messages.some((m) => m.id === optimisticUser.id);

  return (
    <div className="relative flex h-full min-h-0 flex-col gap-3">
      {/* 极简对话顶栏 */}
      <div className="flex shrink-0 items-center justify-between gap-2 px-1 pb-0.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={[
              'h-2 w-2 shrink-0 rounded-full',
              status?.dshReady && status?.configured ? 'bg-[#2F7D57]' : 'bg-[#D97706]',
            ].join(' ')}
          />
          <span className="font-semibold text-[#1C1917]">AI 搭档</span>
          {status?.model && (
            <button
              type="button"
              onClick={() => setApiModalOpen(true)}
              title="点击切换模型或配置 API Key"
              className="rounded-md bg-[#EAE5DC] px-1.5 py-0.5 text-[10px] font-medium text-[#57534E] transition hover:bg-[#FAF0EA] hover:text-[#C25934]"
            >
              {status.model}
            </button>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setAutoFollowCanvas(!autoFollowCanvas)}
            title="AI 写入资产或正文时，右侧画布自动切换并定位"
            className={[
              'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition',
              autoFollowCanvas
                ? 'bg-[#FAF0EA] text-[#C25934]'
                : 'text-[#8C857B] hover:bg-[#EAE5DC] hover:text-[#1C1917]',
            ].join(' ')}
          >
            <Eye size={11} />
            <span>跟随画布</span>
          </button>
          <button
            type="button"
            onClick={() => void handleResetSession()}
            disabled={isStreaming || resetBusy}
            title="开启新的对话上下文（保留右侧全部项目资产与正文）"
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[#57534E] transition hover:bg-[#EAE5DC] hover:text-[#1C1917] disabled:opacity-40"
          >
            <RefreshCw size={11} className={resetBusy ? 'animate-spin' : ''} />新对话
          </button>
        </div>
      </div>

      {/* 环境未就绪时的友好提示条 */}
      {status !== null && (!status.configured || !status.dshReady) && (
        <div className="shrink-0 rounded-xl border border-[#EED9A8] bg-[#FEFBF3] px-3 py-2 text-[11.5px] leading-5 text-[#92400E]">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-0.5">
              <div className="font-semibold">AI 运行环境尚未就绪</div>
              {!status.dshReady && (
                <div>请在 <code className="rounded bg-white/80 px-1 font-mono text-[10.5px]">apps/dsh</code> 执行 <code className="rounded bg-white/80 px-1 font-mono text-[10.5px]">npm install</code>（需 Node.js &gt;= 24）。</div>
              )}
              {!status.configured && (
                <div>未检测到 API Key，可点右侧「配置 API 与模型」直接填写并拉取模型。</div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setApiModalOpen(true)}
                className="rounded-lg bg-[#1C1917] px-2 py-0.5 text-[10.5px] font-medium text-white hover:bg-[#292524]"
              >
                配置 API 与模型
              </button>
              <button
                type="button"
                onClick={() => void fetchChatStatus().then(setStatus).catch(() => setStatus(null))}
                className="rounded-lg border border-[#E5C98B] bg-white px-2 py-0.5 text-[10.5px] font-medium text-[#92400E] hover:bg-[#FAF0D7]"
              >
                重新检测
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 消息流 */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 space-y-3 overflow-auto pr-1"
      >
        {messages.map((message) => {
          const steps = parseToolSteps(message.metadata);
          const isUser = message.role === 'user';
          return (
            <div key={message.id} className="group/msg space-y-1.5">
              {steps.length > 0 && (
                <div className="mr-4">
                  <ToolStepsBlock steps={steps} onNavigate={navigateCanvas} />
                </div>
              )}
              <article
                className={[
                  'text-[13.5px] leading-[1.7] transition',
                  isUser
                    ? 'ml-10 rounded-2xl rounded-br-md bg-[#E9E4DA] px-4 py-2.5 text-[#1C1917]'
                    : 'mr-3 rounded-2xl rounded-bl-md border border-[#E8E3D9] bg-white px-4 py-3 text-[#1C1917] shadow-[0_1px_2px_rgba(28,25,23,0.03)]'
                ].join(' ')}
              >
                <div className="mb-1 flex items-center gap-2 text-[11px] text-[#8C857B]">
                  <span className="font-medium">
                    {isUser ? '我' : message.role === 'assistant' ? '搭档' : '系统'}
                  </span>
                  <span className="ml-auto flex items-center gap-0.5 opacity-0 transition group-hover/msg:opacity-100">
                    <button
                      type="button"
                      onClick={() => void handleCopy(message.id, message.content)}
                      title="复制"
                      className="rounded p-1 transition hover:bg-[#F4F1EA] hover:text-[#1C1917]"
                    >
                      {copiedId === message.id ? <Check size={11} className="text-[#2F7D57]" /> : <Copy size={11} />}
                    </button>
                    {isUser && (
                      <button
                        type="button"
                        onClick={() => handleResend(message.content)}
                        title="重新编辑并发送"
                        disabled={isStreaming}
                        className="rounded p-1 transition hover:bg-[#F4F1EA] hover:text-[#1C1917] disabled:opacity-40"
                      >
                        <RotateCcw size={11} />
                      </button>
                    )}
                  </span>
                </div>
                <p className="whitespace-pre-wrap break-words">
                  {message.role === 'assistant' ? renderFormattedText(message.content) : message.content}
                </p>
              </article>
            </div>
          );
        })}

        {showOptimistic && optimisticUser && (
          <article className="ml-10 rounded-2xl rounded-br-md bg-[#E9E4DA] px-4 py-2.5 text-[13.5px] leading-[1.7] text-[#1C1917]">
            <div className="mb-1 text-[11px] font-medium text-[#8C857B]">我</div>
            <p className="whitespace-pre-wrap break-words">{optimisticUser.content}</p>
          </article>
        )}

        {isStreaming && (
          <div className="mr-3 space-y-2">
            {liveSteps.length > 0 && (
              <ToolStepsBlock steps={liveSteps} defaultOpen onNavigate={navigateCanvas} />
            )}
            <article className="rounded-2xl rounded-bl-md border border-[#E8E3D9] bg-white px-4 py-3 text-[13.5px] leading-[1.7] text-[#1C1917] shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
              <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-[#8C857B]">
                <Sparkles size={11} className={streamingText ? 'text-[#C25934]' : 'animate-pulse text-[#C25934]'} />
                搭档{streamingText ? '' : liveSteps.length ? ' · 正在同步画布' : ' · 思考中'}
              </div>
              {streamingText ? (
                <p className="whitespace-pre-wrap break-words">
                  {renderFormattedText(streamingText)}
                  <span className="ml-0.5 inline-block animate-pulse text-[#C25934]">▍</span>
                </p>
              ) : (
                <p className="flex items-center gap-2 text-[#78716C]">
                  <span className="inline-flex items-end gap-1">
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#C25934]/70 [animation-delay:-0.3s]" />
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#C25934]/70 [animation-delay:-0.15s]" />
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#C25934]/70" />
                  </span>
                  {liveSteps.some((s) => s.status === 'running')
                    ? '正在调用工具更新右侧画布…'
                    : waitSeconds >= 12
                      ? `正在整理长程上下文或深度推演中（${waitSeconds}s）…`
                      : thinkingText
                        ? '正在推演剧情与结构…'
                        : '正在构思回复…'}
                </p>
              )}
            </article>
          </div>
        )}

        {!messages.length && !isStreaming && !showOptimistic && (
          <div className="space-y-4 px-1 pt-4">
            <div>
              <h3 className="text-[16px] font-semibold text-[#1C1917]">
                聊聊《{projectWorkspace?.project.name ?? '我的新书'}》
              </h3>
              <p className="mt-1 text-xs leading-5 text-[#78716C]">
                不用先填表——从任意一个想法开始聊，右侧画布会随着创作自然生长。
              </p>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {LAUNCHPAD_CARDS.map((card) => {
                const Icon = card.icon;
                return (
                  <button
                    key={card.title}
                    type="button"
                    onClick={() => void sendText(card.prompt)}
                    className="group flex flex-col items-start rounded-xl border border-[#E8E3D9] bg-white p-3.5 text-left shadow-[0_1px_2px_rgba(28,25,23,0.03)] transition hover:border-[#EED2C3] hover:bg-[#FFFCFA]"
                  >
                    <div className="flex w-full items-center justify-between">
                      <span className="grid size-7 place-items-center rounded-lg bg-[#FAF0EA] text-[#C25934]">
                        <Icon size={14} />
                      </span>
                      <ArrowUpRight size={13} className="text-[#C7BFAF] transition group-hover:text-[#C25934]" />
                    </div>
                    <div className="mt-2.5 text-[13px] font-semibold text-[#1C1917]">{card.title}</div>
                    <div className="mt-1 text-[11px] leading-4 text-[#78716C]">{card.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {hasNewBelow && !isPinnedToBottom && (
        <button
          type="button"
          onClick={() => scrollToBottom()}
          className="absolute bottom-[148px] left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-[#E8E3D9] bg-white px-3 py-1.5 text-[11px] font-medium text-[#1C1917] shadow-md transition hover:bg-[#FAF0EA] hover:text-[#C25934]"
        >
          <ArrowDown size={11} />有新内容
        </button>
      )}

      {error && (
        <div className="flex items-start justify-between gap-2 overflow-hidden rounded-xl border border-[#F3CFD5] bg-[#FDF2F4] p-3 text-xs leading-5 text-[#9F1239]">
          <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">{error}</p>
          {lastSentPrompt && !isStreaming && (
            <button
              type="button"
              onClick={() => void sendText(lastSentPrompt)}
              className="shrink-0 rounded-lg border border-[#F3CFD5] bg-white px-2.5 py-1 text-[11px] font-medium text-[#C0394D] transition hover:bg-[#FDF2F4]"
            >
              重试
            </button>
          )}
        </div>
      )}

      {switchedChapterId &&
        switchedChapterId === activeChapter?.id &&
        chapterBannerDismissed !== activeChapter?.id &&
        messages.length >= 6 &&
        !isStreaming && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-[#EED2C3] bg-[#FAF0EA] px-3 py-1.5 text-[11px] text-[#9A3412]">
          <button
            type="button"
            onClick={() => {
              setChapterBannerDismissed(activeChapter.id);
              void handleResetSession();
            }}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium transition hover:text-[#7C2D12]"
          >
            <RefreshCw size={11} className="shrink-0 text-[#C25934]" />
            <span className="truncate">已切换至《{activeChapter.title}》 · 开启本章干净上下文（省 Token）</span>
          </button>
          <button
            type="button"
            onClick={() => setChapterBannerDismissed(activeChapter.id)}
            title="忽略"
            className="rounded p-0.5 text-[#9A3412]/70 hover:bg-white/60 hover:text-[#7C2D12]"
          >
            <X size={11} />
          </button>
        </div>
      )}

      {/* 悬浮白卡输入框 */}
      <form
        onSubmit={handleSubmit}
        className="shrink-0 rounded-2xl border border-[#DDD6C9] bg-white p-3 shadow-[0_2px_12px_rgba(28,25,23,0.04)] transition focus-within:border-[#C25934]/60"
      >
        <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="inline-flex items-center gap-1 rounded-full bg-[#F4F1EA] px-2 py-0.5 text-[#57534E]">
            <BookOpen size={10} className="text-[#C25934]" />
            <span className="max-w-[140px] truncate">《{projectWorkspace?.project.name ?? projectId}》</span>
          </span>
          {activeChapter && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[#FAF0EA] px-2 py-0.5 text-[#C25934]">
              <span className="max-w-[130px] truncate">{activeChapter.title}</span>
            </span>
          )}
          {context.selectedText && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[#FEF8EC] px-2 py-0.5 text-[#B45309]">
              <span>已选 {context.selectedText.length} 字</span>
              <button
                type="button"
                onClick={() => clearSelection()}
                title="取消选区"
                className="rounded-full p-0.5 hover:bg-black/5"
              >
                <X size={10} />
              </button>
            </span>
          )}
        </div>

        <textarea
          ref={textareaRef}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={handleKeyDown}
          rows={1}
          className="w-full resize-none bg-transparent text-[13.5px] leading-5 text-[#1C1917] outline-none placeholder:text-[#A8A29E]"
          placeholder="说说你的想法、想改哪段，或让搭档试写一场戏…"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="truncate text-[10px] text-[#A8A29E]">
            {isStreaming ? '正在协作中…' : 'Enter 发送 · Shift+Enter 换行'}
          </span>
          {isStreaming ? (
            <button
              type="button"
              onClick={handleStop}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#DDD6C9] bg-[#F7F5F0] px-3 py-1.5 text-xs font-medium text-[#1C1917] transition hover:bg-[#EAE5DC]"
            >
              <Square size={10} />停止
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-[#292524] disabled:opacity-35"
            >
              <Send size={12} />发送
            </button>
          )}
        </div>
      </form>

      <ModelApiSettingsModal open={apiModalOpen} onClose={() => setApiModalOpen(false)} />
    </div>
  );
}
