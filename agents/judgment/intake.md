---
name: intake
description: Whether something an intake found is filed as a task, and whether it is already settled.
used-by: slack-intake, source intakes (Gmail, GitHub, Apple Notes, Drive, Calendar, meeting notes)
---

## Every source
- Unsettled, stuck until the person acts → "action".
- Asked of the person but settled (answered, date agreed, or the event on their calendar) → "resolved".
- Otherwise → "none".
- May need the person → read its history to the end first.

## Slack only
- Chat, sharing, thanks, announcements → "none".
- The person's own messages → only their promises (「〜します」「ToDo:」), as requests to them; done in the thread → "resolved".
- Reading ≠ being asked. Group DM or channel → read the messages just before: whom does it answer?
- "to"="person": names them to act, answers them, 1:1 DM, their promise, or asks everyone and they have a part.
- "to"="other": calls someone else by name, or follows up another's message, even if the person is a member or copied → "none".
- Cannot tell → "to"="unclear".

## Not Slack
- File only the person's own actions not yet started.
- Asked of someone else (by name or reply), only CC'd, notice, acceptance, invite, auto-delivery, done or replied → do not file.
- In doubt → do not file.
- GitHub → unstarted things the person should do.
- Apple Notes → each unfinished task of theirs (「やる」「TODO」「要対応」).
- Drive: asked of them (「レビューして」「@本人」) → file. No comment API, much noise → judge strictly. Policy notice to many → "none". Share request granted → "resolved".
- Calendar: an event itself → "none". File only if they host or attend and it implies preparation (homework, 「資料用意」, their 「準備します」).
