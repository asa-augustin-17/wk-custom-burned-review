import { describe, expect, it } from 'vitest';
import {
  answersByDay,
  applyEvent,
  applySession,
  commonMistakes,
  dayKey,
  firstTryAccuracy,
  firstTryByDay,
  mapToStats,
  mergeHistory,
  nextAttempt,
  rebuildStats,
  resumeState,
  rollingAverage,
  sessionOutcome,
  sweepSessions,
  withHistoryDefaults,
  type ReviewEvent,
  type SessionRecord,
} from './history';
import { emptyStats, isSessionDone, type StatsMap } from './scheduler';
import { buildExport, parseExport } from './statsio';

const TZ = 'America/New_York';

let n = 0;
const ev = (p: Partial<ReviewEvent> & Pick<ReviewEvent, 'sessionId' | 'subjectId' | 'answeredAt'>): ReviewEvent => ({
  id: `e${++n}`,
  promptType: 'meaning',
  input: 'x',
  outcome: 'correct',
  attempt: 1,
  ...p,
});

const session = (p: Partial<SessionRecord> & Pick<SessionRecord, 'id' | 'startedAt'>): SessionRecord => ({
  endedAt: null,
  status: 'in_progress',
  subjectIds: [],
  passedIds: [],
  failedIds: [],
  promptsAnswered: 0,
  firstTryCorrect: 0,
  settingsSnapshot: { sessionSize: 20, graduationThreshold: 5 },
  ...p,
});

/** A completed one-item session on a given UTC instant. */
function completedSession(id: string, subjectId: number, endedAt: string, passed: boolean): [SessionRecord, ReviewEvent[]] {
  const events = [
    ev({ sessionId: id, subjectId, answeredAt: endedAt.replace(/:00\.000Z$/, ':00.000Z'), outcome: passed ? 'correct' : 'incorrect' }),
    ...(passed ? [] : [ev({ sessionId: id, subjectId, answeredAt: endedAt, outcome: 'correct', attempt: 2 })]),
  ];
  return [
    session({ id, startedAt: events[0]!.answeredAt, endedAt, status: 'completed', subjectIds: [subjectId], ...sessionOutcome([{ subjectId, passed }]) }),
    events,
  ];
}

describe('dayKey / answersByDay', () => {
  it('groups by local day in the given time zone', () => {
    // 02:30 UTC on Jan 10 is still Jan 9 in New York.
    expect(dayKey('2025-01-10T02:30:00.000Z', TZ)).toBe('2025-01-09');
    expect(dayKey('2025-01-10T02:30:00.000Z', 'UTC')).toBe('2025-01-10');
  });

  it('handles a DST change (New York falls back on 2025-11-02)', () => {
    // Before the change midnight is 04:00Z; after it, 05:00Z.
    expect(dayKey('2025-11-02T03:59:00.000Z', TZ)).toBe('2025-11-01');
    expect(dayKey('2025-11-02T04:30:00.000Z', TZ)).toBe('2025-11-02'); // 00:30 EDT
    expect(dayKey('2025-11-03T04:30:00.000Z', TZ)).toBe('2025-11-02'); // 23:30 EST
    expect(dayKey('2025-11-03T05:00:00.000Z', TZ)).toBe('2025-11-03');
    const days = answersByDay(
      [
        ev({ sessionId: 's', subjectId: 1, answeredAt: '2025-11-02T04:30:00.000Z' }),
        ev({ sessionId: 's', subjectId: 1, answeredAt: '2025-11-03T04:30:00.000Z' }),
        ev({ sessionId: 's', subjectId: 1, answeredAt: '2025-11-03T04:40:00.000Z', outcome: 'retried' }),
      ],
      TZ,
    );
    expect([...days.entries()]).toEqual([['2025-11-02', 2]]);
  });
});

