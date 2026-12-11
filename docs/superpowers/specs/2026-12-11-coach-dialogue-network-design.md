---
title: Coach dialogue network, offline-authored fragment bank and salience selector
type: spec
module: apps/backend/src/core/coach-bank
updated: 2026-12-11
status: draft
---

## Purpose

Replace the coach's line pick (`pool[variantIndex(localDate)]`, about 5 lines
per key, the same line for every plan on a date) with a fact-driven selector
over a fragment bank written offline by a network of writer and critic agents.
No LLM runs at send time.

Goals: no message text repeats within a local day; every send reads the day's
earlier sends; copy knows city, local time, weekday, season, daylight,
weather, real work done and a coarse inferred state; at least 5,000 distinct
outcomes per situation family, counted before variable substitution.

Non-goals: changing slot timing (`messagesFor`, `daySlots`), transport,
push, the email layout or the four output fields.

Anti-goals: word-swap variety that reads identical (Compton's oatmeal);
telling the user what they feel; guilt copy ("we noticed you were away").

## Approaches

- **A, chosen.** Valve-style salience matching (Ruskin, GDC 2012) per
  fragment role, composed by a shape template, with a persisted utterance
  ledger. Facts are the only interface; sends write facts back.
- B, rejected. Bigger whole-message pools per DialogueKey. 5,000 hand lines
  per family is 35,000 lines, and they cannot reference today's earlier sends.
- C, rejected. Ungated Tracery grammar. Cheap scale, but random expansion
  ships nonsense and has no agreement with facts.

## Fact query

Built once per run in `buildCoachContext` by a pure `buildFacts()`. Every
fact is a string bucket, a number, or a boolean. Fragments test buckets, never
raw numbers; raw numbers go to `vars`.

| Fact | Buckets / type | Source |
|---|---|---|
| `family` | F1..F7 (below) | from `dialogueFor` key |
| `key` | 51 DialogueKeys | `coach-dialogue.ts:93` |
| `slot`, `sendIndex`, `sendsToday` | slot enum, 0..11, 3..12 | `daySlots` |
| `timeBand` | dawn <7, morning 7-11, midday 11-14, afternoon 14-17, evening 17-21, late 21+ | `DaySlot.hour` |
| `weekday`, `weekend` | mon..sun, bool | `localDate` |
| `season` | winter, spring, summer, autumn (flipped if `latitude < 0`) | month + `plan.latitude` |
| `daylight` | short <9.5 h, mid, long >15 h | `Observation.daylightHours` |
| `afterDark` | bool: slot time > 12:00 + daylight/2 | derived |
| `weather` | existing 7 tags, plus `none` when unknown | `core/weather.ts:415` |
| `temp` | freezing <=0, cold <=3, mild, warm >=20, hot >=30 | `tempMaxC` (now dropped, keep it) |
| `hasCity` | bool (`{city}` var only when true) | `plan.city` |
| `horizon`, `phase`, `stage`, `holiday` | existing enums | `coach-state.ts` |
| `streak`, `dayShape`, `logging` | existing enums | `coach-state.ts` |
| `behind` | 0, 1-2, 3-6, 7+ days | `daysBehind` |
| `coverage` | <25, 25-50, 50-75, 75-90, 90+ | projection |
| `belowPass`, `infeasible` | bool | existing |
| `minutesDone` | sum of `actualMinutes ?? workMinutes` + `answerReviewMinutes`, today | `PlanTask` (schema 272), new select |
| `minutesRatio` | none 0, some <0.5, most <1, full <1.2, over >=1.2 of planned | derived |
| `qToday`, `accToday` | few <10, then <60, 60-70, 70-80, 80+ | `StudyLogEntry` today |
| `acc7d`, `accTrend` | dip <= -10 pts, flat, lift >= +10 (both sides need >=10 q) | `StudyLogEntry` last 7 days |
| `reviewsDone`, `reviewsOwed` | 0, 1-2, 3+ | `answerReviewDone`; `deriveState().s2/s4.pendingAnswerReview` |
| `stepToday` | s1..s5 with most minutes today, or none | `projection.daily[today].byStep` |
| `stepPassedToday` | 0, 1, 2+ module-steps passed | `deriveState` with and without today's records |
| `readingsDone` | 0, 1, 2+ step-1 completions today | same diff |
| `weekRatio` | <0.5, 0.5-0.9, 0.9-1.1, >1.1 | `projection.daily` Mon..today |
| `mockAgo`, `mockBand` | 0, 1, 2-7, 8+, never; <60, 60-70, 70+ | `MockExam` latest |
| `confToday` | low (mean <= 2 of 5), mid, high (>= 4), none | `StudyLogEntry.confidence`, `StepDeclaration.confidence` |
| `postponedToday`, `postponed7d` | 0, 1, 2+ / 0, 1-2, 3-4, 5+ | `PlanTask.postponedFrom` |
| `lateSession` | bool: first record today after the nudge hour | first `StudyLogEntry.createdAt` today |
| `noteTone` | none, negative, positive, neutral | offline keyword lexicon over today's `note` |
| `activeStreak` | 0, 1-2, 3-4, 5-9, 10+ consecutive study days | `ProgressSnapshot` (new query) |
| `bestStreak` | bool: `activeStreak` equals lifetime best and >= 5 | same |
| `mind` | one of the states below | derived |
| `said.<fact>` | bool: fact already mentioned today | ledger |
| `saidShape.<shape>` | 0, 1, 2 | ledger |
| `lastShape` | shape enum | ledger |

### Inferred state (`mind`)

Each rule is a boolean; `mind` is the first true one in this order. Behaviour
only. The value drives tone; copy names behaviour ("three low-confidence ticks"),
never a feeling ("you seem stressed").

1. `frustration`: (`accTrend=dip` and `confToday=low`) or `noteTone=negative`
   or (`mockAgo` in 0,1 and `mockBand=<60`) or (`postponedToday=2+` and `accToday=<60`).
2. `fatigue`: last 3 days' minutes >= 1.3 x planned and (`accTrend=dip` or
   `confToday=low`); or `lateSession` on 2 of the last 3 study days; or `minutesDone > 240`.
