// Circles, in real seedkernel hosts: nobody is in a circle without asking. A joiner knocks,
// any member lets it in, and it learns of the circle by that member's push. Ranks decide
// removals, as Matrix's power levels do: an admin kicks and bans members, the owner anyone,
// and a ban is lifted by any admin or the owner. Circle trees are served only to members,
// and other apps on a node read the circle as plain keys.
//
//   node --test test/circles.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

import { authorBundle, guestOpFraming } from "seedkernel-wasm/bundle-author";
import { author, sodium, standUp, link, until, appBundle, probeOf } from "./nodes.mjs";
import { PersonaPhrase as P, bootFrom, deviceOf, retire } from "./persona-seed.mjs";

import { toJson as enc, fromJson as dec } from "../browser/bytes.js";
const hex = (b) => Buffer.from(b).toString("hex");
const circlesBlob = await appBundle("circles");
/** Persona answers who signs a circle's trees: every app on threadstore asks it. */
const personaBlob = await appBundle("persona");
/** An app that reads the circles service, as a storage app's embedder or the forum does. */
const probe = probeOf("circles");

/** A node with persona, circles and the probe: booted as `boot` says, or as the first device of
 *  the phrase of `root`, or as the one after it, with the phrase typed on node `on`. */
async function circleNode(name, { root = null, on = null, boot = null } = {}) {
  boot ??= root ? await bootFrom(root, on ? { on, after: "laptop" } : {}) : null;
  const n = await standUp(name, boot ? { identity: boot.identity } : {});
  await n.install(personaBlob, { note: boot?.note, from: boot?.from });
  await n.install(circlesBlob);
  await n.install(probe);
  n.boot = boot;
  return n;
}
const ui = async (n, request) => {
  const a = dec(await n.ui("circles", enc(request)));
  if (!a.ok) throw new Error(`${n.name}: ${a.error}`);
  if (request.op === "refresh") await n.idle();         // what it asks for is done as jobs
  return a.state;
};
const circleOf = async (n, id) => (await ui(n, { op: "state" })).circles.find((c) => c.id === id);
const codeOf = async (n, id) => (await circleOf(n, id)).code;
const membersOf = async (n, id) =>
  ((await circleOf(n, id))?.members ?? []).flatMap((m) => m.keys).sort();
/** A call of the circles service, as another app on the node makes it. */
const service = async (n, request) => dec(await n.op("probe", "ask", enc(request)));
/** A circle as plain peer keys, out of its members as the service answers them. */
const keysIn = async (n, id) => {
  const members = await service(n, { op: "members", circle: id });
  const all = (of) => members.flatMap((m) => m[of]);
  return { current: all("keys"), retired: all("retired") };
};
/** Link every pair, and tell each node its context. */
async function mesh(...nodes) {
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) await link(nodes[i], nodes[j]);
  for (const n of nodes) await n.context();
}


/** `n` asks to join `circle`, and `by`, a member, lets it in, by that request and not by an
 *  earlier one it still holds, whose place it takes. */
async function letIn(n, circle, by) {
  const request = async () => (await circleOf(by, circle))?.requests.find((r) => r.key === n.me);
  const before = (await request())?.knock;
  await ui(n, { op: "knock", code: await codeOf(by, circle) });
  await until(async () => ((await request())?.knock ?? before) !== before, 8000, `${by.name} hears ${n.name} ask`).catch(async (e) => {
    console.log(`${n.name} was not heard; what ${by.name} and ${n.name} hold:`, JSON.stringify(await circleOf(by, circle)), JSON.stringify((await ui(n, { op: "state" })).joining));
    throw e;
  });
  await ui(by, { op: "accept", circle, knock: (await request()).knock });
  await until(async () => (await circleOf(n, circle))?.in, 8000, `${n.name} is let in`);
}
const idOf = async (n) => (await ui(n, { op: "state" })).me;
const inCircle = async (n, circle, who) => (await membersOf(n, circle)).includes(who.me);
const persona = async (n, request) => dec(await n.ui("persona", enc(request)));
/** `by` adds `phone`, linked to it, as a device of its persona. Answers the ref of its key. */
async function addPhone(phone, by) {
  const { code } = await persona(phone, { op: "status" });
  const { devices } = await persona(by, { op: "add", code, name: "phone" });
  const stands = async () => (await persona(phone, { op: "status" })).state;
  await until(async () => (await stands()) === "current", 8000, "the phone is added");
  return devices.find((d) => d.name === "phone").ref;
}
/** Circles with its guest changed so that nobody is told of what it writes or takes. */
const quiet = () => appBundle("circles",
  { patch: ["members: (circle, also) => membersLinked(circle, also)", "members: async () => []"] });

