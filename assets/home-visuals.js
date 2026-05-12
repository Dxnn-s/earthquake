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

  function createEarthTexture() {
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

    const continents = [
      [[-168, 71], [-150, 70], [-137, 60], [-126, 50], [-123, 42], [-117, 34], [-105, 29], [-96, 24], [-88, 29], [-82, 25], [-80, 31], [-75, 36], [-68, 45], [-62, 51], [-74, 58], [-94, 61], [-111, 68], [-132, 72]],
      [[-82, 12], [-73, 11], [-66, 5], [-60, -4], [-52, -14], [-50, -25], [-57, -36], [-65, -48], [-72, -55], [-76, -43], [-73, -32], [-78, -20], [-81, -6]],
      [[-18, 36], [-6, 50], [10, 58], [28, 61], [47, 55], [60, 48], [78, 51], [98, 55], [122, 49], [141, 39], [146, 25], [130, 12], [108, 8], [91, 16], [74, 20], [58, 14], [42, 8], [35, -1], [28, -12], [22, -24], [15, -34], [3, -34], [-7, -26], [-12, -10], [-16, 8], [-10, 22]],
      [[36, 31], [46, 29], [54, 18], [51, 10], [42, 12], [34, 22]],
      [[72, 8], [82, 22], [92, 25], [98, 15], [88, 7], [78, 5]],
      [[103, 1], [117, 5], [129, 0], [123, -8], [110, -7]],
      [[112, -11], [132, -12], [154, -24], [146, -39], [126, -43], [113, -31]],
      [[-52, 77], [-35, 74], [-24, 68], [-34, 61], [-52, 62], [-62, 68]],
      [[-180, -62], [-120, -66], [-60, -64], [0, -68], [62, -64], [122, -67], [180, -62], [180, -84], [-180, -84]],
    ];

    function project(point) {
      return [
        ((point[0] + 180) / 360) * canvas.width,
        ((90 - point[1]) / 180) * canvas.height,
      ];
    }

    continents.forEach(poly => {
      ctx.beginPath();
      poly.forEach((point, index) => {
        const [x, y] = project(point);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(45, 212, 191, 0.28)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(244, 247, 251, 0.36)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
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
    size: 0.055,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  });
  const events = new THREE.Points(eventGeometry, eventMaterial);
  group.add(events);

  let isDragging = false;
  let lastPointer = { x: 0, y: 0 };
  let velocity = { x: 0, y: 0 };
  let manualRotation = { x: -0.08, y: 0 };

  globeCanvas.addEventListener('pointerdown', event => {
    isDragging = true;
    lastPointer = { x: event.clientX, y: event.clientY };
    velocity = { x: 0, y: 0 };
    globeCanvas.setPointerCapture?.(event.pointerId);
  });

  globeCanvas.addEventListener('pointermove', event => {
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

  globeCanvas.addEventListener('pointerup', stopDragging);
  globeCanvas.addEventListener('pointercancel', stopDragging);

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

  function updateEventPoints(rows) {
    const positions = [];
    const sorted = (rows || [])
      .filter(row => Number.isFinite(Number(row.latitude)) && Number.isFinite(Number(row.longitude)))
      .slice(0, 180);
    sorted.forEach(row => {
      const mag = Math.max(0, Number(row.best_mag ?? row.mag ?? 2.5));
      const point = latLonToVector(Number(row.latitude), Number(row.longitude), 1.78 + mag * 0.012);
      positions.push(point.x, point.y, point.z);
    });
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
        : (Array.isArray(data.features) ? data.features.map(feature => feature.properties || {}) : []);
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
