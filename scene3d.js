import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';
import { createDrive } from './drive.js';
import { weldCorridors } from './wires.js';
import { createPrecipitation } from './precip.js';
import { createAudio } from './audio.js';
import { loadTerrain, displaceGeometry, applyTerrainToScene } from './terrain.js';
import { createRouteSession, routesInArea, routeLabel } from './route.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';
import { createDrivePad, steerWheelAngle } from './controls.js';
import { headingToYaw, createRig, modelMeta, bodyBox } from './vehicle.js';
import { loadCareer, saveCareer, createTrip, applyResult, careerLine, rankFor, isModelUnlocked, MODEL_UNLOCKS } from './career.js';
import { createSpeech, createAnnouncer } from './announcer.js';
import { createAiTrolley } from './ai_trolley.js';
import { quadrantsForRoute, coveredPart, routeBBox } from './quadrants.js';
import { polePlacement } from './poles.js';
import { planStart } from './start.js';
import { createSchedule, scheduleDelta, punctualityStatus, STATUS_TEXT, formatDelta, formatClock, nextDepartures } from './schedule.js';
import { boardLines, makeBoardTexture } from './stopsign.js';
import { createWinterService, winterSummary, ICE_GRIP, TRUCK_SPEED } from './winter.js';

/* ================================================================ база */
const $ = id => document.getElementById(id);
const D2R = Math.PI / 180;
const setProgress = (p, msg) => {
  $('lbar').style.width = (p * 100).toFixed(0) + '%';
  if (msg) $('lmsg').textContent = msg;
};

const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

const QS = new URLSearchParams(location.search);
const USE_LOG_DEPTH = QS.has('log');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({
    antialias: true, powerPreference: 'high-performance', logarithmicDepthBuffer: USE_LOG_DEPTH,
  });
} catch (e1) {
  try { renderer = new THREE.WebGLRenderer({ antialias: false }); }
  catch (e2) { location.replace(location.pathname + '?engine=2d'); throw e2; }
}
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
$('app').appendChild(renderer.domElement);

const MAX_ANISO = Math.min(8, renderer.capabilities.getMaxAnisotropy());
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(new THREE.Color('#dbe4ea'), 4200, 16000);
const camera = new THREE.PerspectiveCamera(52, innerWidth / innerHeight, 3.0, 20000);


/* облачная карта для неба (генерируется один раз на canvas) */
const CLOUD_TEX = (function makeClouds() {
  const W = 1024, H = 512;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const img = g.createImageData(W, H);
  const hash = (x, y) => {
    let n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return n - Math.floor(n);
  };
  const noise = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi), b = hash(xi + 1, yi), d = hash(xi, yi + 1), e = hash(xi + 1, yi + 1);
    return (a * (1 - u) + b * u) * (1 - v) + (d * (1 - u) + e * u) * v;
  };
  const fbm = (x, y) => {
    let v = 0, a = 0.5, fx = x, fy = y;
    for (let i = 0; i < 5; i++) { v += a * noise(fx, fy); fx *= 2.07; fy *= 2.07; a *= 0.5; }
    return v;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const nx = x / W * 9, ny = y / H * 4.5;
      let d = fbm(nx, ny);
      d = Math.max(0, (d - 0.46) / 0.34);
      d = Math.min(1, d * d * 1.5);
      const i = (y * W + x) * 4;
      img.data[i] = 255 * (0.75 + 0.25 * d);
      img.data[i + 1] = 255 * (0.78 + 0.22 * d);
      img.data[i + 2] = 255 * (0.82 + 0.18 * d);
      img.data[i + 3] = 255 * d;
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();

const skyDome = new THREE.Mesh(
  new THREE.SphereGeometry(1, 24, 14),
  new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: {
      top: { value: new THREE.Color('#7fb0d8') }, bot: { value: new THREE.Color('#e9f1f6') },
      cl: { value: 0.5 }, ccol: { value: new THREE.Color('#ffffff') },
      cmap: { value: CLOUD_TEX },
    },
    vertexShader: 'varying float h; varying vec2 vuv; void main(){ vec4 wp = modelMatrix*vec4(position,1.0); vuv = uv; h = normalize(wp.xyz).y; gl_Position = projectionMatrix*viewMatrix*wp; }',
    fragmentShader: [
      'uniform vec3 top; uniform vec3 bot; uniform vec3 ccol; uniform float cl; uniform sampler2D cmap;',
      'varying float h; varying vec2 vuv;',
      'void main(){',
      '  float t = clamp(h * 1.6 + 0.25, 0.0, 1.0);',
      '  vec3 c = mix(bot, top, t);',
      '  vec4 cm = texture2D(cmap, vec2(vuv.x * 2.0, vuv.y * 1.4 - 0.1));',
      '  float dens = cm.a * smoothstep(-0.02, 0.16, h) * cl;',
      '  c = mix(c, ccol * (0.78 + 0.22 * cm.r), dens);',
      '  gl_FragColor = vec4(c, 1.0);',
      '}',
    ].join('\n'),
  })
);
const STARS = (function makeStars() {
  const N = 1400;
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const u = Math.random() * 2 - 1;
    const phi = Math.random() * Math.PI * 2;
    const r = Math.sqrt(1 - u * u);
    pos[i * 3] = Math.cos(phi) * r * 19000;
    pos[i * 3 + 1] = Math.abs(u) * 19000;
    pos[i * 3 + 2] = Math.sin(phi) * r * 19000;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const m = new THREE.PointsMaterial({ color: 0xdfe8ff, size: 9, sizeAttenuation: true, transparent: true, opacity: 0, depthWrite: false });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  scene.add(p);
  return p;
})();
skyDome.scale.setScalar(20000);
skyDome.frustumCulled = false;
scene.add(skyDome);

const hemi = new THREE.HemisphereLight(0xe4f0ff, 0x8a8b80, 0.40);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff6e8, 4.0);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.35;
scene.add(sun);
const moon = new THREE.DirectionalLight(0x9db4e0, 0.0);
moon.position.set(600, 900, -500);
scene.add(moon);
const ambient = new THREE.AmbientLight(0xffffff, 0.10);
scene.add(ambient);

/* мягкое окружение для PBR-отражений */
(function makeEnv() {
  const c = document.createElement('canvas');
  c.width = 32; c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, 128);
  grd.addColorStop(0, '#9dc2e0'); grd.addColorStop(0.55, '#dfeaf2');
  grd.addColorStop(0.62, '#b9b7ab'); grd.addColorStop(1, '#6d6a5e');
  g.fillStyle = grd; g.fillRect(0, 0, 32, 128);
  const t = new THREE.CanvasTexture(c);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.colorSpace = THREE.SRGBColorSpace;
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromEquirectangular(t).texture;
  pmrem.dispose(); t.dispose();
})();

/* ================================================================ текстуры */
const TEX = {};
const TEX_SRGB = {
  facade_panel_grey: 1, facade_panel_beige: 1, facade_panel_white: 1, facade_panel_blue: 1,
  facade_panel_terra: 1, facade_panel_small: 1, facade_brick_silicate: 1, facade_brick_red: 1,
  facade_brick_yellow: 1, facade_plaster: 1, facade_loggia: 1, facade_industrial: 1,
  facade_modern_glass: 1, facade_shopfront: 1, facade_house: 1,
  roof_flat: 1, roof_metal: 1, asphalt: 1, concrete: 1, grass: 1, dirt: 1,
  paving: 1, curb: 1, tree: 1, tree2: 1,
  grass_winter: 1, asphalt_winter: 1, paving_winter: 1, roof_winter: 1, snow: 1,
  facade_panel_grey_em: 1, facade_panel_beige_em: 1, facade_panel_white_em: 1,
  facade_panel_blue_em: 1, facade_panel_terra_em: 1, facade_panel_small_em: 1,
  facade_brick_silicate_em: 1, facade_brick_red_em: 1, facade_brick_yellow_em: 1,
  facade_plaster_em: 1, facade_loggia_em: 1, facade_industrial_em: 1,
  facade_house_em: 1, facade_shopfront_em: 1, facade_modern_glass_em: 1,
  water_normal: 0, asphalt_n: 0, paving_n: 0, curb_n: 0, concrete_n: 0,
  grass_n: 0, dirt_n: 0, roof_flat_n: 0, roof_metal_n: 0,
};
const REPEAT = { facade: 1 / 3, flat: 1 / 8, water: 1 / 24 };

async function loadTextures() {
  const loader = new THREE.TextureLoader();
  await Promise.all(Object.keys(TEX_SRGB).map(k => new Promise(res => {
    loader.load('./tex/' + k + '.png', t => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      if (TEX_SRGB[k]) t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = MAX_ANISO;
      if (k.startsWith('facade')) t.repeat.set(REPEAT.facade, REPEAT.facade);
      else if (k === 'water_normal') t.repeat.set(REPEAT.water, REPEAT.water);
      else if (k === 'curb' || k === 'curb_n') t.repeat.set(1 / 2, 1 / 2);
      else if (k.startsWith('tree')) { t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; }
      else t.repeat.set(REPEAT.flat, REPEAT.flat);
      TEX[k] = t;
      res();
    }, undefined, () => res());
  })));
}

/* ================================================================ палитры */
const LAND_COL = {
  residential: '#c4c8ae', industrial: '#c8c4c0', commercial: '#cdc9bf', railway: '#cbc5c0',
  construction: '#d5cec2', quarry: '#c1bab1', farmland: '#d2d6b4', public: '#e0dace',
  grass: '#bcc4a4', parking: '#c3c0b9', water: '#5d93b3',
};
const GREEN_COL = {
  forest: '#c2cbb2', park: '#cdd6b9', grass: '#d3dcc0', scrub: '#c8d2b5',
  pitch: '#c6d3ad', playground: '#dde3cd', cemetery: '#c4cdae', allotments: '#d5ddc0',
  sand: '#e6ddbf',
};
const FACADE_ALL = ['facade_panel_grey', 'facade_panel_beige', 'facade_panel_white',
  'facade_panel_blue', 'facade_panel_terra', 'facade_panel_small', 'facade_brick_silicate',
  'facade_brick_red', 'facade_brick_yellow', 'facade_plaster', 'facade_loggia',
  'facade_industrial', 'facade_modern_glass', 'facade_house'];

/* типизация дома: этажность + назначение → набор фасадов */
function facadeSetFor(b) {
  const lv = Math.max(1, Math.round((b.h - 0.8) / 3));
  const k = b.k;
  if (k === 'industrial' || k === 'utility') return ['facade_industrial', 'facade_brick_red'];
  if (k === 'house') return lv <= 1 ? ['facade_house', 'facade_brick_silicate']
                                    : ['facade_brick_red', 'facade_brick_silicate', 'facade_house'];
  if (k === 'commercial') return lv >= 12 ? ['facade_modern_glass', 'facade_plaster']
                                          : ['facade_plaster', 'facade_panel_white', 'facade_loggia'];
  if (lv >= 17) return ['facade_modern_glass', 'facade_plaster'];
  if (lv >= 10) return ['facade_panel_beige', 'facade_panel_terra', 'facade_plaster', 'facade_panel_blue'];
  if (lv >= 6) return ['facade_panel_grey', 'facade_panel_beige', 'facade_panel_small', 'facade_panel_white'];
  return ['facade_brick_silicate', 'facade_brick_yellow', 'facade_brick_red', 'facade_panel_small'];
}

function hash2(x, y) {
  const h = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return h - Math.floor(h);
}

const M = {
  ground: new THREE.MeshLambertMaterial({ color: '#b9bfa8' }),
  water: new THREE.MeshStandardMaterial({
    color: '#4d7f9c', roughness: 0.12, metalness: 0.02,
    normalMap: null, normalScale: new THREE.Vector2(0.45, 0.45),
  }),
  wline: new THREE.MeshStandardMaterial({ color: '#6fa2bd', roughness: 0.25 }),
  rail: new THREE.MeshStandardMaterial({ color: '#6f6d68', roughness: 0.8, metalness: 0.3 }),
  curb: new THREE.MeshLambertMaterial({ color: '#c7c3ba' }),
  marks: new THREE.MeshBasicMaterial({ color: '#e9e7e0', polygonOffset: true, polygonOffsetFactor: -7, polygonOffsetUnits: -14 }),
  wire: new THREE.LineBasicMaterial({ color: '#2a2f34', transparent: true, opacity: 0.75 }),
  pole: new THREE.MeshStandardMaterial({ color: '#4d5257', roughness: 0.7, metalness: 0.4 }),
  car: null,
};

/* ================================================================ геометрия */
const Y = { landuse: 0.12, green: 0.30, water: 0.46, walk: 0.62, road: 0.78, curb: 0.86,
            marks: 0.82, base: 0.86 };
/* порядок наложения плоских слоёв — polygonOffset, чтобы не мерцало */
const OFF = { landuse: -1, green: -2, water: -3, walk: -4, road: -5, marks: -7, curb: -6 };

function shapeFrom(ring, holes) {
  const s = new THREE.Shape(ring.map(p => new THREE.Vector2(p[0], p[1])));
  if (holes) for (const h of holes) {
    if (h.length >= 4) s.holes.push(new THREE.Path(h.map(p => new THREE.Vector2(p[0], p[1]))));
  }
  return s;
}

function flatGeo(items, y, holes = true) {
  const geos = [];
  for (const it of items) {
    const ring = it.p || (it.poly && it.poly.p);
    if (!ring || ring.length < 4) continue;
    let g;
    try {
      g = new THREE.ShapeGeometry(shapeFrom(ring, holes ? (it.holes || (it.poly && it.poly.holes)) : null));
    } catch (e) { continue; }
    g.rotateX(-Math.PI / 2);
    g.translate(0, y, 0);
    // лёгкий разброс оттенка по полигону, чтобы плоскость не была «плиткой»
    const p0 = ring[0] || [0, 0];
    const t1 = hash2(p0[0] * 0.21, p0[1] * 0.17);
    const t2 = hash2(p0[1] * 0.13, p0[0] * 0.31);
    const k = 0.86 + 0.20 * t1;
    const ca = new Float32Array(g.attributes.position.count * 3);
    for (let i = 0; i < ca.length; i += 3) {
      ca[i] = k * (0.97 + 0.06 * t2);
      ca[i + 1] = k;
      ca[i + 2] = k * (0.95 + 0.09 * t1);
    }
    g.setAttribute('color', new THREE.BufferAttribute(ca, 3));
    geos.push(g);
  }
  return geos.length ? mergeGeometries(geos, false) : null;
}

function ribbonGeo(pts, halfW) {
  const n = pts.length;
  if (n < 2) return null;
  const left = [], right = [], acc = [0];
  for (let i = 0; i < n; i++) {
    let ax = 0, ay = 0, bx = 0, by = 0, h1 = false, h2 = false;
    if (i > 0) {
      const dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1];
      const l = Math.hypot(dx, dy) || 1; ax = -dy / l; ay = dx / l; h1 = true;
      acc.push(acc[i - 1] + l);
    }
    if (i < n - 1) {
      const dx = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1];
      const l = Math.hypot(dx, dy) || 1; bx = -dy / l; by = dx / l; h2 = true;
    }
    let nx, ny, sc = 1;
    if (h1 && h2) {
      nx = ax + bx; ny = ay + by;
      const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
      sc = 1 / Math.max(0.55, Math.abs(nx * ax + ny * ay) || 1);
    } else if (h1) { nx = ax; ny = ay; } else { nx = bx; ny = by; }
    const w = halfW * Math.min(sc, 1.9);
    left.push([pts[i][0] + nx * w, pts[i][1] + ny * w]);
    right.push([pts[i][0] - nx * w, pts[i][1] - ny * w]);
  }
  const pos = [], uv = [], idx = [];
  for (let i = 0; i < n; i++) {
    pos.push(left[i][0], left[i][1], 0, right[i][0], right[i][1], 0);
    uv.push(acc[i], halfW, acc[i], -halfW);
  }
  for (let i = 0; i < n - 1; i++) {
    const a = i * 2, b = i * 2 + 1, c = a + 2, d = b + 2;
    idx.push(a, b, d, a, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.rotateX(-Math.PI / 2);      // плоскость XY -> XZ (карта)
  g.computeVertexNormals();
  return g;
}

function offsetPts(pts, d) {
  const n = pts.length, out = [];
  for (let i = 0; i < n; i++) {
    let ax = 0, ay = 0, bx = 0, by = 0, h1 = false, h2 = false;
    if (i > 0) {
      const dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1];
      const l = Math.hypot(dx, dy) || 1; ax = -dy / l; ay = dx / l; h1 = true;
    }
    if (i < n - 1) {
      const dx = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1];
      const l = Math.hypot(dx, dy) || 1; bx = -dy / l; by = dx / l; h2 = true;
    }
    let nx, ny, sc = 1;
    if (h1 && h2) {
      nx = ax + bx; ny = ay + by;
      const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
      sc = Math.min(1 / Math.max(0.55, Math.abs(nx * ax + ny * ay) || 1), 1.9);
    } else if (h1) { nx = ax; ny = ay; } else { nx = bx; ny = by; }
    out.push([pts[i][0] + nx * d * sc, pts[i][1] + ny * d * sc]);
  }
  return out;
}

