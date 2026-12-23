import type {
  ChapterOutline,
  CharacterCard,
  CharacterRelationship,
  CharacterState,
  Foreshadow,
  StoryAssetSummary,
  Volume,
  WorkspaceContext,
  WorkspaceSnapshot
} from '@/types/workspace';

const API_BASE = process.env.NEXT_PUBLIC_WRITER_AGENT_API ?? 'http://127.0.0.1:8000';

export type MaterialLibraryResponse = {
  id: string;
  name: string;
  description: string;
  itemCount: number;
  typeCounts: Record<string, number>;
  categoryCounts: Record<string, number>;
};


export type ProjectCreatePayload = {
  name: string;
  genre?: string;
  state?: string;
  storyCore?: string;
};

export type ProjectUpdatePayload = Partial<ProjectCreatePayload>;

export type ChapterCreatePayload = {
  title: string;
  chapterOrder?: number;
  content?: string;
  status?: WorkspaceSnapshot['chapters'][number]['status'];
};

export type ChapterUpdatePayload = {
  title?: string;
  content?: string;
  chapterOrder?: number;
  status?: WorkspaceSnapshot['chapters'][number]['status'];
};

export type StoryAssetPayload = {
  type: StoryAssetSummary['type'];
  title: string;
  content?: string;
  sortOrder?: number;
};

export type ParagraphDiagnosis = {
  paragraphId: string;
  scene: string;
  function: string;
  emotion: string;
  pacing: string;
  problems: string[];
  needCategories: string[];
  needTypes: string[];
  materialQuery: string;
  rewriteGoal: string;
};

export type DiagnoseResponse = {
  diagnosisId: string;
  paragraphs: ParagraphDiagnosis[];
};

export type MaterialSearchResponse = {
  hits: Array<{
    id: string;
    libraryId: string;
    type: string;
    text: string;
    category: string;
    subcategory?: string;
    usage: string;
    examples?: string[];
    score: number;
    copyRisk: string;
  }>;
  fusionHints: string[];
  wordBank: Record<string, string[]>;
  sentencePatterns: string[];
};

export type MaterialSample = {
  id: string;
  libraryId: string;
  type: string;
  text: string;
  category: string;
  subcategory: string;
  usage: string;
  examples: string[];
  score: number;
  copyRisk: string;
};

export type ReviseResponse = {
  revisedText: string;
  changeSummary: string[];
  usedMaterialIds: string[];
  riskWarnings: string[];
};

export type DiagnoseWorkflowResponse = {
  run: WorkspaceSnapshot['agentRuns'][number];
  diagnosis: DiagnoseResponse;
  workspace: WorkspaceSnapshot;
};

export type FusionWorkflowResponse = {
  run: WorkspaceSnapshot['agentRuns'][number];
  diagnosis: DiagnoseResponse;
  materialResult: MaterialSearchResponse;
  revision: ReviseResponse;
  revisionRecord: WorkspaceSnapshot['revisions'][number];
  workspace: WorkspaceSnapshot;
};

export type ChatMessageResponse = {
  userMessage: WorkspaceSnapshot['messages'][number];
  assistantMessage: WorkspaceSnapshot['messages'][number];
  agentRun?: WorkspaceSnapshot['agentRuns'][number] | null;
  workspace: WorkspaceSnapshot;
};

