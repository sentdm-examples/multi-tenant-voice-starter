import { handle } from '@/src/next-handler';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Sent waits 2.5 seconds per attempt. The handler only reads the database.
export const maxDuration = 10;

export const POST = handle('callback');
