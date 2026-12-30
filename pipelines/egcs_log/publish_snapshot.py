"""Publish the EGCS monthly LOG analysis to Supabase for the EGCS 로그 tab.

Input : out/egcs_summary.json (vessel x month stats from analyze.py)
Output: watch_snapshot(date=<as-of>, system='EGCS_LOG', payload={ships, meta})
Grades come from grading.py (limits: contracts/thresholds.json -> egcs_log).

Env: SUPABASE_URL, SUPABASE_SERVICE_KEY.  --dry-run prints the grade table only.
"""
import argparse
import json
import sys
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
SUMMARY = HERE / "out" / "egcs_summary.json"
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / "pipelines" / "bwts_log"))
sys.stdout.reconfigure(encoding="utf-8")

from grading import TH, grade_month  # noqa: E402
SYSTEM = "EGCS_LOG"


def build():
    src = json.loads(SUMMARY.read_text(encoding="utf-8"))
    ships = {}
    for code, v in src.items():
        if code.startswith("_"):
            continue
        months = {}
        for m, x in (v.get("months") or {}).items():
            if int(m[:4]) >= TH["min_year"]:
                months[m] = {**grade_month(x), "stats": x}
        ships[code] = {"src": v.get("src"), "months": months}
    as_of = date.today().isoformat()
    prev = f"{as_of[:4]}-{int(as_of[5:7]) - 1:02d}" if as_of[5:7] != "01" else f"{int(as_of[:4]) - 1}-12"
    missing = sorted(c for c, v in ships.items() if prev not in v["months"])
    return {"ships": ships,
            "meta": {"as_of": as_of, "source": "pipelines/egcs_log/analyze.py (G드라이브 025 SCRUBBER 04 로그 2026 전체)",
                     "missing_month": prev, "missing": missing}}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    p = build()
    for c, v in p["ships"].items():
        for m, x in sorted(v["months"].items()):
            print(c, m, x["grade"], "|", *(x[k]["g"] for k in ("cems", "ph", "pah", "turb")), "|", " / ".join(x["reasons"]))
    if a.dry_run:
        return
    from publish_supabase import get_client
    get_client().table("watch_snapshot").upsert(
        {"date": p["meta"]["as_of"], "system": SYSTEM, "payload": p}).execute()
    print("upsert watch_snapshot", p["meta"]["as_of"], SYSTEM)


if __name__ == "__main__":
    main()
