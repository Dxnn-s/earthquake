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

  if (!globeCanvas || !window.THREE || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    if (signalCount) signalCount.textContent = 'Visual idle';
    if (signalMeta) signalMeta.textContent = '3D globe is unavailable or motion is reduced.';
    return;
  }

  const THREE = window.THREE;
  const additiveBlending = THREE.AdditiveBlending || THREE.NormalBlending;

  async function loadLandData() {
    try {
      const res = await fetch('assets/ne-110m-land.geojson', { cache: 'force-cache' });
      if (!res.ok) throw new Error(`Land data request failed: ${res.status}`);
      return await res.json();
    } catch (error) {
      console.warn('Globe land data unavailable:', error);
      return null;
    }
  }

  function createEarthTexture(landData) {
    const size = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size / 2;
    const ctx = canvas.getContext('2d');
    const ocean = ctx.createLinearGradient(0, 0, 0, canvas.height);
    ocean.addColorStop(0, '#071820');
    ocean.addColorStop(0.5, '#0b2a30');
    ocean.addColorStop(1, '#061015');
    ctx.fillStyle = ocean;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = 'rgba(45, 212, 191, 0.12)';
    ctx.lineWidth = 1;
    for (let lon = -180; lon <= 180; lon += 30) {
      const x = ((lon + 180) / 360) * canvas.width;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, canvas.height);
      ctx.stroke();
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      const y = ((90 - lat) / 180) * canvas.height;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.width, y);
      ctx.stroke();
    }

    function project(point) {
      return [
        ((point[0] + 180) / 360) * canvas.width,
        ((90 - point[1]) / 180) * canvas.height,
      ];
    }

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    function drawRing(ring) {
      ctx.beginPath();
      ring.forEach((point, index) => {
        const [x, y] = project(point);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
    }

    function drawPolygon(rings) {
      if (!Array.isArray(rings?.[0])) return;
      rings.forEach(drawRing);
      ctx.fillStyle = 'rgba(45, 212, 191, 0.3)';
      ctx.fill('evenodd');
      ctx.strokeStyle = 'rgba(244, 247, 251, 0.42)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    (landData?.features || []).forEach(feature => {
      const geometry = feature.geometry || {};
      if (geometry.type === 'Polygon') {
        drawPolygon(geometry.coordinates);
      } else if (geometry.type === 'MultiPolygon') {
        geometry.coordinates.forEach(drawPolygon);
      }
    });

    for (let i = 0; i < 900; i += 1) {
      const x = Math.random() * canvas.width;
      const y = Math.random() * canvas.height;
      const a = Math.random() * 0.05;
      ctx.fillStyle = `rgba(255,255,255,${a})`;
      ctx.fillRect(x, y, 1.2, 1.2);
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

  const energyField = new THREE.Mesh(
    new THREE.PlaneGeometry(6.8, 6.8, 1, 1),
    new THREE.ShaderMaterial({
      uniforms: {
        u_time: { value: 0 },
        u_light: { value: 0 },
      },
      vertexShader: `
        varying vec2 v_uv;
        void main() {
          v_uv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        precision highp float;
        uniform float u_time;
        uniform float u_light;
        varying vec2 v_uv;

        float hash(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 19.19);
          return fract(p.x * p.y);
        }

        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          mat2 r = mat2(0.76, -0.65, 0.65, 0.76);
          for (int i = 0; i < 4; i++) {
            v += a * noise(p);
            p = r * p * 2.03 + 3.1;
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec2 p = v_uv * 2.0 - 1.0;
          float t = u_time * 0.11;
          vec2 flow = vec2(
            fbm(p * 1.45 + vec2(t, -t * 0.4)),
            fbm(p * 1.45 + vec2(-t * 0.55, t * 0.8) + 4.6)
          );
          vec2 warped = p + (flow - 0.5) * 0.58;
          float field = fbm(warped * 2.1 + vec2(t * 0.8, -t * 0.5));
          float bands = abs(sin((warped.x * 1.7 + warped.y * 2.4 + field * 2.2 - t * 2.2) * 8.0));
          bands = smoothstep(0.83, 1.0, bands);
          float rings = abs(sin((length(warped) - t * 0.32) * 28.0));
          rings = smoothstep(0.92, 1.0, rings) * smoothstep(1.08, 0.18, length(warped));
          float vignette = smoothstep(1.32, 0.25, length(p));
          vec3 teal = mix(vec3(0.12, 0.95, 0.82), vec3(0.02, 0.42, 0.36), u_light);
          vec3 amber = mix(vec3(1.0, 0.58, 0.12), vec3(0.72, 0.25, 0.02), u_light);
          vec3 color = teal * bands * 0.42 + amber * rings * 0.32 + teal * field * 0.08;
          float alpha = (bands * 0.22 + rings * 0.18 + field * 0.035) * vignette;
          alpha *= mix(0.9, 0.55, u_light);
          gl_FragColor = vec4(color, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: additiveBlending,
    })
  );
  energyField.position.set(0, 0, -1.9);
  scene.add(energyField);

  const globe = new THREE.Mesh(
    new THREE.SphereGeometry(1.7, 72, 72),
    new THREE.MeshPhongMaterial({
      map: createEarthTexture(),
      color: 0xffffff,
      emissive: 0x082a2a,
      emissiveIntensity: 0.18,
      shininess: 24,
      transparent: true,
      opacity: 0.94,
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

  const wire = new THREE.Mesh(
    new THREE.SphereGeometry(1.705, 36, 36),
    new THREE.MeshBasicMaterial({
      color: 0x99f6e4,
      transparent: true,
      opacity: 0.12,
      wireframe: true,
    })
  );
  group.add(wire);

  scene.add(new THREE.AmbientLight(0x7dd3fc, 0.9));
  const keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
  keyLight.position.set(3, 2, 5);
  scene.add(keyLight);

  const halo = new THREE.Mesh(
    new THREE.SphereGeometry(1.86, 72, 72),
    new THREE.MeshBasicMaterial({
      color: 0x2dd4bf,
      transparent: true,
      opacity: 0.08,
      side: THREE.BackSide,
    })
  );
  group.add(halo);

  const ringMaterial = new THREE.LineBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.44,
  });
  for (let i = 0; i < 4; i += 1) {
    const curve = new THREE.EllipseCurve(0, 0, 2.1 + i * 0.18, 2.1 + i * 0.18, 0, Math.PI * 2, false, 0);
    const points = curve.getPoints(160).map(point => new THREE.Vector3(point.x, point.y, 0));
    const ring = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), ringMaterial);
    ring.rotation.x = Math.PI / 2 + i * 0.18;
    ring.rotation.y = i * 0.42;
    group.add(ring);
  }

  const eventGeometry = new THREE.BufferGeometry();
  const eventMaterial = new THREE.PointsMaterial({
    color: 0x2dd4bf,
    size: 0.07,
    transparent: true,
    opacity: 0.95,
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

  const pulseGroup = new THREE.Group();
  group.add(pulseGroup);
  const pulseAxis = new THREE.Vector3(0, 0, 1);
  const pulseGeometry = new THREE.RingGeometry(0.055, 0.065, 40);
  const pulseRings = [];

  function clearPulseRings() {
    pulseRings.forEach(ring => {
      pulseGroup.remove(ring);
      ring.material.dispose();
    });
    pulseRings.length = 0;
  }

  function addPulseRing(row, index) {
    const mag = Math.max(0, Number(row.best_mag ?? row.mag ?? 2.5));
    const point = latLonToVector(Number(row.latitude), Number(row.longitude), 1.825 + mag * 0.012);
    const material = new THREE.MeshBasicMaterial({
      color: mag >= 5 ? 0xf59e0b : 0x2dd4bf,
      transparent: true,
      opacity: 0.34,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: additiveBlending,
    });
    const ring = new THREE.Mesh(pulseGeometry, material);
    ring.position.copy(point);
    ring.quaternion.setFromUnitVectors(pulseAxis, point.clone().normalize());
    ring.userData = {
      base: 1.4 + mag * 0.12,
      phase: index * 0.27,
      strength: Math.min(1, 0.48 + mag * 0.08),
    };
    pulseGroup.add(ring);
    pulseRings.push(ring);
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
      history.replaceState(null, '', `#event=${encodeURIComponent(hoveredEvent.v1_id)}`);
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

  const sparkGeometry = new THREE.BufferGeometry();
  const sparkPositions = [];
  for (let i = 0; i < 900; i += 1) {
    const r = 2.4 + Math.random() * 1.5;
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    sparkPositions.push(
      r * Math.sin(phi) * Math.cos(theta),
      r * Math.cos(phi),
      r * Math.sin(phi) * Math.sin(theta)
    );
  }
  sparkGeometry.setAttribute('position', new THREE.Float32BufferAttribute(sparkPositions, 3));
  const sparks = new THREE.Points(
    sparkGeometry,
    new THREE.PointsMaterial({
      color: 0xffffff,
      size: 0.01,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    })
  );
  scene.add(sparks);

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
    return Number.isFinite(depth) ? `${depth.toFixed(1)} km deep` : 'Depth unknown';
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

    hoverMarker.position.copy(hit.point);
    hoverMarker.scale.setScalar(1.2 + Math.max(0, Number(row.best_mag ?? row.mag ?? 0)) * 0.08);
    const place = String(row.place || 'Unknown location');
    tooltip.innerHTML = `<strong>${escapeHtml(formatMag(row))} ${escapeHtml(place)}</strong><span>${escapeHtml(formatDepth(row))}</span>`;
    tooltip.style.display = 'block';
    const left = Math.min(rect.width - 270, event.clientX - rect.left + 14);
    const top = Math.min(rect.height - 70, event.clientY - rect.top + 14);
    tooltip.style.left = `${Math.max(8, left)}px`;
    tooltip.style.top = `${Math.max(8, top)}px`;
  }

  function updateEventPoints(rows) {
    const positions = [];
    const sorted = (rows || [])
      .filter(row => Number.isFinite(Number(row.latitude)) && Number.isFinite(Number(row.longitude)))
      .slice(0, 180);
    plottedEvents = sorted;
    clearPulseRings();
    sorted.forEach(row => {
      const mag = Math.max(0, Number(row.best_mag ?? row.mag ?? 2.5));
      const point = latLonToVector(Number(row.latitude), Number(row.longitude), 1.78 + mag * 0.012);
      positions.push(point.x, point.y, point.z);
    });
    sorted
      .slice(0, 28)
      .forEach(addPulseRing);
    eventGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    eventGeometry.computeBoundingSphere();
    if (signalCount) signalCount.textContent = `${sorted.length} plotted`;
    if (signalMeta) signalMeta.textContent = sorted.length ? 'Recent mappable events on the live globe.' : 'No recent mappable events found.';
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
      manualRotation.y += 0.00065 + velocity.x;
      manualRotation.x += velocity.y;
      manualRotation.x = Math.max(-0.9, Math.min(0.9, manualRotation.x));
      velocity.x *= 0.94;
      velocity.y *= 0.9;
    }
    group.rotation.y = manualRotation.y;
    group.rotation.x = manualRotation.x + Math.sin(t * 0.12) * 0.035;
    sparks.rotation.y = -t * 0.01;
    halo.material.opacity = 0.08 + Math.sin(t * 0.55) * 0.025;
    energyField.material.uniforms.u_time.value = t;
    energyField.material.uniforms.u_light.value = document.documentElement.getAttribute('data-theme') === 'light' ? 1 : 0;
    energyField.rotation.z = Math.sin(t * 0.08) * 0.08;
    pulseRings.forEach(ring => {
      const wave = (Math.sin(t * 2.2 + ring.userData.phase) + 1) * 0.5;
      const scale = ring.userData.base + wave * 2.1;
      ring.scale.setScalar(scale);
      ring.material.opacity = (1 - wave) * 0.38 * ring.userData.strength;
    });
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
