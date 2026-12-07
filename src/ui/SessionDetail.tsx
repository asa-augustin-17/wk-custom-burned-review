import { useEffect, useState } from 'react';
import { firstTryAccuracy, type ReviewEvent, type SessionRecord } from '../logic/history';
import { primaryMeaning } from '../logic/subject';
import { formatAbsolute, formatDuration } from '../logic/time';
import type { SubjectMap } from '../store/db';
import { eventsForSession } from '../store/history';
import { AnswerList } from './ItemHistory';

interface Props {
  session: SessionRecord | undefined;
  subjects: SubjectMap;
  onOpenItem: (id: number) => void;
  onBack: () => void;
}

/** One session: each item with its result and all its answers in order (spec §11.4). */
export function SessionDetail({ session, subjects, onOpenItem, onBack }: Props) {
  const [events, setEvents] = useState<ReviewEvent[]>([]);

  useEffect(() => {
    if (session) void eventsForSession(session.id).then(setEvents);
  }, [session]);

  if (!session) {
    return (
      <section className="card">
        <p className="muted">Session not found.</p>
        <button onClick={onBack}>← Back to history</button>
      </section>
    );
  }

  const acc = firstTryAccuracy(events);
  const result = (id: number) =>
    session.passedIds.includes(id)
      ? { label: 'Pass', cls: 'ok' }
      : session.failedIds.includes(id)
        ? { label: 'Fail', cls: 'error' }
        : { label: 'Not finished', cls: 'muted' };

  return (
    <div className="session-detail">
      <button className="back" onClick={onBack}>
        ← Back to history
      </button>
      <section className="card">
        <h2>Session {formatAbsolute(session.startedAt)}</h2>
        <p className="muted small">
          {session.status === 'completed' ? 'Completed' : session.status === 'abandoned' ? 'Abandoned' : 'In progress'}
          {session.endedAt && ` · ${formatDuration(Date.parse(session.endedAt) - Date.parse(session.startedAt))}`} ·{' '}
          {session.subjectIds.length} items · {session.passedIds.length} passed
          {acc !== null && ` · ${Math.round(acc * 100)}% first try`}
        </p>
        <div className="table-wrap">
          <table className="history-table">
            <tbody>
              {session.subjectIds.map((id) => {
                const s = subjects[id];
                const r = result(id);
                return (
                  <tr key={id}>
                    <td>
                      <button className="item-link" onClick={() => onOpenItem(id)}>
                        {s ? (
                          <>
                            <span className={`chip ${s.type}`} lang="ja">
                              {s.data.characters ?? s.data.slug}
                            </span>{' '}
                            {primaryMeaning(s.data)}
                          </>
                        ) : (
                          `Subject ${id}`
                        )}
                      </button>
                    </td>
                    <td className={r.cls}>{r.label}</td>
                    <td>
                      <AnswerList answers={events.filter((e) => e.subjectId === id)} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
