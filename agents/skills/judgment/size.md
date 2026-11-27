---
name: size
description: 大きさ: batch / single / split と分割の案
used-by: triage の 2 番
---

2. Size:
- If it is a recurring chore of a common kind (approving a share, requesting access, a training, an expense) → "batch", with "batchKind": a short Japanese name of the kind, the same for the same kind (e.g. "共有の承認").
- If one agent finishes it in one pane and the person can judge the output in under 5 minutes → "single".
- If one pane cannot finish it, or it has 2+ deliverables → "split", with 2-8 "children", each "single": {"title", "outcome", "startsWhen"?, "agentChecks", "humanChecks", "deliverableForm"}.
