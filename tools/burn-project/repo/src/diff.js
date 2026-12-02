'use strict';

const fs = require('fs');

// ---------------------------------------------------------------------------
// Myers O(ND) diff algorithm.
//
// Produces a minimal edit script between two arrays of strings (lines).
// The result is an array of { op, line } where op is one of:
//   'equal' | 'insert' | 'delete'
//
// This is the classic Myers greedy algorithm using a V array indexed by
// diagonal k, tracking the furthest reaching x on each diagonal, followed by
// a full backtrack over the recorded V snapshots to reconstruct the path.
// ---------------------------------------------------------------------------

function myers(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) {
    throw new TypeError('myers(a, b) expects two arrays of strings');
  }
  const n = a.length;
  const m = b.length;
  const max = n + m;

  if (max === 0) {
    return [];
  }

  // V is indexed by k shifted by offset so negative diagonals are addressable.
  const offset = max;
  const size = 2 * max + 2;
  const v = new Int32Array(size);

  // We record the V array after each D step so we can backtrack.
  // trace[d] holds the V state after processing d edits.
  const trace = [];

  let found = false;
  let finalD = 0;

  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      const idx = k + offset;

      let x;
      if (k === -d || (k !== d && v[idx - 1] < v[idx + 1])) {
        // move down (insertion from b)
        x = v[idx + 1];
      } else {
        // move right (deletion from a)
        x = v[idx - 1] + 1;
      }
      let y = x - k;

      // follow the diagonal (equal lines)
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[idx] = x;

      if (x >= n && y >= m) {
        found = true;
        finalD = d;
        // record this iteration's V so backtrack has consistent snapshots
        trace.push(v.slice());
        break;
      }
    }
    if (found) {
      break;
    }
    // snapshot V after this d level (before next d)
    trace.push(v.slice());
  }

  // ---------------------------------------------------------------------
  // Backtrack from (n, m) to (0, 0) using the recorded V snapshots.
  // ---------------------------------------------------------------------
  const script = [];
  let x = n;
  let y = m;

  for (let d = finalD; d > 0; d--) {
    const vPrev = trace[d - 1];
    const k = x - y;
    const idx = k + offset;

    let prevK;
    if (k === -d || (k !== d && vPrev[idx - 1] < vPrev[idx + 1])) {
      prevK = k + 1; // came from insertion (down)
    } else {
      prevK = k - 1; // came from deletion (right)
    }

    const prevX = vPrev[prevK + offset];
    const prevY = prevX - prevK;

    // Walk back over the diagonal of equal lines.
    while (x > prevX && y > prevY) {
      script.push({ op: 'equal', line: a[x - 1] });
      x--;
      y--;
    }

    if (x === prevX) {
      // vertical move means we inserted b[y-1]
      script.push({ op: 'insert', line: b[y - 1] });
      y--;
    } else {
      // horizontal move means we deleted a[x-1]
      script.push({ op: 'delete', line: a[x - 1] });
      x--;
    }
  }

  // Remaining leading equal lines (d = 0 block).
  while (x > 0 && y > 0) {
    script.push({ op: 'equal', line: a[x - 1] });
    x--;
    y--;
  }

  script.reverse();
  return script;
}

// ---------------------------------------------------------------------------
// Format an edit script as standard unified diff text.
// ---------------------------------------------------------------------------

