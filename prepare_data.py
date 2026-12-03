#!/usr/bin/env python3
"""
GeoHealth Gujarat - data preparation
====================================
Turns the raw GIS layers into two small, web-ready GeoJSON files:

    data/districts.geojson   33 district polygons (WGS84) + joined facility / workforce
                             attributes + mapped-hospital count + area (km2)
    data/hospitals.geojson   1,490 hospital points + district assigned by SPATIAL JOIN
    data/district_crosswalk.csv   the documented name crosswalk (shapefile <-> CSV)
    data/qa_report.txt       the numbers you should check before publishing

Only needs Python 3.9+ and numpy (no GDAL / geopandas), so it runs anywhere.
The same workflow in QGIS / geopandas / ArcGIS Pro is described in GUIDE.md (Step 3).

Usage (from the project root):
    python scripts/prepare_data.py  <path to the unzipped gj_health_dashbaord folder>
"""
import csv, json, math, os, re, struct, sys
import numpy as np

SRC = sys.argv[1] if len(sys.argv) > 1 else "gj_health_dashbaord"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")
os.makedirs(OUT, exist_ok=True)
QA = []                                    # lines for qa_report.txt
def qa(msg):
    print(msg); QA.append(msg)

# ----------------------------------------------------------------------------
# 1. Minimal shapefile / DBF readers (pure Python, polygon + point-less use)
# ----------------------------------------------------------------------------
def read_dbf(path):
    b = open(path, "rb").read()
    n, hl, rl = struct.unpack("<xxxxIHH", b[:12])
    fields, pos = [], 32
    while b[pos] != 0x0D:
        fields.append((b[pos:pos+11].split(b"\0")[0].decode(), chr(b[pos+11]), b[pos+16], b[pos+17]))
        pos += 32
    rows = []
    for i in range(n):
        rec, o, r = b[hl+i*rl: hl+(i+1)*rl], 1, {}
        for name, t, ln, dc in fields:
            v = rec[o:o+ln].decode("utf-8", "replace").strip(); o += ln
            if t in "NF" and v:
                v = float(v) if (dc or "." in v) else int(v)
            r[name] = v
        rows.append(r)
    return rows

def read_polygons(path):
    """-> list (one per feature) of list of rings; each ring = Nx2 float array"""
    b = open(path, "rb").read()
    pos, feats = 100, []
    while pos < len(b):
        _, cl = struct.unpack(">ii", b[pos:pos+8]); c = b[pos+8:pos+8+cl*2]; pos += 8 + cl*2
        if struct.unpack("<i", c[:4])[0] == 0: feats.append([]); continue
        npart, npts = struct.unpack("<ii", c[36:44])
        parts = list(struct.unpack("<%di" % npart, c[44:44+4*npart])) + [npts]
        o = 44 + 4*npart
        pts = np.frombuffer(c[o:o+16*npts], dtype="<f8").reshape(-1, 2)
        feats.append([pts[parts[i]:parts[i+1]].copy() for i in range(npart)])
    return feats

# ----------------------------------------------------------------------------
# 2. Inverse Lambert Conformal Conic (the district SHP is in "LCC_WGS84", metres)
#    Parameters are copied from GJ_SHP.prj
# ----------------------------------------------------------------------------
A, F = 6378137.0, 1/298.257223563
E = math.sqrt(2*F - F*F)
def _m(p): return math.cos(p) / math.sqrt(1 - E*E*math.sin(p)**2)
def _t(p): return math.tan(math.pi/4 - p/2) / (((1 - E*math.sin(p)) / (1 + E*math.sin(p))) ** (E/2))
P1, P2, P0, L0 = (math.radians(v) for v in (12.472944, 35.172806, 24.0, 80.0))
FE, FN = 4000000.0, 4000000.0
N_ = (math.log(_m(P1)) - math.log(_m(P2))) / (math.log(_t(P1)) - math.log(_t(P2)))
F_ = _m(P1) / (N_ * _t(P1) ** N_)
RHO0 = A * F_ * _t(P0) ** N_

