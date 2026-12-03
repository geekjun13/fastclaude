#!/usr/bin/env node
/*
 * 수행 내비 — 가상 학생 시뮬레이션
 *
 *   실행:  node lab/simulate.js                 (학생 1,000명, 시드 20261205)
 *          node lab/simulate.js --students 200 --seed 7
 *
 * 앱의 실제 플래너 코드(core.js의 buildPlans)를 그대로 불러와서 돌려요. 복사본이 아니에요.
 * 같은 시드면 누가 몇 번 돌려도 같은 결과가 나와요. 결과는 lab/results.json에도 저장해요.
 *
 * 무엇을 비교하나
 *   - 수행 내비: 날마다 앱이 짜 준 계획대로 그날 블록만 하고, 다음 날 다시 계획을 짜요.
 *   - 벼락치기: 마감 이틀 전(D-2, D-1)부터 시작해서, 마감이 빠른 것부터 하루 빈 시간을 다 써요.
 *   두 방식 모두 같은 학생, 같은 수행평가, 같은 하루 빈 시간(학교·학원·이동·하루 상한)을 써요.
 *
 * 시나리오
 *   A. 계획대로 매일 한 경우
 *   B. 학기 중 하루를 통째로 놓친 경우 (학생마다 무작위로 하루, 두 방식에 같은 날)
 *      수행 내비는 그날 "오늘 못 했어요"를 누른 것으로 보고, 다음 날 다시 계획해요.
 *
 * '마감을 지켰다' = 모든 단계를 마감일 전날까지 끝냈다.
 *
 * 함께 재는 것
 *   - 단계 순서 버그: 첫 계획에서 뒤 단계가 앞 단계보다 먼저 잡힌 수행평가 수
 *     (수정 전 코드 lab/legacy/core-before-fix.js vs 지금 코드)
 *   - 계획 한 번 짜는 데 걸리는 시간 (buildPlans 평균, ms)
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const APP = path.join(__dirname, '..');
const argOf = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
const SEED = Number(argOf('--seed', 20261205));
const STUDENTS = Number(argOf('--students', 1000));
const TERM_START = '2026-03-02'; // 월요일
const CLOCK_MIN = 15 * 60;       // 시뮬레이션에서 '지금' = 매일 15:00 (학교 끝나기 전)

/* ---------- 앱 코드 불러오기: cal.js + core.js를 브라우저 대신 vm에서 실행 ---------- */
function loadApp(coreFile) {
  const clock = { t: 0 };
  class SimDate extends Date {
    constructor(...a) { super(...(a.length ? a : [clock.t])); }
    static now() { return clock.t; }
  }
  const store = { getItem: () => null, setItem() {}, removeItem() {} };
  const ctx = vm.createContext({ console, Math, JSON, Intl, Date: SimDate, localStorage: store });
  for (const f of [path.join(APP, 'cal.js'), coreFile]) vm.runInContext(fs.readFileSync(f, 'utf8'), ctx, { filename: f });
  vm.runInContext(`globalThis.__sim = {
    set(s) { for (const k of Object.keys(state)) delete state[k]; Object.assign(state, s); },
    plan: () => buildPlans(),
    capacity: d => Math.min(capFor(d), freeIntervals(d).reduce((n, [a, b]) => n + b - a, 0)),
    DEF_SETTINGS, addDays, diffDays, mondayOf, dow
  };`, ctx);
  const sim = ctx.__sim;
  const setNow = date => { const [y, m, d] = date.split('-').map(Number); clock.t = new Date(y, m - 1, d, 0, CLOCK_MIN).getTime(); };
  return { sim, setNow };
}

