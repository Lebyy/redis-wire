// Redis-style glob matching for SCAN MATCH and PSUBSCRIBE patterns.
// Supports *, ?, [abc], [^a], [a-z] and backslash escapes.

function match(pat, p, str, s) {
  while (p < pat.length) {
    const c = pat[p];
    if (c === '*') {
      while (p + 1 < pat.length && pat[p + 1] === '*') p += 1;
      if (p === pat.length - 1) return true;
      for (let i = s; i <= str.length; i += 1) {
        if (match(pat, p + 1, str, i)) return true;
      }
      return false;
    }
    if (s >= str.length) return false;
    if (c === '?') {
      p += 1;
      s += 1;
      continue;
    }
    if (c === '[') {
      p += 1;
      let negate = false;
      if (pat[p] === '^') {
        negate = true;
        p += 1;
      }
      let hit = false;
      while (p < pat.length) {
        if (pat[p] === '\\' && p + 1 < pat.length) {
          p += 1;
          if (pat[p] === str[s]) hit = true;
          p += 1;
        } else if (pat[p] === ']') {
          p += 1;
          break;
        } else if (p + 2 < pat.length && pat[p + 1] === '-' && pat[p + 2] !== ']') {
          let lo = pat[p];
          let hi = pat[p + 2];
          if (lo > hi) [lo, hi] = [hi, lo];
          if (str[s] >= lo && str[s] <= hi) hit = true;
          p += 3;
        } else {
          if (pat[p] === str[s]) hit = true;
          p += 1;
        }
      }
      if (negate) hit = !hit;
      if (!hit) return false;
      s += 1;
      continue;
    }
    if (c === '\\' && p + 1 < pat.length) p += 1;
    if (pat[p] !== str[s]) return false;
    p += 1;
    s += 1;
  }
  return s === str.length;
}

export function globMatch(pattern, str) {
  return match(pattern, 0, str, 0);
}
