# GeoHealth Gujarat – build guide (Leaflet + Chart.js, no ArcGIS Online)

You will build a static web-GIS dashboard (HTML + CSS + JavaScript). It needs no server software and no account; you host it as plain files.

**Stack:** Leaflet (map) · leaflet.markercluster (grouped points) · leaflet.heat (concentration) · Chart.js (charts) · plain JS. A starter project that already implements everything below is in this folder – read the steps, then open the files and see each idea in code.

```
geohealth-gujarat/
├─ index.html            page skeleton (header, KPI row, grid, modals)
├─ css/style.css         layout + look
├─ js/app.js             all logic
├─ data/                 districts.geojson, hospitals.geojson, crosswalk, qa_report  (generated)
└─ scripts/prepare_data.py   raw layers -> web-ready data
```

---

## Step 1 – Understand what you have (data audit)

| Layer | What I found | What it means for the web app |
|---|---|---|
| `gujarat/GJ_SHP.shp` | 33 districts, **projected CRS (Lambert Conformal Conic, metres)**, names in CAPS (`AHMADABAD`, `ARVALLI`, `DANGS`, `MAHESANA`, `PANCH MAHALS`…) | Must be **reprojected to WGS84 lon/lat (EPSG:4326)** – web maps cannot read it as-is. Names differ from the CSVs → needs a crosswalk. |
| `gujarat/gujarat.shp` | One polygon: state outline, already WGS84 | Used only as a QA check (is a point inside Gujarat?). |
| `Gujarat_Hospital_Locations` (.shp/.geojson) | 1,490 points, WGS84. `Hospital_Category` is 0 for 1,397 rows, `Hospital_Care_Type` 0 for 1,400, `District` text uses other spellings. **767 points share identical coordinates.** 2 points lie in Rajasthan. | Treat 0 as *unknown*, not a category. Assign districts by spatial join. Cluster points. |
| Facility CSV | 33 rows: DH, SDH, CHC, PHC, UPHC, UCHC, SC (totals: PHC 1,477 · CHC 345 · SC 9,231 …) | Official-source counts – never mix with the 1,490 points. |
| Workforce CSV | Sanctioned / in position / shortfall for doctors, nurses, paramedics (shortfall: 2,419 / 1,422 / 1,840) | Counts aren’t rates → also offer “% of sanctioned”. |

Your numbers differ from the reference image (e.g. PHC 1,464) because the image is a mock-up; the dashboard computes every KPI from your data.

## Step 2 – Install the tools

* Python 3.9+ with `numpy` (for the data-prep script) – or QGIS (free) if you prefer clicking.
* A code editor (VS Code) + the **Live Server** extension, or just `python -m http.server`.
* A modern browser; open DevTools (F12) → Console while you work.

## Step 3 – Prepare the data (the GIS part)

Run, from the project folder:

```bash
python scripts/prepare_data.py  path/to/gj_health_dashbaord
```

What the script does – and what you would do by hand in QGIS/ArcGIS Pro:

1. **Reproject** districts to WGS84 (QGIS: *Reproject layer* → EPSG:4326; ArcGIS Pro: *Project*).
2. **Crosswalk names**: normalise (lower-case, letters only) + 5 explicit aliases (`ahmadabad→ahmedabad`, `arvalli→aravalli`, `dangs→dang`, `mahesana→mehsana`, `panchmahals→panchmahal`). Result is saved in `data/district_crosswalk.csv`; the script stops if any district fails to match exactly one row in each CSV.
3. **Join** facility + workforce attributes to polygons (1:1). Missing stays `null`, never 0. Shortfall % is recomputed as shortfall ÷ sanctioned.
4. **Spatial join** points → districts (point-in-polygon on the *full-resolution* polygons). Result: 1,488 inside, 2 outside Gujarat (flagged `district: null`).
5. **Area** in km² with an equal-area calculation (never from degrees) → used for density per 100 km².
6. **Simplify** polygons (≈165 m tolerance) and round coordinates → 321 KB instead of 7.8 MB. (QGIS: *Simplify*; best practice is topology-preserving simplification, e.g. mapshaper `-simplify`.)
7. **Clean attributes**: category/type `0` → `null`.
8. Write `qa_report.txt` – read it; it is your checklist (counts, mismatches, duplicates).

> geopandas equivalent (untested here): `gpd.read_file(shp).to_crs(4326)` → `merge` on the crosswalked key → `gpd.sjoin(points, districts, predicate="within")` → `.to_file("x.geojson", driver="GeoJSON")`.

## Step 4 – Build the page skeleton (`index.html`)

Mirror the reference as CSS-grid regions:

1. **Header** – title, nav buttons (Dashboard / Map Gallery / About / Export).
2. **KPI row** – five cards; values are empty `<b id="…">` filled by JS.
3. **Main grid** – left *Map Controls* · centre `<div id="map">` · right *District Profile* · bottom two `<canvas>` charts.
4. **Footer** with sources and caveats; two `<div class="modal">`s (gallery, about).
5. Load libraries with pinned `<script>` tags *before* `js/app.js`.

