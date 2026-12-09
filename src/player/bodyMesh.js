import * as THREE from 'three';
import { worldUniforms } from '../world/materials.js';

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
export function buildBodyGeometry({ bulk = 1, belly = 0 } = {}) {
  const out = { pos: [], part: [], si: [], sw: [], idx: [] };
  const torso = TORSO.slice().reverse().map((r) => {
    const q = r.slice();
    q[1] *= bulk;
    if (q[0] > 0.98 && q[0] < 1.2) q[2] += belly;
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
    const arm = ARM.map((r) => [r[0], r[1] * bulk, r[2] * bulk, r[3] * bulk, 0, r[4]]);
    tube(out, arm, s * 0.215, 16, 1, () => 2.1, armW);
    const legW = (r) => {
      const [a, b, wb] = r[5];
      const na = a === 'hips' ? 'hips' : a + side, nb = b + side;
      return na === nb ? { [na]: 1 } : { [na]: 1 - wb, [nb]: wb };
    };
    const leg = LEG.map((r) => [r[0], r[1] * bulk, r[2] * bulk, r[3] * bulk, r[0] < 0.45 ? -0.008 : 0, r[4]]);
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
    p.setXYZ(i, v.x, v.y + 0.1, v.z + 0.008);
  }
  g.computeVertexNormals();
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

const COMMON = /* glsl */ `
varying vec3 vRest;
varying vec3 vRestN;
varying float vPart;
uniform float uNight;
float hb21(vec2 p) { p = fract(p * vec2(233.34, 851.73)); p += dot(p, p + 23.45); return fract(p.x * p.y); }
// distance to the nearest hex edge (0 on the edge, ~0.5 at the centre); id in .yz
vec3 hexEdge(vec2 p) {
  const vec2 s = vec2(1.0, 1.7320508);
  vec4 hc = floor(vec4(p, p - vec2(0.5, 1.0)) / s.xyxy) + 0.5;
  vec4 h = vec4(p - hc.xy * s, p - (hc.zw + 0.5) * s);
  vec4 q = dot(h.xy, h.xy) < dot(h.zw, h.zw) ? vec4(h.xy, hc.xy) : vec4(h.zw, hc.zw + 0.5);
  vec2 a = abs(q.xy);
  return vec3(0.5 - max(dot(a, s * 0.5), a.x), q.zw);
}
float gH = 0.0;
float sdSeg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)); }
`;

/**
 * Body material shared by the skinned body and rigid parts (attributes missing on rigid parts read as 0).
 * hero: woven hex-lattice suit with orange gauntlets / boots / side panels and teal energy lines.
 * thug: jacket / trousers / skin zones with fabric noise.
 */
export function createBodyMaterial(type, colors = {}) {
  const hero = type === 'hero';
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.0 });
  const uni = {
    uJacket: { value: new THREE.Color(colors.jacket ?? 0x3a3f47) },
    uPants: { value: new THREE.Color(colors.pants ?? 0x23262c) },
    uSkin: { value: new THREE.Color(colors.skin ?? 0xc89a7a) },
  };
  mat.userData.uni = uni;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = worldUniforms.uNight;
    Object.assign(shader.uniforms, uni);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aPart;
        varying vec3 vRest;
        varying vec3 vRestN;
        varying float vPart;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRest = position; vRestN = normal; vPart = aPart;`);
    const heroBody = /* glsl */ `
      float gRough = 0.5, gMetal = 0.15; vec3 gEm = vec3(0.0);
      {
        vec3 p = vRest;
        vec3 n = normalize(vRestN);
        vec3 an = pow(abs(n), vec3(4.0)); an /= dot(an, vec3(1.0));
        float hs = 1.0 / 0.022;
        vec3 hX = hexEdge(p.zy * hs), hY = hexEdge(p.xz * hs), hZ = hexEdge(p.xy * hs);
        float edge = hX.x * an.x + hY.x * an.y + hZ.x * an.z;
        vec2 hid = an.x > max(an.y, an.z) ? hX.yz : (an.y > an.z ? hY.yz : hZ.yz);
        float fw = fwidth(edge) + 1e-4;
        float lat = 1.0 - smoothstep(0.05, 0.05 + fw * 1.5, edge);
        float cell = hb21(hid);
        float part = floor(vPart + 0.5);
        float isT = step(part, 0.5), isA = step(0.5, part) * step(part, 1.5), isL = step(1.5, part);
        float sx = p.x < 0.0 ? -1.0 : 1.0;
        // zones
        float gaunt = isA * (1.0 - smoothstep(0.955, 0.965, p.y));
        float boot = isL * (1.0 - smoothstep(0.265, 0.275, p.y));
        float knee = isL * (1.0 - smoothstep(0.03, 0.036, length(vec2(p.y - 0.5, max(p.z, 0.0) * 0.4))) ) * step(0.03, p.z);
        float side = isT * smoothstep(0.112, 0.12, abs(p.x)) * step(1.0, p.y) * step(p.y, 1.3) * (1.0 - step(0.06, abs(p.z) - 0.02));
        float accent = clamp(gaunt + boot + side + knee, 0.0, 1.0);
        float belt = isT * step(0.945, p.y) * step(p.y, 0.98);
        // base: deep navy weave, lattice ridges catch the light
        vec3 base = mix(vec3(0.02, 0.028, 0.06), vec3(0.03, 0.038, 0.075), cell);
        vec3 col = mix(base, vec3(0.075, 0.095, 0.16), lat);
        gRough = mix(0.62, 0.32, lat);
        gMetal = mix(0.05, 0.4, lat);
        // orange armour plates with seams
        vec3 acc = vec3(0.6, 0.15, 0.03) * (0.85 + 0.15 * cell);
        float seam = isA * (1.0 - smoothstep(0.0, 0.004, abs(p.y - 0.89))) + isL * (1.0 - smoothstep(0.0, 0.004, abs(p.y - 0.18)));
        acc *= 1.0 - 0.7 * seam;
        col = mix(col, acc, accent);
        gRough = mix(gRough, 0.3, accent);
        gMetal = mix(gMetal, 0.45, accent);
        col = mix(col, vec3(0.012, 0.014, 0.02), belt);
        gMetal = mix(gMetal, 0.7, belt);
        gRough = mix(gRough, 0.25, belt);
        // height field: raised rubberised web + muscle definition (pecs, sternum, abs, deltoids)
        float fr = isT * smoothstep(0.03, 0.07, p.z);
        float pecY = 1.235 + 1.6 * p.x * p.x;
        float pec = (1.0 - smoothstep(0.0, 0.014, abs(p.y - pecY))) * step(abs(p.x), 0.16);
        float stern = (1.0 - smoothstep(0.0, 0.008, abs(p.x))) * step(1.2, p.y) * step(p.y, 1.4);
        float absL = (1.0 - smoothstep(0.0, 0.006, abs(p.x))) * step(0.99, p.y) * step(p.y, 1.21);
        float absR = 0.0;
        for (int i = 0; i < 3; i++) absR += (1.0 - smoothstep(0.0, 0.007, abs(p.y - (1.06 + 0.05 * float(i))))) * step(abs(p.x), 0.075);
        float delt = isA * (1.0 - smoothstep(0.0, 0.012, abs(p.y - 1.27 - 0.25 * abs(p.z))));
        gH = lat * 0.55 - (fr * (pec + stern * 0.8 + absL * 0.7 + absR * 0.7) + delt * 0.6) * (1.0 - accent * 0.5);
        gH -= seam * 0.8;
        // energy lines
        float lw = 0.0035;
        float lines = 0.0;
        // chest chevron + diamond emblem (front)
        float front = isT * smoothstep(0.02, 0.05, p.z);
        float d = min(sdSeg(p.xy, vec2(0.16, 1.39), vec2(0.0, 1.22)), sdSeg(p.xy, vec2(-0.16, 1.39), vec2(0.0, 1.22)));
        float dia = abs(abs(p.x) / 0.045 + abs(p.y - 1.3) / 0.055 - 1.0) * 0.045;
        float emb = 1.0 - smoothstep(0.0, 0.03, abs(p.x) / 0.045 + abs(p.y - 1.3) / 0.055 - 0.55);
        lines += front * (1.0 - smoothstep(lw, lw + fwidth(d) * 1.5, d));
        lines += front * (1.0 - smoothstep(lw * 0.9, lw * 0.9 + fwidth(dia) * 1.5, dia));
        lines += front * emb * 0.6;
        // spine line on the back
        float back = isT * step(p.z, -0.03) * step(1.0, p.y) * step(p.y, 1.44);
        lines += back * (1.0 - smoothstep(lw, lw + fwidth(p.x) * 1.5, abs(p.x)));
        // outer limb lines
        vec2 ra = p.xz - vec2(sx * 0.215, 0.0);
        lines += isA * step(0.96, p.y) * step(0.0, ra.x * sx) * (1.0 - smoothstep(lw, lw + fwidth(ra.y) * 1.5, abs(ra.y)));
        vec2 rl = p.xz - vec2(sx * 0.1, 0.0);
        lines += isL * step(0.28, p.y) * step(p.y, 0.95) * step(0.0, rl.x * sx) * (1.0 - smoothstep(lw, lw + fwidth(rl.y) * 1.5, abs(rl.y)));
        // gauntlet web-shooter rings
        lines += isA * (1.0 - smoothstep(0.003, 0.003 + fwidth(p.y) * 1.5, abs(p.y - 0.82)));
        // sparse glowing lattice cells in diagonal bands
        float bandG = step(0.93, fract((p.y + p.x * 0.6) * 3.0)) * step(0.7, cell);
        lines += lat * bandG * 0.18 * (1.0 - accent);
        lines = clamp(lines, 0.0, 1.0);
        col = mix(col, vec3(0.05, 0.2, 0.2), lines * 0.8);
        gEm = vec3(0.22, 0.95, 0.88) * lines * mix(0.35, 2.0, uNight);
        diffuseColor.rgb = col;
      }
    `;
    const thugBody = /* glsl */ `
      float gRough = 0.85, gMetal = 0.0; vec3 gEm = vec3(0.0);
      {
        vec3 p = vRest;
        float part = floor(vPart + 0.5);
        float isT = step(part, 0.5), isA = step(0.5, part) * step(part, 1.5), isL = step(1.5, part);
        float n1 = hb21(floor(p.xy * 300.0) + floor(p.z * 300.0)) * 0.08;
        float fold = 0.9 + 0.1 * sin(p.y * 90.0 + sin(p.x * 40.0) * 2.0);
        float pantsZ = isL + isT * (1.0 - step(0.965, p.y));
        float skinZ = isT * step(1.462, p.y) + isA * (1.0 - step(0.83, p.y));
        vec3 col = uJacket * fold;
        col *= 1.0 - 0.25 * isT * (1.0 - smoothstep(0.965, 1.0, p.y)); // jacket hem
        col = mix(col, uPants * (0.92 + 0.08 * sin(p.y * 160.0)), pantsZ);
        col = mix(col, uSkin, skinZ);
        col *= 1.0 - n1;
        // shoes
        col = mix(col, vec3(0.03), isL * (1.0 - step(0.12, p.y)));
        gRough = mix(0.9, 0.55, skinZ);
        diffuseColor.rgb = col;
      }
    `;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + COMMON + 'uniform vec3 uJacket; uniform vec3 uPants; uniform vec3 uSkin;')
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + (hero ? heroBody : thugBody))
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        ${hero ? `{
          vec3 dpx = dFdx(-vViewPosition), dpy = dFdy(-vViewPosition);
          float hx = dFdx(gH), hy = dFdy(gH);
          vec3 r1 = cross(dpy, normal), r2 = cross(normal, dpx);
          float det = dot(dpx, r1);
          vec3 grad = sign(det) * (hx * r1 + hy * r2);
          normal = normalize(abs(det) * normal - grad * 0.0025);
        }` : ''}`
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = gRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = gMetal;')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += gEm;
        {
          // rim light keeps the silhouette readable against the city
          float rim = pow(1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0), 3.0);
          totalEmissiveRadiance += ${hero ? 'vec3(0.25, 0.55, 0.85)' : 'vec3(0.5, 0.55, 0.65)'} * rim * mix(0.03, ${hero ? '0.22' : '0.08'}, uNight);
        }`
      );
  };
  mat.customProgramCacheKey = () => 'body-' + (hero ? 'hero' : 'thug') + '-v2';
  return mat;
}
