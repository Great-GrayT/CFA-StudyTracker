---
title: Coach bank writer format
type: spec
module: apps/backend/src/core/coach-bank/bank
updated: 2026-12-11
status: draft
---

## Purpose

This folder holds the coach fragment bank: one JSON file per writer slice,
`s01.json` to `s12.json`. The selector picks fragments by facts and the
composer joins them into the four message fields. No model runs at send time,
so every line here ships exactly as written. `example.json` is a worked,
valid file; it is skipped by `--full`.

## Methods

### Bank file

- in: `{ "slice": "s09", "fragments": [ ... ] }`. `slice` must equal the file name.
- out: fragments the engine loads at boot.
- errors: any validator error blocks the merge.
- notes: one fragment per object, every field below. Ids are
  `<slice>.<role short>.<topic>.<nnn>`, lowercase, three digit counter, unique
  across the whole bank.

```json
{ "id": "s09.ack.q-accuracy.017", "role": "workAck", "family": ["F3","F4"],
  "tier": "contextual", "weight": 4, "tone": ["dry"],
  "criteria": [{"fact":"qToday","op":"gte","value":"10-29"},
               {"fact":"accTrend","op":"eq","value":"lift"}],
  "mentions": ["qToday", "accTrend"],
  "text": "{qToday} questions and the week is trending up. Suspicious." }
```

| Field | Rule |
|---|---|
| `id` | as above |
| `role` | `subject`, `opener`, `observation`, `workAck`, `insight`, `suggestion`, `closer`, `callback` |
| `family` | non-empty list of `F1`..`F7`, only families your slice owns |
| `tier` | `filler` (always eligible fallback), `contextual` (gated), `milestone` (once per plan; s06, s07, s12 only) |
| `weight` | integer 0..9, author preference |
| `tone` | non-empty list of `dry`, `warm`, `sharp`, `gentle`; two fragments in one message must share a tag |
| `criteria` | list of `{fact, op, value}`, all must pass; `[]` means always eligible |
| `mentions` | facts the text states; blocks repeats later the same day |
| `text` | the copy, vars in `{braces}` |
| `form` | opener only: `plain` (default), `question` (must contain "?"), `quote` (a bent famous line) |
| `shapes` | optional list restricting which shapes may use the fragment |

### Validate command

```
cd apps/backend
npx tsx scripts/coach-bank-validate.ts --file src/core/coach-bank/bank/s09.json
npx tsx scripts/coach-bank-validate.ts --full
```

Per-file mode runs the schema, criteria against the fact catalogue, vars,
lengths, copy rules, duplicate ids, exact and near duplicates (trigram
Jaccard >= 0.55, same role) and a trial render, then prints progress against
the slice target. `--full` adds cross-file duplicates, the outcome count per
family (fails under 5,000) and the per-vector floors. Exit code 1 means errors.

## Logic

### Criteria

`op` is `eq`, `in`, `gte`, `lte` or `absent`. `in` takes an array of two or
more buckets. `gte`/`lte` only work on ordinal facts and compare bucket order.
`absent` takes no value and only applies to facts that may be absent. Boolean
facts take JSON `true`/`false`, never strings. `weather` holds several tags at
once: `eq` means "includes", `in` means "includes any". Never test `family`;
the `family` field does that. Ledger facts: `said.<fact>` (boolean, the fact
was already mentioned today) and `saidShape.<shape>` (`0`, `1`, `2`).

```json
{"fact":"hasCity","op":"eq","value":true}
{"fact":"timeBand","op":"in","value":["evening","late"]}
{"fact":"coverage","op":"gte","value":"50-75"}
{"fact":"mind","op":"eq","value":"recovery"}
{"fact":"mockAgo","op":"lte","value":"1"}
{"fact":"said.weather","op":"eq","value":true}
```

Criteria that contradict each other, or that cannot occur in one of the
fragment's families (for example `key` `D_DONE` in `F1`), are errors.

### Fact catalogue

