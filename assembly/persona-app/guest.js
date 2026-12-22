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
/** A `ref`, 16 hex digits, names one of a persona's keys: a main key by its epoch, and a
 *  device's by the hash of its request, with the top bit set, so the first is 8 or more. */
const refOf = (epoch) => epoch.toString(16).padStart(16, "0");
const isDevice = (ref) => ref >= "8";
/** The epoch in the boot note of a node that is to be one of the persona's devices. */
const ASKS = 0xffffffff;
/** The most keys a persona's devices have had, in all. The main key may take the place of each. */
const MAX_DEVICE_KEYS = 64;
/** A nick's most characters, and a picture's most bytes: a small JPEG, as the view makes it. */
const MAX_NICK = 32, MAX_PICTURE = 16 * 1024;

// ---- what this node knows -------------------------------------------------------------------
//   log.<persona id>   the log: its records end to end, each [length u32][record]
//   kept               what the user confirmed under this node's key, in JSON: `said`, below
//   twice              [epoch u32]: a move this node made that another device made too
// and threadstore's (t., tl., d.) and blobstore's (x., xc., xu.) for the profiles.

// persona id hex -> { id, records: [record], last: the hash of the last, once asked for }
const logs = new Map();
// The devices each persona lists: persona id hex -> { hash, list: [{ name, keys }] },
// `keys` as `readRequest` has them, the newest last, and `hash` of the body that says so.
const devices = new Map();
let named = new Map();        // peer key hex -> Set of persona id hex naming it, now or before
// Moves whenever a record is learned. It starts anywhere, so that an app holding the count
// from before this one restarted does not meet it again.
let version = Math.floor(Math.random() * 0x100000000);
// { id, epoch, record } as the shell said: the record as the recovery key signed it.
let self = null;
let step = null;              // the record this node signed, as it did
let twice = null;             // the epoch of a move another device made too
// What the user answered, or null: { by, lost, kept }, `by` this node's key, `lost` the
// context's as they did, and `kept` by "<app>.<context>.<ref>", the key's that starts over:
// { ids, trees }, the posts they kept and the trees they were shown.
let said = null;
let bootNote = EMPTY;
// What waits for the user's answer in each app, as threadstore/restore.js asks it.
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
  if (!of || (r.n > 0 && zero(recovery))) return false;   // one with no phrase never moves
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
      if (records.length) logs.set(h, { id: fromHex(h), records, last: null });
    }
    const kept = await fs.get("kept"), again = await fs.get("twice");
    if (kept) said = fromJson(kept);
    if (said?.by !== toHex(myKey.subarray(0, ED))) said = null;
    if (again) twice = readU32(again, 0);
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

/** Whether a log ends in two records for one step. The phrase gives one body for each, so the
 *  recovery key leaked. */
const forked = (log) => log?.records.length > 1 && log.records.at(-1).n === log.records.at(-2).n;
/** Whether a log ends in the record that closes its persona: one naming no key. */
const closed = (log) => !!log?.records.length && zero(log.records.at(-1).key);
/** Whether a log's persona counts for nothing any more. Nothing follows either end. */
const ended = (log) => forked(log) || closed(log);
/** The hash that names a log's last record, signatures and all. */
const lastHash = async (log) => (log.last ??= await sha256([log.records.at(-1).bytes]));

/** Take records of persona `id`, in order, and tell the linked peers what is new, as they may
 *  hold the log and not hear of it otherwise. Answers whether any was. Records are taken one
 *  answer at a time, since several peers may answer at once. */
let taking = Promise.resolve();
async function takeLog(id, raw) {
  const got = await (taking = taking.catch(() => {}).then(() => takeLogNow(id, raw)));
  const push = { id, records: got.filter((r) => r.n > 0).map((r) => r.bytes) };
  if (push.records.length) {
    await Promise.all(context.linked.map((p) => sendPush(fromHex(p), push).catch(() => {})));
  }
  return got.length > 0;
}
/** Each new record must follow the last, or differ from the one held for its step: that is a
 *  fork, and the log then ends with the two. Answers the records to tell others of. */
