import * as THREE from 'three/webgpu';
import {
  Fn, uniform, vec2, vec3, float, sin, max, min, mix, step, fract, floor, mod, abs, sign, clamp, length, normalize, smoothstep, select, fwidth, If,
  materialEmissive, materialColor, positionLocal, positionGeometry, positionWorld, cameraPosition, diffuseColor, normalGeometry, normalWorldGeometry,
} from 'three/tsl';
import { groundUniforms } from './facadeTextures.js';
import { shadedMaterial, hash21, noise2, aline } from '../render/tsl.js';

// Shared uniforms driven by the environment (time of day) system. TSL uniform nodes: `.value` is
// written by the game every frame, shaders read them directly.
export const worldUniforms = {
  uNight: uniform(0),
  uTime: uniform(0),
  uWind: uniform(1),
  uInterior: uniform(0.3), // daylight level inside rooms seen through windows
  uSunDir: uniform(new THREE.Vector3(0, 1, 0)), // main light direction (sun or moon), world space
  uWet: uniform(0), // 0 dry .. 1 soaked streets (rain)
  uCloud: uniform(0), // 0 clear .. 1 overcast
};

/** Simple standard material with an emissive glow that ramps up at night. */
export function createNightGlowMaterial(color, dayIntensity = 0.0, nightIntensity = 3.0, blink = false) {
  const mat = new THREE.MeshStandardNodeMaterial({ color: 0x111111, emissive: new THREE.Color(color), roughness: 0.5 });
  let k = mix(float(dayIntensity), float(nightIntensity), worldUniforms.uNight);
  if (blink) k = k.mul(step(0.55, fract(worldUniforms.uTime.mul(0.6))));
  mat.emissiveNode = materialEmissive.mul(k);
  return mat;
}

/** Foliage material with wind sway in the vertex shader. */
export function createFoliageMaterial() {
  const mat = new THREE.MeshStandardNodeMaterial({ color: 0xffffff, roughness: 0.82, vertexColors: true });
  const t = worldUniforms.uTime;
  mat.positionNode = Fn(() => {
    const p = positionLocal; // already instanced: phase varies from tree to tree
    const sway = sin(t.mul(1.3).add(p.x.mul(0.11)).add(p.z.mul(0.07))).mul(0.08).add(sin(t.mul(2.7).add(p.z.mul(0.3))).mul(0.03));
    const h = max(0.0, positionGeometry.y.add(0.5));
    return p.add(vec3(sway.mul(h), 0.0, sway.mul(0.6).mul(h)));
  })();
  // leaf clusters: high-frequency light/dark breakup + wet darkening
  const lp = positionGeometry;
  const leaf = noise2(lp.xz.mul(4.0).add(lp.y.mul(3.1))).mul(0.6).add(noise2(lp.xy.mul(9.0).add(lp.z)).mul(0.4));
  mat.colorNode = materialColor.mul(leaf.mul(0.7).add(0.62)).mul(worldUniforms.uWet.mul(0.2).oneMinus());
  mat.roughnessNode = mix(float(0.82), float(0.45), worldUniforms.uWet);
  // light bleeding through the leaves when back-lit
  mat.emissiveNode = diffuseColor.rgb.mul(vec3(0.55, 0.7, 0.25)).mul(0.12).mul(max(worldUniforms.uSunDir.y, 0.0));
  return mat;
}

/** Two rotated, offset samples of a ground-array layer blended by noise: hides the tile repeat. */
export function gndTex(tex, uv, layer, k) {
  const uv2 = vec2(uv.x.mul(0.8).add(uv.y.mul(0.6)), uv.x.mul(-0.6).add(uv.y.mul(0.8))).mul(0.73).add(vec2(0.37, 0.61));
  return mix(tex.sample(uv).depth(layer), tex.sample(uv2).depth(layer), k);
}

