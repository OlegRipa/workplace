// Touch-friendly editor: tap the score to select, edit in a zoomed panel
// with big controls, unlimited undo/redo, and auto-save on this device.
// Relies on the page's globals: verovio, showScore, playFrom, previewNote,
// stop, state.
(function () {
  'use strict';
  const M = window.ScoreModel;
  const STORE = 'music-editor-score-v1';
  const $ = id => document.getElementById(id);

  let score = null;
  let sel = null;            // { m, s, i } or null
  let idIndex = new Map();   // event id -> { m, s, i }
  let past = [], future = [];
  let tkZoom = null;
  const octave = [];         // keyboard octave per voice

  const panel = $('editor');
  const zoomEl = $('zoom');
  const scoreWrap = $('score-wrap');

  // ---------------- Storage ----------------
  function loadSaved() {
    try {
      const s = M.normalize(JSON.parse(localStorage.getItem(STORE)));
      if (M.isValid(s)) return s;
    } catch (e) {}
    return M.sampleScore();
  }
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(score)); } catch (e) {}
  }

  // ---------------- History ----------------
  function commit(result) {
    if (!result) return;
    if (result.error) { toast(result.error); return; }
    if (result.score === score) { setSel(result.sel); return; }
    past.push({ score, sel });
    if (past.length > 500) past.shift();
    future = [];
    score = result.score;
    if ('sel' in result) sel = result.sel;
    refresh();
  }
  function undo() {
    if (!past.length) return;
    future.push({ score, sel });
    ({ score, sel } = past.pop());
    refresh();
  }
  function redo() {
    if (!future.length) return;
    past.push({ score, sel });
    ({ score, sel } = future.pop());
    refresh();
  }
  function updateHistoryButtons() {
    $('btn-undo').disabled = !past.length;
    $('btn-redo').disabled = !future.length;
  }

  // Re-render everything after the score changed.
  function refresh() {
    save();
    idIndex = M.indexIds(score);
    if (sel) sel = M.clampSel(score, sel);
    showScore(score);           // main score + playback timing (page code)
    updateHistoryButtons();
    if (sel) { renderPanel(); highlightSelection(); }
    if (!$('voices').hidden) renderVoices();
  }

  // ---------------- Selection ----------------
  function setSel(s, opts = {}) {
    sel = M.clampSel(score, s);
    const ev = M.get(score, sel);
    if (!ev.rest) {
      // keep the keyboard on the selected note's octave
      octave[sel.s] = ev.oct;
    }
    openPanel();
    renderPanel();
    highlightSelection();
    if (opts.scroll !== false) scrollSelectionIntoView();
  }

  let selectedEls = [];
  function highlightSelection() {
    selectedEls.forEach(el => el.classList.remove('selected'));
    selectedEls = [];
    if (!sel) return;
    const id = M.get(score, sel).id;
    for (const el of [document.getElementById(id), document.getElementById('z' + id)]) {
      if (el) { el.classList.add('selected'); selectedEls.push(el); }
    }
  }
  // Called by the page after every main-score render.
  window.onScoreRendered = () => {
    highlightSelection();
    applyPicks();
    score.staves.forEach((v, s) => {
      if (!v.muted) return;
      score.measures.forEach((m, mi) => document.getElementById(`st${mi}_${s}`)?.classList.add('muted'));
    });
  };
  // Used by playback: notes of muted voices are not played.
  window.isMutedNote = id => {
    const pos = idIndex.get(id);
    return !!(pos && score.staves[pos.s].muted);
  };

  function scrollSelectionIntoView() {
    const el = sel && document.getElementById(M.get(score, sel).id);
    if (!el) return;
    const r = el.closest('g.staff')?.getBoundingClientRect() || el.getBoundingClientRect();
    const top = document.querySelector('header').offsetHeight + 8;
    const bottom = window.innerHeight - (panel.hidden ? 0 : panel.offsetHeight) - 8;
    if (r.top < top) window.scrollBy(0, r.top - top);
    else if (r.bottom > bottom) window.scrollBy(0, r.bottom - bottom);
  }

  // Big-finger hit testing: choose the nearest staff first, then the
  // nearest note/rest horizontally. No need to hit the note itself.
  function hitTest(container, x, y, prefix) {
    let best = null, bestScore = Infinity;
    container.querySelectorAll('g.note, g.rest').forEach(el => {
      if (prefix && !el.id.startsWith(prefix)) return;
      const pos = idIndex.get(prefix ? el.id.slice(prefix.length) : el.id);
      if (!pos) return;
      const staff = el.closest('g.staff');
      const sr = (staff || el).getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const vd = y < sr.top ? sr.top - y : (y > sr.bottom ? y - sr.bottom : 0);
      const hd = Math.abs(x - (r.left + r.width / 2));
      const d = vd * 4 + hd;
      if (d < bestScore) { bestScore = d; best = pos; }
    });
    return best;
  }

  // ---------------- Panel ----------------
  function openPanel() {
    if (!panel.hidden) return;
    panel.hidden = false;
    document.body.classList.add('editing');
    requestAnimationFrame(() => {
      document.body.style.paddingBottom = panel.offsetHeight + 'px';
      scrollSelectionIntoView();
    });
  }
  function closePanel() {
    panel.hidden = true;
    document.body.classList.remove('editing');
    document.body.style.paddingBottom = '';
    sel = null;
    highlightSelection();
  }

  // Render the selected bar of the selected voice, big. `sc`/`sl` let a
  // drag show its draft without touching history.
  function renderZoom(sc = score, sl = sel) {
    if (!tkZoom) {
      tkZoom = new verovio.toolkit();
      tkZoom.setOptions({
        scale: 100, svgViewBox: true, adjustPageWidth: true, adjustPageHeight: true,
        breaks: 'none', header: 'none', footer: 'none',
        pageMarginLeft: 30, pageMarginRight: 30, pageMarginTop: 10, pageMarginBottom: 10,
      });
    }
    tkZoom.loadData(M.toMEI(sc, { measures: [sl.m], staves: [sl.s], idPrefix: 'z' }));
    zoomEl.querySelector(':scope > svg')?.remove();
    zoomEl.insertAdjacentHTML('afterbegin', tkZoom.renderToSVG(1));
    const id = M.get(sc, sl).id;
    document.getElementById('z' + id)?.classList.add('selected');
    renderTips(sc, sl);
    updateHandles(sc, sl);
  }

  function renderPanel() {
    if (!sel) return;
    const ev = M.get(score, sel);
    renderVoiceTabs();
    renderZoom();
    // durations
    document.querySelectorAll('#ed-durs [data-dur]').forEach(b =>
      b.classList.toggle('on', +b.dataset.dur === ev.dur));
    $('ed-dot').classList.toggle('on', !!ev.dots);
    $('ed-rest').textContent = ev.rest ? 'Note' : 'Rest';
    for (const [id, a] of [['ed-flat', -1], ['ed-nat', 0], ['ed-sharp', 1]]) {
      // light ♮ only for a real (written) natural, not for plain in-key notes
      const on = !ev.rest && ev.alter === a && (a !== 0 || M.keyAlter(ev.step, score.key) !== 0);
      $(id).classList.toggle('on', on);
      $(id).disabled = ev.rest;
    }
    renderKeyboard(ev);
    $('ed-oct').textContent = `C${octaveFor(sel.s)}`;
  }

  // Voice tabs in the edit panel (scroll sideways when there are many).
  function renderVoiceTabs() {
    const box = $('ed-voices');
    const sig = score.staves.map(v => v.name + v.muted).join('|') + '#' + sel.s;
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    box.innerHTML = '';
    score.staves.forEach((v, s) => {
      const b = document.createElement('button');
      b.textContent = v.name;
      b.className = (s === sel.s ? 'on ' : '') + (v.muted ? 'muted-voice' : '');
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', s === sel.s);
      b.addEventListener('click', () => setSel(M.switchStaff(score, sel, s)));
      box.appendChild(b);
    });
    box.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // Keyboard octave for a voice: follow its clef (treble C4, bass C3).
  function octaveFor(s) {
    if (octave[s] === undefined) octave[s] = score.staves[s].clef === 'F' ? 3 : 4;
    return octave[s];
  }

  // ---------------- Keyboard ----------------
  const WHITE = [0, 2, 4, 5, 7, 9, 11];
  const BLACK = [[1, 1], [3, 2], [6, 4], [8, 5], [10, 6]];   // [semitone, after white key #]
  function buildKeyboard() {
    const kbd = $('kbd');
    kbd.innerHTML = '';
    WHITE.forEach((semi, k) => {
      const b = document.createElement('button');
      b.className = 'key white';
      b.dataset.semi = semi;
      b.style.left = (k * 100 / 7) + '%';
      b.style.width = (100 / 7) + '%';
      b.innerHTML = `<span>${M.STEPS[k]}</span>`;
      kbd.appendChild(b);
    });
    BLACK.forEach(([semi, after]) => {
      const b = document.createElement('button');
      b.className = 'key black';
      b.dataset.semi = semi;
      b.style.left = `calc(${after * 100 / 7}% - ${100 / 7 * 0.32}%)`;
      b.style.width = (100 / 7 * 0.64) + '%';
      kbd.appendChild(b);
    });
    kbd.addEventListener('click', e => {
      const key = e.target.closest('.key');
      if (!key || !sel) return;
      const midi = 12 * (octaveFor(sel.s) + 1) + +key.dataset.semi;
      const cur = M.get(score, sel);
      previewNote(midi);
      let r = M.setMidi(score, sel, midi);
      // Typing into empty space (a rest): move on to the next rest, and make
      // it the same length as the note just entered, so you can keep tapping
      // keys to enter a run of notes. One tap = one undo step.
      if (cur.rest) {
        const next = M.step(r.score, sel, 1);
        const nextEv = M.get(r.score, next);
        if ((next.m !== sel.m || next.i !== sel.i) && nextEv.rest) {
          if (M.ticks(nextEv) > M.ticks(cur)) {
            const split = M.setDuration(r.score, next, cur.dur, cur.dots);
            if (!split.error) r = split;
          }
          r = { score: r.score, sel: next };
        }
      }
      commit(r);
    });
  }
  function renderKeyboard(ev) {
    const midi = ev.rest ? -1 : M.midiOf(ev);
    document.querySelectorAll('#kbd .key').forEach(k => {
      k.classList.toggle('on', 12 * (octaveFor(sel.s) + 1) + +k.dataset.semi === midi);
    });
  }

  // ---------------- Toast ----------------
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.style.top = (document.querySelector('header').offsetHeight + 10) + 'px';
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 2200);
  }

  // ---------------- Sheets ----------------
  function openSheet(id) {
    closeSheets();
    $(id).hidden = false;
    $('backdrop').hidden = false;
  }
  function closeSheets() {
    $('menu').hidden = true;
    $('voices').hidden = true;
    $('bank').hidden = true;
    $('backdrop').hidden = true;
  }

  // newVoice: where the selected voice ends up (after move/remove)
  function voiceCommit(result, newVoice) {
    if (result.error) { toast(result.error); return; }
    let ns = null;
    if (sel) ns = M.clampSel(result.score, { ...sel, s: newVoice === undefined ? sel.s : newVoice });
    octave.length = 0;      // keyboard octaves follow the (possibly new) clefs
    commit({ score: result.score, sel: ns });
  }

  function renderVoices() {
    const list = $('voice-list');
    list.innerHTML = '';
    score.staves.forEach((v, s) => {
      const row = document.createElement('div');
      row.className = 'voice-row';
      row.innerHTML = `
        <input type="text" aria-label="Voice name" maxlength="40">
        <button class="clef" aria-label="Clef">${v.clef === 'F' ? '𝄢' : '𝄞'}</button>
        <button class="mute${v.muted ? ' on' : ''}" aria-label="${v.muted ? 'Unmute' : 'Mute'}">${v.muted ? '🔇' : '🔊'}</button>
        <button class="up" aria-label="Move up" ${s === 0 ? 'disabled' : ''}>↑</button>
        <button class="down" aria-label="Move down" ${s === score.staves.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="del" aria-label="Remove voice" ${score.staves.length === 1 ? 'disabled' : ''}>✕</button>`;
      const input = row.querySelector('input');
      input.value = v.name;
      input.addEventListener('change', () => {
        const name = input.value.trim();
        if (name && name !== v.name) voiceCommit(M.updateVoice(score, s, { name }));
        else input.value = v.name;
      });
      input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });
      row.querySelector('.clef').addEventListener('click', () =>
        voiceCommit(M.updateVoice(score, s, { clef: v.clef === 'F' ? 'G' : 'F' })));
      row.querySelector('.mute').addEventListener('click', () =>
        voiceCommit(M.updateVoice(score, s, { muted: !v.muted })));
      const move = dir => {
        const r = M.moveVoice(score, s, dir);
        let nv = sel && sel.s;
        if (sel && sel.s === s) nv = r.voice;
        else if (sel && sel.s === r.voice) nv = s;
        voiceCommit(r, nv === null ? undefined : nv);
      };
      row.querySelector('.up').addEventListener('click', () => move(-1));
      row.querySelector('.down').addEventListener('click', () => move(1));
      row.querySelector('.del').addEventListener('click', () => {
        const r = M.removeVoice(score, s);
        if (!r.error) toast(`"${v.name}" removed — ↶ to undo`);
        voiceCommit(r, sel ? (sel.s > s ? sel.s - 1 : Math.min(sel.s, score.staves.length - 2)) : undefined);
      });
      list.appendChild(row);
    });
  }

  // ---------------- Drag gestures in the zoomed bar ----------------
  // Touch a note and:
  //   drag up/down     -> pitch, one staff step at a time (sound on each step)
  //   drag left/right  -> move the note earlier/later in the bar
  // Swipe on empty space left/right -> next/previous bar. A tap selects.
  // The first 10 px of movement decide the direction; the whole drag is
  // one undo step.
  const NOTE_REACH = 44;     // px: how far from a note a touch still grabs it
  const H_STEP = 48;         // px of horizontal drag per position
  let drag = null;

  function staffStepPx() {
    const staff = zoomEl.querySelector('g.staff');
    const ys = staff ? [...staff.children].filter(c => c.tagName === 'path')
      .map(p => p.getBoundingClientRect()).filter(r => r.height < 4 && r.width > 40)
      .map(r => r.top).sort((a, b) => a - b) : [];
    const gap = ys.length >= 5 ? (ys[ys.length - 1] - ys[0]) / (ys.length - 1) : 16;
    return Math.max(gap / 2, 9);     // half a line gap = one step; not too twitchy
  }

  function zoomHit(x, y) {
    let best = null;
    zoomEl.querySelectorAll('g.note, g.rest').forEach(el => {
      const pos = idIndex.get(el.id.slice(1));
      if (!pos) return;
      const r = el.getBoundingClientRect();
      const hd = Math.abs(x - (r.left + r.width / 2));
      const vd = y < r.top ? r.top - y : (y > r.bottom ? y - r.bottom : 0);
      if (!best || hd < best.hd) best = { pos, hd, vd };
    });
    return best;
  }

  function badge(text) {
    const b = $('zoom-badge');
    b.hidden = !text;
    if (text) b.textContent = text;
  }

  const ACC_TXT = { '-1': '♭', 0: '', 1: '♯' };
  const evName = ev => ev.rest ? 'Rest' : ev.step + (ACC_TXT[ev.alter] || '') + ev.oct;

  function wireZoomGestures() {
    zoomEl.addEventListener('pointerdown', e => {
      if (!sel || drag) return;
      const hit = zoomHit(e.clientX, e.clientY);
      const onNote = !!(hit && hit.hd <= NOTE_REACH && hit.vd <= 30);
      drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, axis: null, onNote,
        base: null, draft: null, draftSel: null, last: 0 };
      if (onNote) {
        if (hit.pos.m !== sel.m || hit.pos.i !== sel.i || hit.pos.s !== sel.s) setSel(hit.pos, { scroll: false });
        drag.base = { score, sel };
      }
      try { zoomEl.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
    });

    zoomEl.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
      if (!drag.axis) {
        if (Math.hypot(dx, dy) < 10) return;
        drag.axis = Math.abs(dy) > Math.abs(dx) ? 'v' : 'h';
        if (drag.onNote && drag.axis === 'v') drag.stepPx = staffStepPx();
        if (drag.onNote) zoomEl.classList.add('dragging');
      }
      if (!drag.onNote) return;
      const { score: bs, sel: bsel } = drag.base;
      if (drag.axis === 'v') {
        const steps = Math.round(-dy / drag.stepPx);
        if (steps === drag.last && drag.draft) return;
        drag.last = steps;
        const r = M.shiftPitch(bs, bsel, steps);
        drag.draft = r.score; drag.draftSel = bsel;
        renderZoom(r.score, bsel);
        const ev = M.get(r.score, bsel);
        badge(evName(ev));
        previewNote(M.midiOf(ev));
      } else {
        const len = bs.measures[bsel.m].staves[bsel.s].length;
        let moves = Math.trunc(dx / H_STEP);
        moves = Math.max(-bsel.i, Math.min(len - 1 - bsel.i, moves));
        if (moves === drag.last && drag.draft) return;
        drag.last = moves;
        let r = { score: bs, sel: bsel };
        for (let k = 0; k < Math.abs(moves); k++) r = M.swapEvent(r.score, r.sel, Math.sign(moves));
        drag.draft = r.score; drag.draftSel = r.sel;
        renderZoom(r.score, r.sel);
        badge(moves ? (moves > 0 ? `→ ${moves}` : `← ${-moves}`) : '');
      }
    });

    const end = e => {
      if (!drag || e.pointerId !== drag.id) return;
      const d = drag; drag = null;
      zoomEl.classList.remove('dragging');
      badge('');
      const dx = e.clientX - d.x0;
      if (e.type === 'pointercancel') { renderZoom(); return; }
      if (!d.axis) {                         // a tap
        if (d.onNote) preview();
        return;
      }
      if (!d.onNote) {                       // swipe on empty space: change bar
        if (d.axis === 'h' && Math.abs(dx) > 40) {
          const m = sel.m + (dx < 0 ? 1 : -1);
          if (m >= 0 && m < score.measures.length) setSel({ m, s: sel.s, i: 0 });
        }
        return;
      }
      const changed = d.draft && (d.axis === 'v' ? d.last !== 0 || M.get(d.base.score, d.base.sel).rest : d.last !== 0);
      if (changed) commit({ score: d.draft, sel: d.draftSel });
      else renderZoom();
    };
    zoomEl.addEventListener('pointerup', end);
    zoomEl.addEventListener('pointercancel', end);
  }

  // ---------------- Box select ----------------
  // In select mode, dragging on the score draws a box; every note/rest
  // whose head is inside is picked. A tap adds/removes one note. The page
  // scrolls automatically when dragging near the top/bottom edge.
  let selecting = false;
  let picked = new Set();
  let box = null;

  function enterSelect() {
    if (sel) closePanel();
    closeSheets();
    selecting = true;
    picked = new Set();
    document.body.classList.add('selecting');
    $('selbar').hidden = false;
    document.body.style.paddingBottom = $('selbar').offsetHeight + 'px';
    updateSelbar();
  }
  function exitSelect() {
    selecting = false;
    picked = new Set();
    applyPicks();
    document.body.classList.remove('selecting');
    $('selbar').hidden = true;
    $('sel-rect').hidden = true;
    document.body.style.paddingBottom = '';
  }
  function applyPicks() {
    document.querySelectorAll('#score .picked').forEach(el => el.classList.remove('picked'));
    for (const id of picked) document.getElementById(id)?.classList.add('picked');
  }
  function updateSelbar() {
    const n = [...picked].filter(id => { const p = idIndex.get(id); return p && !M.get(score, p).rest; }).length;
    $('sel-info').textContent = picked.size
      ? `${n} note${n === 1 ? '' : 's'} picked — drag again to change, tap to add/remove`
      : 'Drag a box over the notes you want';
    $('sel-save').disabled = $('sel-clear').disabled = !n;
  }

  function wireBoxSelect() {
    const rectEl = $('sel-rect');
    const toWrap = (x, y) => { const r = scoreWrap.getBoundingClientRect(); return { x: x - r.left, y: y - r.top }; };
    let scrollTimer = null;

    function updateBox() {
      const a = box.start, b = toWrap(box.cx, box.cy);
      const l = Math.min(a.x, b.x), t = Math.min(a.y, b.y), w = Math.abs(a.x - b.x), h = Math.abs(a.y - b.y);
      Object.assign(rectEl.style, { left: l + 'px', top: t + 'px', width: w + 'px', height: h + 'px' });
      rectEl.hidden = false;
      const wr = scoreWrap.getBoundingClientRect();
      const now = new Set();
      $('score').querySelectorAll('g.note, g.rest').forEach(el => {
        if (!idIndex.has(el.id)) return;
        const r = (el.querySelector('.notehead') || el).getBoundingClientRect();
        const cx = r.left + r.width / 2 - wr.left, cy = r.top + r.height / 2 - wr.top;
        if (cx >= l && cx <= l + w && cy >= t && cy <= t + h) now.add(el.id);
      });
      picked = now;
      applyPicks();
      updateSelbar();
    }
    function autoScroll() {
      if (!box) return;
      const topEdge = document.querySelector('header').offsetHeight + 40;
      const bottomEdge = window.innerHeight - $('selbar').offsetHeight - 40;
      const dy = box.cy < topEdge ? -12 : box.cy > bottomEdge ? 12 : 0;
      if (dy) { window.scrollBy(0, dy); updateBox(); }
      scrollTimer = requestAnimationFrame(autoScroll);
    }

    scoreWrap.addEventListener('pointerdown', e => {
      if (!selecting) return;
      e.preventDefault();
      box = { id: e.pointerId, x0: e.clientX, y0: e.clientY, cx: e.clientX, cy: e.clientY, start: toWrap(e.clientX, e.clientY), moved: false, before: picked };
      try { scoreWrap.setPointerCapture(e.pointerId); } catch (err) {}
      scrollTimer = requestAnimationFrame(autoScroll);
    });
    scoreWrap.addEventListener('pointermove', e => {
      if (!box || e.pointerId !== box.id) return;
      box.cx = e.clientX; box.cy = e.clientY;
      if (!box.moved && Math.hypot(e.clientX - box.x0, e.clientY - box.y0) < 8) return;
      box.moved = true;
      updateBox();
    });
    const end = e => {
      if (!box || e.pointerId !== box.id) return;
      cancelAnimationFrame(scrollTimer);
      const b = box; box = null;
      rectEl.hidden = true;
      if (!b.moved && e.type !== 'pointercancel') {
        // a tap toggles the nearest note
        const pos = hitTest($('score'), e.clientX, e.clientY);
        if (pos) {
          const id = M.get(score, pos).id;
          picked = new Set(b.before);
          picked.has(id) ? picked.delete(id) : picked.add(id);
          applyPicks();
          updateSelbar();
        }
      }
    };
    scoreWrap.addEventListener('pointerup', end);
    scoreWrap.addEventListener('pointercancel', end);

    on('sel-done', exitSelect);
    on('sel-save', () => {
      const r = M.extractMotif(score, picked);
      if (r.error) { toast(r.error); return; }
      const bank = loadBank();
      const n = bank.reduce((mx, b) => Math.max(mx, +(/^Motif (\d+)$/.exec(b.name) || [0, 0])[1]), 0) + 1;
      bank.unshift({ id: 'b' + Date.now().toString(36), name: 'Motif ' + n, motif: r.motif });
      saveBank(bank);
      toast(`Saved to bank as "Motif ${n}"`);
    });
    on('sel-clear', () => {
      const ids = picked;
      commit(M.clearEvents(score, ids));
      picked = ids;
      applyPicks();
      updateSelbar();
    });
  }

  // ---------------- Motif bank ----------------
  const BANK = 'music-editor-bank-v1';
  function loadBank() {
    try { const b = JSON.parse(localStorage.getItem(BANK)); if (Array.isArray(b)) return b; } catch (e) {}
    return [];
  }
  function saveBank(b) {
    try { localStorage.setItem(BANK, JSON.stringify(b)); } catch (e) { toast('Could not save the bank on this device'); }
  }

  let tkPrev = null;
  function renderBank() {
    const list = $('bank-list');
    const bank = loadBank();
    $('bank-hint').textContent = sel
      ? `Paste puts the motif at the selected note (bar ${sel.m + 1}, ${score.staves[sel.s].name}).`
      : 'Tap a note in the score first — then Paste puts the motif there.';
    list.innerHTML = '';
    if (!bank.length) {
      list.innerHTML = '<div class="bank-empty">No motifs yet. Use ⬚ Select, drag a box over some notes, then “Save to bank”.</div>';
      return;
    }
    if (!tkPrev) {
      tkPrev = new verovio.toolkit();
      tkPrev.setOptions({ scale: 100, svgViewBox: true, adjustPageWidth: true, adjustPageHeight: true,
        breaks: 'none', header: 'none', footer: 'none',
        pageMarginLeft: 20, pageMarginRight: 20, pageMarginTop: 10, pageMarginBottom: 10 });
    }
    bank.forEach((b, k) => {
      const item = document.createElement('div');
      item.className = 'bank-item';
      item.innerHTML = `<div class="prev"></div>
        <div class="row"><input type="text" maxlength="40" aria-label="Motif name">
        <button class="paste">Paste</button><button class="del" aria-label="Delete motif">✕</button></div>`;
      try {
        tkPrev.loadData(M.toMEI(M.motifPreviewScore(b.motif), { measures: [0], idPrefix: 'p' + k + '_', noMeter: true }));
        item.querySelector('.prev').innerHTML = tkPrev.renderToSVG(1);
      } catch (e) { item.querySelector('.prev').textContent = b.motif.notes + ' notes'; }
      const input = item.querySelector('input');
      input.value = b.name;
      input.addEventListener('change', () => {
        const all = loadBank(); const it = all.find(x => x.id === b.id);
        if (it && input.value.trim()) { it.name = input.value.trim(); saveBank(all); } else input.value = b.name;
      });
      input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });
      const paste = item.querySelector('.paste');
      paste.disabled = !sel;
      paste.addEventListener('click', () => {
        if (!sel) return;
        const r = M.pasteMotif(score, sel, b.motif);
        if (r.error) { toast(r.error); return; }
        closeSheets();
        commit(r);
        toast(`"${b.name}" pasted — ↶ to undo`);
      });
      item.querySelector('.del').addEventListener('click', () => {
        saveBank(loadBank().filter(x => x.id !== b.id));
        renderBank();
      });
      list.appendChild(item);
    });
  }

  // ---------------- Note tooltips + thumb fan ----------------
  // Up to 5 notes of the zoomed bar get a numbered, coloured tooltip and a
  // matching big handle on an arc in the right-thumb zone. Drag a handle
  // up/down for pitch, left/right to move the note in time. Swipe on the
  // empty fan area to scroll the window of 5 through the notes.
  const FAN_N = 5;
  const FAN_COLORS = ['#ff7b72', '#ffb454', '#5ed17e', '#58a6ff', '#c792ea'];
  const H_PITCH_STEP = 18;   // px per pitch step when dragging a handle
  let winStart = 0;
  let handles = [];
  let handlesOn = true;

  function windowOf(sc, sl) {
    const evs = sc.measures[sl.m].staves[sl.s];
    if (sl.i < winStart) winStart = sl.i;
    if (sl.i >= winStart + FAN_N) winStart = sl.i - FAN_N + 1;
    winStart = Math.max(0, Math.min(winStart, Math.max(0, evs.length - FAN_N)));
    return evs.slice(winStart, winStart + FAN_N).map((ev, k) => ({ ev, i: winStart + k }));
  }

  function renderTips(sc = score, sl = sel) {
    const box = $('zoom-tips');
    box.innerHTML = '';
    if (!handlesOn || !sl) return;
    const zr = zoomEl.getBoundingClientRect();
    windowOf(sc, sl).forEach(({ ev }, k) => {
      const el = document.getElementById('z' + ev.id);
      if (!el) return;
      const r = el.getBoundingClientRect();
      const head = (el.querySelector('.notehead') || el).getBoundingClientRect();
      const t = document.createElement('div');
      t.className = 'ztip';
      t.textContent = k + 1;
      t.style.background = t.style.borderColor = FAN_COLORS[k];
      t.style.left = (head.left + head.width / 2 - zr.left) + 'px';
      t.style.top = Math.max(2, r.top - zr.top - 30) + 'px';
      box.appendChild(t);
    });
  }

  // Arc around the bottom-right corner (the thumb's pivot).
  function layoutHandles() {
    const fan = $('fan');
    const W = fan.clientWidth, H = fan.clientHeight;
    const R = Math.max(120, Math.min(170, (W - 34 - 28 - 128) / 0.99));
    const size = Math.min(58, R * 0.349 - 4);
    const cx = W - 34, cy = H - 34;
    handles.forEach((h, k) => {
      const a = (8 + k * 20) * Math.PI / 180;       // 8°…88° from horizontal
      Object.assign(h.style, {
        width: size + 'px', height: size + 'px',
        left: (cx - R * Math.cos(a) - size / 2) + 'px',
        top: (cy - R * Math.sin(a) - size / 2) + 'px',
      });
    });
  }

  function updateHandles(sc = score, sl = sel) {
    if (!handles.length || !sl) return;
    const win = windowOf(sc, sl);
    handles.forEach((h, k) => {
      const w = win[k];
      h.hidden = !w || !handlesOn;
      if (!w) return;
      h.dataset.i = w.i;
      h.innerHTML = `<small>${k + 1}</small>${evName(w.ev)}`;
      h.style.borderColor = FAN_COLORS[k];
      h.style.color = FAN_COLORS[k];
      h.classList.toggle('on', w.i === sl.i);
    });
  }

  function setHandlesOn(v) {
    handlesOn = v;
    document.body.classList.toggle('no-handles', !v);
    $('ed-handles').classList.toggle('on', v);
    $('ed-handles').setAttribute('aria-pressed', v);
    try { localStorage.setItem('music-editor-handles', v ? '1' : '0'); } catch (e) {}
    if (sel) { renderTips(); updateHandles(); }
    if (!panel.hidden) document.body.style.paddingBottom = panel.offsetHeight + 'px';
  }

  function wireFan() {
    const fan = $('fan');
    for (let k = 0; k < FAN_N; k++) {
      const h = document.createElement('button');
      h.className = 'handle';
      h.setAttribute('aria-label', 'Note handle ' + (k + 1));
      fan.appendChild(h);
      handles.push(h);
    }
    layoutHandles();
    new ResizeObserver(layoutHandles).observe(fan);

    let hd = null;     // handle drag
    handles.forEach(h => {
      h.addEventListener('pointerdown', e => {
        if (!sel || hd) return;
        e.preventDefault(); e.stopPropagation();
        const target = { m: sel.m, s: sel.s, i: +h.dataset.i };
        if (target.i !== sel.i) setSel(target, { scroll: false });
        hd = { id: e.pointerId, h, x0: e.clientX, y0: e.clientY, axis: null, base: { score, sel }, draft: null, draftSel: null, last: 0 };
        try { h.setPointerCapture(e.pointerId); } catch (err) {}
      });
      h.addEventListener('pointermove', e => {
        if (!hd || e.pointerId !== hd.id) return;
        const dx = e.clientX - hd.x0, dy = e.clientY - hd.y0;
        if (!hd.axis) {
          if (Math.hypot(dx, dy) < 10) return;
          hd.axis = Math.abs(dy) > Math.abs(dx) ? 'v' : 'h';
          hd.h.classList.add('dragging');
        }
        const { score: bs, sel: bsel } = hd.base;
        if (hd.axis === 'v') {
          const steps = Math.round(-dy / H_PITCH_STEP);
          if (steps === hd.last && hd.draft) return;
          hd.last = steps;
          const r = M.shiftPitch(bs, bsel, steps);
          hd.draft = r.score; hd.draftSel = bsel;
          renderZoom(r.score, bsel);
          const ev = M.get(r.score, bsel);
          badge(evName(ev));
          previewNote(M.midiOf(ev));
        } else {
          const len = bs.measures[bsel.m].staves[bsel.s].length;
          const moves = Math.max(-bsel.i, Math.min(len - 1 - bsel.i, Math.trunc(dx / H_STEP)));
          if (moves === hd.last && hd.draft) return;
          hd.last = moves;
          let r = { score: bs, sel: bsel };
          for (let k = 0; k < Math.abs(moves); k++) r = M.swapEvent(r.score, r.sel, Math.sign(moves));
          hd.draft = r.score; hd.draftSel = r.sel;
          renderZoom(r.score, r.sel);
          badge(moves ? (moves > 0 ? `→ ${moves}` : `← ${-moves}`) : '');
        }
      });
      const end = e => {
        if (!hd || e.pointerId !== hd.id) return;
        const d = hd; hd = null;
        d.h.classList.remove('dragging');
        badge('');
        if (e.type === 'pointercancel') { renderZoom(); return; }
        if (!d.axis) { preview(); return; }
        const changed = d.draft && (d.last !== 0 || (d.axis === 'v' && M.get(d.base.score, d.base.sel).rest));
        if (changed) commit({ score: d.draft, sel: d.draftSel }); else renderZoom();
      };
      h.addEventListener('pointerup', end);
      h.addEventListener('pointercancel', end);
    });

    // Swipe on the empty fan area: scroll through notes (one per 44 px),
    // across bar lines; the tooltips and handles follow.
    let sw = null;
    fan.addEventListener('pointerdown', e => {
      if (!sel || e.target.closest('button')) return;
      sw = { id: e.pointerId, x0: e.clientX, y0: e.clientY, done: 0 };
      try { fan.setPointerCapture(e.pointerId); } catch (err) {}
    });
    fan.addEventListener('pointermove', e => {
      if (!sw || e.pointerId !== sw.id) return;
      // up or left = forward, down or right = back
      const d = -(e.clientY - sw.y0) - (e.clientX - sw.x0);
      const want = Math.trunc(d / 44);
      while (sw.done < want) { const n = M.step(score, sel, 1); if (n === sel) break; sw.done++; setSel(n, { scroll: false }); }
      while (sw.done > want) { const n = M.step(score, sel, -1); if (n === sel) break; sw.done--; setSel(n, { scroll: false }); }
    });
    const swEnd = e => { if (sw && e.pointerId === sw.id) { sw = null; scrollSelectionIntoView(); } };
    fan.addEventListener('pointerup', swEnd);
    fan.addEventListener('pointercancel', swEnd);

    let pref = true;
    try { pref = localStorage.getItem('music-editor-handles') !== '0'; } catch (e) {}
    setHandlesOn(pref);
    on('ed-handles', () => setHandlesOn(!handlesOn));
  }

  // ---------------- Wiring ----------------
  function on(id, fn) { $(id).addEventListener('click', fn); }

  function preview() {
    const ev = sel && M.get(score, sel);
    if (ev && !ev.rest) previewNote(M.midiOf(ev));
  }

  function wire() {
    buildKeyboard();

    // Tap on the main score selects the nearest note/rest.
    scoreWrap.addEventListener('click', e => {
      if (selecting) return;
      const pos = hitTest($('score'), e.clientX, e.clientY);
      if (pos) setSel(pos, { scroll: false });
    });
    wireZoomGestures();

    on('ed-close', closePanel);
    on('ed-prev', () => sel && setSel(M.step(score, sel, -1)));
    on('ed-next', () => sel && setSel(M.step(score, sel, 1)));

    document.querySelectorAll('#ed-durs [data-dur]').forEach(b =>
      b.addEventListener('click', () => sel && commit(M.setDuration(score, sel, +b.dataset.dur, M.get(score, sel).dots))));
    on('ed-dot', () => {
      if (!sel) return;
      const ev = M.get(score, sel);
      commit(M.setDuration(score, sel, ev.dur, ev.dots ? 0 : 1));
    });

    on('ed-up', () => { if (sel) { commit(M.nudge(score, sel, 1)); preview(); } });
    on('ed-down', () => { if (sel) { commit(M.nudge(score, sel, -1)); preview(); } });
    on('ed-flat', () => { if (sel) { commit(M.setAccidental(score, sel, -1)); preview(); } });
    on('ed-nat', () => { if (sel) { commit(M.setAccidental(score, sel, 0)); preview(); } });
    on('ed-sharp', () => { if (sel) { commit(M.setAccidental(score, sel, 1)); preview(); } });
    on('ed-rest', () => {
      if (!sel) return;
      commit(M.get(score, sel).rest ? M.toNote(score, sel) : M.toRest(score, sel));
      preview();
    });

    on('oct-down', () => { if (sel && octaveFor(sel.s) > 1) { octave[sel.s]--; renderPanel(); } });
    on('oct-up', () => { if (sel && octaveFor(sel.s) < 7) { octave[sel.s]++; renderPanel(); } });

    on('ed-addbar', () => sel && commit(M.addMeasureAfter(score, sel)));
    on('ed-dupbar', () => { if (sel) { commit(M.duplicateMeasure(score, sel)); toast(`Bar copied — the copy is bar ${sel.m + 1}`); } });
    on('ed-select', enterSelect);
    on('menu-select', enterSelect);
    on('ed-bank', () => { openSheet('bank'); renderBank(); });
    on('menu-bank', () => { closeSheets(); openSheet('bank'); renderBank(); });
    on('bank-close', closeSheets);
    wireBoxSelect();
    wireFan();
    on('ed-delbar', () => sel && commit(M.deleteMeasure(score, sel)));
    on('ed-playhere', () => {
      if (!sel) return;
      const evs = score.measures[sel.m].staves[sel.s];
      let t = sel.m * M.measureTicks(score);
      for (let k = 0; k < sel.i; k++) t += M.ticks(evs[k]);
      playFrom((t / (M.TPW / 4)) * 60 / score.tempo);
    });
    on('ed-reset', () => {
      closeSheets();
      commit({ score: M.sampleScore(), sel: sel ? { m: 0, s: 0, i: 0 } : null });
      toast('Sample restored — ↶ brings your version back');
    });

    const showPiano = v => {
      $('kbd-row').hidden = !v;
      $('ed-piano').classList.toggle('on', v);
      $('ed-piano').setAttribute('aria-expanded', v);
      try { localStorage.setItem('music-editor-piano', v ? '1' : '0'); } catch (e) {}
      if (!panel.hidden) document.body.style.paddingBottom = panel.offsetHeight + 'px';
    };
    let pianoPref = false;
    try { pianoPref = localStorage.getItem('music-editor-piano') === '1'; } catch (e) {}
    showPiano(pianoPref);
    on('ed-piano', () => showPiano($('kbd-row').hidden));

    on('ed-more', () => {
      const row = $('ed-more-row');
      row.hidden = !row.hidden;
      $('ed-more').classList.toggle('on', !row.hidden);
      $('ed-more').setAttribute('aria-expanded', !row.hidden);
      document.body.style.paddingBottom = panel.offsetHeight + 'px';
    });

    // Menu + voices sheets
    on('btn-menu', () => openSheet('menu'));
    on('menu-close', closeSheets);
    on('menu-voices', () => { closeSheets(); openSheet('voices'); renderVoices(); });
    on('voices-close', closeSheets);
    on('backdrop', closeSheets);
    on('voice-add', () => {
      const r = M.addVoice(score);
      commit({ score: r.score });
      // focus the new name so it can be renamed straight away
      const inputs = document.querySelectorAll('#voice-list input');
      inputs[inputs.length - 1]?.scrollIntoView({ block: 'nearest' });
    });

    on('btn-undo', undo);
    on('btn-redo', redo);
    window.addEventListener('keydown', e => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return;
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    });

    window.addEventListener('resize', () => {
      if (!panel.hidden) document.body.style.paddingBottom = panel.offsetHeight + 'px';
    });
  }

  window.Editor = {
    init() {
      score = loadSaved();
      idIndex = M.indexIds(score);
      wire();
      updateHistoryButtons();
      return score;
    },
    get score() { return score; },
    get selection() { return sel; },
    select: setSel,
    undo, redo, closePanel,
  };
})();
