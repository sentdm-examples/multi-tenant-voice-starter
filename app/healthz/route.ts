export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Liveness only. It does not read the database or call Sent.
export function GET() {
  return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
}
