// Persona's guest: names that outlive keys (PERSONA.md, which has the formats, frames and
// calls). A persona is the hash of its top key, and posts about keys say which others it has:
// a key adds another, retires it, or puts a new one in its place. They are threadstore posts,
// with the persona's nick and picture beside them, and sync as any are. This keeps them, works
// out which keys count, signs this node's own, and answers other apps which key an id had and
// which id a peer key belongs to (onApp).
//
// The top key comes from a recovery phrase, or is the node's own where it was booted with none.
// The phrase never reaches the guest: it drafts what the top key is to sign (`draft`), the view
// has that signed, and the guest takes it (`say`), at once or from the boot note.
//
// The shell calls it at onHost: `boot` with the note its view kept with the seed ({ id }, the
// persona this node is to be a device of, with what `say` takes where the phrase added it; or
// empty: a persona of the node's own key), `ctx`, `names` (key → nick, for the context) and
// `ui` (the view's calls, and a keeper's `keep`).

const PERSONA = APP.protocols[0];
const KEY = 1984, ED = 32, SIG = 3373;
const DOMAIN_DEVICE = utf8Encode("persona-device-v2\0");
const DOMAIN_END = utf8Encode("persona-end-v1\0");
/** The threadstore context of a persona's posts about itself, and their kinds. */
const ABOUT = utf8Encode("persona");
const PROFILE = 0, DEVICE = 1, ENDS = 2;
/** A `ref`, 16 hex digits, names a key: a device's is the start of the id of the post that
 *  added it, with the top bit set, so the first is 8 or more. The top key's name its trees: the
 *  number of each and 4 random bytes, and OWN where the top key is a node's own. */
const OWN = "0".repeat(16);
const isDevice = (ref) => ref >= "8";
/** The number of the tree that closes a persona: no other comes after it. */
const CLOSING = 0x7fffffff;
const numberOf = (ref) => parseInt(ref.slice(0, 8), 16);
/** The most keys a persona has, retired ones too. */
const MAX_KEYS = 64;
/** A nick's most characters, and a picture's most bytes: a small JPEG, as the view makes it. */
const MAX_NICK = 32, MAX_PICTURE = 16 * 1024;

// ---- what this node knows -------------------------------------------------------------------
//   kept   what the user confirmed under this node's key, in JSON: `said`, below
// and threadstore's (t., tl., d.) and blobstore's (x., xc., xu.) for the posts and top keys.

// persona id hex -> { id, top: its top key, tree: the ref of the top key's tree that counts, or
// null, and what the posts say (`judge`): places, keys, ends, endPosts }
const personas = new Map();
let named = new Map();        // peer key hex -> [{ id, own, live }], the personas that have it
// Moves whenever the keys of a persona do. It starts anywhere, so that an app holding the count
// from before this one restarted does not meet it again.
let version = Math.floor(Math.random() * 0x100000000);
let self = null;              // the persona this node is, or is to be a device of
// What the user answered, or null: { by, lost, kept }, `by` this node's key, `lost` the
// context's as they did, and `kept` by "<app>.<context>": { ids, trees }, the posts they kept
// and the trees they were shown.
let said = null;
// What waits for the user's answer in each app, as threadstore/restore.js asks it.
const latest = new Map();
let myKey = null;
let ready = null;

const personaOf = (id) => personas.get(toHex(id));
const zero = (bytes) => bytes.every((b) => b === 0);
const refOf = (id) => toHex(concat([[id[0] | 0x80], id.subarray(1, 8)]));

/** Whether `sig` is of the node key `key`, both halves, over `body`. */
async function signedBy(key, sig, body) {
  const ok = await host.call("identity/verify-hybrid", [key.subarray(0, ED), key.subarray(ED),
    sig.subarray(0, 64), sig.subarray(64), body]);
  return ok[0] === 1;
}

/** Load what is stored, once. */
function load() {
  ready ??= (async () => {
    myKey = await host.call("identity/hybrid-key", EMPTY);
    const kept = await fs.get("kept");
    if (kept) said = fromJson(kept);
    if (said?.by !== toHex(myKey.subarray(0, ED))) said = null;
    const held = (await fs.list("t.")).map((k) => k.slice(2, 66));
    for (const h of new Set(held)) await walk(fromHex(h));
  })();
  return ready;
}

// ---- posts about keys -----------------------------------------------------------------------
// A post of kind DEVICE is about the key of the post it names as its parent, whose place it
// takes, or adds one where it names none. Its body: [by 8][n u8][name, UTF-8][request, or
// nothing to retire a key], `by` the ref of the key that answers for one added. A request is a
// key's own word that it is to be a device of the persona, so nobody adds a key whose holder did
// not ask: [persona id 32][node key 1984], and the key's signature of those.

const REQUEST = 32 + KEY;
const requestBody = (id) => concat([DOMAIN_DEVICE, id, myKey]);
/** The key of the request `raw` to be a device of `id`, or null for one that is to another
 *  persona or that its key did not sign. */
