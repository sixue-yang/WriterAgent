import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import type {
  ChapterSummary,
  Foreshadow,
  LoreEntry,
  TimelineEvent,
  TxtImportPreviewChapter,
  Volume
} from '@/types/workspace';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '..');

function resolveLocalPath(basePath: string): string | null {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    path.join(basePath, 'index.ts'),
    path.join(basePath, 'index.tsx')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/link' || specifier === 'next/navigation') {
      return { url: `v12-wt4-stub://${specifier}`, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const target = resolveLocalPath(path.join(SRC_ROOT, specifier.slice(2)));
      if (target) {
        return { url: pathToFileURL(target).href, shortCircuit: true };
      }
    }
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL?.startsWith('file://')
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const target = resolveLocalPath(path.resolve(parentDir, specifier));
      if (target) {
        return { url: pathToFileURL(target).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'v12-wt4-stub://next/link') {
      return {
        format: 'module',
        source: 'export default function Link(props) { return props.children ?? null; }',
        shortCircuit: true
      };
    }
    if (url === 'v12-wt4-stub://next/navigation') {
      return {
        format: 'module',
        source:
          'export function useRouter() { return { push() {}, replace() {}, back() {} }; }\n' +
          'export function usePathname() { return "/"; }\n' +
          'export function useSearchParams() { return new URLSearchParams(); }\n',
        shortCircuit: true
      };
    }
    if (url.startsWith('file://') && (url.endsWith('.ts') || url.endsWith('.tsx'))) {
      const filePath = fileURLToPath(url);
      const source = fs.readFileSync(filePath, 'utf8');
      const output = ts.transpileModule(source, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
          verbatimModuleSyntax: false
        }
      });
      return {
        format: 'module',
        source: output.outputText,
        shortCircuit: true
      };
    }
    return nextLoad(url, context);
  }
});

const apiMod = await import('../lib/api/writer-agent-api');
const loreMod = await import('../components/asset-hierarchy/LoreEntriesPanel');
const timelineMod = await import('../components/asset-hierarchy/TimelinePanel');
const foreshadowMod = await import('../components/asset-hierarchy/ForeshadowBoard');
const assetTreeMod = await import('../components/asset-hierarchy/AssetTree');
const bookOutlineMod = await import('../components/asset-hierarchy/BookOutlineEditor');
const charDrawerMod = await import('../components/asset-hierarchy/CharacterEditDrawer');
const chapterTreeMod = await import('../components/chapter-tree/ChapterTreeByVolume');
const workbenchMod = await import('../components/workbench/WorkbenchMain');
const relModalMod = await import('../components/relations/RelationshipModal');
const relGraphMod = await import('../components/relations/RelationsGraphPanel');
const importTxtMod = await import('../components/home/ImportTxtWizardModal');
const exportMod = await import('../components/export/ExportModal');
const homeMod = await import('../components/home/BookshelfHome');
const chatMod = await import('../components/chat/ContextChatPanel');

