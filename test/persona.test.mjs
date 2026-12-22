// Persona, in real seedkernel hosts: a phrase starts a persona and adds its first device, a
// device adds, retires and replaces those below it, and other apps on a node ask the persona
// service which key an id had and which id a peer is. The attacks are those of PERSONA.md's
// threat model: a device's key, in use or retired; the first device's; the phrase; and a peer.
// Which keys count is tried at random in persona-keys.test.mjs.
//
//   node --test test/persona.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

import { standUp, link, until, appBundle, probeOf } from "./nodes.mjs";
import { toJson, fromJson } from "../browser/bytes.js";
import { PersonaPhrase as P, act, keysOf, signed, bootFrom, deviceOf, keeping } from "./persona-seed.mjs";

const hex = (b) => Buffer.from(b).toString("hex");
const cat = (...p) => Uint8Array.from(Buffer.concat(p.map((x) => Buffer.from(x))));
const ROUNDS = 1000;        // the phrase's KDF, cut down for the test; the derivation is the same
const OWN = "0".repeat(16);

const persona = await appBundle("persona");
/** An app that asks the persona service, as threadstore's names do: op `ask` hands its bytes on. */
const probe = probeOf("persona");

/** A node with Persona, booted as `boot` says, or with a key of its own. */
async function nodeOf(name, boot = null, bundle = persona) {
  const n = await standUp(name, boot ? { identity: boot.identity } : {});
  n.booted = fromJson(await n.install(bundle, { note: boot?.note, from: boot?.from }));
  await n.install(probe);
  n.boot = boot;
  return n;
}
const status = (n) => act(n, { op: "status" });
/** A call of the persona service, as threadstore's names make it: JSON, keys and ids in hex. */
const ask = async (n, request) => fromJson(await n.op("probe", "ask", toJson(request)));
const keyOf = async (n, id, ref = null) => {
  const k = await ask(n, { op: "keyOf", id: hex(id), ref });
  return k ? hex(k.key.subarray(0, 32)) : null;
};
const idOf = (n, key) => ask(n, { op: "idOf", peer: hex(key) });
const admit = (n, id, ref) => ask(n, { op: "admit", id: hex(id), ref });
/** The user says the posts shown are their latest, but for those `leftOut` names, by id. */
const confirm = async (n, leftOut) =>
  await act(n, { op: "confirm", kept: keeping((await status(n)).latest, leftOut) });

const phraseOf = (fill) => P.newPhrase(new Uint8Array(16).fill(fill));
const rootOf = async (fill) => await P.root(await phraseOf(fill), ROUNDS);

/** The view's call that signs this node's persona's profile. */
const setProfile = async (n, nick, picture = null) =>
  fromJson(await n.ui("persona", toJson({ op: "profile", nick, picture })));
/** What the shell asks for the context's nicks: `{ [key]: nick }`. */
const names = async (n) => fromJson(await n.op("persona", "names"));
const named = (n, of, nick) =>
  until(async () => (await names(n))[of.me] === nick, 8000, `${n.name} to name ${of.name} ${nick}`);
/** A picture as the view makes one: JPEG bytes. */
const JPEG = cat([0xff, 0xd8, 0xff, 0xe0], Buffer.alloc(200, 7));

/** Link `nodes` to each other. */
async function meet(...nodes) {
  for (const [i, a] of nodes.entries()) {
    for (const b of nodes.slice(i + 1)) await link(a, b);
  }
  for (const n of nodes) await n.context();
}
/** Add `device` on `main`, by the code it shows: called `name`, or in the place of `over`. */
const add = async (main, device, name, over) =>
  await act(main, { op: "add", code: (await status(device)).code, name, over });
/** `n` hears that it is one of its persona's devices. */
const added = (n) =>
  until(async () => (await status(n)).state === "current", 8000, `${n.name} to be added`);
/** `by` knows `n` as the persona `id`, or with null as nobody. */
const knows = (by, n, id, what) =>
  until(async () => (await idOf(by, n.key)) === (id && hex(id)), 8000, what);
/** The device called `name` as `n` has it. */
const device = async (n, name) => (await status(n)).devices.find((d) => d.name === name);

