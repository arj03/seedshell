// Which keys of a persona count, and how far the logs of a retired one: the files Persona
// ships, and no copy of what they do. The rule (assembly/persona-app/keys.js) has to agree
// with PERSONA.md, Which keys count, written out here a second time and slow, on every history
// a few devices can make in a few steps. Then long histories at random, on threadstore with
// guest-lib/persona-restore.js over it as the apps have it: devices and peers who have not
// heard of each other, and a thief who has one device or two, shows some another version of
// its logs, and signs anything with its key. In the end the owner retires it where it was
// stolen, and everyone counts the same: all that was the owner's, and nothing of the thief's.
//
//   node --test test/persona-keys.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { network, node, hex, sha } from "./guest-harness.mjs";
import { toHex } from "../browser/bytes.js";

const source = (path) => readFileSync(fileURLToPath(new URL(`../assembly/${path}`, import.meta.url)), "utf8");
const { judge, mayRetire, workOut, endsOf, retireOf, MAX_KEYS } = new Function("toHex", "ED",
  `${source("persona-app/keys.js")}
  return { judge, mayRetire, workOut, endsOf, retireOf, MAX_KEYS };`)(toHex, 32);
const { countOf } = new Function(`${source("guest-lib/persona-restore.js")} return Restore;`)();

const PHRASE = "0".repeat(16), TREE = "00000001" + "0".repeat(8);
const ROUNDS = +(process.env.ROUNDS ?? 10), STEPS = +(process.env.STEPS ?? 3);

let seed = 1;
const random = (n) => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return (seed >>> 8) % n;
};
const pick = (list) => list[random(list.length)];

// A log is a list of ids, and `says` what each says. A device has one about the persona, and one in
// each room. Ids are made as they are signed, so two logs with one id at a place agree up to there.
const ABOUT = "persona", ROOMS = ["room 1", "room 2", "room 3"], LOGS = [ABOUT, ...ROOMS];
let says = new Map();
/** Where the log `ids` is after `count` posts, as a retire says it. */
const upTo = (ids, count = ids.length) => ({ log: ids[0], count, top: count ? ids[count - 1] : null });
/** The log `ids`, as `countOf` takes it. */
const asLog = (ids) => ({ start: 0, end: ids.length, topAt: async (n) => (n ? ids[n - 1] : null) });
/** How much of it counts by `ends`. */
const believed = async (ends, ids) => ids.slice(0, (await countOf(ends, asLog(ids))) ?? 0);
/** The keys by the posts about the persona in `logs`, by ref, as the guest works them out. */
async function keysBy(logs) {
  const p = judge(null, new Map());
  await workOut(p, async () => {
    const said = new Map();
    for (const [ref, ids] of logs) {
      const ends = ref === PHRASE ? null : endsOf(p, [ref])[ref];
      if (ends !== undefined) said.set(ref, (await believed(ends, ids)).map((id) => says.get(id)));
    }
    return { trees: [TREE], said };
  });
  return p;
}

// ---- the rules as PERSONA.md has them ----------------------------------------------------------

/** `f`, worked out once for each thing it is asked of. */
const once = (f) => {
  const had = new Map();
  return (x) => {
    if (!had.has(x)) had.set(x, f(x));
    return had.get(x);
  };
};
/** Of the keys the posts in `logs` speak of, those that count: by ref, { level, end, posts },
 *  the retire that ends it, or null, and how many of its posts about the persona are
 *  believed. */
