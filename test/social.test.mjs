// Persona, circles and forum together, in real seedkernel hosts: what a device did in each of them
// counts as far as its retire says, for everyone. Each by itself is in its own test.
//
//   node --test test/social.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

import { authorBundle, guestOpFraming } from "seedkernel-wasm/bundle-author";
import { author, sodium, standUp, link, until, appBundle } from "./nodes.mjs";
import { toJson, fromJson } from "../browser/bytes.js";
import { PersonaPhrase as P, act, bootFrom, deviceOf, retire } from "./persona-seed.mjs";

const bundles = {};
for (const label of ["persona", "circles", "forum"]) bundles[label] = await appBundle(label);

async function person(name, boot = null, options = {}) {
  const n = await standUp(name, { ...options, ...(boot ? { identity: boot.identity } : {}) });
  await n.install(bundles.persona, { note: boot?.note, from: boot?.from });
  for (const label of ["circles", "forum"]) await n.install(bundles[label]);
  return n;
}
const call = (app) => async (n, request) => {
  const a = fromJson(await n.ui(app, toJson(request)));
  if (!a.ok) throw new Error(`${n.name}: ${a.error}`);
  return a;
};
const circles = async (n, request) => {
  const { state } = await call("circles")(n, request);
  if (request.op === "refresh") await n.idle();         // what it asks for is done as jobs
  return state;
};
const forum = call("forum");
async function meet(n, ...others) {
  for (const o of others) await link(n, o);
  for (const o of [n, ...others]) await o.context();
}
const nick = async (n, nick) => await act(n, { op: "profile", nick, picture: null });

