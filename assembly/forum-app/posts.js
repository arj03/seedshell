// Forum's posts: what a body holds, and the threads that every member's lanes in a space make
// together. A post names its body by hash; the body is a blob of the space (blobstore),
// fetched with the posts that name it (sync.js), and held for good as the rule says (rule.js,
// `hold`).

// ---- bodies --------------------------------------------------------------------------------

/** The bytes of an image reference before its thumbnail: [1][image hash 32][size u32]. */
const REF = 1 + 32 + 4;
/** The most bytes of a thumbnail. */
const MAX_THUMB = 8 * 1024;
const isJpeg = (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** A post's body from its text and the image it shows, if any (`{ hash, size, thumb }`).
 *  Text holds no zero byte, so the first one ends it. */
const bodyOf = (text, ref) => {
  const t = utf8Encode(String(text ?? "").replace(/\0/g, ""));
  return ref ? concat([t, u8(0), u8(1), ref.hash, u32(ref.size), ref.thumb ?? EMPTY]) : t;
};
/** A body's text and the image it shows (null for none); both null for a body not held. */
function readBody(body) {
  if (!body) return { text: null, image: null };
  const z = body.indexOf(0);
  if (z < 0) return { text: utf8Decode(body), image: null };
  const tail = body.subarray(z + 1), thumb = tail.subarray(REF);
  const image = tail.length >= REF && tail[0] === 1
    ? { hash: tail.slice(1, 33), size: readU32(tail, 33), thumb: thumb.length <= MAX_THUMB && isJpeg(thumb) ? thumb.slice() : EMPTY }
    : null;
  return { text: utf8Decode(body.subarray(0, z)), image };
}

// ---- reading -------------------------------------------------------------------------------

/** `posts` (threadstore's) with their bodies as held: a body not held is null. */
async function bodiesHeld(ctx, posts) {
  for (const p of posts) p.body = p.blen ? await blobs.get(ctx, p.bodyHash) : EMPTY;
  return posts;
}

/** Whether a post is its thread's start. */
const isStart = (p) => equal(p.id, p.thread);

/** How many posts are not here of a thread, `posts` being all held of it: those
 *  before a lane held from past its start. */
function missingIn(posts) {
  const firsts = new Map();             // author.ref -> the first post held of that lane
  for (const p of posts) {
    const k = `${toHex(p.author)}.${p.ref}`;
    if (!firsts.has(k) || p.index < firsts.get(k).index) firsts.set(k, p);
  }
  return [...firsts.values()].reduce((n, p) => n + p.index, 0);
}

/** Every post held in the space, or in `threads` (hex) alone, from every member's lanes, by
 *  thread (hex), with its body as held. */
async function byThread(ctx, threads = null) {
  const asked = threads && [...threads].map(fromHex);
  return grouped(await bodiesHeld(ctx, await store.posts(null, ctx, asked)));
}

/** A thread's posts from every member's lane, oldest first, as shown (`shown`). */
const inThread = (posts) => shown(posts.sort(byTime));
const postsOf = async (ctx, thread) =>
  inThread((await byThread(ctx, [toHex(thread)])).get(toHex(thread)) ?? []);

// ---- holding to the rule -------------------------------------------------------------------

/** What the rule has this node hold for good for `posts` (rule.js, `toKeep`). The bodies are
 *  read of those alone whose images count. */
async function keptFor(ctx, posts) {
  const kept = new Map();               // author, in hex -> whether their posts are kept here
  for (const p of posts) {
    const who = toHex(p.author);
    if (!kept.has(who)) kept.set(who, await keepsAuthor(ctx, p.author));
    if (!kept.get(who)) continue;
    await bodiesHeld(ctx, [p]);
    p.image = readBody(p.body).image;
  }
  return toKeep(posts, (who) => kept.get(who));
}

/** Hold for good what the posts held in `threads` (hex; null for the whole space) have this
 *  node keep, of what is here, and let the rest go to the blobstore's cache, where it lasts
 *  until newer blobs push it out. Answers the `texts` not here, each as a post it is of, the
 *  hashes of the `images` not here, and how many images are `held`.
 *
 *  It is run in a thread where posts came, or this node wrote; and in the whole space as that
 *  is caught up on, as other posts may count since. One at a time, so that each goes by what
 *  the one before left. */
const holding = oneByOne();
const hold = (ctx, threads = null) => holding(() => holdNow(ctx, threads));
async function holdNow(ctx, threads) {
  // Listed before the posts are read, so that a text that comes meanwhile is not let go.
  const had = threads ? null : await blobs.list(ctx);
  const posts = await store.posts(null, ctx, threads && threads.map(fromHex));
  const { texts, images } = await keptFor(ctx, posts);
  const lacking = { texts: [], images: [] };
  /** Hold a blob for good: whether it is here. */
  const holds = async (hash) =>
    (await blobs.pinned(ctx, hash)) || (await blobs.pin(ctx, hash));
  for (const p of texts.values()) {
    if (p.body === null || !(await holds(p.bodyHash))) lacking.texts.push(p);
  }
  for (const hash of images.values()) if (!(await holds(hash))) lacking.images.push(hash);
  // What a log that may count again has this node keep is held too, and not asked for.
  const aside = await keptFor(ctx, threads ? [] : await store.aside(ctx));
  for (const p of aside.texts.values()) await holds(p.bodyHash);
  for (const hash of aside.images.values()) await holds(hash);
  const kept = [texts, images, aside.texts, aside.images];
  // What may have to go: all that was here, or in a thread what its posts name.
  const named = posts.flatMap((p) => (p.image ? [p.bodyHash, p.image.hash] : [p.bodyHash]));
  for (const h of had ?? named.map(toHex)) {
    if (kept.some((of) => of.has(h)) || !(await blobs.pinned(ctx, fromHex(h)))) continue;
    if (threads) {                      // another thread, or a log on the side, may name it
      await holdNow(ctx, null);
      break;
    }
    await blobs.pin(ctx, fromHex(h), false);
  }
  return { ...lacking, held: images.size - lacking.images.length };
}

// ---- what the user has seen -------------------------------------------------------------------
// How far each lane of a thread went as its user last saw it. Not a time, as a post may come long
// after it was written, and not a count, as older posts may be read later.

const seenKey = (ctx, thread) => `seen.${toHex(ctx)}.${thread}`;
const laneName = (p) => `${toHex(p.author)}.${p.ref}`;
/** Keep that the user saw `held`, all that is held of `thread` (hex). */
async function sawThread(ctx, thread, held) {
  const ends = {};
  for (const p of held) ends[laneName(p)] = Math.max(ends[laneName(p)] ?? 0, p.index + 1);
  await fs.put(seenKey(ctx, thread), toJson(ends));
}
/** Those of `posts`, a thread's as shown, that are others' and new to the user, and whether they
 *  ever `opened` it. */
async function newIn(ctx, thread, posts) {
  const kept = await fs.get(seenKey(ctx, thread)), ends = kept ? fromJson(kept) : {};
  const me = (await names.self()).id;
  const isNew = (p) => !p.deleted && !equal(p.author, me) && p.index >= (ends[laneName(p)] ?? 0);
  return { news: posts.filter(isNew), opened: !!kept };
}

// ---- the list of threads, and a post in a few words ------------------------------------------

/** What a post of this node's says, in a few words, for its writer to know it by. */
function saysOf({ kind }, body) {
  if (kind === DELETE) return "deleted a post";
  if (!body) return null;
  const { text, image } = readBody(body), start = text.replace(/\s+/g, " ").trim().slice(0, 80);
  return (kind === EDIT ? "edited: " : "") + (start || (image ? "an image" : "(no text)"));
}

/** A start post's title, from its text's first line. */
const titleOf = (p) => {
  if (p.deleted) return "(deleted)";
  if (!p.body) return "(its text is not here yet)";
  const text = readBody(p.body).text ?? "";
  const nl = text.indexOf("\n");
  return (nl < 0 ? text : text.slice(0, nl)) || "(untitled)";
};
/** The start of a start post's text past its title, for the list of threads. */
const snippetOf = (p) => {
  if (p.deleted) return "";
  const text = readBody(p.body).text ?? "", nl = text.indexOf("\n");
  return nl < 0 ? "" : text.slice(nl + 1).replace(/\s+/g, " ").trim().slice(0, 160);
};

/** How many threads a page of the list shows, and how many posts a page of a thread. */
const PAGE = 30;

/** The space's newest `count` threads held, newest first, from `all`, `store.threads(ctx)`:
 *  each with its start post's title and the start of its text, whether it has an image, its
 *  newest time, how many posts it shows, how many members wrote them and what is new
 *  (`newIn`). Answers them, and whether more are held (`more`). A thread whose start is not
 *  held is left out, so a page may show fewer. Each tree's log names its threads newest
 *  first, so the trees' lanes are read in that order, a share of the page at a time, and
 *  merged by the time of their last post until the page is full: what a page costs does not
 *  grow with the space. */
async function threadsOf(ctx, count, all) {
  const trees = new Map();              // author.ref -> { author, ref, holds, queue, ready }
  for (const t of all) {
    if (!t.held) continue;
    const k = `${toHex(t.author)}.${t.ref}`;
    if (!trees.has(k)) {
      trees.set(k, { author: t.author, ref: t.ref, holds: new Set(), queue: [], ready: [] });
    }
    trees.get(k).holds.add(toHex(t.thread));
    trees.get(k).queue.push(toHex(t.thread));
  }
  const read = new Map();               // `${tree}|${thread}` -> the posts of that lane
  const readLanes = async (k, tree, threads) => {
    const got = await store.posts(tree.author, ctx, threads.map(fromHex));
    const byT = grouped(got.filter((p) => p.ref === tree.ref));
    for (const th of threads) read.set(`${k}|${th}`, byT.get(th) ?? []);
  };
  // A tree's newest lane not merged yet, { thread, time }, read a share of the page at a time.
  const share = Math.ceil((count + 1) / Math.max(1, trees.size));
  const next = async (k, tree) => {
    if (!tree.ready.length && tree.queue.length) {
      const threads = tree.queue.splice(0, share);
      await readLanes(k, tree, threads);
      for (const th of threads) {
        const time = Math.max(...read.get(`${k}|${th}`).map((p) => p.time));
        tree.ready.push({ thread: th, time });
      }
    }
    return tree.ready[0];
  };
  const picked = new Set();
  while (picked.size <= count) {
    let from = null;
    for (const [k, tree] of trees) {
      const head = await next(k, tree);
      if (head && (!from || head.time > from.ready[0].time)) from = tree;
    }
    if (!from) break;
    picked.add(from.ready.shift().thread);
  }
  const page = [...picked].slice(0, count);
  for (const [k, tree] of trees) {
    const lacking = page.filter((th) => tree.holds.has(th) && !read.has(`${k}|${th}`));
    if (lacking.length) await readLanes(k, tree, lacking);
  }
  const out = [];
  for (const k of page) {
    const held = [...trees.keys()].flatMap((t) => read.get(`${t}|${k}`) ?? []);
    const time = Math.max(...held.map((p) => p.time)), thread = fromHex(k);
    // Only the start's body is shown, as its newest edit has it: only those bodies are read.
    const edit = (p) => p.kind === EDIT && equal(p.parent.id, thread);
    await bodiesHeld(ctx, held.filter((p) => equal(p.id, thread) || edit(p)));
    const posts = inThread(held), start = posts.find((p) => equal(p.id, thread));
    if (!start) continue;
    const image = !start.deleted && readBody(start.body).image;
    const { news, opened } = await newIn(ctx, k, posts);
    out.push({
      thread: k, title: titleOf(start), snippet: snippetOf(start),
      image: image ? toHex(image.hash) : null, thumb: image ? image.thumb : EMPTY,
      author: toHex(start.author), time, posts: posts.length + missingIn(held),
      authors: new Set(posts.map((p) => toHex(p.author))).size,
      news: news.length, opened,
    });
  }
  const threads = out.sort((a, b) => b.time - a.time);
  return { threads, more: picked.size > count };
}

/** How many posts the logs held show in lanes not held here, `all` being `store.threads`:
 *  those not read. */
const unread = (all) => all.reduce((n, t) => (t.held ? n : n + t.count), 0);