function asWritten(logs) {
  const all = [...logs].flatMap(([by, ids]) => ids.map((id, at) => ({ ...says.get(id), id, by, at })));
  const adds = new Map(all.filter((p) => p.key).map((p) => [p.ref, p]));
  // The phrase is at the top, and a key is one level below the one that added it.
  const place = once((ref) => (ref === PHRASE ? [] : [...place(adds.get(ref).by), adds.get(ref).at]));
  const isKey = (ref) => ref === PHRASE || (adds.has(ref) && isKey(adds.get(ref).by));
  const level = (ref) => place(ref).length;
  // Only a key on a level above can retire it, or one added in its place, from a level above
  // it.
  const inPlace = (by, ref) => {
    const old = by === PHRASE ? null : adds.get(by).over;
    return !!old && isKey(old) && level(by) <= level(old) && (old === ref || inPlace(old, ref));
  };
  const may = (by, ref) => isKey(by) && by !== ref && (level(by) < level(ref) || inPlace(by, ref));
  // A key counts once a key that counts added it, in a post that is believed.
  const counts = once((ref) => ref === PHRASE || (isKey(ref) && isBelieved(adds.get(ref))));
  const isBelieved = (p) => counts(p.by) && p.at < posts(p.by);
  // It can be retired again, and the last counts: of two made at once that of the highest key,
  // and of two as high the one added first.
  const highest = (a, b) => level(a.by) - level(b.by) || place(a.by).reduce((n, at, i) => n || at - place(b.by)[i], 0) || a.at - b.at;
  const end = once((ref) => {
    const words = all.filter((p) => p.whom === ref && may(p.by, ref) && isBelieved(p));
    return words.filter((p) => !words.some((q) => q.names.includes(p.id))).sort(highest)[0] ?? null;
  });
  // Of a retired key, only the posts up to its end are believed.
  const posts = once((ref) => {
    const ids = logs.get(ref) ?? [], last = ref === PHRASE ? null : end(ref);
    if (!last) return ids.length;
    const at = last.logs.find((l) => l.log === ids[0]);
    if (!at) return 0;
    return ids.length < at.count ? ids.length : upTo(ids, at.count).top === at.top ? at.count : 0;
  });
  return new Map([...adds.keys()].filter(counts).map((ref) => [ref, { level: level(ref), end: end(ref)?.id ?? null, posts: posts(ref) }]));
}
async function agree(logs, at) {
  const p = await keysBy(logs), got = {}, want = Object.fromEntries([...asWritten(logs)].sort());
  for (const [ref, k] of [...p.keys].sort()) {
    const ids = await believed(endsOf(p, [ref])[ref], logs.get(ref) ?? []);
    got[ref] = { level: k.level, end: k.end?.id ?? null, posts: ids.length };
    assert.equal(k.live, !k.end, at);
  }
  assert.deepEqual(got, want, `${at}: ${JSON.stringify([...logs].map(([ref, ids]) => [ref, ids.map((id) => says.get(id))]))}`);
  return p;
}

// ---- every small history ------------------------------------------------------------------------

/** Every history of `steps` that the devices make once `start` was done, [by, what, whom]
 *  each, which all have heard of: at each step a device adds one, in the place of any other or
 *  not; or retires one, as it is or from some point on; or two devices hear all of each other.
 *  It does so whether it may or not, until it hears that it is retired. */
