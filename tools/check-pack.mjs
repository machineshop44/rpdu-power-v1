// Checks that the packed single-file app "rPDU Power v1.html" was built from the current source.
// It re-packs in memory (nothing is written) and compares. Run with: npm run check-pack
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Same normalization as tools/pack.mjs: browsers turn CRLF into LF before they hash an inline script.
function read(file) {
  return fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n?/g, "\n");
}

function hashOf(text) {
  return "'sha256-" + crypto.createHash("sha256").update(text, "utf8").digest("base64") + "'";
}

export function buildPacked() {
  const html = read("index.html");
  const styleText = "\n" + read("src/styles.css") + "\n";
  const scriptText = "\n" + read("src/lib/version.js") + "\n" + read("src/lib/engine.js") + "\n" + read("src/ui.js") + "\n";
  return html
    .replace('<link rel="stylesheet" href="src/styles.css">', () => "<style>" + styleText + "</style>")
    .replace(
      /<script src="src\/lib\/version.js"><\/script>\s*<script src="src\/lib\/engine.js"><\/script>\s*<script src="src\/ui.js"><\/script>/,
      () => "<script>" + scriptText + "</script>"
    )
    .replace("script-src 'self'", () => "script-src " + hashOf(scriptText))
    .replace("style-src 'self'", () => "style-src " + hashOf(styleText));
}

export function packedMatchesSource() {
  const file = path.join(root, "rPDU Power v1.html");
  if (!fs.existsSync(file)) return false;
  return fs.readFileSync(file, "utf8").replace(/\r\n?/g, "\n") === buildPacked();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (packedMatchesSource()) {
    console.log("OK: rPDU Power v1.html matches the current source.");
  } else {
    console.error("OUT OF DATE: rPDU Power v1.html does not match the source. Run: npm run pack");
    process.exitCode = 1;
  }
}
