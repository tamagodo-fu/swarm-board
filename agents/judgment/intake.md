---
name: intake
description: Whether something an intake found is filed as a task, and whether it is already settled.
used-by: slack-intake, source intakes (Gmail, GitHub, Apple Notes, Drive, Calendar, meeting notes)
---

## Every source
- Nothing moves until the person does something, and it is not settled → "action".
- It asked something of the person but is settled (they already answered, the date and time are agreed, or the matching event is on their calendar) → "resolved".
- Otherwise → "none".
- Something may need the person → read its history to the end before judging.

## Slack only
- Chat, sharing, thanks, announcements, nothing asked of the person → "none".
- The person's own messages → keep only their promises to do something (「〜します」「〜しておきます」「ToDo:」), judged like a request to them; done in the thread → "resolved".

## Not Slack
- File only the person's own actions not yet started.
- Only CC'd, someone else is the main owner, a mere notice, acceptance, calendar invite or auto-delivery, already done or replied → do not file.
- In doubt → do not file (a false positive in the Inbox is worse than a miss).
- GitHub → unstarted things the person should do.
- Apple Notes → each unfinished task of the person (「やる」「TODO」「〜する」「要対応」).
- Drive: an action asked of the person (「レビューして」「確認お願い」「@本人」) → file. No comment/mention API and much noise → judge conservatively. Policy announcement shared with many → "none". Share request already granted → "resolved".
- Calendar: the event itself is not a to-do ("none"). File only if the person hosts or attends and it implies their preparation (homework in the description, 「資料用意」, their 「準備します」).
