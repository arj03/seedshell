// Which keys of a persona count, and how far the logs of a retired one, tried at random: the rules
// as Persona's guest has them (`judge`, PERSONA.md, Which keys count), with devices, peers who have
// not heard of each other, and a thief who has one device or two, shows some another version of its
// logs, and signs anything with its key. In the end the owner retires it where it was stolen, and
// everyone counts the same: all that was the owner's, and nothing of the thief's.
//
//   node --test test/persona-keys.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const guest = readFileSync(fileURLToPath(
  new URL("../assembly/persona-app/guest.js", import.meta.url)), "utf8").replace(/\r\n/g, "\n");
const source = (name) => {
  const from = guest.indexOf(`function ${name}(`);
  return guest.slice(from, guest.indexOf("\n}\n", from) + 3);
};
const PHRASE = "0".repeat(16), TREE = "00000001" + "0".repeat(8), ROUNDS = 400;
const { judge, mayRetire } = new Function("toHex", `
  const OWN = "${PHRASE}", MAX_KEYS = 64, ED = 32, CLOSING = 0x7fffffff;
  const numberOf = (ref) => parseInt(ref.slice(0, 8), 16);
  ${source("mayRetire")} ${source("judge")} return { judge, mayRetire };
`)((b) => Buffer.from(b).toString("hex"));

let seed = 1;
const random = (n) => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return (seed >>> 8) % n;
};
const pick = (list) => list[random(list.length)];

// A log is a list of ids, and `says` what each says. A device has one about the persona, and one in
// each room. Ids are made as they are signed, so two logs with one id at a place agree up to there.
const ABOUT = "persona", ROOMS = ["room 1", "room 2", "room 3"], LOGS = [ABOUT, ...ROOMS];
let says = new Map(), read = new Map();
const upTo = (log, count = log.length) => ({ count, top: count ? log[count - 1] : null });

/** Someone with logs, and with `ref` a device that signs with its key. */
class Node {
  constructor(name, ref = null, logs = new Map()) { Object.assign(this, { name, ref, logs, side: [] }); }
  log(ref, room) { return this.logs.get(`${ref}|${room}`) ?? []; }
  put(ref, room, log) { this.logs.set(`${ref}|${room}`, log); }
  refs() { return [...new Set([...this.logs.keys()].map((k) => k.split("|")[0]))]; }
  sign(ref, room, what) {
    const id = `p${says.size + 1}`;
    says.set(id, { id, ...what });
    this.put(ref, room, [...this.log(ref, room), id]);
  }
  /** Its persona's keys by what is here, as `walkNow` has them: until they stay the same. */
  get keys() {
    const about = () => this.refs().map((ref) => [ref, this.log(ref, ABOUT)]);
    const at = JSON.stringify(about());
    for (let keys = new Map(), was; !read.has(at);) {
      const said = new Map(about().map(([ref, log]) => [ref, this.count(ref, ABOUT, log, keys).map((id) => says.get(id))]));
      ({ keys } = judge(TREE, said));
      const now = JSON.stringify([...keys.values()].map((k) => [k.ref, k.end?.id]));
      if (now === was) read.set(at, keys);
      was = now;
    }
    return read.get(at);
  }
  /** Where a retire says that a version of a log of the key `k` ends, and whether it goes there. */
  end(k, log) { return k.end.logs.find((l) => l.log === log[0]); }
  goes(k, log) {
    const end = this.end(k, log);
    return !!end && log.length >= end.count && upTo(log, end.count).top === end.top;
  }
  /** What counts of a log, as `countOf` in guest-lib/persona-restore.js has it. */
  count(ref, room, log = this.log(ref, room), keys = this.keys) {
    const k = keys.get(ref);
    if (ref === PHRASE || (k && !k.end)) return log;
    const end = k && this.end(k, log);
    if (!end || (log.length >= end.count && !this.goes(k, log))) return [];
    return log.slice(0, end.count);
  }
  /** Offered `log`, take it if it goes on from the one here, or where its key is retired, if it is
   *  the one that counts and this is not. What it takes the place of is kept on the side. */
  take(ref, room, log) {
    const here = this.log(ref, room), k = this.keys.get(ref);
    const goesOn = log.length > here.length && (!here.length || log[here.length - 1] === here.at(-1));
    if (ref === PHRASE || (k && !k.end)) return goesOn && !this.put(ref, room, log);
    if (!k || !this.goes(k, log) || this.goes(k, here)) return false;
    if (here.length && !goesOn) this.side.push([ref, room, here]);
    this.put(ref, room, log);
    return true;
  }
  /** Take back from the side what counts again. */
  settle() {
    for (const kept of [...this.side]) {
      const [ref, room, log] = kept, k = this.keys.get(ref);
      if (!k || (k.end && (!this.goes(k, log) || this.goes(k, this.log(ref, room))))) continue;
      this.side.splice(this.side.indexOf(kept), 1);
      this.put(ref, room, log);
    }
  }
  /** Whether this is a device in use. */
  get live() { return !!this.ref && !!this.keys.get(this.ref)?.live; }
  may(ref) { return mayRetire(this.keys, this.keys.get(this.ref), this.keys.get(ref)); }
  add(by, ref, over = null) {
    this.sign(by, ABOUT, { ref, key: Buffer.from(ref), name: ref, over });
  }
  /** Retire `ref`: how far its logs go here, or what its last retire said, but for `points`. */
  retire(ref, points = {}, by = this.ref) {
    const { words, end } = this.keys.get(ref), logs = new Map((end?.logs ?? []).map((l) => [l.log, l]));
    for (const room of LOGS) {
      const log = this.log(ref, room);
      if (!log.length || (end && !(room in points))) continue;
      logs.set(log[0], { log: log[0], ...upTo(log, points[room]) });
    }
    this.sign(by, ABOUT, { whom: ref, names: words.map((w) => w.id), logs: [...logs.values()] });
  }
}
function meet(a, b) {
  for (let more = true; more;) {
    more = false;
    for (const [n, m] of [[a, b], [b, a]]) for (const ref of m.refs()) more = n.take(ref, ABOUT, m.log(ref, ABOUT)) || more;
  }
  for (const [n, m] of [[a, b], [b, a]]) for (const ref of m.refs()) for (const room of ROOMS) n.take(ref, room, m.log(ref, room));
  for (const n of [a, b]) n.settle();
}
const all = (nodes) => {
  for (let i = 0; i < 4; i++) for (const n of nodes.slice(1)) meet(nodes[0], n);
};
const isThiefs = (id) => says.get(id).thief;
const before = (log) => (log.some(isThiefs) ? log.findIndex(isThiefs) : log.length);
/** Where in each log of `ref` that `n` has the thief began. */
const theft = (n, ref) => Object.fromEntries(LOGS.map((room) => [room, before(n.log(ref, room))]));

