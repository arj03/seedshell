# The circle's state: its members' trees as a small blockchain

**Designed, not built.** This says what it would be, what threadstore would need for it, and
what trying part of it showed. Nothing in the code depends on it.

The forum already keeps a signed tree of each member's posts in a space (THREADSTORE.md).
Where the space is a circle, this adds one hash over all the members' trees: **the circle's
state**. A room has none, since it has no fixed members.

If two members have the same hash, they know of the same posts. If not, one of them is missing
something, or somebody has signed two histories. The trees are signed already, so the hash
needs no signature.

Today a node cannot tell whether it is behind, or how many of the members it has checked with.
That matters most after a restore: Persona shows which peers have the same of your own posts
(PERSONA.md), but not how many of the circle's members that is.

## A head

A **head** names one tree and says how far it goes, in 72 bytes:

```
author 32 | ref u32 | count u32 | top 32
```

The count is the number of updates in the tree's log, and the top is the hash that commits to
all of them. A head can be kept and passed on without a post or an update, so a node can keep
one for every tree it has heard of, those it does not follow or cannot reach among them:

| Trees | Heads alone | With each signed root, 3,485 B |
| --- | --- | --- |
| 1,000 | 72 KB | 3.5 MB |
| 100,000 | 7.2 MB | 349 MB |
| 1,000,000 | 72 MB | 3.5 GB |

**Comparing two heads of one tree** gives one of four answers:

| Their head | Meaning |
| --- | --- |
| Same count, same top | the same history |
| Same count, another top | a fork: one key signed two histories |
| Higher count | you are behind, or on another branch |
| Lower count | they are behind, or on another branch |

Whoever is ahead can settle the last two, where its log reaches back to the lower count: it
works out its own top there, from the nodes its log keeps, and compares.

**The limit:** a head can show that you do not have the latest, never that you do. Nobody can
rule out a newer one they have not seen. The more places heads travel, the smaller the gap.

## The state

Take the head of every member's tree, sort them by author and ref, and hash them into one, the
way a log's items make its top (THREADSTORE.md, The model). That Merkle root is the state.

```
   Ann's tree    a1 ── a2 ── a3 ── a4        head: Ann, 4, top
   Bob's tree    b1 ── b2                    head: Bob, 2, top
   Carol's tree  c1 ── c2 ── c3              head: Carol, 3, top
                                                   │
                                  sorted, and hashed into one top
                                                   │
                                      the circle's state, 32 bytes
```

- **Every tree of a member that counts is in it:** one, but for a key that could not start over
  (THREADSTORE.md). A member who has written nothing has no tree, and no row.
- **Members converge on it.** Who is in follows from the lanes by a fixed rule (CIRCLES.md),
  so members who hold the same lanes work out the same members, and the same state.
- **A fork comes to light by itself.** An author can show two groups two histories only until
  members of both compare heads, and the author's own two signed roots are then the proof.
- **Showing one head is cheap.** In a circle of 100 trees the whole list is 7.2 KB, and the
  path from one head to the state is 224 bytes.
- **States differ for a while all the time,** whenever a post is on its way. Only two that go
  on differing, once both have read from each other, say that something is wrong.

**It takes the members from before local exclusions,** which are each node's own and would
make every state its own. Circles applies them last, and its `members` call answers after
them, so the forum would need the list from before.

**Circles and the forum each have a state.** They keep separate stores, and a circle's trees
in one are not those in the other.

### What makes it a blockchain

It does what a blockchain is good at: everyone can tell where the end is, and nobody can
change what was signed without it showing. It needs **no mining, no consensus and no global
order**, because each log has one writer. Members never have to agree on whose post came
first; they only have to learn each other's heads.