async function requested(id, raw) {
  if (raw.length !== REQUEST + SIG || !equal(raw.subarray(0, 32), id)) return null;
  const body = raw.slice(0, REQUEST), key = body.subarray(32);
  const ok = await signedBy(key, raw.subarray(REQUEST), concat([DOMAIN_DEVICE, body]));
  return ok ? key : null;
}
const nameText = (name) =>
  [...String(name ?? "").trim()].slice(0, MAX_NICK).join("") || "device";
function deviceBody(by, name = "", request = EMPTY) {
  const n = utf8Encode(name);
  return concat([fromHex(by), u8(n.length), n, request]);
}

const read = new Map();       // persona id and body hash, hex -> what that says there, checked
/** What `body`, by its `hash`, says of a key of `id`: { by, name, key }, `key` null where it
 *  names none that counts. */
async function readDevice(id, hash, body) {
  const h = toHex(id) + toHex(hash);
  if (!read.has(h)) {
    const says = { by: null, name: "", key: null };
    try {
      const r = new Reader(body);
      says.by = toHex(r.bytes(8));
      says.name = nameText(utf8Decode(r.bytes(r.u8())));
      says.key = await requested(id, r.rest());
    } catch {}
    read.set(h, says);
  }
  return read.get(h);
}

/** The posts about `id`'s keys held here, each with what its body says; one that takes a place
 *  and whose body is not here yet names no key. */
async function aboutKeys(id) {
  const out = [];
  for (const p of await store.posts(id, ABOUT)) {
    if (p.kind === PROFILE) continue;
    const body = await blobs.get(ABOUT, p.bodyHash);
    if (p.kind === ENDS && body) out.push({ ...p, body });
    if (p.kind !== DEVICE) continue;
    const says = body ? await readDevice(id, p.bodyHash, body) : { key: null };
    const over = zero(p.parent.id) ? null : refOf(p.parent.id);
    out.push({ ...p, ...says, over, signer: isDevice(p.ref) ? p.ref : OWN, ref: refOf(p.id) });
  }
  return out;
}

/** What `posts` (`aboutKeys`) say of a persona whose top key's tree is `tree` (PERSONA.md, Which
 *  keys count), from the top down, so that a key is believed only once it counts itself:
 *    places     each place there is, { keys, end, above }: the keys that have held it, in order;
 *               the post that retired the last, or null; and the keys that answer for it, the
 *               highest first, OWN for the top key
 *    keys       each key by its ref, { ref, key, name, place, at, live, link }, `at` its number
 *               in its place
 *    ends       how far retired keys go (`endOf`), as keys in use say, and `endPosts`, theirs */
function judge(tree, posts) {
  const about = new Map(), places = [], keys = new Map();
  for (const p of posts.filter((x) => x.kind === DEVICE)) {
    const same = about.get(p.ref) ?? { ...p, signers: new Set() };
    same.signers.add(p.signer);
    about.set(p.ref, same);
  }
  const all = [...about.values()], live = new Set(tree ? [OWN] : []);
  let level = tree ? [{ refs: [OWN], above: [OWN] }] : [];
  while (level.length) {
    const next = [];
    for (const { refs, above } of level) {
      const isSaid = (p) => above.some((s) => p.signers.has(s));
      const adds = (p) => !p.over && p.key && refs.includes(p.by) && isSaid(p);
      for (const first of all.filter(adds)) {
        const place = { keys: [], end: null, above };
        for (let k = first; k;) {
          place.keys.push(k);
          const over = all.filter((p) => p.over === k.ref && isSaid(p));
          const takers = above.map((s) => over.filter((p) => p.key && p.signers.has(s)).at(-1));
          k = takers.find(Boolean);
          if (!k) place.end = over[0] ?? null;
        }
        if (keys.size + place.keys.length > MAX_KEYS) continue;
        places.push(place);
        const last = place.keys.at(-1), counts = !place.end && numberOf(tree) !== CLOSING;
        if (counts) live.add(last.ref);
        for (const [at, { ref, key, name, link }] of place.keys.entries()) {
          keys.set(ref, { ref, key, name, place, at, live: counts && ref === last.ref, link });
        }
        const here = place.keys.map((k) => k.ref);
        next.push({ refs: here, above: counts ? [...above, last.ref] : above });
      }
    }
    level = next;
  }
  const endPosts = posts.filter((p) =>
    p.kind === ENDS && live.has(isDevice(p.ref) ? p.ref : OWN));
  const ends = new Set();
  for (const { body } of endPosts) {
    for (let i = 0; i < body.length; i += 32) ends.add(toHex(body.subarray(i, i + 32)));
  }
  return { tree, places, keys, ends, endPosts };
}

/** Work out again which keys `id` has, by the posts held. Which trees count goes by the keys, so
 *  it is done until it stays the same: once for each device between the top key and the last.
 *  Answers whether anything moved. One at a time, so that none ends on what another began on. */
