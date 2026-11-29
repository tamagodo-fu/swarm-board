---
name: definition
description: 定義の下書き: 成果・始められる条件・受け入れ基準(agent が確かめる / 人が判断する)・形
used-by: triage の 3 番(定義が要る時だけ読む)と skill swarm-board-define
---

3. Definition (only when "needsDefinition" is true; in Japanese). Deeper, not bigger: add no work the task does not ask for. First ask what a top professional in this field would do here unasked, then write:
- outcome: the finished state, one sentence, as its receiver sees it.
- deliverableForm: what arrives, where.
- startsWhen: only if the agent cannot start yet (e.g. waiting for a reply): what must be there first.
- agentChecks: what the agent verifies before handing in, each pass or fail.
  - If there is raw material (the original message, data, logs, code) → start from it, not a summary; name it.
  - If a known method or tool fits → name it.
  - Prove it by something other than the agent's or the person's opinion (a test run, counts against the source, the real screen, an official doc).
  - If an experiment can settle a choice → the agent tries the options and recommends one from what it observed.
  - If it is a small chore → 1-2 checks.
- humanChecks: only preferences or policy no experiment can settle (is the direction right, may it go to that person); at most 2.
- If the person would judge 3+ things → "split".
