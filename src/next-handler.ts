import { json } from './http';
import { getRuntime } from './runtime';

type Surface = 'api' | 'callback' | 'webhook';

// Connects a Next.js route file to the handler of one surface. A failure the handler did not expect answers 500 without
// detail, and for the callback and the webhook that makes Sent ask again.
export const handle = (surface: Surface) => async (req: Request): Promise<Response> => {
  try {
    const runtime = await getRuntime();
    return await runtime[surface](req);
  } catch (err) {
    // The detail can name configuration problems or database hosts, so it stays in the server log.
    console.error(err instanceof Error ? err.message : err);
    return json({ error: 'The server could not handle the request.' }, 500);
  }
};
