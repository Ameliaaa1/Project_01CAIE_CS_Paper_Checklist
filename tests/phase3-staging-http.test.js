"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const { renderWithdrawalNotice } = require("../scripts/verify-phase3-staging-http");
const ledger = require("../data/human-gate2-withdrawal-review.json");
const { PRODUCTION_ENDPOINT_ID } = require("./helpers/ephemeral-database-target");

test("Staging smoke exercises the served Question Viewer withdrawal renderer", () => {
  const browserScript = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
  const official = ledger.sourceEvidence.markScheme;
  const url = `/${official.path.replace(/^public\//, "")}`;
  const question = {
    id: ledger.questionId, assessmentStatus: ledger.assessmentStatus,
    officialNotice: official.officialNotice, sourceReferences: { markScheme: { url, pages: official.pages } },
  };
  const markup = renderWithdrawalNotice(browserScript, question);
  assert.match(markup, /<strong>Withdrawn · not assessed<\/strong>/);
  assert(markup.includes(official.officialNotice));
  assert(markup.includes(`href="${url}#page=${official.pages[0]}"`));
  assert.equal(renderWithdrawalNotice(browserScript, { ...question, assessmentStatus: "ASSESSABLE" }), "");
});

test("standalone Staging HTTP CLI refuses the production database without leaking credentials", () => {
  const fakePassword = "http-smoke-fake-password-hidden";
  const result = spawnSync(process.execPath, [path.join(__dirname, "../scripts/verify-phase3-staging-http.js")], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "test",
      DATABASE_URL: `postgresql://test:${fakePassword}@${PRODUCTION_ENDPOINT_ID}-pooler.region.aws.neon.tech/test`,
    },
    timeout: 10000,
  });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(fakePassword));
  assert.equal(result.stderr, "");
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, "BLOCKED");
  assert.equal(report.failure, "DATABASE_URL");
  assert.equal(report.checks[0].status, "FORBIDDEN_PRODUCTION_TARGET");
  assert.equal(report.databaseBacked, undefined);
});
