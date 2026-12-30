// 🧪 BWTS 로그 — vessel × month grade matrix from bwts_log_analysis
// (written by pipelines/bwts_log/run.py), with the review loop:
//   「재검토 요청」 → bwts_reviews + review_status='requested'  → /bwts-review 스킬이 답함
//   「등급 수정」   → final_grade + review_status='overridden'
// Display grade = final_grade ?? grade. 판독실패 is the parser-miss flag from
// integrity.py and is drawn hatched so it never reads as 미운전.
import { S } from '../core/state.js';
import { sb, dbSave } from '../core/supabase.js';
import { $, esc, toast } from '../core/dom.js';
import { getShipOrder, shipByCode } from '../shared/ships.js';
import { requireTH } from '../shared/thresholds.js';
import { buildGuidance, sessionTableText } from '../shared/bwtsGuidance.js';
import { go, fixStickyHeaders } from '../core/router.js';
import { renderDiag } from './bwtsLogDiag.js';
import { statCards, matrixHtml, todoHtml } from '../shared/logView.js';
import { openMailPanel, vendorHead } from '../shared/mailPanel.js';

export const GRADES = ['운전양호', '점검필요', '수리후정상', '미운전', '미수신', '데이터불량', '판독실패'];
const TONE = { '운전양호': 'ok', '점검필요': 'warn', '수리후정상': 'info', '미운전': 'off', '미수신': 'bad', '데이터불량': 'data', '판독실패': 'data' };
const REVIEW_MARK = { requested: '?', reviewed: '✓', overridden: '✎', escalated: '⚑' };
const COLS = 'ship_code,period,grade,grade_rule,grade_reasons,reception,ballast_count,deballast_count,op_days,' +
  'tro_b_avg,tro_b_min,tro_d_max,tro_b_in_range,tro_d_compliant,trip_count,alarm_count,integrity,chattering,' +
  'review_status,final_grade,review_note,reviewed_by,reviewed_at,analyzed_at';

// module state
const F = { year: String(new Date().getFullYear()), filter: '' };
let ROWS = [];              // rows for F.year
let YEARS = [];             // available years
let selected = null;        // {ship_code, period}
let DETAIL = null;          // {ship_code, period, sessions, flags} — renderDetail 이 채우고 issueMail 이 쓴다
let loadedYear = null;

const disp = r => r.final_grade || r.grade;

/* ===== 후처리 업무 (pipelines/bwts_log/followup.py) =====
   점검필요 → 업무 BL_<선박>_<월>, 그 뒤 달마다 조치이력 wa_BL_<선박>_<월>.
   ECU chemical cleaning 주기 초과 → 업무 BE_. 스마트플랫폼 수기 접수 건도 같은 루프. */
const FU_LOG = ['로그분석', '스마트플랫폼'];
const FU_ALL = [...FU_LOG, 'PMS'];
const fuActs = id => (S.ACTIONS || []).filter(a => a.task_id === id)
  .sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))
    || String(a.created_at || '').localeCompare(String(b.created_at || '')));
// 이 칸(선박·월)을 다룬 후처리 업무 — 생성 달이거나 그 달 로그가 조치이력으로 붙은 업무
function fuTaskOfCell(code, period) {
  const own = (S.TASKS || []).find(t => t.id === `BL_${code}_${period}`);
  if (own) return own;
  const a = (S.ACTIONS || []).find(x => x.id === `wa_BL_${code}_${period}`);
  return a ? (S.TASKS || []).find(t => t.id === a.task_id) || null : null;
}
const fuOpen = code => (S.TASKS || []).filter(t => t.ship_code === code && t.system === 'BWTS'
  && FU_ALL.includes(t.origin) && t.status !== '완료');
// 채터링은 ⚙ 참고표시가 아니라 전용 밸브 아이콘으로 따로 그린다. 과거 행의
// flags 에 남아 있는 옛 문구는 여기서 걸러 이중 표시를 막는다.
const flagsOf = r => ((r.integrity && r.integrity.flags) || r.flags || [])
  .filter(f => !String(f).startsWith('밸브 채터링'));

// 등급과 무관한 부수 문제. 임계값은 contracts/thresholds.json 한 곳에서만 온다.
function chatterOf(r) {
  const bl = requireTH('bwts_log');
  const worth = (r.chattering || [])
    .filter(c => (c.chatter_events || 0) >= bl.chatter_report_min_events);
  if (!worth.length) return null;
  const severe = worth.filter(c => (c.chatter_events || 0) >= bl.chatter_severe_min_events);
  return { level: severe.length ? '심각' : '주의', valves: worth, severe: severe.length };
}

// reception 은 파이프라인 내부 코드라 화면용 한글로 옮긴다.
const RECV = {
  full: '수신', pdf_only: 'PDF만', zip: 'ZIP만', null: '빈파일',
  folder_only: '폴더만', missing: '미수신',
};
const recvOf = r => RECV[r.reception] || (r.reception ? '수신' : '');

// 칸에 세는 「문제」는 BWTS 본체 문제만 — 등급을 가른 사유 개수.
// 밸브 채터링·참고표시 같은 부수 문제는 등급과 무관하므로 세지 않는다.
const issueCount = r => (r.grade_reasons || []).length;

// 상세 패널: 표시 기준을 넘은 밸브만, 심한 순서로. 기준 미만은 접어서 건수만.
function chatterDetail(chat) {
  const bl = requireTH('bwts_log');
  const list = (chat || []).filter(c => typeof c === 'object');
  const worth = list.filter(c => (c.chatter_events || 0) >= bl.chatter_report_min_events)
    .sort((a, b) => (b.chatter_events || 0) - (a.chatter_events || 0));
  const minor = list.length - worth.length;
  if (!worth.length) {
    return minor ? `<div class="muted" style="margin-bottom:6px">밸브 채터링: 경미 ${minor}건 `
      + `(${bl.chatter_report_min_events}회 미만 — 표시 생략)</div>` : '';
  }
  const rows = worth.map(c => {
    const sev = (c.chatter_events || 0) >= bl.chatter_severe_min_events ? '심각' : '주의';
    const col = sev === '심각' ? '#dc2626' : '#ea580c';
    return `<li>${VALVE_SVG(col)} <b>${esc(c.valve || '?')}</b> — ${c.chatter_events}회`
      + ` <span style="color:${col};font-weight:600">${sev}</span>`
      + ` · 버스트 ${c.burst_count}회, 최악 ${c.worst_burst_size}회`
      + ` (${esc(c.worst_burst_start || '')}~${esc(c.worst_burst_end || '')},`
      + ` 평균 ${c.avg_interval_sec}초 간격)</li>`;
  }).join('');
  return `<div style="margin-bottom:6px"><b>밸브 채터링 (등급 무관)</b>`
    + `<ul style="margin:4px 0 0 16px">${rows}</ul>`
    + (minor ? `<div class="muted" style="font-size:11px">그 외 경미 ${minor}건 생략`
      + ` (${bl.chatter_report_min_events}회 미만)</div>` : '') + '</div>';
}

// P&ID 게이트 밸브 기호 (마주 보는 삼각형 + 스템)
const VALVE_SVG = color =>
  `<svg viewBox="0 0 16 12" width="13" height="10" style="vertical-align:-1px" aria-hidden="true">` +
  `<path d="M2 2 L2 10 L8 6 Z M14 2 L14 10 L8 6 Z" fill="${color}"/>` +
  `<path d="M8 6 L8 2 M5 1.5 L11 1.5" stroke="${color}" stroke-width="1.4" fill="none"/></svg>`;

function mount(root) {
  root.innerHTML = `
  <div class="stats" id="blStats"></div>
  <div class="filters" id="blFilters">
    <select id="blYear"></select>
    <span id="blChips" style="display:flex;gap:4px;flex-wrap:wrap"></span>
    <button class="refresh-btn" id="blReload">새로고침</button>
    <a href="https://drive.google.com/drive/folders/1uyWbZUdTIkegHJUBnC5MQs4QEWQanBxE" target="_blank" class="btn"
      title="Google Drive BWTS LOG DATA 폴더 열기">LOG 폴더</a>
    <button onclick="bwtsLogTab.recheck()" class="btn"
      title="미수신·부분수신이던 칸 중 새 파일이 들어온 것 + 처음 보는 달만 분석 (Claude 안 씀) — kmtcfolder 등록된 PC에서만 작동">수신분 분석</button>
    <button onclick="bwtsLogTab.chatterList()" class="btn"
      title="밸브 채터링 걸린 선박·월을 한 번에 목록으로">채터링 목록</button>
    <button onclick="bwtsLogTab.missingPanel()" class="btn"
      title="최신 분석월 미수신 선박에 로그 제출 요청 메일">미수신 요청</button>
    <span class="count" id="blCnt"></span>
  </div>
  <div class="wrap">
    <div class="log-top">
      <section class="panel" id="blMatrix"></section>
      <section class="panel" id="blTodo"></section>
    </div>
    <section id="blDetail" class="panel bl-detail" style="display:none"></section>
  </div>`;
  $('blYear').onchange = e => { F.year = e.target.value; loadYear().then(renderAll); };
  $('blReload').onclick = () => { loadedYear = null; loadYear().then(renderAll); };
}

