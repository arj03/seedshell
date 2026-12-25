// blobs: bytes named by their hash, kept for a context, served only to those who may read it,
// and fetched from peers. A blob is kept for good while some context pins it, and else in a
// cache of those kept last, at most `cacheBytes`, the oldest going first. Whatever names a blob
// by its hash, such as a signed post, is what makes it worth fetching: a blob is kept only when
// its bytes hash to the hash asked for.
//
//   const blobs = Blobs.open({ send(peer, frame, reply), mayRead(peer, context), cacheBytes });
//   blobs.keep(context, hash, bytes, pinned)   keep it for `context`, if the bytes are its
//   blobs.get(context, hash)                   the bytes, when held for `context`, or null
//   blobs.pin(context, hash, pinned)           hold it for good, or let it go to the cache
//   blobs.pinned(context, hash)                whether `context` holds it for good
//   blobs.list(context)                        the hashes, in hex, of all held for `context`
//   blobs.drop(context, hash)                  `context` holds it no longer
//   blobs.fetch(peers, context, hashes, { pinned })   those held, and the rest from peers
//   blobs.ask(peer, context, hashes)           what one peer serves, checked and not kept
//   blobs.onFrame(peer, frame)                 a peer's request: the reply
//
// `send` is the app's: how a frame reaches a peer, and how the app tells its frames apart
// from whatever else it speaks. One request:
//   BLOBS  [context length u8][context][n u16] n × [hash 32] → n × [length u32][bytes]
// A blob not held for the context, or that the peer may not read, is answered as empty.
//
//   x.<hash>               the bytes
//   xc.<hash>.<context>    held for this context: [pinned u8]
//   xu.<hash>              [kept u32, seconds][size u32]: pinned nowhere, so in the cache

