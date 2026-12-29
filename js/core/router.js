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
  { key: 'home',    label: '종합',          subs: [{ id: 'home' }] },
  { key: 'work',    label: '업무',          subs: [{ id: 'work' }] },
  // 📊 현황 탭은 2026-12-21 삭제 — 운용현황·가동률은 공무팀 대시보드 하나로 (상태는 status_sync 자동)
  { key: 'equip',   label: 'EGCS·BWTS 이력', subs: [{ id: 'repairs' }] },
  { key: 'reports', label: '서비스 리포트', subs: [{ id: 'reports' }] },
  { key: 'logs',    label: '로그 분석',     subs: [{ id: 'bwtsLog', label: 'BWTS' },
                                                   { id: 'egcsLog', label: 'EGCS' },
                                                   { id: 'bsr', label: 'BSR' }] },
  { key: 'cal',     label: '검교정',        subs: [{ id: 'bwtsCal', label: 'BWTS' },
                                                   { id: 'egcsCal', label: 'EGCS' }] },
  { key: 'ships',   label: '선박관리',      subs: [{ id: 'ships' }] },
  { key: 'links',   label: '바로가기',      subs: [{ id: 'links' }] },
];
export const TABS = GROUPS.flatMap(g => g.subs.map(t => ({ ...t, group: g.key })));
const lastSub = {};          // group key → last opened sub id
const groupOf = id => GROUPS.find(g => g.subs.some(t => t.id === id));

const mods = {};            // id → module default export, or Error
let active = null;          // { id, mod, root, mounted }
let V = 'dev';
let rz = 0;
const USES_LATE = ['work', 'repairs', 'reports', 'bwtsLog'];   // 조치이력·리포트·폴더를 쓰는 탭

export function initRouter(version) {
  V = version || 'dev';
  const bar = $('mainTabs');
  bar.innerHTML = GROUPS.map(g =>
    `<div class="tab" data-group="${g.key}">${esc(g.label)}</div>`).join('');
  bar.querySelectorAll('.tab').forEach(el => {
    const g = GROUPS.find(x => x.key === el.dataset.group);
    el.onclick = () => switchTab(lastSub[g.key] || g.subs[0].id);
  });
  // Step 2 of loadData only matters to tabs that read those tables
  document.addEventListener('data:loaded', e => {
    const late = e.detail && e.detail.phase === 2 && !e.detail.error;
    if (!late || (active && USES_LATE.includes(active.id))) refresh();
  });
  window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(fixStickyHeaders, 120); });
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
  $('view').dataset.tab = id;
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
  if (active && active.id !== id) window.scrollTo(0, 0);
  active = { id, mod, root, mounted: false };
  if (params && mod.setParams) mod.setParams(params);
  refresh();
}

/* Cross-tab navigation, e.g. mail → repairs filtered by ship */
export function go(id, params) { return switchTab(id, params); }

export function refresh() {
  if (!active || !active.mod) return;
  const { mod, root } = active;
  if (!S.loaded || (active.id === 'reports' && !S.loadedAll)) {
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
  requestAnimationFrame(fixStickyHeaders);
}

export function currentTab() { return active ? active.id : null; }

/* Sticky stacking: measure the bars once, hand the offsets to CSS as variables.
   (Styling every th from JS made the browser re-layout per cell — 0.2s on 업무.) */
export function fixStickyHeaders() {
  const view = $('view');
  if (!view || !active) return;
  const h = el => (el && el.style.display !== 'none' ? el.offsetHeight : 0);
  const head = h(document.querySelector('.header')), tabs = h($('mainTabs')), sub = h($('subTabs'));
  const stats = h(view.querySelector('.stats')), filters = h(view.querySelector('.filters'));
  const top = head + tabs + sub;
  const css = document.documentElement.style;
  css.setProperty('--top-tabs', head + 'px');
  css.setProperty('--top-sub', head + tabs + 'px');
  css.setProperty('--top-stats', top + 'px');
  css.setProperty('--top-filters', top + stats + 'px');
  css.setProperty('--top-th', top + stats + filters + 'px');
}