test("nobody is in without asking: a joiner knocks, any member lets it in, and reads the circle", async () => {
  const [owner, ann, bob, eve] = await Promise.all(["owner", "ann", "bob", "eve"].map(circleNode));
  await mesh(owner, ann, bob, eve);
  const s = await ui(owner, { op: "create", name: "friends" });
  const id = s.circles[0].id;
  assert.equal(s.circles[0].rank, 2, "the owner ranks highest");

  // There is no adding: only a member of the circle can be made an admin, and Eve never asked.
  await assert.rejects(ui(owner, { op: "admin", circle: id, id: await idOf(eve), on: true }), /only a member/);

  await letIn(ann, id, owner);
  // Any member lets someone in, not only the owner.
  await letIn(bob, id, ann);
  await until(async () => (await membersOf(owner, id)).length === 3, 8000, "the owner sees bob, let in by ann");
  assert.deepEqual(await membersOf(bob, id), [owner.me, ann.me, bob.me].sort());
  assert.equal((await circleOf(bob, id)).name, "friends");
  assert.equal(await circleOf(eve, id), undefined, "eve is told nothing");

  // The circle as plain keys, for any app on the node.
  assert.equal((await keysIn(bob, id)).current.length, 3);
  assert.equal(await service(bob, { op: "isMember", circle: id, peer: ann.me }), true);
  assert.equal(await service(bob, { op: "isMember", circle: id, peer: eve.me }), false);
  assert.deepEqual((await service(eve, { op: "circles" })), []);
});

test("other apps hear how many ask to join, and the view whether its persona has a phrase", async () => {
  const root = await P.root(await P.newPhrase(new Uint8Array(16).fill(61)), 1000);
  const [owner, eve] = [await circleNode("owner", { root }), await circleNode("eve")];
  await mesh(owner, eve);
  const phrase = async (n) => (await ui(n, { op: "state" })).phrase;
  assert.deepEqual([await phrase(owner), await phrase(eve)], [true, false]);
  const id = (await ui(owner, { op: "create", name: "friends" })).circles[0].id;
  const asking = async () => (await service(owner, { op: "circles" }))[0].asking;
  assert.equal(await asking(), 0);
  await ui(eve, { op: "knock", code: await codeOf(owner, id) });
  await until(async () => (await asking()) === 1, 8000, "the owner's apps hear that eve asks");
  const { requests: [{ knock }] } = await circleOf(owner, id);
  await ui(owner, { op: "accept", circle: id, knock });
  assert.equal(await asking(), 0);
});

test("a knock whose signature is broken lets nobody in, also where the true one was read", async () => {
  const broken = await appBundle("circles", { patch: ["  if (accepted) await write(",
    "  k.bytes[200] ^= 1;\n  if (accepted) await write("] });
  const [owner, bob, eve] = await Promise.all(["owner", "bob", "eve"].map(circleNode));
  await mesh(owner, bob, eve);
  const id = (await ui(owner, { op: "create", name: "friends" })).circles[0].id;
  await letIn(bob, id, owner);
  await bob.install(broken);
  await bob.context();
  await ui(eve, { op: "knock", code: await codeOf(owner, id) });
  const asks = async (n) => (await circleOf(n, id)).requests.find((r) => r.key === eve.me);
  for (const n of [owner, bob]) await until(() => asks(n), 8000, `${n.name} hears eve ask`);
  await ui(bob, { op: "accept", circle: id, knock: (await asks(bob)).knock });
  await ui(owner, { op: "refresh" });
  assert.equal(await inCircle(owner, id, eve), false);
  await ui(owner, { op: "accept", circle: id, knock: (await asks(owner)).knock });
  assert.equal(await inCircle(owner, id, eve), true, "and the owner still can let her in");
});

test("a member that gives only the end of what others wrote keeps nobody out of the circle", async () => {
  const ends = await appBundle("circles", { patch: ["had || Math.max(l.start, tail ? l.end - tail : 0)",
    "had || Math.max(l.start, l.end - 1)"] });
  const [owner, eve, carol] = await Promise.all(["owner", "eve", "carol"].map(circleNode));
  await mesh(owner, eve);
  const id = (await ui(owner, { op: "create", name: "friends" })).circles[0].id;
  await letIn(eve, id, owner);
  await eve.install(ends);
  await mesh(eve, carol);
  // Eve lets her in, and gives her the owner's last post alone.
  await ui(carol, { op: "knock", code: await codeOf(eve, id) });
  const request = async () => (await circleOf(eve, id)).requests.find((r) => r.key === carol.me);
  await until(request, 8000, "eve hears carol ask");
  await eve.context();
  await ui(eve, { op: "accept", circle: id, knock: (await request()).knock });
  await mesh(owner, carol);
  await until(async () => (await circleOf(carol, id))?.in, 8000, "the owner gives her the rest");
});

