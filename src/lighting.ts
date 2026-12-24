// Reading lights. A candle for a timed sitting, and room lights you switch on and leave on: an oil lamp, a banker's
// lamp, a fire off to one side, a sunny window or a rainy one (lights.js), each with a few settings kept inside what
// that real source can do: warmth (or time of day), brightness, side, liveliness.
//
// One room light at a time; it stays on across books, on the shelf too, and across sessions. The candle burns for its
// sitting (10–45 min) beside the book, alongside a room light if one is on, and reports the pages read when it goes out.
//
// The manager stands the lights beside the open book on the table or, on the shelf, beside the face-out book (gliding
// from one to the other), works out how much of the day is left in the room, hands all of it to everything that's
// drawn (roomlight.js; booklight.js for the open book), and keeps the settings.

import * as THREE from 'three';
import { clamp, lerp, smoothstep } from './anim.ts';
import { Beams } from './beams.ts';
import { lightUniforms } from './bookmats.ts';
import { type Light, type LightApp, type LightFrom, type LightSettings, makeLight } from './lights.ts';
import { roomUniforms } from './room.ts';
import { DAY, roomLight } from './roomlight.ts';

// ------------------------------------------------------------------ the lights on offer
/** One light on offer. Ranges are [min, max, default]. */
export interface LightSpec {
  label: string;
  warmth?: number[];
  time?: number[];
  brightness: number[];
  liveliness?: number[] | null;
  side: number;
  timer?: boolean;
  on?: string;
  off: string;
  ended?: string;
  out?: string;
}

// settings: [min, max, default]. Only the candle has a timer; the rest switch on and off.
export const LIGHTS: Record<string, LightSpec> = {
  candle: {
    label: 'Candle',
    warmth: [1700, 2100, 1900],
    brightness: [0.6, 1.4, 1],
    liveliness: [0, 1.5, 1],
    side: 1,
    timer: true,
    off: 'Put it out',
    ended: 'The candle burned down',
    out: 'Candle out',
  },
  oil: {
    label: 'Oil lamp',
    warmth: [1800, 2300, 2050],
    brightness: [0.6, 1.4, 1],
    liveliness: [0, 1.5, 0.6],
    side: 1,
    on: 'Light the lamp',
    off: 'Turn down the wick',
  },
  desk: {
    label: "Banker's lamp",
    warmth: [2400, 3200, 2700],
    brightness: [0.45, 1.3, 1],
    liveliness: null,
    side: 1,
    on: 'Switch on',
    off: 'Switch off',
  },
  fire: {
    label: 'Fireside',
    warmth: [1700, 2300, 1950],
    brightness: [0.5, 1.4, 1],
    liveliness: [0, 1.5, 1],
    side: -1,
    on: 'Light the fire',
    off: 'Let it die',
  },
  sun: {
    label: 'Sunny window',
    time: [7, 20, 16.5],
    brightness: [0.5, 1.3, 1],
    liveliness: [0, 1.5, 0.8],
    side: -1,
    on: 'Open the curtains',
    off: 'Draw the curtains',
  },
  rain: {
    label: 'Rainy window',
    warmth: [5600, 7500, 6500],
    brightness: [0.5, 1.3, 1],
    liveliness: [0, 1.5, 0.8],
    side: -1,
    on: 'Open the curtains',
    off: 'Draw the curtains',
  },
};

/** A light's settings as kept: the side it stands on, and what LightSettings holds. */
export interface StoredSettings extends LightSettings {
  side: number;
  [key: string]: number | boolean | undefined;
}
interface LightStore {
  choice: string;
  room: string | null;
  day: number;
  dark: boolean;
  settings: Record<string, StoredSettings>;
}
type SavedStore = Partial<Omit<LightStore, 'settings'>> & { settings?: Record<string, Partial<StoredSettings>> };

