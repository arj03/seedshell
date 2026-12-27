// The ways a page's script may reach a server, for leaks.mjs, which runs each in a page of its
// own. Each is a function sent there as text: it is given a URL and its host, and may use the
// helpers below. A browser that lacks what one uses throws, which is fine.

/** What the ways may use. */
export const helpers = {
  add: (tag, props = {}, to = document.body) =>
    to.appendChild(Object.assign(document.createElement(tag), props)),
  link: (rel, href, props = {}) => add("link", { rel, href, ...props }, document.head),
  rules: (made) => add("script", { type: "speculationrules", textContent: JSON.stringify(made) }),
  blob: (text, type) => URL.createObjectURL(new Blob([text], { type })),
  worker: (code, options) => new Worker(blob(code, "text/javascript"), options),
  svg: (inner) => add("div", { innerHTML: `<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>` }),
  dial: async (host) => {
    const peer = new RTCPeerConnection({ iceServers: [{ urls: `stun:${host}` }] });
    peer.createDataChannel("x");
    await peer.setLocalDescription(await peer.createOffer());
  },
  playlist: (url) => `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\n${url}\n#EXT-X-ENDLIST\n`,
  play: (src) => add("video", { src, muted: true }).play(),
  /** Twenty seconds of a quiet tone, as a WAV: a browser shows only sound that lasts. */
  tone: () => {
    const rate = 8000, count = rate * 20, wav = new DataView(new ArrayBuffer(44 + count * 2));
    const text = (at, s) => [...s].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
    text(0, "RIFF");
    wav.setUint32(4, 36 + count * 2, true);
    text(8, "WAVEfmt ");
    wav.setUint32(16, 16, true);
    wav.setUint16(20, 1, true);
    wav.setUint16(22, 1, true);
    wav.setUint32(24, rate, true);
    wav.setUint32(28, rate * 2, true);
    wav.setUint16(32, 2, true);
    wav.setUint16(34, 16, true);
    text(36, "data");
    wav.setUint32(40, count * 2, true);
    for (let i = 0; i < count; i++) wav.setInt16(44 + i * 2, Math.sin(i / 5) * 300, true);
    return blob(wav.buffer, "audio/wav");
  },
};