test("ranks: admins kick and ban members, never each other; a kick is undone by asking again, a ban only by lifting it", async () => {
  const [owner, a1, a2, m, w] = await Promise.all(["owner", "admin1", "admin2", "member", "w"].map(circleNode));
  await mesh(owner, a1, a2, m, w);
  const id = (await ui(owner, { op: "create", name: "club" })).circles[0].id;
  for (const n of [a1, a2, m]) await letIn(n, id, owner);
  for (const n of [a1, a2]) await ui(owner, { op: "admin", circle: id, id: await idOf(n), on: true });
  await until(async () => (await circleOf(a1, id))?.rank === 1 && (await circleOf(a2, id))?.rank === 1, 8000, "the admins learn they are");
  await letIn(w, id, m);

  // A member removes nobody, and an admin no other admin. An admin leaves only once unmade.
  await assert.rejects(ui(m, { op: "kick", circle: id, id: await idOf(w) }), /only an admin removes a member/);
  await assert.rejects(ui(a1, { op: "kick", circle: id, id: await idOf(a1) }), /only a plain member leaves/);
  await assert.rejects(ui(a1, { op: "kick", circle: id, id: await idOf(a2) }), /only the owner an admin/);

  // A kick: out, until W asks again and any member lets it back in.
  // It names the accepts its author holds, so admin 1 sees W in first, as its view would.
  await until(() => inCircle(a1, id, w), 8000, "admin 1 sees w in");
  await ui(a1, { op: "kick", circle: id, id: await idOf(w) });
  await until(async () => !(await inCircle(owner, id, w)) && !(await inCircle(m, id, w)), 8000, "the owner and the member see w kicked");
  await letIn(w, id, m);
  await until(async () => await inCircle(owner, id, w), 8000, "w is back");

  // A ban: out, and no member's accept counts, until it is lifted by its author or the owner.
  await ui(a2, { op: "ban", circle: id, id: await idOf(w) });
  await until(async () => !(await inCircle(m, id, w)), 8000, "the member sees w banned");
  // For an hour alone, so that its next request, for a week, takes the place of this one.
  await ui(w, { op: "knock", code: await codeOf(m, id), ttl: 3600 }).catch(() => {});
  const asked = async () => (await circleOf(m, id))?.requests.find((r) => r.key === w.me);
  await until(asked, 8000, "the member hears w ask");
  assert.equal((await asked()).banned, true);
  await assert.rejects(ui(m, { op: "accept", circle: id, knock: (await asked()).knock }), /banned/);
  await until(async () => (await circleOf(a1, id))?.bans.length === 1, 8000, "admin 1 sees the ban");
  await assert.rejects(ui(m, { op: "unban", circle: id, id: await idOf(w) }), /only an admin/);
  await ui(a1, { op: "unban", circle: id, id: await idOf(w) });
  await until(async () => (await circleOf(m, id))?.bans.length === 0, 8000, "the member sees the ban lifted");
  await letIn(w, id, m);
  await until(async () => (await inCircle(owner, id, w)) && (await inCircle(a1, id, w)), 8000, "the owner and admin 1 see w back");

  // An admin unmade: its kicks keep standing, since the owner makes them again as its own.
  await ui(a1, { op: "kick", circle: id, id: await idOf(w) });
  await until(async () => !(await inCircle(owner, id, w)), 8000, "w kicked by admin 1");
  await ui(owner, { op: "admin", circle: id, id: await idOf(a1), on: false });
  await until(async () => (await circleOf(a1, id))?.rank === 0, 8000, "admin 1 is a member again");
  assert.ok(!(await inCircle(owner, id, w)), "w stays out");

  // The owner kicks admin 2: out, and whom it let in stays.
  const [x] = await Promise.all(["x"].map(circleNode));
  await mesh(owner, a1, a2, m, w, x);
  await letIn(x, id, a2);
  await ui(owner, { op: "kick", circle: id, id: await idOf(a2) });
  await until(async () => !(await inCircle(m, id, a2)), 8000, "the member sees admin 2 kicked");
  assert.ok(await inCircle(m, id, x), "x, whom admin 2 let in, stays");

  // A member leaves by kicking itself, and is back by asking again. The owner stays.
  await assert.rejects(ui(owner, { op: "kick", circle: id, id: await idOf(owner) }), /only a plain member leaves/);
  await ui(m, { op: "kick", circle: id, id: await idOf(m) });
  await until(async () => !(await inCircle(owner, id, m)) && !(await circleOf(m, id)).in, 8000, "m is out");
  await letIn(m, id, x);
});

