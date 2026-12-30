// EGCS 검교정 — WMS1/WMS2 sensor matrix. Cycles come from thresholds.json.
import { S } from '../core/state.js';
import { sb, dbSave } from '../core/supabase.js';
import { $, esc, placePopup, toast } from '../core/dom.js';
import { requireTH } from '../shared/thresholds.js';
import { daysUntil, addMonths, dLabel } from '../shared/dates.js';
import { getShipOrder, shipByCode } from '../shared/ships.js';
import { calMailLink } from '../shared/calMail.js';

function getShipWms(code) {
  const s = shipByCode(code);
  const w = String(s && s.wms || '').toUpperCase();
  if (w.indexOf('TRI') >= 0) return 'TRIOS';
  if (w.indexOf('GI') >= 0 || w.indexOf('GREEN') >= 0) return 'GI';
  return '';
}
/* Infer the sensor model from WMS maker + sensor kind; GI PAH needs the
   model column because several models exist. */
export function sensorModel(code, equip, model, CYCLE) {
  const maker = getShipWms(code);
  const kind = /PAH/.test(equip) ? 'PAH' : /TURB/.test(equip) ? 'TURB' : 'PH';
  if (maker === 'TRIOS') return kind === 'PAH' ? 'enviroFlu' : (kind === 'TURB' ? 'TTurb' : 'TpH-D');
  if (maker === 'GI') {
    if (kind === 'TURB') return 'G6120';
    if (kind === 'PH') return 'G6130';
    return (model && CYCLE[model]) ? model : null;
  }
  return null;
}
function level(days, warn) {
  return days <= 0 ? 'expired' : (days <= warn ? 'soon' : 'ok');
}
/* One sensor cell's judgment — the earlier of cal/repl due. The calibration
   summary (js/shared/calSummary.js) calls this too, so it can never disagree
   with the matrix. */
