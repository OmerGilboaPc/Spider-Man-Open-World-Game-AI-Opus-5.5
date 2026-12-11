import * as THREE from 'three/webgpu';
import { worldUniforms } from '../world/materials.js';
import {
  attribute, uniform, positionGeometry, normalGeometry, positionView, normalView, materialEmissive, vec2, vec3, vec4, float, fract, floor, dot, abs, max, min,
  select, length, clamp, smoothstep, step, mix, pow, sin, normalize, fwidth, dFdx, dFdy, cross, sign,
} from 'three/tsl';

// Continuous skinned body for the procedural rig.
// The bind pose matches Rig's joint layout: arms hanging along -Y, character facing +Z, left is +X.
// Bone indices follow the JOINTS order in rig.js.
const B = { hips: 0, spine: 1, chest: 2, neck: 3, head: 4, shL: 5, elL: 6, shR: 7, elR: 8, thL: 9, knL: 10, thR: 11, knR: 12 };

// [y, rx, rzFront, rzBack, czOffset, {bone: weight}]
const TORSO = [
  [0.83, 0.004, 0.004, 0.004, 0, { hips: 1 }],
  [0.855, 0.11, 0.075, 0.08, 0, { hips: 1 }],
  [0.9, 0.152, 0.092, 0.108, 0, { hips: 1 }],
  [0.96, 0.152, 0.094, 0.104, 0, { hips: 0.85, spine: 0.15 }],
  [1.03, 0.132, 0.088, 0.09, 0, { hips: 0.35, spine: 0.65 }],
  [1.1, 0.128, 0.092, 0.086, 0, { spine: 1 }],
  [1.18, 0.148, 0.108, 0.09, 0, { spine: 0.5, chest: 0.5 }],
  [1.25, 0.174, 0.128, 0.098, 0, { chest: 1 }],
  [1.32, 0.19, 0.132, 0.104, 0, { chest: 1 }],
  [1.38, 0.188, 0.11, 0.1, -0.005, { chest: 1 }],
  [1.43, 0.145, 0.082, 0.085, -0.01, { chest: 1 }],
  [1.465, 0.075, 0.055, 0.062, -0.01, { chest: 0.6, neck: 0.4 }],
  [1.5, 0.054, 0.05, 0.054, 0, { neck: 1 }],
  [1.585, 0.05, 0.047, 0.05, 0.005, { neck: 0.35, head: 0.65 }],
  [1.61, 0.004, 0.004, 0.004, 0.005, { head: 1 }],
];
// [y, r, rzFront, rzBack, [boneA, boneB, wB]]
const ARM = [
  [1.445, 0.004, 0.004, 0.004, ['chest', 'sh', 0.75]],
  [1.432, 0.048, 0.048, 0.048, ['chest', 'sh', 0.75]],
  [1.405, 0.068, 0.066, 0.066, ['chest', 'sh', 0.85]],
  [1.35, 0.073, 0.07, 0.07, ['sh', 'sh', 0]],
  [1.28, 0.062, 0.06, 0.058, ['sh', 'sh', 0]],
  [1.2, 0.057, 0.064, 0.054, ['sh', 'sh', 0]],
  [1.125, 0.049, 0.052, 0.05, ['sh', 'el', 0.12]],
  [1.07, 0.045, 0.046, 0.048, ['sh', 'el', 0.5]],
  [1.02, 0.049, 0.05, 0.05, ['sh', 'el', 0.88]],
  [0.95, 0.05, 0.05, 0.048, ['el', 'el', 0]],
  [0.87, 0.041, 0.04, 0.04, ['el', 'el', 0]],
  [0.8, 0.034, 0.03, 0.03, ['el', 'el', 0]],
  [0.775, 0.004, 0.004, 0.004, ['el', 'el', 0]],
];
const LEG = [
  [1.0, 0.004, 0.004, 0.004, ['hips', 'th', 0]],
  [0.99, 0.072, 0.07, 0.075, ['hips', 'th', 0]],
  [0.95, 0.092, 0.09, 0.095, ['hips', 'th', 0.5]],
  [0.88, 0.095, 0.096, 0.09, ['th', 'th', 0]],
  [0.78, 0.087, 0.09, 0.082, ['th', 'th', 0]],
  [0.66, 0.073, 0.075, 0.068, ['th', 'th', 0]],
  [0.565, 0.058, 0.062, 0.056, ['th', 'kn', 0.15]],
  [0.5, 0.054, 0.06, 0.054, ['th', 'kn', 0.5]],
  [0.445, 0.055, 0.054, 0.06, ['th', 'kn', 0.88]],
  [0.37, 0.06, 0.05, 0.072, ['kn', 'kn', 0]],
  [0.27, 0.053, 0.046, 0.06, ['kn', 'kn', 0]],
  [0.17, 0.044, 0.042, 0.046, ['kn', 'kn', 0]],
  [0.095, 0.04, 0.042, 0.042, ['kn', 'kn', 0]],
  [0.07, 0.004, 0.004, 0.004, ['kn', 'kn', 0]],
];