/** Стены: только вертикальные грани, UV в метрах. */
function wallsFromExtrude(geo, baseY, yMin = 0) {
  const p = geo.attributes.position;
  const keep = [];
  const v0 = new THREE.Vector3(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3();
  for (let t = 0; t < p.count; t += 3) {
    v0.fromBufferAttribute(p, t); v1.fromBufferAttribute(p, t + 1); v2.fromBufferAttribute(p, t + 2);
    e1.subVectors(v1, v0); e2.subVectors(v2, v0);
    n.crossVectors(e1, e2).normalize();
    if (Math.abs(n.y) > 0.7) continue;
    const ymax = Math.max(v0.y, v1.y, v2.y) - baseY;
    if (ymax <= yMin + 0.05) continue;
    keep.push([t, n.x, n.z]);
  }
  if (!keep.length) return null;
  const pos = new Float32Array(keep.length * 9);
  const nrm = new Float32Array(keep.length * 9);
  const uv = new Float32Array(keep.length * 6);
  const col = new Float32Array(keep.length * 9);
  keep.forEach(([t, nx, nz], k) => {
    const tl = Math.hypot(nx, nz) || 1;
    const tx = -nz / tl, tz = nx / tl;
    const hh = hash2(p.getX(t) * 0.075, p.getZ(t) * 0.061);
    const tintK = 0.90 + 0.20 * hh;
    const tintR = 0.99 + 0.05 * hash2(p.getZ(t) * 0.03, p.getX(t) * 0.02);
    const tintB = 0.98 + 0.05 * hash2(p.getX(t) * 0.04, p.getZ(t) * 0.05);
    for (let j = 0; j < 3; j++) {
      const x = p.getX(t + j), y = p.getY(t + j), z = p.getZ(t + j);
      const o3 = (k * 3 + j) * 3, o2 = (k * 3 + j) * 2;
      pos[o3] = x; pos[o3 + 1] = y; pos[o3 + 2] = z;
      nrm[o3] = nx / tl; nrm[o3 + 1] = 0; nrm[o3 + 2] = nz / tl;
      uv[o2] = x * tx + z * tz;
      uv[o2 + 1] = y - baseY - yMin;
      const ao = (0.78 + 0.22 * Math.min(1, (y - baseY) / 9)) * tintK;
      col[o3] = ao * tintR; col[o3 + 1] = ao; col[o3 + 2] = ao * tintB;
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

function roofFromShape(shape, y, uvScale = 8) {
  let g;
  try { g = new THREE.ShapeGeometry(shape).toNonIndexed(); } catch (e) { return null; }
  g.rotateX(-Math.PI / 2);
  g.translate(0, y, 0);
  const p = g.attributes.position;
  const uv = new Float32Array(p.count * 2);
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i += 3) {
    const cx = (p.getX(i) + p.getX(i + 1) + p.getX(i + 2)) / 3;
    const cz = (p.getZ(i) + p.getZ(i + 1) + p.getZ(i + 2)) / 3;
    const h1 = hash2(cx * 0.13, cz * 0.17);
    const h2 = hash2(cz * 0.31, cx * 0.07);
    const base = 0.72 + 0.30 * h1;
    const rust = h2 > 0.88 ? 0.18 : 0.0;
    for (let j = 0; j < 3; j++) {
      const k = i + j;
      uv[k * 2] = p.getX(k) / uvScale;
      uv[k * 2 + 1] = -p.getZ(k) / uvScale;
      col[k * 3] = base * (1 - rust * 0.2);
      col[k * 3 + 1] = base * (1 - rust * 0.45);
      col[k * 3 + 2] = base * (1 - rust * 0.8);
    }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.deleteAttribute('normal');
  g.computeVertexNormals();
  return g;
}

/* ================================================================ состояние */
const groups = {};
let meta = null, mapData = null;
const state = {
  deleted: new Set(),
  tex: new Map(),        // idx -> имя фасада
  userRoads: [],         // {pts, lanes}
  tool: 'select',
  selected: null,
  lanes: 2,
  poles: [],             // [x, y] — ручные опоры контактной сети
  wires: [],             // [i, j] — пролёты между опорами
  pendingPole: null,
};
const chunks = new Map();       // key -> {idx:[], meshes:[]}
const CHUNK = 640;
const chunkKey = (x, z) => Math.floor(x / CHUNK) + '|' + Math.floor(z / CHUNK);

function facadeNameFor(b, i) {
  if (state.tex.has(i)) return state.tex.get(i);
  const set = facadeSetFor(b);
  return set[Math.floor(hash2(b.p[0][0], b.p[0][1]) * set.length) % set.length];
}

/** Собирает один чанк зданий (вызывается и при правках). */
function buildChunk(key, group) {
  const old = chunks.get(key);
  if (old) {
    for (const m of old.meshes) { group.remove(m); m.geometry.dispose(); }
  }
  const entry = old || { idx: [], meshes: [] };
  entry.meshes = [];
  const buckets = {};    // matKey -> {walls:[], roofs:[], kind}
  const baseY = Y.base;

  for (const i of entry.idx) {
    if (state.deleted.has(i)) continue;
    const b = mapData.buildings[i];
    if (!b) continue;
    const ring = b.p;
    if (!ring || ring.length < 4) continue;
    const h = Math.max(2, b.h);
    const facade = facadeNameFor(b, i);
    const lv = Math.max(1, Math.round((h - 0.8) / 3));
    const hasGround = h >= 9 && lv >= 3 && (b.k === 'residential' || b.k === 'commercial' || b.k === 'public');
    const gh = hasGround ? 3.9 : 0;

    let shape;
    try { shape = shapeFrom(ring, b.holes); } catch (e) { continue; }

    // основной объём
    try {
      const ex = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false, steps: 1 });
      ex.rotateX(-Math.PI / 2);
      ex.translate(0, baseY, 0);
      const w = wallsFromExtrude(ex, baseY, gh);
      if (w) {
        const kk = 'w|' + facade;
        (buckets[kk] = buckets[kk] || { walls: [], roofs: [], kind: b.k, facade }).walls.push(w);
      }
      ex.dispose();
    } catch (e) { }

    // первый этаж (витрины / цоколь)
    if (hasGround) {
      try {
        const ex2 = new THREE.ExtrudeGeometry(shape, { depth: gh, bevelEnabled: false, steps: 1 });
        ex2.rotateX(-Math.PI / 2);
        ex2.translate(0, baseY, 0);
        const w2 = wallsFromExtrude(ex2, baseY, 0);
        if (w2) {
          const kk = 'w|facade_shopfront';
          (buckets[kk] = buckets[kk] || { walls: [], roofs: [], kind: b.k, facade: 'facade_shopfront' }).walls.push(w2);
        }
        ex2.dispose();
      } catch (e) { }
    }

    // крыша
    const r = roofFromShape(shape, baseY + h);
    if (r) {
      const kk = 'r|' + b.k;
      (buckets[kk] = buckets[kk] || { walls: [], roofs: [], kind: b.k, facade }).roofs.push(r);
    }
  }

  for (const [kk, bucket] of Object.entries(buckets)) {
    if (bucket.walls.length) {
      const g = mergeGeometries(bucket.walls, false);
      const m = new THREE.Mesh(g, matFor(bucket.facade));
      m.castShadow = true; m.receiveShadow = true;
      m.userData.chunk = key;
      group.add(m); entry.meshes.push(m);
    }
    if (bucket.roofs.length) {
      const g = mergeGeometries(bucket.roofs, false);
      const m = new THREE.Mesh(g, roofMatFor(bucket.kind));
      m.castShadow = true; m.receiveShadow = true;
      m.userData.chunk = key;
      group.add(m); entry.meshes.push(m);
    }
  }
  chunks.set(key, entry);
}

/* ================================================================ материалы (кэш) */
const _matCache = new Map();
const nightMats = [];          // материалы с эмиссией (окна, фары)
function matFor(facade) {
  if (_matCache.has(facade)) return _matCache.get(facade);
  const em = TEX[facade + '_em'] || null;
  const m = new THREE.MeshStandardMaterial({
    map: TEX[facade] || TEX.facade_panel_grey || null,
    vertexColors: true, roughness: 0.84, metalness: 0.0, envMapIntensity: 0.32,
    polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: -1,
  });
  if (em) {
    m.emissiveMap = em;
    m.emissive = new THREE.Color('#ffe0b8');
    m.emissiveIntensity = 0;
    nightMats.push(m);
  }
  _matCache.set(facade, m);
  return m;
}
const _roofCache = new Map();
const roofMats = [];
function roofMatFor(kind) {
  if (_roofCache.has(kind)) return _roofCache.get(kind);
  const metal = kind === 'industrial' || kind === 'utility';
  const tex = metal ? (TEX.roof_metal || TEX.roof_flat) : TEX.roof_flat;
  const m = new THREE.MeshStandardMaterial({
    map: tex || null, vertexColors: true, roughness: 0.96, metalness: metal ? 0.35 : 0.0,
    normalMap: (metal ? TEX.roof_metal_n : TEX.roof_flat_n) || null,
    normalScale: new THREE.Vector2(0.7, 0.7),
  });
  m.userData.kind = kind;
  roofMats.push(m);
  _roofCache.set(kind, m);
  return m;
}
const _flatCache = new Map();
const flatMats = [];
function flatMat(tex, color, opts = {}) {
  const factor = opts.factor;
  const nmap = opts.nmap;
  const nscale = opts.nscale;
  const rest = Object.assign({}, opts);
  delete rest.factor; delete rest.nmap; delete rest.nscale;
  const key = tex + '|' + color + '|' + JSON.stringify(rest) + '|' + factor +
    '|' + nmap + '|' + nscale;
  if (_flatCache.has(key)) return _flatCache.get(key);
  const m = new THREE.MeshStandardMaterial(Object.assign({
    map: TEX[tex] || null, color: color || '#ffffff', roughness: 0.95, metalness: 0.0,
    envMapIntensity: 0.30,
    polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: 0,
  }, rest));
  if (factor !== undefined) {
    m.polygonOffsetFactor = factor;
    m.polygonOffsetUnits = factor * 2;
  }
  if (nmap && TEX[nmap]) {
    m.normalMap = TEX[nmap];
    m.normalScale = new THREE.Vector2(nscale || 0.8, nscale || 0.8);
  }
  m.userData.tex = tex;
  m.userData.nmap = nmap;
  flatMats.push(m);
  _flatCache.set(key, m);
  return m;
}

/* ================================================================ слои */
const G = {};
const wirePoles = [];      // [x, y, ux, uy, сторона, ширина дороги]
function group(name, parent = scene) {
  const g = new THREE.Group();
  g.name = name;
  parent.add(g);
  G[name] = g;
  return g;
}

function addFlat(g, items, y, mat, holes = true) {
  const geo = flatGeo(items, y, holes);
  if (!geo) return null;
  const m = new THREE.Mesh(geo, mat);
  m.receiveShadow = true;
  g.add(m);
  return m;
}

function buildGround() {
  const g = group('ground');
  let gt = null;
  if (TEX.grass) {
    gt = TEX.grass.clone();
    gt.wrapS = gt.wrapT = THREE.RepeatWrapping;
    gt.repeat.set(30000 / 26, 30000 / 26);
    gt.anisotropy = MAX_ANISO;
    gt.needsUpdate = true;
  }
  const gm = new THREE.MeshStandardMaterial({
    map: gt, color: '#bcc0a8', roughness: 1.0, metalness: 0.0, envMapIntensity: 0.25,
  });
  gm.userData.tex = 'grass';
  gm.userData.groundBase = gt;
  flatMats.push(gm);

  /* Земля: внутренняя плита ровно по сетке высот + кольцо дальнего плана вокруг неё.
   *
   * История ошибок. Сначала плита на 30 км с шагом 125 м — её треугольники уходили
   * выше дорог на 1–7 м, «трава прорастала» на асфальте. Потом сделали плиту с шагом
   * 30 м, но она стояла со сдвигом фазы относительно сетки высот и грубым
   * билинейным сглаживанием: в складках рельефа она снова оказывалась выше дорог
   * (замер на старте маршрута №14: асфальт −12,86 м, трава −11,67 м — троллейбус
   * стоял «в траве», асфальта не было видно). И вдобавок вторая плита 40×40 км
   * с шагом 555 м лежала прямо под городом и в холмах поднималась выше асфальта
   * на десятки метров.
   *
   * Теперь: узлы плиты совпадают с узлами сетки высот один в один, поверхность
   * считается той же кусочно-плоской функцией, что и все остальные слои
   * (terrain.js → height), поэтому трава всегда ровно на 0,78 м ниже асфальта.
   * Дальний план — только кольцо за краем данных: под городом его больше нет.
   */
  const put = (w, h, sx, sy, cx, cy, drop) => {
    const geo = new THREE.PlaneGeometry(w, h, sx, sy);
    geo.rotateX(-Math.PI / 2);
    geo.translate(cx, 0, cy);
    const m = new THREE.Mesh(geo, gm);
    m.position.y = drop;
    m.receiveShadow = true;
    g.add(m);
    return m;
  };

  const far = 40000;
  if (TERR && TERR.ready) {
    // границы данных высот в мировых координатах: узлы плиты = узлы сетки высот
    const x0 = TERR.origin[0], y0 = TERR.origin[1];
    const x1 = x0 + (TERR.nx - 1) * TERR.step, y1 = y0 + (TERR.ny - 1) * TERR.step;
    const cx = (x0 + x1) / 2, cz = -(y0 + y1) / 2;
    put(x1 - x0, y1 - y0, TERR.nx - 1, TERR.ny - 1, cx, cz, 0);
    buildFarRing(g, gm, x0, y0, x1, y1, far / 2, -0.35);
  } else {
    put(far, far, 240, 240, 0, 0, 0);
  }
}

/** Кольцо земли за краем данных высот (вместо второй плиты под городом).
 *  Внутренний край идёт точно по краю плиты (те же узлы), наружу — 3 полосы:
 *  далеко от игрока важна только беспрерывность до горизонта.
 *  Координаты карты: x0…x1, y0…y1 — данные; снаружи до ±edge.
 */
function buildFarRing(g, mat, x0, y0, x1, y1, edge, drop) {
  const xmin = Math.min(x0 - edge, x0) - 0, xmax = x1 + edge;
  const ymin = y0 - edge, ymax = y1 + edge;
  const bands = [0, 0.06, 0.25, 1];
  const xNodes = Math.max(8, Math.min(TERR.nx - 1, 160));
  const yNodes = Math.max(8, Math.min(TERR.ny - 1, 160));
  /* полоса между двумя отрезками (в координатах карты) */
  const strip = (ax, ay, bx, by, a2x, a2y, b2x, b2y, n, inner) => {
    const pos = [];
    const idx = [];
    for (let f = 0; f < bands.length; f++) {
      /* у внутреннего края — все узлы, у внешнего хватает редкой сетки */
      const k = f === 0 ? n : Math.max(2, Math.min(n, 24));
      for (let i = 0; i <= k; i++) {
        const t = i / k;
        const ix = ax + (bx - ax) * t, iy = ay + (by - ay) * t;
        const ox = a2x + (b2x - a2x) * t, oy = a2y + (b2y - a2y) * t;
        const w = bands[f];
        const x = ix + (ox - ix) * w, y = iy + (oy - iy) * w;
        pos.push(x, 0, -y);
      }
    }
    /* индексы: полосы разной плотности соединяем «лестницей» */
    let off = 0;
    const counts = bands.map((_, f) => (f === 0 ? n : Math.max(2, Math.min(n, 24))));
    for (let f = 0; f + 1 < bands.length; f++) {
      const ka = counts[f], kb = counts[f + 1];
      for (let i = 0; i < ka; i++) {
        const i0 = i / ka, i1 = (i + 1) / ka;
        /* соответствующие узлы внешней полосы */
        const j0 = Math.round(i0 * kb), j1 = Math.round(i1 * kb);
        const a = off + i, b = off + i + 1;
        const c = off + counts[f] + 1 + j0, d = off + counts[f] + 1 + j1;
        idx.push(a, b, d, a, d, c);
      }
      off += counts[f] + 1;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mat);
    m.position.y = drop;
    m.receiveShadow = true;
    g.add(m);
    return m;
  };
  /* север и юг — по x-узлам плиты (точно в край), запад и восток — по y-узлам */
  strip(x0, y1, x1, y1, xmin, ymax, xmax, ymax, xNodes);
  strip(x0, y0, x1, y0, xmin, ymin, xmax, ymin, xNodes);
  strip(x0, y0, x0, y1, xmin, ymin, xmin, ymax, yNodes);
  strip(x1, y0, x1, y1, xmax, ymin, xmax, ymax, yNodes);
}

function buildAreas() {
  const gl = group('landuse');
  const byKind = new Map();
  for (const it of mapData.landuse || []) {
    const k = it.k || 'residential';
    if (!byKind.has(k)) byKind.set(k, []);
    byKind.get(k).push(it);
  }
  for (const [k, items] of byKind) {
    const tex = (k === 'industrial' || k === 'railway' || k === 'retail' || k === 'commercial')
        ? 'asphalt'
      : (k === 'construction' || k === 'quarry') ? 'dirt'
      : (k === 'residential' || k === 'farmland' || k === 'cemetery' || k === 'allotments') ? 'grass'
      : 'asphalt';
    addFlat(gl, items, Y.landuse, flatMat(tex, LAND_COL[k] || '#cfcabb',
      { factor: OFF.landuse, vertexColors: true,
        nmap: tex === 'grass' ? 'grass_n' : (tex === 'dirt' ? 'dirt_n' : 'asphalt_n'),
        nscale: tex === 'asphalt' ? 0.55 : 0.9 }));
  }

  const gg = group('green');
  const byG = new Map();
  for (const it of mapData.green || []) {
    const k = it.k || 'grass';
    if (!byG.has(k)) byG.set(k, []);
    byG.get(k).push(it);
  }
  for (const [k, items] of byG) {
    const tex = k === 'sand' ? 'dirt' : 'grass';
    addFlat(gg, items, Y.green, flatMat(tex, GREEN_COL[k] || '#d6e3c2',
      { factor: OFF.green, vertexColors: true, nmap: tex === 'grass' ? 'grass_n' : 'dirt_n', nscale: 1.1 }));
  }

  const gw = group('water');
  const wm = M.water.clone();
  wm.normalMap = TEX.water_normal || null;
  wm.polygonOffset = true; wm.polygonOffsetFactor = OFF.water; wm.polygonOffsetUnits = OFF.water * 2;
  addFlat(gw, mapData.water || [], Y.water, wm);
  for (const wl of mapData.waterlines || []) {
    const geo = ribbonGeo(wl.p, Math.max(2, (wl.w || 6) / 2));
    if (!geo) continue;
    geo.translate(0, Y.water - 0.05, 0);
    const m = new THREE.Mesh(geo, M.wline);
    gw.add(m);
  }
}

function buildStreets() {
  const gr = group('roads');
  const gw = group('walk');
  const gc = group('curb');
  const gm = group('marks');
  const buckets = new Map();     // class -> ribbons
  const walkGeos = [];
  const curbGeos = [];
  const markGeos = [];

  for (const rd of mapData.roads || []) {
    const pts = rd.p;
    if (!pts || pts.length < 2) continue;
    const w = Math.max(2, rd.w || 6);
    if (rd.t) continue;                       // тоннели не рисуем
    const key = rd.c + '|' + Math.round(w);
    if (!buckets.has(key)) buckets.set(key, []);
    const geo = ribbonGeo(pts, w / 2);
    if (geo) buckets.get(key).push(geo);

    // тротуары + бордюр: только для проезжих дорог
    const drivable = w >= 5.5;
    if (drivable) {
      for (const sgn of [1, -1]) {
        const c = offsetPts(pts, sgn * (w / 2 + 0.16));
        const cg = ribbonGeo(c, 0.20);
        if (cg) { cg.translate(0, Y.curb, 0); curbGeos.push(cg); }
        const sw = offsetPts(pts, sgn * (w / 2 + 2.05));
        const sg = ribbonGeo(sw, 1.70);
        if (sg) { sg.translate(0, Y.walk, 0); walkGeos.push(sg); }
      }
    }
    // сплошные краевые линии
    if (w >= 9) {
      for (const sgn of [1, -1]) {
        const e = offsetPts(pts, sgn * (w / 2 - 0.45));
        const eg = ribbonGeo(e, 0.09);
        if (eg) { eg.translate(0, Y.marks, 0); markGeos.push(eg); }
      }
    }
    // разделители полос на широких дорогах
    if (w >= 12) {
      const lanes = Math.max(2, Math.round(w / 3.4));
      for (let li = 1; li < lanes; li++) {
        const off = -w / 2 + (w / lanes) * li;
        if (Math.abs(off) < 0.6) continue;               // центральная уже есть
        const lp = offsetPts(pts, off);
        for (let k = 0; k + 1 < lp.length; k++) {
          const a2 = lp[k], b2 = lp[k + 1];
          const len2 = Math.hypot(b2[0] - a2[0], b2[1] - a2[1]);
          if (len2 < 0.6) continue;
          const ux2 = (b2[0] - a2[0]) / len2, uy2 = (b2[1] - a2[1]) / len2;
          let d2 = 4;
          while (d2 + 3 < len2) {
            const q2 = ribbonGeo([[a2[0] + ux2 * d2, a2[1] + uy2 * d2],
                                  [a2[0] + ux2 * (d2 + 3), a2[1] + uy2 * (d2 + 3)]], 0.07);
            if (q2) { q2.translate(0, Y.marks, 0); markGeos.push(q2); }
            d2 += 9;
          }
        }
      }
    }
    // разметка: осевая прерывистая для дорог от 6 м
    if (w >= 6.2) {
      for (let s = 0; s + 6 < pts.length; s++) {
        const a = pts[s], b = pts[s + 1];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 0.6) continue;
        const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
        let d = 3;
        while (d + 3 < len) {
          const p0 = [a[0] + ux * d, a[1] + uy * d];
          const p1 = [a[0] + ux * (d + 3), a[1] + uy * (d + 3)];
          const q = ribbonGeo([p0, p1], 0.08);
          if (q) { q.translate(0, Y.marks, 0); markGeos.push(q); }
          d += 9;
        }
      }
    }
  }
  for (const [key, geos] of buckets) {
    const merged = mergeGeometries(geos, false);
    if (!merged) continue;
    merged.translate(0, Y.road, 0);
    const cls = key.split('|')[0];
    const tone = /^(footway|path|cycleway|steps|pedestrian|track)$/.test(cls) ? '#cfc8bb' : '#9e9d99';
    const m = new THREE.Mesh(merged, flatMat('asphalt', tone,
      { roughness: 0.92, factor: OFF.road, nmap: 'asphalt_n', nscale: 1.0 }));
    m.receiveShadow = true;
    gr.add(m);
  }
  if (walkGeos.length) {
    const m = new THREE.Mesh(mergeGeometries(walkGeos, false),
      flatMat('paving', '#d6d2c8', { factor: OFF.walk, nmap: 'paving_n', nscale: 1.2 }));
    m.receiveShadow = true; gw.add(m);
  }
  if (curbGeos.length) {
    const m = new THREE.Mesh(mergeGeometries(curbGeos, false),
      flatMat('curb', '#ffffff', { factor: OFF.curb, nmap: 'curb_n', nscale: 0.9 }));
    m.receiveShadow = true; gc.add(m);
  }
  if (markGeos.length) {
    const m = new THREE.Mesh(mergeGeometries(markGeos, false), M.marks);
    m.receiveShadow = false; gm.add(m);
  }

  // железная дорога
  const gR = group('rail');
  for (const rl of mapData.rail || []) {
    const g1 = ribbonGeo(offsetPts(rl.p, 0.75), 0.1);
    const g2 = ribbonGeo(offsetPts(rl.p, -0.75), 0.1);
    for (const g0 of [g1, g2]) {
      if (!g0) continue;
      g0.translate(0, Y.road + 0.05, 0);
      const m = new THREE.Mesh(g0, M.rail);
      m.receiveShadow = true; gR.add(m);
    }
    const bed = ribbonGeo(rl.p, 2.6);
    if (bed) { bed.translate(0, Y.road + 0.02, 0); gR.add(new THREE.Mesh(bed, flatMat('dirt', '#a8a49a'))); }
  }
  // трамвайные пути
  for (const tr of mapData.tram || []) {
    const g1 = ribbonGeo(offsetPts(tr.p, 0.76), 0.09);
    const g2 = ribbonGeo(offsetPts(tr.p, -0.76), 0.09);
    for (const g0 of [g1, g2]) {
      if (!g0) continue;
      g0.translate(0, Y.road + 0.07, 0);
      const m = new THREE.Mesh(g0, M.rail);
      gR.add(m);
    }
  }
}

/* ================================================================ здания + чанки */
let buildingGrid = new Map();       // "cx|cy" -> [idx]
const GRID = 80;

async function buildBuildings() {
  const root = group('buildings');
  buildingGrid = new Map();
  const chunkIdx = new Map();
  const B = mapData.buildings || [];
  const cellOf = (x, y) => Math.floor(x / GRID) + '|' + Math.floor(y / GRID);

  for (let i = 0; i < B.length; i++) {
    const b = B[i];
    const ring = b.p;
    if (!ring || ring.length < 4) continue;
    let minx = 1e18, maxx = -1e18, miny = 1e18, maxy = -1e18, cx = 0, cy = 0;
    for (const q of ring) {
      minx = Math.min(minx, q[0]); maxx = Math.max(maxx, q[0]);
      miny = Math.min(miny, q[1]); maxy = Math.max(maxy, q[1]);
      cx += q[0]; cy += q[1];
    }
    cx /= ring.length; cy /= ring.length;
    b._c = [cx, cy];
    const key = chunkKey(cx, -cy);
    if (!chunkIdx.has(key)) chunkIdx.set(key, []);
    chunkIdx.get(key).push(i);
    for (let gx = Math.floor(minx / GRID); gx <= Math.floor(maxx / GRID); gx++)
      for (let gy = Math.floor(miny / GRID); gy <= Math.floor(maxy / GRID); gy++) {
        const k = gx + '|' + gy;
        if (!buildingGrid.has(k)) buildingGrid.set(k, []);
        buildingGrid.get(k).push(i);
      }
  }
  let done = 0;
  const total = chunkIdx.size;
  for (const [key, idx] of chunkIdx) {
    const g = new THREE.Group();
    root.add(g);
    chunks.set(key, { idx, meshes: [], group: g });
    buildChunk(key, g);
    done++;
    setProgress(0.5 + 0.26 * done / total, 'здания ' + done + '/' + total);
    if (done % 4 === 0) await nextFrame();
  }
}

/** Перестройка чанка по ключу (после удаления/смены текстуры). */
function rebuildChunkAt(x, y) {
  const key = chunkKey(x, -y);
  const e = chunks.get(key);
  if (!e) return;
  let g = e.group;
  if (!g) {
    g = new THREE.Group();
    G.buildings.add(g);
    e.group = g;
  }
  buildChunk(key, g);
}

function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi) inside = !inside;
  }
  return inside;
}

function buildingAt(x, y) {
  const list = buildingGrid.get(Math.floor(x / GRID) + '|' + Math.floor(y / GRID));
  if (!list) return -1;
  let best = -1, bestD = 1e9;
  for (const i of list) {
    if (state.deleted.has(i)) continue;
    const b = mapData.buildings[i];
    if (!pointInRing(x, y, b.p)) continue;
    const d = (b._c[0] - x) ** 2 + (b._c[1] - y) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

/* ================================================================ балконы / лоджии */
function buildBalconies() {
  const root = group('balcony');
  const B = mapData.buildings || [];
  const MAX = 17000;
  const slabs = [];      // матрицы плит
  const glass = [];      // матрицы остекления

  for (let i = 0; i < B.length && slabs.length < MAX; i++) {
    const b = B[i];
    if (state.deleted.has(i)) continue;
    const ring = b.p;
    if (!ring || ring.length < 4) continue;
    const h = b.h || 10;
    const lv = Math.round((h - 0.8) / 3);
    if (lv < 5 || h < 14) continue;
    if (!(b.k === 'residential' || b.k === 'commercial' || b.k === 'public')) continue;
    const gh = lv >= 3 ? 3.9 : 0;
    let A = 0;
    for (let k = 0; k < ring.length - 1; k++)
      A += ring[k][0] * ring[k + 1][1] - ring[k + 1][0] * ring[k][1];
    const ccw = A > 0;

    for (let k = 0; k < ring.length - 1 && slabs.length < MAX; k++) {
      const a = ring[k], c = ring[k + 1];
      const ex = c[0] - a[0], ey = c[1] - a[1];
      const len = Math.hypot(ex, ey);
      if (len < 8) continue;
      const ux = ex / len, uy = ey / len;
      const nx = ccw ? uy : -uy, ny = ccw ? -ux : ux;
      const yaw = Math.atan2(uy, ux);
      const nSlots = Math.min(12, Math.floor(len / 4.2));
      if (!nSlots) continue;
      const slotW = len / nSlots;
      const bw = Math.min(3.1, slotW * 0.72);
      for (let s2 = 0; s2 < nSlots && slabs.length < MAX; s2++) {
        const t = (s2 + 0.5) / nSlots;
        const bx = a[0] + ex * t + nx * 0.75;
        const by = a[1] + ey * t + ny * 0.75;
        const brigh = hash2(bx * 0.9, by * 0.6) > 0.35;
        for (let f = 1; f < lv; f++) {
          if (slabs.length >= MAX) break;
          if (f < 2 && brigh) continue;
          const y0 = Y.base + gh + (f - 1) * 3;
          // плита
          const m1 = new THREE.Matrix4();
          m1.compose(new THREE.Vector3(bx, y0 + 0.11, -by),
            new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw),
            new THREE.Vector3(bw, 0.22, 1.5));
          slabs.push(m1);
          // остекление / ограждение
          const m2 = new THREE.Matrix4();
          m2.compose(new THREE.Vector3(bx + nx * 0.66, y0 + 0.95, -(by + ny * 0.66)),
            new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw),
            new THREE.Vector3(bw * 0.98, 1.4, 0.1));
          glass.push(m2);
        }
      }
    }
  }
  if (!slabs.length) return;

  const slabMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: '#cdc7bd', roughness: 0.9, metalness: 0.0 }),
    slabs.length);
  slabs.forEach((m, i) => slabMesh.setMatrixAt(i, m));
  slabMesh.instanceMatrix.needsUpdate = true;
  slabMesh.castShadow = true; slabMesh.receiveShadow = true;
  root.add(slabMesh);

  const glassMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({
      color: '#aec4d2', roughness: 0.22, metalness: 0.28, envMapIntensity: 1.4,
    }),
    glass.length);
  glass.forEach((m, i) => glassMesh.setMatrixAt(i, m));
  glassMesh.instanceMatrix.needsUpdate = true;
  glassMesh.castShadow = true;
  root.add(glassMesh);
}


/* ================================================================ городская инфраструктура */
/* индекс дорог: быстрый ответ «расстояние до проезжей части» */
const roadGrid = new Map();
const RG = 120;
let roadGridReady = false;
function buildRoadIndex() {
  roadGrid.clear();
  for (const rd of mapData.roads || []) {
    const w = rd.w || 6;
    if (w < 3 || rd.t) continue;
    const pts = rd.p;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1) continue;
      const cx = Math.floor((a[0] + b[0]) / 2 / RG), cy = Math.floor((a[1] + b[1]) / 2 / RG);
      for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gy = cy - 1; gy <= cy + 1; gy++) {
        const k = gx + '|' + gy;
        if (!roadGrid.has(k)) roadGrid.set(k, []);
        roadGrid.get(k).push([a[0], a[1], b[0], b[1], w]);
      }
    }
  }
  roadGridReady = true;
}

function roadClearance(x, y) {
  if (!roadGridReady) return 999;
  const k = Math.floor(x / RG) + '|' + Math.floor(y / RG);
  const list = roadGrid.get(k);
  if (!list) return 999;
  let best = 999;
  for (const [x1, y1, x2, y2, w] of list) {
    const dx = x2 - x1, dy = y2 - y1;
    const L2 = dx * dx + dy * dy || 1;
    let t = ((x - x1) * dx + (y - y1) * dy) / L2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = x1 + dx * t, py = y1 + dy * t;
    const d = Math.hypot(x - px, y - py) - w / 2;
    if (d < best) best = d;
  }
  return best;
}

const trolleyGrid = new Map();
function buildTrolleyIndex() {
  trolleyGrid.clear();
  for (const t of mapData.trolley || []) {
    const p = t.p;
    for (let i = 0; i + 1 < p.length; i++) {
      const a = p[i], b = p[i + 1];
      const cx = Math.floor((a[0] + b[0]) / 2 / RG), cy = Math.floor((a[1] + b[1]) / 2 / RG);
      for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gy = cy - 1; gy <= cy + 1; gy++) {
        const k = gx + '|' + gy;
        if (!trolleyGrid.has(k)) trolleyGrid.set(k, []);
        trolleyGrid.get(k).push([a[0], a[1], b[0], b[1]]);
      }
    }
  }
}

function trolleyDist(x, y) {
  const list = trolleyGrid.get(Math.floor(x / RG) + '|' + Math.floor(y / RG));
  if (!list) return 999;
  let best = 999;
  for (const [x1, y1, x2, y2] of list) {
    const dx = x2 - x1, dy = y2 - y1;
    const L2 = dx * dx + dy * dy || 1;
    let t = ((x - x1) * dx + (y - y1) * dy) / L2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const d = Math.hypot(x - (x1 + dx * t), y - (y1 + dy * t));
    if (d < best) best = d;
  }
  return best;
}

function nearestRoadInfo(x, y) {
  if (!roadGridReady) return null;
  let best = null;
  for (let gx = -1; gx <= 1; gx++) for (let gy = -1; gy <= 1; gy++) {
    const list = roadGrid.get((Math.floor(x / RG) + gx) + '|' + (Math.floor(y / RG) + gy));
    if (!list) continue;
    for (const [x1, y1, x2, y2, w] of list) {
      const dx = x2 - x1, dy = y2 - y1;
      const L2 = dx * dx + dy * dy || 1;
      let t = ((x - x1) * dx + (y - y1) * dy) / L2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = x1 + dx * t, py = y1 + dy * t;
      const d = Math.hypot(x - px, y - py);
      if (!best || d < best.d) {
        const L = Math.sqrt(L2) || 1;
        best = { d, w, nx: -dy / L, ny: dx / L, ux: dx / L, uy: dy / L, px, py };
      }
    }
  }
  return best;
}

/* перекрёстки: пересечения проезжих дорог */
const CROSS = [];
function buildIntersections() {
  CROSS.length = 0;
  const segs = [];
  for (const rd of mapData.roads || []) {
    const w = rd.w || 6;
    if (w < 7.5 || rd.t) continue;
    const pts = rd.p;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 8) continue;
      segs.push([a[0], a[1], b[0], b[1], w, (b[0] - a[0]) / len, (b[1] - a[1]) / len]);
    }
  }
  const seen = new Set();
  for (let i = 0; i < segs.length; i++) {
    const A = segs[i];
    for (let j = i + 1; j < segs.length; j++) {
      const B = segs[j];
      const d1x = A[2] - A[0], d1y = A[3] - A[1];
      const d2x = B[2] - B[0], d2y = B[3] - B[1];
      const den = d1x * d2y - d1y * d2x;
      if (Math.abs(den) < 1e-6) continue;                 // параллельные
      const t = ((B[0] - A[0]) * d2y - (B[1] - A[1]) * d2x) / den;
      const u = ((B[0] - A[0]) * d1y - (B[1] - A[1]) * d1x) / den;
      if (t < -0.02 || t > 1.02 || u < -0.02 || u > 1.02) continue;
      if (Math.abs(A[5] * B[5] + A[6] * B[6]) > 0.96) continue;   // почти коллинеарные
      const x = A[0] + d1x * t, y = A[1] + d1y * t;
      const key = Math.round(x / 30) + '|' + Math.round(y / 30);
      if (seen.has(key)) continue;
      seen.add(key);
      CROSS.push({
        x, y,
        ax: [A[5], A[6]], ay: [B[5], B[6]],
        wa: A[4], wb: B[4],
        w: Math.max(A[4], B[4]),
        phase: (hash2(x, y) * 24) | 0,
      });
      if (CROSS.length > 320) return;
    }
  }
}

/* ---------------------------------------------------------------- дорожные знаки */
// Атлас 4 × 512 px: «уступите дорогу», «главная дорога», «ограничение высоты 4,6 м»,
// «место остановки троллейбуса». Рисуется в canvas, внешних файлов нет.
let SIGN_ATLAS = null;
const SIGN_TILE = { yield: 0, main: 1, height: 2, stop: 3 };

