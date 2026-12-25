import type {
  ChapterMemorySyncStatus,
  ChapterOutline,
  CharacterCard,
  CharacterRelationship,
  CharacterState,
  ChatMessage,
  ChatMessagesPage,
  Foreshadow,
  MemorySyncStatus,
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

export type ApiErrorContext = 'editor' | 'default';

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly rawDetail?: string;
  readonly path?: string;

  constructor(
    message: string,
    opts: { status: number; code?: string; rawDetail?: string; path?: string }
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = opts.status;
    this.code = opts.code;
    this.rawDetail = opts.rawDetail;
    this.path = opts.path;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError || (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'ApiError' &&
    typeof (error as { status?: unknown }).status === 'number'
  );
}

const TECHNICAL_LEAK_RE = /\/api\/|failed:\s*\d{3}|Traceback\s*\(|\[stub-llm\]|\bHTTP\s+\d{3}\b|Pydantic|ValidationError|sqlite3\.|TypeError:|AttributeError:|ValueError:|KeyError:/i;

function sanitizeDetailForUser(detail?: string): string | null {
  if (!detail) return null;
  const trimmed = detail.trim();
  if (!trimmed || TECHNICAL_LEAK_RE.test(trimmed)) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return null;
  // 仅允许干净的中文可读提示，避免泄漏英文底层异常
  if (!/[\u4e00-\u9fa5]/.test(trimmed)) return null;
  return trimmed.length > 80 ? trimmed.slice(0, 80) + '…' : trimmed;
}

function extractValidationHint(detail: unknown): string {
  if (Array.isArray(detail)) {
    for (const item of detail) {
      if (item && typeof item === 'object') {
        const loc = Array.isArray((item as { loc?: unknown }).loc)
          ? (item as { loc: unknown[] }).loc.map(String).join('.')
          : '';
        if (loc.includes('title')) return '章节标题需在 1～120 字之间';
        if (loc.includes('name')) return '名称不能为空且长度需符合要求';
        if (loc.includes('format')) return '仅支持导出 txt 或 md 格式';
      }
    }
    return '提交的内容格式有误，请检查后重试';
  }
  if (typeof detail === 'string') {
    if (/title|标题/i.test(detail)) return '章节标题需在 1～120 字之间';
    const clean = sanitizeDetailForUser(detail);
    if (clean) return clean;
  }
  return '提交的内容格式有误，请检查后重试';
}

/**
 * 统一将后端结构化错误码与 HTTP 状态映射为 OPS v1.1 核定的人话提示文案。
 * 严禁向用户暴露 `/api/... failed: <status>`、`422`/`500` 或底层堆栈。
 */
export function mapApiErrorMessage(opts: {
  status: number;
  code?: string;
  detail?: unknown;
  path?: string;
  context?: ApiErrorContext;
}): string {
  const { status, detail, path, context = 'default' } = opts;
  const code = opts.code ? String(opts.code).trim().toUpperCase() : undefined;
  const detailText = typeof detail === 'string' ? detail : undefined;

  switch (code) {
    case 'LLM_NOT_CONFIGURED':
      return '尚未配置模型 API Key，完成配置后即可使用该功能';
    case 'LLM_PROTOCOL_UNSUPPORTED':
      return '当前模型协议暂不支持该辅助工具，请切换为 DeepSeek 或 OpenAI 兼容协议';
    case 'LLM_API_KEY_REQUIRED_FOR_NEW_BASE':
    case 'LLM_BASE_URL_KEY_REQUIRED':
      return '接口地址已变更，为保护密钥安全请填写新地址对应的 API Key 后重试';
    case 'LLM_BASE_URL_BLOCKED':
    case 'LLM_SSRF_BLOCKED':
      return '接口地址无效或存在安全风险，请检查是否填写了正确的模型服务地址';
    case 'EXPORT_EMPTY_BOOK':
      return '本书暂无章节，先写下第一章再导出吧';
    case 'EXPORT_INVALID_FORMAT':
      return '仅支持导出 txt 或 md 格式';
    case 'UPLOAD_INVALID_TYPE':
    case 'UPLOAD_TYPE_INVALID':
      return path?.includes('/styles/')
        ? '仅支持上传 .txt 或 .md 样章文件'
        : '仅支持上传 .json 格式素材包';
    case 'IMPORT_PATH_DISABLED':
    case 'IMPORT_LOCAL_PATH_DISABLED':
      return '为保护本机文件安全，本地路径导入已停用，请改用“上传文件”或“粘贴文本”';
    case 'RESOURCE_NOT_FOUND':
      return '未找到对应内容，可能已被删除或不属于当前作品';
    case 'CHAPTER_LOCKED':
      return '本章已定稿锁定，为保护定稿已阻止修改';
    case 'CHAT_TURN_IN_PROGRESS':
    case 'CHAT_TURN_CONFLICT':
      return 'AI 搭档正在处理上一轮请求，请等待完成或点击“停止”后再发送';
    case 'UPLOAD_TOO_LARGE':
      return '文件超过 10MB 上限，请拆分后再上传';
    case 'VALIDATION_ERROR':
      return extractValidationHint(detail);
    case 'NETWORK_ERROR':
      return context === 'editor'
        ? '暂无法连接本地服务，修改已暂存本机，恢复后点“重试保存”'
        : '暂无法连接本地服务，请确认已启动 WriterAgent 后端';
    case 'DSH_TIMEOUT':
      return 'AI 响应超时已自动中止，请重试或精简本轮指令';
    case 'INTERNAL_ERROR':
      return '本地服务处理异常，请稍后重试（已记录本地错误日志）';
    default:
      break;
  }

  if (status === 0) {
    return context === 'editor'
      ? '暂无法连接本地服务，修改已暂存本机，恢复后点“重试保存”'
      : '暂无法连接本地服务，请确认已启动 WriterAgent 后端';
  }
  if (status === 403) {
    if (path?.includes('import-file-path')) {
      return '为保护本机文件安全，本地路径导入已停用，请改用“上传文件”或“粘贴文本”';
    }
    return sanitizeDetailForUser(detailText) ?? '当前操作未被允许，请检查安全设置';
  }
  if (status === 404) {
    return '未找到对应内容，可能已被删除或不属于当前作品';
  }
  if (status === 409) {
    if (detailText && /锁|lock/i.test(detailText)) {
      return '本章已定稿锁定，为保护定稿已阻止修改';
    }
    if (detailText && /上一轮|处理中|正在生成|turn|progress/i.test(detailText)) {
      return 'AI 搭档正在处理上一轮请求，请等待完成或点击“停止”后再发送';
    }
    return sanitizeDetailForUser(detailText) ?? '当前内容状态已变更，请刷新后重试';
  }
  if (status === 413) {
    return '文件超过 10MB 上限，请拆分后再上传';
  }
  if (status === 422) {
    return extractValidationHint(detail);
  }
  if (status >= 500) {
    return '本地服务处理异常，请稍后重试（已记录本地错误日志）';
  }
  if (status === 400) {
    return sanitizeDetailForUser(detailText) ?? '请求参数有误，请检查输入后重试';
  }
  return sanitizeDetailForUser(detailText) ?? '操作未能完成，请稍后重试';
}

export function getReadableErrorMessage(
  error: unknown,
  opts?: { context?: ApiErrorContext }
): string {
  const context = opts?.context ?? 'default';
  if (isApiError(error)) {
    if (error.code === 'NETWORK_ERROR' || error.status === 0) {
      return mapApiErrorMessage({ status: 0, code: 'NETWORK_ERROR', context });
    }
    if (error.code) {
      return mapApiErrorMessage({
        status: error.status,
        code: error.code,
        detail: error.rawDetail,
        path: error.path,
        context
      });
    }
    const clean = sanitizeDetailForUser(error.message);
    return clean ?? mapApiErrorMessage({ status: error.status, detail: error.rawDetail, path: error.path, context });
  }
  if (error instanceof TypeError) {
    return mapApiErrorMessage({ status: 0, code: 'NETWORK_ERROR', context });
  }
  if (error instanceof Error) {
    if (/failed to fetch|networkerror|load failed|fetch failed|ECONNREFUSED/i.test(error.message)) {
      return mapApiErrorMessage({ status: 0, code: 'NETWORK_ERROR', context });
    }
    const clean = sanitizeDetailForUser(error.message);
    if (clean) return clean;
  }
  return '本地服务处理异常，请稍后重试（已记录本地错误日志）';
}

async function readApiError(response: Response, path: string): Promise<ApiError> {
  const status = response.status;
  let code: string | undefined;
  let rawDetail: unknown;
  try {
    const text = await response.text();
    if (text) {
      try {
        const data = JSON.parse(text) as { code?: unknown; detail?: unknown; message?: unknown; error?: unknown };
        if (typeof data.code === 'string' && data.code.trim()) {
          code = data.code.trim();
        }
        rawDetail = data.detail ?? data.message ?? data.error;
      } catch {
        rawDetail = text;
      }
    }
  } catch {
    // 忽略响应体读取失败
  }

  if (!code && status === 422) {
    code = 'VALIDATION_ERROR';
  } else if (!code && status === 413) {
    code = 'UPLOAD_TOO_LARGE';
  } else if (!code && status >= 500) {
    code = 'INTERNAL_ERROR';
  }

  const message = mapApiErrorMessage({ status, code, detail: rawDetail, path });
  return new ApiError(message, {
    status,
    code,
    rawDetail: typeof rawDetail === 'string' ? rawDetail : undefined,
    path
  });
}

async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(API_BASE + path, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(mapApiErrorMessage({ status: 0, code: 'NETWORK_ERROR', path }), {
      status: 0,
      code: 'NETWORK_ERROR',
      path
    });
  }
}

async function getJson<T>(path: string): Promise<T> {
  const response = await apiFetch(path, { cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, path);
  return response.json() as Promise<T>;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const response = await apiFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw await readApiError(response, path);
  return response.json() as Promise<T>;
}

async function patchJson<T>(path: string, body: unknown): Promise<T> {
  const response = await apiFetch(path, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw await readApiError(response, path);
  return response.json() as Promise<T>;
}

async function putJson<T>(path: string, body: unknown): Promise<T> {
  const response = await apiFetch(path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw await readApiError(response, path);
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
  const response = await apiFetch(path, { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response, path);
}

export async function deleteChapter(projectId: string, chapterId: string): Promise<void> {
  const path = '/api/projects/' + encodeURIComponent(projectId) + '/chapters/' + encodeURIComponent(chapterId);
  const response = await apiFetch(path, { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response, path);
}

export async function deleteMaterialLibrary(libraryId: string): Promise<void> {
  const path = '/api/materials/libraries/' + encodeURIComponent(libraryId);
  const response = await apiFetch(path, { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response, path);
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

  const response = await apiFetch('/api/materials/import-upload', {
    method: 'POST',
    body: formData
  });
  if (!response.ok) throw await readApiError(response, '/api/materials/import-upload');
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
    const response = await apiFetch(base, { method: 'POST' });
    if (!response.ok) throw await readApiError(response, base);
    return response.json() as Promise<{ status: string }>;
  }
  const response = await apiFetch(base, { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response, base);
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
      cb.onError(mapApiErrorMessage({ status: 504, code: 'DSH_TIMEOUT', path: '/api/chat/messages/stream' }));
    }, WATCHDOG_MS);
  };
  const disarmWatchdog = () => {
    if (watchdog) { clearTimeout(watchdog); watchdog = null; }
  };

  let settled = false;
  try {
    armWatchdog();
    const response = await apiFetch('/api/chat/messages/stream', {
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
    if (!response.ok) {
      throw await readApiError(response, '/api/chat/messages/stream');
    }
    if (!response.body) {
      throw new ApiError(mapApiErrorMessage({ status: 500, code: 'INTERNAL_ERROR', path: '/api/chat/messages/stream' }), {
        status: 500,
        code: 'INTERNAL_ERROR',
        path: '/api/chat/messages/stream'
      });
    }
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
          if (type === 'error' && (json.error || json.code)) {
            settled = true;
            const errMsg = mapApiErrorMessage({
              status: typeof json.status === 'number' ? json.status : 500,
              code: typeof json.code === 'string' ? json.code : undefined,
              detail: json.error,
              path: '/api/chat/messages/stream'
            });
            cb.onError(errMsg);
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
    cb.onError(getReadableErrorMessage(e));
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
  const response = await apiFetch(path, { cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw await readApiError(response, path);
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
  const response = await apiFetch(path, { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response, path);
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
  const response = await apiFetch(path, { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response, path);
}

// --- 关系 ---
export async function listRelationships(projectId: string): Promise<CharacterRelationship[]> {
  return getJson<CharacterRelationship[]>(PROJECT_BASE(projectId) + '/relationships');
}

// --- 章纲 ---
export async function getChapterOutline(projectId: string, chapterId: string): Promise<ChapterOutline | null> {
  const path = PROJECT_BASE(projectId) + '/chapters/' + encodeURIComponent(chapterId) + '/outline';
  const response = await apiFetch(path, { cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw await readApiError(response, path);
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
  const response = await apiFetch(path, { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response, path);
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
  const response = await apiFetch('/api/styles/extract-upload', {
    method: 'POST',
    body: form
  });
  if (!response.ok) throw await readApiError(response, '/api/styles/extract-upload');
  return (await response.json()) as StyleProfileDetail;
}

export async function deleteStyleProfile(profileId: string): Promise<void> {
  const path = '/api/styles/profiles/' + encodeURIComponent(profileId);
  const response = await apiFetch(path, { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response, path);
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
  const response = await apiFetch(path, { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response, path);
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
  const response = await apiFetch('/api/llm/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw await readApiError(response, '/api/llm/settings');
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

// ─── v1.1 WT-3 / WT-4 共享契约：对话分页、单章/整书导出、记忆同步状态 ───

export async function fetchChatMessages(
  projectId: string,
  opts?: { conversationId?: string; before?: string; limit?: number }
): Promise<ChatMessagesPage> {
  const params = new URLSearchParams();
  params.set('projectId', projectId);
  if (opts?.conversationId) params.set('conversationId', opts.conversationId);
  if (opts?.before) params.set('before', opts.before);
  if (typeof opts?.limit === 'number') params.set('limit', String(opts.limit));
  return getJson<ChatMessagesPage>('/api/chat/messages?' + params.toString());
}

export async function getChapterMemorySyncStatus(
  projectId: string,
  chapterId: string
): Promise<{
  status: MemorySyncStatus;
  updatedAt?: string;
  error?: string | null;
}> {
  const path =
    PROJECT_BASE(projectId) +
    '/chapters/' +
    encodeURIComponent(chapterId) +
    '/memory-sync-status';
  const response = await apiFetch(path, { cache: 'no-store' });
  if (response.status === 404) {
    return { status: 'idle' };
  }
  if (!response.ok) throw await readApiError(response, path);
  const data = (await response.json()) as ChapterMemorySyncStatus;
  return {
    status: data.status ?? 'idle',
    updatedAt: data.updatedAt,
    error: data.error ?? null
  };
}

export function sanitizeExportFilename(rawName: string, fallback = 'untitled-novel'): string {
  const cleaned = (rawName || '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80)
    .replace(/^[.\s]+|[.\s]+$/g, '');
  return cleaned || fallback;
}

export function parseContentDispositionFilename(
  headerValue: string | null,
  fallback: string
): string {
  if (!headerValue) return fallback;
  const utf8Match = headerValue.match(/filename\*\s*=\s*UTF-8''([^;\s]+)/i);
  if (utf8Match?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1].replace(/^["']|["']$/g, ''));
      if (decoded.trim()) return decoded.trim();
    } catch {
      // 回退普通 filename 解析
    }
  }
  const basicMatch = headerValue.match(/filename\s*=\s*"?([^";]+)"?/i);
  if (basicMatch?.[1]?.trim()) {
    return basicMatch[1].trim();
  }
  return fallback;
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => window.URL.revokeObjectURL(url), 1000);
}

export async function downloadProjectExport(
  projectId: string,
  opts: { format: 'txt' | 'md'; includeVolumes?: boolean; skipEmpty?: boolean }
): Promise<{ filename: string; chapterCount: number; totalChars: number }> {
  const params = new URLSearchParams();
  params.set('format', opts.format);
  if (typeof opts.includeVolumes === 'boolean') {
    params.set('includeVolumes', String(opts.includeVolumes));
  }
  if (typeof opts.skipEmpty === 'boolean') {
    params.set('skipEmpty', String(opts.skipEmpty));
  }
  const path = PROJECT_BASE(projectId) + '/export?' + params.toString();
  try {
    const response = await apiFetch(path, { cache: 'no-store' });
    if (!response.ok) {
      throw await readApiError(response, path);
    }
    const filename = parseContentDispositionFilename(
      response.headers.get('Content-Disposition'),
      `untitled-novel.${opts.format}`
    );
    const chapterCount = Number(response.headers.get('X-Export-Chapter-Count') ?? '0') || 0;
    const totalChars = Number(response.headers.get('X-Export-Total-Chars') ?? '0') || 0;
    const blob = await response.blob();
    triggerBrowserDownload(blob, filename);
    emitLocalEvent('export_completed', {
      scope: 'book',
      format: opts.format,
      ok: true,
      chapter_count: chapterCount,
      total_chars: totalChars
    });
    return { filename, chapterCount, totalChars };
  } catch (error) {
    emitLocalEvent('export_completed', {
      scope: 'book',
      format: opts.format,
      ok: false,
      chapter_count: 0,
      total_chars: 0,
      error_code: isApiError(error) ? error.code : 'UNKNOWN'
    });
    throw error;
  }
}

export async function downloadChapterExport(
  projectId: string,
  chapterId: string,
  format: 'txt' | 'md'
): Promise<{ filename: string }> {
  const path =
    PROJECT_BASE(projectId) +
    '/chapters/' +
    encodeURIComponent(chapterId) +
    '/export?format=' +
    encodeURIComponent(format);
  try {
    const response = await apiFetch(path, { cache: 'no-store' });
    if (!response.ok) {
      throw await readApiError(response, path);
    }
    const filename = parseContentDispositionFilename(
      response.headers.get('Content-Disposition'),
      `untitled-chapter.${format}`
    );
    const totalChars = Number(response.headers.get('X-Export-Total-Chars') ?? '0') || 0;
    const blob = await response.blob();
    triggerBrowserDownload(blob, filename);
    emitLocalEvent('export_completed', {
      scope: 'chapter',
      format,
      ok: true,
      chapter_count: 1,
      total_chars: totalChars
    });
    return { filename };
  } catch (error) {
    emitLocalEvent('export_completed', {
      scope: 'chapter',
      format,
      ok: false,
      chapter_count: 0,
      total_chars: 0,
      error_code: isApiError(error) ? error.code : 'UNKNOWN'
    });
    throw error;
  }
}

/** 断网兜底：直接从本地编辑器内容生成 UTF-8 文本文件下载（OPS C-18）。 */
export function downloadLocalTextExport(
  title: string,
  content: string,
  format: 'txt' | 'md'
): { filename: string } {
  const safeBase = sanitizeExportFilename(title, 'untitled-chapter');
  const filename = `${safeBase}.${format}`;
  const normalizedContent = (content || '').replace(/\r\n?/g, '\n').trim();
  const body =
    format === 'md'
      ? normalizedContent
        ? `### ${title || '未命名章节'}\n\n${normalizedContent}\n`
        : `### ${title || '未命名章节'}\n`
      : normalizedContent
        ? `${title || '未命名章节'}\n\n${normalizedContent}\n`
        : `${title || '未命名章节'}\n`;
  const mime = format === 'md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8';
  if (typeof Blob !== 'undefined') {
    triggerBrowserDownload(new Blob([body], { type: mime }), filename);
  }
  emitLocalEvent('export_completed', {
    scope: 'chapter',
    format,
    ok: true,
    chapter_count: 1,
    total_chars: normalizedContent.length
  });
  return { filename };
}

// ─── OPS §3 本地隐私优先轻量事件 Hook（纯本地记录，绝不外传任何网络请求）───

export type LocalEventPayloads = {
  llm_config_saved: {
    preset: string;
    protocol: string;
    has_key: boolean;
    key_source: string;
  };
  llm_unconfigured_blocked: {
    feature: 'summary' | 'consistency' | 'qa' | 'diagnose' | 'fusion' | 'style';
    entry_action_clicked?: boolean;
  };
  llm_protocol_unsupported: {
    protocol: string;
    feature: string;
  };
  chapter_autosave_result: {
    trigger: 'autosave' | 'shortcut' | 'manual' | 'flush';
    ok: boolean;
    http_status: number;
    latency_ms: number;
    error_code?: string;
  };
  chapter_draft_recovered: {
    action: 'restore' | 'discard';
    age_sec: number;
  };
  chapter_lock_blocked: {
    source: 'editor_ui' | 'rest_patch' | 'mcp_tool';
    action: 'edit' | 'ai_write' | 'delete';
  };
  chat_generation_stopped: {
    had_partial_text: boolean;
    partial_char_count: number;
    copied_after_stop?: boolean;
  };
  memory_sync_completed: {
    status: 'synced' | 'skipped_unconfigured' | 'skipped_newer_dsh' | 'failed';
    latency_ms: number;
    error_code?: string;
  };
  export_completed: {
    scope: 'book' | 'chapter';
    format: 'txt' | 'md';
    ok: boolean;
    chapter_count: number;
    total_chars: number;
    error_code?: string;
  };
  security_guard_triggered: {
    guard: 'ssrf' | 'key_origin' | 'local_path' | 'upload_limit' | 'upload_ext' | 'idor' | 'mcp_enum' | 'yaml_invalid';
    http_status: number;
  };
};

export type LocalEventName = keyof LocalEventPayloads;

export type LocalEventRecord<K extends LocalEventName = LocalEventName> = {
  event: K;
  ts: string;
  payload: LocalEventPayloads[K];
};

const MAX_LOCAL_EVENTS = 200;
const localEventBuffer: LocalEventRecord[] = [];

const ALLOWED_KEYS_BY_EVENT: Record<LocalEventName, ReadonlyArray<string>> = {
  llm_config_saved: ['preset', 'protocol', 'has_key', 'key_source'],
  llm_unconfigured_blocked: ['feature', 'entry_action_clicked'],
  llm_protocol_unsupported: ['protocol', 'feature'],
  chapter_autosave_result: ['trigger', 'ok', 'http_status', 'latency_ms', 'error_code'],
  chapter_draft_recovered: ['action', 'age_sec'],
  chapter_lock_blocked: ['source', 'action'],
  chat_generation_stopped: ['had_partial_text', 'partial_char_count', 'copied_after_stop'],
  memory_sync_completed: ['status', 'latency_ms', 'error_code'],
  export_completed: ['scope', 'format', 'ok', 'chapter_count', 'total_chars', 'error_code'],
  security_guard_triggered: ['guard', 'http_status']
};

/**
 * 纯本地隐私优先轻量埋点：仅写入内存环形缓冲与本地调试日志，严禁发送任何外部请求，
 * 并通过白名单字段过滤确保绝不记录书名、正文、提示词、API Key 或本地绝对路径。
 */
export function emitLocalEvent<K extends LocalEventName>(
  event: K,
  payload: LocalEventPayloads[K]
): void {
  const allowed = ALLOWED_KEYS_BY_EVENT[event];
  const sanitized: Record<string, string | number | boolean> = {};
  for (const key of allowed) {
    const val = (payload as Record<string, unknown>)[key];
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      sanitized[key] = val;
    }
  }
  const record: LocalEventRecord<K> = {
    event,
    ts: new Date().toISOString(),
    payload: sanitized as LocalEventPayloads[K]
  };
  localEventBuffer.push(record);
  if (localEventBuffer.length > MAX_LOCAL_EVENTS) {
    localEventBuffer.shift();
  }
  if (typeof window !== 'undefined') {
    (window as unknown as { __writerAgentLocalEvents?: LocalEventRecord[] }).__writerAgentLocalEvents = localEventBuffer;
  }
  if (typeof console !== 'undefined' && typeof console.debug === 'function') {
    console.debug('[writeragent:event]', record.event, record.payload);
  }
}

export function getLocalEvents(): ReadonlyArray<LocalEventRecord> {
  return localEventBuffer.slice();
}

export function clearLocalEvents(): void {
  localEventBuffer.length = 0;
}



