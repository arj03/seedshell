# Persona: a name that outlives keys

Persona gives a node an id that outlives its keys. One recovery phrase gives the id. A persona can
be used on several devices at once, each with a key of its own: the phrase adds the first device,
and that one adds the others. If the first device is lost or stolen, the phrase retires it or puts
a new key in its place, and nothing else can. If another device is, the device that added it does
the same, without the phrase. Either way the old key adds nothing more, and what it had posted
still counts until a new key leaves it out. The persona bundle keeps and serves the posts that say
which keys a persona has, and tells other apps which persona a key belongs to.

## The model

- A **node key** is how seedkernel identifies a node. It is a hybrid key: an Ed25519 key,
  whose public half is the node's peer id, and an ML-DSA-65 key, both made from one seed. It
  cannot be replaced. If the seed is lost, so is the identity, and if it leaks, anyone can
  act as the node.
- A **persona** names one or more node keys at a time. Its id is the hash of its top key, so it
  stays the same while the node keys change, and is the same in every app.
- The **recovery phrase** is 12 words, never stored on a node. It gives the **top key**, which
  exists only while the user types the phrase.
- A **device** makes its own node key, which never leaves it. It can add other devices, retire
  those, and put new keys in their places. So can any key above it.

```
phrase ── laptop ─┬─ phone ── watch
                  └─ tablet
```

Here the laptop can retire the phone, and the phone cannot retire the laptop or the tablet.

**Peers hold the rest.** The phrase gives the id, but not which keys the persona has now or
anything it wrote. A new device gets those from the peers and keepers it is linked to. A node
knows only the newest it has seen: nobody can prove there is nothing newer.

**Every node is a persona.** A node without a phrase is a persona of its own key, which can never
be replaced, so the app offers to set up a phrase. A phrase set up later starts a new persona.

**A persona holds devices only,** never a persona or a circle. Were Ann a circle of devices inside
her friends' circle, it would be unclear whether her phone is an admin when she is, or whether a
ban from her phone stands once she retires the phone. This way the friends' circle has one member,
Ann, and what any of her devices signs is hers.

## Posts about keys

A post says that key K counts, that K counts in place of R, or that no key does in place of R,
which retires it. It is a threadstore post (THREADSTORE.md) in the tree of the key that signs it,
under the context `persona`, and syncs as any other does.

```
post       kind 1; its parent is the post of the key it replaces or retires, or none
body       [by 8][n u8][name, UTF-8, at most 32 characters][request, or nothing to retire a key]
by         the ref of the key that answers for one added, zeros for the top key
request    [persona id 32][node key 1,984]
           ‖ hybrid signature 3,373 by that key, over "persona-device-v2\0" ‖ the two
```

- **A key has to agree,** by signing the request, so nobody can add a key whose holder did not ask.
- **A key is known by its `ref`,** 8 bytes: the start of the id of the post that added it, with
  the top bit set. Whatever a key signs names it by that. A post keeps its id whoever signs it.

**Which keys count** is worked out from the id down. The top key is the one whose hash is the id,
so it needs nobody's word.

1. **Each added key starts a place,** and a key that takes over from it holds the same place.
2. **Only the key that answers for a place is believed about it,** or a key above that one. `by`
   names it, and whoever holds that key's place now answers in its stead. Without `by`, the phone
   could sign a copy of the laptop's post, and then retire the laptop as if it had added it.
3. **Only a key in use is believed about keys.** Retire a key, and the keys it added stop at
   once, but for those whose posts are signed again by whoever retires it.
4. **One key holds a place.** Where two were put in one, the word of the higher key counts, and
   of one key's words the last.

A persona has at most 64 keys, counted from the top down, so a thief's cannot crowd out those
above. `test/persona-keys.test.mjs` tries the rules at random against a thief.

## Several devices

**Adding one.** The new device restarts with a new key and shows a code, the first 16 digits of
the hash of what its request signs. The user types the code on a device that has the persona,
which asks the peers linked for their requests and adds the one with that hash. Each device writes
its own trees, so two that write at once make no fork.

**Retiring one.** Every node that hears of it refuses anything new the device signs, whoever
delivers it. What it had posted still counts, for everyone, a thief's posts too. A newcomer cannot
tell those from what a thief signs now, so the persona says how far they go:

```
post       kind 2, by any of the persona's keys in use
body       n × SHA-256("persona-end-v1\0" ‖ ref ‖ context length u8 ‖ context ‖ top 32)
```

`top` is the top of the last log the device signed in that context. Everyone takes its posts up to
there, from any peer, and nothing after. Each app says it for the posts it holds, when it is next
opened on a device in use. A node that has more keeps them.

