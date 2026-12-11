import { DISTRICTS, districtAt } from '../world/city.js';

/**
 * Harbor Feed: the city's social network reacting to what Skyweaver does. Posts slide in
 * on the right, Skyweaver gains followers, and the latest posts are kept in the journal.
 */

const USERS = [
  ['Dana Ortiz', 'danaontheblock'], ['Marcus Bell', 'bellhop_marcus'], ['Priya Natarajan', 'priyaphotos'], ['Theo Kask', 'kaskade'],
  ['Lin Wei', 'linwei_runs'], ['Officer R. Duarte', 'nhpd_duarte'], ['Harbor Herald', 'harborherald'], ['Gus the Pretzel Guy', 'gus_pretzels'],
  ['Ama Mensah', 'amamakes'], ['Jonah Brandt', 'brandtnew'], ['Skyline Watchers', 'skylinewatch'], ['Rosa Ferreira', 'rosa_f'],
  ['Kenji Ito', 'kenji.ito'], ['Old Harbor Bakery', 'ohbakery'], ['Yusuf Aydin', 'yusufaydin'], ['Midtown Daily', 'midtowndaily'],
  ['Bea Lindqvist', 'bea_lind'], ['NH Transit', 'nhtransit'], ['Carl (skeptic)', 'carl_doubts_it'], ['Mara Quinn', 'not_mara'],
];
const COLORS = ['#e3c25a', '#5fa8c9', '#d88a5b', '#7cc46a', '#b688d8', '#5fd0c0', '#e36a6a', '#8fa0ff'];

const POSTS = {
  crime: [
    'Skyweaver just stopped a {what} on my street in {district}. Webbed them up like burritos 🌯',
    'Watched Skyweaver take down a whole crew in {district}. My heart is still racing.',
    '{what} in {district} lasted about 40 seconds once Skyweaver showed up. Respect.',
    'Thanks Skyweaver for saving my corner store tonight. Free pretzels for life.',
    'Anyone else see that {what} get shut down in {district}?? #SkyweaverSaves',
  ],
  faller: ['A window washer fell off a tower in {district} and Skyweaver CAUGHT HIM. Mid-air. I need to sit down.', 'Scaffold cable snapped in {district}. Skyweaver had the worker webbed to the wall before anyone screamed.'],
  crash: ['Skyweaver pulled a driver out of a burning car in {district}. Firefighters were still 3 blocks out.', 'Car fire in {district}: Skyweaver webbed the flames out and ripped the door off. Driver is okay!'],
  balloon: ['Skyweaver got my kid’s balloon back. From the 30th floor. I’m crying.', 'Small win for {district}: one runaway balloon, recovered by a superhero.'],
  cat: ['Update on the cat stuck on the roof in {district}: rescued by Skyweaver. The cat looked unimpressed.', 'Skyweaver carried a cat down from a {district} rooftop. Cat did not say thank you.'],
  hideout: [
    'Static crew hideout on a {district} rooftop just got cleaned out. Guards hanging from the floodlights 😂',
    'Police found a whole Static crew webbed up on a roof in {district}. No alarms, nobody saw a thing.',
    'Saw a bunch of guys in violet bands dangling upside down off a roof in {district}. Is this art?',
  ],
  ghost: [
    'NHPD says the {district} crew never even knew Skyweaver was there. Ghost mode.',
    'How do you take out an entire rooftop crew without anyone raising an alarm?? Asking for a friend.',
  ],
  story: [
    'The lights are back on in {district}. Whatever Skyweaver did tonight, it worked. #TheStatic',
    'The Static’s broadcast got cut mid-sentence. Coincidence? Skyweaver was seen nearby.',
    'BREAKING: Skyweaver confronts the Static’s crew. Power grid stabilising across the city.',
  ],
  race: [
    'Just watched Skyweaver blitz through {district} at like 100 km/h. Got whiplash watching.',
    'Who’s timing Skyweaver’s laps? That was faster than my commute by a mile.',
  ],
  medal: ['Skyweaver is out here doing training drills in {district}. Even superheroes grind.', 'Saw Skyweaver practising combat on a rooftop in {district}. Flawless.'],
  photo: ['Skyweaver taking selfies at the {what}?? Iconic.', 'Caught Skyweaver posing at the {what}. The vibes are immaculate 📸'],
  level: ['Is it just me or is Skyweaver getting faster every week?', 'Skyweaver’s moves are next level lately. Somebody’s been training.'],
  combo: ['Skyweaver just did like six flips over {district}. Show-off. (I love it)', 'That aerial combo over {district}?! Somebody clip that.'],
  pin: ['There’s a guy webbed to the side of a building in {district}. Just… hanging there.', 'NHPD needs a ladder for the thug Skyweaver stuck to a wall in {district}.'],
  ambient: [
    'Skyweaver swung past my office window in {district} and I spilled my coffee. Worth it.',
    'Traffic on the Harbor Gate Bridge is a nightmare again. Wish I could web-swing.',
    'Hot take: Skyweaver should do a pretzel ad. @gus_pretzels make it happen',
    'Saw Skyweaver perched on a gargoyle in {district}. Just sitting. Thinking. Brooding?',
    'Kids in {district} are playing “Skyweaver and the Static” in the park. Everyone wants to be Skyweaver.',
    'Is Skyweaver even real or is this a city-wide marketing stunt. Thinking about it.',
    'Rooftop sunsets in {district} hit different when Skyweaver swings past.',
    'The Static’s crew have been tagging walls in {district}. Watch out tonight.',
  ],
  rain: ['Skyweaver swinging in the rain like it’s nothing. I can’t even hold an umbrella.'],
  night: ['New Harbor at night with Skyweaver swinging between the towers. This city is beautiful.'],
};
const REWARD = { crime: 140, faller: 260, crash: 260, balloon: 120, cat: 120, hideout: 520, ghost: 900, story: 1500, race: 260, medal: 180, photo: 120, level: 300, combo: 160, pin: 60, ambient: 25, rain: 25, night: 25 };
const MINOR = new Set(['combo', 'pin', 'ambient', 'rain', 'night', 'level', 'medal']);

