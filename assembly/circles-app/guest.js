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
//   ban      a kick, and no knock counts until the ban is lifted, by its author or the owner,
//            who kicks instead.
//   make     the owner makes a member an admin, or unmakes one. A kick unmakes one too.
//
// Each of these names those before it about the same person, so the end of that chain says
// whether they are in, whoever signed what first (`judge`).
//
// app.json puts in front of it: guest-lib/net.js and base.js, guest-lib/persona-names.js,
// threadstore's driver (`Threadstore`), blobstore's (`Blobs`) and guest-lib/context.js (the
// context and the entrypoints), whose every entrypoint it defers, as it does its own onApp.
//
// Posts, all in the thread whose id is the circle id (ids are 32 bytes, a link is the
// author's id and the post's id):
//   LIST    owner only, newest counts: [4][name length u8][name utf8][secret 16]
//   ACCEPT  [knock][id ..]
//   KICK    [target 32][n u16][id ..][m u16][target's accept post id ..]
//   BAN, MAKE and UNMAKE, the last two the owner's only, the same as a kick
// `id` are the changes about the same person that it comes after.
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
const LIST = 0, ACCEPT = 1, KICK = 2, BAN = 3, MAKE = 4, UNMAKE = 5;
const OWNER_LIST = 4;
const KNOCK_BODY = 125, KNOCK_SIG = 3373;
const KNOCK_TTL = 7 * 24 * 3600;  // seconds
const MAX_KNOCKS = 32, SECRET = 16, MAX_NAMES = 64;
const DOMAIN_KNOCK = utf8Encode("circles-knock-v3\0"), DOMAIN_CODE = utf8Encode("circles-code-v1\0");
const OWNER = 2, ADMIN = 1;
const blobs = Blobs.open({ send: sendAs(CIRCLES, "blobs"), mayRead });
/** What each kind of post says, for its writer to know it by. */
const SAYS = ["the circle's name or code", "let someone in", "removed someone, or lifted a ban",
  "banned someone", "made someone an admin", "unmade an admin"];
const store = Restore.open({
  blobs,
  describe: ({ kind, id, thread }) =>
    (id === toHex(thread) ? "started the circle" : SAYS[kind] ?? null),
  send: sendAs(CIRCLES, "threadstore"),
  names: personaNames(),
  mayRead,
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
    return { name, secret: r.bytes(SECRET).slice() };
  } catch { return null; }
}
function ownerListBody(name, secret) {
  // At most 64 bytes, cut before a character, not inside one.
  const all = utf8Encode(name);
  let end = Math.min(all.length, 64);
  while ((all[end] & 0xc0) === 0x80) end--;
  const n = all.slice(0, end);
  return concat([Uint8Array.of(OWNER_LIST, n.length), n, secret]);
}
/** A new code's secret: the hash of this node's signature over the time, which nobody
 *  without its key can guess. */
const newSecret = async () => (await sha256([await host.call("identity/sign-hybrid",
  [DOMAIN_CODE, utf8Encode(String(Date.now()) + Math.random())])])).slice(0, SECRET);
/** What an accept, a kick, a ban, a making or an unmaking says: { about, names, knock: its id or
 *  keep }, ids in hex, or null. Only a knock for `circle` that its joiner signed counts. */
async function parseChange(circle, kind, body) {
  if (kind === ACCEPT) {
    const end = KNOCK_BODY + KNOCK_SIG, k = await parseKnock(body?.subarray(0, end));
    if (!k || !equal(k.circle, circle) || !(await knockValid(k))) return null;
    const names = toHex(body.subarray(end)).match(/.{64}/g) ?? [];
    return { about: toHex(k.joiner), names, knock: toHex(k.id) };
  }
  try {
    const r = new Reader(body), about = toHex(r.bytes(32));
    return { about, names: ids(r).map(toHex), keep: ids(r).map(toHex) };
  } catch { return null; }
}

// ---- bodies, as blobs --------------------------------------------------------------------------

