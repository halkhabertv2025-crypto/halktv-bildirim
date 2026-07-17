import { type NextRequest, NextResponse } from 'next/server';

const publicRoutes = ['/login', '/mfa', '/auth/recovery', '/auth/step-up'];

export function proxy(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  if (
    publicRoutes.some((route) => pathname === route || pathname.startsWith(`${route}/`)) ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/_next/')
  ) {
    return NextResponse.next();
  }
  if (!request.cookies.has('pulse_admin_session')) {
    const login = new URL('/login', request.url);
    login.searchParams.set('returnTo', `${pathname}${search}`);
    return NextResponse.redirect(login);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!favicon.ico|robots.txt|push-service-worker.js).*)'],
};
