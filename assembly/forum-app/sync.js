// Forum's sync: the stores, which threads of a space this node takes, and catching up with
// the members linked: their posts, then the bodies those name.

const FORUM = APP.protocols[0];

/** How many of each member's newest threads in a space are taken, and at each page back, until
 *  all are asked for; and how many updates of a member's log are read, first and at each page
 *  back, to know of them. */
const NEWEST = 10, LOG_TAIL = 256;
/** More than any log or lane has: all of it. */
const ALL = 0xffffffff;
/** The spaces, in hex, taken whole. */
const readAll = new Set();

/** Whether this node keeps circle spaces for their members: `keeper`, in its fs, once
 *  `keep` is called. */
let keeper = null;
async function keeping() {
  if (keeper === null) keeper = !!(await fs.get("keeper"));
  return keeper;
}
/** Whether this node keeps all of the space, every log and lane from its start: a circle's,
 *  on a keeper. */
const keepsAll = async (ctx) => ctx[0] === CIRCLE && (await keeping());

/** Bodies and images: blobs of a space, served to whoever may read it. */
const blobs = Blobs.open({ send: sendAs(FORUM, "blobs"), mayRead });
const store = Restore.open({
  blobs,
  describe: (post, body) => saysOf(post, body),
  send: sendAs(FORUM, "threadstore"),
  names: personaNames(),
  mayRead,
  accepts: (author, ctx) => accepts(author, ctx),
  onPush: (peer, ctx, threads) => taken(peer, ctx, threads),
});
/** A circle's members, by context in hex, as of the circles service's version. */
const circleMembers = new Map();
/** Whether this node takes `author`'s posts in the space: in a circle, a member's only. */
async function accepts(author, ctx) {
  const s = spaceOf(ctx);
  if (!s) return false;
  if (s.kind === ROOM || equal(author, (await store.names.self()).id)) return true;
  const version = await circles({ op: "version" });
  let known = circleMembers.get(toHex(ctx));
  if (!known || known.version !== version) {
    known = { version, ids: new Set((await membersOf(ctx)).map((m) => toHex(m.id))) };
    circleMembers.set(toHex(ctx), known);
  }
  return known.ids.has(toHex(author));
}

/** Whether this node keeps `author`'s posts in the space for others, and the images they
 *  show: its own, every member's of a circle on a keeper, and one a member chose to keep
 *  (`keepWhole`, `kw.<context>.<author>`). */
async function keepsWhole(ctx, author) {
  if (equal(author, (await store.names.self()).id)) return true;
  if (await keepsAll(ctx)) return true;
  return !!(await fs.get(`kw.${toHex(ctx)}.${toHex(author)}`));
}

/** Sync `what` of the space from `peers`, as the store has it, let go of what the posts that
 *  came delete, and fetch the bodies of the threads that changed. Answers whether anything came. */
async function read(ctx, peers, what, options) {
  const { changed } = await store.sync(peers, ctx, what, options);
  const by = new Map();                 // author hex -> { author, threads: hex }
  for (const { author, thread } of changed) {
    const k = toHex(author);
    if (!by.has(k)) by.set(k, { author, threads: new Set() });
    by.get(k).threads.add(toHex(thread));
  }
  for (const { author, threads } of by.values()) await forget(ctx, author, threads);
  if (changed.length) await fetchBodies(ctx, peers, new Set(changed.map((c) => toHex(c.thread))));
  return changed.length > 0;
}

/** Read lane `l` back by up to `n` posts, from the first of `peers` that has them, and let go of
 *  what they delete: how many came. */
async function laneBack(ctx, peers, l, n) {
  for (const p of peers) {
    const got = await store.older(p, l.author, ctx, l.thread, n).catch(() => 0);
    if (!got) continue;
    await forget(ctx, l.author, [toHex(l.thread)]);
    return got;
  }
  return 0;
}

/** Read back lanes of `threads` (hex) held from past their start: until a thread's start is held,
 *  as its title is in it, and then its author's, which may have changed it. Answers whether
 *  anything came. */
async function readStarts(ctx, peers, threads) {
  let came = false;
  for (const l of await store.lanes(ctx)) {
    const th = toHex(l.thread);
    if (!l.start || !threads.includes(th)) continue;
    const start = (await byThread(ctx, [th])).get(th).find(isStart);
    if (start && !equal(start.author, l.author)) continue;
    while (await laneBack(ctx, peers, l, ALL)) came = true;
  }
  return came;
}

