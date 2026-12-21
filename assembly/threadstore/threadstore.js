// threadstore: threads kept as lanes, one author's posts in one thread, under signed roots.
//
// There is one structure, a LOG: items numbered from 0, the leaves of an append-only Merkle
// tree shaped as RFC 6962's. The PEAKS of n items are the tops of the full subtrees they make,
// one for each 1 bit of n, largest first, and the TOP folds them from the right. A copy of a log
// is its items from some number, `start`, to its end, with the peaks of those before. A PIECE is
// a run of items with the peaks before it and the tops of the subtrees after it, up to a count:
// whatever run it is, it checks against that count's top alone.
//
// A TREE is one author's, under one key, in one context: a log of updates, `thread | count |
// top`, whose count and top the key signs as the tree's ROOT, and a LANE for each thread, the
// log of the author's posts in it, as an update in the tree's log has it. A new key starts a new
// tree, which may START OVER: it has every post the author takes as theirs, signed again, and
// no earlier key's tree counts any more. A log only ever extends: a node takes nothing that
// does not, and a node that keeps takes every log from 0.
//
//   const store = Threadstore.open({
//     send(peer, frame, reply),          how a frame reaches a peer: the app's, which says how
//                                        its own frames are told apart from this one's; with
//                                        `reply`, its answer as netSend gives it
//     names: { self(), keyOf(author, ref, peer), admit(author, ref, peer), after(author, a, b),
//              listed(trees), compared(found) },
//                                        who signs. A root names its key by `ref`, 4 bytes
//                                        that mean nothing here: self() answers { id, ref,
//                                        key, held, leftOut }, keyOf { key } or null, admit
//                                        whether ref is a key the author signs with now, after
//                                        whether key a took the place of key b, and listed
//                                        those of `trees`, { author, ref }, whose key is their
//                                        author's still. `held` is why this node may not sign
//                                        yet, if it may not, and until it may, compared()
//                                        hears what peers have of its trees.
//                                        `leftOut` are the posts under an earlier key that
//                                        the author does not take as theirs, by id in hex,
//                                        and `use`, while held, the peer, in hex, whose copy
//                                        of its trees replaces another history here
//     mayRead(peer, author, context),    whether `peer` may read there (default: anyone)
//     accepts(author, context),          whether this node takes that author's trees there
//     keeps(context),                    whether this node keeps all there, every log from 0
//     onPush(peer, context, threads),    a peer has something new (default: sync them with it)
//   });
//
// The requests, the root, the records and the chunks are as docs/THREADSTORE.md has them. A
// post names its body by hash and length: the body is the application's to keep and fetch, as a
// blob (blobs.js).

