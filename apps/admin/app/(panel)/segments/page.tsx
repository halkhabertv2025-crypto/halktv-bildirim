import { SegmentsScreen } from '@/components/audience-screens';
import { PermissionGate } from '@/components/permission-gate';

export default function SegmentsPage() {
  return (
    <PermissionGate permission="segments.read">
      <SegmentsScreen />
    </PermissionGate>
  );
}
