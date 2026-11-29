// Score model, MEI export and editing operations.
// Pure functions: no DOM, no audio. Every edit returns a NEW score object,
// which makes undo/redo a simple list of snapshots.
//
// Score shape:
// {
//   title, composer, tempo,            // tempo in quarter notes per minute
//   key: 2,                            // fifths: 2 = D major, -1 = F major
//   meter: { count: 4, unit: 4 },
//   staves: [{ name: 'Melody', clef: 'G', line: 2, muted: false }, ...],   // one per voice
//   measures: [ { staves: [ [event, ...], [event, ...] ] } ]
// }
// event: { id, rest: true|false, dur: 1|2|4|8|16, dots: 0|1, step: 'C'..'B', oct, alter: -1|0|1 }

(function (global) {
  'use strict';

  const TPW = 64;                                   // ticks per whole note
  const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
  const STEP_SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
  const FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];
  // Standard durations, largest first (used to fill gaps with rests).
  const DUR_TABLE = [[1, 0], [2, 1], [2, 0], [4, 1], [4, 0], [8, 1], [8, 0], [16, 1], [16, 0]];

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

  function midiOf(ev) {
    return 12 * (ev.oct + 1) + STEP_SEMI[ev.step] + ev.alter;
  }

  // MIDI number -> spelled pitch. Black keys use sharps in sharp/natural
  // keys and flats in flat keys.
  function spell(midi, fifths) {
    const oct = Math.floor(midi / 12) - 1;
    const pc = ((midi % 12) + 12) % 12;
    const natural = STEPS.find(s => STEP_SEMI[s] === pc);
    if (natural) return { step: natural, oct, alter: 0 };
    if (fifths < 0) {
      const up = STEPS.find(s => STEP_SEMI[s] === pc + 1);
      return { step: up, oct, alter: -1 };
    }
    const down = STEPS.find(s => STEP_SEMI[s] === pc - 1);
    return { step: down, oct, alter: 1 };
  }

  // Fill `t` ticks with standard rest values, largest first.
  function restsFor(t) {
    const out = [];
    for (const [dur, dots] of DUR_TABLE) {
      const v = (TPW / dur) * (dots ? 1.5 : 1);
      while (t >= v) { out.push({ id: newId(), rest: true, dur, dots }); t -= v; }
    }
    return out;
  }

  function note(step, oct, dur, dots, fifths, alter) {
    return { id: newId(), rest: false, dur, dots: dots || 0, step, oct,
      alter: alter === undefined ? keyAlter(step, fifths) : alter };
  }

  // ---------------- Sample: Ode to Joy (Beethoven), grand staff ----------------
  function sampleScore() {
    const key = 2;   // D major
    // Compact notation: "F4" = F octave 4 quarter; suffix ":2" half, ":8" eighth, "." dotted.
    const parse = bar => bar.trim().split(/\s+/).map(tok => {
      const m = /^([A-G])(\d)(?::(\d+))?(\.)?$/.exec(tok);
      return note(m[1], +m[2], m[3] ? +m[3] : 4, m[4] ? 1 : 0, key);
    });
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
    return { staves: score.staves.map(() => restsFor(measureTicks(score))) };
  }

  // ---------------- MEI export ----------------
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const ACC = { '-2': 'ff', '-1': 'f', 0: 'n', 1: 's', 2: 'x' };

  // opts.staves: subset of voice indexes to export (for the zoom view)
  // opts.measures: subset of measure indexes to export (for the zoom view)
  // opts.idPrefix: prefix for xml:ids (the zoom view must not clash with the main score)
  function toMEI(score, opts = {}) {
    const prefix = opts.idPrefix || '';
    const only = opts.measures;
    const fifths = score.key;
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
        const events = m.staves[s];
        out += `<staff n="${k + 1}" xml:id="${prefix}st${mi}_${s}"><layer n="1">`;
        const state = {};   // accidentals in force in this bar: "F4" -> alter
        const inForce = (step, oct) => {
          const k = step + oct;
          return k in state ? state[k] : keyAlter(step, fifths);
        };
        for (const ev of events) {
          const dots = ev.dots ? ` dots="${ev.dots}"` : '';
          if (ev.rest) {
            out += `<rest xml:id="${prefix}${ev.id}" dur="${ev.dur}"${dots}/>`;
            continue;
          }
          let acc = '';
          if (ev.alter === inForce(ev.step, ev.oct)) {
            if (ev.alter) acc = ` accid.ges="${ACC[ev.alter]}"`;
          } else {
            acc = ` accid="${ACC[ev.alter]}"`;
            state[ev.step + ev.oct] = ev.alter;
          }
          out += `<note xml:id="${prefix}${ev.id}" pname="${ev.step.toLowerCase()}" oct="${ev.oct}" dur="${ev.dur}"${dots}${acc}/>`;
        }
        out += '</layer></staff>';
      });
      out += '</measure>';
    });
    out += '</section></score></mdiv></body></music></mei>';
    return out;
  }

  function abbr(name) {
    const w = String(name).trim();
    return w.length <= 4 ? w : w.slice(0, 3) + '.';
  }

  const isPianoPair = score => score.staves.length === 2 &&
    score.staves[0].clef === 'G' && score.staves[1].clef === 'F';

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
    sc.measures.forEach(m => m.staves.push(restsFor(measureTicks(sc))));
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

  // Older saved scores (before voices) -> current shape.
  function normalize(score) {
    if (!score || !Array.isArray(score.staves)) return score;
    score.staves.forEach((st, i) => {
      if (!st.name) st.name = st.label === 'Treble' ? 'Melody' : (st.label || 'Voice ' + (i + 1));
      delete st.label;
      if (st.muted === undefined) st.muted = false;
    });
    return score;
  }

  // ---------------- Lookup ----------------
  // id -> { m, s, i }
  function indexIds(score) {
    const map = new Map();
    score.measures.forEach((m, mi) => m.staves.forEach((evs, s) =>
      evs.forEach((ev, i) => map.set(ev.id, { m: mi, s, i }))));
    return map;
  }

  const get = (score, sel) => score.measures[sel.m].staves[sel.s][sel.i];

  function clampSel(score, sel) {
    const m = Math.min(Math.max(0, sel.m), score.measures.length - 1);
    const s = Math.min(Math.max(0, sel.s), score.staves.length - 1);
    const evs = score.measures[m].staves[s];
    return { m, s, i: Math.min(Math.max(0, sel.i), evs.length - 1) };
  }

  // Next/previous event on the same staff, crossing bar lines.
  function step(score, sel, dir) {
    let { m, s, i } = sel;
    i += dir;
    if (i < 0) {
      if (m === 0) return sel;
      m--; i = score.measures[m].staves[s].length - 1;
    } else if (i >= score.measures[m].staves[s].length) {
      if (m === score.measures.length - 1) return sel;
      m++; i = 0;
    }
    return { m, s, i };
  }

  // Same moment in time on another staff.
  function switchStaff(score, sel, s) {
    const evs = score.measures[sel.m].staves[sel.s];
    let t = 0;
    for (let k = 0; k < sel.i; k++) t += ticks(evs[k]);
    const other = score.measures[sel.m].staves[s];
    let pos = 0, best = 0;
    for (let k = 0; k < other.length; k++) {
      if (pos <= t) best = k;
      pos += ticks(other[k]);
    }
    return { m: sel.m, s, i: best };
  }

  // ---------------- Edits (each returns { score, sel } or { error }) ----------------
  function setPitch(score, sel, step_, oct, alter) {
    const sc = clone(score);
    const ev = get(sc, sel);
    Object.assign(ev, { rest: false, step: step_, oct, alter });
    return { score: sc, sel };
  }

  function setMidi(score, sel, midi) {
    const p = spell(midi, score.key);
    return setPitch(score, sel, p.step, p.oct, p.alter);
  }

  // Default pitch when a rest becomes a note: the nearest earlier note on
  // the same staff, else the staff's middle line.
  function defaultPitch(score, sel) {
    let cur = sel;
    for (let n = 0; n < 200; n++) {
      const prev = step(score, cur, -1);
      if (prev === cur || (prev.m === cur.m && prev.i === cur.i)) break;
      const ev = get(score, prev);
      if (!ev.rest) return { step: ev.step, oct: ev.oct, alter: ev.alter };
      cur = prev;
    }
    return score.staves[sel.s].clef === 'F'
      ? { step: 'D', oct: 3, alter: keyAlter('D', score.key) }
      : { step: 'B', oct: 4, alter: keyAlter('B', score.key) };
  }

  function toNote(score, sel) {
    const ev = get(score, sel);
    if (!ev.rest) return { score, sel };
    const p = defaultPitch(score, sel);
    return setPitch(score, sel, p.step, p.oct, p.alter);
  }

  function toRest(score, sel) {
    const sc = clone(score);
    const ev = get(sc, sel);
    ev.rest = true;
    delete ev.step; delete ev.oct; delete ev.alter;
    return { score: sc, sel };
  }

  // Move one staff position (diatonic step) up or down.
  function nudge(score, sel, dir) {
    const ev = get(score, sel);
    if (ev.rest) return toNote(score, sel);
    let idx = STEPS.indexOf(ev.step) + dir, oct = ev.oct;
    if (idx > 6) { idx = 0; oct++; }
    if (idx < 0) { idx = 6; oct--; }
    if (oct < 0 || oct > 8) return { score, sel };
    const st = STEPS[idx];
    return setPitch(score, sel, st, oct, keyAlter(st, score.key));
  }

  // Move a note `steps` staff positions from where it is now (used while
  // dragging). A rest becomes a note at the default pitch first.
  function shiftPitch(score, sel, steps) {
    const ev = get(score, sel);
    const p = ev.rest ? defaultPitch(score, sel) : ev;
    if (!ev.rest && !steps) return { score, sel };
    let idx = STEPS.indexOf(p.step) + steps;
    let oct = p.oct + Math.floor(idx / 7);
    idx = ((idx % 7) + 7) % 7;
    if (oct < 0) { oct = 0; idx = 0; }
    if (oct > 8) { oct = 8; idx = 0; }
    const st = STEPS[idx];
    // Keep a written accidental only when the note didn't move.
    const alter = steps ? keyAlter(st, score.key) : p.alter;
    return setPitch(score, sel, st, oct, alter);
  }

  // Swap an event with its neighbour in the bar (dir -1 earlier, +1 later).
  function swapEvent(score, sel, dir) {
    const evs = score.measures[sel.m].staves[sel.s];
    const j = sel.i + dir;
    if (j < 0 || j >= evs.length) return { score, sel };
    const sc = clone(score);
    const list = sc.measures[sel.m].staves[sel.s];
    const t = list[sel.i]; list[sel.i] = list[j]; list[j] = t;
    return { score: sc, sel: { ...sel, i: j } };
  }

  function setAccidental(score, sel, alter) {
    const ev = get(score, sel);
    if (ev.rest) return { error: 'Choose a note first (this is a rest)' };
    return setPitch(score, sel, ev.step, ev.oct, alter);
  }

  // Overwrite-style duration change: the bar always stays full.
  // Shorter -> the gap after the note is filled with rests.
  // Longer  -> the note takes over the time of the following events.
  function setDuration(score, sel, dur, dots) {
    const sc = clone(score);
    const evs = sc.measures[sel.m].staves[sel.s];
    const cur = evs[sel.i];
    const newT = (TPW / dur) * (dots ? 1.5 : 1);
    const starts = [];
    let pos = 0;
    for (const ev of evs) { starts.push(pos); pos += ticks(ev); }
    const cap = measureTicks(sc);
    const start = starts[sel.i];
    if (start + newT > cap) return { error: "That length doesn't fit in this bar" };
    cur.dur = dur; cur.dots = dots ? 1 : 0;
    const cutoff = start + newT;
    const out = evs.slice(0, sel.i);
    out.push(cur);
    pos = cutoff;
    for (let j = sel.i + 1; j < evs.length; j++) {
      const s = starts[j], e = s + ticks(evs[j]);
      if (e <= cutoff) continue;                          // swallowed
      if (s < cutoff) { out.push(...restsFor(e - cutoff)); pos = e; continue; }  // cut in two
      if (s > pos) out.push(...restsFor(s - pos));
      out.push(evs[j]); pos = e;
    }
    if (pos < cap) out.push(...restsFor(cap - pos));
    sc.measures[sel.m].staves[sel.s] = out;
    return { score: sc, sel };
  }

  function addMeasureAfter(score, sel) {
    const sc = clone(score);
    sc.measures.splice(sel.m + 1, 0, emptyMeasure(sc));
    return { score: sc, sel: { m: sel.m + 1, s: sel.s, i: 0 } };
  }

  function deleteMeasure(score, sel) {
    if (score.measures.length <= 1) return { error: 'The piece needs at least one bar' };
    const sc = clone(score);
    sc.measures.splice(sel.m, 1);
    return { score: sc, sel: clampSel(sc, { m: sel.m, s: sel.s, i: 0 }) };
  }

  // ---------------- Copy / motifs ----------------
  function duplicateMeasure(score, sel) {
    const sc = clone(score);
    const copy = clone(sc.measures[sel.m]);
    copy.staves.forEach(evs => evs.forEach(e => { e.id = newId(); }));
    sc.measures.splice(sel.m + 1, 0, copy);
    return { score: sc, sel: { ...sel, m: sel.m + 1 } };
  }

  // All events of one voice on an absolute timeline (ticks from the start).
  function absEvents(score, s) {
    const cap = measureTicks(score);
    const out = [];
    score.measures.forEach((m, mi) => {
      let t = mi * cap;
      m.staves[s].forEach((ev, i) => {
        const len = ticks(ev);
        out.push({ m: mi, i, start: t, end: t + len, ev });
        t += len;
      });
    });
    return out;
  }

  const stripEv = ev => ev.rest
    ? { rest: true, dur: ev.dur, dots: ev.dots }
    : { rest: false, dur: ev.dur, dots: ev.dots, step: ev.step, oct: ev.oct, alter: ev.alter };

  // Picked event ids -> a motif. For each voice with picked events, the
  // motif keeps everything from its first to its last picked event (so the
  // rhythm, including rests in between, is preserved), and remembers where
  // that voice starts relative to the earliest voice.
  function extractMotif(score, ids) {
    const byVoice = [];
    score.staves.forEach((v, s) => {
      const picked = absEvents(score, s).filter(e => ids.has(e.ev.id));
      if (picked.length) byVoice.push({ s, picked });
    });
    if (!byVoice.length) return { error: 'Nothing selected' };
    const t0 = Math.min(...byVoice.map(v => v.picked[0].start));
    const top = byVoice[0].s;
    const voices = byVoice.map(({ s, picked }) => {
      const a = picked[0].start, b = picked[picked.length - 1].end;
      const events = absEvents(score, s).filter(e => e.start >= a && e.end <= b).map(e => stripEv(e.ev));
      return { rel: s - top, offset: a - t0, clef: score.staves[s].clef, name: score.staves[s].name, events };
    });
    const length = Math.max(...voices.map(v => v.offset + v.events.reduce((x, e) => x + ticks(e), 0)));
    const notes = voices.reduce((n, v) => n + v.events.filter(e => !e.rest).length, 0);
    return { motif: { key: score.key, meter: { ...score.meter }, voices, length, notes } };
  }

  // Overwrite part of one bar: `items` = [{ pos, ev }] contiguous from
  // items[0].pos. What was there before becomes the new events; notes
  // that were only partly covered leave rests behind.
  function replaceRange(evs, items) {
    const from = items[0].pos;
    const lastIt = items[items.length - 1];
    const to = lastIt.pos + ticks(lastIt.ev);
    const before = [], after = [];
    let pos = 0;
    for (const ev of evs) {
      const s = pos, e = pos + ticks(ev);
      pos = e;
      if (e <= from) before.push(ev);
      else if (s < from) { before.push(...restsFor(from - s)); if (e > to) after.push(...restsFor(e - to)); }
      else if (s >= to) after.push(ev);
      else if (e > to) after.push(...restsFor(e - to));
    }
    return [...before, ...items.map(it => it.ev), ...after];
  }

  // Paste a motif with its top voice at the selected event.
  function pasteMotif(score, sel, motif) {
    const maxRel = Math.max(...motif.voices.map(v => v.rel));
    if (sel.s + maxRel >= score.staves.length) {
      return { error: `This motif needs ${maxRel + 1} voices from here down` };
    }
    const cap = measureTicks(score);
    const sc = clone(score);
    const T = absEvents(sc, sel.s).find(e => e.m === sel.m && e.i === sel.i).start;
    while (sc.measures.length * cap < T + motif.length) sc.measures.push(emptyMeasure(sc));
    for (const v of motif.voices) {
      const s = sel.s + v.rel;
      let t = T + v.offset;
      const perBar = new Map();
      for (const e of v.events) {
        const len = ticks(e);
        const m = Math.floor(t / cap), pos = t - m * cap;
        if (pos + len > cap) return { error: "Here a note would cross a bar line — try pasting on a beat that lines up" };
        if (!perBar.has(m)) perBar.set(m, []);
        perBar.get(m).push({ pos, ev: { ...clone(e), id: newId() } });
        t += len;
      }
      for (const [m, items] of perBar) sc.measures[m].staves[s] = replaceRange(sc.measures[m].staves[s], items);
    }
    // select the first pasted event of the target voice
    const first = absEvents(sc, sel.s).find(e => e.start >= T);
    return { score: sc, sel: first ? { m: first.m, s: sel.s, i: first.i } : sel };
  }

  // Turn picked events into rests.
  function clearEvents(score, ids) {
    const sc = clone(score);
    sc.measures.forEach(m => m.staves.forEach(evs => evs.forEach(ev => {
      if (ids.has(ev.id) && !ev.rest) { ev.rest = true; delete ev.step; delete ev.oct; delete ev.alter; }
    })));
    return { score: sc };
  }

  // A small stand-alone score for previewing a motif.
  function motifPreviewScore(motif) {
    return {
      title: '', composer: '', tempo: 120, key: motif.key, meter: motif.meter,
      staves: motif.voices.map(v => ({ name: v.name, clef: v.clef, line: v.clef === 'F' ? 4 : 2, muted: false })),
      measures: [{ staves: motif.voices.map(v => {
        const used = v.offset + v.events.reduce((x, e) => x + ticks(e), 0);
        return [...restsFor(v.offset), ...v.events.map(e => ({ ...e, id: newId() })), ...restsFor(motif.length - used)];
      }) }],
    };
  }

  // Sanity check used when loading saved data.
  function isValid(score) {
    try {
      if (!score || !Array.isArray(score.measures) || !score.measures.length) return false;
      const cap = measureTicks(score);
      return score.measures.every(m => m.staves.length === score.staves.length &&
        m.staves.every(evs => evs.length && evs.reduce((a, ev) => a + ticks(ev), 0) === cap));
    } catch (e) { return false; }
  }

  global.ScoreModel = {
    TPW, STEPS, ticks, measureTicks, keyAlter, midiOf, spell, restsFor,
    sampleScore, emptyMeasure, toMEI, indexIds, get, clampSel, step, switchStaff,
    setPitch, setMidi, toNote, toRest, nudge, setAccidental, setDuration,
    addMeasureAfter, deleteMeasure, isValid, clone,
    shiftPitch, swapEvent, duplicateMeasure, extractMotif, pasteMotif, clearEvents, motifPreviewScore,
    addVoice, removeVoice, moveVoice, updateVoice, nextVoicePreset, normalize,
  };
})(typeof window !== 'undefined' ? window : globalThis);
