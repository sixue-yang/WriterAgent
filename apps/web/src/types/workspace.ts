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
  /** v1.3 M3-1：来源模式与源书名 */
  sourceMode?: 'import' | 'rule_extract' | 'llm_extract' | string;
  sourceWork?: string;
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
  /** v1.3 M3-1：润色力度与双引擎借鉴溯源/防洗稿报告 */
  polishIntensity?: PolishIntensity;
  provenance?: RevisionProvenance | null;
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
  conversations?: ConversationSummary[];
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
  /** v1.3 M3-1 B-01：单 Hunk 级防洗稿风险与命中重合明细 */
  plagiarismLevel?: PlagiarismLevel;
  plagiarismMatches?: PlagiarismMatch[];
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
  /** v1.3 M3-1：润色力度与双引擎借鉴溯源/防洗稿报告 */
  polishIntensity?: PolishIntensity;
  provenance?: RevisionProvenance | null;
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
  | 'writing_params'
  | 'editor_reviews'
  | string;

// ===== v1.3 新增核心契约（M3-1 ~ M3-5，供 WT-3 与 WT-4 共用）=====

/** M3-1 润色力度三档枚举。 */
export type PolishIntensity = 'light' | 'medium' | 'deep';

/** M3-1 单一防洗稿引擎风险分级。 */
export type PlagiarismLevel = 'safe' | 'medium' | 'high';

/** 单条防洗稿连续重合命中明细。 */
export interface PlagiarismMatch {
  sourceType: 'style' | 'material' | string;
  sourceName: string;
  matchedText: string;
  charLen: number;
}

/** 修订级防洗稿校验报告（ARCH RFC §3.2）。 */
export interface PlagiarismGuardReport {
  level: PlagiarismLevel;
  maxConsecutiveChars: number;
  overlapRatio: number;
  autoRewritten: boolean;
  thresholdChars: number;
  matches: PlagiarismMatch[];
  disabled?: boolean;
  guardDisabled?: boolean;
  shortTextExempt?: boolean;
}

/** 溯源卡生效风格包摘要。 */
export interface RevisionProvenanceStyle {
  id: string;
  name: string;
  keyRules?: string[];
}

/** 溯源卡命中文笔素材条目摘要。 */
export interface RevisionProvenanceMaterial {
  id: string;
  libraryName: string;
  category: string;
  usage: string;
  snippetPreview: string;
}

/** 双引擎修订借鉴溯源与防洗稿审计对象（revisions.provenance_json）。 */
export interface RevisionProvenance {
  polishIntensity?: PolishIntensity;
  beforeDeAiScore?: number | null;
  afterDeAiScore?: number | null;
  scoreDelta?: number | null;
  resolvedCliches?: string[];
  styleProfile?: RevisionProvenanceStyle | null;
  usedMaterials?: RevisionProvenanceMaterial[];
  missingEngineHint?: string | null;
  plagiarismGuard?: PlagiarismGuardReport | null;
}

/** M3-1 6 大标准文笔分类枚举（B-02）。 */
export type MaterialStandardCategory =
  | '环境渲染'
  | '动作打斗'
  | '神态心理'
  | '对话潜台词'
  | '情绪张力与反转'
  | '金句比喻';

export type SourceExtractMode = 'rule' | 'llm';

/** 原文双提炼 Step 2 预览素材条目。 */
export interface SourceExtractMaterialItem {
  tempId: string;
  category: string;
  text: string;
  usage: string;
  painPoints: string[];
  avoidAiWords?: string | string[];
  qualityScore: number;
  copyRisk: string;
  isNoise: boolean;
  noiseReason?: string | null;
  selected: boolean;
}

/** 原文双提炼 Step 2 风格指纹预览。 */
export interface SourceExtractStylePreview {
  name?: string;
  sourceWork?: string;
  suggestedName?: string;
  summary?: string;
  exemplarCount?: number;
  fingerprint?: Record<string, unknown>;
  voiceConstitution?: Record<string, unknown>;
}

/** POST /api/materials/extract-from-source/preview 响应体。 */
export interface SourceExtractPreviewResponse {
  previewId: string;
  mode: SourceExtractMode;
  sourceName: string;
  charCount: number;
  llmCandidateCount?: number;
  stylePreview?: SourceExtractStylePreview | null;
  materialItems: SourceExtractMaterialItem[];
  categoryCounts: Record<string, number>;
  noiseCount: number;
  llmWarning?: string | null;
  llmFallbackSuggested?: boolean;
}

/** 原文双提炼 Step 2 入库单条提交结构。 */
export interface SourceExtractCommitItem {
  tempId: string;
  selected: boolean;
  category: string;
  text: string;
  usage: string;
  painPoints?: string[];
  avoidAiWords?: string | string[];
}

/** POST /api/materials/extract-from-source/commit 请求体。 */
export interface SourceExtractCommitPayload {
  previewId: string;
  projectId?: string;
  autoBindToProject?: boolean;
  extractStyle: boolean;
  styleName?: string;
  extractMaterials: boolean;
  libraryName?: string;
  items: SourceExtractCommitItem[];
}

/** POST /api/materials/extract-from-source/commit 响应体。 */
export interface SourceExtractCommitResponse {
  ok: boolean;
  styleProfile?: Record<string, unknown> | null;
  materialLibrary?: MaterialLibrarySummary | null;
  boundToProject: boolean;
}

/** M3-2 网文创作参数枚举。 */
export type PovMode = 'first_person' | 'third_limited' | 'multi_pov';
export type PlatformPacing = 'qidian_deep' | 'fanqie_fast' | 'jjwxc_emotion' | 'custom';
export type ChapterPacingRole = 'regular' | 'transition' | 'volume_finale' | 'book_finale';

