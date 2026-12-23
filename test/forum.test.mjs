// The three together, in real seedkernel hosts: forum threads in a room and in a circle,
// written under personas, and read across a persona's move to a new device.
//
//   node --test test/forum.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

import { authorBundle, guestOpFraming } from "seedkernel-wasm/bundle-author";
import { author, sodium, standUp, link, until, appBundle } from "./nodes.mjs";
import { PersonaPhrase as P, bootFrom, deviceOf, keeping } from "./persona-seed.mjs";

import { toJson as enc, fromJson as dec } from "../browser/bytes.js";
const hex = (b) => Buffer.from(b).toString("hex");
const bundles = {};
for (const label of ["persona", "circles", "forum"]) bundles[label] = await appBundle(label);
const ROOM = "aa".repeat(32);

/** A node with every app: the first device of the phrase of `root`, or the one after it, with
 *  the phrase typed on node `on`; or with no root, a key of its own. `booted` is the persona
 *  app's answer to `boot`. */
const full = async (name, root = null, on = null, options = {}) => await fullOf(name,
  root ? await bootFrom(root, on ? { on, inPlace: "laptop" } : {}) : null, options);
async function fullOf(name, boot, options = {}) {
  const n = await standUp(name, { ...options, ...(boot ? { identity: boot.identity } : {}) });
  const answer = await n.install(bundles.persona, { note: boot?.note, from: boot?.from });
  n.booted = dec(answer);
  for (const label of ["circles", "forum"]) await n.install(bundles[label]);
  n.boot = boot;
  return n;
}
/** A call of forum's view. It opens a space or a thread by catching up from each peer linked,
 *  as here, and reading it. */
const forum = async (n, request) => {
  for (const peer of ["open", "thread"].includes(request.op) ? n.linked : []) {
    await n.ui("forum", enc({ ...request, op: "catchUp", peer }));
  }
  const a = dec(await n.ui("forum", enc(request)));
  if (!a.ok) throw new Error(`${n.name}: ${a.error}`);
  return a;
};
const circles = async (n, request) => {
  const a = dec(await n.ui("circles", enc(request)));
  if (!a.ok) throw new Error(`${n.name}: ${a.error}`);
  return a.state;
};
/** Everyone linked, in one room, told so; the persona nodes stand as their personas first. */
async function together(nodes) {
  for (const n of nodes) if (n.boot) {
    assert.equal(n.booted.state, "current", `${n.name}: ${n.booted.why ?? n.booted.state}`);
  }
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) await link(nodes[i], nodes[j]);
  const room = { id: ROOM, name: "town", members: nodes.map((n) => n.me) };
  for (const n of nodes) await n.context({ rooms: [room] });
  await new Promise((r) => setTimeout(r, 300));    // the apps greet each other
}
const roomSpace = "01" + ROOM;
/** `n` in the room by itself, to write before anyone else is there to be pushed to. */
const alone = (n) => n.context({ rooms: [{ id: ROOM, name: "town", members: [n.me] }] });
/** `n`'s forum cleared as the shell does it: what it keeps deleted, and the app started afresh,
 *  then told it is in the room with `members` again. */
async function cleared(n, members) {
  const fs = n.apps.get("forum").fs;
  for (const k of await fs.list("")) await fs.delete(k);
  await n.install(bundles.forum);
  await n.context({ rooms: [{ id: ROOM, name: "town", members: members.map((m) => m.me) }] });
}
const titles = async (n, space) => (await forum(n, { op: "open", space })).threads.map((t) => t.title);
/** How `n`'s forum holds a body that is `text`: "pinned", "cached", or null for not at all. */
async function holds(n, text) {
  const fs = n.apps.get("forum").fs;
  for (const k of await fs.list("x.")) {
    if (new TextDecoder().decode(await fs.get(k)) !== text) continue;
    return (await fs.get("xu." + k.slice(2))) ? "cached" : "pinned";
  }
  return null;
}

test("a thread in a room: started by one member, read and answered by the others", async () => {
  const [ann, bob, cat] = await Promise.all(["ann", "bob", "cat"].map((n) => full(n)));
  await together([ann, bob, cat]);
  const { spaces } = await forum(ann, { op: "spaces" });
  assert.ok(spaces.some((s) => s.context === roomSpace && s.name === "town"));
  const { thread } = await forum(ann, { op: "start", space: roomSpace, title: "Saturday", text: "Who's in for a walk?" });
  await until(async () => (await titles(bob, roomSpace)).includes("Saturday"), 8000, "bob sees the thread");
  const start = (await forum(bob, { op: "thread", space: roomSpace, thread })).posts[0];
  await forum(bob, { op: "reply", space: roomSpace, thread, parent: start.link, text: "Me, if it's dry." });
  await forum(cat, { op: "open", space: roomSpace });
  const seen = (await forum(cat, { op: "thread", space: roomSpace, thread })).posts;
  assert.deepEqual(seen.map((p) => p.text), ["Saturday\nWho's in for a walk?", "Me, if it's dry."]);
  assert.equal(seen[1].parent, start.link, "the reply links to the post it answers");
  await until(async () => (await forum(ann, { op: "thread", space: roomSpace, thread })).posts.length === 2, 8000, "ann gets bob's reply");
});

