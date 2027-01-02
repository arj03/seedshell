# seedshell: writing an app

What an app is made of, what it and the shell agree on, and how to build one. The
[README](../README.md) says how to run the shell, and [ARCHITECTURE](ARCHITECTURE.md) how a
message travels through it, and how it holds an app to its consent row.

Hello is the least an app can be, an `app.json` and a page:

```json
{ "app": "hello", "api": 3, "ui": "ui.html" }
```

It names no guest, so its guest is the room pipe. Its view (`ui.js`) talks to the room through
one object, `app`: `onContext` for who and where, `cast` to a room, `onFrame` for what the
room's members cast, and `ready()` once it is listening. What a room holds is the view's to
keep.

To start another, copy the app nearest to it, give the copy a label of its own (`app`), and run
`npm run build`. Every directory under `assembly/` with an `app.json` is signed into
`bundle/<app>.skb`, the file to drop on the **Apps** tab of two browsers in one room.

| Under `assembly/` | Copy it for |
| --- | --- |
| `hello-app/` | A view and nothing else. |
| `notes-app/` | A guest of its own, which keeps data. |
| `chat-app/` | A guest that writes to rooms and to single peers. |
| `jam-app/` | State that lives in the view, over the room pipe, with audio. |
| `persona-app/`, `circles-app/`, `forum-app/` | Guests that keep signed data, sync it, and serve one another ([SOCIAL](SOCIAL.md)). |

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
| `app` | The label the app installs under, `[A-Za-z0-9_-]{1,64}`. A node holds one app per label, and the label is also its storage and signing scope. |
| `api` | The version of the shell contract the app was built for. The shell refuses any other by name. |
| `name`, `version`, `description` | What the app's row in the shell says. The name is the label unless given. |
| `protocols` | The protocol ids the app claims: a peer's frame under one of them reaches its guest, and its guest may send under no other. The guest has them as `APP.protocols`. Left out, the one id the label spells. |
| `services` | The local service ids the app claims, which other apps on the node may call. Each id has one holder on a node. |
| `requires` | Everything its guest reaches: `_net` (the network), `identity` (signing as this node, in its own scope), `fs` (a keyspace of its own), `timer` (one wake), or a service id another app claims, which has to be installed first. The consent row shows the list. Left out, `_net`. |
| `guest` | The guest's source files, joined in order. A library two apps share is one more path. Left out, the guest is the room pipe. |
| `ui` | The view, an HTML page. Left out for an app with nothing to show. |
| `modules` | Pure WASM modules, by the name the guest calls each, each a built `.wasm`. |

The name, version, description and view go into the signed manifest (`guest.config.shell`), so
they are vouched for by the same key as the code. A bundle signed elsewhere need not have that
entry. One without it, such as a storage service, is installed like any other: its row names it
by its label, it has no view, and the shell never calls its guest, which hears only from peers
and other apps.

## 2. The guest: the app's behaviour

Confined JS with one way out, `host.call(name, bytes)` (seedkernel §12.2). The builder puts a
prelude in front of it, so a guest is written as what it does with each caller. This is Notes',
but for the two helpers that read and write its storage:

```js
const NOTES = "notes";      // the protocol it claims, which its label spells

// The view asks for a room's notes, or adds one, which also goes to the room's linked members.
guest.view = (request) => answerView(request, async ({ room, text }) => {
  if (text) {
    await keep(room, { by: context.me, text });
    const frame = toJson({ room, text });
    const send = (p) => netSend(fromHex(p), NOTES, frame).catch(() => {});
    await Promise.all(linkedIn(room).map(send));
  }
  return { notes: await notesOf(room) };
});

// A peer's note is kept only from a member of the room it names. The answer goes to the view.
guest.peer = async (caller, frame) => {
  const { room, text } = peerJson(frame) ?? {}, by = toHex(caller);
  if (typeof text !== "string" || !text || !inRoom(room, by)) return null;
  await keep(room, { by, text });
  return { type: "changed", room };
};
```

| Handler | Called when | Its answer |
| --- | --- | --- |
| `guest.view(msg)` | The app's own view calls. | The answer to that call. |
| `guest.peer(caller, frame)` | A peer's frame comes under a protocol the app claims. `caller` is the key the transport authenticated. | To a request, the reply, as bytes, for that peer alone. To a one-way frame, a render for the view, or null. |
| `guest.context(ctx)` | The context changed. | None. |
| `guest.app(ask, app)` | Another app, whose id is `app`, calls a service this one claims, in JSON. | JSON, back to that app and nowhere else. |
| `guest.linked(peer)`, `guest.look(peer)` | A peer is linked; no job is left with one. | None: they note what there is to do with it (`todo`, below). |
| `guest.boot(note)` | Once, before the context, with the note this app kept with the seed the node booted from, or an empty one when this app gave no such seed. | A render. By default `{ type: "boot", note }`, or nothing for an empty one. |
| `guest.names()` | The shell asks an app serving `names` what peers are called. | `{ [key]: nick, version }` as UTF-8 JSON, `version` being a number it moves when what it knows of keys does, and as it starts. |

