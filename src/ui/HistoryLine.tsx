import type { ItemStats } from '../logic/scheduler';
import { RelTime } from './RelTime';

/** "Last reviewed 5 days ago · 7 sessions · 71% pass" (spec §11.4). */
export function HistoryLine({ stats, className = '' }: { stats: ItemStats; className?: string }) {
  if (!stats.lastReviewedAt) return <p className={`history-line muted small ${className}`}>Never reviewed</p>;
  const n = stats.sessionsCompleted;
  const pct = n ? Math.round((stats.sessionsPassed / n) * 100) : null;
  return (
    <p className={`history-line muted small ${className}`}>
      Last reviewed <RelTime iso={stats.lastReviewedAt} /> · {n} session{n === 1 ? '' : 's'}
      {pct !== null && ` · ${pct}% pass`}
    </p>
  );
}