function makeSignAtlas() {
  const T = 512, W = T * 4, H = T;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.clearRect(0, 0, W, H);

  // --- 2.4 «Уступите дорогу»: перевёрнутый треугольник, красная кайма
  {
    const x0 = 0;
    g.save(); g.translate(x0, 0);
    g.beginPath();
    g.moveTo(28, 34); g.lineTo(T - 28, 34); g.lineTo(T / 2, T - 34); g.closePath();
    g.fillStyle = '#c8342b'; g.fill();
    g.beginPath();
    g.moveTo(92, 86); g.lineTo(T - 92, 86); g.lineTo(T / 2, T - 118); g.closePath();
    g.fillStyle = '#f7f5ef'; g.fill();
    g.restore();
  }
  // --- 2.1 «Главная дорога»: жёлтый ромб с белой каймой
  {
    const x0 = T;
    g.save(); g.translate(x0, 0);
    g.beginPath();
    g.moveTo(T / 2, 24); g.lineTo(T - 24, T / 2); g.lineTo(T / 2, T - 24); g.lineTo(24, T / 2); g.closePath();
    g.fillStyle = '#f7f5ef'; g.fill();
    g.beginPath();
    g.moveTo(T / 2, 96); g.lineTo(T - 96, T / 2); g.lineTo(T / 2, T - 96); g.lineTo(96, T / 2); g.closePath();
    g.fillStyle = '#f2b029'; g.fill();
    g.restore();
  }
  // --- 3.13 «Ограничение высоты 4,6 м»: круг, красная кайма, чёрные цифры
  {
    const x0 = T * 2;
    g.save(); g.translate(x0, 0);
    g.beginPath(); g.arc(T / 2, T / 2, T / 2 - 22, 0, Math.PI * 2);
    g.fillStyle = '#c8342b'; g.fill();
    g.beginPath(); g.arc(T / 2, T / 2, T / 2 - 76, 0, Math.PI * 2);
    g.fillStyle = '#f7f5ef'; g.fill();
    g.fillStyle = '#20242a';
    g.font = 'bold 190px Arial, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('4,6', T / 2, T / 2 + 6);
    g.restore();
  }
  // --- 5.16 «Место остановки троллейбуса»: синий квадрат, белый троллейбус
  {
    const x0 = T * 3;
    g.save(); g.translate(x0, 0);
    g.beginPath();
    const r = 34;
    g.moveTo(30 + r, 30); g.arcTo(T - 30, 30, T - 30, T - 30, r);
    g.arcTo(T - 30, T - 30, 30, T - 30, r); g.arcTo(30, T - 30, 30, 30, r);
    g.arcTo(30, 30, T - 30, 30, r); g.closePath();
    g.fillStyle = '#1d63b4'; g.fill();
    // корпус троллейбуса
    g.fillStyle = '#f7f5ef';
    g.fillRect(120, 150, 272, 150);
    g.beginPath(); g.roundRect ? g.roundRect(120, 130, 272, 40, 14) : g.rect(120, 130, 272, 40);
    g.fill();
    // окна
    g.fillStyle = '#1d63b4';
    for (let i = 0; i < 4; i++) g.fillRect(140 + i * 66, 168, 50, 52);
    // колёса
    g.fillStyle = '#20242a';
    g.beginPath(); g.arc(178, 312, 26, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(334, 312, 26, 0, Math.PI * 2); g.fill();
    // штанги
    g.strokeStyle = '#f7f5ef'; g.lineWidth = 11; g.lineCap = 'round';
    g.beginPath(); g.moveTo(180, 140); g.lineTo(150, 44); g.stroke();
    g.beginPath(); g.moveTo(320, 140); g.lineTo(350, 44); g.stroke();
    g.restore();
  }

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// курс знака: нормаль смотрит в сторону карты (mx, my)
const yawForNormal = (mx, my) => Math.atan2(mx, -my);

function buildSigns() {
  if (!CROSS.length) return;
  const root = group('signs');
  if (!SIGN_ATLAS) SIGN_ATLAS = makeSignAtlas();
  const atlasMat = new THREE.MeshStandardMaterial({
    map: SIGN_ATLAS, transparent: true, alphaTest: 0.45, roughness: 0.65, metalness: 0.05,
    side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8,
  });
  const poleMat = new THREE.MeshStandardMaterial({ color: '#8d949b', roughness: 0.55, metalness: 0.5 });

  const planeGeos = [], poleGeos = [];
  const S = 0.95;                       // сторона знака, м
  const signG = new THREE.PlaneGeometry(S, S);
  const poleG = new THREE.CylinderGeometry(0.045, 0.05, 2.6, 6);
  const counts = { yield: 0, main: 0, height: 0, stop: 0 };

  const put = (x, y, mx, my, tile, h) => {
    const yaw = yawForNormal(mx, my);
    const g = signG.clone();
    // UV под свою плитку атласа
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      uv.setX(i, (tile + uv.getX(i)) / 4);
    }
    uv.needsUpdate = true;
    g.rotateY(yaw);
    g.translate(x, Y.road + h, -y);
    planeGeos.push(g);
    const p = poleG.clone();
    p.translate(x, Y.road + h / 2 - 0.05, -y);
    poleGeos.push(p);
  };

  // 1) главная/второстепенная дорога на перекрёстках
  for (const cr of CROSS) {
    const wa = cr.wa || cr.w, wb = cr.wb || cr.w;
    const minor = wa <= wb ? { d: cr.ax, w: wa } : { d: cr.ay, w: wb };
    const major = wa > wb ? { d: cr.ax, w: wa } : { d: cr.ay, w: wb };
    const mx = Math.abs(minor.d[0]) + Math.abs(major.d[0]);
    if (mx < 0.1) continue;                       // вырожденный случай
    // 2.4 на второстепенной: справа по ходу, 11 м до центра
    for (const dir of [1, -1]) {
      const dx = minor.d[0] * dir, dy = minor.d[1] * dir;
      const rx = dy, ry = -dx;                     // правая сторона
      const dist = minor.w / 2 + 6.5;
      const x = cr.x - dx * dist + rx * (minor.w / 2 + 1.1);
      const y = cr.y - dy * dist + ry * (minor.w / 2 + 1.1);
      if (nearestRoadInfo(x, y) && nearestRoadInfo(x, y).d < 1.2) continue;
      put(x, y, -dx, -dy, SIGN_TILE.yield, 2.1);
      counts.yield++;
    }
    // 2.1 «главная дорога» только на широких (14 м и больше)
    if (major.w >= 14) {
      for (const dir of [1, -1]) {
        const dx = major.d[0] * dir, dy = major.d[1] * dir;
        const rx = dy, ry = -dx;
        const dist = major.w / 2 + 15;
        const x = cr.x - dx * dist + rx * (major.w / 2 + 1.1);
        const y = cr.y - dy * dist + ry * (major.w / 2 + 1.1);
        if (buildingAt(x, y) >= 0) continue;
        put(x, y, -dx, -dy, SIGN_TILE.main, 2.1);
        counts.main++;
      }
    }
  }

  // 2) «место остановки троллейбуса» — у каждого павильона, лицом к дороге
  for (const [sx, sy] of STOP_POINTS) {
    const ri = nearestRoadInfo(sx, sy);
    if (!ri) continue;
    const side = ((sx - ri.px) * ri.nx + (sy - ri.py) * ri.ny) >= 0 ? 1 : -1;
    // знак ставим на 2,6 м вдоль остановки от павильона, но чуть ближе к дороге
    const x = sx + ri.ux * 3.2 - ri.nx * side * 0.9;
    const y = sy + ri.uy * 3.2 - ri.ny * side * 0.9;
    put(x, y, -ri.nx * side, -ri.ny * side, SIGN_TILE.stop, 2.4);
    counts.stop++;
  }

  // 3) «ограничение высоты» — перед мостами и путепроводами над контактной сетью
  const bridges = [];
  for (const rd of mapData.roads || []) {
    if (!rd.b) continue;
    const p = rd.p || [];
    for (let i = 0; i + 1 < p.length; i++) bridges.push([p[i][0], p[i][1], p[i + 1][0], p[i + 1][1], rd.w || 8]);
  }
  for (const rl of mapData.rail || []) {
    const p = rl.p || [];
    for (let i = 0; i + 1 < p.length; i++) bridges.push([p[i][0], p[i][1], p[i + 1][0], p[i + 1][1], 7]);
  }
  if (bridges.length) {
    for (const t of mapData.trolley || []) {
      const p = t.p || [];
      for (let i = 0; i + 1 < p.length; i++) {
        const ax0 = p[i][0], ay0 = p[i][1], bx0 = p[i + 1][0], by0 = p[i + 1][1];
        const L = Math.hypot(bx0 - ax0, by0 - ay0);
        if (L < 6) continue;
        const ux = (bx0 - ax0) / L, uy = (by0 - ay0) / L;
        for (const [x1, y1, x2, y2, bw] of bridges) {
          const d1x = bx0 - ax0, d1y = by0 - ay0;
          const d2x = x2 - x1, d2y = y2 - y1;
          const den = d1x * d2y - d1y * d2x;
          if (Math.abs(den) < 1e-6) continue;
          const tt = ((x1 - ax0) * d2y - (y1 - ay0) * d2x) / den;
          const uu = ((x1 - ax0) * d1y - (y1 - ay0) * d1x) / den;
          if (tt < 0.05 || tt > 0.95 || uu < 0.02 || uu > 0.98) continue;
          const cx = ax0 + d1x * tt, cy = ay0 + d1y * tt;
          // знаки с обеих сторон, за 35 м до моста
          for (const dir of [1, -1]) {
            const dx = ux * dir, dy = uy * dir;
            const rx = dy, ry = -dx;
            const x = cx - dx * 35 + rx * 8.5;
            const y = cy - dy * 35 + ry * 8.5;
            if (counts.height > 80) break;
            put(x, y, -dx, -dy, SIGN_TILE.height, 2.3);
            counts.height++;
          }
        }
      }
    }
  }

  const addMerged = (arr, mat, order) => {
    if (!arr.length) return;
    const merged = mergeGeometries(arr.map(g => g.index ? g.toNonIndexed() : g), false);
    if (!merged) return;
    const m = new THREE.Mesh(merged, mat);
    if (order) m.renderOrder = order;
    m.castShadow = false;
    root.add(m);
  };
  addMerged(poleGeos, poleMat);
  addMerged(planeGeos, atlasMat, 3);
  if (QS.get('debug')) console.log('знаки:', 'уступите', counts.yield, 'главная', counts.main,
    'высота', counts.height, 'остановка', counts.stop);
}

/* ---------------------------------------------------------------- светофоры */
const LIGHTS = { masts: null, lamps: null, t: 0, cycle: 24, lastState: null };
const LIGHT_MASTS = [];   // мировые координаты мачт (для коллизий)
const PHASES = [[0, 9], [9, 12], [12, 21], [21, 24]];   // 0-9 ось A зелёный, 12-21 ось B

function lightStateFor(cross, idx, t) {
  const lt = (t + cross.phase) % LIGHTS.cycle;
  if (lt < 9) return [idx % 2 === 0 ? 'g' : 'r', 'A'];   // ось A зелёная
  if (lt < 12) return ['y', 'A'];
  if (lt < 21) return [idx % 2 === 0 ? 'r' : 'g', 'B'];
  return ['y', 'B'];
}

function buildTrafficLights() {
  if (!CROSS.length) return;
  const root = group('lights');
  const masts = [];
  const lampMats = [];      // [matrix, crossIdx, dirIdx, colorIdx]
  const tmp = new THREE.Object3D();

  for (let ci = 0; ci < CROSS.length; ci++) {
    const c = CROSS[ci];
    const off = Math.max(6.5, c.w / 2 + 3.2);
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (let di = 0; di < 4; di++) {
      const [sx, sy] = dirs[di];
      // точка на углу: смещение вдоль оси A и оси B
      const ax = c.ax, ay = c.ay;
      const px = c.x + (ax[0] * sx + ay[0] * sy) * off;
      const py = c.y + (ax[1] * sx + ay[1] * sy) * off;
      const yaw = Math.atan2(c.y - py, c.x - px);
      tmp.position.set(px, Y.walk, -py);
      tmp.rotation.set(0, Math.atan2(-(c.y - py), c.x - px) === 0 ? 0 : Math.atan2(-(0), 1), 0);
      // мачта: ориентируем «лицом» к центру перекрёстка
      const ang = Math.atan2(-(c.y - py), c.x - px);
      tmp.rotation.set(0, ang, 0);
      tmp.scale.setScalar(1);
      tmp.updateMatrix();
      masts.push(tmp.matrix.clone());
      LIGHT_MASTS.push([px, py]);
      for (let li = 0; li < 3; li++) {
        tmp.position.set(px, Y.walk + 4.9 - li * 0.34, -py);
        tmp.updateMatrix();
        lampMats.push([tmp.matrix.clone(), ci, di, li]);
      }
    }
  }

  const post = new THREE.BoxGeometry(0.16, 5.4, 0.16); post.translate(0, 2.7, 0);
  const head = new THREE.BoxGeometry(0.34, 1.16, 0.24); head.translate(0, 4.95, 0);
  const arm = new THREE.BoxGeometry(0.10, 0.10, 0.55); arm.translate(0, 5.5, 0.22);
  const mastGeo = mergeGeometries([post, head, arm], false);
  const mastMat = new THREE.MeshStandardMaterial({ color: '#3b3f45', roughness: 0.6, metalness: 0.45 });
  const im = new THREE.InstancedMesh(mastGeo, mastMat, masts.length);
  masts.forEach((m, i) => im.setMatrixAt(i, m));
  im.instanceMatrix.needsUpdate = true;
  im.castShadow = true;
  root.add(im);

  const lampGeo = new THREE.BoxGeometry(0.22, 0.22, 0.10);
  const lampMat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.0 });
  const lm = new THREE.InstancedMesh(lampGeo, lampMat, lampMats.length);
  const col = new THREE.Color();
  lampMats.forEach((it, i) => {
    lm.setMatrixAt(i, it[0]);
    lm.setColorAt(i, col.set('#20221f'));
  });
  lm.instanceMatrix.needsUpdate = true;
  if (lm.instanceColor) lm.instanceColor.needsUpdate = true;
  root.add(lm);

  LIGHTS.masts = im;
  LIGHTS.lamps = lm;
  LIGHTS.items = lampMats;
  updateTrafficLights(true);
}

function updateTrafficLights(force) {
  if (!LIGHTS.lamps) return;
  const t = LIGHTS.t;
  const stateKey = Math.floor(t) + '|' + CROSS.length;
  if (!force && stateKey === LIGHTS.lastState) return;
  LIGHTS.lastState = stateKey;
  const col = new THREE.Color();
  const RED = new THREE.Color('#ff3524'), YEL = new THREE.Color('#ffc42e'),
        GRN = new THREE.Color('#37e06a'), OFF = new THREE.Color('#1a1c19');
  for (let i = 0; i < LIGHTS.items.length; i++) {
    const [, ci, di, li] = LIGHTS.items[i];
    const c = CROSS[ci];
    if (!c) continue;
    const lt = (t + c.phase) % LIGHTS.cycle;
    // ось: di 0 и 1 — вдоль оси A, 2 и 3 — вдоль оси B
    const axis = di < 2 ? 0 : 1;
    let st;
    if (lt < 9) st = axis === 0 ? 'g' : 'r';
    else if (lt < 12) st = axis === 0 ? 'y' : 'r';
    else if (lt < 21) st = axis === 0 ? 'r' : 'g';
    else st = axis === 0 ? 'r' : 'y';
    if (li === 0) col.copy(st === 'r' ? RED : OFF);
    else if (li === 1) col.copy(st === 'y' ? YEL : OFF);
    else col.copy(st === 'g' ? GRN : OFF);
    LIGHTS.lamps.setColorAt(i, col);
  }
  if (LIGHTS.lamps.instanceColor) LIGHTS.lamps.instanceColor.needsUpdate = true;
}

/* ---------------------------------------------------------------- остановки */
function makeStopSign(numbers) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 192;
  const g = c.getContext('2d');
  g.fillStyle = '#f2f4f6'; g.fillRect(0, 0, 256, 192);
  g.strokeStyle = '#1d5aa8'; g.lineWidth = 10; g.strokeRect(6, 6, 244, 180);
  g.fillStyle = '#1d5aa8';
  g.font = 'bold 34px sans-serif'; g.textAlign = 'center';
  g.fillText('ТРОЛЛЕЙБУС', 128, 46);
  g.font = 'bold 62px sans-serif';
  g.fillText(numbers.join(' · '), 128, 118);
  g.font = '20px sans-serif'; g.fillStyle = '#33383f';
  g.fillText('остановка', 128, 158);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const STOP_POINTS = [];
/** Номера маршрутов, которые проходят мимо точки (в пределах 45 м). */
function routesNearPoint(x, y) {
  const out = [];
  if (!ROUTES || !(ROUTES.routes || []).length) return out;
  for (const r of ROUTES.routes) {
    const p = r.path || [];
    for (let i = 0; i < p.length; i++) {
      if (Math.hypot(p[i][0] - x, p[i][1] - y) < 45) { if (!out.includes(r.ref)) out.push(r.ref); break; }
    }
  }
  return out.slice(0, 6);
}

/** Перерисовать табло павильонов под текущий маршрут и время смены. */
function refreshStopBoards() {
  if (!STOP_INFO.length) return;
  for (const info of STOP_INFO) {
    let idx = 0, sched = SCHEDULE;
    if (sched && info.name) {
      const j = sched.stops.findIndex(st => st.n === info.name);
      if (j >= 0) idx = j;
    }
    const lines = boardLines({
      name: info.name, routes: info.routes.length ? info.routes : undefined,
      schedule: sched, stopIndex: idx, now: TRIP_CLOCK,
    });
    const old = info.mat.map;
    info.mat.map = makeBoardTexture(THREE, lines, { w: 320, h: 208 });
    info.mat.needsUpdate = true;
    if (old && old.dispose) old.dispose();
  }
  if (QS.get('debug')) console.log('табло остановок обновлено:', STOP_INFO.length);
}

function buildStops() {
  STOP_POINTS.length = 0;
  const root = group('stops');
  const numbers = [7, 12, 14, 17];
  const signTex = makeStopSign(numbers);
  // табло у каждого павильона своё: название, номера маршрутов и расписание
  const signBase = new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.55, metalness: 0.05, side: THREE.DoubleSide });
  const shelterMat = new THREE.MeshStandardMaterial({ color: '#9aa3ad', roughness: 0.5, metalness: 0.4 });
  const glassMat = new THREE.MeshStandardMaterial({ color: '#a9c3d4', roughness: 0.1, metalness: 0.3, transparent: true, opacity: 0.42 });
  const benchMat = new THREE.MeshStandardMaterial({ color: '#6e5238', roughness: 0.85 });
  const darkMat = new THREE.MeshStandardMaterial({ color: '#2e3338', roughness: 0.7 });

  // 1) реальные остановки из OSM (meta.stops), если они есть в данных
  const pts = [];
  const realStops = (meta && meta.stops) || [];
  if (realStops.length) {
    for (const st of realStops) {
      const rel = trolleyDist(st.x, st.y) <= 45;
      if (!rel) continue;
      const ri = nearestRoadInfo(st.x, st.y);
      if (!ri || ri.d > 26) continue;
      if (pts.some(q => Math.hypot(q[0] - st.x, q[1] - st.y) < 120)) continue;
      // выносим павильон на тротуар с той стороны, где он и должен быть
      const off = ri.w / 2 + 2.1;
      const sideA = (st.x - ri.px) * ri.nx + (st.y - ri.py) * ri.ny >= 0 ? 1 : -1;
      const sx = ri.px + ri.nx * off * sideA, sy = ri.py + ri.ny * off * sideA;
      pts.push([sx, sy, Math.atan2(-ri.ny * sideA, -ri.nx * sideA), st.n || '']);
    }
  }
  const cand = [];
  for (const t of (mapData.trolley || [])) {
    const p = t.p;
    let run = 0;
    cand.push([p[0][0], p[0][1], 0]);
    for (let i = 1; i < p.length; i++) {
      const L = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
      run += L;
      if (run > 45) { run = 0; cand.push([p[i][0], p[i][1], 0]); }
    }
  }
  for (const c of cand) {
    if (pts.length >= 120) break;
    const ri = nearestRoadInfo(c[0], c[1]);
    if (!ri || ri.d > 14) continue;
    // ставим на тротуар: сначала справа от оси, если занято — слева
    const off = ri.w / 2 + 2.1;
    let sx = 0, sy = 0, ok = false;
    for (const sgn of [-1, 1]) {
      const tx = ri.px + ri.nx * off * sgn, ty = ri.py + ri.ny * off * sgn;
      if (buildingAt(tx, ty) >= 0) continue;
      sx = tx; sy = ty; ok = true; break;
    }
    if (!ok) continue;
    if (pts.some(q => Math.hypot(q[0] - sx, q[1] - sy) < 520)) continue;
    pts.push([sx, sy, Math.atan2(-ri.ny, -ri.nx), '']);
  }
  const shelGeos = [], glassGeos = [], benchGeos = [], signGeos = [];
  const mtx = new THREE.Matrix4(), rot = new THREE.Matrix4(), tr = new THREE.Matrix4();
  const push = (arr, geo, x, y, yaw, lx, ly, lz) => {
    const g = geo.clone();
    tr.makeTranslation(lx, ly, lz);
    rot.makeRotationY(yaw);
    mtx.copy(rot).multiply(tr);
    g.applyMatrix4(mtx);
    g.translate(x, Y.walk, -y);
    arr.push(g);
  };
  const roofG = new THREE.BoxGeometry(4.6, 0.16, 2.1);
  const postG = new THREE.BoxGeometry(0.12, 2.6, 0.12);
  const backG = new THREE.BoxGeometry(4.4, 1.9, 0.06);
  const benchG = new THREE.BoxGeometry(3.2, 0.1, 0.42);
  const legG = new THREE.BoxGeometry(0.08, 0.55, 0.36);
  const binG = new THREE.CylinderGeometry(0.22, 0.2, 0.7, 8);
  const poleG = new THREE.CylinderGeometry(0.06, 0.06, 3.0, 6);
  const signG = new THREE.PlaneGeometry(1.1, 0.82);

  STOP_INFO.length = 0;
  for (const [x, y, yaw, name] of pts) {
    STOP_POINTS.push([x, y]);
    push(shelGeos, roofG, x, y, yaw, 0, 2.6, 0);
    for (const sx of [-2.1, 2.1]) for (const sz of [-0.85, 0.85]) {
      push(shelGeos, postG, x, y, yaw, sx, 1.3, sz);
    }
    push(glassGeos, backG, x, y, yaw, 0, 1.5, -0.9);
    push(benchGeos, benchG, x, y, yaw, 0, 0.55, -0.55);
    for (const sx of [-1.3, 1.3]) push(benchGeos, legG, x, y, yaw, sx, 0.28, -0.55);
    push(benchGeos, binG, x, y, yaw, 1.9, 0.35, -0.6);
    push(shelGeos, poleG, x, y, yaw, -2.6, 1.5, 0.4);
    // отдельный меш табло (своя текстура на каждую остановку)
    const mat = signBase.clone();
    const sign = new THREE.Mesh(signG, mat);
    sign.position.set(
      x + Math.cos(yaw + Math.PI * 0.15) * -2.6,
      Y.walk + 3.0,
      -y - Math.sin(yaw + Math.PI * 0.15) * -2.6);
    sign.rotation.y = -yaw - Math.PI * 0.15;
    sign.castShadow = true;
    root.add(sign);
    const routesHere = routesNearPoint(x, y);
    STOP_INFO.push({ x, y, name: name || '', routes: routesHere, mat, mesh: sign });
  }
  const addMerged = (arr, mat) => {
    if (!arr.length) return;
    const merged = mergeGeometries(arr.map(g => g.index ? g.toNonIndexed() : g), false);
    if (!merged) return;
    const m = new THREE.Mesh(merged, mat);
    m.castShadow = true;
    root.add(m);
  };
  addMerged(shelGeos, shelterMat);
  addMerged(glassGeos, glassMat);
  addMerged(benchGeos, benchMat);
  // signGeos больше не сливаем: у каждой остановки свой меш табло
  if (QS.get('debug')) console.log('остановок:', pts.length, 'из', cand.length);
}

/* ---------------------------------------------------------------- карманы остановок, жёлтая разметка */
// По каждой остановке: заездной карман (асфальт), жёлтая зигзагообразная линия
// у борта и надпись «ТРОЛЛЕЙБУС» на покрытии — как в натуре.
let stopTextMat = null;

function makeTrolleyTextTexture() {
  const W = 1024, H = 176, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.clearRect(0, 0, W, H);
  g.fillStyle = '#f0b32c';
  g.font = 'bold 128px "Arial Narrow", Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.letterSpacing = '10px';
  g.fillText('ТРОЛЛЕЙБУС', W / 2, H / 2 + 4);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function buildStopMarkings() {
  const root = group('stopmarks');
  const geoRoad = [], geoYellow = [], geoText = [];
  const Yp = Y.road + 0.03;
  const Yt = Y.road + 0.05;

  // четырёхугольник в координатах карты (x, y) → треугольники
  const quad = (arr, a, b, c, d, y) => {
    const A = [a[0], y, -a[1]], B = [b[0], y, -b[1]], C = [c[0], y, -c[1]], D = [d[0], y, -d[1]];
    arr.push(A[0], A[1], A[2], B[0], B[1], B[2], C[0], C[1], C[2]);
    arr.push(A[0], A[1], A[2], C[0], C[1], C[2], D[0], D[1], D[2]);
  };
  // полоса шириной w между точками p1 → p2 в плоскости карты
  const stripe = (arr, p1, p2, w, y) => {
    const dx = p2[0] - p1[0], dy = p2[1] - p1[1];
    const L = Math.hypot(dx, dy) || 1;
    const nx = -dy / L * w / 2, ny = dx / L * w / 2;
    quad(arr, [p1[0] + nx, p1[1] + ny], [p2[0] + nx, p2[1] + ny],
              [p2[0] - nx, p2[1] - ny], [p1[0] - nx, p1[1] - ny], y);
  };

  let pockets = 0;
  for (const [sx, sy] of STOP_POINTS) {
    const ri = nearestRoadInfo(sx, sy);
    if (!ri || ri.d > 30) continue;
    const side = ((sx - ri.px) * ri.nx + (sy - ri.py) * ri.ny) >= 0 ? 1 : -1;
    const nx = ri.nx * side, ny = ri.ny * side;         // наружу, в сторону павильона
    const tx = -ri.ny, ty = ri.nx;                      // вдоль дороги
    const halfW = ri.w / 2;
    const depth = 3.2, len = 26;
    const at = (along, out) => [
      ri.px + tx * along + nx * (halfW + out),
      ri.py + ty * along + ny * (halfW + out),
    ];
    // 1) асфальт кармана (лёгкий уклон от оси дороги наружу)
    quad(geoRoad, at(-len / 2, 0.05), at(len / 2, 0.05), at(len / 2, depth), at(-len / 2, depth), Yp);
    // 2) жёлтая разметка: зигзаг по борту + сплошная линия по краю кармана
    for (let s0 = -len / 2; s0 < len / 2 - 0.6; s0 += 1.6) {
      stripe(geoYellow, at(s0, 0.22), at(s0 + 0.8, 0.85), 0.16, Yt);
      stripe(geoYellow, at(s0 + 0.8, 0.85), at(s0 + 1.6, 0.22), 0.16, Yt);
    }
    stripe(geoYellow, at(-len / 2, depth - 0.12), at(len / 2, depth - 0.12), 0.12, Yt);
    // 3) надпись «ТРОЛЛЕЙБУС» вдоль кармана
    const cx = ri.px + nx * (halfW + depth * 0.62);
    const cy = ri.py + ny * (halfW + depth * 0.62);
    const yaw = Math.atan2(-ty, tx);                    // курс вдоль дороги в мире
    const pw = 10.5, ph = 1.8;
    const g = new THREE.PlaneGeometry(pw, ph, 1, 1);
    g.rotateX(-Math.PI / 2);                            // кладём на землю: +U → +X, +V → −Z
    g.rotateY(yaw);
    g.translate(cx, Yt + 0.01, -cy);
    geoText.push(g);
    pockets++;
  }

  const addTris = (arr, mat, order) => {
    if (!arr.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(arr), 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    m.renderOrder = order;
    root.add(m);
  };

  // асфальт карманов — тем же покрытием, что и дороги, чтобы не выделялся
  const asMat = new THREE.MeshStandardMaterial({
    map: TEX.asphalt || null, roughness: 0.95, metalness: 0.02,
    color: TEX.asphalt ? '#ffffff' : '#3b3f44',
    polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -12,
  });
  if (TEX.asphalt) {
    // UV в метрах: модуль 8 м, как у дорог
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(geoRoad), 3));
    const uv = [];
    const pos = g.attributes.position.array;
    for (let i = 0; i < pos.length; i += 3) uv.push(pos[i] / 8, pos[i + 2] / 8);
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, asMat);
    m.receiveShadow = true;
    m.renderOrder = 2;
    root.add(m);
  } else addTris(geoRoad, asMat, 2);

  addTris(geoYellow, new THREE.MeshBasicMaterial({
    color: '#f0b32c', polygonOffset: true, polygonOffsetFactor: -9, polygonOffsetUnits: -18,
  }), 7);

  if (geoText.length) {
    if (!stopTextMat) {
      stopTextMat = new THREE.MeshBasicMaterial({
        map: makeTrolleyTextTexture(), transparent: true, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -10, polygonOffsetUnits: -20,
      });
    }
    const merged = mergeGeometries(geoText.map(g => g.index ? g.toNonIndexed() : g), false);
    if (merged) {
      const m = new THREE.Mesh(merged, stopTextMat);
      m.renderOrder = 9;
      root.add(m);
    }
  }
  if (QS.get('debug')) console.log('карманы остановок:', pockets);
}

/* ---------------------------------------------------------------- пешеходы */
const PEDS = { list: [], body: null, head: null, n: 0 };

function buildPedestrians() {
  const root = group('peds');
  const list = [];
  const roads = (mapData.roads || []).filter(r => (r.w || 6) >= 8 && (r.p || []).length >= 2);
  // берём прореженную выборку дорог, чтобы люди были по всему городу, но не толпой
  for (let i = 0; i < roads.length && list.length < 120; i += 7) {
    const rd = roads[i];
    const seg = rd.p[Math.floor(Math.random() * (rd.p.length - 1))];
    const seg2 = rd.p[Math.min(rd.p.length - 1, rd.p.indexOf(seg) + 1)];
    if (!seg2 || seg === seg2) continue;
    const dx = seg2[0] - seg[0], dy = seg2[1] - seg[1];
    const L = Math.hypot(dx, dy);
    if (L < 12) continue;
    const ux = dx / L, uy = dy / L;
    const side = Math.random() < 0.5 ? 1 : -1;
    const off = (rd.w || 8) / 2 + 2.2;
    const x = seg[0] + (-uy) * off * side + ux * Math.random() * L;
    const y = seg[1] + (ux) * off * side + uy * Math.random() * L;
    if (roadClearance(x, y) < 0.8) continue;           // не на проезжей части
    if (buildingAt(x, y) >= 0) continue;
    list.push({
      x, y,
      ux: ux * (Math.random() < 0.5 ? 1 : -1), uy: uy * (Math.random() < 0.5 ? 1 : -1),
      s: 0, len: L, sp: 1.05 + Math.random() * 0.55,
      ph: Math.random() * 6.28, h: 0.92 + Math.random() * 0.14,
      ox: 0, oy: 0,           // отклонение в сторону (уступают дорогу)
      alarm: 0,               // сколько секунд ещё шарахаются
      // сторона, в которую удобнее отскочить (наружу от оси дороги)
      ax: -uy * side * 1.0, ay: ux * side * 1.0,
    });
  }
  if (!list.length) return;

  // тело — капсула, голова — сфера; одеваем в 6 цветов
  const bodyG = new THREE.CapsuleGeometry(0.21, 0.78, 3, 8);
  bodyG.translate(0, 0.98, 0);
  const headG = new THREE.SphereGeometry(0.135, 8, 6);
  headG.translate(0, 1.62, 0);
  const cols = ['#3b4a63', '#6d4c41', '#2f3d33', '#4a3b52', '#54443a', '#26343f'];
  const bodyMat = new THREE.MeshStandardMaterial({ roughness: 0.85, vertexColors: false });
  const headMat = new THREE.MeshStandardMaterial({ color: '#d9b28e', roughness: 0.8 });
  const body = new THREE.InstancedMesh(bodyG, bodyMat, list.length);
  const head = new THREE.InstancedMesh(headG, headMat, list.length);
  body.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 3), 3);
  const col = new THREE.Color();
  for (let i = 0; i < list.length; i++) {
    col.set(cols[i % cols.length]);
    body.setColorAt(i, col);
  }
  if (body.instanceColor) body.instanceColor.needsUpdate = true;
  for (const im of [body, head]) {
    im.frustumCulled = false;
    im.castShadow = true;
    root.add(im);
  }
  PEDS.list = list;
  PEDS.body = body;
  PEDS.head = head;
  PEDS.n = list.length;
  PEDS.root = root;
  if (QS.get('debug')) console.log('пешеходы:', list.length);
}

const _pm = new THREE.Matrix4(), _pq = new THREE.Quaternion(), _pv = new THREE.Vector3(),
      _ps = new THREE.Vector3(1, 1, 1), _pe = new THREE.Euler();
function updatePedestrians(dt) {
  if (!PEDS.n) return;
  const t = performance.now() * 0.001;
  for (let i = 0; i < PEDS.n; i++) {
    const p = PEDS.list[i];
    p.s += p.sp * dt;
    if (p.s > p.len) p.s = 0;
    // уступаем дорогу троллейбусу: если он рядом — шаг в сторону, если задел — толчок
    let alarmTarget = 0;
    if (PHYS.driving) {
      const px = p.x + p.ux * p.s, py = p.y + p.uy * p.s;
      const dxb = px - PHYS.x, dzb = py + PHYS.z;            // мир: z = -y
      const dist = Math.hypot(dxb, dzb);
      if (dist < 9) alarmTarget = (9 - dist) / 9;
      if (dist < 1.7 && !p.bumped) {
        p.bumped = performance.now();
        AUDIO.thud(0.3);
        PHYS.speed *= 0.72;
      }
      if (p.bumped && performance.now() - p.bumped > 1200) p.bumped = 0;
    }
    p.alarm += (alarmTarget - p.alarm) * Math.min(1, dt * 6);
    const side = 1.6 * p.alarm;                              // насколько отскочил
    const x = p.x + p.ux * p.s + p.ax * side;
    const y = p.y + p.uy * p.s + p.ay * side;
    const bob = Math.sin(t * 6.5 + p.ph) * 0.035;
    const yaw = Math.atan2(-p.uy, p.ux);
    _pv.set(x, Y.walk + bob + (TERR ? TERR.height(x, y) : 0), -y);
    _pe.set(0, yaw, Math.sin(t * 6.5 + p.ph) * 0.05);
    _pq.setFromEuler(_pe);
    _ps.set(1, p.h, 1);
    _pm.compose(_pv, _pq, _ps);
    PEDS.body.setMatrixAt(i, _pm);
    PEDS.head.setMatrixAt(i, _pm);
  }
  PEDS.body.instanceMatrix.needsUpdate = true;
  PEDS.head.instanceMatrix.needsUpdate = true;
}