const fmtN = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? Math.round(n / 1000) + 'k' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n));
const esc = (t) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

export class Feed {
  constructor(game) {
    this.game = game;
    const s = game.activities.save;
    this.save = s.feed ||= { followers: 1200, posts: [] };
    this.queue = [];
    this.cards = [];
    this.minorT = 30;
    this.ambientT = 70 + Math.random() * 40;
    this.el = document.createElement('div');
    this.el.id = 'feed';
    document.getElementById('hud').appendChild(this.el);
  }

  /** Something feed-worthy happened. */
  event(kind, data = {}) {
    if (MINOR.has(kind)) {
      if (this.minorT > 0) return;
      this.minorT = 45;
    }
    const list = POSTS[kind];
    if (!list) return;
    const p = this.game.player.pos;
    const district = data.district || DISTRICTS[districtAt(p.x, p.z)]?.name || 'New Harbor';
    const text = list[Math.floor(Math.random() * list.length)].replace('{district}', district).replace('{what}', data.what || 'trouble');
    const [name, handle] = USERS[Math.floor(Math.random() * USERS.length)];
    const gain = Math.round((REWARD[kind] || 50) * (0.8 + Math.random() * 0.4) * (1 + this.save.followers / 40000));
    this.save.followers += gain;
    const post = { name, handle, text, kind, likes: Math.round(gain * (3 + Math.random() * 9)), time: this.game.env?.timeString?.() || '', gain };
    this.save.posts.unshift(post);
    if (this.save.posts.length > 30) this.save.posts.length = 30;
    this.queue.push(post);
  }

  update(dt) {
    const g = this.game;
    this.minorT -= dt;
    // ambient chatter while exploring
    if (g.mode === 'play' && !g.player.inCombat && !g.story?.active) {
      this.ambientT -= dt;
      if (this.ambientT <= 0) {
        this.ambientT = 120 + Math.random() * 90;
        const h = g.env?.hour ?? 12;
        const kind = g.weather?.kind === 'rain' && Math.random() < 0.5 ? 'rain' : (h > 20 || h < 5) && Math.random() < 0.4 ? 'night' : 'ambient';
        this.minorT = 0;
        this.event(kind);
      }
    }
    for (let i = this.cards.length - 1; i >= 0; i--) {
      const c = this.cards[i];
      c.t -= dt;
      if (c.t <= 0 && !c.gone) {
        c.gone = true;
        c.el.classList.add('out');
        setTimeout(() => c.el.remove(), 450);
        this.cards.splice(i, 1);
      }
    }
    if (this.queue.length && this.cards.length < 2 && !(this._gapT > 0) && !g.photo?.open && !g.player.inCombat && !g.hud.heroOpen) {
      this._show(this.queue.shift());
      this._gapT = 1.2;
    }
    this._gapT -= dt;
  }

  _avatar(name) {
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const ini = name.replace(/[^A-Za-z ]/g, '').split(' ').filter(Boolean).slice(0, 2).map((w) => w[0]).join('');
    return `<i style="background:${COLORS[h % COLORS.length]}">${ini}</i>`;
  }

  cardHTML(p) {
    return `${this._avatar(p.name)}<div><header><b>${esc(p.name)}</b><span>@${esc(p.handle)}</span></header><p>${esc(p.text)}</p><footer>♥ ${fmtN(p.likes)} · ↻ ${fmtN(Math.round(p.likes / 6))}<em>+${fmtN(p.gain)} followers</em></footer></div>`;
  }

  _show(p) {
    const el = document.createElement('div');
    el.className = 'feed-card';
    el.innerHTML = `<small>HARBOR FEED</small>${this.cardHTML(p)}`;
    this.el.prepend(el);
    requestAnimationFrame(() => el.classList.add('in'));
    this.cards.push({ el, t: 6.5 });
    this.game.audio.feed?.();
  }

  get followers() {
    return this.save.followers;
  }
  journal() {
    return this.save.posts.slice(0, 10);
  }
}