async function takeLogNow(id, raw) {
  const h = toHex(id), log = logs.get(h) ?? { id: id.slice(), records: [] }, got = [];
  for (const bytes of raw) {
    const r = parseRecord(bytes), held = r && log.records[r.n];
    if (!r) break;
    // Signing is randomized, so a record signed again differs in its signatures alone: records
    // compare by what they say, and the one held stands.
    const same = !!held && equal(held.body, r.body);
    if (same && equal(held.bytes, r.bytes)) continue;
    if (!same && (ended(log) || r.n > log.records.length || r.n >= MAX_RECORDS)) break;
    if (!(await recordValid(r, id, log.records[0]))) break;
    if (madeTwice(id, r)) await fs.put("twice", u32(twice = r.n));
    if (same) continue;
    log.records.splice(r.n + 1, Infinity, r);
    got.push(r);
  }
  if (!got.length) return got;
  log.last = null;
  logs.set(h, log);
  await fs.put("log." + h, encodeLog(log.records));
  reindex();
  version = (version + 1) >>> 0;
  return forked(log) ? log.records.slice(-2) : got;
}
/** Whether `r` is the move this node booted to make, signed by its key on another device. A
 *  node that lost what it kept may have signed it itself. */
const madeTwice = (id, r) => bootNote[36] === NEXT && !context.lost && r.n === self.epoch &&
  equal(id, self.id) && equal(r.body, stepBody()) && !(step && equal(step, r.bytes));

// ---- the names --------------------------------------------------------------------------

const devicesOf = (id) => devices.get(toHex(id))?.list ?? [];

/** The epoch at which `key` was persona `id`'s main one, or -1 where it never was. */
const epochOf = (id, key) =>
  logs.get(toHex(id))?.records.findIndex((r) => equal(r.key, key)) ?? -1;

/** Every key persona `id` has had, { ref, key, current }: the main ones by epoch, then each
 *  device's in order. The last of each is current, but none once the persona's log has ended.
 *  A device whose last key is the main one's is retired, and no older main key is current there.
 *  Neither record of a fork names a key. */
function keys(id) {
  const log = logs.get(toHex(id));
  if (!log?.records.length) return [];
  const main = log.records.slice(0, forked(log) ? -2 : undefined).filter((r) => !zero(r.key))
    .map((r) => ({ ref: refOf(r.n), key: r.key }));
  const past = (key) => main.slice(0, -1).some((m) => equal(m.key, key));
  return [{ keys: main }, ...devicesOf(id)].flatMap(({ keys: of }) => of.map(({ ref, key }, i) =>
    ({ ref, key, current: !ended(log) && i === of.length - 1 && !past(key) })));
}

/** The key of `id`'s that `ref` names (null: its current main one), with its ref, or null. */
function keyOf(id, ref) {
  const is = (k) => (ref === null ? k.current && !isDevice(k.ref) : k.ref === ref);
  const k = keys(id).find(is);
  return k ? { ref: k.ref, key: k.key } : null;
}

/** Whether `id` may sign something new with the key `ref` names, or null where that is not
 *  known here: no log of it is held, or no list with that key. */
function admit(id, ref) {
  const log = logs.get(toHex(id));
  if (!log?.records.length || (isDevice(ref) && !keyOf(id, ref))) return null;
  return keys(id).some((k) => k.current && k.ref === ref);
}

/** The place of `id`'s key `ref`, { of, at, main }: the main keys are one device's, `at` their
 *  epochs, and each device's keys take the place of those before them on the list. `main` is the
 *  main key, by its ref, that has held the place since, or null. Null for a device's key that is
 *  not on the list. */
function placeOf(id, ref) {
  if (!isDevice(ref)) return { of: "main", at: ref, main: ref };
  const list = devicesOf(id), of = list.findIndex((d) => d.keys.some((k) => k.ref === ref));
  if (of < 0) return null;
  const all = list[of].keys, at = all.findIndex((k) => k.ref === ref);
  const epoch = Math.max(...all.slice(at).map((k) => epochOf(id, k.key)));
  return { of, at, main: epoch < 0 ? null : refOf(epoch) };
}

/** Of `id`'s keys `refs`, those that are its still and whose place no other of them took: a
 *  later key of the same device did, and of a device the main key had, a later main key. */