/* ---------------------------------------------------------------- разметка перекрёстков */
function buildCrossMarkings() {
  if (!CROSS.length) return;
  const gm = group('marks');
  const geos = [];
  for (const c of CROSS) {
    const ang = Math.atan2(c.ay[1], c.ay[0]);
    // зебра с двух сторон
    for (const dir of [-1, 1]) {
      const cx = c.x + c.ay[0] * dir * (c.w / 2 + 2.4);
      const cy = c.y + c.ay[1] * dir * (c.w / 2 + 2.4);
      for (let k = -4; k <= 4; k++) {
        const px = cx + c.ay[0] * k * 1.05 - c.ax[0] * 0;
        const py = cy + c.ay[1] * k * 1.05;
        const g = ribbonGeo([[px - c.ay[0] * 0, py - c.ay[1] * 0], [px + c.ax[0] * 3.0, py + c.ax[1] * 3.0]], 0.28);
        if (g) { g.translate(0, Y.marks - 0.01, 0); geos.push(g); }
      }
    }
    // стоп-линия
    for (const dir of [-1, 1]) {
      const cx = c.x + c.ay[0] * dir * (c.w / 2 + 5.6);
      const cy = c.y + c.ay[1] * dir * (c.w / 2 + 5.6);
      const g = ribbonGeo([[cx - c.ax[0] * c.w * 0.45, cy - c.ax[1] * c.w * 0.45],
                           [cx + c.ax[0] * c.w * 0.45, cy + c.ax[1] * c.w * 0.45]], 0.3);
      if (g) { g.translate(0, Y.marks - 0.01, 0); geos.push(g); }
    }
  }
  if (!geos.length) return;
  if (!geos.length) return;
  for (const g of geos) g.translate(0, 0, 0);
  const merged = mergeGeometries(geos.map(g => g.toNonIndexed ? g.toNonIndexed() : g), false);
  if (!merged) { console.warn('разметка: merge не удался', geos.length); return; }
  const m = new THREE.Mesh(merged, M.marks);
  gm.add(m);
  if (QS.get('debug')) console.log('разметка перекрёстков: геом', geos.length, 'перекрёстков', CROSS.length);
}

/* ================================================================ растительность */
function scatterInPolys(polys, density, minArea, cap) {
  const out = [];
  for (const it of polys) {
    const ring = it.p;
    if (!ring || ring.length < 4) continue;
    let minx = 1e18, maxx = -1e18, miny = 1e18, maxy = -1e18, A = 0;
    for (let k = 0; k < ring.length; k++) {
      const q = ring[k];
      minx = Math.min(minx, q[0]); maxx = Math.max(maxx, q[0]);
      miny = Math.min(miny, q[1]); maxy = Math.max(maxy, q[1]);
      if (k) A += ring[k - 1][0] * q[1] - q[0] * ring[k - 1][1];
    }
    A = Math.abs(A) / 2;
    if (A < minArea) continue;
    const n = Math.min(400, Math.round(A / density));
    for (let k = 0; k < n; k++) {
      const x = minx + (maxx - minx) * Math.random();
      const y = miny + (maxy - miny) * Math.random();
      if (!pointInRing(x, y, ring)) continue;
      out.push([x, y]);
      if (out.length >= cap) return out;
    }
  }
  return out;
}

async function buildVegetation() {
  const root = group('trees');
  const B = mapData.buildings || [];

  /* --- деревья: OSM + заполнение парков и дворов --- */
  const pts = [];
  const treeSrc = meta.trees || [];
  for (let ti = 0; ti < treeSrc.length; ti++) {
    const t = treeSrc[ti];
    if (t[0] < -1e4) continue;
    pts.push([t[0], t[1], 1]);
    if (ti % 3000 === 2999) await nextFrame();
  }
  const parkPolys = (mapData.green || []).filter(g => g.k === 'forest' || g.k === 'park' || g.k === 'scrub');
  const extra = scatterInPolys(parkPolys, 130, 2500, 26000);
  for (const p of extra) pts.push([p[0], p[1], 0]);

  // деревья во дворах: около жилых домов
  for (let i = 0; i < B.length; i += 3) {
    const b = B[i];
    if (b.k !== 'residential') continue;
    const c = b._c || [b.p[0][0], b.p[0][1]];
    const n = 2 + Math.floor(hash2(c[0], c[1]) * 3);
    for (let k = 0; k < n; k++) {
      const ang = hash2(c[0] + k * 7.7, c[1] - k * 3.3) * 6.283;
      const rad = 16 + hash2(c[1] + k * 5.1, c[0]) * 26;
      const x = c[0] + Math.cos(ang) * rad, y = c[1] + Math.sin(ang) * rad;
      if (buildingAt(x, y) >= 0) continue;
      if (roadClearance(x, y) < 2.2) continue;
      pts.push([x, y, 0]);
    }
  }

  // аллейные деревья вдоль больших улиц — «живая» улица
  let streetTrees = 0;
  for (const rd of mapData.roads || []) {
    const w = rd.w || 6;
    if (w < 11 || rd.t) continue;
    const pts2 = rd.p;
    let acc = 34;
    for (let i = 1; i < pts2.length && streetTrees < 1800; i++) {
      const ax = pts2[i - 1][0], ay = pts2[i - 1][1];
      const bx2 = pts2[i][0], by2 = pts2[i][1];
      const L = Math.hypot(bx2 - ax, by2 - ay);
      if (L < 1) continue;
      const ux = (bx2 - ax) / L, uy = (by2 - ay) / L;
      while (acc < L && streetTrees < 1800) {
        const side = (streetTrees % 2) ? 1 : -1;
        const x = ax + ux * acc - uy * (w / 2 + 4.6) * side;
        const y = ay + uy * acc + ux * (w / 2 + 4.6) * side;
        if (buildingAt(x, y) < 0 && roadClearance(x, y) > 2.6) {
          pts.push([x, y, 0]);
          streetTrees++;
        }
        acc += 30 + (hash2(x, y) * 10);
      }
      acc = Math.max(0, acc - L);
    }
  }

  const quad = (w, h) => {
    const g = new THREE.BufferGeometry();
    const hw = w / 2;
    const pos = [], uvv = [], idx = [];
    for (let q = 0; q < 3; q++) {
      const a = q * Math.PI / 3;
      const cx = Math.cos(a) * hw, cz = Math.sin(a) * hw;
      const b0 = pos.length / 3;
      pos.push(-cx, 0, -cz, cx, 0, cz, cx, h, cz, -cx, h, -cz);
      uvv.push(0, 0, 1, 0, 1, 1, 0, 1);
      idx.push(b0, b0 + 1, b0 + 2, b0, b0 + 2, b0 + 3);
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  };

  const mk = (tex, arr, hgt, wid) => {
    if (!TEX[tex] || !arr.length) return;
    const mat = new THREE.MeshLambertMaterial({
      map: TEX[tex], transparent: false, alphaTest: 0.45, side: THREE.DoubleSide,
      color: '#ffffff',
    });
    const im = new THREE.InstancedMesh(quad(wid, hgt), mat, arr.length);
    const o = new THREE.Object3D();
    const col = new THREE.Color();
    for (let i = 0; i < arr.length; i++) {
      const s = 0.85 + Math.random() * 0.75;
      o.position.set(arr[i][0], Y.green + 0.05, -arr[i][1]);
      o.rotation.set(0, Math.random() * 3.14, 0);
      o.scale.set(s, s, s);
      o.updateMatrix();
      im.setMatrixAt(i, o.matrix);
      const hue = 0.22 + Math.random() * 0.10;
      col.setHSL(hue, 0.10 + Math.random() * 0.18, 0.62 + Math.random() * 0.26);
      im.setColorAt(i, col);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.castShadow = true;
    im.frustumCulled = false;
    root.add(im);
  };

  const half = Math.floor(pts.length / 2);
  mk('tree', pts.slice(0, half), 13, 9.5);
  mk('tree2', pts.slice(half), 10.5, 8);

  /* --- кусты --- */
  const bushPts = [];
  for (let i = 0; i < B.length; i += 2) {
    const b = B[i];
    const c = b._c;
    if (!c) continue;
    const n = 1 + Math.floor(hash2(c[0] * 1.7, c[1] * 0.3) * 3);
    for (let k = 0; k < n; k++) {
      const ang = Math.random() * 6.283, rad = 8 + Math.random() * 18;
      const x = c[0] + Math.cos(ang) * rad, y = c[1] + Math.sin(ang) * rad;
      if (buildingAt(x, y) >= 0) continue;
      if (roadClearance(x, y) < 1.6) continue;
      bushPts.push([x, y]);
      if (bushPts.length > 9000) break;
    }
  }
  if (bushPts.length) {
    const im = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 1),
      new THREE.MeshLambertMaterial({ color: '#57764a' }), bushPts.length);
    const o = new THREE.Object3D();
    const col = new THREE.Color();
    for (let i = 0; i < bushPts.length; i++) {
      o.position.set(bushPts[i][0], Y.green + 0.35, -bushPts[i][1]);
      o.rotation.set(0, Math.random() * 3.14, 0);
      o.scale.set(0.9 + Math.random() * 0.7, 0.7 + Math.random() * 0.45, 0.9 + Math.random() * 0.7);
      o.updateMatrix();
      im.setMatrixAt(i, o.matrix);
      col.setHSL(0.24 + Math.random() * 0.06, 0.30 + Math.random() * 0.18, 0.20 + Math.random() * 0.12);
      im.setColorAt(i, col);
      im.setMatrixAt(i, o.matrix);
      const g2 = 0.85 + Math.random() * 0.3;
      col.setRGB(g2 * 0.92, g2, g2 * 0.82);
      im.setColorAt(i, col);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    root.add(im);
  }
}

/* ================================================================ машины */
function buildCarsBoxes() {
  const root = group('cars');
  state._parkSpots = state._parkSpots || [];
  const spots = state._parkSpots;
  const CAR_COLS = ['#e8e9ec', '#20242a', '#9aa2ab', '#5a6470', '#b8bcc2', '#2f4a6b',
    '#8c2f2f', '#3d5c46', '#c9b28a', '#f0efe9'];

  for (const rd of mapData.roads || []) {
    const w = rd.w || 6;
    if (w < 5.5 || rd.t) continue;
    const pts = rd.p;
    for (let s = 0; s + 1 < pts.length; s++) {
      const a = pts[s], b = pts[s + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 4) continue;
      const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
      const nx = -uy, ny = ux;
      let d = 6;
      while (d < len) {
        if (Math.random() < 0.16) {
          const side = Math.random() < 0.5 ? 1 : -1;
          const off = w / 2 - 1.15;
          const x = a[0] + ux * d + nx * off * side;
          const y = a[1] + uy * d + ny * off * side;
          if (buildingAt(x, y) < 0)
            spots.push([x, y, Math.atan2(uy, ux), CAR_COLS[(Math.random() * CAR_COLS.length) | 0]]);
        }
        d += 7 + Math.random() * 12;
        if (spots.length > 4200) break;
      }
      if (spots.length > 4200) break;
    }
    if (spots.length > 4200) break;
  }

  if (!spots.length) return;
  const geo = new THREE.BoxGeometry(4.5, 1.3, 1.85);
  geo.translate(0, 0.65, 0);
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.35, envMapIntensity: 0.9 });
  const im = new THREE.InstancedMesh(geo, mat, spots.length);
  const cab = new THREE.BoxGeometry(2.3, 0.75, 1.65);
  cab.translate(-0.15, 1.6, 0);
  const im2 = new THREE.InstancedMesh(cab, new THREE.MeshStandardMaterial({
    color: '#22282e', roughness: 0.15, metalness: 0.05, envMapIntensity: 1.0,
  }), spots.length);
  const o = new THREE.Object3D();
  const col = new THREE.Color();
  for (let i = 0; i < spots.length; i++) {
    o.position.set(spots[i][0], Y.road + 0.02, -spots[i][1]);
    o.rotation.set(0, spots[i][2], 0);
    o.scale.setScalar(1);
    o.updateMatrix();
    im.setMatrixAt(i, o.matrix);
    im2.setMatrixAt(i, o.matrix);
    col.set(spots[i][3]);
    im.setColorAt(i, col);
  }
  im.instanceMatrix.needsUpdate = true; im2.instanceMatrix.needsUpdate = true;
  if (im.instanceColor) im.instanceColor.needsUpdate = true;
  im.castShadow = true; im2.castShadow = true;
  root.add(im); root.add(im2);
}


/* ================================================================ дворы */
function buildYards() {
  const root = group('yards');
  state._parkSpots = [];
  const B = mapData.buildings || [];
  const boxes = [], cols = [];
  const sands = [];
  const tmp = new THREE.Object3D();
  const col = new THREE.Color();
  const MAXB = 15000;

  const push = (x, y, z, sx, sy, sz, ry, hex) => {
    if (boxes.length >= MAXB) return;
    tmp.position.set(x, y, z);
    tmp.rotation.set(0, ry || 0, 0);
    tmp.scale.set(sx, sy, sz);
    tmp.updateMatrix();
    boxes.push(tmp.matrix.clone());
    col.set(hex);
    cols.push(col.clone());
  };

  for (let i = 0; i < B.length; i += 1) {
    const b = B[i];
    if (b.k !== 'residential' && b.k !== 'public' && b.k !== 'commercial') continue;
    if (state.deleted.has(i)) continue;
    const c = b._c;
    if (!c) continue;
    const h = b.h || 10;
    const seed = hash2(c[0] * 0.37, c[1] * 0.71);
    const ang = seed * 6.283;
    const rad = 14 + hash2(c[1], c[0]) * 12;
    const bx = c[0] + Math.cos(ang) * rad;
    const by = c[1] + Math.sin(ang) * rad;
    const wx = bx, wz = -by;
    if (buildingAt(bx, by) >= 0) continue;

    // мусорные контейнеры
    if (seed > 0.55) {
      const n = 1 + (seed > 0.85 ? 1 : 0);
      for (let k = 0; k < n; k++) {
        const ox = Math.cos(ang + k * 0.9) * 2.4, oy = Math.sin(ang + k * 0.9) * 2.4;
        push(wx + ox, Y.landuse + 0.62, wz - oy, 1.2, 1.25, 1.7, ang,
          k % 2 ? '#42513f' : '#3c464e');
      }
      // площадка под контейнерами
      push(wx, Y.landuse + 0.03, wz, 5.2, 0.06, 4.4, ang, '#9a988f');
    }

    // детская площадка: песок + качели/горка
    if (seed > 0.42 && h >= 14) {
      const px = c[0] + Math.cos(ang + 2.1) * (rad + 10);
      const py = c[1] + Math.sin(ang + 2.1) * (rad + 10);
      if (buildingAt(px, py) < 0) {
        sands.push([px, py]);
        const r = 5.5;
        push(px + 2.2, Y.landuse + 0.9, -py, 0.18, 1.8, 0.18, 0.4, '#c2b24a');
        push(px - 2.2, Y.landuse + 0.9, -py, 0.18, 1.8, 0.18, 0.4, '#c2b24a');
        push(px, Y.landuse + 1.75, -py, 4.6, 0.16, 0.16, 0.4, '#c2b24a');
        push(px + 0.4, Y.landuse + 1.1, -py + 1.9, 3.4, 0.5, 0.5, 0.4, '#4a86b8'); // горка
        push(px - 0.4, Y.landuse + 1.9, -py - 2.2, 3.2, 0.14, 0.14, 0.4, '#b8544a');
        push(px - 2.0, Y.landuse + 0.55, -py - 2.2, 0.14, 1.1, 0.14, 0.4, '#b8544a');
        push(px + 2.0, Y.landuse + 0.55, -py - 2.2, 0.14, 1.1, 0.14, 0.4, '#b8544a');
      }
    }

    // забор по периметру части дворов
    if (seed > 0.62 && b.p.length >= 5) {
      const ring = b.p;
      let bestI = 0, bestL = 0;
      for (let k = 0; k < ring.length - 1; k++) {
        const l = Math.hypot(ring[k + 1][0] - ring[k][0], ring[k + 1][1] - ring[k][1]);
        if (l > bestL) { bestL = l; bestI = k; }
      }
      const a = ring[bestI], d = ring[bestI + 1];
      const ex = d[0] - a[0], ey = d[1] - a[1];
      const len = Math.hypot(ex, ey);
      if (len > 8) {
        const ux = ex / len, uy = ey / len;
        const nx = -uy, ny = ux;
        const fx = a[0] + ex * 0.5 + nx * 11, fy = a[1] + ey * 0.5 + ny * 11;
        if (buildingAt(fx, fy) < 0) {
          push(fx, Y.landuse + 0.62, -fy, len * 0.9, 1.2, 0.08, Math.atan2(uy, ux), '#8d8a7d');
          const n = Math.floor(len / 3);
          for (let k = 0; k < n; k++) {
            const t = (k + 0.5) / n;
            push(a[0] + ex * t + nx * 11 + ux * 0, Y.landuse + 0.65,
                 -(a[1] + ey * t + ny * 11), 0.12, 1.35, 0.12,
                 Math.atan2(uy, ux), '#6f6d62');
          }
        }
      }
    }

    // припаркованные во дворе машины
    if (seed > 0.3) {
      const n = 1 + Math.floor(hash2(c[1] * 1.3, c[0] * 0.9) * 3);
      for (let k = 0; k < n; k++) {
        const aa = ang + k * 2.1;
        const rr = rad - 2 - k * 2.6;
        const qx = c[0] + Math.cos(aa) * rr, qy = c[1] + Math.sin(aa) * rr;
        if (buildingAt(qx, qy) >= 0) continue;
        state._parkSpots.push([qx, qy, aa + Math.PI / 2,
          ['#e8e9ec', '#20242a', '#9aa2ab', '#5a6470', '#8c2f2f', '#3d5c46'][k % 6]]);
      }
    }
  }

  if (sands.length) {
    const geo = new THREE.CylinderGeometry(1, 1, 0.08, 16);
    const im = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: '#e6d9ae' }), sands.length);
    const o = new THREE.Object3D();
    for (let i = 0; i < sands.length; i++) {
      o.position.set(sands[i][0], Y.landuse + 0.06, -sands[i][1]);
      o.rotation.set(0, 0, 0);
      o.scale.set(5.5, 1, 5.5);
      o.updateMatrix();
      im.setMatrixAt(i, o.matrix);
    }
    im.instanceMatrix.needsUpdate = true;
    im.receiveShadow = true;
    root.add(im);
  }

  if (boxes.length) {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const im = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.75, metalness: 0.1 }), boxes.length);
    for (let i = 0; i < boxes.length; i++) {
      im.setMatrixAt(i, boxes[i]);
      im.setColorAt(i, cols[i]);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.castShadow = true; im.receiveShadow = true;
    root.add(im);
  }
}

/* ================================================================ контактная сеть */
function buildWires() {
  const root = group('wire');
  const polePts = [];
  const wireSeg = [];
  const H = 6.4;

  const lineOf = (pts, off, y) => {
    let acc = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.5) continue;
      const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
      const n = Math.max(1, Math.round(len / 7));
      let prev = null;
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const x = a[0] + (b[0] - a[0]) * t + nx * off;
        const z = a[1] + (b[1] - a[1]) * t + ny * off;
        const dist = acc + len * t;
        const sag = 0.26 * Math.abs(Math.sin(Math.PI * (dist % 32) / 32));   // провес между опорами
        const cur = [x, y - sag, -z];
        if (prev) wireSeg.push(prev[0], prev[1], prev[2], cur[0], cur[1], cur[2]);
        prev = cur;
      }
      acc += len;
    }
  };

  const stepAlong = (pts, step, cb) => {
    let carry = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      let a = pts[i], b = pts[i + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.4) continue;
      const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
      let d = carry;
      while (d < len) {
        cb([a[0] + ux * d, a[1] + uy * d], ux, uy, len);
        d += step;
      }
      carry = d - len;
    }
  };

  wirePoles.length = 0;
  const polePtsWide = [];
  const corridors = [];
  const welded = weldCorridors(mapData.trolley || []);
  if (QS.get('debug')) console.log('контактная сеть: ниток', welded.before, '→', welded.after, ', швов', welded.joins);
  for (const t of welded.corridors) corridors.push({ p: t.p, w: t.w || 9, both: false });
  for (const t of (mapData.tram || [])) corridors.push({ p: t.p, w: 9, both: true });
  if (!corridors.length) return;

  for (const c of corridors) {
    lineOf(c.p, 0.75, H);
    lineOf(c.p, -0.75, H);
    stepAlong(c.p, 32, (p, ux, uy, len) => {
      const nx = -uy, ny = ux;
      const sides = c.both ? [1, -1] : [(polePts.length % 2) ? 1 : -1];
      /* Опору ставим не по «ширине нитки провода» из OSM (она часто больше реальной
       * проезжей части и столбы оказывались на асфальте), а по настоящей дороге:
       * находим ближайшую дорогу и отступаем от её оси на половину ширины + 1,2 м. */
      const road = nearestRoadInfo(p[0], p[1]);
      for (const side of sides) {
        // опора ставится сбоку от дороги: отходим от оси, пока не окажемся за бордюром
        const pl = polePlacement(p, ux, uy, side, c.w, road, nearestRoadInfo);
        if (pl.skip) continue;                     // на перекрёстке ставить некуда — пропускаем
        const px = pl.x, py = pl.y;
        (pl.wide ? polePtsWide : polePts).push([px, py]);
        wirePoles.push([px, py, ux, uy, side, pl.w]);
        wireSeg.push(px, H + 2.2, -py, px, H, -py);
        wireSeg.push(px, H, -py, p[0] + nx * 0.75 * side, H, -(p[1] + ny * 0.75 * side));
        wireSeg.push(px, H, -py, p[0] - nx * 0.75 * side, H, -(p[1] - ny * 0.75 * side));
      }
    });
  }

  const o = new THREE.Object3D();
  const placePoles = (list, geo, yBase) => {
    if (!list.length) return;
    const im = new THREE.InstancedMesh(geo, M.pole, list.length);
    for (let i = 0; i < list.length; i++) {
      o.position.set(list[i][0], yBase, -list[i][1]);
      o.rotation.set(0, 0, 0); o.scale.setScalar(1); o.updateMatrix();
      im.setMatrixAt(i, o.matrix);
    }
    im.instanceMatrix.needsUpdate = true;
    im.castShadow = true;
    root.add(im);
  };
  if (polePts.length) {
    const geo = new THREE.CylinderGeometry(0.1, 0.15, 8.6, 6);
    geo.translate(0, 4.3, 0);
    placePoles(polePts, geo, Y.walk);
  }
  if (polePtsWide.length) {
    // металлическая ферма для широких проспектов
    const parts = [];
    for (const sx of [-0.45, 0.45]) {
      const g1 = new THREE.BoxGeometry(0.14, 9.4, 0.14);
      g1.translate(sx, 4.7, 0);
      parts.push(g1);
    }
    for (let k = 0; k < 6; k++) {
      const g2 = new THREE.BoxGeometry(0.98, 0.1, 0.1);
      g2.translate(0, 0.9 + k * 1.55, 0);
      parts.push(g2);
      const g3 = new THREE.BoxGeometry(0.1, 0.1, 0.1);
      g3.translate(0, 0.9 + k * 1.55, 0);
      parts.push(g3);
    }
    const base = new THREE.BoxGeometry(1.5, 0.5, 1.5);
    base.translate(0, 0.25, 0);
    parts.push(base);
    const truss = mergeGeometries(parts, false);
    placePoles(polePtsWide, truss, Y.walk - 0.1);
  }
  // фундаменты
  const allPoles = polePts.concat(polePtsWide);
  if (allPoles.length) {
    const fg = new THREE.BoxGeometry(0.75, 0.45, 0.75);
    fg.translate(0, 0.22, 0);
    const fmat = new THREE.MeshStandardMaterial({ color: '#a9a49a', roughness: 0.95, metalness: 0.0 });
    const fim = new THREE.InstancedMesh(fg, fmat, allPoles.length);
    for (let i = 0; i < allPoles.length; i++) {
      o.position.set(allPoles[i][0], Y.walk - 0.02, -allPoles[i][1]);
      o.rotation.set(0, 0, 0); o.scale.setScalar(1); o.updateMatrix();
      fim.setMatrixAt(i, o.matrix);
    }
    fim.instanceMatrix.needsUpdate = true;
    fim.receiveShadow = true;
    root.add(fim);
  }
  const wg = new THREE.BufferGeometry();
  wg.setAttribute('position', new THREE.Float32BufferAttribute(wireSeg, 3));
  root.add(new THREE.LineSegments(wg, M.wire));
}

/* стрелки и пересечения контактной сети */
function buildSwitches() {
  const pts = [];
  const trolley = mapData.trolley || [];
  for (let i = 0; i < trolley.length; i++) {
    for (let j = i + 1; j < trolley.length; j++) {
      const A = trolley[i].p, B = trolley[j].p;
      for (let a = 0; a + 1 < A.length; a += 2) {
        for (let b = 0; b + 1 < B.length; b += 2) {
          const d = Math.hypot(A[a][0] - B[b][0], A[a][1] - B[b][1]);
          if (d < 9 && !pts.some(q => Math.hypot(q[0] - A[a][0], q[1] - A[a][1]) < 60)) {
            pts.push([A[a][0], A[a][1], Math.atan2(B[b + 1][1] - B[b][1], B[b + 1][0] - B[b][0])]);
          }
        }
      }
      if (pts.length > 40) break;
    }
    if (pts.length > 40) break;
  }
  if (!pts.length) return;
  const root = G.wire || group('wire');
  const boxGeo = new THREE.BoxGeometry(0.55, 0.34, 0.42);
  const mat = new THREE.MeshStandardMaterial({ color: '#2f3438', roughness: 0.55, metalness: 0.5 });
  const im = new THREE.InstancedMesh(boxGeo, mat, pts.length);
  const o = new THREE.Object3D();
  const seg = [];
  for (let i = 0; i < pts.length; i++) {
    const [x, y, ang] = pts[i];
    o.position.set(x, 6.62, -y);
    o.rotation.set(0, ang, 0);
    o.scale.setScalar(1);
    o.updateMatrix();
    im.setMatrixAt(i, o.matrix);
    // короткие «усы» стрелки
    for (const d of [-1, 1]) {
      const dx = Math.cos(ang) * d * 2.2, dy = Math.sin(ang) * d * 2.2;
      seg.push(x, 6.4, -y, x + dx, 6.4, -(y + dy));
    }
  }
  im.instanceMatrix.needsUpdate = true;
  im.castShadow = true;
  root.add(im);
  const g2 = new THREE.BufferGeometry();
  g2.setAttribute('position', new THREE.Float32BufferAttribute(seg, 3));
  root.add(new THREE.LineSegments(g2, M.wire));
}


/* ---------------------------------------------------------------- троллейбусное депо №2 */
const DEPOT = { x: 1672, y: 3661, placed: false };   // Свердловский тракт, 9а (55.227889, 61.377293)

function trolleybusMesh(color) {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.4, metalness: 0.35 });
  const glassMat = new THREE.MeshStandardMaterial({ color: '#1d2a35', roughness: 0.1, metalness: 0.2 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(12, 2.5, 2.55), bodyMat);
  body.position.y = 1.75;
  g.add(body);
  const glass = new THREE.Mesh(new THREE.BoxGeometry(11.2, 1.0, 2.6), glassMat);
  glass.position.y = 2.3;
  g.add(glass);
  const skirt = new THREE.Mesh(new THREE.BoxGeometry(11.8, 0.5, 2.4),
    new THREE.MeshStandardMaterial({ color: '#2c3138', roughness: 0.8 }));
  skirt.position.y = 0.6;
  g.add(skirt);
  for (const sx of [-4.2, 4.2]) for (const sz of [-1.1, 1.1]) {
    const w = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.3, 10),
      new THREE.MeshStandardMaterial({ color: '#15181c', roughness: 0.9 }));
    w.rotation.x = Math.PI / 2;
    w.position.set(sx, 0.5, sz);
    g.add(w);
  }
  // штанги токосъёма
  for (const sz of [-0.45, 0.45]) {
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 4.2, 6),
      new THREE.MeshStandardMaterial({ color: '#3c4248', roughness: 0.5, metalness: 0.6 }));
    rod.position.set(-2.6, 4.3, sz);
    rod.rotation.z = 0.55;
    g.add(rod);
  }
  return g;
}

