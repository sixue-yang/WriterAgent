'use client';

import { useEffect, useMemo, useState } from 'react';
import { Loader2, ScrollText } from 'lucide-react';
import { listForeshadows } from '@/lib/api/writer-agent-api';
import type { Foreshadow } from '@/types/workspace';

type Props = {
  projectId: string;
  selectedId?: string | null;
  onSelect: (foreshadowId: string) => void;
};

const STATUS_COLUMNS: Array<{ key: Foreshadow['status']; label: string; dot: string }> = [
  { key: 'untriggered', label: '未触发', dot: 'bg-[#A8A29E]' },
  { key: 'planted', label: '已埋', dot: 'bg-[#C25934]' },
  { key: 'advancing', label: '推进中', dot: 'bg-[#D97706]' },
  { key: 'resolved', label: '已回收', dot: 'bg-[#2F7D57]' },
  { key: 'deferred', label: '搁置', dot: 'bg-[#6D28D9]' },
  { key: 'abandoned', label: '放弃', dot: 'bg-[#C0394D]' }
];

const LAYER_LABEL: Record<string, string> = {
  short: '短线',
  mid: '中线',
  long: '长线'
};

export function ForeshadowBoard({ projectId, selectedId, onSelect }: Props) {
  const [foreshadows, setForeshadows] = useState<Foreshadow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void listForeshadows(projectId)
      .then((list) => { if (!cancelled) setForeshadows(list); })
      .catch(() => { if (!cancelled) setForeshadows([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [projectId]);

  const grouped = useMemo(() => {
    const map = new Map<string, Foreshadow[]>();
    for (const col of STATUS_COLUMNS) map.set(col.key, []);
    map.set('__other__', []);
    for (const f of foreshadows) {
      const list = map.get(f.status) ?? map.get('__other__')!;
      list.push(f);
    }
    return STATUS_COLUMNS.map((col) => ({ col, items: map.get(col.key) ?? [] }))
      .concat([{ col: { key: '__other__', label: '其它', dot: 'bg-[#A8A29E]' }, items: map.get('__other__') ?? [] }])
      .filter((g) => g.col.key !== '__other__' || g.items.length > 0);
  }, [foreshadows]);

  if (loading) {
    return <div className="flex h-full items-center justify-center text-[#8C857B]"><Loader2 className="animate-spin text-[#C25934]" /></div>;
  }

  return (
    <div className="flex h-full flex-col bg-[#FBF9F5]">
      <header className="flex items-center gap-2 border-b border-[#E8E3D9] bg-white px-6 py-3">
        <ScrollText size={15} className="text-[#C25934]" />
        <span className="text-sm font-semibold text-[#1C1917]">伏笔看板</span>
        <span className="ml-auto text-xs text-[#8C857B]">共 {foreshadows.length} 条</span>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-5">
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          {grouped.map(({ col, items }) => (
            <div key={col.key} className="rounded-2xl border border-[#E8E3D9] bg-[#F4F1EA]/65 p-3.5">
              <div className="mb-2.5 flex items-center gap-2 text-xs font-semibold text-[#44403C]">
                <span className={['size-2 rounded-full', col.dot].join(' ')} />
                <span>{col.label}</span>
                <span className="ml-auto font-normal text-[#8C857B]">{items.length}</span>
              </div>
              <div className="space-y-2">
                {items.map((f) => {
                  const active = selectedId === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => onSelect(f.id)}
                      className={[
                        'block w-full rounded-xl border bg-white p-3 text-left shadow-[0_1px_2px_rgba(28,25,23,0.03)] transition',
                        active
                          ? 'border-[#C25934]/60 ring-1 ring-[#EED2C3]'
                          : 'border-[#E8E3D9] hover:border-[#D6CFC2]'
                      ].join(' ')}
                    >
                      <div className="flex items-center gap-1.5 text-[10px] text-[#8C857B]">
                        <span className="rounded bg-[#F4F1EA] px-1.5 py-0.5 font-mono text-[#57534E]">{f.code || '·'}</span>
                        <span>{LAYER_LABEL[f.layer] ?? f.layer}</span>
                      </div>
                      <div className="mt-1.5 truncate text-[13px] font-medium text-[#1C1917]">{f.title || '未命名'}</div>
                    </button>
                  );
                })}
                {!items.length && <div className="px-1 py-1 text-[11px] text-[#A8A29E]">暂无</div>}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