async function loadYear() {
  if (loadedYear === F.year && ROWS.length) return;
  $('blMatrix').innerHTML = '<div class="loading"><span class="spin"></span> 로딩...</div>';
  const res = await sb.from('bwts_log_analysis').select(COLS)
    .gte('period', F.year + '-01').lte('period', F.year + '-12').order('period');
  if (res.error) throw new Error('bwts_log_analysis 조회 실패: ' + res.error.message +
    (/does not exist|relation|Could not find the table|schema cache/.test(res.error.message) ? ' — sql/018_bwts_log_analysis.sql 을 먼저 실행' : ''));
  ROWS = res.data || [];
  loadedYear = F.year;
  if (!YEARS.length) {
    const y = await sb.from('bwts_log_analysis').select('period').order('period', { ascending: true }).limit(1);
    const first = y.data && y.data[0] ? +y.data[0].period.slice(0, 4) : new Date().getFullYear();
    for (let yy = new Date().getFullYear(); yy >= first; yy--) YEARS.push(String(yy));
    if (!YEARS.includes(F.year)) F.year = YEARS[0];
  }
}

function refresh() {
  loadYear().then(renderAll).catch(e => {
    if (!$('blMatrix')) return;   // left the tab while loading
    $('blMatrix').innerHTML = `<div class="tab-error"><b>⚠ BWTS 로그 데이터 로드 실패</b><code>${esc(e.message)}</code></div>`;
  });
}

function renderAll() {
  $('blYear').innerHTML = YEARS.map(y => `<option${y === F.year ? ' selected' : ''}>${y}</option>`).join('');
  const cnt = {};
  GRADES.forEach(g => { cnt[g] = 0; });
  let req = 0, rev = 0, esc_ = 0;
  ROWS.forEach(r => {
    cnt[disp(r)] = (cnt[disp(r)] || 0) + 1;
    if (r.review_status === 'requested') req++;
    if (r.review_status === 'escalated') esc_++;
    if (r.review_status !== 'auto') rev++;
  });
  $('blStats').innerHTML = statCards([{ key: '', label: '전체', n: ROWS.length },
    ...GRADES.filter(g => cnt[g] || g !== '판독실패').map(g => ({ key: g, label: g, n: cnt[g] || 0 }))], F.filter, 'bwtsLogTab.filter');
  const opt = (key, label, n) =>
    `<option value="${key}"${F.filter === key ? ' selected' : ''}>${label} (${n})</option>`;
  $('blChips').innerHTML =
    `<select id="blFilterSel" onchange="bwtsLogTab.filter(this.value)" title="검토 상태로 걸러보기">`
    + '<option value="">검토 상태 전체</option>'
    + opt('requested', '재검토 대기', req)
    + opt('escalated', '확인요청', esc_)
    + opt('reviewed', '검토·수정됨', rev)
    + '</select>';
  $('blCnt').textContent = '';
  renderTodo();
  fixStickyHeaders();   // strip is filled after the async load
  renderMatrix();
  if (selected) renderDetail();
}

function matches(r) {
  if (!F.filter) return true;
  if (F.filter === 'requested') return r.review_status === 'requested';
  if (F.filter === 'escalated') return r.review_status === 'escalated';
  if (F.filter === 'reviewed') return r.review_status !== 'auto';
  return disp(r) === F.filter;
}

// Newest month with rows: ships whose grade needs a look
function renderTodo() {
  const m = ROWS.reduce((a, r) => (r.period > a ? r.period : a), '');
  if (!m) { $('blTodo').innerHTML = todoHtml('확인할 선박', '', [], '자료 없음'); return; }
  const rank = { '미수신': 0, '점검필요': 1, '데이터불량': 2, '판독실패': 3 };
  const order = getShipOrder();
  const rows = ROWS.filter(r => r.period === m && disp(r) in rank)
    .sort((a, b) => rank[disp(a)] - rank[disp(b)] || order.indexOf(a.ship_code) - order.indexOf(b.ship_code))
    .map(r => ({ code: r.ship_code, tone: TONE[disp(r)], label: disp(r), text: (r.grade_reasons || []).join(' / '),
      click: `bwtsLogTab.select('${esc(r.ship_code)}','${esc(m)}')` }));
  $('blTodo').innerHTML = todoHtml(`${+m.slice(5)}월 확인할 선박`, `${rows.length}척`, rows, '문제 선박 없음');
}

function renderMatrix() {
  if (!ROWS.length) {
    $('blMatrix').innerHTML = `<div class="loading">${F.year}년 분석 데이터 없음 — run.py 실행 필요</div>`;
    return;
  }
  const bl = requireTH('bwts_log');
  const byKey = {};
  ROWS.forEach(r => { byKey[r.ship_code + '|' + r.period] = r; });
  $('blMatrix').innerHTML = '<header><h3>선박별 월 판정</h3><span class="muted">칸을 누르면 상세·재검토</span></header>' + matrixHtml({
    year: F.year, ships: getShipOrder(), maker: c => (shipByCode(c) || {}).bwts_maker,
    cell: (code, period) => {
      const r = byKey[code + '|' + period];
      if (!r) return null;
      const g = disp(r), recv = recvOf(r), mark = REVIEW_MARK[r.review_status] || '';
      // 칸에는 등급 · 수신 이상 · BWTS 본체 문제 개수만. 세부는 칸을 눌러 상세에서 본다.
      const sub = g === '미수신' ? '' :
        [recv === '수신' ? '' : recv, issueCount(r) ? `문제 ${issueCount(r)}` : ''].filter(Boolean).join(' · ');
      const ch = chatterOf(r), ft = fuTaskOfCell(code, period), fl = flagsOf(r);
      const extra = (mark ? ` <span class="bl-mark">${mark}</span>` : '')
        + (ch ? ' ' + VALVE_SVG(ch.level === '심각' ? '#dc2626' : '#d97706') : '')
        + (ft ? ` <span class="bl-mark">${ft.status === '완료' ? '☑' : '☐'}</span>` : '');
      const title = [`${code} ${period} ${g}${r.grade !== g ? ' (자동: ' + r.grade + ')' : ''}`,
        ch ? `밸브 채터링 ${ch.level}: ${ch.valves.map(v => v.valve + ' ' + v.chatter_events + '회').join(', ')}` : '',
        fl.length ? '참고: ' + fl.join(', ') : '',
        ft ? `후처리 업무: ${ft.title || ft.id} (${ft.status})` : ''].filter(Boolean).join('\n');
      return { tone: TONE[g] || 'bad', text: g, sub, extra, title, dim: !matches(r),
        on: selected && selected.ship_code === r.ship_code && selected.period === r.period,
        click: `bwtsLogTab.select('${esc(r.ship_code)}','${esc(r.period)}')` };
    } }) + `<div class="lm-note">${VALVE_SVG('#dc2626')} 밸브 채터링 심각(${bl.chatter_severe_min_events}회 이상) · ${VALVE_SVG('#d97706')} 주의(${bl.chatter_report_min_events}회 이상) · `
    + '✓ 검토 완료 · ✎ 등급 수정 · ? 재검토 요청 중 · ⚑ 확인요청 · ☐ 후처리 진행 · ☑ 후처리 완료 · 점(·) = 자료 없음</div>';
}

/* ===== 후처리 섹션 (상세 패널) ===== */
function followupHtml(r) {
  const seen = new Set();
  const list = [fuTaskOfCell(r.ship_code, r.period), ...fuOpen(r.ship_code)]
    .filter(t => t && !seen.has(t.id) && seen.add(t.id));
  const head = `<h4>후처리 <span class="muted" style="font-weight:400;font-size:11px">— 점검필요·ECU CLEANING 주기 초과는 업무로 자동 등록, 다음 달 로그 양호면 자동 완료</span></h4>`;
  if (!list.length) return `<div class="bl-sec" style="margin-top:8px">${head}<div class="muted">이 선박 열린 후처리 업무 없음</div></div>`;
  const card = t => {
    const acts = fuActs(t.id).map(a => `<li><span class="muted">${esc(a.date || '')}</span> ${esc(a.note || '')}</li>`).join('')
      || '<li class="muted">조치이력 없음</li>';
    return `<div style="border-left:3px solid ${t.status === '완료' ? '#94a3b8' : '#ea580c'};padding:4px 8px;margin:6px 0">
      <div><b>${esc(t.title || t.id)}</b> <span class="pill">${esc(t.status)}</span>${t.urgency ? ` <span class="urg-badge urg-${esc(t.urgency)}">${esc(t.urgency)}</span>` : ''}
      <span class="muted" style="font-size:11px">${esc(t.origin || '')} · 등록 ${esc(t.date || '')}${t.due_date ? ' · 기한 ' + esc(t.due_date) : ''}</span>
      <button class="refresh-btn" style="margin-left:6px" onclick="bwtsLogTab.goTask('${esc(t.id)}')">업무 탭에서 보기</button></div>
      <ul style="margin-top:4px">${acts}</ul></div>`;
  };
  return `<div class="bl-sec" style="margin-top:8px">${head}${list.map(card).join('')}</div>`;
}

