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
  interest?: string;
  emotion?: string;
  power?: string;
  information?: string;
  strength?: number;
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

/** 每章角色状态。 */
export interface CharacterState {
  id: string;
  projectId: string;
  characterId: string;
  chapterId: string;
  currentIdentity?: string;
  currentGoal?: string;
  currentResource?: string;
  currentRelationshipChange?: string;
  currentPublicImage?: string;
  currentSecret?: string;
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
  sortOrder?: number;
}
