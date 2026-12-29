// 선박별 작업 이력 (ship_works) — 종합 탭의 프로젝트 현황과 선박별 작업표가 함께 쓴다.
// Rows come from the 작업이력 통합 workbook, one row per ship × work item.
// Dates are shown exactly as recorded: a task's due date or close date is never
// used as a repair date, and a missing date is stated as such.
import { S } from '../core/state.js';
import { snapshotRows } from './snapshot.js';
import { todayStr } from '../core/dom.js';

// Column groups of the matrix. key = work name in ship_works.
export const GROUPS = [
  { name: 'HiNAS 관련', works: ['HiNAS', 'BMS', 'A/P', 'EPL', 'MOP'] },
  { name: '프로펠러·선체', works: ['프로펠러', '구상선수'] },
  { name: 'EGCS', works: ['EGCS CEMS', 'EGCS 퀜칭', '다공판', '바디'] },
  { name: 'BWTS', works: ['BWTS', '스마트플랫폼'] },
  { name: '기타', works: ['경사시험', '축마력계', 'TPM'] },
];
export const WORKS = GROUPS.flatMap(g => g.works);
export const LABEL = {
  'EGCS CEMS': 'CEMS 교체', 'EGCS 퀜칭': '퀜칭 파이프', '다공판': '다공판', '바디': '바디 수리', 'BWTS': 'BWTS 개조', '스마트플랫폼': '스마트플랫폼', 'TPM': 'TPM 교체',
};
export const PROJECT_NAME = {
  'HiNAS': 'HiNAS 설치', 'BMS': 'BMS 교체', 'A/P': 'A/P(오토파일럿) 교체', 'EPL': 'EPL 영구 차단', '프로펠러': '프로펠러 교체',
  'EGCS CEMS': 'EGCS CEMS 교체', 'EGCS 퀜칭': 'EGCS 퀜칭 파이프', '다공판': 'EGCS 다공판 보증수리', '바디': 'EGCS 바디 수리',
  '스마트플랫폼': 'BWTS 스마트플랫폼 설치', '경사시험': '경사시험', 'TPM': 'TPM 교체', '사이버 보안': '사이버 보안 품의',
};

let rows = null;
export async function loadWorks(force) {
  if (rows && !force) return rows;
  rows = await snapshotRows('SHIP_WORKS');
  return rows;
}

/* 장기 업무 (long_tasks) — text is curated; open/closed/on-hold follows the linked
   tasks in S.TASKS, so closing the task in 업무 탭 moves the row to 완결 by itself. */
let longRows = null;
export async function loadLong() {
  if (!longRows) {
    longRows = await snapshotRows('LONG_TASKS');
  }
  return longRows.map(x => {
    const ts = (x.task_ids || []).map(id => S.TASKS.find(t => t.id === id)).filter(Boolean);
    const open = ts.filter(t => t.status !== '완료');
    const hold = ts.length ? open.length > 0 && open.every(t => t.status === '보류') : x.hold;
    return { ...x, log: open.map(t => t.last_action).filter(Boolean).join('\n'),
      state: ts.length && !open.length ? 'closed' : hold ? 'hold' : 'live' };
  });
}

/* 상태 → 화면 5종. prog/plan = 남은 작업, check = 확인 필요 */
const KIND = { '완료': 'done', '진행 중': 'prog', '예정': 'plan', '확인 필요': 'check', '대상 아님': 'na' };
export const kindOf = r => KIND[r.status] || 'check';

/* 한 칸에 여러 줄이면 남은 작업(진행·예정)이 먼저, 그다음 가장 최근 완료 */
const PRI = { prog: 0, plan: 1, check: 2, done: 3, na: 4 };
export function cellOf(list) {
  if (!list || !list.length) return null;
  const l = list.slice().sort((a, b) => PRI[kindOf(a)] - PRI[kindOf(b)] || String(b.date || '').localeCompare(String(a.date || '')));
  return { ...l[0], kind: kindOf(l[0]), all: l };
}

