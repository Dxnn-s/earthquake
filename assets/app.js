/* USGS Earthquake Explorer (Static, Embeddable)
   - Fetches CSV from USGS
   - Filters by min magnitude + region
   - Charts Magnitude or Depth over time
   - Works as full page and as /embed (iframe)
*/

(function () {
  const USGS_CSV_URL = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.csv';
  // Default time window for the x-axis (hours)
  let TIME_WINDOW_HOURS = 24;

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

  function parseData(csvText) {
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

  async function init() {
    try {
      if (window.EMBED_MODE) applyEmbedParams();
      setStatus('Loading latest USGS data…');
      const res = await fetch(USGS_CSV_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const csvText = await res.text();
      state.data = parseData(csvText);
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

  init();
})();
