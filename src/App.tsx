import { useCallback, useEffect, useRef, useState } from 'react';
import type { WkUser } from './api/endpoints';
import { WkApiError, WkClient } from './api/client';
import { getUser } from './api/endpoints';
import { isGraduated, selectSession, statsFor, type SessionState, type StatsMap } from './logic/scheduler';
import {
  isCorrectOutcome,
  isCounted,
  resumeState,
  sessionOutcome,
  sweepSessions,
  type ReviewEvent,
  type SessionRecord,
} from './logic/history';
import { clearSyncCache, getCacheOwner, setCacheOwner } from './store/db';
import {
  abandonSession,
  completeSessionRecord,
  eventsForSession,
  lastEventTimes,
  listSessions,
  loadStats,
  markRetried,
  recordAnswer,
  startSessionRecord,
} from './store/history';
import { applyTheme, loadSettings, loadToken, saveSettings, type Settings as SettingsT, type Theme } from './store/settings';
import { useSync } from './sync/useSync';
import { Settings } from './ui/Settings';
import { Guide } from './ui/Guide';
import { Dashboard } from './ui/Dashboard';
import { ItemDetail } from './ui/ItemDetail';
import { DEFAULT_LIST_PREFS, type ListPrefs } from './ui/ItemList';
import { Quiz, type SessionResult } from './ui/Quiz';
import { SessionEnd } from './ui/SessionEnd';
import { HistoryPage } from './ui/HistoryPage';
import { SessionDetail } from './ui/SessionDetail';

const NEXT_THEME: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_LABEL: Record<Theme, string> = { system: 'match system', light: 'light', dark: 'dark' };
const THEME_ICON: Record<Theme, string> = { system: '◐', light: '☀', dark: '☾' };

type View =
  | { name: 'home' }
  | { name: 'settings' }
  | { name: 'guide' }
  | { name: 'item'; id: number }
  | { name: 'history' }
  | { name: 'session'; id: string }
  | { name: 'quiz'; quiz: ActiveQuiz }
  | { name: 'end'; result: SessionResult; graduatedIds: number[] };

interface ActiveQuiz {
  sessionId: string;
  ids: number[];
  /** Stats as they were when the session started, for the "last reviewed" line. */
  statsAtStart: StatsMap;
  /** Set when resuming: the rebuilt quiz state and the answers already logged. */
  initial?: SessionState;
  priorEvents?: ReviewEvent[];
}

/** Drops cached WK data if it belongs to a different account than this token. */
async function claimCache(username: string): Promise<boolean> {
  const owner = await getCacheOwner();
  if (owner === username) return false;
  if (owner) await clearSyncCache();
  await setCacheOwner(username);
  return !!owner;
}

