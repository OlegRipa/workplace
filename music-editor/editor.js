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
        // tighter spacing = larger notes when the bar is fitted to the width
        spacingLinear: 0.12, spacingNonLinear: 0.45,
        pageMarginLeft: 10, pageMarginRight: 10, pageMarginTop: 10, pageMarginBottom: 10,
      });
    }
    tkZoom.loadData(M.toMEI(sc, { measures: [sl.m], staves: [sl.s], idPrefix: 'z' }));
    zoomEl.querySelector(':scope > svg')?.remove();
    zoomEl.insertAdjacentHTML('afterbegin', tkZoom.renderToSVG(1));
    const id = M.get(sc, sl).id;
    document.getElementById('z' + id)?.classList.add('selected');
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
