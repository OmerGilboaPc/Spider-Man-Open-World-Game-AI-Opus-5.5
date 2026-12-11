import * as THREE from 'three/webgpu';
import {
  Fn, pass, mrt, output, diffuseColor, normalView, packNormalToRGB, unpackRGBToNormal, metalness, roughness, velocity, vec2, vec3, vec4,
  float, uniform, screenUV, screenCoordinate, sample, smoothstep, mix, dot, clamp, max, pow, exp, abs, length, step, fract,
  acesFilmicToneMapping, sRGBTransferOETF, luminance, blendColor, convertToTexture, If, floor, sqrt,
} from 'three/tsl';
import { ssgi } from 'three/examples/jsm/tsl/display/SSGINode.js';
import { ssr } from 'three/examples/jsm/tsl/display/SSRNode.js';
import { ao } from 'three/examples/jsm/tsl/display/GTAONode.js';
import { traa } from 'three/examples/jsm/tsl/display/TRAANode.js';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { hash21 } from './tsl.js';

// Transparent surfaces (light pools, particles, glass, web glow) must not overwrite the G-buffer
// the screen-space effects read. The side attachments follow each material's own blending
// (opaque surfaces write them as usual) and transparent materials output zero with zero alpha
// there, which leaves the stored values unchanged under additive and alpha blending alike.
const _matBlend = new THREE.BlendMode(THREE.MaterialBlending);
const KEEP_GBUFFER = mrt({ output, diffuseColor: vec4(0), normal: vec4(0), velocity: vec4(0) });

/**
 * Marks every transparent material in the scene so it leaves the G-buffer untouched (on = true),
 * or clears the mark when the frame has no G-buffer (a material MRT would replace the output there).
 */
export function protectGBuffer(root, on = true) {
  const want = on ? KEEP_GBUFFER : null;
  root.traverse((o) => {
    const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
    for (const m of mats) {
      if (!m.transparent && m.mrtNode !== KEEP_GBUFFER) continue;
      if (m.mrtNode !== want) { m.mrtNode = want; m.needsUpdate = true; }
      // the depth-only shadow pass has no attachments for a material MRT
      if (on) o.castShadow = false;
    }
  });
}

/**
 * Frame pipeline on the node renderer:
 *   scene pass (MRT: colour, albedo, normals, metal/roughness, motion)
 *   -> screen-space global illumination + AO (or GTAO on lower settings)
 *   -> screen-space reflections
 *   -> temporal anti-aliasing
 *   -> bloom
 *   -> lens (flare, chromatic aberration, speed blur, sharpening), ACES, grade, vignette, grain.
 */