/** What the manager needs of the table or the shelf: the frame the lights are stood in (reader-fit.js, shelf.js). */
export interface LampFrame {
  M: THREE.Matrix4;
  s: number;
  center: THREE.Vector3;
  stand: THREE.Vector3;
  draw?: THREE.Matrix4 | null;
  rise?(l: Source): number;
  foot(l: Source, side: number): THREE.Vector3;
  aim(l: Source, side: number, out: THREE.Vector3): THREE.Vector3;
}

/** What the manager needs of the app. */
export interface LightingApp extends LightApp {
  invalidate(): void;
  ui: { toast(msg: string, ms: number): void; syncLight(lighting: Lighting): void };
  reader: { isOpen: boolean; phase: string; lampFrame(): LampFrame };
  shelf: { lampFrame(): LampFrame };
  stage?: { stale: boolean };
}

/** What a light has by the kind it is (lights.ts); each kind has some of it. */
interface Kind {
  foot?: number;
  rise?: number;
  far?: number;
  from?: LightFrom;
  shelf?: LightFrom;
  sway?: number;
  cone?: {
    dir: THREE.Vector3;
    out: number;
    in: number;
    shelf: [number, number];
    table: [number, number];
  };
  beam?: string;
  day?: boolean;
  flash?: number;
  sole?: number[];
  shade?(rims: THREE.Vector4, reach: THREE.Vector4): void;
  gust?(dir: number, strength: number): void;
  tall?: number;
  fire?: number;
  flame?: { tall: number; glow: number; lean: number };
}
/** What the manager adds as it places a light. */
interface Placed {
  side: number;
  scale: number;
  stood?: number;
  placed?: boolean;
  feet?: THREE.Vector3[];
  stands?: THREE.Matrix4[];
  beamM?: THREE.Matrix4;
}
/** A light as the manager keeps it. */
export type Source = Light & Kind & Placed;

const LS_KEY = 'folio.light.v1';
function defaults(): LightStore {
  const s: Record<string, StoredSettings> = {};
  for (const [id, L] of Object.entries(LIGHTS)) {
    const st = { side: L.side } as StoredSettings; // (brightness follows below)
    s[id] = st;
    if (L.warmth) st.warmth = L.warmth[2];
    if (L.time) {
      st.time = L.time[2];
      st.clock = false;
    }
    st.brightness = L.brightness[2];
    if (L.liveliness) st.liveliness = L.liveliness[2];
  }
  return { choice: 'candle', room: null, day: 1, dark: false, settings: s };
}

export const DIM: [number, number] = [0.2, 1]; // how far the day can be turned down when no light is on
export const BEAM = 66; // a window's patch of light (cm)
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _d = new THREE.Vector3();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();

const make: Record<string, (a: LightApp) => Light> = makeLight;

export class Lighting {
  app: LightingApp;
  sources: Record<string, Source>;
  pagesRead: number;
  sittingStart: number;
  at: number;
  evening: THREE.Color;
  beams: Beams;
  store!: LightStore; // (set by load, in the constructor)
  hiddenAt?: number;
  dayMoved?: boolean;
  lastOn?: number;
  laid?: number[];
  slots?: (Source | null)[];
  window?: number;

  constructor(app: LightingApp) {
    this.app = app;
    this.sources = {};
    this.pagesRead = 0; // spreads turned one by one, ×2, counted across books for the candle's report
    this.sittingStart = 0;
    this.at = 0; // 0 beside the shelf … 1 beside the open book
    this.evening = new THREE.Color(1, 1, 1); // what's left of the day's light on the walls
    this.beams = new Beams(app);
    this.load();
    document.addEventListener('visibilitychange', () => {
      // a sitting keeps time while the app is in the background
      const c = this.sources.candle;
      if (document.hidden) this.hiddenAt = performance.now();
      else if (this.hiddenAt && c?.isBurning) c.elapsed += (performance.now() - this.hiddenAt) / 1000;
    });
  }