function tube(out, rings, cx, segs, part, exp, weightsOf) {
  const base = out.pos.length / 3;
  for (const r of rings) {
    const [y, rx, rzF, rzB, cz] = r;
    const w = weightsOf(r);
    const e = exp(y);
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      // superellipse cross-section reads as muscle mass rather than a pipe
      const sc = Math.sign(c) * Math.pow(Math.abs(c), 2 / e), ss = Math.sign(s) * Math.pow(Math.abs(s), 2 / e);
      out.pos.push(cx + rx * sc, y, cz + (s > 0 ? rzF : rzB) * ss);
      out.part.push(part);
      const ent = Object.entries(w).sort((p, q) => q[1] - p[1]).slice(0, 4);
      for (let k = 0; k < 4; k++) {
        out.si.push(ent[k] ? B[ent[k][0]] : 0);
        out.sw.push(ent[k] ? ent[k][1] : 0);
      }
    }
  }
  for (let j = 0; j < rings.length - 1; j++) {
    for (let i = 0; i < segs; i++) {
      const a = base + j * segs + i, b = base + j * segs + ((i + 1) % segs);
      const c = a + segs, d = b + segs;
      // rings run top-down for the torso and limbs alike; winding chosen for outward faces
      if (rings[0][0] > rings[1][0]) out.idx.push(a, b, c, b, d, c);
      else out.idx.push(a, c, b, b, c, d);
    }
  }
}

/** Builds the bind-pose body geometry with skin indices/weights and a part id (0 torso, 1 arm, 2 leg). */
// Heroic sculpt: [y, rx, rzFront, rzBack] multipliers, interpolated by height.
// Broad lats and chest, a tight waist (V-taper), sloped traps, rounder glutes.
const HERO_TORSO = [
  [0.86, 1, 1, 1], [0.9, 1.02, 1, 1.1], [0.96, 1.02, 1, 1.1], [1.03, 0.94, 0.96, 0.96], [1.1, 0.95, 0.98, 0.98],
  [1.18, 1.08, 1.04, 1.04], [1.25, 1.1, 1.1, 1.06], [1.32, 1.1, 1.12, 1.08], [1.38, 1.08, 1.12, 1.08],
  [1.43, 1.14, 1.06, 1.12], [1.465, 1.3, 1.1, 1.2], [1.5, 1.08, 1, 1.05],
];
// Arms: big rounded deltoids, peaked biceps, solid forearms
const HERO_ARM = [[1.43, 1.12], [1.405, 1.16], [1.35, 1.15], [1.28, 1.1], [1.2, 1.12], [1.125, 1.04], [1.07, 1.02], [1.02, 1.06], [0.95, 1.08], [0.87, 1.02]];
// Legs: quads and hamstrings, a defined knee, diamond calves
const HERO_LEG = [[0.99, 1.04], [0.95, 1.08], [0.88, 1.1], [0.78, 1.09], [0.66, 1.05], [0.565, 1], [0.5, 0.97], [0.445, 1], [0.37, 1.1], [0.27, 1.08], [0.17, 1]];
const interpTable = (tab, y, k) => {
  if (y <= tab[0][0]) return tab[0][k];
  for (let i = 1; i < tab.length; i++) {
    if (y <= tab[i][0]) {
      const t = (y - tab[i - 1][0]) / (tab[i][0] - tab[i - 1][0]);
      return tab[i - 1][k] + (tab[i][k] - tab[i - 1][k]) * t;
    }
  }
  return tab[tab.length - 1][k];
};

