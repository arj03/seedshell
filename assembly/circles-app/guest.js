// Circles' guest: shared members, one thread per circle (CIRCLES.md).
//
// A circle is one threadstore thread, whose id is the circle id: the id of the owner's first
// post. The circle id is the thread's context too, so each writer's lane is signed for that
// circle alone; a writer whose persona moved to a new key writes on in a new tree, which takes
// the old one's place, and the posts of each of its devices' trees count. A post names its body
// by hash, and the bodies are blobs (blobstore), fetched after each sync, kept for good for the
// circle and served to its members. Who is in is a function of every post in every writer's
// lane, by ranks as Matrix has power levels: the owner, the admins it names, and members. So
// every node syncs "all" of its circles, which reads back a lane held from past its start: that
// would leave posts out.
//
//   join     a joiner signs a knock, good for a week, that proves it holds the circle's code,
//            and sends it to the members it reaches, who hand it on to members that ask.
//            Nobody is in without a knock of their own. A member keeps one knock a joiner,
//            and at most 32 a circle; the owner makes a new code to void a leaked one.
//   accept   any member accepts a knock, by a post carrying it.
//   kick     out, until a new knock is accepted. An admin kicks members; the owner anyone.
//            A member that kicks itself leaves; an admin is unmade first, and the owner stays.
//   ban      a kick, and no knock counts until the ban is lifted, by its author or the owner.
//            Lifting it voids the knocks its lifter holds too: the banned one asks again.
//
// app.json puts in front of it: guest-lib/net.js and base.js, guest-lib/persona-names.js,
// threadstore's driver (`Threadstore`), blobstore's (`Blobs`) and guest-lib/context.js (the
// context and the entrypoints), whose every entrypoint it defers, as it does its own onApp.
//
// Posts, all in the thread whose id is the circle id (ids are 32 bytes, a link is the
// author's id and the post's id):
//   LIST    owner only, newest counts:
//           [3][name length u8][name utf8][admins u16][id ..][secret 16]
//   ACCEPT  [knock]
//   KICK    [target 32][n u16][knock id ..][m u16][target's accept post id ..]
//   BAN     [target 32][n u16][knock id ..][m u16][target's accept post id ..]
//   UNBAN   [n u16][knock id ..]                 parent: the ban's link
// A circle's code is its id and the secret of the owner's newest list. A knock:
// [3][circle 32][joiner 32][ref 8][expires u32][nonce 16][proof 32], then the joiner's hybrid
// signature, by the key of theirs `ref` names, over "circles-knock-v3\0" ‖ those 125 bytes,
// `expires` in Unix seconds and the proof H("circles-code-v1\0" ‖ secret ‖ joiner). Its id is
// SHA-256 of the 125. Under this app's protocol, beside threadstore's and blobstore's
// frames (`peerJson`, base.js), one-way, a knock travels to members as { knock }, and
// { knocks: [knock id hex] } asks a peer for the knocks it holds for the circles the asker is
// in, but those named, which it sends as knocks.
//
// The service other apps read, at onApp, in JSON with ids and keys in hex:
//   { op: "circles", caughtUp }        → [{ owner, id, name }], the circles this node is in;
//                                        with `caughtUp`, once the peers just linked are asked
//   { op: "members", circle }          → [{ id, keys: [current peer key], retired: [key] }]
//   { op: "isMember", circle, peer }   → true | false
//   { op: "version" }                  → n, which moves whenever any circle's members change
// Changes are this app's own: its view's, at onHost. No app call reaches one.
//
// A node that lost what it held learns its circles again by asking each peer it links to what
// it holds that this node may read, in every context (threadstore's `list`), and reading
// those. Only a member may read a circle's lanes and bodies, and the peer judges that by the
// key the transport authenticated, so each answers with this node's own circles and nothing
// else. A keeper (node/keeper.mjs), a member that stores, is a peer that always has the
// answer.

const CIRCLES = APP.protocols[0];
const LIST = 0, ACCEPT = 1, KICK = 2, BAN = 3, UNBAN = 4;
const OWNER_LIST = 3;
const KNOCK_BODY = 125, KNOCK_SIG = 3373, ED = 32;
const KNOCK_TTL = 7 * 24 * 3600;  // seconds
const MAX_KNOCKS = 32, SECRET = 16;
const DOMAIN_KNOCK = utf8Encode("circles-knock-v3\0"), DOMAIN_CODE = utf8Encode("circles-code-v1\0");
const OWNER = 2, ADMIN = 1;
const blobs = Blobs.open({ send: sendAs(CIRCLES, "blobs"), mayRead: (peer, ctx) => mayRead(peer, ctx) });
/** What each kind of post says, for its writer to know it by. */
const SAYS = ["the circle's name, code or admins", "let someone in", "removed someone",
  "banned someone", "lifted a ban"];
const store = Restore.open({
  blobs,
  describe: ({ kind, id, thread }) =>
    (id === toHex(thread) ? "started the circle" : SAYS[kind] ?? null),
  send: sendAs(CIRCLES, "threadstore"),
  names: personaNames(),
  mayRead: (peer, author, ctx) => mayRead(peer, ctx),
  onPush: (peer, ctx) => taken(peer, ctx),
});