describe('WT-4 v1.2: 设定目录 8 分组、世界词条、时间线与伏笔 3 按钮审批（AC-07 / AC-09 / AC-18 / AUD-02）', () => {
  it('AssetTree 严格按 UI-12 §6.1 顺位提供 8 分组（新增世界词条与时间线）', () => {
    assert.deepEqual(assetTreeMod.ASSET_TREE_SECTIONS, [
      'story_core',
      'worldbuilding',
      'lore',
      'timeline',
      'character',
      'volume',
      'foreshadow',
      'note'
    ]);
    assert.equal(assetTreeMod.SECTION_LABEL.lore, '世界词条');
    assert.equal(assetTreeMod.SECTION_LABEL.timeline, '时间线');
  });

  it('世界词条过滤、别名逗号拆分与核心铁律 Token 预算估算（OPS C-41 / S-03）', () => {
    const entries: LoreEntry[] = [
      {
        id: 'l1',
        projectId: 'p1',
        category: 'power_system',
        name: '金丹',
        aliases: ['内丹', '金丹大道'],
        summary: '修仙第三境，碎丹成婴之前的核心境界',
        detail: '需要耗费大量灵石凝聚金丹。',
        isCoreRule: true,
        tags: ['境界']
      },
      {
        id: 'l2',
        projectId: 'p1',
        category: 'item',
        name: '灵石',
        aliases: ['下品灵石'],
        summary: '修真界通用硬通货与灵气载体',
        detail: '',
        isCoreRule: false,
        tags: ['货币']
      }
    ];

    assert.equal(loreMod.filterLoreEntries(entries, 'all', '内丹').length, 1);
    assert.equal(loreMod.filterLoreEntries(entries, 'power_system', '').length, 1);
    assert.equal(loreMod.filterLoreEntries(entries, 'item', '金丹').length, 0);
    assert.deepEqual(loreMod.parseCommaList('内丹，金丹大道, 丹丸、内丹'), [
      '内丹',
      '金丹大道',
      '丹丸'
    ]);
    assert.ok(loreMod.estimateCoreRulesTokens(entries) > 0);
    assert.equal(
      loreMod.LORE_EMPTY_LIBRARY_COPY,
      '还没有世界词条，记录战力境界、道具或势力规则防吃设定'
    );
    assert.equal(loreMod.LORE_EMPTY_FILTER_COPY, '没有找到匹配的词条');
  });

  it('时间线按章序稳定排序与无关联章「背景史」徽标（OPS C-42）', () => {
    const chapters: Array<Pick<ChapterSummary, 'id' | 'chapterOrder' | 'title'>> = [
      { id: 'c1', chapterOrder: 1, title: '雾港来信' },
      { id: 'c12', chapterOrder: 12, title: '灯塔秘闻' }
    ];
    const events: TimelineEvent[] = [
      {
        id: 'e2',
        projectId: 'p1',
        storyTime: '大渊历三年秋',
        chapterId: 'c12',
        chapterOrder: 12,
        title: '密室对峙',
        description: '',
        participants: ['林栖'],
        impact: '揭露电台真相'
      },
      {
        id: 'e0',
        projectId: 'p1',
        storyTime: '十年前冬夜',
        chapterId: null,
        chapterOrder: null,
        title: '灯塔守卫失踪',
        description: '',
        participants: [],
        impact: ''
      },
      {
        id: 'e1',
        projectId: 'p1',
        storyTime: '大渊历三年夏',
        chapterId: 'c1',
        chapterOrder: 1,
        title: '收到匿名信',
        description: '',
        participants: ['林栖'],
        impact: ''
      }
    ];

    const sorted = timelineMod.sortTimelineEvents(events);
    assert.deepEqual(
      sorted.map((e) => e.id),
      ['e0', 'e1', 'e2']
    );
    assert.equal(timelineMod.formatTimelineChapterBadge(events[1], chapters), '背景史');
    assert.equal(timelineMod.formatTimelineChapterBadge(events[0], chapters), '第 12 章');
    assert.equal(
      timelineMod.TIMELINE_EMPTY_COPY,
      '还没有时间线事件，按故事时间记录关键节点防止前后矛盾'
    );
  });

  it('AUD-02 / B-03：伏笔逾期自动置顶、[已逾期]徽标、3 按钮疑似回收审批与源码契约', () => {
    const chapters: Array<Pick<ChapterSummary, 'id' | 'chapterOrder'>> = [
      { id: 'c1', chapterOrder: 1 },
      { id: 'c6', chapterOrder: 6 },
      { id: 'c8', chapterOrder: 8 },
      { id: 'c15', chapterOrder: 15 }
    ];
    const fNormal: Foreshadow = {
      id: 'f2',
      projectId: 'p1',
      code: 'F002',
      layer: 'mid',
      title: '暗码纸条',
      status: 'planted',
      plantedChapterId: 'c1',
      targetResolveChapterId: 'c15',
      sortOrder: 1
    };
    const fOverdue: Foreshadow = {
      id: 'f1',
      projectId: 'p1',
      code: 'F001',
      layer: 'long',
      title: '消失的灯塔守卫',
      status: 'planted',
      plantedChapterId: 'c1',
      targetResolveChapterId: 'c6',
      sortOrder: 2
    };
    const fResolved: Foreshadow = {
      id: 'f3',
      projectId: 'p1',
      code: 'F003',
      layer: 'short',
      title: '已回收旧线索',
      status: 'resolved',
      targetResolveChapterId: 'c6',
      sortOrder: 3
    };

    assert.equal(foreshadowMod.isForeshadowOverdue(fOverdue, chapters), true);
    assert.equal(foreshadowMod.isForeshadowOverdue(fNormal, chapters), false);
    assert.equal(foreshadowMod.isForeshadowOverdue(fResolved, chapters), false);

    const sorted = foreshadowMod.sortForeshadowsWithOverdueFirst([fNormal, fOverdue], chapters);
    assert.deepEqual(
      sorted.map((item) => item.id),
      ['f1', 'f2'],
      '已逾期伏笔必须置顶排在普通伏笔之前'
    );
    assert.equal(foreshadowMod.computePlantedGapChapters(fOverdue, chapters), 14);
    assert.equal(foreshadowMod.isSuspectedResolveEvent({ action: 'resolved' }), true);
    assert.equal(foreshadowMod.isSuspectedResolveEvent({ action: 'planted' }), false);

    const boardSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'asset-hierarchy', 'ForeshadowBoard.tsx'),
      'utf8'
    );
    assert.ok(boardSrc.includes('确认回收'));
    assert.ok(boardSrc.includes('仅记为阶段推进'));
    assert.ok(boardSrc.includes('忽略'));
    assert.ok(boardSrc.includes('FORESHADOW_OVERDUE_BADGE'));
    assert.ok(boardSrc.includes("emitLocalEvent('foreshadow_sync_resolved'"));
    assert.ok(boardSrc.includes('useModalEscape('));
  });
});

