// 종합 — ① 프로젝트 현황 ② 선박별 작업 현황 ③ 기한 업무 ④ 기기 관리 요약.
// ①② read ship_works (js/shared/shipWorks.js), ③ S.TASKS, ④ the same judgment
// functions the 검교정·로그 tabs use, so the numbers always match those tabs.
import { sb } from '../core/supabase.js';
import { S } from '../core/state.js';
import { $, esc, todayStr } from '../core/dom.js';
import { go } from '../core/router.js';
import { calPanelsHtml, panelHtml, calKpis } from '../shared/calSummary.js';
import { loadFaults, uptime } from '../shared/uptime.js';
import { GRADES } from './bwtsLog.js';
import { GROUPS, WORKS, LABEL, loadWorks, loadLong, byShip, projects, dateText, isLate } from '../shared/shipWorks.js';

const GRADE_DOT = { '운전양호': '#16a34a', '점검필요': '#d97706', '수리후정상': '#2563eb', '미운전': '#94a3b8', '미수신': '#dc2626', '데이터불량': '#7c3aed', '판독실패': '#ca8a04' };
const GOOD = ['운전양호', '수리후정상'];
const VIEW_KEY = 'etp.home.view';
const F = { view: localStorage.getItem(VIEW_KEY) === 'full' ? 'full' : 'sum', proj: 'live', show: 'all', open: {}, due: false, long: 'live' };   // proj: live / closed, show: all | todo | check | done
let DATA = null, LOG = null, LONG = [], FAULT = null, FAULT_ERR = '';

function mount(root) {
  root.innerHTML = `<div class="wrap home v-${F.view}" id="homeRoot">
    <section class="panel kpis" id="hKpi"></section>
    <div class="home-top"><section class="panel" id="hProj"><div class="loading"><span class="spin"></span></div></section><section class="panel" id="hLong"></section></div>
    <section class="panel" id="hShip"></section>
    <div class="home-two"><section class="panel" id="hDue"></section><section class="panel" id="hEquip"></section></div>
  </div>`;
}

function refresh() {
  renderDue(); renderEquip(); renderKpi();
  loadWorks().then(rows => { const ships = byShip(rows); DATA = { ships, projects: projects(rows, ships) }; renderProj(); renderShips(); renderKpi(); })
    .catch(e => { $('hProj').innerHTML = `<div class="tab-error"><b>작업 이력을 불러오지 못했습니다</b><code>${esc(e.message)}</code></div>`; $('hShip').innerHTML = ''; });
  loadLong().then(l => { LONG = l.filter(x => x.project); renderLong(); renderKpi(); })
    .catch(e => { $('hLong').innerHTML = `<div class="tab-error"><b>장기 업무를 불러오지 못했습니다</b><code>${esc(e.message)}</code></div>`; });
  loadFaults().then(l => { FAULT = l; FAULT_ERR = ''; }, e => { FAULT_ERR = e.message; }).then(() => { if ($('hKpi')) renderKpi(); });
  if (!LOG) sb.from('v_bwts_log_latest').select('*').then(r => { if (!r.error) { LOG = r.data || []; if ($('hEquip')) { renderEquip(); renderKpi(); } } });
}

/* ───── ① 프로젝트 현황 ───── */
const tip = c => esc([dateText(c), c.vendor, c.note, c.date_basis && c.date_basis !== '작업일' && c.date_basis !== '계획' ? '날짜 기준: ' + c.date_basis : '', c.source ? '근거: ' + c.source : ''].filter(Boolean).join('\n'));
const chip = c => `<span class="sw-chip k-${c.kind}${isLate(c) ? ' late' : ''}" title="${tip(c)}"><b>${esc(c.ship)}</b>${esc(dateText(c))}</span>`;