/** Take `threads` (hex) of the space from `peers`: of each member's lane not held yet, its
 *  newest PAGE posts, as the view opens a thread at its newest, and then the threads' starts.
 *  Answers whether anything came. */
async function takeThreads(ctx, peers, threads) {
  const came = await read(ctx, peers, threads.map(fromHex), { tail: PAGE });
  return (await readStarts(ctx, peers, threads)) || came;
}

/** Take a page more of `thread` (hex) from the members linked: PAGE posts before those held of
 *  each member's lane, with their bodies. */
async function olderPosts(ctx, thread) {
  const peers = await linkedKeys(ctx);
  for (const l of await store.lanes(ctx)) {
    if (l.start && toHex(l.thread) === thread) await laneBack(ctx, peers, l, PAGE);
  }
  await fetchBodies(ctx, peers, new Set([thread]));
}

/** Fetch from `peers` the bodies missing of the posts held in `threads` (hex; null for every
 *  thread), every member's, and keep them for good: a body lasts as long as its post is held
 *  here, and is held again where a deletion counts no more. A post deleted, or an edit of one,
 *  is not asked for. Answers how many came. */
async function fetchBodies(ctx, peers, threads = null) {
  const missing = new Map();
  for (const posts of (await byThread(ctx, threads)).values()) {
    const dead = new Set(deletedIn(posts).map((d) => toHex(d.link)));
    for (const p of posts) {
      if (dead.has(toHex(p.link))) continue;
      if (!p.body) missing.set(toHex(p.bodyHash), p.bodyHash);
      else if (p.blen && !(await blobs.pinned(ctx, p.bodyHash))) await blobs.pin(ctx, p.bodyHash);
    }
  }
  return missing.size ? (await blobs.fetch(peers, ctx, [...missing.values()], { pinned: true })).size : 0;
}

/** The keys of the space's linked members, whom to read from and tell. */
const linkedKeys = async (ctx) => (await readersOf(ctx)).map((m) => m.key);

/** The threads held in the space, in hex: those with a lane of any member's here. */
const heldThreads = async (ctx) =>
  new Set((await store.lanes(ctx)).map((l) => toHex(l.thread)));

/** The threads of the space to take, in hex: those in `wanted`, and of those the logs held
 *  show a lane behind in, those held, each member's newest as its log has them, and every
 *  one of an author kept here, this node among them, so that a node that lost its own posts
 *  gets them back. The logs were just read, so a thread they show nothing new in is not
 *  asked for. */
async function threadsToTake(ctx, wanted) {
  const take = new Set(wanted), held = await heldThreads(ctx);
  const seen = new Map(), keeps = new Map();
  for (const t of await store.threads(ctx)) {          // each author's newest first
    const who = toHex(t.author), th = toHex(t.thread), n = (seen.get(who) ?? 0) + 1;
    seen.set(who, n);
    if (t.held >= t.count) continue;
    if (!keeps.has(who)) keeps.set(who, await keepsWhole(ctx, t.author));
    if (held.has(th) || n <= NEWEST || keeps.get(who)) take.add(th);
  }
  return [...take];
}

/** Take the next page of older threads from `peers` (by default every member linked): each
 *  member's NEWEST newest not held yet. A member's log held from past its start, whose part
 *  names fewer, is read back first. Answers whether anything came. */
async function olderThreads(ctx, peers = null) {
  const sources = peers ?? (await linkedKeys(ctx));
  const backOne = async (author) => {
    for (const p of sources) {
      if (await store.older(p, author, ctx, null, LOG_TAIL).catch(() => 0)) return true;
    }
    return false;
  };
  for (;;) {
    const held = await heldThreads(ctx), fresh = new Map();   // author hex -> threads not held
    for (const t of await store.threads(ctx)) {               // each author's newest first
      const who = toHex(t.author), th = toHex(t.thread);
      if (!fresh.has(who)) fresh.set(who, new Set());
      if (!held.has(th)) fresh.get(who).add(th);
    }
    const short = new Map();
    for (const l of await store.logs(ctx)) {
      const who = toHex(l.author);
      if (l.start && (fresh.get(who)?.size ?? 0) < NEWEST) short.set(who, l.author);
    }
    let back = false;
    for (const author of short.values()) back = (await backOne(author)) || back;
    if (back) continue;
    const take = new Set([...fresh.values()].flatMap((ths) => [...ths].slice(0, NEWEST)));
    return take.size > 0 && (await takeThreads(ctx, sources, [...take]));
  }
}

