// Persona's guest: names that outlive keys (PERSONA.md). It keeps persona logs, checks them,
// serves them to peers, answers other apps which key an id had at an epoch and which id a
// peer key belongs to, and signs this node's own records.
//
// app.json puts guest-lib/net.js, base.js and context.js in front of it. A record's
// layout is PERSONA.md's (Records), and persona/phrase.js, the view's, derives the same.
// Every node is a persona: one booted from a recovery phrase, or else a persona of its own
// key, whose record 0 commits to no next key, so it never rotates.
//
// Only this bundle can check a record: identity/verify-hybrid checks under the calling
// slot's own scope (seedkernel §12.2). So other apps ask it, at onApp, in JSON with keys and
// ids in hex:
//
//   { op: "keyOf", id, epoch }   the key `id` had at `epoch` (null: its current one) → { epoch, key } | null
//   { op: "idOf", peer }         the persona whose current key has this Ed25519 half → id | null
//   { op: "fetch", id?, peer }   ask `peer` for `id`'s log (none: the peer's own) → { epoch, key } | null
//   { op: "keys", id }           every key `id` had → [{ epoch, key }]
//   { op: "version" }            a count that moves whenever this node learns a record → n
//   { op: "names" }              each named persona's current key → its nick: { [key]: nick }
//   { op: "profiles", ids }      { [id]: { nick, picture } } for those of `ids` with a profile,
//                                the picture a small JPEG in hex, or null
//
// A persona has a profile: a nick and a small picture, signed by its key at the persona's
// current epoch, and the newest by (epoch, time) counts. It is kept and served like the log,
// so a node that lost its storage, or a new device, gets its own back from peers. It claims
// the `names` service too, which the shell asks at onHost `names` for the context's nicks:
// a nick is the persona's, and lasts as long as anyone holds it.
//
// Peers ask under the `persona` protocol, by the transport's request and reply:
//   ASK       [1][id 32, zero for the asked node's own][from u32]
//             → [0] nothing known | [1][id 32][from u32][n u16] n × [length u32][record]
//   PROFILES  [3][n u16][n × id 32], none for every profile held → [n u16] n × [length u32][profile]
// and a rotation and a new profile travel one-way, unasked:
//   PUSH      [2][id 32][from u32][n u16] n × [length u32][record]
//   PROFILE   [4][profile]
//
// The shell calls it at onHost (seedshell app-api.js): `boot` ([id 32][epoch u32][next 32],
// the note its view kept with the seed: this node is that persona at that epoch, and signs
// its record if it is its to sign; or empty: a persona of the node's own key → a render
// [2][status JSON]), `ctx` (who is linked, to fetch logs and profiles from), `names` (as the
// service's) and `ui` (its view's calls: `status`, `find`, `profile` and `copies`; and a
// keeper's: `keep`). A profile taken from a peer renders [3] for the view. A peer asking
// before `boot` is handled hears nothing known of this node's persona, and asks again.
// The phrase never reaches the guest; the view holds it alone.

const PERSONA = APP.protocols && APP.protocols[0] ? APP.protocols[0] : "persona";
const KEY = 1984, ED = 32, SIG = 3373;
const MAX_RECORDS = 4096;
const DOMAIN_NEXT = utf8Encode("persona-next-v1\0");
const DOMAIN_ID = utf8Encode("persona-id-v1\0");
const DOMAIN_RECORD = utf8Encode("persona-record-v1\0");
const DOMAIN_PROFILE = utf8Encode("persona-profile-v1\0");
const ASK = 1, PUSH = 2, PROFILES = 3, PROFILE = 4;
/** A nick's most characters, and a picture's most bytes: a small JPEG, as the view makes it. */
const MAX_NICK = 32, MAX_PICTURE = 16 * 1024;
/** How far ahead of this node's clock a profile's time may be. */
const SKEW_S = 24 * 3600;
/** The most bytes of profiles one answer carries, well inside a reply's 2 MiB. */
const PROFILES_BYTES = 900 * 1024;