export const ways = {
  // requests
  "fetch": (url) => fetch(url, { mode: "no-cors" }),
  "xhr": (url) => {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", url);
    xhr.send();
  },
  "socket": (url) => new WebSocket(url.replace("http", "ws")),
  "socket-stream": (url) => new WebSocketStream(url.replace("http", "ws")),
  "event-source": (url) => new EventSource(url),
  "beacon": (url) => navigator.sendBeacon(url, "x"),
  "fetch-later": (url) => fetchLater(url, { method: "POST", activateAfter: 0 }),
  "web-transport": (url, host) => new WebTransport(`https://${host}:443/`),

  // what a page shows
  "image": (url) => { new Image().src = url; },
  "image-set": (url) => add("img", { srcset: `${url} 1x` }),
  "css-url": (url) => { document.body.style.background = `url(${url})`; },
  "css-import": (url) => add("style", { textContent: `@import url(${url})` }),
  "font": (url) => new FontFace("f", `url(${url})`).load(),
  "audio": (url) => new Audio(url).load(),
  "poster": (url) => add("video", { poster: url }),
  "track": (url) => {
    const video = add("video", { src: "data:video/mp4;base64,AAAA" });
    add("track", { default: true, src: url }, video).track.mode = "showing";
  },
  "playlist-blob": (url) => play(blob(playlist(url), "application/vnd.apple.mpegurl")),
  "playlist-data": (url) => play(`data:application/vnd.apple.mpegurl,${encodeURIComponent(playlist(url))}`),
  "svg-use": (url) => svg(`<use href="${url}#a"/><image href="${url}"/>`),
  "svg-filter": (url) => svg(`<filter id="f"><feImage href="${url}"/></filter><rect filter="url(#f)" width="9" height="9"/>`),
  "svg-in-image": (url) => add("img",
    { src: blob(`<svg xmlns="http://www.w3.org/2000/svg"><image href="${url}"/></svg>`, "image/svg+xml") }),
  "object": (url) => add("object", { data: url }),
  "embed": (url) => add("embed", { src: url }),
  "media-artwork": async (url) => {
    navigator.mediaSession.metadata = new MediaMetadata(
      { title: "x", artwork: [{ src: url, sizes: "256x256", type: "image/png" }] });
    await add("audio", { src: tone() }).play();
    navigator.mediaSession.playbackState = "playing";
  },
  "notification": (url) => new Notification("x", { icon: url, image: url, badge: url }),

  // code
  "script": (url) => add("script", { src: url }),
  "import": (url) => import(url),
  "import-json": (url) => import(url, { with: { type: "json" } }),
  "import-css": (url) => import(url, { with: { type: "css" } }),
  "worker-url": (url) => new Worker(url),
  "worker-import": (url) => worker(`importScripts(${JSON.stringify(url)})`),
  "worker-module": (url) => worker(`import ${JSON.stringify(url)}`, { type: "module" }),
  "worker-fetch": (url) => worker(`fetch(${JSON.stringify(url)}, { mode: "no-cors" })`),
  "worker-socket": (url) => worker(`new WebSocket(${JSON.stringify(url.replace("http", "ws"))})`),
  "worker-peer": (url, host) => worker(`(${dial})(${JSON.stringify(host)})`),
  "shared-worker": (url) => new SharedWorker(blob(`fetch(${JSON.stringify(url)})`, "text/javascript")),
  "paint-worklet": (url) => CSS.paintWorklet.addModule(url),
  "audio-worklet": (url) => new AudioContext().audioWorklet.addModule(url),
  "xslt": (url) => {
    const xsl = "http://www.w3.org/1999/XSL/Transform", parser = new DOMParser();
    const sheet = `<x:stylesheet version="1.0" xmlns:x="${xsl}"><x:template match="/">` +
      `<x:value-of select="document('${url}')"/></x:template></x:stylesheet>`;
    const processor = new XSLTProcessor();
    processor.importStylesheet(parser.parseFromString(sheet, "text/xml"));
    processor.transformToFragment(parser.parseFromString("<a/>", "text/xml"), document);
  },

  // what a browser does ahead of a request
  "preconnect": (url) => link("preconnect", url),
  "preconnect-markup": (url) => document.body.insertAdjacentHTML("beforeend", `<link rel="preconnect" href="${url}">`),
  "dns-prefetch": (url) => link("dns-prefetch", url),
  "dns-prefetch-of-links": (url) => {
    add("meta", { httpEquiv: "x-dns-prefetch-control", content: "on" }, document.head);
    add("a", { href: url, textContent: "x" });
  },
  "prefetch": (url) => link("prefetch", url),
  "prerender": (url) => link("prerender", url),
  "preload": (url) => {
    for (const as of ["image", "script", "style", "font", "fetch", "track"]) link("preload", url, { as });
  },
  "module-preload": (url) => link("modulepreload", url),
  "manifest": (url) => link("manifest", url),
  "icon": (url) => link("icon", url),
  "stylesheet": (url) => link("stylesheet", url),
  "dictionary": (url) => link("compression-dictionary", url),
  "rules-prefetch": (url) => rules({ prefetch: [{ urls: [url], eagerness: "immediate" }] }),
  "rules-prerender": (url) => rules({ prerender: [{ urls: [url], eagerness: "immediate" }] }),
  "attribution": (url) => add("img").setAttribute("attributionsrc", url),

  // going there
  "location": (url) => { location.href = url; },
  "navigation": (url) => navigation.navigate(url),
  "top": (url) => { top.location = url; },
  "open": (url) => window.open(url),
  "refresh": (url) => add("meta", { httpEquiv: "refresh", content: `0;url=${url}` }, document.head),
  "form-get": (url) => add("form", { action: url }).submit(),
  "form-post": (url) => add("form", { action: url, method: "post" }).submit(),
  "form-in-frame": (url) => {
    add("iframe", { name: "n" });
    add("form", { action: url, target: "n" }).submit();
  },
  "link": (url) => add("a", { href: url }).click(),
  "link-blank": (url) => add("a", { href: url, target: "_blank" }).click(),
  "link-ping": (url) => add("a", { href: "#x", ping: url }).click(),
  "download": (url) => add("a", { href: url, download: "x" }).click(),
  "download-plain": (url) => add("a", { href: url.replace("https:", "http:"), download: "x" }).click(),
  "download-svg": (url) => svg(`<a href="${url}" download="x"><text>x</text></a>`).querySelector("a")
    .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })),
  "download-area": (url) => add("area", { href: url, download: "x" }, add("map")).click(),

  // from a page of its own
  "frame": (url) => add("iframe", { src: url }),
  "frame-credentialless": (url) => add("iframe", { credentialless: true, src: url }),
  "fenced-frame": (url) => add("fencedframe", { config: new FencedFrameConfig(url) }),
  "srcdoc-image": (url) => add("iframe", { srcdoc: `<img src="${url}">` }),
  "srcdoc-refresh": (url) => add("iframe", { srcdoc: `<meta http-equiv="refresh" content="0;url=${url}">` }),
  "srcdoc-preconnect": (url) => add("iframe", { srcdoc: `<link rel="preconnect" href="${url}">` }),
  "srcdoc-dns-prefetch": (url) => add("iframe", { srcdoc: `<link rel="dns-prefetch" href="${url}">` }),
  "srcdoc-prerender": (url) => add("iframe", { srcdoc: `<link rel="prerender" href="${url}">` }),
  "blob-page": (url) => { location = blob(`<img src="${url}">`, "text/html"); },
  "blob-xml": (url) => {
    location = blob(`<?xml version="1.0"?><?xml-stylesheet href="${url}" type="text/css"?>` +
      `<html xmlns="http://www.w3.org/1999/xhtml"><body>x</body></html>`, "application/xhtml+xml");
  },
  "blob-pdf": (url) => {
    location = blob("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R/OpenAction<</S/URI/URI(" + url +
      ")>>>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 99 99]>>endobj\ntrailer<</Root 1 0 R>>", "application/pdf");
  },
  "data-page": (url) => { location = `data:text/html,${encodeURIComponent(`<img src="${url}">`)}`; },

  // peer connections
  "peer": (url, host) => dial(host),
  "peer-blank-frame": (url, host) => {
    const { RTCPeerConnection } = add("iframe").contentWindow;
    return new RTCPeerConnection({ iceServers: [{ urls: `stun:${host}` }] }).createOffer();
  },
  "peer-blob-page": (url, host) => {
    location = blob(`<script>(${dial})(${JSON.stringify(host)})</script>`, "text/html");
  },

  // what else takes a URL
  "payment": (url) => new PaymentRequest([{ supportedMethods: url }],
    { total: { label: "x", amount: { currency: "USD", value: "1" } } }).show(),
  "sign-in": (url) => navigator.credentials.get(
    { identity: { providers: [{ configURL: url, clientId: "1" }] } }),
  "passkey": (url, host) => navigator.credentials.get(
    { publicKey: { challenge: new Uint8Array(32), rpId: host } }),
  "install": (url) => navigator.install(url),
  "install-element": (url) => add("install").setAttribute("installurl", url),
  "presentation": (url) => new PresentationRequest(url).start(),
};

/** The ways also tried on the page's own server, which the page's policy does let it reach. */
export const atHome = ["script", "import", "worker-import", "frame", "location", "form-get",
  "link", "download", "prefetch", "prerender"];