/** Every post of `circle`'s thread held here, with its body as held: null for one not held. */
async function postsOf(circle) {
  const out = await store.posts(null, circle, [circle]);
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
  if (!(await signedBy(key.key, k.sig, [DOMAIN_KNOCK, k.body]))) return false;
  verified.add(h);
  return true;
}

// ---- membership ------------------------------------------------------------------------------

/** Who is in, by the owner `o` and the `changes`, each { id, by, kind, about, names, knock or
 *  keep } with ids in hex, `names` those of the changes it comes after (CIRCLES.md, The
 *  membership rule):
 *    counts     the changes that count
 *    rank(x)    x's rank
 *    ends(x)    the changes about x that count and still stand
 *    is(x)      by those, "in", "left", "banned" or "out"
 *    tips(x)    what the next change about x names */
function judge(o, changes) {
  const per = (what) => {
    const out = new Map();
    for (const c of changes) (out.get(c[what]) ?? out.set(c[what], []).get(c[what])).push(c);
    return out;
  };
  const byId = new Map(changes.map((c) => [c.id, c])), about = per("about"), signed = per("by");
  const [before, next] = [1, 2].map(() => new Map(changes.map((c) => [c, []])));
  for (const c of changes) {
    for (const b of new Set(c.names.map((id) => byId.get(id)))) {
      if (b?.about !== c.about) continue;
      before.get(c).push(b);
      next.get(b).push(c);
    }
  }
  /** All that comes before one in `list`, or after. */
  const reach = (list, step = before) => {
    const out = new Set(list.flatMap((c) => step.get(c)));
    for (const c of out) for (const b of step.get(c)) out.add(b);
    return out;
  };
  const leaves = (c) => c.kind === KICK && c.by === c.about;
  const removes = (c) => (c.kind === KICK || c.kind === BAN) && c.by !== c.about;

  // The owner's last word on someone says whether they are an admin.
  const words = new Map([...about].map(([x, all]) => {
    const own = all.filter((c) => c.by === o), old = reach(own);
    return [x, own.filter((c) => !old.has(c))];
  }));
  const rank = (x) => {
    const said = (words.get(x) ?? []).map((c) => c.kind);
    if (x === o) return OWNER;
    return said.includes(MAKE) && said.every((k) => k === MAKE || k === ACCEPT) ? ADMIN : 0;
  };
  // An admin's kick or ban counts if it comes after that word: at once, the owner's wins.
  const counts = new Set(changes.filter((c) => leaves(c) || c.kind >= MAKE)), kept = new Set();
  for (const [x, all] of about) {
    const heard = words.get(x).map((w) => reach([w], next));
    for (const c of all.filter(removes)) {
      if (c.by !== o && (rank(c.by) <= rank(x) || !heard.every((h) => h.has(c)))) continue;
      counts.add(c);
      for (const id of c.keep) kept.add(id);
    }
  }

  const ends = (x) => {
    const all = (about.get(x) ?? []).filter((c) => counts.has(c));
    // Only an accept or another removal ends a removal, and a ban its author's or the owner's.
    const firm = all.filter((c) => c.kind === ACCEPT || removes(c));
    const [any, past] = [reach(all), reach(firm)];
    return all.filter((c) => {
      if (c.kind !== BAN) return !(c.kind === KICK ? past : any).has(c);
      return !reach(firm.filter((d) => d.by === c.by || d.by === o)).has(c);
    });
  };
  const is = (x) => {
    if (x === o) return "in";
    const out = ends(x).filter((c) => c.kind === KICK || c.kind === BAN);
    if (out.some((c) => c.kind === BAN)) return "banned";
    const asked = (about.get(x) ?? []).some((c) => c.kind === ACCEPT && counts.has(c));
    if (!asked || !out.every(leaves)) return "out";
    return out.length ? "left" : "in";
  };
  const tips = (x) => {
    const at = ends(x), all = [...(words.get(x) ?? []), ...at.filter(removes), ...at];
    return [...new Set(all)].slice(0, MAX_NAMES);
  };

  // A knock lets its joiner in once: accepts of it after another count for nothing.
  const spent = new Set();
  for (const [knock, list] of per("knock")) {
    for (const c of knock ? reach(list, next) : []) if (c.knock === knock) spent.add(c);
  }
  // Accepts count from the owner's and those kept on, along those of whoever is in or has left.
  const met = new Set([o]);
  const accept = (list) => {
    const some = list.filter((a) => a.kind === ACCEPT && !spent.has(a));
    for (const a of some) counts.add(a);
    for (const x of new Set(some.map((a) => a.about))) {
      if (["in", "left"].includes(is(x))) met.add(x);
    }
  };
  accept(changes.filter((c) => kept.has(c.id)));
  for (const x of met) accept(signed.get(x) ?? []);
  return { counts, rank, ends, is, tips };
}

