import { handle } from '@/src/next-handler';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Creating a tenant makes three requests to Sent in turn (profile, agent, a new number), and the number alone took most of 30 seconds on Vercel.
export const maxDuration = 60;

const api = handle('api');
export const GET = api;
export const POST = api;
export const PATCH = api;
export const DELETE = api;