export function buildBodyGeometry({ bulk = 1, belly = 0, heroic = false } = {}) {
  const out = { pos: [], part: [], si: [], sw: [], idx: [] };
  const torso = TORSO.slice().reverse().map((r) => {
    const q = r.slice();
    q[1] *= bulk;
    if (q[0] > 0.98 && q[0] < 1.2) q[2] += belly;
    if (heroic) {
      q[1] *= interpTable(HERO_TORSO, q[0], 1);
      q[2] *= interpTable(HERO_TORSO, q[0], 2);
      q[3] *= interpTable(HERO_TORSO, q[0], 3);
    }
    return q;
  });
  tube(out, torso, 0, 30, 0, (y) => (y > 1.15 && y < 1.45 ? 2.7 : 2.25), (r) => r[5]);
  for (const s of [1, -1]) {
    const side = s > 0 ? 'L' : 'R';
    const armW = (r) => {
      const [a, b, wb] = r[5];
      const na = a === 'chest' ? 'chest' : a + side, nb = b + side;
      return na === nb ? { [na]: 1 } : { [na]: 1 - wb, [nb]: wb };
    };
    const ak = (y) => (heroic ? interpTable(HERO_ARM, y, 1) : 1);
    // biceps bulge to the front, triceps to the back
    const arm = ARM.map((r) => [r[0], r[1] * bulk * ak(r[0]), r[2] * bulk * ak(r[0]) * (heroic && r[0] > 1.12 && r[0] < 1.3 ? 1.06 : 1), r[3] * bulk * ak(r[0]), 0, r[4]]);
    tube(out, arm, s * (heroic ? 0.232 : 0.215), 16, 1, () => 2.1, armW);
    const legW = (r) => {
      const [a, b, wb] = r[5];
      const na = a === 'hips' ? 'hips' : a + side, nb = b + side;
      return na === nb ? { [na]: 1 } : { [na]: 1 - wb, [nb]: wb };
    };
    const lk = (y) => (heroic ? interpTable(HERO_LEG, y, 1) : 1);
    // quads forward on the thigh, calves bulge to the back
    const leg = LEG.map((r) => {
      const k = lk(r[0]);
      const quad = heroic && r[0] > 0.6 && r[0] < 0.92 ? 1.05 : 1;
      const calf = heroic && r[0] > 0.22 && r[0] < 0.42 ? 1.12 : 1;
      return [r[0], r[1] * bulk * k, r[2] * bulk * k * quad, r[3] * bulk * k * calf, r[0] < 0.45 ? -0.008 : 0, r[4]];
    });
    tube(out, leg, s * 0.1, 18, 2, () => 2.15, legW);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out.pos, 3));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(out.part, 1));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(out.si, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(out.sw, 4));
  g.setIndex(out.idx);
  g.computeVertexNormals();
  return g;
}

