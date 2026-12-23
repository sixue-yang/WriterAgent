'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import {
  Bookmark,
  ClipboardCheck,
  FileText,
  History,
  Lightbulb,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  ScanSearch,
  Send,
  Sparkles,
  WandSparkles,
  X
} from 'lucide-react';
import {
  createChapter,
  getChapterSummary,
  knowledgeQuery,
  listForeshadowing,
  runDiagnoseWorkflow,
  runFusionRevision,
  saveChapterContent,
  scanChapterDeAi,
  summarizeChapter,
  verifyChapter,
  type ChapterSummary as ChapterSummaryDTO,
  type ConsistencyIssue,
  type DeAiScanResult,
  type DiagnoseResponse,
  type ForeshadowingTracking,
  type MaterialSearchResponse
} from '@/lib/api/writer-agent-api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useToast } from '@/components/ui/toast';
import type { ChapterSummary, RevisionRecordSummary } from '@/types/workspace';

type ChapterStatus = ChapterSummary['status'];

const chapterStatusOptions: Array<{ value: ChapterStatus; label: string }> = [
  { value: 'draft', label: '草稿' },
  { value: 'reviewing', label: '审阅中' },
  { value: 'revised', label: '已修订' },
  { value: 'locked', label: '已锁定' }
];

function textToHtml(text: string) {
  return (text || '')
    .split(/\n{2,}/)
    .map((paragraph) => '<p>' + paragraph.trim() + '</p>')
    .join('');
}

function htmlToText(html: string) {
  if (typeof window === 'undefined') return html;
  const element = document.createElement('div');
  element.innerHTML = html;
  return (element.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim();
}

function getSelectionText() {
  if (typeof window === 'undefined') return '';
  return window.getSelection()?.toString().trim() ?? '';
}

function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffMs = Date.now() - date.getTime();
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return '刚刚';
  const min = Math.floor(sec / 60);
  if (min < 60) return min + ' 分钟前';
  const hour = Math.floor(min / 60);
  if (hour < 24) return hour + ' 小时前';
  const day = Math.floor(hour / 24);
  if (day < 30) return day + ' 天前';
  return date.toISOString().slice(0, 16).replace('T', ' ');
}

