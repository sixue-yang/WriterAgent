import type {
  ChapterMemorySyncStatus,
  ChapterOutline,
  ChapterPacingRole,
  ChapterSummary as WorkspaceChapterSummary,
  CharacterCard,
  CharacterRelationship,
  CharacterState,
  ChatMessagesPage,
  ConversationSummary,
  EditorReviewGetResponse,
  EditorReviewRunResponse,
  FeatureFlags,
  FeatureFlagsUpdatePayload,
  Foreshadow,
  ForeshadowSyncAction,
  ForeshadowingEventRecord,
  LocalStatsResponse,
  LoreEntry,
  MemorySyncStatus,
  PlagiarismGuardReport,
  PlagiarismLevel,
  PlagiarismMatch,
  PolishIntensity,
  RevisionDiffResponse,
  RevisionProvenance,
  RevisionRecordSummary,
  RevisionsPageResponse,
  SourceExtractCommitPayload,
  SourceExtractCommitResponse,
  SourceExtractMode,
  SourceExtractPreviewResponse,
  StoryAssetSummary,
  TimelineEvent,
  TxtImportCommitPayload,
  TxtImportPreviewResponse,
  Volume,
  WorkspaceContext,
  WorkspaceSnapshot,
  WritingParams,
  WritingParamsOverride,
  WritingParamsOverridePatch,
  WritingParamsResponse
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
  volumeId?: string | null;
};

