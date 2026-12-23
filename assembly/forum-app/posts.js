// Forum's posts: what a body holds, and the threads that every member's lanes in a space make
// together. A post names its body by hash; the body is a blob of the space (blobstore), held
// for good while the post is, and fetched with the posts that name it (sync.js).

const REPLY = 0, EDIT = 1, DELETE = 2, START = 5;   // the kinds of post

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

/** `posts` by thread (hex), added to `out`. */
function grouped(posts, out = new Map()) {
  for (const p of posts) {
    const k = toHex(p.thread);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(p);
  }
  return out;
}

/** Whether a post is its thread's start. */
const isStart = (p) => equal(p.id, p.thread);

/** What is not here of a thread, `posts` being all held of it: `missing`, how many posts, those
 *  before a lane held from past its start; and `unsure`, whether the thread's start is among
 *  them, or may be an edit or deletion of it, as a lane of its author's is. */
function gapsIn(posts) {
  const firsts = new Map();             // author.ref -> the first post held of that lane
  for (const p of posts) {
    const k = `${toHex(p.author)}.${p.ref}`;
    if (!firsts.has(k) || p.index < firsts.get(k).index) firsts.set(k, p);
  }
  const part = [...firsts.values()].filter((p) => p.index > 0), start = posts.find(isStart);
  return {
    missing: part.reduce((n, p) => n + p.index, 0),
    unsure: !start || part.some((p) => equal(p.author, start.author)),
  };
}

/** Every post held in the space, or in `threads` (hex) alone, from every member's lanes, by
 *  thread (hex), with its body as held. */
async function byThread(ctx, threads = null) {
  const out = new Map(), asked = threads && [...threads].map(fromHex);
  for (const author of await store.authors(ctx)) {
    grouped(await bodiesHeld(ctx, await store.posts(author, ctx, asked)), out);
  }
  return out;
}

/** A thread's posts from every member's lane, oldest first, as shown (`shown`). */
const inThread = (posts) => shown(posts.sort((a, b) => a.time - b.time || (toHex(a.id) < toHex(b.id) ? -1 : 1)));
const postsOf = async (ctx, thread) =>
  inThread((await byThread(ctx, [toHex(thread)])).get(toHex(thread)) ?? []);

/** What `posts` change, by the link of the post changed, in hex: `{ edit, deleted, edits }`,
 *  the newest edit and all of them. An edit or deletion counts only by the author of the post
 *  it links, and a deletion stands over every edit. */
function changesIn(posts) {
  const changes = new Map();            // link hex -> { edit, deleted, edits }
  for (const p of posts) {
    if ((p.kind !== EDIT && p.kind !== DELETE) || !equal(p.parent.author, p.author)) continue;
    const k = toHex(concat([p.parent.author, p.parent.id]));
    const c = changes.get(k) ?? { edit: null, deleted: false, edits: [] };
    if (p.kind === DELETE) c.deleted = true;
    else { c.edits.push(p); if (!c.edit || p.time > c.edit.time) c.edit = p; }
    changes.set(k, c);
  }
  return changes;
}

/** `posts` as shown: each with its author's newest edit applied, a deleted one without its
 *  body. */
function shown(posts) {
  const changes = changesIn(posts), out = [];
  for (const p of posts) {
    if (p.kind === EDIT || p.kind === DELETE) continue;
    const c = changes.get(toHex(p.link));
    if (c && c.deleted) out.push({ ...p, body: null, deleted: true });
    else out.push(c && c.edit ? { ...p, body: c.edit.body, edited: true } : p);
  }
  return out;
}

/** The posts deleted in `posts` and their edits: each post's own author's deletions alone
 *  count, as in `changesIn`. */
function deletedIn(posts) {
  const changes = changesIn(posts), out = [];
  for (const p of posts) {
    const c = changes.get(toHex(p.link));
    if (c && c.deleted) out.push(p, ...c.edits);
  }
  return out;
}