/** Road surface: asphalt with aggregate, cracks, repairs, markings, manholes, gutters and puddles. */
export function createRoadMaterial(pitch, half, streetHalf) {
  const G = groundUniforms, U = worldUniforms;
  return shadedMaterial({ roughness: 0.88, metalness: 0.0 }, (S) => {
    const P = float(pitch), H = float(half), SH = float(streetHalf);
    const wp = positionWorld.xz;
    const q = wp.add(H);
    const m = mod(q.add(P.mul(0.5)), P).sub(P.mul(0.5));
    const am = abs(m);
    const dist = length(wp.sub(cameraPosition.xz));
    const near = smoothstep(30.0, 160.0, dist).oneMinus();
    const inter = am.x.lessThan(SH).and(am.y.lessThan(SH));
    const nsRoad = am.x.lessThan(SH).and(inter.not());
    const notInter = select(inter, float(0.0), float(1.0));
    const across = select(nsRoad, am.x, am.y);
    const along = select(nsRoad, q.y, q.x);
    const crossC = select(nsRoad, m.x, m.y);
    // derivatives in uniform control flow for the anti-aliased markings
    const fwA = max(fwidth(across), 1e-4), fwL = max(fwidth(along), 1e-4), fwS = max(fwidth(crossC), 1e-4);

    // asphalt aggregate
    const n = noise2(wp.mul(0.11)).mul(0.45).add(noise2(wp.mul(0.9)).mul(0.3)).add(noise2(wp.mul(7.0)).mul(0.25).mul(near));
    const col = vec3(0.085, 0.087, 0.092).mul(n.mul(0.6).add(0.72)).toVar();
    const bump = vec2(0.0).toVar();
    const rough = float(0.88).toVar();
    If(G.uGndReady.greaterThan(0.5), () => {
      const kb = smoothstep(0.3, 0.7, noise2(wp.mul(0.05).add(7.0)));
      const aA = gndTex(G.uGndA, wp.div(4.5), 0, kb), aN = gndTex(G.uGndN, wp.div(4.5), 0, kb);
      // older patched asphalt in places
      const old = smoothstep(0.58, 0.72, noise2(wp.mul(0.025).add(2.0)));
      const bA = gndTex(G.uGndA, wp.div(5.5), 1, kb), bN = gndTex(G.uGndN, wp.div(5.5), 1, kb);
      col.assign(mix(aA.rgb, bA.rgb, old).mul(noise2(wp.mul(0.04)).mul(0.3).add(0.85)));
      bump.addAssign(mix(aN.rg, bN.rg, old).mul(2.0).sub(1.0).mul(0.9));
      rough.assign(mix(aN.b, bN.b, old).mul(0.3).add(0.62));
    });
    // repaired patches and trench cuts
    const pc = floor(wp.div(vec2(7.0, 5.0)));
    const pr = hash21(pc.add(3.1));
    const pf = fract(wp.div(vec2(7.0, 5.0)));
    const patchm = step(0.82, pr).mul(step(0.1, pf.x)).mul(step(pf.x, hash21(pc).mul(0.2).add(0.75))).mul(step(0.15, pf.y)).mul(step(pf.y, 0.85));
    col.assign(mix(col, col.mul(select(pr.greaterThan(0.91), float(1.35), float(0.72))), patchm));
    const seg = floor(along.div(60.0));
    const trench = smoothstep(0.0, 0.35, abs(across.sub(2.2).sub(hash21(vec2(seg, 9.0)).mul(6.0)))).oneMinus().mul(step(0.7, hash21(vec2(seg, 2.0))));
    col.assign(mix(col, vec3(0.06), trench.mul(0.7)));
    // cracks
    const cr = abs(noise2(wp.mul(0.35).add(11.0)).sub(0.5));
    const crack = smoothstep(0.0, 0.025, cr).oneMinus().mul(smoothstep(0.55, 0.75, noise2(wp.mul(0.06).add(3.0)))).mul(near);
    col.mulAssign(crack.mul(0.55).oneMinus());
    // oil / tyre wear along lane centres
    const laneC = min(abs(across.sub(3.0)), abs(across.sub(8.8)));
    col.mulAssign(float(0.22).mul(smoothstep(0.0, 1.4, laneC).oneMinus()).mul(noise2(vec2(along.mul(0.15), across)).mul(0.5).add(0.5)).mul(notInter).oneMinus());
    // intersection box: subtle darker centre and worn plates
    col.mulAssign(mix(noise2(wp.mul(0.5)).mul(0.08).add(0.92), float(1.0), notInter));

    // lane markings (box-filtered so they stay clean from rooftops)
    const yel = aline(abs(across.sub(0.22)), 0.1, fwA).mul(notInter);
    const lane = aline(abs(across.sub(6.0)), 0.12, fwA).mul(mix(step(0.55, fract(along.div(9.0))), float(0.45), smoothstep(0.15, 0.5, fwL.div(9.0))));
    const edge = aline(abs(across.sub(SH.sub(0.6))), 0.1, fwA);
    const dInt = select(nsRoad, am.y, am.x);
    const cw = step(SH.add(0.8), dInt).mul(step(SH.add(4.3), dInt).oneMinus())
      .mul(mix(step(0.45, fract(crossC.div(1.2))), float(0.55), smoothstep(0.2, 0.6, fwS.div(1.2)))).mul(step(across, SH.sub(0.4)));
    const dirS = step(0.0, select(nsRoad, m.x.mul(sign(m.y)), m.y.negate().mul(sign(m.x))));
    const stopL = step(SH.add(5.0), dInt).mul(step(SH.add(5.45), dInt).oneMinus()).mul(step(0.3, across)).mul(step(across, SH.sub(0.4))).mul(dirS);
    const ap = dInt.sub(SH.add(9.0));
    const arrow = step(abs(across.sub(3.0)), 0.12).mul(step(0.0, ap)).mul(step(ap, 2.2))
      .add(step(abs(across.sub(3.0)), max(0.0, float(0.5).sub(ap.mul(0.6))).add(0.12)).mul(step(ap, 0.8)).mul(step(0.0, ap)));
    const paint = max(max(lane, edge), max(max(cw, stopL), clamp(arrow, 0.0, 1.0).mul(dirS))).mul(notInter);
    const wear = smoothstep(0.25, 0.7, noise2(wp.mul(vec2(1.7, 0.6))).mul(0.6).add(noise2(wp.mul(6.0)).mul(0.4)));
    const wk = mix(0.35, 1.0, wear).mul(0.9);
    col.assign(mix(col, vec3(0.78, 0.78, 0.74), paint.mul(wk)));
    col.assign(mix(col, vec3(0.82, 0.6, 0.12), yel.mul(wk)));

    // manholes in the lanes
    const mh = vec2(across.sub(4.2), mod(along.add(hash21(vec2(floor(along.add(20.0).div(40.0)), 1.0)).mul(13.0)), 40.0).sub(20.0));
    const r = length(mh);
    const lid = smoothstep(0.42, 0.46, r).oneMinus().mul(notInter);
    const ring = smoothstep(0.0, 0.04, abs(r.sub(0.44))).oneMinus().mul(notInter);
    const grid = step(0.5, fract(mh.x.add(mh.y).mul(6.0))).mul(0.3).add(0.7);
    col.assign(mix(col, vec3(0.06, 0.055, 0.05).mul(grid), lid));
    col.assign(mix(col, vec3(0.03), ring));
    rough.assign(mix(rough, 0.5, lid));
    bump.addAssign(normalize(mh.add(1e-4)).mul(ring).mul(0.5));

    // gutter along the curb + curb ambient occlusion
    const toCurb = SH.sub(across);
    col.assign(mix(col, col.mul(0.75), smoothstep(0.0, 0.5, toCurb).oneMinus().mul(notInter)));
    S.ao.assign(mix(float(1.0), mix(0.55, 1.0, smoothstep(0.0, 0.7, toCurb)), notInter));

    // puddles: always a few, more at night
    const pud = max(
      smoothstep(0.62, 0.72, noise2(wp.mul(0.07).add(3.0)).mul(0.7).add(noise2(wp.mul(0.4)).mul(0.3))),
      smoothstep(0.0, 0.6, toCurb).oneMinus().mul(0.8).mul(step(0.0, toCurb)).mul(notInter));
    // rain soaks the whole road; puddles turn into mirrors
    const wet = clamp(pud.mul(U.uNight.mul(0.45).add(0.55)).add(pud.mul(U.uWet)).add(U.uWet.mul(0.6)), 0.0, 1.0);
    col.mulAssign(wet.mul(0.35).oneMinus());
    rough.assign(mix(rough, 0.06, wet));
    // micro bump from the aggregate (near only)
    const b0 = noise2(wp.mul(3.0)), bx = noise2(wp.mul(3.0).add(vec2(0.05, 0.0))), bz = noise2(wp.mul(3.0).add(vec2(0.0, 0.05)));
    bump.addAssign(vec2(b0.sub(bx), b0.sub(bz)).mul(select(G.uGndReady.greaterThan(0.5), float(0.6), float(3.0))).mul(near).mul(wet.oneMinus()));

    S.nrm.assign(normalize(vec3(bump.x, 1.0, bump.y)));
    S.rough.assign(rough);
    S.metal.assign(lid.mul(0.6));
    S.specOcc.assign(mix(0.3, 1.0, wet));
    return col;
  });
}

