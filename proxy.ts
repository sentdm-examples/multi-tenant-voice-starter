import { type NextRequest, NextResponse } from 'next/server';

// Next.js answers a plain text 500 for an address with a broken percent escape in a dynamic part, such as /operator/tenants/%E0%A4%A,
// before any route of this app runs. Such an address is the caller's mistake, so it gets a 400 with the same JSON shape as every other error.
export function proxy(request: NextRequest) {
  try {
    decodeURIComponent(request.nextUrl.pathname);
  } catch {
    return NextResponse.json({ error: 'The address is not valid.' }, { status: 400, headers: { 'cache-control': 'no-store' } });
  }
  return NextResponse.next();
}

export const config = { matcher: ['/api/:path*', '/operator/:path*'] };
