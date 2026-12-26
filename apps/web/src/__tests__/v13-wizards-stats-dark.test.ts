import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import type { SourceExtractMaterialItem } from '@/types/workspace';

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
      return { url: `v13-wt4-stub://${specifier}`, shortCircuit: true };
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
    if (url === 'v13-wt4-stub://next/link') {
      return {
        format: 'module',
        source: 'export default function Link(props) { return props.children ?? null; }',
        shortCircuit: true
      };
    }
    if (url === 'v13-wt4-stub://next/navigation') {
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
const extractMod = await import('../components/materials/SourceDualExtractModal');
const paramsMod = await import('../components/settings/WritingParamsCard');
const flagsMod = await import('../components/settings/FeatureFlagsPanel');
const statsMod = await import('../components/stats/WritingStatsPanel');
const homeMod = await import('../components/home/BookshelfHome');
const shellMod = await import('../components/app-shell/AppShell');
const chatMod = await import('../components/chat/ContextChatPanel');
const relGraphMod = await import('../components/relations/RelationsGraphPanel');

const WT4_VIEW_FILES = [
  'app/stats/page.tsx',
  'components/materials/SourceDualExtractModal.tsx',
  'components/materials/MaterialImportClient.tsx',
  'components/stats/WritingStatsPanel.tsx',
  'components/settings/FeatureFlagsPanel.tsx',
  'components/settings/WritingParamsCard.tsx',
  'components/settings/ModelApiSettingsPanel.tsx',
  'components/workspace/SettingsClient.tsx',
  'components/dashboard/ProjectDashboard.tsx',
  'components/home/BookshelfHome.tsx',
  'components/home/ImportTxtWizardModal.tsx',
  'components/app-shell/AppShell.tsx',
  'components/workbench/WorkbenchMain.tsx',
  'components/chat/ContextChatPanel.tsx',
  'components/relations/RelationsGraphPanel.tsx',
  'components/relations/RelationshipModal.tsx',
  'components/export/ExportModal.tsx',
  'components/asset-hierarchy/ForeshadowBoard.tsx',
  'components/asset-hierarchy/ChapterOutlineEditor.tsx',
  'components/asset-hierarchy/AssetTree.tsx',
  'components/asset-hierarchy/AssetsOverview.tsx',
  'components/asset-hierarchy/BookOutlineEditor.tsx',
  'components/asset-hierarchy/VolumeOutlineEditor.tsx',
  'components/asset-hierarchy/CharacterEditDrawer.tsx',
  'components/asset-hierarchy/LoreEntriesPanel.tsx',
  'components/asset-hierarchy/TimelinePanel.tsx',
  'components/chapter-tree/ChapterTreeByVolume.tsx',
  'components/chapter-tree/CharacterStatePanel.tsx'
] as const;

describe('WT-4 v1.3: G-03 全站 28 个视图暗色主题零硬编码与关系图谱 Canvas 动态 Token', () => {
  it('全部 WT-4 归属的 28 个视图文件零硬编码 hex、零 bg-white、零独立 bg-ink 残留', () => {
    for (const rel of WT4_VIEW_FILES) {
      const fullPath = path.join(SRC_ROOT, rel);
      const src = fs.readFileSync(fullPath, 'utf8');
      assert.equal(
        /#[0-9A-Fa-f]{6}/.test(src),
        false,
        `${rel} 不得包含硬编码 6 位 hex 色值`
      );
      assert.equal(
        /\b(?:hover:)?bg-white\b|\bbg-ink(?![a-zA-Z0-9-])/.test(src),
        false,
        `${rel} 不得包含 bg-white 或独立 bg-ink（须迁移至 bg-card / bg-btn-primary）`
      );
    }
  });

  it('RelationsGraphPanel 动态读取 CSS 变量、订阅主题切换并对孤立节点执行边标签避让（P2-03）', () => {
    const tokens = relGraphMod.readCanvasThemeTokens();
    assert.ok(tokens.ink && tokens.accent && tokens.canvasEdge && tokens.canvasLabelBg);

    const src = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'relations', 'RelationsGraphPanel.tsx'),
      'utf8'
    );
    assert.ok(src.includes('subscribeThemeChange('));
    assert.ok(src.includes('getComputedStyle(document.documentElement)'));

    // P2-03：孤立节点位于连线中点附近时应受到斥力推离中点标签区
    const nodes = [
      { id: 'a', name: '甲', role: 'protagonist', x: 200, y: 260, vx: 0, vy: 0, pinned: true },
      { id: 'b', name: '乙', role: 'antagonist', x: 400, y: 260, vx: 0, vy: 0, pinned: true },
      { id: 'iso', name: '路人', role: 'minor', x: 302, y: 262, vx: 0, vy: 0, pinned: false }
    ];
    const rels = [
      {
        id: 'r1',
        projectId: 'p1',
        characterIdA: 'a',
        characterIdB: 'b',
        relType: '宿敌'
      }
    ];
    const initialDist = Math.hypot(nodes[2].x - 300, nodes[2].y - 260);
    for (let i = 0; i < 40; i += 1) {
      relGraphMod.stepForceSimulation(nodes, rels, 700, 500);
    }
    const finalDist = Math.hypot(nodes[2].x - 300, nodes[2].y - 260);
    assert.ok(
      finalDist > initialDist + 20,
      `孤立节点应明显远离边中点标签区（initial=${initialDist.toFixed(1)}, final=${finalDist.toFixed(1)}）`
    );
  });
});

