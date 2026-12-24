// Persona's guest: names that outlive keys (PERSONA.md, which has the formats, frames and
// calls). A persona is the hash of its top key, and posts about keys say which others it has:
// a key adds another, or retires it. They are threadstore posts, with the persona's nick and
// picture beside them, and sync as any are. This keeps them, works
// out which keys count, signs this node's own, and answers other apps which key an id had and
// which id a peer key belongs to (onApp).
//
// The top key comes from a recovery phrase, or is the node's own where it was booted with none.
// The phrase never reaches the guest: it drafts what the top key is to sign (`draft`), the view
// has that signed, and the guest takes it (`say`).
//
// The shell calls it at onHost: `boot` with the note its view kept with the seed (the id of the
// persona this node is to be a device of; or empty: a persona of the node's own key), `ctx`,
// `names` (key → nick, for the context) and `ui` (the view's calls, and a keeper's `keep`).

const PERSONA = APP.protocols[0];
const KEY = 1984, SIG = 3373;
const DOMAIN_DEVICE = utf8Encode("persona-device-v2\0");
const DOMAIN_END = utf8Encode("persona-end-v1\0");
/** The threadstore context of a persona's posts about itself, and their kinds. */
const ABOUT = utf8Encode("persona");
const PROFILE = 0, DEVICE = 1, ENDS = 2, RETIRE = 3;
/** A `ref`, 16 hex digits, names a key: a device's is the start of the id of the post that
 *  added it, with the top bit set, so the first is 8 or more. The top key's name its trees: the
 *  number of each and 4 random bytes, and OWN where the top key is a node's own. */
const OWN = "0".repeat(16);
const isDevice = (ref) => ref >= "8";
/** The number of the tree that closes a persona: no other comes after it. */
const CLOSING = 0x7fffffff;
const numberOf = (ref) => parseInt(ref.slice(0, 8), 16);
/** How long a tree is kept that counts no more, in ms. */
const KEEP = 30 * 24 * 3600 * 1000;
/** The most keys a persona has, retired ones too. */
const MAX_KEYS = 64;
/** A nick's most characters, and a picture's most bytes: a small JPEG, as the view makes it. */
const MAX_NICK = 32, MAX_PICTURE = 16 * 1024;

// ---- what this node knows -------------------------------------------------------------------
//   cuts   what the user answered under this node's key, in JSON: `said`, below
//   gone.  since when a tree some app keeps counts no more (`expired`)
// and threadstore's (t., d.) and blobstore's (x., xc., xu.) for the posts and top keys.

// persona id hex -> { id, top: its top key, tree: the ref of the top key's tree that counts, or
// null, and what the posts say (`judge`): keys, ends }
const personas = new Map();
let named = new Map();        // peer key hex -> [{ id, own, live }], the personas that have it
// Moves whenever the keys of a persona do. It starts anywhere, so that an app holding the count
// from before this one restarted does not meet it again.
let version = Math.floor(Math.random() * 0x100000000);
let self = null;              // the persona this node is, or is to be a device of
// What the user answered, or null: { by, lost, cuts }, `by` this node's key, `lost` the
// context's as they did, and `cuts` by "<app>.<context>" and ref, as
// guest-lib/persona-restore.js has them.
let said = null;
// What each app has of retired keys, and of this one while held, as persona-restore.js says it.
const latest = new Map();
let myKey = null;
let ready = null;

const personaOf = (id) => personas.get(toHex(id));
const zero = (bytes) => bytes.every((b) => b === 0);
const refOf = (id) => toHex(concat([[id[0] | 0x80], id.subarray(1, 8)]));

/** Load what is stored, once. */
function load() {
  ready ??= (async () => {
    myKey = await host.call("identity/hybrid-key", EMPTY);
    const cuts = await fs.get("cuts");
    if (cuts) said = fromJson(cuts);
    if (said?.by !== toHex(myKey.subarray(0, ED))) said = null;
    for (const id of await store.authors(ABOUT)) await walk(id);
  })();
  return ready;
}

// ---- posts about keys
// ----------------------------------------------------------------------- A post of kind
// DEVICE adds a key: [over 8][n u8][name, UTF-8][request], `over` the ref of one it takes over
// from, or zeros. A request is a key's own word that it is to be a device of the persona, so
// nobody adds a key whose holder did not ask: [persona id 32][node key 1984], and the key's
// signature of those. One of kind RETIRE says that a key signs no more, and how much of its
// tree here counts: [ref 8][count u32][top 32][last 32], `last` the top of all there is of it,
// by which who has none of it takes it.

