# seedshell: writing an app

What an app is made of, what it and the shell agree on, and how to build one. The
[README](../README.md) says how to run the shell; [ARCHITECTURE](ARCHITECTURE.md) says how
it holds an app to its consent row.

Anything the shell installs has the same parts, and `browser/app-api.js` is the whole of
what it and the shell agree on. Hello (`assembly/hello-app/`) is the least an app can be,
and the one to copy. Notes (`assembly/notes-app/`) is the next step, a guest of its own that
keeps data, and chat (`assembly/chat-app/`) the reference for an app with a guest of its own.
Jam (`assembly/jam-app/`) is one whose state lives in its view, and whose guest is the room
pipe, as hello's is. Persona, circles and forum
([SOCIAL](SOCIAL.md)) are apps whose guests keep data and serve one another.

Hello is an `app.json` and a page:

```json
{ "app": "hello", "api": 3, "ui": "ui.html" }
```

It names no guest, so its guest is the room pipe. Its view (`ui.js`) talks to the room
through one object, `app`: `onContext` for who and where, `cast` to a room, `onFrame` for
what the room's members cast, and `ready()` once it is listening. A cast goes to the linked
members of a room, a frame is heard only from a member of the room it names, and what a
room holds is the view's to keep.

To start another app, copy `assembly/hello-app/` beside it, give the copy a label of its
own (`app`), and run `npm run build`. Every directory under `assembly/` with an
`app.json` is signed into `bundle/<app>.skb`, the file to drop on the **Apps** tab of two
browsers in one room. The rest of this page is what those files stand on, for an app that
needs more.

## 1. `app.json`: what the bundle is

One file beside the app's sources. Every path in it is relative to it, and only `app` and
`api` must be there. Chat's:

```json
{
  "app": "chat",
  "api": 3,
  "name": "Chat",
  "version": "v3",
  "description": "text + images, rooms and direct chats",
  "guest": ["guest.js"],
  "ui": "ui.html"
}
```