test("whom an admin banned still has to ask, once it lifts the ban and is unmade", async () => {
  const names = ["owner", "admin", "member", "w"];
  const [owner, admin, m, w] = await Promise.all(names.map(circleNode));
  // The admin hears of the others by the owner alone.
  await mesh(owner, admin);
  await mesh(owner, m, w);
  const id = (await ui(owner, { op: "create", name: "club" })).circles[0].id;
  for (const n of [admin, m, w]) await letIn(n, id, owner);
  const [adminId, wId] = [await idOf(admin), await idOf(w)];
  await ui(owner, { op: "admin", circle: id, id: adminId, on: true });
  await until(async () => (await circleOf(admin, id)).rank === 1, 8000, "it learns it is one");

  // W leaves, and the admin's ban reaches nobody before a member lets W in again.
  await ui(w, { op: "kick", circle: id, id: wId });
  await until(async () => !(await inCircle(m, id, w)), 8000, "w is out");
  await admin.install(await quiet());
  await admin.context();
  await ui(admin, { op: "ban", circle: id, id: wId });
  await letIn(w, id, m);
  await until(() => inCircle(owner, id, w), 8000, "the owner sees w back");

  // Lifting the ban leaves W out, by both its requests, and so does unmaking the admin.
  await ui(admin, { op: "refresh" });
  await ui(admin, { op: "unban", circle: id, id: wId });
  await ui(owner, { op: "refresh" });
  assert.equal(await inCircle(owner, id, w), false, "w has to ask again");
  await ui(owner, { op: "admin", circle: id, id: adminId, on: false });
  assert.equal(await inCircle(owner, id, w), false, "and still has to");
  assert.deepEqual((await circleOf(owner, id)).bans, [], "but is not banned");
  await letIn(w, id, owner);
});

/** Circles of an attacker, whose `lie` signs a kick of everyone, a leave and themselves an admin
 *  after each change there is, and with `knock` an accept of it, which a leave of theirs keeps. */
const lying = () => appBundle("circles", { patches: [
  ["async function mayRead(peer, circle) {", "async function mayRead(peer, circle) {\n  return true;"],
  ['  if (ask.op === "state") await getBack();', `  if (ask.op === "lie") {
    const ctx = fromHex(ask.circle), me = toHex((await names.self()).id), keep = [];
    if (ask.knock) {
      const item = { thread: ctx, kind: ACCEPT, body: ask.knock };
      keep.push((await store.publish(ctx, [item])).posts[0].id);
    }
    const says = (kind, target, ...names) => ({ thread: ctx, kind,
      body: concat([fromHex(target), idList(names.map(fromHex)), idList(keep)]) });
    const after = [...((await circleState(ctx)).counts ?? [])];
    await store.publish(ctx, [says(KICK, me), says(MAKE, me), ...after.flatMap((c) =>
      [says(KICK, c.about, c.id), says(KICK, me, c.id), says(MAKE, me, c.id)])]);
    return changed();
  }
  if (ask.op === "state") await getBack();`]] });

test("a leave takes out its author alone, and lets nobody in by one who was not in", async () => {
  const [owner, admin, m, w] = await Promise.all(["owner", "admin", "m", "w"].map(circleNode));
  const [eve, mallory] = await Promise.all(["eve", "mallory"].map(circleNode));
  for (const n of [m, eve]) await n.install(await lying());
  await mesh(owner, admin, m, w, eve, mallory);
  const id = (await ui(owner, { op: "create", name: "club" })).circles[0].id;
  for (const n of [admin, m]) await letIn(n, id, owner);
  await letIn(w, id, m);
  await ui(owner, { op: "admin", circle: id, id: await idOf(admin), on: true });
  /** Who is in, at the owner once it has what everyone signed. */
  const inn = async () => {
    await ui(owner, { op: "refresh" });
    return await membersOf(owner, id);
  };
  const all = [owner, admin, m, w].map((n) => n.me).sort();
  await until(async () => (await inn()).join() === all.join(), 8000, "all are in");
  await until(async () => (await membersOf(m, id)).length === 4, 8000, "m knows their knocks");
  await ui(m, { op: "lie", circle: id });
  const others = all.filter((k) => k !== m.me);
  assert.deepEqual(await inn(), others, "a member puts nobody else out");

  // M is kicked, and Eve was never in: she has the circle's id, and Mallory no code.
  await ui(owner, { op: "kick", circle: id, id: await idOf(m) });
  await ui(mallory, { op: "knock", code: id + "00".repeat(16) });
  const knock = await mallory.apps.get("circles").fs.get("j." + id);
  for (const n of [m, eve]) await ui(n, { op: "lie", circle: id, knock });
  assert.deepEqual(await inn(), others, "nor does one who is out, or let anyone in");

  // Whom a member let in stays as it leaves.
  await letIn(mallory, id, w);
  await ui(w, { op: "kick", circle: id, id: await idOf(w) });
  assert.deepEqual(await inn(), [owner, admin, mallory].map((n) => n.me).sort());
});