test("the phrase: 12 words with a checksum, and the view and the bundle agree on the id", async () => {
  const phrase = await phraseOf(9);
  assert.equal(phrase.split(" ").length, 12);
  assert.equal(await P.normalise(`  ${phrase.toUpperCase()}  `), phrase);
  const words = phrase.split(" ");
  words[3] = words[3] === "abandon" ? "ability" : "abandon";
  await assert.rejects(P.normalise(words.join(" ")), /checksum|not a phrase word/);
  // Two browsers of one phrase have keys of their own, and one id.
  const root = await P.root(phrase, ROUNDS), { id } = await P.topOf(root, keysOf);
  const a = await nodeOf("a", await bootFrom(root));
  const s = a.booted;
  assert.deepEqual([s.state, s.id, s.self], ["current", hex(id), hex(id)]);
  assert.deepEqual(s.devices.map((d) => [d.name, d.key]), [["laptop", a.me]]);
  assert.notEqual((await bootFrom(root)).identity.publicKey, a.key);
});

test("a lost device is replaced with the phrase, and its key is nobody's after", async () => {
  const root = await rootOf(1);
  const old = await nodeOf("old", await bootFrom(root)), other = await nodeOf("other");
  const { id } = old.boot, { ref } = old.booted;
  // Another node learns the persona from a link: by asking who the peer is.
  await link(old, other);
  assert.equal(await admit(other, id, ref), null, "a persona not known here admits nothing");
  await ask(other, { op: "fetch", peer: old.me });
  assert.equal(await idOf(other, old.key), hex(id));
  assert.equal(await keyOf(other, id), old.me);
  assert.equal(await admit(other, id, ref), true);

  // The phrase is typed on a browser that has met the other, and restarts it as the new device.
  await other.context();
  const fresh = await nodeOf("fresh", await bootFrom(root, { on: other, inPlace: "laptop" }));
  assert.equal(fresh.booted.state, "current");
  await meet(fresh, other);
  await knows(other, fresh, id, "the new device");
  const next = (await status(fresh)).ref;
  assert.deepEqual([await admit(other, id, next), await admit(other, id, ref)], [true, false]);
  assert.equal(await keyOf(other, id, ref), old.me, "the old key still answers for what it signed");
  assert.equal(await idOf(other, old.key), null, "a retired key is nobody");
  // The old device, should an attacker hold it, learns it no longer holds the persona.
  await old.context();
  assert.equal((await status(old)).state, "retired");
  assert.equal((await ask(other, { op: "keys", id: hex(id) })).length, 2, "every key it had");
});

test("a node with no phrase is a persona of its own key; a key two personas have is nobody's", async () => {
  const plain = await nodeOf("plain"), asker = await nodeOf("asker");
  assert.deepEqual([plain.booted.state, !!plain.booted.self], ["own", true], "made at the empty boot");
  await meet(plain, asker);
  const got = await ask(asker, { op: "fetch", peer: plain.me });
  assert.deepEqual([got.ref, hex(got.key.subarray(0, 32))], [OWN, plain.me]);
  assert.equal(await idOf(asker, plain.key), (await status(plain)).self);

  // One key is made a device of two personas: neither has it, and what it signed still checks.
  const [ann, bob] = [await nodeOf("ann", await bootFrom(await rootOf(4))), await nodeOf("bob")];
  const hers = deviceOf(ann.boot.id);
  const his = { ...deviceOf(cat(Buffer.from(bob.booted.self, "hex"))), identity: hers.identity };
  const [one, two] = [await nodeOf("one", hers), await nodeOf("two", his)];
  await meet(ann, one);
  await add(ann, one, "phone");
  await meet(asker, ann);
  await knows(asker, one, ann.boot.id, "ann's phone");
  await meet(bob, two);
  await add(bob, two, "phone");
  await meet(asker, bob);
  await knows(asker, one, null, "both have it");
  const { ref } = await device(ann, "phone");
  assert.equal(await keyOf(asker, ann.boot.id, ref), one.me);
});

test("a device that lost its store is the same device, by the note it boots with", async () => {
  const boot = await bootFrom(await rootOf(6));
  const first = await nodeOf("first", boot), other = await nodeOf("other");
  await meet(first, other);
  await setProfile(first, "ann");
  await named(other, first, "ann");
  const again = await nodeOf("again", boot);
  assert.deepEqual([again.me, again.booted.state], [first.me, "current"]);
  assert.equal(again.booted.profile, null);
  await meet(again, other);
  await until(async () => (await status(again)).profile?.nick === "ann", 8000, "its profile back");
  assert.equal(await idOf(other, again.key), hex(boot.id));
});

