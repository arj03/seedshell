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
  assert.deepEqual([l.end, l.latest], [1, 2], "held at 1 post, and its tree's log shows 2");
  await sync(laggard, author, [T]);
  const now = await laneOf(laggard, A, T);
  assert.deepEqual([now.end, now.latest], [2, 2]);
});

test("an old lane under a new root is taken as of its update, and an honest peer brings the rest", async () => {
  const { net, laggard, author, T, A, grow } = await lagging();
  await grow();
  const reader = node(net, { name: "reader" });
  await sync(reader, laggard, [T]);
  assert.deepEqual(await texts(reader, A, T), ["T 1"]);
  assert.equal((await laneOf(reader, A, T)).end, 1);
  await sync(reader, author, [T]);
  assert.deepEqual(await texts(reader, A, T), ["T 1", "T 2"]);
  assert.equal((await laneOf(reader, A, T)).end, 2);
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
  const author = node(net, { name: "author", mayRead: (self, peer, context) => open.has(dec(context)) });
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

test("whether a peer may read is asked once a request, however many trees it is of", async () => {
  const net = network();
  let asked = 0;
  const hub = node(net, { name: "hub", mayRead: () => ++asked > 0 });
  for (const name of ["a", "b", "c"]) {
    const writer = node(net, { name });
    await thread(writer, name);
    await sync(hub, writer, "all");
  }
  const reader = node(net, { name: "reader" }), before = net.stats.frames;
  await sync(reader, hub, "all");
  assert.deepEqual([(await reader.store.posts(null, CTX)).map(textOf), asked],
    [["a 1", "b 1", "c 1"], net.stats.frames - before], "everyone's posts, oldest first");
  asked = 0;
  await reader.store.list(hub.key, null);
  assert.equal(asked, 1);
});

// ---- keepers ----------------------------------------------------------------------------------

for (const [had, first] of [
  ["one thread", (n, author, threads) => sync(n, author, [threads[1]])],
  ["the newest post of each thread", (n, author) => sync(n, author, "all", { tail: 1 })],
]) {
  test(`a node that held ${had} and starts keeping reads it back, and has all of an author`, async () => {
    const net = network();
    const author = node(net, { name: "author" });
    const keeper = node(net, { name: "keeper" });
    const threads = [];
    for (const name of ["a", "b", "c"]) threads.push(await thread(author, name, 3));
    const A = await idOf(author);
    await first(keeper, author, threads);
    await sync(keeper, author, "all");
    assert.deepEqual(await everything(keeper, A), await everything(author, A));
    await say(author, threads[0], "a 4");
    await sync(keeper, author, "all");
    assert.deepEqual(await everything(keeper, A), await everything(author, A));
    // It is complete, its log from 0 too: another keeper gets all of it from this one alone.
    const second = node(net, { name: "second" });
    unlink(net, author);
    await sync(second, keeper, "all");
    assert.deepEqual(await everything(second, A), await everything(author, A));
  });
}

test("a keeper takes what holders of parts have, and they add up", async () => {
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
  const keeper = node(net, { name: "keeper" });
  await sync(keeper, hasA, "all");
  await sync(keeper, tails, "all");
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

/** A key's name, as threadstore has it. */
const refOf = (n) => n.toString(16).padStart(16, "0");

/** One author, `P`, whose keys go by number, and a maker of nodes: one signs with the key
 *  `become` gives it. One `retired` signs no more, and `ends` has how far it goes, by ref,
 *  context and top, with no top where its tree counts no more. The trees `old` are to be
 *  deleted, by ref. */
function author() {
  const net = network(), P = sha(enc("an author")), keys = new Map(), nodes = new Map();
  const retired = new Set(), ends = new Set(), old = new Set(), num = (ref) => parseInt(ref, 16);
  const said = (ref, context, top) => ends.has([ref, hex(context), top].join());
  const names = (self) => ({
    async self() {
      const n = nodes.get(self)?.has;
      return n === undefined ? n : { id: P, ref: refOf(n), key: keys.get(n) };
    },
    async keyOf(id, ref) { return keys.has(num(ref)) ? { key: keys.get(num(ref)) } : null; },
    async admit(id, ref, peer, context, top) {
      return !retired.has(num(ref)) || said(ref, context, hex(top));
    },
    async standing(groups) {
      return groups.map(([, context, refs]) => refs.filter((ref) => !said(ref, context, "")));
    },
    async mine() {
      const { has, held } = nodes.get(self) ?? {};
      const gone = [...retired].map(refOf);
      return has ? { id: P, ref: refOf(has), held, why: "not yet", retired: gone,
        over: has === 1 ? [] : gone } : null;
    },
    async expired(trees) { return trees.filter((t) => old.has(num(t.ref))); },
    async found(trees) { nodes.get(self).found = trees; },
    async cuts() { return nodes.get(self).cuts; },
    async say(list) {
      for (const { ref, context, top } of list) ends.add([ref, context, top ?? ""].join());
    },
  });
  const make = (name, seed = name) => node(net, { name, seed: sha(enc(seed)), names,
    restores: true, describe: textOf });
  const become = async (n, has) => {
    keys.set(has, await n.host.call("identity/hybrid-key", new Uint8Array(0)));
    nodes.set(n, { has, held: false, found: [], cuts: {} });
    return nodes.get(n);
  };
  /** The author, on `n`, cuts what it found from after the post `last`, or with null all of it,
   *  in the first version, or the one `pick` takes. */
  const cut = async (n, last, pick = (v) => v[0]) => {
    const me = nodes.get(n), [{ tree, versions }] = me.found, { end, top, posts } = pick(versions);
    const count = last ? posts.find((p) => p.text === last).count : 0;
    me.cuts = { [tree]: { end, top, count } };
    return await n.store.review();
  };
  const shown = async (n) => (await n.store.posts(P, CTX)).map(textOf).sort();
  return { net, P, make, become, cut, shown, retired, ends, old };
}
const copiesOn = (n) => n.fs.list("forum.old.").length;
/** Sync `n` from `from`, whatever it refuses. */
const take = (n, from) => n.store.sync([from.key], CTX, "all");

test("two devices write at once; one is retired: its posts reach who has none, and nothing after", async () => {
  const { make, become, retired, shown } = author();
  const [laptop, phone, ahead, bob, late] =
    ["laptop", "phone", "ahead", "bob", "late"].map((n) => make(n));
  await become(laptop, 1);
  await become(phone, 2);
  const T = await thread(phone, "phone");
  await sync(laptop, phone, "all");
  await Promise.all([say(laptop, T, "laptop 1"), say(phone, T, "phone 2")]);
  await sync(laptop, phone, "all");
  await say(phone, T, "not on the laptop");
  await sync(ahead, phone, "all");
  retired.add(2);
  await laptop.store.review();
  await say(phone, T, "thief");
  // Bob is new: he meets the thief first, and then the laptop, and hands on what he has.
  assert.match((await take(bob, phone)).faults[0].why, /retired key/);
  await sync(bob, laptop, "all");
  await sync(late, bob, "all");
  const all = ["laptop 1", "phone 1", "phone 2"];
  for (const n of [bob, late, laptop]) {
    for (const from of [phone, ahead]) await take(n, from);
    assert.deepEqual(await shown(n), all, n.name);
  }
  await sync(ahead, laptop, "all");
  assert.deepEqual(await shown(ahead), [...all, "not on the laptop"].sort(), "nothing is taken away");
  // Where it goes in one context says nothing of another.
  await publish(phone, [{ thread: null, body: enc("elsewhere") }], enc("other"));
  const { faults } = await bob.store.sync([phone.key], enc("other"), "all");
  assert.match(faults[0].why, /retired key/);
});

/** A thief with the phone writes among its author's posts in T and starts X, and `reader` has it
 *  all. The laptop says how far the phone goes. The new phone, `next`, writes at once, and may
 *  crash at its write `dies` as it cuts the old one's posts from the thief's first on. */
async function robbed(dies = Infinity) {
  const w = author(), { make, become, retired } = w;
  const [laptop, phone, next, reader, late] =
    ["laptop", "phone", "next", "reader", "late"].map((n) => make(n));
  await become(laptop, 1);
  await become(phone, 2);
  const T = await thread(phone, "T", 2), U = await thread(phone, "U");
  await say(phone, T, "thief 1");
  await thread(phone, "thief X");
  for (const n of [laptop, reader]) await sync(n, phone, "all");
  retired.add(2);
  await laptop.store.review();
  await become(next, 3);
  await sync(next, laptop, "all");
  await say(next, T, "next 1");
  await next.store.review();
  const restart = crashAt(next, dies);
  await w.cut(next, "U 1").catch(() => {});
  const { died } = next;
  restart();
  if (died) await next.store.review();
  return { ...w, laptop, phone, next, reader, late, T, U, died };
}
const MINE = ["T 1", "T 2", "U 1", "next 1"];

test("a stolen device cut from some post on: the rest is gone for everyone, and kept a while", async () => {
  const w = await robbed(), { net, laptop, phone, next, reader, late, T, ends, retired } = w;
  for (const n of [reader, laptop]) await sync(n, next, "all");
  reader.store = reader.open();
  unlink(net, laptop, next);
  await sync(late, reader, "all");
  await say(phone, T, "thief 2");
  for (const n of [laptop, next, reader, late]) {
    await take(n, phone);
    assert.deepEqual(await w.shown(n), MINE, n.name);
  }
  // Had a thief said so, all is there again once that is undone. Else it is deleted in time.
  const said = [...ends];
  ends.clear();
  assert.equal((await w.shown(reader)).length, 6);
  for (const x of said) ends.add(x);
  w.old.add(2);
  await w.become(reader, 1);
  await reader.store.review([late.key]);
  assert.deepEqual((await reader.store.kept()).map((t) => t.ref), [refOf(3)]);
  reader.store = reader.open();
  assert.deepEqual(await w.shown(reader), MINE);
});

test("a crash between any two writes of a cut loses nothing", async () => {
  let dies = 1;
  for (let died = true; died; dies++) {
    const w = await robbed(dies), { next, reader, late } = w;
    ({ died } = w);
    for (const n of [reader, late]) await sync(n, next, "all");
    for (const n of [next, reader, late]) {
      assert.deepEqual(await w.shown(n), MINE, `${n.name}, at write ${dies}`);
    }
  }
  assert.ok(dies > 3, "the crash was reached");
});

test("two versions of a key's posts: the author sees who has which, and the one picked is everybody's", async () => {
  for (const [as, bs] of [[["A"], ["B"]], [["A", "A 2"], ["U"]], [["U"], ["B", "B 2"]], [["A"], []]]) {
    for (const which of [0, 1]) {
      const { net, make, become, retired, cut, shown } = author(), a = make("a", "device");
      const [ra, rb, next, late] = ["ra", "rb", "next", "late"].map((n) => make(n));
      await become(a, 1);
      const T = await thread(a, "T");
      for (const r of [ra, rb]) await sync(r, a, "all");
      const b = make("b", "device");
      await become(b, 1);
      await sync(b, ra, "all");
      for (const [n, reader, written] of [[a, ra, as], [b, rb, bs]]) {
        link(net, n);
        for (const t of written) await (t === "U" ? thread(n, t) : say(n, T, t));
        await sync(reader, n, "all");
      }
      const me = await become(next, 2), chosen = [ra, rb][which], what = `${as} | ${bs}: ${which}`;
      retired.add(1);
      await next.store.review([ra.key, rb.key]);
      const [{ versions }] = me.found;
      assert.equal(versions.length, bs.length ? 2 : 1, what);
      const pick = (vs) => vs.find((v) => v.peers.some((p) => p.peer === hex(chosen.key)));
      const want = await shown(bs.length ? chosen : ra);
      await cut(next, pick(versions).posts.at(-1).text, pick);
      for (const n of [next, ra, rb, late]) {
        if (n !== next) await sync(n, next, "all");
        assert.deepEqual(await shown(n), want, `${what}, ${n.name}`);
      }
      assert.equal(copiesOn(next), 0, "and the copies are gone");
    }
  }
});

test("an author on a new key writes at once, and gets back what peers have between them", async () => {
  const { net, make, become, retired, cut, shown } = author();
  const [old, stale, first, second, next, late] =
    ["old", "stale", "first", "second", "next", "late"].map((n) => make(n));
  await become(old, 1);
  const T = await thread(old, "T", 3);
  // The new device has read some of them too, as anyone may.
  for (const n of [stale, next]) await sync(n, old, "all");
  const U = await thread(old, "U", 5), all = await shown(old);
  // Each has the whole of one thread, and the end of the other.
  for (const [n, whole, end] of [[first, T, U], [second, U, T]]) {
    await sync(n, old, "logs");
    await sync(n, old, [whole]);
    await sync(n, old, [end], { tail: 2 });
  }
  unlink(net, old);
  const me = await become(next, 2);
  retired.add(1);
  await say(next, T, "at once");
  await next.store.review([stale.key]);
  // A review that ends while another copies leaves it what it needs.
  await Promise.all([next.store.review([first.key]), next.store.review()]);
  await next.store.review([second.key]);
  const [{ versions: [v, ...others] }] = me.found;
  assert.deepEqual([v.posts.length, v.whole, v.peers.length, others], [8, true, 3, []]);
  assert.equal(v.peers.find((p) => p.peer === hex(stale.key)).same, false);
  const has = ["T 1", "T 2", "T 3", "at once"];
  assert.deepEqual(await shown(next), has, "nothing more counts until the author has seen it");
  // What it copied is enough, with nobody there. Another review beside it signs nothing twice.
  unlink(net, stale, first, second);
  const both = await Promise.all([cut(next, "U 5"), Promise.resolve().then(() => next.store.review())]);
  assert.deepEqual(both.flat(), [CTX]);
  await sync(late, next, "all");
  for (const n of [next, late]) assert.deepEqual(await shown(n), [...all, "at once"].sort(), n.name);
  assert.equal(copiesOn(next), 0);
});

test("a browser that lost its posts and not its key writes nothing until its user has seen them", async () => {
  const { net, make, become, shown } = author();
  const [old, stale, peer, late] = ["old", "stale", "peer", "late"].map((n) => make(n));
  await become(old, 1);
  const T = await thread(old, "T");
  await sync(stale, old, "all");
  await say(old, T, "T 2");
  await sync(peer, old, "all");
  unlink(net, old);
  const again = make("again", "old"), me = await become(again, 1);
  me.held = true;
  await assert.rejects(say(again, T, "too soon"), /not yet/);
  assert.equal(await again.blobs.pinned(CTX, sha(enc("too soon"))), false, "nor its body kept");
  await again.store.review([stale.key]);
  await again.store.review([peer.key]);
  const [{ versions: [v, ...others] }] = me.found;
  assert.deepEqual([v.posts.map((p) => p.text), v.whole, others], [["T 1", "T 2"], true, []]);
  me.held = false;
  await sync(again, peer, "all");
  await say(again, T, "T 3");
  await sync(late, again, "all");
  assert.deepEqual(await shown(late), ["T 1", "T 2", "T 3"]);
});

// ---- one honest peer is enough ------------------------------------------------------------------

test("a peer that gives only the end of a log or a lane keeps nobody from the rest", async () => {
  const net = network();
  const [author, noPosts, oneRead] = ["author", "no posts", "one read"].map((name) => node(net, { name }));
  const T = await thread(author, "T", 4), A = await idOf(author), all = await everything(author, A);
  // One has the end of the log and no lane, one the newest post, and one read the thread alone.
  await sync(noPosts, author, "logs", { tail: 1 });
  const ends = node(net, { name: "ends" });
  await sync(ends, author, "all", { tail: 1 });
  await sync(oneRead, author, [T]);
  for (const first of [noPosts, ends, oneRead]) {
    const reader = node(net, { name: "after " + first.name });
    await sync(reader, first, "all");
    if (first === oneRead) assert.deepEqual(await everything(reader, A), all, "all it has comes");
    await sync(reader, author, "all");
    assert.deepEqual(await everything(reader, A), all, first.name);
  }
});

test("a thread's start is read wherever it is in a lane started over", async () => {
  const net = network(), me = node(net, { name: "me" }), reader = node(net, { name: "reader" });
  const self = await me.store.names.self(), items = [null, "previous", "previous"].map((thread) => ({ thread }));
  const { posts: [start, two, three] } = await me.store.draft(CTX, self, [], items);
  await me.store.startOver(CTX, self, [two, start, three]);
  await sync(reader, me, "all");
  assert.equal((await reader.store.posts(self.id, CTX)).length, 3);
});

/** `n`'s next `fs/get` or `fs/read`, as `op` says, finds nothing, as one that fails does. */
function busy(n, op) {
  const { call } = n.host;
  n.host.call = async (name, bytes) => {
    if (name !== op) return await call(name, bytes);
    n.host.call = call;
    return Uint8Array.of(0);
  };
}

for (const [what, op] of [["a tree's record", "fs/get"], ["a file", "fs/read"]]) {
  test(`${what} that could not be read once is read the next time`, async () => {
    const net = network(), n = node(net, { name: "n" }), T = await thread(n, "T"), A = await idOf(n);
    n.store = n.open();
    busy(n, op);
    await assert.rejects(texts(n, A, T), /read|short/);
    assert.deepEqual(await texts(n, A, T), ["T 1"]);
    await say(n, T, "T 2");
    n.store = n.open();
    assert.deepEqual(await texts(n, A, T), ["T 1", "T 2"]);
  });
}

test("a file longer than what counts is not written over where it cannot be read", async () => {
  const net = network(), n = node(net, { name: "n" }), T = await thread(n, "T", 3), A = await idOf(n);
  for (const key of n.fs.list("forum.d.")) n.fs.append(key, new Uint8Array(9));    // a crash's
  busy(n, "fs/get");
  await assert.rejects(say(n, T, "T 4"), /cannot be read/);
  await say(n, T, "T 4");
  n.store = n.open();
  assert.deepEqual(await texts(n, A, T), ["T 1", "T 2", "T 3", "T 4"]);
});