test("a post shows an image by reference, fetched only when asked for, with its thumbnail in the post; authors are named by persona", async () => {
  // Ann is a persona made from a phrase, with a nick and picture.
  const root = await P.root(await P.newPhrase(new Uint8Array(16).fill(9)), 1000);
  const [ann, bob, cat] = await Promise.all([full("ann", root), full("bob"), full("cat")]);
  await together([ann, bob, cat]);
  const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...new Uint8Array(300).fill(9)]);
  const jpeg = bytes, thumb = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const { thread } = await forum(ann, { op: "start", space: roomSpace, title: "Look", text: "the view from here", image: jpeg, thumb });
  await until(async () => (await titles(bob, roomSpace)).includes("Look"), 8000, "bob sees the thread");
  const listed = (await forum(bob, { op: "open", space: roomSpace })).threads.find((t) => t.thread === thread);
  assert.deepEqual([listed.snippet, listed.image, listed.thumb], ["the view from here", hex(await crypto.subtle.digest("SHA-256", bytes)), thumb],
    "the list shows the start of the text, and the image's thumbnail, which came in the post");
  const thr = async (n) => (await forum(n, { op: "thread", space: roomSpace, thread })).posts;
  const image = async (n, hash) => (await forum(n, { op: "image", space: roomSpace, thread, hash })).image;
  // The thread names the image by hash and size, with its thumbnail; its bytes came with
  // nothing read so far.
  const [start] = await thr(bob);
  const ref = { hash: hex(await crypto.subtle.digest("SHA-256", bytes)), size: bytes.length, thumb };
  assert.deepEqual([start.text, start.image], ["Look\nthe view from here", ref]);
  assert.equal(await bob.apps.get("forum").fs.get("x." + ref.hash), null, "bob holds no image until it is shown");
  // Shown, it is fetched from a member, checked against the hash, and kept.
  assert.deepEqual(await image(bob, ref.hash), jpeg);
  assert.ok(await bob.apps.get("forum").fs.get("x." + ref.hash), "and kept once fetched");
  assert.ok(await bob.apps.get("forum").fs.get("xu." + ref.hash), "only in the cache: bob merely looked at it");
  assert.equal(await ann.apps.get("forum").fs.get("xu." + ref.hash), null, "while its poster holds it for good");
  assert.deepEqual(await image(cat, ref.hash), jpeg, "any member holding it answers");
  await assert.rejects(forum(bob, { op: "image", space: roomSpace, thread, hash: "00".repeat(32) }), /no post of that thread/);

  await forum(bob, { op: "reply", space: roomSpace, thread, parent: start.link, text: "", image: jpeg });
  await until(async () => (await thr(ann)).length === 2, 8000, "ann gets bob's reply");
  assert.deepEqual([(await thr(ann))[1].text, (await thr(ann))[1].image], ["", { ...ref, thumb: new Uint8Array(0) }], "a reply may be an image alone");
  assert.equal(await bob.apps.get("forum").fs.get("xu." + ref.hash), null, "posted by bob too, bob now holds it for good");
  await assert.rejects(forum(bob, { op: "reply", space: roomSpace, thread, text: "x", image: Uint8Array.of(0, 255) }), /JPEG/);
  await assert.rejects(forum(bob, { op: "reply", space: roomSpace, thread, text: "x", image: jpeg, thumb: Uint8Array.of(0, 255) }), /thumbnail/);
  // An edit of the text keeps the image unless it says otherwise.
  await forum(ann, { op: "edit", space: roomSpace, thread, link: start.link, text: "the view, at dusk" });
  await until(async () => (await thr(bob))[0].text === "Look\nthe view, at dusk", 8000, "bob sees the edit");
  assert.deepEqual((await thr(bob))[0].image, ref);
  await forum(ann, { op: "edit", space: roomSpace, thread, link: start.link, text: "no picture now", image: null });
  await until(async () => (await thr(bob))[0].image === null, 8000, "bob sees the image taken off");
  // Authors are named by their persona profiles, which the forum asks the persona service for.
  assert.equal(dec(await ann.ui("persona", enc({ op: "profile", nick: "ann", picture: jpeg }))).ok, true);
  const profileAt = async (n) => (await forum(n, { op: "profiles", ids: [start.author] })).profiles[start.author];
  await until(async () => (await profileAt(bob))?.nick === "ann", 8000, "ann's profile at bob");
  assert.deepEqual((await profileAt(bob)).picture, jpeg);
});

