import { NotificationEditor } from '@/components/notification-editor';
import { PermissionGate } from '@/components/permission-gate';

export default function NewNotificationPage() {
  return (
    <PermissionGate permission="notifications.create">
      <NotificationEditor />
    </PermissionGate>
  );
}
