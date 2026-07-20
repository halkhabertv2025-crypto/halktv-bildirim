import { NextResponse } from 'next/server';
import { publicConfig } from '../../../../lib/config';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<NextResponse> {
  const base = process.env.API_INTERNAL_BASE_URL ?? publicConfig.apiBaseUrl;
  try {
    const response = await fetch(`${base.replace(/\/$/u, '')}/health/ready`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    });
    return NextResponse.json(
      {
        status: response.ok ? 'ready' : 'not_ready',
        service: 'admin',
        api: response.ok ? 'reachable' : 'not_ready',
      },
      {
        status: response.ok ? 200 : 503,
        headers: { 'cache-control': 'no-store' },
      },
    );
  } catch {
    return NextResponse.json(
      { status: 'not_ready', service: 'admin', api: 'unreachable' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  }
}
