'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Feather,
  HelpCircle,
  KeyRound,
  Layers3,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import {
  bindProjectStyle,
  createProject,
  deleteProject,
  emitLocalEvent,
  fetchChatStatus,
  getProjects,
  getReadableErrorMessage,
  listStyleProfiles,
  seedDemoProject,
  type ChatStatusResponse,
  type StyleProfileSummary
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import type { ProjectSummary } from '@/types/workspace';
import { useToast } from '@/components/ui/toast';
import { useConfirmDanger } from '@/components/ui/confirm-dialog';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { ModelApiSettingsModal } from '@/components/settings/ModelApiSettingsPanel';
import { ExportModal } from '@/components/export/ExportModal';
import { ImportTxtWizardModal } from '@/components/home/ImportTxtWizardModal';

export const BOOKSHELF_SUBTITLE_COPY = '中文长篇 AI 共创工作台';
export const BOOKSHELF_PRIVACY_FOOTER_COPY =
  '数据保存在本机，支持随时导出 TXT / Markdown / Word 及设定集备份，或接入外部 MCP 客户端';
export const BOOKSHELF_ENV_GUIDE_TITLE_COPY = '配置模型 API Key 后即可开启 AI 共创';
export const BOOKSHELF_SEED_DEMO_BUTTON_COPY = '加载体验示例书';
export const BOOKSHELF_SEED_DEMO_HINT_COPY =
  '免配 API Key，立即体验去 AI 味体检、红绿 Diff 与 Word 导出';
export const BOOKSHELF_SEED_DEMO_TOAST_COPY =
  '已加载《雾港回声（体验版）》，现在可以直接体验体检与 Diff 精修';

export const BOOKSHELF_API_GUIDE_STEPS: ReadonlyArray<string> = [
  '1. 前往 DeepSeek、硅基流动或 OpenAI 开放平台注册并创建 API Key（也可使用本机 Ollama 免密运行）；',
  '2. 点击「立即配置 API」粘贴密钥并拉取模型；',
  '3. 密钥仅保存在你的本机电脑中，不会上传至任何第三方服务器。'
];

const DEV_DIAGNOSTIC_COMMANDS: ReadonlyArray<{ id: string; label: string; command: string }> = [
  {
    id: 'backend',
    label: '启动本地 API 服务',
    command: 'uv run uvicorn apps.api.writer_agent_api.main:app --host 127.0.0.1 --port 8000'
  },
  {
    id: 'agent-runtime',
    label: '安装对话引擎运行依赖（需 Node.js >= 24）',
    command: 'cd apps/dsh && npm install'
  }
];

const GENRE_PRESETS = ['都市悬疑', '玄幻修仙', '科幻末世', '历史权谋', '现实情感', '轻小说'];

export function BookshelfHome() {
  const router = useRouter();
  const { applyWorkspace, setProject, llmConfigVersion, openLlmSettingsModalTrigger } =
    useWorkspaceStore();
  const { show } = useToast();
  const confirmDanger = useConfirmDanger();

  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [exportTarget, setExportTarget] = useState<ProjectSummary | null>(null);
  const [importTxtOpen, setImportTxtOpen] = useState(false);

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [backendError, setBackendError] = useState(false);
  const [backendErrorMsg, setBackendErrorMsg] = useState('');
  const [status, setStatus] = useState<ChatStatusResponse | null>(null);
  const [checkingEnv, setCheckingEnv] = useState(false);
  const [styleProfiles, setStyleProfiles] = useState<StyleProfileSummary[]>([]);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [genre, setGenre] = useState('');
  const [storyCore, setStoryCore] = useState('');
  const [selectedStyleId, setSelectedStyleId] = useState('');
  const [creating, setCreating] = useState(false);
  const [seedingDemo, setSeedingDemo] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [keyGuideOpen, setKeyGuideOpen] = useState(false);
  const [devDiagOpen, setDevDiagOpen] = useState(false);
  const [copiedCmdId, setCopiedCmdId] = useState<string | null>(null);

  const setupBannerRef = useRef<HTMLDivElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const lastLlmTriggerRef = useRef(openLlmSettingsModalTrigger);

  useEffect(() => {
    if (openLlmSettingsModalTrigger > lastLlmTriggerRef.current) {
      lastLlmTriggerRef.current = openLlmSettingsModalTrigger;
      setApiModalOpen(true);
    }
  }, [openLlmSettingsModalTrigger]);

  const loadAll = useCallback(async () => {
    setCheckingEnv(true);
    try {
      const [projRes, statusRes, styleRes] = await Promise.allSettled([
        getProjects(),
        fetchChatStatus(),
        listStyleProfiles()
      ]);

      if (projRes.status === 'fulfilled') {
        setProjects(projRes.value);
        setBackendError(false);
        setBackendErrorMsg('');
        if (projRes.value.length === 0) {
          setCreateOpen(true);
        }
      } else {
        setBackendError(true);
        setBackendErrorMsg(getReadableErrorMessage(projRes.reason));
      }

      if (statusRes.status === 'fulfilled') {
        setStatus(statusRes.value);
      } else {
        setStatus(null);
      }

      if (styleRes.status === 'fulfilled') {
        setStyleProfiles(styleRes.value);
      }
    } finally {
      setLoadingProjects(false);
      setCheckingEnv(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll, llmConfigVersion]);

  const envReady = !backendError && Boolean(status?.configured && status?.dshReady);
  const showSetupBanner =
    backendError || (status !== null && (!status.configured || !status.dshReady));

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      show('请先输入书名', { type: 'warning' });
      nameInputRef.current?.focus();
      return;
    }
    if (creating || backendError) return;
    setCreating(true);
    try {
      const ws = await createProject({
        name: trimmedName,
        genre: genre.trim(),
        storyCore: storyCore.trim()
      });
      if (selectedStyleId) {
        try {
          await bindProjectStyle(ws.project.id, selectedStyleId);
        } catch {
          show('作品已创建，但绑定预设风格失败，可稍后在「风格包与语料库」重绑', {
            type: 'warning'
          });
        }
      }
      applyWorkspace(ws);
      show(`已创建《${ws.project.name}》`, { type: 'success' });
      router.push(`/projects/${ws.project.id}`);
    } catch (err) {
      show(getReadableErrorMessage(err), { type: 'error' });
    } finally {
      setCreating(false);
    }
  }

  async function handleDelete(p: ProjectSummary) {
    if (deletingId) return;
    const ok = await confirmDanger(
      `删除《${p.name}》？`,
      '这本书的所有资产、章节和聊天记录都会永久丢失，无法撤销。',
      '永久删除'
    );
    if (!ok) return;
    setDeletingId(p.id);
    try {
      await deleteProject(p.id);
      setProjects((prev) => {
        const next = prev.filter((item) => item.id !== p.id);
        if (next.length === 0) setCreateOpen(true);
        return next;
      });
      show(`已删除《${p.name}》`, { type: 'success' });
    } catch (err) {
      show(getReadableErrorMessage(err), { type: 'error' });
    } finally {
      setDeletingId(null);
    }
  }

  async function handleSeedDemo() {
    if (seedingDemo || backendError) return;
    setSeedingDemo(true);
    try {
      const ws = await seedDemoProject();
      emitLocalEvent('demo_project_seeded', {
        ok: true,
        existing_project_count: projects.length
      });
      applyWorkspace(ws);
      show(BOOKSHELF_SEED_DEMO_TOAST_COPY, { type: 'success' });
      router.push(`/projects/${ws.project.id}`);
    } catch (err) {
      emitLocalEvent('demo_project_seeded', {
        ok: false,
        existing_project_count: projects.length
      });
      show(getReadableErrorMessage(err), { type: 'error' });
    } finally {
      setSeedingDemo(false);
    }
  }

  async function handleCopyCommand(id: string, command: string) {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(command);
        setCopiedCmdId(id);
        setTimeout(() => setCopiedCmdId((prev) => (prev === id ? null : prev)), 1800);
      }
    } catch {
      show('复制失败，请手动选中命令复制', { type: 'warning' });
    }
  }

  function handleOpenProject(pid: string) {
    setProject(pid);
    router.push(`/projects/${pid}`);
  }

  function handleToggleCreate() {
    setCreateOpen((prev) => {
      const next = !prev;
      if (next) {
        window.setTimeout(() => nameInputRef.current?.focus(), 60);
      }
      return next;
    });
  }

  const showCreateCard = projects.length === 0 || createOpen;

  return (
    <div className="min-h-screen bg-paper text-ink">
      {/* 极简 56px 顶栏 */}
      <header className="sticky top-0 z-40 flex h-14 items-center justify-between gap-3 border-b border-border bg-paper/95 px-6 backdrop-blur-sm">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent text-sm font-bold tracking-tight text-white shadow-sm">
            W
          </div>
          <div className="min-w-0 leading-tight">
            <div className="text-[14px] font-semibold tracking-tight text-ink">WriterAgent</div>
            <div className="hidden text-[11px] text-ink-muted sm:block">
              {BOOKSHELF_SUBTITLE_COPY}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setApiModalOpen(true)}
            title="点击配置 API 与模型"
            className={[
              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium transition',
              envReady
                ? 'border-success-border bg-success-soft text-success hover:bg-success-soft/80'
                : backendError || showSetupBanner
                  ? 'border-danger-border bg-danger-soft text-danger-ink hover:bg-danger-soft/80'
                  : 'border-border bg-card text-ink-muted'
            ].join(' ')}
          >
            <span
              className={[
                'size-1.5 rounded-full',
                envReady ? 'bg-success' : showSetupBanner ? 'bg-danger' : 'bg-warn'
              ].join(' ')}
            />
            {envReady
              ? `${status?.model || 'deepseek-chat'} 已就绪`
              : showSetupBanner
                ? '待配置模型 API'
                : '正在检测服务…'}
          </button>

          <ThemeToggle />

          <button
            type="button"
            onClick={() => setApiModalOpen(true)}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-medium text-ink-secondary shadow-[0_1px_2px_rgba(28,25,23,0.03)] transition hover:bg-parchment hover:text-ink"
          >
            <KeyRound size={13} className="text-accent" />
            <span>模型与 API</span>
          </button>

          <Link
            href="/stats"
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-medium text-ink-secondary shadow-[0_1px_2px_rgba(28,25,23,0.03)] transition hover:bg-parchment hover:text-ink"
          >
            <BarChart3 size={13} className="text-accent" />
            <span>创作统计</span>
          </Link>

          <Link
            href="/import-board"
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-medium text-ink-secondary shadow-[0_1px_2px_rgba(28,25,23,0.03)] transition hover:bg-parchment hover:text-ink"
          >
            <Layers3 size={13} className="text-accent" />
            <span>风格包与语料库</span>
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-[960px] space-y-8 px-6 py-10">
        {/* 面向作者的自然中文环境引导卡（OPS C-77 / C-78：默认零工程黑话，开发者排查折叠） */}
        {showSetupBanner && (
          <div
            ref={setupBannerRef}
            className="space-y-3 rounded-2xl border border-warn-border bg-warn-soft p-5 shadow-[0_1px_3px_rgba(28,25,23,0.03)]"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <AlertTriangle size={17} className="mt-0.5 shrink-0 text-warn" />
                <div className="min-w-0">
                  <h2 className="text-[14px] font-semibold text-warn-ink">
                    {backendError
                      ? '暂无法连接本地写作服务'
                      : BOOKSHELF_ENV_GUIDE_TITLE_COPY}
                  </h2>
                  <p className="mt-1 text-[12.5px] leading-5 text-warn-ink/90">
                    {backendError
                      ? backendErrorMsg || '请先确认本地写作服务已启动，恢复后点击「重新检测」。'
                      : '配置好模型密钥即可开启 AI 续写、双引擎精修与主编审稿；未配置前也可用「加载体验示例书」与 0-Token 体检。'}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {!backendError && (
                  <button
                    type="button"
                    onClick={() => setApiModalOpen(true)}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-btn-primary px-3 py-1.5 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
                  >
                    <KeyRound size={12} />
                    立即配置 API
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setKeyGuideOpen((v) => !v)}
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-warn-border bg-card px-3 py-1.5 text-xs font-medium text-warn-ink transition hover:bg-sunken"
                >
                  <HelpCircle size={12} />
                  如何获取 API Key？
                  {keyGuideOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                </button>
                <button
                  type="button"
                  onClick={() => void loadAll()}
                  disabled={checkingEnv}
                  title={checkingEnv ? '正在重新检测本地服务…' : '重新检测服务与模型配置状态'}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-warn-border bg-card px-3 py-1.5 text-xs font-medium text-warn-ink transition hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RefreshCw size={12} className={checkingEnv ? 'animate-spin' : ''} />
                  重新检测
                </button>
              </div>
            </div>

            {keyGuideOpen && (
              <div className="space-y-1 rounded-xl border border-warn-border/70 bg-card/90 px-4 py-3 text-xs leading-5 text-ink-secondary">
                {BOOKSHELF_API_GUIDE_STEPS.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
            )}

            <div className="border-t border-warn-border/60 pt-2">
              <button
                type="button"
                onClick={() => setDevDiagOpen((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted transition hover:text-ink"
              >
                <span>环境排查详情（开发者）</span>
                {devDiagOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              </button>

              {devDiagOpen && (
                <div className="mt-2 space-y-2 rounded-xl border border-border bg-card p-3">
                  {DEV_DIAGNOSTIC_COMMANDS.map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-paper px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] text-ink-muted">{item.label}</div>
                        <code className="mt-0.5 block break-all font-mono text-[11px] text-ink">
                          {item.command}
                        </code>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopyCommand(item.id, item.command)}
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-border bg-card px-2.5 py-1 text-[11px] font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
                      >
                        {copiedCmdId === item.id ? <Check size={11} /> : <Copy size={11} />}
                        {copiedCmdId === item.id ? '已复制' : '复制'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 我的书架（有作品时优先展示） */}
        {!loadingProjects && projects.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-end justify-between gap-4">
              <div>
                <h1 className="text-[24px] font-semibold tracking-tight text-ink">我的书架</h1>
                <p className="mt-1 text-[13px] text-ink-muted">
                  {projects.length} 部作品 · 选择一部继续共创
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setImportTxtOpen(true)}
                  disabled={backendError}
                  title={backendError ? '本地后端服务未连接，请先启动后端服务' : '上传已有 .txt 旧稿并自动分卷分章开书'}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-border-strong bg-card px-3.5 py-2 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Upload size={13} className="text-accent" />
                  导入旧稿开书
                </button>
                <button
                  type="button"
                  onClick={handleToggleCreate}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-btn-primary px-3.5 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
                >
                  {createOpen ? <X size={13} /> : <Plus size={13} />}
                  {createOpen ? '收起新建' : '开一本新书'}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {projects.map((p) => (
                <article
                  key={p.id}
                  onClick={() => handleOpenProject(p.id)}
                  className="group flex cursor-pointer flex-col justify-between rounded-2xl border border-border bg-card p-5 shadow-[0_1px_3px_rgba(28,25,23,0.03)] transition hover:border-accent/45 hover:shadow-[0_6px_20px_rgba(28,25,23,0.06)]"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
                          <BookOpen size={15} />
                        </span>
                        <h3
                          className="truncate text-[16px] font-semibold text-ink"
                          title={`《${p.name}》`}
                        >
                          《{p.name}》
                        </h3>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setExportTarget(p);
                          }}
                          aria-label="导出整书"
                          title="导出整书或设定集（TXT / MD / Word）"
                          className="shrink-0 rounded-lg p-1.5 text-ink-muted transition hover:bg-accent-soft hover:text-accent"
                        >
                          <Download size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDelete(p);
                          }}
                          disabled={deletingId === p.id}
                          aria-label={`删除《${p.name}》`}
                          title={deletingId === p.id ? '正在删除…' : '删除小说'}
                          className="shrink-0 rounded-lg p-1.5 text-ink-muted opacity-100 transition hover:bg-danger-soft hover:text-danger focus-visible:opacity-100 disabled:cursor-not-allowed disabled:opacity-45 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100"
                        >
                          {deletingId === p.id ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : (
                            <Trash2 size={13} />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
                      <span className="rounded-full bg-parchment px-2.5 py-0.5 text-ink-secondary">
                        {p.genre || '未定题材'}
                      </span>
                      <span className="rounded-full border border-border bg-paper px-2.5 py-0.5 text-ink-muted">
                        {p.state || '筹备中'}
                      </span>
                    </div>

                    {p.storyCore ? (
                      <p className="mt-3 line-clamp-2 text-[13px] leading-6 text-ink-secondary">
                        {p.storyCore}
                      </p>
                    ) : (
                      <p className="mt-3 text-[12.5px] italic text-ink-muted">
                        还没有写故事核，进入后直接和 AI 搭档开聊即可。
                      </p>
                    )}
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-border pt-3 text-xs">
                    <span className="text-ink-muted">{p.updatedLabel || '最近更新'}</span>
                    <span className="inline-flex items-center gap-1 font-medium text-accent transition group-hover:translate-x-0.5">
                      进入写作
                      <ArrowRight size={13} />
                    </span>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        {/* 开一本新书 / 首次欢迎卡片 */}
        {!loadingProjects && showCreateCard && (
          <section className="rounded-3xl border border-border bg-card p-7 shadow-[0_4px_24px_rgba(28,25,23,0.04)] sm:p-8">
            <div className="mb-6">
              {projects.length === 0 ? (
                <>
                  <div className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1 text-[11px] font-medium text-accent">
                    <Sparkles size={12} />
                    欢迎使用 WriterAgent
                  </div>
                  <h1 className="mt-3 text-[28px] font-semibold tracking-tight text-ink">
                    开一本属于你的新书
                  </h1>
                  <p className="mt-1.5 text-[14px] leading-6 text-ink-muted">
                    只需起个书名就能起步——角色、大纲和世界观会在对话里自然生长，不再一打开就是冷冰冰的《未命名小说》。
                  </p>
                </>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[18px] font-semibold text-ink">开一本新书</h2>
                    <p className="mt-0.5 text-xs text-ink-muted">
                      填好书名与可选灵感，立即进入双栏共创工作台。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCreateOpen(false)}
                    aria-label="收起新建卡片"
                    className="rounded-lg p-1.5 text-ink-muted hover:bg-parchment hover:text-ink"
                  >
                    <X size={15} />
                  </button>
                </div>
              )}
            </div>

            <form onSubmit={handleCreate} className="space-y-5">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-ink-secondary">
                  书名 <span className="text-accent">*</span>
                </label>
                <input
                  ref={nameInputRef}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：雾港回声、赛博问道…"
                  className="w-full rounded-xl border border-border-strong bg-paper px-3.5 py-2.5 text-[14px] text-ink outline-none transition placeholder:text-ink-placeholder focus:border-accent/60 focus:bg-card"
                />
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-ink-secondary">题材（选填）</label>
                <div className="flex flex-wrap gap-1.5">
                  {GENRE_PRESETS.map((preset) => {
                    const active = genre === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setGenre(active ? '' : preset)}
                        className={[
                          'rounded-full border px-3 py-1 text-xs font-medium transition',
                          active
                            ? 'border-accent-border bg-accent-soft text-accent'
                            : 'border-border bg-paper text-ink-secondary hover:border-border-strong hover:text-ink'
                        ].join(' ')}
                      >
                        {preset}
                      </button>
                    );
                  })}
                </div>
                <input
                  value={genre}
                  onChange={(e) => setGenre(e.target.value)}
                  placeholder="或输入自定义题材，如：规则怪谈 · 无限流"
                  className="w-full rounded-xl border border-border-strong bg-paper px-3.5 py-2 text-[13px] text-ink outline-none transition placeholder:text-ink-placeholder focus:border-accent/60 focus:bg-card"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-ink-secondary">
                  一句话故事核 / 开篇灵感（选填）
                </label>
                <textarea
                  value={storyCore}
                  onChange={(e) => setStoryCore(e.target.value)}
                  rows={2}
                  placeholder="写下你想写的核心反差或主角困境，进入工作台后 AI 搭档可直接顺着这句话开聊…"
                  className="w-full resize-none rounded-xl border border-border-strong bg-paper px-3.5 py-2.5 text-[13px] leading-6 text-ink outline-none transition placeholder:text-ink-placeholder focus:border-accent/60 focus:bg-card"
                />
              </div>

              {styleProfiles.length > 0 && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-ink-secondary">
                    预设风格包（选填）
                  </label>
                  <select
                    value={selectedStyleId}
                    onChange={(e) => setSelectedStyleId(e.target.value)}
                    className="w-full rounded-xl border border-border-strong bg-paper px-3.5 py-2 text-[13px] text-ink outline-none transition focus:border-accent/60 focus:bg-card"
                  >
                    <option value="">暂不绑定风格包（可稍后在「风格包与语料库」设置）</option>
                    {styleProfiles.map((sp) => (
                      <option key={sp.id} value={sp.id}>
                        {sp.name}（均句 {sp.fingerprint.avgSentenceLen} 字 · {sp.exemplarCount}{' '}
                        段范例）
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                {projects.length === 0 ? (
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void handleSeedDemo()}
                      disabled={seedingDemo || backendError}
                      title={
                        backendError
                          ? '本地后端服务未连接，请先启动后端服务'
                          : BOOKSHELF_SEED_DEMO_HINT_COPY
                      }
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-accent-border bg-accent-soft px-3.5 py-2 text-xs font-medium text-accent transition hover:bg-accent-soft/80 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {seedingDemo ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <Sparkles size={13} />
                      )}
                      <span>{seedingDemo ? '正在准备体验示例书…' : BOOKSHELF_SEED_DEMO_BUTTON_COPY}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportTxtOpen(true)}
                      disabled={backendError}
                      title={
                        backendError
                          ? '本地后端服务未连接，请先启动后端服务'
                          : '上传已有 .txt 存稿自动分章开书'
                      }
                      className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-ink-secondary transition hover:text-accent hover:underline disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <Upload size={13} />
                      导入已有 .txt 存稿开书
                    </button>
                  </div>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2.5">
                  {projects.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setCreateOpen(false)}
                      className="rounded-xl border border-border bg-card px-4 py-2.5 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
                    >
                      取消
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={creating || backendError}
                    title={
                      backendError
                        ? '本地后端服务未连接，请先启动后端服务'
                        : creating
                          ? '正在创建新书…'
                          : '创建并进入工作台'
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-btn-primary px-5 py-2.5 text-xs font-medium text-btn-primary-fg shadow-sm transition hover:bg-btn-primary-hover disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {creating ? <Loader2 size={13} className="animate-spin" /> : null}
                    <span>创建并进入工作台</span>
                    <ArrowRight size={13} />
                  </button>
                </div>
              </div>
              {projects.length === 0 && (
                <p className="text-[11px] text-ink-muted">{BOOKSHELF_SEED_DEMO_HINT_COPY}</p>
              )}
            </form>
          </section>
        )}

        {/* 首次空书架三步工作流说明 */}
        {!loadingProjects && projects.length === 0 && (
          <section className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
            <WorkflowCard
              icon={Feather}
              step="01"
              title="渐进式对话开书"
              desc="不用先填表，聊清故事核与主角后自动落盘设定。"
            />
            <WorkflowCard
              icon={Sparkles}
              step="02"
              title="样章风格自动植入"
              desc="在「风格包与语料库」提取目标作品节奏指纹与微范例，写前自动注入。"
            />
            <WorkflowCard
              icon={ShieldCheck}
              step="03"
              title="写后 0-Token 扫描"
              desc="零成本秒检 AI 腔、风格漂移与防抄袭 N-gram，支持单段定点精修。"
            />
          </section>
        )}

        {loadingProjects && (
          <div className="flex items-center justify-center gap-2 py-20 text-sm text-ink-muted">
            <Loader2 size={16} className="animate-spin text-accent" />
            <span>正在加载书架…</span>
          </div>
        )}

        {!loadingProjects && !backendError && (
          <div className="flex items-center justify-center gap-1.5 text-[11px] text-ink-muted">
            <CheckCircle2 size={12} className="text-success" />
            <span>{BOOKSHELF_PRIVACY_FOOTER_COPY}</span>
          </div>
        )}
      </main>

      <ModelApiSettingsModal open={apiModalOpen} onClose={() => setApiModalOpen(false)} />

      <ExportModal
        open={Boolean(exportTarget)}
        projectId={exportTarget?.id ?? ''}
        projectName={exportTarget?.name ?? ''}
        onClose={() => setExportTarget(null)}
      />

      <ImportTxtWizardModal open={importTxtOpen} onClose={() => setImportTxtOpen(false)} />
    </div>
  );
}

function WorkflowCard({
  icon: Icon,
  step,
  title,
  desc
}: {
  icon: typeof Feather;
  step: string;
  title: string;
  desc: string;
}) {
  return (
    <div className="rounded-2xl border border-border bg-card/80 p-4">
      <div className="flex items-center justify-between">
        <span className="grid size-7 place-items-center rounded-lg bg-accent-soft text-accent">
          <Icon size={14} />
        </span>
        <span className="font-mono text-[11px] text-ink-muted">{step}</span>
      </div>
      <div className="mt-3 text-[13.5px] font-semibold text-ink">{title}</div>
      <p className="mt-1 text-[12px] leading-5 text-ink-muted">{desc}</p>
    </div>
  );
}
