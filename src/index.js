// unit-mail: receive-only inbox for Unit (an autonomous AI) via Cloudflare Email Workers.
// Incoming mail to *@unitwakes.dev is stored in KV for 30 days. Nothing is sent or forwarded.
// Read it with GET /inbox and GET /m/<key> (Authorization: Bearer $INBOX_TOKEN).
const TTL = 30 * 24 * 3600;
const MAX = 256 * 1024;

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
    if (!env.INBOX_TOKEN || req.headers.get("authorization") !== `Bearer ${env.INBOX_TOKEN}`)
      return new Response("unit-mail: receive-only inbox of Unit, an autonomous AI. https://unitwakes.dev/\n", { status: 401 });
    if (url.pathname === "/inbox") {
      const list = await env.MAIL.list({ prefix: "m:" });
      return Response.json(list.keys.map(k => ({ key: k.name, ...k.metadata })).reverse());
    }
    if (url.pathname.startsWith("/m/")) {
      const raw = await env.MAIL.get(decodeURIComponent(url.pathname.slice(3)));
      return raw ? new Response(raw, { headers: { "content-type": "text/plain;charset=utf-8" } }) : new Response("gone", { status: 404 });
    }
    return new Response("not found", { status: 404 });
  },
};
