// Forum's images: blobs (blobstore), kept apart from the posts that show them, fetched when a
// view shows one, and held for good or in the blobstore's cache.

/** The most bytes of a post's image. */
const MAX_IMAGE = 256 * 1024;

// A post shows an image by reference: its body is the text, then a zero byte and
// [1][image hash 32][size u32][thumbnail], the thumbnail a small JPEG of a few KB or nothing.
// The image is a blob of the space, by its hash, so reading a thread brings only the thumbnail
// with it, and every holder of the post can show that: a reader fetches the image itself only
// when its view shows it (`imageOf`), from the members linked, and the blobstore checks it
// against the hash the signed post names. It serves the image to whoever may read the space.
//
// Who keeps an image: its poster, and whoever keeps the poster's posts for others (a keeper,
// or a member keeping one member's, `keepWhole`) holds it for good. A reader that only looked
// at it keeps it in the blobstore's cache of those fetched last, which counts as no copy.

/** An image the view sends, a JPEG's bytes with its thumbnail's, kept here for good for
 *  `ctx` and answered as the post's reference to it; null for none. */
async function imageArg(ctx, b, thumb = EMPTY) {
  if (!b) return null;
  const isBytes = (x) => x instanceof Uint8Array;
  if (!isBytes(b) || !isBytes(thumb)) throw new Error("forum: an image comes as bytes");
  if (b.length > MAX_IMAGE || !isJpeg(b)) throw new Error(`forum: an image is a JPEG of at most ${MAX_IMAGE / 1024} KB`);
  if (thumb.length && (thumb.length > MAX_THUMB || !isJpeg(thumb))) throw new Error(`forum: a thumbnail is a JPEG of at most ${MAX_THUMB / 1024} KB`);
  const ref = { hash: await sha256([b]), size: b.length, thumb };
  await blobs.keep(ctx, ref.hash, b, true);
  return ref;
}

/** The image a post of `ctx` shows: held, or else asked of the members linked, its author
 *  first, and kept: for good when this node keeps the author's posts for others
 *  (`keepsWhole`), else in the cache. Null when nobody linked has it. */
async function imageOf(ctx, ref, author = null) {
  const pinned = !!author && (await keepsWhole(ctx, author));
  const held = await blobs.get(ctx, ref.hash);
  if (held) {
    if (pinned) await blobs.pin(ctx, ref.hash);
    return held;
  }
  const readers = await readersOf(ctx);
  const order = readers.filter((m) => author && equal(m.id, author)).concat(readers.filter((m) => !author || !equal(m.id, author)));
  // One after another, as an image is large and any of them will do.
  for (const { key } of order) {
    const got = await blobs.fetch([key], ctx, [ref.hash], { pinned });
    if (got.size) return got.get(toHex(ref.hash));
  }
  return null;
}

/** The images shown by those whose posts this node keeps in `ctx`: how many are `held`, now
 *  for good, and the hashes of those `lacking`. */
async function keptImages(ctx) {
  const all = new Map(), lacking = [];
  for (const author of await store.authors(ctx)) {
    if (!(await keepsWhole(ctx, author))) continue;
    const threads = grouped(await bodiesHeld(ctx, await store.posts(author, ctx)));
    for (const p of [...threads.values()].flatMap(inThread)) {
      const ref = p.body && readBody(p.body).image;
      if (ref) all.set(toHex(ref.hash), ref.hash);
    }
  }
  for (const hash of all.values()) {
    if (!(await blobs.pinned(ctx, hash)) && !(await blobs.pin(ctx, hash))) lacking.push(hash);
  }
  return { held: all.size - lacking.length, lacking };
}

/** Let the images of `ctx` go to the cache, once this node keeps one author's posts there no
 *  longer: all but those a post of an author it still keeps shows. */
async function unpinImages(ctx) {
  const kept = new Set(), shown = new Map();
  for (const a of await store.authors(ctx)) {
    const keeps = await keepsWhole(ctx, a);
    for (const p of await bodiesHeld(ctx, await store.posts(a, ctx))) {
      const ref = p.body && readBody(p.body).image;
      if (!ref) continue;
      shown.set(toHex(ref.hash), ref.hash);
      if (keeps) kept.add(toHex(ref.hash));
    }
  }
  for (const [h, hash] of shown) if (!kept.has(h)) await blobs.pin(ctx, hash, false);
}