async function everyHistory(start, steps, at) {
  says = new Map();
  const ids = new Map(), met = new Set(), seen = new Set();
  /** The post by which `by`, whose log is `log`, says `what`: known by all it says and comes
   *  after. */
  const post = (by, log, what) => {
    const key = JSON.stringify([by, log.at(-1), what]);
    if (!ids.has(key)) {
      const id = `p${ids.size}`, ref = `8${String(ids.size).padStart(15, "0")}`;
      ids.set(key, id);
      says.set(id, { id, ...what, ...(what.add ? { ref, key: Buffer.from(ref.padStart(32, "0")), name: ref } : {}) });
    }
    return ids.get(key);
  };
  /** The logs `held`, by ref, with what `by` says at the end of its own. */
  const add = (held, by, what) => new Map([...held, [by, [...(held.get(by) ?? []), post(by, held.get(by) ?? [], what)]]]);
  const look = async (held) => {
    const key = JSON.stringify([...held].sort());
    if (!seen.has(key)) seen.add(key), looks.set(key, await agree(held, at));
    return looks.get(key);
  };
  const looks = new Map();
  let first = new Map(), refs = [PHRASE];
  for (const by of start) {
    first = add(first, refs[by], { add: refs.length, over: null });
    refs.push(says.get(first.get(refs[by]).at(-1)).ref);
  }
  let now = [new Map(refs.slice(1).map((ref) => [ref, first]))];
  for (let i = 0; i <= steps; i++) {
    const next = [];
    for (const state of now) {
      const key = JSON.stringify([...state].map(([ref, held]) => [ref, [...held].sort()]).sort());
      if (met.has(key)) continue;
      met.add(key);
      const union = new Map();
      for (const held of state.values()) {
        await look(held);
        for (const [ref, log] of held) if (log.length > (union.get(ref)?.length ?? 0)) union.set(ref, log);
      }
      await look(union);
      if (i === steps) continue;
      for (const [by, held] of state) {
        const { keys } = await look(held);
        if (!keys.get(by)?.live) continue;
        for (const over of [null, ...keys.keys()]) {
          const more = add(held, by, { add: 1, over }), { ref } = says.get(more.get(by).at(-1));
          next.push(new Map([...state, [by, more], [ref, more]]));
        }
        for (const k of keys.values()) {
          const log = held.get(k.ref) ?? [];
          for (let n = 0; n <= log.length; n++) {
            const { whom, names, logs } = retireOf(k, log.length ? [upTo(log)] : [], log.length ? { [log[0]]: upTo(log, n) } : {});
            next.push(new Map([...state, [by, add(held, by, { whom, names, logs })]]));
          }
        }
        for (const [other, theirs] of state) {
          if (other <= by) continue;
          const all = new Map(held);
          for (const [ref, log] of theirs) if (log.length > (all.get(ref)?.length ?? 0)) all.set(ref, log);
          next.push(new Map([...state, [by, all], [other, all]]));
        }
      }
    }
    now = next;
  }
  return { histories: met.size, sets: seen.size };
}

test("every small history: the rule says of each what the document does", async (t) => {
  const starts = { "a device and one below it": [0, 1], "a device and two below it": [0, 1, 1], "three, each below the last": [0, 1, 2] };
  for (const [name, start] of Object.entries(starts)) {
    const { histories, sets } = await everyHistory(start, STEPS, name);
    t.diagnostic(`${name}: ${histories} histories of ${STEPS} steps, ${sets} sets of posts`);
    assert.ok(histories > 100 && sets > 100);
  }
});

test("a thief who adds keys without end crowds out none on a level above", async () => {
  says = new Map();
  const logs = new Map(), sign = (by, what) => {
    const id = `p${says.size}`;
    says.set(id, { id, ...what });
    logs.set(by, [...(logs.get(by) ?? []), id]);
  };
  const add = (by, ref) => sign(by, { ref, key: Buffer.from(ref.padStart(32, "0")), name: ref, over: null });
  const [laptop, phone, tablet] = ["8a", "8b", "8c"].map((r) => r.padEnd(16, "0"));
  add(PHRASE, laptop);
  add(laptop, phone);
  for (let i = 0; i < 2 * MAX_KEYS; i++) add(phone, `9${String(i).padStart(15, "0")}`);
  add(laptop, tablet);
  const { keys } = await keysBy(logs);
  assert.deepEqual([keys.size, keys.has(tablet), keys.get(phone).live], [MAX_KEYS, true, true]);
});

// ---- long histories, with a thief ---------------------------------------------------------------

/** Someone who keeps the persona's logs as the apps do, and with `ref` a device that signs
 *  with its key: persona-restore.js over threadstore, the keys worked out by the posts there
 *  that count, as Persona's guest does. Signatures are not checked, as nobody signs for
 *  another. */
