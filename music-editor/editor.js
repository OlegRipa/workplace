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
  const octave = [4, 3];     // keyboard octave per staff (treble, bass)

  const panel = $('editor');
  const zoomEl = $('zoom');
  const scoreWrap = $('score-wrap');

  // ---------------- Storage ----------------
  function loadSaved() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE));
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
    sel = result.sel;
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
  window.onScoreRendered = highlightSelection;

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

  function renderZoom() {
    if (!tkZoom) {
      tkZoom = new verovio.toolkit();
      tkZoom.setOptions({
        scale: 100, svgViewBox: true, adjustPageWidth: true, adjustPageHeight: true,
        breaks: 'none', header: 'none', footer: 'none',
        pageMarginLeft: 30, pageMarginRight: 30, pageMarginTop: 10, pageMarginBottom: 10,
      });
    }
    tkZoom.loadData(M.toMEI(score, { measures: [sel.m], idPrefix: 'z' }));
    zoomEl.innerHTML = tkZoom.renderToSVG(1);
  }

  function renderPanel() {
    if (!sel) return;
    const ev = M.get(score, sel);
    const st = score.staves[sel.s];
    $('ed-label').textContent = `Bar ${sel.m + 1} of ${score.measures.length}`;
    document.querySelectorAll('#ed-staff button').forEach(b =>
      b.classList.toggle('on', +b.dataset.staff === sel.s));
    renderZoom();
    // durations
    document.querySelectorAll('#ed-durs [data-dur]').forEach(b =>
      b.classList.toggle('on', +b.dataset.dur === ev.dur));
    $('ed-dot').classList.toggle('on', !!ev.dots);
    $('ed-rest').textContent = ev.rest ? 'Note' : 'Rest';
    for (const [id, a] of [['ed-flat', -1], ['ed-nat', 0], ['ed-sharp', 1]]) {
      $(id).classList.toggle('on', !ev.rest && ev.alter === a);
      $(id).disabled = ev.rest;
    }
    $('ed-up').disabled = $('ed-down').disabled = false;
    renderKeyboard(ev);
    $('ed-oct').textContent = `C${octave[sel.s]}`;
    void st;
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
      const midi = 12 * (octave[sel.s] + 1) + +key.dataset.semi;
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
      k.classList.toggle('on', 12 * (octave[sel.s] + 1) + +k.dataset.semi === midi);
    });
  }

  // ---------------- Toast ----------------
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.style.bottom = ((panel.hidden ? 0 : panel.offsetHeight) + 12) + 'px';
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 2200);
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
    // Tap in the zoomed bar.
    zoomEl.addEventListener('click', e => {
      const pos = hitTest(zoomEl, e.clientX, e.clientY, 'z');
      if (pos) { setSel(pos); preview(); }
    });

    on('ed-close', closePanel);
    on('ed-prev', () => sel && setSel(M.step(score, sel, -1)));
    on('ed-next', () => sel && setSel(M.step(score, sel, 1)));
    document.querySelectorAll('#ed-staff button').forEach(b =>
      b.addEventListener('click', () => sel && setSel(M.switchStaff(score, sel, +b.dataset.staff))));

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

    on('oct-down', () => { if (sel && octave[sel.s] > 1) { octave[sel.s]--; renderPanel(); } });
    on('oct-up', () => { if (sel && octave[sel.s] < 7) { octave[sel.s]++; renderPanel(); } });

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
      commit({ score: M.sampleScore(), sel: { m: 0, s: 0, i: 0 } });
      toast('Sample restored — Undo brings your version back');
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
