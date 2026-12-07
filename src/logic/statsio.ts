// Stats and history export / import (spec §7, §11.6). Pure.
import { withHistoryDefaults, type ReviewEvent, type SessionRecord } from './history';
import type { ItemStats, StatsMap } from './scheduler';

export const STATS_EXPORT_FORMAT = 'wanikani-burned-stats';
/** v1: stats only. v2: stats plus the full review history (§11). */
export const STATS_EXPORT_VERSION = 2;

export interface HistoryData {
  stats: StatsMap;
  sessions: SessionRecord[];
  reviewEvents: ReviewEvent[];
  /** Stats from before history was recorded (§11.5). */
  baseline: StatsMap;
}

export interface StatsExport extends HistoryData {
  format: typeof STATS_EXPORT_FORMAT;
  version: number;
  exportedAt: string;
}

export function buildExport(data: HistoryData, now: Date): StatsExport {
  return { format: STATS_EXPORT_FORMAT, version: STATS_EXPORT_VERSION, exportedAt: now.toISOString(), ...data };
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isStr = (v: unknown): v is string => typeof v === 'string';
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';

function validItem(v: unknown): v is ItemStats {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  return (
    isNum(s.subjectId) &&
    isNum(s.timesReviewed) &&
    isNum(s.timesCorrect) &&
    isNum(s.timesIncorrect) &&
    isNum(s.streak) &&
    isStrOrNull(s.lastReviewedAt) &&
    isStrOrNull(s.lastStreakDay)
  );
}

const OUTCOMES = new Set(['correct', 'close', 'incorrect', 'retried']);
const STATUSES = new Set(['in_progress', 'completed', 'abandoned']);

function validEvent(v: unknown): v is ReviewEvent {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  return (
    isStr(e.id) &&
    isStr(e.sessionId) &&
    isNum(e.subjectId) &&
    (e.promptType === 'reading' || e.promptType === 'meaning') &&
    isStr(e.answeredAt) &&
    isStr(e.input) &&
    OUTCOMES.has(e.outcome as string) &&
    isNum(e.attempt)
  );
}

function validSession(v: unknown): v is SessionRecord {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  const ids = (x: unknown) => Array.isArray(x) && x.every(isNum);
  return (
    isStr(s.id) &&
    isStr(s.startedAt) &&
    isStrOrNull(s.endedAt) &&
    STATUSES.has(s.status as string) &&
    ids(s.subjectIds) &&
    ids(s.passedIds) &&
    ids(s.failedIds) &&
    isNum(s.promptsAnswered) &&
    isNum(s.firstTryCorrect)
  );
}

function parseStatsMap(raw: unknown, skip: () => void): StatsMap {
  const out: StatsMap = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw)) {
    if (validItem(value) && String(value.subjectId) === key) out[value.subjectId] = withHistoryDefaults(value);
    else skip();
  }
  return out;
}

export type ParseResult = ({ ok: true; version: number; skipped: number } & HistoryData) | { ok: false; error: string };

/**
 * Parses an exported file, v1 or v2. Invalid entries are skipped (and counted), not fatal.
 * A v1 file has no history, so its stats become the baseline to merge.
 */
export function parseExport(text: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: 'That file isn’t valid JSON.' };
  }
  const d = data as Partial<StatsExport> | null;
  if (!d || d.format !== STATS_EXPORT_FORMAT || typeof d.stats !== 'object' || d.stats === null) {
    return { ok: false, error: 'That file isn’t a stats export from this app.' };
  }
  if (typeof d.version !== 'number' || d.version > STATS_EXPORT_VERSION) {
    return { ok: false, error: 'That export was made by a newer version of this app.' };
  }
  let skipped = 0;
  const skip = () => skipped++;
  const stats = parseStatsMap(d.stats, skip);
  if (d.version < 2) return { ok: true, version: d.version, skipped, stats, sessions: [], reviewEvents: [], baseline: stats };

  const sessions = (Array.isArray(d.sessions) ? d.sessions : []).filter((s) => validSession(s) || (skip(), false));
  const reviewEvents = (Array.isArray(d.reviewEvents) ? d.reviewEvents : []).filter((e) => validEvent(e) || (skip(), false));
  const baseline = parseStatsMap(d.baseline, skip);
  return { ok: true, version: d.version, skipped, stats, sessions, reviewEvents, baseline };
}

const reviewedAt = (s: ItemStats) => (s.lastReviewedAt ? Date.parse(s.lastReviewedAt) : -Infinity);

/**
 * Merges imported stats into existing ones. Per item, keeps whichever record is more recent
 * (by lastReviewedAt, then by timesReviewed), so importing an old backup never erases newer history.
 */
export function mergeStats(existing: StatsMap, incoming: StatsMap): { stats: StatsMap; added: number; updated: number } {
  const stats: StatsMap = { ...existing };
  let added = 0;
  let updated = 0;
  for (const inc of Object.values(incoming)) {
    const cur = stats[inc.subjectId];
    if (!cur) {
      stats[inc.subjectId] = inc;
      added++;
    } else if (reviewedAt(inc) > reviewedAt(cur) || (reviewedAt(inc) === reviewedAt(cur) && inc.timesReviewed > cur.timesReviewed)) {
      stats[inc.subjectId] = inc;
      updated++;
    }
  }
  return { stats, added, updated };
}
