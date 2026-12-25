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
/** Who is who, as persona has it. */
const names = personaNames();
const store = Restore.open({
  blobs,
  describe: (post, body) => saysOf(post, body),
  send: sendAs(FORUM, "threadstore"),
  names,
  mayRead,
  accepts: (author, ctx) => accepts(author, ctx),
  onPush: (peer, ctx, threads) => { hasNews(peer, ctx, threads); },
});
/** A circle's members, by context in hex, as of the circles service's version. */
const circleMembers = new Map();
/** Whether this node takes `author`'s posts in the space: in a circle, a member's only. */
async function accepts(author, ctx) {
  const s = spaceOf(ctx);
  if (!s) return false;
  if (s.kind === ROOM || equal(author, (await names.self()).id)) return true;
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
  if (equal(author, (await names.self()).id)) return true;
  if (await keepsAll(ctx)) return true;
  return !!(await fs.get(`kw.${toHex(ctx)}.${toHex(author)}`));
}

/** Sync `threads` of the space from `peers`, with every log, as that says when each post was
 *  signed: of one not held yet the last `tail` items, and of a lane too. Let go of what the
 *  posts that came delete, and answer the threads that changed, in hex. */
async function readPosts(ctx, peers, threads, tail) {
  const { changed } = await store.sync(peers, ctx, "logs", { threads, tail });
  const by = new Map();                 // author hex -> { author, threads: hex }
  for (const { author, thread } of changed) {
    const k = toHex(author);
    if (!by.has(k)) by.set(k, { author, threads: new Set() });
    by.get(k).threads.add(toHex(thread));
  }
  for (const { author, threads } of by.values()) await forget(ctx, author, threads);
  return new Set(changed.map((c) => toHex(c.thread)));
}
/** Read `threads` from `peers`, with their texts, before this node writes there. */
async function readFirst(ctx, peers, threads) {
  const changed = await readPosts(ctx, peers, threads, LOG_TAIL);
  const missing = changed.size ? await missingBodies(ctx, changed) : [];
  await blobs.fetch(peers, ctx, missing, { pinned: true });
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

/** Take `threads` (hex) of the space from `peer`: of each member's lane not held yet its
 *  newest PAGE posts, as the view opens a thread at its newest, or all where this node takes
 *  all, and then the threads' starts. Answers whether anything came. */
async function takeThreads(ctx, peer, threads) {
  const tail = (await isWhole(ctx)) ? 0 : PAGE;
  const { size } = await readPosts(ctx, [peer], threads.map(fromHex), tail);
  return (await readStarts(ctx, [peer], threads)) || size > 0;
}

/** The bodies missing of the posts held in `threads` (hex; null for every thread), every
 *  member's, as their hashes. Those here are held for good: a body lasts as long as its post
 *  is held here, and is held again where a deletion counts no more. A post deleted, or an edit
 *  of one, is left out. */
async function missingBodies(ctx, threads = null) {
  const missing = new Map();
  for (const posts of (await byThread(ctx, threads)).values()) {
    const dead = new Set(deletedIn(posts).map((d) => toHex(d.link)));
    for (const p of posts) {
      if (dead.has(toHex(p.link))) continue;
      if (!p.body) missing.set(toHex(p.bodyHash), p.bodyHash);
      else if (p.blen && !(await blobs.pinned(ctx, p.bodyHash))) await blobs.pin(ctx, p.bodyHash);
    }
  }
  return [...missing.values()];
}

/** The keys of the space's linked members, whom to read from and tell. */
const linkedKeys = async (ctx) => (await readersOf(ctx)).map((m) => m.key);

/** The threads held in the space, in hex: those with a lane of any member's here. */
const heldThreads = async (ctx) =>
  new Set((await store.lanes(ctx)).map((l) => toHex(l.thread)));

/** Whether this node takes all of the space, every log and lane from its start: one the user
 *  asked for all of, or a keeper's. */
const isWhole = async (ctx) => readAll.has(toHex(ctx)) || (await keepsAll(ctx));
/** Whether it takes all that `author` wrote there. */
const takesAll = async (ctx, author) => (await isWhole(ctx)) || (await keepsWhole(ctx, author));

/** The threads of the space to take, in hex: of those the logs held show a lane behind in,
 *  those held, each member's newest as its log has them, and every one of an author it takes
 *  all of, this node among them, so that a node that lost its own posts gets them back. */
async function threadsToTake(ctx) {
  const take = new Set(), held = await heldThreads(ctx);
  const seen = new Map(), all = new Map();
  for (const t of await store.threads(ctx)) {          // each author's newest first
    const who = toHex(t.author), th = toHex(t.thread), n = (seen.get(who) ?? 0) + 1;
    seen.set(who, n);
    if (t.held >= t.count) continue;
    if (!all.has(who)) all.set(who, await takesAll(ctx, t.author));
    if (held.has(th) || n <= NEWEST || all.get(who)) take.add(th);
  }
  return [...take];
}

/** Take the next page of older threads from `peer`: each member's NEWEST newest not held yet.
 *  A member's log held from past its start, whose part names fewer, is read back first.
 *  Answers whether anything came. */
async function olderThreads(ctx, peer) {
  for (;;) {
    const held = await heldThreads(ctx), fresh = new Map();   // author hex -> threads not held
    for (const t of await store.threads(ctx)) {               // each author's newest first
      const who = toHex(t.author), th = toHex(t.thread);
      if (!fresh.has(who)) fresh.set(who, new Set());
      if (!held.has(th)) fresh.get(who).add(th);
    }
    let back = false;
    for (const l of await store.logs(ctx)) {
      if (!l.start || (fresh.get(toHex(l.author))?.size ?? 0) >= NEWEST) continue;
      back = (await store.older(peer, l.author, ctx, null, LOG_TAIL).catch(() => 0)) > 0 || back;
    }
    if (back) continue;
    const take = new Set([...fresh.values()].flatMap((ths) => [...ths].slice(0, NEWEST)));
    return take.size > 0 && (await takeThreads(ctx, peer, [...take]));
  }
}

/** Whether the space has threads not taken here: the logs held show them, `all` being
 *  `store.threads`, or a log is held from past its start. */
async function hasOlder(ctx, all) {
  const held = new Set(all.filter((t) => t.held).map((t) => toHex(t.thread)));
  if (all.some((t) => !held.has(toHex(t.thread)))) return true;
  return (await store.logs(ctx)).some((l) => l.start > 0);
}

// ---- reading from a peer, as jobs (guest-lib/context.js) ---------------------------------------

/** Have `work()` done with `peer` in the space, after which the view draws it again if that
 *  answers that something came. */
const later = (peer, ctx, name, work) => todo(peer, `${toHex(ctx)} ${name}`,
  async () => ((await work()) ? { type: "changed", space: toHex(ctx) } : null));
/** The same with `list`, of hex or bytes, `n` at a time. */
function fewLater(peer, ctx, name, list, n, work) {
  for (let i = 0; i < list.length; i += n) {
    const few = list.slice(i, i + n), [first] = few;
    const which = typeof first === "string" ? first : toHex(first);
    later(peer, ctx, `${name} ${which}`, () => work(few));
  }
}

/** Catch up on the space from `peer`: the end of each member's log, which names its newest
 *  threads, then the lanes of those to take, and their texts. The log of an author this node
 *  takes all of is read back to its start, to know every thread, and so are their lanes. */
function readSpace(peer, ctx) {
  later(peer, ctx, "logs", async () => {
    await readPosts(ctx, [peer], [], (await isWhole(ctx)) ? 0 : LOG_TAIL);
    for (const l of await store.logs(ctx)) {
      if (l.start && (await takesAll(ctx, l.author))) logToStart(peer, ctx, l.author);
    }
    readShown(peer, ctx);
  });
}
/** Take from `peer` what the logs held show, and this node takes. */
function readShown(peer, ctx) {
  later(peer, ctx, "shown", async () => {
    readThreads(peer, ctx, await threadsToTake(ctx));
    const came = await readStarts(ctx, [peer], [...(await heldThreads(ctx))]);
    for (const l of await store.lanes(ctx)) {
      if (l.start && (await takesAll(ctx, l.author))) laneToStart(peer, ctx, l);
    }
    return (await readTexts(peer, ctx)) && came;
  });
}
/** Read the log of `author` back to its start, an answer at a time, and take what each
 *  shows. */
function logToStart(peer, ctx, author) {
  later(peer, ctx, `log ${toHex(author)}`, async () => {
    if (!(await store.older(peer, author, ctx, null, ALL))) return;
    logToStart(peer, ctx, author);
    readShown(peer, ctx);
  });
}
/** The same of the lane `l`, and the texts. */
function laneToStart(peer, ctx, l) {
  later(peer, ctx, `lane ${toHex(l.author)}.${l.ref}.${toHex(l.thread)}`, async () => {
    if (!(await laneBack(ctx, [peer], l, ALL))) return false;
    laneToStart(peer, ctx, l);
    return await readTexts(peer, ctx, [toHex(l.thread)]);
  });
}
/** Take `threads` (hex) of the space from `peer`, NEWEST of them at a time, and then their
 *  texts. */
function readThreads(peer, ctx, threads) {
  fewLater(peer, ctx, "thread", threads, NEWEST, async (few) => {
    const came = await takeThreads(ctx, peer, few);
    return (await readTexts(peer, ctx, few)) && came;
  });
}
/** Take from `peer` the texts missing in `threads` (hex; null for all), a page at a time, and
 *  the images they show that this node keeps for others, as many as fit in one answer. Answers
 *  whether none is missing, so that there is nothing to wait for. */
async function readTexts(peer, ctx, threads = null) {
  const from = (few) => blobs.fetch([peer], ctx, few, { pinned: true });
  const images = () => later(peer, ctx, "images", async () => {
    const { lacking } = await keptImages(ctx);
    fewLater(peer, ctx, "image", lacking, 4, async (few) => { await from(few); });
  });
  const missing = await missingBodies(ctx, threads);
  fewLater(peer, ctx, "text", missing, PAGE, async (few) => {
    const came = (await from(few)).size > 0;
    if (came) images();
    return came;
  });
  if (!missing.length) images();
  return !missing.length;
}
/** A peer says threads of a space have something new, or with none named, that its author has
 *  started over there. A keeper takes no room's. */
function hasNews(peer, ctx, threads) {
  if (!spaceOf(ctx)) return;
  const named = threads.map(toHex);
  later(peer, ctx, `news ${named}`, async () => {
    if ((ctx[0] === ROOM && (await keeping())) || !(await amIn(ctx))) return false;
    if (!threads.length) return readSpace(peer, ctx);
    const { size } = await readPosts(ctx, [peer], threads, 0);
    return size > 0 && (await readTexts(peer, ctx, named));
  });
}

/** Persona's part (guest-lib/persona-restore.js), with `peers` too. Where this node signed
 *  posts of its user's again, the members are told. */
async function getBack(peers = [], all = peers) {
  for (const ctx of await store.review(peers, all)) {
    const { id } = await names.self(), members = await linkedKeys(ctx);
    const threads = new Set((await store.posts(id, ctx)).map((p) => toHex(p.thread)));
    await forget(ctx, id, threads);
    for (const peer of members) await readTexts(peer, ctx, threads);
    await store.push(members, ctx, []);
  }
}

/** The spaces shared with each peer, which are read from it once they are: peer hex ->
 *  context, in hex -> whose posts are taken there; and as of which version of the circles that
 *  was looked at. */
const shared = new Map(), asOf = new Map();
guest.linked = (peer) => {
  shared.delete(toHex(peer));
  asOf.delete(toHex(peer));
  todo(peer, "get back", () => getBack([peer], linked()));
};
/** Catch up on the spaces shared with `peer` that were not before, as Circles may have taken
 *  one, and on circles with others in them than then, whose posts were refused. */
guest.look = async (peer) => {
  const hex = toHex(peer), version = await circles({ op: "version" });
  if (asOf.get(hex) === version) return;
  asOf.set(hex, version);
  const before = shared.get(hex), now = new Map();
  for (const { kind, context: space } of await spaces()) {
    if (kind === "room" && (await keeping())) continue;
    const ctx = fromHex(space), members = await membersOf(ctx);
    if (!members.some((m) => m.key && equal(m.key, peer))) continue;
    now.set(space, kind === "room" ? "" : members.map((m) => toHex(m.id)).sort().join());
    if (before?.get(space) !== now.get(space)) readSpace(peer, ctx);
  }
  shared.set(hex, now);
};
/** The rooms may have changed. And Persona may be another now, or start knowing nothing of what
 *  this app found, so it is told. */
guest.context = async () => {
  asOf.clear();
  if (await names.moved()) for (const peer of linked()) guest.linked(peer);
  await getBack();
};

/** Tell the space's linked members that `thread` has something new. */
async function tell(ctx, thread) {
  await store.push(await linkedKeys(ctx), ctx, [thread]);
}