/** Let go of what `author`'s deletions in `threads` (hex) take away: the body of each post
 *  deleted and of its edits, and the images they showed, go to the blobstore's cache, as on
 *  every holder, unless a post still shown names the same bytes. There they last until newer
 *  blobs push them out, so a new key of the author's that leaves the deletion out gets them
 *  back (PERSONA.md, Keeping what a removal drops), and a post that counts again is held for
 *  good again. A deletion counts in its own thread, as `shown` has it. Run whenever posts of
 *  an author's arrive, in their threads, and after this node deletes one. */
async function forget(ctx, author, threads) {
  const asked = [...threads].map(fromHex);
  const mine = await bodiesHeld(ctx, await store.posts(author, ctx, asked));
  const dead = new Set([...grouped(mine).values()].flatMap((posts) => deletedIn(posts))
    .map((p) => toHex(p.link)));
  // A post deleted whose body is in the cache already was let go before.
  const gone = [];
  for (const p of mine.filter((p) => p.blen && p.body)) {
    const pinned = await blobs.pinned(ctx, p.bodyHash);
    if (dead.has(toHex(p.link)) && pinned) gone.push(p);
    if (!dead.has(toHex(p.link)) && !pinned) await blobs.pin(ctx, p.bodyHash);
  }
  if (!gone.length) return;
  const goneIds = new Set(gone.map((p) => toHex(p.link))), still = new Set();
  for (const posts of (await byThread(ctx)).values()) {
    const dead = new Set(deletedIn(posts).map((d) => toHex(d.link)));
    for (const p of posts) {
      if (goneIds.has(toHex(p.link)) || dead.has(toHex(p.link))) continue;
      still.add(toHex(p.bodyHash));
      const ref = p.body && readBody(p.body).image;
      if (ref) still.add(toHex(ref.hash));
    }
  }
  const letGo = async (hash) => {
    if (!still.has(toHex(hash))) await blobs.pin(ctx, hash, false);
  };
  for (const p of gone) {
    const ref = readBody(p.body).image;
    if (ref) await letGo(ref.hash);
    await letGo(p.bodyHash);
  }
}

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
 *  newest time, how many posts it shows and how many members wrote them. Answers them, whether
 *  more are held (`more`), the hashes of the bodies they show that are not held (`missing`), and
 *  the threads, in hex, whose start is not here as it is now (`unsure`, as `gapsIn` has it). A
 *  thread whose start is not held is left out, so a page may show fewer.
 *  Each tree's log names its threads newest first, so the trees' lanes are read in that order,
 *  a share of the page at a time, and merged by the time of their last post until the page is
 *  full: what a page costs does not grow with the space. */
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
  const out = [], missing = [], unsure = [];
  for (const k of page) {
    const held = [...trees.keys()].flatMap((t) => read.get(`${t}|${k}`) ?? []);
    const gaps = gapsIn(held);
    if (gaps.unsure) unsure.push(k);
    const time = Math.max(...held.map((p) => p.time)), thread = fromHex(k);
    // Only the start's body is shown, as its newest edit has it: only those bodies are read.
    const edit = (p) => p.kind === EDIT && equal(p.parent.id, thread);
    const shows = await bodiesHeld(ctx, held.filter((p) => equal(p.id, thread) || edit(p)));
    const dead = new Set(deletedIn(held).map((p) => toHex(p.link)));
    const lost = (p) => p.blen && !p.body && !dead.has(toHex(p.link));
    missing.push(...shows.filter(lost).map((p) => p.bodyHash));
    const posts = inThread(held), start = posts.find((p) => equal(p.id, thread));
    if (!start) continue;
    const image = !start.deleted && readBody(start.body).image;
    out.push({
      thread: k, title: titleOf(start), snippet: snippetOf(start),
      image: image ? toHex(image.hash) : null, thumb: image ? image.thumb : EMPTY,
      author: toHex(start.author), time, posts: posts.length + gaps.missing,
      authors: new Set(posts.map((p) => toHex(p.author))).size,
    });
  }
  const threads = out.sort((a, b) => b.time - a.time);
  return { threads, more: picked.size > count, missing, unsure };
}

/** How many posts the logs held show in lanes not held here, `all` being `store.threads`:
 *  those not read. */
const unread = (all) => all.reduce((n, t) => (t.held ? n : n + t.count), 0);