// ---- what this node keeps beside the lanes and bodies -------------------------------------
// Threadstore keeps under t. and d., blobstore under x., xc. and xu.; beside them:
//   c.<circle>          the circle's owner id: a circle this node is in, or was
//   j.<circle>          this node's own knock, while it waits to be accepted
//   k.<circle>.<knock>  a knock a peer sent, [joiner's key 32][knock], while it waits
//   e.<id>              a local exclusion: an id this node serves nothing to, whatever any circle says

let circles = null;               // circle hex -> owner id
let excluded = new Set();         // id hex
// Moves when any circle's members change here, or the names do. It starts anywhere, so that
// an app holding the count from before this one restarted does not meet it again.
let version = Math.floor(Math.random() * 0x100000000);
const memo = new Map();           // circle hex -> state
let namesVersion = -1;
const verified = new Set();       // knock id hex whose signature checked

/** Read the index once: every caller waits on the same read, so none sees it half done. */
let indexed = null;
const loadIndex = () => (indexed ??= (async () => {
  const known = new Map();
  for (const k of await fs.list("c.")) known.set(k.slice(2), await fs.get(k));
  for (const k of await fs.list("e.")) excluded.add(k.slice(2));
  circles = known;
})());

const changed = () => { version = (version + 1) >>> 0; memo.clear(); };

/** Whether the names moved on: what was worked out from them goes, and `version` moves, so
 *  that an app holding a circle's keys takes them again after a member's key changed. */
async function namesChecked() {
  const nv = await store.names.version();
  if (nv === namesVersion) return;
  namesVersion = nv;
  verified.clear();
  changed();
}

// ---- what posts say -------------------------------------------------------------------------

function ids(r) {
  const out = [];
  for (let n = r.u16(); n > 0; n--) out.push(r.bytes(32).slice());
  return out;
}
const idList = (list) => concat([u16(list.length), ...list]);

function parseOwnerList(body) {
  try {
    if (!body || body[0] !== OWNER_LIST) return null;
    const r = new Reader(body);
    r.u8();
    const name = utf8Decode(r.bytes(r.u8()));
    return { name, admins: ids(r), secret: r.bytes(SECRET).slice() };
  } catch { return null; }
}
function ownerListBody(name, admins, secret) {
  // At most 64 bytes, cut before a character, not inside one.
  const all = utf8Encode(name);
  let end = Math.min(all.length, 64);
  while ((all[end] & 0xc0) === 0x80) end--;
  const n = all.slice(0, end);
  return concat([Uint8Array.of(OWNER_LIST, n.length), n, idList(admins), secret]);
}
/** A new code's secret: the hash of this node's signature over the time, which nobody
 *  without its key can guess. */
const newSecret = async () => (await sha256([await host.call("identity/sign-hybrid",
  [DOMAIN_CODE, utf8Encode(String(Date.now()) + Math.random())])])).slice(0, SECRET);
function parseKick(body) {
  try { const r = new Reader(body); return { target: r.bytes(32).slice(), knocks: ids(r), keep: ids(r) }; } catch { return null; }
}

// ---- bodies, as blobs --------------------------------------------------------------------------

/** Every post of `circle`'s thread held here, with its body as held: null for one not held. */
async function postsOf(circle) {
  const out = [];
  for (const writer of await store.authors(circle)) out.push(...(await store.posts(writer, circle, [circle])));
  for (const p of out) p.body = p.blen ? await blobs.get(circle, p.bodyHash) : EMPTY;
  return out;
}

/** Fetch from `peers` the bodies missing of `circle`'s posts, and keep them for good.
 *  Answers whether any came. */
async function fetchBodies(circle, peers) {
  const missing = new Map();
  for (const p of await postsOf(circle)) if (!p.body) missing.set(toHex(p.bodyHash), p.bodyHash);
  return missing.size > 0 && (await blobs.fetch(peers, circle, [...missing.values()], { pinned: true })).size > 0;
}

/** Keep the bodies of posts about to be written in `circle`, for good. */
async function keepBodies(circle, items) {
  for (const i of items) if (i.body && i.body.length) await blobs.keep(circle, await sha256([i.body]), i.body, true);
}

// ---- knocks ---------------------------------------------------------------------------------

/** A knock read, with its id, or null. */
async function parseKnock(bytes) {
  if (!bytes || bytes.length !== KNOCK_BODY + KNOCK_SIG || bytes[0] !== 3) return null;
  const body = bytes.subarray(0, KNOCK_BODY);
  return {
    bytes, body, sig: bytes.subarray(KNOCK_BODY), circle: body.slice(1, 33), joiner: body.slice(33, 65),
    ref: toHex(body.subarray(65, 73)), expires: readU32(body, 73), proof: body.slice(93),
    id: await sha256([body]),
  };
}

/** What a knock of `joiner` holds to prove it has the code with `secret`. */
const proofOf = (secret, joiner) => sha256([DOMAIN_CODE, secret, joiner]);
/** Whether a knock proves its joiner holds the circle's current code. */
const proven = async (k, state) =>
  !!state.secret && equal(k.proof, await proofOf(state.secret, k.joiner));

