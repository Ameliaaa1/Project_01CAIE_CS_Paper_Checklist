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
  "revision.js",
  "assets/section-practice-notes-v1.json",
  "assets/notes-2026.json",
  "assets/9618.js",
  "auth.js",
  "auth.css",
  "login.html",
  "signup.html",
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
assert.deepEqual(config.rewrites, [
  { source: "/login", destination: "/login.html" },
  { source: "/signup", destination: "/signup.html" },
  { source: "/api/(.*)", destination: "/api/index.js" },
], "auth aliases serve static HTML and only /api/* rewrites to the serverless entrypoint");
assert.equal(config.routes, undefined, "do not use broad routes that could capture static assets");
assert.equal(config.builds, undefined, "do not use legacy builds that could promote root browser files to functions");

const apiFunction = config.functions["api/index.js"];
assert.equal(apiFunction.excludeFiles, "{public,data}/**",
  "limit automatic function tracing without changing the static output directory");
const includeFiles = apiFunction.includeFiles || "";
const requiredRuntimePatterns = [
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
  "public/assets/9618.js",
  "public/assets/paperlens-data.js"
];

function matchesDeploymentGlob(filename, glob) {
  if (path.posix.matchesGlob) return path.posix.matchesGlob(filename, glob);

  // Older Node versions need only the brace groups and wildcards used by these deployment globs.
  const group = glob.match(/\{([^{}]+)\}/);
  if (group) {
    return group[1].split(",").some(part => matchesDeploymentGlob(filename, glob.replace(group[0], part)));
  }
  assert.match(glob, /^[\w./*-]+$/, "unsupported deployment glob");
  const expression = glob.replace(/\./g, "\\.").replace(/\*\*|\*/g, stars => stars === "**" ? ".*" : "[^/]*");
  return new RegExp("^" + expression + "$").test(filename);
}

function listReleaseFiles(directory) {
  return fs.readdirSync(path.join(rootDir, directory), { withFileTypes: true })
    .filter(entry => !entry.name.startsWith("."))
    .flatMap(entry => {
      const filename = directory + "/" + entry.name;
      if (entry.isDirectory()) return listReleaseFiles(filename);
      return entry.isFile() ? [filename] : [];
    });
}

assert.ok(includeFiles.length > 0 && includeFiles.length <= 256, "Vercel limits functions.includeFiles to 256 characters");
assert.ok(matchesDeploymentGlob("public/assets/paperlens-data.js", includeFiles), "include server-safe shared data");
for (const entrypoint of ["app.js", "public/app.js"]) {
  assert.ok(!matchesDeploymentGlob(entrypoint, includeFiles), "exclude the browser entrypoint from the API bundle");
}

const legacyIncludeFiles = "{" + requiredRuntimePatterns.join(",") + "}";
const releaseFiles = [...new Set([
  ...["public", "data", "generated"].flatMap(listReleaseFiles),
  // Exercise generated paths in a Git-only checkout too.
  ...requiredRuntimePatterns.filter(pattern => !pattern.includes("*")),
  "generated/production-rag-index/records.deflate",
  "generated/production-rag-index/crops/example.png",
  "generated/special-question-overlay/patches.json",
  "generated/special-question-overlay/crops/example.png",
])].sort();
assert.deepEqual(
  releaseFiles.filter(filename => matchesDeploymentGlob(filename, includeFiles)),
  releaseFiles.filter(filename => matchesDeploymentGlob(filename, legacyIncludeFiles)),
  "the shorter glob must match the same runtime files as the reviewed deployment allowlist",
);
