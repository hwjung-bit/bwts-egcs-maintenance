// 🧪 EGCS 로그 — vessel × month grade matrix, same layout as the BWTS 로그 tab.
// Data = latest watch_snapshot (system 'EGCS_LOG') written by
// pipelines/egcs_log/publish_snapshot.py from the monthly LOG analysis.
// Grading rules live in pipelines/egcs_log/grading.py + contracts/thresholds.json → egcs_log.
import { sb } from '../core/supabase.js';
import { $, esc } from '../core/dom.js';
import { getShipOrder, shipByCode } from '../shared/ships.js';

const GRADES = ['정상', '검토필요', '이상', '미가동'];
const STYLE = {
  '정상':     { bg: '#E8F5E9', fg: '#2E7D32' },
  '검토필요': { bg: '#FFF3E0', fg: '#E65100' },
  '이상':     { bg: '#FFEBEE', fg: '#C62828' },
  '미가동':   { bg: '#F5F5F5', fg: '#757575' },
  '자료없음': { bg: '#F5F5F5', fg: '#9e9e9e' },
};
const PARTS = [['cems', 'CEMS'], ['wms1', 'WMS-1'], ['wms2', 'WMS-2']];
const badge = g => { const t = STYLE[g] || STYLE['미가동'];
  return `<span class="bl-badge" style="background:${t.bg};color:${t.fg};white-space:nowrap">${esc(g)}</span>`; };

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
  for (const [k, label] of [['wms1', 'WMS-1'], ['wms2', 'WMS-2']]) {
    const w = s[k];
    if (!w) continue;
    add(`${label} pH`, w.ph, w.ph_over);
    add(`${label} PAH (µg/L)`, w.pah, w.pah_over);
    add(`${label} 탁도 (NTU)`, w.turb, k === 'wms2' ? w.turb_over : null);   // limit applies to discharge only
  }
  return out;
}

const F = { year: String(new Date().getFullYear()), filter: '' };
let SNAP = null;          // {date, payload:{ships, meta}}
let selected = null;      // {code, period}

function mount(root) {
  root.innerHTML = `
  <div class="filters">
    <select id="elYear"></select>
    <select id="elFilter" title="판정으로 걸러보기"></select>
    <button class="refresh-btn" id="elReload">새로고침</button>
    <span class="count" id="elCnt"></span>
  </div>
  <div class="wrap">
    <div id="elMatrix"></div>
    <div id="elDetail" class="bl-detail" style="display:none"></div>
    <div id="elLegend" style="margin-top:8px;color:#94a3b8;font-size:11px"></div>
  </div>`;
  $('elYear').onchange = e => { F.year = e.target.value; selected = null; render(); };
  $('elFilter').onchange = e => { F.filter = e.target.value; render(); };
  $('elReload').onclick = () => { SNAP = null; refresh(); };
}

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
  $('elFilter').innerHTML = `<option value="">전체 (${cells.length})</option>` +
    GRADES.map(g => `<option value="${g}"${F.filter === g ? ' selected' : ''}>${g} (${cnt(g)})</option>`).join('');
  const meta = SNAP.payload.meta || {};
  $('elCnt').innerHTML = `${cells.length} vessel-months <span class="muted" style="margin-left:8px;font-size:11px">` +
    `분석 기준일 ${esc(SNAP.date)}</span>`;
  $('elLegend').innerHTML = '셀 클릭 → 월 상세 · 한 번씩 튄 값은 정상 처리 · 빈칸 = 자료 없음' +
    (meta.missing && meta.missing.length ? ` (${esc(meta.missing_month.slice(5))}월: ${esc(meta.missing.join('·'))})` : '');
  renderMatrix();
  if (selected) renderDetail(); else $('elDetail').style.display = 'none';
}

function egcsShips() {
  const ships = SNAP.payload.ships;
  return getShipOrder().filter(c => ships[c] || ((shipByCode(c) || {}).egcs_maker || ''));
}

