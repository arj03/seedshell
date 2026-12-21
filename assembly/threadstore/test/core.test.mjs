// threadstore's rules (../THREADSTORE.md). These use only the driver's calls, never the bytes on
// the wire or in storage, so they outlast both. A peer that holds an old lane under a new root
// is made honestly, by reading one thread and not another: a reader cannot tell it from one
// that withholds.
//
//   node --test assembly/threadstore/test/core.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { network, node, hex, sha, crashAt } from "../../../test/guest-harness.mjs";

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);
const CTX = new Uint8Array(0);

// A body is the application's, kept apart as a blob: here, every body any node wrote, by hash.
const bodies = new Map();
const textOf = (p) => (p.blen ? bodies.get(hex(p.bodyHash)) ?? null : "");
const publish = (n, items, ctx = CTX) => {
  for (const i of items) if (i.body?.length) bodies.set(hex(sha(i.body)), dec(i.body));
  return n.store.publish(ctx, items);
};

const idOf = async (n) => (await n.store.names.self()).id;
const link = (net, ...nodes) => { for (const n of nodes) net.nodes.set(hex(n.key), n); };
const unlink = (net, ...nodes) => { for (const n of nodes) net.nodes.delete(hex(n.key)); };
const sync = async (n, from, threads, options) => {
  const r = await n.store.sync([from.key], CTX, threads, options);
  assert.deepEqual(r.faults.map((f) => f.why), [], `${n.name} from ${from.name}`);
};
const texts = async (n, author, thread) => (await n.store.posts(author, CTX, [thread])).map(textOf);
/** Every post `n` holds of `author`, as thread and text, in one order. */
const everything = async (n, author) => (await n.store.posts(author, CTX)).map((p) => `${hex(p.thread)} ${textOf(p)}`).sort();
const laneOf = async (n, author, thread) => (await n.store.lanes(CTX)).find((l) => hex(l.author) === hex(author) && hex(l.thread) === hex(thread));

/** Start a thread of `n` posts, "<name> 1" on. */
async function thread(who, name, n = 1) {
  const T = (await publish(who, [{ thread: null, body: enc(`${name} 1`) }])).posts[0].thread;
  for (let i = 2; i <= n; i++) await say(who, T, `${name} ${i}`);
  return T;
}
const say = (who, T, text) => publish(who, [{ thread: T, body: enc(text) }]);

/** What a node that keeps does with what it held before it kept: it reads each log and lane
 *  back to 0 (`older`), then syncs the lanes that shows to be behind. */
async function readBack(n, from) {
  for (const l of await n.store.lanes(CTX)) while (await n.store.older(from.key, l.author, CTX, l.thread, 1000));
  for (const a of await n.store.authors(CTX)) while (await n.store.older(from.key, a, CTX, null, 1000));
  await sync(n, from, "all");
}

/** An author with threads T and U, and a `laggard` that held both, then read only U after
 *  both grew: it has the newest root, T as it was and U as it is. */
async function lagging() {
  const net = network();
  const author = node(net, { name: "author" }), laggard = node(net, { name: "laggard" });
  const T = await thread(author, "T"), U = await thread(author, "U");
  await sync(laggard, author, [T, U]);
  return {
    net, author, laggard, T, U, A: await idOf(author),
    async grow() {
      await say(author, T, "T 2");
      await say(author, U, "U 2");
      await sync(laggard, author, [U]);
    },
  };
}

// ---- lanes move on their own ------------------------------------------------------------------

test("a read brings what was asked for, and a lane left behind says so", async () => {
  const { laggard, author, T, U, A, grow } = await lagging();
  await grow();
  assert.deepEqual(await texts(laggard, A, U), ["U 1", "U 2"]);
  assert.deepEqual(await texts(laggard, A, T), ["T 1"], "T was not asked for");
  const l = await laneOf(laggard, A, T);
  assert.deepEqual([l.count, l.latest], [1, 2], "held at 1 post, and its tree's log shows 2");
  await sync(laggard, author, [T]);
  const now = await laneOf(laggard, A, T);
  assert.deepEqual([now.count, now.latest], [2, 2]);
});

test("an old lane under a new root is taken as of its update, and an honest peer brings the rest", async () => {
  const { net, laggard, author, T, A, grow } = await lagging();
  await grow();
  const reader = node(net, { name: "reader" });
  await sync(reader, laggard, [T]);
  assert.deepEqual(await texts(reader, A, T), ["T 1"]);
  assert.equal((await laneOf(reader, A, T)).count, 1);
  await sync(reader, author, [T]);
  assert.deepEqual(await texts(reader, A, T), ["T 1", "T 2"]);
  assert.equal((await laneOf(reader, A, T)).count, 2);
});

