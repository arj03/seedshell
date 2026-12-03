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

One request, under the application's protocol beside whatever else it speaks:

```
BLOBS  [0x10][context length u8][context][n u16] n × [hash 32] → n × [length u32][bytes]
```

A blob not held for the context, or one the peer may not read, is answered as empty, and so
is one that would take the answer past 1 MiB: the asker asks again for what is left. A
malformed request gets nothing. `onFrame` answers `false` to a frame not its own, so an
application can hand it every frame first and handle the rest itself.

## Storage

In the application's own `fs` scope:

| Key | |
| --- | --- |
| `x.<hash>` | the bytes |
| `xc.<hash>.<context, or _>` | held for this context: `[pinned u8]` |
| `xu.<hash>` | `[kept u32, seconds][size u32]`: pinned nowhere, so in the cache |

## The driver

```js
const blobs = Blobs.open({ protocol, mayRead, cacheBytes });
blobs.keep(context, hash, bytes, pinned)   // keep it for context, if the bytes are its hash's → whether kept
blobs.get(context, hash)                   // the bytes, when held for context, or null
blobs.pin(context, hash, pinned)           // hold it for good, or let it go to the cache
blobs.drop(context, hash)                  // context holds it no longer
blobs.fetch(peers, context, hashes, { pinned }) // those held, and the rest from peers in turn → hash hex → bytes
blobs.ask(peer, context, hashes)           // what one peer serves, checked and not kept
blobs.onFrame(peer, frame)                 // a peer's request: the reply, or false
```

`fetch` asks each peer in turn for what is still missing, and asks the same peer again while
it sends some, so a cut answer is carried on from the same holder. `ask` keeps nothing, so
an application can use it to check that a peer still serves what it says it holds.

## Open questions

- **A peer that sent some is asked again,** even when it sent all it has: one round trip more
  for a fetch that two peers between them answer.
