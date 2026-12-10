// node test/test.mjs — no dependencies. Fake KV + synthetic emails, exercises MIME parsing and the MCP endpoint.
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { parseMail, decodeWords } from "../src/mime.js";

class FakeKV {
  constructor() { this.m = new Map(); }
  async put(k, v, o = {}) { this.m.set(k, { v, md: o.metadata }); }
  async get(k) { return this.m.get(k)?.v ?? null; }
  async delete(k) { this.m.delete(k); }
  async list({ prefix = "" } = {}) {
    return { keys: [...this.m].filter(([k]) => k.startsWith(prefix)).sort().map(([name, x]) => ({ name, metadata: x.md })), list_complete: true };
  }
}

const b64 = s => Buffer.from(s, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
let pass = 0;
const t = async (name, fn) => { await fn(); pass++; console.log("ok -", name); };

const mails = {
  qp: [
    "From: =?UTF-8?Q?Acme_Caf=C3=A9?= <no-reply@acme.example>",
    "To: signup-acme@inbox.example",
    "Subject: =?UTF-8?B?WW91ciB2ZXJpZmljYXRpb24gY29kZSDinJM=?=",
    "Authentication-Results: mx.cloudflare.net; dkim=pass header.d=acme.example; spf=pass; dmarc=pass",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "Hi! Your verification code is: 482913. It expires in 10 minutes =E2=80=94 or c=",
    "lick https://acme.example/verify?t=3Dabc123&u=3D9 to confirm.",
    "Sent in 2026.",
  ].join("\r\n"),
  multipart: [
    "From: Service <hello@svc.example>",
    "To: me@inbox.example",
    "Subject: Confirm your email",
    'Content-Type: multipart/mixed; boundary="outer"',
    "",
    "--outer",
    'Content-Type: multipart/alternative; boundary="inner"',
    "",
    "--inner",
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    b64('<html><head><style>p{}</style></head><body><p>Welcome &amp; thanks!</p><p>Your login code: <b>AB12-CD34</b></p><a href="https://svc.example/confirm?x=1&amp;y=2">Confirm email</a><img src="https://svc.example/logo.png"></body></html>'),
    "--inner--",
    "--outer",
    'Content-Type: application/pdf; name="invoice.pdf"',
    'Content-Disposition: attachment; filename="invoice.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    "JVBERi0xLjQK",
    "--outer--",
  ].join("\r\n"),
  latin1: [
    "From: alt@old.example",
    "To: me@inbox.example",
    "Subject: =?ISO-8859-1?Q?Gr=FC=DFe?= =?ISO-8859-1?Q?_aus_K=F6ln?=",
    "Content-Type: text/plain; charset=iso-8859-1",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "Sch=F6ne Gr=FC=DFe. Meeting at 10:30, room 1204-B. No codes here.",
  ].join("\r\n"),
};

await t("RFC 2047 words, QP body, codes, links, auth", () => {
  const m = parseMail(mails.qp);
  assert.equal(m.from, "Acme Café <no-reply@acme.example>");
  assert.equal(m.subject, "Your verification code ✓");
  assert.deepEqual(m.auth, { dkim: true, spf: true, dmarc: true });
  assert.match(m.text, /10 minutes — or click https/);
  assert.ok(!m.text.includes("\r"), "CRLF normalized");
  assert.equal(m.codes[0], "482913");
  assert.ok(!m.codes.includes("2026"), "years are not codes");
  assert.deepEqual(m.links, ["https://acme.example/verify?t=abc123&u=9"]);
});

await t("nested multipart, base64 HTML only, attachment, entities", () => {
  const m = parseMail(mails.multipart);
  assert.match(m.text, /Welcome & thanks!/);
  assert.match(m.text, /Confirm email \[https:\/\/svc\.example\/confirm\?x=1&y=2\]/);
  assert.ok(!/style|<p>/.test(m.text));
  assert.deepEqual(m.codes, ["AB12-CD34"]);
  assert.deepEqual(m.links, ["https://svc.example/confirm?x=1&y=2"], "image links dropped, entities decoded");
  assert.deepEqual(m.attachments, [{ filename: "invoice.pdf", type: "application/pdf" }]);
});

await t("latin-1 charset, adjacent encoded words, no false codes", () => {
  const m = parseMail(mails.latin1);
  assert.equal(m.subject, "Grüße aus Köln");
  assert.match(m.text, /Schöne Grüße/);
  assert.deepEqual(m.codes, []);
  assert.equal(decodeWords("plain"), "plain");
});

// ---- worker + MCP ----
const env = { MAIL: new FakeKV(), INBOX_TOKEN: "secret-token-123" };
let n = 0;
const deliver = async (raw, to) => {
  const subject = raw.match(/^Subject: (.*)$/m)[1];
  await worker.email({ raw: new Blob([raw]).stream(), from: "x@sender.example", to, headers: new Headers({ subject }) }, env);
  await new Promise(r => setTimeout(r, 2 + n++)); // distinct timestamps
};
await deliver(mails.latin1, "me@inbox.example");
await deliver(mails.multipart, "me@inbox.example");
await deliver(mails.qp, "signup-acme@inbox.example");

const rpc = async (body, { auth = "Bearer secret-token-123", path = "/mcp" } = {}) => {
  const res = await worker.fetch(new Request("https://inbox.example" + path, {
    method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(body),
  }), env);
  return { status: res.status, json: res.status === 200 ? await res.json() : null };
};
const call = async (name, args) => (await rpc({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args } })).json.result;

