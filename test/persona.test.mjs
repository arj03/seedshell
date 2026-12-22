// Persona, in real seedkernel hosts: a node booted from a phrase starts a persona, a new
// device moves it to its next key, which only the phrase's recovery key can, and other apps
// on a node ask the persona service which key an id had and which id a peer is. The attacks
// are those of PERSONA.md's threat model: a node key, current or retired; the main one, with
// the devices it lists; the phrase; and a peer.
//
//   node --test test/persona.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { deriveNodeKey } from "seedkernel-wasm/subkeys";

import { sodium, standUp, link, until, appBundle, probeOf } from "./nodes.mjs";
import { toJson, fromJson } from "../browser/bytes.js";
import { PersonaPhrase as P, keysWith, signWith, bootFrom, deviceOf, keeping } from "./persona-seed.mjs";

const hex = (b) => Buffer.from(b).toString("hex");
const text = (b) => new TextDecoder().decode(b);
const cat = (...p) => Uint8Array.from(Buffer.concat(p.map((x) => Buffer.from(x))));
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; };
const ROUNDS = 1000;        // the phrase's KDF, cut down for the test; the derivation is the same

const persona = await appBundle("persona");
/** An app that asks the persona service, as threadstore's names do: op `ask` hands its bytes on. */
const probe = probeOf("persona");

const personaNode = async (name, root, epoch, how) =>
  await nodeOf(name, root ? await bootFrom(sodium, root, epoch, how) : null);
async function nodeOf(name, boot) {
  const n = await standUp(name, boot ? { identity: boot.identity } : {});
  n.booted = rendered(await n.install(persona, { note: boot?.note }));
  await n.install(probe);
  n.boot = boot;
  return n;
}
/** The view's call for where this node stands. */
const status = async (n) => fromJson(await n.ui("persona", toJson({ op: "status" })));
/** The guest's answer to `boot`: a render for the view, `{ type: "status", ... }`. */
const rendered = (r) => {
  const s = fromJson(r);
  assert.equal(s.type, "status");
  return s;
};
/** The `boot` op again, as the shell sends it when it installs the app again. */
const boot = async (n, note) => rendered(await n.op("persona", "boot", note));
/** A call of the persona service, as threadstore's names make it: JSON, keys and ids in hex. */
const ask = async (n, request) => fromJson(await n.op("probe", "ask", toJson(request)));
/** A key's `ref`, given a main one's by its epoch. */
const refOf = (ref) => (typeof ref === "number" ? ref.toString(16).padStart(16, "0") : ref);
const keyOf = async (n, id, ref = null) => {
  const k = await ask(n, { op: "keyOf", id: hex(id), ref: refOf(ref) });
  return k ? { epoch: parseInt(k.ref, 16), ed: hex(k.key.subarray(0, 32)) } : null;
};
const idOf = (n, key) => ask(n, { op: "idOf", peer: hex(key) });
const admit = (n, id, ref) => ask(n, { op: "admit", id: hex(id), ref: refOf(ref) });
/** The user says the posts shown are their latest, but for those `leftOut` names, by id. */
const confirm = async (n, leftOut) =>
  await act(n, { op: "confirm", kept: keeping((await status(n)).latest, leftOut) });

const phraseOf = (fill) => P.newPhrase(new Uint8Array(16).fill(fill));
const rootOf = async (fill) => await P.root(await phraseOf(fill), ROUNDS);

test("the phrase: 12 words with a checksum, and the view and the bundle agree on the id", async () => {
  const phrase = await phraseOf(9);
  assert.equal(phrase.split(" ").length, 12);
  assert.equal(await P.normalise(`  ${phrase.toUpperCase()}  `), phrase);
  const words = phrase.split(" ");
  words[3] = words[3] === "abandon" ? "ability" : "abandon";
  await assert.rejects(P.normalise(words.join(" ")), /checksum|not a phrase word/);
  const root = await P.root(phrase, ROUNDS);
  const [k0, k1] = await keysWith(sodium)([await P.seed(root, 0), await P.seed(root, 1)]);
  assert.notEqual(hex(k0.subarray(0, 32)), hex(k1.subarray(0, 32)));
  // The node booted from the epoch's seed signs record 0 too, which the recovery key signed
  // in the view, and the bundle derives the id the view did.
  const a = await personaNode("a", root, 0);
  assert.equal(a.boot.record.length, 1 + 4 + 1984 + 1984 + 3373);
  const s = a.booted;
  assert.deepEqual([s.state, s.signed, s.id], ["current", true, hex(a.boot.id)]);
  assert.equal((await status(a)).self, s.id, "the node's own key now names the persona");
});

