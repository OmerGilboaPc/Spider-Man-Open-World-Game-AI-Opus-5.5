import { SUITS } from './progression.js';

/**
 * Trophies: long-term goals across every system, with a pop-up when one unlocks and a
 * list in the Hero menu journal. Lifetime counters live in save.life; unlocked ids in save.trophies.
 */

const T = (id, name, desc, tier, test, prog) => ({ id, name, desc, tier, test, prog });
const stat = (n, of) => ({ n: Math.min(n, of), of });

export const TROPHIES = [
  T('swing', 'Hello, New Harbor', 'Swing for the first time.', 'bronze', (c) => c.life.swings >= 1),
  T('swing500', 'Frequent Flyer', 'Swing 500 times.', 'silver', (c) => c.life.swings >= 500, (c) => stat(c.life.swings, 500)),
  T('m1', 'Wake-Up Call', 'Complete the first story mission.', 'bronze', (c) => c.story >= 1),
  T('story', 'Lights Out', 'Defeat Overclock and finish the story.', 'gold', (c) => c.story >= 5, (c) => stat(c.story, 5)),
  T('towers', 'Off the Grid', 'Sync every Comm Tower.', 'silver', (c) => c.st.towers >= c.st.towersTotal, (c) => stat(c.st.towers, c.st.towersTotal)),
  T('caches18', 'Treasure Hunter', 'Collect 18 Signal Caches.', 'bronze', (c) => c.st.caches >= 18, (c) => stat(c.st.caches, 18)),
  T('caches', 'Data Hoarder', 'Collect every Signal Cache.', 'gold', (c) => c.st.caches >= c.st.cachesTotal, (c) => stat(c.st.caches, c.st.cachesTotal)),
  T('landmarks', 'Postcard Perfect', 'Photograph every landmark.', 'silver', (c) => c.st.photos >= c.st.photosTotal, (c) => stat(c.st.photos, c.st.photosTotal)),
  T('shutter', 'Shutterbug', 'Take 10 shots in Photo Mode.', 'bronze', (c) => (c.save.photosTaken || 0) >= 10, (c) => stat(c.save.photosTaken || 0, 10)),
  T('races', 'Sky Racer', 'Finish every Sky Race.', 'silver', (c) => c.st.races >= c.st.racesTotal, (c) => stat(c.st.races, c.st.racesTotal)),
  T('golds', 'Gold Standard', 'Earn gold in 6 challenges.', 'gold', (c) => c.golds >= 6, (c) => stat(c.golds, 6)),
  T('crimes10', 'Neighborhood Watch', 'Stop 10 crimes.', 'bronze', (c) => c.st.crimes >= 10, (c) => stat(c.st.crimes, 10)),
  T('crimes40', 'Guardian of New Harbor', 'Stop 40 crimes.', 'gold', (c) => c.st.crimes >= 40, (c) => stat(c.st.crimes, 40)),
  T('helped', 'Good Samaritan', 'Help 10 citizens.', 'silver', (c) => c.st.helped >= 10, (c) => stat(c.st.helped, 10)),
  T('ghost', 'Ghost', 'Clear a crew hideout without being spotted.', 'silver', (c) => c.st.ghosts >= 1),
  T('hideouts', 'Crew Cut', 'Clear every crew hideout.', 'gold', (c) => c.st.hideouts >= c.st.hideoutsTotal, (c) => stat(c.st.hideouts, c.st.hideoutsTotal)),
  T('takedowns', 'Silent Partner', 'Perform 25 stealth takedowns.', 'silver', (c) => (c.save.hideouts?.takedowns || 0) >= 25, (c) => stat(c.save.hideouts?.takedowns || 0, 25)),
  T('dodges', 'Untouchable', 'Pull off 25 Perfect Dodges.', 'silver', (c) => c.life.dodges >= 25, (c) => stat(c.life.dodges, 25)),
  T('finishers', 'Lights, Camera, Finisher', 'Land 10 finishers.', 'bronze', (c) => c.life.finishers >= 10, (c) => stat(c.life.finishers, 10)),
  T('bomb', 'Bomb Squad', 'Web up 4 enemies with a single web bomb.', 'bronze', (c) => c.life.maxBomb >= 4),
  T('gadgets', 'Tool Kit', 'Hit enemies with all four gadgets.', 'bronze', (c) => ['g_bomb', 'g_shock', 'g_mine', 'g_impact'].every((k) => c.life[k] > 0), (c) => stat(['g_bomb', 'g_shock', 'g_mine', 'g_impact'].filter((k) => c.life[k] > 0).length, 4)),
  T('pins', 'Stick Around', 'Pin 25 enemies to walls.', 'silver', (c) => (c.life.pins || 0) >= 25, (c) => stat(c.life.pins || 0, 25)),
  T('shields', 'Riot Control', 'Yank 10 shields away from Static troopers.', 'bronze', (c) => (c.life.shields || 0) >= 10, (c) => stat(c.life.shields || 0, 10)),
  T('jets', 'Grounded', 'Bring down 10 jetpack troopers.', 'silver', (c) => (c.life.jets || 0) >= 10, (c) => stat(c.life.jets || 0, 10)),
  T('feed', 'Trending', 'Reach 25,000 followers on the Harbor Feed.', 'silver', (c) => (c.save.feed?.followers || 0) >= 25000, (c) => stat(c.save.feed?.followers || 0, 25000)),
  T('combo', 'Style Icon', 'Bank a 5,000 point style combo.', 'silver', (c) => c.st.bestCombo >= 5000, (c) => stat(c.st.bestCombo, 5000)),
  T('suits', 'Fashion Week', 'Unlock four suits.', 'silver', (c) => c.suits >= 4, (c) => stat(c.suits, 4)),
  T('skills', 'Fully Loaded', 'Unlock 10 skills.', 'silver', (c) => c.skills >= 10, (c) => stat(c.skills, 10)),
  T('level10', 'Seasoned', 'Reach level 10.', 'bronze', (c) => c.save.level >= 10, (c) => stat(c.save.level, 10)),
  T('level20', 'Legend of the Skyline', 'Reach level 20.', 'gold', (c) => c.save.level >= 20, (c) => stat(c.save.level, 20)),
  T('platinum', 'Skyweaver', 'Unlock every other trophy.', 'platinum', (c) => c.unlocked >= TROPHIES.length - 1, (c) => stat(c.unlocked, TROPHIES.length - 1)),
];