test("who keeps what: a member keeps another's posts whole, images and all, and the author sees it, checked", async () => {
  const [ann, bob, cat] = await Promise.all(["ann", "bob", "cat"].map((n) => full(n)));
  await alone(ann);
  const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...new Uint8Array(200).fill(4)]);
  const hash = hex(await crypto.subtle.digest("SHA-256", bytes));
  // Ann's oldest thread shows an image; ten more come after it. The others come later, so
  // each takes the newest threads, and holds only part of her posts.
  await forum(ann, { op: "start", space: roomSpace, title: "Mine", text: "keep it", image: bytes });
  for (let i = 0; i < 10; i++) await forum(ann, { op: "start", space: roomSpace, title: `later ${i}`, text: "" });
  await together([ann, bob, cat]);
  await until(async () => (await titles(bob, roomSpace)).includes("later 9"), 8000, "bob sees ann's newest");
  await until(async () => (await titles(cat, roomSpace)).includes("later 9"), 8000, "cat sees ann's newest");
  const copies = (n) => forum(n, { op: "copies", space: roomSpace });
  const annId = (await copies(ann)).me;

  // Reading a member's newest threads is no backup: nobody keeps ann's posts but ann.
  const before = await copies(ann);
  assert.equal(before.authors.find((a) => a.id === annId).count, 11);
  assert.equal(before.holders.filter((h) => h.trees[annId]).length, 0, "a partial copy is not a copy");

  // Bob keeps ann's posts whole for her, and the image they show, for good.
  const kept = await forum(bob, { op: "keepWhole", space: roomSpace, author: annId, on: true });
  assert.equal(kept.authors.find((a) => a.id === annId).kept, true);
  assert.equal(kept.authors.find((a) => a.id === annId).here, "whole");
  const bobFs = bob.apps.get("forum").fs;
  assert.ok(await bobFs.get("x." + hash), "bob holds the image");
  assert.equal(await bobFs.get("xu." + hash), null, "for good, not as a cache");

  // Ann asks who keeps her posts: bob, checked on one of them, linked now. Cat sees the same.
  const after = await copies(ann);
  const byBob = after.holders.find((h) => h.peer === bob.me);
  assert.deepEqual([byBob.trees[annId], byBob.proved, byBob.live], ["current", true, true]);
  assert.equal((await copies(cat)).holders.find((h) => h.peer === bob.me).trees[annId], "current");

  // A holder that says it keeps the posts whole but has thrown their bodies away fails the check.
  for (const k of await bobFs.list("x.")) if (k !== "x." + hash) await bobFs.delete(k);
  assert.equal((await copies(ann)).holders.find((h) => h.peer === bob.me).proved, false);

  // Bob stops keeping them whole.
  const stopped = await forum(bob, { op: "keepWhole", space: roomSpace, author: annId, on: false });
  assert.equal(stopped.authors.find((a) => a.id === annId).kept, false);
  assert.ok(await bobFs.get("xu." + hash), "the image goes back to the cache");

  // A receipt older than 30 days is dropped: a holder gone that long no longer counts.
  const annFs = ann.apps.get("forum").fs, gone = "ab".repeat(32), receipt = `hold.${roomSpace}.${gone}`;
  const at = Math.floor(Date.now() / 1000) - 31 * 24 * 3600;
  await annFs.put(receipt, new TextEncoder().encode(JSON.stringify({ at, trees: [], proved: null })));
  assert.ok(!(await copies(ann)).holders.some((h) => h.peer === gone));
  assert.equal(await annFs.get(receipt), null);
});

test("edits and deletions: a post's own author's alone count, and a deleted body is cached", async () => {
  const [ann, bob] = await Promise.all(["ann", "bob"].map((n) => full(n)));
  await together([ann, bob]);
  const { thread } = await forum(ann, { op: "start", space: roomSpace, title: "Plans", text: "Saturday?" });
  await until(async () => (await titles(bob, roomSpace)).includes("Plans"), 8000, "bob sees the thread");
  const thr = async (n) => (await forum(n, { op: "thread", space: roomSpace, thread })).posts;
  const start = (await thr(bob))[0];
  await forum(bob, { op: "reply", space: roomSpace, thread, parent: start.link, text: "Sunday is better" });
  await until(async () => (await thr(ann)).length === 2, 8000, "ann gets bob's reply");
  const reply = (await thr(ann))[1];
  await assert.rejects(forum(ann, { op: "edit", space: roomSpace, thread, link: reply.link, text: "mine now" }), /only your own posts/);

  await forum(bob, { op: "edit", space: roomSpace, thread, link: reply.link, text: "Sunday, after lunch" });
  await until(async () => (await thr(ann))[1].text === "Sunday, after lunch", 8000, "ann sees bob's edit");
  assert.equal((await thr(ann))[1].edited, true);
  assert.equal((await thr(ann)).length, 2, "an edit is no post of its own");
  await forum(ann, { op: "edit", space: roomSpace, thread, link: start.link, title: "Weekend plans", text: "Saturday or Sunday?" });
  await until(async () => (await titles(bob, roomSpace)).includes("Weekend plans"), 8000, "bob sees the new title");

  // How each holds the reply's body and its edit's.
  const bodies = ["Sunday is better", "Sunday, after lunch"];
  const heldBy = (n) => Promise.all(bodies.map((t) => holds(n, t)));
  const pinned = ["pinned", "pinned"], cached = ["cached", "cached"];
  assert.deepEqual([await heldBy(ann), await heldBy(bob)], [pinned, pinned]);
  await forum(bob, { op: "delete", space: roomSpace, thread, link: reply.link });
  // Let go as the deletion arrives, with nothing read by a view: into the cache, in case Bob's
  // next key leaves the deletion out.
  const goes = async () => (await heldBy(ann)).join() === cached.join();
  await until(goes, 8000, "ann lets both bodies go on the push");
  assert.deepEqual(await heldBy(bob), cached);
  await until(async () => (await thr(ann))[1].deleted, 8000, "ann sees the deletion");
  assert.equal((await thr(ann))[1].text, null, "ann shows no deleted body");
  assert.equal((await thr(bob))[1].text, null);
  await assert.rejects(forum(bob, { op: "edit", space: roomSpace, thread, link: reply.link, text: "back" }), /deleted/);
});