let walking = Promise.resolve();
const walk = (id) => (walking = walking.catch(() => {}).then(() => walkNow(id)));
async function walkNow(id) {
  const top = personaOf(id)?.top ?? (await blobs.get(ABOUT, id));
  if (top?.length !== KEY) return false;
  const p = personaOf(id) ?? { id: id.slice(), top, ...judge(null, []) };
  personas.set(toHex(id), p);
  const mark = () =>
    JSON.stringify([p.tree, [...p.keys.values()].map((k) => [k.ref, k.live]), [...p.ends]]);
  const was = mark();
  for (let before = null; before !== mark();) {
    before = mark();
    const refs = (await store.heads(ABOUT, id)).map((h) => h.ref);
    Object.assign(p, judge(refs.find((r) => !isDevice(r)) ?? null, await aboutKeys(id)));
  }
  if (mark() === was) return false;
  reindex();
  version = (version + 1) >>> 0;
  return true;
}

/** Which personas have each peer key, now or before. */
function reindex() {
  named = new Map();
  for (const p of personas.values()) {
    for (const { key, live, ref } of keysOf(p)) {
      const ed = toHex(key.subarray(0, ED));
      named.set(ed, [...(named.get(ed) ?? []), { id: p.id, own: ref === OWN, live }]);
    }
  }
}

// ---- the names --------------------------------------------------------------------------

/** Every key persona `p` has had: its devices', and the top one where that is a node's own. */
const keysOf = (p) => [...(p?.tree === OWN ? [{ ref: OWN, key: p.top, live: true }] : []),
  ...(p?.keys.values() ?? [])];

/** The key of `id`'s that `ref` names (null: one in use), as { ref, key }, or null. */
function keyOf(id, ref) {
  const k = keysOf(personaOf(id)).find((x) => (ref === null ? x.live : x.ref === ref));
  return k ? { ref: k.ref, key: k.key } : null;
}

/** What names how far the key `ref` goes in `context`: a hash with the top of its log there. */
const endOf = async (ref, context, top) =>
  toHex(await sha256([DOMAIN_END, fromHex(ref), u8(context.length), context, top]));

/** Whether to take something new that `id`'s key `ref` signed: it is in use, or it is no newer
 *  than the persona says that key goes, where it is a root with `top` in `context`. Null where
 *  the key is not known here. */
async function admit(id, ref, context = null, top = null) {
  const p = personaOf(id), k = keysOf(p).find((x) => x.ref === ref);
  if (!k) return null;
  return k.live || (!!top && p.ends.has(await endOf(ref, context, top)));
}

/** Of `id`'s keys `refs`, those that are its still and whose place no other of them took. Of the
 *  top key's trees that is the last. Of a persona not known here nothing can be said. */
function standing(id, refs) {
  const p = personaOf(id), last = refs.filter((ref) => !isDevice(ref)).sort().at(-1);
  if (!p) return refs;
  const took = (a, b) => a && a.place === b.place && a.at > b.at;
  return refs.filter((ref) => {
    const k = p.keys.get(ref);
    return isDevice(ref) ? k && !refs.some((x) => took(p.keys.get(x), k)) : ref === last;
  });
}

/** The persona that has this Ed25519 half as a key in use: only when exactly one known here has
 *  it, so a retired key, or one two personas have, is nobody. A key some persona added is no
 *  persona of its own. */
function idOf(peer) {
  const all = named.get(toHex(peer)) ?? [], added = all.filter((k) => !k.own);
  const by = added.length ? added : all;
  const one = by.every((k) => equal(k.id, by[0].id));
  return (one && by.find((k) => k.live)?.id) || null;
}

/** What this node signs as, for this app and the others, or null where its persona does not have
 *  its key in use. */
function signer() {
  const k = self && keysOf(personaOf(self)).find((x) => x.live && equal(x.key, myKey));
  return k ? { id: self, ref: k.ref, key: myKey } : null;
}

const HELD = "confirm your latest posts in the Persona app first";
/** What this node answers for, as threadstore/restore.js has it, or null. It may sign nothing
 *  while `held`: its key took the place of an earlier one, or the browser lost posts signed with
 *  it; and the user has not said since that what is here is their latest. */
function mine() {
  const me = signer();
  if (!me) return null;
  const { id, ref } = me, { keys } = personaOf(id), all = [...keys.values()], k = keys.get(ref);
  const before = all.filter((x) => x.place === k?.place && x.at < k.at);
  const held = (before.length > 0 && !said) || context.lost !== (said?.lost ?? 0);
  const retired = all.filter((x) => !x.live && !before.includes(x)).map((x) => x.ref);
  return { id, ref, after: before.map((x) => x.ref), held, why: HELD, retired };
}
const keptAt = (key) => said?.kept[key] ?? null;
/** What waits for the user's answer in `app`, but for what they answered as it was said: a tree
 *  they were shown, or while no longer held, any of this key's own. */
function noteFound(app, questions) {
  const now = mine(), due = questions.filter(({ context, tree }) => now?.held ||
    (tree !== now?.ref && !keptAt(`${app}.${context}`)?.trees.includes(tree)));
  if (due.length) latest.set(app, due);
  else latest.delete(app);
}

/** Say how far retired keys of this node's persona go, { ref, context, top } each. */
async function sayEnds(list) {
  const p = personaOf(self), out = [];
  for (const { ref, context, top } of list) {
    const end = await endOf(ref, fromHex(context), fromHex(top));
    if (p.keys.has(ref) && !p.ends.has(end)) out.push(fromHex(end));
  }
  if (out.length) await publish([{ kind: ENDS, body: concat(out) }]);
}