**Putting a new key in its place.** A new device can take over from an old one, retired or not. It
asks the user which of the old one's posts to keep, and signs those ([The cutover](#the-cutover)).
This is also how to remove what a thief posted: the new key keeps the rest, or nothing. A second
browser profile will do for it, and can be retired after. Only a new key can take over, as one key
in two places would let a stolen laptop back in through the place it took from the phone.

### Signing with the phrase

The phrase adds the first device, retires or replaces it, and closes the persona. It is typed in
the Persona view, which derives the top key, signs, and forgets both.

As a device is retired, the user says of each one it added whether it is in use, retired or never
theirs. The first two go on as they are. One never theirs is gone, with all it wrote, and if it
was in the place of the phone, the phone's own key counts again.

Each time, the phrase signs a whole new tree with all it has to say. Its ref is a number, one
higher than the last, and 4 random bytes: `[number u32][random 4]`. **The highest ref counts,** so a
device that restores a persona needs only the newest tree, from any peer. The tree that closes the
persona has the highest number, 2^31 − 1. A persona without a phrase has one tree, whose ref is
zeros.

If the phrase is typed where the newest tree is not known, two can have the same number. Every
node that meets both takes the same one. A device only the other had then says that it is not the
persona's, and the user types the phrase once more. If they did not sign both, someone else has the
phrase, and the persona should be closed.

## The cutover

A new key takes over in one context at a time, a room or a circle, and in each the cutover is one
moment: **the new key's first signature there. From then on, nothing the old key signed counts in
that context.** That signature covers the posts the user was shown and kept, and no others.

So the user is asked first. **Is this your latest?** in the Persona app shows, for each app and
context, the posts found, what each says and when, and which peers have the same or an older copy.
The user knows what they wrote last; no peer can prove that it holds everything. They untick what a
thief wrote. It disappears for everyone who learns of the new key, and so does what it did: an
admin the thief made in a circle stops being one.

- **What peers send back is kept apart until the user answers:** not shown in the apps, not
  served, and signed by no one. Until then the new key signs nothing.
- **A context found later is asked about then.** The user may meet the only peer that has an old
  circle months later.
- **What is missing at the cutover is lost.** The app says when some posts are missing.
- **An app acts on the answer when it is next opened,** or hears of a peer.
- **A browser that lost its posts and not its key** asks the same. The user only confirms, and goes
  on with that key.

### Two versions of the posts

If one key wrote in two copies of a browser while they were apart, its posts have two versions.
Each peer keeps the one it met first and refuses the other. Both are shown when the user is asked,
with who has which, and the one they pick becomes everyone's. They are never merged. On the same
key the split cannot be settled, so the app says to put a new key in its place first.

## Keys from the phrase

A phrase is 12 BIP-39 English words: 128 bits and a 4-bit checksum, so a mistyped word is
caught instead of giving a different persona.

```
root       = PBKDF2-HMAC-SHA256(phrase, salt "persona-phrase-v1\0", 600,000 rounds)
top seed   = SHA-256("persona-top-v1\0" ‖ root)
persona id = SHA-256(top key)          the key's 1,984 bytes: Ed25519 and ML-DSA-65
```

The KDF is slow on purpose, because a phrase is easier to guess than a random seed. The top key is
a blob whose hash is the id (BLOBSTORE.md), so any peer that has the persona can give it. If the
phrase is lost, the first device can no longer be replaced, and the user should start a new persona
while a device still works.

## From a key to its persona

The transport authenticates only the node key, which says nothing of its persona. So an app asks
the persona service which persona a peer acts as.

- **`idOf(peer key)` answers only when exactly one known persona has the key in use.** A retired
  key is nobody, on each node that has heard of it, and is never a persona of its own.
- **Two personas naming one key is a fault,** as the key signed both requests. `idOf` answers
  neither. `keyOf` still answers by ref, so what each signed before still checks.
- **A node without a phrase signs its tree when it starts,** even an empty one, which shows that
  both halves of the key are the peer's.

Two personas are never linked: one person's two phrases are two personas.

## Threat model

**A thief with a device** can do what the persona can, and change the devices below it, until each
node hears that it is retired. It cannot touch a key above it or beside it. A new key in its place
undoes the rest, but for:

- **What it read.** Nothing is encrypted, so it saw everything the device held and everything
  the persona's circles serve.
- **The impersonation** until then, and what others did in reply.
- **A removal whose data no node holds any more** (below).

**In a circle,** letting someone in is a post like any other, and leaving it out puts them out
again. Whoever they let in falls out too, as an accept counts only while its writer is in
(CIRCLES.md), unless a member accepted them as well. The member list is still worth a look after
a theft.

