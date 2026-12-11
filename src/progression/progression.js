// Skill tree and suit wardrobe. All state lives in the activities save:
//   save.skills: [id], save.suit: id, save.storyPts: skill points from story missions.
import { suitUniforms } from '../player/bodyMesh.js';

export const SKILL_TREES = [
  { id: 'trav', name: 'Traversal', color: '#38f5e2' },
  { id: 'combat', name: 'Combat', color: '#ff8a2a' },
  { id: 'gadget', name: 'Gadgets', color: '#b58cff' },
];

// tier: row in the tree (needs the skill above it in the same tree)
export const SKILLS = [
  { id: 'momentum', tree: 'trav', tier: 0, cost: 1, name: 'Momentum', desc: 'Swings pump 12% harder and top speed rises 8%.' },
  { id: 'featherfall', tree: 'trav', tier: 1, cost: 1, name: 'Featherfall', desc: 'Web wings sink 35% slower and cruise faster.' },
  { id: 'zipReserve', tree: 'trav', tier: 2, cost: 1, name: 'Zip Reserves', desc: '+1 web zip charge.' },
  { id: 'slingPlus', tree: 'trav', tier: 3, cost: 2, name: 'Super Slingshot', desc: 'Slingshot launches 30% further and charges faster.' },
  { id: 'flowState', tree: 'trav', tier: 4, cost: 2, name: 'Flow State', desc: 'Flow survives longer on the ground and builds twice as fast.' },

  { id: 'heavyHitter', tree: 'combat', tier: 0, cost: 1, name: 'Heavy Hitter', desc: '+15% melee and strike damage.' },
  { id: 'ironWeave', tree: 'combat', tier: 1, cost: 1, name: 'Iron Weave', desc: '+30 max health and faster regeneration.' },
  { id: 'evasive', tree: 'combat', tier: 2, cost: 1, name: 'Evasive', desc: 'Wider perfect-dodge window and longer slow motion.' },
  { id: 'webMaster', tree: 'combat', tier: 3, cost: 2, name: 'Web Master', desc: 'Enemies are webbed up in one fewer hit.' },
  { id: 'focusFlow', tree: 'combat', tier: 4, cost: 2, name: 'Focus Flow', desc: '+40% focus gained from hits and dodges.' },

  { id: 'bombReload', tree: 'gadget', tier: 0, cost: 1, name: 'Quick Reload', desc: 'Web bombs recharge in 7s instead of 12s.' },
  { id: 'bombCharge', tree: 'gadget', tier: 1, cost: 1, name: 'Extra Payload', desc: '+1 web bomb charge.' },
  { id: 'bombBlast', tree: 'gadget', tier: 2, cost: 1, name: 'Shockweb', desc: 'Web bombs reach 50% further and knock enemies down.' },
  { id: 'styleMaster', tree: 'gadget', tier: 3, cost: 2, name: 'Showboat', desc: 'Style combos last 1.5s longer and bank 25% more XP.' },
  { id: 'crowdFavorite', tree: 'gadget', tier: 4, cost: 2, name: 'Crowd Favorite', desc: 'Helping citizens and stopping crimes gives +20% XP.' },
];

const c = (r, g, b) => [r, g, b];
export const SUITS = [
  {
    id: 'classic', name: 'Weaver Mk II', desc: 'The suit that made New Harbor look up.', perk: 'Balanced', unlock: null,
    base: c(0.02, 0.028, 0.06), base2: c(0.03, 0.038, 0.075), lattice: c(0.075, 0.095, 0.16), accent: c(0.6, 0.15, 0.03), trim: c(0.012, 0.014, 0.02),
    line: c(0.05, 0.2, 0.2), glow: c(0.22, 0.95, 0.88), rim: c(0.25, 0.55, 0.85), metal: 0.4, accentHex: 0xd4621f, glowHex: 0x38f5e2, lensHex: 0xcffaff,
  },
  {
    id: 'crimson', name: 'Crimson Weave', desc: 'Heat-treated weave in signal red.', perk: '+10% damage', unlock: { type: 'level', n: 5, text: 'Reach level 5' },
    base: c(0.15, 0.012, 0.016), base2: c(0.2, 0.02, 0.022), lattice: c(0.3, 0.045, 0.045), accent: c(0.025, 0.025, 0.03), trim: c(0.01, 0.01, 0.012),
    line: c(0.2, 0.14, 0.04), glow: c(1.0, 0.72, 0.28), rim: c(0.85, 0.35, 0.25), metal: 0.35, accentHex: 0x1a1b20, glowHex: 0xffb347, lensHex: 0xfff0d0,
  },
  {
    id: 'arctic', name: 'Arctic Shell', desc: 'Insulated white plating for high-altitude work.', perk: 'Web bombs recharge 25% faster', unlock: { type: 'caches', n: 10, text: 'Collect 10 signal caches' },
    base: c(0.5, 0.53, 0.57), base2: c(0.58, 0.61, 0.66), lattice: c(0.72, 0.77, 0.83), accent: c(0.06, 0.2, 0.55), trim: c(0.08, 0.1, 0.13),
    line: c(0.1, 0.22, 0.4), glow: c(0.4, 0.75, 1.0), rim: c(0.5, 0.7, 1.0), metal: 0.25, accentHex: 0x2a5fb0, glowHex: 0x6ec3ff, lensHex: 0xd8ecff,
  },
  {
    id: 'midnight', name: 'Midnight', desc: 'Light-eating weave. The city never sees you coming.', perk: '+25% focus gain', unlock: { type: 'golds', n: 3, text: 'Earn 3 gold medals in challenges' },
    base: c(0.006, 0.006, 0.008), base2: c(0.01, 0.01, 0.013), lattice: c(0.028, 0.028, 0.034), accent: c(0.035, 0.035, 0.04), trim: c(0.003, 0.003, 0.004),
    line: c(0.15, 0.02, 0.04), glow: c(1.0, 0.1, 0.16), rim: c(0.5, 0.15, 0.2), metal: 0.55, accentHex: 0x15161a, glowHex: 0xff2a44, lensHex: 0xffd0d6,
  },
  {
    id: 'retro', name: 'Harbor Classic', desc: 'Fan-made tribute to the first homemade suit.', perk: '+10% XP', unlock: { type: 'crimes', n: 15, text: 'Stop 15 crimes' },
    base: c(0.025, 0.05, 0.28), base2: c(0.03, 0.06, 0.33), lattice: c(0.06, 0.1, 0.42), accent: c(0.55, 0.035, 0.03), trim: c(0.02, 0.02, 0.03),
    line: c(0.35, 0.35, 0.35), glow: c(0.9, 0.95, 1.0), rim: c(0.4, 0.5, 0.9), metal: 0.15, accentHex: 0xa01d1d, glowHex: 0xf2f6ff, lensHex: 0xffffff,
  },
  {
    id: 'storm', name: 'Storm Breaker', desc: 'Built from the Static’s own grounding mesh.', perk: 'Perfect dodges shock nearby enemies', unlock: { type: 'story', n: 5, text: 'Finish the story' },
    base: c(0.035, 0.028, 0.07), base2: c(0.05, 0.035, 0.09), lattice: c(0.12, 0.09, 0.2), accent: c(0.72, 0.5, 0.08), trim: c(0.015, 0.012, 0.025),
    line: c(0.2, 0.12, 0.3), glow: c(0.72, 0.46, 1.0), rim: c(0.55, 0.4, 1.0), metal: 0.5, accentHex: 0xd8a530, glowHex: 0xb070ff, lensHex: 0xf0e0ff,
  },
];