function buildDepot() {
  const root = group('depot');
  let x = DEPOT.x, y = DEPOT.y;
  // ищем свободную площадку рядом с реальной точкой депо
  if (roadClearance(x, y) < 34 || buildingAt(x, y) >= 0) {
    let found = false;
    for (let r = 40; r <= 220 && !found; r += 25) {
      for (let a = 0; a < 12; a++) {
        const ang = a * Math.PI / 6;
        const cx = DEPOT.x + Math.cos(ang) * r, cy = DEPOT.y + Math.sin(ang) * r;
        if (roadClearance(cx, cy) > 34 && buildingAt(cx, cy) < 0) { x = cx; y = cy; found = true; break; }
      }
    }
  }
  const shedMat = new THREE.MeshStandardMaterial({ color: '#8d949c', roughness: 0.7, metalness: 0.25 });
  const roofMat = new THREE.MeshStandardMaterial({ color: '#6d747c', roughness: 0.8 });
  // ангар
  DEPOT.x = x; DEPOT.y = y; DEPOT.placed = true;
  const shed = new THREE.Mesh(new THREE.BoxGeometry(48, 9, 20), shedMat);
  shed.position.set(x, Y.walk + 4.5, -y);
  shed.castShadow = true; shed.receiveShadow = true;
  root.add(shed);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(50, 0.5, 22), roofMat);
  roof.position.set(x, Y.walk + 9.2, -y);
  roof.castShadow = true;
  root.add(roof);
  // ворота
  const gateMat = new THREE.MeshStandardMaterial({ color: '#3f4650', roughness: 0.6, metalness: 0.4 });
  for (let i = 0; i < 5; i++) {
    const gate = new THREE.Mesh(new THREE.BoxGeometry(7, 6, 0.3), gateMat);
    gate.position.set(x - 20 + i * 10, Y.walk + 3, -y + 10.2);
    root.add(gate);
  }
  // забор по периметру
  const fenceMat = new THREE.MeshStandardMaterial({ color: '#7d858c', roughness: 0.8, metalness: 0.3 });
  const W2 = 36, D2 = 32;
  for (const [dx, dz, w, d] of [[0, -D2, W2 * 2, 0.12], [0, D2, W2 * 2, 0.12], [-W2, 0, 0.12, D2 * 2], [W2, 0, 0.12, D2 * 2]]) {
    const f = new THREE.Mesh(new THREE.BoxGeometry(w || 0.12, 2.0, d || 0.12), fenceMat);
    f.position.set(x + dx, Y.walk + 1.0, -(y + dz));
    root.add(f);
  }
  // троллейбусы на площадке
  const colors = ['#f0f2f4', '#e8ebee', '#dfe4e8', '#f4f6f8'];
  let k = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 4; j++) {
      const tb = trolleybusMesh(colors[(k++) % colors.length]);
      tb.position.set(x - 24 + j * 9.5, Y.walk, -(y + 16 + i * 6.4));
      tb.rotation.y = Math.PI / 2;
      root.add(tb);
    }
  }
  return root;
}


/* ================================================================ коллизии и вождение */
// физика живёт в web/drive.js (чистая математика, её же гоняют тесты scripts/test_drive.mjs)
const DRIVE = createDrive();
const PHYS = { count: 0, boxes: 0, bus: null, driving: false, speed: 0, x: 0, z: 0, heading: 0 };

function physBoxMap(x, y, hw, hh) { DRIVE.addMapBox(x, y, hw, hh); }

function buildColliders() {
  DRIVE.clear();
  // здания
  let bi = -1;
  for (const b of mapData.buildings || []) {
    bi++;
    if (state.deleted.has(bi)) continue;
    if ((b.h || 0) < 2.2) continue;
    const ring = b.p;
    if (!ring || ring.length < 3) continue;
    let minx = 1e18, maxx = -1e18, miny = 1e18, maxy = -1e18;
    for (const q of ring) {
      if (q[0] < minx) minx = q[0]; if (q[0] > maxx) maxx = q[0];
      if (q[1] < miny) miny = q[1]; if (q[1] > maxy) maxy = q[1];
    }
    DRIVE.addPolyMap(ring);
  }
  // стволы деревьев (по ним нельзя проехать)
  for (const t of ((meta && meta.trees) || [])) physBoxMap(t[0], t[1], 0.45, 0.45);
  // опоры контактной сети и фонари
  for (const p of wirePoles) physBoxMap(p[0], p[1], 0.35, 0.35);
  for (const p of lampPositions) physBoxMap(p[0], p[1], 0.3, 0.3);
  // светофоры, остановки, депо
  for (const p of LIGHT_MASTS) physBoxMap(p[0], p[1], 0.3, 0.3);
  for (const p of STOP_POINTS) physBoxMap(p[0], p[1], 2.6, 1.4);
  if (DEPOT.placed) physBoxMap(DEPOT.x, DEPOT.y, 25, 11);
  PHYS.count = DRIVE.count;
  PHYS.boxes = DRIVE.boxes;
  if (QS.get('debug')) console.log('коллайдеры: боксов', DRIVE.boxes, 'записей', DRIVE.count, 'ячеек', DRIVE.grid.size);
}

function busBlocked(x, z, heading) { return DRIVE.blocked(x, z, heading); }

function startDrive() {
  // если выбранный маршрут уходит в район, которого нет на карте, — догружаем и перезапускаемся
  if (ROUTE && ensureQuadrantsForRoute(ROUTE)) return;
  if (!PHYS.count) buildColliders();
  PHYS.driving = true;
  if (!PHYS.bus) {
    const bus = trolleybusMesh('#f2f4f6');
    bus.scale.setScalar(1.0);
    scene.add(bus);
    PHYS.bus = bus;
  }
  // старт: ближайшая широкая дорога к центру
  let sx = 0, sy = 0, best = 1e18;
  for (const rd of mapData.roads || []) {
    const w = rd.w || 6;
    if (w < 12) continue;
    const p = rd.p[Math.floor(rd.p.length / 2)];
    const d = p[0] * p[0] + p[1] * p[1];
    if (d < best) { best = d; sx = p[0]; sy = p[1]; }
  }
  if (ROUTE_SESSION) { startRouteFromHere(); }
  else DRIVE.reset(sx, -sy, Math.PI / 2);      // курс на восток вдоль улицы
  PHYS.x = DRIVE.x; PHYS.z = DRIVE.z; PHYS.heading = DRIVE.heading; PHYS.speed = 0;
  PHYS.bus.visible = true;
  if (!PAD) PAD = createDrivePad(document.body);
  PAD.setVisible(true);
  PAD.reset();
  loadPlayerModel();                       // GLB вместо процедурного корпуса (если есть)
  controls.enabled = false;
  if (QS.get('debug')) console.log('вождение: старт', Math.round(PHYS.x), Math.round(PHYS.z), 'коллайдеров', PHYS.count);
  document.body.classList.add('drive');
  document.body.classList.remove('panel-open');
  // за рулём убираем с экрана лишнее: названия улиц, подсказки, панель слоёв
  for (const name of ['labels']) if (G[name]) { G[name].userData.wasVisible = G[name].visible; G[name].visible = false; }
  const hud = $('drivehud');
  if (hud) hud.style.display = 'block';
  const btn = $('drive');
  if (btn) btn.classList.add('on');
  const ctaIn = $('drive-cta');
  if (ctaIn) { ctaIn.classList.add('on'); ctaIn.textContent = '🚍 Выйти из-за руля'; }
  flash('Руль слева (1,5 оборота), газ и тормоз справа · W/S, A/D тоже работают · C — кабина · L — свет · P — дворники · Esc — выйти');
  if (ROUTE) startShift();
  maybeShowHelp();
}

function stopDrive() {
  AUDIO.setSpeed(0, false);
  if (TRIP) endShift();
  clearAiTrolleys();
  PHYS.driving = false;
  document.body.classList.remove('drive', 'panel-open', 'cabin');
  for (const name of ['labels']) if (G[name] && G[name].userData.wasVisible) G[name].visible = true;
  CABIN = false;
  if (PAD) { PAD.reset(); PAD.setVisible(false); }
  if (RIG) { RIG.setDoors(false); RIG.setBrake(false); RIG.setOnWire(true); }
  if (PHYS.bus) PHYS.bus.visible = false;
  controls.enabled = true;
  const hud = $('drivehud');
  if (hud) hud.style.display = 'none';
  const btn = $('drive');
  if (btn) btn.classList.remove('on');
  const ctaOut = $('drive-cta');
  if (ctaOut) { ctaOut.classList.remove('on'); ctaOut.textContent = '🚍 За руль'; }
}

let hitFlashT = 0;
function onBusHit() {
  const now = performance.now();
  if (now - hitFlashT < 600) return;          // не спамим
  hitFlashT = now;
  AUDIO.thud(Math.min(1, Math.abs(PHYS.speed) / 12));
  const hud = $('drivehud');
  if (hud) {
    hud.classList.add('hit');
    setTimeout(() => hud.classList.remove('hit'), 320);
  }
}

function updateDrive(dt) {
  if (!PHYS.driving) return;
  // токоприёмники: без провода тяги нет
  const wireD = trolleyDist(PHYS.x, -PHYS.z);
  const onWire = wireD < 4.2;
  if (onWire !== PHYS.onWire) {
    PHYS.onWire = onWire;
    if (!onWire) { AUDIO.wireAlarm(); if (QS.get('debug')) console.log('сход токоприёмников, до провода', wireD.toFixed(1), 'м'); }
  }
  if (PAD) PAD.update(dt);
  const kbLeft = keys.has('KeyA') || keys.has('ArrowLeft');
  const kbRight = keys.has('KeyD') || keys.has('ArrowRight');
  // руль: клавиши дают полный ход, накладка — аналоговый (uiSteer > 0 — вправо)
  const uiSteer = kbLeft ? -1 : kbRight ? 1 : (PAD ? PAD.input.steer : 0);
  const input = {
    gas: ((keys.has('KeyW') || keys.has('ArrowUp') || (PAD && PAD.input.gas)) && onWire),
    brake: keys.has('KeyS') || keys.has('ArrowDown') || (PAD && PAD.input.brake) ? 1 : 0,
    left: uiSteer < -0.08,
    right: uiSteer > 0.08,
    steer: -uiSteer,                      // в физике положительный steer — влево
    boost: keys.has('ShiftLeft') || keys.has('ShiftRight'),
  };
  // сцепление: зимой скользко, на посыпанной полосе — лучше
  const gripTarget = weatherSnow
    ? (WINTER && WINTER.state.active !== undefined && GRITTER && GRITTER.visible
        ? WINTER.gripAt(PHYS.x, -PHYS.z, ICE_GRIP) : ICE_GRIP)
    : 1;
  GRIP_CUR += (gripTarget - GRIP_CUR) * Math.min(1, dt * 4);
  DRIVE.setGrip(GRIP_CUR);

  const hitsBefore = DRIVE.hits;
  const st = DRIVE.step(dt, input);
  DBG.dt = dt; DBG.frames++; DBG.gas = !!input.gas; DBG.driveSpeed = DRIVE.speed;
  AUDIO.setSpeed(st.speed, true);
  AUDIO.setBrake(!!input.brake && Math.abs(st.speed) > 0.3);
  PHYS.x = st.x; PHYS.z = st.z; PHYS.speed = st.speed; PHYS.heading = DRIVE.heading;
  if (DRIVE.hits > hitsBefore) onBusHit();

  const bus = PHYS.bus;
  const groundY = TERR ? TERR.heightWorld(PHYS.x, PHYS.z) : 0;
  const lift = RIG ? (PHYS.modelLift || 0) : 0;      // у GLB колёса на нуле после подъёма
  bus.position.set(PHYS.x, Y.road + 0.02 + groundY + lift, PHYS.z);
  // модель смотрит носом в −Z, процедурный корпус — в +Z: формулы разные, чтобы не «отзеркалить» ход
  if (RIG) bus.rotation.y = headingToYaw(PHYS.heading);
  else bus.rotation.y = -PHYS.heading;          // корпус-заглушка: длина по оси X

  if (RIG) {
    RIG.setSpeed(PHYS.speed);
    RIG.setSteer(uiSteer);
    // руль в салоне крутится на тот же угол, что и руль на экране (1,5 оборота в каждую сторону)
    if (RIG.setWheelAngle) RIG.setWheelAngle(steerWheelAngle(uiSteer));
    RIG.setOnWire(onWire);
    RIG.setBrake(!!input.brake && Math.abs(st.speed) > 0.3);
    RIG.setDoors(!!(ROUTE_SESSION && ROUTE_SESSION.state.doors > 0));
    RIG.update(dt);
  }
  if (CABIN && RIG && RIG.cameraNode) {
    // вид из кабины: берём якорь Camera_Driver из модели (нос в −Z, водитель слева)
    // ближняя плоскость отсечения уменьшается, иначе салон и руль (они ближе 3 м) не видны
    if (camera.near !== 0.08) { camera.near = 0.08; camera.updateProjectionMatrix(); }
    RIG.cameraNode.getWorldPosition(_camPos);
    RIG.cameraNode.getWorldQuaternion(_camQuat);
    camera.position.lerp(_camPos, Math.min(1, dt * 9));
    camera.quaternion.slerp(_camQuat, Math.min(1, dt * 9));
    controls.target.set(_camPos.x + Math.cos(PHYS.heading) * 6, _camPos.y - 0.3,
                        _camPos.z + Math.sin(PHYS.heading) * 6);
  } else {
    // камера «из-за кабины»: ближе и ниже прежней, чтобы дорога была видна, а не крыша
    if (camera.near !== 3.0) { camera.near = 3.0; camera.updateProjectionMatrix(); }
    const camDist = CAM_DIST, camH = CAM_HEIGHT;
    const tx = PHYS.x - Math.cos(PHYS.heading) * camDist;
    const tz = PHYS.z - Math.sin(PHYS.heading) * camDist;
    const camGround = TERR ? TERR.heightWorld(tx, tz) : 0;
    const want = new THREE.Vector3(tx, camH + camGround, tz);
    if (CAM_SNAP) { camera.position.copy(want); CAM_SNAP = false; }
    else camera.position.lerp(want, Math.min(1, dt * 3.6));
    const look = new THREE.Vector3(PHYS.x + Math.cos(PHYS.heading) * 7, 2.6 + groundY,
                                   PHYS.z + Math.sin(PHYS.heading) * 7);
    camera.lookAt(look);
    controls.target.set(look.x, 0, look.z);
  }

  const sp = $('drivespeed');
  if (sp) sp.textContent = Math.round(Math.abs(PHYS.speed) * 3.6);
  const wq = $('drivewire');
  if (wq) {
    wq.textContent = onWire ? '⚡ на проводе' : '⚠ нет провода';
    wq.style.color = onWire ? '#7ad19b' : '#ff6b60';
  }
  if (TRIP) {
    TRIP_CLOCK += dt;                            // часы смены
    const m = Math.floor(TRIP_CLOCK / 300);       // табло перерисовываем раз в 5 минут
    if (m !== BOARD_MIN && STOP_INFO.length) { BOARD_MIN = m; refreshStopBoards(); }
  }
  updateWinter(dt);
  updateAiTrolleys(dt);
  updateRouteHud(dt);
  if (TRIP && ROUTE_SESSION) {
    const hitsNow = DRIVE.hits;
    TRIP.update(dt, {
      speed: PHYS.speed,
      doors: ROUTE_SESSION.state.doors > 0,
      stopIndex: ROUTE_SESSION.state.stopIndex,
      offRoute: ROUTE_SESSION.state.offRoute,
      onWire,
      collision: hitsNow > _lastHits,
      finished: ROUTE_SESSION.state.done,
    });
    _lastHits = hitsNow;
  }
  updateDash();
}

/* ================================================================ названия улиц */
function buildLabels() {
  const root = group('labels');
  const byName = new Map();
  for (const rd of mapData.roads || []) {
    if (!rd.n) continue;
    let len = 0;
    for (let i = 1; i < rd.p.length; i++) len += Math.hypot(rd.p[i][0] - rd.p[i - 1][0], rd.p[i][1] - rd.p[i - 1][1]);
    const cur = byName.get(rd.n) || { len: 0, p: null, best: 0 };
    if (len > cur.best) { cur.best = len; cur.p = rd.p[Math.floor(rd.p.length / 2)]; }
    cur.len += len;
    byName.set(rd.n, cur);
  }
  const list = [...byName.entries()].sort((a, b) => b[1].len - a[1].len).slice(0, 46);
  for (const [name, info] of list) {
    if (!info.p) continue;
    const cv = document.createElement('canvas');
    cv.width = 512; cv.height = 128;
    const g = cv.getContext('2d');
    g.font = '600 58px system-ui, Arial, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 10; g.strokeStyle = 'rgba(12,18,24,.85)';
    g.strokeText(name, 256, 66);
    g.fillStyle = '#f4f7fa';
    g.fillText(name, 256, 66);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = MAX_ANISO;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tex, transparent: true, depthWrite: false, depthTest: true,
      sizeAttenuation: false,
    }));
    sp.position.set(info.p[0], 14, -info.p[1]);
    sp.scale.set(0.115, 0.029, 1);
    sp.userData.lbl = true;
    root.add(sp);
  }
}

/* ================================================================ правки: дороги */
function rebuildUserRoads() {
  let g = G.userroads;
  if (!g) { g = new THREE.Group(); scene.add(g); G.userroads = g; }
  while (g.children.length) {
    const c = g.children.pop();
    c.geometry.dispose();
    g.remove(c);
  }
  for (const rd of state.userRoads) {
    if (rd.pts.length < 2) continue;
    const w = Math.max(2.5, rd.lanes * 3.6);
    const geo = ribbonGeo(rd.pts, w / 2);
    if (!geo) continue;
    geo.translate(0, Y.road + 0.06, 0);
    const m = new THREE.Mesh(geo, flatMat('asphalt', '#9c9b97', { roughness: 0.9, factor: OFF.road }));
    m.receiveShadow = true;
    g.add(m);
    const cg1 = ribbonGeo(offsetPts(rd.pts, w / 2 + 0.1), 0.09);
    const cg2 = ribbonGeo(offsetPts(rd.pts, -(w / 2 + 0.1)), 0.09);
    for (const cg of [cg1, cg2]) {
      if (!cg) continue;
      cg.translate(0, Y.curb + 0.01, 0);
      g.add(new THREE.Mesh(cg, flatMat('concrete', '#e0ddd4', { factor: OFF.curb })));
    }
    if (rd.lanes > 1) {
      const lg = ribbonGeo(rd.pts, 0.08);
      if (lg) { lg.translate(0, Y.marks + 0.01, 0); g.add(new THREE.Mesh(lg, M.marks)); }
    }
  }
}

/* ================================================================ сохранение */
const SAVE_KEY = 'citymap_edits_v1';
function saveEdits() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({
      d: [...state.deleted],
      t: [...state.tex.entries()],
      r: state.userRoads.map(r => [r.pts.map(p => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]), r.lanes]),
      p: state.poles.map(p => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]),
      w: state.wires,
    }));
  } catch (e) { }
}
function loadEdits() {
  try {
    if (new URLSearchParams(location.search).get('reset')) {
      localStorage.removeItem(SAVE_KEY);
      return;
    }
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return;
    const o = JSON.parse(raw);
    for (const i of o.d || []) state.deleted.add(i);
    for (const [i, n] of o.t || []) state.tex.set(i, n);
    state.userRoads = (o.r || []).map(([pts, lanes]) => ({ pts, lanes }));
    state.poles = o.p || [];
    state.wires = o.w || [];
  } catch (e) { }
}

/* ================================================================ камера и ввод */
import { OrbitControls } from 'three/addons/OrbitControls.js';

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = 1.535;
controls.minDistance = 25;
controls.maxDistance = 12000;
controls.screenSpacePanning = false;
controls.zoomSpeed = 0.9;
controls.rotateSpeed = 0.65;

let viewCenter = new THREE.Vector3(0, 0, 0);
let viewRadius = 3800;

function applyPreset(name) {
  const c = viewCenter, r = viewRadius;
  if (name === 'top') {
    camera.position.set(c.x + 1, r * 1.55, c.z + 1);
    controls.target.copy(c);
  } else if (name === 'street') {
    camera.position.set(c.x + r * 0.28, 120, c.z + r * 0.5);
    controls.target.set(c.x + r * 0.1, 40, c.z - r * 0.12);
  } else {
    camera.position.set(c.x + r * 0.09, r * 0.19, c.z + r * 0.30);
    controls.target.copy(c);
  }
  controls.update();
}

/* WASD / стрелки — полёт по плоскости */
const keys = new Set();
addEventListener('keydown', e => {
  keys.add(e.code);
  if (e.code === 'Escape') {
    if (document.body.classList.contains('modal-open')) { closeModal(); return; }
    if (PHYS.driving) stopDrive(); cancelRoad(); deselect();
  }
  if (e.code === 'KeyL' && PHYS.driving && RIG) {
    PHYS.headlights = !PHYS.headlights;
    RIG.setHeadlights(PHYS.headlights);
    flash(PHYS.headlights ? 'Фары включены' : 'Фары выключены');
  }
  if (e.code === 'KeyP' && PHYS.driving && RIG) {
    PHYS.wipers = !PHYS.wipers;
    RIG.setWipers(PHYS.wipers);
    flash(PHYS.wipers ? 'Дворники включены' : 'Дворники выключены');
  }
  if (e.code === 'KeyC' && PHYS.driving) {
    CABIN = !CABIN;
    flash(CABIN ? 'Вид из кабины — C, чтобы вернуться' : 'Вид снаружи — C, кабина');
  }
});
addEventListener('keyup', e => keys.delete(e.code));

function flyStep(dt) {
  const boost = (keys.has('ShiftLeft') || keys.has('ShiftRight')) ? 4.5 : 1;
  const speed = Math.max(60, camera.position.distanceTo(controls.target)) * 0.9 * boost * dt;
  let fx = 0, fz = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) fz -= 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) fz += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) fx -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) fx += 1;
  if (keys.has('KeyE')) { camera.position.y += speed * 0.6; controls.target.y += speed * 0.6; }
  if (keys.has('KeyQ')) { camera.position.y -= speed * 0.6; controls.target.y -= speed * 0.6; }
  if (!fx && !fz) return;
  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  dir.y = 0; dir.normalize();
  const right = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
  const mv = new THREE.Vector3().addScaledVector(dir, -fz).addScaledVector(right, fx).multiplyScalar(speed);
  camera.position.add(mv);
  controls.target.add(mv);
}

/* ================================================================ выбор / инструменты */
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const pickPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(40000, 40000).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ visible: false })
);
pickPlane.position.y = Y.landuse;
scene.add(pickPlane);

const roadPreview = new THREE.Line(
  new THREE.BufferGeometry(),
  new THREE.LineBasicMaterial({ color: '#ffb454', depthTest: false })
);
roadPreview.frustumCulled = false;
roadPreview.renderOrder = 999;
scene.add(roadPreview);

let roadPts = [];
let selBox = null;

function screenToNdC(ev) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  return ndc;
}

function groundPoint(ev) {
  raycaster.setFromCamera(screenToNdC(ev), camera);
  const hit = raycaster.intersectObject(pickPlane, false)[0];
  if (!hit) return null;
  return [hit.point.x, -hit.point.z];
}

function updateRoadPreview() {
  if (!roadPts.length) { roadPreview.visible = false; return; }
  const arr = [];
  for (const p of roadPts) arr.push(p[0], Y.road + 0.4, -p[1]);
  roadPreview.geometry.dispose();
  roadPreview.geometry = new THREE.BufferGeometry();
  roadPreview.geometry.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
  roadPreview.visible = true;
}

function cancelRoad() {
  roadPts = [];
  updateRoadPreview();
}

function finishRoad() {
  const clean = [];
  for (const p of roadPts) {
    const last = clean[clean.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 2.0) clean.push(p);
  }
  roadPts = clean;
  if (roadPts.length >= 2) {
    state.userRoads.push({ pts: roadPts.slice(), lanes: state.lanes });
    $('roadw').textContent = (state.lanes * 3.6).toFixed(1);
    rebuildUserRoads();
    saveEdits();
    flash('Дорога добавлена: ' + state.lanes + ' полос');
  }
  cancelRoad();
}

function selectBuilding(i) {
  state.selected = i;
  const box = $('selbox');
  if (i < 0) { box.style.display = 'none'; if (selBox) { scene.remove(selBox); selBox = null; } return; }
  const b = mapData.buildings[i];
  const lv = Math.max(1, Math.round((b.h - 0.8) / 3));
  $('selinfo').innerHTML = '<b>' + (b.n || 'Здание') + '</b><br>' + b.k + ' · ' + lv +
    ' эт. · ' + b.h.toFixed(1) + ' м · ' + Math.round(Math.abs(polyArea(b.p))) + ' м²';
  const sel = $('seltex');
  sel.innerHTML = '';
  for (const f of FACADE_ALL) {
    const o = document.createElement('option');
    o.value = f; o.textContent = f.replace('facade_', '');
    if (f === facadeNameFor(b, i)) o.selected = true;
    sel.appendChild(o);
  }
  box.style.display = 'block';
  // подсветка контура
  if (selBox) scene.remove(selBox);
  const g = new THREE.BufferGeometry();
  const arr = [];
  for (let k = 0; k < b.p.length; k++) {
    const p = b.p[k], q = b.p[(k + 1) % b.p.length];
    arr.push(p[0], Y.base + b.h + 1.2, -p[1], q[0], Y.base + b.h + 1.2, -q[1]);
    arr.push(p[0], Y.base + 0.5, -p[1], q[0], Y.base + 0.5, -q[1]);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
  selBox = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: '#ffb454', depthTest: false }));
  selBox.renderOrder = 998;
  scene.add(selBox);
}

function deselect() { selectBuilding(-1); }

function polyArea(ring) {
  let a = 0;
  for (let i = 1; i < ring.length; i++) a += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1];
  return a / 2;
}

let hintTimer = 0;
function flash(msg) {
  const h = $('hint');
  if (!h.dataset.orig) h.dataset.orig = h.innerHTML;
  h.innerHTML = '<span>' + msg + '</span>';
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => { h.innerHTML = h.dataset.orig; }, 2600);
}

/* клики */
let downPos = null;
renderer.domElement.addEventListener('pointerdown', e => { downPos = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', e => {
  if (!downPos) return;
  const moved = Math.hypot(e.clientX - downPos[0], e.clientY - downPos[1]);
  downPos = null;
  if (moved > 6) return;
  if (e.button !== 0) return;

  if (state.tool === 'road') {
    const p = groundPoint(e);
    if (!p) return;
    roadPts.push(p);
    updateRoadPreview();
    return;
  }
  if (state.tool === 'pole') {
    const p = groundPoint(e);
    if (!p) return;
    state.poles.push(p);
    rebuildUserNetwork();
    flash('Столб поставлен (' + state.poles.length + ')');
    return;
  }
  if (state.tool === 'wire') {
    const p = groundPoint(e);
    if (!p) return;
    let idx = nearestUserPole(p[0], p[1], 16);
    if (idx < 0) {
      state.poles.push(p);
      idx = state.poles.length - 1;
      buildUserPoles();
      saveEdits();
    }
    if (state.pendingPole === null || state.pendingPole === undefined) {
      state.pendingPole = idx;
      flash('Опора выбрана — кликните вторую, чтобы натянуть пролёт');
    } else if (state.pendingPole === idx) {
      state.pendingPole = null;
      flash('Отменено');
    } else {
      state.wires.push([state.pendingPole, idx]);
      state.pendingPole = null;
      rebuildUserNetwork();
      flash('Пролёт контактной сети добавлен');
    }
    return;
  }
  if (state.tool === 'del') {
    raycaster.setFromCamera(screenToNdC(e), camera);
    raycaster.params.Line.threshold = 2.2;
    const userObjs = [];
    if (G.userpoles) userObjs.push(G.userpoles);
    if (G.userwires) userObjs.push(G.userwires);
    let hit = raycaster.intersectObjects(userObjs, true)[0];
    if (!hit && G.buildings) hit = raycaster.intersectObjects([G.buildings], true)[0];
    if (!hit) { flash('Ничего не выбрано'); return; }
    let o = hit.object, type = null, idx = -1;
    while (o) {
      if (o.userData && o.userData.type) { type = o.userData.type; idx = o.userData.idx; break; }
      o = o.parent;
    }
    if (type === 'pole') { removeUserPole(idx); flash('Столб удалён'); return; }
    if (type === 'wire') {
      state.wires.splice(idx, 1);
      buildUserWires();
      saveEdits();
      flash('Пролёт удалён');
      return;
    }
    const bi = buildingAt(hit.point.x, -hit.point.z);
    if (bi >= 0) {
      state.deleted.add(bi);
      const c = mapData.buildings[bi]._c;
      deselect();
      if (c) rebuildChunkAt(c[0], c[1]);
      saveEdits();
      flash('Дом удалён');
    } else flash('Ничего не выбрано');
    return;
  }
  raycaster.setFromCamera(screenToNdC(e), camera);
  const hit = raycaster.intersectObjects(G.buildings ? G.buildings.children : [], true)[0];
  let idx = -1;
  if (hit) idx = buildingAt(hit.point.x, -hit.point.z);
  if (idx < 0) {
    const gp = groundPoint(e);
    if (gp) idx = buildingAt(gp[0], gp[1]);
  }
  if (idx >= 0) selectBuilding(idx); else deselect();
});

renderer.domElement.addEventListener('dblclick', () => {
  if (state.tool === 'road') finishRoad();
});
renderer.domElement.addEventListener('contextmenu', e => {
  if (state.tool === 'road') {
    e.preventDefault();
    roadPts.pop();
    updateRoadPreview();
    if (!roadPts.length) flash('Отменено');
  }
});

