// Persona's guest: names that outlive keys (PERSONA.md, which has the formats, frames and
// calls). It keeps persona logs, checks them, serves them to peers, answers other apps which
// key an id had at an epoch and which id a peer key belongs to (onApp), and signs this node's
// own records. Only this bundle can check a record: identity/verify-hybrid checks under the
// calling slot's own scope (seedkernel §12.2), as the shell's `sign` for the view does. Every
// node is a persona: one booted from a recovery phrase, or else a persona of its own key,
// whose record 0 names no recovery key; or one of the devices a persona lists beside its main
// key, each with a key of its own.
//
// The logs travel by two messages of their own, ask and push: they cannot be threadstore's,
// which checks every root by the key a log gives. A profile, a nick and a small picture, and
// the list of devices are posts in their persona's own threadstore trees, the bodies blobs,
// synced as any tree is.
//
// The shell calls it at onHost: `boot` with the note its view kept with the seed (this node
// is that persona at that epoch, and signs the record the recovery key signed, if it names
// this node's key; or empty: a persona of the node's own key), `ctx`, `names` (key → nick,
// for the context) and `ui` (the view's calls, and a keeper's `keep`). The phrase and the
// recovery key never reach the guest.

const PERSONA = APP.protocols[0];
const KEY = 1984, ED = 32, SIG = 3373;
const MAX_RECORDS = 4096;
const DOMAIN_ID = utf8Encode("persona-id-v2\0");
const DOMAIN_RECORD = utf8Encode("persona-record-v2\0");
const DOMAIN_DEVICE = utf8Encode("persona-device-v1\0");
/** The threadstore context a persona's profile and its devices are posted under, by kind. */
const PROFILES = utf8Encode("profiles");
const PROFILE = 0, DEVICES = 1;
/** A `ref`, 4 bytes, names one of a persona's keys: below DEVICE a main key, by its epoch,
 *  and from it on a device's key, by the hash of its request. */
const DEVICE = 0x80000000;
/** The epoch in the boot note of a node that is to be one of the persona's devices. */
const ASKS = 0xffffffff;
/** The most keys a persona's devices have had, in all. */
const MAX_DEVICE_KEYS = 64;
/** A nick's most characters, and a picture's most bytes: a small JPEG, as the view makes it. */
const MAX_NICK = 32, MAX_PICTURE = 16 * 1024;

// ---- what this node knows -------------------------------------------------------------------
//   log.<persona id>   the log: its records end to end, each [length u32][record]
//   fork.<persona id>  [index u32][record]: a second record at an index held, the proof of a fork
//   leftout            once the user has confirmed a restored persona's latest posts: the
//                      ids of those they left out, in JSON
// and threadstore's (t., tl., d.) and blobstore's (x., xc., xu.) for the profiles.

const logs = new Map();       // persona id hex -> { id, records: [record], frozen: index | null }
// The devices each persona lists: persona id hex -> { hash, list: [{ name, keys }] },
// `keys` as `readRequest` has them, the newest last, and `hash` of the body that says so.
const devices = new Map();
let named = new Map();        // peer key hex -> Set of persona id hex naming it, now or before
// Moves whenever a record is learned. It starts anywhere, so that an app holding the count
// from before this one restarted does not meet it again.
let version = Math.floor(Math.random() * 0x100000000);
// { id, epoch, record, end } as the shell said: the record as the recovery key signed it, and
// where the note ends before what follows it.
let self = null;
let confirmed = false;        // whether the user has confirmed a restored persona's posts
let leftOut = [];             // the ids of an earlier key's posts the user says are not theirs
// Until then, the peer whose version of the posts the user chose, { peer, of }, `of` the keys
// in `latest` where it had another. The boot note ends with it, after `self.end`.
let use = null;
let bootNote = EMPTY;
// What the apps found peers to have of a restored persona's posts, by app and context:
// { app, at, mine, posts, whole, peers: peer hex -> { theirs, other } }, `at` the newest post
// here, in ms, `posts` those that can be left out, { id, time }, as signed, and of each peer
// how many updates it has, and whether it has another history.
const latest = new Map();
let myKey = null;
let ready = null;

const zero = (bytes) => bytes.every((b) => b === 0);

/** A record: [2][n u32][recovery key 1984 in record 0, else the persona id 32][key 1984], then
 *  the recovery key's signature, but where record 0 names none, and the key's, but where it is
 *  zero: a record that closes the persona. Read from a copy, so a record never holds on to the
 *  message it came in. */
function parseRecord(raw) {
  if (!(raw instanceof Uint8Array) || raw.length < 5 || raw[0] !== 2) return null;
  const bytes = raw.slice(), n = readU32(bytes, 1), at = n === 0 ? 5 + KEY : 5 + 32;
  const recovery = n === 0 ? bytes.subarray(5, at) : null, key = bytes.subarray(at, at + KEY);
  const byRecovery = n > 0 || !zero(recovery), byKey = n === 0 || !zero(key);
  const end = at + KEY + (byRecovery ? SIG : 0);
  if (bytes.length !== end + (byKey ? SIG : 0)) return null;
  return {
    n, recovery, key, bytes, id: n === 0 ? null : bytes.subarray(5, at),
    body: bytes.subarray(0, at + KEY), sigR: byRecovery && bytes.subarray(at + KEY, end),
    sig: byKey && bytes.subarray(end),
  };
}