test("a newer root with an older lane moves the log on and the lane not back", async () => {
  const { net, laggard, author, T, U, A } = await lagging();
  const reader = node(net, { name: "reader" });
  await say(author, T, "T 2");
  await sync(reader, author, [T, U]);
  await say(author, U, "U 2");
  await sync(laggard, author, [U]);                      // newer root than the reader's, older T
  assert.deepEqual(await texts(laggard, A, T), ["T 1"], "setup: the laggard's T is the older one");
  await sync(reader, laggard, [T, U]);
  assert.deepEqual([await texts(reader, A, T), await texts(reader, A, U)], [["T 1", "T 2"], ["U 1", "U 2"]]);
  // T's proof has grown with the log: another node checks it.
  const checker = node(net, { name: "checker" });
  await sync(checker, reader, [T, U]);
  assert.deepEqual(await everything(checker, A), await everything(reader, A));
});

test("two peers that each have part of what changed add up", async () => {
  const net = network();
  const author = node(net, { name: "author" });
  const [onlyT, onlyU, reader] = ["only t", "only u", "reader"].map((name) => node(net, { name }));
  const T = await thread(author, "T"), U = await thread(author, "U"), A = await idOf(author);
  for (const n of [onlyT, onlyU, reader]) await sync(n, author, [T, U]);
  await say(author, T, "T 2");
  await say(author, U, "U 2");
  await sync(onlyT, author, [T]);
  await sync(onlyU, author, [U]);
  assert.deepEqual([await texts(onlyT, A, U), await texts(onlyU, A, T)], [["U 1"], ["T 1"]], "setup: each has only part of what changed");
  unlink(net, author);
  await sync(reader, onlyT, [T, U]);
  await sync(reader, onlyU, [T, U]);
  assert.deepEqual([await texts(reader, A, T), await texts(reader, A, U)], [["T 1", "T 2"], ["U 1", "U 2"]]);
});

test("one honest peer is enough, in whatever order it is asked among those that withhold", async () => {
  const { net, laggard, author, T, U, A, grow } = await lagging();
  const stale = node(net, { name: "stale" });
  await sync(stale, author, [T, U]);                     // and never again
  await grow();
  assert.deepEqual(await texts(laggard, A, T), ["T 1"], "the laggard withholds T 2");
  const peers = [stale, laggard, author];
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const order of orders) {
    const reader = node(net, { name: "reader " + order.join("") });
    let seen = [0, 0];
    for (const i of order) {
      await sync(reader, peers[i], [T, U]);
      const held = [(await texts(reader, A, T)).length, (await texts(reader, A, U)).length];
      assert.ok(held[0] >= seen[0] && held[1] >= seen[1], `order ${order}: went back at ${peers[i].name}`);
      seen = held;
    }
    assert.deepEqual(seen, [2, 2], `order ${order}`);
  }
});

// ---- views: the end of a log ----------------------------------------------------------------

test("the end of an author's log is its newest threads, and reading back from it the older", async () => {
  const net = network();
  const author = node(net, { name: "author" }), reader = node(net, { name: "reader" });
  const made = [];
  for (let i = 0; i < 30; i++) made.push(hex(await thread(author, "t" + i)));
  await say(author, Buffer.from(made[3], "hex"), "t3 again");
  const A = await idOf(author);
  const before = net.stats.frames;
  await sync(reader, author, "logs", { tail: 8 });
  assert.equal(net.stats.frames - before, 1);
  const shown = async () => (await reader.store.threads(CTX)).map((t) => [hex(t.thread), t.count, t.held]);
  const newest = [[made[3], 2, 0], ...[29, 28, 27, 26, 25, 24, 23].map((i) => [made[i], 1, 0])];
  assert.deepEqual(await shown(), newest);
  assert.deepEqual(await reader.store.lanes(CTX), [], "no lane came");
  assert.equal(await reader.store.older(author.key, A, CTX, null, 8), 8);
  assert.deepEqual(await shown(), [...newest, ...[22, 21, 20, 19, 18, 17, 16, 15].map((i) => [made[i], 1, 0])]);
});

test("what a peer holds in every context is listed only as far as a reader may read it, and each is then synced", async () => {
  const net = network();
  const open = new Set();
  const author = node(net, { name: "author", mayRead: (self, peer, who, context) => open.has(dec(context)) });
  for (const name of ["one", "two", "hidden"]) await publish(author, [{ thread: null, body: enc(name) }], enc(name));
  open.add("one").add("two");
  const reader = node(net, { name: "reader" });
  const listed = await reader.store.list(author.key, null);
  const contexts = [...new Set(listed.map((l) => dec(l.context)))].sort();
  assert.deepEqual(contexts, ["one", "two"]);
  for (const c of contexts) assert.deepEqual((await reader.store.sync([author.key], enc(c), "all")).faults, []);
  assert.equal((await reader.store.posts(await idOf(author), enc("two"))).length, 1);
  assert.deepEqual(await reader.store.authors(enc("hidden")), []);
});

// ---- keepers ----------------------------------------------------------------------------------

