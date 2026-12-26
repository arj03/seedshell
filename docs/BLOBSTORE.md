# Blobstore: bytes named by their hash, kept for a context

Blobstore stores and fetches **blobs**: bytes named by their hash. An application keeps each
blob for a context, serves it to the peers allowed to read that context, and fetches the
blobs it lacks from peers by hash.

## The model

- A blob is kept **for a context**, up to 255 bytes the application chooses, and served only
  to peers the application says may read that context (`mayRead(peer, context)`). A blob held
  for one context is not held for another, though the bytes are stored once.
- A blob is kept only when its bytes hash to the hash asked for. Nothing else about it is
  checked: what names it is what is trusted.
- A blob is **pinned**, kept for good, while some context pins it. One pinned nowhere is in a
  **cache** of those kept last, at most `cacheBytes` (20 MB by default), the oldest going
  first. The cache lasts across restarts.
- A context **drops** a blob when it holds it no longer; the bytes go once no context does.

## The request

One request, sent by the application's `send`, which says how its frames are told apart from
whatever else it speaks:

```
BLOBS  [context length u8][context][n u16] n × [hash 32] → n × [length u32][bytes]
```

A blob not held for the context, or one the peer may not read, is answered as empty, and so
is one that would take the answer past 1 MiB: the asker asks again for what is left. So **a
blob of more than 1 MiB can be kept but never fetched.** A malformed request gets nothing.

## Storage

In the application's own `fs` scope:

| Key | |
| --- | --- |
| `x.<hash>` | the bytes |
| `xc.<hash>.<context, or _>` | held for this context: `[pinned u8]` |
| `xu.<hash>` | `[kept u32, seconds][size u32]`: pinned nowhere, so in the cache |

## The driver

```js
const blobs = Blobs.open({ send, mayRead, cacheBytes });
// keep it for context, if the bytes are its hash's → whether kept
blobs.keep(context, hash, bytes, pinned)
blobs.get(context, hash)           // the bytes, when held for context, or null
blobs.pin(context, hash, pinned)   // hold it for good, or let it go to the cache → whether held
blobs.pinned(context, hash)        // whether context holds it for good
blobs.list(context)                // the hashes, in hex, of all held for context
blobs.drop(context, hash)          // context holds it no longer
// those held, and the rest from peers → hash hex → bytes
blobs.fetch(peers, context, hashes, { pinned })
blobs.ask(peer, context, hashes)   // what one peer serves, checked and not kept
blobs.onFrame(peer, frame)         // a peer's request: the reply
```

`fetch` asks all the peers at once for what is missing, 1,024 blobs at a time, so one that is
asleep holds up no other. It asks the same peer again while it sends some, so a cut answer is
carried on from the same holder. `ask` keeps nothing, so an application can use it to check that
a peer still serves what it says it holds.

## Open questions

- **A peer that sent some is asked again,** even when it sent all it has: one round trip more
  for a fetch that two peers between them answer.
- **A blob that several peers have comes from each of them,** when they are asked in one `fetch`. So
  forum asks for an image one member after another.
