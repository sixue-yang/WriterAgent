import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import type { RevisionDiffHunk } from '@/types/workspace';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '..');
const WEB_ROOT = path.resolve(SRC_ROOT, '..');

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

const themeMod = await import('../lib/theme');
const apiMod = await import('../lib/api/writer-agent-api');
const storeMod = await import('../stores/workspace-store');
const confirmMod = await import('../components/ui/confirm-dialog');
const diffMod = await import('../components/diff/RevisionDiffPanel');
const reviewMod = await import('../components/editor/EditorReviewDrawer');
const editorMod = await import('../components/editor/ChapterEditorClient');
const themeToggleMod = await import('../components/ui/ThemeToggle');

describe('WT-3 v1.3: 温润墨纸暗色主题基座、防白闪与 G-03 语义色零硬编码核验（AC-17 / AC-18 / AC-24）', () => {
  it('theme.ts 支持 light/dark/system 三态切换、非法值静默回退 light、持久化与订阅回调', () => {
    assert.equal(themeMod.normalizeThemeMode('light'), 'light');
    assert.equal(themeMod.normalizeThemeMode('dark'), 'dark');
    assert.equal(themeMod.normalizeThemeMode('system'), 'system');
    assert.equal(themeMod.normalizeThemeMode('neon'), 'light');
    assert.equal(themeMod.normalizeThemeMode(null), 'light');

    assert.equal(themeMod.resolveTheme('light', true), 'light');
    assert.equal(themeMod.resolveTheme('dark', false), 'dark');
    assert.equal(themeMod.resolveTheme('system', true), 'dark');
    assert.equal(themeMod.resolveTheme('system', false), 'light');

    const storageMap = new Map<string, string>();
    const classSet = new Set<string>();
    const dataset: Record<string, string> = {};
    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevDocument = (globalThis as { document?: unknown }).document;

    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => storageMap.set(k, v),
        removeItem: (k: string) => storageMap.delete(k)
      },
      matchMedia: () => ({
        matches: true,
        addEventListener: () => {},
        removeEventListener: () => {}
      }),
      addEventListener: () => {},
      removeEventListener: () => {}
    };
    (globalThis as { document?: unknown }).document = {
      documentElement: {
        classList: {
          toggle: (cls: string, force?: boolean) => {
            if (force) classSet.add(cls);
            else classSet.delete(cls);
            return classSet.has(cls);
          },
          contains: (cls: string) => classSet.has(cls)
        },
        dataset
      }
    };

    try {
      const received: Array<{ resolved: string; mode: string }> = [];
      const unsub = themeMod.subscribeThemeChange((resolved, mode) => {
        received.push({ resolved, mode });
      });

      assert.equal(themeMod.applyTheme('dark'), 'dark');
      assert.equal(storageMap.get(themeMod.THEME_STORAGE_KEY), 'dark');
      assert.equal(classSet.has('dark'), true);
      assert.equal(dataset.theme, 'dark');

      assert.equal(themeMod.applyTheme('system'), 'dark');
      assert.equal(themeMod.getStoredTheme(), 'system');

      assert.equal(themeMod.applyTheme('light'), 'light');
      assert.equal(classSet.has('dark'), false);
      assert.equal(dataset.theme, 'light');
      assert.equal(received.length, 3);

      unsub();
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
      if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = prevDocument;
    }

    // 验证 ThemeToggle 选项文案逐字对齐 OPS C-75
    assert.deepEqual(
      themeToggleMod.THEME_OPTIONS.map((o) => o.label),
      ['浅色暖纸', '夜间墨纸', '跟随系统']
    );
  });

  it('G-03: globals.css / tailwind.config.ts / layout.tsx 与 WT-3 首批视图严格对齐 DESIGN.md v1.3.0 且零亮色硬编码', () => {
    const globalsCss = fs.readFileSync(path.join(SRC_ROOT, 'app', 'globals.css'), 'utf8');
    const tailwindCfg = fs.readFileSync(path.join(WEB_ROOT, 'tailwind.config.ts'), 'utf8');
    const layoutSrc = fs.readFileSync(path.join(SRC_ROOT, 'app', 'layout.tsx'), 'utf8');
    const eslintCfg = fs.readFileSync(path.join(WEB_ROOT, 'eslint.config.mjs'), 'utf8');

    // DESIGN.md v1.3.0 锁死暗色语义 Token（含 G-03 指定色值）
    for (const token of [
      '--btn-primary-bg: #1C1917',
      '--btn-primary-fg: #FFFFFF',
      '--btn-primary-bg: #F0EAE0',
      '--btn-primary-fg: #171513',
      '--bubble-user: #E9E4DA',
      '--bubble-user: #312B25',
      '--accent: #E68560',
      '--locked: #C4B5FD',
      '--danger: #D93850',
      '--ink-muted: #A69E93',
      '--canvas-edge:',
      '--canvas-label-bg:',
      '--chart-grid:',
      '--scrollbar-thumb:'
    ]) {
      assert.ok(globalsCss.includes(token), `globals.css 必须包含 DESIGN.md v1.3.0 Token: ${token}`);
    }

    assert.ok(tailwindCfg.includes("'btn-primary'"));
    assert.ok(tailwindCfg.includes("'bubble-user'"));
    assert.ok(layoutSrc.includes('suppressHydrationWarning'));
    assert.ok(layoutSrc.includes('THEME_INIT_SCRIPT'));
    assert.ok(layoutSrc.includes('bg-paper text-ink'));
    assert.ok(eslintCfg.includes('FlatCompat'));
    assert.ok(eslintCfg.includes('next/core-web-vitals'));

    // 全量扫描 WT-3 归属视图文件：严禁残余亮色硬编码 hex / bg-white / bg-ink
    const wt3ViewFiles = [
      path.join(SRC_ROOT, 'app', 'layout.tsx'),
      path.join(SRC_ROOT, 'app', 'not-found.tsx'),
      path.join(SRC_ROOT, 'components', 'ui', 'ThemeToggle.tsx'),
      path.join(SRC_ROOT, 'components', 'ui', 'confirm-dialog.tsx'),
      path.join(SRC_ROOT, 'components', 'ui', 'toast.tsx'),
      path.join(SRC_ROOT, 'components', 'diff', 'RevisionDiffPanel.tsx'),
      path.join(SRC_ROOT, 'components', 'editor', 'EditorReviewDrawer.tsx'),
      path.join(SRC_ROOT, 'components', 'editor', 'ChapterEditorClient.tsx'),
      path.join(SRC_ROOT, 'components', 'workspace', 'RevisionsClient.tsx')
    ];
    for (const file of wt3ViewFiles) {
      const content = fs.readFileSync(file, 'utf8');
      assert.equal(
        /#[0-9A-Fa-f]{6}/.test(content),
        false,
        `${path.basename(file)} 不得包含硬编码 hex 色值`
      );
      assert.equal(
        /\bbg-white\b|\bhover:bg-white\b|\bbg-ink\b/.test(content),
        false,
        `${path.basename(file)} 不得包含 bg-white / bg-ink（应改用 bg-card / bg-btn-primary）`
      );
    }
  });
});

