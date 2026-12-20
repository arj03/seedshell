// Who signs, for the apps here that keep threadstore lanes (circles, forum): the persona app
// on this node, asked through its service in JSON, keys and ids in hex (docs/PERSONA.md, The
// service other apps use). Threadstore asks it `self`, `keyOf`, `admit` and `after`
// (docs/THREADSTORE.md, Keys and trees), naming a key by the persona's epoch; `admit` says
// whether an epoch is the author's current one, for refusing a retired key's new state.
// The apps ask the rest too. app.json lists it after base.js, and requires the service, so
// it is there whenever the app is.

function personaNames(service = "persona") {
  const ask = async (request) => fromJson(await host.call(service, toJson(request)));
  const keyIn = (k) => k && { ref: k.epoch, ...k };
  const names = {
    async self() {
      const key = await host.call("identity/hybrid-key", EMPTY);
      const id = await names.idOf(key.subarray(0, 32), false);
      const k = id && (await names.keyOf(id));
      if (!k || !equal(k.key, key)) throw new Error("names: this node's key is no persona's current key");
      const { held, leftOut, use } = k;
      return { id, ref: k.epoch, epoch: k.epoch, key, held, leftOut, use };
    },
    /** What a peer has of this persona's posts in this app, while it is `held`. */
    async compared(found) { await ask({ op: "compared", app: APP.protocols[0], ...found }); },
    /** The key `id` had at `epoch` (null: its current one); one not known here is asked of
     *  the peer `from`. */
    async keyOf(id, epoch = null, from = null) {
      const asked = { op: "keyOf", id: toHex(id), epoch };
      const k = keyIn(await ask(asked));
      if (k || !from) return k;
      await ask({ op: "fetch", id: toHex(id), peer: toHex(from) });
      return keyIn(await ask(asked));
    },
    /** Whether `epoch` is `id`'s current one: true, false, or null when its log is not held
     *  here and `from` could not supply it. A log not held is asked of `from`. */
    async admit(id, epoch, from = null) {
      const asked = { op: "admit", id: toHex(id), epoch };
      let ok = await ask(asked);
      if (ok === null && from) {
        await ask({ op: "fetch", id: toHex(id), peer: toHex(from) });
        ok = await ask(asked);
      }
      return ok;
    },
    /** A persona's keys come one after another, so a later epoch's is a later key. */
    async after(id, a, b) { return a > b; },
    async idOf(peer, fetch = true) {
      let id = await ask({ op: "idOf", peer: toHex(peer) });
      if (!id && fetch) {
        await ask({ op: "fetch", peer: toHex(peer) });
        id = await ask({ op: "idOf", peer: toHex(peer) });
      }
      return id ? fromHex(id) : null;
    },
    async keys(id) { return (await ask({ op: "keys", id: toHex(id) })).map(keyIn); },
    async version() { return await ask({ op: "version" }); },
    /** The profiles of the personas `ids` (hex), for a view to draw them by. */
    async profiles(ids) { return await ask({ op: "profiles", ids }); },
  };
  return names;
}
