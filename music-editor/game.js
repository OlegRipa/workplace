// Song Quest: a game layer that turns writing a song into levels.
// Quests are checked against the real score, so finishing the game means
// finishing a composition (melody, bass, chords, an ending, a title, and a
// full playthrough). Resources: 🎵 notes (one per new note written),
// ⭐ XP / levels, 💎 gems (from quests) to spend on power-ups that write
// music for you (all undoable).
// Relies on: ScoreModel, Editor, previewNote.
(function () {
  'use strict';
  const M = window.ScoreModel;
  const STORE = 'music-editor-game-v1';
  const $ = id => document.getElementById(id);

  // ---------------- State ----------------
  const fresh = () => ({ xp: 0, coins: 0, gems: 0, trophies: 0, songId: null, quest: 0, best: 0, premiere: false, done: false });
  let g = load();
  function load() {
    try { const s = JSON.parse(localStorage.getItem(STORE)); if (s && typeof s.xp === 'number') return { ...fresh(), ...s }; } catch (e) {}
    return fresh();
  }
  function save() { try { localStorage.setItem(STORE, JSON.stringify(g)); } catch (e) {} }

  // Level L starts at 50·(L−1)·L/2 XP: 0, 50, 150, 300, 500, 750, …
  const levelStart = L => 25 * (L - 1) * L;
  const levelOf = xp => { let L = 1; while (xp >= levelStart(L + 1)) L++; return L; };

  // ---------------- Song checks ----------------
  const score = () => Editor.score;
  const isQuestSong = sc => !!(sc && g.songId && sc.questId === g.songId);
  const mel = (sc, m) => (sc.measures[m] ? sc.measures[m].staves[0] : []) || [];
  const bassNotes = (sc, m) => { const b = M.bassVoiceOf(sc); return b === 0 || !sc.measures[m] ? [] : sc.measures[m].staves[b]; };
  const allNotes = sc => sc.measures.reduce((n, m) => n + m.staves.reduce((k, v) => k + v.length, 0), 0);
  const tonicName = sc => { const t = M.tonicOf(sc.key); return t.step + (t.alter > 0 ? '♯' : t.alter < 0 ? '♭' : ''); };
  const isTonic = (sc, n) => { const t = M.tonicOf(sc.key); return n && n.step === t.step && n.alter === t.alter; };
  const lastOf = notes => notes.reduce((best, n) => !best || n.start > best.start || (n.start === best.start && M.midiOf(n) > M.midiOf(best)) ? n : best, null);
  const lowestLast = notes => { const l = lastOf(notes); if (!l) return null; return notes.filter(n => n.start === l.start).reduce((a, b) => M.midiOf(a) < M.midiOf(b) ? a : b); };
  function beatsCovered(notes) {           // how many quarter beats are sounding
    let beats = 0;
    for (let b = 0; b < 4; b++) if (notes.some(n => n.start <= b * 16 && n.start + M.ticks(n) > b * 16)) beats++;
    return beats;
  }
  function chordCount(sc) {
    let c = 0;
    sc.measures.forEach(m => m.staves.forEach(notes => {
      const groups = {};
      notes.forEach(n => { const k = n.start + '|' + n.dur + '|' + n.dots; groups[k] = (groups[k] || 0) + 1; });
      c += Object.values(groups).filter(v => v >= 2).length;
    }));
    return c;
  }
  const barsWith = (sc, from, to, fn) => { let k = 0; for (let m = from; m <= to; m++) if (fn(m)) k++; return k; };

  // ---------------- Worlds & quests ----------------
  const WORLDS = [
    { name: 'Spawn Island', icon: '🏝️', color: '#3ecf8e' },
    { name: 'Melody Meadows', icon: '🌼', color: '#ffb454' },
    { name: 'Bass Caves', icon: '🪨', color: '#8b8cff' },
    { name: 'Echo Bridge', icon: '🌉', color: '#58a6ff' },
    { name: 'Chord Castle', icon: '🏰', color: '#c792ea' },
    { name: 'Grand Finale', icon: '🎆', color: '#ff7b72' },
  ];
  const QUESTS = [
    { id: 'first', w: 0, icon: '🎵', title: 'First notes', gems: 1, xp: 30,
      desc: () => 'Write 4 notes in the Melody.',
      tip: 'Tap bar 1, then press 🎹 and tap keys — or use ＋note.',
      check: sc => [Math.min(4, sc.measures.reduce((n, m, i) => n + mel(sc, i).length, 0)), 4] },
    { id: 'fullbar', w: 0, icon: '🧱', title: 'Fill bar 1', gems: 2, xp: 40,
      desc: () => 'Make the melody in bar 1 sound on all 4 beats.',
      tip: 'Longer notes (half, whole) fill beats fast.',
      check: sc => [beatsCovered(mel(sc, 0)), 4] },
    { id: 'phrase', w: 1, icon: '🌱', title: 'A 4-bar phrase', gems: 2, xp: 60,
      desc: () => 'Put at least 2 melody notes in each of bars 1–4.',
      tip: '‹prev / next› jump between bars. Echo 🔁 can copy a bar.', power: 'echo',
      check: sc => [barsWith(sc, 0, 3, m => mel(sc, m).length >= 2), 4] },
    { id: 'home', w: 1, icon: '🏠', title: 'Come home', gems: 2, xp: 50,
      desc: sc => `End bar 4's melody on the home note ${tonicName(sc)}.`,
      tip: 'Drag the last note of bar 4 up or down until the badge says ' + 'the home note.',
      check: sc => [isTonic(sc, lastOf(mel(sc, 3))) ? 1 : 0, 1] },
    { id: 'roots', w: 2, icon: '🎸', title: 'Deep roots', gems: 2, xp: 60,
      desc: () => 'Give each of bars 1–4 a bass note.',
      tip: 'Switch to the Bass tab — or let Bass Buddy 🎸 write it.', power: 'bass',
      check: sc => [barsWith(sc, 0, 3, m => bassNotes(sc, m).length > 0), 4] },
    { id: 'answer', w: 3, icon: '🌉', title: 'The answer', gems: 3, xp: 80,
      desc: () => 'Write the second half: 2+ melody notes in each of bars 5–8.',
      tip: 'Great songs repeat with a twist: Echo 🔁 a bar, then change a note or two.', power: 'echo',
      check: sc => [barsWith(sc, 4, 7, m => mel(sc, m).length >= 2), 4] },
    { id: 'bassend', w: 3, icon: '🪨', title: 'Bass to the end', gems: 2, xp: 60,
      desc: () => 'Bass notes in each of bars 5–8.',
      tip: 'Bass Buddy 🎸 listens to your melody and picks fitting notes.', power: 'bass',
      check: sc => [barsWith(sc, 4, 7, m => bassNotes(sc, m).length > 0), 4] },
    { id: 'chords', w: 4, icon: '🏰', title: 'Harmony', gems: 3, xp: 80,
      desc: () => 'Make 4 chords (2+ notes starting together in one voice).',
      tip: '＋chord adds a third above. Harmonizer 🎹 does a whole bar.', power: 'harm',
      check: sc => [Math.min(4, chordCount(sc)), 4] },
    { id: 'ending', w: 5, icon: '🏁', title: 'The ending', gems: 3, xp: 80,
      desc: sc => `In bar 8, end the melody and the bass on ${tonicName(sc)}.`,
      tip: 'Ending on the home note makes a song feel finished.',
      check: sc => [(isTonic(sc, lastOf(mel(sc, 7))) ? 1 : 0) + (isTonic(sc, lowestLast(bassNotes(sc, 7))) ? 1 : 0), 2] },
    { id: 'name', w: 5, icon: '✏️', title: 'Name your song', gems: 1, xp: 30,
      desc: () => 'Give your song a title.',
      tip: 'Type it in the box below.',
      check: sc => [sc.title && sc.title.trim() && sc.title.trim() !== 'My Song' ? 1 : 0, 1] },
    { id: 'premiere', w: 5, icon: '🏆', title: 'The Premiere', gems: 5, xp: 200,
      desc: () => 'Play your song from the start to the end without stopping.',
      tip: 'Press ▶ Play and listen to the whole thing. You made this!',
      check: () => [g.premiere ? 1 : 0, 1] },
  ];

  const POWERUPS = {
    bass: { icon: '🎸', name: 'Bass Buddy', cost: 2, desc: 'Writes a bass line under a bar that fits its melody.',
      run: (sc, m) => M.bassBuddy(sc, m) },
    harm: { icon: '🎹', name: 'Harmonizer', cost: 2, desc: 'Turns the melody notes of a bar into chords.',
      run: (sc, m) => M.harmonizeBar(sc, m, 0) },
    echo: { icon: '🔁', name: 'Echo', cost: 1, desc: 'Copies a bar (all voices) into the next bar.',
      run: (sc, m) => M.echoBar(sc, m) },
  };

  const current = () => QUESTS[Math.min(g.quest, QUESTS.length - 1)];
  function progress(q, sc) {
    if (!isQuestSong(sc)) return { cur: 0, target: 1, ready: false };
    const [cur, target] = q.check(sc);
    return { cur, target, ready: cur >= target };
  }

  // ---------------- Rewards ----------------
  let combo = 0, lastNoteAt = 0;
  function addXp(n) {
    const before = levelOf(g.xp);
    g.xp += n;
    const after = levelOf(g.xp);
    if (after > before) levelUp(after);
  }

  function onScoreChanged(sc) {
    if (isQuestSong(sc)) {
      const total = allNotes(sc);
      if (total > g.best) {
        const gained = total - g.best;
        g.best = total;
        const now = performance.now();
        combo = now - lastNoteAt < 2500 ? Math.min(5, combo + 1) : 1;
        lastNoteAt = now;
        g.coins += gained;
        addXp(2 * gained * combo);
        floatText(`+${gained} 🎵` + (combo > 1 ? `  combo ×${combo}!` : ''), combo > 1);
      }
    }
    save();
    renderHud();
    updateClaim();
    if (!$('quest-sheet').hidden) renderSheet();
  }

  function onPlayedThrough() {
    const sc = score();
    if (!isQuestSong(sc) || g.done) return;
    addXp(10);
    floatText('+10 ⭐ full listen');
    if (current().id === 'premiere') g.premiere = true;
    save(); renderHud(); updateClaim();
  }

  function claim() {
    const q = current();
    if (g.done || !progress(q, score()).ready) return;
    g.gems += q.gems;
    addXp(q.xp);
    fanfare();
    confetti(q.id === 'premiere' ? 160 : 70);
    if (q.id === 'premiere') {
      g.trophies++;
      g.done = true;
      bigMessage('🏆', 'SONG COMPLETE!', `“${score().title}” is finished. Trophy #${g.trophies}!`);
    } else {
      g.quest++;
      const next = current();
      bigMessage(q.icon, 'QUEST COMPLETE!', `+${q.gems} 💎  +${q.xp} ⭐` + (next.w !== q.w ? `  ·  New world: ${WORLDS[next.w].icon} ${WORLDS[next.w].name}` : ''));
    }
    save(); renderHud(); updateClaim();
    if (!$('quest-sheet').hidden) renderSheet();
  }

  function usePower(key, bar) {
    const p = POWERUPS[key];
    const sc = score();
    if (!isQuestSong(sc)) return Editor.toast('Start a Song Quest first');
    if (g.gems < p.cost) return Editor.toast(`You need ${p.cost} 💎 — claim quests to earn gems`);
    const r = p.run(sc, bar);
    if (r.error) return Editor.toast(r.error);
    g.gems -= p.cost;
    save();
    closeSheet();
    Editor.apply(r);
    Editor.select(r.sel);
    floatText(`${p.icon} ${p.name}!`, true);
    sparkle();
  }

  function startQuest() {
    g.songId = 'song-' + Date.now().toString(36);
    g.quest = 0; g.best = 0; g.premiere = false; g.done = false;
    save();
    closeSheet();
    Editor.apply({ score: M.newQuestScore(g.songId), sel: { m: 0, s: 0, i: -1, t: 0 } });
    Editor.select({ m: 0, s: 0, i: -1, t: 0 });
    bigMessage('🏝️', 'SONG QUEST!', 'World 1: Spawn Island — write your first notes');
    fanfare();
  }

  // ---------------- Effects ----------------
  const reduceMotion = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  function fanfare() {
    [72, 76, 79, 84].forEach((n, k) => setTimeout(() => previewNote(n), k * 110));
  }
  function sparkle() { [88, 91, 96].forEach((n, k) => setTimeout(() => previewNote(n), k * 70)); }

  function confetti(count) {
    if (reduceMotion()) return;
    const colors = ['#ff7b72', '#ffb454', '#5ed17e', '#58a6ff', '#c792ea', '#ffe66d'];
    const layer = document.createElement('div');
    layer.className = 'g-confetti';
    for (let k = 0; k < count; k++) {
      const p = document.createElement('i');
      p.style.left = Math.random() * 100 + 'vw';
      p.style.background = colors[k % colors.length];
      p.style.animationDelay = Math.random() * 0.35 + 's';
      p.style.animationDuration = 1.2 + Math.random() * 0.9 + 's';
      p.style.setProperty('--dx', (Math.random() * 160 - 80) + 'px');
      p.style.setProperty('--rot', (Math.random() * 900 - 450) + 'deg');
      layer.appendChild(p);
    }
    document.body.appendChild(layer);
    setTimeout(() => layer.remove(), 2600);
  }

  // Rewards float up from the 🎵 counter in the status bar — never over the
  // notes — and a new one replaces the previous one.
  let floatEl = null;
  function floatText(text, strong) {
    if (floatEl) floatEl.remove();
    const t = floatEl = document.createElement('div');
    t.className = 'g-float' + (strong ? ' strong' : '');
    t.textContent = text;
    const c = $('hud-coins').getBoundingClientRect();
    t.style.top = (c.bottom + 4) + 'px';
    t.style.left = Math.min(window.innerWidth - 8, c.left + c.width / 2) + 'px';
    document.body.appendChild(t);
    setTimeout(() => { t.remove(); if (floatEl === t) floatEl = null; }, 1300);
  }

  let msgTimer;
  function bigMessage(icon, title, sub) {
    let el = $('g-big');
    if (!el) { el = document.createElement('div'); el.id = 'g-big'; document.body.appendChild(el); }
    el.innerHTML = `<div class="g-big-card"><div class="g-big-icon">${icon}</div><div class="g-big-title">${title}</div><div class="g-big-sub"></div></div>`;
    el.querySelector('.g-big-sub').textContent = sub;
    el.hidden = false;
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => { el.hidden = true; }, 2300);
  }

  function levelUp(L) {
    setTimeout(() => {
      confetti(90);
      bigMessage('⭐', `LEVEL ${L}!`, 'You are getting good at this.');
      [67, 72, 76, 79, 84, 88].forEach((n, k) => setTimeout(() => previewNote(n), k * 90));
    }, 900);
  }

  // ---------------- HUD ----------------
  function renderHud() {
    const L = levelOf(g.xp);
    const a = levelStart(L), b = levelStart(L + 1);
    $('hud-level').textContent = 'Lv ' + L;
    $('hud-xp-fill').style.width = Math.round(100 * (g.xp - a) / (b - a)) + '%';
    $('hud-xp').title = `${g.xp - a} / ${b - a} XP to level ${L + 1}`;
    $('hud-coins').textContent = g.coins;
    $('hud-gems').textContent = g.gems;
    const sc = score();
    const btn = $('hud-quest');
    if (!isQuestSong(sc)) { btn.textContent = g.songId ? '🗺️ Quest' : '🗺️ Play Quest'; btn.classList.toggle('pulse', !g.songId); return; }
    btn.classList.remove('pulse');
    if (g.done) { btn.textContent = '🏆 Done!'; return; }
    const q = current(), p = progress(q, sc);
    btn.textContent = `${q.icon} ${p.cur}/${p.target}`;
  }

  // When a quest is done: the banner drops in for a few seconds, then
  // tucks away; the quest pill in the status bar stays gold ("Claim!").
  let wasReady = false, bannerTimer;
  function updateClaim() {
    const bar = $('g-claim');
    const q = current();
    const ready = !g.done && isQuestSong(score()) && progress(q, score()).ready;
    const pill = $('hud-quest');
    pill.classList.toggle('claim', ready);
    if (ready) { pill.textContent = '🎁 Claim!'; pill.classList.remove('pulse'); }
    const fresh = ready && !wasReady;
    wasReady = ready;
    if (!ready) { bar.hidden = true; clearTimeout(bannerTimer); return; }
    if (fresh) {
      bar.hidden = false;
      clearTimeout(bannerTimer);
      bannerTimer = setTimeout(() => { bar.hidden = true; }, 4500);
    }
    if (!bar.hidden) {
      bar.querySelector('.g-claim-title').textContent = `${q.icon} Quest complete: ${q.title}`;
      bar.querySelector('button').textContent = `Claim  💎${q.gems}  ⭐${q.xp}`;
      bar.style.top = (document.querySelector('header').offsetHeight + 6) + 'px';
    }
  }

  // ---------------- Quest map sheet ----------------
  function openSheet() {
    renderSheet();
    $('quest-sheet').hidden = false;
    $('backdrop').hidden = false;
  }
  function closeSheet() {
    $('quest-sheet').hidden = true;
    if ($('menu').hidden && $('voices').hidden && $('bank').hidden) $('backdrop').hidden = true;
  }

  function targetBar() {
    const sel = Editor.selection;
    return sel ? sel.m : 0;
  }

  function renderSheet() {
    const box = $('quest-body');
    const sc = score();
    const L = levelOf(g.xp);
    let html = `<div class="g-stats"><span class="g-chip">⭐ Level ${L}</span><span class="g-chip">🎵 ${g.coins}</span><span class="g-chip">💎 ${g.gems}</span><span class="g-chip">🏆 ${g.trophies}</span></div>`;

    if (!isQuestSong(sc)) {
      html += `<div class="g-card g-start">
        <div class="g-start-icon">🎮</div>
        <div class="g-card-title">${g.songId ? 'Your quest song isn’t open' : 'Start your Song Quest!'}</div>
        <p>${g.songId
          ? 'You opened a different piece. Tap ↶ Undo to bring your quest song back — or start a fresh one.'
          : 'Travel through 6 worlds. Every quest adds a real part of a song — by the end you’ll have a finished 8-bar piece with melody, bass and chords.'}</p>
        <button class="g-btn big" id="g-start">▶ Start a new song${g.songId ? '' : ' quest'}</button>
        <p class="g-small">Your current piece is replaced (↶ Undo brings it back).</p></div>`;
    } else if (g.done) {
      html += `<div class="g-card g-start"><div class="g-start-icon">🏆</div><div class="g-card-title">Song complete!</div>
        <p>“${esc(sc.title)}” is finished. Keep polishing it, or start your next song.</p>
        <button class="g-btn big" id="g-start">▶ Start the next song</button></div>`;
    } else {
      const q = current(), p = progress(q, sc), w = WORLDS[q.w];
      html += `<div class="g-card g-quest-card" style="--wc:${w.color}">
        <div class="g-world">${w.icon} World ${q.w + 1} · ${w.name}</div>
        <div class="g-q-head"><span class="g-q-icon">${q.icon}</span><div><div class="g-card-title">${q.title}</div><div class="g-q-desc">${esc(q.desc(sc))}</div></div></div>
        <div class="g-prog"><div style="width:${Math.round(100 * Math.min(1, p.cur / p.target))}%"></div><span>${p.cur} / ${p.target}</span></div>
        <div class="g-tip">💡 ${esc(q.tip)}</div>
        ${q.id === 'name' ? `<input id="g-title" class="g-input" maxlength="60" placeholder="My amazing song" value="${esc(sc.title === 'My Song' ? '' : sc.title)}">` : ''}
        ${p.ready ? `<button class="g-btn big gold" id="g-claim-btn">Claim 💎${q.gems} ⭐${q.xp}</button>`
          : `<div class="g-reward">Reward: 💎${q.gems} · ⭐${q.xp}</div>`}
      </div>`;
    }

    // power-ups
    if (isQuestSong(sc) && !g.done) {
      const bar = targetBar();
      const hint = current().power;
      html += `<div class="g-section">Power-ups <span class="g-small">— used on bar ${bar + 1} (select another bar in the score to change)</span></div><div class="g-shop">`;
      for (const [key, p] of Object.entries(POWERUPS)) {
        html += `<button class="g-power${key === hint ? ' hint' : ''}" data-power="${key}" ${g.gems < p.cost ? 'disabled' : ''}>
          <span class="g-p-icon">${p.icon}</span><b>${p.name}</b><span class="g-p-desc">${p.desc}</span><span class="g-cost">💎 ${p.cost}</span></button>`;
      }
      html += '</div>';
    }

    // world map
    html += '<div class="g-section">World map</div><div class="g-map">';
    WORLDS.forEach((w, wi) => {
      const qs = QUESTS.map((q, i) => ({ q, i })).filter(x => x.q.w === wi);
      const reached = isQuestSong(sc) && (g.done || qs[0].i <= g.quest);
      html += `<div class="g-world-row${reached ? '' : ' locked'}" style="--wc:${w.color}"><span class="g-w-icon">${reached ? w.icon : '🔒'}</span><span class="g-w-name">${w.name}</span><span class="g-nodes">`;
      qs.forEach(({ q, i }) => {
        const state = !isQuestSong(sc) ? 'locked' : (g.done || i < g.quest) ? 'done' : i === g.quest ? 'now' : 'locked';
        html += `<span class="g-node ${state}" title="${esc(q.title)}">${state === 'done' ? '✓' : state === 'now' ? q.icon : ''}</span>`;
      });
      html += '</span></div>';
    });
    html += '</div>';
    box.innerHTML = html;

    $('g-start')?.addEventListener('click', startQuest);
    $('g-claim-btn')?.addEventListener('click', claim);
    box.querySelectorAll('[data-power]').forEach(b => b.addEventListener('click', () => usePower(b.dataset.power, targetBar())));
    const ti = $('g-title');
    if (ti) {
      ti.addEventListener('change', () => {
        const title = ti.value.trim().slice(0, 60);
        if (!title || title === score().title) return;
        Editor.apply({ score: { ...M.clone(score()), title }, sel: Editor.selection });
      });
      ti.addEventListener('keydown', e => { if (e.key === 'Enter') ti.blur(); });
    }
  }
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

  // ---------------- DOM ----------------
  function build() {
    const hud = document.createElement('div');
    hud.className = 'row';
    hud.id = 'hud';
    hud.innerHTML = `
      <button id="hud-level" class="g-badge" aria-label="Level">Lv 1</button>
      <div id="hud-xp" class="g-xp" aria-hidden="true"><div id="hud-xp-fill"></div></div>
      <span class="g-res" aria-label="Notes collected">🎵<b id="hud-coins">0</b></span>
      <span class="g-res" aria-label="Gems">💎<b id="hud-gems">0</b></span>
      <button id="hud-quest" class="g-quest">🗺️ Quest</button>`;
    document.querySelector('header').appendChild(hud);

    const claimBar = document.createElement('div');
    claimBar.id = 'g-claim';
    claimBar.hidden = true;
    claimBar.innerHTML = '<div class="g-claim-title"></div><button class="g-btn gold"></button>';
    document.body.appendChild(claimBar);
    claimBar.querySelector('button').addEventListener('click', claim);

    const sheet = document.createElement('div');
    sheet.id = 'quest-sheet';
    sheet.className = 'sheet g-sheet';
    sheet.hidden = true;
    sheet.innerHTML = `<div class="sheet-title g-title">🎮 Song Quest</div><div id="quest-body"></div>
      <div class="sheet-foot"><span>Progress is saved on this device</span><button id="quest-close" class="sheet-done">Close</button></div>`;
    document.body.appendChild(sheet);
    $('quest-close').addEventListener('click', closeSheet);
    $('backdrop').addEventListener('click', closeSheet);
    $('hud-quest').addEventListener('click', () => {
      if ($('hud-quest').classList.contains('claim')) claim(); else openSheet();
    });
    $('hud-level').addEventListener('click', openSheet);
  }

  window.Game = {
    init() { build(); renderHud(); updateClaim(); },
    onScoreChanged, onPlayedThrough, openSheet,
    get state() { return g; },
    QUESTS, WORLDS,
  };
})();
