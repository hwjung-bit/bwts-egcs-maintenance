"""Month statistics and grading shared by analyze.py / publish_snapshot.py.

A single max/min value never decides a grade.  Order of evidence: average and
median -> 5~95% range -> share of rows outside the limit -> longest continuous
run.  Short bursts (< spike_h) with a normal average are kept as "순간 튐" notes.
Row keys: t ME SO2 CO2 RATIO FLOW INT PH PAH TURB NOTCOMP ECA (water = scrubber outlet).
All limits come from contracts/thresholds.json -> egcs_log.
"""
import json
import statistics as st
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TH = json.loads((ROOT / "contracts" / "thresholds.json").read_text(encoding="utf-8"))["egcs_log"]
WATER = {"ph": "PH", "pah": "PAH", "turb": "TURB"}
LABEL = {"cems": "CEMS", "ph": "pH", "pah": "PAH", "turb": "탁도"}
RANK = {"이상": 3, "검토필요": 2, "정상": 1}


def dist(v):
    v = sorted(x for x in v if x is not None and x > -900)
    if not v:
        return None
    q = lambda p: v[min(len(v) - 1, int(p * len(v)))]
    return {k: round(x, 2) for k, x in dict(avg=st.fmean(v), med=q(.5), p5=q(.05), p95=q(.95),
                                            min=v[0], max=v[-1]).items()}


def bursts(ts, flags, dt_h):
    """Continuous flagged stretches (a gap over gap_h breaks one) -> count, short count, longest h."""
    out, start, prev = [], None, None
    for t, f in zip(ts, flags):
        if start is not None and (not f or (t - prev).total_seconds() / 3600 > TH["gap_h"]):
            out.append((prev - start).total_seconds() / 3600 + dt_h)
            start = None
        if f:
            start = start or t
            prev = t
    if start is not None:
        out.append((prev - start).total_seconds() / 3600 + dt_h)
    return {"n": len(out), "short": sum(h < TH["spike_h"] for h in out), "long_h": round(max(out, default=0), 2)}


def outside(rows, ts, dt_h, test):
    fl = [bool(test(r)) for r in rows]
    n = sum(fl)
    return {"rows": n, "share": round(n / len(rows), 4) if rows else 0, **bursts(ts, fl, dt_h)}