**A thief with the phrase** owns the persona for good. The owner can only close it and start a new
one.

**A peer or keeper** holds no secret. It can withhold data or serve old copies, which does
nothing while one honest peer has the data. It can hurt in two cases: a restore that meets only
peers that are behind, which is why the user confirms; and a node whose peers are all the
attacker's, which never hears that a key was retired.

### Keeping what a removal drops

A deletion, a kick, a post left out: any of them may be a thief's, and can be undone only while
some node still has the bytes. Threadstore deletes nothing for a removal, so **only blobs are at
risk,** such as forum's bodies and images. When a node stops counting a blob it **keeps it for a
span of its own,** and still serves it. If a new key undoes the removal, it counts again for
everyone. Forum keeps a deleted post's body in its blobstore cache, the 20 MB of blobs used last
(FORUM.md, Writing).

**Once a key the phrase put in place has started over in a context, the leftovers there can go at
once:** the old key's tree, the posts left out, and the bodies of posts the user deleted. Not when
a node hears of the new key, as the restoring device still needs the old data. A key that another
device put in place does not count for this, as a thief may have held that device.

Keeping costs storage, also for what a thief writes, and a real deletion can still be fetched
from some disks for the span. Nothing a node key signs can shorten it, as a thief could sign that
too. **A keeper of one's own is optional:** a holder that keeps data as long as its owner sets.

## The profile

A persona has a **nick and a small picture**, which people and apps know it by. The shell asks the
bundle's `names` service, so a nick is the same in every app on every node that holds it.

It is a post of kind 0 beside those about keys, by any of the persona's devices. Its body is a
blob: `[nick length u8][nick, UTF-8][picture, a JPEG or nothing]`, the nick at most 32 characters
and the picture 16 KB. Each names the one it replaces as its parent, and the last counts, so a
device whose clock is ahead is outdone by the next change. It is the persona's own claim, not
proof: only the id says who someone is.

**A node keeps the keys and profiles of the personas it has a reason to:** its own, a linked
peer's, one an app or a keeper asked for, and one it holds already. It refuses others, so a peer
cannot fill it with personas it made up.

## Requests

Persona's protocol, `persona`, carries threadstore's and blobstore's frames, and two messages of
its own. Each is JSON with bytes (`toJson`, browser/bytes.js). Anyone linked may ask, as keys and
profiles hold nothing private.

```
{ who: true }        → the id of the persona the peer acts as: it only says what to fetch
{ join: id }         → the peer's request to be a device of persona id, or nothing
```

Two peers that link ask each other who they are, and read what is new under `persona`, from the
top key down: a device two levels down takes one more round trip than one at the top. A node that
learns something new of a persona's keys tells every peer linked.

## Storage

Threadstore's and blobstore's keys are in the bundle's own `fs` scope, and beside them:

| Key | |
| --- | --- |
| `kept` | `{ by, lost, kept }`, written when the user answers: this node's key, the context's `lost` then, and by app and context `{ ids, trees }`, the posts kept and the trees shown. It holds for one key, as a new key's store may be the old one's, carried over |
| `hold.<peer key>` | `{ at, keys: "current" \| "older" \| null, profile }`: what a peer last said it holds of this node's persona, for the view. Deleted after 30 days, and only the peer's word |

## The service

Other apps call the `persona` service at `onApp`, in JSON, with ids, refs and peer keys in hex,
and node keys and pictures as bytes. No call can change which keys count.

| Call | Answer |
| --- | --- |
| `self()` | what this node signs as: `id`, `ref` and `key`, or null |
| `idOf(peer key)` | the persona that has this key in use, or null. For a peer on a live link |
| `keyOf(id, ref?)` | the key `ref` names, also a retired one, to check what it signed; by default one in use |
| `keys(id)` | every key the persona has had, with its `ref` and whether it is in use |
| `admit(id, ref, context?, top?)` | whether to take something new that key signed: true if it is in use, or for a root, if the persona said its posts in `context` go to `top`. Null if the key is not known here |
| `standing(groups)` | for each `[id, refs]`, the refs that are the persona's and whose place no other of them took |
| `fetch(id?, peer)` | fetches a persona's keys from a linked peer, or with no id the peer's own |
| `profiles(ids)` | the nick and picture of each, fetched from linked peers when not held |
| `version()` | a number that changes whenever this node learns something of a persona's keys |
| `mine()`, `kept(key)`, `found(app, questions)`, `ends(list)` | for `threadstore/restore.js`, which says what each is |