export class Trophies {
  constructor(game) {
    this.game = game;
    const s = game.activities.save;
    this.list = (s.trophies ||= []);
    this.life = (s.life ||= { swings: 0, dodges: 0, finishers: 0, maxBomb: 0 });
    this._lastSwings = 0;
    this.queue = [];
    this.popT = 0;
    this.el = document.createElement('div');
    this.el.id = 'trophy-pop';
    this.el.innerHTML = '<i></i><div><small>TROPHY UNLOCKED</small><b></b><span></span></div>';
    document.getElementById('hud').appendChild(this.el);
  }

  _ctx() {
    const g = this.game;
    const save = g.activities.save;
    return {
      save,
      life: this.life,
      st: g.activities.stats(),
      story: g.story?.save.done.length || 0,
      golds: Object.values(save.mini || {}).filter((m) => m.medal === 'GOLD').length,
      suits: SUITS.filter((x) => g.progression.unlocked(x)).length,
      skills: (save.skills || []).length,
      unlocked: this.list.filter((id) => id !== 'platinum').length,
    };
  }

  /** Lifetime event hooks. */
  note(kind, n = 1) {
    if (kind === 'maxBomb') this.life.maxBomb = Math.max(this.life.maxBomb, n);
    else this.life[kind] = (this.life[kind] || 0) + n;
  }

  check() {
    const g = this.game;
    // fold session counters into lifetime ones
    const sw = g.counters.swings;
    if (sw > this._lastSwings) {
      this.life.swings += sw - this._lastSwings;
      this._lastSwings = sw;
    }
    const c = this._ctx();
    for (const t of TROPHIES) {
      if (this.list.includes(t.id)) continue;
      let ok = false;
      try {
        ok = t.test(c);
      } catch (e) {
        ok = false;
      }
      if (!ok) continue;
      this.list.push(t.id);
      c.unlocked = this.list.filter((id) => id !== 'platinum').length;
      this.queue.push(t);
    }
  }

  update(dt) {
    if (this.popT > 0) {
      this.popT -= dt;
      if (this.popT <= 0) this.el.classList.remove('show');
      return;
    }
    const t = this.queue.shift();
    if (!t) return;
    this.el.className = `show ${t.tier}`;
    this.el.querySelector('b').textContent = t.name;
    this.el.querySelector('span').textContent = t.desc;
    this.popT = 4.2;
    this.game.audio.trophy?.();
    this.game.activities.persist();
  }

  journal() {
    const c = this._ctx();
    return TROPHIES.map((t) => {
      const got = this.list.includes(t.id);
      const p = !got && t.prog ? t.prog(c) : null;
      return {
        label: `${got ? '' : '🔒 '}${t.name}`,
        right: got ? `<span class="trophy-tier ${t.tier}">${t.tier.toUpperCase()}</span>` : p ? `${p.n.toLocaleString()}/${p.of.toLocaleString()}` : '—',
        desc: t.desc,
        cls: got ? 'done' : '',
      };
    });
  }

  get count() {
    return this.list.length;
  }
}
