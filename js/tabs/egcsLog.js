// 🧪 EGCS 로그 — vessel × month grade matrix, same layout as the BWTS 로그 tab.
// Data = latest watch_snapshot (system 'EGCS_LOG') written by
// pipelines/egcs_log/publish_snapshot.py from the monthly LOG analysis.
// Grades and their rules come from contracts/thresholds.json → egcs_log.
import { sb } from '../core/supabase.js';
import { $, esc } from '../core/dom.js';
import { getShipOrder, shipByCode } from '../shared/ships.js';
import { requireTH } from '../shared/thresholds.js';

const GRADES = ['정상', '초과의심', '센서이상', 'WMS의심', '미가동'];
const STYLE = {
  '정상':     { bg: '#E8F5E9', fg: '#2E7D32' },
  '초과의심': { bg: '#FFEBEE', fg: '#C62828' },
  '센서이상': { bg: '#FFF3E0', fg: '#E65100' },
  'WMS의심':  { bg: '#F3E5F5', fg: '#6A1B9A' },
  '미가동':   { bg: '#F5F5F5', fg: '#757575' },
};
const STAT_COLS = [
  ['days', '일수'], ['run', '가동행'], ['ratio_avg', '비율 평균'], ['ratio_max', '비율 최대'],
  ['r217v', '유효>21.7'], ['r43v', '유효>4.3'], ['so2_zero', 'SO2 0'], ['co2_low', 'CO2<1%'],
  ['bad999', '-999'], ['ph_min', 'pH 최저'], ['ph_max', 'pH 최대'], ['pah_max', 'PAH 최대'],
  ['turb_max', '탁도 최대'], ['turb_gt25', '탁도>25'], ['notcomp', 'Not in Compliance'],
];
const LEVEL = { '심각': '#C62828', '주의': '#E65100' };

const F = { year: String(new Date().getFullYear()), filter: '' };
let SNAP = null;          // {date, payload:{ships, meta}}
let selected = null;      // {code, period}