test("a new device moves the persona to its next key", async () => {
  const root = await rootOf(1);
  const old = await personaNode("old", root, 0);
  const other = await personaNode("other", null, 0);
  await link(old, other);
  await old.context();
  await other.context();
  assert.equal(old.booted.state, "current");
  const id = old.boot.id;
  assert.equal(await admit(old, id, 0), true);
  assert.equal(await admit(old, id, 1), false);
  assert.equal(await admit(old, new Uint8Array(32).fill(9), 0), null, "an unknown log admits nothing");
  // Another node learns the persona from a link: by asking who the peer is.
  await ask(other, { op: "fetch", peer: old.me });
  assert.equal(await idOf(other, old.key), hex(id));
  assert.deepEqual(await keyOf(other, id), { epoch: 0, ed: old.me });

  // The device is lost. The phrase boots a new one at epoch 1, which fetches the log and rotates.
  // Booted before it links, it waits for the log, and the context brings it.
  const fresh = await personaNode("fresh", root, 1);
  assert.equal(fresh.booted.state, "waiting");
  await link(fresh, other);
  await fresh.context();
  await other.context();
  const s = await status(fresh);
  assert.deepEqual([s.state, s.epoch], ["current", 1]);
  await until(async () => (await keyOf(other, id))?.epoch === 1, 8000, "the pushed rotation");
  assert.deepEqual(await keyOf(other, id), { epoch: 1, ed: fresh.me });
  assert.equal(await admit(other, id, 1), true, "the new epoch admits new state");
  assert.equal(await admit(other, id, 0), false, "the retired epoch does not");
  assert.deepEqual(await keyOf(other, id, 0), { epoch: 0, ed: old.me }, "the old key still answers for its epoch");
  assert.equal(await idOf(other, fresh.key), hex(id));
  assert.equal(await idOf(other, old.key), null, "a retired key is nobody");
  // The old device, should an attacker hold it, learns it no longer holds the persona.
  await link(old, fresh);
  await old.context();
  assert.equal((await status(old)).state, "rotated", "asked of the peer as it links");
  // A key list for circles: every key the persona had.
  assert.equal((await ask(other, { op: "keys", id: hex(id) })).length, 2);
});

test("a node booted from no phrase is a persona of its own key; a key two personas name is nobody's", async () => {
  const plain = await personaNode("plain", null, 0);
  assert.deepEqual([plain.booted.state, !!plain.booted.self], ["own", true], "made at the empty boot");
  const asker = await personaNode("asker", null, 0);
  await link(plain, asker);
  await plain.context();
  await asker.context();
  const got = await ask(asker, { op: "fetch", peer: plain.me });
  assert.deepEqual([got.ref, hex(got.key.subarray(0, 32))], [refOf(0), plain.me]);
  const id = await idOf(asker, plain.key);
  assert.ok(id, "the peer's persona, of its own key");
  assert.deepEqual(await keyOf(asker, Buffer.from(id, "hex")), { epoch: 0, ed: plain.me });
  assert.equal(await idOf(plain, plain.key), id, "and the node itself says the same");
  assert.equal((await status(plain)).self, id);

  // A node already a persona is told it is another one with the same key: refused.
  const root = await rootOf(4);
  const a = await personaNode("twice", root, 0);
  assert.equal(a.booted.state, "current");
  const otherRoot = await rootOf(5);
  const forged = await bootFrom(sodium, otherRoot, 0);
  const s = await boot(a, forged.note);
  assert.equal(s.state, "refused");
});

test("a record signed again over the same body is no fork: a reloaded node's own record 0", async () => {
  const root = await rootOf(6);
  const first = await personaNode("first", root, 0);
  assert.equal(first.booted.state, "current");
  const other = await personaNode("other", null, 0);
  await link(first, other);
  await first.context();
  await other.context();
  await ask(other, { op: "fetch", peer: first.me });
  const id = await idOf(other, first.key);
  assert.ok(id);

  // The same seed on a node that lost its store, as a page reloaded: it signs record 0
  // again before it is linked, and signing is randomized, so the record's bytes differ.
  const again = await personaNode("again", root, 0);
  assert.equal(again.me, first.me);
  assert.equal(again.booted.state, "current");
  await link(again, other);
  await again.context();
  await other.context();
  // The peer hears the whole log again, from record 0: the same statement, so no fork.
  await ask(other, { op: "fetch", peer: again.me });
  assert.deepEqual(await keyOf(other, Buffer.from(id, "hex")), { epoch: 0, ed: first.me }, "the persona is not frozen");
  assert.equal(await idOf(other, again.key), id);
});

/** The view's call that signs this node's persona's profile. */
const setProfile = async (n, nick, picture = null) =>
  fromJson(await n.ui("persona", toJson({ op: "profile", nick, picture })));
/** What the shell asks for the context's nicks: `{ [key]: nick }`. */
const names = async (n) => JSON.parse(text(await n.op("persona", "names")));
/** A picture as the view makes one: JPEG bytes. */
const JPEG = cat([0xff, 0xd8, 0xff, 0xe0], Buffer.alloc(200, 7));