/** Whether a knock has not expired, nor says it lasts longer than a knock may, give or take
 *  ten minutes of clock. */
function fresh(k) {
  const left = k.expires - Math.floor(Date.now() / 1000);
  return left > 0 && left <= KNOCK_TTL + 600;
}

/** This node's knock on `circle`, with the code's `secret`, lasting `ttl` seconds, at most a
 *  week: a fresh one each time, so a knock made after a kick is not the one the kick named. */
async function makeKnock(circle, secret, ttl) {
  const me = await store.names.self();
  const nonce = (await sha256([me.key, circle, utf8Encode(String(Date.now()) + Math.random())])).subarray(0, 16);
  const expires = Math.floor(Date.now() / 1000) + Math.min(ttl, KNOCK_TTL);
  const body = concat([u8(3), circle, me.id, fromHex(me.ref), u32(expires), nonce,
    await proofOf(secret, me.id)]);
  return concat([body, await host.call("identity/sign-hybrid", [DOMAIN_KNOCK, body])]);
}

/** Whether a knock's joiner signs with its key still. A knock already accepted is checked as
 *  history; a new one is refused once that key is retired. */
async function knockCurrent(k, from = null) {
  for (const p of [...(from ? [from] : []), ...linked(), null]) {
    const ok = await store.names.admit(k.joiner, k.ref, p).catch(() => null);
    if (ok !== null) return ok === true;
  }
  return false;
}

/** Whether a knock is its joiner's: signed by the key of theirs it names. A key not known here
 *  is asked of `from`, then of the linked peers. With `live`, a knock expired or by a retired
 *  key is refused; an accepted one counts for good. */
async function knockValid(k, from = null, live = false) {
  if (live && !fresh(k)) return false;
  const h = toHex(k.id);
  if (verified.has(h)) return !live || (await knockCurrent(k, from));
  let key = await store.names.keyOf(k.joiner, k.ref).catch(() => null);
  for (const p of key ? [] : [...(from ? [from] : []), ...linked()]) {
    key = await store.names.keyOf(k.joiner, k.ref, p).catch(() => null);
    if (key) break;
  }
  if (!key) return false;
  if (live && !(await knockCurrent(k, from))) return false;
  const ok = await host.call("identity/verify-hybrid", [key.key.subarray(0, ED), key.key.subarray(ED), k.sig.subarray(0, 64), k.sig.subarray(64), DOMAIN_KNOCK, k.body]);
  if (ok[0] !== 1) return false;
  verified.add(h);
  return true;
}

// ---- membership ------------------------------------------------------------------------------

/** A circle's state (CIRCLES.md, The membership rule): its owner, name and admins, who is
 *  in, who is banned and which knocks are kicked, after local exclusions. */