test("a persona's nick and picture: kept by peers, and signed again by the key that takes over", async () => {
  const root = await rootOf(7);
  const a = await nodeOf("a", await bootFrom(root)), b = await nodeOf("b"), id = hex(a.boot.id);
  await meet(a, b);

  // Set in the view, the profile names this node at once, for the shell's context.
  const s = await setProfile(a, "  ann ", JPEG);
  assert.deepEqual([s.ok, s.profile.nick, s.profile.picture], [true, "ann", JPEG]);
  assert.deepEqual(await names(a), { [a.me]: "ann" });
  await named(b, a, "ann");
  const { nick, picture, hash } = (await ask(b, { op: "profiles", ids: [id] }))[id];
  assert.deepEqual([nick, picture, hash.length], ["ann", JPEG, 64],
    "another app on the node asks the service for the profile, picture and all, named by its hash");
  // A node of no phrase is a persona of its own key, with a profile like any other.
  assert.equal((await setProfile(b, "bob")).profile.nick, "bob");
  await named(a, b, "bob");
  assert.equal((await setProfile(a, "x".repeat(33))).ok, false, "a nick is at most 32 characters");
  assert.equal((await setProfile(a, "ann", Uint8Array.of(0))).ok, false, "a picture is a JPEG");
  await setProfile(a, "annie", JPEG);
  await named(b, a, "annie");
  // An attacker with the device takes another nick.
  await setProfile(a, "mallory");
  await named(b, a, "mallory");

  // A new device takes its place. It signs nothing until its user, shown what was found and who
  // has the same, confirms it; and then the profile again, but for the one left out.
  const fresh = await nodeOf("fresh", await bootFrom(root, { on: b, inPlace: "laptop" }));
  await meet(fresh, b);
  const { latest: [{ app, device: from, versions: [found, ...others] }] } = await status(fresh);
  assert.deepEqual([app, from, found.whole, others], ["persona", "laptop", true, []]);
  assert.deepEqual(found.posts.map((p) => p.text), ["nick: ann", "nick: annie", "nick: mallory"]);
  assert.deepEqual(found.peers, [{ peer: b.me, same: true, nick: "bob" }]);
  assert.match((await setProfile(fresh, "too soon")).error, /confirm your latest posts/);
  const confirmed = await confirm(fresh, [found.posts[2].id]);
  assert.equal(confirmed.latest, null);
  assert.deepEqual([confirmed.profile.nick, confirmed.profile.ref], ["annie", confirmed.ref]);
  assert.deepEqual(confirmed.profile.picture, JPEG);
  await named(b, fresh, "annie");
  assert.equal((await names(b))[a.me], undefined, "the peer names the new key, not the retired one");
});

test("only a key that took another's place waits to be confirmed, and once", async () => {
  const root = await rootOf(10), made = await nodeOf("made", await bootFrom(root));
  assert.equal(made.booted.latest, null);
  const next = await nodeOf("next", await bootFrom(root, { on: made, inPlace: "laptop" }));
  assert.deepEqual(next.booted.latest, []);
  assert.equal((await ask(next, { op: "mine" })).held, true, "which the apps hear");
  await confirm(next);
  await next.op("persona", "boot", next.boot.note);
  assert.equal((await status(next)).latest, null);
  assert.equal((await ask(next, { op: "mine" })).held, false);

  // Where the browser loses what an app that signs kept, any persona waits so, and once.
  const own = await nodeOf("own");
  await own.context({ lost: 5 });
  assert.match((await setProfile(own, "too soon")).error, /confirm your latest posts/);
  await confirm(own);
  await own.context({ lost: 5 });
  // An app that was still looking says what it found of this key's own posts, and it is not
  // asked of again.
  const versions = [{ posts: [], peers: [], whole: true, here: false }];
  const late = [{ context: "00", tree: OWN, versions }];
  await ask(own, { op: "found", app: "forum", questions: late });
  assert.equal((await status(own)).latest, null);
  assert.equal((await setProfile(own, "ann")).ok, true);
  await own.context({ lost: 6 });
  assert.equal((await ask(own, { op: "mine" })).held, true);
});

