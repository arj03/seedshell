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
- **Ranks:** the owner's is highest, then the admins, whom the owner makes, then members. Removal
  is only from a higher rank to a lower one: admins remove members, the owner anyone.
- **A kick** puts someone out until a member accepts another knock of theirs. **A ban** keeps them
  out whatever anyone accepts, until an admin or the owner lifts it. A member **leaves** by kicking
  itself.
- **Every change names those before it about the same person:** an accept, a kick, a ban, and the
  owner making or unmaking an admin. So each person has a **chain**, and its end says whether they
  are in, and an admin.

Here Ann owns the circle "garden", and Bob is an admin:

```
   Ann's lane      list: "garden"          accept Bob's and Carol's knocks     make Bob an admin
   Bob's lane      accept Dan's knock      kick Eve
   Carol's lane    accept Eve's knock
   Dan's lane      ban Carol               (no effect: Dan does not rank above Carol)

   in:             Ann, Bob, Carol, Dan
   out:            Eve, until she knocks again and a member accepts
```

Once Dan has done that, Eve's chain is `accept, by Carol ◄── kick, by Bob ◄── accept, by Dan`.

**Of two changes made at once, the removal wins.** Had Ann kicked Eve just as Dan accepted her,
neither would name the other, and Eve would be out until a member accepted her again. **And the
owner's word wins over an admin's:** had Bob banned Carol just as Ann made her an admin, that ban
would never count.

**There is nothing to merge.** Each member writes only in lanes of its own, one for each device it
writes from. Two admins cannot remove each other, so there is no conflict between equals to settle:
one who wants another gone asks the owner. Who is in follows from the posts a node holds, by a
fixed rule, and not from when they came or what time they give.

**A node enforces only its own view.** Nothing anyone signs can make a node serve or store for
someone, so a circle is advice each node follows. A node can also keep **local exclusions**, ids it
serves nothing to whatever any circle says.

**It is Matrix's room membership without its state resolution.** Knock, kick, ban, unban and
removal only from a higher power level are Matrix's. Matrix orders events in a graph and
resolves concurrent changes over it; circles has no order to resolve, as each change names the one
it comes after.

**What members say** belongs to the apps that ask who is in. An id is the same in every circle, so
someone in two circles can be recognised in both.

## Joining

1. A member gives Eve the circle's **code**, by whatever channel they share. It is the circle id and
   a secret that the owner lists.
2. Her node signs a knock and sends it to every peer it is linked to, to each it links to later, and
   to all again when she refreshes, until she is in or the knock expires. A member first reads the
   circle from whoever sent it, as they may just have said that she is out. Then it keeps the knock
   and shows it in its view, or drops it if it holds her in already. Any other peer drops it.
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

- **A knock lets its joiner in once.** So someone kicked comes back by asking again, and a member
  can also accept a knock of theirs that was still waiting.
- **A ban is lifted by a kick after it,** by any admin or the owner. That lets nobody back in by
  itself, as Matrix's unban does not. As long as a ban stands, the view marks a knock of theirs as
  banned and does not accept it.
- **A kick or ban keeps those the target let in,** by naming the target's own accepts: had Bob
  kicked Carol, whom she let in would stay. Unless a removal names it, an accept by someone out
  counts for nothing. Whom a member let in also stays as it leaves.
- **Removing an admin moves nobody else.** As Ann kicks Bob, or only unmakes him, she says in her
  own name where each stands whom he last kicked, banned or lifted a ban of, all under one
  signature. So Eve stays out, and Bob, if let in again, is a plain member. A kick of his that Ann
  had not seen counts for nothing, also once she makes him an admin again: an admin's kick or ban
  names the word of Ann's that made him one, and shows by that which time it is from. An admin
  that wants to leave has to be unmade first.
- **The one removed is not told.** It may no longer read the circle's lanes, so it is served nothing
  new, and may go on believing it is a member. That changes nothing, because every other node
  enforces membership on its own. It may knock again whenever it likes, and a member that holds it
  in drops the knock.

## The membership rule

Before and after are along the chain. The admins are those whom the owner's last word about them
made one. Then:

```
counts      a kick or ban of the owner's;
            an admin's, of a member, when it comes after the owner's last word about them, and
              names the owner's last word about the admin, which made them one;
            an accept, when its knock was signed for this circle by a key of the joiner's, and its
              writer is in, or has left, or the last kick or ban of them names this accept.

x           is the owner                                                           → in
            has a ban as the last kick or ban of them that counts, and no
              word of the owner's after it                                         → banned
            has an accept that counts, and one after each kick, ban and leave,
              by a knock that no accept before those has                           → in
            the same, but for a leave                                              → has left
            otherwise                                                              → out
then, on each node:
            x ∈ this node's local exclusions                                       → out
```

Which kicks and bans count follows from the owner's word alone. Who is in is then computed from the
owner outward until nothing changes.

The rule is a file of its own, `assembly/circles-app/rule.js`, which goes by the posts alone: it asks
nobody and waits for nothing. `test/circles-rule.test.mjs` holds that file against the rule above,
written out a second time: on every history of a few steps that a few people can make, the owner on
two devices, and on long ones at random, with an attacker who signs anything.

## Posts

All are in the circle's thread, each in its writer's lane, signed with the circle id as its context,
so it cannot be served as another circle's:

```
list     kind 0, owner only: the circle's name. Its parent is the list it replaces, and the last
         counts.  [4][name length u8][name utf8][secret 16]
accept   kind 1, any member: a knock, carried whole.  [knock][change id 32 ..]
kick     kind 2  [target id 32][n u16][change id 32 ..][m u16][target's accept post id 32 ..]
ban      kind 3, the same as a kick
make     kind 4, and unmake, 5, owner only: the same as a kick, but naming no accepts

knock    [3][circle id 32][joiner id 32][ref 8][expires u32][nonce 16][proof 32],
         then a hybrid signature, by the joiner's key `ref` names, over "circles-knock-v3\0" ‖
         those 125 bytes. Its id is SHA-256 of the 125 bytes. `expires` is Unix seconds, at most
         seven days ahead when signed. `proof` is H("circles-code-v1\0" ‖ secret ‖ joiner
         id). A new knock has a new nonce, as each lets its joiner in once.

code     the circle id and the secret of the owner's newest list, 48 bytes, in hex
```

The changes named are the owner's last word about the person, the last kicks and bans, and the last
accepts and leaves, in that order and 64 at most. Before those, an admin names the owner's last word
about themselves.

Posts need no signatures of their own, as the writer's signed root covers them. A knock is signed
because it travels in another writer's lane, and between members.

## When a writer's key changes

**A retired device's posts count up to where its user says** (PERSONA.md, Several devices). What is
cut, a thief's, no longer counts: someone let in by it is out. Where a cut takes a post out of the
middle of a chain, a knock from before it can be accepted once more.

**Before it changes anything in a circle, a node syncs it.** So a device that lost its lane gets it
back first, and a change goes by what the writer's other devices posted, and does not undo it.

**Members do nothing when a member's key changes,** or it adds a device. A knock names an id and,
by its `ref`, the key that signed it, and is checked against the key `keyOf` gives for that. The old
key becomes a retired key of that member, and a new knock, post or tree it signs is refused.

## Threat model

**Whoever has the code** can ask, and no more. With many ids they can fill the 32 places, until the
owner makes a new code.

**A member** can let in anyone who asks, and still can once it has left, until an admin kicks it.
Those stay when it is removed, so each has to be removed too.

**A thief with a member's key,** or the owner's, can post as them until the key is retired and each
node learns of it. What it signed is undone as the key is retired from where it was stolen.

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

**What is missing is said, and asked for.** A post whose text, or whose joiner's key, is not here
yet is left out of who is in, and the view says that some of the circle is missing, as that may
change it. Each member is asked for what is missing as the circle is read from it. Nothing waits for
that: a kick or an accept goes by what is here, as it would had the post itself not come yet.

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
| `circles()` | the circles this node is in: owner, id and name |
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
     the remover outranks it there, and it comes after the target's last accept. Only someone
     that copy says outranks it can sign one that passes.
  2. **The target asks.** When a peer its copy says is a member lets it read nothing of a
     circle it holds, its node asks that peer, as itself, whether it is out. A member answers
     with the signed removal naming the asker, and what lifted it if it was a ban, or with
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