test("a persona's nick and picture: signed by its key, kept by peers, and back after a reload and a move", async () => {
  const root = await rootOf(7);
  const a = await personaNode("a", root, 0);
  assert.equal(a.booted.state, "current");
  const b = await personaNode("b", null, 0);
  await link(a, b);
  await a.context();
  await b.context();

  // Set in the view, the profile names this node at once, for the shell's context.
  const s = await setProfile(a, "  ann ", JPEG);
  assert.deepEqual([s.ok, s.profile.nick, s.profile.picture], [true, "ann", JPEG]);
  assert.deepEqual(await names(a), { [a.me]: "ann" });
  // A peer is pushed it, and checks it against the persona's key before it names the key.
  await until(async () => (await names(b))[a.me] === "ann", 8000, "the pushed profile");
  const { nick, picture, hash } = (await ask(b, { op: "profiles", ids: [hex(a.boot.id)] }))[hex(a.boot.id)];
  assert.deepEqual([nick, picture, hash.length], ["ann", JPEG, 64],
    "another app on the node asks the service for the profile, picture and all, named by its hash");
  // A node of no phrase is a persona of its own key, with a profile like any other.
  const own = await setProfile(b, "bob");
  assert.deepEqual([own.ok, own.profile.nick], [true, "bob"]);
  await until(async () => (await names(a))[b.me] === "bob", 8000, "bob's pushed profile");
  assert.equal((await setProfile(a, "x".repeat(33))).ok, false, "a nick is at most 32 characters");
  assert.equal((await setProfile(a, "ann", Uint8Array.of(0))).ok, false, "a picture is a JPEG");

  // A change is the newest, and replaces the one held.
  await setProfile(a, "annie", JPEG);
  await until(async () => (await names(b))[a.me] === "annie", 8000, "the changed nick");

  // The same seed on a node that lost its store, as a reloaded tab: the profile comes back
  // from the peer as soon as they link.
  const again = await personaNode("again", root, 0);
  assert.equal(again.booted.state, "current");
  assert.equal((await status(again)).profile, null);
  await link(again, b);
  await again.context();
  await until(async () => (await status(again)).profile?.nick === "annie", 8000, "the profile back from the peer");
  assert.deepEqual((await status(again)).profile.picture, JPEG);

  // An attacker with the device's key takes another nick.
  await setProfile(again, "mallory");
  await until(async () => (await names(b))[a.me] === "mallory", 8000, "the attacker's nick");

  // A new device moves the persona to the next epoch: it gets the profile back and signs it
  // again with the new key, but for the one left out, and the peer then names that key.
  const fresh = await personaNode("fresh", root, 1);
  await link(fresh, b);
  await fresh.context();
  assert.equal((await status(fresh)).state, "current");
  // It signs nothing until its user, shown what was found and who has the same, confirms it.
  const { profile, latest: [{ app, versions: [found, ...others] }] } = await status(fresh);
  assert.deepEqual([profile.nick, profile.ref, app], ["mallory", refOf(0), "persona"]);
  assert.deepEqual([found.whole, others], [true, []]);
  assert.deepEqual(found.posts.map((p) => p.text), ["nick: ann", "nick: annie", "nick: mallory"]);
  assert.deepEqual(found.peers, [{ peer: b.me, same: true, nick: "bob" }]);
  assert.match((await setProfile(fresh, "too soon")).error, /confirm your latest posts/);
  const confirmed = await confirm(fresh, [found.posts[2].id]);
  assert.equal(confirmed.latest, null);
  assert.equal(confirmed.profile.ref, refOf(1), "the profile signed again at epoch 1");
  assert.equal((await status(fresh)).profile.nick, "annie");
  await until(async () => (await names(b))[fresh.me] === "annie", 8000, "the peer names the new key");
  assert.equal((await names(b))[a.me], undefined, "and not the retired one");
});


test("only a persona restored from its phrase waits to be confirmed, and once", async () => {
  const root = await rootOf(10);
  assert.equal((await status(await personaNode("made", root, 0))).latest, null);
  const again = await personaNode("restored", root, 0, P.AGAIN);
  assert.deepEqual((await status(again)).latest, []);
  assert.equal((await ask(again, { op: "mine" })).held, true, "which the apps hear");
  await confirm(again);
  await boot(again, again.boot.note);
  assert.equal((await status(again)).latest, null);
  assert.equal((await ask(again, { op: "mine" })).held, false);

  // Where the browser loses what an app that signs kept, any persona waits so, and once.
  const made = await personaNode("made once", null, 0);
  await made.context({ lost: 5 });
  assert.match((await setProfile(made, "too soon")).error, /confirm your latest posts/);
  await confirm(made);
  await made.context({ lost: 5 });
  // An app that was still looking says what it found of this key's own posts, and it is not
  // asked of again.
  const versions = [{ posts: [], peers: [], whole: true, here: false }];
  const late = [{ context: "00", place: refOf(0), tree: refOf(0), versions }];
  await ask(made, { op: "found", app: "forum", questions: late });
  assert.equal((await status(made)).latest, null);
  assert.equal((await setProfile(made, "ann")).ok, true);
  await made.context({ lost: 6 });
  assert.equal((await ask(made, { op: "mine" })).held, true);
});