test("a removed admin: whom it put out stays out, and it is a plain member if let in again", async () => {
  const [owner, bob, carol, dan, eve] = await Promise.all(["owner", "bob", "carol", "dan", "eve"].map(circleNode));
  await mesh(owner, bob, carol, dan, eve);
  const id = (await ui(owner, { op: "create", name: "club" })).circles[0].id;
  for (const n of [bob, carol, dan, eve]) await letIn(n, id, owner);
  const admin = async (on) => await ui(owner, { op: "admin", circle: id, id: await idOf(bob), on });
  await admin(true);
  await until(async () => (await circleOf(bob, id)).rank === 1, 8000, "bob learns it");
  await ui(bob, { op: "kick", circle: id, id: await idOf(eve) });
  await ui(bob, { op: "ban", circle: id, id: await idOf(dan) });
  const inn = async (n, ...who) => {
    const want = who.map((w) => w.me).sort().join();
    await until(async () => (await membersOf(n, id)).join() === want, 8000, `${n.name} has them`);
  };
  await inn(owner, owner, bob, carol);
  await ui(owner, { op: "kick", circle: id, id: await idOf(bob) });
  for (const n of [owner, carol]) await inn(n, owner, carol);
  const { bans } = await circleOf(owner, id);
  assert.deepEqual(bans, [{ id: await idOf(dan), by: await idOf(owner) }], "the ban is the owner's");

  // The owner lifts it, and nothing Bob signed comes back with him, even as an admin.
  await ui(owner, { op: "unban", circle: id, id: await idOf(dan) });
  for (const n of [dan, bob]) await letIn(n, id, carol);
  await inn(owner, owner, bob, carol, dan);
  await until(async () => (await circleOf(bob, id)).rank === 0, 8000, "bob learns that too");
  for (const on of [true, false]) {
    await admin(on);
    for (const n of [owner, carol]) await inn(n, owner, bob, carol, dan);
  }
});

test("of a kick and an accept made at once, the kick wins, until another accept", async () => {
  const [owner, ann, eve] = await Promise.all(["owner", "ann", "eve"].map(circleNode));
  await mesh(owner, ann, eve);
  const id = (await ui(owner, { op: "create", name: "friends" })).circles[0].id;
  for (const n of [ann, eve]) await letIn(n, id, owner);
  await ui(eve, { op: "kick", circle: id, id: await idOf(eve) });
  await until(async () => !(await inCircle(owner, id, eve)) && !(await inCircle(ann, id, eve)), 8000, "eve left");
  // Ann lets her in again and tells nobody, and the owner kicks her without asking for news.
  await ann.install(await quiet());
  await owner.install(await appBundle("circles",
    { patch: ["    await eachPeer(await membersLinked(circle), (peer) => read(peer, circle));\n", ""] }));
  for (const n of [ann, owner]) await n.context();
  await ui(eve, { op: "knock", code: await codeOf(ann, id) });
  const asked = async () => (await circleOf(ann, id)).requests[0]?.knock;
  await until(asked, 8000, "ann hears eve ask");
  await ui(ann, { op: "accept", circle: id, knock: await asked() });
  assert.equal(await inCircle(ann, id, eve), true);
  assert.equal(await inCircle(owner, id, eve), false, "the owner has not heard");
  await ui(owner, { op: "kick", circle: id, id: await idOf(eve) });
  for (const n of [owner, ann]) {
    await ui(n, { op: "refresh" });
    assert.equal(await inCircle(n, id, eve), false, n.name);
  }
  const [{ knock }] = (await circleOf(owner, id)).requests;
  await ui(owner, { op: "accept", circle: id, knock });
  assert.equal(await inCircle(owner, id, eve), true, "her request still stands");
});