/** Sculpted head: rounded skull, narrower jaw, slight chin. Origin at the head joint. */
export function buildHeadGeometry(r = 0.115) {
  const g = new THREE.SphereGeometry(r, 36, 28);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const ny = v.y / r, nz = v.z / r;
    v.x *= 0.9;
    v.y *= 1.14;
    if (ny < 0) {
      const jaw = THREE.MathUtils.smoothstep(-ny, 0.1, 0.95);
      v.x *= 1 - 0.3 * jaw;
      v.z *= 1 - 0.12 * jaw * (nz < 0 ? 1.6 : 0.4);
      if (nz > 0.3) v.z += 0.012 * jaw * nz;
    } else if (nz < 0) {
      v.z *= 1.06;
    }
    // brow ridge and cheekbones
    v.z += 0.006 * Math.exp(-((ny - 0.18) ** 2) * 40) * Math.max(0, nz);
    const nx = v.x / r;
    // nose bridge and tip under the mask
    v.z += 0.012 * Math.exp(-(nx * nx) * 160) * Math.exp(-((ny + 0.02) ** 2) * 18) * Math.max(0, nz - 0.6) * 2.4;
    // cheekbones
    v.z += 0.006 * Math.exp(-((Math.abs(nx) - 0.5) ** 2) * 30 - ((ny + 0.08) ** 2) * 30) * Math.max(0, nz);
    // squarer, stronger jaw line
    if (ny < -0.35) v.x *= 1 + 0.12 * Math.min(1, (-ny - 0.35) * 2.5) * (1 - Math.abs(nz) * 0.4);
    p.setXYZ(i, v.x, v.y + 0.1, v.z + 0.008);
  }
  g.computeVertexNormals();
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(new Float32Array(p.count), 1));
  return g;
}

/** Angular lens shape for one eye (s = +1 left, -1 right). */
export function buildLensGeometry(s, grow = 0) {
  const sh = new THREE.Shape();
  const P = [[0.008, -0.004], [0.03, 0.026], [0.064, 0.026], [0.08, 0.004], [0.06, -0.018], [0.026, -0.022]];
  P.forEach(([x, y], i) => {
    const X = (x - 0.044) * (1 + grow) + 0.044, Y = y * (1 + grow);
    i ? sh.lineTo(X * s, Y) : sh.moveTo(X * s, Y);
  });
  const g = new THREE.ExtrudeGeometry(sh, { depth: 0.006, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 2 });
  if (s < 0) {
    // mirrored outline winds the other way: flip faces back outward
    const idx = g.index;
    if (idx) for (let i = 0; i < idx.count; i += 3) { const a = idx.getX(i + 1); idx.setX(i + 1, idx.getX(i + 2)); idx.setX(i + 2, a); }
    else {
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i += 3) {
        for (let c = 0; c < 3; c++) { const t = pos.getComponent(i + 1, c); pos.setComponent(i + 1, c, pos.getComponent(i + 2, c)); pos.setComponent(i + 2, c, t); }
      }
    }
    g.computeVertexNormals();
  }
  return g;
}

const hb21 = (p) => {
  const p1 = fract(p.mul(vec2(233.34, 851.73)));
  const p2 = p1.add(dot(p1, p1.add(23.45)));
  return fract(p2.x.mul(p2.y));
};
// distance to the nearest hex edge (0 on the edge, ~0.5 at the centre); id in .yz
const hexEdge = (p) => {
  const s = vec2(1.0, 1.7320508);
  const hc = floor(vec4(p, p.sub(vec2(0.5, 1.0))).div(vec4(s, s))).add(0.5);
  const h = vec4(p.sub(hc.xy.mul(s)), p.sub(hc.zw.add(0.5).mul(s)));
  const q = select(dot(h.xy, h.xy).lessThan(dot(h.zw, h.zw)), vec4(h.xy, hc.xy), vec4(h.zw, hc.zw.add(0.5)));
  const a = abs(q.xy);
  return vec3(float(0.5).sub(max(dot(a, s.mul(0.5)), a.x)), q.zw);
};
const sdSeg = (p, a, b) => {
  const pa = p.sub(a), ba = b.sub(a);
  return length(pa.sub(ba.mul(clamp(dot(pa, ba).div(dot(ba, ba)), 0.0, 1.0))));
};
const aaLine = (d, w) => smoothstep(w, w.add(fwidth(d).mul(1.5)), d).oneMinus();

/** Hero suit palette (one hero on screen, so the uniforms are module-wide). Set by applySuit(). */
export const suitUniforms = {
  uBase: uniform(new THREE.Color(0.02, 0.028, 0.06)),
  uBase2: uniform(new THREE.Color(0.03, 0.038, 0.075)),
  uLattice: uniform(new THREE.Color(0.075, 0.095, 0.16)),
  uAccent: uniform(new THREE.Color(0.6, 0.15, 0.03)),
  uTrim: uniform(new THREE.Color(0.012, 0.014, 0.02)),
  uLine: uniform(new THREE.Color(0.05, 0.2, 0.2)),
  uGlow: uniform(new THREE.Color(0.22, 0.95, 0.88)),
  uRim: uniform(new THREE.Color(0.25, 0.55, 0.85)),
  uMetal: uniform(0.4),
};

