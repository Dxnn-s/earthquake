(function () {
  const globeCanvas = document.getElementById('homeGlobe');
  const signalCount = document.getElementById('homeSignalCount');
  const signalMeta = document.getElementById('homeSignalMeta');
  const enterDashboard = document.getElementById('homeEnterDashboard');
  const openAlerts = document.getElementById('homeOpenAlerts');

  function activateTab(name) {
    const button = document.querySelector(`.tab-btn[data-tab="${name}"]`);
    if (button) button.click();
    const tabs = document.querySelector('.dashboard-tabs');
    if (tabs) tabs.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
    new THREE.MeshBasicMaterial({
      color: 0x0b1519,
      transparent: true,
      opacity: 0.72,
      wireframe: true,
    })
  );
  group.add(globe);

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
    group.rotation.y = t * 0.16;
    group.rotation.x = Math.sin(t * 0.27) * 0.08;
    sparks.rotation.y = -t * 0.025;
    halo.material.opacity = 0.08 + Math.sin(t * 1.4) * 0.025;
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
