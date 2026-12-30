// EGCS LOG month → sentences → mails to the vessel and to each maker.
// Input = grading.py reasons (c[part].why) + that month's stats. Facts only: the
// cause is left to the vessel / maker. Wording of `why` is owned by grading.py.
import { shipByCode } from './ships.js';
import { requireTH } from './thresholds.js';
import { mailHead, vendorHead } from './mailPanel.js';
import { vesselMail, shipName } from '../tabs/bwtsLog.js';

const PARTS = [['cems', 'CEMS'], ['ph', 'PH'], ['pah', 'PAH'], ['turb', 'TURB']];
const UNIT = { ph: '', pah: ' µg/L', turb: ' NTU' };
const n = v => String(Math.round(v * 10) / 10 + 0);
const rng = d => `${n(d.p5)} ~ ${n(d.p95)}`;
const hrs = o => o && o.long_h >= 1 ? `, 최장 ${Math.round(o.long_h)}시간 연속` : '';

// [kind, pattern, sentence(ctx), vessel checks(ctx)]; ctx = {m: match, s: stats, th, name, unit, d}
const GAS_LINE = '샘플 프로브 필터 막힘, 샘플 라인 누설, 샘플 유량 확인';
const CAL = 'Zero, Span 교정 실시 후 결과 화면 사진 송부 (교정 가스 잔량 포함)';
const SENSOR = 'WMS 센서 세척 후 교정 실시, 교정 전후 값 회신';
const FIX = '고정값 센서의 전원, 통신과 WMS 샘플수 공급 상태 확인';   // the sensor names are added in egcsMails
const RULES = {
  cems: [
    ['co2_low', /^CO2 (\S+)% 미만 (\S+%)( \(가스 유입 불명\))?/, ({ m, s, th }) =>
      `스크러버 운전 중 CO2가 ${m[1]}% 미만으로 지시된 시간이 전체 운전의 ${m[2]}입니다 (월평균 ${n(s.co2.avg)}%, 정상 ${th.co2_valid} ~ ${th.co2_high}%).`
      + (m[3] ? `\n   이때 배기가스 입구 온도는 약 ${n(s.tin)}℃로 지시되었습니다.` : ''),
    ({ m }) => [...(m[3] ? ['CO2가 낮은 시간대의 배기가스 댐퍼 위치와 스크러버 실제 운전 여부 회신'] : []), GAS_LINE, CAL]],
    ['co2_hi', /^CO2 (\S+)% 초과 (\S+%)/, ({ m, s, th }) =>
      `스크러버 운전 중 CO2가 ${m[1]}%를 넘게 지시된 시간이 전체 운전의 ${m[2]}입니다 (월평균 ${n(s.co2.avg)}%, 정상 ${th.co2_valid} ~ ${th.co2_high}%).`, () => [CAL]],
    ['so2_off', /^정지 중 SO2/, ({ s, th }) => `스크러버 정지 중에는 SO2가 0 ppm 부근이어야 하나, `
      + (s.so2_off.end >= th.so2_off_warn ? `월 중간값 ${n(s.so2_off.med)} ppm, 월말 ${n(s.so2_off.end)} ppm으로 지시되었습니다.`
        : `월 중간값 ${n(s.so2_off.med)} ppm으로 지시되었습니다 (월말 ${n(s.so2_off.end)} ppm).`),
    () => ['스크러버 정지 상태에서 SO2 값 확인 후 Zero 교정 실시, 교정 후 0 ppm 부근 유지 여부 회신', '교정 전후 분석기 화면 사진 송부 (교정 가스 잔량 포함)']],
    ['inval', /^값 없음 (\S+%)/, ({ m }) => `CEMS 값이 기록되지 않은 구간이 전체 LOG의 ${m[1]}입니다.`,
      () => ['CEMS 전원, 통신 상태와 해당 기간 알람 이력 송부']],
    ['ratio', /^비율 (\S+) 초과 (\S+%)/, ({ m, s }) =>
      `SO2/CO2 비율이 기준 ${m[1]}을 넘은 시간이 운전 시간의 ${m[2]}입니다 (월평균 ${n(s.ratio.avg)}${hrs(s.ratio_over)}).`,
    () => ['비율 초과 시간대의 M/E 부하, 연료유 황 함유량, 세정수 유량과 펌프 운전 대수 회신', CAL]],
    ['eca', /^ECA 비율 (\S+) 초과 (\S+%)/, ({ m, s }) =>
      `ECA 운항 중 SO2/CO2 비율이 기준 ${m[1]}을 넘은 시간이 ECA 운전 시간의 ${m[2]}입니다${hrs(s.eca_over) ? ` (${hrs(s.eca_over).slice(2)})` : ''}.`,
    () => ['ECA 비율 초과 시간대의 M/E 부하, 연료유 황 함유량, 세정수 유량과 펌프 운전 대수 회신', CAL]],
    ['notcomp', /^장비 부적합 판정 (\S+%)/, ({ m }) => `EGCS가 부적합(Not Compliant)으로 표시한 시간이 운전 시간의 ${m[1]}입니다.`,
      () => ['부적합 표시 시간대의 EGCS 화면과 알람 이력 송부']],
  ],
  water: [
    ['swap', /뒤바뀜/, ({ s, th }) =>
      `PH는 ${rng(s.ph)}로 지시되어 정상 범위(${th.ph_out_min} ~ ${th.ph_out_max})를 벗어나고, PAH는 ${rng(s.pah)}로 PH 수준의 값이 지시되었습니다.`,
    () => ['WMS 판넬의 PH, PAH 값이 EGCS 화면에 같은 항목으로 표시되는지 확인']],
    ['fix', /^(\S+) 고정/, ({ m, name, unit }) => `${name}가 운전 시간 대부분 ${m[1]}${unit}로 고정 지시되었습니다.`,
      () => [FIX]],
    ['over', /^(\S+) 초과 (\S+%)( \(장비 부적합)?/, ({ m, name, unit, d }) =>
      `${name}가 기준 ${m[1]}${unit}를 넘은 시간이 운전 시간의 ${m[2]}입니다 (월평균 ${n(d.avg)}${unit}${m[3] ? ', 장비 부적합 표시' : ''}).`,
    () => ['초과 시점의 WMS 1(입구), WMS 2(출구) 값 회신', SENSOR]],
    ['neg', /^마이너스/, ({ name, unit, d }) => `${name}가 월평균 ${n(d.avg)}${unit}로 마이너스 값을 지시했습니다.`, () => [SENSOR]],
    ['sat', /^(\S+) 포화 (\S+%)/, ({ m, name, unit }) => `${name}가 최대값 ${m[1]}${unit}로 지시된 시간이 운전 시간의 ${m[2]}입니다.`,
      () => ['WMS 샘플수 공급 상태 확인', SENSOR]],
    ['bad', /^비정상 값 (\S+%)/, ({ m, name, d, th }) =>
      `${name}가 정상 범위(${th.ph_out_min} ~ ${th.ph_out_max})를 벗어난 시간이 운전 시간의 ${m[1]}입니다 (월평균 ${n(d.avg)}).`, () => [SENSOR]],
  ],
};
const rulesOf = k => RULES[k] || RULES.water;
const kindOf = (k, w) => (rulesOf(k).find(r => r[1].test(w)) || [w])[0];

/* consecutive months (this one included) with the same finding */
function streak(months, period, k, kind) {
  let c = 0, [y, m] = period.split('-').map(Number);
  for (;;) {
    const x = months[`${y}-${String(m).padStart(2, '0')}`];
    if (!x || !x[k] || !x[k].why.some(w => kindOf(k, w) === kind)) return c;
    c++; if (!--m) { m = 12; y--; }
  }
}

/* → [{part, name, kind, text, checks[]}] */
export function egcsFindings(period, months) {
  const c = months[period], s = c.stats || {}, th = requireTH('egcs_log'), out = [];
  for (const [k, name] of PARTS) for (const w of (c[k] || { why: [] }).why) {
    const r = rulesOf(k).find(x => x[1].test(w));
    if (!r) { out.push({ part: k, name, kind: w, text: `${name} ${w}`, checks: [] }); continue; }
    if (r[0] === 'swap' && out.some(x => x.kind === 'swap')) continue;   // PH and PAH share one sentence
    const ctx = { m: w.match(r[1]), s, th, name, unit: UNIT[k] || '', d: s[k] };
    const run = streak(months, period, k, r[0]);
    out.push({ part: k, name: r[0] === 'swap' ? 'PH, PAH' : name, kind: r[0], checks: r[3](ctx),
      text: r[2](ctx) + (run > 1 ? `\n   ${run}개월 연속 같은 현상입니다.` : '') });
  }
  return out;
}

const list = a => a.map((x, i) => `${i + 1}) ${x}`);
const facts = f => f.map((x, i) => `${i + 1}) ${x.kind === 'swap' || x.text.startsWith(x.name) ? '' : x.name + ' : '}${x.text}`);
const names = f => [...new Set(f.flatMap(x => x.name.split(', ')))].join(', ');

// maker in charge of a value, from the ship master (ships.cems / ships.wms)
function vendorKey(ship, part) {
  if (part === 'cems') {
    const c = ship.cems || '';
    return c.includes('파나시아') ? 'panasia' : c.includes('유니온') ? 'union' : c === 'ABB' ? 'hms' : c === 'SICK' ? 'globalecho' : '';
  }
  return ship.wms ? 'union' : ship.egcs_maker === '글로벌에코' ? 'globalecho' : '';
}

export function egcsMails(code, period, months, contacts) {
  const f = egcsFindings(period, months), ship = shipByCode(code) || {}, name = `${shipName(code)}호`;
  const mon = `${+period.slice(5)}월`, per = `${period.slice(0, 4)}년 ${mon}`;
  const checks = [...new Set(f.flatMap(x => x.checks))].map(x => x === FIX ? x.replace('고정값', names(f.filter(y => y.kind === 'fix'))) : x);
  const mails = [{ key: 'vessel', tab: '본선', to: vesselMail(code), cc: [],
    subject: `[KMTC SM ETP] ${name} EGCS ${names(f)} 지시값 점검 요청의 건 (${mon} LOG)`,
    body: [...mailHead(`${name} / 기관장님`), `${per} EGCS LOG 확인 결과, 하기 지시값의 확인이 필요하여 본선 점검을 요청드립니다.`, '',
      '■ 점검 요청 사항', ...list([`${f.some(x => x.part === 'cems') ? '분석기' : 'WMS'} 화면과 EGCS 화면의 ${names(f)} 값을 같은 시각에 촬영하여 송부`, ...checks]), '',
      '■ LOG 확인 내용', ...facts(f), '',
      '점검 결과를 회신 바라며, 본선 조치가 어려운 항목은 필요한 자재와 함께 알려 주시기 바랍니다.'].join('\n') }];
  const by = {};
  f.forEach(x => (by[vendorKey(ship, x.part)] ||= []).push(x));
  for (const [k, g] of Object.entries(by)) {
    const v = contacts.vendors[k] || { name: '' };
    mails.push({ key: 'vendor', tab: `${v.name || '업체'} (${names(g)})`, to: v.to || '', cc: v.cc || [],
      hint: '본선 점검 회신을 받은 뒤 발송 · LOG 파일은 직접 첨부',
      subject: `[KMTC SM ETP] ${name} EGCS ${names(g)} 지시값 이상 원인 검토 요청의 건`,
      body: [...vendorHead(v), `${name} ${per} EGCS LOG에서 하기 현상이 확인되어 검토 요청드립니다.`, '',
        '■ 요청 사항', ...list(['하기 현상의 원인 검토 결과 회신', '본선에서 조치할 수 있는 점검 순서 회신', '방선 점검 필요 여부와 필요 자재 회신']), '',
        '■ 현상', ...facts(g), '', '■ 첨부', `1) ${per} EGCS LOG`].join('\n') });
  }
  return mails;
}
