// Forum's guest: threads in a space (FORUM.md), kept in threadstore lanes (THREADSTORE.md),
// their bodies and images in blobstore (BLOBSTORE.md).
//
// A space is a seedshell room or a circle. It is a threadstore context, so one author's posts
// in two spaces never share a signature, and a space's are served only to it:
//
//   context  [1][room id 32]     read by the room's members, as the relay lists them
//            [2][circle id 32]   read by the circle's members, as the circles service says
//
// A thread is the lanes with its id, one per member who wrote in it, and one more for each new
// key a member's persona has signed with since. Its first post (kind START) is its title and
// text; a reply (kind REPLY) links to the post it answers. A post's body is its text in UTF-8
// and, when it shows an image, a reference to it. The post names the body by hash, and the
// body is a blob of the space, fetched with the posts; the image is a blob too, fetched only
// when a view shows it (images.js). A post is never changed: an edit (kind EDIT) is a post
// linking the one it replaces the text of, and a deletion (kind DELETE) one linking the post it
// takes away, whose body every holder then lets go. Only a post's own author's edits and
// deletions count. The view shows a thread's posts from every member's lanes, in time order,
// with what each answers.
//
// A space is read by thread: the end of each member's log names its newest threads, and this
// node takes each member's NEWEST of them, those it holds, and every thread of an author it
// keeps, itself among them, each when the logs show something new in it. The view pages back
// to older threads, NEWEST of each member's at a time, or asks for all of a space (sync.js). A
// thread is read the same way: its start and its newest posts, then older ones a page at a time.
// Then it fetches the bodies they name. A thread is synced before this node writes in it, so
// that a node that lost posts of its own writes after them.
//
// A keeper (node/keeper.mjs) is a member that stores: once its script calls `keep`, it
// takes every thread of every circle space, and keeps them current as members push and link,
// so it can serve them back to a member whose node lost them. It writes
// nothing, and holds nothing of a room: a room is only where it meets members. Any member
// can do the same for one other member of a space (`keepWhole`): its backup there.
//
// Who keeps whose posts is the view's to see (`copies`, Who keeps what, below): this
// node's own posts, and every member's.
//
// The guest is these files, which app.json lists in this order after guest-lib/net.js,
// base.js and persona-names.js, threadstore's and blobstore's drivers and
// guest-lib/context.js, whose every entrypoint it defers:
//
//   spaces.js   the rooms and circles, who may read each, and its members
//   posts.js    what a body holds, the threads the members' lanes make, and deletions
//   images.js   the images posts show: checked, fetched, and kept for good or cached
//   sync.js     the stores, which threads are taken, and catching up with members
//   copies.js   who keeps what
//   guest.js    this one: the view's calls and a peer's frames
//
// Names are persona's, and circle spaces circles'.

