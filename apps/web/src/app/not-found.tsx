import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="grid min-h-screen place-items-center bg-paper p-6">
      <section className="w-full max-w-md rounded-2xl border border-border bg-card p-8 text-center shadow-[0_1px_4px_rgba(28,25,23,0.04)]">
        <p className="text-xs font-semibold tracking-[0.2em] text-accent">404</p>
        <h2 className="mt-2 text-xl font-semibold text-ink">没有找到这个页面</h2>
        <p className="mt-2 text-sm text-ink-muted">请返回工作台总览继续创作。</p>
        <div className="mt-6">
          <Link
            href="/"
            className="inline-flex items-center justify-center rounded-xl bg-btn-primary px-4 py-2 text-xs font-medium text-btn-primary-fg transition hover:bg-btn-primary-hover"
          >
            返回总览
          </Link>
        </div>
      </section>
    </main>
  );
}
