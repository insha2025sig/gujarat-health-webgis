/* GeoHealth Gujarat – dashboard logic
 * ------------------------------------------------------------------
 *  1. CONFIG      views (map layers), colour ramps, sources
 *  2. DATA        load the two GeoJSON files
 *  3. CLASSIFY    Jenks natural breaks -> legend classes
 *  4. MAP         Leaflet: districts, labels, hospital points, heat, legend
 *  5. PROFILE     right-hand district panel
 *  6. CHARTS      Chart.js bar charts
 *  7. CONTROLS    buttons / selects / modals / CSV export
 *  8. BOOT
 * One `state` object drives everything; every control calls setState()
 * and the render*() functions redraw from it.
 */
(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const fmt = (n, d = 0) => n == null ? 'No data' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ================================================================ 1. CONFIG */
  const SRC_FAC = 'CAG Gujarat Performance Audit, Appendix 1.2 (reference date not stated)';
  const SRC_WF = 'CAG Gujarat Performance Audit, Appendices 2.1–2.3';
  const SRC_H = 'Supplied hospital directory: 1,490 coordinate-screened records, not a complete inventory';

  const RAMPS = {
    teal:   ['#e3f4f0', '#a6dccf', '#5cc1ae', '#1f9a8a', '#0a6560'],
    heat:   ['#fff6c2', '#ffe082', '#ffb43f', '#f0612d', '#9b0a47'],
    red:    ['#fff0d4', '#fdc98a', '#f9954f', '#e2512d', '#a1141a'],
    blue:   ['#e9f1fb', '#b6d3f0', '#6fa8dc', '#3a77c1', '#1b498b'],
    purple: ['#f0eafa', '#cdbbea', '#a687d6', '#7b52b8', '#4d2a86']
  };
  const NODATA = '#e3e7ea';

  const DENS_TYPES = {
    PHC:   { label: 'Primary Health Centres (PHC)', f: p => p.PHC },
    CHC:   { label: 'Community Health Centres (CHC)', f: p => p.CHC },
    DHSDH: { label: 'District + Sub-district hospitals', f: p => nz(p.DH) + nz(p.SDH) },
    URB:   { label: 'Urban PHC + CHC (UPHC/UCHC)', f: p => nz(p.UPHC) + nz(p.UCHC) },
    SC:    { label: 'Sub-Centres (SC)', f: p => p.SC },
    ALL:   { label: 'All reported facility types', f: p => p.TOTAL }
  };
  function nz(v) { return v == null ? 0 : v; }

  const ICON = {
    pin:   '<svg viewBox="0 0 20 20"><path d="M10 1.5a6 6 0 0 0-6 6c0 4.5 6 11 6 11s6-6.500 6-11a6 6 0 0 0-6-6zm0 8.200a2.200 2.200 0 1 1 0-4.400 2.200 2.200 0 0 1 0 4.400z" fill="currentColor"/></svg>',
    heat:  '<svg viewBox="0 0 20 20"><path d="M10 2c1 3 5 5 5 9a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 2.500 1.500 2.500C9 7 8 5 10 2z" fill="currentColor"/></svg>',
    cross: '<svg viewBox="0 0 20 20"><path d="M3 9L10 3l7 6v8H3z" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M9 8h2v2h2v2h-2v2H9v-2H7v-2h2z" fill="currentColor"/></svg>',
    hosp:  '<svg viewBox="0 0 20 20"><path d="M3 17V4h9v13M12 8h5v9M6 7h3M6 10h3M6 13h3" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
    layers:'<svg viewBox="0 0 20 20"><path d="M10 3l8 4-8 4-8-4zM2 11l8 4 8-4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
    person:'<svg viewBox="0 0 20 20"><circle cx="10" cy="6" r="3.200" fill="currentColor"/><path d="M3.500 17c0-4 3-6 6.500-6s6.500 2 6.500 6z" fill="currentColor"/></svg>',
    grid:  '<svg viewBox="0 0 20 20"><path d="M3 3h14v14H3zM3 8h14M3 13h14M8 3v14M13 3v14" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>'
  };

  /* A "view" = one thing the map can show. kind: points | heat | choro.
     value(p) returns the number mapped for a district's properties p. */
  const VIEWS = [
    { id: 'points', label: 'Hospital Locations', icon: 'pin', kind: 'points',
      title: () => 'Hospital Locations', src: SRC_H },
    { id: 'heat', label: 'Hospital Concentration', icon: 'heat', kind: 'heat',
      title: () => 'Hospital Concentration (kernel density)', src: SRC_H },
    { id: 'hosp', label: 'Mapped Records by District', icon: 'grid', kind: 'choro', ramp: 'heat',
      value: p => p.hosp_points, title: () => 'Mapped hospital records per district', unit: () => 'records (spatial join)', src: SRC_H },
    { id: 'phc', label: 'PHC Distribution', icon: 'cross', kind: 'choro', ramp: 'teal',
      value: p => p.PHC, title: () => 'Primary Health Centres (PHC)', unit: () => 'facilities', src: SRC_FAC },
    { id: 'chc', label: 'CHC Distribution', icon: 'cross', kind: 'choro', ramp: 'teal',
      value: p => p.CHC, title: () => 'Community Health Centres (CHC)', unit: () => 'facilities', src: SRC_FAC },
    { id: 'dh', label: 'DH / SDH Distribution', icon: 'hosp', kind: 'choro', ramp: 'teal',
      value: p => nz(p.DH) + nz(p.SDH), title: () => 'District + Sub-district Hospitals (DH + SDH)', unit: () => 'facilities', src: SRC_FAC },
    { id: 'urb', label: 'UPHC / UCHC Distribution', icon: 'hosp', kind: 'choro', ramp: 'teal',
      value: p => nz(p.UPHC) + nz(p.UCHC), title: () => 'Urban PHC + Urban CHC (UPHC + UCHC)', unit: () => 'facilities', src: SRC_FAC },
    { id: 'sc', label: 'Sub-Centres (SC)', icon: 'layers', kind: 'choro', ramp: 'teal',
      value: p => p.SC, title: () => 'Sub-Centres (SC)', unit: () => 'facilities', src: SRC_FAC },
    { id: 'dens', label: 'Facility Density / 100 km²', icon: 'layers', kind: 'choro', ramp: 'blue', dec: 2,
      value: p => { const v = DENS_TYPES[state.densType].f(p); return v == null || !p.area_km2 ? null : v / p.area_km2 * 100; },
      title: () => 'Facility density – ' + DENS_TYPES[state.densType].label,
      unit: () => 'facilities per 100 km²  (area density, not population access)', src: SRC_FAC + '; area from district polygons' },
    { id: 'doc', label: 'Doctor Shortfall', icon: 'person', kind: 'choro', ramp: 'red', w: 'doc' },
    { id: 'nur', label: 'Nurse Shortfall', icon: 'person', kind: 'choro', ramp: 'red', w: 'nur' },
    { id: 'par', label: 'Paramedic Shortfall', icon: 'person', kind: 'choro', ramp: 'red', w: 'par' }
  ];
  const WNAME = { doc: 'Doctor', nur: 'Nurse', par: 'Paramedic' };
  VIEWS.filter(v => v.w).forEach(v => {
    v.value = p => state.shortMode === 'pct' ? p[v.w + '_short_pct'] : p[v.w + '_shortfall'];
    v.title = () => WNAME[v.w] + ' shortfall';
    v.unit = () => state.shortMode === 'pct' ? '% of sanctioned posts' : 'posts (sanctioned − in position)';
    v.dec = null;                       // decided below from the mode
    v.src = SRC_WF;
  });

  /* ================================================================ state */
  const state = {
    view: 'points', district: null, shortMode: 'count', densType: 'PHC',
    showPoints: false, showLabels: true, basemap: 'plain',
    facTop: 8, facSC: true, wfTop: 8, wfSort: 'doc'
  };
  let DISTRICTS = [], HOSPITALS = [], BYNAME = {};
  let map, districtLayer, labelLayer, cluster, heat, BASEMAPS, legendCtl, markerById = {};
  let chFac, chWf;
  const getView = () => VIEWS.find(v => v.id === state.view);
  const decOf = v => v.id === 'dens' ? 2 : (v.w && state.shortMode === 'pct' ? 1 : 0);

  /* ================================================================ 3. CLASSIFY */
  // Jenks / Fisher natural breaks (same idea as ArcGIS "Natural Breaks")
  function jenks(data, k) {
    const n = data.length, lower = [], variance = [];
    for (let i = 0; i <= n; i++) { lower.push(new Array(k + 1).fill(0)); variance.push(new Array(k + 1).fill(Infinity)); }
    for (let i = 1; i <= k; i++) { lower[1][i] = 1; variance[1][i] = 0; }
    let v = 0;
    for (let l = 2; l <= n; l++) {
      let sum = 0, sumSq = 0, w = 0;
      for (let m = 1; m <= l; m++) {
        const i3 = l - m + 1, val = data[i3 - 1];
        w++; sum += val; sumSq += val * val; v = sumSq - (sum * sum) / w;
        const i4 = i3 - 1;
        if (i4 !== 0) for (let j = 2; j <= k; j++) {
          if (variance[l][j] >= v + variance[i4][j - 1]) { lower[l][j] = i3; variance[l][j] = v + variance[i4][j - 1]; }
        }
      }
      lower[l][1] = 1; variance[l][1] = v;
    }
    const breaks = new Array(k + 1); breaks[k] = data[n - 1]; breaks[0] = data[0];
    let kk = n;
    for (let j = k; j >= 2; j--) { breaks[j - 1] = data[lower[kk][j] - 2]; kk = lower[kk][j] - 1; }
    return breaks;
  }
  // -> { ub:[upper bounds ascending], min }.  A value belongs to the first class whose ub >= value.
  const _clsCache = {};
  function classesFor(view) {
    const key = view.id + '|' + state.shortMode + '|' + state.densType;
    if (_clsCache[key]) return _clsCache[key];
    const vals = DISTRICTS.map(f => view.value(f.properties)).filter(v => v != null && !isNaN(v)).sort((a, b) => a - b);
    const uniq = [...new Set(vals)];
    let ub;
    if (uniq.length <= 5) ub = uniq;
    else ub = [...new Set(jenks(vals, 5).slice(1))];
    return (_clsCache[key] = { ub, min: vals[0] });
  }
  function rampColors(view, n) {
    const r = RAMPS[view.ramp];
    if (n >= 5) return r;
    return Array.from({ length: n }, (_, i) => r[n === 1 ? 2 : Math.round(i * 4 / (n - 1))]);
  }
  function colorFor(view, val) {
    if (val == null || isNaN(val)) return NODATA;
    const c = classesFor(view), cols = rampColors(view, c.ub.length);
    let i = c.ub.findIndex(u => val <= u); if (i < 0) i = c.ub.length - 1;
    return cols[i];
  }
  function classLabels(view) {
    const c = classesFor(view), d = decOf(view), step = d === 0 ? 1 : Math.pow(10, -d);
    return c.ub.map((u, i) => {
      const lo = i === 0 ? c.min : c.ub[i - 1] + step;
      return lo >= u ? fmt(u, d) : fmt(lo, d) + ' – ' + fmt(u, d);
    });
  }

  /* ================================================================ 2. DATA */
  // ---- GeoServer connection ----
  // Change the address if GeoServer runs elsewhere. Keep everything after "typeName=" as it is.
  const GS = 'http://localhost:8080/geoserver/geohealth/ows?service=WFS&version=1.0.0&request=GetFeature&outputFormat=application/json&srsName=EPSG:4326&typeName=';

  // Try GeoServer first. If it can't be reached, fall back to the local file so the dashboard still works.
  function getJSON(layerName, localFile) {
    return fetch(GS + layerName)
      .then(r => { if (!r.ok) throw new Error('GeoServer answered ' + r.status); return r.json(); })
      .then(j => { console.log('Loaded from GeoServer:', layerName, j.features.length, 'features'); return j; })
      .catch(err => {
        console.warn('GeoServer failed (' + err.message + '), using local file ' + localFile);
        return fetch(localFile).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
      });
  }
  function load() {
    return Promise.all([
      getJSON('geohealth:districts', 'data/districts.geojson'),
      getJSON('geohealth:hospitals', 'data/hospitals.geojson')
    ]);
  }

  /* ================================================================ 4. MAP */
  function initMap() {
    map = L.map('map', { preferCanvas: true, zoomSnap: 0.25, minZoom: 6, maxZoom: 15, zoomControl: true });
    map.createPane('pts'); map.getPane('pts').style.zIndex = 450;           // points always above polygons

    // Basemaps. 'plain' needs no internet and no key. OpenStreetMap needs no key (fair-use policy applies).
    BASEMAPS = {
      osm: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom: 19 }),
      carto: L.tileLayer('https://{s}.basemaps.cartocdn.com/light_nolabels/{z}/{x}/{y}{r}.png', {
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors © <a href="https://carto.com/attributions">CARTO</a>',
        subdomains: 'abcd', maxZoom: 19 })
    };

    districtLayer = L.geoJSON({ type: 'FeatureCollection', features: DISTRICTS }, {
      style: districtStyle,
      onEachFeature: (f, layer) => {
        layer.on({
          click: () => setState({ district: f.properties.name }),
          mouseover: () => { layer.setStyle({ weight: 2.5, color: '#0b3f54' }); layer.bringToFront(); },
          mouseout: () => districtLayer.resetStyle(layer)
        });
        layer.bindTooltip(() => tipHTML(f.properties), { sticky: true, className: 'tip' });
      }
    }).addTo(map);

    // district name labels
    labelLayer = L.layerGroup(DISTRICTS.map(f => L.marker([f.properties.lat, f.properties.lon], {
      interactive: false, keyboard: false,
      icon: L.divIcon({ className: '', html: '<div class="dlabel">' + esc(f.properties.name) + '</div>', iconSize: [0, 0] })
    })));

    // hospital points (clustered, because many records share identical coordinates)
    cluster = L.markerClusterGroup({ maxClusterRadius: 38, showCoverageOnHover: false, spiderfyOnMaxZoom: true, chunkedLoading: true });
    const canvasPts = L.canvas({ pane: 'pts' });
    HOSPITALS.forEach(f => {
      const [lng, lat] = f.geometry.coordinates;
      const m = L.circleMarker([lat, lng], { radius: 5, color: '#fff', weight: 1.2, fillColor: '#18a0c8', fillOpacity: .95, pane: 'pts', renderer: canvasPts });
      m.bindPopup(() => hospitalPopup(f.properties));
      markerById[f.properties.id] = m;
      cluster.addLayer(m);
    });

    // heat layer: only a visual density of the point records
    heat = (typeof L.heatLayer !== 'function') ? L.layerGroup() : L.heatLayer(HOSPITALS.map(f => [f.geometry.coordinates[1], f.geometry.coordinates[0], 0.3]), {
      radius: 22, blur: 20, minOpacity: 0.25, max: 1.0, maxZoom: 10,
      gradient: { 0.15: '#fff3b0', 0.35: '#ffd166', 0.55: '#fb8c3a', 0.78: '#e63946', 1: '#8e0b43' }
    });

    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
    const north = L.control({ position: 'topright' });
    north.onAdd = () => { const d = L.DomUtil.create('div', 'northarrow'); d.innerHTML = 'N<svg viewBox="0 0 16 26"><path d="M8 1l6 24-6-5-6 5z" fill="#16313f"/></svg>'; return d; };
    north.addTo(map);
    legendCtl = L.control({ position: 'bottomright' });
    legendCtl.onAdd = () => { const d = L.DomUtil.create('div', 'legend'); L.DomEvent.disableClickPropagation(d); return d; };
    legendCtl.addTo(map);

    map.fitBounds(districtLayer.getBounds(), { padding: [8, 8] });
    new ResizeObserver(() => map.invalidateSize()).observe($('#map'));
  }

  function districtStyle(f) {
    const v = getView(), sel = f.properties.name === state.district;
    const base = { weight: sel ? 3.2 : 0.9, color: sel ? '#0b3f54' : '#5d707b', opacity: 1 };
    if (v.kind === 'choro') return Object.assign(base, { fillColor: colorFor(v, v.value(f.properties)), fillOpacity: 0.88 });
    return Object.assign(base, { fillColor: '#fff5cf', fillOpacity: v.kind === 'heat' ? 0.55 : 0.35 });
  }

  function tipHTML(p) {
    const v = getView();
    if (v.kind !== 'choro') return '<b>' + esc(p.name) + '</b><br>Mapped records: ' + fmt(p.hosp_points);
    const val = v.value(p);
    return '<b>' + esc(p.name) + '</b><br>' + esc(v.title()) + ': <b>' + fmt(val, decOf(v)) + (state.shortMode === 'pct' && v.w ? '%' : '') + '</b>';
  }

  function hospitalPopup(p) {
    const row = (k, v) => '<tr><td style="color:#5f7480;padding-right:8px">' + k + '</td><td>' + (v == null ? '<i>not specified</i>' : esc(v)) + '</td></tr>';
    return '<b>' + esc(p.name) + '</b><table style="margin-top:4px;font-size:12px">' +
      row('Category', p.category) + row('Care type', p.type) + row('District', p.district) +
      row('Sub-district', p.subdistrict) + row('Pincode', p.pincode) + '</table>' +
      '<div style="margin-top:4px;color:#5f7480;font-size:11px">Directory record #' + p.id + ' · district assigned by spatial join</div>';
  }

  function renderMap() {
    const v = getView();
    districtLayer.setStyle(districtStyle);
    // optional layers
    [heat, cluster, labelLayer].forEach(l => map.hasLayer(l) && map.removeLayer(l));
    if (v.kind === 'heat') map.addLayer(heat);
    if (v.kind === 'points' || state.showPoints) map.addLayer(cluster);
    if (state.showLabels) map.addLayer(labelLayer);
    // basemap
    Object.keys(BASEMAPS).forEach(k => { if (k !== state.basemap && map.hasLayer(BASEMAPS[k])) map.removeLayer(BASEMAPS[k]); });
    if (BASEMAPS[state.basemap] && !map.hasLayer(BASEMAPS[state.basemap])) BASEMAPS[state.basemap].addTo(map).bringToBack();
    $('#map').style.background = state.basemap === 'plain' ? '#cfe3ee' : '#d4e7f1';
    renderLegend(v);
  }

  function renderLegend(v) {
    const el = legendCtl.getContainer(); let h = '<h4>Legend</h4>';
    if (v.kind === 'points') {
      h += '<div class="row"><span class="dot"></span><span>Hospital record (' + fmt(HOSPITALS.length) + ')<br><span style="color:#5f7480">numbered circles = grouped records</span></span></div>' +
           '<div class="row"><span class="sw" style="background:#fff5cf"></span>District boundary</div>';
    } else if (v.kind === 'heat') {
      h += '<b>Hospital concentration</b><div class="ramp"></div><div class="ramp-l"><span>Very low</span><span>Very high</span></div>' +
           '<div class="src">Density of supplied records only – not a measure of access, demand or coverage.</div>';
    } else {
      const labs = classLabels(v), cols = rampColors(v, labs.length);
      h += '<b>' + esc(v.title()) + '</b><div style="color:#5f7480;margin:1px 0 4px">' + esc(v.unit()) + '</div>';
      labs.forEach((l, i) => h += '<div class="row"><span class="sw" style="background:' + cols[i] + '"></span>' + l + (state.shortMode === 'pct' && v.w ? '%' : '') + '</div>');
      h += '<div class="row"><span class="sw" style="background:' + NODATA + '"></span>No data</div>';
      h += '<div class="src">Classes: natural breaks (Jenks), 5 classes.</div>';
      if (state.showPoints) h += '<div class="row"><span class="dot"></span>Hospital record</div>';
    }
    h += '<div class="src">Source: ' + esc(v.src) + '</div>';
    el.innerHTML = h;
  }

  function zoomToSelection() {
    if (!state.district) { map.fitBounds(districtLayer.getBounds(), { padding: [8, 8] }); return; }
    districtLayer.eachLayer(l => { if (l.feature.properties.name === state.district) map.fitBounds(l.getBounds(), { padding: [30, 30], maxZoom: 10 }); });
  }

  /* ================================================================ 5. PROFILE */
  const SUMKEYS = ['DH', 'SDH', 'CHC', 'PHC', 'UPHC', 'UCHC', 'SC', 'TOTAL', 'area_km2', 'hosp_points',
    'doc_sanctioned', 'doc_in_position', 'doc_shortfall', 'nur_sanctioned', 'nur_in_position', 'nur_shortfall', 'par_sanctioned', 'par_in_position', 'par_shortfall'];
  function statewide() {
    const t = { name: 'Gujarat' };
    SUMKEYS.forEach(k => t[k] = DISTRICTS.reduce((s, f) => s + nz(f.properties[k]), 0));
    ['doc', 'nur', 'par'].forEach(w => t[w + '_short_pct'] = +(100 * t[w + '_shortfall'] / t[w + '_sanctioned']).toFixed(1));
    t.hosp_points = HOSPITALS.length;                          // all mapped records (incl. those outside district boundaries)
    return t;
  }

  function renderProfile() {
    const isState = !state.district;
    const p = isState ? statewide() : BYNAME[state.district].properties;
    const row = (l, v, cls) => '<div class="prow ' + (cls || '') + '"><span>' + l + '</span><b>' + fmt(v) + '</b></div>';
    const outside = HOSPITALS.filter(f => !f.properties.district).length;
    let h = '<div class="pname">' + ICON.pin + esc(isState ? 'Gujarat – all ' + DISTRICTS.length + ' districts' : p.name) + '</div>' +
      '<div class="pmeta">' + (isState ? 'Statewide totals' : 'LGD code ' + esc(p.lgd_code) + ' · ') + (isState ? '' : fmt(p.area_km2) + ' km²') + '</div>' +
      row('Mapped hospital records', p.hosp_points) +
      '<div class="pnote">Directory points inside the boundary' + (isState && outside ? ' (' + outside + ' of the ' + fmt(HOSPITALS.length) + ' fall outside Gujarat)' : '') +
      ' – <u>not</u> a count of all hospitals, and separate from the official facility counts below.</div>' +
      row('Primary Health Centres (PHC)', p.PHC) + row('Community Health Centres (CHC)', p.CHC) +
      row('District Hospitals (DH)', p.DH) + row('Sub-District Hospitals (SDH)', p.SDH) +
      row('Urban PHC (UPHC)', p.UPHC) + row('Urban CHC (UCHC)', p.UCHC) + row('Sub-Centres (SC)', p.SC) +
      row('Total reported facilities', p.TOTAL);

    h += '<div class="short"><h3><svg viewBox="0 0 20 20" style="color:#c0312b"><circle cx="7" cy="6" r="3" fill="currentColor"/><circle cx="14" cy="6" r="3" fill="currentColor"/><path d="M1 16c0-4 3-6 6-6s6 2 6 6zM11 16c0-3 1.500-5 4-5s4 2 4 5z" fill="currentColor"/></svg>Workforce Shortfall</h3>';
    [['doc', 'Doctors', 't-red'], ['nur', 'Nurses', 't-amber'], ['par', 'Paramedics', 't-purple']].forEach(([w, l, c]) => {
      h += '<div class="prow"><span>' + l + '<small style="text-align:left">' + fmt(p[w + '_short_pct'], 1) + '% of ' + fmt(p[w + '_sanctioned']) + ' sanctioned · ' + fmt(p[w + '_in_position']) + ' in position</small></span><b class="' + c + '">' + fmt(p[w + '_shortfall']) + '</b></div>';
    });
    h += '</div>';

    if (!isState) {
      const list = HOSPITALS.filter(f => f.properties.dist_csv === p.name).sort((a, b) => a.properties.name.localeCompare(b.properties.name));
      h += '<details class="hl"><summary>Mapped hospital records (' + list.length + ')</summary><ul>' +
        list.map(f => '<li><button type="button" data-hid="' + f.properties.id + '">' + esc(f.properties.name) + (f.properties.type ? ' <i>· ' + esc(f.properties.type) + '</i>' : '') + '</button></li>').join('') +
        '</ul></details>';
    }
    $('#profileBody').innerHTML = h;
  }

  /* ================================================================ 6. CHARTS */
  const FAC_SERIES = [   // stack order bottom -> top
    { key: 'PHC', label: 'PHC', color: '#0f6f66', f: p => p.PHC },
    { key: 'CHC', label: 'CHC', color: '#25b7ae', f: p => p.CHC },
    { key: 'DH', label: 'DH/SDH', color: '#f4a63a', f: p => nz(p.DH) + nz(p.SDH) },
    { key: 'UP', label: 'UPHC/UCHC', color: '#8b5cc8', f: p => nz(p.UPHC) + nz(p.UCHC) },
    { key: 'SC', label: 'SC', color: '#cdbdf0', f: p => p.SC }
  ];
  const WF_SERIES = [
    { w: 'doc', label: 'Doctors', color: '#e0463f' },
    { w: 'nur', label: 'Nurses', color: '#f5a524' },
    { w: 'par', label: 'Paramedics', color: '#7c5cc4' }
  ];

  // draws totals above stacks (mode 'total') or the value above each bar (mode 'each')
  const valueLabels = {
    id: 'valueLabels',
    afterDatasetsDraw(chart, _a, opts) {
      if (!opts || !opts.mode) return;
      const ctx = chart.ctx, n = chart.data.labels.length;
      ctx.save(); ctx.font = '600 10.5px "Segoe UI",sans-serif'; ctx.fillStyle = '#16313f'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      if (opts.mode === 'total') {
        for (let i = 0; i < n; i++) {
          let tot = 0, top = null, x = null;
          chart.data.datasets.forEach((ds, di) => {
            const el = chart.getDatasetMeta(di).data[i]; tot += ds.data[i] || 0;
            if (el) { x = el.x; top = top == null ? el.y : Math.min(top, el.y); }
          });
          if (x != null) ctx.fillText(fmt(tot), x, top - 3);
        }
      } else {
        chart.data.datasets.forEach((ds, di) => chart.getDatasetMeta(di).data.forEach((el, i) => {
          if (ds.data[i] != null) ctx.fillText(fmt(ds.data[i], opts.dec || 0), el.x, el.y - 2);
        }));
      }
      ctx.restore();
    }
  };

  function pickRows(rows, n, scoreFn) {
    const sorted = rows.slice().sort((a, b) => scoreFn(b) - scoreFn(a));
    let top = sorted.slice(0, n);
    if (state.district && !top.some(f => f.properties.name === state.district)) {
      const sel = rows.find(f => f.properties.name === state.district);
      if (sel) top = top.slice(0, Math.max(0, n - 1)).concat(sel);
    }
    return top;
  }
  function axisOpts(labelsRef) {
    return {
      grid: { display: false },
      ticks: {
        autoSkip: false, maxRotation: 40, font: c => ({ size: 11, weight: labelsRef()[c.index] === state.district ? '800' : '400' }),
        color: c => labelsRef()[c.index] === state.district ? '#c0312b' : '#33505e'
      }
    };
  }
  function chartClick(chart) {
    return (_e, els) => { if (els.length) setState({ district: chart.data.labels[els[0].index] }); };
  }

  function initCharts() {
    Chart.defaults.font.family = '"Segoe UI",system-ui,sans-serif';
    chFac = new Chart($('#chFac'), {
      type: 'bar', data: { labels: [], datasets: [] },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        onClick: (e, els) => chartClick(chFac)(e, els),
        onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; },
        layout: { padding: { top: 14 } },
        plugins: {
          legend: { position: 'right', reverse: true, labels: { boxWidth: 12, boxHeight: 12, font: { size: 11 } } },
          tooltip: { callbacks: { footer: items => 'Total shown: ' + fmt(items.reduce((s, i) => s + i.parsed.y, 0)) } },
          valueLabels: { mode: 'total' }
        },
        scales: {
          x: Object.assign({ stacked: true }, axisOpts(() => chFac.data.labels)),
          y: { stacked: true, beginAtZero: true, title: { display: true, text: 'No. of Facilities', font: { size: 11 } }, grace: '8%', grid: { color: '#e8eff2' } }
        }
      },
      plugins: [valueLabels]
    });
    chWf = new Chart($('#chWf'), {
      type: 'bar', data: { labels: [], datasets: [] },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        onClick: (e, els) => chartClick(chWf)(e, els),
        onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; },
        layout: { padding: { top: 14 } },
        plugins: { legend: { position: 'right', labels: { boxWidth: 12, boxHeight: 12, font: { size: 11 } } }, valueLabels: { mode: 'each' } },
        scales: {
          x: axisOpts(() => chWf.data.labels),
          y: { beginAtZero: true, title: { display: true, text: 'No. of personnel (shortfall)', font: { size: 11 } }, grace: '10%', grid: { color: '#e8eff2' } }
        }
      },
      plugins: [valueLabels]
    });
  }

  function renderCharts() {
    // --- facilities
    const series = FAC_SERIES.filter(s => state.facSC || s.key !== 'SC');
    const rows = pickRows(DISTRICTS, state.facTop, f => series.reduce((s, x) => s + nz(x.f(f.properties)), 0));
    chFac.data.labels = rows.map(f => f.properties.name);
    chFac.data.datasets = series.map(s => ({ label: s.label, backgroundColor: s.color, data: rows.map(f => s.f(f.properties)), borderWidth: 0, maxBarThickness: 46 }));
    chFac.options.plugins.valueLabels.mode = rows.length <= 12 ? 'total' : null;
    chFac.update();

    // --- workforce
    const pct = state.shortMode === 'pct';
    const keyOf = (p, w) => pct ? p[w + '_short_pct'] : p[w + '_shortfall'];
    const rows2 = pickRows(DISTRICTS, state.wfTop, f => nz(keyOf(f.properties, state.wfSort)));
    chWf.data.labels = rows2.map(f => f.properties.name);
    chWf.data.datasets = WF_SERIES.map(s => ({ label: s.label, backgroundColor: s.color, data: rows2.map(f => keyOf(f.properties, s.w)), borderWidth: 0, maxBarThickness: 26 }));
    chWf.options.scales.y.title.text = pct ? '% of sanctioned posts' : 'No. of personnel (shortfall)';
    chWf.options.plugins.valueLabels.mode = rows2.length <= 8 ? 'each' : null;
    chWf.options.plugins.valueLabels.dec = pct ? 0 : 0;
    chWf.update();
  }

  /* ================================================================ 7. CONTROLS */
  function buildViewList() {
    $('#viewList').innerHTML = VIEWS.map(v => '<button type="button" class="viewbtn" data-view="' + v.id + '" aria-pressed="false">' + ICON[v.icon] + '<span>' + v.label + '</span></button>').join('');
    $('#viewList').addEventListener('click', e => { const b = e.target.closest('[data-view]'); if (b) setState({ view: b.dataset.view }); });
  }
  function renderControls() {
    document.querySelectorAll('.viewbtn').forEach(b => b.setAttribute('aria-pressed', b.dataset.view === state.view));
    const v = getView(), box = $('#subOptions');
    if (v.w) {
      box.hidden = false;
      box.innerHTML = '<label>Show shortfall as</label><div class="seg"><button type="button" data-sm="count" aria-pressed="' + (state.shortMode === 'count') + '">Number</button><button type="button" data-sm="pct" aria-pressed="' + (state.shortMode === 'pct') + '">% of sanctioned</button></div>' +
        '<div class="pnote" style="margin:0">Numbers favour big districts; % compares districts on a common footing.</div>';
    } else if (v.id === 'dens') {
      box.hidden = false;
      box.innerHTML = '<label>Facility type<select id="selDens">' + Object.entries(DENS_TYPES).map(([k, d]) => '<option value="' + k + '"' + (k === state.densType ? ' selected' : '') + '>' + d.label + '</option>').join('') + '</select></label>' +
        '<div class="pnote" style="margin:0">Facilities ÷ district area. Not population access.</div>';
    } else { box.hidden = true; box.innerHTML = ''; }
    $('#wfMode').value = state.shortMode;
    $('#selBase').value = state.basemap;
    $('#swPoints').checked = state.showPoints || v.kind === 'points';
    $('#swPoints').disabled = v.kind === 'points';
    $('#selDistrict').value = state.district || '';
  }

  function wireControls() {
    $('#subOptions').addEventListener('click', e => { const b = e.target.closest('[data-sm]'); if (b) setState({ shortMode: b.dataset.sm }); });
    $('#subOptions').addEventListener('change', e => { if (e.target.id === 'selDens') setState({ densType: e.target.value }); });
    $('#swPoints').addEventListener('change', e => setState({ showPoints: e.target.checked }));
    $('#swLabels').addEventListener('change', e => setState({ showLabels: e.target.checked }));
    $('#selBase').addEventListener('change', e => setState({ basemap: e.target.value }));
    $('#selDistrict').innerHTML = '<option value="">All Districts</option>' + DISTRICTS.map(f => f.properties.name).sort().map(n => '<option>' + esc(n) + '</option>').join('');
    $('#selDistrict').addEventListener('change', e => setState({ district: e.target.value || null }));
    $('#btnReset').addEventListener('click', () => { setState({ district: null }); map.fitBounds(districtLayer.getBounds(), { padding: [8, 8] }); });
    $('#facTop').addEventListener('change', e => setState({ facTop: +e.target.value }));
    $('#facSC').addEventListener('change', e => setState({ facSC: e.target.checked }));
    $('#wfTop').addEventListener('change', e => setState({ wfTop: +e.target.value }));
    $('#wfSort').addEventListener('change', e => setState({ wfSort: e.target.value }));
    $('#wfMode').addEventListener('change', e => setState({ shortMode: e.target.value }));
    // click a hospital in the profile list -> fly to it
    $('#profileBody').addEventListener('click', e => {
      const b = e.target.closest('[data-hid]'); if (!b) return;
      const m = markerById[b.dataset.hid]; if (!m) return;
      if (!map.hasLayer(cluster)) { state.showPoints = true; renderMap(); renderControls(); }
      cluster.zoomToShowLayer(m, () => m.openPopup());
    });
    // modals
    const open = id => { $(id).hidden = false; };
    document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => { if (e.target === m || e.target.closest('[data-close]')) m.hidden = true; }));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') document.querySelectorAll('.modal').forEach(m => m.hidden = true); });
    $('#navGallery').addEventListener('click', () => { buildGallery(); open('#modalGallery'); });
    $('#navAbout').addEventListener('click', () => open('#modalAbout'));
    $('#navExport').addEventListener('click', exportCSV);
  }

  // Map Gallery: each thematic map as a small SVG (equirectangular, scaled by cos(lat))
  function buildGallery() {
    const k = Math.cos(22.5 * Math.PI / 180), W = 300;
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    DISTRICTS.forEach(f => f.geometry.coordinates.forEach(poly => poly[0].forEach(c => { x0 = Math.min(x0, c[0]); x1 = Math.max(x1, c[0]); y0 = Math.min(y0, c[1]); y1 = Math.max(y1, c[1]); })));
    const s = W / ((x1 - x0) * k), H = Math.round((y1 - y0) * s);
    const P = c => ((c[0] - x0) * k * s).toFixed(1) + ',' + ((y1 - c[1]) * s).toFixed(1);
    const paths = DISTRICTS.map(f => f.geometry.coordinates.map(poly => poly.map(r => 'M' + r.map(P).join('L') + 'Z').join('')).join(''));
    $('#galleryGrid').innerHTML = VIEWS.filter(v => v.kind === 'choro').map(v =>
      '<div class="gitem" tabindex="0" role="button" data-gv="' + v.id + '"><svg viewBox="0 0 ' + W + ' ' + H + '">' +
      DISTRICTS.map((f, i) => '<path d="' + paths[i] + '" fill="' + colorFor(v, v.value(f.properties)) + '" stroke="#667" stroke-width=".6" fill-rule="evenodd"/>').join('') +
      '</svg><span>' + esc(v.title()) + '</span></div>').join('');
    $('#galleryGrid').onclick = e => { const g = e.target.closest('[data-gv]'); if (g) { setState({ view: g.dataset.gv }); $('#modalGallery').hidden = true; } };
    $('#galleryGrid').onkeydown = e => { if (e.key === 'Enter') { const g = e.target.closest('[data-gv]'); if (g) g.click(); } };
  }

  function exportCSV() {
    const keys = Object.keys(DISTRICTS[0].properties);
    const q = v => v == null ? '' : '"' + String(v).replace(/"/g, '""') + '"';
    const csv = [keys.join(',')].concat(DISTRICTS.map(f => keys.map(k => q(f.properties[k])).join(','))).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
    a.download = 'Gujarat_District_Health_Joined.csv'; a.click(); URL.revokeObjectURL(a.href);
  }

  /* ================================================================ 8. BOOT */
  function setState(patch) {
    const prevDistrict = state.district;
    Object.assign(state, patch);
    renderMap(); renderProfile(); renderCharts(); renderControls();
    if ('district' in patch && patch.district !== prevDistrict) zoomToSelection();
  }

  function fail(msg) { const e = $('#mapError'); e.hidden = false; e.innerHTML = msg; }

  function boot() {
    if (typeof L === 'undefined' || typeof Chart === 'undefined') {
      return fail('Could not load the map libraries (Leaflet / Chart.js) from cdnjs.<br>Check your internet connection, or download the libraries into /libs and edit the &lt;script&gt; paths in index.html.');
    }
    load().then(([d, h]) => {
      DISTRICTS = d.features.sort((a, b) => a.properties.name.localeCompare(b.properties.name));
      HOSPITALS = h.features;
      DISTRICTS.forEach(f => BYNAME[f.properties.name] = f);

      // KPI cards (all computed from the data, nothing typed in by hand)
      const sw = statewide(), inside = HOSPITALS.filter(f => f.properties.district).length;
      $('#kDistricts').textContent = fmt(DISTRICTS.length);
      $('#kHosp').textContent = fmt(HOSPITALS.length);
      $('#kHospSub').textContent = fmt(inside) + ' inside district boundaries';
      $('#kPHC').textContent = fmt(sw.PHC); $('#kCHC').textContent = fmt(sw.CHC);
      $('#kDoc').textContent = fmt(sw.doc_shortfall); $('#kNur').textContent = fmt(sw.nur_shortfall); $('#kPar').textContent = fmt(sw.par_shortfall);

      buildViewList(); initMap(); initCharts(); wireControls();
      setState({});
    }).catch(err => { console.error(err); fail('Something failed while starting the dashboard:<br><code>' + esc(err.message || err) + '</code><br>If it mentions <code>fetch</code> or <code>data/</code>, run a local web server: <code>python -m http.server 8000</code>, then open <code>http://localhost:8000</code>. Otherwise open the browser Console (F12) for details.'); });
  }
  document.addEventListener('DOMContentLoaded', boot);
})();