test("a space's newest threads are read first, then older ones a page at a time, and all of them on asking", async () => {
  const [ann, bob, cat] = await Promise.all(["ann", "bob", "cat"].map((n) => full(n)));
  await alone(ann);
  for (let i = 1; i <= 23; i++) await forum(ann, { op: "start", space: roomSpace, title: `topic ${i}`, text: "" });
  await together([ann, bob, cat]);
  const newest = (from, n) => Array.from({ length: n }, (_, i) => `topic ${from - i}`);
  let open = await forum(bob, { op: "open", space: roomSpace });
  assert.deepEqual(open.threads.map((t) => t.title), newest(23, 10));
  assert.equal(open.unread, 13);
  assert.equal(open.older, true);
  open = await forum(bob, { op: "older", space: roomSpace });
  assert.deepEqual(open.threads.map((t) => t.title), newest(23, 20), "the next page");
  assert.equal(open.unread, 3);
  // Opened again with nothing new, the threads held stay as they are.
  open = await forum(bob, { op: "open", space: roomSpace });
  assert.equal(open.threads.length, 20);
  open = await forum(bob, { op: "older", space: roomSpace });
  assert.equal(open.threads.length, 23);
  assert.equal(open.older, false, "nothing older is left");
  open = await forum(cat, { op: "all", space: roomSpace });
  assert.equal(open.threads.length, 23);
  assert.equal(open.unread, 0);
  assert.equal(open.older, false);
  // What is written while a member is there reaches it, and it keeps what it had.
  await forum(ann, { op: "start", space: roomSpace, title: "topic 24", text: "" });
  await until(async () => (await titles(bob, roomSpace)).length === 24, 8000, "bob gets the new one");
});

test("a long thread opens at its start and newest posts, and shows older ones a page at a time", async () => {
  const [ann, bob, cat] = await Promise.all(["ann", "bob", "cat"].map((n) => full(n)));
  await together([ann, bob]);
  const { thread } = await forum(ann, { op: "start", space: roomSpace, title: "long", text: "" });
  await until(async () => (await titles(bob, roomSpace)).includes("long"), 8000, "bob has it");
  // Bob writes 40, then Ann 10 and he 35 more: of his 75, a newcomer takes the newest 30.
  const say = (n, who, from, to) => Array.from({ length: to - from }, (_, i) => `${who} ${from + i}`)
    .reduce((p, text) => p.then(() => forum(n, { op: "reply", space: roomSpace, thread, text })), Promise.resolve());
  await say(bob, "bob", 0, 40);
  await say(ann, "ann", 0, 10);
  await say(bob, "bob", 40, 75);
  const every = [...Array.from({ length: 40 }, (_, i) => `bob ${i}`), ...Array.from({ length: 10 }, (_, i) => `ann ${i}`),
    ...Array.from({ length: 35 }, (_, i) => `bob ${40 + i}`)];
  await together([cat, bob]);
  const shown = ({ posts }) => posts.map((p) => p.text);
  let read = await forum(cat, { op: "thread", space: roomSpace, thread });
  assert.deepEqual(shown(read), ["long\n", ...every.slice(-30)]);
  assert.deepEqual([read.older, read.missing], [true, 45], "and how many are not here");
  const [listed] = (await forum(cat, { op: "open", space: roomSpace })).threads;
  assert.deepEqual([listed.title, listed.posts], ["long", 86], "the list counts them all");
  read = await forum(cat, { op: "olderPosts", space: roomSpace, thread, count: read.count });
  assert.deepEqual(shown(read), ["long\n", ...every.slice(-60)]);
  assert.deepEqual([read.older, read.missing], [true, 15]);
  read = await forum(cat, { op: "olderPosts", space: roomSpace, thread, count: read.count });
  assert.deepEqual(shown(read), ["long\n", ...every]);
  assert.deepEqual([read.older, read.missing], [false, 0], "nothing older is left");
  // Read again, it stays as it is, with what is new.
  await say(bob, "bob", 75, 76);
  await until(async () => shown(await forum(cat, { op: "thread", space: roomSpace, thread, count: 90 })).at(-1) === "bob 75", 8000, "the new one");
});

/** A forum that answers no request for what is older, as if its node had gone. */
const cutOff = await appBundle("forum", { patch: ["async function serveOlder(peer, r) {",
  "async function serveOlder(peer, r) {\n      return EMPTY;"] });

test("a thread whose start was not read as its peer went is listed once a peer has it", async () => {
  const [bob, cat] = await Promise.all(["bob", "cat"].map((n) => full(n)));
  await alone(bob);
  const { thread } = await forum(bob, { op: "start", space: roomSpace, title: "long", text: "" });
  for (let i = 0; i < 35; i++) await forum(bob, { op: "reply", space: roomSpace, thread, text: `bob ${i}` });
  await bob.install(cutOff);
  await together([bob, cat]);
  assert.deepEqual(await titles(cat, roomSpace), [], "its title is not here yet");
  await bob.install(bundles.forum);
  await bob.context({ rooms: [{ id: ROOM, name: "town", members: [bob.me, cat.me] }] });
  assert.deepEqual(await titles(cat, roomSpace), ["long"]);
});

test("posts held are shown though nobody linked has the older ones of others", async () => {
  const [ann, bob, cat] = await Promise.all(["ann", "bob", "cat"].map((n) => full(n)));
  await together([ann, bob]);
  const { thread } = await forum(ann, { op: "start", space: roomSpace, title: "long", text: "" });
  await until(async () => (await titles(bob, roomSpace)).includes("long"), 8000, "bob has it");
  for (const [n, who, count] of [[ann, "ann", 5], [bob, "bob", 40]]) {
    for (let i = 0; i < count; i++) await forum(n, { op: "reply", space: roomSpace, thread, text: `${who} ${i}` });
  }
  await until(async () => (await forum(ann, { op: "thread", space: roomSpace, thread })).posts.at(-1).text === "bob 39", 8000, "ann has them all");
  await ann.install(cutOff);
  await together([cat, ann]);
  const read = await forum(cat, { op: "thread", space: roomSpace, thread });
  assert.deepEqual([read.posts.length, read.missing], [31, 10], "the start and Bob's newest 30");
  const more = await forum(cat, { op: "olderPosts", space: roomSpace, thread, count: read.count });
  assert.deepEqual([more.posts.length, more.missing, more.older], [36, 10, true], "and Ann's five");
});

