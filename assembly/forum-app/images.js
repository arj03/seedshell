// Forum's images: blobs of a space, which its posts show by reference (posts.js, `bodyOf`). So
// reading a thread brings only their thumbnails, and an image itself is fetched when a view shows
// it, into the blobstore's cache. Which are held for good is the rule's to say (rule.js).

/** The most bytes of a post's image. */
const MAX_IMAGE = 256 * 1024;

/** An image the view sends, a JPEG's bytes with its thumbnail's, kept here for `ctx`, for good
 *  once a post shows it, and answered as the post's reference to it; null for none. */
async function imageArg(ctx, b, thumb = EMPTY) {
  if (!b) return null;
  const isBytes = (x) => x instanceof Uint8Array;
  if (!isBytes(b) || !isBytes(thumb)) throw new Error("forum: an image comes as bytes");
  if (b.length > MAX_IMAGE || !isJpeg(b)) throw new Error(`forum: an image is a JPEG of at most ${MAX_IMAGE / 1024} KB`);
  if (thumb.length && (thumb.length > MAX_THUMB || !isJpeg(thumb))) throw new Error(`forum: a thumbnail is a JPEG of at most ${MAX_THUMB / 1024} KB`);
  const ref = { hash: await sha256([b]), size: b.length, thumb };
  await blobs.keep(ctx, ref.hash, b);
  return ref;
}

/** The image a post of `ctx` shows: held, or else asked of the members linked, its author
 *  first, and kept. Null when nobody linked has it. */
async function imageOf(ctx, ref, author = null) {
  const held = await blobs.get(ctx, ref.hash);
  if (held) return held;
  const readers = await readersOf(ctx);
  const order = readers.filter((m) => author && equal(m.id, author)).concat(readers.filter((m) => !author || !equal(m.id, author)));
  // One after another, as an image is large and any of them will do.
  for (const { key } of order) {
    const got = await blobs.fetch([key], ctx, [ref.hash]);
    if (got.size) return got.get(toHex(ref.hash));
  }
  return null;
}