Source of truth: `facts.ts`. Shapes: `stat-callout`, `question`, `one-liner`,
`reflection`, `micro-task`, `quote-riff`, `two-things`, `callback`.

| Fact | Kind | Buckets in order |
|---|---|---|
| `key` | enum | the 51 DialogueKeys |
| `slot` | enum | `prescription` `midday` `nudge` `debrief` `extra` |
| `sendIndex` | ordinal | `0` `1` `2` `3` `4` `5` `6` `7` `8` `9` `10` `11` |
| `sendsToday` | ordinal | `3` `4` `5` `6` `7` `8` `9` `10` `11` `12` |
| `timeBand` | ordinal | `dawn` `morning` `midday` `afternoon` `evening` `late` |
| `weekday` | ordinal | `mon` `tue` `wed` `thu` `fri` `sat` `sun` |
| `weekend` | bool | `false` `true` |
| `season` | enum | `winter` `spring` `summer` `autumn` |
| `daylight` | ordinal, may be absent | `short` `mid` `long` |
| `afterDark` | bool, may be absent | `false` `true` |
| `weather` | set | `rain` `snow` `storm` `heat` `cold` `clear-warm` `dark-early` `none` |
| `temp` | ordinal, may be absent | `freezing` `cold` `mild` `warm` `hot` |
| `hasCity` | bool | `false` `true` |
| `horizon` | ordinal | `far` `mid` `near` `imminent` `final-week` `exam-eve` `exam-day` `past` |
| `phase` | ordinal | `build` `consolidate` `sharpen` |
| `stage` | ordinal | `steps-1-2` `steps-3-4` `mock-window` |
| `holiday` | enum | `none` `starts-tomorrow` `mid-break` `last-day` `first-day-back` |
| `streak` | ordinal | `on-track` `slip` `drifting` `serious` `crisis` |
| `dayShape` | enum | `rest` `light` `normal` `heavy` `catch-up` |
| `logging` | ordinal | `nothing` `off-plan` `partial` `complete` `over` |
| `behind` | ordinal | `0` `1-2` `3-6` `7+` |
| `coverage` | ordinal | `<25` `25-50` `50-75` `75-90` `90+` |
| `belowPass` | bool | `false` `true` |
| `infeasible` | bool | `false` `true` |
| `minutesDone` | ordinal | `0` `1-29` `30-59` `60-119` `120-239` `240+` |
| `minutesRatio` | ordinal | `none` `some` `most` `full` `over` |
| `qToday` | ordinal | `0` `1-9` `10-29` `30-59` `60+` |
| `accToday` | ordinal | `few` `<60` `60-70` `70-80` `80+` |
| `acc7d` | ordinal | `few` `<60` `60-70` `70-80` `80+` |
| `accTrend` | ordinal, may be absent | `dip` `flat` `lift` |
| `reviewsDone` | ordinal | `0` `1-2` `3+` |
| `reviewsOwed` | ordinal | `0` `1-2` `3+` |
| `stepToday` | enum | `s1` `s2` `s3` `s4` `s5` `none` |
| `stepPassedToday` | ordinal | `0` `1` `2+` |
| `readingsDone` | ordinal | `0` `1` `2+` |
| `weekRatio` | ordinal | `<0.5` `0.5-0.9` `0.9-1.1` `>1.1` |
| `mockAgo` | ordinal | `0` `1` `2-7` `8+` `never` |
| `mockBand` | ordinal, may be absent | `<60` `60-70` `70+` |
| `confToday` | ordinal | `none` `low` `mid` `high` |
| `postponedToday` | ordinal | `0` `1` `2+` |
| `postponed7d` | ordinal | `0` `1-2` `3-4` `5+` |
| `lateSession` | bool | `false` `true` |
| `noteTone` | enum | `none` `negative` `positive` `neutral` |
| `activeStreak` | ordinal | `0` `1-2` `3-4` `5-9` `10+` |
| `bestStreak` | bool | `false` `true` |
| `mind` | enum | `frustration` `fatigue` `recovery` `overloaded` `drifting` `flow` `momentum` `steady` |
| `coachTone` | enum | `gentle` `standard` `sharp` |
| `lastShape` | enum | `stat-callout` `question` `one-liner` `reflection` `micro-task` `quote-riff` `two-things` `callback` `none` |


