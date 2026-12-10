import * as THREE from 'three/webgpu';
import { worldUniforms } from './materials.js';
import { GRID, BLOCK, STREET, PITCH, HALF, SIDEWALK_H, blockRect, roadCenter, isPark, districtOf } from './city.js';
import { mulberry32 } from '../core/utils.js';
import { instanceProp } from './props.js';
import {
  attribute, positionGeometry, uv, texture, vec2, vec3, float, fract, floor, step, abs, clamp, mix, dot, sin, select, smoothstep, materialColor, materialEmissive,
} from 'three/tsl';

/**
 * Secondary city dressing built from specs collected during generation:
 * roof vents, skylights, solar arrays, AC fans, fire escapes, awnings and billboards.
 */

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const Y = new THREE.Vector3(0, 1, 0);

function compose(x, y, z, rotY, sx, sy, sz, pitch = 0) {
  _e.set(0, rotY, pitch, 'YXZ');
  _q.setFromEuler(_e);
  _p.set(x, y, z);
  _s.set(sx, sy, sz);
  return _m.compose(_p, _q, _s);
}

function instanced(geo, mat, list, fill, { cast = true, receive = true } = {}) {
  if (!list.length) return null;
  const mesh = new THREE.InstancedMesh(geo, mat, list.length);
  list.forEach((it, i) => mesh.setMatrixAt(i, fill(it, i)));
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  mesh.computeBoundingSphere();
  return mesh;
}

/** Per-instance x scale as an attribute (node materials see the instance matrix only after their own code). */
function bakeScaleX(mesh) {
  if (!mesh) return mesh;
  const n = mesh.count, sx = new Float32Array(n), a = mesh.instanceMatrix.array;
  for (let i = 0; i < n; i++) sx[i] = Math.hypot(a[i * 16], a[i * 16 + 1], a[i * 16 + 2]);
  mesh.geometry.setAttribute('aSX', new THREE.InstancedBufferAttribute(sx, 1));
  return mesh;
}

/** Move instance colours into an attribute the material can read and override. */
function bakeColor(mesh) {
  mesh.geometry.setAttribute('aColor', new THREE.InstancedBufferAttribute(mesh.instanceColor.array.slice(), 3));
  mesh.instanceColor = null;
  return mesh;
}

