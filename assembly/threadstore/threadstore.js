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
//     names: { self(), keyOf(author, ref, peer), after(author, a, b) },
//                                        who signs. A root names its key by `ref`, 4 bytes
//                                        that mean nothing here: self() answers { id, ref,
//                                        key }, keyOf { key } or null, and after whether key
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
//           [n u16] n × [tree][end u32]                          trees held, to where their logs go
//           [k u16] k × [thread 32][j u16] j × [tree][end u32]   threads wanted, their lanes held
//           → [more u8][t u16] t × one tree's part: ([1][root], or [0][tree] where the
//               asker's log ends at its count; [has log u8][piece of updates]
//               [l u16] l × [thread 32][index u32][path][count u32][piece of posts])
//   LIST    [every u8][context] → [n u32] n × [context][tree][thread 32, or zero: the log][start u32][end u32][count u32]
//   OLDER   [context][tree][thread 32, or zero: the log][start u32][n u32] → [piece]
//   PUSH    [context] n × [thread 32]                            one-way: these threads have news
// A PIECE is [from u32][peaks before][n u32] n × item [hashes after]. An item is an update,
// 68 bytes, or a post, 141, its thread left out. A post names its body by hash and length: the
// body is the application's to keep and fetch, as a blob (blobs.js). A root is
// [author 32][ref u32][count u32][top 32][closes: ref u32, count u32, top 32] and the hybrid
// signature over "threadstore-root-v5\0" ‖ context ‖ those 112 bytes; a closed count of 0
// closes nothing.
//
//   t.<author>.<ref>.<context, or _>      [format u8][root][end u32][peaks at end]
//                                         [checked u32][n u32] n × lane:
//                                         [thread 32][end u32][peaks at end][index u32][count u32]
//                                         [top 32][path]
//   d.<tag>.log, d.<tag>.l.<thread>       a log: [start u32][peaks before][items]
//   d.<tag>.log.h, d.<tag>.l.<thread>.h   its nodes, once it has any: [from u32][nodes],
//                                         from at or before its start
//   d.<tag>.c                             [count u32][top 32]: where a later key closed this tree
// where a tree's tag is the first 16 bytes of H(author ‖ ref u32 ‖ context), so that a lane's
// key, 101 characters, can be a file's name. Only a tree's state is under t., so listing the
// trees reads no lane's name.