3. `recovery`: `activeStreak=1-2` and the gap before it was >= 2 missed days.
4. `overloaded`: `infeasible`, or (`dayShape=heavy` and `behind` >= 3-6), or `postponed7d=5+`.
5. `drifting`: `postponed7d` >= 3-4, or `streak` in drifting/serious/crisis, or
   (`minutesRatio=none` at a nudge or later on a non-rest day).
6. `flow`: `activeStreak` >= 3-4 and yesterday `full` or `over` and
   (`accToday=80+` or `accTrend=lift`).
7. `momentum`: `activeStreak` >= 5-9 or `weekRatio` >= 0.9-1.1.
8. `steady`: default.

`frustration`, `fatigue` and `overloaded` force softer shapes and a smaller
ask in the suggestion role. A user setting `coachTone` (gentle, standard,
sharp) becomes a fact too, and frequency stays under `coachSchedule`.

## Rules and scoring

A fragment's criteria are Ruskin-style: a list of `{fact, op, value}` with
`op` in `eq, in, gte, lte, absent`. All must pass. `gte`/`lte` compare bucket
order from the fact registry.

Per role, among eligible fragments:

`score = 1000*tier + 10*specificity + weight - penalty`

- `tier`: milestone 2, contextual 1, filler 0. A milestone fires once per plan.
- `specificity`: criteria count (salience: most specific wins).
- `weight`: author value 0..9.
- `penalty`: sum over the 30-day ledger of `20 * exp(-ageDays / tau)`, tau by
  role (subject 10, opener 7, core 14, suggestion 5, closer 3).

Pick by seeded weighted choice among the top 5 scores, so specificity leads
without freezing on one fragment. If every candidate is hard-blocked, take the
least recently used, so a send never fails.

**Mapping.** `dialogueFor(slot, state)` stays and its key becomes a fact.
Families group keys:

- F1 morning plan: P_NORMAL, P_LIGHT, P_HEAVY, P_STAGE_*
- F2 morning recovery: P_SLIP, P_DRIFT, P_SERIOUS, P_CRISIS, P_LIGHT_*, P_HEAVY_BEHIND, P_CATCHUP_*
- F3 in-day: N_*, M_MIDDAY_MOCK, X_*
- F4 debrief good: D_DONE, D_DONE_COMEBACK, D_OVER, D_REST_BONUS
- F5 debrief short: D_LOST_*, D_PARTIAL*, D_OFF_PLAN*, D_PLAN_DOES_NOT_FIT
- F6 rest and holiday: P_REST_*, P_HOLIDAY_AHEAD, P_BACK_*
- F7 endgame: P_FINAL_WEEK*, P_EXAM_EVE, P_EXAM_DAY, P_PAST, N_FINAL_WEEK, D_EXAM_EVE

`EmailSend.dialogueKey` is still written; the P_PAST once-only rule is unchanged.
F7 keeps the warm voice: its fragments may not carry pressure criteria and
its shapes exclude `stat-callout`.

## Composition

Roles: `subject`, `opener`, `observation` (place, time, weather), `workAck`
(real work), `insight` (state or performance), `suggestion` (micro-task),
`closer`, `callback` (references an earlier send today). Observation,
workAck and insight are "cores".

A **shape** picks roles and maps them onto the four fixed fields:

