// Shared in-memory state. Every tab reads from S and never keeps its own copy
// of table data, so a reload refreshes all tabs at once.
import { sb } from './supabase.js';
import { toast } from './dom.js';

export const S = {
  USER: null,
  REPAIRS: [], BWTS_CAL: [], EGCS_CAL: [], SHIPS: [], DRIVE_FOLDERS: [],
  TASKS: [], ACTIONS: [],   // 📋 업무: repairs 전체 + work_actions (sql/027)
  SR: [],                   // 📑 서비스 리포트 (sql/035)
  loaded: false,      // first-screen tables are in
  loadedAll: false,   // 조치이력·리포트·폴더까지 모두
  loading: false,
};

export function isLoggedIn() {
  return !!(S.USER && S.USER.email !== 'guest');
}

/* Two steps. The first screen needs only tasks, calibrations and ships, so those
   load first and 'data:loaded' fires at once; 조치이력·서비스 리포트·Drive 폴더
   follow and fire it again with phase 2. A failed query keeps the previous
   value instead of wiping it with an empty array. */
export async function loadData() {
  if (!isLoggedIn()) { toast('로그인 필요'); return false; }
  if (S.loading) return false;
  S.loading = true;
  document.dispatchEvent(new CustomEvent('data:loading'));
  const failed = [];
  const take = (r, name, put) => { if (r.error) failed.push(name); else put(r.data || []); };
  const fire = (phase, extra) => document.dispatchEvent(new CustomEvent('data:loaded', { detail: { failed, phase, ...extra } }));
  try {
    const second = Promise.all([
      sb.from('work_actions').select('*').order('date', { ascending: false }),
      sb.from('service_reports').select('*').order('mail_at', { ascending: false }),
      sb.from('drive_folders').select('*'),
    ]);
    second.catch(() => {});   // reported below; avoids an unhandled rejection if step 1 throws
    const [t, c, s] = await Promise.all([
      sb.from('repairs').select('*').order('date', { ascending: false }),
      sb.from('calibrations').select('*'),
      sb.from('ships').select('*'),
    ]);
    // repairs 는 업무 테이블을 겸한다(sql/027). S.REPAIRS = 그중 BWTS/EGCS 건 (같은 객체를 공유)
    take(t, '업무', d => { S.TASKS = d; S.REPAIRS = d.filter(r => r.system === 'BWTS' || r.system === 'EGCS'); });
    take(c, '검교정', d => { S.BWTS_CAL = d.filter(r => r.system === 'BWTS'); S.EGCS_CAL = d.filter(r => r.system === 'EGCS'); });
    take(s, '선박', d => { S.SHIPS = d; });
    S.loaded = true;
    fire(1);
    const [wa, sr, df] = await second;
    take(wa, '조치이력', d => { S.ACTIONS = d; });
    take(sr, '서비스 리포트', d => { S.SR = d; });
    take(df, 'Drive 폴더', d => { S.DRIVE_FOLDERS = d; });
    S.loadedAll = true;
    fire(2);
    if (failed.length) toast('로드 실패: ' + failed.join(', '));
    return failed.length === 0;
  } catch (e) {
    toast('로드 실패: ' + e.message);
    S.loadedAll = true;
    fire(2, { failed: ['all'], error: e });
    return false;
  } finally {
    S.loading = false;
  }
}
