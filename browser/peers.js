// Who a shell is linked to, and why: the relay, the rooms and their members, and contacts,
// with the nicks the names app gives (app-api.js `NAMES_SERVICE`). Used by both the page
// (shell.js) and the headless shell (node/shell.mjs); nothing here touches the DOM.
//
// The transport guest owns the actual links. We send it ops through `shell.call` (§12.10),
// encoded with seedkernel's `OpArgs`, and it reports back via `onStatus` (`status` here).
//
// Rooms belong to the shell, not the transport: we meet peers with seedrelay's room client
// and hand their keys to the transport. There are two ways to be linked to a peer:
//
//   room      the room's secret, which everyone who knows its name holds. Joining means
//             agreeing to link with every member. We can be in several, and answer
//             whoever presents any of their secrets (the transport's `secrets`).
//   contact   a single peer, by key, linked regardless of rooms. Calling it requires its
//             contact secret, if it has one.
//
// The contact secret (§12.6.3) is 32 bytes that a caller who isn't a room-mate must present
// to be answered at all. With none set, anyone can call.
//
// Who the relay lists in a room is only dialed. A room's members are those the room client
// says proved its name (`onMate`), over shell/v1.

import { OpArgs } from "seedkernel-wasm/op-frame";
import { roomClient, roomId, roomSecret } from "seedrelay/rooms";
import { APP_OP_CONTEXT, NET_PROTO, contextJson, readNames } from "./app-api.js";
import { EMPTY, fromHex, fromJson, toHex } from "./bytes.js";

/** The most rooms whose secrets the transport answers to (seedkernel's `secrets`), and the
 *  most a relay seats one link in. */
const MAX_ROOM_SECRETS = 16;

/** Valid room names: URL-safe, 1–128 chars. The relay only ever sees a hash of the name. */
export const ROOM_NAME_RE = /^[A-Za-z0-9._-]{1,128}$/;

/** A room name for display, without the random suffix the "Random" button adds. */
export const friendlyRoom = (name) => name.replace(/-[0-9a-f]{32}$/, "") || name;

/** How long a dial waits for a link before giving up. The transport may answer sooner. */
const DIAL_MS = 10_000;

/** How long a peer's answer to a request is waited for (the transport's `requestTimeoutMs`):
 *  less than the 5 s a call of a guest may take, so a peer that never answers costs the app
 *  that answer, and not the call. */
export const REQUEST_MS = 4000;

/** How long after it failed what there is to do with a peer is tried again: soon, as a link
 *  may have faltered, and then each time after twice as long, as the peer may be asleep, up to
 *  the last. */
const RETRY_MS = [1000, 30_000];

/** An app's work with its peers. `next(key)` has its guest do one thing there is to do with a
 *  peer, and answers as the `next` op does (app-api.js). The function this gives, `work(key)`,
 *  goes on until there is no more, and answers then: with each peer by itself, so that one
 *  asleep holds up nothing but its own. `deliver` hears what the view is to see, and `done()`
 *  is called once something was done and there is no more. What fails, as with a peer that
 *  does not answer, is the guest's to keep. It is tried again with the next `work(key)`, or
 *  after a while, while `linked(key)`. */
export function worker({ next, linked, deliver = () => {}, done = () => {}, retryMs = RETRY_MS }) {
  const lanes = new Map();                 // key -> { again, stops, wait, retry }
  async function run(key, lane) {
    let did = false;
    try {
      while (lane.again) {
        lane.again = false;
        for (let seen; linked(key) && (seen = await next(key)).length > 0; did = true) {
          lane.wait = retryMs[0];
          if (seen.length > 1) deliver(seen);
        }
      }
    } catch {
      lane.retry = setTimeout(() => void work(key), lane.wait);
      lane.retry.unref?.();                // it keeps no Node process alive
      lane.wait = Math.min(2 * lane.wait, retryMs[1]);
    }
    lane.stops = null;
    if (did) done();
  }
  function work(key) {
    const lane = lanes.get(key) ?? { wait: retryMs[0] };
    clearTimeout(lane.retry);
    if (linked(key)) lanes.set(key, lane);
    else lanes.delete(key);
    lane.again = true;
    return lane.stops ??= run(key, lane);
  }
  return work;
}

/** `fn`, run one at a time: asked for while it runs, it runs once more after. */
const oneAtATime = (fn) => {
  let running = false, again = false;
  return async () => {
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        await fn();
      } while (again);
    } finally { running = false; }
  };
};

