export type ActivePanel =
  | 'dashboard'
  | 'assets'
  | 'editor'
  | 'relations'
  | 'materials'
  | 'revisions'
  | 'settings';

/** 资产树可编辑条目类型。 */
export type AssetNodeKind =
  | 'story_core'
  | 'worldbuilding'
  | 'lore'
  | 'timeline'
  | 'character'
  | 'volume'
  | 'foreshadow'
  | 'note';

/** 资产树当前选中项（用于 WorkbenchMain 决定打开哪个编辑器）。 */
export interface AssetSelection {
  kind: AssetNodeKind;
  id: string;
}

/** WorkbenchMain 主区显示模式。 */
export type WorkbenchTab = 'body' | 'chapterOutline' | 'volumeOutline' | 'bookOutline';

export interface WorkspaceContext {
  projectId: string;
  chapterId?: string;
  activePanel: ActivePanel;
  conversationId?: string;
  selectedText?: string;
  selectedParagraphIds: string[];
  activeMaterialLibraryIds: string[];
  activeRevisionId?: string;
  activeAgentRunId?: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  genre: string;
  state: string;
  storyCore?: string;
  intakeStatus?: 'not_started' | 'in_progress' | 'completed';
  currentPhase?: string | null;
  updatedLabel: string;
}

export interface ChapterSummary {
  id: string;
  projectId: string;
  title: string;
  chapterOrder: number;
  wordCount: number;
  status: 'draft' | 'reviewing' | 'revised' | 'locked';
  content?: string;
  contentLoaded?: boolean;
  updatedAt?: string;
  volumeId?: string | null;
}

export interface MaterialLibrarySummary {
  id: string;
  projectId: string;
  name: string;
  itemCount: number;
  state: 'ready' | 'indexing' | 'error';
  description?: string;
  typeCounts?: Record<string, number>;
  categoryCounts?: Record<string, number>;
}

export interface StoryAssetSummary {
  id: string;
  projectId: string;
  type: 'story_core' | 'worldbuilding' | 'outline' | 'character' | 'foreshadow' | 'note';
  title: string;
  content: string;
  sortOrder: number;
}

export interface ChatMessage {
  id: string;
  conversationId?: string;
  projectId?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  metadata?: Record<string, unknown>;
}

export interface AgentRunSummary {
  id: string;
  projectId: string;
  chapterId?: string;
  kind: string;
  status: 'running' | 'succeeded' | 'failed';
  goal: string;
  resultSummary: string;
  createdAt: string;
  updatedAt: string;
}

export type RevisionStatus = 'pending' | 'applied' | 'rejected' | 'rolled_back';

export interface RevisionRecordSummary {
  id: string;
  runId: string;
  projectId: string;
  chapterId?: string;
  sourceText: string;
  revisedText: string;
  changeSummary: string[];
  usedMaterialIds: string[];
  riskWarnings: string[];
  createdAt: string;
  /** v1.2 候选修订状态机与快照元数据（老库迁移默认 applied） */
  status?: RevisionStatus;
  scope?: 'segment' | 'chapter' | string;
  beforeSnapshot?: string;
  baseContentHash?: string;
  appliedContentHash?: string;
  sourceEngine?: 'dsh' | 'fusion' | 'manual' | string;
  anchorMeta?: Record<string, unknown>;
  updatedAt?: string;
}

export type MemorySyncStatus =
  | 'idle'
  | 'pending'
  | 'syncing'
  | 'synced'
  | 'failed'
  | 'skipped_unconfigured';

export interface ChapterMemorySyncStatus {
  projectId?: string;
  chapterId?: string;
  status: MemorySyncStatus;
  updatedAt?: string;
  error?: string | null;
}

export interface ChatMessagesPage {
  conversationId: string;
  messages: ChatMessage[];
  hasMore: boolean;
  beforeCursor: string | null;
}

export interface WorkspaceSnapshot {
  projects: ProjectSummary[];
  project: ProjectSummary;
  chapters: ChapterSummary[];
  activeChapter?: ChapterSummary | null;
  storyAssets: StoryAssetSummary[];
  materialLibraries: MaterialLibrarySummary[];
  availableMaterialLibraries: MaterialLibrarySummary[];
  context: WorkspaceContext;
  messages: ChatMessage[];
  hasMoreMessages?: boolean;
  messagesBeforeCursor?: string | null;
  agentRuns: AgentRunSummary[];
  revisions: RevisionRecordSummary[];
}

// ===== 里程碑 5-3：资产层级类型（与后端 schemas 对齐，camelCase 序列化）=====