async function circleState(circle) {
  const h = toHex(circle);
  await namesChecked();
  const hit = memo.get(h);
  if (hit) return hit;
  const owner = circles.get(h), at = version;
  const state = { circle, owner, name: "", named: [], admins: new Set(), members: new Map(), banned: new Map(), kicked: new Set(), knocks: new Map(), lists: null };
  if (!owner) return state;
  const o = toHex(owner);

  // What each writer said. Only the owner's newest list names the circle and its admins, and
  // each names the one it takes the place of.
  const lists = [], accepts = [], kicks = [], bans = [], unbans = [];
  for (const p of await postsOf(circle)) {
    const by = toHex(p.author);
    if (p.kind === LIST && by === o) {
      const l = parseOwnerList(p.body);
      if (l) lists.push({ ...l, id: p.id, parent: p.parent, link: p.link });
    } else if (p.kind === ACCEPT) {
      const k = await parseKnock(p.body);
      if (k && equal(k.circle, circle)) accepts.push({ by, post: toHex(p.id), k, joiner: toHex(k.joiner), knock: toHex(k.id) });
    } else if (p.kind === KICK) {
      const k = parseKick(p.body);
      if (k) kicks.push({ by, target: toHex(k.target), knocks: new Set(k.knocks.map(toHex)), keep: new Set(k.keep.map(toHex)) });
    } else if (p.kind === BAN) {
      const b = parseKick(p.body);
      if (b) bans.push({ by, target: toHex(b.target), knocks: new Set(b.knocks.map(toHex)), keep: new Set(b.keep.map(toHex)), link: toHex(p.link) });
    } else if (p.kind === UNBAN) {
      let knocks = [];
      try { if (p.body && p.body.length) knocks = ids(new Reader(p.body)); } catch {}
      unbans.push({ by, ban: toHex(p.parent.author) + toHex(p.parent.id), knocks: new Set(knocks.map(toHex)) });
    }
  }
  const list = state.lists = Threadstore.newest(lists);
  state.secret = list ? list.secret : null;
  state.name = list ? list.name : "";
  state.named = list ? list.admins.map(toHex) : [];
  // Only knocks their joiners signed count.
  const valid = [];
  for (const a of accepts) if (await knockValid(a.k)) { valid.push(a); state.knocks.set(a.knock, a.joiner); }
  const byAuthor = new Map();
  for (const a of valid) (byAuthor.get(a.by) ?? byAuthor.set(a.by, []).get(a.by)).push(a);

  /** Who is in, with ranks `rank(id hex)`: the owner, then whoever has a knock of their own
   *  accepted by someone in (or by someone removed, if the removal kept that accept), not
   *  named by a kick or ban that counts, and not banned. A kick or ban counts when its author
   *  ranks above its target, and a kick of its own author, a leave, unless the owner's; an
   *  unban, when it lifts a ban that counts and is the ban's own author's or a higher rank's.
   *  A ban lifted still voids the knocks it named, and the unban
   *  those it names, so the one banned is out until a new knock is accepted. */
  const evaluate = (rank) => {
    const leaves = kicks.filter((k) => k.by === k.target && k.by !== o);
    const kicking = [...kicks, ...bans].filter((k) => rank(k.by) > rank(k.target));
    kicking.push(...leaves);
    const banning = new Map(); // the bans that count, by the link an unban names
    for (const b of bans) if (rank(b.by) > rank(b.target)) banning.set(b.link, b);
    const lifts = (u, b = banning.get(u.ban)) => b && (u.by === b.by || rank(u.by) > rank(b.by));
    const unbanning = unbans.filter((u) => lifts(u));
    for (const u of unbanning) banning.delete(u.ban);
    const kicked = new Set([...kicking, ...unbanning].flatMap((k) => [...k.knocks]));
    const banned = new Map([...banning.values()].map((b) => [b.target, b.link]));
    const kept = new Set([...kicking, ...banning.values()].flatMap((r) => [...r.keep].map((id) => r.target + id)));
    // From the owner and the kept accepts' joiners, along the accepts of whoever is let in:
    // each accept is looked at once, however long a chain of them.
    const open = (a) => !banned.has(a.joiner) && !kicked.has(a.knock);
    const todo = [o, ...valid.filter((a) => open(a) && kept.has(a.by + a.post)).map((a) => a.joiner)];
    const inn = new Set();
    for (let x; (x = todo.pop()) !== undefined;) {
      if (inn.has(x)) continue;
      inn.add(x);
      for (const a of byAuthor.get(x) ?? []) if (open(a)) todo.push(a.joiner);
    }
    return { inn, kicked, banned };
  };
  // Admins first, by the owner's own kicks and bans alone, so whether one is an admin never
  // hangs on another admin. An admin the owner names must be in by a knock of its own.
  const first = evaluate((x) => (x === o ? OWNER : 0));
  for (const a of state.named) if (first.inn.has(a)) state.admins.add(a);
  const rank = (x) => (x === o ? OWNER : state.admins.has(x) ? ADMIN : 0);
  const { inn, kicked, banned } = evaluate(rank);
  state.kicked = kicked;
  state.banned = banned;
  state.rank = rank;
  const put = (x, role) => { if (!excluded.has(x)) state.members.set(x, { id: fromHex(x), role }); };
  put(o, "owner");
  for (const a of state.admins) put(a, "admin");
  for (const x of inn) if (!state.members.has(x)) put(x, "member");
  // Where something changed meanwhile, this may be from before it.
  if (at === version) memo.set(h, state);
  return state;
}

/** Whether `peer` (a peer key) may read the lanes of `circle`: it is a current key
 *  of a member. */
async function mayRead(peer, circle) {
  await loadIndex();
  if (circle.length !== 32 || !circles.has(toHex(circle))) return false;
  const id = await store.names.idOf(peer);
  return !!id && (await circleState(circle)).members.has(toHex(id));
}

/** Every member's current and retired peer keys, as names know them. A key not known here
 *  is asked of the linked members, once per change to the circle or to who is linked:
 *  whoever accepted the member had it, and it checks itself against the id. */
const asking = new Map();         // id hex -> { version, answer: Promise } of the last ask
async function keysOf(circle) {
  const state = await circleState(circle);
  const out = [];
  for (const m of state.members.values()) {
    let keys = await store.names.keys(m.id);
    if (keys.length === 0) {
      // One ask per id and change, which every caller in the meantime waits on.
      let a = asking.get(toHex(m.id));
      if (!a || a.version !== version) {
        a = { version, answer: (async () => {
          for (const p of linked()) if (await store.names.keyOf(m.id, null, p).catch(() => null)) return true;
          return false;
        })() };
        asking.set(toHex(m.id), a);
      }
      if (await a.answer) keys = await store.names.keys(m.id);
    }
    // A key may be there twice, once in the place of a device it retired.
    const peersOf = (current) => [...new Set(keys.filter((k) => k.current === current)
      .map((k) => toHex(k.key.subarray(0, 32))))];
    out.push({ ...m, keys: peersOf(true), retired: peersOf(false) });
  }
  return out;
}

// ---- sync ----------------------------------------------------------------------------------

/** The linked peers. One that does not run circles answers its requests with nothing, at once. */
const linked = () => context.linked.map(fromHex);

/** Each log and lane of `circle` held here, with its start and end, by `author.ref.thread`,
 *  "log" for the log. */
async function heldIn(circle) {
  const held = new Map(), at = (l, what) => `${toHex(l.author)}.${l.ref}.${what}`;
  for (const l of await store.logs(circle)) held.set(at(l, "log"), l);
  for (const l of await store.lanes(circle)) held.set(at(l, toHex(l.thread)), l);
  return held;
}