const REQUEST = 32 + KEY;
const requestBody = (id) => concat([DOMAIN_DEVICE, id, myKey]);
/** The key of the request `raw` to be a device of `id`, or null for one that is to another
 *  persona or that its key did not sign. */
async function requested(id, raw) {
  if (raw.length !== REQUEST + SIG || !equal(raw.subarray(0, 32), id)) return null;
  const body = raw.slice(0, REQUEST), key = body.subarray(32);
  const ok = await signedBy(key, raw.subarray(REQUEST), [DOMAIN_DEVICE, body]);
  return ok ? key : null;
}
const nameText = (name) =>
  [...String(name ?? "").trim()].slice(0, MAX_NICK).join("") || "device";
function deviceBody(over, name, request) {
  const n = utf8Encode(name);
  return concat([fromHex(over ?? OWN), u8(n.length), n, request]);
}

const read = new Map();       // persona id and body hash, hex -> what that says there, checked
/** What `body`, by its `hash`, says of a key of `id`: { over, name, key }, `key` null where it
 *  names none that counts. */
async function readDevice(id, hash, body) {
  const h = toHex(id) + toHex(hash);
  if (!read.has(h)) {
    const says = { over: null, name: "", key: null };
    try {
      const r = new Reader(body);
      says.over = toHex(r.bytes(8));
      says.name = nameText(utf8Decode(r.bytes(r.u8())));
      says.key = await requested(id, r.rest());
    } catch {}
    read.set(h, says);
  }
  return read.get(h);
}

/** The posts of persona `id` about itself that count, each tree's in the order they were signed:
 *  of a retired key, those up to where it was retired. */
async function about(id) {
  const out = [], keys = personaOf(id)?.keys;
  for (const h of await store.heads(ABOUT, id)) {
    const end = keys?.get(h.ref)?.end, { posts } = await store.signedPosts(h);
    const leads = !end || h.end < end.count || (await store.topAt(h, end.count)) === end.top;
    const counts = (p) => leads && (!end || p.count <= end.count);
    out.push(...posts.filter(counts).map((p) => ({ ...p, id: fromHex(p.id) })));
  }
  return out;
}
/** What those say of keys, by the ref of who signs it, OWN for the top key. */
async function aboutKeys(id) {
  const out = new Map();
  for (const p of await about(id)) {
    const body = p.kind === PROFILE ? null : await blobs.get(ABOUT, p.bodyHash);
    if (!body) continue;
    const by = isDevice(p.ref) ? p.ref : OWN, says = { kind: p.kind, body, ref: refOf(p.id) };
    if (p.kind === DEVICE) Object.assign(says, await readDevice(id, p.bodyHash, body));
    out.set(by, [...(out.get(by) ?? []), says]);
  }
  return out;
}

/** What a persona whose top key's tree is `tree` has said of its keys, `said` (`aboutKeys`),
 *  from the top down (PERSONA.md, Which keys count):
 *    keys       each key by its ref, { ref, key, name, over, level, live, end }: one more than
 *               the level of the key that added it; whether it is in use; and how much of its
 *               tree here counts, { count, top, last }, once it is retired. That is for a key of
 *               a lower level to say: the lowest counts, and of one key the last word.
 *    ends       how far retired keys go elsewhere (`endOf`), each with the refs that say so */
function judge(tree, said) {
  const keys = new Map(), ends = new Map(), retired = new Map();
  const from = tree ? [{ ref: OWN, level: 0 }] : [];
  for (const k of from) {
    if (k.ref !== OWN) {
      if (keys.has(k.ref) || keys.size >= MAX_KEYS) continue;
      const word = retired.get(k.ref);
      k.end = word?.level < k.level ? word : null;
      k.live = !k.end && numberOf(tree) !== CLOSING;
      keys.set(k.ref, k);
    }
    const { level } = k;
    for (const { kind, body, ref, key, name, over } of said.get(k.ref) ?? []) {
      if (kind === DEVICE && key) {
        from.push({ ref, key, name, over, level: level + 1 });
      } else if (kind === RETIRE && body.length === 76) {
        const whom = toHex(body.subarray(0, 8)), was = retired.get(whom);
        const count = readU32(body, 8);
        const [top, last] = [12, 44].map((at) => toHex(body.subarray(at, at + 32)));
        if (!was || was.by === k.ref) retired.set(whom, { by: k.ref, level, count, top, last });
      } else if (kind === ENDS) {
        for (let i = 0; i < body.length; i += 32) {
          const end = toHex(body.subarray(i, i + 32));
          (ends.get(end) ?? ends.set(end, []).get(end)).push(k.ref);
        }
      }
    }
  }
  return { tree, keys, ends };
}

