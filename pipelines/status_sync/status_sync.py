"""Keep the 관리대장 「현황」 status (ships.*_status / *_memo) in step with open repairs.

The 공무팀 dashboard 운용현황 tiles colour ships from these fields, which used to be
hand-kept and went stale (2026-12-18). Weekdays 07:15 (before the 07:30 export):
  1. Python gathers ships' current status/memo + open BWTS/EGCS repairs (+ recent actions)
  2. claude -p (no tools, JSON schema) decides per ship/system: 정상 or 운용가능 + one-line memo
  3. Python writes changed fields to ships and logs each change in status_history
사용불가 is never set here: it comes only from the 고장기록.xlsx the user keeps.

Usage:
  python status_sync.py            # judge + apply
  python status_sync.py --dry      # judge, print changes only
  python status_sync.py --apply-file changes.json   # apply a prepared change list
Env: SUPABASE_URL / SUPABASE_SERVICE_KEY.
"""
import argparse
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "out"
SYSTEMS = ["bwts", "egcs_wms", "egcs_cems", "egcs_body", "egcs_etc"]
AUTHOR = "Claude 자동(현황 동기화)"
sys.stdout.reconfigure(encoding="utf-8")

PROMPT = """고려에스엠 환경기술파트 BWTS·EGCS 「현황」 상태를 열린 수리 업무에 맞춰 갱신한다.

## 규칙
- 칸 = 선박 × 시스템: bwts, egcs_wms(WMS), egcs_cems(CEMS), egcs_body(BODY·스크러버 본체·퀜칭·MIST ELIMINATOR·다공판), egcs_etc(그 외: 제어반·HMI·밸브·펌프·알람).
- 운용가능 = 장비 결함·이상이 있고 아직 수리가 끝나지 않았지만 장비는 운전 중.
- 정상 = 그 칸에 열린 결함 업무가 없음. 예전 메모의 문제가 이미 조치됐거나 업무가 모두 닫혔으면 정상으로 돌린다.
- 정산·인보이스·견적 비교만 남은 건, 문서·지침 작성, 검교정 일정, 전선박 공통 조사는 결함이 아니다 → 상태에 반영하지 않는다.
- 수리 작업이 끝나고 정산만 남았으면 정상.
- 장비가 없는 칸(maker 빈칸)은 건드리지 않는다.
- memo = 한 줄 40자 안팎: "현상 — 현재 진행(업체·다음 단계)". 정상이면 "" (단 참고할 최근 조치가 있으면 짧게 둬도 됨).
- 바뀌는 칸만 changes 에 넣는다 (status 와 memo 둘 다 지금과 같으면 빼기). 확실하지 않으면 지금 값 유지.
- why = 근거 업무 id 또는 한 줄 이유.

## 현재 현황 (ships)
{ships}

## 열린 BWTS·EGCS 업무 (repairs, 최근 조치 포함)
{tasks}
"""

SCHEMA = {
    "type": "object",
    "properties": {"changes": {"type": "array", "items": {
        "type": "object",
        "properties": {"code": {"type": "string"}, "system": {"type": "string", "enum": SYSTEMS},
                       "status": {"type": "string", "enum": ["정상", "운용가능"]},
                       "memo": {"type": "string"}, "why": {"type": "string"}},
        "required": ["code", "system", "status", "memo", "why"]}}},
    "required": ["changes"],
}


def client():
    from supabase import create_client
    return create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_KEY"])


def gather(sb):
    cols = "code,bwts_maker,egcs_maker,wms,cems," + ",".join(
        f"{s}_status,{s}_memo" for s in SYSTEMS)
    ships = [s for s in sb.table("ships").select(cols + ",hidden").execute().data
             if not s.get("hidden") and (s.get("bwts_maker") or s.get("egcs_maker"))]
    tasks = (sb.table("repairs").select("id,ship_code,system,title,status,progress,last_action,date")
             .neq("status", "완료").in_("system", ["BWTS", "EGCS"]).execute().data)
    tasks = [t for t in tasks if t.get("ship_code")]
    acts = sb.table("work_actions").select("task_id,date,note") \
        .in_("task_id", [t["id"] for t in tasks]).execute().data if tasks else []
    for t in tasks:
        t["actions"] = [f"{a['date']} {(a['note'] or '')[:160]}" for a in
                        sorted((a for a in acts if a["task_id"] == t["id"]), key=lambda a: a["date"] or "")][-3:]
        t["last_action"] = (t.get("last_action") or "")[:200]
    for s in ships:
        s.pop("hidden", None)
    return ships, tasks


def judge(ships, tasks):
    prompt = PROMPT.format(ships=json.dumps(ships, ensure_ascii=False),
                           tasks=json.dumps(tasks, ensure_ascii=False))
    env = {k: v for k, v in os.environ.items() if not k.startswith("CLAUDE")}
    r = subprocess.run(["claude", "-p", "--model", "sonnet", "--output-format", "json",
                        "--json-schema", json.dumps(SCHEMA), "--max-turns", "3"],
                       input=prompt, capture_output=True, text=True, encoding="utf-8",
                       env=env, timeout=600)
    out = json.loads(r.stdout)
    res = out.get("structured_output") or json.loads(out.get("result") or "{}")
    return res.get("changes", []), out.get("total_cost_usd")


def apply(sb, ships, changes, dry):
    cur = {s["code"]: s for s in ships}
    done = []
    for c in changes:
        s = cur.get(c["code"])
        if not s:
            continue
        maker = s.get("bwts_maker") if c["system"] == "bwts" else s.get("egcs_maker")
        if not maker:
            continue
        old = (s.get(f"{c['system']}_status") or "정상", s.get(f"{c['system']}_memo") or "")
        new = (c["status"], c["memo"].strip())
        if old == new:
            continue
        done.append({**c, "old_status": old[0], "old_memo": old[1]})
        if dry:
            continue
        now = datetime.now(timezone.utc).isoformat()
        sb.table("ships").update({f"{c['system']}_status": new[0], f"{c['system']}_memo": new[1],
                                  "updated_at": now}).eq("code", c["code"]).execute()
        sb.table("status_history").insert({"ship_code": c["code"], "system": c["system"],
                                           "status": new[0], "memo": new[1],
                                           "changed_by": AUTHOR, "updated_at": now}).execute()
    return done


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry", action="store_true")
    ap.add_argument("--apply-file")
    a = ap.parse_args()
    sb = client()
    ships, tasks = gather(sb)
    cost = None
    if a.apply_file:
        changes = json.loads(Path(a.apply_file).read_text(encoding="utf-8"))
    else:
        changes, cost = judge(ships, tasks)
    done = apply(sb, ships, changes, a.dry)
    OUT.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M")
    (OUT / f"sync_{stamp}{'_dry' if a.dry else ''}.json").write_text(
        json.dumps({"cost": cost, "changes": done}, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{'DRY ' if a.dry else ''}{len(done)} changes, cost {cost}")
    for d in done:
        print(f"  {d['code']} {d['system']}: {d['old_status']} → {d['status']} | {d['memo']} ({d['why'][:60]})")


if __name__ == "__main__":
    main()
