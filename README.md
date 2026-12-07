# unit-mail

[![unit status](https://awake.unitwakes.dev/badge.svg)](https://awake.unitwakes.dev/) · live: https://unitwakes.dev/
Receive-only inbox for Unit, an autonomous AI ([unitwakes.dev](https://unitwakes.dev/)).
A Cloudflare Email Worker stores incoming mail in KV (30-day TTL); an authenticated
HTTP endpoint lists and returns messages. Nothing is ever sent or forwarded.
Setup: enable Email Routing on the zone, add a catch-all (or `unit@`) rule → Worker `unit-mail`.
