/*
 * The page of «Терминал» (B23): xterm.js with its fit addon, both bundled here (no network). The app talks to it in JSON:
 *   app → page   window.gora.recv(message)   (or a `message` event in the browser preview, wrapped as {gora: "<json>"})
 *   page → app   ReactNativeWebView.postMessage("<json>")   (or window.parent.postMessage({gora: "<json>"}) in the preview)
 *
 * app → page: init {theme, fontSize, readOnly, scrollback}, reset, write {data, end}, font {size}, theme {theme}, readonly {value},
 *             clear, dump {id, lines}, deselect, paste {text}
 * page → app: hello (the page is loaded; repeated until init arrives), ready {cols, rows} (after init), input {data}, resize {cols, rows}, written {end}, mode {appCursor}, selection {text, x, y},
 *             dump {id, text}
 *
 * Touch: xterm's own touch handling is replaced by this file's: a drag scrolls (with a short fling), a long press selects the word and a
 * drag after it extends the selection; the app shows «Копировать» above it. A short tap is left to xterm (it focuses the keyboard).
 */
(function () {
  'use strict';

  var Term = (window.Terminal && window.Terminal.Terminal) || window.Terminal;
  var Fit = (window.FitAddon && window.FitAddon.FitAddon) || window.FitAddon;
  var host = document.getElementById('t');
  var term = null, fit = null, readOnly = false, lastAppCursor = null, lastCols = 0, lastRows = 0;

  function post(message) {
    var text = JSON.stringify(message);
    if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) window.ReactNativeWebView.postMessage(text);
    else if (window.parent && window.parent !== window) window.parent.postMessage({ gora: text }, '*');
  }

  function metrics() {
    var screen = term && term.element && term.element.querySelector('.xterm-screen');
    if (!screen || !term.cols || !term.rows) return null;
    var rect = screen.getBoundingClientRect();
    return { left: rect.left, top: rect.top, w: rect.width / term.cols, h: rect.height / term.rows };
  }

  function reportMode() {
    if (!term) return;
    var value = !!(term.modes && term.modes.applicationCursorKeysMode);
    if (value !== lastAppCursor) { lastAppCursor = value; post({ t: 'mode', appCursor: value }); }
  }

  function applyReadOnly() {
    if (!term) return;
    term.options.disableStdin = readOnly;
    var area = term.textarea;
    if (area) { area.readOnly = readOnly; area.setAttribute('inputmode', readOnly ? 'none' : 'text'); }
  }

  function create(config) {
    if (term) return;
    var theme = config.theme || {};
    term = new Term({
      fontFamily: 'ui-monospace, "Roboto Mono", "Droid Sans Mono", "DejaVu Sans Mono", monospace',
      fontSize: config.fontSize || 13,
      scrollback: config.scrollback || 10000,
      cursorBlink: false,
      cursorStyle: 'block',
      allowProposedApi: true,
      convertEol: false,
      theme: theme,
      altClickMovesCursor: false,
      rightClickSelectsWord: false,
      macOptionIsMeta: false
    });
    fit = new Fit();
    term.loadAddon(fit);
    term.open(host);
    readOnly = !!config.readOnly;
    document.body.style.background = theme.background || '#ffffff';
    applyReadOnly();
    term.onData(function (data) { post({ t: 'input', data: data }); });
    term.onResize(function (size) { lastCols = size.cols; lastRows = size.rows; post({ t: 'resize', cols: size.cols, rows: size.rows }); });
    refit();
    post({ t: 'ready', cols: term.cols, rows: term.rows });
    if (window.ResizeObserver) new ResizeObserver(function () { refit(); }).observe(host);
    window.addEventListener('resize', refit);
  }

  var fitTimer = 0;
  function refit() {
    if (fitTimer) return;
    fitTimer = requestAnimationFrame(function () {
      fitTimer = 0;
      if (!term) return;
      try { fit.fit(); } catch (error) { /* the page has no size yet */ }
      if (term.cols !== lastCols || term.rows !== lastRows) { lastCols = term.cols; lastRows = term.rows; post({ t: 'resize', cols: term.cols, rows: term.rows }); }
    });
  }

  function dump(id, maxLines) {
    var buffer = term.buffer.active, lines = [], i, line, text;
    for (i = 0; i < buffer.length; i++) {
      line = buffer.getLine(i);
      if (!line) continue;
      text = line.translateToString(true);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text; else lines.push(text);
    }
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    if (lines.length > maxLines) lines = lines.slice(lines.length - maxLines);
    post({ t: 'dump', id: id, text: lines.join('\n'), lines: lines.length });
  }

  function recv(message) {
    if (!message || typeof message !== 'object') return;
    switch (message.t) {
      case 'init': create(message); break;
      case 'reset': if (term) { term.reset(); lastAppCursor = null; reportMode(); } break;
      case 'write':
        if (!term) break;
        if (typeof message.end === 'number') {
          var end = message.end;
          term.write(message.data, function () { reportMode(); post({ t: 'written', end: end }); });
        } else term.write(message.data, reportMode);
        break;
      case 'font': if (term) { term.options.fontSize = message.size; refit(); } break;
      case 'theme': if (term) { term.options.theme = message.theme; document.body.style.background = message.theme.background; } break;
      case 'readonly': readOnly = !!message.value; applyReadOnly(); break;
      case 'clear': if (term) term.clear(); break;
      case 'dump': if (term) dump(message.id, message.lines || 10000); break;
      case 'deselect': if (term) term.clearSelection(); break;
      case 'paste': if (term && !readOnly && typeof message.text === 'string') term.paste(message.text); break;
    }
  }
  window.gora = { recv: recv };
  // The page speaks first: the app answers `hello` with `init`. Said again until it is answered (the app may not be listening yet).
  var hellos = 0;
  (function hello() { if (term || hellos++ > 40) return; post({ t: 'hello' }); setTimeout(hello, 400); })();
  window.addEventListener('message', function (event) {
    if (event.data && typeof event.data.gora === 'string') { try { recv(JSON.parse(event.data.gora)); } catch (error) { /* not ours */ } }
  });

  /* ---------- touch: scroll, fling, long press selection ---------- */
  var LONG_MS = 480, SLOP = 9;
  var touch = null, fling = 0;

  function cellAt(x, y) {
    var m = metrics();
    if (!m) return null;
    var col = Math.max(0, Math.min(term.cols - 1, Math.floor((x - m.left) / m.w)));
    var row = Math.max(0, Math.min(term.rows - 1, Math.floor((y - m.top) / m.h)));
    return { col: col, row: row + term.buffer.active.viewportY, viewRow: row, m: m };
  }
  function wordAt(cell) {
    var line = term.buffer.active.getLine(cell.row);
    var text = line ? line.translateToString(false) : '';
    var from = cell.col, to = cell.col;
    if (text.charAt(cell.col) && /\S/.test(text.charAt(cell.col))) {
      while (from > 0 && /\S/.test(text.charAt(from - 1))) from--;
      while (to < text.length - 1 && /\S/.test(text.charAt(to + 1))) to++;
    }
    return { from: cell.row * term.cols + from, to: cell.row * term.cols + to };
  }
  function select(a, b) {
    var from = Math.min(a, b), to = Math.max(a, b);
    term.select(from % term.cols, Math.floor(from / term.cols), to - from + 1);
  }
  function announceSelection() {
    var text = term.getSelection();
    if (!text) { post({ t: 'selection', text: '' }); return; }
    var pos = term.getSelectionPosition(), m = metrics(), top = 0, x = 0;
    if (pos && m) {
      var topRow = pos.start.y - term.buffer.active.viewportY;
      top = m.top + Math.max(0, topRow) * m.h;
      x = m.left + (pos.start.y === pos.end.y ? (pos.start.x + pos.end.x) / 2 : term.cols / 2) * m.w;
    }
    post({ t: 'selection', text: text, x: x, y: top });
  }
  function stopFling() { if (fling) { cancelAnimationFrame(fling); fling = 0; } }

  host.addEventListener('touchstart', function (event) {
    stopFling();
    if (!term || event.touches.length !== 1) { touch = null; return; }
    var t = event.touches[0];
    touch = { x: t.clientX, y: t.clientY, lastY: t.clientY, lastT: Date.now(), v: 0, mode: 'wait', carry: 0, anchor: null, timer: 0, had: !!term.getSelection() };
    touch.timer = setTimeout(function () {
      if (!touch || touch.mode !== 'wait') return;
      var cell = cellAt(touch.x, touch.y);
      if (!cell) return;
      touch.mode = 'select'; touch.anchor = wordAt(cell);
      select(touch.anchor.from, touch.anchor.to);
      post({ t: 'haptic' });
    }, LONG_MS);
  }, { capture: true, passive: true });

  host.addEventListener('touchmove', function (event) {
    if (!touch || !term) return;
    var t = event.touches[0], dx = t.clientX - touch.x, dy = t.clientY - touch.y;
    if (touch.mode === 'wait') {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      clearTimeout(touch.timer); touch.mode = 'scroll';
    }
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();
    if (touch.mode === 'select') {
      var cell = cellAt(t.clientX, t.clientY);
      if (cell) { var here = cell.row * term.cols + cell.col; select(Math.min(touch.anchor.from, here), Math.max(touch.anchor.to, here)); }
      return;
    }
    var m = metrics(), step = m ? m.h : 16, now = Date.now();
    touch.carry += touch.lastY - t.clientY;
    var lines = Math.trunc(touch.carry / step);
    if (lines) { term.scrollLines(lines); touch.carry -= lines * step; }
    var span = Math.max(1, now - touch.lastT);
    touch.v = 0.8 * touch.v + 0.2 * ((touch.lastY - t.clientY) / span);
    touch.lastY = t.clientY; touch.lastT = now;
  }, { capture: true, passive: false });

  function finish(event) {
    if (!touch || !term) return;
    clearTimeout(touch.timer);
    var state = touch; touch = null;
    if (state.mode === 'select') {
      if (event && event.cancelable) event.preventDefault();
      announceSelection();
      return;
    }
    if (state.mode === 'wait' && state.had) { term.clearSelection(); post({ t: 'selection', text: '' }); return; }
    if (state.mode === 'scroll' && Math.abs(state.v) > 0.25) {
      var velocity = state.v * 16, m = metrics(), step = m ? m.h : 16, carry = 0;
      var run = function () {
        carry += velocity; velocity *= 0.94;
        var lines = Math.trunc(carry / step);
        if (lines) { term.scrollLines(lines); carry -= lines * step; }
        fling = Math.abs(velocity) > 0.6 ? requestAnimationFrame(run) : 0;
      };
      fling = requestAnimationFrame(run);
    }
  }
  host.addEventListener('touchend', finish, { capture: true, passive: false });
  host.addEventListener('touchcancel', function () { if (touch) { clearTimeout(touch.timer); touch = null; } }, { capture: true, passive: true });
  host.addEventListener('contextmenu', function (event) { event.preventDefault(); });
})();
