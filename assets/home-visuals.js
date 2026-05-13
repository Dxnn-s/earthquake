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

    const landmasses = [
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
        [112, -11], [115, -18], [120, -24], [126, -29], [133, -32], [139, -37], [146, -39],
        [153, -33], [154, -27], [149, -22], [142, -18], [135, -14], [126, -12], [118, -13],
      ],
      [
        [-53, 60], [-44, 60], [-36, 62], [-28, 65], [-22, 70], [-21, 75], [-30, 79],
        [-43, 81], [-55, 78], [-61, 72], [-60, 65],
      ],
      [
        [-180, -63], [-156, -65], [-132, -66], [-105, -68], [-78, -67], [-52, -65],
        [-24, -68], [3, -70], [31, -68], [58, -66], [88, -65], [116, -67], [146, -66],
        [180, -63], [180, -84], [-180, -84],
      ],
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

    function project(point) {
      return [
        ((point[0] + 180) / 360) * canvas.width,
        ((90 - point[1]) / 180) * canvas.height,
      ];
    }

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    landmasses.forEach(poly => {
      ctx.beginPath();
      poly.forEach((point, index) => {
        const [x, y] = project(point);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(45, 212, 191, 0.3)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(244, 247, 251, 0.42)';
      ctx.lineWidth = 1.25;
      ctx.stroke();
    });

    const coastAccents = [
      [[-166, 60], [-150, 58], [-136, 54], [-128, 49], [-124, 41], [-118, 34], [-111, 27], [-104, 22], [-97, 19], [-90, 20], [-84, 25], [-81, 30], [-76, 36], [-70, 43], [-62, 47]],
      [[-80, 9], [-78, 0], [-76, -10], [-72, -20], [-73, -31], [-70, -45], [-65, -54]],
      [[-17, 33], [-10, 37], [-1, 36], [8, 36], [18, 34], [29, 31], [32, 23], [43, 12], [52, 5], [44, -8], [40, -24], [31, -33], [19, -35], [10, -26], [5, -13], [-6, 1], [-14, 18], [-17, 29]],
      [[34, 55], [48, 46], [61, 54], [82, 55], [99, 60], [122, 52], [142, 50], [168, 61], [178, 66]],
      [[73, 18], [81, 21], [90, 20], [99, 7], [107, 16], [117, 24], [122, 34], [135, 36], [145, 43], [158, 48]],
      [[113, -12], [120, -24], [133, -32], [145, -39], [154, -28], [142, -18], [128, -12]],
    ];

    ctx.strokeStyle = 'rgba(45, 212, 191, 0.58)';
    ctx.lineWidth = 0.85;
    coastAccents.forEach(line => {
      ctx.beginPath();
      line.forEach((point, index) => {
        const [x, y] = project(point);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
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