for (const [had, first] of [
  ["one thread", (n, author, threads) => sync(n, author, [threads[1]])],
  ["the newest post of each thread", (n, author) => sync(n, author, "all", { tail: 1 })],
]) {
  test(`a node that held ${had} and starts keeping reads it back, and has all of an author`, async () => {
    const net = network();
    const author = node(net, { name: "author" });
    let keeping = false;
    const keeper = node(net, { name: "keeper", keeps: () => keeping });
    const threads = [];
    for (const name of ["a", "b", "c"]) threads.push(await thread(author, name, 3));
    const A = await idOf(author);
    await first(keeper, author, threads);
    keeping = true;
    await readBack(keeper, author);
    assert.deepEqual(await everything(keeper, A), await everything(author, A));
    await say(author, threads[0], "a 4");
    await sync(keeper, author, "all");
    assert.deepEqual(await everything(keeper, A), await everything(author, A));
    // It is complete, its log from 0 too: another keeper gets all of it from this one alone.
    const second = node(net, { name: "second", keeps: () => true });
    unlink(net, author);
    await sync(second, keeper, "all");
    assert.deepEqual(await everything(second, A), await everything(author, A));
  });
}

test("a keeper takes only what starts at 0, from holders of parts, and they add up", async () => {
  const net = network();
  const author = node(net, { name: "author" });
  const threads = [];
  for (const name of ["a", "b"]) threads.push(await thread(author, name, 2));
  const A = await idOf(author), all = await everything(author, A);
  const hasA = node(net, { name: "has a" }), hasB = node(net, { name: "has b" }), tails = node(net, { name: "has the log and tails" });
  await sync(hasA, author, [threads[0]]);
  await sync(hasB, author, [threads[1]]);
  await sync(tails, author, "all", { tail: 1 });
  await tails.store.older(author.key, A, CTX, null, 100);              // the whole log
  unlink(net, author);
  const keeper = node(net, { name: "keeper", keeps: () => true });
  await sync(keeper, hasA, "all");
  assert.deepEqual(await keeper.store.authors(CTX), [], "a log that starts past 0 is not taken");
  await sync(keeper, tails, "all");
  assert.deepEqual(await keeper.store.lanes(CTX), [], "the log is, and no lane that starts past 0");
  await sync(keeper, hasB, "all");
  await sync(keeper, hasA, "all");
  assert.deepEqual(await everything(keeper, A), all);
});

test("a sync ends with all it asked for, where another took the log meanwhile", async () => {
  const net = network();
  const author = node(net, { name: "author" }), reader = node(net, { name: "reader" });
  const T = await thread(author, "T"), A = await idOf(author), answer = author.store.onFrame;
  author.store.onFrame = async (peer, frame) => {
    author.store.onFrame = answer;
    await sync(reader, author, "logs");
    return await answer(peer, frame);
  };
  await sync(reader, author, "all");
  assert.deepEqual(await texts(reader, A, T), ["T 1"]);
});

// ---- keys -------------------------------------------------------------------------------------

// Three names for keys. Their numbers say nothing: only `after` says which is after which.
const FIRST = 7, LATER = 3, LAST = 5;

/** One author, `P`, who signs with whichever key a node is given, and the order of the keys:
 *  all threadstore is told of them. */
function keyed() {
  const P = sha(enc("an author")), keys = new Map(), order = [FIRST, LATER, LAST], selves = new Map();
  const named = (ref) => ({ ref, key: keys.get(ref) });
  const names = (node) => ({
    async self() { return selves.get(node); },
    async keyOf(id, ref = null) {
      const k = ref ?? order.findLast((r) => keys.has(r));
      return hex(id) === hex(P) && keys.has(k) ? named(k) : null;
    },
    async admit(id, ref) {
      return hex(id) === hex(P) && keys.has(ref) && ref === order.findLast((r) => keys.has(r));
    },
    async after(id, a, b) { return order.indexOf(a) > order.indexOf(b); },
    async listed(trees) { return trees; },
  });
  const become = async (n, ref) => {
    keys.set(ref, await n.host.call("identity/hybrid-key", new Uint8Array(0)));
    selves.set(n, { id: P, ...named(ref) });
  };
  return { P, names, become };
}

test("a new key's tree has the old key's posts, signed again, and the old tree counts no more", async () => {
  const { P, names, become } = keyed();
  const net = network();
  const [old, next, reader] = ["old device", "new device", "reader"].map((name) => node(net, { name, names }));
  await become(old, FIRST);
  const T = await thread(old, "T");
  await sync(reader, old, [T]);
  await become(next, LATER);
  await sync(next, old, [T]);
  await say(next, T, "T 2");
  await sync(reader, next, [T]);
  assert.deepEqual(await texts(reader, P, T), ["T 1", "T 2"]);
  assert.deepEqual((await reader.store.lanes(CTX)).map((l) => [l.ref, l.count]), [[LATER, 2]]);
});