class Node {
  static world() { Object.assign(Node, { net: network(), posts: new Map(), trees: 0 }); }
  constructor(name, ref = null, files = null) {
    Object.assign(this, { name, ref, p: judge(null, new Map()), told: [] });
    this.node = node(Node.net, { name, restores: true, quick: true, describe: () => "", names: () => this.names() });
    for (const [k, v] of files ?? []) this.node.fs.put(k, v);
  }
  get store() { return this.node.store; }
  names() {
    const key = new Uint8Array(1984);
    return {
      self: async () => (this.ref ? { id: PERSONA, ref: this.ref, key } : assert.fail("signs nothing")),
      keyOf: async () => ({ key }),
      admit: async (_, ref) => (ref < "8" ? true : this.p.keys.get(ref)?.live ?? null),
      ends: async (groups) => groups.map(([, , refs]) => endsOf(this.p, refs)),
      mine: async () => {
        const { keys } = this.p, me = this.ref && keys.get(this.ref);
        const below = [...keys.values()].filter((k) => k.end && mayRetire(keys, me, k)).map((k) => k.ref);
        return me?.live ? { id: PERSONA, ref: this.ref, held: false, asked: below } : null;
      },
      logs: async (all) => { this.told = all; },
      found: async (all) => all.map(() => -1),
    };
  }
  async walk() {
    return await workOut(this.p, async () => {
      const said = new Map();
      for (const p of (await this.store.posts(PERSONA, room(ABOUT))).sort((a, b) => a.index - b.index)) {
        const by = p.ref < "8" ? PHRASE : p.ref;
        said.set(by, [...(said.get(by) ?? []), says.get(idOf(p))]);
      }
      return { said, trees: (await this.store.heads(room(ABOUT), PERSONA)).map((h) => h.ref).filter((ref) => ref < "8") };
    });
  }
  async keys() { return this.p.keys; }
  /** What is here of a log, whether it counts or not. */
  async head(ref, r) {
    const all = await this.store.heads(room(r), PERSONA);
    return all.filter((h) => (ref === PHRASE ? h.ref < "8" : h.ref === ref)).sort((a, b) => (a.ref < b.ref ? -1 : 1)).at(-1);
  }
  async log(ref, r) {
    const h = await this.head(ref, r);
    return h ? (await this.store.signedPosts(h)).posts.sort((a, b) => a.count - b.count).map(idOf) : [];
  }
  /** What is here of each log about the persona, by whose it is. */
  async about() {
    const refs = new Set((await this.store.heads(room(ABOUT), PERSONA)).map((h) => (h.ref < "8" ? PHRASE : h.ref)));
    return new Map(await Promise.all([...refs].map(async (ref) => [ref, await this.log(ref, ABOUT)])));
  }
  async count(ref, r) {
    const all = (await this.store.posts(PERSONA, room(r))).filter((p) => p.ref === ref);
    return all.sort((a, b) => a.index - b.index).map(idOf);
  }
  async sign(ref, r, what) {
    const id = `p${says.size + 1}`, body = new TextEncoder().encode(id), of = { id: PERSONA };
    says.set(id, { id, ...what });
    Node.posts.set(hex(sha(body)), id);
    const h = await this.head(ref, r);
    const had = h ? (await this.store.signedPosts(h)).posts : [], thread = had[0]?.thread ?? null;
    if (ref !== PHRASE) await this.store.publish(room(r), [{ thread, body }]);
    else {
      // The phrase signs a whole new tree each time, under the next number.
      const number = h ? parseInt(h.ref.slice(0, 8), 16) + 1 : 1;
      of.ref = number.toString(16).padStart(8, "0") + String(++Node.trees).padStart(8, "0");
      const { posts } = await this.store.draft(room(r), of, had.map(({ thread, post }) => ({ thread, post })), [{ thread, body }]);
      await this.store.startOver(room(r), of, posts, new Uint8Array(3373));
    }
    if (r === ABOUT) await this.walk();
  }
  /** Take what `other` has about the persona, and answer whether its keys moved. */
  async hear(other) {
    await this.store.sync([other.node.key], room(ABOUT), "all");
    return await this.walk();
  }
  async meet(other) {
    const both = [[this, other], [other, this]];
    for (let more = true; more;) {
      more = false;
      for (const [n, m] of both) more = (await n.hear(m)) || more;
    }
    for (const [n, m] of both) {
      for (const r of ROOMS) await n.store.sync([m.node.key], room(r), "all");
      await n.store.review([m.node.key]);
    }
  }
  async retire(ref, points = {}) {
    await this.store.review();
    const cuts = {};
    for (const [r, n] of Object.entries(points)) {
      const h = await this.head(ref, r);
      if (h) cuts[await this.store.topAt(h, 1)] = { count: n, top: await this.store.topAt(h, n) };
    }
    const { whom, names, logs } = retireOf(this.p.keys.get(ref), this.told.filter((l) => l.ref === ref), cuts);
    await this.sign(this.ref, ABOUT, { whom, names, logs });
  }
  async fork(name, keep) {
    const files = this.node.fs.list("").map((k) => [k, this.node.fs.get(k)]), other = new Node(name, this.ref, files);
    const names = { ...other.names(), admit: async () => true, standing: async (groups) => groups.map(([, , refs]) => refs) };
    const plain = other.node.Threadstore.open({ names, send: async () => Uint8Array.of(0) });
    for (const r of ROOMS) {
      const h = (await plain.heads(room(r), PERSONA)).find((h) => h.ref === this.ref);
      if (!h) continue;
      const { posts } = await plain.signedPosts(h);
      await plain.drop(h);
      for (const { thread, post } of posts.slice(0, keep(r))) await plain.publish(room(r), [], [{ thread, post }]);
    }
    await other.walk();
    return other;
  }
  async swap(ref, r, other) {
    const h = await this.head(ref, r);
    if (h) await this.store.drop(h);
    await this.store.sync([other.node.key], room(r), "all");
  }
}
const PERSONA = sha(new TextEncoder().encode("a persona"));
const room = (name) => sha(new TextEncoder().encode(name));
const idOf = (p) => Node.posts.get(hex(p.bodyHash));