/** A circle's state: its owner, name and secret, the knocks `used`, what `judge` says, and its
 *  members, after local exclusions. */
async function circleState(circle) {
  const h = toHex(circle);
  await namesChecked();
  const hit = memo.get(h);
  if (hit) return hit;
  const owner = circles.get(h), at = version, members = new Map();
  if (!owner) return { circle, owner, members };
  const o = toHex(owner), lists = [], changes = [];
  for (const p of await postsOf(circle)) {
    const c = { id: toHex(p.id), by: toHex(p.author), kind: p.kind };
    if (c.by !== o && (p.kind === LIST || p.kind >= MAKE)) continue;
    const says = p.kind === LIST ? parseOwnerList(p.body)
      : await parseChange(circle, p.kind, p.body);
    if (says) (p.kind === LIST ? lists : changes).push({ ...p, ...c, ...says });
  }
  // The owner's newest list names the circle: each names the one it takes the place of.
  const list = Threadstore.newest(lists), judged = judge(o, changes);
  const { rank, is, counts } = judged;
  for (const x of new Set([o, ...changes.map((c) => c.about)])) {
    if (is(x) !== "in" || excluded.has(x)) continue;
    members.set(x, { id: fromHex(x), role: ["member", "admin", "owner"][rank(x)] });
  }
  const state = { circle, owner, name: list?.name ?? "", secret: list?.secret ?? null, list,
    members, used: new Set([...counts].map((c) => c.knock)), ...judged };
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

/** Persona's part (guest-lib/persona-restore.js), with `peers` too. Where this node signed
 *  posts of its user's again, a circle of theirs is known by them, and the members are told.
 *  */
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
  const first = (await store.posts(null, circle, [circle])).find((p) => equal(p.id, circle));
  if (!first) return false;
  circles.set(h, first.author);
  changed();
  const me = await store.names.self();
  if (!(await circleState(circle)).members.has(toHex(me.id))) {
    circles.delete(h);
    changed();
    return false;
  }
  await fs.put("c." + h, first.author);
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
    if (!k || state.members.has(toHex(k.joiner)) ||
      state.used.has(toHex(k.id)) || !(await proven(k, state)) ||
      !(await knockValid(k, from, true))) {
      await fs.delete(key);
      continue;
    }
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
  const body = ownerListBody(name, await newSecret());
  const { context: circle } = await store.create({ kind: LIST, body });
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
  const joiner = toHex(k.joiner), is = state.is(joiner);
  if (is === "banned") throw new Error("circles: that id is banned; lift the ban first");
  const body = concat([k.bytes, ...state.tips(joiner).map((c) => fromHex(c.id))]);
  if (is !== "in") await write(circle, [{ kind: ACCEPT, body }], [from]);
  await fs.delete(`k.${toHex(circle)}.${knockId}`);
}

/** A change about `target` (id hex), but for an accept, after all there is about it. A removal
 *  keeps whom it let in. */
