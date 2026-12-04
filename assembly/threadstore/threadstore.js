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
//           [n u16] n × [tree][end u32][log u8]                  trees held, to where their logs go
//           [k u16] k × [thread 32][j u16] j × [tree][end u32]   threads wanted, their lanes held
//           → [more u8][t u16] t × one tree's part: ([root][has log u8][piece of updates]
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
//   t.<author>.<ref>.<context, or _>      [format u8][root][end u32][peaks at end][n u32] n × lane:
//                                         [thread 32][end u32][peaks at end][index u32][count u32]
//                                         [top 32][path]
//   d.<tag>.log, d.<tag>.l.<thread>       a log: [start u32][peaks before][items]
//   d.<tag>.log.h, d.<tag>.l.<thread>.h   its nodes, once it has any: [start u32][nodes]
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

  // ---- logs and pieces: { start, before: the peaks before it, items } ----------------------------
  // A log held also keeps its NODES: the top of each full subtree of SPAN items or more that
  // an item it holds completes, in the order the items complete them, smallest first. They
  // are the subtrees of the tree whose leaves are runs of SPAN items, so the first i items
  // complete `spans(i)` of them. A log read has them as `nodes` once read, and one added to
  // has those it gained as `added` until it is written.

  const SPAN = 16;
  const spans = (i) => 2 * Math.floor(i / SPAN) - blocks(Math.floor(i / SPAN)).length;
  const newLog = (start = 0, before = [], items = [], nodes = []) =>
    ({ start, before, items, nodes });
  const endOf = (log) => log.start + log.items.length;
  const extend = (log, items, nodes) =>
    ({ ...log, items: log.items.concat(items), added: (log.added ?? []).concat(nodes) });

  /** The top of the `size` items of `log` from `lo`, given `peaks`, those at its end: a peak
   *  before its start or at its end, a node, or hashed from fewer than SPAN items. */
  async function nodeOf(log, peaks, lo, size) {
    const k = blocks(log.start).findIndex(([l, s]) => l === lo && s === size);
    if (k >= 0) return log.before[k];
    const e = blocks(endOf(log)).findIndex(([l, s]) => l === lo && s === size);
    if (e >= 0) return peaks[e];
    if (size >= SPAN) {
      const at = spans(lo + size - 1) + Math.log2(size / SPAN) - spans(log.start);
      return (await withNodes(log)).nodes[at];
    }
    if (size === 1) return await leafHash(log.items[lo - log.start]);
    const half = size / 2;
    return await nodeHash(await nodeOf(log, peaks, lo, half), await nodeOf(log, peaks, lo + half, half));
  }

  /** An update or a post as it goes in a piece: a post without its thread. */
  const wire = (item) => (item.length === UPDATE ? item : item.subarray(32));

  /** The piece of `log`, whose peaks at its end are `peaks`, from item `from` standing for its
   *  first `to`: as many items as fit in `room`, and at least one. */
  async function pieceOf(log, peaks, from, to, room) {
    const parts = [];
    let m = from;
    for (; m < to && (m === from || (m - from + 1) * wire(log.items[0]).length <= room); m++) parts.push(wire(log.items[m - log.start]));
    const peaksAt = async (i) => {
      const out = [];
      for (const [lo, size] of blocks(i)) out.push(await nodeOf(log, peaks, lo, size));
      return out;
    };
    const after = [];
    if (m < to) {
      await grow(await peaksAt(m), m, to, async (lo, size) => {
        after.push(await nodeOf(log, peaks, lo, size));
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

  /** Write `log` to `key`, and its nodes, once it has any, to `key`.h as [start u32][nodes]:
   *  what is new appended, when the files hold just what is noted. New nodes are written after
   *  new items, and a log written whole is written after its nodes, so that a crash between
   *  leaves more items than noted, and the log is written whole again. */
  async function saveLog(key, log) {
    const was = log.saved, added = log.added ?? [];
    if (was && was.key === key && was.start === log.start && was.n <= log.items.length) {
      if (was.n < log.items.length) await fs.append(key, concat(log.items.slice(was.n)));
      const had = spans(log.start + was.n) > spans(log.start);
      if (added.length && had) await fs.append(key + ".h", concat(added));
      else if (added.length) await fs.put(key + ".h", concat([u32(log.start), ...added]));
      log.nodes &&= log.nodes.concat(added);
    } else {
      if (log.nodes) log.nodes = log.nodes.concat(added);
      else await makeNodes(log);
      if (log.nodes.length) await fs.put(key + ".h", concat([u32(log.start), ...log.nodes]));
      await fs.put(key, concat([u32(log.start), ...log.before, ...log.items]));
    }
    Object.assign(log, { saved: { key, start: log.start, n: log.items.length }, added: [] });
  }

  /** Make `log`'s nodes from its items. Answers its peaks at its end. */
  async function makeNodes(log) {
    log.nodes = [];
    return await add(log.before, log.start, log.items, [], log.nodes);
  }

  /** The log at `key` up to item `end`, or null, its nodes not read. A file may hold more,
   *  appended before a crash kept the state from covering it: a log only grows, so the rest is
   *  the same. */
  async function loadLog(key, end, size) {
    const value = await fs.get(key);
    if (!value) return null;
    const r = new Reader(value), start = r.u32(), before = readPeaks(r, start), n = end - start;
    if (n < 0 || value.length < r.o + n * size) return null;
    const log = newLog(start, before, Array.from({ length: n }, () => r.bytes(size).slice()), null);
    log.key = key;
    if (r.o === value.length) log.saved = { key, start, n };
    return log;
  }

  /** `log`, read from its file and not added to, with its nodes: those kept, or made where
   *  none are kept from its start, as by 0.2.0 or where a crash came between writing the two
   *  whole. */
  async function withNodes(log) {
    if (log.nodes) return log;
    const n = spans(endOf(log)) - spans(log.start);
    const value = n ? await fs.get(log.key + ".h") : null;
    if (!n || (value && readU32(value, 0) === log.start && value.length >= 4 + 32 * n)) {
      log.nodes = Array.from({ length: n }, (_, i) => value.slice(4 + 32 * i, 36 + 32 * i));
    } else await makeNodes(log);
    return log;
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
    // A tree: { p, author, ref, context, root, end, peaks, log, lanes: thread (hex) -> { thread,
    // end, peaks, at: { index, count, top, path }, log } }: `end` is how far a log goes, `peaks`
    // its peaks there, `at` the update a lane is held as of; a `log` is read when needed.

    async function load(author, ref, context) {
      await ready();
      return await read(author, ref, context);
    }

    /** A tree's state, of this format or 0.2.0's. That had none: a state began with its root,
     *  whose first 32 bytes are the author its key names, and kept no lane's peaks nor any
     *  log's nodes, which the log makes, to be written whole. A lane whose file is gone is left
     *  out, as not held. */
    async function read(author, ref, context) {
      const p = prefix(author, ref, context), value = await fs.get("t." + p);
      const t = { p, d: null, author, ref, context, root: null, end: 0, peaks: [], log: null, lanes: new Map() };
      if (!value) return t;
      t.old = equal(value.subarray(0, 32), author);
      if (!t.old && value[0] !== FORMAT) fail("a state of a later format");
      const r = new Reader(t.old ? value : value.subarray(1));
      Object.assign(t, { root: readRoot(r.bytes(SIGNED).slice()), end: r.u32() });
      t.peaks = readPeaks(r, t.end);
      for (let n = r.u32(); n > 0; n--) {
        const thread = toHex(r.bytes(32)), end = r.u32(), peaks = t.old ? null : readPeaks(r, end);
        const at = { index: r.u32(), count: r.u32(), top: r.bytes(32).slice(), path: readHashes(r) };
        t.lanes.set(thread, { thread, end, peaks, at, log: null });
      }
      if (t.old) (await logOf(t)).saved = null;
      for (const lane of t.old ? [...t.lanes.values()] : []) {
        const log = await laneLog(t, lane.thread);
        if (log) lane.peaks = await makeNodes(Object.assign(log, { saved: null }));
        else t.lanes.delete(lane.thread);
      }
      return t;
    }

    let upgraded = null;
    /** Before any state is loaded, each of an earlier format is written in this one: a start
     *  reads each state, as a READ does. Each is written whole, so an upgrade cut short is taken
     *  up again at the next start. */
    const ready = () => (upgraded ??= (async () => {
      for (const h of await trees(null)) {
        const t = await read(h.author, h.ref, h.context);
        if (t.old) await save(t);
      }
    })());

    /** Write a tree: its lanes and log read, then the state that covers them. */
    async function save(t) {
      const d = await tagOf(t);
      for (const l of t.lanes.values()) if (l.log) await saveLog(`${d}.l.${l.thread}`, l.log);
      if (t.log) await saveLog(`${d}.log`, t.log);
      await fs.put("t." + t.p, concat([u8(FORMAT), t.root.bytes, u32(t.end), ...t.peaks, u32(t.lanes.size),
        ...[...t.lanes.values()].flatMap((l) => [fromHex(l.thread), u32(l.end), ...l.peaks, u32(l.at.index), u32(l.at.count), l.at.top, ...hashes(l.at.path)])]));
    }

    const tagOf = async (t) => (t.d ??= await dataOf(t.author, t.ref, t.context));

    /** A tree's log. The state is written after it, so a tree held has one. */
    async function logOf(t) {
      t.log ??= (await loadLog(`${await tagOf(t)}.log`, t.end, UPDATE)) ?? fail("a tree whose log is gone");
      return t.log;
    }

    async function laneLog(t, thread) {
      const lane = t.lanes.get(thread);
      if (lane && !lane.log) lane.log = await loadLog(`${await tagOf(t)}.l.${thread}`, lane.end, POST);
      return lane?.log ?? null;
    }

    /** The trees held in `context`, or with null in any: { author, ref, context }. */
    async function trees(context) {
      const out = [];
      for (const name of await fs.list("t.")) {
        const m = /^t\.([0-9a-f]{64})\.([0-9a-f]{8})\.([0-9a-f]+|_)$/.exec(name);
        if (m && (!context || m[3] === (context.length ? toHex(context) : "_"))) out.push({ author: fromHex(m[1]), ref: parseInt(m[2], 16), context: m[3] === "_" ? EMPTY : fromHex(m[3]) });
      }
      return out;
    }

    /** Each thread's count in the last update of it in a tree's log. */
    const latestIn = (log) => new Map(log.items.map((u) => [threadIn(u), readU32(u, 32)]));
    async function readable(peer, author, context) {
      try { return !!(await mayRead(peer, author, context)); } catch { return false; }
    }

    // ---- serving ----

    async function serveRead(peer, r) {
      const context = r.bytes(r.u8()), tail = r.u32(), logs = r.u8() === 1, has = new Map(), wanted = new Map();
      for (let n = r.u16(); n > 0; n--) has.set(toHex(r.bytes(36)), { end: r.u32(), log: r.u8() === 1 });
      for (let n = r.u16(); n > 0; n--) {
        const thread = toHex(r.bytes(32)), lanes = new Map();
        for (let j = r.u16(); j > 0; j--) lanes.set(toHex(r.bytes(36)), r.u32());
        wanted.set(thread, lanes);
      }
      const parts = [];
      let size = 0, more = false;
      for (const h of await trees(context)) {
        if (more) break;
        if (!(await readable(peer, h.author, context))) continue;
        const t = await load(h.author, h.ref, context), id = toHex(treeId(h.author, h.ref)), N = t.root?.count;
        if (!t.root || t.end !== N) continue;
        const end = has.get(id)?.end, whole = !!has.get(toHex(treeId(h.author, ANY)))?.log;
        const wantLog = logs || whole || !!has.get(id)?.log;
        if (end > N) continue;           // the asker is ahead and would take nothing
        const from = end !== undefined ? (end < N ? end : null) : wantLog ? (tail && !whole ? N - tail : 0) : N;
        const lanes = [];
        for (const [thread, listed] of wanted) {
          const lane = t.lanes.get(thread), had = listed.get(id) ?? 0;
          if (!lane || lane.end !== lane.at.count || lane.at.count <= had) continue;
          const own = await laneLog(t, thread);
          if (own && (!had || had >= own.start)) lanes.push({ lane, own, from: had || Math.max(own.start, tail ? lane.at.count - tail : 0) });
        }
        if (!lanes.length && !(wantLog && from !== null)) continue;
        const held = from === null ? null : await logOf(t);
        if (held && end < held.start) continue;     // nothing the asker could check
        let used = SIGNED + 3, log = null;
        if (held) {
          log = await pieceOf(held, t.peaks, Math.max(from, held.start), N, maxAnswer - size - used);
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
        parts.push(concat([t.root.bytes, u8(log ? 1 : 0), log?.bytes ?? EMPTY, u16(sent.length), ...sent]));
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
        const row = (thread, log, count) => rows.push([named(h.context), treeId(h.author, h.ref), thread, u32(log.start), u32(endOf(log)), u32(count)]);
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
      if (!log || log.start >= start || endOf(log) < start) return EMPTY;
      const from = Math.max(log.start, start - n, start - Math.floor(maxAnswer / wire(log.items[0]).length));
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

    /** Take one tree's part of an answer from `r`: its root; the log held moved on from where it
     *  ends; then each lane on its own, proven under the root held. A part under an older root
     *  than the one held brings nothing. */
    async function take(r, ctx) {
      const root = readRoot(r.bytes(SIGNED).slice()), updates = r.u8() ? readPiece(r, readUpdate) : null, lanes = [];
      for (let n = r.u16(); n > 0; n--) lanes.push({ thread: toHex(r.bytes(32)), index: r.u32(), path: readHashes(r), count: r.u32(), piece: readPiece(r, readRow) });
      const { context, peer } = ctx, author = root.author.slice();
      if (!(await accepts(author, context))) return;
      try {
        await locked(prefix(author, root.ref, context), async () => {
          const t = await load(author, root.ref, context), N = t.root ? t.root.count : -1, E = t.root ? t.end : -1;
          if (root.count < N) return;
          const c = await fs.get(`${await tagOf(t)}.c`), closed = c && { count: readU32(c, 0), top: c.subarray(4) };
          if (closed && (root.count > closed.count || (root.count === closed.count && !equal(root.top, closed.top)))) fail("a root past where a later key closed its tree");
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
            const log = t.root ? extend(await logOf(t), u.items, nodes) : newLog(u.from, u.before, u.items, nodes);
            Object.assign(t, { root, peaks: end, end: endOf(log), log });
            if (root.closes.count && N < 0) await fs.put(`${await dataOf(author, root.closes.ref, context)}.c`, concat([u32(root.closes.count), root.closes.top]));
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
              if (log && (q.from !== endOf(log) || !sameHashes(q.before, held.peaks))) fail("a rewrite: the lane does not extend the one held");
              if (!log && ctx.keeper && q.from > 0) continue;
              const got = log ? extend(log, posts, nodes) : newLog(q.from, q.before, posts, nodes);
              t.lanes.set(s.thread, { thread: s.thread, end: endOf(got), peaks, at: { index: s.index, count: s.count, top, path: s.path }, log: got });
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
            const held = [], loaded = [], asks = new Map(Array.isArray(what) ? what.map((th) => [toHex(th), []]) : []);
            for (const h of await trees(context)) {
              const t = await load(h.author, h.ref, context);
              if (!t.root) continue;
              loaded.push(t);
              held.push(concat([treeId(t.author, t.ref), u32(t.end), u8(self && equal(t.author, self.id) ? 1 : 0)]));
              if (what === "all") for (const [th, count] of latestIn(await logOf(t))) if ((t.lanes.get(th)?.end ?? 0) < count) asks.set(th, []);
            }
            if (!first && !more && (what !== "all" || !asks.size)) break;
            for (const t of loaded) for (const [th, list] of asks) if (t.lanes.has(th)) list.push(concat([treeId(t.author, t.ref), u32(t.lanes.get(th).end)]));
            if (self) held.push(concat([treeId(self.id, ANY), u32(0), u8(1)]));          // this node's own history, all of it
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

    /** Fetch from `peer` up to `n` items before those held of `author`'s lane in `thread`, or
     *  with no thread of its log, in each of its trees. Answers how many came. */
    async function older(peer, author, context, thread, n) {
      let got = 0;
      for (const h of await trees(context)) {
        if (!equal(h.author, author)) continue;
        got += await locked(prefix(author, h.ref, context), async () => {
          const t = await load(author, h.ref, context), key = thread && toHex(thread), log = t.root && (key ? await laneLog(t, key) : await logOf(t));
          if (!log?.start || !(await accepts(author, context))) return 0;
          const reply = await request(peer, OLDER, [named(context), treeId(author, h.ref), thread ?? ZERO32, u32(log.start), u32(n)]);
          if (!reply.length) return 0;
          const p = readPiece(new Reader(reply), key ? readRow : readUpdate), items = key ? await postsIn(author, key, p.items) : p.items;
          const nodes = [];
          if (!items.length || p.from + items.length !== log.start || p.before.length !== blocks(p.from).length ||
            !sameHashes(await add(p.before, p.from, items, [], nodes), log.before)) fail("older items that do not lead to those held");
          const kept = (await withNodes(log)).nodes;
          const longer = newLog(p.from, p.before, items.concat(log.items), nodes.concat(kept));
          if (key) t.lanes.get(key).log = longer;
          else t.log = longer;
          await save(t);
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
      const made = [];
      let last = 0, previous = null;
      for (const item of items) {
        const body = item.body ?? EMPTY, thread = item.thread === "previous" ? previous : item.thread;
        const before = thread && t ? await laneLog(t, toHex(thread)) : null;
        last = Math.max(now(), last + 1, before?.items.length ? timeOf(before.items[before.items.length - 1]) + 1 : 0);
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
      if (!t.root) t.log = newLog();
      const writes = new Map(), last = latestIn(await logOf(t)), n = t.end, updates = [], written = [];
      for (const post of made) writes.set(threadIn(post), [...(writes.get(threadIn(post)) ?? []), post]);
      for (const [thread, added] of writes) {
        const lane = t.lanes.get(thread), log = lane ? await laneLog(t, thread) : newLog();
        if ((last.get(thread) ?? 0) > (lane?.end ?? 0) || (lane && (!log || lane.end !== lane.at.count))) fail("sync the thread first: this node does not have the end of its lane");
        const nodes = [], peaks = await add(lane?.peaks ?? [], endOf(log), added, [], nodes);
        const grown = extend(log, added, nodes), count = endOf(grown), top = await topOf(peaks);
        written.push({ thread, end: count, peaks, log: grown, at: { index: n + updates.length, count, top, path: [] } });
        updates.push(concat([fromHex(thread), u32(count), top]));
      }
      const nodes = [];
      t.peaks = await add(t.peaks, n, updates, [...t.lanes.values(), ...written].map((l) => l.at), nodes);
      Object.assign(t, { log: extend(t.log, updates, nodes), end: n + updates.length });
      for (const w of written) t.lanes.set(w.thread, w);
      const body = concat([me.id, u32(me.ref), u32(t.end), await topOf(t.peaks), closes]);
      t.root = readRoot(concat([body, await host.call("identity/sign-hybrid", [DOMAIN_ROOT, named(context), body])]));
      if (t.root.closes.count && n === 0) await fs.put(`${await dataOf(me.id, t.root.closes.ref, context)}.c`, closes.subarray(4));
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

    /** `author`'s posts held under `context`, in `thread` or in all, in each of its trees, oldest
     *  first; `index` is a post's number in its lane. */
    async function posts(author, context = EMPTY, thread = null) {
      const held = [];
      for (const h of await trees(context)) {
        if (!equal(h.author, author)) continue;
        const t = await load(author, h.ref, context);
        for (const th of thread ? [toHex(thread)] : [...t.lanes.keys()]) {
          const log = await laneLog(t, th);
          if (log) log.items.forEach((p, i) => held.push({ p, ref: h.ref, index: log.start + i }));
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
        const t = await load(h.author, h.ref, context), last = t.root ? latestIn(await logOf(t)) : new Map();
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
        log.items.forEach((u, i) => seen.set(threadIn(u), { count: readU32(u, 32), at: log.start + i }));
        for (const [th, s] of [...seen].sort((a, b) => b[1].at - a[1].at)) out.push({ author: h.author, ref: h.ref, thread: fromHex(th), count: s.count, held: t.lanes.get(th)?.end ?? 0 });
      }
      return out;
    }

    const authors = async (context = EMPTY) => [...new Map((await trees(context)).map((h) => [toHex(h.author), h.author])).values()];

    return { onFrame, sync, older, list, push, publish, create, posts, lanes, threads, authors, names };
  }

  return { open, DOMAIN_ROOT };
})();
