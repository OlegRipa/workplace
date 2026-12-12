// Music theory engine: key/degree helpers, chord detection, a toolbox of
// composing assistants, and a coach that reads the song and recommends
// next steps. Pure functions on the score model (no DOM, no audio).
// Every tool returns { score, sel } (or { error }) so it is undoable.
(function (global) {
  'use strict';
  const M = global.ScoreModel;
  const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
  const ROMAN = ['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°'];
  const DEGREE_NAMES = ['tonic (home)', 'supertonic', 'mediant', 'subdominant', 'dominant', 'submediant', 'leading note'];

  // ---------------- Key helpers ----------------
  const tonicIdx = key => STEPS.indexOf(M.tonicOf(key).step);
  const degreeOf = (n, key) => (STEPS.indexOf(n.step) - tonicIdx(key) + 7) % 7;
  const inKey = (n, key) => n.alter === M.keyAlter(n.step, key);
  const diatonic = n => n.oct * 7 + STEPS.indexOf(n.step);          // staff position
  const keyName = key => { const t = M.tonicOf(key); return t.step + (t.alter > 0 ? '♯' : t.alter < 0 ? '♭' : '') + ' major'; };
  const noteLabel = n => n.step + (n.alter > 0 ? '♯' : n.alter < 0 ? '♭' : '');
  const scaleNames = key => { const ti = tonicIdx(key); return [0, 1, 2, 3, 4, 5, 6].map(d => { const st = STEPS[(ti + d) % 7]; return noteLabel({ step: st, alter: M.keyAlter(st, key) }); }); };

  // A pitch for scale degree `deg` near octave `oct`.
  function pitchOfDegree(deg, oct, key) {
    const ti = tonicIdx(key);
    const idx = ti + (((deg % 7) + 7) % 7);
    const st = STEPS[idx % 7];
    return { step: st, oct: oct + Math.floor(idx / 7), alter: M.keyAlter(st, key) };
  }
  const triadDegrees = d => [d, (d + 2) % 7, (d + 4) % 7];

  // ---------------- Bars, voices, chords ----------------
  const cap = sc => M.measureTicks(sc);
  const bar = (sc, m, s) => (sc.measures[m] && sc.measures[m].staves[s]) || [];
  const bassVoice = sc => M.bassVoiceOf(sc);
  // top note per onset = the melody line
  function topLine(notes) {
    const byStart = new Map();
    for (const n of notes) { const o = byStart.get(n.start); if (!o || M.midiOf(n) > M.midiOf(o)) byStart.set(n.start, n); }
    return [...byStart.values()].sort((a, b) => a.start - b.start);
  }
  function melodyLine(sc, s = 0) {
    const out = [];
    sc.measures.forEach((m, mi) => topLine(m.staves[s] || []).forEach(n => out.push({ m: mi, n })));
    return out;
  }

  // Which triad (I, ii, … vii°) best fits a set of notes: most of their
  // length on chord tones; prefer I, V, IV, vi, ii, iii.
  const PREFER = [0, 4, 3, 5, 1, 2, 6];
  function bestChordFor(notes, key) {
    if (!notes.length) return null;
    let best = null, bestScore = -1;
    for (const d of PREFER) {
      const tones = triadDegrees(d);
      const score = notes.reduce((a, n) => a + (tones.includes(degreeOf(n, key)) ? M.ticks(n) : 0), 0) - PREFER.indexOf(d) * 0.01;
      if (score > bestScore) { bestScore = score; best = d; }
    }
    return best;
  }
  // The chord of a bar: from the bass (lowest earliest note) if there is
  // one, else guessed from the melody.
  function chordOfBar(sc, m) {
    const b = bassVoice(sc);
    const bassNotes = b > 0 ? bar(sc, m, b) : [];
    if (bassNotes.length) {
      const first = Math.min(...bassNotes.map(n => n.start));
      const low = bassNotes.filter(n => n.start === first).reduce((a, n) => M.midiOf(n) < M.midiOf(a) ? n : a);
      return { degree: degreeOf(low, sc.key), from: 'bass' };
    }
    const d = bestChordFor(bar(sc, m, 0), sc.key);
    return d === null ? null : { degree: d, from: 'melody' };
  }
  const progression = sc => sc.measures.map((m, i) => chordOfBar(sc, i));
  // What usually comes next (functional harmony, kept simple).
  const NEXT = { 0: [3, 4, 5], 1: [4], 2: [5, 3], 3: [4, 0, 1], 4: [0, 5], 5: [3, 1], 6: [0] };

  // ---------------- Note building ----------------
  const make = (start, dur, dots, p) => M.mkNote(start, dur, dots, p.step, p.oct, p.alter);
  function withBar(score, m, s, fn) {
    const sc = M.clone(score);
    const r = fn(sc.measures[m].staves[s], sc);
    if (typeof r === 'string') return { error: r };
    sc.measures[m].staves[s] = M.sortBar(Array.isArray(r) ? r : sc.measures[m].staves[s]);
    return { score: sc, sel: M.clampSel(sc, { m, s, i: 0 }) };
  }
  const shiftNote = (n, steps, key) => ({ ...n, ...M.shifted(n, steps, key), alter: M.keyAlter(M.shifted(n, steps, key).step, key) });
  const bassOct = st => ['A', 'B'].includes(st) ? 2 : 3;
  // The chord for each half of a bar (from melody notes sounding there).
  function halfChords(sc, m) {
    const mel = bar(sc, m, 0);
    return [0, 32].map(t => {
      const inHalf = mel.filter(n => n.start < t + 32 && n.start + M.ticks(n) > t);
      const d = bestChordFor(inHalf, sc.key);
      if (d !== null) return d;
      const ch = chordOfBar(sc, m);
      return ch ? ch.degree : 0;
    });
  }

  // ---------------- Tools ----------------
  // Each: { id, icon, name, group, desc, lesson, run(score, sel) }
  const TOOLS = [
    { id: 'bass', icon: '🎸', name: 'Bass Buddy', group: 'Bass & chords',
      desc: 'Two bass roots under the bar that fit the melody.',
      lesson: 'The bass usually plays the ROOT — the note a chord is named after. Choosing a root whose chord contains the melody note makes them sound good together.',
      run: (sc, sel) => M.bassBuddy(sc, sel.m) },
    { id: 'pad', icon: '🧱', name: 'Chord Pad', group: 'Bass & chords',
      desc: 'Full 3-note chords (triads) under each half of the bar.',
      lesson: 'A TRIAD is three notes stacked in thirds: root, third and fifth (C–E–G is C major, chord I in C). Chords I, IV and V contain every note of the major scale, so they can support any melody.',
      run: (sc, sel) => {
        const b = bassVoice(sc); if (b === 0) return { error: 'Add a bass voice first (☰ → Voices)' };
        const [d1, d2] = halfChords(sc, sel.m);
        return withBar(sc, sel.m, b, () => [[0, d1], [32, d2]].flatMap(([t, d]) => {
          const root = pitchOfDegree(d, 3, sc.key); if (root.oct > 3) root.oct = 3;
          return [0, 2, 4].map(k => make(t, 2, 0, M.shifted(root, k, sc.key)));
        }));
      } },
    { id: 'arp', icon: '🌀', name: 'Arpeggio', group: 'Bass & chords',
      desc: 'Broken-chord bass: root–fifth–third–fifth in eighths.',
      lesson: 'An ARPEGGIO plays the notes of a chord one after another instead of together. The root–fifth–third–fifth pattern is called an Alberti bass — Mozart loved it.',
      run: (sc, sel) => {
        const b = bassVoice(sc); if (b === 0) return { error: 'Add a bass voice first (☰ → Voices)' };
        const [d1, d2] = halfChords(sc, sel.m);
        return withBar(sc, sel.m, b, () => [[0, d1], [32, d2]].flatMap(([t, d]) => {
          const root = pitchOfDegree(d, 3, sc.key); if (root.oct > 3) root.oct = 3;
          if (root.step === 'A' || root.step === 'B') root.oct = 2;
          return [0, 4, 2, 4].map((k, j) => make(t + j * 8, 8, 0, M.shifted(root, k, sc.key)));
        }));
      } },
    { id: 'drone', icon: '🛸', name: 'Drone', group: 'Bass & chords',
      desc: 'A long home note in the bass for the whole bar.',
      lesson: 'A DRONE (or pedal note) holds the tonic underneath while the melody moves. Bagpipes and many folk styles are built on it — it keeps you feeling at home.',
      run: (sc, sel) => {
        const b = bassVoice(sc); if (b === 0) return { error: 'Add a bass voice first (☰ → Voices)' };
        const t = M.tonicOf(sc.key);
        return withBar(sc, sel.m, b, () => [make(0, 1, 0, { step: t.step, oct: bassOct(t.step), alter: t.alter })]);
      } },
    { id: 'harm', icon: '🎹', name: 'Harmonize', group: 'Melody',
      desc: 'Adds a third below each melody note → chords.',
      lesson: 'Two notes a THIRD apart (skip one letter: C–E, D–F) blend sweetly. Adding a third under a melody is the quickest way to harmony — it is how many duets are written.',
      run: (sc, sel) => M.harmonizeBar(sc, sel.m, sel.s) },
    { id: 'seq', icon: '🪜', name: 'Sequence', group: 'Melody',
      desc: 'Copies this bar into the next one, one step higher.',
      lesson: 'A SEQUENCE repeats a little pattern starting on a different note — like climbing stairs. It makes music feel connected and going somewhere.',
      run: (sc, sel) => {
        const src = bar(sc, sel.m, sel.s);
        if (!src.length) return { error: 'This bar is empty' };
        const s2 = M.clone(sc);
        if (sel.m + 1 >= s2.measures.length) s2.measures.push(M.emptyMeasure(s2));
        s2.measures[sel.m + 1].staves[sel.s] = M.sortBar(src.map(n => make(n.start, n.dur, n.dots, shiftNote(n, 1, sc.key))));
        return { score: s2, sel: M.clampSel(s2, { m: sel.m + 1, s: sel.s, i: 0 }) };
      } },
    { id: 'mirror', icon: '🪞', name: 'Mirror', group: 'Melody',
      desc: 'Turns the melody upside down around its first note.',
      lesson: 'INVERSION flips a melody: where it went up, it now goes down by the same steps. Bach used it constantly — the new tune feels related but fresh.',
      run: (sc, sel) => withBar(sc, sel.m, sel.s, notes => {
        if (!notes.length) return 'This bar is empty';
        const axis = diatonic(topLine(notes)[0]);
        return notes.map(n => make(n.start, n.dur, n.dots, M.shifted(n, 2 * (axis - diatonic(n)), sc.key)));
      }) },
    { id: 'reverse', icon: '⏪', name: 'Reverse', group: 'Melody',
      desc: 'Plays the bar backwards (same notes, reversed order).',
      lesson: 'RETROGRADE means playing a melody backwards. Composers use it to build a second idea from the first one — the notes are the same, the journey is reversed.',
      run: (sc, sel) => withBar(sc, sel.m, sel.s, notes => {
        if (!notes.length) return 'This bar is empty';
        const c = cap(sc);
        return notes.map(n => ({ ...n, id: M.newId(), start: c - (n.start + M.ticks(n)) }));
      }) },
    { id: 'spark', icon: '✨', name: 'Idea Spark', group: 'Melody',
      desc: 'Writes a fresh melody idea for this bar (try it again for another).',
      lesson: 'Good melodies mostly move by STEP (neighbouring notes) with a few leaps, and land on CHORD TONES on the strong beats (1 and 3). Idea Spark follows exactly those rules.',
      run: (sc, sel) => {
        const RHY = [[4, 4, 4, 4], [2, 4, 4], [4, 4, 2], [-4, 8, 4, 4], [8, 8, 4, 4, 4], [4, 8, 8, 2], [2, 2]];
        const rhythm = RHY[Math.floor(Math.random() * RHY.length)];
        const ch = halfChords(sc, sel.m)[0];
        const treble = sc.staves[sel.s].clef !== 'F';
        const prev = sel.m > 0 ? topLine(bar(sc, sel.m - 1, sel.s)).pop() : null;
        let cur = prev ? { step: prev.step, oct: prev.oct, alter: prev.alter } : pitchOfDegree(triadDegrees(ch)[Math.floor(Math.random() * 3)], treble ? 4 : 3, sc.key);
        const lo = treble ? 4 * 7 : 2 * 7 + 4, hi = treble ? 5 * 7 + 3 : 4 * 7;   // C4–F5 / G2–C4
        let t = 0;
        const out = [];
        rhythm.forEach((r, k) => {
          const dur = Math.abs(r), dots = r < 0 ? 1 : 0;
          const strong = t % 32 === 0;
          let step = k === 0 && !prev ? 0 : [-1, 1, 1, -1, 2, -2, 0][Math.floor(Math.random() * 7)];
          let next = M.shifted(cur, step, sc.key);
          if (strong && k > 0) {                         // snap strong beats to a chord tone
            const tones = triadDegrees(halfChords(sc, sel.m)[t >= 32 ? 1 : 0]);
            for (const d of [0, 1, -1, 2, -2]) { const c = M.shifted(cur, step + d, sc.key); if (tones.includes(degreeOf(c, sc.key))) { next = c; break; } }
          }
          if (diatonic(next) < lo) next = M.shifted(next, 7, sc.key);
          if (diatonic(next) > hi) next = M.shifted(next, -7, sc.key);
          next.alter = M.keyAlter(next.step, sc.key);
          out.push(make(t, dur, dots, next));
          cur = next;
          t += (64 / dur) * (dots ? 1.5 : 1);
        });
        return withBar(sc, sel.m, sel.s, () => out);
      } },
    { id: 'fix', icon: '🔧', name: 'Fix wrong notes', group: 'Melody',
      desc: 'Puts notes with ♯/♭ outside the key back into the key.',
      lesson: 'A KEY is the family of 7 notes a song uses. Notes outside it (extra ♯ or ♭) can sound "wrong" — or spicy when used on purpose. This tool brings them back into the family.',
      run: (sc, sel) => withBar(sc, sel.m, sel.s, notes => {
        const bad = notes.filter(n => !inKey(n, sc.key));
        if (!bad.length) return 'Every note in this bar is already in the key';
        bad.forEach(n => { n.alter = M.keyAlter(n.step, sc.key); });
        return notes;
      }) },
    { id: 'smooth', icon: '〰️', name: 'Smooth leaps', group: 'Melody',
      desc: 'Moves notes an octave closer when the melody jumps more than a 5th.',
      lesson: 'Big LEAPS are exciting but hard to sing. Moving a note an octave keeps the same note name and harmony, but makes the line smoother.',
      run: (sc, sel) => withBar(sc, sel.m, sel.s, notes => {
        const line = topLine(notes);
        let prev = sel.m > 0 ? topLine(bar(sc, sel.m - 1, sel.s)).pop() : null, changed = 0;
        for (const n of line) {
          if (prev) {
            const d = diatonic(n) - diatonic(prev);
            if (Math.abs(d) > 4) { const o = d > 0 ? -1 : 1; const sh = M.shifted(n, 7 * o, sc.key); if (Math.abs(diatonic(sh) - diatonic(prev)) < Math.abs(d)) { n.oct = sh.oct; changed++; } }
          }
          prev = n;
        }
        if (!changed) return 'No big leaps in this bar';
        return notes;
      }) },
    { id: 'legato', icon: '🔗', name: 'Legato', group: 'Melody',
      desc: 'Stretches notes to fill the silence before the next note.',
      lesson: 'LEGATO means smoothly connected, with no gaps. Short notes with rests between them sound bouncy (staccato); long connected notes sound singing.',
      run: (sc, sel) => withBar(sc, sel.m, sel.s, notes => {
        const c = cap(sc), VALID = [64, 48, 32, 24, 16, 12, 8, 6, 4];
        let changed = 0;
        const starts = [...new Set(notes.map(n => n.start))].sort((a, b) => a - b);
        for (const n of notes) {
          const nextStart = starts.find(s => s > n.start) ?? c;
          const want = nextStart - n.start;
          if (want > M.ticks(n) && VALID.includes(want)) {
            const k = VALID.indexOf(want);
            n.dur = [1, 2, 2, 4, 4, 8, 8, 16, 16][k]; n.dots = [0, 1, 0, 1, 0, 1, 0, 1, 0][k]; changed++;
          }
        }
        if (!changed) return 'No gaps to fill here';
        return notes;
      }) },
    { id: 'cadence', icon: '🏁', name: 'Cadence V→I', group: 'Structure',
      desc: 'Ends the bar like a full stop: bass V then I, melody lands on home.',
      lesson: 'A CADENCE is a musical full stop. The strongest one is V → I (the PERFECT cadence): the dominant chord pulls back home to the tonic.',
      run: (sc, sel) => {
        const s2 = M.clone(sc);
        const b = bassVoice(s2);
        const t = M.tonicOf(sc.key);
        if (b > 0) {
          const v = pitchOfDegree(4, 2, sc.key); if (v.oct < 2 || (v.oct === 2 && STEPS.indexOf(v.step) < 4)) v.oct = 3;
          s2.measures[sel.m].staves[b] = M.sortBar([make(0, 2, 0, v), make(32, 2, 0, { step: t.step, oct: bassOct(t.step), alter: t.alter })]);
        }
        const mel = s2.measures[sel.m].staves[0];
        const line = topLine(mel);
        if (line.length) {
          const last = line[line.length - 1];
          let best = null;
          for (const o of [last.oct - 1, last.oct, last.oct + 1]) {
            const c = { step: t.step, oct: o, alter: t.alter };
            if (!best || Math.abs(diatonic(c) - diatonic(last)) < Math.abs(diatonic(best) - diatonic(last))) best = c;
          }
          Object.assign(last, best);
        } else {
          mel.push(make(32, 2, 0, { step: t.step, oct: 4, alter: t.alter }));
        }
        M.sortBar(mel);
        return { score: s2, sel: M.clampSel(s2, { m: sel.m, s: 0, i: 0 }) };
      } },
    { id: 'echo', icon: '🔁', name: 'Echo', group: 'Structure',
      desc: 'Copies the whole bar (all voices) into the next bar.',
      lesson: 'REPETITION is what makes a tune catchy — most songs repeat their ideas. A good trick: repeat, then change one or two notes (variation).',
      run: (sc, sel) => M.echoBar(sc, sel.m) },
    { id: 'up', icon: '⬆️', name: 'Step up', group: 'Move',
      desc: 'Moves every note of this voice in the bar up one step.',
      lesson: 'TRANSPOSING moves notes up or down while keeping the shape. Moving by one scale step keeps every note inside the key.',
      run: (sc, sel) => withBar(sc, sel.m, sel.s, notes => notes.length ? notes.map(n => shiftNote(n, 1, sc.key)) : 'This bar is empty') },
    { id: 'down', icon: '⬇️', name: 'Step down', group: 'Move',
      desc: 'Moves every note of this voice in the bar down one step.',
      lesson: 'TRANSPOSING moves notes up or down while keeping the shape. Moving by one scale step keeps every note inside the key.',
      run: (sc, sel) => withBar(sc, sel.m, sel.s, notes => notes.length ? notes.map(n => shiftNote(n, -1, sc.key)) : 'This bar is empty') },
    { id: 'octup', icon: '⏫', name: 'Octave up', group: 'Move',
      desc: 'Moves the bar up an octave (same notes, higher).',
      lesson: 'An OCTAVE is 8 steps up — the same note name, sounding higher. Two notes an octave apart sound almost like one.',
      run: (sc, sel) => withBar(sc, sel.m, sel.s, notes => notes.length ? notes.map(n => ({ ...n, oct: Math.min(8, n.oct + 1) })) : 'This bar is empty') },
    { id: 'octdown', icon: '⏬', name: 'Octave down', group: 'Move',
      desc: 'Moves the bar down an octave (same notes, lower).',
      lesson: 'An OCTAVE is 8 steps up — the same note name, sounding higher. Two notes an octave apart sound almost like one.',
      run: (sc, sel) => withBar(sc, sel.m, sel.s, notes => notes.length ? notes.map(n => ({ ...n, oct: Math.max(0, n.oct - 1) })) : 'This bar is empty') },
  ];
  const tool = id => TOOLS.find(t => t.id === id);

  // ---------------- Coach ----------------
  // Reads the song and returns tips: { id, icon, title, text, fix?: { tool, m, s } }
  function analyze(sc) {
    const tips = [];
    const key = sc.key, b = bassVoice(sc), nBars = sc.measures.length;
    const tonic = M.tonicOf(key), tonicName = noteLabel(tonic);
    const melBars = sc.measures.map((m, i) => bar(sc, i, 0));
    const anyMel = melBars.some(x => x.length);
    if (!anyMel) {
      tips.push({ id: 'start', icon: '✨', title: 'Start with an idea', text: `Your song is in ${keyName(key)}. Its scale is ${scaleNames(key).join(' ')}. Try Idea Spark on bar 1 to get a first melody, then change it until you like it.`, fix: { tool: 'spark', m: 0, s: 0 } });
      return tips;
    }
    // wrong notes
    for (let m = 0; m < nBars; m++) for (let s = 0; s < sc.staves.length; s++) {
      const bad = bar(sc, m, s).filter(n => !inKey(n, key));
      if (bad.length) { tips.push({ id: 'key' + m + s, icon: '🔧', title: `Notes outside ${keyName(key)} in bar ${m + 1}`, text: `${bad.map(noteLabel).join(', ')} ${bad.length > 1 ? 'are' : 'is'} not in the scale (${scaleNames(key).join(' ')}). Keep it if you like the colour — or fix it.`, fix: { tool: 'fix', m, s } }); break; }
      if (tips.length > 1) break;
    }
    // empty melody bars between written ones / at the end
    const lastWritten = melBars.map(x => x.length > 0).lastIndexOf(true);
    const empty = melBars.map((x, i) => (!x.length ? i : -1)).filter(i => i >= 0);
    if (empty.length) {
      const m = empty[0];
      tips.push({ id: 'empty', icon: '🕳️', title: `Bar ${m + 1} has no melody yet`, text: empty.length > 1 ? `Bars ${empty.map(i => i + 1).join(', ')} are empty. Fill them to finish the song — Echo or Sequence can continue an idea you already have.` : 'Fill it to finish the song.', fix: m > 0 && melBars[m - 1].length ? { tool: 'seq', m: m - 1, s: 0 } : { tool: 'spark', m, s: 0 } });
    }
    // bass
    if (b > 0) {
      const noBass = sc.measures.map((x, i) => i).filter(i => melBars[i].length && !bar(sc, i, b).length);
      if (noBass.length) tips.push({ id: 'bass', icon: '🎸', title: `Bar ${noBass[0] + 1} has melody but no bass`, text: 'The bass gives a song its floor. Bass Buddy picks roots that fit your melody; Chord Pad or Arpeggio give a fuller sound.', fix: { tool: 'bass', m: noBass[0], s: b } });
    }
    // progression & next chord
    const prog = progression(sc);
    const writtenProg = prog.map((c, i) => c && (melBars[i].length || bar(sc, i, b).length) ? c : null);
    const lastIdx = writtenProg.map(Boolean).lastIndexOf(true);
    if (lastIdx >= 0 && lastIdx < nBars - 1) {
      const nexts = NEXT[writtenProg[lastIdx].degree].map(d => ROMAN[d]);
      tips.push({ id: 'next', icon: '🧭', title: `Next chord idea for bar ${lastIdx + 2}`, text: `Bar ${lastIdx + 1} sounds like chord ${ROMAN[writtenProg[lastIdx].degree]}. Strong next steps: ${nexts.join(' or ')}. (${ROMAN[4]} wants to go home to I; IV likes to move to V.)` });
    }
    // phrase end (bar 4)
    if (nBars >= 4 && melBars[3].length) {
      const l = topLine(melBars[3]).pop();
      const dg = degreeOf(l, key);
      if (![0, 2, 4].includes(dg)) tips.push({ id: 'phrase', icon: '🌱', title: 'Bar 4 ends in mid-air', text: `Phrases usually end on a note of chord I (${scaleNames(key)[0]}, ${scaleNames(key)[2]}, ${scaleNames(key)[4]}) or on ${scaleNames(key)[4]} for a "question". Bar 4 ends on ${noteLabel(l)}, the ${DEGREE_NAMES[dg]}.` });
    }
    // ending
    if (lastWritten === nBars - 1) {
      const l = topLine(melBars[nBars - 1]).pop();
      // the LAST bass note decides how the song ends (it may start on V)
      const bn = b > 0 ? bar(sc, nBars - 1, b) : [];
      const lastBass = bn.length ? bn.filter(n => n.start === Math.max(...bn.map(x => x.start))).reduce((a, n) => M.midiOf(n) < M.midiOf(a) ? n : a) : null;
      if (degreeOf(l, key) !== 0 || (b > 0 && (!lastBass || degreeOf(lastBass, key) !== 0)))
        tips.push({ id: 'ending', icon: '🏁', title: "The ending doesn't feel finished", text: `Songs feel complete when melody and bass land on the home note ${tonicName}, ideally after chord V (a perfect cadence).`, fix: { tool: 'cadence', m: nBars - 1, s: 0 } });
    }
    // leaps
    const line = melodyLine(sc);
    let bigLeap = null;
    for (let i = 1; i < line.length; i++) if (Math.abs(diatonic(line[i].n) - diatonic(line[i - 1].n)) > 4) { bigLeap = line[i]; break; }
    if (bigLeap) tips.push({ id: 'leap', icon: '〰️', title: `Big jump in bar ${bigLeap.m + 1}`, text: 'Leaps bigger than a 5th are dramatic. One is great; many make a tune hard to sing. Follow a leap with a step back the other way.', fix: { tool: 'smooth', m: bigLeap.m, s: 0 } });
    // range
    const tops = line.map(x => diatonic(x.n));
    if (tops.length && (Math.max(...tops) > 5 * 7 + 5 || Math.min(...tops) < 3 * 7 + 5)) tips.push({ id: 'range', icon: '📏', title: 'Melody goes very high or low', text: 'Most singable melodies stay between about A3 and A5. Octave up/down can move a bar into a comfortable range.' });
    // rhythm variety
    const kinds = new Set(line.map(x => x.n.dur + '.' + x.n.dots));
    if (line.length >= 8 && kinds.size === 1) tips.push({ id: 'rhythm', icon: '🥁', title: 'Every note has the same length', text: 'Mix long and short notes: a dotted note, or two eighths, gives the tune a groove. Try the dot (•) or eighth-note button on a few notes.' });
    // repetition
    if (nBars >= 8 && melBars[0].length && melBars[4].length) {
      const sameRhythm = (a, b2) => a.length === b2.length && a.every((n, i) => n.start === b2[i].start && n.dur === b2[i].dur);
      if (!sameRhythm(topLine(melBars[0]), topLine(melBars[4]))) tips.push({ id: 'repeat', icon: '🔁', title: 'Bars 5–8 don’t echo bars 1–4', text: 'Catchy songs repeat their opening idea. Try starting bar 5 with the same rhythm as bar 1 (Echo bar 1, then change a note or two).' });
    }
    // harmony
    const hasChord = sc.measures.some(m => m.staves.some(v => { const g = {}; return v.some(n => { const k = n.start + '|' + n.dur; g[k] = (g[k] || 0) + 1; return g[k] > 1; }); }));
    if (!hasChord && line.length >= 6) tips.push({ id: 'harmony', icon: '🎹', title: 'Add some harmony', text: 'Notes played together (chords) add richness. Harmonize adds a third below the melody; ＋chord does it note by note.', fix: { tool: 'harm', m: 0, s: 0 } });
    if (!tips.length) tips.push({ id: 'great', icon: '🌟', title: 'Sounding great!', text: 'No problems found. Play it through, and try a variation: Mirror or Sequence on a bar can spark a new section.' });
    return tips;
  }

  global.Theory = {
    STEPS, ROMAN, DEGREE_NAMES, TOOLS, tool, analyze, progression, chordOfBar, bestChordFor,
    degreeOf, inKey, diatonic, keyName, scaleNames, noteLabel, topLine, melodyLine, triadDegrees,
  };
})(typeof window !== 'undefined' ? window : globalThis);