| Field | Meaning |
| --- | --- |
| `app` | The label the app installs under, `[A-Za-z0-9_-]{1,64}`. A node holds one app per label, and the label is also its storage and signing scope. A bundle under a label already installed upgrades or replaces that app (see [Protocol interop](#protocol-interop)). |
| `api` | The version of the shell contract the app was built for. The shell refuses any other by name, so a bundle from before a contract change is never installed and left silent. |
| `name`, `version`, `description` | What the app's row in the shell says. The name is the label unless given. |
| `protocols` | The protocol ids the app claims. A peer's frame under one of them reaches its guest, and they are the only ids its guest may send under. The builder tells the guest them too, as `APP.protocols`, since a guest is handed its config and not its manifest's claims. Left out, the one id the label spells, which is what chat and jam claim. |
| `services` | The local service ids the app claims: other apps on the node that require one of them call its guest. Each id has one holder on a node. May be left out. |
| `requires` | Everything its guest reaches: `_net` (the network), `identity` (signing as this node, in its own scope), `fs` (a keyspace of its own), `timer` (one wake), or a service id another app claims. The shell grants no other host service, and the consent row shows the list. An app reaching another app's service is installed only once an app serving it is, and an app another stands on is removed only after it. Left out, `_net`. |
| `guest` | The guest's source files, joined in order behind seedkernel's op-frame and the prelude (`browser/bytes.js`, and guest-lib's `net.js`, `base.js` and `context.js`), which the builder puts in front. A library two apps share is one more path. Left out, the guest is the room pipe (`guest-lib/room-pipe.js`). |
| `ui` | The view, an HTML page, with any stylesheets and scripts it names. Left out for an app with nothing to show. |
| `modules` | Pure WASM modules, by the name the guest calls each, each a built `.wasm`. May be left out. |

`npm run build:apps` signs it, with every other app. The name, version,
description and view go into the signed manifest (`guest.config.shell`), so they are
vouched for by the same key as the code.

A bundle signed elsewhere need not have that entry. One without it, such as a storage
service built by its own repo, is installed like any other: its row names it by its label
and shows what it serves and reaches, it has no view, and the shell never calls its guest.
It is reached by peers under its protocols and by other apps under its services.

## 2. The guest: the app's behaviour

Confined JS with one way out, `host.call(name, bytes)` (seedkernel §12.2), and an
entrypoint for each kind of caller it takes (seedkernel §12.3). The shell hands it a few
things and reads none of the answers. Each answer goes to the view, to the peer that asked, or is nothing.

| Caller | Entrypoint | Sent | Its answer |
| --- | --- | --- | --- |
| A peer | `onPeer(sender, frame)` under a protocol the app claims. The sender's key is the one the transport authenticated; the guest never verifies anything. | When the frame arrives. | To a request, the **reply**, for that peer alone. To a one-way frame, **render bytes**, for the view. |
| The shell, op `ctx` | `onHost([3]["ctx"][JSON])`: the node's context, below. | After the install, and when the context changes. A guest that threw at it is told again then, and once the app that serves `names` has taken something in. | Render bytes too. |
| The shell, op `next` | `onHost([4]["next"][key 32])`: do one thing there is to do with that linked peer. | Again and again until there is no more: with each peer once the app has taken the context, with one whose frame came, and with all after a call of the app's view, or once an app whose service this one requires had something to do. Each peer has its own turn, so one asleep holds up nothing but its own. | Empty for nothing to do, one byte for something no view has to know, or render bytes. One that throws is asked again after a second, then two, up to every half minute. |
| The shell, op `ui` | `onHost([2]["ui"][bytes …])`: whatever the app's own view posted with `call`. | When the view calls. | The **answer** to that call. |
| The shell, op `boot` | `onHost([4]["boot"][note …])`: the note this app kept with the seed the node booted from (`boot`, under The view), or an empty one when the node's key is its own or another app's seed gave it. So an app knows from its first op whose key it holds. | Once after each install, before the context. | Render bytes. |
| The shell, op `names` | `onHost([5]["names"])`, to the app that claims the `names` service alone. | After each `ctx` it is told, each one-way peer frame it answers, and each of its view's calls. | UTF-8 JSON `{ [key]: nick, version }`: what it calls this node and each peer it can name, and a number it moves when what it knows of keys does, and as it starts. The shell puts them in the context (`nick`, `nicks`, `namesVersion`), so every app is told once that number moves. |
| Another app | `onApp(app id, bytes)` under a service the app claims. | When that app calls. | The **answer** to that call, which goes back to that app's guest and nowhere else. |

The shell calls only a guest whose bundle has a `shell` entry, so the last row is the only
caller of one without.

A caller the guest defines no entrypoint for is refused, so a guest never tells its callers
apart: what reaches `onApp` came from an app on this node, and what reaches `onPeer` from a
peer. An install is refused when the guest cannot serve what its manifest claims: `onPeer`
for its protocols, `onApp` or `onHost` for its services, and `onHost` for the timer.
The builder puts a prelude in front of every app's guest: `browser/bytes.js` (`toHex`,
`fromHex`, `concat`, `EMPTY`, `toJson`, `fromJson`), and guest-lib's `net.js` (`netSend`),
`base.js` (integers as bytes, `Reader`, `fs`, `sha256`, `isId`, `signedBy`, `peerJson`,
`oneByOne`, `once`, `eachPeer`, `sendAs`, `answerView`) and `context.js`, which defines `onHost`
and `onPeer`, so a guest is written as what it does with each caller:

```js
guest.peer = (caller, frame) => …;   // a peer's frame: its reply as bytes, a render, or null
guest.view = async (msg) => …;       // the view's call, an object: its answer
guest.context = (ctx) => …;          // the context changed
guest.linked = (peer) => …;          // a peer is linked: what there is to do with it (`todo`)
guest.look = (peer) => …;            // no job is left with it: whether there is more to do
guest.boot = (note) => …;            // the boot note: a render; by default { type: "boot", note }
guest.names = () => …;               // serving `names`: { [key]: nick } as UTF-8 JSON
guest.defer = true;                  // every entrypoint defers, to wait on peers' replies
```

**Between a view and its guest a message is an object, in which any value may be bytes.**
It travels as UTF-8 JSON, with each Uint8Array in it replaced by `{ $bytes: [offset,
length] }` into a tail after one 0 byte, which JSON text never holds; one with no bytes is
plain JSON (`toJson` and `fromJson`, `browser/bytes.js`). So audio and images
never become text. A guest answers a view with an object, and renders to it an object with
a `type`, such as notes' `{ type: "changed", room }`. The calls one app makes of another
use the same `toJson`, which is how Persona's pictures reach forum's view as bytes. Only
`guest.peer` answers bytes as well: a request's reply, which goes back to the peer.

The context it keeps itself, as `context`: the rooms and linked peers a guest decides with
(`inRoom`, `linkedIn`, `linked`). Its view has it from the shell. A guest
that asks peers and waits for their replies sets `guest.defer`, so a peer's own request of
this node gets in meanwhile (seedkernel §12.2, `__deferred`); persona, circles and forum
do. The note an app kept with the seed the node booted from goes on to the view too, as `{
type: "boot", note }`, unless `guest.boot` says otherwise; an empty one goes nowhere,
since it says nothing. To send, a guest calls `_net` (`netSend` in
`assembly/guest-lib/net.js`); to draw, it answers the view, or calls its own module by
name.

**What an app reads from its peers it reads as jobs.** `todo(peer, name, job)` has `job()` done with
that peer, and the `next` op does one a call, in turn:

- **A job is small.** It reads a little from its one peer and keeps it, and asks for what follows
  from that as more jobs. So all of a large space comes, a few things at a time, however slow the
  line is, and no call runs out of time over it.
- **A job decides nothing.** What is shown, and who may do what, is worked out from what is held,
  whatever order it came in.
- **A job is there once,** by its name, however often it is asked for before it is done. The last asked
  for takes the place of the others, so the name has to say all that the job is to read. Asked for
  again while it runs, it is done again after the others.
- **It stays until the peer has answered.** A peer that lets a request go unanswered is asleep, most
  likely, and is asked nothing more until it is heard from or its next turn comes (`sendAs`). One no
  longer linked takes its jobs with it.
- **It answers a render** where the view is to see something new, or nothing.

A view's call that changes something first asks the peers it depends on, all at once (`eachPeer`),
so it waits for those asleep once.

`assembly/guest-lib/room-pipe.js` is a guest whole, and sets `guest.peer` and `guest.view`. On
the wire a message is `{ room, msg }` under the app's first protocol. The pipe reads the room,
and `msg`, an object, is the view's:

| What the view asks (`ui`) | |
| --- | --- |
| `{ room, msg }` cast | It goes to every linked member of the room. |
| `{ room, to, msg }` tell | It goes to one member of the room. |

| What it renders | |
| --- | --- |
| `{ type: "frame", from, room, msg }` | A peer's message, passed on only if its sender is a member of the room it names. It stays in `msg`, so a peer can send nothing that passes for another render. |

An app that needs more than the pipe lists a guest file of its own behind it and sets
`guest.peer` or `guest.view` again, handing the rest to the pipe's.

A peer's frame is a request or a one-way frame, as its sender sent it (`netSend` with or
without `reply`). The answer to a request is the reply: it goes back to the asking peer,
and the view never sees it. The answer to a one-way frame reaches nobody else, so the shell
hands it to the view as render bytes (seedkernel's `onInbound` says which it was). So an app
asks a peer with a request and gets the answer back in the same call, and tells its view of
a peer's news by answering a one-way frame. Asking its own guest is another matter: what a
guest answers the `ui` op goes back to the call the view made.

The **context** is UTF-8 JSON, with every key and room id in lowercase hex and every list
in order, so the same context is always the same bytes. A guest reads it with the op-frame
prelude's `utf8Decode`, since its realm has no `TextDecoder`:

```json
{
  "type": "context",
  "api": 3,
  "me": "<this node's key>",
  "nick": "<what the names app calls this node, or empty>",
  "rooms": [{ "id": "<room id>", "name": "cats", "members": ["<key>"] }],
  "linked": ["<key>"],
  "contacts": ["<key>"],
  "nicks": { "<key>": "<what the names app calls that peer>" },
  "namesVersion": 0,
  "lost": 0
}
```

It is the shell's to know and the same for every app: rooms are joined on the Network
tab. A room's members are the keys the relay lists there that have proved to this node
that they know the room's name, so a key the relay seats in a room of its own accord is
none. Nicks are not the shell's: they are what the app serving `names` answers to the
`names` op, if one is installed, and none otherwise. Any app may claim `names`, and no
app needs it: an app reads nicks from the context, or calls the service itself. A contact's
secret is never in it. A view hears it as `app.onContext`, and `app.nameOf(key)` reads a
peer's nick out of the last one. `lost` is when an app that signs (`requires` has `identity`)
last lost what it kept here, in ms, or 0: it was cleared or removed, or the browser dropped the
store and not the key. What was signed is then still with peers, and the persona app has the
user confirm what came back before anything more is signed.

The context does not say when another app's service has something new. The shell hides the
views not in front and never loads one again, so a view that shows what other apps serve
reads it again when the shell says it is shown (`app.onShown`), as forum's overview does.

## 3. The view: `ui.html`

An HTML page, signed and loaded as one self-contained document. It can be written as
several files: a `<link rel="stylesheet" href="ui.css">` or a `<script src="ui.js"></script>`
naming a file by its path from the page is replaced by that file's text when the bundle is
built (`readView` in `scripts/app-source.mjs`), so the page opens in a browser as it stands
and travels as one. Nothing else can be named: there is no file beside a view once it is
running. Chat's view is three files and the view library, and jam's has two more scripts
beside its own.

The shell loads it into an iframe sandboxed `allow-scripts allow-forms
allow-downloads` from a `blob:` URL, so it has no access to the page's keys. A view may
hand the user a file it has put together, as a link to a blob of its own, which is how
jam saves a track; it reads and writes nothing on disk.

A view reaches nothing but its guest. What an app reaches is what its guest reaches, which
is on its consent row; a view is granted nothing, and the shell holds it to that
(`browser/view-guard.js`). The page loaded is the author's with two things put in front:

- **A Content Security Policy of its own**, `default-src 'none'` and little given back.
  No request leaves a view: no `fetch`, no WebSocket, no image, stylesheet or font from
  anywhere, no form sent, no script that names a file. What it shows is its own inline
  styles, images and media it holds as `data:` or `blob:`, and fonts as `data:`. It may
  run WASM, and a worker made from a blob.
- **A prelude**, the one script the policy lets the parser run. It takes
  `RTCPeerConnection` out of the page, since a peer connection asks whatever server its
  script names and no policy governs that, and then runs the view's own scripts, where
  they stood and in order.

So a view is written with these in mind:

- Its scripts run as the page is parsed, as written, but they are run by the prelude and
  not the parser. An **inline handler** (`onclick="…"`) and a `javascript:` URL are the
  parser's and do not run: listen with `addEventListener`. A script the view makes itself
  (`document.createElement("script")`) runs if it carries its code; one that names a file
  loads nothing, and nor does `import()` or a worker's `importScripts`.
- There is **no WebRTC** in a view, and no frame it makes gets one: a frame inherits the
  policy, so nothing runs in it but the same prelude.
- Nothing outside the bundle can be loaded, a font or a script from a CDN included. What
  a view needs travels in it.

One thing is left that no policy stops: a `<link rel="preconnect">` or `dns-prefetch` opens
a connection to, or looks up, a name of the view's choosing. Nothing is sent on it but the
name, and the name is the view's to choose: so a view can tell a server it names a little
at a time, and hears nothing back.

The same opaque
origin is refused the camera and microphone, which is why a call is the shell's. Nor will a
media element there load a `blob:` URL: in Chromium an `<audio>` given one stalls without
an error, so a view that plays audio decodes it with Web Audio, as jam's does. Each
installed app has its own, kept until the app is removed or replaced. It talks to the
shell only via `postMessage`:

| Direction | Message | Meaning |
| --- | --- | --- |
| view → shell | `{ type: "ready" }` | Sent once on load. The shell hands the view the last context, once there is one, then flushes any renders queued while it loaded. |
| view → shell | `{ type: "call", id: integer, bytes: Uint8Array }` | Bytes for the app's own guest (its `ui` op). The shell does not read them. `id` is the view's to choose, and comes back on the answer. |
| shell → view | `{ type: "answer", id, payload: Uint8Array }` | What the guest answered that call, which may be nothing. Every call is answered: one whose guest failed gets `{ type: "answer", id, error: string }` instead. |
| shell → view | `{ type: "render", payload: Uint8Array }` | The context, given as the guest is told it, since a guest may wait on peers while it takes one in; or render bytes the guest answered, to a peer's frame or to the context. The shell does not read those: they are a message of view-lib's and guest-lib's (The guest). |
| shell → view | `{ type: "shown" }` | The view is in front again: the App tab was opened with it as the active app. The shell hides a view and never loads it again, so this is all it hears of it. |
| view → shell | `{ type: "conv", room?: hex, to?: hex }` | The conversation now open, a room or one peer, or neither for none. A call started from the shell is with it; an app that never says calls every linked peer. |
| view → shell | `{ type: "contact", peer: hex }` | Make a peer a contact, so the link to it outlives any shared room. Only of a peer the node shares a room with or is linked to, which are the ones a view is told of: a key from anywhere else is refused, and is the user's to add on the Network tab. |
| view → shell | `{ type: "keys", id, seeds: [Uint8Array 32] }` | The public node keys these master seeds give, `[ed pk 32][ml pk 1952]` each, up to 16: what seedkernel derives from a seed (`deriveNodeKey`, `deriveHybridKey`), which only the page's crypto can. Nothing of this node's own goes back. |
| shell → view | `{ type: "keys", id, keys }` | The answer, or `error`. |
| view → shell | `{ type: "boot", seed: Uint8Array 32 | null, note: Uint8Array, keep?: boolean }` | Restart the browser as the node `seed` gives, which is how a persona app makes the node a device of a persona. Only from a click in the view, and the user is asked first. The shell keeps the seed and the note (at most 16 KiB) on the device, and hands the note back to this app (`boot` op) after every boot. The browser is one node, so every tab of it is that node, run by one at a time. `seed: null` goes back to the browser's own key. A node starts with an empty store, unless `keep` is set: what the apps kept then comes along, unless another app gave this node's key. A boot the shell does not do is never silent: it posts the view `{ type: "boot-refused", why }`, for a note over 16 KiB or an empty one with a seed (empty is what an app hears of a key it gave no seed of), an ask not made from a click, or one the user declined. |

So a view and its guest learn of rooms, peers and nicks together, and never hold different
pictures.

A view need not write any of that. `assembly/view-lib/app.js`, named in a script tag ahead
of the view's own (`<script src="../view-lib/app.js"></script>`), is the same door as one
object, with `toHex`, `fromHex`, `concat`, `toJson` and `fromJson` (`browser/bytes.js`) beside it:

| | |
| --- | --- |
| `app.ready()` | The view is listening. |
| `app.call(msg)` | An object for the guest. A promise of its answer, or null for none, rejected if the guest failed. |
| `app.ask(msg)` | The same of a guest that answers with `answerView`: an error it answers is thrown. |
| `app.on(type, fn)` | `fn(msg)` for each render `{ type, ... }` of that type. |
| `app.onContext(fn)` | `fn(ctx)` for the context. |
| `app.nameOf(key)` | What a peer, or this node, is called in the last context: its nick, or the start of its key. |
| `app.onBoot(fn)` | `fn(note)` for the note this app kept with the seed the node booted from, as bytes. At once if it has come already. |
| `app.onShown(fn)` | `fn()` each time the view is in front again. |
| `app.conv({ room })`, `app.conv({ to })`, `app.conv()` | The conversation now open. |
| `app.contact(peer)` | Make a peer a contact. |
| `app.keysOf(seeds)` | A promise of the public node keys those seeds give. |
| `app.sign(seed, msg)` | A promise of a hybrid signature over `msg` by the key `seed` gives, under the app's own scope, which its guest's `identity/verify-hybrid` checks. |
| `app.boot(seed, note)` | Ask to restart the browser as the node `seed` gives, with `null` as its own key, or with `undefined` as the node it is, with another note. |
| `app.cast(room, msg)` | With the room pipe: an object to every linked member of a room. |
| `app.tell(room, to, msg)` | With the room pipe: an object to one member of it. |
| `app.onFrame(fn)` | With the room pipe: `fn(from, room, msg)` for a peer's message, its `{ type: "frame" }` render. |

Rooms and peers are named by id in hex, as the context names them.

## 4. Modules: pure compute, optional

A pure WASM transform the guest calls by name, with no I/O and no authority. Its ABI is
seedkernel's ([BUNDLE §4](https://github.com/arj03/seedkernel/blob/main/docs/BUNDLE.md#4-the-wasm-module-abi)). No app here has one.

## Building it

`npm run build` signs every app under `assembly/`, and `npm run build:apps` does that
alone, without the vendored runtime. One app is signed by naming its
directory:

```sh
npm run build:apps -- assembly/my-app      # → bundle/<its label>.skb
```

There is no in-browser signing: anyone
installing a custom app builds their own `.skb`. Admission trust is purely "did I
consent to install this bundle", never "did I sign it as myself".

## Chat, the reference app

Text and images, written to a room or to one peer. All of it is in `assembly/chat-app/`.

**A frame** on the wire is a message in `toJson`: `{ room, text }` to a room, by its id on
the relay, or `{ to, text }` to one peer, by its key, with `image`, a JPEG's bytes, in place
of `text` for a picture. The shell never reads one, and the view never sees one: it hands
the guest `{ conv, text }`, or `{ conv, image }`, a conversation being a room's id or a
peer's key, and the guest writes the frame.

A message is written to a room or to one peer, never to everyone linked. A node can be in
several rooms at once, so a room message names its room.

**The guest** (`chat-app/guest.js`) does three things with a frame. Its own, from
the view, it sends to the linked members of the room, or to the one peer. A peer's it
draws only if it is for this node: a room frame from a member of that room, or a direct one
addressed to this node. A frame with neither text nor an image is not drawn. And either way it
draws the frame, and answers what was drawn: a peer's frame as a render, and the view's own
as the answer to the call that sent it, which is the local echo.

**What the view draws** is `{ type: "said", from, conv, text }`, or `image` in place of
`text`, its conversation the room, or the other party.

A sender's nick is not in a frame or a render. It is the names app's, and the view reads
it out of the context.

## Protocol interop

A frame carries a *protocol id*, not an app name. An app's signed manifest claims
its ids (`protocols` in its `app.json`; every chat app claims the one id `chat`), and
installing an app is what routes them, so two peers running different authors'
chat apps, or different versions of one, interoperate as long as both speak the
protocol, and neither had to point anything at anything. A claim has one holder, so a
node runs one chat app at a time, beside any apps that claim other ids. A second one
under the same `app` label **replaces** the first: accept a peer's Offer and their app
becomes the one this node chats with. The author's own next version upgrades in one
click; a different author's app asks first, because it takes over the label's data and
signing scope along with the slot (seedkernel §12.5). One under a different label is
refused while the first holds `chat`: remove the first to install it.

## Troubleshooting

- **An app's message never leaves, and Diagnostics says it `does not claim` a protocol.**
  An app sends only under the protocols in its own `protocols`. Add the one it sends under
  there, which also makes it the app that receives it on this node.
- **A button in a view does nothing, or a font or image is missing.** An inline handler
  (`onclick="…"`) does not run, so listen with `addEventListener`; and nothing loads from
  outside the bundle, so a view carries what it shows ([The view](#3-the-view-uihtml)).
