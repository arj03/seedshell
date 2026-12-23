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

/** One author, `P`, whose `lines` are the keys of each of their devices by number, in order: a
 *  key takes the place of those before it on its line. A node signs with the key `become` gives
 *  it. A key `gone` is the author's no more, and one `retired` signs no more. */
function author(lines) {
  const P = sha(enc("an author")), keys = new Map(), nodes = new Map(), gone = new Set();
  const retired = new Set(), ends = new Set();
  const num = (ref) => parseInt(ref, 16), held = (n) => keys.has(n) && !gone.has(n);
  const lineOf = (n) => lines.find((l) => l.includes(n)) ?? [];
  const names = (self) => ({
    async self() {
      const n = nodes.get(self)?.has;
      return n === undefined ? n : { id: P, ref: refOf(n), key: keys.get(n) };
    },
    async keyOf(id, ref) { return held(num(ref)) ? { key: keys.get(num(ref)) } : null; },
    async admit(id, ref, peer, context, top) {
      const last = lineOf(num(ref)).findLast(held) === num(ref);
      return (last && !retired.has(num(ref))) || ends.has([ref, hex(context), hex(top)].join());
    },
    async standing(groups) {
      const took = (a, b) => lineOf(a).indexOf(a) > lineOf(a).indexOf(b) && lineOf(a).includes(b);
      return groups.map(([, refs]) => refs.filter((r) =>
        held(num(r)) && !refs.some((x) => held(num(x)) && took(num(x), num(r)))));
    },
    async mine() {
      const { has, held: may } = nodes.get(self) ?? {};
      if (!has) return null;
      const after = lineOf(has).slice(0, lineOf(has).indexOf(has)).filter(held).map(refOf);
      return { id: P, ref: refOf(has), after, held: !!may, why: "not yet",
        retired: [...retired].map(refOf) };
    },
    async kept(context) { return nodes.get(self).kept[context] ?? null; },
    async found(questions) { nodes.get(self).asked = questions; },
    async ends(list) {
      for (const { ref, context, top } of list) ends.add([ref, context, top].join());
    },
  });
  const become = async (n, has) => {
    keys.set(has, await n.host.call("identity/hybrid-key", new Uint8Array(0)));
    nodes.set(n, { has, held: false, kept: {}, asked: [] });
    return nodes.get(n);
  };
  /** `n` meets `peers`, and its author answers what it asks: each tree's first version, or the
   *  one `pick` takes, but for the posts `drop` says, by number. */
  const back = async (n, peers, { pick = (v) => v[0], drop = [] } = {}) => {
    const me = nodes.get(n);
    await n.store.review(peers.map((p) => p.key));
    for (const { context, tree, versions } of me.asked) {
      const answer = me.kept[context] ??= { ids: [], trees: [] };
      const ids = pick(versions).posts.map((p) => p.id);
      answer.trees.push(tree);
      answer.ids.push(...ids.filter((id, i) => !drop.includes(i)));
    }
    me.held = false;
    await n.store.review();
  };
  const shown = async (n) => (await n.store.posts(P, CTX)).map(textOf).sort();
  return { P, names, become, back, shown, gone, retired };
}
/** The author's nodes on one line of keys, 1 to 3, and a maker of them. */
function moving(lines = [[1, 2, 3]]) {
  const net = network(), who = author(lines);
  const make = (name, seed = name, more = {}) =>
    node(net, { name, seed: sha(enc(seed)), names: who.names, restores: true,
      describe: textOf, ...more });
  return { net, make, ...who };
}
const refsIn = async (n) => (await n.store.logs(CTX)).map((l) => parseInt(l.ref, 16)).sort();
const copiesOn = (n) => n.fs.list("forum.old.").length;
/** Sync `n` from `from`, whatever it refuses. */
const take = (n, from, what = "all") => n.store.sync([from.key], CTX, what);