/** Whether `sig` is of the node key `key`, both halves, over `body` in `domain`. */
async function signedBy(key, sig, domain, body) {
  const ok = await host.call("identity/verify-hybrid", [key.subarray(0, ED), key.subarray(ED),
    sig.subarray(0, 64), sig.subarray(64), domain, body]);
  return ok[0] === 1;
}

/** Whether `r` is a record of persona `id`, whose record 0 is `first`: record 0 hashes to the
 *  id, and any other names it; and the recovery key record 0 names signed it, and so did the
 *  key it names. Each record checks on its own, so it is the recovery key that moves the
 *  persona, and no node key can. */
async function recordValid(r, id, first) {
  if (!r) return false;
  const of = r.n === 0 ? equal(await sha256([DOMAIN_ID, r.body]), id) : equal(r.id, id);
  const recovery = r.n === 0 ? r.recovery : first?.recovery;
  if (!of) return false;
  if (r.sigR && !(await signedBy(recovery, r.sigR, DOMAIN_RECORD, r.body))) return false;
  return !r.sig || (await signedBy(r.key, r.sig, DOMAIN_RECORD, r.body));
}

const encodeLog = (records) => concat(records.flatMap((r) => [u32(r.bytes.length), r.bytes]));

/** Load what is stored, once. Logs were checked when they were stored, and the lists of
 *  devices are checked as they are read. */
function load() {
  ready ??= (async () => {
    myKey = await host.call("identity/hybrid-key", EMPTY);
    for (const k of await fs.list("log.")) {
      const h = k.slice(4), b = await fs.get(k), r = new Reader(b), records = [];
      try { while (r.o < b.length) { const rec = parseRecord(r.bytes(r.u32())); if (!rec) break; records.push(rec); } } catch {}
      const forked = await fs.get("fork." + h);
      logs.set(h, { id: fromHex(h), records, frozen: forked ? readU32(forked, 0) : null });
    }
    reindex();
    await relist();
  })();
  return ready;
}

/** Which personas name each peer key, now or before. */
function reindex() {
  named = new Map();
  for (const [h, { id }] of logs) {
    for (const { key } of keys(id)) {
      const ed = toHex(key.subarray(0, ED));
      if (!named.has(ed)) named.set(ed, new Set());
      named.get(ed).add(h);
    }
  }
}

/** The index of a log's current record: the last, or where a fork froze it. */
const lastOf = (log) => (log.frozen !== null ? log.frozen : log.records.length - 1);
/** Whether a log ends in the record that closes its persona: one naming no key. */
const closed = (log) => !!log?.records.length && zero(log.records[lastOf(log)].key);

/** Take records `from` onward of persona `id`. Each new one must follow the last, and none
 *  follows one that closes it. One that differs from a record held at its index is a fork,
 *  which only the recovery key could sign: it freezes the persona at the record before it and
 *  is kept as the proof. Records are taken one answer at a time, since several peers may
 *  answer at once. */
let taking = Promise.resolve();
const takeLog = (id, from, raw) => (taking = taking.catch(() => {}).then(() => takeLogNow(id, from, raw)));
async function takeLogNow(id, from, raw) {
  const h = toHex(id);
  const log = logs.get(h) ?? { id: id.slice(), records: [], frozen: null };
  if (from > log.records.length) return false;
  let changed = false;
  for (let i = 0; i < raw.length && from + i < MAX_RECORDS; i++) {
    const index = from + i, r = parseRecord(raw[i]), first = log.records[0];
    if (!r || r.n !== index) break;
    if (index < log.records.length) {
      // Signing is randomized, so a record signed again (by a node that lost its log, before
      // it could fetch it back) differs in its signatures alone: records compare by what they
      // say, never byte for byte, and the one held stands.
      if (equal(log.records[index].body, r.body)) continue;
      // Two different records at one index: the phrase gives one body for each, so the
      // recovery key leaked.
      if (log.frozen === null && (await recordValid(r, id, first))) {
        log.frozen = index - 1;
        await fs.put("fork." + h, concat([u32(Math.max(0, index - 1)), r.bytes]));
        changed = true;
      }
      break;
    }
    if (closed(log) || !(await recordValid(r, id, first))) break;
    log.records.push(r);
    changed = true;
  }
  if (!changed) return false;
  logs.set(h, log);
  await fs.put("log." + h, encodeLog(log.records));
  reindex();
  version = (version + 1) >>> 0;
  return true;
}

// ---- the names --------------------------------------------------------------------------

const devicesOf = (id) => devices.get(toHex(id))?.list ?? [];

/** Every key persona `id` has had, { ref, key, current }: the main ones by epoch, then each
 *  device's in order. The last of each is current, but none of a retired device, and none
 *  once the persona is frozen or closed: it counts for nothing then. */
function keys(id) {
  const log = logs.get(toHex(id));
  if (!log?.records.length) return [];
  const shut = log.frozen !== null || closed(log);
  const main = log.records.slice(0, lastOf(log) + 1).filter((r) => !zero(r.key))
    .map((r) => ({ ref: r.n, key: r.key }));
  return [{ keys: main }, ...devicesOf(id)].flatMap(({ keys: of, retired }) => of.map(
    ({ ref, key }, i) => ({ ref, key, current: !shut && !retired && i === of.length - 1 })));
}

/** The key of `id`'s that `ref` names (null: its current main one), with its ref, or null. */
function keyOf(id, ref) {
  const is = (k) => (ref === null ? k.current && k.ref < DEVICE : k.ref === ref);
  const k = keys(id).find(is);
  return k ? { ref: k.ref, key: k.key } : null;
}

/** Whether `id` may sign something new with the key `ref` names, or null where that is not
 *  known here: no log of it is held, or no list with that key. */