function goTask(id) {
  const t = (S.TASKS || []).find(x => x.id === id);
  if (t) go('work', { q: `${t.ship_code || ''} ${t.title || ''}`.trim() });
}

// 본선 메일을 쓰면 열린 후처리 업무에 기록 + 대기→확인
async function logMailAction(r) {
  const t = fuOpen(r.ship_code).filter(x => FU_LOG.includes(x.origin))
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))[0];
  if (!t) return;
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const note = `본선 점검 메일 작성 (${r.period} 로그 기준)`;
  const rec = { id: 'wa_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    task_id: t.id, date: today, progress: null, note, author: (S.USER && S.USER.email) || '' };
  const patch = { last_action: note, action: note };
  if (t.status === '대기') patch.status = '확인';
  const ok = await dbSave(sb.from('work_actions').insert(rec), '후처리 업무에 메일 기록');
  if (!ok) return;
  S.ACTIONS.unshift(rec);
  const res = await sb.from('repairs').update(patch).eq('id', t.id);
  if (!res.error) Object.assign(t, patch);
  if (selected) renderDetail();
}

/* ===== detail ===== */
function select(ship_code, period) {
  selected = { ship_code, period };
  renderMatrix();
  renderDetail();
  $('blDetail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function renderDetail() {
  const r = ROWS.find(x => x.ship_code === selected.ship_code && x.period === selected.period);
  const box = $('blDetail');
  if (!r) { box.style.display = 'none'; return; }
  box.style.display = '';
  const g = disp(r);
  const num = v => v == null ? '—' : (+v).toFixed(2);
  const reasons = (r.grade_reasons || []).map(x => `<li>${esc(x)}</li>`).join('') || '<li class="muted">—</li>';
  const fl = flagsOf(r);
  const flagsHtml = fl.length
    ? `<div class="bl-sec"><h4>참고 표시 (등급 무관)</h4><ul>${fl.map(x => `<li>⚙ ${esc(x)}</li>`).join('')}</ul></div>` : '';
  const integ = r.integrity && r.integrity.hits && r.integrity.hits.length
    ? `<div class="bl-sec"><h4>판독 무결성 검사 (${esc(r.integrity.hits.join(', '))})</h4><ul>${(r.integrity.detail || []).map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '';
  const review = r.review_status !== 'auto'
    ? `<div class="bl-sec bl-review"><h4>검토 결과 — ${esc(r.review_status)}${r.final_grade ? ' → <b>' + esc(r.final_grade) + '</b>' : ''}</h4>
       ${r.review_status === 'escalated' ? '<div style="color:#b91c1c;font-weight:600;margin-bottom:4px">⚑ 자동 재검토 실패 — 사람 확인 필요. 「재분석」을 누르면 다시 시도한다</div>' : ''}
       <div>${esc(r.review_note || '')}</div><div class="muted" style="font-size:11px">${esc(r.reviewed_by || '')} ${r.reviewed_at ? esc(r.reviewed_at.slice(0, 16).replace('T', ' ')) : ''}</div></div>` : '';
  box.innerHTML = `
  <div class="bl-head">
    <span class="lm-tag ${TONE[g] || 'bad'}">${esc(g)}</span>
    <b>${esc(r.ship_code)}</b> ${esc(r.period)}
    ${r.grade !== g ? `<span class="muted">자동 판정: ${esc(r.grade)}</span>` : ''}
    ${r.grade_rule && r.grade_rule !== r.grade ? `<span class="muted">룰 판정: ${esc(r.grade_rule)}</span>` : ''}
    <span class="muted" style="font-size:11px">분석 ${esc((r.analyzed_at || '').slice(0, 16).replace('T', ' '))}</span>
    <div class="spacer"></div>
    <button class="add-btn" onclick="bwtsLogTab.issueMail('ko')"
      title="이 달 등급 사유로 본선에 확인 요청 메일">본선 메일</button>
    <button class="refresh-btn" onclick="bwtsLogTab.issueMail('ko_en')"
      title="한글+영문 병기">한/영</button>
    <button class="refresh-btn" onclick="bwtsLogTab.issueMail('vendor')"
      title="이 달 내용을 글로 풀어 메이커에 문의">업체 메일</button>
    <button class="refresh-btn" onclick="bwtsLogTab.reanalyze()"
      title="이 선박·월만 다시 분석 — 로컬 Claude Code 가 열린다">재분석</button>
    <button class="refresh-btn" onclick="bwtsLogTab.requestReview()">? 재검토 요청</button>
    <button class="refresh-btn" onclick="bwtsLogTab.override()">✎ 등급 수정</button>
    <button class="refresh-btn" onclick="bwtsLogTab.close()">✕</button>
  </div>
  <div class="bl-grid">
    <div class="bl-sec"><h4>판정 사유</h4><ul>${reasons}</ul></div>
    <div class="bl-sec"><h4>운전</h4>
      <div>수신: ${esc(r.reception || '—')}</div>
      <div>Ballast ${r.ballast_count} / Deballast ${r.deballast_count} · 운전일 ${r.op_days}</div>
      <div>알람 ${r.alarm_count} · Trip ${r.trip_count}</div></div>
    <div class="bl-sec"><h4>TRO (warm-up 제외)</h4>
      <div>주입 avg ${num(r.tro_b_avg)} / min ${num(r.tro_b_min)} ppm ${r.tro_b_in_range === false ? '<span class="lv-expired pill">범위 이탈</span>' : r.tro_b_in_range ? '<span class="lv-ok pill">정상</span>' : ''}</div>
      <div>배출 max ${num(r.tro_d_max)} ppm ${r.tro_d_compliant === false ? '<span class="lv-expired pill">초과</span>' : r.tro_d_compliant ? '<span class="lv-ok pill">정상</span>' : ''}</div></div>
    ${flagsHtml}${integ}${review}
  </div>
  <div id="blMail" class="mail-box" style="display:none"></div>
  ${followupHtml(r)}
  <div id="blSessions" class="bl-sec"><span class="spin"></span> 세션·재검토 이력 로딩...</div>
  <div id="blDiag" class="bl-sec"></div>`;
  renderDiag($('blDiag'), r.ship_code, r.period,
    () => selected && selected.ship_code === r.ship_code && selected.period === r.period)
    .catch(e => console.warn('diag', e));
  // Heavy parts on demand: full summary (sessions) + review thread
  const [sum, rv] = await Promise.all([
    sb.from('bwts_log_analysis').select('summary').eq('ship_code', r.ship_code).eq('period', r.period).maybeSingle(),
    sb.from('bwts_reviews').select('*').eq('ship_code', r.ship_code).eq('period', r.period).order('created_at'),
  ]);
  if (!selected || selected.ship_code !== r.ship_code || selected.period !== r.period) return;
  const sess = (sum.data && sum.data.summary && sum.data.summary.session_summaries) || [];
  const chat = (sum.data && sum.data.summary && sum.data.summary.chattering) || [];
  const rp = (sum.data && sum.data.summary && sum.data.summary.recovery_pattern) || {};
  DETAIL = { ship_code: r.ship_code, period: r.period, sessions: sess, flags: fl };
  // 본선 점검 지침 — 메일(issueMail)과 같은 룰(shared/bwtsGuidance.js)
  let guideHtml = '';
  try {
    const gd = buildGuidance(r, sess);
    guideHtml = `<div class="bl-sec" style="border-left:3px solid #2563eb;margin-bottom:8px"><h4>본선 점검 지침 <span class="muted" style="font-weight:400;font-size:11px">— 본선 메일에 그대로 들어감</span></h4>` +
      `<div style="font-weight:600;margin:2px 0 6px">${esc(gd.verdict)}</div>` +
      (gd.findings.length ? `<ul style="margin:0 0 6px 16px">${gd.findings.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '') +
      (gd.actions.length ? `<ol style="margin:0 0 0 16px">${gd.actions.map(x => `<li>${esc(x)}</li>`).join('')}</ol>` : '<div class="muted">점검 지침 없음 — 정상</div>') + '</div>';
  } catch (e) { console.warn('guidance', e); }
  // 일자~판정은 붙여서 한 눈에 읽히게 폭을 고정하고, 숫자는 자릿수를 맞춰
  // 오른쪽 정렬한다. 남는 폭은 비고가 가져가고 거기서만 줄바꿈된다.
  const NUM = 'text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap';
  const sessRows = sess.slice(0, 60).map(x =>
    `<tr><td style="white-space:nowrap">${esc(x.date || '')}</td>` +
    `<td style="white-space:nowrap">${esc(x.mode || '')}</td>` +
    `<td style="${NUM}">${x.duration_min != null ? Math.round(x.duration_min) : '—'}</td>` +
    `<td style="${NUM}">${x.stable_avg != null ? (+x.stable_avg).toFixed(2) : '—'}</td>` +
    `<td style="${NUM}">${x.stable_min != null ? (+x.stable_min).toFixed(2) : '—'}</td>` +
    `<td style="${NUM}">${x.stable_max != null ? (+x.stable_max).toFixed(2) : '—'}</td>` +
    `<td style="text-align:center;white-space:nowrap">${x.in_range === false ? '<span class="lv-expired pill">이탈</span>' : x.in_range ? '<span class="lv-ok pill">OK</span>' : ''}</td>` +
    `<td style="color:#c2410c">${esc(x.issue || '')}</td></tr>`).join('');
  const thread = (rv.data || []).map(q =>
    `<div class="bl-q"><div><b>Q</b> ${esc(q.question)} <span class="muted" style="font-size:11px">${esc(q.requested_by || '')} ${esc((q.created_at || '').slice(0, 16).replace('T', ' '))}</span></div>` +
    (q.answer ? `<div class="bl-a"><b>A</b> ${esc(q.answer)} <span class="muted" style="font-size:11px">${esc(q.answered_by || '')} ${esc((q.answered_at || '').slice(0, 16).replace('T', ' '))}</span></div>` : '<div class="muted" style="font-size:11px">답변 대기 — 로컬에서 /bwts-review 실행</div>') + '</div>').join('');
  $('blSessions').innerHTML = guideHtml +
    (rp.pattern ? `<div style="margin-bottom:6px"><b>회복 패턴:</b> ${esc(rp.pattern)} — ${esc(rp.detail || '')}</div>` : '') +
    chatterDetail(chat) +
    `<h4>세션 (${sess.length}${sess.length > 60 ? ', 60개 표시' : ''})</h4>` +
    (sessRows ? `<table class="cal-table" style="table-layout:fixed;width:100%">`
      + `<colgroup><col style="width:88px"><col style="width:64px"><col style="width:46px">`
      + `<col style="width:66px"><col style="width:58px"><col style="width:58px">`
      + `<col style="width:56px"><col></colgroup>`
      + `<thead><tr><th>일자</th><th>모드</th><th style="text-align:right">분</th>`
      + `<th style="text-align:right">TRO avg</th><th style="text-align:right">min</th>`
      + `<th style="text-align:right">max</th><th style="text-align:center">판정</th>`
      + `<th>비고</th></tr></thead><tbody>${sessRows}</tbody></table>`
      : '<div class="muted">세션 없음</div>') +
    `<h4 style="margin-top:12px">재검토 이력 (${(rv.data || []).length})</h4>${thread || '<div class="muted">없음</div>'}`;
}

