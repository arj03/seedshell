// Persona's part in each app (guest-lib/persona-restore.js), run in-process on threadstore, with a
// stand-in for persona that says which keys are retired and how far their logs count: all count the
// same of a retired device's log, a cut is for everyone, another version is kept on the side, and
// nothing is lost if it crashes meanwhile.
//
//   node --test test/persona-restore.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { network, node, hex, sha, crashAt } from "./guest-harness.mjs";

const enc = (s) => new TextEncoder().encode(s);
const CTX = new Uint8Array(0);
// Every body any node wrote, by hash.
const bodies = new Map();
const textOf = (p) => (p.blen ? bodies.get(hex(p.bodyHash)) ?? null : "");
const publish = (n, items, ctx = CTX) => {
  for (const i of items) if (i.body?.length) bodies.set(hex(sha(i.body)), new TextDecoder().decode(i.body));
  return n.store.publish(ctx, items);
};
const link = (net, ...nodes) => { for (const n of nodes) net.nodes.set(hex(n.key), n); };
const unlink = (net, ...nodes) => { for (const n of nodes) net.nodes.delete(hex(n.key)); };
const sync = async (n, from, threads, options) => {
  const r = await n.store.sync([from.key], CTX, threads, options);
  assert.deepEqual(r.faults.map((f) => f.why), [], `${n.name} from ${from.name}`);
};
const say = (who, T, text) => publish(who, [{ thread: T, body: enc(text) }]);
/** Start a thread of `n` posts, "<name> 1" on. */
async function thread(who, name, n = 1) {
  const T = (await publish(who, [{ thread: null, body: enc(`${name} 1`) }])).posts[0].thread;
  for (let i = 2; i <= n; i++) await say(who, T, `${name} ${i}`);
  return T;
}

/** A key's name, as threadstore has it. */
const refOf = (n) => n.toString(16).padStart(16, "0");

/** One author, `P`, whose keys go by number, and a maker of nodes: one signs with the key
 *  `become` gives it. `retired` has, for a key that signs no more, how far its logs count, which
 *  `retire` says as node `n` has them, or as `cuts`. */
function author() {
  const net = network(), P = sha(enc("an author")), keys = new Map(), nodes = new Map();
  const retired = new Map(), num = (ref) => parseInt(ref, 16);
  const names = (self) => ({
    async self() {
      const n = nodes.get(self)?.has;
      return n === undefined ? n : { id: P, ref: refOf(n), key: keys.get(n) };
    },
    async keyOf(id, ref) { return keys.has(num(ref)) ? { key: keys.get(num(ref)) } : null; },
    async admit(id, ref) { return !retired.has(num(ref)); },
    async ends(groups) {
      return groups.map(([, , refs]) =>
        Object.fromEntries(refs.map((ref) => [ref, retired.get(num(ref)) ?? null])));
    },
    async mine() {
      const { has, held } = nodes.get(self) ?? {};
      const asked = [...retired.keys()].filter((n) => n !== has).map(refOf);
      return has ? { id: P, ref: refOf(has), held, why: "not yet",
        asked: held ? [...asked, refOf(has)] : asked } : null;
    },
    async logs(all) { nodes.get(self).logs = all; },
    async found(all) {
      const me = nodes.get(self), had = me.versions;
      me.versions = all.map((f) => ({ posts: [], ...had.find((v) => v.top === f.top), ...f }));
      return me.versions.map((v) => (v.whole ? -1 : v.posts.length));
    },
    async page(top, posts, last) {
      const v = nodes.get(self).versions.find((v) => v.top === top);
      v.posts.unshift(...posts);
      v.whole = last;
      return last ? -1 : v.posts.length;
    },
  });
  const make = (name, seed = name) => node(net, { name, seed: sha(enc(seed)), names,
    restores: true, describe: textOf });
  const become = async (n, has) => {
    keys.set(has, await n.host.call("identity/hybrid-key", new Uint8Array(0)));
    nodes.set(n, { has, held: false, versions: [], logs: [], get found() {
      return [...Map.groupBy(this.versions, (v) => v.log)].map(([log, versions]) => ({ log, versions }));
    } });
    return nodes.get(n);
  };
  const retire = async (n, key, cuts = {}) => {
    await n.store.review();
    const logs = retired.get(key) ?? nodes.get(n).logs.filter((l) => num(l.ref) === key);
    const all = new Map([...logs, ...Object.values(cuts)].map((l) => [l.log, l]));
    retired.set(key, [...all.values()].map(({ log, count, top }) => ({ log, count, top })));
    return await n.store.review();
  };
  /** The author, on `n`, retires `key` again from after the post `last` on, or with null from the
   *  first, in the first version of its log here, or the one `pick` takes. */
  const cut = async (n, key, last, pick = (v) => v[0]) => {
    const cuts = {};
    for (const { log, versions } of nodes.get(n).found) {
      const { end, top, posts } = pick(versions);
      const next = posts[posts.findIndex((p) => p.text === last) + 1];
      cuts[log] = next ? { log, count: next.count - 1, top: next.before } : { log, count: end, top };
    }
    return await retire(n, key, cuts);
  };
  const shown = async (n) => (await n.store.posts(P, CTX)).map(textOf).sort();
  const found = (n) => nodes.get(n).found;
  return { net, P, make, become, retire, cut, shown, found, retired };
}
const onSide = (n) => n.fs.list("forum.side.t.").length;
/** Sync `n` from `from`, whatever it refuses. */
const take = (n, from) => n.store.sync([from.key], CTX, "all");

