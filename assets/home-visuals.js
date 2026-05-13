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
      [
        [-168, 72], [-156, 71], [-149, 69], [-141, 60], [-135, 59], [-128, 53], [-124, 49],
        [-125, 43], [-122, 38], [-118, 34], [-111, 31], [-106, 23], [-97, 19], [-91, 18],
        [-86, 21], [-83, 25], [-81, 30], [-75, 35], [-70, 42], [-62, 47], [-53, 48],
        [-58, 55], [-70, 58], [-78, 62], [-88, 63], [-96, 70], [-111, 72], [-126, 71],
        [-138, 74], [-154, 75],
      ],
      [
        [-85, 12], [-79, 9], [-77, 2], [-80, -5], [-76, -14], [-73, -19], [-75, -29],
        [-71, -38], [-71, -50], [-66, -55], [-60, -51], [-54, -39], [-49, -30], [-43, -23],
        [-39, -13], [-43, -3], [-50, 1], [-53, 6], [-60, 7], [-66, 10], [-73, 11],
      ],
      [
        [-17, 35], [-10, 43], [-5, 50], [4, 52], [11, 58], [22, 60], [31, 59], [37, 55],
        [45, 48], [54, 51], [65, 55], [78, 55], [90, 60], [105, 58], [120, 52], [132, 47],
        [142, 50], [156, 59], [169, 61], [178, 66], [171, 54], [156, 45], [145, 41],
        [139, 35], [126, 35], [121, 26], [113, 22], [106, 17], [104, 10], [99, 7],
        [95, 16], [88, 22], [81, 22], [73, 18], [66, 24], [59, 25], [51, 29], [43, 37],
        [35, 35], [31, 30], [28, 22], [34, 11], [43, 12], [51, 11], [53, 4], [47, -5],
        [42, -12], [40, -22], [34, -29], [28, -34], [19, -35], [12, -29], [8, -18],
        [0, -5], [-8, 4], [-13, 16], [-18, 22],
      ],
      [
        [34, 31], [41, 31], [49, 27], [56, 21], [58, 15], [54, 12], [48, 16], [43, 12],
        [37, 17], [32, 26],
      ],
      [
        [72, 8], [77, 20], [84, 27], [91, 26], [97, 20], [94, 12], [88, 7], [80, 6],
      ],
      [
        [99, 7], [106, 4], [114, 6], [122, 1], [128, 2], [130, -4], [123, -9], [113, -8],
        [105, -5],
      ],
      [
        [112, -11], [116, -20], [123, -27], [132, -32], [139, -38], [147, -38], [153, -28],
        [146, -21], [139, -17], [132, -12], [121, -13],
      ],
      [
        [-53, 60], [-44, 60], [-35, 62], [-25, 67], [-21, 73], [-32, 78], [-46, 81],
        [-58, 77], [-62, 70],
      ],
      [
        [-180, -63], [-156, -65], [-132, -66], [-105, -68], [-78, -67], [-52, -65],
        [-24, -68], [3, -70], [31, -68], [58, -66], [88, -65], [116, -67], [146, -66],
        [180, -63], [180, -84], [-180, -84],
      ],
    ];

    function project(point) {
      return [
        ((point[0] + 180) / 360) * canvas.width,
        ((90 - point[1]) / 180) * canvas.height,
      ];
    }

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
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