/** Sidewalk: concrete slabs, granite curbs, stains and wear, computed from world position. */
export function createSidewalkMaterial(pitch, half, street, block) {
  const G = groundUniforms;
  return shadedMaterial({ roughness: 0.85 }, (S) => {
    const W = positionWorld;
    const bq = mod(W.xz.add(half - street / 2), pitch);
    const ed = min(bq, vec2(block).sub(bq));
    const inGrid = abs(W.x).lessThan(half).and(abs(W.z).lessThan(half));
    const edge = select(inGrid, min(ed.x, ed.y), float(3.0));
    const col = vec3(0.47, 0.46, 0.44).toVar();
    const sg = bq.div(1.5);
    const sid = floor(sg), sf = fract(sg);
    const saa = fwidth(sg).add(1e-3);
    const joint = smoothstep(0.0, saa.x.add(0.03), min(min(sf.x, sf.x.oneMinus()), min(sf.y, sf.y.oneMinus()))).oneMinus();
    const bump = vec2(0.0).toVar();
    const rough = float(0.85).toVar();
    If(G.uGndReady.greaterThan(0.5), () => {
      // each slab samples the scanned concrete at its own offset so slabs differ
      const suv = W.xz.div(2.6).add(vec2(hash21(sid), hash21(sid.add(3.3))).mul(3.0));
      const kb = smoothstep(0.3, 0.7, noise2(W.xz.mul(0.06)));
      const cA = gndTex(G.uGndA, suv, 2, kb), cN = gndTex(G.uGndN, suv, 2, kb);
      col.assign(cA.rgb.mul(vec3(0.92, 0.93, 0.95)).mul(0.85));
      bump.assign(cN.rg.mul(2.0).sub(1.0));
      rough.assign(cN.b.mul(0.3).add(0.7));
    });
    col.mulAssign(hash21(sid).mul(0.2).add(0.88));
    col.mulAssign(noise2(W.xz.mul(0.35)).mul(0.28).add(0.86));
    col.mulAssign(joint.mul(0.35).mul(smoothstep(0.1, 0.4, saa.x).oneMinus()).oneMinus());
    // stains and gum spots
    col.mulAssign(smoothstep(0.6, 0.85, noise2(W.xz.mul(0.18).add(5.0))).mul(0.25).oneMinus());
    col.mulAssign(step(0.985, hash21(floor(W.xz.mul(6.0)))).mul(0.5).oneMinus());
    // granite curb
    const curb = smoothstep(0.32, 0.36, edge).oneMinus();
    const granite = vec3(0.56, 0.56, 0.55).mul(hash21(floor(W.xz.mul(20.0))).mul(0.3).add(0.85));
    col.assign(mix(col, granite, curb));
    const top = normalGeometry.y.greaterThan(0.5);
    col.assign(select(top, col, granite.mul(0.9)));
    // darker toward the buildings
    S.ao.assign(mix(0.7, 1.0, smoothstep(5.2, 3.6, edge)));
    // rain: darker, glossier paving with puddles collecting in the slab joints
    const wetS = worldUniforms.uWet;
    const pudS = min(smoothstep(0.6, 0.75, noise2(W.xz.mul(0.12).add(9.0))).add(joint.mul(0.6)), 1.0).mul(wetS);
    col.mulAssign(wetS.mul(0.35).add(pudS.mul(0.15)).oneMinus());
    rough.assign(mix(rough, 0.22, wetS.mul(0.8)));
    rough.assign(mix(rough, 0.05, pudS));
    S.nrm.assign(select(top, normalize(vec3(bump.x.mul(pudS.oneMinus()), 1.0, bump.y.mul(pudS.oneMinus()))), normalWorldGeometry));
    S.rough.assign(rough);
    S.specOcc.assign(0.4);
    return col;
  });
}