describe('WT-4 v1.3: M3-1 0-Token 语料双提炼向导（AC-01 ~ AC-03 / B-02 / OPS C-56 ~ C-58）', () => {
  it('0 请求预检支持 .txt/.md/.docx，拦截非法扩展名与 >10MB，且粘贴文本校验 >=150 字并兼容直角引号/破折号', () => {
    apiMod.clearLocalEvents();
    assert.equal(extractMod.preflightSourceExtractFile({ name: 'sample.txt', size: 2048 }).ok, true);
    assert.equal(extractMod.preflightSourceExtractFile({ name: 'sample.md', size: 2048 }).ok, true);
    assert.equal(extractMod.preflightSourceExtractFile({ name: 'sample.docx', size: 4096 }).ok, true);

    const badExt = extractMod.preflightSourceExtractFile({ name: 'malware.exe', size: 1024 });
    assert.equal(badExt.ok, false);
    if (!badExt.ok) assert.equal(badExt.code, 'UPLOAD_INVALID_TYPE');

    const tooBig = extractMod.preflightSourceExtractFile({
      name: 'huge.docx',
      size: extractMod.SOURCE_EXTRACT_MAX_BYTES + 1
    });
    assert.equal(tooBig.ok, false);
    if (!tooBig.ok) assert.equal(tooBig.code, 'UPLOAD_TOO_LARGE');

    assert.equal(apiMod.getLocalEvents().length, 2);

    const shortText = extractMod.validateSourcePasteText('「太短了」——不足一百五十字。');
    assert.equal(shortText.ok, false);
    if (!shortText.ok) assert.equal(shortText.code, 'SOURCE_TEXT_TOO_SHORT');

    const longCornerQuoteText = '「海雾漫过石阶，锈蚀的铁栏杆向下淌着冷水。」『别回头——』'.repeat(8);
    assert.equal(extractMod.validateSourcePasteText(longCornerQuoteText).ok, true);
  });

  it('质量门禁 <45 默认取消勾选、单次入库 <=80 条上限与六大标准分类核验', () => {
    assert.deepEqual(extractMod.STANDARD_MATERIAL_CATEGORIES, [
      '环境渲染',
      '动作打斗',
      '神态心理',
      '对话潜台词',
      '情绪张力与反转',
      '金句比喻'
    ]);

    const rawItems: SourceExtractMaterialItem[] = [
      {
        tempId: 'i1',
        category: '动作打斗',
        text: '她把茶杯轻轻搁回托盘，指节在瓷沿停了半秒，没有抬头。',
        usage: '用器物停顿表现压迫感',
        painPoints: ['AI味重'],
        avoidAiWords: ['眼神微冷'],
        qualityScore: 82,
        copyRisk: 'low',
        isNoise: false,
        selected: true
      },
      {
        tempId: 'i2',
        category: '神态心理',
        text: '他心中不由得涌起一阵难以言喻的情绪。',
        usage: '低质噪点',
        painPoints: [],
        avoidAiWords: [],
        qualityScore: 38,
        copyRisk: 'low',
        isNoise: false,
        selected: true
      }
    ];
    const normalized = extractMod.normalizePreviewMaterialItems(rawItems);
    assert.equal(normalized[0].selected, true);
    assert.equal(normalized[1].isNoise, true);
    assert.equal(normalized[1].selected, false);

    // 超过 80 条拦截
    const manyItems = Array.from({ length: 81 }, (_, idx) => ({
      ...normalized[0],
      tempId: `m-${idx}`,
      selected: true
    }));
    const overLimit = extractMod.validateCommitSelection({
      extractStyle: true,
      extractMaterials: true,
      items: manyItems
    });
    assert.equal(overLimit.ok, false);
    assert.equal(overLimit.selectedCount, 81);

    const modalSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'materials', 'SourceDualExtractModal.tsx'),
      'utf8'
    );
    assert.ok(modalSrc.includes('useModalEscape('));
    assert.ok(modalSrc.includes('ESCAPE_PRIORITY.MODAL'));
    assert.ok(modalSrc.includes('z-[300]'));
    assert.ok(modalSrc.includes('去功能开关'));
  });
});

