// Tab router. Each tab is an ES module loaded on demand; a broken tab shows
// its own error card and leaves the rest of the app working.
//
// Tab module contract (js/tabs/*.js default export):
//   { id,
//     mount(root)          build static DOM once (filters, table skeleton)
//     refresh()            fill from state S — after mount and on 'data:loaded'
//     setParams?(params)   optional, before refresh, for cross-tab navigation
//     destroy?()           optional cleanup }
import { $, esc } from './dom.js';
import { S } from './state.js';
import { BUILD } from '../version.js';

// Re-exported so app.js can tell whether the *cached* router matches the
// shell it was served with (version.js alone is useless for that: a file the
// browser has never seen is always fresh).
export const ROUTER_BUILD = BUILD;

// Tab bar order. Adding a tab = one line here + one file in js/tabs/.
// A group shows its subs in a second bar; each sub is still its own module and
// keeps its own #hash, so old links (#bwtsLog, #egcsCal ...) keep working.
// 📧 메일대장 탭은 2026-09-18 제거, 🛰 관제 탭은 2026-12-14 제거(watch.js 는 보존).
export const GROUPS = [
  { key: 'home',    label: '🏠 종합',          subs: [{ id: 'home' }] },
  { key: 'work',    label: '📋 업무',          subs: [{ id: 'work' }] },
  { key: 'equip',   label: '🔧 EGCS·BWTS',     subs: [{ id: 'status', label: '📊 현황' },
                                                   { id: 'repairs', label: '🔧 수리 이력' }] },
  { key: 'reports', label: '📑 서비스 리포트', subs: [{ id: 'reports' }] },
  { key: 'logs',    label: '🧪 로그 분석',     subs: [{ id: 'bwtsLog', label: 'BWTS' },
                                                   { id: 'egcsLog', label: 'EGCS' },
                                                   { id: 'bsr', label: '⛽ BSR' }] },
  { key: 'cal',     label: '🔬 검교정',        subs: [{ id: 'bwtsCal', label: 'BWTS' },
                                                   { id: 'egcsCal', label: 'EGCS' }] },
  { key: 'ships',   label: '🚢 선박관리',      subs: [{ id: 'ships' }] },
  { key: 'links',   label: '📎 바로가기',      subs: [{ id: 'links' }] },
];
export const TABS = GROUPS.flatMap(g => g.subs.map(t => ({ ...t, group: g.key })));
const lastSub = {};          // group key → last opened sub id
const groupOf = id => GROUPS.find(g => g.subs.some(t => t.id === id));

const mods = {};            // id → module default export, or Error
let active = null;          // { id, mod, root, mounted }
let V = 'dev';

export function initRouter(version) {
  V = version || 'dev';
  const bar = $('mainTabs');
  bar.innerHTML = GROUPS.map(g =>
    `<div class="tab" data-group="${g.key}">${esc(g.label)}</div>`).join('');
  bar.querySelectorAll('.tab').forEach(el => {
    const g = GROUPS.find(x => x.key === el.dataset.group);
    el.onclick = () => switchTab(lastSub[g.key] || g.subs[0].id);
  });
  document.addEventListener('data:loaded', () => refresh());
  const first = (location.hash || '').replace('#', '');
  switchTab(TABS.some(t => t.id === first) ? first : 'home');
}

async function loadModule(id) {
  if (mods[id]) return mods[id];
  try {
    const m = await import(`../tabs/${id}.js?v=${V}`);
    if (!m.default || typeof m.default.mount !== 'function' || typeof m.default.refresh !== 'function')
      throw new Error('모듈 형식 오류 — default export 에 mount/refresh 필요');
    mods[id] = m.default;
  } catch (e) {
    console.error('[router] tab load failed:', id, e);
    mods[id] = e;
  }
  return mods[id];
}

function errorCard(id, e) {
  return `<div class="tab-error"><b>⚠ "${esc(id)}" 탭 오류</b>
    이 탭만 문제이며 다른 탭은 정상 동작합니다. 새로고침 후에도 반복되면 관리자에게 알려주세요.
    <code>${esc(e && (e.stack || e.message || e))}</code></div>`;
}

