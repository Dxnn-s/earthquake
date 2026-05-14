(function () {
  const canvas = document.getElementById('seismicShader');
  if (!canvas || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const gl = canvas.getContext('webgl', {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
  });
  if (!gl) return;

  const vertexSource = `
    attribute vec2 a_position;
    void main() {
      gl_Position = vec4(a_position, 0.0, 1.0);
    }
  `;

  const fragmentSource = `
    precision highp float;

    uniform vec2 u_resolution;
    uniform vec2 u_pointer;
    uniform float u_time;
    uniform float u_light;

    float hash(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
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
      mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
      for (int i = 0; i < 5; i++) {
        v += a * noise(p);
        p = rot * p * 2.05 + 9.7;
        a *= 0.5;
      }
      return v;
    }

    float line(float value, float width) {
      float d = abs(fract(value) - 0.5);
      return smoothstep(width, 0.0, d);
    }

    void main() {
      vec2 uv = gl_FragCoord.xy / u_resolution.xy;
      vec2 p = uv * 2.0 - 1.0;
      p.x *= u_resolution.x / u_resolution.y;

      vec2 pointer = (u_pointer / u_resolution.xy) * 2.0 - 1.0;
      pointer.x *= u_resolution.x / u_resolution.y;

      float t = u_time * 0.026;
      vec2 flow = vec2(
        fbm(p * 1.7 + vec2(t * 0.9, -t * 0.35)),
        fbm(p * 1.7 + vec2(-t * 0.28, t * 0.72) + 4.2)
      );
      vec2 warped = p + (flow - 0.5) * 0.42;

      float terrain = fbm(warped * 2.05 + vec2(t, -t * 0.65));
      terrain += 0.36 * fbm(warped * 5.2 - vec2(t * 1.6, t * 0.35));

      float contours = line(terrain * 8.0 + t * 1.7, 0.035);
      float fineContours = line(terrain * 17.0 - t * 2.1, 0.018) * 0.48;

      vec2 epicenter = vec2(-0.32, 0.18);
      float rippleDist = distance(warped, epicenter);
      float ripple = sin((rippleDist - t * 0.92) * 34.0);
      ripple = smoothstep(0.96, 1.0, ripple) * smoothstep(1.2, 0.0, rippleDist);

      float pointerPulse = smoothstep(0.42, 0.0, distance(warped, pointer)) * 0.42;
      float energy = clamp(contours * 0.58 + fineContours + ripple * 0.85 + pointerPulse, 0.0, 1.0);

      vec3 darkA = mix(vec3(0.035, 0.055, 0.075), vec3(0.82, 0.93, 0.94), u_light);
      vec3 darkB = mix(vec3(0.02, 0.025, 0.03), vec3(0.98, 0.99, 0.97), u_light);
      vec3 teal = mix(vec3(0.06, 0.78, 0.68), vec3(0.0, 0.46, 0.42), u_light);
      vec3 amber = mix(vec3(0.96, 0.52, 0.08), vec3(0.86, 0.34, 0.04), u_light);
      vec3 ink = mix(vec3(0.0), vec3(0.08, 0.16, 0.2), u_light);

      float vignette = smoothstep(1.35, 0.24, length(p));
      float glow = smoothstep(0.18, 0.86, terrain);
      float lightEnergy = mix(1.0, 0.5, u_light);
      float lightRipple = mix(1.0, 0.18, u_light);
      vec3 color = mix(darkB, darkA, vignette);
      color += teal * energy * (0.46 + glow * 0.32) * lightEnergy;
      color += amber * ripple * 0.42 * lightRipple;
      color += teal * pointerPulse * 0.38 * lightEnergy;
      color -= ink * fineContours * 0.05;

      float alpha = mix(0.52, 0.28, u_light);
      alpha *= smoothstep(1.55, 0.2, length(p));
      gl_FragColor = vec4(color, alpha);
    }
  `;

  function createShader(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('Seismic shader compile failed:', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  const vertex = createShader(gl.VERTEX_SHADER, vertexSource);
  const fragment = createShader(gl.FRAGMENT_SHADER, fragmentSource);
  if (!vertex || !fragment) return;

  const program = gl.createProgram();
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('Seismic shader link failed:', gl.getProgramInfoLog(program));
    return;
  }

  const positionBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
    -1, -1,
    1, -1,
    -1, 1,
    -1, 1,
    1, -1,
    1, 1,
  ]), gl.STATIC_DRAW);

  const positionLoc = gl.getAttribLocation(program, 'a_position');
  const resolutionLoc = gl.getUniformLocation(program, 'u_resolution');
  const pointerLoc = gl.getUniformLocation(program, 'u_pointer');
  const timeLoc = gl.getUniformLocation(program, 'u_time');
  const lightLoc = gl.getUniformLocation(program, 'u_light');

  let width = 0;
  let height = 0;
  let pointerX = window.innerWidth * 0.66;
  let pointerY = window.innerHeight * 0.32;
  let frameId = null;
  const started = performance.now();

  function isLightTheme() {
    return document.documentElement.getAttribute('data-theme') === 'light';
  }

  function resize() {
    const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
    width = Math.max(1, Math.floor(window.innerWidth * ratio));
    height = Math.max(1, Math.floor(window.innerHeight * ratio));
    canvas.width = width;
    canvas.height = height;
    canvas.style.width = '100vw';
    canvas.style.height = '100vh';
    gl.viewport(0, 0, width, height);
  }

  function render(now) {
    frameId = null;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.enableVertexAttribArray(positionLoc);
    gl.vertexAttribPointer(positionLoc, 2, gl.FLOAT, false, 0, 0);
    gl.uniform2f(resolutionLoc, width, height);
    gl.uniform2f(pointerLoc, pointerX, height - pointerY);
    gl.uniform1f(timeLoc, (now - started) / 1000);
    gl.uniform1f(lightLoc, isLightTheme() ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    if (!document.hidden) frameId = requestAnimationFrame(render);
  }

  function start() {
    if (!frameId) frameId = requestAnimationFrame(render);
  }

  window.addEventListener('resize', () => {
    resize();
    start();
  }, { passive: true });
  window.addEventListener('pointermove', (event) => {
    pointerX += (event.clientX - pointerX) * 0.12;
    pointerY += (event.clientY - pointerY) * 0.12;
  }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && frameId) {
      cancelAnimationFrame(frameId);
      frameId = null;
    } else {
      start();
    }
  });

  resize();
  start();
})();
