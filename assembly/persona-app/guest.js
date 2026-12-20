// Persona's guest: names that outlive keys (PERSONA.md, which has the formats, frames and
// calls). It keeps persona logs, checks them, serves them to peers, answers other apps which
// key an id had at an epoch and which id a peer key belongs to (onApp), and signs this node's
// own records. Only this bundle can check a record: identity/verify-hybrid checks under the
// calling slot's own scope (seedkernel §12.2). Every node is a persona: one booted from a
// recovery phrase, or else a persona of its own key, whose record 0 commits to no next key.
//
// The logs travel by two messages of their own, ask and push: they cannot be threadstore's,
// which checks every root by the key a log gives. A profile, a nick and a small picture, is a
// post in its persona's own threadstore tree, its body a blob, synced as any tree is.
//
// The shell calls it at onHost: `boot` with the note its view kept with the seed (this node
// is that persona at that epoch, and signs its record if it is its to sign; or empty: a
// persona of the node's own key), `ctx`, `names` (key → nick, for the context) and `ui` (the
// view's calls, and a keeper's `keep`). The phrase never reaches the guest.

const PERSONA = APP.protocols[0];
const KEY = 1984, ED = 32, SIG = 3373;
const MAX_RECORDS = 4096;
const DOMAIN_NEXT = utf8Encode("persona-next-v1\0");
const DOMAIN_ID = utf8Encode("persona-id-v1\0");
const DOMAIN_RECORD = utf8Encode("persona-record-v1\0");
/** The threadstore context every persona's profile is posted under. */
const PROFILES = utf8Encode("profiles");
/** A nick's most characters, and a picture's most bytes: a small JPEG, as the view makes it. */
const MAX_NICK = 32, MAX_PICTURE = 16 * 1024;

// ---- what this node knows -------------------------------------------------------------------
//   log.<persona id>   the log: its records end to end, each [length u32][record]
//   fork.<persona id>  [index u32][record]: a second record at an index held, the proof of a fork
//   leftout            once the user has confirmed a restored persona's latest posts: the
//                      ids of those they left out, in JSON
// and threadstore's (t., tl., d.) and blobstore's (x., xc., xu.) for the profiles.

const logs = new Map();       // persona id hex -> { id, records: [record], frozen: index | null }
let named = new Map();        // peer key hex -> Set of persona id hex naming it at any epoch
// Moves whenever a record is learned. It starts anywhere, so that an app holding the count
// from before this one restarted does not meet it again.
let version = Math.floor(Math.random() * 0x100000000);
let self = null;              // { id, epoch, next } as the shell said
let held = null;              // why no app may write yet: restored, and not confirmed
let leftOut = [];             // the ids of an earlier key's posts the user says are not theirs
// While held, the peer whose version of the posts the user chose, { peer, of }, `of` the keys
// in `latest` where it had another. The boot note ends with it, after its first NOTE bytes.
let use = null;
let bootNote = EMPTY;
const NOTE = 69;
// What the apps found peers to have of a restored persona's posts, by app and context:
// { app, at, mine, posts, whole, peers: peer hex -> { theirs, other } }, `at` the newest post
// here, in ms, `posts` those that can be left out, { id, time }, as signed, and of each peer
// how many updates it has, and whether it has another history.
const latest = new Map();
let myKey = null;
let ready = null;

/** A record: [1][n u32][persona id 32, not in record 0][key 1984][next 32] ‖ signature.
 *  Read from a copy, so a record never holds on to the message it came in. */
function parseRecord(raw) {
  const ok = raw instanceof Uint8Array && raw.length >= 1 + 4 + KEY + 32 + SIG;
  if (!ok || raw[0] !== 1) return null;
  const bytes = raw.slice(), n = readU32(bytes, 1);
  const bodyLen = 1 + 4 + (n === 0 ? 0 : 32) + KEY + 32;
  if (bytes.length !== bodyLen + SIG) return null;
  let o = 5;
  const id = n === 0 ? null : bytes.subarray(o, (o += 32));
  const key = bytes.subarray(o, (o += KEY));
  const next = bytes.subarray(o, (o += 32));
  return { n, id, key, next, body: bytes.subarray(0, bodyLen), sig: bytes.subarray(bodyLen), bytes };
}

/** Whether `r` is record `n` of persona `id`, after `prev`: its index, its id, the key the
 *  record before it committed to, and its own key's signature. */