describe('WT-4 v1.3: M3-2 创作参数、M3-4 去黑话/示例书/窄屏抽屉、M3-5 统计/Flags 与 v1.2 P2 收口', () => {
  it('WritingParamsCard 校验字数/视角/节奏/备注上限，且 ChapterOutlineEditor 支持 povCharacterName 与 chapterTag 覆写', () => {
    assert.equal(paramsMod.validateWritingParamsDraft(paramsMod.DEFAULT_WRITING_PARAMS).ok, true);
    assert.equal(
      paramsMod.validateWritingParamsDraft({ targetWordsPerChapter: 200 }).ok,
      false
    );
    assert.equal(
      paramsMod.validateWritingParamsDraft({ targetWordsPerChapter: 20000 }).ok,
      false
    );
    assert.equal(
      paramsMod.validateWritingParamsDraft({ customStyleNote: '字'.repeat(201) }).ok,
      false
    );
    const summary = paramsMod.formatWritingParamsSummary({
      targetWordsPerChapter: 4000,
      povMode: 'third_limited',
      povCharacterName: '林栖',
      platformPacing: 'fanqie_fast'
    });
    assert.ok(summary.includes('4,000'));
    assert.ok(summary.includes('林栖'));
    assert.ok(summary.includes('番茄快节奏'));

    const outlineSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'asset-hierarchy', 'ChapterOutlineEditor.tsx'),
      'utf8'
    );
    assert.ok(outlineSrc.includes('povCharacterName'));
    assert.ok(outlineSrc.includes('chapterTag'));
    assert.ok(outlineSrc.includes('恢复继承全书'));
    assert.ok(outlineSrc.includes('updateChapterWritingParams'));
  });

  it('BookshelfHome 去工程黑话 C-77/C-78/C-79、AppShell 窄屏 <=1024px 抽屉与 ContextChatPanel P2-03 防闪', () => {
    assert.equal(homeMod.BOOKSHELF_SUBTITLE_COPY, '中文长篇 AI 共创工作台');
    assert.equal(homeMod.BOOKSHELF_SEED_DEMO_BUTTON_COPY, '加载体验示例书');
    assert.equal(homeMod.BOOKSHELF_API_GUIDE_STEPS.length, 3);

    const homeSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'home', 'BookshelfHome.tsx'),
      'utf8'
    );
    assert.equal(homeSrc.includes('DeepSeek Harness'), false);
    assert.equal(homeSrc.includes('.runtime/api'), false);
    assert.equal(homeSrc.includes('SQLite'), false);
    assert.ok(homeSrc.includes('环境排查详情（开发者）'));
    assert.ok(homeSrc.includes('ThemeToggle'));
    assert.ok(homeSrc.includes('href="/stats"'));

    assert.equal(shellMod.isNarrowViewportWidth(1024), true);
    assert.equal(shellMod.isNarrowViewportWidth(1025), false);
    const shellSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'app-shell', 'AppShell.tsx'),
      'utf8'
    );
    assert.ok(shellSrc.includes('ThemeToggle'));
    assert.ok(shellSrc.includes('narrowDrawer'));
    assert.ok(shellSrc.includes('ESCAPE_PRIORITY.DRAWER'));
    assert.ok(shellSrc.includes('加载体验示例书'));

    // P2-03：首帧直接从 workspaceConversations 同步解析真实会话标题，不闪现「新对话」
    const title = chatMod.resolveActiveConversationTitle({
      activeConversationId: 'conv-2',
      conversations: [],
      workspaceConversations: [{ id: 'conv-2', title: '第一卷电台谜案' }],
      messages: []
    });
    assert.equal(title, '第一卷电台谜案');

    const chatSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'chat', 'ContextChatPanel.tsx'),
      'utf8'
    );
    assert.equal(chatSrc.includes('apps/dsh'), false);
    assert.equal(chatSrc.includes('npm install'), false);
    assert.ok(chatSrc.includes('bg-bubble-user'));
  });

  it('WritingStatsPanel（C-80~82）、FeatureFlagsPanel（6 项开关 C-83~85）与 v1.2 P2（ExportModal / ForeshadowBoard）', async () => {
    assert.ok(statsMod.STATS_PRIVACY_BANNER_COPY.includes('零云端上传'));
    assert.ok(statsMod.STATS_TODAY_TOOLTIP_COPY.includes('导入旧稿与体验示例书不计入'));
    assert.equal(statsMod.STATS_CLEAR_CONFIRM_TITLE, '清空全部本地创作统计？');
    assert.equal(statsMod.formatTodayDeltaLabel(320), '较昨日 +320');
    assert.deepEqual(statsMod.formatDeAiImprovement(62, 87), {
      text: '62 → 87（+25）',
      delta: 25
    });
    const layout = statsMod.buildSvgBarLayout([
      { date: '2026-12-25', netWords: 1200, wordsAdded: 1200, savesCount: 3 },
      { date: '2026-12-26', netWords: 2400, wordsAdded: 2400, savesCount: 5 }
    ]);
    assert.equal(layout.bars.length, 2);
    assert.ok(layout.bars[1].height > layout.bars[0].height);

    // 6 项 Feature Flags 开关及数值边界校验
    assert.equal(flagsMod.FEATURE_FLAG_ITEMS.length, 6);
    assert.equal(flagsMod.FEATURE_FLAGS_SAVED_COPY, '功能开关已保存并立即生效');
    assert.equal(flagsMod.validateFeatureFlagsDraft(flagsMod.DEFAULT_FEATURE_FLAGS).ok, true);
    assert.equal(
      flagsMod.validateFeatureFlagsDraft({
        ...flagsMod.DEFAULT_FEATURE_FLAGS,
        wordCountDropThresholdPct: 10
      }).ok,
      false
    );
    assert.equal(
      flagsMod.validateFeatureFlagsDraft({
        ...flagsMod.DEFAULT_FEATURE_FLAGS,
        plagiarismMaxConsecutiveChars: 25
      }).ok,
      false
    );
    assert.equal(
      flagsMod.countChangedFeatureFlagKeys(flagsMod.DEFAULT_FEATURE_FLAGS, {
        ...flagsMod.DEFAULT_FEATURE_FLAGS,
        autoMemorySync: false,
        editorReviewEnabled: false
      }),
      2
    );

    // v1.2 P2：ExportModal 宽 >= 500px + 格式标签防折行；ForeshadowBoard 收起按钮防竖排
    const exportSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'export', 'ExportModal.tsx'),
      'utf8'
    );
    assert.ok(exportSrc.includes('whitespace-nowrap text-[12.5px] font-semibold'));

    const boardSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'asset-hierarchy', 'ForeshadowBoard.tsx'),
      'utf8'
    );
    assert.ok(
      boardSrc.includes('inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px]')
    );

    // 集成契约回归：SourceDualExtractModal 兼容后端 avoidAiWords 字符串与数组双形态
    assert.deepEqual(
      extractMod.normalizeAvoidAiWords('眼神坚定、嘴角勾起，空气仿佛凝固'),
      ['眼神坚定', '嘴角勾起', '空气仿佛凝固']
    );
    assert.deepEqual(extractMod.normalizeAvoidAiWords(['眼神坚定', '']), ['眼神坚定']);
    assert.deepEqual(extractMod.normalizeAvoidAiWords(''), []);
    assert.equal(extractMod.serializeAvoidAiWords(['眼神坚定', '嘴角勾起']), '眼神坚定、嘴角勾起');
    assert.equal(extractMod.serializeAvoidAiWords(' 眼神坚定 '), '眼神坚定');

    // REV-R1 #4 [MINOR]: ImportTxtWizardModal 零 SQLite 工程黑话（C-77）
    const importTxtSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'home', 'ImportTxtWizardModal.tsx'),
      'utf8'
    );
    assert.equal(/\bSQLite\b/i.test(importTxtSrc), false);
    assert.ok(importTxtSrc.includes('仅在本机安全事务入库，零云端上传'));

    // REV-R1 #5 [MINOR]: SettingsClient 3.2s 高亮清除定时器拆至独立 [highlightedSection] effect
    const settingsSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'workspace', 'SettingsClient.tsx'),
      'utf8'
    );
    assert.ok(settingsSrc.includes('}, [highlightedSection]);'));

    // QA-R1 [5B-P2-7]: formatChapterDisplayTitle 展示层去重「第 N 章」前缀与空回退
    const treeMod = (await import(
      pathToFileURL(path.join(SRC_ROOT, 'components', 'chapter-tree', 'ChapterTreeByVolume.tsx')).href
    )) as typeof import('@/components/chapter-tree/ChapterTreeByVolume');
    assert.equal(treeMod.formatChapterDisplayTitle('第一章 雾夜归来'), '雾夜归来');
    assert.equal(treeMod.formatChapterDisplayTitle('第 12 章：断钥'), '断钥');
    assert.equal(treeMod.formatChapterDisplayTitle('第二十三章·暗道'), '暗道');
    assert.equal(treeMod.formatChapterDisplayTitle('第3章-决战'), '决战');
    assert.equal(treeMod.formatChapterDisplayTitle('第一章'), '第一章');
    assert.equal(treeMod.formatChapterDisplayTitle('第 5 章 '), '第 5 章');
    assert.equal(treeMod.formatChapterDisplayTitle('序章 沉船'), '序章 沉船');
  });
});
