// Who signs, for the apps here that keep threadstore lanes (circles, forum): the persona app
// on this node, asked through its service in JSON, keys and ids in hex (docs/PERSONA.md, The
// service other apps use). Threadstore asks it `self`, `keyOf`, `admit`, `after` and `listed`
// (docs/THREADSTORE.md, Keys and trees), naming a key by `ref`: below DEVICE a main key's
// epoch, and from it on a device's key. `admit` says whether the author signs with a key now,
// for refusing a retired one's new state.
// The apps ask the rest too. app.json lists it after base.js, and requires the service, so
// it is there whenever the app is.

function personaNames(service = "persona") {
  const DEVICE = 0x80000000;
  const ask = async (request) => fromJson(await host.call(service, toJson(request)));
  /** Ask `op` of the key `ref` of `id`'s. One not known here, null, is asked of the peer
   *  `from` first. */
  async function known(op, id, ref, from) {
    const of = { id: toHex(id), ref }, k = await ask({ op, ...of });
    if (k !== null || !from) return k;
    await ask({ op: "fetch", ...of, peer: toHex(from) });
    return await ask({ op, ...of });
  }
  const names = {
    async self() {
      const me = await ask({ op: "self" });
      if (!me) throw new Error("names: this node's key is no persona's current key");
      return me;
    },
    /** What a peer has of this persona's posts in this app, while it is `held`. */
    async compared(found) { await ask({ op: "compared", app: APP.protocols[0], ...found }); },
    /** The key `ref` names of `id`'s (null: its current main one), { ref, key }, or null. */
    keyOf: (id, ref = null, from = null) => known("keyOf", id, ref, from),
    /** Whether `id` signs with the key `ref` now: true, false, or null where not known. */
    admit: (id, ref, from = null) => known("admit", id, ref, from),
    /** Whether `id`'s key `a` took the place of its key `b`: a later main key, or of the same
     *  device, as the list has them. */
    async after(id, a, b) {
      if (a < DEVICE || b < DEVICE) return a < DEVICE && a > b;
      return await ask({ op: "after", id: toHex(id), a, b });
    },
    /** Those of `trees`, { author, ref }, whose key is their author's still: a main key always,
     *  and a device's while the list names it. */
    async listed(trees) {
      if (!trees.some((t) => t.ref >= DEVICE)) return trees;
      const refs = await ask({ op: "devices" });          // author hex -> its devices' keys
      return trees.filter((t) => t.ref < DEVICE || refs[toHex(t.author)]?.includes(t.ref));
    },
    async idOf(peer, fetch = true) {
      let id = await ask({ op: "idOf", peer: toHex(peer) });
      if (!id && fetch) {
        await ask({ op: "fetch", peer: toHex(peer) });
        id = await ask({ op: "idOf", peer: toHex(peer) });
      }
      return id ? fromHex(id) : null;
    },
    /** Every key `id` has had, { ref, key, current }. */
    async keys(id) { return await ask({ op: "keys", id: toHex(id) }); },
    async version() { return await ask({ op: "version" }); },
    /** The profiles of the personas `ids` (hex), for a view to draw them by. */
    async profiles(ids) { return await ask({ op: "profiles", ids }); },
  };
  return names;
}