// ------------------------------------------------------------------ ad atlas
let _adTex = null;
export function adAtlas() {
  if (_adTex) return _adTex;
  const W = 1024, H = 1024, cw = 512, ch = 256;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const font = (w, s, f = 'Arial Black, Helvetica, sans-serif') => `${w} ${s}px ${f}`;
  const ads = [
    (x, y) => { // Nova Cola
      const gr = g.createLinearGradient(x, y, x + cw, y + ch);
      gr.addColorStop(0, '#d0141c'); gr.addColorStop(1, '#7a0610');
      g.fillStyle = gr; g.fillRect(x, y, cw, ch);
      g.fillStyle = 'rgba(255,255,255,0.15)';
      for (let i = 0; i < 6; i++) { g.beginPath(); g.arc(x + 420, y + 128, 30 + i * 28, 0, Math.PI * 2); g.fill(); }
      g.fillStyle = '#fff'; g.font = font('italic 900', 78); g.fillText('NOVA', x + 30, y + 118);
      g.font = font('italic 900', 78); g.fillText('COLA', x + 30, y + 196);
      g.font = font('bold', 22, 'Arial, sans-serif'); g.fillText('TASTE THE SPARK', x + 34, y + 232);
    },
    (x, y) => { // Skyline Air
      const gr = g.createLinearGradient(x, y, x, y + ch);
      gr.addColorStop(0, '#1b5fd6'); gr.addColorStop(1, '#9fd4ff');
      g.fillStyle = gr; g.fillRect(x, y, cw, ch);
      g.fillStyle = '#ffffff';
      g.beginPath(); g.moveTo(x + 300, y + 120); g.lineTo(x + 480, y + 90); g.lineTo(x + 490, y + 102); g.lineTo(x + 330, y + 140); g.fill();
      g.beginPath(); g.moveTo(x + 400, y + 100); g.lineTo(x + 360, y + 40); g.lineTo(x + 380, y + 38); g.lineTo(x + 440, y + 98); g.fill();
      g.font = font('900', 64); g.fillText('SKYLINE', x + 28, y + 150);
      g.font = font('bold', 30, 'Arial, sans-serif'); g.fillText('AIR  ·  Fly New Harbor', x + 32, y + 200);
    },
    (x, y) => { // Pulse 98.4
      g.fillStyle = '#12051f'; g.fillRect(x, y, cw, ch);
      g.strokeStyle = '#ff3fd0'; g.lineWidth = 6; g.beginPath();
      for (let i = 0; i <= 40; i++) { const px = x + 20 + i * 12; const py = y + 200 + Math.sin(i * 0.9) * (i % 3 ? 14 : 34); i ? g.lineTo(px, py) : g.moveTo(px, py); }
      g.stroke();
      g.fillStyle = '#ff6be0'; g.font = font('900', 96); g.fillText('PULSE', x + 30, y + 120);
      g.fillStyle = '#5ff0ff'; g.font = font('bold', 44, 'Arial, sans-serif'); g.fillText('98.4 FM', x + 340, y + 118);
    },
    (x, y) => { // Zen Noodle
      g.fillStyle = '#ff8a1c'; g.fillRect(x, y, cw, ch);
      g.fillStyle = '#1a1412'; g.beginPath(); g.arc(x + 410, y + 150, 80, 0, Math.PI); g.fill();
      g.fillRect(x + 320, y + 140, 180, 12);
      g.strokeStyle = '#1a1412'; g.lineWidth = 6;
      g.beginPath(); g.moveTo(x + 380, y + 135); g.lineTo(x + 450, y + 30); g.moveTo(x + 400, y + 135); g.lineTo(x + 470, y + 40); g.stroke();
      g.fillStyle = '#1a1412'; g.font = font('900', 70); g.fillText('ZEN', x + 30, y + 110);
      g.font = font('900', 54); g.fillText('NOODLE', x + 30, y + 175);
      g.font = font('bold', 24, 'Arial, sans-serif'); g.fillText('OPEN LATE', x + 34, y + 222);
    },
    (x, y) => { // Volt energy
      g.fillStyle = '#0b0f0b'; g.fillRect(x, y, cw, ch);
      g.fillStyle = '#9dff2e';
      g.beginPath(); g.moveTo(x + 400, y + 20); g.lineTo(x + 350, y + 140); g.lineTo(x + 395, y + 140); g.lineTo(x + 360, y + 240); g.lineTo(x + 470, y + 100); g.lineTo(x + 420, y + 100); g.lineTo(x + 460, y + 20); g.fill();
      g.font = font('900', 110); g.fillText('VOLT', x + 24, y + 150);
      g.fillStyle = '#ffffff'; g.font = font('bold', 26, 'Arial, sans-serif'); g.fillText('ENERGY THAT SWINGS', x + 28, y + 205);
    },
    (x, y) => { // Harbor Bank
      g.fillStyle = '#0d1f3c'; g.fillRect(x, y, cw, ch);
      g.strokeStyle = '#d8b24a'; g.lineWidth = 4; g.strokeRect(x + 14, y + 14, cw - 28, ch - 28);
      g.fillStyle = '#d8b24a';
      for (let i = 0; i < 4; i++) g.fillRect(x + 380 + i * 22, y + 80, 12, 90);
      g.beginPath(); g.moveTo(x + 370, y + 80); g.lineTo(x + 427, y + 45); g.lineTo(x + 484, y + 80); g.fill();
      g.font = font('bold', 52, 'Georgia, serif'); g.fillText('HARBOR', x + 40, y + 112);
      g.fillText('BANK', x + 40, y + 168);
      g.fillStyle = '#ffffff'; g.font = font('italic', 22, 'Georgia, serif'); g.fillText('Your city. Your money.', x + 42, y + 214);
    },
    (x, y) => { // Moonlight
      const gr = g.createRadialGradient(x + 400, y + 90, 10, x + 400, y + 90, 260);
      gr.addColorStop(0, '#3a2a6a'); gr.addColorStop(1, '#07060f');
      g.fillStyle = gr; g.fillRect(x, y, cw, ch);
      g.fillStyle = '#f5ecd0'; g.beginPath(); g.arc(x + 400, y + 90, 50, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#2a1f4f'; g.beginPath(); g.arc(x + 422, y + 78, 46, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#f5ecd0'; g.font = font('bold', 64, 'Georgia, serif'); g.fillText('MOONLIGHT', x + 26, y + 190);
      g.font = font('bold', 22, 'Arial, sans-serif'); g.fillText('NOW PLAYING · HARBOR THEATER', x + 30, y + 230);
    },
    (x, y) => { // Quanta phone
      g.fillStyle = '#f2f2f2'; g.fillRect(x, y, cw, ch);
      g.fillStyle = '#111'; g.beginPath(); g.roundRect ? g.roundRect(x + 360, y + 30, 100, 200, 18) : g.rect(x + 360, y + 30, 100, 200); g.fill();
      const gr = g.createLinearGradient(x + 366, y + 36, x + 454, y + 224);
      gr.addColorStop(0, '#38f5e2'); gr.addColorStop(1, '#6a4cff');
      g.fillStyle = gr; g.fillRect(x + 368, y + 40, 84, 180);
      g.fillStyle = '#111'; g.font = font('300', 70, 'Helvetica, Arial, sans-serif'); g.fillText('quanta', x + 30, y + 130);
      g.font = font('bold', 26, 'Helvetica, Arial, sans-serif'); g.fillText('X  ·  See more.', x + 34, y + 180);
    },
  ];
  ads.forEach((draw, i) => {
    const x = (i % 2) * cw, y = Math.floor(i / 2) * ch;
    g.save();
    g.beginPath();
    g.rect(x, y, cw, ch);
    g.clip();
    draw(x, y);
    g.restore();
  });
  _adTex = new THREE.CanvasTexture(c);
  _adTex.colorSpace = THREE.SRGBColorSpace;
  _adTex.anisotropy = 8;
  return _adTex;
}

// ------------------------------------------------------------------ builders
export function buildCityDetails(city) {
  const P = city._props;
  const group = city.group;
  const metal = new THREE.MeshStandardMaterial({ color: 0x8c9196, roughness: 0.45, metalness: 0.7 });
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x1d2023, roughness: 0.55, metalness: 0.6 });
  const add = (o) => o && group.add(o);
  buildStreetProps(city, add);

  // roof vents: stack + rain cap
  const ventGeo = new THREE.CylinderGeometry(1, 1, 1, 10, 1, true);
  ventGeo.translate(0, 0.5, 0);
  add(instanced(ventGeo, metal, P.vent, (v) => compose(v.x, v.y, v.z, 0, v.r, v.h, v.r)));
  const capGeo = new THREE.ConeGeometry(1.35, 0.5, 12);
  capGeo.translate(0, 0.45, 0);
  add(instanced(capGeo, metal, P.vent, (v) => compose(v.x, v.y + v.h, v.z, 0, v.r, v.r * 1.2, v.r)));

  // ductwork and pipe runs (with small support blocks)
  const galv = new THREE.MeshStandardMaterial({ color: 0x9aa0a5, roughness: 0.38, metalness: 0.8 });
  const unit = new THREE.BoxGeometry(1, 1, 1);
  add(instanced(unit, galv, P.duct, (d) => compose((d.x0 + d.x1) / 2, (d.y0 + d.y1) / 2, (d.z0 + d.z1) / 2, 0, d.x1 - d.x0, d.y1 - d.y0, d.z1 - d.z0)));
  const sup = [];
  for (const d of P.duct) {
    const alongX = d.x1 - d.x0 > d.z1 - d.z0, L = alongX ? d.x1 - d.x0 : d.z1 - d.z0;
    for (let u = 0.8; u < L - 0.3; u += 2.4) sup.push(alongX ? { x: d.x0 + u, z: (d.z0 + d.z1) / 2, top: d.y0, h: 0.18, w: 0.2, d: d.z1 - d.z0 + 0.2 } : { x: (d.x0 + d.x1) / 2, z: d.z0 + u, top: d.y0, h: 0.18, w: d.x1 - d.x0 + 0.2, d: 0.2 });
  }
  for (const p of P.pipe) for (let u = p.a + 0.5; u < p.b; u += 3) sup.push(p.ax === 'x' ? { x: u, z: p.c, top: p.y - p.r, h: 0.25, w: 0.15, d: 0.3 } : { x: p.c, z: u, top: p.y - p.r, h: 0.25, w: 0.3, d: 0.15 });
  add(instanced(unit, darkMetal, sup, (q) => compose(q.x, q.top - q.h / 2, q.z, 0, q.w, q.h, q.d)));
  const pipeGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
  pipeGeo.rotateZ(Math.PI / 2);
  const pipeMat = new THREE.MeshStandardMaterial({ color: 0x6f7378, roughness: 0.5, metalness: 0.6 });
  add(instanced(pipeGeo, pipeMat, P.pipe, (p) => compose(p.ax === 'x' ? (p.a + p.b) / 2 : p.c, p.y, p.ax === 'x' ? p.c : (p.a + p.b) / 2, p.ax === 'x' ? 0 : Math.PI / 2, p.b - p.a, p.r, p.r)));

  // skylights: glass hip with a metal frame
  const skyGeo = new THREE.CylinderGeometry(0.62, 1, 1, 4, 1);
  skyGeo.rotateY(Math.PI / 4);
  skyGeo.translate(0, 0.5, 0);
  const glass = new THREE.MeshStandardMaterial({ color: 0x0f171d, roughness: 0.05, metalness: 0.4 });
  add(instanced(skyGeo, glass, P.skylight, (s) => compose(s.x, s.y, s.z, 0, s.w * 0.72, 0.7, s.d * 0.72)));

  // solar panels: tilted dark-blue slabs with a cell grid
  const solarMat = new THREE.MeshStandardNodeMaterial({ color: 0x14244a, roughness: 0.18, metalness: 0.5 });
  {
    const cg = fract(vec2(positionGeometry.x.mul(10.0), positionGeometry.z.mul(6.0)));
    const line = step(0.06, cg.x).mul(step(0.06, cg.y)).oneMinus();
    solarMat.colorNode = mix(materialColor, vec3(0.75), line.mul(0.6));
  }
  const solarGeo = new THREE.BoxGeometry(1, 0.06, 1.7);
  add(instanced(solarGeo, solarMat, P.solar, (s) => {
    _e.set(-0.38, 0, 0, 'XYZ');
    _q.setFromEuler(_e);
    return _m.compose(_p.set(s.x, s.y + 0.75, s.z), _q, _s.set(s.len, 1, 1));
  }));

  // AC unit fans
  const fanGeo = new THREE.CylinderGeometry(1, 1, 0.08, 18);
  const fanMat = new THREE.MeshStandardMaterial({ color: 0x1a1c1e, roughness: 0.6, metalness: 0.4 });
  add(instanced(fanGeo, fanMat, P.ac.filter((a) => a.x1 - a.x0 > 1.8 && a.z1 - a.z0 > 1.8), (a) => {
    const r = Math.min(a.x1 - a.x0, a.z1 - a.z0) * 0.32;
    return compose((a.x0 + a.x1) / 2, a.y1 + 0.02, (a.z0 + a.z1) / 2, 0, r, 1, r);
  }, { cast: false }));

  // small photographed condenser units lined up beside the big rooftop plant (low and mid-rise roofs)
  {
    const rng = mulberry32(777);
    const units = [];
    for (const a of P.ac) {
      if (a.y0 > 90 || rng() > 0.45) continue;
      const n = 1 + Math.floor(rng() * 3);
      const alongX = rng() < 0.5;
      for (let k = 0; k < n; k++) {
        const t = k * 0.95 - (n - 1) * 0.47;
        units.push(alongX
          ? { x: (a.x0 + a.x1) / 2 + t, y: a.y0 + 0.32, z: a.z0 - 0.55, rot: Math.PI }
          : { x: a.x0 - 0.55, y: a.y0 + 0.32, z: (a.z0 + a.z1) / 2 + t, rot: -Math.PI / 2 });
      }
    }
    add(instanceProp('exterior_aircon_unit', units, (u) => compose(u.x, u.y, u.z, u.rot, 1, 1, 1)));
  }

  // fire escapes
  const slabGeo = new THREE.BoxGeometry(1, 0.07, 1);
  add(instanced(slabGeo, darkMetal, P.feSlab, (f) => compose(f.x, f.y, f.z, f.rot, f.w, 1, f.d)));
  const railGeo = new THREE.PlaneGeometry(1, 1);
  railGeo.translate(0, 0.5, 0);
  const railMat = new THREE.MeshStandardNodeMaterial({ color: 0x1d2023, roughness: 0.55, metalness: 0.6, side: THREE.DoubleSide });
  {
    // bars every 13 cm (in metres along the rail, so the spacing survives instance scaling) + top/mid/bottom rails
    const ru = vec2(positionGeometry.x.add(0.5).mul(attribute('aSX', 'float')), positionGeometry.y);
    const bar = step(fract(ru.x.div(0.13)), 0.16);
    const rails = step(0.93, ru.y).add(step(ru.y, 0.05)).add(step(abs(ru.y.sub(0.5)), 0.025));
    railMat.opacityNode = clamp(bar.add(rails), 0.0, 1.0);
    railMat.alphaTest = 0.5;
  }
  add(bakeScaleX(instanced(railGeo, railMat, P.feRail, (f) => compose(f.x, f.y, f.z, f.rot, f.w, 1.0, 1), { cast: false })));
  const stairGeo = new THREE.BoxGeometry(1, 0.06, 0.7);
  add(instanced(stairGeo, darkMetal, P.feStair, (f) => compose(f.x, f.y, f.z, f.rot, f.len, 1, 1, f.pitch)));

  // awnings: sloped canvas with a valance, optionally striped
  const aw = awningGeometry();
  const awMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.85, side: THREE.DoubleSide });
  {
    const c = attribute('aColor', 'vec3');
    const striped = step(0.5, fract(dot(c, vec3(7.1, 3.3, 5.7))));
    const st = step(0.5, fract(positionGeometry.x.mul(attribute('aSX', 'float')).div(0.55)));
    awMat.colorNode = mix(c, vec3(0.92, 0.9, 0.85), st.mul(striped));
  }
  const AW_COLORS = ['#8c1d1d', '#1f5a3a', '#1c2f5a', '#5a1b3a', '#1a1a1a', '#b5651d', '#2a6b6b', '#6b2a12'];
  const awMesh = instanced(aw, awMat, P.awning, (a) => compose(a.x, 0, a.z, a.rot, a.w, 1, 1));
  if (awMesh) {
    const col = new THREE.Color();
    P.awning.forEach((a, i) => awMesh.setColorAt(i, col.set(AW_COLORS[Math.floor(a.c * AW_COLORS.length)])));
    bakeScaleX(awMesh);
    bakeColor(awMesh);
    add(awMesh);
  }

  // billboards: printed / LED panels with frames and legs
  const boards = P.board;
  if (boards.length) {
    const tex = adAtlas();
    const panelGeo = new THREE.PlaneGeometry(1, 1);
    const ad = new Float32Array(boards.length);
    const scr = new Float32Array(boards.length);
    boards.forEach((b, i) => { ad[i] = b.ad; scr[i] = b.screen ? 1 : 0; });
    panelGeo.setAttribute('aAd', new THREE.InstancedBufferAttribute(ad, 1));
    panelGeo.setAttribute('aScreen', new THREE.InstancedBufferAttribute(scr, 1));
    const panelMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.5 });
    {
      const aAd = attribute('aAd', 'float'), screen = attribute('aScreen', 'float').greaterThan(0.5);
      const U = worldUniforms;
      const adUv = uv();
      const adOff = vec2(aAd.mod(2.0), float(3.0).sub(floor(aAd.div(2.0))));
      const t = texture(tex, adUv.add(adOff).mul(vec2(0.5, 0.25)));
      const boardLight = select(screen, mix(0.55, 1.5, U.uNight), mix(0.0, 0.9, U.uNight).mul(smoothstep(0.0, 0.6, adUv.y).mul(0.45).add(0.55)));
      const scan = select(screen, sin(adUv.y.mul(260.0)).mul(0.12).add(0.88), float(1.0));
      const wipe = select(screen, smoothstep(0.0, 0.04, abs(fract(adUv.y.sub(U.uTime.mul(0.07))).sub(0.5))).mul(0.25).add(0.75), float(1.0));
      panelMat.colorNode = t;
      panelMat.emissiveNode = t.rgb.mul(boardLight).mul(scan).mul(wipe);
    }
    const panels = instanced(panelGeo, panelMat, boards, (b) => {
      const o = 0.125;
      return compose(b.x + Math.sin(b.rot) * o, b.y + b.h / 2, b.z + Math.cos(b.rot) * o, b.rot, b.w, b.h, 1);
    }, { cast: false });
    add(panels);
    const frameGeo = new THREE.BoxGeometry(1, 1, 1);
    add(instanced(frameGeo, darkMetal, boards, (b) => compose(b.x, b.y + b.h / 2, b.z, b.rot, b.w + 0.35, b.h + 0.35, 0.24)));
    const legsList = boards.filter((b) => b.legs);
    const legGeo = new THREE.BoxGeometry(0.35, 1, 0.35);
    legGeo.translate(0, 0.5, 0);
    const legs = [];
    for (const b of legsList) {
      const tx = Math.cos(b.rot), tz = -Math.sin(b.rot);
      for (const s of [-0.3, 0.3]) legs.push({ x: b.x + tx * b.w * s, z: b.z + tz * b.w * s, y0: b.y - 2.6, h: 2.6 + b.h * 0.5, rot: b.rot });
    }
    add(instanced(legGeo, darkMetal, legs, (l) => compose(l.x, l.y0, l.z, l.rot, 1, l.h, 1)));
  }
}

