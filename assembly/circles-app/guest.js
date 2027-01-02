// Circles' guest: shared members, one thread per circle (CIRCLES.md).
//
// A circle is one threadstore thread, whose id is the circle id: the id of the owner's first
// post. The circle id is the thread's context too, so each writer's lane is signed for that
// circle alone. Each device of a writer's persona writes in a tree of its own, and the posts
// in all of them count, as far as persona says of one that is retired. A post names its body
// by hash, and the bodies are blobs (blobstore), fetched after each sync, kept for good for
// the circle and served to its members. Who is in is a function of every post in every
// writer's lane, by ranks as Matrix has power levels: the owner, the admins it names, and
// members. So every node syncs "all" of its circles, which reads back a lane held from past
// its start: that would leave posts out.
//
//   join     a joiner signs a knock, good for a week, that proves it holds the circle's code,
//            and sends it to the members it reaches, who hand it on to members that ask.
//            Nobody is in without a knock of their own. A member keeps one knock a joiner,
//            and at most 32 a circle; the owner makes a new code to void a leaked one.
//   accept   any member accepts a knock, by a post carrying it.
//   kick     out, until a new knock is accepted. An admin kicks members; the owner anyone.
//            A member that kicks itself leaves; an admin is unmade first, and the owner stays.
//   ban      a kick, and no knock counts until an admin or the owner lifts it, by a kick.
//   make     the owner makes a member an admin, or unmakes one. A kick unmakes one too.
//
// Each of these names those before it about the same person, so the end of that chain says
// whether they are in, whoever signed what first (rule.js).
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
// The service other apps read, at `guest.app`, in JSON with ids and keys in hex:
//   { op: "circles" }                  → [{ owner, id, name, asking }], the circles this node is
//                                        in, and how many ask to join each
//   { op: "members", circle }          → [{ id, keys: [current peer key], retired: [key] }]
//   { op: "isMember", circle, peer }   → true | false
//   { op: "version" }                  → n, which moves whenever any circle's members change
// Changes are this app's own: its view's, at onHost. No app call reaches one.
//
// A node that lost what it held learns its circles again by asking each peer it links to what
// it holds that this node may read, in every context (threadstore's `list`), and reading
// those. Only a member may read a circle's lanes and bodies, and the peer judges that by the
// key the transport authenticated, so each answers with this node's own circles and nothing
// else. A keeper (keeper-app), a member that stores, is a peer that always has the
// answer.

const CIRCLES = APP.protocols[0];
const OWNER_LIST = 4;
const KNOCK_BODY = 125, KNOCK_SIG = 3373;
const KNOCK_TTL = 7 * 24 * 3600;  // seconds
const MAX_KNOCKS = 32, SECRET = 16;
const DOMAIN_KNOCK = utf8Encode("circles-knock-v3\0"), DOMAIN_CODE = utf8Encode("circles-code-v1\0");
const blobs = Blobs.open({ send: sendAs(CIRCLES, "blobs"), mayRead });
/** Who is who, as persona has it. */
const names = personaNames();
/** This node's persona, by its id in hex. */
const myId = async () => toHex((await names.self()).id);
/** What each kind of post says, for its writer to know it by. */
const SAYS = ["the circle's name or code", "let someone in", "removed someone, or lifted a ban",
  "banned someone", "made someone an admin", "unmade an admin"];
const store = Restore.open({
  blobs,
  describe: ({ kind, id, thread }) =>
    (id === toHex(thread) ? "started the circle" : SAYS[kind] ?? null),
  send: sendAs(CIRCLES, "threadstore"),
  names,
  mayRead,
});
const sendNews = sendAs(CIRCLES, "news");
const news = News.open({ send: sendNews,
  members: (circle, also) => membersLinked(circle, also) });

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
const verified = new Set();       // the hash of each knock whose signature checked, in hex

/** Read the index once, so that nobody sees it half done. */
const loadIndex = once(async () => {
  const known = new Map();
  for (const k of await fs.list("c.")) known.set(k.slice(2), await fs.get(k));
  for (const k of await fs.list("e.")) excluded.add(k.slice(2));
  circles = known;
});

const changed = () => { version = (version + 1) >>> 0; memo.clear(); };

/** Whether the names moved on: what was worked out from them goes, and `version` moves, so
 *  that an app holding a circle's keys takes them again after a member's key changed. */