function unified(script, opts) {
  if (!Array.isArray(script)) {
    throw new TypeError('unified(script) expects an array');
  }
  const context = (opts && typeof opts.context === 'number') ? opts.context : 3;

  if (script.length === 0) {
    return '';
  }

  // Build per-side line numbers by walking the script.
  // For each script element we track:
  //   oldLine: 1-based line number in a BEFORE consuming it (for non-insert)
  //   newLine: 1-based line number in b BEFORE consuming it (for non-delete)
  const lines = [];
  let oldNo = 1;
  let newNo = 1;
  for (const step of script) {
    lines.push({
      op: step.op,
      line: step.line,
      oldBefore: oldNo,
      newBefore: newNo,
    });
    if (step.op === 'equal') {
      oldNo++;
      newNo++;
    } else if (step.op === 'delete') {
      oldNo++;
    } else if (step.op === 'insert') {
      newNo++;
    }
  }

  // Determine which script indices are "interesting" (non-equal) and expand
  // them by `context` lines to form hunks.
  const changed = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].op !== 'equal') {
      changed.push(i);
    }
  }

  if (changed.length === 0) {
    return '';
  }

  // Group changed indices into contiguous-in-context regions.
  const hunks = [];
  let hStart = Math.max(0, changed[0] - context);
  let hEnd = Math.min(lines.length - 1, changed[0] + context);

  for (let ci = 1; ci < changed.length; ci++) {
    const cur = changed[ci];
    const curStart = Math.max(0, cur - context);
    const curEnd = Math.min(lines.length - 1, cur + context);

    if (curStart <= hEnd + 1) {
      // overlapping or adjacent context: merge
      if (curEnd > hEnd) {
        hEnd = curEnd;
      }
    } else {
      hunks.push([hStart, hEnd]);
      hStart = curStart;
      hEnd = curEnd;
    }
  }
  hunks.push([hStart, hEnd]);

  const out = [];

  for (const [start, end] of hunks) {
    // Compute old/new start and counts for the @@ header.
    // Lines in [start, end] inclusive.
    let oldCount = 0;
    let newCount = 0;
    let oldStartNo = 0;
    let newStartNo = 0;

    for (let i = start; i <= end; i++) {
      const e = lines[i];
      if (e.op === 'equal') {
        if (oldStartNo === 0 && newStartNo === 0) {
          oldStartNo = e.oldBefore;
          newStartNo = e.newBefore;
        }
        oldCount++;
        newCount++;
      } else if (e.op === 'delete') {
        if (oldStartNo === 0) {
          oldStartNo = e.oldBefore;
        }
        oldCount++;
      } else if (e.op === 'insert') {
        if (newStartNo === 0) {
          newStartNo = e.newBefore;
        }
        newCount++;
      }
    }

    // If a side has zero lines, standard diff uses the line BEFORE the
    // position (start-1). Handle edge cases.
    if (oldCount === 0) {
      oldStartNo = start > 0 ? lines[start - 1].oldBefore : 0;
    }
    if (newCount === 0) {
      newStartNo = start > 0 ? lines[start - 1].newBefore : 0;
    }

    // Conventional unified diff formatting of the range:
    //   @@ -oldStart,oldCount +newStart,newCount @@
    // For empty counts, the start is the line before the empty range.
    const oldRange = oldCount === 0 ? `${oldStartNo - 1},0` : `${oldStartNo},${oldCount}`;
    const newRange = newCount === 0 ? `${newStartNo - 1},0` : `${newStartNo},${newCount}`;

    out.push(`@@ -${oldRange} +${newRange} @@`);

    for (let i = start; i <= end; i++) {
      const e = lines[i];
      if (e.op === 'equal') {
        out.push(' ' + e.line);
      } else if (e.op === 'delete') {
        out.push('-' + e.line);
      } else if (e.op === 'insert') {
        out.push('+' + e.line);
      }
    }
  }

  // Prepend file headers is left to the CLI because a bare script has no paths.
  return out.join('\n') + (out.length ? '\n' : '');
}

// ---------------------------------------------------------------------------
// Apply a unified diff to original text. Throws on any conflict.
// ---------------------------------------------------------------------------