export class FramePipeline {
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.u = {
      time: uniform(0),
      exposure: uniform(1),
      speed: uniform(0),
      vignette: uniform(0.55),
      ca: uniform(0.0012),
      grain: uniform(0.025),
      sharpen: uniform(0.3),
      desat: uniform(0),
      sun: uniform(new THREE.Vector3()),
      sunCol: uniform(new THREE.Color()),
      lift: uniform(new THREE.Vector3()),
      gamma: uniform(new THREE.Vector3(1, 1, 1)),
      gain: uniform(new THREE.Vector3(1, 1, 1)),
      sat: uniform(1.1),
      contrast: uniform(1.05),
      res: uniform(new THREE.Vector2(1, 1)),
      bloomStrength: uniform(0.2),
      bloomThreshold: uniform(1.2),
      // photo mode filter (0 = none) and its strength
      pfMode: uniform(0),
      pfAmt: uniform(1),
    };
    this.pipeline = new THREE.RenderPipeline(renderer);
    this.pipeline.outputColorTransform = false; // tone mapping and sRGB happen in the grade
    this.settings = null;
  }

  /** Rebuilds the node graph for a quality level: { gi, ao, ssr, taa, bloom, half }. */
  configure(settings) {
    const key = JSON.stringify(settings);
    if (key === this._key) return;
    this._key = key;
    this.settings = settings;
    if (this._disposables) for (const d of this._disposables) d.dispose?.();
    this._disposables = [];
    const { scene, camera, u } = this;

    const scenePass = pass(scene, camera);
    const needsGB = settings.gi || settings.ao || settings.ssr || settings.taa;
    if (needsGB) {
      // G-buffer kept within WebGPU's default 32 bytes per pixel:
      // colour (rgba16f) + albedo/roughness (rgba8) + normal/metalness (rgba8) + motion (rgba16f, alpha needed for blending)
      scenePass.setMRT(mrt({
        output,
        diffuseColor: vec4(diffuseColor.rgb, roughness),
        normal: vec4(packNormalToRGB(normalView), metalness),
        velocity,
      }));
      scenePass.getTexture('diffuseColor').type = THREE.UnsignedByteType;
      scenePass.getTexture('normal').type = THREE.UnsignedByteType;
      for (const n of ['diffuseColor', 'normal', 'velocity']) scenePass.getMRT().setBlendMode(n, _matBlend);
    }
    this.scenePass = scenePass;
    protectGBuffer(scene, needsGB);
    this._disposables.push(scenePass);
    const color = scenePass.getTextureNode('output');
    const depth = scenePass.getTextureNode('depth');
    let lit = color;
    if (needsGB) {
      const albedo = scenePass.getTextureNode('diffuseColor');
      const normalTex = scenePass.getTextureNode('normal');
      const normal = sample((c) => unpackRGBToNormal(normalTex.sample(c).rgb));
      // keep emissive lights (windows, signs, lamps) out of the occlusion
      const glowKeep = (c) => smoothstep(1.2, 4.0, luminance(c.rgb));
      if (settings.gi) {
        const gi = ssgi(color, depth, normal, camera);
        gi.sliceCount.value = settings.half ? 1 : 2;
        gi.stepCount.value = settings.half ? 10 : 12;
        gi.radius.value = 9;
        gi.giIntensity.value = 8;
        gi.aoIntensity.value = 1.0;
        gi.thickness.value = 1.5;
        gi.useTemporalFiltering = settings.taa;
        this.gi = gi;
        this._disposables.push(gi);
        // the node itself is the AO texture; the bounce light is a separate (RGB 11/11/10) texture
        const giAO = gi.getAONode().r, giLight = gi.getGINode().rgb;
        const occ = mix(giAO, float(1), glowKeep(color));
        lit = vec4(color.rgb.mul(occ).add(albedo.rgb.mul(giLight)), color.a);
      } else if (settings.ao) {
        const aoPass = ao(depth, normal, camera);
        aoPass.resolutionScale = 0.5;
        aoPass.radius.value = 1.6;
        aoPass.distanceExponent.value = 1.5;
        this._disposables.push(aoPass);
        const occ = mix(aoPass.getTextureNode().r, float(1), glowKeep(color));
        lit = vec4(color.rgb.mul(occ), color.a);
      }
      if (settings.ssr) {
        // sharp mirror trace; glossiness and Fresnel are applied here from the G-buffer
        // (the node's own roughness blur samples mip levels that are not always written)
        const litTex = convertToTexture(lit);
        // only glossy pixels trace (the node skips pixels whose 'metalness' input is 0) and the traced
        // colour comes back unweighted; Fresnel and metalness are applied here from the G-buffer
        const rough = albedo.a, metal = normalTex.a;
        const gloss = smoothstep(0.5, 0.05, rough);
        const refl = ssr(litTex, depth, normal, { metalnessNode: gloss, roughnessNode: float(0), reflectNonMetals: false, camera });
        refl.maxDistance.value = 180;
        refl.thickness.value = 1.2;
        refl.resolutionScale = 0.5;
        refl.quality.value = settings.half ? 0.3 : 0.5;
        this.ssr = refl;
        this._disposables.push(refl);
        const nz = clamp(unpackRGBToNormal(normalTex.rgb).z, 0.0, 1.0);
        const fres = mix(pow(nz.oneMinus(), 5.0).mul(0.96).add(0.04), float(1.0), metal);
        const hit = step(0.001, refl.a);
        // a screen-space hit replaces part of the (occluded) environment reflection already in the colour
        const keep = hit.mul(gloss).mul(fres).mul(0.6).oneMinus();
        lit = vec4(litTex.rgb.mul(keep).add(max(refl.rgb, vec3(0.0)).mul(fres)), 1.0);
      }
      if (settings.taa) {
        const t = traa(lit, depth, scenePass.getTextureNode('velocity'), camera);
        this._disposables.push(t);
        lit = t;
      }
    }
    let hdr = lit;
    if (settings.bloom) {
      const b = bloom(hdr, u.bloomStrength, 0.55, u.bloomThreshold);
      this.bloomNode = b;
      this._disposables.push(b);
      hdr = hdr.add(b);
    } else this.bloomNode = null;
    const hdrTex = convertToTexture(hdr);
    this.pipeline.outputNode = finalGrade(hdrTex, depth, u);
    this.pipeline.needsUpdate = true;
  }

  /** Pre-compiles the scene's pipelines for the scene pass (its render target and G-buffer layout). */
  async compile() {
    const r = this.renderer, sp = this.scenePass;
    const prevRT = r.getRenderTarget(), prevMRT = r.getMRT();
    r.setRenderTarget(sp.renderTarget);
    r.setMRT(sp.getMRT());
    try {
      await r.compileAsync(this.scene, this.camera);
    } finally {
      r.setMRT(prevMRT);
      r.setRenderTarget(prevRT);
    }
  }

  /** Marks transparent materials added after the graph was built (they must not overwrite the G-buffer). */
  protect(root) {
    const s = this.settings;
    if (!s) return;
    protectGBuffer(root, !!(s.gi || s.ao || s.ssr || s.taa));
  }

  setBloom(strength, threshold) {
    this.u.bloomStrength.value = strength;
    this.u.bloomThreshold.value = threshold;
  }

  setSize(w, h) {
    this.u.res.value.set(w, h);
  }

  render() {
    this.pipeline.render();
  }
}

