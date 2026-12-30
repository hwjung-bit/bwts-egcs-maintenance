// Shared skeleton of the 로그 분석 tabs (BWTS · EGCS): count strip, ship × month
// matrix and the "이 달 확인할 선박" list. Look = 종합 tab (css .panel/.card/.lm-*).
// Tone: ok | warn | bad | info | data | off. Only tones that need a look are filled.
import { esc } from '../core/dom.js';

export const MONTHS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));

/* items: [{key, label, n}] — click = filter, same strip as 업무·이력 탭 */
export function statCards(items, cur, fn) {
  return items.map(x => `<div class="card${cur === x.key ? ' active' : ''}" onclick="${fn}('${esc(x.key)}')">` +
    `<div class="num">${x.n}</div><div class="label">${esc(x.label)}</div></div>`).join('');
}

/* cell(code, period) → null | {tone, text, sub, extra(html), title, dim, on, click} */
export function matrixHtml({ year, ships, maker, cell }) {
  const head = '<tr><th class="lm-ship">선박</th>' + MONTHS.map(m => `<th>${+m}월</th>`).join('') + '</tr>';
  const body = ships.map(code => `<tr><td class="lm-ship"><b>${esc(code)}</b><small>${esc(maker(code) || '')}</small></td>` +
    MONTHS.map(m => {
      const c = cell(code, `${year}-${m}`);
      if (!c) return '<td class="lm-c"><i>·</i></td>';
      return `<td class="lm-c"><div class="lm-t ${c.tone}${c.on ? ' on' : ''}${c.dim ? ' dim' : ''}" onclick="${c.click}" title="${esc(c.title || '')}">` +
        `<b>${esc(c.text)}${c.extra || ''}</b>${c.sub ? `<small>${esc(c.sub)}</small>` : ''}</div></td>`;
    }).join('') + '</tr>').join('');
  return `<div class="lm-scroll"><table class="lm">` +
    `<thead>${head}</thead><tbody>${body}</tbody></table></div>`;
}

/* rows: [{code, tone, label, text, click}] */
export function todoHtml(title, sub, rows, empty) {
  return `<header><h3>${esc(title)}</h3><span class="muted">${esc(sub)}</span></header>` +
    (rows.length ? rows.map(r => `<div class="td-row" onclick="${r.click}"><b>${esc(r.code)}</b>` +
      `<span class="lm-tag ${r.tone}">${esc(r.label)}</span><span class="td-t" title="${esc(r.text)}">${esc(r.text)}</span></div>`).join('')
      : `<div class="muted pad">${esc(empty)}</div>`);
}
