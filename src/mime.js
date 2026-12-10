// Tiny dependency-free MIME reader: enough to turn real-world verification mail into text.
// Handles: header unfolding, RFC 2047 encoded words, multipart/* (nested), base64,
// quoted-printable, charsets via TextDecoder, HTML -> text. Not a full RFC 5322 parser.

function splitHeadBody(raw) {
  const m = raw.match(/\r?\n\r?\n/);
  if (!m) return [raw, ""];
  return [raw.slice(0, m.index), raw.slice(m.index + m[0].length)];
}

export function parseHeaders(head) {
  const out = [];
  for (const line of head.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && out.length) out[out.length - 1][1] += " " + line.trim();
    else {
      const i = line.indexOf(":");
      if (i > 0) out.push([line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim()]);
    }
  }
  return out;
}

const header = (hs, name) => (hs.find(h => h[0] === name) || [])[1] || "";

function bytesFromBinaryString(s) {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 255;
  return b;
}

function decodeBytes(bytes, charset) {
  try { return new TextDecoder((charset || "utf-8").trim().toLowerCase(), { fatal: false }).decode(bytes); }
  catch { return new TextDecoder("utf-8").decode(bytes); }
}

function b64bytes(s) {
  try { return bytesFromBinaryString(atob(s.replace(/[^A-Za-z0-9+/=]/g, ""))); } catch { return new Uint8Array(); }
}

function qpbytes(s, inHeader = false) {
  if (inHeader) s = s.replace(/_/g, " ");
  s = s.replace(/=\r?\n/g, "");
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "=" && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) { out.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
    else { const code = s.charCodeAt(i); if (code < 256) out.push(code); else out.push(...new TextEncoder().encode(c)); }
  }
  return new Uint8Array(out);
}

// RFC 2047: =?charset?B|Q?text?=  (adjacent encoded words are joined without the space between them)
export function decodeWords(v) {
  return (v || "").replace(/(=\?[^?]+\?[BbQq]\?[^?]*\?=)\s+(?==\?)/g, "$1").replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, cs, enc, txt) =>
    decodeBytes(enc.toUpperCase() === "B" ? b64bytes(txt) : qpbytes(txt, true), cs.replace(/\*.*$/, "")));
}