async function recordValid(r, id, prev) {
  if (!r) return false;
  if (r.n === 0) {
    if (prev || !equal(await sha256([DOMAIN_ID, r.body]), id)) return false;
  } else if (!prev || r.n !== prev.n + 1 || !equal(r.id, id) || !equal(await sha256([DOMAIN_NEXT, r.key]), prev.next)) {
    return false;
  }
  const ok = await host.call("identity/verify-hybrid", [r.key.subarray(0, ED), r.key.subarray(ED), r.sig.subarray(0, 64), r.sig.subarray(64), DOMAIN_RECORD, r.body]);
  return ok[0] === 1;
}

const encodeLog = (records) => concat(records.flatMap((r) => [u32(r.bytes.length), r.bytes]));

/** Load what is stored, once. Logs were checked when they were stored. */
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
  })();
  return ready;
}

/** Which persona logs name each peer key, at any epoch. */
function reindex() {
  named = new Map();
  for (const [h, log] of logs) {
    for (const r of log.records) {
      const ed = toHex(r.key.subarray(0, ED));
      if (!named.has(ed)) named.set(ed, new Set());
      named.get(ed).add(h);
    }
  }
}

/** The index of a log's current record: the last, or where a fork froze it. */
const lastOf = (log) => (log.frozen !== null ? log.frozen : log.records.length - 1);

/** Take records `from` onward of persona `id`. Each new one must follow the last; one that
 *  differs from a record held at its index is a fork, which freezes the persona at the record
 *  before it and is kept as the proof. Records are taken one answer at a time, since several
 *  peers may answer at once. */
