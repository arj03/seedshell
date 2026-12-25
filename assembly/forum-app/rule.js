// What the posts of a space show, and which texts and images a node holds for good for them
// (FORUM.md, What is held for good). It goes only by what it is given, the posts held: it asks
// nobody, waits for nothing and looks at no clock. So what came first makes no difference, and
// test/forum-rule.test.mjs tries it by itself. app.json puts it in front of the files that
// read the posts and hold the blobs.
//
// A post here is as threadstore gives it, with its `body`, and the `image` that names, where
// they were read.

const REPLY = 0, EDIT = 1, DELETE = 2, START = 5;   // the kinds of post

/** Sorts posts the oldest first: by the time they give, then by id. */
const byTime = (a, b) => a.time - b.time || (toHex(a.id) < toHex(b.id) ? -1 : 1);

/** `posts` by thread (hex). */
function grouped(posts) {
  const out = new Map();
  for (const p of posts) {
    const k = toHex(p.thread);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(p);
  }
  return out;
}

const isChange = (p) => p.kind === EDIT || p.kind === DELETE;
/** The link, in hex, of the post that `p` edits or deletes, or null: only a post of its own
 *  author's. */
function changedBy(p) {
  if (!isChange(p) || !equal(p.parent.author, p.author)) return null;
  return toHex(concat([p.parent.author, p.parent.id]));
}

/** What `posts`, a thread's, change, by the link of the post changed, in hex: `{ edit, deleted
 *  }`, the newest edit, and whether it is deleted, which stands over every edit. */
function changesIn(posts) {
  const changes = new Map();
  for (const p of posts) {
    const link = changedBy(p);
    if (!link) continue;
    const c = changes.get(link) ?? { edit: null, deleted: false };
    if (p.kind === DELETE) c.deleted = true;
    else if (!c.edit || byTime(c.edit, p) < 0) c.edit = p;
    changes.set(link, c);
  }
  return changes;
}

/** `posts`, a thread's, as shown: each with its author's newest edit applied, `edited` being
 *  its time, a deleted one without its body. */
function shown(posts) {
  const changes = changesIn(posts), out = [];
  for (const p of posts) {
    if (isChange(p)) continue;
    const c = changes.get(toHex(p.link));
    if (c?.deleted) out.push({ ...p, body: null, deleted: true });
    else out.push(c?.edit ? { ...p, body: c.edit.body, edited: c.edit.time } : p);
  }
  return out;
}

/** What a node holds for good for `posts`, any of a space's, by hash in hex: `texts`, each
 *  with a post it is of, all but those of posts deleted and of their edits; and `images`, those
 *  shown by the posts of whoever it keeps, as `keeps(author)` says, in hex. Where the text of
 *  the newest edit is not here, the image is the one the post had. */
function toKeep(posts, keeps) {
  const texts = new Map(), images = new Map();
  for (const thread of grouped(posts).values()) {
    const changes = changesIn(thread);
    for (const p of thread) {
      const c = changes.size ? changes.get(changedBy(p) ?? toHex(p.link)) : null;
      if (c?.deleted) continue;
      if (p.blen) texts.set(toHex(p.bodyHash), p);
      if (isChange(p)) continue;
      const { image } = c?.edit?.body ? c.edit : p;
      if (image && keeps(toHex(p.author))) images.set(toHex(image.hash), image.hash);
    }
  }
  return { texts, images };
}
