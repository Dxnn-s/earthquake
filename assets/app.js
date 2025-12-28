/* USGS Earthquake Explorer (Static, Embeddable)
   - Fetches data from Vercel API (/api/earthquakes) with fallback to USGS CSV
   - Filters by min magnitude + region
   - Charts Magnitude or Depth over time
   - Works as full page and as /embed (iframe)
   - Includes password-protected API testing interface
*/

(function () {
  const USGS_CSV_URL = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.csv';
  // Default time window for the x-axis (hours)
  let TIME_WINDOW_HOURS = 24;
  
  // API endpoint detection
  function getApiEndpoint() {
    const hostname = window.location.hostname;
    if (hostname === 'localhost' || hostname === '127.0.0.1') {
      return 'http://localhost:8000/v1/earthquakes';
    }
    return '/api/earthquakes';
  }

  const els = {
    minMag: document.getElementById('minMag'),
    minMagValue: document.getElementById('minMagValue'),
    region: document.getElementById('region'),
    chartCanvas: document.getElementById('chart'),
    status: document.getElementById('status'),
  };

  const state = {
    data: [],
    regions: [],
    minMag: 2.5,
    region: 'All',
    chartType: 'mag',
    chart: null,
  };

  function setStatus(msg) {
    if (els.status) els.status.textContent = msg || '';
  }

  function extractRegion(place) {
    if (!place) return 'Unknown';
    let region = String(place).split(',').slice(-1)[0].trim();
    region = region.replace(/\s*region$/i, '');
    return region || 'Unknown';
  }

  function parseDataFromCSV(csvText) {
    const parsed = Papa.parse(csvText, { header: true, dynamicTyping: true });
    const rows = (parsed.data || []).filter(r => r.time && r.mag != null && r.depth != null);
    const data = rows.map(r => ({
      time: new Date(r.time),
      mag: Number(r.mag),
      depth: Number(r.depth),
      place: r.place,
      region: extractRegion(r.place),
    })).filter(d => !Number.isNaN(d.time.getTime()));
    data.sort((a, b) => a.time - b.time);
    return data;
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
      };
    }).filter(d => {
      // Filter: must have valid time, magnitude, and depth
      return !Number.isNaN(d.time.getTime()) && 
             d.mag != null && 
             d.depth != null &&
             Number.isFinite(d.mag) &&
             Number.isFinite(d.depth);
    });
    data.sort((a, b) => a.time - b.time);
    return data;
  }
  
  function parseDataFromJSON(json) {
    const rows = json.data || [];
    const data = rows.map(r => ({
      time: new Date(r.time_utc),
      mag: r.best_mag != null ? Number(r.best_mag) : null,
      depth: r.best_depth_km != null ? Number(r.best_depth_km) : null,
      place: r.place,
      region: extractRegion(r.place),
    })).filter(d => {
      // Filter: must have valid time, magnitude, and depth
      return !Number.isNaN(d.time.getTime()) && 
             d.mag != null && 
             d.depth != null &&
             Number.isFinite(d.mag) &&
             Number.isFinite(d.depth);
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
    return filtered;
  }

  function fmtTime(d) {
    // e.g., Jan 02, 2025 13:45
    return d.toLocaleString(undefined, {
      month: 'short', day: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: false,
    });
  }

  function buildDataset(data) {
    const points = data.map(d => ({ x: d.time, y: state.chartType === 'mag' ? d.mag : d.depth }));
    if (state.chartType === 'mag') {
      return {
        datasets: [{
          label: 'Magnitude',
          data: points,
          type: 'bar',
          backgroundColor: 'rgba(78,161,255,0.5)',
          borderColor: 'rgba(78,161,255,1)',
          borderWidth: 1,
          barThickness: 8,
          maxBarThickness: 12,
        }],
        yTitle: 'Magnitude',
      };
    } else {
      return {
        datasets: [{
          label: 'Depth (km)',
          data: points,
          type: 'bar',
          backgroundColor: 'rgba(255,140,0,0.5)',
          borderColor: 'rgba(255,140,0,1)',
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
              tooltipFormat: 'PP HH:mm', // e.g., Jan 2, 2025 13:45
              displayFormats: {
                hour: 'MMM d, HH:mm',
                minute: 'MMM d, HH:mm',
                day: 'MMM d'
              }
            },
            ticks: {
              autoSkip: true,
              source: 'auto',
              // Rotate labels diagonally to improve readability
              minRotation: 45,
              maxRotation: 75,
              color: '#f6f8ff',
            },
            bounds: 'ticks',
            grid: { color: 'rgba(36, 52, 82, 0.6)' },
          },
          y: {
            beginAtZero: true,
            grid: { color: 'rgba(36, 52, 82, 0.6)' },
            ticks: { color: '#f6f8ff' },
            title: {
              display: true,
              text: '',
              color: '#f6f8ff',
              font: { weight: 'bold', size: 14 },
            },
          }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: 'rgba(12, 18, 34, 0.95)',
            borderColor: '#4ea1ff',
            borderWidth: 1,
            titleColor: '#f6f8ff',
            bodyColor: '#f6f8ff',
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
            }
          }
        }
      }
    });
    return state.chart;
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
    const now = new Date();
    const min = new Date(now.getTime() - TIME_WINDOW_HOURS * 60 * 60 * 1000);
    chart.options.scales.x.min = min;
    chart.options.scales.x.max = now;

    // Use time-based data points
    chart.data.labels = [];
    chart.data.datasets = ds.datasets;
    chart.update();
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
  }

  async function loadDataFromAPI() {
    const endpoint = getApiEndpoint();
    const end = new Date();
    const start = new Date(end.getTime() - 48 * 60 * 60 * 1000); // Last 48 hours
    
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
      console.warn('API fetch failed, falling back to USGS CSV:', err);
      throw err;
    }
  }
  
  async function loadDataFromCSV() {
    const res = await fetch(USGS_CSV_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const csvText = await res.text();
    return parseDataFromCSV(csvText);
  }

  async function init() {
    try {
      if (window.EMBED_MODE) applyEmbedParams();
      setStatus('Loading latest earthquake data…');
      
      // Try API first, fallback to CSV
      try {
        state.data = await loadDataFromAPI();
        setStatus('Loaded from database');
      } catch (apiErr) {
        console.log('Falling back to USGS CSV');
        state.data = await loadDataFromCSV();
        setStatus('Loaded from USGS (API unavailable)');
      }
      
      state.regions = uniqueRegions(state.data);

      if (els.region) {
        els.region.innerHTML = '';
        state.regions.forEach(r => {
          const opt = document.createElement('option');
          opt.value = r; opt.textContent = r;
          if (r === state.region) opt.selected = true;
          els.region.appendChild(opt);
        });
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
      updateChart();
    } catch (err) {
      console.error(err);
      setStatus('Failed to load data: ' + err.message);
    }
  }

  // Developer Tools / Testing Interface
  (function initDevTools() {
    const DEV_PASSWORD = 'passcode';
    let isAuthenticated = false;
    
    const devToolsBtn = document.getElementById('devToolsBtn');
    const devToolsAuth = document.getElementById('devToolsAuth');
    const devToolsPanel = document.getElementById('devToolsPanel');
    const devToolsPassword = document.getElementById('devToolsPassword');
    const devToolsSubmit = document.getElementById('devToolsSubmit');
    const devToolsClose = document.getElementById('devToolsClose');
    const apiEndpoint = document.getElementById('apiEndpoint');
    const apiStatus = document.getElementById('apiStatus');
    const testButtons = document.querySelectorAll('.test-btn[data-test]');
    const customQueryBtn = document.getElementById('customQueryBtn');
    const testResults = document.getElementById('testResults');
    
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
      queryChart = new Chart(ctx, {
        type: 'line',
        data: {
          datasets: [
            {
              label: 'Magnitude',
              data: chartData.map(d => ({ x: d.time, y: d.mag })),
              borderColor: 'rgba(78,161,255,1)',
              backgroundColor: 'rgba(78,161,255,0.1)',
              yAxisID: 'y',
              tension: 0.1,
            },
            {
              label: 'Depth (km)',
              data: chartData.map(d => ({ x: d.time, y: d.depth })),
              borderColor: 'rgba(255,140,0,1)',
              backgroundColor: 'rgba(255,140,0,0.1)',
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
                color: '#f6f8ff',
              },
              grid: { color: 'rgba(36, 52, 82, 0.6)' },
            },
            y: {
              type: 'linear',
              display: true,
              position: 'left',
              title: {
                display: true,
                text: 'Magnitude',
                color: '#4ea1ff',
              },
              ticks: { color: '#4ea1ff' },
              grid: { color: 'rgba(36, 52, 82, 0.6)' },
            },
            y1: {
              type: 'linear',
              display: true,
              position: 'right',
              title: {
                display: true,
                text: 'Depth (km)',
                color: '#ff8c00',
              },
              ticks: { color: '#ff8c00' },
              grid: {
                drawOnChartArea: false,
              },
            },
          },
          plugins: {
            legend: {
              display: true,
              labels: {
                color: '#f6f8ff',
              },
            },
            tooltip: {
              backgroundColor: 'rgba(12, 18, 34, 0.95)',
              borderColor: '#4ea1ff',
              borderWidth: 1,
              titleColor: '#f6f8ff',
              bodyColor: '#f6f8ff',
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
        if (isAuthenticated) {
          devToolsPanel.style.display = devToolsPanel.style.display === 'none' ? 'block' : 'none';
          if (devToolsPanel.style.display === 'block') {
            testConnection();
          }
        } else {
          devToolsAuth.style.display = 'flex';
        }
      });
    }
    
    if (devToolsSubmit) {
      devToolsSubmit.addEventListener('click', () => {
        if (devToolsPassword && devToolsPassword.value === DEV_PASSWORD) {
          isAuthenticated = true;
          devToolsAuth.style.display = 'none';
          devToolsPanel.style.display = 'block';
          testConnection();
        } else {
          alert('Incorrect passcode');
        }
      });
      
      if (devToolsPassword) {
        devToolsPassword.addEventListener('keypress', (e) => {
          if (e.key === 'Enter') {
            devToolsSubmit.click();
          }
        });
      }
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
        const minMag = document.getElementById('customMinMag');
        const maxMag = document.getElementById('customMaxMag');
        const lat = document.getElementById('customLat');
        const lon = document.getElementById('customLon');
        const radius = document.getElementById('customRadius');
        const start = document.getElementById('customStart');
        const end = document.getElementById('customEnd');
        const limit = document.getElementById('customLimit');
        const format = document.getElementById('customFormat');
        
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
    
    // Test connection on load if authenticated
    if (isAuthenticated) {
      setTimeout(testConnection, 1000);
    }
  })();

  // Alert System
  (function initAlertSystem() {
    const STORAGE_KEY_SETTINGS = 'earthquake_alert_settings';
    const STORAGE_KEY_ALERTS = 'earthquake_alert_history';
    const ALERT_CHECK_INTERVAL = 60000; // Check every minute
    
    let alertCheckInterval = null;
    let lastCheckedTime = null;
    
    const alertEnabled = document.getElementById('alertEnabled');
    const alertSettings = document.getElementById('alertSettings');
    const alertThreshold = document.getElementById('alertThreshold');
    const saveAlertSettings = document.getElementById('saveAlertSettings');
    const alertsSection = document.getElementById('alertsSection');
    const alertsList = document.getElementById('alertsList');
    const clearAlerts = document.getElementById('clearAlerts');
    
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
      if (stored) {
        return JSON.parse(stored);
      }
      return [];
    }
    
    function saveAlertsToStorage(alerts) {
      // Keep only last 100 alerts
      const limited = alerts.slice(0, 100);
      localStorage.setItem(STORAGE_KEY_ALERTS, JSON.stringify(limited));
    }
    
    function addAlertToStorage(alert) {
      const alerts = getStoredAlerts();
      // Check if alert already exists (by v1_id and threshold)
      const exists = alerts.some(a => a.v1_id === alert.v1_id && a.threshold === alert.threshold);
      if (!exists) {
        alerts.unshift(alert);
        saveAlertsToStorage(alerts);
        return true;
      }
      return false;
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
      
      try {
        const endpoint = getAlertsEndpoint();
        const params = new URLSearchParams({
          limit: '50',
          threshold: settings.threshold.toString(),
        });
        
        const res = await fetch(`${endpoint}?${params}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        
        const alerts = await res.json();
        const storedAlerts = getStoredAlerts();
        const storedIds = new Set(storedAlerts.map(a => `${a.v1_id}-${a.threshold}`));
        
        // Find new alerts
        const newAlerts = alerts.filter(alert => {
          const id = `${alert.v1_id}-${alert.threshold}`;
          return !storedIds.has(id);
        });
        
        // Add new alerts and show notifications
        newAlerts.forEach(alert => {
          if (addAlertToStorage(alert)) {
            showNotification(alert);
          }
        });
        
        // Update display
        displayAlerts();
      } catch (err) {
        console.error('Failed to check for alerts:', err);
      }
    }
    
    async function loadDatabaseAlerts() {
      try {
        const endpoint = getAlertsEndpoint();
        const res = await fetch(`${endpoint}?limit=100`, { cache: 'no-store' });
        if (res.ok) {
          const dbAlerts = await res.json();
          // Merge with local alerts, prioritizing database alerts
          const localAlerts = getStoredAlerts();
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
      
      // Always show alerts section if enabled, even if empty
      if (!settings.enabled) {
        alertsSection.style.display = 'none';
        return;
      }
      
      alertsSection.style.display = 'block';
      alertsList.innerHTML = '<div style="padding: 12px; color: var(--muted);">Loading alerts...</div>';
      
      // Load alerts from database and local storage
      const alerts = await loadDatabaseAlerts();
      
      if (alerts.length === 0) {
        alertsList.innerHTML = '<div style="padding: 12px; color: var(--muted);">No alerts yet. Alerts will appear here when earthquakes exceed your threshold.</div>';
        return;
      }
      
      alertsList.innerHTML = '';
      
      alerts.forEach(alert => {
        const div = document.createElement('div');
        div.className = 'alert-item';
        const time = new Date(alert.fired_at || alert.time_utc);
        const source = alert.fired_at ? 'Database' : 'Local';
        div.innerHTML = `
          <div class="alert-header">
            <span class="alert-magnitude">M ${alert.best_mag || '?'}</span>
            <span class="alert-time">${time.toLocaleString()}</span>
          </div>
          <div class="alert-place">${alert.place || 'Unknown location'}</div>
          <div class="alert-details">
            Depth: ${alert.best_depth_km || '?'} km • 
            Threshold: ${alert.threshold} • 
            Source: ${source}
          </div>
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
        alert('Alert settings saved!');
        startAlertChecking();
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
