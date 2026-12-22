# Persona: a name that outlives keys

Persona gives a node an id that outlives its keys. One recovery phrase gives the id and each
key the persona's main device will use. A persona can also be used on several devices at once:
the main device lists the others, each with a key of its own. If the main device is lost or
stolen, the phrase moves the persona to a new main key, and nothing else can. If another device
is, the main device retires it at once, without the phrase, by taking its place, and can later
list a new key there. Either way the old key adds nothing more. The persona bundle keeps and
serves the logs that say which key a persona has, and tells other apps which persona a key
belongs to.

## The model

- A **node key** is how seedkernel identifies a node. It is a hybrid key: an Ed25519 key,
  whose public half is the node's peer id, and an ML-DSA-65 key, both made from one seed. It
  cannot be replaced. If the seed is lost, so is the identity, and if it leaks, anyone can
  act as the node.
- A **persona** names one node key at a time. Its id is the hash of its first record, so it
  stays the same while the keys change, and is the same in every app.
- The **recovery phrase** is 12 words. It gives the persona id, the recovery key, and the node
  key of each epoch. It is never stored on a node.
- The **recovery key** signs every record, so it is what moves the persona. It exists only
  while the user types the phrase.
- A **record** names the persona's node key from then on. Record 0 starts the persona, and
  each later record is a **rotation** to the next key.
- The **log** is the records in order, and the **epoch** is the number of rotations so far:
  epoch n's key is the one record n names.
