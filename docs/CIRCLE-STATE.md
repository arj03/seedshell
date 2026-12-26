# The circle's state: its members' trees as a small blockchain

**An idea, not built.** Nothing in the code depends on it.

Today a node cannot tell whether it is behind in a circle, or how many of the members it has
checked with. That matters most after a restore: Persona shows which peers have the same of
your own posts ([PERSONA](PERSONA.md#when-the-first-device-is-lost)), but not how many of the
circle's members that is.

The idea is one hash over the trees of all its members: **the circle's state**. If two members
have the same hash, they know of the same posts. If not, one of them is missing something, or
somebody has signed two histories. The trees are signed already
([THREADSTORE](THREADSTORE.md)), so the hash needs no signature. A room has none, since it has
no fixed members.

## The state

A **head** names one tree and says how far it goes, in 76 bytes: `author 32 | ref 8 | count u32
| top 32`. A node can keep one for every tree it has heard of, also those it cannot reach. The
state is the heads of every member's trees, sorted by author and ref, and hashed into one the
way a log's items make its top:

```
   Ann's tree    a1 ── a2 ── a3 ── a4        head: Ann, 4, top
   Bob's tree    b1 ── b2                    head: Bob, 2, top
   Carol's tree  c1 ── c2 ── c3              head: Carol, 3, top
                                                   │
                                  sorted, and hashed into one top
                                                   │
                                      the circle's state, 32 bytes
```

- **It can show that you do not have the latest, never that you do.** Nobody can rule out a
  newer head they have not seen.
- **States differ for a while all the time,** whenever a post is on its way. Only two that go
  on differing, once both have read from each other, say that something is wrong.
- **A fork comes to light by itself.** Two heads with the same count and another top are one
  key that signed two histories, and the author's two signed roots are the proof. Which one
  counts is still the author's to say ([PERSONA](PERSONA.md#two-versions-of-the-posts)).
- **An unsigned head is a hint,** and that is enough to ask for more, as nothing is taken
  without the signed root. It is kept with who said it, so that a false one cannot hide a true
  one.

**Why a blockchain:** everyone can tell where the end is, and nobody can change what was signed
without it showing. It needs no mining, no consensus and no global order, because each log has
one writer. The known structure nearest to it is the
[blocklace](https://arxiv.org/abs/2402.08068) (Almeida and Shapiro, 2024). To make it a chain,
members would write the state they have seen in their own trees, at 68 bytes and no signature
more. The rest does not depend on that.

## How it would work

1. **Peers compare states on linking.** Where they differ, one answers with its heads, and the
   other reads the trees that differ.
2. **A node keeps when it last matched each member,** so it can show "the same as 4 of 5
   members, the last an hour ago". It tells that to a peer that asks, as a stale copy agrees
   with itself.
3. **A restored member is shown it** beside its own newest posts, before it says they are its
   latest.

Threadstore would compare tops in `READ`, answer a fork with its signed root and check that
before reporting it, keep the heads it has seen, and have a request for them.

**A start without any of it:** `LIST` says how far each tree goes, and circles asks for it on
every link, so by counts alone it could keep which members have the same. It would not see a
fork of one length.

## What trying it showed

Comparing tops and proving forks was built in December 2026, about 70 lines of threadstore, and
taken out again: it worked, but no application used what it reported. If it is built again:

- **The tops can go at the end of `READ`.** The driver of 0.5.0 synced with it both ways.
- **Forks go last in an answer,** and only while there is room: 300 forked trees fill the 1 MiB
  otherwise, and what is new never comes.
- **A fork of two lengths is proven by three things:** the root held, the longer root, and the
  longer log's run from the held root's count, whose peaks before it are not the held top.
- **Circles reads a circle only where a peer's `LIST` goes further,** so without the state a
  fork of one length shows only once someone writes.

## Open questions

- **How many members are enough,** to say a restored member is caught up? More than half of the
  others is a start, but one who is gone for good never answers, so the user has to be able to
  go on anyway.
- **It adds to every request:** at 1,000 trees a `READ` grows from 52 KB to 84 KB, unless the
  state is sent first and nothing differs.
