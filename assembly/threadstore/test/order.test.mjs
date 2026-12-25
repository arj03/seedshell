// Reading from two peers at once, whose answers cross each other: in every order they can come
// in, one by one or two together, it ends with no less than reading from one after the other
// does, loses nothing it had, and blames nobody, as both are honest. And where one lies, it
// ends with all that the honest one has, and nothing else.
//
//   node --test assembly/threadstore/test/order.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { network, node, hex } from "../../../test/guest-harness.mjs";

const CTX = new Uint8Array(0), enc = (s) => new TextEncoder().encode(s);
const filesOf = (n) => n.fs.list("").map((k) => [k, n.fs.get(k)]);
/** Everything held of each log and lane, by whose it is: [start, end]. */
async function heldBy(n) {
  const out = {};
  for (const l of await n.store.logs(CTX)) out[`${hex(l.author).slice(0, 4)} log`] = [l.start, l.end];
  for (const l of await n.store.lanes(CTX)) {
    out[`${hex(l.author).slice(0, 4)} ${hex(l.thread).slice(0, 4)}`] = [l.start, l.end];
  }
  return out;
}
/** What `n` says of when each post was signed that is not so, by `real`, the author's store,
 *  which has it all: null for nothing. */
async function wrongCounts(n, real) {
  const [all] = await real.store.heads(CTX), [h] = await n.store.heads(CTX);
  if (!h) return null;
  const is = new Map((await real.store.signedPosts(all)).posts.map((p) => [p.id, p.count]));
  for (const p of (await n.store.signedPosts(h)).posts) {
    const of = `post ${p.index} of ${hex(p.thread).slice(0, 4)}, log from ${h.start}`;
    if (p.exact ? p.count !== is.get(p.id) : p.count < is.get(p.id)) return `${of}: ${p.count}, not ${is.get(p.id)}`;
    if (!p.exact && !h.start) return `${of}: it can tell`;
  }
  return null;
}
/** Whether what is held is all of `had`, or more. */
const isAll = (held, had) =>
  Object.entries(had).every(([what, [start, end]]) => held[what]?.[0] <= start && held[what][1] >= end);

/** An author's threads, and who has what of them: by name, the files of a node with that
 *  part. */
async function world(maxAnswer) {
  const net = network(), options = { quick: true, maxAnswer };
  const author = node(net, { name: "author", ...options });
  const say = async (thread, n = 1) => {
    const items = Array.from({ length: n }, (_, i) => ({ thread: thread ?? (i ? "previous" : null), body: enc(`${i}`) }));
    return (await author.store.publish(CTX, items)).posts[0].thread;
  };
  const copy = async (name, from, ...syncs) => {
    const n = node(net, { name, ...options });
    for (const [k, v] of from ? filesOf(from) : []) n.fs.put(k, v);
    for (const [what, more] of syncs) await n.store.sync([author.key], CTX, what, more);
    return n;
  };
  const T = await say(null, 2), U = await say(null, 3);
  for (let i = 0; i < 3; i++) await say(T);
  const early = await copy("early", null, ["all"]), earlyEnd = await copy("early end", null, ["all", { tail: 2 }]);
  const V = await say(null);
  for (const t of [U, T, V, T]) await say(t, 2);
  const parts = {
    all: author,
    early, "early end": earlyEnd,
    nothing: await copy("nothing", null),
    end: await copy("end", null, ["all", { tail: 3 }]),
    logs: await copy("logs", null, ["logs"]),
    "the log's end": await copy("the log's end", null, ["logs", { tail: 4 }]),
    "one thread": await copy("one thread", null, [[T]]),
    "one thread's end": await copy("one thread's end", null, ["logs", { tail: 2 }], [[T], { tail: 2 }]),
  };
  return { net, options, parts };
}

/** Do `act` on a new reader that has `files` in every order its answers can come in, and
 *  `check` it after each. Of more than MOST orders it is those first, and as many again at
 *  random. Answers how many there were, and whether that is all. */
async function everyOrder({ net, options }, files, act, check) {
  for (let runs = 1, path = []; ; runs++) {
    const reader = node(net, { name: "reader", ...options }), waiting = [], widths = [];
    for (const [k, v] of files) reader.fs.put(k, v);
    net.arrives = () => new Promise((comes) => waiting.push(comes));
    let done = null, failed = null;
    const got = act(reader).then((r) => { done = r ?? true; }, (e) => { failed = e; });
    for (let step = 0; !done && !failed; step++) {
      // Nothing but an answer is waited for, so in a few turns all that can go on has.
      for (let i = 0; i < 4 && !done; i++) await new Promise((r) => setImmediate(r));
      if (done || failed) break;
      assert.ok(waiting.length, "it waits for nothing that comes");
      // One of them, or one and at once another.
      const n = waiting.length, ways = n * n;
      widths.push(ways);
      path[step] ??= runs > MOST ? random(ways) : 0;
      const [first, second] = [Math.floor(path[step] / n), path[step] % n];
      const come = [waiting[first], ...(second === first ? [] : [waiting[second]])];
      for (const comes of come) waiting.splice(waiting.indexOf(comes), 1)[0]();
    }
    await got;
    net.arrives = null;
    if (failed) throw failed;
    await check(reader, done, path);
    net.nodes.delete(hex(reader.key));
    if (runs === 2 * MOST) return { runs, all: false };
    // The next order: the last choice that has another goes on to it.
    const last = widths.findLastIndex((n, i) => path[i] < n - 1);
    if (last < 0 && runs <= MOST) return { runs, all: true };
    path = runs < MOST ? [...path.slice(0, last), path[last] + 1] : [];
  }
}