export class Peers {
  /**
   * `shell` is the node, `identity` its keypair. `tell(key, bytes)` sends a shell/v1 notice
   * and resolves to whether the peer's shell got it. `names()` resolves to the names app's
   * answer (app-api.js `readNames`), null if no app serves names, or rejects to keep the
   * nicks as they are. `lost` is as in the context (app-api.js `contextJson`). Callbacks: `changed()` whenever peer state may have changed;
   * `onRooms(renamed)` when room membership or a nick changed (`renamed` if the set of rooms
   * did too);
   * `onRefused(name)` when the relay refused a room, which is then left.
   */
  constructor({ shell, identity, tell, names = async () => null, lost = 0, changed = () => {}, onRooms = () => {}, onRefused = () => {} }) {
    Object.assign(this, { shell, identity, tell, names, lost, changed, onRooms, onRefused });
    this.me = toHex(identity.publicKey);
    /** This node's nick, or "": the names app's word (`names`), not the shell's. */
    this.nick = "";
    /** Joined rooms by name: `{ id, secret, listed, members }`, with the relay room id in
     *  hex, the keys the relay lists, and the room-mates among them. */
    this.rooms = new Map();
    /** Contacts: key hex → contact secret, or null. */
    this.contacts = new Map();
    /** Peers we want linked (room-mates and contacts): key hex → dial state (`dial`). */
    this.wanted = new Map();
    /** Peer nicks: key hex → nick, as the names app gives them. */
    this.nicks = new Map();
    /** The names app's version, as it gives that with them. */
    this.namesVersion = 0;
    /** Ask the names app again (`names`). */
    this.rename = oneAtATime(() => this.askNames());
    /** `{ origin, client }` for the current relay, or null. */
    this.relay = null;
    /** Relay state from the transport: 0 none, 1 registered, 2 redialing. */
    this.relayState = 0;
    /** Linked peers from the transport: key hex → whether the link is direct WebRTC. */
    this.linked = new Map();
  }

  /** Call a transport op. */
  net(op) { return this.shell.call(NET_PROTO, op.build()); }

  /** Call a transport op, ignoring failure. */
  netOp(op) { return this.net(op).catch(() => {}); }

  /** Display name: the peer's nick, or the start of its key. */
  label(key) { return this.nicks.get(key) ?? key.slice(0, 8); }

  /** The joined room with this id, as `[name, room]`, or undefined. */
  roomById(id) { return [...this.rooms].find(([, r]) => r.id === id); }

  /** Names of the joined rooms `key` is in. */
  roomsOf(key) { return [...this.rooms].filter(([, r]) => r.members.has(key)).map(([name]) => name); }

  /** Everyone the relay lists in any of our rooms. */
  mates() {
    const mates = new Set();
    for (const r of this.rooms.values()) for (const key of r.listed) mates.add(key);
    return mates;
  }

  /** The context JSON every app's guest is told (`contextJson`, app-api.js). */
  context() {
    return contextJson({
      me: this.me,
      nick: this.nick,
      rooms: [...this.rooms].map(([name, r]) => ({ id: r.id, name: friendlyRoom(name), members: r.members })),
      linked: this.linked.keys(),
      contacts: this.contacts.keys(),
      nicks: this.nicks,
      namesVersion: this.namesVersion,
      lost: this.lost,
    });
  }

  /** A function that tells an app the context, if it changed since the last one its guest took:
   *  the guest by `invoke(op, bytes)`, and its view by `deliver` at once, as a guest may wait on
   *  peers while it takes one in. What the guest then answers is delivered too, or why it took
   *  none given to `failed`. `took` is called once it has taken one. One telling at a time: an
   *  older context answered last would undo a newer one. */
  teller({ invoke, deliver, failed, took = () => {} }) {
    let told = null;
    return oneAtATime(async () => {
      const json = this.context();
      if (json === told) return;
      const bytes = new TextEncoder().encode(json);
      try {
        const taken = invoke(APP_OP_CONTEXT, bytes);
        deliver(bytes);                    // after, so the guest has it when the view asks
        const answer = await taken;
        told = json;
        if (answer.length > 0) deliver(answer);
        took();
      } catch (err) { failed(err); }
    });
  }

  // ── the transport ──────────────────────────────────────────────────────────