| Shape | opening | pressure | close |
|---|---|---|---|
| stat-callout | opener + workAck | insight | closer |
| question | opener (question form) + observation | null | suggestion |
| one-liner | opener | null | closer |
| reflection | observation + insight | workAck | closer |
| micro-task | opener + workAck | null | suggestion |
| quote-riff | opener (bent quote) + insight | workAck | closer |
| two-things | "Two things." + workAck | insight | suggestion |
| callback | callback + workAck | insight | closer |

The subject is always its own role. Shape rules: never the same shape twice
in a row; at most 2 per shape per day; `callback` only from `sendIndex >= 1`.
A fragment declares `mentions` (facts it states); a fact already in
`said.*` today blocks every fragment that mentions it again. Fragments carry
tone tags (`dry`, `warm`, `sharp`, `gentle`) and two fragments in one message
must share at least one tone tag.

### Outcome count

Counted unit: a distinct ordered tuple of fragment ids, before substitution.
The strict "perceptual" floor ignores subject, closer, shape and suggestion,
and counts only `openers x reachable cores` per family, because those carry
the message's sense.

| Family | Openers | Reachable cores (min) | Strict floor |
|---|---|---|---|
| F1, F2, F4, F5 | 40 each | 150 each | 6,000 each |
| F3 in-day | 60 | 150 | 9,000 |
| F6 rest | 40 | 150 | 6,000 |
| F7 endgame | 40 | 150 | 6,000 |
| **Total** | | | **45,000** |

Nominal (all roles, stat-callout, F1): 40 subjects x 40 openers x 50 workAck x
50 insight x 24 closers = 96,000,000; summed over shapes and families it is
about 10^9. Only the strict floor is claimed.

Per fact vector floors, checked by the validator so the day never runs dry:
F3 needs >= 12 eligible subjects, 12 openers and 24 cores; other families
need >= 10 of each (one send a day with a 7-day opener block).

## Memory

New Prisma models:

```prisma
model CoachUtterance {
  id          String   @id @default(cuid())
  planId      String
  localDate   String
  slot        String
  sendIndex   Int
  dialogueKey String
  shape       String
  fragmentIds String[]
  mentions    String[]
  textHash    String
  bankVersion String
  createdAt   DateTime @default(now())
  plan        Plan     @relation(fields: [planId], references: [id], onDelete: Cascade)
  @@unique([planId, localDate, slot])
  @@index([planId, localDate])
}

model CoachMilestone {
  planId     String
  fragmentId String
  localDate  String
  @@id([planId, fragmentId])
}
```

- The utterance is upserted after compose and before send. A retry finds the
  row and re-renders the stored `fragmentIds`, so email and push and every
  retry agree.
- Hard blocks: no fragment id twice in a local day; no `textHash` (rendered,
  vars replaced by names) within 30 days; subject and opener ids blocked 7
  days; closers 2 days.
- `buildCoachContext` loads the last 30 days of utterances. The sweep prunes
  rows older than 45 days.
- Callback fragments carry criteria such as `said.weather=true` or
  `saidShape.question>=1` and vars such as `{earlierSlotTime}` ("half six").

## Deterministic seed

`seed = fnv1a(planId | localDate | slot | sendIndex | bankVersion)` feeds a
mulberry32 RNG. The selector is pure: (facts, ledger, bank, seed) -> fragment
ids. Same inputs give the same message in tests, preview and retries; two
plans on one date now differ.

## Bank format

`apps/backend/src/core/coach-bank/<slice>.json`, one file per writer slice,
plus `facts.ts` (registry: name, buckets in order) and `schema.ts` (zod).

```json
{ "id": "s09.ack.q-accuracy.017", "role": "workAck", "family": ["F3","F4"],
  "tier": "contextual", "weight": 4, "tone": ["dry"],
  "criteria": [{"fact":"qToday","op":"gte","value":"10"},
               {"fact":"accTrend","op":"eq","value":"lift"}],
  "mentions": ["accToday"],
  "text": "{qToday} questions, {accToday}% right. Up on the week. Suspicious." }
```

Copy rules (the critic and validator enforce them):

- No em dash, en dash, "--" or emoji. British spelling. No `{}` left after render.
- Lengths: subject <= 60 chars, unique within its family; opener <= 110;
  each core <= 120; opening field <= 170; pressure <= 200; close <= 40
  (it is a button label, standalone).
- The first 180 chars of opening + pressure must stand alone as the push body.
- Vars only from the registry. `{name}` is banned until a display name exists
  (today it renders the email, `FUNC-coach.ts:541`).
- Numbers only through vars, matching the header and coverage bar.
- No give-up phrases, no guilt, never quote a user's note, never name a feeling.
- Voice: the current theatrical, delighted coach, first person "I", short
  declaratives, bent famous quotes allowed in `opener` only (cap 1 per message).

