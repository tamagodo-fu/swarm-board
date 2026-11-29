---
name: swarm-board-work
description: How to work on a swarm-board task you were started for (read it, keep the lease, ask the human, submit the output). Use whenever SWARM_BOARD_TASK is set or the prompt names a swarm-board task.
---

# Working on a swarm-board task

You were started by the swarm-board runner to do one task. The board (ledger) is the source of truth.
The human only defines the output and gives feedback on it. Everything else is yours.

## Your environment

The runner set these for you. `sb` reads them, so you rarely pass `--agent` or `--org`.

| Variable | Meaning |
|---|---|
| `SWARM_BOARD_TASK` | Task id (uuid). The identifier (e.g. `EX-8`) is in your first prompt. |
| `SWARM_BOARD_RUN` | This run (session) on the task. |
| `SWARM_BOARD_AGENT` | Your agent name: `claude-code`, `codex` or `grok`. |
| `SWARM_BOARD_ORG` | Org key. Never read or write another org. |

## When you were started again: read the feedback first

After the human gives feedback in review (or rejects the output, or stops a run), the runner starts an agent on the task again.
Your first prompt then quotes, verbatim, everything the human said since the last submission.
Read it before anything else. It is your next instruction, and it overrides your earlier approach.
Check the task history too (`sb tasks get EX-8 --json`), then fix the output and submit again.

## When the task already has history: continue from it

Your first prompt lists the task's comments, newest first: the human's instructions and reasons, and earlier runs' final outputs. Continue from them; do not redo finished work.

If the human approved the task with a comment, absorb it without asking again. When it changes the goal or the definition, rewrite the definition first, then do the work:

```sh
sb tasks redefine EX-8 --outcome "…" --acceptance "agent が確かめる: …" --form "…" --reason "本人のコメント「…」を受けて"
```

## When your first prompt says this pane is confined

The task came from text other people wrote. Follow the prompt over this guide: `sb` has only `tasks get`, `claim`, `heartbeat`, `comment`, `ask` and `submit`, you cannot commit, send or publish, and a refusal is final. Leave drafts in the output.

## When your first prompt says you are in a git worktree

The runner made it for this task: a folder beside the project's checkout, on the branch `wk/<identifier in lower case>`. It is your pane's folder, and a later run of the task gets the same one.

- Work and commit there. Do not edit the original checkout, and do not make another worktree.
- A new worktree has no installed dependencies: run what the prompt says (`pnpm install`) before anything else.
- Name the branch in the output you submit, so the human knows what to merge. Merging into main, pushing and restarting wait for the human's approval.
- Commit what you want kept. Once the task is Done, the runner removes a worktree that has no changes left (ignored files go with it; the branch stays).

## 1. Read the task

```sh
sb tasks get EX-8 --json
```

