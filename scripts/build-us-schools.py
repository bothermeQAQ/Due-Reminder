"""
Builds src/server/data/us-schools.json from the U.S. Department of Education's IPEDS data
(public domain): the institutional directory (HD2024.csv) and institutional characteristics
(IC2024.csv, for CALSYS, the academic calendar system). Download both from
https://nces.ed.gov/ipeds/datacenter/data/HD2024.zip and IC2024.zip, unzip, then run:

    python3 -I scripts/build-us-schools.py HD2024.csv IC2024.csv src/server/data/us-schools.json

Kept: active, degree-granting 2- and 4-year colleges in the 50 states and DC that offer at
least an associate's degree.
"""
import csv, json, sys, re, collections
hd_path, ic_path, out_path = sys.argv[1], sys.argv[2], sys.argv[3]
STATES = set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split())
CAL = {"1": "semester", "2": "quarter", "3": "trimester", "4": "4-1-4", "5": "other", "6": "varies", "7": "continuous"}
cal = {}
with open(ic_path, encoding="utf-8-sig", errors="replace") as f:
    for r in csv.DictReader(f):
        cal[r["UNITID"]] = CAL.get(r["CALSYS"].strip())
rows = []
with open(hd_path, encoding="utf-8-sig", errors="replace") as f:
    for r in csv.DictReader(f):
        if r["STABBR"] not in STATES: continue
        if r["DEGGRANT"] != "1" or r["CYACTIVE"] != "1" or r["CLOSEDAT"].strip() not in ("-2", ""): continue
        if r["ICLEVEL"] not in ("1", "2"): continue
        try:
            if int(r["HLOFFER"]) < 3: continue
        except ValueError: continue
        web = re.sub(r"^(https?://)?(www\d?\.)?", "", r["WEBADDR"].strip().lower()).split("/")[0]
        alias = re.sub(r"\s+", " ", r["IALIAS"].strip())
        if len(alias) > 140: alias = alias[:140].rsplit(" ", 1)[0]
        rows.append({"id": int(r["UNITID"]), "name": r["INSTNM"].strip(), "alias": alias or None, "city": r["CITY"].strip(), "state": r["STABBR"], "web": web or None, "cal": cal.get(r["UNITID"]), "level": 4 if r["ICLEVEL"] == "1" else 2, "size": max(0, int(r["INSTSIZE"] or 0))})
rows.sort(key=lambda x: x["name"].lower())
json.dump(rows, open(out_path, "w"), ensure_ascii=False, separators=(",", ":"))
print(len(rows), "schools")
print(collections.Counter(r["cal"] for r in rows).most_common())
