const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("the packed single-file app matches the current source", async function () {
  const { packedMatchesSource } = await import("../tools/check-pack.mjs");
  assert.ok(packedMatchesSource(), "rPDU Power v1.html is out of date. Run: npm run pack");
});

test("downloads are labeled as sensitive site data", function () {
  const ui = fs.readFileSync(path.join(__dirname, "..", "src", "ui.js"), "utf8");
  // Every call that saves a file (not the download() helper itself) must use a name ending in -SENSITIVE.
  const calls = ui.split("\n").filter(function (line) { return /\bdownload\(/.test(line) && !/function download\(/.test(line); });
  assert.equal(calls.length, 4, "expected four download calls");
  for (const line of calls) assert.match(line, /-SENSITIVE\.(json|csv)"/, "download name not labeled: " + line.trim());
});

test("the app does not tell users to email downloaded site data", function () {
  for (const file of ["../src/ui.js", "../index.html", "../rPDU Power v1.html"]) {
    const text = fs.readFileSync(path.join(__dirname, file), "utf8");
    assert.doesNotMatch(text, /e-?mail (it|that file|them|the file)/i, file);
  }
});
