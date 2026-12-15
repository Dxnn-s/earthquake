/* USGS Earthquake Explorer (Static, Embeddable)
   - Fetches data from Vercel API (/api/earthquakes) with fallback to local V1 CSV
   - Filters by min magnitude + region
   - Charts Magnitude or Depth over time
   - Works as full page and as /embed (iframe)
   - Includes password-protected API testing interface
*/

(function () {
  const V1_CSV_URL = 'data/v1_usgs.csv';
  const LEGACY_USGS_CSV_URL = '2.5_day.csv';
  const LIVE_USGS_GEOJSON_URL = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson';
  // Default time window for the x-axis (hours)
  const DEFAULT_TIME_WINDOW_HOURS = 24;
  const MAX_TIME_WINDOW_HOURS = 168;
  let TIME_WINDOW_HOURS = DEFAULT_TIME_WINDOW_HOURS;
  let MAP_WINDOW_HOURS = MAX_TIME_WINDOW_HOURS;
  
  function getChartColors() {
    const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
    return {
      text:         isDark ? '#ecebe6'                   : '#1c1a16',
      grid:         isDark ? 'rgba(255,255,255,0.06)'    : 'rgba(40,30,10,0.08)',
      tooltipBg:    isDark ? '#121217'                   : '#fffdf7',
      tooltipBorder:isDark ? 'rgba(255,255,255,0.12)'    : 'rgba(40,30,10,0.16)',
      accent:       isDark ? '#f59e0b'                   : '#b45309',
      accentBg:     isDark ? 'rgba(245,158,11,0.12)'     : 'rgba(180,83,9,0.1)',
      orange:       isDark ? '#f59e0b'                   : '#b45309',
      orangeBg:     isDark ? 'rgba(245,158,11,0.12)'     : 'rgba(180,83,9,0.1)',
    };
  }

  function updateChartTheme() {
    const c = getChartColors();
    if (state.chart) {
      const sc = state.chart.options.scales;
      if (sc.x) { sc.x.ticks.color = c.text; sc.x.grid.color = c.grid; }
      if (sc.y) {
        sc.y.ticks.color = c.text;
        sc.y.grid.color = c.grid;
        if (sc.y.title) sc.y.title.color = c.text;
      }
      const tp = state.chart.options.plugins.tooltip;
      tp.backgroundColor = c.tooltipBg;
      tp.borderColor = c.tooltipBorder;
      tp.titleColor = c.text;
      tp.bodyColor = c.text;
      state.chart.update();
    }
    if (quickState.chart) {
      const sc = quickState.chart.options.scales;
      if (sc.x) { sc.x.ticks.color = c.text; sc.x.grid.color = c.grid; }
      if (sc.y) {
        sc.y.ticks.color = c.accent;
        sc.y.grid.color = c.grid;
        if (sc.y.title) sc.y.title.color = c.accent;
      }
      if (sc.y1 && sc.y1.title) { sc.y1.ticks.color = c.orange; sc.y1.title.color = c.orange; }
      const tp = quickState.chart.options.plugins;
      tp.legend.labels.color = c.text;
      tp.tooltip.backgroundColor = c.tooltipBg;
      tp.tooltip.borderColor = c.tooltipBorder;
      tp.tooltip.titleColor = c.text;
      tp.tooltip.bodyColor = c.text;
      quickState.chart.update();
    }
    [state.analysisTrendChart, state.analysisMagChart].forEach(chart => {
      if (!chart) return;
      const sc = chart.options.scales || {};
      Object.values(sc).forEach(axis => {
        if (!axis) return;
        if (axis.ticks) axis.ticks.color = c.text;
        if (axis.grid) axis.grid.color = c.grid;
        if (axis.title) axis.title.color = c.text;
      });
      const plugins = chart.options.plugins || {};
      if (plugins.legend?.labels) plugins.legend.labels.color = c.text;
      if (plugins.tooltip) {
        plugins.tooltip.backgroundColor = c.tooltipBg;
        plugins.tooltip.borderColor = c.tooltipBorder;
        plugins.tooltip.titleColor = c.text;
        plugins.tooltip.bodyColor = c.text;
      }
      chart.update();
    });
  }

  function initTheme() {
    const saved = localStorage.getItem('eq-theme') || 'dark';
    document.documentElement.setAttribute('data-theme', saved);
    const btn = document.getElementById('themeToggle');
    if (btn) btn.textContent = saved === 'light' ? 'Dark Mode' : 'Light Mode';
    const toggleBtn = document.getElementById('themeToggle');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        const current = document.documentElement.getAttribute('data-theme') || 'dark';
        const next = current === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', next);
        localStorage.setItem('eq-theme', next);
        toggleBtn.textContent = next === 'light' ? 'Dark Mode' : 'Light Mode';
        updateChartTheme();
      });
    }
  }

  // API endpoint detection
  function getApiEndpoint() {
    const hostname = window.location.hostname;
    if (hostname === 'localhost' || hostname === '127.0.0.1') {
      return 'http://localhost:8000/v1/earthquakes';
    }
    return '/api/earthquakes';
  }

  function dedupeEvents(data) {
    const seen = new Set();
    const output = [];
    (data || []).forEach(d => {
      const t = d.time_iso || (d.time ? d.time.toISOString() : '');
      const place = (d.place || '').toString().trim().toLowerCase().replace(/\s+/g, ' ');
      const lat = Number.isFinite(d.latitude) ? Number(d.latitude).toFixed(4) : '';
      const lon = Number.isFinite(d.longitude) ? Number(d.longitude).toFixed(4) : '';
      const mag = Number.isFinite(d.mag) ? Number(d.mag).toFixed(2) : '';
      const depth = Number.isFinite(d.depth) ? Number(d.depth).toFixed(1) : '';
      // Prefer a content-based signature so duplicates with different ids still collapse.
      const key = `${t}|${place}|${mag}|${depth}|${lat}|${lon}`;
      if (seen.has(key)) return;
      seen.add(key);
      output.push(d);
    });
    return output;
  }

  function cleanRows(rows, options = {}) {
    return options.hideDuplicates === false ? (rows || []) : dedupeEvents(rows);
  }

  const els = {
    minMag: document.getElementById('minMag'),
    minMagValue: document.getElementById('minMagValue'),
    region: document.getElementById('region'),
    chartCanvas: document.getElementById('chart'),
    status: document.getElementById('status'),
    freshness: document.getElementById('dataFreshness'),
    dataSource: document.getElementById('dataSource'),
    map: document.getElementById('earthquakeMap'),
    mapStatus: document.getElementById('mapStatus'),
    mapWindowSlider: document.getElementById('mapWindowSlider'),
    mapWindowDisplay: document.getElementById('mapWindowDisplay'),
    mapPlay: document.getElementById('mapPlay'),
    mapTimeSlider: document.getElementById('mapTimeSlider'),
    mapTimeDisplay: document.getElementById('mapTimeDisplay'),
    mapShowAll: document.getElementById('mapShowAll'),
    mapShape: document.getElementById('mapShape'),
    regionalRiskGrid: document.getElementById('regionalRiskGrid'),
    summaryCount: document.getElementById('summaryCount'),
    summaryStrongest: document.getElementById('summaryStrongest'),
    summaryDeepest: document.getElementById('summaryDeepest'),
    summaryLatest: document.getElementById('summaryLatest'),
    statusWorker: document.getElementById('statusWorker'),
    statusLastRun: document.getElementById('statusLastRun'),
    statusLatestEvent: document.getElementById('statusLatestEvent'),
    statusAlertHealth: document.getElementById('statusAlertHealth'),
    eventDetail: document.getElementById('eventDetail'),
    eventDetailTitle: document.getElementById('eventDetailTitle'),
    eventDetailKicker: document.getElementById('eventDetailKicker'),
    eventDetailGrid: document.getElementById('eventDetailGrid'),
    eventDetailSource: document.getElementById('eventDetailSource'),
    eventDetailClose: document.getElementById('eventDetailClose'),
    hideDuplicates: document.getElementById('hideDuplicates'),
  };
  
  const quickEls = {
    section: document.getElementById('quickQueries'),
    presets: document.getElementById('quickPresetButtons'),
    status: document.getElementById('quickQueryStatus'),
    actions: document.getElementById('quickActions'),
    summary: document.getElementById('quickSummary'),
    clear: document.getElementById('quickClear'),
    exportJson: document.getElementById('quickExportJson'),
    exportCsv: document.getElementById('quickExportCsv'),
    exportXlsx: document.getElementById('quickExportXlsx'),
    apiLink: document.getElementById('quickApiLink'),
    chartContainer: document.getElementById('quickChartContainer'),
    chartCanvas: document.getElementById('quickChart'),
    tableContainer: document.getElementById('quickTableContainer'),
    tableBody: document.getElementById('quickTableBody'),
    previewNote: document.getElementById('quickPreviewNote'),
    prevPage: document.getElementById('quickPrevPage'),
    nextPage: document.getElementById('quickNextPage'),
  };

  const subEls = {
    email: document.getElementById('subEmail'),
    phone: document.getElementById('subPhone'),
    carrier: document.getElementById('subCarrier'),
    deliveryMode: document.getElementById('subDeliveryMode'),
    minMag: document.getElementById('subMinMag'),
    minMagRange: document.getElementById('subMinMagRange'),
    minMagDisplay: document.getElementById('subMinMagDisplay'),
    lat: document.getElementById('subLat'),
    lon: document.getElementById('subLon'),
    radius: document.getElementById('subRadius'),
    radiusSlider: document.getElementById('subRadiusSlider'),
    radiusDisplay: document.getElementById('subRadiusDisplay'),
    map: document.getElementById('subscriptionMap'),
    mapStatus: document.getElementById('subMapStatus'),
    useLocation: document.getElementById('subUseLocation'),
    submit: document.getElementById('subSubmit'),
    status: document.getElementById('subscriptionStatus'),
    preview: document.getElementById('subPreview'),
    presets: Array.from(document.querySelectorAll('.subscription-preset')),
    radiusPresets: Array.from(document.querySelectorAll('.subscription-radius-presets button')),
    areaOptions: Array.from(document.querySelectorAll('.area-option')),
    toolButtons: Array.from(document.querySelectorAll('.sub-tool')),
    clearShape: document.getElementById('subClearShape'),
  };

  // Drawing-tool state for subscription map. activeTool = 'circle' keeps the legacy
  // marker + handle UX; 'rectangle' / 'polygon' use a separate layer for the new shape.
  const subShape = {
    activeTool: 'circle',
    shape: null,
    polygonPoints: [],
    rectangleAnchor: null,
    polygonPreview: null,
    layer: null,
  };

  const analysisEls = {
    run: document.getElementById('analysisRun'),
    saveRun: document.getElementById('analysisSaveRun'),
    model: document.getElementById('analysisModel'),
    region: document.getElementById('analysisRegion'),
    horizon: document.getElementById('analysisHorizon'),
    minMag: document.getElementById('analysisMinMag'),
    lookback: document.getElementById('analysisLookback'),
    trendMetric: document.getElementById('analysisTrendMetric'),
    trendBucket: document.getElementById('analysisTrendBucket'),
    magBin: document.getElementById('analysisMagBin'),
    patternStatus: document.getElementById('analysisPatternStatus'),
    trendChart: document.getElementById('analysisTrendChart'),
    magChart: document.getElementById('analysisMagChart'),
    status: document.getElementById('analysisStatus'),
    expected: document.getElementById('analysisExpected'),
    risk: document.getElementById('analysisRisk'),
    m5: document.getElementById('analysisM5'),
    anomaly: document.getElementById('analysisAnomaly'),
    bands: document.getElementById('analysisBands'),
    explanation: document.getElementById('analysisExplanation'),
    backtestRun: document.getElementById('analysisBacktestRun'),
    backtestStatus: document.getElementById('analysisBacktestStatus'),
    backtestWindows: document.getElementById('backtestWindows'),
    backtestMae: document.getElementById('backtestMae'),
    backtestM5Brier: document.getElementById('backtestM5Brier'),
    backtestM6Brier: document.getElementById('backtestM6Brier'),
    backtestCalibration: document.getElementById('backtestCalibration'),
    backtestList: document.getElementById('backtestWindowsList'),
    historyRefresh: document.getElementById('analysisHistoryRefresh'),
    historyStatus: document.getElementById('analysisHistoryStatus'),
    historyList: document.getElementById('analysisHistoryList'),
  };

  const devStatusEls = {
    refresh: document.getElementById('refreshDeveloperStatus'),
    workerStatus: document.getElementById('devWorkerStatus'),
    workerDetail: document.getElementById('devWorkerDetail'),
    databaseStatus: document.getElementById('devDatabaseStatus'),
    databaseDetail: document.getElementById('devDatabaseDetail'),
    alertsStatus: document.getElementById('devAlertsStatus'),
    alertsDetail: document.getElementById('devAlertsDetail'),
    schemaStatus: document.getElementById('devSchemaStatus'),
    schemaDetail: document.getElementById('devSchemaDetail'),
  };

  const accountEls = {
    status: document.getElementById('accountStatus'),
    formTitle: document.getElementById('accountFormTitle'),
    email: document.getElementById('accountEmail'),
    password: document.getElementById('accountPassword'),
    login: document.getElementById('accountLogin'),
    register: document.getElementById('accountRegister'),
    logout: document.getElementById('accountLogout'),
    refresh: document.getElementById('accountRefresh'),
    rules: document.getElementById('accountRules'),
    activeRules: document.getElementById('accountActiveRules'),
    pausedRules: document.getElementById('accountPausedRules'),
    failedSends: document.getElementById('accountFailedSends'),
    lastDelivery: document.getElementById('accountLastDelivery'),
    deliveryLogs: document.getElementById('accountDeliveryLogs'),
  };
  
  const customEls = { container: document.getElementById('quickCustomBuilder') };
  // Scope the custom builder controls to their container to avoid clashing with dev-tools inputs
  if (customEls.container) {
    customEls.lookback = customEls.container.querySelector('#customLookback');
    customEls.minMag = customEls.container.querySelector('#customMinMag');
    customEls.maxMag = customEls.container.querySelector('#customMaxMag');
    customEls.limit = customEls.container.querySelector('#customLimit');
    customEls.useDates = customEls.container.querySelector('#customUseDates');
    customEls.datesWrap = customEls.container.querySelector('#customDatesWrap');
    customEls.start = customEls.container.querySelector('#customStart');
    customEls.end = customEls.container.querySelector('#customEnd');
    customEls.locationMode = customEls.container.querySelector('#customLocationMode');
    customEls.coordsWrap = customEls.container.querySelector('#customCoordsWrap');
    customEls.lat = customEls.container.querySelector('#customLat');
    customEls.lon = customEls.container.querySelector('#customLon');
    customEls.radiusWrap = customEls.container.querySelector('#customRadiusWrap');
    customEls.radius = customEls.container.querySelector('#customRadius');
    customEls.naturalQuery = customEls.container.querySelector('#naturalQuery');
    customEls.naturalApply = customEls.container.querySelector('#naturalApply');
    customEls.naturalStatus = customEls.container.querySelector('#naturalQueryStatus');
    customEls.runBtn = customEls.container.querySelector('#customRun');
    customEls.status = customEls.container.querySelector('#customStatus');
    customEls.mapContainer = customEls.container.querySelector('#builderMap');
    customEls.shapeStatus = customEls.container.querySelector('#builderShapeStatus');
    customEls.clearShape = customEls.container.querySelector('#builderClearShape');
    customEls.toolButtons = Array.from(customEls.container.querySelectorAll('.builder-tool'));
  }

  const builderMapState = {
    map: null,
    layer: null,
    activeTool: null,
    shape: null, // { type: 'circle'|'rectangle'|'polygon', ... }
    polygonPoints: [],
    polygonPreview: null,
    rectangleAnchor: null,
  };

  const state = {
    data: [],
    regions: [],
    minMag: 2.5,
    region: 'All',
    chartType: 'mag',
    chart: null,
    map: null,
    mapLayer: null,
    mapFocusLayer: null,
    mapFitted: false,
    mapTimelineActive: false,
    mapTimelineIndex: 0,
    mapTimelineTimer: null,
    activeEventId: null,
    baseData: [],
    baseSaved: false,
    activeQueryLabel: null,
    hideDuplicates: false,
    markerShape: (typeof localStorage !== 'undefined' && localStorage.getItem('eq-marker-shape')) || 'circle',
    lastPrediction: null,
    analysisTrendChart: null,
    analysisMagChart: null,
  };
  
  const quickState = {
    rows: [],
    chart: null,
    lastUrl: '',
    preset: null,
    limit: null,
    page: 0,
    pageSize: 10,
  };

  function setStatus(msg) {
    if (els.status) els.status.textContent = msg || '';
  }

  function setDataSource(label, tone = 'neutral') {
    if (!els.dataSource) return;
    // The database is the normal path; only call out fallbacks.
    els.dataSource.textContent = label && tone !== 'ok' ? `Source: ${label}` : '';
    els.dataSource.dataset.tone = tone;
  }

  function extractRegion(place) {
    if (!place) return 'Unknown';
    let region = String(place).split(',').slice(-1)[0].trim();
    region = region.replace(/\s*region$/i, '');
    return region || 'Unknown';
  }

  function parseV1Time(value) {
    if (!value) return null;
    const s = String(value).trim();
    if (!s) return null;
    // Normalize "YYYY-MM-DD HH:MM:SS+00:00" to ISO format.
    const normalized = s.includes('T') ? s : s.replace(' ', 'T');
    const t = new Date(normalized);
    if (!Number.isNaN(t.getTime())) return t;
    return null;
  }

  function relativeAge(fromDate, toDate = new Date()) {
    const ms = Math.max(0, toDate - fromDate);
    const minutes = Math.floor(ms / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  }

  function updateFreshness(data) {
    if (!els.freshness) return;
    const rows = (data || []).filter(d => d.time && !Number.isNaN(d.time.getTime()));
    if (rows.length === 0) {
      els.freshness.textContent = 'Loaded just now; no events in the selected window.';
      els.freshness.classList.remove('stale');
      return;
    }
    const latestEvent = rows.reduce((latest, row) => (row.time > latest ? row.time : latest), rows[0].time);
    const latestUpdate = rows.reduce((latest, row) => {
      const candidate = row.lastUpdated && !Number.isNaN(row.lastUpdated.getTime()) ? row.lastUpdated : row.time;
      return candidate > latest ? candidate : latest;
    }, rows[0].lastUpdated || rows[0].time);
    els.freshness.textContent =
      `Loaded just now; latest event ${relativeAge(latestEvent)}, latest update ${relativeAge(latestUpdate)}.`;
    els.freshness.title = `Latest event: ${latestEvent.toISOString()} | Latest update: ${latestUpdate.toISOString()}`;
    els.freshness.classList.toggle('stale', Date.now() - latestUpdate.getTime() > 2 * 60 * 60 * 1000);
  }

  function parseDataFromV1CSV(csvText) {
    const parsed = Papa.parse(csvText, { header: true, dynamicTyping: true });
    const rows = (parsed.data || []).filter(r => r.time_utc && r.best_mag != null && r.best_depth_km != null);
    const data = rows.map(r => {
      const t = parseV1Time(r.time_utc);
      return {
        time: t,
        mag: Number(r.best_mag),
        depth: Number(r.best_depth_km),
        place: r.place,
        region: extractRegion(r.place),
        v1_id: r.v1_id,
        sourceEventId: r.canonical_src_event_id || r.src_event_id || r.v1_id,
        lastUpdated: parseV1Time(r.last_updated),
        latitude: Number.isFinite(Number(r.latitude)) ? Number(r.latitude) : null,
        longitude: Number.isFinite(Number(r.longitude)) ? Number(r.longitude) : null,
      };
    }).filter(d => d.time && !Number.isNaN(d.time.getTime()));
    const cleaned = cleanRows(data);
    cleaned.sort((a, b) => a.time - b.time);
    return cleaned;
  }

  function parseDataFromUSGSCSV(csvText) {
    const parsed = Papa.parse(csvText, { header: true, dynamicTyping: true });
    const rows = (parsed.data || []).filter(r => r.time && r.mag != null && r.latitude != null && r.longitude != null);
    const data = rows.map(r => {
      const t = parseV1Time(r.time);
      return {
        time: t,
        mag: Number(r.mag),
        depth: r.depth != null ? Number(r.depth) : null,
        place: r.place || 'Unknown location',
        region: extractRegion(r.place),
        v1_id: r.id || null,
        sourceEventId: r.id || null,
        lastUpdated: parseV1Time(r.updated),
        latitude: Number.isFinite(Number(r.latitude)) ? Number(r.latitude) : null,
        longitude: Number.isFinite(Number(r.longitude)) ? Number(r.longitude) : null,
      };
    }).filter(d => d.time && !Number.isNaN(d.time.getTime()) && Number.isFinite(d.mag));
    const cleaned = cleanRows(data);
    cleaned.sort((a, b) => a.time - b.time);
    return cleaned;
  }
  
  function parseDataFromGeoJSON(geojson) {
    const features = geojson.features || [];
    const data = features.map(f => {
      const props = f.properties || {};
      // Use best_depth_km from properties, not from coordinates
      // Coordinates are [longitude, latitude] - depth is in properties
      const depth = props.best_depth_km != null ? Number(props.best_depth_km) : null;
      return {
        time: new Date(props.time_utc),
        mag: props.best_mag != null ? Number(props.best_mag) : null,
        depth: depth,
        place: props.place,
        region: extractRegion(props.place),
        v1_id: props.v1_id || props.id || f.id || null,
        sourceEventId: props.canonical_src_event_id || props.src_event_id || f.id || null,
        lastUpdated: parseV1Time(props.last_updated),
        latitude: Number.isFinite(Number(f.geometry?.coordinates?.[1])) ? Number(f.geometry.coordinates[1]) : null,
        longitude: Number.isFinite(Number(f.geometry?.coordinates?.[0])) ? Number(f.geometry.coordinates[0]) : null,
      };
    }).filter(d => {
      return !Number.isNaN(d.time.getTime()) &&
             d.mag != null &&
             Number.isFinite(d.mag);
    });
    const cleaned = cleanRows(data);
    cleaned.sort((a, b) => a.time - b.time);
    return cleaned;
  }

  function parseDataFromUSGSGeoJSON(geojson) {
    const features = geojson.features || [];
    const data = features.map(f => {
      const props = f.properties || {};
      const coords = Array.isArray(f.geometry?.coordinates) ? f.geometry.coordinates : [];
      const t = props.time ? new Date(props.time) : null;
      return {
        time: t,
        mag: props.mag != null ? Number(props.mag) : null,
        depth: coords[2] != null ? Number(coords[2]) : null,
        place: props.place || 'Unknown location',
        region: extractRegion(props.place),
        v1_id: f.id || props.code || null,
        sourceEventId: f.id || props.code || null,
        lastUpdated: props.updated ? new Date(props.updated) : null,
        latitude: Number.isFinite(Number(coords[1])) ? Number(coords[1]) : null,
        longitude: Number.isFinite(Number(coords[0])) ? Number(coords[0]) : null,
      };
    }).filter(d => d.time && !Number.isNaN(d.time.getTime()) && Number.isFinite(d.mag));
    const cleaned = cleanRows(data);
    cleaned.sort((a, b) => a.time - b.time);
    return cleaned;
  }

  function parseDataFromJSON(json) {
    const rows = json.data || [];
    const data = rows.map(r => ({
      time: new Date(r.time_utc),
      mag: r.best_mag != null ? Number(r.best_mag) : null,
      depth: r.best_depth_km != null ? Number(r.best_depth_km) : null,
      place: r.place || 'Unknown location',
      region: extractRegion(r.place),
      v1_id: r.v1_id || null,
      sourceEventId: r.canonical_src_event_id || r.src_event_id || r.v1_id || null,
      lastUpdated: parseV1Time(r.last_updated),
      latitude: Number.isFinite(Number(r.latitude)) ? Number(r.latitude) : null,
      longitude: Number.isFinite(Number(r.longitude)) ? Number(r.longitude) : null,
    })).filter(d => {
      return !Number.isNaN(d.time.getTime()) &&
             d.mag != null &&
             Number.isFinite(d.mag);
    });
    data.sort((a, b) => a.time - b.time);
    return data;
  }

  function uniqueRegions(data) {
    const set = new Set();
    data.forEach(d => set.add(d.region || 'Unknown'));
    return ['All', ...Array.from(set).sort((a, b) => a.localeCompare(b))];
  }

  function filterData() {
    const minMag = state.minMag;
    const region = state.region;
    let filtered = state.data.filter(d => d.mag >= minMag);
    if (region && region !== 'All') filtered = filtered.filter(d => d.region === region);
    return cleanRows(filtered, { hideDuplicates: state.hideDuplicates });
  }

  function fmtTime(d) {
    // e.g., Jan 02, 2025 13:45
    return d.toLocaleString(undefined, {
      month: 'short', day: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: false,
    });
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function getEventIdFromHash() {
    const raw = window.location.hash.replace(/^#/, '');
    const params = new URLSearchParams(raw);
    return params.get('event');
  }

  function getEventLocationFromHash() {
    const raw = window.location.hash.replace(/^#/, '');
    const params = new URLSearchParams(raw);
    const lat = Number(params.get('lat'));
    const lon = Number(params.get('lon'));
    return Number.isFinite(lat) && Number.isFinite(lon)
      ? { latitude: lat, longitude: lon }
      : null;
  }

  function eventSourceUrl(event) {
    const id = event?.sourceEventId || event?.v1_id;
    if (!id) return '';
    if (String(id).startsWith('us') || String(id).startsWith('ak') || String(id).startsWith('hv') || String(id).startsWith('nc')) {
      return `https://earthquake.usgs.gov/earthquakes/eventpage/${encodeURIComponent(id)}`;
    }
    return '';
  }

  function findEventById(id) {
    if (!id) return null;
    const matches = d => String(d.v1_id) === String(id) || String(d.sourceEventId) === String(id);
    return (state.data || []).find(matches) ||
      (quickState.rows || []).find(matches) ||
      null;
  }

  function findEventForHash(id) {
    const event = findEventById(id);
    if (event) return event;
    const hashLocation = getEventLocationFromHash();
    return hashLocation
      ? { v1_id: id, place: 'Selected globe event', ...hashLocation }
      : null;
  }

  function detailCell(label, value) {
    return `<div class="event-detail-cell"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value ?? '-')}</strong></div>`;
  }

  function aftershockRadiusKm(mag) {
    // Wells & Coppersmith-ish: rupture length grows ~10^(0.5*(M-4)) km, scaled gently.
    if (!Number.isFinite(mag)) return 50;
    return Math.min(400, Math.max(30, 10 * Math.pow(10, 0.5 * (mag - 4))));
  }

  function aftershockWindowHours(mag) {
    // Omori-style decay practical window — 7d for M5, scaling up; cap at 60d.
    if (!Number.isFinite(mag)) return 168;
    return Math.min(60 * 24, 24 * Math.pow(2, Math.max(0, mag - 4)));
  }

  function eventDistanceKm(a, b) {
    if (!Number.isFinite(Number(a?.latitude)) || !Number.isFinite(Number(a?.longitude))) return Infinity;
    if (!Number.isFinite(Number(b?.latitude)) || !Number.isFinite(Number(b?.longitude))) return Infinity;
    const toRad = (v) => Number(v) * Math.PI / 180;
    const lat1 = toRad(a.latitude);
    const lat2 = toRad(b.latitude);
    const dlat = toRad(b.latitude - a.latitude);
    const dlon = toRad(b.longitude - a.longitude);
    const h = Math.sin(dlat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dlon / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  function computeAftershocks(event, allRows) {
    const mag = Number(event?.mag);
    if (!event?.time || !Number.isFinite(mag) || mag < 4.5) return null;
    const radiusKm = aftershockRadiusKm(mag);
    const windowMs = aftershockWindowHours(mag) * 3600 * 1000;
    const endTime = new Date(event.time.getTime() + windowMs);
    const aftershocks = [];
    (allRows || []).forEach(row => {
      if (!row || row === event) return;
      if (!row.time || row.time <= event.time || row.time > endTime) return;
      if (!Number.isFinite(Number(row.mag))) return;
      if (Number(row.mag) >= mag) return; // exclude same-or-larger (not aftershocks)
      const distance = eventDistanceKm(event, row);
      if (!Number.isFinite(distance) || distance > radiusKm) return;
      aftershocks.push({ ...row, distance });
    });
    aftershocks.sort((a, b) => b.time - a.time);
    const bands = { m5: 0, m4: 0, m3: 0, m2: 0, lower: 0 };
    let strongest = null;
    aftershocks.forEach(a => {
      const m = Number(a.mag);
      if (m >= 5) bands.m5 += 1;
      else if (m >= 4) bands.m4 += 1;
      else if (m >= 3) bands.m3 += 1;
      else if (m >= 2) bands.m2 += 1;
      else bands.lower += 1;
      if (!strongest || m > Number(strongest.mag)) strongest = a;
    });
    return {
      count: aftershocks.length,
      strongest,
      bands,
      radiusKm,
      windowHours: aftershockWindowHours(mag),
      events: aftershocks.slice(0, 6),
    };
  }

  function detailDataLag(event) {
    if (!event?.time) return '';
    if (!event.lastUpdated || Number.isNaN(event.lastUpdated.getTime())) return 'No revision recorded.';
    const ms = event.lastUpdated.getTime() - event.time.getTime();
    if (ms <= 60 * 1000) return 'No revision recorded.';
    const hours = ms / 3600000;
    if (hours < 24) return `Revised ${hours.toFixed(1)}h after first reported`;
    return `Revised ${(hours / 24).toFixed(1)}d after first reported`;
  }

  function renderAftershockPanel(event) {
    const allRows = Array.isArray(state.data) ? state.data : [];
    const summary = computeAftershocks(event, allRows);
    const lag = detailDataLag(event);
    if (!summary) {
      return `
        <div class="aftershock-panel">
          <div class="aftershock-head">
            <strong>Aftershock & revision history</strong>
            <span class="muted">M&lt;4.5 — not classified as mainshock.</span>
          </div>
          <div class="muted">${escapeHtml(lag)}</div>
        </div>
      `;
    }
    const radiusTxt = `${summary.radiusKm.toFixed(0)} km`;
    const windowTxt = summary.windowHours >= 48 ? `${(summary.windowHours / 24).toFixed(1)}d` : `${summary.windowHours.toFixed(0)}h`;
    const bands = summary.bands;
    const strongestMag = summary.strongest ? Number(summary.strongest.mag) : null;
    const bandRow = [
      bands.m5 ? `<span class="aftershock-pill m5">${bands.m5} × M5+</span>` : '',
      bands.m4 ? `<span class="aftershock-pill m4">${bands.m4} × M4-4.9</span>` : '',
      bands.m3 ? `<span class="aftershock-pill m3">${bands.m3} × M3-3.9</span>` : '',
      bands.m2 ? `<span class="aftershock-pill m2">${bands.m2} × M2-2.9</span>` : '',
      bands.lower ? `<span class="aftershock-pill">${bands.lower} × &lt;M2</span>` : '',
    ].filter(Boolean).join('');
    const list = summary.events.map(a => {
      const m = Number(a.mag);
      return `<li><strong>M ${Number.isFinite(m) ? m.toFixed(1) : '?'}</strong> ${escapeHtml(a.place || '')} <span class="muted">${escapeHtml(fmtTime(a.time))} · ${a.distance.toFixed(0)} km</span></li>`;
    }).join('');
    return `
      <div class="aftershock-panel">
        <div class="aftershock-head">
          <strong>Aftershock & revision history</strong>
          <span class="muted">Within ${radiusTxt} of mainshock, ${windowTxt} after origin.</span>
        </div>
        <div class="aftershock-summary">
          <div class="aftershock-count">
            <span class="summary-label">Aftershocks in loaded data</span>
            <strong>${summary.count}</strong>
          </div>
          <div class="aftershock-bands">${bandRow || '<span class="muted">None detected in current data window.</span>'}</div>
        </div>
        ${summary.strongest ? `<div class="muted">Strongest aftershock so far: M ${Number.isFinite(strongestMag) ? strongestMag.toFixed(1) : '?'} ${escapeHtml(summary.strongest.place || '')} at ${escapeHtml(fmtTime(summary.strongest.time))}.</div>` : ''}
        ${list ? `<ul class="aftershock-list">${list}</ul>` : ''}
        <div class="muted aftershock-lag">${escapeHtml(lag)}. USGS revises earthquake data days or weeks after first report — counts may grow as new events stream in.</div>
      </div>
    `;
  }

  function renderEventDetail(event) {
    if (!els.eventDetail || !els.eventDetailGrid || !els.eventDetailTitle) return;
    if (!event) {
      els.eventDetail.style.display = 'none';
      return;
    }
    const mag = Number.isFinite(Number(event.mag)) ? `M ${Number(event.mag).toFixed(1)}` : 'M ?';
    els.eventDetailTitle.textContent = `${mag} ${event.place || 'Unknown location'}`;
    if (els.eventDetailKicker) els.eventDetailKicker.textContent = event.v1_id ? `Event ${event.v1_id}` : 'Event Detail';
    const sourceUrl = eventSourceUrl(event);
    if (els.eventDetailSource) {
      els.eventDetailSource.href = sourceUrl || '#';
      els.eventDetailSource.style.display = sourceUrl ? 'inline-flex' : 'none';
    }
    els.eventDetailGrid.innerHTML = [
      detailCell('Time', event.time ? fmtTime(event.time) : '-'),
      detailCell('Last Updated', event.lastUpdated ? fmtTime(event.lastUpdated) : '-'),
      detailCell('Magnitude', Number.isFinite(Number(event.mag)) ? Number(event.mag).toFixed(1) : '-'),
      detailCell('Depth', Number.isFinite(Number(event.depth)) ? `${Number(event.depth).toFixed(1)} km` : '-'),
      detailCell('Latitude', Number.isFinite(Number(event.latitude)) ? Number(event.latitude).toFixed(4) : '-'),
      detailCell('Longitude', Number.isFinite(Number(event.longitude)) ? Number(event.longitude).toFixed(4) : '-'),
      detailCell('Region', event.region || '-'),
      detailCell('ID', event.v1_id || '-'),
    ].join('') + renderAftershockPanel(event);
    els.eventDetail.style.display = 'block';
    els.eventDetail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function focusEventOnMap(event) {
    const map = ensureMap();
    if (!map || !event) return;
    const lat = Number(event.latitude);
    const lon = Number(event.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

    const applyFocus = () => {
      map.invalidateSize();
      if (state.mapFocusLayer) {
        state.map.removeLayer(state.mapFocusLayer);
        state.mapFocusLayer = null;
      }
      const mag = Number(event.mag);
      const label = Number.isFinite(mag) ? `M ${mag.toFixed(1)}` : 'Selected event';
      const marker = createQuakeMarker(lat, lon, Number.isFinite(mag) ? mag : 5, {
        radius: 18,
        className: 'quake-marker focused-quake-marker',
        strokeWidth: 3,
        fillOpacity: 0.92,
      }).addTo(map);
      marker.bindPopup(`
        <div class="quake-popup">
          <strong>${escapeHtml(label)} ${escapeHtml(event.place || 'Selected globe event')}</strong>
          ${event.time ? `<div>${escapeHtml(fmtTime(event.time))}</div>` : ''}
          <div>${escapeHtml(lat.toFixed(4))}, ${escapeHtml(lon.toFixed(4))}</div>
        </div>
      `).openPopup();
      state.mapFocusLayer = marker;
      map.flyTo([lat, lon], Math.max(map.getZoom(), 6), { animate: true, duration: 0.8 });
    };

    setTimeout(applyFocus, 120);
  }

  function openEventDetail(id, updateHash = true) {
    state.activeEventId = id;
    const mapTab = document.querySelector('.tab-btn[data-tab="map"]');
    if (mapTab && !mapTab.classList.contains('active')) mapTab.click();
    const event = findEventForHash(id);
    renderEventDetail(event);
    focusEventOnMap(event);
    if (updateHash && id) {
      history.replaceState(null, '', `#event=${encodeURIComponent(id)}`);
    }
  }

  function closeEventDetail() {
    state.activeEventId = null;
    if (els.eventDetail) els.eventDetail.style.display = 'none';
    if (state.map && state.mapFocusLayer) {
      state.map.removeLayer(state.mapFocusLayer);
      state.mapFocusLayer = null;
    }
    if (window.location.hash.startsWith('#event=')) {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }
  
  function cloneDataset(data) {
    return (data || []).map(d => ({
      ...d,
      time: new Date(d.time),
      lastUpdated: d.lastUpdated ? new Date(d.lastUpdated) : null,
      sourceEventId: d.sourceEventId || null,
      latitude: Number.isFinite(Number(d.latitude)) ? Number(d.latitude) : null,
      longitude: Number.isFinite(Number(d.longitude)) ? Number(d.longitude) : null,
    }));
  }
  
  function refreshRegionOptions(data) {
    const regions = uniqueRegions(data);
    state.regions = regions;
    if (els.region) {
      const current = state.region;
      els.region.innerHTML = '';
      regions.forEach(r => {
        const opt = document.createElement('option');
        opt.value = r;
        opt.textContent = r;
        els.region.appendChild(opt);
      });
      if (regions.includes(current)) {
        els.region.value = current;
      } else {
        state.region = 'All';
        els.region.value = 'All';
      }
    }
    syncAnalysisRegions();
  }

  function syncAnalysisRegions() {
    if (!analysisEls.region) return;
    const current = analysisEls.region.value || 'All';
    analysisEls.region.innerHTML = '';
    (state.regions.length ? state.regions : ['All']).forEach(region => {
      const opt = document.createElement('option');
      opt.value = region;
      opt.textContent = region === 'All' ? 'All regions' : region;
      analysisEls.region.appendChild(opt);
    });
    analysisEls.region.value = state.regions.includes(current) ? current : 'All';
  }
  
  function setMainData(data, label) {
    state.data = (data || []).slice().sort((a, b) => a.time - b.time);
    refreshRegionOptions(state.data);
    updateChart();
    renderAnalysisPatterns();
    updateFreshness(state.data);
    const msg = label ? `Showing ${state.data.length} events (${label})` : `Showing ${state.data.length} events`;
    setStatus(msg);
  }
  
  const QUICK_PRESETS = [
    {
      id: 'latest24',
      label: 'Last 24 Hours',
      detail: 'Worldwide, cap 300',
      buildParams: () => {
        const end = new Date();
        const start = new Date(end.getTime() - 24 * 60 * 60 * 1000);
        return { start: start.toISOString(), end: end.toISOString(), limit: '300', format: 'geojson' };
      }
    },
    {
      id: 'mag5',
      label: 'M>=5 (48h)',
      detail: 'Worldwide strong quakes',
      buildParams: () => {
        const end = new Date();
        const start = new Date(end.getTime() - 48 * 60 * 60 * 1000);
        return { start: start.toISOString(), end: end.toISOString(), minmag: '5', limit: '500', format: 'geojson' };
      }
    },
    {
      id: 'northAmerica',
      label: 'North America (72h)',
      detail: '3,500 km radius',
      buildParams: () => {
        const end = new Date();
        const start = new Date(end.getTime() - 72 * 60 * 60 * 1000);
        return {
          start: start.toISOString(),
          end: end.toISOString(),
          lat: '39.0',
          lon: '-98.0',
          radius_km: '3500',
          limit: '500',
          format: 'geojson'
        };
      }
    },
    {
      id: 'apac',
      label: 'Asia-Pacific (7d)',
      detail: 'Within 5,000 km of Tokyo',
      buildParams: () => {
        const end = new Date();
        const start = new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000);
        return {
          start: start.toISOString(),
          end: end.toISOString(),
          lat: '35.6762',
          lon: '139.6503',
          radius_km: '5000',
          limit: '600',
          format: 'geojson'
        };
      }
    },
    {
      id: 'nearMe',
      label: 'Near Me (500 km)',
      detail: 'Needs location, last 48h',
      requiresGeo: true,
      buildParams: (coords) => {
        if (!coords) return null;
        const end = new Date();
        const start = new Date(end.getTime() - 48 * 60 * 60 * 1000);
        return {
          start: start.toISOString(),
          end: end.toISOString(),
          lat: coords.latitude.toFixed(4),
          lon: coords.longitude.toFixed(4),
          radius_km: '500',
          limit: '400',
          format: 'geojson'
        };
      }
    }
  ];
  
  function setQuickStatus(msg, isError) {
    if (!quickEls.status) return;
    quickEls.status.textContent = msg || '';
    quickEls.status.style.color = isError ? 'var(--danger)' : 'var(--muted)';
  }
  
  function setCustomStatus(msg, isError) {
    if (!customEls.status) return;
    customEls.status.textContent = msg || '';
    customEls.status.style.color = isError ? 'var(--danger)' : 'var(--muted)';
  }

  function setNaturalStatus(msg, isError) {
    if (!customEls.naturalStatus) return;
    customEls.naturalStatus.textContent = msg || '';
    customEls.naturalStatus.style.color = isError ? 'var(--danger)' : 'var(--muted)';
  }

  function setSubscriptionStatus(msg, tone) {
    if (!subEls.status) return;
    subEls.status.textContent = msg || '';
    subEls.status.classList.remove('ok', 'error', 'loading');
    if (tone === true || tone === 'error') {
      subEls.status.classList.add('error');
    } else if (tone === 'ok') {
      subEls.status.classList.add('ok');
    } else if (tone === 'loading') {
      subEls.status.classList.add('loading');
    }
  }

  function getSubscribeEndpoint() {
    const hostname = window.location.hostname;
    if (hostname === 'localhost' || hostname === '127.0.0.1') return '/api/subscribe';
    return '/api/subscribe';
  }

  function optionalNumber(input) {
    const value = input?.value?.trim();
    if (!value) return '';
    const n = Number(value);
    return Number.isFinite(n) ? n : '';
  }

  function initSubscriptions() {
    if (!subEls.submit) return;
    let areaMode = 'worldwide';
    let subMap = null;
    let subMarker = null;
    let subCircle = null;
    let subRadiusHandle = null;

    const setMapStatus = (message) => {
      if (subEls.mapStatus) subEls.mapStatus.textContent = message || '';
    };

    const updateRadiusDisplay = () => {
      const radius = Number(subEls.radius?.value || subEls.radiusSlider?.value || 500);
      if (subEls.radiusDisplay) subEls.radiusDisplay.textContent = `${Number.isFinite(radius) ? Math.round(radius) : 500} km`;
      if (subEls.radiusSlider && Number.isFinite(radius)) subEls.radiusSlider.value = String(Math.min(5000, Math.max(25, radius)));
    };

    const radiusHandleLatLng = (lat, lon, radiusKm) => {
      return [Number(lat) + Number(radiusKm || 500) / 111, Number(lon)];
    };

    const distanceKm = (a, b) => {
      const toRad = (value) => Number(value) * Math.PI / 180;
      const lat1 = toRad(a.lat);
      const lat2 = toRad(b.lat);
      const dlat = toRad(b.lat - a.lat);
      const dlon = toRad(b.lng - a.lng);
      const h = Math.sin(dlat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dlon / 2) ** 2;
      return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    };

    const clearSubscriptionCircle = () => {
      if (!subMap) return;
      if (subMarker) {
        subMap.removeLayer(subMarker);
        subMarker = null;
      }
      if (subCircle) {
        subMap.removeLayer(subCircle);
        subCircle = null;
      }
      if (subRadiusHandle) {
        subMap.removeLayer(subRadiusHandle);
        subRadiusHandle = null;
      }
    };

    const updateSubscriptionCircle = () => {
      if (!subMap || typeof L === 'undefined') return;
      const lat = Number(subEls.lat?.value);
      const lon = Number(subEls.lon?.value);
      const radius = Number(subEls.radius?.value || 500);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        clearSubscriptionCircle();
        return;
      }
      const latLng = [lat, lon];
      if (!subMarker) {
        subMarker = L.marker(latLng, { draggable: true }).addTo(subMap);
        subMarker.on('dragend', () => {
          const next = subMarker.getLatLng();
          setSubscriptionLocation(next.lat, next.lng, subEls.radius?.value || 500, false);
          setSubscriptionStatus('Alert area moved.', 'ok');
        });
      }
      subMarker.setLatLng(latLng);
      if (!subCircle) {
        subCircle = L.circle(latLng, {
          radius: radius * 1000,
          color: '#f59e0b',
          weight: 2,
          fillColor: '#f59e0b',
          fillOpacity: 0.14,
        }).addTo(subMap);
      }
      subCircle.setLatLng(latLng);
      subCircle.setRadius(radius * 1000);
      const handleLatLng = radiusHandleLatLng(lat, lon, radius);
      if (!subRadiusHandle) {
        subRadiusHandle = L.marker(handleLatLng, {
          draggable: true,
          icon: L.divIcon({
            className: 'subscription-radius-handle',
            html: '<span></span>',
            iconSize: [22, 22],
            iconAnchor: [11, 11],
          }),
        }).addTo(subMap);
        subRadiusHandle.on('mousedown', () => {
          if (subMap) subMap.dragging.disable();
        });
        subRadiusHandle.on('drag', () => {
          const next = subRadiusHandle.getLatLng();
          const center = {
            lat: Number(subEls.lat?.value),
            lng: Number(subEls.lon?.value),
          };
          if (!Number.isFinite(center.lat) || !Number.isFinite(center.lng)) return;
          const nextRadius = Math.max(25, Math.min(5000, Math.round(distanceKm(center, next) / 25) * 25));
          if (subEls.radius) subEls.radius.value = String(nextRadius);
          updateRadiusDisplay();
          subCircle.setRadius(nextRadius * 1000);
          setMapStatus(`Radius resized to ${nextRadius} km.`);
          updateSubscriptionPreview();
        });
        subRadiusHandle.on('dragend', () => {
          if (subMap) subMap.dragging.enable();
          updateSubscriptionCircle();
        });
      }
      subRadiusHandle.setLatLng(handleLatLng);
      setMapStatus(`Alert circle centered at ${Number(lat).toFixed(3)}, ${Number(lon).toFixed(3)} with ${Math.round(radius)} km radius.`);
    };

    const setSubscriptionLocation = (lat, lon, radius = null, pan = true) => {
      if (subEls.lat) subEls.lat.value = Number(lat).toFixed(4);
      if (subEls.lon) subEls.lon.value = Number(lon).toFixed(4);
      if (subEls.radius && radius != null) subEls.radius.value = String(Math.round(Number(radius)));
      if (subEls.radius && !subEls.radius.value) subEls.radius.value = '500';
      setAreaMode('nearby', false);
      updateRadiusDisplay();
      updateSubscriptionCircle();
      if (pan && subMap) subMap.setView([Number(lat), Number(lon)], Math.max(subMap.getZoom(), 4));
    };

    const clearSubShape = () => {
      if (subShape.layer) subShape.layer.clearLayers();
      if (subShape.polygonPreview) {
        subShape.polygonPreview.remove();
        subShape.polygonPreview = null;
      }
      subShape.shape = null;
      subShape.polygonPoints = [];
      subShape.rectangleAnchor = null;
    };

    const setActiveSubTool = (tool) => {
      subShape.activeTool = tool;
      subShape.polygonPoints = [];
      subShape.rectangleAnchor = null;
      if (subShape.polygonPreview) {
        subShape.polygonPreview.remove();
        subShape.polygonPreview = null;
      }
      subEls.toolButtons.forEach(btn => {
        btn.classList.toggle('active', btn.dataset.subTool === tool);
      });
      if (subMap?.getContainer) {
        subMap.getContainer().style.cursor = (tool === 'rectangle' || tool === 'polygon') ? 'crosshair' : '';
      }
      if (tool === 'rectangle') setMapStatus('Click two opposite corners to draw a rectangle.');
      else if (tool === 'polygon') setMapStatus('Click to add vertices. Double-click to close the polygon.');
      else setMapStatus('Click the map to set the circle center, then drag the radius handle.');
    };

    const drawSubRectangle = (cornerA, cornerB) => {
      if (!subShape.layer) return;
      subShape.layer.clearLayers();
      const minLat = Math.min(cornerA.lat, cornerB.lat);
      const maxLat = Math.max(cornerA.lat, cornerB.lat);
      const minLon = Math.min(cornerA.lng, cornerB.lng);
      const maxLon = Math.max(cornerA.lng, cornerB.lng);
      L.rectangle([[minLat, minLon], [maxLat, maxLon]], {
        color: '#f59e0b', weight: 2, fillColor: '#f59e0b', fillOpacity: 0.14,
      }).addTo(subShape.layer);
      subShape.shape = { type: 'rectangle', bbox: { minLat, minLon, maxLat, maxLon } };
      setMapStatus(`Rectangle alert area set (${(maxLat - minLat).toFixed(1)}° × ${(maxLon - minLon).toFixed(1)}°).`);
      updateSubscriptionPreview();
    };

    const updateSubPolygonPreview = (points) => {
      if (subShape.polygonPreview) subShape.polygonPreview.remove();
      if (!subMap || points.length < 2) {
        subShape.polygonPreview = null;
        return;
      }
      subShape.polygonPreview = L.polyline(
        points.map(p => [p.lat, p.lon]),
        { color: '#f59e0b', weight: 2, dashArray: '4 6' }
      ).addTo(subMap);
    };

    const finalizeSubPolygon = () => {
      if (!subShape.layer || subShape.polygonPoints.length < 3) return;
      subShape.layer.clearLayers();
      L.polygon(
        subShape.polygonPoints.map(p => [p.lat, p.lon]),
        { color: '#f59e0b', weight: 2, fillColor: '#f59e0b', fillOpacity: 0.14 }
      ).addTo(subShape.layer);
      subShape.shape = { type: 'polygon', points: subShape.polygonPoints.slice() };
      if (subShape.polygonPreview) { subShape.polygonPreview.remove(); subShape.polygonPreview = null; }
      setMapStatus(`Polygon alert area set (${subShape.polygonPoints.length} vertices).`);
      updateSubscriptionPreview();
    };

    const ensureSubscriptionMap = () => {
      if (!subEls.map || typeof L === 'undefined') return null;
      if (subMap) return subMap;
      subMap = L.map(subEls.map, { scrollWheelZoom: false }).setView([20, 0], 2);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 18,
        attribution: '&copy; OpenStreetMap contributors',
      }).addTo(subMap);
      subShape.layer = L.layerGroup().addTo(subMap);
      subMap.on('click', (event) => {
        if (subShape.activeTool === 'rectangle') {
          if (!subShape.rectangleAnchor) {
            subShape.rectangleAnchor = event.latlng;
            setMapStatus('Click the opposite corner to finish the rectangle.');
            return;
          }
          drawSubRectangle(subShape.rectangleAnchor, event.latlng);
          subShape.rectangleAnchor = null;
          clearSubscriptionCircle();
          return;
        }
        if (subShape.activeTool === 'polygon') {
          subShape.polygonPoints.push({ lat: event.latlng.lat, lon: event.latlng.lng });
          updateSubPolygonPreview(subShape.polygonPoints);
          setMapStatus(`Vertex ${subShape.polygonPoints.length} added. Double-click to close.`);
          clearSubscriptionCircle();
          return;
        }
        // Default circle tool — original behavior.
        clearSubShape();
        setSubscriptionLocation(event.latlng.lat, event.latlng.lng, subEls.radius?.value || 500);
        setSubscriptionStatus('Alert area selected from map.', 'ok');
      });
      subMap.on('dblclick', (event) => {
        if (subShape.activeTool !== 'polygon') return;
        L.DomEvent.stopPropagation(event);
        if (subShape.polygonPoints.length >= 3) finalizeSubPolygon();
      });
      return subMap;
    };

    const updateSubscriptionPreview = () => {
      if (!subEls.preview) return;
      const mag = Number(subEls.minMag?.value || 5.5).toFixed(1);
      const hasArea = subEls.lat?.value && subEls.lon?.value && subEls.radius?.value;
      const timing = subEls.deliveryMode?.value === 'daily'
        ? ' in a daily email digest'
        : (subEls.deliveryMode?.value === 'weekly' ? ' in a weekly email digest' : '');
      if (areaMode === 'nearby' || hasArea) {
        const radius = subEls.radius?.value || '500';
        subEls.preview.textContent = hasArea
          ? `You will receive alerts${timing} for M${mag} and above within ${radius} km of ${subEls.lat.value}, ${subEls.lon.value}.`
          : `You will receive alerts${timing} for M${mag} and above near you once location is added.`;
      } else {
        subEls.preview.textContent = `You will receive worldwide alerts${timing} for M${mag} and above.`;
      }
    };
    const setAreaMode = (mode, clearLocation = true) => {
      areaMode = mode === 'nearby' ? 'nearby' : 'worldwide';
      subEls.areaOptions.forEach(btn => btn.classList.toggle('active', btn.dataset.area === areaMode));
      if (areaMode === 'worldwide' && clearLocation) {
        if (subEls.lat) subEls.lat.value = '';
        if (subEls.lon) subEls.lon.value = '';
        if (subEls.radius) subEls.radius.value = '';
      } else if (areaMode === 'nearby' && subEls.radius && !subEls.radius.value) {
        subEls.radius.value = '500';
      }
      updateRadiusDisplay();
      updateSubscriptionCircle();
      updateSubscriptionPreview();
      if (areaMode === 'worldwide') {
        setMapStatus('Worldwide alerts are selected. Pick Near me or click the map to draw a radius.');
      }
    };
    const updateMagDisplay = (value) => {
      const n = Number(value);
      const clean = Number.isFinite(n) ? Math.min(10, Math.max(0, n)).toFixed(1) : '5.5';
      if (subEls.minMagDisplay) subEls.minMagDisplay.textContent = `M${clean}+`;
      updateSubscriptionPreview();
      return clean;
    };
    const syncMag = (source, target) => {
      const clean = updateMagDisplay(source.value);
      if (target && target.value !== clean) target.value = clean;
    };
    if (subEls.minMag) updateMagDisplay(subEls.minMag.value);
    if (subEls.minMagRange && subEls.minMag) {
      subEls.minMagRange.addEventListener('input', () => syncMag(subEls.minMagRange, subEls.minMag));
      subEls.minMag.addEventListener('input', () => syncMag(subEls.minMag, subEls.minMagRange));
    }
    subEls.areaOptions.forEach(btn => {
      btn.addEventListener('click', () => setAreaMode(btn.dataset.area));
    });
    [subEls.lat, subEls.lon, subEls.radius].forEach(input => {
      if (!input) return;
      input.addEventListener('input', () => {
        if (subEls.lat?.value || subEls.lon?.value || subEls.radius?.value) {
          setAreaMode('nearby', false);
        } else {
          updateSubscriptionPreview();
        }
        updateRadiusDisplay();
        updateSubscriptionCircle();
      });
    });
    if (subEls.deliveryMode) {
      subEls.deliveryMode.addEventListener('change', updateSubscriptionPreview);
    }
    if (subEls.radiusSlider) {
      subEls.radiusSlider.addEventListener('input', () => {
        if (subEls.radius) subEls.radius.value = subEls.radiusSlider.value;
        setAreaMode('nearby', false);
        updateRadiusDisplay();
        updateSubscriptionCircle();
        updateSubscriptionPreview();
      });
    }
    subEls.radiusPresets.forEach(button => {
      button.addEventListener('click', () => {
        const radius = Number(button.dataset.radius || 500);
        if (subEls.radius) subEls.radius.value = String(radius);
        if (subEls.radiusSlider) subEls.radiusSlider.value = String(Math.min(5000, Math.max(25, radius)));
        setAreaMode('nearby', false);
        updateRadiusDisplay();
        updateSubscriptionCircle();
        updateSubscriptionPreview();
        subEls.radiusPresets.forEach(item => item.classList.toggle('active', item === button));
      });
    });
    window.addEventListener('subscription-map-visible', () => {
      const map = ensureSubscriptionMap();
      if (map) {
        setTimeout(() => {
          map.invalidateSize();
          updateSubscriptionCircle();
        }, 80);
      }
    });
    subEls.toolButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        ensureSubscriptionMap();
        setActiveSubTool(btn.dataset.subTool);
        if (btn.dataset.subTool !== 'circle') setAreaMode('nearby', false);
      });
    });
    if (subEls.clearShape) {
      subEls.clearShape.addEventListener('click', () => {
        clearSubShape();
        setActiveSubTool('circle');
        setMapStatus('Shape cleared. Switch back to Circle and click the map to draw a radius.');
        updateSubscriptionPreview();
      });
    }
    subEls.presets.forEach(btn => {
      btn.addEventListener('click', () => {
        if (subEls.minMag) subEls.minMag.value = btn.dataset.mag || '5.5';
        if (subEls.minMagRange) subEls.minMagRange.value = subEls.minMag.value;
        updateMagDisplay(subEls.minMag.value);
        const mode = btn.dataset.area || 'worldwide';
        setAreaMode(mode, mode === 'worldwide');
        if (mode === 'nearby' && subEls.radius) subEls.radius.value = btn.dataset.radius || '500';
        subEls.presets.forEach(preset => preset.classList.toggle('active', preset === btn));
        updateSubscriptionPreview();
        if (mode === 'nearby' && !subEls.lat?.value && !subEls.lon?.value) {
          setSubscriptionStatus('Preset applied. Use My Location to finish the nearby area.', 'loading');
        }
      });
    });
    if (subEls.useLocation) {
      subEls.useLocation.addEventListener('click', () => {
        if (!navigator.geolocation) {
          setSubscriptionStatus('Location is not available in this browser.', true);
          return;
        }
        setSubscriptionStatus('Requesting location...', 'loading');
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            if (subEls.lat) subEls.lat.value = pos.coords.latitude.toFixed(4);
            if (subEls.lon) subEls.lon.value = pos.coords.longitude.toFixed(4);
            if (subEls.radius && !subEls.radius.value) subEls.radius.value = '500';
            setSubscriptionLocation(pos.coords.latitude, pos.coords.longitude, subEls.radius?.value || 500);
            setSubscriptionStatus('Location added. We will only alert inside that radius.', 'ok');
          },
          (err) => setSubscriptionStatus(`Location failed: ${err.message}`, true)
        );
      });
    }
    setAreaMode('worldwide');
    ensureSubscriptionMap();
    subEls.submit.addEventListener('click', async () => {
      const body = {
        email: subEls.email?.value?.trim(),
        phone: subEls.phone?.value?.trim(),
        carrier: subEls.carrier?.value,
        delivery_mode: subEls.deliveryMode?.value || 'instant',
        min_mag: Number(subEls.minMag?.value || 5.5),
        latitude: areaMode === 'worldwide' ? '' : optionalNumber(subEls.lat),
        longitude: areaMode === 'worldwide' ? '' : optionalNumber(subEls.lon),
        radius_km: areaMode === 'worldwide' ? '' : optionalNumber(subEls.radius),
      };
      // Drawn shape overrides the lat/lon/radius fields. Server infers region_mode
      // from these inputs if not explicit, but sending it makes the intent obvious.
      const drawn = subShape.shape;
      if (drawn?.type === 'rectangle') {
        const b = drawn.bbox;
        body.bbox = `${b.minLon},${b.minLat},${b.maxLon},${b.maxLat}`;
        body.region_mode = 'bbox';
        body.latitude = ''; body.longitude = ''; body.radius_km = '';
      } else if (drawn?.type === 'polygon') {
        body.polygon = drawn.points.map(p => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
        body.region_mode = 'polygon';
        body.latitude = ''; body.longitude = ''; body.radius_km = '';
      }
      if (!body.email && !body.phone) {
        setSubscriptionStatus('Enter an email or phone number.', true);
        return;
      }
      if (body.delivery_mode !== 'instant' && !body.email) {
        setSubscriptionStatus('Daily and weekly digests require an email address.', true);
        return;
      }
      try {
        subEls.submit.disabled = true;
        setSubscriptionStatus('Creating subscription...', 'loading');
        const res = await fetch(getSubscribeEndpoint(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const parts = [data.error || `HTTP ${res.status}`];
          if (data.code) parts.push(`code ${data.code}`);
          if (data.message) parts.push(data.message);
          if (data.troubleshooting) parts.push(data.troubleshooting);
          throw new Error(parts.join(' - '));
        }
        setSubscriptionStatus(data.message || 'Check your email to confirm alerts.', 'ok');
      } catch (err) {
        setSubscriptionStatus(`Subscription failed: ${err.message}`, true);
      } finally {
        subEls.submit.disabled = false;
      }
    });
  }

  function initDashboardTabs() {
    const buttons = Array.from(document.querySelectorAll('.tab-btn'));
    const panels = Array.from(document.querySelectorAll('.tab-panel'));
    if (!buttons.length || !panels.length) return;
    const activate = (name) => {
      buttons.forEach(btn => {
        const active = btn.dataset.tab === name;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      panels.forEach(panel => panel.classList.toggle('active', panel.dataset.panel === name));
      if (name === 'map' && state.map) {
        setTimeout(() => {
          state.map.invalidateSize();
          if (!state.mapFitted && state.mapBounds?.length) {
            state.map.fitBounds(state.mapBounds, { padding: [28, 28], maxZoom: 5 });
            state.mapFitted = true;
          }
        }, 80);
      }
      if (name === 'alerts') {
        window.dispatchEvent(new Event('subscription-map-visible'));
      }
    };
    buttons.forEach(btn => {
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', btn.classList.contains('active') ? 'true' : 'false');
      btn.addEventListener('click', () => activate(btn.dataset.tab));
    });
    window.addEventListener('hashchange', () => {
      const id = getEventIdFromHash();
      if (id) openEventDetail(id, false);
      else closeEventDetail();
    });
    const initialEventId = getEventIdFromHash();
    if (initialEventId) {
      setTimeout(() => openEventDetail(initialEventId, false), 0);
    }
  }

  function pct(value) {
    const n = Number(value);
    return Number.isFinite(n) ? `${Math.round(n * 100)}%` : '-';
  }

  function probabilityAtLeastOne(lambda) {
    return 1 - Math.exp(-Math.max(0, lambda));
  }

  function roundMetric(value, digits = 2) {
    const factor = 10 ** digits;
    return Math.round(Number(value || 0) * factor) / factor;
  }

  function setAnalysisStatus(message, isError = false) {
    if (!analysisEls.status) return;
    analysisEls.status.textContent = message || '';
    analysisEls.status.style.color = isError ? 'var(--danger)' : 'var(--muted)';
  }

  function setBacktestStatus(message, isError = false) {
    if (!analysisEls.backtestStatus) return;
    analysisEls.backtestStatus.textContent = message || '';
    analysisEls.backtestStatus.style.color = isError ? 'var(--danger)' : 'var(--muted)';
  }

  function setHistoryStatus(message, isError = false) {
    if (!analysisEls.historyStatus) return;
    analysisEls.historyStatus.textContent = message || '';
    analysisEls.historyStatus.style.color = isError ? 'var(--danger)' : 'var(--muted)';
  }

  function setPatternStatus(message, isError = false) {
    if (!analysisEls.patternStatus) return;
    analysisEls.patternStatus.textContent = message || '';
    analysisEls.patternStatus.style.color = isError ? 'var(--danger)' : 'var(--muted)';
  }

  function getAnalysisRows() {
    const lookbackDays = Math.min(365, Math.max(2, Number(analysisEls.lookback?.value || 30)));
    const minMag = Math.min(10, Math.max(0, Number(analysisEls.minMag?.value || 2.5)));
    const region = analysisEls.region?.value || 'All';
    const start = new Date(Date.now() - lookbackDays * 24 * 60 * 60 * 1000);
    return (state.data || [])
      .filter(row => row.time && !Number.isNaN(row.time.getTime()))
      .filter(row => row.time >= start)
      .filter(row => Number(row.mag) >= minMag)
      .filter(row => region === 'All' || row.region === region)
      .sort((a, b) => a.time - b.time);
  }

  function startOfWeek(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - d.getDay());
    return d;
  }

  function formatBucketLabel(date, bucket) {
    if (bucket === 'week') return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} wk`;
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function buildTrendSeries(rows) {
    const bucket = analysisEls.trendBucket?.value || 'day';
    const metric = analysisEls.trendMetric?.value || 'count';
    const groups = new Map();
    rows.forEach(row => {
      const keyDate = bucket === 'week' ? startOfWeek(row.time) : new Date(row.time.getFullYear(), row.time.getMonth(), row.time.getDate());
      const key = keyDate.toISOString();
      if (!groups.has(key)) groups.set(key, { date: keyDate, count: 0, magSum: 0, maxMag: -Infinity });
      const item = groups.get(key);
      const mag = Number(row.mag);
      item.count += 1;
      item.magSum += Number.isFinite(mag) ? mag : 0;
      item.maxMag = Math.max(item.maxMag, Number.isFinite(mag) ? mag : -Infinity);
    });
    const ordered = Array.from(groups.values()).sort((a, b) => a.date - b.date);
    const label = metric === 'maxMag' ? 'Strongest magnitude' : metric === 'avgMag' ? 'Average magnitude' : 'Event count';
    return {
      label,
      labels: ordered.map(item => formatBucketLabel(item.date, bucket)),
      values: ordered.map(item => {
        if (metric === 'maxMag') return roundMetric(item.maxMag, 2);
        if (metric === 'avgMag') return roundMetric(item.magSum / Math.max(1, item.count), 2);
        return item.count;
      }),
    };
  }

  function buildMagnitudeDistribution(rows) {
    const binSize = Number(analysisEls.magBin?.value || 1);
    const size = [0.5, 1].includes(binSize) ? binSize : 1;
    const bins = new Map();
    rows.forEach(row => {
      const mag = Number(row.mag);
      if (!Number.isFinite(mag)) return;
      const start = Math.floor(mag / size) * size;
      const capped = start >= 8 ? 8 : start;
      const decimals = size === 1 ? 0 : 1;
      const key = capped >= 8 ? 'M8+' : `M${capped.toFixed(decimals)}-${(capped + size).toFixed(decimals)}`;
      bins.set(key, (bins.get(key) || 0) + 1);
    });
    return {
      labels: Array.from(bins.keys()),
      values: Array.from(bins.values()),
    };
  }

  function renderAnalysisPatterns() {
    if (!analysisEls.trendChart || !analysisEls.magChart || typeof Chart === 'undefined') return;
    const rows = getAnalysisRows();
    const c = getChartColors();
    const trend = buildTrendSeries(rows);
    const distribution = buildMagnitudeDistribution(rows);
    const commonOptions = {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: c.text } },
        tooltip: {
          backgroundColor: c.tooltipBg,
          borderColor: c.tooltipBorder,
          borderWidth: 1,
          titleColor: c.text,
          bodyColor: c.text,
        },
      },
      scales: {
        x: { ticks: { color: c.text, maxRotation: 0 }, grid: { color: c.grid } },
        y: { beginAtZero: true, ticks: { color: c.text }, grid: { color: c.grid } },
      },
    };

    const trendData = {
      labels: trend.labels,
      datasets: [{
        label: trend.label,
        data: trend.values,
        borderColor: c.accent,
        backgroundColor: c.accentBg,
        fill: true,
        tension: 0.28,
        pointRadius: 3,
      }],
    };
    if (state.analysisTrendChart) {
      state.analysisTrendChart.data = trendData;
      state.analysisTrendChart.options = commonOptions;
      state.analysisTrendChart.update();
    } else {
      state.analysisTrendChart = new Chart(analysisEls.trendChart.getContext('2d'), {
        type: 'line',
        data: trendData,
        options: commonOptions,
      });
    }

    const magData = {
      labels: distribution.labels,
      datasets: [{
        label: 'Events',
        data: distribution.values,
        borderColor: c.orange,
        backgroundColor: c.orangeBg,
        borderWidth: 2,
      }],
    };
    if (state.analysisMagChart) {
      state.analysisMagChart.data = magData;
      state.analysisMagChart.options = commonOptions;
      state.analysisMagChart.update();
    } else {
      state.analysisMagChart = new Chart(analysisEls.magChart.getContext('2d'), {
        type: 'bar',
        data: magData,
        options: commonOptions,
      });
    }

    const region = analysisEls.region?.value || 'All';
    setPatternStatus(rows.length ? `${rows.length} events charted for ${region}.` : 'No matching events for these analysis filters.');
  }

  function renderPrediction(data) {
    state.lastPrediction = data;
    const p = data.predictions || {};
    if (analysisEls.expected) analysisEls.expected.textContent = Number.isFinite(Number(p.expected_events)) ? String(p.expected_events) : '-';
    if (analysisEls.risk) analysisEls.risk.textContent = Number.isFinite(Number(p.risk_score)) ? `${p.risk_score}/100` : '-';
    if (analysisEls.m5) analysisEls.m5.textContent = pct(p.prob_m5_plus);
    if (analysisEls.anomaly) analysisEls.anomaly.textContent = Number.isFinite(Number(p.anomaly_ratio)) ? `${p.anomaly_ratio}x` : '-';
    if (analysisEls.bands) {
      const bands = [
        ['M3+', p.prob_m3_plus],
        ['M5+', p.prob_m5_plus],
        ['M6+', p.prob_m6_plus],
      ];
      if (p.prob_aftershock_sequence != null) bands.push(['Aftershock sequence', p.prob_aftershock_sequence]);
      analysisEls.bands.innerHTML = bands.map(([label, value]) => `
        <div class="analysis-band">
          <span>${escapeHtml(label)}</span>
          <strong>${escapeHtml(pct(value))}</strong>
        </div>
      `).join('');
    }
    if (analysisEls.explanation) {
      analysisEls.explanation.innerHTML = (data.explanation || [])
        .map(item => `<li>${escapeHtml(item)}</li>`)
        .join('');
    }
    setAnalysisStatus(`${data.model_id} generated ${relativeAge(new Date(data.generated_at))}. ${data.caveat || ''}`);
  }

  async function saveAnalysisRun() {
    if (!state.lastPrediction) {
      setHistoryStatus('Run a forecast before saving.', true);
      return;
    }
    try {
      if (analysisEls.saveRun) analysisEls.saveRun.disabled = true;
      setHistoryStatus('Saving prediction run...');
      const res = await fetch('/api/prediction-runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prediction: state.lastPrediction }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || `HTTP ${res.status}`);
      setHistoryStatus(`Saved run #${data.run?.id || ''}.`);
      loadPredictionHistory();
    } catch (err) {
      setHistoryStatus(`Save failed: ${err.message}`, true);
    } finally {
      if (analysisEls.saveRun) analysisEls.saveRun.disabled = false;
    }
  }

  async function loadPredictionHistory() {
    if (!analysisEls.historyList) return;
    try {
      setHistoryStatus('Loading prediction history...');
      const res = await fetch('/api/prediction-runs?limit=12', { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || `HTTP ${res.status}`);
      const rows = data.data || [];
      analysisEls.historyList.innerHTML = rows.map(row => {
        const p = row.prediction?.predictions || {};
        return `
          <div class="backtest-window">
            <span>${escapeHtml(fmtTime(new Date(row.generated_at)))}</span>
            <strong>${escapeHtml(row.model_id)} / ${escapeHtml(row.region || 'All')}</strong>
            <small>${escapeHtml(row.horizon_hours)}h: ${escapeHtml(p.expected_events ?? '-')} expected, risk ${escapeHtml(p.risk_score ?? '-')}</small>
          </div>
        `;
      }).join('');
      setHistoryStatus(rows.length ? `${rows.length} saved runs loaded.` : (data.setup_required ? 'Prediction history table is not installed yet.' : 'No saved runs yet.'));
    } catch (err) {
      setHistoryStatus(`History failed: ${err.message}`, true);
    }
  }

  function buildLocalPrediction() {
    const modelId = analysisEls.model?.value || 'baseline_rate_poisson_v1';
    const horizonHours = Math.min(168, Math.max(1, Number(analysisEls.horizon?.value || 24)));
    const lookbackDays = Math.min(365, Math.max(2, Number(analysisEls.lookback?.value || 30)));
    const minMag = Math.min(10, Math.max(0, Number(analysisEls.minMag?.value || 2.5)));
    const region = analysisEls.region?.value || 'All';
    const now = new Date();
    const baselineStart = new Date(now.getTime() - lookbackDays * 24 * 60 * 60 * 1000);
    const recentStart = new Date(now.getTime() - horizonHours * 60 * 60 * 1000);
    const rows = (state.data || [])
      .filter(row => row.time && !Number.isNaN(row.time.getTime()))
      .filter(row => Number(row.mag) >= minMag)
      .filter(row => region === 'All' || row.region === region)
      .filter(row => row.time >= baselineStart);
    const recentRows = rows.filter(row => row.time >= recentStart);
    const baselineHours = lookbackDays * 24;
    const baselineRatePerHour = rows.length / Math.max(1, baselineHours);
    const recentRatePerHour = recentRows.length / Math.max(1, horizonHours);
    const expectedEvents = baselineRatePerHour * horizonHours;
    const anomalyRatio = baselineRatePerHour > 0 ? recentRatePerHour / baselineRatePerHour : (recentRows.length ? 3 : 1);
    const probFor = (threshold) => {
      const thresholdEvents = rows.filter(row => Number(row.mag) >= threshold).length;
      return roundMetric(probabilityAtLeastOne((thresholdEvents / Math.max(1, baselineHours)) * horizonHours), 3);
    };
    const strongest = recentRows.reduce((best, row) => Number(row.mag) > Number(best?.mag ?? -Infinity) ? row : best, null);
    const riskScore = Math.round(Math.min(100, Math.max(0,
      12 + Math.max(0, anomalyRatio - 1) * 16 + Math.min(25, expectedEvents * 2) + probFor(5) * 25
    )));
    return {
      model_id: 'baseline_rate_poisson_v1_local_fallback',
      model_label: modelId === 'baseline_rate_poisson_v1' ? 'Baseline rate forecast' : modelId,
      generated_at: now.toISOString(),
      predictions: {
        expected_events: roundMetric(expectedEvents, 2),
        prob_m3_plus: probFor(3),
        prob_m5_plus: probFor(5),
        prob_m6_plus: probFor(6),
        risk_score: riskScore,
        anomaly_ratio: roundMetric(anomalyRatio, 2),
      },
      explanation: [
        `${rows.length} locally loaded events matched M${minMag.toFixed(1)}+ over the selected lookback.`,
        `Recent rate is ${roundMetric(anomalyRatio, 2)}x the local baseline rate.`,
        strongest ? `Strongest recent local event was M${Number(strongest.mag).toFixed(1)} near ${strongest.place || 'an unknown location'}.` : 'No recent matching event was available locally.',
        'Local fallback is using the currently loaded dashboard data because /api/predictions was unavailable.',
      ],
      caveat: 'Fallback forecast uses loaded dashboard data only and may have a shorter history than the database model.',
    };
  }

  async function runAnalysisForecast() {
    if (!analysisEls.run) return;
    const params = new URLSearchParams({
      model_id: analysisEls.model?.value || 'baseline_rate_poisson_v1',
      region: analysisEls.region?.value || 'All',
      horizon_hours: analysisEls.horizon?.value || '24',
      minmag: analysisEls.minMag?.value || '2.5',
      lookback_days: analysisEls.lookback?.value || '30',
    });
    try {
      analysisEls.run.disabled = true;
      setAnalysisStatus('Running baseline forecast...');
      const res = await fetch(`/api/predictions?${params}`, { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || `HTTP ${res.status}`);
      renderPrediction(data);
    } catch (err) {
      if (state.data?.length) {
        renderPrediction(buildLocalPrediction());
        setAnalysisStatus(`Using local fallback forecast because API failed: ${err.message}`, false);
      } else {
        setAnalysisStatus(`Forecast failed: ${err.message}`, true);
      }
    } finally {
      analysisEls.run.disabled = false;
    }
  }

  function renderBacktest(data) {
    const summary = data.summary || {};
    const brier = summary.brier_scores || {};
    if (analysisEls.backtestWindows) analysisEls.backtestWindows.textContent = summary.windows ?? '-';
    if (analysisEls.backtestMae) analysisEls.backtestMae.textContent = Number.isFinite(Number(summary.mean_absolute_count_error)) ? String(summary.mean_absolute_count_error) : '-';
    if (analysisEls.backtestM5Brier) analysisEls.backtestM5Brier.textContent = Number.isFinite(Number(brier.m5_plus)) ? String(brier.m5_plus) : '-';
    if (analysisEls.backtestM6Brier) analysisEls.backtestM6Brier.textContent = Number.isFinite(Number(brier.m6_plus)) ? String(brier.m6_plus) : '-';
    if (analysisEls.backtestCalibration) {
      const calibration = summary.calibration || {};
      analysisEls.backtestCalibration.innerHTML = ['m5_plus', 'm6_plus'].map(key => {
        const item = calibration[key] || {};
        return `
          <div class="calibration-item">
            <strong>${escapeHtml(key.toUpperCase().replace('_PLUS', '+'))}</strong>
            <span>Forecast ${escapeHtml(pct(item.mean_forecast_probability))} / observed ${escapeHtml(pct(item.observed_frequency))} / gap ${escapeHtml(pct(item.calibration_gap))}</span>
          </div>
        `;
      }).join('');
    }
    if (analysisEls.backtestList) {
      analysisEls.backtestList.innerHTML = (data.windows || []).map(row => `
        <div class="backtest-window">
          <span>${escapeHtml(fmtTime(new Date(row.anchor)))}</span>
          <strong>${escapeHtml(row.actual_count)} actual / ${escapeHtml(row.expected_count)} expected</strong>
          <small>M5+ ${escapeHtml(pct(row.thresholds?.m5_plus?.probability))} ${row.thresholds?.m5_plus?.occurred ? 'hit' : 'miss'}</small>
        </div>
      `).join('');
    }
    setBacktestStatus(`${data.model_id} tested over ${summary.windows || 0} historical windows.`);
  }

  async function runAnalysisBacktest() {
    if (!analysisEls.backtestRun) return;
    const params = new URLSearchParams({
      model_id: analysisEls.model?.value || 'baseline_rate_poisson_v1',
      region: analysisEls.region?.value || 'All',
      horizon_hours: analysisEls.horizon?.value || '24',
      minmag: analysisEls.minMag?.value || '2.5',
      lookback_days: analysisEls.lookback?.value || '30',
      periods: '14',
    });
    try {
      analysisEls.backtestRun.disabled = true;
      setBacktestStatus('Running backtest...');
      const res = await fetch(`/api/backtest?${params}`, { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || `HTTP ${res.status}`);
      renderBacktest(data);
    } catch (err) {
      setBacktestStatus(`Backtest failed: ${err.message}`, true);
    } finally {
      analysisEls.backtestRun.disabled = false;
    }
  }

  function initAnalysis() {
    if (!analysisEls.run) return;
    syncAnalysisRegions();
    fetch('/api/predictions?models=1', { cache: 'no-store' })
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (!data?.models || !analysisEls.model) return;
        analysisEls.model.innerHTML = '';
        data.models.forEach(model => {
          const opt = document.createElement('option');
          opt.value = model.model_id;
          opt.textContent = model.status === 'active' ? model.label : `${model.label} (${model.status})`;
          opt.disabled = model.status !== 'active';
          analysisEls.model.appendChild(opt);
        });
      })
      .catch(() => {});
    analysisEls.run.addEventListener('click', runAnalysisForecast);
    if (analysisEls.saveRun) analysisEls.saveRun.addEventListener('click', saveAnalysisRun);
    if (analysisEls.historyRefresh) analysisEls.historyRefresh.addEventListener('click', loadPredictionHistory);
    if (analysisEls.backtestRun) analysisEls.backtestRun.addEventListener('click', runAnalysisBacktest);
    [analysisEls.model, analysisEls.region, analysisEls.horizon, analysisEls.minMag, analysisEls.lookback].forEach(input => {
      if (!input) return;
      input.addEventListener('change', () => {
        renderAnalysisPatterns();
        runAnalysisForecast();
      });
    });
    [analysisEls.trendMetric, analysisEls.trendBucket, analysisEls.magBin].forEach(input => {
      if (!input) return;
      input.addEventListener('change', renderAnalysisPatterns);
    });
    renderAnalysisPatterns();
  }

  function initDeliveryLogs() {
    const refresh = document.getElementById('refreshDeliveryLogs');
    const body = document.getElementById('deliveryLogBody');
    const status = document.getElementById('deliveryLogStatus');
    if (!refresh || !body) return;

    const setLogStatus = (msg, isError = false) => {
      if (!status) return;
      status.textContent = msg || '';
      status.style.color = isError ? 'var(--danger)' : 'var(--muted)';
    };

    const renderRows = (rows) => {
      body.innerHTML = '';
      if (!rows.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 6;
        td.textContent = 'No delivery logs found yet.';
        tr.appendChild(td);
        body.appendChild(tr);
        return;
      }
      rows.forEach(row => {
        const tr = document.createElement('tr');
        const cells = [
          row.created_at ? new Date(row.created_at).toLocaleString() : '-',
          row.channel || '-',
          row.status || '-',
          row.recipient_hint || '-',
          row.event_label || row.v1_id || 'test-alert',
          row.error_message || '',
        ];
        cells.forEach((value, index) => {
          const td = document.createElement('td');
          if (index === 2) {
            const pill = document.createElement('span');
            pill.className = `delivery-status ${String(value).toLowerCase()}`;
            pill.textContent = value;
            td.appendChild(pill);
          } else {
            td.textContent = value;
          }
          tr.appendChild(td);
        });
        body.appendChild(tr);
      });
    };

    const loadLogs = async () => {
      try {
        refresh.disabled = true;
        setLogStatus('Loading...');
        const res = await fetch('/api/delivery-logs?limit=50', { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        renderRows(Array.isArray(data.data) ? data.data : []);
        setLogStatus(`Showing ${data.count || 0} recent delivery attempt(s)`);
      } catch (err) {
        setLogStatus(`Failed to load delivery logs: ${err.message}`, true);
      } finally {
        refresh.disabled = false;
      }
    };

    refresh.addEventListener('click', loadLogs);
  }

  function setDevText(el, value) {
    if (el) el.textContent = value == null || value === '' ? '-' : String(value);
  }

  function setDevCardTone(el, tone) {
    const card = el ? el.closest('.developer-status-card') : null;
    if (!card) return;
    card.classList.remove('healthy', 'warning', 'error');
    if (tone) card.classList.add(tone);
  }

  function formatDateTime(value) {
    if (!value) return '-';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString();
  }

  function renderDeveloperStatus(data) {
    if (!devStatusEls.workerStatus) return;
    const worker = data?.worker;
    const schema = data?.schema || {};
    const database = data?.database || {};
    const failedCount = Number(data?.delivery?.failed_count || 0);
    const activeSubs = Number(data?.subscriptions?.active_count || 0);

    if (worker) {
      const finished = worker.finished_at ? new Date(worker.finished_at) : null;
      const ageMs = finished ? Date.now() - finished.getTime() : Infinity;
      const tone = worker.status === 'success' && ageMs < 20 * 60 * 1000 ? 'healthy' : (worker.status === 'failed' ? 'error' : 'warning');
      setDevText(devStatusEls.workerStatus, worker.status === 'success' ? 'Healthy' : worker.status);
      setDevText(devStatusEls.workerDetail, `Last run ${finished ? relativeAge(finished) : '-'}; fetched ${worker.fetched_count ?? 0}, inserted ${worker.normalized_inserted_count ?? 0}`);
      setDevCardTone(devStatusEls.workerStatus, tone);
    } else if (schema.worker_runs === false) {
      setDevText(devStatusEls.workerStatus, 'Setup needed');
      setDevText(devStatusEls.workerDetail, 'worker_runs table is missing.');
      setDevCardTone(devStatusEls.workerStatus, 'warning');
    } else {
      setDevText(devStatusEls.workerStatus, 'No runs');
      setDevText(devStatusEls.workerDetail, 'Worker table exists, but no run is recorded.');
      setDevCardTone(devStatusEls.workerStatus, 'warning');
    }

    const latest = database.latest_last_updated || database.latest_event_time;
    setDevText(devStatusEls.databaseStatus, latest ? 'Freshness known' : 'No events');
    setDevText(devStatusEls.databaseDetail, `Latest update: ${formatDateTime(latest)}`);
    setDevCardTone(devStatusEls.databaseStatus, latest ? 'healthy' : 'warning');

    setDevText(devStatusEls.alertsStatus, `${activeSubs} active`);
    setDevText(devStatusEls.alertsDetail, `${failedCount} failed delivery attempt(s) in the last 24h`);
    setDevCardTone(devStatusEls.alertsStatus, failedCount ? 'warning' : 'healthy');

    const schemaChecks = [
      ['earthquakes', schema.earthquakes],
      ['worker_runs', schema.worker_runs],
      ['alert_delivery_logs', schema.alert_delivery_logs],
      ['paused_at', schema.alert_subscriptions_paused_at],
    ];
    const missing = schemaChecks.filter(([, ok]) => !ok).map(([name]) => name);
    setDevText(devStatusEls.schemaStatus, missing.length ? `${missing.length} missing` : 'Ready');
    setDevText(devStatusEls.schemaDetail, missing.length ? `Missing: ${missing.join(', ')}` : 'Required tables and columns are present.');
    setDevCardTone(devStatusEls.schemaStatus, missing.length ? 'warning' : 'healthy');
  }

  async function refreshDeveloperStatus() {
    if (!devStatusEls.workerStatus) return null;
    try {
      setDevText(devStatusEls.workerStatus, 'Checking...');
      const data = await loadSystemStatus();
      if (!data) return null;
      renderDeveloperStatus(data);
      return data;
    } catch (err) {
      setDevText(devStatusEls.workerStatus, 'Status error');
      setDevText(devStatusEls.workerDetail, err.message);
      setDevCardTone(devStatusEls.workerStatus, 'error');
      return null;
    }
  }

  function initDeveloperStatus() {
    if (!devStatusEls.refresh) return;
    devStatusEls.refresh.addEventListener('click', refreshDeveloperStatus);
  }

  function setAccountStatus(message, isError = false) {
    if (!accountEls.status) return;
    accountEls.status.textContent = message || '';
    accountEls.status.style.color = isError ? 'var(--danger)' : 'var(--muted)';
  }

  function setAccountMetric(el, value) {
    if (el) el.textContent = value == null || value === '' ? '-' : String(value);
  }

  function renderAccountMetrics(subs, logs, user) {
    if (!user) {
      setAccountMetric(accountEls.activeRules, '-');
      setAccountMetric(accountEls.pausedRules, '-');
      setAccountMetric(accountEls.failedSends, '-');
      setAccountMetric(accountEls.lastDelivery, '-');
      return;
    }
    const active = subs.filter(sub => !sub.paused_at && sub.confirmed_at).length;
    const paused = subs.filter(sub => !!sub.paused_at).length;
    const failed = logs.filter(log => String(log.status || '').toLowerCase() === 'failed').length;
    const latest = logs[0]?.created_at ? formatDateTime(logs[0].created_at) : 'None yet';
    setAccountMetric(accountEls.activeRules, active);
    setAccountMetric(accountEls.pausedRules, paused);
    setAccountMetric(accountEls.failedSends, failed);
    setAccountMetric(accountEls.lastDelivery, latest);
  }

  async function sendAccountTest(subscriptionId, button) {
    if (!subscriptionId) return;
    const original = button?.textContent;
    try {
      if (button) {
        button.disabled = true;
        button.textContent = 'Sending...';
      }
      setAccountStatus('Sending test alert...');
      const res = await fetch('/api/manage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ action: 'test_subscription', subscription_id: subscriptionId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
      setAccountStatus(data.message || 'Test alert sent.');
      await loadAccount();
    } catch (err) {
      setAccountStatus(`Test alert failed: ${err.message}`, true);
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = original || 'Send Test';
      }
    }
  }

  function renderAccountDeliveries(logs, user) {
    if (!accountEls.deliveryLogs) return;
    accountEls.deliveryLogs.innerHTML = '';
    if (!user) {
      accountEls.deliveryLogs.innerHTML = '<p class="muted">Log in to view delivery attempts.</p>';
      return;
    }
    if (!logs.length) {
      accountEls.deliveryLogs.innerHTML = '<p class="muted">No delivery attempts yet. Send a test alert from one of your rules to verify setup.</p>';
      return;
    }
    logs.slice(0, 10).forEach(log => {
      const item = document.createElement('div');
      const status = String(log.status || 'unknown').toLowerCase();
      item.className = 'account-delivery';
      item.innerHTML = `
        <div>
          <strong>${escapeHtml(log.event_label || 'Alert delivery')}</strong>
          <span>${escapeHtml(log.channel || 'channel')} / ${escapeHtml(log.recipient_hint || 'recipient hidden')}</span>
          ${log.error_message ? `<small>${escapeHtml(log.error_message)}</small>` : ''}
        </div>
        <div class="account-delivery-meta">
          <span class="delivery-status ${escapeHtml(status)}">${escapeHtml(status)}</span>
          <small>${escapeHtml(formatDateTime(log.created_at))}</small>
        </div>
      `;
      accountEls.deliveryLogs.appendChild(item);
    });
  }

  function renderAccount(data) {
    if (!accountEls.rules) return;
    const user = data?.user;
    if (accountEls.formTitle) accountEls.formTitle.textContent = user ? `Signed in as ${user.email}` : 'Sign in or create account';
    if (accountEls.login) accountEls.login.style.display = user ? 'none' : '';
    if (accountEls.register) accountEls.register.style.display = user ? 'none' : '';
    if (accountEls.logout) accountEls.logout.style.display = user ? '' : 'none';
    if (accountEls.email && user) accountEls.email.value = user.email;
    accountEls.rules.innerHTML = '';
    if (!user) {
      accountEls.rules.innerHTML = '<p class="muted">Log in to view account-linked subscriptions.</p>';
      renderAccountMetrics([], [], user);
      renderAccountDeliveries([], user);
      setAccountStatus('Not signed in.');
      return;
    }
    const subs = Array.isArray(data.subscriptions) ? data.subscriptions : [];
    const logs = Array.isArray(data.delivery_logs) ? data.delivery_logs : [];
    renderAccountMetrics(subs, logs, user);
    renderAccountDeliveries(logs, user);
    setAccountStatus(`Signed in. ${subs.length} linked alert rule(s).`);
    if (!subs.length) {
      accountEls.rules.innerHTML = '<p class="muted">No alert rules are linked yet. New subscriptions created while signed in will appear here.</p>';
      return;
    }
    subs.forEach(sub => {
      const div = document.createElement('div');
      div.className = 'account-rule';
      const mode = (sub.region_mode || '').toLowerCase();
      const scope = mode === 'polygon'
        ? (Number.isFinite(Number(sub.region_vertex_count)) ? `custom polygon (${Number(sub.region_vertex_count)} vertices)` : 'custom polygon')
        : mode === 'bbox'
          ? 'bounding box'
          : (sub.latitude != null && sub.longitude != null && sub.radius_km != null
              ? `within ${Number(sub.radius_km).toFixed(0)} km of ${Number(sub.latitude).toFixed(3)}, ${Number(sub.longitude).toFixed(3)}`
              : 'worldwide');
      const stateText = sub.paused_at ? 'Paused' : (sub.confirmed_at ? 'Active' : 'Pending confirmation');
      div.innerHTML = `
        <div>
          <strong>M${Number(sub.min_mag || 0).toFixed(1)}+ ${escapeHtml(scope)}</strong>
          <span>${escapeHtml(stateText)} / ${escapeHtml(sub.delivery_mode || 'instant')}</span>
        </div>
        <div class="account-rule-actions">
          <button class="btn-ghost account-test-btn" type="button" data-subscription-id="${escapeHtml(sub.id)}">Send Test</button>
          ${sub.manage_url ? `<a class="api-link" href="${escapeHtml(sub.manage_url)}">Manage</a>` : ''}
        </div>
      `;
      accountEls.rules.appendChild(div);
    });
    accountEls.rules.querySelectorAll('.account-test-btn').forEach(button => {
      button.addEventListener('click', () => sendAccountTest(button.dataset.subscriptionId, button));
    });
  }

  async function loadAccount() {
    if (!accountEls.status) return null;
    try {
      setAccountStatus('Checking account...');
      const res = await fetch('/api/manage?auth=me', { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      renderAccount(data);
      return data;
    } catch (err) {
      setAccountStatus(`Account check failed: ${err.message}`, true);
      return null;
    }
  }

  async function submitAccount(action) {
    try {
      const body = { action };
      if (action !== 'logout') {
        body.email = accountEls.email?.value?.trim();
        body.password = accountEls.password?.value || '';
      }
      setAccountStatus(action === 'register' ? 'Creating account...' : (action === 'login' ? 'Signing in...' : 'Signing out...'));
      const res = await fetch('/api/manage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (accountEls.password) accountEls.password.value = '';
      await loadAccount();
    } catch (err) {
      setAccountStatus(err.message, true);
    }
  }

  function initAccount() {
    if (!accountEls.status) return;
    if (accountEls.login) accountEls.login.addEventListener('click', () => submitAccount('login'));
    if (accountEls.register) accountEls.register.addEventListener('click', () => submitAccount('register'));
    if (accountEls.logout) accountEls.logout.addEventListener('click', () => submitAccount('logout'));
    if (accountEls.refresh) accountEls.refresh.addEventListener('click', loadAccount);
    loadAccount();
  }
  
  function normalizeApiRows(data) {
    let features = [];
    if (Array.isArray(data?.features)) {
      features = data.features;
    } else if (Array.isArray(data?.data)) {
      // Map JSON array to a feature-like shape to reuse parsing
      features = data.data.map(row => ({
        properties: row,
        geometry: row.longitude != null && row.latitude != null
          ? { coordinates: [row.longitude, row.latitude] }
          : null,
      }));
    }
    
    const rows = features.map(f => {
      const props = f.properties || {};
      const coords = (f.geometry && Array.isArray(f.geometry.coordinates)) ? f.geometry.coordinates : [];
      const timeVal = props.time_utc || props.time;
      const t = timeVal ? new Date(timeVal) : null;
      const magVal = props.best_mag != null ? props.best_mag : props.mag;
      const depthVal = props.best_depth_km != null ? props.best_depth_km : (props.depth_km != null ? props.depth_km : props.depth);
      if (!t || Number.isNaN(t.getTime())) return null;
      if (magVal == null || !Number.isFinite(Number(magVal))) return null;
      return {
        time: t,
        time_iso: t.toISOString(),
        mag: Number(magVal),
        depth: depthVal != null && Number.isFinite(Number(depthVal)) ? Number(depthVal) : null,
        place: props.place || 'Unknown location',
        latitude: Number.isFinite(Number(coords[1])) ? Number(coords[1]) : null,
        longitude: Number.isFinite(Number(coords[0])) ? Number(coords[0]) : null,
        v1_id: props.v1_id || props.id || f.id || props.src_event_id || null,
        sourceEventId: props.canonical_src_event_id || props.src_event_id || f.id || null,
        lastUpdated: parseV1Time(props.last_updated || props.updated_src),
      };
    }).filter(Boolean);

    const cleaned = cleanRows(rows);
    cleaned.sort((a, b) => a.time - b.time);
    return cleaned;
  }
  
  function renderQuickChart(rows) {
    if (!quickEls.chartCanvas || !quickEls.chartContainer) return;
    const viewRows = cleanRows(rows);
    if (!viewRows || viewRows.length === 0) {
      quickEls.chartContainer.style.display = 'none';
      if (quickState.chart) {
        quickState.chart.destroy();
        quickState.chart = null;
      }
      return;
    }
    
    quickEls.chartContainer.style.display = 'block';
    const ctx = quickEls.chartCanvas.getContext('2d');
    if (quickState.chart) {
      quickState.chart.destroy();
    }

    const c = getChartColors();
    quickState.chart = new Chart(ctx, {
      type: 'line',
      data: {
        datasets: [
          {
            label: 'Magnitude',
            data: viewRows.map(r => ({ x: r.time, y: r.mag, place: r.place, depth: r.depth })),
            borderColor: c.accent,
            backgroundColor: c.accentBg,
            yAxisID: 'y',
            tension: 0.1,
          },
          {
            label: 'Depth (km)',
            data: viewRows.filter(r => Number.isFinite(r.depth)).map(r => ({ x: r.time, y: r.depth, place: r.place, mag: r.mag })),
            borderColor: c.orange,
            backgroundColor: c.orangeBg,
            yAxisID: 'y1',
            tension: 0.1,
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: {
            type: 'time',
            time: { unit: 'hour', tooltipFormat: 'PP HH:mm' },
            ticks: { color: c.text },
            grid: { color: c.grid },
          },
          y: {
            type: 'linear',
            position: 'left',
            title: { display: true, text: 'Magnitude', color: c.accent },
            ticks: { color: c.accent },
            grid: { color: c.grid },
          },
          y1: {
            type: 'linear',
            position: 'right',
            title: { display: true, text: 'Depth (km)', color: c.orange },
            ticks: { color: c.orange },
            grid: { drawOnChartArea: false },
          }
        },
        plugins: {
          legend: { display: true, labels: { color: c.text } },
          tooltip: {
            backgroundColor: c.tooltipBg,
            borderColor: c.tooltipBorder,
            borderWidth: 1,
            titleColor: c.text,
            bodyColor: c.text,
            callbacks: {
              title: (items) => {
                const d = items[0]?.raw?.x ? new Date(items[0].raw.x) : null;
                return d ? fmtTime(d) : '';
              },
              afterBody: (items) => {
                const place = items[0]?.raw?.place;
                return place ? [`Location: ${place}`] : [];
              },
            },
          },
        },
      },
    });
  }
  
  function renderQuickTable(rows) {
    if (!quickEls.tableContainer || !quickEls.tableBody || !quickEls.previewNote) return;
    const viewRows = cleanRows(rows);
    if (!viewRows || viewRows.length === 0) {
      quickEls.tableContainer.style.display = 'none';
      quickEls.tableBody.innerHTML = '';
      if (quickEls.prevPage) quickEls.prevPage.disabled = true;
      if (quickEls.nextPage) quickEls.nextPage.disabled = true;
      return;
    }
    quickEls.tableContainer.style.display = 'block';
    const totalPages = Math.max(1, Math.ceil(viewRows.length / quickState.pageSize));
    quickState.page = Math.min(quickState.page, totalPages - 1);
    const startIdx = quickState.page * quickState.pageSize;
    const preview = viewRows.slice(startIdx, startIdx + quickState.pageSize);
    quickEls.tableBody.innerHTML = preview.map(r => {
      const depth = Number.isFinite(r.depth) ? r.depth.toFixed(1) : '-';
      const mag = Number.isFinite(r.mag) ? r.mag.toFixed(1) : '-';
      return `<tr>
        <td>${escapeHtml(fmtTime(r.time))}</td>
        <td>${mag}</td>
        <td>${depth}</td>
        <td>${escapeHtml(r.place || '-')}</td>
      </tr>`;
    }).join('');
    const showing = `${startIdx + 1}-${Math.min(startIdx + preview.length, viewRows.length)}`;
    const extra = `${showing} of ${viewRows.length}`;
    quickEls.previewNote.textContent = `${extra}${quickState.limit ? ` (limit ${quickState.limit})` : ''}`;
    if (quickEls.prevPage) quickEls.prevPage.disabled = quickState.page === 0;
    if (quickEls.nextPage) quickEls.nextPage.disabled = quickState.page >= totalPages - 1;
  }
  
  function updateQuickActions(rows, url, preset, meta) {
    if (!quickEls.actions || !quickEls.summary || !quickEls.apiLink) return;
    const viewRows = cleanRows(rows);
    if (!viewRows || viewRows.length === 0) {
      quickEls.actions.style.display = 'none';
      return;
    }
    quickEls.actions.style.display = 'flex';
    const truncated = meta?.truncated ? ' (limit reached)' : '';
    quickEls.summary.textContent = `${viewRows.length} events${truncated}${preset ? ` - ${preset.label}` : ''} (deduped)`;
    quickEls.apiLink.href = url;
    
    [quickEls.exportJson, quickEls.exportCsv, quickEls.exportXlsx, quickEls.apiLink, quickEls.clear].forEach(el => {
      if (el) {
        const disabled = !viewRows.length;
        if (el.tagName === 'A') {
          el.style.opacity = disabled ? '0.5' : '1';
          el.style.pointerEvents = disabled ? 'none' : 'auto';
        } else {
          el.disabled = disabled;
        }
      }
    });
  }
  
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }
  
  function exportQuickData(type) {
    if (!quickState.rows || quickState.rows.length === 0) return;
    const sourceRows = cleanRows(quickState.rows);
    if (!sourceRows.length) return;
    const rows = sourceRows.map(r => ({
      time_utc: r.time_iso,
      best_mag: r.mag,
      best_depth_km: r.depth,
      place: r.place,
      latitude: r.latitude,
      longitude: r.longitude,
      v1_id: r.v1_id,
    }));
    const suffix = new Date().toISOString().replace(/[:.]/g, '-');
    const baseName = `earthquakes_${quickState.preset?.id || 'query'}_${suffix}`;
    
    if (type === 'json') {
      const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
      downloadBlob(blob, `${baseName}.json`);
      return;
    }
    
    if (type === 'csv') {
      const csv = Papa.unparse(rows);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      downloadBlob(blob, `${baseName}.csv`);
      return;
    }
    
    if (type === 'xlsx') {
      if (typeof XLSX === 'undefined') {
        setQuickStatus('Excel export unavailable; falling back to CSV.', true);
        return exportQuickData('csv');
      }
      const sheet = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, sheet, 'Earthquakes');
      const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      const blob = new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      downloadBlob(blob, `${baseName}.xlsx`);
    }
  }
  
  function buildQueryString(params) {
    const queryParams = new URLSearchParams();
    Object.entries(params).forEach(([key, val]) => {
      if (val === undefined || val === null || val === '') return;
      queryParams.set(key, val);
    });
    return queryParams.toString();
  }
  
  function getUserLocation() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error('Geolocation not supported by this browser.'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        pos => resolve(pos.coords),
        err => reject(new Error(err.message || 'Location permission denied.')),
        { enableHighAccuracy: false, timeout: 7000, maximumAge: 5 * 60 * 1000 }
      );
    });
  }

  const NATURAL_LOCATIONS = [
    { terms: ['japan', 'tokyo', 'osaka', 'kyoto'], mode: 'apac', radius: 1200 },
    { terms: ['california', 'los angeles', 'san francisco', 'san diego', 'sacramento'], mode: 'custom', lat: 36.7783, lon: -119.4179, radius: 900 },
    { terms: ['alaska', 'anchorage'], mode: 'custom', lat: 64.2008, lon: -149.4937, radius: 1400 },
    { terms: ['hawaii', 'honolulu', 'big island'], mode: 'custom', lat: 19.8968, lon: -155.5828, radius: 700 },
    { terms: ['north america', 'usa', 'united states', 'us ', 'america'], mode: 'na', radius: 3500 },
    { terms: ['chile', 'santiago'], mode: 'custom', lat: -35.6751, lon: -71.5430, radius: 1600 },
    { terms: ['indonesia', 'jakarta', 'sumatra', 'java'], mode: 'custom', lat: -2.5489, lon: 118.0149, radius: 1800 },
    { terms: ['new zealand', 'wellington', 'auckland'], mode: 'custom', lat: -40.9006, lon: 174.8860, radius: 1000 },
    { terms: ['turkey', 'turkiye', 'istanbul', 'ankara'], mode: 'custom', lat: 38.9637, lon: 35.2433, radius: 900 },
    { terms: ['mexico', 'mexico city'], mode: 'custom', lat: 23.6345, lon: -102.5528, radius: 1300 },
    { terms: ['philippines', 'manila', 'luzon'], mode: 'custom', lat: 12.8797, lon: 121.7740, radius: 1100 },
    { terms: ['taiwan', 'taipei'], mode: 'custom', lat: 23.6978, lon: 120.9605, radius: 500 },
    { terms: ['italy', 'rome', 'sicily'], mode: 'custom', lat: 41.8719, lon: 12.5674, radius: 700 },
    { terms: ['greece', 'athens'], mode: 'custom', lat: 39.0742, lon: 21.8243, radius: 600 },
    { terms: ['iceland', 'reykjavik'], mode: 'custom', lat: 64.9631, lon: -19.0208, radius: 400 },
    { terms: ['nepal', 'kathmandu', 'himalaya'], mode: 'custom', lat: 28.3949, lon: 84.1240, radius: 700 },
    { terms: ['peru', 'lima'], mode: 'custom', lat: -9.1899, lon: -75.0152, radius: 1100 },
    { terms: ['ecuador', 'quito'], mode: 'custom', lat: -1.8312, lon: -78.1834, radius: 600 },
    { terms: ['china', 'sichuan', 'tibet'], mode: 'custom', lat: 35.8617, lon: 104.1954, radius: 2000 },
    { terms: ['iran', 'tehran'], mode: 'custom', lat: 32.4279, lon: 53.6880, radius: 1200 },
    { terms: ['afghanistan', 'kabul'], mode: 'custom', lat: 33.9391, lon: 67.7100, radius: 900 },
    { terms: ['pakistan', 'karachi', 'islamabad'], mode: 'custom', lat: 30.3753, lon: 69.3451, radius: 1100 },
    { terms: ['caribbean', 'puerto rico', 'haiti', 'dominican republic'], mode: 'custom', lat: 18.7357, lon: -70.1627, radius: 900 },
    { terms: ['ring of fire'], mode: 'custom', lat: 0, lon: 180, radius: 9000 },
    { terms: ['pacific'], mode: 'custom', lat: 0, lon: -160, radius: 6000 },
    { terms: ['mediterranean'], mode: 'custom', lat: 38, lon: 17, radius: 1500 },
    { terms: ['atlantic'], mode: 'custom', lat: 20, lon: -40, radius: 4000 },
  ];

  const NATURAL_MONTHS = {
    jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
    may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7,
    sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
  };

  function parseNaturalDate(token, year) {
    // Accepts "2026-05-01", "may 1 2026", "may 1", "5/1/2026", "5/1"
    const iso = token.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (iso) {
      const d = new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
      return Number.isNaN(d.getTime()) ? null : d;
    }
    const slash = token.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
    if (slash) {
      const y = slash[3] ? Number(slash[3].length === 2 ? '20' + slash[3] : slash[3]) : year;
      const d = new Date(Date.UTC(y, Number(slash[1]) - 1, Number(slash[2])));
      return Number.isNaN(d.getTime()) ? null : d;
    }
    const monthName = token.match(/^([a-z]+)\s+(\d{1,2})(?:[,\s]+(\d{4}))?$/i);
    if (monthName) {
      const m = NATURAL_MONTHS[monthName[1].toLowerCase()];
      if (m == null) return null;
      const y = monthName[3] ? Number(monthName[3]) : year;
      const d = new Date(Date.UTC(y, m, Number(monthName[2])));
      return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
  }

  const NATURAL_QUERY_BLOCKLIST = [
    'delete',
    'drop',
    'truncate',
    'insert',
    'update',
    'alter',
    'create',
    'replace',
    'merge',
    'grant',
    'revoke',
    'execute',
    'exec',
    'copy',
    'vacuum',
    'wipe',
    'remove records',
    'clear table',
    'delete table',
    'drop table',
    'schema',
    'password',
    'secret',
    'token',
  ];

  function parseNaturalQuery(text) {
    const raw = String(text || '').trim();
    const normalized = raw.toLowerCase();
    if (normalized.length < 4) {
      return { error: 'Describe a search with a magnitude, time, location, or limit.' };
    }
    const blocked = NATURAL_QUERY_BLOCKLIST.find(term => normalized.includes(term));
    if (blocked) {
      return { error: `Blocked unsafe request containing "${blocked}". This tool only supports read-only earthquake searches.` };
    }
    if (/[;]|--|\/\*|\*\/|\bunion\b|\bselect\s+.+\s+from\b|\bwhere\s+\w+\s*[=<>]/i.test(raw)) {
      return { error: 'Blocked SQL-like input. Use plain search language such as "M5+ near Japan last 7 days".' };
    }

    const parsed = {
      minMag: null,
      maxMag: null,
      lookbackHours: null,
      limit: null,
      useDates: false,
      startDate: null,
      endDate: null,
      location: null,
      notes: [],
    };

    const magPlus = normalized.match(/(?:m|mag(?:nitude)?\s*)(\d+(?:\.\d+)?)\s*(?:\+|and above|and up|and higher|or higher|or above|or more|or greater|plus)/i);
    const minMag = magPlus || normalized.match(/(?:above|over|greater than|at least|starting from|from|min(?:imum)?(?: magnitude)?|magnitude\s*(?:>=|>|over))\s*(?:m|mag)?\s*(\d+(?:\.\d+)?)/i);
    const maxMag = normalized.match(/(?:below|under|less than|no more than|up to|max(?:imum)?(?: magnitude)?|magnitude\s*(?:<=|<|under))\s*(?:m|mag)?\s*(\d+(?:\.\d+)?)/i);
    const rangeMag = normalized.match(/(?:between|from)\s*(?:m|mag(?:nitude)?\s*)?(\d+(?:\.\d+)?)\s*(?:and|to|-|–|—|through)\s*(?:m|mag(?:nitude)?\s*)?(\d+(?:\.\d+)?)/i);
    if (rangeMag) {
      parsed.minMag = Number(rangeMag[1]);
      parsed.maxMag = Number(rangeMag[2]);
    } else {
      if (minMag) parsed.minMag = Number(minMag[1]);
      if (maxMag) parsed.maxMag = Number(maxMag[1]);
    }
    // Postfix range: "4 mag to 7 magni", "M4 magnitude to M7 magni", "3 through 5 mag"
    if (parsed.minMag == null && parsed.maxMag == null) {
      const rangePostfix = normalized.match(/\b(?:m\s*)?(\d+(?:\.\d+)?)\s*(?:m|mag(?:ni(?:tude)?)?)\s*(?:to|through|-|–|—|until)\s*(?:m\s*)?(\d+(?:\.\d+)?)\s*(?:m|mag(?:ni(?:tude)?)?)?\b/i);
      if (rangePostfix) {
        parsed.minMag = Number(rangePostfix[1]);
        parsed.maxMag = Number(rangePostfix[2]);
      }
    }
    // Bare "magnitude 5" with no qualifier -> treat as floor
    if (parsed.minMag == null && parsed.maxMag == null) {
      const bare = normalized.match(/\b(?:m|mag(?:ni(?:tude)?)?)\s*(\d+(?:\.\d+)?)\b/i);
      if (bare) parsed.minMag = Number(bare[1]);
    }

    const now = new Date();
    const lastTime = normalized.match(/(?:last|past|over the (?:last|past))\s*(\d+)\s*(hour|hours|hr|hrs|day|days|week|weeks|month|months)/i);
    if (lastTime) {
      const amount = Number(lastTime[1]);
      const unit = lastTime[2];
      const hours = unit.startsWith('week') ? amount * 168
        : unit.startsWith('month') ? amount * 24 * 30
        : unit.startsWith('day') ? amount * 24
        : amount;
      parsed.lookbackHours = hours;
    } else if (/\b(today|past day|last 24)\b/.test(normalized)) {
      parsed.lookbackHours = 24;
    } else if (/\byesterday\b/.test(normalized)) {
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
      const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      parsed.useDates = true;
      parsed.startDate = start;
      parsed.endDate = end;
    } else if (/\b(this week|past week|last week)\b/.test(normalized)) {
      parsed.lookbackHours = 168;
    } else if (/\b(this month|past month|last month)\b/.test(normalized)) {
      parsed.lookbackHours = 24 * 30;
    } else if (/\b(this year|past year|last year)\b/.test(normalized)) {
      parsed.lookbackHours = 24 * 365;
    }

    // Absolute "since 2026-05-01" or "since may 1"
    const since = normalized.match(/\bsince\s+(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|[a-z]+\s+\d{1,2}(?:[,\s]+\d{4})?)/i);
    if (since) {
      const d = parseNaturalDate(since[1].trim(), now.getUTCFullYear());
      if (d) {
        parsed.useDates = true;
        parsed.startDate = d;
        parsed.endDate = now;
        parsed.lookbackHours = null;
      }
    }
    // "between A and B" / "from A to B"
    const between = normalized.match(/\b(?:between|from)\s+(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|[a-z]+\s+\d{1,2}(?:[,\s]+\d{4})?)\s+(?:and|to|-|–|—)\s+(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|[a-z]+\s+\d{1,2}(?:[,\s]+\d{4})?)/i);
    if (between) {
      const a = parseNaturalDate(between[1].trim(), now.getUTCFullYear());
      const b = parseNaturalDate(between[2].trim(), now.getUTCFullYear());
      if (a && b && a <= b) {
        parsed.useDates = true;
        parsed.startDate = a;
        parsed.endDate = b;
        parsed.lookbackHours = null;
      }
    }

    const limit = normalized.match(/(?:limit|top|first|max(?:imum)?|show)\s*(\d+)\b/i);
    if (limit) parsed.limit = Number(limit[1]);

    const nearMe = normalized.includes('near me') || normalized.includes('my location') || normalized.includes('nearby');
    if (nearMe) {
      parsed.location = { mode: 'geolocate', label: 'near your location' };
    } else if (normalized.includes('worldwide') || normalized.includes('global')) {
      parsed.location = { mode: 'none', label: 'worldwide' };
    } else {
      const found = NATURAL_LOCATIONS.find(item => item.terms.some(term => normalized.includes(term)));
      if (found) parsed.location = { ...found, label: found.terms[0] };
    }

    const radius = normalized.match(/(?:within|radius|inside)\s*(\d+(?:\.\d+)?)\s*(?:km|kilometers|kilometres|mi|miles)/i);
    if (radius && parsed.location) {
      const value = Number(radius[1]);
      parsed.location.radius = radius[0].includes('mi') ? Math.round(value * 1.60934) : value;
    }

    if (parsed.minMag != null && (!Number.isFinite(parsed.minMag) || parsed.minMag < 0 || parsed.minMag > 10)) return { error: 'Magnitude must be between 0 and 10.' };
    if (parsed.maxMag != null && (!Number.isFinite(parsed.maxMag) || parsed.maxMag < 0 || parsed.maxMag > 10)) return { error: 'Magnitude must be between 0 and 10.' };
    if (parsed.minMag != null && parsed.maxMag != null && parsed.minMag > parsed.maxMag) return { error: 'Minimum magnitude cannot be greater than maximum magnitude.' };
    if (parsed.lookbackHours != null && (!Number.isFinite(parsed.lookbackHours) || parsed.lookbackHours < 1)) return { error: 'Time window must be at least 1 hour.' };
    if (parsed.limit != null && (!Number.isFinite(parsed.limit) || parsed.limit < 1)) return { error: 'Limit must be a positive number.' };

    if (parsed.minMag == null && parsed.maxMag == null && parsed.lookbackHours == null && parsed.limit == null && !parsed.location && !parsed.useDates) {
      return { error: 'I could not find a supported filter. Try mentioning magnitude, time, location, or limit.' };
    }
    return parsed;
  }

  function toLocalDateTimeInputValue(date) {
    if (!date || Number.isNaN(date.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
  }

  function adaptLLMResult(data) {
    const result = {
      minMag: data.minMag,
      maxMag: data.maxMag,
      lookbackHours: data.lookbackHours,
      limit: data.limit,
      useDates: false,
      startDate: null,
      endDate: null,
      location: null,
      notes: [],
      interpretation: typeof data.interpretation === 'string' ? data.interpretation : '',
      unrecognized: Array.isArray(data.unrecognized) ? data.unrecognized : [],
    };
    if (data.startDate && data.endDate) {
      const start = new Date(`${data.startDate}T00:00:00Z`);
      const end = new Date(`${data.endDate}T23:59:59Z`);
      if (!Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime())) {
        result.useDates = true;
        result.startDate = start;
        result.endDate = end;
      }
    }
    if (data.geolocate) {
      result.location = { mode: 'geolocate', label: 'near your location' };
    } else if (data.worldwide) {
      result.location = { mode: 'none', label: 'worldwide' };
    } else if (data.locationName) {
      const lower = String(data.locationName).toLowerCase();
      const found = NATURAL_LOCATIONS.find(item =>
        item.terms.some(term => lower.includes(term) || term.includes(lower))
      );
      if (found) {
        result.location = { ...found, label: data.locationName };
      } else if (Number.isFinite(data.lat) && Number.isFinite(data.lon)) {
        result.location = { mode: 'custom', lat: data.lat, lon: data.lon, radius: data.radiusKm || 500, label: data.locationName };
      } else {
        result.notes.push(`Location "${data.locationName}" not recognized. Pick a known region or set custom coordinates.`);
      }
    } else if (Number.isFinite(data.lat) && Number.isFinite(data.lon)) {
      result.location = { mode: 'custom', lat: data.lat, lon: data.lon, radius: data.radiusKm || 500, label: `${data.lat.toFixed(2)}, ${data.lon.toFixed(2)}` };
    }
    if (result.location && Number.isFinite(data.radiusKm)) {
      result.location.radius = data.radiusKm;
    }
    return result;
  }

  async function tryLLMParse(text) {
    try {
      const res = await fetch('/api/parse-query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: text }),
      });
      const data = await res.json().catch(() => null);
      if (res.status === 503) return { source: 'llm-not-configured' };
      if (res.status === 502) return { source: 'llm-upstream-error', detail: data?.error || '' };
      if (!data) return { source: 'llm-unavailable' };
      if (data.ok === true) return { source: 'llm', parsed: adaptLLMResult(data) };
      if (data.ok === false && res.status === 200) {
        return { source: 'llm-rejected', error: data.error || 'The model could not parse that query.' };
      }
      return { source: 'llm-unavailable' };
    } catch (_) {
      return { source: 'llm-network-error' };
    }
  }

  async function applyNaturalQuery() {
    const text = customEls.naturalQuery?.value || '';
    setNaturalStatus('Parsing…');
    const llmResult = await tryLLMParse(text);
    let parsed;
    let source = 'rules';
    if (llmResult.source === 'llm') {
      parsed = llmResult.parsed;
      source = 'llm';
    } else {
      parsed = parseNaturalQuery(text);
      if (parsed.error && llmResult.source === 'llm-rejected') {
        setNaturalStatus(llmResult.error, true);
        return;
      }
    }
    if (parsed.error) {
      setNaturalStatus(parsed.error, true);
      return;
    }

    if (parsed.minMag != null && customEls.minMag) customEls.minMag.value = String(parsed.minMag);
    if (parsed.maxMag != null && customEls.maxMag) customEls.maxMag.value = String(parsed.maxMag);
    if (customEls.minMag) customEls.minMag.dispatchEvent(new Event('input'));
    if (customEls.maxMag) customEls.maxMag.dispatchEvent(new Event('input'));
    if (parsed.useDates && parsed.startDate && parsed.endDate) {
      if (customEls.useDates) customEls.useDates.checked = true;
      if (customEls.datesWrap) customEls.datesWrap.style.display = 'block';
      if (customEls.start) customEls.start.value = toLocalDateTimeInputValue(parsed.startDate);
      if (customEls.end) customEls.end.value = toLocalDateTimeInputValue(parsed.endDate);
    } else if (parsed.lookbackHours != null && customEls.lookback) {
      customEls.lookback.value = String(Math.min(168, Math.max(1, Math.round(parsed.lookbackHours))));
      if (customEls.useDates) customEls.useDates.checked = false;
      if (customEls.datesWrap) customEls.datesWrap.style.display = 'none';
      customEls.lookback.dispatchEvent(new Event('input'));
    }
    if (parsed.limit != null && customEls.limit) {
      customEls.limit.value = String(Math.min(2000, Math.max(10, Math.round(parsed.limit))));
      customEls.limit.dispatchEvent(new Event('input'));
    }
    if (parsed.location && customEls.locationMode) {
      customEls.locationMode.value = parsed.location.mode;
      customEls.locationMode.dispatchEvent(new Event('change'));
      if (parsed.location.mode === 'custom') {
        if (customEls.lat) customEls.lat.value = String(parsed.location.lat);
        if (customEls.lon) customEls.lon.value = String(parsed.location.lon);
      }
      if (parsed.location.radius && customEls.radius) customEls.radius.value = String(Math.round(parsed.location.radius));
    }
    const parts = [];
    if (parsed.minMag != null || parsed.maxMag != null) parts.push(`M${parsed.minMag ?? 0}-${parsed.maxMag ?? 9}`);
    if (parsed.useDates && parsed.startDate && parsed.endDate) {
      const fmt = (d) => d.toISOString().slice(0, 10);
      parts.push(`${fmt(parsed.startDate)} → ${fmt(parsed.endDate)}`);
    } else if (parsed.lookbackHours != null) {
      parts.push(`last ${Math.round(parsed.lookbackHours)}h`);
    }
    if (parsed.location) parts.push(parsed.location.label);
    if (parsed.limit != null) parts.push(`limit ${Math.round(parsed.limit)}`);
    const via = source === 'llm' ? ' · AI' : ' · rules';
    const statusBits = [`Applied${via}: ${parts.join(', ')}.`];
    if (source === 'llm' && parsed.interpretation) {
      statusBits.push(`Read as: "${parsed.interpretation}"`);
    }
    if (parsed.unrecognized && parsed.unrecognized.length) {
      statusBits.push(`Skipped: ${parsed.unrecognized.map(w => `"${w}"`).join(', ')}`);
    }
    statusBits.push('Review, then run the query.');
    setNaturalStatus(statusBits.join(' '));
    if (parsed.notes && parsed.notes.length) {
      setCustomStatus(parsed.notes.join(' '));
    } else {
      setCustomStatus('Natural-language filters applied. Click Run Query to search.');
    }
  }

  function setBuilderShapeStatus(message) {
    if (customEls.shapeStatus) customEls.shapeStatus.textContent = message || '';
  }

  function clearBuilderShape() {
    if (builderMapState.layer) builderMapState.layer.clearLayers();
    builderMapState.shape = null;
    builderMapState.polygonPoints = [];
    builderMapState.rectangleAnchor = null;
    if (builderMapState.polygonPreview) {
      builderMapState.polygonPreview.remove();
      builderMapState.polygonPreview = null;
    }
    setBuilderShapeStatus('No shape selected — runs as unrestricted area filter.');
  }

  function setActiveBuilderTool(tool) {
    builderMapState.activeTool = tool;
    builderMapState.polygonPoints = [];
    builderMapState.rectangleAnchor = null;
    if (builderMapState.polygonPreview) {
      builderMapState.polygonPreview.remove();
      builderMapState.polygonPreview = null;
    }
    (customEls.toolButtons || []).forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tool === tool);
    });
    const map = builderMapState.map;
    if (!map) return;
    const container = map.getContainer();
    if (container) container.style.cursor = tool ? 'crosshair' : '';
    if (tool === 'circle') setBuilderShapeStatus('Click the map to set the circle center, then drag the radius handle.');
    else if (tool === 'rectangle') setBuilderShapeStatus('Click two opposite corners to draw a rectangle.');
    else if (tool === 'polygon') setBuilderShapeStatus('Click to add vertices. Double-click (or press Enter) to close the polygon.');
    else setBuilderShapeStatus('No shape selected — runs as unrestricted area filter.');
  }

  function haversineKm(a, b) {
    const toRad = (v) => Number(v) * Math.PI / 180;
    const lat1 = toRad(a.lat);
    const lat2 = toRad(b.lat);
    const dlat = toRad(b.lat - a.lat);
    const dlon = toRad(b.lng - a.lng);
    const h = Math.sin(dlat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dlon / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  function drawBuilderCircle(centerLatLng, radiusKm) {
    if (!builderMapState.layer) return;
    builderMapState.layer.clearLayers();
    const circle = L.circle(centerLatLng, {
      radius: radiusKm * 1000,
      color: '#f59e0b',
      weight: 2,
      fillColor: '#f59e0b',
      fillOpacity: 0.14,
    });
    builderMapState.layer.addLayer(circle);
    const center = L.marker(centerLatLng, { draggable: true }).addTo(builderMapState.layer);
    const handleLatLng = [centerLatLng.lat + radiusKm / 111, centerLatLng.lng];
    const handle = L.marker(handleLatLng, {
      draggable: true,
      icon: L.divIcon({ className: 'builder-radius-handle', html: '<span></span>', iconSize: [18, 18], iconAnchor: [9, 9] }),
    }).addTo(builderMapState.layer);
    const sync = () => {
      const c = center.getLatLng();
      const r = Math.max(5, Math.min(5000, haversineKm(c, handle.getLatLng())));
      circle.setLatLng(c);
      circle.setRadius(r * 1000);
      builderMapState.shape = { type: 'circle', center: { lat: c.lat, lon: c.lng }, radius_km: r };
      setBuilderShapeStatus(`Circle ${r.toFixed(0)} km around ${c.lat.toFixed(3)}, ${c.lng.toFixed(3)}.`);
    };
    center.on('drag', () => {
      const c = center.getLatLng();
      const r = circle.getRadius() / 1000;
      handle.setLatLng([c.lat + r / 111, c.lng]);
      sync();
    });
    handle.on('drag', sync);
    sync();
  }

  function drawBuilderRectangle(corner1, corner2) {
    if (!builderMapState.layer) return;
    builderMapState.layer.clearLayers();
    const bounds = L.latLngBounds(corner1, corner2);
    const rect = L.rectangle(bounds, {
      color: '#facc15',
      weight: 2,
      fillColor: '#facc15',
      fillOpacity: 0.14,
    });
    builderMapState.layer.addLayer(rect);
    const sw = bounds.getSouthWest();
    const ne = bounds.getNorthEast();
    builderMapState.shape = {
      type: 'rectangle',
      bbox: { minLon: sw.lng, minLat: sw.lat, maxLon: ne.lng, maxLat: ne.lat },
    };
    setBuilderShapeStatus(`Rectangle ${sw.lat.toFixed(2)}/${sw.lng.toFixed(2)} → ${ne.lat.toFixed(2)}/${ne.lng.toFixed(2)}.`);
  }

  function finalizeBuilderPolygon() {
    const pts = builderMapState.polygonPoints;
    if (!pts || pts.length < 3) {
      setBuilderShapeStatus('Polygon needs at least 3 vertices — keep clicking and double-click to close.');
      return;
    }
    // Drop a near-duplicate trailing vertex caused by the first click of the dblclick.
    if (pts.length > 3) {
      const last = pts[pts.length - 1];
      const prev = pts[pts.length - 2];
      const map = builderMapState.map;
      if (map) {
        const lp1 = map.latLngToContainerPoint(last);
        const lp2 = map.latLngToContainerPoint(prev);
        const dx = lp1.x - lp2.x;
        const dy = lp1.y - lp2.y;
        if (Math.sqrt(dx * dx + dy * dy) < 12) pts.pop();
      }
    }
    if (!builderMapState.layer) return;
    builderMapState.layer.clearLayers();
    if (builderMapState.polygonPreview) {
      builderMapState.polygonPreview.remove();
      builderMapState.polygonPreview = null;
    }
    const latLngs = pts.map(p => [p.lat, p.lng]);
    const poly = L.polygon(latLngs, {
      color: '#f97316',
      weight: 2,
      fillColor: '#f97316',
      fillOpacity: 0.14,
    });
    builderMapState.layer.addLayer(poly);
    builderMapState.shape = {
      type: 'polygon',
      points: pts.map(p => ({ lat: p.lat, lon: p.lng })),
    };
    setBuilderShapeStatus(`Polygon with ${pts.length} vertices ready. Click "Run Query" to use it.`);
    // Stay in polygon mode so user can redraw if needed, but reset working set
    builderMapState.polygonPoints = [];
  }

  function refreshPolygonPreview() {
    if (!builderMapState.map) return;
    if (builderMapState.polygonPreview) {
      builderMapState.polygonPreview.remove();
      builderMapState.polygonPreview = null;
    }
    const pts = builderMapState.polygonPoints;
    if (!pts || pts.length < 1) return;
    const latLngs = pts.map(p => [p.lat, p.lng]);
    const layer = pts.length >= 2
      ? L.polyline(latLngs, { color: '#f97316', weight: 2, dashArray: '6 6' })
      : L.circleMarker(latLngs[0], { radius: 4, color: '#f97316', fillColor: '#f97316', fillOpacity: 1 });
    layer.addTo(builderMapState.map);
    builderMapState.polygonPreview = layer;
  }

  function ensureBuilderMap() {
    if (!customEls.mapContainer || typeof L === 'undefined') return null;
    if (builderMapState.map) return builderMapState.map;
    const map = L.map(customEls.mapContainer, { scrollWheelZoom: false, doubleClickZoom: false }).setView([20, 0], 2);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    builderMapState.map = map;
    builderMapState.layer = L.featureGroup().addTo(map);

    map.on('click', (event) => {
      const tool = builderMapState.activeTool;
      if (!tool) return;
      if (tool === 'circle') {
        drawBuilderCircle(event.latlng, 500);
      } else if (tool === 'rectangle') {
        if (!builderMapState.rectangleAnchor) {
          builderMapState.rectangleAnchor = event.latlng;
          setBuilderShapeStatus('Click the opposite corner to complete the rectangle.');
        } else {
          drawBuilderRectangle(builderMapState.rectangleAnchor, event.latlng);
          builderMapState.rectangleAnchor = null;
        }
      } else if (tool === 'polygon') {
        builderMapState.polygonPoints.push(event.latlng);
        refreshPolygonPreview();
        setBuilderShapeStatus(`Polygon vertex ${builderMapState.polygonPoints.length} — double-click to close.`);
      }
    });

    map.on('dblclick', () => {
      if (builderMapState.activeTool === 'polygon') finalizeBuilderPolygon();
    });

    map.getContainer().addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && builderMapState.activeTool === 'polygon') finalizeBuilderPolygon();
      if (e.key === 'Escape') {
        setActiveBuilderTool(null);
      }
    });

    setTimeout(() => map.invalidateSize(), 80);
    return map;
  }

  function initBuilderMap() {
    if (!customEls.mapContainer) return;
    ensureBuilderMap();
    (customEls.toolButtons || []).forEach(btn => {
      btn.addEventListener('click', () => {
        const tool = btn.dataset.tool;
        setActiveBuilderTool(builderMapState.activeTool === tool ? null : tool);
      });
    });
    if (customEls.clearShape) {
      customEls.clearShape.addEventListener('click', () => {
        clearBuilderShape();
        setActiveBuilderTool(null);
      });
    }
    // Re-invalidate when the Query tab becomes visible
    document.querySelectorAll('.tab-btn[data-tab="query"]').forEach(btn => {
      btn.addEventListener('click', () => {
        setTimeout(() => {
          if (builderMapState.map) builderMapState.map.invalidateSize();
        }, 150);
      });
    });
  }

  function initCustomBuilder() {
    if (!customEls.container) return;
    const syncMagBounds = () => {
      if (!customEls.minMag || !customEls.maxMag) return;
      let minVal = parseFloat(customEls.minMag.value || '0');
      let maxVal = parseFloat(customEls.maxMag.value || '9');
      if (minVal > maxVal) {
        maxVal = minVal;
        customEls.maxMag.value = String(maxVal);
      }
    };
    if (customEls.minMag) customEls.minMag.addEventListener('input', syncMagBounds);
    if (customEls.maxMag) customEls.maxMag.addEventListener('input', syncMagBounds);
    syncMagBounds();

    if (customEls.locationMode && customEls.radiusWrap) {
      const toggleLocationUI = () => {
        const mode = customEls.locationMode.value;
        const showRadius = mode !== 'none';
        const showCoords = mode === 'custom';
        customEls.radiusWrap.style.display = showRadius ? 'block' : 'none';
        if (customEls.coordsWrap) customEls.coordsWrap.style.display = showCoords ? 'block' : 'none';
      };
      customEls.locationMode.addEventListener('change', toggleLocationUI);
      toggleLocationUI();
    }
    
    if (customEls.useDates && customEls.datesWrap) {
      customEls.useDates.addEventListener('change', (e) => {
        customEls.datesWrap.style.display = e.target.checked ? 'block' : 'none';
      });
    }

    const datePresetButtons = customEls.container.querySelectorAll('.date-preset');
    if (datePresetButtons.length && customEls.start && customEls.end) {
      const applyDateRange = (start, end) => {
        if (customEls.useDates) customEls.useDates.checked = true;
        if (customEls.datesWrap) customEls.datesWrap.style.display = 'block';
        customEls.start.value = toLocalDateTimeInputValue(start);
        customEls.end.value = toLocalDateTimeInputValue(end);
        setCustomStatus(`Date range set to ${start.toISOString().slice(0, 16).replace('T', ' ')} → ${end.toISOString().slice(0, 16).replace('T', ' ')} UTC.`);
      };
      datePresetButtons.forEach(btn => {
        btn.addEventListener('click', () => {
          const now = new Date();
          const utcMidnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
          let start = null;
          let end = now;
          switch (btn.dataset.range) {
            case 'today':
              start = utcMidnight;
              break;
            case 'yesterday':
              start = new Date(utcMidnight.getTime() - 24 * 3600 * 1000);
              end = utcMidnight;
              break;
            case 'last24h':
              start = new Date(now.getTime() - 24 * 3600 * 1000);
              break;
            case 'last7d':
              start = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
              break;
            case 'last30d':
              start = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
              break;
            case 'thisMonth':
              start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
              break;
            case 'lastMonth':
              start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
              end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
              break;
            case 'ytd':
              start = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
              break;
            default:
              return;
          }
          if (start) applyDateRange(start, end);
        });
      });
    }
    
    // Sync lookback slider display
    const lookbackDisplay = customEls.container.querySelector('#customLookbackDisplay');
    if (customEls.lookback && lookbackDisplay) {
      const syncLookback = () => {
        const h = parseInt(customEls.lookback.value, 10);
        lookbackDisplay.textContent = h >= 48 && h % 24 === 0 ? `Last ${h / 24}d` : `Last ${h}h`;
      };
      customEls.lookback.addEventListener('input', syncLookback);
      syncLookback();
    }

    // Sync limit slider display
    const limitDisplay = customEls.container.querySelector('#customLimitDisplay');
    if (customEls.limit && limitDisplay) {
      const syncLimit = () => { limitDisplay.textContent = `${customEls.limit.value} events`; };
      customEls.limit.addEventListener('input', syncLimit);
      syncLimit();
    }

    setCustomStatus('Adjust the filters below, then click Run.');

    if (customEls.naturalApply) {
      customEls.naturalApply.addEventListener('click', applyNaturalQuery);
    }
    if (customEls.naturalQuery) {
      customEls.naturalQuery.addEventListener('keydown', (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          applyNaturalQuery();
        }
      });
    }

    if (customEls.runBtn) {
      customEls.runBtn.addEventListener('click', async () => {
        try {
          setCustomStatus('Running custom query…');
          customEls.runBtn.disabled = true;
          const lookbackHours = Number.isFinite(parseFloat(customEls.lookback?.value)) ? parseFloat(customEls.lookback.value) : 48;
          const minMag = Number.isFinite(parseFloat(customEls.minMag?.value)) ? parseFloat(customEls.minMag.value) : 0;
          const maxMag = Number.isFinite(parseFloat(customEls.maxMag?.value)) ? parseFloat(customEls.maxMag.value) : 9;
          const limit = Number.isFinite(parseInt(customEls.limit?.value, 10)) ? parseInt(customEls.limit.value, 10) : 400;
          if (Number.isFinite(minMag) && Number.isFinite(maxMag) && minMag > maxMag) {
            setCustomStatus('Min magnitude cannot exceed max magnitude.', true);
            return;
          }
          const mode = customEls.locationMode ? customEls.locationMode.value : 'none';
          let coords = null;
          if (mode === 'geolocate') {
            try {
              coords = await getUserLocation();
            } catch (geoErr) {
              setCustomStatus(geoErr.message || 'Location unavailable.', true);
              return;
            }
          } else if (mode === 'na') {
            coords = { latitude: 39.0, longitude: -98.0 };
          } else if (mode === 'apac') {
            coords = { latitude: 35.6762, longitude: 139.6503 };
          } else if (mode === 'custom') {
            const latVal = parseFloat(customEls.lat?.value || '');
            const lonVal = parseFloat(customEls.lon?.value || '');
            if (!Number.isFinite(latVal) || !Number.isFinite(lonVal)) {
              setCustomStatus('Enter valid lat/lon for custom coordinates.', true);
              return;
            }
            coords = { latitude: latVal, longitude: lonVal };
          }
          const end = new Date();
          const start = new Date(end.getTime() - lookbackHours * 60 * 60 * 1000);
          const params = {
            start: start.toISOString(),
            end: end.toISOString(),
            minmag: Number.isFinite(minMag) ? minMag.toString() : undefined,
            maxmag: Number.isFinite(maxMag) ? maxMag.toString() : undefined,
            limit: limit.toString(),
            format: 'geojson',
          };
          if (customEls.useDates?.checked) {
            const startVal = customEls.start?.value;
            const endVal = customEls.end?.value;
            if (startVal) params.start = new Date(startVal).toISOString();
            if (endVal) params.end = new Date(endVal).toISOString();
            if (params.start && params.end && new Date(params.start) > new Date(params.end)) {
              setCustomStatus('Start time must be before end time.', true);
              return;
            }
          }
          if (coords) {
            params.lat = coords.latitude.toFixed(4);
            params.lon = coords.longitude.toFixed(4);
            const radiusVal = Number.isFinite(parseFloat(customEls.radius?.value)) ? parseFloat(customEls.radius.value) : 500;
            params.radius_km = radiusVal.toString();
          }
          const drawnShape = builderMapState.shape;
          if (drawnShape) {
            // A drawn map shape supersedes any dropdown-based location filter.
            delete params.lat;
            delete params.lon;
            delete params.radius_km;
            if (drawnShape.type === 'circle') {
              params.lat = drawnShape.center.lat.toFixed(4);
              params.lon = drawnShape.center.lon.toFixed(4);
              params.radius_km = drawnShape.radius_km.toFixed(1);
            } else if (drawnShape.type === 'rectangle') {
              const b = drawnShape.bbox;
              params.bbox = `${b.minLon.toFixed(5)},${b.minLat.toFixed(5)},${b.maxLon.toFixed(5)},${b.maxLat.toFixed(5)}`;
            } else if (drawnShape.type === 'polygon') {
              params.polygon = drawnShape.points.map(p => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
            }
          }
          const { rows, url, meta } = await fetchQuickData(params);
          quickState.rows = rows;
          quickState.lastUrl = url;
          quickState.preset = { id: 'custom', label: 'Custom Query' };
          quickState.page = 0;
          quickState.limit = params.limit;

          renderQuickChart(rows);
          renderQuickTable(rows);
          updateQuickActions(rows, url, quickState.preset, meta);
          applyQuickRowsToMain(rows, quickState.preset);

          const viewRows = cleanRows(rows);
          const countMsg = viewRows.length ? `${viewRows.length} events loaded${meta.truncated ? ' (limit reached)' : ''}` : 'No events found';
          setCustomStatus(countMsg, viewRows.length === 0);
          setQuickStatus(countMsg, viewRows.length === 0);
        } catch (err) {
          console.error(err);
          setCustomStatus(err.message || 'Failed to run custom query.', true);
        } finally {
          customEls.runBtn.disabled = false;
        }
      });
    }
  }
  
  async function fetchQuickData(params) {
    const endpoint = getApiEndpoint();
    const queryString = buildQueryString(params);
    const url = `${endpoint}?${queryString}`;
    const res = await fetch(url, { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok) {
      const errMsg = data?.error || data?.message || `HTTP ${res.status}`;
      throw new Error(errMsg);
    }
    const rows = normalizeApiRows(data).filter(r => {
      const minMag = Number(params.minmag);
      const maxMag = Number(params.maxmag);
      const passesMin = Number.isFinite(minMag) ? r.mag >= minMag : true;
      const passesMax = Number.isFinite(maxMag) ? r.mag <= maxMag : true;
      return passesMin && passesMax;
    });
    const meta = {
      count: Array.isArray(rows) ? rows.length : 0,
      truncated: params.limit && rows.length >= Number(params.limit),
    };
    return { rows, url, meta };
  }
  
  function applyQuickRowsToMain(rows, preset) {
    if (!Array.isArray(rows)) return;
    const mapped = rows.map(r => {
      const time = r.time instanceof Date ? r.time : new Date(r.time || r.time_utc);
      return {
        time,
        time_iso: r.time_iso || (!Number.isNaN(time.getTime()) ? time.toISOString() : undefined),
        mag: r.mag,
        depth: r.depth,
        place: r.place,
        region: extractRegion(r.place),
        v1_id: r.v1_id,
        sourceEventId: r.sourceEventId || r.canonical_src_event_id || r.src_event_id || r.v1_id || null,
        latitude: Number.isFinite(Number(r.latitude)) ? Number(r.latitude) : null,
        longitude: Number.isFinite(Number(r.longitude)) ? Number(r.longitude) : null,
        lastUpdated: r.lastUpdated ? new Date(r.lastUpdated) : parseV1Time(r.last_updated),
      };
    });
    const finalRows = cleanRows(mapped);
    // Expand time window to fit query range, but cap at 7 days
    if (finalRows.length > 1) {
      const minTime = finalRows[0].time.getTime();
      const maxTime = finalRows[finalRows.length - 1].time.getTime();
      const hoursSpan = (maxTime - minTime) / (1000 * 60 * 60);
      TIME_WINDOW_HOURS = Math.min(MAX_TIME_WINDOW_HOURS, Math.max(DEFAULT_TIME_WINDOW_HOURS, Math.ceil(hoursSpan + 2)));
    }
    state.activeQueryLabel = preset ? preset.label : null;
    syncChartWindowSlider();
    setMainData(finalRows, preset ? preset.label : 'Quick query');
  }
  
  function syncChartWindowSlider() {
    const slider = document.getElementById('chartWindowSlider');
    const display = document.getElementById('chartWindowDisplay');
    if (slider) slider.value = String(Math.min(MAX_TIME_WINDOW_HOURS, Math.max(1, Math.round(TIME_WINDOW_HOURS))));
    if (display) {
      const h = Math.round(TIME_WINDOW_HOURS);
      display.textContent = formatHoursLabel(h);
    }
  }

  function resetToBaseData() {
    if (!state.baseSaved || !state.baseData.length) return;
    TIME_WINDOW_HOURS = DEFAULT_TIME_WINDOW_HOURS;
    syncChartWindowSlider();
    state.activeQueryLabel = null;
    setMainData(cloneDataset(state.baseData), 'Live feed');
  }
  
  function clearQuickResults() {
    quickState.rows = [];
    quickState.page = 0;
    quickState.lastUrl = '';
    quickState.preset = null;
    quickState.limit = null;
    if (quickEls.actions) quickEls.actions.style.display = 'none';
    setQuickStatus('Cleared quick results. Showing live feed.');
    updateQuickActions([], '', null, null);
    renderQuickChart([]);
    renderQuickTable([]);
    resetToBaseData();
  }
  
  async function handleQuickPreset(preset, button) {
    try {
      setQuickStatus(`Running “${preset.label}”…`);
      if (button) button.disabled = true;
      let params = null;
      if (preset.requiresGeo) {
        try {
          const coords = await getUserLocation();
          params = preset.buildParams(coords);
        } catch (geoErr) {
          setQuickStatus(geoErr.message || 'Location unavailable.', true);
          return;
        }
      } else {
        params = preset.buildParams();
      }
      
      if (!params) {
        setQuickStatus('Missing query parameters for this preset.', true);
        return;
      }
      
      params.format = params.format || 'geojson';
      params.limit = params.limit || '400';
      quickState.limit = params.limit;
      
      const { rows, url, meta } = await fetchQuickData(params);
      quickState.rows = rows;
      quickState.lastUrl = url;
      quickState.preset = preset;
      quickState.page = 0;
      
      renderQuickChart(rows);
      renderQuickTable(rows);
      updateQuickActions(rows, url, preset, meta);
      applyQuickRowsToMain(rows, preset);
      
      const countMsg = rows.length ? `${rows.length} events loaded${meta.truncated ? ' (limit reached)' : ''}` : 'No events found';
      setQuickStatus(countMsg, rows.length === 0);
    } catch (err) {
      console.error(err);
      setQuickStatus(err.message || 'Failed to run query.', true);
      renderQuickChart([]);
      renderQuickTable([]);
      updateQuickActions([], '', null, null);
      setMainData(state.baseData || [], 'Live feed');
    } finally {
      if (button) button.disabled = false;
    }
  }
  
  function buildQuickPresetButtons() {
    if (!quickEls.presets) return;
    quickEls.presets.innerHTML = '';
    QUICK_PRESETS.forEach(preset => {
      const btn = document.createElement('button');
      btn.className = 'qq-btn';
      btn.innerHTML = `<strong>${preset.label}</strong><span>${preset.detail}</span>`;
      btn.addEventListener('click', () => handleQuickPreset(preset, btn));
      quickEls.presets.appendChild(btn);
    });
  }
  
  function bindQuickExports() {
    if (quickEls.exportJson) quickEls.exportJson.addEventListener('click', () => exportQuickData('json'));
    if (quickEls.exportCsv) quickEls.exportCsv.addEventListener('click', () => exportQuickData('csv'));
    if (quickEls.exportXlsx) quickEls.exportXlsx.addEventListener('click', () => exportQuickData('xlsx'));
    if (quickEls.clear) quickEls.clear.addEventListener('click', clearQuickResults);
    if (quickEls.prevPage) quickEls.prevPage.addEventListener('click', () => changeQuickPage(-1));
    if (quickEls.nextPage) quickEls.nextPage.addEventListener('click', () => changeQuickPage(1));
  }
  
  function initQuickQueries() {
    if (!quickEls.section) return;
    if (window.EMBED_MODE) {
      quickEls.section.style.display = 'none';
      return;
    }
    buildQuickPresetButtons();
    bindQuickExports();
    setQuickStatus('Select a preset to run a quick query.');
    initCustomBuilder();
    initBuilderMap();
  }

  function changeQuickPage(delta) {
    if (!quickState.rows.length) return;
    const rows = cleanRows(quickState.rows);
    const totalPages = Math.max(1, Math.ceil(rows.length / quickState.pageSize));
    quickState.page = Math.min(Math.max(0, quickState.page + delta), totalPages - 1);
    renderQuickTable(rows);
  }

  function buildDataset(data) {
    if (state.chartType === 'mag') {
      const points = data.map(d => ({ x: d.time, y: d.mag, place: d.place, depth: d.depth, v1_id: d.v1_id }));
      return {
        datasets: [{
          label: 'Magnitude',
          data: points,
          type: 'bar',
          backgroundColor: getChartColors().accent,
          borderWidth: 0,
          barThickness: 8,
          maxBarThickness: 12,
        }],
        yTitle: 'Magnitude',
      };
    } else {
      const points = data
        .filter(d => Number.isFinite(d.depth))
        .map(d => ({ x: d.time, y: d.depth, place: d.place, mag: d.mag, v1_id: d.v1_id }));
      return {
        datasets: [{
          label: 'Depth (km)',
          data: points,
          type: 'bar',
          backgroundColor: 'rgba(245,158,11,0.42)',
          borderColor: 'rgba(245,158,11,1)',
          borderWidth: 1,
          barThickness: 8,
          maxBarThickness: 12,
        }],
        yTitle: 'Depth (km)',
      };
    }
  }

  function ensureChart() {
    if (state.chart) return state.chart;
    const ctx = els.chartCanvas.getContext('2d');
    const c = getChartColors();
    state.chart = new Chart(ctx, {
      type: 'bar',
      data: { labels: [], datasets: [] },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: {
            type: 'time',
            time: {
              unit: 'hour',
              tooltipFormat: 'PP HH:mm',
              displayFormats: {
                hour: 'MMM d, HH:mm',
                minute: 'MMM d, HH:mm',
                day: 'MMM d'
              }
            },
            ticks: {
              autoSkip: true,
              source: 'auto',
              minRotation: 45,
              maxRotation: 75,
              color: c.text,
            },
            bounds: 'ticks',
            grid: { color: c.grid },
          },
          y: {
            beginAtZero: true,
            grid: { color: c.grid },
            ticks: { color: c.text },
            title: {
              display: true,
              text: '',
              color: c.text,
              font: { weight: 'bold', size: 14 },
            },
          }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: c.tooltipBg,
            borderColor: c.tooltipBorder,
            borderWidth: 1,
            titleColor: c.text,
            bodyColor: c.text,
            callbacks: {
              title: (items) => {
                const it = items[0];
                const d = it?.parsed?.x ? new Date(it.parsed.x) : (it?.raw?.x ? new Date(it.raw.x) : null);
                return d ? fmtTime(d) : '';
              },
              label: item => {
                const v = item.raw;
                const yVal = typeof v === 'object' && v && 'y' in v ? v.y : (typeof item.parsed?.y === 'number' ? item.parsed.y : v);
                const y = typeof yVal === 'number' ? yVal : Number(yVal);
                const formatted = Number.isFinite(y) ? y.toFixed(1) : String(yVal);
                return state.chartType === 'mag' ? `Magnitude: ${formatted}` : `Depth: ${formatted} km`;
              },
              afterLabel: item => {
                const v = item.raw;
                if (typeof v !== 'object' || !v) return [];
                const lines = [];
                if (state.chartType === 'mag' && Number.isFinite(v.depth)) {
                  lines.push(`Depth: ${v.depth.toFixed(1)} km`);
                } else if (state.chartType === 'depth' && Number.isFinite(v.mag)) {
                  lines.push(`Magnitude: ${v.mag.toFixed(1)}`);
                }
                if (v.place) lines.push(`Location: ${v.place}`);
                return lines;
              },
            }
          }
        },
        onClick: (_, elements, chart) => {
          const point = elements?.[0];
          if (!point) return;
          const raw = chart.data.datasets?.[point.datasetIndex]?.data?.[point.index];
          if (raw?.v1_id) openEventDetail(raw.v1_id);
        },
      }
    });
    return state.chart;
  }

  function markerColor(mag) {
    if (mag >= 7) return '#ef4444';
    if (mag >= 6) return '#f97316';
    if (mag >= 5) return '#f59e0b';
    if (mag >= 3) return '#fcd34d';
    return '#9a9aa3';
  }

  function markerRadius(mag) {
    const magnitude = Number.isFinite(Number(mag)) ? Math.max(0, Number(mag)) : 0;
    const minMag = 2;
    const maxMag = 7.5;
    const minRadius = 5;
    const maxRadius = 46;
    const clampedMag = Math.min(maxMag, Math.max(minMag, magnitude));
    const energy = Math.pow(10, 1.5 * (clampedMag - minMag));
    const maxEnergy = Math.pow(10, 1.5 * (maxMag - minMag));
    const scaled = Math.pow((energy - 1) / (maxEnergy - 1), 0.12);
    return minRadius + (maxRadius - minRadius) * scaled;
  }

  function shapeSvg(shape, fill, stroke, strokeWidth) {
    const s = 64;
    const c = s / 2;
    const r = (s / 2) - strokeWidth;
    const common = `fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linejoin="round"`;
    if (shape === 'square') {
      const m = strokeWidth;
      return `<rect x="${m}" y="${m}" width="${s - 2 * m}" height="${s - 2 * m}" ${common} />`;
    }
    if (shape === 'triangle') {
      const h = r * Math.sqrt(3);
      const top = c - r;
      const left = c - h / 2;
      const right = c + h / 2;
      const bottom = c + r / 2;
      return `<polygon points="${c},${top} ${right},${bottom} ${left},${bottom}" ${common} />`;
    }
    if (shape === 'diamond') {
      return `<polygon points="${c},${strokeWidth} ${s - strokeWidth},${c} ${c},${s - strokeWidth} ${strokeWidth},${c}" ${common} />`;
    }
    if (shape === 'hexagon') {
      const points = [];
      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI / 3) * i - Math.PI / 2;
        points.push(`${(c + r * Math.cos(ang)).toFixed(2)},${(c + r * Math.sin(ang)).toFixed(2)}`);
      }
      return `<polygon points="${points.join(' ')}" ${common} />`;
    }
    if (shape === 'star') {
      const points = [];
      const inner = r * 0.45;
      for (let i = 0; i < 10; i++) {
        const radius = i % 2 === 0 ? r : inner;
        const ang = (Math.PI / 5) * i - Math.PI / 2;
        points.push(`${(c + radius * Math.cos(ang)).toFixed(2)},${(c + radius * Math.sin(ang)).toFixed(2)}`);
      }
      return `<polygon points="${points.join(' ')}" ${common} />`;
    }
    return `<circle cx="${c}" cy="${c}" r="${r}" ${common} />`;
  }

  function createQuakeMarker(lat, lon, mag, options = {}) {
    const radius = options.radius != null ? options.radius : markerRadius(mag);
    const shape = options.shape || state.markerShape || 'circle';
    const fill = markerColor(mag);
    const stroke = options.stroke || '#ffffff';
    const strokeWidth = options.strokeWidth != null ? options.strokeWidth : (mag >= 5 ? 2.5 : 1.5);
    const fillOpacity = options.fillOpacity != null ? options.fillOpacity : (mag >= 5 ? 0.92 : 0.78);
    const className = options.className || 'quake-marker';
    if (shape === 'circle') {
      return L.circleMarker([lat, lon], {
        radius,
        className,
        color: stroke,
        weight: strokeWidth,
        fillColor: fill,
        fillOpacity,
      });
    }
    const sizePx = Math.max(8, Math.round(radius * 2));
    const svg = `<svg viewBox="0 0 64 64" width="${sizePx}" height="${sizePx}" style="opacity:${fillOpacity}; overflow:visible;">${shapeSvg(shape, fill, stroke, Math.max(1.5, strokeWidth * 1.4))}</svg>`;
    return L.marker([lat, lon], {
      icon: L.divIcon({
        className: `quake-marker-shape ${className}-shape quake-marker-shape-${shape}`,
        html: svg,
        iconSize: [sizePx, sizePx],
        iconAnchor: [sizePx / 2, sizePx / 2],
        popupAnchor: [0, -sizePx / 2],
      }),
    });
  }

  function clusterTone(count) {
    if (count >= 100) return { color: '#b91c1c', size: 54, tone: 'extreme' };
    if (count >= 50) return { color: '#dc2626', size: 48, tone: 'high' };
    if (count >= 25) return { color: '#f97316', size: 42, tone: 'elevated' };
    if (count >= 10) return { color: '#f59e0b', size: 36, tone: 'moderate' };
    return { color: '#facc15', size: 30, tone: 'low' };
  }

  function clusterIcon(cluster) {
    const count = cluster.getChildCount();
    const { color, size, tone } = clusterTone(count);
    return L.divIcon({
      html: `<span style="--cluster-color:${color};--cluster-size:${size}px;">${count}</span>`,
      className: `quake-cluster quake-cluster-${tone}`,
      iconSize: [size, size],
    });
  }

  function formatHoursLabel(hours) {
    const h = Math.round(Number(hours) || 1);
    return h >= 48 && h % 24 === 0 ? `Last ${h / 24}d` : `Last ${h}h`;
  }

  function syncMapWindowSlider() {
    const h = Math.min(MAX_TIME_WINDOW_HOURS, Math.max(1, Math.round(MAP_WINDOW_HOURS)));
    MAP_WINDOW_HOURS = h;
    if (els.mapWindowSlider) els.mapWindowSlider.value = String(h);
    if (els.mapWindowDisplay) els.mapWindowDisplay.textContent = formatHoursLabel(h);
  }

  function getMapWindowRows(rows) {
    const ordered = (rows || [])
      .filter(d => d.time && !Number.isNaN(d.time.getTime()))
      .slice()
      .sort((a, b) => a.time - b.time);
    if (!ordered.length) return [];
    const anchor = ordered[ordered.length - 1].time;
    const start = new Date(anchor.getTime() - MAP_WINDOW_HOURS * 60 * 60 * 1000);
    return ordered.filter(d => d.time >= start && d.time <= anchor);
  }

  function getTimelineRows(rows) {
    return (rows || [])
      .filter(d =>
        d.time && !Number.isNaN(d.time.getTime()) &&
        Number.isFinite(Number(d.latitude)) &&
        Number.isFinite(Number(d.longitude))
      )
      .slice()
      .sort((a, b) => a.time - b.time);
  }

  function stopMapPlayback() {
    if (state.mapTimelineTimer) {
      clearInterval(state.mapTimelineTimer);
      state.mapTimelineTimer = null;
    }
    if (els.mapPlay) els.mapPlay.textContent = 'Play';
  }

  function updateMapTimelineControls(rows) {
    const timelineRows = getTimelineRows(rows);
    const maxIndex = Math.max(0, timelineRows.length - 1);
    if (state.mapTimelineIndex > maxIndex) state.mapTimelineIndex = maxIndex;
    if (els.mapTimeSlider) {
      els.mapTimeSlider.max = String(maxIndex);
      els.mapTimeSlider.value = String(state.mapTimelineIndex);
      els.mapTimeSlider.disabled = timelineRows.length < 2;
    }
    if (!state.mapTimelineActive && els.mapTimeDisplay) {
      els.mapTimeDisplay.textContent = timelineRows.length ? 'All times' : 'No events';
    } else if (els.mapTimeDisplay) {
      const current = timelineRows[state.mapTimelineIndex];
      els.mapTimeDisplay.textContent = current ? fmtTime(current.time) : 'No events';
    }
    if (els.mapShowAll) els.mapShowAll.disabled = !state.mapTimelineActive;
    if (timelineRows.length < 2) stopMapPlayback();
    return timelineRows;
  }

  function getTimelineVisibleRows(rows) {
    const timelineRows = updateMapTimelineControls(rows);
    if (!state.mapTimelineActive || !timelineRows.length) return rows || [];
    const current = timelineRows[state.mapTimelineIndex];
    if (!current) return rows || [];
    return (rows || []).filter(d => d.time && d.time <= current.time);
  }

  function updateSummary(rows) {
    const viewRows = rows || [];
    if (els.summaryCount) els.summaryCount.textContent = String(viewRows.length);
    if (!viewRows.length) {
      if (els.summaryStrongest) els.summaryStrongest.textContent = '-';
      if (els.summaryDeepest) els.summaryDeepest.textContent = '-';
      if (els.summaryLatest) els.summaryLatest.textContent = '-';
      return;
    }

    const strongest = viewRows.reduce((best, row) => row.mag > best.mag ? row : best, viewRows[0]);
    const deepestRows = viewRows.filter(row => Number.isFinite(Number(row.depth)));
    const deepest = deepestRows.length
      ? deepestRows.reduce((best, row) => Number(row.depth) > Number(best.depth) ? row : best, deepestRows[0])
      : null;
    const latest = viewRows.reduce((best, row) => row.time > best.time ? row : best, viewRows[0]);

    if (els.summaryStrongest) {
      els.summaryStrongest.title = strongest.place || '';
      els.summaryStrongest.textContent = `M ${Number(strongest.mag).toFixed(1)}`;
    }
    if (els.summaryDeepest) {
      els.summaryDeepest.title = deepest?.place || '';
      els.summaryDeepest.textContent = deepest ? `${Number(deepest.depth).toFixed(1)} km` : '-';
    }
    if (els.summaryLatest) {
      els.summaryLatest.title = latest.place || '';
      els.summaryLatest.textContent = relativeAge(latest.time);
    }
  }

  function setStatusTile(el, text, tone) {
    if (!el) return;
    el.textContent = text;
    const item = el.closest('.system-status-item');
    if (item) {
      item.classList.remove('healthy', 'warning', 'error');
      if (tone) item.classList.add(tone);
    }
  }

  async function loadSystemStatus() {
    if (!els.statusWorker) return;
    try {
      const res = await fetch('/api/status', { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const worker = data.worker;
      const db = data.database || {};
      const failedCount = Number(data.delivery?.failed_count || 0);
      const activeSubs = Number(data.subscriptions?.active_count || 0);
      if (worker) {
        const finished = worker.finished_at ? new Date(worker.finished_at) : null;
        const ageMs = finished ? Date.now() - finished.getTime() : Infinity;
        const tone = worker.status === 'success' && ageMs < 20 * 60 * 1000 ? 'healthy' : (worker.status === 'failed' ? 'error' : 'warning');
        const workerLabel = worker.status === 'failed' ? 'Failed' : (tone === 'healthy' ? 'Healthy' : 'Stale');
        setStatusTile(els.statusWorker, workerLabel, tone);
        setStatusTile(els.statusLastRun, finished ? relativeAge(finished) : '-', tone);
      } else if (data.schema && data.schema.worker_runs === false) {
        setStatusTile(els.statusWorker, 'Setup needed', 'warning');
        setStatusTile(els.statusLastRun, 'Run schema', 'warning');
      } else {
        setStatusTile(els.statusWorker, 'No runs', 'warning');
        setStatusTile(els.statusLastRun, '-', 'warning');
      }
      const latest = db.latest_last_updated || db.latest_event_time;
      const latestFresh = latest && Date.now() - new Date(latest).getTime() < 2 * 60 * 60 * 1000;
      setStatusTile(els.statusLatestEvent, latest ? relativeAge(new Date(latest)) : '-', latestFresh ? 'healthy' : 'warning');
      setStatusTile(els.statusAlertHealth, `${activeSubs} active / ${failedCount} failed`, failedCount ? 'warning' : 'healthy');
      els.statusWorker.closest('.system-status-strip')?.removeAttribute('hidden');
      renderDeveloperStatus(data);
      return data;
    } catch (err) {
      setStatusTile(els.statusWorker, 'Status error', 'error');
      setStatusTile(els.statusLastRun, err.message, 'error');
      if (devStatusEls.workerStatus) {
        setDevText(devStatusEls.workerStatus, 'Status error');
        setDevText(devStatusEls.workerDetail, err.message);
        setDevCardTone(devStatusEls.workerStatus, 'error');
      }
      return null;
    }
  }

  function ensureMap() {
    if (!els.map || typeof L === 'undefined') return null;
    if (state.map) return state.map;
    state.map = L.map(els.map, {
      worldCopyJump: true,
      scrollWheelZoom: false,
    }).setView([20, 0], 2);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(state.map);
    state.mapLayer = typeof L.markerClusterGroup === 'function'
      ? L.markerClusterGroup({
          chunkedLoading: true,
          disableClusteringAtZoom: 7,
          maxClusterRadius: 46,
          spiderfyOnMaxZoom: true,
          showCoverageOnHover: false,
          iconCreateFunction: clusterIcon,
        }).addTo(state.map)
      : L.layerGroup().addTo(state.map);
    return state.map;
  }

  function updateMap(rows) {
    const map = ensureMap();
    if (!map || !state.mapLayer) {
      if (els.mapStatus) els.mapStatus.textContent = 'Map unavailable';
      return;
    }
    state.mapLayer.clearLayers();
    const windowRows = getMapWindowRows(rows);
    const allMappedRows = getTimelineRows(windowRows);
    const visibleRows = getTimelineVisibleRows(windowRows);
    const mappedRows = (visibleRows || []).filter(d =>
      Number.isFinite(Number(d.latitude)) &&
      Number.isFinite(Number(d.longitude))
    );
    if (els.mapStatus) {
      els.mapStatus.textContent = mappedRows.length
        ? `${mappedRows.length} of ${allMappedRows.length} mapped event${allMappedRows.length === 1 ? '' : 's'} (${formatHoursLabel(MAP_WINDOW_HOURS).toLowerCase()})`
        : `No mappable events in ${formatHoursLabel(MAP_WINDOW_HOURS).toLowerCase()}`;
    }
    const bounds = [];
    mappedRows.forEach(d => {
      const lat = Number(d.latitude);
      const lon = Number(d.longitude);
      const mag = Number.isFinite(Number(d.mag)) ? Number(d.mag) : 0;
      const radius = markerRadius(mag);
      const marker = createQuakeMarker(lat, lon, mag, { radius });
      const aftershockSummary = mag >= 4.5 ? computeAftershocks(d, state.data) : null;
      const aftershockLine = aftershockSummary && aftershockSummary.count
        ? `<div class="muted">${aftershockSummary.count} aftershock${aftershockSummary.count === 1 ? '' : 's'} tracked within ${aftershockSummary.radiusKm.toFixed(0)} km</div>`
        : '';
      marker.bindPopup(`
        <div class="quake-popup">
          <strong>M ${Number.isFinite(mag) ? mag.toFixed(1) : '?'} ${escapeHtml(d.place || 'Unknown location')}</strong>
          <div>${escapeHtml(fmtTime(d.time))}</div>
          <div>Depth: ${Number.isFinite(Number(d.depth)) ? `${Number(d.depth).toFixed(1)} km` : '?'}</div>
          ${aftershockLine}
          ${d.v1_id ? `<a href="#event=${encodeURIComponent(d.v1_id)}&lat=${encodeURIComponent(lat.toFixed(5))}&lon=${encodeURIComponent(lon.toFixed(5))}">Open details</a>` : ''}
        </div>
      `);
      marker.addTo(state.mapLayer);
      bounds.push([lat, lon]);
    });
    setTimeout(() => map.invalidateSize(), 0);
    state.mapBounds = bounds;
    if (bounds.length && !state.mapFitted && els.map.offsetWidth > 0) {
      map.fitBounds(bounds, { padding: [28, 28], maxZoom: 5 });
      state.mapFitted = true;
    }
    updateRegionalRiskGrid(windowRows);
  }

  function updateRegionalRiskGrid(rows) {
    if (!els.regionalRiskGrid) return;
    const groups = new Map();
    const now = new Date();
    (rows || []).forEach(row => {
      const region = row.region || extractRegion(row.place) || 'Unknown';
      const mag = Number(row.mag);
      if (!Number.isFinite(mag) || !row.time) return;
      const item = groups.get(region) || { region, count: 0, strongest: 0, latest: null };
      item.count += 1;
      item.strongest = Math.max(item.strongest, mag);
      item.latest = !item.latest || row.time > item.latest ? row.time : item.latest;
      groups.set(region, item);
    });
    const ranked = Array.from(groups.values()).map(item => {
      const ageHours = item.latest ? Math.max(0, (now - item.latest) / 36e5) : 168;
      const recency = Math.max(0, 1 - ageHours / 168);
      const score = Math.round(Math.min(100, item.count * 4 + item.strongest * 8 + recency * 18));
      return { ...item, score };
    }).sort((a, b) => b.score - a.score).slice(0, 8);
    els.regionalRiskGrid.innerHTML = ranked.length ? ranked.map(item => `
      <div class="regional-risk-item">
        <strong>${escapeHtml(item.region)}</strong>
        <span>Score ${escapeHtml(item.score)} / ${escapeHtml(item.count)} events / M${escapeHtml(item.strongest.toFixed(1))}</span>
      </div>
    `).join('') : '<div class="muted">No regional activity in this map timeframe.</div>';
  }

  function updateChart() {
    const filtered = filterData();
    setStatus(filtered.length ? '' : 'No data matches your filters.');
    const ds = buildDataset(filtered);
    const chart = ensureChart();
    // Ensure we don't overwrite styling; just set the text/display
    chart.options.scales.y.title.display = true;
    chart.options.scales.y.title.text = ds.yTitle;

    // Fix the x-axis window to a constant period (default 24h)
    const anchorTime = filtered.length ? filtered[filtered.length - 1].time : new Date();
    const min = new Date(anchorTime.getTime() - TIME_WINDOW_HOURS * 60 * 60 * 1000);
    chart.options.scales.x.min = min;
    chart.options.scales.x.max = anchorTime;

    // Use time-based data points
    chart.data.labels = [];
    chart.data.datasets = ds.datasets;
    chart.update();
    updateSummary(filtered);
    updateMap(filtered);
    if (state.activeEventId) renderEventDetail(findEventForHash(state.activeEventId));
  }

  function applyEmbedParams() {
    const params = new URLSearchParams(location.search);
    const minMag = parseFloat(params.get('minMag'));
    const chart = params.get('chart');
    const region = params.get('region');
    const windowHours = parseFloat(params.get('windowHours'));
    if (!Number.isNaN(minMag)) state.minMag = minMag;
    if (chart === 'mag' || chart === 'depth') state.chartType = chart;
    if (region) state.region = region;
    if (!Number.isNaN(windowHours) && windowHours > 0) TIME_WINDOW_HOURS = windowHours;
  }

  function bindControls() {
    if (window.EMBED_MODE) return; // no controls in embed mode
    if (els.minMag && els.minMagValue) {
      const syncMinMag = (v) => {
        state.minMag = parseFloat(v);
        els.minMagValue.textContent = state.minMag.toFixed(1);
        updateChart();
      };
      els.minMag.addEventListener('input', e => syncMinMag(e.target.value));
      syncMinMag(els.minMag.value);
    }
    if (els.region) {
      els.region.addEventListener('change', e => {
        state.region = e.target.value;
        updateChart();
      });
    }
    const radios = document.querySelectorAll('input[name="chartType"]');
    radios.forEach(r => r.addEventListener('change', e => {
      state.chartType = e.target.value;
      updateChart();
    }));
    const chartWindowSlider = document.getElementById('chartWindowSlider');
    const chartWindowDisplay = document.getElementById('chartWindowDisplay');
    if (chartWindowSlider && chartWindowDisplay) {
      const syncWindow = () => {
        const h = parseInt(chartWindowSlider.value, 10);
        TIME_WINDOW_HOURS = h;
        chartWindowDisplay.textContent = formatHoursLabel(h);
        updateChart();
      };
      chartWindowSlider.addEventListener('input', syncWindow);
    }

    if (els.mapShape) {
      els.mapShape.value = state.markerShape;
      els.mapShape.addEventListener('change', (event) => {
        state.markerShape = event.target.value || 'circle';
        try { localStorage.setItem('eq-marker-shape', state.markerShape); } catch (e) { /* ignore */ }
        updateMap(filterData());
      });
    }

    syncMapWindowSlider();
    if (els.mapWindowSlider) {
      els.mapWindowSlider.addEventListener('input', (event) => {
        stopMapPlayback();
        state.mapTimelineActive = false;
        state.mapTimelineIndex = 0;
        MAP_WINDOW_HOURS = Number(event.target.value) || MAX_TIME_WINDOW_HOURS;
        syncMapWindowSlider();
        updateMap(filterData());
      });
    }
    if (els.mapTimeSlider) {
      els.mapTimeSlider.addEventListener('input', (event) => {
        stopMapPlayback();
        state.mapTimelineActive = true;
        state.mapTimelineIndex = Number(event.target.value) || 0;
        updateMap(filterData());
      });
    }
    if (els.mapShowAll) {
      els.mapShowAll.addEventListener('click', () => {
        stopMapPlayback();
        state.mapTimelineActive = false;
        state.mapTimelineIndex = 0;
        updateMap(filterData());
      });
    }
    if (els.mapPlay) {
      els.mapPlay.addEventListener('click', () => {
        if (state.mapTimelineTimer) {
          stopMapPlayback();
          return;
        }
        const rows = getTimelineRows(getMapWindowRows(filterData()));
        if (rows.length < 2) return;
        state.mapTimelineActive = true;
        if (state.mapTimelineIndex >= rows.length - 1) state.mapTimelineIndex = 0;
        els.mapPlay.textContent = 'Pause';
        updateMap(filterData());
        state.mapTimelineTimer = setInterval(() => {
          const latestRows = getTimelineRows(getMapWindowRows(filterData()));
          if (!latestRows.length || state.mapTimelineIndex >= latestRows.length - 1) {
            stopMapPlayback();
            return;
          }
          state.mapTimelineIndex += 1;
          updateMap(filterData());
        }, 650);
      });
    }

    if (els.hideDuplicates) {
      els.hideDuplicates.addEventListener('change', (e) => {
        state.hideDuplicates = e.target.checked;
        // Re-apply current data and quick displays with dedupe setting
        updateChart();
        renderQuickChart(quickState.rows);
        renderQuickTable(quickState.rows);
        const meta = { truncated: quickState.limit ? (quickState.rows.length >= Number(quickState.limit)) : false };
        updateQuickActions(quickState.rows, quickState.lastUrl, quickState.preset, meta);
      });
      state.hideDuplicates = true;
      els.hideDuplicates.checked = true;
    }
    if (els.eventDetailClose) {
      els.eventDetailClose.addEventListener('click', closeEventDetail);
    }
  }

  async function loadDataFromAPI() {
    const endpoint = getApiEndpoint();
    const end = new Date();
    const start = new Date(end.getTime() - MAX_TIME_WINDOW_HOURS * 60 * 60 * 1000);
    
    const params = new URLSearchParams({
      format: 'geojson',
      start: start.toISOString(),
      end: end.toISOString(),
      limit: '2000',
    });
    
    try {
      const res = await fetch(`${endpoint}?${params}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return parseDataFromGeoJSON(data);
    } catch (err) {
      console.warn('API fetch failed, falling back to V1 CSV:', err);
      throw err;
    }
  }
  
  async function loadDataFromCSV() {
    const res = await fetch(V1_CSV_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const csvText = await res.text();
    return parseDataFromV1CSV(csvText);
  }

  async function loadDataFromLegacyCSV() {
    const res = await fetch(LEGACY_USGS_CSV_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const csvText = await res.text();
    return parseDataFromUSGSCSV(csvText);
  }

  async function loadDataFromUSGSFeed() {
    const res = await fetch(LIVE_USGS_GEOJSON_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return parseDataFromUSGSGeoJSON(data);
  }

  async function init() {
    initTheme();
    initQuickQueries();
    initSubscriptions();
    initAnalysis();
    initDashboardTabs();
    initDeliveryLogs();
    initDeveloperStatus();
    initAccount();
    try {
      if (window.EMBED_MODE) applyEmbedParams();
      setStatus('Loading latest earthquake data…');
      
      // Try API first, then generated CSV, then the live public USGS feed.
      // The bundled CSV is only a final offline fallback because it can be stale.
      try {
        state.data = await loadDataFromAPI();
        setDataSource('database', 'ok');
        setStatus('Loaded from database');
      } catch (apiErr) {
        console.log('API unavailable, trying V1 CSV', apiErr);
        try {
          state.data = await loadDataFromCSV();
          setDataSource('cleaned CSV fallback', 'warn');
          setStatus('Loaded from cleaned CSV (API unavailable)');
        } catch (v1CsvErr) {
          console.log('V1 CSV unavailable, trying live USGS feed', v1CsvErr);
          try {
            state.data = await loadDataFromUSGSFeed();
            setDataSource('live USGS feed', 'ok');
            setStatus('Loaded from live USGS feed');
          } catch (usgsErr) {
            console.log('Live USGS feed unavailable, trying bundled CSV', usgsErr);
            state.data = await loadDataFromLegacyCSV();
            setDataSource('bundled sample CSV', 'warn');
            setStatus('Loaded from bundled sample CSV; live sources unavailable');
          }
        }
      }
      
      refreshRegionOptions(state.data);
      if (!state.baseSaved) {
        state.baseData = cloneDataset(state.data);
        state.baseSaved = true;
        TIME_WINDOW_HOURS = DEFAULT_TIME_WINDOW_HOURS;
      }

      // Initialize minMag display if present
      if (els.minMag && els.minMagValue) {
        if (window.EMBED_MODE) {
          els.minMag.value = String(state.minMag);
          els.minMagValue.textContent = state.minMag.toFixed(1);
        } else {
          els.minMagValue.textContent = parseFloat(els.minMag.value).toFixed(1);
        }
      }

      setStatus('');
      bindControls();
      updateFreshness(state.data);
      updateChart();
      renderAnalysisPatterns();
      loadSystemStatus();
      runAnalysisForecast();
      const hashEventId = getEventIdFromHash();
      if (hashEventId) openEventDetail(hashEventId, false);
    } catch (err) {
      console.error(err);
      setDataSource('unavailable', 'error');
      setStatus('Failed to load data: ' + err.message);
    }
  }

  // Developer Tools / Testing Interface
  (function initDevTools() {
    const devToolsBtn = document.getElementById('devToolsBtn');
    const devToolsPanel = document.getElementById('devToolsPanel');
    const devToolsClose = document.getElementById('devToolsClose');
    const apiEndpoint = document.getElementById('apiEndpoint');
    const apiStatus = document.getElementById('apiStatus');
    const testButtons = document.querySelectorAll('.test-btn[data-test]');
    const customQueryBtn = document.getElementById('customQueryBtn');
    const testResults = document.getElementById('testResults');
    const hostname = window.location.hostname;
    const devToolsAllowed =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      new URLSearchParams(window.location.search).has('devtools');

    if (!devToolsAllowed) {
      if (devToolsBtn) devToolsBtn.style.display = 'none';
      if (devToolsPanel) devToolsPanel.style.display = 'none';
      return;
    }
    
    function getSelectedEndpoint() {
      const selected = apiEndpoint.value;
      if (selected === 'auto') {
        return getApiEndpoint();
      } else if (selected === 'vercel') {
        return '/api/earthquakes';
      } else {
        return 'http://localhost:8000/v1/earthquakes';
      }
    }
    
    function updateApiStatus(connected) {
      if (apiStatus) {
        apiStatus.className = 'api-status ' + (connected ? 'connected' : 'disconnected');
        apiStatus.textContent = connected ? '● Connected' : '● Disconnected';
      }
    }
    
    async function testConnection() {
      try {
        // Try health endpoint first (if available)
        const healthEndpoint = getSelectedEndpoint().replace('/api/earthquakes', '/api/health').replace('/v1/earthquakes', '/api/health');
        try {
          const healthRes = await fetch(healthEndpoint, { cache: 'no-store' });
          if (healthRes.ok) {
            const health = await healthRes.json();
            updateApiStatus(health.database?.connected || false);
            if (!health.database?.connected && health.database?.error) {
              console.warn('Health check:', health.database.error, health.troubleshooting);
            }
            return health.database?.connected || false;
          }
        } catch (healthErr) {
          // Health endpoint not available, fall back to regular endpoint test
        }
        
        // Fallback: test with a simple query
        const endpoint = getSelectedEndpoint();
        const res = await fetch(`${endpoint}?limit=1`, { cache: 'no-store' });
        updateApiStatus(res.ok);
        return res.ok;
      } catch (err) {
        updateApiStatus(false);
        return false;
      }
    }
    
    function buildQuery(params) {
      const queryParams = new URLSearchParams();
      if (params.minmag !== undefined) queryParams.set('minmag', params.minmag);
      if (params.maxmag !== undefined) queryParams.set('maxmag', params.maxmag);
      if (params.lat !== undefined && params.lon !== undefined && params.radius_km !== undefined) {
        queryParams.set('lat', params.lat);
        queryParams.set('lon', params.lon);
        queryParams.set('radius_km', params.radius_km);
      }
      if (params.start) queryParams.set('start', params.start);
      if (params.end) queryParams.set('end', params.end);
      if (params.limit) queryParams.set('limit', params.limit);
      if (params.format) queryParams.set('format', params.format);
      return queryParams.toString();
    }
    
    let queryChart = null;
    
    function renderQueryChart(data) {
      const chartContainer = document.getElementById('queryChartContainer');
      const chartCanvas = document.getElementById('queryChart');
      
      if (!chartContainer || !chartCanvas) return;
      
      // Extract features from GeoJSON or data array
      const features = data.features || (data.data || []);
      if (features.length === 0) {
        chartContainer.style.display = 'none';
        return;
      }
      
      // Parse data for chart
      const chartData = features.map(f => {
        const props = f.properties || f;
        return {
          time: new Date(props.time_utc || props.time),
          mag: props.best_mag || props.mag,
          depth: props.best_depth_km || props.depth_km || props.depth,
        };
      }).filter(d => d.time && !isNaN(d.time.getTime()) && d.mag != null);
      
      if (chartData.length === 0) {
        chartContainer.style.display = 'none';
        return;
      }
      
      chartContainer.style.display = 'block';
      
      // Destroy existing chart if any
      if (queryChart) {
        queryChart.destroy();
      }
      
      // Sort by time
      chartData.sort((a, b) => a.time - b.time);
      
      // Create chart
      const ctx = chartCanvas.getContext('2d');
      const c = getChartColors();
      queryChart = new Chart(ctx, {
        type: 'line',
        data: {
          datasets: [
            {
              label: 'Magnitude',
              data: chartData.map(d => ({ x: d.time, y: d.mag })),
              borderColor: c.accent,
              backgroundColor: c.accentBg,
              yAxisID: 'y',
              tension: 0.1,
            },
            {
              label: 'Depth (km)',
              data: chartData.map(d => ({ x: d.time, y: d.depth })),
              borderColor: c.orange,
              backgroundColor: c.orangeBg,
              yAxisID: 'y1',
              tension: 0.1,
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: {
            mode: 'index',
            intersect: false,
          },
          scales: {
            x: {
              type: 'time',
              time: {
                unit: 'hour',
                tooltipFormat: 'PP HH:mm',
              },
              ticks: {
                color: c.text,
              },
              grid: { color: c.grid },
            },
            y: {
              type: 'linear',
              display: true,
              position: 'left',
              title: {
                display: true,
                text: 'Magnitude',
                color: c.accent,
              },
              ticks: { color: c.accent },
              grid: { color: c.grid },
            },
            y1: {
              type: 'linear',
              display: true,
              position: 'right',
              title: {
                display: true,
                text: 'Depth (km)',
                color: c.orange,
              },
              ticks: { color: c.orange },
              grid: {
                drawOnChartArea: false,
              },
            },
          },
          plugins: {
            legend: {
              display: true,
              labels: {
                color: c.text,
              },
            },
            tooltip: {
              backgroundColor: c.tooltipBg,
              borderColor: c.tooltipBorder,
              borderWidth: 1,
              titleColor: c.text,
              bodyColor: c.text,
            },
          },
        },
      });
    }
    
    async function runQuery(params) {
      const endpoint = getSelectedEndpoint();
      const queryString = buildQuery(params);
      const url = `${endpoint}?${queryString}`;
      
      testResults.textContent = 'Loading...';
      testResults.className = 'test-results';
      const chartContainer = document.getElementById('queryChartContainer');
      if (chartContainer) chartContainer.style.display = 'none';
      
      try {
        const res = await fetch(url, { cache: 'no-store' });
        const data = await res.json();
        
        if (!res.ok) {
          // API returned an error response
          const errorType = data.errorType || 'unknown';
          const troubleshooting = data.troubleshooting || 'Check Vercel function logs for details.';
          const errorMsg = data.error || 'Unknown error';
          const errorDetails = data.message || 'No additional details available';
          
          let errorText = `Error ${res.status}: ${errorMsg}\n\n`;
          errorText += `Error Type: ${errorType}\n\n`;
          errorText += `Troubleshooting:\n${troubleshooting}\n\n`;
          if (errorDetails !== 'No additional details available') {
            errorText += `Details: ${errorDetails}\n\n`;
          }
          errorText += `URL: ${url}`;
          
          testResults.textContent = errorText;
          testResults.className = 'test-results error';
          updateApiStatus(false);
          return;
        }
        
        testResults.textContent = JSON.stringify(data, null, 2);
        testResults.className = 'test-results success';
        updateApiStatus(true);
        
        // Render chart if data is available
        renderQueryChart(data);
      } catch (err) {
        testResults.textContent = `Network Error: ${err.message}\n\nURL: ${url}\n\nPossible causes:\n- DATABASE_URL not set in Vercel\n- Database connection failed\n- Network connectivity issue`;
        testResults.className = 'test-results error';
        updateApiStatus(false);
        if (chartContainer) chartContainer.style.display = 'none';
      }
    }
    
    const testQueries = {
      basic: { limit: 10 },
      geojson: { format: 'geojson', limit: 10 },
      magnitude: { minmag: 5, format: 'geojson', limit: 50 },
      location: { lat: 35.6762, lon: 139.6503, radius_km: 500, format: 'geojson', limit: 50 },
      timerange: {
        format: 'geojson',
        limit: 100,
        start: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
        end: new Date().toISOString(),
      }
    };
    
    if (devToolsBtn) {
      devToolsBtn.addEventListener('click', () => {
        devToolsPanel.style.display = devToolsPanel.style.display === 'none' ? 'block' : 'none';
        if (devToolsPanel.style.display === 'block') {
          testConnection();
        }
      });
    }
    
    if (devToolsClose) {
      devToolsClose.addEventListener('click', () => {
        devToolsPanel.style.display = 'none';
      });
    }
    
    if (apiEndpoint) {
      apiEndpoint.addEventListener('change', () => {
        testConnection();
      });
    }
    
    testButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const testType = btn.getAttribute('data-test');
        const query = testQueries[testType];
        if (query) {
          runQuery(query);
        }
      });
    });
    
    if (customQueryBtn) {
      customQueryBtn.addEventListener('click', () => {
        const params = {};
        const minMag = devToolsPanel.querySelector('#devCustomMinMag');
        const maxMag = devToolsPanel.querySelector('#devCustomMaxMag');
        const lat = devToolsPanel.querySelector('#devCustomLat');
        const lon = devToolsPanel.querySelector('#devCustomLon');
        const radius = devToolsPanel.querySelector('#devCustomRadius');
        const start = devToolsPanel.querySelector('#devCustomStart');
        const end = devToolsPanel.querySelector('#devCustomEnd');
        const limit = devToolsPanel.querySelector('#devCustomLimit');
        const format = devToolsPanel.querySelector('#devCustomFormat');
        
        if (minMag && minMag.value) params.minmag = parseFloat(minMag.value);
        if (maxMag && maxMag.value) params.maxmag = parseFloat(maxMag.value);
        if (lat && lat.value && lon && lon.value && radius && radius.value) {
          params.lat = parseFloat(lat.value);
          params.lon = parseFloat(lon.value);
          params.radius_km = parseFloat(radius.value);
        }
        if (start && start.value) params.start = start.value;
        if (end && end.value) params.end = end.value;
        if (limit && limit.value) params.limit = parseInt(limit.value);
        if (format && format.value) params.format = format.value;
        
        runQuery(params);
      });
    }
    
    setTimeout(testConnection, 1000);
  })();

  // Alert System
  (function initAlertSystem() {
    const STORAGE_KEY_SETTINGS = 'earthquake_alert_settings';
    const STORAGE_KEY_ALERTS = 'earthquake_alert_history';
    const ALERT_CHECK_INTERVAL = 120000; // Check every 2 minutes to avoid churn
    const MAX_ALERT_AGE_DAYS = 14;
    
    let alertCheckInterval = null;
    let lastCheckedTime = null;
    
    const alertEnabled = document.getElementById('alertEnabled');
    const alertSettings = document.getElementById('alertSettings');
    const alertThreshold = document.getElementById('alertThreshold');
    const saveAlertSettings = document.getElementById('saveAlertSettings');
    const alertsSection = document.getElementById('alertsSection');
    const alertsList = document.getElementById('alertsList');
    const clearAlerts = document.getElementById('clearAlerts');
    const alertsStatus = document.getElementById('alertsStatus');
    
    function getAlertSettings() {
      const stored = localStorage.getItem(STORAGE_KEY_SETTINGS);
      if (stored) {
        return JSON.parse(stored);
      }
      return { enabled: false, threshold: 5.0 };
    }
    
    function saveAlertSettingsToStorage(settings) {
      localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(settings));
    }
    
    function getStoredAlerts() {
      const stored = localStorage.getItem(STORAGE_KEY_ALERTS);
      if (!stored) return [];
      const parsed = JSON.parse(stored);
      return pruneOldAlerts(parsed);
    }
    
    function saveAlertsToStorage(alerts) {
      // Keep only last 100 alerts and prune old ones
      const limited = pruneOldAlerts(alerts).slice(0, 100);
      localStorage.setItem(STORAGE_KEY_ALERTS, JSON.stringify(limited));
    }
    
    function addAlertToStorage(alert) {
      const alerts = getStoredAlerts();
      const exists = alerts.some(a => String(a.v1_id) === String(alert.v1_id));
      if (!exists) {
        alerts.unshift(alert);
        saveAlertsToStorage(alerts);
        return true;
      }
      return false;
    }
    
    function pruneOldAlerts(alerts) {
      const cutoff = Date.now() - MAX_ALERT_AGE_DAYS * 24 * 60 * 60 * 1000;
      return (alerts || []).filter(a => {
        const t = new Date(a.fired_at || a.time_utc || 0).getTime();
        return Number.isFinite(t) && t >= cutoff;
      });
    }
    
    function requestNotificationPermission() {
      if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission();
      }
    }
    
    function showNotification(alert) {
      if ('Notification' in window && Notification.permission === 'granted') {
        const notification = new Notification('Earthquake Alert', {
          body: `Magnitude ${alert.best_mag} earthquake detected at ${alert.place || 'Unknown location'}`,
          icon: '/favicon.ico',
          tag: `alert-${alert.v1_id}`,
          requireInteraction: true,
        });
        
        notification.onclick = () => {
          window.focus();
          notification.close();
        };
      }
    }
    
    function getAlertsEndpoint() {
      const hostname = window.location.hostname;
      if (hostname === 'localhost' || hostname === '127.0.0.1') {
        return 'http://localhost:8000/v1/alerts';
      }
      return '/api/alerts';
    }
    
    async function checkForNewAlerts() {
      const settings = getAlertSettings();
      if (!settings.enabled) return;

      const storedAlerts = getStoredAlerts();
      const storedIds = new Set(storedAlerts.map(a => String(a.v1_id)));

      // Check live data first (always works, no API needed)
      const liveAbove = (state.data || []).filter(d =>
        Number.isFinite(d.mag) && d.mag >= settings.threshold && d.v1_id
      );
      liveAbove.forEach(d => {
        if (!storedIds.has(String(d.v1_id))) {
          const alertObj = {
            v1_id: d.v1_id,
            fired_at: d.time?.toISOString(),
            time_utc: d.time?.toISOString(),
            best_mag: d.mag,
            best_depth_km: d.depth,
            place: d.place,
          };
          if (addAlertToStorage(alertObj)) {
            showNotification(alertObj);
            storedIds.add(String(d.v1_id));
          }
        }
      });

      // Also try DB endpoint for cross-session history
      try {
        if (alertsStatus) alertsStatus.textContent = 'Checking server…';
        const endpoint = getAlertsEndpoint();
        const params = new URLSearchParams({ limit: '50', threshold: settings.threshold.toString() });
        const res = await fetch(`${endpoint}?${params}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const dbAlerts = await res.json();
        dbAlerts.forEach(alert => {
          if (!storedIds.has(String(alert.v1_id))) {
            if (addAlertToStorage(alert)) showNotification(alert);
          }
        });
        const count = liveAbove.length + dbAlerts.length;
        if (alertsStatus) alertsStatus.textContent = `${count} event(s) >= M${settings.threshold}`;
      } catch (err) {
        console.error('Failed to check server alerts:', err);
        if (alertsStatus) alertsStatus.textContent = `${liveAbove.length} event(s) from live data`;
      }

      displayAlerts();
    }
    
    async function loadDatabaseAlerts() {
      try {
        const endpoint = getAlertsEndpoint();
        const settings = getAlertSettings();
        const params = new URLSearchParams({ limit: '100' });
        if (settings?.threshold) params.set('threshold', settings.threshold.toString());
        const res = await fetch(`${endpoint}?${params.toString()}`, { cache: 'no-store' });
        if (res.ok) {
          let dbAlerts = await res.json();
          dbAlerts = pruneOldAlerts(dbAlerts);
          if (alertsStatus) alertsStatus.textContent = `Showing ${dbAlerts.length} server alerts`;
          // Merge with local alerts, prioritizing database alerts
          const localAlerts = pruneOldAlerts(getStoredAlerts());
          const allAlerts = [...dbAlerts];
          // Add local alerts that aren't in database
          const dbIds = new Set(dbAlerts.map(a => `${a.v1_id}-${a.threshold}`));
          localAlerts.forEach(alert => {
            const id = `${alert.v1_id}-${alert.threshold}`;
            if (!dbIds.has(id)) {
              allAlerts.push(alert);
            }
          });
          // Sort by fired_at descending
          allAlerts.sort((a, b) => {
            const timeA = new Date(a.fired_at || a.time_utc || 0);
            const timeB = new Date(b.fired_at || b.time_utc || 0);
            return timeB - timeA;
          });
          return allAlerts;
        }
      } catch (err) {
        console.error('Failed to load database alerts:', err);
      }
      return getStoredAlerts();
    }
    
    async function displayAlerts() {
      const settings = getAlertSettings();

      if (!settings.enabled) {
        alertsSection.style.display = 'none';
        return;
      }

      alertsSection.style.display = 'block';
      alertsList.innerHTML = '<div style="padding: 12px; color: var(--muted);">Loading alerts...</div>';

      // Load from DB/localStorage
      let alerts = await loadDatabaseAlerts();

      // Also scan currently-loaded earthquake data for events above threshold
      const dataAlerts = (state.data || [])
        .filter(d => Number.isFinite(d.mag) && d.mag >= settings.threshold)
        .map(d => ({
          v1_id: d.v1_id || `local-${d.time?.toISOString()}`,
          fired_at: d.time?.toISOString(),
          time_utc: d.time?.toISOString(),
          best_mag: d.mag,
          best_depth_km: d.depth,
          place: d.place,
          _source: 'Live data',
        }));

      // Merge: add data-derived alerts not already present by v1_id
      const existingIds = new Set(alerts.map(a => String(a.v1_id)));
      dataAlerts.forEach(da => {
        if (!existingIds.has(String(da.v1_id))) {
          alerts.push(da);
        }
      });

      // Filter by current magnitude threshold
      alerts = alerts.filter(a => Number(a.best_mag) >= settings.threshold);

      // Sort newest first
      alerts.sort((a, b) => new Date(b.fired_at || b.time_utc || 0) - new Date(a.fired_at || a.time_utc || 0));

      if (alerts.length === 0) {
        alertsList.innerHTML = `<div style="padding: 12px; color: var(--muted);">No earthquakes above M${settings.threshold} found. Try lowering the threshold.</div>`;
        return;
      }

      alertsList.innerHTML = '';

      alerts.forEach(alert => {
        const div = document.createElement('div');
        div.className = 'alert-item';
        const time = new Date(alert.fired_at || alert.time_utc);
        const source = alert._source || (alert.fired_at ? 'Database' : 'Local');
        const depth = Number.isFinite(Number(alert.best_depth_km))
          ? `${Number(alert.best_depth_km).toFixed(1)} km`
          : '?';
        div.innerHTML = `
          <div class="alert-header">
            <span class="alert-magnitude">M ${alert.best_mag != null ? Number(alert.best_mag).toFixed(1) : '?'}</span>
            <span class="alert-time">${escapeHtml(time.toLocaleString())}</span>
          </div>
          <div class="alert-place">${escapeHtml(alert.place || 'Unknown location')}</div>
          <div class="alert-details">Depth: ${escapeHtml(depth)} &middot; Source: ${escapeHtml(source)}</div>
        `;
        alertsList.appendChild(div);
      });
    }
    
    function loadSettings() {
      const settings = getAlertSettings();
      if (alertEnabled) {
        alertEnabled.checked = settings.enabled;
        alertSettings.style.display = settings.enabled ? 'block' : 'none';
      }
      if (alertThreshold) {
        alertThreshold.value = settings.threshold;
      }
      displayAlerts();
    }
    
    function startAlertChecking() {
      if (alertCheckInterval) {
        clearInterval(alertCheckInterval);
      }
      const settings = getAlertSettings();
      if (settings.enabled) {
        // Check immediately
        checkForNewAlerts();
        // Then check periodically
        alertCheckInterval = setInterval(checkForNewAlerts, ALERT_CHECK_INTERVAL);
      }
    }
    
    function stopAlertChecking() {
      if (alertCheckInterval) {
        clearInterval(alertCheckInterval);
        alertCheckInterval = null;
      }
    }
    
    // Initialize
    if (alertEnabled) {
      loadSettings();
      requestNotificationPermission();
      
      alertEnabled.addEventListener('change', (e) => {
        const settings = getAlertSettings();
        settings.enabled = e.target.checked;
        saveAlertSettingsToStorage(settings);
        alertSettings.style.display = settings.enabled ? 'block' : 'none';
        if (settings.enabled) {
          requestNotificationPermission();
          startAlertChecking();
        } else {
          stopAlertChecking();
        }
        displayAlerts();
      });
    }
    
    if (saveAlertSettings) {
      saveAlertSettings.addEventListener('click', () => {
        const settings = getAlertSettings();
        settings.threshold = parseFloat(alertThreshold.value) || 5.0;
        saveAlertSettingsToStorage(settings);
        const orig = saveAlertSettings.textContent;
        saveAlertSettings.textContent = 'Saved!';
        saveAlertSettings.disabled = true;
        setTimeout(() => { saveAlertSettings.textContent = orig; saveAlertSettings.disabled = false; }, 2000);
        startAlertChecking();
        displayAlerts();
      });
    }
    
    const refreshAlerts = document.getElementById('refreshAlerts');
    if (refreshAlerts) {
      refreshAlerts.addEventListener('click', () => {
        displayAlerts();
      });
    }
    
    if (clearAlerts) {
      clearAlerts.addEventListener('click', () => {
        if (confirm('Clear all alert history?')) {
          localStorage.removeItem(STORAGE_KEY_ALERTS);
          alertsList.innerHTML = '<div style="padding: 12px; color: var(--muted);">Local alert history cleared. Server alerts will still appear if available.</div>';
          if (alertsStatus) alertsStatus.textContent = 'Local history cleared';
          displayAlerts();
        }
      });
    }
    
    // Start checking if alerts are enabled
    const settings = getAlertSettings();
    if (settings.enabled) {
      startAlertChecking();
    }
    
    // Also check when page becomes visible (user returns to tab)
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        const settings = getAlertSettings();
        if (settings.enabled) {
          checkForNewAlerts();
        }
      }
    });
  })();

  init();
})();