function heroSurface(partN) {
  const U = suitUniforms;
  const p = positionGeometry; // rest pose (before skinning)
  const n = normalize(normalGeometry);
  const an0 = pow(abs(n), vec3(4.0));
  const an = an0.div(dot(an0, vec3(1.0)));
  const hs = 1.0 / 0.022;
  const hX = hexEdge(p.zy.mul(hs)), hY = hexEdge(p.xz.mul(hs)), hZ = hexEdge(p.xy.mul(hs));
  const edge = hX.x.mul(an.x).add(hY.x.mul(an.y)).add(hZ.x.mul(an.z));
  const hid = select(an.x.greaterThan(max(an.y, an.z)), hX.yz, select(an.y.greaterThan(an.z), hY.yz, hZ.yz));
  const fw = fwidth(edge).add(1e-4);
  const lat = smoothstep(0.05, fw.mul(1.5).add(0.05), edge).oneMinus();
  const cell = hb21(hid);
  const part = floor(partN.add(0.5));
  const isT = step(part, 0.5), isA = step(0.5, part).mul(step(part, 1.5)), isL = step(1.5, part);
  const sx = select(p.x.lessThan(0.0), float(-1.0), float(1.0));
  // zones
  const gaunt = isA.mul(smoothstep(0.955, 0.965, p.y).oneMinus());
  const boot = isL.mul(smoothstep(0.265, 0.275, p.y).oneMinus());
  const knee = isL.mul(smoothstep(0.03, 0.036, length(vec2(p.y.sub(0.5), max(p.z, 0.0).mul(0.4)))).oneMinus()).mul(step(0.03, p.z));
  const side = isT.mul(smoothstep(0.112, 0.12, abs(p.x))).mul(step(1.0, p.y)).mul(step(p.y, 1.3)).mul(step(0.06, abs(p.z).sub(0.02)).oneMinus());
  const accent = clamp(gaunt.add(boot).add(side).add(knee), 0.0, 1.0);
  const belt = isT.mul(step(0.945, p.y)).mul(step(p.y, 0.98));
  // base: deep navy weave, lattice ridges catch the light
  const base = mix(U.uBase, U.uBase2, cell);
  let col = mix(base, U.uLattice, lat);
  let rough = mix(0.62, 0.32, lat);
  let metal = mix(0.05, U.uMetal, lat);
  // orange armour plates with seams
  const seam = isA.mul(smoothstep(0.0, 0.004, abs(p.y.sub(0.89))).oneMinus()).add(isL.mul(smoothstep(0.0, 0.004, abs(p.y.sub(0.18))).oneMinus()));
  const acc = U.uAccent.mul(cell.mul(0.15).add(0.85)).mul(seam.mul(0.7).oneMinus());
  col = mix(col, acc, accent);
  rough = mix(rough, 0.3, accent);
  metal = mix(metal, 0.45, accent);
  col = mix(col, U.uTrim, belt);
  metal = mix(metal, 0.7, belt);
  rough = mix(rough, 0.25, belt);
  // height field: raised rubberised web + muscle definition (pecs, sternum, abs, deltoids)
  const fr = isT.mul(smoothstep(0.03, 0.07, p.z));
  const pecY = p.x.mul(p.x).mul(1.6).add(1.235);
  const pec = smoothstep(0.0, 0.014, abs(p.y.sub(pecY))).oneMinus().mul(step(abs(p.x), 0.16));
  const stern = smoothstep(0.0, 0.008, abs(p.x)).oneMinus().mul(step(1.2, p.y)).mul(step(p.y, 1.4));
  const absL = smoothstep(0.0, 0.006, abs(p.x)).oneMinus().mul(step(0.99, p.y)).mul(step(p.y, 1.21));
  let absR = float(0.0);
  for (let i = 0; i < 3; i++) absR = absR.add(smoothstep(0.0, 0.007, abs(p.y.sub(1.06 + 0.05 * i))).oneMinus().mul(step(abs(p.x), 0.075)));
  const delt = isA.mul(smoothstep(0.0, 0.012, abs(p.y.sub(1.27).sub(abs(p.z).mul(0.25)))).oneMinus());
  // raised piping that outlines every orange panel (reads as real tailoring seams)
  const pipeSide = isT.mul(smoothstep(0.0, 0.004, abs(abs(p.x).sub(0.116))).oneMinus()).mul(step(1.0, p.y)).mul(step(p.y, 1.3));
  const pipeGaunt = isA.mul(smoothstep(0.0, 0.004, abs(p.y.sub(0.96))).oneMinus());
  const pipeBoot = isL.mul(smoothstep(0.0, 0.004, abs(p.y.sub(0.27))).oneMinus());
  const pipeShoulder = isT.mul(smoothstep(0.0, 0.005, abs(p.y.sub(1.4).sub(abs(p.x).mul(-0.35)))).oneMinus()).mul(step(0.07, abs(p.x)));
  const piping = clamp(pipeSide.add(pipeGaunt).add(pipeBoot).add(pipeShoulder), 0.0, 1.0);
  col = mix(col, U.uTrim, piping.mul(0.85));
  rough = mix(rough, 0.2, piping);
  const height = lat.mul(0.55).add(piping.mul(1.2))
    .sub(fr.mul(pec.add(stern.mul(0.8)).add(absL.mul(0.7)).add(absR.mul(0.7))).add(delt.mul(0.6)).mul(accent.mul(0.5).oneMinus()))
    .sub(seam.mul(0.8));
  // energy lines
  const lw = float(0.0035);
  const front = isT.mul(smoothstep(0.02, 0.05, p.z));
  // chest chevron + diamond emblem (front)
  const d = min(sdSeg(p.xy, vec2(0.16, 1.39), vec2(0.0, 1.22)), sdSeg(p.xy, vec2(-0.16, 1.39), vec2(0.0, 1.22)));
  const dq = abs(p.x).div(0.045).add(abs(p.y.sub(1.3)).div(0.055));
  const dia = abs(dq.sub(1.0)).mul(0.045);
  const emb = smoothstep(0.0, 0.03, dq.sub(0.55)).oneMinus();
  // swept 'wings' from the emblem across the pecs
  const wingA = min(sdSeg(vec2(abs(p.x), p.y), vec2(0.045, 1.3), vec2(0.14, 1.345)), sdSeg(vec2(abs(p.x), p.y), vec2(0.04, 1.275), vec2(0.12, 1.29)));
  let lines = front.mul(aaLine(d, lw)).add(front.mul(aaLine(dia, lw.mul(0.9)))).add(front.mul(emb).mul(0.6)).add(front.mul(aaLine(wingA, lw)));
  // spine line on the back
  const back = isT.mul(step(p.z, -0.03)).mul(step(1.0, p.y)).mul(step(p.y, 1.44));
  lines = lines.add(back.mul(aaLine(abs(p.x), lw)));
  // back emblem: a larger diamond between the shoulder blades
  const bq = abs(p.x).div(0.06).add(abs(p.y.sub(1.3)).div(0.075));
  lines = lines.add(back.mul(aaLine(abs(bq.sub(1.0)).mul(0.06), lw)));
  // outer limb lines
  const ra = p.xz.sub(vec2(sx.mul(0.232), 0.0));
  lines = lines.add(isA.mul(step(0.96, p.y)).mul(step(0.0, ra.x.mul(sx))).mul(aaLine(abs(ra.y), lw)));
  const rl = p.xz.sub(vec2(sx.mul(0.1), 0.0));
  lines = lines.add(isL.mul(step(0.28, p.y)).mul(step(p.y, 0.95)).mul(step(0.0, rl.x.mul(sx))).mul(aaLine(abs(rl.y), lw)));
  // gauntlet web-shooter rings
  lines = lines.add(isA.mul(aaLine(abs(p.y.sub(0.82)), float(0.003))));
  // sparse glowing lattice cells in diagonal bands
  const bandG = step(0.93, fract(p.y.add(p.x.mul(0.6)).mul(3.0))).mul(step(0.7, cell));
  lines = clamp(lines.add(lat.mul(bandG).mul(0.18).mul(accent.oneMinus())), 0.0, 1.0);
  col = mix(col, U.uLine, lines.mul(0.8));
  const em = U.uGlow.mul(lines).mul(mix(0.35, 2.0, worldUniforms.uNight));
  return { col, rough, metal, em, height };
}