let _sidewalkTex = null;
export function sidewalkTexture() {
  if (_sidewalkTex) return _sidewalkTex;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#8e8b85';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2500; i++) {
    const v = 120 + Math.random() * 40;
    g.fillStyle = `rgba(${v},${v - 3},${v - 8},0.25)`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
  }
  g.strokeStyle = 'rgba(50,48,45,0.55)';
  g.lineWidth = 2;
  for (let i = 0; i <= 4; i++) {
    g.beginPath();
    g.moveTo(i * 64, 0);
    g.lineTo(i * 64, 256);
    g.stroke();
    g.beginPath();
    g.moveTo(0, i * 64);
    g.lineTo(256, i * 64);
    g.stroke();
  }
  _sidewalkTex = new THREE.CanvasTexture(c);
  _sidewalkTex.wrapS = _sidewalkTex.wrapT = THREE.RepeatWrapping;
  _sidewalkTex.colorSpace = THREE.SRGBColorSpace;
  _sidewalkTex.anisotropy = 8;
  return _sidewalkTex;
}

/** A soft radial texture used for light pools, glows and particles. */
let _glowTex = null;
export function glowTexture() {
  if (_glowTex) return _glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  grd.addColorStop(0.6, 'rgba(255,255,255,0.12)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  _glowTex = new THREE.CanvasTexture(c);
  return _glowTex;
}
