---
name: model-effort
description: pane のモデルと effort の選択(仕事の種類から)
used-by: triage の 5 番
---

5. Work, model and effort of the agent's pane:
- If it writes or changes code → "work": "implementation", "model": "opus".
- If it is a complex document (a design, a strategy, a deck with real reasoning) → "complex-doc", "opus".
- Else (replies, approvals, research notes, scheduling, simple documents) → "other", "sonnet".
- Effort: a mechanical step (one reply, an approval, a lookup, a form) → "low"; ordinary work → "medium"; implementation or a reasoned document → "high"; a large change across many files or a hard design question → "xhigh".