const circleOf = async (n, id) => (await circles(n, { op: "state" })).circles.find((c) => c.id === id);
/** `n` asks to join the circle, and `by` lets it in. */
async function letIn(n, id, by) {
  await circles(n, { op: "knock", code: (await circleOf(by, id)).code });
  const asked = async () => (await circleOf(by, id)).requests.find((r) => r.key === n.me);
  await until(asked, 8000, `${by.name} hears ${n.name} ask`);
  await circles(by, { op: "accept", circle: id, knock: (await asked()).knock });
  await until(async () => (await circleOf(n, id))?.in, 8000, `${n.name} is in`);
}
const has = async (n, id, who) => (await circleOf(n, id)).members.some((m) => m.keys.includes(who.me));
/** Whether `n`'s forum holds the body `text` for good, and not in its cache alone. */
async function keeps(n, text) {
  const { fs } = n.apps.get("forum");
  for (const k of await fs.list("x.")) {
    if (new TextDecoder().decode(await fs.get(k)) === text) return !(await fs.get("xu." + k.slice(2)));
  }
  return false;
}
/** What `n` sees of the circle and its forum: the nicks of who is in, and the thread. */
async function sees(n, id, thread) {
  const space = "02" + id, circle = await circleOf(n, id);
  await forum(n, { op: "catchUp", space, thread }).catch(() => {});
  await n.idle();
  const names = fromJson(await n.op("persona", "names"));
  const nicks = circle.members.flatMap((m) => m.keys.map((k) => (names[k] ?? "?").replace(/ \(.*/, ""))).sort();
  const { posts } = await forum(n, { op: "thread", space, thread });
  return JSON.stringify([nicks, posts.map((p) => p.text)]);
}

test("a stolen device: one retire settles persona, circles and forum, for newcomers too", async () => {
  const root = await P.root(await P.newPhrase(new Uint8Array(16).fill(41)), 1000);
  const ann = await person("ann", await bootFrom(root));
  const [bob, mallory] = [await person("bob"), await person("mallory")];
  await meet(ann, bob, mallory);
  for (const n of [ann, bob, mallory]) await nick(n, n.name);
  const { id } = (await circles(ann, { op: "create", name: "book club" })).circles[0], space = "02" + id;
  await letIn(bob, id, ann);
  const { thread } = await forum(ann, { op: "start", space, title: "Next book", text: "Suggestions?" });

  const start = "Next book\nSuggestions?";
  await until(async () => (await sees(bob, id, thread)) === JSON.stringify([["ann", "bob"], [start]]), 8000, "bob reads it");

  // Ann's laptop is stolen. The thief takes a nick, makes Bob an admin, lets a friend in, writes in
  // the forum and deletes her post there, whose body Bob lets go, into the cache.
  await nick(ann, "eve");
  const { id: bobId } = (await circleOf(ann, id)).members.find((m) => m.keys.includes(bob.me));
  await circles(ann, { op: "admin", circle: id, id: bobId, on: true });
  await letIn(mallory, id, ann);
  await forum(ann, { op: "reply", space, thread, text: "Send money." });
  const [{ link: first }] = (await forum(ann, { op: "thread", space, thread })).posts;
  await forum(ann, { op: "delete", space, thread, link: first });
  await until(async () => (await sees(bob, id, thread)).startsWith('[["bob","eve","mallory"]'), 8000, "bob sees who is in");
  await until(async () => !(await keeps(bob, start)), 8000, "and lets her post go");

  // Her phrase adds a new one in its place, which has all of it from Bob, and retires the old one.
  const fresh = await person("fresh", await bootFrom(root, { on: bob, after: "laptop" }));
  await meet(fresh, bob);
  await until(async () => (await circleOf(fresh, id))?.rank === 2, 8000, "the circle is hers there");
  await retire(fresh, "laptop");
  const found = async () => {
    await circles(fresh, { op: "refresh" });
    await forum(fresh, { op: "open", space });
    return (await act(fresh, { op: "status" })).found;
  };
  await until(async () => (await found()).length === 3, 8000, "she sees what it did in each app");
  assert.equal((await circleOf(bob, id)).rank, 1, "retired as it is, all it did stays");
  // Once more, from the first in each that is not hers, all in one.
  const theirs = { persona: "nick: eve", circles: "made someone an admin", forum: "Send money." };
  const all = await found(), [{ ref }] = all;
  const cuts = Object.fromEntries(all.map(({ app, log, versions: [{ posts }] }) => {
    const { count, before } = posts.findLast((p) => p.text === theirs[app]);
    return [log, { count: count - 1, top: before }];
  }));
  await act(fresh, { op: "retire", ref, cuts });

  const hers = JSON.stringify([["ann", "bob"], [start]]);
  for (const n of [fresh, bob]) {
    await until(async () => (await sees(n, id, thread)) === hers, 8000, `${n.name} sees what is hers`);
  }
  assert.equal((await circleOf(bob, id)).rank, 0, "bob is no admin");
  await until(() => keeps(bob, start), 8000, "and her post is kept for good again");
  await until(async () => !(await keeps(bob, "Send money.")), 8000, "and the thief's no more");
  // Cat, new to all, meets the thief before anyone else, and the friend, who is out.
  const cat = await person("cat");
  await meet(cat, ann, mallory);
  await meet(cat, bob);
  await nick(cat, "cat");
  await letIn(cat, id, bob);
  const three = JSON.stringify([["ann", "bob", "cat"], [start]]);
  for (const n of [cat, bob, fresh]) {
    await until(async () => (await sees(n, id, thread)) === three, 8000, `${n.name} sees the same as all`);
  }
});

test("a browser linked before it is made a device has the persona's circles and threads then", async () => {
  const boot = await bootFrom(await P.root(await P.newPhrase(new Uint8Array(16).fill(43)), 1000));
  const [laptop, phone] = [await person("laptop", boot), await person("phone")];
  await meet(laptop, phone);
  await nick(laptop, "ann");
  const { id } = (await circles(laptop, { op: "create", name: "club" })).circles[0], space = "02" + id;
  const { thread } = await forum(laptop, { op: "start", space, title: "Hello", text: "All" });
  const { code } = await act(phone, { op: "join", id: Buffer.from(boot.id).toString("hex") });
  await act(laptop, { op: "add", code, name: "phone" });
  await until(async () => (await act(phone, { op: "status" })).state === "current", 8000, "it is added");
  await phone.context();
  await until(async () => (await circleOf(phone, id))?.in, 8000, "it is in the circle");
  const { posts } = await forum(phone, { op: "thread", space, thread });
  assert.deepEqual(posts.map((p) => [p.text, p.device]), [["Hello\nAll", "laptop"]]);
  const { devices } = await act(phone, { op: "status" });
  const all = ["circles", "forum", "persona"];
  assert.deepEqual(devices[0].apps.sort(), all, "where the phone has posts of the laptop");
  const kept = await forum(laptop, { op: "copies", space });
  assert.deepEqual([kept.device, kept.holders.map((h) => h.device)], ["laptop", ["phone"]]);
});

test("Persona put in anew hears from the other apps what they found, with none of them opened", async () => {
  const boot = await bootFrom(await P.root(await P.newPhrase(new Uint8Array(16).fill(44)), 1000));
  const [laptop, phone] = [await person("laptop", boot), await person("phone", deviceOf(boot.id))];
  const part = await link(laptop, phone);
  for (const n of [laptop, phone]) await n.context();
  const { code } = await act(phone, { op: "status" });
  await act(laptop, { op: "add", code, name: "phone" });
  await until(async () => (await act(phone, { op: "status" })).state === "current", 8000, "it is added");
  await nick(phone, "ann");
  const { id } = (await circles(phone, { op: "create", name: "club" })).circles[0];
  await forum(phone, { op: "start", space: "02" + id, title: "Hello", text: "All" });
  await until(async () => (await circleOf(laptop, id))?.in, 8000, "the laptop has the circle");
  await laptop.idle();
  await retire(laptop, "phone");
  const found = async () => (await act(laptop, { op: "status" })).found.map((f) => f.app).sort();
  await part();
  await laptop.context();
  const all = ["circles", "forum", "persona"];
  assert.deepEqual(await found(), all);
  await laptop.install(await appBundle("persona"), { note: boot.note });
  await laptop.context();
  assert.deepEqual(await found(), all);
});

test("peers that fell asleep cost a call one wait, and every app goes on", async () => {
  // Two such waits are more than the 5 seconds a call has.
  const ann = await person("ann", null, { requestMs: 2600 });
  const bob = await person("bob"), asleep = authorBundle(sodium, author, {
    app: "asleep", version: 1, modules: [], protocols: ["persona", "circles", "forum"],
    guestRequires: [], guestConfig: {}, guestSource: `${guestOpFraming()}
function onPeer() { globalThis.__deferred = true; return new Promise(() => {}); }
function onHost() { return new Uint8Array(0); }`,
  }).blob;
  await meet(ann, bob);
  for (const name of ["asleep", "asleep too"]) {
    const n = await standUp(name);
    await n.install(asleep);
    await link(ann, n);
  }
  const { id } = (await circles(ann, { op: "create", name: "club" })).circles[0];
  await Promise.all([ann.context(), nick(ann, "ann")]);
  await circles(ann, { op: "refresh" });
  await letIn(bob, id, ann);
  const { thread } = await forum(ann, { op: "start", space: "02" + id, title: "Hello", text: "" });
  const reads = async () => (await sees(bob, id, thread)) === JSON.stringify([["?", "ann"], ["Hello\n"]]);
  await until(reads, 8000, "bob reads it");
});

test("what one writes reaches a member linked only to another, who does nothing for it", async () => {
  const [ann, bob, cat] = await Promise.all(["ann", "bob", "cat"].map((n) => person(n)));
  await link(ann, bob);
  await link(bob, cat);
  for (const n of [ann, bob, cat]) await n.context();
  const { id } = (await circles(ann, { op: "create", name: "club" })).circles[0], space = "02" + id;
  await letIn(bob, id, ann);
  await letIn(cat, id, bob);
  await until(() => has(ann, id, cat), 8000, "ann hears that bob let cat in");
  const { thread } = await forum(ann, { op: "start", space, title: "Hello", text: "All" });
  const texts = async (n) => (await forum(n, { op: "thread", space, thread })).posts.map((p) => p.text).join();
  await until(async () => (await texts(cat)) === "Hello\nAll", 8000, "cat has the thread, and its text");
  await forum(cat, { op: "reply", space, thread, text: "Hi" });
  await until(async () => (await texts(ann)) === "Hello\nAll,Hi", 8000, "ann has cat's answer");
  const bobId = (await circles(bob, { op: "state" })).me;
  await circles(ann, { op: "admin", circle: id, id: bobId, on: true });
  const rank = async () => (await circleOf(cat, id)).members.find((m) => m.id === bobId).rank;
  await until(async () => (await rank()) === 1, 8000, "cat hears that bob is an admin");
  const annId = (await circles(ann, { op: "state" })).me;
  const annAt = async () =>
    (await forum(cat, { op: "profiles", ids: [annId] })).profiles[annId]?.nick;
  for (const name of ["ann", "ann-marie"]) {
    await nick(ann, name);
    await until(async () => (await annAt()) === name, 8000, `cat has ann's nick, ${name}`);
  }
});

test("a member told of something by one that is gone before it read it has it from another", async () => {
  const [ann, bob] = [await person("ann"), await person("bob")], cat = await person("cat");
  // Cat is told by Ann, and does not get to read from her.
  const gone = (app) => appBundle(app, { patch: ["guest.peer = async (caller, frame) => {",
    `guest.peer = async (caller, frame) => {
  if (toHex(caller) === "${ann.me}" && peerJson(frame)?.news && (await fs.get("gone"))) return null;`] });
  for (const app of ["circles", "forum"]) await cat.install(await gone(app));
  const parts = [await link(ann, bob), await link(ann, cat)];
  await meet(bob, cat);
  await ann.context();
  const { id } = (await circles(ann, { op: "create", name: "club" })).circles[0], space = "02" + id;
  for (const n of [bob, cat]) await letIn(n, id, ann);
  await until(() => has(bob, id, cat), 8000, "bob hears that cat is in");
  const { thread } = await forum(ann, { op: "start", space, title: "Hello", text: "" });
  const texts = async (n) => (await forum(n, { op: "thread", space, thread })).posts.map((p) => p.text).join();
  for (const n of [bob, cat]) await until(async () => (await texts(n)) === "Hello\n", 8000, `${n.name} has the thread`);
  for (const app of ["circles", "forum"]) await cat.apps.get(app).fs.put("gone", new Uint8Array(1));

  await forum(ann, { op: "reply", space, thread, text: "I'm outside" });
  const bobId = (await circles(bob, { op: "state" })).me;
  await circles(ann, { op: "admin", circle: id, id: bobId, on: true });
  const rank = async (n) => (await circleOf(n, id)).members.find((m) => m.id === bobId).rank;
  await until(async () => (await texts(bob)) === "Hello\n,I'm outside" && (await rank(bob)) === 1, 8000, "bob has both");
  await Promise.all([bob.idle(), cat.idle()]);
  assert.deepEqual([await texts(cat), await rank(cat)], ["Hello\n", 0]);
  for (const part of parts) await part();
  for (const n of [bob, cat]) await n.context();
  await until(async () => (await texts(cat)) === "Hello\n,I'm outside", 8000, "cat has the reply");
  await until(async () => (await rank(cat)) === 1, 8000, "and that bob is an admin");
});

test("one removed is told that no member lets it read, and a thread elsewhere that is new", async () => {
  const [ann, bob, cat] = await Promise.all(["ann", "bob", "cat"].map((n) => person(n)));
  const part = await link(ann, bob);
  await meet(cat, ann, bob);
  const ids = {};
  for (const name of ["club", "choir"]) {
    const all = (await circles(ann, { op: "create", name })).circles;
    ids[name] = all.find((c) => c.name === name).id;
    for (const n of [bob, cat]) await letIn(n, ids[name], ann);
  }
  const club = "02" + ids.club, choir = "02" + ids.choir;
  const news = async () => (await forum(bob, { op: "news", spaces: [club, choir] })).news;
  const { thread } = await forum(ann, { op: "start", space: choir, title: "Hello", text: "" });
  await until(async () => (await news()).join() === choir, 8000, "bob hears of news in the choir alone");
  await forum(bob, { op: "thread", space: choir, thread, seen: true });
  assert.deepEqual(await news(), [], "until he sees it");

  const reach = async (space) => {
    const { linked, refused } = await forum(bob, { op: "open", space });
    return [linked, refused];
  };
  for (const space of [club, choir]) await forum(bob, { op: "catchUp", space });
  await bob.idle();
  assert.deepEqual([await reach(club), await reach(choir)], [[2, false], [2, false]]);
  const bobId = (await circles(bob, { op: "state" })).me;
  await circles(ann, { op: "kick", circle: ids.choir, id: bobId });
  await until(async () => !(await has(cat, ids.choir, bob)), 8000, "cat hears that bob is out");
  const renders = bob.renders.get("forum"), before = renders.length;
  await forum(bob, { op: "reply", space: choir, thread, text: "Anyone?" });
  await forum(bob, { op: "catchUp", space: choir, thread });
  await bob.idle();
  assert.deepEqual([await reach(club), await reach(choir)], [[2, false], [2, true]]);
  const drawn = renders.slice(before).map((r) => fromJson(r.bytes));
  assert.ok(drawn.some((m) => m.type === "changed" && m.space === choir), "and the view draws that");
  await part();
  await bob.context();
  assert.equal((await reach(club))[0], 1);
});

test("one let in gets what a member has that did not know yet that it is in", async () => {
  const [ann, bob, cat, dan] = await Promise.all(["ann", "bob", "cat", "dan"].map((n) => person(n)));
  const apart = await link(bob, cat);
  await meet(bob);
  await cat.context();
  const { id } = (await circles(bob, { op: "create", name: "club" })).circles[0], space = "02" + id;
  await letIn(cat, id, bob);
  // Bob does not hear that Cat lets Dan in, nor of her thread.
  await apart();
  const alone = await link(cat, dan);
  for (const n of [bob, cat, dan]) await n.context();
  await letIn(dan, id, cat);
  await forum(cat, { op: "start", space, title: "Hello", text: "" });
  await alone();
  await link(ann, bob);
  await meet(ann, cat);
  await bob.context();
  await letIn(ann, id, bob);
  await until(() => has(ann, id, dan), 8000, "ann hears that dan is in");
  const titles = async () => (await forum(ann, { op: "open", space })).threads.map((t) => t.title).join();
  await until(async () => (await titles()) === "Hello", 8000, "ann has cat's thread");
});

test("a text that comes after its post is passed on as well", async () => {
  const ann = await person("ann"), cat = await person("cat");
  const bob = await person("bob", null, { requestMs: 600 });
  await ann.install(await appBundle("forum", { patch: ["  if (m?.blobs) return",
    `  if (m?.blobs && (await fs.get("mute"))) return new Promise(() => {});
  if (m?.blobs) return`] }));
  const apart = await link(ann, bob);
  await meet(bob, cat);
  await ann.context();
  const { id } = (await circles(ann, { op: "create", name: "club" })).circles[0], space = "02" + id;
  await letIn(bob, id, ann);
  await letIn(cat, id, bob);
  const { fs } = ann.apps.get("forum");
  await fs.put("mute", new Uint8Array(1));
  const { thread } = await forum(ann, { op: "start", space, title: "Hello", text: "All" });
  const texts = async (n) => (await forum(n, { op: "thread", space, thread })).posts.map((p) => p.text);
  await until(async () => (await texts(bob)).length === 1, 8000, "bob has the post");
  await apart();
  for (const n of [ann, bob, cat]) await n.context();
  await until(async () => (await texts(cat)).length === 1, 8000, "cat has it from him");
  assert.deepEqual([await texts(bob), await texts(cat)], [[null], [null]]);
  await fs.delete("mute");
  await meet(ann, bob);
  await until(async () => (await texts(cat))[0] === "Hello\nAll", 8000, "cat has its text");
});

test("a post by one not known to be in is read once another peer says so", async () => {
  const [ann, bob, cat] = await Promise.all(["ann", "bob", "cat"].map((n) => person(n)));
  // Cat's circles tells nobody anything, or Bob would hear from her that she is in.
  await cat.install(await appBundle("circles",
    { patch: [`sendNews = sendAs(CIRCLES, "news")`, "sendNews = async () => {}"] }));
  const apart = await link(ann, bob);
  await meet(ann);
  await meet(bob, cat);
  const { id } = (await circles(ann, { op: "create", name: "club" })).circles[0], space = "02" + id;
  await letIn(bob, id, ann);
  // Bob does not hear that Ann lets Cat in, and Ann not what Cat writes.
  await apart();
  const alone = await link(ann, cat);
  for (const n of [ann, bob, cat]) await n.context();
  await letIn(cat, id, ann);
  await alone();
  await cat.context();
  await forum(cat, { op: "start", space, title: "Hello", text: "All" });
  await bob.idle();
  const titles = async () => (await forum(bob, { op: "open", space })).threads.map((t) => t.title);
  assert.deepEqual([await has(bob, id, cat), await titles()], [false, []]);
  await meet(bob, ann);
  assert.deepEqual([await has(bob, id, cat), await titles()], [true, ["Hello"]]);
});

test("a phone retired before all it posted was heard: the texts stay", async () => {
  const phrase = await P.newPhrase(new Uint8Array(16).fill(44));
  const boot = await bootFrom(await P.root(phrase, 1000)), bob = await person("bob");
  const laptop = await person("laptop", boot), phone = await person("phone", deviceOf(boot.id));
  const parts = [await link(laptop, phone)];
  for (const n of [laptop, phone]) await n.context();
  const status = () => act(phone, { op: "status" });
  await act(laptop, { op: "add", code: (await status()).code, name: "phone" });
  await until(async () => (await status()).state === "current", 8000, "the phone is added");
  await link(bob, phone);
  parts.push(await link(bob, laptop));
  for (const n of [bob, laptop, phone]) await n.context();
  const { id } = (await circles(bob, { op: "create", name: "club" })).circles[0];
  const space = "02" + id;
  await letIn(laptop, id, bob);
  await until(async () => (await circleOf(phone, id))?.in, 8000, "the phone is in as well");

  // Only Bob hears what the phone writes. The laptop has nothing of the forum there as it
  // retires the phone, so that counts for nothing, until the laptop says so again with it.
  for (const part of parts) await part();
  for (const n of [laptop, bob, phone]) await n.context();
  await forum(phone, { op: "start", space, title: "From the phone", text: "" });
  const threads = async () => {
    await forum(bob, { op: "catchUp", space });
    await bob.idle();
    return (await forum(bob, { op: "open", space })).threads.map((t) => t.title).join();
  };
  await until(async () => (await threads()) === "From the phone", 8000, "bob has it");
  await retire(laptop, "phone");
  await link(bob, laptop);
  for (const n of [bob, laptop]) await n.context();
  await until(async () => (await threads()) === "", 8000, "bob hears that it is retired");
  await bob.context();
  assert.equal(await threads(), "");
  assert.ok(await keeps(bob, "From the phone\n"), "for as long as its log may count again");
});

test("a phone lets someone in as it is retired, unheard by some: in the end all see the same", async () => {
  const boot = await bootFrom(await P.root(await P.newPhrase(new Uint8Array(16).fill(42)), 1000));
  const [laptop, phone] = [await person("laptop", boot), await person("phone", deviceOf(boot.id))];
  const [ann, carol, dan, eve] = await Promise.all(["ann", "carol", "dan", "eve"].map((n) => person(n)));
  const hear = async () => {
    for (const n of [ann, laptop, phone, carol, dan, eve]) await n.context();
  };
  const state = async (n) => (await act(n, { op: "status" })).state;
  const parts = [await link(laptop, phone)];
  await hear();
  await act(laptop, { op: "add", code: (await act(phone, { op: "status" })).code, name: "phone" });
  await until(async () => (await state(phone)) === "current", 8000, "the phone is added");
  parts.push(await link(ann, phone), await link(ann, carol));
  for (const [a, b] of [[ann, laptop], [carol, phone], [eve, phone]]) await link(a, b);
  await hear();
  const { id } = (await circles(ann, { op: "create", name: "club" })).circles[0];
  for (const n of [laptop, carol]) await letIn(n, id, ann);
  await until(async () => (await circleOf(phone, id))?.in, 8000, "the phone is in as well");
  await letIn(eve, id, phone);
  for (const n of [ann, laptop, carol]) await until(() => has(n, id, eve), 8000, `${n.name} sees eve`);

  // Carol and the phone lose touch with the others, and do not hear that it is retired.
  for (const part of parts) await part();
  await hear();
  await retire(laptop, "phone");
  for (const n of [phone, carol]) await link(dan, n);
  await hear();
  await letIn(dan, id, phone);
  await until(() => has(carol, id, dan), 8000, "carol sees dan");
  for (const n of [ann, laptop]) await link(n, carol);
  await hear();
  for (const n of [ann, laptop, carol]) {
    await until(async () => !(await has(n, id, dan)), 8000, `${n.name} does not count dan`);
    assert.ok(await has(n, id, eve), `${n.name} still has eve`);
  }
});