test("what a persona changes on one device reaches who has only the end of what it wrote there", async () => {
  const root = await P.root(await P.newPhrase(new Uint8Array(16).fill(31)), 1000);
  const [laptop, bob] = [await full("laptop", root), await full("bob")];
  const phone = await fullOf("phone", deviceOf(laptop.boot.id));
  const persona = async (n, request) => dec(await n.ui("persona", enc(request)));
  const inRoom = async (...nodes) => {
    const room = { id: ROOM, name: "town", members: nodes.map((n) => n.me) };
    for (const n of nodes) await n.context({ rooms: [room] });
  };
  for (const [a, b] of [[laptop, bob], [laptop, phone], [phone, bob]]) await link(a, b);
  await inRoom(laptop, phone, bob);
  const { code } = await persona(phone, { op: "status" });
  await persona(laptop, { op: "add", code, name: "phone" });
  const stands = async () => (await persona(phone, { op: "status" })).state;
  await until(async () => (await stands()) === "current", 8000, "the phone is added");
  await inRoom(laptop, phone, bob);

  // The laptop starts a thread and answers it. The phone changes both, and then writes on.
  const { thread } = await forum(laptop, { op: "start", space: roomSpace, title: "Trip", text: "" });
  const say = (n, text) => forum(n, { op: "reply", space: roomSpace, thread, text });
  const read = async (n) => (await forum(n, { op: "thread", space: roomSpace, thread })).posts;
  await say(laptop, "my address");
  await until(async () => (await read(phone)).length === 2, 8000, "the phone has both");
  const [start, was] = await read(phone);
  await forum(phone, { op: "edit", space: roomSpace, thread, link: start.link, title: "Trip, moved", text: "" });
  await forum(phone, { op: "delete", space: roomSpace, thread, link: was.link });
  for (let i = 0; i < 35; i++) await say(phone, `phone ${i}`);
  await until(async () => (await read(bob)).at(-1).text === "phone 34", 8000, "bob has it all");

  // Cat reads the thread from Bob: the phone's lane is read back, as it may change the start.
  const cat = await full("cat");
  await link(cat, bob);
  await inRoom(cat, bob);
  assert.equal((await read(cat))[0].text, "Trip, moved\n");
  await until(async () => (await holds(cat, "my address")) !== "pinned", 8000, "cat lets go of it");
  const { posts } = await forum(cat, { op: "thread", space: roomSpace, thread, count: 90 });
  assert.equal(posts.find((p) => p.link === was.link).deleted, true);
});

test("a reply to a thread, from a node holding only part of what it wrote before", async () => {
  const [ann, bob] = await Promise.all(["ann", "bob"].map((n) => full(n)));
  await together([ann, bob]);
  const threads = [];
  for (const title of ["one", "two"]) threads.push((await forum(ann, { op: "start", space: roomSpace, title, text: "" })).thread);
  // Both with their bodies: a thread whose body has not come yet is listed untitled.
  await until(async () => (await titles(bob, roomSpace)).sort().join() === "one,two", 8000, "bob has both");
  // Ann's forum is cleared. She replies in one thread having read nothing else.
  await cleared(ann, [ann, bob]);
  await forum(ann, { op: "reply", space: roomSpace, thread: threads[1], text: "still here" });
  await until(async () => (await forum(bob, { op: "thread", space: roomSpace, thread: threads[1] })).posts.length === 2, 8000, "bob gets the reply, after her first post");
  assert.equal((await forum(bob, { op: "thread", space: roomSpace, thread: threads[0] })).posts.length, 1, "and keeps her other thread");
});

test("a node that cleared its forum starts a thread before it reads anything: it goes on from its own history", async () => {
  const [ann, bob] = await Promise.all(["ann", "bob"].map((n) => full(n)));
  await together([ann, bob]);
  const threads = [];
  for (const title of ["one", "two"]) threads.push((await forum(ann, { op: "start", space: roomSpace, title, text: "" })).thread);
  // Both with their bodies: a thread whose body has not come yet is listed untitled.
  await until(async () => (await titles(bob, roomSpace)).sort().join() === "one,two", 8000, "bob has both");
  await cleared(ann, [ann, bob]);
  await forum(ann, { op: "start", space: roomSpace, title: "three", text: "" });
  await until(async () => (await titles(bob, roomSpace)).includes("three"), 8000, "bob takes the new thread");
  // And what she wrote before is still hers to write in.
  await forum(ann, { op: "reply", space: roomSpace, thread: threads[0], text: "still mine" });
  await until(async () => (await forum(bob, { op: "thread", space: roomSpace, thread: threads[0] })).posts.length === 2, 8000, "bob takes the reply");
  assert.deepEqual((await titles(ann, roomSpace)).sort(), ["one", "three", "two"]);
});

