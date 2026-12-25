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
//   rule.js     what the posts show, and which texts and images are held for good
//   spaces.js   the rooms and circles, who may read each, and its members
//   posts.js    what a body holds, the threads the lanes make, and holding to the rule
//   images.js   the images posts show: checked and fetched
//   sync.js     the stores, which threads are taken, and catching up with members
//   copies.js   who keeps what
//   guest.js    this one: the view's calls and a peer's frames
//
// Names are persona's, and circle spaces circles'.

const views = {
  async spaces() {
    const me = await names.self();
    return { me: toHex(me.id), spaces: await spaces() };
  },
  /** List the newest threads held: `count`, the threads the view shows, or a page. It waits
   *  on no peer, and nor does `thread`. */
  async open({ space, count = 0 }) {
    await getBack();
    return await listed(space, await spaceArg(space), count);
  },
  // What the view asks for beyond what is held is read as jobs (sync.js), and a `changed`
  // render tells it as it comes.
  /** See what the linked members have that is new in the space, or in `thread`. */
  async catchUp({ space, thread }) {
    const ctx = await spaceArg(space);
    for (const peer of await linkedKeys(ctx)) {
      if (thread) readThreads(peer, ctx, [thread]);
      else readSpace(peer, ctx);
    }
  },
  /** List a page more than the view shows, `count`: of the threads held, and once those run
   *  out, each member's newest not held yet are read. */
  async older({ space, count = 0 }) {
    const ctx = await spaceArg(space);
    if ((await heldThreads(ctx)).size < count + PAGE) {
      for (const peer of await linkedKeys(ctx)) {
        later(peer, ctx, "older", async () =>
          (await olderThreads(ctx, peer)) && (await readTexts(peer, ctx)));
      }
    }
    return await listed(space, ctx, count + PAGE);
  },
  /** Take the whole space from now on, not only its newest threads. */
  async all({ space, count = 0 }) {
    const ctx = await spaceArg(space);
    readAll.add(space);
    for (const peer of await linkedKeys(ctx)) readSpace(peer, ctx);
    return await listed(space, ctx, count);
  },
  /** A thread's start and its newest posts, `count` of them or a page; and whether there are
   *  `older`, held or to take, `missing` of them not here. */
  async thread({ space, thread, count = 0 }) {
    const ctx = fromHex(space), n = Math.max(PAGE, count);
    const held = (await byThread(ctx, [thread])).get(thread) ?? [], missing = missingIn(held);
    const all = inThread(held), recent = all.slice(-n);
    const shows = [...all.filter((p) => isStart(p) && !recent.includes(p)), ...recent];
    const devices = new Map();             // author and ref -> what that device is called
    for (const h of new Set(shows.map((p) => toHex(p.author)))) {
      for (const k of await names.keys(fromHex(h))) devices.set(h + k.ref, k.name);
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
  /** As `thread` with a page more than `count`: of the posts held, and once those run out,
   *  each member's older ones are read. */
  async olderPosts({ space, thread, count = 0 }) {
    const ctx = await spaceArg(space);
    const held = await views.thread({ space, thread, count: count + PAGE });
    if (!held.missing || held.posts.length >= count + PAGE) return held;
    for (const peer of await linkedKeys(ctx)) {
      later(peer, ctx, `older ${thread}`, async () => {
        let came = 0;
        for (const l of await store.lanes(ctx)) {
          if (l.start && toHex(l.thread) === thread) came += await laneBack(ctx, [peer], l, PAGE);
        }
        return came > 0 && (await readTexts(peer, ctx, [thread]));
      });
    }
    return held;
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
    await readFirst(ctx, await linkedKeys(ctx), []);
    return { space, thread: await write(ctx, { thread: null, kind: START, body }) };
  },
  async reply({ space, thread, parent, text, image, thumb }) {
    const ctx = await spaceArg(space);
    const picture = await imageArg(ctx, image, thumb);
    // A post extends this node's lane of the thread, which is caught up on first.
    await readFirst(ctx, await linkedKeys(ctx), [fromHex(thread)]);
    const link = parent ? fromHex(parent) : null;
    if (link && link.length !== 64) throw new Error("forum: a reply answers one post");
    const body = bodyOf(text, picture);
    const parentLink = link ?? new Uint8Array(64);
    await write(ctx, { thread: fromHex(thread), kind: REPLY, parent: parentLink, body });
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
    const { thread: of, link: parent } = post;
    await write(ctx, { thread: of, kind: EDIT, parent, body: edited, after });
    return { space, thread };
  },
  /** The persona profiles of these authors, nick and picture, as the persona service has them. */
  async profiles({ ids }) { return { profiles: await names.profiles(ids) }; },
  /** Who keeps whose posts in the space, this node's own among them (`copiesOf`). */
  async copies({ space }) {
    const ctx = await spaceArg(space);
    return { space, ...(await copiesOf(ctx)) };
  },
  /** Keep one member's posts in the space for others, and the images they show, or stop: the
   *  member's backup on this node. */
  async keepWhole({ space, author, on }) {
    const ctx = await spaceArg(space);
    if (!isId(author)) throw new Error("forum: keep whose tree?");
    const key = `kw.${space}.${author}`;
    await (on ? fs.put(key, EMPTY) : fs.delete(key));
    await hold(ctx);
    if (on) for (const peer of await linkedKeys(ctx)) readSpace(peer, ctx);
    return await views.copies({ space });
  },
  /** A keeper's call, made by its script and never by the view: keep every circle space from
   *  now on, every thread and every image its posts show, and see what the members linked have
   *  that is new. Answers what is held of each now: the members' trees, one per author and
   *  key, the posts in them, how many texts of those are `lacking`, and the images. */
  async keep() {
    if (!(await keeping())) { keeper = true; await fs.put("keeper", EMPTY); }
    const out = [];
    for (const sp of await spaces()) {
      if (sp.kind !== "circle") continue;
      const ctx = fromHex(sp.context);
      for (const peer of await linkedKeys(ctx)) readSpace(peer, ctx);
      const lanes = await store.lanes(ctx);
      const trees = new Set(lanes.map((l) => `${toHex(l.author)}.${l.ref}`)).size;
      const posts = lanes.reduce((n, l) => n + l.end - l.start, 0);
      const { texts, held } = await hold(ctx), lacking = texts.length;
      out.push({ space: sp.context, name: sp.name, trees, posts, lacking, images: held });
    }
    return { spaces: out };
  },
  /** Take away one of this node's posts: its body is let go here and by every holder. */
  async delete({ space, thread, link }) {
    const { ctx, post } = await own(space, thread, link);
    await write(ctx, { thread: post.thread, kind: DELETE, parent: post.link });
    return { space, thread };
  },
};

/** Write one post, hold what it has this node keep, and tell the members. Answers its thread,
 *  in hex. */
async function write(ctx, item) {
  const { posts: [{ thread }] } = await store.publish(ctx, [item]);
  await hold(ctx, [toHex(thread)]);
  await tell(ctx, thread);
  return toHex(thread);
}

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

/** One of this node's own posts in a thread of a space it is in, as shown. */
async function own(space, thread, link) {
  const ctx = await spaceArg(space);
  await readFirst(ctx, await linkedKeys(ctx), [fromHex(thread)]);
  const me = await names.self();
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
 *  what a push speaks of is read as a job, which renders `{ type: "changed", space }`. */
guest.peer = async (caller, frame) => {
  const m = peerJson(frame);
  if (m?.blobs) return await blobs.onFrame(caller, m.blobs);
  const r = m?.threadstore && (await store.onFrame(caller, m.threadstore));
  return r instanceof Uint8Array ? r : null;
};