What the prelude gives (`browser/bytes.js`, and guest-lib's `net.js`, `base.js` and
`context.js`, which say what each does):

- **The context:** `context` itself, `linked()`, `linkedIn(room)` and `inRoom(room, peer)`.
- **The network:** `netSend(to, protocol, bytes, reply)`, `sendAs` for an app whose parts share
  a protocol, and `eachPeer`.
- **Storage and signatures:** `fs`, `sha256` and `signedBy`.
- **Messages:** `toJson`, `fromJson`, `peerJson`, `answerView`, `toHex`, `fromHex`, `concat`,
  and a `Reader` for bytes.
- **Order:** `todo`, `oneByOne` and `once`.

**A message is an object, in which any value may be bytes.** It travels as UTF-8 JSON, with
each Uint8Array in it replaced by `{ $bytes: [offset, length] }` into a tail after one 0 byte,
which JSON text never holds (`toJson`). So audio and images never become text. A guest answers
its view with an object, and renders to it an object with a `type`. The calls one app makes of
another go the same way.

**A frame is a request or one-way,** as its sender sent it (`netSend` with or without `reply`).
A request's reply goes back to the asking peer, in the same call, and the view never sees it.
The answer to a one-way frame reaches nobody else, so the shell hands it to the view. So an app
asks a peer with a request, and tells its own view of a peer's news by answering a one-way
frame.

**The context** is the same for every app, with every key and room id in lowercase hex and
every list in order:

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

- A room's **members** are the keys the relay lists there that have proved to this node that
  they know the room's name, so a key the relay seats in a room of its own accord is none.
- **Nicks** are what the app serving `names` answers, if one is installed. Any app may claim
  `names`.
- **`lost`** is when an app that signs (`requires` has `identity`) last lost what it kept here,
  in ms, or 0: it was cleared or removed, or the browser dropped the store and not the key.
  What was signed is then still with peers, and the persona app has the user confirm what came
  back before anything more is signed.
- It does not say when another app's service has something new. A view that shows what other
  apps serve reads it again when it is shown (`app.onShown`).

**A guest that waits on peers sets `guest.defer = true`,** so that a peer's own request gets in
meanwhile (seedkernel §12.2, `__deferred`). Persona, circles and forum do.

**What an app reads from its peers it reads as jobs.** `todo(peer, name, job)` has `job()` done
with that peer, one at a time, and each peer has its own turn, so one asleep holds up nothing
but its own:

- **A job is small.** It reads a little from its one peer and keeps it, and asks for what
  follows from that as more jobs. So all of a large space comes, a few things at a time,
  however slow the line is, and no call runs out of time over it.
- **A job decides nothing.** What is shown, and who may do what, is worked out from what is
  held, whatever order it came in.
- **A job is there once,** by its name, however often it is asked for before it is done. The
  last asked for takes the place of the others, so the name has to say all that the job is to
  read. Asked for again while it runs, it is done again after the others.
- **It stays until the peer has answered.** A peer that lets a request go unanswered is asleep,
  most likely, and is asked nothing more until it is heard from or its next turn comes. One no
  longer linked takes its jobs with it.
- **It answers a render** where the view is to see something new, or nothing.

A view's call that changes something first asks the peers it depends on, all at once
(`eachPeer`), so it waits for those asleep once.

**The room pipe** (`guest-lib/room-pipe.js`) is a whole guest, for an app whose state lives in
its view. What the view casts goes to the room's linked members, and what it tells goes to one
of them. A peer's message reaches the view, as `{ type: "frame", from, room, msg }`, only if
its sender is a member of the room it names. An app that needs more lists a guest file of its
own behind it, and wraps `guest.peer` or `guest.view`.

### The shell's calls underneath

The prelude defines `onPeer` and `onHost`, and makes the handlers above of these. Only a guest
written without it answers them itself:

| Op | Sent to `onHost` | When |
| --- | --- | --- |
| `boot` | `[4]["boot"][note …]` | Once after each install, before the context. |
| `ctx` | `[3]["ctx"][JSON]` | After the install, and when the context changes. A guest that threw at it is told again then, and once the app that serves `names` has taken something in. |
| `next` | `[4]["next"][key 32]` | To do one thing with that linked peer, again and again until the answer is empty. One byte says that something was done which no view has to know. One that throws is asked again after a second, then two, up to every half minute. |
| `ui` | `[2]["ui"][bytes …]` | When the view calls. |
| `names` | `[5]["names"]` | To the app that claims `names`: after each `ctx`, each one-way peer frame it answers, and each of its view's calls. |