// ---- what this node knows -------------------------------------------------------------------
//   log.<persona id>   the log: its records end to end, each [length u32][record]
//   fork.<persona id>  [index u32][record]: a second record at an index held, the proof of a fork
//   prof.<persona id>  the persona's newest profile held

const logs = new Map();       // persona id hex -> { id, records: [record], frozen: index | null }
const profiles = new Map();   // persona id hex -> its profile (parseProfile)
let named = new Map();        // peer key hex -> Set of persona id hex naming it at any epoch
let version = 0;
let self = null;              // { id, epoch, next } as the shell said
let myKey = null;
let ready = null;

/** A record: [1][n u32][persona id 32, not in record 0][key 1984][next 32] ‖ signature. */
function parseRecord(bytes) {
  if (bytes.length < 1 + 4 + KEY + 32 + SIG || bytes[0] !== 1) return null;
  const n = readU32(bytes, 1);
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
function decodeRecords(r, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(r.bytes(r.u32()).slice());
  return out;
}

/** Load what is stored, once. Logs were checked when they were stored. */
function load() {
  ready ??= (async () => {
    myKey = await host.call("identity/hybrid-key", EMPTY);
    for (const k of await fs.list("log.")) {
      const h = k.slice(4), b = await fs.get(k), r = new Reader(b), records = [];
      try { while (r.o < b.length) { const rec = parseRecord(r.bytes(r.u32()).slice()); if (!rec) break; records.push(rec); } } catch {}
      const forked = await fs.get("fork." + h);
      logs.set(h, { id: fromHex(h), records, frozen: forked ? readU32(forked, 0) : null });
    }
    for (const k of await fs.list("prof.")) {
      const p = parseProfile(await fs.get(k));
      if (p) profiles.set(k.slice(5), p);
    }
    const v = await fs.get("version");
    version = v ? readU32(v, 0) : 0;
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
 *  before it and is kept as the proof. One persona's records are taken one answer at a
 *  time, since several peers may answer for it at once. */
const taking = new Map();         // persona id hex -> the promise of its last take
function takeLog(id, from, raw) {
  const h = toHex(id);
  const run = (taking.get(h) ?? Promise.resolve()).then(() => takeLogNow(id, from, raw));
  const tail = run.catch(() => {});
  taking.set(h, tail);
  void tail.then(() => { if (taking.get(h) === tail) taking.delete(h); });
  return run;
}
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
  await fs.put("version", u32(version));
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

/** A profile: [1][persona id 32][epoch u32][time u32, seconds][n u8][nick, UTF-8]
 *  [m u16][picture, a JPEG or nothing] ‖ the Ed25519 signature of the persona's key at
 *  that epoch, over DOMAIN_PROFILE ‖ all before it. */
function parseProfile(bytes) {
  if (!bytes) return null;
  try {
    const r = new Reader(bytes);
    if (r.u8() !== 1) return null;
    const id = r.bytes(32), epoch = r.u32(), at = r.u32(), nick = utf8Decode(r.bytes(r.u8())), picture = r.bytes(r.u16());
    const body = bytes.subarray(0, r.o), sig = r.bytes(64);
    if (r.o !== bytes.length || [...nick].length > MAX_NICK || picture.length > MAX_PICTURE) return null;
    if (picture.length > 0 && !(picture.length > 3 && picture[0] === 0xff && picture[1] === 0xd8 && picture[2] === 0xff)) return null;
    return { id, epoch, at, nick, picture, body, sig, bytes };
  } catch { return null; }
}

/** Whether profile `a` outranks `b`: a later epoch's, then a later time's. */
const newer = (a, b) => !b || a.epoch > b.epoch || (a.epoch === b.epoch && a.at > b.at);

/** Take a profile, if it is newer than the one held and signed by its persona's key at its
 *  epoch. A later epoch's outranks any earlier one's, so once
 *  a persona has moved on, what its old key signs loses to the profile its new key signs
 *  again (`resealProfile`). A persona whose log is not here yet is asked of `from`, who sent
 *  the profile. */
async function takeProfile(bytes, from) {
  const p = parseProfile(bytes);
  if (!p || p.at > Date.now() / 1000 + SKEW_S) return false;
  const h = toHex(p.id);
  if (!newer(p, profiles.get(h))) return false;
  if (!keyOf(p.id, p.epoch) && from) await askPeer(from, p.id);
  const k = keyOf(p.id, p.epoch);
  if (!k) return false;
  const ok = await host.call("identity/verify", [k.key.subarray(0, ED), p.sig, DOMAIN_PROFILE, p.body]);
  if (ok[0] !== 1 || !newer(p, profiles.get(h))) return false;
  profiles.set(h, p);
  await fs.put("prof." + h, p.bytes);
  // This node's own, back from a peer after a move to this key: signed again at this epoch.
  await resealProfile();
  return true;
}

/** Sign this node's persona's profile, and tell whoever is linked. Only the persona's current
 *  key signs one. */
async function signProfile(nick, picture) {
  const mine = idOf(myKey.subarray(0, ED)), k = mine && keyOf(mine, null);
  if (!k || !equal(k.key, myKey)) throw new Error("this node does not hold its persona's key");
  nick = String(nick ?? "").trim();
  if ([...nick].length > MAX_NICK) throw new Error(`a nick is at most ${MAX_NICK} characters`);
  if (picture.length > MAX_PICTURE) throw new Error(`a picture is at most ${MAX_PICTURE / 1024} KB`);
  const held = profiles.get(toHex(mine));
  const at = Math.max(Math.floor(Date.now() / 1000), held && held.epoch === k.epoch ? held.at + 1 : 0);
  const nb = utf8Encode(nick);
  const body = concat([u8(1), mine, u32(k.epoch), u32(at), u8(nb.length), nb, u16(picture.length), picture]);
  const bytes = concat([body, await host.call("identity/sign", [DOMAIN_PROFILE, body])]);
  if (!(await takeProfile(bytes, null))) throw new Error("the profile did not check");
  const push = concat([u8(PROFILE), bytes]);
  await Promise.all(context.linked.map((p) => netSend(fromHex(p), PERSONA, push).catch(() => {})));
}

/** After this node rotates its persona to its own key, its profile is signed again at the new
 *  epoch, as it was, since one of an earlier epoch no longer counts. */
async function resealProfile() {
  const mine = idOf(myKey.subarray(0, ED)), held = mine && profiles.get(toHex(mine)), k = mine && keyOf(mine, null);
  if (held && k && held.epoch < k.epoch && equal(k.key, myKey)) await signProfile(held.nick, held.picture);
}

/** Ask `peer` for the profiles it holds of `ids` (none: all of them), and take them. */
async function askProfiles(peer, ids = []) {
  let got;
  try { got = await netSend(peer, PERSONA, concat([u8(PROFILES), u16(ids.length), ...ids]), true); } catch { return 0; }
  if (got[0] !== 1 || got.length < 3) return 0;
  let taken = 0;
  try {
    const r = new Reader(got.subarray(1));
    for (let n = r.u16(); n > 0; n--) if (await takeProfile(r.bytes(r.u32()).slice(), peer)) taken++;
  } catch {}
  return taken;
}

/** The answer to a peer's PROFILES: the ones held of the ids asked, or of every persona. */
function answerProfiles(body) {
  const r = new Reader(body), n = r.u16(), out = [];
  const asked = n === 0 ? [...profiles.values()] : Array.from({ length: n }, () => profiles.get(toHex(r.bytes(32)))).filter(Boolean);
  let size = 0;
  for (const p of asked) {
    if (size + p.bytes.length > PROFILES_BYTES) break;
    size += p.bytes.length;
    out.push(u32(p.bytes.length), p.bytes);
  }
  return concat([u16(out.length / 2), ...out]);
}

/** Each named persona's current key → its nick, for the `names` service: the key the
 *  persona's log names now, while no other persona names it too. */
async function names() {
  const out = {};
  for (const p of profiles.values()) {
    const k = keyOf(p.id, null);
    if (!p.nick || !k) continue;
    const ed = k.key.subarray(0, ED), who = idOf(ed);
    if (who && equal(who, p.id)) out[toHex(ed)] = p.nick;
  }
  return out;
}

const profileJson = (p) => (p ? { nick: p.nick, picture: p.picture.length ? toHex(p.picture) : null, epoch: p.epoch, at: p.at } : null);

// ---- peers --------------------------------------------------------------------------------

/** Ask `peer` about `id` (zero: about itself), and take what it answers. */
async function askPeer(peer, id) {
  const log = equal(id, ZERO32) ? null : logs.get(toHex(id));
  let got;
  try { got = await netSend(peer, PERSONA, concat([u8(ASK), id, u32(log ? log.records.length : 0)]), true); } catch { return false; }
  if (got[0] !== 1 || got.length < 2 || got[1] !== 1) return false;
  try {
    const r = new Reader(got.subarray(2)), pid = r.bytes(32).slice(), from = r.u32(), n = r.u16();
    if (!equal(id, ZERO32) && !equal(pid, id)) return false;
    return await takeLog(pid, from, decodeRecords(r, n));
  } catch { return false; }
}

/** The answer to a peer's ASK. */
async function answerAsk(id, from) {
  if (equal(id, ZERO32)) {
    const mine = idOf(myKey.subarray(0, ED));
    if (!mine) return u8(0);
    id = mine;
    from = 0;
  }
  const log = logs.get(toHex(id));
  if (!log) return u8(0);
  const records = log.records.slice(from, lastOf(log) + 1);
  return concat([u8(1), log.id, u32(from), u16(records.length), encodeLog(records)]);
}

// Every entrypoint defers (seedkernel §12.2, `__deferred`): one that asks a peer holds no
// queue while it waits, so the peer's own ask of this node gets in.
guest.defer = true;

guest.peer = async (peer, frame) => {
  await load();
  if (frame.length >= 37 && frame[0] === ASK) return await answerAsk(frame.subarray(1, 33), readU32(frame, 33));
  if (frame.length >= 39 && frame[0] === PUSH) {
    try {
      const r = new Reader(frame.subarray(1)), id = r.bytes(32), from = r.u32();
      await takeLog(id, from, decodeRecords(r, r.u16()));
    } catch {}
  }
  if (frame.length >= 3 && frame[0] === PROFILES) {
    try { return answerProfiles(frame.subarray(1)); } catch { return EMPTY; }
  }
  if (frame[0] === PROFILE && (await takeProfile(frame.subarray(1).slice(), peer))) return u8(3);
  return EMPTY;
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
    return { ...out, state: have === self.epoch + 1 ? "current" : "rotated", current: have - 1 };
  }
  if (have < self.epoch) return { ...out, state: "waiting", have, why: "the log up to the epoch before is not here yet" };
  // This node's key may belong to no other persona.
  const naming = named.get(toHex(myKey.subarray(0, ED)));
  if (naming && [...naming].some((x) => x !== h)) return { ...out, state: "refused", why: "another persona names this node's key" };
  const prev = self.epoch === 0 ? null : log.records[self.epoch - 1];
  const body = concat([u8(1), u32(self.epoch), self.epoch === 0 ? EMPTY : self.id, myKey, self.next]);
  if (self.epoch === 0 && !equal(await sha256([DOMAIN_ID, body]), self.id)) return { ...out, state: "refused", why: "this key and next do not make that persona" };
  if (prev && !equal(await sha256([DOMAIN_NEXT, myKey]), prev.next)) return { ...out, state: "refused", why: "the persona committed to another key" };
  const record = concat([body, await host.call("identity/sign-hybrid", [DOMAIN_RECORD, body])]);
  if (!(await takeLog(self.id, self.epoch, [record]))) return { ...out, state: "refused", why: "the record did not check" };
  // Tell whoever is linked, so they need not wait to see a newer epoch somewhere.
  const push = concat([u8(PUSH), self.id, u32(self.epoch), u16(1), u32(record.length), record]);
  await Promise.all(context.linked.map((p) => netSend(fromHex(p), PERSONA, push).catch(() => {})));
  await resealProfile();
  return { ...out, state: "current", signed: true };
}

// ---- who keeps this node's persona --------------------------------------------------------
//
// Every linked peer is asked for the last record of this node's persona's log, and for its
// profile, by the frames it already answers (ASK, PROFILES); each answer is kept with its
// time, so a peer offline still shows, as of when it last answered. A peer holding the log
// to its newest record can hand it back to this persona on a new device. A receipt goes once
// it is older than RECEIPT_AGE, so a peer gone for good stops counting.
//
//   hold.<peer key>   { at, log: "current" | "older" | null, profile: bool }

const RECEIPT_AGE = 30 * 24 * 3600;

/** What `peer` holds of this node's persona, `mine` with its log and profile: null when it
 *  does not answer. */
async function heldBy(peer, mine, log, prof) {
  const last = lastOf(log);
  const [got, pg] = await Promise.all([
    netSend(fromHex(peer), PERSONA, concat([u8(ASK), mine, u32(last)]), true).catch(() => null),
    prof ? netSend(fromHex(peer), PERSONA, concat([u8(PROFILES), u16(1), mine]), true).catch(() => null) : null,
  ]);
  if (!got) return null;
  let held = null;
  try {
    if (got[0] === 1 && got[1] === 1) {
      const r = new Reader(got.subarray(2)), id = r.bytes(32), from = r.u32(), n = r.u16();
      const rec = n > 0 ? parseRecord(r.bytes(r.u32()).slice()) : null;
      if (equal(id, mine) && from === last) held = rec && equal(rec.body, log.records[last].body) ? "current" : rec ? null : "older";
    }
  } catch {}
  let profile = false;
  try {
    if (pg && pg[0] === 1 && pg.length >= 3) {
      const r = new Reader(pg.subarray(1));
      for (let n = r.u16(); n > 0; n--) { const q = parseProfile(r.bytes(r.u32()).slice()); if (q && equal(q.sig, prof.sig)) profile = true; }
    }
  } catch {}
  return { log: held, profile };
}

/** Who keeps this node's persona: `{ records, holders: [{ peer, nick, live, at, log, profile }] }`. */
async function copies() {
  const mine = idOf(myKey.subarray(0, ED));
  if (!mine) return { records: 0, holders: [] };
  const log = logs.get(toHex(mine)), prof = profiles.get(toHex(mine)), live = new Set();
  const now = Math.floor(Date.now() / 1000);
  await Promise.all(context.linked.map(async (p) => {
    const got = await heldBy(p, mine, log, prof);
    if (!got) return;
    await fs.put("hold." + p, toJson({ at: now, ...got }));
    live.add(p);
  }));
  const holders = [];
  for (const k of await fs.list("hold.")) {
    const peer = k.slice(5), got = fromJson(await fs.get(k)), who = idOf(fromHex(peer));
    if (now - got.at > RECEIPT_AGE) { await fs.delete(k); continue; }
    if (!got.log && !got.profile) continue;
    holders.push({ peer, nick: who ? profiles.get(toHex(who))?.nick ?? null : null, live: live.has(peer), ...got });
  }
  return { records: lastOf(log) + 1, holders };
}

async function status() {
  const mine = idOf(myKey.subarray(0, ED));
  return {
    ...(await standing()), self: mine ? toHex(mine) : null, me: toHex(myKey.subarray(0, ED)),
    profile: mine ? profileJson(profiles.get(toHex(mine))) : null, personas: logs.size, version,
  };
}

/** The view's calls: `status`; `find`, which asks linked peers for a persona's log and
 *  answers its current epoch; and `profile`, which signs this node's persona's profile:
 *  `nick`, and `picture`, a small JPEG in hex, or none. And a keeper's (node/keeper.mjs):
 *  `keep`, which asks linked peers for the newer records and the profiles of every persona
 *  in `ids`, so this node holds them to serve to whoever recovers one on a new device. */
async function view(ask) {
  if (ask.op === "status") return await status();
  if (ask.op === "copies") return await copies();
  if (ask.op === "profile") {
    const picture = typeof ask.picture === "string" && /^([0-9a-f]{2})*$/.test(ask.picture) ? fromHex(ask.picture) : EMPTY;
    await signProfile(ask.nick, picture);
    return await status();
  }
  if (ask.op === "keep") {
    const ids = [...new Set(Array.isArray(ask.ids) ? ask.ids.filter((h) => /^[0-9a-f]{64}$/.test(h)) : [])];
    await Promise.all(ids.flatMap((h) => context.linked.map((p) => askPeer(fromHex(p), fromHex(h)))));
    await Promise.all(context.linked.map((p) => askProfiles(fromHex(p), ids.map(fromHex))));
    let held = 0;
    for (const h of ids) if (logs.get(h)?.records.length) held++;
    return { personas: logs.size, held, asked: ids.length, profiles: profiles.size };
  }
  if (ask.op === "find" && /^[0-9a-f]{64}$/.test(ask.id)) {
    const id = fromHex(ask.id);
    await Promise.all(context.linked.map((p) => askPeer(fromHex(p), id)));
    const k = keyOf(id, null);
    return k ? { id: ask.id, epoch: k.epoch, key: toHex(k.key.subarray(0, ED)) } : { id: ask.id, epoch: null };
  }
  throw new Error("persona: no such call");
}

/** Each peer newly linked, once while it stays linked, is asked for this node's persona's
 *  log, to catch up to its epoch or learn it moved on, and for the profiles it holds. */
guest.context = async (ctx, met) => {
  await load();
  if (self) {
    await Promise.all(met.map((p) => askPeer(p, self.id)));
    await standing();
  }
  await Promise.all(met.map((p) => askProfiles(p)));
};

guest.names = async () => {
  await load();
  return toJson(await names());
};

guest.boot = async (note) => {
  await load();
  if (note.length === 0) {
    await ownPersona();
    return concat([u8(2), toJson(await status())]);
  }
  if (note.length !== 68) return EMPTY;
  self = { id: note.slice(0, 32), epoch: readU32(note, 32), next: note.slice(36, 68) };
  const now = await standing();
  return concat([u8(2), toJson({ ...(await status()), ...now })]);
};

guest.view = async (bytes) => {
  await load();
  return await answerView(bytes, view);
};

// ---- the service ----------------------------------------------------------------------------

const keyJson = (k) => (k ? { epoch: k.epoch, key: toHex(k.key) } : null);

async function onApp(app, body) {
  globalThis.__deferred = true;
  await load();
  const ask = fromJson(body);
  const id = ask.id ? fromHex(ask.id) : null, peer = ask.peer ? fromHex(ask.peer) : null;
  if (ask.op === "keyOf") return toJson(keyJson(keyOf(id, ask.epoch ?? null)));
  if (ask.op === "idOf") { const found = idOf(peer); return toJson(found ? toHex(found) : null); }
  if (ask.op === "version") return toJson(version);
  if (ask.op === "fetch") {
    await askPeer(peer, id ?? ZERO32);
    const who = id ?? idOf(peer);
    return toJson(who ? keyJson(keyOf(who, null)) : null);
  }
  if (ask.op === "keys") {
    const log = logs.get(ask.id);
    return toJson(log ? log.records.slice(0, lastOf(log) + 1).map((r) => ({ epoch: r.n, key: toHex(r.key) })) : []);
  }
  if (ask.op === "names") return toJson(await names());
  if (ask.op === "profiles") {
    const out = {};
    for (const h of Array.isArray(ask.ids) ? ask.ids.slice(0, 1024) : []) {
      const p = typeof h === "string" && profiles.get(h);
      if (p) { const { nick, picture } = profileJson(p); out[h] = { nick, picture }; }
    }
    return toJson(out);
  }
  throw new Error("persona: no such call");
}
