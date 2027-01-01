// threadstore: threads kept as lanes, one author's posts in one thread, under signed roots.
//
// A LANE is one author's posts in one thread, numbered from 0, as a chain: its first LINK is the
// first post's id, and each after hashes the link before it with its post's id. So a count and a
// link say exactly which posts a lane has.
//
// A TREE is one author's, under one key, in one context: a LOG of updates, each `thread | count
// | link`, a lane as it was then, and the lanes themselves. The log is a Merkle tree shaped as
// RFC 6962's, so that one update is proven without the others: a node takes one thread of many.
// The key signs its count and top as the tree's ROOT, one signature for every lane.
//
// Of a log and of a lane a node holds the END: its items from some number, `start`, to the last,
// with what came before them as hashes: a log's PEAKS, the tops of the full subtrees its items
// make, or a lane's link. That is enough to check them, to add to them, and to page back.
//
//   const store = Threadstore.open({
//     send(peer, frame, reply),          how a frame reaches a peer: the app's, which says how
//                                        its own frames are told apart from this one's; with
//                                        `reply`, its answer as netSend gives it
//     names: { self(), keyOf(author, ref, peer), admit(author, ref, peer), standing(groups) },
//                                        who signs. A root names its key by `ref`, 8 bytes in
//                                        hex that mean nothing here: self() answers { id, ref,
//                                        key }, keyOf { key } or null, admit whether to take a
//                                        new root of that key's, told its context and its log's
//                                        top after `peer`, and standing, for each
//                                        [author, context, refs], those of the refs whose
//                                        trees count there. And if it has fetch(authors), it
//                                        hears of all an answer is about before any is taken
//     at,                                what its keys in fs begin with (default: nothing)
//     mayRead(peer, context),            whether `peer` may read there (default: anyone)
//     accepts(author, context),          whether this node takes that author's trees there
//     onPush(peer, context, threads),    a peer has something new (default: sync them with it)
//   });
//
// The requests, the root and the files are as docs/THREADSTORE.md has them. A post names its
// body by hash and length: the body is the application's to keep and fetch, as a blob
// (blobs.js).