test("a new key's tree has the old key's posts, signed again, and the old tree counts no more", async () => {
  const { P, make, become, back, shown } = moving();
  const [old, next, reader, late] = ["old", "next", "reader", "late"].map((n) => make(n));
  await become(old, 1);
  const T = await thread(old, "T");
  await sync(reader, old, "all");
  await become(next, 2);
  await back(next, [old]);
  assert.equal(copiesOn(next), 0, "and the copies are gone");
  // It has written nothing yet, and a reader new to both has it all from the new key.
  await sync(late, next, "all");
  assert.deepEqual(await shown(late), ["T 1"]);
  await say(next, T, "T 2");
  await sync(reader, next, "all");
  assert.deepEqual([await shown(reader), await refsIn(reader)], [["T 1", "T 2"], [2]]);
  // The old key goes on writing, as a thief with it would: nobody takes it, the author's own
  // new device least of all.
  await say(old, T, "from the old key");
  for (const n of [reader, late, next]) {
    await take(n, old);
    assert.deepEqual(await texts(n, P, T), n === late ? ["T 1"] : ["T 1", "T 2"], n.name);
  }
  const fresh = make("fresh");
  assert.match((await take(fresh, old)).faults[0].why, /retired key/);
});

for (const [which, number] of [["the same key", 1], ["its next key", 2]]) {
  test(`an author restored on ${which} loses nothing to a stale peer met first`, async () => {
    const { net, make, become, back, shown } = moving();
    const [old, stale, whole, late] = ["old", "stale", "whole", "late"].map((n) => make(n));
    await become(old, 1);
    const T = await thread(old, "T");
    await sync(stale, old, "all");
    await say(old, T, "T 2");
    await sync(whole, old, "all");
    unlink(net, old);
    const next = make("restored", number === 1 ? "old" : "next"), me = await become(next, number);
    me.held = true;
    await assert.rejects(publish(next, [{ thread: null, body: enc("too soon") }]), /not yet/);
    assert.equal(await next.blobs.pinned(CTX, sha(enc("too soon"))), false, "nor its body kept");
    await next.store.review([stale.key]);
    assert.deepEqual(me.asked[0].versions.map((v) => v.posts.length), [1]);
    await next.store.review([whole.key]);
    const [{ versions: [v, ...others] }] = me.asked;
    assert.deepEqual([v.posts.map((p) => p.text), v.whole, others], [["T 1", "T 2"], true, []]);
    assert.deepEqual(v.peers, [{ peer: hex(whole.key), same: true }, { peer: hex(stale.key), same: false }]);
    await take(next, whole);
    await back(next, []);
    assert.equal(copiesOn(next), 0, "and the copies are gone");
    await say(next, T, "T 3");
    await sync(late, next, "all");
    assert.deepEqual(await shown(late), ["T 1", "T 2", "T 3"]);
  });
}

/** A thief with the first key of an author writes among their posts in T and starts X, and
 *  `reader` takes it all. The author comes back on the next key and leaves out, of the posts
 *  listed in the order they were signed, those numbered in `drop`; they may crash at write
 *  `dies` of that. */
async function robbed(drop, dies = Infinity) {
  const w = moving(), { net, make, become, back } = w;
  const [old, next, reader, tail, late] = ["old", "next", "reader", "tail", "late"].map((n) => make(n));
  await become(old, 1);
  const T = await thread(old, "T", 2);
  await say(old, T, "thief 1");
  const X = await thread(old, "thief X");
  await say(old, T, "T 3");
  await say(old, X, "thief 2");
  await sync(reader, old, "all");
  await sync(tail, old, "all", { tail: 2 });
  (await become(next, 2)).held = true;
  // They answer once what the peer has is here, and go on after a crash from what is kept.
  const restart = crashAt(next, dies);
  await next.store.review([reader.key]).catch(() => {});
  if (next.died) restart();
  await back(next, [reader], { drop }).catch(() => {});
  restart();
  await next.store.review();
  return { ...w, net, old, next, reader, tail, late, T, X };
}
const THIEFS = [2, 3, 5], MINE = ["T 1", "T 2", "T 3"];