async function readErrorMessage(response: Response, path: string) {
  const text = await response.text();
  if (!text) return path + ' failed: ' + response.status;
  try {
    const data = JSON.parse(text) as { detail?: unknown; message?: unknown };
    const detail = data.detail ?? data.message;
    return path + ' failed: ' + response.status + ' ' + (typeof detail === 'string' ? detail : text);
  } catch {
    return path + ' failed: ' + response.status + ' ' + text;
  }
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(API_BASE + path, { cache: 'no-store' });
  if (!response.ok) throw new Error(await readErrorMessage(response, path));
  return response.json() as Promise<T>;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(API_BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(await readErrorMessage(response, path));
  return response.json() as Promise<T>;
}

async function patchJson<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(API_BASE + path, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(await readErrorMessage(response, path));
  return response.json() as Promise<T>;
}

async function putJson<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(API_BASE + path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(await readErrorMessage(response, path));
  return response.json() as Promise<T>;
}

export async function getApiHealth() {
  return getJson<{ status: string; service: string }>('/api/health');
}

export async function getProjects() {
  return getJson<WorkspaceSnapshot['projects']>('/api/projects');
}

export async function createProject(payload: ProjectCreatePayload) {
  return postJson<WorkspaceSnapshot>('/api/projects', payload);
}

export async function updateProject(projectId: string, payload: ProjectUpdatePayload) {
  return patchJson<WorkspaceSnapshot['project']>('/api/projects/' + encodeURIComponent(projectId), payload);
}

export async function getWorkspace(projectId = 'demo-project') {
  return getJson<WorkspaceSnapshot>('/api/workspace?project_id=' + encodeURIComponent(projectId));
}

export async function updateWorkspaceContext(projectId: string, context: Partial<WorkspaceContext>) {
  return patchJson<WorkspaceContext>('/api/workspace/context?project_id=' + encodeURIComponent(projectId), context);
}

export async function createChapter(projectId: string, payload: ChapterCreatePayload) {
  return postJson<WorkspaceSnapshot['chapters'][number]>('/api/projects/' + encodeURIComponent(projectId) + '/chapters', payload);
}

export type ChapterSummary = {
  chapterId: string;
  summary: string;
  keyEvents: string[];
  charactersPresent: string[];
  foreshadowingProgress: Array<{ action: string; description: string }>;
  tokenCount: number;
};

export type OutlineItem = {
  chapter: number | null;
  title: string;
  summary: string;
  keyEvents: string[];
};

export async function saveChapterContent(projectId: string, chapterId: string, payload: ChapterUpdatePayload) {
  return patchJson<WorkspaceSnapshot['chapters'][number]>('/api/projects/' + encodeURIComponent(projectId) + '/chapters/' + encodeURIComponent(chapterId), payload);
}

export async function createStoryAsset(projectId: string, payload: StoryAssetPayload) {
  return postJson<StoryAssetSummary>('/api/projects/' + encodeURIComponent(projectId) + '/story-assets', payload);
}

export async function updateStoryAsset(projectId: string, assetId: string, payload: Partial<StoryAssetPayload>) {
  return patchJson<StoryAssetSummary>('/api/projects/' + encodeURIComponent(projectId) + '/story-assets/' + encodeURIComponent(assetId), payload);
}

export async function deleteProject(projectId: string): Promise<void> {
  const path = '/api/projects/' + encodeURIComponent(projectId);
  const response = await fetch(API_BASE + path, { method: 'DELETE' });
  if (!response.ok) throw new Error(await readErrorMessage(response, path));
}

export async function deleteChapter(projectId: string, chapterId: string): Promise<void> {
  const path = '/api/projects/' + encodeURIComponent(projectId) + '/chapters/' + encodeURIComponent(chapterId);
  const response = await fetch(API_BASE + path, { method: 'DELETE' });
  if (!response.ok) throw new Error(await readErrorMessage(response, path));
}

export async function deleteMaterialLibrary(libraryId: string): Promise<void> {
  const path = '/api/materials/libraries/' + encodeURIComponent(libraryId);
  const response = await fetch(API_BASE + path, { method: 'DELETE' });
  if (!response.ok) throw new Error(await readErrorMessage(response, path));
}

export async function getMaterialLibraries() {
  return getJson<MaterialLibraryResponse[]>('/api/materials/libraries');
}

export async function importMaterialFile(filePath: string, projectId = 'demo-project') {
  return postJson<MaterialLibraryResponse>('/api/materials/import-file-path', { filePath, projectId });
}

export async function importMaterialUpload(file: File, projectId = 'demo-project') {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('projectId', projectId);

  const response = await fetch(API_BASE + '/api/materials/import-upload', {
    method: 'POST',
    body: formData
  });
  if (!response.ok) throw new Error(await readErrorMessage(response, '/api/materials/import-upload'));
  return response.json() as Promise<MaterialLibraryResponse>;
}

export async function importMaterialText(payload: {
  projectId: string;
  fileName: string;
  textContent: string;
  libraryName?: string;
}) {
  return postJson<MaterialLibraryResponse>('/api/materials/import-text', payload);
}

export async function listProjectMaterialLibraries(projectId: string) {
  return getJson<MaterialLibraryResponse[]>(
    '/api/materials/projects/' + encodeURIComponent(projectId) + '/libraries'
  );
}

export async function listLibrarySamples(libraryId: string, limit = 50) {
  return getJson<MaterialSample[]>(
    '/api/materials/libraries/' +
      encodeURIComponent(libraryId) +
      '/samples?limit=' +
      encodeURIComponent(String(limit))
  );
}

export async function toggleLibraryAssociation(projectId: string, libraryId: string, linked: boolean) {
  const base =
    '/api/materials/projects/' +
    encodeURIComponent(projectId) +
    '/libraries/' +
    encodeURIComponent(libraryId);
  if (linked) {
    const response = await fetch(API_BASE + base, { method: 'POST' });
    if (!response.ok) throw new Error(await readErrorMessage(response, base));
    return response.json() as Promise<{ status: string }>;
  }
  const response = await fetch(API_BASE + base, { method: 'DELETE' });
  if (!response.ok) throw new Error(await readErrorMessage(response, base));
  return response.json() as Promise<{ status: string }>;
}

export async function runDiagnoseWorkflow(sourceText: string, paragraphIds: string[], userGoal: string, context: WorkspaceContext) {
  return postJson<DiagnoseWorkflowResponse>('/api/workflows/diagnose', {
    projectId: context.projectId,
    chapterId: context.chapterId,
    sourceText,
    paragraphIds,
    userGoal,
    context
  });
}

export async function searchMaterials(diagnosis: ParagraphDiagnosis, libraryIds: string[]) {
  return postJson<MaterialSearchResponse>('/api/materials/search', {
    libraryIds,
    problems: diagnosis.problems,
    needCategories: diagnosis.needCategories,
    needTypes: diagnosis.needTypes,
    query: diagnosis.materialQuery,
    limit: 12
  });
}

export async function runFusionRevision(sourceText: string, paragraphIds: string[], userGoal: string, libraryIds: string[], context: WorkspaceContext) {
  return postJson<FusionWorkflowResponse>('/api/workflows/fusion-revision', {
    projectId: context.projectId,
    chapterId: context.chapterId,
    sourceText,
    paragraphIds,
    userGoal,
    libraryIds,
    context
  });
}

export type ChatStreamMessage = WorkspaceSnapshot['messages'][number];

export type ChatToolStep = {
  callId: string;
  tool: string;
  title: string;
  status: 'running' | 'done' | 'error';
  summary?: string;
  kind?: string;
  targetId?: string;
  targetTitle?: string;
};

export type ChatStatusResponse = {
  engine: string;
  mode: string;
  configured: boolean;
  dshReady: boolean;
  provider: string;
  model: string;
};

export type ChatStreamCallbacks = {
  onUserMessage?: (message: ChatStreamMessage, conversationId: string) => void;
  onStatus?: (phase: string) => void;
  onThinking?: (text: string) => void;
  onToolCall?: (step: ChatToolStep) => void;
  onToolResult?: (step: ChatToolStep) => void;
  onWorkspaceUpdate?: (kind: string, workspace: WorkspaceSnapshot) => void;
  onDelta: (delta: string) => void;
  onDone: (assistantMessage: ChatStreamMessage, workspace: WorkspaceSnapshot) => void;
  onError: (message: string) => void;
  signal?: AbortSignal;
};

/**
 * 流式聊天（DeepSeek Harness + MCP）：消费 SSE 事件流。
 */
export async function sendChatMessageStream(
  projectId: string,
  content: string,
  context: WorkspaceContext,
  cb: ChatStreamCallbacks
): Promise<void> {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (cb.signal) {
    if (cb.signal.aborted) controller.abort();
    else cb.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const WATCHDOG_MS = 180_000;
  let watchdog: ReturnType<typeof setTimeout> | null = null;
  const armWatchdog = () => {
    if (watchdog) clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      try { controller.abort(); } catch { /* noop */ }
      cb.onError('回复超时（长时间无响应），请重试');
    }, WATCHDOG_MS);
  };
  const disarmWatchdog = () => {
    if (watchdog) { clearTimeout(watchdog); watchdog = null; }
  };

  let settled = false;
  try {
    armWatchdog();
    const response = await fetch(API_BASE + '/api/chat/messages/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        chapterId: context.chapterId,
        conversationId: context.conversationId,
        content,
        context
      }),
      signal: controller.signal
    });
    if (!response.ok || !response.body) throw new Error('HTTP ' + response.status);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      armWatchdog();
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split('\n\n');
      buffer = events.pop() ?? '';
      for (const ev of events) {
        const line = ev.split('\n').find((l) => l.startsWith('data: '));
        if (!line) continue;
        try {
          const json = JSON.parse(line.slice(6)) as Record<string, unknown>;
          const type = String(json.type ?? '');
          if (type === 'error' && json.error) {
            settled = true;
            cb.onError(String(json.error));
          } else if (type === 'user_message' && json.userMessage) {
            cb.onUserMessage?.(json.userMessage as ChatStreamMessage, String(json.conversationId ?? ''));
          } else if (type === 'status') {
            cb.onStatus?.(String(json.phase ?? ''));
          } else if (type === 'thinking' && typeof json.text === 'string') {
            cb.onThinking?.(json.text);
          } else if (type === 'tool_call') {
            cb.onToolCall?.({
              callId: String(json.callId ?? ''),
              tool: String(json.tool ?? ''),
              title: String(json.title ?? json.tool ?? '调用工具'),
              status: 'running',
            });
          } else if (type === 'tool_result') {
            cb.onToolResult?.({
              callId: String(json.callId ?? ''),
              tool: String(json.tool ?? ''),
              title: String(json.title ?? json.tool ?? '调用工具'),
              status: json.ok === false ? 'error' : 'done',
              summary: typeof json.summary === 'string' ? json.summary : undefined,
              kind: typeof json.kind === 'string' ? json.kind : undefined,
              targetId: typeof json.targetId === 'string' ? json.targetId : undefined,
              targetTitle: typeof json.targetTitle === 'string' ? json.targetTitle : undefined,
            });
          } else if (type === 'workspace_update' && json.workspace) {
            cb.onWorkspaceUpdate?.(String(json.kind ?? ''), json.workspace as WorkspaceSnapshot);
          } else if (type === 'delta' && typeof json.delta === 'string') {
            cb.onDelta(json.delta);
          } else if (type === 'done' && json.workspace) {
            settled = true;
            const am = (json.assistantMessage ?? { id: '', content: '', role: 'assistant' }) as ChatStreamMessage;
            cb.onDone(am, json.workspace as WorkspaceSnapshot);
          }
        } catch {
          /* ignore malformed SSE line */
        }
      }
    }
    if (!settled) cb.onError('回复被中断（未收到完整响应），请重试');
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return;
    cb.onError(e instanceof Error ? e.message : String(e));
  } finally {
    disarmWatchdog();
    if (cb.signal) cb.signal.removeEventListener('abort', onExternalAbort);
  }
}

