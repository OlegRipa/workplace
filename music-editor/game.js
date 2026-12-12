// Song Quest: a game layer that turns writing a song into levels — and
// teaches music theory on the way. Every quest has a short lesson and is
// checked against the real score, so finishing the game means finishing a
// composition. Resources: 🎵 notes (one per new note written), ⭐ XP and
// levels, 💎 gems (treasure from quests). The 🧰 toolbox (Theory.TOOLS) is
// FREE: tools earn XP, and the first use of each teaches its idea.
// The 💡 coach reads the song (key, chords, structure) and suggests fixes.
// Relies on: ScoreModel, Theory, Editor, previewNote.
(function () {
  'use strict';
  const M = window.ScoreModel;
  const T = window.Theory;
  const STORE = 'music-editor-game-v1';
  const $ = id => document.getElementById(id);

  // ---------------- State ----------------
  const fresh = () => ({ xp: 0, coins: 0, gems: 0, trophies: 0, songId: null, quest: 0, questId: null, best: 0, premiere: false, done: false, learned: {}, toolUses: 0 });
  // quest order of the first version (to move saved progress onto the new list)
  const V1_ORDER = ['first', 'fullbar', 'phrase', 'home', 'roots', 'answer', 'bassend', 'chords', 'ending', 'name', 'premiere'];
  let g = load();
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE));
      if (s && typeof s.xp === 'number') {
        const st = { ...fresh(), ...s };
        if (!s.questId && typeof s.quest === 'number') st.questId = V1_ORDER[s.quest] || null;   // upgrade
        return st;
      }
    } catch (e) {}
    return fresh();
  }
  function save() {
    g.questId = current().id;
    try { localStorage.setItem(STORE, JSON.stringify(g)); } catch (e) {}
  }

  // Level L starts at 25·(L−1)·L XP: 0, 50, 150, 300, 500, 750, …
  const levelStart = L => 25 * (L - 1) * L;
  const levelOf = xp => { let L = 1; while (xp >= levelStart(L + 1)) L++; return L; };

  // ---------------- Song checks ----------------
  const score = () => Editor.score;
  const isQuestSong = sc => !!(sc && g.songId && sc.questId === g.songId);
  const mel = (sc, m) => (sc.measures[m] ? sc.measures[m].staves[0] : []) || [];
  const bassNotes = (sc, m) => { const b = M.bassVoiceOf(sc); return b === 0 || !sc.measures[m] ? [] : sc.measures[m].staves[b]; };
  const allMelody = sc => sc.measures.flatMap((m, i) => mel(sc, i));
  const allNotes = sc => sc.measures.reduce((n, m) => n + m.staves.reduce((k, v) => k + v.length, 0), 0);
  const tonicName = sc => T.noteLabel(M.tonicOf(sc.key));
  const isTonic = (sc, n) => { const t = M.tonicOf(sc.key); return !!n && n.step === t.step && n.alter === t.alter; };
  const lastTop = notes => T.topLine(notes).pop() || null;
  const lowestLast = notes => { if (!notes.length) return null; const t = Math.max(...notes.map(n => n.start)); return notes.filter(n => n.start === t).reduce((a, b) => M.midiOf(a) < M.midiOf(b) ? a : b); };
  const firstBassDegree = (sc, m) => { const b = bassNotes(sc, m); if (!b.length) return null; const t = Math.min(...b.map(n => n.start)); return T.degreeOf(b.filter(n => n.start === t).reduce((a, n) => M.midiOf(n) < M.midiOf(a) ? n : a), sc.key); };
  function beatsCovered(notes) {
    let beats = 0;
    for (let b = 0; b < 4; b++) if (notes.some(n => n.start <= b * 16 && n.start + M.ticks(n) > b * 16)) beats++;
    return beats;
  }
  function chordGroups(sc) {
    const out = [];
    sc.measures.forEach(m => m.staves.forEach(notes => {
      const groups = {};
      notes.forEach(n => { const k = n.start + '|' + n.dur + '|' + n.dots; (groups[k] = groups[k] || []).push(n); });
      Object.values(groups).forEach(gr => { if (gr.length >= 2) out.push(gr); });
    }));
    return out;
  }
  const isTriad = (sc, gr) => { const ds = [...new Set(gr.map(n => T.degreeOf(n, sc.key)))]; return ds.length === 3 && [0, 1, 2, 3, 4, 5, 6].some(d => T.triadDegrees(d).every(x => ds.includes(x))); };
  const barsWith = (sc, from, to, fn) => { let k = 0; for (let m = from; m <= to; m++) if (fn(m)) k++; return k; };
  function longestRun(sc) {               // longest stepwise run in one direction
    const line = T.melodyLine(sc).map(x => T.diatonic(x.n));
    let best = line.length ? 1 : 0, run = 1, dir = 0;
    for (let i = 1; i < line.length; i++) {
      const d = line[i] - line[i - 1];
      if (Math.abs(d) === 1 && (d === dir || run === 1)) { run++; dir = d; } else { run = Math.abs(d) === 1 ? 2 : 1; dir = Math.abs(d) === 1 ? d : 0; }
      best = Math.max(best, run);
    }
    return best;
  }
  const sameRhythm = (a, b) => a.length >= 2 && a.length === b.length && a.every((n, i) => n.start === b[i].start && n.dur === b[i].dur && n.dots === b[i].dots);
  function hasSequence(sc) {
    for (let m = 1; m < sc.measures.length; m++) {
      const a = T.topLine(mel(sc, m - 1)), b = T.topLine(mel(sc, m));
      if (!sameRhythm(a, b)) continue;
      const diffs = a.map((n, i) => T.diatonic(b[i]) - T.diatonic(n));
      if (diffs.every(d => d === diffs[0]) && diffs[0] !== 0) return true;
    }
    return false;
  }

  // ---------------- Worlds & quests (with lessons) ----------------
  const WORLDS = [
    { name: 'Spawn Island', icon: '🏝️', color: '#3ecf8e', topic: 'Notes & beats' },
    { name: 'Scale Shore', icon: '🏖️', color: '#2ec4d6', topic: 'Scales & the home note' },
    { name: 'Melody Meadows', icon: '🌼', color: '#ffb454', topic: 'Phrases & shape' },
    { name: 'Bass Caves', icon: '🪨', color: '#8b8cff', topic: 'Roots & chords I · IV · V' },
    { name: 'Echo Bridge', icon: '🌉', color: '#58a6ff', topic: 'Repetition & sequence' },
    { name: 'Chord Castle', icon: '🏰', color: '#c792ea', topic: 'Harmony & triads' },
    { name: 'Groove Jungle', icon: '🌴', color: '#7bd88f', topic: 'Rhythm & patterns' },
    { name: 'Grand Finale', icon: '🎆', color: '#ff7b72', topic: 'Cadence & form' },
  ];
  const QUESTS = [
    // 🏝️ Spawn Island
    { id: 'first', w: 0, icon: '🎵', title: 'First notes', gems: 1, xp: 30,
      desc: () => 'Write 4 notes in the Melody.',
      lesson: 'Music is written on a STAFF of 5 lines. The higher a note sits, the higher it sounds. Each line and space is a letter: C D E F G A B, then it starts again.',
      tip: 'Tap bar 1, then press 🎹 and tap keys — or use ＋note. Or ask ✨ Idea Spark in the 🧰 toolbox!',
      check: sc => [Math.min(4, allMelody(sc).length), 4] },
    { id: 'fullbar', w: 0, icon: '🧱', title: 'Fill bar 1', gems: 2, xp: 40,
      desc: () => 'Make the melody in bar 1 sound on all 4 beats.',
      lesson: '4/4 TIME means every bar holds 4 beats. Note lengths: whole = 4 beats, half = 2, quarter = 1, eighth = ½. A bar is full when its notes add up to 4.',
      tip: 'Longer notes (half, whole) fill beats fast; 🔗 Legato stretches notes into gaps.',
      check: sc => [beatsCovered(mel(sc, 0)), 4] },
    { id: 'rhythm', w: 0, icon: '🥁', title: 'Long and short', gems: 2, xp: 40,
      desc: () => 'Use at least 3 different note lengths in the melody.',
      lesson: 'RHYTHM is the pattern of long and short sounds. Mixing lengths (a long note after quick ones) gives a melody its character — try saying "Hap-py birth-day" and notice the lengths.',
      tip: 'Select a note and tap a different length button below the bar.',
      check: sc => [Math.min(3, new Set(allMelody(sc).map(n => n.dur + '.' + n.dots)).size), 3] },
    // 🏖️ Scale Shore
    { id: 'scale5', w: 1, icon: '🎼', title: 'Explore the scale', gems: 2, xp: 50,
      desc: sc => `Use 5 different notes of the ${T.keyName(sc.key)} scale (${T.scaleNames(sc.key).join(' ')}).`,
      lesson: 'A MAJOR SCALE is 7 notes climbing in steps: C D E F G A B (then C again). Songs pick their notes from a scale — that family of notes is the song\'s KEY.',
      tip: 'Drag notes up/down by their handles — every step stays inside the scale.',
      check: sc => [Math.min(5, new Set(allMelody(sc).filter(n => T.inKey(n, sc.key)).map(n => n.step)).size), 5] },
    { id: 'steps', w: 1, icon: '🪜', title: 'Climb the stairs', gems: 2, xp: 50,
      desc: () => 'Write 4 melody notes in a row that move by STEP in one direction (like C D E F).',
      lesson: 'Moving to the neighbouring note is a STEP; skipping notes is a LEAP. Steps sound smooth and singable — most great melodies are mostly steps with a few leaps for excitement.',
      tip: '⬆️ Step up / ⬇️ Step down in the toolbox move a whole bar by one step.',
      check: sc => [Math.min(4, longestRun(sc)), 4] },
    { id: 'home', w: 1, icon: '🏠', title: 'Come home', gems: 2, xp: 50,
      desc: sc => `End bar 4's melody on the home note ${tonicName(sc)}.`,
      lesson: 'The first note of the scale is the TONIC — the "home" note. Melodies feel finished when they land on it, and restless when they don\'t.',
      tip: 'Drag the last note of bar 4 until the badge shows the home note — or use 🏁 Cadence.',
      check: sc => [isTonic(sc, lastTop(mel(sc, 3))) ? 1 : 0, 1] },
    // 🌼 Melody Meadows
    { id: 'phrase', w: 2, icon: '🌱', title: 'A 4-bar phrase', gems: 2, xp: 60,
      desc: () => 'Put at least 2 melody notes in each of bars 1–4.',
      lesson: 'A PHRASE is a musical sentence — usually 4 bars long. It has a beginning, a middle and a resting point at the end, like a comma or full stop.',
      tip: '‹prev / next› jump between bars. ✨ Idea Spark or 🪜 Sequence can continue your idea.',
      check: sc => [barsWith(sc, 0, 3, m => mel(sc, m).length >= 2), 4] },
    { id: 'peak', w: 2, icon: '⛰️', title: 'One mountain top', gems: 2, xp: 60,
      desc: () => 'Give bars 1–4 a single highest note (it appears only once).',
      lesson: 'Good melodies have a SHAPE — often an arch that climbs to one high point (the CLIMAX) and comes back down. Reaching the top only once makes that moment special.',
      tip: 'Find your highest note; if it appears twice, move one of them down a step.',
      check: sc => { const line = [0, 1, 2, 3].flatMap(m => T.topLine(mel(sc, m))); if (!line.length) return [0, 1]; const top = Math.max(...line.map(n => M.midiOf(n))); return [line.filter(n => M.midiOf(n) === top).length === 1 && line.length >= 4 ? 1 : 0, 1]; } },
    // 🪨 Bass Caves
    { id: 'roots', w: 3, icon: '🎸', title: 'Deep roots', gems: 2, xp: 60,
      desc: () => 'Give each of bars 1–4 a bass note.',
      lesson: 'The BASS is the floor of the music. It usually plays the ROOT of each chord — the note the chord is named after (the root of C major is C).',
      tip: 'Switch to the Bass tab — or use 🎸 Bass Buddy / 🧱 Chord Pad in the toolbox (free!).',
      check: sc => [barsWith(sc, 0, 3, m => bassNotes(sc, m).length > 0), 4] },
    { id: 'iivv', w: 3, icon: '👑', title: 'The three kings: I, IV, V', gems: 3, xp: 70,
      desc: sc => { const s = T.scaleNames(sc.key); return `Make the bass start bars on chords I (${s[0]}), IV (${s[3]}) and V (${s[4]}) — all three somewhere in the song.`; },
      lesson: 'Chords are numbered by the scale note they start on. I (tonic), IV (subdominant) and V (dominant) are the three main chords: together they contain every note of the scale, so thousands of songs use only these three.',
      tip: 'The 💡 Coach shows the chord of each bar (I, IV, V…). Drag the first bass note of a bar to change its chord.',
      check: sc => { const set = new Set(sc.measures.map((x, m) => firstBassDegree(sc, m)).filter(d => d !== null)); return [[0, 3, 4].filter(d => set.has(d)).length, 3]; } },
    // 🌉 Echo Bridge
    { id: 'answer', w: 4, icon: '🌉', title: 'The answer', gems: 3, xp: 80,
      desc: () => 'Write the second half: 2+ melody notes in each of bars 5–8.',
      lesson: 'Phrases often come in pairs: a QUESTION (ending in mid-air) and an ANSWER (ending at home). Bars 1–4 ask, bars 5–8 answer.',
      tip: '🔁 Echo a bar from the first half, then change a note or two.',
      check: sc => [barsWith(sc, 4, 7, m => mel(sc, m).length >= 2), 4] },
    { id: 'echo', w: 4, icon: '🔁', title: 'Catchy repeat', gems: 2, xp: 60,
      desc: () => 'Start bar 5 with exactly the same rhythm as bar 1.',
      lesson: 'REPETITION makes music catchy — your ear loves recognising an idea it heard before. Repeating the rhythm while changing some notes is called VARIATION.',
      tip: '🔁 Echo copies a bar; or copy just the rhythm and drag notes to new pitches.',
      check: sc => [sameRhythm(T.topLine(mel(sc, 0)), T.topLine(mel(sc, 4))) ? 1 : 0, 1] },
    { id: 'sequence', w: 4, icon: '🪜', title: 'Stairway sequence', gems: 3, xp: 70,
      desc: () => 'Make one bar repeat the bar before it, shifted up or down by the same steps.',
      lesson: 'A SEQUENCE repeats a pattern starting on a different note — like the same dance move one stair higher. It connects ideas and creates momentum.',
      tip: 'Select a bar and use 🪜 Sequence in the toolbox — it writes the next bar a step higher.',
      check: sc => [hasSequence(sc) ? 1 : 0, 1] },
    { id: 'bassend', w: 4, icon: '🪨', title: 'Bass to the end', gems: 2, xp: 60,
      desc: () => 'Bass notes in each of bars 5–8.',
      lesson: 'A song feels complete when every part plays all the way through. The bass keeps the harmony clear right to the last bar.',
      tip: '🎸 Bass Buddy, 🧱 Chord Pad or 🌀 Arpeggio — all free in the toolbox.',
      check: sc => [barsWith(sc, 4, 7, m => bassNotes(sc, m).length > 0), 4] },
    // 🏰 Chord Castle
    { id: 'chords', w: 5, icon: '🏰', title: 'Harmony', gems: 3, xp: 80,
      desc: () => 'Make 4 chords (2+ notes starting together in one voice).',
      lesson: 'HARMONY is notes sounding together. Two notes a THIRD apart (C–E, D–F) blend especially sweetly — that is why so much harmony is built in thirds.',
      tip: '＋chord adds a third above a note; 🎹 Harmonize does a whole bar.',
      check: sc => [Math.min(4, chordGroups(sc).length), 4] },
    { id: 'triad', w: 5, icon: '🔺', title: 'Build a triad', gems: 3, xp: 80,
      desc: () => 'Make a 3-note chord stacked in thirds (like C–E–G).',
      lesson: 'A TRIAD has three notes: ROOT, THIRD and FIFTH, each a third apart. C–E–G is the C major triad (chord I in C). Triads are the building blocks of Western harmony.',
      tip: 'Use ＋chord twice on a note, or 🧱 Chord Pad for full triads in the bass.',
      check: sc => [chordGroups(sc).some(gr => isTriad(sc, gr)) ? 1 : 0, 1] },
    // 🌴 Groove Jungle
    { id: 'arpeggio', w: 6, icon: '🌀', title: 'Broken chords', gems: 3, xp: 80,
      desc: () => 'Give one bar a moving bass with 4 or more notes.',
      lesson: 'An ARPEGGIO plays a chord\'s notes one after another. A moving bass (like the Alberti bass: root–fifth–third–fifth) makes a song flow instead of standing still.',
      tip: 'Select a bar and use 🌀 Arpeggio in the toolbox.',
      // moving = 4+ different start times (block chords don't count)
      check: sc => [sc.measures.some((x, m) => new Set(bassNotes(sc, m).map(n => n.start)).size >= 4) ? 1 : 0, 1] },
    { id: 'dotted', w: 6, icon: '🦘', title: 'Dotted bounce', gems: 2, xp: 60,
      desc: () => 'Use a dotted note in the melody.',
      lesson: 'A DOT after a note makes it half as long again: a dotted quarter lasts 1½ beats. Dotted rhythms (long–short) give music a bounce or swing.',
      tip: 'Select a note and tap the • button (it needs room to grow in the bar).',
      check: sc => [allMelody(sc).some(n => n.dots) ? 1 : 0, 1] },
    // 🎆 Grand Finale
    { id: 'cadence', w: 7, icon: '🏁', title: 'Perfect cadence', gems: 3, xp: 90,
      desc: sc => { const sn = T.scaleNames(sc.key); return `Make the bass step from chord V (${sn[4]}) to chord I (${sn[0]}) in the last two bars.`; },
      lesson: 'A CADENCE is a musical full stop. V → I is the PERFECT cadence: the dominant chord (V) pulls strongly back home to the tonic (I). Almost every classical piece ends with it.',
      tip: 'Use 🏁 Cadence on the last bar — or drag bass notes so a V is followed by an I.',
      check: sc => {
        const last = sc.measures.length - 1, cap = M.measureTicks(sc);
        const line = [];
        for (const m of [last - 1, last]) {
          if (m < 0) continue;
          const b = bassNotes(sc, m), starts = [...new Set(b.map(n => n.start))].sort((x, y) => x - y);
          starts.forEach(t => line.push(T.degreeOf(b.filter(n => n.start === t).reduce((a, n) => M.midiOf(n) < M.midiOf(a) ? n : a), sc.key)));
          void cap;
        }
        const has = line.some((d, i) => d === 4 && line[i + 1] === 0);
        return [has ? 1 : 0, 1];
      } },
    { id: 'ending', w: 7, icon: '🎯', title: 'The ending', gems: 3, xp: 80,
      desc: sc => `In bar 8, end the melody AND the bass on ${tonicName(sc)}.`,
      lesson: 'Ending both the tune and the bass on the TONIC gives the strongest sense of "the end". Composers save it for the last bar so it feels earned.',
      tip: '🏁 Cadence on bar 8 does both at once.',
      check: sc => [(isTonic(sc, lastTop(mel(sc, 7))) ? 1 : 0) + (isTonic(sc, lowestLast(bassNotes(sc, 7))) ? 1 : 0), 2] },
    { id: 'name', w: 7, icon: '✏️', title: 'Name your song', gems: 1, xp: 30,
      desc: () => 'Give your song a title.',
      lesson: 'A title tells listeners what to imagine. Many composers name a piece after the feeling or picture it gives them.',
      tip: 'Type it in the box below.',
      check: sc => [sc.title && sc.title.trim() && sc.title.trim() !== 'My Song' ? 1 : 0, 1] },
    { id: 'premiere', w: 7, icon: '🏆', title: 'The Premiere', gems: 5, xp: 200,
      desc: () => 'Play your song from the start to the end without stopping.',
      lesson: 'A PREMIERE is the very first performance of a new piece. Listen like an audience member — then you can always come back and improve it.',
      tip: 'Press ▶ Play and listen to the whole thing. You made this!',
      check: () => [g.premiere ? 1 : 0, 1] },
  ];

  const qIndex = id => Math.max(0, QUESTS.findIndex(q => q.id === id));
  if (g.questId) g.quest = qIndex(g.questId);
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

  // Tools are free. Every use: +5 XP; the first use of each: +25 XP and its lesson.
  function useTool(id, sel) {
    const t = T.tool(id);
    const sc = score();
    const target = sel || Editor.selection || { m: 0, s: 0, i: -1, t: 0 };
    const r = t.run(sc, target);
    if (r.error) return Editor.toast(r.error);
    closeSheet();
    Editor.apply(r);
    if (r.sel) Editor.select(r.sel);
    const first = !g.learned[id];
    g.learned[id] = true;
    g.toolUses++;
    addXp(first ? 25 : 5);
    floatText(`${t.icon} ${t.name}  +${first ? 25 : 5} ⭐`, true);
    sparkle();
    if (first) setTimeout(() => bigMessage(t.icon, 'NEW SKILL!', `${t.name}: ${t.lesson}`, 5200), 250);
    save(); renderHud();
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
  function fanfare() { [72, 76, 79, 84].forEach((n, k) => setTimeout(() => previewNote(n), k * 110)); }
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
    t.style.left = Math.min(window.innerWidth - 8, Math.max(80, c.left + c.width / 2)) + 'px';
    document.body.appendChild(t);
    setTimeout(() => { t.remove(); if (floatEl === t) floatEl = null; }, 1300);
  }

  let msgTimer;
  function bigMessage(icon, title, sub, ms = 2300) {
    let el = $('g-big');
    if (!el) { el = document.createElement('div'); el.id = 'g-big'; document.body.appendChild(el); }
    el.innerHTML = `<div class="g-big-card"><div class="g-big-icon">${icon}</div><div class="g-big-title">${title}</div><div class="g-big-sub"></div></div>`;
    el.querySelector('.g-big-sub').textContent = sub;
    el.hidden = false;
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => { el.hidden = true; }, ms);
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
    if (btn.classList.contains('claim')) return;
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
    if (ready) { pill.textContent = '🎁 Claim!'; pill.classList.remove('pulse'); } else renderHud();
    const isNew = ready && !wasReady;
    wasReady = ready;
    if (!ready) { bar.hidden = true; clearTimeout(bannerTimer); return; }
    if (isNew) {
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

  // ---------------- Sheet: Quest · Tools · Coach · Book ----------------
  let tab = 'quest';
  function openSheet(which) {
    if (which) tab = which;
    renderSheet();
    $('quest-sheet').hidden = false;
    $('backdrop').hidden = false;
  }
  function closeSheet() {
    $('quest-sheet').hidden = true;
    if ($('menu').hidden && $('voices').hidden && $('bank').hidden) $('backdrop').hidden = true;
  }
  const targetSel = () => Editor.selection || { m: 0, s: 0, i: -1, t: 0 };
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

  function renderSheet() {
    document.querySelectorAll('#g-tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    const box = $('quest-body');
    box.innerHTML = { quest: questTab, tools: toolsTab, coach: coachTab, book: bookTab }[tab]();
    wireTab(box);
  }

  function questTab() {
    const sc = score();
    const L = levelOf(g.xp);
    let html = `<div class="g-stats"><span class="g-chip">⭐ Level ${L}</span><span class="g-chip">🎵 ${g.coins}</span><span class="g-chip">💎 ${g.gems}</span><span class="g-chip">🏆 ${g.trophies}</span><span class="g-chip">📖 ${Math.min(g.quest + 1, QUESTS.length)}/${QUESTS.length}</span></div>`;
    if (!isQuestSong(sc)) {
      html += `<div class="g-card g-start">
        <div class="g-start-icon">🎮</div>
        <div class="g-card-title">${g.songId ? 'Your quest song isn’t open' : 'Start your Song Quest!'}</div>
        <p>${g.songId
          ? 'You opened a different piece. Tap ↶ Undo to bring your quest song back — or start a fresh one.'
          : `Travel through ${WORLDS.length} worlds and ${QUESTS.length} quests. Each one teaches a bit of music theory and adds a real part of your song — by the end you’ll have a finished piece with melody, bass and chords.`}</p>
        <button class="g-btn big" id="g-start">▶ Start a new song${g.songId ? '' : ' quest'}</button>
        <p class="g-small">Your current piece is replaced (↶ Undo brings it back).</p></div>`;
    } else if (g.done) {
      html += `<div class="g-card g-start"><div class="g-start-icon">🏆</div><div class="g-card-title">Song complete!</div>
        <p>“${esc(sc.title)}” is finished. Keep polishing it with the 🧰 tools and 💡 coach, or start your next song.</p>
        <button class="g-btn big" id="g-start">▶ Start the next song</button></div>`;
    } else {
      const q = current(), p = progress(q, sc), w = WORLDS[q.w];
      html += `<div class="g-card g-quest-card" style="--wc:${w.color}">
        <div class="g-world">${w.icon} World ${q.w + 1} · ${w.name} — ${w.topic}</div>
        <div class="g-q-head"><span class="g-q-icon">${q.icon}</span><div><div class="g-card-title">${q.title}</div><div class="g-q-desc">${esc(q.desc(sc))}</div></div></div>
        <div class="g-prog"><div style="width:${Math.round(100 * Math.min(1, p.cur / p.target))}%"></div><span>${p.cur} / ${p.target}</span></div>
        <details class="g-lesson" open><summary>📖 Lesson</summary><p>${esc(q.lesson)}</p></details>
        <div class="g-tip">💡 ${esc(q.tip)}</div>
        ${q.id === 'name' ? `<input id="g-title" class="g-input" maxlength="60" placeholder="My amazing song" value="${esc(sc.title === 'My Song' ? '' : sc.title)}">` : ''}
        ${p.ready ? `<button class="g-btn big gold" id="g-claim-btn">Claim 💎${q.gems} ⭐${q.xp}</button>`
          : `<div class="g-reward">Reward: 💎${q.gems} · ⭐${q.xp}</div>`}
      </div>`;
    }
    html += '<div class="g-section">World map</div><div class="g-map">';
    WORLDS.forEach((w, wi) => {
      const qs = QUESTS.map((q, i) => ({ q, i })).filter(x => x.q.w === wi);
      const reached = isQuestSong(sc) && (g.done || qs[0].i <= g.quest);
      html += `<div class="g-world-row${reached ? '' : ' locked'}" style="--wc:${w.color}"><span class="g-w-icon">${reached ? w.icon : '🔒'}</span><span class="g-w-name">${w.name}<small>${w.topic}</small></span><span class="g-nodes">`;
      qs.forEach(({ q, i }) => {
        const state = !isQuestSong(sc) ? 'locked' : (g.done || i < g.quest) ? 'done' : i === g.quest ? 'now' : 'locked';
        html += `<span class="g-node ${state}" title="${esc(q.title)}">${state === 'done' ? '✓' : state === 'now' ? q.icon : ''}</span>`;
      });
      html += '</span></div>';
    });
    return html + '</div>';
  }

  function toolsTab() {
    const sel = targetSel(), sc = score();
    const voice = sc.staves[sel.s] ? sc.staves[sel.s].name : '';
    let html = `<p class="g-small g-free">All tools are <b>free</b> — each use earns ⭐ XP, and the first time you use one you learn the idea behind it. Everything can be undone with ↶.</p>
      <div class="g-target">Working on <b>bar ${sel.m + 1}</b> · ${esc(voice)} <span class="g-small">(tap a note in the score to change)</span></div>`;
    const groups = [...new Set(T.TOOLS.map(t => t.group))];
    const hint = isQuestSong(sc) && !g.done ? current().tip : '';
    for (const grp of groups) {
      html += `<div class="g-section">${grp}</div><div class="g-shop">`;
      for (const t of T.TOOLS.filter(x => x.group === grp)) {
        html += `<button class="g-power${hint.includes(t.name) ? ' hint' : ''}" data-tool="${t.id}">
          <span class="g-p-icon">${t.icon}</span><b>${t.name}</b><span class="g-p-desc">${t.desc}</span>
          <span class="g-cost">${g.learned[t.id] ? '+5 ⭐' : '✨ +25 ⭐ new'}</span></button>`;
      }
      html += '</div>';
    }
    return html;
  }

  function coachTab() {
    const sc = score();
    const prog = T.progression(sc);
    let html = `<div class="g-card"><div class="g-card-title">🔑 ${T.keyName(sc.key)}</div>
      <p>Scale: <b>${T.scaleNames(sc.key).join(' · ')}</b> — home note <b>${T.scaleNames(sc.key)[0]}</b>.</p>
      <div class="g-prog-line">${prog.map((c, i) => `<span class="g-bar-chord${c ? '' : ' empty'}" data-bar="${i}"><small>${i + 1}</small>${c ? T.ROMAN[c.degree] : '·'}</span>`).join('')}</div>
      <p class="g-small">Chords per bar (from the bass, or guessed from the melody). Tap a bar to jump there.</p></div>`;
    html += '<div class="g-section">💡 Coach says</div>';
    for (const tip of T.analyze(sc)) {
      const t = tip.fix && T.tool(tip.fix.tool);
      html += `<div class="g-tipcard"><div class="g-tip-head"><span>${tip.icon}</span><b>${esc(tip.title)}</b></div><p>${esc(tip.text)}</p>
        ${t ? `<button class="g-btn" data-fix="${tip.fix.tool}" data-m="${tip.fix.m}" data-s="${tip.fix.s}">${t.icon} ${t.name} on bar ${tip.fix.m + 1}</button>` : ''}</div>`;
    }
    return html;
  }

  function bookTab() {
    const reached = g.done ? QUESTS.length : (isQuestSong(score()) || g.songId ? g.quest + 1 : 0);
    let html = '<p class="g-small">Lessons unlock as you travel. Tools you have used are learned skills.</p>';
    WORLDS.forEach((w, wi) => {
      const qs = QUESTS.map((q, i) => ({ q, i })).filter(x => x.q.w === wi && x.i < reached);
      if (!qs.length) return;
      html += `<div class="g-section">${w.icon} ${w.name} — ${w.topic}</div>`;
      qs.forEach(({ q }) => { html += `<details class="g-lesson"><summary>${q.icon} ${q.title}</summary><p>${esc(q.lesson)}</p></details>`; });
    });
    const learned = T.TOOLS.filter(t => g.learned[t.id]);
    if (learned.length) {
      html += '<div class="g-section">🧰 Skills learned</div>';
      learned.forEach(t => { html += `<details class="g-lesson"><summary>${t.icon} ${t.name}</summary><p>${esc(t.lesson)}</p></details>`; });
    }
    if (!reached && !learned.length) html += '<div class="bank-empty">Start the Song Quest or try a tool to fill your theory book.</div>';
    return html;
  }

  function wireTab(box) {
    $('g-start')?.addEventListener('click', startQuest);
    $('g-claim-btn')?.addEventListener('click', claim);
    box.querySelectorAll('[data-tool]').forEach(b => b.addEventListener('click', () => useTool(b.dataset.tool)));
    box.querySelectorAll('[data-fix]').forEach(b => b.addEventListener('click', () => useTool(b.dataset.fix, { m: +b.dataset.m, s: +b.dataset.s, i: 0 })));
    box.querySelectorAll('[data-bar]').forEach(b => b.addEventListener('click', () => { closeSheet(); Editor.select({ m: +b.dataset.bar, s: 0, i: 0 }); }));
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
    sheet.innerHTML = `<div class="sheet-title g-title">🎮 Song Quest</div>
      <div id="g-tabs" role="tablist">
        <button data-tab="quest">🗺️ Quest</button><button data-tab="tools">🧰 Tools</button>
        <button data-tab="coach">💡 Coach</button><button data-tab="book">📖 Book</button></div>
      <div id="quest-body"></div>
      <div class="sheet-foot"><span>Progress is saved on this device</span><button id="quest-close" class="sheet-done">Close</button></div>`;
    document.body.appendChild(sheet);
    sheet.querySelectorAll('#g-tabs button').forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; renderSheet(); }));
    $('quest-close').addEventListener('click', closeSheet);
    $('backdrop').addEventListener('click', closeSheet);
    $('hud-quest').addEventListener('click', () => {
      if ($('hud-quest').classList.contains('claim')) claim(); else openSheet('quest');
    });
    $('hud-level').addEventListener('click', () => openSheet('quest'));
    // 🧰 in the edit panel opens the toolbox for the selected bar
    $('ed-tools')?.addEventListener('click', () => openSheet('tools'));
  }

  window.Game = {
    init() { build(); renderHud(); updateClaim(); },
    onScoreChanged, onPlayedThrough, openSheet, useTool,
    get state() { return g; },
    QUESTS, WORLDS,
  };
})();