/** One history: the nodes in the end, the device stolen, and what the one who retired it had. */
function history(both) {
  says = new Map();
  read = new Map();
  const nodes = [new Node("bob"), new Node("carol")], stolen = [], thieves = [];
  let made = 0;
  const device = () => {
    const ref = "8" + String(++made).padStart(15, "0");
    return nodes[nodes.push(new Node(ref, ref)) - 1];
  };
  const mine = () => nodes.filter((n) => n.live && !thieves.includes(n));
  const some = (n) => { while (n-- > 0) meet(pick(nodes), pick(nodes)); };
  const act = () => {
    const n = pick(mine()), what = random(8);
    if (!n) return;
    if (what < 5) n.sign(n.ref, pick(ROOMS), {});
    else if (what < 7 && made < 6) {
      const other = device();
      n.add(n.ref, other.ref);
      meet(n, other);
    } else {
      const t = pick([...n.keys.values()].filter((k) => k.live && !stolen.includes(k.ref) && n.may(k.ref)));
      if (t) n.retire(t.ref);
    }
  };
  const first = device();
  first.add(PHRASE, first.ref);
  for (let i = 4 + random(14); i > 0; i--) {
    act();
    some(random(3));
  }

  // A device is stolen, with all it has and its key, or two, the second below the first. The thief
  // shows some another version of its logs, and signs what they like.
  const steal = (n) => { stolen.push(n.ref); thieves.push(n); };
  const lie = (n, what, ...args) => {
    const from = says.size;
    n[what](...args);
    for (const s of [...says.values()].slice(from)) s.thief = true;
  };
  const one = pick(mine());
  if (!one) return null;
  steal(one);
  const two = both && pick(mine().filter((n) => one.keys.has(n.ref) && one.may(n.ref)));
  if (two) steal(two);
  for (const n of [...thieves]) {
    if (random(2)) continue;
    const other = new Node(`${n.name} again`, n.ref, new Map(n.logs));
    for (const room of ROOMS) {
      other.put(n.ref, room, n.log(n.ref, room).slice(0, random(3)));
      lie(other, "sign", n.ref, room, {});
    }
    nodes.push(other);
    thieves.push(other);
    if (n !== one && one.keys.get(n.ref)?.live) {
      for (const room of ROOMS) one.put(n.ref, room, other.log(n.ref, room));
      lie(one, "retire", n.ref);
    }
  }
  for (let i = 3 + random(10); i > 0; i--) {
    const n = pick(thieves), what = random(6);
    if (!n.keys.has(n.ref)) continue;
    if (what < 3) lie(n, "sign", n.ref, pick(ROOMS), {});
    else if (what === 3 && made < 12) {
      const theirs = device();
      lie(n, "add", n.ref, theirs.ref, random(2) ? pick([...n.keys.keys()]) : null);
      meet(n, theirs);
      thieves.push(theirs);
    } else {
      const ref = pick([...n.keys.keys()]);
      lie(n, "retire", ref, Object.fromEntries(LOGS.map((room) => [room, random(n.log(ref, room).length + 1)])));
    }
    if (random(2)) act();
    some(random(3));
  }

  // The owner retires each from where it was stolen, on a device above it that is in use. Or the
  // phrase, typed with a peer who knows the persona, adds one in its place, for that to do so.
  const honest = nodes.filter((n) => !thieves.includes(n)), had = new Map();
  for (const ref of stolen) {
    let by = honest.find((n) => n.live && n.keys.has(ref) && n.may(ref));
    if (!by) {
      // Typed where the last time is known: apart from that, persona.test.mjs has it.
      const last = Math.max(...honest.map((n) => n.log(PHRASE, ABOUT).length));
      const peer = pick(honest.filter((n) => n.keys.has(ref) && n.log(PHRASE, ABOUT).length === last));
      if (!peer) return null;
      by = device();
      honest.push(by);
      for (const r of peer.refs()) by.put(r, ABOUT, peer.log(r, ABOUT));
      by.add(PHRASE, by.ref, ref);
      assert.ok(by.may(ref), "the one in its place may retire it");
    }
    for (const n of honest) if (random(3)) meet(by, n);
    if (random(3) === 0) meet(by, pick(thieves));
    if (!by.keys.has(ref) || !by.live || !by.may(ref)) return null;
    // At times as it is, before it is cut.
    if (random(2)) by.retire(ref);
    by.retire(ref, theft(by, ref));
    had.set(ref, [by, new Map(ROOMS.map((room) => [room, by.count(ref, room)]))]);
  }
  // Someone new meets the thief first, and then all meet, the thieves too.
  const newcomer = new Node("newcomer");
  for (const n of thieves) meet(newcomer, n);
  honest.push(newcomer);
  all(honest);
  for (const n of thieves) for (const m of honest) meet(m, n);
  all(honest);
  // Whoever retired it, or had added it, may have been retired just then by one who had not heard.
  const [{ keys }] = honest, heard = [...had].every(([ref, [by]]) => by.live && keys.has(ref));
  return heard ? { honest, had } : null;
}

