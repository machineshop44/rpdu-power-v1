const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const engine = require("../src/lib/engine.js");
const lint = require("../tools/lint-html.js");

const root = path.join(__dirname, "..");

function randomText(label) {
  return label + "-" + crypto.randomBytes(6).toString("hex");
}

// ---- Markup building (finding L2) ----

test("ui.js puts only escaped or audited values into markup strings", function () {
  const source = fs.readFileSync(path.join(root, "src", "ui.js"), "utf8");
  assert.deepEqual(lint.lintHtmlConcat(source), []);
  assert.deepEqual(lint.bannerKindViolations(source), []);
});

test("the markup check catches an unescaped value", function () {
  assert.ok(lint.lintHtmlConcat('node.innerHTML = "<p>" + name + "</p>";').length > 0);
  assert.ok(lint.lintHtmlConcat('function row(item) { return "<td>" + item.title + "</td>"; }').length > 0);
  assert.ok(lint.lintHtmlConcat("node.innerHTML = userText;").length > 0);
  assert.ok(lint.bannerKindViolations('box.innerHTML = banner(kind, "hello");').length > 0);
  assert.deepEqual(lint.lintHtmlConcat('node.innerHTML = "<p>" + esc(name) + "</p>";'), []);
  assert.deepEqual(lint.lintHtmlConcat('node.innerHTML = "<p>" + (flag ? "yes" : "no") + "</p>";'), []);
});