test("the old key adds nothing once the new one has started over, for a new reader too", async () => {
  const { P, names, become } = keyed();
  const net = network();
  const [old, next, reader] = ["old device", "new device", "reader"].map((name) => node(net, { name, names }));
  await become(old, FIRST);
  const T = await thread(old, "T");
  await sync(reader, old, [T]);
  await become(next, LATER);
  await sync(next, old, [T]);
  await say(next, T, "T 2");
  await sync(reader, next, [T]);
  // The old key goes on writing, as a thief with it would.
  await say(old, T, "from the old key");
  await sync(reader, old, [T]);
  assert.deepEqual(await texts(reader, P, T), ["T 1", "T 2"]);
  // A reader new to both knows the later key is current, so it refuses the old key's tree,
  // and has its posts from the later key's.
  const late = node(net, { name: "late", names });
  const early = await late.store.sync([old.key], CTX, [T]);
  assert.match(early.faults[0]?.why ?? "", /retired key/);
  assert.deepEqual(await texts(late, P, T), []);
  await sync(late, next, [T]);
  assert.deepEqual(await texts(late, P, T), ["T 1", "T 2"]);
  await say(old, T, "and more");
  await sync(late, old, [T]);
  assert.deepEqual(await texts(late, P, T), ["T 1", "T 2"]);
});

test("a new key starts over as it syncs its posts back, so a reader new to both takes them", async () => {
  const { P, names, become } = keyed();
  const net = network();
  const [old, next, late] = ["old device", "new device", "late"].map((name) => node(net, { name, names }));
  await become(old, FIRST);
  const T = await thread(old, "T", 2);
  // The new device writes nothing, but its sync signs the old posts again.
  await become(next, LATER);
  await sync(next, old, [T]);
  await sync(late, next, "all");
  assert.deepEqual(await texts(late, P, T), ["T 1", "T 2"]);
});

for (const [which, ref] of [["the same key", FIRST], ["its next key", LATER]]) {
  test(`an author restored on ${which}, held, loses nothing to a stale peer met first`, async () => {
    const { P, names, become } = keyed();
    const net = network();
    const [old, stale, whole, late] = ["old device", "stale", "whole", "late"]
      .map((name) => node(net, { name, names }));
    await become(old, FIRST);
    const T = await thread(old, "T");
    await sync(stale, old, "all");
    await say(old, T, "T 2");
    await sync(whole, old, "all");
    unlink(net, old);
    const seed = sha(enc(ref === FIRST ? "old device" : "new device"));
    const next = node(net, { name: "restored", seed, names });
    await become(next, ref);
    const me = await next.store.names.self(), found = [];
    me.held = "not yet";
    next.store.names.compared = async (f) => { found.push([f.peer, f.theirs, f.mine]); };
    await sync(next, stale, "all");
    await assert.rejects(say(next, T, "too soon"), /not yet/);
    await sync(next, whole, "all");
    await sync(next, stale, "all");
    assert.deepEqual(found,
      [[hex(stale.key), 1, 1], [hex(whole.key), 2, 2], [hex(stale.key), 1, 2]]);
    me.held = null;
    await say(next, T, "T 3");
    await sync(late, next, "all");
    assert.deepEqual(await texts(late, P, T), ["T 1", "T 2", "T 3"]);
  });
}

/** A thief with the first key of an author writes among their posts in T and starts X, and
 *  `reader` takes it all. The author comes back on the next key and leaves out, of the posts
 *  listed in the order they were signed, those numbered in `out`; they may crash at write
 *  `dies` of that. */
async function robbed(out, dies = Infinity) {
  const { P, names, become } = keyed();
  const net = network();
  const [old, next, reader, tail, late] = ["old device", "new device", "reader", "tail", "late"]
    .map((name) => node(net, { name, names }));
  await become(old, FIRST);
  const T = await thread(old, "T", 2);
  await say(old, T, "thief 1");
  const X = await thread(old, "thief X");
  await say(old, T, "T 3");
  await say(old, X, "thief 2");
  await sync(reader, old, "all");
  await sync(tail, old, "all", { tail: 2 });
  await become(next, LATER);
  const me = await next.store.names.self();
  let found = null;
  me.held = "not yet";
  next.store.names.compared = async (f) => { found = f; };
  await sync(next, reader, "all");
  assert.deepEqual([found.posts.length, found.whole], [6, true]);
  me.leftOut = out.map((i) => found.posts[i].id);
  me.held = null;
  const restart = crashAt(next, dies);
  await next.store.sync([reader.key], CTX, "all").catch(() => {});
  restart();
  await sync(next, reader, "all");
  const shown = async (n) => (await n.store.posts(P, CTX)).map(textOf).sort();
  return { net, P, old, next, reader, tail, late, T, X, shown };
}
const THIEFS = [2, 3, 5], MINE = ["T 1", "T 2", "T 3"];