export async function fetchChatStatus(): Promise<ChatStatusResponse> {
  return getJson<ChatStatusResponse>('/api/chat/status');
}

export async function resetChatSession(projectId: string, conversationId?: string): Promise<void> {
  await postJson<{ ok: boolean }>('/api/chat/reset', { projectId, conversationId });
}

export async function reorderChapters(
  projectId: string,
  chapterIds: string[]
): Promise<WorkspaceSnapshot['chapters']> {
  return putJson<WorkspaceSnapshot['chapters']>(
    '/api/projects/' + encodeURIComponent(projectId) + '/chapters/reorder',
    { chapterIds }
  );
}

export async function updateChapterStatus(
  projectId: string,
  chapterId: string,
  status: WorkspaceSnapshot['chapters'][number]['status']
): Promise<WorkspaceSnapshot['chapters'][number]> {
  return patchJson<WorkspaceSnapshot['chapters'][number]>(
    '/api/projects/' + encodeURIComponent(projectId) + '/chapters/' + encodeURIComponent(chapterId) + '/status',
    { status }
  );
}

// ===== 章节摘要 / 上下文预览 =====

export async function summarizeChapter(projectId: string, chapterId: string): Promise<ChapterSummary> {
  return postJson<ChapterSummary>(
    '/api/projects/' + encodeURIComponent(projectId) + '/chapters/' + encodeURIComponent(chapterId) + '/summarize',
    {}
  );
}