test("ui.js has no eval, inline handlers, or network calls", function () {
  const source = fs.readFileSync(path.join(root, "src", "ui.js"), "utf8");
  const engineSource = fs.readFileSync(path.join(root, "src", "lib", "engine.js"), "utf8");
  [source, engineSource].forEach(function (text) {
    assert.ok(!/\beval\s*\(|new Function\s*\(|document\.write|insertAdjacentHTML|outerHTML/.test(text));
    assert.ok(!/fetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource/.test(text));
    assert.ok(!/\son[a-z]+\s*=\s*\\?["']/.test(text.replace(/\.on[a-z]+\s*=/g, "")));
    assert.ok(!/style="/.test(text), "inline style attributes need unsafe-inline in the policy");
  });
});

// ---- Content-Security-Policy (finding L5) ----

function policyOf(html) {
  const found = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
  assert.ok(found, "page needs a Content-Security-Policy meta tag");
  const policy = {};
  found[1].split(";").forEach(function (part) {
    const words = part.trim().split(/\s+/);
    if (words[0]) policy[words[0]] = words.slice(1);
  });
  return policy;
}

test("the development page carries the policy", function () {
  const policy = policyOf(fs.readFileSync(path.join(root, "index.html"), "utf8"));
  assert.deepEqual(policy["default-src"], ["'none'"]);
  assert.deepEqual(policy["connect-src"], ["'none'"]);
  assert.deepEqual(policy["script-src"], ["'self'"]);
  assert.ok(!JSON.stringify(policy).includes("unsafe"));
});

test("the packed page only runs its own inline script and stylesheet", function () {
  const html = fs.readFileSync(path.join(root, "rPDU Power v1.html"), "utf8").replace(/\r\n/g, "\n");
  const policy = policyOf(html);
  assert.deepEqual(policy["connect-src"], ["'none'"]);
  assert.deepEqual(policy["object-src"], ["'none'"]);
  assert.deepEqual(policy["base-uri"], ["'none'"]);
  assert.deepEqual(policy["form-action"], ["'none'"]);
  assert.ok(!JSON.stringify(policy).includes("unsafe"));
  assert.ok(!/<script[^>]*\ssrc=/i.test(html));
  assert.ok(!/<link[^>]*rel="stylesheet"/i.test(html));
  const scripts = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
  assert.equal(scripts.length, 1);
  const styles = html.match(/<style>([\s\S]*?)<\/style>/g) || [];
  assert.equal(styles.length, 1);
  const hashOf = function (text) { return "'sha256-" + crypto.createHash("sha256").update(text, "utf8").digest("base64") + "'"; };
  assert.deepEqual(policy["script-src"], [hashOf(scripts[0].slice("<script>".length, -"</script>".length))]);
  assert.deepEqual(policy["style-src"], [hashOf(styles[0].slice("<style>".length, -"</style>".length))]);
});

// ---- Backups, stored state, and imports (finding L4) ----

function sampleLibrary() {
  return {
    assets: [{ id: "a1", assetName: "CAB-1", assetType: "Cabinet", site: "S1", room: "R1", kind: "other" }],
    links: [{ id: "l1", consumerName: "SRV-1", supplierName: "RPDU-1", maxKva: 1.5 }],
    readings: [{
      id: "r1", recordedAt: "2026-01-02T03:04:05.000Z", site: "S1", room: "R1", cabinet: "CAB-1", rpduName: "CAB-1-A",
      volts: 208, breakers: [{ n: 1, amps: 20, watts: 4160, kilowatts: 4.16, kva: 4.16 }], watts: 4160, kilowatts: 4.16, kva: 4.16,
    }],
    rooms: [{ name: "R1", imageDataUrl: "" }],
  };
}

test("a real backup round-trips through the validator", function () {
  const result = engine.parseBackup(JSON.stringify(Object.assign({ app: "rPDU Power v1", version: "1.3.1" }, sampleLibrary())));
  assert.equal(result.ok, true);
  assert.equal(result.dropped, 0);
  assert.equal(result.state.assets.length, 1);
  assert.equal(result.state.links[0].maxKva, 1.5);
  assert.equal(result.state.readings[0].breakers[0].amps, 20);
  assert.equal(result.state.readings[0].kilowatts, 4.16);
});

test("backups that are not libraries are refused", function () {
  ["", "not json", "[]", "null", "42", '{"hello":"world"}', '{"assets":{"a":1}}', '{"readings":"x"}'].forEach(function (text) {
    assert.equal(engine.parseBackup(text).ok, false, text);
  });
  assert.equal(engine.parseBackup(undefined).ok, false);
});

test("a backup over 25 MB or over the entry limits is refused", function () {
  assert.equal(engine.parseBackup("[" + "0,".repeat(engine.LIMITS.jsonBytes) + "0]").ok, false);
  const tooMany = { readings: new Array(engine.LIMITS.maxReadings + 1).fill({ cabinet: "C", breakers: [{ n: 1, amps: 20 }] }) };
  const refused = engine.parseBackup(JSON.stringify(tooMany));
  assert.equal(refused.ok, false);
  assert.match(refused.message, /more than/);
});

test("validation keeps known fields only and fixes their types", function () {
  const marker = randomText("marker");
  const result = engine.sanitizeState({
    assets: [
      null, 7, "text", [], { assetName: "" },
      { assetName: marker, kind: "<img src=x>", room: { nested: true }, site: 5, extra: "dropped", ["__proto__"]: { polluted: true } },
    ],
    links: [{ consumerName: "A", supplierName: "B", maxKva: "<b>", maxKw: Infinity }, { consumerName: "A" }],
    readings: [
      { cabinet: "C", rpduName: "C-A", volts: "208", kilowatts: "<b>", photoDataUrl: "http://example.invalid/x.png", breakers: [null, { n: 9, amps: 5 }, { n: 1, amps: -3 }, { n: 2, amps: 15 }] },
      { cabinet: "", rpduName: "" },
    ],
    rooms: [{ name: "R", imageDataUrl: "javascript:alert(1)" }, { name: "" }],
  }, { strict: false });
  const asset = result.state.assets[0];
  assert.equal(result.state.assets.length, 1);
  assert.equal(asset.assetName, marker);
  assert.equal(asset.kind, "other");
  assert.equal(asset.room, "");
  assert.equal(asset.site, "5");
  assert.equal(asset.extra, undefined);
  assert.equal(({}).polluted, undefined);
  assert.equal(result.state.links.length, 1);
  assert.equal(result.state.links[0].maxKva, null);
  assert.equal(result.state.links[0].maxKw, null);
  const reading = result.state.readings[0];
  assert.equal(result.state.readings.length, 1);
  assert.equal(reading.volts, 208);
  assert.equal(reading.kilowatts, null);
  assert.equal(reading.photoDataUrl, "");
  assert.deepEqual(reading.breakers.map(function (breaker) { return breaker.n + ":" + breaker.amps; }), ["2:15"]);
  assert.equal(result.state.rooms[0].imageDataUrl, "");
  assert.ok(result.dropped >= 8);
});

test("long text is cut to the name limit", function () {
  const result = engine.sanitizeState({ assets: [{ assetName: "x".repeat(5000) }] }, { strict: false });
  assert.equal(result.state.assets[0].assetName.length, engine.LIMITS.nameLength);
});

test("only small jpeg, png, and webp data URLs count as photos", function () {
  assert.equal(engine.safeImageUrl("data:image/jpeg;base64,AAAA"), "data:image/jpeg;base64,AAAA");
  assert.equal(engine.safeImageUrl("data:image/svg+xml;base64,AAAA"), "");
  assert.equal(engine.safeImageUrl("data:text/html;base64,AAAA"), "");
  assert.equal(engine.safeImageUrl("https://example.invalid/a.png"), "");
  assert.equal(engine.safeImageUrl("data:image/png;base64," + "A".repeat(engine.LIMITS.photoLength)), "");
  assert.equal(engine.safeImageUrl({ toString: function () { return "data:image/png;base64,AAAA"; } }), "");
});

test("reading files skip bad rows and bad photos", function () {
  const file = JSON.stringify({
    kind: "readings",
    readings: [
      null, "x", 5,
      { site: "S", room: "R", cabinet: "C1", volts: 208, amps: [20, "<b>", 30], photoDataUrl: "javascript:alert(1)", recordedAt: "not a date", notes: { a: 1 } },
      { site: "S", room: "R", cabinet: "C2", breakers: [null, { n: 1, amps: 15 }] },
    ],
  });
  const result = engine.applyReadingFile(engine.emptyState(), file);
  assert.equal(result.summary.ok, true);
  assert.equal(result.summary.added, 2);
  assert.equal(result.summary.incomplete, 3);
  const first = result.state.readings[0];
  assert.equal(first.photoDataUrl, "");
  assert.equal(first.notes, "");
  assert.deepEqual(first.breakers.map(function (breaker) { return breaker.amps; }), [20, 30]);
  assert.ok(!Number.isNaN(Date.parse(first.recordedAt)));
  assert.equal(engine.applyReadingFile(engine.emptyState(), "[1,2]").summary.ok, false);
  assert.equal(engine.applyReadingFile(engine.emptyState(), "null").summary.ok, false);
});

test("sheet imports have size and row limits", function () {
  const header = "Consumer Asset Type,Consumer Asset Name,Supplier Asset Type,Supplier Asset Name,Supplier Outlet\n";
  const big = header + "S,A,P,B,1\n".repeat(engine.LIMITS.maxImportRows + 1);
  const rows = engine.applyImport(engine.emptyState(), big);
  assert.equal(rows.summary.ok, false);
  assert.match(rows.summary.message, /rows/);
  const huge = engine.applyImport(engine.emptyState(), "x".repeat(engine.LIMITS.textBytes + 1));
  assert.equal(huge.summary.ok, false);
  assert.match(huge.summary.message, /10 MB/);
});

// ---- Spreadsheet formulas in downloads ----

test("downloaded CSV cells cannot start a spreadsheet formula", function () {
  ["=SUM(A1)", "+1+1", "-2+3", "@cmd", "\tcmd", "\rcmd"].forEach(function (text) {
    assert.ok(engine.csvField(text).replace(/^"/, "").startsWith("'"), JSON.stringify(text));
  });
  assert.equal(engine.csvField("plain"), "plain");
  assert.equal(engine.csvField(-1.5), "-1.5");
  assert.equal(engine.csvField('He said "hi", ok'), '"He said ""hi"", ok"');
  const report = {
    devices: [{ singleCord: true, name: "=HYPERLINK(\"x\")", assetType: "Server", materialName: "", assetNumber: "", operationalStatus: "", cabinet: "", room: "", via: "", outlet: "", plugPosition: "", breaker: "", panel: "", maxKva: null, otherFeeds: [] }],
  };
  assert.ok(engine.impactCsv(report).includes("'=HYPERLINK"));
});

// ---- Forget all data (finding L3) ----

test("forget all data clears every browser key the app writes", function () {
  const source = fs.readFileSync(path.join(root, "src", "ui.js"), "utf8");
  const written = new Set((source.match(/localStorage\.setItem\("([^"]+)"/g) || []).map(function (call) { return /"([^"]+)"/.exec(call)[1]; }));
  assert.ok(written.size >= 2);
  const clear = /function clearStoredCopies\(\) \{[\s\S]*?\r?\n  \}\r?\n/.exec(source);
  assert.ok(clear, "clearStoredCopies() is missing");
  written.forEach(function (key) {
    assert.ok(clear[0].includes('localStorage.removeItem("' + key + '")'), key + " is not cleared");
  });
  assert.ok(clear[0].includes('objectStore("kv").clear()'));
});
