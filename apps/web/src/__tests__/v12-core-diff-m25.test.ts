import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import type { ChapterSummary, RevisionRecordSummary, WorkspaceSnapshot } from '@/types/workspace';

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

const apiMod = await import('../lib/api/writer-agent-api');
const escMod = await import('../lib/modal-escape-stack');
const storeMod = await import('../stores/workspace-store');
const confirmMod = await import('../components/ui/confirm-dialog');
const toastMod = await import('../components/ui/toast');
const diffMod = await import('../components/diff/RevisionDiffPanel');
const editorMod = await import('../components/editor/ChapterEditorClient');

function makeChapter(overrides: Partial<ChapterSummary> & { id: string }): ChapterSummary {
  return {
    projectId: 'proj-v12',
    title: '第1章',
    chapterOrder: 1,
    wordCount: (overrides.content ?? '').length,
    status: 'draft',
    content: '',
    contentLoaded: true,
    ...overrides
  };
}

function makeWorkspace(
  projectId: string,
  chapters: ChapterSummary[],
  activeChapterId?: string
): WorkspaceSnapshot {
  const active = chapters.find((c) => c.id === activeChapterId) ?? chapters[0] ?? null;
  return {
    projects: [
      {
        id: projectId,
        name: `作品-${projectId}`,
        genre: '玄幻修仙',
        state: 'writing',
        updatedLabel: '刚刚'
      }
    ],
    project: {
      id: projectId,
      name: `作品-${projectId}`,
      genre: '玄幻修仙',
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

describe('WT-3 v1.2: 27 项锁定错误码人话映射（AUD-02 / AUD-03 / OPS v1.0.0）与 17 项本地隐私事件', () => {
  it('精确映射全部 14 项 v1.2 新增错误码与 13 项 v1.1 沿用错误码，且零技术路径/堆栈泄漏', () => {
    const v12Cases: Array<{
      input: Parameters<typeof apiMod.mapApiErrorMessage>[0];
      expected: string;
    }> = [
      {
        input: { status: 404, code: 'SEGMENT_NOT_FOUND' },
        expected: '未在当前正文中找到要修改的段落，可能正文刚被改动过'
      },
      {
        input: { status: 409, code: 'SEGMENT_AMBIGUOUS' },
        expected: '这段内容在文中出现了多处，请多选中前后几句再精修'
      },
      {
        input: { status: 409, code: 'WORD_COUNT_DROP_GUARD' },
        expected: '新稿字数比原文少了超过 40%，为防误覆已转为待审修订稿'
      },
      {
        input: { status: 409, code: 'REVISION_CONFLICT', path: '/api/projects/p1/revisions/r1/apply' },
        expected: '正文在生成修订稿后已被修改，无法自动精准替换'
      },
      {
        input: { status: 409, code: 'REVISION_CONFLICT', path: '/api/projects/p1/revisions/r1/rollback' },
        expected: '应用该修订后你又手动修改过正文，回滚将覆盖这些新改动'
      },
      {
        input: { status: 409, code: 'REVISION_INVALID_STATE' },
        expected: '这条修订记录状态已更新，当前无法重复执行该操作'
      },
      {
        input: { status: 400, code: 'REVISION_ROLLBACK_UNAVAILABLE' },
        expected: '这条早期修订缺少应用前原文快照，暂不支持一键回滚'
      },
      {
        input: { status: 400, code: 'RELATIONSHIP_SELF_LOOP' },
        expected: '不能将角色与自己建立关系，请选择另一位角色'
      },
      {
        input: { status: 409, code: 'RELATIONSHIP_DUPLICATE' },
        expected: '这两位角色之间已有同类型关系，可直接编辑原关系'
      },
      {
        input: { status: 400, code: 'LORE_INVALID_CATEGORY' },
        expected: '词条分类无效，请选择战力、道具、势力、地理、铁律或其他'
      },
      {
        input: { status: 400, code: 'EXPORT_PATH_FORBIDDEN' },
        expected: '导出文件名不能包含路径符号，请仅填写纯文件名后重试'
      },
      {
        input: { status: 400, code: 'IMPORT_ENCODING_UNSUPPORTED' },
        expected: '暂无法识别该文件的字符编码，请用记事本另存为 UTF-8 后重传'
      },
      {
        input: { status: 400, code: 'IMPORT_EMPTY_FILE' },
        expected: '文件内容为空，没有检测到可导入的小说正文'
      },
      {
        input: { status: 400, code: 'IMPORT_CHAPTER_LIMIT_EXCEEDED' },
        expected: '单次导入不能超过 2000 章，建议按分卷拆分成多个文件导入'
      },
      {
        input: { status: 404, code: 'IMPORT_PREVIEW_EXPIRED' },
        expected: '本次导入预览已过期，请重新选择文件生成预览'
      },
      {
        input: { status: 400, code: 'EXPORT_INVALID_FORMAT' },
        expected: '仅支持导出 txt、md、docx 或设定集格式'
      },
      {
        input: { status: 400, code: 'UPLOAD_INVALID_TYPE', path: '/api/projects/import-txt/preview' },
        expected: '仅支持上传 .txt 格式文本文件'
      }
    ];

    for (const c of v12Cases) {
      const actual = apiMod.mapApiErrorMessage(c.input);
      assert.equal(actual, c.expected);
      assert.ok(!/\/api\/|failed:\s*\d+|Traceback|HTTP\s+\d{3}/i.test(actual));
    }
  });

  it('AUD-03: /apply 与 /rollback 冲突确认分支文案严格区分且均强制 danger=true 默认聚焦取消', () => {
    const applyDialog = diffMod.resolveRevisionConflictDialog('apply');
    const rollbackDialog = diffMod.resolveRevisionConflictDialog('rollback');

    assert.equal(applyDialog.danger, true);
    assert.equal(rollbackDialog.danger, true);
    assert.equal(confirmMod.resolveConfirmDefaultFocus(applyDialog), 'cancel');
    assert.equal(confirmMod.resolveConfirmDefaultFocus(rollbackDialog), 'cancel');

    assert.equal(applyDialog.title, '确认用修订稿整章替换当前正文？');
    assert.equal(rollbackDialog.title, '确认回滚正文？');
    assert.ok(rollbackDialog.body.includes('回滚将覆盖这些新改动'));
    assert.notEqual(applyDialog.title, rollbackDialog.title);
    assert.notEqual(applyDialog.confirmLabel, rollbackDialog.confirmLabel);
  });

  it('支持全部 7 项新增 v1.2 本地隐私事件 + 2 项枚举扩展，严格裁剪非白名单敏感字段且零网络调用', () => {
    apiMod.clearLocalEvents();
    const originalFetch = globalThis.fetch;
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('must not call fetch');
    }) as typeof fetch;

    try {
      apiMod.emitLocalEvent('context_v2_assembled', {
        token_budget: 6000,
        token_estimate: 4120,
        dropped_count: 0,
        lore_hits: 3,
        char_count: 5,
        author_notes_kept: true,
        ...({ bookTitle: '泄密书名' } as Record<string, unknown>)
      } as Parameters<typeof apiMod.emitLocalEvent<'context_v2_assembled'>>[1]);

      apiMod.emitLocalEvent('word_count_drop_guarded', {
        source: 'mcp_draft',
        original_chars: 2000,
        new_chars: 600,
        drop_ratio_pct: 70,
        forced: false
      });

      apiMod.emitLocalEvent('revision_diff_decided', {
        action: 'applied',
        scope: 'segment',
        source_engine: 'dsh',
        total_hunks: 2,
        accepted_hunks: 1
      });

      apiMod.emitLocalEvent('foreshadow_sync_resolved', {
        action: 'confirm_resolve',
        to_status: 'resolved'
      });

      apiMod.emitLocalEvent('txt_import_previewed', {
        encoding: 'gb18030',
        total_chars: 120000,
        volume_count: 2,
        chapter_count: 42,
        warning_count: 1,
        used_fallback_split: false
      });

      apiMod.emitLocalEvent('txt_import_committed', {
        ok: true,
        volume_count: 2,
        included_chapters: 41,
        skipped_chapters: 1,
        total_chars: 119900
      });

      apiMod.emitLocalEvent('conversation_action', {
        action: 'created',
        message_count: 0
      });

      apiMod.emitLocalEvent('export_completed', {
        scope: 'bible',
        format: 'json',
        channel: 'web',
        ok: true,
        chapter_count: 0,
        total_chars: 8500
      });

      apiMod.emitLocalEvent('security_guard_triggered', {
        guard: 'export_path',
        http_status: 400
      });

      assert.equal(fetchCalled, false);
      const events = apiMod.getLocalEvents();
      assert.equal(events.length, 9);
      assert.equal('bookTitle' in (events[0].payload as Record<string, unknown>), false);
      assert.deepEqual(events[2].payload, {
        action: 'applied',
        scope: 'segment',
        source_engine: 'dsh',
        total_hunks: 2,
        accepted_hunks: 1
      });
      assert.deepEqual(events[7].payload, {
        scope: 'bible',
        format: 'json',
        channel: 'web',
        ok: true,
        chapter_count: 0,
        total_chars: 8500
      });
      assert.deepEqual(events[8].payload, {
        guard: 'export_path',
        http_status: 400
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('WT-3 v1.2: M2-5 尾项（T-01/T-02 Esc 栈 · T-03 SSE CRLF/Flush · T-06 过期草稿 · T-07 3-Toast 堆叠）', () => {
  it('T-01 & T-02: 三层叠加（Drawer → Modal → ConfirmDialog）按 Esc 严格 LIFO 单层关闭不穿透', () => {
    escMod.clearModalEscapeStack();
    const closedOrder: string[] = [];

    let unregDrawer!: () => void;
    let unregModal!: () => void;
    let unregConfirm!: () => void;

    unregDrawer = escMod.registerModalEscape(
      'drawer-1',
      () => {
        closedOrder.push('drawer');
        unregDrawer();
      },
      { priority: escMod.ESCAPE_PRIORITY.DRAWER }
    );
    unregModal = escMod.registerModalEscape(
      'modal-1',
      () => {
        closedOrder.push('modal');
        unregModal();
      },
      { priority: escMod.ESCAPE_PRIORITY.MODAL }
    );
    unregConfirm = escMod.registerModalEscape(
      'confirm-1',
      () => {
        closedOrder.push('confirm');
        unregConfirm();
      },
      { priority: escMod.ESCAPE_PRIORITY.CONFIRM }
    );

    const makeEscEvent = () => {
      let prevented = false;
      let stopped = false;
      let immediate = false;
      return {
        key: 'Escape',
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        stopImmediatePropagation() {
          immediate = true;
        },
        get flags() {
          return { prevented, stopped, immediate };
        }
      };
    };

    assert.equal(escMod.getModalEscapeStackSize(), 3);
    assert.equal(escMod.isConfirmDialogOpen(), true);

    const ev1 = makeEscEvent();
    assert.equal(escMod.dispatchModalEscapeEvent(ev1), true);
    assert.deepEqual(closedOrder, ['confirm']);
    assert.deepEqual(ev1.flags, { prevented: true, stopped: true, immediate: true });
    assert.equal(escMod.isConfirmDialogOpen(), false);

    const ev2 = makeEscEvent();
    assert.equal(escMod.dispatchModalEscapeEvent(ev2), true);
    assert.deepEqual(closedOrder, ['confirm', 'modal']);

    const ev3 = makeEscEvent();
    assert.equal(escMod.dispatchModalEscapeEvent(ev3), true);
    assert.deepEqual(closedOrder, ['confirm', 'modal', 'drawer']);
    assert.equal(escMod.getModalEscapeStackSize(), 0);

    // 验证 canClose: () => false 阻断关闭但仍吞掉事件不穿透底层
    let lowerClosed = false;
    const u1 = escMod.registerModalEscape('drawer-locked', () => {
      lowerClosed = true;
    }, { priority: escMod.ESCAPE_PRIORITY.DRAWER });
    const u2 = escMod.registerModalEscape('modal-submitting', () => {
      lowerClosed = true;
    }, { priority: escMod.ESCAPE_PRIORITY.MODAL, canClose: () => false });
    const ev4 = makeEscEvent();
    assert.equal(escMod.dispatchModalEscapeEvent(ev4), true);
    assert.equal(lowerClosed, false, '不可中断提交弹窗不得穿透关闭底层抽屉');
    u2();
    u1();
    escMod.clearModalEscapeStack();
  });

  it('T-03: SSE 帧切分兼容 \\r\\n\\r\\n、流尾无空行 flush 及轻量 workspace_update domains 回调', async () => {
    const c1 = apiMod.consumeSseBuffer('data: {"a":1}\r\n\r\ndata: {"b":2}', false);
    assert.equal(c1.frames.length, 1);
    assert.equal(apiMod.parseSseFrameData(c1.frames[0]), '{"a":1}');
    assert.equal(c1.rest, 'data: {"b":2}');

    const c2 = apiMod.consumeSseBuffer(c1.rest, true);
    assert.equal(c2.frames.length, 1);
    assert.equal(apiMod.parseSseFrameData(c2.frames[0]), '{"b":2}');
    assert.equal(c2.rest, '');

    // 真实流消费验证：CRLF 分隔 + 末尾 done 帧无尾空行 + 轻量 domains 事件
    const originalFetch = globalThis.fetch;
    const ws = makeWorkspace('proj-sse', [makeChapter({ id: 'ch-1', projectId: 'proj-sse' })]);
    const encoder = new TextEncoder();
    const chunks = [
      'data: {"type":"delta","delta":"第一段"}\r\n\r\n',
      'data: {"type":"workspace_update","kind":"revision","domains":["revisions","chapters"],"targetId":"ch-1"}\r\n\r\n',
      `data: ${JSON.stringify({ type: 'done', assistantMessage: { id: 'm1', role: 'assistant', content: '第一段', createdAt: '2026-12-26T00:00:00Z' }, workspace: ws })}`
    ];

    globalThis.fetch = (async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(encoder.encode(chunk));
          }
          controller.close();
        }
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' }
      });
    }) as typeof fetch;

    try {
      let receivedDelta = '';
      let domainEvt: { kind: string; domains: string[]; targetId?: string } | null = null;
      let doneReceived = false;
      let errMsg = '';

      await apiMod.streamDshChat(
        'proj-sse',
        '继续写',
        ws.context,
        {
          onDelta: (d) => {
            receivedDelta += d;
          },
          onWorkspaceDomainsUpdate: (evt) => {
            domainEvt = evt;
          },
          onDone: () => {
            doneReceived = true;
          },
          onError: (m) => {
            errMsg = m;
          }
        }
      );

      assert.equal(errMsg, '');
      assert.equal(receivedDelta, '第一段');
      assert.equal(doneReceived, true, '流尾无空行结尾的 done 帧必须通过 flush 成功解析');
      assert.deepEqual(domainEvt, {
        kind: 'revision',
        domains: ['revisions', 'chapters'],
        targetId: 'ch-1',
        targetTitle: undefined
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('T-06: shouldOfferDraftRecovery 自动清理早于服务端 updatedAt 的过期非失败草稿', () => {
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
      const pid = 'p-t06';
      const cid = 'c-t06';
      const key = editorMod.buildLocalDraftKey(pid, cid);
      const staleDraft = {
        content: '陈旧本地草稿',
        updatedAt: '2026-12-26T08:00:00.000Z',
        savedFailed: false
      };
      editorMod.writeLocalDraft(pid, cid, staleDraft);
      assert.equal(storageMap.has(key), true);

      const offered = editorMod.shouldOfferDraftRecovery(
        staleDraft,
        '服务端最新正文',
        '2026-12-26T09:00:00.000Z',
        false,
        { projectId: pid, chapterId: cid }
      );
      assert.equal(offered, false);
      assert.equal(storageMap.has(key), false, '过期非失败草稿必须被自动清理');

      // 保存失败的草稿即使时间早于服务端也必须保留供恢复
      const failedDraft = {
        content: '断网保存失败草稿',
        updatedAt: '2026-12-26T08:00:00.000Z',
        savedFailed: true
      };
      editorMod.writeLocalDraft(pid, cid, failedDraft);
      assert.equal(
        editorMod.shouldOfferDraftRecovery(
          failedDraft,
          '服务端最新正文',
          '2026-12-26T09:00:00.000Z',
          false,
          { projectId: pid, chapterId: cid }
        ),
        true
      );
      assert.equal(storageMap.has(key), true);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('T-07: enqueueToast 最多同时保留 3 条且超限时优先保留带 action 的待撤销通知', () => {
    const mk = (id: number, withAction = false) => ({
      id,
      message: `消息-${id}`,
      type: 'info' as const,
      duration: 3200,
      ...(withAction ? { action: { label: '撤销回滚', onClick: () => {} } } : {})
    });

    const list1 = toastMod.enqueueToast([], mk(1, true)).nextList;
    const list2 = toastMod.enqueueToast(list1, mk(2, false)).nextList;
    const list3 = toastMod.enqueueToast(list2, mk(3, false)).nextList;
    assert.equal(list3.length, 3);

    // 推入第 4 条时，id=1 带 action 必须被保留，优先挤出最早无 action 的 id=2
    const res4 = toastMod.enqueueToast(list3, mk(4, false));
    assert.equal(res4.nextList.length, 3);
    assert.deepEqual(res4.evictedIds, [2]);
    assert.deepEqual(
      res4.nextList.map((t) => t.id),
      [1, 3, 4]
    );
  });
});

describe('WT-3 v1.2: 红绿 Diff 折叠/批选/上下文提取与窄屏降级（AC-11 / AC-12 / AC-15 / B-04）', () => {
  it('统一 1-based 自然段切分、默认折叠未改段保留前后各 1 段上下文、选区应用预览与字数骤降识别', () => {
    const parasBefore = [
      '第一段：海雾漫过石阶。',
      '第二段：灯塔的光柱扫过水面。',
      '第三段：她心中不由得涌起复杂情绪。',
      '第四段：旧木门发出吱呀声。',
      '第五段：桌上的铁盒落满灰尘。',
      '第六段：收音机突然响起电流声。',
      '第七段：空气仿佛在这一刻凝固了。',
      '第八段：窗外传来汽笛长鸣。'
    ];
    const parasAfter = [
      ...parasBefore.slice(0, 2),
      '第三段：她把茶杯搁回托盘，指节在瓷沿停了半秒。',
      ...parasBefore.slice(3, 6),
      '第七段：挂钟咔嗒响了一声，没人接话。',
      parasBefore[7]
    ];

    assert.deepEqual(
      diffMod.splitNonEmptyParagraphs(`${parasBefore[0]}\r\n\r\n   \n${parasBefore[1]}\n`),
      [parasBefore[0], parasBefore[1]]
    );

    const rev: RevisionRecordSummary = {
      id: 'rev-diff-1',
      runId: 'run-1',
      projectId: 'proj-1',
      chapterId: 'ch-1',
      sourceText: parasBefore.join('\n'),
      revisedText: parasAfter.join('\n'),
      changeSummary: ['第3段去AI味', '第7段去套话'],
      usedMaterialIds: [],
      riskWarnings: [],
      createdAt: '2026-12-26T10:00:00Z',
      status: 'pending',
      scope: 'segment',
      sourceEngine: 'dsh'
    };

    const computed = diffMod.computeLocalRevisionDiff(rev);
    assert.equal(computed.hunks.length, 2);
    assert.equal(computed.hunks[0].startParagraph, 3);
    assert.equal(computed.hunks[1].startParagraph, 7);

    // 默认折叠：P1 折叠（留 P2 为 hunk1 上文），P4/P5/P6 中 P4 为 hunk1 下文、P5 折叠、P6 为 hunk2 上文，P8 为 hunk2 下文
    const folded = diffMod.buildFoldedDiffSegments(
      computed.paragraphsBefore ?? [],
      computed.hunks,
      new Set()
    );
    const foldSegs = folded.filter((s) => s.type === 'fold');
    assert.equal(foldSegs.length, 2, '前后连续未改段应正确生成 2 处折叠区');

    // 仅采纳第 1 处 Hunk，保留第 2 处原文
    const partial = diffMod.buildAppliedPreviewText(
      computed.paragraphsBefore ?? [],
      computed.hunks,
      new Set([computed.hunks[0].id])
    );
    assert.ok(partial.includes('她把茶杯搁回托盘'));
    assert.ok(partial.includes('空气仿佛在这一刻凝固了'), '未采纳的 Hunk 必须保留原文');

    // 字数突降 >40% 预警触发（原文 >=500 字且新稿 <60%）
    const longOrig = '长篇正文测试内容。'.repeat(70); // 630 字
    const shortNew = '被大幅删减的新稿。'.repeat(20); // 180 字
    const dropDiff = diffMod.computeLocalRevisionDiff({
      ...rev,
      sourceText: longOrig,
      revisedText: shortNew
    });
    assert.equal(dropDiff.wordDropTriggered, true);
    assert.ok((dropDiff.stats.dropRatioPct ?? 0) > 40);

    // 双栏视图窄屏自动降级（OPS C-55）
    assert.equal(diffMod.isSideBySideAllowed(1024), false);
    assert.equal(diffMod.isSideBySideAllowed(1279), false);
    assert.equal(diffMod.isSideBySideAllowed(1280), true);
    assert.equal(diffMod.isSideBySideAllowed(1440), true);
  });

  it('B-04: extractSurroundingParagraphContext 精准提取前后 1~2 段只读语境', () => {
    const full = ['P1', 'P2', 'P3 目标段落', 'P4', 'P5', 'P6'].join('\n\n');
    const byIdx = editorMod.extractSurroundingParagraphContext(full, { paragraphIndex: 3 }, 2);
    assert.equal(byIdx.paragraphIndex, 3);
    assert.equal(byIdx.contextBefore, 'P1\nP2');
    assert.equal(byIdx.contextAfter, 'P4\nP5');

    const bySelection = editorMod.extractSurroundingParagraphContext(
      full,
      { selectedText: '目标段落' },
      1
    );
    assert.equal(bySelection.paragraphIndex, 3);
    assert.equal(bySelection.contextBefore, 'P2');
    assert.equal(bySelection.contextAfter, 'P4');
  });
});

describe('WT-3 v1.2: Workspace Store 懒加载缓存、轻量域事件、多会话与 navigateCanvas 持久化（AC-25 / AC-26）', () => {
  it('按章懒加载正文缓存、轻量 domains 刷新与 navigateCanvas force 持久化', async () => {
    const originalFetch = globalThis.fetch;
    let contextPatchCalls = 0;
    let chapterDetailCalls = 0;
    let listConvCalls = 0;

    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.includes('/api/workspace/context')) {
        contextPatchCalls += 1;
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        return new Response(
          JSON.stringify({
            projectId: 'proj-v12',
            chapterId: body.chapterId ?? 'ch-1',
            conversationId: body.conversationId ?? 'conv-1',
            activePanel: body.activePanel ?? 'editor',
            selectedText: '',
            selectedParagraphIds: [],
            activeMaterialLibraryIds: []
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('/api/projects/proj-v12/chapters/ch-2')) {
        chapterDetailCalls += 1;
        return new Response(
          JSON.stringify(
            makeChapter({
              id: 'ch-2',
              title: '第2章',
              chapterOrder: 2,
              content: '按需懒加载获得的第2章正文',
              contentLoaded: true,
              updatedAt: '2026-12-26T10:00:00Z'
            })
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('/api/projects/proj-v12/conversations')) {
        listConvCalls += 1;
        return new Response(
          JSON.stringify([
            {
              id: 'conv-1',
              projectId: 'proj-v12',
              title: '第一卷讨论',
              messageCount: 4,
              createdAt: '2026-12-26T08:00:00Z',
              updatedAt: '2026-12-26T09:00:00Z'
            },
            {
              id: 'conv-2',
              projectId: 'proj-v12',
              title: '新对话',
              messageCount: 0,
              createdAt: '2026-12-26T09:30:00Z',
              updatedAt: '2026-12-26T09:30:00Z'
            }
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('/api/chat/messages')) {
        return new Response(
          JSON.stringify({
            conversationId: 'conv-2',
            messages: [],
            hasMore: false,
            beforeCursor: null
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    try {
      const store = storeMod.useWorkspaceStore.getState();
      const ch1 = makeChapter({
        id: 'ch-1',
        content: '第一章已加载正文',
        contentLoaded: true,
        updatedAt: '2026-12-26T09:00:00Z'
      });
      const ch2Lazy = makeChapter({
        id: 'ch-2',
        chapterOrder: 2,
        title: '第2章',
        content: '',
        contentLoaded: false,
        wordCount: 3000,
        updatedAt: '2026-12-26T10:00:00Z'
      });
      store.applyWorkspace(makeWorkspace('proj-v12', [ch1, ch2Lazy], 'ch-1'));

      // 1) 按章懒加载 ch-2，命中后再次调用走本地缓存不再重复请求
      const loaded1 = await storeMod.useWorkspaceStore
        .getState()
        .loadChapterContent('proj-v12', 'ch-2');
      assert.equal(loaded1, '按需懒加载获得的第2章正文');
      assert.equal(chapterDetailCalls, 1);

      const loaded2 = await storeMod.useWorkspaceStore
        .getState()
        .loadChapterContent('proj-v12', 'ch-2');
      assert.equal(loaded2, '按需懒加载获得的第2章正文');
      assert.equal(chapterDetailCalls, 1, '已缓存且 updatedAt 未变更时不得重复请求后端');

      // 2) patchLocalChapterContent 局部更新缓存与 chapters[]
      storeMod.useWorkspaceStore
        .getState()
        .patchLocalChapterContent('ch-2', '局部写入的新正文', '2026-12-26T10:05:00Z');
      assert.equal(
        storeMod.useWorkspaceStore.getState().chapterContentCache['ch-2']?.content,
        '局部写入的新正文'
      );

      // 3) applyWorkspaceDomains 精确递增 assetVersion / revisionVersion 并失效对应章节缓存
      const assetBefore = storeMod.useWorkspaceStore.getState().assetVersion;
      const revBefore = storeMod.useWorkspaceStore.getState().revisionVersion;
      storeMod.useWorkspaceStore
        .getState()
        .applyWorkspaceDomains(['characters', 'revisions', 'chapters'], 'ch-2');
      assert.equal(storeMod.useWorkspaceStore.getState().assetVersion, assetBefore + 1);
      assert.equal(storeMod.useWorkspaceStore.getState().revisionVersion, revBefore + 1);
      assert.equal(
        storeMod.useWorkspaceStore.getState().chapterContentCache['ch-2'],
        undefined,
        'chapters 域变更后应失效目标章缓存'
      );

      // 4) AC-26: navigateCanvas 不得因先更新本地 context 而短路跳过后端持久化
      const patchCallsBefore = contextPatchCalls;
      storeMod.useWorkspaceStore.getState().navigateCanvas({ panel: 'assets' });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(
        contextPatchCalls,
        patchCallsBefore + 1,
        'navigateCanvas 必须真实触发 PATCH /api/workspace/context 持久化'
      );
      assert.equal(storeMod.useWorkspaceStore.getState().context.activePanel, 'assets');

      // 5) 多会话 refreshConversations 与 switchConversation
      await storeMod.useWorkspaceStore.getState().refreshConversations('proj-v12');
      assert.equal(listConvCalls, 1);
      assert.equal(storeMod.useWorkspaceStore.getState().conversations.length, 2);

      await storeMod.useWorkspaceStore.getState().switchConversation('proj-v12', 'conv-2');
      assert.equal(storeMod.useWorkspaceStore.getState().context.conversationId, 'conv-2');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('WT-3 v1.2: WT-4 预暴露契约与 UI/DESIGN 源码合规核验', () => {
  it('完整预暴露 RFC §5.3 要求供 WT-4 消费的全部 API 客户端函数', () => {
    const requiredExports = [
      'getChapterDetail',
      'listEffectiveCharacterStates',
      'listTimelineEvents',
      'createTimelineEvent',
      'updateTimelineEvent',
      'deleteTimelineEvent',
      'listLoreEntries',
      'createLoreEntry',
      'updateLoreEntry',
      'deleteLoreEntry',
      'resolveForeshadowEventSync',
      'createRelationship',
      'updateRelationship',
      'deleteRelationship',
      'patchChapterSegment',
      'listRevisionsPage',
      'getRevisionDiff',
      'applyRevision',
      'rejectRevision',
      'rollbackRevision',
      'listConversations',
      'createConversation',
      'renameConversation',
      'deleteConversation',
      'downloadProjectExport',
      'downloadChapterExport',
      'downloadStoryBibleExport',
      'previewImportTxt',
      'commitImportTxt',
      'streamDshChat'
    ] as const;

    for (const fnName of requiredExports) {
      assert.equal(
        typeof (apiMod as Record<string, unknown>)[fnName],
        'function',
        `writer-agent-api.ts 必须预暴露函数 ${fnName}`
      );
    }
  });

  it('DESIGN.md v1.2 Diff/Pulse Token、编辑器 2 层收口、单章 docx、修订页与设置页素材库统一源码契约', () => {
    const globalsCss = fs.readFileSync(path.join(SRC_ROOT, 'app', 'globals.css'), 'utf8');
    const tailwindCfg = fs.readFileSync(path.join(SRC_ROOT, '..', 'tailwind.config.ts'), 'utf8');
    const editorSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'editor', 'ChapterEditorClient.tsx'),
      'utf8'
    );
    const diffSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'diff', 'RevisionDiffPanel.tsx'),
      'utf8'
    );
    const revisionsSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'workspace', 'RevisionsClient.tsx'),
      'utf8'
    );
    const settingsSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'workspace', 'SettingsClient.tsx'),
      'utf8'
    );

    // DESIGN.md v1.2 Token
    for (const cssVar of [
      '--diff-add-bg',
      '--diff-add-strong',
      '--diff-add-ink',
      '--diff-del-bg',
      '--diff-del-strong',
      '--diff-del-ink',
      '--highlight-pulse',
      'wa-para-highlight'
    ]) {
      assert.ok(globalsCss.includes(cssVar), `globals.css 必须定义 ${cssVar}`);
    }
    assert.ok(tailwindCfg.includes("'add-bg': 'var(--diff-add-bg)'"));
    assert.ok(tailwindCfg.includes("'del-bg': 'var(--diff-del-bg)'"));

    // 编辑器 2 层收口（OPS C-26 ~ C-28）与单章 .docx（C-50）
    assert.ok(editorSrc.includes('去 AI 味体检'));
    assert.ok(editorSrc.includes('待审修订'));
    assert.ok(editorSrc.includes('AI 搭档精修'));
    assert.ok(editorSrc.includes('素材融合去 AI 味'));
    assert.ok(editorSrc.includes('导出为 Word (.docx)'));
    assert.ok(editorSrc.includes('定位正文'));
    assert.ok(editorSrc.includes('精修此段'));
    assert.ok(editorSrc.includes('加载本章正文失败，请确认本地服务正常运行后重试'));
    assert.equal(editorSrc.includes('setActivePanel('), false, '严禁 Keep-Alive 抢占导航');

    // Diff 面板 forceOverwrite 显式放行与回滚冲突确认
    assert.ok(diffSrc.includes('forceOverwrite: true'));
    assert.ok(diffSrc.includes('resolveRevisionConflictDialog'));
    assert.ok(diffSrc.includes('撤销回滚'));

    // RevisionsClient 5 态筛选与锁章禁恢复提示
    assert.ok(revisionsSrc.includes('目标章节已定稿锁定，请先解锁后再恢复'));
    assert.ok(revisionsSrc.includes('查看完整 Diff'));
    assert.ok(revisionsSrc.includes('加载更多修订'));

    // SettingsClient AC-26 素材库关联状态统一
    assert.ok(settingsSrc.includes('toggleLibraryAssociation(projectId, libraryId, true)'));
    assert.ok(settingsSrc.includes('listProjectMaterialLibraries'));
  });

  it('Stage 3 联调回归：normalizeRevisionDiffResponse 兼容 FastAPI canonical 字段并驱动折叠与预览', () => {
    const backendPayload = {
      revisionId: 'rev-live-1',
      chapterId: 'ch-1',
      status: 'pending',
      scope: 'segment',
      sourceEngine: 'dsh',
      hasConflict: false,
      baseContentHash: 'abc',
      currentContentHash: 'abc',
      wordDropTriggered: false,
      originalParagraphs: ['第一段原文。', '第二段未改。', '第三段未改。', '第四段原文。'],
      revisedParagraphs: ['第一段精修版。', '第二段未改。', '第三段未改。', '第四段原文。'],
      hunks: [
        {
          id: 'hunk-1',
          op: 'replace',
          paragraphIndex: 1,
          origStart: 0,
          origEnd: 1,
          newStart: 0,
          newEnd: 1,
          originalParagraphs: ['第一段原文。'],
          revisedParagraphs: ['第一段精修版。'],
          originalText: '第一段原文。',
          revisedText: '第一段精修版。',
          contextBefore: [],
          contextAfter: ['第二段未改。'],
          defaultAccepted: true
        }
      ],
      stats: {
        originalChars: 24,
        revisedChars: 25,
        deltaChars: 1,
        dropRatioPct: 0,
        hunkCount: 1,
        unchangedParagraphs: 3
      }
    } as unknown as Parameters<typeof apiMod.normalizeRevisionDiffResponse>[0];

    const normalized = apiMod.normalizeRevisionDiffResponse(backendPayload);
    assert.deepEqual(normalized.paragraphsBefore, ['第一段原文。', '第二段未改。', '第三段未改。', '第四段原文。']);
    assert.equal(normalized.stats.totalHunks, 1);
    assert.equal(normalized.hunks[0].startParagraph, 1);
    assert.equal(normalized.hunks[0].kind, 'replace');
    assert.deepEqual(normalized.hunks[0].oldParagraphs, ['第一段原文。']);
    assert.deepEqual(normalized.hunks[0].newParagraphs, ['第一段精修版。']);
    assert.equal(normalized.hunks[0].oldText, '第一段原文。');
    assert.equal(normalized.hunks[0].newText, '第一段精修版。');

    // 验证归一化结果可直接喂给 Diff 折叠与局部应用预览，零运行时崩溃
    const segs = diffMod.buildFoldedDiffSegments(normalized.paragraphsBefore ?? [], normalized.hunks, new Set());
    assert.ok(segs.some((s) => s.type === 'hunk'));
    const preview = diffMod.buildAppliedPreviewText(
      normalized.paragraphsBefore ?? [],
      normalized.hunks,
      new Set(['hunk-1'])
    );
    assert.ok(preview.includes('第一段精修版。'));
    assert.ok(preview.includes('第四段原文。'));
  });

  it('QA P1-01 & P2-01 回归：0-Token「定位正文」改用 ProseMirror Decoration.node 托管脉冲高亮并自动关闭抽屉', () => {
    // 1) 验证 findNonEmptyParagraphRange 严格按 1-based 非空段落序号对齐（跳过空段落节点）
    const fakeNodes = [
      { node: { textContent: '第一段正文', nodeSize: 10 }, offset: 0 },
      { node: { textContent: '   ', nodeSize: 2 }, offset: 10 },
      { node: { textContent: '第二段正文', nodeSize: 12 }, offset: 12 },
      { node: { textContent: '', nodeSize: 2 }, offset: 24 },
      { node: { textContent: '第三段正文', nodeSize: 14 }, offset: 26 }
    ];
    const fakeDoc = {
      forEach: (cb: (node: { textContent?: string; nodeSize: number }, offset: number) => void) => {
        for (const item of fakeNodes) cb(item.node, item.offset);
      }
    };
    assert.deepEqual(editorMod.findNonEmptyParagraphRange(fakeDoc, 1), { from: 0, to: 10 });
    assert.deepEqual(editorMod.findNonEmptyParagraphRange(fakeDoc, 2), { from: 12, to: 24 });
    assert.deepEqual(editorMod.findNonEmptyParagraphRange(fakeDoc, 3), { from: 26, to: 40 });
    assert.equal(editorMod.findNonEmptyParagraphRange(fakeDoc, 4), null);
    assert.equal(editorMod.findNonEmptyParagraphRange(fakeDoc, 0), null);

    // 2) 验证 ParagraphHighlightExtension 与 HIGHLIGHT_PLUGIN_KEY 导出且时长保持 2500ms
    assert.equal(editorMod.PARAGRAPH_HIGHLIGHT_DURATION_MS, 2500);
    assert.ok(editorMod.HIGHLIGHT_PLUGIN_KEY);
    assert.ok(editorMod.ParagraphHighlightExtension);

    // 3) 源码契约：严禁裸 classList.add('wa-para-highlight')，必须由 Decoration.node + setMeta 驱动且关闭抽屉
    const editorSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'editor', 'ChapterEditorClient.tsx'),
      'utf8'
    );
    assert.equal(
      editorSrc.includes("classList.add('wa-para-highlight')"),
      false,
      '严禁直接对受管 .ProseMirror p 调用 classList.add 导致 DOMObserver 1ms 抹除'
    );
    assert.ok(editorSrc.includes('Decoration.node(range.from, range.to'));
    assert.ok(editorSrc.includes("class: 'wa-para-highlight'"));
    assert.ok(editorSrc.includes('setMeta(HIGHLIGHT_PLUGIN_KEY'));
    assert.ok(editorSrc.includes('ParagraphHighlightExtension'));
    const jumpFnStart = editorSrc.indexOf('const scrollToAndHighlightParagraph = useCallback');
    const jumpFnSlice = editorSrc.slice(jumpFnStart, jumpFnStart + 1800);
    assert.ok(
      jumpFnSlice.includes('setIsToolsDrawerOpen(false)'),
      '点击「定位正文」必须关闭体检抽屉避免 backdrop-blur 遮挡目标段落（P2-01）'
    );
  });
});
