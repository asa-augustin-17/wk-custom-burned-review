import { useEffect, useMemo, useRef, useState } from 'react';
import {
  answersByDay,
  dayKey,
  firstTryAccuracy,
  firstTryByDay,
  firstTryCounts,
  rollingAverage,
  type ReviewEvent,
  type SessionRecord,
} from '../logic/history';
import { localDay } from '../logic/scheduler';
import { formatAbsolute, formatDuration } from '../logic/time';
import { allEvents } from '../store/history';

interface Props {
  sessions: SessionRecord[];
  onOpenSession: (id: string) => void;
}

/** History page (spec §11.4): review-day heatmap, session list, and first-try accuracy over time. */
export function HistoryPage({ sessions, onOpenSession }: Props) {
  const [events, setEvents] = useState<ReviewEvent[] | null>(null);
  const [day, setDay] = useState<string | null>(null);

  useEffect(() => {
    void allEvents().then(setEvents);
  }, [sessions]);

  const bySession = useMemo(() => {
    const m = new Map<string, ReviewEvent[]>();
    for (const e of events ?? []) m.set(e.sessionId, [...(m.get(e.sessionId) ?? []), e]);
    return m;
  }, [events]);

  if (!events) return null;
  const newestFirst = [...sessions].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const shown = day ? newestFirst.filter((s) => dayKey(s.startedAt) === day) : newestFirst;

  return (
    <div className="history-page">
      <section className="card">
        <h2>Review days</h2>
        {events.length === 0 ? (
          <p className="muted">No reviews recorded yet. Finish a review session and it shows up here.</p>
        ) : (
          <>
            <Heatmap counts={answersByDay(events)} selected={day} onSelect={(d) => setDay(d === day ? null : d)} />
            <p className="muted small">Click a day to see its sessions.</p>
          </>
        )}
      </section>

      <section className="card">
        <div className="row spread">
          <h2>Sessions</h2>
          {day && (
            <button className="filter-chip" onClick={() => setDay(null)} title="Show all days">
              {new Date(`${day}T12:00:00`).toLocaleDateString()} ✕
            </button>
          )}
        </div>
        {shown.length === 0 ? (
          <p className="muted">{day ? 'No sessions on this day.' : 'No sessions yet.'}</p>
        ) : (
          <div className="table-wrap">
            <table className="items session-list">
              <thead>
                <tr>
                  <th>Date</th>
                  <th className="col-optional">Duration</th>
                  <th className="num">Items</th>
                  <th className="num">Passed</th>
                  <th className="num">First try</th>
                  <th className="col-optional">Status</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((s) => {
                  const acc = firstTryAccuracy(bySession.get(s.id) ?? []);
                  const end = s.endedAt ?? bySession.get(s.id)?.at(-1)?.answeredAt;
                  return (
                    <tr
                      key={s.id}
                      className={s.status === 'abandoned' ? 'abandoned' : ''}
                      tabIndex={0}
                      onClick={() => onOpenSession(s.id)}
                      onKeyDown={(e) => e.key === 'Enter' && onOpenSession(s.id)}
                    >
                      <td>{formatAbsolute(s.startedAt)}</td>
                      <td className="col-optional">{end ? formatDuration(Date.parse(end) - Date.parse(s.startedAt)) : '—'}</td>
                      <td className="num">{s.subjectIds.length}</td>
                      <td className="num">{s.status === 'completed' ? s.passedIds.length : '—'}</td>
                      <td className="num">{acc === null ? '—' : `${Math.round(acc * 100)}%`}</td>
                      <td className="col-optional">
                        {s.status === 'completed' ? 'Completed' : s.status === 'abandoned' ? 'Abandoned' : 'In progress'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2>First-try accuracy</h2>
        <AccuracyChart sessions={newestFirst.filter((s) => s.status === 'completed').reverse()} bySession={bySession} />
      </section>
    </div>
  );
}

// ---------- heatmap ----------

const CELL = 11;
const GAP = 2;

function Heatmap({ counts, selected, onSelect }: { counts: Map<string, number>; selected: string | null; onSelect: (day: string) => void }) {
  // On narrow screens the heatmap scrolls sideways; start at the newest end so today is visible.
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = wrapRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, []);

  // The last 12 months, in whole weeks starting on Sunday, in the device's time zone.
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 364);
  start.setDate(start.getDate() - start.getDay());
  const days: { key: string; date: Date }[] = [];
  for (const d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) days.push({ key: localDay(d), date: new Date(d) });
  const weeks = Math.ceil(days.length / 7);
  const max = Math.max(1, ...counts.values());
  const level = (n: number) => (n === 0 ? 0 : Math.min(4, Math.ceil((n / max) * 4)));
  const months: { x: number; label: string }[] = [];
  days.forEach((d, i) => {
    if (d.date.getDate() === 1) months.push({ x: Math.floor(i / 7) * (CELL + GAP), label: d.date.toLocaleDateString(undefined, { month: 'short' }) });
  });

  return (
    <div className="heatmap-wrap" ref={wrapRef}>
      <svg
        className="heatmap"
        viewBox={`0 0 ${weeks * (CELL + GAP) + 16} ${7 * (CELL + GAP) + 14}`}
        role="img"
        aria-label="Answers per day over the last 12 months"
      >
        {months.map((m) => (
          <text key={m.x} x={m.x} y={9} className="heatmap-month">
            {m.label}
          </text>
        ))}
        {days.map((d, i) => {
          const n = counts.get(d.key) ?? 0;
          return (
            <rect
              key={d.key}
              x={Math.floor(i / 7) * (CELL + GAP)}
              y={14 + (i % 7) * (CELL + GAP)}
              width={CELL}
              height={CELL}
              rx={2}
              className={`hm-cell hm-${level(n)}${selected === d.key ? ' hm-selected' : ''}`}
              onClick={() => n && onSelect(d.key)}
            >
              <title>
                {d.date.toLocaleDateString()}: {n} answer{n === 1 ? '' : 's'}
              </title>
            </rect>
          );
        })}
      </svg>
    </div>
  );
}

// ---------- accuracy chart ----------

function AccuracyChart({ sessions, bySession }: { sessions: SessionRecord[]; bySession: Map<string, ReviewEvent[]> }) {
  const [active, setActive] = useState<number | null>(null);
  const points = sessions
    .map((s) => ({ s, acc: firstTryAccuracy(bySession.get(s.id) ?? []) }))
    .filter((p): p is { s: SessionRecord; acc: number } => p.acc !== null);
  if (points.length === 0) return <p className="muted">Complete a session to start the chart.</p>;

  const W = 600;
  const H = 180;
  const PAD = { l: 34, r: 8, t: 8, b: 20 };
  const avg = rollingAverage(points.map((p) => p.acc), 5);
  const x = (i: number) => PAD.l + (points.length === 1 ? (W - PAD.l - PAD.r) / 2 : (i / (points.length - 1)) * (W - PAD.l - PAD.r));
  const y = (v: number) => PAD.t + (1 - v) * (H - PAD.t - PAD.b);
  const line = (vals: number[]) => vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const byDay = firstTryByDay(points.map((p) => p.s), (id) => bySession.get(id) ?? []);
  const shown = active !== null ? points[active] : undefined;

  return (
    <div>
      <div className="accuracy-wrap" onMouseLeave={() => setActive(null)}>
        <svg className="accuracy-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="First-try accuracy per completed session">
          {[0, 0.5, 1].map((v) => (
            <g key={v}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className="chart-grid" />
              <text x={PAD.l - 6} y={y(v) + 4} className="chart-axis" textAnchor="end">
                {v * 100}%
              </text>
            </g>
          ))}
          <polyline points={line(points.map((p) => p.acc))} className="chart-line" />
          <polyline points={line(avg)} className="chart-avg" />
          {points.map((p, i) => (
            <circle key={p.s.id} cx={x(i)} cy={y(p.acc)} r={active === i ? 5 : 3} className="chart-dot" />
          ))}
          {/* Bigger invisible targets, so a point is easy to hover, tap, or tab to. */}
          {points.map((p, i) => (
            <circle
              key={p.s.id}
              cx={x(i)}
              cy={y(p.acc)}
              r={12}
              className="chart-hit"
              tabIndex={0}
              role="img"
              aria-label={`${formatAbsolute(p.s.startedAt)}: ${Math.round(p.acc * 100)}% first try`}
              onMouseEnter={() => setActive(i)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
              onClick={() => setActive(i)}
            />
          ))}
          <text x={PAD.l} y={H - 4} className="chart-axis">
            Oldest
          </text>
          <text x={W - PAD.r} y={H - 4} className="chart-axis" textAnchor="end">
            Newest
          </text>
        </svg>
        {shown && active !== null && (
          <AccuracyTip
            session={shown.s}
            counts={firstTryCounts(bySession.get(shown.s.id) ?? [])}
            day={byDay.get(dayKey(shown.s.startedAt))}
            left={(x(active) / W) * 100}
            top={(y(shown.acc) / H) * 100}
          />
        )}
      </div>
      <p className="muted small">
        <span className="legend-swatch line" /> Each completed session <span className="legend-swatch avg" /> Average of the last 5
      </p>
    </div>
  );
}

const pct = (c: { correct: number; total: number }) => Math.round((c.correct / c.total) * 100);

/** Pop-up for a chart point: the session's first-try accuracy, and the day's when it had more than one session. */
function AccuracyTip({
  session,
  counts,
  day,
  left,
  top,
}: {
  session: SessionRecord;
  counts: { correct: number; total: number };
  day: { correct: number; total: number; sessions: number } | undefined;
  left: number;
  top: number;
}) {
  // Near the edges, hang the pop-up inward so it stays inside the card; near the top, show it below.
  const align = left < 20 ? 'start' : left > 80 ? 'end' : 'middle';
  return (
    <div className={`chart-tip ${align}${top < 35 ? ' below' : ''}`} style={{ left: `${left}%`, top: `${top}%` }} role="status">
      <div className="muted small">{formatAbsolute(session.startedAt)}</div>
      <div className="chart-tip-value">{pct(counts)}% first try</div>
      <div className="muted small">
        {counts.correct}/{counts.total} prompts
      </div>
      {day && day.sessions > 1 && (
        <div className="chart-tip-day small">
          That day: <strong>{pct(day)}%</strong> over {day.sessions} sessions
        </div>
      )}
    </div>
  );
}
