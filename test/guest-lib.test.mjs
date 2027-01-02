// What every app's guest stands on (assembly/guest-lib), run in-process: a call that runs out of
// time holds nobody up, a peer that is asleep is waited for once, and what there is to do with
// each peer is done a job at a time until there is no more, by the shell's worker
// (browser/peers.js).
//
//   node --test test/guest-lib.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { concat, fromHex, fromJson, toHex, toJson } from "../browser/bytes.js";
import { worker } from "../browser/peers.js";

const source = (name) => readFileSync(fileURLToPath(
  new URL(`../assembly/guest-lib/${name}`, import.meta.url)), "utf8");
const DEADLINE = 40;
/** A guest whose peers answer as `netSend` says. */
const guestWith = (netSend = null) => new Function("HOST", "netSend", "toHex", "fromHex", "concat",
  "toJson", "fromJson", "EMPTY", "readOp", `${source("base.js")}\n${source("context.js")}
  return { oneByOne, once, sendAs, guest, onPeer, setContext, todo, next };`)(
  { deadlineMs: DEADLINE, identity: "" }, netSend, toHex, fromHex, concat, toJson, fromJson,
  new Uint8Array(0), null);
/** The part of an app that passes news on, for the node `me` linked to `links`, by number, as
 *  that is then. */
const newsOf = (me, links, send) =>
  new Function("HOST", "context", "toHex", "fromHex", "equal", "host", "u32",
    `${source("news.js")}\nreturn News;`)(
    { identity: toHex(key(me)) },
    { get linked() { return links.map((n) => toHex(key(n))); } }, toHex, fromHex,
    (a, b) => toHex(a) === toHex(b), { call: async () => {} }, (n) => n,
  ).open({ send, members: async () => links.map(key) });
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const never = () => new Promise(() => {});
const key = (n) => new Uint8Array(32).fill(n);

test("a queue runs one at a time, and lets go of a call that ran out of time", async () => {
  const { oneByOne, once } = guestWith(), inTurn = oneByOne(), did = [];
  const step = (name, ms) => inTurn(async () => {
    did.push(`${name} begins`);
    await wait(ms);
    did.push(`${name} ends`);
  });
  await Promise.all([step("a", 5), step("b", 1)]);
  assert.deepEqual(did, ["a begins", "a ends", "b begins", "b ends"]);
  await assert.rejects(inTurn(async () => { throw new Error("no"); }), /no/);
  void inTurn(never);
  await wait(DEADLINE + 5);
  assert.equal(await inTurn(async () => "goes on"), "goes on");

  let runs = 0;
  const load = once(async () => {
    runs++;
    if (runs === 1) throw new Error("not yet");
    return runs;
  });
  await assert.rejects(load(), /not yet/);
  assert.deepEqual(await Promise.all([load(), load(), load()]), [2, 2, 2]);
});

test("news reaches all who are linked by any way, and each is told of it by few", async () => {
  const mesh = (n) => Array.from({ length: n }, (_, i) => [...Array(n).keys()].filter((j) => j !== i));
  const line = (n) => mesh(n).map((all, i) => all.filter((j) => Math.abs(i - j) === 1));
  const ring = (n) => mesh(n).map((all, i) => all.filter((j) => [1, 2, n - 2, n - 1].includes((j - i + n) % n)));
  /** Who has what node 0 wrote, and how many messages that took. */
  async function spread(links) {
    const has = new Set([0]), inbox = [];
    let sent = 0;
    const nodes = links.map((to, me) => newsOf(me, to, async (peer, message) => {
      inbox.push([peer[0], me, message]);
      sent++;
    }));
    await nodes[0].tell(key(9), [key(8)]);
    while (inbox.length) {
      const [to, by, message] = inbox.shift();
      if (has.has(to)) continue;
      has.add(to);
      nodes[to].took(key(by), key(9), message);
      await nodes[to].pass(key(by));
      await nodes[to].pass(key(by));
    }
    return [has.size, sent];
  }
  assert.deepEqual(await spread(mesh(32)), [32, 31], "all linked to all: only the writer tells");
  assert.deepEqual(await spread(line(6)), [6, 5]);
  const [reached, sent] = await spread(ring(32));
  assert.equal(reached, 32);
  assert.ok(sent < 64, `each with four links: ${sent} messages, no more than one a link`);
});

test("of all who have the news of one that is gone, the first to wake tells it again", async () => {
  const all = Array.from({ length: 32 }, (_, n) => n), sent = [];
  const nodes = all.map((me) => newsOf(me, all.slice(1).filter((n) => n !== me),
    async (peer, message) => {
      sent.push(peer[0]);
      nodes[peer[0]].heard(key(me), message);
    }));
  const byFirst = { threads: [key(8)], told: all.map((n) => key(n).slice(0, 8)) };
  for (const n of all.slice(1)) nodes[n].took(key(0), key(9), byFirst);
  for (const n of all.slice(1)) await nodes[n].wake();
  assert.deepEqual(sent, all.slice(2), "one message to each of the others");
});

