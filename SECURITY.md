# Security policy

OpenPortico is built for humanitarian work, where a security flaw can cost more than
data. Please report vulnerabilities privately.

## How to report

Use GitHub's private vulnerability reporting: the **Security** tab of this repository,
then **Report a vulnerability**. Please do not open a public issue for a security problem.

Include what you found, how to reproduce it, and what an attacker could do with it. We
aim to reply within five working days.

## In scope

- The origin gate (`packages/runtime`): anything that loads a partner that is not in the
  signed registry, or sends a request to an origin the gate should refuse.
- The commit gate (`packages/commit-gate`): any way to commit without the required
  passkey approvals, to replay a token, or to make the approver sign something other
  than what the page shows.
- The verifier (`packages/verifier`): any record it accepts that it should reject.
- Prompt injection that leads to an action, a commitment or data leaving its owner.
- Keys or secrets in the repository or its history.

## Out of scope

- The demo approvers ("Demo approver", "Demo - simulated approver"). They are accepted
  only because the demo manifests set `commit_policy.demo_approvals: true`, and the
  verifier marks them DEMO. A real deployment sets it to `false`.
- The guided replay at `/api/v1`. Its model answers are scripted on purpose.
- The vendored runtime itself: please report those upstream to
  `cognizant-ai-labs/agentic-web`. Do tell us if OpenPortico's use of it is the problem.