describe('WT-3 v1.3: 34 项全站错误码、26 项隐私事件与 WT-4 契约预暴露（AC-29 / OPS §3 & §5）', () => {
  it('精准映射 v1.3 新增 7 项锁定错误码 + 路径分支，逐字对齐 OPS v1.0.0 §3.2 且零技术泄漏', () => {
    const v13Cases: Array<{
      input: Parameters<typeof apiMod.mapApiErrorMessage>[0];
      expected: string;
    }> = [
      {
        input: { status: 400, code: 'SOURCE_TEXT_TOO_SHORT' },
        expected: '参考原文不足 150 字，请上传或粘贴更完整的样章片段后再提炼'
      },
      {
        input: { status: 404, code: 'EXTRACT_PREVIEW_EXPIRED' },
        expected: '本次提炼预览已过期，请重新上传原文生成预览'
      },
      {
        input: { status: 400, code: 'MATERIAL_INVALID_CATEGORY' },
        expected: '素材分类无效，请从六大标准文笔分类中重新选择'
      },
      {
        input: { status: 400, code: 'WRITING_PARAMS_INVALID' },
        expected: '创作参数设置无效，请重新选择叙事视角或平台节奏'
      },
      {
        input: { status: 400, code: 'CHAPTER_TOO_SHORT_FOR_REVIEW' },
        expected: '当前章节不足 100 字，先多写几段再请主编审稿吧'
      },
      {
        input: { status: 404, code: 'EDITOR_REVIEW_ANNOTATION_NOT_FOUND' },
        expected: '未找到对应的审稿批注，请刷新审稿单后重试'
      },
      {
        input: { status: 403, code: 'FEATURE_DISABLED' },
        expected: '该功能已在设置中被关闭，如需使用请先前往开启'
      },
      {
        input: {
          status: 400,
          code: 'UPLOAD_INVALID_TYPE',
          path: '/api/materials/extract-from-source/preview'
        },
        expected: '仅支持上传 .txt、.md 或 .docx 标杆原文文件'
      },
      {
        input: {
          status: 409,
          code: 'REVISION_CONFLICT',
          path: '/api/projects/p1/chapters/c1/editor-review/polish-annotation'
        },
        expected: '正文已改动导致原段落位置变化，请重新审稿后再精修'
      }
    ];

    for (const c of v13Cases) {
      const actual = apiMod.mapApiErrorMessage(c.input);
      assert.equal(actual, c.expected);
      assert.ok(!/\/api\/|failed:\s*\d+|Traceback|HTTP\s+\d{3}/i.test(actual));
    }
  });

  it('完整纳入 OPS v1.0.0 新增 9 项本地隐私事件（累计 26 项），严格裁剪敏感字段且零网络外发', () => {
    apiMod.clearLocalEvents();
    const originalFetch = globalThis.fetch;
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('must not call fetch');
    }) as typeof fetch;

    try {
      apiMod.emitLocalEvent('source_extract_previewed', {
        file_ext: 'docx',
        mode: 'rule',
        char_count: 3200,
        item_count: 24,
        noise_count: 4,
        fallback_suggested: false,
        ...({ sourceText: '严禁落盘的标杆原文' } as Record<string, unknown>)
      } as Parameters<typeof apiMod.emitLocalEvent<'source_extract_previewed'>>[1]);

      apiMod.emitLocalEvent('source_extract_committed', {
        extract_style: true,
        extract_materials: true,
        selected_items: 20,
        bound_to_project: true
      });

      apiMod.emitLocalEvent('plagiarism_guard_triggered', {
        level: 'high',
        max_consecutive_chars: 14,
        auto_rewritten: true,
        threshold_chars: 12
      });

      apiMod.emitLocalEvent('editor_review_completed', {
        overall_score: 82,
        annotation_count: 3,
        critical_count: 1,
        latency_ms: 1420
      });

      apiMod.emitLocalEvent('editor_review_annotation_polished', {
        dimension: 'ending_hook',
        polish_intensity: 'medium'
      });

      apiMod.emitLocalEvent('writing_params_updated', {
        scope: 'book',
        pov_mode: 'third_limited',
        platform_pacing: 'fanqie_fast',
        target_words: 3000,
        golden_three_guard: true
      });

      apiMod.emitLocalEvent('demo_project_seeded', {
        ok: true,
        existing_project_count: 0
      });

      apiMod.emitLocalEvent('feature_flags_updated', {
        changed_keys_count: 2,
        auto_memory_sync: false,
        plagiarism_guard: true,
        word_count_drop_guard: true
      });

      apiMod.emitLocalEvent('local_stats_cleared', { ok: true });

      assert.equal(fetchCalled, false);
      const events = apiMod.getLocalEvents();
      assert.equal(events.length, 9);
      assert.equal('sourceText' in (events[0].payload as Record<string, unknown>), false);
      assert.equal(events[2].event, 'plagiarism_guard_triggered');
      assert.equal(events[8].event, 'local_stats_cleared');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('完整预暴露 RFC §5.3 要求供 WT-4 消费的全部 15 个 v1.3 API 函数与 Store 契约', async () => {
    const requiredApiExports = [
      'previewSourceExtraction',
      'commitSourceExtraction',
      'toggleMaterialStar',
      'rewriteRevisionPlagiarism',
      'getWritingParams',
      'updateBookWritingParams',
      'updateChapterWritingParams',
      'getEditorReview',
      'runEditorReview',
      'polishEditorReviewAnnotation',
      'seedDemoProject',
      'getLocalStats',
      'clearLocalStats',
      'getFeatureFlags',
      'updateFeatureFlags'
    ] as const;

    for (const fnName of requiredApiExports) {
      assert.equal(
        typeof (apiMod as Record<string, unknown>)[fnName],
        'function',
        `writer-agent-api.ts 必须导出 v1.3 API: ${fnName}`
      );
    }

    // Store 预暴露：polishIntensity / featureFlags / narrowDrawer / settingsFocusSection
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.includes('/api/settings/feature-flags')) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        return new Response(
          JSON.stringify({
            autoMemorySync: body.autoMemorySync ?? true,
            wordCountDropGuard: true,
            wordCountDropThresholdPct: 40,
            llmDeepExtraction: true,
            plagiarismGuard: true,
            plagiarismAutoRewrite: true,
            plagiarismMaxConsecutiveChars: 12,
            autoFollowCanvas: body.autoFollowCanvas ?? false,
            editorReviewEnabled: body.editorReviewEnabled ?? true
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }) as typeof fetch;

    try {
      const st = storeMod.useWorkspaceStore.getState();
      st.setPolishIntensity('deep');
      assert.equal(storeMod.useWorkspaceStore.getState().polishIntensity, 'deep');
      st.setPolishIntensity('medium');

      st.setNarrowDrawer('chat');
      assert.equal(storeMod.useWorkspaceStore.getState().narrowDrawer, 'chat');
      st.setNarrowDrawer('none');

      const loadedFlags = await storeMod.useWorkspaceStore.getState().loadFeatureFlags(true);
      assert.equal(loadedFlags?.autoFollowCanvas, false);
      assert.equal(storeMod.useWorkspaceStore.getState().autoFollowCanvas, false);

      const savedFlags = await storeMod.useWorkspaceStore
        .getState()
        .saveFeatureFlags({ autoFollowCanvas: true, editorReviewEnabled: false });
      assert.equal(savedFlags.editorReviewEnabled, false);
      assert.equal(storeMod.useWorkspaceStore.getState().autoFollowCanvas, true);

      storeMod.useWorkspaceStore.getState().navigateToSettingsSection('feature-flags');
      assert.equal(storeMod.useWorkspaceStore.getState().settingsFocusSection, 'feature-flags');
      assert.equal(storeMod.useWorkspaceStore.getState().context.activePanel, 'settings');
      storeMod.useWorkspaceStore.getState().clearSettingsFocusSection();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('WT-3 v1.3: Diff 防洗稿护栏、主编审稿三段门槛与 G-02 字数进度条（AC-05~07 / AC-11 / AC-14~16 / B-01 / B-05）', () => {
  it('RevisionDiffPanel 高危 Hunk 默认未勾选、排除于【全部采纳】、二次确认默认聚焦取消、溯源卡默认折叠与归一化保真', () => {
    const hunks: RevisionDiffHunk[] = [
      {
        id: 'h-safe',
        hunkIndex: 0,
        kind: 'replace',
        startParagraph: 1,
        endParagraph: 1,
        oldParagraphs: ['旧段一'],
        newParagraphs: ['新段一'],
        oldText: '旧段一',
        newText: '新段一',
        plagiarismLevel: 'safe',
        plagiarismMatches: []
      },
      {
        id: 'h-high',
        hunkIndex: 1,
        kind: 'replace',
        startParagraph: 2,
        endParagraph: 2,
        oldParagraphs: ['旧段二'],
        newParagraphs: ['贴着锈蚀的铁栏杆缓缓向下淌落'],
        oldText: '旧段二',
        newText: '贴着锈蚀的铁栏杆缓缓向下淌落',
        plagiarismLevel: 'high',
        plagiarismMatches: [
          {
            sourceType: 'material',
            sourceName: '雾港描写集',
            matchedText: '贴着锈蚀的铁栏杆缓缓向下淌落',
            charLen: 14
          }
        ]
      }
    ];

    assert.equal(diffMod.isHighRiskPlagiarismHunk(hunks[0]), false);
    assert.equal(diffMod.isHighRiskPlagiarismHunk(hunks[1]), true);

    const initialAccepted = diffMod.computeInitialAcceptedHunkIds(hunks);
    assert.deepEqual(Array.from(initialAccepted), ['h-safe']);

    const safeAcceptAll = diffMod.selectSafeAcceptAllHunkIds(hunks);
    assert.deepEqual(Array.from(safeAcceptAll.acceptedIds), ['h-safe']);
    assert.equal(safeAcceptAll.skippedHighRiskCount, 1);

    const confirmedAcceptAll = diffMod.selectSafeAcceptAllHunkIds(hunks, new Set(['h-high']));
    assert.deepEqual(Array.from(confirmedAcceptAll.acceptedIds), ['h-safe', 'h-high']);
    assert.equal(confirmedAcceptAll.skippedHighRiskCount, 0);

    // S-02 溯源卡默认折叠策略
    assert.equal(diffMod.shouldDefaultExpandProvenance(null), false);
    assert.equal(
      diffMod.shouldDefaultExpandProvenance({
        plagiarismGuard: {
          level: 'safe',
          maxConsecutiveChars: 4,
          overlapRatio: 0.02,
          autoRewritten: false,
          thresholdChars: 12,
          matches: []
        }
      }),
      false
    );
    assert.equal(
      diffMod.shouldDefaultExpandProvenance({
        plagiarismGuard: {
          level: 'medium',
          maxConsecutiveChars: 9,
          overlapRatio: 0.11,
          autoRewritten: false,
          thresholdChars: 12,
          matches: []
        }
      }),
      true
    );
    assert.equal(
      diffMod.shouldDefaultExpandProvenance({
        plagiarismGuard: {
          level: 'high',
          maxConsecutiveChars: 14,
          overlapRatio: 0.18,
          autoRewritten: false,
          thresholdChars: 12,
          matches: []
        }
      }),
      true
    );

    // 高危 Hunk 手动勾选确认框强制 danger: true 且默认聚焦【取消】
    const confirmDialog = diffMod.resolveHighRiskHunkConfirmDialog();
    assert.equal(confirmDialog.danger, true);
    assert.equal(confirmMod.resolveConfirmDefaultFocus(confirmDialog), 'cancel');

    // normalizeRevisionDiffResponse 保留 provenance 与 Hunk 级 plagiarism 字段（兼容 snake_case）
    const normalized = apiMod.normalizeRevisionDiffResponse({
      revisionId: 'rev-v13',
      status: 'pending',
      scope: 'segment',
      sourceEngine: 'fusion',
      hasConflict: false,
      wordDropTriggered: false,
      polish_intensity: 'deep',
      provenance: {
        polishIntensity: 'deep',
        beforeDeAiScore: 62,
        afterDeAiScore: 89,
        scoreDelta: 27,
        plagiarismGuard: {
          level: 'high',
          maxConsecutiveChars: 14,
          overlapRatio: 0.18,
          autoRewritten: false,
          thresholdChars: 12,
          matches: []
        }
      },
      hunks: [
        {
          id: 'h-1',
          op: 'replace',
          paragraphIndex: 1,
          originalParagraphs: ['甲'],
          revisedParagraphs: ['乙'],
          plagiarism_level: 'high',
          plagiarism_matches: [
            {
              sourceType: 'material',
              sourceName: '参考集',
              matchedText: '十二个连续重合字示例测试',
              charLen: 12
            }
          ]
        }
      ],
      stats: { originalChars: 100, revisedChars: 102, deltaChars: 2, hunkCount: 1 }
    } as unknown as Parameters<typeof apiMod.normalizeRevisionDiffResponse>[0]);

    assert.equal(normalized.polishIntensity, 'deep');
    assert.equal(normalized.provenance?.afterDeAiScore, 89);
    assert.equal(normalized.hunks[0].plagiarismLevel, 'high');
    assert.equal(normalized.hunks[0].plagiarismMatches?.[0]?.charLen, 12);

    const diffSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'diff', 'RevisionDiffPanel.tsx'),
      'utf8'
    );
    assert.ok(diffSrc.includes('学技法不抄原句'));
    assert.ok(diffSrc.includes('一键避重重写'));
    assert.ok(diffSrc.includes('rewriteRevisionPlagiarism'));
  });

  it('EditorReviewDrawer 三段字数门槛、特殊章定位标签、防漂移摘录校验、分数差徽标与关键文案契约', () => {
    assert.equal(reviewMod.classifyReviewWordGate(0), 'too_short');
    assert.equal(reviewMod.classifyReviewWordGate(99), 'too_short');
    assert.equal(reviewMod.classifyReviewWordGate(100), 'quick_preview');
    assert.equal(reviewMod.classifyReviewWordGate(299), 'quick_preview');
    assert.equal(reviewMod.classifyReviewWordGate(300), 'full_llm');
    assert.equal(reviewMod.classifyReviewWordGate(2400), 'full_llm');

    assert.deepEqual(
      reviewMod.CHAPTER_TAG_OPTIONS.map((o) => o.label),
      ['常规', '日常过渡', '卷末收束', '大结局']
    );

    const chapterText = '第一段海雾漫上石阶。\n\n第二段电台响起一阵急促电流声。\n第三段她关紧了门窗。';
    assert.equal(reviewMod.checkAnnotationExcerptMatch(chapterText, 2, '第二段电台响起一阵急促'), true);
    assert.equal(reviewMod.checkAnnotationExcerptMatch(chapterText, 2, '完全不同的另一段开头文字'), false);
    assert.equal(reviewMod.checkAnnotationExcerptMatch(chapterText, 9, '第一段'), false);

    assert.equal(reviewMod.formatReviewScoreDelta(82, 75), '较上次 +7 分');
    assert.equal(reviewMod.formatReviewScoreDelta(75, 75), '与上次持平');
    assert.equal(reviewMod.formatReviewScoreDelta(68, 75), '较上次 -7 分');
    assert.equal(reviewMod.formatReviewScoreDelta(80, null), null);

    const reviewSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'editor', 'EditorReviewDrawer.tsx'),
      'utf8'
    );
    assert.ok(reviewSrc.includes('去功能开关'));
    assert.ok(reviewSrc.includes('重新审稿'));
    assert.ok(reviewSrc.includes('0-Token 基础快览'));

    // 集成契约回归：dimensions 支持 FastAPI 嵌套 EditorReviewDimensionScore 对象与平铺数值双形态
    const nestedReview = {
      id: 'rev-1',
      projectId: 'p1',
      chapterId: 'c1',
      overallScore: 81,
      dimensions: {
        ooc: { score: 88, label: '角色 OOC', weight: 0.25, comment: '贴合人设', hasCriticalOoc: false },
        pacing_payoff: { score: 79, label: '爽点节奏', weight: 0.3 },
        density_bloat: { score: 82, label: '信息密度', weight: 0.25 },
        ending_hook: { score: 74, label: '追读钩子', weight: 0.2, fakeHookPenalized: false }
      },
      summary: '整体稳健',
      annotations: [],
      createdAt: '2026-12-26T00:00:00Z'
    };
    assert.equal(reviewMod.resolveDimensionScore(nestedReview, 'ooc'), 88);
    assert.equal(reviewMod.resolveDimensionScore(nestedReview, 'pacing_payoff'), 79);
    assert.equal(reviewMod.resolveDimensionScore(nestedReview, 'density_bloat'), 82);
    assert.equal(reviewMod.resolveDimensionScore(nestedReview, 'ending_hook'), 74);

    const flatReview = {
      ...nestedReview,
      dimensions: { ooc: 90, pacingPayoff: 84, densityBloat: 77, endingHook: 71 }
    };
    assert.equal(reviewMod.resolveDimensionScore(flatReview, 'ooc'), 90);
    assert.equal(reviewMod.resolveDimensionScore(flatReview, 'pacing_payoff'), 84);
    assert.equal(reviewMod.resolveDimensionScore(flatReview, 'density_bloat'), 77);
    assert.equal(reviewMod.resolveDimensionScore(flatReview, 'ending_hook'), 71);

    const diffSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'diff', 'RevisionDiffPanel.tsx'),
      'utf8'
    );
    assert.ok(diffSrc.includes('guard.disabled || guard.guardDisabled'));
    // QA-R1 P2-4 & P2-5: keyRules 可选链防护 + 溯源卡展开限高内滚
    assert.ok(diffSrc.includes('(styleProfile.keyRules?.length ?? 0) > 0'));
    assert.ok(diffSrc.includes('max-h-[32vh]') && diffSrc.includes('overflow-y-auto'));
  });

  it('QA-R1 P1-1: 多会话冷启动竞态不丢弃、首帧直写 workspace.conversations 与同项目保活', async () => {
    const storeMod = (await import(
      pathToFileURL(path.join(SRC_ROOT, 'stores', 'workspace-store.ts')).href
    )) as typeof import('@/stores/workspace-store');

    const origFetch = globalThis.fetch;
    const convList = [
      { id: 'conv-1', projectId: 'proj-cold', title: '主线推演', messageCount: 6, createdAt: '2026-12-26T00:00:00Z', updatedAt: '2026-12-26T01:00:00Z' },
      { id: 'conv-2', projectId: 'proj-cold', title: '人设打磨', messageCount: 2, createdAt: '2026-12-26T02:00:00Z', updatedAt: '2026-12-26T02:30:00Z' }
    ];
    try {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(convList), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })) as typeof fetch;

      // 场景 1：冷启动时 refreshConversations 早于 applyWorkspace 返回（context.projectId 仍为空）绝不丢弃
      storeMod.useWorkspaceStore.setState({
        workspace: undefined,
        context: { projectId: '', activePanel: 'dashboard', selectedParagraphIds: [], activeMaterialLibraryIds: [] },
        conversations: [],
        conversationsProjectId: null,
        targetProjectId: 'proj-cold'
      });
      await storeMod.useWorkspaceStore.getState().refreshConversations('proj-cold');
      assert.equal(storeMod.useWorkspaceStore.getState().conversations.length, 2);

      // 场景 2：随后 applyWorkspace（即使未携带 conversations 字段）同项目绝不置空已拉取会话
      const baseWs = {
        projects: [],
        project: { id: 'proj-cold', name: '冷启动测试书', genre: '悬疑', state: '连载中', storyCore: '', chapterCount: 0, wordCount: 0, updatedLabel: '刚刚', updatedAt: '2026-12-26T00:00:00Z' },
        chapters: [],
        activeChapter: null,
        storyAssets: [],
        materialLibraries: [],
        availableMaterialLibraries: [],
        context: { projectId: 'proj-cold', activePanel: 'dashboard' as const, selectedParagraphIds: [], activeMaterialLibraryIds: [] },
        messages: [],
        agentRuns: [],
        revisions: []
      };
      storeMod.useWorkspaceStore.getState().applyWorkspace(baseWs);
      assert.equal(storeMod.useWorkspaceStore.getState().conversations.length, 2);

      // 场景 3：带 workspace.conversations 时首帧直接写入
      storeMod.useWorkspaceStore.getState().applyWorkspace({
        ...baseWs,
        project: { ...baseWs.project, id: 'proj-next' },
        context: { ...baseWs.context, projectId: 'proj-next' },
        conversations: [{ ...convList[0], id: 'conv-next', projectId: 'proj-next', title: '新书首帧会话' }]
      });
      assert.equal(storeMod.useWorkspaceStore.getState().conversations.length, 1);
      assert.equal(storeMod.useWorkspaceStore.getState().conversations[0].title, '新书首帧会话');

      // 场景 4：跨项目切换且新工作区无 conversations 字段时清空旧项目会话
      storeMod.useWorkspaceStore.getState().applyWorkspace({
        ...baseWs,
        project: { ...baseWs.project, id: 'proj-other' },
        context: { ...baseWs.context, projectId: 'proj-other' }
      });
      assert.equal(storeMod.useWorkspaceStore.getState().conversations.length, 0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('ChapterEditorClient G-02 目标字数进度微条（>130% 超长警示）与 3 档润色力度选项', () => {
    assert.equal(editorMod.WORD_PROGRESS_OVER_THRESHOLD_PCT, 130);

    const under = editorMod.computeWordProgressMeta(1500, {
      targetWordsPerChapter: 3000,
      povMode: 'third_limited',
      platformPacing: 'fanqie_fast'
    });
    assert.equal(under.pct, 50);
    assert.equal(under.barColorClass, 'bg-accent/70');
    assert.ok(under.tooltipText.includes('有限第三人称'));
    assert.ok(under.tooltipText.includes('番茄快节奏'));
    assert.equal(under.tooltipText.includes('已超出目标字数'), false);

    const onTarget = editorMod.computeWordProgressMeta(3600, { targetWordsPerChapter: 3000 });
    assert.equal(onTarget.pct, 120);
    assert.equal(onTarget.barColorClass, 'bg-success');
    assert.equal(onTarget.tooltipText.includes('已超出目标字数'), false);

    const atCap = editorMod.computeWordProgressMeta(3900, { targetWordsPerChapter: 3000 });
    assert.equal(atCap.pct, 130);
    assert.equal(atCap.barColorClass, 'bg-success');
    assert.equal(atCap.tooltipText.includes('已超出目标字数'), false);

    const over = editorMod.computeWordProgressMeta(4200, { targetWordsPerChapter: 3000 });
    assert.equal(over.pct, 140);
    assert.equal(over.clampedPct, 100);
    assert.equal(over.barColorClass, 'bg-warn');
    assert.ok(over.tooltipText.includes('已超出目标字数'));

    assert.deepEqual(
      editorMod.POLISH_INTENSITY_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
      [
        { value: 'light', label: '轻度' },
        { value: 'medium', label: '中度' },
        { value: 'deep', label: '深度' }
      ]
    );
  });
});
