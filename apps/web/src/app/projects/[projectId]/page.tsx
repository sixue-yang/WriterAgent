import { AppShell } from '@/components/app-shell/AppShell';

type ProjectPageProps = {
  params: Promise<{ projectId: string }>;
};

export default async function ProjectPage({ params }: ProjectPageProps) {
  const { projectId } = await params;
  return <AppShell projectId={projectId} />;
}