/** The circles `peer` lets this node read (threadstore's `list`), by hex, each with whether
 *  the peer holds more of it than this node: a log or lane that goes further, or further back,
 *  or one not held here. */
async function listedBy(peer) {
  const out = new Map(), held = new Map();
  for (const l of await store.list(peer, null).catch(() => [])) {
    if (l.context.length !== 32) continue;
    const h = toHex(l.context);
    if (!held.has(h)) held.set(h, await heldIn(l.context));
    const at = `${toHex(l.author)}.${l.ref}.${l.thread ? toHex(l.thread) : "log"}`;
    const here = held.get(h).get(at);
    // A tree not held is more, though empty: a new key's that started over with nothing.
    out.set(h, !!out.get(h) || !here || l.end > here.end || l.start < here.start);
  }
  return out;
}

/** Take from each of `peers` what is new of the circles it lets this node read, and the
 *  bodies missing: `only`, if given, else each circle the peer lists that it holds more of,
 *  which finds the circles not known here too. Such a circle is taken if this node turns out
 *  to be in it, which it can be only by a knock of its own. Answers whether anything moved. */
async function sync(peers, only = null) {
  let moved = false;
  for (const p of peers) {
    const of = only ? new Map([[toHex(only), true]]) : await listedBy(p);
    for (const [h, more] of of) {
      const circle = fromHex(h);
      const came = more && (await store.sync([p], circle, "all")).changed.length > 0;
      const bodies = await fetchBodies(circle, [p]);
      // Tried each time, as a key it goes by may not have been here before.
      const took = await adopt(circle);
      moved ||= came || bodies || took;
    }
  }
  if (moved) changed();
  return moved;
}

/** Get back this node's posts, from `peers` too (threadstore/restore.js): where its user has
 *  answered for them its key starts over, a circle of its own is known again by them, and the
 *  members are told. */
async function getBack(peers = [], all = peers) {
  for (const circle of await store.review(peers, all)) {
    changed();
    await adopt(circle);
    await fetchBodies(circle, await membersLinked(circle));
    changed();
    await tell(circle);
  }
}

/** A circle not known here, whose lanes are held: its owner is the writer with a post whose
 *  id is the circle id (only the owner can have started it), whatever time its posts claim,
 *  and this node takes it if it is a member. Answers whether it did. */
async function adopt(circle) {
  const h = toHex(circle);
  if (circles.has(h)) return false;
  let owner = null;
  for (const w of await store.authors(circle)) {
    const started = (await store.posts(w, circle, [circle])).some((p) => equal(p.id, circle));
    if (started) { owner = w; break; }
  }
  if (!owner) return false;
  circles.set(h, owner.slice());
  changed();
  const me = await store.names.self();
  if (!(await circleState(circle)).members.has(toHex(me.id))) {
    circles.delete(h);
    changed();
    return false;
  }
  await fs.put("c." + h, owner);
  await fs.delete("j." + h);
  changed();
  return true;
}

/** A peer says a circle's thread has something new: a circle this node knows, or one whose
 *  member just accepted it. */
async function taken(peer, circle) {
  await loadIndex();
  return circle.length === 32 && (await sync([peer], circle)) ? { changed: true } : null;
}

/** A knock a peer sent, its joiner or a member handing it on: kept for the view, with the
 *  joiner's key, while this node is a member of its circle and the knock is fresh and proves
 *  the code. One knock a joiner is kept, the one that lasts longest, and at most MAX_KNOCKS a
 *  circle, the first that came: so a leaked code fills a circle's knocks only until the owner
 *  makes a new one. Everything cheap is checked before the joiner's log and signature are.
 *  Answers whether it was kept. */
async function takeKnock(peer, bytes) {
  await loadIndex();
  const k = await parseKnock(bytes), h = k && toHex(k.circle), key = k && `k.${h}.${toHex(k.id)}`;
  if (!k || !circles.has(h) || !fresh(k) || (await fs.get(key))) return false;
  const me = await store.names.self();
  const state = await circleState(k.circle);
  if (!state.members.has(toHex(me.id)) || state.members.has(toHex(k.joiner))) return false;
  if (!(await proven(k, state))) return false;
  const sender = await store.names.idOf(peer).catch(() => null);
  if (!sender || !(equal(sender, k.joiner) || state.members.has(toHex(sender)))) return false;
  const held = await heldKnocks(h, state), same = held.find((o) => equal(o.k.joiner, k.joiner));
  if (same ? same.k.expires >= k.expires : held.length >= MAX_KNOCKS) return false;
  if (!(await knockValid(k, peer, true))) return false;
  const joiner = await store.names.keyOf(k.joiner, k.ref).catch(() => null);
  if (!joiner) return false;
  if (same) await fs.delete(`k.${h}.${toHex(same.k.id)}`);
  await fs.put(key, concat([joiner.key.subarray(0, ED), bytes]));
  return true;
}

/** The knocks held for circle `h` still waiting, each { from: the joiner's key, k }. One
 *  expired, voided, of an old code, or whose joiner is in, is dropped. */