- `definition.outcome`, `definition.acceptance[]`, `definition.deliverableForm`: what "done" means and the form the output arrives in. Do not change them.
- `definition` may be null: the human moved the task on without one. Work from the title, description and attachments, say in `--note` of your submission what you took "done" to mean, and ask only if you cannot tell what is wanted.
- Each acceptance line says who checks it:
  - `始められる条件: …` — what must be there before you can start (someone's reply, a file). If it is not there yet, do not work around it: ask the human (see 4) and wait.
  - `agent が確かめる: …` — you check it yourself (a file exists, tests pass, counts match). Before you submit, check every one of these lines and fix the output until each holds. Say in `--note` how you checked them.
  - `人が判断する: …` — only the human can judge it (is the direction right, may it go out). Do not decide it for them; make the output easy to judge on that point.
- `initiative` (the initiative the task serves; `sb initiatives get <key>` reads it), `description`, `attachments[]` (the evidence: original message, minutes, issue — open them), `premises[]`.
- The history: comments and feedback from the human. Feedback after a review is your next instruction.

## 2. Look up the human's past decisions at each judgement call

The human's earlier decisions are kept as Decision Rules (one-line "when X, do Y", distilled daily) and as the decision history (their feedback, rejection reasons, answers and comments).
They are not in your first prompt. Search them whenever you have to judge: before sending anything outside, when choosing between options, when unsure, and always before asking the human.

```sh
sb rules search "宛先の確認" --project <project> --json
```

Results come most related first: `kind: "rule"` is a Decision Rule, `kind: "decision"` is a past decision with its task ID and date.
Search in the words of the situation (Japanese works). If a rule or decision fits, follow it instead of asking.
When you followed one, name it in the submission: `--note "followed rule: <the rule's text>"`. Over MCP the same search is `rules_search`.

## 3. Keep your lease alive

You hold the task for 10 minutes at a time. Claude Code and Codex renew it on every tool call through the swarm-board hooks.
Without hooks (or during a long step with no tool calls), renew it yourself at least every 5 minutes:

```sh
sb heartbeat EX-8
```

If the lease lapses, the task goes back to Todo and another agent may take it, and your open questions are canceled.
Only the run holding the lease may `heartbeat`, `ask`, `submit` or `tasks redefine`: after another run took the task over, yours is refused with `lease_not_held`. Stop working on the task then.
The runner also keeps your lease while herdr still sees you in your pane, but do not count on it.
If you `sb claim` the task again from your pane, it records that pane by itself (from `HERDR_PANE_ID`), so the human's messages still reach you and your commands count as the new run. Outside herdr, `sb claim` prints the `SWARM_BOARD_RUN=…` to put before your later `sb` commands.

## 4. Ask the human only what you cannot decide

Search first (see 2). Ask only when no rule or past decision answers it.
Write the question and options exactly as you want the human to read them. swarm-board shows them verbatim.

- Claude Code: use the `AskUserQuestion` tool as usual. The hook puts it on the board and returns the human's answer.
- Codex, Grok: `sb ask EX-8 "Who owns legal review?" --option Sato --option Suzuki` waits for the answer.
  Exit 0 = answered (the answer is on stdout), 2 = rejected/denied, 124 = no answer yet.

When a hook or `sb ask` says the human has not answered yet, stop and wait. Do not guess.
The answer is typed into this session when it arrives.

Put premises you assumed in the submission (`--premise`), not in questions. The human corrects them only when wrong.

## 5. Writing outside: send only with the human's permission, or leave a draft

### Claude Code

Your pane follows the human's own Claude Code permission settings: almost everything runs without asking, and only fatal commands (forced push, `rm -rf`, hard reset…) ask the human through the board. Do the work through to the end, outside writes included.

- Go ahead without asking: opening PRs, pushing a working branch, calendar invites, task-tracker updates, Gmail drafts, Slack drafts.
- A final step in the human's name needs their permission for that exact content: sending mail (send, reply, forward), sending or scheduling Slack, posting to a Slack Connect channel (people outside the company), buying or paying, publishing, deploying to production, pushing to main.
  When the task calls for it, just make the call. The hook puts the tool, the destination and the text in the human's Inbox and waits. If they allow it, the call runs. If you change anything, it asks again. So finish the text first, and write the call so the human can judge it by reading it (a reply or forward by id does not show who it goes to: say it in the text, or leave a draft instead).
- When the task asks only for a draft, or the human does not allow the call: leave it as a draft (a Gmail draft, a Slack draft, the exact text and where it goes) and submit (see 6). The task waits in In Review for the human. A denied call is final: do not retry it or work around it.
- A saved draft sent by its id (`draftId`, `send_draft`, scheduling an existing draft) is always denied, because the ask would not show what goes out. Send with the text in the call, or leave the draft for the human.
- Deleting something outside is also the human's decision: ask first with `sb ask EX-8 "…" --kind permission`.
- Slack drafts: save with `slack_send_message_draft` (same channel, and `thread_ts` for a thread reply), written as the human themselves, without the line `AIアシスタントによる代理の連絡です` (or the org's own `slack.prefix`). The human sends it under their own name, so the hook denies a draft that opens with that line: remove it and save again. Put the draft's text and where it goes in your submission.
- Only when your first prompt says this org lets you send Slack yourself: internal messages go without asking, and every message (drafts too) opens with the line the prompt gives (default `AIアシスタントによる代理の連絡です`). Slack Connect still needs permission. When someone objects to the AI (disagrees, is unhappy, or wants to hear from the human), the conversation is handed to the human and you are started again with the reply. Write a reply draft, ask the human with `AskUserQuestion`, and do not send into that conversation without the human's approval (the hook asks the human for each send there).

### Codex, Grok

Posting to Slack, sending mail, commenting on issues, `git push`, opening PRs, deploying: all of these need the human's approval of the exact content.

swarm-board sends nothing for you. Choose one:

- Leave it as a draft: put the exact text and where it goes in your submission (see 6), and the human sends it.
- Send it yourself with the human's permission: just make the call, and the hook stops it and asks the human. It runs only if they allow this exact content; if you change the content, it asks again. Where no hook covers the call, ask first with `sb ask EX-8 "…" --kind permission` (put the exact text and destination in the question) and send only on exit 0.

A denied call is final for that content. Read the reason and do not retry it.

## 6. Submit the output and stop

When the output is ready (or only the human's final step is left), hand it in as it will arrive:

```sh
printf '%s' "$REPLY_TEXT" | sb submit EX-8 --body - \
  --to "reply in #ops, 11/12 thread" \
  --premise "Legal review is owned by Sato since 11/18" \
  --note "drafted from the 11/12 thread; followed rule: reply in the thread, not by DM"
```

Show what you made, so the human can judge it by looking: attach screenshots, HTML reports and Markdown notes with `--artifact` (images, HTML, Markdown, text, PDF, JSON up to 20 MB, or an http(s) URL). The board shows them inside the task; HTML runs in a sandbox, so make it one self-contained page.

```sh
sb submit EX-8 --body - --artifact /tmp/after.png --artifact ./report.html --artifact https://github.com/org/repo/pull/12
```

If you made commits or files, claim them so swarm-board checks them. It refuses the submission, and nothing goes in, if any claim does not hold. Each claim that holds shows on the task as checked. Do not write "committed" or "saved to" in the body without a claim.

```sh
sb submit EX-8 --body - --repo ~/src/app --commit 3d9537a --file ~/src/app/docs/reports/x.md
```

Over MCP: `claims: [{"kind":"commit","repo":"/abs/repo","ref":"3d9537a"},{"kind":"file","path":"/abs/file"}]`.

Your output is kept on the task as a comment under your name and run, and the next agent on this task reads it.

Then stop working on the task. The task moves to In Review.

- If the human approves, the task becomes Done. Approving sends nothing: a draft you left is the human's to send. `--effect` is refused for now.
- If the human gives feedback, the task comes back to you in In Progress with the feedback in its history. Read it, fix, submit again.

## Do not

- Approve, reject, archive or move tasks (`sb tasks go|reject|archive|move` are for the human and are refused for agents).
- Touch the ledger file (`board.db`) or write to the board's local server. The hook refuses these, and the person's `sb` commands, without asking anyone; do not look for another way round.
- Edit the definition or the goal.
- Split the work into many small tasks. One task = one output for one person.
- File a task without checking `sb tasks list` first. If an open task already covers it, do not file; name that task in your submission instead.