function param(value, name) {
  const m = value.match(new RegExp(`(?:^|;)\\s*${name}\\*?=\\s*("([^"]*)"|[^;\\s]+)`, "i"));
  if (!m) return "";
  let v = m[2] !== undefined ? m[2] : m[1];
  const ext = v.match(/^([^']*)'[^']*'(.*)$/); // RFC 2231 charset''percent-encoded
  if (ext) { try { v = decodeURIComponent(ext[2]); } catch {} }
  return v;
}

function decodePart(body, hs) {
  const cte = header(hs, "content-transfer-encoding").toLowerCase();
  const ct = header(hs, "content-type") || "text/plain";
  const bytes = cte === "base64" ? b64bytes(body) : cte === "quoted-printable" ? qpbytes(body) : bytesFromBinaryString(body);
  return decodeBytes(bytes, param(ct, "charset") || "utf-8").replace(/\r\n?/g, "\n");
}

// Walk the MIME tree, collecting the first text/plain and text/html bodies and attachment names.
function walk(raw, acc, depth = 0) {
  const [head, body] = splitHeadBody(raw);
  const hs = parseHeaders(head);
  const ct = (header(hs, "content-type") || "text/plain").toLowerCase();
  const disp = header(hs, "content-disposition").toLowerCase();
  if (ct.startsWith("multipart/") && depth < 8) {
    const boundary = param(header(hs, "content-type"), "boundary");
    if (!boundary) return;
    const parts = body.split("--" + boundary);
    for (const p of parts.slice(1)) {
      if (p.startsWith("--")) break;
      walk(p.replace(/^\r?\n/, ""), acc, depth + 1);
    }
    return;
  }
  const filename = param(disp, "filename") || param(header(hs, "content-type"), "name");
  if (disp.startsWith("attachment") || (filename && !ct.startsWith("text/"))) {
    acc.attachments.push({ filename: decodeWords(filename) || "(unnamed)", type: ct.split(";")[0] });
    return;
  }
  if (ct.startsWith("text/plain") && acc.text == null) acc.text = decodePart(body, hs);
  else if (ct.startsWith("text/html") && acc.html == null) acc.html = decodePart(body, hs);
}

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", zwnj: "", zwj: "", copy: "©", reg: "®", hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
const entities = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) =>
  e[0] === "#" ? String.fromCodePoint(parseInt(e[1].toLowerCase() === "x" ? e.slice(2) : e.slice(1), e[1].toLowerCase() === "x" ? 16 : 10) || 32)
    : ENT[e.toLowerCase()] ?? m);

export function htmlToText(html) {
  return entities(html
    .replace(/<(script|style|head|title)[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<a\s[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (m, href, txt) => {
      const t = txt.replace(/<[^>]+>/g, "").trim();
      return t && !href.startsWith("mailto:") ? `${t} [${href}]` : t || href;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|h[1-6]|li|table)>/gi, "\n")
    .replace(/<[^>]+>/g, ""))
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Links and one-time codes are what an agent usually wants from a verification email.
export function extractLinks(text, html) {
  const found = new Set();
  const src = (html || "") + "\n" + (text || "");
  for (const m of src.matchAll(/https?:\/\/[^\s"'<>\]\)]+/g)) found.add(entities(m[0]).replace(/[.,;:!]+$/, ""));
  return [...found].filter(u => !/\.(png|jpe?g|gif|svg|webp|css)(\?|$)/i.test(u)).slice(0, 40);
}

export function extractCodes(subject, text) {
  const src = `${subject}\n${text || ""}`.replace(/https?:\/\/\S+/g, " ");
  const out = [];
  const add = c => { if (!out.includes(c)) out.push(c); };
  // Codes near a keyword first ("code", "OTP", "PIN", "verification", ...), then bare 4-8 digit numbers.
  const kw = /\b(code|otp|pin|passcode|token|verif\w*|confirm\w*|one[- ]time|security|log[- ]?in|sign[- ]?in)\b|Bestätigung|código|コード/i;
  for (const line of src.split(/\n/)) {
    if (!kw.test(line)) continue;
    for (const m of line.matchAll(/\b(?:\d{3}[- ]\d{3}|[A-Z0-9]{4,8}(?:-[A-Z0-9]{3,6})?)\b(?!-\w)/g))
      if (/\d/.test(m[0]) && !/^(19|20)\d\d$/.test(m[0])) add(m[0]);
  }
  if (!kw.test(src)) return out;
  for (const m of src.matchAll(/(?<![\d.,:/#-])\d{4,8}(?![\d.,:/-])/g)) if (!/^(19|20)\d\d$/.test(m[0])) add(m[0]);
  return out.slice(0, 5);
}

export function parseMail(raw) {
  const [head] = splitHeadBody(raw);
  const hs = parseHeaders(head);
  const acc = { text: null, html: null, attachments: [] };
  walk(raw, acc);
  const subject = decodeWords(header(hs, "subject"));
  let text = acc.text != null && acc.text.trim() ? acc.text.trim() : acc.html ? htmlToText(acc.html) : "";
  if (/<(img|div|table|p|br|a)\b[^>]*>/i.test(text)) text = htmlToText(text); // "plain" parts that are really HTML
  const auth = header(hs, "authentication-results");
  return {
    from: decodeWords(header(hs, "from")),
    to: decodeWords(header(hs, "to")),
    date: header(hs, "date"),
    subject,
    auth: { dkim: /dkim=pass/i.test(auth), spf: /spf=pass/i.test(auth), dmarc: /dmarc=pass/i.test(auth) },
    text,
    codes: extractCodes(subject, text),
    links: extractLinks(text, acc.html),
    attachments: acc.attachments,
  };
}