/** 卷纲。 */
export interface Volume {
  id: string;
  projectId: string;
  volumeOrder: number;
  title: string;
  volumeFunction?: string;
  startState?: string;
  volumeGoal?: string;
  volumeObstacle?: string;
  climaxPayoff?: string;
  volumeEndChange?: string;
  emotionCurve?: Array<unknown>;
  arcChanges?: Record<string, unknown>;
}

/** 角色卡。 */
export interface CharacterCard {
  id: string;
  projectId: string;
  name: string;
  aliases?: string[];
  storyRole: 'protagonist' | 'antagonist' | 'deuteragonist' | 'supporting' | 'minor' | string;
  faction?: string;
  primaryFunction?: string;
  externalGoal?: string;
  internalGap?: string;
  fearLoss?: string;
  falseBelief?: string;
  trueNeed?: string;
  defaultStrategy?: string;
  decisionBias?: string;
  bottomLine?: string;
  arcStart?: string;
  arcVol1?: string;
  arcMid?: string;
  arcEnd?: string;
  sortOrder?: number;
}

/** 角色关系。 */
export interface CharacterRelationship {
  id: string;
  projectId: string;
  characterIdA: string;
  characterIdB: string;
  relType: string;
  relLabel?: string;
  description?: string;
  interest?: string;
  emotion?: string;
  power?: string;
  information?: string;
  strength?: number;
  tension?: number;
  bidirectional?: boolean;
  status?: string;
}

/** 章纲。 */
export interface ChapterOutline {
  chapterId: string;
  projectId: string;
  chapterFunction?: string;
  protagonistGoal?: string;
  externalObstacle?: string;
  internalObstacle?: string;
  sceneSequence?: Array<unknown>;
  infoRelease?: Array<unknown>;
  payoffBeat?: string;
  foreshadowActions?: Array<unknown>;
  chapterEndHook?: string;
  stateChange?: string;
  status?: string;
}

/** 每章角色状态（v1.2 B-02 兼容位置/状态/闪回与 camelCase 镜像字段）。 */
export interface CharacterState {
  id: string;
  projectId: string;
  characterId: string;
  chapterId: string;
  currentIdentity?: string;
  currentGoal?: string;
  currentLocation?: string;
  currentStatus?: string;
  currentResource?: string;
  currentResources?: string;
  currentRelationshipChange?: string;
  currentPublicImage?: string;
  publicImage?: string;
  currentSecret?: string;
  isFlashback?: boolean;
  isDeceased?: boolean;
  lastUpdatedChapterOrder?: number | null;
  updatedAt?: string;
}

/** 伏笔主表。 */
export interface Foreshadow {
  id: string;
  projectId: string;
  code: string;
  layer: 'short' | 'mid' | 'long' | string;
  foreshadowType?: string;
  title: string;
  surfaceTrace?: string;
  truePointer?: string;
  misdirection?: string;
  boundCharacters?: string[];
  boundWorldRule?: string;
  resolveTargetEmotion?: string;
  status: 'untriggered' | 'planted' | 'advancing' | 'resolved' | 'deferred' | 'abandoned' | string;
  plantedChapterId?: string | null;
  advanceNodes?: Array<unknown>;
  targetResolveChapterId?: string | null;
  actualResolveChapterId?: string | null;
  isOverdue?: boolean;
  sortOrder?: number;
}

// ===== v1.2 新增核心实体与 Diff / 导入 / 多会话 / 增量域契约 =====

/** 世界词条分类（RFC §3.1 锁定 6 项白名单）。 */
export type LoreCategory =
  | 'power_system'
  | 'item'
  | 'faction'
  | 'location'
  | 'rule'
  | 'other';

/** 结构化世界词条百科（lore_entries）。 */
export interface LoreEntry {
  id: string;
  projectId: string;
  category: LoreCategory;
  name: string;
  aliases: string[];
  summary: string;
  detail: string;
  isCoreRule: boolean;
  tags: string[];
  sortOrder?: number;
  createdAt?: string;
  updatedAt?: string;
}

/** 时间线事件（timeline_events）。 */
export interface TimelineEvent {
  id: string;
  projectId: string;
  storyTime: string;
  chapterId?: string | null;
  chapterOrder?: number | null;
  title: string;
  description: string;
  participants: string[];
  impact: string;
  sortOrder?: number;
  createdAt?: string;
  updatedAt?: string;
}

