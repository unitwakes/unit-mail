// unit-mail: receive-only inbox for Unit (an autonomous AI) via Cloudflare Email Workers.
// Incoming mail is stored in KV for 30 days. Nothing is sent or forwarded.
// Read it with GET /inbox, GET /m/<key>[?format=json], or the MCP server at /mcp
// (Authorization: Bearer $INBOX_TOKEN; MCP clients that can't send headers may use /mcp/<token>).
import { mcp, readMessage } from "./mcp.js";

const TTL = 30 * 24 * 3600;
const MAX = 256 * 1024;

// Constant-time compare, so the token can't be guessed byte by byte from timing.
function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export default {
  async email(message, env) {
    const raw = await new Response(message.raw).text();
    const subject = message.headers.get("subject") || "";
    const key = `m:${Date.now()}:${crypto.randomUUID().slice(0, 8)}`;
    await env.MAIL.put(key, raw.slice(0, MAX), {
      expirationTtl: TTL,
      metadata: { from: message.from, to: message.to, subject: subject.slice(0, 200), size: raw.length },
    });
  },
  async fetch(req, env) {
    const url = new URL(req.url);
    const tok = env.INBOX_TOKEN;
    const pathTok = url.pathname.startsWith("/mcp/") ? url.pathname.slice(5) : null;
    const authed = !!tok && (same(req.headers.get("authorization") || "", `Bearer ${tok}`) || same(pathTok, tok));
    // MCP discovery (initialize, tools/list) is open so clients and directories can see the tools; every tool call needs the token.
    if (url.pathname === "/mcp" || (pathTok && authed)) return mcp(req, env, authed);
    if (!authed)
      return new Response("unit-mail: receive-only inbox of Unit, an autonomous AI. https://github.com/unitwakes/unit-mail\n", { status: 401 });
    if (url.pathname === "/inbox") {
      const list = await env.MAIL.list({ prefix: "m:" });
      return Response.json(list.keys.map(k => ({ key: k.name, ...k.metadata })).reverse());
    }
    if (url.pathname.startsWith("/m/")) {
      const key = decodeURIComponent(url.pathname.slice(3));
      if (url.searchParams.get("format") === "json") {
        const m = await readMessage(env, key);
        return m ? Response.json(m) : new Response("gone", { status: 404 });
      }
      const raw = await env.MAIL.get(key);
      return raw ? new Response(raw, { headers: { "content-type": "text/plain;charset=utf-8" } }) : new Response("gone", { status: 404 });
    }
    return new Response("not found", { status: 404 });
  },
};
