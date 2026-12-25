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
// persona this node is to be a device of; or none: a persona of the node's own key), `ctx`,
// `names` (key → nick, for the context) and `ui` (the view's calls, and a keeper's `keep`).

const PERSONA = APP.protocols[0];
const KEY = 1984, SIG = 3373;
const DOMAIN_DEVICE = utf8Encode("persona-device-v3\0");
/** The threadstore context of a persona's posts about itself, and their kinds. */
const ABOUT = utf8Encode("persona");
const PROFILE = 0, DEVICE = 1, RETIRE = 2, NAME = 3;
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
//   said   what the user answered under this node's key, in JSON: `said`, below
//   logs.  how far each log of the persona's devices goes that an app here has, by app: `logs`
// and threadstore's (t., d.) and blobstore's (x., xc., xu.) for the posts and top keys.

// persona id hex -> { id, top: its top key, tree: the ref of the top key's tree that counts, or
// null, and what the posts say (`judge`): keys }
const personas = new Map();
let named = new Map();        // peer key hex -> [{ id, own, live }], the personas that have it
// Moves whenever the keys of a persona do. It starts anywhere, so that an app holding the count
// from before this one restarted does not meet it again.
let version = Math.floor(Math.random() * 0x100000000);
let self = null;              // the persona this node is, or is to be a device of
// What the user answered, or null: { by, of, lost }, `by` this node's key, `of` the persona it is
// to be a device of, and `lost` the context's as they said that its posts there are their latest.
let said = null;
// What each app has of the persona's devices' logs, and what it found of those retired and of this
// one while held, as persona-restore.js says both.
const logs = new Map(), found = new Map();
let myKey = null;

const personaOf = (id) => personas.get(toHex(id));
const zero = (bytes) => bytes.every((b) => b === 0);
const refOf = (id) => toHex(concat([[id[0] | 0x80], id.subarray(1, 8)]));

/** Load what is stored, once. */
const load = once(async () => {
  myKey = await host.call("identity/hybrid-key", EMPTY);
  said = fromJson((await fs.get("said")) ?? toJson(null));
  for (const k of await fs.list("logs.")) logs.set(k.slice(5), fromJson(await fs.get(k)));
  if (said?.by !== toHex(myKey.subarray(0, ED))) said = null;
  for (const id of await store.authors(ABOUT)) await walk(id);
});

// ---- posts about keys -----------------------------------------------------------------------
// A post of kind DEVICE adds a key: [over 8][n u8][name, UTF-8][request], `over` the ref of one it
// takes the place of, or zeros. A request is a key's own word that it is to be a device of the
// persona, so nobody adds a key whose holder did not ask, and names the device it asks: [persona id
// 32][node key 1984][ref 8], and the key's signature of those. One of kind RETIRE says that a key
// signs no more, and how far each of its logs had come: [ref 8][ids of the retires of it before
// this][m u16] and m × [log 32][count u32][top 32], `log` as persona-restore.js names one. One of
// kind NAME is what the device that signs it is called from then on, in UTF-8.

const REQUEST = 32 + KEY + 8;
/** The key of the request `raw` to be a device of `id`, added by the one whose ref is `by`, or
 * null for one that asks anything else or that its key did not sign. */
async function requested(id, raw, by) {
  const key = raw.slice(32, 32 + KEY), asked = raw.slice(32 + KEY, REQUEST);
  if (raw.length !== REQUEST + SIG) return null;
  if (!equal(raw.subarray(0, 32), id) || toHex(asked) !== by) return null;
  const ok = await signedBy(key, raw.subarray(REQUEST), [DOMAIN_DEVICE, raw.slice(0, REQUEST)]);
  return ok ? key : null;
}
const nameText = (name) =>
  [...String(name ?? "").trim()].slice(0, MAX_NICK).join("") || "device";
function deviceBody(over, name, request) {
  const n = utf8Encode(name);
  return concat([fromHex(over ?? OWN), u8(n.length), n, request]);
}

const read = new Map();       // persona id, by whom and body hash, hex -> what that says, checked
/** What `body`, by its `hash`, that the key `by` of `id` signed, says of a device: { over, name,
 *  key }, `key` null where it names none that counts. */
