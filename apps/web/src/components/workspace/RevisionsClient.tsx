'use client';

import { useEffect } from 'react';
import { GitBranch } from 'lucide-react';
import { useWorkspaceStore } from '@/stores/workspace-store';

export function RevisionsClient() {
  const { context, workspace, hydrateWorkspace, setActivePanel } = useWorkspaceStore();

  useEffect(() => {
    setActivePanel('revisions');
    if (!workspace) void hydrateWorkspace(context.projectId);
  }, [context.projectId, hydrateWorkspace, setActivePanel, workspace]);

  const revisions = workspace?.revisions ?? [];

  return (
    <div className="min-h-full bg-[#FBF9F5]">
      <div className="mx-auto max-w-[820px] space-y-5 px-6 py-8">
        <header className="flex items-end justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold tracking-tight text-[#1C1917]">修订记录</h1>
            <p className="mt-1 text-[13px] text-[#78716C]">保留历次去 AI 味润色与融合修改的版本快照。</p>
          </div>
          <span className="rounded-full border border-[#E8E3D9] bg-white px-3 py-1 text-xs text-[#57534E]">
            {revisions.length} 个版本
          </span>
        </header>

        <div className="space-y-3">
          {revisions.map((revision) => (
            <article key={revision.id} className="rounded-2xl border border-[#E8E3D9] bg-white p-5 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#8C857B]">
                <span className="inline-flex items-center gap-1.5 font-mono text-[#C25934]">
                  <GitBranch size={12} />
                  {revision.id}
                </span>
                <span>{revision.createdAt}</span>
              </div>
              <p className="whitespace-pre-wrap text-[14px] leading-7 text-[#1C1917]">{revision.revisedText}</p>
              {revision.changeSummary.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {revision.changeSummary.slice(0, 4).map((item) => (
                    <span key={item} className="rounded-full border border-[#CBEAD9] bg-[#ECF7F1] px-2.5 py-0.5 text-[11px] text-[#1E5B3E]">
                      {item}
                    </span>
                  ))}
                </div>
              )}
            </article>
          ))}
          {!revisions.length && (
            <div className="rounded-2xl border border-dashed border-[#D6CFC2] bg-white px-6 py-12 text-center text-sm text-[#8C857B]">
              暂无修订记录。在写作页选中段落润色或执行融合后会保存在这里。
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