const Threadstore = (() => {
  "use strict";

  const UPDATE = 68, FIELDS = 109, POST = 32 + FIELDS, CHUNK = 1024;
  const SIZES = { log: UPDATE, posts: 72 + POST, nodes: 36 };       // of an item of each file
  const ROOT = 76, SIGNED = ROOT + 3373, MAX_ANSWER = 1 << 20, FORMAT = 3;
  const DOMAIN_ROOT = utf8Encode("threadstore-root-v7\0");
  const READ = 1, LIST = 2, OLDER = 3, PUSH = 4;
  // What a READ wants beside threads named: the logs, the lanes behind, or only the asker's own.
  const LOGS = 1, LANES = 2, OWN = 4;
  const WANTS = { logs: LOGS, all: LOGS + LANES, own: LOGS + LANES + OWN };
  const HEAD = 1100;                              // the most bytes a run has beside its items
  const NEAR = 16;                                // how close items are that one read takes

  const ASTRAY = "older items that do not lead to those held";
  const UNBUILT = "the posts do not build the signed lane";

  const fail = (why) => { throw new Error("threadstore: " + why); };
  const named = (b) => concat([u8(b.length), b]);
  const treeId = (t) => concat([t.author, fromHex(t.ref)]);
  const readRef = (r) => toHex(r.bytes(8));
  const range = (lo, hi) => Array.from({ length: Math.max(0, hi - lo) }, (_, i) => lo + i);
  const readRoot = (b) => ({ bytes: b, author: b.slice(0, 32), ref: toHex(b.subarray(32, 40)),
    count: readU32(b, 40), top: b.slice(44, ROOT) });

  // A post is its id, then its fields: time 8, kind 1, parent 64, body hash 32, body length 4.
  // As it is kept, there are before it its thread 32, its number in its lane 4, the number of
  // the update it came under 4, and the link before it 32.
  const threadIn = (b) => b.subarray(0, 32);      // of an update, and of a post as it is kept
  const idIn = (post) => post.subarray(0, 32);
  const timeOf = (post) => post.subarray(32, 40).reduce((v, x) => v * 256 + x, 0);
  const timeBytes = (ms) =>
    Uint8Array.from({ length: 8 }, (_, i) => Math.floor(ms / 256 ** (7 - i)) % 256);

  /** Of `posts`, the oldest first, each naming as its parent the one it takes the place of:
   *  the one that counts, the last that no other names, whatever times they give. */
  const newest = (posts) =>
    posts.filter((p) => !posts.some((q) => equal(q.parent.id, p.id))).at(-1) ?? null;

  /** `made` posts by thread, in hex, the newest threads last, as a tree's log has them. */
  function byThread(made) {
    const out = new Map();
    for (const { thread, post } of made) {
      const th = toHex(thread), posts = out.get(th) ?? [];
      posts.push(post);
      out.delete(th);
      out.set(th, posts);
    }
    return out;
  }

  // ---- a lane: a chain ---------------------------------------------------------------------

  /** The id of a post by its fields, with the thread zero for a thread's first post, whose id is
   *  the thread's. */
  const idOf = (author, thread, fields) => sha256([author, thread, fields]);
  /** The link of post number `n`, whose id is `id`, after the link `before`. */
  const linkOf = async (n, before, id) => (n ? await sha256([before, id]) : id);

  /** The posts of a run of `author`'s lane in `thread`, as they are kept, as of update `index`;
   *  and the last one's link. `items` are their fields, from number `from` on, after the link
   *  `before`, and `opens` the number of the one the thread is named by. */
  async function chain(author, thread, index, { from, before, items, opens }) {
    const rows = [];
    let n = from, link = from ? before : ZERO32;
    for (const fields of items) {
      const id = await idOf(author, n === opens ? ZERO32 : thread, fields);
      if (n === opens && !equal(id, thread)) fail("a first post that is not its thread's");
      rows.push(concat([thread, u32(n), u32(index), link, id, fields]));
      link = await linkOf(n++, link, id);
    }
    return { rows, link };
  }

  // ---- the log: a Merkle tree --------------------------------------------------------------
  // A NODE is the top of a full subtree, [first update, size], from one update's leaf up. Its
  // number is its place in the tree read from left to right.

  const numberOf = ([lo, size]) => 2 * lo + size - 1;
  const nodeHash = (left, right) => sha256([u8(1), left, right]);
  const leafHash = (update) => sha256([u8(0), update]);

  /** The peaks of `n` updates, largest first. */
  function blocks(n) {
    const out = [];
    for (let size = 2 ** 31, lo = 0; size >= 1; size /= 2) {
      if (n - lo < size) continue;
      out.push([lo, size]);
      lo += size;
    }
    return out;
  }

  /** What proves update `i` to one who holds the log from `n` on: `peak`, the one there that is
   *  over it, and `beside`, the nodes beside it and those over it, up to the peak. An update
   *  from `n` on is held, and is its own peak. */
  function wayUp(n, i) {
    const peak = blocks(n).find(([lo, size]) => i < lo + size) ?? [i, 1], beside = [];
    for (let size = 1; size < peak[1]; size *= 2) {
      const lo = i - (i % size);
      beside.push([(lo / size) % 2 ? lo - size : lo + size, size]);
    }
    return { peak, beside };
  }

  /** The hashes of the peaks of `n` updates, `peaks`, with `updates` added. Those, and each node
   *  the updates complete, go to `nodes`, by number. */
  async function add(peaks, n, updates, nodes) {
    const out = [...peaks];
    blocks(n).forEach((b, i) => nodes.set(numberOf(b), peaks[i]));
    for (const update of updates) {
      let number = 2 * n++, top = await leafHash(update);
      nodes.set(number, top);
      for (let size = 2; n % size === 0; size *= 2) {
        top = await nodeHash(out.pop(), top);
        number -= size / 2;
        nodes.set(number, top);
      }
      out.push(top);
    }
    return out;
  }

  async function topOf(peaks) {
    let top = peaks.at(-1) ?? ZERO32;
    for (let i = peaks.length - 2; i >= 0; i--) top = await nodeHash(peaks[i], top);
    return top;
  }

  // ---- one store ----------------------------------------------------------------------------

  function open(options) {
    const { at = "", send, names, mayRead = () => true, accepts = () => true,
      onPush = (peer, context, threads) => sync([peer], context, threads),
      now = () => Date.now(), maxAnswer = MAX_ANSWER } = options;
    const locks = new Map();                        // tag -> its queue
    let wrote = 0;                                  // the time of the last post made here

    /** Run `fn` with tree `t` to itself, so two reads never save over each other: with the one
     *  held by then, where `t` was empty. */
    function locked(t, fn) {
      if (!locks.has(t.tag)) locks.set(t.tag, oneByOne());
      return locks.get(t.tag)(() => fn(held.get(t.tag) ?? t));
    }

    // ---- what is stored ----
    // A tree: { tag, author, ref, context }, its tag naming its record and files; its log's
    // `start`, `end` and `top`; and how many `posts` and `hashes` are in its files, in the order
    // they came. Once asked for, `nodes`: a node's number -> where its hash is; and `lanes`:
    // thread, in hex -> { start, end, at, index, latest, last }: the posts held, and by number
    // where each is; the update they are held as of; and the count in the last update of the
    // thread held, and its number. `late` are the threads with more there than is held.

    const held = new Map();                         // tag -> tree
    const newTree = (author, ref, context) => ({ author, ref, context, start: 0, end: 0,
      top: ZERO32, posts: 0, hashes: 0, nodes: new Map(), lanes: new Map(), late: new Set() });
    const laneOf = (t, th) =>
      t.lanes.get(th) ?? { start: 0, end: 0, at: [], index: -1, latest: 0, last: -1 };
    /** The tree held of `author` under the key `ref` in `context`, or an empty one. */
    async function treeOf(author, ref, context) {
      await ready();
      const hash = await sha256([author, fromHex(ref), named(context)]);
      const tag = toHex(hash.subarray(0, 16));
      return held.get(tag) ?? { tag, ...newTree(author, ref, context) };
    }

    /** The tree a record says, or null for one that is not as `save` writes it. */
    function readTree(tag, bytes) {
      const r = new Reader(bytes);
      try {
        if (r.u8() !== FORMAT) return null;
        const { author, ref, count, top } = readRoot(r.bytes(SIGNED));
        const t = newTree(author, ref, r.bytes(r.u8()).slice());
        Object.assign(t, { tag, end: count, top, start: r.u32(), posts: r.u32(), hashes: r.u32(),
          lanes: null });
        return r.rest().length ? null : t;
      } catch {
        return null;
      }
    }

    /** Before anything is read, each tree's record is. One kept in another format, or not as
     *  long as it says, is deleted, after the files no other names, to be fetched again. */
    const ready = once(async () => {
      const others = [];
      for (const key of await fs.list(at + "t.")) {
        const bytes = (await fs.get(key)) ?? fail("a record that cannot be read");
        const t = readTree(key.slice(at.length + 2), bytes);
        if (t) held.set(t.tag, t);
        else others.push(key);
      }
      if (!others.length) return;
      // The format before had its lanes under tl.
      const files = [...(await fs.list(at + "d.")), ...(await fs.list(at + "tl."))];
      const loose = files.filter((key) => !held.has(key.slice(at.length).split(".")[1]));
      for (const key of [...loose, ...others]) await fs.delete(key);
    });
    const signedRoot = (t) => fs.read(`${at}t.${t.tag}`, 1, SIGNED);

    // A tree has three series of items, each of one size, CHUNK to a file: its log's updates, by
    // their number, and its posts and nodes, in the order they came. They are added to at their
    // end, but for a log paged back, whose older updates go in the places left for them. What a
    // tree's record does not count is not there, so a crash before it is written leaves nothing
    // that counts.
    const fileOf = (t, kind, i) =>
      `${at}d.${t.tag}.${kind}.${Math.floor(i / CHUNK).toString(16).padStart(6, "0")}`;

    /** Items `numbers` of a series, in that order, those that follow close read at once. */
    async function itemsOf(t, kind, numbers) {
      const size = SIZES[kind], out = [];
      const follows = (a, b) => b > a && b < a + NEAR && b % CHUNK > a % CHUNK;
      for (let k = 0, n; k < numbers.length; k += n) {
        for (n = 1; follows(numbers[k + n - 1], numbers[k + n]);) n++;
        const run = numbers.slice(k, k + n), [lo] = run, length = (run.at(-1) - lo + 1) * size;
        const got = await fs.read(fileOf(t, kind, lo), (lo % CHUNK) * size, length);
        if (got?.length !== length) fail("a file that is short");
        for (const i of run) out.push(got.subarray((i - lo) * size, (i - lo + 1) * size));
      }
      return out;
    }

    /** Keep `items` from number `from` on: appended where the file ends there, else the file is
     *  written again with them in their place. */
    async function write(t, kind, from, items) {
      for (let k = 0, n; k < items.length; k += n) {
        const c = (from + k) % CHUNK, key = fileOf(t, kind, from + k), o = c * SIZES[kind];
        n = CHUNK - c;
        const bytes = concat(items.slice(k, k + n)), size = Math.max(0, await fs.size(key));
        if (size === o) {
          await fs.append(key, bytes);
          continue;
        }
        const all = new Uint8Array(Math.max(size, o + bytes.length));
        if (size) all.set((await fs.get(key)) ?? fail("a file that cannot be read"));
        all.set(bytes, o);
        await fs.put(key, all);
      }
    }

    /** Add to what is in memory of `t` what its files have: the updates `log` from number `from`
     *  on, and the next `posts` and `nodes`. */
    function note(t, { from, log, posts, nodes }) {
      for (const row of nodes) t.nodes.set(readU32(row, 0), t.hashes++);
      for (const row of posts) {
        const th = toHex(threadIn(row)), n = readU32(row, 32), lane = laneOf(t, th);
        lane.at[n] = t.posts++;
        lane.start = lane.end ? Math.min(lane.start, n) : n;
        lane.end = Math.max(lane.end, n + 1);
        lane.index = Math.max(lane.index, readU32(row, 36));
        t.lanes.set(th, lane);
        if (lane.end >= lane.latest) t.late.delete(th);
      }
      for (const [i, update] of log.entries()) {
        const th = toHex(threadIn(update)), lane = laneOf(t, th);
        if (from + i < lane.last) continue;
        Object.assign(lane, { last: from + i, latest: readU32(update, 32) });
        t.lanes.set(th, lane);
        if (lane.latest > lane.end) t.late.add(th);
      }
    }

    /** The lanes of `t`, worked out from its files when first asked for. */
    async function lanesOf(t) {
      if (t.lanes) return t.lanes;
      const files = { from: t.start, log: await itemsOf(t, "log", range(t.start, t.end)),
        posts: await itemsOf(t, "posts", range(0, t.posts)),
        nodes: await itemsOf(t, "nodes", range(0, t.hashes)) };
      // Another may have read them meanwhile, and added to them since.
      if (!t.lanes) note(Object.assign(t, { lanes: new Map(), posts: 0, hashes: 0 }), files);
      return t.lanes;
    }

    /** Add to tree `t` the updates `log` from number `from` on, `posts` as they are kept, and
     *  `nodes` by number, and then write its record, its log held from `start`: under `root`, or
     *  with null the one it has. */
    async function save(t, root, adds) {
      const { start = t.start, from = t.end, log = [], posts = [], nodes = new Map() } = adds;
      const signed = root ?? (await signedRoot(t)), { count: end, top } = readRoot(signed);
      await lanesOf(t);
      const fresh = [...nodes].filter(([number]) => !t.nodes.has(number))
        .map(([number, hash]) => concat([u32(number), hash]));
      await write(t, "log", from, log);
      await write(t, "posts", t.posts, posts);
      await write(t, "nodes", t.hashes, fresh);
      await fs.put(`${at}t.${t.tag}`, concat([u8(FORMAT), signed, named(t.context), u32(start),
        u32(t.posts + posts.length), u32(t.hashes + fresh.length)]));
      note(Object.assign(t, { start, end, top }), { from, log, posts, nodes: fresh });
      held.set(t.tag, t);
    }

    /** The trees held in `context`, or with null in any, and with `author` given of theirs
     *  alone, that count. What is kept of the others stays, unread. */
    async function trees(context, author = null) {
      await ready();
      const groups = new Map();                     // author and context -> trees
      for (const t of held.values()) {
        if (context && !equal(t.context, context)) continue;
        if (author && !equal(t.author, author)) continue;
        const k = toHex(t.author) + toHex(t.context);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(t);
      }
      const all = [...groups.values()];
      const stand = await names.standing(all.map((ts) =>
        [ts[0].author, ts[0].context, ts.map((t) => t.ref)]));
      return all.flatMap((ts, i) => ts.filter((t) => stand[i].includes(t.ref)));
    }

    /** Delete the tree of `author` under the key `ref` in `context`. */
    async function drop({ author, ref, context }) {
      await locked(await treeOf(author, ref, context), async (t) => {
        await fs.delete(`${at}t.${t.tag}`);
        held.delete(t.tag);
        for (const file of await fs.list(`${at}d.${t.tag}.`)) await fs.delete(file);
      });
    }

    /** The hashes of the nodes `list` of `t`'s log. Of those before its start it has the peaks
     *  there, and what came with the lanes older than it. */
    async function nodesOf(t, list) {
      await lanesOf(t);
      const places = list.map((node) => t.nodes.get(numberOf(node)) ?? fail(UNBUILT));
      const rows = await itemsOf(t, "nodes", places);
      return rows.map((row) => row.subarray(4));
    }
    /** The top of the first `n` updates of tree `t`, or null where its log starts past them: of
     *  one history, two copies agree. */
    const topAt = async (t, n) =>
      (n < t.start ? null : toHex(await topOf(await nodesOf(t, blocks(n)))));

    /** The posts of `lane` from number `from` to `to`, as they are kept. */
    const keptOf = (t, lane, from, to) => itemsOf(t, "posts", lane.at.slice(from, to));
    /** The link at the end of `lane`, or zero for an empty one. */
    async function endLink(t, { at: places, end }) {
      if (!end) return ZERO32;
      const [row] = await itemsOf(t, "posts", [places[end - 1]]);
      return await linkOf(end - 1, row.subarray(40, 72), idIn(row.subarray(72)));
    }

    // ---- runs, as they are sent ----
    // [from u32][what is before][n u32] n × item. A run goes to the end of what is asked for.
    // Where all of it does not fit in an answer, its end is sent, and the reader pages back. A
    // lane's posts go without their ids, which the reader works out: the number of the post the
    // thread is named by comes last, or -1.

    const logRun = async (t, from, to) => concat([u32(from), ...(await nodesOf(t, blocks(from))),
      u32(to - from), ...(await itemsOf(t, "log", range(from, to)))]);
    function postRun(rows) {
      const opener = rows.find((row) => equal(threadIn(row), idIn(row.subarray(72))));
      return concat([rows[0].subarray(32, 36), rows[0].subarray(40, 72), u32(rows.length),
        ...rows.map((row) => row.subarray(104)), opener?.subarray(32, 36) ?? u32(-1)]);
    }
    function readRun(r, size) {
      const from = r.u32(), isLog = size === UPDATE;
      const before = isLog ? blocks(from).map(() => r.bytes(32)) : r.bytes(32);
      const items = Array.from({ length: r.u32() }, () => r.bytes(size));
      return { from, before, items, opens: isLog ? -1 : r.u32() };
    }

    // ---- serving ----

    async function readable(peer, context) {
      try { return !!(await mayRead(peer, context)); } catch { return false; }
    }

    async function serveRead(peer, r) {
      const context = r.bytes(r.u8()), flags = r.u8(), tail = r.u32(), own = r.bytes(32);
      const asked = new Map(), parts = [];
      for (let n = r.u16(); n > 0; n--) {
        const id = toHex(r.bytes(40)), has = { start: r.u32(), end: r.u32() };
        has.lanes = Array.from({ length: r.u32() }, () => [toHex(r.bytes(32)), r.u32()]);
        asked.set(id, has);
      }
      const wanted = Array.from({ length: r.u16() }, () => [toHex(r.bytes(32)), 0]);
      let room = maxAnswer, empty = true, more = false;
      /** How many go of `n` items, of `size` bytes each and `extra` with them: all of them, or
       *  the last that fit where nothing else is in the answer; else none, and there is more. */
      const goes = (n, size, extra) => {
        const fits = Math.min(n, Math.floor((room - extra) / size));
        more ||= fits < (empty ? 0 : n);
        if (more) return -1;
        empty &&= n === 0;
        room -= extra + fits * size;
        return fits;
      };
      const may = await readable(peer, context);
      for (const t of may ? await trees(context, flags & OWN ? own : null) : []) {
        const has = asked.get(toHex(treeId(t)));
        // Where the two logs do not meet there is nothing to go on from. An asker who is ahead
        // may still lack posts from before.
        if (has && (has.end < t.start || has.start > t.end)) continue;
        // With the tree to itself, so that its root, updates and lanes are of one moment.
        await locked(t, () => answer(t, has));
        if (more) break;
      }
      return concat([u8(more ? 1 : 0), u16(parts.length), ...parts]);

      /** Answer for tree `t`, of which the asker holds `has`: its root and the updates that are
       *  new, then the lanes wanted, each from where the asker's ends. An asker with nothing of
       *  the tree may want every lane, or with `tail` those the log it gets names. */
      async function answer(t, has) {
        const N = t.end, mine = equal(t.author, own), logs = mine || flags & LOGS;
        const first = tail && !mine ? Math.max(t.start, N - tail) : t.start;
        const from = has ? has.end : logs ? first : N, news = !has || from < N;
        const asks = new Map([...wanted, ...(has?.lanes ?? [])]);
        if (flags & LANES && !has) {
          for (const [th, l] of await lanesOf(t)) {
            if (!tail || l.last >= from) asks.set(th, 0);
          }
        }
        if (asks.size) await lanesOf(t);
        const sends = [...asks].map(([th, had]) => ({ th, had, l: laneOf(t, th) }))
          .filter(({ l, had }) => l.end > had && (!had || had >= l.start))
          .sort((a, b) => a.l.index - b.l.index);
        if (!sends.length && !(logs && news)) return;
        const updates = goes(news ? N - from : 0, UPDATE, SIGNED + HEAD);
        if (updates < 0) return;
        const start = has?.start ?? N - updates, picked = [];
        for (const { th, had, l } of sends) {
          const path = await nodesOf(t, wayUp(start, l.index).beside);
          const whole = l.end - (had || Math.max(l.start, tail ? l.end - tail : 0));
          const n = goes(whole, FIELDS, 100 + 32 * path.length);
          if (n < 0) break;
          const head = [fromHex(th), u32(l.index), u8(path.length), ...path];
          picked.push({ l, head, from: l.end - n });
        }
        if (!news && !picked.length) return;
        const rows = await itemsOf(t, "posts",
          picked.flatMap(({ l, from }) => l.at.slice(from, l.end)));
        parts.push(concat([u8(news ? 1 : 0), ...(news
          ? [await signedRoot(t), await logRun(t, N - updates, N)] : [treeId(t)]),
        u16(picked.length), ...picked.flatMap(({ l, from, head }) =>
          [...head, postRun(rows.splice(0, l.end - from))])]));
      }
    }

    async function serveList(peer, r) {
      const every = r.u8() === 1, context = r.bytes(r.u8()), may = new Map(), rows = [];
      for (const t of await trees(every ? null : context)) {
        const c = toHex(t.context);
        if (!may.has(c)) may.set(c, await readable(peer, t.context));
        if (!may.get(c)) continue;
        const lanes = [...(await lanesOf(t))].filter(([, l]) => l.end);
        rows.push(concat([named(t.context), treeId(t), u32(t.start), u32(t.end),
          u32(lanes.length),
          ...lanes.flatMap(([th, l]) => [fromHex(th), u32(l.start), u32(l.end)])]));
      }
      return concat([u32(rows.length), ...rows]);
    }

    /** Of each log or lane asked for the items before a number: a one and their run, or a zero where
     *  there are none here, or no room is left. */
    async function serveOlder(peer, r) {
      const context = r.bytes(r.u8()), may = await readable(peer, context), parts = [];
      const all = new Map((may ? await trees(context) : []).map((t) => [toHex(treeId(t)), t]));
      let room = maxAnswer;
      for (let k = r.u16(); k > 0; k--) {
        const t = all.get(toHex(r.bytes(40))), thread = r.bytes(32), start = r.u32(), n = r.u32();
        const isLog = equal(thread, ZERO32), size = isLog ? UPDATE : FIELDS;
        if (t) await lanesOf(t);
        const has = t && (isLog ? t : laneOf(t, toHex(thread)));
        const from = has && Math.max(has.start, start - n, start - Math.floor((room - HEAD) / size));
        if (!t || from >= start || has.end < start) {
          parts.push(u8(0));
          continue;
        }
        const run = isLog ? await logRun(t, from, start) : postRun(await keptOf(t, has, from, start));
        parts.push(u8(1), run);
        room -= run.length;
      }
      return concat(parts);
    }

    /** A peer's frame for this store, as the app hands it on: a request, answered with the
     *  reply; a push, answered with what onPush answers; false for neither. */
    async function onFrame(peer, frame) {
      if (!(frame instanceof Uint8Array)) return EMPTY;
      const r = new Reader(frame.subarray(1));
      try {
        if (frame[0] === READ) return await serveRead(peer, r);
        if (frame[0] === LIST) return await serveList(peer, r);
        if (frame[0] === OLDER) return await serveOlder(peer, r);
        if (frame[0] === PUSH) {
          const context = r.bytes(r.u8()).slice(), threads = [];
          while (r.o < r.b.length) threads.push(r.bytes(32).slice());
          return await onPush(peer, context, threads);
        }
      } catch {
        return EMPTY;                  // a malformed frame gets nothing
      }
      return false;
    }

    // ---- reading from peers ----

    async function request(peer, type, parts) {
      const got = await send(peer, concat([u8(type), ...parts]), true);
      if (got[0] !== 1) fail("no answer");
      return got.subarray(1);
    }

    /** Check a root newer than the one held: signed by its author's key, which may sign now.
     *  Answers whether its tree would count. */
    async function admitted({ bytes, author, ref, top }, { context, peer }) {
      const k = await names.keyOf(author, ref, peer), others = await trees(context, author);
      const refs = [...others.map((t) => t.ref), ref];
      const [stand] = await names.standing([[author, context, refs]]);
      if (k && !stand.includes(ref)) return false;
      const signs = [DOMAIN_ROOT, named(context), bytes.subarray(0, ROOT)];
      if (!k || !(await signedBy(k.key, bytes.subarray(ROOT), signs))) {
        fail("a bad root signature");
      }
      if ((await names.admit(author, ref, peer, context, top)) !== true) {
        fail("a root from a retired key");
      }
      return true;
    }

    /** Ask `peer` for the items before some number of logs and lanes of `context`, all at once:
     *  `asks` are [tree, thread or null for its log, number, how many at most]. Answers for each the
     *  run that ends there, or null for none. */
    async function askOlder(peer, context, asks) {
      if (!asks.length) return [];
      const r = new Reader(await request(peer, OLDER, [named(context), u16(asks.length),
        ...asks.flatMap(([t, thread, start, n]) =>
          [treeId(t), thread ?? ZERO32, u32(start), u32(n)])]));
      return asks.map(([, thread]) =>
        (r.b.length && r.u8() ? readRun(r, thread ? FIELDS : UPDATE) : null));
    }

    /** `run`, of the lane in `thread` of tree `t` or with null of its log, from the `end` held:
     *  where it starts later, as all did not fit, it is paged back to there, or null where the
     *  peer has it from later on only. */
    async function reach(peer, t, thread, run, end) {
      while (run.from > end) {
        const [got] = await askOlder(peer, t.context, [[t, thread, run.from, run.from - end]]);
        if (!got) return null;
        if (!got.items.length || got.from + got.items.length !== run.from) fail(ASTRAY);
        run = { ...got, opens: Math.min(got.opens, run.opens),
          items: [...got.items, ...run.items] };
      }
      return run;
    }

    /** Check that `update` is number `index` of the log of `t`, held from `start`, with `nodes`
     *  about to be added: the one held there, or before `start` the one its `path` proves, whose
     *  hashes go to `nodes` too. */
    async function check(t, start, nodes, index, update, path) {
      const { peak, beside } = wayUp(start, index);
      let top = await leafHash(update);
      for (const [i, [lo]] of beside.entries()) {
        top = await (lo < index ? nodeHash(path[i], top) : nodeHash(top, path[i]));
      }
      const signed = nodes.get(numberOf(peak)) ?? (await nodesOf(t, [peak]))[0];
      if (!equal(top, signed)) fail(UNBUILT);
      beside.forEach((node, i) => nodes.set(numberOf(node), path[i]));
    }

    /** One tree's part of an answer, from `r`: its root and the updates that are new, or only its
     *  name; and lanes. */
    function readPart(r) {
      const root = r.u8() ? readRoot(r.bytes(SIGNED).slice()) : null;
      const log = root && readRun(r, UPDATE);
      const author = root?.author ?? r.bytes(32).slice(), ref = root?.ref ?? readRef(r);
      const lanes = Array.from({ length: r.u16() }, () => ({ thread: r.bytes(32).slice(),
        index: r.u32(), path: Array.from({ length: r.u8() }, () => r.bytes(32)),
        run: readRun(r, FIELDS) }));
      return { root, log, author, ref, lanes };
    }
    /** Take what `readPart` read: each lane on its own, as of an update in the log held, or one
     *  proven by its path. It goes with the tree it was asked for by, `ctx.asked`: where
     *  another sync has put one there meanwhile, or it is gone, it is asked for again, and
     *  nobody is to blame. */
    async function take({ root, log, author, ref, lanes }, ctx) {
      const { context, peer } = ctx;
      try {
        const now = await treeOf(author, ref, context), had = ctx.asked.has(now.tag);
        const t = ctx.asked.get(now.tag) ?? now, newer = root && (!had || root.count > t.end);
        if (newer && !(await admitted(root, ctx))) return;
        if (newer && log.from + log.items.length !== root.count) {
          fail("updates that do not lead to the signed top");
        }
        // What did not fit is asked for before the tree is locked, as the peer may never answer.
        if (had) {
          await lanesOf(t);
          if (newer) log = await reach(peer, t, null, log, t.end) ?? fail(ASTRAY);
          for (const l of lanes) {
            const { end } = laneOf(t, toHex(l.thread));
            if (end) l.run = await reach(peer, t, l.thread, l.run, end);
          }
        }
        const joined = lanes.filter((l) => l.run);         // the others wait for who can fill the gap
        await locked(t, async () => {
          if (held.get(t.tag) === ctx.asked.get(t.tag)) await takeIn(t, root, log, joined, ctx);
          else ctx.again = true;
        });
      } catch (e) { ctx.faults.push({ peer, author, thread: null, why: e.message }); }
    }

    /** Add to tree `t`, held or empty, what `take` has of it. */
    async function takeIn(t, root, log, lanes, ctx) {
      const has = held.has(t.tag), { author, ref } = t, { context, peer } = ctx;
      if (!has && !root) return;
      if (has && root?.count === t.end && !equal(root.top, t.top)) {
        fail("a fork: two histories of one length");
      }
      const news = root && (!has || root.count > t.end), nodes = new Map();
      const from = has ? t.end : log.from, start = has ? t.start : from;
      const updates = news ? log.items.slice(from - log.from) : [];
      if (news) {
        const before = has ? await nodesOf(t, blocks(from)) : log.before;
        if (!equal(await topOf(await add(before, from, updates, nodes)), root.top)) {
          fail(has ? "a rewrite: the history does not extend the one held"
            : "updates that do not lead to the signed top");
        }
      }
      const came = new Map();                       // thread, in hex -> its posts, as kept
      await lanesOf(t);
      for (const { thread, index, path, run } of lanes) {
        try {
          const th = toHex(thread), lane = laneOf(t, th), end = run.from + run.items.length;
          if (!run.items.length) fail(UNBUILT);
          if (end <= lane.end || came.has(th)) continue;
          if (lane.end && run.from > lane.end) {       // begun meanwhile, and this does not go on from it
            ctx.again = true;
            continue;
          }
          const rest = lane.end ? { ...run, from: lane.end, before: await endLink(t, lane),
            items: run.items.slice(lane.end - run.from) } : run;
          const { rows, link } = await chain(author, thread, index, rest);
          await check(t, start, nodes, index, concat([thread, u32(end), link]), path);
          came.set(th, rows);
          if (!lane.end && !ctx.tail) ctx.back.push([t, thread]);
        } catch (e) { ctx.faults.push({ peer, author, thread, why: e.message }); }
      }
      if (!news && !came.size) return;
      const posts = [...came.values()].flat();
      await save(t, news ? root.bytes : null, { start, from, log: updates, posts, nodes });
      took += 1 + posts.length;
      if (!has && updates.length && !ctx.tail) ctx.back.push([t, null]);
      for (const th of came.keys()) ctx.changed.push({ context, author, ref, thread: fromHex(th) });
    }

    let took = 0;                                 // what was taken, by any sync
    /** Take from each of `peers` what is new in `context`: with `what` a list of threads, every
     *  author's lane in them; "logs", every tree's log; "all", the logs and every lane they show
     *  to be behind; "own", the same of this author's trees alone; and the lanes in `threads`
     *  beside. A log or lane not held comes whole, or its last `tail` items, and this node's own
     *  logs come whole. "All" with no `tail` also reads back what is held from past its start. A
     *  peer is asked again while its answer says there is more, or a lane is behind, and only
     *  while something comes, to this sync or another beside it. Answers { changed, faults }. */
    async function sync(peers, context = EMPTY, what = "all", { tail = 0, threads = [] } = {}) {
      const changed = [], faults = [], self = await names.self().catch(() => null);
      const flags = WANTS[what] ?? 0, wanted = flags ? threads : what, all = flags & LANES;
      const own = self?.id ?? ZERO32, author = flags & OWN ? own : null;
      await eachPeer(peers, async (peer) => {
        const ctx = { peer, context, tail, changed, faults, back: [], asked: new Map(), again: false };
        try {
          for (let more = true; ;) {
            const before = took, parts = [];
            ctx.asked.clear();
            for (const t of await trees(context, author)) {
              ctx.asked.set(t.tag, t);
              if (all || wanted.length) await lanesOf(t);
              const asks = new Set([...(all ? t.late : []),
                ...wanted.map(toHex).filter((th) => laneOf(t, th).end)]);
              more ||= all && t.late.size > 0;
              parts.push(concat([treeId(t), u32(t.start), u32(t.end), u32(asks.size),
                ...[...asks].flatMap((th) => [fromHex(th), u32(laneOf(t, th).end)])]));
            }
            if (!more) break;
            const reply = await request(peer, READ, [named(context), u8(flags), u32(tail), own,
              u16(parts.length), ...parts, u16(wanted.length), ...wanted]);
            if (!reply.length) break;
            const r = new Reader(reply);
            more = r.u8() === 1;
            const read = Array.from({ length: r.u16() }, () => readPart(r)), taken = [];
            for (const part of read) {
              if (author && !equal(part.author, author)) continue;      // it was not asked for
              if (await accepts(part.author, context)) taken.push(part);
            }
            await names.fetch?.(taken.map((part) => part.author), peer);
            for (const part of taken) await take(part, ctx);
            // Of a log or lane too long for an answer the end came.
            await readBack(ctx.back.splice(0), ctx);
            const behind = [];
            for (const t of all && !tail ? await trees(context, author) : []) {
              behind.push([t, null]);
              for (const [th, l] of await lanesOf(t)) if (l.start) behind.push([t, fromHex(th)]);
            }
            await readBack(behind, ctx);
            if (took === before && !ctx.again) break;
            more ||= ctx.again;
            ctx.again = false;
          }
        } catch (e) { faults.push({ peer, why: e.message }); }
      });
      return { changed, faults };
    }

    /** Read each of `of`, [tree, thread or null for its log], back as far as the peer has it. */
    async function readBack(of, { peer, context, changed }) {
      const got = new Set();
      for (let more = true; more;) {
        const came = await olderIn(peer, context, of, 0xffffffff);
        for (const [i, [t, thread]] of of.entries()) {
          if (!came[i] || !thread || got.has(i)) continue;
          got.add(i);
          changed.push({ context, author: t.author, ref: t.ref, thread });
        }
        more = came.some((n) => n !== null);
      }
    }

    /** Fetch from `peer` up to `n` items before those held of each of `of`, [tree, thread or null
     *  for its log], in one request. They need no signature, as they must lead to what is held.
     *  Each is taken or refused alone. Answers for each how many came, 0 where another sync was
     *  first, or null where the peer has none or it was refused; and fails only where one was
     *  refused and nothing came of the others. */
    async function olderIn(peer, context, of, n) {
      for (const [t] of of) await lanesOf(t);
      const has = ([t, thread]) => (thread ? laneOf(t, toHex(thread)) : t), out = of.map(() => null);
      const asks = of.map((x, i) => [...x, has(x).start, n, i]).filter(([, , start]) => start);
      const runs = await askOlder(peer, context, asks);
      let failed = null;
      for (const [k, [t, thread, start, , i]] of asks.entries()) {
        if (!runs[k]) continue;
        try {
          out[i] = await locked(t, async () => await takeOlder(t, thread, start, runs[k]));
        } catch (e) { failed ??= e; }
      }
      if (failed && out.every((n) => n === null)) throw failed;
      return out;
    }
    /** Add to the lane in `thread` of tree `t`, or with null to its log, held from `start` as it was
     *  asked for, the run before that. */
    async function takeOlder(t, thread, start, run) {
      const lane = thread ? laneOf(t, toHex(thread)) : t, { from, before, items } = run;
      if (held.get(t.tag) !== t) return null;             // deleted meanwhile
      if (lane.start !== start) return 0;
      if (!items.length || from + items.length !== start) fail(ASTRAY);
      if (thread) {
        const { rows, link } = await chain(t.author, thread, lane.index, run);
        const [first] = await keptOf(t, lane, start, start + 1);
        if (!equal(link, first.subarray(40, 72))) fail(ASTRAY);
        await save(t, null, { posts: rows });
      } else {
        const nodes = new Map(), top = await topOf(await add(before, from, items, nodes));
        if (toHex(top) !== (await topAt(t, start))) fail(ASTRAY);
        await save(t, null, { start: from, from, log: items, nodes });
      }
      took += items.length;
      return items.length;
    }

    /** Fetch from `peer`, in one request, up to `n` items before those held of each of `of`, as
     *  `lanes` and `logs` answer them: { author, ref, thread }, with no thread for a log, and with
     *  no ref each of the author's trees. Answers how many came. */
    async function older(peer, context, of, n) {
      const all = await trees(context), asks = [];
      for (const { author, ref, thread = null } of of) {
        if (!(await accepts(author, context))) continue;
        for (const t of all) {
          if (equal(t.author, author) && (!ref || t.ref === ref)) asks.push([t, thread]);
        }
      }
      for (;;) {
        const came = await olderIn(peer, context, asks, n), sum = came.reduce((a, b) => a + b, 0);
        if (sum || !came.includes(0)) return sum;
      }
    }

    /** What `peer` says it holds that this node may read, in `context` or with null in any:
     *  [{ context, author, ref, thread, start, end }], thread null for a tree's log. */
    async function list(peer, context = null) {
      const parts = [u8(context ? 0 : 1), named(context ?? EMPTY)], out = [];
      const r = new Reader(await request(peer, LIST, parts));
      for (let n = r.u32(); n > 0; n--) {
        const tree = { context: r.bytes(r.u8()).slice(), author: r.bytes(32).slice(),
          ref: readRef(r) };
        out.push({ ...tree, thread: null, start: r.u32(), end: r.u32() });
        for (let k = r.u32(); k > 0; k--) {
          out.push({ ...tree, thread: r.bytes(32).slice(), start: r.u32(), end: r.u32() });
        }
      }
      return out;
    }

    async function push(peers, context, threads) {
      const frame = concat([u8(PUSH), named(context), ...threads]);
      await Promise.all(peers.map((p) => send(p, frame).catch(() => {})));
    }

    // ---- writing ----

    /** New posts after those of tree `t`, each { thread, kind, parent, body, after }: `thread`
     *  null starts a thread, and "previous" is the thread of the item before. Its time is past
     *  that of any made here before, as a thread goes by its first post, and two may not be
     *  the same; and past `after`, that of another device's post, whose clock may be ahead. A
     *  post holds its body's hash and length, and the body is the caller's to keep. Answers [{
     *  thread, post }]. */
    async function makePosts(t, items) {
      const made = [];
      let previous = null;
      await lanesOf(t);
      for (const item of items) {
        const body = item.body ?? EMPTY;
        const thread = item.thread === "previous" ? previous : item.thread;
        const lane = laneOf(t, thread && toHex(thread));
        const [prior] = await keptOf(t, lane, lane.end - 1, lane.end);
        const past = [wrote, item.after ?? 0, prior ? timeOf(prior.subarray(72)) : 0];
        wrote = Math.max(now(), ...past.map((ms) => ms + 1));
        const fields = concat([timeBytes(wrote), u8(item.kind ?? 0),
          item.parent ?? new Uint8Array(64), await sha256([body]), u32(body.length)]);
        const id = await idOf(t.author, thread ?? ZERO32, fields);
        previous = thread ?? id;
        made.push({ thread: previous, post: concat([id, fields]) });
      }
      return made;
    }

    /** What `made` adds to tree `t`, as `save` takes it, an update of each lane it is in and its
     *  posts; and the root that makes, with all that its key signs. A signature shows who signed
     *  and not that it knew the newest, so a lane is only added to where the log held shows that
     *  this is its end. */
    async function grown(t, made) {
      const log = [], posts = [], nodes = new Map();
      await lanesOf(t);
      for (const [th, added] of byThread(made)) {
        const lane = laneOf(t, th), thread = fromHex(th), { end } = lane;
        const opener = added.findIndex((post) => equal(thread, idIn(post)));
        if (opener < 0 && Math.max(lane.last, lane.index + 1) < t.start) {
          fail("page back first: this node does not hold its log that far");
        }
        if (lane.latest > end) {
          fail("sync the thread first: this node does not have the end of its lane");
        }
        const run = { from: end, before: await endLink(t, lane), opens: end + opener,
          items: added.map((post) => post.subarray(32)) };
        const { rows, link } = await chain(t.author, thread, t.end + log.length, run);
        posts.push(rows);
        log.push(concat([thread, u32(end + added.length), link]));
      }
      const peaks = await add(await nodesOf(t, blocks(t.end)), t.end, log, nodes);
      const root = concat([treeId(t), u32(t.end + log.length), await topOf(peaks)]);
      return { adds: { log, posts: posts.flat(), nodes }, root,
        signs: [DOMAIN_ROOT, named(t.context), root] };
    }

    /** Add `made` to tree `t` under one signature: `sig` where the key is not here. */
    async function sign(t, made, sig = null) {
      const { adds, root, signs } = await grown(t, made);
      const signed = sig ?? (await host.call("identity/sign-hybrid", signs));
      await save(t, concat([root, signed]), adds);
      return { links: made.map(({ post }) => concat([t.author, idIn(post)])),
        posts: made.map(({ thread, post }) =>
          ({ thread, id: idIn(post).slice(), bodyHash: post.slice(105, 137) })) };
    }

    /** Write posts in this node's own lanes under `context` (`makePosts`' items), under one
     *  signature, after `again`, posts of this author's as they are ({ thread, post }). Answers
     *  { links, posts }, each post with its body's hash. */
    async function publish(context, items, again = []) {
      const { id, ref } = await names.self();
      return await locked(await treeOf(id, ref, context), async (t) =>
        await sign(t, [...again, ...(await makePosts(t, items))]));
    }

    /** Start a thread whose id is its context, as a circle is: the id commits to this author,
     *  so nobody else can start it. Answers what `publish` does, and `context`. */
    async function create(first, more = []) {
      const { id, ref } = await names.self();
      const after = more.map((m) => ({ ...m, thread: "previous" }));
      const items = [{ ...first, thread: null }, ...after];
      const made = await makePosts(newTree(id, ref, EMPTY), items), context = made[0].thread;
      return { ...(await publish(context, [], made)), context };
    }

    /** Begin the tree of author `id` under the key `ref` in `context`, where it has none, with
     *  `posts`, `signedPosts`' as they are: a post's id has the author in it, and not the key.
     *  `sig` is the root's signature where the key is not this node's (`draft`). */
    async function startOver(context, { id, ref }, posts, sig = null) {
      await locked(await treeOf(id, ref, context), async (t) => {
        if (!held.has(t.tag)) await sign(t, posts, sig);
      });
    }

    /** What a key that is not this node's signs for `startOver` to begin a tree with `posts`
     *  and then new ones, `publish`'s `items`: { posts, message }, all the posts and the bytes
     *  to sign. Nothing is written. */
    async function draft(context, { id, ref }, posts, items = []) {
      const t = newTree(id, ref, context), all = [...posts, ...(await makePosts(t, items))];
      return { posts: all, message: concat((await grown(t, all)).signs) };
    }

    // ---- reading what is held ----

    /** The posts held of tree `t`, in `threads`, in hex, or with null in all; `index` is a
     *  post's number in its lane. */
    async function postsIn(t, threads = null) {
      const lanes = await lanesOf(t), of = threads ?? [...lanes.keys()];
      const places = of.flatMap((th) => Object.values(laneOf(t, th).at)).sort((a, b) => a - b);
      return (await itemsOf(t, "posts", places)).map((row) => {
        const post = row.slice(72), id = post.slice(0, 32);
        return { author: t.author.slice(), ref: t.ref, thread: threadIn(row).slice(),
          index: readU32(row, 32), post, time: timeOf(post), id, kind: post[40],
          parent: { author: post.slice(41, 73), id: post.slice(73, 105) },
          bodyHash: post.slice(105, 137), blen: readU32(post, 137),
          link: concat([t.author, id]) };
      });
    }

    /** `author`'s posts held under `context`, or with null everyone's, in `threads`, any list
     *  of thread ids, or with null in all, in each of the trees, oldest first. One that two
     *  trees have, as another key signed it again, is there once. */
    async function posts(author, context = EMPTY, threads = null) {
      const keys = threads && [...new Set(Array.from(threads, toHex))], out = new Map();
      for (const t of await trees(context, author)) {
        for (const p of await postsIn(t, keys)) out.set(toHex(p.id), p);
      }
      return [...out.values()].sort((a, b) => a.time - b.time || a.index - b.index);
    }

    /** The posts of tree `t` in the order they were signed, as a post's time is only its
     *  writer's word: { posts, whole }, each post as `posts` has it but its id in hex, with the
     *  `count` of updates it is surely in, and whether that is `exact`: a post may have come
     *  sooner where the log held begins after another update of its thread. `whole` is whether
     *  they are all the tree has. */
    async function signedPosts(t) {
      const lanes = await lanesOf(t), met = [], told = new Set();
      const left = new Map([...lanes.keys()].map((th) => [th, []]));
      // One that no update held is of came before those, and so in the first if that is all.
      const before = { count: t.start, exact: t.start === 1 };
      for (const p of await postsIn(t)) {
        left.get(toHex(p.thread)).push({ ...p, id: toHex(p.id), ...before });
      }
      const whole = !t.start && [...lanes].every(([th, l]) => left.get(th).length >= l.latest);
      for (const of of left.values()) of.sort((a, b) => b.index - a.index);
      for (const [i, update] of (await itemsOf(t, "log", range(t.start, t.end))).entries()) {
        const th = toHex(threadIn(update)), of = left.get(th), n = readU32(update, 32);
        const after = !t.start || told.has(th);
        while (of.at(-1)?.index < n) {
          const p = of.pop();
          met.push({ ...p, count: t.start + i + 1, exact: after || p.index === n - 1 });
        }
        told.add(th);
      }
      return { posts: [...[...left.values()].flatMap((of) => of.reverse()), ...met], whole };
    }

    /** `f` of each tree held under `context` and its lanes, all in one list. */
    async function each(context, f) {
      const out = [];
      for (const t of await trees(context)) {
        const tree = { author: t.author, ref: t.ref };
        out.push(...f([...(await lanesOf(t))]).map((x) => ({ ...tree, ...x })));
      }
      return out;
    }

    /** The lanes held under `context`: { author, ref, thread, start, end, latest }: the posts
     *  from `start` to `end`, a count that an update proves, and `latest` the count in the last
     *  update of the thread held, so a lane with more there is behind. */
    const lanes = (context = EMPTY) => each(context, (all) => all.filter(([, l]) => l.end)
      .map(([th, { start, end, latest }]) =>
        ({ thread: fromHex(th), start, end, latest: Math.max(end, latest) })));

    /** The threads the logs and lanes held under `context` show, each tree's newest first:
     *  { author, ref, thread, count, held }, `held` how far the lane held goes, 0 for none. */
    const threads = (context = EMPTY) => each(context, (all) =>
      all.sort(([, a], [, b]) => Math.max(b.last, b.index) - Math.max(a.last, a.index))
        .map(([th, l]) =>
          ({ thread: fromHex(th), count: Math.max(l.latest, l.end), held: l.end })));

    /** The logs held under `context`: { author, ref, start, end }, so that a log held from past
     *  its first update shows. */
    const logs = async (context = EMPTY) =>
      (await trees(context)).map(({ author, ref, start, end }) => ({ author, ref, start, end }));

    const authors = async (context = EMPTY) =>
      [...new Map((await trees(context)).map((t) => [toHex(t.author), t.author])).values()];

    return { onFrame, sync, heads: trees, drop, signedPosts, topAt, startOver, draft, older,
      list, push, publish, create, posts, lanes, threads, logs, authors, names };
  }

  return { open, newest };
})();