/* ================================================================ UI */
const LAYER_MAP = {
  't-b': ['buildings', 'balcony'],
  't-r': ['roads', 'rail', 'userroads'],
  't-c': ['curb', 'walk'],
  't-w': ['water'],
  't-g': ['landuse', 'green'],
  't-t': ['trees'],
  't-car': ['cars', 'yards'],
  't-lamp': ['lamps'],
  't-snowpiles': ['snowpiles'],
  't-traffic': ['traffic', 'cars'],
  't-lights': ['lights'],
  't-stops': ['stops', 'stopmarks', 'depot'],
  't-peds': ['peds'],
  't-route': ['route'],
  't-signs': ['signs'],
  't-wire': ['wire', 'userpoles', 'userwires'],
  't-l': ['labels'],
};

function wireUI() {
  for (const [id, names] of Object.entries(LAYER_MAP)) {
    const el = $(id);
    if (!el) continue;
    el.addEventListener('change', () => {
      for (const n of names) if (G[n]) G[n].visible = el.checked;
    });
  }
  const pb = $('panelbtn');
  if (pb) pb.addEventListener('click', () => {
    if (PHYS.driving) document.body.classList.toggle('panel-open');
    else document.body.classList.toggle('panel-collapsed');
  });

  // нижняя подсказка гаснет сама, чтобы не мешать
  const hint = $('hint');
  if (hint) {
    hint.addEventListener('click', () => hint.classList.add('fade'));
    setTimeout(() => hint.classList.add('fade'), 14000);
  }

  const snd = $('snd');
  if (snd) {
    const paint = () => { snd.textContent = AUDIO.muted ? 'Звук: выкл' : 'Звук: вкл'; };
    snd.addEventListener('click', () => { armAudio(); AUDIO.toggleMuted(); paint(); });
    paint();
  }

  const gr = $('t-gritter');
  if (gr) gr.addEventListener('change', () => { gr.checked ? startWinterService() : stopWinterService(); });

  const sh = $('t-s');
  if (sh) sh.addEventListener('change', () => {
    sun.castShadow = sh.checked;
    renderer.shadowMap.needsUpdate = true;
  });

  const hs = $('hscale');
  if (hs) {
    const apply = () => {
      const k = hs.value / 100;
      $('hsv').textContent = k.toFixed(2);
      for (const n of ['buildings', 'balcony']) {
        if (!G[n]) continue;
        G[n].scale.y = k;
        G[n].position.y = Y.base * (1 - k);
      }
    };
    hs.addEventListener('input', apply);
    apply();
  }

  for (const v of ['top', 'iso', 'street']) {
    const b = $('v-' + v);
    if (!b) continue;
    b.addEventListener('click', () => {
      document.querySelectorAll('.seg button[id^="v-"]').forEach(x => x.classList.remove('on'));
      b.classList.add('on');
      applyPreset(v);
    });
  }

  const ts = $('tool-select'), tr = $('tool-road');
  if (ts) ts.addEventListener('click', () => {
    state.tool = 'select';
    ts.classList.add('on'); if (tr) tr.classList.remove('on');
    $('roadopts').style.display = 'none';
    cancelRoad();
    renderer.domElement.style.cursor = '';
  });
  if (tr) tr.addEventListener('click', () => {
    state.tool = 'road';
    tr.classList.add('on'); if (ts) ts.classList.remove('on');
    $('roadopts').style.display = 'block';
    renderer.domElement.style.cursor = 'crosshair';
    flash('Клик по земле — точка · двойной клик — завершить');
  });

  const ln = $('lanes');
  if (ln) {
    const apply = () => {
      state.lanes = +ln.value;
      $('lanesv').textContent = state.lanes;
      $('roadw').textContent = (state.lanes * 3.6).toFixed(1);
    };
    ln.addEventListener('input', apply);
    apply();
  }

  const sd = $('seldel');
  if (sd) sd.addEventListener('click', () => {
    const i = state.selected;
    if (i < 0) return;
    state.deleted.add(i);
    const c = mapData.buildings[i]._c;
    deselect();
    if (c) rebuildChunkAt(c[0], c[1]);
    saveEdits();
    flash('Дом удалён');
  });

  const st = $('seltex');
  if (st) st.addEventListener('change', () => {
    const i = state.selected;
    if (i < 0) return;
    state.tex.set(i, st.value);
    const c = mapData.buildings[i]._c;
    if (c) rebuildChunkAt(c[0], c[1]);
    saveEdits();
    flash('Фасад: ' + st.value.replace('facade_', ''));
  });

  // инструменты редактора
  const toolBtns = {
    'tool-select': 'select', 'tool-road': 'road', 'tool-pole': 'pole',
    'tool-wire': 'wire', 'tool-del': 'del',
  };
  for (const [id, mode] of Object.entries(toolBtns)) {
    const b = $(id);
    if (!b) continue;
    b.addEventListener('click', () => {
      state.tool = mode;
      state.pendingPole = null;
      for (const other of Object.keys(toolBtns)) {
        const el2 = $(other);
        if (el2) el2.classList.toggle('on', other === id);
      }
      const ro = $('roadopts');
      if (ro) ro.style.display = mode === 'road' ? 'block' : 'none';
      renderer.domElement.style.cursor = (mode === 'select' || mode === 'del') ? '' : 'crosshair';
      cancelRoad();
      if (mode === 'pole') flash('Клик по земле — поставить столб');
      if (mode === 'wire') flash('Клик по опоре, затем по второй — пролёт');
      if (mode === 'del') flash('Клик по дому, столбу или проводу — удалить');
    });
  }

  const drv = $('drive');
  if (drv) drv.addEventListener('click', () => {
    if (PHYS.driving) stopDrive(); else startDrive();
  });
  // крупная кнопка «За руль» сверху панели — чтобы не искать её в «Редакторе»
  const cta = $('drive-cta');
  if (cta) cta.addEventListener('click', () => { if (PHYS.driving) stopDrive(); else startDrive(); });
  const hcta = $('help-cta');
  if (hcta) hcta.addEventListener('click', () => openModal('help'));

  // погода
  const weatherBtns = { 'w-clear': 'clear', 'w-rain': 'rain', 'w-snow': 'snow', 'w-winter': 'winter' };
  for (const [id, w] of Object.entries(weatherBtns)) {
    const b = $(id);
    if (!b) continue;
    b.addEventListener('click', () => {
      setWeather(w);
      for (const other of Object.keys(weatherBtns)) {
        const el2 = $(other);
        if (el2) el2.classList.toggle('on', other === id);
      }
    });
  }

  // время суток
  const tr2 = $('time');
  if (tr2) {
    tr2.value = hour;
    const apply = () => {
      applyTime(+tr2.value);
      const hh = Math.floor(hour), mm = Math.round((hour - hh) * 60);
      $('timev').textContent = String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
    };
    tr2.addEventListener('input', () => { autoTime = false; apply(); });
    apply();
  }
  const at = $('autotime');
  if (at) at.addEventListener('change', () => { autoTime = at.checked; });

  const en = $('engine');
  if (en) en.addEventListener('click', () => {
    location.search = '?engine=2d';
  });
}

/* ================================================================ статистика */
let frames = 0, fpsTime = 0, lastT = performance.now();
const AUTOQ = { pr: Math.min(devicePixelRatio, 2), low: 0, off: false };
function updateStats(dt) {
  frames++;
  fpsTime += dt;
  if (fpsTime > 0.5) {
    const fps = Math.round(frames / fpsTime);
    $('fps').textContent = fps;
    frames = 0; fpsTime = 0;
    if (renderer.info && renderer.info.render)
      $('tris').textContent = (renderer.info.render.triangles / 1000).toFixed(0) + 'k';
    // авто-качество: сначала пиксель-рейшо, затем тени; назад не возвращаемся,
    // чтобы не было «качелей» (в ручную настройку это не вмешивается)
    if (!AUTOQ.off) {
      if (fps < 26 && AUTOQ.pr > 1.0) {
        AUTOQ.pr = 1.0;
        renderer.setPixelRatio(1.0);
      } else if (fps < 22 && renderer.shadowMap.enabled) {
        renderer.shadowMap.enabled = false;
        const t = $('t-s');
        if (t) { t.checked = false; t.dispatchEvent(new Event('change')); }
      }
    }
  }
}

/* ================================================================ солнце за камерой */
function updateSun() {
  const t = controls.target;
  const d = camera.position.distanceTo(t);
  const spread = Math.max(450, Math.min(1400, d * 0.9));
  sun.position.set(t.x + sunDir.x * spread, t.y + Math.max(0.12, sunDir.y) * spread,
                   t.z + sunDir.z * spread);
  sun.target.position.copy(t);
  sun.target.updateMatrixWorld();
  const cam = sun.shadow.camera;
  cam.left = -spread; cam.right = spread; cam.top = spread; cam.bottom = -spread;
  cam.near = 10; cam.far = spread * 4.5;
  cam.updateProjectionMatrix();
}

const QUADRANTS = [];
const LOADED_QUADS = new Set();       // ключи подключённых файлов районов
const AUTO_QUADS = [];                // подключённые автоматически (ради маршрута)
const QUAD_LIST = [];
const QUAD_KEY = 'cm_quadrants';
function quadrantEnabled(key) {
  const q = QS.get('q');
  if (q !== null) return q.split(',').map(x => x.trim()).includes(key);
  try { return (localStorage.getItem(QUAD_KEY) || '').split(',').includes(key); } catch (e) { return false; }
}
function setQuadrant(key, on) {
  let set = new Set();
  try { set = new Set((localStorage.getItem(QUAD_KEY) || '').split(',').filter(Boolean)); } catch (e) {}
  if (on) set.add(key); else set.delete(key);
  try { localStorage.setItem(QUAD_KEY, [...set].join(',')); } catch (e) {}
  location.reload();
}
/** Маршрут, который сейчас «в игре»: из адреса, из сохранённого выбора или первый доступный. */
function pendingRoute() {
  if (!ROUTES || !(ROUTES.routes || []).length) return null;
  const qr = QS.get('route');
  if (qr) {
    const r = ROUTES.routes.find(x => String(x.id) === qr || String(x.ref) === qr);
    if (r) return r;
  }
  let saved = null;
  try { saved = localStorage.getItem(ROUTE_KEY); } catch (e) {}
  if (saved) {
    const r = ROUTES.routes.find(x => String(x.id) === saved);
    if (r) return r;
  }
  // районы под маршрут грузим, только если собираемся ехать: иначе карта открывается быстрее
  return (QS.has('drive') || resumeDrive()) ? (ROUTES.routes[0] || null) : null;
}

/** Нужно ли после перезагрузки сразу сесть за руль (районы догружали под рейс). */
function resumeDrive() {
  try { return localStorage.getItem('cm_resume_drive') === '1'; } catch (e) { return false; }
}
function setResumeDrive(on) {
  try { if (on) localStorage.setItem('cm_resume_drive', '1'); else localStorage.removeItem('cm_resume_drive'); } catch (e) {}
}

/** Общая точка отсчёта координат маршрутов (meta.origin у routes.json и map.json совпадают). */
function routeOrigin() {
  return (ROUTES && ROUTES.meta && ROUTES.meta.origin) || (mapData && mapData.meta && mapData.meta.origin) || [55.195003, 61.350906];
}

/** Подключает недостающие районы под маршрут и перезагружает страницу один раз. */
function ensureQuadrantsForRoute(route) {
  if (!route || !QUAD_LIST.length) return false;
  const need = quadrantsForRoute(route, QUAD_LIST, routeOrigin());
  const missing = [...need].filter(k => !LOADED_QUADS.has(k));
  if (!missing.length) return false;
  // если после перезагрузки района всё ещё нет (файл не скачался) — второй раз не перезагружаемся
  try {
    const tried = sessionStorage.getItem('cm_quad_try') || '';
    if (tried.split(',').includes(missing.join('|'))) return false;
    sessionStorage.setItem('cm_quad_try', (tried ? tried + ',' : '') + missing.join('|'));
  } catch (e) {}
  let set = new Set();
  try { set = new Set((localStorage.getItem(QUAD_KEY) || '').split(',').filter(Boolean)); } catch (e) {}
  for (const k of missing) set.add(k);
  try { localStorage.setItem(QUAD_KEY, [...set].join(',')); } catch (e) {}
  try { localStorage.setItem('cm_quad_auto', '1'); } catch (e) {}
  if (PHYS.driving) setResumeDrive(true);     // после перезагрузки сразу вернёмся за руль
  location.reload();
  return true;
}

function initQuadrantUI() {
  const box = $('quadbox');
  if (!box) return;
  if (!QUAD_LIST.length) { box.innerHTML = '<span class="k">дополнительных районов нет</span>'; return; }
  box.innerHTML = '';
  const MB = (b) => (b / 1048576).toFixed(1);
  for (const q of QUAD_LIST) {
    const key = q.key || q.file;
    const row = document.createElement('div');
    row.className = 'row';
    const lab = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = quadrantEnabled(key) || LOADED_QUADS.has(key);
    cb.addEventListener('change', () => setQuadrant(key, cb.checked));
    lab.appendChild(cb);
    lab.appendChild(document.createTextNode(' ' + (q.title || q.file)));
    if (AUTO_QUADS.includes(key)) {
      const sm0 = document.createElement('span');
      sm0.className = 'k';
      sm0.textContent = ' · нужен маршруту';
      lab.appendChild(sm0);
    }
    if (q.size) {
      const sm = document.createElement('span');
      sm.className = 'k';
      sm.textContent = ` · ${MB(q.size)} МБ`;
      lab.appendChild(sm);
    }
    row.appendChild(lab);
    box.appendChild(row);
  }
}
let TERR = null;                      // высоты рельефа (null — плоская карта)
let ROUTES = null;                    // web/routes.json: маршруты троллейбуса из OSM
let ROUTE = null;                     // выбранный маршрут
let ROUTE_SESSION = null;             // сессия: следующая остановка, двери, сход
let ROUTE_LINE = null;                // линия маршрута на карте
let MODELS = null;                    // web/models/models.json: список моделей троллейбуса
let MODEL_FILE = null;                // выбранная модель
let RIG = null;                       // «приборы» загруженной модели (колёса, руль, штанги, двери)
let PAD = null;                       // накладка управления: две педали и руль
let CABIN = false;                    // вид из кабины (нода Camera_Driver)
let CAREER = null;                    // карьера: деньги, опыт, класс, рейсы
let TRIP = null;                      // текущая смена (рейс по маршруту)
let ANNOUNCER = null;                 // объявления остановок (текст + речь)
let SPEECH = null;                    // Web Speech API
let AI_TROLLEYS = [];                 // ИИ-троллейбусы на маршруте (модели GLB)
let AI_TEMPLATE = null;               // загруженный GLTF, из которого клонируем
let _lastHits = 0;
let SCHEDULE = null;                  // расписание текущего маршрута
let TRIP_CLOCK = 0;                   // время смены, секунды от начала суток
let STOP_INFO = [];                   // павильоны: {x, y, name, routes, mat}
let WINTER = null;                    // зимняя уборка (разбрасыватель)
let GRITTER = null;                   // его машина
let PILE_DATA = null;                 // сугробы + их InstancedMesh (для уборки)
let GRIP_CUR = 1;                     // текущее сцепление (плавно к целевому)
const DBG = { dt: 0, frames: 0, gas: false, driveSpeed: 0 };
let CAM_SNAP = false;                 // поставить камеру за машиной без плавного подлёта
let CAM_DIST = 16;                    // м: камера за кормой
let CAM_HEIGHT = 6.2;                 // м: высота камеры
let BOARD_MIN = -1;                   // последняя минута, на которую перерисованы табло
const _camPos = new THREE.Vector3();
const _camQuat = new THREE.Quaternion();
const PRECIP = createPrecipitation(THREE);
const AUDIO = createAudio();

// звук включается только после действия пользователя (политика браузеров)
function armAudio() {
  if (AUDIO.isStarted()) return;
  AUDIO.start();
  AUDIO.setAmbience(weather);
  AUDIO.setSpeed(0, PHYS.driving);
}
addEventListener('pointerdown', armAudio, { once: true });
addEventListener('keydown', armAudio, { once: true });

/* ================================================================ цикл */
let running = false;
function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.1, (now - lastT) / 1000 || 0.016);
  lastT = now;
  if (PHYS.driving) updateDrive(dt);
  else { flyStep(dt); controls.update(); }
  updateSun();
  if (TEX.water_normal) TEX.water_normal.offset.y += dt * 0.012;
  LIGHTS.t += dt;
  updateTrafficLights(false);
  updateTraffic(dt);
  if (autoTime) applyTime(hour + dt * 0.25);
  PRECIP.update(camera, dt, renderer);
  updatePedestrians(dt);
  updateLampLights();
  skyDome.position.copy(camera.position);
  if (G.labels) {
    const near = camera.position.distanceTo(controls.target) < 320;
    if (G.labels.userData.near !== near) {
      G.labels.userData.near = near;
      G.labels.visible = !near && ($('t-l') ? $('t-l').checked : true);
    }
  }
  renderer.render(scene, camera);
  if (running) updateStats(dt);
}

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});


/* ---------------------------------------------------------------- квадранты карты */
function attachQuadrant(main, extra) {
  const lat0 = main.meta.origin[0], lon0 = main.meta.origin[1];
  const dx = (extra.meta.origin[1] - lon0) * 111320 * Math.cos(lat0 * Math.PI / 180);
  const dy = (extra.meta.origin[0] - lat0) * 111320;
  const movePt = (pt) => [pt[0] + dx, pt[1] + dy];
  const keys = ['buildings', 'roads', 'water', 'waterlines', 'green', 'landuse', 'rail', 'tram', 'trolley', 'special'];
  for (const k of keys) {
    const src = extra[k];
    if (!Array.isArray(src)) continue;
    if (!Array.isArray(main[k])) main[k] = [];
    for (const it of src) {
      if (it.p) it.p = it.p.map(movePt);
      if (it.holes) it.holes = it.holes.map(h => h.map(movePt));
      main[k].push(it);
    }
  }
  if (Array.isArray(extra.meta.stops)) {
    main.meta.stops = (main.meta.stops || []).concat(
      extra.meta.stops.map(st => ({ x: st.x + dx, y: st.y + dy, k: st.k, n: st.n })));
  }
  if (Array.isArray(extra.meta.trees)) {
    if (!Array.isArray(main.meta.trees)) main.meta.trees = (main.meta.trees || []).slice();
    for (const t of extra.meta.trees) main.meta.trees.push([t[0] + dx, t[1] + dy]);
  }
  const cnt = main.meta.counts || (main.meta.counts = {});
  for (const k of Object.keys(extra.meta.counts || {})) {
    cnt[k] = (cnt[k] || 0) + extra.meta.counts[k];
  }
  // расширяем габариты, чтобы камера и миникарта знали про новый район
  const ex = main.meta.extent || [7600, 4800];
  main.meta.extent = [Math.max(ex[0], extra.meta.extent[0]), Math.max(ex[1], extra.meta.extent[1])];
}

/* ================================================================ ИИ-троллейбусы
 * Две-три машины едут по выбранному маршруту: тормозят у остановок, стоят с открытыми
 * дверями, крутят колёса. Корпус — та же GLB-модель, что у игрока (клон, общие материалы).
 */
function clearAiTrolleys() {
  for (const a of AI_TROLLEYS) {
    if (a.root) { scene.remove(a.root); }
    if (a.rig && a.rig.mixer) a.rig.mixer.stopAllAction();
  }
  AI_TROLLEYS = [];
}

function spawnAiTrolleys() {
  clearAiTrolleys();
  if (!ROUTE_SESSION || !AI_TEMPLATE) return;
  const R = ROUTE_SESSION.route;
  const n = Math.min(3, Math.max(2, Math.round(R.total / 6000)));
  for (let i = 0; i < n; i++) {
    const root = AI_TEMPLATE.scene.clone(true);
    const box = bodyBox(THREE, root);
    const lift = -box.min.y + 0.02;
    root.position.y = lift;
    root.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    scene.add(root);
    const rig = createRig(THREE, root, AI_TEMPLATE.animations || []);
    rig.setHeadlights(true);
    const logic = createAiTrolley({
      path: R.path, cum: R.cum, stops: R.stops,
      startS: (R.total * (i + 0.4)) / n, speed: 10 + i,
    });
    AI_TROLLEYS.push({ root, rig, logic, lift });
  }
  if (QS.get('debug')) console.log('ИИ-троллейбусы на маршруте:', AI_TROLLEYS.length);
}

function updateAiTrolleys(dt) {
  for (const a of AI_TROLLEYS) {
    const st = a.logic.update(dt);
    const pose = a.logic.pose();
    const groundY = TERR ? TERR.heightWorld(pose.x, -pose.y) : 0;
    a.root.position.set(pose.x, Y.road + 0.02 + groundY + a.lift, -pose.y);
    a.root.rotation.y = headingToYaw(pose.heading);
    a.rig.setSpeed(st.speed);
    a.rig.setSteer(0);
    a.rig.setDoors(st.doors > 0);
    a.rig.update(dt);
  }
}

/* ================================================================ карьера
 * Смена = рейс по выбранному маршруту: обслужил остановки, доехал до конечной — получил деньги и опыт.
 * Логика в web/career.js (проверяется тестом), здесь — интерфейс, объявления и связь с физикой.
 */
const SAFE_STORAGE = (() => {
  try {
    const k = '__cm_probe__';
    localStorage.setItem(k, '1');
    localStorage.removeItem(k);
    return localStorage;
  } catch (e) { return null; }
})();

function initCareerUI() {
  CAREER = loadCareer(SAFE_STORAGE);
  SPEECH = createSpeech(window);
  ANNOUNCER = createAnnouncer({
    speech: SPEECH,
    chime: (k) => AUDIO.chime(k === 'alarm' ? 'doors' : k),
    onText: (text) => {
      const el = $('dashtext');
      if (el) { el.textContent = text; clearTimeout(initCareerUI._t); initCareerUI._t = setTimeout(() => { el.textContent = ''; }, 6000); }
    },
  });
  const btn = $('shifts');
  if (btn) {
    btn.addEventListener('click', () => {
      if (PHYS.driving && TRIP) endShift();
      else if (PHYS.driving) startShift();
      else startDrive();
    });
  }
  const ok = $('tripsum-ok');
  if (ok) ok.addEventListener('click', () => closeModal('tripsum'));
  wireModals();
  updateCareerUI();
  if (QS.get('debug')) console.log('карьера:', careerLine(CAREER).rank, '| деньги', CAREER.money, '| опыт', CAREER.xp);
}

function updateCareerUI() {
  const line = careerLine(CAREER || { xp: 0 });
  const l = $('careerline');
  if (l) l.textContent = `${line.rank} · ${line.money} ₽`;
  const bar = $('careerbar');
  if (bar) bar.style.width = Math.round(line.progress * 100) + '%';
  const st = $('careerstats');
  if (st) {
    const next = line.nextXp ? `до следующего ${line.nextXp - line.xp} xp` : 'максимальный класс';
    st.textContent = `рейсов ${line.trips} · рекорд ${line.best} ₽ · ${next}`;
  }
  const cs = $('careerstat');
  if (cs) cs.textContent = `${line.rank} · ${line.money} ₽ · рейсов ${line.trips}`;
  const btn = $('shifts');
  if (btn) {
    if (!PHYS.driving) btn.textContent = 'Начать смену (вождение)';
    else if (!TRIP) btn.textContent = 'Начать смену на маршруте';
    else btn.textContent = 'Закончить смену';
  }
}

function startShift() {
  if (!ROUTE) { flash('Сначала выберите маршрут в панели'); return; }
  TRIP = createTrip(ROUTE, CAREER);
  // часы смены ставим «по расписанию» на ту точку нитки, откуда начинаем:
  // иначе HUD сразу показывает опоздание на весь уже пройденный участок маршрута
  const s0 = ROUTE_SESSION ? ROUTE_SESSION.state.s : 0;
  TRIP_CLOCK = SCHEDULE ? SCHEDULE.timeAt(s0) : 5 * 3600 + 30 * 60;
  if (STOP_INFO.length) refreshStopBoards();
  ANNOUNCER.emit('start', { ref: ROUTE.ref, name: (ROUTE_SESSION && ROUTE_SESSION.route.stops[0] || {}).n });
  updateCareerUI();
  if (QS.get('debug')) console.log('смена начата:', ROUTE.ref, ROUTE_SESSION ? ROUTE_SESSION.route.stops.length : 0, 'остановок');
}

function endShift() {
  if (!TRIP) return;
  const res = TRIP.finish();
  CAREER = applyResult(CAREER, res);
  saveCareer(SAFE_STORAGE, CAREER);
  TRIP = null;
  ANNOUNCER.emit('finish', { ref: ROUTE ? ROUTE.ref : '' });
  showTripSummary(res);
  updateCareerUI();
}

/** Показать модальное окно поверх сцены (руль и педали на время прячутся). */
function openModal(id) {
  const el = $(id), c = $('curtain');
  if (!el) return;
  el.style.display = 'block';
  if (c) c.style.display = 'block';
  document.body.classList.add('modal-open');
  document.body.dataset.modal = id;
}

function closeModal(id) {
  const el = id ? $(id) : $(document.body.dataset.modal || '');
  if (el) el.style.display = 'none';
  document.body.classList.remove('modal-open');
  delete document.body.dataset.modal;
  const c = $('curtain');
  if (c && !document.querySelector('.modal[style*="block"]')) c.style.display = 'none';
}

/** Первый запуск за рулём: показываем короткую справку. */
function maybeShowHelp() {
  let seen = false;
  try { seen = localStorage.getItem('cm_help_seen') === '1'; } catch (e) {}
  if (!seen) setTimeout(() => openModal('help'), 500);
}

function wireModals() {
  const ok = $('help-ok');
  if (ok) ok.addEventListener('click', () => {
    try { localStorage.setItem('cm_help_seen', '1'); } catch (e) {}
    closeModal('help');
  });
  const hb = $('helpbtn');
  if (hb) hb.addEventListener('click', () => openModal('help'));
  const c = $('curtain');
  if (c) c.addEventListener('click', () => closeModal());
}

function showTripSummary(res) {
  const box = $('tripsum');
  const body = $('tripsum-body');
  if (!box || !body) return;
  const rows = [
    `Заработано: <b>${res.money} ₽</b>`,
    `Опыт: <b>+${res.xp} xp</b> (${rankFor(CAREER.xp).title})`,
    `Остановок обслужено: ${res.stopsServed} из ${res.stopsTotal}`,
    `Пропущено: ${res.stopsSkipped} · столкновений: ${res.collisions}`,
    `Пробег: ${(res.distance / 1000).toFixed(1)} км за ${Math.round(res.duration / 60)} мин`,
  ];
  const pen = res.penalties || [];
  if (pen.length) rows.push('<span style="color:#ff8a7a">штрафы: ' +
    pen.map(p => `${p.reason} (${p.delta} ₽)`).join(', ') + '</span>');
  const bon = (res.bonuses || []).filter(b => b.delta > 0);
  if (bon.length) rows.push('<span style="color:#7ad19b">бонусы: ' +
    bon.map(b => `${b.reason} (+${b.delta} ₽)`).join(', ') + '</span>');
  body.innerHTML = rows.join('<br>');
  openModal('tripsum');
}

/** Приборная панель в кабине и строка карьеры. */
/** Строка расписания в панели маршрута. */
function updateScheduleHud() {
  const el = $('scheduleinfo');
  if (!el) return;
  if (!SCHEDULE || !ROUTE) { el.textContent = '—'; return; }
  const dep = nextDepartures(SCHEDULE, 0, SCHEDULE.start, 3);
  el.textContent = `График: старт ${formatClock(SCHEDULE.start)} · интервал ${Math.round(SCHEDULE.headway / 60)} мин`
    + (dep.length ? ` · отправления ${dep.join(', ')}` : '');
}

/** Строка уборки: сколько сугробов осталось и где машина. */
function updateWinterHud() {
  const el = $('winterinfo');
  if (!el) return;
  if (!WINTER || !GRITTER || !GRITTER.visible) {
    el.textContent = weatherSnow ? 'Разбрасыватель в парке' : 'Зимняя уборка выключена';
    return;
  }
  const sum = winterSummary(WINTER);
  el.textContent = `Уборка: ${sum.text} · ${Math.round(WINTER.progress() * 100)} % нитки`;
}

function updateDash() {
  const fl = $('dashflags');
  if (!fl) return;
  const flags = [];
  if (ROUTE_SESSION) {
    if (ROUTE_SESSION.state.doors > 0) flags.push('🚪 двери');
    if (ROUTE_SESSION.state.offRoute) flags.push('⚠ с маршрута');
  }
  if (TRIP) flags.push(`💰 ${Math.round(TRIP.trip.earnings)} ₽`);
  if (TRIP && SCHEDULE && ROUTE_SESSION) {
    const d = scheduleDelta(SCHEDULE, TRIP_CLOCK - SCHEDULE.start, ROUTE_SESSION.state.s);
    flags.push(`${formatClock(TRIP_CLOCK)} · ${STATUS_TEXT[punctualityStatus(d)]} ${formatDelta(d)}`);
  }
  fl.textContent = flags.join(' · ');

  // карьера одной строкой: класс, деньги, рейсы
  const cs = $('careerstat');
  if (cs && CAREER) {
    const line = careerLine(CAREER);
    cs.textContent = `${line.rank} · ${line.money} ₽ · рейсов ${line.trips}`;
  }
}

