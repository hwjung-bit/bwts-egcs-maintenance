// EGCS 로그 분석 — placeholder until the nightly EGCS log pipeline writes to the DB.
// Plan (2026-12-14): G드라이브 수신 월간 LOG(CSV·메이커별 PDF) → 야간 claude -p 파싱 →
// 선박×월 CEMS·WMS 판정 → Supabase → 이 탭.

function mount(root) {
  root.innerHTML = `<div style="margin:24px;padding:18px 22px;background:#fff;border:1px solid #e2e8f0;
    border-radius:10px;font-size:13px;color:#334155;line-height:1.7">
    <b style="font-size:14px">EGCS 로그 분석 — 준비 중</b><br>
    본선 월간 EGCS LOG(CEMS·WMS)를 야간에 자동 분석해 선박×월 판정(정상·주의·이상·의심)으로 표시 예정.<br>
    <span style="color:#64748b">기준: 스크러버 가동 구간(해수 유량 100 m³/h 초과) · CEMS 무효(CO2 1% 미만, 비율 -999·고착) ·
    WMS 무효(pH·PAH·탁도 고정·포화)</span></div>`;
}

function refresh() {}

export default { id: 'egcsLog', mount, refresh };