export function App() {
  const [token, setToken] = useState<string | null>(() => loadToken());
  const [settings, setSettings] = useState<SettingsT>(() => loadSettings());
  const [user, setUser] = useState<WkUser | null>(null);
  const [userError, setUserError] = useState<string | null>(null);
  const [cacheReady, setCacheReady] = useState(false);
  const [view, setView] = useState<View>(() => (loadToken() ? { name: 'home' } : { name: 'settings' }));
  const [stats, setStats] = useState<StatsMap>({});
  const [listPrefs, setListPrefs] = useState<ListPrefs>(DEFAULT_LIST_PREFS);
  const homeScroll = useRef(0);
  const sync = useSync(token, settings, cacheReady);

  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [resumable, setResumable] = useState<SessionRecord | null>(null);
  const statsRef = useRef(stats);
  /** The running quiz's latest progress, so leaving mid-session can still complete it. */
  const quizProgress = useRef<SessionState | null>(null);

  const setAllStats = useCallback((s: StatsMap) => {
    statsRef.current = s;
    setStats(s);
  }, []);

  const reloadHistory = useCallback(async () => {
    setAllStats(await loadStats());
    setSessions(await listSessions());
  }, [setAllStats]);

  // On load: abandon stale in-progress sessions and offer a recent one to resume (§11.3 step 4).
  useEffect(() => {
    void (async () => {
      const sweep = sweepSessions(await listSessions(), await lastEventTimes(), new Date());
      for (const a of sweep.abandon) await abandonSession(a.id, a.endedAt);
      setResumable(sweep.resumable);
      await reloadHistory();
    })();
  }, [reloadHistory]);

  const startReview = useCallback(async () => {
    const ids = sync.state?.targetIds ?? [];
    if (!ids.length) return;
    const picked = selectSession(ids, statsRef.current, settings.sessionSize);
    const rec: SessionRecord = {
      id: crypto.randomUUID(),
      startedAt: new Date().toISOString(),
      endedAt: null,
      status: 'in_progress',
      subjectIds: picked,
      passedIds: [],
      failedIds: [],
      promptsAnswered: 0,
      firstTryCorrect: 0,
      settingsSnapshot: { sessionSize: settings.sessionSize, graduationThreshold: settings.graduationThreshold },
    };
    await startSessionRecord(rec);
    quizProgress.current = null;
    setResumable(null);
    setView({ name: 'quiz', quiz: { sessionId: rec.id, ids: picked, statsAtStart: statsRef.current } });
    window.scrollTo(0, 0);
  }, [sync.state, settings.sessionSize, settings.graduationThreshold]);

  const resumeSession = useCallback(
    async (rec: SessionRecord) => {
      const subjects = sync.state?.subjects ?? {};
      const ids = rec.subjectIds.filter((id) => subjects[id]);
      const events = await eventsForSession(rec.id);
      const items = ids.map((id) => ({ subjectId: id, hasReading: (subjects[id]?.data.readings?.length ?? 0) > 0 }));
      quizProgress.current = null;
      setResumable(null);
      setView({
        name: 'quiz',
        quiz: { sessionId: rec.id, ids, statsAtStart: statsRef.current, initial: resumeState(items, events), priorEvents: events },
      });
    },
    [sync.state],
  );

  const discardSession = useCallback(
    async (rec: SessionRecord) => {
      const events = await eventsForSession(rec.id);
      await abandonSession(rec.id, events.at(-1)?.answeredAt ?? rec.startedAt);
      setResumable(null);
      await reloadHistory();
    },
    [reloadHistory],
  );

  const onAnswer = useCallback(async (e: ReviewEvent) => {
    const next = await recordAnswer(e);
    setAllStats({ ...statsRef.current, [next.subjectId]: next });
  }, [setAllStats]);

  /** Completes the session: its finished items get the §6 streak rules; unfinished ones aren't counted. */
  const finishQuiz = useCallback(
    async (quiz: ActiveQuiz, result: SessionResult) => {
      const events = (await eventsForSession(quiz.sessionId)).filter(isCounted);
      const firstTryCorrect = events.filter((e) => e.attempt === 1 && isCorrectOutcome(e.outcome)).length;
      const before = statsRef.current;
      const updated = await completeSessionRecord(
        quiz.sessionId,
        { ...sessionOutcome(result.finished), promptsAnswered: events.length, firstTryCorrect },
        new Date().toISOString(),
      );
      const threshold = settings.graduationThreshold;
      const graduatedIds = result.finished
        .filter((f) => f.passed && !isGraduated(statsFor(before, f.subjectId), threshold) && isGraduated(updated[f.subjectId], threshold))
        .map((f) => f.subjectId);
      setAllStats({ ...statsRef.current, ...updated });
      setSessions(await listSessions());
      quizProgress.current = null;
      return graduatedIds;
    },
    [settings.graduationThreshold, setAllStats],
  );

  /** Leaving a running quiz from the nav ends it like "End session" does. */
  const leaveQuizOk = () => {
    if (view.name !== 'quiz') return true;
    if (!window.confirm('Leave this session? Items you haven’t finished won’t be counted.')) return false;
    const st = quizProgress.current;
    const finished = st?.finished ?? [];
    void finishQuiz(view.quiz, { finished, answersCorrect: st?.answersCorrect ?? 0, answersIncorrect: st?.answersIncorrect ?? 0, unfinishedIds: [] });
    return true;
  };

  const openItem = useCallback((id: number) => {
    homeScroll.current = window.scrollY;
    setView({ name: 'item', id });
    window.scrollTo(0, 0);
  }, []);

  const goHome = useCallback(() => {
    setView({ name: 'home' });
    requestAnimationFrame(() => window.scrollTo(0, homeScroll.current));
  }, []);

  useEffect(() => applyTheme(settings.theme), [settings.theme]);

  // Re-validate a stored token on load so the header shows the username.
  useEffect(() => {
    if (!token || user) return;
    let cancelled = false;
    getUser(new WkClient({ token, maxRetries: 1 }))
      .then((u) => !cancelled && setUser(u))
      .catch((e: unknown) => {
        if (cancelled) return;
        setUserError(e instanceof WkApiError && e.status === 401 ? 'Stored token was rejected. Update it in Settings.' : String((e as Error).message));
      });
    return () => {
      cancelled = true;
    };
  }, [token, user]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void claimCache(user.username).then(async (cleared) => {
      if (cancelled) return;
      if (cleared) await sync.reload();
      setCacheReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [user, sync.reload]);

  const updateSettings = (s: SettingsT) => {
    setSettings(s);
    saveSettings(s);
  };

  return (
    <div className="app">
      <header className="topbar">
        <h1>
          <span className="tag-mark" lang="ja">復習</span> WaniKani Burned Items Review
        </h1>
        <nav>
          {user && <span className="username">{user.username}</span>}
          <button
            className="theme-toggle"
            onClick={() => updateSettings({ ...settings, theme: NEXT_THEME[settings.theme] })}
            title={`Theme: ${THEME_LABEL[settings.theme]} (click to change)`}
            aria-label={`Theme: ${THEME_LABEL[settings.theme]}. Switch to ${THEME_LABEL[NEXT_THEME[settings.theme]]}`}
          >
            {THEME_ICON[settings.theme]}
          </button>
          <button
            className={['home', 'item', 'quiz', 'end'].includes(view.name) ? 'active' : ''}
            onClick={() => leaveQuizOk() && goHome()}
            disabled={!token}
          >
            Home
          </button>
          <button
            className={view.name === 'history' || view.name === 'session' ? 'active' : ''}
            onClick={() => leaveQuizOk() && setView({ name: 'history' })}
            disabled={!token}
          >
            History
          </button>
          <button className={view.name === 'guide' ? 'active' : ''} onClick={() => leaveQuizOk() && setView({ name: 'guide' })}>
            Guide
          </button>
          <button className={view.name === 'settings' ? 'active' : ''} onClick={() => leaveQuizOk() && setView({ name: 'settings' })}>
            Settings
          </button>
        </nav>
      </header>

      <main>
        {view.name === 'guide' ? (
          <Guide tag={settings.tag} threshold={settings.graduationThreshold} />
        ) : view.name === 'settings' || !token ? (
          <Settings
            onOpenGuide={() => setView({ name: 'guide' })}
            token={token}
            onHistoryChanged={() => void reloadHistory()}
            settings={settings}
            onSettingsChange={updateSettings}
            onTokenValidated={(t, u) => {
              setToken(t);
              setUser(u);
              setUserError(null);
            }}
            onCleared={() => {
              setToken(null);
              setUser(null);
              setCacheReady(false);
              setSettings(loadSettings());
              setAllStats({});
              setSessions([]);
              setResumable(null);
              void sync.reload();
            }}
          />
        ) : userError ? (
          <section className="card">
            <p className="error">{userError}</p>
          </section>
        ) : view.name === 'history' && sync.state ? (
          <HistoryPage sessions={sessions} onOpenSession={(id) => setView({ name: 'session', id })} />
        ) : view.name === 'session' && sync.state ? (
          <SessionDetail
            session={sessions.find((s) => s.id === view.id)}
            subjects={sync.state.subjects}
            onOpenItem={openItem}
            onBack={() => setView({ name: 'history' })}
          />
        ) : view.name === 'quiz' && sync.state ? (
          <Quiz
            key={view.quiz.sessionId}
            sessionId={view.quiz.sessionId}
            sessionIds={view.quiz.ids}
            initialState={view.quiz.initial}
            priorEvents={view.quiz.priorEvents}
            statsAtStart={view.quiz.statsAtStart}
            subjects={sync.state.subjects}
            studyMaterials={sync.state.studyMaterials}
            onAnswer={(e) => void onAnswer(e)}
            onRetry={(id) => void markRetried(id)}
            onProgress={(st) => (quizProgress.current = st)}
            onFinish={(result) => {
              const quiz = view.quiz;
              void finishQuiz(quiz, result).then((graduatedIds) => setView({ name: 'end', result, graduatedIds }));
            }}
          />
        ) : view.name === 'end' && sync.state ? (
          <SessionEnd
            result={view.result}
            graduatedIds={view.graduatedIds}
            subjects={sync.state.subjects}
            studyMaterials={sync.state.studyMaterials}
            tag={settings.tag}
            token={token}
            onUntagged={() => void sync.reload()}
            onDone={goHome}
            onOpen={openItem}
          />
        ) : view.name === 'item' && sync.state?.subjects[view.id] ? (
          <ItemDetail
            subject={sync.state.subjects[view.id]!}
            studyMaterial={sync.state.studyMaterials[view.id]}
            stats={stats}
            sessions={sessions}
            graduationThreshold={settings.graduationThreshold}
            inReviewSet={sync.state.targetIds.includes(view.id)}
            tag={settings.tag}
            token={token}
            onUntagged={() => void sync.reload()}
            onBack={goHome}
          />
        ) : (
          <Dashboard
            sync={sync}
            stats={stats}
            settings={settings}
            listPrefs={listPrefs}
            onListPrefsChange={setListPrefs}
            onOpen={openItem}
            onStart={() => void startReview()}
            sessions={sessions}
            resumable={resumable}
            onResume={(r) => void resumeSession(r)}
            onDiscard={(r) => void discardSession(r)}
          />
        )}
      </main>
    </div>
  );
}
