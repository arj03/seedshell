// Forum's sync: the stores, which threads of a space this node takes, and catching up with
// the members linked: their posts, then the bodies those name.

const FORUM = APP.protocols[0];

/** How many of each member's newest threads in a space are taken, and at each page back, until
 *  all are asked for; and how many updates of a member's log are read, first and at each page
 *  back, to know of them. */
const NEWEST = 10, LOG_TAIL = 256;
/** More than any log or lane has: all of it. */
const ALL = 0xffffffff;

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
});
const sendNews = sendAs(FORUM, "news");
const news = News.open({ send: sendNews, members: (ctx) => linkedKeys(ctx) });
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

// ---- what this node keeps, and what it takes ---------------------------------------------------
// To keep someone's posts is to hold them with the images they show, for whoever needs them back.
// To take all of something is to read every log and lane of it from its start: what this node
// keeps, and what the user asked for all of. Of the rest it takes the newest.

/** Whether this node keeps circle spaces for their members: `keeper`, in its fs, once
 *  `keep` is called. */
let keeper = null;
async function keeping() {
  if (keeper === null) keeper = !!(await fs.get("keeper"));
  return keeper;
}
/** Whether it keeps the whole space: a circle's, on a keeper. */
const keepsSpace = async (ctx) => ctx[0] === CIRCLE && (await keeping());
/** Whether it keeps `author`'s posts there: its own, all in a space it keeps, and those of one
 *  the user chose to keep (`keepWhole`, `kw.<context>.<author>`). */
async function keepsAuthor(ctx, author) {
  if (equal(author, (await names.self()).id)) return true;
  if (await keepsSpace(ctx)) return true;
  return !!(await fs.get(`kw.${toHex(ctx)}.${toHex(author)}`));
}

/** The spaces, in hex, the user asked for all of (`all`), until this app starts again. */
const askedAll = new Set();
/** Whether it takes all of the space. */
const takesSpace = async (ctx) => askedAll.has(toHex(ctx)) || (await keepsSpace(ctx));
/** Whether it takes all that `author` wrote there. */
const takesAuthor = async (ctx, author) =>
  (await takesSpace(ctx)) || (await keepsAuthor(ctx, author));

// ---- reading from peers, at once ---------------------------------------------------------------

/** Of each peer, by its key in hex, the spaces, in hex, this node has asked to read from it
 *  since it was linked, and whether it let it, as last asked. One that did tells of what it
 *  has taken since. */
const readFrom = new Map();
/** Whether `peer` let this node read nothing of the space, as last asked. */
const refuses = (peer, ctx) => readFrom.get(toHex(peer))?.get(toHex(ctx)) === false;
/** How many members are linked, and whether they all refuse this node their circle: it may
 *  have been removed, or they know less than it, or have no forum. */
async function reach(ctx) {
  const peers = await linkedKeys(ctx);
  const refused = ctx[0] === CIRCLE && peers.length > 0 && peers.every((p) => refuses(p, ctx));
  return { linked: peers.length, refused };
}
/** Sync `threads` of the space from `peer`, with every log, as that says when each post was
 *  signed: of one not held yet the last `tail` items, and of a lane too. It is passed on, as
 *  the peer has it in the news it `told`, if any. Answers the threads that changed, in hex. */
async function readPosts(ctx, peer, threads, tail, told) {
  const { changed, answered, faults } = await store.sync([peer], ctx, "logs", { threads, tail });
  const hex = toHex(peer), lets = answered.length > 0;
  if (!readFrom.has(hex)) readFrom.set(hex, new Map());
  // One that did not answer has said neither.
  if (lets || !faults.length) readFrom.get(hex).set(toHex(ctx), lets);
  if (changed.length) news.took(peer, ctx, told);
  return [...new Set(changed.map((c) => toHex(c.thread)))];
}
/** Have all this node wrote, before it writes in `threads`: a post extends its own history, and
 *  it may have lost some. So it reads from each linked member it has not read from yet, or from
 *  all where its log shows that it wrote more there than is here. */