function standing(id, refs) {
  const places = refs.map((ref) => placeOf(id, ref));
  const took = (a, b) => (a.of === b.of && a.at > b.at) ||
    (a.of === "main" && b.main !== null && a.at > b.main);
  return refs.filter((ref, i) => places[i] && !places.some((p) => p && took(p, places[i])));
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

/** What this node signs as, for this app and the others, or null where its key is no
 *  persona's current one. */
function signer() {
  const id = idOf(myKey.subarray(0, ED)), k = id && keys(id).find((x) => equal(x.key, myKey));
  return k ? { id, ref: k.ref, key: myKey } : null;
}

const HELD = "confirm your latest posts in the Persona app first";
/** What this node answers for, as threadstore/restore.js has it, or null. It may sign nothing
 *  while `held`: its key was restored, or took the place of an earlier one, or the browser lost
 *  posts signed with it; and the user has not said since that what is here is their latest. */
function mine() {
  const me = signer();
  if (!me) return null;
  const { id } = me, all = keys(id);
  const restored = isDevice(me.ref) ? placeOf(id, me.ref).at > 0 : bootNote[36] > NEW;
  const held = (restored && !said) || context.lost !== (said?.lost ?? 0);
  const places = all.filter((k) => k.current && equal(k.key, myKey)).map(({ ref }) =>
    ({ ref, after: all.map((k) => k.ref).filter((r) => !standing(id, [ref, r]).includes(r)) }));
  return { id, held, why: HELD, places };
}
const keptAt = (key) => said?.kept[key] ?? null;
/** What waits for the user's answer in `app`, but for what they answered as it was said: a tree
 *  they were shown, or while no longer held, any of this key's own. */
function noteFound(app, questions) {
  const held = mine()?.held, due = questions.filter(({ context, place, tree }) => held ||
    (tree !== place && !keptAt(`${app}.${context}.${place}`)?.trees.includes(tree)));
  if (due.length) latest.set(app, due);
  else latest.delete(app);
}

/** This node's own persona when it was booted from no phrase: record 0 naming its key and no
 *  recovery key, so it never moves. Made when the shell says so, with an empty `boot`. */
async function ownPersona() {
  if (named.has(toHex(myKey.subarray(0, ED)))) return;
  const body = concat([u8(2), u32(0), new Uint8Array(KEY), myKey]);
  const record = concat([body, await host.call("identity/sign-hybrid", [DOMAIN_RECORD, body])]);
  await takeLog(await sha256([DOMAIN_ID, body]), [record]);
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

const blobs = Blobs.open({ send: sendAs(PERSONA, "blobs") });
const store = Restore.open({
  blobs,
  send: sendAs(PERSONA, "threadstore"),
  // Who signs is what the logs here say; a persona not held is asked of the peer that sent it.
  names: {
    async self() {
      const me = signer();
      if (!me) throw new Error("this node does not hold a key its persona has now");
      return me;
    },
    async keyOf(id, ref, from) {
      if (!keyOf(id, ref)) await askPeer(from, [toHex(id)]);
      return keyOf(id, ref);
    },
    async admit(id, ref) { return admit(id, ref); },
    async standing(groups) { return groups.map(([id, refs]) => standing(id, refs)); },
    async mine() { return mine(); },
    async kept(ctx, ref) { return keptAt(`${PERSONA}.${ctx}.${ref}`); },
    async found(questions) { noteFound(PERSONA, questions); },
  },
  describe({ kind }, body) {
    if (!body) return null;
    if (kind === PROFILE) return `nick: ${readProfile(body)?.nick || "none"}`;
    return `your devices: ${fromJson(body).map((d) => d.name).join(", ") || "none"}`;
  },
  accepts: takesProfile,
  keeps: () => true,
  // A peer not known may have got Persona after it was linked: its log comes first.
  onPush: async (peer, ctx) => {
    if (!equal(ctx, PROFILES)) return false;
    if (!idOf(peer)) await askPeer(peer, [THEIRS]);
    return await syncProfiles([peer]);
  },
});
/** The personas whose profiles are here, and this node's own, whose may wait for an answer. */
async function authors() {
  const all = await store.authors(PROFILES), me = signer()?.id;
  return !me || all.some((id) => equal(id, me)) ? all : [...all, me];
}

/** A profile's body read, `{ nick, picture }`, or null for one out of bounds. */
function readProfile(body) {
  if (!body?.length || body.length < 1 + body[0]) return null;
  const nick = utf8Decode(body.subarray(1, 1 + body[0])), picture = body.subarray(1 + body[0]);
  const jpeg = !picture.length || (picture[0] === 0xff && picture[1] === 0xd8 && picture[2] === 0xff);
  return [...nick].length <= MAX_NICK && picture.length <= MAX_PICTURE && jpeg ? { nick, picture } : null;
}

/** Persona `id`'s posts that count, by kind: [its profile, its list of devices], each or null.
 *  Each names the one it takes the place of. A list is the main key's alone. This node's own
 *  go by those that wait for an answer too, as it has to know its devices to ask of all. */
async function newestPosts(id) {
  const me = signer(), all = await store.posts(id, PROFILES);         // the oldest first
  if (me && equal(me.id, id)) {
    const here = new Set(all.map((p) => toHex(p.id)));
    all.push(...(await store.waiting(PROFILES)).filter((p) => !here.has(toHex(p.id))));
    all.sort((a, b) => a.time - b.time);
  }
  const lists = all.filter((p) => p.kind === DEVICES && !isDevice(p.ref));
  return [all.filter((p) => p.kind === PROFILE), lists].map(Threadstore.newest);
}

/** A persona's profile, `{ nick, picture, ref, at }`, or null while none is held. */
async function profileOf(id) {
  const [p] = await newestPosts(id);
  const read = p && readProfile(await blobs.get(PROFILES, p.bodyHash));
  return read && { ...read, ref: p.ref, at: Math.floor(p.time / 1000), hash: p.bodyHash };
}

/** Post `body` as this node's persona's profile or list of devices, by `kind`, in the place of
 *  the one that counts, in the thread of those or a new one, and tell whoever is linked. */
async function publish(kind, body) {
  const me = await store.names.self();
  await blobs.keep(PROFILES, await sha256([body]), body, true);
  const thread = (await store.posts(me.id, PROFILES))[0]?.thread ?? null;
  const parent = (await newestPosts(me.id))[kind]?.link;
  const { posts } = await store.publish(PROFILES, [{ thread, kind, parent, body }]);
  await store.push(context.linked.map(fromHex), PROFILES, [posts[0].thread]);
}

/** Sign this node's persona's profile, after taking what the linked peers hold of it. */
async function signProfile(nick, picture) {
  const n = utf8Encode(String(nick ?? "").trim()), body = concat([u8(n.length), n, picture]);
  if (n.length > 255 || !readProfile(body)) throw new Error(`a nick is at most ${MAX_NICK} characters, and a picture a JPEG of at most ${MAX_PICTURE >> 10} KB`);
  await syncProfiles(context.linked.map(fromHex));
  await publish(PROFILE, body);
}

/** Take what `peers` hold of the profiles and the lists of devices that is new here, get back
 *  this node's own, and the newest bodies missing; and once more where a list was new, as the
 *  devices it names may have posted too, or this be one. Answers whether anything came. */
async function syncProfiles(peers) {
  let came = false;
  do {
    const { changed } = await store.sync(peers, PROFILES, "all"), missing = [];
    const started = await store.review(peers);
    for (const id of await authors()) {
      for (const p of await newestPosts(id)) {
        if (p && !(await blobs.get(PROFILES, p.bodyHash))) missing.push(p.bodyHash);
      }
    }
    const got = await blobs.fetch(peers, PROFILES, missing, { pinned: true });
    came ||= changed.length + started.length + got.size > 0;
  } while (await relist());
  return came;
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
  for (const id of await authors()) {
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
// `toJson` of [{ name, requests }], `requests` one for each key the device has had, in order. A
// request is the key's own word that it is to be a device of the persona, so nobody lists a key
// whose holder did not ask: [persona id 32][node key 1984][the ref it takes over 8, or zeros],
// and the key's signature of those. The start of their hash is the key's `ref`: the user carries
// it to the main device as a code, and roots name the key by it, so that no two keys go by one
// ref. To retire a device is to put the main key in its place: a request of its own, which says
// whose, so that it has a ref in each such place, and a tree beside its own.

const REQUEST = 32 + KEY + 8;
const requestBody = (id, over = new Uint8Array(8)) => concat([id, myKey, over]);
const signRequest = async (body) =>
  concat([body, await host.call("identity/sign-hybrid", [DOMAIN_DEVICE, body])]);
async function requestRef(body) {
  const start = (await sha256([DOMAIN_DEVICE, body])).slice(0, 8);
  start[0] |= 0x80;
  return toHex(start);
}

/** The answer to a peer's `join`: this node's request, where it is to be a device of `id`. */
async function answerJoin(id) {
  if (self?.epoch !== ASKS || !(id instanceof Uint8Array) || !equal(id, self.id)) return EMPTY;
  return await signRequest(requestBody(id));
}

/** A request to be a device of `id` read, { bytes, key, ref }, or null for one that is to
 *  another persona or that its key did not sign. */
async function readRequest(raw, id) {
  if (!(raw instanceof Uint8Array) || raw.length !== REQUEST + SIG) return null;
  const bytes = raw.slice(), body = bytes.subarray(0, REQUEST), key = body.subarray(32, 32 + KEY);
  if (!equal(body.subarray(0, 32), id)) return null;
  if (!(await signedBy(key, bytes.subarray(REQUEST), DOMAIN_DEVICE, body))) return null;
  return { bytes, key, ref: await requestRef(body) };
}

const deviceName = (name) =>
  [...String(name ?? "").trim()].slice(0, MAX_NICK).join("") || "device";

/** The list of `id`'s devices in `body`, or an empty one where any of it does not check. */
async function readDevices(id, body) {
  const out = [];
  try {
    const list = fromJson(body);
    if (list.flatMap((d) => d.requests).length > 2 * MAX_DEVICE_KEYS) return [];
    for (const { name, requests } of list) {
      const of = [];
      for (const raw of requests) of.push(await readRequest(raw, id));
      if (!of.length || of.includes(null)) return [];
      out.push({ name: deviceName(name), keys: of });
    }
  } catch { return []; }
  return out;
}

/** Read each persona's newest list of devices that is not the one known here; one whose body
 *  is still to come leaves that. Answers whether any was new. */
async function relist() {
  let moved = false;
  for (const id of await authors()) {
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
  if (isDevice(me.ref)) throw new Error("only your main device changes the list");
  const list = devicesOf(me.id).map((d) => ({ ...d, keys: [...d.keys] }));
  await change(list);
  const of = list.map((d) => ({ name: d.name, requests: d.keys.map((k) => k.bytes) }));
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
 *  key of the one whose newest key is `place`, retired or not. */
async function addDevice(code, name, place) {
  const { id } = await store.names.self();
  const asks = await Promise.all(context.linked.map(async (p) => {
    const got = await sendJoin(fromHex(p), id, true).catch(() => null);
    return got?.[0] === 1 ? await readRequest(got.subarray(1), id) : null;
  }));
  const wanted = String(code ?? "").toLowerCase().replace(/\s/g, "");
  const request = asks.find((r) => r?.ref === wanted);
  if (!request) throw new Error("no peer linked now shows that code");
  await changeDevices((list) => {
    const joined = list.flatMap((d) => d.keys).filter((k) => epochOf(id, k.key) < 0);
    if (joined.length >= MAX_DEVICE_KEYS) throw new Error("the list is full");
    const taken = named.has(toHex(request.key.subarray(0, ED)));
    if (taken) throw new Error("it has a persona already");
    if (place === null) list.push({ name: deviceName(name), keys: [request] });
    else deviceIn(list, place).keys.push(request);
  });
}

/** Retire the device whose newest key is `ref`: this one's key takes its place. It adds nothing
 *  more, for everyone who has the new list, and what it wrote stays until the user says which of
 *  it they keep, which this key then signs. What an attacker did to the list is undone as their
 *  other posts are, by leaving it out when the persona moves to its next key. */
async function retireDevice(ref) {
  const { id } = await store.names.self();
  const request = await readRequest(await signRequest(requestBody(id, fromHex(ref))), id);
  await changeDevices((list) => { deviceIn(list, ref).keys.push(request); });
  await syncProfiles(context.linked.map(fromHex));
}

// ---- peers --------------------------------------------------------------------------------

// What persona peers say to each other, beside threadstore's and blobstore's frames
// (`peerJson`, base.js), records as their bytes:
//   { ask: [{ id, count, last }] }       → for each, { id, count, records } or null: the asker
//                                          has `count` records of that log, and `last` names
//                                          its last; the answer has those that are news to it.
//                                          An id of zeros is for the asked node's own persona
//   { push: { id, records } }              one-way: records a log has gained
//   { join: id }                         → the asked node's request to be a device of persona
//                                          `id`, or nothing

const THEIRS = toHex(ZERO32);
const sendAsk = sendAs(PERSONA, "ask"), sendPush = sendAs(PERSONA, "push");
const sendJoin = sendAs(PERSONA, "join");
/** Whether `m` is of a log, by its `id`. A record that is not one is refused as it is taken. */
const ofLog = (m) => m?.id instanceof Uint8Array && m.id.length === 32;

/** Ask `peer` for what is new in the logs of `ids`, in hex, THEIRS its own persona's, and take
 *  it. Answers what it holds of each, { id, count }, or null for one it does not know; or null
 *  where it does not answer. */
async function askPeer(peer, ids) {
  const asks = [];
  for (const h of ids) {
    const log = logs.get(h), count = log?.records.length ?? 0;
    asks.push({ id: fromHex(h), count, last: count ? await lastHash(log) : EMPTY });
  }
  const got = await sendAsk(peer, asks, true).catch(() => null);
  const answers = got?.[0] === 1 ? peerJson(got.subarray(1)) : null;
  if (!Array.isArray(answers)) return null;
  for (const [i, h] of ids.entries()) {
    const a = answers[i];
    if (!ofLog(a) || !Array.isArray(a.records) || (h !== THEIRS && toHex(a.id) !== h)) {
      answers[i] = null;
      continue;
    }
    heard.add(toHex(a.id));
    await takeLog(a.id, a.records).catch(() => {});
  }
  return answers;
}

/** Learn from `peer` of persona `id`, or with none of the peer's own: its log, and where that
 *  does not name the key `ref`, or the peer's, its devices, whose list is with the profiles. */
async function learn(peer, id, ref) {
  const answers = await askPeer(peer, [id ? toHex(id) : THEIRS]);
  if (!answers?.[0]) return;
  if (!(id ? keyOf(id, ref) : idOf(peer))) await syncProfiles([peer]);
}

/** The answer to a peer's ask. What is news starts at the asker's last record, which shows
 *  where two logs part; and of a log that ended, it is always the last two, for an asker that
 *  went on past the end. */
async function answerAsk(asks) {
  const out = [], mine = idOf(myKey.subarray(0, ED));
  for (const { id, count, last } of asks) {
    const own = toHex(id) === THEIRS;
    const log = own ? mine && logs.get(toHex(mine)) : logs.get(toHex(id));
    if (!log?.records.length || (own && asks.some((a) => equal(a.id, mine)))) {
      out.push(null);
      continue;
    }
    const n = log.records.length, same = count === n && equal(last, await lastHash(log));
    const from = Math.min(count - 1, ended(log) ? n - 2 : n);
    const records = same ? [] : log.records.slice(Math.max(0, from)).map((r) => r.bytes);
    out.push({ id: log.id, count: n, records });
  }
  return out;
}

/** A peer's push: records a log held here has gained. Only a log held here moves on, so a
 *  peer cannot push logs of personas it minted. A rotation past what is held: the records
 *  between are asked of the sender. Answers whether the log moved. */
async function pushed(peer, { id, records }) {
  const log = logs.get(toHex(id)), was = version;
  if (!log) return false;
  if (parseRecord(records[0])?.n > log.records.length) await askPeer(peer, [toHex(id)]);
  else await takeLog(id, records);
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
  if (Array.isArray(m?.ask)) return m.ask.every(ofLog) ? toJson(await answerAsk(m.ask)) : EMPTY;
  if (m?.join) return await answerJoin(m.join);
  if (m?.push) return (await pushed(peer, m.push).catch(() => false)) ? { type: "changed" } : null;
  if (m?.blobs) return await blobs.onFrame(peer, m.blobs);
  const r = m?.threadstore && (await store.onFrame(peer, m.threadstore));
  if (r instanceof Uint8Array) return r;
  return r ? { type: "changed" } : null;
};

// ---- this node's own persona ----------------------------------------------------------------

/** How this node came by its key, as the boot note says (phrase.js). */
const NEW = 0, NEXT = 2;
const TWICE = "another device made this move too, and has this key: move to the next one";
/** What the record in the boot note says, which the recovery key signed there. */
const stepBody = () => self.record.subarray(0, Math.max(0, self.record.length - SIG));

/** Where this node stands as the persona the shell said it is, signing what is its to sign:
 *  record 0 at epoch 0, or the rotation to its key at a later epoch, once it holds the log
 *  up to there. The log comes from each peer as it links (`ctx`), and pushed. One that is to
 *  be a device signs no record: it is `asking`, by its `code`, until a list names its key. */
async function stand() {
  if (!self) return { state: "own" };
  const h = toHex(self.id);
  const log = logs.get(h), have = log ? log.records.length : 0;
  const out = self.epoch === ASKS ? { id: h, device: true } : { id: h, epoch: self.epoch };
  if (forked(log)) return { ...out, state: "frozen" };
  if (closed(log)) return { ...out, state: "closed" };
  if (self.epoch === ASKS) {
    const mine = keys(self.id).find((k) => equal(k.key, myKey));
    const state = !mine ? "asking" : mine.current ? "current" : "rotated";
    return { ...out, state, code: await requestRef(requestBody(self.id)) };
  }
  const body = stepBody();
  if (have > self.epoch) {
    // Another record at this epoch, which the recovery key signed too: the user says whether
    // it leaked, and closes the persona if so.
    const why = "another step, signed with your phrase, holds this one: if you did not make " +
      "it, your phrase has leaked, so close the persona";
    if (!equal(log.records[self.epoch].body, body)) return { ...out, state: "refused", why };
    if (have > self.epoch + 1) return { ...out, state: "rotated" };
    return { ...out, state: "current", why: twice === self.epoch ? TWICE : null };
  }
  if (have < self.epoch) return { ...out, state: "waiting", why: "the log up to the epoch before is not here yet" };
  // This node's key may belong to no other persona.
  const naming = named.get(toHex(myKey.subarray(0, ED)));
  if (naming && [...naming].some((x) => x !== h)) return { ...out, state: "refused", why: "another persona names this node's key" };
  // The recovery key signed the record in the note; this node's key signs it too.
  step = concat([self.record, await host.call("identity/sign-hybrid", [DOMAIN_RECORD, body])]);
  const signed = await takeLog(self.id, [step]);
  // Not taken, it may be that a call beside this one signed the same record first.
  const held = logs.get(h)?.records[self.epoch];
  if (!held || !equal(held.body, body)) return { ...out, state: "refused", why: "the record did not check" };
  return { ...out, state: "current", signed };
}

/** Close the persona by `record`, which names no key and which its recovery key signed: no
 *  key of it counts after it, anywhere it reaches. */
async function close(record) {
  const r = parseRecord(record);
  if (!r?.id || !zero(r.key) || !(await takeLog(r.id, [record]))) {
    throw new Error("its newest step is not here: link to a peer that holds it, and look again");
  }
}

// ---- who keeps this node's persona --------------------------------------------------------
//
// Every linked peer is asked how much it holds of this node's persona's log (ask), and of the
// profiles (threadstore's LIST); each answer is kept with its time, so a peer offline still
// shows, as of when it last answered. A peer holding the log
// to its newest record can hand it back to this persona on a new device. A receipt goes once
// it is older than RECEIPT_AGE, so a peer gone for good stops counting.
//
//   hold.<peer key>   { at, log: "current" | "older" | null, profile: bool }

const RECEIPT_AGE = 30 * 24 * 3600;

/** What `peer` holds of this node's persona, `mine` with its log and its newest profile
 *  post: null when it does not answer. */
async function heldBy(peer, mine, log, post) {
  const [answers, rows] = await Promise.all([
    askPeer(fromHex(peer), [toHex(mine)]),
    post ? store.list(fromHex(peer), PROFILES).catch(() => []) : [],
  ]);
  if (!answers) return null;
  const count = answers[0]?.count ?? 0;
  const held = !count ? null : count < log.records.length ? "older" : "current";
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
  return { records: log.records.length, holders };
}

// ---- the cutover to this node's key ---------------------------------------------------------
//
// A node restored from the phrase, or in the place of a device's earlier key, has only what
// the peers it meets hold, and any of them may be behind; and so has one whose browser lost
// what it kept. So no app signs (`mine`) until the user, shown what was found and who has the
// same, says which version is theirs and which posts they keep. A new key then starts over in
// each context shown, with those posts and no other. One found later waits, and is asked of
// again, and so is what a retired device wrote. The asking is threadstore/restore.js's, in each
// app; the answers are kept here.

/** What waits for an answer, the newest first: { app, key, tree, device, versions }, `key` what
 *  the answer goes by, and `device` the name of the one that signed it, or null for the main. */
async function latestFound() {
  const out = [], me = signer().id;
  for (const [app, questions] of latest) {
    for (const { context, place, tree, versions } of questions) {
      for (const p of versions.flatMap((v) => v.peers)) p.nick = await nickOf(p.peer);
      const device = devicesOf(me).find((d) => d.keys.some((k) => k.ref === tree))?.name ?? null;
      out.push({ app, key: `${app}.${context}.${place}`, tree, device, versions });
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
  const peers = context.linked.map(fromHex);
  await syncProfiles(peers);
  await store.push(peers, PROFILES, []);          // a profile left out is gone there too
}

/** A device as the view draws it, named by its newest key. */
function deviceJson(id, { name, keys: of }) {
  const { ref, key } = of.at(-1);
  return { name, ref, key: toHex(key.subarray(0, ED)), retired: epochOf(id, key) >= 0 };
}

async function status() {
  const now = await stand(), me = signer();      // as it stands once its record is signed
  return {
    ...now, self: me ? toHex(me.id) : null,
    profile: me ? profileJson(await profileOf(me.id)) : null,
    devices: me ? devicesOf(me.id).map((d) => deviceJson(me.id, d)) : [],
    held: !!mine()?.held,
    latest: me && (mine().held || latest.size) ? await latestFound() : null,
  };
}

/** The view's calls: `status`; `confirm`, that the posts shown are the latest, and those `kept`;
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
  if (ask.op === "confirm") {
    await confirmLatest(ask.kept);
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
    await Promise.all(context.linked.map((p) => askPeer(fromHex(p), ids)));
    await syncProfiles(context.linked.map(fromHex));
    let held = 0;
    for (const h of ids) if (logs.get(h)?.records.length) held++;
    return { personas: logs.size, held, asked: ids.length, profiles: (await store.authors(PROFILES)).length };
  }
  if (ask.op === "find" && /^[0-9a-f]{64}$/.test(ask.id)) {
    await Promise.all(context.linked.map((p) => askPeer(fromHex(p), [ask.id])));
    const log = logs.get(ask.id);
    return { id: ask.id, epoch: log?.records.at(-1)?.n ?? null, closed: ended(log) };
  }
  throw new Error("persona: no such call");
}

/** Each peer newly linked, once while it stays linked, is asked for its own log, so the profile
 *  it offers is taken as a linked peer's, for what is new in every log here, this node's
 *  persona's among them, and for the profiles. */
guest.context = async (ctx, met) => {
  await load();
  const ids = new Set([THEIRS, ...(self ? [toHex(self.id)] : []), ...logs.keys()]);
  await Promise.all(met.map((p) => askPeer(p, [...ids])));
  await stand();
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
  if (note.length < 41 || note.length !== 41 + readU32(note, 37)) return EMPTY;
  bootNote = note.slice();
  self = { id: note.slice(0, 32), epoch: readU32(note, 32), record: note.slice(41) };
  const now = await stand();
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
  if (ask.op === "admit") return toJson(admit(id, ask.ref));
  if (ask.op === "standing") {
    return toJson(ask.groups.map(([of, refs]) => standing(fromHex(of), refs)));
  }
  if (ask.op === "mine") return toJson(mine());
  if (ask.op === "kept") return toJson(keptAt(ask.key));
  if (ask.op === "found") {
    noteFound(ask.app, ask.questions);
    return toJson(true);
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