`<div id="map">` needs an explicit height (the grid gives it one) or Leaflet renders 0 px tall.

## Step 5 – Style it (`css/style.css`)

* CSS variables for the teal palette; `display:grid` with `grid-template-areas` for the layout: `"ctl map prof" / "ctl charts charts"`.
* `body{height:100vh}` + `min-height:0` on grid children so panels scroll *inside* instead of pushing the page.
* One `@media (max-width:1100px)` block stacks everything for tablets/phones.
* Gotcha I hit: `display:flex` on an element overrides the HTML `hidden` attribute – hence `[hidden]{display:none!important}`.

## Step 6 – Load data and keep one `state` object (`app.js`)

```js
const state = { view:'points', district:null, shortMode:'count', densType:'PHC',
                showPoints:false, showLabels:true, basemap:'light', ... };
function setState(patch){ Object.assign(state, patch); renderMap(); renderProfile(); renderCharts(); renderControls(); }
```
Every control only calls `setState`. This is what makes “click a polygon → profile, charts, dropdown and zoom all update” easy.
Data is read with `fetch('data/districts.geojson')` – this needs http:// (see Step 11).

## Step 7 – The map

1. `L.map('map', {preferCanvas:true})` – canvas rendering keeps 1,490 points fast.
2. **Basemap** – CARTO “light_nolabels” tiles (attribution is required) + a “Plain” option that works offline.
3. **Districts** – `L.geoJSON(districts, {style, onEachFeature})`. `style()` reads the active view; `setStyle()` repaints on every change. Hover = thicker outline + tooltip; click = `setState({district})`.
4. **Choropleth** – for each view a `value(props)` function; classes by **Jenks natural breaks** (5 classes, implemented in ~25 lines) and a sequential colour ramp. Null → grey “No data”.
5. **Hospital points** – `L.markerClusterGroup` of `circleMarker`s in their own pane (z-index above polygons) so hover on a polygon never hides points. Popups show only fields that exist; blanks say “not specified”.
6. **Concentration** – `L.heatLayer` (yellow→crimson) + legend caveat: it shows where *supplied records* cluster, not access.
7. **Labels** – `divIcon` markers at the polygon’s label point (centroid of its largest part, computed in the prep script).
8. **Legend, north arrow, scale bar** – `L.control` (legend is rebuilt from the active view’s classes, unit and source).
9. **Selection zoom** – `map.fitBounds(layer.getBounds())`.

Map views included: Hospital Locations · Concentration · Mapped Records by District · PHC · CHC · DH/SDH · UPHC/UCHC · Sub-Centres · Facility Density per 100 km² · Doctor / Nurse / Paramedic shortfall.

## Step 8 – District profile panel

`renderProfile()` builds HTML from the selected feature’s properties (or statewide totals when none is selected): mapped records, the seven facility types, and the three shortfalls with “% of sanctioned · sanctioned · in position”. A collapsible list of that district’s hospital records flies the map to a record when clicked.

## Step 9 – Charts (Chart.js)

* **Facilities** – stacked bar (PHC, CHC, DH/SDH, UPHC/UCHC, SC) with total labels from a tiny inline plugin; options: top N, include/exclude Sub-Centres (they are ~80 % of all facilities and dwarf the rest).
* **Workforce** – grouped bar (doctors, nurses, paramedics); rank-by and unit (number / %) selectors.
* Clicking a bar selects that district; the selected district’s axis label turns red (scriptable tick colour). If it isn’t in the top N it is appended.
* `maintainAspectRatio:false` and a positioned container give the canvas its height.

## Step 10 – Extras

Map Gallery (small-multiple SVG maps drawn from the same data; click one to open it), About modal with limitations, CSV export of the joined district table.

## Step 11 – Run, test, deploy

```bash
cd geohealth-gujarat
python -m http.server 8000      # open http://localhost:8000
```
Opening `index.html` by double-click will **not** work (browsers block `fetch` on file://).

**QA checklist** (from your masterplan): 33 districts · 1,490 points · KPI numbers equal your CSV sums · pick 3–4 districts and compare profile vs. CSV rows · no-data stays grey, not 0 · legends show unit + source · mapped records never added to official totals · phone layout · console has no errors.

**Deploy free:** push the folder to GitHub → Settings → Pages → deploy from `main` / root; or drag the folder onto Netlify Drop. Anyone with the link can open it.

## Step 12 – Where to take it next

* Population by current district → facilities **per 100,000** (the right way to compare districts).
* Road network + verified facility types → travel-time / service-area analysis.
* Don’t call density or concentration “access” or “adequacy”, and don’t build a composite index without a documented method.

### Known limitations of this starter
* I could not download Leaflet/Chart.js in my sandbox, so the **map and charts were not rendered live**. I verified data, classification, legends, profile, chart data and layout with stand-in libraries; the first real run in your browser is the true test – check the Console and tell me what you see.
* Heat-layer intensity (`0.3`, radius 22) is a first guess; tune in `initMap()`.
* Boundaries are simplified per polygon, so tiny gaps may show at very high zoom.
* Vav-Tharad (new district) is not in your boundary file or tables.