export type ChapterUpdatePayload = {
  title?: string;
  content?: string;
  chapterOrder?: number;
  status?: WorkspaceSnapshot['chapters'][number]['status'];
  volumeId?: string | null;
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
  isStarred?: boolean;
  painPoints?: string[];
  sourceType?: string;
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
  readonly extra?: Record<string, unknown>;

  constructor(
    message: string,
    opts: {
      status: number;
      code?: string;
      rawDetail?: string;
      path?: string;
      extra?: Record<string, unknown>;
    }
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = opts.status;
    this.code = opts.code;
    this.rawDetail = opts.rawDetail;
    this.path = opts.path;
    this.extra = opts.extra;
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
 * 统一将后端结构化错误码与 HTTP 状态映射为 OPS v1.3 核定的人话提示文案（全站 34 项锁定错误码）。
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
    // ── v1.1 沿用错误码（13 项）──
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
      return '仅支持导出 txt、md、docx 或设定集格式';
    case 'UPLOAD_INVALID_TYPE':
    case 'UPLOAD_TYPE_INVALID':
      if (path?.includes('/extract-from-source')) {
        return '仅支持上传 .txt、.md 或 .docx 标杆原文文件';
      }
      if (path?.includes('/styles/')) {
        return '仅支持上传 .txt 或 .md 样章文件';
      }
      if (path?.includes('/import-txt')) {
        return '仅支持上传 .txt 格式文本文件';
      }
      return '仅支持上传 .json 格式素材包';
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

    // ── v1.2 新增锁定错误码（14 项，逐字对齐 ARCH RFC §3.1 与 OPS v1.0.0 §3.2）──
    case 'SEGMENT_NOT_FOUND':
      return '未在当前正文中找到要修改的段落，可能正文刚被改动过';
    case 'SEGMENT_AMBIGUOUS':
      return '这段内容在文中出现了多处，请多选中前后几句再精修';
    case 'WORD_COUNT_DROP_GUARD':
      return '新稿字数比原文少了超过 40%，为防误覆已转为待审修订稿';
    case 'REVISION_CONFLICT':
      if (path?.includes('/rollback')) {
        return '应用该修订后你又手动修改过正文，回滚将覆盖这些新改动';
      }
      if (path?.includes('/polish-annotation')) {
        return '正文已改动导致原段落位置变化，请重新审稿后再精修';
      }
      return '正文在生成修订稿后已被修改，无法自动精准替换';
    case 'REVISION_INVALID_STATE':
      return '这条修订记录状态已更新，当前无法重复执行该操作';
    case 'REVISION_ROLLBACK_UNAVAILABLE':
      return '这条早期修订缺少应用前原文快照，暂不支持一键回滚';
    case 'RELATIONSHIP_SELF_LOOP':
      return '不能将角色与自己建立关系，请选择另一位角色';
    case 'RELATIONSHIP_DUPLICATE':
      return '这两位角色之间已有同类型关系，可直接编辑原关系';
    case 'LORE_INVALID_CATEGORY':
      return '词条分类无效，请选择战力、道具、势力、地理、铁律或其他';
    case 'EXPORT_PATH_FORBIDDEN':
      return '导出文件名不能包含路径符号，请仅填写纯文件名后重试';
    case 'IMPORT_ENCODING_UNSUPPORTED':
      return '暂无法识别该文件的字符编码，请用记事本另存为 UTF-8 后重传';
    case 'IMPORT_EMPTY_FILE':
      return '文件内容为空，没有检测到可导入的小说正文';
    case 'IMPORT_CHAPTER_LIMIT_EXCEEDED':
      return '单次导入不能超过 2000 章，建议按分卷拆分成多个文件导入';
    case 'IMPORT_PREVIEW_EXPIRED':
      return '本次导入预览已过期，请重新选择文件生成预览';

    // ── v1.3 新增锁定错误码（7 项，逐字对齐 ARCH RFC v1.1.0 §3.1 与 OPS v1.0.0 §3.2）──
    case 'SOURCE_TEXT_TOO_SHORT':
      return '参考原文不足 150 字，请上传或粘贴更完整的样章片段后再提炼';
    case 'EXTRACT_PREVIEW_EXPIRED':
      return '本次提炼预览已过期，请重新上传原文生成预览';
    case 'MATERIAL_INVALID_CATEGORY':
      return '素材分类无效，请从六大标准文笔分类中重新选择';
    case 'WRITING_PARAMS_INVALID':
      return '创作参数设置无效，请重新选择叙事视角或平台节奏';
    case 'CHAPTER_TOO_SHORT_FOR_REVIEW':
      return '当前章节不足 100 字，先多写几段再请主编审稿吧';
    case 'EDITOR_REVIEW_ANNOTATION_NOT_FOUND':
      return '未找到对应的审稿批注，请刷新审稿单后重试';
    case 'FEATURE_DISABLED':
      return '该功能已在设置中被关闭，如需使用请先前往开启';

    // ── 通用网络 / 超时 / 内部兜底 ──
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
  let extra: Record<string, unknown> | undefined;
  try {
    const text = await response.text();
    if (text) {
      try {
        const data = JSON.parse(text) as Record<string, unknown>;
        if (typeof data.code === 'string' && data.code.trim()) {
          code = data.code.trim();
        }
        rawDetail = data.detail ?? data.message ?? data.error;
        extra = data;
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
    path,
    extra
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

export async function getWorkspace(
  projectId = 'demo-project',
  opts?: { includeChapterContent?: boolean }
) {
  const params = new URLSearchParams();
  params.set('project_id', projectId);
  if (typeof opts?.includeChapterContent === 'boolean') {
    params.set('include_chapter_content', String(opts.includeChapterContent));
  }
  return getJson<WorkspaceSnapshot>('/api/workspace?' + params.toString());
}

/** v1.2 M2-4：按章懒加载完整正文（校验跨项目归属）。 */
export async function getChapterDetail(
  projectId: string,
  chapterId: string
): Promise<WorkspaceChapterSummary> {
  return getJson<WorkspaceChapterSummary>(
    '/api/projects/' +
      encodeURIComponent(projectId) +
      '/chapters/' +
      encodeURIComponent(chapterId)
  );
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
  chapterId?: string | null;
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

export async function runFusionRevision(
  sourceText: string,
  paragraphIds: string[],
  userGoal: string,
  libraryIds: string[],
  context: WorkspaceContext,
  opts?: {
    contextBefore?: string;
    contextAfter?: string;
    polishIntensity?: PolishIntensity;
    styleProfileId?: string;
    reviewAdvice?: string;
  }
) {
  return postJson<FusionWorkflowResponse>('/api/workflows/fusion-revision', {
    projectId: context.projectId,
    chapterId: context.chapterId,
    sourceText,
    paragraphIds,
    userGoal,
    libraryIds,
    context,
    ...(opts?.contextBefore ? { contextBefore: opts.contextBefore } : {}),
    ...(opts?.contextAfter ? { contextAfter: opts.contextAfter } : {}),
    ...(opts?.polishIntensity ? { polishIntensity: opts.polishIntensity } : {}),
    ...(opts?.styleProfileId ? { styleProfileId: opts.styleProfileId } : {}),
    ...(opts?.reviewAdvice ? { reviewAdvice: opts.reviewAdvice } : {})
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

export type WorkspaceDomainsUpdateEvent = {
  kind: string;
  domains: string[];
  targetId?: string;
  targetTitle?: string;
};

export type ChatStreamCallbacks = {
  onUserMessage?: (message: ChatStreamMessage, conversationId: string) => void;
  onStatus?: (phase: string) => void;
  onThinking?: (text: string) => void;
  onToolCall?: (step: ChatToolStep) => void;
  onToolResult?: (step: ChatToolStep) => void;
  onWorkspaceUpdate?: (kind: string, workspace: WorkspaceSnapshot) => void;
  /** v1.2 轻量 SSE 变更域事件回调（RFC §3.4，单帧 < 2 KB）。 */
  onWorkspaceDomainsUpdate?: (event: WorkspaceDomainsUpdateEvent) => void;
  onDelta: (delta: string) => void;
  onDone: (assistantMessage: ChatStreamMessage, workspace: WorkspaceSnapshot) => void;
  onError: (message: string) => void;
  signal?: AbortSignal;
};

/**
 * T-03 SSE 帧切分器：同时兼容 `\r\n\r\n` 与 `\n\n` 分隔符；
 * `flush = true` 时吐出缓冲区末尾无空行收尾的残余帧（杜绝流尾 done/error 静默丢失）。
 */
export function consumeSseBuffer(
  rawBuffer: string,
  flush = false
): { frames: string[]; rest: string } {
  const normalized = rawBuffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const parts = normalized.split('\n\n');
  const rest = flush ? '' : (parts.pop() ?? '');
  const frames = parts.filter((frame) => frame.trim().length > 0);
  if (flush && rest.trim().length > 0) {
    frames.push(rest);
  }
  return { frames, rest: flush ? '' : rest };
}

/** 从单个 SSE 帧中提取 `data:` 负载（支持多行 `data:` 与有无空格前缀）。 */
export function parseSseFrameData(frame: string): string | null {
  const dataLines: string[] = [];
  for (const line of frame.split('\n')) {
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''));
    }
  }
  if (dataLines.length === 0) return null;
  return dataLines.join('\n');
}

/**
 * 流式聊天（DeepSeek Harness + MCP）：消费 SSE 事件流。
 * T-03：兼容 `\r\n\r\n` 与 `\n\n`、并在流结束时 flush 残余帧。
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
  const processFrames = (frames: string[]) => {
    for (const ev of frames) {
      const payloadText = parseSseFrameData(ev);
      if (!payloadText) continue;
      try {
        const json = JSON.parse(payloadText) as Record<string, unknown>;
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
        } else if (type === 'workspace_update') {
          if (Array.isArray(json.domains)) {
            const domains = json.domains.filter((item): item is string => typeof item === 'string');
            cb.onWorkspaceDomainsUpdate?.({
              kind: String(json.kind ?? ''),
              domains,
              targetId: typeof json.targetId === 'string' ? json.targetId : undefined,
              targetTitle: typeof json.targetTitle === 'string' ? json.targetTitle : undefined
            });
          } else if (json.workspace) {
            cb.onWorkspaceUpdate?.(String(json.kind ?? ''), json.workspace as WorkspaceSnapshot);
          }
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
  };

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
      if (done) {
        buffer += decoder.decode();
        const tail = consumeSseBuffer(buffer, true);
        if (tail.frames.length > 0) {
          processFrames(tail.frames);
        }
        break;
      }
      armWatchdog();
      buffer += decoder.decode(value, { stream: true });
      const consumed = consumeSseBuffer(buffer, false);
      buffer = consumed.rest;
      if (consumed.frames.length > 0) {
        processFrames(consumed.frames);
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

/** 别名导出：兼容 PRD/RFC 文档中的 `streamDshChat` 命名。 */
export const streamDshChat = sendChatMessageStream;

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

export type ForeshadowingEvent = ForeshadowingEventRecord;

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

// --- 关系（v1.2 补齐 CRUD） ---
export async function listRelationships(projectId: string): Promise<CharacterRelationship[]> {
  return getJson<CharacterRelationship[]>(PROJECT_BASE(projectId) + '/relationships');
}

export async function createRelationship(
  projectId: string,
  payload: Partial<CharacterRelationship>
): Promise<CharacterRelationship> {
  return postJson<CharacterRelationship>(PROJECT_BASE(projectId) + '/relationships', payload);
}

export async function updateRelationship(
  projectId: string,
  relationshipId: string,
  payload: Partial<CharacterRelationship>
): Promise<CharacterRelationship> {
  return putJson<CharacterRelationship>(
    PROJECT_BASE(projectId) + '/relationships/' + encodeURIComponent(relationshipId),
    payload
  );
}

export async function deleteRelationship(
  projectId: string,
  relationshipId: string
): Promise<void> {
  const path = PROJECT_BASE(projectId) + '/relationships/' + encodeURIComponent(relationshipId);
  const response = await apiFetch(path, { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response, path);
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

// ===== v1.2 M2-1：跨章有效角色状态 / 时间线 / 世界词条 / 伏笔事件审批 =====

export async function listEffectiveCharacterStates(
  projectId: string,
  opts?: { chapterOrder?: number; characterIds?: string[] }
): Promise<CharacterState[]> {
  const params = new URLSearchParams();
  if (typeof opts?.chapterOrder === 'number') {
    params.set('chapterOrder', String(opts.chapterOrder));
  }
  if (opts?.characterIds && opts.characterIds.length > 0) {
    params.set('characterIds', opts.characterIds.join(','));
  }
  const qs = params.toString();
  return getJson<CharacterState[]>(
    PROJECT_BASE(projectId) + '/character-states/effective' + (qs ? '?' + qs : '')
  );
}

export async function listTimelineEvents(
  projectId: string,
  opts?: { chapterOrderMax?: number }
): Promise<TimelineEvent[]> {
  const params = new URLSearchParams();
  if (typeof opts?.chapterOrderMax === 'number') {
    params.set('chapterOrderMax', String(opts.chapterOrderMax));
  }
  const qs = params.toString();
  return getJson<TimelineEvent[]>(PROJECT_BASE(projectId) + '/timeline' + (qs ? '?' + qs : ''));
}

export async function createTimelineEvent(
  projectId: string,
  payload: Partial<TimelineEvent>
): Promise<TimelineEvent> {
  return postJson<TimelineEvent>(PROJECT_BASE(projectId) + '/timeline', payload);
}

export async function updateTimelineEvent(
  projectId: string,
  eventId: string,
  payload: Partial<TimelineEvent>
): Promise<TimelineEvent> {
  return putJson<TimelineEvent>(
    PROJECT_BASE(projectId) + '/timeline/' + encodeURIComponent(eventId),
    payload
  );
}

export async function deleteTimelineEvent(projectId: string, eventId: string): Promise<void> {
  const path = PROJECT_BASE(projectId) + '/timeline/' + encodeURIComponent(eventId);
  const response = await apiFetch(path, { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response, path);
}

export async function listLoreEntries(
  projectId: string,
  opts?: { category?: string; q?: string; coreOnly?: boolean; limit?: number }
): Promise<LoreEntry[]> {
  const params = new URLSearchParams();
  if (opts?.category) params.set('category', opts.category);
  if (opts?.q) params.set('q', opts.q);
  if (typeof opts?.coreOnly === 'boolean') params.set('coreOnly', String(opts.coreOnly));
  if (typeof opts?.limit === 'number') params.set('limit', String(opts.limit));
  const qs = params.toString();
  return getJson<LoreEntry[]>(PROJECT_BASE(projectId) + '/lore' + (qs ? '?' + qs : ''));
}

export async function createLoreEntry(
  projectId: string,
  payload: Partial<LoreEntry>
): Promise<LoreEntry> {
  return postJson<LoreEntry>(PROJECT_BASE(projectId) + '/lore', payload);
}

export async function updateLoreEntry(
  projectId: string,
  entryId: string,
  payload: Partial<LoreEntry>
): Promise<LoreEntry> {
  return putJson<LoreEntry>(
    PROJECT_BASE(projectId) + '/lore/' + encodeURIComponent(entryId),
    payload
  );
}

export async function deleteLoreEntry(projectId: string, entryId: string): Promise<void> {
  const path = PROJECT_BASE(projectId) + '/lore/' + encodeURIComponent(entryId);
  const response = await apiFetch(path, { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response, path);
}

export async function resolveForeshadowEventSync(
  projectId: string,
  eventId: string,
  payload: { action: ForeshadowSyncAction; foreshadowId?: string }
): Promise<{
  status?: string;
  event?: ForeshadowingEventRecord;
  foreshadow?: Foreshadow | null;
}> {
  return postJson<{
    status?: string;
    event?: ForeshadowingEventRecord;
    foreshadow?: Foreshadow | null;
  }>(
    PROJECT_BASE(projectId) +
      '/foreshadowing-events/' +
      encodeURIComponent(eventId) +
      '/resolve-sync',
    payload
  );
}

// ===== v1.2 M2-2：段落级补丁、结构化 Diff、修订分页与应用/拒绝/回滚 =====

export type SegmentPatchItem = {
  mode: 'paragraph_index' | 'anchor_text';
  paragraphIndex?: number;
  anchorText?: string;
  contextBefore?: string;
  contextAfter?: string;
  replacementText: string;
};

export type PatchChapterSegmentPayload = {
  mode?: 'paragraph_index' | 'anchor_text';
  paragraphIndex?: number;
  anchorText?: string;
  contextBefore?: string;
  contextAfter?: string;
  replacementText?: string;
  patches?: SegmentPatchItem[];
  reason?: string;
  applyMode?: 'candidate' | 'direct';
};

export type PatchChapterSegmentResponse = {
  ok: boolean;
  revision: RevisionRecordSummary;
  diff: RevisionDiffResponse;
  applied: boolean;
  chapter?: WorkspaceChapterSummary;
};

/**
 * 将 FastAPI `RevisionDiffResponse`（canonical 字段 `originalParagraphs`/`revisedParagraphs`/`op`/`paragraphIndex`/`originalText`/`revisedText`/`hunkCount`）
 * 统一归一化为前端 Diff 面板结构（兼容已归一化结构，避免前后端字段名差异导致运行时异常）。
 */
export function normalizeRevisionDiffResponse(raw: RevisionDiffResponse): RevisionDiffResponse {
  const rawRecord = raw as unknown as Record<string, unknown>;
  const paragraphsBefore = Array.isArray(raw.paragraphsBefore)
    ? raw.paragraphsBefore
    : Array.isArray(raw.originalParagraphs)
      ? raw.originalParagraphs
      : Array.isArray(rawRecord.original_paragraphs)
        ? (rawRecord.original_paragraphs as string[])
        : [];
  const paragraphsAfter = Array.isArray(raw.paragraphsAfter)
    ? raw.paragraphsAfter
    : Array.isArray(raw.revisedParagraphs)
      ? raw.revisedParagraphs
      : Array.isArray(rawRecord.revised_paragraphs)
        ? (rawRecord.revised_paragraphs as string[])
        : [];

  const rawHunks = Array.isArray(raw.hunks) ? raw.hunks : [];
  const normalizedHunks = rawHunks.map((hunk, idx) => {
    const h = hunk as unknown as Record<string, unknown>;
    const oldParagraphs = Array.isArray(hunk.oldParagraphs)
      ? hunk.oldParagraphs
      : Array.isArray(hunk.originalParagraphs)
        ? hunk.originalParagraphs
        : Array.isArray(h.original_paragraphs)
          ? (h.original_paragraphs as string[])
          : [];
    const newParagraphs = Array.isArray(hunk.newParagraphs)
      ? hunk.newParagraphs
      : Array.isArray(hunk.revisedParagraphs)
        ? hunk.revisedParagraphs
        : Array.isArray(h.revised_paragraphs)
          ? (h.revised_paragraphs as string[])
          : [];
    const oldText =
      typeof hunk.oldText === 'string'
        ? hunk.oldText
        : typeof hunk.originalText === 'string'
          ? hunk.originalText
          : typeof h.original_text === 'string'
            ? h.original_text
            : oldParagraphs.join('\n\n');
    const newText =
      typeof hunk.newText === 'string'
        ? hunk.newText
        : typeof hunk.revisedText === 'string'
          ? hunk.revisedText
          : typeof h.revised_text === 'string'
            ? h.revised_text
            : newParagraphs.join('\n\n');
    const startParagraph =
      typeof hunk.startParagraph === 'number'
        ? hunk.startParagraph
        : typeof hunk.paragraphIndex === 'number'
          ? hunk.paragraphIndex
          : typeof hunk.origStart === 'number'
            ? hunk.origStart + 1
            : idx + 1;
    const endParagraph =
      typeof hunk.endParagraph === 'number'
        ? hunk.endParagraph
        : typeof hunk.origEnd === 'number'
          ? Math.max(startParagraph, hunk.origEnd)
          : Math.max(startParagraph, startParagraph + Math.max(0, oldParagraphs.length - 1));
    const kind =
      hunk.kind ??
      hunk.op ??
      (oldParagraphs.length === 0 ? 'insert' : newParagraphs.length === 0 ? 'delete' : 'replace');

    const rawPlagiarismLevel = (hunk.plagiarismLevel ?? h.plagiarism_level) as PlagiarismLevel | undefined;
    const rawPlagiarismMatches = (
      Array.isArray(hunk.plagiarismMatches)
        ? hunk.plagiarismMatches
        : Array.isArray(h.plagiarism_matches)
          ? h.plagiarism_matches
          : undefined
    ) as PlagiarismMatch[] | undefined;

    return {
      ...hunk,
      id: hunk.id || `hunk-${idx + 1}`,
      hunkIndex: typeof hunk.hunkIndex === 'number' ? hunk.hunkIndex : idx,
      kind,
      op: hunk.op ?? kind,
      startParagraph,
      endParagraph,
      oldParagraphs,
      newParagraphs,
      originalParagraphs: oldParagraphs,
      revisedParagraphs: newParagraphs,
      oldText,
      newText,
      originalText: oldText,
      revisedText: newText,
      contextBefore: Array.isArray(hunk.contextBefore) ? hunk.contextBefore : [],
      contextAfter: Array.isArray(hunk.contextAfter) ? hunk.contextAfter : [],
      ...(rawPlagiarismLevel ? { plagiarismLevel: rawPlagiarismLevel } : {}),
      ...(rawPlagiarismMatches ? { plagiarismMatches: rawPlagiarismMatches } : {})
    };
  });

  const rawStats = (raw.stats ?? {}) as RevisionDiffResponse['stats'];
  const totalHunks =
    typeof rawStats.totalHunks === 'number'
      ? rawStats.totalHunks
      : typeof rawStats.hunkCount === 'number'
        ? rawStats.hunkCount
        : normalizedHunks.length;
  const provenance = (raw.provenance ?? rawRecord.provenance ?? null) as RevisionProvenance | null;
  const polishIntensity = (
    raw.polishIntensity ??
    rawRecord.polish_intensity ??
    provenance?.polishIntensity
  ) as PolishIntensity | undefined;

  return {
    ...raw,
    hunks: normalizedHunks,
    paragraphsBefore,
    paragraphsAfter,
    originalParagraphs: paragraphsBefore,
    revisedParagraphs: paragraphsAfter,
    ...(polishIntensity ? { polishIntensity } : {}),
    ...(provenance !== null ? { provenance } : {}),
    stats: {
      ...rawStats,
      originalChars: Number(rawStats.originalChars ?? 0),
      revisedChars: Number(rawStats.revisedChars ?? 0),
      deltaChars: Number(rawStats.deltaChars ?? 0),
      totalHunks,
      hunkCount: totalHunks
    }
  };
}

export async function patchChapterSegment(
  projectId: string,
  chapterId: string,
  payload: PatchChapterSegmentPayload
): Promise<PatchChapterSegmentResponse> {
  const res = await postJson<PatchChapterSegmentResponse>(
    PROJECT_BASE(projectId) + '/chapters/' + encodeURIComponent(chapterId) + '/patch-segment',
    payload
  );
  return {
    ...res,
    diff: normalizeRevisionDiffResponse(res.diff)
  };
}

export async function listRevisionsPage(
  projectId: string,
  opts?: { chapterId?: string; status?: string; before?: string; limit?: number }
): Promise<RevisionsPageResponse> {
  const params = new URLSearchParams();
  if (opts?.chapterId) params.set('chapterId', opts.chapterId);
  if (opts?.status) params.set('status', opts.status);
  if (opts?.before) params.set('before', opts.before);
  if (typeof opts?.limit === 'number') params.set('limit', String(opts.limit));
  const qs = params.toString();
  return getJson<RevisionsPageResponse>(
    PROJECT_BASE(projectId) + '/revisions' + (qs ? '?' + qs : '')
  );
}

export async function getRevisionDiff(
  projectId: string,
  revisionId: string
): Promise<RevisionDiffResponse> {
  const raw = await getJson<RevisionDiffResponse>(
    PROJECT_BASE(projectId) + '/revisions/' + encodeURIComponent(revisionId) + '/diff'
  );
  return normalizeRevisionDiffResponse(raw);
}

export async function applyRevision(
  projectId: string,
  revisionId: string,
  opts?: { acceptedHunkIds?: string[] | null; force?: boolean; forceOverwrite?: boolean }
): Promise<{ revision: RevisionRecordSummary; chapter: WorkspaceChapterSummary }> {
  return postJson<{ revision: RevisionRecordSummary; chapter: WorkspaceChapterSummary }>(
    PROJECT_BASE(projectId) + '/revisions/' + encodeURIComponent(revisionId) + '/apply',
    {
      acceptedHunkIds: opts?.acceptedHunkIds ?? null,
      force: Boolean(opts?.force),
      forceOverwrite: Boolean(opts?.forceOverwrite)
    }
  );
}

export async function rejectRevision(
  projectId: string,
  revisionId: string
): Promise<{ revision: RevisionRecordSummary }> {
  return postJson<{ revision: RevisionRecordSummary }>(
    PROJECT_BASE(projectId) + '/revisions/' + encodeURIComponent(revisionId) + '/reject',
    {}
  );
}

export async function rollbackRevision(
  projectId: string,
  revisionId: string,
  opts?: { force?: boolean; forceOverwrite?: boolean }
): Promise<{ revision: RevisionRecordSummary; chapter: WorkspaceChapterSummary }> {
  const effectiveForce = Boolean(opts?.force || opts?.forceOverwrite);
  return postJson<{ revision: RevisionRecordSummary; chapter: WorkspaceChapterSummary }>(
    PROJECT_BASE(projectId) + '/revisions/' + encodeURIComponent(revisionId) + '/rollback',
    { force: effectiveForce, forceOverwrite: effectiveForce }
  );
}

// ===== v1.2 M2-4：多会话管理与老书 .txt 自动分章导入 =====

export async function listConversations(projectId: string): Promise<ConversationSummary[]> {
  return getJson<ConversationSummary[]>(PROJECT_BASE(projectId) + '/conversations');
}

export async function createConversation(
  projectId: string,
  payload?: { title?: string }
): Promise<ConversationSummary> {
  return postJson<ConversationSummary>(PROJECT_BASE(projectId) + '/conversations', payload ?? {});
}

export async function renameConversation(
  projectId: string,
  conversationId: string,
  title: string
): Promise<ConversationSummary> {
  return patchJson<ConversationSummary>(
    PROJECT_BASE(projectId) + '/conversations/' + encodeURIComponent(conversationId),
    { title }
  );
}

export async function deleteConversation(
  projectId: string,
  conversationId: string
): Promise<{ status: string; activeConversationId: string }> {
  const path = PROJECT_BASE(projectId) + '/conversations/' + encodeURIComponent(conversationId);
  const response = await apiFetch(path, { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response, path);
  return response.json() as Promise<{ status: string; activeConversationId: string }>;
}

export async function previewImportTxt(
  file: File,
  opts?: { fallbackSplitChars?: number }
): Promise<TxtImportPreviewResponse> {
  const form = new FormData();
  form.append('file', file);
  if (typeof opts?.fallbackSplitChars === 'number') {
    form.append('fallbackSplitChars', String(opts.fallbackSplitChars));
  }
  const path = '/api/projects/import-txt/preview';
  const response = await apiFetch(path, {
    method: 'POST',
    body: form
  });
  if (!response.ok) throw await readApiError(response, path);
  return response.json() as Promise<TxtImportPreviewResponse>;
}

export async function commitImportTxt(
  payload: TxtImportCommitPayload
): Promise<WorkspaceSnapshot> {
  return postJson<WorkspaceSnapshot>('/api/projects/import-txt/commit', payload);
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
  plagiarismRisk: 'none' | 'safe' | 'low' | 'medium' | 'high';
  boundProfileId: string | null;
  boundProfileName: string | null;
  draftFingerprint: StyleFingerprint;
  targetFingerprint: StyleFingerprint | null;
  aiHits: Array<{
    pattern: string;
    count: number;
    advice: string;
    weight: number;
    tier?: 1 | 2 | 3;
    densityPer1k?: number;
    exempt?: boolean;
  }>;
  styleDeviations: Array<{ metric: string; draft: string; target: string; advice: string }>;
  plagiarismMatches: Array<{ paragraphIndex: number; snippet: string; sceneType: string }>;
  hotspotParagraphs: Array<{ index: number; preview: string; text: string; severity: number; reasons: string[] }>;
  /** v1.3 每千字归一化与统一防洗稿扩展字段（向后兼容） */
  effectiveChars?: number;
  weightedDensityPer1k?: number;
  scoringVersion?: string;
  plagiarismGuard?: PlagiarismGuardReport;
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
  opts: { format: 'txt' | 'md' | 'docx'; includeVolumes?: boolean; skipEmpty?: boolean }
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
  format: 'txt' | 'md' | 'docx'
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

/** v1.2 M2-4：设定集备份导出（.md / .json，零章节空书亦可导出设定集）。 */
export async function downloadStoryBibleExport(
  projectId: string,
  opts: { format: 'md' | 'json'; sections?: string[] }
): Promise<{ filename: string; totalChars: number }> {
  const params = new URLSearchParams();
  params.set('format', opts.format);
  if (opts.sections && opts.sections.length > 0) {
    params.set('sections', opts.sections.join(','));
  }
  const path = PROJECT_BASE(projectId) + '/export-bible?' + params.toString();
  try {
    const response = await apiFetch(path, { cache: 'no-store' });
    if (!response.ok) {
      throw await readApiError(response, path);
    }
    const filename = parseContentDispositionFilename(
      response.headers.get('Content-Disposition'),
      `story-bible.${opts.format}`
    );
    const totalChars = Number(response.headers.get('X-Export-Total-Chars') ?? '0') || 0;
    const blob = await response.blob();
    triggerBrowserDownload(blob, filename);
    emitLocalEvent('export_completed', {
      scope: 'bible',
      format: opts.format,
      channel: 'web',
      ok: true,
      chapter_count: 0,
      total_chars: totalChars
    });
    return { filename, totalChars };
  } catch (error) {
    emitLocalEvent('export_completed', {
      scope: 'bible',
      format: opts.format,
      channel: 'web',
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

// ─── v1.3 WT-3 / WT-4 共享 API 契约（RFC §3.2 & §5.3：原文双提炼/避重/网文参数/主编审稿/示例书/统计/开关）───

export async function previewSourceExtraction(payload: {
  file?: File;
  textContent?: string;
  mode?: SourceExtractMode;
  extractStyle?: boolean;
  extractMaterials?: boolean;
  name?: string;
  sourceWork?: string;
  projectId?: string;
}): Promise<SourceExtractPreviewResponse> {
  const form = new FormData();
  if (payload.file) form.append('file', payload.file);
  if (typeof payload.textContent === 'string' && payload.textContent.length > 0) {
    form.append('textContent', payload.textContent);
  }
  form.append('mode', payload.mode ?? 'rule');
  form.append('extractStyle', String(payload.extractStyle ?? true));
  form.append('extractMaterials', String(payload.extractMaterials ?? true));
  if (payload.name) form.append('name', payload.name);
  if (payload.sourceWork) form.append('sourceWork', payload.sourceWork);
  if (payload.projectId) form.append('projectId', payload.projectId);

  const path = '/api/materials/extract-from-source/preview';
  const response = await apiFetch(path, {
    method: 'POST',
    body: form
  });
  if (!response.ok) throw await readApiError(response, path);
  return (await response.json()) as SourceExtractPreviewResponse;
}

export async function commitSourceExtraction(
  payload: SourceExtractCommitPayload
): Promise<SourceExtractCommitResponse> {
  return postJson<SourceExtractCommitResponse>('/api/materials/extract-from-source/commit', payload);
}

export async function toggleMaterialStar(
  itemId: string,
  starred: boolean
): Promise<{ id: string; isStarred: boolean }> {
  return patchJson<{ id: string; isStarred: boolean }>(
    '/api/materials/items/' + encodeURIComponent(itemId) + '/star',
    { starred }
  );
}

export async function rewriteRevisionPlagiarism(
  projectId: string,
  revisionId: string,
  opts?: { hunkIds?: string[] }
): Promise<{ revision: RevisionRecordSummary; diff: RevisionDiffResponse }> {
  const res = await postJson<{ revision: RevisionRecordSummary; diff: RevisionDiffResponse }>(
    PROJECT_BASE(projectId) +
      '/revisions/' +
      encodeURIComponent(revisionId) +
      '/rewrite-plagiarism',
    opts?.hunkIds && opts.hunkIds.length > 0 ? { hunkIds: opts.hunkIds } : {}
  );
  return {
    ...res,
    diff: normalizeRevisionDiffResponse(res.diff)
  };
}

export async function getWritingParams(
  projectId: string,
  chapterId?: string
): Promise<WritingParamsResponse> {
  const params = new URLSearchParams();
  if (chapterId) params.set('chapterId', chapterId);
  const qs = params.toString();
  return getJson<WritingParamsResponse>(
    PROJECT_BASE(projectId) + '/writing-params' + (qs ? '?' + qs : '')
  );
}

export async function updateBookWritingParams(
  projectId: string,
  payload: Partial<WritingParams>
): Promise<WritingParamsResponse> {
  return putJson<WritingParamsResponse>(PROJECT_BASE(projectId) + '/writing-params', payload);
}

export async function updateChapterWritingParams(
  projectId: string,
  chapterId: string,
  payload: WritingParamsOverride | WritingParamsOverridePatch | null
): Promise<WritingParamsResponse> {
  return putJson<WritingParamsResponse>(
    PROJECT_BASE(projectId) + '/chapters/' + encodeURIComponent(chapterId) + '/writing-params',
    payload ?? {}
  );
}

export async function getEditorReview(
  projectId: string,
  chapterId: string
): Promise<EditorReviewGetResponse> {
  return getJson<EditorReviewGetResponse>(
    PROJECT_BASE(projectId) + '/chapters/' + encodeURIComponent(chapterId) + '/editor-review'
  );
}

export async function runEditorReview(
  projectId: string,
  chapterId: string,
  opts?: { chapterTag?: ChapterPacingRole; chapterPacingRole?: ChapterPacingRole }
): Promise<EditorReviewRunResponse> {
  const tag = opts?.chapterTag ?? opts?.chapterPacingRole;
  return postJson<EditorReviewRunResponse>(
    PROJECT_BASE(projectId) + '/chapters/' + encodeURIComponent(chapterId) + '/editor-review',
    tag ? { chapterTag: tag } : {}
  );
}

export async function polishEditorReviewAnnotation(
  projectId: string,
  chapterId: string,
  payload: { reviewId: string; annotationId: string; polishIntensity?: PolishIntensity }
): Promise<{ revision: RevisionRecordSummary; diff: RevisionDiffResponse }> {
  const res = await postJson<{ revision: RevisionRecordSummary; diff: RevisionDiffResponse }>(
    PROJECT_BASE(projectId) +
      '/chapters/' +
      encodeURIComponent(chapterId) +
      '/editor-review/polish-annotation',
    {
      reviewId: payload.reviewId,
      annotationId: payload.annotationId,
      polishIntensity: payload.polishIntensity ?? 'medium'
    }
  );
  return {
    ...res,
    diff: normalizeRevisionDiffResponse(res.diff)
  };
}

export async function seedDemoProject(): Promise<WorkspaceSnapshot> {
  return postJson<WorkspaceSnapshot>('/api/projects/seed-demo', {});
}

export async function getLocalStats(opts?: {
  days?: 7 | 30;
  projectId?: string;
}): Promise<LocalStatsResponse> {
  const params = new URLSearchParams();
  if (opts?.days) params.set('days', String(opts.days));
  if (opts?.projectId) params.set('projectId', opts.projectId);
  const qs = params.toString();
  return getJson<LocalStatsResponse>('/api/stats/local' + (qs ? '?' + qs : ''));
}

export async function clearLocalStats(): Promise<{ status: string }> {
  const path = '/api/stats/local';
  const response = await apiFetch(path, { method: 'DELETE' });
  if (!response.ok) throw await readApiError(response, path);
  return (await response.json()) as { status: string };
}

export async function getFeatureFlags(): Promise<FeatureFlags> {
  return getJson<FeatureFlags>('/api/settings/feature-flags');
}

export async function updateFeatureFlags(
  patch: FeatureFlagsUpdatePayload
): Promise<FeatureFlags> {
  return putJson<FeatureFlags>('/api/settings/feature-flags', patch);
}

// ─── OPS v1.3 §5 本地隐私优先轻量事件 Hook（26 项事件白名单，纯本地记录，绝不外传任何网络请求）───

export type LocalEventPayloads = {
  // ── v1.1 既有 10 项（含 2 项 v1.2 枚举扩展）──
  llm_config_saved: {
    preset: string;
    protocol: string;
    has_key: boolean;
    key_source: string;
  };
  llm_unconfigured_blocked: {
    feature: 'summary' | 'consistency' | 'qa' | 'diagnose' | 'fusion' | 'style' | 'editor_review';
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
    scope: 'book' | 'chapter' | 'bible';
    format: 'txt' | 'md' | 'docx' | 'json';
    channel?: 'web' | 'mcp';
    ok: boolean;
    chapter_count: number;
    total_chars: number;
    error_code?: string;
  };
  security_guard_triggered: {
    guard:
      | 'ssrf'
      | 'key_origin'
      | 'local_path'
      | 'upload_limit'
      | 'upload_ext'
      | 'idor'
      | 'mcp_enum'
      | 'yaml_invalid'
      | 'export_path'
      | 'import_chapter_limit'
      | 'segment_ambiguous';
    http_status: number;
  };

  // ── v1.2 新增 7 项本地隐私事件（OPS v1.0.0 §5 逐字对齐）──
  context_v2_assembled: {
    token_budget: number;
    token_estimate: number;
    dropped_count: number;
    lore_hits: number;
    char_count: number;
    author_notes_kept: boolean;
  };
  word_count_drop_guarded: {
    source: 'mcp_draft' | 'rest_save';
    original_chars: number;
    new_chars: number;
    drop_ratio_pct: number;
    forced: boolean;
  };
  revision_diff_decided: {
    action: 'applied' | 'rejected' | 'rolled_back' | 'conflict';
    scope: 'segment' | 'chapter';
    source_engine: string;
    total_hunks: number;
    accepted_hunks: number;
  };
  foreshadow_sync_resolved: {
    action: 'auto_synced' | 'link' | 'promote' | 'ignore' | 'confirm_resolve' | 'mark_advancing';
    to_status: string;
  };
  txt_import_previewed: {
    encoding: string;
    total_chars: number;
    volume_count: number;
    chapter_count: number;
    warning_count: number;
    used_fallback_split: boolean;
  };
  txt_import_committed: {
    ok: boolean;
    volume_count: number;
    included_chapters: number;
    skipped_chapters: number;
    total_chars: number;
    error_code?: string;
  };
  conversation_action: {
    action: 'created' | 'switched' | 'renamed' | 'deleted';
    message_count?: number;
  };

  // ── v1.3 新增 9 项本地隐私事件（OPS v1.0.0 §5.2 逐字对齐，全站累计 26 项）──
  source_extract_previewed: {
    file_ext: 'txt' | 'md' | 'docx' | 'paste';
    mode: 'rule' | 'llm';
    char_count: number;
    item_count: number;
    noise_count: number;
    fallback_suggested: boolean;
  };
  source_extract_committed: {
    extract_style: boolean;
    extract_materials: boolean;
    selected_items: number;
    bound_to_project: boolean;
  };
  plagiarism_guard_triggered: {
    level: 'safe' | 'medium' | 'high';
    max_consecutive_chars: number;
    auto_rewritten: boolean;
    threshold_chars: number;
  };
  editor_review_completed: {
    overall_score: number;
    annotation_count: number;
    critical_count: number;
    latency_ms: number;
  };
  editor_review_annotation_polished: {
    dimension: 'ooc' | 'pacing_payoff' | 'density_bloat' | 'ending_hook' | string;
    polish_intensity: 'light' | 'medium' | 'deep';
  };
  writing_params_updated: {
    scope: 'book' | 'chapter';
    pov_mode: string;
    platform_pacing: string;
    target_words: number;
    golden_three_guard: boolean;
  };
  demo_project_seeded: {
    ok: boolean;
    existing_project_count: number;
  };
  feature_flags_updated: {
    changed_keys_count: number;
    auto_memory_sync: boolean;
    plagiarism_guard: boolean;
    word_count_drop_guard: boolean;
  };
  local_stats_cleared: {
    ok: boolean;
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
  export_completed: ['scope', 'format', 'channel', 'ok', 'chapter_count', 'total_chars', 'error_code'],
  security_guard_triggered: ['guard', 'http_status'],
  context_v2_assembled: [
    'token_budget',
    'token_estimate',
    'dropped_count',
    'lore_hits',
    'char_count',
    'author_notes_kept'
  ],
  word_count_drop_guarded: ['source', 'original_chars', 'new_chars', 'drop_ratio_pct', 'forced'],
  revision_diff_decided: ['action', 'scope', 'source_engine', 'total_hunks', 'accepted_hunks'],
  foreshadow_sync_resolved: ['action', 'to_status'],
  txt_import_previewed: [
    'encoding',
    'total_chars',
    'volume_count',
    'chapter_count',
    'warning_count',
    'used_fallback_split'
  ],
  txt_import_committed: [
    'ok',
    'volume_count',
    'included_chapters',
    'skipped_chapters',
    'total_chars',
    'error_code'
  ],
  conversation_action: ['action', 'message_count'],
  source_extract_previewed: [
    'file_ext',
    'mode',
    'char_count',
    'item_count',
    'noise_count',
    'fallback_suggested'
  ],
  source_extract_committed: [
    'extract_style',
    'extract_materials',
    'selected_items',
    'bound_to_project'
  ],
  plagiarism_guard_triggered: [
    'level',
    'max_consecutive_chars',
    'auto_rewritten',
    'threshold_chars'
  ],
  editor_review_completed: ['overall_score', 'annotation_count', 'critical_count', 'latency_ms'],
  editor_review_annotation_polished: ['dimension', 'polish_intensity'],
  writing_params_updated: [
    'scope',
    'pov_mode',
    'platform_pacing',
    'target_words',
    'golden_three_guard'
  ],
  demo_project_seeded: ['ok', 'existing_project_count'],
  feature_flags_updated: [
    'changed_keys_count',
    'auto_memory_sync',
    'plagiarism_guard',
    'word_count_drop_guard'
  ],
  local_stats_cleared: ['ok']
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



