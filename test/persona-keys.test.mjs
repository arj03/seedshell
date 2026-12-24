// Which keys of a persona count, tried at random: the rules as Persona's guest has them
// (`judge`, PERSONA.md, Which keys count), against a thief who signs anything with the keys
// they hold, while the owner goes on with their other devices. Once the stolen device is
// retired at the point it was stolen, everything is as if there had been no thief.
//
//   node --test test/persona-keys.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const guest = readFileSync(fileURLToPath(
  new URL("../assembly/persona-app/guest.js", import.meta.url)), "utf8").replace(/\r\n/g, "\n");
const from = guest.indexOf("function judge("), source = guest.slice(from, guest.indexOf("\n}\n", from) + 3);
const OWN = "0".repeat(16), DEVICE = 1, RETIRE = 3, ROUNDS = 10000;
const judge = new Function("toHex", "readU32", `
  const DEVICE = ${DEVICE}, ENDS = 2, RETIRE = ${RETIRE}, OWN = "${OWN}", MAX_KEYS = 64;
  const CLOSING = 0x7fffffff, numberOf = (ref) => parseInt(ref.slice(0, 8), 16);
  ${source} return judge;
`)((b) => Buffer.from(b).toString("hex"), (b, at) => Buffer.from(b).readUInt32BE(at));

let seed = 1;
const random = (n) => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return (seed >>> 8) % n;
};
const pick = (list) => list[random(list.length)];
let made = 0;
const newRef = () => "8" + String(++made).padStart(15, "0");

/** What each key signed about keys, in order, by its ref. */
class World {
  constructor() { this.logs = new Map(); }
  add(by, ref) { this.sign(by, { kind: DEVICE, body: [], key: "key", name: "", over: OWN, ref }); }
  retire(by, ref, count) {
    const body = Buffer.alloc(76);
    body.write(ref, "hex");
    body.writeUInt32BE(count, 8);
    this.sign(by, { kind: RETIRE, body });
  }
  sign(by, post) { this.logs.set(by, [...(this.logs.get(by) ?? []), post]); }
  did(ref) { return (this.logs.get(ref) ?? []).length; }
  /** As the guest reads them (`walkNow`): a retired key's up to where it ends, until it is all
   *  the same. */
  read() {
    let now = judge(OWN, new Map()), was;
    const mark = ({ keys }) => JSON.stringify([...keys.values()].map((k) => [k.ref, k.level, k.end?.count]));
    do {
      was = mark(now);
      now = judge(OWN, new Map([...this.logs].map(([ref, posts]) =>
        [ref, posts.slice(0, now.keys.get(ref)?.end?.count)])));
    } while (mark(now) !== was);
    return { ...now, mark: mark(now) };
  }
}

test("a thief with a device's key: retired where it was stolen, all they did is undone", () => {
  let thefts = 0, changed = 0;
  for (let round = 0; round < ROUNDS; round++) {
    // What happened, and that without the thief.
    const real = new World(), honest = new World();
    const live = () => [...honest.read().keys.values()].filter((k) => k.live);
    const levelOf = (ref) => honest.read().keys.get(ref)?.level ?? 0;
    /** The owner does something with the phrase, or on a device but the one stolen. */
    const act = (stolen = null) => {
      const mine = live().filter((k) => k.ref !== stolen), by = pick([OWN, ...mine.map((k) => k.ref)]);
      const below = mine.filter((k) => k.level > levelOf(by));
      if (random(3) || !below.length) {
        const ref = newRef();
        for (const w of [real, honest]) w.add(by, ref);
      } else {
        const { ref } = pick(below), count = honest.did(ref);
        for (const w of [real, honest]) w.retire(by, ref, count);
      }
    };
    for (let i = 1 + random(9); i > 0; i--) act();
    const devices = live();
    if (!devices.length) continue;
    thefts++;
    const { ref: stolen, level } = pick(devices), all = [...honest.read().keys.keys()];
    const count = honest.did(stolen), old = all.filter((ref) => !devices.some((k) => k.ref === ref));
    // At times an old key, retired before, is in the thief's hands too.
    const hands = [stolen, ...(old.length && random(2) ? [pick(old)] : [])];
    for (let i = 1 + random(8); i > 0; i--) {
      const by = pick(hands), what = random(4);
      if (what === 0) real.sign(by, pick([...real.logs.values()].flat()));     // any post there is
      else if (what < 3) real.retire(by, pick([...all, ...hands]), random(4));
      else {
        hands.push(newRef());
        real.add(by, hands.at(-1));
      }
      if (!random(3)) act(stolen);
    }
    changed += real.read().mark !== honest.read().mark;
    // Nothing above the stolen device, or beside it, moves meanwhile.
    for (const k of devices) {
      if (k.level > level || k.ref === stolen || levelOf(k.ref) > level) continue;
      const is = (w) => w.read().keys.get(k.ref)?.live;
      assert.equal(is(real), is(honest), `round ${round}: ${k.ref} moved`);
    }
    if (!honest.read().keys.get(stolen).live) continue;
    const by = pick([OWN, ...live().filter((k) => k.level < level).map((k) => k.ref)]);
    for (const w of [real, honest]) w.retire(by, stolen, count);
    assert.equal(real.read().mark, honest.read().mark, `round ${round}: ${stolen}, by ${hands}`);
  }
  assert.ok(changed > ROUNDS / 2, `${thefts} thefts, ${changed} of which did something`);
});