async function readFirst(ctx, threads) {
  const me = await names.self(), isMine = (t) => equal(t.author, me.id) && t.ref === me.ref;
  const lacks = (await store.threads(ctx)).some((t) =>
    isMine(t) && t.held < t.count && threads.some((th) => equal(th, t.thread)));
  const peers = (await linkedKeys(ctx)).filter((p) =>
    lacks || !readFrom.get(toHex(p))?.get(toHex(ctx)));
  const changed = [];
  await eachPeer(peers, async (peer) => {
    changed.push(...(await readPosts(ctx, peer, threads, LOG_TAIL)));
  });
  if (!changed.length) return;
  const missing = (await hold(ctx, changed)).texts.map((p) => p.bodyHash);
  await blobs.fetch(peers, ctx, missing, { pinned: true });
}

/** Read back lanes of `threads` (hex) held from past their start: until a thread's start is held,
 *  as its title is in it, and then its author's, which may have changed it. Answers whether
 *  anything came. */
async function readStarts(ctx, peer, threads) {
  let came = false;
  for (const l of await store.lanes(ctx)) {
    const th = toHex(l.thread);
    if (!l.start || !threads.includes(th)) continue;
    const start = (await store.posts(null, ctx, [l.thread])).find(isStart);
    if (start && !equal(start.author, l.author)) continue;
    while (await store.older(peer, ctx, [l], ALL).catch(() => 0)) came = true;
  }
  return came;
}

/** Take `threads` (hex) of the space from `peer`: of each member's lane not held yet its
 *  newest PAGE posts, as the view opens a thread at its newest, or all where this node takes
 *  all, and then the threads' starts. Answers whether anything came. */
async function takeThreads(ctx, peer, threads) {
  const tail = (await takesSpace(ctx)) ? 0 : PAGE;
  const changed = await readPosts(ctx, peer, threads.map(fromHex), tail);
  return (await readStarts(ctx, peer, threads)) || changed.length > 0;
}

/** The keys of the space's linked members, whom to read from and tell. */
const linkedKeys = async (ctx) => (await readersOf(ctx)).map((m) => m.key);

/** The threads held in the space, in hex: those with a lane of any member's here. */
const heldThreads = async (ctx) =>
  new Set((await store.lanes(ctx)).map((l) => toHex(l.thread)));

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
    if (!all.has(who)) all.set(who, await takesAuthor(ctx, t.author));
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
    const few = (await store.logs(ctx)).filter((l) => (fresh.get(toHex(l.author))?.size ?? 0) < NEWEST);
    if (await store.older(peer, ctx, few, LOG_TAIL).catch(() => 0)) continue;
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
 *  answers that something came, or the peer now lets this node read there, or no more. */
const later = (peer, ctx, name, work) => todo(peer, `${toHex(ctx)} ${name}`, async () => {
  const before = refuses(peer, ctx), came = await work();
  return came || refuses(peer, ctx) !== before ? { type: "changed", space: toHex(ctx) } : null;
});
/** The same with `list`, of hex, hashes or posts by their texts, `n` at a time. Each job is
 *  named by all it reads, as it takes the place of one of the same name. */
function fewLater(peer, ctx, name, list, n, work) {
  const hexOf = (x) => (typeof x === "string" ? x : toHex(x.bodyHash ?? x));
  for (let i = 0; i < list.length; i += n) {
    const few = list.slice(i, i + n);
    later(peer, ctx, `${name} ${few.map(hexOf)}`, () => work(few));
  }
}

/** Catch up on the space from `peer`: the end of each member's log, which names its newest
 *  threads, then the lanes of those to take, and their texts. The log of an author this node
 *  takes all of is read back to its start, to know every thread, and so are their lanes. */
function readSpace(peer, ctx) {
  later(peer, ctx, "logs", async () => {
    await readPosts(ctx, peer, [], (await takesSpace(ctx)) ? 0 : LOG_TAIL);
    backToStart(peer, ctx, await partly(ctx, await store.logs(ctx)));
    readShown(peer, ctx);
  });
}
/** Take from `peer` what the logs held show, and this node takes. */
function readShown(peer, ctx) {
  later(peer, ctx, "shown", async () => {
    readThreads(peer, ctx, await threadsToTake(ctx));
    const came = await readStarts(ctx, peer, [...(await heldThreads(ctx))]);
    backToStart(peer, ctx, await partly(ctx, await store.lanes(ctx)));
    return (await readTexts(peer, ctx)) && came;
  });
}
/** Of `of`, lanes or logs, those held in part whose authors this node takes all of. */
async function partly(ctx, of) {
  const out = [];
  for (const l of of) if (l.start && (await takesAuthor(ctx, l.author))) out.push(l);
  return out;
}
/** Read `of`, lanes or logs, back to their starts, an answer at a time, and then the texts of the
 *  lanes, or what the logs show. */