  /** Handle the transport's status bytes (`onStatus`), which the room client reads too:
   *  `[0][relay u8]`, then `[key 32][direct u8]` per linked peer, or `[1]` and what the
   *  relay told this node, which is the room client's alone. */
  status(status) {
    this.relay?.client.status(status);
    if (status[0] !== 0) return;
    this.relayState = status[1];
    this.linked = new Map();
    for (let off = 2; off + 33 <= status.length; off += 33) {
      this.linked.set(toHex(status.subarray(off, off + 32)), status[off + 32] === 1);
    }
    this.follow();
  }

  /** Bring the transport in line with who we want linked, for `keys` or everyone: wanted
   *  peers get an address, and others have theirs cleared. */
  sync(keys) {
    const mates = this.mates();
    const want = (key) => mates.has(key) || this.contacts.has(key);
    for (const key of keys ?? new Set([...this.wanted.keys(), ...mates, ...this.contacts.keys()])) {
      if (!want(key)) this.wanted.delete(key);
      else if (!this.wanted.has(key)) this.wanted.set(key, { silent: false, calling: false });
      this.teach(key);
    }
    this.follow();
  }

  /** Tell the transport how to reach `key`: the secret to present (a room we share with it,
   *  else its contact secret) and the relay to dial through. Unwanted keys, or any key
   *  while we're on no relay, get an empty destination, so the transport won't dial them. */
  teach(key) {
    const room = [...this.rooms.values()].find((r) => r.listed.has(key));
    const secret = room !== undefined ? room.secret : this.contacts.get(key);
    void this.netOp(new OpArgs("addr").blob(fromHex(key)).blob(secret ?? EMPTY)
      .text(this.relay && this.wanted.has(key) ? `relay+${this.relay.origin}` : ""));
  }

  /** React to a change in links, relay state or wanted peers (event-driven, no timers):
   *  dial wanted peers that aren't linked, unless they already went silent. */
  follow() {
    for (const [key, w] of this.wanted) {
      if (this.linked.has(key)) w.silent = false;
      else if (this.relay && this.relayState === 1 && !w.silent && !w.calling) void this.dial(key, w);
    }
    this.changed();
  }

  /** Dial an unlinked wanted peer. (If both sides dial, the transport keeps one link,
   *  §12.6.) A peer that doesn't answer, e.g. because we lack its contact secret, is marked
   *  `silent` and not redialed until it's called afresh, calls us, or rejoins a room. */
  async dial(key, w) {
    w.calling = true;
    const answer = await this.net(new OpArgs("dial").blob(fromHex(key)).u32(DIAL_MS)).catch(() => null);
    w.calling = false;
    if (answer?.[0] === 1 || this.linked.has(key)) return;
    w.silent = true;
    this.changed();
  }

  /** Reset `key` so the next sync dials it fresh (e.g. with a new contact secret). An
   *  in-flight dial would still use the old address, so the transport forgets it, unless the
   *  peer is linked, since forgetting closes the link. */
  callAfresh(key) {
    if (!this.linked.has(key)) void this.netOp(new OpArgs("forget").blob(fromHex(key)));
    this.wanted.delete(key);
  }

  /** Close links to peers in `before` that are no longer wanted. Only called after a user
   *  action (leaving a room, removing a contact); a peer that leaves hangs up itself. */
  hangUpUnwanted(before) {
    for (const key of before) {
      if (!this.wanted.has(key)) void this.netOp(new OpArgs("forget").blob(fromHex(key)));
    }
  }

  /** The ICE servers the transport uses toward `key`, so call connections use the same. */
  async ice(key) {
    try { return fromJson(await this.net(new OpArgs("ice").blob(fromHex(key)))); }
    catch { return []; }
  }

  // ── nicks ──────────────────────────────────────────────────────────────────

  /** The names app took something in. It may name a peer anew, and an app that could not take
   *  the context, as what it needed of that one was not there yet, is told it again. */
  heard() {
    void this.rename();
    this.changed();
  }

  /** Take what the names app says (`rename`). A nick that changed is news to the room list and
   *  the context. */
  async askNames() {
    let said;
    try { said = await this.names(); } catch { return; }
    const { nick, nicks, version } = said ? readNames(said, this.me) : { nick: "", nicks: new Map(), version: 0 };
    const same = nick === this.nick && nicks.size === this.nicks.size
      && [...nicks].every(([key, called]) => this.nicks.get(key) === called);
    if (same && version === this.namesVersion) return;
    Object.assign(this, { nick, nicks, namesVersion: version });
    if (!same) this.onRooms(false);
    this.changed();
  }

  // ── the relay and its rooms ────────────────────────────────────────────────