async function heldKnocks(h, state) {
  const out = [];
  for (const key of await fs.list(`k.${h}.`)) {
    const kept = await fs.get(key), from = kept && kept.slice(0, 32), k = kept && (await parseKnock(kept.slice(32)));
    if (!k || state.members.has(toHex(k.joiner)) || state.kicked.has(toHex(k.id)) ||
      !(await proven(k, state)) || !(await knockValid(k, from, true))) { await fs.delete(key); continue; }
    out.push({ from, k });
  }
  return out;
}

/** How this app's own messages go to a peer: a knock, as its bytes, and an ask for knocks. */
const sendKnock = sendAs(CIRCLES, "knock"), sendKnocksAsk = sendAs(CIRCLES, "knocks");

/** Hand `peer` the knocks held here for the circles both are in, but those in `skip` (hex). */
async function handKnocks(peer, skip) {
  await loadIndex();
  const me = toHex((await store.names.self()).id), them = await store.names.idOf(peer).catch(() => null);
  for (const h of them ? circles.keys() : []) {
    const state = await circleState(fromHex(h));
    if (!state.members.has(me) || !state.members.has(toHex(them))) continue;
    for (const { k } of await heldKnocks(h, state)) {
      if (!skip.has(toHex(k.id))) await sendKnock(peer, k.bytes).catch(() => {});
    }
  }
}

/** Ask `peers` for the knocks they hold for the circles this node is in, naming those held
 *  here, which they do not send again. */
async function askKnocks(peers) {
  const held = (await fs.list("k.")).map((key) => key.slice(-64));
  await Promise.all(peers.map((p) => sendKnocksAsk(p, held).catch(() => {})));
}

/** This node's own knock on circle `h`, while it is fresh; dropped once it expires, or its key
 *  counts no more. */
async function waiting(h) {
  const k = await parseKnock(await fs.get("j." + h));
  if (k && fresh(k) && (await store.names.admit(k.joiner, k.ref)) !== false) return k;
  await fs.delete("j." + h);
  return null;
}

/** Send this node's waiting knocks to `peers`. A peer not in the circle drops it. A knock is
 *  dropped here once this node holds itself in. */
async function knockAt(peers) {
  const me = toHex((await store.names.self()).id);
  for (const key of await fs.list("j.")) {
    const h = key.slice(2);
    if (circles.has(h) && (await circleState(fromHex(h))).members.has(me)) { await fs.delete(key); continue; }
    const k = await waiting(h);
    if (k) await Promise.all(peers.map((p) => sendKnock(p, k.bytes).catch(() => {})));
  }
}


/** The linked members of `circle`, and `also`. */
async function membersLinked(circle, also = []) {
  const state = await circleState(circle);
  const out = [];
  for (const p of linked().concat(also)) {
    const id = await store.names.idOf(p, false);
    if (id && (state.members.has(toHex(id)) || also.some((a) => equal(a, p)))) out.push(p);
  }
  return out;
}

/** Tell the linked members, and `also`, that `circle` has something new. */
async function tell(circle, also = []) {
  await store.push(await membersLinked(circle, also), circle, [circle]);
}

// ---- changes, from this app's view -----------------------------------------------------------

async function createCircle(name) {
  const me = await store.names.self();
  const body = ownerListBody(name, [], await newSecret());
  const { context: circle } = await store.create({ kind: LIST, body });
  await keepBodies(circle, [{ body }]);
  circles.set(toHex(circle), me.id.slice());
  await fs.put("c." + toHex(circle), me.id);
  changed();
  return circle;
}

/** Ask to join `circle` with its code's `secret`: a fresh knock, lasting `ttl` seconds, kept
 *  until a member accepts it or it expires, and sent to every linked peer now and to each
 *  linked later. A node kicked is not told, since it may no longer read the circle, so it may
 *  knock on a circle it believes it is in: a member that holds it in drops the knock. */
async function knock(circle, secret, ttl) {
  const bytes = await makeKnock(circle, secret, ttl);
  await fs.put("j." + toHex(circle), bytes);
  await Promise.all(linked().map((p) => sendKnock(p, bytes).catch(() => {})));
}

/** Publish posts in this node's own lane of `circle`, and tell the members. */
async function write(circle, items, also = []) {
  await keepBodies(circle, items);
  await store.publish(circle, items.map((i) => ({ thread: circle, ...i })));
  changed();
  await tell(circle, also);
}

/** This node's id hex, and its rank in `state`. */
async function standing(state) {
  const me = toHex((await store.names.self()).id);
  return { me, rank: state.members.has(me) ? state.rank(me) : -1 };
}

async function accept(circle, knockId) {
  const state = await circleState(circle);
  if ((await standing(state)).rank < 0) throw new Error("circles: only a member accepts");
  const kept = await fs.get(`k.${toHex(circle)}.${knockId}`);
  if (!kept) throw new Error("circles: no such request");
  const from = kept.slice(0, 32), k = await parseKnock(kept.slice(32));
  if (!k || !(await proven(k, state)) || !(await knockValid(k, from, true))) {
    throw new Error("circles: that request does not check");
  }
  if (state.banned.has(toHex(k.joiner))) throw new Error("circles: that id is banned; an admin or the owner lifts the ban first");
  if (!state.members.has(toHex(k.joiner))) await write(circle, [{ kind: ACCEPT, body: k.bytes }], [from]);
  await fs.delete(`k.${toHex(circle)}.${knockId}`);
}