function thugSurface(partN, uni) {
  const p = positionGeometry;
  const part = floor(partN.add(0.5));
  const isT = step(part, 0.5), isA = step(0.5, part).mul(step(part, 1.5)), isL = step(1.5, part);
  const n1 = hb21(floor(p.xy.mul(300.0)).add(floor(p.z.mul(300.0)))).mul(0.08);
  const fold = sin(p.y.mul(90.0).add(sin(p.x.mul(40.0)).mul(2.0))).mul(0.1).add(0.9);
  const pantsZ = isL.add(isT.mul(step(0.965, p.y).oneMinus()));
  const skinZ = isT.mul(step(1.462, p.y)).add(isA.mul(step(0.83, p.y).oneMinus()));
  let col = uni.uJacket.mul(fold);
  col = col.mul(isT.mul(smoothstep(0.965, 1.0, p.y).oneMinus()).mul(0.25).oneMinus()); // jacket hem
  col = mix(col, uni.uPants.mul(sin(p.y.mul(160.0)).mul(0.08).add(0.92)), pantsZ);
  col = mix(col, uni.uSkin, skinZ);
  col = col.mul(n1.oneMinus());
  // shoes
  col = mix(col, vec3(0.03), isL.mul(step(0.12, p.y).oneMinus()));
  return { col, rough: mix(0.9, 0.55, skinZ), metal: float(0.0), em: vec3(0.0), height: null };
}

