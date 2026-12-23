import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="grid min-h-screen place-items-center bg-[#FBF9F5] p-6">
      <section className="w-full max-w-md rounded-2xl border border-[#E8E3D9] bg-white p-8 text-center shadow-[0_1px_4px_rgba(28,25,23,0.04)]">
        <p className="text-xs font-semibold tracking-[0.2em] text-[#C25934]">404</p>
        <h2 className="mt-2 text-xl font-semibold text-[#1C1917]">没有找到这个页面</h2>
        <p className="mt-2 text-sm text-[#78716C]">请返回工作台总览继续创作。</p>
        <div className="mt-6">
          <Link
            href="/"
            className="inline-flex items-center justify-center rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-medium text-white transition hover:bg-[#292524]"
          >
            返回总览
          </Link>
        </div>
      </section>
    </main>
  );
}