test("two devices write at once; one is retired: all count the same of its posts", async () => {
  const { make, become, retire, shown } = author();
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
  await retire(laptop, 2);
  await say(phone, T, "thief");
  // Bob is new: he meets the thief first, and then the laptop, and hands on what he has.
  for (const from of [phone, laptop]) await sync(bob, from, "all");
  await sync(late, bob, "all");
  await say(phone, T, "thief 2");
  for (const n of [bob, late, laptop, ahead]) {
    for (const from of [phone, laptop]) await take(n, from);
    assert.deepEqual(await shown(n), ["laptop 1", "phone 1", "phone 2"], n.name);
  }
  // Where it goes in one context says nothing of another. One it does not name is not counted, and
  // however much the thief writes there, Bob keeps none of it.
  const before = bob.fs.list("forum.").length;
  for (const text of ["elsewhere", "elsewhere 2"]) {
    await publish(phone, [{ thread: null, body: enc(text) }], enc("other"));
    await bob.store.sync([phone.key], enc("other"), "all");
    assert.equal((await bob.store.posts(null, enc("other"))).length, 0);
    assert.deepEqual([bob.fs.list("forum.").length, onSide(bob)], [before, 0]);
  }
  // The laptop meets who has more, and its user counts that too.
  await laptop.store.review([ahead.key]);
  assert.deepEqual(await shown(laptop), ["laptop 1", "phone 1", "phone 2"], "not before that");
  await retire(laptop, 2, {});
});

/** A thief with the phone writes among its author's posts in T and starts X, and `reader` has it
 *  all. The laptop retires the phone, and cuts its posts from the thief's first on. */
async function robbed() {
  const w = author(), { make, become, retire, cut } = w;
  const [laptop, phone, reader, late] = ["laptop", "phone", "reader", "late"].map((n) => make(n));
  await become(laptop, 1);
  await become(phone, 2);
  const T = await thread(phone, "T", 2);
  await thread(phone, "U");
  await say(phone, T, "thief 1");
  await thread(phone, "thief X");
  for (const n of [laptop, reader]) await sync(n, phone, "all");
  await say(laptop, T, "laptop 1");
  await sync(reader, laptop, "all");
  await retire(laptop, 2);
  assert.equal((await w.shown(reader)).length, 6, "retired as it is, all stays");
  await cut(laptop, 2, "U 1");
  return { ...w, laptop, phone, reader, late, T };
}
const MINE = ["T 1", "T 2", "U 1", "laptop 1"];