test("a profile a peer offers of a stranger is kept only once an app asks for it", async () => {
  const victim = await personaNode("victim", null, 0);
  const peer = await personaNode("peer", null, 0);
  const spammer = await personaNode("spammer", null, 0);
  await link(peer, spammer);
  await peer.context();
  await spammer.context();
  await setProfile(spammer, "spam");
  await until(async () => (await names(peer))[spammer.me] === "spam", 8000, "the peer keeps spammer's profile");

  await link(victim, peer);
  await victim.context();
  await peer.context();
  assert.deepEqual(await names(victim), {}, "victim does not keep a third-party profile offered by peer");
  const spamId = (await status(spammer)).self;
  const spam = (await ask(victim, { op: "profiles", ids: [spamId] }))[spamId];
  assert.deepEqual([spam.nick, spam.picture], ["spam", null], "a profile asked for is fetched from a linked peer");
});

test("a peer linked before it has Persona is named once it has a profile", async () => {
  const [ann, bob] = [await personaNode("ann", null, 0), await standUp("bob")];
  await link(ann, bob);
  await ann.context();
  await bob.install(persona);
  await bob.context();
  await setProfile(bob, "bob");
  await until(async () => (await names(ann))[bob.me] === "bob", 8000, "ann names bob");
});

test("who keeps a persona: a peer that holds its history to the newest step, and its profile", async () => {
  const root = await rootOf(8);
  const a = await personaNode("a", root, 0);
  const b = await personaNode("b", null, 0);
  await link(a, b);
  await a.context();
  await b.context();
  const copies = async (n) => fromJson(await n.ui("persona", toJson({ op: "copies" })));
  // Linked, b holds a's log, since each peer's own is asked for, and no profile yet.
  const held = (await copies(a)).holders.map((h) => [h.peer, h.log, h.profile]);
  assert.deepEqual(held, [[b.me, "current", false]]);
  await setProfile(a, "ann");
  await until(async () => (await names(b))[a.me] === "ann", 8000, "the pushed profile");
  const got = await copies(a);
  assert.equal(got.records, 1);
  assert.deepEqual(got.holders.map((h) => [h.peer, h.log, h.profile, h.live]), [[b.me, "current", true, true]]);
});

/** A node to be one of the devices of the persona `id`, which asks as it boots. */
const deviceNode = (name, id, fill) => nodeOf(name, deviceOf(sodium, id, fill));
/** A call of the view's that must succeed: where the node stands after it. */
async function act(n, request) {
  const a = fromJson(await n.ui("persona", toJson(request)));
  if (!a.ok) throw new Error(a.error);
  return a;
}
/** List `device` on `main`, by the code it shows: called `name`, or in the `place` of one. */
const list = async (main, device, name, place) =>
  await act(main, { op: "add", code: (await status(device)).code, name, place });
async function meet(...nodes) {
  for (const [i, a] of nodes.entries()) {
    for (const b of nodes.slice(i + 1)) await link(a, b);
  }
  for (const n of nodes) await n.context();
}
/** The main device's list has reached `n`, and names it. */
const listed = (n) =>
  until(async () => (await status(n)).state === "current", 8000, `${n.name} to be listed`);
/** `by` knows `n` as the persona `id`, or with null as nobody. */
const knows = (by, n, id, what) =>
  until(async () => (await idOf(by, n.key)) === id, 8000, what);

