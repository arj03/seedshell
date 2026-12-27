# seedshell: an app shell, and its apps, for [seedkernel](https://github.com/arj03/seedkernel)

seedshell is a web page for peer-to-peer apps: chat, music a room plays together, forums, and
calls beside them. An app is one signed file, which you drop on the page or get from a peer.
Peers meet on a [seedrelay](https://github.com/arj03/seedrelay), which cannot read what they
send, and move to WebRTC when they can.

The **shell** owns what is the same for every app: this node's identity, the relay, rooms,
peers and contacts, installing and offering apps, and calls. It knows nothing about what any
app does.

An **app** is a signed bundle (`.skb`) that carries everything of its own: a confined JS
**guest** that is its behaviour, an HTML **view** the shell runs in a sandboxed iframe,
and any pure WASM modules the guest drives. The shell passes bytes between a view and its
guest and reads none of them, so a new version of an app is a new bundle, and the shell
does not change. The apps here:

| | App | What it is |
| --- | --- | --- |
| **Demos** | **Hello** | The least an app can be, an `app.json` and a page, and the one to copy. |
| | **Notes** | The step after hello: a guest of its own that keeps each room's notes. |
| | **Chat** | Text and images, in rooms and in direct chats. |
| **Music** ([JAM](docs/JAM.md)) | **Jam** | A room's chat, and a playlist of FLAC and Ogg Vorbis files it keeps and plays together. |
| | **Radio** | A jam room member with no page, run from a console with a directory of music behind it. |
| **Social** ([SOCIAL](docs/SOCIAL.md)) | **Persona** | Your nick and picture in every app, under a name that [outlives its key](#a-name-that-outlives-its-key). |
| | **Circles** | Shared members, joined only by asking, with Matrix's knock, kick, ban and ranks. Other apps on the node ask it who is in. |
| | **Forum** | Threads in a room or a circle, with edits and deletions of your own posts, synced by thread and served only to the space's members. |
| | **Keeper** | A circles member with no page, run from a console, that keeps every member's posts, circles and persona on disk, for whoever loses theirs. |

The shell lives outside the seedkernel repo because an app is a consumer of the runtime, not
part of it: it reaches seedkernel only through the published entry points of
`seedkernel-wasm` (seedkernel's
[CLIENT](https://github.com/arj03/seedkernel/blob/main/docs/CLIENT.md) guide).

More in [docs/](docs/): [APPS](docs/APPS.md) (writing an app, and chat's wire),
[JAM](docs/JAM.md) (jam, and running a radio), [SOCIAL](docs/SOCIAL.md) (how persona, circles
and forum fit together, and running a keeper) and [ARCHITECTURE](docs/ARCHITECTURE.md) (trust
model, files, and the seedkernel surface). Persona, circles and forum have a design each, which
says why they have their shape: [PERSONA](docs/PERSONA.md), [CIRCLES](docs/CIRCLES.md),
[FORUM](docs/FORUM.md), and the two stores circles and forum keep their data in,
[THREADSTORE](docs/THREADSTORE.md) and [BLOBSTORE](docs/BLOBSTORE.md).

## A name that outlives its key

When peers know you only by your key, losing it means starting over, a thief who has it is you,
and using it on two devices at once can split your history in two. With
[Persona](docs/PERSONA.md) you can replace the key and keep your name.

Your 12-word recovery phrase adds your first device, and that device adds the others. Each
has a key of its own, so they can write at the same time, and peers see one person. The
phrase is kept on no device, so a thief who has a device's key cannot take your name or stop
you.

- **You lost your key.** You retire it. Your posts come back from the peers that have them, and
  you go on with the new key.
- **Someone stole it.** You retire it from the first post you did not write, and that and all
  after it is gone for everyone who learns of it.
- **Your history forked,** because two devices used the same key while apart. You look at each
  version, choose one, and it becomes everybody's.

You need a peer or [keeper](docs/SOCIAL.md#keeper-mode) that has your history, and the phrase
if it was your first device. The trade-off is that a post you signed is not there for good,
since you can cut it when you retire the key.

In Scuttlebutt nobody can change what was said, but a lost key means [a new
identity](https://ssbc.github.io/scuttlebutt-protocol-guide/). Bluesky can replace a key,
through [a central directory](https://web.plc.directory/spec/v0.1/did-plc). Here the peers
check the new key themselves. [PERSONA](docs/PERSONA.md#prior-work) says where each part
comes from.

## Quick start

It needs Node ≥ 22 and checkouts of seedkernel and seedrelay beside this one, which it
uses as `file:` dependencies (`../seedkernel/WASM`, `../seedrelay`).

```sh
cd ../seedkernel/WASM && npm install && npm run build
cd ../../seedrelay && npm install
cd ../seedshell && npm install && npm run build
npm run relay        # the relay; prints its URL
npm run serve        # in another terminal: http://localhost:3000/shell.html
```

Open the page in two browsers (a browser is one node: another profile, or a private window,
is a second). On the **Network** tab of each, paste the URL the relay printed, press
**Connect** and join the same room; then drop `bundle/chat.skb` (or `jam.skb`, or `hello.skb`)
on the **Apps** tab of each. Persona, circles and forum go in that order, `persona.skb` first:
an app is installed only once the apps it needs are.

| Script | What it does |
| --- | --- |
| `npm run build` | Signs the apps into `bundle/`, and vendors the runtime. Run it after a change to an app, or to seedkernel. |
| `npm run radio -- <dir>` | Starts a [radio](docs/JAM.md#the-radio) on a directory of music. |
| `npm run keeper -- …` | Starts a [keeper](docs/SOCIAL.md#keeper-mode) for circles. |
| `npm run smoke`, `npm test`, `npm run e2e` | The tests: two shells and the real apps with no page, the apps' guests and a keeper, and the page in a real Chrome or Edge. |
| `npm run leaks` | Tries every way we know for an app's view to reach a server, in a real Chrome or Edge. Run it before a release, and with a browser's next version. |

The rest are in `package.json`, and [ARCHITECTURE](docs/ARCHITECTURE.md) says what each is.

The first build mints the author key `author.key`. **Back it up.** Bundles signed under a
new key are a different author, so peers can no longer upgrade in one click from your
earlier ones.

## Deploying

The page is static files, with the seedkernel runtime vendored in. Unzip
`seedshell-<version>.zip` from a
[release](https://github.com/arj03/seedshell/releases/latest), or the one `npm run
package` writes, on any web server, and open `seedshell/` over HTTPS. Its users also need a [seedrelay](https://github.com/arj03/seedrelay) they can reach over `wss://`.
The release carries the apps as their own files: download one and drop it on the **Apps**
tab.

The page pins the shell's boot bundle to the author who built it, and a release ships
the `host-web.skb` that seedkernel published: `npm run release` downloads it from
seedkernel's release and vendors it in place of the one a checkout signs.

## Using the shell

**One node per browser.** The browser mints an Ed25519 identity on its first start and keeps
it in `localStorage`, so it is the same peer after a reload or a restart. What the node keeps
(its apps, their data, its rooms, contacts and relay) is in IndexedDB. One tab runs the node
at a time: another tab says it is open elsewhere and offers **Use it here**, which moves it.

**Nicks are an app's.** An installed app that serves `names`, such as
[Persona](docs/PERSONA.md#the-profile), says what this node and its peers are called. Without
one, every peer is the start of its key.

**A key from a seed.** An app may ask to restart the browser as the node a seed of its own
gives, as Persona does to make it one of your devices. The shell asks you first and keeps the
seed on the device. *My key* on the **Network** tab says where the key came from, with a way
back to the browser's own, which forgets the seed and what was kept for it.

**What is kept.** *Kept in this browser* on the **Network** tab says whether the browser
promised to keep the page's storage, and how much each app keeps. Removing an app deletes what
it kept.

**Apps.** Drop a `.skb` on the **Apps** tab to install it, or a newer one of an installed
app to upgrade it. The row is the permission prompt: who wrote the app, the protocols and
services it **serves** and what it **reaches** (the network, signing in its own name, a
keyspace of its own, a timer, or another app's service), read off its signed manifest. A
bundle reaching for the node's sockets or host is refused, and an app another stands on is not
removed until that one is. A node holds six apps beside the shell's own two bundles.

**Offers.** **Offer to peers** on an app's row sends it to every peer you are linked to. They
see the same row, and install it on one click, once it is verified against its author's
signature. An offer waits only as long as the page.

**Rooms.** **Join** joins a room (`global` if none is typed). Anyone with a room's name can
join it, so **Random** gives a name an ending nobody can guess. **Copy link** gives
`…/shell.html#room=<name>`. The relay sees a hash of each name, never the name.

**Contacts.** A contact is a peer you link to by key, room or not: **Add peer** beside a
room-mate, or under the Peers list with a contact link. **Copy contact link** gives yours,
`…#pk=<key>&s=<secret>`. A caller who shares no room with you must present that **contact
secret**, and a wrong one is refused silently; emptying the field makes the node public. A peer
that adds you with your secret is added back. Any other is only shown under Peers until you
press **Add back**. **Remove peer** undoes it at both ends. Links carry what they share in the
URL fragment, which browsers never send.

**Relay secrets.** A relay takes only nodes that hold its secret, which the URL it prints
carries: `ws://<relay key>.<secret>@host:port`. Get the whole URL from whoever runs the relay.

**Calls.** **Start call** on the **App** tab rings the conversation open in the app (a room's
linked members, or one peer), and the bar names who that is. A peer receives nothing until it
presses **Accept call**.

**Direct or relayed.** The Peers list shows each peer as `direct` once its link moved to
WebRTC, or `via relay`. The peer pill in the top bar turns green once every link is direct.

**Other devices.** `localhost` is a secure context, so plain HTTP is enough on one
machine. Another device needs the page over HTTPS and a relay it can reach (`wss://`).

## Trust model

**An app is trusted code, as a browser extension is.** Installing it is the decision. The
shell keeps the consent row true: an app cannot reach the node's keys or the sockets, it
signs only in its own scope, its view can make no request of its own, and it sends only under the protocols it
claims. It does not contain an app that misuses what it was granted, so install apps from
authors you trust. **Peers are strangers**: what one sends is attributed to its
authenticated key and nothing more. The full model is in
[ARCHITECTURE](docs/ARCHITECTURE.md#trust-model).

## Writing an app

Copy `assembly/hello-app/`, give the copy its own label in `app.json`, and run
`npm run build`:

```json
{ "app": "hello", "api": 3, "ui": "ui.html" }
```

Every directory under `assembly/` with an `app.json` is signed into `bundle/<app>.skb`.
Hello names no guest, so it gets the room pipe, and its view talks to the room through
one object, `app`: `onContext`, `cast`, `onFrame`, `ready()`. Notes is the next step, a guest
that keeps data, and chat the reference for an app with a guest of its own. [APPS](docs/APPS.md) has the whole contract.

## Troubleshooting

- **The shell fails in ways that look like seedkernel bugs after a rebuild.** A stale
  cache. Hard-reload; `npm run serve` turns caching off. If a rebuild still doesn't take,
  `npm run clean && npm run build`.
- **`npm run vendor` refuses with a staleness error.** Rerun `npm run build` in
  `../seedkernel/WASM`.
- **`seedkernel-wasm not found`.** The sibling checkouts are missing or misnamed.
- **`npm run smoke` can't find the boot bundle.** Run `npm run build` first.
- **`npm run e2e` or `npm run leaks` finds no browser.** Set `E2E_BROWSER` to the path of Chrome, Edge or
  Chromium.
- **Peers never appear.** Both browsers need the same relay URL and the same room.
- **The relay reads as unreachable, but it is running.** The URL lacks the relay's secret,
  or has an old one: paste the whole URL the relay printed.
- **A contact shows `no answer`.** It is offline, on another relay, or wants a contact
  secret this node didn't present. Enter its secret on its row and **Connect**.
- **A dropped `.skb` is refused, or an offer never shows.** The notice says why, and the
  App tab's **Diagnostics** for an offer: it failed verification, or it is not an app this
  shell runs (another contract version, or it reaches a host service no app is granted).
- **`this node already holds its 8 app slots`.** Remove an app to install another.
- **`The shell could not start`.** It names `view-worker.js` when that file, which stands
  beside `shell.html`, was not served or was blocked.
- **A button in a view does nothing, or a font or image is missing.** Views run with no
  network and no inline handlers; see [The view](docs/APPS.md#3-the-view-uihtml).