/* ---------- 재현 가능한 난수 (mulberry32) ---------- */
function rngFrom(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/* ---------- 가상 학생 만들기 ---------- */
const SUBJECTS = ['국어', '수학', '영어', '과학', '사회', '음악', '미술', '체육', '기술·가정', '도덕'];
function makeStudent(rng, n, app) {
  const int = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
  const pick = arr => arr[Math.floor(rng() * arr.length)];
  const { addDays, dow, DEF_SETTINGS } = app.sim;
  // 학교 끝나는 시각(15:25~16:40), 하루 공부 상한, 집중 시간대, 학원 이동 시간
  const settings = { ...DEF_SETTINGS, schoolEnd: [0, 1, 2, 3, 4].map(() => pick([925, 955, 980, 1000])),
    cap: pick([60, 90, 120]), weekendCap: pick([120, 150, 180]), travel: pick([10, 15, 20]),
    focus: pick(['afternoon', 'evening', 'night']) };
  // 학원 0~3곳: 주 2~3회(가끔 토요일), 17:00~20:00 사이 시작, 1~2.5시간
  const academies = Array.from({ length: int(0, 3) }, (_, i) => {
    const days = [1, 2, 3, 4, 5].filter(() => rng() < 0.5).slice(0, 3);
    if (!days.length) days.push(int(1, 5));
    if (rng() < 0.2) days.push(6);
    const start = pick([1020, 1080, 1110, 1140, 1200]);
    return { id: `ac${i}`, label: `학원${i + 1}`, days, start, end: Math.min(1320, start + pick([60, 90, 120, 150])) };
  });
  // 수행평가 2~8개: 학기 시작 5~42일 뒤의 평일 마감, 단계 3~5개(각 20~60분)
  const cards = Array.from({ length: int(2, 8) }, (_, i) => {
    let due;
    do { due = addDays(TERM_START, int(5, 42)); } while (dow(due) === 0 || dow(due) === 6);
    const steps = Array.from({ length: int(3, 5) }, (_, j) => ({ name: `단계${j + 1}`, minutes: pick([20, 30, 40, 50, 60]), check: '', done: false, doneAt: null }));
    return { id: `s${n}c${i}`, subject: pick(SUBJECTS), title: `수행${i + 1}`, due, steps, materials: [], rubric: [] };
  });
  const lastDue = cards.reduce((m, c) => (c.due > m ? c.due : m), TERM_START);
  const missed = addDays(TERM_START, int(0, app.sim.diffDays(TERM_START, lastDue) - 1));
  return { settings, academies, cards, lastDue, missed };
}
const baseState = (stu, cards) => ({ cards, settings: stu.settings, academies: stu.academies, events: [], skips: [], timerLog: [], pace: false });
const clone = x => JSON.parse(JSON.stringify(x));

/* ---------- 수행 내비: 날마다 다시 계획하고 그날 블록만 한다 ---------- */
function runNavi(app, stu, missDay) {
  const { sim, setNow } = app;
  const cards = clone(stu.cards), left = {};
  for (const c of cards) c.steps.forEach((s, i) => { left[`${c.id}:${i}`] = s.minutes; });
  const st = baseState(stu, cards);
  sim.set(st);
  for (let day = TERM_START; sim.diffDays(day, stu.lastDue) >= 0; day = sim.addDays(day, 1)) {
    setNow(day);
    if (day === missDay) { st.skips.push(day); continue; } // "오늘 못 했어요"
    for (const c of cards) c.steps.forEach((s, i) => { if (!s.done) s.minutes = Math.max(10, left[`${c.id}:${i}`]); }); // 부분 진행 반영
    const plans = sim.plan();
    for (const p of Object.values(plans)) for (const b of p.blocks) {
      if (b.date !== day) continue;
      const k = `${b.aid}:${b.step}`, c = cards.find(x => x.id === b.aid), s = c.steps[b.step];
      left[k] -= b.end - b.start;
      if (left[k] <= 0 && !s.done) { s.done = true; s.doneAt = day; }
    }
  }
  return cards.map(c => c.steps.every(s => s.done && sim.diffDays(s.doneAt, c.due) >= 1));
}

/* ---------- 벼락치기: 마감 이틀 전부터, 빠른 마감 순으로 빈 시간을 다 쓴다 ---------- */
function runCram(app, stu, missDay) {
  const { sim, setNow } = app;
  const cards = clone(stu.cards), left = {}, doneAt = {};
  for (const c of cards) left[c.id] = c.steps.reduce((n, s) => n + s.minutes, 0);
  sim.set(baseState(stu, cards));
  for (let day = TERM_START; sim.diffDays(day, stu.lastDue) >= 0; day = sim.addDays(day, 1)) {
    if (day === missDay) continue;
    setNow(day);
    let room = sim.capacity(day);
    const todo = cards.filter(c => left[c.id] > 0 && sim.diffDays(day, c.due) >= 1 && sim.diffDays(day, c.due) <= 2).sort((a, b) => a.due.localeCompare(b.due));
    for (const c of todo) {
      const m = Math.min(room, left[c.id]);
      left[c.id] -= m; room -= m;
      if (left[c.id] <= 0) doneAt[c.id] = day;
    }
  }
  return cards.map(c => left[c.id] <= 0 && sim.diffDays(doneAt[c.id], c.due) >= 1);
}

/* ---------- 이론상 최대: 학기 첫날부터 매일 빈 시간을 전부, 마감 빠른 순으로 쓴다 ----------
 * 이 방식으로도 못 지키는 수행평가는 '시간이 애초에 모자란' 경우예요. 실패 원인을 나누는 데 써요. */
function runMax(app, stu, missDay) {
  const { sim, setNow } = app;
  const cards = clone(stu.cards), left = {}, doneAt = {};
  for (const c of cards) left[c.id] = c.steps.reduce((n, s) => n + s.minutes, 0);
  sim.set(baseState(stu, cards));
  for (let day = TERM_START; sim.diffDays(day, stu.lastDue) >= 0; day = sim.addDays(day, 1)) {
    if (day === missDay) continue;
    setNow(day);
    let room = sim.capacity(day);
    for (const c of cards.filter(c => left[c.id] > 0 && sim.diffDays(day, c.due) >= 1).sort((a, b) => a.due.localeCompare(b.due))) {
      const m = Math.min(room, left[c.id]);
      left[c.id] -= m; room -= m;
      if (left[c.id] <= 0) doneAt[c.id] = day;
    }
  }
  return cards.map(c => left[c.id] <= 0 && sim.diffDays(doneAt[c.id], c.due) >= 1);
}

/* ---------- 단계 순서 검사: 같은 수행평가에서 뒤 단계가 먼저 잡혔나 ---------- */
function orderBugCards(plans) {
  let bad = 0;
  for (const p of Object.values(plans)) {
    const bl = p.blocks.slice().sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
    if (bl.some((b, i) => i > 0 && b.step < bl[i - 1].step)) bad++;
  }
  return bad;
}

/* ================= 실행 ================= */
const app = loadApp(path.join(APP, 'core.js'));
const legacy = loadApp(path.join(__dirname, 'legacy', 'core-before-fix.js'));
const rng = rngFrom(SEED);
const students = Array.from({ length: STUDENTS }, (_, n) => makeStudent(rng, n, app));
const total = students.reduce((n, s) => n + s.cards.length, 0);

const tally = { naviA: 0, cramA: 0, maxA: 0, naviB: 0, cramB: 0, maxB: 0 };
const why = { impossible: 0, missedDay: 0, planner: 0 }; // 수행 내비가 '하루 놓침'에서 못 지킨 이유
let bugBefore = 0, bugAfter = 0, planMs = 0, planRuns = 0;
const t0 = Date.now();
for (const stu of students) {
  // 첫 계획: 순서 버그 비교 + 속도 측정
  for (const [tool, isNew] of [[legacy, false], [app, true]]) {
    tool.sim.set(baseState(stu, clone(stu.cards)));
    tool.setNow(TERM_START);
    const s = process.hrtime.bigint();
    const plans = tool.sim.plan();
    if (isNew) { planMs += Number(process.hrtime.bigint() - s) / 1e6; planRuns++; bugAfter += orderBugCards(plans); }
    else bugBefore += orderBugCards(plans);
  }
  const count = arr => arr.filter(Boolean).length;
  const naviA = runNavi(app, stu, null), naviB = runNavi(app, stu, stu.missed), maxB = runMax(app, stu, stu.missed);
  tally.naviA += count(naviA); tally.naviB += count(naviB);
  tally.cramA += count(runCram(app, stu, null)); tally.cramB += count(runCram(app, stu, stu.missed));
  tally.maxA += count(runMax(app, stu, null)); tally.maxB += count(maxB);
  naviB.forEach((ok, i) => {
    if (ok) return;
    if (!maxB[i]) why.impossible++;          // 매일 빈 시간을 다 써도 못 지킴 = 시간이 애초에 모자람
    else if (naviA[i]) why.missedDay++;      // 놓친 하루가 없었으면 지켰음
    else why.planner++;                      // 시간은 있었는데 계획이 늦게 시작하거나 다른 수행에 밀림
  });
}
const pct = n => Math.round(n / total * 1000) / 10;
const result = {
  seed: SEED, students: STUDENTS, assessments: total,
  onTime: {
    everyDay: { navi: pct(tally.naviA), cram: pct(tally.cramA), max: pct(tally.maxA) },
    missedOneDay: { navi: pct(tally.naviB), cram: pct(tally.cramB), max: pct(tally.maxB) }
  },
  naviFailures: { total: total - tally.naviB, ...why },
  stepOrderBug: { beforeFix: bugBefore, afterFix: bugAfter },
  planMsAvg: Math.round(planMs / planRuns * 100) / 100,
  runSeconds: Math.round((Date.now() - t0) / 100) / 10
};
fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(result, null, 2) + '\n');