const views = {
  async spaces() {
    const me = await store.names.self();
    return { me: toHex(me.id), spaces: await spaces() };
  },
  /** List the newest threads held: `count`, the threads the view shows, or a page. It waits
   *  on no peer, and nor does `thread`. */
  async open({ space, count = 0 }) {
    await getBack();
    return await listed(space, await spaceArg(space), count);
  },
  /** Take from one linked `peer`, if it is a member, what is new in the space, and in `thread`
   *  if one is named: `came`, whether anything did. A call for each, so one that never answers
   *  holds up no other. Bodies missing are asked for again only as the list shows them. */
  async catchUp({ space, thread, peer, count = 0 }) {
    const ctx = await spaceArg(space);
    const peers = (await linkedKeys(ctx)).filter((k) => toHex(k) === peer);
    if (!peers.length) return { came: false };
    if (thread) return { came: await catchUp(ctx, { peers, wanted: [thread] }) };
    const came = await catchUp(ctx, { peers, bodies: [] });
    return { came: (await fetchListed(ctx, peers, count)) || came };
  },
  /** List a page more than the view shows, `count`: of the threads held, and once those run
   *  out, of each member's newest not held yet, taken. */
  async older({ space, count = 0 }) {
    const ctx = await spaceArg(space), held = new Set();
    for (const t of await store.threads(ctx)) if (t.held) held.add(toHex(t.thread));
    if (held.size < count + PAGE) await olderThreads(ctx);
    await fetchListed(ctx, await linkedKeys(ctx), count + PAGE);
    return await listed(space, ctx, count + PAGE);
  },
  /** Take the whole space from now on, not only its newest threads. */
  async all({ space, count = 0 }) {
    const ctx = await spaceArg(space);
    readAll.add(space);
    await catchUp(ctx, { bodies: [] });
    await fetchListed(ctx, await linkedKeys(ctx), count);
    return await listed(space, ctx, count);
  },
  /** A thread's start and its newest posts, `count` of them or a page; and whether there are
   *  `older`, held or to take, `missing` of them not here. */
  async thread({ space, thread, count = 0 }) {
    const ctx = fromHex(space), n = Math.max(PAGE, count);
    const held = (await byThread(ctx, [thread])).get(thread) ?? [], { missing } = gapsIn(held);
    const all = inThread(held), recent = all.slice(-n);
    const shows = [...all.filter((p) => isStart(p) && !recent.includes(p)), ...recent];
    const devices = new Map();             // author and ref -> what that device is called
    for (const h of new Set(shows.map((p) => toHex(p.author)))) {
      for (const k of await store.names.keys(fromHex(h))) devices.set(h + k.ref, k.name);
    }
    const posts = shows.map((p) => {
      const { text, image } = readBody(p.body);
      return {
        id: toHex(p.id), link: toHex(p.link), author: toHex(p.author), time: p.time, kind: p.kind,
        parent: p.parent.author.some((x) => x) ? toHex(concat([p.parent.author, p.parent.id])) : null,
        text, image: image ? { hash: toHex(image.hash), size: image.size, thumb: image.thumb } : null,
        edited: !!p.edited, deleted: !!p.deleted, device: devices.get(toHex(p.author) + p.ref),
      };
    });
    const older = shows.length < all.length || missing > 0;
    return { space, thread, count: n, posts, missing, older };
  },
  /** As `thread` with a page more than `count`: of the posts held, and once those run out, of
   *  each member's older ones, taken. */
  async olderPosts({ space, thread, count = 0 }) {
    const more = { space, thread, count: count + PAGE }, held = await views.thread(more);
    if (held.missing && held.posts.length < more.count) {
      await olderPosts(await spaceArg(space), thread);
    }
    return await views.thread(more);
  },
  /** The image a post of the thread shows, when the view shows it: held, or fetched from the
   *  members linked. `image` is null when nobody linked has it. */
  async image({ space, thread, hash }) {
    const ctx = await spaceArg(space);
    const post = (await postsOf(ctx, fromHex(thread))).find((p) => !p.deleted && toHex(readBody(p.body).image?.hash ?? EMPTY) === hash);
    if (!post) throw new Error("forum: no post of that thread shows that image");
    const bytes = await imageOf(ctx, readBody(post.body).image, post.author);
    return { image: bytes };
  },
  async start({ space, title, text, image, thumb }) {
    const ctx = await spaceArg(space);
    const picture = await imageArg(ctx, image, thumb);
    const body = bodyOf(`${String(title).replace(/\n/g, " ").trim()}\n${String(text ?? "")}`, picture);
    // A new thread extends this node's history in the space, which is caught up on first, as
    // every sync does whatever threads it names: a node that lost it must not begin again.
    await read(ctx, await linkedKeys(ctx), []);
    const { posts } = await store.publish(ctx, [{ thread: null, kind: START, body }]);
    await tell(ctx, posts[0].thread);
    return { space, thread: toHex(posts[0].thread) };
  },
  async reply({ space, thread, parent, text, image, thumb }) {
    const ctx = await spaceArg(space);
    const picture = await imageArg(ctx, image, thumb);
    // A post extends this node's lane of the thread, which is caught up on first.
    await read(ctx, await linkedKeys(ctx), [fromHex(thread)]);
    const link = parent ? fromHex(parent) : null;
    if (link && link.length !== 64) throw new Error("forum: a reply answers one post");
    const body = bodyOf(text, picture);
    await store.publish(ctx, [{ thread: fromHex(thread), kind: REPLY, parent: link ?? new Uint8Array(64), body }]);
    await tell(ctx, fromHex(thread));
    return { space, thread };
  },
  /** Replace the text of one of this node's posts, and its image: kept unless `image` is
   *  given, null for none. A thread's start keeps its title unless a new one is given. */
  async edit({ space, thread, link, title, text, image, thumb }) {
    const { ctx, post } = await own(space, thread, link);
    const picture = image === undefined ? readBody(post.body).image : await imageArg(ctx, image, thumb);
    let body = String(text ?? "");
    if (equal(post.id, post.thread)) body = `${String(title ?? titleOf(post)).replace(/\n/g, " ").trim()}\n${body}`;
    const edited = bodyOf(body, picture);
    const after = post.edited;       // the newest edit counts, whichever device it is from
    await store.publish(ctx,
      [{ thread: post.thread, kind: EDIT, parent: post.link, body: edited, after }]);
    await tell(ctx, post.thread);
    return { space, thread };
  },
  /** The persona profiles of these authors, nick and picture, as the persona service has them. */
  async profiles({ ids }) { return { profiles: await store.names.profiles(ids) }; },
  /** Who keeps whose posts in the space, this node's own among them (`copiesOf`). */
  async copies({ space }) {
    const ctx = await spaceArg(space);
    return { space, ...(await copiesOf(ctx)) };
  },
  /** Keep one member's posts in the space for others, and the images they show, or stop: the
   *  member's backup on this node. Every thread with a post of theirs is taken at once. */
  async keepWhole({ space, author, on }) {
    const ctx = await spaceArg(space);
    if (!isId(author)) throw new Error("forum: keep whose tree?");
    const key = `kw.${space}.${author}`;
    if (!on) {
      await fs.delete(key);
      await fetchBodies(ctx, await linkedKeys(ctx));
      await unpinImages(ctx);
      return await views.copies({ space });
    }
    await fs.put(key, EMPTY);
    await catchUp(ctx);
    for (const p of await bodiesHeld(ctx, await store.posts(fromHex(author), ctx))) {
      const ref = p.body && readBody(p.body).image;
      if (ref) await imageOf(ctx, ref, p.author).catch(() => null);
    }
    return await views.copies({ space });
  },
  /** A keeper's call, made by its script and never by the view: keep every circle space from
   *  now on, every thread and every image its posts show, and catch up on each. Answers what
   *  is held of each: the members' trees, one per author and key, the posts in them, and the
   *  images. */
  async keep() {
    if (!(await keeping())) { keeper = true; await fs.put("keeper", EMPTY); }
    const out = [];
    for (const sp of await spaces()) {
      if (sp.kind !== "circle") continue;
      const ctx = fromHex(sp.context);
      await catchUp(ctx).catch(() => false);
      const lanes = await store.lanes(ctx);
      const trees = new Set(lanes.map((l) => `${toHex(l.author)}.${l.ref}`)).size;
      let images = 0;
      const posts = lanes.reduce((n, l) => n + l.end - l.start, 0);
      for (const thread of (await byThread(ctx)).values()) {
        for (const p of inThread(thread)) {
          const ref = !p.deleted && readBody(p.body).image;
          if (ref && (await imageOf(ctx, ref, p.author).catch(() => null))) images++;
        }
      }
      out.push({ space: sp.context, name: sp.name, trees, posts, images });
    }
    return { spaces: out };
  },
  /** Take away one of this node's posts: its body is let go here and by every holder. */
  async delete({ space, thread, link }) {
    const { ctx, post } = await own(space, thread, link);
    await store.publish(ctx, [{ thread: post.thread, kind: DELETE, parent: post.link }]);
    await forget(ctx, post.author, [toHex(post.thread)]);
    await tell(ctx, post.thread);
    return { space, thread };
  },
};

