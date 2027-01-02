// The three together, in real seedkernel hosts: forum threads in a room and in a circle,
// written under personas, and read across the loss of a persona's device.
//
//   node --test test/forum.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

import { authorBundle, guestOpFraming } from "seedkernel-wasm/bundle-author";
import { author, sodium, standUp, link, until, appBundle } from "./nodes.mjs";
import { PersonaPhrase as P, bootFrom, deviceOf } from "./persona-seed.mjs";

import { APP_OP_NEXT } from "../browser/app-api.js";
import { toJson as enc, fromJson as dec } from "../browser/bytes.js";
const hex = (b) => Buffer.from(b).toString("hex");
const bundles = {};
for (const label of ["persona", "circles", "forum"]) bundles[label] = await appBundle(label);
const ROOM = "aa".repeat(32);

/** A node with every app: the first device of the phrase of `root`, or the one after it, with
 *  the phrase typed on node `on`; or with no root, a key of its own. `booted` is the persona
 *  app's answer to `boot`. */
const full = async (name, root = null, on = null, options = {}) => await fullOf(name,
  root ? await bootFrom(root, on ? { on, after: "laptop" } : {}) : null, options);
async function fullOf(name, boot, options = {}) {
  const n = await standUp(name, { ...options, ...(boot ? { identity: boot.identity } : {}) });
  const answer = await n.install(bundles.persona, { note: boot?.note, from: boot?.from });
  n.booted = dec(answer);
  for (const label of ["circles", "forum"]) await n.install(bundles[label]);
  n.boot = boot;
  return n;
}
/** What the view asks again once something came that it asked for. */
const AGAIN = { older: "open", all: "open", olderPosts: "thread", keepWhole: "copies" };
/** A call of forum's view. It opens a space or a thread by asking for news of it, and draws it
 *  again once that is read, as here. */
