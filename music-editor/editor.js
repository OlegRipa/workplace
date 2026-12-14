// Touch-friendly editor: tap the score to select, edit in a zoomed panel
// with big controls, unlimited undo/redo, and auto-save on this device.
// Notes are independent (see model.js): they can be moved freely in pitch
// and time, stacked into chords, and pulled out of chords again.
// Relies on the page's globals: verovio, showScore, playFrom, playSection,
// previewNote, stop, state.
(function () {
  'use strict';
  const M = window.ScoreModel;
  const STORE = 'music-editor-score-v1';
  const $ = id => document.getElementById(id);

  let score = null;
  let sel = null;            // { m, s, i } (i = -1: empty spot at tick t) or null
  let idIndex = new Map();   // note id -> { m, s, i }
  let past = [], future = [];
  let tkZoom = null;
  const octave = [];         // keyboard octave per voice

  const panel = $('editor');
  const zoomEl = $('zoom');
  const scoreWrap = $('score-wrap');

  const ACC_TXT = { '-1': '♭', 0: '', 1: '♯' };
  const noteName = n => n ? n.step + (ACC_TXT[n.alter] || '') + n.oct : '—';
  const cur = () => M.get(score, sel);      // selected note or undefined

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
    if (result.score === score) { if (result.sel) setSel(result.sel); return; }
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
    if (window.Game) window.Game.onScoreChanged(score);
  }

  // ---------------- Selection ----------------
  function setSel(s, opts = {}) {
    sel = M.clampSel(score, s);
    const n = cur();
    if (n) octave[sel.s] = n.oct;          // keyboard follows the selected note
    openPanel();
    renderPanel();
    highlightSelection();
    if (opts.scroll !== false) scrollSelectionIntoView();
  }

  let selectedEls = [];
  function highlightSelection() {
    selectedEls.forEach(el => el.classList.remove('selected'));
    selectedEls = [];
    const n = sel && cur();
    if (!n) return;
    for (const el of [document.getElementById(n.id), document.getElementById('z' + n.id)]) {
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
    if (!sel) return;
    const n = cur();
    const el = n ? document.getElementById(n.id) : document.getElementById(`st${sel.m}_${sel.s}`);
    if (!el) return;
    const r = el.closest('g.staff')?.getBoundingClientRect() || el.getBoundingClientRect();
    const top = document.querySelector('header').offsetHeight + 8;
    const bottom = window.innerHeight - (panel.hidden ? 0 : panel.offsetHeight) - 8;
    if (r.top < top) window.scrollBy(0, r.top - top);
    else if (r.bottom > bottom) window.scrollBy(0, r.bottom - bottom);
  }

  const headRect = el => (el.querySelector('.notehead') || el).getBoundingClientRect();

  // Big-finger hit testing on the main score. First decide WHICH BAR and
  // VOICE the finger is on, from the boxes of the staves (a tap between the
  // staff lines hits no drawn shape, so we can't rely on what's under the
  // finger). Then, inside that bar: the nearest note — or, if the bar is
  // empty, that empty spot at the beat under the finger.
  function staffAt(x, y) {
    let target = null, bestD = Infinity;
    $('score').querySelectorAll('g.staff').forEach(st => {
      const id = /^st(\d+)_(\d+)$/.exec(st.id);
      if (!id) return;
      const r = st.getBoundingClientRect();
      if (x < r.left - 6 || x > r.right + 6) return;
      const vd = y < r.top ? r.top - y : (y > r.bottom ? y - r.bottom : 0);
      const d = vd * 4 + Math.abs(y - (r.top + r.bottom) / 2) * 0.2;   // inside two boxes: the closer centre wins
      if (d < bestD) {
        bestD = d;
        // beats start after a clef / key / time signature at the start of a line
        const sigs = [...st.querySelectorAll('.clef, .keySig, .meterSig')].map(e => e.getBoundingClientRect().right).filter(v => v > 0);
        target = { m: +id[1], s: +id[2], r, left: sigs.length ? Math.max(...sigs) + 4 : r.left };
      }
    });
    return !target || bestD > 400 ? null : target;
  }
  // Beat (in ticks) under x inside a staff box found by staffAt.
  function beatAt(target, x) {
    const beats = M.measureTicks(score) / 16;
    const frac = Math.min(0.999, Math.max(0, (x - target.left) / (target.r.right - target.left)));
    return Math.floor(frac * beats) * 16;
  }
  function hitTest(x, y) {
    const target = staffAt(x, y);
    if (!target) return null;
    const notes = score.measures[target.m].staves[target.s];
    if (!notes.length) return { m: target.m, s: target.s, i: -1, t: beatAt(target, x) };
    let best = null, nd = Infinity;
    notes.forEach((n, i) => {
      const el = document.getElementById(n.id);
      if (!el) return;
      const r = headRect(el);
      const d = Math.abs(x - (r.left + r.width / 2)) + Math.abs(y - (r.top + r.height / 2)) * 0.25;
      if (d < nd) { nd = d; best = i; }
    });
    return { m: target.m, s: target.s, i: best === null ? 0 : best };
  }

  // ---------------- Panel ----------------
  function openPanel() {
    if (!panel.hidden) return;
    panel.hidden = false;
    document.body.classList.add('editing');
    requestAnimationFrame(() => {
      document.body.style.paddingBottom = panel.offsetHeight + 'px';
      layoutHandles();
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
    const n = M.get(sc, sl);
    if (n) document.getElementById('z' + n.id)?.classList.add('selected');
    renderTips(sc, sl);
    updateHandles(sc, sl);
  }

  // Make the whole panel fit below the header — sized from the real
  // visible height (Safari's toolbars included): the space left after the
  // fixed rows goes to the thumb zone first (170–240 px), then to the
  // zoomed bar (70–210 px). On short screens the strip of score above the
  // panel narrows from 64 to 24 px. Only if even the minimums don't fit
  // (piano + ⋯ open on a small phone) does the panel scroll.
  function fitPanel() {
    if (panel.hidden) return;
    const root = document.documentElement;
    const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    const header = document.querySelector('header').offsetHeight;
    // short screens: less score strip above the panel, slimmer swipe strips
    const strip = vh < 600 ? 0 : vh < 720 ? 24 : 64;
    const pad = vh < 600 ? 8 : vh < 720 ? 14 : 26;
    root.style.setProperty('--zoom-pad', pad + 'px');
    const avail = Math.max(300, vh - header - strip);
    root.style.setProperty('--panel-max', avail + 'px');
    const zoomBox = zoomEl.getBoundingClientRect().height;
    const fanNow = $('fan').getBoundingClientRect().height;
    const fixed = panel.scrollHeight - zoomBox - fanNow;         // tabs, rows, gaps, padding
    const rest = avail - fixed - (2 * pad + 2);                   // for the zoomed bar + thumb zone
    // the thumb zone keeps at least 220 px (big handles, no overlaps)
    const fan = Math.max(220, Math.min(240, rest - 90));
    const zoom = Math.max(70, Math.min(210, rest - fan));
    root.style.setProperty('--fan-h', fan + 'px');
    root.style.setProperty('--zoom-max', zoom + 'px');
    root.style.setProperty('--tool-h', Math.min(54, Math.floor((fan - 34) / 3)) + 'px');
    requestAnimationFrame(() => {
      layoutHandles();
      renderTips();                // the zoomed bar changed size: re-place the note numbers
      // still too tall (piano + ⋯ on a small phone)? keep the thumb zone in view
      if (panel.scrollHeight > panel.clientHeight + 1) panel.scrollTop = panel.scrollHeight;
      document.body.style.paddingBottom = panel.offsetHeight + 'px';
    });
  }
  if (window.visualViewport) window.visualViewport.addEventListener('resize', () => requestAnimationFrame(fitPanel));
  window.addEventListener('resize', () => requestAnimationFrame(fitPanel));

  function renderPanel() {
    if (!sel) return;
    const n = cur();
    renderVoiceTabs();
    renderZoom();
    document.querySelectorAll('#ed-durs [data-dur]').forEach(b =>
      b.classList.toggle('on', !!n && +b.dataset.dur === n.dur));
    $('ed-dot').classList.toggle('on', !!(n && n.dots));
    for (const [id, a] of [['ed-flat', -1], ['ed-nat', 0], ['ed-sharp', 1]]) {
      // light ♮ only for a real (written) natural, not for plain in-key notes
      const on = !!n && n.alter === a && (a !== 0 || M.keyAlter(n.step, score.key) !== 0);
      $(id).classList.toggle('on', on);
      $(id).disabled = !n;
    }
    $('ed-del').disabled = !n;
    $('ed-chord').disabled = !n;
    renderKeyboard(n);
    $('ed-oct').textContent = `C${octaveFor(sel.s)}`;
    requestAnimationFrame(fitPanel);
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
    // A key sets the selected note's pitch; on an empty spot it adds a note.
    kbd.addEventListener('click', e => {
      const key = e.target.closest('.key');
      if (!key || !sel) return;
      const midi = 12 * (octaveFor(sel.s) + 1) + +key.dataset.semi;
      previewNote(midi);
      commit(M.setMidi(score, sel, midi));
    });
  }
  function renderKeyboard(n) {
    const midi = n ? M.midiOf(n) : -1;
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

  function on(id, fn) { $(id).addEventListener('click', fn); }

  function preview() {
    const n = sel && cur();
    if (n) previewNote(M.midiOf(n));
  }

  function badge(text) {
    const b = $('zoom-badge');
    b.hidden = !text;
    if (text) b.textContent = text;
  }

  // ---------------- Free 2D dragging (shared by notes and handles) ----------------
  // Up/down = pitch (one staff step per `pitchPx`), left/right = time on an
  // eighth-note grid (one step per `timePx`), both at once. Dropping a note
  // exactly onto another one (same time and length) makes a chord.
  const GRID = 8;   // ticks: an eighth note

  function startMove(base, pitchPx, timePx) {
    return { base, pitchPx, timePx, steps: 0, cells: 0, draft: null, draftSel: null };
  }
  function updateMove(mv, dx, dy) {
    const steps = Math.round(-dy / mv.pitchPx);
    const cells = Math.round(dx / mv.timePx);
    if (mv.draft && steps === mv.steps && cells === mv.cells) return;
    mv.steps = steps; mv.cells = cells;
    const n = M.get(mv.base.score, mv.base.sel);
    const g = Math.min(GRID, M.ticks(n));
    const r = M.moveNote(mv.base.score, mv.base.sel, steps, cells * g);
    if (r.error) return;
    const pitchChanged = !mv.draft || M.midiOf(M.get(r.score, r.sel)) !== M.midiOf(M.get(mv.draft, mv.draftSel));
    mv.draft = r.score; mv.draftSel = r.sel;
    renderZoom(r.score, r.sel);
    const nn = M.get(r.score, r.sel);
    const beat = 1 + nn.start / 16;
    badge(`${noteName(nn)} · bar ${r.sel.m + 1} beat ${+beat.toFixed(2)}`);
    if (pitchChanged) previewNote(M.midiOf(nn));
  }
  function finishMove(mv) {
    badge('');
    if (mv.draft && (mv.steps || mv.cells)) commit({ score: mv.draft, sel: mv.draftSel });
    else renderZoom();
  }

  // ---------------- Gestures in the zoomed bar ----------------
  // Touch a note and drag it anywhere (pitch + time). Tap = select.
  // Swipe on empty space (above/below the notes) = next/previous bar.
  const NOTE_REACH = 44;
  let zdrag = null;

  function staffStepPx() {
    const staff = zoomEl.querySelector('g.staff');
    const ys = staff ? [...staff.children].filter(c => c.tagName === 'path')
      .map(p => p.getBoundingClientRect()).filter(r => r.height < 4 && r.width > 40)
      .map(r => r.top).sort((a, b) => a - b) : [];
    const gap = ys.length >= 5 ? (ys[ys.length - 1] - ys[0]) / (ys.length - 1) : 16;
    return Math.max(gap / 2, 9);
  }

  function zoomHit(x, y) {
    let best = null;
    zoomEl.querySelectorAll('g.note').forEach(el => {
      const pos = idIndex.get(el.id.slice(1));
      if (!pos) return;
      const r = headRect(el);
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const d = Math.hypot(x - cx, (y - cy) * 1.3);
      if (!best || d < best.d) best = { pos, d };
    });
    return best;
  }

  function wireZoomGestures() {
    zoomEl.addEventListener('pointerdown', e => {
      if (!sel || zdrag) return;
      const hit = zoomHit(e.clientX, e.clientY);
      const onNote = !!(hit && hit.d <= NOTE_REACH);
      zdrag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false, onNote, mv: null };
      if (onNote) {
        if (hit.pos.m !== sel.m || hit.pos.i !== sel.i || hit.pos.s !== sel.s) setSel(hit.pos, { scroll: false });
        zdrag.mv = startMove({ score, sel }, staffStepPx(), 30);
      }
      try { zoomEl.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
    });
    zoomEl.addEventListener('pointermove', e => {
      if (!zdrag || e.pointerId !== zdrag.id) return;
      const dx = e.clientX - zdrag.x0, dy = e.clientY - zdrag.y0;
      if (!zdrag.moved) {
        if (Math.hypot(dx, dy) < 10) return;
        zdrag.moved = true;
        if (zdrag.onNote) zoomEl.classList.add('dragging');
      }
      if (zdrag.onNote) updateMove(zdrag.mv, dx, dy);
    });
    const end = e => {
      if (!zdrag || e.pointerId !== zdrag.id) return;
      const d = zdrag; zdrag = null;
      zoomEl.classList.remove('dragging');
      const dx = e.clientX - d.x0, dy = e.clientY - d.y0;
      if (e.type === 'pointercancel') { badge(''); renderZoom(); return; }
      if (!d.moved) { if (d.onNote) preview(); return; }
      if (!d.onNote) {
        if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
          const m = sel.m + (dx < 0 ? 1 : -1);
          if (m >= 0 && m < score.measures.length) setSel({ m, s: sel.s, i: 0 });
        }
        return;
      }
      finishMove(d.mv);
    };
    zoomEl.addEventListener('pointerup', end);
    zoomEl.addEventListener('pointercancel', end);
  }

  // ---------------- Note tooltips + thumb fan ----------------
  // Up to 5 notes of the zoomed bar get a numbered, coloured tooltip and a
  // matching big handle on an arc in the bottom-right thumb zone. Drag a
  // handle anywhere: up/down = pitch, left/right = time. Swipe on the empty
  // fan area to scroll the window of 5 through the notes.
  const FAN_N = 5;
  const FAN_COLORS = ['#ff7b72', '#ffb454', '#5ed17e', '#58a6ff', '#c792ea'];
  let winStart = 0;
  let handles = [];
  let handlesOn = true;

  // Fixed pages of 5 notes per bar: 1–5, 6–10, … (the last page shows
  // whatever is left). The page is the one holding the selected note.
  function windowOf(sc, sl) {
    const notes = sc.measures[sl.m].staves[sl.s];
    winStart = sl.i >= 0 ? Math.floor(sl.i / FAN_N) * FAN_N : 0;
    return notes.slice(winStart, winStart + FAN_N).map((n, k) => ({ n, i: winStart + k }));
  }

  // ‹ prev / next ›: jump a whole page of 5 notes, crossing bar lines.
  function page(dir) {
    if (!sel) return;
    const notes = score.measures[sel.m].staves[sel.s];
    const startOfPage = sel.i >= 0 ? Math.floor(sel.i / FAN_N) * FAN_N : 0;
    if (dir > 0 && sel.i >= 0 && startOfPage + FAN_N < notes.length) {
      return setSel({ m: sel.m, s: sel.s, i: startOfPage + FAN_N }, { scroll: false });
    }
    if (dir < 0 && startOfPage > 0) {
      return setSel({ m: sel.m, s: sel.s, i: startOfPage - FAN_N }, { scroll: false });
    }
    const m = sel.m + dir;
    if (m < 0 || m >= score.measures.length) { toast(dir > 0 ? 'This is the last bar' : 'This is the first bar'); return; }
    const n = score.measures[m].staves[sel.s].length;
    if (!n) return setSel({ m, s: sel.s, i: -1, t: 0 }, { scroll: false });
    // going back: land on the last page of the previous bar
    setSel({ m, s: sel.s, i: dir > 0 ? 0 : Math.floor((n - 1) / FAN_N) * FAN_N }, { scroll: false });
    scrollSelectionIntoView();
  }

  // The handled notes in the zoomed bar: coloured like their handle, with
  // the handle number written next to the note in the same colour.
  function renderTips(sc = score, sl = sel) {
    const box = $('zoom-tips');
    box.innerHTML = '';
    if (!handlesOn || !sl) return;
    const zr = zoomEl.getBoundingClientRect();
    windowOf(sc, sl).forEach(({ n }, k) => {
      const el = document.getElementById('z' + n.id);
      if (!el) return;
      el.classList.add('numbered');
      el.style.setProperty('--nc', FAN_COLORS[k]);
      // the number sits just left of the note (left of its accidental, if
      // any), at the height of the note head, in the note's colour
      const head = headRect(el);
      // (only accidentals that are drawn: implied ones have an empty box)
      const accLefts = [...el.querySelectorAll('.accid')].map(a => a.getBoundingClientRect())
        .filter(r => r.width > 0 && r.height > 0 && Math.abs(r.left - head.left) < head.width * 3).map(r => r.left);
      const left = Math.min(head.left, ...accLefts);
      const t = document.createElement('div');
      t.className = 'znum';
      t.textContent = k + 1;
      t.style.color = FAN_COLORS[k];
      t.style.fontSize = Math.max(12, Math.round(head.height * 1.05)) + 'px';
      t.style.left = (left - zr.left - 3) + 'px';
      t.style.top = (head.top + head.height / 2 - zr.top) + 'px';
      box.appendChild(t);
    });
  }

  // Arc around the bottom-right corner (the thumb's pivot).
  function layoutHandles() {
    const fan = $('fan');
    const W = fan.clientWidth, H = fan.clientHeight;
    if (!W) return;
    // radius limited by the width (tools on the left) and by the height
    const R = Math.max(100, Math.min(170, (W - 34 - 28 - 128) / 0.99, H - 34 - 32));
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
    // Thumb buttons inside the arc: ＋note in the corner, and a ring with
    // ‹prev next to handle 1 and next› next to handle 5.
    const place = (id, r, deg, sz) => {
      const b = $(id), a = deg * Math.PI / 180;
      Object.assign(b.style, { left: (cx - r * Math.cos(a) - sz / 2) + 'px', top: (cy - r * Math.sin(a) - sz / 2) + 'px', width: sz + 'px', height: sz + 'px' });
    };
    const ring = Math.min(112, R - size / 2 - 30);
    const small = Math.min(46, Math.max(40, ring * 0.43 - 2));
    place('ed-add', 0, 0, 52);
    place('ed-prev', ring, 6, small);
    place('ed-playbar', ring, 32, small);
    place('ed-chord', ring, 58, small);
    place('ed-next', ring, 84, small);
  }

  function updateHandles(sc = score, sl = sel) {
    if (!handles.length || !sl) return;
    const win = windowOf(sc, sl);
    handles.forEach((h, k) => {
      const w = win[k];
      h.hidden = !w || !handlesOn;
      if (!w) return;
      h.dataset.i = w.i;
      h.innerHTML = `<small>${k + 1}</small>${noteName(w.n)}`;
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
        hd = { id: e.pointerId, h, x0: e.clientX, y0: e.clientY, moved: false, mv: startMove({ score, sel }, 18, 28) };
        try { h.setPointerCapture(e.pointerId); } catch (err) {}
      });
      h.addEventListener('pointermove', e => {
        if (!hd || e.pointerId !== hd.id) return;
        const dx = e.clientX - hd.x0, dy = e.clientY - hd.y0;
        if (!hd.moved) {
          if (Math.hypot(dx, dy) < 10) return;
          hd.moved = true;
          hd.h.classList.add('dragging');
        }
        updateMove(hd.mv, dx, dy);
      });
      const end = e => {
        if (!hd || e.pointerId !== hd.id) return;
        const d = hd; hd = null;
        d.h.classList.remove('dragging');
        if (e.type === 'pointercancel') { badge(''); renderZoom(); return; }
        if (!d.moved) { preview(); return; }
        finishMove(d.mv);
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
    $('arrange').hidden = true;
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

  // ---------------- Box select ----------------
  // In select mode, dragging on the score draws a box; every note whose
  // head is inside is picked. A tap adds/removes one note. The page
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
    const n = [...picked].filter(id => idIndex.has(id)).length;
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
      $('score').querySelectorAll('g.note').forEach(el => {
        if (!idIndex.has(el.id)) return;
        const r = headRect(el);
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
      if (dy && box.moved) { window.scrollBy(0, dy); updateBox(); }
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
        const pos = hitTest(e.clientX, e.clientY);
        const n = pos && M.get(score, pos);
        if (n) {
          picked = new Set(b.before);
          picked.has(n.id) ? picked.delete(n.id) : picked.add(n.id);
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
      commit(M.clearEvents(score, picked));
      picked = new Set();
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
    $('bank-hint').textContent = 'Paste shows the motif on the score — drag it to where you want it, then tap ✓ Place.';
    list.innerHTML = '';
    if (!bank.length) {
      list.innerHTML = '<div class="bank-empty">No motifs yet. Use ⬚ Select, drag a box over some notes, then “Save”.</div>';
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
      paste.addEventListener('click', () => enterPlace(b));
      item.querySelector('.del').addEventListener('click', () => {
        saveBank(loadBank().filter(x => x.id !== b.id));
        renderBank();
      });
      list.appendChild(item);
    });
  }

  // ---------------- Place a motif ----------------
  // The motif is shown on the score as an orange preview. Drag on the music
  // to move it (bar, beat and voice follow the finger), nudge it a beat with
  // ‹ ›, choose Replace (default: the notes underneath make room) or Add,
  // then ✓ Place. Nothing is changed until Place.
  let placing = null;

  function enterPlace(entry) {
    closeSheets();
    if (selecting) exitSelect();
    const start = sel ? { m: sel.m, s: sel.s, t: Math.floor(M.selTime(score, sel) / 16) * 16 } : { m: 0, s: 0, t: 0 };
    if (sel) closePanel();
    placing = { entry, target: start, replace: true, draft: null, key: '' };
    document.body.classList.add('placing');
    $('placebar').hidden = false;
    $('place-title').textContent = `📍 Drag on the music to place “${entry.name}”`;
    document.body.style.paddingBottom = $('placebar').offsetHeight + 'px';
    updatePlace(true);
  }

  function updatePlace(scrollTo) {
    const p = placing;
    const key = `${p.target.m}|${p.target.s}|${p.target.t}|${p.replace}`;
    if (key === p.key) return;
    p.key = key;
    const r = M.pasteMotif(score, { m: p.target.m, s: p.target.s, i: -1, t: p.target.t }, p.entry.motif, { replace: p.replace });
    const info = $('place-info');
    const where = `Bar ${p.target.m + 1} · beat ${p.target.t / 16 + 1} · ${score.staves[p.target.s].name}`;
    $('place-mode').textContent = p.replace ? 'Replace' : 'Add';
    $('place-mode').classList.toggle('on', p.replace);
    if (r.error) {
      p.draft = null;
      info.textContent = `${where} — ${r.error}`;
      info.classList.add('bad');
      $('place-ok').disabled = true;
      showScore(score);
      return;
    }
    p.draft = r;
    info.textContent = where + (p.replace ? ' — replaces the notes underneath' : ' — added on top of what is there');
    info.classList.remove('bad');
    $('place-ok').disabled = false;
    showScore(r.score);
    for (const id of r.ids) document.getElementById(id)?.classList.add('ghost');
    if (scrollTo) {
      const el = document.getElementById(r.ids[0]);
      const box = el && (el.closest('g.staff') || el).getBoundingClientRect();
      const top = document.querySelector('header').offsetHeight + 8, bottom = window.innerHeight - $('placebar').offsetHeight - 8;
      if (box && (box.top < top || box.bottom > bottom)) window.scrollBy(0, box.top - top - 40);
    }
  }

  function exitPlace(commitIt) {
    const p = placing;
    placing = null;
    document.body.classList.remove('placing');
    $('placebar').hidden = true;
    document.body.style.paddingBottom = '';
    if (commitIt && p && p.draft) {
      commit({ score: p.draft.score, sel: p.draft.sel });
      toast(`“${p.entry.name}” placed — ↶ to undo`);
    } else {
      showScore(score);
    }
  }

  function nudgePlace(dir) {
    const cap = M.measureTicks(score);
    let abs = placing.target.m * cap + placing.target.t + dir * 16;
    abs = Math.max(0, Math.min(abs, score.measures.length * cap - 16));
    placing.target = { ...placing.target, m: Math.floor(abs / cap), t: abs % cap };
    updatePlace(true);
  }

  function wirePlace() {
    let drag = null, raf = 0;
    const follow = () => {
      raf = 0;
      if (!drag) return;
      const st = staffAt(drag.x, drag.y);
      if (st) { placing.target = { m: st.m, s: st.s, t: beatAt(st, drag.x) }; updatePlace(false); }
    };
    scoreWrap.addEventListener('pointerdown', e => {
      if (!placing) return;
      e.preventDefault();
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      try { scoreWrap.setPointerCapture(e.pointerId); } catch (err) {}
      follow();
    });
    scoreWrap.addEventListener('pointermove', e => {
      if (!placing || !drag || e.pointerId !== drag.id) return;
      drag.x = e.clientX; drag.y = e.clientY;
      // near the top/bottom edge: scroll the score
      const top = document.querySelector('header').offsetHeight + 30, bottom = window.innerHeight - $('placebar').offsetHeight - 30;
      if (drag.y < top) window.scrollBy(0, -10); else if (drag.y > bottom) window.scrollBy(0, 10);
      if (!raf) raf = requestAnimationFrame(follow);
    });
    const end = e => { if (drag && e.pointerId === drag.id) drag = null; };
    scoreWrap.addEventListener('pointerup', end);
    scoreWrap.addEventListener('pointercancel', end);
    on('place-left', () => placing && nudgePlace(-1));
    on('place-right', () => placing && nudgePlace(1));
    on('place-mode', () => { if (placing) { placing.replace = !placing.replace; updatePlace(false); } });
    on('place-cancel', () => placing && exitPlace(false));
    on('place-ok', () => placing && exitPlace(true));
  }

  // ---------------- Arrange bars ----------------
  // Every bar as a small picture. Drag ⠿ to move a bar (the others shift),
  // ⧉ copies a bar right after itself, 🗑 removes it, tap opens it.
  let tkThumb = null;
  function openArrange() {
    closeSheets();
    openSheet('arrange');
    renderArrange();
    // start at the top — or at the bar you are working on
    const sheet = $('arrange');
    sheet.scrollTop = 0;
    const cur = sheet.querySelector('.arr-card.cur');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
  function arrangeCommit(result, focusBar) {
    if (result.error) { toast(result.error); return; }
    const ns = sel ? M.clampSel(result.score, { m: focusBar ?? sel.m, s: sel.s, i: 0 }) : null;
    commit({ score: result.score, sel: ns });
    renderArrange();
  }
  function renderArrange() {
    const grid = $('arr-grid');
    if (!tkThumb) {
      tkThumb = new verovio.toolkit();
      tkThumb.setOptions({ scale: 100, svgViewBox: true, adjustPageWidth: true, adjustPageHeight: true,
        breaks: 'none', header: 'none', footer: 'none',
        pageMarginLeft: 10, pageMarginRight: 10, pageMarginTop: 6, pageMarginBottom: 6 });
    }
    grid.innerHTML = '';
    score.measures.forEach((x, m) => {
      const card = document.createElement('div');
      card.className = 'arr-card' + (sel && sel.m === m ? ' cur' : '');
      card.dataset.m = m;
      card.innerHTML = `<div class="arr-top"><span class="arr-num">${m + 1}</span>
        <button class="arr-handle" aria-label="Drag to move bar ${m + 1}">⠿</button>
        <button class="arr-dup" aria-label="Copy bar ${m + 1} after itself">⧉</button>
        <button class="arr-del" aria-label="Remove bar ${m + 1}">🗑</button></div><div class="arr-thumb"></div>`;
      try {
        tkThumb.loadData(M.toMEI(score, { measures: [m], idPrefix: 'a' + m + '_', noMeter: true }));
        card.querySelector('.arr-thumb').innerHTML = tkThumb.renderToSVG(1);
      } catch (e) {}
      card.querySelector('.arr-dup').addEventListener('click', () => { arrangeCommit(M.duplicateMeasure(score, { m, s: 0, i: 0 }), m + 1); toast(`Bar ${m + 1} copied — the copy is bar ${m + 2}`); });
      card.querySelector('.arr-del').addEventListener('click', () => { arrangeCommit(M.deleteMeasure(score, { m, s: 0, i: 0 }), Math.max(0, m - 1)); });
      card.querySelector('.arr-thumb').addEventListener('click', () => { closeSheets(); setSel({ m, s: sel ? sel.s : 0, i: 0 }); });
      wireArrangeDrag(card, m);
      grid.appendChild(card);
    });
  }
  function wireArrangeDrag(card, from) {
    const handle = card.querySelector('.arr-handle');
    let d = null;
    const sheet = $('arrange');
    const targetIndex = (x, y) => {
      const cards = [...$('arr-grid').children];
      let best = null, bestD = Infinity;
      cards.forEach((c, i) => {
        const r = c.getBoundingClientRect();
        const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const dd = dx + dy * 2;
        if (dd < bestD) { bestD = dd; best = { i, after: x > r.left + r.width / 2, c }; }
      });
      return best;
    };
    handle.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation();
      const r = card.getBoundingClientRect();
      const ghost = card.cloneNode(true);
      ghost.classList.add('arr-float');
      Object.assign(ghost.style, { width: r.width + 'px', left: r.left + 'px', top: r.top + 'px' });
      document.body.appendChild(ghost);
      card.classList.add('dragging-src');
      d = { id: e.pointerId, ghost, dx: e.clientX - r.left, dy: e.clientY - r.top, ins: from, x: e.clientX, y: e.clientY, trash: false };
      $('arr-trash').hidden = false;
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
      // keep scrolling while the finger rests near the top/bottom edge
      const tick = () => {
        if (!d) return;
        const sr = sheet.getBoundingClientRect();
        const v = d.trash ? 0 : d.y < sr.top + 70 ? -10 : d.y > sr.bottom - 70 ? 10 : 0;
        if (v) { sheet.scrollTop += v; mark(d.x, d.y); }
        d.raf = requestAnimationFrame(tick);
      };
      d.raf = requestAnimationFrame(tick);
    });
    const overTrash = (x, y) => {
      const r = $('arr-trash').getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top - 10 && y <= r.bottom;
    };
    const mark = (x, y) => {
      document.querySelectorAll('.arr-card').forEach(c => c.classList.remove('drop-before', 'drop-after'));
      d.trash = overTrash(x, y);
      $('arr-trash').classList.toggle('over', d.trash);
      if (d.trash) return;
      const t = targetIndex(x, y);
      if (t) { t.c.classList.add(t.after ? 'drop-after' : 'drop-before'); d.ins = t.i + (t.after ? 1 : 0); }
    };
    handle.addEventListener('pointermove', e => {
      if (!d || e.pointerId !== d.id) return;
      d.x = e.clientX; d.y = e.clientY;
      d.ghost.style.left = (e.clientX - d.dx) + 'px';
      d.ghost.style.top = (e.clientY - d.dy) + 'px';
      mark(e.clientX, e.clientY);
    });
    const end = e => {
      if (!d || e.pointerId !== d.id) return;
      cancelAnimationFrame(d.raf);
      d.ghost.remove();
      $('arr-trash').hidden = true;
      $('arr-trash').classList.remove('over');
      if (d.trash && e.type !== 'pointercancel') {
        card.classList.remove('dragging-src');
        d = null;
        const r = M.deleteMeasure(score, { m: from, s: 0, i: 0 });
        if (!r.error) toast(`Bar ${from + 1} deleted — ↶ to undo`);
        arrangeCommit(r, Math.max(0, from - 1));
        return;
      }
      card.classList.remove('dragging-src');
      document.querySelectorAll('.arr-card').forEach(c => c.classList.remove('drop-before', 'drop-after'));
      const to = d.ins > from ? d.ins - 1 : d.ins;
      d = null;
      if (e.type === 'pointercancel' || to === from) return;
      const r = M.moveMeasure(score, from, to);
      arrangeCommit(r, r.moved);
      toast(`Bar ${from + 1} moved to position ${to + 1}`);
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }

  // Seconds at the start of bar m (and its end).
  const barSeconds = m => {
    const q = 60 / score.tempo, perBar = M.measureTicks(score) / (M.TPW / 4);
    return [m * perBar * q, (m + 1) * perBar * q];
  };

  // ---------------- Wiring ----------------
  function wire() {
    buildKeyboard();

    // Tap on the main score selects the nearest note (or an empty bar).
    scoreWrap.addEventListener('click', e => {
      if (selecting || placing) return;
      const pos = hitTest(e.clientX, e.clientY);
      if (pos) setSel(pos, { scroll: false });
    });
    wireZoomGestures();

    on('ed-close', closePanel);
    on('ed-prev', () => page(-1));
    on('ed-next', () => page(1));

    document.querySelectorAll('#ed-durs [data-dur]').forEach(b =>
      b.addEventListener('click', () => {
        const n = sel && cur();
        if (n) commit(M.setDuration(score, sel, +b.dataset.dur, n.dots));
      }));
    on('ed-dot', () => {
      const n = sel && cur();
      if (n) commit(M.setDuration(score, sel, n.dur, n.dots ? 0 : 1));
    });

    on('ed-up', () => { if (sel && cur()) { commit(M.nudge(score, sel, 1)); preview(); } });
    on('ed-down', () => { if (sel && cur()) { commit(M.nudge(score, sel, -1)); preview(); } });
    on('ed-flat', () => { if (sel) { commit(M.setAccidental(score, sel, -1)); preview(); } });
    on('ed-nat', () => { if (sel) { commit(M.setAccidental(score, sel, 0)); preview(); } });
    on('ed-sharp', () => { if (sel) { commit(M.setAccidental(score, sel, 1)); preview(); } });
    on('ed-del', () => { if (sel && cur()) commit(M.deleteNote(score, sel)); });

    // Thumb buttons
    on('ed-add', () => { if (sel) { commit(M.addNoteAfter(score, sel)); preview(); } });
    on('ed-chord', () => { if (sel && cur()) { commit(M.addChordNote(score, sel)); preview(); } });
    on('ed-playbar', () => {
      if (!sel) return;
      const [t0, t1] = barSeconds(sel.m);
      const ids = new Set(score.measures[sel.m].staves[sel.s].map(n => n.id));
      playSection(t0, t1, id => ids.has(id));
    });

    on('oct-down', () => { if (sel && octaveFor(sel.s) > 1) { octave[sel.s]--; renderPanel(); } });
    on('oct-up', () => { if (sel && octaveFor(sel.s) < 7) { octave[sel.s]++; renderPanel(); } });

    on('ed-addbar', () => sel && commit(M.addMeasureAfter(score, sel)));
    on('ed-delbar', () => sel && commit(M.deleteMeasure(score, sel)));
    on('ed-dupbar', () => { if (sel) { commit(M.duplicateMeasure(score, sel)); toast(`Bar copied — the copy is bar ${sel.m + 1}`); } });
    on('ed-playhere', () => {
      if (!sel) return;
      const t = sel.m * M.measureTicks(score) + M.selTime(score, sel);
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
      if (!panel.hidden) requestAnimationFrame(fitPanel);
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
      requestAnimationFrame(fitPanel);
    });

    // Menu + voices + bank sheets
    on('btn-menu', () => openSheet('menu'));
    on('menu-close', closeSheets);
    on('menu-voices', () => { closeSheets(); openSheet('voices'); renderVoices(); });
    on('voices-close', closeSheets);
    on('backdrop', closeSheets);
    on('voice-add', () => {
      const r = M.addVoice(score);
      commit({ score: r.score });
      const inputs = document.querySelectorAll('#voice-list input');
      inputs[inputs.length - 1]?.scrollIntoView({ block: 'nearest' });
    });
    on('ed-select', enterSelect);
    on('menu-select', enterSelect);
    on('ed-bank', () => { openSheet('bank'); renderBank(); });
    on('menu-bank', () => { closeSheets(); openSheet('bank'); renderBank(); });
    on('bank-close', closeSheets);
    on('ed-arrange', openArrange);
    on('menu-arrange', openArrange);
    on('arr-close', closeSheets);
    on('arr-add', () => arrangeCommit(M.addMeasureAfter(score, { m: score.measures.length - 1, s: 0, i: 0 }), score.measures.length));
    wireBoxSelect();
    wirePlace();
    wireFan();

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
    // used by the game layer: apply an edit result ({ score, sel } or { error })
    apply: commit,
    toast,
  };
})();
