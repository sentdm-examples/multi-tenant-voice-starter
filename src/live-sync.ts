import type { Sent } from './sent';
import type { SentCallRecord, Store, TenantRow } from './store';

// Sent's list of a tenant's recent calls, read at the one moment it matters: a new call question that would reach the tenant's limit.
// Webhooks are how this app normally learns that a call ended, and one can be lost. Sent's record is then the better witness, so the
// calls the list shows as ended are settled before the count is made again. Nothing here ever admits a call on uncertainty: a read
// that fails or runs out of time changes nothing, and the local count stands.

// The callback has 2.5 seconds to answer. One read gets less than a third of that, and settling what it found a little less again.
export const LIMIT_READ_TIMEOUT_MS = 800;
export const LIMIT_SETTLE_TIMEOUT_MS = 700;
// A read is reused for this long, so a burst of calls at the limit costs Sent one request.
export const LIMIT_READ_CACHE_MS = 3000;
// How many recent calls one read asks for. One page.
export const LIMIT_READ_CALLS = 50;
// A call that started less than this long before the read is not judged by its absence: Sent may not list it yet.
export const LIST_LAG_SECONDS = 60;

export interface LiveSyncOptions {
  timeoutMs?: number;
  cacheMs?: number;
  listLimit?: number;
  lagSeconds?: number;
}

export interface LiveSync {
  // Reads Sent's calls for the tenant, settles what they show as ended, and says whether the read worked. Never throws.
  refresh(tenant: TenantRow): Promise<boolean>;
}

// Applies a list of Sent's call records to the tenant's calls: a call the list shows as ended is ended here, and a live call that a
// list reaching back to it does not hold is closed as `lost_track`. `limit` is how many calls were asked for, because a list that came
// back full may have stopped before the older calls and says nothing about them. Returns how many calls changed.
export async function settleFromSent(
  store: Store,
  tenant: Pick<TenantRow, 'id' | 'number'>,
  records: SentCallRecord[],
  options: { limit: number; fetchedAt: Date; now: Date; lagSeconds: number; only?: (record: SentCallRecord) => boolean },
): Promise<number> {
  if (!tenant.number) return 0;
  // `only` keeps the writes of a read made inside a call question to the calls that matter there, because each one is a transaction.
  const changed = await store.upsertSentCalls(tenant.id, options.only ? records.filter(options.only) : records, options.now);
  const complete = records.length < options.limit;
  const oldest = records.reduce<string | null>((first, record) => (first === null || record.startedAt < first ? record.startedAt : first), null);
  const lost = await store.settleUnlisted(
    tenant.id,
    {
      number: tenant.number,
      listedIds: records.map((record) => record.id),
      coveredFrom: complete ? null : oldest,
      olderThan: new Date(options.fetchedAt.getTime() - options.lagSeconds * 1000),
    },
    options.now,
  );
  return changed + lost;
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The read of Sent ran out of time.')), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function createLiveSync(deps: { store: Store; sent: Sent; now: () => number }, options: LiveSyncOptions = {}): LiveSync {
  const { store, sent, now } = deps;
  const timeoutMs = options.timeoutMs ?? LIMIT_READ_TIMEOUT_MS;
  const cacheMs = options.cacheMs ?? LIMIT_READ_CACHE_MS;
  const listLimit = options.listLimit ?? LIMIT_READ_CALLS;
  const lagSeconds = options.lagSeconds ?? LIST_LAG_SECONDS;

  // One read per tenant at a time, and its answer, good or bad, is reused for `cacheMs`. A failure is reused too: a Sent that is
  // slow or down is not asked again by every call that arrives in the next seconds.
  const reads = new Map<string, { promise: Promise<boolean>; doneAt: number | null }>();

  async function read(tenant: TenantRow): Promise<boolean> {
    if (!tenant.profileId || !tenant.number) return false;
    try {
      const fetchedAt = new Date(now());
      const records = await withDeadline(sent.forProfile(tenant.profileId).listCalls({ number: tenant.number, limit: listLimit, timeoutMs }), timeoutMs);
      // Only the calls this app holds as live are written. What Sent lists beyond them is the business of Reconcile calls.
      const held = new Set<string>();
      for (const status of ['initiated', 'answered'] as const) for (const call of await store.listCalls(tenant.id, { limit: 500, status })) held.add(call.id);
      await settleFromSent(store, tenant, records, { limit: listLimit, fetchedAt, now: new Date(now()), lagSeconds, only: (record) => held.has(record.id) });
      return true;
    } catch {
      return false;
    }
  }

  return {
    refresh(tenant) {
      // The read and the settling go on in the background if they overrun, and what they finish is still true. The caller waits no longer
      // than the budget, then decides with the count it has.
      return withDeadline(shared(tenant), timeoutMs + LIMIT_SETTLE_TIMEOUT_MS).catch(() => false);
    },
  };

  function shared(tenant: TenantRow): Promise<boolean> {
    const known = reads.get(tenant.id);
    if (known && (known.doneAt === null || now() - known.doneAt < cacheMs)) return known.promise;
    if (reads.size > 1000) for (const [id, entry] of reads) if (entry.doneAt !== null && now() - entry.doneAt >= cacheMs) reads.delete(id);
    const entry: { promise: Promise<boolean>; doneAt: number | null } = { promise: Promise.resolve(false), doneAt: null };
    entry.promise = read(tenant).then((worked) => {
      entry.doneAt = now();
      return worked;
    });
    reads.set(tenant.id, entry);
    return entry.promise;
  }
}