function awningGeometry() {
  // local: x across [-0.5, 0.5], wall at z = 0, projecting toward +z
  const yTop = 3.75, yLow = 3.1, out = 1.5, val = 0.32;
  const pos = [];
  const quad = (a, b, c, d) => pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  quad([-0.5, yTop, 0], [0.5, yTop, 0], [0.5, yLow, out], [-0.5, yLow, out]);
  quad([-0.5, yLow, out], [0.5, yLow, out], [0.5, yLow - val, out], [-0.5, yLow - val, out]);
  for (const x of [-0.5, 0.5]) pos.push(x, yTop, 0, x, yLow, out, x, yLow - val, out, x, yTop, 0, x, yLow - val, out, x, yTop - 0.1, 0);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}


// ------------------------------------------------------------------ street furniture
function colorize(geo, hex) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  g.deleteAttribute('uv');
  return g;
}
function mergeColored(parts) {
  const geos = parts.map(([g, hex]) => colorize(g, hex));
  let total = 0;
  for (const g of geos) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), col = new Float32Array(total * 3);
  let o = 0;
  for (const g of geos) {
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    col.set(g.attributes.color.array, o * 3);
    o += g.attributes.position.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return out;
}
const at = (g, x, y, z, rx = 0, ry = 0, rz = 0) => {
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  return g.translate(x, y, z);
};