test("a persona a peer offers of a stranger is kept only once an app asks for it", async () => {
  const [victim, peer, spammer] = await Promise.all(["victim", "peer", "spammer"]
    .map((name) => nodeOf(name)));
  await meet(peer, spammer);
  await setProfile(spammer, "spam");
  await named(peer, spammer, "spam");
  await link(victim, peer);
  await victim.context();
  await peer.context();
  assert.deepEqual(await names(victim), {}, "victim does not keep a third party's");
  const spamId = (await status(spammer)).self;
  const spam = (await ask(victim, { op: "profiles", ids: [spamId] }))[spamId];
  assert.deepEqual([spam.nick, spam.picture], ["spam", null], "one asked for is fetched from a linked peer");
});

test("a peer linked before it has Persona is named once it has a profile", async () => {
  const [ann, bob] = [await nodeOf("ann"), await standUp("bob")];
  await link(ann, bob);
  await ann.context();
  await bob.install(persona);
  await bob.context();
  await setProfile(bob, "bob");
  await named(ann, bob, "bob");
});

test("who keeps a persona: a peer that holds its keys as they are now, and its profile", async () => {
  const a = await nodeOf("a", await bootFrom(await rootOf(8))), b = await nodeOf("b");
  await meet(a, b);
  const holders = async () => (await act(a, { op: "copies" })).holders;
  assert.deepEqual((await holders()).map((h) => [h.peer, h.keys, h.profile]), [[b.me, "current", false]]);
  await setProfile(a, "ann");
  await named(b, a, "ann");
  const got = await holders();
  assert.deepEqual(got.map((h) => [h.peer, h.keys, h.profile, h.live]), [[b.me, "current", true, true]]);
});

test("a persona's other device: added by the code it shows, it writes as the persona too", async () => {
  const laptop = await nodeOf("laptop", await bootFrom(await rootOf(21))), { id } = laptop.boot;
  const [phone, bob] = [await nodeOf("phone", deviceOf(id)), await nodeOf("bob")];
  await setProfile(laptop, "ann");
  await meet(laptop, phone, bob);
  assert.equal((await status(phone)).state, "asking");
  assert.equal(await idOf(bob, phone.key), null, "it is nobody yet");
  assert.match((await setProfile(phone, "eve")).error, /does not hold a key/);
  await assert.rejects(act(laptop, { op: "add", code: "00".repeat(8), name: "x" }), /shows that code/);
  await assert.rejects(add(bob, phone, "mine"), /shows that code/, "it asks no other persona");

  const { devices } = await add(laptop, phone, " phone ");
  assert.deepEqual(devices.map((d) => [d.name, d.key]), [["laptop", laptop.me], ["phone", phone.me]]);
  const [{ ref: first }, { ref }] = devices;
  await knows(bob, phone, id, "bob hears of the phone");
  await added(phone);
  assert.equal((await status(phone)).latest, null, "with nothing to confirm");
  assert.deepEqual(await names(bob), { [laptop.me]: "ann", [phone.me]: "ann" });
  for (const other of [first, ref]) {
    await assert.rejects(act(phone, { op: "retire", ref: other }), /only a device above it/);
  }

  // Either may change the profile, and the last change counts.
  assert.equal((await setProfile(phone, "annie")).ok, true);
  for (const n of [bob, laptop]) await named(n, laptop, "annie");
  await setProfile(laptop, "anna");
  await named(bob, phone, "anna");

  // Whoever meets the phone alone learns whose it is, from an app's question.
  const dan = await nodeOf("dan");
  await link(phone, dan);
  await ask(dan, { op: "fetch", peer: phone.me });
  assert.equal(await idOf(dan, phone.key), hex(id));
  assert.equal(await admit(dan, id, ref), true);
});

/** The persona app of a thief, which goes on signing with a key that is retired. */
const STUBBORN = ["const k = self && keysOf(personaOf(self)).find((x) => x.live && equal(x.key, myKey));",
  "const k = self && keysOf(personaOf(self)).find((x) => equal(x.key, myKey));"];
const stubborn = await appBundle("persona", { patch: STUBBORN });