describe('rebuildStats', () => {
  it('applies streaks only for completed sessions; abandoned ones just move lastReviewedAt', () => {
    const [s1, e1] = completedSession('s1', 7, '2025-03-01T15:00:00.000Z', true);
    const abandoned = session({ id: 's2', startedAt: '2025-03-02T15:00:00.000Z', status: 'abandoned', endedAt: '2025-03-02T15:05:00.000Z', subjectIds: [7] });
    const e2 = [ev({ sessionId: 's2', subjectId: 7, answeredAt: '2025-03-02T15:05:00.000Z' })];
    const st = rebuildStats([...e1, ...e2], [s1, abandoned], {}, TZ).get(7)!;
    expect(st).toMatchObject({
      streak: 1,
      sessionsCompleted: 1,
      sessionsPassed: 1,
      lastResult: 'pass',
      recentResults: ['pass'],
      lastReviewedAt: '2025-03-02T15:05:00.000Z',
      firstReviewedAt: '2025-03-01T15:00:00.000Z',
    });
  });

  it('counts a session with any miss as a fail and resets the streak', () => {
    const [a, ea] = completedSession('a', 1, '2025-03-01T15:00:00.000Z', true);
    const [b, eb] = completedSession('b', 1, '2025-03-02T15:00:00.000Z', true);
    const [c, ec] = completedSession('c', 1, '2025-03-03T15:00:00.000Z', false);
    const st = rebuildStats([...ea, ...eb, ...ec], [a, b, c], {}, TZ).get(1)!;
    expect(st).toMatchObject({ streak: 0, sessionsCompleted: 3, sessionsPassed: 2, lastResult: 'fail', recentResults: ['pass', 'pass', 'fail'] });
  });

  it('applies the same-day streak rule in local time', () => {
    // Both end on Mar 1 in New York (the second is 01:00Z on Mar 2 = 20:00 Mar 1 EST).
    const [a, ea] = completedSession('a', 1, '2025-03-01T15:00:00.000Z', true);
    const [b, eb] = completedSession('b', 1, '2025-03-02T01:00:00.000Z', true);
    expect(rebuildStats([...ea, ...eb], [a, b], {}, TZ).get(1)!.streak).toBe(1);
    expect(rebuildStats([...ea, ...eb], [a, b], {}, 'UTC').get(1)!.streak).toBe(2);
  });

  it('ignores retried answers for pass/fail but still counts them as seen', () => {
    const events = [
      ev({ sessionId: 's', subjectId: 3, answeredAt: '2025-03-01T15:00:00.000Z', outcome: 'retried', retriedOutcome: 'incorrect' }),
      ev({ sessionId: 's', subjectId: 3, answeredAt: '2025-03-01T15:00:10.000Z', outcome: 'correct' }),
    ];
    const s = session({ id: 's', startedAt: '2025-03-01T14:59:00.000Z', endedAt: '2025-03-01T15:01:00.000Z', status: 'completed', subjectIds: [3], passedIds: [3] });
    expect(rebuildStats(events, [s], {}, TZ).get(3)).toMatchObject({ streak: 1, lastResult: 'pass', lastReviewedAt: '2025-03-01T15:00:10.000Z' });
    expect(firstTryAccuracy(events)).toBe(1);
  });

  it('starts from the pre-history baseline without wiping it', () => {
    // Stats saved before §11 don't have the history fields at all.
    const legacy = (subjectId: number, timesReviewed: number, timesCorrect: number, streak: number, day: string) =>
      ({ subjectId, timesReviewed, timesCorrect, timesIncorrect: timesReviewed - timesCorrect, streak, lastReviewedAt: `${day}T10:00:00.000Z`, lastStreakDay: day }) as unknown as StatsMap[number];
    const baseline: StatsMap = { 9: legacy(9, 4, 3, 3, '2025-01-05'), 10: legacy(10, 2, 2, 2, '2025-01-04') };
    const [s, e] = completedSession('s', 9, '2025-03-01T15:00:00.000Z', true);
    const out = rebuildStats(e, [s], baseline, TZ);
    expect(out.get(9)).toMatchObject({ streak: 4, timesReviewed: 5, sessionsCompleted: 5, sessionsPassed: 4, lastResult: 'pass' });
    // An item with no events keeps its baseline values, with derived session counters.
    expect(out.get(10)).toMatchObject({ streak: 2, timesReviewed: 2, sessionsCompleted: 2, sessionsPassed: 2, lastResult: 'pass', lastReviewedAt: '2025-01-04T10:00:00.000Z' });
  });

  it('matches the incremental updates the app makes live', () => {
    const baseline: StatsMap = { 1: withHistoryDefaults({ ...emptyStats(1), timesReviewed: 1, timesCorrect: 1, streak: 1, lastReviewedAt: '2025-01-01T10:00:00.000Z', lastStreakDay: '2025-01-01' }) };
    const all: [SessionRecord, ReviewEvent[]][] = [
      completedSession('a', 1, '2025-03-01T15:00:00.000Z', true),
      completedSession('b', 2, '2025-03-01T16:00:00.000Z', false),
      completedSession('c', 1, '2025-03-02T15:00:00.000Z', true),
      completedSession('d', 2, '2025-03-03T15:00:00.000Z', true),
    ];
    // Live: apply each answer as it happens, then each session as it completes.
    let live: StatsMap = { ...baseline };
    for (const [s, events] of all) {
      for (const e of events) live[e.subjectId] = applyEvent(live[e.subjectId] ?? emptyStats(e.subjectId), e);
      live = applySession(live, s, TZ);
    }
    const rebuilt = mapToStats(rebuildStats(all.flatMap(([, e]) => e), all.map(([s]) => s), baseline, TZ));
    expect(rebuilt).toEqual(live);
  });
});