test("what a thief signed with the old key is left out, for those who had it too", async () => {
  const w = await robbed(THIEFS), { net, old, next, reader, tail, late, T, X } = w;
  assert.deepEqual(await w.shown(next), MINE);
  const { changed } = await reader.store.sync([next.key], CTX, "all");
  assert.ok(changed.some((c) => hex(c.thread) === hex(X)), "a thread gone is one that changed");
  await sync(tail, next, "all");
  for (const n of [reader, tail]) assert.deepEqual(await w.shown(n), MINE, n.name);
  // One who had the thief's posts hands the history on without them, after a restart too.
  reader.store = reader.open();
  assert.deepEqual(await w.shown(reader), MINE);
  unlink(net, old, next, tail);
  await sync(late, reader, "all");
  assert.deepEqual(await w.shown(late), MINE);
  // The thief writes on, to no one who knows of the new key, and the author does.
  link(net, old, next);
  await say(old, T, "thief 3");
  for (const n of [reader, late]) await n.store.sync([old.key], CTX, "all");
  await say(next, T, "T 4");
  for (const n of [reader, late]) {
    await sync(n, next, "all");
    assert.deepEqual(await w.shown(n), [...MINE, "T 4"], n.name);
  }
});

test("leaving posts out survives a crash between any two writes, the author's or a reader's", async () => {
  for (const who of ["next", "reader"]) {
    for (let dies = 1; ; dies++) {
      const w = await robbed(THIEFS, who === "next" ? dies : Infinity), { next, reader, late } = w;
      const restart = crashAt(reader, who === "reader" ? dies : Infinity);
      await reader.store.sync([next.key], CTX, "all").catch(() => {});
      restart();
      await sync(reader, next, "all");
      await sync(late, reader, "all");
      for (const n of [next, reader, late]) {
        assert.deepEqual(await w.shown(n), MINE, `${n.name}, ${who} crashed at write ${dies}`);
      }
      if (w[who].died) continue;
      assert.ok(dies > 1, "the crash was never reached");
      break;
    }
  }
});

/** Two devices of one key that both had "T 1" and then wrote apart, `as` and `bs`, a "U" as a
 *  thread, each read by a peer, and the author back on the next key, not yet confirmed:
 *  `told(peer)` syncs it from that peer, and answers whether the peer has another history, as
 *  `others` has of each peer by its key in hex. `has(n)` is what `n` has of the author's. */
async function apart(as, bs) {
  const { P, names, become } = keyed();
  const net = network(), make = (name, seed = name) =>
    node(net, { name, seed: sha(enc(seed)), names });
  const a = make("a", "device");
  const [ra, rb, next, late] = ["ra", "rb", "next", "late"].map((n) => make(n));
  await become(a, FIRST);
  const T = await thread(a, "T");
  for (const r of [ra, rb]) await sync(r, a, "all");
  const b = make("b", "device");
  await become(b, FIRST);
  await sync(b, ra, "all");
  const write = (n, t) => (t === "U" ? thread(n, t) : say(n, T, t));
  for (const t of as) await write(a, t);
  for (const t of bs) await write(b, t);
  link(net, a);
  await sync(ra, a, "all");
  link(net, b);
  await sync(rb, b, "all");
  await become(next, LATER);
  const me = await next.store.names.self(), others = new Map();
  me.held = "not yet";
  const told = async (peer) => {
    next.store.names.compared = async (f) => { others.set(f.peer, f.other); };
    await next.store.sync([peer.key], CTX, "all");
    return others.get(hex(peer.key));
  };
  const has = async (n) => (await n.store.posts(P, CTX)).map(textOf).sort();
  return { me, ra, rb, next, late, told, others, has };
}

test("a peer with another history of the author's is told from one behind or ahead", async () => {
  for (const [as, bs, other] of [
    [["A"], ["B"], true], [["A"], ["B", "C"], true], [["A", "B"], ["C"], true],
    [["A", "B"], [], false], [[], ["B", "C"], false], [[], [], false],
  ]) {
    const { ra, rb, told } = await apart(as, bs), what = `${as} | ${bs}`;
    assert.equal(await told(ra), false, `${what}: the one met first`);
    assert.equal(await told(rb), other, what);
    assert.equal(await told(ra), false, `${what}: and it has the same still, or is behind`);
  }
});

test("the author takes one version or the other, and the one confirmed is everybody's", async () => {
  for (const [as, bs] of [[["A"], ["B"]], [["A", "A 2"], ["U"]], [["U"], ["B", "B 2"]]]) {
    const { me, ra, rb, next, late, told, others, has } = await apart(as, bs);
    const A = await has(ra), B = await has(rb);
    await told(ra);
    // The one chosen is met after the other, or first.
    const takes = [[rb, ra, B, true], [ra, rb, A, false], [rb, ra, B, false], [ra, rb, A, true],
      [rb, ra, B, true]];
    for (const [peer, other, version, after] of takes) {
      const before = await has(next), what = `${as} | ${bs}: ${peer.name}'s`;
      me.use = hex(peer.key);
      next.store = next.open();
      if (after) {
        await told(other);
        assert.deepEqual(await has(next), before, `${what} has not come`);
      }
      assert.equal(await told(peer), false, what);
      if (!after) await told(other);
      assert.equal(others.get(hex(other.key)), true, `${what}, and the other can be had again`);
      next.store = next.open();
      assert.deepEqual(await has(next), version, `${what}, after a restart too`);
    }
    me.held = null;
    await sync(next, rb, "all");
    for (const n of [ra, rb, late]) {
      await sync(n, next, "all");
      assert.deepEqual(await has(n), B, n.name);
    }
  }
});

