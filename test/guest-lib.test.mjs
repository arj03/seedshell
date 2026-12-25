// What every app's guest stands on (assembly/guest-lib), run in-process: a call that runs out of
// time holds nobody up, a peer that is asleep is waited for once, many are asked side by side, and a
// peer is met until the app is done with it.
//
//   node --test test/guest-lib.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { concat, fromHex, fromJson, toHex, toJson } from "../browser/bytes.js";

const source = (name) => readFileSync(fileURLToPath(
  new URL(`../assembly/guest-lib/${name}`, import.meta.url)), "utf8");
const DEADLINE = 40;
/** A guest whose peers answer as `netSend` says. */
const guestWith = (netSend = null) => new Function("HOST", "netSend", "toHex", "fromHex", "concat",
  "toJson", "fromJson", "EMPTY", "readOp", `${source("base.js")}\n${source("context.js")}
  return { oneByOne, once, sendAs, eachPeer, guest, onPeer, setContext };`)(
  { deadlineMs: DEADLINE, identity: "" }, netSend, toHex, fromHex, concat, toJson, fromJson,
  new Uint8Array(0), null);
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

test("a peer asleep is waited for once, until it is heard from", async () => {
  let awake = false, asked = 0;
  const { sendAs, onPeer } = guestWith(async () => {
    asked++;
    if (awake) return Uint8Array.of(1);
    await wait(1020);
    return Uint8Array.of(0);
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

test("peers are asked the first alone, and then side by side", async () => {
  const { eachPeer } = guestWith(), did = [];
  let now = 0;
  await eachPeer(Array.from({ length: 40 }, (_, i) => i), async () => {
    did.push(++now);
    await wait(1);
    now--;
  });
  assert.deepEqual([did[0], did[1], did.length, Math.max(...did)], [1, 1, 40, 32]);
});

test("a peer is met with each context until the app is done with it", async () => {
  const { guest, setContext } = guestWith(), met = [];
  let does = () => { throw new Error("no"); };
  guest.context = async (_, peers) => {
    met.push(peers.length);
    await does();
  };
  const told = (...linked) => setContext(toJson({ rooms: [], linked: linked.map((n) => toHex(key(n))) }));
  await assert.rejects(told(1), /no/);
  does = never;                                // it runs out of time
  void told(1);
  does = () => {};
  await told(1, 2);
  await told(1, 2);
  await told(2);
  await told(1, 2);
  assert.deepEqual(met, [1, 1, 2, 0, 0, 1]);
});
