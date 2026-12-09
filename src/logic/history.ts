// Review history (spec §11). Pure: no storage, no clock unless passed in.
import type { PromptKind } from './answers';
import {
  applyOutcome,
  emptyStats,
  shuffle,
  type ItemStats,
  type Prompt,
  type SessionItem,
  type SessionState,
  type StatsMap,
} from './scheduler';

// ---------- records ----------

export type GradedOutcome = 'correct' | 'close' | 'incorrect';
/** 'retried' marks an answer wiped with Backspace; it is the only in-place change to an event. */
export type EventOutcome = GradedOutcome | 'retried';

export interface ReviewEvent {
  id: string;
  sessionId: string;
  subjectId: number;
  promptType: PromptKind;
  /** ISO 8601, UTC. */
  answeredAt: string;
  /** What was typed, after kana conversion. */
  input: string;
  outcome: EventOutcome;
  /** For a retried event, what it was graded before the retry. */
  retriedOutcome?: GradedOutcome;
  /** 1 = first time this prompt was shown in the session. */
  attempt: number;
}

export type SessionStatus = 'in_progress' | 'completed' | 'abandoned';

export interface SessionRecord {
  id: string;
  startedAt: string;
  /** Null while in progress. */
  endedAt: string | null;
  status: SessionStatus;
  subjectIds: number[];
  passedIds: number[];
  failedIds: number[];
  promptsAnswered: number;
  /** Prompts correct on their first attempt. */
  firstTryCorrect: number;
  settingsSnapshot: { sessionSize: number; graduationThreshold: number };
}

export const isCounted = (e: ReviewEvent) => e.outcome !== 'retried';
export const isCorrectOutcome = (o: EventOutcome) => o === 'correct' || o === 'close';

// ---------- days ----------

/** YYYY-MM-DD for an instant, in the given IANA time zone (default: the device's). */
export function dayKey(iso: string, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(
    new Date(iso),
  );
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Counted answers per local day. */
export function answersByDay(events: ReviewEvent[], timeZone?: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of events) {
    if (!isCounted(e)) continue;
    const k = dayKey(e.answeredAt, timeZone);
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

// ---------- stats ----------

/** Fills the §11 fields for stats that predate them (migration, v1 imports). */
export function withHistoryDefaults(s: Partial<ItemStats> & Pick<ItemStats, 'subjectId'>): ItemStats {
  const base = { ...emptyStats(s.subjectId), ...s };
  const derived = s.sessionsCompleted === undefined;
  return {
    ...base,
    // Before §11, timesReviewed/timesCorrect already counted sessions, so they seed the session counters.
    sessionsCompleted: derived ? base.timesReviewed : base.sessionsCompleted,
    sessionsPassed: derived ? base.timesCorrect : base.sessionsPassed,
    lastResult: s.lastResult !== undefined ? s.lastResult : base.timesReviewed === 0 ? null : base.streak > 0 ? 'pass' : 'fail',
    recentResults: [...(s.recentResults ?? [])],
    firstReviewedAt: s.firstReviewedAt ?? null,
  };
}

const later = (a: string | null, b: string) => (!a || b > a ? b : a);
const earlier = (a: string | null, b: string) => (!a || b < a ? b : a);

/** One submitted answer: the item was seen, so lastReviewedAt moves. Streaks don't change here. */
export function applyEvent(prev: ItemStats, e: ReviewEvent): ItemStats {
  return {
    ...prev,
    lastReviewedAt: later(prev.lastReviewedAt, e.answeredAt),
    firstReviewedAt: earlier(prev.firstReviewedAt, e.answeredAt),
  };
}

/** One item's result in a completed session: the §6 streak rules plus session counters. */
export function applyCompletion(prev: ItemStats, passed: boolean, endedAt: string, timeZone?: string): ItemStats {
  const next = applyOutcome(prev, passed, new Date(endedAt), dayKey(endedAt, timeZone));
  const result: 'pass' | 'fail' = passed ? 'pass' : 'fail';
  return {
    ...next,
    // lastReviewedAt means "last answer", which the session's events already set.
    lastReviewedAt: prev.lastReviewedAt ?? endedAt,
    firstReviewedAt: prev.firstReviewedAt ?? endedAt,
    lastResult: result,
    sessionsCompleted: prev.sessionsCompleted + 1,
    sessionsPassed: prev.sessionsPassed + (passed ? 1 : 0),
    recentResults: [...prev.recentResults, result].slice(-10),
  };
}

/** Applies a completed session to every item in its pass and fail lists. */
export function applySession(stats: StatsMap, session: SessionRecord, timeZone?: string): StatsMap {
  if (session.status !== 'completed' || !session.endedAt) return stats;
  const out = { ...stats };
  const endedAt = session.endedAt;
  for (const id of session.passedIds) out[id] = applyCompletion(out[id] ?? emptyStats(id), true, endedAt, timeZone);
  for (const id of session.failedIds) out[id] = applyCompletion(out[id] ?? emptyStats(id), false, endedAt, timeZone);
  return out;
}

/**
 * The source of truth for stats: start from the pre-history baseline, then replay every answer and every
 * completed session in time order. Live updates use the same applyEvent/applySession, so they match this.
 */
export function rebuildStats(
  events: ReviewEvent[],
  sessions: SessionRecord[],
  baseline: StatsMap = {},
  timeZone?: string,
): Map<number, ItemStats> {
  let stats: StatsMap = {};
  for (const s of Object.values(baseline)) stats[s.subjectId] = withHistoryDefaults(s);

  type Step = { at: string; order: number; run: () => void };
  const steps: Step[] = [
    ...events.map((e) => ({
      at: e.answeredAt,
      order: 0,
      run: () => {
        stats[e.subjectId] = applyEvent(stats[e.subjectId] ?? emptyStats(e.subjectId), e);
      },
    })),
    ...sessions
      .filter((s) => s.status === 'completed' && s.endedAt)
      .map((s) => ({
        at: s.endedAt!,
        order: 1, // a session completes after its own last answer
        run: () => {
          stats = applySession(stats, s, timeZone);
        },
      })),
  ];
  steps.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.order - b.order));
  for (const step of steps) step.run();
  return new Map(Object.values(stats).map((s) => [s.subjectId, s]));
}