function admit(id, ref) {
  const log = logs.get(toHex(id));
  if (!log?.records.length || (ref >= DEVICE && !keyOf(id, ref))) return null;
  return keys(id).some((k) => k.current && k.ref === ref);
}

/** Whether `id`'s key `a` took the place of its key `b`: a later one of the same device. */
function after(id, a, b) {
  if (a < DEVICE || b < DEVICE) return a < DEVICE && a > b;
  return devicesOf(id).some(({ keys: of }) => {
    const at = (ref) => of.findIndex((k) => k.ref === ref);
    return at(b) >= 0 && at(a) > at(b);
  });
}

/** The persona that has this Ed25519 half as a current key: only when exactly one known here
 *  names it, so a retired key, or one two personas claim, is nobody. */
function idOf(peer) {
  const naming = named.get(toHex(peer));
  if (!naming || naming.size !== 1) return null;
  const { id } = logs.get([...naming][0]);
  const current = keys(id).some((k) => k.current && equal(k.key.subarray(0, ED), peer));
  return current ? id : null;
}

/** Why no app may sign with this node's key `ref` yet, or null: it was restored, or took the
 *  place of a device's earlier key, and the user has not confirmed what it got back. */
function heldBack(id, ref) {
  const restored = ref < DEVICE ? bootNote[36] === 1
    : keys(id).some((k) => after(id, ref, k.ref));
  return restored && !confirmed ? "confirm your latest posts in the Persona app first" : null;
}

/** What this node signs as, for this app and the others, or null where its key is no
 *  persona's current one. */
function signer() {
  const id = idOf(myKey.subarray(0, ED)), k = id && keys(id).find((x) => equal(x.key, myKey));
  if (!k) return null;
  return { id, ref: k.ref, key: myKey, held: heldBack(id, k.ref), leftOut, use: use?.peer };
}

/** This node's own persona when it was booted from no phrase: record 0 naming its key and no
 *  recovery key, so it never moves. Made when the shell says so, with an empty `boot`. */
async function ownPersona() {
  if (named.has(toHex(myKey.subarray(0, ED)))) return;
  const body = concat([u8(2), u32(0), new Uint8Array(KEY), myKey]);
  const record = concat([body, await host.call("identity/sign-hybrid", [DOMAIN_RECORD, body])]);
  await takeLog(await sha256([DOMAIN_ID, body]), 0, [record]);
}

// ---- profiles -----------------------------------------------------------------------------
// A profile is a post in its persona's own tree under PROFILES, its body the nick and picture:
// [n u8][nick, UTF-8][picture, a JPEG or nothing]. Any of the persona's devices may post one,
// and the newest counts (`newestPosts`).

// Whose profile trees this node takes: its own persona's, a linked peer's or a contact's, one
// an app or the keeper asked for, and one it holds already, taken for one of those. A peer can
// offer any tree under PROFILES, so this stops it filling the node with personas it minted.
const asked = new Set();  // persona ids, in hex, an app or the keeper asked for
// And those this node asked a peer about (`askPeer`), in hex: a linked peer says whose device
// it is, and only the list that comes with that persona's profile can show it.
const heard = new Set();

async function takesProfile(author) {
  const mine = self?.id ?? idOf(myKey.subarray(0, ED)), h = toHex(author);
  const known = [...context.linked, ...context.contacts].map((k) => idOf(fromHex(k)));
  return asked.has(h) || heard.has(h) ||
    [mine, ...known].some((id) => id && equal(id, author)) ||
    (await store.authors(PROFILES)).some((id) => equal(id, author));
}

/** Take `ids` as asked for, and the first time one not held is, sync the linked peers. */
async function askProfiles(ids) {
  const fresh = ids.filter((h) => !asked.has(h));
  for (const h of fresh) asked.add(h);
  for (const h of fresh) {
    if (!(await profileOf(fromHex(h)))) return await syncProfiles(context.linked.map(fromHex));
  }
}

const store = Threadstore.open({
  send: sendAs(PERSONA, "threadstore"),
  // Who signs is what the logs here say; a persona not held is asked of the peer that sent it.
  names: {
    async self() {
      const me = signer();
      if (!me) throw new Error("this node does not hold a key its persona has now");
      return me;
    },
    /** With which of the posts are lists of devices, which the view names so. */
    async compared(found) {
      const all = await store.posts(self.id, PROFILES);
      const lists = new Set(all.filter((p) => p.kind === DEVICES).map((p) => toHex(p.id)));
      const posts = found.posts.map((p) => ({ ...p, list: lists.has(p.id) }));
      noteLatest({ app: PERSONA, ...found, posts });
    },
    async keyOf(id, ref, from) {
      if (!keyOf(id, ref)) await askPeer(from, id);
      return keyOf(id, ref);
    },
    async admit(id, ref) { return admit(id, ref); },
    async after(id, a, b) { return after(id, a, b); },
    async listed(trees) {
      return trees.filter((t) => t.ref < DEVICE || keyOf(t.author, t.ref));
    },
  },
  accepts: takesProfile,
  keeps: () => true,
  // A peer not known may have got Persona after it was linked: its log comes first.
  onPush: async (peer, ctx) => {
    if (!equal(ctx, PROFILES)) return false;
    if (!idOf(peer)) await askPeer(peer, ZERO32);
    return await syncProfiles([peer]);
  },
});
const blobs = Blobs.open({ send: sendAs(PERSONA, "blobs") });

