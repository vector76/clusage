# clusage

Runs `claude /usage` in a pseudo-terminal, captures the rendered screen, and
writes it to a file (or stdout).

Useful for scripting or checking your Claude Code usage from outside an
interactive session.

## Requirements

- [Node.js](https://nodejs.org/)
- [Claude Code](https://claude.ai/code) (`claude` on your PATH)

## Install

```bash
cd clusage
npm install
```

## Usage

**Write to `usage.txt` in the current directory:**
```bash
node clusage.js
```

**Print to stdout** (for piping):
```bash
node clusage.js --stdout
```

## Notes

- Must be run from a normal terminal, not from inside a Claude Code session.
- The output width matches your terminal width at the time of running.
- The program exits cleanly on its own — no need to kill it.