function close() { selected = null; $('blDetail').style.display = 'none'; renderMatrix(); }
function filter(k) { F.filter = F.filter === k ? '' : k; renderAll(); }

/* ===== 채터링 목록 — 월·선박으로 좁혀 보고, 그대로 메일에 붙인다 ===== */
const CH = { month: '', ship: '', view: 'detail', lang: 'ko', picked: new Set() };

function chatterItems() {
  const out = [];
  ROWS.forEach(r => {
    if (CH.month && r.period !== CH.month) return;
    if (CH.ship && r.ship_code !== CH.ship) return;
    const ch = chatterOf(r);
    if (ch) ch.valves.forEach(v => out.push({ r, v }));
  });
  return out.sort((a, b) => (b.v.chatter_events || 0) - (a.v.chatter_events || 0));
}

// 선박별 집계 — 몇 달째 반복되는지가 "수리가 안 되고 있다"의 신호다.
function chatterByShip(items) {
  const severeMin = requireTH('bwts_log').chatter_severe_min_events;
  const by = {};
  items.forEach(({ r, v }) => {
    const s = by[r.ship_code] || (by[r.ship_code] = {
      code: r.ship_code, months: new Set(), valves: {}, count: 0, severe: 0,
      worst: 0, last: '', lastGrade: '',
    });
    s.months.add(r.period);
    s.valves[v.valve] = (s.valves[v.valve] || 0) + (v.chatter_events || 0);
    s.count++;
    if ((v.chatter_events || 0) >= severeMin) s.severe++;
    if ((v.chatter_events || 0) > s.worst) s.worst = v.chatter_events || 0;
    if (r.period > s.last) { s.last = r.period; s.lastGrade = disp(r); }
  });
  return Object.values(by).map(s => ({
    ...s,
    monthCount: s.months.size,
    topValve: Object.entries(s.valves).sort((a, b) => b[1] - a[1])[0][0],
  })).sort((a, b) => b.monthCount - a.monthCount || b.worst - a.worst);
}

function chatterSet(k, v) { CH[k] = v; chatterList(); }