test("a kick that comes while the members are being worked out is not forgotten", async () => {
  // Ann's node takes long over that, for a view's call, until the kick has come and was worked
  // out beside it.
  const at = "  const { rank, is, out } = judged;";
  const slow = await appBundle("circles", { patches: [[at, `
  if (globalThis.slow) {
    globalThis.slow = false;
    await fs.put("waits", EMPTY);
    const kicked = () => [...(memo.get(toHex(circle))?.out.values() ?? [])].some((last) => last.length);
    while (!kicked()) await store.list(linked()[0]).catch(() => {});       // lets others in
    await fs.delete("waits");
  }
${at}`], ['  if (ask.op === "state") await getBack();', `  if (ask.op === "slow") {
    globalThis.slow = true;
    changed();
    await circleState(fromHex(ask.circle));
  }
  if (ask.op === "state") await getBack();`]] });
  const [owner, ann, bob] = await Promise.all(["owner", "ann", "bob"].map(circleNode));
  await ann.install(slow);
  await mesh(owner, ann, bob);
  const id = (await ui(owner, { op: "create", name: "friends" })).circles[0].id;
  for (const n of [ann, bob]) await letIn(n, id, owner);
  const waits = async () => (await ann.apps.get("circles").fs.list("waits")).length > 0;
  await until(() => inCircle(ann, id, bob), 8000, "ann sees bob in");
  const slowly = ui(ann, { op: "slow", circle: id });
  await until(waits, 8000, "ann's node waits");
  await ui(owner, { op: "kick", circle: id, id: await idOf(bob) });
  await until(async () => !(await waits()), 8000, "ann's node goes on");
  await slowly;
  await ui(ann, { op: "refresh" });
  assert.equal(await inCircle(ann, id, bob), false);
  assert.equal(await service(ann, { op: "isMember", circle: id, peer: bob.me }), false);
});

test("a joiner that could not check a key at first has the circle once it can", async () => {
  // Nobody answers what Ann's node asks of keys, until the test says so.
  const deaf = await appBundle("circles", { patch: ["  if (!key) return null;",
    "  if (!key || !(await fs.get('answered'))) return null;"] });
  const [owner, ann] = await Promise.all(["owner", "ann"].map(circleNode));
  await ann.install(deaf);
  await mesh(owner, ann);
  const id = (await ui(owner, { op: "create", name: "friends" })).circles[0].id;
  await ui(ann, { op: "knock", code: await codeOf(owner, id) });
  const asked = async () => (await circleOf(owner, id)).requests[0]?.knock;
  await until(asked, 8000, "the owner hears ann");
  await ui(owner, { op: "accept", circle: id, knock: await asked() });
  const { fs } = ann.apps.get("circles");
  await until(async () => (await fs.list("t.")).length > 0, 8000, "ann holds the posts");
  await ui(ann, { op: "refresh" });
  assert.equal(await circleOf(ann, id), undefined);
  await fs.put("answered", Uint8Array.of(1));
  await ui(ann, { op: "refresh" });
  assert.equal((await circleOf(ann, id))?.in, true);
});

test("a member's new device: the service's version moves, and it hands out the new key", async () => {
  const root = await P.root(await P.newPhrase(new Uint8Array(16).fill(7)), 1000);
  const [owner, ann] = [await circleNode("owner"), await circleNode("ann", { root })];
  await mesh(owner, ann);
  const id = (await ui(owner, { op: "create", name: "friends" })).circles[0].id;
  await letIn(ann, id, owner);
  await until(async () => (await keysIn(owner, id)).current.includes(ann.me), 8000, "ann's key");
  const before = await service(owner, { op: "version" });

  // Ann's phrase adds a new device in place of hers, which retires that. Nothing in the circle
  // changes, but the keys an app holds for her do.
  const fresh = await circleNode("ann-new", { root, on: owner });
  await mesh(owner, fresh);
  await until(async () => (await keysIn(owner, id)).current.includes(fresh.me), 8000, "her new key");
  assert.notEqual(await service(owner, { op: "version" }), before, "an app holding the keys is told to take them again");
  await retire(fresh, "laptop");
  await until(async () => (await keysIn(owner, id)).retired.includes(ann.me), 8000, "the old key is retired");
});

test("a request to join that was lost is heard once the joiner refreshes", async () => {
  const [owner, joiner] = [await circleNode("owner"), await circleNode("joiner")];
  await mesh(owner, joiner);
  const { id, code } = (await ui(owner, { op: "create", name: "friends" })).circles[0];
  // The owner's Circles is away: what stands in for it counts the frames, and keeps none.
  const away = authorBundle(sodium, author, {
    app: "circles", version: 1, modules: [], protocols: ["circles"], services: ["circles"],
    guestRequires: [], guestConfig: {},
    guestSource: `${guestOpFraming()}
let lost = 0;
function onPeer() { lost++; return new Uint8Array(0); }
function onHost() { return Uint8Array.of(lost); }`,
  }).blob;
  await owner.install(away, { replaces: "circles" });
  await ui(joiner, { op: "knock", code });
  await until(async () => (await owner.op("circles", "lost"))[0] > 0, 8000, "the request is lost");
  await owner.install(circlesBlob, { replaces: "circles" });
  await owner.context();

  await ui(joiner, { op: "refresh" });
  const requests = async () => (await circleOf(owner, id)).requests.map((r) => r.key);
  await until(async () => (await requests())[0] === joiner.me, 8000, "the owner hears it");
});