export function egcsCellStatus(d, CYCLE, WARN) {
  if (!d.last_date) return { lv: 'unknown', why: '검교정일 미기재' };
  const sm = sensorModel(d.ship_code, (d.equip || '').replace('-', '/'), d.model, CYCLE);
  const cyc = sm ? CYCLE[sm] : null;
  if (!cyc) return { lv: 'unknown', why: '센서 모델 미기재' };
  const calDue = cyc.cal != null ? addMonths(d.last_date, cyc.cal) : null;
  const replDue = addMonths(d.last_date, cyc.repl);
  const due = calDue || replDue;
  const days = daysUntil(due);
  return { lv: level(days, WARN), due, days, calDue, replDue, repl: cyc.cal == null };
}
function fmtD(d) {
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
function fmtMonths(m) {
  if (m == null) return '필요시';
  return m % 12 === 0 ? (m / 12) + '년' : m + '개월';
}
/* Sensor cycle rows for the reference table; months come from thresholds.json */
const CYCLE_ROWS = [
  { maker: 'TriOS', sensor: 'PAH', model: 'enviroFlu' },
  { maker: 'TriOS', sensor: 'TURB', model: 'TTurb' },
  { maker: 'TriOS', sensor: 'PH', model: 'TpH-D' },
  { maker: 'GI', sensor: 'PAH', model: 'G6110' },
  { maker: 'GI', sensor: 'PAH', model: 'G6111' },
  { maker: 'GI', sensor: 'TURB', model: 'G6120', note: '광원 수명' },
  { maker: 'GI', sensor: 'PH', model: 'G6130' },
];
function copyText(txt, msg) {
  navigator.clipboard.writeText(txt).then(() => toast(msg))
    .catch(() => toast('복사 실패 — 브라우저 권한 확인'));
}
/* Ordered equip keys shared by the matrix and copyShip */
function orderEquips(equipSet) {
  const out = [];
  ['WMS1', 'WMS2'].forEach(g => ['PH', 'TURB', 'PAH'].forEach(s => {
    const key = g + '/' + s;
    if (equipSet[key]) out.push({ group: g, sensor: s, key });
  }));
  Object.keys(equipSet).forEach(eq => {
    if (!out.some(o => o.key === eq)) out.push({ group: '기타', sensor: eq, key: eq });
  });
  return out;
}

function mount(root) {
  root.innerHTML = '<div class="stats" id="ecStats"></div><div class="filters" id="ecFilters"></div><div class="wrap" id="egcsCalRoot"></div>';
}

function refresh() {
  const th = requireTH('egcs_calibration');
  const CYCLE = th.sensor_cycle_months;
  const WARN = th.warn_days;
  if (!S.EGCS_CAL.length) {
    $('egcsCalRoot').innerHTML = '<div class="loading">EGCS 검교정 없음</div>';
    return;
  }
  const shipSet = {}, equipSet = {}, map = {};
  S.EGCS_CAL.forEach(c => {
    shipSet[c.ship_code] = 1;
    const eq = (c.equip || '').replace('-', '/');   // WMS1-PH → WMS1/PH
    equipSet[eq] = 1;
    map[c.ship_code + '|' + eq] = c;
  });
  const ORDER = getShipOrder();
  const allShips = Object.keys(shipSet).sort((a, b) => {
    const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  // EGCS(스크러버) 메이커별로 표를 나눈다 — 현대머티리얼 → HPS → 글로벌에코
  const MAKERS = [
    { key: 'HM', label: '현대머티리얼 (HM)' },
    { key: 'HPS', label: 'HPS' },
    { key: '글로벌에코', label: '글로벌에코' },
  ];
  const groups = MAKERS.map(m => ({
    label: m.label,
    ships: allShips.filter(s => ((shipByCode(s) || {}).egcs_maker || '') === m.key),
  }));
  const known = groups.flatMap(g => g.ships);
  const rest = allShips.filter(s => !known.includes(s));
  if (rest.length) groups.push({ label: '기타', ships: rest });

  const lvs = S.EGCS_CAL.map(d => egcsCellStatus(d, CYCLE, WARN).lv);
  const n = k => lvs.filter(x => x === k).length;
  $('ecStats').innerHTML = [['전체', lvs.length], ['만료', n('expired')], [`${Math.round(WARN / 30)}개월 이내`, n('soon')], ['여유', n('ok')], ['산정 불가', n('unknown')]]
    .map(([l, v]) => `<div class="card" style="cursor:default"><div class="num">${v}</div><div class="label">${l}</div></div>`).join('');
  $('ecFilters').innerHTML = calMailLink() + '<span class="hint">칸 클릭 → 수정 · 선박 코드 클릭 → 이력 복사</span>' + legendHtml(WARN);
  const [first, ...others] = groups.filter(g => g.ships.length);
  $('egcsCalRoot').innerHTML = makerTable(first, equipSet, map, CYCLE, WARN) +
    `<div class="cal-two">${others.map(g => makerTable(g, equipSet, map, CYCLE, WARN)).join('')}</div>` +
    cycleBoxHtml(CYCLE, WARN);
}

function makerTable(g, equipSet, map, CYCLE, WARN) {
  const ships = g.ships;
  const usedEquips = {};
  Object.keys(equipSet).forEach(eq => {
    if (ships.some(s => map[s + '|' + eq])) usedEquips[eq] = 1;
  });
  const orderedEquips = orderEquips(usedEquips);
  const colg = '<colgroup><col style="width:64px"><col style="width:60px">' + ships.map(() => '<col>').join('') + '</colgroup>';
  const thead = '<tr><th colspan="2" style="text-align:center;background:#f8fafc;padding:5px 4px;font-size:13px">장비</th>' +
    ships.map(s => {
      const sh = shipByCode(s) || {};
      const gear = [sh.wms, sh.cems].filter(Boolean).join('·');
      // WMS 특이사항(선박관리 탭 wms_note)은 주기 판정을 흔든다 —
      // 예: KDE 는 WMS 가 GI 인데 초기 제품이라 센서는 TRI-OS. 📝 로 알리고 본문은 툴팁에.
      const memo = (sh.wms_note || '').trim();
      // 본선 대조용: 셀은 다음 만료일이라, 선명 툴팁엔 직전 검교정·교체일을 센서별로
      const last = orderedEquips.map(o => {
        const d = map[s + '|' + o.key];
        return d ? '\n' + o.group + ' ' + o.sensor + ': ' + (d.last_date || '미기재') : '';
      }).join('');
      return `<th style="text-align:center;cursor:pointer;padding:5px 4px;font-size:13px" onclick="egcsCalTab.copyShip('${esc(s)}')" title="클릭 → ${esc(s)} 검교정 이력 복사${gear ? '\nWMS·CEMS: ' + esc(gear) : ''}${memo ? '\n메모: ' + esc(memo) : ''}${last ? '\n\n[직전 검교정·교체일]' + esc(last) : ''}">${esc(s)}${memo ? ' *' : ''}` +
        (gear ? `<div style="font-size:10px;font-weight:400;color:#64748b;line-height:1.1">${esc(gear)}</div>` : '') + '</th>';
    }).join('') + '</tr>';
  let body = '';
  orderedEquips.forEach((o, idx) => {
    const groupTh = (idx === 0 || orderedEquips[idx - 1].group !== o.group)
      ? `<th rowspan="${orderedEquips.filter(x => x.group === o.group).length}" style="text-align:center;vertical-align:middle;background:#fafbfc;color:var(--ink);font-weight:700;font-size:13px;padding:3px">${esc(o.group)}</th>`
      : '';
    const tds = ships.map(s => {
      const d = map[s + '|' + o.key];
      if (!d) return '<td style="text-align:center;font-size:13px;color:#cbd5e1;padding:5px 3px">—</td>';
      const ed = ` onclick="egcsCalTab.edit('${esc(d.id)}',event)"`;
      const info = [d.model, d.serial ? 'S/N ' + d.serial : '', d.note].filter(Boolean).join(' / ');
      const base = 'text-align:center;font-size:13px;padding:5px 3px;cursor:pointer;white-space:nowrap';
      // 산정 불가 칸은 회색(lv-unknown)으로만 구분한다 — 이유는 툴팁에.
      // 흰칸으로 두면 정상으로 오독된다.
      const st = egcsCellStatus(d, CYCLE, WARN);
      if (st.lv === 'unknown') {
        if (!d.last_date) {
          return `<td class="lv-unknown"${ed} style="${base}" title="검교정일 미기재${info ? ' / ' + esc(info) : ''} — 클릭하여 수정">` +
            `${esc(d.note || '—')}</td>`;
        }
        return `<td class="lv-unknown"${ed} style="${base}" title="검교정일 ${esc(d.last_date)} / 센서 모델을 몰라 주기를 산정하지 못함${info ? ' / ' + esc(info) : ''} — 클릭하여 모델 입력">` +
          `${esc(d.last_date)}</td>`;
      }
      // 한 줄 요약: 먼저 도래하는 만료일만. 상세(남은 일수·신환·모델·S/N)는 툴팁으로.
      const { due, days: dueDays, lv, calDue, replDue } = st;
      const tag = st.repl ? ' 신환' : '';
      const tip = `검교정일 ${d.last_date}` +
        (calDue ? ` / 다음 검교정 ${fmtD(calDue)} (${dLabel(daysUntil(calDue))})` : '') +
        ` / 신환 ${fmtD(replDue)} (${dLabel(daysUntil(replDue))})` +
        (info ? ' / ' + info : '') + ' — 클릭하여 수정';
      return `<td class="lv-${lv}"${ed} title="${esc(tip)}" ` +
        `style="${base};font-weight:${lv === 'ok' ? 400 : 700}">${fmtD(due)}${tag}</td>`;
    }).join('');
    body += `<tr>${groupTh}<th style="text-align:center;background:#fafbfc;color:var(--sub);font-weight:600;font-size:12px;padding:5px 3px">${esc(o.sensor)}</th>${tds}</tr>`;
  });
  return `<section class="panel"><header><h3>${esc(g.label)}</h3><span class="muted">${ships.length}척</span></header>` +
    '<div class="x-scroll"><table class="cal-table" style="table-layout:fixed;min-width:' + (110 + ships.length * 96) + 'px">' + colg + '<thead>' + thead + '</thead><tbody>' + body + '</tbody></table></div></section>';
}

/* 색 의미를 표 아래에 못박아 둔다 — 흰칸(주기 산정 불가)과 초록을 헷갈리지 않게 */
function legendHtml(WARN) {
  const cell = 'display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700';
  return '<span class="count" style="display:flex;gap:6px">' +
    `<span class="lv-expired" style="${cell}">만료</span>` +
    `<span class="lv-soon" style="${cell}">${Math.round(WARN / 30)}개월 이내</span>` +
    `<span class="lv-ok" style="${cell}">여유</span>` +
    `<span class="lv-unknown" style="${cell}">산정 불가</span></span>`;
}

/* ===== cycle reference (collapsible, copyable) ===== */
function cycleCells(cyc) {
  if (!cyc) return ['?', '?'];
  const cal = cyc.cal == null ? '필요시' : fmtMonths(cyc.cal);
  const repl = cyc.cal != null && cyc.cal === cyc.repl
    ? fmtMonths(cyc.repl) + ' (검교정=교환)' : fmtMonths(cyc.repl);
  return [cal, repl];
}
function cycleBoxHtml(CYCLE, WARN) {
  const rows = CYCLE_ROWS.map(r => {
    const [cal, repl] = cycleCells(CYCLE[r.model]);
    return `<tr><td style="text-align:center;font-weight:700">${r.maker}</td>` +
      `<td style="text-align:center">${r.sensor}</td><td style="text-align:center">${r.model}</td>` +
      `<td style="text-align:center">${cal}</td><td style="text-align:center">${repl}</td>` +
      `<td style="text-align:center;color:#64748b">${r.note || ''}</td></tr>`;
  }).join('');
  return '<details class="panel" style="margin-top:16px;padding:12px 16px">' +
    `<summary style="cursor:pointer;font-weight:700;font-size:14px">검교정 주기 <span style="font-weight:400;color:#64748b;font-size:11px">— 클릭하여 펼치기 · 만료 ${Math.round(WARN / 30)}개월 전부터 주황</span></summary>` +
    '<div style="margin-top:8px;overflow-x:auto"><table class="cal-table" style="width:auto">' +
    '<thead><tr><th>제조사</th><th>센서</th><th>모델</th><th>검교정</th><th>신품교환</th><th>비고</th></tr></thead>' +
    `<tbody>${rows}</tbody></table>` +
    '<button style="margin-top:8px" onclick="egcsCalTab.copyCycles()">주기표 복사</button></div></details>';
}
function copyCycles() {
  const th = requireTH('egcs_calibration');
  const CYCLE = th.sensor_cycle_months;
  let txt = 'EGCS WMS 센서 검교정 주기 (매뉴얼 2026.06.18)\n';
  let lastMaker = null;
  CYCLE_ROWS.forEach(r => {
    if (r.maker !== lastMaker) { txt += `[${r.maker}]\n`; lastMaker = r.maker; }
    const [cal, repl] = cycleCells(CYCLE[r.model]);
    txt += `- ${r.sensor} (${r.model}): 검교정 ${cal} / 신품교환 ${repl}${r.note ? ' (' + r.note + ')' : ''}\n`;
  });
  txt += `※ 임박 표기: 만료 ${Math.round(th.warn_days / 30)}개월 전부터 (메일 알림은 만료 ${th.soon_days}일 전부터)`;
  copyText(txt, '주기표 복사됨');
}

/* ===== per-ship expiry copy (text + HTML table on the same clipboard:
   pasting into Outlook/Excel gives a table, KakaoTalk gets the text) ===== */
async function copyRich(html, text, msg) {
  try {
    await navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([text], { type: 'text/plain' }),
    })]);
    toast(msg);
  } catch (e) {
    copyText(text, msg);
  }
}
function copyShip(code) {
  const th = requireTH('egcs_calibration');
  const CYCLE = th.sensor_cycle_months;
  const WARN = th.warn_days;
  const recs = S.EGCS_CAL.filter(c => c.ship_code === code);
  if (!recs.length) { toast(code + ' 기록 없음'); return; }
  const equipSet = {}, map = {};
  recs.forEach(c => {
    const eq = (c.equip || '').replace('-', '/');
    equipSet[eq] = 1;
    map[eq] = c;
  });
  // one row per sensor: the earliest expiry (cal due; repl due when no cal cycle)
  const rows = [];
  orderEquips(equipSet).forEach(o => {
    const d = map[o.key];
    if (!d) return;
    const sm = sensorModel(code, o.key, d.model, CYCLE);
    const cyc = sm ? CYCLE[sm] : null;
    if (!d.last_date || !cyc) {
      const why = !d.last_date ? '검교정일 미기재' : '센서 모델 미기재 — 주기 산정 불가';
      rows.push({ equip: o.key, due: '-', st: (d.note ? d.note + ' / ' : '') + why });
      return;
    }
    const kind = cyc.cal != null ? '검교정' : '신품교환';
    const months = cyc.cal != null ? cyc.cal : cyc.repl;
    const days = daysUntil(addMonths(d.last_date, months));
    const lv = level(days, WARN);
    rows.push({
      equip: o.key, due: fmtD(addMonths(d.last_date, months)),
      st: (lv === 'expired' ? '⚠ 만료' : lv === 'soon' ? '⚠ 임박' : '정상') +
        (kind === '신품교환' ? ' (신환)' : ''),
    });
  });
  const sh = shipByCode(code) || {};
  const gear = [sh.wms ? 'WMS ' + sh.wms : '', sh.cems ? 'CEMS ' + sh.cems : ''].filter(Boolean).join(' / ');
  const memo = (sh.wms_note || '').trim();
  const title = `${code} EGCS 검교정 만료일 (${fmtD(new Date())} 기준${gear ? ' / ' + gear : ''})`;
  const text = title + '\n' +
    rows.map(r => `- ${r.equip}: ${r.due} (${r.st})`).join('\n') +
    (memo ? `\n※ ${memo}` : '');
  const html = `<b>${esc(title)}</b>` +
    '<table border="1" style="border-collapse:collapse;font-size:13px">' +
    '<tr><th style="padding:3px 10px;background:#eef2ff">장비</th>' +
    '<th style="padding:3px 10px;background:#eef2ff">만료일</th>' +
    '<th style="padding:3px 10px;background:#eef2ff">상태</th></tr>' +
    rows.map(r => `<tr><td style="padding:3px 10px">${esc(r.equip)}</td>` +
      `<td style="padding:3px 10px;text-align:center">${esc(r.due)}</td>` +
      `<td style="padding:3px 10px">${esc(r.st)}</td></tr>`).join('') +
    '</table>' + (memo ? `<div style="font-size:12px;color:#475569">※ ${esc(memo)}</div>` : '');
  copyRich(html, text, code + ' 만료일 복사됨 (엑셀·메일 = 표)');
}