An app checks its own signatures, with its own `identity/verify-hybrid` against the key `keyOf`
gives, since what it signs is under its own scope. How the view has the shell derive the top key,
sign with it and restart with a new one is in [SOCIAL](SOCIAL.md#the-bundles).

## Prior work

Each part has been done before:

- **An id that is the hash of a key** is an
  [OpenPGP fingerprint](https://www.rfc-editor.org/rfc/rfc9580#name-key-ids-and-fingerprints), and
  an [IPNS](https://specs.ipfs.tech/ipns/ipns-record/) name.
  [KERI](https://trustoverip.github.io/kswg-keri-specification/) and
  [did:plc](https://web.plc.directory/spec/did-plc) hash the first record instead.
- **A key kept off every device, which moves the identity,** is an
  [offline OpenPGP primary key](https://wiki.debian.org/OfflineMasterKey) over its subkeys, or
  did:plc's rotation keys over its signing key. As with the PGP key, the id fixes it. did:plc
  can replace its rotation keys, and KERI uses new ones at each rotation, but a persona whose
  phrase leaks can only be closed.
- **Signing it all again under a higher number, and the highest counts,** is how an IPNS record is
  updated. Two versions under one number show in KERI that the keys were misused. Here the user can
  make both by mistake, so all take the same one, and the user signs once more.
- **The phrase** is BIP-39's words and checksum, as in wallets and Nostr's
  [NIP-06](https://github.com/nostr-protocol/nips/blob/master/06.md). The top key comes from it
  by a slower KDF of persona's own, not by BIP-39's seed.
- **Keys that add other keys, and answer for them,** are in Matrix's
  [cross-signing](https://github.com/matrix-org/matrix-spec-proposals/pull/1756), with three
  levels: a master key signs a self-signing key, which signs the user's devices. In KERI an
  identifier can delegate to another, and recover it.
  [Keyhive](https://github.com/inkandswitch/keyhive/blob/main/design/convergent_capabilities.md) is
  closest to the rules here: ending a key ends all it let in, unless whoever ends it lets them in
  again, and nobody can end what is above them. Holochain's
  [DeepKey](https://github.com/holochain/deepkey) has rules for how many keys it takes to revoke
  one. In [Keybase](https://keybase.io/blog/keybase-new-key-model) and
  Scuttlebutt's [fusion identity](https://github.com/ssbc/fusion-identity-spec) no device is
  above another. Any Keybase device, or the paper key, can add or revoke another. A fusion
  identity pairs devices under one identity until something breaks it, and then a new one is
  made.
- **A new key that has to agree** is a fusion identity's consent, and in KERI both sides record a
  delegation.
- **A retired key's posts that still count** are in OpenPGP, where the signatures of a key that was
  retired, and not compromised, stay valid, and in
  [Keybase](https://book.keybase.io/docs/server), where one chain for each account shows which came
  before. Without one, someone has to say how far they go. A Keyhive revocation can, by naming the
  newest content its issuer had seen.
- **Closing a persona** is did:plc's tombstone, the one that ends a fusion identity, and KERI's
  abandonment, a rotation to no next keys.
- **A new key signing the history again** is what atproto does when an account's signing key
  changes: a new [commit](https://atproto.com/specs/repository) over the same records.
- **A higher key undoing what a lower one did** is did:plc's recovery, in which a higher
  rotation key may rewrite history for 72 hours, and KERI's, in which a rotation may supersede
  what the compromised current keys signed.

What differs is how they fit together:

- **No server and no total order.** did:plc's directory orders the operations, and KERI's
  witnesses are ones the identifier names. Here, as in Keyhive, any peer serves the keys, and a
  node knows only the newest it has seen.
- **Every node undoes a theft.** The user picks which posts were the thief's, and a node that
  learns of the new key drops them as it takes things in. In did:plc and KERI a recovery cuts
  the log at one point, in atproto the new host restores what a backup held, and in Keyhive what a
  revoked key wrote has to stay. Persona gives up the permanence Scuttlebutt keeps.
- **The user says which copy is the latest.** No service orders the posts, so a restore asks
  the person who wrote them. Two versions of one's posts are then a choice, where in
  Scuttlebutt a forked feed is broken.

## Open questions

- **Finding a peer after a loss.** The phrase gives the persona id but not where its posts are.
  A new device needs a first link, by a room or a saved contact link, to a peer or keeper that
  knows the persona. Without one it waits.
- **With no other device in use, a newcomer waits.** Between a loss and the user's answer, nobody
  can say how far the lost device's posts go. Those who have the posts keep them.
- **Bundle authors as personas.** Admission goes by a bundle author's key, so an author who
  replaces it must be admitted again. An embedder could feed personas into its admission policy,
  which keeps them out of the kernel's install path.
