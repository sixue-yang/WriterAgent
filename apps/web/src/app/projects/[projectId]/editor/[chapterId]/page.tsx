import { AppShell } from '@/components/app-shell/AppShell';
import { ChapterEditorClient } from '@/components/editor/ChapterEditorClient';

type EditorPageProps = {
  params: Promise<{ projectId: string; chapterId: string }>;
};

export default async function EditorPage({ params }: EditorPageProps) {
  const { projectId, chapterId } = await params;
  return (
    <AppShell projectId={projectId} chapterId={chapterId}>
      <ChapterEditorClient />
    </AppShell>
  );
}
