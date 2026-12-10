const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const rootDir = path.resolve(__dirname, "..");
const config = JSON.parse(fs.readFileSync(path.join(rootDir, "vercel.json"), "utf8"));

assert.equal(fs.existsSync(path.join(rootDir, "app.js")), false, "root app.js must not exist; Vercel may treat it as a server entrypoint");
assert.equal(fs.existsSync(path.join(rootDir, "assets", "paperlens-data.js")), false, "shared browser data must live under public/");

for (const pathname of [
  "app.js",
  "styles.css",
  "auth.js",
  "auth.css",
  "assets/paperlens-data.js",
  "assets/question-index.json",
  "assets/study-workspace.png",
  "textbook_syllabus/pastpaper/2025-March/0478_m25_qp_12.pdf",
  "index.html"
]) {
  assert.equal(fs.existsSync(path.join(rootDir, "public", pathname)), true, `public/${pathname} should exist for Vercel static serving`);
}

assert.equal(config.framework, null, "the Node framework preset must not route the homepage through the API");
assert.equal(config.outputDirectory, "public", "only public assets should be served statically");
assert.equal(config.buildCommand, "npm run build", "the reviewed index check and Prisma generation still run");
assert.deepEqual(config.rewrites, [{ source: "/api/(.*)", destination: "/api/index.js" }], "only /api/* should rewrite to the serverless entrypoint");
assert.equal(config.routes, undefined, "do not use broad routes that could capture static assets");
assert.equal(config.builds, undefined, "do not use legacy builds that could promote root browser files to functions");

const apiFunction = config.functions["api/index.js"];
assert.equal(apiFunction.excludeFiles, "{public,data}/**",
  "limit automatic function tracing without changing the static output directory");
const includeFiles = apiFunction.includeFiles || "";
assert.match(includeFiles, /public\/assets\/paperlens-data\.js/, "serverless bundle should include server-safe shared data");
assert.doesNotMatch(includeFiles, /(^|[,{}])app\.js($|[,{}])/, "serverless bundle must not include browser app.js");

assert.deepEqual(includeFiles.slice(1, -1).split(",").sort(), [
  "data/human-gate2-withdrawal-review.json",
  "data/phase2-retrieval-benchmark.json",
  "data/phase2-v1-r6-golden-baseline.json",
  "generated/phase-b-overlay/manifest.json",
  "generated/phase-b-overlay/presentation-audit.json",
  "generated/phase-b-overlay/presentation.json",
  "generated/phase-b-overlay/question-sections.json",
  "generated/production-question-index.json",
  "generated/production-rag-index/**",
  "generated/special-question-overlay/**",
  "public/assets/paperlens-data.js"
], "explicitly package each runtime asset removed from automatic tracing");
