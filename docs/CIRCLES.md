# Circles: shared members, joined only by asking

Circles keeps sets of members that other apps on a node can ask about: who is in a circle,
and by which keys. Nobody is in a circle without signing a request to join, a **knock**, which
a member accepts. The owner, and the admins it names, remove members by rank, with Matrix's
kick and ban, and a member leaves by kicking itself. Each circle is one threadstore thread
with a lane for each member who writes in it, so every member works out the same members from
the same signed posts.

A circle says who is in, not what they can decrypt: nothing is encrypted, and someone removed keeps
what they already have. They are not told that they were removed, either. An owner cannot hand a
circle on, so if the owner's persona is lost for good, phrase and all, the circle keeps the admins
and the code it has.

## The model

- **A circle** has one owner and a name. Its **circle id** is the id of the owner's first post,
  which starts the circle's thread and commits to the owner, so nobody else can start it.
- **A member is a persona** (PERSONA.md). It is in with all of its devices, and stays in when its
  keys change, without anyone editing the circle.
- **A knock** is a joiner's signed request to join one circle. **An accept** is any member's post
  carrying a knock, which lets its joiner in.
- **Ranks:** the owner's is highest, then the admins the owner names, then members. Removal is
  only from a higher rank to a lower one: admins remove members, the owner anyone.
- **A kick** puts someone out until a member accepts another knock of theirs. **A ban** keeps them
  out whatever anyone accepts, until an **unban** by its author or the owner. A member **leaves** by
  kicking itself.

Here Ann owns the circle "garden", and Bob is an admin:

```
   Ann's lane      list: "garden", admins Bob     accept Bob's knock     accept Carol's knock
   Bob's lane      accept Dan's knock             kick Eve
   Carol's lane    accept Eve's knock
   Dan's lane      ban Carol                      (no effect: Dan does not rank above Carol)

   in:             Ann, Bob, Carol, Dan
   out:            Eve, until she knocks again and a member accepts
```

**There is nothing to merge.** Each member writes only in lanes of its own, one for each device it
writes from. Two admins cannot remove each other, so there is no conflict between equals to settle:
one who wants another gone asks the owner. Who is in follows from the posts by a fixed rule.

**A node enforces only its own view.** Nothing anyone signs can make a node serve or store for
someone, so a circle is advice each node follows. A node can also keep **local exclusions**, ids it
serves nothing to whatever any circle says.

**It is Matrix's room membership without its state resolution.** Knock, kick, ban, unban and
removal only from a higher power level are Matrix's. Matrix orders events in a graph and
resolves concurrent changes over it; circles has no order to resolve. Each rule looks only at
what posts say and the ranks now, and where order matters a post names what it overrides: a
kick the knocks it voids, an unban the ban it lifts.

**What members say** belongs to the apps that ask who is in. An id is the same in every circle, so
someone in two circles can be recognised in both.

## Joining

1. A member gives Eve the circle's **code**, by whatever channel they share. It is the circle id and
   a secret that the owner lists.
2. Her node signs a knock and sends it to every peer it is linked to, to each it links to later, and
   to all again when she refreshes, until she is in or the knock expires. A member keeps it and
   shows it in its view. Any other peer drops it, and so does a member that holds her in already.
3. Any member accepts it: a post in that member's lane, pushed to the members linked and to Eve.
4. Her node, pushed a circle it does not know, asks that peer which lanes it may read, syncs them,
   finds its own knock accepted, and takes the circle.

- **Nobody is added without asking.** Every member but the owner is in by a knock they signed,
  admins too. The record of it is in the lane of whoever accepted.
- **A code lets nobody in by itself.** A knock proves that its joiner has the code, by a hash of the
  secret and the joiner's id, so a peer that sees a knock cannot reuse it for an id of its own. The
  owner can make a new code, which voids the old one and every knock waiting with it.
- **A knock waits for seven days at most.** One accepted counts for good, also once it has expired,
  the code has changed or its key is retired.
- **A knock reaches members that come later.** A node linking to a peer asks for the knocks it holds
  for circles both are in, so one left with a keeper is passed on. Every member may see who asked,
  accepted or not: a member has to see a knock to judge it.
- **A member keeps one knock a joiner, and at most 32 a circle.** Of two knocks of one joiner
  it keeps the one that lasts longer. Once 32 wait, a new joiner's is refused until one is
  accepted or expires, or a new code voids them. All of that is checked before the joiner's
  keys are fetched and its signature checked.

## Removing

- **A kick or ban names the knocks it voids:** every accepted knock of the target its author holds.
  So someone kicked comes back by asking again, and a member can also accept a knock of theirs that
  was still waiting.
- **It keeps those the target let in,** by naming the target's own accepts: had Bob kicked Carol,
  whom she let in would stay. Unless a removal names it, an accept by someone out counts for
  nothing.
