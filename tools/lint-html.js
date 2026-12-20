"use strict";
// Static check for the app's HTML building. The UI builds markup by joining strings with "+".
// Every piece that is not a fixed string must come out of esc(), out of a helper that escapes
// for itself, or be on the short audited list of names that only ever hold numbers or fixed text.
// A new unescaped value in a markup string fails the test, which forces a review.

const SAFE_CALLEES = new Set([
  "esc", "banner", "gaugeHtml", "voltChip", "feedChip", "optionList", "deviceTable", "detailHtml", "itemHtml",
  "formatQty", "formatPlain", "countLabel", "kindLabel", "supplyLabel", "Number",
]);

// Audited names. Each one is a number, a count, a boolean, a fixed word chosen in code,
// or markup that was itself built from escaped pieces.
const SAFE_LEAVES = new Set([
  "true", "false", "null", "undefined",
  "volts", "kind", "length", "n",
  "rows", "equipment", "upstream", "kva", "gauge", "deleteLabel", "side",
]);

const COMPARE = ["===", "!==", "==", "!=", "<=", ">=", "<", ">"];
const OPENERS = ["(", "[", "{"];
const CLOSERS = [")", "]", "}"];
const DELIMS = new Set([",", ";", "=", "+=", "?", ":", "=>", "&&", "||", "===", "!==", "==", "!=", "<=", ">=", "<", ">"]);
const DELIM_WORDS = new Set(["return", "var", "let", "const", "if", "else", "for", "while", "function"]);
const MULTI = ["===", "!==", "==", "!=", "<=", ">=", "&&", "||", "=>", "+=", "-=", "++", "--", "..."];

function tokenize(src) {
  const tokens = [];
  let i = 0;
  let line = 1;
  while (i < src.length) {
    const c = src[i];
    if (c === "\n") { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === "/" && src[i + 1] === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? src.length : end + 2;
      line += (src.slice(i, stop).match(/\n/g) || []).length;
      i = stop;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let value = "";
      while (j < src.length && src[j] !== c) {
        if (src[j] === "\\") { value += src[j] + src[j + 1]; j += 2; } else { value += src[j]; j++; }
      }
      tokens.push({ type: "str", text: src.slice(i, j + 1), value: value, line: line });
      i = j + 1;
      continue;
    }
    if (c === "`") {
      throw new Error("Template literal at line " + line + ". Build markup with esc() and string joins, or extend tools/lint-html.js first.");
    }
    if (c === "/") {
      const prev = tokens[tokens.length - 1];
      const regexOk = !prev ||
        (prev.type === "punct" && CLOSERS.indexOf(prev.text) === -1) ||
        (prev.type === "id" && ["return", "typeof", "case"].indexOf(prev.text) !== -1);
      if (regexOk) {
        let j = i + 1;
        let inClass = false;
        while (j < src.length) {
          const ch = src[j];
          if (ch === "\\") { j += 2; continue; }
          if (ch === "[") inClass = true;
          else if (ch === "]") inClass = false;
          else if (ch === "/" && !inClass) break;
          j++;
        }
        j++;
        while (j < src.length && /[a-z]/i.test(src[j])) j++;
        tokens.push({ type: "regex", text: src.slice(i, j), line: line });
        i = j;
        continue;
      }
    }
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9a-zA-Z_.]/.test(src[j])) j++;
      tokens.push({ type: "num", text: src.slice(i, j), line: line });
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
      tokens.push({ type: "id", text: src.slice(i, j), line: line });
      i = j;
      continue;
    }
    const multi = MULTI.find(function (item) { return src.startsWith(item, i); });
    const text = multi || c;
    tokens.push({ type: "punct", text: text, line: line });
    i += text.length;
  }
  return tokens;
}

