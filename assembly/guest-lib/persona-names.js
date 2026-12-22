// Who signs, for the apps here that keep threadstore lanes (circles, forum): the persona app
// on this node, asked through its service in JSON, keys and ids in hex (docs/PERSONA.md, The
// service other apps use). Threadstore asks it who signs (docs/THREADSTORE.md, Keys and trees),
// naming a key by `ref`, 16 hex digits: a main key's are its epoch, and a device's, which start
// at 8, the code it showed. `admit` says whether the author signs with a key now, for refusing a
// retired one's new state.
// The apps ask the rest too. app.json lists it after base.js, and requires the service, so
// it is there whenever the app is.

function personaNames(service = "persona") {
  const isDevice = (ref) => ref >= "8", app = APP.protocols[0];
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
    /** The key `ref` names of `id`'s (null: its current main one), { ref, key }, or null. */
    keyOf: (id, ref = null, from = null) => known("keyOf", id, ref, from),
    /** Whether `id` signs with the key `ref` now: true, false, or null where not known. */
    admit: (id, ref, from = null) => known("admit", id, ref, from),
    /** Of each `[id, refs]`, the refs that are the id's still and whose place no other of them
     *  took. Of main keys alone it is the last, and only persona knows of a device's. */
    async standing(groups) {
      const some = groups.filter(([, refs]) => refs.some(isDevice));
      const asked = some.map(([id, refs]) => [toHex(id), refs]);
      const said = some.length ? await ask({ op: "standing", groups: asked }) : [];
      const last = (refs) => refs.filter((ref) => !refs.some((other) => other > ref));
      return groups.map(([, refs]) => (refs.some(isDevice) ? said.shift() : last(refs)));
    },
    /** What this node answers for in this app, what its user answered, and what waits for that
     *  (threadstore/restore.js). */
    mine: () => ask({ op: "mine" }),
    kept: (context, ref) => ask({ op: "kept", key: `${app}.${context}.${ref}` }),
    found: (questions) => ask({ op: "found", app, questions }),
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