### Vars

`{name}` is banned (it renders the email address today), as are `{stage}`
and `{extraReason}` (raw codes). A var that states a fact needs that fact in
`mentions`. A guarded var needs criteria that pin the fact, so the var never
renders as zero or unknown. Lengths are measured on the render with these
samples.

| Var | Sample | Add to mentions | Criteria must pin |
|---|---|---|---|
| `{daysToExam}` | 42 | `horizon` |  |
| `{streak}` | 3 | `streak` | `streak` to slip, drifting, serious, crisis |
| `{todayMinutes}` | 90 |  |  |
| `{taskCount}` | 4 |  |  |
| `{n}` | 3 |  |  |
| `{coveragePercent}` | 63 | `coverage` |  |
| `{finishDate}` | 14 May |  |  |
| `{requeueCount}` | 2 |  |  |
| `{droppedCount}` | 2 |  | `slot` to prescription |
| `{firstTask}` | Time Value of Money (practice) |  |  |
| `{offPlanCount}` | 3 |  | `logging` to off-plan |
| `{offPlanTopic}` | Derivatives |  | `logging` to off-plan |
| `{restDays}` | 5 | `holiday` | `holiday` to starts-tomorrow, mid-break, last-day, first-day-back |
| `{dayOfBlock}` | 2 | `holiday` | `holiday` to mid-break, last-day |
| `{daysBehind}` | 4 | `behind` | `behind` to 1-2, 3-6, 7+ |
| `{overdueList}` | Ethics step 2 and FRA step 1 | `behind` | `behind` to 1-2, 3-6, 7+ |
| `{readiness}` | 48 | `coverage` |  |
| `{readinessPlan}` | 55 | `coverage` |  |
| `{city}` | Lisbon | `hasCity` | `hasCity` to true |
| `{weekdayName}` | Tuesday | `weekday` |  |
| `{slotTime}` | half six |  |  |
| `{earlierSlot}` | this morning |  | `sendIndex` to 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 |
| `{earlierSlotTime}` | half six |  | `sendIndex` to 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 |
| `{tempC}` | 4 | `temp` | `temp` to freezing, cold, mild, warm, hot |
| `{daylightHours}` | 8.5 | `daylight` | `daylight` to short, mid, long |
| `{minutesDone}` | 75 | `minutesDone` | `minutesDone` to 1-29, 30-59, 60-119, 120-239, 240+ |
| `{qToday}` | 24 | `qToday` | `qToday` to 1-9, 10-29, 30-59, 60+ |
| `{accToday}` | 72 | `accToday` | `accToday` to <60, 60-70, 70-80, 80+ |
| `{acc7d}` | 68 | `acc7d` | `acc7d` to <60, 60-70, 70-80, 80+ |
| `{accDelta}` | 12 | `accTrend` | `accTrend` to dip, lift |
| `{reviewsDone}` | 2 | `reviewsDone` | `reviewsDone` to 1-2, 3+ |
| `{reviewsOwed}` | 3 | `reviewsOwed` | `reviewsOwed` to 1-2, 3+ |
| `{stepLabel}` | practice questions | `stepToday` | `stepToday` to s1, s2, s3, s4, s5 |
| `{stepsPassed}` | 2 | `stepPassedToday` | `stepPassedToday` to 1, 2+ |
| `{readingsDone}` | 1 | `readingsDone` | `readingsDone` to 1, 2+ |
| `{weekPercent}` | 85 | `weekRatio` |  |
| `{mockScore}` | 64 | `mockBand` | `mockBand` to <60, 60-70, 70+ |
| `{mockDaysAgo}` | 3 | `mockAgo` | `mockAgo` to 2-7, 8+ |
| `{postponed7d}` | 4 | `postponed7d` | `postponed7d` to 1-2, 3-4, 5+ |
| `{activeStreak}` | 6 | `activeStreak` | `activeStreak` to 1-2, 3-4, 5-9, 10+ |