export async function getChapterSummary(projectId: string, chapterId: string): Promise<ChapterSummary | null> {
  const path =
    '/api/projects/' +
    encodeURIComponent(projectId) +
    '/chapters/' +
    encodeURIComponent(chapterId) +
    '/summary';
  const response = await fetch(API_BASE + path, { cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(await readErrorMessage(response, path));
  return (await response.json()) as ChapterSummary;
}

// ===== 里程碑4：章节一致性检查 / 伏笔追踪 / 知识问答 =====

export type ConsistencyIssue = {
  severity: 'error' | 'warning' | 'info';
  message: string;
};

export type ForeshadowingEvent = {
  id: string;
  chapterId: string;
  chapterOrder: number | null;
  action: 'planted' | 'resolved';
  description: string;
};

export type ForeshadowingTracking = {
  events: ForeshadowingEvent[];
  unresolved: ForeshadowingEvent[];
};

export async function verifyChapter(
  projectId: string,
  chapterId: string
): Promise<{ issues: ConsistencyIssue[] }> {
  return postJson<{ issues: ConsistencyIssue[] }>(
    '/api/projects/' +
      encodeURIComponent(projectId) +
      '/chapters/' +
      encodeURIComponent(chapterId) +
      '/verify',
    {}
  );
}

export async function knowledgeQuery(
  projectId: string,
  question: string
): Promise<{ answer: string }> {
  return postJson<{ answer: string }>(
    '/api/projects/' + encodeURIComponent(projectId) + '/knowledge-query',
    { question }
  );
}

export async function listForeshadowing(
  projectId: string
): Promise<ForeshadowingTracking> {
  return getJson<ForeshadowingTracking>(
    '/api/projects/' + encodeURIComponent(projectId) + '/foreshadowing'
  );
}

// ===== 里程碑 5-3：资产层级 API（卷/角色/关系/章纲/角色状态/伏笔）=====

const PROJECT_BASE = (projectId: string) => '/api/projects/' + encodeURIComponent(projectId);

// --- 卷 ---
export async function listVolumes(projectId: string): Promise<Volume[]> {
  return getJson<Volume[]>(PROJECT_BASE(projectId) + '/volumes');
}

export async function createVolume(projectId: string, payload: Partial<Volume>): Promise<Volume> {
  return postJson<Volume>(PROJECT_BASE(projectId) + '/volumes', payload);
}

export async function updateVolume(projectId: string, volumeId: string, payload: Partial<Volume>): Promise<Volume> {
  return putJson<Volume>(PROJECT_BASE(projectId) + '/volumes/' + encodeURIComponent(volumeId), payload);
}

export async function deleteVolume(projectId: string, volumeId: string): Promise<void> {
  const path = PROJECT_BASE(projectId) + '/volumes/' + encodeURIComponent(volumeId);
  const response = await fetch(API_BASE + path, { method: 'DELETE' });
  if (!response.ok) throw new Error(await readErrorMessage(response, path));
}

// --- 角色卡 ---
export async function listCharacters(projectId: string): Promise<CharacterCard[]> {
  return getJson<CharacterCard[]>(PROJECT_BASE(projectId) + '/characters');
}

export async function createCharacter(projectId: string, payload: Partial<CharacterCard>): Promise<CharacterCard> {
  return postJson<CharacterCard>(PROJECT_BASE(projectId) + '/characters', payload);
}

export async function updateCharacter(projectId: string, characterId: string, payload: Partial<CharacterCard>): Promise<CharacterCard> {
  return putJson<CharacterCard>(PROJECT_BASE(projectId) + '/characters/' + encodeURIComponent(characterId), payload);
}

export async function deleteCharacter(projectId: string, characterId: string): Promise<void> {
  const path = PROJECT_BASE(projectId) + '/characters/' + encodeURIComponent(characterId);
  const response = await fetch(API_BASE + path, { method: 'DELETE' });
  if (!response.ok) throw new Error(await readErrorMessage(response, path));
}

// --- 关系 ---
export async function listRelationships(projectId: string): Promise<CharacterRelationship[]> {
  return getJson<CharacterRelationship[]>(PROJECT_BASE(projectId) + '/relationships');
}

// --- 章纲 ---
export async function getChapterOutline(projectId: string, chapterId: string): Promise<ChapterOutline | null> {
  const path = PROJECT_BASE(projectId) + '/chapters/' + encodeURIComponent(chapterId) + '/outline';
  const response = await fetch(API_BASE + path, { cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(await readErrorMessage(response, path));
  return (await response.json()) as ChapterOutline;
}

export async function updateChapterOutline(projectId: string, chapterId: string, payload: Partial<ChapterOutline>): Promise<ChapterOutline> {
  return putJson<ChapterOutline>(PROJECT_BASE(projectId) + '/chapters/' + encodeURIComponent(chapterId) + '/outline', payload);
}

// --- 每章角色状态 ---
export async function listCharacterStates(projectId: string, chapterId: string): Promise<CharacterState[]> {
  return getJson<CharacterState[]>(PROJECT_BASE(projectId) + '/chapters/' + encodeURIComponent(chapterId) + '/character-states');
}

export async function upsertCharacterState(projectId: string, chapterId: string, payload: Partial<CharacterState>): Promise<CharacterState> {
  return postJson<CharacterState>(PROJECT_BASE(projectId) + '/chapters/' + encodeURIComponent(chapterId) + '/character-states', payload);
}

// --- 伏笔主表 ---
export async function listForeshadows(projectId: string): Promise<Foreshadow[]> {
  return getJson<Foreshadow[]>(PROJECT_BASE(projectId) + '/foreshadows');
}

export async function createForeshadow(projectId: string, payload: Partial<Foreshadow>): Promise<Foreshadow> {
  return postJson<Foreshadow>(PROJECT_BASE(projectId) + '/foreshadows', payload);
}

export async function updateForeshadow(projectId: string, foreshadowId: string, payload: Partial<Foreshadow>): Promise<Foreshadow> {
  return putJson<Foreshadow>(PROJECT_BASE(projectId) + '/foreshadows/' + encodeURIComponent(foreshadowId), payload);
}

export async function deleteForeshadow(projectId: string, foreshadowId: string): Promise<void> {
  const path = PROJECT_BASE(projectId) + '/foreshadows/' + encodeURIComponent(foreshadowId);
  const response = await fetch(API_BASE + path, { method: 'DELETE' });
  if (!response.ok) throw new Error(await readErrorMessage(response, path));
}

// ===== 风格包引擎（提取 / 绑定 / 0-Token 去 AI 味与防抄袭体检）=====

export type StyleFingerprint = {
  totalChars: number;
  sentenceCount: number;
  paragraphCount: number;
  avgSentenceLen: number;
  stdSentenceLen: number;
  shortSentenceRatio: number;
  longSentenceRatio: number;
  singleSentenceParaRatio: number;
  dialogueRatio: number;
  avgParaLen: number;
  exclamationPer1k: number;
  questionPer1k: number;
  ellipsisPer1k: number;
};

export type VoiceConstitution = {
  toneSummary: string;
  rhythmRules: string[];
  emotionRules: string[];
  dialogueRules: string[];
  forbiddenPatterns: string[];
  sourceMode?: string;
};

export type StyleExemplar = {
  id: string;
  profileId: string;
  sceneType: string;
  text: string;
  techniqueNote: string;
  charCount: number;
  avgSentLen: number;
  dialogueRatio: number;
  qualityScore: number;
};

export type StyleProfileSummary = {
  id: string;
  name: string;
  sourceWork: string;
  authorTag: string;
  description: string;
  fingerprint: StyleFingerprint;
  voiceConstitution: VoiceConstitution;
  exemplarCount: number;
  createdAt: string;
  updatedAt: string;
};

export type StyleProfileDetail = StyleProfileSummary & {
  exemplars?: StyleExemplar[];
};

export type ProjectStyleBinding = {
  projectId: string;
  profileId: string;
  enabled: boolean;
  updatedAt?: string;
  profile: StyleProfileSummary;
};

export type DeAiScanResult = {
  deAiScore: number;
  styleMatchScore: number | null;
  plagiarismRisk: 'none' | 'low' | 'high';
  boundProfileId: string | null;
  boundProfileName: string | null;
  draftFingerprint: StyleFingerprint;
  targetFingerprint: StyleFingerprint | null;
  aiHits: Array<{ pattern: string; count: number; advice: string; weight: number }>;
  styleDeviations: Array<{ metric: string; draft: string; target: string; advice: string }>;
  plagiarismMatches: Array<{ paragraphIndex: number; snippet: string; sceneType: string }>;
  hotspotParagraphs: Array<{ index: number; preview: string; text: string; severity: number; reasons: string[] }>;
};

export async function listStyleProfiles(): Promise<StyleProfileSummary[]> {
  return getJson<StyleProfileSummary[]>('/api/styles/profiles');
}

export async function getStyleProfile(profileId: string, limit = 24): Promise<StyleProfileDetail> {
  return getJson<StyleProfileDetail>('/api/styles/profiles/' + encodeURIComponent(profileId) + '?limit=' + limit);
}

export async function extractStyleProfile(payload: {
  projectId?: string;
  name: string;
  sourceWork?: string;
  sampleText: string;
  bindToProject?: boolean;
  useLlm?: boolean;
}): Promise<StyleProfileDetail> {
  return postJson<StyleProfileDetail>('/api/styles/extract', payload);
}

export async function extractStyleUpload(
  file: File,
  opts: { name?: string; sourceWork?: string; projectId?: string; bindToProject?: boolean }
): Promise<StyleProfileDetail> {
  const form = new FormData();
  form.append('file', file);
  if (opts.name) form.append('name', opts.name);
  if (opts.sourceWork) form.append('sourceWork', opts.sourceWork);
  if (opts.projectId) form.append('projectId', opts.projectId);
  form.append('bindToProject', String(opts.bindToProject ?? true));
  form.append('useLlm', 'true');
  const response = await fetch(API_BASE + '/api/styles/extract-upload', {
    method: 'POST',
    body: form
  });
  if (!response.ok) throw new Error(await readErrorMessage(response, '/api/styles/extract-upload'));
  return (await response.json()) as StyleProfileDetail;
}

export async function deleteStyleProfile(profileId: string): Promise<void> {
  const path = '/api/styles/profiles/' + encodeURIComponent(profileId);
  const response = await fetch(API_BASE + path, { method: 'DELETE' });
  if (!response.ok) throw new Error(await readErrorMessage(response, path));
}

export async function getProjectStyleBinding(projectId: string): Promise<ProjectStyleBinding | null> {
  const res = await getJson<{ binding: ProjectStyleBinding | null }>(
    '/api/styles/projects/' + encodeURIComponent(projectId) + '/binding'
  );
  return res.binding ?? null;
}

export async function bindProjectStyle(projectId: string, profileId: string): Promise<ProjectStyleBinding> {
  return postJson<ProjectStyleBinding>(
    '/api/styles/projects/' + encodeURIComponent(projectId) + '/bind/' + encodeURIComponent(profileId),
    {}
  );
}

export async function unbindProjectStyle(projectId: string): Promise<void> {
  const path = '/api/styles/projects/' + encodeURIComponent(projectId) + '/bind';
  const response = await fetch(API_BASE + path, { method: 'DELETE' });
  if (!response.ok) throw new Error(await readErrorMessage(response, path));
}

export async function scanChapterDeAi(payload: {
  projectId?: string;
  chapterId?: string;
  profileId?: string;
  text?: string;
}): Promise<DeAiScanResult> {
  return postJson<DeAiScanResult>('/api/styles/scan', payload);
}

// ─── 运行时 LLM API / Key / 模型配置 ──────────────────────────────

export type LlmProtocol =
  | 'deepseek-official'
  | 'openai-completions'
  | 'anthropic-messages'
  | 'google-generative-ai';

export type LlmProviderPreset = {
  id: string;
  label: string;
  protocol: LlmProtocol;
  baseUrl: string;
  defaultModel: string;
  envKey: string;
};

export type LlmSettingsResponse = {
  preset: string;
  protocol: LlmProtocol;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  hasSavedKey: boolean;
  apiKeyMasked: string;
  keySource: 'saved' | 'env' | 'file' | 'local' | 'none';
  dshReady: boolean;
  mode: string;
  presets: LlmProviderPreset[];
};

export type LlmSettingsUpdatePayload = {
  preset?: string;
  protocol?: LlmProtocol;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  clearApiKey?: boolean;
};

export type LlmRemoteModel = {
  id: string;
  ownedBy?: string;
};

export type LlmModelsResponse = {
  ok: boolean;
  models: LlmRemoteModel[];
  sourceUrl: string;
};

export async function getLlmSettings(): Promise<LlmSettingsResponse> {
  return getJson<LlmSettingsResponse>('/api/llm/settings');
}

export async function saveLlmSettings(payload: LlmSettingsUpdatePayload): Promise<LlmSettingsResponse> {
  const response = await fetch(API_BASE + '/api/llm/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error(await readErrorMessage(response, '/api/llm/settings'));
  return (await response.json()) as LlmSettingsResponse;
}

export async function fetchLlmModels(payload?: {
  preset?: string;
  protocol?: LlmProtocol;
  baseUrl?: string;
  apiKey?: string;
}): Promise<LlmModelsResponse> {
  return postJson<LlmModelsResponse>('/api/llm/models', payload ?? {});
}


