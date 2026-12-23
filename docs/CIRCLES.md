# Circles: shared members, joined only by asking

Circles keeps sets of members that other apps on a node can ask about: who is in a circle,
and by which keys. Nobody is in a circle without signing a request to join, a **knock**, which
a member accepts. The owner, and the admins it names, remove members by rank, with Matrix's
kick and ban, and a member leaves by kicking itself. Each circle is one threadstore thread
with a lane for each member who writes in it, so every member works out the same members from
the same signed posts.

## The model

- A **circle** has one owner and a name, and is named by its **circle id**: the id of the
  owner's first post, which starts the circle's thread and commits to the owner, so nobody
  else can start it. Its **code** is the circle id and a secret the owner lists, in hex, which
  a member gives whoever should ask to join. A code lets nobody in by itself, and the owner
  can make a new one, which voids the old.
- **Members are ids,** read through names: `keyOf(id, ref?)`, `idOf(peer key)` and
  `version()`. The ids are personas, which outlive lost and stolen keys, so a circle survives
  any member changing keys without anyone editing it. A member may have several devices, and is in
  with all of them. Everything circles hands on, and everything it is asked about, is a peer
  key: one of a member's current ones, or its **retired** keys.
- A **knock** is a joiner's signed request to join one circle, good for seven days. An
  **accept** is any member's post carrying a knock, which lets its joiner in. A knock accepted
  into a lane stays good as history after it expires; expiry bounds how long an unaccepted
  knock is kept or passed on. Every member sees every joiner who knocks while the knock is
  fresh, accepted or not: a member has to see a knock to judge it.
- **Ranks:** the owner's is highest, then the admins the owner names, then members. Removal is
  only from a higher rank to a lower one: admins remove members, the owner anyone. A **kick**
  puts someone out until they knock again and a member accepts. A **ban** keeps them out
  whatever anyone accepts, until an **unban** by its author or the owner. A member **leaves**
  by kicking itself. An admin is unmade first, since its removals count only while it ranks;
  the owner is the root and stays.
- A **writer** is anyone who has said something about the circle: the owner, with its list of
  admins, and any member who has accepted, kicked or banned someone. Each writer has one
  **lane** in the circle's thread, signed with the circle id as its context, so it cannot be
  served as another circle's and says nothing of the writer's other circles.
- A **local exclusion** is a node's own unsigned list of ids it will not serve, whatever any
  circle says.

```
   circle G: the writers' lanes in G
   owner's lane    list: name "G", admins A          accept X's knock
   admin A's lane  accept Y's knock                   kick Z
   member X's lane accept W's knock
   member Y's lane ban V        (no effect: a member ranks below V)

   members of G: the owner, A (named, and let in by a knock of its own), X, Y, W;
                 not Z (kicked by A, who ranks above Z), until Z knocks again and a member accepts
```

**Nothing is shared-writable.** Every lane has one writer, so nothing can fork, and two admins
cannot remove each other, so there is no conflict between equals to settle. Who is in is a
function of what the lanes hold, by a fixed rule, so there is nothing to merge.

**A node enforces only its own view.** Nothing anyone signs can make a node serve or store for
someone, so a circle is advice each node follows, and a node's local exclusions win on that
node.

**It is Matrix's room membership without its state resolution.** Knock, kick, ban, unban and
removal only from a higher power level are Matrix's. Matrix orders events in a graph and
resolves concurrent changes over it; circles has no order to resolve. Each rule looks only at
what posts say and the ranks now, and where order matters a post names what it overrides: a
kick the knocks it voids, an unban the ban it lifts.

**Out of scope:**

- **Encryption.** Circles say who is in, not what they can decrypt. A removed member keeps
  what it already holds.
- **What members say.** A circle's conversation belongs to the app members use; circles tells
  it who is in.
- **Decentralized authority.** The owner is the root, and it is a persona, so it stays the
  owner when its keys change. A circle whose owner's persona is lost for good, phrase and
  all, is frozen. Nobody hands a circle on: its id commits to its owner.
- **Hiding who is in two circles.** An id is the same in every circle it is in.

## Posts

All are in the circle's thread, each in its writer's lane:

```
list     owner only: the circle's name, and the admins it names. Its parent is the list it
         replaces, and the last of the chain counts.
         [3][name length u8][name utf8][admins u16][id ..][secret 16]
accept   any member: a knock, carried whole.      [knock]
kick     [target id 32][n u16][knock id 32 ..][m u16][target's accept post id 32 ..]
ban      the same as a kick
unban    [n u16][knock id 32 ..]; its parent is the ban's link (author id ‖ post id)

knock    [3][circle id 32][joiner id 32][ref 8][expires u32][nonce 16][proof 32],
         then a hybrid signature, by the joiner's key `ref` names, over "circles-knock-v3\0" ‖
         those 125 bytes. Its id is SHA-256 of the 125 bytes. `expires` is Unix seconds, at most
         seven days ahead when signed. `proof` is H("circles-code-v1\0" ‖ secret ‖ joiner
         id). A new knock has a new nonce, so a knock made after a kick is not the knock the
         kick voided.

code     the circle id and the secret of the owner's newest list, 48 bytes, in hex
```

- **A kick or ban names the knocks it voids**, every accepted knock of the target its author
  holds. A knock accepted after it, or one its author had not seen, is not voided: someone
  kicked comes back by asking again.
- **A kick or ban keeps the target's own accepts.** It lists them, so whom the target let in
  stays in. An accept by someone out counts only if a removal of its writer kept it.
- **An unban names the ban it lifts, and voids the target's knocks.** A ban lifted still voids
  the knocks it named, and the unban every other knock of the target its author holds, such
  as one a member accepted while the ban stood. So the one banned is out until it knocks
  again, as after a kick, and as Matrix's unban leaves a user out.
- **A knock expires.** Members keep, accept and hand on a knock only while its `expires` is
  ahead, by at most a week; a joiner drops its own once it expires, and may knock again. A
  knock accepted counts for good, so whom it let in stays in.
- **A knock proves the code.** Members keep, accept and hand on a knock only while its proof
  matches the secret of the owner's newest list. The owner makes a new code by listing a new
  secret, which voids the old code and every knock waiting with it. The proof binds the
  joiner's id, so a peer that sees a knock cannot reuse it for an id of its own. An accepted
  knock's proof is history: a new code lets nobody out.
- **A member keeps one knock a joiner, and at most 32 a circle.** Of two knocks of one joiner
  it keeps the one that lasts longer; once 32 wait, a new joiner's is refused until one is
  accepted or expires, or a new code voids them. All of that is checked before the joiner's
  log is fetched and its signature checked.
- **Posts need no signatures of their own.** The writer's signed root covers them. A knock is
  signed because it travels in another writer's lane, and between members.

## The membership rule

Ranks are the owner's 2, an admin's 1, and a member's 0. Then:

```
admins      the ids the owner's newest list names that are in, judging the owner's own
            kicks and bans alone. So whether one is an admin never hangs on another admin.

counts      a kick or ban, when its author ranks above its target;
            a kick of its own author, a leave, unless the owner's;
            an unban, when it is by the ban's author, or by a higher rank.

in(x)  =    x is the owner                                                     → in
            x has a knock a key of its own signed for this circle, accepted by a writer
              who is in, or whose removal kept that accept, and no kick or ban that
              counts voids that knock                                          → in, unless
            a ban of x counts and no unban that counts lifts it                → out
            otherwise                                                          → out
then, on each node:
            x ∈ this node's local exclusions                                    → out
```

In is computed from the owner outward until nothing changes. The admins are members.

| Problem | Answer |
| --- | --- |
| Who can let someone in? | Any member, by accepting that someone's own knock. |
| Can anyone be added without asking? | No. Every member but the owner is in by a knock they signed. An owner naming as admin someone who never knocked names nobody. |
| Who can remove? | From a higher rank only: admins remove members, the owner anyone. |
| Two admins remove each other | Not possible: they rank equally. An admin who wants another gone asks the owner. |
| A kicked member asks again | A member accepts the new knock, and they are back. An admin kicks again if it must. |
| A banned member asks again | Members see the knock marked banned, and accepting it changes nothing until the ban is lifted. |
| A member who let others in is removed | Those they let in stay: the removal kept their accepts. |
| A member leaves | It kicks itself, and is out until a member accepts a new knock. As with a kick, a knock it made earlier that a member still holds, unaccepted, lets it back in if accepted. |
| An admin is unmade | Its kicks and bans keep standing: the owner makes them again as its own when it unmakes the admin. A ban it had lifted becomes a kick, so whoever it banned still has to ask. An admin the owner kicks loses its removals with its rank; to keep them, the owner unmakes it first. |
| The owner's key is stolen | The thief can post until the owner retires the key and nodes learn of it. They then refuse anything new it signs. What it signed before stays until a new key takes its place, and leaves out what the thief did. A node that has not yet learned still takes it. |
| A stale lane is served | Ignored: a shorter lane, or an older root, replaces nothing. |
| A writer signs two lanes of one length | A fork. A node keeps the one it saw first and refuses the other. |

