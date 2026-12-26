'use client';

import { FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  FilePlus2,
  KeyRound,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Users,
  Wand2,
  Wrench,
  X,
  XCircle
} from 'lucide-react';
import {
  createConversation,
  deleteConversation,
  emitLocalEvent,
  fetchChatMessages,
  fetchChatStatus,
  getReadableErrorMessage,
  isApiError,
  renameConversation,
  saveChapterContent,
  sendChatMessageStream
} from '@/lib/api/writer-agent-api';
import type { ChatStatusResponse, ChatToolStep } from '@/lib/api/writer-agent-api';
import { useWorkspaceStore, type CanvasFocusTarget } from '@/stores/workspace-store';
import type { ChatMessage, ConversationSummary } from '@/types/workspace';
import { useToast } from '@/components/ui/toast';
import { useConfirmDanger } from '@/components/ui/confirm-dialog';

type OptimisticUser = { id: string; content: string };

export interface InterruptedDraft {
  id: string;
  content: string;
  createdAt: string;
  afterMessageId: string | null;
}

export type SafeInlineToken =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; label: string; href: string };

export type SafeMarkdownBlock =
  | { type: 'code'; lang: string; content: string }
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'paragraph'; text: string };

export const STOP_KEEP_TOAST_COPY = '已停止生成，已输出内容已保留在对话中，可直接复制';
export const CONVERSATION_EMPTY_NEW_COPY = '当前已是空白新对话，直接开始聊即可';
export const CONVERSATION_CREATED_COPY = '已开启新对话，旧对话已保留在历史列表中';
export const CONVERSATION_RENAME_EMPTY_COPY = '对话标题不能为空，已恢复原名称';
export const CONVERSATION_DELETE_BODY_COPY =
  '删除后该对话的聊天记录无法恢复，已保存的小说设定与正文不受影响。';
export const CONVERSATION_STREAMING_DELETE_TOOLTIP = '正在生成中，请先停止后再删除';
export const CONVERSATION_SHARED_MEMORY_HINT =
  '开启新对话不会丢失书稿记忆——全书设定、角色、伏笔与正文均完全共享。';

export function validateConversationTitle(raw: string): { valid: boolean; title: string } {
  const trimmed = (raw || '').trim();
  if (!trimmed) return { valid: false, title: '' };
  return { valid: true, title: trimmed.slice(0, 60) };
}

/**
 * v1.3 P2-03：首帧同步解析会话标题（优先从已加载 conversations 与 workspace.conversations 匹配，
 * 避免异步列表返回前短暂闪现「新对话」）。
 */
export function resolveActiveConversationTitle(opts: {
  activeConversationId?: string;
  conversations: ReadonlyArray<Pick<ConversationSummary, 'id' | 'title'>>;
  workspaceConversations?: ReadonlyArray<Pick<ConversationSummary, 'id' | 'title'>>;
  messages?: ReadonlyArray<Pick<ChatMessage, 'role' | 'content'>>;
}): string {
  const targetId = opts.activeConversationId;
  if (targetId) {
    const matched =
      opts.conversations.find((c) => c.id === targetId) ??
      opts.workspaceConversations?.find((c) => c.id === targetId);
    if (matched?.title?.trim()) {
      return matched.title.trim();
    }
  }
  const firstFromLists = opts.conversations[0]?.title?.trim() || opts.workspaceConversations?.[0]?.title?.trim();
  if (!targetId && firstFromLists) {
    return firstFromLists;
  }
  const firstUserMsg = opts.messages?.find((m) => m.role === 'user' && m.content.trim());
  if (firstUserMsg) {
    const clean = firstUserMsg.content.trim().replace(/\s+/g, ' ');
    return clean.length > 20 ? `${clean.slice(0, 20)}…` : clean;
  }
  return '新对话';
}

