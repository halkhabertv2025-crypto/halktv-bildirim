import { PermissionGate } from '@/components/permission-gate';
import { NotificationsScreen } from '@/components/notifications-screen';

export default function ApprovalsPage() {
  return (
    <PermissionGate permission="notifications.approve">
      <NotificationsScreen approvalsOnly />
    </PermissionGate>
  );
}
