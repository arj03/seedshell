// Persona, in real seedkernel hosts: a node booted from a phrase starts a persona, a new
// device rotates it to the key it committed to, and other apps on a node ask the persona
// service which key an id had and which id a peer is.
//
//   node --test test/persona.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

import { sodium, standUp, link, until, appBundle, probeOf } from "./nodes.mjs";
import { toJson, fromJson } from "../browser/bytes.js";
import { PersonaPhrase as P, keysWith, bootFrom } from "./persona-seed.mjs";

const hex = (b) => Buffer.from(b).toString("hex");
const text = (b) => new TextDecoder().decode(b);
const cat = (...p) => Uint8Array.from(Buffer.concat(p.map((x) => Buffer.from(x))));
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; };
const ROUNDS = 1000;        // the phrase's KDF, cut down for the test; the derivation is the same

const persona = await appBundle("persona");
/** An app that asks the persona service, as threadstore's names do: op `ask` hands its bytes on. */
const probe = probeOf("persona");

async function personaNode(name, root, epoch, restored) {
  const boot = root ? await bootFrom(sodium, root, epoch, restored) : null;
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
const keyOf = async (n, id, epoch = null) => {
  const k = await ask(n, { op: "keyOf", id: hex(id), epoch });
  return k ? { epoch: k.epoch, ed: hex(k.key.subarray(0, 32)) } : null;
};
const keyOfRaw = (n) => ask(n, { op: "keyOf", id: hex(n.boot.id), epoch: null });
const idOf = (n, key) => ask(n, { op: "idOf", peer: hex(key) });
const admit = (n, id, epoch) => ask(n, { op: "admit", id: hex(id), epoch });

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
  assert.equal(P.recordBody(0, null, k0, await P.nextHash(k1)).length, 1 + 4 + 1984 + 32);
  // The node booted from the epoch's seed signs record 0, and the bundle derives the id the view did.
  const a = await personaNode("a", root, 0);
  const s = a.booted;
  assert.deepEqual([s.state, s.signed, s.id], ["current", true, hex(a.boot.id)]);
  assert.equal((await status(a)).self, s.id, "the node's own key now names the persona");
});

test("a new device rotates the persona to the key it committed to", async () => {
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
  // The old device, should a thief hold it, learns it no longer holds the persona.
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
  assert.deepEqual([got.epoch, hex(got.key.subarray(0, 32))], [0, plain.me]);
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

  // Whoever has the old device takes another nick.
  await setProfile(again, "mallory");
  await until(async () => (await names(b))[a.me] === "mallory", 8000, "the thief's nick");

  // A new device moves the persona to the next epoch: it gets the profile back and signs it
  // again with the new key, but for the one left out, and the peer then names that key.
  const fresh = await personaNode("fresh", root, 1);
  await link(fresh, b);
  await fresh.context();
  assert.equal((await status(fresh)).state, "current");
  // It signs nothing until its user, shown what was found and who has the same, confirms it.
  const { profile, latest: [found] } = await status(fresh);
  assert.deepEqual([profile.nick, profile.epoch, found.app], ["mallory", 0, "persona"]);
  assert.deepEqual([found.posts.length, found.whole], [3, true]);
  assert.deepEqual(found.peers, [{ peer: b.me, nick: "bob", theirs: found.mine, other: false }]);
  assert.match((await setProfile(fresh, "too soon")).error, /confirm your latest posts/);
  const confirmed = fromJson(await fresh.ui("persona", toJson({ op: "confirm", leftOut: [found.posts[2].id] })));
  assert.deepEqual([confirmed.ok, confirmed.latest], [true, null]);
  await until(async () => (await status(fresh)).profile?.epoch === 1, 8000, "the profile signed again at epoch 1");
  assert.equal((await status(fresh)).profile.nick, "annie");
  await until(async () => (await names(b))[fresh.me] === "annie", 8000, "the peer names the new key");
  assert.equal((await names(b))[a.me], undefined, "and not the retired one");
});


test("only a persona restored from its phrase waits to be confirmed, and once", async () => {
  const root = await rootOf(10);
  assert.equal((await status(await personaNode("made", root, 0))).latest, null);
  const again = await personaNode("restored", root, 0, true);
  assert.deepEqual((await status(again)).latest, []);
  assert.ok((await keyOfRaw(again)).held, "which the apps hear with its key");
  await again.ui("persona", toJson({ op: "confirm" }));
  await boot(again, again.boot.note);
  assert.equal((await status(again)).latest, null);
  assert.equal((await keyOfRaw(again)).held, null);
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