function splitLines(text) {
  // Keep line contents without trailing newline; track whether the text
  // ended with a newline by the splitting behaviour.
  if (text === '') {
    return [];
  }
  const lines = text.split('\n');
  // If the text ends with '\n', split produces a trailing empty string that is
  // not a real line.
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function applyUnified(originalText, patchText) {
  if (typeof originalText !== 'string' || typeof patchText !== 'string') {
    throw new TypeError('applyUnified(originalText, patchText) expects strings');
  }

  const srcLines = splitLines(originalText);
  const patchLines = patchText.split('\n');

  // Parse the patch into a list of hunks.
  const hunks = [];
  let i = 0;

  // Skip any header lines (--- / +++ / diff / index) before hunks.
  while (i < patchLines.length) {
    const ln = patchLines[i];
    if (ln.startsWith('@@')) {
      break;
    }
    i++;
  }

  while (i < patchLines.length) {
    const header = patchLines[i];
    if (header === '') {
      i++;
      continue;
    }
    if (!header.startsWith('@@')) {
      throw new Error(`Unexpected line in patch: ${header}`);
    }
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header);
    if (!m) {
      throw new Error(`Malformed hunk header: ${header}`);
    }
    const oldStart = parseInt(m[1], 10);
    const oldCount = m[2] === undefined ? 1 : parseInt(m[2], 10);
    const newStart = parseInt(m[3], 10);
    const newCount = m[4] === undefined ? 1 : parseInt(m[4], 10);
    i++;

    const body = [];
    let oldSeen = 0;
    let newSeen = 0;

    while (i < patchLines.length) {
      const done = oldSeen >= oldCount && newSeen >= newCount;
      if (done) {
        // Stop if the next line is another hunk header or EOF.
        if (i >= patchLines.length || patchLines[i].startsWith('@@') || patchLines[i] === '') {
          break;
        }
      }
      if (i >= patchLines.length) {
        break;
      }
      const ln = patchLines[i];
      if (ln.startsWith('@@')) {
        break;
      }
      if (ln === '') {
        // A blank line within a hunk body is ambiguous. In practice unified
        // diffs represent a blank context line as a single space " ". A truly
        // empty string here likely means end of patch text; if we still expect
        // more lines, treat it as malformed.
        if (oldSeen >= oldCount && newSeen >= newCount) {
          break;
        }
        throw new Error('Malformed patch: unexpected blank line inside hunk');
      }

      const tag = ln[0];
      const content = ln.slice(1);
      if (tag === ' ') {
        body.push({ op: 'equal', line: content });
        oldSeen++;
        newSeen++;
      } else if (tag === '-') {
        body.push({ op: 'delete', line: content });
        oldSeen++;
      } else if (tag === '+') {
        body.push({ op: 'insert', line: content });
        newSeen++;
      } else if (tag === '\\') {
        // "\ No newline at end of file" — handled at output time; ignore the
        // marker for content purposes here.
        body.push({ op: 'noeol' });
      } else {
        throw new Error(`Malformed patch line: ${ln}`);
      }
      i++;
    }

    hunks.push({ oldStart, oldCount, newStart, newCount, body });
  }

  // Apply hunks in order, tracking a cursor into srcLines.
  const out = [];
  let cursor = 0; // 0-based index into srcLines

  for (const h of hunks) {
    // oldStart is 1-based. For an empty old range, unified diff uses the line
    // before the insertion; convert to a 0-based cursor position.
    let targetStart;
    if (h.oldCount === 0) {
      targetStart = h.oldStart; // line after the given start
    } else {
      targetStart = h.oldStart - 1;
    }

    if (targetStart < cursor) {
      throw new Error('Patch hunks overlap or are out of order');
    }
    if (targetStart > srcLines.length) {
      throw new Error('Patch hunk starts beyond end of input');
    }

    // Copy unchanged lines before the hunk.
    while (cursor < targetStart) {
      out.push(srcLines[cursor]);
      cursor++;
    }

    // Apply the hunk body.
    for (const step of h.body) {
      if (step.op === 'noeol') {
        continue;
      } else if (step.op === 'equal') {
        if (cursor >= srcLines.length || srcLines[cursor] !== step.line) {
          const got = cursor < srcLines.length ? JSON.stringify(srcLines[cursor]) : '<EOF>';
          throw new Error(
            `Conflict at line ${cursor + 1}: expected ${JSON.stringify(step.line)} got ${got}`
          );
        }
        out.push(srcLines[cursor]);
        cursor++;
      } else if (step.op === 'delete') {
        if (cursor >= srcLines.length || srcLines[cursor] !== step.line) {
          const got = cursor < srcLines.length ? JSON.stringify(srcLines[cursor]) : '<EOF>';
          throw new Error(
            `Conflict at line ${cursor + 1}: expected to delete ${JSON.stringify(step.line)} got ${got}`
          );
        }
        cursor++;
      } else if (step.op === 'insert') {
        out.push(step.line);
      }
    }
  }

  // Trailing unchanged lines.
  while (cursor < srcLines.length) {
    out.push(srcLines[cursor]);
    cursor++;
  }

  // Reconstruct text. Preserve trailing newline if original had one (or if
  // output is non-empty and original was empty, keep no trailing newline
  // unless patch content implies one — this tool keeps it simple: match the
  // original's trailing-newline state).
  const hadTrailingNewline = originalText.length > 0 && originalText.endsWith('\n');
  let result = out.join('\n');
  if (hadTrailingNewline && out.length > 0) {
    result += '\n';
  }
  return result;
}

// ---------------------------------------------------------------------------
// Basic statistics over the script.
// ---------------------------------------------------------------------------

function stat(script) {
  if (!Array.isArray(script)) {
    throw new TypeError('stat(script) expects an array');
  }
  let added = 0;
  let removed = 0;
  let unchanged = 0;
  for (const step of script) {
    if (step.op === 'insert') {
      added++;
    } else if (step.op === 'delete') {
      removed++;
    } else if (step.op === 'equal') {
      unchanged++;
    }
  }
  return { added, removed, unchanged };
}

module.exports = {
  myers,
  unified,
  applyUnified,
  stat,
  // Exposed helpers used by the CLI.
  splitLines,
};
