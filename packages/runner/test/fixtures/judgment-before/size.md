---
name: size
description: 大きさ: batch / single / split と分割の案
used-by: triage の 2 番
---

2. Size:
   - "batch": a recurring chore of a common kind (approving a share request, requesting access, taking a training,
     filing an expense…). Give "batchKind": a short Japanese name of the kind (e.g. "共有の承認"), the same name
     for the same kind of chore. Batches are shown to the person once a day, together.
   - "single": one agent finishes it in one pane, and the person can judge the output in under 5 minutes.
   - "split": one pane cannot finish it, or it has two or more deliverables. Give 2-8 "children", each one a
     "single" sized task: {"title", "outcome", "startsWhen"?, "agentChecks", "humanChecks", "deliverableForm"}.
     They are only proposed; the person files them by approving this task.