/** The knocks of `target` (id hex) accepted here. */
const knocksOf = (state, target) =>
  [...state.knocks].filter(([, joiner]) => joiner === target).map(([id]) => fromHex(id));
const kickBody = (target, knocks, keep) =>
  concat([fromHex(target), idList(knocks), idList(keep)]);

/** Kick or ban `target` (id hex): only from a rank above its own, or a plain member kicking
 *  itself to leave. Both name every knock of the target's accepted here, and keep the
 *  target's own accepts, so whom it let in stays. */
async function remove(circle, target, ban) {
  const state = await circleState(circle);
  const { me, rank } = await standing(state);
  const leave = target === me;
  if (leave && (ban || rank !== 0)) throw new Error("circles: only a plain member leaves");
  if (!leave && rank <= state.rank(target)) throw new Error("circles: only an admin removes a member, and only the owner an admin");
  if (ban && state.banned.has(target)) throw new Error("circles: banned already");
  const keep = [];
  for (const p of await store.posts(fromHex(target), circle)) if (p.kind === ACCEPT) keep.push(p.id);
  const body = kickBody(target, knocksOf(state, target), keep);
  await write(circle, [{ kind: ban ? BAN : KICK, body }]);
}

async function unban(circle, target) {
  const state = await circleState(circle);
  const link = state.banned.get(target);
  if (!link) throw new Error("circles: that id is not banned");
  const { me, rank } = await standing(state);
  const by = link.slice(0, 64);
  if (by !== me && rank <= state.rank(by)) throw new Error("circles: a ban is lifted by its author or the owner");
  // It voids every knock of the target's held here, as Matrix's unban leaves the user out: a
  // knock accepted while the ban stood, which the ban could not name, does not let them in.
  const body = idList(knocksOf(state, target));
  await write(circle, [{ kind: UNBAN, parent: fromHex(link), body }]);
}

/** The owner's whole list again, with one change: a new code, or an admin named or not. An
 *  admin named must be a member; whom one unnamed put out stays out, since the owner makes its
 *  kicks and bans again as its own. */
async function ownerEdit(circle, change) {
  const state = await circleState(circle);
  const { me } = await standing(state);
  if (me !== toHex(state.owner)) throw new Error("circles: only the owner makes a new code or an admin");
  let admins = state.named.slice(), secret = state.secret;
  const items = [];
  if (change.op === "code") secret = await newSecret();
  else if (change.on) {
    if (!state.members.has(change.id) || change.id === me) throw new Error("circles: only a member is made an admin");
    if (!admins.includes(change.id)) admins.push(change.id);
  } else {
    admins = admins.filter((a) => a !== change.id);
    // A ban it lifted is a kick now, with the knocks its unban voided: they still have to ask.
    const bans = new Set(state.banned.values());
    for (const p of (await postsOf(circle)).filter((p) => toHex(p.author) === change.id)) {
      const k = (p.kind === KICK || p.kind === BAN) && parseKick(p.body);
      const target = k && toHex(k.target);
      if (!k || state.rank(target) !== 0) continue;
      const voided = knocksOf(state, target).filter((id) => state.kicked.has(toHex(id)));
      const body = kickBody(target, [...k.knocks, ...voided], k.keep);
      items.push({ kind: bans.has(toHex(p.link)) ? BAN : KICK, body });
    }
  }
  items.unshift({ kind: LIST, parent: state.lists ? state.lists.link : undefined, body: ownerListBody(state.name, admins.map(fromHex), secret) });
  await write(circle, items);
}

// ---- the view ------------------------------------------------------------------------------

/** What the view draws: this node's id, its circles with their members, the requests to join
 *  waiting on each, the circles it asked to join, and the keys of the peers linked. */
async function snapshot() {
  await loadIndex();
  const me = await store.names.self();
  const mine = toHex(me.id);
  const out = { me: mine, circles: [], joining: [], linked: context.linked, excluded: [...excluded] };
  for (const h of circles.keys()) {
    const circle = fromHex(h);
    const state = await circleState(circle);
    const members = await keysOf(circle);
    const rank = state.members.has(mine) ? state.rank(mine) : -1;
    const requests = [];
    if (rank >= 0) {
      for (const { from, k } of await heldKnocks(h, state)) {
        requests.push({ knock: toHex(k.id), id: toHex(k.joiner), key: toHex(from), banned: state.banned.has(toHex(k.joiner)) });
      }
    }
    out.circles.push({
      id: h, owner: toHex(state.owner), name: state.name, rank, in: rank >= 0,
      code: state.secret ? h + toHex(state.secret) : null,
      banned: state.banned.has(mine), waiting: !!(await waiting(h)),
      members: members.map(({ id, role, keys, retired }) =>
        ({ id: toHex(id), role, rank: state.rank(toHex(id)), keys, retired })),
      bans: [...state.banned].map(([id, link]) => ({ id, by: link.slice(0, 64) })),
      requests,
    });
  }
  for (const key of await fs.list("j.")) {
    const h = key.slice(2);
    if (!circles.has(h) && (await waiting(h))) out.joining.push(h);
  }
  return out;
}