test("a persona's other device: listed by the code it shows, it writes as the persona too", async () => {
  const laptop = await personaNode("laptop", await rootOf(21), 0), id = laptop.boot.id;
  const [phone, bob] = [await deviceNode("phone", id, 31), await personaNode("bob", null, 0)];
  await setProfile(laptop, "ann");
  await meet(laptop, phone, bob);
  assert.equal((await status(phone)).state, "asking");
  assert.equal(await idOf(bob, phone.key), null, "it is nobody yet");
  assert.match((await setProfile(phone, "eve")).error, /does not hold a key/);
  const wrong = { op: "add", code: "00".repeat(8), name: "x" };
  await assert.rejects(act(laptop, wrong), /shows that code/);
  await assert.rejects(list(bob, phone, "mine"), /shows that code/, "it asks no other persona");

  const { devices } = await list(laptop, phone, " phone ");
  const [{ name, key, ref }] = devices;
  assert.deepEqual([devices.length, name, key], [1, "phone", phone.me]);
  await knows(bob, phone, hex(id), "bob hears of the phone");
  await listed(phone);
  assert.equal((await status(phone)).latest, null, "with nothing to confirm");
  assert.deepEqual(await names(bob), { [laptop.me]: "ann", [phone.me]: "ann" });
  await assert.rejects(list(laptop, phone, "again"), /has a persona already/);
  await assert.rejects(act(phone, { op: "retire", ref }), /only your main device/);

  // Either may change the profile, and the last change counts.
  assert.equal((await setProfile(phone, "annie")).ok, true);
  for (const n of [bob, laptop]) {
    await until(async () => (await names(n))[laptop.me] === "annie", 8000, "the phone's change");
  }
  await setProfile(laptop, "anna");
  await until(async () => (await names(bob))[phone.me] === "anna", 8000, "the laptop's change");

  // Whoever meets the phone alone learns whose it is, from an app's question.
  const dan = await personaNode("dan", null, 0);
  await link(phone, dan);
  await ask(dan, { op: "fetch", peer: phone.me });
  assert.equal(await idOf(dan, phone.key), hex(id));
  assert.equal(await admit(dan, id, ref), true);

  // Retired, it adds nothing more, and what it wrote stays: its nick.
  await setProfile(phone, "phoney");
  const nick = async () => (await names(bob))[laptop.me];
  await until(async () => (await nick()) === "phoney", 8000, "the phone's nick");
  const { devices: [retired] } = await act(laptop, { op: "retire", ref });
  assert.deepEqual([retired.name, retired.retired], ["phone", true]);
  await knows(bob, phone, null, "bob hears that it is retired");
  assert.equal(await admit(bob, id, ref), false);
  assert.equal((await keyOf(bob, id, ref))?.ed, phone.me, "still listed");
  assert.equal(await nick(), "phoney");
  assert.match((await setProfile(phone, "late")).error, /does not hold a key/);
  assert.equal((await status(phone)).state, "rotated");

  // The laptop is asked which of the phone's posts are its user's, may write meanwhile, and
  // signs those kept: a newcomer, who takes nothing of the phone's, has them from the laptop.
  const { held, latest: [question] } = await status(laptop);
  const { app, device, versions: [{ posts }] } = question;
  assert.deepEqual([held, app, device], [false, "persona", "phone"]);
  assert.deepEqual(posts.map((p) => p.text), ["nick: annie", "nick: phoney"]);
  assert.equal((await confirm(laptop)).latest, null);
  const eve = await personaNode("eve", null, 0);
  await meet(eve, laptop);
  await until(async () => (await names(eve))[laptop.me] === "phoney", 8000, "eve has the nick");

  // Once the main key moves on, the old one is nobody, in the phone's place too.
  const [{ ref: place }] = (await status(laptop)).devices;
  assert.equal(await admit(bob, id, place), true);
  const fresh = await personaNode("fresh", await rootOf(21), 1);
  await meet(fresh, bob);
  await knows(bob, fresh, hex(id), "bob hears of the move");
  assert.deepEqual([await idOf(bob, laptop.key), await admit(bob, id, place)], [null, false]);
});

test("a stolen device: retired at once, then undone by a new key in its place", async () => {
  const laptop = await personaNode("laptop", await rootOf(22), 0), id = laptop.boot.id;
  const [phone, bob] = [await deviceNode("phone", id, 41), await personaNode("bob", null, 0)];
  await meet(laptop, phone, bob);
  const { devices: [old] } = await list(laptop, phone, "phone");
  await listed(phone);
  await setProfile(phone, "ann");
  await setProfile(phone, "mallory");
  const nick = async () => (await names(bob))[phone.me];
  await until(async () => (await nick()) === "mallory", 8000, "the attacker's nick");

  // The phone is retired at once: its key adds nothing more, and what it wrote stays until a
  // new key takes its place.
  await act(laptop, { op: "retire", ref: old.ref });
  await knows(bob, phone, null, "the stolen key is nobody");
  assert.equal(await admit(bob, id, old.ref), false);
  assert.match((await setProfile(phone, "eve")).error, /does not hold a key/);
  assert.equal((await names(bob))[laptop.me], "mallory");

  const next = await deviceNode("new phone", id, 42);
  await link(next, laptop);
  await link(next, bob);
  for (const n of [next, laptop, bob]) await n.context();
  const [{ ref: place }] = (await status(laptop)).devices;
  const { devices } = await list(laptop, next, "ignored", place);
  const listing = devices.map((d) => [d.name, d.key, d.retired]);
  assert.deepEqual(listing, [["phone", next.me, false]], "retired no more");
  await knows(bob, next, hex(id), "bob hears of the new key");
  assert.equal(await admit(bob, id, old.ref), false);
  assert.equal(await admit(bob, id, devices[0].ref), true);
  // The new phone is asked which posts are its user's, and the laptop is not.
  const posts = async () => (await status(next)).latest?.[0]?.versions[0].posts ?? [];
  await until(async () => (await posts()).length === 2, 8000, "both posts");
  assert.match((await setProfile(next, "soon")).error, /confirm your latest posts/);
  assert.equal((await status(laptop)).held, false);
  await confirm(next, [(await posts())[1].id]);
  await until(async () => (await names(bob))[next.me] === "ann", 8000, "the nick is hers again");
  assert.equal((await names(bob))[laptop.me], "ann");
});

