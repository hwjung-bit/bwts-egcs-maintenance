// 🧪 EGCS 로그 — vessel × month grade matrix, same layout as the BWTS 로그 tab.
// Data = latest watch_snapshot (system 'EGCS_LOG') written by
// pipelines/egcs_log/publish_snapshot.py from the monthly LOG analysis.
// Grading rules live in pipelines/egcs_log/grading.py + contracts/thresholds.json → egcs_log.
import { sb } from '../core/supabase.js';
import { $, esc } from '../core/dom.js';
import { getShipOrder, shipByCode } from '../shared/ships.js';
import { requireTH } from '../shared/thresholds.js';
import { fixStickyHeaders } from '../core/router.js';
import { egcsMails } from '../shared/egcsMail.js';
import { openMailPanel } from '../shared/mailPanel.js';
import { MONTHS, statCards, matrixHtml, todoHtml } from '../shared/logView.js';

const TONE = { '정상': 'ok', '주의': 'warn', '이상': 'bad', '미가동': 'off', '자료없음': 'off' };
const PARTS = [['cems', 'CEMS'], ['ph', 'PH'], ['pah', 'PAH'], ['turb', 'TURB']];
const pct = x => x == null ? '—' : (x * 100).toFixed(x && x < 0.01 ? 1 : 0) + '%';
const num = (v, d = 1) => v == null ? '—' : (Math.round(v * 10 ** d) / 10 ** d + 0).toLocaleString(undefined, { maximumFractionDigits: d });
// One row per measured value: average first, single max/min last.
function valueRows(s) {
  const out = [];
  const add = (name, d, o) => { if (d) out.push([name, num(d.avg), `${num(d.p5)} ~ ${num(d.p95)}`,
    o ? pct(o.share) : '—', o && o.rows ? num(o.long_h) + '시간' : '—', `${num(d.min)} / ${num(d.max)}`]); };
  add('SO2/CO2 비율', s.ratio, s.ratio_over);
  add('SO2 (ppm)', s.so2);
  add('CO2 (%)', s.co2);
  add('PH', s.ph, s.ph_over);
  add('PAH (µg/L)', s.pah, s.pah_over);
  add('TURB (NTU)', s.turb, s.turb_over);
  return out;
}

// Year charts: green band = normal range, grey bar = 5~95% of the month, dot = average.
const offVal = d => d && { ...d, avg: Math.max(d.med, d.end) };
const charts = th => [
  { name: 'SO2/CO2 비율', get: s => s.ratio, lo: 0, hi: th.ratio_global, text: `${th.ratio_global} 이하 (ECA ${th.ratio_eca})` },
  { name: 'CO2', unit: '%', get: s => s.co2, lo: th.co2_valid, hi: th.co2_high, text: `${th.co2_valid} ~ ${th.co2_high}` },
  { name: '정지 중 SO2', unit: 'ppm', get: s => offVal(s.so2_off), lo: -5, hi: th.so2_off_warn, text: `0 부근 (${th.so2_off_warn} 미만)` },
  { name: 'PH', get: s => s.ph, lo: th.ph_out_min, hi: th.ph_out_max, text: `${th.ph_out_min} ~ ${th.ph_out_max}` },
  { name: 'PAH', unit: 'µg/L', get: s => s.pah, lo: 0, hi: th.pah_ref, text: `${th.pah_ref} 이하` },
  { name: 'TURB', unit: 'NTU', get: s => s.turb, lo: 0, okLo: th.turb_neg, hi: th.turb_ref, text: `${th.turb_ref} 이하` },
];
function chart(k, months) {
  const W = 420, H = 128, L = 34, R = 6, T = 8, B = 18, step = (W - L - R) / 12;
  const ds = MONTHS.map(m => { const x = months[`${F.year}-${m}`]; return x && x.stats && x.grade !== '미가동' ? k.get(x.stats) : null; });
  const cur = ds[+selected.period.slice(5) - 1];
  const top = Math.min(k.hi * 2.5, Math.max(k.hi * 1.3, ...ds.filter(Boolean).map(d => Math.max(d.p95, d.avg) * 1.05)));
  const low = Math.max(-k.hi * 0.6, Math.min(0, ...ds.filter(Boolean).map(d => Math.min(d.p5, d.avg))));
  const y = v => T + (H - T - B) * (1 - (Math.max(low, Math.min(top, v)) - low) / (top - low));
  const ok = v => v >= (k.okLo ?? k.lo) - 1e-9 && v <= k.hi;
  const band = `<rect x="${L}" width="${W - L - R}" y="${y(k.hi)}" height="${y(Math.max(k.lo, low)) - y(k.hi)}" fill="#e3f3e7"/>`;
  const tick = v => `<text x="${L - 5}" y="${y(v) + 3}" text-anchor="end">${num(v)}</text>`;
  const marks = ds.map((d, i) => {
    const m = MONTHS[i], x = L + step * (i + .5), on = `${F.year}-${m}` === selected.period;
    const tip = d ? `${+m}월 ${k.name} 평균 ${num(d.avg)} · 대부분 ${num(d.p5)} ~ ${num(d.p95)} · 최저 ${num(d.min)} / 최대 ${num(d.max)}` : `${+m}월 자료 없음`;
    const over = d && (d.avg > top || d.avg < low);
    return `<g class="m"${d ? ` onclick="egcsLogTab.select('${esc(selected.code)}','${F.year}-${m}')"` : ''}><title>${esc(tip)}</title>` +
      `<rect class="hit" x="${L + step * i}" y="${T}" width="${step}" height="${H - T}" fill="${on ? '#dbe4f7' : '#fff'}" fill-opacity="${on ? .6 : 0}"/>` +
      (d ? `<rect x="${x - 3}" width="6" rx="3" y="${y(d.p95)}" height="${Math.max(2, y(d.p5) - y(d.p95))}" fill="#aeb9c9"/>` +
        `<circle cx="${x}" cy="${y(d.avg)}" r="4.5" fill="${ok(d.avg) ? '#1e3a8a' : '#cf2f2f'}" stroke="#fff" stroke-width="1.5"/>` +
        (over ? `<text x="${x + 6}" y="${y(d.avg) + 9}">${num(d.avg, 0)}</text>` : '') : '') +
      `<text x="${x}" y="${H - 5}" text-anchor="middle"${on ? ' style="fill:#1e3a8a;font-weight:700"' : ''}>${+m}</text></g>`;
  }).join('');
  return `<div class="ch"><div class="ch-h">${esc(k.name)}<em>정상 ${esc(k.text)}</em></div>` +
    `<div class="ch-v${cur && !ok(cur.avg) ? ' out' : ''}">${cur ? num(cur.avg) : '—'}<small>${esc(k.unit || '')}</small></div>` +
    `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(k.name)} 월별 추이">${band}${tick(k.hi)}${tick(Math.max(k.lo, low))}${marks}</svg></div>`;
}