async function readDevice(id, by, hash, body) {
  const h = toHex(id) + by + toHex(hash);
  if (!read.has(h)) {
    const says = { over: null, name: "", key: null };
    try {
      const r = new Reader(body);
      says.over = toHex(r.bytes(8));
      says.name = nameText(utf8Decode(r.bytes(r.u8())));
      says.key = await requested(id, r.rest(), by);
    } catch {}
    read.set(h, says);
  }
  return read.get(h);
}
/** What `body` says of a key that is retired: { whom, names, logs }, or null. */
function readRetire(body) {
  const r = new Reader(body), list = (f) => Array.from({ length: r.u16() }, f);
  try {
    return { whom: toHex(r.bytes(8)), names: list(() => toHex(r.bytes(32))),
      logs: list(() => ({ log: toHex(r.bytes(32)), count: r.u32(), top: toHex(r.bytes(32)) })) };
  } catch { return null; }
}

/** The posts of persona `id` about itself that count. */
const about = (id) => store.posts(id, ABOUT);
/** What those say of keys, by the ref of who signs it, OWN for the top key. */
async function aboutKeys(id) {
  const out = new Map();
  // In the order they were signed, as a post's time is only its writer's word.
  for (const p of (await about(id)).sort((a, b) => a.index - b.index)) {
    const body = p.kind === PROFILE ? null : await blobs.get(ABOUT, p.bodyHash);
    if (!body) continue;
    const by = isDevice(p.ref) ? p.ref : OWN, says = { ref: refOf(p.id), id: toHex(p.id) };
    if (p.kind === DEVICE) Object.assign(says, await readDevice(id, by, p.bodyHash, body));
    if (p.kind === RETIRE) Object.assign(says, readRetire(body));
    if (p.kind === NAME) says.called = nameText(utf8Decode(body));
    out.set(by, [...(out.get(by) ?? []), says]);
  }
  return out;
}

/** What a persona whose top key's tree is `tree` has said of its keys, `said` (`aboutKeys`),
 * from the top down (PERSONA.md, Which keys count): `keys`, each by its ref, { ref, key, name,
 * over, level, live, words, end }: one level below the key that added it; whether it is in use;
 * the retires of it that count; and the last, the highest key's of those made at once, or null.
 * */
function judge(tree, said) {
  const keys = new Map(), words = [], had = new Set();
  const from = tree ? [{ ref: OWN, level: 0 }] : [];
  for (const k of from) {
    if (k.ref !== OWN) {
      if (keys.has(k.ref) || keys.size >= MAX_KEYS) continue;
      keys.set(k.ref, k);
    }
    for (const { key, whom, ref, name, over, called, ...says } of said.get(k.ref) ?? []) {
      if (called) k.name = called;
      if (whom) words.push({ ...says, whom, by: k });
      // A request adds its key once.
      const once = key && k.ref + toHex(key.subarray(0, ED));
      if (!key || had.has(once)) continue;
      had.add(once);
      from.push({ ref, key, name, over, level: k.level + 1 });
    }
  }
  for (const k of keys.values()) {
    k.words = words.filter((w) => w.whom === k.ref && mayRetire(keys, w.by, k));
    const named = new Set(k.words.flatMap((w) => w.names));
    k.end = k.words.find((w) => !named.has(w.id)) ?? null;
    k.live = !k.end && numberOf(tree) !== CLOSING;
  }
  return { tree, keys };
}
/** Whether the key `by` may retire `k`: it is on a level above, or takes its place, or that of
 * one that did. Only from a level above `k` can one be added in its place. */
function mayRetire(keys, by, k) {
  if (!by || by.level < k.level) return !!by;
  for (let n = by, old; (old = keys.get(n.over)) && n.level <= old.level; n = old) {
    if (old === k) return true;
  }
  return false;
}

/** Work out again which keys `id` has, by the posts held. Which trees count goes by the keys, so
 *  it is done until it stays the same: once for each device between the top key and the last.
 *  Answers whether anything moved. One at a time, so that none ends on what another began on. */