for (const both of [false, true]) {
  test(`a thief with ${both ? "two devices" : "a device"}: retired where it was stolen, all count the same, and nothing of the thief's`, () => {
    let done = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const end = history(both), at = `round ${round}`;
      if (!end) continue;
      done++;
      const { honest, had } = end, sees = (n) => [...n.keys.keys()].sort()
        .map((ref) => [ref, ...LOGS.map((room) => n.count(ref, room))]);
      const want = sees(honest[0]);
      for (const n of honest) {
        assert.deepEqual(sees(n), want, `${at}: ${n.name} and ${honest[0].name}`);
        assert.ok(!want.flat(2).some((id) => says.get(id)?.thief), `${at}: the thief's`);
        for (const [ref, [by, logs]] of had) {
          for (const [room, log] of logs) assert.deepEqual(n.count(ref, room), log, `${at}: what ${by.name} had of ${ref}`);
        }
      }
      // A device in use loses nothing, whatever the thief said of it.
      for (const n of honest.filter((n) => n.live)) {
        for (const room of ROOMS) {
          assert.deepEqual(honest[0].count(n.ref, room), n.log(n.ref, room), `${at}: ${n.name} in ${room}`);
        }
      }
    }
    assert.ok(done > ROUNDS / 3, `${done} thefts`);
  });
}