function change(state, kind, target) {
  const own = (c) => kind <= BAN && c.kind === ACCEPT && c.by === target;
  const list = (all) => idList(all.map((c) => fromHex(c.id)));
  const names = list(state.tips(target)), keep = list([...state.counts].filter(own));
  return { kind, body: concat([fromHex(target), names, keep]) };
}
/** Whoever is out by the word of `admin`, put out by the owner's, who is about to unmake it. */
function takenOver(state, admin) {
  const by = (c) => c.by === admin && c.about !== admin && c.kind !== ACCEPT;
  const out = [...state.counts].filter((c) => by(c) && state.ends(c.about).includes(c));
  return [...new Set(out.map((c) => c.about))].map((x) =>
    change(state, state.is(x) === "banned" ? BAN : KICK, x));
}

/** Kick or ban `target` (id hex): only from a rank above its own, or a plain member kicking
 *  itself to leave. An admin is unmade by it too. */
async function remove(circle, target, kind) {
  const state = await circleState(circle);
  const { me, rank } = await standing(state);
  const leave = target === me, admin = state.rank(target) === ADMIN;
  if (leave && (kind === BAN || rank !== 0)) throw new Error("circles: only a plain member leaves");
  if (!leave && rank <= state.rank(target)) throw new Error("circles: only an admin removes a member, and only the owner an admin");
  if (state.is(target) === "banned") throw new Error("circles: banned already");
  await write(circle, [...(admin ? takenOver(state, target) : []), change(state, kind, target)]);
}

/** Lift a ban, by a kick after it: whoever was banned still has to ask. */
async function unban(circle, target) {
  const state = await circleState(circle), bans = state.ends(target).filter((c) => c.kind === BAN);
  if (!bans.length) throw new Error("circles: that id is not banned");
  const { me, rank } = await standing(state);
  if (rank !== OWNER && !bans.some((c) => c.by === me)) throw new Error("circles: a ban is lifted by its author or the owner");
  await write(circle, [change(state, KICK, target)]);
}

/** The owner makes a new code, or makes the member `id` an admin, or unmakes it. */
async function ownerEdit(circle, { op, id, on }) {
  const state = await circleState(circle), { me } = await standing(state);
  if (me !== toHex(state.owner)) throw new Error("circles: only the owner makes a new code or an admin");
  if (op === "code") {
    const body = ownerListBody(state.name, await newSecret());
    return await write(circle, [{ kind: LIST, parent: state.list?.link, body }]);
  }
  if (!state.members.has(id) || id === me) throw new Error("circles: only a member is made an admin");
  if (on === (state.rank(id) === ADMIN)) return;
  await write(circle, on ? [change(state, MAKE, id)]
    : [...takenOver(state, id), change(state, UNMAKE, id)]);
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
        requests.push({ knock: toHex(k.id), id: toHex(k.joiner), key: toHex(from), banned: state.is(toHex(k.joiner)) === "banned" });
      }
    }
    out.circles.push({
      id: h, owner: toHex(state.owner), name: state.name, rank, in: rank >= 0,
      code: state.secret ? h + toHex(state.secret) : null,
      banned: state.is(mine) === "banned", waiting: !!(await waiting(h)),
      members: members.map(({ id, role, keys, retired }) =>
        ({ id: toHex(id), role, rank: state.rank(toHex(id)), keys, retired })),
      bans: [...state.counts].filter((c) => c.kind === BAN && state.ends(c.about).includes(c))
        .map((c) => ({ id: c.about, by: c.by })),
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

/** A change the view asks for, or a catch-up; `state` is neither. */
async function act(ask) {
  await loadIndex();
  if (ask.op === "state") await getBack();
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
    await remove(await known(), who(), ask.op === "ban" ? BAN : KICK);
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
 *  node is in and it does not know, catch up on every circle from them, do persona's part, and
 *  ask them for the knocks they hold. A key no peer knew is asked again, of them too. */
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
  if (ask.op === "isMember") {
    return toJson(!!circle && (await mayRead(fromHex(ask.peer), circle)));
  }
  if (ask.op === "members") {
    const ms = circle ? await keysOf(circle) : [];
    return toJson(ms.map(({ id, keys, retired }) => ({ id: toHex(id), keys, retired })));
  }
  throw new Error("circles: no such call");
}