test("a retired device: what it posted counts for everyone, and nothing it signs after", async () => {
  const laptop = await nodeOf("laptop", await bootFrom(await rootOf(20))), { id } = laptop.boot;
  const [phone, bob] = [await nodeOf("phone", deviceOf(id)), await nodeOf("bob")];
  await meet(laptop, phone, bob);
  await add(laptop, phone, "phone");
  await added(phone);
  await setProfile(phone, "ann");
  for (const n of [laptop, bob]) await named(n, laptop, "ann");
  const { ref } = await device(laptop, "phone");
  const s = await act(laptop, { op: "retire", ref });
  assert.deepEqual([s.held, s.latest, s.devices[1].retired], [false, null, true], "with nothing to answer");
  await knows(bob, phone, null, "bob hears that it is retired");
  assert.equal(await admit(bob, id, ref), false);
  assert.equal(await keyOf(bob, id, ref), phone.me, "what it signed still checks");
  await until(async () => (await status(phone)).state === "retired", 8000, "the phone hears");
  assert.match((await setProfile(phone, "late")).error, /does not hold a key/);

  // Its thief goes on signing. A newcomer who meets the thief first takes none of it, and has
  // the phone's nick from Bob, with no device of Ann's there.
  await phone.install(stubborn, { note: phone.boot.note });
  await phone.context();
  assert.equal((await setProfile(phone, "mallory")).ok, true);
  const eve = await nodeOf("eve");
  await meet(eve, phone);
  assert.deepEqual(await names(eve), {});
  await meet(eve, bob);
  await ask(eve, { op: "fetch", id: hex(id), peer: bob.me });
  await named(eve, laptop, "ann");
  for (const n of [laptop, bob, eve]) {
    await ask(n, { op: "fetch", id: hex(id), peer: phone.me });
    assert.equal((await names(n))[laptop.me], "ann", n.name);
  }
});

test("a stolen device: retired at once, then undone by a new key in its place", async () => {
  const laptop = await nodeOf("laptop", await bootFrom(await rootOf(22))), { id } = laptop.boot;
  const [phone, bob] = [await nodeOf("phone", deviceOf(id)), await nodeOf("bob")];
  await meet(laptop, phone, bob);
  await add(laptop, phone, "phone");
  await added(phone);
  await setProfile(phone, "ann");
  await setProfile(phone, "mallory");
  await named(bob, phone, "mallory");
  const { ref: old } = await device(laptop, "phone");
  await act(laptop, { op: "retire", ref: old });
  await knows(bob, phone, null, "the stolen key is nobody");
  assert.equal((await names(bob))[laptop.me], "mallory", "what it wrote stays until then");

  const next = await nodeOf("new phone", deviceOf(id));
  await meet(next, laptop);
  await meet(next, bob);
  await add(laptop, next, "ignored", old);
  const { name, key, ref, retired } = await device(laptop, "phone");
  assert.deepEqual([name, key, retired], ["phone", next.me, false], "retired no more");
  await knows(bob, next, id, "bob hears of the new key");
  assert.deepEqual([await admit(bob, id, old), await admit(bob, id, ref)], [false, true]);
  // The new phone is asked which posts are its user's, and the laptop is not.
  const posts = async () => (await status(next)).latest?.[0]?.versions[0].posts ?? [];
  await until(async () => (await posts()).length === 2, 8000, "both posts");
  assert.match((await setProfile(next, "soon")).error, /confirm your latest posts/);
  assert.deepEqual([(await status(laptop)).held, (await status(laptop)).latest], [false, null]);
  await confirm(next, [(await posts())[1].id]);
  await named(bob, next, "ann");
  assert.equal((await names(bob))[laptop.me], "ann", "the nick is hers again");
});

test("a new key that takes nothing removes what a device posted, and is then retired", async () => {
  const laptop = await nodeOf("laptop", await bootFrom(await rootOf(19))), { id } = laptop.boot;
  const [phone, bob] = [await nodeOf("phone", deviceOf(id)), await nodeOf("bob")];
  await setProfile(laptop, "ann");
  await meet(laptop, phone, bob);
  await add(laptop, phone, "phone");
  await added(phone);
  await setProfile(phone, "mallory");
  await named(bob, laptop, "mallory");
  const { ref: old } = await device(laptop, "phone");
  const none = await nodeOf("none", deviceOf(id));
  await meet(none, laptop);
  await meet(none, bob);
  await add(laptop, none, "", old);
  const found = async () => (await status(none)).latest?.[0]?.versions[0].posts ?? [];
  await until(async () => (await found()).length === 1, 8000, "the thief's post");
  await confirm(none, (await found()).map((p) => p.id));
  await named(bob, laptop, "ann");
  await act(laptop, { op: "retire", ref: (await device(laptop, "phone")).ref });
  await knows(bob, none, null, "retired in its turn");
  const eve = await nodeOf("eve");
  await meet(eve, bob);
  await ask(eve, { op: "fetch", id: hex(id), peer: bob.me });
  await named(eve, laptop, "ann");
  assert.equal((await names(bob))[laptop.me], "ann", "and what it left out stays out");
});

