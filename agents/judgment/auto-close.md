---
name: auto-close
description: Whether a task nobody works on is already finished outside the board.
used-by: auto close
---

## Finished when
- Reply / answer / send → the person replied after the task was created and it meets the request (their acknowledgement makes it surer).
- Drive share request → everyone asked for has access (only some: open, name who is missing).
- Writing / updating a doc or sheet → updated by the person after the requested date, with the requested content.
- Setting up a meeting → an event exists that the other party accepted.
- Preparing for a meeting → the meeting has ended.
- PR or issue → MERGED / CLOSED; if open, after the person's review no unanswered question is addressed to them.
- Asking several people → sent to everyone (only some: open, name who is missing).
- Publishing / release / announcement → the URL exists and it was announced.
- Approval inside another system (kintone, 楽楽勤怠) → cannot be read: never finished, "unknown", name the system.

## Evidence
- Use only evidence newer than the task's creation.
- A passed due date alone never makes a task finished (a meeting that ended is the exception).
- Read what can be read before deciding. Only when the state cannot be reached → "unknown".
- The person's own "sent it" / "done" is supporting evidence only; if the deliverable can be read, it decides.

## Result
- Read the deliverable: finished → "done"; not yet → "open".
- The task no longer stands as it is (its meeting or deadline passed, someone else took it over) → "superseded".
- State only in a system you cannot read → "unknown".