test("a version that did not start over, taken for one that did, has the keys before too", async () => {
  const { P, names, become } = keyed();
  const net = network();
  const [old, partial, ra, rb, next] = ["old", "partial", "ra", "rb", "next"]
    .map((name) => node(net, { name, names }));
  const [b1, b2] = ["b1", "b2"].map((name) => node(net, { name, seed: sha(enc("B")), names }));
  await become(old, FIRST);
  const T = await thread(old, "T", 2);
  await partial.store.sync([old.key], CTX, [T], { tail: 1 });
  await sync(rb, old, "all");
  // Of two devices on the second key, one has all the first signed, and starts over.
  await become(b1, LATER);
  link(net, b1);
  await sync(b1, old, "all");
  await say(b1, T, "one");
  await sync(ra, b1, "all");
  await become(b2, LATER);
  link(net, b2);
  await b2.store.sync([partial.key], CTX, [T], { tail: 1 });
  await publish(b2, [{ thread: null, body: enc("two") }]);
  await sync(rb, b2, "all");
  await become(next, LAST);
  const me = await next.store.names.self();
  me.held = "not yet";
  next.store.names.compared = async () => {};
  const has = async (n) => (await n.store.posts(P, CTX)).map(textOf).sort();
  await sync(next, ra, "all");
  for (const [peer, version] of [[rb, ["T 1", "T 2", "two"]], [ra, ["T 1", "T 2", "one"]],
    [rb, ["T 1", "T 2", "two"]]]) {
    me.use = hex(peer.key);
    await next.store.sync([peer.key], CTX, "all");
    assert.deepEqual(await has(next), version, peer.name);
  }
  me.held = null;
  await sync(next, rb, "all");
  await sync(ra, next, "all");
  assert.deepEqual(await has(ra), ["T 1", "T 2", "two"], "and the one confirmed is everybody's");
});

test("taking another version survives a crash between any two writes", async () => {
  for (let dies = 1; ; dies++) {
    const { me, ra, rb, next, told, has } = await apart(["A", "A 2"], ["U"]);
    await told(ra);
    me.use = hex(rb.key);
    const restart = crashAt(next, dies);
    await told(rb);
    restart();
    await told(ra);
    assert.equal(await told(rb), false, `crashed at write ${dies}`);
    assert.deepEqual(await has(next), await has(rb), `crashed at write ${dies}`);
    if (next.died) continue;
    assert.ok(dies > 1, "the crash was never reached");
    break;
  }
});

test("a context where the old key signed nothing of the author's starts empty", async () => {
  const { next, reader, late, T, shown } = await robbed([0, 1, 2, 3, 4, 5]);
  await sync(reader, next, "all");
  await sync(late, reader, "all");
  for (const n of [next, reader, late]) assert.deepEqual(await shown(n), [], n.name);
  await say(next, T, "mine");
  await sync(reader, next, "all");
  assert.deepEqual(await shown(reader), ["mine"]);
});

test("an author is told when their posts are not all here, and those here are kept", async () => {
  const { P, names, become } = keyed();
  const net = network();
  const [old, partial, next] = ["old", "partial", "next"].map((name) => node(net, { name, names }));
  await become(old, FIRST);
  const T = await thread(old, "T", 2);
  await thread(old, "U", 3);
  // The peer read T alone, so it holds the log from past T's updates, then one thief's post.
  await sync(partial, old, [T]);
  await say(old, T, "thief");
  await sync(partial, old, [T]);
  await become(next, LATER);
  const me = await next.store.names.self();
  let found = null;
  me.held = "not yet";
  next.store.names.compared = async (f) => { found = f; };
  await sync(next, partial, "all");
  assert.deepEqual([found.posts.length, found.whole], [3, false]);
  // With nothing left out it does not start over, and those who have the rest keep it.
  me.held = null;
  await sync(next, partial, "all");
  assert.deepEqual((await next.store.logs(CTX)).map((l) => l.ref), [FIRST]);
  me.leftOut = [found.posts[2].id];
  await sync(next, partial, "all");
  assert.deepEqual(await texts(next, P, T), ["T 1", "T 2"]);
  assert.deepEqual((await next.store.logs(CTX)).map((l) => l.ref), [LATER]);
});

test("a log read before its lanes starts nothing over until they are here", async () => {
  const { P, names, become } = keyed();
  const net = network();
  const [old, next, reader] = ["old", "next", "reader"].map((name) => node(net, { name, names }));
  await become(old, FIRST);
  const T = await thread(old, "T", 2);
  await sync(reader, old, "all");
  await become(next, LATER);
  await sync(next, old, "logs");
  await sync(reader, next, "all");
  assert.deepEqual(await texts(reader, P, T), ["T 1", "T 2"]);
  await sync(next, old, [T]);
  await sync(reader, next, "all");
  assert.deepEqual(await texts(reader, P, T), ["T 1", "T 2"]);
  assert.deepEqual((await reader.store.logs(CTX)).map((l) => l.ref), [LATER]);
});