let seed = +(process.env.SEED ?? 1);
const random = (n) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 12) % n;
const MOST = +(process.env.MOST ?? 7);
test("a copy with a part of a log says of no post that it was signed when it was not", async () => {
  const { parts } = await world(1 << 20);
  for (const [name, n] of Object.entries(parts)) assert.equal(await wrongCounts(n, parts.all), null, name);
});

/** What a peer that lies makes of its answers. */
const LIES = {
  "changes a byte": (b, n) => b.map((x, i) => (i === (n * 7919) % b.length ? x ^ 1 : x)),
  "ends too early": (b, n) => b.subarray(0, (n * 7919) % b.length),
  "says what it said before": (b, n, said) => said[Math.max(0, said.length - 2)] ?? b,
  "says nothing": () => new Uint8Array(0),
};
test("an honest peer beside one that lies, in every order", async (t) => {
  let orders = 0, lied = 0;
  for (const maxAnswer of [1 << 20, SMALL]) {
    const w = await world(maxAnswer), { all: author } = w.parts, liar = w.parts.end;
    const posts = async (n) => (await n.store.posts(null, CTX)).map((p) => `${hex(p.thread)} ${p.index} ${hex(p.id)}`);
    const real = new Set(await posts(author)), whole = await heldBy(author);
    for (const [name, lie] of Object.entries(LIES)) for (const has of ["nothing", "early end", "end"]) {
      let said = [], n = 0;
      w.net.rewrite = (answer, from) => {
        if (from !== liar) return answer;
        said.push(answer);
        const says = Uint8Array.from(lie(answer, ++n, said));
        lied += hex(says) !== hex(answer);
        return says;
      };
      const act = async (r) => { await Promise.all([liar, author].map((p) => r.store.sync([p.key], CTX, "all"))); };
      const { runs } = await everyOrder(w, filesOf(w.parts[has]), act, async (r, _, path) => {
        const at = `${name}, has ${has} [${path}]`;
        assert.deepEqual(await heldBy(r), whole, at);
        for (const p of await posts(r)) assert.ok(real.has(p), `${at}: a post nobody wrote`);
        [said, n] = [[], 0];
      });
      orders += runs;
      w.net.rewrite = null;
    }
  }
  t.diagnostic(`${orders} orders, ${lied} lies`);
  assert.ok(lied > orders);
});

const SMALL = 5600;                         // bytes an answer may have, so that some take several
for (const maxAnswer of [1 << 20, SMALL]) {
  test(`two peers, in every order: ${maxAnswer === SMALL ? "several answers each" : "an answer each"}`, async (t) => {
    const w = await world(maxAnswer), names = Object.keys(w.parts), bad = new Map();
    let orders = 0, cases = 0, whole = 0;
    for (const has of ["nothing", "early", "early end", "logs", "end", "one thread's end"]) for (const [i, a] of names.entries()) for (const b of names.slice(i)) {
      const peers = [w.parts[a], w.parts[b]], start = await heldBy(w.parts[has]), inTurn = [];
      // By who is first it may end differently, where what one has does not reach what another
      // has.
      for (const order of [peers, peers.toReversed()]) {
        const r = node(w.net, { name: "reader", ...w.options });
        for (const [k, v] of filesOf(w.parts[has])) r.fs.put(k, v);
        for (const p of order) assert.deepEqual((await r.store.sync([p.key], CTX, "all")).faults, []);
        inTurn.push(await heldBy(r));
      }
      cases++;
      // Two reads at once, as when an app catches up with one peer and another says there is
      // news.
      const act = async (r) => (await Promise.all(peers.map((p) => r.store.sync([p.key], CTX, "all")))).flatMap((x) => x.faults);
      const { runs, all } = await everyOrder(w, filesOf(w.parts[has]), act, async (r, faults, path) => {
        const is = await heldBy(r), what = `has ${has}, reads ${a} and ${b}`;
        const note = (why) => { if (!bad.has(why)) bad.set(why, []); bad.get(why).push(`${what} [${path}]`); };
        for (const f of faults) note(`blames an honest peer: ${f.why}`);
        if (!isAll(is, start)) note("lost what it had");
        const wrong = await wrongCounts(r, w.parts.all);
        if (wrong) note(`says what is not so: ${wrong}`);
        if (!inTurn.some((had) => isAll(is, had))) note("has less than by asking one after the other");
      });
      orders += runs;
      whole += all;
    }
    t.diagnostic(`${cases} cases, ${orders} orders, every one in ${whole} of them`);
    for (const [why, at] of bad) t.diagnostic(`${at.length} × ${why}: e.g. ${at[0]}`);
    assert.equal(bad.size, 0);
  });
}