test("what a thief signed with the old key is left out, for those who had it too", async () => {
  const w = await robbed(THIEFS), { net, old, next, reader, tail, late, T, X } = w;
  assert.deepEqual(await w.shown(next), MINE);
  const { changed } = await take(reader, next);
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
  for (const n of [reader, late]) await take(n, old);
  await say(next, T, "T 4");
  for (const n of [reader, late]) {
    await sync(n, next, "all");
    assert.deepEqual(await w.shown(n), [...MINE, "T 4"], n.name);
  }
});

test("leaving posts out survives a crash between any two writes, the author's or a reader's", async () => {
  /** Whether a crash at write `dies` of `who`'s came to pass, and nothing was lost by it. */
  const crash = async (who, dies) => {
    const w = await robbed(THIEFS, who === "next" ? dies : Infinity), { next, reader, late } = w;
    const restart = crashAt(reader, who === "reader" ? dies : Infinity);
    const died = who === "next" && next.died;
    await take(reader, next).catch(() => {});
    restart();
    await sync(reader, next, "all");
    await sync(late, reader, "all");
    for (const n of [next, reader, late]) {
      assert.deepEqual(await w.shown(n), MINE, `${n.name}, ${who} crashed at write ${dies}`);
    }
    return died || (who === "reader" && reader.died);
  };
  for (const who of ["next", "reader"]) {
    let dies = 1;
    while (await crash(who, dies)) dies++;
    assert.ok(dies > 1, "the crash was never reached");
  }
});

/** Two devices of one key that both had "T 1" and then wrote apart, `as` and `bs`, a "U" as a
 *  thread, each read by a peer, and the author back on the next key. */
async function apart(as, bs) {
  const w = moving(), { net, make, become } = w, a = make("a", "device");
  const [ra, rb, next, late] = ["ra", "rb", "next", "late"].map((n) => make(n));
  await become(a, 1);
  const T = await thread(a, "T");
  for (const r of [ra, rb]) await sync(r, a, "all");
  const b = make("b", "device");
  await become(b, 1);
  await sync(b, ra, "all");
  const write = (n, t) => (t === "U" ? thread(n, t) : say(n, T, t));
  for (const t of as) await write(a, t);
  for (const t of bs) await write(b, t);
  link(net, a);
  await sync(ra, a, "all");
  link(net, b);
  await sync(rb, b, "all");
  const me = await become(next, 2);
  return { ...w, me, ra, rb, next, late };
}

test("a peer with another history of the author's is told from one behind or ahead", async () => {
  for (const [as, bs, two] of [
    [["A"], ["B"], true], [["A"], ["B", "C"], true], [["A", "B"], ["C"], true],
    [["A", "B"], [], false], [[], ["B", "C"], false], [[], [], false],
  ]) {
    const { me, ra, rb, next } = await apart(as, bs), what = `${as} | ${bs}`;
    await next.store.review([ra.key, rb.key]);
    const [{ versions }] = me.asked;
    assert.equal(versions.length, two ? 2 : 1, what);
    assert.equal(versions.flatMap((v) => v.peers).length, 2, `${what}: who has which`);
  }
});

test("the author takes one version or the other, and the one confirmed is everybody's", async () => {
  for (const [as, bs] of [[["A"], ["B"]], [["A", "A 2"], ["U"]], [["U"], ["B", "B 2"]]]) {
    for (const which of ["ra", "rb"]) {
      const w = await apart(as, bs), { ra, rb, next, late } = w, chosen = w[which];
      const version = await w.shown(chosen);
      const pick = (vs) => vs.find((v) => v.peers.some((p) => p.peer === hex(chosen.key)));
      await w.back(next, [ra, rb], { pick });
      for (const n of [ra, rb, late]) {
        await sync(n, next, "all");
        assert.deepEqual(await w.shown(n), version, `${as} | ${bs}: ${which}'s, ${n.name}`);
      }
    }
  }
});