let taking = Promise.resolve();
const takeLog = (id, from, raw) => (taking = taking.catch(() => {}).then(() => takeLogNow(id, from, raw)));
async function takeLogNow(id, from, raw) {
  const h = toHex(id);
  const log = logs.get(h) ?? { id: id.slice(), records: [], frozen: null };
  if (from > log.records.length) return false;
  let changed = false;
  for (let i = 0; i < raw.length && from + i < MAX_RECORDS; i++) {
    const index = from + i, r = parseRecord(raw[i]);
    if (!r || r.n !== index) break;
    const prev = index === 0 ? null : log.records[index - 1];
    if (index < log.records.length) {
      // Signing is randomized, so a record signed again (by a node that lost its log, before
      // it could fetch it back) differs in its signature alone: records compare by what they
      // say, never byte for byte, and the one held stands.
      if (equal(log.records[index].body, r.body)) continue;
      // Two different records at one index: only that key's holder could sign both.
      if (log.frozen === null && (await recordValid(r, id, prev))) {
        log.frozen = index - 1;
        await fs.put("fork." + h, concat([u32(Math.max(0, index - 1)), r.bytes]));
        changed = true;
      }
      break;
    }
    if (!(await recordValid(r, id, prev))) break;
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

/** The key `id` had at `epoch` (null: its current one), with that epoch. */
function keyOf(id, epoch) {
  const log = logs.get(toHex(id));
  if (!log || !log.records.length) return null;
  const last = lastOf(log), e = epoch ?? last;
  return e < 0 || e > last ? null : { epoch: e, key: log.records[e].key };
}

/** The persona whose current key has this Ed25519 half: only when exactly one known log names
 *  it, as current, so a retired key, or one two personas claim, is nobody. */
function idOf(peer) {
  const naming = named.get(toHex(peer));
  if (!naming || naming.size !== 1) return null;
  const log = logs.get([...naming][0]);
  return equal(log.records[lastOf(log)].key.subarray(0, ED), peer) ? log.id : null;
}

/** This node's own persona when it was booted from no phrase: record 0 naming its key and
 *  committing to no next one. Made when the shell says so, with an empty `boot`. */
async function ownPersona() {
  if (named.has(toHex(myKey.subarray(0, ED)))) return;
  const body = concat([u8(1), u32(0), myKey, ZERO32]);
  const record = concat([body, await host.call("identity/sign-hybrid", [DOMAIN_RECORD, body])]);
  await takeLog(await sha256([DOMAIN_ID, body]), 0, [record]);
}

// ---- profiles -----------------------------------------------------------------------------
// A profile is a post in its persona's own tree under PROFILES, its body the nick and picture:
// [n u8][nick, UTF-8][picture, a JPEG or nothing]. The newest counts: of the latest key's
// tree, then the latest, so a rotation outranks whatever the old key signs.

const profileKeyOf = async (id, ref, from) => {
  if (!keyOf(id, ref) && from) await askPeer(from, id);
  return keyOf(id, ref);
};

// Whose profile trees this node takes: its own persona's, a linked peer's or a contact's, one
// an app or the keeper asked for, and one it holds already, taken for one of those. A peer can
// offer any tree under PROFILES, so this stops it filling the node with personas it minted.
const asked = new Set();  // persona ids, in hex, an app or the keeper asked for

async function takesProfile(author) {
  const mine = self?.id ?? idOf(myKey.subarray(0, ED));
  const known = [...context.linked, ...context.contacts].map((k) => idOf(fromHex(k)));
  return asked.has(toHex(author)) || [mine, ...known].some((id) => id && equal(id, author)) ||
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
      const id = idOf(myKey.subarray(0, ED)), k = id && keyOf(id, null);
      if (!k || !equal(k.key, myKey)) throw new Error("this node does not hold its persona's key");
      return { id, ref: k.epoch, key: myKey, held, leftOut, use: use?.peer };
    },
    async compared(found) { noteLatest({ app: PERSONA, ...found }); },
    keyOf: profileKeyOf,
    async admit(id, ref, from) {
      const cur = await profileKeyOf(id, null, from);
      if (!cur) return null;
      return logs.get(toHex(id))?.frozen === null && cur.epoch === ref;
    },
    async after(id, a, b) { return a > b; },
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

const newestPost = async (id) => (await store.posts(id, PROFILES)).reduce((best, p) =>
  (!best || p.ref > best.ref || (p.ref === best.ref && p.time >= best.time) ? p : best), null);

/** A persona's profile, `{ nick, picture, epoch, at }`, or null while none is held. */
async function profileOf(id) {
  const p = await newestPost(id), read = p && readProfile(await blobs.get(PROFILES, p.bodyHash));
  return read && { ...read, epoch: p.ref, at: Math.floor(p.time / 1000), hash: p.bodyHash };
}

/** Post `body` as this node's persona's profile, in the thread of its profiles or a new one,
 *  and tell whoever is linked. */
async function publishProfile(body) {
  const me = await store.names.self();
  await blobs.keep(PROFILES, await sha256([body]), body, true);
  const thread = (await store.posts(me.id, PROFILES))[0]?.thread ?? null;
  const { posts } = await store.publish(PROFILES, [{ thread, kind: 0, body }]);
  await store.push(context.linked.map(fromHex), PROFILES, [posts[0].thread]);
}

/** Sign this node's persona's profile, after taking what the linked peers hold of it. */
async function signProfile(nick, picture) {
  const n = utf8Encode(String(nick ?? "").trim()), body = concat([u8(n.length), n, picture]);
  if (n.length > 255 || !readProfile(body)) throw new Error(`a nick is at most ${MAX_NICK} characters, and a picture a JPEG of at most ${MAX_PICTURE >> 10} KB`);
  await syncProfiles(context.linked.map(fromHex));
  await publishProfile(body);
}

/** Take what `peers` hold of the profiles that is new here, and the newest bodies missing.
 *  Answers whether anything came. */
async function syncProfiles(peers) {
  const { changed } = await store.sync(peers, PROFILES, "all"), missing = [];
  for (const id of await store.authors(PROFILES)) {
    const p = await newestPost(id);
    if (p && !(await blobs.get(PROFILES, p.bodyHash))) missing.push(p.bodyHash);
  }
  const came = changed.length + (missing.length && (await blobs.fetch(peers, PROFILES, missing, { pinned: true })).size) > 0;
  if (came) await republish();
  return came;
}

/** Once this node's persona has moved to its key, its newest profile, of an earlier key's
 *  tree, is posted again in the new one, so that it counts, and the peers hear of the move. */
async function republish() {
  const me = await store.names.self().catch(() => null), p = me && (await newestPost(me.id));
  const body = p && !me.held && p.ref < me.ref && (await blobs.get(PROFILES, p.bodyHash));
  if (body) await publishProfile(body);
}

/** The nick of the persona whose current key is `peer`, in hex, or null. */
async function nickOf(peer) {
  const who = idOf(fromHex(peer));
  return (who && (await profileOf(who))?.nick) || null;
}

/** Each named persona's current key → its nick, for the `names` service: the key the
 *  persona's log names now, while no other persona names it too. */
async function names() {
  const out = {};
  for (const id of await store.authors(PROFILES)) {
    const ed = keyOf(id, null)?.key.subarray(0, ED), who = ed && idOf(ed);
    const p = who && equal(who, id) && (await profileOf(id));
    if (p?.nick) out[toHex(ed)] = p.nick;
  }
  return out;
}

/** A profile as the view and other apps have it, `hash` naming it (and its picture) for good. */
const profileJson = (p) => (p ? { nick: p.nick, picture: p.picture.length ? p.picture : null,
  epoch: p.epoch, at: p.at, hash: toHex(p.hash) } : null);

// ---- peers --------------------------------------------------------------------------------

// What persona peers say to each other, beside threadstore's and blobstore's frames
// (`peerJson`, base.js), records as their bytes:
//   { ask: { id, from } }                → { id, from, records }, or {} for a log not held
//   { push: { id, from, records } }        one-way: records a log has gained

/** Whether `m` names part of a log: its `id`, 32 bytes, and the index `from`. A record
 *  that is not one is refused as it is taken (`parseRecord`). */
const ofLog = (m) =>
  m?.id instanceof Uint8Array && m.id.length === 32 && Number.isInteger(m.from);
const sendAsk = sendAs(PERSONA, "ask"), sendPush = sendAs(PERSONA, "push");
/** Ask `peer` for the log `id` (zero: its own) from `from`: its answer, or null for none. */
async function ask(peer, id, from) {
  const got = await sendAsk(peer, { id, from }, true).catch(() => null);
  return got && got[0] === 1 ? peerJson(got.subarray(1)) : null;
}

/** Ask `peer` about `id` (zero: about itself), and take what it answers. */
async function askPeer(peer, id) {
  const log = equal(id, ZERO32) ? null : logs.get(toHex(id));
  const a = await ask(peer, id, log ? log.records.length : 0);
  if (!ofLog(a) || (!equal(id, ZERO32) && !equal(a.id, id))) return false;
  return await takeLog(a.id, a.from, a.records).catch(() => false);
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
  const held = ofLog(m) && logs.get(toHex(m.id));
  if (held && m.from > held.records.length) return await askPeer(peer, m.id);
  return !!held && (await takeLog(m.id, m.from, m.records));
}

// Every entrypoint defers (seedkernel §12.2, `__deferred`): one that asks a peer holds no
// queue while it waits, so the peer's own ask of this node gets in.
guest.defer = true;

/** A peer's frame: a log's (ask, push), or blobstore's or threadstore's for the profiles. A
 *  request is answered with its reply, bytes; a log or profiles a push brought render
 *  `{ type: "changed" }` for the view. */
guest.peer = async (peer, frame) => {
  await load();
  const m = peerJson(frame);
  if (ofLog(m?.ask)) return toJson(await answerAsk(m.ask.id, m.ask.from));
  if (m?.push) return (await pushed(peer, m.push).catch(() => false)) ? { type: "changed" } : null;
  if (m?.blobs) return await blobs.onFrame(peer, m.blobs);
  const r = m?.threadstore && (await store.onFrame(peer, m.threadstore));
  if (r instanceof Uint8Array) return r;
  return r ? { type: "changed" } : null;
};

// ---- this node's own persona ----------------------------------------------------------------

/** Where this node stands as the persona the shell said it is, signing what is its to sign:
 *  record 0 at epoch 0, or the rotation to its key at a later epoch, once it holds the log
 *  up to there. The log comes from each peer as it links (`ctx`), and pushed. */
async function standing() {
  if (!self) return { state: "own" };
  const h = toHex(self.id);
  const log = logs.get(h), have = log ? log.records.length : 0;
  const out = { id: h, epoch: self.epoch };
  if (log && log.frozen !== null) return { ...out, state: "frozen", at: log.frozen };
  if (have > self.epoch) {
    if (!equal(log.records[self.epoch].key, myKey)) return { ...out, state: "conflict", why: "another key holds this epoch" };
    return { ...out, state: have === self.epoch + 1 ? "current" : "rotated" };
  }
  if (have < self.epoch) return { ...out, state: "waiting", why: "the log up to the epoch before is not here yet" };
  // This node's key may belong to no other persona.
  const naming = named.get(toHex(myKey.subarray(0, ED)));
  if (naming && [...naming].some((x) => x !== h)) return { ...out, state: "refused", why: "another persona names this node's key" };
  const prev = self.epoch === 0 ? null : log.records[self.epoch - 1];
  const body = concat([u8(1), u32(self.epoch), self.epoch === 0 ? EMPTY : self.id, myKey, self.next]);
  if (self.epoch === 0 && !equal(await sha256([DOMAIN_ID, body]), self.id)) return { ...out, state: "refused", why: "this key and next do not make that persona" };
  if (prev && !equal(await sha256([DOMAIN_NEXT, myKey]), prev.next)) return { ...out, state: "refused", why: "the persona committed to another key" };
  const record = concat([body, await host.call("identity/sign-hybrid", [DOMAIN_RECORD, body])]);
  const signed = await takeLog(self.id, self.epoch, [record]);
  // Not taken, it may be that a call beside this one signed the same record first.
  const held = logs.get(h)?.records[self.epoch];
  if (!held || !equal(held.body, body)) return { ...out, state: "refused", why: "the record did not check" };
  if (signed) {
    // Tell whoever is linked, so they need not wait to see a newer epoch somewhere.
    const push = { id: self.id, from: self.epoch, records: [record] };
    await Promise.all(context.linked.map((p) => sendPush(fromHex(p), push).catch(() => {})));
  }
  await republish();
  return { ...out, state: "current", signed };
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
  const log = logs.get(toHex(mine)), post = await newestPost(mine), live = new Set();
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
// A node restored from the phrase has only what the peers it meets hold, and any of them may
// be behind. So no app signs (`held`, in the key threadstore asks for) until the user, shown
// the newest posts found and who has the same, says they are the latest. Those a thief signed
// with the key before are left out then (`leftOut`), and only then. Where a peer has another
// version, the user may choose it (`use`): the browser restarts, and as each app meets that
// peer, its copy replaces the one here. They confirm nothing until all of it came.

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
  return concat([bootNote.subarray(0, NOTE), peer ? toJson({ peer, of }) : EMPTY]);
}

/** The user says so, but for the posts `out`: the apps may write, and a new key starts over
 *  in each as it next syncs. */
async function confirmLatest(out = []) {
  await fs.put("leftout", toJson(out));
  leftOut = out;
  held = use = null;
  const peers = context.linked.map(fromHex);
  await syncProfiles(peers);
  await republish();
  await store.push(peers, PROFILES, []);          // a profile left out is gone there too
}

async function status() {
  const mine = idOf(myKey.subarray(0, ED));
  return {
    ...(await standing()), self: mine ? toHex(mine) : null,
    profile: mine ? profileJson(await profileOf(mine)) : null,
    latest: mine && held ? await latestFound() : null,
    waiting: await waitingFor(), chose: bootNote.slice(NOTE),
  };
}

/** The view's calls: `status`; `confirm`, a restored persona's latest but for the posts
 *  `leftOut`; `use`, which answers the note to restart with for `peer`'s version of them;
 *  `find`, which asks linked peers for a persona's log and answers its current epoch; and
 *  `profile`, which signs this node's persona's profile: `nick`, and `picture`, a small JPEG's
 *  bytes, or none. And a keeper's (node/keeper.mjs): `keep`, which asks linked peers for the
 *  newer records of every persona in `ids`, and what is new of the profiles, so this node holds
 *  them to serve to whoever recovers one on a new device. */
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
    const k = keyOf(id, null);
    return k ? { id: ask.id, epoch: k.epoch, key: toHex(k.key.subarray(0, ED)) } : { id: ask.id, epoch: null };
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
  if (note.length < 68) return EMPTY;
  bootNote = note.slice();
  if (note[68] === 1) {
    const said = await fs.get("leftout");
    if (said) leftOut = fromJson(said);
    else {
      held = "confirm your latest posts in the Persona app first";
      use = note.length > NOTE ? fromJson(note.slice(NOTE)) : null;
    }
  }
  self = { id: note.slice(0, 32), epoch: readU32(note, 32), next: note.slice(36, 68) };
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
  if (ask.op === "keyOf") {
    const k = keyOf(id, ask.epoch ?? null);
    const mine = k && equal(k.key, myKey);
    return toJson(mine ? { ...k, held, leftOut, use: use?.peer } : k);
  }
  if (ask.op === "compared") {
    noteLatest(ask);
    return toJson(true);
  }
  if (ask.op === "admit") {
    const log = id && logs.get(toHex(id));
    if (!log || !log.records.length) return toJson(null);
    return toJson(log.frozen === null && ask.epoch === lastOf(log));
  }
  if (ask.op === "idOf") { const found = idOf(peer); return toJson(found ? toHex(found) : null); }
  if (ask.op === "version") return toJson(version);
  if (ask.op === "fetch") {
    await askPeer(peer, id ?? ZERO32);
    const who = id ?? idOf(peer);
    return toJson(who ? keyOf(who, null) : null);
  }
  if (ask.op === "keys") {
    const log = logs.get(ask.id);
    return toJson(log ? log.records.slice(0, lastOf(log) + 1).map((r) => ({ epoch: r.n, key: r.key })) : []);
  }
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
