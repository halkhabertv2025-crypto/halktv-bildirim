import { NotificationEditor } from '@/components/notification-editor';
import { PermissionGate } from '@/components/permission-gate';

export default async function EditNotificationPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const { id } = await params;
  return (
    <PermissionGate permission="notifications.create">
      <NotificationEditor notificationId={id} />
    </PermissionGate>
  );
}
