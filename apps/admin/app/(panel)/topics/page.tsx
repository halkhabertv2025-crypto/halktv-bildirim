import { TopicsScreen } from '@/components/audience-screens';
import { PermissionGate } from '@/components/permission-gate';

export default function TopicsPage() {
  return (
    <PermissionGate permission={['devices.read', 'segments.read']}>
      <TopicsScreen />
    </PermissionGate>
  );
}