## Agent network

| Slice | Owns | Target |
|---|---|---|
| S1 | F1 subject, opener, closer | 40 / 40 / 24 |
| S2 | F2 subject, opener, closer | 40 / 40 / 24 |
| S3 | F3 subject, opener, closer | 60 / 60 / 30 |
| S4 | F4 subject, opener, closer | 40 / 40 / 24 |
| S5 | F5 subject, opener, closer | 40 / 40 / 24 |
| S6 | F6 all roles incl. 150 cores | 254 |
| S7 | F7 all roles, warm, 150 cores, 24 suggestions | 278 |
| S8 | observation: city, time band, weekday, season, daylight, weather, temp | 360 |
| S9 | workAck: minutes, questions, accuracy, reviews, steps, readings, mocks | 360 |
| S10 | insight: 8 `mind` states, mock aftermath, confidence, streak records | 360 |
| S11 | suggestion: micro-tasks by step, state, time left | 240 |
| S12 | callback (120) and milestone one-shots (60) | 180 |

Total about 2,600 fragments. Slices own disjoint (family, role) cells; S8 to
S11 own a role across F1 to F5 and gate by `family`.

Loop per slice, batches of 40:

1. Writer (cheap model) gets the fact registry, schema, 20 current lines as
   voice samples, its cell and the coverage gaps reported so far.
2. Script critics: zod schema, criteria against the registry, copy rules,
   lengths, a trial render with sample vars.
3. Agent critics: voice (scored against the samples), overlap (trigram Jaccard
   >= 0.55 against every other slice's accepted fragments), oatmeal (render 20
   messages for one fact vector, flag pairs a reader would call the same).
   Critics rotate: the critic of slice k also reviews slice k+1.
4. Writer revises flagged items; at most 3 rounds, then the item is dropped
   and logged.
5. Coordinator merges, runs the validator, and sends per-vector gaps back to
   the owning slice until all floors pass.

### Validator, `apps/backend/scripts/coach-bank-validate.ts`

- All script critics over the full bank; near-duplicate check across slices.
- Counts per family: strict floor and nominal, printed as the table above; fails
  under 5,000 strict per family.
- Per-vector floors over 20,000 fact vectors sampled from the simulator.
- Simulation: 1,000 synthetic users x 30 days x 12 sends, seeded. Asserts no
  fragment id and no rendered text twice in a day, no `textHash` within 30
  days, no fact mentioned twice a day, shape caps, no render throw.
- Reports dead fragments (never chosen) and dominant ones (> 3 x median use),
  for writers to split or retire.

## Engine plan

Add under `core/coach-bank/`: `facts.ts`, `mind.ts`, `schema.ts`,
`select.ts`, `compose.ts`, `rng.ts`, `index.ts` (load and validate once,
cache, expose `bankVersion`), and the slice JSON files.

Change:

- `lib/FUNC-coach.ts`: `buildCoachContext` selects `actualMinutes`,
  `workMinutes`, `answerReviewMinutes`, `answerReviewDone`, `postponedFrom`;
  today's and 7-day `StudyLogEntry`; latest `MockExam`; `ProgressSnapshot`
  streaks; the 30-day ledger; the raw `Observation`; uses `now` instead of
  voiding it. The send loop composes, upserts `CoachUtterance`, then sends.
- `lib/FUNC-mail-render.ts`: `renderCoachMail` takes a composed `DialogueLine`.
- `core/coach-dialogue.ts`: `dialogueFor` unchanged; `renderDialogue` kept as
  the fallback.
- `prisma/schema.prisma`: the two models and a migration.

Fallback: if the bank fails to load or validate at boot, or compose throws,
log once and render through the old `renderDialogue` path. A flag in
`plan.tuning.coachBank` (default on after rollout) allows a per-plan switch-off.

Tests: `mind.test` (each rule, table-driven); `facts.test` (buckets,
hemisphere season, afterDark); `select.test` (determinism, specificity order,
tier, penalties, LRU fallback, same-day block); `compose.test` (shape caps,
field lengths, four fields, push body); `bank.test` (the validator in quick
mode, 50 users x 30 days, in CI); `FUNC-coach.test` (utterance written, retry
re-renders the same text, corrupt bank falls back). The old 51-key line tests
stay while the fallback exists.

## Related

- [Five-step study engine, new catalogues, Pace page and coach ladder](2026-11-16-step-engine-design.md): source of the step facts and the coach ladder.
- [Email coach design](2026-11-11-email-coach-design.md): the slots, voice and four-field line this spec keeps.
- [Packages, rules and metrics](2026-11-19-packages-rules-metrics-design.md): plan metrics feeding the work facts.