/** 书级/生效网文创作参数。 */
export interface WritingParams {
  targetWordsPerChapter: number;
  povMode: PovMode;
  povCharacterName: string;
  platformPacing: PlatformPacing;
  goldenThreeChaptersGuard: boolean;
  customStyleNote: string;
  chapterPacingRole?: ChapterPacingRole;
  chapterTag?: ChapterPacingRole;
}

/** 章级网文参数覆写（全字段可选，含 S-01 povCharacterName 与 B-05 chapterTag）。 */
export type WritingParamsOverride = Partial<WritingParams>;

/** 章级网文参数覆写提交补丁（支持单字段传 null 清除该项覆写并恢复继承全书）。 */
export type WritingParamsOverridePatch = {
  [K in keyof WritingParams]?: WritingParams[K] | null;
};

/** GET/PUT writing-params 响应体。 */
export interface WritingParamsResponse {
  bookParams: WritingParams;
  chapterOverride?: WritingParamsOverride | null;
  effectiveParams: WritingParams;
}

/** M3-3 主编级四维审稿单维度与严重度枚举。 */
export type EditorReviewDimensionKey = 'ooc' | 'pacing_payoff' | 'density_bloat' | 'ending_hook';
export type EditorReviewSeverity = 'critical' | 'warning' | 'tip';

export interface EditorReviewAnnotation {
  id: string;
  dimension: EditorReviewDimensionKey | string;
  severity: EditorReviewSeverity | string;
  paragraphIndex: number;
  targetExcerpt?: string;
  issueTitle: string;
  diagnosis: string;
  actionableAdvice: string;
}

export interface EditorReviewDimensionDetail {
  score: number;
  label?: string;
  weight?: number;
  comment?: string;
  hasCriticalOoc?: boolean;
  fakeHookPenalized?: boolean;
}

export type EditorReviewDimensionValue = number | EditorReviewDimensionDetail;

export interface EditorReviewDimensions {
  ooc?: EditorReviewDimensionValue;
  pacingPayoff?: EditorReviewDimensionValue;
  densityBloat?: EditorReviewDimensionValue;
  endingHook?: EditorReviewDimensionValue;
  pacing_payoff?: EditorReviewDimensionValue;
  density_bloat?: EditorReviewDimensionValue;
  ending_hook?: EditorReviewDimensionValue;
}

export interface EditorReviewQuickMetrics {
  wordCount: number;
  targetWords: number;
  targetProgressPct: number;
  deAiScore: number;
  hasEndingHookSignal: boolean;
}

export interface EditorReviewRecord {
  id: string;
  projectId: string;
  chapterId: string;
  chapterContentHash?: string;
  overallScore: number;
  dimensions: EditorReviewDimensions;
  summary: string;
  annotations: EditorReviewAnnotation[];
  source?: string;
  reviewMode?: 'full_llm' | 'quick_preview' | string;
  chapterTag?: ChapterPacingRole;
  createdAt: string;
}

export interface EditorReviewGetResponse {
  review: EditorReviewRecord | null;
  previousOverallScore: number | null;
  contentDrifted: boolean;
  quickMetrics: EditorReviewQuickMetrics;
  reviewMode?: 'full_llm' | 'quick_preview' | string;
  hint?: string | null;
}

export interface EditorReviewRunResponse {
  reviewMode: 'full_llm' | 'quick_preview' | string;
  review: EditorReviewRecord | null;
  previousOverallScore?: number | null;
  contentDrifted?: boolean;
  quickMetrics: EditorReviewQuickMetrics;
  hint?: string | null;
}

/** M3-5 纯本地每日码字趋势点。 */
export interface DailyWritingStat {
  date: string;
  netWords: number;
  wordsAdded: number;
  savesCount: number;
}

/** GET /api/stats/local 响应体。 */
export interface LocalStatsResponse {
  days: number;
  todayWords: number;
  yesterdayWords: number;
  todayDelta: number;
  periodTotalWords: number;
  dailySeries: DailyWritingStat[];
  chapterTargetHitRate: number;
  deAiAvgBefore: number | null;
  deAiAvgAfter: number | null;
  deAiSampleCount: number;
  diffTotalCount: number;
  diffAcceptRate: number;
  diffRollbackRate: number;
  plagiarismInterceptCount: number;
  topMaterialCategories: Array<{ category: string; count: number }>;
  styleUsageCount: number;
}

/** M3-5 Feature Flags 本地热开关配置（ARCH RFC §2.3）。 */
export interface FeatureFlags {
  autoMemorySync: boolean;
  wordCountDropGuard: boolean;
  wordCountDropThresholdPct: number;
  llmDeepExtraction: boolean;
  plagiarismGuard: boolean;
  plagiarismAutoRewrite: boolean;
  plagiarismMaxConsecutiveChars: number;
  autoFollowCanvas: boolean;
  editorReviewEnabled: boolean;
}

export type FeatureFlagsUpdatePayload = Partial<FeatureFlags>;

/** M3-4 ≤1024px 窄屏互斥抽屉状态（供 WT-4 AppShell 与 WorkbenchMain 复用）。 */
export type NarrowDrawerState = 'none' | 'chat' | 'sidebar';

/** 设置页定位锚点（供 403 FEATURE_DISABLED【去功能开关】与总览【调整参数】直达）。 */
export type SettingsFocusSection = 'api' | 'writing-params' | 'feature-flags';