const F = { year: String(new Date().getFullYear()), filter: '' };
let SNAP = null;          // {date, payload:{ships, meta}}
let selected = null;      // {code, period}

function mount(root) {
  root.innerHTML = `
  <div class="stats" id="elStats"></div>
  <div class="filters">
    <select id="elYear"></select>
    <button class="refresh-btn" id="elReload">새로고침</button>
    <span class="count" id="elCnt"></span>
  </div>
  <div class="wrap">
    <div class="log-top">
      <section class="panel" id="elMatrix"></section>
      <section class="panel" id="elTodo"></section>
    </div>
    <section id="elDetail" class="panel log-detail" style="display:none"></section>
  </div>`;
  $('elYear').onchange = e => { F.year = e.target.value; selected = null; render(); };
  $('elReload').onclick = () => { SNAP = null; refresh(); };
}

function filter(k) { F.filter = F.filter === k ? '' : k; render(); }

async function refresh() {
  try {
    if (!SNAP) {
      $('elMatrix').innerHTML = '<div class="loading"><span class="spin"></span> 로딩...</div>';
      const { data, error } = await sb.from('watch_snapshot').select('date,payload')
        .eq('system', 'EGCS_LOG').order('date', { ascending: false }).limit(1);
      if (error) throw error;
      SNAP = data[0] || null;
    }
    render();
  } catch (e) {
    $('elMatrix').innerHTML = `<div class="tab-error"><b>⚠ EGCS 로그 데이터 로드 실패</b><code>${esc(e.message)}</code></div>`;
  }
}

function years() {
  const ys = new Set([String(new Date().getFullYear())]);
  Object.values(SNAP.payload.ships).forEach(s => Object.keys(s.months).forEach(m => ys.add(m.slice(0, 4))));
  return [...ys].sort().reverse();
}

function render() {
  if (!SNAP) {
    $('elMatrix').innerHTML = '<div class="loading">EGCS 로그 분석 데이터 없음 — pipelines/egcs_log/publish_snapshot.py 실행 필요</div>';
    return;
  }
  $('elYear').innerHTML = years().map(y => `<option${y === F.year ? ' selected' : ''}>${y}</option>`).join('');
  const cells = [];
  Object.values(SNAP.payload.ships).forEach(s =>
    Object.entries(s.months).forEach(([m, c]) => { if (m.startsWith(F.year)) cells.push(c); }));
  const cnt = g => cells.filter(c => c.grade === g).length;
  $('elStats').innerHTML = statCards([{ key: '', label: '전체', n: cells.length },
    ...['이상', '주의', '정상', '미가동'].map(g => ({ key: g, label: g, n: cnt(g) }))], F.filter, 'egcsLogTab.filter');
  $('elCnt').textContent = `분석 기준일 ${SNAP.date}`;
  renderTodo();
  fixStickyHeaders();   // strip is filled after the async load
  renderMatrix();
  if (selected) renderDetail(); else $('elDetail').style.display = 'none';
}

function egcsShips() {
  const ships = SNAP.payload.ships;
  return getShipOrder().filter(c => ships[c] || ((shipByCode(c) || {}).egcs_maker || ''));
}