describe('commonMistakes', () => {
  it('lists wrong answers given 2+ times, most frequent first', () => {
    const e = (input: string, outcome: ReviewEvent['outcome'] = 'incorrect', promptType: ReviewEvent['promptType'] = 'reading') =>
      ev({ sessionId: 's', subjectId: 1, answeredAt: '2025-03-01T00:00:00.000Z', input, outcome, promptType });
    const events = [e('せい'), e('せい'), e('せい'), e('しょう'), e('しょう'), e('ひ'), e('せい', 'correct'), e('せい', 'retried'), e('Lif', 'incorrect', 'meaning')];
    expect(commonMistakes(events)).toEqual([
      { promptType: 'reading', input: 'せい', count: 3 },
      { promptType: 'reading', input: 'しょう', count: 2 },
    ]);
  });
});

describe('sessions', () => {
  const now = new Date('2025-03-01T12:00:00.000Z');

  it('abandons stale in-progress sessions and offers the newest fresh one to resume', () => {
    const old = session({ id: 'old', startedAt: '2025-03-01T08:00:00.000Z' });
    const fresh = session({ id: 'fresh', startedAt: '2025-03-01T11:00:00.000Z' });
    const fresher = session({ id: 'fresher', startedAt: '2025-03-01T11:30:00.000Z' });
    const done = session({ id: 'done', startedAt: '2025-03-01T01:00:00.000Z', status: 'completed' });
    const last = new Map([['old', '2025-03-01T09:30:00.000Z']]);
    const sweep = sweepSessions([old, fresh, fresher, done], last, now);
    expect(sweep.resumable?.id).toBe('fresher');
    expect(sweep.abandon).toEqual([
      { id: 'old', endedAt: '2025-03-01T09:30:00.000Z' },
      { id: 'fresh', endedAt: '2025-03-01T11:00:00.000Z' },
    ]);
  });

  it('rebuilds an in-progress quiz from its answers', () => {
    const items = [
      { subjectId: 1, hasReading: true },
      { subjectId: 2, hasReading: true },
      { subjectId: 3, hasReading: false },
    ];
    const events = [
      ev({ sessionId: 's', subjectId: 1, promptType: 'reading', answeredAt: '2025-03-01T11:00:00.000Z' }),
      ev({ sessionId: 's', subjectId: 1, promptType: 'meaning', answeredAt: '2025-03-01T11:01:00.000Z' }),
      ev({ sessionId: 's', subjectId: 2, promptType: 'reading', answeredAt: '2025-03-01T11:02:00.000Z', outcome: 'incorrect' }),
      ev({ sessionId: 's', subjectId: 3, promptType: 'meaning', answeredAt: '2025-03-01T11:03:00.000Z', outcome: 'retried' }),
    ];
    const st = resumeState(items, events, () => 0);
    expect(st.finished).toEqual([{ subjectId: 1, passed: true }]);
    expect(st.missed).toEqual({ 2: true });
    expect(st.queue.map((p) => `${p.subjectId}${p.kind[0]}`).sort()).toEqual(['2m', '2r', '3m']);
    expect(st).toMatchObject({ answersCorrect: 2, answersIncorrect: 1 });
    expect(isSessionDone(st)).toBe(false);
  });

  it('numbers attempts per prompt, ignoring retried answers', () => {
    const events = [
      ev({ sessionId: 's', subjectId: 1, promptType: 'reading', answeredAt: 'a', outcome: 'incorrect' }),
      ev({ sessionId: 's', subjectId: 1, promptType: 'reading', answeredAt: 'b', outcome: 'retried' }),
      ev({ sessionId: 's', subjectId: 1, promptType: 'meaning', answeredAt: 'c' }),
    ];
    expect(nextAttempt(events, 's', 1, 'reading')).toBe(2);
    expect(nextAttempt(events, 's', 1, 'meaning')).toBe(2);
    expect(nextAttempt(events, 'other', 1, 'reading')).toBe(1);
  });

  it('computes rolling averages', () => {
    expect(rollingAverage([1, 0, 1, 1, 0, 1], 5).map((v) => Math.round(v * 100) / 100)).toEqual([1, 0.5, 0.67, 0.75, 0.6, 0.6]);
  });
});