test("a context where the author keeps nothing starts empty", async () => {
  const { next, reader, late, T, shown } = await robbed([0, 1, 2, 3, 4, 5]);
  await sync(reader, next, "all");
  await sync(late, reader, "all");
  for (const n of [next, reader, late]) assert.deepEqual(await shown(n), [], n.name);
  await say(next, T, "mine");
  await sync(reader, next, "all");
  assert.deepEqual(await shown(reader), ["mine"]);
});

test("an author is told when their posts are not all here, and what they keep is what counts", async () => {
  const { make, become, back, shown } = moving();
  const [old, partial, next] = ["old", "partial", "next"].map((n) => make(n));
  await become(old, 1);
  const T = await thread(old, "T", 2);
  await thread(old, "U", 3);
  // The peer read T alone, so it holds the log from past T's updates, then one thief's post.
  await sync(partial, old, [T]);
  await say(old, T, "thief");
  await sync(partial, old, [T]);
  const me = await become(next, 2);
  await next.store.review([partial.key]);
  const [{ versions: [v] }] = me.asked;
  assert.deepEqual([v.posts.length, v.whole], [3, false]);
  await back(next, [], { drop: [2] });
  await sync(partial, next, "all");
  assert.deepEqual([await shown(partial), await refsIn(partial)], [["T 1", "T 2"], [2]]);
});

test("a post comes back from a peer that has it, and not the update that names it", async () => {
  const { make, become, back, shown } = moving();
  const [old, pushed, next] = ["old", "pushed", "next"].map((n) => make(n));
  await become(old, 1);
  // It took each thread as it was told of it, so its log starts past the first.
  for (const name of ["T", "U"]) await sync(pushed, old, [await thread(old, name)]);
  assert.equal((await pushed.store.logs(CTX))[0].start, 1);
  await become(next, 2);
  await back(next, [pushed]);
  assert.deepEqual(await shown(next), ["T 1", "U 1"]);
});

test("a new key signs nothing its author has not said they keep, whatever the old one adds", async () => {
  const { P, make, become, back, shown } = moving();
  const [old, next, reader] = ["old", "next", "reader"].map((n) => make(n));
  await become(old, 1);
  const T = await thread(old, "T", 2);
  await sync(reader, old, "all");
  const me = await become(next, 2);
  await next.store.review([reader.key]);
  assert.deepEqual([await shown(next), me.asked[0].versions[0].posts.length], [[], 2]);
  await assert.rejects(say(next, T, "too soon"), /not yet/);
  // A thief with the old key writes on once the author has been asked, and holds a post back.
  await say(old, T, "thief 1");
  await thread(old, "thief X");
  const [{ context, tree, versions: [v] }] = me.asked;
  // Nor is an answer about other trees one about this.
  me.kept[context] = { ids: [], trees: [refOf(9)] };
  assert.deepEqual([await next.store.review([]), me.asked.length], [[], 1]);
  const kept = { ids: v.posts.map((p) => p.id), trees: [tree] };
  me.kept[context] = kept;
  assert.deepEqual(await next.store.review([old.key]), [CTX]);
  for (const n of [next, reader]) {
    await take(n, old);
    await take(n, next);
    assert.deepEqual(await everything(n, P), ["T 1", "T 2"].map((t) => `${hex(T)} ${t}`), n.name);
  }
  await back(next, [old]);
  assert.deepEqual([me.asked, await shown(next)], [[], ["T 1", "T 2"]], "nor is it asked again");
});