console.log(`\n수행 내비 시뮬레이션 · 시드 ${SEED}`);
console.log(`가상 학생 ${STUDENTS.toLocaleString()}명 · 수행평가 ${total.toLocaleString()}개\n`);
console.log('마감을 지킨 비율          수행 내비   벼락치기');
console.log(`  매일 계획대로 한 경우     ${String(result.onTime.everyDay.navi).padStart(5)}%    ${String(result.onTime.everyDay.cram).padStart(5)}%`);
console.log(`  하루를 통째로 놓친 경우   ${String(result.onTime.missedOneDay.navi).padStart(5)}%    ${String(result.onTime.missedOneDay.cram).padStart(5)}%\n`);
console.log(`  (참고) 이론상 최대        ${String(result.onTime.missedOneDay.max).padStart(5)}%   ← 첫날부터 빈 시간을 전부 쓴다면\n`);
console.log(`수행 내비가 못 지킨 ${result.naviFailures.total}개의 이유 (하루 놓친 경우)`);
console.log(`  시간이 애초에 모자람      ${why.impossible}개  (매일 빈 시간을 다 써도 불가능)`);
console.log(`  놓친 하루 때문            ${why.missedDay}개  (안 놓쳤으면 지켰음)`);
console.log(`  계획이 늦게 시작·밀림     ${why.planner}개  (시간은 있었음 → 개선할 부분)\n`);
console.log(`단계 순서 버그(수행평가 수)  수정 전 ${bugBefore}개 → 수정 후 ${bugAfter}개`);
console.log(`계획 한 번 짜는 시간        평균 ${result.planMsAvg}ms`);
console.log(`\n결과 저장: lab/results.json (${result.runSeconds}초)\n`);
