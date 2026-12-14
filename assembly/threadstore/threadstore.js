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
// tree, whose root may CLOSE an earlier key's tree where it ended. A log only ever extends: a
// node takes nothing that does not, and a node that keeps takes every log from 0.
//
//   const store = Threadstore.open({
//     protocol,
//     names: { self(), keyOf(author, ref, peer), admit(author, ref, peer), after(author, a, b) },
//                                        who signs. A root names its key by `ref`, 4 bytes
//                                        that mean nothing here: self() answers { id, ref,
//                                        key }, keyOf { key } or null, admit whether ref is
//                                        the author's current epoch, and after whether key
//                                        a came after key b
//     mayRead(peer, author, context),    whether `peer` may read there (default: anyone)
//     accepts(author, context),          whether this node takes that author's trees there
//     keeps(context),                    whether this node keeps all there, every log from 0
//     onPush(peer, context, threads),    a peer has something new (default: sync them with it)
//   });
//
// A request is [type u8][body]; all but PUSH are answered by the reply. A context is
// [length u8][bytes], peaks and paths are [n u8] n × [hash 32], and a TREE is named by
// [author 32][ref u32], with ref ANY for each of the author's trees not named on its own:
//   READ    [context][tail u32][logs u8]
//           [n u16] n × [tree][start u32][end u32]               trees held: their logs' runs
//           [k u16] k × [thread 32][j u16] j × [tree][end u32]   threads wanted, their lanes held
//           → [more u8][t u16] t × one tree's part: ([1][root], or [0][tree] where the
//               asker's log ends at its count; [has log u8][piece of updates]
//               [l u16] l × [thread 32][index u32][path][count u32][piece of posts])
//   LIST    [every u8][context] → [n u32] n × [context][tree][thread 32, or zero: the log][start u32][end u32][count u32]
//   OLDER   [context][tree][thread 32, or zero: the log][start u32][n u32] → [piece]
//   PUSH    [context] n × [thread 32]                            one-way: these threads have news
// A PIECE is [from u32][peaks before][n u32] n × item [hashes after]. An item is an update,
// 68 bytes, or a post, 141, its thread left out. A lane's PATH goes from its update, number
// `index` of the tree's log, to the peak before the start of the asker's log that holds it,
// and is empty where the asker holds the update. A post names its body by hash and length: the
// body is the application's to keep and fetch, as a blob (blobs.js). The root, the records and
// the chunks are as docs/THREADSTORE.md has them.