export const skillById = (id) => SKILLS.find((s) => s.id === id);
export const suitById = (id) => SUITS.find((s) => s.id === id) || SUITS[0];

export class Progression {
  constructor(game) {
    this.game = game;
    const s = this.save;
    s.skills ||= [];
    s.suit ||= 'classic';
    s.storyPts ||= 0;
    s.seenSuits ||= ['classic'];
  }
  get save() {
    return this.game.activities.save;
  }
  has(id) {
    return this.save.skills.includes(id);
  }
  get pointsTotal() {
    return this.save.level - 1 + this.save.storyPts;
  }
  get pointsSpent() {
    return this.save.skills.reduce((n, id) => n + (skillById(id)?.cost || 0), 0);
  }
  get points() {
    return this.pointsTotal - this.pointsSpent;
  }
  /** 'owned' | 'available' | 'locked' (needs previous tier) | 'poor' (not enough points) */
  skillState(sk) {
    if (this.has(sk.id)) return 'owned';
    const prev = SKILLS.find((o) => o.tree === sk.tree && o.tier === sk.tier - 1);
    if (prev && !this.has(prev.id)) return 'locked';
    if (this.points < sk.cost) return 'poor';
    return 'available';
  }
  buy(id) {
    const sk = skillById(id);
    if (!sk || this.skillState(sk) !== 'available') return false;
    this.save.skills.push(id);
    this.game.activities.persist();
    this.game.applyStats();
    return true;
  }

  // ------------------------------------------------------------- suits
  suitProgress(suit) {
    const u = suit.unlock;
    if (!u) return { done: true, n: 0, of: 0 };
    const s = this.save;
    let n = 0;
    if (u.type === 'level') n = s.level;
    else if (u.type === 'caches') n = s.collected.length;
    else if (u.type === 'crimes') n = s.crimes;
    else if (u.type === 'golds') n = Object.values(s.mini || {}).filter((m) => m.medal === 'GOLD').length;
    else if (u.type === 'story') n = (s.story?.done || []).length;
    return { done: n >= u.n, n: Math.min(n, u.n), of: u.n };
  }
  unlocked(suit) {
    return this.suitProgress(suit).done;
  }
  get suit() {
    return suitById(this.save.suit);
  }
  equip(id) {
    const suit = suitById(id);
    if (!this.unlocked(suit)) return false;
    this.save.suit = suit.id;
    this.applySuit();
    this.game.applyStats();
    this.game.activities.persist();
    return true;
  }
  applySuit() {
    applySuitLook(this.game.player.rig, this.suit);
  }
  /** Announce suits that became available since last check. */
  checkUnlocks() {
    const s = this.save;
    for (const suit of SUITS) {
      if (s.seenSuits.includes(suit.id) || !this.unlocked(suit)) continue;
      s.seenSuits.push(suit.id);
      this.game.hud.banner('NEW SUIT UNLOCKED', `${suit.name} · open the Hero menu to equip`, 'success');
      this.game.audio.levelUp?.();
    }
  }
}

export function applySuitLook(rig, suit) {
  const U = suitUniforms;
  U.uBase.value.setRGB(...suit.base);
  U.uBase2.value.setRGB(...suit.base2);
  U.uLattice.value.setRGB(...suit.lattice);
  U.uAccent.value.setRGB(...suit.accent);
  U.uTrim.value.setRGB(...suit.trim);
  U.uLine.value.setRGB(...suit.line);
  U.uGlow.value.setRGB(...suit.glow);
  U.uRim.value.setRGB(...suit.rim);
  U.uMetal.value = suit.metal;
  const M = rig?.mats;
  if (!M) return;
  M.accent?.color.setHex(suit.accentHex);
  M.glow?.emissive.setHex(suit.glowHex);
  M.lens?.emissive.setHex(suit.lensHex);
}
