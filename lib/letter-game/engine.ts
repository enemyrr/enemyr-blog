import { collectLetters, type Letter } from './letters';

export type Phase = 'aim' | 'firing' | 'shifting' | 'over' | 'won' | 'rewind';

export type Hud = {
  phase: Phase;
  score: number;
  balls: number;
  left: number;
  total: number;
  fast: boolean;
  paused: boolean;
};

type Ball = { x: number; y: number; vx: number; vy: number; launchAt: number; state: 'wait' | 'fly' | 'done' };
type OrbKind = 'plus' | 'row' | 'col';
type Orb = { x: number; y: number; kind: OrbKind; used: boolean; inside: Set<Ball>; age: number };
type Particle = { x: number; y: number; vx: number; vy: number; age: number; color: string };
type Flash = { kind: 'row' | 'col'; at: number; age: number };

const STEP = 1 / 240;
const SPEED = 720;
const BALL_R = 3.5;
const ORB_R = 7;
const FIRE_GAP = 0.06;
const FAST_AFTER = 6;
// Seconds to ease from normal to double speed
const FAST_RAMP = 1.5;
const ORB_FADE = 0.35;
const SHIFT_TIME = 0.22;
const START_BALLS = 5;
const REWIND_TIME = 0.4;
const REWIND_STAGGER = 0.15;

const MISSES = [
  'damn, that was a really bad shot',
  'not even close',
  'the letters are safe… for now',
  "that one's going in the blooper reel",
  'were you aiming at the ceiling?'
];
const MISS_IN = 0.2;
const MISS_HOLD = 1.6;
const MISS_OUT = 0.3;

const easeOut = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;