async function namesChecked() {
  const nv = await names.version();
  if (nv === namesVersion) return;
  namesVersion = nv;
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
/** What a change says, as its post's body. An accept's has the knock, whole, in front. */
const bodyOf = ({ kind, about, names, keep }, knock) => (kind === ACCEPT
  ? concat([knock, ...names.map(fromHex)])
  : concat([fromHex(about), idList(names.map(fromHex)), idList(keep.map(fromHex))]));
/** What an accept, a kick, a ban, a making or an unmaking says: { about, names, knock: its id or
 *  keep }, ids in hex, or null. Only a knock for `circle` that its joiner signed counts. One
 *  whose joiner's key is not known here goes to `lacks`. */
async function parseChange(circle, kind, body, lacks) {
  if (kind === ACCEPT) {
    const end = KNOCK_BODY + KNOCK_SIG, k = await parseKnock(body.subarray(0, end));
    if (!k || !equal(k.circle, circle)) return null;
    const valid = await knockValid(k);
    if (valid === null) lacks.push(k.joiner);
    if (!valid) return null;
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

/** Get from `peer` the bodies missing of `circle`'s posts, and keep them for good. Answers
 *  whether any came. */
async function fetchBodies(circle, peer) {
  const missing = new Map();
  for (const p of await postsOf(circle)) if (!p.body) missing.set(toHex(p.bodyHash), p.bodyHash);
  const got = await blobs.fetch([peer], circle, [...missing.values()], { pinned: true });
  return got.size > 0;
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
  const me = await names.self();
  const nonce = (await sha256([me.key, circle, utf8Encode(String(Date.now()) + Math.random())])).subarray(0, 16);
  const expires = Math.floor(Date.now() / 1000) + Math.min(ttl, KNOCK_TTL);
  const body = concat([u8(3), circle, me.id, fromHex(me.ref), u32(expires), nonce,
    await proofOf(secret, me.id)]);
  return concat([body, await host.call("identity/sign-hybrid", [DOMAIN_KNOCK, body])]);
}

/** Whether a knock is its joiner's: signed by the key of theirs it names, or null where that
 *  is not known here. */
async function knockValid(k) {
  const key = await names.keyOf(k.joiner, k.ref);
  if (!key) return null;
  const h = toHex(await sha256([k.bytes]));
  if (!verified.has(h) && !(await signedBy(key.key, k.sig, [DOMAIN_KNOCK, k.body]))) return false;
  verified.add(h);
  return true;
}
/** Whether a knock may be accepted now: a valid one, not expired, by a key in use. One
 *  accepted counts for good. */
const knockLives = async (k) => fresh(k) && (await names.admit(k.joiner, k.ref)) === true
  && (await knockValid(k)) === true;

// ---- membership ------------------------------------------------------------------------------

/** A circle's state: its owner, name and secret, what `judge` says, and its members, after local
 *  exclusions. */
async function circleState(circle) {
  const h = toHex(circle);
  await namesChecked();
  const hit = memo.get(h), at = version;
  if (hit) return hit;
  if (!circles.has(h)) return { circle, owner: undefined, members: new Map() };
  const state = await stateBy(circle, circles.get(h));
  // Where something changed meanwhile, this may be from before it.
  if (at === version) memo.set(h, state);
  return state;
}
/** The same for a circle of `owner`'s, by the posts held and the keys known here: nobody is
 *  asked for more. What it could not go by is in `lacks`: the hashes of the `bodies`, and the
 *  personas whose `keys`, are not here. So who is in may change once they are. */
async function stateBy(circle, owner) {
  const members = new Map(), lacks = { bodies: [], keys: [] };
  const o = toHex(owner), lists = [], changes = [];
  for (const p of await postsOf(circle)) {
    const c = { id: toHex(p.id), by: toHex(p.author), kind: p.kind };
    if (c.by !== o && (p.kind === LIST || p.kind >= MAKE)) continue;
    if (!p.body) {
      lacks.bodies.push(p.bodyHash);
      continue;
    }
    const says = p.kind === LIST ? parseOwnerList(p.body)
      : await parseChange(circle, p.kind, p.body, lacks.keys);
    if (says) (p.kind === LIST ? lists : changes).push({ ...p, ...c, ...says });
  }
  // The owner's newest list names the circle: each names the one it takes the place of.
  const list = Threadstore.newest(lists), judged = judge(o, changes);
  const { rank, is, out } = judged;
  for (const x of new Set([o, ...out.keys()])) {
    if (is(x) !== "in" || excluded.has(x)) continue;
    members.set(x, { id: fromHex(x), role: ["member", "admin", "owner"][rank(x)] });
  }
  return { circle, owner, name: list?.name ?? "", secret: list?.secret ?? null, list,
    members, lacks, ...judged };
}

/** Whether `peer` (a peer key) may read the lanes of `circle`: it is a current key
 *  of a member. */
async function mayRead(peer, circle) {
  await loadIndex();
  if (circle.length !== 32 || !circles.has(toHex(circle))) return false;
  const id = await names.idOf(peer);
  return !!id && (await circleState(circle)).members.has(toHex(id));
}

/** Every member's current and retired peer keys, as names know them. */
async function keysOf(circle) {
  const out = [];
  for (const m of (await circleState(circle)).members.values()) {
    const keys = await names.keys(m.id);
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
    out.set(h, !!out.get(h) || !here || l.end > here.end || l.start < here.start);
  }
  return out;
}

/** Take from `peer` what is new of `circle`, unless it has no `more`, and the texts and keys
 *  that are missing. It is passed on, as the peer has it in the news it `told`, if any.
 *  Answers whether anything moved. */
async function read(peer, circle, more = true, told) {
  const before = await membersLinked(circle);
  const came = more && (await store.sync([peer], circle, "all")).changed.length > 0;
  if (came) news.took(peer, circle, told);
  const bodies = await fetchBodies(circle, peer);
  if (bodies) news.took(peer, circle, told);
  if (came || bodies) changed();
  const keys = await fetchKeys(circle, peer), adopted = await adopt(circle);
  // One now known to be in may have asked before, and was refused.
  for (const p of await membersLinked(circle)) {
    if (before.some((b) => equal(b, p))) continue;
    await sendNews(p, { context: circle, threads: [circle], told: [] }).catch(() => {});
  }
  return adopted || came || bodies || keys;
}
/** The same as a job, after which the view sees how the circles are then. With no `more` it is
 *  another job, so that it never takes the place of one that has. */
const readLater = (peer, circle, more = true, told = undefined) =>
  todo(peer, `${more ? "read" : "fill"} ${toHex(circle)}`, async () => {
    await loadIndex();
    return (await read(peer, circle, more, told)) ? await render() : null;
  });

/** Persona's part (guest-lib/persona-restore.js), with `peers` too. A circle where other posts
 *  count now is read again, and its members are told. */
async function getBack(peers = [], all = peers) {
  const back = await store.review(peers, all);
  if (back.length) changed();
  for (const circle of back) {
    for (const peer of linked()) readLater(peer, circle);
    await tell(circle);
  }
  return back.length > 0;
}

/** The state of `circle` by what is here, also of one not known: its owner is then the writer
 *  with a post whose id is the circle id (only the owner can have started it), whatever time its
 *  posts claim. Null while that is not here. */
async function stateHere(circle) {
  if (circles.has(toHex(circle))) return await circleState(circle);
  const posts = await store.posts(null, circle, [circle]);
  const first = posts.find((p) => equal(p.id, circle));
  return first ? await stateBy(circle, first.author) : null;
}
/** Get from `peer` the keys that `circle` lacks. Answers whether any came. */
async function fetchKeys(circle, peer) {
  const lacking = async () => (await stateHere(circle))?.lacks.keys ?? [];
  const had = await lacking();
  if (!had.length) return false;
  await names.fetch(had, peer);
  return (await lacking()).length < had.length;
}
/** Take a circle not known here if this node is in it, which it can be only by a knock of its
 *  own. Answers whether it did. */
async function adopt(circle) {
  const h = toHex(circle), state = circles.has(h) ? null : await stateHere(circle);
  if (!state?.members.has(await myId())) return false;
  circles.set(h, state.owner);
  await fs.put("c." + h, state.owner);
  await fs.delete("j." + h);
  changed();
  return true;
}

/** A knock a peer sent, its joiner or a member handing it on, judged once its circle is read
 *  from that peer, who may have said just before that the joiner is out: kept for the view,
 *  with the joiner's key, while this node is a member of its circle and the knock is fresh and
 *  proves the code. One knock a joiner is kept, the one that lasts longest, and at most
 *  MAX_KNOCKS a circle, the first that came: so a leaked code fills a circle's knocks only
 *  until the owner makes a new one. Everything cheap is checked before the joiner's log and
 *  signature are. Answers whether it was kept. */
async function takeKnock(peer, bytes) {
  await loadIndex();
  const k = await parseKnock(bytes), h = k && toHex(k.circle), key = k && `k.${h}.${toHex(k.id)}`;
  if (!k || !circles.has(h) || !fresh(k) || (await fs.get(key))) return false;
  await read(peer, k.circle);
  const state = await circleState(k.circle);
  if (!state.members.has(await myId()) || state.members.has(toHex(k.joiner))) return false;
  if (!(await proven(k, state))) return false;
  const sender = await names.idOf(peer).catch(() => null);
  if (!sender || !(equal(sender, k.joiner) || state.members.has(toHex(sender)))) return false;
  const held = await heldKnocks(h, state), same = held.find((o) => equal(o.k.joiner, k.joiner));
  if (same ? same.k.expires >= k.expires : held.length >= MAX_KNOCKS) return false;
  await names.fetch([k.joiner], peer);
  if (!(await knockLives(k))) return false;
  const joiner = await names.keyOf(k.joiner, k.ref);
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
      state.used(toHex(k.joiner)).has(toHex(k.id)) || !(await proven(k, state)) ||
      !(await knockLives(k))) {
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
  const me = await myId(), them = await names.idOf(peer).catch(() => null);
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
  if (k && fresh(k) && (await names.admit(k.joiner, k.ref)) !== false) return k;
  await fs.delete("j." + h);
  return null;
}

/** Send this node's waiting knocks to `peers`. A peer not in the circle drops it. A knock is
 *  dropped here once this node holds itself in. */
async function knockAt(peers) {
  const me = await myId();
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
    const id = await names.idOf(p, false);
    if (id && (state.members.has(toHex(id)) || also.some((a) => equal(a, p)))) out.push(p);
  }
  return out;
}

/** Tell the linked members, and `also`, that `circle` has something new. */
const tell = (circle, also = []) => news.tell(circle, [circle], [], also);

// ---- changes, from this app's view -----------------------------------------------------------

async function createCircle(name) {
  const me = await names.self();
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

async function accept(circle, knockId) {
  const state = await circleState(circle);
  const kept = await fs.get(`k.${toHex(circle)}.${knockId}`);
  if (!kept) throw new Error("circles: no such request");
  const from = kept.slice(0, 32), k = await parseKnock(kept.slice(32));
  if (!k || !(await proven(k, state)) || !(await knockLives(k))) {
    throw new Error("circles: that request does not check");
  }
  const [accepted] = changesOf(state, await myId(), "accept", toHex(k.joiner));
  if (accepted) await write(circle, [{ kind: ACCEPT, body: bodyOf(accepted, k.bytes) }], [from]);
  await fs.delete(`k.${toHex(circle)}.${knockId}`);
}

/** Do `what` to `x` (id hex), as the rule has it (rule.js). */
async function changeCircle(circle, what, x) {
  const changes = changesOf(await circleState(circle), await myId(), what, x);
  if (changes.length) await write(circle, changes.map((c) => ({ kind: c.kind, body: bodyOf(c) })));
}
/** The owner makes a new code. */
async function newCode(circle) {
  const state = await circleState(circle);
  if (toHex(state.owner) !== await myId()) throw new Error("circles: only the owner makes a new code");
  const body = ownerListBody(state.name, await newSecret());
  await write(circle, [{ kind: LIST, parent: state.list?.link, body }]);
}

// ---- the view ------------------------------------------------------------------------------

/** What the view draws: this node's id, its circles with their members, the requests to join
 *  waiting on each, the circles it asked to join, and the keys of the peers linked; and
 *  whether its persona has a `phrase`. */
async function snapshot() {
  await loadIndex();
  const { id, phrase } = await names.self(), mine = toHex(id);
  const out = { me: mine, phrase, circles: [], joining: [], linked: context.linked,
    excluded: [...excluded] };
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
      lacks: state.lacks.bodies.length + state.lacks.keys.length,
      banned: state.is(mine) === "banned", waiting: !!(await waiting(h)),
      members: members.map(({ id, role, keys, retired }) =>
        ({ id: toHex(id), role, rank: state.rank(toHex(id)), keys, retired })),
      bans: [...state.out].filter(([id]) => state.is(id) === "banned")
        .map(([id, last]) => ({ id, by: last.find((c) => c.kind === BAN).by })),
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
    await eachPeer(await membersLinked(circle), (peer) => read(peer, circle));
    return circle;
  };
  const who = () => { if (!isId(ask.id)) throw new Error("circles: no such id"); return ask.id; };
  if (ask.op === "create") await tell(await createCircle(String(ask.name || "circle")));
  else if (ask.op === "knock") {
    const code = String(ask.code);
    if (!/^[0-9a-f]{96}$/.test(code)) throw new Error("circles: a circle's code is 96 hex digits");
    await knock(fromHex(code.slice(0, 64)), fromHex(code.slice(64)), ask.ttl ?? KNOCK_TTL);
  } else if (ask.op === "accept") await accept(await known(), String(ask.knock));
  else if (ask.op === "code") await newCode(await known());
  else if (["kick", "ban", "unban"].includes(ask.op)) await changeCircle(await known(), ask.op, who());
  else if (ask.op === "admin") await changeCircle(await known(), ask.on ? "make" : "unmake", who());
  else if (ask.op === "exclude") {
    const k = who();
    if (ask.on) { excluded.add(k); await fs.put("e." + k, new Uint8Array(0)); }
    else { excluded.delete(k); await fs.delete("e." + k); }
    changed();
  } else if (ask.op === "refresh") {
    // A knock is sent again, as one sent before may have been lost.
    for (const peer of linked()) guest.linked(peer);
  }
}

/** The view's calls: `profiles`, the personas' nicks and pictures, or one answered with the
 *  state the view draws, after the change or the error. */
guest.view = async (request) => (request.op === "profiles"
  ? await answerView(request, async ({ ids }) => ({ profiles: await names.profiles(ids) }))
  : { ...(await answerView(request, act)), state: await snapshot() });

guest.defer = true;

/** What there is to do with a peer newly linked: hand it this node's waiting knocks, take the
 *  circles it says this node is in and it does not know, catch up on every circle, do
 *  persona's part, and ask it for the knocks it holds. */
guest.linked = (peer) => {
  todo(peer, "meet", async () => {
    await loadIndex();
    await knockAt([peer]);
    for (const [h, more] of await listedBy(peer)) readLater(peer, fromHex(h), more);
    todo(peer, "get back", async () => ((await getBack([peer], linked())) ? await render() : null));
    todo(peer, "ask", () => askKnocks([peer]));
  });
};
guest.look = (peer) => news.pass(peer);
guest.wake = () => news.wake();
/** Persona may be another now, or start knowing nothing of what this app found, so it is told. */
guest.context = async () => {
  await loadIndex();
  if (await names.moved()) for (const peer of linked()) guest.linked(peer);
  await getBack();
};

/** A peer's frame: a knock, an ask for knocks, news, or blobstore's or threadstore's. A
 *  request is answered with its reply; what the others speak of is done as a job. */
guest.peer = async (caller, frame) => {
  const m = peerJson(frame);
  if (Array.isArray(m?.knocks)) {
    todo(caller, "hand", () => handKnocks(caller, new Set(m.knocks)));
    return null;
  }
  if (m?.knock) {
    const job = async () => ((await takeKnock(caller, m.knock)) ? await render() : null);
    todo(caller, `knock ${toHex(await sha256([m.knock]))}`, job);
    return null;
  }
  if (m?.news?.context.length === 32) {
    news.heard(caller, m.news);
    readLater(caller, m.news.context, true, m.news);
  }
  if (m?.blobs) return await blobs.onFrame(caller, m.blobs);
  const r = m?.threadstore && (await store.onFrame(caller, m.threadstore));
  return r instanceof Uint8Array ? r : null;
};

// ---- the service ---------------------------------------------------------------------------

guest.app = async (ask) => {
  await loadIndex();
  if (ask.op === "version") {
    await namesChecked();
    return version;
  }
  const me = await myId();
  if (ask.op === "circles") {
    const out = [];
    for (const h of circles.keys()) {
      const st = await circleState(fromHex(h));
      if (!st.members.has(me)) continue;
      const knocks = await heldKnocks(h, st);
      const asking = knocks.filter(({ k }) => st.is(toHex(k.joiner)) !== "banned").length;
      out.push({ owner: toHex(st.owner), id: h, name: st.name, asking });
    }
    return out;
  }
  const circle = isId(ask.circle) && circles.has(ask.circle) ? fromHex(ask.circle) : null;
  if (ask.op === "isMember") {
    return !!circle && (await mayRead(fromHex(ask.peer), circle));
  }
  if (ask.op === "members") {
    const ms = circle ? await keysOf(circle) : [];
    return ms.map(({ id, keys, retired }) => ({ id: toHex(id), keys, retired }));
  }
  throw new Error("circles: no such call");
};
