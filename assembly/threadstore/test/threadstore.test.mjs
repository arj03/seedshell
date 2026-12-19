// threadstore between nodes: the goal posts it is held to, then its behaviours.
//
//   node --test assembly/threadstore/test/threadstore.test.mjs
//
// The goal posts are limits on round trips, bytes received and root signatures checked, over a
// world of the shape the first prototype measured (commit cf51054): three authors with 704, 403
// and 262 posts across about 300 threads; and on host calls, every node's, where the work
// should not grow with what is held. A post names its body by hash and the body is the
// application's, so no body is counted here: blobstore's tests count those. A change that
// misses a goal post is a regression. The nodes run the driver over seedkernel's own fs and
// identity handlers (test/guest-harness.mjs); bytes leave out the transport's framing.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { network, node, hex, sha } from "../../../test/guest-harness.mjs";

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);
const CTX = new Uint8Array(0);
const wait = async (ok, what) => {
  for (let i = 0; i < 300; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error("timeout: " + what);
};

// A body is the application's, kept apart as a blob: here, every body any node wrote, by hash.
const bodies = new Map();
const textOf = (p) => (p.blen ? bodies.get(hex(p.bodyHash)) ?? null : "");
const publish = (n, items, ctx = CTX) => {
  for (const i of items) if (i.body?.length) bodies.set(hex(sha(i.body)), dec(i.body));
  return n.store.publish(ctx, items);
};

const idOf = async (n) => (await n.store.names.self()).id;
const texts = async (n, author, thread, ctx = CTX) => (await n.store.posts(author, ctx, [thread])).map(textOf);
const clean = (r) => { assert.deepEqual(r.faults.map((f) => f.why), []); return r; };
const unlink = (net, ...nodes) => { for (const n of nodes) net.nodes.delete(hex(n.key)); };
const link = (net, ...nodes) => { for (const n of nodes) net.nodes.set(hex(n.key), n); };
const sync = async (n, from, threads, ctx = CTX) => clean(await n.store.sync([from.key], ctx, threads));
const storedBytes = (n) => n.fs.list("").reduce((s, k) => s + n.fs.get(k).length, 0);

/** What `read()` cost `n`: round trips, bytes sent and received, root signatures checked,
 *  and every node's host calls. */
async function measured(net, n, read) {
  const s = { ...net.stats }, v = n.verifies(), calls = () => net.ever.reduce((sum, x) => sum + x.calls(), 0), c = calls();
  const r = await read();
  return { r, trips: net.stats.frames - s.frames, sent: net.stats.bytes - s.bytes, got: net.stats.received - s.received, sigs: n.verifies() - v,
    calls: calls() - c };
}

// ---- the world: the shape of the prototype's -------------------------------------------------

let seed = 42;
const rand = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
let texted = 0;
const text = () => enc(`${texted++} `.padEnd(40 + (rand() * 400 | 0), "x"));      // 240 bytes on average

/** Alice, Bob and Carol with 704, 403 and 262 posts across 300 threads, and a hub that holds
 *  all of it. Thread T has the three of them and 8 posts. */
async function world(options = {}) {
  seed = 42;
  const net = network();
  const [alice, bob, carol] = ["alice", "bob", "carol"].map((name) => node(net, { name, ...options }));
  const all = [alice, bob, carol];
  const first = await publish(alice, [{ thread: null, body: text() }]);
  const T = first.posts[0].thread;
  const others = Array.from({ length: 299 }, (_, i) => sha(enc("thread " + i)));
  const T2 = others[0], U = others[1];
  for (const [who, n, per] of [[alice, 200, 3], [bob, 150, 2], [carol, 80, 2]]) {
    await publish(who, others.slice(2, 2 + n).flatMap((thread) => Array.from({ length: per }, () => ({ thread, body: text() }))));
  }
  await publish(alice, [{ thread: others[49], body: text() }]);
  for (const who of [bob, carol, alice, bob, bob, carol, alice]) await publish(who, [{ thread: T, body: text() }]);
  for (const who of all) await publish(who, Array.from({ length: 100 }, () => ({ thread: T2, body: text() })));
  const hub = node(net, { name: "hub", ...options });
  for (const a of all) clean(await hub.store.sync([a.key], CTX, "all"));
  const ids = await Promise.all(all.map(idOf));
  return { net, alice, bob, carol, all, hub, ids, T, T2, U };
}

const report = [];
after(() => {
  console.log("\n  case                                trips  received    sent  sigs  calls   limit");
  for (const r of report) console.log("  " + r);
});
/** Hold `m` to its goal post: round trips, bytes received at most, signatures checked, and
 *  host calls at most. */
function goal(name, m, trips, got, sigs, calls) {
  report.push(`${name.padEnd(36)}${String(m.trips).padStart(5)}${String(m.got).padStart(10)}${String(m.sent).padStart(8)}${String(m.sigs).padStart(6)}` +
    `${String(m.calls).padStart(7)}   ${trips}, ≤ ${got} B, ${sigs}, ≤ ${calls}`);
  assert.equal(m.trips, trips, "round trips");
  assert.ok(m.got <= got, `${m.got} bytes received, over ${got}`);
  assert.equal(m.sigs, sigs, "signatures checked");
  assert.ok(m.calls <= calls, `${m.calls} host calls, over ${calls}`);
}

test("goal posts: reading and keeping up with a thread", async () => {
  const { net, alice, hub, ids: [A], T, U } = await world();
  const reader = node(net, { name: "reader" });
  let m = await measured(net, reader, () => sync(reader, hub, [T]));
  goal("first read: 3 authors, 8 posts", m, 1, 13000, 3, 85);
  const counts = await Promise.all((await reader.store.authors(CTX)).map(async (a) => (await reader.store.posts(a, CTX, [T])).length));
  assert.deepEqual([counts.length, counts.reduce((a, b) => a + b)], [3, 8]);
  report.push(`${"  stored for it".padEnd(36)}${String(storedBytes(reader)).padStart(15)} B`);

  m = await measured(net, reader, () => sync(reader, hub, [T]));
  goal("nothing new in a held thread", m, 1, 200, 0, 12);

  await publish(alice, [{ thread: T, body: enc("n".repeat(240)) }]);
  await sync(hub, alice, "all");
  m = await measured(net, reader, () => sync(reader, hub, [T]));
  goal("one new post in a held thread", m, 1, 4500, 1, 50);
  assert.equal((await texts(reader, A, T)).length, 4);

  await publish(alice, [{ thread: U, body: enc("u".repeat(240)) }]);
  await sync(hub, alice, "all");
  m = await measured(net, reader, () => sync(reader, hub, [T]));
  goal("a new post in another thread", m, 1, 200, 0, 12);
});

test("goal post: a whole author", async () => {
  // As the prototype measured it: with no cap on the size of an answer.
  const { net, alice, ids: [A] } = await world({ maxAnswer: Infinity });
  assert.equal((await alice.store.posts(A, CTX)).length, 704);
  const keeper = node(net, { name: "keeper", keeps: () => true });
  const m = await measured(net, keeper, () => sync(keeper, alice, "all"));
  goal("whole author, 704 posts", m, 2, 180000, 1, 2900);
  assert.equal((await keeper.store.posts(A, CTX)).length, 704);
  report.push(`${"  stored for it".padEnd(36)}${String(storedBytes(keeper)).padStart(15)} B`);
});

test("with a cap on an answer, a long lane comes in several answers", async () => {
  const net = network();
  const author = node(net, { name: "author" }), reader = node(net, { name: "reader", maxAnswer: 32 * 1024 });
  const { posts } = await publish(author, [{ thread: null, body: enc("0") }]);
  const thread = posts[0].thread;
  await publish(author, Array.from({ length: 999 }, (_, i) => ({ thread, body: enc(String(i + 1)) })));
  await publish(author, [{ thread: null, body: enc("another lane") }]);
  author.store = author.open({ maxAnswer: 32 * 1024 });
  const m = await measured(net, reader, () => sync(reader, author, "all"));
  assert.ok(m.trips >= 5, `${m.trips} answers`);
  const got = await reader.store.posts(await idOf(author), CTX, [thread]);
  assert.ok(got.length === 1000 && got.every((p, i) => textOf(p) === String(i)));
  assert.equal((await reader.store.posts(await idOf(author), CTX)).length, 1001);
});

// ---- long lanes: numbered posts under an append-only tree ----------------------------------

/** A lane's top by RFC 6962's definition, from every post, each post's leaf its id: what the
 *  driver's must equal. */
function referee(rows) {
  if (rows.length === 1) return rows[0].subarray(8, 40);
  let k = 1;
  while (k * 2 < rows.length) k *= 2;
  return sha(Buffer.concat([Buffer.from([1]), referee(rows.slice(0, k)), referee(rows.slice(k))]));
}
/** Where `n` keeps the logs of `author`'s tree under key `ref`, in the empty context: under
 *  the tree's tag, H(author ‖ ref u32 ‖ context)'s first 16 bytes. */
const treeData = (author, ref = 0) => `forum.d.${hex(sha(Buffer.concat([author, Buffer.from([ref >>> 24, (ref >>> 16) & 255, (ref >>> 8) & 255, ref & 255, 0])]))).slice(0, 32)}`;
/** The key of the first chunk `n` keeps of `author`'s lane of `thread`. */
const laneFile = (n, author, thread) => `${treeData(author)}.${hex(thread)}.00000000`;
/** The items of the first chunk `n` keeps of the log at `key`, each `size` bytes and followed
 *  by a node for each full subtree of 2 items or more it ends. */
function chunkItems(n, key, size) {
  const [name] = n.fs.list(key + ".").sort(), v = Buffer.from(n.fs.get(name)), out = [];
  for (let o = 0, j = parseInt(name.slice(-8), 16); o + size <= v.length; j++) {
    out.push(v.subarray(o, o + size));
    let ends = 0;
    for (let s = 2; (j + 1) % s === 0; s *= 2) ends++;
    o += size + 32 * ends;
  }
  return out;
}
/** `author`'s stored posts of `thread`, as `n` has them, in a lane that starts at 0. */
const rowsOf = (n, author, thread) => chunkItems(n, `${treeData(author)}.${hex(thread)}`, 141);
/** The update of `thread` last in `n`'s log of `author`'s tree: [count, top]. */
async function lastUpdate(n, author, thread) {
  let found = null;
  for (const u of chunkItems(n, `${treeData(author)}.log`, 68)) {
    if (hex(u.subarray(0, 32)) !== hex(thread)) continue;
    found = [u.readUInt32BE(32), hex(u.subarray(36, 68))];
  }
  return found;
}
const laneOf = async (n, author, thread) => (await n.store.lanes(CTX)).find((l) => hex(l.author) === hex(author) && hex(l.thread) === hex(thread));
/** The numbers of the posts held, and their texts, which name them. */
const numbered = async (n, author, thread) => (await n.store.posts(author, CTX, [thread])).map((p) => [p.index, textOf(p).split(" ")[0]]);
const run = (a, b) => Array.from({ length: b - a }, (_, i) => [a + i, "m" + (a + i)]);
const said = (i) => enc(`m${i} `.padEnd(240, "x"));

/** An author with a lane of `n` posts. */
async function longLane(n, name = "author") {
  const net = network();
  const author = node(net, { name });
  const T = (await publish(author, [{ thread: null, body: said(0) }])).posts[0].thread;
  if (n > 1) await publish(author, Array.from({ length: n - 1 }, (_, i) => ({ thread: T, body: said(i + 1) })));
  return { net, author, T, A: await idOf(author) };
}
const newest = async (n, from, T, k) => clean(await n.store.sync([from.key], CTX, [T], { tail: k }));

test("a lane's top is RFC 6962's over its posts' ids, at every length, however it was added to", async () => {
  const { author, T, A } = await longLane(1);
  for (let n = 1; n <= 70; n++) {
    if (n > 1) await publish(author, [{ thread: T, body: said(n - 1) }]);
    assert.deepEqual(await lastUpdate(author, A, T), [n, hex(referee(rowsOf(author, A, T)))], `at ${n} posts`);
  }
});

test("goal posts: a long lane is read from its end, and paged back", async () => {
  const { net, author, T, A } = await longLane(1000);
  const reader = node(net, { name: "reader" });
  let m = await measured(net, reader, () => newest(reader, author, T, 20));
  goal("newest 20 of a lane of 1,000", m, 1, 7500, 1, 75);
  assert.deepEqual(await numbered(reader, A, T), run(980, 1000));
  m = await measured(net, author, () => publish(author, [{ thread: T, body: said(1000) }]));
  goal("its author publishes one more", m, 0, 0, 0, 25);
  m = await measured(net, reader, () => sync(reader, author, [T]));
  goal("then one new post", m, 1, 4500, 1, 40);
  m = await measured(net, reader, async () => assert.equal(await reader.store.older(author.key, A, CTX, T, 20), 20));
  goal("then 20 older posts", m, 1, 3500, 0, 55);
  assert.deepEqual(await numbered(reader, A, T), run(960, 1001));
  assert.equal(await reader.store.older(author.key, A, CTX, T, 448), 448);
  m = await measured(net, reader, async () => assert.equal(await reader.store.older(author.key, A, CTX, T, 20), 20));
  goal("then 20 more, from 512 back", m, 1, 3500, 0, 75);
  while (await reader.store.older(author.key, A, CTX, T, 301));
  assert.deepEqual(await numbered(reader, A, T), run(0, 1001));
  assert.equal((await laneOf(reader, A, T)).start, 0);
});

test("goal posts: a holder of 40 authors serves a thread, and reads no tree with nothing new", async () => {
  const net = network(), hub = node(net, { name: "hub" }), writers = [];
  let T = null;
  for (let i = 0; i < 40; i++) {
    const writer = node(net, { name: "writer " + i });
    const { posts } = await publish(writer, [{ thread: T, body: said(i) }, ...Array.from({ length: 20 }, (_, k) => ({ thread: null, body: said(k) }))]);
    T ??= posts[0].thread;
    await sync(hub, writer, "all");
    writers.push(writer);
  }
  const reader = node(net, { name: "reader" });
  let m = await measured(net, reader, () => sync(reader, hub, [T]));
  goal("first read, 40 authors in a thread", m, 1, 160000, 40, 2700);
  m = await measured(net, reader, () => sync(reader, hub, [T]));
  goal("nothing new, 40 authors in a thread", m, 1, 200, 0, 5);
  await publish(writers[0], [{ thread: T, body: said(40) }]);
  m = await measured(net, hub, () => sync(hub, writers[0], "all"));
  goal("the hub of 40 takes one new post", m, 2, 4500, 1, 50);
});

test("a store drops a tree kept in another format, files and all", async () => {
  const { author, A } = await longLane(10);
  for (const key of author.fs.list("forum.t.")) {
    const state = Uint8Array.from(author.fs.get(key));
    state[0] = 3;
    author.fs.put(key, state);
  }
  author.store = author.open();
  assert.deepEqual(await author.store.posts(A, CTX), []);
  assert.deepEqual(author.fs.list("forum.t."), []);
  assert.deepEqual(author.fs.list(`${treeData(A)}.`), []);
});

test("a holder of a lane's end serves it on, newest and older, with the author offline", async () => {
  const { net, author, T, A } = await longLane(100);
  const first = node(net, { name: "first" }), second = node(net, { name: "second" });
  await newest(first, author, T, 30);
  unlink(net, author);
  await newest(second, first, T, 5);
  assert.deepEqual(await numbered(second, A, T), run(95, 100));
  assert.equal(await second.store.older(first.key, A, CTX, T, 10), 10);
  assert.equal(await second.store.older(first.key, A, CTX, T, 100), 15, "as far as the holder goes");
  assert.equal(await second.store.older(first.key, A, CTX, T, 100), 0);
  assert.deepEqual(await numbered(second, A, T), run(70, 100));
  // A third asks for the whole lane: it gets what the holder has, from where that starts.
  const third = node(net, { name: "third" });
  await sync(third, first, [T]);
  assert.deepEqual(await numbered(third, A, T), run(70, 100));
});

test("a lane of several chunks is read from its end, paged back, and served on", async () => {
  const { net, author, T, A } = await longLane(2600);
  const reader = node(net, { name: "reader" });
  await newest(reader, author, T, 20);
  // Pages that end at 2,048 and 1,024, where chunks begin, then inside one, then at 0.
  for (const [n, start] of [[532, 2048], [1024, 1024], [300, 724], [724, 0]]) {
    assert.equal(await reader.store.older(author.key, A, CTX, T, n), n);
    assert.equal((await laneOf(reader, A, T)).start, start);
  }
  assert.deepEqual(await numbered(reader, A, T), run(0, 2600));
  unlink(net, author);
  const whole = node(net, { name: "whole" });
  await sync(whole, reader, [T]);
  assert.deepEqual(await numbered(whole, A, T), run(0, 2600));
  assert.deepEqual(reader.fs.list(`${treeData(A)}.${hex(T)}.`).map((k) => k.slice(-8)).sort(),
    ["00000000", "00000400", "00000800"], "a chunk each 1,024 posts, and no other");
});

test("a reader of one thread serves it on, with its update's path", async () => {
  const net = network(), author = node(net, { name: "author" }), A = await idOf(author);
  const T = (await publish(author, [{ thread: null, body: said(0) }])).posts[0].thread;
  let made = 1;              // each post its own body, so that no thread is T made again
  const others = async (n) => {
    for (let i = 0; i < n; i++) await publish(author, [{ thread: null, body: said(made++) }]);
  };
  await others(5);
  const early = node(net, { name: "early" });
  clean(await early.store.sync([author.key], CTX, "logs", { tail: 2 }));   // its log from 4
  await others(40);
  const relay = node(net, { name: "relay" });
  await sync(relay, author, [T]);                    // its log from 46, past T's update, 0
  await others(100);
  clean(await relay.store.sync([author.key], CTX, "logs"));
  clean(await early.store.sync([author.key], CTX, "logs"));
  unlink(net, author);
  // A new reader's log starts at 146: the path goes past where the relay's starts, which the
  // relay's log makes the rest of. The early one's starts at 4: only part of the relay's path.
  for (const reader of [node(net, { name: "fresh" }), early]) {
    const m = await measured(net, reader, () => sync(reader, relay, [T]));
    assert.deepEqual(await numbered(reader, A, T), run(0, 1), reader.name);
    assert.equal(m.sigs, reader === early ? 0 : 1, reader.name);
  }
});

test("a tree log paged back in chunks still serves lanes proven by its nodes", async () => {
  const net = network(), author = node(net, { name: "author" });
  const { posts } = await publish(author, Array.from({ length: 1040 }, (_, i) => ({ thread: null, body: enc("t" + i) })));
  const T = posts[7].thread, A = await idOf(author);
  const early = node(net, { name: "early" });
  clean(await early.store.sync([author.key], CTX, "logs", { tail: 5 }));   // starts past T's update, 7
  await sync(early, author, [T]);
  assert.equal(await early.store.older(author.key, A, CTX, null, 600), 600);
  while (await early.store.older(author.key, A, CTX, null, 1000));
  const [log] = await early.store.logs(CTX);
  assert.deepEqual([log.start, log.end], [0, 1040]);
  unlink(net, author);
  const fresh = node(net, { name: "fresh" });
  clean(await fresh.store.sync([early.key], CTX, "logs", { tail: 5 }));    // starts past T's update too
  await sync(fresh, early, [T]);
  assert.deepEqual(await texts(fresh, A, T), ["t7"]);
});

test("posts held that end before a holder's start are left alone until someone can carry them on", async () => {
  const { net, author, T, A } = await longLane(10);
  const behind = node(net, { name: "behind" }), end = node(net, { name: "end" });
  await sync(behind, author, [T]);
  await publish(author, Array.from({ length: 30 }, (_, i) => ({ thread: T, body: said(i + 10) })));
  await newest(end, author, T, 5);
  await sync(behind, end, [T]);
  assert.deepEqual(await numbered(behind, A, T), run(0, 10));
  await sync(behind, author, [T]);
  assert.deepEqual(await numbered(behind, A, T), run(0, 40));
});

test("a device holding only the end of its lane replies, and readers of it all accept", async () => {
  const { net, author, T, A } = await longLane(500, "ann");
  const follower = node(net, { name: "follower" });
  await sync(follower, author, [T]);
  unlink(net, author);
  const again = node(net, { name: "again", seed: sha(enc("ann")) });
  await newest(again, follower, T, 1);
  assert.deepEqual(await numbered(again, A, T), run(499, 500));
  for (let i = 500; i < 540; i++) await publish(again, [{ thread: T, body: said(i) }]);
  await sync(follower, again, [T]);
  assert.deepEqual(await numbered(follower, A, T), run(0, 540));
  assert.deepEqual(await lastUpdate(again, A, T), [540, hex(referee(rowsOf(follower, A, T)))], "signed from the end alone, and the whole tree's top");
});

test("older posts made up, changed or misplaced are refused", async () => {
  const { net, author, T, A } = await longLane(40);
  const reader = node(net, { name: "reader" });
  await newest(reader, author, T, 8);
  // The reply is a piece: from u32, peaks u8 and the peaks, count u32, then rows. Change one
  // byte of where they start, a peak, and a post.
  for (const [what, at] of [["where they start", 3], ["a peak", 10], ["a post", 5 + 3 * 32 + 4 + 50]]) {
    net.rewrite = (reply) => { const out = Uint8Array.from(reply); out[at] ^= 1; return out; };
    await assert.rejects(reader.store.older(author.key, A, CTX, T, 5), undefined, what);
    assert.equal((await laneOf(reader, A, T)).start, 32, what);
    net.rewrite = null;
  }
  assert.equal(await reader.store.older(author.key, A, CTX, T, 5), 5);
});

/** Crash `n` at its `dies`th write to its store: that write and every one after fail, and
 *  `n.died` says whether it came to that. Answers the restart: the store opened afresh. */
function crashAt(n, dies) {
  let writes = 0;
  n.died = false;
  for (const op of ["put", "append", "delete"]) {
    const real = n.fs[op].bind(n.fs);
    n.fs[op] = (key, value) => {
      if (/^forum\.[tdl]\./.test(key) && ++writes >= dies) {
        n.died = true;
        throw new Error("crash");
      }
      return real(key, value);
    };
  }
  return () => {
    for (const op of ["put", "append", "delete"]) delete n.fs[op];
    n.store = n.open();
  };
}

test("taking older posts survives a crash between any two writes", async () => {
  // A lane of 30, and lanes that pass a chunk of 1,024 posts, paged back from inside a chunk
  // and from where one begins.
  for (const [length, tail, back] of [[30, 5, 10], [1100, 90, 30], [2100, 52, 100]]) {
    for (let dies = 1; ; dies++) {
      const { net, author, T, A } = await longLane(length);
      const reader = node(net, { name: "reader" }), what = `${length}, crash at write ${dies}`;
      await newest(reader, author, T, tail);
      const restart = crashAt(reader, dies);
      await reader.store.older(author.key, A, CTX, T, back).catch(() => {});
      restart();
      // Whatever is held then proves itself to another node.
      const checker = node(net, { name: "checker " + dies });
      await sync(checker, reader, [T]);
      const held = (n) => n.store.lanes(CTX).then((l) => l.map((x) => [x.start, x.count]));
      assert.deepEqual(await held(checker), await held(reader), what);
      await newest(reader, author, T, 5);
      const lane = await laneOf(reader, A, T);
      assert.deepEqual(await numbered(reader, A, T), run(lane.start, length), what);
      // A chunk a crash left behind, as before the old one is deleted, is never read again.
      while ((await reader.store.older(author.key, A, CTX, T, 1000)) > 0);
      assert.deepEqual(await numbered(reader, A, T), run(0, length), what);
      if (!reader.died) {
        assert.ok(dies > 1, "the crash was never reached");
        assert.equal(lane.start, length - tail - back);
        break;
      }
    }
  }
});

test("publishing survives a crash between any two writes", async () => {
  for (let dies = 1; ; dies++) {
    const { net, author, T, A } = await longLane(3);
    const U = (await publish(author, [{ thread: null, body: said(0) }])).posts[0].thread;
    // U's lane is inline in the tree's record. Publishing in T writes T's chunk and the log's,
    // puts U in its own record, then the tree's record: the crash comes before each.
    const restart = crashAt(author, dies);
    await publish(author, [{ thread: T, body: said(3) }]).catch(() => {});
    restart();
    // Posts that a crash cut off do not count; the next publish goes on from what does.
    const held = (await laneOf(author, A, T)).count;
    await publish(author, [{ thread: T, body: said(held) }, { thread: U, body: said(1) }]);
    const reader = node(net, { name: "reader " + dies });
    await sync(reader, author, "all");
    assert.deepEqual(await numbered(reader, A, T), run(0, held + 1), `crash at write ${dies}`);
    assert.deepEqual(await numbered(reader, A, T), await numbered(author, A, T));
    assert.equal((await reader.store.posts(A, CTX, [U])).length, 2, `crash at write ${dies}`);
    if (!author.died) { assert.ok(dies > 1, "the crash was never reached"); return; }
  }
});

test("taking new posts survives a crash between any two writes", async () => {
  for (let dies = 1; ; dies++) {
    const { net, author, T, A } = await longLane(4);
    const U = (await publish(author, [{ thread: null, body: said(0) }])).posts[0].thread;
    const reader = node(net, { name: "reader" });
    await sync(reader, author, [T, U]);
    await publish(author, [{ thread: T, body: said(4) }, { thread: U, body: said(1) }]);
    const restart = crashAt(reader, dies);
    await reader.store.sync([author.key], CTX, [T, U]).catch(() => {});
    restart();
    const checker = node(net, { name: "checker " + dies });
    await sync(checker, reader, [T, U]);
    await sync(reader, author, [T, U]);
    assert.deepEqual(await numbered(reader, A, T), run(0, 5), `crash at write ${dies}`);
    assert.equal((await reader.store.posts(A, CTX, [U])).length, 2, `crash at write ${dies}`);
    if (!reader.died) { assert.ok(dies > 1, "the crash was never reached"); return; }
  }
});

test("readers of random ends of lanes, serving each other, hold only the author's posts in their places", async () => {
  let r = 7;
  const pick = (n) => (r = (Math.imul(r, 1103515245) + 12345) >>> 0) % n;
  let steps = 0;
  for (let world = 0; world < 25; world++) {
    const { net, author, T, A } = await longLane(1 + pick(20));
    let count = (await laneOf(author, A, T)).count;
    const readers = [0, 1, 2].map((i) => node(net, { name: `reader ${i}` }));
    for (let step = 0; step < 30; step++, steps++) {
      if (!pick(4)) {
        await publish(author, Array.from({ length: 1 + pick(4) }, () => ({ thread: T, body: said(count++) })));
        continue;
      }
      const to = readers[pick(3)], from = [author, ...readers][pick(4)];
      if (from === to) continue;
      if (pick(3)) clean(await to.store.sync([from.key], CTX, [T], { tail: pick(6) }));
      else await to.store.older(from.key, A, CTX, T, 1 + pick(8));
      const lane = await laneOf(to, A, T);
      if (lane) assert.deepEqual(await numbered(to, A, T), run(lane.start, lane.end), `world ${world} step ${step}`);
    }
    for (const reader of readers) {
      await sync(reader, author, [T]);
      while (await reader.store.older(author.key, A, CTX, T, 7));
      assert.deepEqual(await numbered(reader, A, T), run(0, count), `world ${world}, at the end`);
    }
  }
  assert.equal(steps, 750);
});

// ---- keeping all of an author ----------------------------------------------------------------

/** An author with `n` threads of one post, and a keeper that has all of it. */
async function keptAll(n) {
  const net = network();
  const author = node(net, { name: "author" }), keeper = node(net, { name: "keeper", keeps: () => true });
  const { posts } = await publish(author, Array.from({ length: n }, (_, i) => ({ thread: null, body: enc("t" + i) })));
  await sync(keeper, author, "all");
  return { net, author, keeper, A: await idOf(author), threads: posts.map((p) => p.thread) };
}
/** Every post `n` holds of `author`, as thread and text, in one order. */
const everything = async (n, author) => (await n.store.posts(author, CTX)).map((p) => `${hex(p.thread)} ${textOf(p)}`).sort();
const asks = async (net, keeper, from) => measured(net, keeper, () => sync(keeper, from, "all"));

test("goal post: a keeper's requests are the same however many lanes it keeps", async () => {
  const cost = [];
  for (const n of [10, 200]) {
    const { net, author, keeper, threads } = await keptAll(n);
    const still = await asks(net, keeper, author);
    assert.deepEqual([still.trips, still.got, still.sigs], [1, 3, 0]);
    await publish(author, [{ thread: threads[1], body: enc("one more") }]);
    const one = await asks(net, keeper, author);
    assert.deepEqual([one.trips, one.sigs], [2, 1], "the log, then the lane it shows to have changed");
    assert.ok(one.got < 4500, `${one.got} bytes for one new post: the root comes with the log alone`);
    cost.push([still.sent, one.sent]);
    report.push(`${`keeper of ${n} lanes: sends`.padEnd(36)}${String(still.sent).padStart(15)} B for nothing new, ${one.sent} B for one post`);
  }
  assert.deepEqual(cost[0], cost[1], "the same for 10 lanes and 200");
});

test("a keeper catches up changed lanes and new threads in two reads, and goes on asking for the log alone", async () => {
  const { net, author, keeper, A, threads } = await keptAll(30);
  const first = (await asks(net, keeper, author)).sent;
  for (const i of [2, 7, 7, 19]) await publish(author, [{ thread: threads[i], body: enc("more " + i) }]);
  await publish(author, [{ thread: null, body: enc("new one") }, { thread: "previous", body: enc("and more of it") }]);
  const m = await asks(net, keeper, author);
  assert.equal(m.trips, 2);
  assert.deepEqual(await everything(keeper, A), await everything(author, A));
  assert.equal((await asks(net, keeper, author)).sent, first);
  // It is whole, so another keeper is kept by it the same way.
  const second = node(net, { name: "second", keeps: () => true });
  await sync(second, keeper, "all");
  assert.deepEqual(await everything(second, A), await everything(author, A));
});

// ---- the behaviours --------------------------------------------------------------------------

test("holders sync a thread with its authors offline", async () => {
  const { net, all, hub, ids, T } = await world();
  const one = node(net, { name: "one" }), two = node(net, { name: "two" });
  await sync(one, hub, [T]);
  unlink(net, ...all, hub);
  const m = await measured(net, two, () => sync(two, one, [T]));
  assert.deepEqual([m.trips, m.sigs], [1, 3]);
  for (const id of ids) assert.deepEqual(await texts(two, id, T), await texts(one, id, T));
});

test("a device holding part of its tree replies and starts threads, and readers keep the rest", async () => {
  const { net, alice, hub, ids: [A], T, T2 } = await world();
  const follower = node(net, { name: "follower" });
  await sync(follower, alice, "all");
  const before = (await follower.store.posts(A, CTX)).length;
  unlink(net, alice);
  // The same key on a device with nothing: it reads one thread, as a reader does, and writes.
  const again = node(net, { name: "again", seed: sha(enc("alice")) });
  await sync(again, hub, [T]);
  await publish(again, [{ thread: T, body: enc("from the new device") }]);
  const { posts } = await publish(again, [{ thread: null, body: enc("and a new thread") }]);
  await sync(follower, again, "all");
  assert.equal((await texts(follower, A, T)).at(-1), "from the new device");
  assert.deepEqual(await texts(follower, A, posts[0].thread), ["and a new thread"]);
  assert.equal((await follower.store.posts(A, CTX)).length, before + 2);
  assert.equal((await follower.store.posts(A, CTX, [T2])).length, 100, "lanes the new device never held are kept");
});

test("a device that has not the end of its own lane may not write in it", async () => {
  const net = network();
  const ann = node(net, { name: "ann" });
  const T = (await publish(ann, [{ thread: null, body: enc("one") }])).posts[0].thread;
  const U = (await publish(ann, [{ thread: null, body: enc("another thread") }])).posts[0].thread;
  // Her key's second device reads one thread, so it has her log, and would write in the other.
  const again = node(net, { name: "again", seed: sha(enc("ann")) });
  link(net, ann);
  await sync(again, ann, [U]);
  await assert.rejects(publish(again, [{ thread: T, body: enc("from nothing") }]), /sync the thread first/);
  await sync(again, ann, [T]);
  link(net, again);
  await publish(again, [{ thread: T, body: enc("two") }]);
  assert.deepEqual(await texts(again, await idOf(ann), T), ["one", "two"]);
});

test("a device holding its log from past a thread's last update may not write in it", async () => {
  const net = network();
  const ann = node(net, { name: "ann" }), holder = node(net, { name: "holder" });
  const T = (await publish(ann, [{ thread: null, body: enc("one") }])).posts[0].thread;
  const U = (await publish(ann, [{ thread: null, body: enc("another thread") }])).posts[0].thread;
  await publish(ann, [{ thread: U, body: enc("more") }]);
  clean(await holder.store.sync([ann.key], CTX, [U], { tail: 1 }));
  // Her key's second device has only the holder, whose copy of her log starts past T's update.
  const again = node(net, { name: "again", seed: sha(enc("ann")) });
  await sync(again, holder, [U]);
  await assert.rejects(publish(again, [{ thread: T, body: enc("from nothing") }]), /page back first/);
  link(net, ann);
  assert.equal(await again.store.older(ann.key, await idOf(ann), CTX, null, 10), 3);
  await assert.rejects(publish(again, [{ thread: T, body: enc("from nothing") }]), /sync the thread first/);
  await sync(again, ann, [T]);
  await publish(again, [{ thread: T, body: enc("two") }]);
  assert.deepEqual(await texts(again, await idOf(ann), T), ["one", "two"]);
});

/** Two devices of one key, which can sign what no single honest one would, and a reader.
 *  `to(device)` links that one. */
async function twins(names) {
  const net = network();
  const make = (name, epochs) => node(net, { name, seed: sha(enc("mallory")), names: epochs });
  const a = make("a", names), b = make("b", names);
  const to = (device) => link(net, device);
  const reader = node(net, { name: "reader", names });
  return { net, a, b, to, reader };
}
/** `a` writes two posts in a thread, and `reader` takes them; `b` starts from the same. */
async function started() {
  const w = await twins();
  w.to(w.a);
  const { posts } = await publish(w.a, [{ thread: null, body: enc("one") }, { thread: "previous", body: enc("two") }]);
  const T = posts[0].thread, M = await idOf(w.a);
  await sync(w.reader, w.a, [T]);
  w.to(w.b);
  const fresh = node(w.net, { name: "fresh" });
  w.to(w.a);
  await sync(fresh, w.a, [T]);
  w.to(w.b);
  await sync(w.b, fresh, [T]);
  const read = async () => (await w.reader.store.sync([w.b.key], CTX, [T])).faults.map((f) => f.why);
  return { ...w, T, M, read };
}

test("one key, longer: taken when it extends the log and lane held", async () => {
  const { a, to, reader, T, M } = await started();
  to(a);
  await publish(a, [{ thread: T, body: enc("three") }]);
  await sync(reader, a, [T]);
  assert.deepEqual(await texts(reader, M, T), ["one", "two", "three"]);
});

test("one key, longer but not extending: a rewrite, refused", async () => {
  const w = await started();
  // b has "one", "two"; the reader moves on to "three" from a, and b writes two others.
  w.to(w.a);
  await publish(w.a, [{ thread: w.T, body: enc("three") }]);
  await sync(w.reader, w.a, [w.T]);
  w.to(w.b);
  await publish(w.b, [{ thread: w.T, body: enc("other three") }]);
  await publish(w.b, [{ thread: w.T, body: enc("four") }]);
  assert.match((await w.read())[0], /rewrite/);
  assert.deepEqual(await texts(w.reader, w.M, w.T), ["one", "two", "three"]);
});

test("one key, the same length: another top is not taken, and is a fork when it is sent", async () => {
  const w = await started();
  w.to(w.a);
  await publish(w.a, [{ thread: w.T, body: enc("three") }]);
  await sync(w.reader, w.a, [w.T]);
  w.to(w.b);
  await publish(w.b, [{ thread: w.T, body: enc("other three") }]);
  assert.deepEqual(await w.read(), [], "a peer at the reader's count sends nothing");
  assert.match((await regardless(w.net, w.read))[0], /fork/);
  assert.deepEqual(await texts(w.reader, w.M, w.T), ["one", "two", "three"]);
});

test("one key, the same length, a longer lane: refused, the tree named alone", async () => {
  const w = await started();
  w.to(w.a);
  await publish(w.a, [{ thread: w.T, body: enc("three") }]);
  await sync(w.reader, w.a, [w.T]);
  w.to(w.b);
  await publish(w.b, [enc("other three"), enc("four")].map((body) => ({ thread: w.T, body })));
  assert.match((await w.read())[0], /do not build the signed lane/);
  assert.deepEqual(await texts(w.reader, w.M, w.T), ["one", "two", "three"]);
});

test("one key, shorter: ignored", async () => {
  const w = await started();
  w.to(w.a);
  await publish(w.a, [{ thread: w.T, body: enc("three") }]);
  await sync(w.reader, w.a, [w.T]);
  w.to(w.b);                                             // still at "two"
  assert.deepEqual(await w.read(), []);
  assert.deepEqual(await regardless(w.net, w.read), [], "even when it is sent");
  assert.deepEqual(await texts(w.reader, w.M, w.T), ["one", "two", "three"]);
});

test("a history rewritten before the posts a reader holds is refused, and its older posts too", async () => {
  const w = await twins();
  w.to(w.a);
  const T = (await publish(w.a, [{ thread: null, body: said(0) }])).posts[0].thread, M = await idOf(w.a);
  w.to(w.b);
  const fresh = node(w.net, { name: "fresh" });
  w.to(w.a);
  await sync(fresh, w.a, [T]);
  w.to(w.b);
  await sync(w.b, fresh, [T]);                          // both devices have post 0
  w.to(w.a);
  await publish(w.a, [1, 2, 3].map((i) => ({ thread: T, body: said(i) })));
  await newest(w.reader, w.a, T, 2);                    // the reader never sees post 1
  w.to(w.b);
  await publish(w.b, [1, 2, 3, 4].map((i) => ({ thread: T, body: said(i + 100) })));
  await publish(w.b, [{ thread: T, body: said(105) }]);
  const r = await w.reader.store.sync([w.b.key], CTX, [T]);
  assert.match(r.faults[0]?.why ?? "", /rewrite/);
  assert.deepEqual(await numbered(w.reader, M, T), run(2, 4));
  await assert.rejects(w.reader.store.older(w.b.key, M, CTX, T, 10), /do not lead/, "nor are its older posts taken");
});

/** Run `read` with every READ saying the asker holds one update less of each tree than it
 *  does, and wants its log, so that the peers send their roots, and the asker's own rules are
 *  what refuses them. */
async function regardless(net, read) {
  net.tamper = (frame) => {
    if (frame[0] !== 1) return null;
    const out = Uint8Array.from(frame);
    const o = 2 + frame[1] + 5;                           // type, context, tail, logs
    out[o - 1] = 1;                                       // the logs wanted
    for (let n = (frame[o] << 8) | frame[o + 1], i = 0, at = o + 2; i < n; i++, at += 44) {
      const end = Buffer.from(frame).readUInt32BE(at + 40);
      if (end > 0 && end < 0xffffffff) Buffer.from(out.buffer).writeUInt32BE(end - 1, at + 40);
    }
    return out;
  };
  try { return await read(); } finally { net.tamper = null; }
}

/** The posts `n` holds in its lanes of `thread`, by tree, as counts: how many and to where. */
const heldOf = async (n, author, thread) => {
  const l = await laneOf(n, author, thread);
  return l ? (await n.store.posts(author, CTX, [thread])).length : null;
};

test("a copy synced live, thread by thread, holds one signature, and a reader of it checks one", async () => {
  const net = network();
  const alice = node(net, { name: "alice" }), keeper = node(net, { name: "keeper" });
  const threads = [];
  for (let i = 0; i < 10; i++) threads.push((await publish(alice, [{ thread: null, body: enc("t" + i) }])).posts[0].thread);
  await sync(keeper, alice, "all");
  for (const thread of threads) {
    await publish(alice, [{ thread, body: enc("more") }]);
    await sync(keeper, alice, "all");
  }
  const reader = node(net, { name: "reader" });
  const m = await measured(net, reader, () => sync(reader, keeper, "all"));
  assert.equal(m.sigs, 1);
  assert.equal((await reader.store.posts(await idOf(alice), CTX)).length, 20);
});

test("a sync cut off between answers keeps every lane that came, and the next brings the rest", async () => {
  const net = network();
  const author = node(net, { name: "author" }), reader = node(net, { name: "reader", maxAnswer: 8 * 1024 });
  const threads = [];
  for (let i = 0; i < 2; i++) threads.push((await publish(author, [{ thread: null, body: enc("t" + i) }])).posts[0].thread);
  const A = await idOf(author);
  author.store = author.open({ maxAnswer: 8 * 1024 });
  await sync(reader, author, "all");
  await publish(author, Array.from({ length: 60 }, (_, i) => ({ thread: threads[0], body: enc("a" + i) })));
  await publish(author, Array.from({ length: 60 }, (_, i) => ({ thread: threads[1], body: enc("b" + i) })));
  // The log comes, then the first answer of lanes, and the next never comes.
  let reads = 0;
  net.tamper = (frame) => (frame[0] === 1 && ++reads > 2 ? Uint8Array.of(0) : null);
  await reader.store.sync([author.key], CTX, "all");
  net.tamper = null;
  assert.ok(reads > 2);
  const held = await Promise.all(threads.map((t) => heldOf(reader, A, t)));
  assert.ok(held.some((h) => h > 1) && held.some((h) => h < 61), `held ${held}`);
  for (const t of threads) {
    const l = await laneOf(reader, A, t);
    assert.equal(l.latest, 61, "the log shows how far each lane goes");
    assert.ok(l.end <= l.count, "a lane held part of the way to the count it is held at");
  }
  await sync(reader, author, "all");
  assert.deepEqual(await Promise.all(threads.map((t) => heldOf(reader, A, t))), [61, 61]);
});

test("\"all\" brings the lanes of a log read on its own, and of the older updates paged back", async () => {
  const net = network();
  const author = node(net, { name: "author" }), reader = node(net, { name: "reader" });
  for (let i = 0; i < 10; i++) await publish(author, [{ thread: null, body: enc("t" + i) }]);
  const A = await idOf(author), held = async () => (await reader.store.lanes(CTX)).length;
  clean(await reader.store.sync([author.key], CTX, "logs", { tail: 3 }));
  assert.equal(await held(), 0);
  await sync(reader, author, "all");
  assert.equal(await held(), 3);
  assert.equal(await reader.store.older(author.key, A, CTX, null, 7), 7);
  await sync(reader, author, "all");
  assert.equal(await held(), 10);
  assert.deepEqual(await everything(reader, A), await everything(author, A));
});

test("random threads and partial peers: every lane held is as its update has it, never goes back, and the author brings it up", async () => {
  let r = 99;
  const pick = (n) => (r = (Math.imul(r, 1103515245) + 12345) >>> 0) % n;
  let syncs = 0, moved = 0, lagged = 0;
  for (let world = 0; world < 20; world++) {
    const net = network();
    const alice = node(net, { name: "alice" }), A = await idOf(alice);
    const peers = [0, 1, 2].map((i) => node(net, { name: "peer " + i }));
    const threads = [], counts = [];      // counts[i]: thread hex -> count after update i
    const now = new Map();
    const record = (t) => now.set(hex(t), (now.get(hex(t)) ?? 0) + 1);
    for (let i = 0; i < 4; i++) {
      const t = (await publish(alice, [{ thread: null, body: enc("start " + i) }])).posts[0].thread;
      threads.push(t);
      record(t);
    }
    // Each wants some threads, and asks for some of those each time.
    const wants = peers.map(() => threads.filter(() => pick(3)));
    for (let step = 0; step < 40; step++) {
      if (pick(3) === 0) {
        const which = [...new Set([threads[pick(4)], threads[pick(4)]])];
        await publish(alice, which.map((t) => ({ thread: t, body: enc("x" + step) })));
        which.forEach(record);
        continue;
      }
      const i = pick(3), j = pick(4);
      const ask = wants[i].filter(() => pick(3));
      if (j === i || !ask.length) continue;
      const before = await peers[i].store.lanes(CTX);
      clean(await peers[i].store.sync([(j === 3 ? alice : peers[j]).key], CTX, ask));
      syncs++;
      for (const l of await peers[i].store.lanes(CTX)) {
        const what = "world " + world + " step " + step;
        assert.equal(l.end, l.count, what + ": a lane not whole to its count");
        assert.equal(await heldOf(peers[i], A, l.thread), l.count, what);
        const was = before.find((x) => hex(x.thread) === hex(l.thread));
        assert.ok(!was || l.count >= was.count, what + ": a lane went back");
        if (was && l.count > was.count && j !== 3) moved++;
        if (l.latest > l.count) lagged++;
        if (j === 3 && ask.some((t) => hex(t) === hex(l.thread))) assert.equal(l.count, now.get(hex(l.thread)), what + ": not caught up from the author");
      }
    }
  }
  assert.ok(syncs > 200 && moved > 10 && lagged > 20, [syncs, "syncs", moved, "moved on by a peer not the author", lagged, "seen behind"].join(" "));
});

test("nothing a peer makes up is kept", async () => {
  const net = network();
  const author = node(net, { name: "author" }), other = node(net, { name: "other" });
  const { posts } = await publish(author, [{ thread: null, body: enc("hello") }]);
  const T = posts[0].thread, A = await idOf(author);
  await publish(other, [{ thread: T, body: enc("hi") }]);
  /** A reader given `author`'s answer with the byte at `at` (from the end if negative) changed. */
  const given = async (at) => {
    const reader = node(net, { name: "reader " + at });
    net.rewrite = (answer) => { const out = Uint8Array.from(answer); out[at < 0 ? out.length + at : at] ^= 1; return out; };
    const r = await reader.store.sync([author.key], CTX, [T]);
    net.rewrite = null;
    return { r, reader };
  };
  // The reply: more u8, trees u16, then whether the root is sent, u8, and the root: author 32,
  // ref 4, count 4, top 32, closes 40, then the signature; at its end the lane's last post,
  // then the count of hashes after it.
  for (const [what, at] of [["the author", 4], ["the count", 4 + 38], ["the top", 4 + 50], ["what it closes", 4 + 80],
    ["the signature", 4 + 200], ["a post", -2], ["the hashes after", -1]]) {
    const { r, reader } = await given(at);
    assert.ok(r.faults.length, what + " is refused");
    assert.equal((await reader.store.posts(A, CTX)).length, 0, what);
  }
  assert.equal((await given(0)).r.faults.length, 0, "the answer as it was is taken");
});

test("a root's log must advance by an update, however its hashes are given", async () => {
  const net = network();
  const liar = node(net, { name: "liar", patch: [
    "          log = await pieceOf(held, from, N, room - used);",
    "          log = { cut: false, bytes: concat([u32(from), u8(0), u32(0), ...hashes([t.root.top])]) };",
  ] });
  await publish(liar, [{ thread: null, body: enc("one") }]);
  const reader = node(net, { name: "reader" });
  const r = await reader.store.sync([liar.key], CTX, "all");
  assert.deepEqual(r.faults, []);
  assert.deepEqual(await reader.store.logs(CTX), []);
});

test("an answer that only names the tree is held to the root the reader has", async () => {
  const net = network();
  const author = node(net, { name: "author" });
  const T = (await publish(author, [{ thread: null, body: enc("hello") }])).posts[0].thread;
  const A = await idOf(author);
  /** A reader holding the log, given the lane with the byte at `at` (from the end if
   *  negative) of the answer changed. */
  const given = async (at) => {
    const reader = node(net, { name: "named " + at });
    clean(await reader.store.sync([author.key], CTX, "logs"));
    net.rewrite = (answer) => {
      const out = Uint8Array.from(answer);
      out[at < 0 ? out.length + at : at] ^= 1;
      return out;
    };
    const r = await reader.store.sync([author.key], CTX, [T]);
    net.rewrite = null;
    return { r, reader };
  };
  // The reply: more u8, trees u16, the root not sent, u8, then the tree: author 32, ref 4.
  const changed = [["the author", 4], ["the ref", 4 + 34], ["a post", -2],
    ["the hashes after", -1]];
  for (const [what, at] of changed) {
    const { reader } = await given(at);
    assert.equal((await reader.store.posts(A, CTX)).length, 0, what);
  }
  const reader = node(net, { name: "named" });
  clean(await reader.store.sync([author.key], CTX, "logs"));
  const m = await measured(net, reader, () => sync(reader, author, [T]));
  assert.deepEqual([m.sigs, (await reader.store.posts(A, CTX)).length], [0, 1]);
  assert.ok(m.got < 1000, `${m.got} bytes: the lane, and not the root again`);
});

test("posts that do not build the signed lane are refused: a peer cannot reorder or leave out", async () => {
  const net = network();
  const author = node(net, { name: "author" }), holder = node(net, { name: "holder" }), reader = node(net, { name: "reader" });
  const T = (await publish(author, [{ thread: null, body: enc("one") }, { thread: "previous", body: enc("two") }, { thread: "previous", body: enc("three") }])).posts[0].thread;
  const A = await idOf(author);
  await sync(holder, author, [T]);
  const key = laneFile(holder, A, T), file = Uint8Array.from(holder.fs.get(key));
  const [one, two, three] = rowsOf(holder, A, T), both = file.subarray(282, 314);  // their node
  holder.fs.put(key, Uint8Array.from([...one, ...three, ...both, ...two]));
  const r = await reader.store.sync([holder.key], CTX, [T]);
  assert.match(r.faults[0]?.why ?? "", /do not build the signed lane/);
  assert.equal((await reader.store.posts(A, CTX)).length, 0);
});

test("a post whose id is not its fields' is refused, even under its author's signature", async () => {
  const net = network();
  const liar = node(net, { name: "liar", patch: ["post.set(await idOf(me.id, thread ?? ZERO32, post), 8);", "post.set(await sha256([post]), 8);"] });
  const reader = node(net, { name: "reader" });
  const T = (await publish(liar, [{ thread: null, body: enc("any link could be made to mean this") }])).posts[0].thread;
  const r = await reader.store.sync([liar.key], CTX, [T]);
  assert.match(r.faults[0]?.why ?? "", /does not match its id/);
  assert.equal((await reader.store.posts(await idOf(liar), CTX)).length, 0);
});

test("a context is served only to those the app lets read it", async () => {
  const net = network();
  const allowed = new Set();
  const owner = node(net, { name: "owner", mayRead: (self, peer) => allowed.has(hex(peer)) });
  const ctx = enc("circle");
  const T = (await publish(owner, [{ thread: null, body: enc("members only") }], ctx)).posts[0].thread;
  const member = node(net, { name: "member" }), outsider = node(net, { name: "outsider" });
  allowed.add(hex(member.key));
  await sync(outsider, owner, [T], ctx);
  await sync(outsider, owner, "all", ctx);
  assert.deepEqual(await outsider.store.list(owner.key, null), []);
  assert.deepEqual(await outsider.store.authors(ctx), []);
  await assert.rejects(outsider.store.older(owner.key, await idOf(owner), ctx, T, 10).then((n) => { if (!n) throw new Error("nothing"); }), /nothing/);
  await sync(member, owner, [T], ctx);
  assert.equal((await member.store.posts(await idOf(owner), ctx)).length, 1);
  assert.equal((await member.store.list(owner.key, null)).length, 2, "the tree's log and its lane");
});

test("a push says which threads have something new, and the holder syncs them", async () => {
  const net = network();
  const alice = node(net, { name: "alice" }), holder = node(net, { name: "holder" });
  const T = (await publish(alice, [{ thread: null, body: enc("one") }])).posts[0].thread;
  await sync(holder, alice, [T]);
  await publish(alice, [{ thread: T, body: enc("two") }]);
  await alice.store.push([holder.key], CTX, [T]);
  await wait(async () => (await holder.store.posts(await idOf(alice), CTX)).length === 2, "the push");
});

test("a thread started as a context's own id, as a circle is", async () => {
  const net = network();
  const ann = node(net, { name: "ann" }), bob = node(net, { name: "bob" });
  const list = enc("list"), accept = enc("accept");
  for (const b of [list, accept]) bodies.set(hex(sha(b)), dec(b));
  const { context, posts } = await ann.store.create({ kind: 0, body: list }, [{ kind: 1, body: accept }]);
  assert.equal(hex(posts[0].thread), hex(context));
  assert.deepEqual(posts.map((p) => hex(p.bodyHash)), [hex(sha(list)), hex(sha(accept))]);
  await sync(bob, ann, [context], context);
  assert.deepEqual(await texts(bob, await idOf(ann), context, context), ["list", "accept"]);
});
