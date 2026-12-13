// My songs: save versions of the song in this browser, open them again,
// and download the song (or any version) as MEI or MIDI.
// Relies on: ScoreModel, Editor, verovio.
(function () {
  'use strict';
  const M = window.ScoreModel;
  const KEY = 'music-editor-songs-v1';
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

  // ---------------- Storage ----------------
  function list() {
    try { const a = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(a) ? a : []; } catch (e) { return []; }
  }
  function store(a) {
    try { localStorage.setItem(KEY, JSON.stringify(a)); return true; }
    catch (e) { Editor.toast('This browser is out of space — delete an old version first'); return false; }
  }
  const fmt = t => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const describe = sc => `${sc.measures.length} bars · ${sc.staves.length} voice${sc.staves.length === 1 ? '' : 's'}`;

  function saveVersion() {
    const sc = Editor.score;
    const a = list();
    const name = `${sc.title || 'Untitled'} — ${fmt(Date.now())}`;
    a.unshift({ id: 'v' + Date.now().toString(36), name, savedAt: Date.now(), score: M.clone(sc) });
    if (store(a)) { Editor.toast(`💾 Saved “${name}”`); render(); }
  }
  function openVersion(v) {
    const sc = M.normalize(M.clone(v.score));
    if (!M.isValid(sc)) { Editor.toast('This version can’t be opened'); return; }
    close();
    Editor.apply({ score: sc, sel: null });
    Editor.toast(`Opened “${v.name}” — ↶ goes back`);
  }

  // ---------------- Downloads ----------------
  const fileName = sc => (sc.title || 'song').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-') || 'song';
  function download(name, blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  function exportMEI(sc) {
    download(fileName(sc) + '.mei', new Blob([M.toMEI(sc)], { type: 'application/mei+xml' }));
  }
  let tkX = null;
  function midiBytes(sc) {
    if (!tkX) tkX = new verovio.toolkit();
    tkX.loadData(M.toMEI(sc));
    const b64 = tkX.renderToMIDI();
    return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  }
  function exportMIDI(sc) {
    download(fileName(sc) + '.mid', new Blob([midiBytes(sc)], { type: 'audio/midi' }));
  }

  // ---------------- Open an MEI file ----------------
  // Reads MEI written by this app (exact round trip: chords, layers, voice
  // names, tempo, key) and MEI from other notation programs as far as the
  // editor can represent it: beams are flattened, accidentals implied by the
  // key or by an earlier note in the bar are worked out, MEI 4 attributes
  // (key.sig, meter.count, clef.shape) are understood. Tuplets, grace notes,
  // and notes shorter than a 16th are skipped (with a message).
  const ALTER = { s: 1, f: -1, n: 0, ss: 2, x: 2, ff: -2 };
  const VALID = new Set([1, 2, 4, 8, 16]);
  function parseMEI(text) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('This file is not valid MEI (XML could not be read)');
    const q = (el, name) => [...el.getElementsByTagNameNS('*', name)];
    const kids = (el, name) => [...el.children].filter(c => c.localName === name);
    const attr = (el, ...names) => { for (const n of names) { const v = el && el.getAttribute(n); if (v !== null && v !== undefined && v !== '') return v; } return null; };
    const scoreEl = q(doc, 'score')[0];
    if (!scoreEl) throw new Error('No music found in this file (no <score>)');
    const sd = q(scoreEl, 'scoreDef')[0];
    const staffDefs = sd ? q(sd, 'staffDef') : [];
    if (!staffDefs.length) throw new Error('No staves found in this file');
    const warn = new Set();

    // key, meter, tempo
    const keyText = attr(q(sd, 'keySig')[0], 'sig') || attr(sd, 'key.sig', 'keysig') || attr(staffDefs[0], 'key.sig', 'keysig') || '0';
    const km = /^(\d)([sf])?$/.exec(keyText.trim());
    const key = km ? (km[2] === 'f' ? -1 : 1) * +km[1] : 0;
    const ms = q(sd, 'meterSig')[0];
    const count = +(attr(ms, 'count') || attr(sd, 'meter.count') || attr(staffDefs[0], 'meter.count') || 4);
    const unit = +(attr(ms, 'unit') || attr(sd, 'meter.unit') || attr(staffDefs[0], 'meter.unit') || 4);
    const tempoEl = q(doc, 'tempo')[0];
    const tempo = Math.round(+(attr(sd, 'midi.bpm') || attr(tempoEl, 'midi.bpm') || 120)) || 120;
    // title, composer
    const titleEl = q(doc, 'titleStmt')[0] ? q(q(doc, 'titleStmt')[0], 'title')[0] : null;
    const pg = q(doc, 'pgHead')[0];
    const title = ((titleEl && titleEl.textContent.trim()) || (pg && q(pg, 'rend').map(r => r.textContent.trim()).find(Boolean)) || 'Imported song').slice(0, 60);
    const comp = q(doc, 'persName').find(p => (p.getAttribute('role') || '').toLowerCase() === 'composer');
    // staves (voices)
    const staves = staffDefs.map((d, i) => {
      const c = kids(d, 'clef')[0];
      let shape = (attr(c, 'shape') || attr(d, 'clef.shape') || 'G').toUpperCase();
      if (shape !== 'G' && shape !== 'F') { warn.add(`${shape} clefs are shown as treble clefs`); shape = 'G'; }
      const label = kids(d, 'label')[0];
      const name = ((label && label.textContent.trim()) || attr(d, 'label') || (staffDefs.length === 2 ? ['Melody', 'Bass'][i] : 'Voice ' + (i + 1))).slice(0, 40);
      return { name, clef: shape, line: shape === 'F' ? 4 : 2, muted: false, n: attr(d, 'n') || String(i + 1) };
    });
    const cap = count * 64 / unit;
    const ticks = (dur, dots) => (64 / dur) * (dots === 1 ? 1.5 : dots === 2 ? 1.75 : 1);

    const measures = q(scoreEl, 'measure').map(mEl => {
      const bar = { staves: staves.map(() => []) };
      for (const stEl of kids(mEl, 'staff')) {
        const s = staves.findIndex(v => v.n === (attr(stEl, 'n') || '1'));
        if (s < 0) continue;
        const raw = [];
        for (const layer of kids(stEl, 'layer')) {
          let t = 0;
          const walk = el => {
            for (const c of el.children) {
              const name = c.localName;
              if (name === 'note' || name === 'chord') {
                if (attr(c, 'grace')) { warn.add('grace notes were skipped'); continue; }
                const dur = +attr(c, 'dur'), dots = +(attr(c, 'dots') || 0);
                if (!VALID.has(dur) || dots > 1) { warn.add('very short or double-dotted notes were skipped'); t += VALID.has(dur) || dur ? ticks(dur || 4, dots) : 16; continue; }
                const len = ticks(dur, dots);
                if (t + len > cap) { warn.add('notes that did not fit in their bar were skipped'); t += len; continue; }
                const heads = name === 'chord' ? kids(c, 'note') : [c];
                for (const h of heads) {
                  const pname = attr(h, 'pname'), oct = attr(h, 'oct');
                  if (!pname || oct === null) continue;
                  const accEl = kids(h, 'accid')[0];
                  const written = attr(h, 'accid') || attr(accEl, 'accid');
                  const ges = attr(h, 'accid.ges') || attr(accEl, 'accid.ges');
                  raw.push({ start: t, dur, dots, step: pname.toUpperCase(), oct: +oct,
                    written: written in ALTER ? ALTER[written] : null, ges: ges in ALTER ? ALTER[ges] : null });
                }
                t += len;
              } else if (name === 'rest' || name === 'space') {
                const dur = +attr(c, 'dur'), dots = +(attr(c, 'dots') || 0);
                t += VALID.has(dur) || dur ? ticks(dur || 4, dots) : 16;
              } else if (name === 'mRest' || name === 'mSpace' || name === 'multiRest') {
                t += cap;
              } else if (name === 'tuplet') {
                warn.add('tuplets (triplets) are not supported yet — those notes were skipped');
                const num = +(attr(c, 'num') || 3), base = +(attr(c, 'numbase') || 2);
                let inner = 0;
                q(c, 'note').concat(q(c, 'rest')).filter(n => !n.closest('chord') || n.localName !== 'note').forEach(n => { const d = +attr(n, 'dur'); if (d) inner += ticks(d, +(attr(n, 'dots') || 0)); });
                t += Math.round(inner * base / num);
              } else if (['beam', 'beamSpan', 'ligature', 'fTrem', 'bTrem', 'graceGrp'].includes(name)) {
                if (name === 'graceGrp') { warn.add('grace notes were skipped'); continue; }
                walk(c);                              // containers: read what's inside
              }
            }
          };
          walk(layer);
        }
        // resolve accidentals in time order: written > gestural > earlier in bar > key
        raw.sort((a, b) => a.start - b.start);
        const state = {};
        for (const r of raw) {
          const k = r.step + r.oct;
          let alter;
          if (r.written !== null) { alter = r.written; state[k] = alter; }
          else if (r.ges !== null) alter = r.ges;
          else alter = k in state ? state[k] : M.keyAlter(r.step, key);
          if (Math.abs(alter) > 1) { warn.add('double sharps/flats were simplified'); alter = Math.sign(alter); }
          bar.staves[s].push(M.mkNote(r.start, r.dur, r.dots, r.step, r.oct, alter));
        }
        M.sortBar(bar.staves[s]);
      }
      return bar;
    });
    if (!measures.length) throw new Error('No bars found in this file');
    const score = { format: 2, title, composer: comp ? comp.textContent.trim() : '', tempo, key: Math.max(-7, Math.min(7, key)),
      meter: { count, unit }, staves: staves.map(({ n, ...v }) => v), measures };
    if (!M.isValid(score)) throw new Error('This file uses notation the editor cannot open yet');
    return { score, warnings: [...warn] };
  }

  function openFile() {
    const input = document.createElement('input');
    input.type = 'file';
    // no strict "accept": iPhones don't know the .mei type and would grey the file out
    input.accept = '.mei,.xml,application/xml,text/xml,application/mei+xml';
    input.addEventListener('change', () => {
      const f = input.files && input.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const { score, warnings } = parseMEI(String(reader.result));
          close();
          Editor.apply({ score, sel: null });
          Editor.toast(`📂 Opened “${score.title}” (${score.measures.length} bars) — ↶ goes back`);
          if (warnings.length) setTimeout(() => Editor.toast('Note: ' + warnings.join('; ')), 2600);
        } catch (e) {
          Editor.toast('Could not open: ' + (e.message || e));
        }
      };
      reader.onerror = () => Editor.toast('Could not read that file');
      reader.readAsText(f);
    });
    input.click();
  }

  // ---------------- Sheet ----------------
  function open() {
    render();
    $('songs').hidden = false;
    $('backdrop').hidden = false;
  }
  function close() {
    $('songs').hidden = true;
    if (['menu', 'voices', 'bank', 'arrange', 'quest-sheet', 'playback'].every(id => !$(id) || $(id).hidden)) $('backdrop').hidden = true;
  }

  function render() {
    const sc = Editor.score;
    const a = list();
    let html = `<div class="lib-card">
      <div class="lib-label">This song</div>
      <input id="lib-title" class="lib-input" maxlength="60" aria-label="Song title" value="${esc(sc.title || '')}" placeholder="Song title">
      <div class="lib-meta">${describe(sc)}</div>
      <div class="lib-row3"><button id="lib-save" class="lib-main">💾 Save version</button><button id="lib-mei">⬇ MEI</button><button id="lib-midi">⬇ MIDI</button></div>
    </div>
    <button id="lib-open-file" class="sheet-item">📂 Open an MEI file from this device…</button>
    <div class="lib-label">Saved versions (${a.length}) — kept in this browser</div>`;
    if (!a.length) html += '<div class="bank-empty">No saved versions yet. Tap 💾 Save version to keep a snapshot you can come back to.</div>';
    a.forEach(v => {
      html += `<div class="lib-item" data-id="${v.id}">
        <input class="lib-input lib-name" maxlength="80" aria-label="Version name" value="${esc(v.name)}">
        <div class="lib-meta">${fmt(v.savedAt)} · ${describe(v.score)}</div>
        <div class="lib-row4"><button class="lib-open">Open</button><button class="lib-v-mei">⬇ MEI</button><button class="lib-v-midi">⬇ MIDI</button><button class="lib-del" aria-label="Delete version">✕</button></div>
      </div>`;
    });
    $('songs-body').innerHTML = html;

    $('lib-save').addEventListener('click', saveVersion);
    $('lib-open-file').addEventListener('click', openFile);
    $('lib-mei').addEventListener('click', () => exportMEI(Editor.score));
    $('lib-midi').addEventListener('click', () => exportMIDI(Editor.score));
    const ti = $('lib-title');
    ti.addEventListener('change', () => {
      const title = ti.value.trim().slice(0, 60);
      if (title && title !== Editor.score.title) Editor.apply({ score: { ...M.clone(Editor.score), title }, sel: Editor.selection });
    });
    ti.addEventListener('keydown', e => { if (e.key === 'Enter') ti.blur(); });
    $('songs-body').querySelectorAll('.lib-item').forEach(el => {
      const id = el.dataset.id;
      const get = () => list().find(v => v.id === id);
      el.querySelector('.lib-open').addEventListener('click', () => { const v = get(); if (v) openVersion(v); });
      el.querySelector('.lib-v-mei').addEventListener('click', () => { const v = get(); if (v) exportMEI(v.score); });
      el.querySelector('.lib-v-midi').addEventListener('click', () => { const v = get(); if (v) exportMIDI(v.score); });
      el.querySelector('.lib-del').addEventListener('click', () => {
        const all = list(), v = all.find(x => x.id === id);
        if (!v || !confirm(`Delete “${v.name}”? This can’t be undone.`)) return;
        store(all.filter(x => x.id !== id));
        render();
      });
      const name = el.querySelector('.lib-name');
      name.addEventListener('change', () => {
        const all = list(), v = all.find(x => x.id === id);
        if (v && name.value.trim()) { v.name = name.value.trim(); store(all); }
      });
      name.addEventListener('keydown', e => { if (e.key === 'Enter') name.blur(); });
    });
  }

  function build() {
    const sheet = document.createElement('div');
    sheet.id = 'songs';
    sheet.className = 'sheet';
    sheet.hidden = true;
    sheet.innerHTML = `<div class="sheet-title">📚 My songs</div><div id="songs-body"></div>
      <div class="sheet-foot"><span>Saved only in this browser — download to keep a copy</span><button id="songs-close" class="sheet-done">Close</button></div>`;
    document.body.appendChild(sheet);
    $('songs-close').addEventListener('click', close);
    $('backdrop').addEventListener('click', close);
  }

  window.Library = { init: build, open, close, saveVersion, exportMEI, exportMIDI, midiBytes, list, parseMEI, openFile };
})();