const Threadstore = (() => {
  "use strict";

  const POST = 141, UPDATE = 68, ROOT = 112, SIGNED = ROOT + 3373, ED = 32;
  const DOMAIN_ROOT = utf8Encode("threadstore-root-v6\0");
  const READ = 1, LIST = 2, OLDER = 3, PUSH = 4;
  const ANY = 0xffffffff, MAX_ANSWER = 1 << 20, FORMAT = 2;

  const fail = (why) => { throw new Error("threadstore: " + why); };
  const timeOf = (p) => p.subarray(0, 8).reduce((v, x) => v * 256 + x, 0);
  const timeBytes = (ms) => Uint8Array.from({ length: 8 }, (_, i) => Math.floor(ms / 256 ** (7 - i)) % 256);
  const threadIn = (update) => toHex(update.subarray(0, 32));
  const idIn = (p) => p.subarray(8, 40);
  const named = (b) => concat([u8(b.length), b]);
  const treeId = (author, ref) => concat([author, u32(ref)]);
  const hashes = (list) => [u8(list.length), ...list];
  const readHashes = (r) => Array.from({ length: r.u8() }, () => r.bytes(32).slice());
  const readPeaks = (r, n) => blocks(n).map(() => r.bytes(32).slice());
  const sameHashes = (a, b) => a.length === b.length && a.every((h, i) => equal(h, b[i]));
  /** `f` of each of `list`, one after another. */
  async function each(list, f) {
    const out = [];
    for (const x of list) out.push(await f(x));
    return out;
  }
  /** A root's fields, `over` whether its tree starts over. Its last 39 bytes are unused. */
  const readRoot = (b) => ({ bytes: b, author: b.subarray(0, 32), ref: readU32(b, 32),
    count: readU32(b, 36), top: b.subarray(40, 72), over: b[72] === 1 });

  /** The id of `post` in `thread`: the hash of its author, its thread and every other field,
   *  with the thread zero for a thread's first post, whose id is the thread id. A post made
   *  with its id still zero is a first post where `thread` is zero too. */
  const idOf = (author, thread, post) => sha256([author,
    equal(thread, idIn(post)) ? ZERO32 : thread, post.subarray(0, 8), post.subarray(40)]);

  // ---- the tree, kept as peaks ------------------------------------------------------------------

  /** A leaf: an update's hash, and a post's id, already a hash of all of it that every post
   *  is checked against before it is added. Its 173 bytes hashed are not a node's 65. */
  const leafHash = (item) => (item.length === POST ? idIn(item) : sha256([u8(0), item]));
  const nodeHash = (left, right) => sha256([u8(1), left, right]);

  /** Where the peaks of `n` items stand: [first item, size] of each, largest first. */
  function blocks(n) {
    const out = [];
    for (let size = 2 ** 31, lo = 0; size >= 1; size /= 2) if (n - lo >= size) { out.push([lo, size]); lo += size; }
    return out;
  }

  /** The peaks of the first `n` items with `more` after them, [size, top] of each subtree, left
   *  to right: a subtree that completes one twice its size is hashed into it, and each so made
   *  goes to `nodes`. */
  async function extend(peaks, n, more, nodes = []) {
    const out = [...peaks];
    for (let [size, h] of more) {
      for (n += size; n % (2 * size) === 0; size *= 2) {
        h = await nodeHash(out.pop(), h);
        nodes.push(h);
      }
      out.push(h);
    }
    return out;
  }

  /** The peaks of `n` items with `items` added, and the nodes they complete to `nodes`. */
  const add = async (peaks, n, items, nodes) =>
    await extend(peaks, n, await each(items, async (x) => [1, await leafHash(x)]), nodes);

  async function topOf(peaks) {
    let h = peaks[peaks.length - 1] ?? ZERO32;
    for (let i = peaks.length - 2; i >= 0; i--) h = await nodeHash(peaks[i], h);
    return h;
  }

  /** The subtrees after the first `m` items that, with their peaks, make the peaks of the first
   *  `c`: [first item, size] of each, left to right. */
  function after(m, c) {
    const out = [], walk = (lo, size) => {
      if (lo >= m) out.push([lo, size]);
      else if (lo + size > m) { walk(lo, size / 2); walk(lo + size / 2, size / 2); }
    };
    for (const [lo, size] of blocks(c)) walk(lo, size);
    return out;
  }

  // ---- logs: { key, size, start, before, end, peaks } -------------------------------------
  // A log's items are kept in CHUNKs, files each of the items from one multiple of CHUNK to
  // the next, or from the log's start in its first, and named by their first item. Each item is
  // followed by the NODES it completes, the tops of the subtrees of 2 items or more that end
  // with it, smallest first, so the first i items complete i − popcount(i) of them. Where a
  // log starts and ends, and its peaks there, are in a record written after its chunks: a
  // crash before it leaves more in a chunk than counts, written over when one is added. A log
  // only grows at its end, and back from its start when it is paged back.

  const CHUNK = 1024;
  const nodesTo = (i) => i - blocks(i).length;
  const newLog = (key, size, start = 0, before = []) =>
    ({ key, size, start, before, end: start, peaks: before });
  const logBytes = (log) => [u32(log.start), ...log.before, u32(log.end), ...log.peaks];
  function readLog(r, key, size) {
    const start = r.u32(), before = readPeaks(r, start), end = r.u32();
    return { ...newLog(key, size, start, before), end, peaks: readPeaks(r, end) };
  }

  /** The first item in the chunk that holds item `i` of `log`, which names its file. */
  const firstOf = (log, i) => Math.max(i - (i % CHUNK), log.start);
  /** Where the chunk that holds item `i` ends. */
  const chunkEnd = (i) => i - (i % CHUNK) + CHUNK;
  /** The path a lane keeps, where `log`, its tree's, starts past its update. */
  const keptPath = (log, l) => (l.index < log.start ? l.path : []);
  const chunkKey = (log, first) => `${log.key}.${first.toString(16).padStart(8, "0")}`;
  /** Where item `i` is in the chunk from item `first`: after the items before it, and the
   *  nodes they complete. */
  const offsetIn = (log, first, i) =>
    (i - first) * log.size + 32 * (nodesTo(i) - nodesTo(first));

  /** Items `lo` to `hi` of `log`, read a run from each chunk they are in. */
  async function itemsOf(log, lo, hi) {
    const out = [];
    for (let i = lo; i < hi;) {
      const first = firstOf(log, i), stop = Math.min(hi, chunkEnd(first));
      const at = offsetIn(log, first, i);
      const length = offsetIn(log, first, stop - 1) + log.size - at;
      const got = await fs.read(chunkKey(log, first), at, length);
      if (got?.length !== length) fail("a log whose file is short");
      for (let o = 0; i < stop; o = offsetIn(log, first, ++i) - at) {
        out.push(got.slice(o, o + log.size));
      }
    }
    return out;
  }

  /** Add `bytes` to the file at `key`, whose first `length` bytes count: appended where that
   *  is all it holds, else written again with what counts. */
  async function appendFile(key, length, bytes) {
    if (length && (await fs.size(key)) === length) return await fs.append(key, bytes);
    const held = length ? await fs.read(key, 0, length) : EMPTY;
    if (held?.length !== length) fail("a log whose file is short");
    await fs.put(key, concat([held, bytes]));
  }

  /** Add `items` to the end of `log`, each followed by those of `nodes` it completes, which
   *  leaves it with `peaks`. */
  async function append(log, items, nodes, peaks) {
    let end = log.end, k = 0;
    for (let i = 0; i < items.length;) {
      const first = firstOf(log, end), from = end, stop = chunkEnd(first);
      const parts = [];
      for (; i < items.length && end < stop; i++, end++) {
        parts.push(items[i], ...nodes.slice(k, (k += nodesTo(end + 1) - nodesTo(end))));
      }
      await appendFile(chunkKey(log, first), offsetIn(log, first, from), concat(parts));
    }
    Object.assign(log, { end, peaks });
  }

  /** The top of the `size` items of `log` from `lo`: a peak before its start or at its end, the
   *  node kept after the last of them, or one item's leaf. */
  async function nodeOf(log, lo, size) {
    const k = blocks(log.start).findIndex(([l, s]) => l === lo && s === size);
    if (k >= 0) return log.before[k];
    const e = blocks(log.end).findIndex(([l, s]) => l === lo && s === size);
    if (e >= 0) return log.peaks[e];
    if (size === 1) return await leafHash((await itemsOf(log, lo, lo + 1))[0]);
    const last = lo + size - 1, first = firstOf(log, last);
    const at = offsetIn(log, first, last) + log.size + 32 * (Math.log2(size) - 1);
    const got = await fs.read(chunkKey(log, first), at, 32);
    return got?.length === 32 ? got : fail("a log whose nodes are short");
  }
  const nodesOf = (log, list) => each(list, ([lo, size]) => nodeOf(log, lo, size));

  /** The piece of `log` from item `from` standing for its first `to`: as many items as fit in
   *  `room`, and at least one. */
  async function pieceOf(log, from, to, room) {
    const m = Math.min(to, from + Math.max(1, Math.floor(room / log.size)));
    const before = await nodesOf(log, blocks(from)), items = await itemsOf(log, from, m);
    const bytes = concat([u32(from), ...hashes(before), u32(m - from), ...items,
      ...hashes(await nodesOf(log, after(m, to)))]);
    return { cut: m < to, bytes };
  }

  const readPiece = (r, size) => ({ from: r.u32(), before: readHashes(r),
    items: Array.from({ length: r.u32() }, () => r.bytes(size).slice()),
    after: readHashes(r) });

  /** What a piece makes: the peaks at its end, the top of the first `count` items, which it
   *  stands for, and the nodes its items complete. */
  async function fold(piece, count) {
    const m = piece.from + piece.items.length;
    if (count < m) fail("a piece past the count it stands for");
    const fills = after(m, count);
    if (piece.before.length !== blocks(piece.from).length) fail("a piece without the peaks before it");
    if (fills.length !== piece.after.length) fail("a piece without the hashes after it");
    const nodes = [], end = await add(piece.before, piece.from, piece.items, nodes);
    const more = fills.map(([, size], i) => [size, piece.after[i]]);
    const top = await topOf(await extend(end, m, more));
    return { end, top, nodes };
  }

  /** Whether `update` is item `i` of `log`: the item it holds there, or where the log starts
   *  past it, proven by `path` to the peak before its start that holds it. */
  async function signed(log, i, update, path) {
    if (i >= log.end) return false;
    if (i >= log.start) return equal((await itemsOf(log, i, i + 1))[0], update);
    const k = blocks(log.start).findIndex(([lo, s]) => i < lo + s);
    const [lo, size] = blocks(log.start)[k];
    if (2 ** path.length !== size) return false;
    let h = await leafHash(update);
    for (let j = 0, o = i - lo; j < path.length; j++, o = Math.floor(o / 2)) {
      h = await (o % 2 ? nodeHash(path[j], h) : nodeHash(h, path[j]));
    }
    return equal(h, log.before[k]);
  }

  /** The path from `lane`'s update, item `i` of `log`, its tree's, to the peak before item
   *  `start` that holds it, empty where `i` is not before `start`. The path the lane keeps
   *  goes to a peak before where the log started when it was kept: a path to a smaller peak
   *  is the start of one to a larger, so each hash of it is on the path whatever `start` is;
   *  and the log's start only moves back, so each subtree beside the item past it is a peak
   *  before the log's start, or kept as a node of the log, or one update's leaf. */
  async function pathOf(log, lane, start) {
    const i = lane.index, kept = keptPath(log, lane), out = [];
    const [, size] = blocks(start).find(([lo, s]) => i >= lo && i < lo + s) ?? [0, 1];
    for (let s = 1; s < size; s *= 2) {
      const b = i - (i % s);
      out.push(kept[out.length] ?? (await nodeOf(log, (b / s) % 2 ? b - s : b + s, s)));
    }
    return out;
  }

  // ---- one store ----------------------------------------------------------------------------

  function open(options) {
    const { send, names, mayRead = () => true, accepts = () => true, keeps = () => false, now = () => Date.now(), maxAnswer = MAX_ANSWER } = options;
    const locks = new Map();
    const prefix = (author, ref, context) => `${toHex(author)}.${ref.toString(16).padStart(8, "0")}.${context.length ? toHex(context) : "_"}`;
    /** A tree's tag, which its keys are under, so that a key stays short enough to be a file's
     *  name. */
    const tagOf = async (author, ref, context) =>
      toHex((await sha256([author, u32(ref), named(context)])).subarray(0, 16));

    /** Run `fn` with a tree to itself, so two reads never save over each other. */
    function locked(key, fn) {
      const run = (locks.get(key) ?? Promise.resolve()).then(fn);
      const tail = run.then(() => {}, () => {});
      locks.set(key, tail);
      tail.then(() => locks.get(key) === tail && locks.delete(key));
      return run;
    }

    // ---- what is stored ----
    // A tree: { p, tag, author, ref, context, root, log, checked, lanes: thread -> lane, those
    // read; inline: the lanes kept in its record, not yet in their own }. No lane is behind an
    // update before `checked`. A lane: { thread, log, index, count, path }, its posts, and the
    // update of them, number `index` of the tree's log, with the path from it to the peak
    // before the log's start that holds it, where the log starts past it. That path holds as
    // the log grows, so a lane is written only when it changes.

    /** A tree as its record has it, empty where the heads show none is held. */
    async function load(author, ref, context) {
      await ready();
      return await read(author, ref, context, heads.has(prefix(author, ref, context)));
    }

    const laneKey = (tag, thread) => `tl.${tag}.${thread}`;
    const laneBytes = (t, l) => [fromHex(l.thread), ...logBytes(l.log), u32(l.index),
      u32(l.count), ...hashes(keptPath(t.log, l))];
    function readLane(r, tag) {
      const thread = toHex(r.bytes(32));
      const log = readLog(r, `d.${tag}.${thread}`, POST);
      return { thread, log, index: r.u32(), count: r.u32(), path: readHashes(r) };
    }

    /** Lane `thread` of the tree tagged `tag` from its own record, or null for none. */
    async function loadLane(tag, thread) {
      const v = await fs.get(laneKey(tag, thread));
      return v && readLane(new Reader(v), tag);
    }

    /** A tree's record, as `save` writes it, read only where it is `held`. */
    async function read(author, ref, context, held) {
      const p = prefix(author, ref, context), value = held && (await fs.get("t." + p));
      const tag = heads.get(p)?.tag ?? (await tagOf(author, ref, context));
      const t = { p, tag, author, ref, context, root: null, log: null, checked: 0,
        lanes: new Map(), inline: [] };
      if (!value) return t;
      if (value[0] !== FORMAT) return t;
      const r = new Reader(value.subarray(1));
      t.root = readRoot(r.bytes(SIGNED).slice());
      t.log = readLog(r, `d.${tag}.log`, UPDATE);
      t.checked = r.u32();
      for (let n = r.u32(); n > 0; n--) t.inline.push(readLane(r, tag));
      for (const l of t.inline) t.lanes.set(l.thread, l);
      return t;
    }

    /** Lane `thread` of tree `t`, read when first asked for; null where none is held. */
    async function laneOf(t, thread) {
      if (!t.lanes.has(thread) && heads.get(t.p)?.lanes.has(thread)) {
        t.lanes.set(thread, await loadLane(t.tag, thread));
      }
      return t.lanes.get(thread) ?? null;
    }

    /** Each tree's HEAD, by `p`: what syncing and serving decide on, { p, tag, author, ref,
     *  context, count, over, start, end, checked, lanes: thread -> { start, end, index,
     *  count }, or null until it is first asked for }, `count` its root's and `over` whether
     *  it starts over. A start reads each tree's record and lists the lanes
     *  held, and `save` keeps each head as its record is written. */
    const heads = new Map();
    const laneHeadOf = (l) =>
      ({ start: l.log.start, end: l.log.end, index: l.index, count: l.count });
    function remember(t, lanes) {
      const { p, tag, author, ref, context } = t;
      const h = heads.get(p) ?? { p, tag, author, ref, context, lanes: new Map() };
      Object.assign(h, { count: t.root.count, over: t.root.over,
        start: t.log.start, end: t.log.end, checked: t.checked });
      for (const l of lanes) h.lanes.set(l.thread, laneHeadOf(l));
      heads.set(t.p, h);
    }
    /** The log of tree `h`, a head, as far as reading its updates needs: not to add to it. */
    const logOf = (h) => ({ ...newLog(`d.${h.tag}.log`, UPDATE, h.start), end: h.end });
    /** The head of a lane of tree `h`, a head, or undefined where none is held. */
    async function laneHead(h, thread) {
      if (h.lanes.get(thread) === null) {
        const l = (await loadLane(h.tag, thread)) ?? fail("a lane whose record is gone");
        if (h.lanes.get(thread) === null) h.lanes.set(thread, laneHeadOf(l));
      }
      return h.lanes.get(thread);
    }

    /** Whether one of the keys `by`, whose trees start over, took the place of key `ref`. */
    const overruled = async (author, ref, by) =>
      (await each(by, (b) => names.after(author, b, ref))).includes(true);

    /** The heads of the trees held in `context`, or with null in any, and with `author` given
     *  of theirs alone, that count: the key is its author's still, and none that took its place
     *  has started over there. What is kept of the others stays, unread. */
    async function trees(context, author = null) {
      await ready();
      const hs = await names.listed([...heads.values()].filter((h) =>
        (!context || equal(h.context, context)) && (!author || equal(h.author, author))));
      const over = new Map(), out = [];       // author and context -> the refs that start over
      const whose = (h) => h.p.slice(0, 64) + h.p.slice(73);
      for (const h of hs) {
        if (h.over) over.set(whose(h), [...(over.get(whose(h)) ?? []), h.ref]);
      }
      for (const h of hs) {
        const by = over.get(whose(h));
        if (!by || !(await overruled(h.author, h.ref, by))) out.push(h);
      }
      return out;
    }
    const treeHead = async (author, ref, context) =>
      (await trees(context, author)).find((h) => h.ref === ref);

    /** The lanes of the trees whose place `t`, which starts over, is about to take go to
     *  `changed`. */
    async function letGo({ author, ref, context }, changed) {
      for (const h of await trees(context, author)) {
        if (!(await names.after(author, ref, h.ref))) continue;
        for (const th of h.lanes.keys()) {
          changed.push({ context, author, ref: h.ref, thread: fromHex(th) });
        }
      }
    }

    /** Delete tree `t`, its lanes first, or the next one under its tag would have them. */
    async function drop({ p, tag }) {
      heads.delete(p);
      const lanes = await fs.list(`tl.${tag}.`), chunks = await fs.list(`d.${tag}.`);
      for (const k of [...lanes, "t." + p, ...chunks]) await fs.delete(k);
    }

    let started = null;
    /** Before any record is loaded, each tree's is read for its head, and the lanes listed. A
     *  tree kept in another format is deleted, files and all, to be fetched again. */
    const ready = () => (started ??= (async () => {
      for (const name of await fs.list("t.")) {
        const m = /^t\.([0-9a-f]{64})\.([0-9a-f]{8})\.([0-9a-f]+|_)$/.exec(name);
        if (!m) continue;
        const context = m[3] === "_" ? EMPTY : fromHex(m[3]);
        const t = await read(fromHex(m[1]), parseInt(m[2], 16), context, true);
        if (t.root) remember(t, t.inline);
        else await drop(t);
      }
      const byTag = new Map([...heads.values()].map((h) => [h.tag, h]));
      for (const name of await fs.list("tl.")) {
        const m = /^tl\.([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(name), h = m && byTag.get(m[1]);
        if (h && !h.lanes.has(m[2])) h.lanes.set(m[2], null);
      }
    })());

    /** Write a tree's record, which commits a write: its root, where its log goes, and the
     *  lanes the write changed, `written`, inline. A write is kept in this order: the items it
     *  adds, appended to chunks by the caller; the lanes the record held inline, each put in
     *  its own record, unless the write changed it; then the tree's record, the one write that
     *  makes it count. A crash before that leaves items past what counts and lane records the
     *  record still holds inline, so nothing that counts moves. */
    async function save(t, written = []) {
      const now = new Set(written.map((l) => l.thread));
      for (const l of t.inline) {
        if (!now.has(l.thread)) await fs.put(laneKey(t.tag, l.thread), concat(laneBytes(t, l)));
      }
      await fs.put("t." + t.p, concat([u8(FORMAT), t.root.bytes, ...logBytes(t.log),
        u32(t.checked), u32(written.length), ...written.flatMap((l) => laneBytes(t, l))]));
      t.inline = written;
      remember(t, written);
    }

    /** Each thread's count in the last update of it in a tree's log, from update `from` or the
     *  first held. */
    async function latestIn(log, from) {
      const updates = await itemsOf(log, Math.max(from, log.start), log.end);
      return new Map(updates.map((u) => [threadIn(u), readU32(u, 32)]));
    }
    async function readable(peer, author, context) {
      try { return !!(await mayRead(peer, author, context)); } catch { return false; }
    }

    // ---- serving ----

    async function serveRead(peer, r) {
      const context = r.bytes(r.u8()), tail = r.u32(), logs = r.u8() === 1, has = new Map(), wanted = new Map();
      for (let n = r.u16(); n > 0; n--) {
        has.set(toHex(r.bytes(36)), { start: r.u32(), end: r.u32() });
      }
      for (let n = r.u16(); n > 0; n--) {
        const thread = toHex(r.bytes(32)), lanes = new Map();
        for (let j = r.u16(); j > 0; j--) lanes.set(toHex(r.bytes(36)), r.u32());
        wanted.set(thread, lanes);
      }
      /** What tree `h`, a head, has that was asked for, or null: `held`, the asker's log,
       *  `from` where the log is sent from (null: none of it), and `lanes` those wanted that
       *  it holds to their update, each with where the asker's ends, `had`. */
      const offer = async (h) => {
        const id = toHex(treeId(h.author, h.ref)), N = h.count, held = has.get(id);
        const end = held?.end;
        // Not held to its root, the asker ahead, or its log ending before this one starts.
        if (h.end !== N || end > N || end < h.start) return null;
        const whole = has.has(toHex(treeId(h.author, ANY))), wantLog = logs || whole;
        const from = end !== undefined ? (end < N ? end : null) : wantLog ? (tail && !whole ? N - tail : 0) : N;
        const lanes = [];
        for (const [thread, listed] of wanted) {
          const l = await laneHead(h, thread), had = listed.get(id) ?? 0;
          const sends = l && l.end === l.count && l.count > had && (!had || had >= l.start);
          if (sends) lanes.push({ thread, had });
        }
        return (wantLog && from !== null) || lanes.length ? { held, from, lanes } : null;
      };
      const parts = [];
      let size = 0, more = false;
      for (const h of await trees(context)) {
        if (more) break;
        // A tree's head shows whether it has anything asked for, before its record is read;
        // and again under its lock, as every write keeps it there and a take may move it on
        // meanwhile.
        if (!(await offer(h)) || !(await readable(peer, h.author, context))) continue;
        const part = await locked(h.p, async () => {
          const o = await offer(h), t = o && (await load(h.author, h.ref, context));
          return o && (await partOf(t, o, maxAnswer - size, size === 0));
        });
        if (!part) continue;
        if (part.bytes) {
          parts.push(part.bytes);
          size += part.bytes.length;
        }
        more = part.more;
      }
      return concat([u8(more ? 1 : 0), u16(parts.length), ...parts]);

      /** Tree `t`'s part of the answer, what `o` offers, in `room`, `first` where it is the
       *  first part of the answer: { bytes, or none where it has no room, more }. */
      async function partOf(t, o, room, first) {
        const N = t.root.count, lanes = [];
        for (const { thread, had } of o.lanes) {
          const lane = await laneOf(t, thread), last = tail ? lane.count - tail : 0;
          lanes.push({ lane, from: had || Math.max(lane.log.start, last) });
        }
        const held = o.from === null ? null : t.log;
        // An asker whose log ends at the root's count holds a signed log to it, so the tree is
        // only named. Its log starts where it does, or where the log sent begins, and a lane's
        // path goes to the peak before that.
        const name = o.held?.end === N ? concat([u8(0), treeId(t.author, t.ref)])
          : concat([u8(1), t.root.bytes]);
        let used = name.length + 3, log = null, start = o.held?.start, more = false;
        if (held) {
          const from = Math.max(o.from, held.start);
          start ??= from;
          log = await pieceOf(held, from, N, room - used);
          if (!first && (log.cut || used + log.bytes.length > room)) return { more: true };
          more = log.cut;
          used += log.bytes.length;
        }
        const sent = [];
        for (const { lane, from: f } of more ? [] : lanes) {
          const piece = await pieceOf(lane.log, f, lane.count, room - used);
          const path = await pathOf(t.log, lane, start);
          const bytes = concat([fromHex(lane.thread), u32(lane.index), ...hashes(path),
            u32(lane.count), piece.bytes]);
          if ((!first || log || sent.length) && (piece.cut || used + bytes.length > room)) {
            more = true;
            break;
          }
          sent.push(bytes);
          used += bytes.length;
          if ((more = piece.cut)) break;
        }
        if (!sent.length && !log) return { more };
        return { more, bytes: concat([name, u8(log ? 1 : 0), log?.bytes ?? EMPTY,
          u16(sent.length), ...sent]) };
      }
    }

    async function serveList(peer, r) {
      const every = r.u8() === 1, context = r.bytes(r.u8()), rows = [];
      for (const h of await trees(every ? null : context)) {
        if (!(await readable(peer, h.author, h.context))) continue;
        const row = (thread, l) => rows.push([named(h.context), treeId(h.author, h.ref), thread,
          u32(l.start), u32(l.end), u32(l.count)]);
        row(ZERO32, h);
        for (const th of h.lanes.keys()) row(fromHex(th), await laneHead(h, th));
      }
      return concat([u32(rows.length), ...rows.flat()]);
    }

    async function serveOlder(peer, r) {
      const context = r.bytes(r.u8()), author = r.bytes(32), ref = r.u32(), thread = r.bytes(32), start = r.u32(), n = r.u32();
      if (!(await readable(peer, author, context))) return EMPTY;
      if (!(await treeHead(author, ref, context))) return EMPTY;
      return await locked(prefix(author, ref, context), async () => {
        const t = await load(author, ref, context);
        const log = t.root && (equal(thread, ZERO32) ? t : await laneOf(t, toHex(thread)))?.log;
        if (!log || log.start >= start || log.end < start) return EMPTY;
        const from = Math.max(log.start, start - n, start - Math.floor(maxAnswer / log.size));
        return (await pieceOf(log, from, start, maxAnswer)).bytes;
      });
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
          return options.onPush ? await options.onPush(peer, context, threads) : await sync([peer], context, threads);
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

    /** Check that each of `posts` in `thread`, hex, matches its id. */
    async function check(author, thread, posts) {
      for (const p of posts) {
        const id = await idOf(author, fromHex(thread), p);
        if (!equal(id, idIn(p))) fail("a post that does not match its id");
      }
    }

    /** Take one tree's part of an answer from `r`: its root, or only its name where the asker
     *  holds a signed log to its count; the log held moved on from where it ends; then each
     *  lane on its own, its update in the log held. A part under an older root than the one
     *  held brings nothing. */
    async function take(r, ctx) {
      const sent = r.u8() ? readRoot(r.bytes(SIGNED).slice()) : null;
      const author = (sent?.author ?? r.bytes(32)).slice(), ref = sent?.ref ?? r.u32();
      const updates = r.u8() ? readPiece(r, UPDATE) : null, lanes = [];
      for (let n = r.u16(); n > 0; n--) {
        lanes.push({ thread: toHex(r.bytes(32)), index: r.u32(), path: readHashes(r),
          count: r.u32(), piece: readPiece(r, POST) });
      }
      const { context, peer } = ctx;
      if (!(await accepts(author, context))) return;
      try {
        await locked(prefix(author, ref, context), async () => {
          const over = (await trees(context, author)).filter((h) => h.over);
          if (await overruled(author, ref, over.map((h) => h.ref))) return;
          const replaces = sent && ctx.replaces.delete(prefix(author, ref, context));
          if (replaces) await drop(await load(author, ref, context));
          const t = await load(author, ref, context), root = sent ?? t.root;
          const N = t.root ? t.root.count : -1, E = t.root ? t.log.end : -1;
          if (!root || root.count < N) return;
          if (root.count === N && !equal(root.top, t.root.top)) fail("a fork: two histories of one length");
          if (root.count > N) {
            const k = await names.keyOf(author, root.ref, peer), sig = root.bytes.subarray(ROOT);
            if (!k || (await host.call("identity/verify-hybrid", [k.key.subarray(0, ED), k.key.subarray(ED), sig.subarray(0, 64), sig.subarray(64),
              DOMAIN_ROOT, named(context), root.bytes.subarray(0, ROOT)]))[0] !== 1) fail("a bad root signature");
            // Only a tree's first root may start over.
            if (t.root && root.over !== t.root.over) fail("a root that starts over late");
            // A new root of a retired key is refused, but on the author's own devices: one gets
            // its history back where it holds none of that tree, and the key that took the
            // retired one's place takes all of it, to start over with.
            if ((await names.admit(author, root.ref, peer)) !== true) {
              const me = await names.self().catch(() => null);
              const own = me && equal(me.id, author) && (!t.root || (await ours(me, root.ref)));
              if (!own) fail("a root from a retired key");
            }
          }
          // The log moves on only from where it ends, and a node that keeps starts it at 0.
          const moves = E < root.count;
          if (moves) {
            const from = updates?.from;
            if (from === undefined || (t.root ? from !== E : ctx.keeper && from > 0)) return;
            // A root needs its log's updates.
            if (!updates.items.length && from < root.count) return;
            const rewrite = t.root ? "a rewrite: the history does not extend the one held"
              : "updates that do not lead to the signed top";
            if (t.root && !sameHashes(updates.before, t.log.peaks)) fail(rewrite);
            const { end, top, nodes } = await fold(updates, root.count);
            if (!equal(top, root.top)) fail(rewrite);
            const log = t.root ? t.log
              : newLog(`d.${t.tag}.log`, UPDATE, from, updates.before);
            await append(log, updates.items, nodes, end);
            Object.assign(t, { root, log, checked: N < 0 ? from : t.checked });
            took += 1 + updates.items.length;
          }
          // A lane's posts make the top in its update, which is in the log held; and they
          // extend the lane held.
          const written = new Map();
          for (const s of t.log.end === t.root.count ? lanes : []) {
            try {
              const held = await laneOf(t, s.thread), log = held?.log;
              if (held && s.index < held.index) continue;
              const { from, before, items: posts } = s.piece;
              await check(author, s.thread, posts);
              const { end: peaks, top, nodes } = await fold(s.piece, s.count);
              const update = concat([fromHex(s.thread), u32(s.count), top]);
              if (!(await signed(t.log, s.index, update, s.path))) {
                fail("the posts do not build the signed lane");
              }
              if (log && (from !== log.end || !sameHashes(before, log.peaks))) {
                fail("a rewrite: the lane does not extend the one held");
              }
              if (!log && ctx.keeper && from > 0) continue;
              const got = log ?? newLog(`d.${t.tag}.${s.thread}`, POST, from, before);
              await append(got, posts, nodes, peaks);
              const lane = { thread: s.thread, log: got, index: s.index, count: s.count,
                path: s.index < t.log.start ? s.path : [] };
              t.lanes.set(s.thread, lane);
              written.set(s.thread, lane);
              if (posts.length) ctx.changed.push({ context, author, ref: root.ref, thread: fromHex(s.thread) });
              took += posts.length;
            } catch (e) { ctx.faults.push({ peer, author, thread: fromHex(s.thread), why: e.message }); }
          }
          if (N < 0 && root.over) await letGo(t, ctx.changed);
          if (moves || written.size) await save(t, [...written.values()]);
        });
      } catch (e) { ctx.faults.push({ peer, author, thread: null, why: e.message }); }
    }

    const met = new Map();                        // the peers synced from while held, by hex
    let took = 0;                                 // updates and posts taken, by any sync
    /** Take from each of `peers` what is new in `context`: with `what` a list of threads, every
     *  author's lane in them; "logs", every tree's log; "all", the logs and every lane they show
     *  to be behind. A log or lane not held comes whole, or its last `tail` items, and this
     *  node's own logs come whole. A peer is asked again while its answer says there is more,
     *  or for "all" a lane is behind, and only while something comes, to this sync or another
     *  beside it. Answers { changed, faults }. */
    async function sync(peers, context = EMPTY, what = "all", { tail = 0 } = {}) {
      const changed = [], faults = [], self = await names.self().catch(() => null), keeper = !!(await keeps(context));
      for (const peer of peers) {
        const ctx = { peer, context, keeper, changed, faults, replaces: new Set() };
        try {
          // Where the peer this author chose has another history, it is asked as if none were
          // here, and its copy replaces this one as it comes.
          for (const l of self?.use === toHex(peer) ? await list(peer, context) : []) {
            if (l.other) ctx.replaces.add(prefix(l.author, l.ref, context));
          }
          for (let first = true, more = false; ; first = false) {
            const before = took;
            const held = [], hs = (await trees(context)).filter((h) => !ctx.replaces.has(h.p));
            const asks = new Map(Array.isArray(what) ? what.map((th) => [toHex(th), []]) : []);
            for (const h of hs) {
              held.push(concat([treeId(h.author, h.ref), u32(h.start), u32(h.end)]));
              if (what !== "all" || h.checked === h.end) continue;
              for (const th of await behind(h)) asks.set(th, []);
            }
            if (!first && !more && (what !== "all" || !asks.size)) break;
            for (const h of hs) {
              for (const [th, list] of asks) {
                const lane = await laneHead(h, th);
                if (lane) list.push(concat([treeId(h.author, h.ref), u32(lane.end)]));
              }
            }
            // All of its own history.
            if (self) held.push(concat([treeId(self.id, ANY), u32(0), u32(0)]));
            // A node that keeps asks for the logs whatever it reads: it takes a lane only under
            // a log it holds from 0.
            const reply = await request(peer, READ, [named(context), u32(keeper ? 0 : tail), u8(keeper || !Array.isArray(what) ? 1 : 0), u16(held.length), ...held,
              u16(asks.size), ...[...asks].flatMap(([th, list]) => [fromHex(th), u16(list.length), ...list])]);
            if (!reply.length) break;
            const r = new Reader(reply);
            more = r.u8() === 1;
            for (let n = r.u16(); n > 0; n--) await take(r, ctx);
            if (took === before) break;
          }
        } catch (e) { faults.push({ peer, why: e.message }); }
      }
      const fault = (e) => faults.push({ why: e.message });
      if (self?.held) {
        // Those met before the chosen one are compared again, with its copy here.
        for (const p of peers) met.set(toHex(p), p);
        const chosen = peers.some((p) => toHex(p) === self.use);
        await each(chosen ? [...met.values()] : peers,
          (p) => list(p, context).catch(() => met.delete(toHex(p))));
      } else if (self) await startOver(self, context, changed).catch(fault);
      return { changed, faults };
    }

    /** Whether `ref` is this node's key, or one whose place it took. */
    const ours = async (me, ref) =>
      ref === me.ref || (await names.after(me.id, me.ref, ref));

    /** This author's posts in `context` under earlier keys, each { post, thread }, in the order
     *  they were signed, as a post's time is only its writer's word; and whether they are
     *  `whole`, all that those trees have. None once the current key has a tree there. */
    async function oldPosts(me, context) {
      const hs = await trees(context, me.id), out = [];
      let whole = true;
      for (const h of heads.has(prefix(me.id, me.ref, context)) ? [] : hs) {
        if (!(await names.after(me.id, me.ref, h.ref))) continue;
        const t = await load(me.id, h.ref, context), left = new Map();   // posts not met yet
        for (const th of h.lanes.keys()) {
          const { log } = await laneOf(t, th), posts = await itemsOf(log, log.start, log.end);
          left.set(th, posts.map((post) => ({ post, thread: fromHex(th) })));
        }
        const met = [];
        for (const u of await itemsOf(t.log, t.log.start, t.log.end)) {
          const th = threadIn(u), count = readU32(u, 32), posts = left.get(th) ?? [];
          const end = t.lanes.get(th)?.log.end ?? 0;
          whole &&= count <= end && !t.lanes.get(th).log.start;
          met.push(...posts.splice(0, Math.max(0, count - (end - posts.length))));
        }
        whole &&= !t.log.start && t.log.end === t.root.count;
        out.push(...[...left.values()].flat(), ...met);
      }
      return { posts: out, whole };
    }

    /** The posts a new key's tree in `context` starts over with: this author's under earlier
     *  keys, but for those they left out. Null where there are none, or where some are not
     *  here and they left out none: those who have them keep them. */
    async function goodPosts(me, context) {
      const { posts, whole } = await oldPosts(me, context), out = new Set(me.leftOut);
      const good = posts.filter(({ post }) => !out.has(toHex(idIn(post))));
      return posts.length && (whole || good.length < posts.length) ? good : null;
    }

    /** Start over in `context` under a new key, with no post of its own yet. */
    async function startOver(me, context, changed) {
      if (!(await goodPosts(me, context))) return;
      await locked(prefix(me.id, me.ref, context), async () => {
        const t = await load(me.id, me.ref, context);
        if (!t.root) await sign(t, me, context, [], changed);
      });
    }

    /** The threads whose lane in tree `h`, a head, is behind an update not yet checked. Where
     *  none is, the log is checked to its end, and not read again until it moves on. */
    async function behind(h) {
      const log = logOf(h), late = [];
      for (const [th, count] of await latestIn(log, h.checked)) {
        if (((await laneHead(h, th))?.end ?? 0) < count) late.push(th);
      }
      if (!late.length) {
        await locked(h.p, async () => {
          const now = await load(h.author, h.ref, h.context);
          if (now.log.end === log.end) await save(Object.assign(now, { checked: log.end }));
        });
      }
      return late;
    }

    /** Fetch from `peer` up to `n` items before those held of `author`'s lane in `thread`, or
     *  with no thread of its log, in each of its trees. Answers how many came. */
    async function older(peer, author, context, thread, n) {
      let got = 0;
      const key = thread && toHex(thread);
      const at = async (t) => t.root && (key ? await laneOf(t, key) : t);   // either has a log
      if (!(await accepts(author, context))) return 0;
      for (const h of await trees(context, author)) {
        // Asked without the tree to itself, so a slow peer holds up no write to it; and taken
        // only where the log still starts where it was asked from.
        const start = (await at(await load(author, h.ref, context)))?.log.start;
        if (!start) continue;
        const reply = await request(peer, OLDER,
          [named(context), treeId(author, h.ref), thread ?? ZERO32, u32(start), u32(n)]);
        if (!reply.length) continue;
        const p = readPiece(new Reader(reply), key ? POST : UPDATE), items = p.items;
        if (key) await check(author, key, items);
        got += await locked(h.p, async () => {
          const t = await load(author, h.ref, context), nodes = [];
          const held = await at(t), log = held?.log;
          if (log?.start !== start) return 0;
          if (!items.length || p.from + items.length !== log.start || p.before.length !== blocks(p.from).length ||
            !sameHashes(await add(p.before, p.from, items, nodes), log.before)) {
            fail("older items that do not lead to those held");
          }
          // The items go in chunks of their own, but for the chunk the log starts inside: that
          // is written again under the name of its new first item, with them in front, and the
          // old one deleted once the record counts the new.
          const moved = { ...log, start: p.from, before: p.before, end: p.from };
          await append(moved, items, nodes, log.before);
          const cut = start % CHUNK && start < log.end;
          if (cut) {
            const first = firstOf(moved, start);
            const length = offsetIn(log, start, Math.min(log.end, chunkEnd(start)));
            const held = await fs.read(chunkKey(log, start), 0, length);
            if (held?.length !== length) fail("a log whose file is short");
            await appendFile(chunkKey(log, first), offsetIn(moved, first, start), held);
          }
          Object.assign(log, { start: p.from, before: p.before });
          if (!key) t.checked = Math.min(t.checked, p.from);
          await save(t, key ? [held] : []);
          if (cut) await fs.delete(chunkKey(log, start));
          return items.length;
        });
      }
      return got;
    }

    /** What `peer` says it holds that this node may read, in `context` or with null in any:
     *  [{ context, author, ref, thread, start, end, count }], thread null for a tree's log, and
     *  of this author's, while held, `other` where the peer has another history than is here. */
    async function list(peer, context = null) {
      const r = new Reader(await request(peer, LIST, [u8(context ? 0 : 1), named(context ?? EMPTY)])), out = [];
      for (let n = r.u32(); n > 0; n--) {
        const c = r.bytes(r.u8()).slice(), author = r.bytes(32).slice(), ref = r.u32(), thread = r.bytes(32).slice();
        out.push({ context: c, author, ref, thread: equal(thread, ZERO32) ? null : thread, start: r.u32(), end: r.u32(), count: r.u32() });
      }
      const me = await names.self().catch(() => null);
      if (me?.held) await compare(me, peer, out);
      return out;
    }

    /** Whether `peer` has another history of a tree than is here, by the row it listed of it:
     *  the peaks of the two logs differ where the shorter ends. */
    async function forked(peer, { context, author, ref, end }) {
      const h = await treeHead(author, ref, context), at = h && Math.min(h.end, end);
      if (!at || at < h.start) return false;
      const reply = await request(peer, OLDER,
        [named(context), treeId(author, ref), ZERO32, u32(at), u32(1)]);
      if (!reply.length) return false;
      const p = readPiece(new Reader(reply), UPDATE);
      const theirs = await add(p.before, p.from, p.items);
      const mine = await nodesOf((await load(author, ref, context)).log, blocks(at));
      return !sameHashes(theirs, mine);
    }

    /** Tell the names how many updates `peer` has in each context of the trees of this node's
     *  key and of those whose place it took, by the `rows` it listed, beside how many are here,
     *  whether that is another history, when the newest post here was, and the posts of the
     *  earlier keys, which the author may leave out. */
    async function compare(me, peer, rows) {
      const found = new Map();                     // context hex -> { theirs: updates, other }
      for (const row of rows) {
        if (row.thread || !equal(row.author, me.id) || !(await ours(me, row.ref))) continue;
        row.other = await forked(peer, row);
        const c = toHex(row.context), had = found.get(c);
        found.set(c, { theirs: (had?.theirs ?? 0) + row.end, other: had?.other || row.other });
      }
      for (const [context, has] of found) {
        const ctx = fromHex(context), own = new Map();       // ref -> the tree's head
        for (const h of await trees(ctx, me.id)) {
          if (await ours(me, h.ref)) own.set(h.ref, h);
        }
        const newest = (await posts(me.id, ctx)).filter((p) => own.has(p.ref)).at(-1);
        const old = await oldPosts(me, ctx);
        await names.compared({ context, peer: toHex(peer), ...has,
          mine: [...own.values()].reduce((n, h) => n + h.end, 0), at: newest?.time ?? null,
          whole: old.whole,
          posts: old.posts.map(({ post }) => ({ id: toHex(idIn(post)), time: timeOf(post) })) });
      }
    }

    async function push(peers, context, threads) {
      const frame = concat([u8(PUSH), named(context), ...threads]);
      await Promise.all(peers.map((p) => send(p, frame).catch(() => {})));
    }

    // ---- writing ----

    /** New posts after those of tree `t`, each { thread, kind, parent, body }: `thread` null
     *  starts a thread, and "previous" is the thread of the item before. A post holds its
     *  body's hash and length, and the body is the caller's to keep. Answers [{ thread,
     *  post }]. */
    async function makePosts(me, t, items) {
      const made = [], seen = new Set();
      let last = 0, previous = null;
      for (const item of items) {
        const body = item.body ?? EMPTY, thread = item.thread === "previous" ? previous : item.thread;
        const key = thread && t && toHex(thread);
        const lane = key && !seen.has(key) && (await laneOf(t, key))?.log;
        const [prior] = lane && lane.end > lane.start ? await itemsOf(lane, lane.end - 1, lane.end) : [];
        seen.add(key);
        last = Math.max(now(), last + 1, prior ? timeOf(prior) + 1 : 0);
        const post = new Uint8Array(POST);
        post.set(timeBytes(last), 0);
        post[40] = item.kind ?? 0;
        if (item.parent) post.set(item.parent, 41);
        post.set(await sha256(body), 105);
        post.set(u32(body.length), 137);
        post.set(await idOf(me.id, thread ?? ZERO32, post), 8);
        previous = thread ?? idIn(post).slice();
        made.push({ thread: previous, post });
      }
      return made;
    }

    /** Add `made` to this node's lanes in tree `t`, an update of each lane to its log, and
     *  sign. A new key's first root starts over, with `goodPosts` as they are: a post's id has
     *  the author in it, and not the key. The lanes that lets go of go to `changed`. */
    async function sign(t, me, context, made, changed = []) {
      if (me.held) fail(me.held);
      if (t.root && t.log.end !== t.root.count) {
        fail("sync first: this node does not have the end of its own log");
      }
      const again = t.root ? null : await goodPosts(me, context);
      const over = t.root ? t.root.over : !!again;
      t.log ??= newLog(`d.${t.tag}.log`, UPDATE);
      const writes = new Map(), n = t.log.end, updates = [], written = [];
      for (const { thread, post } of [...(again ?? []), ...made]) {
        const th = toHex(thread), posts = writes.get(th) ?? [];
        posts.push(post);
        writes.delete(th);                             // the log has its newest threads last
        writes.set(th, posts);
      }
      // A lane is behind where the log has a later update of its thread than the lane's own,
      // by another device of the author's: only those after it are read, none for a new thread,
      // and they must be held.
      let from = n;
      for (const [thread, [p]] of writes) {
        if (thread === toHex(idIn(p))) continue;
        from = Math.min(from, ((await laneOf(t, thread))?.index ?? -1) + 1);
      }
      if (from < t.log.start) fail("page back first: this node does not hold its log that far");
      const last = await latestIn(t.log, from);
      for (const [thread, added] of writes) {
        const lane = await laneOf(t, thread);
        const log = lane?.log ?? newLog(`d.${t.tag}.${thread}`, POST);
        if ((last.get(thread) ?? 0) > log.end || (lane && log.end !== lane.count)) {
          fail("sync the thread first: this node does not have the end of its lane");
        }
        const nodes = [];
        await append(log, added, nodes, await add(log.peaks, log.end, added, nodes));
        const top = await topOf(log.peaks);
        written.push({ thread, log, index: n + updates.length, count: log.end, path: [] });
        updates.push(concat([fromHex(thread), u32(log.end), top]));
      }
      const nodes = [];
      await append(t.log, updates, nodes, await add(t.log.peaks, n, updates, nodes));
      if (t.checked === n) t.checked = t.log.end;     // each update is of a lane just written
      const top = await topOf(t.log.peaks);
      const body = concat([me.id, u32(me.ref), u32(t.log.end), top, u8(over ? 1 : 0),
        new Uint8Array(39)]);
      t.root = readRoot(concat([body, await host.call("identity/sign-hybrid", [DOMAIN_ROOT, named(context), body])]));
      if (again) await letGo(t, changed);
      await save(t, written);
      return { links: made.map(({ post }) => concat([me.id, idIn(post)])),
        posts: made.map(({ thread, post }) =>
          ({ thread, id: idIn(post).slice(), bodyHash: post.slice(105, 137) })) };
    }

    /** Write posts in this node's own lanes under `context` (`makePosts`' items), under one
     *  signature. Answers { links, posts }, each post with its body's hash. */
    async function publish(context, items) {
      const me = await names.self();
      return await locked(prefix(me.id, me.ref, context), async () => {
        const t = await load(me.id, me.ref, context);
        return await sign(t, me, context, await makePosts(me, t, items));
      });
    }

    /** Start a thread whose id is its context, as a circle is: the id commits to this author,
     *  so nobody else can start it. Answers what `publish` does, and `context`. */
    async function create(first, more = []) {
      const me = await names.self(), made = await makePosts(me, null, [{ ...first, thread: null }, ...more.map((m) => ({ ...m, thread: "previous" }))]);
      const context = made[0].thread;
      return await locked(prefix(me.id, me.ref, context), async () => ({ ...(await sign(await load(me.id, me.ref, context), me, context, made)), context }));
    }

    // ---- reading what is held ----

    /** `author`'s posts held under `context`, in `threads`, any list of thread ids, or with
     *  null in all, in each of its trees, oldest first; `index` is a post's number in its lane. */
    async function posts(author, context = EMPTY, threads = null) {
      const held = [], keys = threads && [...new Set(Array.from(threads, toHex))];
      for (const h of await trees(context, author)) {
        const lanes = keys ? keys.filter((k) => h.lanes.has(k)) : [...h.lanes.keys()];
        if (!lanes.length) continue;
        const t = await load(author, h.ref, context);
        for (const th of lanes) {
          const log = (await laneOf(t, th))?.log;
          if (!log) continue;
          (await itemsOf(log, log.start, log.end))
            .forEach((p, i) => held.push({ p, th, ref: h.ref, index: log.start + i }));
        }
      }
      return held.sort((a, b) => timeOf(a.p) - timeOf(b.p)).map(({ p, th, ref, index }) => ({
        author: author.slice(), ref, thread: fromHex(th), index, time: timeOf(p),
        id: idIn(p).slice(), kind: p[40],
        parent: { author: p.slice(41, 73), id: p.slice(73, 105) },
        bodyHash: p.slice(105, 137), blen: readU32(p, 137), link: concat([author, idIn(p)]) }));
    }

    /** The lanes held under `context`: { author, ref, thread, start, end, count, latest }: the
     *  posts from `start` to `end` of the `count` an update proves, and `latest` the count in
     *  the last update of the thread held, so a lane with more there is behind. */
    async function lanes(context = EMPTY) {
      const out = [];
      for (const h of await trees(context)) {
        const last = h.checked < h.end ? await latestIn(logOf(h), h.checked) : new Map();
        for (const th of h.lanes.keys()) {
          const l = await laneHead(h, th);
          out.push({ author: h.author, ref: h.ref, thread: fromHex(th), start: l.start,
            end: l.end, count: l.count, latest: Math.max(l.count, last.get(th) ?? 0) });
        }
      }
      return out;
    }

    /** The threads the logs and lanes held under `context` show, each tree's newest first:
     *  { author, ref, thread, count, held }, `held` how far the lane held goes, 0 for none. */
    async function threads(context = EMPTY) {
      const out = [];
      for (const h of await trees(context)) {
        const log = logOf(h), seen = new Map();
        for (const th of h.lanes.keys()) {
          const l = await laneHead(h, th);
          seen.set(th, { count: l.count, at: l.index });
        }
        (await itemsOf(log, log.start, log.end)).forEach((u, i) =>
          seen.set(threadIn(u), { count: readU32(u, 32), at: log.start + i }));
        for (const [th, s] of [...seen].sort((a, b) => b[1].at - a[1].at)) {
          out.push({ author: h.author, ref: h.ref, thread: fromHex(th), count: s.count,
            held: h.lanes.get(th)?.end ?? 0 });
        }
      }
      return out;
    }

    /** The logs held under `context`: { author, ref, start, end }, so that a log held from past
     *  its first update shows. */
    const logs = async (context = EMPTY) => (await trees(context))
      .map((h) => ({ author: h.author, ref: h.ref, start: h.start, end: h.end }));

    const authors = async (context = EMPTY) => [...new Map((await trees(context)).map((h) => [toHex(h.author), h.author])).values()];

    return { onFrame, sync, older, list, push, publish, create, posts, lanes, threads, logs, authors,
      names };
  }

  return { open };
})();
