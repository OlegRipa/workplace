// Score model, MEI export and editing operations.
// Pure functions: no DOM, no audio. Every edit returns a NEW score object,
// which makes undo/redo a simple list of snapshots.
//
// Notes are INDEPENDENT: each has its own start time, length and pitch.
// Rests, chords and split stems are worked out only when exporting to MEI:
//   - notes with the same start + length form a chord
//   - notes that overlap otherwise go into extra layers (stems up / down)
//   - gaps become rests
//
// Score shape (format 2):
// {
//   format: 2, title, composer, tempo,        // tempo in quarter notes per minute
//   key: 2,                                    // fifths: 2 = D major, -1 = F major
//   meter: { count: 4, unit: 4 },
//   staves: [{ name: 'Melody', clef: 'G', line: 2, muted: false }, ...],   // one per voice
//   measures: [ { staves: [ [note, ...], [note, ...] ] } ]                  // notes sorted
// }
// note: { id, start (ticks in the bar), dur: 1|2|4|8|16, dots: 0|1, step: 'C'..'B', oct, alter: -1|0|1 }
//
// Selection: { m, s, i } where i indexes the bar's sorted notes, or
//            { m, s, i: -1, t } = an empty spot (cursor at tick t of the bar).

(function (global) {
  'use strict';

  const TPW = 64;                                   // ticks per whole note
  const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
  const STEP_SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
  const FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];
  // Standard durations, largest first (used to fill gaps with rests).
  const DUR_TABLE = [[1, 0], [2, 1], [2, 0], [4, 1], [4, 0], [8, 1], [8, 0], [16, 1], [16, 0]];
  const VALID_DUR = new Set(DUR_TABLE.map(([d, k]) => d + '/' + k));

  let idCounter = 0;
  function newId() {
    idCounter = (idCounter + 1) % 1e6;
    return 'e' + Date.now().toString(36) + idCounter.toString(36) + Math.random().toString(36).slice(2, 5);
  }

  const clone = o => JSON.parse(JSON.stringify(o));
  const ticks = ev => (TPW / ev.dur) * (ev.dots ? 1.5 : 1);
  const measureTicks = score => score.meter.count * TPW / score.meter.unit;

  function keyAlter(step, fifths) {
    if (fifths > 0 && SHARP_ORDER.indexOf(step) < fifths) return 1;
    if (fifths < 0 && FLAT_ORDER.indexOf(step) < -fifths) return -1;
    return 0;
  }

  function midiOf(n) {
    return 12 * (n.oct + 1) + STEP_SEMI[n.step] + n.alter;
  }

  // MIDI number -> spelled pitch. Black keys use sharps in sharp/natural
  // keys and flats in flat keys.
  function spell(midi, fifths) {
    const oct = Math.floor(midi / 12) - 1;
    const pc = ((midi % 12) + 12) % 12;
    const natural = STEPS.find(s => STEP_SEMI[s] === pc);
    if (natural) return { step: natural, oct, alter: 0 };
    if (fifths < 0) return { step: STEPS.find(s => STEP_SEMI[s] === pc + 1), oct, alter: -1 };
    return { step: STEPS.find(s => STEP_SEMI[s] === pc - 1), oct, alter: 1 };
  }

  // Split `t` ticks into standard values, largest first.
  function durationsFor(t) {
    const out = [];
    for (const [dur, dots] of DUR_TABLE) {
      const v = (TPW / dur) * (dots ? 1.5 : 1);
      while (t >= v) { out.push({ dur, dots }); t -= v; }
    }
    return out;
  }

  const sortBar = notes => notes.sort((a, b) => a.start - b.start || midiOf(a) - midiOf(b));

  function mkNote(start, dur, dots, step, oct, alter) {
    return { id: newId(), start, dur, dots: dots ? 1 : 0, step, oct, alter };
  }

  // ---------------- Sample: Ode to Joy (Beethoven), grand staff ----------------
  function sampleScore() {
    const key = 2;   // D major
    // Compact notation: "F4" = F octave 4 quarter; suffix ":2" half, ":8" eighth, "." dotted.
    const parse = bar => {
      let t = 0;
      return bar.trim().split(/\s+/).map(tok => {
        const m = /^([A-G])(\d)(?::(\d+))?(\.)?$/.exec(tok);
        const n = mkNote(t, m[3] ? +m[3] : 4, m[4] ? 1 : 0, m[1], +m[2], keyAlter(m[1], key));
        t += ticks(n);
        return n;
      });
    };
    const melody = [
      'F4 F4 G4 A4', 'A4 G4 F4 E4', 'D4 D4 E4 F4', 'F4. E4:8 E4:2',
      'F4 F4 G4 A4', 'A4 G4 F4 E4', 'D4 D4 E4 F4', 'E4. D4:8 D4:2',
      'E4 E4 F4 D4', 'E4 F4:8 G4:8 F4 D4', 'E4 F4:8 G4:8 F4 E4', 'D4 E4 A3:2',
      'F4 F4 G4 A4', 'A4 G4 F4 E4', 'D4 D4 E4 F4', 'E4. D4:8 D4:2',
    ];
    const bass = [
      'D3:2 F3:2', 'A2:2 A2:2', 'D3:2 G2:2', 'A2:2 A2:2',
      'D3:2 F3:2', 'A2:2 A2:2', 'D3:2 G2:2', 'A2:2 D3:2',
      'A2:2 D3:2', 'A2:2 D3:2', 'A2:2 C3:2', 'B2:2 A2:2',
      'D3:2 F3:2', 'A2:2 A2:2', 'D3:2 G2:2', 'A2:2 D3:2',
    ];
    return {
      format: 2,
      title: 'Ode to Joy',
      composer: 'Ludwig van Beethoven',
      tempo: 120,
      key,
      meter: { count: 4, unit: 4 },
      staves: [
        { name: 'Melody', clef: 'G', line: 2, muted: false },
        { name: 'Bass', clef: 'F', line: 4, muted: false },
      ],
      measures: melody.map((m, i) => ({ staves: [parse(m), parse(bass[i])] })),
    };
  }

  function emptyMeasure(score) {
    return { staves: score.staves.map(() => []) };
  }

  // ---------------- MEI export ----------------
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const ACC = { '-2': 'ff', '-1': 'f', 0: 'n', 1: 's', 2: 'x' };

  function abbr(name) {
    const w = String(name).trim();
    return w.length <= 4 ? w : w.slice(0, 3) + '.';
  }

  const isPianoPair = score => score.staves.length === 2 &&
    score.staves[0].clef === 'G' && score.staves[1].clef === 'F';

  // Notes of one voice in one bar -> layers of chords (see header comment).
  function layersFor(notes) {
    const groups = new Map();
    for (const n of notes) {
      const k = n.start + '|' + n.dur + '|' + n.dots;
      if (!groups.has(k)) groups.set(k, { start: n.start, len: ticks(n), dur: n.dur, dots: n.dots, notes: [] });
      groups.get(k).notes.push(n);
    }
    const sorted = [...groups.values()].sort((a, b) => a.start - b.start || b.len - a.len);
    const layers = [];
    for (const g of sorted) {
      let L = layers.find(l => l.end <= g.start);
      if (!L) { L = { end: 0, items: [] }; layers.push(L); }
      L.items.push(g);
      L.end = g.start + g.len;
    }
    return layers;
  }

  // opts.staves:   subset of voice indexes to export (zoom view)
  // opts.measures: subset of measure indexes to export (zoom view)
  // opts.idPrefix: prefix for xml:ids (the zoom view must not clash with the main score)
  // opts.noMeter:  hide the time signature
  function toMEI(score, opts = {}) {
    const prefix = opts.idPrefix || '';
    const only = opts.measures;
    const fifths = score.key;
    const cap = measureTicks(score);
    const keySig = fifths === 0 ? '0' : Math.abs(fifths) + (fifths > 0 ? 's' : 'f');
    const showMeter = !opts.noMeter && (!only || only[0] === 0);
    let out = '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.0">' +
      '<meiHead><fileDesc><titleStmt>';
    if (!only) {
      out += `<title>${esc(score.title || '')}</title>` +
        (score.composer ? `<respStmt><persName role="composer">${esc(score.composer)}</persName></respStmt>` : '');
    } else {
      out += '<title/>';
    }
    out += '</titleStmt><pubStmt/></fileDesc></meiHead><music><body><mdiv><score>';
    out += `<scoreDef midi.bpm="${score.tempo}">`;
    if (!only) {
      out += '<pgHead>' +
        `<rend halign="center" valign="top"><rend fontsize="large">${esc(score.title || '')}</rend></rend>` +
        (score.composer ? `<rend halign="right" valign="bottom">${esc(score.composer)}</rend>` : '') +
        '</pgHead>';
    }
    out += `<keySig sig="${keySig}"/>` +
      (showMeter ? `<meterSig count="${score.meter.count}" unit="${score.meter.unit}"/>` : '') +
      `<staffGrp symbol="${isPianoPair(score) ? 'brace' : 'bracket'}" bar.thru="true">`;
    const voices = score.staves.map((st, s) => s).filter(s => !opts.staves || opts.staves.includes(s));
    voices.forEach((s, k) => {
      const st = score.staves[s];
      const label = !only && score.staves.length > 1 && st.name
        ? `<label>${esc(st.name)}</label><labelAbbr>${esc(abbr(st.name))}</labelAbbr>` : '';
      out += `<staffDef n="${k + 1}" lines="5">${label}<clef shape="${st.clef}" line="${st.line}"/></staffDef>`;
    });
    out += '</staffGrp></scoreDef><section>';

    score.measures.forEach((m, mi) => {
      if (only && !only.includes(mi)) return;
      out += `<measure n="${mi + 1}" xml:id="${prefix}m${mi}">`;
      voices.forEach((s, k) => {
        const notes = m.staves[s];
        out += `<staff n="${k + 1}" xml:id="${prefix}st${mi}_${s}">`;
        // accidentals: walk the bar in time order across layers
        const state = {};
        const accOf = {};
        for (const n of [...notes].sort((a, b) => a.start - b.start || midiOf(a) - midiOf(b))) {
          const key = n.step + n.oct;
          const inForce = key in state ? state[key] : keyAlter(n.step, fifths);
          if (n.alter === inForce) accOf[n.id] = n.alter ? ` accid.ges="${ACC[n.alter]}"` : '';
          else { accOf[n.id] = ` accid="${ACC[n.alter]}"`; state[key] = n.alter; }
        }
        const layers = layersFor(notes);
        if (!layers.length) layers.push({ end: 0, items: [] });
        layers.forEach((L, li) => {
          out += `<layer n="${li + 1}">`;
          let pos = 0, gap = 0;
          const fill = to => {
            for (const d of durationsFor(to - pos)) {
              const dots = d.dots ? ` dots="1"` : '';
              out += li === 0
                ? `<rest xml:id="${prefix}r${mi}_${s}_${gap++}" dur="${d.dur}"${dots}/>`
                : `<space dur="${d.dur}"${dots}/>`;
            }
            pos = to;
          };
          for (const g of L.items) {
            if (g.start > pos) fill(g.start);
            const dots = g.dots ? ` dots="1"` : '';
            const noteXml = (n, withDur) =>
              `<note xml:id="${prefix}${n.id}" pname="${n.step.toLowerCase()}" oct="${n.oct}"` +
              (withDur ? ` dur="${g.dur}"${dots}` : '') + `${accOf[n.id]}/>`;
            if (g.notes.length === 1) out += noteXml(g.notes[0], true);
            else out += `<chord xml:id="${prefix}c${g.notes[0].id}" dur="${g.dur}"${dots}>${g.notes.map(n => noteXml(n, false)).join('')}</chord>`;
            pos = g.start + g.len;
          }
          if (pos < cap) fill(cap);
          out += '</layer>';
        });
        out += '</staff>';
      });
      out += '</measure>';
    });
    out += '</section></score></mdiv></body></music></mei>';
    return out;
  }

  // ---------------- Voices ----------------
  const CLEFS = { G: { clef: 'G', line: 2 }, F: { clef: 'F', line: 4 } };
  const PRESETS = [
    { name: 'Soprano', clef: 'G' }, { name: 'Alto', clef: 'G' },
    { name: 'Tenor', clef: 'F' }, { name: 'Bass', clef: 'F' },
  ];

  // Next sensible name/clef for a new voice: SATB names first, then "Voice N".
  function nextVoicePreset(score) {
    const used = new Set(score.staves.map(v => v.name));
    const p = PRESETS.find(p => !used.has(p.name));
    if (p) return p;
    let n = score.staves.length + 1;
    while (used.has('Voice ' + n)) n++;
    return { name: 'Voice ' + n, clef: 'G' };
  }

  function addVoice(score, preset) {
    const sc = clone(score);
    const p = preset || nextVoicePreset(sc);
    sc.staves.push({ name: p.name, ...CLEFS[p.clef], muted: false });
    sc.measures.forEach(m => m.staves.push([]));
    return { score: sc, voice: sc.staves.length - 1 };
  }

  function removeVoice(score, v) {
    if (score.staves.length <= 1) return { error: 'You need at least one voice' };
    const sc = clone(score);
    sc.staves.splice(v, 1);
    sc.measures.forEach(m => m.staves.splice(v, 1));
    return { score: sc };
  }

  function moveVoice(score, v, dir) {
    const to = v + dir;
    if (to < 0 || to >= score.staves.length) return { score };
    const sc = clone(score);
    const swap = arr => { const t = arr[v]; arr[v] = arr[to]; arr[to] = t; };
    swap(sc.staves);
    sc.measures.forEach(m => swap(m.staves));
    return { score: sc, voice: to };
  }

  function updateVoice(score, v, changes) {
    const sc = clone(score);
    const st = sc.staves[v];
    if (changes.clef) Object.assign(st, CLEFS[changes.clef]);
    if ('name' in changes) st.name = String(changes.name).slice(0, 40);
    if ('muted' in changes) st.muted = !!changes.muted;
    return { score: sc };
  }

  // Saved scores from earlier versions -> current shape.
  function normalize(score) {
    if (!score || !Array.isArray(score.staves) || !Array.isArray(score.measures)) return score;
    score.staves.forEach((st, i) => {
      if (!st.name) st.name = st.label === 'Treble' ? 'Melody' : (st.label || 'Voice ' + (i + 1));
      delete st.label;
      if (st.muted === undefined) st.muted = false;
    });
    if (score.format !== 2) {
      // format 1: bars were sequences of notes AND rests -> independent notes
      score.measures.forEach(m => {
        m.staves = m.staves.map(evs => {
          let t = 0;
          const notes = [];
          for (const ev of evs) {
            if (!ev.rest) notes.push({ id: ev.id, start: t, dur: ev.dur, dots: ev.dots ? 1 : 0, step: ev.step, oct: ev.oct, alter: ev.alter });
            t += ticks(ev);
          }
          return sortBar(notes);
        });
      });
      score.format = 2;
    }
    return score;
  }

  // ---------------- Lookup ----------------
  // note id -> { m, s, i }
  function indexIds(score) {
    const map = new Map();
    score.measures.forEach((m, mi) => m.staves.forEach((notes, s) =>
      notes.forEach((n, i) => map.set(n.id, { m: mi, s, i }))));
    return map;
  }

  // The selected note, or undefined for an empty-spot selection.
  const get = (score, sel) => sel && sel.i >= 0 ? score.measures[sel.m].staves[sel.s][sel.i] : undefined;

  const selOfId = (score, id, fallback) => indexIds(score).get(id) || fallback;

  function clampSel(score, sel) {
    const m = Math.min(Math.max(0, sel.m), score.measures.length - 1);
    const s = Math.min(Math.max(0, sel.s), score.staves.length - 1);
    const notes = score.measures[m].staves[s];
    if (!notes.length) return { m, s, i: -1, t: Math.min(sel.t || 0, measureTicks(score) - 1) };
    if (sel.i < 0) return { m, s, i: -1, t: sel.t || 0 };
    return { m, s, i: Math.min(sel.i, notes.length - 1) };
  }

  // Position (ticks in bar) of the selection: note start, or the cursor.
  const selTime = (score, sel) => { const n = get(score, sel); return n ? n.start : (sel.t || 0); };

  // Next/previous note on the same voice, crossing bar lines. An empty bar
  // is a stop of its own (so notes can be added there).
  function step(score, sel, dir) {
    let { m, s, i } = sel;
    const notesAt = mm => score.measures[mm].staves[s];
    if (i >= 0) {
      i += dir;
      if (i >= 0 && i < notesAt(m).length) return { m, s, i };
    }
    m += dir;
    if (m < 0 || m >= score.measures.length) return sel;
    const n = notesAt(m).length;
    if (!n) return { m, s, i: -1, t: 0 };
    return { m, s, i: dir > 0 ? 0 : n - 1 };
  }

  // Nearest note in time on another voice (same bar).
  function switchStaff(score, sel, s) {
    const t = selTime(score, sel);
    const other = score.measures[sel.m].staves[s];
    if (!other.length) return { m: sel.m, s, i: -1, t };
    let best = 0;
    other.forEach((n, k) => { if (Math.abs(n.start - t) < Math.abs(other[best].start - t)) best = k; });
    return { m: sel.m, s, i: best };
  }

  // ---------------- Edits (each returns { score, sel } or { error }) ----------------
  // Apply fn to a copy of the selected note, keep the bar sorted, and
  // keep the selection on that same note.
  function editNote(score, sel, fn) {
    const sc = clone(score);
    const notes = sc.measures[sel.m].staves[sel.s];
    const n = notes[sel.i];
    if (!n) return { error: 'Select a note first' };
    const err = fn(n, sc);
    if (err) return { error: err };
    sortBar(notes);
    return { score: sc, sel: { m: sel.m, s: sel.s, i: notes.indexOf(n) } };
  }

  function setPitch(score, sel, step_, oct, alter) {
    return editNote(score, sel, n => { Object.assign(n, { step: step_, oct, alter }); });
  }

  function setMidi(score, sel, midi) {
    const p = spell(midi, score.key);
    if (sel.i < 0) return addNoteAt(score, sel, selTime(score, sel), 4, 0, p);
    return setPitch(score, sel, p.step, p.oct, p.alter);
  }

  // Default pitch for a new note: the nearest earlier note on the same
  // voice, else the middle line of its clef.
  function defaultPitch(score, sel) {
    const t = selTime(score, sel);
    for (let m = sel.m; m >= 0; m--) {
      const notes = score.measures[m].staves[sel.s].filter(n => m < sel.m || n.start <= t);
      if (notes.length) { const n = notes[notes.length - 1]; return { step: n.step, oct: n.oct, alter: n.alter }; }
    }
    return score.staves[sel.s].clef === 'F'
      ? { step: 'D', oct: 3, alter: keyAlter('D', score.key) }
      : { step: 'B', oct: 4, alter: keyAlter('B', score.key) };
  }

  function addNoteAt(score, sel, start, dur, dots, pitch) {
    const cap = measureTicks(score);
    const len = (TPW / dur) * (dots ? 1.5 : 1);
    const sc = clone(score);
    let m = sel.m;
    if (start + len > cap) {
      // doesn't fit after the selected note: start of the next bar
      m++; start = 0;
      if (len > cap) return { error: "That length doesn't fit in a bar" };
    }
    while (m >= sc.measures.length) sc.measures.push(emptyMeasure(sc));
    const p = pitch || defaultPitch(score, sel);
    const n = mkNote(start, dur, dots, p.step, p.oct, p.alter);
    const notes = sc.measures[m].staves[sel.s];
    notes.push(n);
    sortBar(notes);
    return { score: sc, sel: { m, s: sel.s, i: notes.indexOf(n) } };
  }

  // "+ Note": right after the selected note (same length and pitch), or at
  // the cursor of an empty spot.
  function addNoteAfter(score, sel) {
    const n = get(score, sel);
    if (!n) return addNoteAt(score, sel, sel.t || 0, 4, 0);
    return addNoteAt(score, sel, n.start + ticks(n), n.dur, n.dots, { step: n.step, oct: n.oct, alter: n.alter });
  }

  // "+ Chord": a third above the selected note, same time and length.
  function addChordNote(score, sel) {
    const n = get(score, sel);
    if (!n) return addNoteAfter(score, sel);
    const p = shifted(n, 2, score.key);
    return addNoteAt(score, sel, n.start, n.dur, n.dots, p);
  }

  function deleteNote(score, sel) {
    const n = get(score, sel);
    if (!n) return { error: 'Select a note first' };
    const sc = clone(score);
    const notes = sc.measures[sel.m].staves[sel.s];
    notes.splice(sel.i, 1);
    if (!notes.length) return { score: sc, sel: { m: sel.m, s: sel.s, i: -1, t: n.start } };
    return { score: sc, sel: { m: sel.m, s: sel.s, i: Math.min(sel.i, notes.length - 1) } };
  }

  // Pitch `steps` staff positions away (diatonic, following the key).
  function shifted(n, steps, fifths) {
    let idx = STEPS.indexOf(n.step) + steps;
    let oct = n.oct + Math.floor(idx / 7);
    idx = ((idx % 7) + 7) % 7;
    if (oct < 0) { oct = 0; idx = 0; }
    if (oct > 8) { oct = 8; idx = 0; }
    const st = STEPS[idx];
    return { step: st, oct, alter: steps ? keyAlter(st, fifths) : n.alter };
  }

  function shiftPitch(score, sel, steps) {
    const n = get(score, sel);
    if (!n) return { error: 'Select a note first' };
    if (!steps) return { score, sel };
    const p = shifted(n, steps, score.key);
    return setPitch(score, sel, p.step, p.oct, p.alter);
  }

  function nudge(score, sel, dir) { return shiftPitch(score, sel, dir); }

  function setAccidental(score, sel, alter) {
    const n = get(score, sel);
    if (!n) return { error: 'Select a note first' };
    return setPitch(score, sel, n.step, n.oct, alter);
  }

  // Changing a note's length never touches other notes.
  function setDuration(score, sel, dur, dots) {
    const cap = measureTicks(score);
    return editNote(score, sel, n => {
      const len = (TPW / dur) * (dots ? 1.5 : 1);
      if (n.start + len > cap) return "That length doesn't fit in this bar";
      n.dur = dur; n.dots = dots ? 1 : 0;
    });
  }

  // Free move: `steps` staff positions up/down and `dt` ticks in time
  // (may cross bar lines). The note keeps its length; it stays inside a bar.
  function moveNote(score, sel, steps, dt) {
    const n = get(score, sel);
    if (!n) return { error: 'Select a note first' };
    const cap = measureTicks(score);
    const len = ticks(n);
    let abs = sel.m * cap + n.start + dt;
    abs = Math.max(0, Math.min(abs, score.measures.length * cap - len));
    let m = Math.floor(abs / cap);
    let start = abs - m * cap;
    if (start + len > cap) {
      // would straddle a bar line: snap to whichever bar holds most of it
      if (start + len / 2 > cap && m + 1 < score.measures.length) { m++; start = 0; } else start = cap - len;
    }
    const p = shifted(n, steps, score.key);
    const sc = clone(score);
    const src = sc.measures[sel.m].staves[sel.s];
    const moved = { ...src[sel.i], ...p, start };
    src.splice(sel.i, 1);
    const dst = sc.measures[m].staves[sel.s];
    dst.push(moved);
    sortBar(dst);
    return { score: sc, sel: { m, s: sel.s, i: dst.indexOf(moved) } };
  }

  function addMeasureAfter(score, sel) {
    const sc = clone(score);
    sc.measures.splice(sel.m + 1, 0, emptyMeasure(sc));
    return { score: sc, sel: { m: sel.m + 1, s: sel.s, i: -1, t: 0 } };
  }

  function deleteMeasure(score, sel) {
    if (score.measures.length <= 1) return { error: 'The piece needs at least one bar' };
    const sc = clone(score);
    sc.measures.splice(sel.m, 1);
    return { score: sc, sel: clampSel(sc, { m: sel.m, s: sel.s, i: 0 }) };
  }

  function duplicateMeasure(score, sel) {
    const sc = clone(score);
    const copy = clone(sc.measures[sel.m]);
    copy.staves.forEach(notes => notes.forEach(n => { n.id = newId(); }));
    sc.measures.splice(sel.m + 1, 0, copy);
    return { score: sc, sel: clampSel(sc, { ...sel, m: sel.m + 1 }) };
  }

  // ---------------- Motifs ----------------
  const stripNote = n => ({ dur: n.dur, dots: n.dots, step: n.step, oct: n.oct, alter: n.alter });

  // Picked note ids -> a motif: the notes with their times relative to the
  // earliest one, per voice (top picked voice = 0).
  function extractMotif(score, ids) {
    const cap = measureTicks(score);
    const picked = [];
    score.measures.forEach((m, mi) => m.staves.forEach((notes, s) => notes.forEach(n => {
      if (ids.has(n.id)) picked.push({ s, abs: mi * cap + n.start, n });
    })));
    if (!picked.length) return { error: 'Nothing selected' };
    const t0 = Math.min(...picked.map(p => p.abs));
    const top = Math.min(...picked.map(p => p.s));
    const voices = [];
    for (const p of picked) {
      const rel = p.s - top;
      let v = voices.find(x => x.rel === rel);
      if (!v) { v = { rel, clef: score.staves[p.s].clef, name: score.staves[p.s].name, notes: [] }; voices.push(v); }
      v.notes.push({ at: p.abs - t0, ...stripNote(p.n) });
    }
    voices.sort((a, b) => a.rel - b.rel);
    const length = Math.max(...picked.map(p => p.abs - t0 + ticks(p.n)));
    return { motif: { format: 2, key: score.key, meter: { ...score.meter }, voices, length, notes: picked.length } };
  }

  // Older bank entries (format 1: sequences with rests) -> format 2.
  function normalizeMotif(motif) {
    if (motif.format === 2) return motif;
    const voices = motif.voices.map(v => {
      let t = v.offset || 0;
      const notes = [];
      for (const e of v.events) {
        if (!e.rest) notes.push({ at: t, dur: e.dur, dots: e.dots, step: e.step, oct: e.oct, alter: e.alter });
        t += ticks(e);
      }
      return { rel: v.rel, clef: v.clef, name: v.name, notes };
    });
    return { ...motif, format: 2, voices };
  }

  // Paste a motif with its earliest note at the selected note/spot (top
  // motif voice -> selected voice). opts.replace (default): the notes
  // underneath — in the time span each motif voice covers — are removed
  // first, so nothing overlaps. With replace: false the notes are added.
  // Returns { score, sel, ids } (ids = the pasted notes) or { error }.
  function pasteMotif(score, sel, motif, opts = {}) {
    motif = normalizeMotif(motif);
    const replace = opts.replace !== false;
    const maxRel = Math.max(...motif.voices.map(v => v.rel));
    if (sel.s + maxRel >= score.staves.length) {
      return { error: `This motif needs ${maxRel + 1} voices from here down` };
    }
    const cap = measureTicks(score);
    const sc = clone(score);
    const T = sel.m * cap + selTime(score, sel);
    while (sc.measures.length * cap < T + motif.length) sc.measures.push(emptyMeasure(sc));
    const placed = [];
    for (const v of motif.voices) {
      if (!v.notes.length) continue;
      for (const x of v.notes) {
        const abs = T + x.at, m = Math.floor(abs / cap), start = abs - m * cap;
        if (start + ticks(x) > cap) return { error: "Doesn't fit here: a note would cross a bar line" };
      }
      const s = sel.s + v.rel;
      if (replace) {
        const from = T + Math.min(...v.notes.map(x => x.at));
        const to = T + Math.max(...v.notes.map(x => x.at + ticks(x)));
        sc.measures.forEach((mm, mi) => {
          mm.staves[s] = mm.staves[s].filter(n => {
            const a = mi * cap + n.start, b = a + ticks(n);
            return b <= from || a >= to;          // keep only notes outside the span
          });
        });
      }
      for (const x of v.notes) {
        const abs = T + x.at, m = Math.floor(abs / cap), start = abs - m * cap;
        const n = mkNote(start, x.dur, x.dots, x.step, x.oct, x.alter);
        sc.measures[m].staves[s].push(n);
        placed.push({ n, rel: v.rel, at: x.at });
      }
    }
    sc.measures.forEach(m => m.staves.forEach(sortBar));
    const first = placed.filter(p => p.rel === 0).sort((a, b) => a.at - b.at)[0] || placed[0];
    return { score: sc, sel: first ? selOfId(sc, first.n.id, sel) : sel, ids: placed.map(p => p.n.id) };
  }

  // Move bar `from` to position `to` (0-based); the bars in between shift.
  function moveMeasure(score, from, to) {
    const n = score.measures.length;
    to = Math.max(0, Math.min(n - 1, to));
    if (from === to) return { score };
    const sc = clone(score);
    const [bar_] = sc.measures.splice(from, 1);
    sc.measures.splice(to, 0, bar_);
    return { score: sc, moved: to };
  }

  function clearEvents(score, ids) {
    const sc = clone(score);
    sc.measures.forEach(m => { m.staves = m.staves.map(notes => notes.filter(n => !ids.has(n.id))); });
    return { score: sc };
  }

  // A small stand-alone score for previewing a motif.
  function motifPreviewScore(motif) {
    motif = normalizeMotif(motif);
    const cap = Math.max(motif.length, 1);
    const unit = 4, count = Math.ceil(cap / 16);
    return {
      format: 2, title: '', composer: '', tempo: 120, key: motif.key, meter: { count, unit },
      staves: motif.voices.map(v => ({ name: v.name, clef: v.clef, line: v.clef === 'F' ? 4 : 2, muted: false })),
      measures: [{ staves: motif.voices.map(v => sortBar(v.notes.map(x => mkNote(x.at, x.dur, x.dots, x.step, x.oct, x.alter)))) }],
    };
  }

  // ---------------- Song Quest helpers ----------------
  // Major-key tonic for a key signature (fifths): letter + alter.
  function tonicOf(fifths) {
    const letters = fifths >= 0 ? ['C', 'G', 'D', 'A', 'E', 'B', 'F', 'C'] : ['C', 'F', 'B', 'E', 'A', 'D', 'G', 'C'];
    const step_ = letters[Math.min(7, Math.abs(fifths))];
    return { step: step_, alter: keyAlter(step_, fifths) };
  }

  // An empty 8-bar song for the quest: C major, melody + bass.
  function newQuestScore(questId) {
    const sc = {
      format: 2, questId, title: 'My Song', composer: '', tempo: 100, key: 0,
      meter: { count: 4, unit: 4 },
      staves: [
        { name: 'Melody', clef: 'G', line: 2, muted: false },
        { name: 'Bass', clef: 'F', line: 4, muted: false },
      ],
      measures: [],
    };
    for (let k = 0; k < 8; k++) sc.measures.push(emptyMeasure(sc));
    return sc;
  }

  // Bass voice = the lowest voice with a bass clef (else the last voice).
  function bassVoiceOf(score) {
    for (let s = score.staves.length - 1; s >= 0; s--) if (score.staves[s].clef === 'F') return s;
    return score.staves.length - 1;
  }

  // Power-up "Bass Buddy": two half-note roots under bar m that fit the
  // melody (I, IV or V chord containing the melody note on beats 1 and 3).
  function bassBuddy(score, m, melody = 0) {
    const bass = bassVoiceOf(score);
    if (bass === melody) return { error: 'Add a bass voice first' };
    const tonic = tonicOf(score.key);
    const ti = STEPS.indexOf(tonic.step);
    const degree = st => (STEPS.indexOf(st) - ti + 7) % 7;
    const mel = score.measures[m].staves[melody];
    const out = [];
    for (const t of [0, 32]) {
      const sounding = mel.filter(n => n.start <= t && n.start + ticks(n) > t);
      const before = mel.filter(n => n.start <= t);
      const ref = sounding[sounding.length - 1] || before[before.length - 1] || mel[0];
      let root = tonic.step;
      if (ref) {
        for (const k of [0, 2, 4]) {          // the note as root, third or fifth
          const cand = STEPS[(STEPS.indexOf(ref.step) - k + 7) % 7];
          if ([0, 3, 4].includes(degree(cand))) { root = cand; break; }
        }
      }
      const oct = ['A', 'B'].includes(root) ? 2 : 3;
      out.push(mkNote(t, 2, 0, root, oct, keyAlter(root, score.key)));
    }
    const sc = clone(score);
    sc.measures[m].staves[bass] = sortBar(out);
    return { score: sc, sel: { m, s: bass, i: 0 } };
  }

  // Power-up "Harmonizer": every lone note in bar m of voice s gets a
  // third below, making chords.
  function harmonizeBar(score, m, s) {
    const sc = clone(score);
    const notes = sc.measures[m].staves[s];
    if (!notes.length) return { error: 'This bar has no notes to harmonize yet' };
    const extra = [];
    for (const n of notes) {
      const partners = notes.filter(o => o !== n && o.start === n.start && o.dur === n.dur && o.dots === n.dots);
      if (partners.length) continue;
      const p = shifted(n, -2, sc.key);
      extra.push(mkNote(n.start, n.dur, n.dots, p.step, p.oct, p.alter));
    }
    if (!extra.length) return { error: 'Every note here is already in a chord' };
    notes.push(...extra);
    sortBar(notes);
    return { score: sc, sel: { m, s, i: 0 } };
  }

  // Power-up "Echo": copy bar m (all voices) into the next bar.
  function echoBar(score, m) {
    const sc = clone(score);
    const copy = clone(sc.measures[m]);
    copy.staves.forEach(notes => notes.forEach(n => { n.id = newId(); }));
    if (m + 1 < sc.measures.length) sc.measures[m + 1] = copy;
    else sc.measures.push(copy);
    return { score: sc, sel: clampSel(sc, { m: m + 1, s: 0, i: 0 }) };
  }

  // Sanity check used when loading saved data.
  function isValid(score) {
    try {
      if (!score || score.format !== 2 || !Array.isArray(score.measures) || !score.measures.length) return false;
      const cap = measureTicks(score);
      return score.measures.every(m => m.staves.length === score.staves.length &&
        m.staves.every(notes => notes.every(n => VALID_DUR.has(n.dur + '/' + (n.dots ? 1 : 0)) &&
          n.start >= 0 && n.start + ticks(n) <= cap && STEP_SEMI[n.step] !== undefined)));
    } catch (e) { return false; }
  }

  global.ScoreModel = {
    TPW, STEPS, ticks, measureTicks, keyAlter, midiOf, spell, durationsFor, layersFor,
    sampleScore, emptyMeasure, toMEI, indexIds, get, selTime, clampSel, step, switchStaff,
    setPitch, setMidi, nudge, shiftPitch, setAccidental, setDuration, moveNote,
    addNoteAt, addNoteAfter, addChordNote, deleteNote,
    addMeasureAfter, deleteMeasure, duplicateMeasure, isValid, clone,
    addVoice, removeVoice, moveVoice, updateVoice, nextVoicePreset, normalize,
    extractMotif, pasteMotif, clearEvents, motifPreviewScore, normalizeMotif, moveMeasure,
    tonicOf, newQuestScore, bassVoiceOf, bassBuddy, harmonizeBar, echoBar,
    mkNote, sortBar, shifted, newId,
  };
})(typeof window !== 'undefined' ? window : globalThis);
