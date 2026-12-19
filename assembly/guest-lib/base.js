// Guest source for a guest that keeps data: integers as bytes, a reader, the app's fs,
// SHA-256, messages of an app's peers, and the answer to a view's call. Listed after
// browser/bytes.js (`toHex`, `fromHex`, `concat`, `EMPTY`, `toJson`, `fromJson`) and net.js
// (`netSend`), which come after seedkernel's op-frame prelude (`readOp`, `utf8Encode`,
// `utf8Decode`). Persona, circles and forum use it, and so do threadstore's and blobstore's
// drivers.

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
/** How a part of an app named `name` sends a peer its frames: as `{ [name]: frame }`. */
const sendAs = (protocol, name) => (peer, frame, reply) =>
  netSend(peer, protocol, toJson({ [name]: frame }), reply);

/** Answer a view's call, a request object, with `run(request)`: `{ ok: true, ...result }`,
 *  or `{ ok: false, error }` when it throws. */
async function answerView(request, run) {
  try { return { ok: true, ...(await run(request)) }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