const Threadstore = (() => {
  "use strict";

  const POST = 173, WIRE = POST - 32, UPDATE = 68, ROOT = 112, SIGNED = ROOT + 3373, ED = 32;
  const DOMAIN_ROOT = utf8Encode("threadstore-root-v5\0");
  const READ = 1, LIST = 2, OLDER = 3, PUSH = 4;
  const ANY = 0xffffffff, MAX_ANSWER = 1 << 20, FORMAT = 1;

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

  const leafHash = (item) => sha256([u8(0), item]);
  const nodeHash = (left, right) => sha256([u8(1), left, right]);

  /** Where the peaks of `n` items stand: [first item, size] of each, largest first. */
  function blocks(n) {
    const out = [];
    for (let size = 2 ** 31, lo = 0; size >= 1; size /= 2) if (n - lo >= size) { out.push([lo, size]); lo += size; }
    return out;
  }

  /** The peaks of `n` items with `items` added. `proofs` are of items to go on proving, each
   *  { index, path }: where two subtrees join, a path on either side gains the other. The
   *  subtrees of SPAN items or more that the items complete go to `nodes`, as they are kept. */
  async function add(peaks, n, items, proofs = [], nodes = []) {
    const out = [...peaks];
    for (const item of items) {
      let h = await leafHash(item), start = n, size = 1;
      for (let m = n; m % 2 === 1; m = (m - 1) / 2) {
        const left = out.pop();
        for (const p of proofs) {
          if (p.index >= start && p.index < start + size) p.path.push(left);
          else if (p.index >= start - size && p.index < start) p.path.push(h);
        }
        h = await nodeHash(left, h);
        start -= size;
        size *= 2;
        if (size >= SPAN) nodes.push(h);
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

  // ---- logs and pieces: { key, size, start, before: the peaks before it, end } ------------
  // A log is its file, [start u32][peaks before][items], which only grows: its items are read
  // by index and added at its end. Its NODES, in `key`.h as [from u32][nodes], are the tops of
  // the full subtrees of SPAN items or more that the items from `from` complete, in the order
  // they complete them, smallest first. They are the subtrees of the tree whose leaves are
  // runs of SPAN items, so the first i items complete `spans(i)` of them.
  // The state, written last, says where a log ends: a crash before it leaves more in a file
  // than counts, which is written over when one is added. Paging back writes the nodes before
  // the items, so `from` is at or before the log's start. Until a log's items complete a node,
  // its nodes file counts for nothing, and the first node writes it whole.

  const SPAN = 16;
  const spans = (i) => 2 * Math.floor(i / SPAN) - blocks(Math.floor(i / SPAN)).length;
  const newLog = (key, size, start = 0, before = []) =>
    ({ key, size, start, before, end: start });

  /** Items `lo` to `hi` of `log`, read in one run. */
  async function itemsOf(log, lo, hi) {
    const { start, size } = log, n = hi - lo, at = 4 + 32 * log.before.length;
    if (n <= 0) return [];
    const got = await fs.read(log.key, at + (lo - start) * size, n * size);
    if (got?.length !== n * size) fail("a log whose file is short");
    return Array.from({ length: n }, (_, i) => got.slice(i * size, (i + 1) * size));
  }

  /** Add `bytes` to the file at `key`, whose first `length` bytes count, `head` and what
   *  follows: appended where that is all it holds, else written again with what counts. */
  async function appendFile(key, head, length, bytes) {
    const just = length > head.length && (await fs.size(key)) === length;
    if (just) return await fs.append(key, bytes);
    const held = length > head.length ? await fs.read(key, 0, length) : head;
    if (held?.length !== length) fail("a log whose file is short");
    await fs.put(key, concat([held, bytes]));
  }

  /** Add `items` to the end of `log`, and after them `nodes`, those they complete. */
  async function append(log, items, nodes = []) {
    const head = concat([u32(log.start), ...log.before]), end = log.end;
    await appendFile(log.key, head, head.length + (end - log.start) * log.size, concat(items));
    log.end += items.length;
    if (!nodes.length) return;
    const had = spans(end) > spans(log.start);
    const from = had ? await nodesFrom(log) : (log.from = log.start);
    const length = 4 + 32 * (spans(end) - spans(from));
    await appendFile(log.key + ".h", u32(from), length, concat(nodes));
  }

  /** Where `log`'s nodes go from, once its items complete any. */
  async function nodesFrom(log) {
    if (log.from === undefined) {
      const h = await fs.read(log.key + ".h", 0, 4);
      const from = h?.length === 4 ? readU32(h, 0) : Infinity;
      log.from = from <= log.start ? from : fail("a log whose nodes are gone");
    }
    return log.from;
  }

  /** The `n` nodes of `log` from node `at`, as bytes. */
  async function nodesAt(log, at, n) {
    if (!n) return EMPTY;
    const offset = 4 + 32 * (at - spans(await nodesFrom(log)));
    const got = await fs.read(log.key + ".h", offset, 32 * n);
    return got?.length === 32 * n ? got : fail("a log whose nodes are short");
  }

  /** The top of the `size` items of `log` from `lo`, given `peaks`, those at its end: a peak
   *  before its start or at its end, a node, or hashed from fewer than SPAN items, those of
   *  `run`, { from, items }, where it holds them. */
  async function nodeOf(log, peaks, lo, size, run = null) {
    const k = blocks(log.start).findIndex(([l, s]) => l === lo && s === size);
    if (k >= 0) return log.before[k];
    const e = blocks(log.end).findIndex(([l, s]) => l === lo && s === size);
    if (e >= 0) return peaks[e];
    if (size >= SPAN) {
      const at = spans(lo + size - 1) + Math.log2(size / SPAN);
      return await nodesAt(log, at, 1);
    }
    const from = Math.max(lo, log.start);
    if (!(run?.from <= from && lo + size <= run.from + run.items.length)) {
      run = { from, items: await itemsOf(log, from, lo + size) };
    }
    if (size === 1) return await leafHash(run.items[lo - run.from]);
    const half = size / 2;
    return await nodeHash(await nodeOf(log, peaks, lo, half, run), await nodeOf(log, peaks, lo + half, half, run));
  }

  /** An update or a post as it goes in a piece: a post without its thread. */
  const wire = (item) => (item.length === UPDATE ? item : item.subarray(32));
  const wireOf = (log) => (log.size === POST ? WIRE : UPDATE);

  /** The piece of `log`, whose peaks at its end are `peaks`, from item `from` standing for its
   *  first `to`: as many items as fit in `room`, and at least one. */
  async function pieceOf(log, peaks, from, to, room) {
    const m = Math.min(to, from + Math.max(1, Math.floor(room / wireOf(log))));
    // Its items, and those of the runs of SPAN it begins and ends in, which the peaks at
    // either end are hashed from, read in one run.
    const lo = Math.max(log.start, from - (from % SPAN));
    const run = { from: lo, items: await itemsOf(log, lo, Math.min(to, m - (m % SPAN) + SPAN)) };
    const parts = run.items.slice(from - lo, m - lo).map(wire);
    const peaksAt = async (i) => {
      const out = [];
      for (const [l, size] of blocks(i)) out.push(await nodeOf(log, peaks, l, size, run));
      return out;
    };
    const after = [];
    if (m < to) {
      await grow(await peaksAt(m), m, to, async (l, size) => {
        after.push(await nodeOf(log, peaks, l, size, run));
        return after[after.length - 1];
      });
    }
    return { cut: m < to, bytes: concat([u32(from), ...hashes(await peaksAt(from)), u32(m - from), ...parts, ...hashes(after)]) };
  }

  const readPiece = (r, one) => ({ from: r.u32(), before: readHashes(r), items: Array.from({ length: r.u32() }, () => one(r)), after: readHashes(r) });
  const readUpdate = (r) => r.bytes(UPDATE).slice();
  const readRow = (r) => r.bytes(WIRE).slice();

  /** What a piece makes: the peaks at its end, the top of the first `count` items, which it
   *  stands for, and the nodes its items complete. `proofs` go on proving across it, as in `add`. */
  async function fold(piece, count, proofs = []) {
    if (piece.before.length !== blocks(piece.from).length) fail("a piece without the peaks before it");
    const nodes = [], end = await add(piece.before, piece.from, piece.items, proofs, nodes), after = [...piece.after];
    const top = await topOf(await grow(end, piece.from + piece.items.length, count, () => after.shift() ?? fail("a piece short of hashes")));
    if (after.length) fail("a piece with hashes to spare");
    return { end, top, nodes };
  }

  /** The log at `key` to item `end`, or null. */
  async function loadLog(key, end, size) {
    const head = await fs.read(key, 0, 4 + 32 * 32);
    if (!head) return null;
    const r = new Reader(head), start = r.u32(), before = readPeaks(r, start);
    return end < start ? null : { key, size, start, before, end };
  }

  // ---- one store ----------------------------------------------------------------------------

  function open(options) {
    const { protocol, names, mayRead = () => true, accepts = () => true, keeps = () => false, now = () => Date.now(), maxAnswer = MAX_ANSWER } = options;
    const locks = new Map();
    const prefix = (author, ref, context) => `${toHex(author)}.${ref.toString(16).padStart(8, "0")}.${context.length ? toHex(context) : "_"}`;
    /** Where a tree's logs are kept: under a tag of it, so that a key stays short enough to be a
     *  file's name. */
    const dataOf = async (author, ref, context) => "d." + toHex((await sha256([author, u32(ref), named(context)])).subarray(0, 16));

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
    // A tree: { p, author, ref, context, root, end, peaks, checked, log, lanes: thread ->
    // { thread, end, peaks, at: { index, count, top, path }, log } }: `end` is how far a log
    // goes, `peaks` its peaks there, `at` the update a lane is held as of, and no lane is
    // behind an update before `checked`; a `log` is read when needed.

    async function load(author, ref, context) {
      await ready();
      return await read(author, ref, context);
    }

    /** A tree's state, as `save` writes it. */
    async function read(author, ref, context) {
      const p = prefix(author, ref, context), value = await fs.get("t." + p);
      const t = { p, d: null, author, ref, context, root: null, end: 0, peaks: [], checked: 0,
        log: null, lanes: new Map() };
      if (!value) return t;
      if (value[0] !== FORMAT) fail("a state of another format");
      const r = new Reader(value.subarray(1));
      Object.assign(t, { root: readRoot(r.bytes(SIGNED).slice()), end: r.u32() });
      t.peaks = readPeaks(r, t.end);
      t.checked = r.u32();
      for (let n = r.u32(); n > 0; n--) {
        const thread = toHex(r.bytes(32)), end = r.u32(), peaks = readPeaks(r, end);
        const at = { index: r.u32(), count: r.u32(), top: r.bytes(32).slice(), path: readHashes(r) };
        t.lanes.set(thread, { thread, end, peaks, at, log: null });
      }
      return t;
    }

    /** Each tree's HEAD, by `p`: what syncing and serving decide on, { p, author, ref,
     *  context, count, end, checked, lanes: thread -> { end, count } }, `count` its root's. A
     *  start reads every state, and `save` keeps each head as its state is written. */
    const heads = new Map();
    const headOf = (t) => ({ p: t.p, author: t.author, ref: t.ref, context: t.context,
      count: t.root.count, end: t.end, checked: t.checked,
      lanes: new Map([...t.lanes.values()].map((l) => [l.thread, { end: l.end, count: l.at.count }])),
    });

    let started = null;
    /** Before any state is loaded, each is read for its head. */
    const ready = () => (started ??= (async () => {
      for (const name of await fs.list("t.")) {
        const m = /^t\.([0-9a-f]{64})\.([0-9a-f]{8})\.([0-9a-f]+|_)$/.exec(name);
        if (!m) continue;
        const context = m[3] === "_" ? EMPTY : fromHex(m[3]);
        const t = await read(fromHex(m[1]), parseInt(m[2], 16), context);
        heads.set(t.p, headOf(t));
      }
    })());

    /** Write a tree's state: where its logs end, which counts what is in their files. */
    async function save(t) {
      await fs.put("t." + t.p, concat([u8(FORMAT), t.root.bytes, u32(t.end), ...t.peaks,
        u32(t.checked), u32(t.lanes.size),
        ...[...t.lanes.values()].flatMap((l) => [fromHex(l.thread), u32(l.end), ...l.peaks, u32(l.at.index), u32(l.at.count), l.at.top, ...hashes(l.at.path)])]));
      heads.set(t.p, headOf(t));
    }

    const tagOf = async (t) => (t.d ??= await dataOf(t.author, t.ref, t.context));
    /** Where a tree keeps its log, or with a thread that lane. */
    const logKey = async (t, thread) => (await tagOf(t)) + (thread ? `.l.${thread}` : ".log");

    /** Keep where a tree's first root closes an earlier key's tree, `[count u32][top 32]`, so
     *  that tree's roots past it are refused. */
    async function keepClose(context, root) {
      if (!root.closes.count) return;
      const at = await dataOf(root.author, root.closes.ref, context);
      await fs.put(`${at}.c`, root.bytes.subarray(76, ROOT));
    }

    /** A tree's log. The state is written after it, so a tree held has one. */
    async function logOf(t) {
      t.log ??= (await loadLog(await logKey(t), t.end, UPDATE)) ?? fail("a tree whose log is gone");
      return t.log;
    }

    async function laneLog(t, thread) {
      const lane = t.lanes.get(thread);
      if (lane && !lane.log) lane.log = await loadLog(await logKey(t, thread), lane.end, POST);
      return lane?.log ?? null;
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
      for (let n = r.u16(); n > 0; n--) has.set(toHex(r.bytes(36)), r.u32());
      for (let n = r.u16(); n > 0; n--) {
        const thread = toHex(r.bytes(32)), lanes = new Map();
        for (let j = r.u16(); j > 0; j--) lanes.set(toHex(r.bytes(36)), r.u32());
        wanted.set(thread, lanes);
      }
      /** What tree `h`, a head, has that was asked for, or null: where its log is sent `from`
       *  (null: none of it), whether the `log` is wanted for itself, and the `lanes` wanted
       *  that it holds to their update, each with where the asker's ends, `had`. */
      const offer = (h) => {
        const id = toHex(treeId(h.author, h.ref)), N = h.count, end = has.get(id);
        if (h.end !== N || end > N) return null;   // not held to its root, or asker ahead
        const whole = has.has(toHex(treeId(h.author, ANY))), wantLog = logs || whole;
        const from = end !== undefined ? (end < N ? end : null) : wantLog ? (tail && !whole ? N - tail : 0) : N;
        const lanes = [];
        for (const [thread, listed] of wanted) {
          const l = h.lanes.get(thread), had = listed.get(id) ?? 0;
          if (l && l.end === l.count && l.count > had) lanes.push({ thread, had });
        }
        const log = wantLog && from !== null;
        return log || lanes.length ? { end, from, log, lanes } : null;
      };
      const parts = [];
      let size = 0, more = false;
      for (const h of await trees(context)) {
        if (more) break;
        // A tree's head shows whether it has anything asked for, before its state is read; and
        // its state as read decides, as a take may have moved it on since.
        if (!offer(h) || !(await readable(peer, h.author, context))) continue;
        const t = await load(h.author, h.ref, context), o = t.root && offer(headOf(t));
        if (!o) continue;
        const N = t.root.count;
        const lanes = [];
        for (const { thread, had } of o.lanes) {
          const lane = t.lanes.get(thread), own = await laneLog(t, thread);
          if (own && (!had || had >= own.start)) lanes.push({ lane, own, from: had || Math.max(own.start, tail ? lane.at.count - tail : 0) });
        }
        if (!lanes.length && !o.log) continue;
        const held = o.from === null ? null : await logOf(t);
        if (held && o.end < held.start) continue;     // nothing the asker could check
        // An asker whose log ends at the root's count holds a signed log to it, so the tree is
        // only named, and the lanes must prove under the root the asker holds.
        const head = o.end === N ? concat([u8(0), treeId(t.author, t.ref)])
          : concat([u8(1), t.root.bytes]);
        let used = head.length + 3, log = null;
        if (held) {
          const from = Math.max(o.from, held.start);
          log = await pieceOf(held, t.peaks, from, N, maxAnswer - size - used);
          if (size && (log.cut || size + used + log.bytes.length > maxAnswer)) { more = true; break; }
          more = log.cut;
          used += log.bytes.length;
        }
        const sent = [];
        for (const { lane, own, from: f } of more ? [] : lanes) {
          const piece = await pieceOf(own, lane.peaks, f, lane.at.count, maxAnswer - size - used);
          const bytes = concat([fromHex(lane.thread), u32(lane.at.index), ...hashes(lane.at.path), u32(lane.at.count), piece.bytes]);
          if ((size || log || sent.length) && (piece.cut || size + used + bytes.length > maxAnswer)) { more = true; break; }
          sent.push(bytes);
          used += bytes.length;
          if ((more = piece.cut)) break;
        }
        if (!sent.length && !log) continue;
        parts.push(concat([head, u8(log ? 1 : 0), log?.bytes ?? EMPTY,
          u16(sent.length), ...sent]));
        size += used;
      }
      return concat([u8(more ? 1 : 0), u16(parts.length), ...parts]);
    }

    async function serveList(peer, r) {
      const every = r.u8() === 1, context = r.bytes(r.u8()), rows = [];
      for (const h of await trees(every ? null : context)) {
        if (!(await readable(peer, h.author, h.context))) continue;
        const t = await load(h.author, h.ref, h.context);
        if (!t.root) continue;
        const row = (thread, log, count) => rows.push([named(h.context), treeId(h.author, h.ref), thread, u32(log.start), u32(log.end), u32(count)]);
        row(ZERO32, await logOf(t), t.root.count);
        for (const l of t.lanes.values()) if (await laneLog(t, l.thread)) row(fromHex(l.thread), l.log, l.at.count);
      }
      return concat([u32(rows.length), ...rows.flat()]);
    }

    async function serveOlder(peer, r) {
      const context = r.bytes(r.u8()), author = r.bytes(32), ref = r.u32(), thread = r.bytes(32), start = r.u32(), n = r.u32();
      if (!(await readable(peer, author, context))) return EMPTY;
      const t = await load(author, ref, context), ofLog = equal(thread, ZERO32), key = toHex(thread);
      const log = t.root && (ofLog ? await logOf(t) : await laneLog(t, key));
      if (!log || log.start >= start || log.end < start) return EMPTY;
      const from = Math.max(log.start, start - n, start - Math.floor(maxAnswer / wireOf(log)));
      return (await pieceOf(log, ofLog ? t.peaks : t.lanes.get(key).peaks, from, start, maxAnswer)).bytes;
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
     *  lane on its own, proven under the root held. A part under an older root than the one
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
          const t = await load(author, ref, context), N = t.root ? t.root.count : -1, E = t.root ? t.end : -1;
          const root = sent ?? t.root;
          if (!root || root.count < N) return;
          const c = await fs.get(`${await tagOf(t)}.c`), closed = c && { count: readU32(c, 0), top: c.subarray(4) };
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
          }
          // The log moves on only from where it ends, and a node that keeps starts it at 0.
          if (E < root.count) {
            const u = updates;
            if (!u || (t.root ? u.from !== E : ctx.keeper && u.from > 0)) return;
            if (t.root && !sameHashes(u.before, t.peaks)) fail("a rewrite: the history does not extend the one held");
            const { end, top, nodes } = await fold(u, root.count, [...t.lanes.values()].map((l) => l.at));
            if (!equal(top, root.top)) fail(t.root ? "a rewrite: the history does not extend the one held" : "updates that do not lead to the signed top");
            const log = t.root ? await logOf(t) : newLog(await logKey(t), UPDATE, u.from, u.before);
            await append(log, u.items, nodes);
            const checked = t.root ? t.checked : u.from;
            Object.assign(t, { root, peaks: end, end: log.end, log, checked });
            if (N < 0) await keepClose(context, root);
            ctx.took += 1 + u.items.length;
          }
          // A lane's posts make the top in its update, which the root held proves; and they
          // extend the lane held.
          for (const s of t.end === t.root.count ? lanes : []) {
            try {
              const held = t.lanes.get(s.thread), log = held && (await laneLog(t, s.thread));
              if (held && s.index < held.at.index) continue;
              const posts = await postsIn(author, s.thread, s.piece.items), q = { ...s.piece, items: posts }, { end: peaks, top, nodes } = await fold(q, s.count);
              if (!(await proves(t.peaks, t.root.count, s.index, concat([fromHex(s.thread), u32(s.count), top]), s.path))) fail("the posts do not build the signed lane");
              if (log && (q.from !== log.end || !sameHashes(q.before, held.peaks))) fail("a rewrite: the lane does not extend the one held");
              if (!log && ctx.keeper && q.from > 0) continue;
              const got = log ?? newLog(await logKey(t, s.thread), POST, q.from, q.before);
              await append(got, posts, nodes);
              t.lanes.set(s.thread, { thread: s.thread, end: got.end, peaks, at: { index: s.index, count: s.count, top, path: s.path }, log: got });
              if (posts.length) ctx.changed.push({ context, author, ref: root.ref, thread: fromHex(s.thread) });
              ctx.took += posts.length;
            } catch (e) { ctx.faults.push({ peer, author, thread: fromHex(s.thread), why: e.message }); }
          }
          await save(t);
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
              held.push(concat([treeId(h.author, h.ref), u32(h.end)]));
              if (what !== "all" || h.checked === h.end) continue;
              for (const th of await behind(h)) asks.set(th, []);
            }
            if (!first && !more && (what !== "all" || !asks.size)) break;
            for (const h of hs) {
              for (const [th, list] of asks) {
                const lane = h.lanes.get(th);
                if (lane) list.push(concat([treeId(h.author, h.ref), u32(lane.end)]));
              }
            }
            if (self) held.push(concat([treeId(self.id, ANY), u32(0)]));    // all of its own history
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
      const t = await load(h.author, h.ref, h.context), log = await logOf(t);
      const last = await latestIn(log, t.checked);
      const late = [...last].filter(([th, count]) => (t.lanes.get(th)?.end ?? 0) < count);
      if (!late.length) {
        await locked(h.p, async () => {
          const now = await load(h.author, h.ref, h.context);
          if (now.end === t.end) await save(Object.assign(now, { checked: t.end }));
        });
      }
      return late.map(([th]) => th);
    }

    /** Fetch from `peer` up to `n` items before those held of `author`'s lane in `thread`, or
     *  with no thread of its log, in each of its trees. Answers how many came. */
    async function older(peer, author, context, thread, n) {
      let got = 0;
      const key = thread && toHex(thread);
      const logIn = async (t) => t.root && (key ? await laneLog(t, key) : await logOf(t));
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
          const t = await load(author, h.ref, context), log = await logIn(t), nodes = [];
          if (log?.start !== start) return 0;
          if (!items.length || p.from + items.length !== log.start || p.before.length !== blocks(p.from).length ||
            !sameHashes(await add(p.before, p.from, items, [], nodes), log.before)) fail("older items that do not lead to those held");
          const kept = await nodesAt(log, spans(log.start), spans(log.end) - spans(log.start));
          const held = await itemsOf(log, log.start, log.end);
          // Written whole from the new start: first that the updates it adds are unchecked, then
          // the nodes, so a crash before the items leaves nodes that serve the log as it is.
          if (!key && t.checked > p.from) await save(Object.assign(t, { checked: p.from }));
          const all = concat([...nodes, kept]);
          if (all.length) await fs.put(log.key + ".h", concat([u32(p.from), all]));
          await fs.put(log.key, concat([u32(p.from), ...p.before, ...items, ...held]));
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
        const key = thread && t && toHex(thread), lane = key && !seen.has(key) && (await laneLog(t, key));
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
      if (t.root && t.end !== t.root.count) fail("sync first: this node does not have the end of its own log");
      const closes = t.root ? t.root.bytes.subarray(72, ROOT) : await closing(me, context);
      if (!t.root) t.log = newLog(await logKey(t), UPDATE);
      const writes = new Map(), n = t.end, updates = [], written = [];
      for (const post of made) writes.set(threadIn(post), [...(writes.get(threadIn(post)) ?? []), post]);
      // A lane is behind where the log has a later update of its thread than the lane's own,
      // by another device of the author's: only those after it are read, none for a new thread,
      // and they must be held.
      const after = [...writes].filter(([, [p]]) => !equal(p.subarray(0, 32), idIn(p)))
        .map(([thread]) => (t.lanes.get(thread)?.at.index ?? -1) + 1);
      const own = await logOf(t), from = Math.min(n, ...after);
      if (from < own.start) fail("page back first: this node does not hold its log that far");
      const last = await latestIn(own, from);
      for (const [thread, added] of writes) {
        const lane = t.lanes.get(thread), log = lane ? await laneLog(t, thread) : newLog(await logKey(t, thread), POST);
        if ((last.get(thread) ?? 0) > (lane?.end ?? 0) || (lane && (!log || lane.end !== lane.at.count))) fail("sync the thread first: this node does not have the end of its lane");
        const nodes = [], peaks = await add(lane?.peaks ?? [], log.end, added, [], nodes);
        await append(log, added, nodes);
        const count = log.end, top = await topOf(peaks);
        written.push({ thread, end: count, peaks, log, at: { index: n + updates.length, count, top, path: [] } });
        updates.push(concat([fromHex(thread), u32(count), top]));
      }
      const nodes = [];
      t.peaks = await add(t.peaks, n, updates, [...t.lanes.values(), ...written].map((l) => l.at), nodes);
      await append(t.log, updates, nodes);
      t.end = n + updates.length;
      if (t.checked === n) t.checked = t.end;          // each update is of a lane just written
      for (const w of written) t.lanes.set(w.thread, w);
      const body = concat([me.id, u32(me.ref), u32(t.end), await topOf(t.peaks), closes]);
      t.root = readRoot(concat([body, await host.call("identity/sign-hybrid", [DOMAIN_ROOT, named(context), body])]));
      if (n === 0) await keepClose(context, t.root);
      await save(t);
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
        const lanes = keys && keys.filter((k) => h.lanes.has(k));
        if (lanes?.length === 0) continue;
        const t = await load(author, h.ref, context);
        for (const th of lanes ?? [...t.lanes.keys()]) {
          const log = await laneLog(t, th);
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
        const t = await load(h.author, h.ref, context);
        const own = t.root && t.checked < t.end && (await logOf(t));
        const last = own ? await latestIn(own, t.checked) : new Map();
        for (const l of t.lanes.values()) {
          const log = await laneLog(t, l.thread);
          if (log) out.push({ author: h.author, ref: h.ref, thread: fromHex(l.thread), start: log.start, end: l.end, count: l.at.count, latest: Math.max(l.at.count, last.get(l.thread) ?? 0) });
        }
      }
      return out;
    }

    /** The threads the logs and lanes held under `context` show, each tree's newest first:
     *  { author, ref, thread, count, held }, `held` how far the lane held goes, 0 for none. */
    async function threads(context = EMPTY) {
      const out = [];
      for (const h of await trees(context)) {
        const t = await load(h.author, h.ref, context), seen = new Map();
        if (!t.root) continue;
        for (const l of t.lanes.values()) seen.set(l.thread, { count: l.at.count, at: l.at.index });
        const log = await logOf(t);
        (await itemsOf(log, log.start, log.end)).forEach((u, i) => seen.set(threadIn(u), { count: readU32(u, 32), at: log.start + i }));
        for (const [th, s] of [...seen].sort((a, b) => b[1].at - a[1].at)) out.push({ author: h.author, ref: h.ref, thread: fromHex(th), count: s.count, held: t.lanes.get(th)?.end ?? 0 });
      }
      return out;
    }

    /** The logs held under `context`: { author, ref, start, end }, so that a log held from past
     *  its first update shows. */
    async function logs(context = EMPTY) {
      const out = [];
      for (const h of await trees(context)) {
        const t = await load(h.author, h.ref, context);
        if (t.root) out.push({ author: h.author, ref: h.ref, start: (await logOf(t)).start, end: t.end });
      }
      return out;
    }

    const authors = async (context = EMPTY) => [...new Map((await trees(context)).map((h) => [toHex(h.author), h.author])).values()];

    return { onFrame, sync, older, list, push, publish, create, posts, lanes, threads, logs, authors,
      names };
  }

  return { open, DOMAIN_ROOT };
})();
