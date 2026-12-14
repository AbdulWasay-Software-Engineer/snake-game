/* ============================================================
   NEON SNAKE — frontend
   The browser only renders + sends input.
   Every rule of the game (movement, collision, food, score)
   runs in the C++ engine behind /api/sync.
   ============================================================ */

(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);

  const cv = $('#cv');
  const ctx = cv.getContext('2d');

  const el = {
    overlay: $('#overlay'),
    badge: $('#ovBadge'),
    title: $('#ovTitle'),
    text: $('#ovText'),
    ovStats: $('#ovStats'),
    ovScore: $('#ovScore'),
    ovBest: $('#ovBest'),
    ovLen: $('#ovLen'),
    play: $('#btnPlay'),
    playLabel: $('#btnPlayLabel'),
    score: $('#statScore'),
    best: $('#statBest'),
    len: $('#statLen'),
    speed: $('#statSpeed'),
    connDot: $('#connDot'),
    connText: $('#connText'),
    pauseIcon: $('#pauseIcon'),
    soundIcon: $('#soundIcon'),
    wrap: $('#chkWrap'),
    pad: $('#pad'),
    diff: $('#diffPills'),
  };

  /* ---------------- state ---------------- */
  let S = null;                 // latest snapshot from C++
  let lastSyncAt = 0;           // performance.now() when S arrived
  let phase = 'idle';           // idle | playing | paused | dead | won | error
  let particles = [];
  let shake = 0;
  let soundOn = true;
  let reqSeq = 0;
  let appliedSeq = 0;
  let cell = 20;

  const settings = {
    speed: Number(localStorage.getItem('ns_speed') || 130),
    wrap: localStorage.getItem('ns_wrap') === '1',
  };
  soundOn = localStorage.getItem('ns_sound') !== '0';

  /* ---------------- audio ---------------- */
  let actx = null;
  function audio() {
    if (!actx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      actx = new AC();
    }
    if (actx.state === 'suspended') actx.resume();
    return actx;
  }

  function tone(f0, f1, dur, type = 'triangle', vol = 0.07) {
    if (!soundOn) return;
    const ac = audio();
    if (!ac) return;
    const t0 = ac.currentTime;
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(ac.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  const sfx = {
    eat: () => tone(680, 1180, 0.10, 'triangle', 0.06),
    die: () => { tone(320, 70, 0.45, 'sawtooth', 0.08); setTimeout(() => tone(180, 60, 0.35, 'square', 0.05), 90); },
    start: () => { tone(420, 620, 0.10, 'triangle', 0.05); setTimeout(() => tone(620, 880, 0.12, 'triangle', 0.05), 90); },
    win: () => { [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => tone(f, f * 1.5, 0.16, 'triangle', 0.06), i * 90)); },
  };

  /* ---------------- networking ---------------- */
  async function sync(dir = -1, action = '') {
    const my = ++reqSeq;
    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dir,
          action,
          speed: settings.speed,
          wrap: settings.wrap ? 1 : 0,
        }),
      });
      if (!res.ok) throw new Error('bad status');
      const j = await res.json();
      if (my < appliedSeq) return null;   // a newer response already landed
      appliedSeq = my;
      applyState(j);
      setConn(true);
      return j;
    } catch (err) {
      setConn(false);
      return null;
    }
  }

  function setConn(ok) {
    el.connDot.classList.toggle('off', !ok);
    el.connText.textContent = ok ? 'C++ engine connected' : 'C++ engine offline';
    if (!ok && phase !== 'error') {
      phase = 'error';
      showOverlay('error');
    }
  }

  function applyState(j) {
    if (j.cols) { S = j; }
    else if (S) { Object.assign(S, j); }
    lastSyncAt = performance.now();

    if (!S) return;

    // eat effects
    if (j.score > (window.__prevScore ?? -1) && window.__prevScore !== undefined) {
      burst(S.food[0], S.food[1]);
      sfx.eat();
    }
    window.__prevScore = j.score;

    // phase resolution
    let next;
    if (j.won) next = 'won';
    else if (!j.alive) next = 'dead';
    else if (j.paused) next = 'paused';
    else if (j.running && !j.started) next = 'ready';
    else if (j.running) next = 'playing';
    else next = 'idle';

    const changed = next !== phase;
    if (changed) {
      if (next === 'dead') { shake = 1; sfx.die(); }
      if (next === 'won') sfx.win();
      phase = next;
      showOverlay(next);
    }

    updateHud();
  }

  /* ---------------- overlay ---------------- */
  function showOverlay(state) {
    const o = el.overlay;
    el.ovStats.hidden = true;
    el.badge.className = 'ov-badge';

    if (state === 'playing') { o.classList.add('hidden'); return; }
    o.classList.remove('hidden');

    if (state === 'idle') {
      el.badge.textContent = 'READY';
      el.title.textContent = 'Neon Snake';
      el.text.innerHTML = 'Arrow keys ya <b>WASD</b> se snake chalao.<br>Khana khao, lamba bano — deewar aur khud se bacho.';
      el.playLabel.textContent = 'Start Game';
      el.play.style.display = '';
    } else if (state === 'ready') {
      el.badge.textContent = 'GO';
      el.title.textContent = 'Shuru karein?';
      el.text.innerHTML = 'Koi bhi <b>arrow</b> ya <b>WASD</b> dabao —<br>snake usi direction mein chalna shuru karega.';
      el.playLabel.textContent = 'Go Right';
      el.play.style.display = '';
    } else if (state === 'paused') {
      el.badge.textContent = 'PAUSED';
      el.title.textContent = 'Ruk gaya';
      el.text.innerHTML = 'Saans le lo. <b>Space</b> ya niche wala button dabao.';
      el.playLabel.textContent = 'Resume';
      el.play.style.display = '';
    } else if (state === 'dead') {
      el.badge.className = 'ov-badge danger';
      el.badge.textContent = 'GAME OVER';
      el.title.textContent = 'Khatam!';
      el.text.innerHTML = 'Score dekho aur dobara try karo.';
      el.ovStats.hidden = false;
      el.playLabel.textContent = 'Play Again';
      el.play.style.display = '';
    } else if (state === 'won') {
      el.badge.className = 'ov-badge gold';
      el.badge.textContent = 'PERFECT';
      el.title.textContent = 'Board clear!';
      el.text.innerHTML = 'Poora board bhar diya. Legend.';
      el.ovStats.hidden = false;
      el.playLabel.textContent = 'Play Again';
      el.play.style.display = '';
    } else if (state === 'error') {
      el.badge.className = 'ov-badge danger';
      el.badge.textContent = 'OFFLINE';
      el.title.textContent = 'Engine se link toot gaya';
      el.text.innerHTML = 'Terminal mein <b>snake_server.exe</b> chalu hai?<br>Phir page refresh karo.';
      el.playLabel.textContent = 'Retry';
      el.play.style.display = '';
    }
  }

  function updateHud() {
    if (!S) return;
    el.score.textContent = S.score;
    el.best.textContent = S.best;
    el.len.textContent = S.len;
    const mult = 130 / S.tickMs;
    el.speed.innerHTML = mult.toFixed(1) + '<em>x</em>';
    el.ovScore.textContent = S.score;
    el.ovBest.textContent = S.best;
    el.ovLen.textContent = S.len;
    el.pauseIcon.textContent = S.paused ? '▶' : '⏸';
    el.soundIcon.textContent = soundOn ? '🔊' : '🔇';
  }

  /* ---------------- actions ---------------- */
  function startGame() {
    sfx.start();
    window.__prevScore = 0;
    particles = [];
    shake = 0;
    sync(-1, 'new');
  }

  function restart() {
    sfx.start();
    window.__prevScore = 0;
    particles = [];
    shake = 0;
    sync(-1, 'restart');
  }

  function togglePause() {
    if (!S) return;
    if (!S.running || !S.alive) return;
    sync(-1, S.paused ? 'resume' : 'pause');
  }

  function sendDir(d) {
    if (!S || !S.running || !S.alive || S.paused) return;
    sync(d, '');
  }

  /* ---------------- input ---------------- */
  const KEYMAP = {
    arrowup: 0, w: 0, arrowright: 1, d: 1,
    arrowdown: 2, s: 2, arrowleft: 3, a: 3,
  };

  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (k.startsWith('arrow') || k === ' ') e.preventDefault();

    if (k in KEYMAP) {
      if (phase === 'idle') startGame();
      sendDir(KEYMAP[k]);
      return;
    }
    if (k === ' ') {
      if (phase === 'idle') startGame();
      else if (phase === 'dead' || phase === 'won') restart();
      else togglePause();
      return;
    }
    if (k === 'r') { restart(); return; }
    if (k === 'enter') {
      if (phase === 'idle' || phase === 'error') startGame();
      else if (phase === 'dead' || phase === 'won') restart();
      else if (phase === 'paused') togglePause();
    }
  }, { passive: false });

  el.play.addEventListener('click', () => {
    if (phase === 'ready') sendDir(1);
    else if (phase === 'paused') togglePause();
    else if (phase === 'dead' || phase === 'won' || phase === 'error') restart();
    else startGame();
  });

  $('#btnPause').addEventListener('click', () => {
    if (phase === 'idle') startGame();
    else togglePause();
  });

  $('#btnSound').addEventListener('click', () => {
    soundOn = !soundOn;
    localStorage.setItem('ns_sound', soundOn ? '1' : '0');
    el.soundIcon.textContent = soundOn ? '🔊' : '🔇';
    if (soundOn) sfx.start();
  });

  el.diff.addEventListener('click', (e) => {
    const b = e.target.closest('.pill');
    if (!b) return;
    [...el.diff.children].forEach((x) => x.classList.toggle('active', x === b));
    settings.speed = Number(b.dataset.speed);
    localStorage.setItem('ns_speed', settings.speed);
  });

  el.wrap.addEventListener('change', () => {
    settings.wrap = el.wrap.checked;
    localStorage.setItem('ns_wrap', settings.wrap ? '1' : '0');
  });

  // on-screen pad
  el.pad.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('.pad-btn');
    if (!b) return;
    e.preventDefault();
    if (phase === 'idle') startGame();
    sendDir(Number(b.dataset.dir));
  });

  // swipe
  let touchStart = null;
  cv.addEventListener('touchstart', (e) => {
    const t = e.changedTouches[0];
    touchStart = { x: t.clientX, y: t.clientY };
  }, { passive: true });

  cv.addEventListener('touchend', (e) => {
    if (!touchStart) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - touchStart.x;
    const dy = t.clientY - touchStart.y;
    touchStart = null;
    if (Math.hypot(dx, dy) < 24) return;
    if (phase === 'idle') startGame();
    if (Math.abs(dx) > Math.abs(dy)) sendDir(dx > 0 ? 1 : 3);
    else sendDir(dy > 0 ? 2 : 0);
  }, { passive: true });

  /* ---------------- particles ---------------- */
  function burst(gx, gy) {
    if (!S) return;
    const cx = (gx + 0.5) * cell;
    const cy = (gy + 0.5) * cell;
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 40 + Math.random() * 150;
      particles.push({
        x: cx, y: cy,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: 0.45 + Math.random() * 0.35,
        max: 0.8,
        r: 1.5 + Math.random() * 2.6,
        hue: 130 + Math.random() * 70,
      });
    }
  }

  function updateParticles(dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.94;
      p.vy *= 0.94;
    }
  }

  /* ---------------- rendering ---------------- */
  function progressNow() {
    if (!S) return 0;
    if (!S.started) return 0;
    if (!S.running || S.paused || !S.alive) return 1;
    const extra = (performance.now() - lastSyncAt) / S.tickMs;
    return Math.min(1, (S.progress || 0) + extra);
  }

  function lerp(a, b, t) { return a + (b - a) * t; }

  function segmentPoints() {
    const t = progressNow();
    const pts = [];
    const n = S.snake.length;
    for (let i = 0; i < n; i++) {
      const cur = S.snake[i];
      const prev = S.prev[i] || cur;
      let px = prev[0], py = prev[1];
      const cx = cur[0], cy = cur[1];
      // don't interpolate across a wrap jump
      const jump = Math.abs(cx - px) > 1 || Math.abs(cy - py) > 1;
      const tt = jump ? 1 : t;
      pts.push({
        x: (lerp(px, cx, tt) + 0.5) * cell,
        y: (lerp(py, cy, tt) + 0.5) * cell,
        i,
      });
    }
    return pts;
  }

  function splitRuns(pts) {
    if (!pts.length) return [];
    const runs = [];
    let cur = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (Math.hypot(b.x - a.x, b.y - a.y) > cell * 1.6) {
        runs.push(cur);
        cur = [b];
      } else cur.push(b);
    }
    runs.push(cur);
    return runs;
  }

  function drawGrid(W, H) {
    const cols = S ? S.cols : 28;
    const rows = S ? S.rows : 28;
    ctx.save();
    ctx.strokeStyle = 'rgba(120, 170, 230, 0.055)';
    ctx.lineWidth = 1;
    for (let x = 1; x < cols; x++) {
      const px = Math.round(x * cell) + 0.5;
      ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, H); ctx.stroke();
    }
    for (let y = 1; y < rows; y++) {
      const py = Math.round(y * cell) + 0.5;
      ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(W, py); ctx.stroke();
    }
    ctx.restore();
  }

  function drawFood(time) {
    if (!S) return;
    const fx = (S.food[0] + 0.5) * cell;
    const fy = (S.food[1] + 0.5) * cell;
    const pulse = 1 + Math.sin(time / 260) * 0.1;
    const r = cell * 0.31 * pulse;

    ctx.save();
    const halo = ctx.createRadialGradient(fx, fy, 0, fx, fy, cell * 1.5);
    halo.addColorStop(0, 'rgba(251, 191, 36, 0.34)');
    halo.addColorStop(0.55, 'rgba(244, 114, 182, 0.13)');
    halo.addColorStop(1, 'rgba(244, 114, 182, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(fx, fy, cell * 1.5, 0, Math.PI * 2); ctx.fill();

    const core = ctx.createRadialGradient(fx - r * 0.3, fy - r * 0.3, r * 0.15, fx, fy, r);
    core.addColorStop(0, '#fff3c4');
    core.addColorStop(0.5, '#fbbf24');
    core.addColorStop(1, '#f97316');
    ctx.fillStyle = core;
    ctx.beginPath(); ctx.arc(fx, fy, r, 0, Math.PI * 2); ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = Math.max(1, cell * 0.045);
    ctx.beginPath();
    ctx.arc(fx, fy, r + cell * 0.16, time / 900, time / 900 + Math.PI * 1.3);
    ctx.stroke();
    ctx.restore();
  }

  function drawSnake() {
    if (!S || !S.snake.length) return;
    const pts = segmentPoints();
    const runs = splitRuns(pts);

    // soft glow pass
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(74, 222, 128, 0.16)';
    ctx.lineWidth = cell * 1.05;
    for (const run of runs) {
      if (run.length < 2) {
        ctx.beginPath(); ctx.arc(run[0].x, run[0].y, cell * 0.5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(74, 222, 128, 0.16)'; ctx.fill();
        continue;
      }
      ctx.beginPath();
      ctx.moveTo(run[0].x, run[0].y);
      for (let i = 1; i < run.length; i++) ctx.lineTo(run[i].x, run[i].y);
      ctx.stroke();
    }
    ctx.restore();

    // body: draw tail -> head so the head stays on top
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const total = pts.length;

    for (const run of runs) {
      for (let i = run.length - 1; i >= 0; i--) {
        const p = run[i];
        const t = p.i / Math.max(1, total - 1);
        const hue = 152 + t * 44;
        const light = 63 - t * 20;
        const sat = 82 - t * 12;
        ctx.strokeStyle = `hsl(${hue} ${sat}% ${light}%)`;
        ctx.lineWidth = Math.max(2, cell * (0.80 - t * 0.20));

        if (i > 0) {
          const q = run[i - 1];
          ctx.beginPath(); ctx.moveTo(q.x, q.y); ctx.lineTo(p.x, p.y); ctx.stroke();
        } else {
          ctx.beginPath(); ctx.arc(p.x, p.y, ctx.lineWidth / 2, 0, Math.PI * 2);
          ctx.fillStyle = ctx.strokeStyle; ctx.fill();
        }
      }
    }

    // head
    const h = pts[0];
    const d = S.dir; // 0 up 1 right 2 down 3 left
    const dv = [[0, -1], [1, 0], [0, 1], [-1, 0]][d] || [1, 0];
    const pv = [-dv[1], dv[0]];
    const hr = cell * 0.44;

    const hg = ctx.createRadialGradient(h.x - hr * 0.3, h.y - hr * 0.35, hr * 0.2, h.x, h.y, hr * 1.15);
    hg.addColorStop(0, '#eafff3');
    hg.addColorStop(0.45, '#7ef0a8');
    hg.addColorStop(1, '#22c55e');
    ctx.fillStyle = hg;
    ctx.beginPath(); ctx.arc(h.x, h.y, hr, 0, Math.PI * 2); ctx.fill();

    // eyes
    const eyeFwd = hr * 0.34;
    const eyeSide = hr * 0.42;
    const er = Math.max(1.2, cell * 0.085);
    for (const s of [-1, 1]) {
      const ex = h.x + dv[0] * eyeFwd + pv[0] * eyeSide * s;
      const ey = h.y + dv[1] * eyeFwd + pv[1] * eyeSide * s;
      ctx.fillStyle = '#061a10';
      ctx.beginPath(); ctx.arc(ex, ey, er, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.beginPath(); ctx.arc(ex - er * 0.3, ey - er * 0.35, er * 0.36, 0, Math.PI * 2); ctx.fill();
    }

    // tongue flick on the head
    if (phase === 'playing' && Math.sin(performance.now() / 220) > 0.82) {
      const bx = h.x + dv[0] * hr * 0.95;
      const by = h.y + dv[1] * hr * 0.95;
      ctx.strokeStyle = '#fb7185';
      ctx.lineWidth = Math.max(1.2, cell * 0.07);
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + dv[0] * cell * 0.24, by + dv[1] * cell * 0.24);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawParticles() {
    if (!particles.length) return;
    ctx.save();
    for (const p of particles) {
      const a = Math.max(0, p.life / p.max);
      ctx.globalAlpha = a;
      ctx.fillStyle = `hsl(${p.hue} 90% 62%)`;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r * a + 0.6, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  /* ---------------- loop ---------------- */
  let lastFrame = performance.now();

  function frame(now) {
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = cv.clientWidth || 1;
    const H = cv.clientHeight || 1;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    if (S) cell = W / S.cols;

    ctx.save();
    if (shake > 0.01) {
      const amp = shake * shake * 9;
      ctx.translate((Math.random() - 0.5) * amp, (Math.random() - 0.5) * amp);
      shake *= 0.90;
    }

    drawGrid(W, H);
    drawFood(now);
    drawSnake();
    updateParticles(dt);
    drawParticles();

    ctx.restore();

    requestAnimationFrame(frame);
  }

  /* ---------------- polling ---------------- */
  let polling = false;
  async function pollLoop() {
    if (!polling) return;
    await sync(-1, '');
    const delay = phase === 'playing' ? 32 : 220;
    setTimeout(pollLoop, delay);
  }

  /* ---------------- boot ---------------- */
  function boot() {
    el.wrap.checked = settings.wrap;
    [...el.diff.children].forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.speed) === settings.speed);
    });
    el.soundIcon.textContent = soundOn ? '🔊' : '🔇';

    showOverlay('idle');
    requestAnimationFrame(frame);

    polling = true;
    pollLoop();
  }

  boot();
})();