test("one who has a part of a retired log shows what counts there, and nothing past that", async () => {
  // The phone writes in two threads by turns, once two posts under one signature, and is cut
  // after each post, whoever has its log from wherever on, with nobody there who has more.
  const cases = [1, 2, 3, 4, 5, 6, 7, 8].flatMap((last) => [1, 3, 5, 7, 0].flatMap((tail) =>
    ["first", "after"].map((lanes) => ({ last, tail, lanes }))));
  for (const { last, tail, lanes } of cases) {
    const { net, make, become, retire, retired, shown } = author();
    const [laptop, phone, bob, late] = ["laptop", "phone", "bob", "late"].map((n) => make(n));
    await become(laptop, 1);
    await become(phone, 2);
    const T = await thread(phone, "T"), U = await thread(phone, "U");
    // Bob has the threads as they were then, with no log, or takes all once it is written.
    if (lanes === "first") await sync(bob, phone, [T, U]);
    await say(phone, T, "T 2");
    await publish(phone, ["U 2", "U 3"].map((s) => ({ thread: U, body: enc(s) })));
    for (const [t, text] of [[T, "T 3"], [U, "U 4"], [T, "T 4"]]) await say(phone, t, text);
    await take(laptop, phone);
    await sync(bob, phone, "all", { tail });
    const [h] = (await phone.store.heads(CTX)), { posts } = await phone.store.signedPosts(h);
    const text = new Map([...bodies]), said = (p) => text.get(hex(p.bodyHash));
    const top = (n) => phone.store.topAt(h, n), log = await top(1);
    await retire(laptop, 2);
    const count = posts[last - 1].count;
    // The retire names a log of the phone's in another place too, which this is not.
    const other = { log: hex(sha(enc("other"))), count: 3, top: hex(sha(enc("its top"))) };
    retired.set(2, [other, { log, count, top: await top(count) }]);
    const right = posts.filter((p) => p.count <= count).map(said).sort();
    const at = `cut after ${last}, tail ${tail}, lanes ${lanes}`;
    unlink(net, phone, laptop);
    for (const [n, from] of [[bob, null], [late, bob]]) {
      if (from) await n.store.sync([from.key], CTX, "all", { tail });
      await n.store.review();
      const is = await shown(n), more = is.filter((s) => !right.includes(s));
      assert.deepEqual(more, [], `${at}: ${n.name} shows what does not count`);
      const [{ start }] = await n.store.logs(CTX);
      if (!start) assert.deepEqual(is, right, `${at}: ${n.name} has the whole log`);
      if (count < 7) continue;
      const has = (await n.store.lanes(CTX)).reduce((sum, l) => sum + l.end - l.start, 0);
      assert.equal(is.length, has, `${at}: ${n.name} shows all it has`);
    }
    // And all of it, once there is one again who has the log, which is then read from its start.
    link(net, laptop);
    for (const n of [bob, late]) {
      await n.store.sync([laptop.key], CTX, "logs", { tail });
      assert.equal((await n.store.logs(CTX))[0].start, 0, `${at}: ${n.name} has all of the log`);
      await n.store.sync([laptop.key], CTX, "all");
      assert.deepEqual(await shown(n), right, `${at}: ${n.name} in the end`);
    }
  }
});

test("a stolen device cut from some post on: the rest is gone for everyone, at once", async () => {
  const w = await robbed(), { net, laptop, phone, reader, late, T, retired } = w;
  for (const n of [reader, laptop]) assert.deepEqual(await w.shown(n), MINE, n.name);
  reader.store = reader.open();
  unlink(net, laptop);
  await sync(late, reader, "all");
  await say(phone, T, "thief 2");
  for (const n of [reader, late]) {
    await take(n, phone);
    assert.deepEqual(await w.shown(n), MINE, n.name);
  }
  // Had a thief said so, all is there again once that is undone.
  retired.delete(2);
  assert.equal((await w.shown(reader)).length, 6);
});

test("a log taken to look at, which counts, is kept as any other once it does not", async () => {
  const { make, become, retire, retired, shown } = author();
  const [laptop, phone, bob] = ["laptop", "phone", "bob"].map((n) => make(n));
  await become(laptop, 1);
  await become(phone, 2);
  await thread(phone, "T");
  await sync(laptop, phone, "all");
  await retire(laptop, 2);
  await sync(bob, laptop, "all");
  assert.deepEqual(await shown(bob), ["T 1"]);
  // A thief retires it once more, and names nothing.
  const said = retired.get(2);
  retired.set(2, []);
  const aside = async () => (await bob.store.aside(CTX)).map(textOf);
  assert.deepEqual([await shown(bob), await aside()], [[], ["T 1"]], "about to go there");
  await bob.store.review();
  assert.deepEqual([await shown(bob), await aside(), onSide(bob)], [[], ["T 1"], 1]);
  retired.set(2, said);
  await bob.store.review();
  assert.deepEqual([await shown(bob), await aside(), onSide(bob)], [["T 1"], [], 0]);
});

test("what a retired device posted is told a page at a time, and the next time on from there", async () => {
  const { make, become, retire, cut, shown, found } = author(), [laptop, phone] = [make("laptop"), make("phone")];
  await become(laptop, 1);
  await become(phone, 2);
  const T = await thread(phone, "T", 2), want = ["T 1", "T 2"];
  for (let i = 1; i <= 448; i++) {
    want.push(`thief ${i}`);
    await say(phone, T, want.at(-1));
  }
  await sync(laptop, phone, "all");
  // A guest that is slow: a page takes it most of the time there is.
  const { now } = Date, told = [];
  let late = 0;
  Date.now = () => now() + (late += 400);
  try {
    await retire(laptop, 2);
    for (let v; !(v = found(laptop)[0].versions[0]).whole;) {
      told.push(v.posts.length);
      assert.deepEqual(v.posts.map((p) => p.text), want.slice(-v.posts.length), "the last ones, in order");
      await laptop.store.review();
    }
  } finally {
    Date.now = now;
  }
  assert.ok(told.length > 1, `told ${told}`);
  assert.deepEqual(found(laptop)[0].versions[0].posts.map((p) => p.text), want);
  await cut(laptop, 2, "T 2");
  assert.deepEqual(await shown(laptop), ["T 1", "T 2"]);
});