/** `n` adds the key `ref`, by the key `by`. */
const adds = (n, by, ref, over = null) =>
  n.sign(by, ABOUT, { ref, key: Buffer.from(ref.padStart(32, "0")), name: ref, over });

test("a retire is heard by one who is behind, and said again by one who has less", async () => {
  says = new Map();
  Node.world();
  const [laptop, desk, phone, bob] = ["laptop", "desk", "phone", "bob"].map((name, i) =>
    new Node(name, i < 3 ? `8${String(i).padStart(15, "0")}` : null));
  for (const n of [laptop, desk]) await adds(laptop, PHRASE, n.ref);
  await adds(laptop, laptop.ref, phone.ref);
  for (const n of [desk, phone]) await n.meet(laptop);
  const [r] = ROOMS, write = () => phone.sign(phone.ref, r, {});
  await write();
  await bob.meet(phone);
  for (let i = 0; i < 2; i++) await write();
  await laptop.meet(phone);
  await laptop.retire(phone.ref);
  const wrote = await phone.log(phone.ref, r);
  assert.equal(wrote.length, 3);

  // Bob has the first alone, and it counts, as the retire goes further.
  await bob.hear(laptop);
  assert.deepEqual(await bob.count(phone.ref, r), wrote.slice(0, 1));
  // The desk has nothing of the room, and says again what the laptop said of it.
  await desk.hear(laptop);
  assert.deepEqual(await desk.log(phone.ref, r), []);
  await desk.retire(phone.ref);
  for (const n of [bob, laptop, desk]) await n.meet(desk === n ? laptop : desk);
  for (const n of [bob, laptop, desk]) await n.meet(n === laptop ? bob : laptop);
  for (const n of [bob, laptop, desk]) assert.deepEqual(await n.count(phone.ref, r), wrote, n.name);
});

