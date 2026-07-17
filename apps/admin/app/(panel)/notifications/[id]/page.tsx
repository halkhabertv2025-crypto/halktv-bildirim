import { NotificationDetail } from '@/components/notification-detail';

export default async function NotificationDetailPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}) {
  const { id } = await params;
  return <NotificationDetail notificationId={id} />;
}
