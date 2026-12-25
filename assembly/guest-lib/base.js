// Guest source in front of every app's guest: integers as bytes, a reader, the app's fs,
// SHA-256, a node key's signature, messages of an app's peers, and the answer to a view's call.
// The builder puts it after seedkernel's op-frame (`readOp`, `utf8Encode`, `utf8Decode`),
// browser/bytes.js (`toHex`, `fromHex`, `concat`, `EMPTY`, `toJson`, `fromJson`) and net.js
// (`netSend`). Threadstore's and blobstore's drivers stand on it too.

const ZERO32 = new Uint8Array(32);

const u8 = (v) => Uint8Array.of(v & 255);
const u16 = (v) => {
  if (v >>> 16) throw new Error("a count past 65,535");     // never wraps into another message
  return Uint8Array.of(v >>> 8, v & 255);
};
const u32 = (v) => Uint8Array.of((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
const readU32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
function equal(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Reads bytes in order. Past the end it throws: a malformed message gets nothing. */
class Reader {
  constructor(b) { this.b = b; this.o = 0; }
  bytes(n) {
    if (this.o + n > this.b.length) throw new Error("a message ends early");
    return this.b.subarray(this.o, (this.o += n));
  }
  u8() { return this.bytes(1)[0]; }
  u16() { const b = this.bytes(2); return (b[0] << 8) | b[1]; }
  u32() { return readU32(this.bytes(4), 0); }
  rest() { return this.bytes(this.b.length - this.o); }
}

const sha256 = (parts) => host.call("crypto/sha256", parts);

/** A queue: what it is given runs one at a time, each after the one before. A call that runs out
 *  of time is cut off wherever it is (seedkernel §12.3) and never ends what it began, so after as
 *  long as a call may take nobody waits for that any more. */
function oneByOne() {
  let last = Promise.resolve(), began = Infinity;       // when what runs now did, if any
  return (fn) => {
    if (Date.now() - began > (HOST.deadlineMs ?? Infinity)) {
      last = Promise.resolve();
      began = Infinity;
    }
    const run = last.then(() => {
      began = Date.now();
      return fn();
    });
    last = run.catch(() => {}).then(() => { began = Infinity; });
    return run;
  };
}
/** What `fn` gives, worked out once: all who ask meanwhile wait for that, and if it fails, the
 *  next to ask tries again. */
function once(fn) {
  const inTurn = oneByOne();
  let got = null;
  return async () => (got ??= await inTurn(async () => got ?? { it: await fn() })).it;
}

/** Whether `h` is 32 bytes in hex: a key, or an id. */
const isId = (h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h);

/** The length of a node key's Ed25519 half, which comes first and is its peer key. */
const ED = 32;
/** Whether `sig` is of the node key `key`, both halves, over `parts` end to end. */
async function signedBy(key, sig, parts) {
  const ok = await host.call("identity/verify-hybrid", [key.subarray(0, ED), key.subarray(ED),
    sig.subarray(0, 64), sig.subarray(64), ...parts]);
  return ok[0] === 1;
}

/** The app's own fs scope (seedkernel §12.2). */
const fs = {
  async get(key) {
    const got = await host.call("fs/get", utf8Encode(key));
    return got[0] === 1 ? got.subarray(1) : null;
  },
  /** `length` bytes of `key` from `offset`, fewer where it ends first, or null for none. */
  async read(key, offset, length) {
    const got = await host.call("fs/read", [u32(offset), u32(length), utf8Encode(key)]);
    return got[0] === 1 ? got.subarray(1) : null;
  },
  /** How many bytes `key` holds, or -1 for none. */
  async size(key) { return readU32(await host.call("fs/size", utf8Encode(key)), 0) | 0; },
  put(key, value) { const k = utf8Encode(key); return host.call("fs/put", [u32(k.length), k, value]); },
  append(key, value) { const k = utf8Encode(key); return host.call("fs/append", [u32(k.length), k, value]); },
  delete(key) { return host.call("fs/delete", utf8Encode(key)); },
  async list(prefix) {
    const r = new Reader(await host.call("fs/list", utf8Encode(prefix))), out = [];
    for (let n = r.u32(); n > 0; n--) out.push(utf8Decode(r.bytes(r.u32())));
    return out;
  },
};

/** What an app's peers send each other is a message (`toJson`), read here; null for a frame
 *  that is none. An app whose parts share its protocol names each part by a key, such as
 *  `{ threadstore: frame }`, so they agree on nothing but their names. */
function peerJson(frame) {
  try { return fromJson(frame); } catch { return null; }
}
/** The peers that let a request go unanswered, by key in hex, and when: asleep, most likely. One is
 *  not asked again for QUIET ms, as long as a dead link lasts, or until it is heard from
 *  (context.js): waiting for it once takes most of the time a call has. */
const silent = new Map(), QUIET = 30000;
/** How a part of an app named `name` sends a peer its frames: as `{ [name]: frame }`. */
const sendAs = (protocol, name) => async (peer, frame, reply) => {
  const to = toHex(peer), at = Date.now();
  if (reply && at - (silent.get(to) ?? 0) < QUIET) return u8(0);
  const got = await netSend(peer, protocol, toJson({ [name]: frame }), reply);
  // One not linked now is told of at once, and may be again soon.
  if (reply && !got[0] && Date.now() - at > 1000) silent.set(to, Date.now());
  return got;
};
/** Do `fn` with each of `peers`: with the first alone, as the others mostly have the same, and
 *  then with the rest side by side. So it takes as long as two of them and not as all, which with
 *  a few in a room is more than a call has. */
async function eachPeer(peers, fn) {
  for (let i = 0, n = 1; i < peers.length; i += n, n = 32) {
    await Promise.all(peers.slice(i, i + n).map(fn));
  }
}

/** Answer a view's call, a request object, with `run(request)`: `{ ok: true, ...result }`,
 *  or `{ ok: false, error }` when it throws. */
async function answerView(request, run) {
  try { return { ok: true, ...(await run(request)) }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
