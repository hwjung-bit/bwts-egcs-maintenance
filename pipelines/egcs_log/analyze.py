"""EGCS LOG yearly analysis: every 2026 log file on the G drive -> vessel x month stats.

Formats
  - KDB/KSL     : SA*.csv (Panasia CSV)
  - KLB/KDH     : *_DataLog_YYYY-MM-DD.csv (new-build daily CSV; the twin PDF is skipped)
  - KDE         : ExportFiles.zip -> Kongsberg "Form 1" PDF (flags only)
  - other ships : emission-report PDFs (ScrubberReport_*, [XXX] EGCS LOG DATA (...))
Output: out/egcs_summary.json (gitignored; the repo is public).  publish_snapshot.py grades it.
Run   : python pipelines/egcs_log/analyze.py
"""
import csv
import io
import json
import re
import sys
import zipfile
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime
from pathlib import Path

from grading import month_stats

sys.stdout.reconfigure(encoding="utf-8")
R = Path(r"G:\공유 드라이브\고려에스엠 0033 공무팀 환경기술파트\025  SCRUBBER 업무\04  스크러버 로그 데이터")
OUT = Path(__file__).resolve().parent / "out"
YEAR = "2026"
COLS = ["ME", "GE1", "GE2", "GE3", "GE4", "SO2", "CO2", "RATIO", "SWP", "FLOW", "INP", "OUTP",
        "DP", "INT", "OUTT", "PH", "PAH", "TURB"]
TS = re.compile(r"(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})")
NUM = re.compile(r"-?\d+\.\d+|-?\d+")
DT = re.compile(r"(\d{4})[/-](\d{1,2})[/-](\d{1,2}) (\d{1,2}):(\d{2}):(\d{2})")
PANASIA_CSV = ("KDB", "KSL")
DATALOG_CSV = ("KLB", "KDH")


def files(code, pattern):
    return sorted(p for p in (R / code).rglob(pattern)
                  if p.is_file() and YEAR in str(p) and "_중복" not in str(p))


def pdf_text(data):
    from pypdf import PdfReader
    return "\n".join((pg.extract_text() or "") for pg in PdfReader(io.BytesIO(data)).pages)


def parse_emission(args):
    code, path = args
    try:
        txt = pdf_text(Path(path).read_bytes())
    except Exception as e:  # broken PDF: report and skip
        return code, path, [], str(e)
    parts = TS.split(txt)
    rows = []
    for i in range(1, len(parts) - 1, 2):
        chunk = parts[i + 1].split("Report")[0].split("Time Vessel")[0]
        q = [m.start() for m in re.finditer('"', chunk)]
        if len(q) < 2:
            continue
        nums = [float(x) for x in NUM.findall(chunk[q[1] + 1:])]
        r = {"t": parts[i], "_n": len(nums)}
        r.update(dict(zip(COLS, nums)))
        rows.append(r)
    return code, path, rows, ""


def parse_words(args):
    """KNB prints cells out of order, so rebuild rows from word positions."""
    import fitz
    code, path = args
    rows = []
    try:
        doc = fitz.open(stream=Path(path).read_bytes(), filetype="pdf")
    except Exception as e:  # broken PDF: report and skip
        return code, path, [], str(e)
    for page in doc:
        lines, y = [], -99
        for w in sorted(page.get_text("words"), key=lambda w: w[1] + w[3]):
            c = (w[1] + w[3]) / 2
            if c - y > 3:
                lines.append([])
                y = c
            lines[-1].append((w[0], w[4]))
        for ln in lines:
            t = [b for _, b in sorted(ln)]
            if len(t) < 2 or not TS.fullmatch(" ".join(t[:2])):
                continue
            v = []
            for b in reversed(t):
                if re.fullmatch(r"-?[\d,]+\.?\d*", b):
                    v.append(float(b.replace(",", "")))
                elif b.lower() == "invalid":
                    v.append(None)
                else:
                    break
            if len(v) == len(COLS):
                rows.append({"t": " ".join(t[:2]), "_n": len(v), **dict(zip(COLS, v[::-1]))})
    return code, path, rows, ""


def _num(d, *keys):
    for k in keys:
        if k in d:
            try:
                return float(d[k])
            except ValueError:
                return None
    return None


def _stamp(day, clock):
    y, m, d = map(int, re.split(r"[-/]", day))
    hh, mi, ss = (list(map(int, clock.split(":"))) + [0])[:3]
    return f"{y}-{m:02d}-{d:02d} {hh:02d}:{mi:02d}:{ss:02d}"


def read_panasia(path):
    rd = csv.reader(path.read_bytes().decode("utf-8", "replace").splitlines())
    hdr = [h.strip().replace(" ", "") for h in next(rd)]
    out = []
    for rec in rd:
        if len(rec) < len(hdr):
            continue
        d = {h: v.strip() for h, v in zip(hdr, rec)}
        dt = d["Date"]
        if re.match(r"\d{1,2}/\d{1,2}/\d{4}$", dt):
            m_, d_, y_ = dt.split("/")
            dt = f"{y_}-{int(m_):02d}-{int(d_):02d}"
        out.append({"t": _stamp(dt, d["Time"]),
                    "RATIO": _num(d, "CEMS001RI", "CEMS001RATIO"), "SO2": _num(d, "CEMS001SO2(ppm)"),
                    "CO2": _num(d, "CEMS001CO2(Vol%)"), "FLOW": _num(d, "FM001(m3/h)"),
                    "PH": _num(d, "WMS002PHI(pH)"), "PAH": _num(d, "WMS002PAHI(ug/l)"),
                    "TURB": _num(d, "WMS002TUI(NTU)"),
                    "ME": _num(d, "EC1ME002LOAD(%)", "EC1ME002(%)"), "INT": _num(d, "TT002('C)")})
    return out


