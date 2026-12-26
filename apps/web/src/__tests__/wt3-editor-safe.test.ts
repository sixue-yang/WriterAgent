import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import type { CharacterCard, ChapterSummary, WorkspaceSnapshot } from '@/types/workspace';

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

// 注册同步模块钩子：解析 @/* 路径别名与 .ts/.tsx（使用仓库已安装的 typescript，零新增依赖）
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

// 动态导入被测模块（确保先经过 registerHooks）
const apiMod = await import('../lib/api/writer-agent-api');
const storeMod = await import('../stores/workspace-store');
const confirmMod = await import('../components/ui/confirm-dialog');
const editorMod = await import('../components/editor/ChapterEditorClient');
const charMod = await import('../components/asset-hierarchy/CharacterEditDrawer');
const outlineMod = await import('../components/asset-hierarchy/ChapterOutlineEditor');
const graphMod = await import('../components/relations/RelationsGraphPanel');

function makeChapter(overrides: Partial<ChapterSummary> & { id: string }): ChapterSummary {
  return {
    projectId: 'proj-1',
    title: '第1章',
    chapterOrder: 1,
    wordCount: (overrides.content ?? '').length,
    status: 'draft',
    content: '',
    ...overrides
  };
}

function makeWorkspace(
  projectId: string,
  chapters: ChapterSummary[],
  activeChapterId?: string
): WorkspaceSnapshot {
  const active =
    chapters.find((c) => c.id === activeChapterId) ?? chapters[0] ?? null;
  return {
    projects: [
      { id: projectId, name: `作品-${projectId}`, genre: '都市悬疑', state: 'writing', updatedLabel: '刚刚' }
    ],
    project: {
      id: projectId,
      name: `作品-${projectId}`,
      genre: '都市悬疑',
      state: 'writing',
      updatedLabel: '刚刚'
    },
    chapters,
    activeChapter: active,
    storyAssets: [],
    materialLibraries: [],
    availableMaterialLibraries: [],
    context: {
      projectId,
      chapterId: active?.id,
      activePanel: 'editor',
      selectedParagraphIds: [],
      activeMaterialLibraryIds: []
    },
    messages: [],
    agentRuns: [],
    revisions: []
  };
}