test("an author who moves twice, writing nothing between, hands on the first key's history", async () => {
  const { P, names, become } = keyed();
  const net = network();
  const [a, b, c, late] = ["a", "b", "c", "late"].map((name) => node(net, { name, names }));
  await become(a, FIRST);
  const T = await thread(a, "T", 2);
  await become(b, LATER);
  await sync(b, a, "all");
  await become(c, LAST);
  await sync(c, b, "all");
  await late.store.sync([c.key], CTX, "all");
  assert.deepEqual(await texts(late, P, T), ["T 1", "T 2"]);
});

test("leaving posts out takes in every key before, whatever those said of each other", async () => {
  const { P, names, become } = keyed();
  const net = network(), make = (name, seed = name) =>
    node(net, { name, seed: sha(enc(seed)), names });
  const a = make("a"), thief = make("thief", "b");
  await become(a, FIRST);
  const T = await thread(a, "T");
  // A thief with the second key closes the first key's tree at 1, and tells one reader.
  await sync(thief, a, "all");
  await become(thief, LATER);
  await say(thief, T, "thief 1");
  const misled = make("misled");
  await sync(misled, thief, "all");
  // The author has it at 2, and goes on, on the device the thief then has too.
  await say(a, T, "T 2");
  const b = make("b"), reader = make("reader"), c = make("c"), late = make("late");
  await become(b, LATER);
  await sync(b, a, "all");
  await say(b, T, "T 3");
  await say(b, T, "thief 2");
  await sync(reader, b, "all");
  await become(c, LAST);
  const me = await c.store.names.self();
  let found = null;
  me.held = "not yet";
  c.store.names.compared = async (f) => { found = f; };
  await sync(c, reader, "all");
  assert.deepEqual([found.posts.length, found.whole], [4, true], "both keys' posts are listed");
  me.leftOut = [found.posts[3].id];
  me.held = null;
  await sync(c, reader, "all");
  for (const n of [reader, misled]) {
    await sync(n, c, "all");
    n.store = n.open();
  }
  await sync(late, misled, "all");
  for (const n of [c, reader, misled, late]) {
    assert.deepEqual(await texts(n, P, T), ["T 1", "T 2", "T 3"], n.name);
  }
  assert.deepEqual((await late.store.logs(CTX)).map((l) => l.ref), [LAST], "in one tree");
});

test("a thief who has the old tree as a reader does adds nothing to it, and the rest comes", async () => {
  const { P, names, become } = keyed();
  const net = network();
  const [old, next, reader] = ["old device", "new device", "reader"]
    .map((name) => node(net, { name, names }));
  await become(old, FIRST);
  const T = await thread(old, "T");
  await sync(reader, old, [T]);
  // A thief with the old key holds its tree where the reader does. It is the old device on the
  // network too, so it takes that place only while it is asked.
  const thief = node(net, { name: "thief", seed: sha(enc("old device")), names });
  await become(thief, FIRST);
  await sync(thief, reader, [T]);
  link(net, old);
  await say(old, T, "T 2");
  await say(old, T, "T 3");
  await become(next, LATER);
  await sync(next, old, [T]);
  // The reader meets the new key in another thread, holding the old tree at 1.
  await sync(reader, next, [await thread(next, "U")]);
  await say(thief, T, "stolen");
  link(net, thief);
  await sync(reader, thief, [T]);
  await sync(reader, next, [T]);
  assert.deepEqual(await texts(reader, P, T), ["T 1", "T 2", "T 3"]);
});

test("which of two keys is later is what the application says, and a retired key adds nothing", async () => {
  const { P, names, become } = keyed();
  const net = network();
  // The later key writes first. Then the first key writes, holding the later's tree: it does
  // not start over, as only `after` says which is later. One made to anyway is refused too.
  const later = node(net, { name: "later", names }), reader = node(net, { name: "reader", names });
  const honest = node(net, { name: "first", names });
  const patch = ["!(await names.after(me.id, me.ref, h.ref))", "false"];
  const forger = node(net, { name: "forger", names, patch });
  await become(later, LATER);
  const T = await thread(later, "T");
  await sync(reader, later, [T]);
  const write = async (first) => {
    await become(first, FIRST);
    await sync(first, later, [T]);
    await say(first, T, `from ${first.name}`);
    return (await reader.store.sync([first.key], CTX, [T])).faults.map((f) => f.why);
  };
  for (const first of [forger, honest]) {
    assert.deepEqual(await write(first), ["threadstore: a root from a retired key"]);
    assert.deepEqual(await texts(reader, P, T), ["T 1"], first.name);
  }
});

// ---- several devices --------------------------------------------------------------------------

/** One author, `P`, with several devices, `lines` their keys in order, each key a node's by its
 *  `ref`. A key `gone` is the author's no more. */
