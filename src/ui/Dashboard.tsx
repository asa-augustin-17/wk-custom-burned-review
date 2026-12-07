import type { SubjectType } from '../api/endpoints';
import { isGraduated, type StatsMap } from '../logic/scheduler';
import type { Settings } from '../store/settings';
import type { UseSync } from '../sync/useSync';
import { ItemList, type ListPrefs } from './ItemList';
import { SyncPanel } from './SyncPanel';
import { ProgressPanel } from './ProgressPanel';
import { RelTime } from './RelTime';
import type { SessionRecord } from '../logic/history';
import { daysBetween } from '../logic/time';

interface Props {
  sync: UseSync;
  stats: StatsMap;
  settings: Settings;
  listPrefs: ListPrefs;
  onListPrefsChange: (p: ListPrefs) => void;
  onOpen: (id: number) => void;
  onStart: () => void;
  sessions: SessionRecord[];
  /** A recent unfinished session that can be resumed or discarded (§11.3). */
  resumable: SessionRecord | null;
  onResume: (s: SessionRecord) => void;
  onDiscard: (s: SessionRecord) => void;
}

export function Dashboard({
  sync,
  stats,
  settings,
  listPrefs,
  onListPrefsChange,
  onOpen,
  onStart,
  sessions,
  resumable,
  onResume,
  onDiscard,
}: Props) {
  const state = sync.state;
  const ids = state?.targetIds ?? [];
  const byType: Record<SubjectType, number> = { radical: 0, kanji: 0, vocabulary: 0, kana_vocabulary: 0 };
  for (const id of ids) {
    const t = state?.subjects[id]?.type;
    if (t) byType[t]++;
  }
  const graduated = ids.filter((id) => isGraduated(stats[id], settings.graduationThreshold)).length;
  const nextSession = Math.min(settings.sessionSize, ids.length);
  const typeScopedIds =
    listPrefs.type === 'all'
      ? ids
      : ids.filter((id) => {
          const t = state?.subjects[id]?.type;
          return listPrefs.type === 'kanji' ? t === 'kanji' : t === 'vocabulary' || t === 'kana_vocabulary';
        });
  const typeFilters = [
    { type: 'kanji', label: 'kanji', count: byType.kanji },
    { type: 'vocabulary', label: 'vocabulary', count: byType.vocabulary + byType.kana_vocabulary },
  ] as const;

  // Empty states.
  if (!state?.lastSyncedAt) {
    return (
      <>
        <SyncPanel sync={sync} />
        <section className="card empty-state">
          <h2>Getting your WaniKani data…</h2>
          <p className="muted">
            The first sync downloads your notes and burned items. It takes a few seconds; progress is shown above.
          </p>
        </section>
      </>
    );
  }
  if (ids.length === 0) {
    const tnb = state.taggedNotBurnedIds.length;
    return (
      <>
        <SyncPanel sync={sync} />
        <section className="card empty-state">
          <h2>No items to review</h2>
          <p>
            {tnb > 0
              ? `You have ${tnb} item${tnb === 1 ? '' : 's'} tagged ${settings.tag}, but none are burned right now (see the list above).`
              : `None of your burned items have ${settings.tag} in their reading note.`}
          </p>
          <p className="muted">
            Add <strong lang="ja">{settings.tag}</strong> to the reading note of a burned kanji or vocabulary item on
            WaniKani, then press <strong>Sync now</strong>.
          </p>
        </section>
      </>
    );
  }
  const allGraduated = graduated === ids.length;
  const lastSession = sessions
    .filter((s) => s.status === 'completed' && s.endedAt)
    .sort((a, b) => b.endedAt!.localeCompare(a.endedAt!))[0];
  const now = new Date();
  // Most recent answer to anything, including sessions that weren't finished.
  const lastReview = Object.values(stats).reduce<string | null>(
    (latest, st) => (st.lastReviewedAt && (!latest || st.lastReviewedAt > latest) ? st.lastReviewedAt : latest),
    null,
  );
  const stale = ids.filter((id) => {
    const at = stats[id]?.lastReviewedAt;
    return at && daysBetween(at, now) >= 30;
  }).length;

  return (
    <>
      <SyncPanel sync={sync} />
      {resumable && (
        <section className="card resume-banner" role="status">
          <p>
            You have an unfinished session from <RelTime iso={resumable.startedAt} />.
          </p>
          <div className="row">
            <button className="primary" onClick={() => onResume(resumable)}>
              Resume session
            </button>
            <button onClick={() => onDiscard(resumable)}>Discard</button>
          </div>
        </section>
      )}
      <section className="card">
        {allGraduated && (
          <p className="all-graduated">
            🎉 Every item has reached the graduation threshold. Remove the {settings.tag} tag from items you’re confident
            about (on each item’s page), or keep reviewing.
          </p>
        )}
        <div className="row spread">
          <h2>Review</h2>
          <button className="primary" disabled={ids.length === 0} onClick={onStart}>
            Start review
          </button>
        </div>
        <div className="stats-row">
          <div className="stat">
            <span className="stat-value">{ids.length}</span>
            <span className="stat-label">target items</span>
          </div>
          <div className="stat">
            <span className="stat-value">{nextSession}</span>
            <span className="stat-label">in next session</span>
          </div>
          <div className="stat">
            <span className="stat-value">
              {graduated}
              <span className="stat-of"> / {ids.length}</span>
            </span>
            <span className="stat-label">graduated</span>
          </div>
          <div className="stat">
            <span className="stat-value stat-time">
              <RelTime iso={lastReview} />
            </span>
            <span className="stat-label">last review</span>
          </div>
        </div>
        <p className="muted small last-session">
          {lastSession ? (
            <>
              Last session: {lastSession.passedIds.length}/{lastSession.passedIds.length + lastSession.failedIds.length} passed
            </>
          ) : (
            'No sessions yet'
          )}
          {stale > 0 && ` · ${stale} item${stale === 1 ? '' : 's'} not reviewed in 30+ days`}
        </p>
        <div className="type-counts" role="group" aria-label="Filter items by type">
          {typeFilters.map(({ type, label, count }) => {
            const active = listPrefs.type === type;
            return (
              <button
                key={type}
                className={`type-filter${active ? ' active' : ''}`}
                aria-pressed={active}
                title={active ? 'Show all types' : `Show only ${label}`}
                onClick={() => onListPrefsChange({ ...listPrefs, type: active ? 'all' : type })}
              >
                <span className={`chip ${type}`}>{count}</span> {label}
              </button>
            );
          })}
        </div>
        <ProgressPanel
          ids={typeScopedIds}
          stats={stats}
          threshold={settings.graduationThreshold}
          scopeLabel={listPrefs.type === 'all' ? null : listPrefs.type}
          activeBucket={listPrefs.streak}
          onBucketClick={(b) => onListPrefsChange({ ...listPrefs, streak: listPrefs.streak === b ? null : b })}
        />
      </section>

      {state && ids.length > 0 && (
        <ItemList
          ids={ids}
          subjects={state.subjects}
          stats={stats}
          graduationThreshold={settings.graduationThreshold}
          prefs={listPrefs}
          onPrefsChange={onListPrefsChange}
          onOpen={onOpen}
        />
      )}

    </>
  );
}