/** Whether the space has threads not taken here: the logs held show them, `all` being
 *  `store.threads`, or a log is held from past its start. */
async function hasOlder(ctx, all) {
  const held = new Set(all.filter((t) => t.held).map((t) => toHex(t.thread)));
  if (all.some((t) => !held.has(toHex(t.thread)))) return true;
  return (await store.logs(ctx)).some((l) => l.start > 0);
}

/** Catch up on the space from `peers` (by default every member linked), and on the threads
 *  named in `wanted` (hex) too: first the end of each member's log, which names its newest
 *  threads, then the lanes of those to take. A space read whole, or kept by a keeper, takes
 *  every log and every lane they show instead. Bodies missing are asked for again, of the
 *  threads `bodies` names (hex), by default those wanted where some are named, else of all.
 *  Answers whether anything came. */
async function catchUp(ctx, options = {}) {
  const { peers = null, wanted = [], bodies = wanted.length ? wanted : null } = options;
  const sources = peers ?? (await linkedKeys(ctx));
  const whole = (await keepsAll(ctx)) || readAll.has(toHex(ctx));
  let came = false, back = 0;
  if (whole) came = await read(ctx, sources, "all");
  else {
    const logs = await store.sync(sources, ctx, "logs", { tail: LOG_TAIL });
    came = logs.changed.length > 0;
    // The log of an author kept here is read back to its start, to know every thread.
    for (const author of await store.authors(ctx)) {
      if (!(await keepsWhole(ctx, author))) continue;
      for (const p of sources) {
        while (await store.older(p, author, ctx, null, ALL).catch(() => 0)) back++;
      }
    }
    const threads = await threadsToTake(ctx, wanted);
    came = (threads.length > 0 && (await takeThreads(ctx, sources, threads))) || came;
    // And so are their lanes, which are held for whoever lost them.
    for (const l of await store.lanes(ctx)) {
      if (!l.start || !(await keepsWhole(ctx, l.author))) continue;
      while (await laneBack(ctx, sources, l, ALL)) back++;
    }
  }
  // Any body still missing, whose fetch failed before, or of posts read back: asked again, in
  // the threads `bodies` names alone, unless something was read back.
  const retry = back ? null : bodies && new Set(bodies);
  if ((await fetchBodies(ctx, sources, retry)) > 0) came = true;
  return came || back > 0;
}

/** A peer says threads of a space have something new, or with none named, that its author has
 *  started over there. A keeper takes no room's. */
async function taken(peer, ctx, threads) {
  const s = spaceOf(ctx);
  if (!s || (s.kind === ROOM && (await keeping())) || !(await amIn(ctx))) return null;
  const came = threads.length ? await read(ctx, [peer], "logs", { threads })
    : await catchUp(ctx, { peers: [peer] });
  return came ? { changed: toHex(ctx) } : null;
}

/** Persona's part (guest-lib/persona-restore.js), with `peers` too. Where this node signed
 *  posts of its user's again, the members are told. */
async function getBack(peers = [], all = peers) {
  for (const ctx of await store.review(peers, all)) {
    const { id } = await store.names.self(), members = await linkedKeys(ctx);
    const threads = new Set((await store.posts(id, ctx)).map((p) => toHex(p.thread)));
    await forget(ctx, id, threads);
    await fetchBodies(ctx, members, threads);
    await store.push(members, ctx, []);
  }
}

/** Peers newly linked: do persona's part, and catch up on the spaces shared with them, the
 *  circles they just gave back among them. */
guest.context = async (_, met) => {
  const peers = await store.names.meets(met);
  await getBack(peers, linked());
  if (peers.length === 0) return;
  const keeps = await keeping();
  for (const sp of await spaces(true)) {
    if (keeps && sp.kind === "room") continue;
    const ctx = fromHex(sp.context), members = await membersOf(ctx);
    const shared = peers.filter((p) => members.some((m) => m.key && equal(m.key, p)));
    if (shared.length) await catchUp(ctx, { peers: shared });
  }
};

/** Tell the space's linked members that `thread` has something new. */
async function tell(ctx, thread) {
  await store.push(await linkedKeys(ctx), ctx, [thread]);
}
