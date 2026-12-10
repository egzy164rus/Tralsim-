/* Осадки: дождь и снег вокруг камеры, целиком на GPU.

   Как это работает:
   - частицы хранятся в кубе со стороной uBox вокруг камеры; в вершинном
     шейдере координаты берутся по модулю (mod), поэтому осадки «бесконечные»
     и всегда в том месте, где игрок, — за камерой ничего не отстаёт;
   - за кадр на CPU делается только несколько uniform-обновлений: время,
     позиция камеры, порывы ветра. Буферы частиц не пересылаются вообще;
   - снег — мягкие круглые точки с покачиванием, падает 0,8–1,8 м/с;
   - дождь — тонкие короткие штрихи (2 px в текстуре), падают 9–14 м/с,
     наклоняются по ветру, у камеры и на краю объёма гаснут;
   - спрайты рисуются процедурно в canvas, внешних файлов нет (важно для PWA).
*/
export function createPrecipitation(THREE, opts = {}) {
  const _sizeTmp = new THREE.Vector2();
  const P = {
    kind: 'none',
    scene: null,
    systems: {},          // кэш: 'rain' | 'snow'
    time: 0,
    wind: { x: 0.9, z: 0.35 },
    opacity: 1,
    attached: false,
  };

  // ---- процедурные спрайты -------------------------------------------------
  function spriteSnow() {
    const S = 64, c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    grad.addColorStop(0.0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.45, 'rgba(255,255,255,0.85)');
    grad.addColorStop(0.78, 'rgba(255,255,255,0.25)');
    grad.addColorStop(1.0, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, S, S);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  function spriteRain() {
    // вертикальный штрих с мягкими концами, толщиной ~2 px на 64 px ширины
    const S = 64, c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d');
    g.clearRect(0, 0, S, S);
    const w = 2.2, x0 = S / 2 - w / 2, y0 = S * 0.18, y1 = S * 0.82;
    const grad = g.createLinearGradient(0, y0, 0, y1);
    grad.addColorStop(0.0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.25, 'rgba(255,255,255,0.55)');
    grad.addColorStop(0.75, 'rgba(255,255,255,0.85)');
    grad.addColorStop(1.0, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(x0, y0, w, y1 - y0);
    // чуть размыть края, чтобы не было «пиксельной палки»
    g.filter = 'blur(0.6px)';
    g.drawImage(c, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.minFilter = THREE.LinearFilter;
    return t;
  }

  // ---- одна система частиц -------------------------------------------------
  function makeSystem(kind) {
    const isRain = kind === 'rain';
    const N = isRain ? 13000 : 11000;
    const box = isRain ? new THREE.Vector3(64, 52, 64) : new THREE.Vector3(78, 60, 78);

    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(N * 3);
    const seed = new Float32Array(N);
    const speed = new Float32Array(N);
    const size = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      pos[i * 3] = Math.random() * box.x;
      pos[i * 3 + 1] = Math.random() * box.y;
      pos[i * 3 + 2] = Math.random() * box.z;
      seed[i] = Math.random();
      speed[i] = isRain ? 9 + Math.random() * 5.5 : 0.8 + Math.random() * 1.0;
      size[i] = isRain ? 0.24 + Math.random() * 0.20 : 0.020 + Math.random() * 0.035;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    geo.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

    const uniforms = {
      uTime: { value: 0 },
      uCam: { value: new THREE.Vector3() },
      uBox: { value: box },
      uWind: { value: new THREE.Vector2() },
      uPx: { value: 500 },                       // пикселей на радиан (высота кадра / 2tg(fov/2))
      uOpacity: { value: 1 },
      uTilt: { value: 0.12 },
      uColor: { value: new THREE.Color(isRain ? '#c7d6e2' : '#ffffff') },
      uSprite: { value: isRain ? spriteRain() : spriteSnow() },
      uMaxPoint: { value: isRain ? 26.0 : 20.0 },
    };

    const mat = new THREE.ShaderMaterial({
      uniforms,
      defines: isRain ? { RAIN: 1 } : { SNOW: 1 },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      vertexShader: `
        uniform float uTime; uniform vec3 uCam; uniform vec3 uBox;
        uniform vec2 uWind; uniform float uPx; uniform float uTilt;
        uniform float uMaxPoint;
        attribute float aSeed; attribute float aSpeed; attribute float aSize;
        varying float vFade;
        void main() {
          vec3 p = position;
          p.y -= uTime * aSpeed;
          float gust = 0.65 + 0.7 * aSeed;
          p.x += uTime * uWind.x * gust;
          p.z += uTime * uWind.y * gust;
          #ifdef SNOW
            p.x += sin(uTime * (0.55 + aSeed * 0.9) + aSeed * 41.0) * 0.85;
            p.z += cos(uTime * (0.45 + aSeed * 0.8) + aSeed * 63.0) * 0.65;
          #endif
          p = mod(p, uBox);                       // бесконечное поле вокруг камеры
          vec3 world = uCam + p - uBox * 0.5;
          vec4 mv = viewMatrix * vec4(world, 1.0);
          gl_Position = projectionMatrix * mv;

          float dist = max(-mv.z, 0.6);
          float px = uPx * aSize / dist;
          gl_PointSize = clamp(px, 1.0, uMaxPoint);

          vec3 rel = (p - uBox * 0.5) / (uBox * 0.5);       // -1…1 по осям
          float edge = 1.0 - smoothstep(0.62, 0.98, max(abs(rel.x), max(abs(rel.z), abs(rel.y * 0.8))));
          float near = smoothstep(0.5, 3.2, dist);           // не липнет к объективу
          vFade = edge * near;
        }
      `,
      fragmentShader: `
        uniform sampler2D uSprite; uniform vec3 uColor;
        uniform float uOpacity; uniform float uTilt;
        varying float vFade;
        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          #ifdef RAIN
            float c = cos(uTilt), s = sin(uTilt);
            uv = vec2(c * uv.x - s * uv.y, s * uv.x + c * uv.y);
          #endif
          uv += 0.5;
          if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;
          vec4 tex = texture2D(uSprite, uv);
          float a = tex.a * uOpacity * vFade;
          if (a < 0.012) discard;
          gl_FragColor = vec4(uColor, a);
        }
      `,
    });

    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.renderOrder = 6;
    pts.visible = false;
    pts.name = 'precip_' + kind;
    return { pts, uniforms, box };
  }

  P.attach = function (scene) {
    if (P.attached) return;
    P.scene = scene;
    P.systems.rain = makeSystem('rain');
    P.systems.snow = makeSystem('snow');
    scene.add(P.systems.rain.pts);
    scene.add(P.systems.snow.pts);
    P.attached = true;
  };

  P.set = function (kind) {
    P.kind = (kind === 'rain' || kind === 'snow') ? kind : 'none';
    for (const k of ['rain', 'snow']) {
      const s = P.systems[k];
      if (!s) continue;
      s.pts.visible = (k === P.kind);
      if (k === P.kind) s.uniforms.uTime.value = P.time;
    }
  };

  /* Обновление: вызывается из кадра. dt — секунды, camera — THREE.Camera,
     renderer — для пересчёта размера точки в пикселях. */
  P.update = function (camera, dt, renderer) {
    if (!P.attached || P.kind === 'none') return;
    P.time += Math.min(dt, 0.1);
    const s = P.systems[P.kind];
    const u = s.uniforms;

    u.uTime.value = P.time;
    u.uCam.value.copy(camera.position);

    // порывы ветра: медленно гуляют, дождь от них наклоняется
    const t = P.time;
    P.wind.x = 0.9 + Math.sin(t * 0.21) * 0.7 + Math.sin(t * 0.07 + 1.3) * 0.35;
    P.wind.z = 0.35 + Math.cos(t * 0.17) * 0.45;
    u.uWind.value.set(P.wind.x, P.wind.z);
    u.uTilt.value = Math.atan2(P.wind.x, P.kind === 'rain' ? 11.5 : 1.3) * 0.9;

    // размер точки в пикселях: высота кадра / (2·tg(fov/2)) с учётом pixelRatio
    if (renderer) {
      const size = renderer.getSize(_sizeTmp);
      const pr = renderer.getPixelRatio ? renderer.getPixelRatio() : 1;
      const fov = (camera.fov || 55) * Math.PI / 180;
      u.uPx.value = (size.y * pr) / (2 * Math.tan(fov / 2));
    }

    // с большой высоты осадки-«кубик» выглядели бы странно — плавно гасим
    const h = camera.position.y;
    const highFade = 1 - Math.min(1, Math.max(0, (h - 120) / 140));
    u.uOpacity.value = (P.kind === 'rain' ? 0.60 : 0.95) * P.opacity * highFade;
  };

  P.dispose = function () {
    for (const k of ['rain', 'snow']) {
      const s = P.systems[k];
      if (!s) continue;
      if (P.scene) P.scene.remove(s.pts);
      s.pts.geometry.dispose();
      s.pts.material.dispose();
      if (s.uniforms.uSprite.value) s.uniforms.uSprite.value.dispose();
    }
    P.systems = {};
    P.attached = false;
  };

  return P;
}