describe('WT-4 v1.2: 卷章归属联动、关系图谱真交互、总纲冲突与角色别名逗号修复（AC-16 ~ AC-20 / T-04）', () => {
  it('新建章节默认归卷与写作页「卷纲」Tab 自动定位（消灭跨页死胡同）', () => {
    const volumes: Array<Pick<Volume, 'id' | 'volumeOrder'>> = [
      { id: 'v1', volumeOrder: 1 },
      { id: 'v2', volumeOrder: 2 }
    ];
    const chapters: Array<Pick<ChapterSummary, 'id' | 'volumeId'>> = [
      { id: 'c1', volumeId: null },
      { id: 'c2', volumeId: 'v2' }
    ];

    assert.equal(chapterTreeMod.resolveDefaultVolumeIdForNewChapter(chapters, 'c2'), 'v2');
    assert.equal(chapterTreeMod.resolveDefaultVolumeIdForNewChapter(chapters, 'c1'), null);

    // 激活章归属第二卷 → 自动定位第二卷
    assert.deepEqual(
      workbenchMod.resolveVolumeTabSelection({
        volumes,
        chapters,
        activeChapterId: 'c2'
      }),
      { volumeId: 'v2', usedFirstVolumeFallback: false }
    );

    // 激活章未分卷 → 回退第一卷并提示
    assert.deepEqual(
      workbenchMod.resolveVolumeTabSelection({
        volumes,
        chapters,
        activeChapterId: 'c1'
      }),
      { volumeId: 'v1', usedFirstVolumeFallback: true }
    );

    // 0 卷空态
    assert.deepEqual(
      workbenchMod.resolveVolumeTabSelection({
        volumes: [],
        chapters,
        activeChapterId: 'c1'
      }),
      { volumeId: null, usedFirstVolumeFallback: false }
    );

    const workbenchSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'workbench', 'WorkbenchMain.tsx'),
      'utf8'
    );
    assert.equal(
      workbenchSrc.includes('请在「设定」中点击某一卷'),
      false,
      '必须彻底移除旧版跨页死胡同提示'
    );
    assert.ok(workbenchSrc.includes('VOLUME_EMPTY_STATE_COPY'));
    assert.ok(workbenchSrc.includes('新建第一卷'));
  });

  it('关系图谱缩放边界、坐标转换、浮卡边缘避让与自连校验（AC-19 / OPS C-39 / C-40）', () => {
    assert.equal(relGraphMod.clampZoom(0.1), 0.4);
    assert.equal(relGraphMod.clampZoom(3.5), 2.2);
    assert.equal(relGraphMod.clampZoom(1.25), 1.25);

    const vp = { zoom: 1.5, panX: 40, panY: -20 };
    const screen = relGraphMod.worldToScreen(100, 80, vp);
    const roundTrip = relGraphMod.screenToWorld(screen.x, screen.y, vp);
    assert.ok(Math.abs(roundTrip.x - 100) < 0.001);
    assert.ok(Math.abs(roundTrip.y - 80) < 0.001);

    // 靠近右边缘与底边缘时自动反向避让防溢出
    const pos = relGraphMod.computeQuickCardPosition(740, 500, 760, 520, 264, 148);
    assert.ok(pos.left + 264 <= 760);
    assert.ok(pos.top + 148 <= 520);

    // 自连拦截
    const selfLoop = relModalMod.validateRelationshipDraft({
      characterIdA: 'char-1',
      characterIdB: 'char-1',
      relType: '宿敌',
      description: '',
      tension: 4,
      bidirectional: true
    });
    assert.equal(selfLoop.valid, false);
    assert.equal(selfLoop.selfLoop, true);
    assert.equal(selfLoop.reason, '不能将角色与自己建立关系');

    // 合法关系通过
    const okRel = relModalMod.validateRelationshipDraft({
      characterIdA: 'char-1',
      characterIdB: 'char-2',
      relType: '搭档',
      description: '共同追查电台失踪案',
      tension: 3,
      bidirectional: true
    });
    assert.equal(okRel.valid, true);
    assert.ok(relModalMod.RELATIONSHIP_PRESETS.includes('债主与债户'));
  });

  it('BookOutlineEditor 外部 AI 冲突判定、CharacterEditDrawer 逗号不吞字与 ChapterOutlineEditor T-04', () => {
    const sigOld = bookOutlineMod.buildAssetSignature('总纲', '旧内容');
    const sigNew = bookOutlineMod.buildAssetSignature('总纲', 'AI 新内容');
    assert.equal(
      bookOutlineMod.detectExternalOutlineConflict({
        lastSyncedSignature: sigOld,
        remoteSignature: sigOld,
        isDirty: true
      }),
      'none'
    );
    assert.equal(
      bookOutlineMod.detectExternalOutlineConflict({
        lastSyncedSignature: sigOld,
        remoteSignature: sigNew,
        isDirty: false
      }),
      'auto_sync'
    );
    assert.equal(
      bookOutlineMod.detectExternalOutlineConflict({
        lastSyncedSignature: sigOld,
        remoteSignature: sigNew,
        isDirty: true
      }),
      'conflict'
    );
    assert.equal(
      bookOutlineMod.OUTLINE_AI_CONFLICT_BANNER_COPY,
      'AI 搭档已更新此大纲，是否加载最新版本？'
    );

    // 角色别名支持中英文逗号混合输入且不吞字
    assert.deepEqual(charDrawerMod.parseAliasesText('林小栖，雾港幽灵, 07号，'), [
      '林小栖',
      '雾港幽灵',
      '07号'
    ]);
    assert.equal(
      charDrawerMod.ALIASES_INPUT_PLACEHOLDER,
      '例如：林小栖，雾港幽灵（中英文逗号均可分隔）'
    );

    const charSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'asset-hierarchy', 'CharacterEditDrawer.tsx'),
      'utf8'
    );
    assert.ok(charSrc.includes('onBlur={handleAliasesBlur}'));
    assert.ok(charSrc.includes('parseAliasesText(aliasesText)'));

    // T-04：ChapterOutlineEditor 切章 useEffect 首行立即 setOutline(null)
    const chapterOutlineSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'asset-hierarchy', 'ChapterOutlineEditor.tsx'),
      'utf8'
    );
    const effectIdx = chapterOutlineSrc.indexOf('useEffect(() => {');
    const setNullIdx = chapterOutlineSrc.indexOf('setOutline(null);', effectIdx);
    const getOutlineIdx = chapterOutlineSrc.indexOf('getChapterOutline(projectId, chapterId)', effectIdx);
    assert.ok(effectIdx > 0 && setNullIdx > effectIdx && setNullIdx < getOutlineIdx);
  });
});