// ---- profiles -----------------------------------------------------------------------------
// A profile is a post in its persona's own tree, its body the nick and picture:
// [n u8][nick, UTF-8][picture, a JPEG or nothing]. Any of the persona's devices may post one,
// and the newest counts.

// Whose trees this node takes: its own persona's, one a linked peer says it is, one an app or
// the keeper asked for, and one it holds already, taken for one of those. A peer can offer any
// tree, so this stops it filling the node with personas it minted. In hex.
const wanted = new Set();

/** Take `ids` as asked for, and the first time one not held is, sync the linked peers. */
async function askProfiles(ids) {
  const fresh = ids.filter((h) => !wanted.has(h));
  for (const h of fresh) wanted.add(h);
  for (const h of fresh) {
    if (!(await profileOf(fromHex(h)))) return await syncAll(context.linked.map(fromHex));
  }
}

const blobs = Blobs.open({ send: sendAs(PERSONA, "blobs") });
const store = Restore.open({
  blobs,
  send: sendAs(PERSONA, "threadstore"),
  // Who signs is what the posts here say, and the top key signs trees of its own.
  names: {
    async self() {
      const me = signer();
      if (!me) throw new Error("this node does not hold a key its persona has now");
      return me;
    },
    async keyOf(id, ref) {
      return isDevice(ref) ? keyOf(id, ref) : { key: personaOf(id)?.top ?? new Uint8Array(KEY) };
    },
    async admit(id, ref, peer, ctx, top) {
      return isDevice(ref) ? await admit(id, ref, ctx, top) : true;
    },
    async standing(groups) { return groups.map(([id, refs]) => standing(id, refs)); },
    async mine() { return mine(); },
    async kept(ctx) { return keptAt(`${PERSONA}.${ctx}`); },
    async found(questions) { noteFound(PERSONA, questions); },
    ends: (list) => sayEnds(list),
  },
  describe({ kind }, body) {
    if (kind !== PROFILE) return undefined;         // whoever retired the key said these again
    return body && `nick: ${readProfile(body)?.nick || "none"}`;
  },
  accepts: (author) => wanted.has(toHex(author)) || !!personaOf(author),
  keeps: () => true,
  // A peer not known may have got Persona after it was linked: whose it is comes first.
  onPush: async (peer, ctx) => {
    if (!equal(ctx, ABOUT)) return false;
    if (!idOf(peer)) await meet(peer);
    return await syncAll([peer]);
  },
});

/** A profile's body read, `{ nick, picture }`, or null for one out of bounds. */
function readProfile(body) {
  if (!body?.length || body.length < 1 + body[0]) return null;
  const nick = utf8Decode(body.subarray(1, 1 + body[0])), picture = body.subarray(1 + body[0]);
  const jpeg = !picture.length || (picture[0] === 0xff && picture[1] === 0xd8 && picture[2] === 0xff);
  return [...nick].length <= MAX_NICK && picture.length <= MAX_PICTURE && jpeg ? { nick, picture } : null;
}

/** Persona `id`'s profile post that counts: each names the one it takes the place of. */
const newestProfile = async (id) =>
  Threadstore.newest((await store.posts(id, ABOUT)).filter((p) => p.kind === PROFILE));

/** A persona's profile, `{ nick, picture, ref, at }`, or null while none is held. */
async function profileOf(id) {
  const p = await newestProfile(id), read = p && readProfile(await blobs.get(ABOUT, p.bodyHash));
  return read && { ...read, ref: p.ref, at: Math.floor(p.time / 1000), hash: p.bodyHash };
}

/** Post `items`, each { kind, body, parent }, under this node's key, after `again`, posts of its
 *  persona's as they are, in the thread of its posts or a new one, and tell the peers linked. */
async function publish(items, again = []) {
  const { id } = await store.names.self();
  const thread = (await store.posts(id, ABOUT))[0]?.thread ?? null, made = [];
  for (const [i, item] of items.entries()) {
    await blobs.keep(ABOUT, await sha256([item.body]), item.body, true);
    made.push({ thread: thread ?? (i ? "previous" : null), ...item });
  }
  await store.publish(ABOUT, made, again);
  await walk(id);
  await tell();
}
/** Tell the peers linked, but those in `but`, that there is something new. */
async function tell(but = []) {
  const peers = context.linked.map(fromHex).filter((p) => !but.some((b) => equal(b, p)));
  await store.push(peers, ABOUT, []);
}

/** Sign this node's persona's profile, after taking what the linked peers hold of it. */
async function signProfile(nick, picture) {
  const n = utf8Encode(String(nick ?? "").trim()), body = concat([u8(n.length), n, picture]);
  if (n.length > 255 || !readProfile(body)) throw new Error(`a nick is at most ${MAX_NICK} characters, and a picture a JPEG of at most ${MAX_PICTURE >> 10} KB`);
  await syncAll(context.linked.map(fromHex));
  const { id } = await store.names.self();
  await publish([{ kind: PROFILE, body, parent: (await newestProfile(id))?.link }]);
}

/** Take what `peers` hold that is new of the personas this node wants, with the bodies missing,
 *  and get back this node's own posts; and again while keys came, as those may have signed too.
 *  A move is passed on to the other peers linked. Answers whether anything came. */
