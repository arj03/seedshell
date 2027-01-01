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
  assert.equal(await reader.store.older(author.key, CTX, [{ author: A }], 8), 8);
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
  await tails.store.older(author.key, CTX, [{ author: A }], 100);              // the whole log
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

// ---- older items of many at once --------------------------------------------------------------------

/** A hub with the thread T of five writers, 40 posts each, and a reader with the ends of their
 *  logs and lanes. */
async function crowd(options = {}) {
  const net = network(), hub = node(net, { name: "hub", ...options }), writers = [];
  const reader = node(net, { name: "reader" });
  const first = node(net, { name: "writer 0" }), T = await thread(first, "T");
  for (let i = 0; i < 5; i++) {
    const w = i ? node(net, { name: "writer " + i }) : first;
    for (let k = 0; k < 40; k++) await say(w, T, `${w.name}: ${k}`);
    await sync(hub, w, "all");
    writers.push(await idOf(w));
  }
  await sync(reader, hub, "logs", { threads: [T], tail: 10 });
  return { net, hub, reader, writers, T };
}
/** How far back `reader` has each log, and each lane. */
const starts = async ({ reader }) => [await reader.store.logs(CTX), await reader.store.lanes(CTX)].map((of) => of.map((l) => l.start));

test("older posts of every lane of a thread, and updates of every log, come in one round trip", async () => {
  const w = await crowd(), { net, hub, reader } = w;
  const [logs, lanes] = await starts(w), less = (of, n) => of.map((start) => start - n);
  for (const [what, n] of [["lanes", 20], ["logs", 15]]) {
    const frames = net.stats.frames;
    assert.equal(await reader.store.older(hub.key, CTX, await reader.store[what](CTX), n), 5 * n);
    assert.equal(net.stats.frames - frames, 1, what);
  }
  assert.deepEqual(await starts(w), [less(logs, 15), less(lanes, 20)]);
  // And a node that starts keeping it all has the rest in two: what is new, and what is older.
  const frames = net.stats.frames;
  await sync(reader, hub, "all");
  assert.ok(net.stats.frames - frames <= 3, `${net.stats.frames - frames} round trips`);
  for (const id of w.writers) assert.deepEqual(await everything(reader, id), await everything(hub, id));
});

test("one lane whose older posts do not check keeps none of the others from coming", async () => {
  const w = await crowd(), { net, hub, reader, writers } = w, lanes = await reader.store.lanes(CTX);
  const was = (await starts(w))[1];
  net.rewrite = (reply) => reply.map((x, i) => (i === 100 ? x ^ 1 : x));       // in the first's posts
  assert.equal(await reader.store.older(hub.key, CTX, lanes, 20), 80, "the others came");
  await assert.rejects(reader.store.older(hub.key, CTX, [lanes[0]], 20), /do not lead to those held/);
  net.rewrite = null;
  assert.deepEqual((await starts(w))[1], was.map((start, i) => (i ? start - 20 : start)));
  // One the peer has not got is left out, and so is one that is all here.
  assert.equal(await reader.store.older(hub.key, CTX, [{ author: writers[1], thread: sha(enc("no such")) }, lanes[0]], 5), 5);
});

test("a sync says what came beside older items that do not check", async () => {
  const w = await crowd(), { net, hub, reader, writers } = w;
  let replies = 0;                      // the first is what is new, and then the first log's are bad
  net.rewrite = (reply) => (replies++ ? reply.map((x, i) => (i === 100 ? x ^ 1 : x)) : reply);
  const { changed, faults } = await reader.store.sync([hub.key], CTX, "all");
  net.rewrite = null;
  assert.deepEqual(faults.map((f) => f.why), ["threadstore: older items that do not lead to those held"]);
  assert.deepEqual(changed.map((c) => hex(c.author)).sort(), writers.map(hex).sort());
  const [[bad, ...logs], lanes] = await starts(w);
  assert.ok(bad > 0 && [...logs, ...lanes].every((start) => start === 0));
});

test("what does not fit an answer comes as it is asked for again", async () => {
  const w = await crowd({ maxAnswer: 6000 }), { hub, reader } = w;
  let rounds = 0;
  while (await reader.store.older(hub.key, CTX, await reader.store.lanes(CTX), 1000)) rounds++;
  assert.ok(rounds > 1);
  assert.ok((await starts(w))[1].every((start) => start === 0));
});