function renderSubBar(g, id) {
  const sub = $('subTabs');
  if (!sub) return;
  if (!g || g.subs.length < 2) { sub.style.display = 'none'; sub.innerHTML = ''; return; }
  sub.style.display = '';
  sub.innerHTML = g.subs.map(t =>
    `<div class="tab sub${t.id === id ? ' active' : ''}" data-tab="${t.id}">${esc(t.label)}</div>`).join('');
  sub.querySelectorAll('.tab').forEach(el => { el.onclick = () => switchTab(el.dataset.tab); });
}

export async function switchTab(id, params) {
  const g = groupOf(id);
  if (g) lastSub[g.key] = id;
  document.querySelectorAll('#mainTabs .tab').forEach(el =>
    el.classList.toggle('active', !!g && el.dataset.group === g.key));
  renderSubBar(g, id);
  if (location.hash !== '#' + id) history.replaceState(null, '', '#' + id);

  const root = $('view');
  if (active && active.mod && active.mod.destroy && active.id !== id) {
    try { active.mod.destroy(); } catch (e) { console.warn(e); }
  }
  const mod = await loadModule(id);
  if (mod instanceof Error) {
    root.innerHTML = errorCard(id, mod);
    active = { id, mod: null, root, mounted: false };
    return;
  }
  active = { id, mod, root, mounted: false };
  if (params && mod.setParams) mod.setParams(params);
  refresh();
}

/* Cross-tab navigation, e.g. mail → repairs filtered by ship */
export function go(id, params) { return switchTab(id, params); }

export function refresh() {
  if (!active || !active.mod) return;
  const { mod, root } = active;
  if (!S.loaded) {
    root.innerHTML = S.USER
      ? '<div class="loading"><span class="spin"></span> 로딩...</div>'
      : '<div class="loading">로그인이 필요합니다 — 우측 상단 [Google 로그인]</div>';
    active.mounted = false;
    return;
  }
  try {
    if (!active.mounted) {
      root.innerHTML = '';
      mod.mount(root);
      active.mounted = true;
    }
    mod.refresh();
  } catch (e) {
    console.error(e);
    root.innerHTML = errorCard(active.id, e);
    active.mounted = false;
    return;
  }
  setTimeout(fixStickyHeaders, 50);
}

export function currentTab() { return active ? active.id : null; }

/* Sticky header/filters/th stacking — measured, not hardcoded */
export function fixStickyHeaders() {
  const view = $('view');
  if (!view || !active) return;
  const header = document.querySelector('.header');
  const tabs = $('mainTabs');
  const sub = $('subTabs');
  const headerH = header ? header.getBoundingClientRect().height : 0;
  const tabsH = tabs ? tabs.getBoundingClientRect().height : 0;
  if (tabs) tabs.style.top = headerH + 'px';
  const subH = sub && sub.style.display !== 'none' ? sub.getBoundingClientRect().height : 0;
  if (sub) sub.style.top = (headerH + tabsH) + 'px';
  let stickyTop = headerH + tabsH + subH;
  const stats = view.querySelector('.stats');
  if (stats) {
    Object.assign(stats.style, { position: 'sticky', top: stickyTop + 'px', zIndex: '98', background: '#f1f5f9' });
    stickyTop += stats.getBoundingClientRect().height;
  }
  const filters = view.querySelector('.filters');
  if (filters) {
    Object.assign(filters.style, { position: 'sticky', top: stickyTop + 'px', zIndex: '97', background: '#fff' });
    stickyTop += filters.getBoundingClientRect().height;
  }
  if (active.id === 'egcsCal') return;   // needs overflow-x scroll
  view.querySelectorAll('div').forEach(el => {
    const ov = getComputedStyle(el).overflowX;
    if (ov === 'auto' || ov === 'scroll') el.style.overflowX = 'visible';
  });
  view.querySelectorAll('th').forEach(th => {
    Object.assign(th.style, { position: 'sticky', top: stickyTop + 'px', zIndex: '96', background: '#f8fafc', boxShadow: '0 1px 0 #e2e8f0' });
  });
}