/* 진행 중 / 완결 — a project is closed only when no ship is left or waiting for a check */
function renderProj() {
  const live = DATA.projects.filter(p => !p.closed), closed = DATA.projects.filter(p => p.closed);
  const seg = (k, t, n) => `<button class="seg${F.proj === k ? ' on' : ''}" onclick="homeTab.proj('${k}')">${t} <em>${n}</em></button>`;
  const view = `<div class="segs view-seg"><button class="seg${F.view === 'sum' ? ' on' : ''}" onclick="homeTab.view('sum')">요약</button><button class="seg${F.view === 'full' ? ' on' : ''}" onclick="homeTab.view('full')">상세</button></div>`;
  const segs = `<div class="segs">${seg('live', '진행 중', live.length)}${seg('closed', '완결', closed.length)}</div>`;
  if (F.view === 'sum' && F.proj === 'live') { $('hProj').innerHTML = `<header><h3>선박별 프로젝트</h3>${segs}${view}</header>${monthTable(live)}`; return; }
  const isClosed = F.proj === 'closed', list = isClosed ? closed : live;
  const cols = isClosed
    ? [['프로젝트', 210], ['완료 척수', 210], ['마지막 완료', 190], ['완료 선박']]
    : [['프로젝트', 210], ['완료 척수', 210], ['최근 완료', 170], ['다음 예정', 190], ['전체 완료 예상', 210], ['남은 선박']];
  const rows = list.map(p => projRow(p, isClosed, cols.length)).join('')
    || `<tr><td colspan="${cols.length}" class="muted">${isClosed ? '완결된 프로젝트가 없습니다' : '진행 중인 프로젝트가 없습니다'}</td></tr>`;
  $('hProj').innerHTML = `<header><h3>선박별 프로젝트</h3>${segs}<span class="muted">줄을 누르면 선박별 날짜가 펼쳐집니다</span>${view}</header>
    <div class="x-scroll"><table class="pj-table"><thead><tr>${cols.map(([t, w]) => `<th${w ? ` style="width:${w}px"` : ''}>${t}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

/* 요약 — project × month: which ship is due when, on one screen */
const ymOf = c => (c.date || '').slice(0, 7);
function monthTable(live) {
  const months = [...new Set(live.flatMap(p => p.left).filter(c => c.date).map(ymOf))].sort();
  const now = todayStr().slice(0, 7);
  const one = c => `<span class="m-chip k-${isLate(c) ? 'late' : c.kind}" title="${tip(c)}"><b>${esc(c.ship)}</b>${c.date && c.date.length > 7 ? Number(c.date.slice(8)) + '일' : ''}</span>`;
  const td = (l, cls) => `<td class="${cls || ''}">${l.map(one).join('')}</td>`;
  return `<div class="x-scroll"><table class="m-table"><thead><tr><th class="m-name">프로젝트</th><th class="m-prog">완료 척수</th>${months.map(m => `<th class="${m === now ? 'now' : ''}">${m}</th>`).join('')}<th>일정 미정</th><th>확인 필요</th></tr></thead><tbody>${live.map(p => `<tr>
      <td class="m-name">${esc(p.name)}</td><td class="m-prog"><div class="meter"><i style="width:${Math.round(p.done.length / p.total * 100)}%"></i></div><span class="num">${p.done.length}<em>/${p.total}</em></span></td>
      ${months.map(m => td(p.left.filter(c => ymOf(c) === m), m === now ? 'now' : '')).join('')}${td(p.left.filter(c => !c.date))}${td(p.check)}</tr>`).join('')}</tbody></table></div>
    <footer class="muted"><span class="tag k-prog">진행 중</span><span class="tag k-plan">예정</span><span class="tag k-check">확인 필요</span> 월 칸의 선박이 그달 작업 대상입니다. 날짜가 없으면 월까지만 정해진 것입니다.</footer>`;
}

function projRow(p, isClosed, span) {
  const last = p.done[0], on = F.open[p.work];
  const lastTxt = last ? `<b>${esc(last.ship)}</b> ${esc(dateText(last))}` : '<span class="muted">없음</span>';
  const tags = l => l.map(c => `<span class="tag k-${c.kind}" title="${tip(c)}">${esc(c.ship)}</span>`).join('');
  const fin = p.left.length
    ? (p.finish ? esc(p.finish) + ' 예정' : '일정 미정') + (p.finish && p.undated ? `<small>일정 미정 ${p.undated}척 별도</small>` : '')
    : '<span class="t-check">확인 후 판단</span>';
  const next = p.next ? `<b>${esc(p.next.ship)}</b> <span class="${isLate(p.next) ? 't-late' : p.next.kind === 'prog' ? 't-run' : 't-plan'}">${esc(dateText(p.next))}</span>` : '<span class="muted">없음</span>';
  return `<tr class="pj${on ? ' on' : ''}" onclick="homeTab.toggle('${esc(p.work)}')">
      <td class="pj-name"><i class="caret"></i>${esc(p.name)}</td>
      <td><div class="meter"><i style="width:${Math.round(p.done.length / p.total * 100)}%"></i></div><span class="num">${p.done.length}<em>/${p.total}</em></span></td>
      <td>${lastTxt}</td>
      ${isClosed ? `<td class="pj-left">${tags(p.done)}</td>` : `<td>${next}</td><td>${fin}</td><td class="pj-left">${tags(p.left)}${tags(p.check)}</td>`}
    </tr>` + (on ? `<tr class="pj-detail"><td colspan="${span}">
      ${[['진행·예정', p.left], ['확인 필요', p.check], ['완료', p.done]].filter(x => x[1].length)
        .map(([t, l]) => `<div class="pj-line"><span>${t} ${l.length}</span><div>${l.map(chip).join('')}</div></div>`).join('')}</td></tr>` : '');
}

/* ───── 단독 프로젝트 ───── */
function renderLong() {
  const today = todayStr(), n = k => LONG.filter(x => x.state === k).length;
  const seg = (k, t) => `<button class="seg${F.long === k ? ' on' : ''}" onclick="homeTab.long('${k}')">${t} <em>${n(k)}</em></button>`;
  const when = x => x.state === 'closed' ? '<span class="t-done">완결</span>' : x.state === 'hold' ? '<span class="muted">보류</span>'
    : x.check ? '<span class="t-check">확인 필요</span>'
    : x.date ? `<span class="${x.date < today.slice(0, x.date.length) ? 't-late' : 't-plan'}">${esc(x.date)} 예정</span>` : '<span class="muted">일정 미정</span>';
  const l = LONG.filter(x => x.state === F.long).sort((a, b) => String(a.date || '9999').localeCompare(String(b.date || '9999')));
  $('hLong').innerHTML = `<header><h3>단독 프로젝트</h3><div class="segs">${seg('live', '진행 중')}${seg('hold', '보류')}${seg('closed', '완결')}</div></header>
    <div class="lp">${l.map(x => `<div class="lp-row" title="${esc('다음 할 일: ' + x.next + (x.log ? '\n' + x.log : ''))}"><b>${esc(x.title)}</b>${when(x)}<small><em>${esc(x.ship)}</em>${esc(x.now)}</small></div>`).join('') || '<div class="muted pad">해당 프로젝트가 없습니다</div>'}</div>`;
}

/* ───── KPI ───── */
function renderKpi() {
  const bar = segs => { const s = segs.filter(x => x[1]); return `<div class="kp-bar">${s.map(([k, n]) => `<i class="b-${k}" style="flex:${n}"></i>`).join('')}</div>`; };
  const li = l => l.filter(x => x[1] != null).map(([t, n, cls]) => `<span class="${n && cls || ''}">${t} <b>${n}</b></span>`).join('');
  const box = (tab, label, big, unit, segs, items) => `<div class="kp"${tab ? ` onclick="homeTab.go('${tab}')"` : ''}><span class="kp-l">${label}</span><div class="kp-n">${big}<small>${unit}</small></div>${bar(segs)}<div class="kp-s">${li(items)}</div></div>`;
  const out = [];
  if (DATA) {
    const live = DATA.projects.filter(p => !p.closed), one = LONG.filter(x => x.state === 'live'), hold = LONG.filter(x => x.state === 'hold').length;
    const closed = DATA.projects.length - live.length + LONG.filter(x => x.state === 'closed').length, left = live.flatMap(p => p.left);
    const late = left.filter(isLate).length + one.filter(x => x.date && x.date < todayStr().slice(0, x.date.length)).length;
    const now = todayStr().slice(0, 7), m = left.filter(c => ymOf(c) === now && !isLate(c)).length + one.filter(x => (x.date || '').slice(0, 7) === now).length;
    out.push(box('', '진행 중 프로젝트', live.length + one.length, '건', [['pri', live.length + one.length], ['off', hold], ['ok', closed]], [['이번 달 예정', m], ['보류', hold], ['완결', closed], ['지연', late || null, 'bad']]));
  }
  if (FAULT) {
    const u = uptime(FAULT), pct = x => x.up == null ? '–' : x.up.toFixed(1), all = [...u.bwts.ships, ...u.egcs.ships];
    const tipUp = [['BWTS', u.bwts], ['EGCS', u.egcs]].map(([s, x]) => `${s} ${x.total}척 · 불가 ${x.down}일 / 척당 ${x.span}일\n` + x.ships.map(v => `  ${v.code} ${v.down}일 — ` + v.rows.map(f => `${f.start_date} ~ ${f.end_date || '수리 중'} ${f.note}`).join(' / ')).join('\n')).join('\n');
    const row = (s, x) => `<div class="kp-n"><em>${s}</em>${pct(x)}<small>%</small></div>`;
    out.push(`<div class="kp" title="${esc(tipUp)}"><span class="kp-l">올해 가동률</span><div class="kp-two">${row('BWTS', u.bwts)}${row('EGCS', u.egcs)}</div>${bar([['ok', u.bwts.up + u.egcs.up], ['bad', 200 - u.bwts.up - u.egcs.up]])}<div class="kp-s">${all.some(v => v.open != null) ? all.filter(v => v.open != null).map(v => `<span class="bad">사용 불가 ${esc(v.code)} <b>${v.open}일째</b></span>`).join('') : '<span>현재 사용 불가 없음</span>'}</div></div>`);
  } else if (FAULT_ERR) out.push(`<div class="kp"><span class="kp-l">올해 가동률</span><div class="kp-s">${esc(FAULT_ERR)}</div></div>`);
  try {
    const k = calKpis();
    [['bwtsCal', 'BWTS 검교정 관리율', k.bwts], ['egcsCal', 'EGCS 검교정 관리율', k.egcs]].forEach(([tab, t, n]) => out.push(box(tab, t, n.total ? Math.round((n.ok + n.soon) / n.total * 100) : '–', '%',
      [['ok', n.ok], ['soon', n.soon], ['bad', n.expired], ['off', n.unknown]], [['정상', n.ok], ['임박', n.soon, 'soon'], ['만료', n.expired, 'bad'], ['미상', n.unknown || null]])));
  } catch (e) { out.push(`<div class="kp"><span class="kp-l">검교정</span><div class="kp-s">${esc(e.message)}</div></div>`); }
  if (LOG) {
    const period = LOG.map(x => x.period).sort().pop() || '', rows = LOG.filter(x => x.period === period);
    const c = f => rows.filter(x => f(x.display_grade)).length, good = c(g => GOOD.includes(g)), off = c(g => g === '미운전');
    out.push(box('bwtsLog', `BWTS 로그 양호 <em>${esc(period)}</em>`, good, '/' + rows.length + '척', [['ok', good], ['off', off], ['soon', rows.length - good - off]], [['양호', good], ['미운전', off], ['점검·기타', rows.length - good - off, 'soon']]));
  }
  // 고장·수리 = work on one ship's equipment. Documents, replies, settlements, calibration
  // and fleet-wide items share the same table but are not repairs.
  const NOT_FIX = ['자료작성', '회신', '정산', '검교정', '기타'];
  const open = S.REPAIRS.filter(r => (r.status || '') !== '완료'), fixAll = open.filter(r => r.ship_code && !NOT_FIX.includes(r.category));
  const fix = fixAll.filter(r => r.status !== '보류'), hold = fixAll.length - fix.length, etc = open.length - fixAll.length;
  const bw = fix.filter(r => (r.system || '').toUpperCase() === 'BWTS').length;
  out.push(box('repairs', '진행 중 고장·수리', fix.length, '건', [['pri', bw], ['pri2', fix.length - bw]], [['BWTS', bw], ['EGCS', fix.length - bw], ['보류', hold || null], ['서류 등', etc || null]]));
  $('hKpi').innerHTML = out.join('');
}

/* ───── ② 선박별 작업 현황 ───── */
const SECTIONS = [['todo', '남은 작업 있음'], ['check', '확인 필요'], ['done', '남은 작업 없음'], ['none', '작업 기록 없음']];

function cell(c, first) {
  const f = first ? ' gl' : '';
  if (!c) return `<td class="sw none${f}">–</td>`;
  const dim = F.show !== 'all' && !({ todo: ['plan', 'prog'], check: ['check'], done: ['done'] }[F.show].includes(c.kind)) ? ' dim' : '';
  const m = /^(\d{4}-\d{2}(?:-\d{2})?)\s*(.*)$/.exec(dateText(c));
  const body = m ? `<b>${m[1]}</b>${m[2] ? `<small>${esc(m[2])}</small>` : ''}` : esc(dateText(c));
  return `<td class="sw k-${c.kind}${isLate(c) ? ' late' : ''}${dim}${f}" title="${tip(c)}"><span>${body}</span></td>`;
}

function renderShips() {
  const ships = DATA.ships;
  const n = { todo: 0, check: 0, done: 0 };
  ships.forEach(s => { n.todo += s.todo.length; n.check += s.check.length; n.done += s.done.length; });
  const btn = (k, t, c) => `<button class="seg${F.show === k ? ' on' : ''}" onclick="homeTab.show('${k}')">${t}${c == null ? '' : ` <em>${c}</em>`}</button>`;
  const starts = new Set(GROUPS.map(g => g.works[0]));
  const head = `<tr class="g"><th rowspan="2" class="s1">선박</th><th rowspan="2" class="s2">다음 작업</th>${GROUPS.map(g => `<th colspan="${g.works.length}" class="gl">${g.name}</th>`).join('')}<th rowspan="2" class="gl">다음 입거</th></tr>
    <tr>${WORKS.map(w => `<th class="${starts.has(w) ? 'gl' : ''}">${esc(LABEL[w] || w)}</th>`).join('')}</tr>`;
  const body = SECTIONS.map(([k, t]) => {
    let l = ships.filter(s => s.group === k);
    if (F.show === 'todo') l = l.filter(s => s.todo.length);
    if (F.show === 'check') l = l.filter(s => s.check.length);
    if (F.show === 'done') l = l.filter(s => s.done.length);
    if (!l.length) return '';
    if (k === 'todo') l = l.slice().sort((a, b) => String(a.todo[0].date || '9999').localeCompare(String(b.todo[0].date || '9999')));
    return `<tbody><tr class="sec sec-${k}"><td colspan="${WORKS.length + 3}"><span>${t}</span> ${l.length}척</td></tr>` + l.map(s => {
      const t0 = s.todo[0];
      const nxt = t0 ? `<b>${esc(LABEL[t0.work] || t0.work)}</b> <span class="${isLate(t0) ? 't-late' : t0.kind === 'prog' ? 't-run' : 't-plan'}">${esc(dateText(t0))}</span>${s.todo.length > 1 ? `<small>외 ${s.todo.length - 1}건</small>` : ''}`
        : s.check.length ? `<span class="t-check">확인 필요 ${s.check.length}건</span>` : '<span class="muted">없음</span>';
      return `<tr><td class="s1" title="${esc(s.name)}"><b>${esc(s.code)}</b></td><td class="s2">${nxt}</td>${WORKS.map(w => cell(s.cells[w], starts.has(w))).join('')}<td class="gl dock">${esc((s.next && s.next.date) || '미확인')}</td></tr>`;
    }).join('') + '</tbody>';
  }).join('');
  $('hShip').innerHTML = `<header><h3>선박별 작업 현황</h3>
      <div class="segs">${btn('all', '전체')}${btn('todo', '진행·예정', n.todo)}${btn('check', '확인 필요', n.check)}${btn('done', '완료', n.done)}</div>
      <div class="legend"><span class="tag k-done">완료</span><span class="tag k-prog">진행 중</span><span class="tag k-plan">예정</span><span class="tag k-check">확인 필요</span><span class="muted">– 기록 없음</span></div></header>
    <div class="x-scroll"><table class="sw-table"><thead>${head}</thead>${body}</table></div>
    <footer class="muted">칸에 마우스를 올리면 업체·내용·근거가 나옵니다. 일자가 없는 완료 건은 월까지만 확인된 것입니다.</footer>`;
}

/* ───── ③ 기한 업무 ───── */
function renderDue() {
  const today = todayStr();
  const d = new Date(today + 'T00:00:00'); d.setDate(d.getDate() + 7);
  const wk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const list = S.TASKS.filter(t => t.status !== '완료' && t.status !== '보류' && ((t.due_date && t.due_date <= wk) || t.urgency === '상'))
    .sort((a, b) => (b.urgency === '상') - (a.urgency === '상') || String(a.due_date || '9999').localeCompare(String(b.due_date || '9999')));
  const late = list.filter(t => t.due_date && t.due_date < today).length;
  const show = F.due ? list : list.slice(0, 10);
  $('hDue').innerHTML = `<header><h3>기한 업무</h3><span class="muted">기한 지남 ${late}건 · 7일 안 ${list.length - late}건</span></header>` +
    (show.length ? '<div class="due">' + show.map(t => {
      const rep = t.system === 'BWTS' || t.system === 'EGCS';
      const ov = t.due_date && t.due_date < today;
      return `<div class="due-row" onclick="${rep ? `homeTab.focusRepair('${esc(t.id)}')` : "homeTab.go('work')"}"><span class="d${ov ? ' t-late' : ''}">${esc(t.due_date || '기한 없음')}</span><b>${esc(t.ship_code || '공통')}</b><span class="t">${t.urgency === '상' ? '<span class="tag k-late">긴급</span>' : ''}${esc(t.title || t.symptom || '')}</span><span class="status-select st-${esc(t.status)} flat">${esc(t.status)}</span></div>`;
    }).join('') + '</div>' : '<div class="muted pad">7일 안에 기한인 업무가 없습니다</div>') +
    (list.length > 10 ? `<button class="more" onclick="homeTab.due()">${F.due ? '접기' : `나머지 ${list.length - 10}건 보기`}</button>` : '');
}

/* ───── ④ 기기 관리 ───── */
function logPanel() {
  const log = LOG || [];
  const period = log.map(x => x.period).sort().pop() || '';
  const rows = log.filter(x => x.period === period);
  const cnt = {}; rows.forEach(x => { cnt[x.display_grade] = (cnt[x.display_grade] || 0) + 1; });
  const good = GOOD.reduce((a, g) => a + (cnt[g] || 0), 0);
  const bad = rows.filter(x => !GOOD.includes(x.display_grade)).sort((a, b) => GRADES.indexOf(a.display_grade) - GRADES.indexOf(b.display_grade));
  return panelHtml({ title: 'BWTS 로그', unit: period, tab: 'bwtsLog', big: rows.length ? `${good}/${rows.length}` : '—', bigLabel: '양호', bigCls: '',
    segs: GRADES.filter(g => cnt[g]).map(g => ({ n: cnt[g], label: g, color: GRADE_DOT[g] })),
    chips: bad.map(x => ({ text: x.ship_code, color: GRADE_DOT[x.display_grade], title: x.display_grade })), chipsEmpty: '전 선박 양호' });
}
function renderEquip() {
  let cal; try { cal = calPanelsHtml(); } catch (e) { cal = `<div class="muted pad">검교정 요약 불가 — ${esc(e.message)}</div>`; }
  $('hEquip').innerHTML = `<header><h3>기기 관리</h3><a class="muted" href="https://dashboard.kmtcdash.com/" target="_blank" rel="noopener">가동률은 공무팀 대시보드</a></header><div class="eq">${cal}${logPanel()}</div>`;
}

window.homeTab = {
  go, focusRepair: id => go('repairs', { focus: id }),
  view: k => { F.view = k; localStorage.setItem(VIEW_KEY, k); $('homeRoot').className = 'wrap home v-' + k; renderProj(); },
  long: k => { F.long = k; renderLong(); },
  proj: k => { F.proj = k; renderProj(); },
  toggle: w => { F.open[w] = !F.open[w]; renderProj(); },
  show: k => { F.show = k; renderShips(); },
  due: () => { F.due = !F.due; renderDue(); },
};

export default { id: 'home', mount, refresh };
