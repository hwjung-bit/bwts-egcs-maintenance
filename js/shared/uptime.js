// 올해 가동률 — same formula as the 공무팀 대시보드 (_ev_metrics / _ev_fleet_up).
// Source: rows of "BWTS EGCS 고장기록.xlsx" marked 운항 지장 = O (user-maintained).
// down days = 수리완료일 - 고장시작일 (open fault: today); overlapping periods count once.
// fleet uptime = 1 - total down days / (ships with the system x days since Jan 1).
import { snapshotRows } from './snapshot.js';
import { S } from '../core/state.js';
import { todayStr } from '../core/dom.js';

const DAY = 86400000, n = s => Date.parse(s + 'T00:00:00Z') / DAY;

export const loadFaults = () => snapshotRows('FAULT_LEDGER');

function downDays(rows, from, to) {
  const iv = rows.map(r => [Math.max(n(r.start_date), from), Math.min(r.end_date ? n(r.end_date) : to, to)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let days = 0, end = -Infinity;
  for (const [a, b] of iv) { if (b > end) { days += b - Math.max(a, end); end = b; } }
  return days;
}

export function uptime(faults) {
  const today = todayStr(), to = n(today), from = n(today.slice(0, 4) + '-01-01'), span = to - from + 1;
  const one = (sys, key) => {
    const ships = S.SHIPS.filter(s => s[key]).map(s => {
      const rows = faults.filter(f => f.ship_code === s.code && f.system === sys), open = rows.find(f => !f.end_date);
      return { code: s.code, down: downDays(rows, from, to), open: open ? to - n(open.start_date) : null, rows };
    });
    const down = ships.reduce((t, s) => t + s.down, 0);
    return { total: ships.length, down, span, up: ships.length ? 100 * (1 - down / (ships.length * span)) : null, ships: ships.filter(s => s.down).sort((a, b) => b.down - a.down) };
  };
  return { bwts: one('BWTS', 'bwts_maker'), egcs: one('EGCS', 'egcs_maker') };
}
