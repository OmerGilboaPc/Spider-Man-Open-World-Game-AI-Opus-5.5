import * as THREE from 'three/webgpu';
import { Fn, vec3, vec4, float, uniform, output, positionWorld, cameraPosition, exp, max, abs, select, mix, pow, dot, normalize, length, reference } from 'three/tsl';

/**
 * Global atmosphere: height-based exponential fog plus directional in-scattering toward the sun
 * (aerial perspective), applied to every material through scene.fogNode.
 * scene.fog stays a THREE.FogExp2 holding the colour and the ground-level extinction coefficient,
 * so the day cycle keeps animating it as before.
 */
export const FOG_FALLOFF = 1 / 240; // fog thins out with altitude (per metre)

export const atmosphere = {
  sunDir: uniform(new THREE.Vector3(0, 1, 0)),
  sunCol: uniform(new THREE.Color(1, 1, 1)),
};

export function installAtmosphere(scene) {
  scene.fog = new THREE.FogExp2(0xb9cfe3, 0.0005);
  const fogColor = reference('color', 'color', scene.fog);
  const fogDensity = reference('density', 'float', scene.fog);
  scene.fogNode = Fn(() => {
    const ray = positionWorld.sub(cameraPosition);
    const dist = length(ray);
    const rd = ray.div(max(dist, 1e-3));
    const fd = max(dist.sub(25.0), 0.0);
    const hb = float(FOG_FALLOFF);
    const camH = max(cameraPosition.y, 0.0);
    const fy = rd.y.mul(hb).mul(fd);
    const heightTerm = select(abs(fy).greaterThan(1e-4), exp(fy.negate()).oneMinus().div(fy), float(1.0));
    const amt = fogDensity.mul(exp(camH.mul(hb).negate())).mul(fd).mul(heightTerm);
    const factor = exp(amt.negate()).oneMinus();
    // warm in-scattering toward the sun
    const sunAmt = max(dot(rd, normalize(atmosphere.sunDir)), 0.0);
    const sc = atmosphere.sunCol;
    const sunTint = sc.div(max(max(sc.r, max(sc.g, sc.b)), 1e-3));
    const fl = dot(fogColor, vec3(0.333));
    const col = mix(fogColor, sunTint.mul(fl).mul(1.9), pow(sunAmt, 7.0).mul(0.55).add(pow(sunAmt, 40.0).mul(0.3)));
    return vec4(mix(output.rgb, col, factor), output.a);
  })();
}

/** CPU version of the fog factor (used to tint the sky horizon consistently). */
export function fogFactorAt(density, camY, dirY, dist) {
  const hb = FOG_FALLOFF;
  const fd = Math.max(dist - 25, 0);
  const fy = dirY * hb * fd;
  const ht = Math.abs(fy) > 1e-4 ? (1 - Math.exp(-fy)) / fy : 1;
  return 1 - Math.exp(-density * Math.exp(-Math.max(camY, 0) * hb) * fd * ht);
}