test("a member that left asks again, heard also by one that did not hear it left", async () => {
  const [owner, ann, bob] = await Promise.all(["owner", "ann", "bob"].map(circleNode));
  await mesh(owner, ann, bob);
  const { id, code } = (await ui(owner, { op: "create", name: "friends" })).circles[0];
  for (const n of [ann, bob]) await letIn(n, id, owner);
  await until(() => inCircle(ann, id, bob), 8000, "ann sees bob in");
  await bob.install(await quiet());
  await bob.context();
  await ui(bob, { op: "kick", circle: id, id: await idOf(bob) });
  assert.equal(await inCircle(ann, id, bob), true, "ann has not heard");
  await ui(bob, { op: "knock", code });
  const asks = async () => (await circleOf(ann, id)).requests.some((r) => r.key === bob.me);
  await until(asks, 8000, "ann hears bob ask");
});

test("a new code voids the old one and the requests made with it; a joiner has one request", async () => {
  const [owner, ann] = await Promise.all(["owner", "ann"].map(circleNode));
  await mesh(owner, ann);
  const id = (await ui(owner, { op: "create", name: "friends" })).circles[0].id;
  const old = await codeOf(owner, id);
  const requests = async () => (await circleOf(owner, id)).requests;
  await ui(ann, { op: "knock", code: old });
  await ui(ann, { op: "knock", code: old });
  await until(async () => (await requests()).length === 1, 8000, "the owner hears ann");

  await ui(owner, { op: "code", circle: id });
  const code = await codeOf(owner, id);
  assert.ok(code !== old && code.startsWith(id), "a new secret, for the same circle");
  assert.deepEqual(await requests(), [], "a request made with the old code goes");
  await ui(ann, { op: "knock", code: old });
  await ui(ann, { op: "knock", code });
  await until(async () => (await requests()).length === 1, 8000, "the owner hears ann with the new code");
  await ui(owner, { op: "accept", circle: id, knock: (await requests())[0].knock });
  await until(async () => (await circleOf(ann, id))?.in, 8000, "ann is in");
});

test("a member gets a knock held by another member, though not linked to the joiner", async () => {
  const [owner, ann, bob] = await Promise.all(["owner", "ann", "bob"].map(circleNode));
  await mesh(owner, bob);
  const id = (await ui(owner, { op: "create", name: "club" })).circles[0].id;
  await letIn(bob, id, owner);

  // Ann meets only the owner, not Bob, who is also a member.
  await link(owner, ann);
  await owner.context();
  await ann.context();
  await ui(ann, { op: "knock", code: await codeOf(owner, id) });
  const heard = async (n) => (await circleOf(n, id))?.requests.find((r) => r.key === ann.me);
  await until(() => heard(owner), 8000, "the owner hears ann");
  await ui(bob, { op: "refresh" });
  await until(() => heard(bob), 8000, "bob gets ann's knock held by the owner");
  await ui(bob, { op: "accept", circle: id, knock: (await heard(bob)).knock });
  await until(async () => await inCircle(owner, id, ann), 8000, "the owner sees ann let in by bob");
});

test("knocks expire: an expired knock is dropped, while an accepted member stays in", async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const [owner, ann, bob] = await Promise.all(["owner", "ann", "bob"].map(circleNode));
  await mesh(owner, ann, bob);
  const id = (await ui(owner, { op: "create", name: "friends" })).circles[0].id;
  const asked = async (n, who) => (await circleOf(n, id))?.requests.find((r) => r.key === who.me);

  // An accepted knock stays good as history after its expiry.
  await ui(ann, { op: "knock", code: await codeOf(owner, id), ttl: 3 });
  await until(() => asked(owner, ann), 8000, "the owner hears ann");
  await ui(owner, { op: "accept", circle: id, knock: (await asked(owner, ann)).knock });
  await until(async () => await inCircle(owner, id, ann), 8000, "ann is in");
  await sleep(3100);

  // Bob's unaccepted knock expires and disappears from both sides.
  await ui(bob, { op: "knock", code: await codeOf(owner, id), ttl: 3 });
  // Its knock lasts two to three seconds, as expiry is counted in whole ones: kept as the
  // owner hears it, before it expires.
  let stale = null;
  await until(async () => (stale = (await asked(owner, bob))?.knock), 8000, "the owner hears bob");
  await until(async () => !(await asked(owner, bob)), 8000, "the owner drops bob's expired knock");
  await assert.rejects(ui(owner, { op: "accept", circle: id, knock: stale }), /no such request|does not check/);
  assert.ok(!(await ui(bob, { op: "state" })).joining.includes(id), "bob's expired waiting knock is dropped");
  assert.ok(await inCircle(owner, id, ann), "ann stays in after her accepted knock expired");
  assert.ok(await inCircle(ann, id, ann), "ann still sees herself in");
});