### Lengths, after the sample render

| Role | Max chars |
|---|---|
| subject | 60, unique within its family |
| opener | 110 |
| observation, workAck, insight, callback | 120 |
| suggestion, closer | 40 (the close field is a button label) |

Composed fields: opening <= 170, pressure <= 200, close <= 40, and the first
180 chars of opening plus pressure stand alone as the push body. Keep
`{firstTask}` out of closers and suggestions: real titles run 30 chars or more.

### Copy rules

- No em dash, en dash, double hyphen, spaced hyphen used as a dash, or emoji.
- No digits outside vars. No ALL CAPS words except CFA, LOS, EOC and the
  other acronyms in `schema.ts`.
- British spelling. No leftover braces. No double spaces.
- No guilt or give-up phrases, never quote a user's note, never name a
  feeling ("you seem tired"). Name behaviour instead.
- F7 fragments: tone includes `warm` or `gentle`, no pressure criteria
  (`behind`, `streak`, `coverage` and the rest in `facts.ts`), never
  `stat-callout`.
- Callbacks need a `said.*` or `saidShape.*` criterion.
- Voice: the theatrical, delighted coach, first person "I", short
  declaratives. Bent famous quotes only in openers with `form: quote`.

### Slice ownership

| File | Slice | Owns | Target |
|---|---|---|---|
| `s01.json` | S1 | F1 subject, opener, closer | 40 / 40 / 24 |
| `s02.json` | S2 | F2 subject, opener, closer | 40 / 40 / 24 |
| `s03.json` | S3 | F3 subject, opener, closer | 60 / 60 / 30 |
| `s04.json` | S4 | F4 subject, opener, closer | 40 / 40 / 24 |
| `s05.json` | S5 | F5 subject, opener, closer | 40 / 40 / 24 |
| `s06.json` | S6 | F6 all roles incl. 150 cores | 254 |
| `s07.json` | S7 | F7 all roles, warm, 150 cores, 24 suggestions | 278 |
| `s08.json` | S8 | observation, F1 to F5: city, time band, weekday, season, daylight, weather, temp | 360 |
| `s09.json` | S9 | workAck, F1 to F5: minutes, questions, accuracy, reviews, steps, readings, mocks | 360 |
| `s10.json` | S10 | insight, F1 to F5: 8 `mind` states, mock aftermath, confidence, streak records | 360 |
| `s11.json` | S11 | suggestion, F1 to F5: micro-tasks by step, state, time left | 240 |
| `s12.json` | S12 | callback F1 to F5 (120), milestone one-shots of any role F1 to F5 (60) | 180 |

Families: F1 morning plan, F2 morning recovery, F3 in-day, F4 debrief good,
F5 debrief short, F6 rest and holiday, F7 endgame. Floors per fact vector:
F3 needs 12 subjects, 12 openers and 24 cores eligible; the rest need 10
each, so write enough `filler` fragments with empty criteria.

## Data flow

- writer -> sNN.json -> `coach-bank-validate --file` -> critics -> merge
- bank/*.json -> `coach-bank-validate --full` -> counts, floors -> gaps back to the owning slice
- bank/*.json -> engine index.ts (load, validate, cache) -> select -> compose -> send

## Dependencies

- `../schema.ts`: zod schema, roles, vars, length limits, slices.
- `../facts.ts`: fact catalogue and criteria checks.
- `../validate.ts`: the script critics.
- zod.

## Related

- [Coach dialogue network, offline-authored fragment bank and salience selector](../../../../../../docs/superpowers/specs/2026-12-11-coach-dialogue-network-design.md): the design this folder implements.