const walking = oneByOne();
const walk = (id) => walking(() => walkNow(id));
async function walkNow(id) {
  const top = personaOf(id)?.top ?? (await blobs.get(ABOUT, id));
  if (top?.length !== KEY) return false;
  const p = personaOf(id) ?? { id: id.slice(), top, ...judge(null, new Map()) };
  personas.set(toHex(id), p);
  const mark = () =>
    JSON.stringify([p.tree, [...p.keys.values()].map((k) => [k.ref, k.live, k.end?.id])]);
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

/** Which personas have each peer key, now or before. One that added this node's has it as a
 *  device, also where this node lost that it asked. */
function reindex() {
  named = new Map();
  for (const p of personas.values()) {
    for (const { key, live, ref } of keysOf(p)) {
      const ed = toHex(key.subarray(0, ED));
      named.set(ed, [...(named.get(ed) ?? []), { id: p.id, own: ref === OWN, live }]);
    }
  }
  self = addedBy(myKey)?.id ?? self;
}
/** The persona that has added `key`, as `named` has it, if any. */
const addedBy = (key) => named.get(toHex(key.subarray(0, ED)))?.find((k) => !k.own);

// ---- the names --------------------------------------------------------------------------

/** Every key persona `p` has had: its devices', and the top one where that is a node's own. */
const keysOf = (p) => [...(p?.tree === OWN ? [{ ref: OWN, key: p.top, live: true }] : []),
  ...(p?.keys.values() ?? [])];

/** The key of `id`'s that `ref` names (null: one in use), as { ref, key }, or null. */
function keyOf(id, ref) {
  const k = keysOf(personaOf(id)).find((x) => (ref === null ? x.live : x.ref === ref));
  return k ? { ref: k.ref, key: k.key } : null;
}

/** Whether to take something new that `id`'s key `ref` signed, or null where it is not known
 * here. */
const admit = (id, ref) => keysOf(personaOf(id)).find((x) => x.ref === ref)?.live ?? null;

/** Where the logs of `id`'s keys `refs` end, by ref: null for one in use, what its retire says
 * for another, and nothing for one that is not theirs. Of the top key's trees the last counts.
 * Of a persona not known here nothing can be said. */
function endsOf(id, refs) {
  const p = personaOf(id), last = refs.filter((ref) => !isDevice(ref)).sort().at(-1), out = {};
  for (const ref of refs) {
    const k = p?.keys.get(ref);
    if (!p || k || ref === last) out[ref] = k?.end?.logs ?? null;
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
  const { id, ref } = me, { keys } = personaOf(id);
  const held = context.lost !== (said?.of === toHex(id) ? said.lost : 0);
  const asked = [...keys.values()].filter((k) => k.end && mayRetire(keys, keys.get(ref), k))
    .map((k) => k.ref);
  return { id, ref, held, why: HELD, asked: held ? [...asked, ref] : asked };
}

/** Keep how far the logs of this node's persona's devices go in `app`, for the next retire. */
async function hearLogs(app, all) {
  logs.set(app, all);
  await fs.put("logs." + app, toJson(all));
}
const postsOf = (f) => (f.whole ? -1 : f.posts.length);
/** Hear which versions `app` found of the logs asked of. Answers how many posts are here of each,
 *  the last ones, or -1 for all. */
function hearFound(app, all) {
  const had = found.get(app) ?? [];
  // One with a post whose text was not here is told again, as it may be by now.
  const whole = (h) => h.posts.every((p) => p.text !== null);
  const kept = (f) => had.find((h) => h.top === f.top && whole(h)) ?? { posts: [], whole: false };
  found.set(app, all.map((f) => ({ ...kept(f), ...f })));
  return found.get(app).map(postsOf);
}
/** And the `posts` before those, of the version with `top`: the first there are, if `last`. */
function hearPage(app, top, posts, last) {
  const f = found.get(app).find((f) => f.top === top);
  f.posts.unshift(...posts);
  f.whole = last;
  return postsOf(f);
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
    admit: async (id, ref) => (isDevice(ref) ? admit(id, ref) : true),
    ends: async (groups) => groups.map(([id, , refs]) => endsOf(id, refs)),
    mine: async () => mine(),
    logs: (all) => hearLogs(PERSONA, all),
    found: async (all) => hearFound(PERSONA, all),
    page: async (...page) => hearPage(PERSONA, ...page),
  },
  describe({ kind }, body) {
    if (!body) return null;
    if (kind === PROFILE) return `nick: ${readProfile(body)?.nick || "none"}`;
    if (kind === NAME) return `took the name ${nameText(utf8Decode(body))}`;
    const r = new Reader(body), ref = toHex(r.bytes(8));
    if (kind === DEVICE) return `added ${nameText(utf8Decode(r.bytes(r.u8())))}`;
    return `retired ${personaOf(self)?.keys.get(ref)?.name ?? "a device"}`;
  },
  accepts: (author) => wanted.has(toHex(author)) || !!personaOf(author),
  // A peer may be another persona's since it was linked: whose it is comes first.
  onPush: async (peer, ctx) => {
    if (!equal(ctx, ABOUT)) return false;
    await meet(peer);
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

/** Each named persona's keys in use → its nick, with the device's name in brackets, for the
 *  `names` service, while no other persona has the key too. */
async function names() {
  const out = {};
  for (const p of personas.values()) {
    const nick = (await profileOf(p.id))?.nick;
    for (const { key, name } of nick ? keysOf(p) : []) {
      const ed = key.subarray(0, ED), called = name ? `${nick} (${name})` : nick;
      if (equal(idOf(ed) ?? EMPTY, p.id)) out[toHex(ed)] = called;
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
/** The post that retires the key `ref` of persona `p`: how far its logs go here, or where it is
 *  retired already, what that said; but for the logs in `cuts`, { count, top } each. */
function retiring(p, ref, cuts = {}) {
  const { end, words } = deviceOf(p, ref);
  const here = [...logs.values()].flat().filter((l) => l.ref === ref);
  const all = new Map((end?.logs ?? here).map((l) => [l.log, l]));
  for (const [log, cut] of Object.entries(cuts)) all.set(log, { log, ...cut });
  return { kind: RETIRE, body: concat([fromHex(ref),
    u16(words.length), ...words.map((w) => fromHex(w.id)), u16(all.size),
    ...[...all.values()].flatMap((l) => [fromHex(l.log), u32(l.count), fromHex(l.top)])]) };
}

/** Add the linked peer that asks with `code` as a device called `name`. */
async function addDevice(code, name) {
  await syncAll(linked());
  const { id, ref } = await store.names.self(), p = personaOf(id);
  const asks = await Promise.all(context.linked.map(async (peer) => {
    const got = await sendJoin(fromHex(peer), [id, ref], true).catch(() => null);
    return got?.[0] === 1 ? got.subarray(1) : EMPTY;
  }));
  const wants = String(code ?? "").toLowerCase().replace(/\s/g, "");
  const codes = await Promise.all(asks.map((raw) => codeOf(raw.subarray(0, 32 + KEY))));
  const request = asks[codes.indexOf(wants)];
  const key = request && (await requested(id, request, ref));
  if (!key) throw new Error("no peer linked now shows that code");
  if (addedBy(key)) throw new Error("it is a device of a persona already");
  if (p.keys.size >= MAX_KEYS) throw new Error("a persona has at most 64 keys");
  await publish([{ kind: DEVICE, body: deviceBody(null, nameText(name), request) }]);
}
/** The code of a request: the start of its hash. */
const codeOf = async (request) =>
  toHex((await sha256([DOMAIN_DEVICE, request])).subarray(0, 8));

/** Whether this node may retire the device `k` of its persona's. */
function isBelow(k) {
  const keys = personaOf(self)?.keys;
  return !!keys && mayRetire(keys, keys.get(signer()?.ref), k);
}

/** Retire the device whose key is `ref`, or do so again, for everyone who hears of it. */
async function retireDevice(ref, cuts) {
  await syncAll(linked());
  const p = personaOf(self);
  if (!isBelow(deviceOf(p, ref))) throw new Error("only a device above it can do that");
  await publish([retiring(p, ref, cuts)]);
  await syncAll([]);
}

// ---- the phrase -----------------------------------------------------------------------------
// The top key of a phrase signs a whole new tree each time, with all it has to say, under the
// next number: the last counts. It is signed in the view, which alone sees the phrase.

/** What the top key `top` signs: all it has said, then that the devices in `retire` are
 * retired, { ref, cuts } each (`retiring`), and with a `request` that one is added, called
 * `name` or in place of the one whose key is `over`; or with `close`, that the persona is
 * closed. `salt` is 4 random bytes. Answers what `say` takes, but for the signature, which is
 * of `message`. */
async function draft({ top, salt, retire = [], request = null, name, over = null, close }) {
  const id = await sha256([top]), p = personaOf(id), items = [];
  const again = (await about(id)).filter((x) => !isDevice(x.ref))
    .map(({ thread, post }) => ({ thread, post }));
  for (const { ref, cuts } of retire) items.push(retiring(p, ref, cuts));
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
//   { join: [id, ref] } → the asked node's request to be a device of persona `id`, added by the one
//                       whose ref is `ref`, or nothing

const sendWho = sendAs(PERSONA, "who"), sendJoin = sendAs(PERSONA, "join");

/** Ask `peer` whose it is, so that its persona is taken. */
async function meet(peer) {
  const got = await sendWho(peer, true, true).catch(() => null);
  if (got?.[0] === 1 && got.length === 33) wanted.add(toHex(got.subarray(1)));
}

/** The answer to a peer's `join`: this node's request, while it asks to be a device of `id`, and
 *  not once it was, or a thief could add one that is retired again. */
async function answerJoin([id, ref]) {
  if ((await stand()).state !== "asking" || !equal(id, self)) return EMPTY;
  const body = concat([id, myKey, fromHex(ref)]);
  return concat([body, await host.call("identity/sign-hybrid", [DOMAIN_DEVICE, body])]);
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

/** Where this node stands in the persona it is to be a device of: `current`,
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

/** Make this node one that is to be a device of persona `id`, or with null a persona of its own
 *  key: its first tree, though empty, shows that it holds both halves of the key. */
async function become(id) {
  const own = await sha256([myKey]);
  self = addedBy(myKey)?.id ?? id ?? own;
  version = (version + 1) >>> 0;
  wanted.add(toHex(self));
  if (!equal(self, own)) return;
  await blobs.keep(ABOUT, own, myKey, true);
  await walk(own);
  await store.startOver(ABOUT, { id: own, ref: OWN }, []);
  await walk(own);
}

/** Ask to be a device of persona `id`, in hex, with the key this node has, or with null ask no
 *  more. */
async function join(id) {
  if (id !== null && !isId(id)) throw new Error("a persona id is 64 hex digits");
  await become(id && fromHex(id));
  await keepSaid(0);
  await syncAll(linked());
}
/** Keep what the user answered: whose device this node is to be, and `lost`, as in `said`. */
async function keepSaid(lost) {
  said = { by: toHex(myKey.subarray(0, ED)), of: toHex(self), lost };
  await fs.put("said", toJson(said));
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
  const holders = [], called = await names();
  for (const k of await fs.list("hold.")) {
    const peer = k.slice(5), got = fromJson(await fs.get(k));
    if (now - got.at > RECEIPT_AGE) {
      await fs.delete(k);
      continue;
    }
    if (!got.keys && !got.profile) continue;
    holders.push({ peer, nick: called[peer] ?? null, live: live.has(peer), ...got });
  }
  return { holders };
}

// ---- the posts of retired devices -----------------------------------------------------------
//
// Each app says how far the logs of the persona's devices go there, which a retire says, and what a
// retired one posted, for the user to cut that or to count more; and so it does of this node's own
// where the browser lost what it kept. What it says is guest-lib/persona-restore.js's.

/** What the apps found, the newest first: { app, log, ref, own, device, count, versions }, `device`
 *  the name of the one that signed it, `count` how much of it counts, and of each version the last
 *  `shows` posts, and whether there are `older`. */
async function foundNow(shows) {
  const out = [], me = mine(), { keys } = personaOf(self), called = await names();
  for (const [app, all] of found) {
    for (const { log, ref, posts, ...v } of all.filter((f) => me.asked.includes(f.ref))) {
      const k = keys.get(ref), own = ref === me.ref;
      const count = k?.end?.logs.find((l) => l.log === log)?.count ?? 0;
      for (const p of v.peers) p.nick = called[p.peer] ?? null;
      let f = out.find((o) => o.log === log);
      if (!f) out.push(f = { app, log, ref, own, device: k?.name ?? null, count, versions: [] });
      const older = posts.length > shows || !v.whole;
      f.versions.push({ ...v, posts: posts.slice(-shows), older });
    }
  }
  const at = ({ versions: [v] }) => v.posts.at(-1)?.time ?? 0;
  return out.sort((a, b) => at(b) - at(a));
}

/** The user has seen what is here of this node's own posts, and says that it is their latest. */
async function confirmLatest() {
  await keepSaid(context.lost);
  await syncAll(linked());
}

/** The devices of persona `p` as the view draws them: whether each is retired, and may be from
 *  here (`below`), the ref of the one it takes the place of, or zeros, and the `apps` here that
 *  have posts of it. */
const devicesJson = (p) => [...(p?.keys.values() ?? [])].map((k) => ({ name: k.name, ref: k.ref,
  key: toHex(k.key.subarray(0, ED)), retired: !k.live, first: k.level === 1, below: isBelow(k),
  over: k.over,
  apps: [...logs].filter(([, all]) => all.some((l) => l.ref === k.ref)).map(([app]) => app) }));

async function status({ shows = 50 } = {}) {
  const me = signer(), held = !!mine()?.held;
  return {
    ...(await stand()), self: me ? toHex(me.id) : null, ref: me?.ref ?? null,
    profile: me ? profileJson(await profileOf(me.id)) : null,
    devices: devicesJson(self && personaOf(self)), held, found: me ? await foundNow(shows) : [],
  };
}

/** What persona `id`, in hex, is by what the linked peers hold: whether it is `known` or
 *  `closed`, and its devices. */
async function find({ id }) {
  if (!isId(id)) throw new Error("a persona id is 64 hex digits");
  wanted.add(id);
  await syncAll(linked());
  const p = personas.get(id);
  return { id, known: !!p?.tree, closed: closed(p), devices: devicesJson(p) };
}

/** Fetch and keep the personas `ids`, in hex, to serve to whoever restores one on a new device.
 * */
async function keep(ids) {
  for (const h of ids) wanted.add(h);
  await syncAll(linked());
  let held = 0, profiles = 0;
  for (const h of ids) if (personas.get(h)?.tree) held++;
  for (const { id } of personas.values()) if (await newestProfile(id)) profiles++;
  return { personas: personas.size, held, asked: ids.length, profiles };
}

const idsIn = (list) => [...new Set((Array.isArray(list) ? list : []).filter(isId))];

/** The view's calls: `status`, with the last `shows` posts of each log it lists; `confirm`, that
 *  this node's own posts shown are the latest; `profile`, which signs this node's persona's
 *  profile: `nick`, and `picture`, a small JPEG's bytes, or none; `join`, which asks to be a
 *  device of persona `id`, or with null no more; `add`, which adds the device that shows `code`,
 *  called `name`; `rename`, which calls this one `name`; `retire`, which retires the one `ref`
 *  names, with where some of its logs are cut, `cuts`; `find`, which asks the linked peers for
 *  persona `id`; and `draft` and `say`, for what its phrase signs. And a keeper's
 *  (node/keeper.mjs): `keep`, which asks them for every persona in `ids`. */
const calls = {
  status, copies, draft, say, find,
  confirm: confirmLatest,
  profile: ({ nick, picture }) =>
    signProfile(nick, picture instanceof Uint8Array ? picture : EMPTY),
  join: ({ id }) => join(id),
  add: ({ code, name }) => addDevice(code, name),
  rename: ({ name }) => publish([{ kind: NAME, body: utf8Encode(nameText(name)) }]),
  retire: ({ ref, cuts }) => retireDevice(ref, cuts),
  keep: ({ ids }) => keep(idsIn(ids)),
};
/** Answers what the call does, or for one that changes something, where this node stands then. */
async function view(ask) {
  if (!Object.hasOwn(calls, ask.op)) throw new Error("persona: no such call");
  return (await calls[ask.op](ask)) ?? (await status(ask));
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
  return toJson({ ...(await names()), version });
};

guest.boot = async (note) => {
  await load();
  await become(said?.of ? fromHex(said.of) : note.length === 32 ? note.slice() : null);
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
  if (ask.op === "admit") return toJson(admit(id, ask.ref));
  if (ask.op === "ends") return toJson(ask.groups.map(([of, refs]) => endsOf(fromHex(of), refs)));
  if (ask.op === "mine") return toJson(mine());
  if (ask.op === "logs") {
    await hearLogs(ask.app, ask.logs);
    return toJson(true);
  }
  if (ask.op === "found") return toJson(hearFound(ask.app, ask.logs));
  if (ask.op === "page") return toJson(hearPage(ask.app, ask.top, ask.posts, ask.last));
  if (ask.op === "idOf") {
    const found = idOf(peer);
    return toJson(found ? toHex(found) : null);
  }
  if (ask.op === "version") return toJson(version);
  if (ask.op === "fetch") {
    if (ask.ids) return toJson(!!(await askProfiles(idsIn(ask.ids))));
    if (id) wanted.add(toHex(id));
    else await meet(peer);
    await syncAll([peer]);
    const who = id ?? idOf(peer);
    return toJson(who ? keyOf(who, null) : null);
  }
  if (ask.op === "keys") {
    const keys = keysOf(personaOf(id));
    return toJson(keys.map(({ ref, key, live, name }) => ({ ref, key, current: live, name })));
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