test("an author is asked of a copy, though another review ends while it is taken", async () => {
  const { make, become } = moving(), [old, next] = ["old", "next"].map((n) => make(n));
  await become(old, 1);
  await thread(old, "T");
  const me = await become(next, 2);
  let copying = true;
  const review = next.store.review([old.key]).then(() => { copying = false; });
  while (copying) {
    await next.store.review();
    await new Promise((r) => setImmediate(r));
  }
  await review;
  assert.deepEqual(me.asked.map((q) => q.versions[0].posts.map((p) => p.text)), [["T 1"]]);
});

test("an author who moves twice, writing nothing between, hands on the first key's history", async () => {
  const { make, become, back, shown } = moving();
  const [a, b, c, late] = ["a", "b", "c", "late"].map((n) => make(n));
  await become(a, 1);
  await thread(a, "T", 2);
  await become(b, 2);
  await back(b, [a]);
  await become(c, 3);
  // One peer has the first key's tree still, and the other the second's, which took its place.
  await back(c, [a, b]);
  await sync(late, c, "all");
  assert.deepEqual([await shown(late), await refsIn(late)], [["T 1", "T 2"], [3]]);
});

test("an author who goes on from what is here needs no peer, and loses nothing", async () => {
  const { net, make, become, back, shown } = moving(), old = make("old");
  await become(old, 1);
  const T = await thread(old, "T", 2);
  // The next key, in the same browser: another node, on what the first one kept.
  const next = make("next"), late = make("late");
  for (const k of old.fs.list("")) next.fs.put(k, old.fs.get(k));
  next.store = next.open();
  await become(next, 2);
  assert.deepEqual(await shown(next), ["T 1", "T 2"], "they show until it starts over");
  await assert.rejects(say(next, T, "too soon"), /not yet/);
  unlink(net, old);
  await back(next, []);
  await say(next, T, "T 3");
  await sync(late, next, "all");
  assert.deepEqual([await shown(late), await refsIn(late)], [["T 1", "T 2", "T 3"], [2]]);
});

test("which of two keys is later is what the application says", async () => {
  const { P, make, become } = moving([[7, 3]]);
  const later = make("later"), reader = make("reader"), first = make("first");
  await become(later, 3);
  const T = await thread(later, "T");
  await sync(reader, later, [T]);
  await become(first, 7);
  await sync(first, later, [T]);
  await say(first, T, "from the first");
  await take(reader, first);
  assert.deepEqual([await texts(reader, P, T), await refsIn(reader)], [["T 1"], [3]]);
});

// ---- several devices --------------------------------------------------------------------------

test("two devices write at once, and each starts over with its own posts alone", async () => {
  const { P, make, become, back, shown } = moving([[1, 2], [11, 12]]);
  const [laptop, phone, stale, reader] = ["laptop", "phone", "stale", "reader"].map((n) => make(n));
  await become(laptop, 1);
  await become(phone, 11);
  const T = await thread(laptop, "laptop");
  await sync(phone, laptop, "all");
  await Promise.all([say(laptop, T, "laptop 2"), say(phone, T, "phone 1")]);
  for (const from of [laptop, phone]) await sync(stale, from, "all");
  assert.equal((await texts(stale, P, T)).length, 3, "no fork");

  // The phone's next key signs the phone's again; the laptop writes on before it hears of it.
  const phone2 = make("phone 2"), laptop2 = make("laptop 2");
  await become(phone2, 12);
  await back(phone2, [stale]);
  await say(laptop, T, "laptop 3");
  await sync(stale, laptop, "all");
  await become(laptop2, 2);
  await back(laptop2, [stale]);
  await reader.store.sync([phone2.key, laptop2.key], CTX, "all");
  const all = ["laptop 1", "laptop 2", "laptop 3", "phone 1"];
  assert.deepEqual([await refsIn(reader), await shown(reader)], [[12, 2], all]);
  // A peer that is behind brings neither device's old tree back, to the author's own least.
  for (const n of [laptop2, phone2, reader]) {
    await n.store.sync([laptop2.key, phone2.key, stale.key], CTX, "all");
    assert.deepEqual([await refsIn(n), await shown(n)], [[12, 2], all], n.name);
  }
});