def read_datalog(path):
    out = []
    for d in csv.DictReader(io.StringIO(path.read_bytes().decode("utf-8", "replace"))):
        m = DT.match((d.get("Time") or "").strip())
        if not m:
            continue
        y, mo, da, hh, mi, ss = map(int, m.groups())
        t = f"{y}-{mo:02d}-{da:02d} {hh:02d}:{mi:02d}:{ss:02d}"
        out.append({"t": t, "RATIO": _num(d, "CEMS1_Ratio"), "SO2": _num(d, "CEMS1_SO2"),
                    "CO2": _num(d, "CEMS1_CO2"), "FLOW": _num(d, "S_Water_Flow"),
                    "PH": _num(d, "PH_OVBD"), "PAH": _num(d, "Aggregated_PAH"),
                    "TURB": _num(d, "Turbidity_OUT"),
                    "ME": _num(d, "ME_Load"), "INT": _num(d, "ME_Gas_In_Temp"),
                    "NOTCOMP": (d.get("SCRUBBERSTATUS") or "").lower().startswith("not"),
                    "ECA": (d.get("EGCSMODE") or "").upper().startswith("ECA")})
    return out


def summarize(rows):
    by = defaultdict(list)
    for r in rows:
        by[r["t"][:7]].append(r)
    return {m: month_stats(rs) for m, rs in sorted(by.items())}


def kde_summary():
    from pypdf import PdfReader  # noqa: F401  (fail early if missing)
    line = re.compile(r"(\d{1,2}/\d{1,2}/\d{4})\s+(\d{1,2}:\d{2}:\d{2} [AP]M)\s+.*?[NS]\s+.*?[EW]\s+"
                      r"(In Compliance|Not in Compliance)\s+(GLOBAL|SECA)\s+(RUN|STOP)\s+([-\d. ]+)", re.S)
    zp = files("KDE", "ExportFiles.zip")
    if not zp:
        return None
    z = zipfile.ZipFile(io.BytesIO(zp[0].read_bytes()))
    f1 = [i for i in z.infolist() if "Form 1" in i.filename][0]
    rows = []
    for m in line.finditer(pdf_text(z.read(f1))):
        t = datetime.strptime(m.group(1) + " " + m.group(2), "%m/%d/%Y %I:%M:%S %p")
        rows.append({"t": t.strftime("%Y-%m-%d %H:%M:%S"), "comp": m.group(3), "area": m.group(4),
                     "run": m.group(5), "nums": [float(x) for x in NUM.findall(m.group(6))]})
    flags, bad = defaultdict(int), defaultdict(int)
    for r in rows:
        flags["|".join((r["run"], r["area"], r["comp"]))] += 1
        for j, v in enumerate(r["nums"]):
            if v <= -900:
                bad[str(j)] += 1
    recs = []
    for r in rows:
        n = [None if v <= -900 else v for v in r["nums"]] + [None] * 15
        recs.append({"t": r["t"], "FLOW": n[1] if r["run"] == "RUN" else 0, "PH": n[6],
                     "PAH": n[3], "TURB": n[5],  # turbidity = 15 min average of the in/out difference
                     "SO2": n[7], "CO2": n[8],
                     "RATIO": n[9], "ME": n[10], "NOTCOMP": r["comp"].startswith("Not"), "ECA": r["area"] == "SECA"})
    return {"src": "Kongsberg Form1", "rows": len(rows), "months": summarize(recs), "flags": dict(flags),
            "neg999_by_col": dict(bad),
            "stop_days": sorted({r["t"][:10] for r in rows if r["run"] == "STOP"})}


def csv_ship(code):
    reader, pat = (read_panasia, "SA*.csv") if code in PANASIA_CSV else (read_datalog, "*_DataLog_*.csv")
    fs = files(code, pat)
    seen = {r["t"]: r for p in fs for r in reader(p)}
    return code, {"src": "CSV", "files": len(fs), "months": summarize(list(seen.values()))}, len(seen)


def main():
    out, log = {}, {}
    skip = set(PANASIA_CSV + DATALOG_CSV + ("KDE",))
    ships = [d.name for d in R.iterdir() if d.is_dir() and d.name not in skip]
    jobs = [(c, str(p)) for c in ships for p in files(c, "*.pdf")]
    rows, nfiles = defaultdict(dict), defaultdict(int)
    with ProcessPoolExecutor(6) as ex:
        csvs = [ex.submit(csv_ship, c) for c in PANASIA_CSV + DATALOG_CSV]
        for code, path, rs, err in ex.map(parse_words, jobs):
            nfiles[code] += 1
            for r in rs:
                rows[code][r["t"]] = r
            log[Path(path).name] = err or len(rs)
            print(code, Path(path).name, err or len(rs), flush=True)
        for f in csvs:
            code, res, n = f.result()
            out[code] = res
            print(code, "csv files", res["files"], "rows", n, flush=True)
    for code, d in rows.items():
        out[code] = {"src": "PDF report", "files": nfiles[code],
                     "short_rows": sum(1 for r in d.values() if r["_n"] < 18),
                     "months": summarize(list(d.values()))}
    kde = kde_summary()
    if kde:
        out["KDE"] = kde
    out["_files"] = log
    OUT.mkdir(exist_ok=True)
    (OUT / "egcs_summary.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print("DONE", OUT / "egcs_summary.json")


if __name__ == "__main__":
    main()
