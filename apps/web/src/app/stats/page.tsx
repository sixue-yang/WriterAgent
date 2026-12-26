'use client';

import Link from 'next/link';
import { ArrowLeft, BookOpen } from 'lucide-react';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { WritingStatsPanel } from '@/components/stats/WritingStatsPanel';

export default function StatsPage() {
  return (
    <div className="min-h-screen bg-paper text-ink">
      <header className="sticky top-0 z-40 flex h-14 items-center justify-between gap-3 border-b border-border bg-paper/95 px-5 backdrop-blur">
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-ink-secondary transition hover:bg-sunken hover:text-ink"
          >
            <ArrowLeft size={13} />
            返回书架
          </Link>
          <div className="flex items-center gap-2">
            <span className="grid size-7 place-items-center rounded-lg bg-accent-soft text-accent">
              <BookOpen size={14} />
            </span>
            <span className="text-sm font-semibold text-ink">WriterAgent</span>
          </div>
        </div>
        <ThemeToggle />
      </header>

      <main>
        <WritingStatsPanel />
      </main>
    </div>
  );
}