/** Work out again which keys `id` has, by the posts held. Which trees count goes by the keys, so
 *  it is done until it stays the same: once for each device between the top key and the last.
 *  Answers whether anything moved. One at a time, so that none ends on what another began on. */
let walking = Promise.resolve();
const walk = (id) => (walking = walking.catch(() => {}).then(() => walkNow(id)));
async function walkNow(id) {
  const top = personaOf(id)?.top ?? (await blobs.get(ABOUT, id));
  if (top?.length !== KEY) return false;
  const p = personaOf(id) ?? { id: id.slice(), top, ...judge(null, new Map()) };
  personas.set(toHex(id), p);
  const mark = () => JSON.stringify(
    [p.tree, [...p.keys.values()].map((k) => [k.ref, k.live, k.end]), [...p.ends]]);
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

/** What names how far the key `ref` goes in `context`: a hash with the top of its log there, or
 *  zeros where its tree counts no more. */
const endOf = async (ref, context, top) =>
  toHex(await sha256([DOMAIN_END, fromHex(ref), u8(context.length), context, top]));

/** Whether to take something new that `id`'s key `ref` signed: it is in use, or it is no newer
 *  than the persona says that key goes, where it is a root with `top` in `context`. Null where
 *  the key is not known here. */
async function admit(id, ref, context = null, top = null) {
  const p = personaOf(id), k = keysOf(p).find((x) => x.ref === ref);
  if (!k) return null;
  if (k.live || !top) return k.live;
  if (equal(context, ABOUT)) return k.end?.last === toHex(top);
  return p.ends.has(await endOf(ref, context, top));
}

/** The refs of the keys that the key `ref` of `keys` took over from, the last first. Only who
 *  may retire a key adds one that takes over from it. */
function overOf(keys, ref) {
  const out = [];
  for (let k = keys.get(ref), old; (old = keys.get(k?.over)); k = old) {
    if (k.level > old.level || out.includes(old.ref)) break;
    out.push(old.ref);
  }
  return out;
}

/** Of `id`'s keys `refs`, those whose trees in `context` count: they are its still, and of one
 *  retired, none that took over from it said that its tree counts no more. Of the top key's
 *  trees the last counts. Of a persona not known here nothing can be said. */
async function standing(id, context, refs) {
  const p = personaOf(id), last = refs.filter((ref) => !isDevice(ref)).sort().at(-1), out = [];
  if (!p) return refs;
  for (const ref of refs) {
    const k = p.keys.get(ref);
    let counts = isDevice(ref) ? !!k : ref === last;
    if (k && !k.live && !equal(context, ABOUT)) {
      const by = p.ends.get(await endOf(ref, context, ZERO32)) ?? [];
      counts = !by.some((b) => overOf(p.keys, b).includes(ref));
    }
    if (counts) out.push(ref);
  }
  return out;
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
/** What this node answers for, as guest-lib/persona-restore.js has it, or null. It may sign
 *  nothing while `held`: the browser lost posts signed with its key, and the user has not said
 *  since that what is here is their latest. */
function mine() {
  const me = signer();
  if (!me) return null;
  const { id, ref } = me, { keys } = personaOf(id), over = overOf(keys, ref);
  const retired = [...keys.values()].filter((k) => !k.live).map((k) => k.ref);
  return { id, ref, held: context.lost !== (said?.lost ?? 0), why: HELD, retired, over };
}

/** Of `trees`, [author, context, ref] each, in hex, which have not counted for KEEP, by when
 *  this was first asked of each since it does not. A thief may be who said that it counts no
 *  more, so until then nothing is lost. */
async function expired(trees) {
  const out = [], since = new Set(await fs.list("gone.")), now = Date.now();
  for (const [id, ctx, ref] of trees.map((t) => t.map(fromHex))) {
    const key = `gone.${toHex(await sha256([id, ref, ctx]))}`, noted = since.has(key);
    const counts = (await standing(id, ctx, [toHex(ref)])).length > 0;
    const old = !counts && noted && now - fromJson(await fs.get(key)) > KEEP;
    out.push(old);
    if (!counts && !noted) await fs.put(key, toJson(now));
    else if (noted && (counts || old)) await fs.delete(key);
  }
  return out;
}

/** Say how far retired keys of this node's persona go: { ref, context, top } each, `top` null
 *  for one whose tree counts no more. */
async function sayEnds(list) {
  const p = personaOf(self), me = signer()?.ref, out = [];
  for (const { ref, context, top } of list) {
    const end = await endOf(ref, fromHex(context), top ? fromHex(top) : ZERO32);
    if (p.keys.has(ref) && !p.ends.get(end)?.includes(me)) out.push(fromHex(end));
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
    if (!(await profileOf(fromHex(h)))) return await syncAll(linked());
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
    standing: (groups) =>
      Promise.all(groups.map(([id, ctx, refs]) => standing(id, ctx, refs))),
    // Of retired keys the posts here say all there is to say.
    async mine() { return mine() && { ...mine(), retired: [], over: [] }; },
    async found(trees) { latest.set(PERSONA, trees); },
    async expired() { return []; },
  },
  describe({ kind }, body) {
    if (kind !== PROFILE) return undefined;
    return body && `nick: ${readProfile(body)?.nick || "none"}`;
  },
  accepts: (author) => wanted.has(toHex(author)) || !!personaOf(author),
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
const newestProfile = async (id) => Threadstore.newest((await about(id))
  .filter((p) => p.kind === PROFILE).sort((a, b) => a.time - b.time));

/** A persona's profile, `{ nick, picture, ref, at }`, or null while none is held. */
async function profileOf(id) {
  const p = await newestProfile(id), read = p && readProfile(await blobs.get(ABOUT, p.bodyHash));
  return read && { ...read, ref: p.ref, at: Math.floor(p.time / 1000), hash: p.bodyHash };
}

/** Post `items`, each { kind, body, parent }, under this node's key, in the thread of its
 *  persona's posts or a new one, and tell the peers linked. */
async function publish(items) {
  const { id } = await store.names.self();
  const thread = (await store.posts(id, ABOUT))[0]?.thread ?? null;
  const made = items.map((item, i) => ({ thread: thread ?? (i ? "previous" : null), ...item }));
  await store.publish(ABOUT, made);
  await walk(id);
  await tell();
}
/** Tell the peers linked, but those in `but`, that there is something new. */
async function tell(but = []) {
  const peers = linked().filter((p) => !but.some((b) => equal(b, p)));
  await store.push(peers, ABOUT, []);
}

/** Sign this node's persona's profile, after taking what the linked peers hold of it. */
async function signProfile(nick, picture) {
  const n = utf8Encode(String(nick ?? "").trim()), body = concat([u8(n.length), n, picture]);
  if (n.length > 255 || !readProfile(body)) throw new Error(`a nick is at most ${MAX_NICK} characters, and a picture a JPEG of at most ${MAX_PICTURE >> 10} KB`);
  await syncAll(linked());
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
      const rest = (await about(id)).filter((p) => p.kind !== PROFILE);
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

/** The key `ref` of persona `p`, a device's. */
function deviceOf(p, ref) {
  const k = p?.keys.get(ref);
  if (!k) throw new Error("that device is not one of the persona's any more");
  return k;
}
/** The post that retires the key `ref` of persona `p` after `count` updates of its tree here, by
 *  default all that is held. */
async function retiring(p, ref, count = null) {
  deviceOf(p, ref);
  const h = (await store.heads(ABOUT, p.id)).find((x) => x.ref === ref);
  const n = count ?? h?.end ?? 0;
  const top = h ? await store.topAt(h, n) : toHex(ZERO32);
  if (!top) throw new Error("what it did up to there is not all here");
  return { kind: RETIRE, body: concat([fromHex(ref), u32(n), fromHex(top), h?.top ?? ZERO32]) };
}

/** Add the linked peer that asks with `code` as a device called `name`; or to take over from the
 *  one whose key is `over`, which is retired then. */
async function addDevice(code, name, over = null) {
  await syncAll(linked());
  const { id } = await store.names.self(), p = personaOf(id);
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
  const old = over && deviceOf(p, over), items = [];
  if (old && !isBelow(old)) throw new Error("only a device above it can do that");
  if (old?.live) items.push(await retiring(p, over));
  const body = deviceBody(over, old?.name ?? nameText(name), request);
  await publish([...items, { kind: DEVICE, body }]);
}
/** The code of a request: the start of its hash. */
const codeOf = async (request) =>
  toHex((await sha256([DOMAIN_DEVICE, request])).subarray(0, 8));

/** Whether this node may retire the device `k` of its persona's: the phrase is at level 0, and a
 *  device one below the key that added it. */
const isBelow = (k) => (personaOf(self)?.keys.get(signer()?.ref)?.level ?? Infinity) < k.level;

/** Retire the device whose key is `ref`, for everyone who hears of it: it adds nothing more.
 *  What it wrote stays, but for what it did to the persona after `count` updates. */
async function retireDevice(ref, count) {
  await syncAll(linked());
  const p = personaOf(self);
  if (!isBelow(deviceOf(p, ref))) throw new Error("only a device above it can do that");
  await publish([await retiring(p, ref, count)]);
}

// ---- the phrase -----------------------------------------------------------------------------
// The top key of a phrase signs a whole new tree each time, with all it has to say, under the
// next number: the last counts. It is signed in the view, which alone sees the phrase.

/** What the top key `top` signs: all it has said, then that the devices in `retire` are
 *  retired, { ref, count } each (`retiring`), and with a `request` that one is added, called
 *  `name` or to take over from the one whose key is `over`; or with `close`, that the persona
 *  is closed. `salt` is 4 random bytes. Answers what `say` takes, but for the signature, which
 *  is of `message`. */
async function draft({ top, salt, retire = [], request = null, name, over = null, close }) {
  const id = await sha256([top]), p = personaOf(id), items = [];
  const again = (await about(id)).filter((x) => !isDevice(x.ref))
    .map(({ thread, post }) => ({ thread, post }));
  for (const { ref, count } of retire) items.push(await retiring(p, ref, count));
  if (request) {
    const called = over ? deviceOf(p, over).name : nameText(name);
    items.push({ kind: DEVICE, body: deviceBody(over, called, request) });
  }
  const thread = again[0]?.thread ?? null;
  const made = items.map((item, i) => ({ thread: thread ?? (i ? "previous" : null), ...item }));
  const number = close ? CLOSING : (p?.tree ? numberOf(p.tree) : 0) + 1;
  const ref = toHex(concat([u32(number), salt]));
  const { posts, message } = await store.draft(ABOUT, { id, ref }, again, made);
  return { top, ref, posts, bodies: items.map((i) => i.body), message };
}

/** Take what a top key signed, `draft`'s with its signature `sig`, and tell the peers linked. */
async function say({ top, ref, posts, bodies, sig }) {
  const id = await sha256([top]), { message } = await store.draft(ABOUT, { id, ref }, posts);
  if (isDevice(ref) || !(await signedBy(top, sig, [message]))) {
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

// ---- the posts of retired devices -----------------------------------------------------------
//
// Each app says how far a retired key's posts go, by what it holds. On a device that takes
// over from one, it also says what those posts are, by what is here or else what the linked
// peers have; and so it does of this node's own where the browser lost what it kept. The user
// says which copy is their latest, and may cut them from some post on. The asking and the
// cutting are guest-lib/persona-restore.js's, in each app; the answers are kept here.

/** What the apps found, the newest first: { app, key, tree, own, device, versions }, `key` and
 *  `tree` what the answer goes by, and `device` the name of the one that signed it. What the user
 *  has answered is not asked of again. */
async function latestFound() {
  const out = [], me = signer(), { keys } = personaOf(self), held = mine().held;
  for (const [app, trees] of latest) {
    for (const { context: ctx, tree, versions } of trees) {
      const own = tree === me.ref, key = `${app}.${ctx}`;
      if (own ? !held : said?.cuts[key]?.[tree] || !keys.has(tree)) continue;
      for (const p of versions.flatMap((v) => v.peers)) p.nick = await nickOf(p.peer);
      out.push({ app, key, tree, own, device: keys.get(tree)?.name ?? null, versions });
    }
  }
  const at = ({ versions: [v] }) => Math.max(0, ...v.posts.map((p) => p.time));
  return out.sort((a, b) => at(b) - at(a));
}

/** The user has seen what is here of this node's own posts, and says of those taken over where
 *  to cut them, by `key` and `tree`: { top, end, count }. Each app does so as it is next
 *  opened or hears of a peer. */
async function confirmLatest(cuts = {}) {
  const by = toHex(myKey.subarray(0, ED)), all = { ...said?.cuts };
  for (const [key, trees] of Object.entries(cuts)) all[key] = { ...all[key], ...trees };
  said = { by, lost: context.lost, cuts: all };
  await fs.put("cuts", toJson(said));
  await syncAll(linked());
  await tell();
}

/** The devices of persona `p` as the view draws them: whether each is retired, and may be from
 *  here (`below`); and what it did to the persona, { count, time, text }, `count` the updates of
 *  its tree up to that, of the `counts` that count. */
async function devicesJson(p) {
  const out = [], heads = p ? await store.heads(ABOUT, p.id) : [];
  const nameOf = (ref) => p.keys.get(ref)?.name ?? "a device";
  for (const k of p?.keys.values() ?? []) {
    const h = heads.find((x) => x.ref === k.ref), acts = [];
    const { posts } = h ? await store.signedPosts(h) : { posts: [] };
    for (const { kind, bodyHash, count, time } of posts) {
      const body = kind === ENDS ? null : await blobs.get(ABOUT, bodyHash);
      if (!body) continue;
      const text = kind === DEVICE ? `added ${(await readDevice(p.id, bodyHash, body)).name}`
        : kind === RETIRE ? `retired ${nameOf(toHex(body.subarray(0, 8)))}`
          : `nick: ${readProfile(body)?.nick || "none"}`;
      acts.push({ count, time, text });
    }
    out.push({ name: k.name, ref: k.ref, key: toHex(k.key.subarray(0, ED)), retired: !k.live,
      first: k.level === 1, below: isBelow(k), counts: k.end?.count ?? h?.end ?? 0, acts });
  }
  return out;
}

async function status() {
  const me = signer(), held = !!mine()?.held;
  return {
    ...(await stand()), self: me ? toHex(me.id) : null, ref: me?.ref ?? null,
    profile: me ? profileJson(await profileOf(me.id)) : null,
    devices: await devicesJson(self && personaOf(self)), held,
    latest: me ? await latestFound() : [],
  };
}

/** What persona `id`, in hex, is by what the linked peers hold: whether it is `known` or
 *  `closed`, and its devices. */
async function find({ id }) {
  if (!isId(id)) throw new Error("a persona id is 64 hex digits");
  wanted.add(id);
  await syncAll(linked());
  const p = personas.get(id);
  return { id, known: !!p?.tree, closed: closed(p), devices: await devicesJson(p) };
}

/** Fetch and keep the personas `ids`, in hex, to serve to whoever restores one on a new device. */
async function keep(ids) {
  for (const h of ids) wanted.add(h);
  await syncAll(linked());
  let held = 0, profiles = 0;
  for (const h of ids) if (personas.get(h)?.tree) held++;
  for (const { id } of personas.values()) if (await newestProfile(id)) profiles++;
  return { personas: personas.size, held, asked: ids.length, profiles };
}

const idsIn = (list) => [...new Set((Array.isArray(list) ? list : []).filter(isId))];

/** The view's calls: `status`; `confirm`, that the posts shown are the latest, and where to
 *  cut those of retired devices, `cuts`; `profile`, which signs this node's persona's profile:
 *  `nick`, and `picture`, a small JPEG's bytes, or none; `add`, which adds the device that
 *  shows `code`, called `name` or to take over from the one `over` names; `retire`, which
 *  retires the one `ref` names after `count` updates; `find`, which asks the linked peers for
 *  persona `id`; and `draft` and `say`, for what its phrase signs. And a keeper's
 *  (node/keeper.mjs): `keep`, which asks them for every persona in `ids`. */
const calls = {
  status, copies, draft, say, find,
  confirm: ({ cuts }) => confirmLatest(cuts),
  profile: ({ nick, picture }) =>
    signProfile(nick, picture instanceof Uint8Array ? picture : EMPTY),
  add: ({ code, name, over }) => addDevice(code, name, over),
  retire: ({ ref, count }) => retireDevice(ref, count),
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
  if (note.length === 32) {
    self = note.slice();
    wanted.add(toHex(self));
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
    return toJson(await Promise.all(ask.groups.map(([of, ctx, refs]) =>
      standing(fromHex(of), fromHex(ctx), refs))));
  }
  if (ask.op === "mine") return toJson(mine());
  if (ask.op === "cuts") return toJson(said?.cuts[ask.key] ?? null);
  if (ask.op === "found") {
    latest.set(ask.app, ask.trees);
    return toJson(true);
  }
  if (ask.op === "expired") return toJson(await expired(ask.trees));
  if (ask.op === "say") {
    await sayEnds(ask.ends);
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