/** 暖白居中纸面编辑器：去除常驻 340px 侧栏，所有辅助工具改为按需滑出抽屉。 */
export function ChapterEditorClient() {
  const { context, workspace, applyWorkspace, setActivePanel, setChapter, setSelection, clearSelection, hydrateWorkspace, sendPromptToAgent } = useWorkspaceStore();
  const { show: showToast } = useToast();
  const [revisionPreview, setRevisionPreview] = useState('');
  const [fusion, setFusion] = useState<MaterialSearchResponse | null>(null);
  const [, setDiagnosis] = useState<DiagnoseResponse | null>(null);
  const [deAiScan, setDeAiScan] = useState<DeAiScanResult | null>(null);
  const [scanningDeAi, setScanningDeAi] = useState(false);
  const activeChapter = workspace?.activeChapter ?? workspace?.chapters.find((chapter) => chapter.id === context.chapterId);
  const chapterContent = activeChapter?.content ?? '';

  const [isBusy, setIsBusy] = useState(false);
  const [saveState, setSaveState] = useState('就绪');
  const [wordCount, setWordCount] = useState(0);
  const [chapterStatus, setChapterStatus] = useState<ChapterStatus>(activeChapter?.status ?? 'draft');

  // 标题内联编辑
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(activeChapter?.title ?? '');
  const titleInputRef = useRef<HTMLInputElement>(null);

  // 右侧滑出抽屉
  const [isToolsDrawerOpen, setIsToolsDrawerOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [expandedRevisionId, setExpandedRevisionId] = useState<string | null>(null);

  const [isSummaryOpen, setIsSummaryOpen] = useState(false);
  const [summaryData, setSummaryData] = useState<ChapterSummaryDTO | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryGenerating, setSummaryGenerating] = useState(false);

  const [isConsistencyOpen, setIsConsistencyOpen] = useState(false);
  const [consistencyTab, setConsistencyTab] = useState<'issues' | 'qa'>('issues');
  const [consistencyIssues, setConsistencyIssues] = useState<ConsistencyIssue[] | null>(null);
  const [consistencyLoading, setConsistencyLoading] = useState(false);
  const [qaQuestion, setQaQuestion] = useState('');
  const [qaAnswer, setQaAnswer] = useState('');
  const [qaLoading, setQaLoading] = useState(false);

  const [isForeshadowingOpen, setIsForeshadowingOpen] = useState(false);
  const [foreshadowingData, setForeshadowingData] = useState<ForeshadowingTracking | null>(null);
  const [foreshadowingLoading, setForeshadowingLoading] = useState(false);

  const editor = useEditor({
    extensions: [
      StarterKit,
      Placeholder.configure({ placeholder: '在这里落笔写正文。选中任意段落，会自动浮现精修、诊断与去 AI 味操作条…' })
    ],
    content: textToHtml(chapterContent),
    editorProps: {
      attributes: {
        class: 'min-h-[calc(100vh-240px)] outline-none'
      }
    },
    immediatelyRender: false,
    onUpdate: ({ editor: instance }) => {
      setWordCount(instance.getText().length);
    },
    onSelectionUpdate: () => {
      const selectedText = getSelectionText();
      if (selectedText) setSelection(selectedText, ['selection-current']);
    }
  });

  useEffect(() => {
    setActivePanel('editor');
    if (!workspace) void hydrateWorkspace(context.projectId);
  }, [context.projectId, hydrateWorkspace, setActivePanel, workspace]);

  useEffect(() => {
    if (!editor || !chapterContent) return;
    const current = htmlToText(editor.getHTML());
    if (current !== chapterContent) {
      editor.commands.setContent(textToHtml(chapterContent), false);
      setWordCount(editor.getText().length);
    }
  }, [chapterContent, editor]);

  useEffect(() => {
    if (activeChapter?.status) setChapterStatus(activeChapter.status);
    if (editor) setWordCount(editor.getText().length);
    else setWordCount((chapterContent ?? '').length);
    setConsistencyIssues(null);
    setQaQuestion('');
    setQaAnswer('');
    setForeshadowingData(null);
    setConsistencyLoading(false);
    setQaLoading(false);
    setForeshadowingLoading(false);
    setDeAiScan(null);
  }, [activeChapter?.id, activeChapter?.status, editor, chapterContent]);

  useEffect(() => {
    if (!isEditingTitle && activeChapter?.title) setTitleDraft(activeChapter.title);
  }, [activeChapter?.title, isEditingTitle]);

  useEffect(() => {
    if (isEditingTitle) titleInputRef.current?.focus();
  }, [isEditingTitle]);

  const chapterRevisions = useMemo<RevisionRecordSummary[]>(() => {
    if (!workspace?.revisions || !activeChapter?.id) return [];
    return workspace.revisions
      .filter((revision) => revision.chapterId === activeChapter.id)
      .slice()
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  }, [workspace?.revisions, activeChapter?.id]);

  async function commitTitleEdit() {
    if (!activeChapter) return;
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === activeChapter.title) {
      setTitleDraft(activeChapter.title ?? '');
      setIsEditingTitle(false);
      return;
    }
    setIsBusy(true);
    setSaveState('保存中…');
    try {
      await saveChapterContent(context.projectId, activeChapter.id, { title: trimmed });
      await hydrateWorkspace(context.projectId);
      setSaveState('已保存');
      showToast('章节标题已更新', { type: 'success' });
    } catch (error) {
      setTitleDraft(activeChapter.title ?? '');
      setSaveState('保存失败');
      showToast('标题保存失败：' + (error instanceof Error ? error.message : String(error)), { type: 'error' });
    } finally {
      setIsEditingTitle(false);
      setIsBusy(false);
    }
  }

  function restoreRevision(revisedText: string) {
    if (!editor || !revisedText) return;
    editor.commands.setContent(textToHtml(revisedText), false);
    setWordCount(editor.getText().length);
    showToast('已填入历史版本，确认后请点「保存」', { type: 'info' });
    setIsHistoryOpen(false);
    setExpandedRevisionId(null);
  }

  async function loadSummary(chapterId: string) {
    if (!context.projectId) return;
    setSummaryLoading(true);
    try {
      const data = await getChapterSummary(context.projectId, chapterId);
      setSummaryData(data);
    } catch (error) {
      showToast('加载摘要失败：' + (error instanceof Error ? error.message : String(error)), { type: 'error' });
      setSummaryData(null);
    } finally {
      setSummaryLoading(false);
    }
  }

  async function regenerateSummary() {
    if (!activeChapter || !context.projectId) return;
    setSummaryGenerating(true);
    try {
      const data = await summarizeChapter(context.projectId, activeChapter.id);
      setSummaryData(data);
      showToast('章节摘要已生成', { type: 'success' });
    } catch (error) {
      showToast('生成摘要失败：' + (error instanceof Error ? error.message : String(error)), { type: 'error' });
    } finally {
      setSummaryGenerating(false);
    }
  }

  async function runConsistencyCheck() {
    if (!activeChapter) return;
    setConsistencyLoading(true);
    try {
      const result = await verifyChapter(context.projectId, activeChapter.id);
      setConsistencyIssues(result.issues);
    } catch (error) {
      showToast('一致性检查失败：' + (error instanceof Error ? error.message : String(error)), { type: 'error' });
    } finally {
      setConsistencyLoading(false);
    }
  }

  async function submitKnowledgeQuery() {
    const trimmed = qaQuestion.trim();
    if (!trimmed) return;
    setQaLoading(true);
    setQaAnswer('');
    try {
      const result = await knowledgeQuery(context.projectId, trimmed);
      setQaAnswer(result.answer);
    } catch (error) {
      showToast('知识问答失败：' + (error instanceof Error ? error.message : String(error)), { type: 'error' });
    } finally {
      setQaLoading(false);
    }
  }

  async function loadForeshadowing() {
    setForeshadowingLoading(true);
    try {
      const data = await listForeshadowing(context.projectId);
      setForeshadowingData(data);
    } catch (error) {
      showToast('加载伏笔追踪失败：' + (error instanceof Error ? error.message : String(error)), { type: 'error' });
      setForeshadowingData(null);
    } finally {
      setForeshadowingLoading(false);
    }
  }

  const selectedText = context.selectedText ?? '';
  const sourceForAction = selectedText || (editor ? editor.getText() : chapterContent);

  async function persistChapter() {
    if (!editor || !activeChapter) return;
    setIsBusy(true);
    setSaveState('保存中…');
    try {
      const content = editor.getText() ?? htmlToText(editor.getHTML());
      await saveChapterContent(context.projectId, activeChapter.id, { content, status: chapterStatus });
      await hydrateWorkspace(context.projectId);
      setSaveState('已保存');
      showToast('正文已保存', { type: 'success' });
    } catch (error) {
      setSaveState('保存失败');
      showToast('保存失败：' + (error instanceof Error ? error.message : String(error)), { type: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  async function runDeAiScan() {
    const raw = (editor ? editor.getText() : chapterContent).trim();
    if (!raw) {
      showToast('当前章节暂无可检测的正文内容', { type: 'warning' });
      return;
    }
    setScanningDeAi(true);
    try {
      const report = await scanChapterDeAi({
        projectId: context.projectId,
        chapterId: activeChapter?.id,
        text: raw
      });
      setDeAiScan(report);
    } catch (error) {
      showToast('体检失败：' + (error instanceof Error ? error.message : String(error)), { type: 'error' });
    } finally {
      setScanningDeAi(false);
    }
  }

  async function runDiagnose() {
    if (!sourceForAction) return null;
    setIsToolsDrawerOpen(true);
    setIsBusy(true);
    setRevisionPreview('正在诊断段落问题…');
    try {
      const result = await runDiagnoseWorkflow(sourceForAction, context.selectedParagraphIds, '降低AI味，增强冲击', context);
      applyWorkspace(result.workspace);
      setDiagnosis(result.diagnosis);
      const first = result.diagnosis.paragraphs[0];
      setRevisionPreview([
        '诊断结果：' + first.problems.join('、'),
        '素材需求：' + first.needCategories.join('、'),
        '检索关键词：' + first.materialQuery,
        '修订目标：' + first.rewriteGoal
      ].join('\n'));
      return result.diagnosis;
    } catch (error) {
      setRevisionPreview('诊断失败：' + (error instanceof Error ? error.message : String(error)));
      return null;
    } finally {
      setIsBusy(false);
    }
  }

  async function runFusion() {
    if (!sourceForAction) return;
    setIsToolsDrawerOpen(true);
    setIsBusy(true);
    setRevisionPreview('正在执行：诊断 → 素材检索 → 融合修订…');
    try {
      const result = await runFusionRevision(
        sourceForAction,
        context.selectedParagraphIds,
        '降低AI味，融合素材修订，让文字更有吸引力',
        context.activeMaterialLibraryIds,
        context
      );
      applyWorkspace(result.workspace);
      setDiagnosis(result.diagnosis);
      setFusion(result.materialResult);
      setRevisionPreview([
        '修订结果：',
        result.revision.revisedText,
        '',
        '改动说明：',
        ...result.revision.changeSummary.map((item) => '· ' + item),
        '',
        '参考素材：' + result.materialResult.hits.length + ' 条',
        ...result.materialResult.fusionHints.slice(0, 4).map((item) => '· ' + item)
      ].join('\n'));
    } catch (error) {
      setRevisionPreview('融合修订失败：' + (error instanceof Error ? error.message : String(error)));
    } finally {
      setIsBusy(false);
    }
  }

  async function handleQuickCreateFirstChapter() {
    if (!context.projectId || isBusy) return;
    setIsBusy(true);
    try {
      const nextOrder = (workspace?.chapters ?? []).reduce((m, c) => Math.max(m, c.chapterOrder), 0) + 1;
      const ch = await createChapter(context.projectId, { title: `第${nextOrder}章`, chapterOrder: nextOrder });
      await hydrateWorkspace(context.projectId);
      setChapter(ch.id);
      showToast(`已创建「${ch.title}」`, { type: 'success' });
    } catch (error) {
      showToast('新建章节失败：' + (error instanceof Error ? error.message : String(error)), { type: 'error' });
    } finally {
      setIsBusy(false);
    }
  }

  if (!activeChapter) {
    return (
      <div className="grid min-h-full place-items-center bg-[#FBF9F5] p-6">
        <div className="w-full max-w-md rounded-3xl border border-[#E8E3D9] bg-white p-8 text-center shadow-[0_4px_20px_rgba(28,25,23,0.04)]">
          <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-[#FAF0EA] text-[#C25934]">
            <FileText size={22} />
          </span>
          <h2 className="mt-4 text-[18px] font-semibold text-[#1C1917]">还没有打开的章节</h2>
          <p className="mt-2 text-[13px] leading-6 text-[#78716C]">
            新建第一章开始落笔，或直接让左侧 AI 搭档试写开篇一场戏。
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleQuickCreateFirstChapter()}
              disabled={isBusy || !context.projectId}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-medium text-white transition hover:bg-[#292524] disabled:opacity-40"
            >
              {isBusy ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
              新建第 1 章
            </button>
            <button
              type="button"
              onClick={() => sendPromptToAgent('基于现有设定，先试写一段约 600 字的开篇冲突场景让我看看文风和节奏，确认对味了再正式存章。', true)}
              disabled={!context.projectId}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#EED2C3] bg-[#FAF0EA] px-4 py-2 text-xs font-medium text-[#C25934] transition hover:bg-[#F4E1D6] disabled:opacity-40"
            >
              <Sparkles size={13} />
              让 AI 试写开篇一场戏
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full bg-[#FBF9F5]">
      <div className="mx-auto w-full max-w-[780px] px-6 py-6">
        {/* 顶部标题 + 紧凑工具行 */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            {isEditingTitle ? (
              <input
                ref={titleInputRef}
                value={titleDraft}
                onChange={(event) => setTitleDraft(event.target.value)}
                onBlur={commitTitleEdit}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void commitTitleEdit();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    if (activeChapter?.title) setTitleDraft(activeChapter.title);
                    setIsEditingTitle(false);
                  }
                }}
                disabled={!activeChapter || isBusy}
                placeholder="输入章节标题"
                className="w-full rounded-lg border border-[#EED2C3] bg-white px-2.5 py-1 text-[22px] font-semibold text-[#1C1917] outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (!activeChapter) return;
                  setTitleDraft(activeChapter.title ?? '');
                  setIsEditingTitle(true);
                }}
                disabled={!activeChapter}
                title={activeChapter ? '点击编辑标题' : '暂无章节'}
                className="block max-w-full truncate rounded-lg px-1 py-0.5 text-left text-[22px] font-semibold tracking-tight text-[#1C1917] transition hover:bg-[#F4F1EA] disabled:cursor-default disabled:hover:bg-transparent"
              >
                {activeChapter?.title ?? '暂无选中章节'}
              </button>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <span className="px-2 text-[12px] text-[#8C857B]">{wordCount} 字</span>
            <select
              value={chapterStatus}
              onChange={(event) => setChapterStatus(event.target.value as ChapterStatus)}
              disabled={!activeChapter}
              className="rounded-lg border border-[#E8E3D9] bg-white px-2 py-1 text-[11px] font-medium text-[#57534E] outline-none hover:border-[#D6CFC2]"
            >
              {chapterStatusOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={persistChapter}
              disabled={!editor || !activeChapter || isBusy}
              className="inline-flex items-center gap-1 rounded-lg bg-[#1C1917] px-3 py-1 text-xs font-medium text-white transition hover:bg-[#292524] disabled:opacity-35"
            >
              {isBusy ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
              {saveState === '保存中…' ? '保存中' : '保存'}
            </button>
          </div>
        </div>

        {/* 轻巧辅助动作栏 */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[#E8E3D9] pb-3">
          <div className="flex flex-wrap items-center gap-1">
            <ToolPill icon={FileText} label="摘要" disabled={!activeChapter} onClick={() => { if (!activeChapter) return; setIsSummaryOpen(true); void loadSummary(activeChapter.id); }} />
            <ToolPill icon={History} label="历史" disabled={!activeChapter} onClick={() => { setExpandedRevisionId(null); setIsHistoryOpen(true); }} />
            <ToolPill icon={ScanSearch} label="一致性" disabled={!activeChapter} onClick={() => { if (!activeChapter) return; setIsConsistencyOpen(true); setConsistencyTab('issues'); if (consistencyIssues === null) void runConsistencyCheck(); }} />
            <ToolPill icon={Bookmark} label="伏笔" disabled={!activeChapter} onClick={() => { setIsForeshadowingOpen(true); if (foreshadowingData === null) void loadForeshadowing(); }} />
            <ToolPill icon={ClipboardCheck} label="诊断融合" disabled={!activeChapter} onClick={() => setIsToolsDrawerOpen(true)} />
          </div>

          {activeChapter && !selectedText && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => sendPromptToAgent(`请读取《${activeChapter.title}》(chapter_id=${activeChapter.id})正文，提取摘要、伏笔与角色状态变化并调用 sync_chapter_memory 落库。`, true)}
                className="rounded-lg px-2 py-1 text-[11px] font-medium text-[#57534E] transition hover:bg-[#EFECE5] hover:text-[#1C1917]"
              >
                同步记忆
              </button>
              <button
                type="button"
                onClick={() => sendPromptToAgent(`请读取《${activeChapter.title}》(chapter_id=${activeChapter.id})并装配写前上下文，帮我沿当前剧情继续往下写或扩写本章草稿，写完同步记忆。`, true)}
                className="inline-flex items-center gap-1 rounded-lg bg-[#FAF0EA] px-2.5 py-1 text-[11px] font-medium text-[#C25934] transition hover:bg-[#F3DFD3]"
              >
                <Sparkles size={11} />续写本章
              </button>
            </div>
          )}
        </div>

        {/* 划词上下文浮条：仅选中文本时柔和出现 */}
        {selectedText && activeChapter && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-[#EED2C3] bg-[#FAF0EA] px-3.5 py-2 text-xs">
            <span className="font-medium text-[#9A3412]">已选 {selectedText.length} 字</span>
            <button
              type="button"
              onClick={() => sendPromptToAgent(`请针对我在《${activeChapter.title}》选中的这段内容做结构与节奏精修，保留原有伏笔与人物性格：\n\n${selectedText}`, true)}
              className="inline-flex items-center gap-1 rounded-lg bg-[#1C1917] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#292524]"
            >
              <WandSparkles size={11} />搭档精修
            </button>
            <button
              type="button"
              onClick={() => sendPromptToAgent(`请读取去AI味规范并检索素材库，帮我把《${activeChapter.title}》里选中的这段文字去AI味润色并保存修订记录：\n\n${selectedText}`, true)}
              className="rounded-lg border border-[#EED2C3] bg-white px-2.5 py-1 text-[11px] font-medium text-[#C25934] hover:bg-[#FFFCFA]"
            >
              去 AI 味
            </button>
            <button
              type="button"
              onClick={() => void runDiagnose()}
              disabled={isBusy}
              className="rounded-lg border border-[#E8E3D9] bg-white px-2.5 py-1 text-[11px] text-[#57534E] hover:text-[#1C1917] disabled:opacity-40"
            >
              诊断
            </button>
            <button
              type="button"
              onClick={() => void runFusion()}
              disabled={isBusy}
              className="rounded-lg border border-[#E8E3D9] bg-white px-2.5 py-1 text-[11px] text-[#57534E] hover:text-[#1C1917] disabled:opacity-40"
            >
              一键融合
            </button>
            <button
              type="button"
              onClick={clearSelection}
              className="ml-auto rounded p-1 text-[#9A3412]/70 hover:bg-white/60 hover:text-[#7C2D12]"
              title="取消选区"
            >
              <X size={12} />
            </button>
          </div>
        )}

        {/* 沉浸式纯白纸面正文编辑器 */}
        <article className="rounded-2xl border border-[#EAE5DC] bg-white px-8 py-8 shadow-[0_1px_4px_rgba(28,25,23,0.03)] sm:px-12 sm:py-10">
          <EditorContent editor={editor} />
        </article>
      </div>

      {/* 诊断与融合修订抽屉（含 0-Token 风格与 AI 味体检） */}
      {isToolsDrawerOpen && (
        <DrawerShell title="体检与素材融合" subtitle="De-AI & Style Scan" onClose={() => setIsToolsDrawerOpen(false)}>
          <div className="space-y-4">
            {/* 0-Token 工程体检区 */}
            <section className="rounded-2xl border border-[#E8E3D9] bg-[#FBF9F5] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[13px] font-semibold text-[#1C1917]">0-Token 风格与 AI 味体检</div>
                  <div className="text-[11px] text-[#8C857B]">毫秒级本地扫描 · 查套话、节奏偏差与 10 字防抄袭重叠</div>
                </div>
                <button
                  type="button"
                  onClick={() => void runDeAiScan()}
                  disabled={scanningDeAi || !activeChapter}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#1C1917] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#292524] disabled:opacity-40"
                >
                  {scanningDeAi ? <Loader2 size={12} className="animate-spin" /> : <ScanSearch size={12} />}
                  立即体检
                </button>
              </div>

              {deAiScan && (
                <div className="space-y-3 pt-1">
                  <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-xl border border-[#E8E3D9] bg-white p-2.5 text-center">
                      <div className="text-[10px] text-[#8C857B]">去 AI 味得分</div>
                      <div className={['mt-0.5 text-lg font-semibold', deAiScan.deAiScore >= 80 ? 'text-[#2F7D57]' : deAiScan.deAiScore >= 60 ? 'text-[#B45309]' : 'text-[#C0394D]'].join(' ')}>
                        {deAiScan.deAiScore}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#E8E3D9] bg-white p-2.5 text-center">
                      <div className="text-[10px] text-[#8C857B]">风格贴合度</div>
                      <div className="mt-0.5 text-lg font-semibold text-[#1C1917]">
                        {deAiScan.styleMatchScore !== null ? deAiScan.styleMatchScore : '未绑定'}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#E8E3D9] bg-white p-2.5 text-center">
                      <div className="text-[10px] text-[#8C857B]">防抄袭护栏</div>
                      <div className={['mt-0.5 text-xs font-semibold pt-1.5', deAiScan.plagiarismRisk === 'high' ? 'text-[#C0394D]' : deAiScan.plagiarismRisk === 'low' ? 'text-[#B45309]' : 'text-[#2F7D57]'].join(' ')}>
                        {deAiScan.plagiarismRisk === 'high' ? '高重叠' : deAiScan.plagiarismRisk === 'low' ? '有重叠' : '安全'}
                      </div>
                    </div>
                  </div>

                  {deAiScan.boundProfileName && (
                    <div className="text-[11px] text-[#57534E]">
                      对照风格包：<span className="font-medium text-[#C25934]">{deAiScan.boundProfileName}</span>
                    </div>
                  )}

                  {deAiScan.aiHits.length > 0 && (
                    <div className="rounded-xl border border-[#EED9A8] bg-[#FEFBF3] p-3 text-xs">
                      <div className="mb-1.5 font-semibold text-[#92400E]">命中的高频 AI 套话</div>
                      <div className="flex flex-wrap gap-1.5">
                        {deAiScan.aiHits.slice(0, 8).map((h) => (
                          <span key={h.pattern} className="rounded-full border border-[#EFE3C4] bg-white px-2 py-0.5 text-[11px] text-[#78350F]">
                            {h.pattern} ×{h.count}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {deAiScan.styleDeviations.length > 0 && (
                    <div className="rounded-xl border border-[#E8E3D9] bg-white p-3 text-xs space-y-1.5">
                      <div className="font-semibold text-[#1C1917]">风格节奏偏差</div>
                      {deAiScan.styleDeviations.map((d) => (
                        <div key={d.metric} className="text-[11.5px] leading-5 text-[#57534E]">
                          <span className="font-medium text-[#1C1917]">{d.metric}</span>：草稿 {d.draft}（目标 {d.target}）· {d.advice}
                        </div>
                      ))}
                    </div>
                  )}

                  {deAiScan.hotspotParagraphs.length > 0 ? (
                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-[#1C1917]">建议微创重写的段落（{deAiScan.hotspotParagraphs.length}）</div>
                      {deAiScan.hotspotParagraphs.map((hp) => (
                        <div key={hp.index} className="rounded-xl border border-[#EED2C3] bg-white p-3 text-xs space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-[#9A3412]">第 {hp.index} 段</span>
                            <button
                              type="button"
                              onClick={() => {
                                setIsToolsDrawerOpen(false);
                                sendPromptToAgent(
                                  `请只针对《${activeChapter?.title ?? '当前章节'}》第 ${hp.index} 段做微创去 AI 味重写（保留其他段落一字不动）。\n\n问题诊断：${hp.reasons.join('；')}\n\n原段内容：\n${hp.text}\n\n要求：贴合本书绑定风格包的节奏，去掉套话，用具体动作/感官/对白替代直白情绪说明，禁止照抄参考范例原句。`,
                                  true
                                );
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#FAF0EA] px-2.5 py-1 text-[11px] font-medium text-[#C25934] transition hover:bg-[#F3DFD3]"
                            >
                              <WandSparkles size={10} />让搭档微创重写此段
                            </button>
                          </div>
                          <p className="line-clamp-3 leading-5 text-[#44403C]">{hp.preview}</p>
                          <div className="flex flex-wrap gap-1">
                            {hp.reasons.map((r) => (
                              <span key={r} className="rounded bg-[#F4F1EA] px-1.5 py-0.5 text-[10px] text-[#57534E]">{r}</span>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-[#CBEAD9] bg-[#ECF7F1] p-3 text-xs text-[#1E5B3E]">
                      本章未检出明显 AI 套话、升华收尾或范例重叠，质感很好！
                    </div>
                  )}
                </div>
              )}
            </section>

            <div className="border-t border-[#E8E3D9] pt-4 space-y-3">
              <div className="text-[12px] font-semibold text-[#57534E]">
                {selectedText ? `选区分析（${selectedText.length} 字）` : '整章深度诊断与素材融合'}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void runDiagnose()}
                  disabled={!sourceForAction || isBusy}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#DDD6C9] bg-white px-3 py-2 text-xs font-medium text-[#1C1917] transition hover:bg-[#F7F5F0] disabled:opacity-40"
                >
                  <ClipboardCheck size={14} />诊断问题
                </button>
                <button
                  type="button"
                  onClick={() => void runFusion()}
                  disabled={!sourceForAction || isBusy}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1C1917] px-3 py-2 text-xs font-medium text-white transition hover:bg-[#292524] disabled:opacity-40"
                >
                  <WandSparkles size={14} />一键融合
                </button>
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-[#57534E]">
                <span>诊断 / 修订结果</span>
                <span className="text-[11px] font-normal text-[#8C857B]">{fusion ? `${fusion.hits.length} 条参考素材` : '未检索'}</span>
              </div>
              <pre className="min-h-48 whitespace-pre-wrap rounded-xl border border-[#E8E3D9] bg-[#FBF9F5] p-3.5 text-[13px] leading-6 text-[#1C1917]">
                {revisionPreview || '点击上方「诊断问题」或「一键融合」即可查看结果。'}
              </pre>
            </div>

            <div>
              <div className="mb-2 text-xs font-medium text-[#57534E]">最近修订</div>
              <div className="space-y-2">
                {(workspace?.revisions ?? []).slice(0, 3).map((revision) => (
                  <div key={revision.id} className="rounded-xl border border-[#E8E3D9] bg-[#FBF9F5] p-3 text-xs leading-5 text-[#57534E]">
                    <div className="font-mono text-[10px] text-[#C25934]">{revision.id}</div>
                    <p className="mt-1 line-clamp-3 text-[#1C1917]">{revision.revisedText}</p>
                  </div>
                ))}
                {!workspace?.revisions?.length && (
                  <div className="rounded-xl border border-dashed border-[#DDD6C9] p-3 text-xs text-[#8C857B]">暂无修订版本。</div>
                )}
              </div>
            </div>
          </div>
        </DrawerShell>
      )}

      {/* 历史版本抽屉 */}
      {isHistoryOpen && (
        <DrawerShell title="历史版本" subtitle="Revision History" onClose={() => setIsHistoryOpen(false)}>
          {chapterRevisions.length === 0 ? (
            <DrawerEmpty icon={<History size={28} className="text-[#C7BFAF]" />} text="该章节暂无修订记录" sub="执行融合或让搭档润色后会自动记录" />
          ) : (
            <ul className="space-y-2.5">
              {chapterRevisions.map((revision) => {
                const expanded = expandedRevisionId === revision.id;
                return (
                  <li key={revision.id} className="rounded-xl border border-[#E8E3D9] bg-white">
                    <button
                      type="button"
                      onClick={() => setExpandedRevisionId(expanded ? null : revision.id)}
                      className="flex w-full items-start gap-3 px-4 py-3 text-left"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-[11px] text-[#8C857B]">
                          <span>{formatRelativeTime(revision.createdAt)}</span>
                          <span>·</span>
                          <span className="truncate font-mono text-[#C25934]">{revision.id}</span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[13px] leading-5 text-[#1C1917]">
                          {revision.changeSummary.length > 0 ? revision.changeSummary.join('；') : '（无改动说明）'}
                        </p>
                      </div>
                      <span className="mt-0.5 shrink-0 text-xs font-medium text-[#C25934]">{expanded ? '收起' : '展开'}</span>
                    </button>
                    {expanded && (
                      <div className="border-t border-[#E8E3D9] bg-[#FBF9F5] px-4 py-3">
                        {revision.riskWarnings.length > 0 && (
                          <div className="mb-2 rounded-lg border border-[#EED9A8] bg-[#FEFBF3] px-3 py-2 text-xs text-[#92400E]">
                            风险提示：{revision.riskWarnings.join('；')}
                          </div>
                        )}
                        <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg border border-[#E8E3D9] bg-white p-3 text-xs leading-6 text-[#1C1917]">
                          {revision.revisedText}
                        </pre>
                        <button
                          type="button"
                          onClick={() => restoreRevision(revision.revisedText)}
                          className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[#1C1917] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#292524]"
                        >
                          <WandSparkles size={12} />恢复此版本
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </DrawerShell>
      )}

      {/* 章节摘要抽屉 */}
      {isSummaryOpen && (
        <DrawerShell
          title="章节摘要"
          subtitle="Chapter Summary"
          onClose={() => setIsSummaryOpen(false)}
          headerExtra={
            summaryData ? (
              <button
                type="button"
                onClick={regenerateSummary}
                disabled={summaryGenerating}
                className="inline-flex items-center gap-1 rounded-lg border border-[#EED2C3] bg-[#FAF0EA] px-2.5 py-1 text-xs font-medium text-[#C25934] hover:bg-[#F4E1D6] disabled:opacity-40"
              >
                {summaryGenerating ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                重新生成
              </button>
            ) : null
          }
        >
          {summaryLoading ? (
            <DrawerLoading text="正在加载摘要…" />
          ) : summaryData ? (
            <div className="space-y-4">
              <section>
                <div className="mb-1.5 text-xs font-medium text-[#57534E]">摘要正文</div>
                <pre className="whitespace-pre-wrap rounded-xl border border-[#E8E3D9] bg-[#FBF9F5] p-3.5 text-[13.5px] leading-6 text-[#1C1917]">
                  {summaryData.summary}
                </pre>
                <div className="mt-1 text-right text-[11px] text-[#8C857B]">{summaryData.tokenCount} tokens</div>
              </section>

              {summaryData.keyEvents.length > 0 && (
                <section>
                  <div className="mb-1.5 text-xs font-medium text-[#57534E]">关键事件</div>
                  <ul className="space-y-1.5">
                    {summaryData.keyEvents.map((event, idx) => (
                      <li key={idx} className="rounded-lg border border-[#E8E3D9] bg-white px-3 py-2 text-xs leading-5 text-[#1C1917]">
                        {event}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {summaryData.charactersPresent.length > 0 && (
                <section>
                  <div className="mb-1.5 text-xs font-medium text-[#57534E]">出场人物</div>
                  <div className="flex flex-wrap gap-1.5">
                    {summaryData.charactersPresent.map((character, idx) => (
                      <span key={idx} className="rounded-full border border-[#EED2C3] bg-[#FAF0EA] px-2.5 py-0.5 text-[11px] font-medium text-[#C25934]">
                        {character}
                      </span>
                    ))}
                  </div>
                </section>
              )}

              {summaryData.foreshadowingProgress.length > 0 && (
                <section>
                  <div className="mb-1.5 text-xs font-medium text-[#57534E]">伏笔进展</div>
                  <ul className="space-y-1.5">
                    {summaryData.foreshadowingProgress.map((item, idx) => {
                      const resolved = item.action.toLowerCase() === 'resolved';
                      return (
                        <li
                          key={idx}
                          className={[
                            'rounded-lg border px-3 py-2 text-xs leading-5',
                            resolved
                              ? 'border-[#E8E3D9] bg-[#F4F1EA] text-[#57534E]'
                              : 'border-[#CBEAD9] bg-[#ECF7F1] text-[#1E5B3E]'
                          ].join(' ')}
                        >
                          <span className="mr-1.5 font-medium">{resolved ? '✓ 已回收' : '✦ 已埋下'}：</span>
                          {item.description}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </div>
          ) : (
            <div className="mt-12 flex flex-col items-center justify-center gap-3 text-center">
              <FileText size={28} className="text-[#C7BFAF]" />
              <p className="text-sm text-[#57534E]">本章还没有摘要</p>
              <button
                type="button"
                onClick={regenerateSummary}
                disabled={summaryGenerating || !activeChapter}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#292524] disabled:opacity-40"
              >
                {summaryGenerating ? <Loader2 size={12} className="animate-spin" /> : <WandSparkles size={12} />}
                生成摘要
              </button>
            </div>
          )}
        </DrawerShell>
      )}

      {/* 一致性检查 / 知识问答抽屉 */}
      {isConsistencyOpen && (
        <DrawerShell
          title="一致性检查与问答"
          subtitle="Consistency & QA"
          onClose={() => setIsConsistencyOpen(false)}
          headerExtra={
            consistencyTab === 'issues' ? (
              <button
                type="button"
                onClick={runConsistencyCheck}
                disabled={consistencyLoading || !activeChapter}
                className="inline-flex items-center gap-1 rounded-lg border border-[#EED2C3] bg-[#FAF0EA] px-2.5 py-1 text-xs font-medium text-[#C25934] hover:bg-[#F4E1D6] disabled:opacity-40"
              >
                {consistencyLoading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                重新检查
              </button>
            ) : null
          }
        >
          <div className="mb-4 flex gap-1 border-b border-[#E8E3D9]">
            <button
              type="button"
              onClick={() => setConsistencyTab('issues')}
              className={[
                'inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition',
                consistencyTab === 'issues' ? 'border-[#C25934] text-[#C25934]' : 'border-transparent text-[#57534E] hover:text-[#1C1917]'
              ].join(' ')}
            >
              <ScanSearch size={13} />一致性
            </button>
            <button
              type="button"
              onClick={() => setConsistencyTab('qa')}
              className={[
                'inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition',
                consistencyTab === 'qa' ? 'border-[#C25934] text-[#C25934]' : 'border-transparent text-[#57534E] hover:text-[#1C1917]'
              ].join(' ')}
            >
              <Lightbulb size={13} />问设定库
            </button>
          </div>

          {consistencyTab === 'issues' ? (
            consistencyLoading ? (
              <DrawerLoading text="正在检查一致性…" />
            ) : consistencyIssues === null ? (
              <DrawerEmpty icon={<ScanSearch size={28} className="text-[#C7BFAF]" />} text="尚未执行一致性检查" sub="点击右上角「重新检查」开始" />
            ) : consistencyIssues.length === 0 ? (
              <div className="mt-12 flex flex-col items-center justify-center gap-2 text-center text-sm text-[#2F7D57]">
                <ScanSearch size={28} />
                <p>未发现冲突，本章与设定及伏笔一致</p>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {consistencyIssues.map((issue, idx) => {
                  const sev = (['error', 'warning', 'info'] as const).includes(issue.severity) ? issue.severity : 'info';
                  const palette = {
                    error: 'border-[#F3CFD5] bg-[#FDF2F4] text-[#9F1239]',
                    warning: 'border-[#EED9A8] bg-[#FEFBF3] text-[#92400E]',
                    info: 'border-[#E8E3D9] bg-[#FBF9F5] text-[#44403C]'
                  }[sev];
                  const label = { error: '冲突', warning: '提示', info: '建议' }[sev];
                  return (
                    <li key={idx} className={['rounded-xl border px-3.5 py-2.5 text-[13px] leading-6', palette].join(' ')}>
                      <span className="mr-2 rounded bg-white/80 px-1.5 py-0.5 text-[10px] font-semibold">{label}</span>
                      {issue.message}
                    </li>
                  );
                })}
              </ul>
            )
          ) : (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <input
                  value={qaQuestion}
                  onChange={(event) => setQaQuestion(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void submitKnowledgeQuery();
                    }
                  }}
                  placeholder="例如：主角目前的底牌是什么？"
                  className="min-w-0 flex-1 rounded-xl border border-[#DDD6C9] bg-[#FBF9F5] px-3 py-2 text-[13px] text-[#1C1917] outline-none focus:border-[#C25934]/60"
                />
                <button
                  type="button"
                  onClick={submitKnowledgeQuery}
                  disabled={qaLoading || !qaQuestion.trim()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#1C1917] px-3 py-2 text-xs font-medium text-white disabled:opacity-40"
                >
                  {qaLoading ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                  提问
                </button>
              </div>
              {qaLoading ? (
                <div className="flex items-center gap-2 text-xs text-[#8C857B]">
                  <Loader2 size={13} className="animate-spin" />正在查询设定与章节记忆…
                </div>
              ) : qaAnswer ? (
                <pre className="whitespace-pre-wrap rounded-xl border border-[#E8E3D9] bg-[#FBF9F5] p-4 text-[13px] leading-6 text-[#1C1917]">
                  {qaAnswer}
                </pre>
              ) : (
                <p className="rounded-xl border border-dashed border-[#DDD6C9] p-4 text-xs text-[#8C857B]">
                  输入问题后点击提问，将基于本项目设定与正文记忆作答。
                </p>
              )}
            </div>
          )}
        </DrawerShell>
      )}

      {/* 伏笔追踪抽屉 */}
      {isForeshadowingOpen && (
        <DrawerShell
          title="伏笔追踪"
          subtitle="Foreshadowing"
          onClose={() => setIsForeshadowingOpen(false)}
          headerExtra={
            <button
              type="button"
              onClick={loadForeshadowing}
              disabled={foreshadowingLoading}
              className="inline-flex items-center gap-1 rounded-lg border border-[#E8E3D9] bg-white px-2.5 py-1 text-xs text-[#57534E] hover:bg-[#F7F5F0] disabled:opacity-40"
            >
              {foreshadowingLoading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
              刷新
            </button>
          }
        >
          {foreshadowingLoading ? (
            <DrawerLoading text="正在加载伏笔…" />
          ) : !foreshadowingData || (foreshadowingData.unresolved.length === 0 && foreshadowingData.events.length === 0) ? (
            <DrawerEmpty icon={<Bookmark size={28} className="text-[#C7BFAF]" />} text="还没有伏笔事件" sub="写完章节并同步记忆后会自动记录" />
          ) : (
            <div className="space-y-5">
              {foreshadowingData.unresolved.length > 0 && (
                <section>
                  <div className="mb-2 text-xs font-semibold text-[#92400E]">
                    待回收伏笔（{foreshadowingData.unresolved.length}）
                  </div>
                  <ul className="space-y-2">
                    {foreshadowingData.unresolved.map((event) => (
                      <li key={event.id} className="rounded-xl border border-[#EED9A8] bg-[#FEFBF3] px-3.5 py-2.5 text-[13px] leading-6 text-[#78350F]">
                        <p>{event.description}</p>
                        <p className="mt-1 text-[11px] text-[#B45309]">埋设于第 {event.chapterOrder ?? '?'} 章</p>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section>
                <div className="mb-2 text-xs font-semibold text-[#57534E]">
                  全部伏笔事件（{foreshadowingData.events.length}）
                </div>
                <ul className="space-y-1.5">
                  {foreshadowingData.events.map((event) => {
                    const resolved = event.action === 'resolved';
                    return (
                      <li key={event.id} className="flex items-start gap-2 rounded-xl border border-[#E8E3D9] bg-white px-3 py-2 text-xs leading-5 text-[#1C1917]">
                        <span
                          className={[
                            'mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium',
                            resolved ? 'bg-[#F4F1EA] text-[#57534E]' : 'bg-[#ECF7F1] text-[#2F7D57]'
                          ].join(' ')}
                        >
                          {resolved ? '已回收' : '已埋下'}
                        </span>
                        <span className="min-w-0 flex-1">
                          {event.description}
                          <span className="ml-1.5 text-[11px] text-[#8C857B]">（第 {event.chapterOrder ?? '?'} 章）</span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            </div>
          )}
        </DrawerShell>
      )}
    </div>
  );
}

function ToolPill({ icon: Icon, label, disabled, onClick }: { icon: typeof FileText; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-[#57534E] transition hover:bg-[#EFECE5] hover:text-[#1C1917] disabled:opacity-40"
    >
      <Icon size={12} />
      <span>{label}</span>
    </button>
  );
}

function DrawerShell({
  title,
  subtitle,
  onClose,
  headerExtra,
  children
}: {
  title: string;
  subtitle: string;
  onClose: () => void;
  headerExtra?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-[200] flex justify-end">
      <button type="button" aria-label={`关闭${title}`} onClick={onClose} className="absolute inset-0 bg-[#1C1917]/25 backdrop-blur-[2px]" />
      <aside className="relative flex h-full w-[min(92vw,480px)] flex-col border-l border-[#E8E3D9] bg-white shadow-[-12px_0_40px_rgba(28,25,23,0.1)]">
        <header className="flex items-center justify-between border-b border-[#E8E3D9] px-5 py-4">
          <div>
            <div className="text-[10px] font-medium uppercase tracking-[0.2em] text-[#8C857B]">{subtitle}</div>
            <h4 className="mt-0.5 text-[15px] font-semibold text-[#1C1917]">{title}</h4>
          </div>
          <div className="flex items-center gap-2">
            {headerExtra}
            <button type="button" onClick={onClose} aria-label="关闭" className="rounded-lg p-1.5 text-[#8C857B] hover:bg-[#F4F1EA] hover:text-[#1C1917]">
              <X size={16} />
            </button>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </aside>
    </div>
  );
}

function DrawerLoading({ text }: { text: string }) {
  return (
    <div className="mt-12 flex flex-col items-center justify-center gap-2 text-center text-xs text-[#8C857B]">
      <Loader2 size={22} className="animate-spin text-[#C25934]" />
      <p>{text}</p>
    </div>
  );
}

function DrawerEmpty({ icon, text, sub }: { icon: React.ReactNode; text: string; sub?: string }) {
  return (
    <div className="mt-12 flex flex-col items-center justify-center gap-2 text-center">
      {icon}
      <p className="text-sm text-[#57534E]">{text}</p>
      {sub && <p className="text-xs text-[#8C857B]">{sub}</p>}
    </div>
  );
}
