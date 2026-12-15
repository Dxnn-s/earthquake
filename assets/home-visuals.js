(function () {
  const globeCanvas = document.getElementById('homeGlobe');
  const signalCount = document.getElementById('homeSignalCount');
  const signalMeta = document.getElementById('homeSignalMeta');
  const enterDashboard = document.getElementById('homeEnterDashboard');
  const openAlerts = document.getElementById('homeOpenAlerts');

  function activateTab(name) {
    const button = document.querySelector(`.tab-btn[data-tab="${name}"]`);
    if (button) button.click();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  if (enterDashboard) enterDashboard.addEventListener('click', () => activateTab('map'));
  if (openAlerts) openAlerts.addEventListener('click', () => activateTab('alerts'));

  const tiltCards = Array.from(document.querySelectorAll('[data-tilt-card]'));
  tiltCards.forEach(card => {
    card.addEventListener('pointermove', event => {
      const rect = card.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      card.style.setProperty('--shine-x', `${Math.round(x * 100)}%`);
      card.style.setProperty('--shine-y', `${Math.round(y * 100)}%`);
      card.style.setProperty('--tilt-y', `${(x - 0.5) * 8}deg`);
      card.style.setProperty('--tilt-x', `${(0.5 - y) * 8}deg`);
    });
    card.addEventListener('pointerleave', () => {
      card.style.setProperty('--tilt-x', '0deg');
      card.style.setProperty('--tilt-y', '0deg');
    });
  });

  function parseEarthquakeResponse(data) {
    if (Array.isArray(data?.data)) return data.data;
    if (Array.isArray(data?.features)) {
      return data.features.map(feature => {
        const coords = feature.geometry?.coordinates || [];
        return {
          ...(feature.properties || {}),
          v1_id: feature.id || feature.properties?.id || feature.properties?.code || null,
          longitude: coords[0],
          latitude: coords[1],
          depth: coords[2] ?? feature.properties?.depth,
          mag: feature.properties?.mag,
        };
      });
    }
    return [];
  }

  const homeDataPromise = (async () => {
    try {
      const res = await fetch('/api/earthquakes?limit=180', { cache: 'no-store' });
      if (!res.ok) return null;
      const data = await res.json();
      return parseEarthquakeResponse(data);
    } catch (_) {
      return null;
    }
  })();

  homeDataPromise.then(rows => {
    if (rows == null) {
      const list = document.getElementById('homeRecentList');
      if (list) list.innerHTML = '<li class="home-recent-loading">Could not load events.</li>';
      const stat24 = document.getElementById('statEvents24');
      const statStrong = document.getElementById('statStrongest');
      const statLatest = document.getElementById('statLatest');
      if (stat24) stat24.textContent = 'offline';
      if (statStrong) statStrong.textContent = 'offline';
      if (statLatest) statLatest.textContent = 'offline';
      return;
    }
    updateHomeStats(rows);
    renderHomeRecent(rows);
  });

  if (!globeCanvas || !window.THREE || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    if (signalCount) signalCount.textContent = 'Visual idle';
    if (signalMeta) signalMeta.textContent = '3D globe is unavailable or motion is reduced.';
    return;
  }

  const THREE = window.THREE;
  const LAND_DATA_VERSION = '20260514';

  async function loadLandData() {
    const sources = [
      `assets/ne-50m-land.geojson?v=${LAND_DATA_VERSION}`,
      `assets/ne-110m-land.geojson?v=${LAND_DATA_VERSION}`,
    ];
    for (const source of sources) {
      try {
        const res = await fetch(source, { cache: 'no-cache' });
        if (!res.ok) throw new Error(`Land data request failed: ${res.status}`);
        return await res.json();
      } catch (error) {
        console.warn(`Globe land data unavailable from ${source}:`, error);
      }
    }
    return null;
  }

  const fallbackLandmasses = [
    [
      [-168, 72], [-160, 71], [-151, 70], [-143, 68], [-140, 61], [-134, 58], [-130, 54],
      [-125, 50], [-123, 45], [-124, 41], [-122, 38], [-119, 34], [-114, 31], [-111, 27],
      [-106, 23], [-99, 20], [-93, 18], [-88, 19], [-86, 22], [-83, 24], [-81, 26],
      [-80, 29], [-76, 35], [-74, 40], [-69, 44], [-63, 46], [-57, 50], [-59, 55],
      [-67, 58], [-74, 61], [-82, 62], [-88, 65], [-94, 70], [-106, 72], [-117, 71],
      [-128, 72], [-137, 74], [-148, 75], [-158, 74],
    ],
    [
      [-94, 18], [-88, 16], [-84, 12], [-82, 9], [-79, 9], [-77, 8], [-77, 4],
      [-80, 0], [-79, -5], [-76, -11], [-73, -16], [-71, -23], [-73, -31], [-71, -39],
      [-71, -47], [-68, -53], [-62, -55], [-58, -48], [-54, -40], [-50, -32], [-46, -25],
      [-41, -19], [-38, -11], [-41, -4], [-47, 0], [-51, 4], [-57, 6], [-63, 8],
      [-69, 10], [-75, 11], [-81, 12], [-86, 15],
    ],
    [
      [-10, 36], [-6, 43], [0, 50], [8, 54], [16, 58], [26, 60], [35, 57], [43, 52],
      [48, 46], [54, 49], [62, 54], [72, 55], [82, 55], [91, 61], [103, 60], [115, 55],
      [128, 51], [137, 48], [145, 50], [154, 57], [166, 61], [179, 66], [177, 60],
      [169, 53], [158, 48], [149, 44], [143, 39], [135, 36], [128, 38], [123, 34],
      [121, 28], [116, 24], [110, 21], [106, 16], [104, 9], [100, 6], [97, 12],
      [93, 19], [87, 22], [80, 21], [73, 18], [68, 23], [61, 25], [55, 27],
      [49, 30], [44, 36], [38, 37], [32, 32], [28, 36], [21, 40], [13, 42],
      [5, 43], [-3, 43],
    ],
    [
      [-11, 35], [-5, 36], [1, 34], [8, 36], [15, 34], [22, 32], [29, 31], [32, 27],
      [31, 22], [35, 16], [42, 12], [50, 12], [52, 6], [49, -2], [44, -8],
      [42, -16], [40, -24], [35, -30], [28, -34], [20, -35], [13, -31], [10, -24],
      [7, -16], [3, -9], [-2, -4], [-8, 4], [-12, 13], [-16, 21], [-17, 29],
    ],
    [[34, 31], [41, 31], [49, 27], [56, 21], [58, 15], [54, 12], [48, 16], [43, 12], [37, 17], [32, 26]],
    [[72, 8], [77, 20], [84, 27], [91, 26], [97, 20], [94, 12], [88, 7], [80, 6]],
    [[99, 7], [106, 4], [114, 6], [122, 1], [128, 2], [130, -4], [123, -9], [113, -8], [105, -5]],
    [[112, -11], [115, -18], [120, -24], [126, -29], [133, -32], [139, -37], [146, -39], [153, -33], [154, -27], [149, -22], [142, -18], [135, -14], [126, -12], [118, -13]],
    [[-53, 60], [-44, 60], [-36, 62], [-28, 65], [-22, 70], [-21, 75], [-30, 79], [-43, 81], [-55, 78], [-61, 72], [-60, 65]],
    [[-180, -63], [-156, -65], [-132, -66], [-105, -68], [-78, -67], [-52, -65], [-24, -68], [3, -70], [31, -68], [58, -66], [88, -65], [116, -67], [146, -66], [180, -63], [180, -84], [-180, -84]],
    [[-10, 58], [-5, 57], [-3, 52], [-6, 50], [-10, 51], [-12, 55]],
    [[-8, 54], [-3, 55], [1, 53], [1, 50], [-4, 49], [-8, 51]],
    [[-24, 66], [-18, 66], [-14, 64], [-16, 62], [-22, 63]],
    [[12, 42], [15, 41], [18, 39], [17, 37], [13, 38]],
    [[121, 25], [125, 24], [124, 21], [121, 22]],
    [[130, 33], [134, 34], [138, 37], [141, 41], [144, 43], [143, 37], [139, 34], [135, 32]],
    [[121, 14], [126, 12], [125, 8], [121, 6], [117, 9]],
    [[141, -2], [147, -5], [153, -6], [151, -10], [144, -9], [139, -5]],
    [[47, -13], [50, -16], [49, -21], [45, -25], [43, -20], [44, -15]],
    [[166, -35], [172, -34], [178, -39], [174, -44], [168, -43]],
    [[166, -46], [170, -44], [174, -47], [171, -48]],
  ];

  const fallbackCoastAccents = [
    [[-166, 60], [-150, 58], [-136, 54], [-128, 49], [-124, 41], [-118, 34], [-111, 27], [-104, 22], [-97, 19], [-90, 20], [-84, 25], [-81, 30], [-76, 36], [-70, 43], [-62, 47]],
    [[-80, 9], [-78, 0], [-76, -10], [-72, -20], [-73, -31], [-70, -45], [-65, -54]],
    [[-17, 33], [-10, 37], [-1, 36], [8, 36], [18, 34], [29, 31], [32, 23], [43, 12], [52, 5], [44, -8], [40, -24], [31, -33], [19, -35], [10, -26], [5, -13], [-6, 1], [-14, 18], [-17, 29]],
    [[34, 55], [48, 46], [61, 54], [82, 55], [99, 60], [122, 52], [142, 50], [168, 61], [178, 66]],
    [[73, 18], [81, 21], [90, 20], [99, 7], [107, 16], [117, 24], [122, 34], [135, 36], [145, 43], [158, 48]],
    [[113, -12], [120, -24], [133, -32], [145, -39], [154, -28], [142, -18], [128, -12]],
  ];

  function earthPalette() {
    return document.documentElement.getAttribute('data-theme') === 'light'
      ? { ocean: '#e9e2d0', land: '#cfc5ad', coast: 'rgba(40, 30, 10, 0.28)' }
      : { ocean: '#16161b', land: '#2c2c33', coast: 'rgba(255, 255, 255, 0.22)' };
  }

  function createEarthTexture(landData) {
    const size = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size / 2;
    const ctx = canvas.getContext('2d');
    const palette = earthPalette();
    ctx.fillStyle = palette.ocean;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    function project(point) {
      return [
        ((point[0] + 180) / 360) * canvas.width,
        ((90 - point[1]) / 180) * canvas.height,
      ];
    }

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    function traceRing(ring) {
      ring.forEach((point, index) => {
        const [x, y] = project(point);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
    }

    function strokeRing(ring) {
      ctx.beginPath();
      ring.forEach((point, index) => {
        const [x, y] = project(point);
        const previous = ring[index - 1];
        if (index === 0 || (previous && Math.abs(point[0] - previous[0]) > 180)) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      });
      ctx.stroke();
    }

    function drawPolygon(rings) {
      if (!Array.isArray(rings?.[0])) return;
      ctx.beginPath();
      rings.forEach(traceRing);
      ctx.fillStyle = palette.land;
      ctx.fill('evenodd');
      ctx.strokeStyle = palette.coast;
      ctx.lineWidth = 1;
      rings.forEach(strokeRing);
    }

    (landData?.features || []).forEach(feature => {
      const geometry = feature.geometry || {};
      if (geometry.type === 'Polygon') {
        drawPolygon(geometry.coordinates);
      } else if (geometry.type === 'MultiPolygon') {
        geometry.coordinates.forEach(drawPolygon);
      }
    });

    if (!landData?.features?.length) {
      fallbackLandmasses.forEach(poly => drawPolygon([poly]));
      ctx.strokeStyle = palette.coast;
      ctx.lineWidth = 0.85;
      fallbackCoastAccents.forEach(line => {
        ctx.beginPath();
        line.forEach((point, index) => {
          const [x, y] = project(point);
          if (index === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      });
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    return texture;
  }

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.set(0, 0, 6.2);

  const renderer = new THREE.WebGLRenderer({
    canvas: globeCanvas,
    alpha: true,
    antialias: true,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));

  const group = new THREE.Group();
  scene.add(group);

  const globe = new THREE.Mesh(
    new THREE.SphereGeometry(1.7, 72, 72),
    new THREE.MeshBasicMaterial({ map: createEarthTexture() })
  );
  group.add(globe);

  let landShapes = null;
  function repaintEarth() {
    const previousTexture = globe.material.map;
    globe.material.map = createEarthTexture(landShapes);
    globe.material.needsUpdate = true;
    previousTexture?.dispose?.();
  }

  loadLandData().then(landData => {
    if (!landData) return;
    landShapes = landData;
    repaintEarth();
  });

  new MutationObserver(repaintEarth).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  const eventGeometry = new THREE.BufferGeometry();
  const eventMaterial = new THREE.ShaderMaterial({
    vertexShader: `
      attribute float a_size;
      attribute vec3 a_color;
      varying vec3 v_color;
      void main() {
        v_color = a_color;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = a_size * (5.2 / -mvPosition.z);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      precision highp float;
      varying vec3 v_color;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float d = dot(p, p);
        if (d > 1.0) discard;
        gl_FragColor = vec4(v_color, smoothstep(1.0, 0.8, d) * 0.9);
      }
    `,
    transparent: true,
    depthWrite: false,
  });
  const events = new THREE.Points(eventGeometry, eventMaterial);
  group.add(events);

  const hoverMarker = new THREE.Mesh(
    new THREE.SphereGeometry(0.055, 18, 18),
    new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.95 })
  );
  hoverMarker.visible = false;
  group.add(hoverMarker);


  function eventMagnitude(row) {
    const mag = Number(row.best_mag ?? row.mag ?? 2.5);
    return Number.isFinite(mag) ? Math.max(0, mag) : 2.5;
  }

  function globeEventSize(mag) {
    return 6 + Math.pow(Math.max(0, mag), 1.38) * 1.35;
  }

  function eventColorComponents(mag) {
    if (mag >= 7) return [0.94, 0.27, 0.27];
    if (mag >= 6) return [0.98, 0.45, 0.09];
    if (mag >= 5) return [0.96, 0.62, 0.04];
    if (mag >= 3) return [0.99, 0.83, 0.3];
    return [0.6, 0.6, 0.64];
  }

  const tooltip = document.createElement('div');
  tooltip.className = 'globe-tooltip';
  tooltip.setAttribute('role', 'status');
  tooltip.style.display = 'none';
  globeCanvas.parentElement?.appendChild(tooltip);

  const raycaster = new THREE.Raycaster();
  raycaster.params.Points.threshold = 0.12;
  const pointer = new THREE.Vector2();
  let plottedEvents = [];
  let hoveredEvent = null;

  let isDragging = false;
  let lastPointer = { x: 0, y: 0 };
  let pointerDown = { x: 0, y: 0 };
  let velocity = { x: 0, y: 0 };
  let manualRotation = { x: -0.08, y: 0 };

  globeCanvas.addEventListener('pointerdown', event => {
    isDragging = true;
    lastPointer = { x: event.clientX, y: event.clientY };
    pointerDown = { x: event.clientX, y: event.clientY };
    velocity = { x: 0, y: 0 };
    globeCanvas.setPointerCapture?.(event.pointerId);
  });

  globeCanvas.addEventListener('pointermove', event => {
    updatePointerHover(event);
    if (!isDragging) return;
    const dx = event.clientX - lastPointer.x;
    const dy = event.clientY - lastPointer.y;
    lastPointer = { x: event.clientX, y: event.clientY };
    velocity.x = dx * 0.006;
    velocity.y = dy * 0.004;
    manualRotation.y += velocity.x;
    manualRotation.x += velocity.y;
    manualRotation.x = Math.max(-0.9, Math.min(0.9, manualRotation.x));
  });

  function stopDragging(event) {
    isDragging = false;
    if (event?.pointerId != null) globeCanvas.releasePointerCapture?.(event.pointerId);
  }

  globeCanvas.addEventListener('pointerup', event => {
    const moved = Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y);
    if (moved < 6 && hoveredEvent?.v1_id) {
      const params = new URLSearchParams({ event: hoveredEvent.v1_id });
      const lat = Number(hoveredEvent.latitude);
      const lon = Number(hoveredEvent.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        params.set('lat', lat.toFixed(5));
        params.set('lon', lon.toFixed(5));
      }
      history.replaceState(null, '', `#${params.toString()}`);
      window.dispatchEvent(new Event('hashchange'));
    }
    stopDragging(event);
  });
  globeCanvas.addEventListener('pointercancel', stopDragging);
  globeCanvas.addEventListener('pointerleave', () => {
    hoveredEvent = null;
    hoverMarker.visible = false;
    tooltip.style.display = 'none';
    globeCanvas.style.cursor = 'grab';
  });

  function latLonToVector(lat, lon, radius) {
    const phi = (90 - lat) * Math.PI / 180;
    const theta = (lon + 180) * Math.PI / 180;
    return new THREE.Vector3(
      -radius * Math.sin(phi) * Math.cos(theta),
      radius * Math.cos(phi),
      radius * Math.sin(phi) * Math.sin(theta)
    );
  }

  function formatMag(row) {
    const mag = Number(row.best_mag ?? row.mag);
    return Number.isFinite(mag) ? `M${mag.toFixed(1)}` : 'M?';
  }

  function formatDepth(row) {
    const depth = Number(row.depth);
    return Number.isFinite(depth) ? `${depth.toFixed(1)} km deep` : '';
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function timeAgo(iso) {
    if (!iso) return '—';
    const t = new Date(iso).getTime();
    if (!Number.isFinite(t)) return '—';
    const diff = Math.max(0, Date.now() - t);
    const min = Math.round(diff / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return `${min} min ago`;
    const hr = Math.round(min / 60);
    if (hr < 24) return `${hr} h ago`;
    const day = Math.round(hr / 24);
    return `${day} d ago`;
  }

  function shortPlace(place) {
    if (!place) return 'Unknown location';
    const s = String(place).replace(/^\d+\s?km\s+\w+\s+of\s+/i, '');
    return s.split(',')[0].trim() || s;
  }

  function focusEvent(row) {
    if (!row?.v1_id) return;
    const params = new URLSearchParams({ event: String(row.v1_id) });
    const lat = Number(row.latitude);
    const lon = Number(row.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      params.set('lat', lat.toFixed(5));
      params.set('lon', lon.toFixed(5));
    }
    history.replaceState(null, '', `#${params.toString()}`);
    window.dispatchEvent(new Event('hashchange'));
  }

  function updateHomeStats(rows) {
    const stat24 = document.getElementById('statEvents24');
    const statStrong = document.getElementById('statStrongest');
    const statLatest = document.getElementById('statLatest');
    if (!rows.length) {
      if (stat24) stat24.textContent = '0';
      if (statStrong) statStrong.textContent = '—';
      if (statLatest) statLatest.textContent = '—';
      return;
    }
    const cutoff = Date.now() - 86400000;
    let count24 = 0;
    let strongest = null;
    let strongestMag = -Infinity;
    rows.forEach(r => {
      const t = new Date(r.time_utc).getTime();
      if (Number.isFinite(t) && t >= cutoff) count24 += 1;
      const m = Number(r.best_mag ?? r.mag);
      if (Number.isFinite(m) && m > strongestMag) {
        strongestMag = m;
        strongest = r;
      }
    });
    if (stat24) stat24.textContent = String(count24 || rows.length);
    if (statStrong && strongest) {
      statStrong.textContent = `M${strongestMag.toFixed(1)} · ${shortPlace(strongest.place)}`;
    }
    if (statLatest) statLatest.textContent = timeAgo(rows[0].time_utc);
  }

  function renderHomeRecent(rows) {
    const list = document.getElementById('homeRecentList');
    if (!list) return;
    const top = rows.slice(0, 5);
    if (!top.length) {
      list.innerHTML = '<li class="home-recent-loading">No recent events.</li>';
      return;
    }
    list.innerHTML = top.map((r, i) => {
      const m = Number(r.best_mag ?? r.mag);
      const mag = Number.isFinite(m) ? `M${m.toFixed(1)}` : 'M?';
      const place = escapeHtml(shortPlace(r.place));
      const time = escapeHtml(timeAgo(r.time_utc));
      return `<li data-idx="${i}"><span class="recent-mag">${escapeHtml(mag)}</span><span class="recent-place">${place}</span><span class="recent-time">${time}</span></li>`;
    }).join('');
    list.querySelectorAll('li[data-idx]').forEach(el => {
      el.addEventListener('click', () => {
        const idx = Number(el.getAttribute('data-idx'));
        focusEvent(top[idx]);
      });
    });
    const meta = document.getElementById('homeRecentMeta');
    if (meta) meta.textContent = `USGS · updated ${timeAgo(rows[0].time_utc)}`;
  }

  function updatePointerHover(event) {
    if (!plottedEvents.length) return;
    const rect = globeCanvas.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObject(events)[0];
    const row = hit ? plottedEvents[hit.index] : null;
    hoveredEvent = row || null;
    hoverMarker.visible = Boolean(row && hit);
    globeCanvas.style.cursor = row ? 'pointer' : (isDragging ? 'grabbing' : 'grab');

    if (!row || !hit) {
      tooltip.style.display = 'none';
      return;
    }

    hoverMarker.position.copy(group.worldToLocal(hit.point.clone()));
    hoverMarker.scale.setScalar(1.2 + Math.max(0, Number(row.best_mag ?? row.mag ?? 0)) * 0.08);
    const place = String(row.place || 'Unknown location');
    const depthLabel = formatDepth(row);
    tooltip.innerHTML = `<strong>${escapeHtml(formatMag(row))} ${escapeHtml(place)}</strong>${depthLabel ? `<span>${escapeHtml(depthLabel)}</span>` : ''}`;
    tooltip.style.display = 'block';
    const left = Math.min(rect.width - 270, event.clientX - rect.left + 14);
    const top = Math.min(rect.height - 70, event.clientY - rect.top + 14);
    tooltip.style.left = `${Math.max(8, left)}px`;
    tooltip.style.top = `${Math.max(8, top)}px`;
  }

  function updateEventPoints(rows) {
    const positions = [];
    const sizes = [];
    const colors = [];
    const sorted = (rows || [])
      .filter(row => Number.isFinite(Number(row.latitude)) && Number.isFinite(Number(row.longitude)))
      .slice(0, 180);
    plottedEvents = sorted;
    sorted.forEach(row => {
      const mag = eventMagnitude(row);
      const point = latLonToVector(Number(row.latitude), Number(row.longitude), 1.72);
      const color = eventColorComponents(mag);
      positions.push(point.x, point.y, point.z);
      sizes.push(globeEventSize(mag));
      colors.push(color[0], color[1], color[2]);
    });
    eventGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    eventGeometry.setAttribute('a_size', new THREE.Float32BufferAttribute(sizes, 1));
    eventGeometry.setAttribute('a_color', new THREE.Float32BufferAttribute(colors, 3));
    eventGeometry.computeBoundingSphere();
    if (signalCount) signalCount.textContent = `${sorted.length} plotted`;
    if (signalMeta) signalMeta.textContent = sorted.length ? 'Recent mappable events on the live globe.' : 'No recent mappable events found.';
  }

  async function loadSignals() {
    const rows = await homeDataPromise;
    if (!rows) {
      if (signalCount) signalCount.textContent = 'Offline';
      if (signalMeta) signalMeta.textContent = 'Globe is running without live event points.';
      return;
    }
    updateEventPoints(rows);
  }

  function resize() {
    const rect = globeCanvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  let frameId = null;
  function render(time) {
    frameId = null;
    if (!isDragging) {
      manualRotation.y += 0.00065 + velocity.x;
      manualRotation.x += velocity.y;
      manualRotation.x = Math.max(-0.9, Math.min(0.9, manualRotation.x));
      velocity.x *= 0.94;
      velocity.y *= 0.9;
    }
    group.rotation.y = manualRotation.y;
    group.rotation.x = manualRotation.x;
    renderer.render(scene, camera);
    if (!document.hidden) frameId = requestAnimationFrame(render);
  }

  window.addEventListener('resize', resize, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && frameId) {
      cancelAnimationFrame(frameId);
      frameId = null;
    } else if (!frameId) {
      frameId = requestAnimationFrame(render);
    }
  });

  resize();
  loadSignals();
  frameId = requestAnimationFrame(render);
})();
