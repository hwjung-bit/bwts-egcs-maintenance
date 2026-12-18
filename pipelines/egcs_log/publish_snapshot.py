"""Publish the EGCS monthly LOG analysis to Supabase for the EGCS 로그 tab.

Input : out/egcs_summary.json (vessel x month stats from analyze.py)
        _draft_20261210/report.py FIND dict (per-vessel findings text, 2026-12-10; optional)
Output: watch_snapshot(date=<as-of>, system='EGCS_LOG', payload={ships, meta})
Grades use contracts/thresholds.json -> egcs_log (no literals here).

Env: SUPABASE_URL, SUPABASE_SERVICE_KEY.  --dry-run prints the grade table only.
"""
import argparse
import ast
import json
import sys
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
DRAFT = HERE / "_draft_20261210"
SUMMARY = HERE / "out" / "egcs_summary.json"
FIND_DATE = "2026-12-10"
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / "pipelines" / "bwts_log"))
sys.stdout.reconfigure(encoding="utf-8")

TH = json.loads((ROOT / "contracts" / "thresholds.json").read_text(encoding="utf-8"))["egcs_log"]
SYSTEM = "EGCS_LOG"


def load_findings():
    if not (DRAFT / "report.py").exists():
        return {}
    tree = ast.parse((DRAFT / "report.py").read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", "") == "FIND":
            return {k: {"level": v[0], "text": v[1], "date": FIND_DATE} for k, v in ast.literal_eval(node.value).items()}
    return {}


def grade_month(s):
    run = s.get("run") or 0
    if not run:
        return "미가동", []
    why, notes = [], []
    ex = s.get("r217v") or 0
    if ex >= TH["exceed_min_rows"]:
        why.append(f"유효 비율 {TH['ratio_global']} 초과 {ex}행")
    elif ex:
        notes.append(f"유효 비율 초과 {ex}행(순간 튐)")
    share = lambda k: (s.get(k) or 0) / run
    inval = [(k, lbl) for k, lbl in (("co2_low", "CO2 1% 미만"), ("so2_zero", "SO2 0 지시"),
                                     ("bad999", "-999")) if share(k) >= TH["invalid_share"]]
    mode_n, mode_v = (s.get("ratio_mode") or [0, 0])[:2]
    stuck = mode_v and mode_n / run >= TH["stuck_share"]
    for k, lbl in inval:
        notes.append(f"{lbl} {s[k]:,}/{run:,}행")
    if stuck:
        notes.append(f"비율 {mode_v} 고착 {mode_n:,}행")
    wms = []
    if (s.get("ph_max") or 0) >= TH["ph_bad_max"]:
        wms.append(f"pH 최대 {s['ph_max']}")
    if (s.get("turb_max") or 0) >= TH["turb_sat"]:
        wms.append(f"탁도 {s['turb_max']} 포화")
    eca = s.get("eca_r43v") or 0
    if eca >= TH["exceed_min_rows"]:
        why.append(f"ECA 모드 비율 {TH['ratio_eca']} 초과 {eca:,}행")
    elif eca:
        notes.append(f"ECA 모드 비율 초과 {eca}행(순간 튐)")
    nc = s.get("notcomp") or 0
    if nc:
        why.append(f"Not in Compliance {nc:,}행(시스템 판정)")
    if why:
        return "초과의심", why + notes + wms
    if inval or stuck:
        return "센서이상", notes + wms
    if wms:
        return "WMS의심", notes + wms
    if notes:
        return "정상", notes
    return "정상", []


def kde_month(k):
    fl = k.get("flags", {})
    run = sum(v for f, v in fl.items() if f.startswith("RUN"))
    nc = sum(v for f, v in fl.items() if "Not in Compliance" in f)
    neg = sum(k.get("neg999_by_col", {}).values())
    s = {"rows": k.get("rows"), "run": run, "first": k.get("first"), "last": k.get("last"),
         "notcomp": nc, "bad999": neg, "stop_days": k.get("stop_days")}
    reasons = []
    if nc:
        reasons.append(f"Not in Compliance {nc}회(탁도 15분 평균 초과)")
    if run and neg / max(k.get("rows") or 1, 1) >= TH["invalid_share"]:
        reasons.append(f"비율 -999 {neg:,}/{k.get('rows'):,}행")
    g = "초과의심" if nc else ("센서이상" if reasons else "정상")
    return (k.get("first") or "")[:7], s, g, reasons


def build():
    src = json.loads(SUMMARY.read_text(encoding="utf-8"))
    find = load_findings()
    ships = {}
    for code, v in src.items():
        if code.startswith("_"):
            continue
        months = {}
        if "months" in v and v["months"]:
            for m, s in v["months"].items():
                if int(m[:4]) < TH["min_year"]:
                    continue
                g, reasons = grade_month(s)
                months[m] = {"grade": g, "reasons": reasons, "stats": s}
        elif v.get("flags"):
            m, s, g, reasons = kde_month(v)
            months[m] = {"grade": g, "reasons": reasons, "stats": s}
        ships[code] = {"src": v.get("src"), "months": months, "finding": find.get(code)}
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
        print(c, " ".join(f"{m[5:]}:{x['grade']}" for m, x in sorted(v["months"].items())))
    if a.dry_run:
        return
    from publish_supabase import get_client
    get_client().table("watch_snapshot").upsert(
        {"date": p["meta"]["as_of"], "system": SYSTEM, "payload": p}).execute()
    print("upsert watch_snapshot", p["meta"]["as_of"], SYSTEM)


if __name__ == "__main__":
    main()
