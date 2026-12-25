/**
 * Fast O(n log n) Patience-anchored line diff engine for archived web texts.
 * Avoids O(n^2) DP worst-case on large web documents while keeping diffs readable.
 */

const MAX_LINES = 4000;

function normalizeLines(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(l => l.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, MAX_LINES);
}

// Longest Increasing Subsequence on (aIdx, bIdx) pairs sorted by aIdx: O(k log k)
function lisPairs(pairs) {
  if (!pairs.length) return [];
  const tails = [];
  const prev = new Int32Array(pairs.length).fill(-1);
  for (let i = 0; i < pairs.length; i++) {
    const val = pairs[i][1];
    let lo = 0, hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]][1] < val) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const out = [];
  for (let cur = tails[tails.length - 1]; cur !== -1; cur = prev[cur]) {
    out.push(pairs[cur]);
  }
  out.reverse();
  return out;
}

function findUniqueAnchors(a, aStart, aEnd, b, bStart, bEnd) {
  const countA = new Map();
  const posA = new Map();
  for (let i = aStart; i < aEnd; i++) {
    const s = a[i];
    const c = (countA.get(s) || 0) + 1;
    countA.set(s, c);
    if (c === 1) posA.set(s, i);
  }
  const countB = new Map();
  const posB = new Map();
  for (let j = bStart; j < bEnd; j++) {
    const s = b[j];
    const c = (countB.get(s) || 0) + 1;
    countB.set(s, c);
    if (c === 1) posB.set(s, j);
  }
  const pairs = [];
  for (let i = aStart; i < aEnd; i++) {
    const s = a[i];
    if (countA.get(s) === 1 && countB.get(s) === 1) {
      pairs.push([i, posB.get(s)]);
    }
  }
  return lisPairs(pairs);
}

// Recursive patience diff with O(n) fallback for duplicate-only blocks
function diffSlice(a, aStart, aEnd, b, bStart, bEnd, ops, depth = 0) {
  // Trim common prefix
  while (aStart < aEnd && bStart < bEnd && a[aStart] === b[bStart]) {
    ops.push({ t: '=', line: a[aStart] });
    aStart++;
    bStart++;
  }
  // Trim common suffix
  const suffix = [];
  while (aStart < aEnd && bStart < bEnd && a[aEnd - 1] === b[bEnd - 1]) {
    suffix.push({ t: '=', line: a[aEnd - 1] });
    aEnd--;
    bEnd--;
  }

  if (aStart < aEnd && bStart < bEnd) {
    const anchors = depth < 16 ? findUniqueAnchors(a, aStart, aEnd, b, bStart, bEnd) : [];
    if (anchors.length > 0) {
      let prevA = aStart;
      let prevB = bStart;
      for (const [ai, bi] of anchors) {
        diffSlice(a, prevA, ai, b, prevB, bi, ops, depth + 1);
        ops.push({ t: '=', line: a[ai] });
        prevA = ai + 1;
        prevB = bi + 1;
      }
      diffSlice(a, prevA, aEnd, b, prevB, bEnd, ops, depth + 1);
    } else {
      // Bounded greedy match by frequency map in O(n) for remaining non-unique block
      const bMap = new Map();
      for (let j = bStart; j < bEnd; j++) {
        let list = bMap.get(b[j]);
        if (!list) { list = []; bMap.set(b[j], list); }
        list.push(j);
      }
      let curB = bStart;
      for (let i = aStart; i < aEnd; i++) {
        const list = bMap.get(a[i]);
        let matchJ = -1;
        if (list) {
          for (let k = 0; k < list.length; k++) {
            if (list[k] >= curB) { matchJ = list[k]; break; }
          }
        }
        if (matchJ >= 0 && matchJ - curB <= 12) {
          while (curB < matchJ) { ops.push({ t: '+', line: b[curB++] }); }
          ops.push({ t: '=', line: a[i] });
          curB++;
        } else {
          ops.push({ t: '-', line: a[i] });
        }
      }
      while (curB < bEnd) ops.push({ t: '+', line: b[curB++] });
    }
  } else {
    while (aStart < aEnd) ops.push({ t: '-', line: a[aStart++] });
    while (bStart < bEnd) ops.push({ t: '+', line: b[bStart++] });
  }

  for (let i = suffix.length - 1; i >= 0; i--) ops.push(suffix[i]);
}

export function diffArchivedTexts(beforeText, afterText, options = {}) {
  const maxDiffChars = Math.max(1024, Math.min(32000, Number(options.maxDiffChars) || 16000));
  const contextLines = Math.max(0, Math.min(5, Number(options.contextLines ?? 2)));
  const a = normalizeLines(beforeText);
  const b = normalizeLines(afterText);
  const ops = [];
  diffSlice(a, 0, a.length, b, 0, b.length, ops, 0);

  let added = 0, removed = 0, unchanged = 0;
  for (const op of ops) {
    if (op.t === '+') added++;
    else if (op.t === '-') removed++;
    else unchanged++;
  }
  const identical = added === 0 && removed === 0;
  const denom = Math.max(1, unchanged + added + removed);
  const similarityRatio = Math.round((unchanged / denom) * 1000) / 1000;

  // Build compact hunked unified diff
  const changedIndices = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].t !== '=') changedIndices.push(i);
  }
  const out = [];
  let truncated = false;
  let totalLen = 0;
  const pushLine = line => {
    if (totalLen + line.length + 1 > maxDiffChars) { truncated = true; return false; }
    out.push(line);
    totalLen += line.length + 1;
    return true;
  };

  if (!identical && changedIndices.length) {
    let idx = 0;
    while (idx < changedIndices.length && !truncated) {
      const start = Math.max(0, changedIndices[idx] - contextLines);
      let end = Math.min(ops.length - 1, changedIndices[idx] + contextLines);
      while (idx + 1 < changedIndices.length && changedIndices[idx + 1] - contextLines <= end + 1) {
        idx++;
        end = Math.min(ops.length - 1, changedIndices[idx] + contextLines);
      }
      if (!pushLine(`@@ lines ${start + 1}..${end + 1} @@`)) break;
      for (let i = start; i <= end; i++) {
        const prefix = ops[i].t === '=' ? ' ' : ops[i].t;
        if (!pushLine(prefix + ' ' + ops[i].line)) break;
      }
      idx++;
    }
  }

  return {
    identical,
    stats: {
      beforeLines: a.length,
      afterLines: b.length,
      addedLines: added,
      removedLines: removed,
      unchangedLines: unchanged,
      similarityRatio
    },
    unifiedDiff: out.join('\n'),
    truncated
  };
}