## When a writer's key changes

**A new key posts nothing until its user confirms what was found** (PERSONA.md, The cutover).
Then its new node starts a tree in the circle under the new key, with the posts they kept signed
again, even with no new one, and tells the members. What they leave out, a thief's, no longer
counts: someone let in by it is out. Once a node knows that a key is retired, it refuses a new
tree, post or knock it signs, the writer's own new node too. An owner's new node knows its circle
again once its user has confirmed.

**A lost device first gets its lane back** from the circle's members before it writes: circles
syncs a circle before it changes anything in it. So a change also goes by what another of the
writer's devices posted, and does not undo it.

**Members do nothing when a member's key changes,** or it adds a device. A knock names an id and,
by its `ref`, the key that signed it, and is checked against the key `keyOf` gives for that, so
one already accepted stays good once the key is retired. A new knock signed by a retired key is
refused.
`isMember` answers for the new key as soon as the names know of it. The old key becomes a
retired key of that member.

## Sync

**Circle lanes travel by threadstore's requests,** and their bodies as blobs. Each verifies on
its own: posts against their lane's top, the top against a signed root, the root against the
key `keyOf` gives for its `ref`, and a body against the hash its post names. So any member
holding them can serve them. Every node keeps its circles whole, every lane from its start,
since who is in depends on every post.

| Request | Answer | Who may ask |
| --- | --- | --- |
| threadstore's `READ`, `LIST` and `OLDER` on a circle's lanes, and blobstore's `BLOBS` for their bodies | as in threadstore and blobstore | members of that circle only, judged on the key the transport authenticated |
| a push, one-way | the circle's thread has something new | sent to that circle's members, and to whom an accept lets in |
| a knock, one-way: `{ knock }` | kept for the view by a member of the circle, when it is fresh and from its joiner or a member | sent by the joiner, and by a member asked for the knocks it holds |
| a knock ask, one-way: `{ knocks: [knock id hex] }` | the knocks held for each circle both are in, but those named, as knocks | sent to each peer linked, after catching up with it, naming the knocks held |

**A node catches up by asking what it may read.** When it links to a peer, it asks which lanes
it may read, in every context, and syncs each circle where the peer's log or a lane of it goes
further than what it holds, or it holds none. A circle with nothing new costs no request. A
circle it does not know is synced too, and taken if the rule puts this node in it, which only
a knock of its own can do. That is tried with each peer, as a key it goes by may have been missing.

**Joining:**

1. A member gives the joiner the circle's code, by whatever channel they share.
2. The joiner's node signs a knock and sends it to every peer it is linked to, to each it
   links to later, and to all again when the joiner refreshes, until it is in or the knock
   expires. A member keeps the knock, if it is fresh, proves the code, and comes from the
   joiner or a member, and shows it in its view. A node linking to a peer asks it for the
   knocks it holds for circles both are in, so a knock left with a keeper reaches a member
   that comes online later. Any other peer drops it, and so does a member that holds the
   joiner in already.
3. Any member accepts it: an accept post in that member's lane, pushed to the members linked
   and to the joiner.
4. The joiner, pushed a circle it does not know, asks that peer which lanes it may read, which
   now include the circle's, syncs them, finds its own knock accepted, and takes the circle.

**A removed member is not told.** It may no longer read the circle's lanes, so it learns of a
kick only by being served nothing new, and may go on believing it is a member. That changes
nothing, because every other node enforces membership on its own. It may knock again whenever
it likes; a member that holds it in drops the knock.