describe('export / import round trips', () => {
  const [s1, e1] = completedSession('s1', 5, '2025-03-01T15:00:00.000Z', true);
  const baseline: StatsMap = { 8: withHistoryDefaults({ ...emptyStats(8), timesReviewed: 2, timesCorrect: 2, streak: 2, lastReviewedAt: '2025-01-01T00:00:00.000Z' }) };
  const stats = { ...baseline, ...mapToStats(rebuildStats(e1, [s1], baseline, TZ)) };

  it('round-trips a v2 export and merges into itself without duplicates', () => {
    const text = JSON.stringify(buildExport({ stats, sessions: [s1], reviewEvents: e1, baseline }, new Date('2025-03-02T00:00:00.000Z')));
    const parsed = parseExport(text);
    expect(parsed).toMatchObject({ ok: true, version: 2, skipped: 0 });
    if (!parsed.ok) return;
    const merged = mergeHistory({ sessions: [s1], reviewEvents: e1 }, parsed);
    expect(merged.sessions).toHaveLength(1);
    expect(merged.reviewEvents).toHaveLength(e1.length);
    expect(mapToStats(rebuildStats(merged.reviewEvents, merged.sessions, parsed.baseline, TZ))).toEqual(stats);
  });

  it('imports a v1 export as baseline stats', () => {
    const v1 = JSON.stringify({
      format: 'wanikani-burned-stats',
      version: 1,
      exportedAt: '2025-01-01T00:00:00.000Z',
      stats: { 8: { subjectId: 8, timesReviewed: 2, timesCorrect: 2, timesIncorrect: 0, streak: 2, lastReviewedAt: '2025-01-01T00:00:00.000Z', lastStreakDay: '2025-01-01' } },
    });
    const parsed = parseExport(v1);
    expect(parsed).toMatchObject({ ok: true, version: 1, sessions: [], reviewEvents: [] });
    if (!parsed.ok) return;
    expect(parsed.baseline[8]).toMatchObject({ streak: 2, sessionsCompleted: 2, sessionsPassed: 2, lastResult: 'pass', recentResults: [] });
    expect(rebuildStats([], [], parsed.baseline, TZ).get(8)).toMatchObject({ streak: 2 });
  });

  it('prefers completed sessions and retried events when merging', () => {
    const inProgress = { ...s1, status: 'in_progress' as const, endedAt: null };
    const retried = { ...e1[0]!, outcome: 'retried' as const, retriedOutcome: 'correct' as const };
    const merged = mergeHistory({ sessions: [inProgress], reviewEvents: [retried] }, { sessions: [s1], reviewEvents: e1 });
    expect(merged.sessions[0]!.status).toBe('completed');
    expect(merged.reviewEvents.find((e) => e.id === retried.id)!.outcome).toBe('retried');
  });
});

describe('firstTryByDay', () => {
  it('combines sessions on the same local day and skips retried answers', () => {
    const e = (sessionId: string, outcome: ReviewEvent['outcome'], attempt = 1) =>
      ev({ sessionId, subjectId: 1, answeredAt: '2025-03-01T15:00:00.000Z', outcome, attempt });
    const byId: Record<string, ReviewEvent[]> = {
      a: [e('a', 'correct'), e('a', 'incorrect'), e('a', 'correct', 2), e('a', 'retried')],
      b: [e('b', 'close'), e('b', 'correct')],
      c: [e('c', 'correct')],
    };
    const done = (id: string, startedAt: string) => session({ id, startedAt, endedAt: startedAt, status: 'completed' });
    const days = firstTryByDay(
      [done('a', '2025-03-01T15:00:00.000Z'), done('b', '2025-03-02T01:00:00.000Z'), done('c', '2025-03-02T15:00:00.000Z')],
      (id) => byId[id] ?? [],
      TZ,
    );
    // 01:00Z on Mar 2 is still Mar 1 in New York, so sessions a and b share a day.
    expect([...days.entries()]).toEqual([
      ['2025-03-01', { correct: 3, total: 4, sessions: 2 }],
      ['2025-03-02', { correct: 1, total: 1, sessions: 1 }],
    ]);
  });
});