export function createGame(
  canvas: HTMLCanvasElement,
  column: HTMLElement,
  onHud: (hud: Hud) => void
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context is unavailable');

  const root = getComputedStyle(document.documentElement);
  const fg = root.getPropertyValue('--foreground').trim() || '#111';
  const accent = root.getPropertyValue('--accent-color').trim() || '#f9b62d';
  const muted = root.getPropertyValue('--muted-foreground').trim() || '#888';
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const width = document.documentElement.clientWidth;
  const height = window.innerHeight;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(window.innerWidth * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // Underlines get their own layer so glyph ink can be cut out of them
  const lineLayer = document.createElement('canvas');
  lineLayer.width = canvas.width;
  lineLayer.height = canvas.height;
  const lineCtx = lineLayer.getContext('2d');
  if (!lineCtx) throw new Error('Canvas 2D context is unavailable');
  lineCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const launchY = height - 32;
  const dangerY = launchY - 20;
  const lineH = parseFloat(getComputedStyle(column).lineHeight) || 24;
  // Leave room for at least eight turns before the danger line
  const letters: Letter[] = collectLetters(column, ctx, dangerY - lineH * 8);
  const total = letters.length;
  const bounds = letters.reduce(
    (b, l) => ({ left: Math.min(b.left, l.left), right: Math.max(b.right, l.right), bottom: Math.max(b.bottom, l.bottom) }),
    { left: width, right: 0, bottom: 0 }
  );

  const orbs: Orb[] = [];
  const particles: Particle[] = [];
  const flashes: Flash[] = [];
  let balls: Ball[] = [];
  let phase: Phase = 'aim';
  let paused = false;
  let score = 0;
  let ballCount = START_BALLS;
  let bonus = 0;
  let launchX = width / 2;
  let nextX: number | null = null;
  let turnTime = 0;
  let shift = 0;
  let shiftFrom = 0;
  let shiftAge = 0;
  let aim: { x: number; y: number } | null = null;
  let aiming = false;
  let alive = total;
  let lastHud = '';
  let raf = 0;
  let last = performance.now();
  let acc = 0;
  let turnHits = 0;
  let miss: { text: string; age: number } | null = null;
  let lastMiss = -1;
  const missFont = `500 13px ${getComputedStyle(column).fontFamily}`;
  let rewind: { age: number; from: number; alpha: number[]; done: () => void } | null = null;
  const rewindTotal = calm ? 0.15 : REWIND_TIME + REWIND_STAGGER;
  const topMin = Math.min(...letters.map((l) => l.top));
  const topSpan = Math.max(1, Math.max(...letters.map((l) => l.top)) - topMin);

  const hud = (): Hud => ({ phase, score, balls: ballCount, left: alive, total, fast: turnTime > FAST_AFTER, paused });

  function emitHud() {
    const next = hud();
    const key = JSON.stringify(next);
    if (key !== lastHud) {
      lastHud = key;
      onHud(next);
    }
  }

  function aimDir() {
    if (!aim) return null;
    let dx = aim.x - launchX;
    let dy = aim.y - launchY;
    if (dy > -8) return null;
    const len = Math.hypot(dx, dy);
    dx /= len;
    dy /= len;
    // Keep shots away from flat angles
    const min = Math.sin((8 * Math.PI) / 180);
    if (-dy < min) {
      dy = -min;
      dx = Math.sign(dx) * Math.sqrt(1 - min * min);
    }
    return { dx, dy };
  }

  function hit(l: Letter) {
    if (l.hp <= 0) return;
    l.hp -= 1;
    l.hitAge = 0;
    score += 1;
    turnHits += 1;
    if (l.hp > 0) return;
    alive -= 1;
    score += 10 * l.maxHp;
    if (!calm) {
      for (let i = 0; i < 6; i++) {
        const a = Math.random() * Math.PI * 2;
        const v = 40 + Math.random() * 90;
        particles.push({
          x: (l.left + l.right) / 2,
          y: (l.top + l.bottom) / 2 + shift,
          vx: Math.cos(a) * v,
          vy: Math.sin(a) * v - 40,
          age: 0,
          color: l.color
        });
      }
    }
    if (alive === 0) phase = 'won';
  }

  function laser(orb: Orb) {
    const y = orb.y;
    for (const l of letters) {
      if (l.hp <= 0) continue;
      const inRow = orb.kind === 'row' && l.top - 3 <= y && l.bottom + 3 >= y;
      const inCol = orb.kind === 'col' && l.left - 2 <= orb.x && l.right + 2 >= orb.x;
      if (inRow || inCol) hit(l);
    }
    flashes.push({ kind: orb.kind === 'row' ? 'row' : 'col', at: orb.kind === 'row' ? y + shift : orb.x, age: 0 });
    orb.used = true;
  }

  // Moves one ball by a small sub-step and resolves collisions in world space
  function moveBall(b: Ball, dt: number) {
    const px = b.x;
    const py = b.y;
    b.x += b.vx * dt;
    b.y += b.vy * dt;

    if (b.x < BALL_R) {
      b.x = BALL_R;
      b.vx = Math.abs(b.vx);
    } else if (b.x > width - BALL_R) {
      b.x = width - BALL_R;
      b.vx = -Math.abs(b.vx);
    }
    if (b.y < BALL_R) {
      b.y = BALL_R;
      b.vy = Math.abs(b.vy);
    }
    if (b.y >= launchY && b.vy > 0) {
      b.y = launchY;
      b.state = 'done';
      if (nextX === null) nextX = Math.min(width - 12, Math.max(12, b.x));
      return;
    }

    const wy = b.y - shift;
    let nx = 0;
    let ny = 0;
    let touched = false;
    for (const l of letters) {
      if (l.hp <= 0) continue;
      const cx = Math.max(l.left, Math.min(b.x, l.right));
      const cy = Math.max(l.top, Math.min(wy, l.bottom));
      const dx = b.x - cx;
      const dy = wy - cy;
      if (dx * dx + dy * dy > BALL_R * BALL_R) continue;
      touched = true;
      hit(l);
      if (dx === 0 && dy === 0) {
        // Centre inside the box: push out along the shallowest axis
        const ox = Math.min(b.x - l.left, l.right - b.x);
        const oy = Math.min(wy - l.top, l.bottom - wy);
        if (ox < oy) nx += b.x - (l.left + l.right) / 2;
        else ny += wy - (l.top + l.bottom) / 2;
      } else {
        nx += dx;
        ny += dy;
      }
    }
    if (touched) {
      b.x = px;
      b.y = py;
      if (Math.abs(nx) > Math.abs(ny) * 0.5 && nx * b.vx < 0) b.vx = -b.vx;
      if (Math.abs(ny) > Math.abs(nx) * 0.5 && ny * b.vy < 0) b.vy = -b.vy;
      if (nx === 0 && ny === 0) b.vy = -b.vy;
    }

    for (const o of orbs) {
      if (o.used && o.kind === 'plus') continue;
      const inside = Math.hypot(b.x - o.x, wy - o.y) < ORB_R + BALL_R;
      if (inside && !o.inside.has(b)) {
        o.inside.add(b);
        if (o.kind === 'plus') {
          o.used = true;
          bonus += 1;
        } else laser(o);
      } else if (!inside) o.inside.delete(b);
    }
  }

  function fire() {
    const dir = aimDir();
    if (phase !== 'aim' || !dir) return;
    balls = Array.from({ length: ballCount }, (_, i) => ({
      x: launchX,
      y: launchY,
      vx: dir.dx * SPEED,
      vy: dir.dy * SPEED,
      launchAt: i * FIRE_GAP,
      state: 'wait' as const
    }));
    turnTime = 0;
    turnHits = 0;
    nextX = null;
    phase = 'firing';
  }

  // First turn starts clean; orbs arrive after each shift
  function spawnOrbs() {
    const kinds: OrbKind[] = ['plus'];
    if (Math.random() < 0.5) kinds.push('plus');
    if (Math.random() < 0.2) kinds.push(Math.random() < 0.5 ? 'row' : 'col');
    for (const kind of kinds) {
      for (let tries = 0; tries < 40; tries++) {
        const x = bounds.left + ORB_R + Math.random() * Math.max(1, bounds.right - bounds.left - ORB_R * 2);
        const sy = 48 + Math.random() * Math.max(1, Math.min(bounds.bottom + shift, dangerY - lineH * 3) - 48);
        const y = sy - shift;
        const pad = ORB_R + 6;
        const blocked =
          letters.some((l) => l.hp > 0 && x > l.left - pad && x < l.right + pad && y > l.top - pad && y < l.bottom + pad) ||
          orbs.some((o) => Math.hypot(o.x - x, o.y - y) < ORB_R * 4);
        if (blocked) continue;
        // Starts after the shift settles
        orbs.push({ x, y, kind, used: false, inside: new Set(), age: -SHIFT_TIME });
        break;
      }
    }
  }

  function endTurn() {
    if (turnHits === 0) {
      // Never the same line twice in a row
      let index = Math.floor(Math.random() * (MISSES.length - 1));
      if (index >= lastMiss) index += 1;
      lastMiss = index;
      miss = { text: MISSES[index], age: 0 };
    }
    launchX = nextX ?? launchX;
    ballCount += bonus;
    bonus = 0;
    turnTime = 0;
    for (let i = orbs.length - 1; i >= 0; i--) if (orbs[i].used) orbs.splice(i, 1);
    shiftFrom = shift;
    shiftAge = 0;
    phase = 'shifting';
  }

  function finishShift() {
    shift = shiftFrom + lineH;
    for (let i = orbs.length - 1; i >= 0; i--) if (orbs[i].y + shift + ORB_R > dangerY) orbs.splice(i, 1);
    const lowest = letters.reduce((m, l) => (l.hp > 0 ? Math.max(m, l.bottom) : m), 0);
    if (lowest + shift > dangerY) {
      phase = 'over';
      return;
    }
    spawnOrbs();
    phase = 'aim';
  }

  function update(dt: number) {
    for (const l of letters) l.hitAge += dt;
    for (const o of orbs) o.age += dt;
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.age += dt;
      p.vy += 300 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.age > 0.6) particles.splice(i, 1);
    }
    if (miss) {
      miss.age += dt;
      if (miss.age > MISS_IN + MISS_HOLD + MISS_OUT) miss = null;
    }
    for (let i = flashes.length - 1; i >= 0; i--) {
      flashes[i].age += dt;
      if (flashes[i].age > 0.18) flashes.splice(i, 1);
    }

    if (rewind) {
      rewind.age += dt;
      if (rewind.age >= rewindTotal) {
        rewind.done();
        rewind.done = () => {};
      }
      return;
    }

    if (phase === 'shifting') {
      shiftAge += dt;
      const t = Math.min(1, shiftAge / SHIFT_TIME);
      shift = shiftFrom + lineH * (1 - (1 - t) ** 3);
      if (t >= 1) finishShift();
      return;
    }
    if (phase !== 'firing') return;

    turnTime += dt;
    const ramp = Math.min(1, Math.max(0, (turnTime - FAST_AFTER) / FAST_RAMP));
    const speedUp = 1 + ramp * ramp;
    for (const b of balls) {
      if (b.state === 'wait' && turnTime >= b.launchAt) b.state = 'fly';
      if (b.state !== 'fly') continue;
      const dist = SPEED * speedUp * dt;
      const steps = Math.ceil(dist / 1.5);
      for (let s = 0; s < steps && b.state === 'fly'; s++) moveBall(b, (dt * speedUp) / steps);
      if (phase !== 'firing') return;
    }
    if (balls.every((b) => b.state === 'done')) endTurn();
  }

  function drawAim() {
    const dir = aimDir();
    if (phase !== 'aim' || !dir) return;
    // March the ray until it meets a wall or a letter
    let x = launchX;
    let y = launchY;
    let len = 0;
    ctx!.fillStyle = muted;
    while (len < 900) {
      x += dir.dx * 4;
      y += dir.dy * 4;
      len += 4;
      if (x < 0 || x > width || y < 0) break;
      const wy = y - shift;
      if (letters.some((l) => l.hp > 0 && x >= l.left && x <= l.right && wy >= l.top && wy <= l.bottom)) break;
      if (len % 12 === 0) {
        ctx!.beginPath();
        ctx!.arc(x, y, 1.5, 0, Math.PI * 2);
        ctx!.fill();
      }
    }
  }

  function draw() {
    const c = ctx!;
    c.clearRect(0, 0, canvas.width, canvas.height);

    c.textBaseline = 'alphabetic';
    c.textAlign = 'left';
    const lc = lineCtx!;
    lc.clearRect(0, 0, lineLayer.width, lineLayer.height);
    const lines = new Map<string, Path2D>();
    const drawn: { l: Letter; dy: number; scale: number }[] = [];

    letters.forEach((l, i) => {
      let dy = shift;
      let alpha = l.hp <= 0 ? 0 : l.maxHp > 1 ? 0.35 + (0.65 * l.hp) / l.maxHp : 1;
      let scale = 1;
      if (rewind) {
        // Letters ease home top to bottom; broken ones grow back in place
        const t = calm ? rewind.age / rewindTotal : (rewind.age - ((l.top - topMin) / topSpan) * REWIND_STAGGER) / REWIND_TIME;
        const p = easeOut(t);
        dy = calm ? 0 : rewind.from * (1 - p);
        alpha = rewind.alpha[i] + (1 - rewind.alpha[i]) * p;
        if (l.hp <= 0 && !calm) scale = p;
      } else if (l.hitAge < 0.08) dy -= 1;
      if (alpha <= 0 || scale <= 0) return;

      c.globalAlpha = alpha;
      c.font = l.font;
      c.fillStyle = l.color;
      if (scale === 1) c.fillText(l.char, l.x, l.baseline + dy);
      else {
        const cx = (l.left + l.right) / 2;
        const cy = (l.top + l.bottom) / 2 + dy;
        c.save();
        c.translate(cx, cy);
        c.scale(scale, scale);
        c.fillText(l.char, l.x - cx, l.baseline + dy - cy);
        c.restore();
      }

      const u = l.underline;
      if (!u) return;
      const key = `${u.color}|${alpha}`;
      const path = lines.get(key) ?? new Path2D();
      lines.set(key, path);
      const mid = (u.left + u.right) / 2;
      const w = (u.right - u.left) * scale;
      // Browsers snap the line to device pixels
      const y = Math.round((l.baseline + dy + u.offset) * dpr) / dpr;
      path.rect(mid - w / 2, y, w, u.thickness * scale);
      drawn.push({ l, dy, scale });
    });

    // One fill per style keeps neighbouring segments seamless
    for (const [key, path] of lines) {
      const [color, alpha] = key.split('|');
      lc.globalAlpha = Number(alpha);
      lc.fillStyle = color;
      lc.fill(path);
    }
    // Skip ink like the browser does around descenders
    lc.globalAlpha = 1;
    lc.globalCompositeOperation = 'destination-out';
    lc.lineWidth = 2.5;
    lc.textBaseline = 'alphabetic';
    for (const { l, dy, scale } of drawn) {
      if (scale !== 1) continue;
      lc.font = l.font;
      lc.strokeText(l.char, l.x, l.baseline + dy);
    }
    lc.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    c.drawImage(lineLayer, 0, 0, lineLayer.width / dpr, lineLayer.height / dpr);

    if (rewind) {
      const fade = 1 - rewind.age / rewindTotal;
      for (const p of particles) {
        c.globalAlpha = Math.max(0, Math.min(fade, 1 - p.age / 0.6));
        c.fillStyle = p.color;
        c.fillRect(p.x - 1.5, p.y - 1.5, 3, 3);
      }
      c.globalAlpha = 1;
      return;
    }

    for (const f of flashes) {
      c.globalAlpha = 1 - f.age / 0.18;
      c.fillStyle = accent;
      if (f.kind === 'row') c.fillRect(0, f.at - 1, width, 2);
      else c.fillRect(f.at - 1, 0, 2, launchY);
    }
    c.globalAlpha = 1;

    for (const o of orbs) {
      if (o.used && o.kind === 'plus') continue;
      const y = o.y + shift;
      c.strokeStyle = o.kind === 'plus' ? accent : fg;
      const fade = calm ? 1 : Math.min(1, Math.max(0, o.age / ORB_FADE));
      c.globalAlpha = (o.used ? 0.4 : 1) * fade;
      c.lineWidth = 1.5;
      c.beginPath();
      c.arc(o.x, y, ORB_R, 0, Math.PI * 2);
      c.stroke();
      c.beginPath();
      if (o.kind !== 'col') c.moveTo(o.x - 3.5, y), c.lineTo(o.x + 3.5, y);
      if (o.kind !== 'row') c.moveTo(o.x, y - 3.5), c.lineTo(o.x, y + 3.5);
      c.stroke();
    }
    c.globalAlpha = 1;

    for (const p of particles) {
      c.globalAlpha = Math.max(0, 1 - p.age / 0.6);
      c.fillStyle = p.color;
      c.fillRect(p.x - 1.5, p.y - 1.5, 3, 3);
    }
    c.globalAlpha = 1;

    c.fillStyle = fg;
    for (const b of balls) {
      if (b.state !== 'fly') continue;
      c.beginPath();
      c.arc(b.x, b.y, BALL_R, 0, Math.PI * 2);
      c.fill();
    }

    // Danger line and launcher
    c.strokeStyle = muted;
    c.globalAlpha = 0.25;
    c.setLineDash([2, 4]);
    c.beginPath();
    c.moveTo(0, dangerY);
    c.lineTo(width, dangerY);
    c.stroke();
    c.setLineDash([]);
    c.globalAlpha = 1;

    if (miss) {
      const { age } = miss;
      c.globalAlpha = calm
        ? age < MISS_IN + MISS_HOLD ? 1 : 0
        : Math.min(1, age / MISS_IN, (MISS_IN + MISS_HOLD + MISS_OUT - age) / MISS_OUT);
      c.font = missFont;
      c.fillStyle = muted;
      c.textAlign = 'center';
      c.fillText(miss.text, Math.min(width - 140, Math.max(140, launchX)), dangerY - 18);
      c.textAlign = 'left';
      c.globalAlpha = 1;
    }

    drawAim();
    if (phase === 'aim' || phase === 'shifting') {
      c.fillStyle = fg;
      c.beginPath();
      c.arc(launchX, launchY, BALL_R, 0, Math.PI * 2);
      c.fill();
      c.font = '500 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      c.fillStyle = muted;
      c.fillText(`×${ballCount}`, launchX + 9, launchY + 4);
    }
  }

  function frame(now: number) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!paused) {
      acc += dt;
      while (acc >= STEP) {
        update(STEP);
        acc -= STEP;
      }
    }
    draw();
    emitHud();
    raf = requestAnimationFrame(frame);
  }

  function pointer(e: PointerEvent) {
    aim = { x: e.clientX, y: e.clientY };
  }
  function down(e: PointerEvent) {
    if (paused || phase !== 'aim') return;
    aiming = true;
    canvas.setPointerCapture(e.pointerId);
    pointer(e);
  }
  function up(e: PointerEvent) {
    if (!aiming) return;
    aiming = false;
    pointer(e);
    if (!paused) fire();
  }

  canvas.addEventListener('pointermove', pointer);
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointerup', up);
  draw();
  emitHud();
  raf = requestAnimationFrame(frame);

  return {
    // Eases every letter back to where the page has it, then calls `done`
    rewind(done: () => void) {
      if (rewind) return;
      rewind = {
        age: 0,
        from: shift,
        alpha: letters.map((l) => (l.hp <= 0 ? 0 : l.maxHp > 1 ? 0.35 + (0.65 * l.hp) / l.maxHp : 1)),
        done
      };
      paused = false;
      aiming = false;
      phase = 'rewind';
      last = performance.now();
    },
    togglePause() {
      if (rewind) return;
      paused = !paused;
      last = performance.now();
      emitHud();
    },
    destroy() {
      cancelAnimationFrame(raf);
      canvas.removeEventListener('pointermove', pointer);
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointerup', up);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };
}

export type Game = ReturnType<typeof createGame>;
