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

  if (enterDashboard) enterDashboard.addEventListener('click', () => activateTab('overview'));
  if (openAlerts) openAlerts.addEventListener('click', () => activateTab('alerts'));

  if (!globeCanvas || !window.THREE || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    if (signalCount) signalCount.textContent = 'Visual idle';
    if (signalMeta) signalMeta.textContent = '3D globe is unavailable or motion is reduced.';
    return;
  }

  const THREE = window.THREE;
  const additiveBlending = THREE.AdditiveBlending || THREE.NormalBlending;
  const LAND_DATA_VERSION = '20260611';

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

  function isLightTheme() {
    return document.documentElement.getAttribute('data-theme') === 'light';
  }

  function createEarthTexture(landData) {
    const size = 2048;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size / 2;
    const ctx = canvas.getContext('2d');
    const light = isLightTheme();

    ctx.fillStyle = light ? '#eef2f5' : '#0a1218';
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

    function drawPolygon(rings) {
      if (!Array.isArray(rings?.[0])) return;
      ctx.beginPath();
      rings.forEach(traceRing);
      ctx.fillStyle = light ? 'rgba(45, 87, 95, 0.55)' : 'rgba(120, 175, 170, 0.42)';
      ctx.fill('evenodd');
    }

    (landData?.features || []).forEach(feature => {
      const geometry = feature.geometry || {};
      if (geometry.type === 'Polygon') drawPolygon(geometry.coordinates);
      else if (geometry.type === 'MultiPolygon') geometry.coordinates.forEach(drawPolygon);
    });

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
    new THREE.SphereGeometry(1.7, 96, 96),
    new THREE.MeshPhongMaterial({
      map: createEarthTexture(),
      color: 0xffffff,
      shininess: 6,
      transparent: true,
      opacity: 0.96,
    })
  );
  group.add(globe);

  loadLandData().then(landData => {
    if (!landData) return;
    const previousTexture = globe.material.map;
    globe.material.map = createEarthTexture(landData);
    globe.material.needsUpdate = true;
    previousTexture?.dispose?.();
  });

  scene.add(new THREE.AmbientLight(0xffffff, 0.55));
  const keyLight = new THREE.DirectionalLight(0xffffff, 0.85);
  keyLight.position.set(3, 2, 5);
  scene.add(keyLight);
  const rimLight = new THREE.DirectionalLight(0x88a8b5, 0.35);
  rimLight.position.set(-4, -1, -2);
  scene.add(rimLight);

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
        float core = smoothstep(0.85, 0.0, d);
        gl_FragColor = vec4(v_color, core);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: additiveBlending,
  });
  const events = new THREE.Points(eventGeometry, eventMaterial);
  group.add(events);

  const hoverMarker = new THREE.Mesh(
    new THREE.SphereGeometry(0.05, 18, 18),
    new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.9 })
  );
  hoverMarker.visible = false;
  group.add(hoverMarker);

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

  function eventMagnitude(row) {
    const mag = Number(row.best_mag ?? row.mag ?? 2.5);
    return Number.isFinite(mag) ? Math.max(0, mag) : 2.5;
  }

  function globeEventSize(mag) {
    return 5 + Math.pow(Math.max(0, mag), 1.3) * 1.2;
  }

  function eventColorComponents(mag) {
    if (mag >= 7) return [0.85, 0.32, 0.18];
    if (mag >= 6) return [0.92, 0.55, 0.20];
    if (mag >= 5) return [0.96, 0.78, 0.30];
    if (mag >= 3) return [0.62, 0.88, 0.78];
    return [0.78, 0.92, 0.86];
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
    hoverMarker.scale.setScalar(1.1 + Math.max(0, Number(row.best_mag ?? row.mag ?? 0)) * 0.07);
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
      const point = latLonToVector(Number(row.latitude), Number(row.longitude), 1.79 + mag * 0.014);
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
    if (signalMeta) signalMeta.textContent = sorted.length ? 'Recent mappable events.' : 'No recent mappable events.';
  }

  async function loadSignals() {
    try {
      const res = await fetch('/api/earthquakes?limit=180', { cache: 'no-store' });
      const data = await res.json();
      const rows = Array.isArray(data.data)
        ? data.data
        : (Array.isArray(data.features) ? data.features.map(feature => {
          const coords = feature.geometry?.coordinates || [];
          return {
            ...(feature.properties || {}),
            v1_id: feature.id || feature.properties?.id || feature.properties?.code || null,
            longitude: coords[0],
            latitude: coords[1],
            depth: coords[2] ?? feature.properties?.depth,
            mag: feature.properties?.mag,
          };
        }) : []);
      updateEventPoints(rows);
    } catch (_) {
      if (signalCount) signalCount.textContent = 'Offline';
      if (signalMeta) signalMeta.textContent = 'Globe is running without live event points.';
    }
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
    const t = time * 0.001;
    if (!isDragging) {
      manualRotation.y += 0.00045 + velocity.x;
      manualRotation.x += velocity.y;
      manualRotation.x = Math.max(-0.9, Math.min(0.9, manualRotation.x));
      velocity.x *= 0.94;
      velocity.y *= 0.9;
    }
    group.rotation.y = manualRotation.y;
    group.rotation.x = manualRotation.x + Math.sin(t * 0.08) * 0.02;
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