function chatterList() {
  const bl = requireTH('bwts_log');
  const items = chatterItems();
  const months = [...new Set(ROWS.map(r => r.period))].sort();
  const ships = [...new Set(ROWS.filter(r => chatterOf(r)).map(r => r.ship_code))].sort();

  const sel = (id, cur, opts, all) =>
    `<select onchange="bwtsLogTab.chatterSet('${id}', this.value)">`
    + `<option value=""${cur ? '' : ' selected'}>${all}</option>`
    + opts.map(o => `<option${o === cur ? ' selected' : ''}>${esc(o)}</option>`).join('')
    + '</select>';

  const head = `<div class="bl-head" style="flex-wrap:wrap;gap:6px">`
    + `<b>밸브 채터링 — ${esc(F.year)}년</b>`
    + sel('month', CH.month, months, '전체 월')
    + sel('ship', CH.ship, ships, '전체 선박')
    + `<select onchange="bwtsLogTab.chatterSet('view', this.value)">`
    + `<option value="detail"${CH.view === 'detail' ? ' selected' : ''}>월별 상세</option>`
    + `<option value="ship"${CH.view === 'ship' ? ' selected' : ''}>선박별 요약</option></select>`
    + `<div class="spacer"></div>`
    + `<button class="refresh-btn" onclick="bwtsLogTab.copyChatter()">표 복사</button>`
    + `<button class="refresh-btn" onclick="bwtsLogTab.copyChatterMail()">전체 텍스트</button>`
    + `<button class="add-btn" onclick="bwtsLogTab.chatterMailSelected('ko')"`
    + ` title="체크한 선박 전부를 받는 사람으로 한 통 작성 — 한글">`
    + `선박 메일${CH.picked.size ? ' (' + CH.picked.size + '척)' : ''}</button>`
    + `<button class="add-btn" onclick="bwtsLogTab.chatterMailSelected('ko_en')"`
    + ` title="같은 메일을 한글+영문으로">한/영</button>`
    + `<button class="refresh-btn" onclick="bwtsLogTab.close()">✕</button></div>`;

  const box = $('blDetail');
  box.style.display = 'block';
  if (!items.length) {
    box.innerHTML = head + `<div class="muted" style="padding:10px">`
      + `${bl.chatter_report_min_events}회 이상 채터링 없음</div>`;
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return;
  }

  let table;
  if (CH.view === 'ship') {
    const rows = chatterByShip(items).map(s =>
      `<tr style="cursor:pointer" onclick="bwtsLogTab.select('${esc(s.code)}','${esc(s.last)}')">`
      + `<td onclick="event.stopPropagation()"><input type="checkbox"${CH.picked.has(s.code) ? ' checked' : ''}`
      + ` onchange="bwtsLogTab.chatterPick('${esc(s.code)}', this.checked)" title="메일 대상"></td>`
      + `<td><b>${esc(s.code)}</b></td>`
      + `<td style="text-align:right;font-weight:${s.monthCount >= 3 ? '700' : '400'};`
      + `color:${s.monthCount >= 3 ? '#dc2626' : 'inherit'}">${s.monthCount}개월</td>`
      + `<td style="text-align:right">${s.count}</td>`
      + `<td style="text-align:right">${s.severe}</td>`
      + `<td>${esc(s.topValve)}</td>`
      + `<td style="text-align:right">${s.worst.toLocaleString()}</td>`
      + `<td>${esc(s.last)}</td><td>${esc(s.lastGrade)}</td>`
      + `<td><button class="refresh-btn" style="padding:2px 8px"`
      + ` onclick="event.stopPropagation();bwtsLogTab.chatterMail('${esc(s.code)}')"`
      + ` title="${esc(vesselMail(s.code))}로 메일 작성">메일</button></td></tr>`).join('');
    const allPicked = ships.length && ships.every(c => CH.picked.has(c));
    table = `<table class="cal-table"><thead><tr>`
      + `<th><input type="checkbox"${allPicked ? ' checked' : ''}`
      + ` onchange="bwtsLogTab.chatterPick('*', this.checked)" title="전체 선택"></th>`
      + `<th>선박</th><th>발생 개월</th>`
      + `<th>건수</th><th>심각</th><th>최다 밸브</th><th style="text-align:right">최대 횟수</th>`
      + `<th>최근 발생</th><th>그 달 등급</th><th>본선 통보</th></tr></thead><tbody>${rows}</tbody></table>`
      + `<div class="muted" style="font-size:11px;margin-top:6px">`
      + `발생 개월 3 이상(빨강) = 여러 달 반복 — 수리가 안 되고 있다는 신호</div>`;
  } else {
    const rows = items.map(({ r, v }) => {
      const sev = (v.chatter_events || 0) >= bl.chatter_severe_min_events ? '심각' : '주의';
      const col = sev === '심각' ? '#dc2626' : '#ea580c';
      return `<tr style="cursor:pointer" onclick="bwtsLogTab.select('${esc(r.ship_code)}','${esc(r.period)}')">`
        + `<td onclick="event.stopPropagation()"><input type="checkbox"${CH.picked.has(r.ship_code) ? ' checked' : ''}`
        + ` onchange="bwtsLogTab.chatterPick('${esc(r.ship_code)}', this.checked)" title="메일 대상"></td>`
        + `<td><b>${esc(r.ship_code)}</b></td><td>${esc(r.period)}</td>`
        + `<td>${VALVE_SVG(col)} ${esc(v.valve || '?')}</td>`
        + `<td style="text-align:right">${(v.chatter_events || 0).toLocaleString()}</td>`
        + `<td style="color:${col};font-weight:600">${sev}</td>`
        + `<td style="text-align:right">${v.burst_count}</td>`
        + `<td>${esc(v.worst_burst_start || '')}</td>`
        + `<td>${esc(disp(r))}</td>`
        + `<td><button class="refresh-btn" style="padding:2px 8px"`
        + ` onclick="event.stopPropagation();bwtsLogTab.chatterMail('${esc(r.ship_code)}')"`
        + ` title="${esc(vesselMail(r.ship_code))}로 메일 작성">메일</button></td></tr>`;
    }).join('');
    const shipsInView = [...new Set(items.map(i => i.r.ship_code))];
    const allPickedD = shipsInView.length && shipsInView.every(c => CH.picked.has(c));
    table = `<table class="cal-table"><thead><tr>`
      + `<th><input type="checkbox"${allPickedD ? ' checked' : ''}`
      + ` onchange="bwtsLogTab.chatterPick('*', this.checked)" title="전체 선택"></th>`
      + `<th>선박</th><th>월</th><th>밸브</th>`
      + `<th style="text-align:right">횟수</th><th>심각도</th><th style="text-align:right">버스트</th>`
      + `<th>최악 시각</th><th>그 달 등급</th><th>메일</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  const shipSet = new Set(items.map(i => i.r.ship_code));
  const severe = items.filter(i => (i.v.chatter_events || 0) >= bl.chatter_severe_min_events).length;
  box.innerHTML = head
    + `<div class="muted" style="margin:4px 0 8px">${shipSet.size}척 · ${items.length}건`
    + ` (심각 ${severe}) · ${bl.chatter_report_min_events}회 이상만</div>`
    + table
    + `<div class="muted" style="font-size:11px;margin-top:6px">행을 누르면 그 칸 상세로 이동. `
    + `채터링은 등급에 반영되지 않는다 — BWTS 본체 판정과 별개.</div>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function copyChatter() {
  const bl = requireTH('bwts_log');
  const items = chatterItems();
  let text;
  if (CH.view === 'ship') {
    text = ['선박\t발생개월\t건수\t심각\t최다밸브\t최대횟수\t최근발생\t등급']
      .concat(chatterByShip(items).map(s =>
        [s.code, s.monthCount, s.count, s.severe, s.topValve, s.worst, s.last, s.lastGrade].join('\t')))
      .join('\n');
  } else {
    text = ['선박\t월\t밸브\t횟수\t심각도\t버스트\t최악시각\t등급']
      .concat(items.map(({ r, v }) =>
        [r.ship_code, r.period, v.valve, v.chatter_events,
          (v.chatter_events || 0) >= bl.chatter_severe_min_events ? '심각' : '주의',
          v.burst_count, v.worst_burst_start, disp(r)].join('\t')))
      .join('\n');
  }
  navigator.clipboard.writeText(text)
    .then(() => toast('표 복사 — 엑셀에 붙여넣기'))
    .catch(() => toast('복사 실패 — 표를 직접 선택해 주세요'));
}

// 선박별 문장. 본선 통보 메일에 그대로 붙일 수 있는 형태로.
function copyChatterMail() {
  const bl = requireTH('bwts_log');
  const items = chatterItems();
  if (!items.length) { toast('대상 없음'); return; }
  const scope = CH.month ? CH.month : `${F.year}년`;
  const lines = chatterByShip(items).map(s => {
    const mine = items.filter(i => i.r.ship_code === s.code);
    const det = mine.map(({ r, v }) =>
      `   - ${r.period} ${v.valve} ${(v.chatter_events || 0).toLocaleString()}회`
      + ` (${(v.chatter_events || 0) >= bl.chatter_severe_min_events ? '심각' : '주의'},`
      + ` 버스트 ${v.burst_count}회, 최악 ${v.worst_burst_start})`).join('\n');
    return `[${s.code}] ${s.monthCount}개월 ${s.count}건`
      + (s.monthCount >= 3 ? ' — 반복 발생, 수리 확인 요망' : '')
      + `\n${det}`;
  });
  const text = `BWTS 밸브 채터링 현황 (${scope})\n`
    + `대상: ${new Set(items.map(i => i.r.ship_code)).size}척 ${items.length}건`
    + ` (${bl.chatter_report_min_events}회 이상)\n\n`
    + lines.join('\n\n')
    + `\n\n※ 채터링은 BWTS 운전 등급과 별개의 부수 항목입니다.`;
  navigator.clipboard.writeText(text)
    .then(() => toast('메일용 텍스트 복사 완료'))
    .catch(() => toast('복사 실패'));
}

/* ===== 본선 메일 =====
   주소는 mail_log 에서 확인된 규칙: kmtc<코드>@sea-one.com (21척 전부 일치).
   Gmail 작성창을 열면 Gmail 이 곧바로 임시보관함에 저장한다.
   본선이 읽는 글이므로 버스트·평균간격 같은 분석 용어는 넣지 않는다 —
   밸브 번호와 횟수, 그리고 그게 무슨 현상인지만. */
export const vesselMail = code => `kmtc${String(code).toLowerCase()}@sea-one.com`;

// Gmail 작성창. 반드시 클릭 핸들러 안에서 동기적으로 열어야 팝업 차단을 안 맞는다 —
// 그 앞에 prompt() 같은 모달을 두면 웨일은 제스처가 끝난 것으로 보고 막는다.
// 본문은 항상 URL 에 싣는다. 본문을 짧게 유지하는 게 전제 — 6척 한/영 기준 ~4,000자로
// Gmail 한도 안. 길어져 400 이 나면 문구를 줄이지 클립보드로 우회하지 않는다.
export function gmailCompose(to, subject, body, cc) {
  const url = 'https://mail.google.com/mail/?view=cm&fs=1'
    + '&to=' + encodeURIComponent(to)
    + (cc ? '&cc=' + encodeURIComponent(cc) : '')
    + '&su=' + encodeURIComponent(subject)
    + '&body=' + encodeURIComponent(body);
  const w = window.open(url, '_blank');
  if (!w) {
    toast('팝업이 차단됨 — 주소창 오른쪽 차단 아이콘에서 허용 후 다시');
    return;
  }
  toast(`${to.split(',').length}명 작성창 — 그대로 두면 임시보관함에 저장됨`);
}

// 등급 사유는 한국어 문구로 저장된다. 자주 나오는 것만 영문을 붙인다.
function reasonEn(s) {
  const m = [
    [/^주입 TRO 범위 이탈.*/, 'Injection TRO out of the required range'],
    [/^배출 TRO 기준 초과.*/, 'Discharge TRO above the allowed limit'],
    [/^Trip (\d+)건/, (x, n) => `Trip occurred ${n} time(s)`],
    [/^밸브 채터링.*/, 'Valve open/close signal repeating'],
  ];
  for (const [re, en] of m) {
    const g = s.match(re);
    if (g) return typeof en === 'function' ? en(...g) : en;
  }
  return null;
}

function periodLabel() {
  return CH.month ? `${CH.month.slice(0, 4)}년 ${+CH.month.slice(5)}월` : `${F.year}년`;
}

// 채터링 통보 — /mail 지침 양식. 여러 척을 체크해 한 통으로 보낸다: 받는 사람은
// 체크한 선박 전부, 본문은 "VRCS 신호 검토 요청" + 선박별 밸브 이름·횟수·정도만.
// 버스트·최악시각 같은 분석 용어는 화면 표에만 두고 메일엔 넣지 않는다.
const SENDER_KO = 'KMTC SM ETP / 정현우 과장';
const SENDER_EN = 'KMTC SM ETP / Hyunwoo Jung';

// Gmail 작성 URL 로 여는 메일에는 계정 서명이 안 붙는다 — 본문 끝에 직접 넣는다.
export const SIGN = [
  '',
  '감사합니다. thanks,',
  '==========================================================',
  '정 현 우 (H.W. JUNG 鄭 泫 禹 / 과장 (Manager)',
  'Environment Tech. Part / Repair & Supply Team',
  'KMTC Ship Management Co.,Ltd. (KMTC SM)',
  'E-mail : hwjung@ekmtc.com',
  'Office : TEL : +82-51-790-2473 / FAX : +82-51-466-5217',
  'M.P : +82-10-7930-3820',
  '==========================================================',
].join('\n');
export const shipName = code => { const s = shipByCode(code); return (s && s.name) || code; };
const replyBy = () => { const d = new Date(); d.setDate(d.getDate() + 5); return d; };
const koDate = d => `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;

// code → [{valve, n, months}] 심한 순
function valvesByShip(codes) {
  const out = {};
  chatterItems().forEach(({ r, v }) => {
    if (!codes.includes(r.ship_code)) return;
    const s = out[r.ship_code] || (out[r.ship_code] = {});
    const b = s[v.valve] || (s[v.valve] = { n: 0, months: new Set() });
    b.n += v.chatter_events || 0;
    b.months.add(r.period);
  });
  const res = {};
  Object.entries(out).forEach(([code, vs]) => {
    res[code] = Object.entries(vs).map(([valve, b]) => ({ valve, n: b.n, months: b.months.size }))
      .sort((a, b) => b.n - a.n);
  });
  return res;
}

function chatterMailBody(codes, lang) {
  const bl = requireTH('bwts_log');
  const sev = n => n >= bl.chatter_severe_min_events ? '심각' : '주의';
  const sevEn = n => n >= bl.chatter_severe_min_events ? 'severe' : 'caution';
  const by = valvesByShip(codes);
  const ships = codes.filter(c => by[c]);
  const per = CH.month ? `${+CH.month.slice(0, 4)}년 ${+CH.month.slice(5)}월` : `${F.year}년`;
  const due = replyBy();
  const multi = ships.length > 1;
  const recv = multi ? '수신처 제위 / 선장님, 기관장님' : `${shipName(ships[0])} / 선장님, 기관장님`;
  const line = (c, ko) => `${shipName(c)} : ` + by[c].map(x =>
    `${x.valve} ${x.n.toLocaleString()}${ko ? '회' : ''} (${ko ? sev(x.n) : sevEn(x.n)}${x.months > 1 ? (ko ? `, ${x.months}개월` : `, ${x.months} months`) : ''})`).join(' / ');

  const L = [];
  L.push(`수신 : ${recv}`);
  L.push(`발신 : ${SENDER_KO}`);
  L.push('');
  L.push('업무에 수고가 많으십니다.');
  L.push('');
  L.push('밸브 채터링 과다로 BWTS 로그가 과다 기록되며, BWTS 시스템에 DATA LOG 가 과도하게 쌓여 성능이 저하되는 문제가 발생합니다.');
  L.push('');
  L.push(`${per} BWTS 로그 확인 결과 하기 선박의 밸브에서 채터링(열림·닫힘 신호 반복)이 확인되어 밸브 및 VRCS 시스템 점검을 요청드립니다.`);
  L.push('');
  L.push('■ 요청 사항');
  L.push('1) 하기 밸브 채터링 및 VRCS 시스템 점검');
  L.push('2) 작업 예정일 회신. 이미 수리한 경우 수리 완료 및 조치 내역 회신');
  L.push(`3) 회신 희망일 : ${koDate(due)}`);
  L.push('');
  L.push(`■ ${per} 선박별 확인 현상 (밸브 : 개폐 신호 횟수)`);
  ships.forEach((c, i) => L.push(`${i + 1}) ${line(c, true)}`));
  L.push('');
  L.push('■ 참고 사항');
  L.push('1) 밸브 개폐 신호 반복은 BWTS 운전 등급과는 별개의 점검 항목입니다.');
  if (multi) L.push('2) 본 메일은 해당 선박에 일괄 발송되었습니다. 각 호선 항목만 확인해 주시기 바랍니다.');
  const ko = L.join('\n');
  if (lang === 'ko') return ko;

  const E = ['', '----------------------------------------', '',
    `TO : ${multi ? 'Vessels below' : shipName(ships[0])} / Master, Chief Engineer`,
    `FR : ${SENDER_EN}`, '',
    'Dear Master and Chief Engineer,', '',
    'Excessive valve chattering floods the BWTS log, and the DATA LOG built up in the BWTS system degrades its performance.', '',
    `Our review of the ${CH.month || F.year} BWTS log shows valve chattering (repeating open/close signal) on the valves below. Please check the valves and the VRCS system.`, '',
    '■ Request',
    '1) Check the valves below and the VRCS (valve remote control) system',
    '2) Reply with the planned work date. If already repaired, reply that it is done and what was done',
    `3) Reply requested by ${due.toISOString().slice(0, 10)}`, '',
    '■ What the log shows (valve : open/close signal count)'];
  ships.forEach((c, i) => E.push(`${i + 1}) ${line(c, false)}`));
  E.push('', '* This item is separate from the BWTS operation grade.');
  if (multi) E.push('* Sent to all vessels listed. Please check your own vessel\'s item only.');
  // 맺음 인사는 SIGN 이 대신한다 ('감사합니다. thanks,')
  return ko + '\n' + E.join('\n');
}

function chatterMailMulti(codes, lang) {
  const by = valvesByShip(codes);
  const ships = codes.filter(c => by[c]);
  if (!ships.length) { toast('선택한 선박에 표시할 채터링이 없음'); return; }
  lang = lang || 'ko';
  CH.lang = lang;
  const per = CH.month ? `${+CH.month.slice(5)}월` : `${F.year}년`;
  // 제목은 한글·영문 병기 — 본선에서 영문만 읽는 경우가 있다.
  const subject = `[KMTC SM][ETP] BWTS 밸브 채터링 및 VRCS 점검 요청의 건 (${per})`
    + ` / BWTS Valve Chattering & VRCS Inspection Request (${CH.month || F.year})`;
  gmailCompose(ships.map(vesselMail).join(','), subject,
    chatterMailBody(ships, lang) + '\n' + SIGN);
}

function chatterMail(code) { chatterMailMulti([code], 'ko'); }

// 헤더 버튼: 체크한 선박 → 한 통. 체크 없으면 드롭다운 선박, 그것도 없고 한 척뿐이면 그 척.
// 언어는 버튼으로 받는다 — 여기서 prompt() 를 띄우면 그 뒤의 window.open 이 팝업 차단에 걸린다.
function chatterMailSelected(lang) {
  if (CH.picked.size) { chatterMailMulti([...CH.picked], lang); return; }
  const ships = [...new Set(chatterItems().map(i => i.r.ship_code))];
  const code = CH.ship || (ships.length === 1 ? ships[0] : '');
  if (!code) { toast('선박을 체크하거나 드롭다운에서 고르세요'); return; }
  chatterMailMulti([code], lang);
}

function chatterPick(code, on) {
  if (code === '*') {
    const all = [...new Set(chatterItems().map(i => i.r.ship_code))];
    on ? all.forEach(c => CH.picked.add(c)) : CH.picked.clear();
  } else {
    on ? CH.picked.add(code) : CH.picked.delete(code);
  }
  chatterList();
}

// BWTS 본체 문제 통보 — 등급을 가른 사유만
function issueMail(lang) {
  if (!selected) return;
  const r = ROWS.find(x => x.ship_code === selected.ship_code && x.period === selected.period);
  if (!r) return;
  const reasons = r.grade_reasons || [];
  if (!reasons.length) { toast('이 달은 등급 사유가 없음 — 보낼 내용이 없습니다'); return; }
  const per = `${r.period.slice(0, 4)}년 ${+r.period.slice(5)}월`;

  // 세션·지침은 상세 패널이 로드해 둔 DETAIL 에서. (아직 안 열렸으면 등급 사유만)
  const sess = DETAIL && DETAIL.ship_code === r.ship_code && DETAIL.period === r.period ? DETAIL.sessions : null;
  const gd = sess ? buildGuidance(r, sess) : null;

  const ko = [
    `${per} BWTS 로그 확인 결과입니다.`,
    ``,
    `■ 판정: ${disp(r)}${gd ? ' — ' + gd.verdict : ''}`,
    ...(gd ? gd.findings.map(x => `  - ${x}`) : reasons.map(x => `  - ${x}`)),
  ];
  if (sess) ko.push(``, `■ 운전 기록 (warm-up 제외, TRO ppm)`, sessionTableText(sess, 'ko'));
  if (gd && gd.actions.length) ko.push(``, `■ 본선 점검 요청`, ...gd.actions.map((x, i) => `  ${i + 1}. ${x}`));
  ko.push(``, `점검 결과와 조치 내역(운전 시각·해역 포함)을 회신해 주시기 바랍니다.`,
    `본선에서 조치가 어려우면 필요한 자재·지원 사항을 함께 알려 주십시오.`);

  let body = ko.join('\n');
  if (lang === 'ko_en') {
    const en = [
      `----------------------------------------`,
      ``,
      `BWTS log review for ${r.period}.`,
      ``,
      `■ Assessment: ${disp(r)}${gd ? ' — ' + gd.en.verdict : ''}`,
      ...(gd ? gd.en.findings.map(x => `  - ${x}`) : reasons.map(x => `  - ${reasonEn(x) || x}`)),
    ];
    if (sess) en.push(``, `■ Operation record (warm-up excluded, TRO ppm)`, sessionTableText(sess, 'en'));
    if (gd && gd.en.actions.length) en.push(``, `■ Please check onboard`, ...gd.en.actions.map((x, i) => `  ${i + 1}. ${x}`));
    en.push(``, `Please reply with the findings and action taken (include operating time and area).`,
      `If it cannot be resolved onboard, advise the parts or support required.`);
    body += '\n\n' + en.join('\n');
  }
  openMailPanel($('blMail'), r.ship_code, contacts => [
    { key: 'vessel', tab: '본선', to: vesselMail(r.ship_code), cc: [],
      subject: `[${r.ship_code}] BWTS 운전 상태 확인 및 점검 요청 (${r.period})`, body },
    vendorMail(r, per, gd ? gd.findings : reasons, contacts),
  ], { first: lang === 'vendor' ? 'vendor' : 'vessel', onSend: key => key === 'vessel' && logMailAction(r) });
}

/* 메이커 문의: 요청 → 현상(사실만). 정상 항목과 해석 문장은 뺀다. */
const BWTS_VENDOR = { techcross: 'techcross_as', alfalaval: 'alfalaval' };
function vendorMail(r, per, facts, contacts) {
  const v = contacts.vendors[BWTS_VENDOR[makerOf(r.ship_code)]] || { name: (shipByCode(r.ship_code) || {}).bwts_maker || '' };
  const lines = facts.filter(x => !/^정상 세션|^배출 TRO 정상/.test(x)).map((x, i) => `${i + 1}) ${x.replace(/ — /g, ' : ')}`);
  return { key: 'vendor', tab: v.name || '업체', to: v.to || '', cc: v.cc || [],
    subject: `[KMTC SM ETP] ${shipName(r.ship_code)}호 BWTS 운전 이상 원인 검토 요청의 건`,
    hint: '본선 점검 회신을 받은 뒤 발송 · LOG 파일은 직접 첨부',
    body: [...vendorHead(v), `${shipName(r.ship_code)}호 ${per} BWTS LOG에서 하기 현상이 확인되어 검토 요청드립니다.`, '',
      '■ 요청 사항', '1) 하기 현상의 원인 검토 결과 회신', '2) 본선에서 조치할 수 있는 점검 순서 회신', '3) 방선 점검 필요 여부 회신', '',
      '■ 현상', ...lines, '', '■ 첨부', `1) ${per} BWTS LOG`].join('\n') };
}

/* ===== 미수신 로그 제출 요청 =====
   그 달 판정이 미수신(또는 폴더만/빈파일)인 선박에 한 통. 요청 파일은 메이커마다
   다르므로 선박별로 적는다. KDE 는 ERMA FIRST 리트로핏이라 우리도 제출 형식을
   확정하지 못했으므로 파일 목록을 지정하지 않고 생성 가능한 로그와 형식을 묻는다. */
const MISSING_GRADES = ['미수신'];
// 제출 표준 형식 v3 (2026년 7월 기록분부터) 그대로. 안내문 원본:
// 011 BWTS/4. BWTS LOG DATA/…/_안내문(로그아님)
const MAKER_FILES = {
  techcross: ['DATALOG', 'EVENTLOG', 'OPERATIONTIMELOG', 'TOTALLOG', 'BWRB',
    '— 각각 개별 PDF, 파일명 코드_YYYY_MM_LOGTYPE.pdf'],
  alfalaval: ['A_/E_/IE_ CSV 3종', 'Tabular Report(PDF)', 'Tabular Export(XLSX)',
    '— 추출 원본 파일명 그대로', 'BWRB 스캔본 (코드_YYYY_MM_BWRB.pdf)'],
};

function makerOf(code) {
  const s = shipByCode(code);
  const m = String((s && s.bwts_maker) || '').toUpperCase();
  if (m.includes('ERMA')) return 'ermafirst';
  if (m.includes('ALFA')) return 'alfalaval';
  if (m.includes('TECHCROSS') || m.includes('테크로스')) return 'techcross';
  return 'techcross';
}

function missingShips(period) {
  return ROWS.filter(r => r.period === period && MISSING_GRADES.includes(disp(r)))
    .map(r => r.ship_code).sort();
}

function missingMailBody(period, codes, lang) {
  const [y, m] = [period.slice(0, 4), +period.slice(5)];
  const per = `${y}년 ${m}월`;
  const due = replyBy();
  const multi = codes.length > 1;
  const recv = multi ? '수신처 제위 / 선장님, 기관장님'
    : `${shipName(codes[0])} / 선장님, 기관장님`;
  const subj = `[CODE]_BWTS_LOG_DATA_(${y}.${String(m).padStart(2, '0')})`;

  const L = [];
  L.push(`수신 : ${recv}`);
  L.push(`발신 : ${SENDER_KO}`);
  L.push('');
  L.push('업무에 수고가 많으십니다.');
  L.push('');
  L.push(`${per} BWTS LOG DATA 가 아직 접수되지 않아 제출을 요청드립니다. BWTS 운전 기록은 규제 대응 자료로 매월 취합되고 있어, 미제출 시 해당 월 운전 상태를 확인할 수 없습니다.`);
  L.push('');
  L.push('■ 요청 사항');
  L.push(`1) ${per} BWTS LOG DATA 송부`);
  L.push(`2) 메일 제목 : ${subj} (CODE = 각 호선 3자리 코드)`);
  L.push(`3) 회신 희망일 : ${koDate(due)}`);
  L.push('');
  L.push('■ 선박별 요청 자료');
  codes.forEach((c, i) => {
    const mk = makerOf(c);
    if (mk === 'ermafirst') {
      L.push(`${i + 1}) ${shipName(c)} : BWTS 교체 이후 제출 형식이 확정되지 않았습니다.`);
      L.push('   본선 시스템에서 추출 가능한 운전 로그 전부와, 추출 화면·파일 형식을 함께 회신해 주시기 바랍니다.');
      L.push('   BWRB 스캔본은 동일하게 코드_YYYY_MM_BWRB.pdf 로 첨부해 주십시오.');
    } else {
      L.push(`${i + 1}) ${shipName(c)} : ${MAKER_FILES[mk].join(', ')}`);
    }
  });
  L.push('');
  L.push('■ 참고 사항');
  L.push('1) 첨부 규칙 (제출 표준 형식 v3) : 압축(zip) 금지, 한 선박·한 달은 한 통에 모두 첨부, 해당 월 파일만 첨부');
  L.push('2) 용량 과다로 전송이 안 되면 압축하지 마시고 ETP 로 유선 연락 주시기 바랍니다.');
  L.push('3) 이미 송부하셨다면 송부 일자와 수신처를 회신해 주시기 바랍니다.');
  if (multi) L.push('4) 본 메일은 해당 선박에 일괄 발송되었습니다. 각 호선 항목만 확인해 주시기 바랍니다.');
  const ko = L.join('\n');
  if (lang === 'ko') return ko;

  const E = ['', '----------------------------------------', '',
    `TO : ${multi ? 'Vessels below' : shipName(codes[0])} / Master, Chief Engineer`,
    `FR : ${SENDER_EN}`, '',
    'Dear Master and Chief Engineer,', '',
    `We have not received the BWTS LOG DATA for ${y}-${String(m).padStart(2, '0')}. The BWTS operation record is collected monthly for regulatory reporting, and without it we cannot confirm the month's operation.`, '',
    '■ Request',
    `1) Send the BWTS LOG DATA for ${y}-${String(m).padStart(2, '0')}`,
    `2) Mail subject : ${subj} (CODE = your 3-letter ship code)`,
    `3) Reply requested by ${due.toISOString().slice(0, 10)}`, '',
    '■ Files required, per vessel'];
  codes.forEach((c, i) => {
    if (makerOf(c) === 'ermafirst') {
      E.push(`${i + 1}) ${shipName(c)} : the submission format has not been fixed since the BWTS was replaced.`);
      E.push('   Please send every operation log the system can export, and advise the export screen and file format.');
    } else {
      E.push(`${i + 1}) ${shipName(c)} : ${MAKER_FILES[makerOf(c)].join(', ')}`);
    }
  });
  E.push('', '■ Note',
    '1) Attachment rules (Submission Standard v3): no zip, one mail per vessel-month with all files, that month only',
    '2) If the mail is too large to send, do not zip it - call ETP',
    '3) If already sent, advise the date sent and the recipient.');
  if (multi) E.push('4) Sent to all vessels listed. Please check the item for your own vessel only.');
  return ko + '\n' + E.join('\n');
}