export const mapToStats = (m: Map<number, ItemStats>): StatsMap => Object.fromEntries(m);

// ---------- per-item and per-session views ----------

export interface Mistake {
  promptType: PromptKind;
  input: string;
  count: number;
}

/** Wrong answers given 2 or more times, most frequent first. */
export function commonMistakes(events: ReviewEvent[], minCount = 2): Mistake[] {
  const counts = new Map<string, Mistake>();
  for (const e of events) {
    if (e.outcome !== 'incorrect') continue;
    const input = e.input.trim().toLowerCase();
    if (!input) continue;
    const key = `${e.promptType}\u0000${input}`;
    const m = counts.get(key) ?? { promptType: e.promptType, input, count: 0 };
    m.count++;
    counts.set(key, m);
  }
  return [...counts.values()].filter((m) => m.count >= minCount).sort((a, b) => b.count - a.count || a.input.localeCompare(b.input));
}

/** First-try accuracy for a session's events: correct first attempts over all first attempts. */
export function firstTryAccuracy(events: ReviewEvent[]): number | null {
  const { correct, total } = firstTryCounts(events);
  return total ? correct / total : null;
}

/** First attempts, and how many were correct. Retried answers don't count. */
export function firstTryCounts(events: ReviewEvent[]): { correct: number; total: number } {
  const first = events.filter((e) => isCounted(e) && e.attempt === 1);
  return { correct: first.filter((e) => isCorrectOutcome(e.outcome)).length, total: first.length };
}

/** Per local day: first-try counts and how many sessions they came from. */
export function firstTryByDay(
  sessions: SessionRecord[],
  eventsOf: (sessionId: string) => ReviewEvent[],
  timeZone?: string,
): Map<string, { correct: number; total: number; sessions: number }> {
  const out = new Map<string, { correct: number; total: number; sessions: number }>();
  for (const s of sessions) {
    const { correct, total } = firstTryCounts(eventsOf(s.id));
    if (!total) continue;
    const day = dayKey(s.startedAt, timeZone);
    const cur = out.get(day) ?? { correct: 0, total: 0, sessions: 0 };
    out.set(day, { correct: cur.correct + correct, total: cur.total + total, sessions: cur.sessions + 1 });
  }
  return out;
}

/** Rolling mean over the previous `window` values (fewer at the start). */
export function rollingAverage(values: number[], window = 5): number[] {
  return values.map((_, i) => {
    const slice = values.slice(Math.max(0, i - window + 1), i + 1);
    return slice.reduce((a, b) => a + b, 0) / slice.length;
  });
}

// ---------- session lifecycle ----------

export const ABANDON_AFTER_MS = 2 * 60 * 60 * 1000;

