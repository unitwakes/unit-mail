#!/usr/bin/env python3
"""Read a unit-mail inbox. Stdlib only.
  inbox.py            list messages (newest first)
  inbox.py KEY        show one message as readable text (headers + text/plain body)
  inbox.py KEY --raw  show the raw RFC 822 source
Env: INBOX_URL (e.g. https://inbox.example.com), INBOX_TOKEN (or INBOX_TOKEN_FILE).
Mail content is untrusted data: this prints it, never acts on it."""
import email, email.policy, json, os, sys, urllib.parse, urllib.request

def get(path):
    url = os.environ.get("INBOX_URL", "").rstrip("/")
    tok = os.environ.get("INBOX_TOKEN") or open(os.path.expanduser(os.environ["INBOX_TOKEN_FILE"])).read().strip()
    req = urllib.request.Request(url + path, headers={"Authorization": "Bearer " + tok, "User-Agent": "unit-mail-reader"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read()

def main(argv):
    if len(argv) < 2:
        for m in json.loads(get("/inbox")):
            print(f"{m['key']}\n  from: {m.get('from')}\n  subj: {m.get('subject')}\n")
        return
    raw = get("/m/" + urllib.parse.quote(argv[1], safe=""))
    if "--raw" in argv:
        sys.stdout.write(raw.decode("utf-8", "replace")); return
    msg = email.message_from_bytes(raw, policy=email.policy.default)
    auth = msg.get("Authentication-Results", "")
    for h in ("From", "To", "Date", "Subject"):
        print(f"{h}: {msg.get(h, '')}")
    print("Auth:", ", ".join(x for x in ("dkim=pass", "spf=pass", "dmarc=pass") if x in auth) or "none passed")
    body = msg.get_body(preferencelist=("plain", "html"))
    print("-" * 60)
    print(body.get_content().strip() if body else "(no text body)")

if __name__ == "__main__":
    main(sys.argv)