const latestPeriod = () => {
  const ps = [...new Set(ROWS.map(r => r.period))].sort();
  return ps.length ? ps[ps.length - 1] : '';
};

// 새로 도착한 로그만 분석 — PC 의 pipelines/bwts_log/run_pending.py (Claude 안 씀).
// 끝나면 새로고침해서 결과 확인.
function recheck() {
  toast('수신분 분석 시작 — PC 창에서 진행 확인, 끝나면 새로고침');
  location.href = 'kmtcfolder:bwts-run';
}

// 언어는 아래 패널에서 고른다 — 대상 선박을 눈으로 보고 보내게.
function missingPanel() {
  const period = latestPeriod();
  if (!period) { toast('데이터 없음'); return; }
  const codes = missingShips(period);
  const box = $('blDetail');
  box.style.display = 'block';
  const head = `<div class="bl-head"><b>미수신 로그 제출 요청 — ${esc(period)}</b>`
    + `<div class="spacer"></div>`
    + `<button class="refresh-btn" onclick="bwtsLogTab.close()">✕</button></div>`;
  if (!codes.length) {
    box.innerHTML = head + `<div class="muted" style="padding:10px">`
      + `${esc(period)} 미수신 선박 없음</div>`;
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return;
  }
  const rows = codes.map(c => {
    const mk = makerOf(c);
    const what = mk === 'ermafirst'
      ? '<span style="color:#b91c1c">제출 형식 미확정 — 추출 가능한 로그 전부와 형식 회신 요청</span>'
      : esc(MAKER_FILES[mk].join(', '));
    return `<tr><td><b>${esc(c)}</b></td><td>${esc(shipName(c))}</td>`
      + `<td>${esc((shipByCode(c) || {}).bwts_maker || '')}</td><td>${what}</td></tr>`;
  }).join('');
  box.innerHTML = head
    + `<div class="muted" style="margin:4px 0 8px">받는 사람 ${codes.length}척 · `
    + `${esc(codes.map(vesselMail).join(', '))}</div>`
    + `<table class="cal-table"><thead><tr><th>코드</th><th>선박</th><th>메이커</th>`
    + `<th>요청 자료</th></tr></thead><tbody>${rows}</tbody></table>`
    + `<div style="margin-top:10px;display:flex;gap:6px">`
    + `<button class="add-btn" onclick="bwtsLogTab.missingMail('ko')">한글로 작성</button>`
    + `<button class="add-btn" onclick="bwtsLogTab.missingMail('ko_en')">한글+영문으로 작성</button>`
    + `</div>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function missingMail(lang) {
  const period = latestPeriod();
  if (!period) { toast('데이터 없음'); return; }
  const codes = missingShips(period);
  if (!codes.length) { toast(`${period} 미수신 선박 없음`); return; }
  const m = +period.slice(5);
  const subject = `[KMTC SM][ETP] ${m}월 BWTS LOG DATA 제출 요청의 건`
    + ` / Request for BWTS LOG DATA (${period})`;
  gmailCompose(codes.map(vesselMail).join(','), subject,
    missingMailBody(period, codes, lang) + '\n' + SIGN);
}

/* ===== 로컬 분석 실행 (kmtcfolder 프로토콜 → 로컬 Claude Code) =====
   핸들러(scripts/open_local_folder.ps1)가 period/ships 를 화이트리스트로
   검사한다. 형식이 어긋나면 파라미터를 버리고 전체 분석으로 떨어진다. */
function launch(period, ships) {
  const q = [];
  if (period) q.push('period=' + period);
  if (ships) q.push('ships=' + ships);
  const url = 'kmtcfolder:bwts-analysis' + (q.length ? '?' + q.join('&') : '');
  toast(ships ? `${ships} ${period} 재분석 — 터미널 확인` : '로그 분석 실행 — 터미널 확인');
  location.href = url;
}

async function reanalyze() {
  if (!selected) return;
  const r = ROWS.find(x => x.ship_code === selected.ship_code && x.period === selected.period);
  if (!r) return;
  // ⚑ 건은 auto 로 되돌려야 재검토 루프가 다시 집는다 (list 는 auto 만 본다)
  if (r.review_status === 'escalated') {
    const patch = { review_status: 'auto', review_note: null, reviewed_by: null, reviewed_at: null };
    if (!await dbSave(sb.from('bwts_log_analysis').update(patch)
      .eq('ship_code', r.ship_code).eq('period', r.period), '⚑ 해제 — 재분석 대상으로 복귀')) return;
    Object.assign(r, patch);
    renderAll();
  }
  launch(r.period, r.ship_code);
}

/* ===== review loop ===== */
async function requestReview() {
  const r = ROWS.find(x => x.ship_code === selected.ship_code && x.period === selected.period);
  if (!r) return;
  const q = prompt(`${r.ship_code} ${r.period} — 무엇이 이상한가요? (예: 운전기록 있는데 미운전으로 나옴)`, '');
  if (q === null) return;
  const ok = await dbSave(sb.from('bwts_reviews').insert({
    ship_code: r.ship_code, period: r.period, question: q.trim() || '(재검토 요청)',
    requested_by: S.USER && S.USER.email, status: 'pending',
  }), '재검토 요청 등록 — 로컬에서 /bwts-review 실행 시 처리');
  if (!ok) return;
  const ok2 = await dbSave(sb.from('bwts_log_analysis').update({ review_status: 'requested' })
    .eq('ship_code', r.ship_code).eq('period', r.period));
  if (ok2) r.review_status = 'requested';
  renderAll();
}

async function override() {
  const r = ROWS.find(x => x.ship_code === selected.ship_code && x.period === selected.period);
  if (!r) return;
  const cur = disp(r);
  const pick = prompt(`${r.ship_code} ${r.period} 등급 수정 — 번호 입력\n` +
    GRADES.map((g, i) => `${i + 1}. ${g}${g === cur ? ' (현재)' : ''}`).join('\n') + '\n0. 수정 취소(자동 판정으로 되돌림)', '');
  if (pick === null) return;
  const n = parseInt(pick, 10);
  if (isNaN(n) || n < 0 || n > GRADES.length) { toast('번호를 입력하세요'); return; }
  let patch;
  if (n === 0) {
    patch = { final_grade: null, review_status: 'auto', review_note: null, reviewed_by: null, reviewed_at: null };
  } else {
    const note = prompt('수정 사유 (필수) — 라벨 데이터로 쌓여 룰 개선에 쓰입니다', r.review_note || '');
    if (note === null) return;
    if (!note.trim()) { toast('사유는 필수'); return; }
    patch = { final_grade: GRADES[n - 1], review_status: 'overridden', review_note: note.trim(),
      reviewed_by: S.USER && S.USER.email, reviewed_at: new Date().toISOString() };
  }
  const ok = await dbSave(sb.from('bwts_log_analysis').update(patch)
    .eq('ship_code', r.ship_code).eq('period', r.period), n === 0 ? '자동 판정으로 되돌림' : `등급 → ${GRADES[n - 1]}`);
  if (!ok) return;
  Object.assign(r, patch);
  renderAll();
}

window.bwtsLogTab = { select, close, filter, requestReview, override, reanalyze,
  chatterList, chatterSet, copyChatter, copyChatterMail, chatterMail, chatterMailMulti,
  chatterMailSelected, chatterPick, issueMail, missingMail, missingPanel, recheck, goTask,
  _test: { setRows: (rows, years) => { ROWS = rows; YEARS = years; loadedYear = F.year; } } };

export default { id: 'bwtsLog', mount, refresh, destroy: () => { selected = null; } };