function withDevices(lines) {
  const P = sha(enc("an author")), keys = new Map(), refs = new Map(), gone = new Set();
  const held = (ref) => keys.has(ref) && !gone.has(ref);
  const lineOf = (ref) => lines.find((l) => l.includes(ref)).filter(held);
  const names = (node) => ({
    async self() {
      const ref = refs.get(node);
      return ref && { id: P, ref, key: keys.get(ref) };
    },
    async keyOf(id, ref) { return held(ref) ? { key: keys.get(ref) } : null; },
    async admit(id, ref) { return held(ref) && lineOf(ref).at(-1) === ref; },
    async after(id, a, b) {
      const line = lineOf(a);
      return line.includes(b) && line.indexOf(a) > line.indexOf(b);
    },
    async listed(trees) { return trees.filter((t) => held(t.ref)); },
  });
  const become = async (n, ref) => {
    keys.set(ref, await n.host.call("identity/hybrid-key", new Uint8Array(0)));
    refs.set(n, ref);
  };
  return { P, names, become, gone };
}
const refsIn = async (n) => (await n.store.logs(CTX)).map((l) => l.ref).sort();

test("two devices write at once, and each starts over with its own posts alone", async () => {
  const { P, names, become } = withDevices([[1, 2], [11, 12]]);
  const net = network(), make = (name) => node(net, { name, names });
  const [laptop, phone, stale, reader] = ["laptop", "phone", "stale", "reader"].map(make);
  await become(laptop, 1);
  await become(phone, 11);
  const T = await thread(laptop, "laptop");
  await sync(phone, laptop, "all");
  await Promise.all([say(laptop, T, "laptop 2"), say(phone, T, "phone 1")]);
  for (const from of [laptop, phone]) await sync(stale, from, "all");
  assert.equal((await texts(stale, P, T)).length, 3, "no fork");

  // The phone's next key signs the phone's again; the laptop writes on before it hears of it.
  const phone2 = make("phone 2");
  await become(phone2, 12);
  await sync(phone2, stale, "all");
  await say(laptop, T, "laptop 3");
  const laptop2 = make("laptop 2");
  await sync(stale, laptop, "all");
  await become(laptop2, 2);
  await laptop2.store.sync([stale.key], CTX, "all");      // but for the phone's old tree
  await reader.store.sync([phone2.key, laptop2.key], CTX, "all");         // nor the laptop's
  const all = ["laptop 1", "laptop 2", "laptop 3", "phone 1"];
  assert.deepEqual([await refsIn(reader), (await texts(reader, P, T)).sort()], [[12, 2], all]);
  // A peer that is behind brings neither device's old tree back, to the author's own least.
  for (const n of [laptop2, phone2, reader]) {
    await n.store.sync([laptop2.key, phone2.key, stale.key], CTX, "all");
    assert.deepEqual([await refsIn(n), (await texts(n, P, T)).sort()], [[12, 2], all], n.name);
  }
});

test("a new device gets its author's history of retired keys, which add nothing to it", async () => {
  const { P, names, become } = withDevices([[1], [11, 12], [21]]);
  const net = network(), make = (name) => node(net, { name, names });
  const [laptop, phone, phone2, tablet] = ["laptop", "phone", "phone 2", "tablet"].map(make);
  const reader = make("reader");
  await become(laptop, 1);
  await become(phone, 11);
  const T = await thread(phone, "phone");
  await sync(laptop, phone, "all");
  await become(phone2, 12);
  // The phone's new key has not started over, and a new device gets the old one's posts.
  await become(tablet, 21);
  await sync(tablet, laptop, "all");
  assert.deepEqual(await texts(tablet, P, T), ["phone 1"]);
  // Whoever has the old key adds nothing to them, on either, and gives a reader nothing.
  await say(phone, T, "stolen");
  for (const n of [laptop, tablet, reader]) {
    const { faults } = await n.store.sync([phone.key], CTX, "all");
    assert.match(faults[0].why, /retired key/, n.name);
    assert.deepEqual(await texts(n, P, T), n === reader ? [] : ["phone 1"], n.name);
  }
});

test("a key its author never had counts no more, and the one it took the place of does", async () => {
  const { P, names, become, gone } = withDevices([[1], [11, 12]]);
  const net = network(), make = (name) => node(net, { name, names });
  const [phone, thief, reader] = ["phone", "thief", "reader"].map(make);
  await become(phone, 11);
  const T = await thread(phone, "phone", 2);
  await sync(reader, phone, "all");
  // The thief's key takes the phone's place, and starts over.
  await become(thief, 12);
  await sync(thief, phone, "all");
  await say(thief, T, "thief");
  await sync(reader, thief, "all");
  assert.deepEqual([await refsIn(reader), (await texts(reader, P, T)).length], [[12], 3]);
  gone.add(12);
  const was = ["phone 1", "phone 2"];
  assert.deepEqual([await refsIn(reader), await texts(reader, P, T)], [[11], was]);
  const late = make("late");
  await sync(late, reader, "all");
  assert.deepEqual(await texts(late, P, T), was, "nor is it served");
  await say(phone, T, "phone 3");
  await sync(reader, phone, "all");
  assert.deepEqual(await texts(reader, P, T), [...was, "phone 3"]);
});
