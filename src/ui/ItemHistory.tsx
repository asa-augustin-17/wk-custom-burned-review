import { useEffect, useState } from 'react';
import { commonMistakes, type ReviewEvent, type SessionRecord } from '../logic/history';
import type { ItemStats } from '../logic/scheduler';
import { formatAbsolute } from '../logic/time';
import { eventsForSubject, getBaseline, getMigratedAt } from '../store/history';
import { ResultDots } from './ResultDots';

export const OUTCOME_LABEL: Record<ReviewEvent['outcome'], string> = {
  correct: '✓',
  close: '≈',
  incorrect: '✗',
  retried: 'retried',
};

/** Item history (spec §11.4): result dots, every session with its answers, and common mistakes. */
export function ItemHistory({ subjectId, stats, sessions }: { subjectId: number; stats: ItemStats; sessions: SessionRecord[] }) {
  const [events, setEvents] = useState<ReviewEvent[] | null>(null);
  const [preHistory, setPreHistory] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [evs, baseline, migratedAt] = await Promise.all([eventsForSubject(subjectId), getBaseline(), getMigratedAt()]);
      if (cancelled) return;
      setEvents(evs);
      setPreHistory((baseline[subjectId]?.timesReviewed ?? 0) > 0 && migratedAt ? migratedAt : null);
    })();
    return () => {
      cancelled = true;
    };
  }, [subjectId, stats.lastReviewedAt]);

  if (!events) return null;
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const sessionIds = [...new Set(events.map((e) => e.sessionId))].sort((a, b) =>
    (byId.get(b)?.startedAt ?? '').localeCompare(byId.get(a)?.startedAt ?? ''),
  );
  const mistakes = commonMistakes(events);

  const resultOf = (s: SessionRecord | undefined) => {
    if (!s) return { label: 'Unknown', cls: 'muted' };
    if (s.status === 'abandoned') return { label: 'Abandoned', cls: 'muted' };
    if (s.status === 'in_progress') return { label: 'In progress', cls: 'muted' };
    if (s.passedIds.includes(subjectId)) return { label: 'Pass', cls: 'ok' };
    if (s.failedIds.includes(subjectId)) return { label: 'Fail', cls: 'error' };
    return { label: 'Not finished', cls: 'muted' };
  };

  return (
    <section className="card item-history">
      <div className="row spread">
        <h2 className="section-title">History</h2>
        <ResultDots results={stats.recentResults} />
      </div>

      {mistakes.length > 0 && (
        <p className="common-mistakes">
          <span className="muted small">Common mistakes: </span>
          {mistakes.map((m, i) => (
            <span key={m.promptType + m.input}>
              {i > 0 && ', '}
              <span lang={m.promptType === 'reading' ? 'ja' : undefined}>{m.input}</span> ×{m.count}
            </span>
          ))}
        </p>
      )}

      {sessionIds.length === 0 ? (
        <p className="muted">No answers recorded yet.</p>
      ) : (
        <div className="table-wrap">
          <table className="history-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Result</th>
                <th>Answers</th>
              </tr>
            </thead>
            <tbody>
              {sessionIds.map((sid) => {
                const s = byId.get(sid);
                const r = resultOf(s);
                const answers = events.filter((e) => e.sessionId === sid);
                return (
                  <tr key={sid}>
                    <td className="small">{formatAbsolute(s?.startedAt ?? answers[0]!.answeredAt)}</td>
                    <td className={r.cls}>{r.label}</td>
                    <td>
                      <AnswerList answers={answers} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {preHistory && <p className="muted small">History before {new Date(preHistory).toLocaleDateString()} wasn’t recorded.</p>}
    </section>
  );
}

/** Answers in order: prompt type, what was typed, outcome. Wrong answers stand out. */
export function AnswerList({ answers }: { answers: ReviewEvent[] }) {
  return (
    <ul className="answer-list">
      {answers.map((e) => (
        <li key={e.id} className={`answer ${e.outcome}`}>
          <span className="muted small">{e.promptType === 'reading' ? 'Reading' : 'Meaning'}</span>{' '}
          <span lang={e.promptType === 'reading' ? 'ja' : undefined}>{e.input || '—'}</span>{' '}
          <span className="outcome">{OUTCOME_LABEL[e.outcome]}</span>
        </li>
      ))}
    </ul>
  );
}