/* ================================================================ модель троллейбуса
 * GLB из архива «trolleybus_all_models»: метровые единицы, нос в −Z, двери справа,
 * надписи на табло не вывернуты (проверка — scripts/check_models.py).
 * В игре модель заменяет процедурный корпус: колёса крутятся, передние поворачивают,
 * штанги поднимаются при потере провода, двери открываются на остановке.
 */
const MODEL_KEY = 'cm_model';

function initModelUI() {
  const sel = $('modelsel');
  if (!sel) return;
  if (!MODELS || !(MODELS.models || []).length) {
    sel.innerHTML = '<option>модели не загружены</option>';
    sel.disabled = true;
    return;
  }
  sel.innerHTML = MODELS.models.map((m) => {
    const open = isModelUnlocked(CAREER || { xp: 0 }, m.file);
    const need = MODEL_UNLOCKS[m.file] || 1;
    return `<option value="${m.file}" ${open ? '' : 'disabled'}>${m.title}${open ? '' : ' 🔒 с ' + need + ' класса'}</option>`;
  }).join('');
  let saved = null;
  try { saved = localStorage.getItem(MODEL_KEY); } catch (e) {}
  if (!saved || !MODELS.models.some(m => m.file === saved)) saved = MODELS.models[0].file;
  sel.value = saved;
  sel.addEventListener('change', () => {
    MODEL_FILE = sel.value;
    try { localStorage.setItem(MODEL_KEY, MODEL_FILE); } catch (e) {}
    updateModelInfo();
    if (PHYS.driving) loadPlayerModel(true);
  });
  MODEL_FILE = saved;
  updateModelInfo();
}

function updateModelInfo() {
  const el = $('modelinfo');
  if (!el) return;
  const m = modelMeta(MODELS, MODEL_FILE);
  const doors = m.doors ? `${m.doors} двери` : '';
  el.textContent = m.length
    ? `${m.length.toFixed(1)} × ${m.width.toFixed(1)} м · ${doors}${m.clips ? ' · ' + m.clips.length + ' анимаций' : ''}`
    : '—';
}

/** Грузим выбранную модель и ставим её вместо процедурного корпуса. */
function loadPlayerModel(force = false) {
  if (!MODEL_FILE) return;
  if (RIG && !force) return;
  const meta = modelMeta(MODELS, MODEL_FILE);
  DRIVE.setBody(meta.length || 12.2, meta.width || 2.6);
  const loader = new GLTFLoader();
  loader.load('./models/' + MODEL_FILE, (gltf) => {
    const root = gltf.scene;
    root.name = 'PlayerTrolleybus';
    const box = bodyBox(THREE, root);              // без штанг и лучей фар
    const lift = -(box.min.y) + 0.02;             // колёса ровно на асфальте
    root.position.y = lift;
    if (PHYS.bus && PHYS.bus !== root) {
      scene.remove(PHYS.bus);
      PHYS.bus.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    }
    PHYS.bus = root;
    scene.add(root);
    PHYS.modelLift = lift;
    RIG = createRig(THREE, root, gltf.animations || []);
    AI_TEMPLATE = gltf;                      // из него клонируем машины для ИИ
    if (PHYS.driving) spawnAiTrolleys();
    RIG.setHeadlights(true);
    if (QS.get('debug')) {
      console.log('модель загружена:', MODEL_FILE, '| мешей', gltf.scene.children.length,
        '| анимаций', (gltf.animations || []).length, '| подъём', lift.toFixed(2), 'м');
    }
  }, undefined, (err) => {
    if (QS.get('debug')) console.warn('модель не загрузилась, остаётся процедурный корпус:', err);
  });
}

/* ================================================================ маршруты
 * web/routes.json — реальные маршруты МУП «Челябгортранс» из OSM:
 * номер, конечные, нитка и порядок остановок. Вождение идёт по выбранному маршруту:
 * HUD показывает следующую остановку и метры до неё, на остановке открываются двери,
 * при уходе с нитки — «сход с маршрута», без провода — тяга пропадает.
 */
const ROUTE_KEY = 'cm_route';

function routeIndex() {
  if (!ROUTES) return -1;
  let saved = null;
  try { saved = localStorage.getItem(ROUTE_KEY); } catch (e) {}
  const list = routesInArea(ROUTES, 3);
  if (!list.length) return -1;
  if (saved !== null) {
    const i = (ROUTES.routes || []).findIndex(r => String(r.id) === saved);
    if (i >= 0) return i;
  }
  return (ROUTES.routes || []).indexOf(list[0]);
}

function initRouteUI() {
  const sel = $('routesel');
  if (!sel) return;
  if (!ROUTES || !(ROUTES.routes || []).length) {
    sel.innerHTML = '<option>маршруты не загружены</option>';
    sel.disabled = true;
    if ($('routeinfo')) $('routeinfo').textContent = 'routes.json не найден';
    return;
  }
  const list = routesInArea(ROUTES, 1);
  sel.innerHTML = list.map(r =>
    `<option value="${r.id}">${routeLabel(r)}</option>`).join('');
  // начальный маршрут: адрес ?route= (номер или id) важнее сохранённого выбора
  let idx = routeIndex();
  const qr = QS.get('route');
  if (qr) {
    const i = (ROUTES.routes || []).findIndex(r => String(r.id) === qr || String(r.ref) === qr);
    if (i >= 0) idx = i;
  }
  if (idx >= 0) sel.value = String(ROUTES.routes[idx].id);
  sel.addEventListener('change', () => {
    const i = (ROUTES.routes || []).findIndex(r => String(r.id) === sel.value);
    if (i >= 0) setRoute(i);
  });
  setRoute(idx);                 // один вызов: иначе автоподгрузка районов может зациклиться
}

function setRoute(i) {
  if (!ROUTES || !(ROUTES.routes || [])[i]) return;
  ROUTE = ROUTES.routes[i];
  ROUTE_SESSION = createRouteSession(ROUTE);
  SCHEDULE = createSchedule(ROUTE);
  const rc = $('routecta');
  if (rc) rc.textContent = `маршрут №${ROUTE.ref} · ${ROUTE.from} → ${ROUTE.to}`;
  updateScheduleHud();
  if (STOP_INFO.length) refreshStopBoards();     // табло: название, номера, ближайшие рейсы
  try { localStorage.setItem(ROUTE_KEY, String(ROUTE.id)); } catch (e) {}
  buildRouteLine();
  if ($('routeinfo')) {
    $('routeinfo').textContent = `${ROUTE.length / 1000 < 10 ? (ROUTE.length / 1000).toFixed(1) : Math.round(ROUTE.length / 1000)} км · ${ROUTE.stops.length} остановок`;
  }
  // под маршрутом нет дорог — грузим район (только когда едем; просмотр карты остаётся быстрым)
  if ((PHYS.driving || QS.has('drive') || resumeDrive()) && ensureQuadrantsForRoute(ROUTE)) return;
  if (PHYS.driving) { startRouteFromHere(); spawnAiTrolleys(); }
}

function buildRouteLine() {
  let rg = G.route;
  if (!rg) rg = group('route');                 // слой, которым управляет галочка «Нитка маршрута»
  while (rg.children.length) {
    const c = rg.children.pop();
    if (c.geometry) c.geometry.dispose();
  }
  ROUTE_LINE = null;
  if (!ROUTE || QS.has('norouteline')) return;
  const pts = ROUTE.path;
  const arr = new Float32Array(pts.length * 3);
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i];
    arr[i * 3] = x;
    arr[i * 3 + 1] = Y.marks + 0.18 + (TERR ? TERR.height(x, y) : 0);
    arr[i * 3 + 2] = -y;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  const mat = new THREE.LineBasicMaterial({ color: '#ff4d4d', transparent: true, opacity: 0.55 });
  ROUTE_LINE = new THREE.Line(geo, mat);
  ROUTE_LINE.userData.route = true;
  ROUTE_LINE.userData.noTerrain = true;   // высоту рельефа уже учли выше
  ROUTE_LINE.renderOrder = 3;
  rg.add(ROUTE_LINE);
}

/** Ставим троллейбус на выбранный маршрут (по кнопке вождения или смене маршрута). */
function startRouteFromHere() {
  if (!ROUTE_SESSION) return;
  const st = planStart(ROUTE.path, nearestRoadInfo, busBlocked);
  if (st) {
    DRIVE.reset(st.x, -st.y, st.heading);
    PHYS.x = DRIVE.x; PHYS.z = DRIVE.z; PHYS.heading = DRIVE.heading; PHYS.speed = 0;
    ROUTE_SESSION = createRouteSession(ROUTE);
    ROUTE_SESSION.snap(st.x, st.y);
    CAM_SNAP = true;                                  // камера встаёт за машиной сразу
    if (QS.get('debug')) {
      console.log('старт маршрута: точка', st.index, 'дорога', st.road.w.toFixed(1) + ' м',
        'отступ от оси', st.road.d.toFixed(1) + ' м', st.free ? '· место свободно' : '· ⚠ все места заняты');
    }
    return;
  }
  // совсем нет данных о дорогах — ставим на первую точку, но хотя бы с предупреждением
  const p = ROUTE.path[0], q = ROUTE.path[1] || p;
  DRIVE.reset(p[0], -p[1], Math.atan2(-(q[1] - p[1]), q[0] - p[0]));
  PHYS.x = DRIVE.x; PHYS.z = DRIVE.z; PHYS.heading = DRIVE.heading; PHYS.speed = 0;
  ROUTE_SESSION = createRouteSession(ROUTE);
  ROUTE_SESSION.snap(p[0], p[1]);
  CAM_SNAP = true;
  if (QS.get('debug')) console.log('старт маршрута: дорог под ниткой не нашлось');
}

/** HUD и события маршрута — вызывается каждый кадр из updateDrive. */
function updateRouteHud(dt) {
  if (!ROUTE_SESSION) return;
  const ev = ROUTE_SESSION.update(PHYS.x, -PHYS.z, PHYS.speed, dt);
  const infoNow = ROUTE_SESSION.nextInfo();
  for (const e of ev) {
    if (e === 'arrive') {
      const st = ROUTE_SESSION.route.stops[ROUTE_SESSION.state.arrived];
      if (TRIP && SCHEDULE) {
        const sNow = ROUTE_SESSION.route.stops[ROUTE_SESSION.state.arrived] ? ROUTE_SESSION.route.stops[ROUTE_SESSION.state.arrived].s : ROUTE_SESSION.state.s;
        TRIP.noteArrival(scheduleDelta(SCHEDULE, TRIP_CLOCK - SCHEDULE.start, sNow));
      }
      if (ANNOUNCER) ANNOUNCER.emit('arrive', { name: st ? st.n : infoNow.name, ref: ROUTE ? ROUTE.ref : '' });
      else AUDIO.chime('stop');
    } else if (e === 'doorsclose') {
      if (ANNOUNCER) ANNOUNCER.emit('depart', { name: infoNow.name, ref: ROUTE ? ROUTE.ref : '' });
      else AUDIO.chime('doors');
    } else if (e === 'finish') {
      if (ANNOUNCER) ANNOUNCER.emit('finish', { ref: ROUTE ? ROUTE.ref : '' });
      else AUDIO.chime('finish');
    } else if (e === 'offroute') {
      if (ANNOUNCER) ANNOUNCER.emit('offroute');
      else AUDIO.wireAlarm();
    } else if (e === 'skip') {
      if (TRIP) TRIP.update(0, { skippedStop: ROUTE_SESSION.state.skipped[ROUTE_SESSION.state.skipped.length - 1] });
    }
    if (QS.get('debug')) console.log('маршрут:', e);
  }
  const info = ROUTE_SESSION.nextInfo();
  const now = $('routenow');
  if (now) {
    now.textContent = `№${ROUTE.ref}: ${info.name} · ${info.dist < 1000 ? Math.round(info.dist) + ' м' : (info.dist / 1000).toFixed(1) + ' км'} · остановка ${info.index + 1}/${info.count}`;
  }
  const pause = $('routepause');
  if (pause) {
    if (ROUTE_SESSION.state.doors > 0) pause.textContent = `🚪 двери открыты · ${ROUTE_SESSION.state.doors.toFixed(0)} с`;
    else if (ROUTE_SESSION.state.offRoute) pause.textContent = '⚠ сход с маршрута — вернитесь на нитку';
    else if (ROUTE_SESSION.state.done) pause.textContent = '🏁 маршрут пройден';
    else pause.textContent = '';
  }
}

/* ================================================================ рельеф
 * Высоты SRTM поднимают дороги, дома, провода и деревья по склонам:
 *  - крупные слитые меши (дороги, кварталы, стены) — сдвиг каждой вершины;
 *  - мелкие объекты (павильоны, столбы, знаки, светофоры) — сдвиг объекта целиком;
 *  - InstancedMesh (деревья, припаркованные машины, сугробы) — сдвиг каждого экземпляра.
 * Пешеходы, ИИ-машины и троллейбус получают высоту каждый кадр сами.
 */
function applyTerrain() {
  if (!TERR || !TERR.ready) return;
  const t0 = performance.now();
  const skip = new Set([PEDS.body, PEDS.head, TRAFFIC.body, TRAFFIC.glass].filter(Boolean));
  const st = applyTerrainToScene(scene, TERR, THREE, { skip });
  if (QS.get('debug')) {
    console.log(`рельеф применён: ${st.meshes} мешей, ${st.inst} наборов экземпляров, ${st.verts} вершин, ${st.skipped} пропущено, ${Math.round(performance.now() - t0)} мс`);
  }
}

/* ================================================================ запуск */
async function boot() {
  try {
    setProgress(0.04, 'текстуры…');
    await loadTextures();

    setProgress(0.12, 'данные OSM…');
    const res = await fetch('./map.json');
    if (!res.ok) throw new Error('map.json: HTTP ' + res.status);
    mapData = await res.json();
    // подгружаем соседние квадранты: север всегда, остальные — если файлы на месте
    try {
      const nres = await fetch('./map_north.json');
      if (nres.ok) attachQuadrant(mapData, await nres.json());
    } catch (e) { /* северного квадранта может не быть */ }
    // маршруты троллейбуса из OSM: нужны раньше районов — по ним решаем, что подключать
    try {
      const rr = await fetch('./routes.json');
      if (rr.ok) ROUTES = await rr.json();
    } catch (e) { ROUTES = null; }
    try {
      const qd = await fetch('./quadrants.json').then(r => r.ok ? r.json() : []);
      QUAD_LIST.push(...qd);
      // районы, по которым проходит маршрут (в игре, из адреса или сохранённый),
      // подключаются сами: иначе троллейбус оказывался в чистом поле
      const need = quadrantsForRoute(pendingRoute(), QUAD_LIST, routeOrigin());
      for (const q of qd) {
        const key = q.key || q.file;
        const auto = need.has(key);
        if (!auto && !quadrantEnabled(key)) continue;
        try {
          const r = await fetch('./' + q.file);
          if (!r.ok) continue;
          attachQuadrant(mapData, await r.json());
          QUADRANTS.push(q.title || q.file);
          LOADED_QUADS.add(key);
          if (auto) AUTO_QUADS.push(key);
          if (QS.get('debug')) console.log('район подгружен:', q.title || q.file, auto ? '(нужен маршруту)' : '');
        } catch (e) { /* файла нет — карта просто меньше */ }
      }
    } catch (e) { /* списка квадрантов может не быть */ }
    initQuadrantUI();          // галочки районов доступны сразу, не ждём сборки сцены
    meta = mapData.meta;

    $('title').textContent = meta.title || 'Карта';
    const cnt = meta.counts || {};
    $('subtitle').innerHTML = '<span class="tag">' + (cnt.buildings || 0) + ' зданий</span> · ' +
      (meta.extent || [0, 0]).map(v => (v / 1000).toFixed(1) + ' км').join(' × ');
    $('area').textContent = 'OSM · ODbL';

    viewCenter.set(meta.center[0], 0, -meta.center[1]);
    viewRadius = Math.max(meta.extent[0], meta.extent[1]);

    loadEdits();
    buildRoadIndex();          // индекс дорог: нужен для деревьев, машин, остановок

    try {
      const mr = await fetch('./models/models.json');
      if (mr.ok) MODELS = await mr.json();
    } catch (e) { MODELS = null; }
    initCareerUI();
    initModelUI();
    initRouteUI();
    // рельеф: без terrain.json карта остаётся плоской
    if (!QS.has('flat')) {
      try { TERR = await loadTerrain(); } catch (e) { TERR = null; }
    }
    if (QS.get('debug')) console.log('рельеф:', TERR ? `сетка ${TERR.nx}×${TERR.ny} шаг ${TERR.step} м, ${TERR.minH.toFixed(0)}…${TERR.maxH.toFixed(0)} м` : 'плоско');

    // дальше идут тяжёлые синхронные стадии — отдаём кадр браузеру между ними,
    // чтобы вкладка не «висла» и прогресс успевал отрисоваться
    const LITE = QS.has('lite');     // ?lite=1 — только дороги, КС, остановки, люди (для слабых устройств и тестов)
    const T0 = performance.now();
    const tick = async (label) => {
      await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
      if (QS.get('debug')) console.log('[boot]', label, Math.round(performance.now() - T0) + ' мс');
    };
    setProgress(0.2, 'земля и кварталы…');
    buildGround(); buildAreas(); await tick('земля');
    setProgress(0.32, 'дороги, тротуары, бордюры…');
    buildStreets(); await tick('дороги');
    setProgress(0.5, 'здания…');
    if (!LITE) { await buildBuildings(); await tick('здания'); }
    setProgress(0.74, 'балконы…');
    if (!LITE) { buildBalconies(); await tick('балконы'); }
    setProgress(0.82, 'деревья и кусты…');
    if (!LITE) { await buildVegetation(); await tick('деревья'); }
    setProgress(0.9, 'дворы и машины…');
    if (!LITE) buildYards();
    buildCars(); await tick('дворы');
    setProgress(0.94, 'контактная сеть…');
    buildWires(); await tick('провода');
    setProgress(0.93, 'перекрёстки и светофоры…');
    buildTrolleyIndex();
    buildIntersections();
    buildCrossMarkings(); await tick('перекрёстки');
    buildTrafficLights();
    buildSwitches(); await tick('светофоры');
    buildStops();
    buildStopMarkings();
    buildPedestrians();
    buildSigns(); await tick('остановки');
    buildDepot();
    buildTraffic(); await tick('депо+трафик');
    setProgress(0.95, 'фонари и контактная сеть…');
    buildLamps();
    buildCatenaryDetails();
    buildSnowPiles(); await tick('фонари');
    setProgress(0.97, 'названия улиц…');
    buildLabels();
    rebuildUserRoads(); await tick('надписи');

    applyPreset('iso');
    applyTime(13.5);
    setWeather('clear');
    const qp = new URLSearchParams(location.search);
    if (qp.get('hour')) applyTime(parseFloat(qp.get('hour')));
    if (qp.get('w')) setWeather(qp.get('w'));
    if (qp.get('hide')) {
      for (const n of qp.get('hide').split(',')) {
        const nm = n.trim();
        if (G[nm]) G[nm].visible = false;
      }
    }
    // ?drive=1 или возврат после догрузки районов — сразу за руль
    if (qp.get('drive') || resumeDrive()) {
      setResumeDrive(false);
      setTimeout(() => startDrive(), 400);
    }
    buildUserPoles();
    buildUserWires();
    applyTerrain();
    buildRouteLine();              // нитка маршрута — уже с высотами рельефа
    await tick('рельеф');
    buildColliders(); await tick('коллайдеры');
    collectEnvMats(); await tick('материалы');
    PRECIP.attach(scene);
    applyTime(hour);
    setWeather(weather);
    // отладочная камера: ?cam=x,y,z&tgt=x,y,z
    const q = new URLSearchParams(location.search);
    if (q.get('cam')) {
      const c = q.get('cam').split(',').map(Number);
      if (c.length === 3) camera.position.set(c[0], c[1], c[2]);
    }
    if (q.get('tgt')) {
      const t = q.get('tgt').split(',').map(Number);
      if (t.length === 3) controls.target.set(t[0], t[1], t[2]);
    }
    controls.update();

    wireUI();
    updateSun();

    const ld = $('loading');
    ld.style.opacity = '0';
    setTimeout(() => { ld.style.display = 'none'; }, 520);

    running = true;
    window.__bootOK = true;
    window.__ready = true;
    requestAnimationFrame(animate);
  } catch (e) {
    window.__lastErr = (e && e.stack) ? String(e.stack).slice(0, 600) : String(e);
    window.__fail('Не удалось собрать карту: ' + (e && e.message ? e.message : e));
    throw e;
  }
}


/* ================================================================ время суток */
const SKY = {
  night: { top: '#05080f', bot: '#1b2333', fog: '#101724' },
  dusk: { top: '#3d4a6b', bot: '#e0a274', fog: '#a9998c' },
  day: { top: '#7fb0d8', bot: '#e9f1f6', fog: '#dbe4ea' },
};
const C = (h) => new THREE.Color(h);
const _cA = new THREE.Color(), _cB = new THREE.Color();
let hour = 13.0;
let dayFactor = 1;
let autoTime = false;
const sunDir = new THREE.Vector3(-0.5, 0.9, 0.6).normalize();

function applyTime(h) {
  hour = ((h % 24) + 24) % 24;
  const e = Math.sin((hour - 6) / 12 * Math.PI);          // -1 … 1
  const day = THREE.MathUtils.smoothstep(e, 0.02, 0.42);
  const dusk = Math.exp(-((e / 0.20) ** 2));
  dayFactor = day;

  // направление солнца
  const az = (hour - 6) / 12 * Math.PI;
  const el = Math.max(0.06, e) * 1.05;
  sunDir.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az) * -1).normalize();

  // цвета неба/тумана
  const skyU = skyDome.material.uniforms;
  _cA.set(SKY.night.top).lerp(_cB.set(SKY.day.top), day).lerp(_cB.set(SKY.dusk.top), dusk * 0.85);
  skyU.top.value.copy(_cA);
  _cA.set(SKY.night.bot).lerp(_cB.set(SKY.day.bot), day).lerp(_cB.set(SKY.dusk.bot), dusk * 0.85);
  skyU.bot.value.copy(_cA);
  if (scene.fog) {
    _cA.set(SKY.night.fog).lerp(_cB.set(SKY.day.fog), day).lerp(_cB.set(SKY.dusk.fog), dusk * 0.5);
    scene.fog.color.copy(_cA);
  }

  const skyM = skyDome.material.uniforms;
  skyM.cl.value = (weather === 'rain' ? 1.0 : weather === 'snow' ? 0.92 : weather === 'winter' ? 0.45 : 0.55) * (0.15 + 0.85 * day);
  _cA.set('#20283a').lerp(_cB.set(weather === 'rain' ? '#6f7a86' : weather === 'snow' ? '#c8cfd8' : '#ffffff'), day);
  _cA.lerp(_cB.set('#f0b489'), dusk * 0.7);
  skyM.ccol.value.copy(_cA);

  sun.intensity = 3.3 * day * (weather === 'rain' ? 0.35 : weather === 'snow' ? 0.5 : 1);
  sun.color.set('#ffd7a8').lerp(_cB.set('#fff6e8'), day);
  hemi.intensity = 0.22 + 0.18 * day;
  hemi.color.set('#2c3a58').lerp(_cB.set('#e4f0ff'), day);
  hemi.groundColor.set('#101720');
  ambient.intensity = 0.06 + 0.05 * day;
  renderer.toneMappingExposure = 0.80 + 0.17 * day;

  const night = 1 - day;
  for (const [m, b] of envMats) m.envMapIntensity = b * (0.10 + 0.90 * day);
  moon.intensity = 0.30 * night;
  STARS.material.opacity = Math.max(0, night - 0.25) * 1.1;
  STARS.position.copy(camera.position);
  for (const m of nightMats) m.emissiveIntensity = night * 0.75;
  if (lampHeadMat) lampHeadMat.emissiveIntensity = night * 2.0;
}

/* ================================================================ погода */
let weather = 'clear';
let weatherSnow = false;
const baseFog = { near: 4200, far: 16000 };

function applyWinterMaterials(on) {
  for (const m of flatMats) {
    const t = m.userData.tex;
    if (!t) continue;
    if (on) {
      if (t === 'asphalt') m.map = TEX.asphalt_winter || m.map;
      else if (t === 'paving') m.map = TEX.paving_winter || m.map;
      else if (t === 'grass') {
        if (m.userData.groundBase && TEX.grass_winter) {
          const wt = TEX.grass_winter.clone();
          wt.wrapS = wt.wrapT = THREE.RepeatWrapping;
          wt.repeat.copy(m.userData.groundBase.repeat);
          wt.anisotropy = MAX_ANISO;
          m.map = wt;
        } else m.map = TEX.grass_winter || m.map;
      }
    } else {
      if (t === 'asphalt') m.map = TEX.asphalt;
      else if (t === 'paving') m.map = TEX.paving;
      else if (t === 'grass') m.map = m.userData.groundBase || TEX.grass;
    }
    m.needsUpdate = true;
  }
  for (const m of roofMats) {
    m.map = on ? (TEX.roof_winter || m.map) : (m.userData.kind === 'industrial' || m.userData.kind === 'utility'
      ? (TEX.roof_metal || TEX.roof_flat) : TEX.roof_flat);
    m.needsUpdate = true;
  }
  if (G.snowpiles) G.snowpiles.visible = on;
}

function setWeather(w) {
  weather = w;
  weatherSnow = (w === 'snow' || w === 'winter');
  applyWinterMaterials(weatherSnow);

  if (scene.fog) {
    if (w === 'rain') { scene.fog.near = 900; scene.fog.far = 6500; }
    else if (w === 'snow') { scene.fog.near = 500; scene.fog.far = 3800; }
    else if (w === 'winter') { scene.fog.near = 2600; scene.fog.far = 13000; }
    else { scene.fog.near = baseFog.near; scene.fog.far = baseFog.far; }
  }
  for (const m of flatMats) {
    const wet = (w === 'rain');
    m.roughness = wet ? 0.42 : (m.userData.wetRough !== undefined ? m.userData.wetRough : 0.95);
    m.needsUpdate = true;
  }
  PRECIP.set(w === 'snow' ? 'snow' : w === 'rain' ? 'rain' : 'none');
  if (typeof updateWinterHud === 'function') updateWinterHud();
  AUDIO.setAmbience(w === 'rain' ? 'rain' : (w === 'snow' || w === 'winter') ? 'snow' : 'none');
  applyTime(hour);
}

/* ---------------- осадки ---------------- */
// дождь и снег живут в web/precip.js: объём частиц всегда вокруг камеры,
// вся анимация в вершинном шейдере, на CPU — только несколько uniform.

/* ---------------- сугробы ---------------- */
function buildSnowPiles() {
  const root = group('snowpiles');
  root.visible = false;
  const spots = [];
  for (const rd of mapData.roads || []) {
    const w = rd.w || 6;
    if (w < 5.5 || rd.t) continue;
    const pts = rd.p;
    let acc = 12;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 0.5) continue;
      const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
      while (acc < L) {
        const side = Math.random() < 0.5 ? 1 : -1;
        const nx = -uy, ny = ux;
        spots.push([a[0] + ux * acc + nx * (w / 2 + 0.5) * side,
                    a[1] + uy * acc + ny * (w / 2 + 0.5) * side,
                    Math.atan2(uy, ux)]);
        acc += 16 + Math.random() * 14;
        if (spots.length > 5200) break;
      }
      acc = Math.max(0, acc - L);
      if (spots.length > 5200) break;
    }
    if (spots.length > 5200) break;
  }
  if (!spots.length) return;
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const mat = new THREE.MeshStandardMaterial({ color: '#eef3f8', roughness: 0.75, metalness: 0.0 });
  const im = new THREE.InstancedMesh(geo, mat, spots.length);
  const o = new THREE.Object3D();
  const piles = new Array(spots.length);
  for (let i = 0; i < spots.length; i++) {
    const s = 0.9 + Math.random() * 0.8;
    piles[i] = { x: spots[i][0], y: spots[i][1], ang: spots[i][2], sxy: 1.9 * s, sy: 0.55 * s, sz: 1.1 * s, cleared: 0 };
    o.position.set(spots[i][0], Y.curb + 0.05, -spots[i][1]);
    o.rotation.set(0, spots[i][2], 0);
    o.scale.set(piles[i].sxy, piles[i].sy, piles[i].sz);
    o.updateMatrix();
    im.setMatrixAt(i, o.matrix);
  }
  im.instanceMatrix.needsUpdate = true;
  im.castShadow = true;
  im.receiveShadow = true;
  root.add(im);
  PILE_DATA = { im, piles, o, dirty: false };
}

/** Убирает сугроб: масштаб инстанса сжимается по мере уборки. */
function applyPileCleared(i) {
  const D = PILE_DATA;
  if (!D || !D.piles[i]) return;
  const p = D.piles[i];
  const k = Math.max(0, 1 - p.cleared);
  D.o.position.set(p.x, Y.curb + 0.05, -p.y);
  D.o.rotation.set(0, p.ang, 0);
  D.o.scale.set(p.sxy * (0.35 + 0.65 * k), p.sy * k, p.sz * (0.35 + 0.65 * k));
  D.o.updateMatrix();
  D.im.setMatrixAt(i, D.o.matrix);
  D.dirty = true;
}

function flushPileInstances() {
  if (PILE_DATA && PILE_DATA.dirty) {
    PILE_DATA.im.instanceMatrix.needsUpdate = true;
    PILE_DATA.dirty = false;
  }
}

/* ---------------- зимняя уборка: разбрасыватель песка ---------------- */