- **An unban lets nobody back in by itself,** as Matrix's does not. It names the ban it lifts, and
  voids the target's accepted knocks as a kick does, also one accepted while the ban stood. As long
  as a ban stands, the view marks a knock of theirs as banned and does not accept it.
- **An admin's removals count only while it is an admin.** If Ann kicked Bob, Eve would be back in.
  So the owner unmakes an admin first, which makes its kicks and bans again as the owner's own. A
  ban it had lifted becomes a kick, so whoever it banned still has to ask. An admin that wants to
  leave has to be unmade first too.
- **The one removed is not told.** It may no longer read the circle's lanes, so it is served nothing
  new, and may go on believing it is a member. That changes nothing, because every other node
  enforces membership on its own. It may knock again whenever it likes, and a member that holds it
  in drops the knock.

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

In is computed from the owner outward until nothing changes. An admin named who never knocked is
nobody.

## Posts

All are in the circle's thread, each in its writer's lane, signed with the circle id as its context,
so it cannot be served as another circle's:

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
         id). A new knock has a new nonce, so that a kick does not void it.

code     the circle id and the secret of the owner's newest list, 48 bytes, in hex
```

Posts need no signatures of their own, as the writer's signed root covers them. A knock is signed
because it travels in another writer's lane, and between members.

## When a writer's key changes

**A new key posts nothing until its user confirms what was found** (PERSONA.md, The cutover).
Then its new node starts a tree in the circle under the new key, with the posts they kept signed
again, and tells the members. What they leave out, a thief's, no longer counts: someone let in by it
is out. An owner's new node knows its circle again only then.

**Before it changes anything in a circle, a node syncs it.** So a device that lost its lane gets it
back first, and a change goes by what the writer's other devices posted, and does not undo it.

**Members do nothing when a member's key changes,** or it adds a device. A knock names an id and,
by its `ref`, the key that signed it, and is checked against the key `keyOf` gives for that. The old
key becomes a retired key of that member, and a new knock, post or tree it signs is refused.

## Threat model

**Whoever has the code** can ask, and no more. With many ids they can fill the 32 places, until the
owner makes a new code.

**A member** can let in anyone who asks. Those stay when it is removed, so each has to be removed
too.

**A thief with a member's key,** or the owner's, can post as them until the key is retired and each
node learns of it. What it signed before stays until a new key takes its place and leaves that out.

**A peer** can withhold what it has, and nothing else: a shorter lane or an older root replaces
nothing. But a node cannot tell whether it has the newest of everyone's ([Open
questions](#open-questions)).

**A writer who signs two histories under one key** splits the circle's view. Each node keeps the one
it saw first and refuses the other, so members may not agree on who is in until the writer picks one
under a new key.

## Sync

**Circle lanes travel by threadstore's requests,** and their bodies as blobs. Each verifies on
its own: posts against their lane's link, the link against a signed root, the root against the
key `keyOf` gives for its `ref`, and a body against the hash its post names. So any member
holding them can serve them. Every node keeps its circles whole, every lane from its start,
since who is in depends on every post.

| Request | Answer | Who may ask |
| --- | --- | --- |
| threadstore's `READ`, `LIST` and `OLDER` on a circle's lanes, and blobstore's `BLOBS` for their bodies | as in threadstore and blobstore | members of that circle only, judged on the key the transport authenticated |
| a push, one-way | the circle's thread has something new | sent to that circle's members, and to whom an accept lets in |
| a knock, one-way: `{ knock }` | kept for the view by a member of the circle | sent by the joiner, and by a member asked for the knocks it holds |
| a knock ask, one-way: `{ knocks: [knock id hex] }` | the knocks held for each circle both are in, but those named, as knocks | sent to each peer linked, after catching up with it, naming the knocks held |

**A node catches up by asking what it may read.** When it links to a peer, it asks which lanes
it may read, in every context, and syncs each circle where the peer's log or a lane of it goes
further than what it holds, or it holds none. A circle with nothing new costs no request. A
circle it does not know is synced too, and taken if the rule puts this node in it, which only
a knock of its own can do.

**A member that lost everything learns its circles again** the same way. It still has its key: a
browser keeps it, and a new device boots from the persona's phrase. It needs one linked peer or
keeper that holds the circle's lanes. The peer answers on the key the transport authenticated, so it
lists the circles the asker is in and nothing else. A keeper, a member that stores, can do it with
no other member online.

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
| `isMember(circle, peer key)` | whether the persona that has this peer key in use is a member |
| `version()` | a count that moves whenever any circle's members change on this node, or the names' `version()` moves; it starts anywhere when circles starts |

An app that only takes sets of keys has them from `members`, and takes them again whenever
`version()` has moved. **Changes are the circles app's own,** from its view or the operator: no app
call reaches them.

The bundle needs `identity`, `fs`, `_net` and the `persona` service, so a node running it also runs
the persona bundle.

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