def month_stats(rs):
    rs = sorted(rs, key=lambda r: r["t"])
    ts = [datetime.fromisoformat(r["t"]) for r in rs]
    gaps = [(b - a).total_seconds() / 3600 for a, b in zip(ts, ts[1:])]
    dt = st.median(gaps) if gaps else 0
    g = lambda r, k, d=0: d if r.get(k) is None else r[k]
    idx = [i for i, r in enumerate(rs) if g(r, "FLOW") > TH["run_flow"] and g(r, "ME", 99) > TH["run_me"]]
    run, rt = [rs[i] for i in idx], [ts[i] for i in idx]
    s = {"rows": len(rs), "days": len({r["t"][:10] for r in rs}), "first": rs[0]["t"], "last": rs[-1]["t"],
         "run": len(run), "run_h": round(len(run) * dt, 1),
         "inval": round(sum(r.get("SO2") is None for r in rs) / len(rs), 3)}
    # the ratio only means something while CO2 is measured
    ok = [i for i, r in enumerate(rs) if g(r, "FLOW") > TH["run_flow"] and g(r, "CO2") >= TH["co2_valid"]]
    if ok:
        vr = [rs[i] for i in ok]
        s["ratio"] = dist([r.get("RATIO") for r in vr if g(r, "CO2") <= TH["co2_high"]])
        s["ratio_over"] = outside(vr, [ts[i] for i in ok], dt, lambda r: g(r, "RATIO") > TH["ratio_global"])
        eca = [i for i in ok if rs[i].get("ECA")]
        if eca:
            s["eca_over"] = outside([rs[i] for i in eca], [ts[i] for i in eca], dt,
                                    lambda r: g(r, "RATIO") > TH["ratio_eca"])
        gas = [r for r in vr if g(r, "CO2") <= TH["co2_high"]]
        if len(gas) * dt >= TH["min_run_h"]:
            s["so2_zero"] = round(sum(g(r, "SO2", 1) <= 0 for r in gas) / len(gas), 3)
    off = [r for r in rs if g(r, "FLOW", 999) < 50 and abs(g(r, "CO2", 9)) < .3 and r.get("SO2") is not None]
    if len(off) * dt >= 6:
        s["so2_off"] = round(st.median(r["SO2"] for r in off), 1)
    if run:
        s["so2"], s["co2"] = dist([r.get("SO2") for r in run]), dist([r.get("CO2") for r in run])
        s["co2_low"] = round(sum(g(r, "CO2", 99) < TH["co2_low"] for r in run) / len(run), 3)
        s["co2_hi"] = round(sum(g(r, "CO2") > TH["co2_high"] for r in run) / len(run), 3)
        tin = [r["INT"] for r in run if r.get("INT") is not None and g(r, "CO2", 99) < .5]
        if tin:
            s["tin"] = round(st.median(tin), 1)
        over = {"pah": lambda r: g(r, "PAH") > TH["pah_ref"], "turb": lambda r: g(r, "TURB") > TH["turb_ref"]}
        if "NOTCOMP" in rs[0]:
            # the unit's own verdict covers gas and water: charge water-caused rows to that water value
            nc = {k: outside(run, rt, dt, lambda r, f=f: r["NOTCOMP"] and f(r)) for k, f in over.items()}
            nc["cems"] = outside(run, rt, dt, lambda r: r["NOTCOMP"] and not any(f(r) for f in over.values()))
            s["notcomp"] = nc
        bad = {"ph": lambda r: r.get("PH") is not None and not TH["ph_out_min"] <= r["PH"] <= TH["ph_out_max"], **over}
        for key, col in WATER.items():
            d = dist([r.get(col) for r in run])
            if d:
                s[key] = d
                s[key + "_over"] = outside(run, rt, dt, bad[key])
                s[key + "_zero"] = round(sum(g(r, col, 1) <= 0 for r in run) / len(run), 3)
        if "turb" in s:
            s["turb_sat"] = round(sum(g(r, "TURB") >= TH["turb_sat"] - 1 for r in run) / len(run), 3)
    return s


def level(o, avg_over=False):
    """Judge an out-of-limit record by average, share and duration together."""
    if avg_over or o["share"] >= TH["share_bad"] or (o["long_h"] >= TH["long_h"] and o["share"] >= TH["share_long"]):
        return "이상"
    if o["rows"] >= TH["exceed_min_rows"] and (o["long_h"] >= TH["spike_h"] or o["share"] >= TH["share_warn"]):
        return "검토필요"
    return "정상"


def worst(items):
    return max((g for g, _ in items), key=RANK.get, default="정상")


pc = lambda x: f"{x * 100:.0f}%" if x >= .01 else f"{x * 100:.1f}%"


def grade_cems(s):
    a, notes = [], []
    add = lambda g, t: a.append((g, t))
    if s["inval"] >= TH["warn_share"]:
        add("이상" if s["inval"] >= TH["invalid_share"] else "검토필요", f"값 없음 {pc(s['inval'])}")
    o, d = s.get("ratio_over"), s.get("ratio")
    if o and o["rows"] and d:
        lv = level(o, d["avg"] > TH["ratio_global"])
        if lv == "정상":
            notes.append(f"비율 순간 튐 {o['n']}회 (평균 {d['avg']:.1f})")
        else:
            add(lv, f"비율 {TH['ratio_global']} 초과 {pc(o['share'])}")
    for k, lbl in (("eca_over", f"ECA 비율 {TH['ratio_eca']} 초과"), ("notcomp", "장비 부적합 판정")):
        o = s.get(k)
        o = o.get("cems") if o and k == "notcomp" else o
        if o and o["rows"]:
            lv = level(o)
            (notes.append(f"{lbl} 순간 {o['n']}회") if lv == "정상" else
             add(lv, f"{lbl} {pc(o['share'])}"))
    if s["run_h"] >= TH["min_run_h"]:
        lo, hi, med = s["co2_low"], s["co2_hi"], (s["co2"] or {}).get("med", 0)
        if hi >= TH["warn_share"]:
            add("이상" if hi >= TH["invalid_share"] else "검토필요", f"CO2 {TH['co2_high']}% 초과 {pc(hi)}")
        if lo >= TH["warn_share"]:
            cold = lo >= TH["invalid_share"] and s.get("tin") is not None and s["tin"] < 40
            add("이상" if lo >= TH["invalid_share"] and not cold else "검토필요",
                f"CO2 {TH['co2_low']}% 미만 {pc(lo)}" + (" (가스 유입 불명)" if cold else ""))
        elif med < TH["co2_valid"]:
            add("검토필요", f"CO2 낮음 (중앙 {med:.1f}%)")
    off = s.get("so2_off")
    if off is not None and off >= TH["so2_off_warn"]:
        add("이상" if off >= TH["so2_off_bad"] else "검토필요", f"정지 중 SO2 {off:.0f} ppm (정상 0 부근)")
    if (s.get("so2_zero") or 0) >= TH["invalid_share"]:
        add("검토필요", f"SO2 0 지시 {pc(s['so2_zero'])}")
    return worst(a), [t for _, t in sorted(a, key=lambda x: -RANK[x[0]])], notes


