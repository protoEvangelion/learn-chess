// AggroChess 4.6.1 (GPL-3.0, see aggrochess-LICENSE.txt) in a Web Worker.
// Minimal protocol for the review pass: think(fen, ms) and analyze(fen, ms).
// The search is single-threaded and runs until its own time budget is spent,
// so it must stay off the main thread.
'use strict';

const WASM_URL = new URL('aggrochess.wasm', self.location.href);
const enc = new TextEncoder();
const dec = new TextDecoder();
let ex = null;

const imports = {
  env: {
    js_now: () => performance.now(),
    js_random: () => Math.random(),
  },
};

async function init() {
  let result;
  try {
    result = await WebAssembly.instantiateStreaming(fetch(WASM_URL), imports);
  } catch {
    // Fallback for hosts that do not serve .wasm with the right MIME type.
    const buf = await (await fetch(WASM_URL)).arrayBuffer();
    result = await WebAssembly.instantiate(buf, imports);
  }
  ex = result.instance.exports;
  postMessage({ type: 'ready' });
}

function write(s) {
  const bytes = enc.encode(s);
  new Uint8Array(ex.memory.buffer, ex.io_ptr(), bytes.length).set(bytes);
  return bytes.length;
}

function read(n) {
  return dec.decode(new Uint8Array(ex.memory.buffer, ex.io_ptr(), n).slice());
}

/**
 * The module wants `<fen>|<moves>` or a bare UCI move list from the start
 * position. A bare FEN is silently rejected (set_position returns 0) and the
 * engine keeps searching the start position, so the pipe is required.
 */
function positionText(fen) {
  const text = String(fen || '').trim();
  if (!text) return '';
  return text.includes('|') ? text : `${text}|`;
}

onmessage = (e) => {
  const m = e.data;
  if (!ex) {
    postMessage({ type: 'error', id: m && m.id, message: 'engine not ready' });
    return;
  }
  try {
    if (m.type === 'think') {
      ex.set_position(write(positionText(m.fen)));
      const out = read(ex.think(m.ms || 200)).trim().split(/\s+/);
      if (!out[0] || out[0] === 'none') {
        postMessage({ type: 'think', id: m.id, none: true });
      } else {
        // move_see() is the engine's own static exchange score in centipawns:
        // negative means the move gives up material. It is the reliable
        // sacrifice test, because the `sacrifice` flag only marks moves its
        // own sacrifice bonus produced.
        const see = ex.move_see(write(out[0]));
        postMessage({
          type: 'think',
          id: m.id,
          uci: out[0],
          san: out[1],
          score: out[2],
          depth: parseInt(out[3], 10) || 0,
          sacrifice: out[4] === '1',
          swindle: out[5] === '1',
          see,
        });
      }
    } else if (m.type === 'analyze') {
      ex.set_position(write(positionText(m.fen)));
      const out = read(ex.analyze(m.ms || 200)).trim().split(/\s+/);
      if (!out[0] || out[0] === 'none') {
        postMessage({ type: 'analyze', id: m.id, none: true });
      } else {
        postMessage({
          type: 'analyze',
          id: m.id,
          kind: out[0],
          value: parseInt(out[1], 10),
          bestUci: out[2],
          bestSan: out[3],
          depth: parseInt(out[4], 10) || 0,
        });
      }
    } else if (m.type === 'clear') {
      ex.clear_hash();
      postMessage({ type: 'cleared', id: m.id });
    }
  } catch (err) {
    postMessage({ type: 'error', id: m.id, message: String(err) });
  }
};

init().catch((err) =>
  postMessage({ type: 'error', message: 'Failed to load AggroChess: ' + err }),
);