test("a thread in a circle is read only by its members", async () => {
  const [owner, member, outsider] = await Promise.all(["owner", "member", "outsider"].map((n) => full(n)));
  await together([owner, member, outsider]);
  const { id: circle, code } = (await circles(owner, { op: "create", name: "book club" })).circles[0];
  // The member asks to join with the circle's code, and the owner lets it in.
  await circles(member, { op: "knock", code });
  const asked = async () => (await circles(owner, { op: "state" })).circles[0].requests.find((r) => r.key === member.me);
  await until(asked, 8000, "the owner hears the member ask");
  await circles(owner, { op: "accept", circle, knock: (await asked()).knock });
  const space = "02" + circle;
  await until(async () => (await forum(member, { op: "spaces" })).spaces.some((s) => s.context === space), 8000, "the member has the circle");
  const { thread } = await forum(owner, { op: "start", space, title: "Next book", text: "Suggestions?" });
  await until(async () => (await titles(member, space)).includes("Next book"), 8000, "the member reads it");
  // The outsider is not in the circle, has no such space, and is served nothing of it.
  assert.ok(!(await forum(outsider, { op: "spaces" })).spaces.some((s) => s.context === space));
  await assert.rejects(forum(outsider, { op: "open", space }), /not a space this node is in/);
  await assert.rejects(forum(outsider, { op: "thread", space, thread }).then((a) => { if (a.posts.length === 0) throw new Error("nothing held"); }), /nothing held/);
});

test("under a persona: posts follow it to a new device, and keep their author", async () => {
  const root = await P.root(await P.newPhrase(new Uint8Array(16).fill(8)), 1000);
  const ann = await full("ann", root), bob = await full("bob");
  await together([ann, bob]);
  const { me: annId } = await forum(ann, { op: "spaces" });
  assert.equal(annId, hex(ann.boot.id), "the forum writes as the persona, not the node key");
  const { thread } = await forum(ann, { op: "start", space: roomSpace, title: "Moving", text: "New laptop soon." });
  await until(async () => (await titles(bob, roomSpace)).includes("Moving"), 8000, "bob reads ann");

  // Ann's laptop is stolen, and the thief writes as her. Her phrase puts a new one in its place,
  // which gets her forum tree back from Bob before it writes.
  await forum(ann, { op: "reply", space: roomSpace, thread, text: "Send money." });
  await forum(ann, { op: "start", space: roomSpace, title: "Spam", text: "Buy." });
  await until(async () => (await titles(bob, roomSpace)).includes("Spam"), 8000, "bob reads the thief");
  // The thief deletes her first post too. Bob lets its body go, into the cache.
  const [moving] = (await forum(ann, { op: "thread", space: roomSpace, thread })).posts;
  await forum(ann, { op: "delete", space: roomSpace, thread, link: moving.link });
  const body = "Moving\nNew laptop soon.";
  await until(async () => (await holds(bob, body)) === "cached", 8000, "bob lets it go");
  const fresh = await full("ann-new", root, bob);
  await link(fresh, bob);
  const room = { id: ROOM, name: "town", members: [fresh.me, bob.me] };
  await bob.context({ rooms: [room] });
  await fresh.context({ rooms: [room] });
  assert.equal(fresh.booted.state, "current");
  await new Promise((r) => setTimeout(r, 300));
  const again = await forum(fresh, { op: "spaces" });
  assert.equal(again.me, annId);
  // It writes once its user confirms what was found, that Bob has too: the post, and the
  // thief's three, which they leave out. Until then none of it shows.
  const reply = () =>
    forum(fresh, { op: "reply", space: roomSpace, thread, text: "Got it. Same me." });
  await assert.rejects(reply(), /confirm your latest posts in the Persona app/);
  const { latest } = dec(await fresh.ui("persona", enc({ op: "status" })));
  const { versions: [found] } = latest.find((l) => l.app === "forum");
  const says = ["Moving New laptop soon.", "Send money.", "Spam Buy.", "deleted a post"];
  assert.deepEqual(found.posts.map((p) => p.text), says);
  assert.deepEqual(found.peers.map((p) => [p.peer, p.same]), [[bob.me, true]]);
  assert.deepEqual((await forum(fresh, { op: "thread", space: roomSpace, thread })).posts, []);
  const kept = keeping(latest, found.posts.slice(1).map((p) => p.id));
  await fresh.ui("persona", enc({ op: "confirm", kept }));
  await reply();
  const read = async () => (await forum(bob, { op: "thread", space: roomSpace, thread })).posts;
  await until(async () => (await read()).at(-1).text === "Got it. Same me.", 8000, "bob gets the new device's post");
  const posts = await read();
  assert.deepEqual(await titles(bob, roomSpace), ["Moving"], "and the thief's thread is gone");
  assert.deepEqual(posts.map((p) => p.author), [annId, annId], "both posts are the persona's");
  // Her first post counts again: Bob holds its body for good again, and her new device gets
  // it from his cache.
  assert.deepEqual([posts[0].text, await holds(bob, body)], [body, "pinned"]);
  const [first] = (await forum(fresh, { op: "thread", space: roomSpace, thread })).posts;
  assert.deepEqual([first.text, await holds(fresh, body)], [body, "pinned"]);
});