test("an attacker with the main key: what it does to the list goes with its posts", async () => {
  const root = await rootOf(23), laptop = await personaNode("laptop", root, 0);
  const id = laptop.boot.id;
  const [phone, bob] = [await deviceNode("phone", id, 51), await personaNode("bob", null, 0)];
  await meet(laptop, phone, bob);
  const { devices: [mine] } = await list(laptop, phone, "phone");
  await knows(bob, phone, hex(id), "bob hears of the phone");

  // The attacker puts a device of theirs in the place of the phone.
  const theirs = await deviceNode("theirs", id, 52);
  for (const to of [laptop, bob]) await link(theirs, to);
  for (const n of [theirs, laptop]) await n.context();
  const { devices: [placed] } = await list(laptop, theirs, "", mine.ref);
  await knows(bob, theirs, hex(id), "bob takes the attacker's device");
  await knows(bob, phone, null, "and not the phone");

  // The owner moves the persona with the phrase, and leaves out the list the attacker signed:
  // the one before counts again, and the phone with the key it had.
  const fresh = await personaNode("fresh", root, 1);
  await link(fresh, bob);
  await fresh.context();
  await bob.context();
  const { latest: [{ versions: [found] }], state } = await status(fresh);
  assert.equal(state, "current");
  assert.deepEqual(found.posts.map((p) => p.text), ["your devices: phone", "your devices: phone"]);
  const { devices } = await confirm(fresh, [found.posts[1].id]);
  assert.deepEqual(devices.map((d) => [d.name, d.key]), [["phone", phone.me]]);
  await knows(bob, phone, hex(id), "the phone counts again");
  for (const n of [theirs, laptop]) assert.equal(await idOf(bob, n.key), null, n.name);
  assert.equal(await keyOf(bob, id, placed.ref), null, "as if never listed");
});

const RECORD = new TextEncoder().encode("persona-record-v2\0");
/** The record that closes persona `id` at `n`, signed by the node key `seed` gives in the
 *  place of the recovery key. */
async function forgedClose(id, n, seed) {
  const body = P.recordBody(n, id, new Uint8Array(1984));
  return cat(body, await signWith(sodium)(seed, cat(RECORD, body)));
}

test("a node key, current or retired, signs no record that counts", async () => {
  const root = await rootOf(25), laptop = await personaNode("laptop", root, 0);
  const id = laptop.boot.id, bob = await personaNode("bob", null, 0);
  await meet(laptop, bob);
  const fresh = await personaNode("fresh", root, 1);
  await meet(fresh, bob);
  await until(async () => (await keyOf(bob, id))?.epoch === 1, 8000, "the move");
  // An attacker with both devices' keys signs another record 1, and a record 2: either
  // would freeze or close the persona, were it the recovery key's.
  for (const [n, seed] of [[1, laptop.boot.seed], [2, fresh.boot.seed]]) {
    await assert.rejects(act(bob, { op: "close", record: await forgedClose(id, n, seed) }));
  }
  assert.equal(await admit(bob, id, 1), true, "the persona goes on");
  assert.equal(await idOf(bob, fresh.key), hex(id));
});

test("an attacker with the phrase owns the persona, and the owner can only close it", async () => {
  const root = await rootOf(26), laptop = await personaNode("laptop", root, 0);
  const id = laptop.boot.id, bob = await personaNode("bob", null, 0);
  const keys = keysWith(sodium), sign = signWith(sodium);
  // The attacker moves the persona to a device of theirs.
  const theirs = await personaNode("theirs", root, 1);
  await meet(laptop, bob, theirs);
  await knows(bob, theirs, hex(id), "bob follows the attacker");

  // The owner closes it with the phrase: no key of it counts after that, for whoever hears.
  await act(laptop, { op: "find", id: hex(id) });
  const { record } = await P.plan(root, 2, keys, sign, true);
  assert.equal((await act(laptop, { op: "close", record })).state, "closed");
  await knows(bob, theirs, null, "bob hears of it");
  assert.equal(await admit(bob, id, 1), false);
  await until(async () => (await status(theirs)).state === "closed", 8000, "so does the attacker");
  // And no record after it counts, though the recovery key signed it.
  const after = await P.plan(root, 3, keys, sign, true);
  await assert.rejects(act(bob, { op: "close", record: after.record }));
});

