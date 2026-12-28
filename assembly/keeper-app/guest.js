// The keeper on a seedkernel node run by its own command line (docs/SOCIAL.md, Keeper
// mode). The node is a member like any other, with the same persona, circles and forum. In a
// page the shell tells them who is linked and has them do what there is to do with each peer;
// here this app does, by their services (context.js, `onApp`). What a user does in the page,
// the operator does by the calls the views make. It stores nothing itself.
//
// `--op start` starts it: nothing else calls it, and a guest arms its first wake in a call.

/** In the order they are installed: persona names the others' members, circles gives forum its. */
const APPS = ["persona", "circles", "forum"];
/** How often it looks who is linked, and has the apps go on. */
const TICK_MS = 1000;
/** How often every peer is met anew, beside what they send as it comes. */
const MEET_MS = 60_000;
/** How long a turn goes on starting work, so that the last of it fits in the turn. */
const TURN_MS = 500;
/** How long a peer that failed is let be: twice as long each time, up to the last. */
const REST_MS = [1000, 30_000];

const ask = async (app, request) => fromJson(await host.call(app, toJson(request)));

const told = new Map();         // app -> who it was last told is linked, as JSON
const resting = new Map();      // peer -> { until, wait }, one that failed or is being asked
let meetAt = 0;
let circlesAt = null;           // the version of the circles whose members persona was asked for

/** Tell each app who is linked, where that or what persona knows changed. */
async function tellApps(peers) {
  const meet = Date.now() >= meetAt;
  if (meet) meetAt = Date.now() + MEET_MS;
  for (const app of APPS) {
    const names = await ask("persona", { op: "version" });
    const json = JSON.stringify([peers, names]);
    if (!meet && told.get(app) === json) continue;
    await ask(app, { op: "linked", peers, names, meet });
    told.set(app, json);
  }
}

/** Have each app do what there is to do with `peer`, until `end`: whether there was any. */
async function workWith(peer, end) {
  const { until, wait } = resting.get(peer) ?? { until: 0, wait: REST_MS[0] };
  if (Date.now() < until) return false;
  // Set before it is asked: a turn that runs out of time is cut off where it is.
  resting.set(peer, { until: Date.now() + wait, wait: Math.min(2 * wait, REST_MS[1]) });
  let did = false;
  try {
    for (const app of APPS) {
      while (Date.now() < end && (await ask(app, { op: "next", peer }))) did = true;
    }
    resting.delete(peer);
  } catch { /* it is asked again once it has rested */ }
  return did;
}

/** Have persona take the profile of every member, as a page that shows a circle does. */
async function wantMembers() {
  const version = await ask("circles", { op: "version" });
  if (version === circlesAt) return;
  for (const { id } of await ask("circles", { op: "circles" })) {
    const members = await ask("circles", { op: "members", circle: id });
    await ask("persona", { op: "profiles", ids: members.map((m) => m.id) });
  }
  circlesAt = version;
}

/** One turn: whether there may be more to do at once. */
async function turn() {
  const end = Date.now() + TURN_MS, keys = await host.call(NET, writeOp("peers", EMPTY));
  const peers = [];
  for (let at = 0; at < keys.length; at += ED) peers.push(toHex(keys.subarray(at, at + ED)));
  peers.sort();
  await tellApps(peers);
  const did = await Promise.all(peers.map((peer) => workWith(peer, end)));
  await wantMembers();
  return did.includes(true);
}

const wakeIn = (ms) => host.call("timer/arm", u32(ms));

async function onHost(body) {
  globalThis.__deferred = true;
  const { op } = readOp(body);
  if (op === "start") return await wakeIn(0);
  if (op !== "wake") throw new Error(`keeper: no op ${op}`);
  await wakeIn(TICK_MS);        // first, so that a turn cut off is followed by another
  if (await turn()) await wakeIn(0);
  return EMPTY;
}