**A member that lost everything learns its circles again by asking.** It still has its key: a
browser keeps it, and a new device boots from the persona's phrase. It needs a surviving
witness, a linked peer or keeper that holds the circle's lanes: on linking to one it asks
which lanes it may read, as above. The peer answers on the key the transport
authenticated, so it lists the circles the asker is in and nothing else, and the asker says
nothing of which it is after. The record of the asker's consent comes back with the lanes:
its own knock, in the lane of whoever accepted it.

**An always-on member keeps a circle available.** A member that stores, joined as anyone is,
holds every writer's lane and hands them back to a member that lost everything, even with no
other member online.

## Storage

In the app's own `fs` scope, beside threadstore's keys (`t.`, `d.`) for the
lanes and blobstore's (`x.`, `xc.`, `xu.`) for their bodies:

| Key | |
| --- | --- |
| `c.<circle>` | the circle's owner id: a circle this node is in, or was |
| `j.<circle>` | this node's own knock, while it waits to be accepted |
| `k.<circle>.<knock id>` | `[joiner's key 32][knock]`: a knock a peer sent, while it waits for an accept |
| `e.<id>` | a local exclusion |

## The service

Other apps ask at `onApp`, in JSON with ids and keys in hex. Reads only:

| Call | Answer |
| --- | --- |
| `circles(caughtUp?)` | the circles this node is in: owner, id and name; with `caughtUp`, once the peers just linked have been asked for theirs |
| `members(circle)` | each member's id, current peer keys, one for each of its devices, and retired peer keys, after local exclusions |
| `isMember(circle, peer key)` | whether this is a current peer key of a member |
| `version()` | a count that moves whenever any circle's members change on this node, or the names' `version()` moves; it starts anywhere when circles starts |

An app that only takes sets of keys has them from `members`, and takes them again whenever
`version()` has moved.

**Changes are the circles app's own.** Creating a circle, knocking, accepting, kicking,
banning and naming admins happen at `onHost`, from its view or the operator. No app call
reaches them.

## On seedkernel and seedshell

| Need | seedkernel / seedshell |
| --- | --- |
| Sign roots and knocks | `identity/sign-hybrid` under the circles app's scope |
| Verify roots and knocks | `identity/verify-hybrid` under the same scope, with the key from `keyOf` |
| Post ids, knock ids | `crypto/sha256` |
| Storage | `fs/*`, scoped to the app |
| Requests, pushes and knocks | a `circles` protocol the bundle claims, answered at `onPeer` |
| Names | the `persona` service, at `onApp` |
| The service | a `circles` service the bundle claims, answered at `onApp` |
| Managing circles | the circles view, through `onHost` |

The bundle needs `identity`, `fs` and `_net`, all of which seedshell grants, and a node running
it also runs the persona bundle.

## Open questions

- **Telling a removed member.** A kick takes away the target's right to read the circle's
  lanes, so it never sees the kick and may go on believing it is in. Matrix tells a kicked
  user; here, what tells one has to stand outside the lanes. A way to do it:
  1. **Self-verifying removals.** A kick or ban post carries its author's own signature over
     the circle id and the post's body, as a knock does (3.4 KB, and removals are rare). The
     target checks it against its own stale copy: the signature is of a key of the remover's,
     the remover outranks it there, and it voids the target's own knock. Only someone that
     copy says outranks it can sign one that passes.
  2. **The target asks.** When a peer its copy says is a member lets it read nothing of a
     circle it holds, its node asks that peer, as itself, whether it is out. A member answers
     with the signed removal naming the asker, and an unban once a ban is lifted, or with
     nothing. The asker names only a circle it was in, and the answer is only about the asker.
  3. **Optionally, a notice at once.** A target linked when it is removed is sent the signed
     removal there and then, instead of on its next link.

  What it leaves open: a removal the target was told of can stop counting later (its author
  unmade as an admin), which the target cannot see. That is harmless: it knocks, a member that
  holds it in drops the knock, and its next sync, which members still serve it, shows it in.
- **Knowing the circle is caught up.** A node cannot tell whether it holds the newest of every
  lane, or how many members it has checked with. [CIRCLE-STATE](CIRCLE-STATE.md) is the
  design for it, not built: one hash over all the members' trees, which makes the circle a
  small blockchain that needs no consensus.
- **Declining a knock.** A knock no one accepts expires, but a member has no way to decline
  one that others see, and that declining is not a ban: until it expires it waits, and takes
  one of the circle's 32 places.