/** 写后伏笔事件审批动作（RFC §3.2 B-03）。 */
export type ForeshadowSyncAction =
  | 'confirm_resolve'
  | 'mark_advancing'
  | 'link'
  | 'promote'
  | 'ignore';

/** 写后提取伏笔事件（含双表联动字段）。 */
export interface ForeshadowingEventRecord {
  id: string;
  projectId?: string;
  chapterId: string;
  chapterOrder: number | null;
  action: 'planted' | 'advancing' | 'resolved' | string;
  description: string;
  foreshadowId?: string | null;
  syncStatus?: 'pending' | 'synced' | 'ignored' | string;
  createdAt?: string;
}

/** 多会话摘要（M2-4）。 */
export interface ConversationSummary {
  id: string;
  projectId: string;
  title: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

/** 词级 Diff 片段。 */
export interface DiffWordToken {
  type: 'equal' | 'add' | 'del';
  text: string;
}

/** 段落级 Diff Hunk（兼容 FastAPI 后端 canonical 字段与前端统一归一化字段）。 */
export interface RevisionDiffHunk {
  id: string;
  hunkIndex: number;
  kind?: 'replace' | 'insert' | 'delete' | string;
  op?: 'replace' | 'insert' | 'delete' | string;
  startParagraph: number;
  endParagraph?: number;
  paragraphIndex?: number;
  origStart?: number;
  origEnd?: number;
  newStart?: number;
  newEnd?: number;
  oldParagraphs: string[];
  newParagraphs: string[];
  originalParagraphs?: string[];
  revisedParagraphs?: string[];
  oldText: string;
  newText: string;
  originalText?: string;
  revisedText?: string;
  contextBefore?: string[];
  contextAfter?: string[];
  defaultAccepted?: boolean;
}

/** Diff 字数与改动统计。 */
export interface RevisionDiffStats {
  originalChars: number;
  revisedChars: number;
  deltaChars: number;
  dropRatioPct?: number;
  totalHunks: number;
  hunkCount?: number;
  changedParagraphs?: number;
  unchangedParagraphs?: number;
}

/** 候选修订结构化 Diff 响应（GET /revisions/{rid}/diff）。 */
export interface RevisionDiffResponse {
  revisionId: string;
  chapterId?: string;
  status: RevisionStatus;
  scope: string;
  sourceEngine: string;
  createdAt?: string;
  hasConflict: boolean;
  baseContentHash?: string;
  currentContentHash?: string;
  wordDropTriggered: boolean;
  hunks: RevisionDiffHunk[];
  paragraphsBefore?: string[];
  paragraphsAfter?: string[];
  originalParagraphs?: string[];
  revisedParagraphs?: string[];
  stats: RevisionDiffStats;
}

/** 修订历史分页响应（GET /projects/{pid}/revisions）。 */
export interface RevisionsPageResponse {
  items: RevisionRecordSummary[];
  hasMore: boolean;
  beforeCursor: string | null;
  total: number;
}

/** 老书 .txt 导入预览章节项（M2-4 B-05）。 */
export interface TxtImportPreviewChapter {
  tempId: string;
  volumeTitle?: string | null;
  title: string;
  charCount: number;
  previewSnippet: string;
  warning?: string | null;
  isShortOrNotice?: boolean;
}

/** 老书 .txt 导入 Step 1 预览响应。 */
export interface TxtImportPreviewResponse {
  previewId: string;
  bookName: string;
  encoding: string;
  totalChars: number;
  volumeCount: number;
  chapterCount: number;
  chapters: TxtImportPreviewChapter[];
  usedFallbackSplit?: boolean;
  hasDetectedHeadings?: boolean;
  warningCount?: number;
}

/** 老书 .txt 导入 Step 2 提交章节项（含 P0 向上合并）。 */
export interface TxtImportCommitChapter {
  tempId: string;
  included: boolean;
  title: string;
  volumeTitle?: string | null;
  mergeWithPrev?: boolean;
}

/** 老书 .txt 导入 Step 2 提交请求体。 */
export interface TxtImportCommitPayload {
  previewId: string;
  name: string;
  genre?: string;
  state?: string;
  chapters: TxtImportCommitChapter[];
}

/** SSE 轻量工作区变更域类型（RFC §3.4）。 */
export type WorkspaceDomain =
  | 'project'
  | 'story_assets'
  | 'characters'
  | 'relationships'
  | 'volumes'
  | 'chapters'
  | 'chapter_outlines'
  | 'foreshadows'
  | 'timeline'
  | 'lore'
  | 'revisions'
  | 'character_states'
  | 'conversations'
  | string;