def lcc_to_lonlat(xy):
    x, y = xy[:, 0] - FE, xy[:, 1] - FN
    rho = np.sign(N_) * np.hypot(x, RHO0 - y)
    t = (rho / (A * F_)) ** (1 / N_)
    theta = np.arctan2(x, RHO0 - y)
    phi = np.pi/2 - 2*np.arctan(t)
    for _ in range(8):
        s = np.sin(phi)
        phi = np.pi/2 - 2*np.arctan(t * ((1 - E*s) / (1 + E*s)) ** (E/2))
    return np.column_stack([np.degrees(theta / N_ + L0), np.degrees(phi)])

# ----------------------------------------------------------------------------
# 3. Geometry helpers
# ----------------------------------------------------------------------------
def signed_area(r):                       # >0 counter-clockwise, <0 clockwise
    x, y = r[:, 0], r[:, 1]
    return 0.5 * np.sum(x[:-1]*y[1:] - x[1:]*y[:-1])

# equal-area (authalic) area in km2 from lon/lat on the WGS84 ellipsoid
def _q(phi):
    s = np.sin(phi)
    return (1 - E*E) * (s/(1 - E*E*s*s) - (1/(2*E)) * np.log((1 - E*s)/(1 + E*s)))
RQ = A * math.sqrt(float(_q(np.pi/2)) / 2)
def area_km2(ring):
    lam = np.radians(ring[:, 0]); y = RQ * _q(np.radians(ring[:, 1])) / 2; x = RQ * lam
    return 0.5 * np.sum(x[:-1]*y[1:] - x[1:]*y[:-1]) / 1e6      # signed

def points_in_ring(px, py, ring):         # vectorised even-odd ray casting
    x, y = ring[:, 0], ring[:, 1]
    inside = np.zeros(px.shape, bool)
    for i in range(len(ring) - 1):
        x1, y1, x2, y2 = x[i], y[i], x[i+1], y[i+1]
        if y1 == y2: continue
        cond = ((y1 > py) != (y2 > py))
        xint = x1 + (py - y1) * (x2 - x1) / (y2 - y1)
        inside ^= cond & (px < xint)
    return inside