const Threadstore = (() => {
  "use strict";

  const POST = 173, WIRE = POST - 32, UPDATE = 68, ROOT = 112, SIGNED = ROOT + 3373, ED = 32;
  const DOMAIN_ROOT = utf8Encode("threadstore-root-v6\0");
  const READ = 1, LIST = 2, OLDER = 3, PUSH = 4;
  const ANY = 0xffffffff, MAX_ANSWER = 1 << 20, FORMAT = 2;

  const fail = (why) => { throw new Error("threadstore: " + why); };
  const timeOf = (p) => p.subarray(32, 40).reduce((v, x) => v * 256 + x, 0);
  const timeBytes = (ms) => Uint8Array.from({ length: 8 }, (_, i) => Math.floor(ms / 256 ** (7 - i)) % 256);
  const threadIn = (item) => toHex(item.subarray(0, 32));
  const idIn = (p) => p.subarray(40, 72);
  const named = (b) => concat([u8(b.length), b]);
  const treeId = (author, ref) => concat([author, u32(ref)]);
  const hashes = (list) => [u8(list.length), ...list];
  const readHashes = (r) => Array.from({ length: r.u8() }, () => r.bytes(32).slice());
  const readPeaks = (r, n) => blocks(n).map(() => r.bytes(32).slice());
  const sameHashes = (a, b) => a.length === b.length && a.every((h, i) => equal(h, b[i]));
  const readRoot = (b) => ({ bytes: b, author: b.subarray(0, 32), ref: readU32(b, 32), count: readU32(b, 36), top: b.subarray(40, 72),
    closes: { ref: readU32(b, 72), count: readU32(b, 76), top: b.subarray(80, ROOT) } });

  /** A post's id: the hash of its author and every other field, with the thread zero for a
   *  thread's first post, whose id is the thread id. */
  async function idOf(author, post) {
    const first = equal(post.subarray(0, 32), idIn(post));
    return await sha256([author, first ? ZERO32 : post.subarray(0, 32), post.subarray(32, 40), post.subarray(72)]);
  }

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

  /** The peaks of `n` items with `items` added. The subtrees of `span` items or more that the
   *  items complete go to `nodes`, as they are kept. */
  async function add(peaks, n, items, span, nodes) {
    const out = [...peaks];
    for (const item of items) {
      let h = await leafHash(item), size = 1;
      for (let m = n; m % 2 === 1; m = (m - 1) / 2) {
        h = await nodeHash(out.pop(), h);
        size *= 2;
        if (size >= span) nodes.push(h);
      }
      out.push(h);
      n++;
    }
    return out;
  }

  async function topOf(peaks) {
    let h = peaks[peaks.length - 1] ?? ZERO32;
    for (let i = peaks.length - 2; i >= 0; i--) h = await nodeHash(peaks[i], h);
    return h;
  }

  /** The peaks of `c` items from those of the first `m`, with `fill(lo, size)` the top of each
   *  full subtree after the first m that they need, left to right. */
  async function grow(peaks, m, c, fill) {
    if (c < m) fail("a piece past the count it stands for");
    const at = new Map(blocks(m).map(([lo, size], i) => [`${lo}/${size}`, peaks[i]]));
    const node = async (lo, size) => at.get(`${lo}/${size}`) ?? (lo >= m ? await fill(lo, size)
      : size > 1 ? await nodeHash(await node(lo, size / 2), await node(lo + size / 2, size / 2)) : fail("peaks that do not fit"));
    const out = [];
    for (const [lo, size] of blocks(c)) out.push(await node(lo, size));
    return out;
  }

  /** Whether `item` is number `index` of the `n` items `peaks` stand for, by its path to a peak. */
  async function proves(peaks, n, index, item, path) {
    const k = blocks(n).findIndex(([lo, size]) => index >= lo && index < lo + size), [lo, size] = blocks(n)[k] ?? [];
    if (k < 0 || 2 ** path.length !== size) return false;
    let h = await leafHash(item);
    for (let i = 0, o = index - lo; i < path.length; i++, o = Math.floor(o / 2)) h = await (o % 2 ? nodeHash(path[i], h) : nodeHash(h, path[i]));
    return equal(h, peaks[k]);
  }

  // ---- logs: { key, size, span, thread, start, before, end, peaks } ----------------------
  // A log's items are kept in CHUNKs, files each of the items from one multiple of CHUNK to
  // the next, or from the log's start in its first, and named by their first item. Each item is
  // followed by the NODES it completes, the tops of the full subtrees of `span` items or more,
  // smallest first: 16 in a lane, and in a tree's log every node, as paths are served from
  // it. They are the subtrees of the tree whose leaves are runs of `span` items, so the
  // first i items complete `spans(i, span)` of them. A post is kept without its thread, as sent.
  // Where a log starts and ends, and its peaks there, are in a record written after its
  // chunks: a crash before it leaves more in a chunk than counts, written over when one is
  // added. A log only grows at its end, and back from its start when it is paged back.

  const LANE_SPAN = 16, LOG_SPAN = 2, CHUNK = 1024;
  const spans = (i, span) => 2 * Math.floor(i / span) - blocks(Math.floor(i / span)).length;
  const spanOf = (size) => (size === UPDATE ? LOG_SPAN : LANE_SPAN);
  const newLog = (key, size, thread = null, start = 0, before = []) =>
    ({ key, size, span: spanOf(size), thread, start, before, end: start, peaks: before });
  const logBytes = (log) => [u32(log.start), ...log.before, u32(log.end), ...log.peaks];
  function readLog(r, key, size, thread = null) {
    const start = r.u32(), before = readPeaks(r, start), end = r.u32();
    return { ...newLog(key, size, thread, start, before), end, peaks: readPeaks(r, end) };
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
    (i - first) * log.size + 32 * (spans(i, log.span) - spans(first, log.span));
  /** An update or a post as it is kept and sent: a post without its thread. */
  const wire = (item) => (item.length === UPDATE ? item : item.subarray(32));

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
        const row = got.slice(o, o + log.size);
        out.push(log.thread ? concat([log.thread, row]) : row);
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
        const n = spans(end + 1, log.span) - spans(end, log.span);
        parts.push(wire(items[i]), ...nodes.slice(k, (k += n)));
      }
      await appendFile(chunkKey(log, first), offsetIn(log, first, from), concat(parts));
    }
    Object.assign(log, { end, peaks });
  }

  /** The node of `log` over the `size` items from `lo`: it follows the last of them. */
  async function nodeAt(log, lo, size) {
    const last = lo + size - 1, first = firstOf(log, last);
    const at = offsetIn(log, first, last) + log.size + 32 * Math.log2(size / log.span);
    const got = await fs.read(chunkKey(log, first), at, 32);
    return got?.length === 32 ? got : fail("a log whose nodes are short");
  }

  /** The top of the `size` items of `log` from `lo`: a peak before its start or at its end, a
   *  node, or hashed from fewer than its span of items, those of `run`, { from, items },
   *  where it holds them. */
  async function nodeOf(log, lo, size, run = null) {
    const k = blocks(log.start).findIndex(([l, s]) => l === lo && s === size);
    if (k >= 0) return log.before[k];
    const e = blocks(log.end).findIndex(([l, s]) => l === lo && s === size);
    if (e >= 0) return log.peaks[e];
    if (size >= log.span) return await nodeAt(log, lo, size);
    const from = Math.max(lo, log.start);
    if (!(run?.from <= from && lo + size <= run.from + run.items.length)) {
      run = { from, items: await itemsOf(log, from, lo + size) };
    }
    if (size === 1) return await leafHash(run.items[lo - run.from]);
    const half = size / 2;
    return await nodeHash(await nodeOf(log, lo, half, run),
      await nodeOf(log, lo + half, half, run));
  }

  /** The piece of `log` from item `from` standing for its first `to`: as many items as fit in
   *  `room`, and at least one. */
  async function pieceOf(log, from, to, room) {
    const m = Math.min(to, from + Math.max(1, Math.floor(room / log.size)));
    // Its items, and those of the runs of its span it begins and ends in, which the peaks at
    // either end are hashed from, read in one run.
    const S = log.span, lo = Math.max(log.start, from - (from % S));
    const run = { from: lo, items: await itemsOf(log, lo, Math.min(to, m - (m % S) + S)) };
    const parts = run.items.slice(from - lo, m - lo).map(wire);
    const peaksAt = async (i) => {
      const out = [];
      for (const [l, size] of blocks(i)) out.push(await nodeOf(log, l, size, run));
      return out;
    };
    const after = [];
    if (m < to) {
      await grow(await peaksAt(m), m, to, async (l, size) => {
        after.push(await nodeOf(log, l, size, run));
        return after[after.length - 1];
      });
    }
    return { cut: m < to, bytes: concat([u32(from), ...hashes(await peaksAt(from)), u32(m - from), ...parts, ...hashes(after)]) };
  }

  const readPiece = (r, one) => ({ from: r.u32(), before: readHashes(r), items: Array.from({ length: r.u32() }, () => one(r)), after: readHashes(r) });
  const readUpdate = (r) => r.bytes(UPDATE).slice();
  const readRow = (r) => r.bytes(WIRE).slice();

  /** What a piece makes: the peaks at its end, the top of the first `count` items, which it
   *  stands for, and the nodes of `span` or more its items complete. */
  async function fold(piece, count, span) {
    if (piece.before.length !== blocks(piece.from).length) fail("a piece without the peaks before it");
    const nodes = [], end = await add(piece.before, piece.from, piece.items, span, nodes);
    const after = [...piece.after];
    const top = await topOf(await grow(end, piece.from + piece.items.length, count, () => after.shift() ?? fail("a piece short of hashes")));
    if (after.length) fail("a piece with hashes to spare");
    return { end, top, nodes };
  }

  /** Whether `update` is item `i` of `log`: the item it holds there, or where the log starts
   *  past it, proven by `path` to the peak before its start that holds it. */
  async function signed(log, i, update, path) {
    if (i >= log.end) return false;
    if (i >= log.start) return equal((await itemsOf(log, i, i + 1))[0], update);
    return await proves(log.before, log.start, i, update, path);
  }

  /** The path from `lane`'s update, item `i` of `log`, its tree's, to the peak before item
   *  `start` that holds it, empty where `i` is not before `start`. The path the lane keeps
   *  goes to a peak before where the log started when it was kept: a path to a smaller peak
   *  is the start of one to a larger, so each hash of it is on the path whatever `start` is;
   *  and the log's start only moves back, so each subtree beside the item past it is a peak
   *  before the log's start, or made from the log: from its nodes, or the update beside it
   *  hashed. */
  async function pathOf(log, lane, start) {
    const i = lane.index, kept = keptPath(log, lane), S = log.span;
    const peak = blocks(start).find(([lo, s]) => i >= lo && i < lo + s);
    const size = peak ? peak[1] : 1, lo = Math.max(i - (i % S), log.start), out = [];
    const short = 2 ** kept.length < Math.min(size, S);    // levels under its span to make
    const hi = Math.min(lo - (lo % S) + S, log.end);
    const run = short ? { from: lo, items: await itemsOf(log, lo, hi) } : null;
    for (let s = 1; s < size; s *= 2) {
      const b = i - (i % s);
      out.push(kept[out.length] ?? (await nodeOf(log, (b / s) % 2 ? b - s : b + s, s, run)));
    }
    return out;
  }

  // ---- one store ----------------------------------------------------------------------------

  function open(options) {
    const { protocol, names, mayRead = () => true, accepts = () => true, keeps = () => false, now = () => Date.now(), maxAnswer = MAX_ANSWER } = options;
    const locks = new Map();
    const prefix = (author, ref, context) => `${toHex(author)}.${ref.toString(16).padStart(8, "0")}.${context.length ? toHex(context) : "_"}`;
    /** A tree's tag, which its keys are under, so that a key stays short enough to be a file's
     *  name. */
    const tagOf = async (author, ref, context) =>
      toHex((await sha256([author, u32(ref), named(context)])).subarray(0, 16));

    /** Run `fn` with a tree to itself, so two reads never save over each other. */
    async function locked(key, fn) {
      const before = locks.get(key) ?? Promise.resolve();
      let release;
      const tail = before.then(() => new Promise((r) => { release = r; }));
      locks.set(key, tail);
      await before;
      try { return await fn(); } finally {
        release();
        if (locks.get(key) === tail) locks.delete(key);
      }
    }

    // ---- what is stored ----
    // A tree: { p, tag, author, ref, context, root, log, checked, lanes: thread -> lane, or
    // null where none is held, as read; inline: the lanes kept in its record, not yet in their
    // own }. No lane is behind an update before `checked`. A lane: { thread, log, index,
    // count, path }, its posts, and the update of them, number `index` of the tree's log,
    // with the path from it to the peak before the log's start that holds it, where the log
    // starts past it. That path holds as the log grows, so a lane is written only when it
    // changes.

    /** A tree as its record has it, empty where the heads show none is held. */
    async function load(author, ref, context) {
      await ready();
      return await read(author, ref, context, heads.has(prefix(author, ref, context)));
    }

    const laneKey = (tag, thread) => `l.${tag}.${thread}`;
    const laneBytes = (t, l) => [fromHex(l.thread), ...logBytes(l.log), u32(l.index),
      u32(l.count), ...hashes(keptPath(t.log, l))];
    function readLane(r, tag) {
      const thread = toHex(r.bytes(32));
      const log = readLog(r, `d.${tag}.${thread}`, WIRE, fromHex(thread));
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
      if (value[0] !== FORMAT) fail("a state of another format");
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
      if (!t.lanes.has(thread)) {
        const held = heads.get(t.p)?.lanes.has(thread);
        t.lanes.set(thread, held ? await loadLane(t.tag, thread) : null);
      }
      return t.lanes.get(thread);
    }

    /** Each tree's HEAD, by `p`: what syncing and serving decide on, { p, tag, author, ref,
     *  context, count, closes, start, end, checked, lanes: thread -> { start, end, index,
     *  count }, or null until it is first asked for }, `count` its root's and `closes` whether
     *  it closes an earlier key's tree. A start reads each tree's
     *  record and lists the lanes held, and `save` keeps each head as its record is written. */
    const heads = new Map();
    const laneHeadOf = (l) =>
      ({ start: l.log.start, end: l.log.end, index: l.index, count: l.count });
    function remember(t, lanes) {
      const { p, tag, author, ref, context } = t;
      const h = heads.get(p) ?? { p, tag, author, ref, context, lanes: new Map() };
      Object.assign(h, { count: t.root.count, closes: t.root.closes.count > 0,
        start: t.log.start, end: t.log.end, checked: t.checked });
      for (const l of lanes) h.lanes.set(l.thread, laneHeadOf(l));
      heads.set(t.p, h);
    }
    /** The log of tree `h`, a head, as far as reading its updates needs: not to add to it. */
    const logOf = (h) => ({ ...newLog(`d.${h.tag}.log`, UPDATE, null, h.start), end: h.end });
    /** The head of a lane of tree `h`, a head, or undefined where none is held. */
    async function laneHead(h, thread) {
      if (h.lanes.get(thread) === null) {
        const l = (await loadLane(h.tag, thread)) ?? fail("a lane whose record is gone");
        if (h.lanes.get(thread) === null) h.lanes.set(thread, laneHeadOf(l));
      }
      return h.lanes.get(thread);
    }

    /** Where a later key closed a tree, by its tag: { count, top }, each kept as `c.<tag>`. */
    const closedAt = new Map();

    let started = null;
    /** Before any record is loaded, each tree's is read for its head, the lanes listed and the
     *  closes read. */
    const ready = () => (started ??= (async () => {
      for (const name of await fs.list("t.")) {
        const m = /^t\.([0-9a-f]{64})\.([0-9a-f]{8})\.([0-9a-f]+|_)$/.exec(name);
        if (!m) continue;
        const context = m[3] === "_" ? EMPTY : fromHex(m[3]);
        const t = await read(fromHex(m[1]), parseInt(m[2], 16), context, true);
        if (t.root) remember(t, t.inline);
      }
      for (const name of await fs.list("c.")) {
        const m = /^c\.([0-9a-f]{32})$/.exec(name), c = m && (await fs.get(name));
        if (c) closedAt.set(m[1], { count: readU32(c, 0), top: c.slice(4) });
      }
      const byTag = new Map([...heads.values()].map((h) => [h.tag, h]));
      for (const name of await fs.list("l.")) {
        const m = /^l\.([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(name), h = m && byTag.get(m[1]);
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

    /** Keep where a tree's first root closes an earlier key's tree, `[count u32][top 32]`, so
     *  that tree's roots past it are refused. */
    async function keepClose(context, root) {
      if (!root.closes.count) return;
      const tag = await tagOf(root.author, root.closes.ref, context);
      await fs.put(`c.${tag}`, root.bytes.subarray(76, ROOT));
      closedAt.set(tag, { count: root.closes.count, top: root.closes.top.slice() });
    }

    /** The heads of the trees held in `context`, or with null in any. */
    async function trees(context) {
      await ready();
      return [...heads.values()].filter((h) => !context || equal(h.context, context));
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
       *  `from` where the log is sent from (null: none of it), `log` whether it is wanted for
       *  itself, and `lanes` those wanted that it holds to their update, each with where the
       *  asker's ends, `had`. */
      const offer = async (h) => {
        const id = toHex(treeId(h.author, h.ref)), N = h.count, held = has.get(id);
        const end = held?.end;
        if (h.end !== N || end > N) return null;   // not held to its root, or asker ahead
        const whole = has.has(toHex(treeId(h.author, ANY))), wantLog = logs || whole;
        const from = end !== undefined ? (end < N ? end : null) : wantLog ? (tail && !whole ? N - tail : 0) : N;
        const lanes = [];
        for (const [thread, listed] of wanted) {
          const l = await laneHead(h, thread), had = listed.get(id) ?? 0;
          if (l && l.end === l.count && l.count > had) lanes.push({ thread, had });
        }
        const log = wantLog && from !== null;
        return log || lanes.length ? { held, from, log, lanes } : null;
      };
      const parts = [];
      let size = 0, more = false;
      // A tree that closes another goes before it, so the asker holds the close when the
      // closed tree's root comes, and takes it as sealed rather than refuse a retired key's.
      const hs = await trees(context);
      for (const h of [...hs.filter((h) => h.closes), ...hs.filter((h) => !h.closes)]) {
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
          const lane = await laneOf(t, thread), own = lane.log;
          if (had && had < own.start) continue;
          lanes.push({ lane, from: had || Math.max(own.start, tail ? lane.count - tail : 0) });
        }
        if (!lanes.length && !o.log) return null;
        const held = o.from === null ? null : t.log;
        if (held && o.held?.end < held.start) return null;     // nothing the asker could check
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
      return await locked(prefix(author, ref, context), async () => {
        const t = await load(author, ref, context);
        if (!t.root) return EMPTY;
        const log = equal(thread, ZERO32) ? t.log : (await laneOf(t, toHex(thread)))?.log;
        if (!log || log.start >= start || log.end < start) return EMPTY;
        const from = Math.max(log.start, start - n, start - Math.floor(maxAnswer / log.size));
        return (await pieceOf(log, from, start, maxAnswer)).bytes;
      });
    }

    /** A peer's frame under the app's protocol: a request, answered with the reply; a push,
     *  answered with what onPush answers; false for neither. */
    async function onFrame(peer, frame) {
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
      const got = await netSend(peer, protocol, concat([u8(type), ...parts]), true);
      if (got[0] !== 1) fail("no answer");
      return got.subarray(1);
    }

    /** Posts sent in `thread`, with the thread put back, each checked to match its id. */
    async function postsIn(author, thread, rows) {
      const out = [];
      for (const row of rows) {
        const post = concat([fromHex(thread), row]);
        if (!equal(await idOf(author, post), idIn(post))) fail("a post that does not match its id");
        out.push(post);
      }
      return out;
    }

    /** Take one tree's part of an answer from `r`: its root, or only its name where the asker
     *  holds a signed log to its count; the log held moved on from where it ends; then each
     *  lane on its own, its update in the log held. A part under an older root than the one
     *  held brings nothing. */
    async function take(r, ctx) {
      const sent = r.u8() ? readRoot(r.bytes(SIGNED).slice()) : null;
      const author = (sent?.author ?? r.bytes(32)).slice(), ref = sent?.ref ?? r.u32();
      const updates = r.u8() ? readPiece(r, readUpdate) : null, lanes = [];
      for (let n = r.u16(); n > 0; n--) lanes.push({ thread: toHex(r.bytes(32)), index: r.u32(), path: readHashes(r), count: r.u32(), piece: readPiece(r, readRow) });
      const { context, peer } = ctx;
      if (!(await accepts(author, context))) return;
      try {
        await locked(prefix(author, ref, context), async () => {
          const t = await load(author, ref, context), root = sent ?? t.root;
          const N = t.root ? t.root.count : -1, E = t.root ? t.log.end : -1;
          if (!root || root.count < N) return;
          const closed = closedAt.get(t.tag);
          // A closed tree moves on only to where it was closed: before it, a stolen key could
          // sign a history of its own.
          const astray = closed && (root.count === closed.count ? !equal(root.top, closed.top)
            : root.count > Math.min(N, closed.count));
          if (astray) fail("a root other than where a later key closed its tree");
          if (root.count === N && !equal(root.top, t.root.top)) fail("a fork: two histories of one length");
          if (root.count > N) {
            const k = await names.keyOf(author, root.ref, peer), sig = root.bytes.subarray(ROOT);
            if (!k || (await host.call("identity/verify-hybrid", [k.key.subarray(0, ED), k.key.subarray(ED), sig.subarray(0, 64), sig.subarray(64),
              DOMAIN_ROOT, named(context), root.bytes.subarray(0, ROOT)]))[0] !== 1) fail("a bad root signature");
            if (t.root ? !equal(root.bytes.subarray(72, ROOT), t.root.bytes.subarray(72, ROOT))
              : root.closes.count && !(await names.after(author, root.ref, root.closes.ref))) fail("a root that closes what it may not");
            // A new root at a retired epoch is refused; only the author's own recovery, or the
            // root a later key closed the old tree at, may take old-epoch history.
            const admitted = await names.admit(author, root.ref, peer);
            const me = await names.self().catch(() => null);
            const own = me && equal(me.id, author);
            const sealed = closed && root.count === closed.count && equal(root.top, closed.top);
            if (admitted !== true && !own && !sealed) fail("a root from a retired key");
          }
          // The log moves on only from where it ends, and a node that keeps starts it at 0.
          const moves = E < root.count;
          if (moves) {
            const u = updates;
            if (!u || (t.root ? u.from !== E : ctx.keeper && u.from > 0)) return;
            // A root needs its log's updates.
            if (!u.items.length && u.from < root.count) return;
            const rewrite = "a rewrite: the history does not extend the one held";
            if (t.root && !sameHashes(u.before, t.log.peaks)) fail(rewrite);
            const { end, top, nodes } = await fold(u, root.count, LOG_SPAN);
            if (!equal(top, root.top)) {
              fail(t.root ? rewrite : "updates that do not lead to the signed top");
            }
            const log = t.root ? t.log
              : newLog(`d.${t.tag}.log`, UPDATE, null, u.from, u.before);
            await append(log, u.items, nodes, end);
            Object.assign(t, { root, log, checked: N < 0 ? u.from : t.checked });
            if (N < 0) await keepClose(context, root);
            ctx.took += 1 + u.items.length;
          }
          // A lane's posts make the top in its update, which is in the log held; and they
          // extend the lane held.
          const written = new Map();
          for (const s of t.log.end === t.root.count ? lanes : []) {
            try {
              const held = await laneOf(t, s.thread), log = held?.log;
              if (held && s.index < held.index) continue;
              const posts = await postsIn(author, s.thread, s.piece.items);
              const q = { ...s.piece, items: posts };
              const { end: peaks, top, nodes } = await fold(q, s.count, LANE_SPAN);
              const update = concat([fromHex(s.thread), u32(s.count), top]);
              if (!(await signed(t.log, s.index, update, s.path))) {
                fail("the posts do not build the signed lane");
              }
              if (log && (q.from !== log.end || !sameHashes(q.before, log.peaks))) {
                fail("a rewrite: the lane does not extend the one held");
              }
              if (!log && ctx.keeper && q.from > 0) continue;
              const got = log ??
                newLog(`d.${t.tag}.${s.thread}`, WIRE, fromHex(s.thread), q.from, q.before);
              await append(got, posts, nodes, peaks);
              const lane = { thread: s.thread, log: got, index: s.index, count: s.count,
                path: s.index < t.log.start ? s.path : [] };
              t.lanes.set(s.thread, lane);
              written.set(s.thread, lane);
              if (posts.length) ctx.changed.push({ context, author, ref: root.ref, thread: fromHex(s.thread) });
              ctx.took += posts.length;
            } catch (e) { ctx.faults.push({ peer, author, thread: fromHex(s.thread), why: e.message }); }
          }
          if (moves || written.size) await save(t, [...written.values()]);
        });
      } catch (e) { ctx.faults.push({ peer, author, thread: null, why: e.message }); }
    }

    /** Take from each of `peers` what is new in `context`: with `what` a list of threads, every
     *  author's lane in them; "logs", every tree's log; "all", the logs and every lane they show
     *  to be behind. A log or lane not held comes whole, or its last `tail` items, and this
     *  node's own logs come whole. A peer is asked again while its answer says there is more,
     *  or for "all" a lane is behind, and only while something comes. Answers { changed, faults }. */
    async function sync(peers, context = EMPTY, what = "all", { tail = 0 } = {}) {
      const changed = [], faults = [], self = await names.self().catch(() => null), keeper = !!(await keeps(context));
      for (const peer of peers) {
        const ctx = { peer, context, keeper, changed, faults, took: 0 };
        try {
          for (let first = true, more = false; ; first = false) {
            const held = [], hs = await trees(context);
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
            const r = new Reader(reply), took = ctx.took;
            more = r.u8() === 1;
            for (let n = r.u16(); n > 0; n--) await take(r, ctx);
            if (ctx.took === took) break;
          }
        } catch (e) { faults.push({ peer, why: e.message }); }
      }
      return { changed, faults };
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
      const logIn = async (t) => t.root && (key ? (await laneOf(t, key))?.log : t.log);
      if (!(await accepts(author, context))) return 0;
      for (const h of await trees(context)) {
        if (!equal(h.author, author)) continue;
        // Asked without the tree to itself, so a slow peer holds up no write to it; and taken
        // only where the log still starts where it was asked from.
        const start = (await logIn(await load(author, h.ref, context)))?.start;
        if (!start) continue;
        const reply = await request(peer, OLDER,
          [named(context), treeId(author, h.ref), thread ?? ZERO32, u32(start), u32(n)]);
        if (!reply.length) continue;
        const p = readPiece(new Reader(reply), key ? readRow : readUpdate);
        const items = key ? await postsIn(author, key, p.items) : p.items;
        got += await locked(h.p, async () => {
          const t = await load(author, h.ref, context), nodes = [];
          const lane = key ? await laneOf(t, key) : null;
          const log = t.root && (key ? lane?.log : t.log);
          if (log?.start !== start) return 0;
          if (!items.length || p.from + items.length !== log.start || p.before.length !== blocks(p.from).length ||
            !sameHashes(await add(p.before, p.from, items, log.span, nodes), log.before)) {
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
          await save(t, lane ? [lane] : []);
          if (cut) await fs.delete(chunkKey(log, start));
          return items.length;
        });
      }
      return got;
    }

    /** What `peer` says it holds that this node may read, in `context` or with null in any:
     *  [{ context, author, ref, thread, start, end, count }], thread null for a tree's log. */
    async function list(peer, context = null) {
      const r = new Reader(await request(peer, LIST, [u8(context ? 0 : 1), named(context ?? EMPTY)])), out = [];
      for (let n = r.u32(); n > 0; n--) {
        const c = r.bytes(r.u8()).slice(), author = r.bytes(32).slice(), ref = r.u32(), thread = r.bytes(32).slice();
        out.push({ context: c, author, ref, thread: equal(thread, ZERO32) ? null : thread, start: r.u32(), end: r.u32(), count: r.u32() });
      }
      return out;
    }

    async function push(peers, context, threads) {
      const frame = concat([u8(PUSH), named(context), ...threads]);
      await Promise.all(peers.map((p) => netSend(p, protocol, frame).catch(() => {})));
    }

    // ---- writing ----

    /** New posts after those of tree `t`, each { thread, kind, parent, body }: `thread` null
     *  starts a thread, and "previous" is the thread of the item before. A post holds its
     *  body's hash and length, and the body is the caller's to keep. */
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
        if (thread) post.set(thread, 0);
        post.set(timeBytes(last), 32);
        post[72] = item.kind ?? 0;
        if (item.parent) post.set(item.parent, 73);
        post.set(await sha256(body), 137);
        post.set(u32(body.length), 169);
        post.set(await idOf(me.id, post), 40);
        if (!thread) post.set(idIn(post), 0);
        made.push(post);
        previous = post.slice(0, 32);
      }
      return made;
    }

    /** What a new tree closes: the root held of this author's latest tree under an earlier key. */
    async function closing(me, context) {
      let best = null;
      for (const h of await trees(context)) {
        if (!equal(h.author, me.id) || !(await names.after(me.id, me.ref, h.ref)) || (best && !(await names.after(me.id, h.ref, best.ref)))) continue;
        best = (await load(me.id, h.ref, context)).root ?? best;
      }
      return best ? concat([u32(best.ref), u32(best.count), best.top]) : new Uint8Array(40);
    }

    /** Add `made` to this node's lanes in tree `t`, an update of each lane to its log, and sign. */
    async function sign(t, me, context, made) {
      if (t.root && t.log.end !== t.root.count) {
        fail("sync first: this node does not have the end of its own log");
      }
      const closes = t.root ? t.root.bytes.subarray(72, ROOT) : await closing(me, context);
      t.log ??= newLog(`d.${t.tag}.log`, UPDATE);
      const writes = new Map(), n = t.log.end, updates = [], written = [];
      for (const post of made) writes.set(threadIn(post), [...(writes.get(threadIn(post)) ?? []), post]);
      // A lane is behind where the log has a later update of its thread than the lane's own,
      // by another device of the author's: only those after it are read, none for a new thread,
      // and they must be held.
      let from = n;
      for (const [thread, [p]] of writes) {
        if (equal(p.subarray(0, 32), idIn(p))) continue;
        from = Math.min(from, ((await laneOf(t, thread))?.index ?? -1) + 1);
      }
      if (from < t.log.start) fail("page back first: this node does not hold its log that far");
      const last = await latestIn(t.log, from);
      for (const [thread, added] of writes) {
        const lane = await laneOf(t, thread);
        const log = lane?.log ?? newLog(`d.${t.tag}.${thread}`, WIRE, fromHex(thread));
        if ((last.get(thread) ?? 0) > log.end || (lane && log.end !== lane.count)) {
          fail("sync the thread first: this node does not have the end of its lane");
        }
        const nodes = [];
        await append(log, added, nodes, await add(log.peaks, log.end, added, log.span, nodes));
        const top = await topOf(log.peaks);
        written.push({ thread, log, index: n + updates.length, count: log.end, path: [] });
        updates.push(concat([fromHex(thread), u32(log.end), top]));
      }
      const nodes = [];
      const peaks = await add(t.log.peaks, n, updates, t.log.span, nodes);
      await append(t.log, updates, nodes, peaks);
      if (t.checked === n) t.checked = t.log.end;     // each update is of a lane just written
      const top = await topOf(t.log.peaks);
      const body = concat([me.id, u32(me.ref), u32(t.log.end), top, closes]);
      t.root = readRoot(concat([body, await host.call("identity/sign-hybrid", [DOMAIN_ROOT, named(context), body])]));
      if (n === 0) await keepClose(context, t.root);
      await save(t, written);
      return { links: made.map((p) => concat([me.id, idIn(p)])), posts: made.map((p) => ({ thread: p.slice(0, 32), id: p.slice(40, 72), bodyHash: p.slice(137, 169) })) };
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
      const context = made[0].slice(0, 32);
      return await locked(prefix(me.id, me.ref, context), async () => ({ ...(await sign(await load(me.id, me.ref, context), me, context, made)), context }));
    }

    // ---- reading what is held ----

    /** `author`'s posts held under `context`, in `threads`, any list of thread ids, or with
     *  null in all, in each of its trees, oldest first; `index` is a post's number in its lane. */
    async function posts(author, context = EMPTY, threads = null) {
      const held = [], keys = threads && [...new Set(Array.from(threads, toHex))];
      for (const h of await trees(context)) {
        if (!equal(h.author, author)) continue;
        const lanes = keys ? keys.filter((k) => h.lanes.has(k)) : [...h.lanes.keys()];
        if (!lanes.length) continue;
        const t = await load(author, h.ref, context);
        for (const th of lanes) {
          const log = (await laneOf(t, th))?.log;
          if (log) (await itemsOf(log, log.start, log.end)).forEach((p, i) => held.push({ p, ref: h.ref, index: log.start + i }));
        }
      }
      return held.sort((a, b) => timeOf(a.p) - timeOf(b.p)).map(({ p, ref, index }) => ({ author: author.slice(), ref, thread: p.slice(0, 32), index,
        time: timeOf(p), id: p.slice(40, 72), kind: p[72], parent: { author: p.slice(73, 105), id: p.slice(105, 137) },
        bodyHash: p.slice(137, 169), blen: readU32(p, 169), link: concat([author, idIn(p)]) }));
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

  return { open, DOMAIN_ROOT };
})();