/* ===== cell edit popup ===== */
function edit(id, ev) {
  ev.stopPropagation();
  const c = S.EGCS_CAL.find(x => x.id === id);
  if (!c) return;
  const pop = $('calEdit');
  pop.innerHTML =
    `<div style="font-weight:700;font-size:12px;margin-bottom:8px;color:#1e293b">${esc(c.ship_code)} · ${esc(c.equip)}</div>` +
    `<label>검교정일<input id="ceDate" type="date" value="${esc(c.last_date || '')}"></label>` +
    `<label>모델<input id="ceModel" value="${esc(c.model || '')}"></label>` +
    `<label>S/N<input id="ceSerial" value="${esc(c.serial || '')}"></label>` +
    `<label>비고<input id="ceNote" value="${esc(c.note || '')}"></label>` +
    '<div style="display:flex;gap:6px;margin-top:10px">' +
      `<button class="pri" onclick="egcsCalTab.save('${esc(id)}')">저장</button>` +
      '<button onclick="egcsCalTab.close()">취소</button></div>';
  placePopup(pop, ev, 260);
  $('ceDate').focus();
}
function close() { $('calEdit').style.display = 'none'; }

async function save(id) {
  const c = S.EGCS_CAL.find(x => x.id === id);
  if (!c) return;
  const vals = {
    last_date: $('ceDate').value || null,
    model: $('ceModel').value.trim(),
    serial: $('ceSerial').value.trim(),
    note: $('ceNote').value.trim(),
  };
  // 실제로 바뀐 칸만 보낸다 — 폼을 연 시점의 값을 통째로 쓰면
  // 그 사이 남이 고친 칸을 되돌려 버린다
  const patch = {};
  Object.keys(vals).forEach(k => {
    const cur = c[k] == null ? '' : String(c[k]);
    const nv = vals[k] == null ? '' : String(vals[k]);
    if (cur !== nv) patch[k] = vals[k];
  });
  if (!Object.keys(patch).length) { close(); return; }
  const ok = await dbSave(sb.from('calibrations').update(patch).eq('id', id), c.ship_code + ' ' + c.equip + ' 저장');
  if (!ok) return;
  Object.assign(c, patch);
  close();
  refresh();
}

window.egcsCalTab = { edit, close, save, copyShip, copyCycles };

export default { id: 'egcsCal', mount, refresh, destroy: close };
