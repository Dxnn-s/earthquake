(() => {
  const map = L.map("map").setView([0, 0], 2);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 10,
    attribution: "&copy; OpenStreetMap contributors",
  }).addTo(map);

  const geoLayer = L.geoJSON(null, {
    pointToLayer: (feature, latlng) => {
      const mag = feature?.properties?.best_mag ?? 0;
      const radius = markerRadius(mag);
      const color = mag >= 6 ? "#f97316" : mag >= 5 ? "#fbbf24" : "#60a5fa";
      return L.circleMarker(latlng, {
        radius,
        color,
        weight: 1,
        fillColor: color,
        fillOpacity: 0.8,
      });
    },
    onEachFeature: (feature, layer) => {
      const p = feature.properties || {};
      layer.bindPopup(
        `<strong>${p.place || "Unknown location"}</strong><br/>
         Mag ${p.best_mag ?? "?"} | Depth ${p.best_depth_km ?? "?"} km<br/>
         UTC: ${p.time_utc || "?"}`
      );
    },
  }).addTo(map);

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

  const state = {
    hours: 24,
    minMag: 3.0,
    utcOffset: null,
    apiBase: "",
  };

  const controls = {
    timeRange: document.getElementById("timeRange"),
    minMag: document.getElementById("minMag"),
    utcOffset: document.getElementById("utcOffset"),
    apiBase: document.getElementById("apiBase"),
    status: document.getElementById("status"),
    list: document.getElementById("list"),
    refreshBtn: document.getElementById("refreshBtn"),
    alertsList: document.getElementById("alertsList"),
    alertsRefresh: document.getElementById("alertsRefresh"),
  };

  function buildUrl() {
    const now = new Date();
    const start = new Date(now.getTime() - state.hours * 3600 * 1000);
    const params = new URLSearchParams({
      format: "geojson",
      start: start.toISOString(),
      end: now.toISOString(),
      minmag: state.minMag.toString(),
      limit: "2000",
    });
    if (state.utcOffset !== null && state.utcOffset !== "") {
      params.set("utc_offset", state.utcOffset);
    }
    const base = state.apiBase || "";
    const prefix = base.endsWith("/") ? base.slice(0, -1) : base;
    return `${prefix}/v1/earthquakes?${params.toString()}`;
  }

  function updateStatus(text) {
    controls.status.textContent = text;
  }

  function renderList(features) {
    controls.list.innerHTML = "";
    const sorted = [...features].sort(
      (a, b) => new Date(b.properties.time_utc) - new Date(a.properties.time_utc)
    );
    sorted.slice(0, 50).forEach((feat) => {
      const li = document.createElement("li");
      const p = feat.properties || {};
      li.innerHTML = `
        <div class="title">${p.place || "Unknown location"}</div>
        <div class="meta">
          Mag ${p.best_mag ?? "?"} • Depth ${p.best_depth_km ?? "?"} km • ${p.time_utc || "?"}
        </div>
      `;
      controls.list.appendChild(li);
    });
  }

  async function fetchAndRender() {
    const url = buildUrl();
    updateStatus("Loading…");
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      const features = data.features || [];
      geoLayer.clearLayers();
      geoLayer.addData(data);
      renderList(features);
      updateStatus(`Loaded ${features.length} events from ${new Date().toISOString()}`);
      if (features.length) {
        const bounds = geoLayer.getBounds();
        if (bounds.isValid()) map.fitBounds(bounds, { padding: [20, 20] });
      }
    } catch (err) {
      console.error(err);
      updateStatus(`Error: ${err.message}`);
    }
  }

  async function fetchAlerts() {
    const base = state.apiBase || "";
    const prefix = base.endsWith("/") ? base.slice(0, -1) : base;
    const url = `${prefix}/v1/alerts?limit=10`;
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const alerts = await resp.json();
      controls.alertsList.innerHTML = "";
      alerts.forEach((a) => {
        const li = document.createElement("li");
        li.innerHTML = `
          <div class="title">Mag ${a.best_mag ?? "?"} @ ${a.place || "Unknown"}</div>
          <div class="meta">Fired: ${a.fired_at || "?"} • Threshold ${a.threshold}</div>
        `;
        controls.alertsList.appendChild(li);
      });
    } catch (err) {
      console.error(err);
    }
  }

  function bindControls() {
    controls.timeRange.addEventListener("change", (e) => {
      state.hours = Number(e.target.value);
      fetchAndRender();
    });
    controls.minMag.addEventListener("input", (e) => {
      state.minMag = Number(e.target.value);
    });
    controls.minMag.addEventListener("change", () => fetchAndRender());
    controls.utcOffset.addEventListener("change", (e) => {
      const val = e.target.value;
      state.utcOffset = val === "" ? null : Number(val);
      fetchAndRender();
    });
    controls.apiBase.addEventListener("change", (e) => {
      state.apiBase = e.target.value.trim();
      fetchAndRender();
    });
    controls.refreshBtn.addEventListener("click", () => fetchAndRender());
    controls.alertsRefresh.addEventListener("click", () => fetchAlerts());
  }

  bindControls();
  fetchAndRender();
  fetchAlerts();
  setInterval(fetchAlerts, 30000);
})();
