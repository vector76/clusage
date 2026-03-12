#!/usr/bin/env node
'use strict';

const pty = require('node-pty');
const fs  = require('fs');
const path = require('path');

const COLS     = process.stdout.columns || 80;
const ROWS     = process.stdout.rows    || 24;
const SETTLE_MS = 4000; // ms of silence before we capture

// ---------------------------------------------------------------------------
// Minimal VT100 screen buffer
// Handles the cursor-movement escape sequences that \r-based TUIs rely on.
// ---------------------------------------------------------------------------
class Screen {
  constructor(cols, rows) {
    this.cols        = cols;
    this.rows        = rows;
    this.cx          = 0;
    this.cy          = 0;
    this.pendingWrap = false; // VT100 deferred-wrap: set after writing to last col
    this.buf         = Array.from({ length: rows }, () => Array(cols).fill(' '));
  }

  write(data) {
    let i = 0;
    while (i < data.length) {
      const ch = data[i];
      if (ch === '\x1b') {
        this.pendingWrap = false;
        i = this._esc(data, i + 1);
      } else if (ch === '\r') {
        this.cx = 0;
        this.pendingWrap = false;
        i++;
      } else if (ch === '\n') {
        this._newline();
        this.pendingWrap = false;
        i++;
      } else if (ch === '\b') {
        if (this.cx > 0) this.cx--;
        this.pendingWrap = false;
        i++;
      } else if (ch >= ' ' || ch === '\t') {
        const put = ch === '\t' ? '        ' : ch;
        for (const c of put) {
          // If a wrap is pending, do it now before writing the character
          if (this.pendingWrap) {
            this.cx = 0;
            this._newline();
            this.pendingWrap = false;
          }
          if (this.cx < this.cols && this.cy < this.rows) {
            this.buf[this.cy][this.cx] = c;
          }
          if (this.cx >= this.cols - 1) {
            this.pendingWrap = true; // defer wrap until next printable char
          } else {
            this.cx++;
          }
        }
        i++;
      } else {
        i++; // skip other control chars
      }
    }
  }

  _newline() {
    this.cy++;
    if (this.cy >= this.rows) {
      this.buf.shift();
      this.buf.push(Array(this.cols).fill(' '));
      this.cy = this.rows - 1;
    }
  }

  _esc(data, i) {
    if (i >= data.length) return i;
    const type = data[i];

    if (type === '[') {
      // CSI sequence
      i++;
      let params = '';
      while (i < data.length && /[\x30-\x3f]/.test(data[i])) params += data[i++];
      while (i < data.length && /[\x20-\x2f]/.test(data[i])) i++; // intermediate
      const cmd = data[i] ?? '';
      this._csi(params, cmd);
      return i + 1;
    }

    if (type === ']') {
      // OSC — skip to BEL or ST
      i++;
      while (i < data.length) {
        if (data[i] === '\x07') return i + 1;
        if (data[i] === '\x1b' && data[i + 1] === '\\') return i + 2;
        i++;
      }
      return i;
    }

    if (type === '(' || type === ')') return i + 2; // character set
    return i + 1; // other 2-char ESC sequences
  }

  _csi(params, cmd) {
    const ns  = params.replace(/^[^0-9;]/, '').split(';').map(n => parseInt(n) || 0);
    const n   = ns[0] || 1;
    const r   = this.rows, c = this.cols;
    this.pendingWrap = false;

    switch (cmd) {
      case 'A': this.cy = Math.max(0, this.cy - n); break;
      case 'B': this.cy = Math.min(r - 1, this.cy + n); break;
      case 'C': this.cx = Math.min(c - 1, this.cx + n); break;
      case 'D': this.cx = Math.max(0, this.cx - n); break;
      case 'E': this.cy = Math.min(r - 1, this.cy + n); this.cx = 0; break;
      case 'F': this.cy = Math.max(0, this.cy - n); this.cx = 0; break;
      case 'G': this.cx = Math.min(c - 1, Math.max(0, n - 1)); break;
      case 'H': case 'f':
        this.cy = Math.min(r - 1, Math.max(0, (ns[0] || 1) - 1));
        this.cx = Math.min(c - 1, Math.max(0, (ns[1] || 1) - 1));
        break;
      case 'J':
        if (ns[0] === 2 || ns[0] === 3) {
          this.buf = Array.from({ length: r }, () => Array(c).fill(' '));
          this.cx = 0; this.cy = 0;
        } else if (ns[0] === 1) {
          for (let y = 0; y < this.cy; y++) this.buf[y].fill(' ');
          for (let x = 0; x <= this.cx; x++) this.buf[this.cy][x] = ' ';
        } else {
          for (let x = this.cx; x < c; x++) this.buf[this.cy][x] = ' ';
          for (let y = this.cy + 1; y < r; y++) this.buf[y].fill(' ');
        }
        break;
      case 'K':
        if (ns[0] === 1)      for (let x = 0; x <= this.cx; x++) this.buf[this.cy][x] = ' ';
        else if (ns[0] === 2) this.buf[this.cy].fill(' ');
        else                  for (let x = this.cx; x < c; x++) this.buf[this.cy][x] = ' ';
        break;
      case 'S': // scroll up
        for (let i = 0; i < n; i++) { this.buf.shift(); this.buf.push(Array(c).fill(' ')); }
        break;
      case 'T': // scroll down
        for (let i = 0; i < n; i++) { this.buf.pop(); this.buf.unshift(Array(c).fill(' ')); }
        break;
      // 'm' (color), 'h'/'l' (modes), etc. — ignore
    }
  }

  toString() {
    return this.buf
      .map(row => row.join('').trimEnd())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n') // collapse big blank gaps
      .trimEnd();
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
const screen = new Screen(COLS, ROWS);

// Unset CLAUDECODE so we can run from inside another claude session
const env = { ...process.env };
delete env.CLAUDECODE;

const shell    = process.platform === 'win32' ? 'cmd.exe' : 'sh';
const shellArgs = process.platform === 'win32' ? ['/c', 'claude /usage'] : ['-c', 'claude /usage'];

const term = pty.spawn(shell, shellArgs, {
  name: 'xterm-256color',
  cols: COLS,
  rows: ROWS,
  cwd: process.cwd(),
  env,
});

let captured    = false;
let settleTimer = null;

term.onData((data) => {
  screen.write(data);
  resetSettle();
});

term.onExit(() => {
  clearTimeout(settleTimer);
  capture();
});

function resetSettle() {
  clearTimeout(settleTimer);
  settleTimer = setTimeout(capture, SETTLE_MS);
}

function capture() {
  if (captured) return;
  captured = true;

  const text    = screen.toString();
  const toStdout = process.argv.includes('--stdout') || process.argv.includes('-');
  if (toStdout) {
    process.stdout.write(text + '\n');
  } else {
    const outFile = path.join(process.cwd(), 'usage.txt');
    fs.writeFileSync(outFile, text, 'utf8');
    process.stderr.write(`Captured to: ${outFile}\n`);
  }

  // ESC dismisses the /usage dialog, then /exit\r exits cleanly
  try { term.write('\x1b'); } catch (_) {}
  setTimeout(() => {
    try { term.write('/exit\r'); } catch (_) {}
  }, 500);

  // Fallback: if claude hasn't exited in 4s, force kill
  setTimeout(() => {
    try { term.kill(); } catch (_) {}
    process.kill(process.pid, 'SIGKILL');
  }, 4000);
}

term.onExit(() => {
  if (captured) process.exit(0);
})
