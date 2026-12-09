import * as THREE from 'three';

/**
 * Global atmosphere: replaces three's fog chunks for every built-in and patched material with
 * height-based exponential fog plus directional in-scattering toward the sun (aerial perspective).
 * scene.fog must be a THREE.FogExp2; its density is used as the ground-level extinction coefficient.
 */
export const FOG_FALLOFF = 1 / 240; // fog thins out with altitude (per metre)

THREE.ShaderChunk.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogView;
#endif
`;

THREE.ShaderChunk.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogView = mvPosition.xyz;
#endif
`;

THREE.ShaderChunk.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogView;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
#endif
`;

THREE.ShaderChunk.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
  {
    vec3 fogRay = transpose(mat3(viewMatrix)) * vFogView; // camera -> fragment, world space
    float fogDist = length(fogRay);
    vec3 fogRd = fogRay / max(fogDist, 1e-3);
    float fd = max(fogDist - 25.0, 0.0);
    float hb = ${FOG_FALLOFF.toFixed(6)};
    float camH = max(cameraPosition.y, 0.0);
    float fy = fogRd.y * hb * fd;
    float heightTerm = abs(fy) > 1e-4 ? (1.0 - exp(-fy)) / fy : 1.0;
    float fogAmt = fogDensity * exp(-camH * hb) * fd * heightTerm;
    float fogFactor = 1.0 - exp(-fogAmt);
    vec3 fogCol = fogColor;
    #if NUM_DIR_LIGHTS > 0 && ( defined( STANDARD ) || defined( LAMBERT ) || defined( PHONG ) || defined( TOON ) )
    {
      vec3 sunV = directionalLights[ 0 ].direction;
      float sunAmt = max(dot(normalize(vFogView), sunV), 0.0);
      vec3 sc = directionalLights[ 0 ].color;
      vec3 sunTint = sc / max(max(sc.r, max(sc.g, sc.b)), 1e-3);
      float fl = dot(fogColor, vec3(0.333));
      fogCol = mix(fogCol, sunTint * fl * 1.9, pow(sunAmt, 7.0) * 0.55 + pow(sunAmt, 40.0) * 0.3);
    }
    #endif
    gl_FragColor.rgb = mix( gl_FragColor.rgb, fogCol, fogFactor );
  }
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
    gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
  #endif
#endif
`;

/** CPU version of the fog factor (used to tint the sky horizon consistently). */
export function fogFactorAt(density, camY, dirY, dist) {
  const hb = FOG_FALLOFF;
  const fd = Math.max(dist - 25, 0);
  const fy = dirY * hb * fd;
  const ht = Math.abs(fy) > 1e-4 ? (1 - Math.exp(-fy)) / fy : 1;
  return 1 - Math.exp(-density * Math.exp(-Math.max(camY, 0) * hb) * fd * ht);
}