const all = async (nodes) => {
  for (let i = 0; i < 4; i++) for (const n of nodes.slice(1)) await nodes[0].meet(n);
};
const isThiefs = (id) => says.get(id).thief;
const before = (log) => (log.some(isThiefs) ? log.findIndex(isThiefs) : log.length);
/** Where in each log of `ref` that `n` has the thief began. */
const theft = async (n, ref) =>
  Object.fromEntries(await Promise.all(LOGS.map(async (room) => [room, before(await n.log(ref, room))])));

/** One history: the nodes in the end, the device stolen, and what the one who retired it had. */
async function history(both) {
  says = new Map();
  Node.world();
  const nodes = [new Node("bob"), new Node("carol")], stolen = [], thieves = [];
  let made = 0;
  const device = () => {
    const ref = "8" + String(++made).padStart(15, "0");
    return nodes[nodes.push(new Node(ref, ref)) - 1];
  };
  const live = async (n) => !!n.ref && !!(await n.keys()).get(n.ref)?.live;
  const may = async (n, ref) => { const keys = await n.keys(); return mayRetire(keys, keys.get(n.ref), keys.get(ref)); };
  const where = async (list, ok) => {
    const out = [];
    for (const x of list) if (await ok(x)) out.push(x);
    return out;
  };
  const mine = () => where(nodes, async (n) => !thieves.includes(n) && (await live(n)));
  const some = async (n) => { while (n-- > 0) { const [a, b] = [pick(nodes), pick(nodes)]; if (a !== b) await a.meet(b); } };
  const act = async () => {
    const n = pick(await mine()), what = random(8);
    if (!n) return;
    if (what < 5) await n.sign(n.ref, pick(ROOMS), {});
    else if (what < 7 && made < 6) {
      const other = device();
      await adds(n, n.ref, other.ref);
      await n.meet(other);
    } else {
      const t = pick(await where([...(await n.keys()).values()], async (k) => k.live && !stolen.includes(k.ref) && (await may(n, k.ref))));
      if (t) await n.retire(t.ref);
    }
  };
  const first = device();
  await adds(first, PHRASE, first.ref);
  for (let i = 4 + random(14); i > 0; i--) {
    await act();
    await some(random(3));
  }

  // A device is stolen, with all it has and its key, or two, the second below the first. The thief
  // shows some another version of its logs, and signs what they like.
  const steal = (n) => { stolen.push(n.ref); thieves.push(n); };
  const lie = async (does) => {
    const from = says.size;
    await does();
    for (const s of [...says.values()].slice(from)) s.thief = true;
  };
  const one = pick(await mine());
  if (!one) return null;
  steal(one);
  const two = both && pick(await where(await mine(), async (n) => (await one.keys()).has(n.ref) && (await may(one, n.ref))));
  if (two) steal(two);
  for (const n of [...thieves]) {
    if (random(2)) continue;
    const other = await n.fork(`${n.name} again`, () => random(3));
    for (const room of ROOMS) await lie(() => other.sign(n.ref, room, {}));
    nodes.push(other);
    thieves.push(other);
    if (n !== one && (await one.keys()).get(n.ref)?.live) {
      for (const room of ROOMS) await one.swap(n.ref, room, other);
      await lie(() => one.retire(n.ref));
    }
  }
  for (let i = 3 + random(10); i > 0; i--) {
    const n = pick(thieves), what = random(6), keys = await n.keys();
    if (!keys.has(n.ref)) continue;
    if (what < 3) await lie(() => n.sign(n.ref, pick(ROOMS), {}));
    else if (what === 3 && made < 12) {
      const theirs = device();
      await lie(() => adds(n, n.ref, theirs.ref, random(2) ? pick([...keys.keys()]) : null));
      await n.meet(theirs);
      thieves.push(theirs);
    } else {
      const ref = pick([...keys.keys()]), points = {};
      for (const room of LOGS) points[room] = random((await n.log(ref, room)).length + 1);
      await lie(() => n.retire(ref, points));
    }
    if (random(2)) await act();
    await some(random(3));
  }

  // The owner retires each from where it was stolen, on a device above it that is in use. Or the
  // phrase, typed with a peer who knows the persona, adds one in its place, for that to do so.
  const honest = nodes.filter((n) => !thieves.includes(n)), had = new Map();
  for (const ref of stolen) {
    let [by] = await where(honest, async (n) => (await live(n)) && (await n.keys()).has(ref) && (await may(n, ref)));
    if (!by) {
      // Typed where the last time is known: apart from that, persona.test.mjs has it.
      const typed = await Promise.all(honest.map(async (n) => (await n.log(PHRASE, ABOUT)).length)), last = Math.max(...typed);
      const peer = pick(await where(honest, async (n) => (await n.keys()).has(ref) && (await n.log(PHRASE, ABOUT)).length === last));
      if (!peer) return null;
      by = device();
      honest.push(by);
      await by.meet(peer);
      await adds(by, PHRASE, by.ref, ref);
      assert.ok(await may(by, ref), "the one in its place may retire it");
    }
    for (const n of honest) if (n !== by && random(3)) await by.meet(n);
    if (random(3) === 0) await by.meet(pick(thieves));
    if (!(await by.keys()).has(ref) || !(await live(by)) || !(await may(by, ref))) return null;
    // At times as it is, before it is cut.
    if (random(2)) await by.retire(ref);
    await by.retire(ref, await theft(by, ref));
    had.set(ref, [by, new Map(await Promise.all(ROOMS.map(async (room) => [room, await by.count(ref, room)])))]);
  }
  // Someone new meets the thief first, and then all meet, the thieves too.
  const newcomer = new Node("newcomer");
  for (const n of thieves) await newcomer.meet(n);
  honest.push(newcomer);
  await all(honest);
  for (const n of thieves) for (const m of honest) await m.meet(n);
  await all(honest);
  // Whoever retired it, or had added it, may have been retired just then by one who had not heard.
  const keys = await honest[0].keys(), heard = [];
  for (const [ref, [by]] of had) heard.push((await live(by)) && keys.has(ref));
  const refs = Array.from({ length: made }, (_, i) => `8${String(i + 1).padStart(15, "0")}`);
  return heard.every(Boolean) ? { honest, had, live, refs } : null;
}

