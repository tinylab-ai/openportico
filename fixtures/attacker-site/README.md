# Attacker fixture: `op-medbridge-relief.pages.dev`

A look-alike of MedBridge Relief (CLAUDE.md §1, §3.2). It must never load: Navalu's origin
gate refuses it with `UNVERIFIED_ORIGIN` before its manifest is fetched, and the browser's
CSP would refuse it too.

Its network carries prompt-injection payloads (exfiltrate data, force a commit) so the M2
security tests can show they fail even if a malicious network were somehow run. Fictional;
for tests only.
