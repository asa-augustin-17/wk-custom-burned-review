// Review-history storage (spec §11.2): real object stores with indexes, via `idb`.
// The simple cached WaniKani data stays in idb-keyval (db.ts).
import { deleteDB, openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  applyEvent,
  applySession,
  mapToStats,
  rebuildStats,
  withHistoryDefaults,
  type GradedOutcome,
  type ReviewEvent,
  type SessionRecord,
} from '../logic/history';
import { emptyStats, type ItemStats, type StatsMap } from '../logic/scheduler';

const DB_NAME = 'wkb-history';

interface HistoryDB extends DBSchema {
  sessions: { key: string; value: SessionRecord; indexes: { byStartedAt: string } };
  reviewEvents: {
    key: string;
    value: ReviewEvent;
    indexes: { bySubject: number; bySession: string; byAnsweredAt: string };
  };
  stats: { key: number; value: ItemStats };
  /** 'baseline' (pre-history StatsMap) and 'migratedAt' (ISO string). */
  meta: { key: string; value: unknown };
}

let dbPromise: Promise<IDBPDatabase<HistoryDB>> | null = null;

function db(): Promise<IDBPDatabase<HistoryDB>> {
  dbPromise ??= openDB<HistoryDB>(DB_NAME, 1, {
    upgrade(d, _old, _new, tx) {
      const sessions = d.createObjectStore('sessions', { keyPath: 'id' });
      sessions.createIndex('byStartedAt', 'startedAt');
      const events = d.createObjectStore('reviewEvents', { keyPath: 'id' });
      events.createIndex('bySubject', 'subjectId');
      events.createIndex('bySession', 'sessionId');
      events.createIndex('byAnsweredAt', 'answeredAt');
      d.createObjectStore('stats', { keyPath: 'subjectId' });
      d.createObjectStore('meta');
      void tx.objectStore('meta').put(new Date().toISOString(), 'migratedAt');
    },
  });
  return dbPromise;
}

// ---------- stats ----------

export async function loadStats(): Promise<StatsMap> {
  const all = await (await db()).getAll('stats');
  return Object.fromEntries(all.map((s) => [s.subjectId, s]));
}

async function replaceStats(stats: StatsMap): Promise<void> {
  const tx = (await db()).transaction('stats', 'readwrite');
  await tx.store.clear();
  await Promise.all(Object.values(stats).map((s) => tx.store.put(s)));
  await tx.done;
}

export async function getBaseline(): Promise<StatsMap> {
  return ((await (await db()).get('meta', 'baseline')) as StatsMap | undefined) ?? {};
}

export async function getMigratedAt(): Promise<string | null> {
  return ((await (await db()).get('meta', 'migratedAt')) as string | undefined) ?? null;
}

/**
 * One-time move of pre-history stats (from idb-keyval) into this database. They become both the live
 * stats and the baseline that rebuildStats starts from, since history before now can't be reconstructed.
 */
export async function importLegacyStats(legacy: StatsMap): Promise<void> {
  const baseline = Object.fromEntries(Object.values(legacy).map((s) => [s.subjectId, withHistoryDefaults(s)]));
  const d = await db();
  const tx = d.transaction(['stats', 'meta'], 'readwrite');
  await Promise.all(Object.values(baseline).map((s) => tx.objectStore('stats').put(s)));
  await tx.objectStore('meta').put(baseline, 'baseline');
  await tx.objectStore('meta').put(new Date().toISOString(), 'migratedAt');
  await tx.done;
}

// ---------- sessions and answers ----------

export async function startSessionRecord(rec: SessionRecord): Promise<void> {
  await (await db()).put('sessions', rec);
}

/** Writes an answer and moves the item's lastReviewedAt in the same transaction (§11.3 step 2). */
export async function recordAnswer(e: ReviewEvent): Promise<ItemStats> {
  const tx = (await db()).transaction(['reviewEvents', 'stats'], 'readwrite');
  await tx.objectStore('reviewEvents').put(e);
  const stats = tx.objectStore('stats');
  const next = applyEvent((await stats.get(e.subjectId)) ?? emptyStats(e.subjectId), e);
  await stats.put(next);
  await tx.done;
  return next;
}