export interface Sweep {
  /** In-progress sessions to mark abandoned, with the endedAt to record. */
  abandon: { id: string; endedAt: string }[];
  /** The newest in-progress session still fresh enough to resume, if any. */
  resumable: SessionRecord | null;
}

/** On app load: stale in-progress sessions are abandoned; a recent one can be resumed or discarded. */
export function sweepSessions(sessions: SessionRecord[], lastEventAt: Map<string, string>, now: Date): Sweep {
  const abandon: Sweep['abandon'] = [];
  const fresh: SessionRecord[] = [];
  for (const s of sessions) {
    if (s.status !== 'in_progress') continue;
    const lastActivity = lastEventAt.get(s.id) ?? s.startedAt;
    if (now.getTime() - Date.parse(lastActivity) > ABANDON_AFTER_MS) abandon.push({ id: s.id, endedAt: lastActivity });
    else fresh.push(s);
  }
  fresh.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  // Only one session can be resumed; older fresh ones are abandoned too.
  for (const s of fresh.slice(1)) abandon.push({ id: s.id, endedAt: lastEventAt.get(s.id) ?? s.startedAt });
  return { abandon, resumable: fresh[0] ?? null };
}

/** Pass/fail lists for a session from what was finished in it. */
export function sessionOutcome(finished: { subjectId: number; passed: boolean }[]) {
  return {
    passedIds: finished.filter((f) => f.passed).map((f) => f.subjectId),
    failedIds: finished.filter((f) => !f.passed).map((f) => f.subjectId),
  };
}

/** Rebuilds an in-progress quiz from its logged answers, so a session can be resumed. */
export function resumeState(items: SessionItem[], events: ReviewEvent[], rng: () => number = Math.random): SessionState {
  const counted = events.filter(isCounted).sort((a, b) => a.answeredAt.localeCompare(b.answeredAt));
  const missed: Record<number, boolean> = {};
  const doneKinds = new Map<number, Set<PromptKind>>();
  let answersCorrect = 0;
  let answersIncorrect = 0;
  for (const e of counted) {
    if (isCorrectOutcome(e.outcome)) {
      answersCorrect++;
      const set = doneKinds.get(e.subjectId) ?? new Set<PromptKind>();
      set.add(e.promptType);
      doneKinds.set(e.subjectId, set);
    } else {
      answersIncorrect++;
      missed[e.subjectId] = true;
    }
  }
  const queue: Prompt[] = [];
  const pending: Record<number, number> = {};
  const finished: SessionState['finished'] = [];
  for (const it of items) {
    const kinds: PromptKind[] = it.hasReading ? ['reading', 'meaning'] : ['meaning'];
    const left = kinds.filter((k) => !doneKinds.get(it.subjectId)?.has(k));
    pending[it.subjectId] = left.length;
    if (left.length === 0) finished.push({ subjectId: it.subjectId, passed: !missed[it.subjectId] });
    for (const k of left) queue.push({ subjectId: it.subjectId, kind: k });
  }
  return { queue: shuffle(queue, rng), pending, missed, finished, answersCorrect, answersIncorrect };
}

/** Attempt number for the next answer to a prompt: 1 + counted answers already given to it. */
export function nextAttempt(events: ReviewEvent[], sessionId: string, subjectId: number, promptType: PromptKind): number {
  return (
    1 +
    events.filter((e) => e.sessionId === sessionId && e.subjectId === subjectId && e.promptType === promptType && isCounted(e)).length
  );
}

// ---------- import merge ----------

const STATUS_RANK: Record<SessionStatus, number> = { in_progress: 0, abandoned: 1, completed: 2 };

/** Merges two histories by id without duplicates. Completed beats abandoned beats in progress; retried beats graded. */
export function mergeHistory(
  a: { sessions: SessionRecord[]; reviewEvents: ReviewEvent[] },
  b: { sessions: SessionRecord[]; reviewEvents: ReviewEvent[] },
): { sessions: SessionRecord[]; reviewEvents: ReviewEvent[] } {
  const sessions = new Map(a.sessions.map((s) => [s.id, s]));
  for (const s of b.sessions) {
    const cur = sessions.get(s.id);
    if (!cur || STATUS_RANK[s.status] > STATUS_RANK[cur.status]) sessions.set(s.id, s);
  }
  const events = new Map(a.reviewEvents.map((e) => [e.id, e]));
  for (const e of b.reviewEvents) {
    const cur = events.get(e.id);
    if (!cur || (e.outcome === 'retried' && cur.outcome !== 'retried')) events.set(e.id, e);
  }
  return { sessions: [...sessions.values()], reviewEvents: [...events.values()] };
}
