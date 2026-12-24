// 📎 자료 — 앱 밖 자료로 가는 바로가기. 데이터 로드 없음.
//
// IMO 통합본·BSR 대시보드는 Pages 리포 archive/ 에 정적으로 올린다
// (scripts/publish_static.py). 예전엔 GAS 업무관리대장이 드라이브 HTML 을
// ?doc= 로 렌더했는데, 그 앱을 은퇴시키면서 이 경로로 옮겼다.
import { $ } from '../core/dom.js';

const DRIVE = 'https://drive.google.com/';
// BWTS·EGCS 관리 자료 (G드라이브 0033 환경기술파트). xlsx 안 매뉴얼 쪽 링크(pages/*.pdf)는
// 상대경로라 드라이브 웹 미리보기에선 안 열림 — PC에서 G: 경로로 엑셀을 열면 열린다.
const BWTS_CARDS = [
  { icon: '🚨', title: 'BWTS 알람 대처표 (테크로스)', target: '_blank',
    url: DRIVE + 'file/d/1sqsbGUbIXo2HL2uaijwuhWOyeYzZAVOk/view',
    note: '알람코드별·상태별 조치, 정비 가이드, 2026 선박별 알람 발생. 매뉴얼 쪽 링크는 PC에서 G: 경로로 열어야 동작.' },
  { icon: '📂', title: '알람 대처표 폴더 (매뉴얼 쪽 PDF)', target: '_blank',
    url: DRIVE + 'drive/folders/1-WdBZkPJgmrlyv6YU-H60DfXfopJzAB4',
    note: 'G:\\공유 드라이브\\고려에스엠 0033 공무팀 환경기술파트\\011  BWTS\\BWTS 알람 대처표 (테크로스)' },
  { icon: '📁', title: '011 BWTS 폴더', target: '_blank',
    url: DRIVE + 'drive/folders/1DaGtfsm7ay4kclw8Pm9LSvAPNcqCH6Yt',
    note: '매뉴얼·로그 데이터·분기검토 보고서 등 BWTS 원본 자료.' },
];
const EGCS_CARDS = [
  { icon: '📁', title: '025 SCRUBBER 업무 폴더', target: '_blank',
    url: DRIVE + 'drive/folders/1i1uozcqTfuVtHAe8FykSendspRdiVSsF',
    note: 'EGCS(스크러버) 원본 자료. 대처표 등 정리 자료는 만들면 여기 추가.' },
];
const ART = 'https://claude.ai/artifact/';
// 실제 쓰는 것만 (2026-12-24 정리). 공무팀 런처(8777)는 꺼져 있어 뺌.
const SYS_CARDS = [
  { icon: '🏢', title: '공무팀 대시보드', url: 'https://dashboard.kmtcdash.com/', target: '_blank',
    note: '운용현황·가동률·로그·검교정 (🌿 환경파트 탭).' },
  { icon: '🛠', title: 'KINS', url: 'https://kins.ekmtc.com/SHORE/POR/PortalSA/frmMainSA.aspx', target: '_blank',
    note: '수리신청·견적요청·발주.' },
  { icon: '⚓', title: '입거 일정 (#dock)', url: 'https://kmtcsm-fleet.space/#dock', target: '_blank',
    note: '입거 시작·종료·조선소 1차 기준. 로그인 필요.' },
  { icon: '🗓', title: 'KMTC 선박 스케줄', url: 'https://hwjung-bit.github.io/kmtc-schedule/', target: '_blank',
    note: '기항·ETA/ETB/ETD 세부 일정.' },
  { icon: '🚢', title: '운항팀 Fleet Ops', url: 'http://172.17.212.97:3000', target: '_blank',
    note: 'HiNAS Leg별 사용률·절감률. 사내망 전용.' },
];
const ART_CARDS = [
  { icon: '✅', title: '업무 관제 — 지금 할 것', url: ART + 'E6iizGx6SmyoDB5ePFnJcY', target: '_blank',
    note: '메일 기준 진행 업무·회신 대기.' },
  { icon: '📅', title: '일정 다이어리', url: ART + '5Jd7ryuYRNC4UZDU9qzLxH', target: '_blank',
    note: '개인 일정 + 업무 기록 달력, ETP 런처.' },
  { icon: '📈', title: '자동화 주간 보고', url: ART + '5ZukdpUVdDoRb688A88KfL', target: '_blank',
    note: '자동화 작업 주간 결과.' },
  { icon: '📜', title: 'REG WATCH 규제 대장', url: ART + 'PNWn8A4FD1YV6eTbRTukEt', target: '_blank',
    note: '규제 개정 모니터링.' },
  { icon: '🧭', title: 'Hi-NAS 선박 이슈 대장', url: ART + 'XGig6zp8vBEiiap9teM742', target: '_blank',
    note: '선박별 HiNAS 이슈.' },
  { icon: '🧾', title: 'Hi-NAS 작업·정산·이력 관리', url: ART + 'PUE4Gd12ZWeVpJXChEAUZq', target: '_blank',
    note: '설치 작업·정산 이력.' },
  { icon: '🗂', title: '잡무 데스크', url: ART + 'K2bsWuo1GpFK1PWiyREqXb', target: '_blank',
    note: '자잘한 업무 처리.' },
];
const CARDS = [
  { icon: '📰', title: 'IMO 소식·국제해사동향 (통합)', url: 'archive/imo/', target: '_blank',
    note: 'KMC 주간호 전체 아카이브 — 검색·분류·관련도·월 필터. 코워크가 갱신하면 publish_static.py 로 반영.' },
  { icon: '⛽', title: 'BSR 대시보드 (최신)', url: 'archive/bsr/', target: '_blank',
    note: '본선 BUNKER SOUNDING 편차 분석. 매주 화 14:30 자동 빌드 → 이 페이지 갱신.' },
  { icon: '🛰', title: '자동화 관제센터', url: 'http://127.0.0.1:8770/', target: '_blank',
    note: '내 PC 전용 — 예약 작업 상태·실패 이력.' },
];

function mount(root) {
  root.innerHTML = '<div class="wrap" id="linksRoot"></div>';
}

function refresh() {
  const grid = cards => '<div class="links-grid">' + cards.map(c =>
    `<a class="link-card" href="${c.url}"${c.target ? ` target="${c.target}" rel="noopener"` : ''}>` +
    `<div class="lc-title">${c.icon} ${c.title}</div><div class="lc-note">${c.note}</div>` +
    `<div class="lc-url">${c.url}</div></a>`).join('') + '</div>';
  const head = t => `<h4 style="margin:14px 0 6px">${t}</h4>`;
  $('linksRoot').innerHTML = head('🧪 BWTS 관리') + grid(BWTS_CARDS) +
    head('🌫 EGCS 관리') + grid(EGCS_CARDS) +
    head('🏢 사내 시스템·일정') + grid(SYS_CARDS) +
    head('🤖 Claude 아티팩트 <span class="muted" style="font-weight:400;font-size:11px">내 claude.ai 로그인 시만 열림</span>') + grid(ART_CARDS) +
    head('📎 자료·기타') + grid(CARDS) +
    '<div class="muted" style="margin-top:10px;font-size:11px">archive/ 갱신: <code>python scripts/publish_static.py</code> (내 PC). BSR 은 스케줄러가 자동으로 부른다.</div>';
}

export default { id: 'links', mount, refresh };
