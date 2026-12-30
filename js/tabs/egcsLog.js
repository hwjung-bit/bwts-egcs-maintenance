// 🧪 EGCS 로그 — vessel × month grade matrix, same layout as the BWTS 로그 tab.
// Data = latest watch_snapshot (system 'EGCS_LOG') written by
// pipelines/egcs_log/publish_snapshot.py from the monthly LOG analysis.
// Grading rules live in pipelines/egcs_log/grading.py + contracts/thresholds.json → egcs_log.
import { sb } from '../core/supabase.js';
import { $, esc } from '../core/dom.js';
import { getShipOrder, shipByCode } from '../shared/ships.js';
import { requireTH } from '../shared/thresholds.js';

const GRADES = ['정상', '주의', '이상', '미가동'];
const STYLE = {
  '정상':     { bg: '#E3F4E3', fg: '#1B6B1F', icon: '✓' },
  '주의': { bg: '#FFE3A3', fg: '#6B4500', icon: '!' },
  '이상':     { bg: '#D03B3B', fg: '#FFFFFF', icon: '✕' },
  '미가동':   { bg: '#EEF0F3', fg: '#64748b', icon: '–' },
  '자료없음': { bg: '#EEF0F3', fg: '#64748b', icon: '–' },
};
const PARTS = [['cems', 'CEMS'], ['ph', 'pH'], ['pah', 'PAH'], ['turb', '탁도']];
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
  add('pH', s.ph, s.ph_over);
  add('PAH (µg/L)', s.pah, s.pah_over);
  add('탁도 (NTU)', s.turb, s.turb_over);
  return out;
}