// Newest month that most ships have reported = the month to act on.
function latestMonth() {
  const n = {};
  Object.values(SNAP.payload.ships).forEach(s => Object.keys(s.months).forEach(m => { if (m.startsWith(F.year)) n[m] = (n[m] || 0) + 1; }));
  const max = Math.max(0, ...Object.values(n));
  return Object.keys(n).filter(m => n[m] >= max / 2).sort().pop();
}

function renderTodo() {
  const m = latestMonth();
  if (!m) { $('elTodo').innerHTML = todoHtml('확인할 선박', '', [], '자료 없음'); return; }
  const rank = { '이상': 0, '주의': 1 };
  const rows = egcsShips().map(code => ({ code, c: (SNAP.payload.ships[code] || { months: {} }).months[m] }))
    .filter(x => x.c && x.c.grade in rank).sort((a, b) => rank[a.c.grade] - rank[b.c.grade])
    .map(({ code, c }) => ({ code, tone: TONE[c.grade], label: c.grade, text: c.reasons.join(' / '), click: `egcsLogTab.select('${code}','${m}')` }));
  $('elTodo').innerHTML = todoHtml(`${+m.slice(5)}월 확인할 선박`, `${rows.length}척`, rows, '문제 선박 없음');
}

function renderMatrix() {
  const ships = SNAP.payload.ships;
  $('elMatrix').innerHTML = '<header><h3>선박별 월 판정</h3><span class="muted">칸을 누르면 상세</span></header>' + matrixHtml({
    year: F.year, ships: egcsShips(), maker: c => (shipByCode(c) || {}).egcs_maker,
    cell: (code, period) => {
      const c = ships[code] && ships[code].months[period];
      if (!c) return null;
      return { tone: TONE[c.grade] || 'off', text: c.grade,
        sub: PARTS.filter(([k]) => c[k] && ['이상', '주의'].includes(c[k].g)).map(([, n]) => n).join('·'),
        title: `${code} ${period} ${c.grade}${c.reasons.length ? ' — ' + c.reasons.join(', ') : ''}`,
        dim: F.filter && F.filter !== c.grade, on: selected && selected.code === code && selected.period === period,
        click: `egcsLogTab.select('${esc(code)}','${period}')` };
    } }) + '<div class="lm-note">이상 = 실제 문제 · 주의 = 곧 문제 될 수 있음 · 점(·) = 자료 없음</div>';
}

function select(code, period) {
  selected = { code, period };
  renderMatrix();
  renderDetail();
  $('elDetail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function renderDetail() {
  const s = SNAP.payload.ships[selected.code];
  const c = s && s.months[selected.period];
  const box = $('elDetail');
  if (!c || !c.ph) { box.style.display = 'none'; return; }
  box.style.display = '';
  const th = requireTH('egcs_log');
  const stats = c.stats || {};
  const parts = PARTS.map(([k, n]) => `<div class="pt"><b>${n}</b><span class="lm-tag ${TONE[c[k].g] || 'off'}">${esc(c[k].g)}</span>` +
    `<span>${esc(c[k].why.join(' · '))}</span></div>`).join('');
  const rows = valueRows(stats).map(r => `<tr>${r.map((v, i) =>
    `<td style="white-space:nowrap;${i ? 'text-align:right' : 'font-weight:700'}">${v}</td>`).join('')}</tr>`).join('');
  box.innerHTML = `
  <header><b>${esc(selected.code)}</b><span>${esc(selected.period)}</span>
    <span class="muted">가동 ${num(stats.run_h, 0)}시간</span><div class="spacer"></div>
    ${PARTS.some(([k]) => c[k].why.length) ? '<button class="add-btn" onclick="egcsLogTab.mail()" title="이 달 내용을 글로 풀어 본선·업체 메일로">메일 만들기</button>' : ''}
    <button class="refresh-btn" onclick="egcsLogTab.close()">닫기</button></header>
  <div id="elMail" class="mail-box" style="display:none"></div>
  <div class="pt-row">${parts}</div>
  <div class="ch-grid">${charts(th).map(k => chart(k, s.months)).join('')}</div>
  <div class="lm-note" style="border-top:0">초록 = 정상 범위 · 점 = 월 평균 (정지 중 SO2는 월 중앙값·월말 값 중 큰 값) · 회색 막대 = 대부분의 값 · 빨간 점 = 범위 밖</div>
  <details><summary>숫자로 보기</summary>
    <div style="overflow-x:auto"><table class="cal-table"><thead><tr>${
      ['항목', '평균', '대부분 범위', '초과 비율', '최장 연속', '최저 / 최대'].map((h, i) => `<th${i ? ' style="text-align:right"' : ''}>${h}</th>`).join('')
    }</tr></thead><tbody>${rows}</tbody></table></div>${
      c.notes.length ? `<div class="muted" style="margin-top:6px">참고: ${esc(c.notes.join(' · '))}</div>` : ''}</details>`;
}

function close() { selected = null; $('elDetail').style.display = 'none'; renderMatrix(); }

function mail() {
  const s = SNAP.payload.ships[selected.code];
  openMailPanel($('elMail'), selected.code, contacts => egcsMails(selected.code, selected.period, s.months, contacts));
}

window.egcsLogTab = { select, close, filter, mail };

export default { id: 'egcsLog', mount, refresh };
