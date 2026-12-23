import { AppShell } from '@/components/app-shell/AppShell';
import { SettingsClient } from '@/components/workspace/SettingsClient';

type SettingsPageProps = {
  params: Promise<{ projectId: string }>;
};

export default async function SettingsPage({ params }: SettingsPageProps) {
  const { projectId } = await params;
  return (
    <AppShell projectId={projectId}>
      <SettingsClient />
    </AppShell>
  );
}