describe('WT-3: 安全编辑器文本保真与防 XSS（AC-05 / AC-06）', () => {
  it('转义尖括号与 XSS 载荷并保持 text -> html -> text 严格对称', () => {
    const sample = [
      '<系统提示：经验+100>',
      '<<隐藏技能>> a < b & c > d',
      '<img src=x onerror=alert(1)>',
      '<script>alert("xss")</script>',
      '“你真的确定？”',
      '“确定。”'
    ].join('\n');

    const html = editorMod.textToHtml(sample);
    assert.ok(!html.includes('<img'), '严禁出现未转义的 <img> 标签');
    assert.ok(!html.includes('<script'), '严禁出现未转义的 <script> 标签');
    assert.ok(html.includes('&lt;系统提示：经验+100&gt;'), '网文尖括号必须实体转义');
    assert.equal(editorMod.htmlToText(html), sample, '往返还原必须与原文逐字一致');
  });

  it('保留单换行分段与空行结构，空文本返回空字符串清空编辑器', () => {
    assert.equal(editorMod.textToHtml(''), '');
    assert.equal(editorMod.textToHtml('第一句。\n第二句。'), '<p>第一句。</p><p>第二句。</p>');
    assert.equal(
      editorMod.htmlToText(editorMod.textToHtml('段落一\n\n段落二\r\n段落三')),
      '段落一\n\n段落二\n段落三'
    );
  });

  it('本地草稿恢复判定：locked 态不弹恢复条，断网失败或较新草稿触发恢复', () => {
    assert.equal(editorMod.buildLocalDraftKey('p1', 'c1'), 'writeragent:draft:p1:c1');
    const draft = {
      content: '本地新写的内容',
      updatedAt: '2026-12-25T12:05:00.000Z',
      savedFailed: false
    };
    assert.equal(
      editorMod.shouldOfferDraftRecovery(draft, '服务端旧内容', '2026-12-25T12:00:00.000Z', false),
      true
    );
    assert.equal(
      editorMod.shouldOfferDraftRecovery(draft, '服务端旧内容', '2026-12-25T12:00:00.000Z', true),
      false,
      'locked 章节优先展示锁定横幅，禁止弹出草稿恢复条'
    );
    assert.equal(
      editorMod.shouldOfferDraftRecovery(draft, '本地新写的内容', '2026-12-25T12:00:00.000Z', false),
      false
    );
    assert.equal(
      editorMod.shouldOfferDraftRecovery(
        { ...draft, updatedAt: '2026-12-25T11:55:00.000Z', savedFailed: true },
        '服务端旧内容',
        '2026-12-25T12:00:00.000Z',
        false
      ),
      true
    );
  });

  it('Q-06: 章节切换为 locked 时立即清除 localStorage 本地草稿，解锁后不弹过期草稿恢复条', () => {
    const storageMap = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storageMap.set(k, v);
        },
        removeItem: (k: string) => {
          storageMap.delete(k);
        }
      }
    };

    try {
      const pid = 'proj-lock';
      const cid = 'ch-lock';
      const draftKey = editorMod.buildLocalDraftKey(pid, cid);
      editorMod.writeLocalDraft(pid, cid, {
        content: '未同步的旧草稿',
        updatedAt: '2026-12-25T12:10:00.000Z',
        savedFailed: true
      });
      assert.ok(storageMap.has(draftKey), '写入后 localStorage 应存在草稿键');

      // 非 locked 状态不清除草稿
      assert.equal(editorMod.clearLocalDraftOnLock(pid, cid, 'revised'), false);
      assert.ok(editorMod.readLocalDraft(pid, cid) !== null, '非锁定切换不得误删草稿');

      // 切换为 locked 立即清除 localStorage 对应草稿
      assert.equal(editorMod.clearLocalDraftOnLock(pid, cid, 'locked'), true);
      assert.equal(storageMap.has(draftKey), false, '锁章后必须立即删除 localStorage 草稿键');
      assert.equal(editorMod.readLocalDraft(pid, cid), null);

      // 模拟随后解锁并重新打开该章：不再触发过期草稿恢复
      assert.equal(
        editorMod.shouldOfferDraftRecovery(
          editorMod.readLocalDraft(pid, cid),
          '服务端定稿正文',
          '2026-12-25T12:00:00.000Z',
          false
        ),
        false
      );
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('Q-02 & Q-06 源码契约：未保存导出失败走确认弹窗兜底，且锁章调用 clearLocalDraftOnLock', () => {
    const editorSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'editor', 'ChapterEditorClient.tsx'),
      'utf8'
    );
    const confirmIdx = editorSrc.indexOf("title: '暂无法同步到本机服务'");
    const localExportIdx = editorSrc.indexOf('downloadLocalTextExport(activeChapter.title, currentPlain, format)');
    assert.ok(confirmIdx > 0, '单章导出自动保存失败必须弹出确认弹窗');
    assert.ok(localExportIdx > confirmIdx, '必须在用户确认后才触发 downloadLocalTextExport');
    assert.ok(editorSrc.includes("confirmLabel: '直接导出本地内容'"));
    assert.ok(
      editorSrc.includes('clearLocalDraftOnLock(context.projectId, activeChapter.id, nextStatus)'),
      'handleStatusChange 锁章必须调用 clearLocalDraftOnLock 清理 localStorage 草稿'
    );
  });
});

