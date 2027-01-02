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
//   app.ask(msg)                   the same of a guest that answers with guest-lib's
//                                  `answerView`: an error it answers is thrown
//   app.on(type, fn)               fn(msg): a render `{ type, ... }` from the guest
//   app.onContext(fn)              fn(ctx): the node's context
//   app.onBoot(fn)                 fn(note): the note this app kept with the seed the node
//                                  booted from, as bytes; at once if already heard
//   app.onShown(fn)                fn(): the view came in front, for its user to see
//   app.isShown()                  whether it is: the shell hides a view, and keeps it loaded
//   app.conv({ room } | { to })    which conversation is open (ids in hex), or none; calls
//                                  started from the shell's call bar go there
//   app.contact(peer)              ask the shell to make a known peer a contact
//   app.open(url)                  ask the shell to open a website in a new tab. Only from a
//                                  click, and the user is shown the address and asked first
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
  let shown = false;
  /** The last context, for `nameOf`. */
  let ctx = null;
  /** The boot note, once heard. It says how the node is now, not what just happened, so a
   *  listener that comes later still gets it. */
  let bootNote = null;
  /** What the shell was asked and has not answered, by id: the guest's calls, and its crypto's. */
  const waiting = new Map();
  let nextId = 1;
  /** Ask the shell. It answers everything, so the promise always settles: with its message, or
   *  the error in it. */
  function askShell(msg, transfer = []) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      window.parent.postMessage({ id, ...msg }, "*", transfer);
    });
  }

  /** Send a message to the guest's `ui` op: its answer. */
  async function call(msg) {
    const bytes = toJson(msg);
    const { payload } = await askShell({ type: "call", bytes }, [bytes.buffer]);
    return read(bytesOf(payload));
  }
  async function ask(msg) {
    const answer = await call(msg);
    if (!answer.ok) throw new Error(answer.error);
    return answer;
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window.parent) return;
    const msg = ev.data;
    if (!msg) return;
    if (["answer", "keys", "sign"].includes(msg.type)) {
      const asked = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error !== undefined) asked?.reject(new Error(String(msg.error)));
      else asked?.resolve(msg);
      return;
    }
    if (msg.type === "shown") {
      ({ shown } = msg);
      if (shown) heard.shown?.();
    }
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
    ask,
    on: (type, fn) => { heard.types.set(type, fn); },
    onContext: (fn) => { heard.context = fn; },
    onBoot: (fn) => { heard.boot = fn; if (bootNote) fn(bootNote); },
    onShown: (fn) => { heard.shown = fn; },
    isShown: () => shown,
    conv: (open = {}) => post({ type: "conv", room: open.room, to: open.to }),
    contact: (peer) => post({ type: "contact", peer }),
    open: (url) => post({ type: "open", url: String(url) }),
    nameOf: (key) => (key === ctx?.me ? ctx.nick : ctx?.nicks[key]) || key.slice(0, 8),
    keysOf: async (seeds) =>
      (await askShell({ type: "keys", seeds: seeds.map(bytesOf) })).keys.map(bytesOf),
    sign: async (seed, msg) =>
      bytesOf((await askShell({ type: "sign", seed: bytesOf(seed), msg: bytesOf(msg) })).sig),
    boot: (seed, note = new Uint8Array(0), keep = false) =>
      post({ type: "boot", seed: seed && bytesOf(seed), note: bytesOf(note), keep }),
    // Fire-and-forget; guest errors show in the shell's Diagnostics.
    cast: (room, msg) => { call({ room, msg }).catch(() => {}); },
    tell: (room, to, msg) => { call({ room, to, msg }).catch(() => {}); },
    onFrame: (fn) => { heard.types.set("frame", (m) => fn(m.from, m.room, m.msg)); },
  };
})();