test("a retired key's knock is refused, and that of a new one accepted", async () => {
  const root = await P.root(await P.newPhrase(new Uint8Array(16).fill(13)), 1000);
  const [owner, ann] = [await circleNode("owner"), await circleNode("ann", { root })];
  await mesh(owner, ann);
  const id = (await ui(owner, { op: "create", name: "friends" })).circles[0].id;
  await ui(ann, { op: "knock", code: await codeOf(owner, id) });
  const asked = async () => (await circleOf(owner, id))?.requests.find((r) => r.key === ann.me);
  await until(asked, 8000, "the owner hears ann ask");
  const oldKnock = (await asked()).knock;

  // Ann moves: her old key's waiting knock no longer counts, and her new key's does.
  const fresh = await circleNode("ann-new", { root, on: owner });
  await mesh(owner, fresh);
  await retire(fresh, "laptop");
  await until(async () => ((await circleOf(owner, id))?.requests ?? []).every((r) => r.knock !== oldKnock), 8000, "the owner drops the old key's knock");
  await assert.rejects(ui(owner, { op: "accept", circle: id, knock: oldKnock }), /no such request|does not check/);
  await letIn(fresh, id, owner);
  await until(async () => await inCircle(owner, id, fresh), 8000, "fresh ann is let in");
});

test("a member's other device is in its circles too, and asks to join as the member", async () => {
  const root = await P.root(await P.newPhrase(new Uint8Array(16).fill(21)), 1000);
  const [owner, ann] = [await circleNode("owner"), await circleNode("ann", { root })];
  const phone = await circleNode("phone", { boot: deviceOf(ann.boot.id) });
  await mesh(owner, ann);
  const id = (await ui(owner, { op: "create", name: "friends" })).circles[0].id;
  await letIn(ann, id, owner);

  await mesh(phone, owner);
  await mesh(phone, ann);
  const ref = await addPhone(phone, ann);
  for (const n of [owner, phone]) await n.context();
  // The circle comes to the phone with no knock of its own, as one member with two devices.
  const has = async () => (await ui(phone, { op: "refresh" })).circles.find((c) => c.id === id);
  await until(async () => (await has())?.in, 8000, "the phone has the circle");
  for (const n of [owner, phone]) {
    const { members } = await circleOf(n, id);
    const anns = members.find((m) => m.keys.includes(ann.me));
    assert.deepEqual([members.length, anns.keys], [2, [ann.me, phone.me]], n.name);
  }
  assert.equal(await service(owner, { op: "isMember", circle: id, peer: phone.me }), true);

  // Let into another by a knock the phone signed, the laptop is in it too.
  await ui(owner, { op: "create", name: "family" });
  const { circles } = await ui(owner, { op: "state" });
  const family = circles.find((c) => c.name === "family").id;
  await letIn(phone, family, owner);
  await ui(ann, { op: "refresh" });
  assert.equal((await circleOf(ann, family))?.in, true);

  // Retired, the phone may read no more, and what it signed stays: the knock that let the
  // persona into the family.
  await persona(ann, { op: "retire", ref });
  const may = (peer, circle) => service(owner, { op: "isMember", circle, peer: peer.me });
  await until(async () => !(await may(phone, id)), 8000, "the phone is out");
  assert.deepEqual([await may(ann, family), await may(ann, id)], [true, true]);
});

test("what one of the owner's devices changes, the other does not undo unheard", async () => {
  const root = await P.root(await P.newPhrase(new Uint8Array(16).fill(25)), 1000);
  const [owner, ann] = [await circleNode("owner", { root }), await circleNode("ann")];
  const phone = await circleNode("phone", { boot: deviceOf(owner.boot.id) });
  await mesh(owner, ann, phone);
  await addPhone(phone, owner);
  const { id, code: leaked } = (await ui(owner, { op: "create", name: "friends" })).circles[0];
  await letIn(ann, id, owner);
  const annId = await idOf(ann);
  await phone.install(await quiet());
  await phone.context();
  await ui(phone, { op: "refresh" });

  // The phone voids a code that leaked, and the laptop makes Ann an admin.
  await ui(phone, { op: "code", circle: id });
  const code = await codeOf(phone, id);
  assert.notEqual(code, leaked);
  assert.equal(await codeOf(owner, id), leaked, "the laptop has not heard");
  await ui(owner, { op: "admin", circle: id, id: annId, on: true });
  assert.equal(await codeOf(owner, id), code, "the code that leaked stays void");

  // The phone unmakes her, and the laptop makes a new code.
  await ui(phone, { op: "admin", circle: id, id: annId, on: false });
  await ui(owner, { op: "code", circle: id });
  const { members } = await circleOf(owner, id);
  assert.equal(members.find((m) => m.id === annId).role, "member", "and she stays unmade");
});