describe('WT-4 v1.2: 老书 .txt 导入 P0 合并/剔除、DOCX/设定集导出与多会话切换（AC-21 ~ AC-25 / AUD-02）', () => {
  it('ImportTxtWizardModal 0 请求预检、一键取消疑似目录/感言短章、P0 向上合并与提交载荷展开', () => {
    apiMod.clearLocalEvents();

    // 0 请求预检拦截非法类型与超 10MB
    const badExt = importTxtMod.preflightTxtImportFile({ name: 'book.docx', size: 1024 });
    assert.equal(badExt.ok, false);
    if (!badExt.ok) assert.equal(badExt.code, 'UPLOAD_INVALID_TYPE');

    const tooBig = importTxtMod.preflightTxtImportFile({
      name: 'huge.txt',
      size: importTxtMod.TXT_IMPORT_MAX_BYTES + 1
    });
    assert.equal(tooBig.ok, false);
    if (!tooBig.ok) assert.equal(tooBig.code, 'UPLOAD_TOO_LARGE');

    assert.equal(importTxtMod.preflightTxtImportFile({ name: 'novel.txt', size: 4096 }).ok, true);

    const rawChapters: TxtImportPreviewChapter[] = [
      {
        tempId: 't0',
        volumeTitle: null,
        title: '上架感言',
        charCount: 32,
        previewSnippet: '感谢大家支持…',
        isShortOrNotice: true
      },
      {
        tempId: 't1',
        volumeTitle: '第一卷 雾港',
        title: '第1章 午夜电台',
        charCount: 2800,
        previewSnippet: '海雾漫过码头…'
      },
      {
        tempId: 't2',
        volumeTitle: '第一卷 雾港',
        title: '误拆碎段',
        charCount: 420,
        previewSnippet: '他推开了门…'
      },
      {
        tempId: 't3',
        volumeTitle: '第一卷 雾港',
        title: '第2章 失踪名单',
        charCount: 3100,
        previewSnippet: '旧收音机沙沙响…'
      }
    ];

    let editable = importTxtMod.toEditablePreviewChapters(rawChapters);
    // P0 一键取消勾选疑似目录/感言短章
    editable = importTxtMod.uncheckShortOrNoticeChapters(editable);
    assert.equal(editable[0].included, false);
    assert.equal(editable[1].included, true);

    // P0 向上合并：将第 2 项（t2 误拆碎段）合并至第 1 项（t1 第1章）
    editable = importTxtMod.mergePreviewChapterUp(editable, 2);
    assert.equal(editable.length, 3);
    assert.equal(editable[1].tempId, 't1');
    assert.equal(editable[1].charCount, 3220);
    assert.equal(editable[1].mergedChildren.length, 1);

    // 展开 commit 载荷：保留 t2 且 mergeWithPrev=true
    const commitChapters = importTxtMod.buildCommitChaptersPayload(editable);
    assert.deepEqual(
      commitChapters.map((c) => ({ tempId: c.tempId, included: c.included, mergeWithPrev: c.mergeWithPrev })),
      [
        { tempId: 't0', included: false, mergeWithPrev: false },
        { tempId: 't1', included: true, mergeWithPrev: false },
        { tempId: 't2', included: true, mergeWithPrev: true },
        { tempId: 't3', included: true, mergeWithPrev: false }
      ]
    );

    // 文案与编码提示逐字核验（OPS C-47 / AUD-02）
    assert.ok(importTxtMod.TXT_IMPORT_UPLOAD_HINT.includes('UTF-16 / UTF-8 / GB18030'));
    assert.equal(
      importTxtMod.TXT_IMPORT_NO_TOKEN_BURN_COPY,
      '导入后默认以草稿入库，不会一次性消耗 AI 额度生成全书摘要。'
    );
  });

  it('ExportModal 支持 Word (.docx) 与设定集 (.md / .json)，0 章空书允许导出设定集（OPS C-49 / C-51）', () => {
    const emptyStats = exportMod.computeExportStats([], 0);
    assert.equal(
      exportMod.validateExportOptions(emptyStats, {
        format: 'docx',
        includeVolumes: true,
        skipEmpty: false
      }).canExport,
      false
    );

    const bookStats = exportMod.computeExportStats([{ content: '第一章正文', wordCount: 5 }], 1);
    assert.equal(
      exportMod.validateExportOptions(bookStats, {
        format: 'docx',
        includeVolumes: true,
        skipEmpty: true
      }).canExport,
      true
    );

    // 0 章节空书仍允许导出设定集
    assert.equal(
      exportMod.validateBibleExportOptions({ format: 'md', sections: ['story_core', 'characters'] })
        .canExport,
      true
    );
    assert.equal(
      exportMod.validateBibleExportOptions({ format: 'json', sections: ['story_core'] }).canExport,
      true
    );
    assert.equal(
      exportMod.validateBibleExportOptions({ format: 'json', sections: [] }).canExport,
      false
    );

    assert.equal(
      homeMod.BOOKSHELF_PRIVACY_FOOTER_COPY,
      '数据保存在本机，支持随时导出 TXT / Markdown / Word 及设定集备份，或接入外部 MCP 客户端'
    );
  });

  it('ContextChatPanel 多会话 OPS C-52 / C-53 文案无「右侧」方位词、接入轻量 workspace_update 域刷新与埋点', () => {
    assert.equal(chatMod.CONVERSATION_EMPTY_NEW_COPY, '当前已是空白新对话，直接开始聊即可');
    assert.equal(chatMod.CONVERSATION_CREATED_COPY, '已开启新对话，旧对话已保留在历史列表中');
    assert.equal(chatMod.CONVERSATION_RENAME_EMPTY_COPY, '对话标题不能为空，已恢复原名称');
    assert.equal(
      chatMod.CONVERSATION_DELETE_BODY_COPY,
      '删除后该对话的聊天记录无法恢复，已保存的小说设定与正文不受影响。'
    );
    assert.equal(
      chatMod.CONVERSATION_DELETE_BODY_COPY.includes('右侧'),
      false,
      'OPS C-53 严禁出现失准方位词「右侧」'
    );
    assert.equal(
      chatMod.CONVERSATION_SHARED_MEMORY_HINT,
      '开启新对话不会丢失书稿记忆——全书设定、角色、伏笔与正文均完全共享。'
    );
    assert.deepEqual(chatMod.validateConversationTitle('   '), { valid: false, title: '' });
    assert.deepEqual(chatMod.validateConversationTitle('  第一卷剧情脑暴  '), {
      valid: true,
      title: '第一卷剧情脑暴'
    });

    const chatSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'chat', 'ContextChatPanel.tsx'),
      'utf8'
    );
    assert.ok(chatSrc.includes('onWorkspaceDomainsUpdate:'));
    assert.ok(chatSrc.includes('applyWorkspaceDomains(event.domains, event.targetId)'));
    assert.ok(chatSrc.includes("emitLocalEvent('conversation_action'"));
    assert.ok(chatSrc.includes('useConfirmDanger()'));

    // WT-4 新增弹窗/抽屉全部接入全局 Escape 栈
    const modalFiles = [
      ['components/home/ImportTxtWizardModal.tsx', 'ESCAPE_PRIORITY.MODAL'],
      ['components/relations/RelationshipModal.tsx', 'ESCAPE_PRIORITY.MODAL'],
      ['components/export/ExportModal.tsx', 'ESCAPE_PRIORITY.MODAL'],
      ['components/settings/ModelApiSettingsPanel.tsx', 'ESCAPE_PRIORITY.MODAL'],
      ['components/app-shell/AppShell.tsx', 'ESCAPE_PRIORITY.MODAL'],
      ['components/asset-hierarchy/LoreEntriesPanel.tsx', 'ESCAPE_PRIORITY.DRAWER'],
      ['components/asset-hierarchy/TimelinePanel.tsx', 'ESCAPE_PRIORITY.DRAWER'],
      ['components/asset-hierarchy/ForeshadowBoard.tsx', 'ESCAPE_PRIORITY.DRAWER']
    ] as const;

    for (const [relPath, expectedPriority] of modalFiles) {
      const src = fs.readFileSync(path.join(SRC_ROOT, relPath), 'utf8');
      assert.ok(src.includes('useModalEscape('), `${relPath} 必须接入 useModalEscape`);
      assert.ok(src.includes(expectedPriority), `${relPath} 必须声明 ${expectedPriority}`);
    }
  });

  it('Stage 3 联调回归：ExportModal expandBibleSectionKeys 完整展开 lore / relationships / volumes', () => {
    const expanded = exportMod.expandBibleSectionKeys(
      exportMod.BIBLE_SECTION_OPTIONS.map((o) => o.key)
    );
    for (const requiredKey of [
      'story_core',
      'worldbuilding',
      'lore',
      'characters',
      'relationships',
      'outlines',
      'volumes',
      'foreshadows',
      'timeline',
      'notes'
    ]) {
      assert.ok(expanded.includes(requiredKey), `设定集导出 sections 必须包含 ${requiredKey}`);
    }
  });

  it('REV MAJOR #3 回归：未命中台账（foreshadowId 为空）的 resolved 线索渲染选择器、未选禁用、选择透传并保留 promote 入口', () => {
    const unmatchedEv = { id: 'ev-unmatched', action: 'resolved', foreshadowId: null };
    const matchedEv = { id: 'ev-matched', action: 'resolved', foreshadowId: 'fore-2' };

    // 1) 未命中台账且项目已有伏笔台账，未选择前禁用「确认回收」「仅记为阶段推进」并展示下拉与 promote
    const ctrlUnselected = foreshadowMod.getSuspectedResolveControls(unmatchedEv, {}, 2);
    assert.equal(ctrlUnselected.needsTargetSelector, true);
    assert.equal(ctrlUnselected.canConfirmOrAdvance, false);
    assert.ok((ctrlUnselected.disabledReason ?? '').includes('选择'));
    assert.equal(ctrlUnselected.showPromote, true);
    assert.equal(
      foreshadowMod.resolveEffectiveEventForeshadowId(unmatchedEv, 'confirm_resolve', {}),
      undefined
    );

    // 2) 下拉选中目标台账后解禁，且 confirm_resolve / mark_advancing 均透传所选 foreshadowId
    const selectedMap = { 'ev-unmatched': 'fore-1' };
    const ctrlSelected = foreshadowMod.getSuspectedResolveControls(unmatchedEv, selectedMap, 2);
    assert.equal(ctrlSelected.needsTargetSelector, true);
    assert.equal(ctrlSelected.canConfirmOrAdvance, true);
    assert.equal(ctrlSelected.effectiveForeshadowId, 'fore-1');
    assert.equal(
      foreshadowMod.resolveEffectiveEventForeshadowId(unmatchedEv, 'confirm_resolve', selectedMap),
      'fore-1'
    );
    assert.equal(
      foreshadowMod.resolveEffectiveEventForeshadowId(unmatchedEv, 'mark_advancing', selectedMap),
      'fore-1'
    );

    // 3) 项目尚无任何台账时，禁用回收/推进并引导通过「转为新伏笔台账」建档
    const ctrlNoLedger = foreshadowMod.getSuspectedResolveControls(unmatchedEv, {}, 0);
    assert.equal(ctrlNoLedger.needsTargetSelector, false);
    assert.equal(ctrlNoLedger.canConfirmOrAdvance, false);
    assert.ok((ctrlNoLedger.disabledReason ?? '').includes('转为新伏笔台账'));
    assert.equal(ctrlNoLedger.showPromote, true);

    // 4) 已自动命中台账时直接可用，无需额外下拉与 promote
    const ctrlMatched = foreshadowMod.getSuspectedResolveControls(matchedEv, {}, 2);
    assert.equal(ctrlMatched.needsTargetSelector, false);
    assert.equal(ctrlMatched.canConfirmOrAdvance, true);
    assert.equal(ctrlMatched.effectiveForeshadowId, 'fore-2');
    assert.equal(ctrlMatched.showPromote, false);

    // 5) 源码核验 suspectedResolve 分支包含目标伏笔下拉、禁用提示与 promote 按钮
    const src = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'asset-hierarchy', 'ForeshadowBoard.tsx'),
      'utf8'
    );
    assert.ok(src.includes('aria-label="选择要同步的目标伏笔"'));
    assert.ok(src.includes('disabled={busy || !resolveCtrl.canConfirmOrAdvance}'));
    assert.ok(src.includes('resolveCtrl.showPromote'));
  });

  it('QA P1-02 回归：ForeshadowBoard 待确认线索横幅采用纵向堆叠、动作区允许自由折行且下拉选择器不撑爆窄栏', () => {
    const src = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'asset-hierarchy', 'ForeshadowBoard.tsx'),
      'utf8'
    );
    const pendingStart = src.indexOf('{pendingEvents.map((ev) => {');
    const pendingEnd = src.indexOf('{/* Loading 骨架态 / Empty 态 / 6 列看板 */}', pendingStart);
    assert.ok(pendingStart > 0 && pendingEnd > pendingStart, '应找到 pendingEvents 渲染片段');
    const pendingSlice = src.slice(pendingStart, pendingEnd);

    assert.equal(
      pendingSlice.includes('sm:flex-row'),
      false,
      '待确认线索卡片严禁在 sm 断点强制横向并排导致 1024px 窄看板文字压成 1 字竖排'
    );
    assert.equal(
      pendingSlice.includes('flex shrink-0 flex-wrap'),
      false,
      '动作区容器严禁使用 shrink-0 导致右侧按钮被裁切出边界'
    );
    assert.ok(pendingSlice.includes('flex flex-col gap-2.5 px-4 py-3'));
    assert.ok(pendingSlice.includes('flex min-w-0 flex-wrap items-center gap-1.5'));
    assert.ok(
      pendingSlice.includes('min-w-0 w-full max-w-full rounded-lg border border-border-strong bg-paper')
    );
  });
});