/**
 * Body material shared by the skinned body and rigid parts (attributes missing on rigid parts read as 0).
 * hero: woven hex-lattice suit with orange gauntlets / boots / side panels and teal energy lines.
 * thug: jacket / trousers / skin zones with fabric noise.
 */
export function createBodyMaterial(type, colors = {}) {
  const hero = type === 'hero';
  const mat = new THREE.MeshStandardNodeMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.0 });
  const uni = {
    uJacket: uniform(new THREE.Color(colors.jacket ?? 0x3a3f47)),
    uPants: uniform(new THREE.Color(colors.pants ?? 0x23262c)),
    uSkin: uniform(new THREE.Color(colors.skin ?? 0xc89a7a)),
  };
  mat.userData.uni = uni;
  const partN = attribute('aPart', 'float');
  const S = hero ? heroSurface(partN) : thugSurface(partN, uni);
  mat.colorNode = S.col;
  mat.roughnessNode = S.rough;
  mat.metalnessNode = S.metal;
  if (S.height) {
    // derivative bump from the procedural height field
    const dpx = dFdx(positionView), dpy = dFdy(positionView);
    const hx = dFdx(S.height), hy = dFdy(S.height);
    const nv = normalView;
    const r1 = cross(dpy, nv), r2 = cross(nv, dpx);
    const det = dot(dpx, r1);
    const grad = sign(det).mul(r1.mul(hx).add(r2.mul(hy)));
    mat.normalNode = normalize(nv.mul(abs(det)).sub(grad.mul(0.0025)));
  }
  // rim light keeps the silhouette readable against the city
  const rim = pow(clamp(abs(dot(normalView, normalize(positionView.negate()))), 0.0, 1.0).oneMinus(), 3.0);
  const rimC = hero ? suitUniforms.uRim : vec3(0.5, 0.55, 0.65);
  mat.emissiveNode = materialEmissive.add(S.em).add(rimC.mul(rim).mul(mix(0.03, hero ? 0.22 : 0.08, worldUniforms.uNight)));
  return mat;
}
