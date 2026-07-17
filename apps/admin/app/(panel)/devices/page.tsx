import { DevicesScreen } from '@/components/audience-screens';
import { PermissionGate } from '@/components/permission-gate';

export default function DevicesPage() {
  return (
    <PermissionGate permission="devices.read">
      <DevicesScreen />
    </PermissionGate>
  );
}
