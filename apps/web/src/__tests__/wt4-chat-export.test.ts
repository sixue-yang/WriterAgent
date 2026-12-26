import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import type { ChatMessage } from '@/types/workspace';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(SRC_ROOT, '..', '..', '..');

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
      return { url: `wt4-stub://${specifier}`, shortCircuit: true };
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
    if (url === 'wt4-stub://next/link') {
      return {
        format: 'module',
        source: 'export default function Link(props) { return props.children ?? null; }',
        shortCircuit: true
      };
    }
    if (url === 'wt4-stub://next/navigation') {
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
const chatMod = await import('../components/chat/ContextChatPanel');
const exportMod = await import('../components/export/ExportModal');
const settingsMod = await import('../components/settings/ModelApiSettingsPanel');
const materialsMod = await import('../components/materials/MaterialImportClient');
const homeMod = await import('../components/home/BookshelfHome');
const shellMod = await import('../components/app-shell/AppShell');

function makeMsg(id: string, content: string, index: number): ChatMessage {
  return {
    id,
    role: index % 2 === 0 ? 'user' : 'assistant',
    content,
    createdAt: new Date(Date.UTC(2026, 11, 25, 10, 0, index)).toISOString()
  };
}

describe('WT-4: 对话历史游标分页合并去重与中断保字（AC-15 / AC-19 / OPS C-12）', () => {
  it('合并更早历史页与最新消息页时保持正序且去重（最新版本优先）', () => {
    const olderPage = [makeMsg('m1', '第一条', 1), makeMsg('m2', '第二条-旧', 2)];
    const latestPage = [
      makeMsg('m2', '第二条-新', 2),
      makeMsg('m3', '第三条', 3),
      makeMsg('m4', '第四条', 4)
    ];

    const merged = chatMod.mergePaginatedMessages(olderPage, latestPage);
    assert.deepEqual(
      merged.map((m) => m.id),
      ['m1', 'm2', 'm3', 'm4']
    );
    assert.equal(merged[1].content, '第二条-新');
  });

  it('120 条超长历史分 3 页前插合并后顺序完整且不丢最新消息', () => {
    const all = Array.from({ length: 120 }, (_, i) => makeMsg(`msg-${i + 1}`, `内容 ${i + 1}`, i));
    const latest50 = all.slice(70, 120);
    const page2 = all.slice(20, 70);
    const page1 = all.slice(0, 20);

    const afterFirstLoad = chatMod.mergePaginatedMessages(page2, latest50);
    assert.equal(afterFirstLoad.length, 100);
    assert.equal(afterFirstLoad[0].id, 'msg-21');
    assert.equal(afterFirstLoad[99].id, 'msg-120');

    const afterSecondLoad = chatMod.mergePaginatedMessages(page1, afterFirstLoad);
    assert.equal(afterSecondLoad.length, 120);
    assert.equal(afterSecondLoad[0].id, 'msg-1');
    assert.equal(afterSecondLoad[119].id, 'msg-120');
  });

  it('停止生成保留半成品片段：空文本返回 null，有正文则固化保留并对齐 OPS C-12 文案', () => {
    assert.equal(chatMod.buildInterruptedDraft('', null), null);
    assert.equal(chatMod.buildInterruptedDraft('   \n\t  ', 'msg-1'), null);

    const partial = '<系统提示：雾港来信>\n林雾推开铁门，看见桌上放着一封没有署名的信。';
    const draft = chatMod.buildInterruptedDraft(partial, 'msg-9');
    assert.ok(draft !== null);
    assert.equal(draft.content, partial);
    assert.equal(draft.afterMessageId, 'msg-9');
    assert.ok(draft.id.startsWith('interrupted-'));

    assert.equal(
      chatMod.STOP_KEEP_TOAST_COPY,
      '已停止生成，已输出内容已保留在对话中，可直接复制'
    );
  });

  it('chat_generation_stopped 本地隐私埋点严禁泄漏正文片段且零外部网络调用', () => {
    apiMod.clearLocalEvents();
    const originalFetch = globalThis.fetch;
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('must not call network');
    }) as typeof fetch;

    try {
      apiMod.emitLocalEvent('chat_generation_stopped', {
        had_partial_text: true,
        partial_char_count: 312,
        copied_after_stop: true,
        ...({ text: '机密小说正文' } as Record<string, unknown>)
      } as Parameters<typeof apiMod.emitLocalEvent<'chat_generation_stopped'>>[1]);

      assert.equal(fetchCalled, false);
      const events = apiMod.getLocalEvents();
      assert.equal(events.length, 1);
      assert.equal(events[0].event, 'chat_generation_stopped');
      assert.deepEqual(events[0].payload, {
        had_partial_text: true,
        partial_char_count: 312,
        copied_after_stop: true
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('WT-4: 安全 Markdown 解析与 XSS 消毒', () => {
  it('仅放行 http/https 链接协议，拦截 javascript:/data:/vbscript:', () => {
    assert.equal(chatMod.isSafeMarkdownUrl('https://example.com/book'), true);
    assert.equal(chatMod.isSafeMarkdownUrl('http://127.0.0.1:8000/docs'), true);
    assert.equal(chatMod.isSafeMarkdownUrl('javascript:alert(1)'), false);
    assert.equal(chatMod.isSafeMarkdownUrl('JAVASCRIPT:void(0)'), false);
    assert.equal(chatMod.isSafeMarkdownUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(chatMod.isSafeMarkdownUrl('vbscript:msgbox(1)'), false);
    assert.equal(chatMod.isSafeMarkdownUrl(''), false);
  });

  it('行内与块级解析保留网文尖括号与结构，不执行原始 HTML 或危险链接', () => {
    const inline = chatMod.parseSafeInlineTokens(
      '**重点** `code` [恶意](javascript:alert(1)) [官网](https://example.com) <script>alert(1)</script> <系统提示>'
    );
    assert.equal(
      inline.some((t) => t.type === 'link' && t.href.startsWith('javascript:')),
      false,
      'javascript: 协议绝不能生成 link token'
    );
    assert.equal(
      inline.some((t) => t.type === 'link' && t.href === 'https://example.com'),
      true
    );
    assert.equal(
      inline.some((t) => t.type === 'text' && t.text.includes('<script>alert(1)</script>')),
      true
    );
    assert.equal(
      inline.some((t) => t.type === 'text' && t.text.includes('<系统提示>')),
      true
    );

    const blocks = chatMod.parseSafeMarkdownBlocks(
      [
        '## 第一幕',
        '> 雾气弥漫码头',
        '- 线索一',
        '- 线索二',
        '```txt',
        '<img src=x onerror=alert(1)>',
        '```',
        '第一句。\n第二句。'
      ].join('\n')
    );
    assert.deepEqual(
      blocks.map((b) => b.type),
      ['heading', 'blockquote', 'ul', 'code', 'paragraph']
    );
    const para = blocks[4];
    assert.equal(para.type, 'paragraph');
    if (para.type === 'paragraph') {
      assert.equal(para.text, '第一句。\n第二句。');
    }
  });
});

describe('WT-4: 整书导出统计、参数校验与下载契约（AC-29 / AC-30 / OPS C-15 / C-16）', () => {
  it('空书禁用导出并展示 OPS C-16 核定文案，全空章跳过时阻断并引导', () => {
    const emptyStats = exportMod.computeExportStats([], 0);
    assert.deepEqual(emptyStats, {
      chapterCount: 0,
      nonEmptyChapterCount: 0,
      totalChars: 0,
      volumeCount: 0
    });

    const emptyCheck = exportMod.validateExportOptions(emptyStats, {
      format: 'txt',
      includeVolumes: true,
      skipEmpty: false
    });
    assert.equal(emptyCheck.canExport, false);
    assert.equal(emptyCheck.reason, '本书暂无章节，先写下第一章再导出吧');

    const onlyEmptyChapters = exportMod.computeExportStats(
      [
        { content: '', wordCount: 0 },
        { content: '   ', wordCount: 0 }
      ],
      1
    );
    assert.equal(
      exportMod.validateExportOptions(onlyEmptyChapters, {
        format: 'md',
        includeVolumes: true,
        skipEmpty: false
      }).canExport,
      true
    );
    const skipAllCheck = exportMod.validateExportOptions(onlyEmptyChapters, {
      format: 'md',
      includeVolumes: true,
      skipEmpty: true
    });
    assert.equal(skipAllCheck.canExport, false);
    assert.equal(skipAllCheck.reason, exportMod.EXPORT_ALL_EMPTY_SKIPPED_COPY);

    const normalStats = exportMod.computeExportStats(
      [
        { content: '第一章正文内容', wordCount: 7 },
        { content: '', wordCount: 0 },
        { content: '第三章内容更长一些', wordCount: 9 }
      ],
      2
    );
    assert.deepEqual(normalStats, {
      chapterCount: 3,
      nonEmptyChapterCount: 2,
      totalChars: 16,
      volumeCount: 2
    });
    assert.equal(
      exportMod.validateExportOptions(normalStats, {
        format: 'txt',
        includeVolumes: true,
        skipEmpty: true
      }).canExport,
      true
    );
  });

  it('downloadProjectExport 正确传递查询参数、解码中文文件名并记录 export_completed', async () => {
    apiMod.clearLocalEvents();
    const originalFetch = globalThis.fetch;
    let capturedUrl = '';

    globalThis.fetch = (async (url: string | URL | Request) => {
      capturedUrl = String(url);
      return new Response('# 雾港回声\n\n### 第一章\n\n正文内容\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition':
            "attachment; filename=\"novel.md\"; filename*=UTF-8''%E9%9B%BE%E6%B8%AF%E5%9B%9E%E5%A3%B0.md",
          'X-Export-Chapter-Count': '4',
          'X-Export-Total-Chars': '12800'
        }
      });
    }) as typeof fetch;

    try {
      const result = await apiMod.downloadProjectExport('proj-1', {
        format: 'md',
        includeVolumes: true,
        skipEmpty: false
      });
      assert.ok(capturedUrl.includes('/api/projects/proj-1/export?'));
      assert.ok(capturedUrl.includes('format=md'));
      assert.ok(capturedUrl.includes('includeVolumes=true'));
      assert.ok(capturedUrl.includes('skipEmpty=false'));
      assert.equal(result.filename, '雾港回声.md');
      assert.equal(result.chapterCount, 4);
      assert.equal(result.totalChars, 12800);

      const events = apiMod.getLocalEvents();
      assert.equal(events.length, 1);
      assert.equal(events[0].event, 'export_completed');
      assert.deepEqual(events[0].payload, {
        scope: 'book',
        format: 'md',
        ok: true,
        chapter_count: 4,
        total_chars: 12800
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('WT-4: AppShell 健康状态、切换去重、换源检测、上传边界与 OPS 核定文案', () => {
  it('AppShell 健康状态推导区分 online / checking / offline 与工作区同步态', () => {
    assert.deepEqual(shellMod.deriveHealthDisplay('online', false), {
      tone: 'success',
      label: '服务在线'
    });
    assert.deepEqual(shellMod.deriveHealthDisplay('online', true), {
      tone: 'warn',
      label: '正在同步工作区…'
    });
    assert.deepEqual(shellMod.deriveHealthDisplay('checking', false), {
      tone: 'warn',
      label: '正在检测服务…'
    });
    assert.deepEqual(shellMod.deriveHealthDisplay('offline', false), {
      tone: 'danger',
      label: '后端未连接'
    });
    assert.deepEqual(shellMod.deriveHealthDisplay('offline', true), {
      tone: 'danger',
      label: '后端未连接'
    });
  });

  it('AppShell 项目切换请求去重与 locked 章节删除禁用判定', () => {
    assert.equal(shellMod.shouldHydrateProject('proj-A', 'proj-A', null), false);
    assert.equal(shellMod.shouldHydrateProject('proj-A', 'proj-B', 'proj-B'), false);
    assert.equal(shellMod.shouldHydrateProject('proj-A', 'proj-B', null), true);
    assert.equal(shellMod.shouldHydrateProject(undefined, '', '__default__'), false);
    assert.equal(shellMod.shouldHydrateProject(undefined, '', null), true);

    assert.equal(shellMod.isChapterDeleteDisabled('locked'), true);
    assert.equal(shellMod.isChapterDeleteDisabled('draft'), false);
    assert.equal(shellMod.isChapterDeleteDisabled('reviewing'), false);
    assert.equal(shellMod.isChapterDeleteDisabled('revised'), false);
  });

  it('ModelApiSettingsPanel 精准识别跨源 Base URL 变更（AC-22）', () => {
    assert.equal(
      settingsMod.hasBaseUrlOriginChanged(
        'https://api.deepseek.com/v1',
        'https://api.deepseek.com/beta'
      ),
      false
    );
    assert.equal(
      settingsMod.hasBaseUrlOriginChanged(
        'https://api.deepseek.com/v1',
        'https://attacker.example.com/v1'
      ),
      true
    );
    assert.equal(
      settingsMod.hasBaseUrlOriginChanged(
        'http://127.0.0.1:11434/v1',
        'http://127.0.0.1:8080/v1'
      ),
      true
    );
    assert.equal(settingsMod.extractUrlOrigin('file:///etc/passwd'), null);
  });

  it('MaterialImportClient 上传类型/10MB 限额校验与 OPS C-19 / C-20 / C-21 / C-25 逐字核验', () => {
    assert.deepEqual(
      materialsMod.validateUploadFile({ name: 'corpus.json', size: 1024 }, 'material'),
      { ok: true }
    );
    assert.deepEqual(
      materialsMod.validateUploadFile({ name: 'bad.txt', size: 1024 }, 'material'),
      {
        ok: false,
        code: 'UPLOAD_INVALID_TYPE',
        message: '仅支持上传 .json 格式素材包'
      }
    );
    assert.deepEqual(
      materialsMod.validateUploadFile(
        { name: 'huge.json', size: materialsMod.MAX_UPLOAD_BYTES + 1 },
        'material'
      ),
      {
        ok: false,
        code: 'UPLOAD_TOO_LARGE',
        message: '文件超过 10MB 上限，请拆分后再上传'
      }
    );
    assert.deepEqual(
      materialsMod.validateUploadFile({ name: 'sample.md', size: 4096 }, 'style'),
      { ok: true }
    );
    assert.deepEqual(
      materialsMod.validateUploadFile({ name: 'sample.pdf', size: 4096 }, 'style'),
      {
        ok: false,
        code: 'UPLOAD_INVALID_TYPE',
        message: '仅支持上传 .txt 或 .md 样章文件'
      }
    );

    assert.equal(
      materialsMod.CORPUS_SECURITY_NOTICE,
      '为保护本机文件安全，请通过“上传文件”或“粘贴文本”导入语料（单个文件 ≤ 10MB）。'
    );
    assert.equal(
      materialsMod.STYLE_DETERMINISTIC_FALLBACK_COPY,
      '风格包已生成；AI 声音宪法提炼暂不可用，已自动采用基础节奏规则'
    );
    assert.equal(
      homeMod.BOOKSHELF_PRIVACY_FOOTER_COPY,
      '数据保存在本机，支持随时导出 TXT / Markdown 或接入外部 MCP 客户端'
    );
  });

  it('源码合规检查：已彻底移除本机路径导入 Tab 且 CLAUDE.md 已更新为 v1.1 基准且无乱码', () => {
    const materialsSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'materials', 'MaterialImportClient.tsx'),
      'utf8'
    );
    assert.equal(materialsSrc.includes('importMaterialFile'), false);
    assert.equal(materialsSrc.includes('本机路径'), false);

    const claudeMd = fs.readFileSync(path.join(REPO_ROOT, 'CLAUDE.md'), 'utf8');
    assert.equal(claudeMd.includes('\uFFFD'), false, 'CLAUDE.md 不得包含 UTF-8 替换字符');
    assert.ok(claudeMd.includes('Warm Paper'), 'CLAUDE.md 必须对齐 Warm Paper 设计系统');
    assert.ok(claudeMd.includes('DynamicLLMClient'), 'CLAUDE.md 必须对齐 v1.1 动态 LLM 架构');
    assert.ok(claudeMd.includes('已归档旧架构说明'), 'CLAUDE.md 必须明确标注旧架构归档');
  });

  it('REV MINOR-1: preflightUploadFile 在发起上传前短路超限/非法文件并记录本地安全事件且零网络请求', () => {
    apiMod.clearLocalEvents();
    const originalFetch = globalThis.fetch;
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('preflight should short-circuit before fetch');
    }) as typeof fetch;

    try {
      const tooBig = materialsMod.preflightUploadFile(
        { name: 'oversized.json', size: materialsMod.MAX_UPLOAD_BYTES + 1 },
        'material'
      );
      assert.equal(tooBig.ok, false);
      if (!tooBig.ok) {
        assert.equal(tooBig.code, 'UPLOAD_TOO_LARGE');
        assert.equal(tooBig.message, '文件超过 10MB 上限，请拆分后再上传');
      }

      const badExt = materialsMod.preflightUploadFile(
        { name: 'novel.pdf', size: 2048 },
        'style'
      );
      assert.equal(badExt.ok, false);
      if (!badExt.ok) {
        assert.equal(badExt.code, 'UPLOAD_INVALID_TYPE');
        assert.equal(badExt.message, '仅支持上传 .txt 或 .md 样章文件');
      }

      assert.equal(fetchCalled, false, '预检拦截不得发起网络上传请求');
      const events = apiMod.getLocalEvents();
      assert.equal(events.length, 2);
      assert.deepEqual(events[0].payload, { guard: 'upload_limit', http_status: 413 });
      assert.deepEqual(events[1].payload, { guard: 'upload_ext', http_status: 400 });

      const materialsSrc = fs.readFileSync(
        path.join(SRC_ROOT, 'components', 'materials', 'MaterialImportClient.tsx'),
        'utf8'
      );
      const extractPreflightIdx = materialsSrc.indexOf("preflightUploadFile(file, 'style')");
      const extractUploadIdx = materialsSrc.indexOf('extractStyleUpload(file,');
      assert.ok(extractPreflightIdx > 0 && extractPreflightIdx < extractUploadIdx);

      const corpusPreflightIdx = materialsSrc.indexOf("preflightUploadFile(file, 'material')");
      const corpusUploadIdx = materialsSrc.indexOf('importMaterialUpload(file,');
      assert.ok(corpusPreflightIdx > 0 && corpusPreflightIdx < corpusUploadIdx);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('BUG-P2-01: BookshelfHome 在 0 书空态亦展示底部 C-21 声明且配置提示不含失准方位词「右侧」', () => {
    const homeSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'home', 'BookshelfHome.tsx'),
      'utf8'
    );
    assert.equal(
      homeSrc.includes('点击右侧「立即配置 API 与模型」'),
      false,
      '环境提示条不得包含失准方位词「右侧」'
    );
    assert.equal(
      homeSrc.includes('{!loadingProjects && !backendError && projects.length > 0 && ('),
      false,
      '底部 C-21 声明不得仅在 projects.length > 0 时渲染，0 书空态亦须展示'
    );
    assert.ok(homeSrc.includes('BOOKSHELF_PRIVACY_FOOTER_COPY'));
  });

  it('UI-BLOCKER-01: 全局弹窗层级统一为 z-[300]（严格介于 DrawerShell z-[200] 与 Toast/ConfirmDialog 之间）且无 z-[80] 残留', () => {
    const settingsSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'settings', 'ModelApiSettingsPanel.tsx'),
      'utf8'
    );
    const exportSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'export', 'ExportModal.tsx'),
      'utf8'
    );
    const appShellSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'app-shell', 'AppShell.tsx'),
      'utf8'
    );
    const editorSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'editor', 'ChapterEditorClient.tsx'),
      'utf8'
    );
    const toastSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'ui', 'toast.tsx'),
      'utf8'
    );
    const confirmSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'ui', 'confirm-dialog.tsx'),
      'utf8'
    );

    const extractZ = (src: string, pattern: RegExp, label: string): number => {
      const m = src.match(pattern);
      assert.ok(m?.[1], `未找到 ${label} 的 z-index 定义`);
      return Number(m[1]);
    };

    const drawerZ = extractZ(editorSrc, /fixed inset-0 z-\[(\d+)\] flex justify-end/, 'DrawerShell');
    const settingsModalZ = extractZ(
      settingsSrc,
      /fixed inset-0 z-\[(\d+)\] flex items-center justify-center/,
      'ModelApiSettingsModal'
    );
    const exportModalZ = extractZ(
      exportSrc,
      /fixed inset-0 z-\[(\d+)\] flex items-center justify-center/,
      'ExportModal'
    );
    const newBookModalZ = extractZ(
      appShellSrc,
      /fixed inset-0 z-\[(\d+)\] flex items-center justify-center/,
      'AppShell NewBookModal'
    );
    const toastZ = extractZ(toastSrc, /z-\[(\d+)\]/, 'Toast');
    const confirmZ = extractZ(confirmSrc, /fixed inset-0 z-\[(\d+)\]/, 'ConfirmDialog');

    assert.equal(drawerZ, 200);
    assert.equal(settingsModalZ, 300);
    assert.equal(exportModalZ, 300);
    assert.equal(newBookModalZ, 300);
    assert.ok(drawerZ < settingsModalZ && settingsModalZ < toastZ && toastZ < confirmZ);

    assert.equal(settingsSrc.includes('z-[80]'), false, 'ModelApiSettingsPanel 不得残留 z-[80]');
    assert.equal(exportSrc.includes('z-[80]'), false, 'ExportModal 不得残留 z-[80]');
    assert.equal(appShellSrc.includes('z-[80]'), false, 'AppShell 不得残留 z-[80]');

    // 三个全局弹窗的 Esc 监听均采用捕获阶段 + stopImmediatePropagation + ConfirmDialog 让行
    for (const [name, src] of [
      ['ModelApiSettingsModal', settingsSrc],
      ['ExportModal', exportSrc],
      ['AppShell NewBookModal', appShellSrc]
    ] as const) {
      assert.ok(
        src.includes("window.addEventListener('keydown', onKeyDown, true)"),
        `${name} 必须在捕获阶段注册 keydown 监听`
      );
      assert.ok(
        src.includes("window.removeEventListener('keydown', onKeyDown, true)"),
        `${name} 必须在捕获阶段清理 keydown 监听`
      );
      assert.ok(
        src.includes('isConfirmDialogOpen()'),
        `${name} 必须在 ConfirmDialog 打开时让行`
      );
      assert.ok(
        src.includes('event.stopImmediatePropagation()'),
        `${name} 必须调用 stopImmediatePropagation 防止穿透 DrawerShell`
      );
    }
  });

  it('UI-BLOCKER-01: 真实事件派发顺序验证 Esc 不穿透到底层 DrawerShell 且绝不阻断更高层级 ConfirmDialog', () => {
    const prevDocument = (globalThis as { document?: unknown }).document;
    let confirmOpen = false;

    (globalThis as { document?: unknown }).document = {
      querySelector: (selector: string) => {
        if (confirmOpen && selector.includes('confirm-dialog-title')) {
          return { id: 'confirm-dialog-root' };
        }
        return null;
      },
      getElementById: (id: string) => {
        if (confirmOpen && id === 'confirm-dialog-title') {
          return { id };
        }
        return null;
      }
    };

    // 模拟浏览器 window DOM 事件派发（keydown 目标在 document/button 上，window 先走捕获阶段，再走冒泡阶段）
    function createWindowDispatchHarness() {
      type Listener = (ev: KeyboardEvent) => void;
      const captureListeners: Listener[] = [];
      const bubbleListeners: Listener[] = [];
      return {
        addEventListener(_type: string, fn: Listener, capture = false) {
          (capture ? captureListeners : bubbleListeners).push(fn);
        },
        dispatchEscape() {
          let defaultPrevented = false;
          let propagationStopped = false;
          let immediateStopped = false;
          const ev = {
            key: 'Escape',
            get defaultPrevented() {
              return defaultPrevented;
            },
            preventDefault() {
              defaultPrevented = true;
            },
            stopPropagation() {
              propagationStopped = true;
            },
            stopImmediatePropagation() {
              propagationStopped = true;
              immediateStopped = true;
            }
          } as unknown as KeyboardEvent;

          for (const fn of captureListeners) {
            if (immediateStopped) break;
            fn(ev);
          }
          if (!propagationStopped) {
            for (const fn of bubbleListeners) {
              if (immediateStopped) break;
              fn(ev);
            }
          }
          return ev;
        }
      };
    }

    try {
      // 场景 A：ConfirmDialog 未打开，DrawerShell 先在冒泡阶段挂载，GlobalModal 后在捕获阶段挂载
      confirmOpen = false;
      assert.equal(settingsMod.isConfirmDialogOpen(), false);
      const winA = createWindowDispatchHarness();
      let drawerClosedA = false;
      let modalClosedA = false;

      // DrawerShell 先注册（冒泡阶段）
      winA.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape') {
          drawerClosedA = true;
        }
      });
      // GlobalModal 后注册（捕获阶段）
      winA.addEventListener(
        'keydown',
        (ev) => {
          settingsMod.handleGlobalModalEscape(ev, () => {
            modalClosedA = true;
          });
        },
        true
      );

      const escEventA = winA.dispatchEscape();
      assert.equal(modalClosedA, true, '顶层全局弹窗应优先捕获 Esc 并关闭');
      assert.equal(drawerClosedA, false, 'Esc 严禁穿透关闭底层 DrawerShell');
      assert.equal(escEventA.defaultPrevented, true);

      // 场景 B：ConfirmDialog 已打开（例如「清除已存 Key」二次确认），GlobalModal 必须让行给 ConfirmDialog
      confirmOpen = true;
      assert.equal(settingsMod.isConfirmDialogOpen(), true);
      const winB = createWindowDispatchHarness();
      let modalClosedB = false;
      let confirmClosedB = false;

      winB.addEventListener(
        'keydown',
        (ev) => {
          settingsMod.handleGlobalModalEscape(ev, () => {
            modalClosedB = true;
          });
        },
        true
      );
      winB.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          confirmClosedB = true;
        }
      });

      winB.dispatchEscape();
      assert.equal(confirmClosedB, true, 'ConfirmDialog 必须正常收到 Esc 并关闭');
      assert.equal(modalClosedB, false, 'ConfirmDialog 打开时全局弹窗不得抢先关闭');
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDocument;
      }
    }
  });

  it('UI P2 样式对齐：单章导出下拉菜单使用 w-48 且菜单项包含 whitespace-nowrap 防 (.md) 折行', () => {
    const editorSrc = fs.readFileSync(
      path.join(SRC_ROOT, 'components', 'editor', 'ChapterEditorClient.tsx'),
      'utf8'
    );
    const menuStart = editorSrc.indexOf('role="menu"');
    assert.ok(menuStart > 0);
    const menuEnd = editorSrc.indexOf('</div>', menuStart);
    assert.ok(menuEnd > menuStart);
    const menuBlock = editorSrc.slice(menuStart, menuEnd);
    assert.ok(menuBlock.includes('w-48'), '导出下拉菜单宽度必须为 w-48');
    assert.equal(menuBlock.includes('w-44'), false, '导出下拉菜单不得继续使用偏窄的 w-44');
    const nowrapCount = (menuBlock.match(/whitespace-nowrap/g) ?? []).length;
    assert.ok(nowrapCount >= 2, '纯文本与 Markdown 两个菜单项均须包含 whitespace-nowrap');
  });
});