function mount(root) {
  root.innerHTML = `
  <div class="filters">
    <select id="elYear"></select>
    <select id="elFilter" title="판정으로 걸러보기"></select>
    <button class="refresh-btn" id="elReload">🔄 새로고침</button>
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
  const th = requireTH('egcs_log');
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
  $('elLegend').innerHTML = `셀 클릭 → 월 상세 · 초과의심 = CO2 2% 이상 구간 SO2/CO2 비율 ${th.ratio_global} 초과 ` +
    `${th.exceed_min_rows}행 이상(미만은 순간 튐 참고) · 센서이상 = CO2 1% 미만·SO2 0·-999 가동행의 ` +
    `${Math.round(th.invalid_share * 100)}% 이상 또는 비율 고착 · WMS의심 = pH ${th.ph_bad_max}↑ 또는 탁도 ${th.turb_sat} 포화 · ` +
    `빈칸 = 자료 없음(미수신 포함${meta.missing_nov ? ', 11월 미수신 ' + esc(meta.missing_nov.join('·')) : ''}) · ` +
    `ECA ${th.ratio_eca} 는 항해구역 미판정이라 참고만 · 출처: ${esc(meta.source || '')}`;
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
    const fd = s && s.finding;
    const tds = months.map(m => {
      const period = F.year + '-' + m;
      const c = s && s.months[period];
      if (!c) return '<td class="bl-cell bl-empty"></td>';
      const st = STYLE[c.grade] || STYLE['미가동'];
      const dim = !F.filter || F.filter === c.grade ? '' : 'opacity:.18;';
      const sel = selected && selected.code === code && selected.period === period ? 'outline:2px solid #2563eb;' : '';
      const sub = c.stats && c.stats.run ? `가동 ${Number(c.stats.run).toLocaleString()}` : '';
      return `<td class="bl-cell" style="background:${st.bg};color:${st.fg};${dim}${sel}" ` +
        `onclick="egcsLogTab.select('${esc(code)}','${period}')" title="${esc(code)} ${period} ${esc(c.grade)}` +
        `${c.reasons.length ? ' — ' + esc(c.reasons.join(', ')) : ''}">` +
        `<div class="bl-g">${esc(c.grade)}</div><div class="bl-sub">${esc(sub)}</div></td>`;
    }).join('');
    const maker = (shipByCode(code) || {}).egcs_maker || '';
    const lv = fd ? `<span style="color:${LEVEL[fd.level] || '#64748b'};font-weight:700;white-space:nowrap"> ${esc(fd.level)}</span>` : '';
    return `<tr><td><b>${esc(code)}</b>${lv}<div style="font-size:10px;color:#94a3b8">${esc(maker)}</div></td>${tds}</tr>`;
  }).join('');
  $('elMatrix').innerHTML = `<div style="overflow-x:auto"><table class="bl-matrix"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
}

function select(code, period) {
  selected = { code, period };
  renderMatrix();
  renderDetail();
  $('elDetail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function fmt(v) {
  if (v == null || v === '') return '—';
  return typeof v === 'number' ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : esc(String(v));
}

function renderDetail() {
  const s = SNAP.payload.ships[selected.code];
  const c = s && s.months[selected.period];
  const box = $('elDetail');
  if (!c) { box.style.display = 'none'; return; }
  box.style.display = '';
  const st = STYLE[c.grade] || STYLE['미가동'];
  const stats = c.stats || {};
  const statRows = STAT_COLS.filter(([k]) => stats[k] != null)
    .map(([k, l]) => `<tr><td>${l}</td><td style="text-align:right;font-variant-numeric:tabular-nums">${fmt(stats[k])}</td></tr>`).join('');
  const year = Object.entries(s.months).filter(([m]) => m.startsWith(F.year)).sort()
    .map(([m, x]) => `<tr${m === selected.period ? ' style="background:#eff6ff"' : ''}><td>${m}</td>` +
      `<td><span class="bl-badge" style="background:${(STYLE[x.grade] || {}).bg};color:${(STYLE[x.grade] || {}).fg}">${esc(x.grade)}</span></td>` +
      `<td style="white-space:normal">${esc(x.reasons.join(' · '))}</td></tr>`).join('');
  const fd = s.finding;
  box.innerHTML = `
  <div class="bl-head">
    <span class="bl-badge" style="background:${st.bg};color:${st.fg}">${esc(c.grade)}</span>
    <b>${esc(selected.code)}</b> ${esc(selected.period)}
    <span class="muted" style="font-size:11px">자료 ${esc(s.src || '')} · ${esc(stats.first || '')} ~ ${esc(stats.last || '')}</span>
    <div class="spacer"></div>
    <button class="refresh-btn" onclick="egcsLogTab.close()">✕</button>
  </div>
  <div class="bl-grid">
    <div class="bl-sec"><h4>판정 사유</h4><ul>${c.reasons.map(x => `<li>${esc(x)}</li>`).join('') || '<li class="muted">—</li>'}</ul></div>
    <div class="bl-sec"><h4>월 지표</h4><table class="cal-table">${statRows}</table></div>
    ${fd ? `<div class="bl-sec" style="border-left:3px solid ${LEVEL[fd.level] || '#94a3b8'};padding-left:8px">` +
      `<h4>선박 종합 소견 (${esc(fd.level)}, ${esc(SNAP.date)})</h4><div style="line-height:1.6">${esc(fd.text)}</div></div>` : ''}
  </div>
  <div class="bl-sec"><h4>${esc(selected.code)} ${F.year}년 월별</h4>
    <table class="cal-table" style="width:100%"><thead><tr><th>월</th><th>판정</th><th>사유</th></tr></thead><tbody>${year}</tbody></table></div>`;
}

function close() { selected = null; $('elDetail').style.display = 'none'; renderMatrix(); }

window.egcsLogTab = { select, close };

export default { id: 'egcsLog', mount, refresh };
