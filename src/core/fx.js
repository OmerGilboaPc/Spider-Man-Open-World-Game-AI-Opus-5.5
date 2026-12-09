import * as THREE from 'three';
import { glowTexture } from '../world/materials.js';

/** Pooled additive particles rendered as one Points cloud. */
export class Particles {
  constructor(scene, max = 1500) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.baseSize = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.cursor = 0;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    geo.setAttribute('size', new THREE.BufferAttribute(this.size, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: glowTexture() }, scale: { value: 600 } },
      vertexShader: `
        attribute float size; attribute vec3 color; varying vec3 vColor;
        uniform float scale;
        void main(){ vColor = color; vec4 mv = modelViewMatrix * vec4(position,1.0);
          gl_PointSize = size * scale / max(0.1, -mv.z); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `
        uniform sampler2D map; varying vec3 vColor;
        void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vColor * t.a, t.a); }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.mat = mat;
    scene.add(this.points);
  }

  emit(p, v, { life = 0.6, size = 0.4, color = [1, 1, 1], gravity = 0, drag = 1 } = {}) {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    this.pos[i * 3] = p.x; this.pos[i * 3 + 1] = p.y; this.pos[i * 3 + 2] = p.z;
    this.vel[i * 3] = v.x; this.vel[i * 3 + 1] = v.y; this.vel[i * 3 + 2] = v.z;
    this.col[i * 3] = color[0]; this.col[i * 3 + 1] = color[1]; this.col[i * 3 + 2] = color[2];
    this.life[i] = life;
    this.maxLife[i] = life;
    this.baseSize[i] = size;
    this.grav[i] = gravity;
    this.drag[i] = drag;
  }

  burst(p, n, { speed = 6, life = 0.6, size = 0.4, color = [1, 1, 1], gravity = 0, up = 0, drag = 2 } = {}) {
    const v = new THREE.Vector3();
    for (let k = 0; k < n; k++) {
      v.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize().multiplyScalar(speed * (0.4 + Math.random() * 0.6));
      v.y += up;
      this.emit(p, v, { life: life * (0.6 + Math.random() * 0.6), size: size * (0.6 + Math.random() * 0.8), color, gravity, drag });
    }
  }

  update(dt, viewportHeight) {
    this.mat.uniforms.scale.value = viewportHeight * 0.6;
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) {
        this.size[i] = 0;
        continue;
      }
      this.life[i] -= dt;
      const k = Math.exp(-this.drag[i] * dt);
      this.vel[i * 3] *= k;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * k - this.grav[i] * dt;
      this.vel[i * 3 + 2] *= k;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const t = Math.max(0, this.life[i] / this.maxLife[i]);
      this.size[i] = this.baseSize[i] * (0.4 + 0.6 * t) * Math.min(1, t * 4);
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.size.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
  }
}

/** A web line drawn as a thin core + soft glow, with a shoot-out animation. */
export class WebLine {
  constructor(scene) {
    const core = new THREE.CylinderGeometry(1, 1, 1, 5, 1, true);
    core.translate(0, 0.5, 0);
    this.core = new THREE.Mesh(core, new THREE.MeshBasicMaterial({ color: 0xeefcff, fog: true }));
    this.glow = new THREE.Mesh(core, new THREE.MeshBasicMaterial({ color: 0x38f5e2, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.core.frustumCulled = this.glow.frustumCulled = false;
    this.core.visible = this.glow.visible = false;
    scene.add(this.core, this.glow);
    this.t = 0;
    this.active = false;
    this.fade = 0;
    this._dir = new THREE.Vector3();
    this._end = new THREE.Vector3();
    this._from = new THREE.Vector3();
    this._to = new THREE.Vector3();
  }
  attach(from, to) {
    this.active = true;
    this.t = 0;
    this.fade = 1;
    this._from.copy(from);
    this._to.copy(to);
  }
  release() {
    this.active = false;
  }
  update(dt, from, to) {
    if (from) this._from.copy(from);
    if (to) this._to.copy(to);
    this.t += dt;
    if (!this.active) this.fade -= dt * 8;
    const vis = this.active || this.fade > 0;
    this.core.visible = this.glow.visible = vis;
    if (!vis) return;
    const shoot = Math.min(1, this.t / 0.07);
    this._end.lerpVectors(this._from, this._to, shoot);
    this._dir.subVectors(this._end, this._from);
    const len = this._dir.length();
    if (len < 0.01) {
      this.core.visible = this.glow.visible = false;
      return;
    }
    this._dir.divideScalar(len);
    const q = this.core.quaternion.setFromUnitVectors(UP, this._dir);
    const w = this.active ? 1 : Math.max(0, this.fade);
    this.core.position.copy(this._from);
    this.core.scale.set(0.018 * w, len, 0.018 * w);
    this.glow.position.copy(this._from);
    this.glow.quaternion.copy(q);
    this.glow.scale.set(0.07 * w, len, 0.07 * w);
  }
}
const UP = new THREE.Vector3(0, 1, 0);