function renderMatrix() {
  const ships = SNAP.payload.ships;
  const months = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
  const head = '<tr><th style="width:56px">선박</th>' + months.map(m => `<th style="text-align:center">${+m}월</th>`).join('') + '</tr>';
  const body = egcsShips().map(code => {
    const s = ships[code];
    const tds = months.map(m => {
      const period = F.year + '-' + m;
      const c = s && s.months[period];
      if (!c) return '<td class="bl-cell bl-empty"></td>';
      const st = STYLE[c.grade] || STYLE['미가동'];
      const dim = !F.filter || F.filter === c.grade ? '' : 'opacity:.18;';
      const sel = selected && selected.code === code && selected.period === period ? 'outline:2px solid #2563eb;' : '';
      const sub = PARTS.filter(([k]) => c[k] && ['이상', '검토필요'].includes(c[k].g)).map(([, n]) => n).join('·');
      return `<td class="bl-cell" style="background:${st.bg};color:${st.fg};${dim}${sel}" ` +
        `onclick="egcsLogTab.select('${esc(code)}','${period}')" title="${esc(code)} ${period} ${esc(c.grade)}` +
        `${c.reasons.length ? ' — ' + esc(c.reasons.join(', ')) : ''}">` +
        `<div class="bl-g">${esc(c.grade)}</div><div class="bl-sub">${esc(sub)}</div></td>`;
    }).join('');
    const maker = (shipByCode(code) || {}).egcs_maker || '';
    return `<tr><td><b>${esc(code)}</b><div style="font-size:10px;color:#94a3b8">${esc(maker)}</div></td>${tds}</tr>`;
  }).join('');
  $('elMatrix').innerHTML = `<div style="overflow-x:auto"><table class="bl-matrix" style="min-width:900px"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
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
  if (!c || !c.cems) { box.style.display = 'none'; return; }
  box.style.display = '';
  const td = (v, x = '') => `<td style="${x}">${v}</td>`;
  const opinion = PARTS.map(([k, n]) => `<tr>${td(`<b>${n}</b>`, 'width:70px')}${td(badge(c[k].g), 'width:90px')}` +
    `${td(esc(c[k].why.join(' · ')) || '<span class="muted">—</span>', 'white-space:normal')}</tr>`).join('');
  const values = valueRows(c.stats || {}).map(r => `<tr>${r.map((v, i) =>
    td(i ? v : `<b>${esc(v)}</b>`, i ? 'text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums' : 'white-space:nowrap')).join('')}</tr>`).join('');
  const year = Object.entries(s.months).filter(([m, x]) => m.startsWith(F.year) && x.cems).sort()
    .map(([m, x]) => `<tr${m === selected.period ? ' style="background:#eff6ff"' : ''}>${td(+m.slice(5) + '월')}` +
      PARTS.map(([k]) => td(badge(x[k].g))).join('') + '</tr>').join('');
  const table = (head, body, right) => `<table class="cal-table" style="width:100%"><thead><tr>` +
    head.map((h, i) => `<th${i && right ? ' style="text-align:right"' : ''}>${h}</th>`).join('') + `</tr></thead><tbody>${body}</tbody></table>`;
  box.innerHTML = `
  <div class="bl-head">
    <b>${esc(selected.code)}</b> ${esc(selected.period)}
    <span class="muted" style="font-size:11px">가동 ${num((c.stats || {}).run_h, 0)}시간</span>
    <div class="spacer"></div>
    <button class="refresh-btn" onclick="egcsLogTab.close()">✕</button>
  </div>
  <div class="bl-sec" style="margin-bottom:14px"><h4>종합 소견</h4>
    <table class="cal-table" style="width:100%"><tbody>${opinion}</tbody></table>
    ${c.notes.length ? `<div class="muted" style="font-size:11px;margin-top:6px">참고: ${esc(c.notes.join(' · '))}</div>` : ''}</div>
  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:16px;align-items:start">
    <div class="bl-sec" style="overflow-x:auto"><h4>월 지표 (가동 중)</h4>
      ${table(['항목', '평균', '대부분 범위', '초과 비율', '최장 연속', '최저 / 최대'], values, true)}</div>
    <div class="bl-sec"><h4>${F.year}년 월별</h4>${table(['월', 'CEMS', 'WMS-1', 'WMS-2'], year)}</div>
  </div>`;
}

function close() { selected = null; $('elDetail').style.display = 'none'; renderMatrix(); }

window.egcsLogTab = { select, close };

export default { id: 'egcsLog', mount, refresh };