/** Lens effects, tone mapping and colour grade (port of the old FinalPass). */
function finalGrade(tex, depth, u) {
  return Fn(() => {
    const uv = screenUV;
    const d = uv.sub(0.5);
    const aspect = u.res.x.div(u.res.y);
    const r = length(d.mul(vec2(aspect, 1.0)));

    // chromatic aberration toward the edges (stronger at speed)
    const ca = u.ca.mul(u.speed.mul(3.0).add(1.0)).mul(r).mul(r);
    const c0 = tex.sample(uv).rgb;
    const col = vec3(tex.sample(uv.sub(d.mul(ca))).r, c0.g, tex.sample(uv.add(d.mul(ca))).b).toVar();

    // light sharpening from the unshifted centre (never amplifies the aberration)
    const px = vec2(1.0).div(u.res);
    const n = tex.sample(uv.add(vec2(0, px.y))).rgb.add(tex.sample(uv.sub(vec2(0, px.y))).rgb)
      .add(tex.sample(uv.add(vec2(px.x, 0))).rgb).add(tex.sample(uv.sub(vec2(px.x, 0))).rgb);
    const LW = vec3(0.299, 0.587, 0.114);
    const l0 = max(dot(c0, LW), 1e-4);
    const dl = clamp(dot(c0.mul(4.0).sub(n), LW).mul(u.sharpen).mul(0.25), l0.mul(-0.5), l0.mul(0.5));
    col.assign(max(mix(col, col.mul(dl.div(l0).add(1.0)), step(l0, 3.0)), vec3(0.0)));

    // radial speed blur while swinging fast
    const acc = vec3(0.0).toVar();
    for (let i = 0; i < 8; i++) acc.addAssign(tex.sample(uv.sub(d.mul(i / 7).mul(u.speed).mul(0.085))).rgb);
    col.assign(mix(col, acc.div(8.0), smoothstep(0.12, 0.55, r).mul(clamp(u.speed.mul(1.5), 0.0, 1.0)).mul(step(0.01, u.speed))));

    // sun glare + lens flare, occlusion tested against the depth buffer
    const vis = float(0.0).toVar();
    for (let x = -1; x <= 1; x++) {
      for (let y = -1; y <= 1; y++) {
        const o = u.sun.xy.add(vec2(x * 0.009, y * 0.009).mul(vec2(float(1).div(aspect), 1.0)));
        const inside = step(0.0, o.x).mul(step(o.x, 1.0)).mul(step(0.0, o.y)).mul(step(o.y, 1.0));
        vis.addAssign(step(0.99999, depth.sample(clamp(o, 0.0, 1.0)).r).mul(inside));
      }
    }
    vis.divAssign(9.0);
    const sp = u.sun.xy;
    const ds = uv.sub(sp).mul(vec2(aspect, 1.0));
    const glare = pow(max(float(0.0), length(ds).mul(1.3).oneMinus()), 5.0).mul(0.9).add(exp(length(ds).mul(-18.0)).mul(1.2));
    const streak = exp(abs(ds.y).mul(-260.0)).mul(exp(abs(ds.x).mul(-2.2))).mul(0.9);
    const fl = u.sunCol.mul(glare.add(streak)).toVar();
    const axis = vec2(0.5).sub(sp);
    const ghosts = [
      [0.55, 0.05, [0.35, 0.65, 1.0]], [0.95, 0.11, [1.0, 0.55, 0.2]], [1.35, 0.035, [0.45, 1.0, 0.6]],
      [1.7, 0.16, [0.9, 0.4, 1.0]], [2.15, 0.07, [0.35, 0.65, 1.0]],
    ];
    for (const [pos, sz, gc] of ghosts) {
      const gd = length(uv.sub(sp.add(axis.mul(pos))).mul(vec2(aspect, 1.0)));
      const disc = smoothstep(sz, sz * 0.75, gd).mul(smoothstep(sz * 0.4, sz, gd).mul(0.5).add(0.5));
      fl.addAssign(vec3(...gc).mul(u.sunCol).mul(disc).mul(0.05));
    }
    const hr = length(uv.sub(sp.add(axis)).mul(vec2(aspect, 1.0)));
    fl.addAssign(u.sunCol.mul(vec3(0.6, 0.8, 1.0)).mul(smoothstep(0.02, 0.0, abs(hr.sub(0.38)))).mul(0.03));
    col.addAssign(fl.mul(vis).mul(u.sun.z));

    // tone map + display encoding
    const tm = sRGBTransferOETF(acesFilmicToneMapping(col, u.exposure)).toVar();

    // grade
    tm.assign(pow(max(tm.mul(u.gain).add(u.lift.mul(tm.oneMinus())), vec3(0.0)), vec3(1.0).div(u.gamma)));
    tm.assign(tm.sub(0.5).mul(u.contrast).add(0.5));
    const l = dot(tm, vec3(0.2126, 0.7152, 0.0722));
    tm.assign(mix(vec3(l), tm, u.sat.mul(u.desat.oneMinus())));
    tm.assign(mix(tm, tm.mul(vec3(0.85, 0.95, 1.1)), u.desat.mul(0.6)));
    // photo mode filters
    If(u.pfMode.greaterThan(0.5), () => {
      const Y = dot(tm, vec3(0.2126, 0.7152, 0.0722));
      const f = vec3(tm).toVar();
      If(u.pfMode.lessThan(1.5), () => {
        // Noir: high-contrast black and white with a cool sheen
        const c = smoothstep(0.06, 0.9, Y);
        f.assign(vec3(c.mul(c).mul(float(3.0).sub(c.mul(2.0)))).mul(vec3(0.97, 1.0, 1.04)));
      }).ElseIf(u.pfMode.lessThan(2.5), () => {
        // Comic: posterised colour, halftone dots in the shadows and inked edges
        const sat = mix(vec3(Y), tm, 1.45);
        const post = floor(clamp(sat, 0.0, 1.0).mul(4.0).add(0.5)).div(4.0);
        const p = screenCoordinate.xy.div(max(u.res.y.div(1080.0), 0.5));
        const rot = vec2(p.x.add(p.y), p.y.sub(p.x)).mul(0.7071).div(7.0);
        const cell = fract(rot).sub(0.5);
        const dotR = sqrt(clamp(float(0.62).sub(Y), 0.0, 1.0)).mul(0.62);
        const ink = smoothstep(dotR, dotR.sub(0.08), length(cell));
        const lc = max(dot(c0, LW), 1e-3);
        const edge = smoothstep(0.35, 0.8, abs(lc.mul(4.0).sub(dot(n, LW))).div(lc.add(0.08)));
        f.assign(mix(mix(post, post.mul(0.25), ink.mul(0.85)), vec3(0.04, 0.03, 0.05), edge));
      }).ElseIf(u.pfMode.lessThan(3.5), () => {
        // Vintage: faded blacks, warm mids, soft greens
        const v = mix(vec3(Y), tm, 0.6).mul(vec3(1.06, 0.98, 0.84)).mul(0.88).add(vec3(0.09, 0.07, 0.06));
        f.assign(v);
      }).ElseIf(u.pfMode.lessThan(4.5), () => {
        // Neon Night: saturated magenta/cyan split toning
        const sh = vec3(0.1, 0.9, 1.0), hi = vec3(1.0, 0.3, 0.85);
        const tone = mix(sh, hi, smoothstep(0.15, 0.75, Y));
        f.assign(mix(vec3(Y), tm, 1.6).mul(0.75).add(tone.mul(Y).mul(0.45)));
      }).ElseIf(u.pfMode.lessThan(5.5), () => {
        // Sepia
        f.assign(vec3(Y).mul(vec3(1.12, 0.93, 0.68)).add(vec3(0.03, 0.02, 0.0)));
      }).ElseIf(u.pfMode.lessThan(6.5), () => {
        // Cool Steel: desaturated teal, crushed contrast
        const c = mix(vec3(Y), tm, 0.35).mul(vec3(0.85, 1.0, 1.08));
        f.assign(c.sub(0.5).mul(1.15).add(0.5));
      }).Else(() => {
        // Golden Hour: warm, lifted, glowing highlights
        f.assign(tm.mul(vec3(1.12, 1.0, 0.8)).add(vec3(0.06, 0.035, 0.0)).add(smoothstep(0.6, 1.0, Y).mul(vec3(0.08, 0.05, 0.0))));
      });
      tm.assign(mix(tm, clamp(f, 0.0, 1.0), u.pfAmt));
    });
    // vignette
    tm.mulAssign(mix(float(1.0), smoothstep(1.05, 0.25, r.mul(0.92)), u.vignette));
    // grain
    const g = hash21(screenCoordinate.xy.add(fract(u.time.mul(7.31)).mul(913.0))).sub(0.5);
    tm.addAssign(g.mul(u.grain).mul(l.mul(0.6).oneMinus()));
    return vec4(clamp(tm, 0.0, 1.0), 1.0);
  })();
}