test("a retired key's posts reach who has none, and nothing it signs after does", async () => {
  const { P, make, become, retired, shown } = moving([[1], [11]]);
  const [laptop, phone, behind, ahead, bob, late] =
    ["laptop", "phone", "behind", "ahead", "bob", "late"].map((n) => make(n));
  await become(laptop, 1);
  await become(phone, 11);
  const T = await thread(phone, "phone");
  await sync(behind, phone, "all");
  await say(phone, T, "phone 2");
  await sync(laptop, phone, "all");
  await say(phone, T, "not on the laptop");
  await sync(ahead, phone, "all");
  retired.add(11);
  await laptop.store.review();
  await say(phone, T, "thief");

  // Bob is new: he meets the thief first, and then the laptop, and hands on what he has.
  const was = ["phone 1", "phone 2"];
  assert.match((await take(bob, phone)).faults[0].why, /retired key/);
  assert.deepEqual(await shown(bob), []);
  await sync(bob, laptop, "all");
  await sync(late, bob, "all");
  await sync(behind, bob, "all");
  for (const n of [bob, late, behind]) {
    await take(n, phone);
    await take(n, ahead);
    assert.deepEqual(await texts(n, P, T), was, n.name);
  }
  assert.deepEqual(await texts(ahead, P, T), [...was, "not on the laptop"], "nothing is taken away");
  // Where it goes in one context says nothing of another.
  const OTHER = enc("other");
  await publish(phone, [{ thread: null, body: enc("elsewhere") }], OTHER);
  assert.match((await bob.store.sync([phone.key], OTHER, "all")).faults[0].why, /retired key/);
});

test("a key its author never had counts no more, and the one it took the place of does", async () => {
  const { P, make, become, back, gone } = moving([[1], [11, 12]]);
  const [phone, thief, reader, late] = ["phone", "thief", "reader", "late"].map((n) => make(n));
  await become(phone, 11);
  const T = await thread(phone, "phone", 2);
  await sync(reader, phone, "all");
  // The thief's key takes the phone's place, and starts over.
  await become(thief, 12);
  await back(thief, [phone]);
  await say(thief, T, "thief");
  await sync(reader, thief, "all");
  assert.deepEqual([await refsIn(reader), (await texts(reader, P, T)).length], [[12], 3]);
  gone.add(12);
  const was = ["phone 1", "phone 2"];
  assert.deepEqual([await refsIn(reader), await texts(reader, P, T)], [[11], was]);
  await sync(late, reader, "all");
  assert.deepEqual(await texts(late, P, T), was, "nor is it served");
  await say(phone, T, "phone 3");
  await sync(reader, phone, "all");
  assert.deepEqual(await texts(reader, P, T), [...was, "phone 3"]);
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

test("an author gets back what their peers have between them, each the end of another thread", async () => {
  const { P, make, become, back, shown } = moving();
  const [old, first, second, next] = ["old", "first", "second", "next"].map((n) => make(n));
  await become(old, 1);
  const T = await thread(old, "T", 5), U = await thread(old, "U", 5);
  const all = await shown(old);
  for (const [n, whole, end] of [[first, T, U], [second, U, T]]) {
    await sync(n, old, "logs");
    await sync(n, old, [whole]);
    await sync(n, old, [end], { tail: 2 });
  }
  const me = await become(next, 2);
  await next.store.review([first.key, second.key]);
  const [{ versions }] = me.asked;
  assert.deepEqual(versions.map((v) => [v.posts.length, v.whole, v.peers.length]), [[10, true, 2]]);
  await back(next, [first, second]);
  assert.deepEqual(await shown(next), all);
  assert.deepEqual((await next.store.posts(P, CTX, [T])).map((p) => p.index), [0, 1, 2, 3, 4], "in order");
});