export function formatConversationRelativeTime(iso?: string): string {
  if (!iso) return '刚刚';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '刚刚';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return '昨天';
  if (diffDay < 30) return `${diffDay}天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

const STICK_TO_BOTTOM_PX = 80;
const TEXTAREA_MAX_ROWS = 8;
const HISTORY_PAGE_SIZE = 50;

const LAUNCHPAD_CARDS = [
  {
    icon: Compass,
    title: '聊个开篇脑洞',
    desc: '先抛出 3 个强反差故事核方向，挑中意再落盘',
    prompt: '先别急着建设定表，结合当前书名或题材，帮我聊 3 个有网感、反差强的故事核点子，我挑一个再往下定。'
  },
  {
    icon: Users,
    title: '先立核心主角',
    desc: '聊聊主角的核心人设与当下困境，留白慢慢长',
    prompt: '我们只聚焦主角，先帮我构思 2 个不同味道的主角人设反差和眼下麻烦，让我选定后再轻落一份角色草稿。'
  },
  {
    icon: Feather,
    title: '试写开篇一场戏',
    desc: '先写第 1 章开头约 600 字冲突钩子测手感',
    prompt: '基于现有想法，先试写一段约 600 字的开篇冲突场景让我看看文风和节奏，确认对味了再正式存章。'
  },
  {
    icon: Wand2,
    title: '局部诊断去 AI 味',
    desc: '先挑出最生硬的 2 处问题，对齐改法再精修',
    prompt: '读取当前打开的章节正文，先挑出最影响阅读感、AI 味最重的 2 处问题并给出改法方向，等我确认再检索素材库精修。'
  }
];

/** 仅放行 http / https 链接，拦截 javascript: / data: / vbscript: 等危险协议。 */
export function isSafeMarkdownUrl(rawUrl: string): boolean {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** 将行内 Markdown 拆解为纯数据 Token（不解析原始 HTML，彻底杜绝 XSS）。 */
export function parseSafeInlineTokens(text: string): SafeInlineToken[] {
  const source = text || '';
  if (!source) return [];

  const tokens: SafeInlineToken[] = [];
  const pattern = /(\[[^\]\n]+\]\(([^)\s]+)\)|\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(source)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', text: source.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith('[') && raw.endsWith(')')) {
      const sep = raw.indexOf('](');
      const label = raw.slice(1, sep);
      const href = raw.slice(sep + 2, -1);
      if (label && isSafeMarkdownUrl(href)) {
        tokens.push({ type: 'link', label, href });
      } else {
        tokens.push({ type: 'text', text: raw });
      }
    } else if (raw.startsWith('**') && raw.endsWith('**') && raw.length > 4) {
      tokens.push({ type: 'bold', text: raw.slice(2, -2) });
    } else if (raw.startsWith('`') && raw.endsWith('`') && raw.length > 2) {
      tokens.push({ type: 'code', text: raw.slice(1, -1) });
    } else if (raw.startsWith('*') && raw.endsWith('*') && raw.length > 2) {
      tokens.push({ type: 'italic', text: raw.slice(1, -1) });
    } else {
      tokens.push({ type: 'text', text: raw });
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < source.length) {
    tokens.push({ type: 'text', text: source.slice(lastIndex) });
  }
  return tokens;
}

/** 将块级 Markdown 安全解析为纯结构节点（严禁 dangerouslySetInnerHTML）。 */
export function parseSafeMarkdownBlocks(text: string): SafeMarkdownBlock[] {
  const normalized = (text || '').replace(/\r\n?/g, '\n');
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const blocks: SafeMarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 代码块 ```
    const fenceMatch = line.match(/^```([a-zA-Z0-9_-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].startsWith('```')) i += 1;
      blocks.push({ type: 'code', lang, content: codeLines.join('\n') });
      continue;
    }

    // 跳过连续空行
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 标题 # / ## / ###
    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length) as 1 | 2 | 3;
      blocks.push({ type: 'heading', level, text: headingMatch[2].trim() });
      i += 1;
      continue;
    }

    // 引用块 >
    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // 无序列表
    if (/^[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // 有序列表
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // 普通段落（保留段内单换行）
    const paraLines: string[] = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^```/.test(lines[i]) &&
      !/^#{1,3}\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^[-*+]\s+/.test(lines[i]) &&
      !/^\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

/** 合并旧页与最新页消息并按 ID 去重（保持时序稳定，最新数据优先）。 */
export function mergePaginatedMessages(
  older: ReadonlyArray<ChatMessage>,
  latest: ReadonlyArray<ChatMessage>
): ChatMessage[] {
  const latestMap = new Map<string, ChatMessage>();
  for (const msg of latest) {
    latestMap.set(msg.id, msg);
  }
  const seen = new Set<string>();
  const result: ChatMessage[] = [];
  for (const msg of older) {
    if (seen.has(msg.id)) continue;
    seen.add(msg.id);
    result.push(latestMap.get(msg.id) ?? msg);
  }
  for (const msg of latest) {
    if (seen.has(msg.id)) continue;
    seen.add(msg.id);
    result.push(msg);
  }
  return result;
}

/** 构造中断保留气泡对象；若流式文本为空则返回 null。 */
export function buildInterruptedDraft(
  streamingText: string,
  afterMessageId: string | null
): InterruptedDraft | null {
  if (!streamingText || !streamingText.trim()) return null;
  return {
    id: `interrupted-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    content: streamingText,
    createdAt: new Date().toISOString(),
    afterMessageId
  };
}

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
  if (kind === 'lore') {
    return { panel: 'assets', selection: { kind: 'lore', id: tid || '__all__' } };
  }
  if (kind === 'timeline') {
    return { panel: 'assets', selection: { kind: 'timeline', id: tid || '__all__' } };
  }
  if (kind === 'chapter' || kind === 'revision') {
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

function renderInlineTokens(text: string) {
  const tokens = parseSafeInlineTokens(text);
  return tokens.map((token, idx) => {
    if (token.type === 'bold') {
      return (
        <strong key={idx} className="font-semibold text-ink">
          {token.text}
        </strong>
      );
    }
    if (token.type === 'italic') {
      return (
        <em key={idx} className="italic">
          {token.text}
        </em>
      );
    }
    if (token.type === 'code') {
      return (
        <code
          key={idx}
          className="rounded bg-parchment px-1 py-0.5 font-mono text-[12px] text-accent"
        >
          {token.text}
        </code>
      );
    }
    if (token.type === 'link') {
      return (
        <a
          key={idx}
          href={token.href}
          target="_blank"
          rel="noopener noreferrer"
          className="underline decoration-accent/50 underline-offset-2 transition hover:text-accent"
        >
          {token.label}
        </a>
      );
    }
    return <span key={idx}>{token.text}</span>;
  });
}

function SafeMarkdownContent({
  text,
  trailingCursor = false
}: {
  text: string;
  trailingCursor?: boolean;
}) {
  const blocks = useMemo(() => parseSafeMarkdownBlocks(text), [text]);
  if (!blocks.length) {
    return trailingCursor ? (
      <span className="ml-0.5 inline-block animate-pulse text-accent">▍</span>
    ) : null;
  }

  return (
    <div className="space-y-2 break-words">
      {blocks.map((block, idx) => {
        const isLast = idx === blocks.length - 1;
        const cursor =
          trailingCursor && isLast ? (
            <span className="ml-0.5 inline-block animate-pulse text-accent">▍</span>
          ) : null;

        if (block.type === 'code') {
          return (
            <pre
              key={idx}
              className="overflow-x-auto rounded-xl border border-border bg-paper px-3 py-2 font-mono text-[12px] leading-5 text-ink"
            >
              <code>{block.content}</code>
              {cursor}
            </pre>
          );
        }
        if (block.type === 'heading') {
          const cls =
            block.level === 1
              ? 'text-[15px] font-semibold text-ink'
              : block.level === 2
                ? 'text-[14px] font-semibold text-ink'
                : 'text-[13.5px] font-semibold text-ink';
          return (
            <div key={idx} className={cls}>
              {renderInlineTokens(block.text)}
              {cursor}
            </div>
          );
        }
        if (block.type === 'blockquote') {
          return (
            <blockquote
              key={idx}
              className="border-l-2 border-accent-border bg-paper/70 py-1 pl-3 text-[13px] text-ink-secondary"
            >
              {block.lines.map((line, lineIdx) => (
                <p key={lineIdx} className="whitespace-pre-wrap">
                  {renderInlineTokens(line)}
                  {lineIdx === block.lines.length - 1 ? cursor : null}
                </p>
              ))}
            </blockquote>
          );
        }
        if (block.type === 'ul') {
          return (
            <ul key={idx} className="list-disc space-y-1 pl-5">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx} className="whitespace-pre-wrap">
                  {renderInlineTokens(item)}
                  {itemIdx === block.items.length - 1 ? cursor : null}
                </li>
              ))}
            </ul>
          );
        }
        if (block.type === 'ol') {
          return (
            <ol key={idx} className="list-decimal space-y-1 pl-5">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx} className="whitespace-pre-wrap">
                  {renderInlineTokens(item)}
                  {itemIdx === block.items.length - 1 ? cursor : null}
                </li>
              ))}
            </ol>
          );
        }
        return (
          <p key={idx} className="whitespace-pre-wrap">
            {renderInlineTokens(block.text)}
            {cursor}
          </p>
        );
      })}
    </div>
  );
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
      targetTitle: typeof item.targetTitle === 'string' ? item.targetTitle : ''
    }));
}

