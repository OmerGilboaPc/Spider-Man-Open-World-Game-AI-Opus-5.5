// Unified input: gamepad first (standard mapping), keyboard + mouse fallback.
// Game code reads abstract actions; never raw buttons.

const PAD = {
  jump: 0, // A / Cross
  dodge: 1, // B / Circle
  attack: 2, // X / Square
  strike: 3, // Y / Triangle
  launch: 4, // LB / L1  -> point launch
  webShoot: 5, // RB / R1
  zip: 6, // LT / L2   -> web zip
  swing: 7, // RT / R2   -> swing / parkour
  map: 8, // View / Share
  pause: 9, // Menu / Options
  finisherL: 10, // L3
  scan: 11, // R3
  photo: 12, // D-pad up
  heal: 13, // D-pad down
  left: 14,
  right: 15,
  gadget: 15, // D-pad right
  menu: 14, // D-pad left -> hero menu
};

const KEYS = {
  jump: ['Space'],
  dodge: ['KeyC'],
  attack: [],
  strike: ['KeyF'],
  launch: ['KeyQ'],
  webShoot: ['KeyR'],
  zip: ['KeyE'],
  swing: ['ShiftLeft', 'ShiftRight'],
  map: ['KeyM', 'Tab'],
  pause: ['Escape', 'KeyP'],
  finisherL: ['KeyG'],
  scan: ['KeyV'],
  photo: ['KeyT'],
  heal: ['KeyH'],
  left: ['ArrowLeft'],
  right: ['ArrowRight'],
  up: ['ArrowUp'],
  down: ['ArrowDown'],
  gadget: ['KeyB'],
  g1: ['Digit1'],
  g2: ['Digit2'],
  g3: ['Digit3'],
  g4: ['Digit4'],
  menu: ['KeyK', 'KeyI'],
  tabL: ['KeyQ', 'BracketLeft'],
  tabR: ['KeyE', 'BracketRight'],
  confirm: ['Enter', 'Space'],
  back: ['Escape', 'Backspace', 'KeyC'],
};

const ACTIONS = Object.keys(KEYS);