test("a device retired with those it added: they go on where the user says they are theirs", async () => {
  const laptop = await nodeOf("laptop", await bootFrom(await rootOf(18))), { id } = laptop.boot;
  const [phone, watch, theirs] = await Promise.all(["phone", "watch", "theirs"]
    .map((name) => nodeOf(name, deviceOf(id))));
  const bob = await nodeOf("bob");
  await meet(laptop, phone, bob);
  await add(laptop, phone, "phone");
  await added(phone);
  await meet(phone, watch, theirs);
  for (const n of [watch, theirs]) {
    await add(phone, n, n.name);
    await knows(bob, n, id, `bob hears of ${n.name}`);
  }
  await until(async () => !!(await device(laptop, "theirs")), 8000, "the laptop hears of both");
  const { ref: gone } = await device(laptop, "theirs");
  await assert.rejects(act(watch, { op: "retire", ref: gone }), /above it/);
  const says = { [(await device(laptop, "watch")).ref]: "use" };
  await act(laptop, { op: "retire", ref: (await device(laptop, "phone")).ref, says });
  await knows(bob, theirs, null, "the thief's goes with the phone");
  assert.equal(await idOf(bob, watch.key), hex(id), "and the watch goes on");
  assert.equal(await keyOf(bob, id, gone), null, "the thief's was never hers");
  assert.deepEqual((await status(laptop)).devices.map((d) => [d.name, d.retired]),
    [["laptop", false], ["phone", true], ["watch", false]]);
});

test("an attacker with the first device: the phrase undoes what it did to the others", async () => {
  const root = await rootOf(23), laptop = await nodeOf("laptop", await bootFrom(root));
  const { id } = laptop.boot;
  const [phone, bob] = [await nodeOf("phone", deviceOf(id)), await nodeOf("bob")];
  await meet(laptop, phone, bob);
  await add(laptop, phone, "phone");
  await added(phone);
  await setProfile(phone, "ann");
  await named(bob, phone, "ann");
  const mine = await device(laptop, "phone");

  // The attacker puts a device of theirs in the place of the phone, and adds another.
  const [theirs, more] = [await nodeOf("theirs", deviceOf(id)), await nodeOf("more", deviceOf(id))];
  await meet(theirs, laptop);
  await meet(more, laptop);
  await add(laptop, theirs, "", mine.ref);
  await add(laptop, more, "more");
  await knows(bob, theirs, id, "bob takes the attacker's device");
  await knows(bob, more, id, "and the other");
  await knows(bob, phone, null, "and not the phone");

  // The phrase replaces the laptop, and the user says that only the phone is theirs. Its place
  // was taken, so it is the phone's own key that they name.
  const { devices } = await act(bob, { op: "find", id: hex(id) });
  const place = devices.find((d) => d.name === "phone");
  assert.deepEqual(place.before.map((k) => k.ref), [mine.ref]);
  const { ref: gone } = devices.find((d) => d.name === "more");
  const answer = { says: () => null, also: { [mine.ref]: "use" } };
  const fresh = await nodeOf("fresh", await bootFrom(root, { on: bob, inPlace: "laptop", ...answer }));
  await meet(fresh, bob);
  await knows(bob, phone, id, "the phone counts again");
  for (const n of [theirs, more, laptop]) assert.equal(await idOf(bob, n.key), null, n.name);
  assert.equal((await names(bob))[phone.me], "ann");
  assert.equal(await keyOf(bob, id, gone), null, "as if never added");
});