The answers to `boot`, `ctx` and `next` are renders. A caller the guest defines no entrypoint
for is refused, so what reaches `onApp` came from an app on this node, and what reaches
`onPeer` from a peer. An install is refused when the guest cannot serve what its manifest
claims: `onPeer` for its protocols, `onApp` or `onHost` for its services, and `onHost` for the
timer.

## 3. The view: `ui.html`

An HTML page, signed and loaded as one self-contained document. It can be written as several
files: a `<link rel="stylesheet" href="ui.css">` or a `<script src="ui.js"></script>` naming a
file by its path from the page is replaced by that file's text when the bundle is built. There
is nothing beside a view once it is running.

`<script src="../view-lib/app.js"></script>`, ahead of the view's own, gives it one object,
`app`, with `toHex`, `fromHex`, `concat`, `toJson` and `fromJson` beside it:

| | |
| --- | --- |
| `app.ready()` | The view is listening. |
| `app.call(msg)` | An object for the guest. A promise of its answer, or null for none, rejected if the guest failed. |
| `app.ask(msg)` | The same of a guest that answers with `answerView`: an error it answers is thrown. |
| `app.on(type, fn)` | `fn(msg)` for each render `{ type, ... }` of that type. |
| `app.onContext(fn)` | `fn(ctx)` for the context. |
| `app.nameOf(key)` | What a peer, or this node, is called in the last context: its nick, or the start of its key. |
| `app.onShown(fn)`, `app.isShown()` | `fn()` each time the view comes in front, and whether it is. The shell hides a view, as the browser does its tab, and never loads it again. |
| `app.conv({ room })`, `app.conv({ to })`, `app.conv()` | The conversation now open, which a call started from the shell is with. An app that never says calls every linked peer. |
| `app.contact(peer)` | Make a peer a contact, so the link to it outlives any shared room. Only of a peer the node shares a room with or is linked to. |
| `app.open(url)` | Open a website in a new tab. Only from a click, and the user is shown the whole address and asked first. |
| `app.cast(room, msg)`, `app.tell(room, to, msg)` | With the room pipe: an object to every linked member of a room, or to one. |
| `app.onFrame(fn)` | With the room pipe: `fn(from, room, msg)` for a peer's message. |

Rooms and peers are named by id in hex, as the context names them. Four more are for an app
that gives the node its key, as persona does:

| | |
| --- | --- |
| `app.keysOf(seeds)` | A promise of the public node keys those seeds give, `[ed pk 32][ml pk 1952]` each. |
| `app.sign(seed, msg)` | A promise of a hybrid signature over `msg` by the key `seed` gives, under the app's own scope, which its guest's `identity/verify-hybrid` checks. |
| `app.boot(seed, note, keep)` | Ask to restart the browser as the node `seed` gives, or with `null` as its own key. Only from a click, and the user is asked first. The shell keeps the seed and the note on the device. The node starts with an empty store, unless `keep` is set: what the apps kept then comes along, unless another app gave this node's key. |
| `app.onBoot(fn)` | `fn(note)` for the note this app kept with the seed the node booted from, as bytes. At once if it has come already. |

**A view reaches nothing but its guest.** The shell loads it from a `blob:` URL into an iframe
sandboxed `allow-scripts allow-forms allow-downloads`, with a Content Security Policy and one
script of its own in front (`browser/view-guard.js`). So a view is written with these in mind:

- **Nothing is loaded from outside the bundle,** a font or a script from a CDN included: no
  `fetch`, no WebSocket, no form sent, no `import()`. What a view shows is its own inline
  styles, images and media it holds as `data:` or `blob:`, and fonts as `data:`. It may run
  WASM, and a worker made from a blob.
- **An inline handler** (`onclick="…"`) and a `javascript:` URL do not run: listen with
  `addEventListener`. A script the view makes itself runs if it carries its code.
- **A link is opened by the shell,** with `app.open(url)` from a click on it. Do not use an
  `<a href>` to a website: a click on it may put the browser's error page in the view's place.
- **There is no WebRTC,** nor in a frame the view makes, and no camera or microphone, which is
  why a call is the shell's.
- **An `<audio>` given a `blob:` URL stalls** in Chromium without an error, so a view that
  plays audio decodes it with Web Audio, as jam's does.
- **It reads and writes nothing on disk,** but may hand the user a file it has put together, as
  a link to a blob of its own, which is how jam saves a track.

