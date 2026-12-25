// Which keys a persona has, and where the logs of those retired end (PERSONA.md, Which keys
// count). It goes only by what it is given, what the persona's posts say: it asks nobody,
// waits for nothing and looks at no clock. So all who hold the same posts work out the same,
// and test/persona-keys.test.mjs tries it by itself. app.json puts it in front of guest.js,
// which reads the posts and writes them.
//
// A persona here is { tree, keys }, as `judge` gives it.

/** A `ref`, 16 hex digits, names a key: a device's is the start of the id of the post that
 *  added it, with the top bit set, so the first is 8 or more. The top key's name its trees:
 *  the number of each and 4 random bytes, and OWN where the top key is a node's own. */
const OWN = "0".repeat(16);
const isDevice = (ref) => ref >= "8";
/** The number of the tree that closes a persona: no other comes after it. */
const CLOSING = 0x7fffffff;
const numberOf = (ref) => parseInt(ref.slice(0, 8), 16);
/** The most keys a persona has, retired ones too. */
const MAX_KEYS = 64;

/** What a persona whose top key's tree is `tree` has said of its keys, `said` (`aboutKeys`),
 * from the top down (PERSONA.md, Which keys count): `keys`, each by its ref, { ref, key, name,
 * over, level, live, words, end }: one level below the key that added it; whether it is in
 * use; the retires of it that count; and the last, the highest key's of those made at once, or
 * null. */
function judge(tree, said) {
  const keys = new Map(), words = [], had = new Set();
  const from = tree ? [{ ref: OWN, level: 0 }] : [];
  for (const k of from) {
    if (k.ref !== OWN) {
      if (keys.has(k.ref) || keys.size >= MAX_KEYS) continue;
      keys.set(k.ref, k);
    }
    for (const { key, whom, ref, name, over, called, ...says } of said.get(k.ref) ?? []) {
      if (called) k.name = called;
      if (whom) words.push({ ...says, whom, by: k });
      // A request adds its key once.
      const once = key && k.ref + toHex(key.subarray(0, ED));
      if (!key || had.has(once)) continue;
      had.add(once);
      from.push({ ref, key, name, over, level: k.level + 1 });
    }
  }
  for (const k of keys.values()) {
    k.words = words.filter((w) => w.whom === k.ref && mayRetire(keys, w.by, k));
    const named = new Set(k.words.flatMap((w) => w.names));
    k.end = k.words.find((w) => !named.has(w.id)) ?? null;
    k.live = !k.end && numberOf(tree) !== CLOSING;
  }
  return { tree, keys };
}
/** Whether the key `by` may retire `k`: it is on a level above, or takes its place, or that of
 * one that did. Only from a level above `k` can one be added in its place. */
function mayRetire(keys, by, k) {
  if (!by || by.level < k.level) return !!by;
  for (let n = by, old; (old = keys.get(n.over)) && n.level <= old.level; n = old) {
    if (old === k) return true;
  }
  return false;
}

/** Work out `p` until it stays the same, as how far a log counts goes by the keys: once for
 *  each device between the top key and the last. `read()` gives what `p`'s posts that count by
 *  then say: { trees, said }, `trees` the refs of the top key's, of which the last counts, and
 *  `said` as `judge` takes it. Answers whether anything moved. */
async function workOut(p, read) {
  const mark = () =>
    JSON.stringify([p.tree, [...p.keys.values()].map((k) => [k.ref, k.live, k.end?.id])]);
  const was = mark();
  for (let before = null; before !== mark();) {
    before = mark();
    const { trees, said } = await read();
    Object.assign(p, judge(trees.toSorted().at(-1) ?? null, said));
  }
  return mark() !== was;
}

/** Where the logs of the keys `refs` of `p` end, by ref: null for one in use, what its retire
 *  says for another, and nothing for one that is not theirs. Of the top key's trees the last
 *  counts. Of a persona not known here, no `p`, nothing can be said. */
function endsOf(p, refs) {
  const last = refs.filter((ref) => !isDevice(ref)).sort().at(-1), out = {};
  for (const ref of refs) {
    const k = p?.keys.get(ref);
    if (!p || k || ref === last) out[ref] = k?.end?.logs ?? null;
  }
  return out;
}

/** What a retire of the key `k` says: { whom, names, logs }, the retires it comes after, and
 *  how far each log of the key goes, { log, count, top }: those `here`, or where it is retired
 *  already, what that said; but for the logs in `cuts`, { count, top } each. */
function retireOf(k, here, cuts = {}) {
  const logs = new Map((k.end?.logs ?? here).map((l) => [l.log, l]));
  for (const [log, cut] of Object.entries(cuts)) logs.set(log, { log, ...cut });
  return { whom: k.ref, names: k.words.map((w) => w.id), logs: [...logs.values()] };
}
