// blobstore between nodes: bytes named by their hash, kept for a context, served to its
// readers, fetched from peers, and held for good or in a cache.
//
//   node --test assembly/blobstore/test/blobs.test.mjs
//
// The nodes run the driver over seedkernel's own fs and identity handlers
// (test/guest-harness.mjs), beside threadstore's, under one protocol, as an app runs them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { network, node, hex, sha } from "../../../test/guest-harness.mjs";

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);
const CTX = enc("a space"), OTHER = enc("another");
const blob = (s) => ({ bytes: enc(s), hash: sha(enc(s)) });
const held = (n, ctx, b) => n.blobs.get(ctx, b.hash).then((x) => x && dec(x));
const got = (map, b) => map.get(hex(b.hash)) && dec(map.get(hex(b.hash)));

/** What `read()` cost: round trips, and bytes received. */
async function measured(net, read) {
  const s = { ...net.stats };
  const r = await read();
  return { r, trips: net.stats.frames - s.frames, got: net.stats.received - s.received };
}

test("a blob is kept only when its bytes are its hash's, and only for the context it is kept for", async () => {
  const net = network();
  const n = node(net, { name: "n" });
  const a = blob("a body");
  assert.equal(await n.blobs.keep(CTX, a.hash, enc("not it")), false);
  assert.equal(await held(n, CTX, a), null);
  assert.equal(await n.blobs.keep(CTX, a.hash, a.bytes), true);
  assert.equal(await held(n, CTX, a), "a body");
  assert.equal(await held(n, OTHER, a), null, "held for one context, not for another");
  assert.equal(await n.blobs.keep(new Uint8Array(0), a.hash, a.bytes), true);
  assert.equal(await held(n, new Uint8Array(0), a), "a body", "the empty context is one too");
});

test("a blob is served only for a context the peer may read, and as nothing when not held", async () => {
  const net = network();
  const allowed = new Set();
  const owner = node(net, { name: "owner", mayRead: (self, peer) => allowed.has(hex(peer)) });
  const member = node(net, { name: "member" }), outsider = node(net, { name: "outsider" });
  allowed.add(hex(member.key));
  const a = blob("members only"), b = blob("never kept");
  await owner.blobs.keep(CTX, a.hash, a.bytes, true);
  assert.equal((await outsider.blobs.ask(owner.key, CTX, [a.hash])).size, 0);
  assert.equal(got(await member.blobs.ask(owner.key, CTX, [a.hash, b.hash]), a), "members only");
  assert.equal((await member.blobs.ask(owner.key, OTHER, [a.hash])).size, 0, "a blob is served for the context it is held for");
  assert.equal(await held(member, CTX, a), null, "asking keeps nothing");
});

test("fetch answers those held, and asks peers in turn for the rest, keeping what checks", async () => {
  const net = network();
  const reader = node(net, { name: "reader" }), one = node(net, { name: "one" }), two = node(net, { name: "two" });
  const [a, b, c, d] = ["a", "b", "c", "d"].map(blob);
  await reader.blobs.keep(CTX, a.hash, a.bytes);
  await one.blobs.keep(CTX, b.hash, b.bytes);
  for (const x of [b, c]) await two.blobs.keep(CTX, x.hash, x.bytes);
  const m = await measured(net, () => reader.blobs.fetch([one.key, two.key], CTX, [a, b, c, d].map((x) => x.hash)));
  assert.deepEqual([a, b, c, d].map((x) => got(m.r, x)), ["a", "b", "c", undefined], "d nobody had");
  // An answer cut at 1 MiB and one without what was asked look alike: a peer that sent some is
  // asked again for the rest, once.
  assert.equal(m.trips, 4, "one, then one again; two for what one had not, then two again");
  for (const x of [a, b, c]) assert.equal(await held(reader, CTX, x), dec(x.bytes));
  // A peer that answers with other bytes is not believed.
  net.rewrite = (reply) => { const out = Uint8Array.from(reply); out[out.length - 1] ^= 1; return out; };
  const e = blob("e");
  await one.blobs.keep(CTX, e.hash, e.bytes);
  assert.equal((await reader.blobs.fetch([one.key], CTX, [e.hash])).size, 0);
  net.rewrite = null;
  assert.equal(await held(reader, CTX, e), null);
  assert.equal(got(await reader.blobs.fetch([one.key], CTX, [e.hash]), e), "e");
});

test("goal post: the bodies of a thread's 8 posts, in one round trip", async () => {
  const net = network();
  const hub = node(net, { name: "hub" }), reader = node(net, { name: "reader" });
  const bodies = Array.from({ length: 8 }, (_, i) => blob(`${i} `.padEnd(240, "x")));
  for (const x of bodies) await hub.blobs.keep(CTX, x.hash, x.bytes, true);
  const m = await measured(net, () => reader.blobs.fetch([hub.key], CTX, bodies.map((x) => x.hash), { pinned: true }));
  assert.equal(m.r.size, 8);
  // [ok]: then per body [length u32][bytes]
  assert.deepEqual([m.trips, m.got], [1, 8 * (4 + 240)]);
});

test("an answer that would pass 1 MiB is cut, and what is left is asked for again", async () => {
  const net = network();
  const holder = node(net, { name: "holder" }), reader = node(net, { name: "reader" });
  const big = [1, 2, 3].map((i) => { const bytes = new Uint8Array(400_000).fill(i); return { bytes, hash: sha(bytes) }; });
  for (const x of big) await holder.blobs.keep(CTX, x.hash, x.bytes, true);
  const m = await measured(net, () => reader.blobs.fetch([holder.key], CTX, big.map((x) => x.hash), { pinned: true }));
  assert.equal(m.r.size, 3);
  assert.equal(m.trips, 2);
  assert.ok(big.every((x) => m.r.get(hex(x.hash))[0] === x.bytes[0]));
});

