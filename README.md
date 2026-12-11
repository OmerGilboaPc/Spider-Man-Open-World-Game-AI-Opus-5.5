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
| Web wings glide (press again and hold while falling) | A (hold) | Space (hold) |
| Web zip | LT | E |
| Point launch to a highlighted perch / slingshot (hold, then release, with no perch highlighted) | LB | Q |
| Dodge (combat) / dive (in the air) | B | C |
| Attack combo / air trick | X | Left mouse |
| Web strike / interact | Y | Right mouse / F |
| Web shooter | RB | R |
| Web bomb gadget | D-pad right | B |
| Hero menu (skills, suits, journal) | D-pad left | K |
| Finisher (1 focus bar) | L3 + R3 | G |
| Heal (1 focus bar) | D-pad down | H |
| Photo mode (landmarks) | D-pad up | T |
| Recenter camera | R3 | V |
| Map | View | M / Tab |
| Pause | Menu | Esc |

## Features

- **Story campaign:** five missions against **the Static**, a voice on the radio who has hijacked the city's power grid.
  - Radio dialogue with subtitles from your tech partner Mara and other characters.
  - Mission types include fights, rooftop jammer hacks, a timed hospital delivery and a drone swarm chase.
  - The finale is a boss fight against **Overclock**, an armoured enforcer with telegraphed ground slams and shield phases powered by his crew.
  - Each mission earns XP and a skill point. Checkpoints restart the current step if you go down.
- **Hero menu:**
  - **Skills:** a skill tree of 15 skills across Traversal, Combat and Gadgets, such as Momentum, Featherfall, Iron Weave, Evasive, Web Master, Shockweb and Showboat. You earn 1 point per level and 1 per story mission.
  - **Suits:** six suits, each with its own perk, unlocked by levelling, collecting caches, winning golds, stopping crimes and finishing the story. Preview them live on the hero.
  - **Journal:** story progress, every challenge with its medal, and city stats. Set a waypoint from any entry.
- **Web bomb gadget:** a lobbed web grenade that webs up every enemy in its blast. It has charges and a recharge, and skills make it stronger.
- **Web-swinging:** pendulum physics with momentum, pumping at the bottom of the arc, swing-jumps, web zips, point launches, dives, wall-running and perching. A dynamic camera adds FOV kick, speed lines and wind audio.
  - **Perfect releases:** let go on the rising part of the arc for a speed boost. Chaining perfect moves builds **Flow**, which makes swings faster until you touch the ground.
  - **Web wings:** glide across the city while holding jump.
  - **Slingshot:** charge a launch from the ground or a perch.
  - **Dive swings:** diving into a swing turns the fall into forward speed.
  - **Style combo meter:** every stylish move adds points and raises the multiplier (ranks C to SS). The combo is banked as XP when it runs out.
- **A living city:**
  - Six districts: Northside, Old Harbor, Greenway Park, Midtown, Riverside and the Financial District.
  - Landmarks, including the Aurora Tower, the Clocktower, Exchange Hall, the Harbor Gate Bridge and a lighthouse.
  - Traffic with working lights and patrolling police cruisers.
  - Over 400 pedestrians: they chat in pairs, film you with their phones as you swing overhead, cheer and flee.
  - Pigeons that scatter when you land, plus birds, helicopters, a blimp, boats and steam vents.
  - A day–night cycle with lit windows at night.
  - Dynamic weather (clear, overcast, rain) with wet, reflective streets, rain splashes, and lightning with rolling thunder in storms.
  - Wind trails off your hands at high speed.
- **Activities:**
  - Comm towers (they reveal the map and unlock fast travel).
  - 36 Signal Caches.
  - Landmark photos.
  - 4 Sky Races with medals.
  - Random crimes: street brawls, robberies, rooftop deals and car chases.
  - 12 challenges across the districts, each with gold, silver and bronze medals:
    - **Drone Pursuit:** chase down and web a rogue drone.
    - **Holo-Target Gallery:** hit 10 holographic targets.
    - **Parcel Express:** a timed delivery where hard landings damage the parcel.
    - **Trick Attack:** score style points inside a zone.
    - **Rooftop Gauntlet:** fight three waves of thugs.
  - Citizen requests: catch a kid's runaway balloon or rescue a cat stranded on a rooftop.
  - Rescues:
    - A window washer's platform cable snaps: catch them mid-fall, or web them to the wall first.
    - A car crash with a growing fire: web the flames down, then pry the door open to free the driver.
- **Combat:**
  - Combos, web strikes, the web shooter, web bombs, perfect-dodge slow motion, finishers and healing.
  - Melee, gunner and brute enemies, plus a boss.
  - Enemy health bars, floating damage numbers and hit markers.
- **UI and UX:**
  - Compass strip with objective and waypoint markers, and an objective tracker.
  - Mission cards and a boss health bar.
  - Title screen showing your continue progress, and loading tips.
  - Settings: field of view, camera shake, speed blur, subtitles, minimal HUD, invert Y, sensitivity and music.
- **Progression:** XP, levels, skill points, suits, medals and best combo, with autosave to localStorage.
- **Audio:** everything is synthesized at runtime with WebAudio, including adaptive music.

All characters, the city and the art are original.

## Graphics

The game renders with three.js's WebGPU renderer and falls back to WebGL 2 automatically when the browser has no WebGPU (add `?webgl` to the URL to force the fallback). Every material is a node (TSL) material, and the frame runs through a deferred-style pipeline:

- **Screen-space global illumination** (bounce light and ambient occlusion), **screen-space reflections** and **temporal anti-aliasing**, followed by bloom, lens effects, ACES tone mapping and a colour grade.
- **Interior mapping:** every window opens onto a ray-traced room with walls, floor, ceiling, furniture, lights and the occasional occupant.
- **Photographed materials:** scanned facades and ground surfaces, CC0 photogrammetry street furniture, and a real city panorama in the reflections.

Graphics presets (pause menu): **Ultra** and **High** use GI, reflections and TAA; **Medium** uses GTAO and TAA; **Low** turns the screen-space effects off.

## Credits

Third-party assets are all CC0 (public domain):

- Facade and ground textures: [ambientCG](https://ambientcg.com) (see `public/tex/CREDITS.txt`).
- Street furniture models and the reflection panorama: [Poly Haven](https://polyhaven.com) (see `public/models/CREDITS.txt` and `public/hdri/CREDITS.txt`).
