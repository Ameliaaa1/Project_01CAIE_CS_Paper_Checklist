const http = require("node:http");
const assert = require("node:assert/strict");
const handleRequest = require("../server");

const privatePaths = [
  "/data/users.json",
  "/data/support-requests.jsonl",
  "/data/checkout-sessions.json",
  "/generated/question-index.json",
  "/src/server/practice-hints.v1.json",
  "/practice-hints.v1.json",
  "/src/server/practice-explanations.v1.json",
  "/practice-explanations.v1.json",
  "/.env",
  "/.env.local",
  "/.git/config",
  "/server.js",
  "/vercel.json",
  "/package.json",
  "/package-lock.json",
  "/pnpm-lock.yaml",
  "/yarn.lock",
  "/node_modules/pdf-lib/package.json"
];

const server = http.createServer(handleRequest);

server.listen(0, "127.0.0.1", async () => {
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    for (const pathname of privatePaths) {
      const response = await fetch(`${baseUrl}${pathname}`);
      assert(
        response.status === 403 || response.status === 404,
        `${pathname} returned ${response.status}; expected 403 or 404`
      );
    }

    const publicResponse = await fetch(`${baseUrl}/index.html`);
    assert.equal(publicResponse.status, 200, "index.html should remain publicly served");
    for (const asset of ["support.js", "support.css"]) {
      assert.equal((await fetch(`${baseUrl}/${asset}`)).status, 200);
    }

    for (const name of ["login", "signup"]) {
      const html = await fetch(`${baseUrl}/${name}.html`);
      const short = await fetch(`${baseUrl}/${name}?returnTo=%2F`, { redirect: "error" });
      assert.equal(html.status, 200);
      assert.equal(short.status, 200);
      assert.equal(short.headers.get("content-type"), "text/html; charset=utf-8");
      assert.equal(short.headers.get("content-type"), html.headers.get("content-type"));
      assert.equal(await short.text(), await html.text());
    }

    const dataResponse = await fetch(`${baseUrl}/assets/paperlens-data.js`);
    assert.equal(dataResponse.status, 200, "shared browser data should be publicly served");
    const notes = await fetch(`${baseUrl}/assets/phase-d-notes-v1.json`);
    assert.equal(notes.status, 200);
    assert.equal(Object.keys((await notes.json()).sections).length, 75);
    const revision = await fetch(`${baseUrl}/revision.js`);
    assert.equal(revision.status, 200);
    const practice = await fetch(`${baseUrl}/assets/section-practice-notes-v1.json`);
    assert.equal(practice.status, 200);
    assert.ok(Object.keys((await practice.json()).sections).length > 0);
    const privateNotes = await fetch(`${baseUrl}/.local-archive/phase-d-notes/coverage-manifest.json`);
    assert.equal(privateNotes.status, 403, "original Notes manifest stays outside the public routes");

    assert.match(await dataResponse.text(), /PaperLensData/, "shared browser data should assign PaperLensData");
  } finally {
    server.close();
  }
});
