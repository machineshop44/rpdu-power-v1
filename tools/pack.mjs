import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Browsers turn CRLF into LF before they hash an inline script, so hash the LF text.
function read(file) {
  return fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n?/g, "\n");
}

const html = read("index.html");
const css = read("src/styles.css");
const version = read("src/lib/version.js");
const engine = read("src/lib/engine.js");
const ui = read("src/ui.js");

function hashOf(text) {
  return "'sha256-" + crypto.createHash("sha256").update(text, "utf8").digest("base64") + "'";
}

const styleText = "\n" + css + "\n";
const scriptText = "\n" + version + "\n" + engine + "\n" + ui + "\n";

// The packed page may only run this one inline script and apply this one inline stylesheet.
// The development page (index.html) trusts its own files instead.
let packed = html
  .replace('<link rel="stylesheet" href="src/styles.css">', () => "<style>" + styleText + "</style>")
  .replace(
    /<script src="src\/lib\/version.js"><\/script>\s*<script src="src\/lib\/engine.js"><\/script>\s*<script src="src\/ui.js"><\/script>/,
    () => "<script>" + scriptText + "</script>"
  )
  .replace("script-src 'self'", () => "script-src " + hashOf(scriptText))
  .replace("style-src 'self'", () => "style-src " + hashOf(styleText));

const out = path.join(root, "rPDU Power v1.html");
fs.writeFileSync(out, packed);
if (packed.includes('src="src/') || packed.includes("src/styles.css")) {
  throw new Error("Pack left external file references in the laptop copy.");
}
if (packed.includes("'self'") || !packed.includes("script-src 'sha256-") || !packed.includes("style-src 'sha256-")) {
  throw new Error("Pack did not write the content security policy hashes.");
}
console.log("Wrote " + out);
