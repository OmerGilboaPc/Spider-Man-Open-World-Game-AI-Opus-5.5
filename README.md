# Skyweaver: New Harbor

An original open-world web-swinging superhero game built with three.js. You play **Skyweaver**, a guardian of the island city of **New Harbor**: swing between skyscrapers, run up walls, stop crimes, and explore six districts across a full day–night cycle.

## Run it

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually http://localhost:5173). A gamepad is recommended, and keyboard and mouse work as well. For a production build, run `npm run build && npm run preview`.

## Controls

| Action | Gamepad | Keyboard / Mouse |
|---|---|---|
| Move | Left stick | WASD |
| Camera | Right stick | Mouse |
| Web-swing (in the air) / parkour sprint and wall-run (on the ground) | RT (hold) | Shift (hold) |
| Jump / swing-jump / wall-jump / launch from perch | A | Space |
| Web zip | LT | E |
| Point launch to a highlighted perch | LB | Q |
| Dodge (combat) / dive (in the air) | B | C |
| Attack combo / air trick | X | Left mouse |
| Web strike / interact | Y | Right mouse / F |
| Web shooter | RB | R |
| Finisher (1 focus bar) | L3 + R3 | G |
| Heal (1 focus bar) | D-pad down | H |
| Photo mode (landmarks) | D-pad up | T |
| Recenter camera | R3 | V |
| Map | View | M / Tab |
| Pause | Menu | Esc |

## Features

- **Web-swinging:** pendulum physics with momentum, pumping at the bottom of the arc, swing-jumps, web zips, point launches, dives, wall-running and perching. A dynamic camera adds FOV kick, speed lines and wind audio.
- **A living city:**
  - Six districts: Northside, Old Harbor, Greenway Park, Midtown, Riverside and the Financial District.
  - Landmarks, including the Aurora Tower, the Clocktower, Exchange Hall, the Harbor Gate Bridge and a lighthouse.
  - Traffic with working lights, crowds that cheer or flee, birds, helicopters, a blimp, boats and steam vents.
  - A day–night cycle with lit windows at night.
- **Activities:**
  - Comm towers (they reveal the map and unlock fast travel).
  - 36 Signal Caches.
  - Landmark photos.
  - 4 Sky Races with medals.
  - Random crimes: street brawls, robberies, rooftop deals and car chases.
- **Combat:** combos, web strikes, web shooter, perfect-dodge slow-motion, finishers, healing, and melee, gunner and brute enemies.
- **Progression:** XP, levels with stat perks, and autosave to localStorage.
- **Audio:** everything is synthesized at runtime with WebAudio, including adaptive music.

All characters, the city and the art are original.
