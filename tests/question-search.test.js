const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert/strict");
const { test } = require("node:test");

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "paperlens-question-search-"));
process.env.SESSION_SECRET = "test-session-secret";
process.env.PAPERLENS_PUBLIC_BETA_MODE = "false";

const handleRequest = require("../server");

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

async function postJson(baseUrl, pathname, body, cookie = "") {
  const headers = { "Content-Type": "application/json" };
  if (cookie) {
    headers.Cookie = cookie;
    headers.Origin = baseUrl;
  }
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

function sessionCookie(response) {
  return (response.headers.get("set-cookie") || "").split(";")[0];
}

const server = http.createServer(handleRequest);

test("Question Finder access, filters, exact IDs and syllabus search", async t => {
  const port = await listen(server);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const signup = await postJson(baseUrl, "/api/auth/signup", {
      email: "search@example.com",
      firstName: "Search",
      lastName: "Student",
      password: "Password123"
    });
    assert.equal(signup.response.status, 201);
    const cookie = sessionCookie(signup.response);

    const first = await postJson(baseUrl, "/api/question-search", {
      query: "database",
      syllabusIds: ["caie-igcse-0478"]
    }, cookie);
    assert.equal(first.response.status, 200);
    assert.equal(first.data.trialConsumed, true, "first unique search should consume trial");
    assert(first.data.searchId, "search should be recorded");
    assert.equal(first.data.access.used, 1);
    assert.equal(first.data.matches.length, 10, "return only the first ten ranked matches for a broad query");
    assert.equal(first.data.truncated, true);

    const repeat = await postJson(baseUrl, "/api/question-search", {
      query: "database",
      syllabusIds: ["caie-igcse-0478"]
    }, cookie);
    assert.equal(repeat.response.status, 200);
    assert.equal(repeat.data.trialConsumed, false, "repeat search should not consume another trial");
    assert.equal(repeat.data.access.used, 1);

    const empty = await postJson(baseUrl, "/api/question-search", {
      query: "zz-no-such-study-topic-418",
      syllabusIds: ["caie-igcse-0478"]
    }, cookie);
    assert.equal(empty.response.status, 200);
    assert.deepEqual(empty.data.matches, []);
    assert.deepEqual(empty.data.recommendations, []);
    assert.equal(empty.data.access.used, 1, "irrelevant searches do not consume access");

    const invalidPaper = await postJson(baseUrl, "/api/question-search", {
      query: "database", syllabusIds: ["caie-igcse-0478"], paperNumbers: [3]
    }, cookie);
    assert.equal(invalidPaper.response.status, 400, "0478 has only Paper 1 and Paper 2");

    const exactIds = await Promise.all(["0478/22/F/M/24 Q8", "0478-M24-QP-22-Q8"].map(query => postJson(baseUrl, "/api/question-search", {
      query, syllabusIds: ["caie-igcse-0478"], paperNumbers: [2]
    })));
    for (const exact of exactIds) {
      assert.equal(exact.response.status, 200);
      assert.equal(exact.data.matches[0]?.isExact, true);
      assert.equal(exact.data.trialConsumed, false);
    }
    assert.equal(exactIds[0].data.matches[0].id, exactIds[1].data.matches[0].id);

    const aliases = ["kmap", "k-map", "k-mao", "karnaugh"];
    const syllabusSearch = async query => {
      const response = await fetch(`${baseUrl}/api/search?q=${encodeURIComponent(query)}`);
      assert.equal(response.status, 200);
      return (await response.json()).matches;
    };
    for (const query of aliases) {
      const matches = await syllabusSearch(query);
      assert.equal(matches[0]?.targetId, "caie-as-a-level-9618-section-9618-15-2", query);
      assert(!matches.some(match => /One-Page Mind Map/i.test(match.title)), query);
    }
    assert((await syllabusSearch("flipflop")).some(match => match.targetId === "caie-as-a-level-9618-section-9618-15-2"));
    assert((await syllabusSearch("twos complement")).length > 0);
    assert((await syllabusSearch("lossless compression")).some(match => match.targetId === "section-1-3"));
    assert.deepEqual(await syllabusSearch(""), []);
    assert.deepEqual(await syllabusSearch("zz-no-such-study-topic-418"), []);

    // Only the Git-only fallback lacks RAG aliases. A broken or configured index must fail.
    const gitOnly = !process.env.PAPERLENS_RAG_INDEX_DIR &&
      !fs.existsSync(path.resolve(__dirname, "../generated/production-rag-index"));
    await t.test("guest aliases against the RAG index", {
      skip: gitOnly && "Git-only checkout: restore the controlled index to test RAG aliases"
    }, async () => {
      for (const query of [...aliases, "flipflop", "truthtable", "pseudo-code", "twos complement"]) {
        const preview = await postJson(baseUrl, "/api/question-search", {
          query, syllabusIds: ["caie-igcse-0478", "caie-as-a-level-9618"]
        });
        assert.equal(preview.response.status, 200, query);
        assert(preview.data.matches.length > 0 && preview.data.matches.length <= 10, query);
        assert.equal(preview.data.trialConsumed, false);
      }
    });

    const unsupportedSyllabus = await postJson(baseUrl, "/api/question-search", {
      query: "coefficient expansion",
      syllabusIds: ["caie-as-a-level-9709"]
    }, cookie);
    assert.equal(unsupportedSyllabus.response.status, 400);

    const db = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "users.json"), "utf8"));
    const user = db.users.find((candidate) => candidate.email === "search@example.com");
    assert.equal(user.questionFinderSearches.length, 1, "Only supported QuestionSearch records should be persisted in the store");
  } finally {
    server.close();
    fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  }
});
