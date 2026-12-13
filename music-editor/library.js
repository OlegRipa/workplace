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

  window.Library = { init: build, open, close, saveVersion, exportMEI, exportMIDI, midiBytes, list };
})();