/* 날짜 글자 — 예정일이 없으면 "일정 미정", 완료일이 없으면 "날짜 미확인" */
export function dateText(c) {
  if (c.kind === 'na') return '대상 아님';
  if (c.kind === 'check') return '확인 필요';
  if (c.kind === 'done') return /^\d{4}/.test(c.date || '') ? c.date : '날짜 미확인';
  if (c.kind === 'prog') return (c.date ? c.date + ' ' : '') + '진행 중';
  return c.date ? c.date + ' 예정' : '일정 미정';
}

/* 예정일이 이미 지났는데 완료 기록이 없는 칸 */
export const isLate = c => c.kind === 'plan' && !!c.date && (c.date.length === 7 ? c.date < todayStr().slice(0, 7) : c.date < todayStr());

export function byShip(all) {
  const m = {};
  all.forEach(r => { const s = m[r.ship_code] = m[r.ship_code] || {}; (s[r.work] = s[r.work] || []).push(r); });
  const order = S.SHIPS.filter(s => !s.hidden).sort((a, b) => (a.sort_order || 999) - (b.sort_order || 999)).map(s => s.code);
  const codes = Object.keys(m).filter(c => c !== '공통');
  const ix = c => { const i = order.indexOf(c); return i < 0 ? 999 : i; };
  return codes.sort((a, b) => ix(a) - ix(b)).map(code => {
    const cells = {};
    WORKS.forEach(w => { cells[w] = cellOf(m[code][w]); });
    const extra = Object.keys(m[code]).filter(w => !WORKS.includes(w) && w !== '최근 입거' && w !== '다음 입거')
      .map(w => ({ ...cellOf(m[code][w]), work: w })).filter(c => c.kind === 'plan' || c.kind === 'prog');
    const live = WORKS.map(w => cells[w] && { ...cells[w], work: w }).filter(Boolean).concat(extra);
    const todo = live.filter(c => c.kind === 'prog' || c.kind === 'plan')
      .sort((a, b) => String(a.date || '9999').localeCompare(String(b.date || '9999')));
    const check = live.filter(c => c.kind === 'check');
    const done = live.filter(c => c.kind === 'done');
    return { code, name: (S.SHIPS.find(s => s.code === code) || {}).name || '', cells, todo, check, done,
      last: (m[code]['최근 입거'] || [])[0], next: (m[code]['다음 입거'] || [])[0],
      group: todo.length ? 'todo' : check.length ? 'check' : done.length ? 'done' : 'none' };
  });
}

/* 프로젝트 한 줄 = 작업 하나를 전 선박에 걸쳐 묶은 것 */
export function projects(all, ships) {
  const list = ['HiNAS', 'BMS', 'A/P', 'EPL', '프로펠러', 'EGCS CEMS', 'EGCS 퀜칭', '다공판', '바디', '스마트플랫폼', '경사시험', 'TPM'].map(w => {
    const cs = ships.map(s => s.cells[w] && { ...s.cells[w], ship: s.code }).filter(c => c && c.kind !== 'na');
    return build(w, cs);
  });
  const cs = all.filter(r => r.ship_code === '공통' && r.work === '사이버 보안').map(r => ({ ...r, kind: kindOf(r), ship: '전사' }));
  if (cs.length) list.push(build('사이버 보안', cs));
  const rank = p => p.left.length ? 0 : p.check.length ? 1 : 2;
  return list.filter(p => p.total).sort((a, b) => rank(a) - rank(b));
}
function build(work, cs) {
  const asc = (a, b) => String(a.date || '9999').localeCompare(String(b.date || '9999'));
  const done = cs.filter(c => c.kind === 'done').sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const left = cs.filter(c => c.kind === 'prog' || c.kind === 'plan').sort(asc);
  const check = cs.filter(c => c.kind === 'check');
  const dated = left.filter(c => c.date), undated = left.length - dated.length;
  return { work, name: PROJECT_NAME[work] || work, closed: !left.length && !check.length, total: cs.length, done, left, check, undated,
    next: dated[0] || left[0] || null, finish: dated.length ? dated[dated.length - 1].date : '' };
}
