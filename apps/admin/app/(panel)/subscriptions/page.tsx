import { SubscriptionsScreen } from '@/components/audience-screens';
import { PermissionGate } from '@/components/permission-gate';

export default function SubscriptionsPage() {
  return (
    <PermissionGate permission="devices.read">
      <SubscriptionsScreen />
    </PermissionGate>
  );
}
