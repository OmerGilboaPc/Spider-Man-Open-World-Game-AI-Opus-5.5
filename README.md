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
| Web strike / interact / stealth takedown | Y | Right mouse / F |
| Web shooter | RB | R |
| Use gadget (hold for the gadget wheel) | D-pad right | B (or 1–4 to pick) |
| Hero menu (skills, suits, journal) | D-pad left | K |
| Finisher (1 focus bar) | L3 + R3 | G |
| Heal (1 focus bar) | D-pad down | H |
| Photo mode | D-pad up | T |
| Recenter camera | R3 | V |
| Map | View | M / Tab |
| Pause | Menu | Esc |

## Features

- **Story campaign:** five missions against **the Static**, a voice on the radio who has hijacked the city's power grid.
  - Radio dialogue with subtitles from your tech partner Mara and other characters.
  - Mission types include fights, rooftop jammer hacks, a timed hospital delivery and a drone swarm chase.
  - The finale is a boss fight against **Overclock**, an armoured enforcer with telegraphed ground slams and shield phases powered by his crew.
  - Each mission earns XP and a skill point. Checkpoints restart the current step if you go down.
- **Crew hideouts:** six rooftop bases run by the Static's crew, one per district, with stealth gameplay.
  - Guards patrol, sweep their view and build awareness when they see you. Crates and rooftop machinery block their sight lines, and an indicator over each head shows how close they are to spotting you.
  - **Perch takedowns:** from a floodlight mast or any ledge above them (guards never look up), string a guard up by the ankles.
  - **Web-strike takedowns:** zip in and web a guard to the floor while they can't see you.
  - Guards who find a downed friend, or watch a takedown, come looking. They bark what they're thinking.
  - If you're spotted the alarm sounds and reinforcements drop in. Clear a hideout without being seen for a **Ghost** rating and bonus XP.
- **Photo mode:** freeze the action anywhere, then orbit and move a free camera around the hero.
  - Camera: field of view, roll, distance and exposure.
  - Eight filters: Natural, Noir, Comic (posterised colour, halftone and inked edges), Vintage, Neon Night, Sepia, Cool Steel and Golden Hour. Adjust intensity, vignette, film grain and lens fringe.
  - Frames: Cinematic, Viewfinder, Polaroid, Comic Panel and a *Harbor Herald* front page, plus a Skyweaver stamp.
  - Hero poses, turn and any unlocked suit. Scene time of day, weather and crowds.
  - Shots are saved as PNG files, and a landmark in frame counts for Landmark Photos.
- **Harbor Feed:** the city's social network reacts to what you do, from stopped crimes and rescues to ghosted hideouts and wild combos. Posts slide in as you play, you gain followers, and the latest posts are kept in the Journal.
- **Trophies:** 31 trophies (bronze, silver, gold and a platinum) across exploration, combat, stealth, story and style. They pop up when unlocked, with progress in the Journal.
- **Final-hit camera:** the last blow of a fight plays in slow motion from a low cinematic angle with letterbox bars.
- **Hero menu:**
  - **Skills:** a skill tree of 15 skills across Traversal, Combat and Gadgets, such as Momentum, Featherfall, Iron Weave, Evasive, Web Master, Shockweb and Showboat. You earn 1 point per level and 1 per story mission.
  - **Suits:** six suits, each with its own perk, unlocked by levelling, collecting caches, winning golds, stopping crimes and finishing the story. Preview them live on the hero.
  - **Journal:** story progress, every challenge with its medal, and city stats. Set a waypoint from any entry.
- **Gadget wheel:** hold the gadget button to slow time and pick a gadget, tap to use it. Each gadget has its own charges and recharge, and the Gadgets skills improve all of them.
  - **Web Bomb:** a lobbed web grenade that webs up every enemy in its blast.
  - **Electric Web** (level 3): shocks a target and arcs to three more. It stuns, knocks riot shields loose and drops jetpack troopers out of the sky.
  - **Trip Mine** (level 5): the first enemy to step close yanks everyone nearby together and webs them up. In a crew hideout it takes guards out silently.
  - **Impact Web** (level 7): a heavy web shot that blasts an enemy back and pins them to the nearest wall.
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
  - Landmark photos (taken in photo mode).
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
  - Melee, gunner and brute enemies, plus a boss. All of the Static's crew wear glowing violet bands.
  - **Riot-shield troopers** block attacks from the front. Web Strike rips the shield away, or hit them from behind or above.
  - **Jetpack troopers** hover over the street and shoot. Web them up, shock them or leap up and hit them to bring them down.
  - **Wall pins:** knock a beaten enemy (or anyone, with an Impact Web) hard into a wall and they stay webbed to it.
  - Enemy health bars, floating damage numbers and hit markers.
- **UI and UX:**
  - Compass strip with objective and waypoint markers, and an objective tracker.
  - Mission cards and a boss health bar.
  - Title screen showing your continue progress, and loading tips.
  - Settings: difficulty (Friendly, Normal, Spectacular), field of view, camera shake, speed blur, subtitles, minimal HUD, invert Y, sensitivity and music.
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
