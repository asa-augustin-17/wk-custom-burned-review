# Spec: 復習 Burned-Item Reviewer (WaniKani)

> **Status:** all eight milestones (§10) are built, including review history (§11). This spec describes the app as built, including decisions made during development. Where they differ from the original plan, the change is noted.

## 1. Purpose

A local web app that finds my **burned** WaniKani **kanji and vocabulary** whose **reading note** contains the tag `復習`, and lets me quiz myself on them. I add the tag by hand to burned items I expect to forget. WaniKani doesn't schedule reviews for burned items, so this app provides its own lightweight review loop.

It is a static site hosted on GitHub Pages at https://asa-augustin-17.github.io/wk-custom-burned-review/, so users only need a browser and a WaniKani token. It talks directly to the WaniKani API v2 from the browser and stores everything client-side. There is no backend. It can also be run locally with `npm run dev` for development.

Radicals are out of scope (I never review them). They are ignored even when tagged.

## 2. Instructions for Claude Code

- Build in milestone order (§10), stopping after each milestone for me to test.
- Read §4 (API facts) before writing any API code. Don't guess endpoint shapes. If something in this spec contradicts the live API, trust the API, then tell me what differed.
- Keep dependencies minimal. Ask before adding anything not listed in §3.
- Write unit tests for the pure logic: answer checking, tag matching, untag text transform, scheduler, review history, stats import/export.
- Never log or commit the API token.

## 3. Tech stack

- Vite + React + TypeScript (strict mode)
- `wanakana` for romaji→kana input conversion and kana normalization
- `idb-keyval` for IndexedDB persistence of the cached WaniKani data
- `idb` for the review-history database (object stores with indexes; approved in §11.2)
- Vitest for unit tests
- Plain CSS with CSS variables, including light and dark themes via `prefers-color-scheme` plus a manual toggle. No UI framework.
- Hosting: GitHub Pages (static files). A GitHub Actions workflow runs the tests, builds, and deploys on every push to `main`; a failing test stops the deploy. Production builds use the base path `/wk-custom-burned-review/`.

## 4. WaniKani API v2 facts

- Base URL: `https://api.wanikani.com/v2`
- Required headers on every request:
  - `Authorization: Bearer <token>`
  - `Wanikani-Revision: 20170710`
- Collections are paginated. Follow `pages.next_url` until it is `null`. Resource data is in `data[]`, with each item's fields under `.data`.
- Rate limit: 60 requests per minute. On HTTP 429, wait until the `RateLimit-Reset` header time (Unix seconds) and retry. If the header can't be read (CORS), wait 60 s. Requests are spaced about 1.1 s apart.
- Filters used:
  - `GET /study_materials?updated_after=<ISO8601>`. There is no text search, so filtering happens on the client.
  - `GET /assignments?subject_ids=1,2,3`. **Not** `burned=true` (see below).
  - `GET /subjects?ids=1,2,3`
  - ID lists are chunked to 100 per request.
- `GET /user` validates the token and gives the username for the header.
- Update a note: `PUT /study_materials/<study_material_id>` with body `{"study_material": {"reading_note": "<new text>"}}`. This requires a token with the `study_materials:update` permission. A read-only token fails with 401 or 403.
- **Burned status (differs from original spec):** WaniKani keeps `burned_at` after an item is resurrected and sets `resurrected_at`, so the `burned=true` filter also returns resurrected items. An item counts as burned only when its assignment is at **SRS stage 9** and not hidden.
- Relevant fields:
  - **study_material**: `subject_id`, `subject_type`, `reading_note`, `meaning_note`, `meaning_synonyms[]`, `hidden`
  - **assignment**: `subject_id`, `srs_stage`, `burned_at`, `resurrected_at`, `hidden`
  - **subject**: `characters`, `meanings[]` with `{meaning, primary, accepted_answer}`, `auxiliary_meanings[]` with `{meaning, type: "whitelist" | "blacklist"}`, `readings[]` with `{reading, primary, accepted_answer, type?}`, `parts_of_speech[]` (vocabulary), `meaning_mnemonic`, `reading_mnemonic` (may contain WK markup tags like `<kanji>`), `document_url`, `level`
  - Reading `type` (`onyomi` / `kunyomi` / `nanori`) exists only on kanji readings. Vocabulary readings have no type.
  - Subject types in scope: `kanji`, `vocabulary`, `kana_vocabulary`. Kana vocabulary has no readings.

