// Serves the page that views are opened from (view-guard.js `viewOpener`), and nothing else.
//
// What a page makes and opens as a blob: URL inherits its Connection Allowlist, which only
// a response header can give, and a static server sends none. So this service worker, whose
// scope is that one page, answers for it, with a list that allows no connection.

const PAGE = `<!DOCTYPE html><script>
  function openView(frame, html) {
    const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    frame.contentWindow.location.replace(url);
    return url;
  }
</script>`;

addEventListener("fetch", (e) => {
  const headers = { "content-type": "text/html", "connection-allowlist": "()" };
  e.respondWith(new Response(PAGE, { headers }));
});
