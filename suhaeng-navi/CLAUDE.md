# 수행 내비 (Suhaeng Navi) — guide for AI agents

A no-build, no-framework web app for Korean middle/high-school students: a photo of a
performance-assessment (수행평가) notice becomes a structured card, a deterministic planner
schedules the work backward from the deadline, and the app reminds the student on time.
Shipped as a claude.ai Artifact (AI via the viewer's Claude account) and as an installable
PWA (`app.html`, AI off).

Core rule of the design — keep it when changing anything:
**AI reads and interprets; code computes; the student confirms.** Never move date math,
scheduling, grading or notification timing into a model call. Never let a prompt write the
student's assignment for them.

## Files and load order

Classic `<script>` tags, **no modules**. All files share one global lexical scope, so:
- order matters (a file may only use globals at call time unless loaded earlier), and
- a duplicate top-level `const`/`let`/`function` name across files is a SyntaxError that
  kills the whole app. Grep before adding a top-level name.

Load order (see `index.html`): `cal → core → ai → ui → fx → member → views1 → views2 →
views3 → study → calview → notify → pwa → main`.

| File | Owns |
|---|---|
| `cal.js` | Calendars, recurrence (`occurrences`: daily, weekdays, weekly, biweekly, monthly, yearly; until/count/exdates), `itemsFor` (day items), `layoutDay`, Korean quick-add parser `parseQuick` |
| `core.js` | Constants, the 15 prompts `P`, date helpers, seed data, `state` + `load`/`save`, `PhotoStore` (IndexedDB), free-time + planner (`freeIntervals`, `buildPlans`, `crunchWeeks`, `paceFactor`) |
| `ai.js` | `initAI` (`claude.use('sample')`), `runAI` (busy/abort/errors), output cleaners (`cleanItem`, `cleanPrivacy`, `cleanChecklist`, `cleanSteps`, …), AI actions |
| `ui.js` | Icons, small HTML helpers, `NAV`, `renderShell`, `SHEETS` + `renderSheet`, `render()` |
| `fx.js` | Appearance (`applyLook`, modes light/dark/natural), **`morph()`** DOM diffing, page-enter motion, sliding pills, ripple, confetti, splash, look settings |
| `member.js` | Plans/tiers + 20 plan features (`has(id)`), membership studio (configure → test-card pay → unlock run → done), status charts, focus timer + sound, member AI tools |
| `views1/2/3.js`, `study.js`, `calview.js` | Screen functions returning `{title, sub, body, actions?, after?}` |
| `notify.js` | `notifPlan` (what to remind, when), `tickNotifs` (delivery), banners, inbox, notification settings |
| `pwa.js` | Service-worker registration, schedule sync for the SW, install sheet, `.ics` export (zipped for the Artifact `downloads` capability) |
| `main.js` | Handler map `H` (merged with `CAL_H`, `NOTI_H`, `FX_H`, `MEM_H`, `STUDY_H`, `PWA_H`), event delegation, capture/save flow, boot |
| `base/views/cal/extra/motion.css` | Tokens and themes (`base`), components, motion/studio/PWA (`motion`, loaded last) |
| `sw.js`, `manifest.webmanifest`, `icon*` | Installable app only |
| `build-app.py` | Wraps `index.html` into `app.html` (full document + manifest). Re-run after editing `index.html` |
| `demo/` | Stand-alone, simplified copies of the core logic for presentations (`core-demo.js`, `backward_planner.py`) |
| `lab/simulate.js` | Seeded simulation that loads the real `cal.js` + `core.js` in `vm` (fake clock): 1,000 virtual students, 수행 내비 vs 벼락치기 vs EDF-max, failure reasons, step-order bug count vs `lab/legacy/core-before-fix.js`, plan timing → `lab/results.json` |

## State

One object `state`, persisted as JSON in `localStorage['suhaeng-navi:v3']` (migrates v2).
Photos live in IndexedDB `suhaeng-navi/photos` — only privacy-masked JPEG copies.
- Times are **minutes after midnight** (980 = 16:20). Dates are **`YYYY-MM-DD` strings**.
- Main keys: `cards[]` (subject, type, title, due, dueTime, method, materials[], rubric[],
  weight, steps[{name, minutes, check, done, doneAt}], checklist, photoIds, createdAt),
  `settings` (schoolEnd[Mon..Fri], weekendStart, dayEnd, cap 90, weekendCap 150, travel 15,
  focus, tone), `academies`, `events`, `school`, `notif`, `inbox`, `fired`, `snoozes`,
  `log` (AI accuracy), `skips`, `study{sets, cards, maps}`, `timerLog`, `look`, `plan`, `member`.
- Adding a key: give it a default in `fresh()` **and** merge it in `load()`.
- Never persist payment card input (`pay` in `member.js` is memory-only and cleared when the
  run starts; history keeps brand + last 4 only).

## Rendering and interaction rules

- Handlers: elements carry `data-act="<name>"` and optional `data-arg`; a click calls
  `H[name](arg, el, event)`. Inputs are bound in `main.js` (`input`/`change` listeners).
- `render()` rebuilds the screen from `state`. Same view → `morph()` patches the live DOM;
  different view (or `withTransition`) → fresh `innerHTML` + enter animation.
- Morph attributes: `data-key` (keyed list items), `data-keep` (don't touch children, e.g. live
  counters), `data-own` (element injected by JS, morph skips it), `data-swap` (animate the
  container when its value changes, e.g. tab bodies).
- Because elements persist, CSS transitions play on state changes; don't rely on an element
  being re-created to restart an animation.
- CSS class names are global across five stylesheets. Before adding a class, grep for it:
  past bugs came from collisions with `.now` (calendar now-line), `.back`, `.swatch`, `.pcard`.
- Desktop sidebar/topbar are `position: fixed` (sticky + backdrop-filter sampled the wrong
  pixels and made the glass flicker). Animate only `transform`/`opacity`.

## AI usage

- All prompt templates are in `core.js` → `P` (each: name, when, tier, why, tpl). They ask for
  **JSON only** and include the rules: no invention (null), mark doubt in `uncertain`, never
  write the assignment, personal info only as normalized box coordinates, empty when not a notice.
- Call through `runAI(key, signal => sample.json(prompt, opts))`. Options used: `images`
  (Blobs), `signal`, `cache:false` for regenerate, `modelTier:'quick'` for short/chatty tasks;
  default tier otherwise. Do not pin a model unless asked.
- Every response goes through a `clean*` function: regex dates, enum types, clamped numbers,
  sliced arrays. Treat model output as untrusted input.
- Privacy boxes are padded (x ±1.5%, y ±1%) and pixelated on a canvas before storage
  (`maskedCopy`). The original photo is sent to the model; only the masked copy is stored.
- Accuracy: on save, AI fields vs. the student's final fields are compared; changed fields are
  logged as AI errors (`state.log`, 7 fields).

## Planner (core.js `buildPlans`)

EDF + greedy, recomputed on every render:
1. Sort cards with steps by due date.
2. `need = remaining minutes × 1.5` (`× 2.0` if 3+ deadlines share the due date's Monday-week).
3. From `due − 2 days` walk **backward**, summing each day's remaining free minutes
   (`freeIntervals`: school end → day end, minus academies/timed events ± travel, pieces ≥ 20 min,
   focus-window first, daily cap); the day the sum reaches `need` is the start. `due − 1` is buffer.
4. Walk **forward** from the start placing steps in order with an even daily quota
   (`ceil(total / workDays / 10) × 10`, min 30), never chunks under 20 min, sharing capacity
   with earlier cards. Shortfall → `tight` / spill into the buffer day.
5. Steps of one card never overlap or reverse: a step starts after the previous step's block
   (+10 min on the same day); the interval is split so the part before it stays usable.
6. "오늘 못 했어요" moves the start to tomorrow; `paceFactor` (median actual/planned of the last
   20 focus sessions, ≥ 3 logs, clamped 0.7–1.6) scales step minutes.

## Notifications (notify.js)

`notifPlan(from, to)` builds reminders (plan start −10 min, academy −travel −5, due eve 20:00,
due day 07:30, crunch 2 weeks before at 07:30, event alerts). `tickNotifs` runs every 10 s, on
focus/visibility/online, and on an exact timer for anything due within 10 min. ≤ 15 min late →
banner; ≤ 6 h → inbox + one "놓친 알림 n개" summary; older → dropped. `fired` dedupes (pruned
after 8 days). Quiet hours default 23:00–07:00.

## Commands (run in `suhaeng-navi/`)

```bash
for f in *.js; do node --check "$f"; done            # syntax
cat $(grep -o '<script src="[a-z0-9]*.js"' index.html | sed 's/<script src="//;s/"//') > /tmp/bundle.js \
  && node --check /tmp/bundle.js                     # duplicate top-level names across files
python3 build-app.py                                 # regenerate app.html after editing index.html
python3 -m http.server 8000                          # then open http://localhost:8000/app.html
node demo/core-demo.js && python3 demo/backward_planner.py
node lab/simulate.js                                 # after any planner change: same seed → same numbers
```

Browser checks were done with Playwright + the preinstalled Chromium
(`executablePath: '/opt/pw-browsers/chromium'`): render every view at 1440/1024/390 px,
click every `[data-act]`, assert no page errors and no horizontal overflow.

## Publishing

The Artifact is `https://claude.ai/artifact/CP3XeR9zGdKNAupghYTfuH`. Publish `index.html` with a
`files` map of every `.js`/`.css` it loads plus `icon-192.png`; capabilities
`{sample:{images:true}, downloads:true}`. `index.html` has no `<html>/<head>` on purpose (the
Artifact host adds them); `app.html` is the full document for static hosting.

## Copy and UX conventions

- UI text is Korean 해요체, short, specific; no emoji in UI copy except where already used.
- Membership features render only when `has(featureId)` is true; plan changes live only in
  Settings → 요금제 변경. Payments are **test mode**: keep the "테스트 결제" label, accept only
  test card numbers, never store card data.