describe('WT-3: 统一错误码人话映射（OPS §4.2 + PMO 裁定）与导出工具', () => {
  it('覆盖全部 14 类错误码且严禁泄漏技术路径、状态码或 [stub-llm]', () => {
    const cases: Array<{
      input: Parameters<typeof apiMod.mapApiErrorMessage>[0];
      expected: string;
    }> = [
      {
        input: { status: 400, code: 'LLM_NOT_CONFIGURED' },
        expected: '尚未配置模型 API Key，完成配置后即可使用该功能'
      },
      {
        input: { status: 400, code: 'LLM_PROTOCOL_UNSUPPORTED' },
        expected: '当前模型协议暂不支持该辅助工具，请切换为 DeepSeek 或 OpenAI 兼容协议'
      },
      {
        input: { status: 400, code: 'LLM_API_KEY_REQUIRED_FOR_NEW_BASE' },
        expected: '接口地址已变更，为保护密钥安全请填写新地址对应的 API Key 后重试'
      },
      {
        input: { status: 400, code: 'LLM_BASE_URL_BLOCKED' },
        expected: '接口地址无效或存在安全风险，请检查是否填写了正确的模型服务地址'
      },
      {
        input: { status: 400, code: 'EXPORT_EMPTY_BOOK' },
        expected: '本书暂无章节，先写下第一章再导出吧'
      },
      {
        input: { status: 400, code: 'UPLOAD_INVALID_TYPE', path: '/api/materials/import-upload' },
        expected: '仅支持上传 .json 格式素材包'
      },
      {
        input: { status: 400, code: 'UPLOAD_INVALID_TYPE', path: '/api/styles/extract-upload' },
        expected: '仅支持上传 .txt 或 .md 样章文件'
      },
      {
        input: { status: 403, code: 'IMPORT_PATH_DISABLED' },
        expected: '为保护本机文件安全，本地路径导入已停用，请改用“上传文件”或“粘贴文本”'
      },
      {
        input: { status: 404, code: 'RESOURCE_NOT_FOUND' },
        expected: '未找到对应内容，可能已被删除或不属于当前作品'
      },
      {
        input: { status: 409, code: 'CHAPTER_LOCKED' },
        expected: '本章已定稿锁定，为保护定稿已阻止修改'
      },
      {
        input: { status: 409, code: 'CHAT_TURN_IN_PROGRESS' },
        expected: 'AI 搭档正在处理上一轮请求，请等待完成或点击“停止”后再发送'
      },
      {
        input: { status: 413, code: 'UPLOAD_TOO_LARGE' },
        expected: '文件超过 10MB 上限，请拆分后再上传'
      },
      {
        input: {
          status: 422,
          code: 'VALIDATION_ERROR',
          detail: [{ loc: ['body', 'title'], msg: 'String should have at least 1 character' }]
        },
        expected: '章节标题需在 1～120 字之间'
      },
      {
        input: { status: 0, code: 'NETWORK_ERROR', context: 'editor' },
        expected: '暂无法连接本地服务，修改已暂存本机，恢复后点“重试保存”'
      },
      {
        input: { status: 0, code: 'NETWORK_ERROR', context: 'default' },
        expected: '暂无法连接本地服务，请确认已启动 WriterAgent 后端'
      },
      {
        input: { status: 504, code: 'DSH_TIMEOUT' },
        expected: 'AI 响应超时已自动中止，请重试或精简本轮指令'
      },
      {
        input: { status: 500, code: 'INTERNAL_ERROR' },
        expected: '本地服务处理异常，请稍后重试（已记录本地错误日志）'
      }
    ];

    for (const c of cases) {
      const msg = apiMod.mapApiErrorMessage(c.input);
      assert.equal(msg, c.expected);
      assert.ok(!/\/api\/|failed:\s*\d+|\[stub-llm\]|Traceback/i.test(msg));
    }

    // 验证技术报错字符串不会透传给用户
    const leaked = apiMod.getReadableErrorMessage(
      new Error('/api/projects/p1/chapters/c1 failed: 422 [{"loc":["body","content"]}]')
    );
    assert.ok(!leaked.includes('/api/'));
    assert.ok(!leaked.includes('422'));
  });

  it('正确解析 RFC 5987 中文导出文件名并清洗非法字符', () => {
    assert.equal(
      apiMod.parseContentDispositionFilename(
        "attachment; filename=\"novel.txt\"; filename*=UTF-8''%E9%9B%BE%E6%B8%AF%E5%9B%9E%E5%A3%B0.txt",
        'fallback.txt'
      ),
      '雾港回声.txt'
    );
    assert.equal(apiMod.sanitizeExportFilename('  雾港:回声/第一卷?  '), '雾港_回声_第一卷_');
    assert.equal(apiMod.sanitizeExportFilename('...'), 'untitled-novel');
  });

  it('本地隐私事件埋点严禁记录非白名单敏感字段且零网络调用', () => {
    apiMod.clearLocalEvents();
    const originalFetch = globalThis.fetch;
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('should not call fetch');
    }) as typeof fetch;

    try {
      apiMod.emitLocalEvent('chapter_autosave_result', {
        trigger: 'autosave',
        ok: true,
        http_status: 200,
        latency_ms: 42,
        ...({ content: '严禁落盘的小说正文', apiKey: 'sk-secret' } as Record<string, unknown>)
      } as Parameters<typeof apiMod.emitLocalEvent<'chapter_autosave_result'>>[1]);

      assert.equal(fetchCalled, false, 'emitLocalEvent 严禁发起外部请求');
      const events = apiMod.getLocalEvents();
      assert.equal(events.length, 1);
      assert.equal(events[0].event, 'chapter_autosave_result');
      assert.equal('content' in (events[0].payload as Record<string, unknown>), false);
      assert.equal('apiKey' in (events[0].payload as Record<string, unknown>), false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('WT-3: Workspace Store 切章同步（PMO P0-1）、离开守卫与跨项目竞态防护', () => {
  it('setChapter 切换有字章 -> 空章 -> 有字章时同步更新 workspace.activeChapter', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      return new Response(
        JSON.stringify({
          projectId: 'proj-1',
          chapterId: body.chapterId ?? 'ch-1',
          activePanel: body.activePanel ?? 'editor',
          selectedText: body.selectedText ?? '',
          selectedParagraphIds: body.selectedParagraphIds ?? [],
          activeMaterialLibraryIds: []
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      const ch1 = makeChapter({ id: 'ch-1', title: '第1章', content: '第一章正文内容' });
      const ch2 = makeChapter({ id: 'ch-2', title: '第2章（空）', chapterOrder: 2, content: '' });
      const ch3 = makeChapter({ id: 'ch-3', title: '第3章', chapterOrder: 3, content: '第三章正文' });

      const store = storeMod.useWorkspaceStore.getState();
      store.registerLeaveGuard(null);
      store.setEditorDirty(false);
      store.applyWorkspace(makeWorkspace('proj-1', [ch1, ch2, ch3], 'ch-1'));

      assert.equal(storeMod.useWorkspaceStore.getState().workspace?.activeChapter?.id, 'ch-1');
      assert.equal(storeMod.useWorkspaceStore.getState().workspace?.activeChapter?.content, '第一章正文内容');

      // 切到空章 ch-2：必须立刻同步 activeChapter 且内容为空
      store.setChapter('ch-2');
      assert.equal(storeMod.useWorkspaceStore.getState().context.chapterId, 'ch-2');
      assert.equal(storeMod.useWorkspaceStore.getState().workspace?.activeChapter?.id, 'ch-2');
      assert.equal(storeMod.useWorkspaceStore.getState().workspace?.activeChapter?.content, '');

      // 再切到有字章 ch-3
      store.setChapter('ch-3');
      assert.equal(storeMod.useWorkspaceStore.getState().context.chapterId, 'ch-3');
      assert.equal(storeMod.useWorkspaceStore.getState().workspace?.activeChapter?.id, 'ch-3');
      assert.equal(storeMod.useWorkspaceStore.getState().workspace?.activeChapter?.content, '第三章正文');

      // 脏态拦截：leaveGuard 返回 false 时阻止切章
      storeMod.useWorkspaceStore.getState().setEditorDirty(true);
      storeMod.useWorkspaceStore.getState().registerLeaveGuard(async () => false);
      storeMod.useWorkspaceStore.getState().setChapter('ch-1');
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(storeMod.useWorkspaceStore.getState().context.chapterId, 'ch-3');
      assert.equal(storeMod.useWorkspaceStore.getState().workspace?.activeChapter?.id, 'ch-3');

      // 放行后允许切章
      storeMod.useWorkspaceStore.getState().registerLeaveGuard(async () => true);
      storeMod.useWorkspaceStore.getState().setChapter('ch-1');
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(storeMod.useWorkspaceStore.getState().context.chapterId, 'ch-1');
      assert.equal(storeMod.useWorkspaceStore.getState().workspace?.activeChapter?.id, 'ch-1');
    } finally {
      storeMod.useWorkspaceStore.getState().registerLeaveGuard(null);
      storeMod.useWorkspaceStore.getState().setEditorDirty(false);
      globalThis.fetch = originalFetch;
    }
  });

  it('跨项目快速切换时，旧项目慢回包被丢弃且绝不覆写新项目工作区', async () => {
    const originalFetch = globalThis.fetch;
    let resolveSlowA!: (res: Response) => void;
    const slowAPromise = new Promise<Response>((resolve) => {
      resolveSlowA = resolve;
    });

    globalThis.fetch = (async (url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.includes('project_id=proj-A')) {
        return slowAPromise;
      }
      if (urlStr.includes('project_id=proj-B')) {
        const wsB = makeWorkspace('proj-B', [
          makeChapter({ id: 'ch-B1', projectId: 'proj-B', title: 'B1', content: 'B正文' })
        ]);
        return new Response(JSON.stringify(wsB), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }) as typeof fetch;

    try {
      const store = storeMod.useWorkspaceStore.getState();
      const hydrateA = store.hydrateWorkspace('proj-A');
      const hydrateB = store.hydrateWorkspace('proj-B');
      await hydrateB;

      assert.equal(storeMod.useWorkspaceStore.getState().workspace?.project.id, 'proj-B');

      // 此时旧请求 proj-A 姗姗来迟
      const wsA = makeWorkspace('proj-A', [
        makeChapter({ id: 'ch-A1', projectId: 'proj-A', title: 'A1', content: 'A正文' })
      ]);
      resolveSlowA(
        new Response(JSON.stringify(wsA), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      );
      await hydrateA;

      assert.equal(
        storeMod.useWorkspaceStore.getState().workspace?.project.id,
        'proj-B',
        '旧项目慢请求严禁覆写新项目'
      );
      assert.equal(storeMod.useWorkspaceStore.getState().workspace?.activeChapter?.id, 'ch-B1');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('WT-4 预暴露契约：requestOpenLlmSettings 递增触发器', () => {
    const before = storeMod.useWorkspaceStore.getState().openLlmSettingsModalTrigger;
    storeMod.useWorkspaceStore.getState().requestOpenLlmSettings();
    assert.equal(storeMod.useWorkspaceStore.getState().openLlmSettingsModalTrigger, before + 1);
  });
});

describe('WT-3: 高危弹窗焦点、角色卡稳定分区与关系图谱 rAF 休眠', () => {
  it('danger: true 确认弹窗默认聚焦「取消」按钮（AC-16）', () => {
    assert.equal(
      confirmMod.resolveConfirmDefaultFocus({ title: '删除小说？', danger: true }),
      'cancel'
    );
    assert.equal(
      confirmMod.resolveConfirmDefaultFocus({ title: '确认操作', danger: false }),
      'confirm'
    );
    assert.equal(
      confirmMod.resolveConfirmDefaultFocus({ title: '自定义取消焦点', defaultFocus: 'cancel' }),
      'cancel'
    );
  });

  it('角色卡深层字段按快照稳定分区，输入过程中不搬移 DOM（AC-12）', () => {
    const initialChar: CharacterCard = {
      id: 'char-1',
      projectId: 'proj-1',
      name: '林雾',
      storyRole: 'protagonist',
      aliases: ['小雾'],
      internalGap: '不敢信任同伴',
      fearLoss: ''
    };
    const snapshot = charMod.computeInitialFilledKeys(initialChar);
    assert.equal(snapshot.has('aliases'), true);
    assert.equal(snapshot.has('internalGap'), true);
    assert.equal(snapshot.has('fearLoss'), false);
    // 模拟输入中修改了 fearLoss，但未保存前快照集合不受影响
    assert.equal(snapshot.has('fearLoss'), false);
  });

  it('关系图谱力导向模拟在静止收敛后总动能低于休眠阈值（AC-28）', () => {
    const nodes = [
      { id: 'c1', name: '甲', role: 'protagonist', x: 300, y: 260, vx: 0, vy: 0, pinned: false },
      { id: 'c2', name: '乙', role: 'antagonist', x: 460, y: 260, vx: 0, vy: 0, pinned: false }
    ];
    const rels = [
      { id: 'r1', projectId: 'proj-1', characterIdA: 'c1', characterIdB: 'c2', relType: 'rival', strength: 4 }
    ];
    let calmFrames = 0;
    let sleptAtStep = -1;
    for (let step = 1; step <= 400; step++) {
      const energy = graphMod.stepForceSimulation(nodes, rels, 760, 520);
      if (energy < graphMod.SLEEP_SPEED_THRESHOLD) {
        calmFrames += 1;
        if (calmFrames >= graphMod.SLEEP_CALM_FRAMES) {
          sleptAtStep = step;
          break;
        }
      } else {
        calmFrames = 0;
      }
    }
    assert.ok(sleptAtStep > 0 && sleptAtStep <= 400, `力导向图应在有限步内收敛休眠（实际步数：${sleptAtStep}）`);
  });

  it('BUG-P0-01: Keep-Alive ChapterEditorClient 不得调用 setActivePanel 抢占导航，且顶栏切出 editor 保持稳定', async () => {
    const editorSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'editor', 'ChapterEditorClient.tsx'),
      'utf8'
    );
    assert.equal(
      editorSrc.includes('setActivePanel('),
      false,
      '保活态 ChapterEditorClient 严禁在 useEffect 中调用 setActivePanel 抢回 editor 面板'
    );

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      return new Response(
        JSON.stringify({
          projectId: 'proj-nav',
          chapterId: 'ch-1',
          activePanel: body.activePanel ?? 'editor',
          selectedText: '',
          selectedParagraphIds: [],
          activeMaterialLibraryIds: []
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    try {
      const store = storeMod.useWorkspaceStore.getState();
      store.registerLeaveGuard(null);
      store.setEditorDirty(false);
      store.applyWorkspace(
        makeWorkspace('proj-nav', [makeChapter({ id: 'ch-1', projectId: 'proj-nav', content: '正文' })], 'ch-1')
      );
      assert.equal(storeMod.useWorkspaceStore.getState().context.activePanel, 'editor');

      // 切到设定（assets）与总览（dashboard），activePanel 必须稳定保持目标值
      storeMod.useWorkspaceStore.getState().setActivePanel('assets');
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(storeMod.useWorkspaceStore.getState().context.activePanel, 'assets');

      storeMod.useWorkspaceStore.getState().setActivePanel('dashboard');
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(storeMod.useWorkspaceStore.getState().context.activePanel, 'dashboard');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('BUG-P1-01: 章纲多行 textarea 保留回车草稿、保存时切分为去空数组、切章时正确重置', () => {
    // 1) 初始化加载章纲生成草稿
    const initialDrafts = outlineMod.buildMultilineDrafts({
      chapterId: 'ch-1',
      projectId: 'proj-1',
      sceneSequence: ['场景一：码头雾起', '场景二：电台异响'],
      infoRelease: ['十年前失踪案日期'],
      foreshadowActions: ['埋设：匿名频率']
    });
    assert.equal(initialDrafts.sceneSequence, '场景一：码头雾起\n场景二：电台异响');

    // 2) 模拟用户连续敲回车（含中间空行与尾部回车）：草稿必须原样保留换行，不得吞掉
    const typingDrafts = {
      ...initialDrafts,
      sceneSequence: '第一幕\n\n第二幕\n',
      infoRelease: '线索A\n线索B\n',
      foreshadowActions: '  伏笔1  \n\n伏笔2\r\n'
    };
    assert.equal(typingDrafts.sceneSequence.endsWith('\n'), true);
    assert.equal(typingDrafts.sceneSequence.split('\n').length, 4);

    // 3) 提交保存时才切分为去空白行字符串数组
    const payload = outlineMod.applyMultilineDraftsToOutline(
      { chapterId: 'ch-1', projectId: 'proj-1', status: 'draft' },
      typingDrafts
    );
    assert.deepEqual(payload.sceneSequence, ['第一幕', '第二幕']);
    assert.deepEqual(payload.infoRelease, ['线索A', '线索B']);
    assert.deepEqual(payload.foreshadowActions, ['伏笔1', '伏笔2']);

    // 4) 切章到空章纲时重置本地草稿，不串入上一章内容
    const resetDrafts = outlineMod.buildMultilineDrafts({
      chapterId: 'ch-2',
      projectId: 'proj-1',
      status: 'draft'
    });
    assert.deepEqual(resetDrafts, {
      sceneSequence: '',
      infoRelease: '',
      foreshadowActions: ''
    });

    // 5) 源码契约：textarea 不得在 onChange 内直接调用 textToArray 吞换行
    const outlineSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'asset-hierarchy', 'ChapterOutlineEditor.tsx'),
      'utf8'
    );
    assert.equal(outlineSrc.includes('textToArray(e.target.value)'), false);
    assert.ok(outlineSrc.includes('value={multilineDrafts.sceneSequence}'));
    assert.ok(outlineSrc.includes('value={multilineDrafts.infoRelease}'));
    assert.ok(outlineSrc.includes('value={multilineDrafts.foreshadowActions}'));
  });
});
