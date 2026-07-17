import { redirect } from 'next/navigation';

export default function RecoveryPage() {
  redirect('/mfa?method=recovery');
}