The known structure nearest to it is the
[blocklace](https://arxiv.org/abs/2402.08068) (Almeida and Shapiro, 2024), a blockchain made
partially ordered, where a block may point to any number of earlier ones. It suits a known
set of members, which a circle has.

**Compared alone, the state is a checksum, and nothing signs that a member saw it.** It
becomes a chain once members write it down: a member adds the state it has seen to its own
tree, as an ordinary update with a reserved thread id, count 0 and the state as its top. With
the member's next post that is 68 bytes and no signature more. Each tree then commits to how
far its author had seen every other, so the trees are tied together, and a member cannot
later claim not to have seen something. Nothing else here depends on that, so it can wait.

**Replies do some of it already.** A reply names the post it answers by author and id, and
the replier's root signs it, so it confirms that post and the chain of replies above it, and
where its author has forked, which branch the replier follows. It does not confirm the rest
of the author's tree: a post's id covers neither the posts before it nor its place in the log.

### What it does not do

- **Choose between the branches of a fork.** It shows that there are two.
- **Show a head nobody has passed on.**
- **Work in a room,** which has no fixed members. There, heads could only pass between peers.

## No new signatures

**An unsigned head is a hint, and a hint is enough to act on.** If it says 9 and you hold 6,
you ask for more. Nothing is taken without the signed root, so a false head costs a wasted
request and no more.

**A false head must not hide a true one.** A node that kept only the highest count it was told
would be stuck for good on one lie of 999. So an unsigned head is kept with who said it, one
for each source.

**The signed root is the proof,** where one is needed: it shows that a head is real, and two
that conflict prove a fork. The state needs none of its own, as it is worked out from heads
whose authors have signed them. Two states that differ say only "we have seen different
things", and comparing the heads settles the rest.

**Heads stay inside the circle.** They go only to who may read it, and the relay forwards
ciphertext and learns nothing of trees.

## Who holds heads

Every member holds the circle's heads, and keepers see to it that someone online has them. A
**light keeper** would be a new role: a member that keeps heads and signed roots, and no posts.

| Holder | Keeps of a tree | Can | Cannot |
| --- | --- | --- | --- |
| Member | its head, for every tree it has heard of | pass heads on in an ordinary sync | be relied on to be online |
| Light keeper | its signed root, 3.5 KB | check signatures, prove a fork of one length, show the newest heads to whoever asks | serve posts, or check a head at another count |
| Keeper | everything, from the first update | all of that, check any lower count, and serve the posts | rule out a newer head it has not seen |

## How it would work

1. **Peers compare states on linking.** The asker sends its own, and a peer with the same one
   says only that. Another answers with its heads, and the asker reads the trees that differ.
2. **A node keeps, for each member, when their states last matched,** so it can show "the
   same as 4 of 5 members, the last an hour ago".
3. **It tells that to a peer that asks.** A stale copy agrees with itself, so its hash alone
   gives nothing away; that it last matched anybody three weeks ago does.
4. **A restored member is shown it** beside its own newest posts, before it says they are its
   latest. With enough members the same, the app could say so for it.

## What threadstore would need

The peaks, lanes and update log stay as they are, and so do `lanes()` and `threads()`.

1. **The tops in READ,** so that peers compare every tree they both name. They can follow the
   rest of the request, 32 bytes a tree in the trees' order, with no new request type: an
   older node reads no further and answers as before. They can pay for themselves: a peer
   that has seen the tops match could leave out the peaks before a piece, about 185 to 450
   bytes in a small catch-up, though that changes the answer, which an older asker reads.
2. **An answer to a fork.** Where the counts match and the tops differ, the peer sends its
   signed root. Today it answers as if the two were the same.
3. **The hint used when the asker is ahead.** Today the peer leaves that tree out. It would
   keep the head and tell the application, by a hook like `onPush`, which can sync back, at
   most once for each peer and count.
4. **A fork checked before it is reported.** `take` reports a fork before it checks the
   signature, and a rewrite before it folds the piece, so a lying peer can cause either.
   Both checked first, the two roots are kept as the proof.
5. **The heads seen, kept:** a record `h.<tag>` for each tree, naming it and holding, for each
   source, the count, the top and when. A call `heads(context)` answers what is held against
   what has been seen, so that an application can say "3 newer updates, not reachable".
6. **A `HEADS` request.** The asker sends its state, and gets an empty answer where it
   matches, else a row of 72 bytes for each tree, in pages. `LIST` answers about 113 bytes for
   every log and lane, and is not cut.

**In this order:** 1 to 4 help any two peers; then 5 and 6, which are the state; then the
light keeper. **A start without any of it:** `LIST` gives how far each tree goes, and circles
asks for it on every link, so by counts alone it could keep which members have the same. That
has no tops, so it would not see a fork of one length.

### What trying it showed

Steps 1, 2 and 4 were built in December 2026 and taken out again, about 70 lines of
threadstore: they worked, but no application used what they reported. If they are built again:

- **The tops at the end of READ** were tried against 0.5.0's driver, and the two synced both
  ways.
- **Forks go last in an answer,** and only while there is room: 300 forked trees fill the
  1 MiB otherwise, and what is new never comes.
- **A fork of two lengths is proven by three things:** the root held, the longer root, and the
  longer log's piece from the held root's count, whose peaks before it are not the held top.
  A copy whose log does not go to its own root yet cannot prove it.
- **Circles reads a circle only where a peer's `LIST` goes further,** so a fork of one length
  would not show on linking without the state, only once someone writes.

Not tried, but plain from the code: the state written in a tree is a thread of no posts to an
older node. It would sync as any update does, but `threads()` would list it.

## Open questions

- **What happens once a fork is found?** The state only shows it.
  [2P-BFT-Log](https://arxiv.org/abs/2307.08381) (Lavoie, 2023) has every correct replica
  agree on the earliest point of the fork, with the proof, and keeps the author from going on.
  That is harsh where the cause was two honest devices of one member.
- **How many members are enough,** to say a restored member is caught up? More than half of
  the others is a start, but one who is gone for good never answers, so the user has to be
  able to go on anyway.
- **When is a post settled?** An application could count the members who have replied to it,
  or further down its chain, or whose written state covers it. A plain majority is weak: any
  member can let others in, and so fill the circle.
- **Is 76 bytes a tree too much in a large context?** At 1,000 trees a READ grows from 44 KB
  to 76 KB. In a circle, sending the state first would skip the list where nothing differs.