  /** Connect to the relay at `origin` (`ws[s]://<key>[.<secret>]@host[:port]`): register the transport, then join every room. Rooms travel on the
   *  transport's own relay link (`tell`). Resolves once registration succeeds or fails. */
  async joinRelay(origin) {
    const fresh = this.relay?.origin !== origin;
    if (fresh) {
      // Closing the old client reports its rooms' members as leaving.
      this.relay?.client.close();
      const client = roomClient({
        me: this.me,
        tell: async (bytes) => (await this.net(new OpArgs("tell").blob(bytes)))[0] === 1,
        send: (key, bytes) => this.tell(key, bytes),
        onMember: (room, key, present) => this.onMember(room, key, present),
        onMate: (room, key, present) => this.onMate(room, key, present),
        onRefused: (name) => {
          this.rooms.delete(name);
          this.onRefused(name);
          this.roomsChanged();
        },
      });
      this.relay = { origin, client };
      // Give contacts their address on this relay now; they're dialed once it registers.
      this.sync();
    }
    const { client } = this.relay;
    await this.net(new OpArgs("relay").text(origin));
    // Join rooms only after registering, since members will dial us as soon as we appear.
    if (fresh && this.relay?.client === client) {
      for (const name of this.rooms.keys()) await client.join(name);
    }
  }

  /** Leave the relay. Rooms are kept (empty) for the next connect, so links that only
   *  existed for a room close; linked contacts stay linked. */
  async leaveRelay() {
    if (!this.relay) return;
    const before = [...this.wanted.keys()];
    const { client } = this.relay;
    this.relay = null;
    // Closing reports every member as leaving (`onMember`); `sync` then clears addresses.
    client.close();
    this.sync();
    this.hangUpUnwanted(before);
    await this.netOp(new OpArgs("relay").text(""));
  }

  /** Hold a seat for room `name`, with its id and secret, and no members yet: false when it
   *  is already held. Nothing is told; `joinRoom` is the whole join. */
  async seatRoom(name) {
    if (this.rooms.has(name)) return false;
    const [id, secret] = await Promise.all([roomId(name), roomSecret(name)]);
    if (this.rooms.has(name)) return false;
    this.rooms.set(name, { id, secret, listed: new Set(), members: new Set() });
    return true;
  }

  /** Join room `name`, in addition to any others. */
  async joinRoom(name) {
    if (!(await this.seatRoom(name))) return;
    this.roomsChanged();
    await this.relay?.client.join(name);
  }

  /** Leave a room and hang up on peers we were only linked to because of it. */
  async leaveRoom(name) {
    if (!this.rooms.has(name)) return;
    const before = [...this.wanted.keys()];
    await this.relay?.client.leave(name);
    this.rooms.delete(name);
    this.roomsChanged();
    this.hangUpUnwanted(before);
  }

  /** The set of joined rooms changed: answer whoever holds one of their secrets, and
   *  recompute who is wanted. A relay seats a link in at most MAX_ROOM_SECRETS rooms, which
   *  is also as many as the transport takes. */
  roomsChanged() {
    const secrets = [...this.rooms.values()].slice(0, MAX_ROOM_SECRETS).map((r) => toHex(r.secret));
    void this.netOp(new OpArgs("secrets").blob(fromHex(secrets.join(""))));
    this.onRooms(true);
    this.sync();
  }

  /** The room client saw `key` join or leave `room`. A joiner is dialed afresh. */
  onMember(room, key, present) {
    const r = this.rooms.get(room);
    if (!r || key === this.me) return;
    if (present) { r.listed.add(key); this.wanted.delete(key); }
    else r.listed.delete(key);
    this.onRooms(false);
    this.sync([key]);
  }

  /** The room client says `key` became or stopped being a member of `room`. */
  onMate(room, key, present) {
    const r = this.rooms.get(room);
    if (!r) return;
    if (present) r.members.add(key); else r.members.delete(key);
    this.onRooms(false);
    this.changed();
  }

  /** A shell/v1 notice from `from`: whether it was the room client's. */
  onNotice(from, bytes) { return this.relay?.client.fromPeer(from, bytes) ?? false; }

  // ── contacts ───────────────────────────────────────────────────────────────

  /** Make `key` a contact (secret or null), so it stays linked regardless of rooms. */
  addContact(key, secret) {
    if (key === this.me) return;
    this.contacts.set(key, secret);
    this.sync([key]);
  }

  /** Stop `key` being a contact. */
  removeContact(key) {
    this.contacts.delete(key);
    this.sync([key]);
  }
}
