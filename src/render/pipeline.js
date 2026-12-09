import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

/**
 * Render pipeline passes:
 *  ScenePass  – renders the scene into an MSAA HDR target with a depth texture, computes
 *               screen-space ambient occlusion (half-res, depth-only, bilateral blur) and
 *               composites it onto the HDR colour.
 *  FinalPass  – lens flare, speed blur, chromatic aberration, sharpening, ACES tone mapping,
 *               colour grading (lift/gamma/gain, contrast, saturation), vignette and grain.
 */

const FS_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const AO_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tDepth;
uniform mat4 uProj;
uniform mat4 uInvProj;
uniform vec2 uTexel;      // full-res depth texel
uniform float uRadius;    // world-space radius (m)
uniform float uIntensity;
uniform float uMaxDist;
uniform int uSamples;
varying vec2 vUv;

vec3 viewPos(vec2 uv, float d) {
  vec4 c = vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  vec4 v = uInvProj * c;
  return v.xyz / v.w;
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

void main() {
  float d = texture2D(tDepth, vUv).x;
  if (d >= 0.99999) { gl_FragColor = vec4(1.0); return; }
  vec3 P = viewPos(vUv, d);
  float dist = -P.z;
  if (dist > uMaxDist) { gl_FragColor = vec4(1.0); return; }
  // reconstruct normal from depth, picking the smaller difference to avoid edge artefacts
  vec3 Pr = viewPos(vUv + vec2(uTexel.x, 0.0), texture2D(tDepth, vUv + vec2(uTexel.x, 0.0)).x);
  vec3 Pl = viewPos(vUv - vec2(uTexel.x, 0.0), texture2D(tDepth, vUv - vec2(uTexel.x, 0.0)).x);
  vec3 Pu = viewPos(vUv + vec2(0.0, uTexel.y), texture2D(tDepth, vUv + vec2(0.0, uTexel.y)).x);
  vec3 Pd = viewPos(vUv - vec2(0.0, uTexel.y), texture2D(tDepth, vUv - vec2(0.0, uTexel.y)).x);
  vec3 dx = abs(Pr.z - P.z) < abs(P.z - Pl.z) ? Pr - P : P - Pl;
  vec3 dy = abs(Pu.z - P.z) < abs(P.z - Pd.z) ? Pu - P : P - Pd;
  vec3 N = normalize(cross(dx, dy));

  float radius = uRadius * (1.0 + dist * 0.012);
  float screenR = radius * uProj[1][1] * 0.5 / dist; // in uv units (y)
  screenR = min(screenR, 0.12);
  float aspect = uTexel.y / uTexel.x;
  float noise = ign(gl_FragCoord.xy);
  float rot = noise * 6.2831853;
  float occ = 0.0;
  for (int i = 0; i < 16; i++) {
    if (i >= uSamples) break;
    float fi = float(i);
    float r = sqrt((fi + 0.5 + noise * 0.5) / float(uSamples)) * screenR;
    float a = rot + fi * 2.39996323;
    vec2 suv = vUv + vec2(cos(a) / aspect, sin(a)) * r;
    vec3 S = viewPos(suv, texture2D(tDepth, suv).x);
    vec3 v = S - P;
    float l = length(v);
    float nd = dot(N, v / max(l, 1e-4));
    float fall = 1.0 - smoothstep(radius * 0.6, radius * 1.6, l);
    occ += max(nd - 0.12, 0.0) * fall;
  }
  occ /= float(uSamples);
  float ao = clamp(1.0 - occ * uIntensity * 1.6, 0.0, 1.0);
  ao = mix(ao, 1.0, smoothstep(uMaxDist * 0.5, uMaxDist, dist));
  gl_FragColor = vec4(ao, ao, ao, 1.0);
}
`;

const BLUR_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tAO;
uniform sampler2D tDepth;
uniform vec2 uDir;     // texel step in uv
uniform float uNear;
uniform float uFar;
varying vec2 vUv;
float lin(float d) { float z = d * 2.0 - 1.0; return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
void main() {
  float dc = lin(texture2D(tDepth, vUv).x);
  float sum = 0.0, wsum = 0.0;
  for (int i = -4; i <= 4; i++) {
    vec2 uv = vUv + uDir * float(i);
    float a = texture2D(tAO, uv).r;
    float dd = lin(texture2D(tDepth, uv).x);
    float w = exp(-float(i * i) * 0.12) * exp(-abs(dd - dc) / (dc * 0.03 + 0.05));
    sum += a * w;
    wsum += w;
  }
  float r = sum / max(wsum, 1e-4);
  gl_FragColor = vec4(r, r, r, 1.0);
}
`;

const COMPOSITE_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tColor;
uniform sampler2D tAO;
uniform float uUseAO;
varying vec2 vUv;
void main() {
  vec4 c = texture2D(tColor, vUv);
  if (uUseAO > 0.5) {
    float ao = texture2D(tAO, vUv).r;
    float lum = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
    ao = mix(ao, 1.0, smoothstep(1.2, 4.0, lum)); // keep emissive lights bright
    c.rgb *= ao;
  }
  gl_FragColor = c;
}
`;

export class ScenePass extends Pass {
  constructor(scene, camera) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.needsSwap = true;
    this.aoEnabled = true;
    this.aoSamples = 12;
    this.samples = 4;
    this.depthTexture = new THREE.DepthTexture(1, 1);
    this.depthTexture.type = THREE.UnsignedIntType;
    this.rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: this.samples, depthTexture: this.depthTexture });
    this.aoA = new THREE.WebGLRenderTarget(1, 1, { type: THREE.UnsignedByteType, depthBuffer: false });
    this.aoB = this.aoA.clone();
    this.aoMat = new THREE.ShaderMaterial({
      vertexShader: FS_VERT,
      fragmentShader: AO_FRAG,
      uniforms: {
        tDepth: { value: this.depthTexture },
        uProj: { value: new THREE.Matrix4() },
        uInvProj: { value: new THREE.Matrix4() },
        uTexel: { value: new THREE.Vector2() },
        uRadius: { value: 2.2 },
        uIntensity: { value: 1.25 },
        uMaxDist: { value: 380 },
        uSamples: { value: 12 },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.blurMat = new THREE.ShaderMaterial({
      vertexShader: FS_VERT,
      fragmentShader: BLUR_FRAG,
      uniforms: {
        tAO: { value: null },
        tDepth: { value: this.depthTexture },
        uDir: { value: new THREE.Vector2() },
        uNear: { value: 0.25 },
        uFar: { value: 9000 },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.compMat = new THREE.ShaderMaterial({
      vertexShader: FS_VERT,
      fragmentShader: COMPOSITE_FRAG,
      uniforms: { tColor: { value: this.rt.texture }, tAO: { value: this.aoA.texture }, uUseAO: { value: 1 } },
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(null);
    this.w = 1;
    this.h = 1;
  }

  setSize(w, h) {
    this.w = w;
    this.h = h;
    this.rt.setSize(w, h);
    const aw = Math.max(1, Math.floor(w / 2)), ah = Math.max(1, Math.floor(h / 2));
    this.aoA.setSize(aw, ah);
    this.aoB.setSize(aw, ah);
    this.aoMat.uniforms.uTexel.value.set(1 / w, 1 / h);
  }

  render(renderer, writeBuffer) {
    const cam = this.camera;
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(this.scene, cam);

    const useAO = this.aoEnabled;
    if (useAO) {
      const u = this.aoMat.uniforms;
      u.uProj.value.copy(cam.projectionMatrix);
      u.uInvProj.value.copy(cam.projectionMatrixInverse);
      u.uSamples.value = this.aoSamples;
      this.quad.material = this.aoMat;
      renderer.setRenderTarget(this.aoA);
      this.quad.render(renderer);
      const b = this.blurMat.uniforms;
      b.uNear.value = cam.near;
      b.uFar.value = cam.far;
      this.quad.material = this.blurMat;
      b.tAO.value = this.aoA.texture;
      b.uDir.value.set(1 / this.aoA.width, 0);
      renderer.setRenderTarget(this.aoB);
      this.quad.render(renderer);
      b.tAO.value = this.aoB.texture;
      b.uDir.value.set(0, 1 / this.aoA.height);
      renderer.setRenderTarget(this.aoA);
      this.quad.render(renderer);
    }
    this.compMat.uniforms.uUseAO.value = useAO ? 1 : 0;
    this.quad.material = this.compMat;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose() {
    this.rt.dispose();
    this.aoA.dispose();
    this.aoB.dispose();
    this.quad.dispose();
  }
}

const FINAL_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tDiffuse;
uniform sampler2D tDepth;
uniform vec2 uRes;
uniform float uTime;
uniform float uExposure;
uniform float uSpeed;
uniform float uVignette;
uniform float uCA;
uniform float uGrain;
uniform float uSharpen;
uniform float uDesat;
uniform vec3 uSun;      // xy = uv, z = strength
uniform vec3 uSunCol;
uniform vec3 uLift;
uniform vec3 uGamma;
uniform vec3 uGain;
uniform float uSat;
uniform float uContrast;
varying vec2 vUv;

vec3 RRTAndODTFit(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 aces(vec3 c) {
  const mat3 IN = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 OUT = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  c = IN * c;
  c = RRTAndODTFit(c);
  return clamp(OUT * c, 0.0, 1.0);
}
vec3 toSRGB(vec3 c) {
  return mix(pow(c, vec3(0.41666)) * 1.055 - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
}
float h12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

void main() {
  vec2 uv = vUv;
  vec2 d = uv - 0.5;
  float aspect = uRes.x / uRes.y;
  float r = length(d * vec2(aspect, 1.0));

  // chromatic aberration toward the edges (stronger at speed)
  float ca = uCA * (1.0 + uSpeed * 3.0) * r * r;
  vec3 col;
  col.r = texture2D(tDiffuse, uv - d * ca).r;
  col.g = texture2D(tDiffuse, uv).g;
  col.b = texture2D(tDiffuse, uv + d * ca).b;

  // light sharpening (counteracts MSAA softness)
  if (uSharpen > 0.0) {
    vec2 px = 1.0 / uRes;
    vec3 n = texture2D(tDiffuse, uv + vec2(0.0, px.y)).rgb + texture2D(tDiffuse, uv - vec2(0.0, px.y)).rgb
           + texture2D(tDiffuse, uv + vec2(px.x, 0.0)).rgb + texture2D(tDiffuse, uv - vec2(px.x, 0.0)).rgb;
    // detail is taken from the unshifted centre so the aberration is never amplified into colour fringes
    vec3 c0 = texture2D(tDiffuse, uv).rgb;
    const vec3 LW = vec3(0.299, 0.587, 0.114);
    float l0 = max(dot(c0, LW), 1e-4);
    float dl = clamp(dot(c0 * 4.0 - n, LW) * uSharpen * 0.25, -0.5 * l0, 0.5 * l0);
    col = max(mix(col, col * (1.0 + dl / l0), step(l0, 3.0)), vec3(0.0));
  }

  // radial speed blur
  if (uSpeed > 0.01) {
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      float t = float(i) / 7.0;
      acc += texture2D(tDiffuse, uv - d * t * uSpeed * 0.085).rgb;
    }
    acc /= 8.0;
    col = mix(col, acc, smoothstep(0.12, 0.55, r) * clamp(uSpeed * 1.5, 0.0, 1.0));
  }

  // sun glare + lens flare (occlusion tested against the depth buffer)
  if (uSun.z > 0.0) {
    float vis = 0.0;
    for (int x = -2; x <= 2; x++)
      for (int y = -2; y <= 2; y++) {
        vec2 o = uSun.xy + vec2(float(x), float(y)) * vec2(0.006 / aspect, 0.006);
        float inside = step(0.0, o.x) * step(o.x, 1.0) * step(0.0, o.y) * step(o.y, 1.0);
        vis += step(0.99999, texture2D(tDepth, clamp(o, 0.0, 1.0)).x) * inside;
      }
    vis /= 25.0;
    vec2 sp = uSun.xy;
    vec2 ds = (uv - sp) * vec2(aspect, 1.0);
    float glare = pow(max(0.0, 1.0 - length(ds) * 1.3), 5.0) * 0.9 + exp(-length(ds) * 18.0) * 1.2;
    float streak = exp(-abs(ds.y) * 260.0) * exp(-abs(ds.x) * 2.2) * 0.9;
    vec3 fl = uSunCol * (glare + streak);
    vec2 axis = 0.5 - sp;
    const vec3 g0 = vec3(0.35, 0.65, 1.0), g1 = vec3(1.0, 0.55, 0.2), g2 = vec3(0.45, 1.0, 0.6), g3 = vec3(0.9, 0.4, 1.0);
    for (int k = 0; k < 5; k++) {
      float fk = float(k);
      float pos = fk == 0.0 ? 0.55 : fk == 1.0 ? 0.95 : fk == 2.0 ? 1.35 : fk == 3.0 ? 1.7 : 2.15;
      float sz = fk == 0.0 ? 0.05 : fk == 1.0 ? 0.11 : fk == 2.0 ? 0.035 : fk == 3.0 ? 0.16 : 0.07;
      vec3 gc = fk == 0.0 ? g0 : fk == 1.0 ? g1 : fk == 2.0 ? g2 : fk == 3.0 ? g3 : g0;
      vec2 gp = sp + axis * pos;
      float gd = length((uv - gp) * vec2(aspect, 1.0));
      float disc = smoothstep(sz, sz * 0.75, gd) * (0.5 + 0.5 * smoothstep(sz * 0.4, sz, gd));
      fl += gc * uSunCol * disc * 0.05;
    }
    // halo ring around the screen centre
    float hr = length((uv - (sp + axis * 1.0)) * vec2(aspect, 1.0));
    fl += uSunCol * vec3(0.6, 0.8, 1.0) * smoothstep(0.02, 0.0, abs(hr - 0.38)) * 0.03;
    col += fl * vis * uSun.z;
  }

  col *= uExposure / 0.6;
  col = aces(col);
  col = toSRGB(col);

  // grade
  col = pow(max(col * uGain + uLift * (1.0 - col), 0.0), 1.0 / uGamma);
  col = (col - 0.5) * uContrast + 0.5;
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(l), col, uSat * (1.0 - uDesat));
  col = mix(col, col * vec3(0.85, 0.95, 1.1), uDesat * 0.6);

  // vignette
  float vig = smoothstep(1.05, 0.25, r * 0.92);
  col *= mix(1.0, vig, uVignette);

  // grain
  float g = h12(gl_FragCoord.xy + fract(uTime * 7.31) * 913.0) - 0.5;
  col += g * uGrain * (1.0 - l * 0.6);

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

export class FinalPass extends Pass {
  constructor(depthTexture) {
    super();
    this.needsSwap = false;
    this.uniforms = {
      tDiffuse: { value: null },
      tDepth: { value: depthTexture },
      uRes: { value: new THREE.Vector2(1, 1) },
      uTime: { value: 0 },
      uExposure: { value: 1 },
      uSpeed: { value: 0 },
      uVignette: { value: 0.55 },
      uCA: { value: 0.0012 },
      uGrain: { value: 0.025 },
      uSharpen: { value: 0.35 },
      uDesat: { value: 0 },
      uSun: { value: new THREE.Vector3() },
      uSunCol: { value: new THREE.Color() },
      uLift: { value: new THREE.Vector3(0, 0, 0) },
      uGamma: { value: new THREE.Vector3(1, 1, 1) },
      uGain: { value: new THREE.Vector3(1, 1, 1) },
      uSat: { value: 1.1 },
      uContrast: { value: 1.05 },
    };
    this.material = new THREE.ShaderMaterial({ vertexShader: FS_VERT, fragmentShader: FINAL_FRAG, uniforms: this.uniforms, depthTest: false, depthWrite: false });
    this.quad = new FullScreenQuad(this.material);
  }
  setSize(w, h) {
    this.uniforms.uRes.value.set(w, h);
  }
  render(renderer, writeBuffer, readBuffer) {
    this.uniforms.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }
  dispose() {
    this.material.dispose();
    this.quad.dispose();
  }
}
