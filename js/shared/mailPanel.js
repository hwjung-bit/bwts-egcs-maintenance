// 메일 만들기 panel: ready-to-send text shown on the page (editable), one tab per
// recipient. Opens a Gmail compose window or copies; nothing is sent from here.
// Addresses come from watch_snapshot 'MAIL_CONTACTS' (staff only) — the repo is public.
import { $, esc, toast } from '../core/dom.js';
import { snapshotRows } from './snapshot.js';
import { gmailCompose, SIGN } from '../tabs/bwtsLog.js';

const TEAM = 'etp@ekmtc.com';
let CONTACTS = null;
let P = null;             // {box, mails, cur, warn, onSend}

export const mailHead = (to) => [`수신 : ${to}`, '발신 : KMTC SM ETP / 정현우 과장', '', '업무에 수고가 많으십니다.'];
export const vendorHead = v => mailHead(`${v.name} /${v.person ? ` ${v.person}님` : ''}`);

/* build(contacts) → [{key, tab, to, cc[], subject, body, hint}] */
export async function openMailPanel(box, code, build, { first, onSend } = {}) {
  box.style.display = '';
  box.innerHTML = '<div class="muted">메일 준비 중</div>';
  let warn = '';
  if (!CONTACTS) {
    try { CONTACTS = await snapshotRows('MAIL_CONTACTS'); } catch (e) { warn = `주소록 조회 실패 — 업체 주소와 담당 감독 참조를 직접 입력 (${e.message})`; }
  }
  const c = CONTACTS || { supers: {}, vendors: {} };
  const sup = c.supers[code];
  if (CONTACTS && !sup) warn = '담당 감독 미확인 — 참조에 직접 추가';
  const mails = build(c).map(m => ({ ...m, cc: [...new Set([...m.cc, TEAM, ...(sup ? [sup.mail] : [])])].join(', ') }));
  P = { box, mails, cur: Math.max(0, mails.findIndex(m => m.key === first)), warn, onSend, sup };
  draw();
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function draw() {
  const m = P.mails[P.cur];
  P.box.innerHTML = `
  <div class="mb-tabs">${P.mails.map((x, i) => `<button class="${i === P.cur ? 'on' : ''}" onclick="mailPanel.tab(${i})">${esc(x.tab)}</button>`).join('')}
    <span class="mb-hint">${esc([m.to ? '' : '받는사람 주소 없음 — 직접 입력', P.warn, m.hint].filter(Boolean).join(' · '))}</span></div>
  <div class="mb-f"><label for="mbTo">받는사람</label><input id="mbTo" value="${esc(m.to)}">
    <label for="mbCc">참조</label><input id="mbCc" value="${esc(m.cc)}">
    <label for="mbSu">제목</label><input id="mbSu" value="${esc(m.subject)}"></div>
  <textarea id="mbBody" aria-label="메일 본문" rows="${m.body.split('\n').length + 1}">${esc(m.body)}</textarea>
  <div class="mb-act"><button class="add-btn" onclick="mailPanel.gmail()">Gmail 작성창 열기</button>
    <button class="refresh-btn" onclick="mailPanel.copy()">본문 복사</button>
    <button class="refresh-btn" onclick="mailPanel.close()">접기</button>
    <span class="mb-hint">${P.sup ? `참조: 담당 감독 ${esc(P.sup.name)} · ` : ''}서명은 작성창에 자동 추가</span></div>`;
}

function keep() {
  Object.assign(P.mails[P.cur], { to: $('mbTo').value.trim(), cc: $('mbCc').value.trim(), subject: $('mbSu').value, body: $('mbBody').value });
  return P.mails[P.cur];
}

window.mailPanel = {
  tab(i) { keep(); P.cur = i; draw(); },
  gmail() {
    const m = keep();
    gmailCompose(m.to, m.subject, m.body + '\n' + SIGN, m.cc);
    if (P.onSend) P.onSend(m.key);
  },
  async copy() {
    const m = keep();
    try { await navigator.clipboard.writeText(m.body); } catch (e) { $('mbBody').select(); document.execCommand('copy'); }
    toast('본문 복사됨');
  },
  close() { keep(); P.box.style.display = 'none'; },
};