async function syncAll(peers) {
  let came = false, moved = false;
  for (let again = true; again;) {
    const lacking = [...wanted].filter((h) => !personas.has(h)).map(fromHex);
    await blobs.fetch(peers, ABOUT, lacking, { pinned: true });
    for (const id of lacking) await walk(id);
    const { changed } = await store.sync(peers, ABOUT, "all"), missing = [];
    const started = await store.review(peers);
    for (const { id } of personas.values()) {
      const profile = await newestProfile(id);
      const rest = (await store.posts(id, ABOUT)).filter((p) => p.kind !== PROFILE);
      for (const p of [...rest, ...(profile ? [profile] : [])]) {
        if (!(await blobs.get(ABOUT, p.bodyHash))) missing.push(p.bodyHash);
      }
    }
    const got = await blobs.fetch(peers, ABOUT, missing, { pinned: true });
    again = false;
    for (const { id } of [...personas.values()]) again = (await walk(id)) || again;
    came ||= changed.length + started.length + got.size > 0;
    moved ||= again;
  }
  if (moved) await tell(peers);
  return came || moved;
}

/** The nick of the persona whose current key is `peer`, in hex, or null. */
async function nickOf(peer) {
  const who = idOf(fromHex(peer));
  return (who && (await profileOf(who))?.nick) || null;
}

/** Each named persona's keys in use → its nick, for the `names` service, while no other persona
 *  has the key too. */
async function names() {
  const out = {};
  for (const p of personas.values()) {
    const nick = (await profileOf(p.id))?.nick;
    for (const { key } of nick ? keysOf(p) : []) {
      const ed = key.subarray(0, ED);
      if (idOf(ed)) out[toHex(ed)] = nick;
    }
  }
  return out;
}

/** A profile as the view and other apps have it, `hash` naming it (and its picture) for good. */
const profileJson = (p) => (p ? { nick: p.nick, picture: p.picture.length ? p.picture : null,
  ref: p.ref, at: p.at, hash: toHex(p.hash) } : null);

// ---- devices ------------------------------------------------------------------------------

/** The place in persona `p` whose last key is `ref`. */
function placeOf(p, ref) {
  const place = p?.places.find(({ keys }) => keys.at(-1).ref === ref);
  if (!place) throw new Error("that device is not one of the persona's any more");
  return place;
}
/** The post that retires `key`. */
const retiring = (key) => ({ kind: DEVICE, body: deviceBody(OWN), parent: key.link });

/** What says again what the user `says` of the keys in `places`, by ref: "use", "retired", or
 *  nothing of one never theirs. Of a place it is the last key said that has it, so the one a
 *  thief put after it is gone. { again, items }, the posts there are, and those to make. */
function sayAgain(places, says) {
  const again = [], items = [];
  for (const { keys, end } of places) {
    const at = keys.findLastIndex((k) => says[k.ref]), last = keys[at];
    again.push(...keys.slice(0, at + 1));
    if (says[last?.ref] !== "retired") continue;
    if (end && last === keys.at(-1)) again.push(end);
    else items.push(retiring(last));
  }
  return { again: again.map(({ thread, post }) => ({ thread, post })), items };
}

/** Add the linked peer that asks with `code`: as a new device called `name`, or in the place of
 *  the one whose last key is `over`, retired or not. */
async function addDevice(code, name, over) {
  await syncAll(context.linked.map(fromHex));
  const { id, ref } = await store.names.self(), p = personaOf(id);
  const asks = await Promise.all(context.linked.map(async (peer) => {
    const got = await sendJoin(fromHex(peer), id, true).catch(() => null);
    return got?.[0] === 1 ? got.subarray(1) : EMPTY;
  }));
  const wants = String(code ?? "").toLowerCase().replace(/\s/g, "");
  const codes = await Promise.all(asks.map((raw) => codeOf(raw.subarray(0, REQUEST))));
  const request = asks[codes.indexOf(wants)], key = request && (await requested(id, request));
  if (!key) throw new Error("no peer linked now shows that code");
  if (named.has(toHex(key.subarray(0, ED)))) throw new Error("it has a persona already");
  if (p.keys.size >= MAX_KEYS) throw new Error("a persona has at most 64 keys");
  const last = over && above(p, over).keys.at(-1), called = last?.name ?? nameText(name);
  const body = deviceBody(ref, called, request);
  await publish([{ kind: DEVICE, body, parent: last?.link }]);
}
/** The code of a request: the start of its hash. */
const codeOf = async (request) =>
  toHex((await sha256([DOMAIN_DEVICE, request])).subarray(0, 8));

/** The place whose last key is `ref`, where this node's key answers for it. */
function above(p, ref) {
  const place = placeOf(p, ref), me = signer()?.ref;
  if (!place.above.includes(me)) throw new Error("only a device above it can do that");
  return place;
}

/** Retire the device whose last key is `ref`: it adds nothing more, for everyone who hears of
 *  it, and what it wrote stays. Of the devices it added, those go on that the user `says` are
 *  theirs (`sayAgain`). */