function propGeometries() {
  const B = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  const C = (r0, r1, h, s = 12) => new THREE.CylinderGeometry(r0, r1, h, s);
  const hydrant = mergeColored([
    [at(C(0.16, 0.18, 0.08), 0, 0.04, 0), '#9a1a14'],
    [at(C(0.12, 0.13, 0.55), 0, 0.35, 0), '#b32118'],
    [at(new THREE.SphereGeometry(0.125, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), 0, 0.62, 0), '#b32118'],
    [at(C(0.03, 0.03, 0.06), 0, 0.77, 0), '#c9a43a'],
    [at(C(0.05, 0.05, 0.36), 0, 0.45, 0, 0, 0, Math.PI / 2), '#c9a43a'],
    [at(C(0.06, 0.06, 0.12), 0, 0.42, 0.12, Math.PI / 2), '#c9a43a'],
  ]);
  const bin = mergeColored([
    [at(C(0.3, 0.26, 0.85, 14), 0, 0.43, 0), '#ffffff'],
    [at(C(0.32, 0.32, 0.06, 14), 0, 0.88, 0), '#d0d0d0'],
    [at(C(0.18, 0.18, 0.02, 12), 0, 0.915, 0), '#101010'],
  ]);
  const bench = mergeColored([
    [at(B(1.8, 0.05, 0.45), 0, 0.45, 0), '#7a5532'],
    [at(B(1.8, 0.4, 0.05), 0, 0.72, -0.21, -0.15), '#7a5532'],
    [at(B(0.06, 0.45, 0.45), -0.8, 0.22, 0), '#202326'],
    [at(B(0.06, 0.45, 0.45), 0.8, 0.22, 0), '#202326'],
    [at(B(0.06, 0.5, 0.06), -0.8, 0.7, -0.22), '#202326'],
    [at(B(0.06, 0.5, 0.06), 0.8, 0.7, -0.22), '#202326'],
  ]);
  const newsbox = mergeColored([
    [at(B(0.5, 0.75, 0.45), 0, 0.62, 0), '#ffffff'],
    [at(B(0.42, 0.28, 0.02), 0, 0.75, 0.23), '#1c2a30'],
    [at(B(0.06, 0.25, 0.06), -0.18, 0.12, 0), '#303030'],
    [at(B(0.06, 0.25, 0.06), 0.18, 0.12, 0), '#303030'],
  ]);
  const mailbox = mergeColored([
    [at(B(0.5, 0.75, 0.5), 0, 0.55, 0), '#1d3f8a'],
    [at(new THREE.CylinderGeometry(0.25, 0.25, 0.5, 14, 1, false, 0, Math.PI), 0, 0.92, 0, 0, 0, Math.PI / 2), '#1d3f8a'],
    [at(B(0.06, 0.2, 0.06), -0.2, 0.1, 0), '#202020'],
    [at(B(0.06, 0.2, 0.06), 0.2, 0.1, 0), '#202020'],
    [at(B(0.3, 0.04, 0.02), 0, 0.85, 0.26), '#c8c8c8'],
  ]);
  const shelter = mergeColored([
    [at(B(4.2, 0.12, 1.7), 0, 2.6, 0.1), '#2b2f33'],
    [at(B(0.08, 2.6, 0.08), -2.05, 1.3, -0.6), '#2b2f33'],
    [at(B(0.08, 2.6, 0.08), 2.05, 1.3, -0.6), '#2b2f33'],
    [at(B(0.08, 2.6, 0.08), -2.05, 1.3, 0.8), '#2b2f33'],
    [at(B(0.08, 2.6, 0.08), 2.05, 1.3, 0.8), '#2b2f33'],
    [at(B(3.0, 0.06, 0.4), 0, 0.45, -0.4), '#8d8f91'],
  ]);
  const shelterGlass = mergeColored([
    [at(B(4.0, 2.2, 0.03), 0, 1.4, -0.62), '#9fc3d0'],
    [at(B(0.03, 2.2, 1.0), 2.05, 1.4, -0.1), '#9fc3d0'],
  ]);
  const subway = mergeColored([
    [at(B(0.06, 1.0, 4.0), -0.9, 0.5, 0), '#1e5a3a'],
    [at(B(0.06, 1.0, 4.0), 0.9, 0.5, 0), '#1e5a3a'],
    [at(B(1.86, 1.0, 0.06), 0, 0.5, -2.0), '#1e5a3a'],
    [at(B(1.8, 0.02, 3.9), 0, 0.01, 0), '#050505'],
    [at(C(0.04, 0.04, 2.4, 8), -0.9, 1.2, 2.0), '#1e5a3a'],
    [at(C(0.04, 0.04, 2.4, 8), 0.9, 1.2, 2.0), '#1e5a3a'],
  ]);
  const globe = new THREE.SphereGeometry(0.2, 12, 8);
  return { hydrant, bin, bench, newsbox, mailbox, shelter, shelterGlass, subway, globe };
}