def grade_water(s, k):
    """Discharge water value k: ph / pah / turb."""
    a, notes = [], []
    lbl, d, o = LABEL[k], s[k], s[k + "_over"]
    if k == "ph":
        p = s.get("pah")
        swap = o["share"] >= TH["warn_share"] and p and 3 <= p["p5"] and p["p95"] <= 8
        if o["share"] >= TH["warn_share"]:
            a.append(("이상" if o["share"] >= TH["invalid_share"] else "검토필요",
                      "PAH와 값 뒤바뀜 의심" if swap else f"비정상 값 {pc(o['share'])}"))
    else:
        if k == "pah" and "ph" in s and s["ph_over"]["share"] >= TH["warn_share"] and 3 <= d["p5"] and d["p95"] <= 8:
            a.append(("이상" if s["ph_over"]["share"] >= TH["invalid_share"] else "검토필요", "pH와 값 뒤바뀜 의심"))
        nc = (s.get("notcomp") or {}).get(k)
        lim = TH[k + "_ref"]
        if k == "turb" and s["turb_sat"] >= TH["warn_share"]:
            a.append(("이상", f"{TH['turb_sat']} 포화 {pc(s['turb_sat'])}"))
        elif nc and level(nc) != "정상":
            a.append((level(nc), f"{lim} 초과 {pc(o['share'])} (장비 부적합 판정)"))
        elif o["share"] >= TH["share_warn"] or o["long_h"] >= TH["long_h"]:
            a.append(("검토필요", f"{lim} 초과 {pc(o['share'])}"))
        if s[k + "_zero"] >= TH["invalid_share"]:
            a.append(("검토필요", f"0 이하 {pc(s[k + '_zero'])}"))
    if d["p5"] == d["p95"] and s[k + "_zero"] < TH["invalid_share"]:
        a.append(("검토필요", f"{d['med']} 고정"))
    if o["rows"] and not a:
        notes.append(f"{lbl} 순간 튐 {o['n']}회 (평균 {d['avg']:.1f})")
    return worst(a), [t for _, t in sorted(a, key=lambda x: -RANK[x[0]])], notes


def grade_month(s):
    """-> {grade, cems, ph, pah, turb, reasons, notes}; a part is {g, why}."""
    g, why, notes = grade_cems(s)
    idle = s["run_h"] < TH["min_run_h"]
    out = {"cems": {"g": "미가동" if idle and g == "정상" else g, "why": why}}
    for k in WATER:
        if idle:
            out[k] = {"g": "미가동", "why": []}
        elif k not in s:
            out[k] = {"g": "자료없음", "why": []}
        else:
            wg, ww, wn = grade_water(s, k)
            out[k] = {"g": wg, "why": ww}
            notes += wn
    gs = [x["g"] for x in out.values() if x["g"] in RANK]
    reasons = [f"{LABEL[k]} {t}" for k, x in out.items() for t in x["why"]]
    return {**out, "grade": max(gs, key=RANK.get) if gs else "미가동", "reasons": reasons, "notes": notes}