async function retireDevice(ref, says = {}) {
  await syncAll(context.linked.map(fromHex));
  const p = personaOf(self), place = above(p, ref);
  const { again, items } = sayAgain(p.places.filter((x) => x.above.includes(ref)), says);
  await publish([retiring(place.keys.at(-1)), ...items], again);
}

// ---- the phrase -----------------------------------------------------------------------------
// The top key of a phrase signs a whole new tree each time, with all it has to say, under the
// next number: the last counts. It is signed in the view, which alone sees the phrase.

/** What the top key `top` signs so that its persona has the keys the user `says` it has
 *  (`sayAgain`), and with a `request` that one too, called `name` or in the place of the one
 *  whose last key is `over`; or with `close`, none. `salt` is 4 random bytes. Answers what `say`
 *  takes, but for the signature, which is of `message`. */
async function draft({ top, salt, says = {}, request = null, name, over = null, close }) {
  const id = await sha256([top]), p = personaOf(id);
  const last = over && placeOf(p, over).keys.at(-1);
  const keeps = over ? { ...says, [over]: "use" } : says;
  const { again, items } = sayAgain(p?.places ?? [], keeps);
  again.push(...(p?.endPosts ?? []).map(({ thread, post }) => ({ thread, post })));
  if (request) {
    const body = deviceBody(OWN, last?.name ?? nameText(name), request);
    items.push({ kind: DEVICE, body, parent: last?.link });
  }
  const thread = again[0]?.thread ?? null;
  const made = items.map((item, i) => ({ thread: thread ?? (i ? "previous" : null), ...item }));
  const number = close ? CLOSING : (p?.tree ? numberOf(p.tree) : 0) + 1;
  const ref = toHex(concat([u32(number), salt]));
  const { posts, message } = await store.draft(ABOUT, { id, ref }, again, made);
  const bodies = items.map((i) => i.body);
  for (const { post } of again) bodies.push((await blobs.get(ABOUT, post.slice(105, 137))) ?? EMPTY);
  return { top, ref, posts, bodies, message };
}

/** Take what a top key signed, `draft`'s with its signature `sig`, and tell the peers linked. */
async function say({ top, ref, posts, bodies, sig }) {
  const id = await sha256([top]), { message } = await store.draft(ABOUT, { id, ref }, posts);
  if (isDevice(ref) || !(await signedBy(top, sig, message))) {
    throw new Error("not signed by its top key");
  }
  wanted.add(toHex(id));
  await blobs.keep(ABOUT, id, top, true);
  for (const body of bodies) await blobs.keep(ABOUT, await sha256([body]), body, true);
  await walk(id);
  await store.startOver(ABOUT, { id, ref }, posts, sig);
  await walk(id);
  await tell();
}

// ---- peers --------------------------------------------------------------------------------

// What persona peers say to each other, beside threadstore's and blobstore's frames
// (`peerJson`, base.js):
//   { who: true }     → the id of the persona the asked node acts as. It only says what to fetch
//   { join: id }      → the asked node's request to be a device of persona `id`, or nothing

const sendWho = sendAs(PERSONA, "who"), sendJoin = sendAs(PERSONA, "join");

/** Ask `peer` whose it is, so that its persona is taken. */
async function meet(peer) {
  const got = await sendWho(peer, true, true).catch(() => null);
  if (got?.[0] === 1 && got.length === 33) wanted.add(toHex(got.subarray(1)));
}

/** The answer to a peer's `join`: this node's request, where it is to be a device of `id`. */
async function answerJoin(id) {
  if (!self || signer() || !(id instanceof Uint8Array) || !equal(id, self)) return EMPTY;
  const body = requestBody(id);
  const sig = await host.call("identity/sign-hybrid", body);
  return concat([body.subarray(DOMAIN_DEVICE.length), sig]);
}

// Every entrypoint defers (seedkernel §12.2, `__deferred`): one that asks a peer holds no
// queue while it waits, so the peer's own ask of this node gets in.
guest.defer = true;

/** A peer's frame: `who`, a `join`, or blobstore's or threadstore's. A request is answered with
 *  its reply, bytes; what a push brought renders `{ type: "changed" }` for the view. */
guest.peer = async (peer, frame) => {
  await load();
  const m = peerJson(frame);
  if (m?.who) return self ?? EMPTY;
  if (m?.join) return await answerJoin(m.join);
  if (m?.blobs) return await blobs.onFrame(peer, m.blobs);
  const r = m?.threadstore && (await store.onFrame(peer, m.threadstore));
  if (r instanceof Uint8Array) return r;
  return r ? { type: "changed" } : null;
};

// ---- this node's own persona ----------------------------------------------------------------

/** Where this node stands in the persona the shell said it is to be a device of: `current`,
 *  `retired` once its key is retired or replaced, `closed`, or `asking`, by its `code`, until a
 *  device adds it. */
async function stand() {
  const p = self && personaOf(self);
  if (!self || (p && equal(p.top, myKey))) return { state: "own" };
  const id = toHex(self), mine = keysOf(p).filter((k) => equal(k.key, myKey));
  if (closed(p)) return { id, state: "closed" };
  if (mine.length) return { id, state: mine.some((k) => k.live) ? "current" : "retired" };
  return { id, state: "asking", code: await codeOf(concat([self, myKey])) };
}
const closed = (p) => !!p?.tree && numberOf(p.tree) === CLOSING;