function ToolStepsBlock({
  steps,
  defaultOpen = false,
  onNavigate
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
      <div className="rounded-xl border border-border bg-paper text-xs text-ink-secondary">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left transition hover:bg-track"
        >
          {open ? (
            <ChevronDown size={12} className="text-ink-muted" />
          ) : (
            <ChevronRight size={12} className="text-ink-muted" />
          )}
          <Wrench size={11} className="text-accent" />
          <span className="font-medium text-ink-secondary">协作步骤（{steps.length}）</span>
          {runningCount > 0 ? (
            <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-accent">
              <Loader2 size={10} className="animate-spin" />
              执行中
            </span>
          ) : errorCount > 0 ? (
            <span className="ml-auto text-[11px] text-warn">{errorCount} 项异常</span>
          ) : (
            <span className="ml-auto text-[11px] text-success">已完成</span>
          )}
        </button>

        {open && (
          <div className="space-y-1.5 border-t border-border px-3 py-2">
            {steps.map((step, idx) => {
              const target = step.status === 'done' ? mapToolTarget(step) : null;
              return (
                <div
                  key={step.callId || `${step.tool}-${idx}`}
                  className="flex items-start gap-2 text-[11px] leading-5"
                >
                  <span className="mt-1 shrink-0">
                    {step.status === 'running' ? (
                      <Loader2 size={11} className="animate-spin text-accent" />
                    ) : step.status === 'error' ? (
                      <XCircle size={11} className="text-danger" />
                    ) : (
                      <Check size={11} className="text-success" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1 break-words">
                    <span className="font-medium text-ink">{step.title}</span>
                    {step.summary && (
                      <span className="ml-1.5 text-ink-muted">· {step.summary}</span>
                    )}
                  </div>
                  {target && (
                    <button
                      type="button"
                      onClick={() => onNavigate(target)}
                      className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-accent-border bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent transition hover:bg-accent-soft/80"
                    >
                      查看
                      <ArrowUpRight size={10} />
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
                className="inline-flex items-center gap-1 rounded-full border border-success-border bg-success-soft px-2.5 py-0.5 text-[11px] font-medium text-success transition hover:border-accent-border hover:bg-accent-soft hover:text-accent"
              >
                <Check size={10} />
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
    applyWorkspaceDomains,
    autoFollowCanvas,
    clearQueuedPrompt,
    clearSelection,
    context,
    conversations,
    llmConfigVersion,
    navigateCanvas,
    persistContext,
    queuedPrompt,
    refreshConversations,
    requestOpenLlmSettings,
    setAutoFollowCanvas,
    switchConversation,
    updateChapterInWorkspace,
    workspace,
    applyWorkspace
  } = useWorkspaceStore();
  const { show } = useToast();
  const confirmDanger = useConfirmDanger();

  const [input, setInput] = useState('');
  const [optimisticUser, setOptimisticUser] = useState<OptimisticUser | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [thinkingText, setThinkingText] = useState('');
  const [liveSteps, setLiveSteps] = useState<ChatToolStep[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState('');
  const [lastSentPrompt, setLastSentPrompt] = useState('');
  const [status, setStatus] = useState<ChatStatusResponse | null>(null);
  const [creatingConv, setCreatingConv] = useState(false);
  const [convMenuOpen, setConvMenuOpen] = useState(false);
  const [renamingConvId, setRenamingConvId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [busyConvId, setBusyConvId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [waitSeconds, setWaitSeconds] = useState(0);
  const [chapterBannerDismissed, setChapterBannerDismissed] = useState<string | null>(null);
  const prevChapterIdRef = useRef<string | undefined>(context.chapterId);
  const [switchedChapterId, setSwitchedChapterId] = useState<string | null>(null);

  // AC-15：停止生成保留半成品气泡
  const [interruptedDrafts, setInterruptedDrafts] = useState<InterruptedDraft[]>([]);
  const [appendingDraftId, setAppendingDraftId] = useState<string | null>(null);

  // AC-19：对话历史向上游标分页
  const [olderMessages, setOlderMessages] = useState<ChatMessage[]>([]);
  const [hasMoreOlder, setHasMoreOlder] = useState<boolean | null>(null);
  const [beforeCursor, setBeforeCursor] = useState<string | null | undefined>(undefined);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState('');

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamingTextRef = useRef('');
  const activeProjectIdRef = useRef(projectId);
  const activeConversationIdRef = useRef('');
  const streamRunIdRef = useRef(0);
  const pendingScrollAnchorRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);

  const [isPinnedToBottom, setIsPinnedToBottom] = useState(true);
  const [hasNewBelow, setHasNewBelow] = useState(false);

  const projectWorkspace = workspace?.project.id === projectId ? workspace : undefined;
  const activeChapter = projectWorkspace?.chapters.find(
    (chapter) => chapter.id === context.chapterId
  );
  const latestMessages = useMemo(
    () => projectWorkspace?.messages ?? [],
    [projectWorkspace?.messages]
  );
  const allMessages = useMemo(
    () => mergePaginatedMessages(olderMessages, latestMessages),
    [olderMessages, latestMessages]
  );
  const activeConversationId =
    context.projectId === projectId
      ? context.conversationId ?? projectWorkspace?.context.conversationId ?? ''
      : projectWorkspace?.context.conversationId ?? '';

  activeProjectIdRef.current = projectId;
  activeConversationIdRef.current = activeConversationId;
  streamingTextRef.current = streamingText;

  const effectiveHasMore =
    hasMoreOlder !== null ? hasMoreOlder : Boolean(projectWorkspace?.hasMoreMessages);
  const effectiveBeforeCursor =
    beforeCursor !== undefined
      ? beforeCursor
      : projectWorkspace?.messagesBeforeCursor ?? allMessages[0]?.id ?? null;

  // AC-14：切换项目或组件卸载时，立即中止在途 SSE 并清理全部临时态，彻底杜绝跨项目串态
  useEffect(() => {
    setOlderMessages([]);
    setHasMoreOlder(null);
    setBeforeCursor(undefined);
    setLoadingOlder(false);
    setOlderError('');
    setInterruptedDrafts([]);
    setError('');
    setOptimisticUser(null);
    setStreamingText('');
    setThinkingText('');
    setLiveSteps([]);
    setIsStreaming(false);
    streamingTextRef.current = '';
    pendingScrollAnchorRef.current = null;
    setIsPinnedToBottom(true);
    setHasNewBelow(false);

    return () => {
      streamRunIdRef.current += 1;
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
    };
  }, [projectId]);

  // 切换项目拉取多会话列表
  useEffect(() => {
    setConvMenuOpen(false);
    setRenamingConvId(null);
    if (projectId) {
      void refreshConversations(projectId);
    }
  }, [projectId, refreshConversations]);

  // 切换会话 ID 时重置历史分页状态与临时中断气泡
  useEffect(() => {
    setOlderMessages([]);
    setHasMoreOlder(null);
    setBeforeCursor(undefined);
    setOlderError('');
    setLoadingOlder(false);
    setInterruptedDrafts([]);
    setOptimisticUser(null);
    setError('');
  }, [activeConversationId]);

  useEffect(() => {
    if (!convMenuOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !renamingConvId) {
        setConvMenuOpen(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [convMenuOpen, renamingConvId]);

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

  // 防滚动跳动：加载更早历史前插后立即恢复视口相对位置；新消息到来时按 pinned 状态贴底
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (pendingScrollAnchorRef.current && el) {
      const anchor = pendingScrollAnchorRef.current;
      pendingScrollAnchorRef.current = null;
      el.scrollTop = anchor.scrollTop + (el.scrollHeight - anchor.scrollHeight);
      return;
    }
    if (isPinnedToBottom) {
      if (el) el.scrollTop = el.scrollHeight;
    } else if (streamingText || liveSteps.length || allMessages.length || interruptedDrafts.length) {
      setHasNewBelow(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    allMessages.length,
    interruptedDrafts.length,
    optimisticUser,
    streamingText,
    liveSteps.length,
    isStreaming
  ]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxHeight = 20 * TEXTAREA_MAX_ROWS;
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, [input]);

  const handleLoadOlder = useCallback(async () => {
    if (loadingOlder || !effectiveHasMore || !projectId) return;
    const reqProjectId = projectId;
    const reqConvId = activeConversationId;
    const cursor = effectiveBeforeCursor;
    setLoadingOlder(true);
    setOlderError('');

    try {
      const page = await fetchChatMessages(reqProjectId, {
        conversationId: reqConvId || undefined,
        before: cursor || undefined,
        limit: HISTORY_PAGE_SIZE
      });
      if (
        activeProjectIdRef.current !== reqProjectId ||
        (reqConvId && activeConversationIdRef.current && activeConversationIdRef.current !== reqConvId)
      ) {
        return;
      }
      const el = scrollRef.current;
      if (el) {
        pendingScrollAnchorRef.current = {
          scrollHeight: el.scrollHeight,
          scrollTop: el.scrollTop
        };
      }
      if (page.messages.length > 0) {
        setOlderMessages((prev) => mergePaginatedMessages(page.messages, prev));
      }
      const nextCursor = page.beforeCursor ?? page.messages[0]?.id ?? null;
      const reachedEnd =
        !page.hasMore ||
        page.messages.length === 0 ||
        (cursor !== null && nextCursor === cursor);
      setHasMoreOlder(!reachedEnd);
      setBeforeCursor(nextCursor);
    } catch (e) {
      setOlderError(getReadableErrorMessage(e));
    } finally {
      setLoadingOlder(false);
    }
  }, [activeConversationId, effectiveBeforeCursor, effectiveHasMore, loadingOlder, projectId]);

  const sendText = useCallback(
    async (rawText: string) => {
      const value = rawText.trim();
      if (!value || isStreaming) return;
      const reqProjectId = projectId;
      const runId = ++streamRunIdRef.current;

      setLastSentPrompt(value);
      setInput('');
      setOptimisticUser({
        id: 'optimistic-' + allMessages.length + '-' + value.length,
        content: value
      });
      setStreamingText('');
      streamingTextRef.current = '';
      setThinkingText('');
      setLiveSteps([]);
      setError('');
      setIsStreaming(true);
      scrollToBottom('auto');

      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;

      const isCurrentRun = () =>
        streamRunIdRef.current === runId && activeProjectIdRef.current === reqProjectId;

      await sendChatMessageStream(
        reqProjectId,
        value,
        { ...context, projectId: reqProjectId },
        {
          signal: controller.signal,
          onUserMessage: (_message, conversationId) => {
            if (!isCurrentRun()) return;
            if (conversationId && conversationId !== activeConversationIdRef.current) {
              void persistContext({ projectId: reqProjectId, conversationId });
            }
          },
          onThinking: (text) => {
            if (!isCurrentRun()) return;
            setThinkingText((prev) => (prev ? `${prev}\n${text}` : text));
          },
          onToolCall: (step) => {
            if (!isCurrentRun()) return;
            setLiveSteps((prev) => [...prev, step]);
          },
          onToolResult: (step) => {
            if (!isCurrentRun()) return;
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
          onWorkspaceDomainsUpdate: (event) => {
            if (!isCurrentRun()) return;
            applyWorkspaceDomains(event.domains, event.targetId);
          },
          onWorkspaceUpdate: (kind, ws) => {
            if (!isCurrentRun() || ws.project.id !== reqProjectId) return;
            applyWorkspace(ws);
            if (kind) useWorkspaceStore.getState().bumpAssetVersion(kind);
          },
          onDelta: (delta) => {
            if (!isCurrentRun()) return;
            streamingTextRef.current += delta;
            setStreamingText(streamingTextRef.current);
          },
          onDone: (_assistantMessage, ws) => {
            if (!isCurrentRun() || ws.project.id !== reqProjectId) return;
            applyWorkspace(ws);
            setOptimisticUser(null);
            streamingTextRef.current = '';
            setStreamingText('');
            setThinkingText('');
            setLiveSteps([]);
            setIsStreaming(false);
            abortRef.current = null;
            void refreshConversations(reqProjectId);
          },
          onError: (msg) => {
            if (!isCurrentRun()) return;
            const cleanMsg = getReadableErrorMessage(new Error(msg));
            setError(cleanMsg);
            // 保留用户输入，避免并发冲突（CHAT_TURN_IN_PROGRESS）或报错丢字
            setInput((current) => (current.trim() ? current : value));
            setOptimisticUser(null);
            streamingTextRef.current = '';
            setStreamingText('');
            setThinkingText('');
            setLiveSteps([]);
            setIsStreaming(false);
            abortRef.current = null;

            if (cleanMsg.includes('尚未配置模型 API Key')) {
              show(cleanMsg, {
                type: 'error',
                duration: 6500,
                action: {
                  label: '去配置 API',
                  onClick: () => requestOpenLlmSettings()
                }
              });
            } else if (cleanMsg.includes('暂不支持')) {
              show(cleanMsg, {
                type: 'error',
                duration: 6500,
                action: {
                  label: '去切换协议',
                  onClick: () => requestOpenLlmSettings()
                }
              });
            }
          }
        }
      );
    },
    [
      allMessages.length,
      applyWorkspace,
      applyWorkspaceDomains,
      context,
      isStreaming,
      navigateCanvas,
      persistContext,
      projectId,
      refreshConversations,
      requestOpenLlmSettings,
      scrollToBottom,
      show
    ]
  );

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
    streamRunIdRef.current += 1;
    controller.abort();
    abortRef.current = null;

    const currentPartial = streamingTextRef.current;
    const lastPersistedId = allMessages.length > 0 ? allMessages[allMessages.length - 1].id : null;
    const draft = buildInterruptedDraft(currentPartial, lastPersistedId);

    setIsStreaming(false);
    streamingTextRef.current = '';
    setStreamingText('');
    setThinkingText('');
    setLiveSteps([]);

    emitLocalEvent('chat_generation_stopped', {
      had_partial_text: Boolean(draft),
      partial_char_count: draft ? draft.content.trim().length : 0
    });

    if (draft) {
      setInterruptedDrafts((prev) => [...prev, draft]);
      show(STOP_KEEP_TOAST_COPY, { type: 'info' });
    } else {
      setOptimisticUser(null);
      show('已停止生成', { type: 'info' });
    }
  }

  function abortActiveStreamForSwitch() {
    if (abortRef.current) {
      streamRunIdRef.current += 1;
      abortRef.current.abort();
      abortRef.current = null;
    }
    setIsStreaming(false);
    streamingTextRef.current = '';
    setStreamingText('');
    setThinkingText('');
    setLiveSteps([]);
    setOptimisticUser(null);
  }

  async function handleNewConversation() {
    if (isStreaming || creatingConv || !projectId) return;
    // OPS C-52：当前已是空白新对话时提示并拦截，不制造空壳会话
    if (allMessages.length === 0 && interruptedDrafts.length === 0 && !optimisticUser) {
      show(CONVERSATION_EMPTY_NEW_COPY, { type: 'info' });
      return;
    }
    setCreatingConv(true);
    setConvMenuOpen(false);
    try {
      const created = await createConversation(projectId);
      setOlderMessages([]);
      setHasMoreOlder(false);
      setBeforeCursor(null);
      setOlderError('');
      setInterruptedDrafts([]);
      setOptimisticUser(null);
      setError('');
      await switchConversation(projectId, created.id);
      await refreshConversations(projectId);
      emitLocalEvent('conversation_action', { action: 'created', message_count: 0 });
      show(CONVERSATION_CREATED_COPY, { type: 'success' });
    } catch (e) {
      show(getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setCreatingConv(false);
    }
  }

  async function handleSelectConversation(conv: ConversationSummary) {
    if (!projectId || busyConvId) return;
    setConvMenuOpen(false);
    setRenamingConvId(null);
    if (conv.id === activeConversationId) return;
    if (isStreaming) {
      abortActiveStreamForSwitch();
    }
    setBusyConvId(conv.id);
    try {
      setOlderMessages([]);
      setHasMoreOlder(null);
      setBeforeCursor(undefined);
      setOlderError('');
      setInterruptedDrafts([]);
      setError('');
      await switchConversation(projectId, conv.id);
      emitLocalEvent('conversation_action', {
        action: 'switched',
        message_count: conv.messageCount
      });
    } catch (e) {
      show(getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setBusyConvId(null);
    }
  }

  function startRenameConversation(conv: ConversationSummary) {
    setRenamingConvId(conv.id);
    setRenameDraft(conv.title || '');
  }

  async function handleCommitRename(conv: ConversationSummary) {
    if (renamingConvId !== conv.id) return;
    const check = validateConversationTitle(renameDraft);
    setRenamingConvId(null);
    if (!check.valid) {
      show(CONVERSATION_RENAME_EMPTY_COPY, { type: 'warning' });
      return;
    }
    if (check.title === conv.title) return;
    setBusyConvId(conv.id);
    try {
      await renameConversation(projectId, conv.id, check.title);
      await refreshConversations(projectId);
      emitLocalEvent('conversation_action', {
        action: 'renamed',
        message_count: conv.messageCount
      });
      show('已重命名对话', { type: 'success' });
    } catch (e) {
      show(getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setBusyConvId(null);
    }
  }

  async function handleDeleteConversation(conv: ConversationSummary) {
    if (!projectId || busyConvId) return;
    if (isStreaming && conv.id === activeConversationId) {
      show(CONVERSATION_STREAMING_DELETE_TOOLTIP, { type: 'warning' });
      return;
    }
    const ok = await confirmDanger(
      `删除对话“${conv.title || '新对话'}”？`,
      CONVERSATION_DELETE_BODY_COPY,
      '确认删除'
    );
    if (!ok) return;
    setBusyConvId(conv.id);
    try {
      const res = await deleteConversation(projectId, conv.id);
      emitLocalEvent('conversation_action', {
        action: 'deleted',
        message_count: conv.messageCount
      });
      if (res.activeConversationId && res.activeConversationId !== activeConversationId) {
        await switchConversation(projectId, res.activeConversationId);
      } else if (conv.id === activeConversationId && res.activeConversationId) {
        await switchConversation(projectId, res.activeConversationId);
      }
      await refreshConversations(projectId);
      show('已删除对话', { type: 'success' });
    } catch (e) {
      show(getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setBusyConvId(null);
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

  async function handleCopy(id: string, text: string, fromInterrupted = false) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      if (fromInterrupted) {
        emitLocalEvent('chat_generation_stopped', {
          had_partial_text: true,
          partial_char_count: text.trim().length,
          copied_after_stop: true
        });
      }
      setTimeout(() => setCopiedId((current) => (current === id ? null : current)), 1500);
    } catch {
      show('复制失败，请手动选中文本', { type: 'error' });
    }
  }

  async function handleAppendDraftToChapter(draft: InterruptedDraft) {
    if (!activeChapter || activeChapter.status === 'locked' || appendingDraftId) return;
    setAppendingDraftId(draft.id);
    try {
      const existing = (activeChapter.content ?? '').replace(/\r\n?/g, '\n');
      const addition = draft.content.replace(/\r\n?/g, '\n').trim();
      const nextContent = existing.trim() ? `${existing.trimEnd()}\n\n${addition}` : addition;
      const updated = await saveChapterContent(projectId, activeChapter.id, {
        content: nextContent
      });
      updateChapterInWorkspace(updated);
      show(`已追加到《${activeChapter.title}》末尾`, { type: 'success' });
    } catch (e) {
      if (isApiError(e) && (e.status === 409 || e.code === 'CHAPTER_LOCKED')) {
        emitLocalEvent('chapter_lock_blocked', { source: 'rest_patch', action: 'ai_write' });
      }
      show(getReadableErrorMessage(e), { type: 'error' });
    } finally {
      setAppendingDraftId(null);
    }
  }

  function handleResend(content: string) {
    setInput(content);
    textareaRef.current?.focus();
  }

  const showOptimistic =
    Boolean(optimisticUser) && !allMessages.some((m) => m.id === optimisticUser?.id);

  // 将中断保留气泡按创建时刻锚定到对应消息之后（无锚点则置于末尾）
  const draftsByAnchor = useMemo(() => {
    const map = new Map<string, InterruptedDraft[]>();
    const trailing: InterruptedDraft[] = [];
    const messageIdSet = new Set(allMessages.map((m) => m.id));
    for (const draft of interruptedDrafts) {
      if (draft.afterMessageId && messageIdSet.has(draft.afterMessageId)) {
        const list = map.get(draft.afterMessageId) ?? [];
        list.push(draft);
        map.set(draft.afterMessageId, list);
      } else {
        trailing.push(draft);
      }
    }
    return { map, trailing };
  }, [allMessages, interruptedDrafts]);

  const appendDisabledReason = !activeChapter
    ? '请先在右侧打开一个章节'
    : activeChapter.status === 'locked'
      ? '本章已定稿锁定，请先解锁后再追加'
      : undefined;

  function renderInterruptedCard(draft: InterruptedDraft) {
    const isCopied = copiedId === draft.id;
    const isAppending = appendingDraftId === draft.id;
    return (
      <article
        key={draft.id}
        className="mr-3 rounded-2xl rounded-bl-md border border-dashed border-warn-border bg-card px-4 py-3 text-[13.5px] leading-[1.7] text-ink shadow-[0_1px_2px_rgba(28,25,23,0.03)]"
      >
        <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
          <span className="font-medium text-ink-secondary">搭档</span>
          <span className="inline-flex items-center rounded-full border border-warn-border bg-warn-soft px-2 py-0.5 text-[11px] font-medium text-warn-ink">
            已中断
          </span>
          <span className="text-[11px] text-ink-muted">· 未写入历史</span>
        </div>
        <SafeMarkdownContent text={draft.content} />
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-2">
          <button
            type="button"
            onClick={() => void handleCopy(draft.id, draft.content, true)}
            className="inline-flex items-center gap-1 rounded-lg border border-border-strong bg-paper px-2.5 py-1 text-[11px] font-medium text-ink transition hover:bg-accent-soft hover:text-accent"
          >
            {isCopied ? <Check size={11} className="text-success" /> : <Copy size={11} />}
            <span>{isCopied ? '已复制 ✓' : '复制全文'}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleAppendDraftToChapter(draft)}
            disabled={Boolean(appendDisabledReason) || isAppending}
            title={appendDisabledReason ?? `将片段追加到《${activeChapter?.title}》末尾`}
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isAppending ? <Loader2 size={11} className="animate-spin" /> : <FilePlus2 size={11} />}
            <span>追加到当前章末尾</span>
          </button>
        </div>
      </article>
    );
  }

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) ?? null,
    [conversations, activeConversationId]
  );

  const activeConversationTitle = useMemo(() => {
    const wsConvs = (
      projectWorkspace as unknown as { conversations?: ConversationSummary[] } | undefined
    )?.conversations;
    return resolveActiveConversationTitle({
      activeConversationId,
      conversations,
      workspaceConversations: wsConvs,
      messages: allMessages
    });
  }, [activeConversationId, conversations, projectWorkspace, allMessages]);

  const hasImportedBookWithoutCore = useMemo(() => {
    const hasChapters = (projectWorkspace?.chapters.length ?? 0) > 0;
    const hasCore = (projectWorkspace?.storyAssets ?? []).some((a) => a.type === 'story_core');
    return hasChapters && !hasCore;
  }, [projectWorkspace?.chapters.length, projectWorkspace?.storyAssets]);

  const errorNeedsApiConfig =
    error.includes('尚未配置模型 API Key') || error.includes('暂不支持');

  return (
    <div className="relative flex h-full min-h-0 flex-col gap-2.5">
      {/* 极简对话顶栏 */}
      <div className="flex shrink-0 items-center justify-between gap-2 px-1 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={[
              'h-2 w-2 shrink-0 rounded-full',
              status?.dshReady && status?.configured ? 'bg-success' : 'bg-warn'
            ].join(' ')}
          />
          <span className="shrink-0 font-semibold text-ink">AI 搭档</span>
          {status?.model && (
            <button
              type="button"
              onClick={() => requestOpenLlmSettings()}
              title="点击切换模型或配置 API Key"
              className="max-w-[130px] truncate rounded-md bg-track px-1.5 py-0.5 text-[11px] font-medium text-ink-secondary transition hover:bg-accent-soft hover:text-accent"
            >
              {status.model}
            </button>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => {
              const next = !autoFollowCanvas;
              setAutoFollowCanvas(next);
              void useWorkspaceStore
                .getState()
                .saveFeatureFlags({ autoFollowCanvas: next })
                .catch(() => {
                  // 离线或后端暂不可用时保持本地即时切换态
                });
            }}
            title="AI 写入资产或正文时，画布自动切换并定位"
            className={[
              'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[11px] font-medium transition',
              autoFollowCanvas
                ? 'bg-accent-soft text-accent'
                : 'text-ink-muted hover:bg-track hover:text-ink'
            ].join(' ')}
          >
            <Eye size={11} />
            <span>跟随画布</span>
          </button>
          <button
            type="button"
            onClick={() => void handleNewConversation()}
            disabled={isStreaming || creatingConv}
            title={
              isStreaming
                ? '正在生成中，请先停止后再开启新对话'
                : '新建独立对话（旧对话保留在历史列表中）'
            }
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-track hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
          >
            {creatingConv ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />}
            新对话
          </button>
        </div>
      </div>

      {/* UI-14 §8.1：独立一行轻量多会话切换器胶囊（防 360px~430px 窄栏折行挤压） */}
      <div className="relative shrink-0 px-0.5">
        <button
          type="button"
          onClick={() => setConvMenuOpen((v) => !v)}
          title={activeConversationTitle}
          className="flex w-full items-center gap-2 rounded-xl border border-border bg-card px-3 py-1.5 text-left text-xs text-ink shadow-[0_1px_2px_rgba(28,25,23,0.03)] transition hover:border-border-strong hover:bg-sunken"
        >
          <MessageSquare size={12} className="shrink-0 text-accent" />
          <span className="min-w-0 flex-1 truncate font-medium">
            {activeConversationTitle}
          </span>
          <span className="shrink-0 text-[11px] text-ink-muted">
            ({activeConversation?.messageCount ?? allMessages.length}条)
          </span>
          <ChevronDown
            size={12}
            className={[
              'shrink-0 text-ink-muted transition-transform',
              convMenuOpen ? 'rotate-180' : ''
            ].join(' ')}
          />
        </button>

        {convMenuOpen && (
          <>
            <div className="fixed inset-0 z-50" onClick={() => setConvMenuOpen(false)} />
            <div className="absolute left-0 right-0 top-full z-[60] mt-1.5 max-h-72 overflow-auto rounded-xl border border-border bg-card p-1 shadow-[0_12px_32px_rgba(28,25,23,0.12)]">
              <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium text-ink-muted">
                <span>历史对话（{conversations.length || 1}）</span>
                <button
                  type="button"
                  onClick={() => void handleNewConversation()}
                  disabled={isStreaming || creatingConv}
                  className="inline-flex items-center gap-0.5 text-[11px] font-medium text-accent transition hover:underline disabled:opacity-45"
                >
                  <Plus size={11} />
                  新建
                </button>
              </div>

              {conversations.length === 0 ? (
                <div className="px-2.5 py-2 text-xs text-ink-muted">当前为默认对话</div>
              ) : (
                <div className="space-y-0.5">
                  {conversations.map((conv) => {
                    const isCurrent = conv.id === activeConversationId;
                    const isRenaming = renamingConvId === conv.id;
                    const deleteBlocked = isStreaming && isCurrent;
                    return (
                      <div
                        key={conv.id}
                        className={[
                          'group/conv flex items-center gap-1.5 rounded-lg px-2 py-1.5 transition',
                          isCurrent ? 'bg-accent-soft/75' : 'hover:bg-sunken'
                        ].join(' ')}
                      >
                        {isRenaming ? (
                          <div className="flex min-w-0 flex-1 items-center gap-1">
                            <input
                              autoFocus
                              maxLength={60}
                              value={renameDraft}
                              placeholder="第一卷剧情脑暴"
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleCommitRename(conv);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setRenamingConvId(null);
                                }
                              }}
                              onBlur={() => void handleCommitRename(conv)}
                              className="min-w-0 flex-1 rounded-md border border-accent/60 bg-card px-2 py-0.5 text-xs text-ink outline-none placeholder:text-ink-placeholder"
                            />
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleSelectConversation(conv)}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            >
                              <span
                                className={[
                                  'size-1.5 shrink-0 rounded-full',
                                  isCurrent ? 'bg-accent' : 'bg-transparent'
                                ].join(' ')}
                              />
                              <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink">
                                {conv.title || '新对话'}
                              </span>
                              <span className="shrink-0 text-[10.5px] text-ink-muted">
                                {conv.messageCount}条 · {formatConversationRelativeTime(conv.updatedAt)}
                              </span>
                            </button>
                            <div className="flex shrink-0 items-center gap-0.5 opacity-100 transition sm:opacity-0 sm:group-hover/conv:opacity-100 sm:focus-within/conv:opacity-100">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  startRenameConversation(conv);
                                }}
                                title="重命名对话"
                                aria-label={`重命名对话 ${conv.title}`}
                                className="rounded p-1 text-ink-muted transition hover:bg-parchment hover:text-ink focus-visible:opacity-100"
                              >
                                <Pencil size={11} />
                              </button>
                              <button
                                type="button"
                                disabled={deleteBlocked || busyConvId === conv.id}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleDeleteConversation(conv);
                                }}
                                title={deleteBlocked ? CONVERSATION_STREAMING_DELETE_TOOLTIP : '删除对话'}
                                aria-label={`删除对话 ${conv.title}`}
                                className="rounded p-1 text-ink-muted transition hover:bg-danger-soft hover:text-danger focus-visible:opacity-100 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                {busyConvId === conv.id ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <Trash2 size={11} />
                                )}
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* 环境未就绪时的友好提示条（OPS C-77：默认视图零工程黑话） */}
      {status !== null && (!status.configured || !status.dshReady) && (
        <div className="shrink-0 rounded-xl border border-warn-border bg-warn-soft px-3 py-2 text-[11.5px] leading-5 text-warn-ink">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-0.5">
              <div className="font-semibold">配置模型 API Key 后即可开启 AI 共创</div>
              {!status.dshReady && (
                <div>
                  本地 AI 对话引擎尚未完成初始化，可前往书架展开「环境排查详情（开发者）」查看安装指引。
                </div>
              )}
              {!status.configured && (
                <div>未检测到 API Key，可点击「立即配置 API」填写并拉取可用模型。</div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => requestOpenLlmSettings()}
                className="whitespace-nowrap rounded-lg bg-btn-primary px-2 py-0.5 text-[11px] font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
              >
                立即配置 API
              </button>
              <button
                type="button"
                onClick={() => void fetchChatStatus().then(setStatus).catch(() => setStatus(null))}
                className="whitespace-nowrap rounded-lg border border-warn-border bg-card px-2 py-0.5 text-[11px] font-medium text-warn-ink transition hover:bg-sunken"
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
        {/* 顶部历史分页四态（AC-19 / UI-06 §7.2） */}
        {(effectiveHasMore || loadingOlder || olderError || allMessages.length > HISTORY_PAGE_SIZE) && (
          <div className="flex justify-center pt-0.5">
            {loadingOlder ? (
              <button
                type="button"
                disabled
                title="正在加载更早的历史消息"
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-[11px] font-medium text-ink-muted disabled:cursor-wait"
              >
                <Loader2 size={11} className="animate-spin text-accent" />
                <span>正在加载更早对话…</span>
              </button>
            ) : olderError ? (
              <div
                title={olderError}
                className="inline-flex items-center gap-2 rounded-full border border-danger-border bg-danger-soft px-3 py-1 text-[11px] text-danger-ink"
              >
                <span>加载历史失败</span>
                <button
                  type="button"
                  onClick={() => void handleLoadOlder()}
                  className="font-medium underline underline-offset-2 hover:text-danger"
                >
                  重试
                </button>
              </div>
            ) : effectiveHasMore ? (
              <button
                type="button"
                onClick={() => void handleLoadOlder()}
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
              >
                加载更早的对话
              </button>
            ) : (
              <span className="text-[11px] text-ink-muted">— 已加载全部对话 —</span>
            )}
          </div>
        )}

        {allMessages.map((message) => {
          const steps = parseToolSteps(message.metadata);
          const isUser = message.role === 'user';
          const anchoredDrafts = draftsByAnchor.map.get(message.id);
          return (
            <div key={message.id} className="space-y-3">
              <div className="group/msg space-y-1.5">
                {steps.length > 0 && (
                  <div className="mr-4">
                    <ToolStepsBlock steps={steps} onNavigate={navigateCanvas} />
                  </div>
                )}
                <article
                  className={[
                    'text-[13.5px] leading-[1.7] transition',
                    isUser
                      ? 'ml-10 rounded-2xl rounded-br-md bg-bubble-user px-4 py-2.5 text-ink'
                      : 'mr-3 rounded-2xl rounded-bl-md border border-border bg-card px-4 py-3 text-ink shadow-[0_1px_2px_rgba(28,25,23,0.03)]'
                  ].join(' ')}
                >
                  <div className="mb-1 flex items-center gap-2 text-[11px] text-ink-muted">
                    <span className="font-medium">
                      {isUser ? '我' : message.role === 'assistant' ? '搭档' : '系统'}
                    </span>
                    <span className="ml-auto flex items-center gap-0.5 opacity-100 transition sm:opacity-0 sm:group-hover/msg:opacity-100 sm:focus-within:opacity-100">
                      <button
                        type="button"
                        onClick={() => void handleCopy(message.id, message.content)}
                        title="复制"
                        aria-label="复制消息"
                        className="rounded p-1 text-ink-muted transition hover:bg-parchment hover:text-ink focus-visible:opacity-100"
                      >
                        {copiedId === message.id ? (
                          <Check size={11} className="text-success" />
                        ) : (
                          <Copy size={11} />
                        )}
                      </button>
                      {isUser && (
                        <button
                          type="button"
                          onClick={() => handleResend(message.content)}
                          title={isStreaming ? '正在生成中，暂不可重发' : '重新编辑并发送'}
                          aria-label="重新编辑并发送"
                          disabled={isStreaming}
                          className="rounded p-1 text-ink-muted transition hover:bg-parchment hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <RotateCcw size={11} />
                        </button>
                      )}
                    </span>
                  </div>
                  {message.role === 'assistant' ? (
                    <SafeMarkdownContent text={message.content} />
                  ) : (
                    <p className="whitespace-pre-wrap break-words">{message.content}</p>
                  )}
                </article>
              </div>
              {anchoredDrafts?.map((draft) => renderInterruptedCard(draft))}
            </div>
          );
        })}

        {showOptimistic && optimisticUser && (
          <article className="ml-10 rounded-2xl rounded-br-md bg-bubble-user px-4 py-2.5 text-[13.5px] leading-[1.7] text-ink">
            <div className="mb-1 text-[11px] font-medium text-ink-muted">我</div>
            <p className="whitespace-pre-wrap break-words">{optimisticUser.content}</p>
          </article>
        )}

        {draftsByAnchor.trailing.map((draft) => renderInterruptedCard(draft))}

        {isStreaming && (
          <div className="mr-3 space-y-2">
            {liveSteps.length > 0 && (
              <ToolStepsBlock steps={liveSteps} defaultOpen onNavigate={navigateCanvas} />
            )}
            <article className="rounded-2xl rounded-bl-md border border-border bg-card px-4 py-3 text-[13.5px] leading-[1.7] text-ink shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
              <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-ink-muted">
                <Sparkles
                  size={11}
                  className={streamingText ? 'text-accent' : 'animate-pulse text-accent'}
                />
                搭档
                {streamingText ? '' : liveSteps.length ? ' · 正在同步画布' : ' · 思考中'}
              </div>
              {streamingText ? (
                <SafeMarkdownContent text={streamingText} trailingCursor />
              ) : (
                <p className="flex items-center gap-2 text-ink-muted">
                  <span className="inline-flex items-end gap-1">
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent/70 [animation-delay:-0.3s]" />
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent/70 [animation-delay:-0.15s]" />
                    <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent/70" />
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

        {!allMessages.length &&
          !interruptedDrafts.length &&
          !isStreaming &&
          !showOptimistic && (
            <div className="space-y-4 px-1 pt-4">
              <div>
                <h3 className="text-[16px] font-semibold text-ink">
                  聊聊《{projectWorkspace?.project.name ?? '我的新书'}》
                </h3>
                <p className="mt-1 text-xs leading-5 text-ink-muted">
                  {CONVERSATION_SHARED_MEMORY_HINT}
                </p>
              </div>
              {hasImportedBookWithoutCore && (
                <button
                  type="button"
                  onClick={() =>
                    void sendText('帮我从前 3 章自动提炼故事核与主角档案，先展示结果等我确认再落盘。')
                  }
                  className="flex w-full items-center justify-between gap-2 rounded-xl border border-accent-border bg-accent-soft px-3.5 py-2.5 text-left text-xs font-medium text-accent transition hover:bg-accent-soft/80"
                >
                  <span className="inline-flex items-center gap-2">
                    <Sparkles size={13} className="shrink-0" />
                    <span>帮我从前 3 章自动提炼故事核与主角档案</span>
                  </span>
                  <ArrowUpRight size={13} className="shrink-0" />
                </button>
              )}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {LAUNCHPAD_CARDS.map((card) => {
                  const Icon = card.icon;
                  return (
                    <button
                      key={card.title}
                      type="button"
                      onClick={() => void sendText(card.prompt)}
                      className="group flex flex-col items-start rounded-xl border border-border bg-card p-3.5 text-left shadow-[0_1px_2px_rgba(28,25,23,0.03)] transition hover:border-accent-border hover:bg-sunken"
                    >
                      <div className="flex w-full items-center justify-between">
                        <span className="grid size-7 place-items-center rounded-lg bg-accent-soft text-accent">
                          <Icon size={14} />
                        </span>
                        <ArrowUpRight
                          size={13}
                          className="text-ink-muted transition group-hover:text-accent"
                        />
                      </div>
                      <div className="mt-2.5 text-[13px] font-semibold text-ink">{card.title}</div>
                      <div className="mt-1 text-[11px] leading-4 text-ink-muted">{card.desc}</div>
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
          className="absolute bottom-[148px] left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-[11px] font-medium text-ink shadow-md transition hover:bg-accent-soft hover:text-accent"
        >
          <ArrowDown size={11} />
          有新内容
        </button>
      )}

      {error && (
        <div className="flex items-start justify-between gap-2 overflow-hidden rounded-xl border border-danger-border bg-danger-soft p-3 text-xs leading-5 text-danger-ink">
          <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">{error}</p>
          <div className="flex shrink-0 items-center gap-1.5">
            {errorNeedsApiConfig && (
              <button
                type="button"
                onClick={() => requestOpenLlmSettings()}
                className="inline-flex items-center gap-1 rounded-lg border border-danger-border bg-card px-2.5 py-1 text-[11px] font-medium text-ink transition hover:bg-accent-soft hover:text-accent"
              >
                <KeyRound size={11} />
                去配置 API
              </button>
            )}
            {lastSentPrompt && !isStreaming && (
              <button
                type="button"
                onClick={() => void sendText(lastSentPrompt)}
                className="rounded-lg border border-danger-border bg-card px-2.5 py-1 text-[11px] font-medium text-danger transition hover:bg-danger-soft"
              >
                重试
              </button>
            )}
          </div>
        </div>
      )}

      {switchedChapterId &&
        switchedChapterId === activeChapter?.id &&
        chapterBannerDismissed !== activeChapter?.id &&
        allMessages.length >= 6 &&
        !isStreaming && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-accent-border bg-accent-soft px-3 py-1.5 text-[11px] text-accent">
            <button
              type="button"
              onClick={() => {
                setChapterBannerDismissed(activeChapter.id);
                void handleNewConversation();
              }}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium transition hover:text-accent-hover"
            >
              <RefreshCw size={11} className="shrink-0 text-accent" />
              <span className="truncate">
                已切换至《{activeChapter.title}》 · 开启本章干净上下文（省 Token）
              </span>
            </button>
            <button
              type="button"
              onClick={() => setChapterBannerDismissed(activeChapter.id)}
              title="忽略"
              aria-label="忽略切换上下文提醒"
              className="rounded p-0.5 text-accent/70 hover:bg-card/60 hover:text-accent-hover"
            >
              <X size={11} />
            </button>
          </div>
        )}

      {/* 悬浮白卡输入框 */}
      <form
        onSubmit={handleSubmit}
        className="shrink-0 rounded-2xl border border-border-strong bg-card p-3 shadow-[0_2px_12px_rgba(28,25,23,0.04)] transition focus-within:border-accent/60"
      >
        <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="inline-flex items-center gap-1 rounded-full bg-parchment px-2 py-0.5 text-ink-secondary">
            <BookOpen size={10} className="text-accent" />
            <span className="max-w-[140px] truncate">
              《{projectWorkspace?.project.name ?? projectId}》
            </span>
          </span>
          {activeChapter && (
            <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-accent">
              <span className="max-w-[130px] truncate">{activeChapter.title}</span>
            </span>
          )}
          {context.selectedText && (
            <span className="inline-flex items-center gap-1 rounded-full bg-warn-soft px-2 py-0.5 text-warn-ink">
              <span>已选 {context.selectedText.length} 字</span>
              <button
                type="button"
                onClick={() => clearSelection()}
                title="取消选区"
                aria-label="取消选区"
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
          className="w-full resize-none bg-transparent text-[13.5px] leading-5 text-ink outline-none placeholder:text-ink-placeholder"
          placeholder="说说你的想法、想改哪段，或让搭档试写一场戏…"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="truncate text-[11px] text-ink-muted">
            {isStreaming ? '正在协作中…' : 'Enter 发送 · Shift+Enter 换行'}
          </span>
          {isStreaming ? (
            <button
              type="button"
              onClick={handleStop}
              title="停止当前生成并保留已输出片段"
              className="inline-flex items-center gap-1.5 rounded-xl border border-border-strong bg-sunken px-3 py-1.5 text-xs font-medium text-ink transition hover:bg-track"
            >
              <Square size={10} />
              停止
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              title={!input.trim() ? '请先输入想对 AI 搭档说的话' : '发送消息'}
              className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-3.5 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Send size={12} />
              发送
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
