# Persona, circles and forum: how they fit together

Persona says who wrote something, circles who is in, and forum what they said. Under them,
threadstore keeps the signed posts, and blobstore the actual content. Each has docs describing
them in detail. This one says what none of them can: what each leaves to the others, and why it
is split there. After that come [who can read it and who keeps
it](#who-can-read-it-and-who-keeps-it), and how to [run a keeper](#keeper-mode).

## How they fit together

```
   forum ────── who is in? ──────▶ circles
     │                                │
     └───── whose key is this, ───────┤
            and does it count?        ▼
                                   persona

   inside each of the three:       threadstore   signed posts, stored and synced
                                   blobstore     the texts and images they name
```

| Part | What it says | What it leaves to others |
| --- | --- | --- |
| [Persona](PERSONA.md) | Which person a key is, and how far what it signed counts. | What was signed in the other apps. |
| [Circles](CIRCLES.md) | Which people are in, and what each may change. | Which keys they have, and what they say. |
| [Forum](FORUM.md) | What a thread shows, and what a node keeps of it. | Who wrote it, and who may read it. |
| [Threadstore](THREADSTORE.md) | What an author signed, and what is missing of it. | What a post means, which keys count, and who may read. |
| [Blobstore](BLOBSTORE.md) | The bytes a hash names. | Which hashes matter, and who may read. |

**Each asks only those below it.** Circles needs persona, and forum needs both, so they are
installed in that order. Persona needs neither.

An example of **one reply, through all five.** Ann replies in a circle's thread from her phone:

1. **Forum** on her phone tells the members linked that the thread has news. Bob's reads it
   from her.
2. What comes is Ann's, signed by the phone's key. **Circles** says that Ann is in.
3. **Persona** gives the key, and says that it is in use. **Threadstore** checks the signature
   with it, and that the posts extend what Bob already has from Ann.
4. **Blobstore** fetches the reply's text, and checks it against the hash the post names.
5. **Forum** works out what the thread shows from all the posts Bob has, and draws it with
   Ann's nick and profile picture it gets from persona.

**Each app has a clear responsibility,** so a change is made in one place and the others follow:

- **Ann's phone is stolen, and she retires it.** Persona says how far its logs count, and the
  other apps are given none of its posts past there. So what the thief wrote is gone from the
  forum, and someone only they let into a circle is out. Neither app has a rule about thieves.
- **Ann kicks Carol.** Circles says who is in, so the forum takes no new posts of hers and
  serves her none. It has no rule about kicks.
- **Ann gets a new phone.** Nothing changes in the circle or the forum, as the member and the
  author are Ann, and not a key.

## The rules

Persona, circles and forum each have their rules for deciding what is allowed defined in one
place. A rule set is handed the posts a node holds, and goes by those: it asks nobody, waits
for nothing and looks at no clock. The rest of the app reads posts from peers, which decides
nothing, and draws what the rule set says.

That gives three things:

- **All who hold the same posts agree,** in whatever order they came, so nothing has to be
  settled between nodes.
- **A rule set can be tried on everything.** It needs no nodes and no network, so a test runs it
  on every history of a few steps, and on long ones at random, a thief's among them. It compares
  the file that ships with the words of its document, written out a second time. This makes
  the rules easier to reason about, and finds logic bugs, such as a kick that brought back
  someone another member had let in.
- **What is left to test together is that they fit:** that one retire settles all three apps,
  or that a peer asleep holds up nobody else (`test/social.test.mjs`).

The two stores have rules of their own, for what to take from a peer and what to keep, and are
tested by themselves too.

| What is decided | In words | Its file, in `assembly/` | Its test |
| --- | --- | --- | --- |
| Which keys a persona has, and where the logs of a retired one end | [PERSONA](PERSONA.md#which-keys-count) | `persona-app/keys.js` | `test/persona-keys.test.mjs` |
| How much of a log counts then | the same | `countOf` in `guest-lib/persona-restore.js` | the same |
| Who is in a circle, and what each may change | [CIRCLES](CIRCLES.md#the-membership-rule) | `circles-app/rule.js` | `test/circles-rule.test.mjs` |
| What the posts of a space show, and which texts and images are held for good | [FORUM](FORUM.md#what-is-held-for-good) | `forum-app/rule.js` | `test/forum-rule.test.mjs` |
| Which posts are taken from a peer | [THREADSTORE](THREADSTORE.md#checking-what-comes) | `threadstore/threadstore.js` | `assembly/threadstore/test/` |
| Which bytes are kept, and for how long | [BLOBSTORE](BLOBSTORE.md#the-model) | `blobstore/blobs.js` | `assembly/blobstore/test/` |

## What binds them

**Each app carries the stores itself.** Threadstore and blobstore are a guest file each, signed
into all three bundles, and not apps to ask. Seedkernel checks a signature only under the scope
of the app that asks (`identity/verify-hybrid`, seedkernel §12.2), so only circles can check
what circles signed. That is why the forum asks circles who is in, and does not read the
circle's posts itself.

**Persona reaches into the other apps by two files,** which they list in their `app.json`:

- `guest-lib/persona-names.js` asks persona who signs, for threadstore and for the app.
- `guest-lib/persona-restore.js` stands between the app and threadstore, and gives the app only
  the posts that count. It also tells persona how far each device's logs go in that app, as
  only the app has them, and a retire has to say it.

So threadstore never learns why a key stopped counting, and the rules of circles and forum
never have to deal with it.

**An app's parts share its protocol.** Each message is an object whose key names the part it is
for, `{ threadstore: frame }` or `{ blobs: frame }`, so the parts know nothing of each other
but their names. Circles adds its own for requests to join.

**An app tells its members of news itself** ([below](#passing-news-on)), as threadstore only
answers who asks.

**When a peer links, each app catches up by itself.** Persona asks who the peer is, and what is
new of the personas it holds. Circles asks which circles it may read there. Forum reads the
spaces the two share, and looks again once circles says that others are in one. So it does not
matter which of them is first.

**The shell knows nothing of personas.** A device's key is the node's key, which only the shell
can set, as it starts the node. So the shell offers any app three things
([APPS](APPS.md#3-the-view-uihtml)): the public keys that seeds give, a signature by a seed's
key, and a restart as the node a seed gives. Persona is made of those:

- Its view makes the top key's seed and the persona's id from the phrase. The guest works out
  what that key is to sign, the view has the shell sign it, and the guest stores it.
- Then the view asks for a restart with a new random seed, and the persona's id in the note
  kept with it.
- The phrase and the top key's seed are in the view alone, while the phrase is shown or typed.

The shell learns nicks the same way, from whichever app serves `names`. Persona does, and so
chat and jam call people by their persona's nick too.

## Passing news on

Ann, Bob and Cat are in one circle, and Ann is linked to Bob alone. **Whoever takes something
new tells the members linked to them who were not told,** and says who was. So Bob tells Cat, as
Ann's message names only Bob. Were Ann linked to both, it would name both, and Bob would have
nobody to tell. Each post makes a tree of its own that way, out of the links there are, and
nobody keeps one or mends it when a member leaves.

- **It does not matter how something new came,** by such a message or as two peers linked. It is
  passed on once its texts are here too.
- **The news itself is not in the message,** and it proves nothing: whoever gets one reads from
  who sent it. One may always be told twice. They then read nothing new, and pass nothing on, so
  who was told is only there to save messages.
- **Who was told may not have read it,** if Ann closed her laptop first. So once she is gone,
  one of those who have it tells the others again. Each waits a random while first, a quarter of
  a second at most for each peer linked to it, and does not tell whom another told by then. One
  linked to nobody who has it gets it once it is.
- **Who was just let in is told too.** It may have asked a member who did not know yet that it
  is in, and was refused. That member tells it once it knows.

Circles and forum share `assembly/guest-lib/news.js` for this. Each sends under its own protocol,
one-way, with the members told by the first 8 bytes of their keys:

```
{ news: { context, threads: [thread], told: [start of a key] } }
```

Persona sends `{ news: {} }` to every peer but the one it learned from, as anyone may read it.

## Starting with them

Install persona, circles and forum, in that order. **Create your recovery phrase before you
join or create a circle:** it makes a new persona, which is in none of the circles this browser
was in. The Persona app explains each step where you take it.

## Who can read it, and who keeps it

In a circle only its members can read and write, and in a room anyone who has its name can.
Nobody can read it on the wire: every link between peers is encrypted, and the relay only
passes it on.

What is kept on disk is not encrypted, in a browser or at a keeper. That is less of a risk than
it sounds: whoever gets into a member's device can open the app and read its circles anyway,
and a keeper is a member too, so the keys would be on the same machine. It is still a risk to
remove one day, above all for the keeper, which stores a lot of data for peers.

Nothing makes others forget. Someone removed from a circle keeps what they have, and what you
delete is gone from view for everyone who hears of it, but can stay on some disks for a while.
That is so that what a thief deletes can be brought back.

Everything you write is kept in your browser, and other peers hold what they have read of it.
A member can choose to keep all your posts, and a keeper keeps everyone's in its circles.
Persona and forum show who keeps what of yours.

## Keeper mode

A keeper is a storage box for circles: an always-on node with no page that joins circles like
any member and keeps every member's data whole: their persona, and their posts and images in
the circle's forum. **It keeps nothing of a room's forum,** and is in no room.

It runs on the [seedkernel](https://github.com/arj03/seedkernel) binary, 0.5.2 or later, with
the same three bundles as a page. In a page the shell tells the apps who is linked and has them
do what there is to do; here a small app beside them does, `keeper.skb`.

```sh
seedkernel --relay ws://<relay key>.<secret>@<host>:8080 --key keeper.key --dir keeper-data
           --policy policy.json --transport-config transport.json
           --bundle persona.skb,circles.skb,forum.skb,keeper.skb --op start </dev/null
```

| File | What is in it |
| --- | --- |
| `policy.json` | `{ "authors": ["<author>"] }`, the author who signed the bundles, as a release names it. |
| `transport.json` | `{ "linkIdleTimeoutMs": 0, "requestTimeoutMs": 4000 }`, so that quiet links stay up. |

In a checkout, `node node_modules/seedkernel-wasm/build/host/loader-node.js` takes the same
command line as the binary. Neither dials `wss://`, so the relay has to be reachable at
`ws://`.

**To keep a circle.** While it runs, do once from another terminal what a user does in the page:
give it a nick, ask to join with the circle's code, copied from **Circles**, and have the forum
keep every circle's posts.

```sh
echo '{"op":"profile","nick":"keeper"}'     | seedkernel --dir keeper-data --op ui --app persona
echo '{"op":"knock","code":"<circle code>"}' | seedkernel --dir keeper-data --op ui --app circles
echo '{"op":"keep"}'                         | seedkernel --dir keeper-data --op ui --app forum
```

It asks to join, as anyone does, so nobody can put a keeper in a circle it was not told to ask
for. All three are kept on disk, so a keeper restarted before anyone accepts goes on asking,
for a week. The last call also answers what is held of each circle; make it again to see that.

**To link to it.** It prints its key, on the first line, and its contact secret. Each member adds
it with those on the **Network** tab, under **Add peer**, on the same relay. One of them then
presses **Accept** on its request.

**A member's way back.** A member whose browser was cleared, or who restores a persona on a new
device, gets everything back from a keeper it links to. Circles gets the circle
([CIRCLES](CIRCLES.md#sync)), and forum then the posts. Any member linked gives what it holds,
but the keeper holds everything and is always on.

**What it is made of.** Its store is a directory (`--dir`), and its key a file (`--key`), minted
on its first start. It is a persona of that key, as a browser with no phrase is. So after a
restart it is the same peer and the same persona, holding the same data. It writes nothing else.

## Troubleshooting

- **The forum shows no circles.** Install Circles, and be in a circle: ask to join with its
  code, and have a member you are linked to accept.
- **Nobody sees my request to join.** It reaches only the members you are linked to now or
  link to later: join a room with one of them. A member who holds you in already drops it.
- **A circle member shows `key not known yet`.** A member's persona comes from a linked peer
  that has it; link to the member, or to whoever let them in.
- **A cleared browser does not get its circle back from the keeper.** Check that both are on
  the same relay and the browser added the keeper as a peer, that the browser has the same key
  as before (a persona's, or its own), and that the keeper asked to join the circle and a member
  accepted it: the forum's `keep` call names the circle once it is in.

## Open questions

Each design keeps its own: [PERSONA](PERSONA.md#open-questions),
[CIRCLES](CIRCLES.md#open-questions), [FORUM](FORUM.md#open-questions),
[THREADSTORE](THREADSTORE.md#open-questions) and [BLOBSTORE](BLOBSTORE.md#open-questions).
[CIRCLE-STATE](CIRCLE-STATE.md) is an idea, not built: how a circle's members know how far
the others have got.