test("a key used on two devices: its user takes one version or the other, and confirms it", async () => {
  const root = await P.root(await P.newPhrase(new Uint8Array(16).fill(12)), 1000);
  const [bob, cat] = [await full("bob"), await full("cat")];
  // Two browsers with Ann's key write apart: Bob reads the one, and Cat the other.
  const boot = await bootFrom(root);
  for (const [device, reader, title] of [["laptop", bob, "Blue"], ["phone", cat, "Red"]]) {
    const ann = await fullOf(device, boot);
    await together([ann, reader]);
    await forum(ann, { op: "start", space: roomSpace, title, text: `Paint it ${title}.` });
    await until(async () => (await titles(reader, roomSpace)).includes(title), 8000, title);
  }
  const fresh = await full("ann-new", root, bob);
  const rooms = [{ id: ROOM, name: "town", members: [fresh.me, bob.me, cat.me] }];
  for (const n of [bob, cat]) {
    await link(fresh, n);
    await n.context({ rooms });
  }
  await fresh.context({ rooms });
  const persona = async (request) => dec(await fresh.ui("persona", enc(request)));
  const found = async () =>
    (await persona({ op: "status" })).latest?.find((l) => l.app === "forum")?.versions ?? [];
  await until(async () => (await found()).length === 2, 8000, "both versions are here");
  const texts = (await found()).map((v) => [v.peers.map((p) => p.peer), v.posts.map((p) => p.text)]);
  const each = [[[bob.me], ["Blue Paint it Blue."]], [[cat.me], ["Red Paint it Red."]]];
  const byText = (a, b) => (a[1][0] < b[1][0] ? -1 : 1);
  assert.deepEqual(texts.sort(byText), each, "with who has which, and what they say");

  // She picks Cat's, and once she confirms everyone has that one, with its text.
  const { latest } = await persona({ op: "status" }), title = "Red";
  const cats = (versions) => versions.find((v) => v.peers.some((p) => p.peer === cat.me)) ?? versions[0];
  await persona({ op: "confirm", kept: keeping(latest, [], cats) });
  await forum(fresh, { op: "open", space: roomSpace });
  for (const n of [bob, cat]) {
    await until(async () => (await titles(n, roomSpace)).join() === title, 8000, n.name);
    const { threads } = await forum(n, { op: "open", space: roomSpace });
    const { posts } = await forum(n, { op: "thread", space: roomSpace, thread: threads[0].thread });
    assert.deepEqual(posts.map((p) => p.text), [`${title}\nPaint it ${title}.`], n.name);
  }
});

test("a retired device's posts stay, and reach newcomers from whoever has them", async () => {
  const root = await P.root(await P.newPhrase(new Uint8Array(16).fill(24)), 1000);
  const [laptop, bob] = [await full("laptop", root), await full("bob")], id = laptop.boot.id;
  const phone = await fullOf("phone", deviceOf(id));
  const persona = async (n, request) => {
    const a = dec(await n.ui("persona", enc(request)));
    if (!a.ok) throw new Error(`${n.name}: ${a.error}`);
    return a;
  };
  const inRoom = async (...nodes) => {
    const room = { id: ROOM, name: "town", members: nodes.map((n) => n.me) };
    for (const n of nodes) await n.context({ rooms: [room] });
  };
  for (const [a, b] of [[laptop, bob], [laptop, phone], [phone, bob]]) await link(a, b);
  await inRoom(laptop, phone, bob);
  const { code } = await persona(phone, { op: "status" });
  const { devices: [, { ref }] } = await persona(laptop, { op: "add", code, name: "phone" });
  const stands = async () => (await persona(phone, { op: "status" })).state;
  await until(async () => (await stands()) === "current", 8000, "the phone is added");
  await inRoom(laptop, phone, bob);
  const start = (n, title) => forum(n, { op: "start", space: roomSpace, title, text: "" });
  await start(laptop, "Laptop's");
  await start(phone, "Phone's");
  const has = async (n, ...want) => {
    const got = async () => (await titles(n, roomSpace)).sort().join();
    await until(async () => (await got()) === want.sort().join(), 8000, `${n.name} to have ${want}`)
      .catch(async (e) => { throw new Error(`${e.message}, not ${await got()}`); });
  };
  for (const n of [laptop, bob]) await has(n, "Laptop's", "Phone's");

  // Retired, it asks nothing, and the laptop's forum says how far it goes as it is next opened.
  const { latest } = await persona(laptop, { op: "retire", ref });
  assert.equal(latest, null);
  const heard = async (n) =>
    (await persona(n, { op: "find", id: hex(id) })).devices.find((d) => d.ref === ref).retired;
  for (const n of [bob, phone]) await until(() => heard(n), 8000, `${n.name} hears`);
  await assert.rejects(start(phone, "Late"), /key/);
  await forum(laptop, { op: "open", space: roomSpace });
  for (const n of [laptop, bob]) await has(n, "Laptop's", "Phone's");
  // Dan is new, and meets Bob alone, who was sent each device's first thread as it was started:
  // he gets both.
  const dan = await full("dan");
  await link(dan, bob);
  await inRoom(dan, bob);
  await has(dan, "Laptop's", "Phone's");

  // The phrase puts a new laptop in the place of the first. It is asked of that one's posts
  // alone: the phone's are here already, as they are for anyone.
  const fresh = await full("fresh", root, bob);
  await link(fresh, bob);
  await inRoom(fresh, bob);
  await forum(fresh, { op: "open", space: roomSpace });
  const asked = async () => (await persona(fresh, { op: "status" })).latest
    .filter((l) => l.app === "forum").map((l) => [l.device, l.versions[0].posts.map((p) => p.text)]);
  await until(async () => (await asked()).length > 0, 8000, "it is asked");
  assert.deepEqual(await asked(), [["laptop", ["Laptop's"]]]);
  await persona(fresh, { op: "confirm", kept: keeping((await persona(fresh, { op: "status" })).latest) });
  for (const n of [fresh, bob]) await has(n, "Laptop's", "Phone's");
});