/** Make this node a persona of its own key, booted as it was from no phrase: its first tree,
 *  though empty, shows that it holds both halves of the key. */
async function ownPersona() {
  self = await sha256([myKey]);
  await blobs.keep(ABOUT, self, myKey, true);
  await walk(self);
  await store.startOver(ABOUT, { id: self, ref: OWN }, []);
  await walk(self);
}

// ---- who keeps this node's persona --------------------------------------------------------
//
// Every linked peer is asked what it holds of this node's persona (threadstore's LIST); each
// answer is kept with its time, so a peer offline still shows, as of when it last answered. A
// peer that holds its posts about keys can hand it back to a new device. A receipt goes once it
// is older than RECEIPT_AGE, so a peer gone for good stops counting.
//
//   hold.<peer key>   { at, keys: "current" | "older" | null, profile: bool }

const RECEIPT_AGE = 30 * 24 * 3600;

/** What `peer` holds of this node's persona, whose trees here are `heads` and newest profile
 *  `post`: null when it does not answer. */
async function heldBy(peer, heads, post) {
  const all = await store.list(fromHex(peer), ABOUT).catch(() => null);
  const rows = all?.filter((r) => equal(r.author, self));
  if (!rows) return null;
  const has = (h) => rows.some((r) => !r.thread && r.ref === h.ref && r.end >= h.end);
  const profile = !!post && rows.some((l) => l.ref === post.ref && l.thread &&
    equal(l.thread, post.thread) && l.end > post.index);
  return { keys: !rows.length ? null : heads.every(has) ? "current" : "older", profile };
}

/** Who keeps this node's persona: `{ holders: [{ peer, nick, live, at, keys, profile }] }`, or
 *  none where it has no persona. */
async function copies() {
  if (!signer()) return { holders: null };
  const heads = await store.heads(ABOUT, self), post = await newestProfile(self);
  const now = Math.floor(Date.now() / 1000), live = new Set();
  await Promise.all(context.linked.map(async (p) => {
    const got = await heldBy(p, heads, post);
    if (!got) return;
    await fs.put("hold." + p, toJson({ at: now, ...got }));
    live.add(p);
  }));
  const holders = [];
  for (const k of await fs.list("hold.")) {
    const peer = k.slice(5), got = fromJson(await fs.get(k));
    if (now - got.at > RECEIPT_AGE) {
      await fs.delete(k);
      continue;
    }
    if (!got.keys && !got.profile) continue;
    holders.push({ peer, nick: await nickOf(peer), live: live.has(peer), ...got });
  }
  return { holders };
}

// ---- the cutover to this node's key ---------------------------------------------------------
//
// A node whose key took another's place has only what the peers it meets hold, and any of them
// may be behind; and so has one whose browser lost what it kept. So no app signs (`mine`) until
// the user, shown what was found and who has the same, says which version is theirs and which
// posts they keep. A new key then starts over in each context shown, with those posts and no
// other. One found later waits, and is asked of again. The asking is threadstore/restore.js's,
// in each app; the answers are kept here.

/** What waits for an answer, the newest first: { app, key, tree, device, versions }, `key` what
 *  the answer goes by, and `device` the name of the one that signed it. */
async function latestFound() {
  const out = [], { keys } = personaOf(self);
  for (const [app, questions] of latest) {
    for (const { context, tree, versions } of questions) {
      for (const p of versions.flatMap((v) => v.peers)) p.nick = await nickOf(p.peer);
      const device = keys.get(tree)?.name ?? null, own = tree === signer().ref;
      out.push({ app, key: `${app}.${context}`, tree, own, device, versions });
    }
  }
  const at = ({ versions: [v] }) => Math.max(0, ...v.posts.map((p) => p.time));
  return out.sort((a, b) => at(b) - at(a));
}

/** The user says what is shown is their latest, and by each question's key which posts they
 *  keep, and which trees they were shown: { ids, trees }. The apps may write, and this node's
 *  key starts over in each as the app next opens or hears of a peer. */
async function confirmLatest(kept = {}) {
  const by = toHex(myKey.subarray(0, ED));
  said = { by, lost: context.lost, kept: { ...said?.kept, ...kept } };
  await fs.put("kept", toJson(said));
  latest.clear();
  await syncAll(context.linked.map(fromHex));
  await tell();                                   // a profile left out is gone there too
}

/** The devices of persona `p` as the view draws them, each by its last key, with those `before`
 *  it, and the refs of the keys `above` that answer for it. */
const keyJson = ({ name, ref, key }) => ({ name, ref, key: toHex(key.subarray(0, ED)) });
const devicesJson = (p) => (p?.places ?? []).map(({ keys, end, above }) => ({
  ...keyJson(keys.at(-1)), retired: !!end, above, before: keys.slice(0, -1).map(keyJson) }));