const forum = async (n, request) => {
  const { op } = request, call = async (request) => {
    const a = dec(await n.ui("forum", enc(request)));
    if (!a.ok) throw new Error(`${n.name}: ${a.error}`);
    return a;
  };
  if (["open", "thread"].includes(op)) await call({ ...request, op: "catchUp" }).catch(() => {});
  else {
    const a = await call(request);
    if (!AGAIN[op]) return a;
    request = { ...request, op: AGAIN[op], count: a.count };
  }
  await n.idle();
  return await call(request);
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
  const [ann, bob, cat] = [await full("ann", null, null, { requestMs: 600 }), await full("bob"), await full("cat")];
  await bob.install(await appBundle("forum", { patch: ["  if (m?.blobs) return await",
    `  if (m?.blobs && await fs.get("mute")) return new Promise(() => {});
  if (m?.blobs) return await`] }));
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
  // And those she posts after that, but for some that nobody has any more.
  const annForum = ann.apps.get("forum").fs, later = [];
  for (let i = 0; i < 12; i++) {
    const image = Uint8Array.from([...bytes, i]);
    await forum(ann, { op: "start", space: roomSpace, title: `more ${i}`, text: "", image });
    const h = "x." + hex(await crypto.subtle.digest("SHA-256", image));
    if (i < 6) await annForum.delete(h);
    else later.push(h);
  }
  const has = async (keys) => (await Promise.all(keys.map((k) => bobFs.get(k)))).every(Boolean);
  await until(() => has(later), 8000, "bob has them");

  // Ann asks who keeps her posts: bob, checked on one of them, linked now. Cat sees the same.
  const after = await copies(ann);
  const byBob = after.holders.find((h) => h.peer === bob.me);
  assert.deepEqual([byBob.trees[annId], byBob.proved, byBob.live], ["current", true, true]);
  assert.equal((await copies(cat)).holders.find((h) => h.peer === bob.me).trees[annId], "current");

  // A holder that falls asleep before it is checked has not failed.
  const proved = async () => (await copies(ann)).holders.find((h) => h.peer === bob.me).proved;
  await bobFs.put("mute", new Uint8Array(1));
  assert.equal(await proved(), null);
  await bobFs.delete("mute");
  await forum(bob, { op: "open", space: roomSpace });      // awake, he asks ann for news

  // A holder that says it keeps the posts whole but has thrown their bodies away fails the check.
  for (const k of await bobFs.list("x.")) if (k !== "x." + hash) await bobFs.delete(k);
  assert.equal(await proved(), false);

  // Bob, who gets those back, stops keeping them whole.
  await forum(bob, { op: "open", space: roomSpace });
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

test("an image is held for good while a post of someone kept shows it", async () => {
  const [ann, bob, cat] = await Promise.all(["ann", "bob", "cat"].map((n) => full(n)));
  await alone(ann);
  const jpeg = (n) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...Array(200).fill(n)]);
  const hashOf = async (image) => hex(await crypto.subtle.digest("SHA-256", image));
  const holdsImage = async (n, image) => {
    const { fs } = n.apps.get("forum"), h = await hashOf(image);
    if (!(await fs.get("x." + h))) return null;
    return (await fs.get("xu." + h)) ? "cached" : "pinned";
  };
  const post = async (n, title, image) => {
    const start = { op: "start", space: roomSpace, title, text: "", image };
    return (await forum(n, start)).thread;
  };
  /** Ann changes the first post of `thread`. */
  const change = async (thread, request) => {
    const { posts: [{ link }] } = await forum(ann, { op: "thread", space: roomSpace, thread });
    await forum(ann, { ...request, space: roomSpace, thread, link });
  };
  const sees = (n, title) => async () => (await titles(n, roomSpace)).includes(title);

  // One that an edit takes the place of is shown no more.
  const old = jpeg(1), edited = jpeg(2), first = await post(ann, "first", old);
  assert.equal(await holdsImage(ann, old), "pinned");
  await change(first, { op: "edit", text: "", image: edited });
  assert.equal(await holdsImage(ann, old), "cached");
  assert.equal(await holdsImage(ann, edited), "pinned");

  // Bob has looked at one of Ann's as he says to keep her posts, and nobody is asked for it.
  const both = jpeg(3), second = await post(ann, "second", both), hash = await hashOf(both);
  await together([ann, bob, cat]);
  await until(sees(bob, "second"), 8000, "bob sees it");
  await forum(bob, { op: "image", space: roomSpace, thread: second, hash });
  assert.equal(await holdsImage(bob, both), "cached", "looked at, and not kept");
  const author = (await forum(ann, { op: "copies", space: roomSpace })).me, { workAll } = bob;
  bob.workAll = () => {};
  await bob.ui("forum", enc({ op: "keepWhole", space: roomSpace, author, on: true }));
  assert.equal(await holdsImage(bob, both), "pinned", "at once");
  bob.workAll = workAll;

  // Cat, whose posts Bob does not keep, shows it too. He lets it go once Ann's is deleted.
  await post(cat, "third", both);
  await until(sees(bob, "third"), 8000, "bob sees cat's");
  assert.equal(await holdsImage(bob, both), "pinned");
  await change(second, { op: "delete" });
  const letGo = async () => (await holdsImage(bob, both)) === "cached";
  await until(letGo, 8000, "bob lets it go");
  assert.equal(await holdsImage(cat, both), "pinned", "her own");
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
  // Let go as the deletion arrives, with nothing read by a view: into the cache, in case the
  // deletion is cut.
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

test("a thread opened while its space is caught up on keeps no other from coming", async () => {
  const [ann, bob] = await Promise.all(["ann", "bob"].map((n) => full(n)));
  await alone(ann);
  const threads = [];
  for (const title of ["one", "two", "three"]) {
    threads.push((await forum(ann, { op: "start", space: roomSpace, title, text: "" })).thread);
  }
  await together([ann, bob]);
  assert.equal((await titles(bob, roomSpace)).length, 3);
  // Ann answers in each while Bob is away.
  await alone(ann);
  for (const thread of threads) {
    await forum(ann, { op: "reply", space: roomSpace, thread, text: "more" });
  }
  await ann.context({ rooms: [{ id: ROOM, name: "town", members: [ann.me, bob.me] }] });
  await bob.idle();

  // He opens the newest once her logs are read, and what they show is still to come.
  bob.work = () => {};
  const next = () => bob.op("forum", APP_OP_NEXT, Buffer.from(ann.me, "hex"));
  const view = async (request) => dec(await bob.ui("forum", enc({ space: roomSpace, ...request })));
  await view({ op: "catchUp" });
  for (let i = 0; i < 2; i++) await next();
  await view({ op: "catchUp", thread: threads.at(-1) });
  while ((await next()).length);
  for (const thread of threads) assert.equal((await view({ op: "thread", thread })).posts.length, 2);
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
  // The laptop's clock is ahead: what the phone changes after it counts all the same.
  const ahead = ["now = () => Date.now(), maxAnswer", "now = () => Date.now() + 60000, maxAnswer"];
  await laptop.install(await appBundle("forum", { patch: ahead }));
  await inRoom(laptop, phone, bob);
  await forum(laptop, { op: "edit", space: roomSpace, thread, link: start.link, title: "Trip?", text: "" });
  await until(async () => (await read(phone))[0].text === "Trip?\n", 8000, "the phone has that");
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

test("a node that cleared its forum, refused at first, reads what it wrote before it writes on", async () => {
  const [ann, bob] = await Promise.all(["ann", "bob"].map((n) => full(n)));
  // Bob does not say that she may read now, so that she goes by having been refused alone.
  await bob.install(await appBundle("forum",
    { patch: [`sendNews = sendAs(FORUM, "news")`, "sendNews = async () => {}"] }));
  await together([ann, bob]);
  await forum(ann, { op: "start", space: roomSpace, title: "one", text: "" });
  await until(async () => (await titles(bob, roomSpace)).join() === "one", 8000, "bob has it");
  // Bob's shell does not say yet that she is in the room as she reads from him.
  await alone(bob);
  await cleared(ann, [ann, bob]);
  await bob.context({ rooms: [{ id: ROOM, name: "town", members: [ann.me, bob.me] }] });
  await forum(ann, { op: "start", space: roomSpace, title: "two", text: "" });
  for (const n of [ann, bob]) {
    await until(async () => (await titles(n, roomSpace)).sort().join() === "one,two", 8000, `${n.name} has both`);
  }
});

test("the list says what is new in a thread: others' posts since its user last saw it here", async () => {
  const [ann, bob, cat] = await Promise.all(["ann", "bob", "cat"].map((n) => full(n)));
  await together([ann, bob, cat]);
  const say = (n, text) => forum(n, { op: "reply", space: roomSpace, thread, text });
  const see = (n) => forum(n, { op: "thread", space: roomSpace, thread, seen: true });
  const news = async (n) => {
    const { threads: [t] } = await forum(n, { op: "open", space: roomSpace });
    return [t?.news, t?.opened];
  };
  const { thread } = await forum(ann, { op: "start", space: roomSpace, title: "Trip", text: "" });
  await until(async () => String(await news(bob)) === "1,false", 8000, "bob has it, never opened");
  await forum(bob, { op: "thread", space: roomSpace, thread });
  assert.deepEqual(await news(bob), [1, false], "what is read and not seen stays new");
  await see(bob);
  assert.deepEqual(await news(bob), [0, true]);
  await say(bob, "mine");
  await say(ann, "one");
  await say(cat, "two");
  await until(async () => String(await news(bob)) === "2,true", 8000, "his own are not new to him");
  await see(bob);
  const { posts } = await see(ann), { link } = posts.find((p) => p.text === "one");
  await forum(ann, { op: "edit", space: roomSpace, thread, link, text: "one, edited" });
  await until(async () => (await see(cat)).posts.some((p) => p.edited), 8000, "cat has the edit");
  assert.deepEqual(await news(bob), [0, true], "and an edit is no new post");
});

test("a thread shows all that is new in it, as such, however far up it goes, and once", async () => {
  const [ann, bob] = await Promise.all(["ann", "bob"].map((n) => full(n)));
  await together([ann, bob]);
  const { thread } = await forum(ann, { op: "start", space: roomSpace, title: "T", text: "" });
  const read = async (n, seen) => {
    const { posts, count, older } = await forum(n, { op: "thread", space: roomSpace, thread, seen });
    return [posts.filter((p) => p.isNew).map((p) => p.text).join(), count, older];
  };
  await until(async () => (await titles(bob, roomSpace)).join() === "T", 8000, "bob has it");
  await read(ann, true);
  // Each writes by themselves, Bob first, so that what is new to Ann is far up.
  for (const n of [ann, bob]) await alone(n);
  for (const text of ["a", "b", "c"]) await forum(bob, { op: "reply", space: roomSpace, thread, text });
  for (let i = 0; i < 35; i++) await forum(ann, { op: "reply", space: roomSpace, thread, text: `${i}` });
  assert.equal((await forum(ann, { op: "open", space: roomSpace })).linked, 0);
  for (const n of [ann, bob]) await n.context({ rooms: [{ id: ROOM, name: "town", members: [ann.me, bob.me] }] });
  const listed = async (n) => await forum(n, { op: "open", space: roomSpace });
  await until(async () => (await listed(ann)).threads[0].news === 3, 8000, "ann hears of bob's three");
  assert.equal((await listed(ann)).linked, 1);
  assert.deepEqual(await read(ann, false), ["a,b,c", 38, false]);
  assert.deepEqual(await read(ann, true), ["a,b,c", 38, false], "until she sees them");
  assert.deepEqual(await read(ann, true), ["", 30, true]);
  await until(async () => (await listed(bob)).threads[0].posts === 39, 8000, "bob has ann's");
  assert.deepEqual(await read(bob, true), ["", 30, true], "one never opened is not marked all over");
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

/** An app that takes every forum request and answers none. */
const mutedForum = authorBundle(sodium, author, {
  app: "forum", version: 1, modules: [], protocols: ["forum"], guestRequires: [], guestConfig: {},
  guestSource: `${guestOpFraming()}
function onPeer() { globalThis.__deferred = true; return new Promise(() => {}); }
function onHost() { return new Uint8Array(0); }`,
}).blob;

test("a member that falls asleep holds up no post, once it was read from", async () => {
  const [ann, bob] = await Promise.all(["ann", "bob"].map((n) => full(n)));
  await together([ann, bob]);
  const { thread } = await forum(ann, { op: "start", space: roomSpace, title: "Hi", text: "" });
  await until(async () => (await titles(bob, roomSpace)).includes("Hi"), 8000, "bob has it");
  await bob.install(mutedForum);
  const before = performance.now();
  for (const text of ["one", "two"]) await forum(ann, { op: "reply", space: roomSpace, thread, text });
  const ms = performance.now() - before;
  assert.ok(ms < 1500, `two replies took ${Math.round(ms)} ms, and bob is waited for 4 seconds`);
});

test("a member whose forum never answers holds up neither reading nor writing", async () => {
  const options = { requestMs: 700 };
  const [ann, bob] = [await full("ann", null, null, options), await full("bob", null, null, options)];
  // Mute runs persona, and an app that takes every forum request and answers none.
  const mute = await standUp("mute");
  await mute.install(bundles.persona);
  await mute.install(mutedForum);
  await alone(ann);
  await forum(ann, { op: "start", space: roomSpace, title: "Held", text: "" });
  await together([ann, mute, bob]);

  // Read as held here, at once; mute's turn to be caught up from ends with nothing.
  const call = async (request) => dec(await ann.ui("forum", enc({ space: roomSpace, ...request })));
  const before = performance.now(), opened = await call({ op: "open" });
  assert.deepEqual([opened.threads.map((t) => t.title), performance.now() - before < 500], [["Held"], true]);
  assert.deepEqual(await call({ op: "catchUp" }), { ok: true });
  // A thread is synced with every member before it is written in: bob still gets the reply.
  const thread = opened.threads[0].thread;
  await forum(ann, { op: "reply", space: roomSpace, thread, text: "anyone?" });
  await until(async () => (await forum(bob, { op: "thread", space: roomSpace, thread })).posts.length === 2, 8000, "bob gets the reply");
});
