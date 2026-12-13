/** Minimal glob: `**` any depth, `*` within a segment, `?` one char. */
export function globToRegex(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  // A bare directory ("src/cart" or "src/cart/") covers everything under it.
  if (!/[*?]/.test(glob)) re = re.replace(/\/$/, '') + '(?:/.*)?';
  return new RegExp(`^${re}$`);
}

export const matchesAny = (path: string, globs: string[]): boolean => globs.some((g) => globToRegex(g).test(path));

const hasWild = (seg: string): boolean => /[*?]/.test(seg);

/** One path segment against another: they clash when one covers the other, read as text. */
function segmentsOverlap(a: string, b: string): boolean {
  if (a === b) return true;
  return globToRegex(a).test(b) || globToRegex(b).test(a);
}

/** Segments of a glob. A bare folder ("src/cart") also covers everything under it; a name with an extension is a file. */
function segments(glob: string): string[] {
  const segs = glob.split('/').filter(Boolean);
  const last = segs[segs.length - 1] ?? '';
  if (!hasWild(glob) && !last.slice(1).includes('.')) segs.push('**');
  return segs;
}

/** True when a segment uses a form the walk below does not model (`a**b`, a character class). */
const unmodelled = (glob: string): boolean => glob.includes('[') || glob.split('/').some((seg) => seg.includes('**') && seg !== '**');

function globsOverlap(x: string, y: string): boolean {
  if (x === y) return true;
  if (unmodelled(x) || unmodelled(y)) {
    // Conservative for the rare forms: anything under the same static folder clashes.
    const px = x.split(/[*?[]/)[0];
    const py = y.split(/[*?[]/)[0];
    return globToRegex(x).test(y) || globToRegex(y).test(x) || px.startsWith(py) || py.startsWith(px);
  }
  // A path with no wildcard is matched as the other reads it (a bare path covers what is under it).
  if (globToRegex(x).test(y) || globToRegex(y).test(x)) return true;
  const a = segments(x);
  const b = segments(y);
  const memo = new Map<number, boolean>();
  const walk = (i: number, j: number): boolean => {
    const key = i * (b.length + 1) + j;
    const seen = memo.get(key);
    if (seen !== undefined) return seen;
    let r: boolean;
    if (i === a.length && j === b.length) r = true;
    else if (a[i] === '**') r = walk(i + 1, j) || (j < b.length && walk(i, j + 1));
    else if (b[j] === '**') r = walk(i, j + 1) || (i < a.length && walk(i + 1, j));
    else if (i === a.length || j === b.length) r = false;
    else r = segmentsOverlap(a[i], b[j]) && walk(i + 1, j + 1);
    memo.set(key, r);
    return r;
  };
  return walk(0, 0);
}

/**
 * True when two scopes could touch the same file. Folders are compared exactly (`**` is any depth). Within a file
 * name a wildcard stands for a name the task picks, so two patterns clash only when one covers the other:
 * `migrations/*_a_*.sql` and `migrations/*_b_*.sql` do not, `migrations/*.sql` clashes with both.
 */
export function scopesOverlap(a: string[], b: string[]): boolean {
  return a.some((x) => b.some((y) => globsOverlap(x, y)));
}

/** The first pair of globs that makes two scopes clash, for messages. */
export function overlapPair(a: string[], b: string[]): [string, string] | undefined {
  for (const x of a) for (const y of b) if (globsOverlap(x, y)) return [x, y];
  return undefined;
}
