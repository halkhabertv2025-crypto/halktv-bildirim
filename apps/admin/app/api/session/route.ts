import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

const markerName = 'pulse_admin_session';

export async function POST(): Promise<NextResponse> {
  const cookieStore = await cookies();
  cookieStore.set(markerName, 'active', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 60 * 60 * 24 * 7,
  });
  return NextResponse.json({ marked: true });
}

export async function DELETE(): Promise<NextResponse> {
  const cookieStore = await cookies();
  cookieStore.delete(markerName);
  return NextResponse.json({ marked: false });
}