/** The space's newest `count` threads held, or a page, as the view lists them, with that
 *  count, which the view asks again from: a thread whose start is not held takes a place but
 *  is not shown. How many posts are unread; and whether there are older threads, held or to
 *  take. */
async function listed(space, ctx, count) {
  const all = await store.threads(ctx), n = Math.max(PAGE, count);
  const { threads, more } = await threadsOf(ctx, n, all);
  return { space, count: n, threads, unread: unread(all),
    older: more || (await hasOlder(ctx, all)) };
}

/** Ask `peers` for what a list of `count` threads lacks: their starts, and the bodies it shows.
 *  Answers whether any came. */
async function fetchListed(ctx, peers, count) {
  const list = async () =>
    await threadsOf(ctx, Math.max(PAGE, count), await store.threads(ctx));
  let { missing, unsure } = await list();
  const came = await readStarts(ctx, peers, unsure);
  if (came) ({ missing } = await list());
  if (!missing.length) return came;
  return (await blobs.fetch(peers, ctx, missing, { pinned: true })).size > 0 || came;
}

/** One of this node's own posts in a thread of a space it is in, as shown. */
async function own(space, thread, link) {
  const ctx = await spaceArg(space);
  await read(ctx, await linkedKeys(ctx), [fromHex(thread)]);
  const me = await store.names.self();
  const post = (await postsOf(ctx, fromHex(thread))).find((p) => toHex(p.link) === link);
  if (!post || !equal(post.author, me.id)) throw new Error("forum: only your own posts can be changed");
  if (post.deleted) throw new Error("forum: that post is deleted");
  return { ctx, post };
}

guest.defer = true;

guest.view = (request) => answerView(request, async (ask) => {
  if (!views[ask.op]) throw new Error(`forum: no call ${ask.op}`);
  return await views[ask.op](ask);
});

/** A peer's frame: blobstore's request or threadstore's. A request is answered with its reply;
 *  a push that changed a space is a render for the view, `{ type: "changed", space }`. */
guest.peer = async (caller, frame) => {
  const m = peerJson(frame);
  if (m?.blobs) return await blobs.onFrame(caller, m.blobs);
  const r = m?.threadstore && (await store.onFrame(caller, m.threadstore));
  if (r instanceof Uint8Array) return r;
  return r && r.changed ? { type: "changed", space: r.changed } : null;
};