test("a member whose forum never answers holds up neither reading nor writing", async () => {
  const options = { requestMs: 700 };
  const [ann, bob] = [await full("ann", null, null, options), await full("bob", null, null, options)];
  // Mute runs persona, and an app that takes every forum request and answers none.
  const mute = await standUp("mute");
  await mute.install(bundles.persona);
  await mute.install(authorBundle(sodium, author, {
    app: "mute", version: 1, modules: [], protocols: ["forum"], guestRequires: [], guestConfig: {},
    guestSource: `${guestOpFraming()}
function onPeer() { globalThis.__deferred = true; return new Promise(() => {}); }
function onHost() { return new Uint8Array(0); }`,
  }).blob);
  await alone(ann);
  await forum(ann, { op: "start", space: roomSpace, title: "Held", text: "" });
  await together([ann, mute, bob]);

  // Read as held here, at once; mute's turn to be caught up from ends with nothing.
  const call = async (request) => dec(await ann.ui("forum", enc({ space: roomSpace, ...request })));
  const before = performance.now(), opened = await call({ op: "open" });
  assert.deepEqual([opened.threads.map((t) => t.title), performance.now() - before < 500], [["Held"], true]);
  assert.deepEqual(await call({ op: "catchUp", peer: mute.me }), { ok: true, came: false });
  // A thread is synced with every member before it is written in: bob still gets the reply.
  const thread = opened.threads[0].thread;
  await forum(ann, { op: "reply", space: roomSpace, thread, text: "anyone?" });
  await until(async () => (await forum(bob, { op: "thread", space: roomSpace, thread })).posts.length === 2, 8000, "bob gets the reply");
});

test("a persona on two devices: both write, and a stolen one's place is taken", async () => {
  const root = await P.root(await P.newPhrase(new Uint8Array(16).fill(22)), 1000);
  const laptop = await full("laptop", root), bob = await full("bob"), id = laptop.boot.id;
  const device = (name) => fullOf(name, deviceOf(id));
  const persona = async (n, request) => {
    const a = dec(await n.ui("persona", enc(request)));
    if (!a.ok) throw new Error(`${n.name}: ${a.error}`);
    return a;
  };
  const inRoom = async (...nodes) => {
    const room = { id: ROOM, name: "town", members: nodes.map((n) => n.me) };
    for (const n of nodes) await n.context({ rooms: [room] });
  };
  /** Link `n` to `others`, and have the laptop add it: in the place of `over`, or as new. */
  const joins = async (n, others, over) => {
    for (const o of others) await link(n, o);
    await inRoom(n, ...others);
    const { code } = await persona(n, { op: "status" });
    const { devices } = await persona(laptop, { op: "add", code, name: n.name, over });
    const stands = async () => (await persona(n, { op: "status" })).state;
    await until(async () => (await stands()) === "current", 8000, `${n.name} to be added`);
    await inRoom(n, ...others);
    return devices.at(-1).ref;
  };
  await link(laptop, bob);
  const phone = await device("phone"), was = await joins(phone, [laptop, bob]);
  const trip = { op: "start", space: roomSpace, title: "Trip", text: "When?" };
  const { thread } = await forum(laptop, trip);
  const say = (n, text) => forum(n, { op: "reply", space: roomSpace, thread, text });
  const read = async (n) => (await forum(n, { op: "thread", space: roomSpace, thread })).posts;
  const saysAll = async (n, texts) => {
    const got = async () => (await read(n)).map((p) => p.text).sort().join();
    const want = [...texts].sort().join();
    await until(async () => (await got()) === want, 8000, `${n.name} to have ${want}`)
      .catch(async (e) => { throw new Error(`${e.message}, not ${await got()}`); });
  };
  const has = async () => (await titles(phone, roomSpace)).includes("Trip");
  await until(has, 8000, "the phone has it");
  await Promise.all([say(laptop, "From the laptop"), say(phone, "From the phone")]);
  const both = ["Trip\nWhen?", "From the laptop", "From the phone"];
  for (const n of [bob, laptop, phone]) await saysAll(n, both);
  assert.ok((await read(bob)).every((p) => p.author === hex(id)), "all are hers");

  // The phone is stolen, and the thief writes. The one bought in its place takes over.
  await say(phone, "Send money");
  await saysAll(bob, [...both, "Send money"]);
  const next = await device("next");
  await joins(next, [laptop, bob], was);
  await assert.rejects(say(next, "Too soon"), /confirm your latest posts/);
  await say(laptop, "Still here");
  const found = async () => (await persona(next, { op: "status" })).latest
    .find((l) => l.app === "forum");
  await until(async () => (await found())?.versions[0].posts.length === 2, 8000, "the phone's two posts");
  const { latest } = await persona(next, { op: "status" });
  await persona(next, { op: "confirm", kept: keeping(latest, [(await found()).versions[0].posts[1].id]) });
  await say(next, "New phone");
  for (const n of [bob, laptop, next]) await saysAll(n, [...both, "Still here", "New phone"]);
  // The thief's key adds nothing more, on her own laptop least of all.
  await say(phone, "More money").catch(() => {});
  for (const n of [bob, laptop]) await saysAll(n, [...both, "Still here", "New phone"]);
  // Bob, with his forum cleared, gets it all from her two devices, under the keys they have.
  await cleared(bob, [bob, laptop, next]);
  await saysAll(bob, [...both, "Still here", "New phone"]);
});
