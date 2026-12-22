// Shared view source: `app`, the view's interface to the shell (which is only postMessage;
// see browser/app-api.js). A view includes it with a script tag before its own scripts
// (`../view-lib/app.js`), and the builder inlines it into the page, after browser/bytes.js
// (`toHex`, `fromHex`, `concat`, `toJson`, `fromJson`).
//
// Core interface:
//
//   app.ready()                    the view is listening; the context arrives first, then
//                                  anything that came in while it loaded
//   app.call(msg)                  ask the guest: a promise of its answer, or null for none
//   app.on(type, fn)               fn(msg): a render `{ type, ... }` from the guest
//   app.onContext(fn)              fn(ctx): the node's context
//   app.onBoot(fn)                 fn(note): the note this app kept with the seed the node
//                                  booted from, as bytes; at once if already heard
//   app.onShown(fn)                fn(): the view is in front again, after the shell hid it
//   app.conv({ room } | { to })    which conversation is open (ids in hex), or none; calls
//                                  started from the shell's call bar go there
//   app.contact(peer)              ask the shell to make a known peer a contact
//   app.nameOf(key)                a peer's (or this node's) nick, or the start of its key
//   app.keysOf(seeds)              the public node keys 32-byte master seeds give, each
//                                  [ed pk 32][ml pk 1952]: a promise, from the shell's crypto
//   app.sign(seed, msg)            a hybrid signature over `msg` by the key a master seed
//                                  gives, under this app's own scope, so its guest's
//                                  identity/verify-hybrid checks it: a promise
//   app.boot(seed, note, keep)     ask the shell to restart the browser as the node `seed`
//                                  gives, keeping `note`, not empty, for this app; `seed`
//                                  null goes back to the browser's own key. With `keep`, what
//                                  the apps keep comes along, unless another app gave this
//                                  key's seed. Only from a click, and the user is asked first
//
// The view side of guest-lib/room-pipe.js:
//
//   app.cast(room, msg)            send an object to every linked member of a room
//   app.tell(room, to, msg)        send one to one member
//   app.onFrame(fn)                fn(from, room, msg): one from a member of `room`
//
// Rooms and peers are identified by id in hex, as in the context. Between the view and the
// guest a message is an object, as JSON in which any value may be bytes (`toJson`).

const app = (() => {
  const bytesOf = (v) => (v instanceof Uint8Array ? v : new Uint8Array(v));
  const post = (msg) => window.parent.postMessage(msg, "*");
  /** A message the guest sent: an object, or null for nothing. */
  const read = (b) => (b.length === 0 ? null : fromJson(b));

  /** Listeners: renders by their type. */
  const heard = { types: new Map(), context: null, boot: null, shown: null };
  /** The last context, for `nameOf`. */
  let ctx = null;
  /** The boot note, once heard. It says how the node is now, not what just happened, so a
   *  listener that comes later still gets it. */
  let bootNote = null;
  /** Pending calls by id. */
  const calls = new Map();
  let nextCall = 1;
  /** Pending asks of the shell's crypto (`keys`, `sign`) by id. */
  const cryptoAsks = new Map();
  function askCrypto(type, fields) {
    return new Promise((resolve, reject) => {
      const id = nextCall++;
      cryptoAsks.set(id, { resolve, reject });
      post({ type, id, ...fields });
    });
  }

  /** Send a message to the guest's `ui` op. The shell answers every call, so the promise
   *  always settles: with the guest's answer, or its error. */
  function call(msg) {
    const bytes = toJson(msg);
    return new Promise((resolve, reject) => {
      const id = nextCall++;
      calls.set(id, { resolve, reject });
      window.parent.postMessage({ type: "call", id, bytes }, "*", [bytes.buffer]);
    });
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window.parent) return;
    const msg = ev.data;
    if (!msg) return;
    if (msg.type === "answer") {
      const waiting = calls.get(msg.id);
      if (!waiting) return;
      calls.delete(msg.id);
      if (msg.payload === undefined) waiting.reject(new Error(String(msg.error ?? "the app's guest did not answer")));
      else waiting.resolve(read(bytesOf(msg.payload)));
      return;
    }
    if (msg.type === "keys" || msg.type === "sign") {
      const waiting = cryptoAsks.get(msg.id);
      if (!waiting) return;
      cryptoAsks.delete(msg.id);
      if (msg.error !== undefined) waiting.reject(new Error(String(msg.error)));
      else waiting.resolve(msg.keys?.map(bytesOf) ?? bytesOf(msg.sig));
      return;
    }
    if (msg.type === "shown") heard.shown?.();
    if (msg.type !== "render") return;
    const m = read(bytesOf(msg.payload));
    if (m?.type === "context") {
      ctx = m;
      heard.context?.(ctx);
    } else if (m?.type === "boot") {
      bootNote = m.note;
      heard.boot?.(bootNote);
    } else if (m) heard.types.get(m.type)?.(m);
  });

  return {
    ready: () => post({ type: "ready" }),
    call,
    on: (type, fn) => { heard.types.set(type, fn); },
    onContext: (fn) => { heard.context = fn; },
    onBoot: (fn) => { heard.boot = fn; if (bootNote) fn(bootNote); },
    onShown: (fn) => { heard.shown = fn; },
    conv: (open = {}) => post({ type: "conv", room: open.room, to: open.to }),
    contact: (peer) => post({ type: "contact", peer }),
    nameOf: (key) => (key === ctx?.me ? ctx.nick : ctx?.nicks[key]) || key.slice(0, 8),
    keysOf: (seeds) => askCrypto("keys", { seeds: seeds.map(bytesOf) }),
    sign: (seed, msg) => askCrypto("sign", { seed: bytesOf(seed), msg: bytesOf(msg) }),
    boot: (seed, note = new Uint8Array(0), keep = false) =>
      post({ type: "boot", seed: seed && bytesOf(seed), note: bytesOf(note), keep }),
    // Fire-and-forget; guest errors show in the shell's Diagnostics.
    cast: (room, msg) => { call({ room, msg }).catch(() => {}); },
    tell: (room, to, msg) => { call({ room, to, msg }).catch(() => {}); },
    onFrame: (fn) => { heard.types.set("frame", (m) => fn(m.from, m.room, m.msg)); },
  };
})();