function backToStart(peer, ctx, of) {
  if (!of.length) return;
  const nameOf = (l) => `${toHex(l.author)}.${l.ref}.${l.thread ? toHex(l.thread) : "log"}`;
  later(peer, ctx, `back ${of.map(nameOf)}`, async () => {
    if (!(await store.older(peer, ctx, of, ALL).catch(() => 0))) return false;
    backToStart(peer, ctx, of);
    if (!of[0].thread) return readShown(peer, ctx);
    return await readTexts(peer, ctx, of.map((l) => toHex(l.thread)));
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
/** Hold what the posts in `threads` (hex; null for all) have this node keep (`hold`), and take
 *  what is missing of it from `peer`: the texts, a page at a time, and the images, as many as
 *  fit in one answer. Answers whether no text is, so that there is nothing to wait for. */
async function readTexts(peer, ctx, threads = null) {
  const { texts, images } = await hold(ctx, threads);
  fewLater(peer, ctx, "text", texts, PAGE, async (few) => {
    const got = await blobs.fetch([peer], ctx, few.map((p) => p.bodyHash), { pinned: true });
    // Only its text says which image a post shows.
    for (const th of got.size ? grouped(few).keys() : []) {
      later(peer, ctx, `images ${th}`, async () =>
        readImages(peer, ctx, (await hold(ctx, [th])).images));
    }
    // Of posts that came before, as the space is caught up on: they are passed on with them.
    if (got.size && !threads) news.took(peer, ctx);
    return got.size > 0;
  });
  readImages(peer, ctx, images);
  return !texts.length;
}
const readImages = (peer, ctx, images) => fewLater(peer, ctx, "image", images, 4,
  async (few) => { await blobs.fetch([peer], ctx, few, { pinned: true }); });
/** A peer says threads of a space have something new, or with none named, that the space has or
 *  that other posts count there now. A keeper takes no room's. */
function hasNews(peer, told) {
  const { context: ctx, threads } = told;
  if (!spaceOf(ctx)) return;
  news.heard(peer, told);
  const named = threads.map(toHex);
  later(peer, ctx, `news ${named}`, async () => {
    if ((ctx[0] === ROOM && (await keeping())) || !(await amIn(ctx))) return false;
    if (!threads.length) return readSpace(peer, ctx);
    const changed = await readPosts(ctx, peer, threads, 0, told);
    return (await readTexts(peer, ctx, named)) && changed.length > 0;
  });
}

/** Persona's part (guest-lib/persona-restore.js), with `peers` too. A space where other posts
 *  count now is caught up on, and its members are told. */
async function getBack(peers = [], all = peers) {
  for (const ctx of await store.review(peers, all)) {
    const members = await linkedKeys(ctx);
    await hold(ctx);
    for (const peer of members) readSpace(peer, ctx);
    await news.tell(ctx, []);
  }
}

/** The spaces shared with each peer, which are read from it once they are: peer hex ->
 *  context, in hex -> whose posts are taken there; and as of which version of the circles that
 *  was looked at. */
const shared = new Map(), asOf = new Map();
guest.linked = (peer) => {
  readFrom.delete(toHex(peer));
  shared.delete(toHex(peer));
  asOf.delete(toHex(peer));
  todo(peer, "get back", () => getBack([peer], linked()));
};
/** Pass on what came from `peer`. Catch up on the spaces shared with it that were not before, as
 *  Circles may have taken one, and on circles with others in them than then, whose posts were
 *  refused. */
guest.look = async (peer) => {
  await news.pass(peer);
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
    // It may have asked before it was known here to be in, and was refused.
    if (before && !before.has(space)) {
      await sendNews(peer, { context: ctx, threads: [], told: [] }).catch(() => {});
    }
  }
  shared.set(hex, now);
};
guest.wake = () => news.wake();
/** The rooms may have changed. And Persona may be another now, or start knowing nothing of what
 *  this app found, so it is told. */
guest.context = async () => {
  asOf.clear();
  if (await names.moved()) for (const peer of linked()) guest.linked(peer);
  await getBack();
};