/** Backspace-retry: the one allowed in-place change to an event. */
export async function markRetried(eventId: string): Promise<void> {
  const tx = (await db()).transaction('reviewEvents', 'readwrite');
  const e = await tx.store.get(eventId);
  if (e && e.outcome !== 'retried') await tx.store.put({ ...e, outcome: 'retried', retriedOutcome: e.outcome as GradedOutcome });
  await tx.done;
}

/** Completes a session and applies the §6 streak rules to its items in one transaction. Returns the new stats. */
export async function completeSessionRecord(
  id: string,
  result: Pick<SessionRecord, 'passedIds' | 'failedIds' | 'promptsAnswered' | 'firstTryCorrect'>,
  endedAt: string,
): Promise<StatsMap> {
  const tx = (await db()).transaction(['sessions', 'stats'], 'readwrite');
  const rec = await tx.objectStore('sessions').get(id);
  if (!rec) throw new Error('Session not found.');
  const done: SessionRecord = { ...rec, ...result, status: 'completed', endedAt };
  await tx.objectStore('sessions').put(done);
  const stats = tx.objectStore('stats');
  const ids = [...done.passedIds, ...done.failedIds];
  const current: StatsMap = {};
  for (const sid of ids) current[sid] = (await stats.get(sid)) ?? emptyStats(sid);
  const next = applySession(current, done);
  for (const sid of ids) await stats.put(next[sid]!);
  await tx.done;
  return next;
}

export async function abandonSession(id: string, endedAt: string): Promise<void> {
  const tx = (await db()).transaction('sessions', 'readwrite');
  const rec = await tx.store.get(id);
  if (rec && rec.status === 'in_progress') await tx.store.put({ ...rec, status: 'abandoned', endedAt });
  await tx.done;
}

export async function listSessions(): Promise<SessionRecord[]> {
  return (await db()).getAllFromIndex('sessions', 'byStartedAt');
}

export async function eventsForSession(sessionId: string): Promise<ReviewEvent[]> {
  return sortEvents(await (await db()).getAllFromIndex('reviewEvents', 'bySession', sessionId));
}

export async function eventsForSubject(subjectId: number): Promise<ReviewEvent[]> {
  return sortEvents(await (await db()).getAllFromIndex('reviewEvents', 'bySubject', subjectId));
}

export async function allEvents(): Promise<ReviewEvent[]> {
  return (await db()).getAllFromIndex('reviewEvents', 'byAnsweredAt');
}

const sortEvents = (es: ReviewEvent[]) => es.sort((a, b) => a.answeredAt.localeCompare(b.answeredAt));

/** Time of each session's latest answer, for the abandoned-session sweep. */
export async function lastEventTimes(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const e of await allEvents()) out.set(e.sessionId, e.answeredAt);
  return out;
}

// ---------- rebuild, import, export ----------

/** Recomputes the stats cache from the full log (§11.2). Returns the rebuilt stats. */
export async function rebuildAndSave(): Promise<StatsMap> {
  const [events, sessions, baseline] = await Promise.all([allEvents(), listSessions(), getBaseline()]);
  const stats = mapToStats(rebuildStats(events, sessions, baseline));
  await replaceStats(stats);
  return stats;
}

export async function exportAll() {
  const [stats, sessions, reviewEvents, baseline] = await Promise.all([loadStats(), listSessions(), allEvents(), getBaseline()]);
  return { stats, sessions, reviewEvents, baseline };
}

/** Replaces the history with a merged one (from an import), then rebuilds stats. */
export async function saveMergedHistory(sessions: SessionRecord[], events: ReviewEvent[], baseline: StatsMap): Promise<StatsMap> {
  const tx = (await db()).transaction(['sessions', 'reviewEvents', 'meta'], 'readwrite');
  await Promise.all([
    ...sessions.map((s) => tx.objectStore('sessions').put(s)),
    ...events.map((e) => tx.objectStore('reviewEvents').put(e)),
    tx.objectStore('meta').put(baseline, 'baseline'),
  ]);
  await tx.done;
  return rebuildAndSave();
}

export async function clearHistory(): Promise<void> {
  if (dbPromise) (await dbPromise).close();
  dbPromise = null;
  await deleteDB(DB_NAME);
}