test("a retired first device: the phrase retires it from another, and the others go on", async () => {
  const root = await rootOf(24), laptop = await nodeOf("laptop", await bootFrom(root));
  const { id } = laptop.boot;
  const [phone, bob] = [await nodeOf("phone", deviceOf(id)), await nodeOf("bob")];
  await setProfile(laptop, "ann");
  await meet(laptop, phone, bob);
  await add(laptop, phone, "phone");
  await added(phone);
  await named(phone, laptop, "ann");
  const { devices } = await act(phone, { op: "find", id: hex(id) });
  const says = Object.fromEntries(devices.map((d) => [d.ref, d.name === "laptop" ? "retired" : "use"]));
  const s = await act(phone, { op: "say", ...(await signed(root, { says }, phone)) });
  assert.deepEqual([s.state, s.held, s.profile.nick], ["current", false, "ann"]);
  await knows(bob, laptop, null, "bob hears that the laptop is retired");
  assert.equal(await idOf(bob, phone.key), hex(id));
  // A newcomer has the laptop's nick, though no laptop is in use to say how far it goes.
  const eve = await nodeOf("eve");
  await meet(eve, bob);
  await ask(eve, { op: "fetch", id: hex(id), peer: bob.me });
  await named(eve, phone, "ann");
});

test("an attacker with the phrase owns the persona, and the owner can only close it", async () => {
  const root = await rootOf(26), laptop = await nodeOf("laptop", await bootFrom(root));
  const { id } = laptop.boot, bob = await nodeOf("bob");
  await setProfile(laptop, "ann");
  await meet(laptop, bob);
  await named(bob, laptop, "ann");
  // The attacker adds a device of theirs, and says that the owner's never was.
  const theirs = await nodeOf("theirs", await bootFrom(root, { on: bob, name: "x", says: () => null }));
  await meet(theirs, bob);
  await knows(bob, theirs, id, "bob follows the attacker");
  await knows(bob, laptop, null, "and not the owner");

  // The owner closes it with the phrase: no key of it counts after that, for whoever hears.
  const { devices } = await act(laptop, { op: "find", id: hex(id) });
  const says = Object.fromEntries(devices.map((d) => [d.ref, "retired"]));
  const close = await signed(root, { says, close: true }, laptop);
  assert.equal((await act(laptop, { op: "say", ...close })).state, "closed");
  await knows(bob, theirs, null, "bob hears of it");
  await until(async () => (await status(theirs)).state === "closed", 8000, "so does the attacker");
  // And nothing the phrase signs counts after it.
  const again = await bootFrom(root, { on: await nodeOf("late"), name: "again" });
  const back = await nodeOf("back", again);
  await meet(back, bob);
  await until(async () => (await status(back)).state === "closed", 8000, "nor on a new device");
  assert.equal(await idOf(bob, back.key), null);
});

test("a close reaches who was not there, by whoever heard of it", async () => {
  // Carol hears of a close from Bob, whom she links to later, and Dan from Carol, linked then.
  const root = await rootOf(28), laptop = await nodeOf("laptop", await bootFrom(root));
  const { id } = laptop.boot;
  const [bob, carol, dan] = await Promise.all(["bob", "carol", "dan"].map((name) => nodeOf(name)));
  await meet(laptop, bob);
  for (const n of [carol, dan]) {
    await link(laptop, n);
    await n.context();
  }
  await meet(carol, dan);
  const closer = await nodeOf("closer");
  await meet(closer, bob);
  const { devices } = await act(closer, { op: "find", id: hex(id) });
  const says = { [devices[0].ref]: "retired" };
  await act(closer, { op: "say", ...(await signed(root, { says, close: true }, closer)) });
  await knows(bob, laptop, null, "bob hears of it");
  assert.equal(await idOf(carol, laptop.key), hex(id));
  await link(bob, carol);
  await carol.context();
  for (const n of [carol, dan]) await knows(n, laptop, null, `${n.name} hears of it`);
});

