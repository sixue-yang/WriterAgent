import { AppShell } from '@/components/app-shell/AppShell';
import { RevisionsClient } from '@/components/workspace/RevisionsClient';

type RevisionsPageProps = {
  params: Promise<{ projectId: string }>;
};

export default async function RevisionsPage({ params }: RevisionsPageProps) {
  const { projectId } = await params;
  return (
    <AppShell projectId={projectId}>
      <RevisionsClient />
    </AppShell>
  );
}