test("another record at the owner's step is shown, and the owner decides to close it", async () => {
  const root = await rootOf(27), laptop = await personaNode("laptop", root, 0);
  const id = laptop.boot.id, bob = await personaNode("bob", null, 0);
  // An attacker with the phrase moves the persona to a key the phrase does not give.
  const seedR = createHash("sha256").update("persona-recovery-v1\0").update(root).digest();
  const seed = new Uint8Array(32).fill(77), [key] = await keysWith(sodium)([seed]);
  const body = P.recordBody(1, id, key);
  const record = cat(body, await signWith(sodium)(seedR, cat(RECORD, body)));
  const note = P.note({ id, epoch: 1, record }, P.NEXT);
  const theirs = await nodeOf("theirs", { identity: deriveNodeKey(sodium, seed), note });
  await meet(laptop, bob, theirs);
  await knows(bob, theirs, hex(id), "bob follows the attacker");
  // The owner moves it with the phrase, and finds another record 1: nothing is signed or
  // frozen by itself, and the owner closes it.
  const fresh = await personaNode("fresh", root, 1);
  await meet(fresh, bob);
  const s = await status(fresh);
  assert.deepEqual([s.state, /phrase has leaked/.test(s.why)], ["refused", true]);
  assert.equal(await idOf(bob, theirs.key), hex(id));
  const { record: close } = await P.plan(root, 2, keysWith(sodium), signWith(sodium), true);
  await act(fresh, { op: "close", record: close });
  await knows(bob, theirs, null, "the attacker's key is nobody");
});

test("what ends a persona reaches who was not there: a close, and the proof of a fork", async () => {
  // Carol hears of a close from Bob, whom she links to later, and Dan from Carol, linked then.
  const root = await rootOf(28), laptop = await personaNode("laptop", root, 0), id = laptop.boot.id;
  const others = ["bob", "carol", "dan"].map((name) => personaNode(name, null, 0));
  const [bob, carol, dan] = await Promise.all(others);
  await meet(laptop, bob);
  for (const n of [carol, dan]) {
    await link(laptop, n);
    await n.context();
  }
  await meet(carol, dan);
  const closer = await personaNode("closer", null, 0);
  await meet(closer, bob);
  await act(closer, { op: "find", id: hex(id) });
  const { record } = await P.plan(root, 1, keysWith(sodium), signWith(sodium), true);
  await act(closer, { op: "close", record });
  await knows(bob, laptop, null, "bob hears of it");
  assert.equal(await idOf(carol, laptop.key), hex(id));
  await link(bob, carol);
  await carol.context();
  for (const n of [carol, dan]) await knows(n, laptop, null, `${n.name} hears of it`);

  // The phrase's holders make two moves. Whoever has either learns of both from one who does,
  // and a newcomer is told that none of its keys count, the first one least of all.
  const second = await rootOf(29), ann = await personaNode("ann", second, 0);
  const seedR = createHash("sha256").update("persona-recovery-v1\0").update(second).digest();
  const seed = new Uint8Array(32).fill(78), [key] = await keysWith(sodium)([seed]);
  const body = P.recordBody(1, ann.boot.id, key);
  const forged = cat(body, await signWith(sodium)(seedR, cat(RECORD, body)));
  const theirs = await nodeOf("theirs", { identity: deriveNodeKey(sodium, seed),
    note: P.note({ id: ann.boot.id, epoch: 1, record: forged }, P.NEXT) });
  const [one, two, late] = await Promise.all(["one", "two", "late"].map((n) => personaNode(n, null, 0)));
  const fresh = await personaNode("fresh", second, 1);
  // The two know her by two devices, as what one hears it tells whoever else is linked.
  await meet(ann, one);
  await meet(await personaNode("ann too", second, 0), two);
  await meet(one, theirs);
  await meet(two, fresh);
  await knows(one, theirs, hex(ann.boot.id), "one has a move");
  await knows(two, fresh, hex(ann.boot.id), "and two the other");
  await meet(one, two);
  for (const n of [one, two]) {
    for (const key of [theirs, fresh, ann]) await knows(n, key, null, `${n.name} has both`);
  }
  await meet(late, one);
  await ask(late, { op: "fetch", id: hex(ann.boot.id), ref: refOf(0), peer: one.me });
  assert.equal(await admit(late, ann.boot.id, 0), false);
  assert.equal((await keyOf(late, ann.boot.id, 0))?.ed, ann.me, "what it signed still checks");
  // So does one who followed the persona past there, from one who knew of both already.
  const far = await personaNode("far", null, 0);
  let last = null;
  for (const epoch of [0, 1, 2]) {
    last = await personaNode(`ann at ${epoch}`, second, epoch);
    await meet(last, far);
  }
  await knows(far, last, hex(ann.boot.id), "far has a third key");
  await meet(far, one);
  await knows(far, last, null, "far hears of the two moves");
});

