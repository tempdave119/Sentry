import { createLazyFileRoute } from '@tanstack/react-router';
import { BackupRestoreCard } from '@/components/config/global/backup-restore-card';

export const Route = createLazyFileRoute('/_authed/_dashboard/config/backup')({
  component: BackupPage,
});

function BackupPage() {
  return (
    <div className="flex flex-col gap-6">
      <BackupRestoreCard />
    </div>
  );
}
