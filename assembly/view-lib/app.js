// Shared view source: hex helpers and `app`, the view's interface to the shell (which is
// only postMessage; see browser/app-api.js). A view includes it with a script tag before its
// own scripts (`../view-lib/app.js`), and the builder inlines it into the page.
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
//   app.boot(seed, note)           ask the shell to restart the browser as the node `seed`
//                                  gives, keeping `note`, not empty, for this app; `seed`
//                                  null goes back to the browser's own key. Only from a
//                                  click; the user is asked first
//
// The view side of guest-lib/room-pipe.js:
//
//   app.cast(room, ...parts)       send a frame, the parts joined, to every linked member
//                                  of a room
//   app.tell(room, to, ...parts)   send a frame to one member
//   app.onFrame(fn)                fn(from, room, body): a frame from a member of `room`
//
// Rooms and peers are identified by id in hex, as in the context. Between the view and the
// guest a message is an object, as JSON in which any value may be bytes (`toJson`, as
// guest-lib/base.js has it).

function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
function fromHex(hex) {
  return Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));
}
/** Concatenate byte arrays (or plain arrays of bytes) into a new buffer. */
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** UTF-8 JSON to and from bytes, where a value may be bytes: a Uint8Array goes as
 *  `{ $bytes: [offset, length] }` into a tail after one 0 byte, which JSON text never holds. */
function toJson(v) {
  const tail = [];
  let n = 0;
  const json = JSON.stringify(v, (k, x) => (x instanceof Uint8Array
    ? (tail.push(x), { $bytes: [(n += x.length) - x.length, x.length] }) : x));
  const text = new TextEncoder().encode(json);
  return tail.length ? concat(text, [0], ...tail) : text;
}
function fromJson(b) {
  const z = b.indexOf(0), tail = b.subarray(z + 1);
  return JSON.parse(new TextDecoder().decode(z < 0 ? b : b.subarray(0, z)), (k, x) =>
    (x && Array.isArray(x.$bytes) ? tail.subarray(x.$bytes[0], x.$bytes[0] + x.$bytes[1]) : x));
}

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
  /** Pending `keys` asks by id. */
  const keyAsks = new Map();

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
    if (msg.type === "keys") {
      const waiting = keyAsks.get(msg.id);
      if (!waiting) return;
      keyAsks.delete(msg.id);
      if (Array.isArray(msg.keys)) waiting.resolve(msg.keys.map(bytesOf));
      else waiting.reject(new Error(String(msg.error ?? "the shell derived no keys")));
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
    keysOf: (seeds) => new Promise((resolve, reject) => {
      const id = nextCall++;
      keyAsks.set(id, { resolve, reject });
      post({ type: "keys", id, seeds: seeds.map(bytesOf) });
    }),
    boot: (seed, note = new Uint8Array(0)) =>
      post({ type: "boot", seed: seed === null ? null : bytesOf(seed), note: bytesOf(note) }),
    // Fire-and-forget; guest errors show in the shell's Diagnostics.
    cast: (room, ...parts) => { call({ room, body: concat(...parts) }).catch(() => {}); },
    tell: (room, to, ...parts) => { call({ room, to, body: concat(...parts) }).catch(() => {}); },
    onFrame: (fn) => { heard.types.set("frame", (m) => fn(m.from, m.room, m.body)); },
  };
})();
