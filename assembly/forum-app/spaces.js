// Forum's spaces: the rooms and circles this node is in, who may read each, and its members.

const ROOM = 1, CIRCLE = 2;

const spaceOf = (ctx) => (ctx.length === 33 && (ctx[0] === ROOM || ctx[0] === CIRCLE) ? { kind: ctx[0], id: ctx.subarray(1) } : null);
const contextOf = (kind, id) => concat([u8(kind), id]);

/** Ask the circles service (CIRCLES.md), in JSON. app.json requires it, so it is there. */
const circles = async (request) => fromJson(await host.call("circles", toJson(request)));

/** The spaces this node can open: the circles it is in, with how many ask to join each, and
 *  then the rooms. */
async function spaces() {
  const out = [];
  for (const c of await circles({ op: "circles" })) {
    const { asking } = c, name = c.name || "circle";
    out.push({ kind: "circle", context: "02" + c.id, name, members: null, asking });
  }
  for (const r of context.rooms) {
    const ctx = toHex(contextOf(ROOM, fromHex(r.id)));
    out.push({ kind: "room", context: ctx, name: r.name, members: r.members.length });
  }
  return out;
}

/** Whether `peer` may read forum posts of the space: a member of its room, or of its circle. */
async function mayRead(peer, ctx) {
  const s = spaceOf(ctx);
  if (!s) return false;
  if (s.kind === ROOM) return inRoom(toHex(s.id), toHex(peer));
  return !!(await circles({ op: "isMember", circle: toHex(s.id), peer: toHex(peer) }));
}

/** The members of a space as `{ id, key }`, one for each of a member's devices, the key a peer
 *  key, or null when none is known: a room's linked members, or a circle's members. */
async function membersOf(ctx) {
  const s = spaceOf(ctx);
  const out = [];
  if (s.kind === ROOM) {
    for (const p of linkedIn(toHex(s.id))) {
      const id = await names.idOf(fromHex(p), false);
      if (id) out.push({ id, key: fromHex(p) });
    }
    return out;
  }
  for (const m of await circles({ op: "members", circle: toHex(s.id) })) {
    for (const key of m.keys.length ? m.keys : [null]) {
      out.push({ id: fromHex(m.id), key: key && fromHex(key) });
    }
  }
  return out;
}

/** The linked members of the space: whom to read from and tell. One that does not run forum
 *  answers its requests with nothing, at once. */
async function readersOf(ctx) {
  const members = await membersOf(ctx);
  return members.filter((m) => m.key && context.linked.includes(toHex(m.key)));
}

/** Whether this node is in the space. */
async function amIn(ctx) {
  const s = spaceOf(ctx);
  if (s.kind === ROOM) return context.rooms.some((r) => r.id === toHex(s.id));
  const me = await names.self();
  return (await membersOf(ctx)).some((m) => equal(m.id, me.id));
}

/** The context of the space a view's call names in hex, which this node must be in. */
async function spaceArg(space) {
  const ctx = fromHex(space);
  if (!spaceOf(ctx) || !(await amIn(ctx))) throw new Error("forum: not a space this node is in");
  return ctx;
}