/** Two copies of one device, `a` and `b`, that wrote `as` and `bs` while apart, and `ra` and `rb`
 *  that have one each. "U" starts a thread. */
async function twoVersions(as, bs) {
  const w = author(), { net, make, become } = w, a = make("a", "device");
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
  return { ...w, ra, rb, next, late, me: await become(next, 2) };
}

test("two versions of a key's posts: the author sees both, and the one picked is everybody's", async () => {
  for (const [as, bs] of [[["A"], ["B"]], [["A", "A 2"], ["U"]], [["U"], ["B", "B 2"]], [["A"], []]]) {
    for (const which of [0, 1]) {
      const { ra, rb, next, late, me, retire, cut, shown } = await twoVersions(as, bs);
      const chosen = bs.length ? [ra, rb][which] : ra, what = `${as} | ${bs}: ${which}`;
      const want = await shown(chosen);
      await next.store.review([ra.key]);
      await retire(next, 1);
      await next.store.review([ra.key, rb.key]);
      const [{ versions }] = me.found, last = (v) => v.posts.at(-1).text;
      assert.equal(versions.length, bs.length ? 2 : 1, what);
      const mine = [as, bs][bs.length ? which : 0].at(-1);
      const pick = (vs) => vs.find((v) => last(v) === (mine === "U" ? "U 1" : mine));
      await cut(next, 1, last(pick(versions)), pick);
      await next.store.review([ra.key, rb.key]);
      for (const n of [next, ra, rb, late]) {
        await n.store.review();
        for (const from of [ra, rb, next]) if (n !== from) await take(n, from);
        await n.store.review([ra.key, rb.key]);
        assert.deepEqual(await shown(n), want, `${what}, ${n.name}`);
      }
    }
  }
});

test("a version whose holder fell asleep as it was compared is seen at the next review", async () => {
  let asked = 1;
  for (let dropped = true; dropped; asked++) {
    const { net, ra, rb, next, me, retire } = await twoVersions(["A"], ["B"]);
    await next.store.review([ra.key]);
    await retire(next, 1);
    let n = 0;
    dropped = false;
    net.tamper = (frame, to) => {
      if (to !== rb || ++n !== asked) return frame;
      dropped = true;
      throw new Error("no answer");
    };
    await next.store.review([rb.key]).catch(() => {});
    net.tamper = null;
    await next.store.review([rb.key]);
    assert.equal(me.found[0].versions.length, 2, `request ${asked}`);
  }
  assert.ok(asked > 3, "each of its requests was dropped in turn");
});

test("a crash between any two writes as one version takes the place of another loses neither", async () => {
  let dies = 1;
  for (let died = true; died; dies++) {
    const { ra, rb, next, late, retired, retire, shown } = await twoVersions(["A"], ["B"]);
    const [as, bs] = [await shown(ra), await shown(rb)];
    await next.store.review([rb.key]);
    await retire(next, 1);
    const restart = crashAt(ra, dies);
    await ra.store.review([rb.key]).catch(() => {});
    ({ died } = ra);
    restart();
    await ra.store.review();
    await take(ra, rb);
    assert.deepEqual(await shown(ra), bs, `at write ${dies}`);
    // It was a thief who said so: what was there is there again.
    retired.delete(1);
    await ra.store.review();
    assert.deepEqual([await shown(ra), onSide(ra)], [as, 0], `undone, at write ${dies}`);
  }
  assert.ok(dies > 3, "the crash was reached");
});

test("an author on a new key writes at once, and gets back what peers have between them", async () => {
  const { net, make, become, retire, shown } = author();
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
  await become(next, 2);
  await say(next, T, "at once");
  for (const n of [stale, first, second]) await next.store.review([n.key]);
  await retire(next, 1);
  unlink(net, stale, first, second);
  await sync(late, next, "all");
  for (const n of [next, late]) assert.deepEqual(await shown(n), [...all, "at once"].sort(), n.name);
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
  await say(again, T, "T 3");
  await sync(late, again, "all");
  assert.deepEqual(await shown(late), ["T 1", "T 2", "T 3"]);
});
