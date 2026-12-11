import * as THREE from 'three/webgpu';
import { clamp, damp, dampAngle, lerp, wrapAngle } from '../core/utils.js';

/**
 * Third-person chase camera: free look on the right stick, auto-follow behind the
 * direction of travel at speed, FOV kick with velocity, shake and collision.
 */
export class CameraRig {
  constructor(camera, city) {
    this.camera = camera;
    this.city = city;
    this.yaw = 0; // camera looks along (sin yaw, 0, cos yaw)
    this.pitch = 0.18; // positive looks down
    this.dist = 6;
    this.targetDist = 6;
    this.fov = 70;
    this.idleLook = 0;
    this.shakeAmt = 0;
    this.baseFov = 68;
    this.shakeScale = 1;
    this.shakeT = 0;
    this.target = new THREE.Vector3();
    this.smoothTarget = new THREE.Vector3();
    this.lookOffset = new THREE.Vector3();
    this._desired = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this.mode = 'follow';
    this.combatFocus = null;
    this.side = 0.55; // over-the-shoulder offset
    this.recenter = false;
  }

  forward(out = new THREE.Vector3()) {
    return out.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
  }

  shake(amount) {
    this.shakeAmt = Math.max(this.shakeAmt, amount * this.shakeScale);
  }

  snapBehind(yaw) {
    this.yaw = yaw;
    this.pitch = 0.18;
  }

  update(dt, player, input) {
    const look = input.lookDelta(dt);
    const hasLook = Math.abs(look.x) + Math.abs(look.y) > 0.0005;
    this.yaw -= look.x;
    this.pitch = clamp(this.pitch + look.y, -0.9, 1.25);
    this.idleLook = hasLook ? 0 : this.idleLook + dt;

    const v = player.vel;
    const speedH = Math.hypot(v.x, v.z);
    const speed = v.length();
    const st = player.state;

    // auto-follow: swing behind travel direction when the player isn't steering the camera
    if (this.idleLook > 0.7 && speedH > 5 && st !== 'perch' && st !== 'wall') {
      const velYaw = Math.atan2(v.x, v.z);
      const k = clamp((speedH - 5) / 25, 0, 1) * (st === 'swing' ? 1.6 : 1.1);
      this.yaw = dampAngle(this.yaw, velYaw, k, dt);
      let targetPitch = 0.2;
      if (st === 'swing') targetPitch = 0.12;
      if (player.diving) targetPitch = 0.75;
      else if (v.y < -18) targetPitch = clamp(0.25 + (-v.y - 18) * 0.012, 0.25, 0.6);
      this.pitch = damp(this.pitch, targetPitch, 1.2, dt);
    }
    if (this.recenter) {
      this.yaw = dampAngle(this.yaw, player.yaw, 10, dt);
      if (Math.abs(wrapAngle(this.yaw - player.yaw)) < 0.02) this.recenter = false;
    }
    // combat framing
    if (this.combatFocus && this.idleLook > 0.4) {
      const d = this._dir.subVectors(this.combatFocus, player.pos);
      d.y = 0;
      if (d.lengthSq() > 4) this.yaw = dampAngle(this.yaw, Math.atan2(d.x, d.z), 1.2, dt);
    }

    // distance & fov by state/speed
    let baseDist = 5.2;
    if (st === 'swing') baseDist = 6.8;
    if (st === 'perch') baseDist = 5.5;
    if (player.inCombat) baseDist = 7.5;
    if (player.diving) baseDist = 7.5;
    baseDist += clamp(speed / 60, 0, 1) * 2.5;
    this.targetDist = baseDist;
    this.dist = damp(this.dist, this.targetDist, 3, dt);
    const fovTarget = this.baseFov + clamp((speed - 12) / 45, 0, 1) * 22 + (player.diving ? 6 : 0);
    this.fov = damp(this.fov, fovTarget, 2.5, dt);
    this.camera.fov = this.fov;
    this.camera.updateProjectionMatrix();

    // smoothed follow target
    this.target.copy(player.pos);
    this.target.y += 1.55;
    const lag = st === 'swing' ? 14 : 18;
    if (this.smoothTarget.distanceToSquared(this.target) > 400) this.smoothTarget.copy(this.target);
    this.smoothTarget.x = damp(this.smoothTarget.x, this.target.x, lag, dt);
    this.smoothTarget.y = damp(this.smoothTarget.y, this.target.y, lag * 0.6, dt);
    this.smoothTarget.z = damp(this.smoothTarget.z, this.target.z, lag, dt);

    // orbit position
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    const rightX = -fz, rightZ = fx;
    const side = this.side * (player.inCombat ? 0.3 : 1);
    const pivot = this._desired.set(this.smoothTarget.x + rightX * side, this.smoothTarget.y, this.smoothTarget.z + rightZ * side);
    const camPos = new THREE.Vector3(pivot.x - fx * cp * this.dist, pivot.y + sp * this.dist, pivot.z - fz * cp * this.dist);

    // collision: pull camera in front of buildings
    const toCam = this._dir.subVectors(camPos, this.smoothTarget);
    const len = toCam.length();
    toCam.divideScalar(len);
    const hit = this.city.raycast(this.smoothTarget, toCam, len + 0.4);
    if (hit) camPos.copy(this.smoothTarget).addScaledVector(toCam, Math.max(0.6, hit.t - 0.4));
    if (camPos.y < 0.5) camPos.y = 0.5;

    // shake
    this.shakeT += dt;
    this.shakeAmt = Math.max(0, this.shakeAmt - dt * 2.5);
    const s = this.shakeAmt * this.shakeAmt;
    if (s > 0) camPos.add(new THREE.Vector3(Math.sin(this.shakeT * 53) * s, Math.sin(this.shakeT * 61 + 1) * s, Math.sin(this.shakeT * 47 + 2) * s).multiplyScalar(0.4));
    // speed rumble
    const rumble = clamp((speed - 35) / 40, 0, 1) * 0.04;
    if (rumble > 0) camPos.y += Math.sin(this.shakeT * 70) * rumble;

    this.camera.position.copy(camPos);
    const lookAt = new THREE.Vector3(pivot.x + fx * 4, pivot.y + lerp(0.2, -1.2, clamp(this.pitch, 0, 1)) * 0.4, pivot.z + fz * 4);
    this.camera.lookAt(lookAt);
  }
}