## 5. Features

### 5.1 Header, setup and settings

- Header: the pink **復習** logo and the title "WaniKani Burned Items Review", the username, a theme toggle (◐ system → ☀ light → ☾ dark), and Home / History / Guide / Settings.
- **Guide** tab: a short first-time user guide (what the app does, getting started, reviewing keys, graduation, backups, the app's web address). It's reachable before a token is set, and the first-run welcome note links to it.
- First run shows a welcome note and the settings screen with a password-type token input, a "Validate" button that calls `/user`, and a note saying the token is stored in this browser's localStorage.
- Settings:
  - **Reading tag string**: default `復習`
  - **Also search meaning notes**: default off
  - **Session size**: default 20, allowed range 5–100
  - **Graduation threshold**: consecutive correct sessions on distinct days, default 5
  - **Theme**: system, light, or dark
  - Number fields accept free typing (including an empty box) and are validated and clamped only on blur or Enter.
  - The original "Quiz meaning too" setting was removed. The quiz always tests both reading and meaning.
- **Review history**: export stats to a JSON file, and import one (see §7).
- **Local data**: a "Clear all local data" button with a confirmation step.

### 5.2 Sync

1. Fetch study materials. First sync fetches everything. Later syncs pass `updated_after = lastSyncedAt` and merge the results into the cache.
2. Tagged set = non-radical study materials where the NFKC-normalized `reading_note` (plus `meaning_note` if that setting is on) contains the NFKC-normalized tag. Study materials where `hidden` is true are skipped.
3. Fetch assignments for the tagged subject IDs (no `burned` filter). The **target set** is the tagged IDs whose assignment is at SRS stage 9 and not hidden (§4).
4. Fetch subjects for every tagged item (not only burned ones, so the tagged-but-not-burned list can show them) that aren't cached yet. Refetch cached subjects older than 30 days.
5. Store `lastSyncedAt` as the time the sync *started*, so nothing slips through during the run.
6. Show sync progress ("Fetching study materials… page 2"), the request count, and a summary: total tagged, tagged and burned, and tagged but not burned. The tagged-but-not-burned list shows each item with a status: "Resurrected <date>", "Not yet burned", "Not started", or "Hidden".
- Sync runs automatically on app load if the last sync was more than 1 hour ago, and on demand from a Sync now button.
- If a token for a different WaniKani account is validated, the cached WK data is cleared.

### 5.3 Dashboard, item list and detail view

- The **Sync** box sits at the top of the dashboard.
- **Review card**: target item count, "in next session" count, "graduated X / N", and **last review** (relative time of the most recent answer, including unfinished sessions; absolute time on hover), plus a Start review button.
- **Progress to graduation** (in the Review card): a stacked bar and one clickable column per streak bucket (Not reviewed, Streak 0 up to threshold − 1, Graduated), with a summary line. The type filter scopes it, and clicking a column filters the item list to that streak (shown as a clearable chip).
- **Type counts**: kanji and vocabulary counts. Clicking one filters the item list to that type; clicking again clears the filter.
- **Item list**: characters, primary meaning, primary reading, level, streak, last reviewed (relative, §11.4), and times reviewed. It can be searched, filtered by type, and sorted by item, meaning, reading, level, streak, last reviewed, or times reviewed, by clicking a column header (again to reverse) or with the sort controls. Rows open the detail view on click or Enter. On narrow screens, Level, Last reviewed, and Reviews are hidden.
- **Detail view** (Esc goes back), laid out like WaniKani's pages:
  - **Kanji**: one box with the meanings (primary and alternatives) and the readings grouped under On'yomi, Kun'yomi, and Nanori (when present). The group WK doesn't accept is dimmed, and the primary reading is bold. Kanji show no mnemonics and no meaning note.
  - **Vocabulary**: a **Meaning** box (primary, alternatives, your synonyms, word type, explanation, meaning note) and a **Reading** box (readings, explanation). For vocabulary, WK's mnemonics are labelled "explanation". "Mnemonic" is reserved for kanji. A **Context** box shows WK's context sentences (Japanese, with English below).
  - The reading note is not shown in the detail view.
  - Below: your review stats with the §11.4 history line, the item history (§11.4), a "Remove 復習 tag" button for graduated items still in the review set (§5.6), and a link to `document_url`.

### 5.4 Quiz

- Show the item large, colour-coded by type the way WK does (kanji pink, vocab purple), with a prompt label bar: "Reading" (dark) or "Meaning" (light).
- Each kanji and vocabulary item gets a reading prompt and a meaning prompt. Kana vocabulary gets meaning only.
- Input:
  - Reading prompts bind `wanakana.bind(input, { IMEMode: true })` for IME-style kana conversion.
  - Meaning prompts use plain text input.
- **Enter** submits. After a graded answer:
  - **Correct**: show the accepted answers for that prompt (grouped readings for kanji) and, for vocabulary, the relevant explanation and context sentences.
  - **Incorrect**: show all the item's meaning and reading info (the same content as the detail view).
  - A link to the item's WK page.
  - The reading note is not shown on the quiz.
- Every graded answer is written to the review log as it happens (§11.3).
- **Enter** again (or the clickable **Next**) moves to the next prompt. The footer reads "Next Enter · Retry Backspace · WaniKani page".
- **Backspace** after any graded answer wipes it, and the prompt can be answered again as if never submitted (like the WK DoubleCheck userscript). This covers typos and lucky matches. The logged answer is marked `retried` (§11.2). There is no "mark correct" override.
- "End session" (or navigating away) asks for confirmation, then completes the session with only its finished items counted. Closing the tab leaves the session in progress (§11.3).
- The session end screen shows accuracy, items passed, the items missed, and any items that reached the graduation threshold (each with a Remove tag button). Enter returns to the dashboard.

### 5.5 Answer checking (pure functions, fully tested)

- **Reading**: convert the input (romaji, hiragana, or katakana) to hiragana with `wanakana.toHiragana`, remove whitespace, and compare against each `readings[]` entry where `accepted_answer` is true (also converted to hiragana). A trailing single "n" is handled.
  - If the input matches a non-accepted reading, don't grade it. Shake the input and name the wanted reading type when it's unambiguous ("WaniKani wants the on'yomi reading.").
  - If the input is the item's meaning (including half-converted input such as "びg" for "big"), shake with "That's the meaning. We want the reading."
  - If the input isn't kana, shake with "Answer the reading in kana."
- **Meaning**: NFKC, lowercase, hyphens and slashes treated as spaces, strip other punctuation, collapse whitespace, trim. Correct if it matches an accepted meaning, a whitelist auxiliary meaning, or one of my `meaning_synonyms`. Blacklisted auxiliary meanings are always wrong.
  - Typo tolerance when there's no exact match: Levenshtein distance ≤ 1 for accepted answers of 4–7 characters, ≤ 2 for 8 or more, and none for 3 or fewer. Show "Close enough: <matched answer>". A near-miss that is at least as close to a blacklisted meaning is wrong.
  - If the input is the item's reading (in kana or romaji), shake with "That's the reading. We want the meaning." Other Japanese text shakes with "Answer the meaning in English."
- Empty input shakes and is never graded.

### 5.6 Untag

- On the detail view (graduated items in the review set) and the session end screen (newly graduated items), a "Remove 復習 tag" button opens a confirmation dialog showing the reading note before and after.
- The transform (a pure, tested function) removes every occurrence of the tag (including NFKC-compatible forms), drops lines that held only the tag, collapses spaces left by the removal and runs of blank lines, and trims. Lines without the tag are left untouched.
- On success, update the cached study material and remove the item from the target set. On 401 or 403, explain that the token needs the `study_materials:update` permission and link to the WK API token settings page. If the tag is also in the meaning note, the dialog says only the reading note is changed.

## 6. Scheduling

This is not a full SRS. The goal is to surface shaky items more often.

**Per-item stats**, stored in IndexedDB and keyed by `subject_id`:

```ts
interface ItemStats {
  subjectId: number;
  timesReviewed: number;   // sessions in which the item was completed
  timesCorrect: number;    // sessions passed
  timesIncorrect: number;  // sessions failed
  streak: number;          // consecutive passed sessions on distinct days
  lastReviewedAt: string | null;
  lastStreakDay: string | null; // YYYY-MM-DD (local), prevents same-day streak inflation
}
```

**Session selection:** from the target set, order by
1. never reviewed first,
2. then lowest streak,
3. then oldest `lastReviewedAt`.

Take `sessionSize` items and shuffle within the selection.

**Within a session:**
- Shuffle all prompts, keeping an item's two prompts at least 2 positions apart (never adjacent) where possible.
- A missed prompt is reinserted 3–5 positions later (2–4 other prompts come before it again), or at the end if fewer remain.
- An item **passes** the session if every one of its prompts was answered correctly with no misses. An item with any miss **fails**, even though it was eventually completed. A retried (Backspace) answer doesn't count as a miss.

**After a session completes** (finishing it, or ending it early, which counts only its finished items):
- **Pass**: if `lastStreakDay` isn't today, increment `streak` and set `lastStreakDay` to today.
- **Fail**: reset `streak` to 0.
- An item is a **graduation candidate** when `streak ≥ graduationThreshold`.

> **See §11.** With review history, `ItemStats` becomes a cache derived from the review log, and it gains a few fields.

## 7. Data persistence

- **localStorage**: `wkb.token`, `wkb.settings`.
- **IndexedDB** keys:
  - `studyMaterials` (map by subject_id, including the study material `id` needed for PUT)
  - `subjects` (map by id, with `type` and a `fetchedAt` timestamp)
  - `targetIds`
  - `taggedNotBurnedIds`
  - `assignments` (status per tagged subject: `srs_stage`, `burned_at`, `resurrected_at`, `hidden`)
  - `lastSyncedAt`
  - `cacheOwner` (username the cache belongs to)
  - `version` (schema version, with a simple migration hook; 2 since §11)
- **IndexedDB database `wkb-history`** (via `idb`, §11.2): the `sessions` and `reviewEvents` stores, the `stats` store (the derived stats cache, keyed by subject_id; it moved here from idb-keyval so an answer and its stats update share one transaction), and a `meta` store for the pre-history `baseline` and `migratedAt`.
- **Export/import**: export writes format v2 (§11.6). Import validates the file, skips malformed entries, accepts v1 and v2, and merges without duplicates. v1 stats merge into the baseline: per item, the record with the later `lastReviewedAt` wins (ties go to more `timesReviewed`), so importing an old backup never erases newer history.

## 8. Project structure

```
src/
  api/        client.ts (fetch wrapper: headers, pagination, spacing, 429 retry), endpoints.ts
  sync/       sync.ts, useSync.ts
  logic/      answers.ts, tag.ts, scheduler.ts, history.ts, progress.ts, markup.ts, statsio.ts, time.ts, subject.ts
              ← pure, unit tested
  store/      db.ts (idb-keyval caches, migrations), history.ts (idb review-history database), settings.ts
  ui/         Settings, Guide, Dashboard, SyncPanel, ProgressPanel, ItemList, ItemDetail, SubjectInfo,
              Readings, ContextSentences, Markup, SubjectGlyph, Quiz, SessionEnd, UntagButton,
              HistoryPage, SessionDetail, ItemHistory, HistoryLine, ResultDots, RelTime
  styles/     theme.css
  App.tsx, main.tsx
.github/workflows/deploy.yml   ← test, build, and deploy to GitHub Pages
```

## 9. Non-goals

- Radicals.
- Submitting reviews to WaniKani or resurrecting items through the API. Resurrection happens on the WK website, and the app just links there.
- Multi-device sync or any backend. Hosting stays static; review history lives in each browser (export/import moves it).

## 10. Milestones

All complete.

1. **Scaffold and API client.** Token settings screen, `/user` validation, fetch wrapper with pagination, rate limits, and 429 handling.
2. **Sync.** The §5.2 flow with progress and summary, cached in IndexedDB, with incremental sync.
3. **Dashboard, item list, and detail view** (§5.3), with markup rendering.
4. **Answer checking** (§5.5) with Vitest coverage.
5. **Quiz and scheduler** (§5.4, §6), including stats updates, the session end screen, keyboard-only operation, and an injectable clock for streak tests.
6. **Untag** (§5.6), with confirmation and permission-error handling.
7. **Polish.** Theme toggle, stats export and import, empty states (no token, first sync, no tagged items, all graduated), and responsive layout.
8. **Review history** (§11). Event logging, the storage migration, last-reviewed displays, item history, the History page, and export v2.
   *Done when:*
   - Quitting mid-session still leaves the answered prompts in the history.
   - Deleting the `stats` cache and running a rebuild gives identical stats.
   - An item's detail view shows each past session with what I typed.
   - The History page heatmap matches the days I actually reviewed.
   - A v1 export still imports.

## 11. Review history

### 11.1 Goals

- See **when I last reviewed** each item, and when I last did any session at all.
- Keep a **full history** of every answer: which session it was in, what I typed, and whether it was right. This lets me spot items I keep getting wrong in the same way (for example, always typing the on'yomi).
- History must survive a session I abandon partway through. Every answer is written to storage when it happens, not at session end.

### 11.2 Data model

This adds the `idb` package, which is approved. History needs real object stores with indexes, which `idb-keyval`'s single-value keys can't do efficiently. Keep `idb-keyval` for the existing simple keys, or migrate everything to `idb`, whichever is cleaner.

**As built:** `idb-keyval` keeps the cached WaniKani data. A separate `idb` database, `wkb-history`, holds `sessions`, `reviewEvents`, and the `stats` cache, so an answer and its stats update can share one transaction.

**Store `sessions`**, keyPath `id`:

```ts
interface SessionRecord {
  id: string;                 // crypto.randomUUID()
  startedAt: string;          // ISO 8601
  endedAt: string | null;     // null while in progress or if abandoned
  status: 'in_progress' | 'completed' | 'abandoned';
  subjectIds: number[];       // items selected for this session
  passedIds: number[];        // filled in on completion
  failedIds: number[];
  promptsAnswered: number;
  firstTryCorrect: number;    // prompts correct on first attempt
  settingsSnapshot: { sessionSize: number; graduationThreshold: number };  // as built: quizMeaning was removed
}
```

**Store `reviewEvents`**, keyPath `id`, append-only:

```ts
interface ReviewEvent {
  id: string;
  sessionId: string;
  subjectId: number;
  promptType: 'reading' | 'meaning';
  answeredAt: string;         // ISO 8601
  input: string;              // what I typed, after kana conversion
  outcome: 'correct' | 'close' | 'incorrect' | 'retried';  // as built: see the retry note below
  retriedOutcome?: 'correct' | 'close' | 'incorrect'; // what a retried answer was graded before the retry
  attempt: number;            // 1 = first time this prompt was shown in the session
}
```

- Indexes on `reviewEvents`: `bySubject` (`subjectId`), `bySession` (`sessionId`), `byAnsweredAt` (`answeredAt`).
- Index on `sessions`: `byStartedAt`.
- A "wrong reading type" shake is **not** an event, since it isn't an answer. Each `ReviewEvent` is one submitted answer.
- `overridden` means I marked an incorrect answer as correct. Write it as an `incorrect` event, then **update that event in place** to `overridden`, so the log shows what happened. This is the only allowed mutation of an event.
- **As built:** there is no "mark correct" override; Backspace-retry (§5.4) replaced it and works after correct answers too. So the one allowed mutation is **graded → `retried`**: the answer is written as graded when submitted, and Backspace updates it in place to `retried`, keeping the original grade in `retriedOutcome`. Retried answers don't count toward accuracy, misses, or pass/fail, but they still move `lastReviewedAt`, since I did see the item.

**Extended `ItemStats`**, which is now a derived cache:

```ts
interface ItemStats {
  // existing fields from §6, plus:
  firstReviewedAt: string | null;
  lastResult: 'pass' | 'fail' | null;   // outcome of the most recent completed session
  sessionsCompleted: number;
  sessionsPassed: number;
  recentResults: ('pass' | 'fail')[];   // last 10 completed sessions, newest last
}
```

- `lastReviewedAt` is updated on **every answer**, including in sessions that later get abandoned, because it means "the last time I saw this item".
- **As built:** before §11, `timesReviewed` and `timesCorrect` already counted sessions, not answers, so they keep that meaning, and the migration seeds `sessionsCompleted` and `sessionsPassed` from them.
- Streaks and pass/fail counts change only when a session is **completed**, the same as in §6.
- Write `rebuildStats(events, sessions): Map<number, ItemStats>` as a pure, tested function in `logic/history.ts`. Use it after import and from a "Rebuild stats from history" button in settings. Normal answers update the stats incrementally; the rebuild function is the source of truth for what "correct" stats look like, and tests should check that incremental updates match it.

### 11.3 Session lifecycle

1. On **start**, write a `SessionRecord` with `status: 'in_progress'`.
2. On **each answer**, write the `ReviewEvent` and update the item's `lastReviewedAt` and counters in the same IndexedDB transaction.
3. On **completion**, set `endedAt`, `status: 'completed'`, the pass/fail lists, and the totals, and apply the §6 streak rules. **As built:** "End session" (or leaving the quiz from the nav) also completes the session, with only its finished items in the pass/fail lists. Closing the tab is what leaves a session `in_progress`.
4. On **app load**, any `in_progress` session older than 2 hours is marked `abandoned`, with `endedAt` set to its last event's time. If an `in_progress` session is newer than that, offer "Resume session" or "Discard". Discarding marks it abandoned; its events are kept either way.

### 11.4 UI

**Last reviewed everywhere:**
- Show times relative ("3 days ago", "2 months ago") with the absolute local date and time in a tooltip. Use `Intl.RelativeTimeFormat`, not a library.
- **Item list**: add sortable "Last reviewed" and "Times reviewed" columns. Never-reviewed items show "Never" and sort first when sorting ascending. (As built, the "Times reviewed" column header reads "Reviews" to fit the table.)
- **Item detail and quiz answer reveal**: show a short line like "Last reviewed 5 days ago · 7 sessions · 71% pass".
- **Dashboard**: show "Last session: 2 days ago (18/20 passed)", plus a count of items not reviewed in 30 or more days. (As built, that count leaves out never-reviewed items, which the progress chart already shows. The time moved into a separate "Last review" tile (§5.3), so the line reads "Last session: 18/20 passed". An unfinished recent session appears here as a Resume / Discard banner.)

**Item history**, a section in the item detail view:
- A strip of up to the last 10 session results as pass/fail dots, newest on the right.
- A table of sessions newest first: date, pass or fail, and every answer for that item in that session (prompt type, what I typed, outcome). Wrong answers stand out visually.
- A "Common mistakes" line listing my wrong answers that occurred 2 or more times, with counts (for example "せい ×3").

**History page**, a new top-level view (the **History** tab):
- A calendar heatmap of review days for the last 12 months, coloured by prompts answered. Clicking a day filters the session list to that day.
- A session list, newest first: date and time, duration, items, pass count, first-try accuracy, and status. Abandoned sessions are shown muted. Clicking a session opens its detail.
- **Session detail**: each item in the session with its pass/fail result and all its answers in order. Clicking an item opens the item detail view.
- An accuracy-over-time line chart showing first-try accuracy per completed session, with a rolling average over 5 sessions.
- Draw the charts and heatmap as hand-written inline SVG components. Don't add a chart library.
- Use the device's local time zone for day grouping. Store everything in UTC ISO strings.

### 11.5 Migration

- Bump the schema version. The migration creates the new stores and adds the new `ItemStats` fields with empty or derived defaults.
- There's no way to reconstruct history from before the migration. Existing `lastReviewedAt` and streak values are kept as they are, and item history starts from the migration date. The item history shows "History before <date> wasn't recorded" when `timesReviewed` is greater than the number of logged events.
- **As built:** that note shows when the item has pre-migration reviews in the baseline. `timesReviewed` counts sessions while events count answers, so comparing the two numbers directly wouldn't work.
- `rebuildStats` must not wipe those pre-migration values. When there are no events before the migration date, it starts from the migrated baseline.

### 11.6 Export and import

- Export format v2: `{ version: 2, exportedAt, stats, sessions, reviewEvents, baseline }`, where `baseline` holds the pre-migration stats from §11.5. (As built, it also keeps the `format: "wanikani-burned-stats"` marker from v1, so other JSON files are rejected.)
- Import accepts v1 (stats only) and v2. Importing merges by ID and doesn't duplicate. After import, run `rebuildStats`. (As built: v1 stats merge into the baseline. When the same session appears twice, completed beats abandoned beats in progress; when the same answer appears twice, the `retried` version wins.)
- Storage size isn't a concern at this scale. A few hundred items reviewed daily for years is still only a few MB, so keep the full history with no pruning.

### 11.7 Tests

`logic/history.ts` needs coverage for:
- `rebuildStats`: completed vs abandoned sessions, the override flow (as built: the retry flow), same-day streak rule, and baseline handling.
- Detecting common mistakes.
- Grouping by local day across a DST change. Use an injectable clock and time zone.
- Round-tripping an export through import: v1 into v2, and v2 into v2 without duplicates.