- The **main key** is the one the log names. A persona can also list other devices, each with
  a key of its own ([Several devices](#several-devices)).

**Only the phrase moves a persona.** Every record needs the recovery key's signature, so no
node key, stolen or not, can make one that counts.

**Peers hold the rest.** The phrase gives the id and the keys, but not the current epoch or
anything the persona wrote. A new device gets those from the peers and keepers it is linked
to. A node knows only the newest record it has seen: nobody can prove there is no newer one.

**Every node is a persona.** A node booted from a phrase is that phrase's persona at some
epoch. A node booted without one is a persona of its own key, which can never rotate, so the
app offers to set up a phrase. A phrase set up later starts a new persona.

## Keys from the phrase

A phrase is 12 BIP-39 English words: 128 bits and a 4-bit checksum, so a mistyped word is
caught instead of giving a different persona.

```
root            = PBKDF2-HMAC-SHA256(phrase, salt "persona-phrase-v1\0", 600,000 rounds)
recovery seed   = SHA-256("persona-recovery-v1\0" ‖ root)
node seed (n)   = SHA-256("persona-seed-v1\0" ‖ root ‖ n as u32)
```

Here n is an epoch, ‖ joins bytes, and `n as u32` is n as 4 bytes. seedkernel turns the
recovery seed into the recovery key, and node seed (n) into the node key of epoch n.

- **No seed gives another.** A node holds only its own seed, and a hash cannot be reversed,
  so that seed gives neither the phrase nor any other key. Only the bundle's view sees the
  phrase; the guest never does.
- **The recovery key is forgotten at once.** The view derives it, signs the record, and
  forgets both the phrase and the key.
- **The persona id comes from the phrase alone.** seedkernel derives the ML-DSA half from the
  Ed25519 seed, so record 0's body, and the id that is its hash, are known before any node is.
- **The KDF is slow on purpose,** because a phrase is easier to guess than a random seed.

## Records

```
record 0    [2][0 u32][recovery key 1,984][node key 1,984]
record n    [2][n u32][persona id 32][node key 1,984]
            ‖ hybrid signature 3,373 by the recovery key, over "persona-record-v2\0" ‖ the body
            ‖ hybrid signature 3,373 by the node key it names, over the same
persona id  SHA-256("persona-id-v2\0" ‖ body of record 0)
```

Record 0 is about 10.7 KB and each later record about 8.8 KB.

- **A persona with no phrase** has zeros for the recovery key in record 0, and no recovery
  signature. Nothing can sign a rotation, so it stays on its first key.
- **A record with zeros for the node key closes the persona.** It has no node key signature,
  and no record after it counts.

**Checking a record.** Record 0 must hash to the persona id, and gives the recovery key. A
later record must name the persona and follow the last record held. Both signatures must
verify, both halves of each, so a log outlasts a break of Ed25519. The recovery key's
signature allows the move. The node key's shows that the key's holder agreed, so nobody can
claim another node's key. It also tells peers which ML-DSA key goes with the peer id, which
seedkernel does not gossip.

**A node needs only record 0 and the newest record** to know the current key, since each
record checks against record 0 alone. The records between are needed only to check what older
keys signed. A log is small, so every node keeps it whole.

**A forked log ends the persona.** The phrase gives the same record for an index every time,
so two different records at one index mean the phrase has leaked. The log then ends with the
two, and the persona counts for nothing, as if closed. Whoever is served the log gets both, so
the proof travels as any record does. The keys before still check what they signed. Records are
compared without their signatures, since signing is randomized.

## Rotating

The user rotates when a device is lost or stolen, or to move to a new device, or just to limit
how long one key is in use:

1. On the new device the user types the phrase, which gives the persona id. The device asks
   its linked peers and keepers for the log, which gives the current epoch. With no such peer
   it waits.
2. The view signs the next record with the recovery key. The node boots with that epoch's
   seed, and the record goes in its boot note.
3. The node signs the record too, and pushes it to its linked peers.
4. It gets back what the persona wrote, and signs nothing until the user confirms it (below).
   In a browser that had the persona already, what the apps kept is still there.

A device that lost its storage can also be restored on the current key: the same steps, with
no new record.

**A step already taken is found out.** If the peers asked had not heard of the last rotation,
the user can move to a key another device already has. Both devices then sign the same record.
The app says so as soon as it meets a peer with the other's, and the user moves once more.

**If the phrase is lost,** the persona can no longer rotate, so the user should start a new one
while a device still works. Record 0 can also name the key of a spare device, kept for this,
in place of one from the phrase.

### The cutover

A new key takes over in one context at a time, and in each the cutover is one moment: **the
new key's first signature there. From then on, nothing an earlier key signed counts in that
context.** That signature covers the posts the user was shown and kept, and no others. It never
covers a post the user was not shown, whoever signed it and whenever it arrived.

So the user is asked first. A node has only what it kept and what the peers it meets hold, and
no peer can prove it holds everything. **Is this your latest?** in the Persona app shows, for
each app and context, the posts found, what each says and when, and which peers have the same or
an older copy. The user knows what they wrote last; no peer does. Then:

1. **Same key, storage lost:** the user confirms and carries on. There is no cutover.
2. **Next key, device lost:** the user confirms, and each app starts over in the contexts shown:
   it signs the user's posts again under the new key.
3. **Next key, device stolen:** as in 2, but first the user unticks the thief's posts. They
   disappear for everyone who learns of the new key, and so does what they did: an admin the
   thief made in a circle stops being one. Nothing has to be undone by hand.
4. **A device retired:** as in 3, but it is the main key that signs the device's posts
   ([Several devices](#several-devices)). The user can go on writing before they answer.

- **What peers send back is kept apart until the user answers.** Each peer's copy is stored on
  its own. It is not shown in the apps, not served to anyone and signed by no one. So on a new
  device the user's own posts, and the circles they own, appear once they have answered. In a
  browser that had the persona already they show all along.
- **A context found later is asked about then.** The user may meet the only peer that has an
  old circle months after the move. Nothing is signed there until they have answered for it too.
  A thief who goes on writing with the old key gets no further than that: the user is asked.
- **What is missing at the cutover is lost.** A post of the user's that no peer has served is
  not signed again, and the app says when some are missing. Writing in a place where none of
  one's old posts were found is a cutover too: the old ones no longer count there.
- **Until the user confirms, no app may sign.** Writing is refused with the reason. This
  applies after **Restore from phrase**, to a device's new key, and after the browser lost
  posts: Clear on an app that signs, removing one, or storage the browser dropped. It does not
  apply to a new persona or a restart.
- **An app acts on the answer when it is next opened,** or hears of a peer. It tells the peers
  linked, and the copies are deleted.

Posts are listed in the order they were signed, the newest first, since a post's time is only
its writer's claim.

### Two versions of the posts

If one key wrote on two devices while they were apart, its posts have two versions, and each
peer keeps the one it met first and refuses the other. As each peer's copy is kept apart, both
are there when the user is asked, with who has which, and the user picks one. Once they confirm,
it becomes everyone's.

The versions are never merged. On the same key the split cannot be settled, as each side's peers
refuse the other's version, so the app says to move to the next key first.

## Several devices

Apps name a persona by its id, not its key, so a persona can have several devices, each with
its own key. The main key signs a list of the others: a post beside the profile, of which the
newest counts. Each device writes its own trees, which threadstore keeps side by side, so two
devices writing at once make no fork.

The list holds devices only, never a persona or a circle. Were Ann a circle of devices inside
her friends' circle, it would be unclear whether her phone is an admin when she is, or whether
a ban from her phone stands once she retires the phone. With a flat list the friends' circle
has one member, Ann, and what any of her devices signs is hers.

**Only the main key changes the list,** and only the main key needs the phrase to rotate. A
device gets a new key on the main key's word alone. A thief with the main key could change the
list, but the list is a post like any other: when the user rotates the main key and leaves out
the thief's posts, the list goes back too. A stolen device that is not the main one is just a
stolen node key.

**A new device makes its own key,** and only the public half leaves it. It restarts with that
key and signs a request to join the persona, so nobody can list a key whose holder did not
ask. It cannot keep the key it had, as that key is a persona of its own already. The user
types the first 16 digits of the request's hash on the main device, which asks its linked
peers for their requests (`join`) and lists the one with that hash, under a name the user
gives.

**A key's place on the list can be taken,** and then the cutover is as for the main key: whoever
took it asks the user which of the earlier key's posts to keep, and signs those. The other
devices keep their keys meanwhile. There are two who can take it:

- **The main key, which retires the device.** Every node that gets the new list refuses anything
  new the device signs, so a thief can do no more. What it wrote stays, the thief's posts too,
  until the user has said which are theirs. A device no longer used is retired the same way. The
  main key signs the posts it keeps for the device in trees of their own, beside its own.
- **A new key,** for the device or its replacement, retired or not. It asks as a new device does,
  and the main device lists it in that place. What no peer had yet is lost, so a phone still in
  hand should sync first.

When the main key itself is replaced, the next one takes over all of its places at once: what it
starts over with is what the earlier main key signed in each. Nothing takes a device off the
list, as its keys still check what they signed.

**A `ref` is a key's short name,** 8 bytes. What an app signs says by its ref which of the
persona's keys signed it. Peers look the key up by that name, and store the posts under it.

- **A main key's ref is its epoch:** 0 for the first, 1 for the next, and so on.
- **A device's ref is the code the user types to add it,** the start of its request's hash. Its
  top bit is set, so it is never an epoch.
- **The main key has one more ref for each device it retired,** from a request of its own that
  names the ref it took over.

The list has each device's keys in order, which says whose place each took. But a place on the
list would not do as a name. A thief with the main key could show different peers different
lists, and one name would then mean two keys.

**The name is long so that nobody can make a second key with the same one.** Say a thief with
the main key could. They put a device of their own on the list, with the name of the user's
phone, and post from it. The user moves to a new main key and leaves out the thief's list, so
the phone is back on it. Peers would now take the thief's posts for the phone's, as the name is
the same, and the user would never be asked about them. With 4 bytes that takes about a billion
tries, which an ordinary computer can do. With 8 it takes billions of times more.

```
request    [persona id 32][node key 1,984][the ref the main key takes over 8, or zeros]
           ‖ hybrid signature 3,373 by that key, over "persona-device-v1\0" ‖ the body
its hash   SHA-256("persona-device-v1\0" ‖ the body)
its ref    the hash's first 8 bytes, with the top bit set
list       [{ name, requests: [request] }] in JSON with bytes, at most 64 requests, and as many
           again of the main key's: a device whose last is the main key's is retired; a post of
           kind 1 under `profiles`, where the profile is kind 0
boot note  [persona id 32][0xffffffff][0][0 u32]     a node that is to be a device
```

## From a key to its persona

A log names node keys, but a node key says nothing of its persona, and the transport
authenticates only the node key. So to learn which persona a peer acts as, an app asks the
persona service.

- **`idOf(peer key)` answers only when exactly one known persona has the key as current,** in
  its log or its list of devices. After a rotation the old key belongs to nobody, so a stolen
  old device is nobody, on each node that has heard of the rotation.
- **Two personas naming one key is a fault,** at any epoch. The service keeps both logs and
  answers neither persona for that key, and a persona still using it should rotate away.
  `keyOf` still answers by ref, so what each signed before still checks.
- **A node refuses** to start or rotate a persona to a key that a log it holds already names.

A node sees a clash only if it holds both logs, so this makes misuse provable, not impossible.
Two personas are never linked: one person's two phrases are two personas.

## Threat model

**The phrase is the one thing to guard.** Whoever has it owns the persona and all its devices.
A node key can leak, current or retired. The owner recovers by rotating if it is the main
key's. If it is another device's, the owner retires the device at once.

**A thief with a node key** is the persona on each node that has not yet heard of the new
key. It can post, edit and delete in every app, and act in circles with the persona's rank.
Leaving its posts out when the new key takes over undoes all of that, as long as nodes still
hold what it removed (below). What stays done:

- **What it read.** Nothing is encrypted, so it saw everything the device held and everything
  the persona's circles serve.
- **The impersonation,** until each node hears of the new key, and what others did in reply
  meanwhile.
- **A removal whose data no node holds any more.**

**In a circle,** letting someone in is a post like any other, and leaving it out puts them out
again. They keep what they read, but the thief could read it anyway. Whoever the thief let in
may have let in others: those fall out too, as an accept counts only while its writer is in
(CIRCLES.md), unless a member accepted them as well. The member list is still worth a look
after a theft.

**A rotation shuts out the old key.** Every signed object names its key by `ref`, and `keyOf`
gives that key. Once a node knows of a rotation, it refuses anything new signed with an
earlier key, whoever delivers it: apps ask `admit` before taking a new object. What the old
key signed before stays until the cutover. A node that has not heard of the rotation cannot
refuse yet. The cut-off is not in the record, which would then grow with every app and show
which apps the persona uses.

**That holds on the user's own new device too.** What the old key signed goes there into a copy
kept apart, to ask the user of. A thief can have the user asked again that way, and no more.

**A thief with the phrase** owns the persona for good. It can rotate first and leave out
everything the owner wrote. The owner can only close the persona and start a new one. A spare
device holding the recovery key is worth as much to a thief.

**A peer or keeper** holds no secret. It can withhold data or serve old copies, which does
nothing while one honest peer has the data. It cannot forge a record or a post, or roll back
what a node holds. It can hurt in two cases: a restore that meets only peers that are behind,
which is why the user confirms; and a node whose peers are all the attacker's, which never
hears of a rotation.

### Keeping what a removal drops

A deletion, a kick, a post left out: any of them may be a thief's, and can be undone only
while some node still has the bytes. **Only blobs are at risk.** Threadstore deletes nothing
for a removal: a deletion is a post of its own, the post it removes stays in its lane, and an
earlier key's trees stay on disk, unread. What a removal can delete is an app's blobs, such as
forum's bodies and images. So when a removal makes a node stop counting a blob, the node
**keeps it for a span of its own** before deleting it. Meanwhile it still serves it, so a
restore gets it back. If a rotation undoes the removal, it counts again
for everyone. Forum keeps a deleted post's body in its blobstore cache, which holds the 20 MB
of blobs used last, so the body lasts until newer blobs push it out (FORUM.md, Writing).

**Once the main key has rotated, the leftovers can go at once.** When the new key's tree in a
context arrives, nothing of the author's from before can come back there. A node can then
delete what it kept for that author's removals there and the new tree does not refer to: the
earlier keys' trees, the posts left out, and the bodies of posts the user deleted. Not when
the record arrives, as the restoring device still needs the old data. A device's new key does
not count: the main key lists it, and a thief may have held that, so the device's old trees
are kept for the span (THREADSTORE.md, Keys and trees). Forum leaves this to its cache.

Keeping costs storage, also for what a thief writes, and a real deletion can still be fetched
from some disks for the span. Nothing a node key signs can shorten the span, as a thief with
the key could sign that too. **A keeper of one's own is optional:** a holder its owner can
count on, keeping data as long as they set. A restore goes to it first.

## The profile

A persona has a **nick and a small picture**, which people and apps know it by. The shell has
no nicks of its own: it asks the bundle's `names` service, so a nick is the same in every app
on every node that holds it.

A profile is a threadstore post in the persona's own tree under the context `profiles`
(THREADSTORE.md), signed by the key that posted it. Its body is a blob (BLOBSTORE.md):
`[nick length u8][nick, UTF-8][picture, a JPEG or nothing]`. A nick is at most 32 characters,
and a picture a JPEG of at most 16 KB, scaled down by the view.

- **The last profile counts,** whichever device posted it. Each names the one it replaces as
  its parent, and one that is replaced no longer counts, whatever its time says. So a device
  whose clock is ahead, or a thief who sets a date far off, is outdone by the next change. Two
  posted at once are told apart by their times. The list of devices goes by the same rule.
- **A node keeps only the profiles it has a reason to:** its own persona's, a linked peer's or
  a contact's, one an app asked for (`profiles`, as circles and forum do for the people they
  show), one a keeper keeps (`keep`), and one it holds already. Other trees a peer offers are
  refused, so a peer cannot fill a node with personas it made up.
- **A profile asked for but not held** is fetched from the linked peers. A restored node gets
  its own back the same way.
- **A persona without a phrase has a profile too,** which lasts as long as its key.
- **A profile is the persona's own claim,** not proof: only the id says who someone is.

## Requests

Persona has its own protocol, `persona`. It carries threadstore's and blobstore's frames for
the profiles, and messages of its own for the logs, which cannot be threadstore's: threadstore
checks every root against the key a log gives. Anyone linked may ask, as a log and a profile
hold nothing private. Each frame is JSON with bytes (`toJson`, browser/bytes.js), keyed by the
part it is for: `{ threadstore: frame }`, `{ blobs: frame }`, or one of these:

```
{ ask: [{ id, count, last }] }   → for each, { id, count, records: [record bytes] }, or null if
                                   not held: `count` is how many records one has, and `last`
                                   the hash of the last; an id of zeros asks for the peer's own
{ push: { id, records } }        one-way: records a log has gained
{ join: id }                     → the peer's request to be a device of persona id, or nothing
```

- **Two peers compare logs when they link.** Each asks for the other's own log, so its profile
  counts as a linked peer's, and says how far it has every log it holds, about 170 bytes each.
  The answer has the records that are news, from the asker's last one on, so that two different
  records for one step show. Of a log that has ended it always has the last two.
- **News is passed on.** A node that learns a new record pushes it to every peer linked, so a
  rotation, a close or a fork reaches all who are linked to each other, and the rest as they
  link. A push is taken only for a log already held, so a peer cannot fill a node with personas
  it made up. One past the end of the log held fetches the records between.
- **A log is fetched** when an app asks (`fetch`), when a profile arrives signed by a key not
  known here, and when a peer pushes a profile before it is known, as it got Persona after it
  was linked.
- **Anything new in the profiles** is asked for on linking too.

## Storage

In the bundle's own `fs` scope:

| Key | |
| --- | --- |
| `log.<persona id>` | the log: its records end to end, each `[length u32][record]` |
| `t.`, `tl.`, `d.`, `x.`, `xc.`, `xu.` | threadstore's and blobstore's, for the profiles and the lists of devices |
| `kept` | `{ by, lost, kept }`, written when the user answers: this node's key, the context's `lost` then, and by app, context and the ref that starts over, `{ ids, trees }`: the posts kept and the trees shown |
| `twice` | `[epoch u32]`: a step this node took that another device took too |
| `hold.<peer key>` | `{ at, log: "current" \| "older" \| null, profile }`: what a peer last said it holds of this node's persona |

**`kept` holds for one key.** Each app starts over in the contexts it names when it is next
opened or hears of a peer, and asks of any other. The next key's store may be this one's,
carried over, so the file says whose it is.

**A `hold.` receipt** is written whenever the view asks who holds this node's persona: each
linked peer is asked how much it has of the log (`ask`) and what it holds of the profiles
(threadstore's `LIST`). So a peer that is offline still shows, as of its last answer. A
receipt is deleted after 30 days, so a peer gone for good stops counting. It is the peer's
word, and does not show that no newer record exists.

## The service

Other apps call the `persona` service at `onApp`, in JSON, with ids and peer keys in hex and
node keys and pictures as bytes (`toJson`, browser/bytes.js). Every call only reads, except
`found`, which stores what an app has to ask.

| Call | Answer |
| --- | --- |
| `self()` | what this node signs as: `id`, `ref` and `key`. Null when this node's key is no persona's current one |
| `mine()` | what this node answers for: `places`, the refs it signs with, its own first, each with `after`, the refs whose place it took; `held`, whether no app may sign yet, and `why` |
| `kept(key)` | the user's answer by `"<app>.<context>.<ref>"`, `{ ids, trees }`, or null |
| `idOf(peer key)` | the persona whose current key this is, or null ([From a key to its persona](#from-a-key-to-its-persona)) |
| `keyOf(id, ref?)` | the key `ref` names, by default the current main key, with its `ref` |
| `keys(id)` | every key the persona has had, with its `ref` and whether it is `current` |
| `admit(id, ref)` | whether that key may sign something new: true if it is current, false if not, null if its log, or the list naming it, is not held here |
| `standing(groups)` | for each `[id, refs]`, the refs that are the persona's and whose place no other of them took |
| `fetch(id?, ref?, peer)` | fetches a persona's log from a linked peer, or with no id the peer's own, and its list of devices when the log does not name the key; answers the current main key |
| `profiles(ids)` | the nick and picture of each, fetched from linked peers when not held |
| `version()` | a number that changes whenever this node learns a record or a list; it starts anywhere |
| `found(app, questions)` | stores what waits for the user's answer in an app, for the view: each context and ref, with the versions of the posts, who has them and what each says |

- **`idOf` is for a peer on a live link.** Something signed earlier, by a key since rotated, is
  checked by its `ref` with `keyOf`.
- **An app checks its own signatures,** with its own `identity/verify-hybrid` against the key
  `keyOf` gives, since what it signs is under its own scope.
- **No app can change anything.** Records, profiles and the list are signed at `onHost`, from
  the bundle's view (`status`, `find`, `profile`, `copies`, `confirm`, `use`, `add`, `retire`,
  `close`) or by the operator (`keep`, which fetches the given personas' logs and profiles to
  hold and serve).

## On seedkernel and seedshell

| Need | seedkernel / seedshell |
| --- | --- |
| Sign records | the node key's half: `identity/sign-hybrid` under the bundle's scope, on the node the record names. The recovery key's half: the shell's `sign`, with a seed the view gives, under the same scope, as it derives keys from one for `keys` |
| Verify records | `identity/verify-hybrid` under the same scope, so only this bundle can, and other apps ask it |
| Profiles | threadstore and blobstore, under the bundle's scope and protocol |
| A node's own key | `identity/hybrid-key` |
| Ids and key hashes | `crypto/sha256` |
| Storage | `fs/*`, scoped to the bundle |
| Requests | a `persona` protocol, answered at `onPeer` |
| The service | a `persona` service at `onApp`, and `names` for the shell at `onHost` |
| Boot from the phrase | the view derives node seed (n) and asks seedshell to boot from it (`boot`); the shell passes `deriveNodeKey(seed)` as the node's `identity`, and keeps the seed on the device with the boot note, which carries the record the recovery key signed. For the same persona's next key the view says to `keep` what the apps stored |
| Posts lost here | the context's `lost`: when an app that signs last lost what it kept |

The bundle needs `identity`, `fs` and `_net`, all of which seedshell grants. seedkernel needs no
change for personas: a node signs with its own key, and the shell signs for the view with
seedkernel's own identity service.

## Prior work

Each part has been done before:

- **An id that is the hash of the first record** is how
  [KERI](https://trustoverip.github.io/kswg-keri-specification/) names an identifier, and
  [did:plc](https://web.plc.directory/spec/did-plc) a DID.
- **A key kept off every device, which moves the identity,** is an
  [offline OpenPGP primary key](https://wiki.debian.org/OfflineMasterKey) over its subkeys, or
  did:plc's rotation keys over its signing key. As with the PGP key, the id fixes it. did:plc
  can replace its rotation keys, and KERI uses new ones at each rotation, but a persona whose
  phrase leaks can only be closed.
- **Two signed versions of one step prove the key leaked,** as duplicity does in KERI.
- **The phrase** is BIP-39's words and checksum, as in wallets and Nostr's
  [NIP-06](https://github.com/nostr-protocol/nips/blob/master/06.md). The keys come from it by
  a slower KDF of persona's own, not by BIP-39's seed.
- **Devices on a list that one key signs** are in Matrix's
  [cross-signing](https://github.com/matrix-org/matrix-spec-proposals/pull/1756), with the same
  three levels: a master key signs a self-signing key, which signs the user's devices.
  Holochain's [DeepKey](https://github.com/holochain/deepkey) puts devices under a revocation
  key kept offline. In [Keybase](https://keybase.io/blog/keybase-new-key-model) and
  Scuttlebutt's [fusion identity](https://github.com/ssbc/fusion-identity-spec) no device is
  above another. Any Keybase device, or the paper key, can add or revoke another. A fusion
  identity pairs devices under one identity until something breaks it, and then a new one is
  made. Here only the main key changes the list.
- **Closing a persona** is did:plc's tombstone, the one that ends a fusion identity, and KERI's
  abandonment, a rotation to no next keys.
- **A new key signing the history again** is what atproto does when an account's signing key
  changes: a new [commit](https://atproto.com/specs/repository) over the same records.
- **A higher key undoing what a lower one did** is did:plc's recovery, in which a higher
  rotation key may rewrite history for 72 hours, and KERI's, in which a rotation may supersede
  what the compromised current keys signed.

What differs is how they fit together:

- **No server and no total order.** did:plc's directory orders the operations, and KERI's
  witnesses are ones the identifier names. Here any peer or keeper serves the log, and a node
  knows only the newest record it has seen.
- **Every node undoes a theft.** The user picks which posts were the thief's, and a node that
  learns of the new key drops them as it takes things in. In did:plc and KERI a recovery cuts
  the log at one point, and in atproto the new host restores what a backup held. Persona gives
  up the permanence Scuttlebutt keeps.
- **The user says which copy is the latest.** No service orders the posts, so a restore asks
  the person who wrote them. Two versions of one's posts are then a choice, where in
  Scuttlebutt a forked feed is broken.

## Open questions

- **Finding a peer after a recovery.** The phrase gives the persona id but not where its log
  is. A new device needs a first link, by a room or a saved contact link, to a peer or keeper
  that knows the persona. Without one it waits.
- **Between a move and the cutover, a new reader gets nothing.** A node new to a context refuses
  what a retired key signed, as it cannot tell it from what a thief signs now. Those who have it
  keep it. Once the user has answered, the key that took its place serves it to all.
- **Bundle authors as personas.** Admission goes by a bundle author's key, so an author who
  rotates must be admitted again. An embedder could feed persona logs into its admission
  policy, which keeps them out of the kernel's install path.