/** A profile's body read, `{ nick, picture }`, or null for one out of bounds. */
function readProfile(body) {
  if (!body?.length || body.length < 1 + body[0]) return null;
  const nick = utf8Decode(body.subarray(1, 1 + body[0])), picture = body.subarray(1 + body[0]);
  const jpeg = !picture.length || (picture[0] === 0xff && picture[1] === 0xd8 && picture[2] === 0xff);
  return [...nick].length <= MAX_NICK && picture.length <= MAX_PICTURE && jpeg ? { nick, picture } : null;
}

/** Persona `id`'s posts that count, by kind: [its profile, its list of devices], each or null.
 *  Each is the last posted, but for those of a key whose place another took that posted one
 *  too, so a rotation outranks whatever the old key signs. A list is the main key's alone. */
async function newestPosts(id) {
  const all = await store.posts(id, PROFILES);            // the oldest first
  const last = (posts) => posts
    .filter((p) => !posts.some((q) => after(id, q.ref, p.ref))).at(-1) ?? null;
  const lists = all.filter((p) => p.kind === DEVICES && p.ref < DEVICE);
  return [last(all.filter((p) => p.kind === PROFILE)), last(lists)];
}

/** A persona's profile, `{ nick, picture, ref, at }`, or null while none is held. */
async function profileOf(id) {
  const [p] = await newestPosts(id);
  const read = p && readProfile(await blobs.get(PROFILES, p.bodyHash));
  return read && { ...read, ref: p.ref, at: Math.floor(p.time / 1000), hash: p.bodyHash };
}

/** Post `body` as this node's persona's profile or list of devices, by `kind`, in the thread
 *  of those or a new one, and tell whoever is linked. */
async function publish(kind, body) {
  const me = await store.names.self();
  await blobs.keep(PROFILES, await sha256([body]), body, true);
  const thread = (await store.posts(me.id, PROFILES))[0]?.thread ?? null;
  const { posts } = await store.publish(PROFILES, [{ thread, kind, body }]);
  await store.push(context.linked.map(fromHex), PROFILES, [posts[0].thread]);
}

/** Sign this node's persona's profile, after taking what the linked peers hold of it. */
async function signProfile(nick, picture) {
  const n = utf8Encode(String(nick ?? "").trim()), body = concat([u8(n.length), n, picture]);
  if (n.length > 255 || !readProfile(body)) throw new Error(`a nick is at most ${MAX_NICK} characters, and a picture a JPEG of at most ${MAX_PICTURE >> 10} KB`);
  await syncProfiles(context.linked.map(fromHex));
  await publish(PROFILE, body);
}

/** Take what `peers` hold of the profiles and the lists of devices that is new here, and the
 *  newest bodies missing; and once more where a list was new, as the devices it names may have
 *  posted too. Answers whether anything came. */
async function syncProfiles(peers) {
  let came = false;
  do {
    const { changed } = await store.sync(peers, PROFILES, "all"), missing = [];
    for (const id of await store.authors(PROFILES)) {
      for (const p of await newestPosts(id)) {
        if (p && !(await blobs.get(PROFILES, p.bodyHash))) missing.push(p.bodyHash);
      }
    }
    const got = await blobs.fetch(peers, PROFILES, missing, { pinned: true });
    came ||= changed.length + got.size > 0;
  } while (await relist());
  if (came) await republish();
  return came;
}

/** Once this node's key has taken the place of an earlier one, the profile and the list of
 *  devices that one posted last are posted again under it, so that they count, and the peers
 *  hear of the move. */
async function republish() {
  const me = signer();
  if (!me || me.held) return;
  for (const [kind, p] of (await newestPosts(me.id)).entries()) {
    const body = p && after(me.id, me.ref, p.ref) && (await blobs.get(PROFILES, p.bodyHash));
    if (body) await publish(kind, body);
  }
}

/** The nick of the persona whose current key is `peer`, in hex, or null. */
async function nickOf(peer) {
  const who = idOf(fromHex(peer));
  return (who && (await profileOf(who))?.nick) || null;
}

/** Each named persona's current keys → its nick, for the `names` service, while no other
 *  persona names the key too. */