function buildStreetProps(city, add) {
  const rng = mulberry32(4242);
  const G = propGeometries();
  const vc = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.25 });
  const lists = { hydrant: [], bin: [], bench: [], newsbox: [], mailbox: [], shelter: [], subway: [], planter: [], bag: [], utility: [] };
  const BIN_C = ['#2e4a36', '#3a3d40', '#2b3f5c'];
  const NEWS_C = ['#2160b0', '#c4302b', '#e0b020', '#2f8a4a', '#eeeeee'];
  for (let i = 0; i < GRID; i++)
    for (let j = 0; j < GRID; j++) {
      if (isPark(i, j)) continue;
      const r = blockRect(i, j);
      const d = districtOf(i, j);
      // four edges: origin, along-dir, inward normal, rotation facing the street
      const edges = [
        { o: [r.x0, r.z0], t: [1, 0], n: [0, 1] },
        { o: [r.x0, r.z1], t: [1, 0], n: [0, -1] },
        { o: [r.x0, r.z0], t: [0, 1], n: [1, 0] },
        { o: [r.x1, r.z0], t: [0, 1], n: [-1, 0] },
      ];
      for (const e of edges) {
        const rot = Math.atan2(-e.n[0], -e.n[1]); // local +z faces the street
        const P = (s, inset) => [e.o[0] + e.t[0] * s + e.n[0] * inset, e.o[1] + e.t[1] * s + e.n[1] * inset];
        const put = (list, s, inset, extra = {}) => {
          const [x, z] = P(s, inset);
          list.push({ x, z, rot, ...extra });
        };
        if (rng() < 0.5) put(lists.hydrant, 30 + rng() * 4, 0.7);
        if (rng() < 0.8) {
          put(lists.bin, 15, 0.75, { c: pick(rng, BIN_C) });
          // garbage day: a few bags piled by the can
          if (rng() < 0.35) for (let k = 0, n = 1 + Math.floor(rng() * 4); k < n; k++) put(lists.bag, 16 + k * 0.55 + rng() * 0.2, 0.7 + rng() * 0.5, { spin: rng() * 6.28, s: 0.85 + rng() * 0.3 });
        }
        if (rng() < 0.3) for (let k = 0; k < 2; k++) put(lists.planter, 24 + k * 9, 1.0, { spin: Math.PI / 2 });
        if (rng() < 0.3) put(lists.utility, 40 + rng() * 6, 0.55);
        if (rng() < 0.6) put(lists.bin, 84, 0.75, { c: pick(rng, BIN_C) });
        if (rng() < 0.4) put(lists.bench, 44, 1.6);
        if (rng() < 0.45) {
          const n = 1 + Math.floor(rng() * 3);
          for (let k = 0; k < n; k++) put(lists.newsbox, 50 + k * 0.6, 0.9, { c: pick(rng, NEWS_C) });
        }
        if (rng() < 0.25) put(lists.mailbox, 36, 0.8);
        if ((d === 3 || d === 5 || d === 4) && rng() < 0.12) {
          put(lists.shelter, 58, 1.6);
        }
        if ((d === 3 || d === 5) && rng() < 0.05) put(lists.subway, 72, 2.4, { rot: rot + Math.PI / 2 });
      }
    }
  const Y0 = SIDEWALK_H;
  const mk = (geo, list, mat = vc, colored = false) => {
    const mesh = instanced(geo, mat, list, (p) => compose(p.x, Y0, p.z, p.rot, 1, 1, 1));
    if (mesh && colored) {
      const c = new THREE.Color();
      list.forEach((p, i) => mesh.setColorAt(i, c.set(p.c)));
    }
    return mesh;
  };
  // photographed street furniture where it loaded, simple stand-ins otherwise
  const scan = (name, list, procedural) => {
    const g = instanceProp(name, list, (p) => compose(p.x, Y0, p.z, p.rot + (p.spin || 0), p.s || 1, p.s || 1, p.s || 1));
    add(g || procedural());
  };
  scan('fire_hydrant', lists.hydrant, () => mk(G.hydrant, lists.hydrant));
  scan('metal_trash_can', lists.bin, () => mk(G.bin, lists.bin, vc, true));
  scan('painted_wooden_bench', lists.bench, () => mk(G.bench, lists.bench));
  scan('planter_box_01', lists.planter, () => null);
  scan('trashbag', lists.bag, () => null);
  scan('utility_box_01', lists.utility, () => null);
  add(mk(G.newsbox, lists.newsbox, vc, true));
  add(mk(G.mailbox, lists.mailbox));
  add(mk(G.shelter, lists.shelter));
  add(mk(G.subway, lists.subway));
  const glassMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.28, depthWrite: false });
  const sg = mk(G.shelterGlass, lists.shelter, glassMat);
  if (sg) { sg.castShadow = false; add(sg); }
  // shelter ad panels reuse the billboard system
  for (const s of lists.shelter) {
    const lx = 0.9, lz = -0.5;
    const x = s.x + Math.cos(s.rot) * lx + Math.sin(s.rot) * lz, z = s.z - Math.sin(s.rot) * lx + Math.cos(s.rot) * lz;
    city._props.board.push({ x, y: Y0 + 0.75, z, w: 2.0, h: 1.0, rot: s.rot, ad: Math.floor(rng() * 8), legs: false, screen: false });
  }
  // subway globes
  const globes = [];
  for (const s of lists.subway) {
    for (const sx of [-0.9, 0.9]) {
      const lx = Math.cos(s.rot) * sx + Math.sin(s.rot) * 2.0, lz = -Math.sin(s.rot) * sx + Math.cos(s.rot) * 2.0;
      globes.push({ x: s.x + lx, z: s.z + lz });
    }
  }
  const globeMat = new THREE.MeshStandardNodeMaterial({ color: 0x0a2a14, emissive: 0x3cff7a, emissiveIntensity: 1, roughness: 0.3 });
  globeMat.emissiveNode = materialEmissive.mul(mix(0.4, 3.0, worldUniforms.uNight));
  add(instanced(G.globe, globeMat, globes, (g) => compose(g.x, Y0 + 2.55, g.z, 0, 1, 1, 1), { cast: false }));

  buildSignals(city, add);
}