In Chrome and Edge, from version 152, a view opens no connection either. Other browsers have no
way to ask for that (a Connection Allowlist), and there one thing is left: a `<link rel="preconnect">` or `dns-prefetch`, a link
or a download makes the browser connect to, or look up, a name of the view's choosing. So a
view can tell a server it names a little at a time, and hears nothing back.

### The messages underneath

`app` is made of these, by `postMessage`:

| Direction | Message | Meaning |
| --- | --- | --- |
| view → shell | `{ type: "ready" }` | Sent once on load. The shell hands the view the last context, once there is one, then any renders queued while it loaded. |
| view → shell | `{ type: "call", id: integer, bytes: Uint8Array }` | Bytes for the app's own guest, which the shell does not read. |
| shell → view | `{ type: "answer", id, payload: Uint8Array }` | What the guest answered that call, or `error` in place of `payload` when it failed. |
| shell → view | `{ type: "render", payload: Uint8Array }` | The context, given as the guest is told it, or what the guest rendered. |
| shell → view | `{ type: "shown", shown: boolean }` | Whether the user sees the view: as it loads, and as that changes. |
| view → shell | `{ type: "conv", room?: hex, to?: hex }` | The conversation now open. |
| view → shell | `{ type: "contact", peer: hex }` | Make a peer a contact. |
| view → shell | `{ type: "open", url: string }` | Open an `https:` or `http:` address in a new tab. |
| view → shell | `{ type: "keys", id, seeds: [Uint8Array 32] }` | Up to 16 seeds. Answered `{ type: "keys", id, keys }`, or with `error`. |
| view → shell | `{ type: "sign", id, seed: Uint8Array 32, msg: Uint8Array }` | At most 16 KiB to sign. Answered `{ type: "sign", id, sig }`, or with `error`. |
| view → shell | `{ type: "boot", seed: Uint8Array 32 \| null, note: Uint8Array, keep?: boolean }` | A note of at most 16 KiB, and not empty with a seed. One the shell does not do is answered `{ type: "boot-refused", why }`. |

## 4. Modules: pure compute, optional

A pure WASM transform the guest calls by name, with no I/O and no authority. Its ABI is
seedkernel's ([BUNDLE
§4](https://github.com/arj03/seedkernel/blob/main/docs/BUNDLE.md#4-the-wasm-module-abi)). No
app here has one.

## Building it

`npm run build` signs every app under `assembly/`, and vendors the runtime. One app is signed
by naming its directory:

```sh
npm run build:apps -- assembly/my-app      # → bundle/<its label>.skb
```

There is no signing in the browser: whoever installs an app of their own builds the `.skb`.
What admits a bundle is the user's consent to it, never who signed it.

## Chat, the reference app

Text and images, written to a room or to one peer, never to everyone linked.

**On the wire** a message is `{ room, text }` to a room, by its id on the relay, or `{ to, text
}` to one peer, by its key, with `image`, a JPEG's bytes, in place of `text` for a picture.
There is no nick in it, as that is the names app's, and the view reads it out of the context.

**The view** never sees one. It hands the guest `{ conv, text }`, or `{ conv, image }`, a
conversation being a room's id or a peer's key. What it draws is `{ type: "said", from, conv,
text }`, or `image` in place of `text`.

**The guest** (`chat-app/guest.js`) sends the view's message to the linked members of the room,
or to the one peer, and answers with what to draw, which is the local echo. A peer's it draws
only if it is for this node: a room's from a member of that room, or a direct one addressed to
this node.

## Protocol interop

A frame carries a *protocol id*, not an app name. An app's signed manifest claims
its ids (`protocols` in its `app.json`; every chat app claims the one id `chat`), and
installing an app is what routes them, so two peers running different authors'
chat apps, or different versions of one, interoperate as long as both speak the
protocol.

A claim has one holder, so a node runs one chat app at a time, beside any apps that claim other
ids. A second one under the same `app` label **replaces** the first. The author's own next
version upgrades in one click; a different author's app asks first, because it takes over the
label's data and signing scope along with the slot (seedkernel §12.5). One under a different
label is refused while the first holds `chat`: remove the first to install it.

## Troubleshooting

- **An app's message never leaves, and Diagnostics says it `does not claim` a protocol.**
  An app sends only under the protocols in its own `protocols`. Add the one it sends under
  there, which also makes it the app that receives it on this node.
- **A button in a view does nothing, or a font or image is missing.** An inline handler
  (`onclick="…"`) does not run, so listen with `addEventListener`; and nothing loads from
  outside the bundle, so a view carries what it shows ([The view](#3-the-view-uihtml)).