// Gauge: green zone = normal range, dark bar = 5~95% of the month, dot = average.
function gauge(name, d, lo, hi, max, text) {
  if (!d) return '';
  const x = v => Math.max(0, Math.min(100, v / max * 100));
  const ok = d.avg >= lo && d.avg <= hi;
  const col = ok ? '#1B6B1F' : '#D03B3B';
  const a = x(d.p5), w = Math.max(1.5, x(d.p95) - a);
  const tip = `${name} 평균 ${num(d.avg)} · 대부분 ${num(d.p5)}~${num(d.p95)} · 최저 ${num(d.min)} / 최대 ${num(d.max)}`;
  return `<div title="${esc(tip)}" style="margin-top:8px">
    <div style="display:flex;align-items:baseline;gap:6px;font-size:11px;color:#64748b"><span>${esc(name)}</span>
      <b style="font-size:18px;color:#1e293b">${num(d.avg)}</b><span style="margin-left:auto;white-space:nowrap">정상 <b style="color:#1B6B1F">${esc(text)}</b></span></div>
    <div style="position:relative;height:16px;margin-top:3px;background:#F1D9D9;border-radius:4px">
      <div style="position:absolute;top:0;bottom:0;left:${x(lo)}%;width:${x(hi) - x(lo)}%;background:#A9DBA9;border-radius:4px"></div>
      <div style="position:absolute;top:6px;height:4px;left:${a}%;width:${w}%;background:#475569;border-radius:2px"></div>
      <div style="position:absolute;top:2px;width:12px;height:12px;left:calc(${x(d.avg)}% - 6px);background:${col};border-radius:50%;box-shadow:0 0 0 2px #fff"></div>
    </div></div>`;
}
function gauges(k, s, th) {
  if (k === 'cems') return gauge('SO2/CO2 비율', s.ratio, 0, th.ratio_global, th.ratio_global * 2, `${th.ratio_global} 이하 (ECA ${th.ratio_eca})`) +
    gauge('CO2 %', s.co2, th.co2_valid, th.co2_high, th.co2_high * 2, `${th.co2_valid}~${th.co2_high}`) +
    gauge('정지 중 SO2 ppm', s.so2_off && { ...s.so2_off, avg: Math.max(s.so2_off.med, s.so2_off.end) }, -5, th.so2_off_warn, th.so2_off_bad * 2, `0 부근 (${th.so2_off_warn} 미만)`);
  if (k === 'ph') return gauge('pH', s.ph, th.ph_out_min, th.ph_out_max, 14, `${th.ph_out_min}~${th.ph_out_max}`);
  if (k === 'pah') return gauge('PAH µg/L', s.pah, 0, th.pah_ref, th.pah_ref * 2, `${th.pah_ref} 이하`);
  return gauge('탁도 NTU', s.turb, 0, th.turb_ref, th.turb_ref * 2, `${th.turb_ref} 이하`);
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
  $('elLegend').innerHTML = '이상 = 실제 문제 · 주의 = 곧 문제 될 수 있음 · 셀 클릭 → 상세 · 빈칸 = 자료 없음' +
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
      const sub = PARTS.filter(([k]) => c[k] && ['이상', '주의'].includes(c[k].g)).map(([, n]) => n).join('·');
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
  if (!c || !c.ph) { box.style.display = 'none'; return; }
  box.style.display = '';
  const th = requireTH('egcs_log');
  const stats = c.stats || {};
  const cards = PARTS.map(([k, n]) => {
    const p = c[k], t = STYLE[p.g] || STYLE['미가동'];
    return `<div style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;background:#fff">
      <div style="background:${t.bg};color:${t.fg};padding:6px 12px;display:flex;justify-content:space-between;font-size:14px;font-weight:700">
        <span>${n}</span><span>${t.icon} ${esc(p.g)}</span></div>
      <div style="padding:2px 12px 10px">${p.g === '자료없음' ? '' : gauges(k, stats, th)}
        ${p.why.length ? `<ul style="margin:8px 0 0;padding-left:16px;font-size:12px;color:#334155">${p.why.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      </div></div>`;
  }).join('');
  const months = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
  const strip = PARTS.map(([k, n]) => `<tr><td style="padding:2px 8px 2px 0;font-size:12px;font-weight:700;white-space:nowrap">${n}</td>` +
    months.map(m => {
      const x = s.months[`${F.year}-${m}`], g = x && x[k] && x[k].g, t = g && STYLE[g];
      const on = `${F.year}-${m}` === selected.period ? 'outline:2px solid #2563eb;' : '';
      return `<td style="padding:1px"><div title="${+m}월 ${n} ${g || '자료 없음'}" style="height:22px;line-height:22px;text-align:center;border-radius:4px;` +
        `font-size:12px;font-weight:700;${on}${t ? `background:${t.bg};color:${t.fg}` : 'background:#fafafa'}">${t ? t.icon : ''}</div></td>`;
    }).join('') + '</tr>').join('');
  const rows = valueRows(stats).map(r => `<tr>${r.map((v, i) =>
    `<td style="white-space:nowrap;${i ? 'text-align:right' : 'font-weight:700'}">${v}</td>`).join('')}</tr>`).join('');
  box.innerHTML = `
  <div class="bl-head">
    <b>${esc(selected.code)}</b> ${esc(selected.period)}
    <span class="muted" style="font-size:11px">가동 ${num(stats.run_h, 0)}시간</span>
    <div class="spacer"></div>
    <button class="refresh-btn" onclick="egcsLogTab.close()">✕</button>
  </div>
  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px;align-items:stretch">${cards}</div>
  <div class="muted" style="font-size:11px;margin:6px 0 14px">초록 = 정상 범위 · 점 = 월 평균 (정지 중 SO2는 월 중앙값·월말 값 중 큰 값) · 진한 막대 = 대부분의 값</div>
  <div style="max-width:720px;overflow-x:auto"><table style="width:100%;min-width:460px;table-layout:fixed;border-collapse:collapse">
    <tr><td style="width:52px"></td>${months.map(m => `<td style="text-align:center;white-space:nowrap;padding:2px 0;font-size:11px;color:#64748b">${+m}월</td>`).join('')}</tr>${strip}</table></div>
  <details style="margin-top:10px;font-size:12px"><summary style="cursor:pointer;color:#64748b">숫자로 보기</summary>
    <div style="overflow-x:auto;max-width:720px"><table class="cal-table" style="width:100%"><thead><tr>${
      ['항목', '평균', '대부분 범위', '초과 비율', '최장 연속', '최저 / 최대'].map((h, i) => `<th${i ? ' style="text-align:right"' : ''}>${h}</th>`).join('')
    }</tr></thead><tbody>${rows}</tbody></table></div>${
      c.notes.length ? `<div class="muted" style="margin-top:6px">참고: ${esc(c.notes.join(' · '))}</div>` : ''}</details>`;
}

function close() { selected = null; $('elDetail').style.display = 'none'; renderMatrix(); }

window.egcsLogTab = { select, close };

export default { id: 'egcsLog', mount, refresh };
