// Newest watch_snapshot of one system (staff-only table, sql/041).
// Home screen data = SHIP_WORKS / LONG_TASKS / FAULT_LEDGER, published on the
// office PC every day at 07:30 and 09:00. Returns the payload's rows.
import { sb } from '../core/supabase.js';

export async function snapshotRows(system) {
  const { data, error } = await sb.from('watch_snapshot').select('date,payload')
    .eq('system', system).order('date', { ascending: false }).limit(1);
  if (error) throw new Error(`${system} 조회 실패: ${error.message}`);
  if (!data.length) throw new Error(`${system} 자료 없음`);
  return data[0].payload.rows;
}