async function status() {
  const me = signer(), held = !!mine()?.held;
  return {
    ...(await stand()), self: me ? toHex(me.id) : null, ref: me?.ref ?? null,
    profile: me ? profileJson(await profileOf(me.id)) : null,
    devices: devicesJson(self && personaOf(self)), held,
    latest: me && (held || latest.size) ? await latestFound() : null,
  };
}

/** What persona `id`, in hex, is by what the linked peers hold: whether it is `known` or
 *  `closed`, and its devices. */
async function find({ id }) {
  if (!isId(id)) throw new Error("a persona id is 64 hex digits");
  wanted.add(id);
  await syncAll(context.linked.map(fromHex));
  const p = personas.get(id);
  return { id, known: !!p?.tree, closed: closed(p), devices: devicesJson(p) };
}

/** Fetch and keep the personas `ids`, in hex, to serve to whoever restores one on a new device. */
async function keep(ids) {
  for (const h of ids) wanted.add(h);
  await syncAll(context.linked.map(fromHex));
  let held = 0, profiles = 0;
  for (const h of ids) if (personas.get(h)?.tree) held++;
  for (const { id } of personas.values()) if (await newestProfile(id)) profiles++;
  return { personas: personas.size, held, asked: ids.length, profiles };
}

const isId = (h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h);
const idsIn = (list) => [...new Set((Array.isArray(list) ? list : []).filter(isId))];

/** The view's calls: `status`; `confirm`, that the posts shown are the latest, and those `kept`;
 *  `profile`, which signs this node's persona's profile: `nick`, and `picture`, a small JPEG's
 *  bytes, or none; `add`, which adds the device that shows `code`, as a new one called `name` or
 *  in the place of the one `over` names; `retire`, which retires the one `ref` names, and
 *  `says` what the user does of those it added; `find`, which asks the linked peers for persona
 *  `id`; and `draft` and `say`, for what its phrase signs. And a keeper's (node/keeper.mjs):
 *  `keep`, which asks them for every persona in `ids`. */
const calls = {
  status, copies, draft, say, find,
  confirm: ({ kept }) => confirmLatest(kept),
  profile: ({ nick, picture }) =>
    signProfile(nick, picture instanceof Uint8Array ? picture : EMPTY),
  add: ({ code, name, over }) => addDevice(code, name, over ?? null),
  retire: ({ ref, says }) => retireDevice(ref, says),
  keep: ({ ids }) => keep(idsIn(ids)),
};
/** Answers what the call does, or for one that changes something, where this node stands then. */
async function view(ask) {
  if (!Object.hasOwn(calls, ask.op)) throw new Error("persona: no such call");
  return (await calls[ask.op](ask)) ?? (await status());
}

/** Each peer newly linked, once while it stays linked, is asked whose it is, and for what is new
 *  of the personas here, this node's own among them. */
guest.context = async (ctx, met) => {
  await load();
  await Promise.all(met.map(meet));
  await syncAll(met);
};

guest.names = async () => {
  await load();
  return toJson(await names());
};

guest.boot = async (note) => {
  await load();
  const about = note.length ? peerJson(note) : null;
  if (about?.id?.length === 32) {
    self = about.id.slice();
    wanted.add(toHex(self));
    if (about.sig) await say(about);
  } else await ownPersona();
  return { type: "status", ...(await status()) };
};

guest.view = async (request) => {
  await load();
  return await answerView(request, view);
};

// ---- the service ----------------------------------------------------------------------------

async function onApp(app, body) {
  globalThis.__deferred = true;
  await load();
  const ask = fromJson(body);
  const id = ask.id ? fromHex(ask.id) : null, peer = ask.peer ? fromHex(ask.peer) : null;
  if (ask.op === "self") return toJson(signer());
  if (ask.op === "keyOf") return toJson(keyOf(id, ask.ref ?? null));
  if (ask.op === "admit") return toJson(await admit(id, ask.ref, ask.context, ask.top));
  if (ask.op === "standing") {
    return toJson(ask.groups.map(([of, refs]) => standing(fromHex(of), refs)));
  }
  if (ask.op === "mine") return toJson(mine());
  if (ask.op === "kept") return toJson(keptAt(ask.key));
  if (ask.op === "found") {
    noteFound(ask.app, ask.questions);
    return toJson(true);
  }
  if (ask.op === "ends") {
    await sayEnds(ask.list);
    return toJson(true);
  }
  if (ask.op === "idOf") {
    const found = idOf(peer);
    return toJson(found ? toHex(found) : null);
  }
  if (ask.op === "version") return toJson(version);
  if (ask.op === "fetch") {
    if (id) wanted.add(toHex(id));
    else await meet(peer);
    await syncAll([peer]);
    const who = id ?? idOf(peer);
    return toJson(who ? keyOf(who, null) : null);
  }
  if (ask.op === "keys") {
    const keys = keysOf(personaOf(id));
    return toJson(keys.map(({ ref, key, live }) => ({ ref, key, current: live })));
  }
  if (ask.op === "profiles") {
    const ids = idsIn(ask.ids).slice(0, 1024), out = {};
    await askProfiles(ids);
    for (const h of ids) {
      const p = await profileOf(fromHex(h));
      if (p) out[h] = profileJson(p);
    }
    return toJson(out);
  }
  throw new Error("persona: no such call");
}
