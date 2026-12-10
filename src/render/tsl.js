import * as THREE from 'three/webgpu';
import {
  Fn, vec2, vec3, vec4, float, fract, dot, floor, mix, smoothstep, abs, clamp, property, cameraViewMatrix, normalize, normalWorldGeometry,
} from 'three/tsl';

/**
 * Shared TSL building blocks for every procedural material in the game.
 *
 * The helpers carry layouts so they compile to real shader functions (smaller shaders, faster builds).
 */

/** 2D -> 1D hash (Dave Hoskins). */
export const hash21 = /*@__PURE__*/ Fn(([p]) => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, p3.yzx.add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
}).setLayout({ name: 'hash21', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

/** 3D -> 1D hash. */
export const hash31 = /*@__PURE__*/ Fn(([p_in]) => {
  const p = fract(p_in.mul(0.1031)).toVar();
  p.addAssign(dot(p, p.zyx.add(31.32)));
  return fract(p.x.add(p.y).mul(p.z));
}).setLayout({ name: 'hash31', type: 'float', inputs: [{ name: 'p', type: 'vec3' }] });

/** Value noise in [0, 1]. */
export const noise2 = /*@__PURE__*/ Fn(([p]) => {
  const i = floor(p).toVar();
  const f = fract(p).toVar();
  f.assign(f.mul(f).mul(f.mul(-2.0).add(3.0)));
  const a = hash21(i), b = hash21(i.add(vec2(1, 0))), c = hash21(i.add(vec2(0, 1))), d = hash21(i.add(vec2(1, 1)));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}).setLayout({ name: 'noise2', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

/** Three-octave fbm in [0, 1]. */
export const fbm3 = /*@__PURE__*/ Fn(([p]) => {
  return noise2(p).mul(0.55).add(noise2(p.mul(2.13).add(7.1)).mul(0.3)).add(noise2(p.mul(4.37).add(3.3)).mul(0.15));
}).setLayout({ name: 'fbm3', type: 'float', inputs: [{ name: 'p', type: 'vec2' }] });

/** Anti-aliased box mask on a 1D coordinate: 1 inside [a, b]. */
export const band = /*@__PURE__*/ Fn(([x, a, b, aa]) => {
  return smoothstep(a.sub(aa), a.add(aa), x).mul(smoothstep(b.sub(aa), b.add(aa), x).oneMinus());
}).setLayout({ name: 'band', type: 'float', inputs: [{ name: 'x', type: 'float' }, { name: 'a', type: 'float' }, { name: 'b', type: 'float' }, { name: 'aa', type: 'float' }] });

/** Fully saturated colour from a hue in [0, 1]. */
export const hue2rgb = /*@__PURE__*/ Fn(([h]) => {
  return clamp(abs(fract(vec3(h).add(vec3(0.0, 2.0 / 3.0, 1.0 / 3.0))).mul(6.0).sub(3.0)).sub(1.0), 0.0, 1.0);
}).setLayout({ name: 'hue2rgb', type: 'vec3', inputs: [{ name: 'h', type: 'float' }] });

/** Box-filtered line coverage over a pixel footprint fw. */
export const aline = /*@__PURE__*/ Fn(([d, hw, fw]) => {
  return clamp(d.add(fw.mul(0.5)), hw.negate(), hw).sub(clamp(d.sub(fw.mul(0.5)), hw.negate(), hw)).div(fw);
}).setLayout({ name: 'aline', type: 'float', inputs: [{ name: 'd', type: 'float' }, { name: 'hw', type: 'float' }, { name: 'fw', type: 'float' }] });

/** World-space direction -> view space (what material.normalNode expects). */
export const worldToViewDir = (n) => normalize(cameraViewMatrix.mul(vec4(n, 0.0)).xyz);

class SpecularOcclusionNode extends THREE.LightingNode {
  constructor(factor) {
    super();
    this.factor = factor;
  }
  setup(builder) {
    builder.context.radiance.mulAssign(this.factor);
  }
}

let _matId = 0;

/**
 * Builds a node material whose surface is computed by one TSL shading function.
 *
 * `shade(S)` runs once, inline, at the start of the fragment shader. It returns the albedo (vec3)
 * and may assign the other outputs on S: nrm (world-space normal), rough, metal, emis, ao, specOcc.
 * The remaining material stages read those values, so the function is never evaluated twice.
 */
export function shadedMaterial(params, shade, Base = THREE.MeshStandardNodeMaterial) {
  const mat = new Base(params);
  const id = _matId++;
  const S = {
    nrm: property('vec3', `sNrm${id}`),
    rough: property('float', `sRough${id}`),
    metal: property('float', `sMetal${id}`),
    emis: property('vec3', `sEmis${id}`),
    ao: property('float', `sAO${id}`),
    specOcc: property('float', `sSpec${id}`),
    alpha: property('float', `sAlpha${id}`),
  };
  const roughDefault = params.roughness ?? 0.9;
  const metalDefault = params.metalness ?? 0.0;
  mat.colorNode = Fn((builder) => {
    S.rough.assign(float(roughDefault));
    S.metal.assign(float(metalDefault));
    S.emis.assign(vec3(0.0));
    S.ao.assign(float(1.0));
    S.specOcc.assign(float(1.0));
    S.alpha.assign(float(1.0));
    S.nrm.assign(normalWorldGeometry);
    const albedo = shade(S, builder);
    return vec4(albedo, S.alpha);
  })();
  mat.roughnessNode = S.rough;
  mat.metalnessNode = S.metal;
  mat.emissiveNode = S.emis;
  mat.aoNode = S.ao;
  mat.normalNode = worldToViewDir(S.nrm);
  mat._shaded = S;
  // specular occlusion: scale the environment reflections per pixel (after the env light adds them)
  const baseLightings = mat.setupMaterialLightings.bind(mat);
  mat.setupMaterialLightings = (builder) => [...baseLightings(builder), new SpecularOcclusionNode(S.specOcc)];
  return mat;
}

/**
 * Deform a mesh in its own local space, before instancing / skinning transforms are applied
 * (a material's positionNode runs after them). fn(builder) returns { position, normal? }.
 */
export function preDeform(mat, fn) {
  const orig = mat.setupPosition.bind(mat);
  mat.setupPosition = (builder) => {
    const r = fn(builder);
    THREE.TSL.positionLocal.assign(r.position);
    if (r.normal) THREE.TSL.normalLocal.assign(r.normal);
    return orig(builder);
  };
  return mat;
}

/** Rotate v about the X axis (matches GLSL mat3 rotX used by the old shaders). */
export const rotX = (v, a) => {
  const c = a.cos(), s = a.sin();
  return vec3(v.x, v.y.mul(c).sub(v.z.mul(s)), v.y.mul(s).add(v.z.mul(c)));
};
/** Rotate v about the Z axis. */
export const rotZ = (v, a) => {
  const c = a.cos(), s = a.sin();
  return vec3(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)), v.z);
};
