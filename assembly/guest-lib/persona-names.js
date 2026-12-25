// Who signs, for the apps here that keep threadstore lanes (circles, forum): the persona app
// on this node, asked through its service in JSON, keys and ids in hex (docs/PERSONA.md, The
// service other apps use). Threadstore asks it who signs (docs/THREADSTORE.md, Keys and trees),
// naming a key by `ref`, 16 hex digits. `admit` says whether to take something new that a key
// signed, for refusing what a retired one signs once it is.
// The apps ask the rest too. app.json lists it after base.js, and requires the service, so
// it is there whenever the app is.

function personaNames(service = "persona") {
  const app = APP.protocols[0];
  const ask = async (request) => fromJson(await host.call(service, toJson(request)));
  /** Ask `op` of the key `ref` of `id`'s. One not known here, null, is asked of the peer
   *  `from` first. */
  async function lookUp(op, id, ref, from, more = {}) {
    const of = { id: toHex(id), ref, ...more }, k = await ask({ op, ...of });
    if (k !== null || !from) return k;
    await ask({ op: "fetch", id: of.id, peer: toHex(from) });
    return await ask({ op, ...of });
  }
  let was = EMPTY;                // the persona this node was, as `meets` last had it
  const names = {
    async self() {
      const me = await ask({ op: "self" });
      if (!me) {
        throw new Error("This device is not one of your persona's now, so it can't write. " +
          "Open Persona to see why.");
      }
      return me;
    },
    /** The key `ref` names of `id`'s (null: one in use), { ref, key }, or null. */
    keyOf: (id, ref = null, from = null) => lookUp("keyOf", id, ref, from),
    /** Whether to take something new the key `ref` of `id`'s signed: true, false, or null where
     *  the key is not known. */
    admit: (id, ref, from = null) => lookUp("admit", id, ref, from),
    /** What persona-restore.js asks and says: of each `[id, context, refs]`, where the logs of
     *  those keys end; what this node answers for; how far the logs of its user's devices go in
     *  this app; and what there is of the retired ones. */
    ends: async (groups) => (groups.length
      ? await ask({ op: "ends", groups: groups.map(([id, , refs]) => [toHex(id), refs]) }) : []),
    mine: () => ask({ op: "mine" }),
    logs: (logs) => ask({ op: "logs", app, logs }),
    found: (logs) => ask({ op: "found", app, logs }),
    page: (top, posts, last) => ask({ op: "page", app, top, posts, last }),
    /** Have the keys of the personas `ids` asked for, all at once, as one by one takes longer
     *  than a call has. Each is asked for once. */
    fetch: (ids) => ask({ op: "fetch", ids: ids.map(toHex) }),
    async idOf(peer, fetch = true) {
      let id = await ask({ op: "idOf", peer: toHex(peer) });
      if (!id && fetch) {
        await ask({ op: "fetch", peer: toHex(peer) });
        id = await ask({ op: "idOf", peer: toHex(peer) });
      }
      return id ? fromHex(id) : null;
    },
    /** Every key `id` has had, { ref, key, current, name }, `name` its device's, if any. */
    async keys(id) { return await ask({ op: "keys", id: toHex(id) }); },
    async version() { return await ask({ op: "version" }); },
    /** The peers to catch up with: those `met`, or once this node is another persona's, all. */
    async meets(met) {
      const me = await ask({ op: "self" });
      if (!me || equal(me.id, was)) return met;
      was = me.id;
      known.clear();                 // so all are met again if this call does not get to the end
      return linked();
    },
    /** The profiles of the personas `ids` (hex), for a view to draw them by. */
    async profiles(ids) { return await ask({ op: "profiles", ids }); },
  };
  return names;
}