  load() {
    const d = defaults();
    try {
      const saved: SavedStore | null = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
      if (saved) {
        if (saved.choice && LIGHTS[saved.choice]) d.choice = saved.choice;
        if (saved.room && LIGHTS[saved.room] && !LIGHTS[saved.room].timer) d.room = saved.room;
        if (saved.day !== undefined && saved.day >= DIM[0] && saved.day <= DIM[1]) d.day = saved.day;
        d.dark = !!saved.dark;
        for (const id in d.settings) Object.assign(d.settings[id], saved.settings?.[id] || {});
      }
    } catch {
      /* defaults */
    }
    this.store = d;
  }
  save() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(this.store));
    } catch {
      /* not remembered */
    }
  }

  /** At start-up: the room light that was on last time comes back on. */
  restore() {
    this.dayMoved = this.store.day < 1;
    if (!this.store.room) return;
    this.stand(this.source(this.store.room));
    this.source(this.store.room).start(Infinity);
  }

  get choice() {
    return this.store.choice;
  }
  /** The room light that is on (id), or null. */
  get room() {
    return this.store.room;
  }
  settings(id: string = this.choice) {
    return this.store.settings[id];
  }
  /** Without a light on: how much of the day is let in. */
  get daylight() {
    return this.store.day;
  }
  set daylight(v: number) {
    this.store.day = clamp(v, ...DIM);
    this.save();
    this.dayMoved = true;
    this.app.invalidate();
  }
  /** Dark pages with light print, in an open book. */
  get dark() {
    return this.store.dark;
  }
  set dark(on: boolean) {
    this.store.dark = !!on;
    this.save();
    this.app.invalidate();
  }
  setChoice(id: string) {
    if (!LIGHTS[id]) return;
    this.store.choice = id;
    this.save();
  }
  set(id: string, key: string, value: number | boolean) {
    this.store.settings[id][key] = value;
    this.save();
    const s = this.sources[id];
    if (s) s.applySettings(this.store.settings[id]);
    if (s && key === 'side') this.stand(s, Number(value) >= 0 ? 1 : -1, true);
    this.app.invalidate();
  }

  /**
   * Give a light its side. The candle and a lamp don't stand on one spot: whichever is lit second takes the other side,
   * and one you send across changes places with the other.
   */
  stand(s: Source, side = this.setSide(s.id), swap = false) {
    s.stood = side;
    if (s.far || !s.foot) return;
    const other = this.active.find(
      (o) =>
        o !== s && !o.far && o.foot && (o.id === 'candle') !== (s.id === 'candle') && o.isBurning && o.stood === side,
    );
    if (!other) return;
    if (swap) other.stood = -side;
    else s.stood = -side;
  }

  source(id: string) {
    if (!this.sources[id]) {
      // (the manager gives it what it needs to stand in the room as it places it)
      const s = make[id](this.app) as Source;
      s.onDone = (info) => this.onSourceDone(s, info);
      s.applySettings(this.store.settings[id]);
      this.sources[id] = s;
    }
    return this.sources[id];
  }

  get candle() {
    return this.source('candle');
  }
  /** The candle, while it burns. */
  get candleLit() {
    const c = this.sources.candle;
    return c?.isBurning ? c : null;
  }
  /** Every light that is on, or still coming on or going out. */
  get active() {
    return Object.values(this.sources).filter((s) => s.active);
  }
  isOn(id: string) {
    return LIGHTS[id].timer ? !!this.candleLit : this.store.room === id;
  }

  /** Switch a room light on (putting out any other room light) or off. Remembered across sessions. */
  toggle(id: string, on = !this.isOn(id)) {
    if (LIGHTS[id].timer) return;
    const cur = this.store.room;
    if (on) {
      if (cur === id) return;
      if (cur) {
        this.source(cur).stop('switch');
        this.source(cur).replaced = true;
      }
      this.stand(this.source(id));
      this.source(id).start(Infinity);
      this.store.room = id;
    } else if (cur === id) {
      this.source(id).stop('switch');
      this.store.room = null;
    }
    this.save();
    this.app.invalidate();
  }

  lightCandle(minutes: number) {
    this.sittingStart = this.pagesRead;
    if (!this.candleLit) this.stand(this.candle);
    this.candle.start(minutes * 60);
    this.app.invalidate();
  }
  addCandleTime(minutes: number) {
    if (this.candleLit) this.candleLit.addTime(minutes * 60);
  }
  snuffCandle() {
    if (this.sources.candle) this.sources.candle.stop('snuffed');
  }
  /** A page turned: the air it moves reaches the flames. */
  gust(dir: number, strength: number) {
    for (const s of this.active) if (s.gust) s.gust(dir, strength);
  }

  /** The candle went out (burned down or put out): how the sitting went. */
  onSourceDone(s: Source, { reason, minutes }: { reason: string; minutes: number }) {
    if (s.id !== 'candle') return;
    const pages = Math.max(0, this.pagesRead - this.sittingStart);
    const L = LIGHTS.candle;
    const pp = `${pages} page${pages === 1 ? '' : 's'}`;
    const mins = `${Math.max(1, minutes)} min`;
    this.app.ui.toast(`${reason === 'done' ? L.ended : L.out}: ${mins}, ${pp}`, reason === 'done' ? 4200 : 3000);
    this.app.ui.syncLight(this);
  }

  /** The side a light is set to … */
  setSide(id: string) {
    return (this.store.settings[id].side ?? LIGHTS[id].side) >= 0 ? 1 : -1;
  }
  /** … and the one it stands on. */
  sideOf(id: string) {
    const s = this.sources[id];
    return s?.active && s.stood ? s.stood : this.setSide(id);
  }

  // ---------------------------------------------------------------- frame
  /** Returns the frame rate the lights need when nothing else moves (0: none). */
  update(dt: number) {
    const { app } = this;
    const lit = this.active;
    // from the shelf to the table with the book, and back
    const goal = app.reader.isOpen && app.reader.phase !== 'closing' ? 1 : 0;
    if (!lit.length)
      this.at = goal; // (the next light lit starts where it belongs, no glide)
    else if (this.at !== goal) this.at = clamp(this.at + (goal ? dt : -dt) / 1.1, 0, 1);
    let fps = 0;
    for (const s of lit) if (s.update(dt)) fps = Math.max(fps, s.fps);
    if (this.at !== goal) fps = 30;
    // the pages turn dark as the book opens, and back as it closes
    const dusk = this.store.dark ? smoothstep(0.35, 0.9, this.at) : 0;
    const D = lightUniforms.dusk;
    if (Math.abs(D.value - dusk) > 0.002) {
      D.value += (dusk - D.value) * Math.min(1, dt * 9);
      if (Math.abs(D.value - dusk) <= 0.002) D.value = dusk;
      fps = 60;
    }
    const on = this.active;
    if (on.length || this.lastOn || this.dayMoved) {
      this.dayMoved = false;
      this.place(on);
      this.share(on);
    }
    this.lastOn = on.length;
    return fps;
  }

  /** Just before a frame is drawn. */
  beforeRender(renderer: THREE.WebGLRenderer) {
    const one = this.slots?.[1];
    if (one?.beam) this.beams.render(renderer, one);
  }

  /** Stand every light where it belongs. */
  place(lit: Source[]) {
    if (!lit.length) return;
    const { app } = this;
    const e = smoothstep(0, 1, this.at);
    const F = [e < 1 && app.shelf.lampFrame(), e > 0 && app.reader.lampFrame()].map((f) => f || null);
    const lead = F[0] || F[1]; // (e is never both 0 and 1)
    const last = F[1] || F[0];
    if (!lead || !last) return;
    for (const s of lit) {
      const side = this.sideOf(s.id);
      s.side = side;
      const p = [_a, _b];
      F.forEach((f, i) => {
        if (!f) return;
        if (s.far) {
          const q = (i === 0 && s.shelf) || s.from;
          if (!q) return;
          _d.set(side * q.side, q.up + (s.sway || 0), q.out).normalize();
          p[i]
            .copy(f.center)
            .applyMatrix4(f.M)
            .addScaledVector(_x.copy(_d).transformDirection(f.M), s.far * f.s);
        } else {
          const foot = f.foot(s, side);
          (s.feet ||= [new THREE.Vector3(), new THREE.Vector3()])[i].copy(foot).applyMatrix4(f.M);
          // its own space (x right, y away from you, z up; mirrored on the left) to the room, for its picture (lampshow.js)
          const M = (s.stands ||= [new THREE.Matrix4(), new THREE.Matrix4()])[i];
          if (i) M.makeTranslation(foot.x, foot.y, foot.z).scale(_x.set(side, 1, 1));
          else M.set(side, 0, 0, foot.x, 0, 0, 1, foot.y, 0, -1, 0, foot.z, 0, 0, 0, 1);
          M.premultiply(f.draw || f.M);
          p[i]
            .copy(f.stand)
            .multiplyScalar(f.rise ? f.rise(s) : (s.rise ?? 0))
            .add(foot)
            .applyMatrix4(f.M);
        }
      });
      const f = F[1] && F[0] ? null : F[1] || F[0];
      if (f) s.pos.copy(F[1] ? _b : _a);
      else s.pos.lerpVectors(_a, _b, e);
      s.scale = F[0] && F[1] ? lerp(F[0].s, F[1].s, e) : last.s;
      if (s.cone) {
        const down = (g: LampFrame) => g.aim(s, side, _x).transformDirection(g.M);
        s.cone.dir.copy(down(lead));
        if (F[0] && F[1]) s.cone.dir.lerp(_d.copy(down(F[1])), e).normalize();
        s.cone.out = lerp(s.cone.shelf[0], s.cone.table[0], e);
        s.cone.in = lerp(s.cone.shelf[1], s.cone.table[1], e);
      }
      if (s.beam) {
        // its patch of light lies across the middle, square to where it comes from
        const g = last;
        _y.copy(g.center).applyMatrix4(g.M);
        if (F[0] && F[1]) _y.lerpVectors(_x.copy(F[0].center).applyMatrix4(F[0].M), _y, e);
        _d.copy(s.pos).sub(_y).normalize();
        this.aimBeam(s, _y, _d, _b.set(0, 1, 0).transformDirection(g.M));
      }
      s.placed = true;
    }
  }

  /** The way a window's pattern falls: the room to the pattern's picture (the sun's rays are parallel). */
  aimBeam(s: Source, c: THREE.Vector3, dir: THREE.Vector3, up: THREE.Vector3) {
    const v = _x.copy(up).addScaledVector(dir, -up.dot(dir)).normalize();
    const u = _a.crossVectors(v, dir);
    const k = 1 / (BEAM * s.scale);
    const m = (s.beamM ||= new THREE.Matrix4());
    m.set(
      u.x * k,
      u.y * k,
      u.z * k,
      0.5 - u.dot(c) * k,
      v.x * k,
      v.y * k,
      v.z * k,
      0.5 - v.dot(c) * k,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      1,
    );
  }

  /** The room as the lights leave it: what's left of the day, the lamps' own glow in it, and the lamps. */
  share(lit: Source[]) {
    // by a lamp it is night outside; a candle at a window by day doesn't make it so
    let sun = 0;
    for (const s of lit) if (s.day) sun = Math.max(sun, s.dim);
    let lamp = 0;
    for (const s of lit) lamp = Math.max(lamp, s.dim);
    let day = lerp(this.store.day ** 1.6, 1, Math.min(1, lamp));
    const e = this.evening.setRGB(0, 0, 0);
    let r = 1;
    let g = 1;
    let b = 1;
    for (const s of lit) {
      if (s.day) {
        day *= lerp(1, s.night, s.dim);
        r = lerp(r, s.tint[0], s.dim);
        g = lerp(g, s.tint[1], s.dim);
        b = lerp(b, s.tint[2], s.dim);
      } else {
        day *= lerp(1, 0.012, s.dim * (1 - 0.92 * sun));
        const k = s.night * Math.sqrt(clamp(s.level, 0, 1.2)) * s.s.brightness ** 0.7;
        e.r += k * s.tint[0];
        e.g += k * s.tint[1];
        e.b += k * s.tint[2];
      }
      if (s.flash) day *= 1 + 0.7 * s.flash;
    }
    e.r += day * r;
    e.g += day * g;
    e.b += day * b;
    const R = roomLight;
    R.dome.value.set(DAY.dome[0] * e.r, DAY.dome[1] * e.g, DAY.dome[2] * e.b);
    const win = day * (1 - 0.8 * sun); // (the window itself is one of the lights then)
    R.key.value.set(DAY.key[0] * win, DAY.key[1] * win, DAY.key[2] * win);
    this.window = win;
    // on the walls: half from the room, half from the window
    e.r = 0.5 * (e.r + win);
    e.g = 0.5 * (e.g + win);
    e.b = 0.5 * (e.b + win);

    // the two that shine: the candle is 0, the room light 1 (one going out while another comes on takes the free place)
    const slots: (Source | null)[] = [null, null];
    for (const s of lit) if (s.id === 'candle') slots[0] = s;
    for (const s of lit.filter((x) => x.id !== 'candle').sort((x, y) => y.dim - x.dim)) {
      if (!slots[1]) slots[1] = s;
      else if (!slots[0] && !s.cone && !s.beam) slots[0] = s;
    }
    this.slots = slots;
    const e1 = smoothstep(0, 1, this.at);
    let moved = false;
    slots.forEach((s, i) => {
      const C = R.flameC.value[i];
      const foot = R.feet.value[i];
      if (!s?.placed) {
        C.set(0, 0, 0);
        foot.set(0, 0, 0, 0);
        return;
      }
      if (s.shade && s.sole && s.feet) {
        s.shade(R.rims.value[i], R.reach.value[i]);
        R.soles.value[i].fromArray(s.sole);
        R.there.value.setComponent(i, s.there);
        foot.set(s.feet[0].x, s.feet[0].y, s.feet[0].z, this.at < 0.5 ? s.scale : 0);
      } else foot.set(0, 0, 0, 0);
      const P = R.flameP.value[i];
      const size = s.size * s.scale * (s.far || 1);
      if (_a.set(P.x, P.y, P.z).distanceToSquared(s.pos) > (s.far ? 40 : 0.004)) moved = true;
      if (moved || Math.abs(P.w - size) > 0.01) P.set(s.pos.x, s.pos.y, s.pos.z, size);
      const k = s.power * lerp(s.shelfK, 1, e1) * (s.scale * (s.far || 1)) ** 2;
      C.set(s.color.r * k, s.color.g * k, s.color.b * k);
    });
    // (the ground's light is worked out for the levels there are, and for the lamps that burn)
    const now = [R.dome.value.y, R.key.value.y, R.flameC.value[0].x > 0 ? 1 : 0, R.flameC.value[1].x > 0 ? 1 : 0];
    const laid = this.laid;
    if (!laid || now.some((v, i) => Math.abs(v - laid[i]) > 0.0015)) {
      this.laid = now;
      moved = true;
    }
    if (moved && this.app.stage) this.app.stage.stale = true;
    const one = slots[1];
    if (one?.cone) {
      R.shadeDir.value.copy(one.cone.dir);
      R.shadeCone.value.set(one.cone.out, one.cone.in);
    } else R.shadeCone.value.set(-3, -2);
    R.beamOn.value = one?.beam ? 1 : 0;
    if (one?.beam && one.beamM) R.beamM.value.copy(one.beamM);

    // what the lamps light up round them, for whatever mirrors it (room.js)
    const glow = roomUniforms.roomGlow.value.set(0, 0, 0);
    slots.forEach((s, i) => {
      if (s?.placed && !s.beam) glow.addScaledVector(R.flameC.value[i], 1 / 3000);
    });
  }
}