const Blobs = (() => {
  "use strict";

  const MAX_ANSWER = 1 << 20, MAX_ASK = 1024;

  function open({ send, mayRead = () => true, cacheBytes = 20 * 1024 * 1024, now = () => Date.now() }) {
    const data = (hash) => "x." + toHex(hash);
    const nameOf = (context) => (context.length ? toHex(context) : "_");
    const mark = (hash, context) => `xc.${toHex(hash)}.${nameOf(context)}`;

    /** The cache: hash (hex) -> { at, size }. */
    const cached = once(async () => {
      const entries = new Map();
      for (const k of await fs.list("xu.")) {
        const v = await fs.get(k);
        if (v?.length === 8) entries.set(k.slice(3), { at: readU32(v, 0), size: readU32(v, 4) });
      }
      return entries;
    });
    async function uncache(h) {
      if ((await cached()).delete(h)) await fs.delete("xu." + h);
    }

    /** Drop a blob, and every context's hold on it. */
    async function forget(hash) {
      for (const k of await fs.list(`xc.${toHex(hash)}.`)) await fs.delete(k);
      await fs.delete(data(hash));
      await uncache(toHex(hash));
    }

    /** Take a blob out of the cache when some context pins it, else put it in as kept now,
     *  and drop the oldest while the cache holds more than `cacheBytes`. */
    async function settle(hash) {
      const h = toHex(hash), marks = await fs.list(`xc.${h}.`);
      let pinned = false;
      for (const k of marks) pinned ||= (await fs.get(k))?.[0] === 1;
      await uncache(h);
      if (pinned || !marks.length) return;
      const c = await cached(), size = (await fs.get(data(hash)))?.length ?? 0, at = Math.floor(now() / 1000);
      await fs.put("xu." + h, concat([u32(at), u32(size)]));
      c.set(h, { at, size });
      let total = [...c.values()].reduce((n, x) => n + x.size, 0);
      for (const [old, x] of [...c].sort((a, b) => a[1].at - b[1].at)) {
        if (total <= cacheBytes) break;
        total -= x.size;
        await forget(fromHex(old));
      }
    }

    /** Keep `bytes` for `context` if they hash to `hash`: for good when `pinned`, else in the
     *  cache unless a context pins them. Answers whether they were kept. */
    async function keep(context, hash, bytes, pinned = false) {
      if (!equal(await sha256([bytes]), hash)) return false;
      const was = await fs.get(mark(hash, context));
      await fs.put(data(hash), bytes);
      await fs.put(mark(hash, context), u8(pinned || was?.[0] === 1 ? 1 : 0));
      await settle(hash);
      return true;
    }

    const get = async (context, hash) => ((await fs.get(mark(hash, context))) ? await fs.get(data(hash)) : null);

    /** Hold a blob kept for `context` for good, or with `pinned` false let it go to the cache. */
    async function pin(context, hash, pinned = true) {
      if (!(await fs.get(mark(hash, context)))) return false;
      await fs.put(mark(hash, context), u8(pinned ? 1 : 0));
      await settle(hash);
      return true;
    }
    const pinned = async (context, hash) => (await fs.get(mark(hash, context)))?.[0] === 1;

    const list = async (context) => (await fs.list("xc."))
      .filter((k) => k.slice(68) === nameOf(context)).map((k) => k.slice(3, 67));

    /** `context` holds the blob no longer: it goes once no context does. */
    async function drop(context, hash) {
      await fs.delete(mark(hash, context));
      if ((await fs.list(`xc.${toHex(hash)}.`)).length) await settle(hash);
      else await forget(hash);
    }

    async function onFrame(peer, frame) {
      try {
        const r = new Reader(frame), context = r.bytes(r.u8()), parts = [];
        let may = false, size = 0;
        try { may = !!(await mayRead(peer, context)); } catch {}
        for (let n = r.u16(); n > 0; n--) {
          const hash = r.bytes(32), bytes = (may && (await get(context, hash))) || EMPTY, fits = size + bytes.length <= MAX_ANSWER;
          size += fits ? bytes.length : 0;
          parts.push(...(fits ? [u32(bytes.length), bytes] : [u32(0)]));
        }
        return concat(parts);
      } catch {
        return EMPTY;                  // a malformed frame gets nothing
      }
    }

    /** What `peer` serves of `hashes` in `context`, each checked against its hash and not
     *  kept: hash (hex) -> bytes. */
    async function ask(peer, context, hashes) {
      const out = new Map();
      try {
        const got = await send(peer, concat([u8(context.length), context, u16(hashes.length), ...hashes]), true);
        const r = new Reader(got.subarray(1));
        for (const hash of got[0] === 1 ? hashes : []) {
          const bytes = r.bytes(r.u32()).slice();
          if (bytes.length && equal(await sha256([bytes]), hash)) out.set(toHex(hash), bytes);
        }
      } catch {}
      return out;
    }

    /** The blobs `hashes` of `context`: those held, and the rest asked of `peers` (`eachPeer`),
     *  MAX_ASK at a time, and kept, pinned or not. Answers hash (hex) -> bytes, leaving out any
     *  nobody had. */
    async function fetch(peers, context, hashes, { pinned = false } = {}) {
      const out = new Map();
      for (const hash of hashes) {
        const held = await get(context, hash);
        if (held) out.set(toHex(hash), held);
        if (held && pinned) await pin(context, hash);
      }
      await eachPeer(peers, async (peer) => {
        const lacking = (h) => !out.has(toHex(h));
        let missing = hashes.filter(lacking);
        while (missing.length) {
          const got = await ask(peer, context, missing.slice(0, MAX_ASK));
          for (const [h, bytes] of got) {
            await keep(context, fromHex(h), bytes, pinned);
            out.set(h, bytes);
          }
          // A peer that sent none of those has none of them.
          missing = got.size ? missing.filter(lacking) : missing.slice(MAX_ASK);
        }
      });
      return out;
    }

    return { keep, get, pin, pinned, list, drop, fetch, ask, onFrame };
  }

  return { open };
})();
