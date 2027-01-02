// Who keeps what: which members hold each author's posts in a space.
//
// Each linked member is asked what it holds of the space (threadstore's `list`): each lane, by
// author, key and thread, with where it starts and ends. A member counts as keeping an
// author's posts when it has every lane of that author this node knows of, from its first
// post: a member with only some of their threads, or only the end of one, is no copy. A list
// is a claim, so a claim to hold all of this node's own posts is checked on the body of one of
// them, picked at random, asked of it as a blob. Each answer is kept with its time, as a
// receipt, so a member offline still shows, as of when it last answered. A receipt goes once it
// is older than RECEIPT_AGE, or once its member has left the circle, so a holder gone for good
// stops counting.
//
//   hold.<context>.<peer key>   { at, lanes: [{ author, ref, thread, start, end }], proved }

const RECEIPT_AGE = 30 * 24 * 3600;

/** A lane's name within its author's: its key and thread. */
const laneKey = (l) => `${l.ref}.${l.thread}`;
const laneJson = (l) => ({ author: toHex(l.author), ref: l.ref, thread: toHex(l.thread), start: l.start, end: l.end });
/** Lanes by author, then lane (`laneKey`): the one that goes furthest where several are given. */
function byAuthor(lanes, out = new Map()) {
  for (const l of lanes) {
    if (!out.has(l.author)) out.set(l.author, new Map());
    const of = out.get(l.author), was = of.get(laneKey(l));
    if (!was || l.end > was.end) of.set(laneKey(l), l);
  }
  return out;
}

/** Whether `peer` holds the body of one of this node's own posts in the space, picked at
 *  random: null when there is none to ask for, or it fell asleep. */
async function proves(peer, ctx) {
  const me = (await names.self()).id;
  const mine = (await store.posts(me, ctx)).filter((p) => p.blen);
  // A deleted post's body is let go, so from a random post on, the first held for good.
  const from = Math.floor(Math.random() * mine.length);
  for (const { bodyHash } of [...mine.slice(from), ...mine.slice(0, from)]) {
    if (!(await blobs.pinned(ctx, bodyHash))) continue;
    const got = await blobs.ask(peer, ctx, [bodyHash]);
    return asleep.has(toHex(peer)) ? null : got.size === 1;
  }
  return null;
}

/** Ask the linked members of the space what they hold of it, and keep their answers. */
async function askHolders(ctx) {
  const me = toHex((await names.self()).id), live = new Set();
  const own = (await store.lanes(ctx)).filter((l) => toHex(l.author) === me).map(laneJson);
  await Promise.all((await readersOf(ctx)).map(async (m) => {
    let lanes;
    try { lanes = (await store.list(m.key, ctx)).filter((l) => l.thread).map(laneJson); } catch { return; }
    const theirs = byAuthor(lanes).get(me);
    const all = own.length > 0 && own.every((l) => theirs?.get(laneKey(l))?.start === 0 && theirs.get(laneKey(l)).end >= l.end);
    const proved = all ? await proves(m.key, ctx) : null;
    await fs.put(`hold.${toHex(ctx)}.${toHex(m.key)}`, toJson({ at: Math.floor(Date.now() / 1000), lanes, proved }));
    live.add(toHex(m.key));
  }));
  return live;
}

/** What the device of persona `id` with the peer key `peer`, in hex, is called, if anything. */
const deviceOf = async (id, peer) =>
  (await names.keys(id)).find((k) => toHex(k.key.subarray(0, ED)) === peer)?.name;

/** Where the space's posts are kept: for each author, how many posts of theirs are known of
 *  and how many are here; and for each member that answered, as of when, whose posts it keeps
 *  and whether it has the newest known of. `device` is what this one, and each, is called. */
async function copiesOf(ctx) {
  const me = (await names.self()).id, live = await askHolders(ctx), members = await membersOf(ctx);
  const inCircle = ctx[0] === CIRCLE ? new Set(members.map((m) => toHex(m.id))) : null;
  const now = Math.floor(Date.now() / 1000);
  const receipts = [];
  for (const k of await fs.list(`hold.${toHex(ctx)}.`)) {
    const peer = k.slice(k.lastIndexOf(".") + 1), receipt = fromJson(await fs.get(k));
    const id = await names.idOf(fromHex(peer)).catch(() => null);
    if (now - receipt.at > RECEIPT_AGE || (inCircle && id && !inCircle.has(toHex(id))) || !Array.isArray(receipt.lanes)) await fs.delete(k);
    else receipts.push({ peer, id, device: id && (await deviceOf(id, peer)), ...receipt });
  }
  // How far each lane goes, as far as this node knows: its own copy, the count the logs held
  // show, and what the members said they hold.
  const lanesHere = await store.lanes(ctx);
  const here = byAuthor(lanesHere.map(laneJson));
  const known = byAuthor(receipts.flatMap((r) => r.lanes.map((l) => ({ ...l, start: 0 }))), byAuthor(lanesHere.map((l) => ({ ...laneJson(l), start: 0, end: l.latest }))));
  const sum = (lanes) => [...(lanes?.values() ?? [])].reduce((n, l) => n + l.end - l.start, 0);
  const authors = [];
  for (const id of new Set([...members.map((m) => toHex(m.id)), ...known.keys(), toHex(me)])) {
    const count = sum(known.get(id)), held = sum(here.get(id));
    authors.push({ id, count, held, here: !held ? null : held < count ? "part" : "whole", kept: await keepsAuthor(ctx, fromHex(id)) });
  }
  const holders = receipts.map(({ peer, id, device, at, lanes, proved }) => {
    const trees = {};
    for (const [author, theirs] of byAuthor(lanes)) {
      const all = [...known.get(author).values()];
      if (!all.every((l) => theirs.get(laneKey(l))?.start === 0)) continue;
      trees[author] = all.every((l) => theirs.get(laneKey(l)).end >= l.end) ? "current" : "older";
    }
    return { peer, id: id ? toHex(id) : null, device, live: live.has(peer), at, proved, trees };
  });
  return { me: toHex(me), device: await deviceOf(me, context.me), authors, holders };
}