function pick(rng, a) {
  return a[Math.floor(rng() * a.length)];
}

// ------------------------------------------------------------------ traffic signals
function buildSignals(city, add) {
  const SH = STREET / 2;
  const poles = [], arms = [], heads = [];
  const lamps = { z: [], x: [] };
  for (let kx = 0; kx <= GRID; kx++)
    for (let kz = 0; kz <= GRID; kz++) {
      const cx = roadCenter(kx), cz = roadCenter(kz);
      if (city._inParkInterior(cx, cz)) continue;
      if (Math.abs(cx) > HALF - 1 && Math.abs(cz) > HALF - 1) continue;
      // one signal per approach direction, on the far-right corner with a mast arm over the lanes
      for (const [fx, fz, axis] of [[0, 1, 'z'], [0, -1, 'z'], [1, 0, 'x'], [-1, 0, 'x']]) {
        const rx = -fz, rz = fx; // driver's right
        const px = cx + fx * (SH + 0.7) + rx * (SH + 0.7);
        const pz = cz + fz * (SH + 0.7) + rz * (SH + 0.7);
        if (Math.abs(px) > HALF + 13 || Math.abs(pz) > HALF + 13) continue;
        poles.push({ x: px, z: pz });
        const armRot = Math.atan2(rz, -rx);
        arms.push({ x: px - rx * 3.0, z: pz - rz * 3.0, rot: armRot });
        const hx = px - rx * 5.4, hz = pz - rz * 5.4;
        const hrot = Math.atan2(-fx, -fz);
        heads.push({ x: hx, z: hz, rot: hrot });
        for (let k = 0; k < 3; k++) lamps[axis].push({ x: hx - fx * 0.19, z: hz - fz * 0.19, y: 6.25 - k * 0.32, rot: hrot, k });
      }
    }
  const pole = new THREE.CylinderGeometry(0.11, 0.14, 6.6, 8);
  pole.translate(0, 3.3, 0);
  const metal = new THREE.MeshStandardMaterial({ color: 0x2a2e31, roughness: 0.5, metalness: 0.6 });
  add(instanced(pole, metal, poles, (p) => compose(p.x, SIDEWALK_H, p.z, 0, 1, 1, 1)));
  const arm = new THREE.BoxGeometry(6.0, 0.12, 0.12);
  add(instanced(arm, metal, arms, (a) => compose(a.x, 6.55, a.z, a.rot, 1, 1, 1), { cast: false }));
  const head = new THREE.BoxGeometry(0.36, 1.05, 0.3);
  const headMat = new THREE.MeshStandardMaterial({ color: 0x1b1c12, roughness: 0.6 });
  add(instanced(head, headMat, heads, (h) => compose(h.x, 5.93, h.z, h.rot, 1, 1, 1)));
  const disc = new THREE.CircleGeometry(0.1, 12);
  const mats = {};
  const COLORS = [new THREE.Color(1.0, 0.08, 0.04), new THREE.Color(1.0, 0.55, 0.05), new THREE.Color(0.1, 1.0, 0.45)];
  for (const axis of ['z', 'x']) {
    mats[axis] = [];
    for (let k = 0; k < 3; k++) {
      const list = lamps[axis].filter((l) => l.k === k);
      const mat = new THREE.MeshBasicMaterial({ color: COLORS[k].clone() });
      mats[axis].push(mat);
      add(instanced(disc, mat, list, (l) => compose(l.x, l.y, l.z, l.rot, 1, 1, 1), { cast: false, receive: false }));
    }
  }
  const IDX = { red: 0, yellow: 1, green: 2 };
  let last = '';
  city.signals = {
    set(stateZ, stateX) {
      const key = stateZ + stateX;
      if (key === last) return;
      last = key;
      for (const [axis, st] of [['z', stateZ], ['x', stateX]]) {
        mats[axis].forEach((m, k) => m.color.copy(COLORS[k]).multiplyScalar(k === IDX[st] ? 4.0 : 0.05));
      }
    },
  };
  city.signals.set('green', 'red');
  void PITCH;
  void BLOCK;
}