await t("discovery open; tool calls and REST need the token (header or path)", async () => {
  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_messages", arguments: {} } }, { auth: null })).status, 401);
  assert.equal((await rpc([{ jsonrpc: "2.0", id: 1, method: "tools/list" }, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_messages" } }], { auth: null })).status, 401);
  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { auth: null })).json.result.tools.length, 4, "discovery is open");
  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_messages" } }, { auth: "Bearer wrong-token-12" })).status, 401);
  const inbox = await worker.fetch(new Request("https://inbox.example/inbox"), env);
  assert.equal(inbox.status, 401);
  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, { auth: "Bearer wrong-token-12" })).status, 200, "ping is open");
  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, { auth: null, path: "/mcp/secret-token-123" })).status, 200);
  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_messages" } }, { auth: null, path: "/mcp/secret-token-12" })).status, 401);
});

await t("initialize, notifications, tools/list, errors", async () => {
  const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  assert.equal(init.json.result.protocolVersion, "2025-06-18");
  assert.ok(init.json.result.capabilities.tools);
  assert.equal((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  const tools = (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json.result.tools.map(x => x.name);
  assert.deepEqual(tools, ["list_messages", "read_message", "wait_for_message", "delete_message"]);
  assert.equal((await rpc({ jsonrpc: "2.0", id: 3, method: "nope" })).json.error.code, -32601);
  const batch = await rpc([{ jsonrpc: "2.0", id: 4, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }]);
  assert.equal(batch.json.length, 1);
  const get = await worker.fetch(new Request("https://inbox.example/mcp", { headers: { authorization: "Bearer secret-token-123" } }), env);
  assert.equal(get.status, 405);
});

await t("list_messages: newest first, filters", async () => {
  const all = (await call("list_messages", {})).structuredContent.messages;
  assert.equal(all.length, 3);
  assert.equal(all[0].to, "signup-acme@inbox.example");
  const f = (await call("list_messages", { to: "SIGNUP-ACME" })).structuredContent.messages;
  assert.equal(f.length, 1);
  assert.equal((await call("list_messages", { subject: "confirm" })).structuredContent.messages.length, 1);
});

await t("read_message latest + by key, raw, json REST", async () => {
  const r = (await call("read_message", { key: "latest" })).structuredContent;
  assert.equal(r.codes[0], "482913");
  assert.match(r.note, /untrusted/);
  const raw = await call("read_message", { key: r.key, raw: true });
  assert.match(raw.content[0].text, /quoted-printable/);
  const res = await worker.fetch(new Request(`https://inbox.example/m/${encodeURIComponent(r.key)}?format=json`, { headers: { authorization: "Bearer secret-token-123" } }), env);
  assert.equal((await res.json()).subject, "Your verification code ✓");
  assert.equal((await call("read_message", { key: "m:0:none" })).isError, true);
});

await t("wait_for_message: finds recent match, times out cleanly", async () => {
  const w = (await call("wait_for_message", { to: "signup-acme", timeout_seconds: 1 })).structuredContent;
  assert.equal(w.found, true);
  assert.equal(w.links[0], "https://acme.example/verify?t=abc123&u=9");
  const none = (await call("wait_for_message", { to: "nobody", timeout_seconds: 1 })).structuredContent;
  assert.equal(none.found, false);
});

await t("wait_for_message: picks up mail that arrives during the wait", async () => {
  const p = call("wait_for_message", { to: "late@", since_minutes: 0, timeout_seconds: 12 });
  setTimeout(() => deliver(mails.qp.replace("signup-acme@", "late@"), "late@inbox.example"), 300);
  const w = (await p).structuredContent;
  assert.equal(w.found, true);
  assert.equal(w.to, "late@inbox.example");
});

await t("delete_message", async () => {
  const k = (await call("list_messages", { to: "late@" })).structuredContent.messages[0].key;
  await call("delete_message", { key: k });
  assert.equal((await call("list_messages", { to: "late@" })).structuredContent.messages.length, 0);
});

console.log(`\n${pass} passed`);