async function names() {
  const out = {};
  for (const id of await store.authors(PROFILES)) {
    const nick = (await profileOf(id))?.nick;
    for (const { key } of nick ? keys(id) : []) {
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
// The main device keeps the list of the others, a post of kind DEVICES under PROFILES, its body
// `toJson` of [{ name, requests, retired }], `requests` one for each key the device has had, in
// order, and none of them current where it is `retired`. A request is the key's own word that
// it is to be a device of the persona, so nobody lists a key whose holder did not ask:
// [persona id 32][node key 1984], and the key's signature of those. The hash of the two names
// the key: to the user, who carries the start of it to the main device, and in a root, so
// that no two keys ever go by one ref.

const requestBody = () => concat([self.id, myKey]);
async function requestNames(body) {
  const hash = await sha256([DOMAIN_DEVICE, body]);
  return { ref: DEVICE + (readU32(hash, 0) & 0x3fffffff), code: toHex(hash.subarray(0, 8)) };
}

/** The answer to a peer's `join`: this node's request, where it is to be a device of `id`. */
async function answerJoin(id) {
  if (self?.epoch !== ASKS || !(id instanceof Uint8Array) || !equal(id, self.id)) return EMPTY;
  const body = requestBody();
  return concat([body, await host.call("identity/sign-hybrid", [DOMAIN_DEVICE, body])]);
}

/** A request to be a device of `id` read, { bytes, key, ref, code }, or null for one that is
 *  to another persona or that its key did not sign. */
async function readRequest(raw, id) {
  if (!(raw instanceof Uint8Array) || raw.length !== 32 + KEY + SIG) return null;
  const bytes = raw.slice(), body = bytes.subarray(0, 32 + KEY), key = body.subarray(32);
  if (!equal(body.subarray(0, 32), id)) return null;
  if (!(await signedBy(key, bytes.subarray(32 + KEY), DOMAIN_DEVICE, body))) return null;
  return { bytes, key, ...(await requestNames(body)) };
}

const deviceName = (name) =>
  [...String(name ?? "").trim()].slice(0, MAX_NICK).join("") || "device";

/** The list of `id`'s devices in `body`, or an empty one where any of it does not check. */
async function readDevices(id, body) {
  const out = [];
  try {
    const list = fromJson(body);
    if (list.flatMap((d) => d.requests).length > MAX_DEVICE_KEYS) return [];
    for (const { name, requests, retired } of list) {
      const of = [];
      for (const raw of requests) of.push(await readRequest(raw, id));
      if (!of.length || of.includes(null)) return [];
      out.push({ name: deviceName(name), keys: of, retired: retired === true });
    }
  } catch { return []; }
  return out;
}

/** Read each persona's newest list of devices that is not the one known here; one whose body
 *  is still to come leaves that. Answers whether any was new. */
async function relist() {
  let moved = false;
  for (const id of await store.authors(PROFILES)) {
    const h = toHex(id), [, p] = await newestPosts(id), hash = p && toHex(p.bodyHash);
    if ((devices.get(h)?.hash ?? null) === hash) continue;
    const body = p && (await blobs.get(PROFILES, p.bodyHash));
    if (p && !body) continue;
    devices.set(h, { hash, list: p ? await readDevices(id, body) : [] });
    moved = true;
  }
  if (moved) {
    reindex();
    version = (version + 1) >>> 0;
  }
  return moved;
}

/** Sign the list of this persona's devices as `change` leaves it, after taking what the linked
 *  peers hold of it, and tell them. */
async function changeDevices(change) {
  await syncProfiles(context.linked.map(fromHex));
  const me = await store.names.self();
  if (me.ref >= DEVICE) throw new Error("only your main device changes the list");
  const list = devicesOf(me.id).map((d) => ({ ...d, keys: [...d.keys] }));
  change(list);
  const of = list.map((d) =>
    ({ name: d.name, requests: d.keys.map((k) => k.bytes), retired: d.retired }));
  await publish(DEVICES, toJson(of));
  await relist();
}

/** The device in `list` whose newest key is `ref`. */
function deviceIn(list, ref) {
  const d = list.find(({ keys: of }) => of.at(-1).ref === ref);
  if (!d) throw new Error("that device is not on the list any more");
  return d;
}

/** List the linked peer that asks with `code`: as a new device called `name`, or as the next
 *  key of the one whose newest key is `place`, which is then retired no more. */
async function addDevice(code, name, place) {
  const { id } = await store.names.self();
  const asks = await Promise.all(context.linked.map(async (p) => {
    const got = await sendJoin(fromHex(p), id, true).catch(() => null);
    return got?.[0] === 1 ? await readRequest(got.subarray(1), id) : null;
  }));
  const wanted = String(code ?? "").toLowerCase().replace(/\s/g, "");
  const request = asks.find((r) => r?.code === wanted);
  if (!request) throw new Error("no peer linked now shows that code");
  await changeDevices((list) => {
    const full = list.flatMap((d) => d.keys).length >= MAX_DEVICE_KEYS;
    if (full) throw new Error("the list is full");
    const taken = named.has(toHex(request.key.subarray(0, ED)));
    if (taken) throw new Error("it has a persona already");
    if (place === null) {
      list.push({ name: deviceName(name), keys: [request] });
    } else {
      const d = deviceIn(list, place);
      d.keys.push(request);
      d.retired = false;
    }
  });
}

/** Retire the device whose newest key is `ref`: it adds nothing more, for everyone who has
 *  the new list, and what it wrote stays. A key that later takes its place, as for one that
 *  was stolen, starts over with its posts, and its user leaves out what the thief wrote. What
 *  an attacker did to the list is undone as their other posts are, by leaving it out when the
 *  persona moves to its next key. */
async function retireDevice(ref) {
  await changeDevices((list) => {
    deviceIn(list, ref).retired = true;
  });
}

// ---- peers --------------------------------------------------------------------------------

// What persona peers say to each other, beside threadstore's and blobstore's frames
// (`peerJson`, base.js), records as their bytes:
//   { ask: { id, from } }                → { id, from, records }, or {} for a log not held
//   { push: { id, from, records } }        one-way: records a log has gained
//   { join: id }                         → the asked node's request to be a device of persona
//                                          `id`, or nothing

/** Whether `m` names part of a log: its `id`, 32 bytes, and the index `from`. A record
 *  that is not one is refused as it is taken (`parseRecord`). */
const ofLog = (m) =>
  m?.id instanceof Uint8Array && m.id.length === 32 && Number.isInteger(m.from);
const sendAsk = sendAs(PERSONA, "ask"), sendPush = sendAs(PERSONA, "push");
const sendJoin = sendAs(PERSONA, "join");
/** Ask `peer` for the log `id` (zero: its own) from `from`: its answer, or null for none. */
async function ask(peer, id, from) {
  const got = await sendAsk(peer, { id, from }, true).catch(() => null);
  return got && got[0] === 1 ? peerJson(got.subarray(1)) : null;
}

/** Ask `peer` about `id` (zero: about itself), and take what it answers. Answers whether it
 *  knows that persona. */
async function askPeer(peer, id) {
  const log = equal(id, ZERO32) ? null : logs.get(toHex(id));
  const a = await ask(peer, id, log ? log.records.length : 0);
  if (!ofLog(a) || (!equal(id, ZERO32) && !equal(a.id, id))) return false;
  heard.add(toHex(a.id));
  await takeLog(a.id, a.from, a.records).catch(() => {});
  return true;
}

/** Learn from `peer` of persona `id`, or with none of the peer's own: its log, and where that
 *  does not name the key `ref`, or the peer's, its devices, whose list is with the profiles. */
async function learn(peer, id, ref) {
  if (!(await askPeer(peer, id ?? ZERO32))) return;
  if (!(id ? keyOf(id, ref) : idOf(peer))) await syncProfiles([peer]);
}

/** The answer to a peer's ask. */
async function answerAsk(id, from) {
  if (equal(id, ZERO32)) {
    const mine = idOf(myKey.subarray(0, ED));
    if (!mine) return {};
    id = mine;
    from = 0;
  }
  const log = logs.get(toHex(id));
  if (!log) return {};
  const records = log.records.slice(from, lastOf(log) + 1).map((r) => r.bytes);
  return { id: log.id, from, records };
}

/** A peer's push: records a log held here has gained. Only a log held here moves on, so a
 *  peer cannot push logs of personas it minted. A rotation past what is held: the records
 *  between are asked of the sender. Answers whether the log moved. */
async function pushed(peer, m) {
  const log = ofLog(m) && logs.get(toHex(m.id)), was = version;
  if (!log) return false;
  if (m.from > log.records.length) await askPeer(peer, m.id);
  else await takeLog(m.id, m.from, m.records);
  return version !== was;
}

// Every entrypoint defers (seedkernel §12.2, `__deferred`): one that asks a peer holds no
// queue while it waits, so the peer's own ask of this node gets in.
guest.defer = true;

/** A peer's frame: a log's (ask, push), a main device's `join`, or blobstore's or threadstore's
 *  for the profiles. A request is answered with its reply, bytes; a log or profiles a push
 *  brought render `{ type: "changed" }` for the view. */
guest.peer = async (peer, frame) => {
  await load();
  const m = peerJson(frame);
  if (ofLog(m?.ask)) return toJson(await answerAsk(m.ask.id, m.ask.from));
  if (m?.join) return await answerJoin(m.join);
  if (m?.push) return (await pushed(peer, m.push).catch(() => false)) ? { type: "changed" } : null;
  if (m?.blobs) return await blobs.onFrame(peer, m.blobs);
  const r = m?.threadstore && (await store.onFrame(peer, m.threadstore));
  if (r instanceof Uint8Array) return r;
  return r ? { type: "changed" } : null;
};

// ---- this node's own persona ----------------------------------------------------------------

/** Where this node stands as the persona the shell said it is, signing what is its to sign:
 *  record 0 at epoch 0, or the rotation to its key at a later epoch, once it holds the log
 *  up to there. The log comes from each peer as it links (`ctx`), and pushed. One that is to
 *  be a device signs no record: it is `asking`, by its `code`, until a list names its key. */
async function standing() {
  if (!self) return { state: "own" };
  const h = toHex(self.id);
  const log = logs.get(h), have = log ? log.records.length : 0;
  const out = self.epoch === ASKS ? { id: h, device: true } : { id: h, epoch: self.epoch };
  if (log && log.frozen !== null) return { ...out, state: "frozen", at: log.frozen };
  if (closed(log)) return { ...out, state: "closed" };
  if (self.epoch === ASKS) {
    const mine = keys(self.id).find((k) => equal(k.key, myKey));
    const state = !mine ? "asking" : mine.current ? "current" : "rotated";
    return { ...out, state, code: (await requestNames(requestBody())).code };
  }
  // The recovery key signed the record in the note; this node's key signs it too.
  const body = self.record.subarray(0, Math.max(0, self.record.length - SIG));
  if (have > self.epoch) {
    // Another record at this epoch, which the recovery key signed too: the user says whether
    // it leaked, and closes the persona if so.
    const why = "another step, signed with your phrase, holds this one: if you did not make " +
      "it, your phrase has leaked, so close the persona";
    if (!equal(log.records[self.epoch].body, body)) return { ...out, state: "refused", why };
    return { ...out, state: have === self.epoch + 1 ? "current" : "rotated" };
  }
  if (have < self.epoch) return { ...out, state: "waiting", why: "the log up to the epoch before is not here yet" };
  // This node's key may belong to no other persona.
  const naming = named.get(toHex(myKey.subarray(0, ED)));
  if (naming && [...naming].some((x) => x !== h)) return { ...out, state: "refused", why: "another persona names this node's key" };
  const sig = await host.call("identity/sign-hybrid", [DOMAIN_RECORD, body]);
  const record = concat([self.record, sig]);
  const signed = await takeLog(self.id, self.epoch, [record]);
  // Not taken, it may be that a call beside this one signed the same record first.
  const held = logs.get(h)?.records[self.epoch];
  if (!held || !equal(held.body, body)) return { ...out, state: "refused", why: "the record did not check" };
  if (signed) await tell(self.id, self.epoch, record);
  await republish();
  return { ...out, state: "current", signed };
}

/** Push record `n` of persona `id` to whoever is linked, so they need not wait to see a newer
 *  epoch somewhere. */
async function tell(id, n, record) {
  const push = { id, from: n, records: [record] };
  await Promise.all(context.linked.map((p) => sendPush(fromHex(p), push).catch(() => {})));
}

/** Close the persona by `record`, which names no key and which its recovery key signed: no
 *  key of it counts after it, anywhere it reaches. */
async function close(record) {
  const r = parseRecord(record);
  if (!r?.id || !zero(r.key) || !(await takeLog(r.id, r.n, [record]))) {
    throw new Error("its newest step is not here: link to a peer that holds it, and look again");
  }
  await tell(r.id, r.n, record);
}

// ---- who keeps this node's persona --------------------------------------------------------
//
// Every linked peer is asked for the last record of this node's persona's log (ask), and what
// it holds of the profiles (threadstore's LIST); each answer is kept with its time, so a
// peer offline still shows, as of when it last answered. A peer holding the log
// to its newest record can hand it back to this persona on a new device. A receipt goes once
// it is older than RECEIPT_AGE, so a peer gone for good stops counting.
//
//   hold.<peer key>   { at, log: "current" | "older" | null, profile: bool }

const RECEIPT_AGE = 30 * 24 * 3600;

/** What `peer` holds of this node's persona, `mine` with its log and its newest profile
 *  post: null when it does not answer. */
async function heldBy(peer, mine, log, post) {
  const last = lastOf(log);
  const [a, rows] = await Promise.all([
    ask(fromHex(peer), mine, last),
    post ? store.list(fromHex(peer), PROFILES).catch(() => []) : [],
  ]);
  if (!a) return null;
  let held = null;
  if (ofLog(a) && equal(a.id, mine) && a.from === last) {
    const rec = parseRecord(a.records?.[0]);
    held = rec && equal(rec.body, log.records[last].body) ? "current" : rec ? null : "older";
  }
  const profile = rows.some((l) => equal(l.author, mine) && l.ref === post.ref && l.thread &&
    equal(l.thread, post.thread) && l.end > post.index);
  return { log: held, profile };
}

/** Who keeps this node's persona: `{ records, holders: [{ peer, nick, live, at, log, profile }] }`. */
async function copies() {
  const mine = idOf(myKey.subarray(0, ED));
  if (!mine) return { records: 0, holders: [] };
  const log = logs.get(toHex(mine)), [post] = await newestPosts(mine), live = new Set();
  const now = Math.floor(Date.now() / 1000);
  await Promise.all(context.linked.map(async (p) => {
    const got = await heldBy(p, mine, log, post);
    if (!got) return;
    await fs.put("hold." + p, toJson({ at: now, ...got }));
    live.add(p);
  }));
  const holders = [];
  for (const k of await fs.list("hold.")) {
    const peer = k.slice(5), got = fromJson(await fs.get(k));
    if (now - got.at > RECEIPT_AGE) { await fs.delete(k); continue; }
    if (!got.log && !got.profile) continue;
    holders.push({ peer, nick: await nickOf(peer), live: live.has(peer), ...got });
  }
  return { records: lastOf(log) + 1, holders };
}

// ---- a restored persona's latest posts ------------------------------------------------------
//
// A node restored from the phrase, or in the place of a device's earlier key, has only what
// the peers it meets hold, and any of them may be behind. So no app signs (`heldBack`) until
// the user, shown the newest posts found and who has the same, says they are the latest. Those
// a thief signed with the key before are left out then (`leftOut`), and only then. Where a
// peer has another version, the user may choose it (`use`): the browser restarts, and as each
// app meets that peer, its copy replaces the one here. They confirm nothing until all of it
// came.

function noteLatest({ app, context, peer, theirs, other, ...found }) {
  const key = `${app}.${context}`, peers = latest.get(key)?.peers;
  latest.set(key, { app, ...found, peers: { ...peers, [peer]: { theirs, other } } });
}

/** What was found, newest first, each peer with its nick. */
async function latestFound() {
  const out = [];
  for (const { peers, ...found } of latest.values()) {
    const having = [];
    for (const [peer, has] of Object.entries(peers)) {
      having.push({ peer, nick: await nickOf(peer), ...has });
    }
    out.push({ ...found, peers: having });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** The peer whose version the user chose, while some of it is still to come, or null. */
async function waitingFor() {
  const came = (key) => latest.get(key)?.peers[use.peer]?.other === false;
  return use && !use.of.every(came) ? { peer: use.peer, nick: await nickOf(use.peer) } : null;
}

/** The boot note with `peer`'s version chosen, or with null the one that is here. */
function noteFor(peer) {
  const of = [...latest.keys()].filter((key) => latest.get(key).peers[peer]?.other);
  return concat([bootNote.subarray(0, self.end), peer ? toJson({ peer, of }) : EMPTY]);
}

/** The user says so, but for the posts `out`: the apps may write, and a new key starts over
 *  in each as it next syncs. */
async function confirmLatest(out = []) {
  await fs.put("leftout", toJson(out));
  leftOut = out;
  confirmed = true;
  use = null;
  const peers = context.linked.map(fromHex);
  await syncProfiles(peers);
  await republish();
  await store.push(peers, PROFILES, []);          // a profile left out is gone there too
}

/** A device as the view draws it, named by its newest key. */
const deviceJson = ({ name, keys: of, retired }) =>
  ({ name, retired, ref: of.at(-1).ref, key: toHex(of.at(-1).key.subarray(0, ED)) });

async function status() {
  const now = await standing(), me = signer();      // as it stands once its record is signed
  return {
    ...now, self: me ? toHex(me.id) : null,
    profile: me ? profileJson(await profileOf(me.id)) : null,
    devices: me ? devicesOf(me.id).map(deviceJson) : [],
    latest: me?.held ? await latestFound() : null,
    waiting: await waitingFor(), chose: bootNote.slice(self?.end ?? 0),
  };
}

/** The view's calls: `status`; `confirm`, a restored persona's latest but for the posts
 *  `leftOut`; `use`, which answers the note to restart with for `peer`'s version of them;
 *  `find`, which asks linked peers for a persona's log and answers its newest epoch, and
 *  whether that closed it; `close`, which takes the `record` that closes a persona, and tells
 *  the peers; `profile`, which signs this node's persona's profile: `nick`, and `picture`, a
 *  small JPEG's bytes, or none; and on the main device `add`, which lists the device that
 *  shows `code`, as a new one called `name` or in the `place` of one, and `retire`, which
 *  retires the one `ref` names. And a keeper's (node/keeper.mjs): `keep`, which asks linked
 *  peers for the newer records of every persona in `ids`, and what is new of the profiles, so
 *  this node holds them to serve to whoever recovers one on a new device. */
async function view(ask) {
  if (ask.op === "status") return await status();
  if (ask.op === "copies") return await copies();
  if (ask.op === "use") return { note: noteFor(ask.peer) };
  if (ask.op === "confirm") {
    await confirmLatest(ask.leftOut);
    return await status();
  }
  if (ask.op === "profile") {
    await signProfile(ask.nick, ask.picture instanceof Uint8Array ? ask.picture : EMPTY);
    return await status();
  }
  if (ask.op === "add") {
    await addDevice(ask.code, ask.name, ask.place ?? null);
    return await status();
  }
  if (ask.op === "retire") {
    await retireDevice(ask.ref);
    return await status();
  }
  if (ask.op === "close") {
    await close(ask.record);
    return await status();
  }
  if (ask.op === "keep") {
    const ids = [...new Set(Array.isArray(ask.ids) ? ask.ids.filter((h) => /^[0-9a-f]{64}$/.test(h)) : [])];
    for (const h of ids) asked.add(h);
    await Promise.all(ids.flatMap((h) => context.linked.map((p) => askPeer(fromHex(p), fromHex(h)))));
    await syncProfiles(context.linked.map(fromHex));
    let held = 0;
    for (const h of ids) if (logs.get(h)?.records.length) held++;
    return { personas: logs.size, held, asked: ids.length, profiles: (await store.authors(PROFILES)).length };
  }
  if (ask.op === "find" && /^[0-9a-f]{64}$/.test(ask.id)) {
    const id = fromHex(ask.id);
    await Promise.all(context.linked.map((p) => askPeer(fromHex(p), id)));
    const log = logs.get(ask.id), epoch = log?.records.length ? lastOf(log) : null;
    return { id: ask.id, epoch, closed: closed(log) };
  }
  throw new Error("persona: no such call");
}

/** Each peer newly linked, once while it stays linked, is asked for its own log, for this
 *  node's persona's, to catch up to its epoch or learn it moved on, and for the profiles. */
guest.context = async (ctx, met) => {
  await load();
  // Each peer's own log too, so the profile it offers is taken as a linked peer's.
  await Promise.all(met.map((p) => askPeer(p, ZERO32)));
  if (self) {
    await Promise.all(met.map((p) => askPeer(p, self.id)));
    await standing();
  }
  await syncProfiles(met);
};

guest.names = async () => {
  await load();
  return toJson(await names());
};

guest.boot = async (note) => {
  await load();
  if (note.length === 0) {
    await ownPersona();
    return { type: "status", ...(await status()) };
  }
  const end = note.length < 41 ? Infinity : 41 + readU32(note, 37);
  if (note.length < end) return EMPTY;
  bootNote = note.slice();
  const said = await fs.get("leftout");
  confirmed = !!said;
  if (said) leftOut = fromJson(said);
  else use = note.length > end ? fromJson(note.slice(end)) : null;
  self = { id: note.slice(0, 32), epoch: readU32(note, 32), record: note.slice(41, end), end };
  const now = await standing();
  return { type: "status", ...(await status()), ...now };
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
  if (ask.op === "compared") {
    noteLatest(ask);
    return toJson(true);
  }
  if (ask.op === "admit") return toJson(admit(id, ask.ref));
  if (ask.op === "after") return toJson(after(id, ask.a, ask.b));
  if (ask.op === "devices") {
    const refs = ({ list }) => list.flatMap((d) => d.keys.map((k) => k.ref));
    return toJson(Object.fromEntries([...devices].map(([h, of]) => [h, refs(of)])));
  }
  if (ask.op === "idOf") { const found = idOf(peer); return toJson(found ? toHex(found) : null); }
  if (ask.op === "version") return toJson(version);
  if (ask.op === "fetch") {
    await learn(peer, id, ask.ref ?? null);
    const who = id ?? idOf(peer);
    return toJson(who ? keyOf(who, null) : null);
  }
  if (ask.op === "keys") return toJson(keys(id));
  if (ask.op === "profiles") {
    const ids = [...new Set((Array.isArray(ask.ids) ? ask.ids.slice(0, 1024) : [])
      .filter((h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h)))];
    await askProfiles(ids);
    const out = {};
    for (const h of ids) {
      const p = await profileOf(fromHex(h));
      if (p) out[h] = profileJson(p);
    }
    return toJson(out);
  }
  throw new Error("persona: no such call");
}
