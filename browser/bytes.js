// Bytes, joined, as hex and in JSON: one copy for the page, Node, every guest and every view.
// The page and Node import it. A guest and a view are plain scripts, so the builder
// (scripts/app-source.mjs) puts it in front of each without its `export`s.

export const EMPTY = new Uint8Array(0);

/** Byte arrays (or plain arrays of bytes) end to end, in a new buffer. */
export function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const HEX = "0123456789abcdef";
/** Bytes to lowercase hex and back. */
export function toHex(bytes) {
  let s = "";
  for (const b of bytes) s += HEX[b >>> 4] + HEX[b & 15];
  return s;
}
export function fromHex(hex) {
  const out = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Text as UTF-8 and back. A guest's realm has no TextEncoder, but seedkernel's op-frame. */
const toUtf8 = (s) => (typeof TextEncoder === "undefined" ? utf8Encode(s) : new TextEncoder().encode(s));
const fromUtf8 = (b) => (typeof TextDecoder === "undefined" ? utf8Decode(b) : new TextDecoder().decode(b));

/** JSON to and from bytes, where a value may be bytes: what a view and its guest, the apps on
 *  a node, and an app's peers send each other. A Uint8Array goes as `{ $bytes: [offset,
 *  length] }` into a tail after one 0 byte, which JSON text never holds; with none, it is
 *  plain JSON. */
export function toJson(v) {
  const tail = [];
  let n = 0;
  const json = JSON.stringify(v, (k, x) => (x instanceof Uint8Array
    ? (tail.push(x), { $bytes: [(n += x.length) - x.length, x.length] }) : x));
  return tail.length ? concat([toUtf8(json), [0], ...tail]) : toUtf8(json);
}
export function fromJson(b) {
  const z = b.indexOf(0), tail = b.subarray(z + 1);
  return JSON.parse(fromUtf8(z < 0 ? b : b.subarray(0, z)), (k, x) =>
    (x && Array.isArray(x.$bytes) ? tail.subarray(x.$bytes[0], x.$bytes[0] + x.$bytes[1]) : x));
}