export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.mouseButtons = new Set();
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.state = {};
    this.prev = {};
    for (const a of ACTIONS) {
      this.state[a] = false;
      this.prev[a] = false;
    }
    this.move = { x: 0, y: 0 };
    this.look = { x: 0, y: 0 };
    this.swingValue = 0;
    this.device = 'keyboard'; // 'xbox' | 'ps' | 'keyboard'
    this.padIndex = -1;
    this.pointerLocked = false;
    this.invertY = false;
    this.sensitivity = 1;
    this.onDeviceChange = null;
    this.onFirstGesture = null;
    this._rumbleUntil = 0;

    window.addEventListener('keydown', (e) => {
      if (['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      this.keys.add(e.code);
      this._setDevice('keyboard');
      this.onFirstGesture?.();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseButtons.clear();
    });
    canvas.addEventListener('mousedown', (e) => {
      this.mouseButtons.add(e.button);
      this._setDevice('keyboard');
      this.onFirstGesture?.();
      if (!this.pointerLocked && this.wantPointerLock) canvas.requestPointerLock?.();
    });
    window.addEventListener('mouseup', (e) => this.mouseButtons.delete(e.button));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = document.pointerLockElement === canvas;
    });
    window.addEventListener('mousemove', (e) => {
      if (!this.pointerLocked) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
    });
    window.addEventListener('gamepadconnected', (e) => {
      this.padIndex = e.gamepad.index;
      this._setDevice(this._padType(e.gamepad));
    });
    window.addEventListener('gamepaddisconnected', (e) => {
      if (e.gamepad.index === this.padIndex) this.padIndex = -1;
    });
    this.wantPointerLock = false;
  }

  _padType(gp) {
    const id = (gp.id || '').toLowerCase();
    if (id.includes('054c') || id.includes('dualsense') || id.includes('dualshock') || id.includes('playstation') || id.includes('wireless controller')) return 'ps';
    return 'xbox';
  }

  _setDevice(d) {
    if (this.device !== d) {
      this.device = d;
      this.onDeviceChange?.(d);
    }
  }

  getPad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    if (this.padIndex >= 0 && pads[this.padIndex]) return pads[this.padIndex];
    for (const p of pads) {
      if (p && p.connected) {
        this.padIndex = p.index;
        return p;
      }
    }
    return null;
  }

  update() {
    for (const a of ACTIONS) this.prev[a] = this.state[a];
    const pad = this.getPad();
    const cur = {};
    for (const a of ACTIONS) cur[a] = false;

    // keyboard
    for (const a of ACTIONS) for (const k of KEYS[a]) if (this.keys.has(k)) cur[a] = true;
    if (this.mouseButtons.has(0)) cur.attack = true;
    if (this.mouseButtons.has(2)) cur.strike = true;
    let mx = 0, my = 0;
    if (this.keys.has('KeyW')) my += 1;
    if (this.keys.has('KeyS')) my -= 1;
    if (this.keys.has('KeyD')) mx += 1;
    if (this.keys.has('KeyA')) mx -= 1;
    let lx = this.mouseDX * 0.0025 * this.sensitivity;
    let ly = this.mouseDY * 0.0025 * this.sensitivity;
    this.lookIsMouse = Math.abs(this.mouseDX) + Math.abs(this.mouseDY) > 0;
    this.mouseDX = this.mouseDY = 0;
    let swingValue = cur.swing ? 1 : 0;

    if (pad) {
      let anyPad = false;
      const b = pad.buttons;
      for (const a of ACTIONS) {
        const idx = PAD[a];
        if (idx === undefined || !b[idx]) continue;
        const pressed = idx === 6 || idx === 7 ? b[idx].value > 0.3 : b[idx].pressed;
        if (pressed) {
          cur[a] = true;
          anyPad = true;
        }
      }
      if (b[12]?.pressed) cur.up = true;
      if (b[13]?.pressed) cur.down = true;
      // menu navigation aliases
      if (b[4]?.pressed) cur.tabL = true;
      if (b[5]?.pressed) cur.tabR = true;
      if (b[0]?.pressed) cur.confirm = true;
      if (b[1]?.pressed) cur.back = true;
      if (b[7]) swingValue = Math.max(swingValue, b[7].value);
      const dz = (x, y, d) => {
        const m = Math.hypot(x, y);
        if (m < d) return [0, 0];
        const s = Math.min(1, (m - d) / (1 - d)) / m;
        return [x * s, y * s];
      };
      const [px, py] = dz(pad.axes[0] || 0, pad.axes[1] || 0, 0.16);
      const [rx, ry] = dz(pad.axes[2] || 0, pad.axes[3] || 0, 0.14);
      if (px || py) {
        mx = px;
        my = -py;
        anyPad = true;
      }
      if (rx || ry) {
        // response curve for finer aim
        const curve = (v) => Math.sign(v) * Math.pow(Math.abs(v), 1.6);
        lx += curve(rx) * 0.055 * this.sensitivity * 60;
        ly += curve(ry) * 0.04 * this.sensitivity * 60;
        this.lookIsMouse = false;
        anyPad = true;
        this._padLook = true;
      } else this._padLook = false;
      if (anyPad) this._setDevice(this._padType(pad));
    }
    const ml = Math.hypot(mx, my);
    if (ml > 1) {
      mx /= ml;
      my /= ml;
    }
    this.move.x = mx;
    this.move.y = my;
    this.look.x = lx;
    this.look.y = this.invertY ? -ly : ly;
    this.swingValue = swingValue;
    for (const a of ACTIONS) this.state[a] = cur[a];
  }

  /** Look delta: for gamepad it is a rate (rad/s), for mouse an absolute delta. */
  lookDelta(dt) {
    if (this.lookIsMouse) return { x: this.look.x, y: this.look.y };
    return { x: this.look.x * dt, y: this.look.y * dt };
  }

  held(a) {
    return this.state[a];
  }
  pressed(a) {
    return this.state[a] && !this.prev[a];
  }
  released(a) {
    return !this.state[a] && this.prev[a];
  }

  rumble(strong = 0.5, weak = 0.5, ms = 120) {
    const pad = this.getPad();
    const act = pad?.vibrationActuator;
    if (!act || !act.playEffect) return;
    try {
      act.playEffect('dual-rumble', { duration: ms, strongMagnitude: strong, weakMagnitude: weak });
    } catch (e) {
      /* ignore */
    }
  }

  /** Returns an HTML snippet showing the button glyph for the active device. */
  glyph(action) {
    const d = this.device;
    if (d === 'keyboard') {
      const map = {
        jump: 'SPACE', dodge: 'C', attack: 'LMB', strike: 'RMB', launch: 'Q', webShoot: 'R', zip: 'E',
        swing: 'SHIFT', map: 'M', pause: 'ESC', finisherL: 'G', scan: 'V', photo: 'T', heal: 'H', move: 'WASD',
        look: 'MOUSE', left: '←', right: '→', interact: 'F', gadget: 'B', menu: 'K', tabL: 'Q', tabR: 'E', confirm: 'ENTER', back: 'ESC',
      };
      return `<span class="key">${map[action] || action}</span>`;
    }
    const xbox = {
      jump: ['A', 'g-a'], dodge: ['B', 'g-b'], attack: ['X', 'g-x'], strike: ['Y', 'g-y'], launch: ['LB', 'g-sh'],
      webShoot: ['RB', 'g-sh'], zip: ['LT', 'g-sh'], swing: ['RT', 'g-sh'], map: ['VIEW', 'g-sh'], pause: ['MENU', 'g-sh'],
      finisherL: ['L3+R3', 'g-sh'], scan: ['R3', 'g-sh'], photo: ['D↑', 'g-sh'], heal: ['D↓', 'g-sh'], move: ['LS', 'g-sh'],
      look: ['RS', 'g-sh'], left: ['D←', 'g-sh'], right: ['D→', 'g-sh'], interact: ['Y', 'g-y'],
      gadget: ['D→', 'g-sh'], menu: ['D←', 'g-sh'], tabL: ['LB', 'g-sh'], tabR: ['RB', 'g-sh'], confirm: ['A', 'g-a'], back: ['B', 'g-b'],
    };
    const ps = {
      jump: ['✕', 'p-x'], dodge: ['○', 'p-o'], attack: ['□', 'p-s'], strike: ['△', 'p-t'], launch: ['L1', 'g-sh'],
      webShoot: ['R1', 'g-sh'], zip: ['L2', 'g-sh'], swing: ['R2', 'g-sh'], map: ['TOUCHPAD', 'g-sh'], pause: ['OPTIONS', 'g-sh'],
      finisherL: ['L3+R3', 'g-sh'], scan: ['R3', 'g-sh'], photo: ['D↑', 'g-sh'], heal: ['D↓', 'g-sh'], move: ['L', 'g-sh'],
      look: ['R', 'g-sh'], left: ['D←', 'g-sh'], right: ['D→', 'g-sh'], interact: ['△', 'p-t'],
      gadget: ['D→', 'g-sh'], menu: ['D←', 'g-sh'], tabL: ['L1', 'g-sh'], tabR: ['R1', 'g-sh'], confirm: ['✕', 'p-x'], back: ['○', 'p-o'],
    };
    const [t, c] = (d === 'ps' ? ps : xbox)[action] || [action, 'g-sh'];
    return `<span class="btn ${c}">${t}</span>`;
  }
}