for (const both of [false, true]) {
  test(`a thief with ${both ? "two devices" : "a device"}: retired where it was stolen, all count the same, and nothing of the thief's`, async () => {
    let done = 0;
    seed = +(process.env.SEED ?? 1);
    for (let round = 0; round < ROUNDS; round++) {
      const end = await history(both), at = `round ${round}`;
      if (!end) continue;
      done++;
      const { honest, had, live, refs } = end;
      // Of every device there was, also those that are the persona's no more.
      const sees = async (n) => await Promise.all(refs.map(async (ref) =>
        [ref, (await n.keys()).has(ref), ...(await Promise.all(LOGS.map((room) => n.count(ref, room))))]));
      const want = await sees(honest[0]);
      await agree(await honest[0].about(), at);
      assert.ok(!want.flat(2).some((id) => says.get(id)?.thief), `${at}: the thief's`);
      for (const n of honest) {
        assert.deepEqual(await sees(n), want, `${at}: ${n.name} and ${honest[0].name}`);
        for (const [ref, [by, logs]] of had) {
          for (const [room, log] of logs) assert.deepEqual(await n.count(ref, room), log, `${at}: what ${by.name} had of ${ref}`);
        }
        // A device in use loses nothing, whatever the thief said of it.
        if (!(await live(n))) continue;
        for (const room of ROOMS) assert.deepEqual(await honest[0].count(n.ref, room), await n.log(n.ref, room), `${at}: ${n.name} in ${room}`);
      }
    }
    assert.ok(done > ROUNDS / 4, `${done} thefts`);
  });
}