test("a move another device made too is said to be, and one signed again by its own is not", async () => {
  const root = await rootOf(30), first = await personaNode("first", root, 0);
  const [bob, carol] = [await personaNode("bob", null, 0), await personaNode("carol", null, 0)];
  await meet(await personaNode("first too", root, 0), bob);
  await meet(first, carol);
  // A thief has the next key, and only Carol knows that it was used.
  const stolen = await personaNode("stolen", root, 1);
  await meet(stolen, carol);
  await knows(carol, stolen, hex(first.boot.id), "carol hears of the move");
  const mine = await personaNode("mine", root, 1);
  await meet(mine, bob);
  const s = await status(mine);
  assert.deepEqual([s.state, s.why ?? null], ["current", null]);
  await meet(mine, carol);
  const why = async () => (await status(mine)).why ?? "";
  await until(async () => /another device made this move/.test(await why()), 8000, "it is told");
  await boot(mine, mine.boot.note);
  assert.match(await why(), /another device made this move/, "and still, after a restart");
  // Used again on purpose, the same key is no surprise.
  const again = await personaNode("again", root, 1, P.AGAIN);
  await meet(again, bob);
  await meet(again, carol);
  assert.equal((await status(again)).why ?? null, null);
});

test("a retired device adds nothing to its persona's others, and its nick can be replaced", async () => {
  const laptop = await personaNode("laptop", await rootOf(31), 0), id = laptop.boot.id;
  // The phone's clock is ten years ahead, and its thief's persona app ignores the list.
  const ahead = ["now = () => Date.now(), maxAnswer", "now = () => Date.now() + 3e11, maxAnswer"];
  const stubborn = ["!ended(log) && i === of.length - 1 &&", "!ended(log) &&"];
  const [wrong, thiefs] = [await deviceNode("wrong", id, 71), await deviceNode("thiefs", id, 72)];
  const bob = await personaNode("bob", null, 0);
  await wrong.install(await appBundle("persona", { patch: ahead }), { note: wrong.boot.note });
  await meet(laptop, wrong, thiefs, bob);
  const { devices: [clock] } = await list(laptop, wrong, "clock");
  await listed(wrong);
  await setProfile(wrong, "mallory");
  const nick = async () => (await names(bob))[laptop.me];
  await until(async () => (await nick()) === "mallory", 8000, "a nick from the future");
  await act(laptop, { op: "retire", ref: clock.ref });
  assert.equal((await setProfile(laptop, "ann")).profile.nick, "ann");
  await until(async () => (await nick()) === "ann", 8000, "the laptop's");

  // Retired before it wrote any, the phone's posts are nobody's, on her laptop too.
  const { devices } = await list(laptop, thiefs, "phone");
  await listed(thiefs);
  await thiefs.install(await appBundle("persona", { patch: stubborn }), { note: thiefs.boot.note });
  await thiefs.context();
  await act(laptop, { op: "retire", ref: devices[1].ref });
  await knows(bob, thiefs, null, "bob hears");
  assert.equal((await setProfile(thiefs, "eve")).ok, true);
  // Each asks the thief's node whose it is, and takes what it has of the profiles.
  for (const n of [laptop, bob]) await ask(n, { op: "fetch", peer: thiefs.me });
  assert.deepEqual([(await names(laptop))[laptop.me], await nick()], ["ann", "ann"]);
});

test("a key whose holder did not ask, put on a list, is nobody's device", async () => {
  const victim = await personaNode("victim", null, 0), bob = await personaNode("bob", null, 0);
  const root = await rootOf(24), main = await personaNode("main", root, 0), id = main.boot.id;
  await meet(main, victim, bob);
  const was = await idOf(bob, victim.key);
  assert.ok(was);
  // Main lists the victim's key, over the signature of one of its own devices'.
  const forged = `requests: [concat([me.id,
    keyOf(logs.get([...named.get("${victim.me}")][0]).id, null).key,
    d.keys[0].bytes.subarray(32 + KEY)])]`;
  const patch = ["requests: d.keys.map((k) => k.bytes)", forged];
  const evil = await appBundle("persona", { patch });
  await main.install(evil, { note: main.boot.note });
  const device = await deviceNode("device", id, 61);
  await link(main, device);
  for (const n of [main, device]) await n.context();
  const version = () => ask(bob, { op: "version" }), before = await version();
  await list(main, device, "mine");
  await until(async () => (await version()) !== before, 8000, "bob has the list");
  assert.equal((await ask(bob, { op: "keys", id: hex(id) })).length, 1, "and takes none of it");
  assert.equal(await idOf(bob, victim.key), was, "the victim is who it was");
});
