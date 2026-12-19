// threadstore's rules (../THREADSTORE.md). These use only the driver's calls, never the bytes on
// the wire or in storage, so they outlast both. A peer that holds an old lane under a new root
// is made honestly, by reading one thread and not another: a reader cannot tell it from one
// that withholds.
//
//   node --test assembly/threadstore/test/core.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { network, node, hex, sha } from "../../../test/guest-harness.mjs";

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

// ---- keys -------------------------------------------------------------------------------------

// Two names for keys. Their numbers say nothing: only `after` says that LATER is after FIRST.
const FIRST = 7, LATER = 3;

/** One author, `P`, who signs with whichever key a node is given, and the order of the keys:
 *  all threadstore is told of them. */
function keyed() {
  const P = sha(enc("an author")), keys = new Map(), order = [FIRST, LATER], selves = new Map();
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
  });
  const become = async (n, ref) => {
    keys.set(ref, await n.host.call("identity/hybrid-key", new Uint8Array(0)));
    selves.set(n, { id: P, ...named(ref) });
  };
  return { P, names, become };
}

test("a new key starts a tree of its own, beside the old one, and an author's posts are both trees'", async () => {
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
  assert.deepEqual((await reader.store.lanes(CTX)).map((l) => [l.ref, l.count]).sort(), [[LATER, 1], [FIRST, 1]].sort());
});

test("a new key's tree closes the old key's where it ended, and the old key signs nothing after", async () => {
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
  // The old key goes on writing, as a thief with it would: past where the new tree closed it.
  await say(old, T, "from the old key");
  const r = await reader.store.sync([old.key], CTX, [T]);
  assert.match(r.faults[0]?.why ?? "", /closed/);
  assert.deepEqual(await texts(reader, P, T), ["T 1", "T 2"]);
  // A reader new to both knows the later key is current, so it refuses the old key's tree
  // until the later key's close names the old tree at the count it ended at.
  const late = node(net, { name: "late", names });
  const early = await late.store.sync([old.key], CTX, [T]);
  assert.match(early.faults[0]?.why ?? "", /retired key/);
  assert.deepEqual(await texts(late, P, T), []);
  // A peer that holds both trees sends the later key's first, so the old tree's history comes
  // in the same answer as its close.
  await sync(late, next, [T]);
  assert.deepEqual(await texts(late, P, T), ["T 1", "T 2"]);
  await say(old, T, "and more");
  assert.match((await late.store.sync([old.key], CTX, [T])).faults[0]?.why ?? "", /closed/);
});

test("a new key seals its old tree as it syncs it back, so a reader new to both takes it", async () => {
  const { P, names, become } = keyed();
  const net = network();
  const [old, next, late] = ["old device", "new device", "late"].map((name) => node(net, { name, names }));
  await become(old, FIRST);
  const T = await thread(old, "T", 2);
  // The new device writes nothing, but its sync closes the old tree where it ends.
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

test("before the close, a stolen old key adds nothing either, and the old key's history comes", async () => {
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
  // The reader sees the close, at 3, in another thread, holding the old tree at 1.
  await sync(reader, next, [await thread(next, "U")]);
  await say(thief, T, "stolen");
  link(net, thief);
  assert.match((await reader.store.sync([thief.key], CTX, [T])).faults[0]?.why ?? "", /closed/);
  link(net, old);
  await sync(reader, old, [T]);
  assert.deepEqual(await texts(reader, P, T), ["T 1", "T 2", "T 3"]);
});

test("which of two keys is later is what the application says: a close names only an earlier key's, and a retired key adds nothing", async () => {
  const { P, names, become } = keyed();
  const net = network();
  // The later key writes first. Then the first key writes, holding the later's tree: it closes
  // nothing, since only `after` says which is later. One made to close it anyway is refused.
  const later = node(net, { name: "later", names }), reader = node(net, { name: "reader", names });
  const honest = node(net, { name: "first", names });
  const forger = node(net, { name: "forger", names, patch: ["!(await names.after(me.id, me.ref, h.ref)) || ", ""] });
  await become(later, LATER);
  const T = await thread(later, "T");
  await sync(reader, later, [T]);
  const write = async (first) => {
    await become(first, FIRST);
    await sync(first, later, [T]);
    await say(first, T, `from ${first.name}`);
    return (await reader.store.sync([first.key], CTX, [T])).faults.map((f) => f.why);
  };
  assert.match((await write(forger))[0] ?? "", /closes what it may not/);
  assert.deepEqual(await texts(reader, P, T), ["T 1"]);
  assert.deepEqual(await write(honest), ["threadstore: a root from a retired key"]);
  assert.deepEqual(await texts(reader, P, T), ["T 1"], "the old key's tree is refused once a later one is known");
});
