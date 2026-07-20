import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export function GET(): NextResponse {
  return NextResponse.json(
    { status: 'ok', service: 'admin' },
    { headers: { 'cache-control': 'no-store' } },
  );
}
