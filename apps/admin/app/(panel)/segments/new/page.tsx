import { SegmentsScreen } from '@/components/audience-screens';
import { PermissionGate } from '@/components/permission-gate';

export default function NewSegmentPage() {
  return (
    <PermissionGate permission="segments.manage">
      <SegmentsScreen newSegment />
    </PermissionGate>
  );
}