test("a blob pinned nowhere is in a cache of those kept last, and the oldest go first", async () => {
  let clock = 1_000_000;
  const net = network();
  const n = node(net, { name: "n", blobs: { cacheBytes: 3000, now: () => clock } });
  const kb = (i) => { const bytes = new Uint8Array(1000).fill(i); return { bytes, hash: sha(bytes) }; };
  const [a, b, c, d] = [1, 2, 3, 4].map(kb);
  const has = async (x) => !!(await n.blobs.get(CTX, x.hash));
  for (const x of [a, b, c]) { await n.blobs.keep(CTX, x.hash, x.bytes); clock += 1000; }
  assert.deepEqual(await Promise.all([a, b, c].map(has)), [true, true, true]);
  await n.blobs.keep(CTX, d.hash, d.bytes);
  assert.deepEqual(await Promise.all([a, b, c, d].map(has)), [false, true, true, true], "the oldest went");
  // Pinned, a blob leaves the cache and stays whatever comes; unpinned, it is the newest.
  await n.blobs.pin(CTX, b.hash);
  assert.equal(await n.blobs.pinned(CTX, b.hash), true);
  assert.equal(await n.blobs.pinned(CTX, c.hash), false);
  await n.blobs.keep(OTHER, a.hash, a.bytes, true);
  const listed = (await n.blobs.list(CTX)).sort();
  assert.deepEqual(listed, [b, c, d].map((x) => hex(x.hash)).sort(), "pinned or not");
  for (const i of [5, 6, 7, 8]) { clock += 1000; const x = kb(i); await n.blobs.keep(CTX, x.hash, x.bytes); }
  assert.deepEqual(await Promise.all([b, c, d].map(has)), [true, false, false]);
  clock += 1000;
  await n.blobs.pin(CTX, b.hash, false);
  clock += 1000;
  const x = kb(9);
  await n.blobs.keep(CTX, x.hash, x.bytes);
  assert.equal(await has(b), true, "back in the cache as kept now");
  // The cache is read again from storage after a restart.
  n.blobs = n.Blobs.open({ cacheBytes: 3000, now: () => clock });
  clock += 1000;
  const y = kb(10);
  await n.blobs.keep(CTX, y.hash, y.bytes);
  assert.equal(n.fs.list("forum.xu.").length, 3);
});

test("blobs kept at once after a restart are counted once, and none is dropped early", async () => {
  const net = network(), blobs = { cacheBytes: 80 };
  const n = node(net, { name: "n", blobs });
  const all = [0, 1, 2, 3, 4, 5].map((i) => blob(String(i).padEnd(10, "x")));
  for (const x of all) await n.blobs.keep(CTX, x.hash, x.bytes);
  const again = n.Blobs.open(blobs);
  await Promise.all(all.map((x) => again.keep(CTX, x.hash, x.bytes)));
  const left = await Promise.all(all.map((x) => held(n, CTX, x)));
  assert.deepEqual(left, all.map((x) => dec(x.bytes)));
});

test("a blob is found past the most that one request asks for", async () => {
  const net = network();
  const holder = node(net, { name: "holder" }), reader = node(net, { name: "reader" });
  const last = blob("the last");
  await holder.blobs.keep(CTX, last.hash, last.bytes);
  const others = Array.from({ length: 2500 }, (_, i) => sha(enc(`not held ${i}`)));
  const hashes = [...others, last.hash];
  const m = await measured(net, () => reader.blobs.fetch([holder.key], CTX, hashes));
  assert.equal(got(m.r, last), "the last");
  assert.equal(m.trips, 4, "1,024 at a time, and once more where some came");
});

test("one context pinning a blob holds it for every context it is kept for", async () => {
  const net = network();
  const n = node(net, { name: "n", blobs: { cacheBytes: 0 } });
  const a = blob("shared");
  await n.blobs.keep(CTX, a.hash, a.bytes, true);
  await n.blobs.keep(OTHER, a.hash, a.bytes);
  assert.equal(await held(n, OTHER, a), "shared", "pinned in one, so out of the cache");
  await n.blobs.pin(CTX, a.hash, false);
  assert.equal(await held(n, OTHER, a), null, "pinned nowhere, and the cache holds nothing");
  assert.equal(await held(n, CTX, a), null);
});

test("a context that drops a blob holds it no longer, and it goes once none does", async () => {
  const net = network();
  const n = node(net, { name: "n" });
  const a = blob("deleted");
  await n.blobs.keep(CTX, a.hash, a.bytes, true);
  await n.blobs.keep(OTHER, a.hash, a.bytes, true);
  await n.blobs.drop(CTX, a.hash);
  assert.deepEqual([await held(n, CTX, a), await held(n, OTHER, a)], [null, "deleted"]);
  await n.blobs.drop(OTHER, a.hash);
  assert.deepEqual(n.fs.list("forum.x"), [], "nothing of it is left");
});

test("a malformed request gets nothing", async () => {
  const net = network();
  const n = node(net, { name: "n" });
  assert.deepEqual(await n.blobs.onFrame(n.key, Uint8Array.of(5, 1)), new Uint8Array(0));
  assert.deepEqual(await n.blobs.onFrame(n.key, "no bytes"), new Uint8Array(0));
});