def dp_simplify(pts, tol):                # Douglas-Peucker, iterative
    n = len(pts)
    if n <= 3: return pts
    keep = np.zeros(n, bool); keep[0] = keep[-1] = True
    stack = [(0, n-1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1: continue
        a, b, seg = pts[i], pts[j], pts[i+1:j]
        d = b - a; L = math.hypot(*d)
        dist = (np.hypot(*(seg - a).T) if L == 0 else np.abs(d[0]*(seg[:, 1]-a[1]) - d[1]*(seg[:, 0]-a[0])) / L)
        k = int(np.argmax(dist))
        if dist[k] > tol:
            keep[i+1+k] = True; stack += [(i, i+1+k), (i+1+k, j)]
    return pts[keep]

def simplify_ring(ring, tol):
    ring = ring[:-1]                       # open it
    m = len(ring) // 2
    far = int(np.argmax(np.hypot(*(ring - ring[0]).T)))   # split at the vertex farthest from start
    a = dp_simplify(ring[:far+1], tol); b = dp_simplify(np.vstack([ring[far:], ring[:1]]), tol)
    out = np.vstack([a[:-1], b])
    return np.vstack([out, out[:1]])

# ----------------------------------------------------------------------------
# 4. District names: documented crosswalk (normalised key + explicit aliases)
# ----------------------------------------------------------------------------
def key(s):
    return re.sub(r"[^a-z]", "", str(s).lower())
ALIAS = {   # spelling differences found during the audit  (variant -> canonical key)
    "ahmadabad": "ahmedabad", "arvalli": "aravalli", "dangs": "dang",
    "mahesana": "mehsana", "panchmahals": "panchmahal",
}
def canon(s):
    k = key(s); return ALIAS.get(k, k)

# ----------------------------------------------------------------------------
# 5. Load everything
# ----------------------------------------------------------------------------
dist_dir = os.path.join(SRC, "gujarat")
attrs = read_dbf(os.path.join(dist_dir, "GJ_SHP.dbf"))
polys = read_polygons(os.path.join(dist_dir, "GJ_SHP.shp"))
assert len(attrs) == len(polys) == 33, "expected 33 district polygons"
state = [r for f in read_polygons(os.path.join(dist_dir, "gujarat.shp")) for r in f]   # already WGS84

def read_csv(name):
    with open(os.path.join(SRC, name), encoding="utf-8-sig", newline="") as fh:
        return list(csv.DictReader(fh))
fac = {canon(r["District"]): r for r in read_csv("Gujarat_District_Health_Facilities_CAG_Appendix_1_2.csv")}
wf = {canon(r["District"]): r for r in read_csv("Gujarat_District_Health_Workforce_Shortfall.csv")}
hosp = json.load(open(os.path.join(SRC, "Gujarat_Hospital_Locations.geojson"), encoding="utf-8"))["features"]

qa(f"District polygons: {len(attrs)} | facility rows: {len(fac)} | workforce rows: {len(wf)} | hospital points: {len(hosp)}")

# ----------------------------------------------------------------------------
# 6. Reproject districts, build full-resolution rings + areas
# ----------------------------------------------------------------------------
districts = []
for a, rings in zip(attrs, polys):
    rr = [lcc_to_lonlat(r) for r in rings]
    outers = [r for r in rr if signed_area(r) < 0]          # shapefile: outer = clockwise
    holes = [r for r in rr if signed_area(r) >= 0]
    k = canon(a["DISTRICT"])
    assert k in fac and k in wf, f"no CSV match for {a['DISTRICT']}"
    districts.append(dict(attr=a, key=k, outers=outers, holes=holes,
                          area=sum(abs(area_km2(r)) for r in outers) - sum(abs(area_km2(r)) for r in holes)))
assert set(d["key"] for d in districts) == set(fac) == set(wf), "join keys are not 1:1"
qa("Crosswalk: all 33 shapefile names matched exactly one facility row and one workforce row.")
allx = np.vstack([r for d in districts for r in d["outers"]])
qa(f"Reprojected extent (lon/lat): {allx[:,0].min():.3f},{allx[:,1].min():.3f} -> {allx[:,0].max():.3f},{allx[:,1].max():.3f}"
   f"   (state outline: 68.133,20.121 -> 74.478,24.727)")
qa(f"Total district area: {sum(d['area'] for d in districts):,.0f} km2 (equal-area calculation on WGS84)")

# ----------------------------------------------------------------------------
# 7. Spatial join: point -> district (full-resolution polygons)
# ----------------------------------------------------------------------------
px = np.array([f["geometry"]["coordinates"][0] for f in hosp]); py = np.array([f["geometry"]["coordinates"][1] for f in hosp])
assigned = np.full(len(hosp), -1)
for i, d in enumerate(districts):
    hit = np.zeros(len(hosp), bool)
    for r in d["outers"]:
        bb = (px >= r[:, 0].min()) & (px <= r[:, 0].max()) & (py >= r[:, 1].min()) & (py <= r[:, 1].max())
        idx = np.where(bb & (assigned < 0))[0]
        if len(idx): hit[idx[points_in_ring(px[idx], py[idx], r)]] = True
    for r in d["holes"]:
        idx = np.where(hit)[0]
        if len(idx): hit[idx[points_in_ring(px[idx], py[idx], r)]] = False
    assigned[hit & (assigned < 0)] = i
unmatched = np.where(assigned < 0)[0]
qa(f"Spatial join: {len(hosp) - len(unmatched)} of {len(hosp)} points fall inside a district polygon; {len(unmatched)} do not.")

# unmatched points that sit within ~2 km of a polygon edge (coastline / boundary rounding) -> nearest district, flagged
method = np.array(["within"] * len(hosp), dtype=object)
def nearest(i):
    best, bd = -1, 1e9
    for j, d in enumerate(districts):
        for r in d["outers"]:
            dd = np.min(np.hypot((r[:, 0]-px[i])*math.cos(math.radians(py[i])), r[:, 1]-py[i])) * 111.2
            if dd < bd: bd, best = dd, j
    return best, bd
for i in unmatched:
    j, dkm = nearest(i)
    if dkm <= 2.0: assigned[i] = j; method[i] = f"nearest({dkm:.1f}km)"
still = np.where(assigned < 0)[0]
qa(f"  {len(unmatched) - len(still)} boundary/coast points snapped to the nearest district (<=2 km, flagged in 'join_method'); "
   f"{len(still)} left unassigned (district = null).")
for i in still:
    j, dkm = nearest(i); qa(f"    unassigned: {hosp[i]['properties']['Hospital_Name'][:50]} ({py[i]:.4f},{px[i]:.4f}) nearest={districts[j]['attr']['DISTRICT']} {dkm:.1f} km")

# state-outline check (does a point fall in Gujarat at all?)
instate = np.zeros(len(hosp), bool)
for r in state:
    if signed_area(r) < 0: instate |= points_in_ring(px, py, r)
qa(f"Points inside the Gujarat state outline: {int(instate.sum())} of {len(hosp)}")

# compare with the directory's own District text
mism = 0
for i, f in enumerate(hosp):
    if assigned[i] >= 0 and canon(f["properties"]["District"]) != districts[assigned[i]]["key"]: mism += 1
qa(f"Directory 'District' text disagrees with the spatial join for {mism} points (spatial join is used on the map).")
dup = len(hosp) - len({(round(a, 6), round(b, 6)) for a, b in zip(px, py)})
qa(f"Duplicate coordinates: {dup} points share an identical lat/lon with another point (likely pincode/locality geocoding) -> map uses clustering.")
counts = np.bincount(assigned[assigned >= 0], minlength=33)
qa("Mapped hospital points per district: " + ", ".join(f"{districts[i]['attr']['DISTRICT'].title()}={counts[i]}" for i in np.argsort(-counts) if counts[i]))
qa(f"Districts with zero mapped points: {int((counts == 0).sum())}  -> these mean 'no records in the supplied directory', NOT 'no hospitals'.")

# ----------------------------------------------------------------------------
# 8. Build districts.geojson
# ----------------------------------------------------------------------------
def num(v):
    return None if v in ("", None) else int(float(v))
FAC = ["DH", "SDH", "CHC", "PHC", "UPHC", "UCHC", "SC", "Total_Reported_Facilities"]
WF = ["Doctors", "Nurses", "Paramedics"]
TOL = 0.0015      # degrees (~165 m) simplification tolerance
features, cw = [], []
for i, d in enumerate(districts):
    a, k = d["attr"], d["key"]
    p = dict(name=fac[k]["District"], name_shp=a["DISTRICT"].title(), lgd_code=a["Dist_LGD"], area_km2=round(d["area"], 1),
             hosp_points=int(counts[i]))
    for c in FAC: p[c.replace("Total_Reported_Facilities", "TOTAL")] = num(fac[k][c])
    for w in WF:
        for s, col in (("sanctioned", "Sanctioned"), ("in_position", "In_Position"), ("shortfall", "Shortfall")):
            p[f"{w[:3].lower()}_{s}"] = num(wf[k][f"{w}_{col}"])
        sanc, sf = p[f"{w[:3].lower()}_sanctioned"], p[f"{w[:3].lower()}_shortfall"]
        p[f"{w[:3].lower()}_short_pct"] = None if not sanc else round(100 * sf / sanc, 1)     # recomputed, 1 decimal
    # label point = centroid of the largest part
    big = max(d["outers"], key=lambda r: abs(signed_area(r)))
    ar = signed_area(big); x, y = big[:, 0], big[:, 1]; cr = x[:-1]*y[1:] - x[1:]*y[:-1]
    p["lon"], p["lat"] = round(float(np.sum((x[:-1]+x[1:])*cr)/(6*ar)), 4), round(float(np.sum((y[:-1]+y[1:])*cr)/(6*ar)), 4)
    polys_out = []
    for r in d["outers"]:
        if abs(area_km2(r)) < 0.5: continue                       # drop slivers < 0.5 km2
        s = simplify_ring(r, TOL)
        if len(s) < 4: continue
        if signed_area(s) < 0: s = s[::-1]                        # GeoJSON: outer ring counter-clockwise
        rings_ = [np.round(s, 4).tolist()]
        for h in d["holes"]:
            if points_in_ring(h[:1, 0], h[:1, 1], r)[0]:
                hs = simplify_ring(h, TOL); hs = hs if signed_area(hs) < 0 else hs[::-1]; rings_.append(np.round(hs, 4).tolist())
        polys_out.append(rings_)
    features.append({"type": "Feature", "properties": p, "geometry": {"type": "MultiPolygon", "coordinates": polys_out}})
    cw.append([a["DISTRICT"], a["Dist_LGD"], fac[k]["District"], wf[k]["District"]])
features.sort(key=lambda f: f["properties"]["name"])
json.dump({"type": "FeatureCollection", "name": "Gujarat_District_Health_Joined", "features": features},
          open(os.path.join(OUT, "districts.geojson"), "w"), separators=(",", ":"))
with open(os.path.join(OUT, "district_crosswalk.csv"), "w", newline="") as fh:
    w = csv.writer(fh); w.writerow(["shapefile_DISTRICT", "Dist_LGD", "facility_csv_District", "workforce_csv_District"]); w.writerows(sorted(cw))

# ----------------------------------------------------------------------------
# 9. Build hospitals.geojson  (0 / blank category -> null: unknown is not a category)
# ----------------------------------------------------------------------------
def clean(v): return None if v in (0, "0", "", None) else v
hf = []
for i, f in enumerate(hosp):
    q = f["properties"]
    hf.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [round(float(px[i]), 5), round(float(py[i]), 5)]},
               "properties": {"id": q["Sr_No"], "name": q["Hospital_Name"], "category": clean(q["Hospital_Category"]),
                              "type": clean(q["Hospital_Care_Type"]), "subdistrict": clean(q["Subdistrict"]), "pincode": clean(q["Pincode"]),
                              "district": districts[assigned[i]]["attr"]["DISTRICT"].title() if assigned[i] >= 0 else None,
                              "dist_csv": districts[assigned[i]]["key"] and fac[districts[assigned[i]]["key"]]["District"] if assigned[i] >= 0 else None,
                              "join_method": str(method[i])}})
json.dump({"type": "FeatureCollection", "name": "Gujarat_Hospital_Locations_1490", "features": hf},
          open(os.path.join(OUT, "hospitals.geojson"), "w"), separators=(",", ":"))

# ----------------------------------------------------------------------------
# 10. Statewide totals (these feed the KPI cards - check them against your sources)
# ----------------------------------------------------------------------------
tot = lambda k: sum(f["properties"][k] or 0 for f in features)
qa("Statewide totals: " + ", ".join(f"{k}={tot(k):,}" for k in ["DH", "SDH", "CHC", "PHC", "UPHC", "UCHC", "SC", "TOTAL", "doc_shortfall", "nur_shortfall", "par_shortfall"]))
sz = lambda f: os.path.getsize(os.path.join(OUT, f)) / 1024
qa(f"Output sizes: districts.geojson {sz('districts.geojson'):.0f} KB, hospitals.geojson {sz('hospitals.geojson'):.0f} KB")
open(os.path.join(OUT, "qa_report.txt"), "w").write("\n".join(QA) + "\n")