test("whom one that is gone told of its news is told again, once, by who has it", async () => {
  const ann = 0, cat = 2, links = [ann, cat], told = [];
  const bob = newsOf(1, links, async (peer, { context, threads }) => {
    told.push([peer[0], context[0], ...threads.map(([t]) => t)]);
  });
  const all = [ann, 1, cat].map((n) => key(n).slice(0, 8));
  bob.took(key(ann), key(9), { threads: [key(8)], told: all });
  bob.took(key(ann), key(10), { told: all });
  bob.heard(key(ann), { context: key(9), threads: [key(8)], told: all });      // she told twice
  await bob.pass(key(ann));
  await bob.pass(key(cat));
  assert.deepEqual(told, [], "ann is there for cat to read from");
  links.shift();
  await bob.pass(key(cat));
  for (let i = 0; i < 2; i++) await bob.wake();
  assert.deepEqual(told, [[cat, 9, 8], [cat, 10]], "the thread, or the whole context");
});

test("a peer asleep is waited for once, until it is heard from", async () => {
  let awake = false, asked = 0;
  const { sendAs, onPeer } = guestWith(async () => {
    asked++;
    return Uint8Array.of(awake ? 1 : 0);
  });
  const send = sendAs("app", "part"), ask = async () => (await send(key(1), key(0), true))[0];
  assert.equal(await ask(), 0);
  awake = true;
  assert.deepEqual([await ask(), asked], [0, 1], "it is not asked again");
  await send(key(1), key(0));
  assert.equal(asked, 2, "but told things, as that waits for nothing");
  await onPeer(key(1), key(0));
  assert.deepEqual([await ask(), asked], [1, 3]);
});

test("jobs with a peer are done one a call, in turn, and one asked for again after the others", async () => {
  const { todo, next } = guestWith(), did = [];
  const job = (name, does = () => {}) => todo(key(1), name, async () => {
    did.push(name);
    return does();
  });
  const all = async () => { while ((await next(key(1))).length); };
  job("a", () => job("a"));
  for (const name of ["b", "b", "c"]) job(name);
  assert.deepEqual([...await next(key(1))], [1], "nothing a view has to know");
  assert.deepEqual(did, ["a"]);
  await all();
  assert.deepEqual(did.splice(0), ["a", "b", "c", "a"]);

  job("tells", () => ({ type: "changed" }));
  assert.deepEqual(fromJson(await next(key(1))), { type: "changed" });
  job("fails", () => { throw new Error("no"); });
  job("next");
  await assert.rejects(next(key(1)), /no/);
  await all();
  assert.deepEqual(did, ["tells", "fails", "next"], "one that fails is not in the way of others");
});

test("a job stays until its peer answers, and goes with the peer; one linked is looked at", async () => {
  let awake = false;
  const { guest, sendAs, todo, next, setContext } = guestWith(async () => Uint8Array.of(awake ? 1 : 0));
  const send = sendAs("app", "part"), did = [];
  const told = (...linked) =>
    setContext(toJson({ rooms: [], linked: linked.map((n) => toHex(key(n))) }));
  const all = async (n) => { while ((await next(key(n))).length); };
  guest.linked = (peer) => todo(peer, "meet", async () => {
    if ((await send(peer, key(0), true))[0]) did.push(`met ${peer[0]}`);
  });
  await told(1, 2);
  await assert.rejects(next(key(1)), /no answer/);
  await assert.rejects(next(key(1)), /no answer/);
  awake = true;
  await all(1);
  await told(1);
  await all(2);
  assert.deepEqual(did.splice(0), ["met 1"], "the other is gone");
  await told(1, 2);
  await all(1);
  await all(2);
  assert.deepEqual(did.splice(0), ["met 2"]);

  // With no job left, there may be more by what is new elsewhere.
  let news = ["x", "y"];
  guest.look = (peer) => {
    for (const name of news.splice(0)) todo(peer, name, async () => { did.push(name); });
  };
  await all(3);
  assert.deepEqual(did, ["x", "y"], "also with a peer there was never a job with");
});

test("the worker goes on with each peer by itself, and tries one that fails again after a while", async () => {
  const left = { a: 3, b: 2, asleep: 1 }, linked = new Set(Object.keys(left)), did = [], seen = [];
  let awake = false, dones = 0;
  const work = worker({
    next: async (key) => {
      if (key === "asleep" && !awake) {
        await wait(20);
        throw new Error("no answer");
      }
      await wait(1);
      if (!left[key]) return new Uint8Array(0);
      did.push(key);
      return new Uint8Array(left[key]--);            // the last is one byte: nothing to show
    },
    linked: (key) => linked.has(key), deliver: (bytes) => seen.push(bytes.length),
    done: () => { dones++; }, retryMs: [10, 40],
  });
  const asleep = work("asleep");
  await Promise.all([work("a"), work("a"), work("b")]);
  assert.deepEqual([did.splice(0).sort().join(""), seen, dones], ["aaabb", [3, 2, 2], 2]);
  await asleep;
  assert.deepEqual(did, []);
  awake = true;
  while (dones < 3) await wait(5);                   // with nobody asking
  assert.deepEqual(did, ["asleep"]);
  linked.delete("a");
  left.a = 1;
  await work("a");
  assert.deepEqual(did, ["asleep"], "one that is not linked is left alone");
});