/** A render of the state, `{ type: "state", ... }`. */
const render = async () => ({ type: "state", ...(await snapshot()) });

const isId = (h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h);

/** A change the view asks for, or a catch-up; `state` is neither. */
async function act(ask) {
  await loadIndex();
  await getBack();
  /** The circle to change, once the members were asked for what is new there: a change goes by
   *  what is held, and this node may have lost posts, or its user's other devices made some. */
  const known = async () => {
    if (!isId(ask.circle) || !circles.has(ask.circle)) throw new Error("circles: not a circle this node knows");
    const circle = fromHex(ask.circle);
    await sync(await membersLinked(circle), circle);
    return circle;
  };
  const who = () => { if (!isId(ask.id)) throw new Error("circles: no such id"); return ask.id; };
  if (ask.op === "create") await tell(await createCircle(String(ask.name || "circle")));
  else if (ask.op === "knock") {
    const code = String(ask.code);
    if (!/^[0-9a-f]{96}$/.test(code)) throw new Error("circles: a circle's code is 96 hex digits");
    await knock(fromHex(code.slice(0, 64)), fromHex(code.slice(64)), ask.ttl ?? KNOCK_TTL);
  } else if (ask.op === "accept") await accept(await known(), String(ask.knock));
  else if (ask.op === "code") await ownerEdit(await known(), { op: "code" });
  else if (ask.op === "kick" || ask.op === "ban") {
    await remove(await known(), who(), ask.op === "ban");
  } else if (ask.op === "unban") await unban(await known(), who());
  else if (ask.op === "admin") {
    await ownerEdit(await known(), { op: "admin", id: who(), on: !!ask.on });
  } else if (ask.op === "exclude") {
    const k = who();
    if (ask.on) { excluded.add(k); await fs.put("e." + k, new Uint8Array(0)); }
    else { excluded.delete(k); await fs.delete("e." + k); }
    changed();
  } else if (ask.op === "refresh" || ask.op === "keep") {
    // `keep` is a keeper's call, made by its script: the same catch-up, from every linked peer.
    await knockAt(linked());                  // again, as one sent before may have been lost
    await sync(linked());
    await getBack(linked());
    await askKnocks(linked());
  }
}

/** The view's calls: `profiles`, the personas' nicks and pictures, or one answered with the
 *  state the view draws, after the change or the error. */
guest.view = async (request) => (request.op === "profiles"
  ? await answerView(request, async ({ ids }) => ({ profiles: await store.names.profiles(ids) }))
  : { ...(await answerView(request, act)), state: await snapshot() });

guest.defer = true;

/** Peers newly linked: hand them this node's waiting knocks, take the circles they say this
 *  node is in and it does not know, catch up on every circle from them, get back this node's own
 *  posts, and ask them for the knocks they hold. A key no peer knew is asked again, of them
 *  too. */
async function catchUp(met) {
  await loadIndex();
  if (met.length === 0) return await getBack([], linked());
  asking.clear();
  await knockAt(met);
  await sync(met);
  await getBack(met, linked());
  await askKnocks(met);
}
/** The last catch-up, which the service's `caughtUp` waits for. */
let catchingUp = Promise.resolve();
guest.context = (ctx, met) => (catchingUp = catchUp(met));

/** A peer's frame: a knock, an ask for knocks, or blobstore's or threadstore's. A
 *  request is answered with its reply; a knock kept, or a push that changed a circle, is a
 *  render for the view. */
guest.peer = async (caller, frame) => {
  const m = peerJson(frame);
  if (Array.isArray(m?.knocks)) {
    await handKnocks(caller, new Set(m.knocks)).catch(() => {});
    return null;
  }
  if (m?.knock) {
    return (await takeKnock(caller, m.knock).catch(() => false)) ? await render() : null;
  }
  if (m?.blobs) return await blobs.onFrame(caller, m.blobs);
  const r = m?.threadstore && (await store.onFrame(caller, m.threadstore));
  if (r instanceof Uint8Array) return r;
  return r && r.changed ? await render() : EMPTY;
};

// ---- the service ---------------------------------------------------------------------------

async function onApp(app, body) {
  globalThis.__deferred = true;
  await loadIndex();
  const ask = fromJson(body);
  if (ask.op === "version") {
    await namesChecked();
    return toJson(version);
  }
  if (ask.op === "circles" || ask.op === "members") await getBack();
  const me = toHex((await store.names.self()).id);
  if (ask.op === "circles") {
    if (ask.caughtUp) await catchingUp;
    const out = [];
    for (const h of circles.keys()) {
      const st = await circleState(fromHex(h));
      if (st.members.has(me)) out.push({ owner: toHex(st.owner), id: h, name: st.name });
    }
    return toJson(out);
  }
  const circle = isId(ask.circle) && circles.has(ask.circle) ? fromHex(ask.circle) : null;
  const ms = circle ? await keysOf(circle) : [];
  if (ask.op === "members") {
    return toJson(ms.map(({ id, keys, retired }) => ({ id: toHex(id), keys, retired })));
  }
  if (ask.op === "isMember") return toJson(ms.some((m) => m.keys.includes(ask.peer)));
  throw new Error("circles: no such call");
}