function buildGritter() {
  const g = new THREE.Group();
  const white = new THREE.MeshStandardMaterial({ color: '#e9ecf1', roughness: 0.55, metalness: 0.25 });
  const yellow = new THREE.MeshStandardMaterial({ color: '#f2b21c', roughness: 0.5, metalness: 0.2 });
  const dark = new THREE.MeshStandardMaterial({ color: '#2a2f38', roughness: 0.85 });
  const steel = new THREE.MeshStandardMaterial({ color: '#9aa3ad', roughness: 0.45, metalness: 0.6 });
  const glass = new THREE.MeshStandardMaterial({ color: '#16202c', roughness: 0.2, metalness: 0.7 });

  const cab = new THREE.Mesh(new THREE.BoxGeometry(2.3, 1.85, 2.4), yellow);
  cab.position.set(0, 1.75, -2.2);
  const glassF = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.85, 0.08), glass);
  glassF.position.set(0, 2.05, -3.38);
  const body = new THREE.Mesh(new THREE.BoxGeometry(2.45, 1.35, 4.3), white);
  body.position.set(0, 1.55, 1.1);
  const hopper = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.55, 3.2), steel);
  hopper.position.set(0, 2.45, 1.1);
  const spinner = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.1, 14), steel);
  spinner.position.set(0, 0.95, 3.35);
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 8),
    new THREE.MeshStandardMaterial({ color: '#ff8a00', emissive: '#ff6a00', emissiveIntensity: 2.2, roughness: 0.4 }));
  beacon.position.set(0, 2.85, -2.2);
  const plow = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.75, 0.3), steel);
  plow.position.set(0, 0.75, -3.9);
  plow.rotation.x = -0.35;
  g.add(cab, glassF, body, hopper, spinner, beacon, plow);

  const wheelGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.36, 14);
  for (const [wx, wz] of [[-1.15, -2.3], [1.15, -2.3], [-1.15, 1.0], [1.15, 1.0], [-1.15, 2.4], [1.15, 2.4]]) {
    const w = new THREE.Mesh(wheelGeo, dark);
    w.rotation.z = Math.PI / 2;
    w.position.set(wx, 0.55, wz);
    g.add(w);
  }
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  g.userData.beacon = beacon;
  return g;
}

/** Расстояние от точки до нитки маршрута, м. */
function distToPath(path, x, y) {
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const vx = b[0] - a[0], vy = b[1] - a[1];
    const L2 = vx * vx + vy * vy || 1;
    let u = ((x - a[0]) * vx + (y - a[1]) * vy) / L2;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const d = Math.hypot(x - (a[0] + vx * u), y - (a[1] + vy * u));
    if (d < best) best = d;
  }
  return best;
}

/** Ставит разбрасыватель на нитку маршрута (по расписанию уборки). */
function startWinterService() {
  if (!ROUTE_SESSION || !ROUTE_SESSION.route) { flash('Сначала выберите маршрут'); return; }
  if (!PILE_DATA || !PILE_DATA.piles.length) { flash('Сугробов на карте нет'); return; }
  const path = ROUTE_SESSION.route.path;
  // убираем только сугробы вдоль своего маршрута
  const piles = PILE_DATA.piles.filter(p => distToPath(path, p.x, p.y) < 30);
  if (!piles.length) { flash('Вдоль маршрута сугробов нет'); return; }
  WINTER = createWinterService({ path, piles, speed: TRUCK_SPEED, startS: 0 });
  if (!GRITTER) { GRITTER = buildGritter(); scene.add(GRITTER); }
  GRITTER.visible = true;
  if (G.snowpiles) G.snowpiles.visible = true;
  const cb = $('t-snowpiles');
  if (cb) cb.checked = true;
  flash('Уборка: разбрасыватель вышел на маршрут');
  updateWinterHud();
}

function stopWinterService() {
  if (GRITTER) GRITTER.visible = false;
  updateWinterHud();
}

function updateWinter(dt) {
  if (!WINTER || !GRITTER || !GRITTER.visible) return;
  const res = WINTER.update(dt);
  const st = WINTER.state;
  GRITTER.position.set(st.x, Y.road + 0.02, -st.y);
  GRITTER.rotation.y = -st.heading - Math.PI / 2;
  const bc = GRITTER.userData.beacon;
  if (bc) bc.material.emissiveIntensity = 1.4 + Math.sin(performance.now() * 0.006) * 1.1;
  if (res.touched && res.touched.length) {
    for (const i of res.touched) applyPileCleared(i);
    flushPileInstances();
  }
  if (st.s - (WINTER.lastHud || 0) > 25) { WINTER.lastHud = st.s; updateWinterHud(); }
}

/* ============================================ редактор: столбы и провода */
function buildUserPoles() {
  let g = G.userpoles;
  if (!g) { g = new THREE.Group(); scene.add(g); G.userpoles = g; }
  while (g.children.length) {
    const c = g.children.pop();
    if (c.geometry) c.geometry.dispose();
    g.remove(c);
  }
  const poleMat = new THREE.MeshStandardMaterial({ color: '#5c6168', roughness: 0.6, metalness: 0.5 });
  state.poles.forEach((p, i) => {
    const grp = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.15, 8.6, 8), poleMat);
    pole.position.y = Y.walk + 4.3;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.09, 0.09), poleMat);
    arm.position.set(0.85, Y.walk + 8.45, 0);
    const ins = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.24, 8),
      new THREE.MeshStandardMaterial({ color: '#e6e2d6', roughness: 0.3 }));
    ins.position.set(1.45, Y.walk + 8.3, 0);
    const hitProxy = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, 9.2, 6),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false }));
    hitProxy.position.y = Y.walk + 4.6;
    grp.add(pole, arm, ins, hitProxy);
    grp.position.set(p[0], TERR ? TERR.heightWorld(p[0], -p[1]) : 0, -p[1]);
    grp.userData = { type: 'pole', idx: i };
    grp.traverse(o => { o.userData.poleIdx = i; });
    g.add(grp);
  });
}

function buildUserWires() {
  let g = G.userwires;
  if (!g) { g = new THREE.Group(); scene.add(g); G.userwires = g; }
  while (g.children.length) {
    const c = g.children.pop();
    if (c.geometry) c.geometry.dispose();
    g.remove(c);
  }
  const mat = new THREE.LineBasicMaterial({ color: '#2b3036', transparent: true, opacity: 0.9 });
  state.wires.forEach((w, i) => {
    const a = state.poles[w[0]], b = state.poles[w[1]];
    if (!a || !b) return;
    const ax = a[0], ay = -a[1], bx2 = b[0], by2 = -b[1];
    const len = Math.hypot(bx2 - ax, by2 - ay);
    const sag = Math.min(1.5, len * 0.02);
    const nx = -(by2 - ay) / (len || 1), nz = (bx2 - ax) / (len || 1);
    const pts = [];
    for (const off of [-0.55, 0.55]) {
      for (let k = 0; k < 12; k++) {
        const t0 = k / 12, t1 = (k + 1) / 12;
        const p0 = (t) => {
          const x = ax + (bx2 - ax) * t + nx * off;
          const z = ay + (by2 - ay) * t + nz * off;
          const y = Y.walk + 8.3 - Math.sin(t * Math.PI) * sag;
          return [x, y, z];
        };
        const q0 = p0(t0), q1 = p0(t1);
        pts.push(q0[0], q0[1], q0[2], q1[0], q1[1], q1[2]);
      }
      // подвесы
      for (let k = 1; k < 6; k++) {
        const t = k / 6;
        const x = ax + (bx2 - ax) * t + nx * off;
        const z = ay + (by2 - ay) * t + nz * off;
        pts.push(x, Y.walk + 8.3 - Math.sin(t * Math.PI) * sag, z,
                 x, Y.walk + 6.4 - Math.sin(t * Math.PI) * sag, z);
      }
    }
    if (!pts.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const line = new THREE.LineSegments(geo, mat);
    line.userData = { type: 'wire', idx: i };
    g.add(line);
  });
}

function nearestUserPole(x, y, maxD = 12) {
  let best = -1, bd = maxD * maxD;
  state.poles.forEach((p, i) => {
    const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

function removeUserPole(idx) {
  state.poles.splice(idx, 1);
  state.wires = state.wires
    .filter(([a, b]) => a !== idx && b !== idx)
    .map(([a, b]) => [a > idx ? a - 1 : a, b > idx ? b - 1 : b]);
  buildUserPoles();
  buildUserWires();
  saveEdits();
}

function rebuildUserNetwork() {
  buildUserPoles();
  buildUserWires();
  saveEdits();
}


/* ================================================================ ИИ-трафик */
const TRAFFIC = { cars: [], body: null, glass: null, wheels: null, t: 0 };

function offsetPolyline(pts, off) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    let nx = -(b[1] - a[1]), ny = (b[0] - a[0]);
    const L = Math.hypot(nx, ny) || 1;
    nx /= L; ny /= L;
    out.push([pts[i][0] + nx * off, pts[i][1] + ny * off]);
  }
  return out;
}

function buildTraffic() {
  const root = group('traffic');
  TRAFFIC.cars.length = 0;
  const cands = [];
  for (const rd of mapData.roads || []) {
    const w = rd.w || 6;
    if (w < 8 || rd.t) continue;
    let L = 0;
    for (let i = 1; i < rd.p.length; i++) L += Math.hypot(rd.p[i][0] - rd.p[i - 1][0], rd.p[i][1] - rd.p[i - 1][1]);
    if (L > 180 && L < 1400) cands.push({ p: rd.p, w, L });
  }
  if (!cands.length) return;

  const N = 16;
  for (let i = 0; i < N; i++) {
    const c0 = cands[(Math.random() * cands.length) | 0];
    const lane = offsetPolyline(c0.p, -Math.min(3.4, c0.w * 0.25));
    const cum = [0];
    for (let k = 1; k < lane.length; k++) {
      cum.push(cum[k - 1] + Math.hypot(lane[k][0] - lane[k - 1][0], lane[k][1] - lane[k - 1][1]));
    }
    const total = cum[cum.length - 1];
    if (total < 120) continue;
    TRAFFIC.cars.push({
      lane, cum, total,
      s: Math.random() * total,
      dir: Math.random() < 0.5 ? 1 : -1,
      v: 6 + Math.random() * 6,
      vmax: 9 + Math.random() * 7,
      color: ['#e8e9ec', '#20242a', '#9aa2ab', '#5a6470', '#b8bcc2', '#2f4a6b', '#8c2f2f', '#3d5c46'][(Math.random() * 8) | 0],
      x: 0, y: 0, fx: 1, fy: 0,
    });
  }
  if (!TRAFFIC.cars.length) return;

  const bodyGeo = mergeGeometries([
    bx(4.25, 0.58, 1.80, 0, 0.60, 0),
    bx(2.02, 0.60, 1.60, -0.05, 1.19, 0),
    bx(4.10, 0.16, 1.72, 0, 0.34, 0),
  ], false);
  const glassGeo = bx(2.06, 0.40, 1.64, -0.05, 1.22, 0);
  const wheelGeos = [];
  for (const sx of [-1.32, 1.32]) for (const sz of [-0.86, 0.86]) {
    const g = new THREE.CylinderGeometry(0.33, 0.33, 0.22, 10);
    g.rotateX(Math.PI / 2);
    g.translate(sx, 0.33, sz);
    wheelGeos.push(g);
  }
  const wheelGeo = mergeGeometries(wheelGeos, false);
  const n = TRAFFIC.cars.length;
  TRAFFIC.body = new THREE.InstancedMesh(bodyGeo,
    new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.55, envMapIntensity: 1.1 }), n);
  TRAFFIC.glass = new THREE.InstancedMesh(glassGeo,
    new THREE.MeshStandardMaterial({ color: '#1b2630', roughness: 0.08, metalness: 0.25 }), n);
  TRAFFIC.wheels = new THREE.InstancedMesh(wheelGeo,
    new THREE.MeshStandardMaterial({ color: '#14161a', roughness: 0.9 }), n);
  const col = new THREE.Color();
  TRAFFIC.cars.forEach((c, i) => {
    TRAFFIC.body.setColorAt(i, col.set(c.color));
  });
  if (TRAFFIC.body.instanceColor) TRAFFIC.body.instanceColor.needsUpdate = true;
  for (const im of [TRAFFIC.body, TRAFFIC.glass, TRAFFIC.wheels]) {
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    im.castShadow = true;
    root.add(im);
  }
  placeTrafficCars();
}

function sampleLane(car) {
  const { lane, cum, total, s } = car;
  const d = Math.max(0, Math.min(total, s));
  let lo = 0, hi = cum.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid; else hi = mid;
  }
  const segLen = Math.max(0.001, cum[hi] - cum[lo]);
  const t = (d - cum[lo]) / segLen;
  const a = lane[lo], b = lane[hi];
  car.x = a[0] + (b[0] - a[0]) * t;
  car.y = a[1] + (b[1] - a[1]) * t;
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  car.fx = (b[0] - a[0]) / L * car.dir;
  car.fy = (b[1] - a[1]) / L * car.dir;
}

function placeTrafficCars() {
  if (!TRAFFIC.body) return;
  const o = new THREE.Object3D();
  for (let i = 0; i < TRAFFIC.cars.length; i++) {
    const car = TRAFFIC.cars[i];
    sampleLane(car);
    o.position.set(car.x, Y.road + 0.02 + (TERR ? TERR.height(car.x, car.y) : 0), -car.y);
    o.rotation.set(0, Math.atan2(-car.fy, car.fx), 0);
    o.scale.setScalar(1);
    o.updateMatrix();
    TRAFFIC.body.setMatrixAt(i, o.matrix);
    TRAFFIC.glass.setMatrixAt(i, o.matrix);
    TRAFFIC.wheels.setMatrixAt(i, o.matrix);
  }
  for (const im of [TRAFFIC.body, TRAFFIC.glass, TRAFFIC.wheels]) im.instanceMatrix.needsUpdate = true;
}

function updateTraffic(dt) {
  if (!TRAFFIC.body || !TRAFFIC.cars.length) return;
  for (let i = 0; i < TRAFFIC.cars.length; i++) {
    const car = TRAFFIC.cars[i];
    let target = car.vmax;

    // светофор
    for (const cr of CROSS) {
      const dx = cr.x - car.x, dy = cr.y - car.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 30 || dist < 1) continue;
      const dot = (dx * car.fx + dy * car.fy) / dist;
      if (dot < 0.7) continue;
      const axDot = Math.abs(car.fx * cr.ax[0] + car.fy * cr.ax[1]);
      const ayDot = Math.abs(car.fx * cr.ay[0] + car.fy * cr.ay[1]);
      const axis = axDot > ayDot ? 0 : 1;
      const lt = (LIGHTS.t + cr.phase) % LIGHTS.cycle;
      const green = axis === 0 ? (lt < 9) : (lt >= 12 && lt < 21);
      const yellow = (lt >= 9 && lt < 12) || lt >= 21;
      if (!green && dist < (yellow ? 8 : 15)) { target = 0; break; }
      break;
    }

    // дистанция до впереди идущей машины
    for (let j = 0; j < TRAFFIC.cars.length; j++) {
      if (i === j) continue;
      const o2 = TRAFFIC.cars[j];
      const dx = o2.x - car.x, dy = o2.y - car.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 13 || dist < 0.01) continue;
      const dot = (dx * car.fx + dy * car.fy) / dist;
      if (dot > 0.75) { target = Math.min(target, Math.max(0, (dist - 6) * 1.6)); break; }
    }

    const acc = target > car.v ? 5.5 : 11.0;
    if (car.v < target) car.v = Math.min(target, car.v + acc * dt);
    else car.v = Math.max(target, car.v - acc * dt);

    car.s += car.v * dt * car.dir;
    if (car.s > car.total - 2) { car.s = car.total - 2; car.dir = -1; car.v = Math.min(car.v, 4); }
    if (car.s < 2) { car.s = 2; car.dir = 1; car.v = Math.min(car.v, 4); }
  }
  placeTrafficCars();
}

window.__cross = CROSS;
window.__phys = PHYS;
window.__peds = PEDS;
window.__precip = PRECIP;
window.__startDrive = () => startDrive();
window.__pick = (nx, ny) => {           // nx, ny — доли экрана 0…1
  const rc = new THREE.Raycaster();
  rc.setFromCamera(new THREE.Vector2(nx * 2 - 1, -(ny * 2 - 1)), camera);
  const hits = rc.intersectObjects(scene.children, true).slice(0, 4);
  return hits.map(h => ({
    d: +h.distance.toFixed(1),
    type: h.object.type, geom: h.object.geometry ? h.object.geometry.type : '',
    inst: h.instanceId !== undefined ? h.instanceId : null,
    scale: h.object.scale ? [h.object.scale.x, h.object.scale.y, h.object.scale.z].map(v => +v.toFixed(2)) : null,
    group: (() => { let o = h.object; while (o && o.parent && o.parent !== scene) o = o.parent; return o ? o.name : ''; })(),
    color: h.object.material && h.object.material.color ? '#' + h.object.material.color.getHexString() : '',
  }));
};
window.__dbg = () => {
  const rd = (typeof nearestRoadInfo === 'function') ? nearestRoadInfo(PHYS.x, -PHYS.z) : null;
  return {
    driving: PHYS.driving, x: +PHYS.x.toFixed(1), z: +PHYS.z.toFixed(1),
    speed: +PHYS.speed.toFixed(2), heading: +PHYS.heading.toFixed(3),
    model: RIG ? 'glb' : 'proc', busVisible: !!(PHYS.bus && PHYS.bus.visible),
    cam: [+camera.position.x.toFixed(1), +camera.position.y.toFixed(1), +camera.position.z.toFixed(1)],
    road: rd ? { d: +rd.d.toFixed(2), w: rd.w } : null,
    onWire: PHYS.onWire, route: ROUTE ? ROUTE.ref : null,
    hits: DRIVE.hits, dbg: { ...DBG }, blocked: DRIVE.blocked ? DRIVE.blocked(PHYS.x, PHYS.z, PHYS.heading) : null,
    fps: $('fps') ? $('fps').textContent : '',
  };
};
window.__stopDrive = () => stopDrive();
window.__traffic = TRAFFIC;
window.__lights = LIGHTS;
window.__scene = scene;
window.__sun = sun;
window.__renderer = renderer;
window.__state = state;
window.__THREE = THREE;
/* отладочный доступ: камера, слои, данные (используется scripts/probe.py и самопроверкой) */
window.__camera = camera;
window.__controls = controls;
window.__groups = G;
window.__mapData = () => mapData;
boot();

/* ================================================================ фонари */
let lampPositions = [];
let lampHeadMat = null;
let lampLights = [];

function buildLamps() {
  const root = group('lamps');
  lampPositions = [];
  const poleGeos = [];
  const headGeos = [];
  const tmp = new THREE.Object3D();

  for (const rd of mapData.roads || []) {
    const w = rd.w || 6;
    if (w < 5.5 || rd.t) continue;
    const pts = rd.p;
    let acc = 20;
    for (let i = 1; i < pts.length; i++) {
      const ax = pts[i - 1][0], ay = pts[i - 1][1];
      const bx = pts[i][0], by = pts[i][1];
      const L = Math.hypot(bx - ax, by - ay);
      if (L < 0.5) continue;
      const ux = (bx - ax) / L, uy = (by - ay) / L;
      while (acc < L) {
        const px = ax + ux * acc, py = ay + uy * acc;
        const side = (lampPositions.length % 2) ? 1 : -1;
        const nx = -uy, ny = ux;
        // фонарь тоже ставим по правилу «за бордюром»: на перекрёстках он не должен стоять на асфальте
        const pl = polePlacement([px, py], ux, uy, side, w, nearestRoadInfo(px, py), nearestRoadInfo);
        if (pl.skip) { acc += 46; continue; }
        const lx = pl.x, ly = pl.y;
        const dx = -nx * side, dy = -ny * side;             // к оси дороги
        lampPositions.push([lx, ly, dx, dy]);
        acc += 46;
      }
      acc = Math.max(0, acc - L);
    }
  }
  if (!lampPositions.length) return;

  const pole = new THREE.CylinderGeometry(0.085, 0.115, 8.6, 7);
  pole.translate(0, 4.3, 0);
  const arm = new THREE.BoxGeometry(1.75, 0.09, 0.09);
  arm.translate(0.85, 8.45, 0);
  const fix = new THREE.BoxGeometry(0.09, 0.5, 0.09);
  fix.translate(0.12, 8.2, 0);
  const poleGeo = mergeGeometries([pole, arm, fix], false);
  const headGeo = new THREE.BoxGeometry(0.62, 0.13, 0.26);
  headGeo.translate(1.62, 8.38, 0);

  const poleMat = new THREE.MeshStandardMaterial({ color: '#4a4f55', roughness: 0.65, metalness: 0.45 });
  lampHeadMat = new THREE.MeshStandardMaterial({
    color: '#8d949c', roughness: 0.4, metalness: 0.3,
    emissive: new THREE.Color('#ffe6b4'), emissiveIntensity: 0,
  });

  const poles = new THREE.InstancedMesh(poleGeo, poleMat, lampPositions.length);
  const heads = new THREE.InstancedMesh(headGeo, lampHeadMat, lampPositions.length);
  for (let i = 0; i < lampPositions.length; i++) {
    const [lx, ly, dx, dy] = lampPositions[i];
    tmp.position.set(lx, Y.walk, -ly);
    tmp.rotation.set(0, Math.atan2(dy, dx), 0);
    tmp.scale.setScalar(1);
    tmp.updateMatrix();
    poles.setMatrixAt(i, tmp.matrix);
    heads.setMatrixAt(i, tmp.matrix);
  }
  poles.instanceMatrix.needsUpdate = true;
  heads.instanceMatrix.needsUpdate = true;
  poles.castShadow = true;
  root.add(poles);
  root.add(heads);

  // ближние к камере фонари получают настоящий источник света ночью
  for (let k = 0; k < 12; k++) {
    const pl = new THREE.PointLight(0xffd2a0, 0, 58, 2.0);
    pl.visible = false;
    scene.add(pl);
    lampLights.push(pl);
  }
}

const envMats = [];
function collectEnvMats() {
  envMats.length = 0;
  const seen = new Set();
  scene.traverse(o => {
    const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
    for (const m of mats) {
      if (!m || seen.has(m) || m.envMapIntensity === undefined) continue;
      seen.add(m);
      envMats.push([m, m.envMapIntensity]);
    }
  });
}

function updateLampLights() {
  if (!lampLights.length || !lampPositions.length) return;
  const night = 1 - dayFactor;
  if (night < 0.06) {
    for (const l of lampLights) l.visible = false;
    return;
  }
  const t = controls.target;
  const near = [];
  for (let i = 0; i < lampPositions.length; i += 3) {
    const [lx, ly] = lampPositions[i];
    const d = (lx - t.x) ** 2 + (-ly - t.z) ** 2;
    near.push([d, i]);
  }
  near.sort((a, b) => a[0] - b[0]);
  for (let k = 0; k < lampLights.length; k++) {
    const l = lampLights[k];
    const item = near[k];
    if (!item) { l.visible = false; continue; }
    const [lx, ly, dx, dy] = lampPositions[item[1]];
    l.position.set(lx + dx * 1.7, 8.2, -(ly + dy * 1.7));
    l.intensity = 130 * night;
    l.visible = true;
  }
}

/* ================================================================ машины */
function bx(w, h, d, x, y, z) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g;
}

function buildCars() {
  const root = group('cars');
  const spots = (state._parkSpots || []).slice();
  const CAR_COLS = ['#e8e9ec', '#20242a', '#9aa2ab', '#5a6470', '#b8bcc2', '#2f4a6b',
    '#8c2f2f', '#3d5c46', '#c9b28a', '#f0efe9', '#7a8a99', '#b03a2e'];

  const addSpot = (x, y) => {
    if (buildingAt(x, y) >= 0) return false;
    spots.push([x, y, Math.atan2(Math.random() - 0.5, Math.random() - 0.5) + Math.PI * 0.5,
      CAR_COLS[(Math.random() * CAR_COLS.length) | 0]]);
    return true;
  };

  // припаркованные машины — только вне проезжей части: парковки и дворы
  for (const lu of mapData.landuse || []) {
    const k = lu.k || '';
    if (k !== 'parking' && k !== 'residential') continue;
    const ring = lu.p;
    if (!ring || ring.length < 4) continue;
    let minx = 1e18, maxx = -1e18, miny = 1e18, maxy = -1e18;
    for (const q of ring) {
      minx = Math.min(minx, q[0]); maxx = Math.max(maxx, q[0]);
      miny = Math.min(miny, q[1]); maxy = Math.max(maxy, q[1]);
    }
    const area = (maxx - minx) * (maxy - miny);
    if (area < 120 || area > 26000) continue;
    const n = Math.min(24, Math.round(area / 220));
    for (let k2 = 0; k2 < n; k2++) {
      const x = minx + Math.random() * (maxx - minx);
      const y = miny + Math.random() * (maxy - miny);
      if (buildingAt(x, y) >= 0) continue;
      if (roadClearance(x, y) < 2.0) continue;      // не на асфальте
      addSpot(x, y);
      if (spots.length > 3600) break;
    }
    if (spots.length > 3600) break;
  }
  if (!spots.length) return;

  const bodyGeo = mergeGeometries([
    bx(4.25, 0.58, 1.80, 0, 0.60, 0),
    bx(2.02, 0.60, 1.60, -0.05, 1.19, 0),
    bx(4.10, 0.16, 1.72, 0, 0.34, 0),
  ], false);
  const glassGeo = bx(2.06, 0.40, 1.64, -0.05, 1.22, 0);
  const wheelGeos = [];
  for (const sx of [-1.32, 1.32]) for (const sz of [-0.86, 0.86]) {
    const g = new THREE.CylinderGeometry(0.33, 0.33, 0.22, 12);
    g.rotateX(Math.PI / 2);
    g.translate(sx, 0.33, sz);
    wheelGeos.push(g);
  }
  const wheelGeo = mergeGeometries(wheelGeos, false);

  const bodyMat = new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.55, envMapIntensity: 1.1 });
  const glassMat = new THREE.MeshStandardMaterial({ color: '#1b2630', roughness: 0.08, metalness: 0.25, envMapIntensity: 1.3 });
  const wheelMat = new THREE.MeshStandardMaterial({ color: '#14161a', roughness: 0.9, metalness: 0.05 });

  const body = new THREE.InstancedMesh(bodyGeo, bodyMat, spots.length);
  const glass = new THREE.InstancedMesh(glassGeo, glassMat, spots.length);
  const wheels = new THREE.InstancedMesh(wheelGeo, wheelMat, spots.length);
  const o = new THREE.Object3D();
  const col = new THREE.Color();
  for (let i = 0; i < spots.length; i++) {
    o.position.set(spots[i][0], Y.road + 0.02, -spots[i][1]);
    o.rotation.set(0, spots[i][2], 0);
    o.scale.setScalar(1);
    o.updateMatrix();
    body.setMatrixAt(i, o.matrix);
    glass.setMatrixAt(i, o.matrix);
    wheels.setMatrixAt(i, o.matrix);
    col.set(spots[i][3]);
    body.setColorAt(i, col);
  }
  for (const im of [body, glass, wheels]) {
    im.instanceMatrix.needsUpdate = true;
    im.castShadow = true;
    im.receiveShadow = true;
    root.add(im);
  }
  if (body.instanceColor) body.instanceColor.needsUpdate = true;
}

/* ============================================== фурнитура контактной сети */
function buildCatenaryDetails() {
  if (!wirePoles.length) return;
  const root = G.wire || group('wire');
  const arms = [], insus = [];
  const tmp = new THREE.Object3D();
  const H = 6.4;

  for (const [px, py, ux, uy, side, w] of wirePoles) {
    const nx = -uy, ny = ux;
    const dx = -nx * side, dy = -ny * side;          // к оси дороги
    const yaw = Math.atan2(dy, dx);
    // кронштейн
    tmp.position.set(px, H + 0.55, -py);
    tmp.rotation.set(0, yaw, 0);
    tmp.scale.set(1, 1, 1);
    tmp.updateMatrix();
    arms.push(tmp.matrix.clone());
    // изоляторы на концах кронштейна
    for (const off of [0.62, 1.45]) {
      tmp.position.set(px + dx * off, H + 0.55, -(py + dy * off));
      tmp.updateMatrix();
      insus.push(tmp.matrix.clone());
    }
    // оттяжка к опоре
    tmp.position.set(px + dx * 0.2, H + 1.35, -(py + dy * 0.2));
    tmp.updateMatrix();
    arms.push(tmp.matrix.clone());
  }

  const armGeo = new THREE.BoxGeometry(0.09, 0.09, 1.6);
  armGeo.rotateY(Math.PI / 2);
  armGeo.translate(0.8, 0, 0);
  const armMat = new THREE.MeshStandardMaterial({ color: '#5a6066', roughness: 0.6, metalness: 0.5 });
  const im1 = new THREE.InstancedMesh(armGeo, armMat, arms.length);
  arms.forEach((m, i) => im1.setMatrixAt(i, m));
  im1.instanceMatrix.needsUpdate = true;
  im1.castShadow = true;
  root.add(im1);

  const insGeo = new THREE.CylinderGeometry(0.075, 0.075, 0.24, 8);
  const insMat = new THREE.MeshStandardMaterial({ color: '#d8d3c6', roughness: 0.35, metalness: 0.05 });
  const im2 = new THREE.InstancedMesh(insGeo, insMat, insus.length);
  insus.forEach((m, i) => im2.setMatrixAt(i, m));
  im2.instanceMatrix.needsUpdate = true;
  root.add(im2);
}