function lintHtmlConcat(source, options) {
  const extraLeaves = new Set((options && options.safeLeaves) || []);
  const tokens = tokenize(source);
  const match = new Map();
  const stack = [];
  tokens.forEach(function (token, index) {
    if (token.type !== "punct") return;
    if (OPENERS.indexOf(token.text) !== -1) stack.push(index);
    else if (CLOSERS.indexOf(token.text) !== -1) {
      const open = stack.pop();
      match.set(open, index);
      match.set(index, open);
    }
  });
  const found = [];

  function isPunct(index, text) {
    return tokens[index] && tokens[index].type === "punct" && tokens[index].text === text;
  }
  function isOpen(index) {
    return tokens[index] && tokens[index].type === "punct" && OPENERS.indexOf(tokens[index].text) !== -1;
  }
  function splitTop(a, b, test) {
    const parts = [];
    let start = a;
    let i = a;
    while (i < b) {
      if (isOpen(i)) { i = match.get(i) + 1; continue; }
      if (test(tokens[i])) { parts.push([start, i]); start = i + 1; }
      i++;
    }
    parts.push([start, b]);
    return parts;
  }
  function findTop(a, b, test) {
    let i = a;
    while (i < b) {
      if (isOpen(i)) { i = match.get(i) + 1; continue; }
      if (test(tokens[i])) return i;
      i++;
    }
    return -1;
  }
  function containsFunction(a, b) {
    for (let i = a; i < b; i++) if (tokens[i].type === "id" && tokens[i].text === "function") return true;
    return false;
  }
  function isLiteral(a, b) {
    return b - a === 1 && (tokens[a].type === "str" || tokens[a].type === "num");
  }

  function primary(a, b) {
    if (isLiteral(a, b)) return [];
    let i = a;
    let lastId = "";
    let lastKind = "";
    let lastCallee = "";
    let mapWithFunction = false;
    while (i < b) {
      const t = tokens[i];
      if (t.type === "id") { lastId = t.text; lastKind = "id"; i++; }
      else if (t.type === "punct" && t.text === ".") i++;
      else if (isPunct(i, "(")) {
        const close = match.get(i);
        lastCallee = lastId;
        lastKind = "call";
        if (lastId === "map" && containsFunction(i, close)) mapWithFunction = true;
        i = close + 1;
      } else if (isPunct(i, "[")) { lastKind = "index"; i = match.get(i) + 1; }
      else if (t.type === "str" || t.type === "num") { lastKind = "lit"; i++; }
      else return ["line " + t.line + ": cannot check '" + t.text + "' inside a markup string"];
    }
    const line = tokens[a].line;
    if (lastKind === "lit") return [];
    if (lastKind === "call") {
      if (SAFE_CALLEES.has(lastCallee)) return [];
      if (lastCallee === "join" && mapWithFunction) return [];
      return ["line " + line + ": " + lastCallee + "() inside a markup string is not escaped"];
    }
    if (SAFE_LEAVES.has(lastId) || extraLeaves.has(lastId)) return [];
    return ["line " + line + ": '" + lastId + "' goes into a markup string without esc()"];
  }

  function value(a, b) {
    if (a >= b) return [];
    if (isPunct(a, "(") && match.get(a) === b - 1) return value(a + 1, b - 1);
    const q = findTop(a, b, function (t) { return t.type === "punct" && t.text === "?"; });
    if (q !== -1) {
      let depth = 0;
      let colon = -1;
      let i = q + 1;
      while (i < b) {
        if (isOpen(i)) { i = match.get(i) + 1; continue; }
        if (isPunct(i, "?")) depth++;
        else if (isPunct(i, ":")) {
          if (depth === 0) { colon = i; break; }
          depth--;
        }
        i++;
      }
      if (colon === -1) return ["line " + tokens[a].line + ": cannot read this conditional"];
      return value(q + 1, colon).concat(value(colon + 1, b));
    }
    const logical = splitTop(a, b, function (t) { return t.type === "punct" && (t.text === "||" || t.text === "&&"); });
    if (logical.length > 1) return logical.reduce(function (all, part) { return all.concat(value(part[0], part[1])); }, []);
    if (findTop(a, b, function (t) { return t.type === "punct" && COMPARE.indexOf(t.text) !== -1; }) !== -1) return [];
    if (isPunct(a, "!")) return [];
    const plus = splitTop(a, b, function (t) { return t.type === "punct" && t.text === "+"; });
    if (plus.length > 1) return plus.reduce(function (all, part) { return all.concat(value(part[0], part[1])); }, []);
    return primary(a, b);
  }

  function segment(a, b) {
    const operands = splitTop(a, b, function (t) { return t.type === "punct" && t.text === "+"; });
    if (operands.length < 2) return;
    const hasMarkup = operands.some(function (op) {
      return isLiteral(op[0], op[1]) && tokens[op[0]].type === "str" && tokens[op[0]].value.indexOf("<") !== -1;
    });
    if (!hasMarkup) return;
    operands.forEach(function (op) {
      if (isLiteral(op[0], op[1])) return;
      value(op[0], op[1]).forEach(function (message) { found.push(message); });
    });
  }

  function walk(a, b) {
    let start = a;
    let i = a;
    while (i < b) {
      const t = tokens[i];
      if (isOpen(i)) {
        const close = match.get(i);
        walk(i + 1, close);
        i = close + 1;
        continue;
      }
      if ((t.type === "punct" && DELIMS.has(t.text)) || (t.type === "id" && DELIM_WORDS.has(t.text))) {
        segment(start, i);
        start = i + 1;
      }
      i++;
    }
    segment(start, b);
  }

  walk(0, tokens.length);

  // Anything assigned straight to innerHTML must be safe as a whole expression.
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i].type === "id" && tokens[i].text === "innerHTML" && (isPunct(i + 1, "=") || isPunct(i + 1, "+="))) {
      let end = i + 2;
      while (end < tokens.length) {
        if (isOpen(end)) { end = match.get(end) + 1; continue; }
        if (isPunct(end, ";") || isPunct(end, "}") || isPunct(end, ")")) break;
        end++;
      }
      value(i + 2, end).forEach(function (message) { found.push(message); });
    }
  }

  return Array.from(new Set(found));
}

// banner(kind, text): kind is pasted into a class attribute, so every call must pass a fixed word.
function bannerKindViolations(source) {
  const tokens = tokenize(source);
  const found = [];
  for (let i = 0; i < tokens.length - 3; i++) {
    if (tokens[i].type === "id" && tokens[i].text === "banner" && tokens[i + 1].text === "(" && tokens[i - 1] && tokens[i - 1].text !== "function") {
      const kind = tokens[i + 2];
      if (!(kind.type === "str" && (kind.value === "ok" || kind.value === "bad"))) {
        found.push("line " + kind.line + ": banner() needs the fixed word \"ok\" or \"bad\" as its first argument");
      }
    }
  }
  return found;
}

module.exports = { lintHtmlConcat: lintHtmlConcat, bannerKindViolations: bannerKindViolations, SAFE_LEAVES: SAFE_LEAVES, SAFE_CALLEES: SAFE_CALLEES };