test("the phrase used twice, apart: all follow one, and using it once more settles it", async () => {
  // Bob and Carol know the laptop, and share nobody.
  const root = await rootOf(27), boot = await bootFrom(root), { id } = boot;
  const [bob, carol] = [await nodeOf("bob"), await nodeOf("carol")];
  for (const n of [bob, carol]) await meet(await nodeOf(`laptop by ${n.name}`, boot), n);
  const one = await nodeOf("one", await bootFrom(root, { on: bob, inPlace: "laptop" }));
  const two = await nodeOf("two", await bootFrom(root, { on: carol, inPlace: "laptop" }));
  await meet(one, bob);
  await meet(two, carol);
  await knows(bob, one, id, "bob has one");
  await knows(carol, two, id, "carol has the other");
  await meet(bob, carol);
  const which = async (n) => [await idOf(n, one.key), await idOf(n, two.key)].map((x) => !!x);
  await until(async () => `${await which(bob)}` === `${await which(carol)}`, 8000, "they agree");
  const [first] = await which(bob), lost = first ? two : one, won = first ? one : two;
  await until(async () => (await status(lost)).state === "asking", 8000, "the other says so");
  assert.equal((await status(won)).state, "current");
  // Typed once more there, it is this device's.
  const last = await nodeOf("last", await bootFrom(root, { on: lost, inPlace: "laptop" }));
  await meet(last, bob);
  for (const n of [bob, carol]) await knows(n, last, id, `${n.name} has the last`);
  for (const n of [bob, carol]) assert.equal(await idOf(n, won.key), null, n.name);
});

test("a device's clock that is ahead does not keep its nick in place", async () => {
  const laptop = await nodeOf("laptop", await bootFrom(await rootOf(31))), { id } = laptop.boot;
  const patch = ["now = () => Date.now(), maxAnswer", "now = () => Date.now() + 3e11, maxAnswer"];
  const wrong = await nodeOf("wrong", deviceOf(id), await appBundle("persona", { patch }));
  const bob = await nodeOf("bob");
  await meet(laptop, wrong, bob);
  await add(laptop, wrong, "clock");
  await added(wrong);
  await setProfile(wrong, "mallory");
  for (const n of [bob, laptop]) await named(n, laptop, "mallory");
  await act(laptop, { op: "retire", ref: (await device(laptop, "clock")).ref });
  assert.equal((await setProfile(laptop, "ann")).profile.nick, "ann");
  await named(bob, laptop, "ann");
});

test("a key whose holder did not ask is nobody's device", async () => {
  const [victim, bob] = [await nodeOf("victim"), await nodeOf("bob")];
  // Main adds the victim's key, over the signature of the device that did ask.
  const patch = ["const body = deviceBody(ref, called, request);",
    `const body = deviceBody(ref, called, concat([id,
      keyOf(idOf(fromHex("${victim.me}")), null).key, request.subarray(REQUEST)]));`];
  const evil = await appBundle("persona", { patch });
  const main = await nodeOf("main", await bootFrom(await rootOf(25)), evil), { id } = main.boot;
  const asked = await nodeOf("asked", deviceOf(id));
  await meet(main, victim, bob);
  await meet(main, asked);
  const was = await idOf(bob, victim.key);
  assert.ok(was);
  await add(main, asked, "mine");
  await setProfile(main, "main");
  await named(bob, main, "main");
  assert.equal((await ask(bob, { op: "keys", id: hex(id) })).length, 1, "bob takes none of it");
  assert.equal(await idOf(bob, victim.key), was, "the victim is who it was");
});

test("a request to one persona, copied into another's posts, makes the key no device of that", async () => {
  const [ann, bob] = [await nodeOf("ann", await bootFrom(await rootOf(32))), await nodeOf("bob")];
  const phone = await nodeOf("phone", deviceOf(ann.boot.id));
  await meet(ann, phone, bob);
  await add(ann, phone, "phone");
  await knows(bob, phone, ann.boot.id, "bob checked the phone's request to ann");
  // Eve puts what Ann's post says, as it is, in the place of a device of hers.
  const patch = ["const body = deviceBody(ref, called, request);",
    `const [, hers] = personaOf(fromHex("${hex(ann.boot.id)}"))?.places ?? [];
    const body = over ? await blobs.get(ABOUT, hers.keys[0].post.slice(105, 137))
      : deviceBody(ref, called, request);`];
  const evil = await appBundle("persona", { patch });
  const eve = await nodeOf("eve", await bootFrom(await rootOf(33)), evil);
  const [one, two] = await Promise.all(["one", "two"]
    .map((name) => nodeOf(name, deviceOf(eve.boot.id))));
  await meet(eve, ann);
  await meet(eve, bob);
  await meet(eve, one, two);
  await add(eve, one, "one");
  await knows(bob, one, eve.boot.id, "bob knows eve's device");
  await add(eve, two, "", (await device(eve, "one")).ref);
  await knows(bob, one, null, "bob has what eve posted");
  assert.equal(await idOf(bob, phone.key), hex(ann.boot.id), "the phone is ann's alone");
});
