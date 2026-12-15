--------------------------- MODULE PermissionGrants ---------------------------
(***************************************************************************)
(* A held outside write (a send, a push, a publish) in swarm-board: the    *)
(* guard holds an agent's call until the person allows that exact content, *)
(* while the person answers, moves the task and presses z on the board.   *)
(*                                                                         *)
(* One step here is one ledger transaction in the code:                    *)
(*   GuardCheckGrant  store.usePermission   core/src/store/effects.ts      *)
(*                    (first try: hook.ts outsideWrite / permissionRequest)*)
(*   GuardOpenAsk     store.openAsk         core/src/store/agent.ts        *)
(*   GuardPoll        store.getAsk (guard/src/wait.ts), then allowedOnBoard*)
(*                    and store.usePermission (guard/src/hook.ts)          *)
(*                    -- the read and the use are two transactions; the    *)
(*                    use re-checks the grant, so nothing changes between  *)
(*                    them that the use does not see                       *)
(*   GuardGiveUp      waitForAnswer timeout (STILL_WAITING)                *)
(*   PersonAllow      act go   -> answerAsk core/src/store/human.ts        *)
(*   PersonDeny       act reject -> answerAsk                              *)
(*   PersonMoveDone   move Done   -> moveFreely + closeOut  free-move.ts,  *)
(*                                   transition.ts                         *)
(*   PersonStop       move Todo   -> moveFreely + takeBack  free-move.ts   *)
(*   PersonUndo       undo + checkStillReversible core/src/store/undo.ts   *)
(*   RunnerClaims     claimTask (Todo -> In Progress, version bump)        *)
(*   PaneCloses       store.closeAskFromPane core/src/store/agent.ts       *)
(*                    (whatever can run the hook can call it: no proof)   *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  Contents,   \* the tool inputs the agent may try (a changed body or destination is another content)
  MaxCalls,   \* how many held calls the guard decides in one behaviour
  MaxVer,     \* bound on tasks.version: how many moves, claims and undos of the task one behaviour makes
  Broken      \* "none" = the code. Each other value removes one check, to show the rules can fail:
              \*   "any-content"       usePermission's grant check ignores the content hash
              \*   "no-use-check"      the guard runs on an allowed ask without usePermission's grant check
              \*   "undo-ignores-use"  checkStillReversible does not look at permission_used

VARIABLES
  task,        \* tasks.state_name
  ver,         \* tasks.version: bumped by state changes and claims, not by answering an ask
  asks,        \* the task's permission asks, oldest first: [c, status, via]
  grants,      \* the task's permission grants: [c, st], st = "live" | "revoked" | "deleted" (undo removed it)
  uses,        \* permission_used events per grant (events are never undone)
  undo,        \* the top of the undo stack (depth 1), or NoUndo
  gpc,         \* the guard: "idle" | "opening" | "waiting"
  gc,          \* the content of the call the guard holds
  gask,        \* the ask it waits on
  calls,       \* held calls decided so far
  ran,         \* the calls the guard let run: [c, ask (0 = by a grant), live (a live grant for c at that moment)]
  allowedEver  \* contents the person allowed on the board, ever

vars == <<task, ver, asks, grants, uses, undo, gpc, gc, gask, calls, ran, allowedEver>>

NoUndo == [kind |-> "none"]
States == {"In Progress", "Todo", "Done"}
Statuses == {"open", "allowed", "denied", "canceled"}

Covers(j, c) == grants[j].st = "live" /\ (grants[j].c = c \/ Broken = "any-content")
LiveGrant(c) == \E j \in DOMAIN grants : Covers(j, c)
\* usePermission takes the newest live grant for the content (checkGrant orders by created_at DESC)
UsedGrant(c) == CHOOSE j \in DOMAIN grants : Covers(j, c) /\ \A k \in DOMAIN grants : Covers(k, c) => k <= j
UseOf(c) == [uses EXCEPT ![UsedGrant(c)] = @ + 1]
OpenAsks == {i \in DOMAIN asks : asks[i].status = "open"}

\* The rows an undoable action changed, as they were before it (humanAction's tracker: before / created),
\* and how often each was used so far (undo refuses once a grant it would touch was used after the action).
Snapshot(kind, touchedAsks, touchedGrants, created, verAfter) ==
  [kind |-> kind,
   askB |-> [i \in touchedAsks |-> asks[i]],
   grantB |-> [j \in touchedGrants |-> grants[j]],
   created |-> created,
   usesB |-> [j \in touchedGrants \cup created |-> IF j \in DOMAIN uses THEN uses[j] ELSE 0],
   taskB |-> task,
   restoresTask |-> kind \in {"done", "stop"},
   verAfter |-> verAfter]

Init ==
  /\ task = "In Progress"          \* claimed by the agent (workingBoard in the guard's tests)
  /\ ver = 0
  /\ asks = <<>>
  /\ grants = <<>>
  /\ uses = <<>>
  /\ undo = NoUndo
  /\ gpc = "idle"
  /\ gc = CHOOSE c \in Contents : TRUE
  /\ gask = 0
  /\ calls = 0
  /\ ran = <<>>
  /\ allowedEver = {}

---------------------------------------------------------------------------
\* The guard (one agent session: one tool call at a time)

\* usePermission on the first try: a live grant for exactly this content lets it run without asking, recorded.
GuardCheckGrant(c) ==
  /\ gpc = "idle" /\ calls < MaxCalls
  /\ IF LiveGrant(c)
       THEN /\ ran' = Append(ran, [c |-> c, ask |-> 0, live |-> TRUE])
            /\ uses' = UseOf(c)
            /\ calls' = calls + 1
            /\ UNCHANGED <<gpc, gc>>
       ELSE /\ gpc' = "opening" /\ gc' = c
            /\ UNCHANGED <<ran, uses, calls>>
  /\ UNCHANGED <<task, ver, asks, grants, undo, gask, allowedEver>>

\* openAsk: only on an In Progress task; otherwise it throws and sb-guard fails closed (exit 2).
GuardOpenAsk ==
  /\ gpc = "opening"
  /\ IF task = "In Progress"
       THEN /\ asks' = Append(asks, [c |-> gc, status |-> "open", via |-> "none"])
            /\ gask' = Len(asks) + 1
            /\ gpc' = "waiting"
            /\ UNCHANGED calls
       ELSE /\ gpc' = "idle" /\ calls' = calls + 1
            /\ UNCHANGED <<asks, gask>>
  /\ UNCHANGED <<task, ver, grants, uses, undo, gc, ran, allowedEver>>

\* getAsk sees the ask answered. An allowed one runs only if usePermission still finds a live grant (else TAKEN_BACK).
GuardPoll ==
  /\ gpc = "waiting"
  /\ asks[gask].status # "open"
  /\ LET a == asks[gask]
         onBoard == a.status = "allowed" /\ a.via # "pane"
         live == LiveGrant(gc)
         runs == onBoard /\ (live \/ Broken = "no-use-check")
     IN /\ ran' = IF runs THEN Append(ran, [c |-> gc, ask |-> gask, live |-> live]) ELSE ran
        /\ uses' = IF runs /\ live THEN UseOf(gc) ELSE uses
  /\ gpc' = "idle" /\ calls' = calls + 1
  /\ UNCHANGED <<task, ver, asks, grants, undo, gc, gask, allowedEver>>

\* The wait times out: the call is denied (STILL_WAITING); the ask stays open for a late answer.
GuardGiveUp ==
  /\ gpc = "waiting" /\ asks[gask].status = "open"
  /\ gpc' = "idle" /\ calls' = calls + 1
  /\ UNCHANGED <<task, ver, asks, grants, uses, undo, gc, gask, ran, allowedEver>>

---------------------------------------------------------------------------
\* The person, on the screen, in Slack or with sb (each one humanAction transaction)

\* go on an open ask: allowed, and a grant for the ask's content. The task row is not touched (no version bump).
PersonAllow(i) ==
  /\ task = "In Progress" /\ i \in OpenAsks
  /\ asks' = [asks EXCEPT ![i] = [@ EXCEPT !.status = "allowed", !.via = "none"]]
  /\ grants' = Append(grants, [c |-> asks[i].c, st |-> "live"])
  /\ uses' = Append(uses, 0)
  /\ undo' = Snapshot("allow", {i}, {}, {Len(grants) + 1}, ver)
  /\ allowedEver' = allowedEver \cup {asks[i].c}
  /\ UNCHANGED <<task, ver, gpc, gc, gask, calls, ran>>

PersonDeny(i) ==
  /\ task = "In Progress" /\ i \in OpenAsks
  /\ asks' = [asks EXCEPT ![i] = [@ EXCEPT !.status = "denied", !.via = "none"]]
  /\ undo' = Snapshot("deny", {i}, {}, {}, ver)
  /\ UNCHANGED <<task, ver, grants, uses, gpc, gc, gask, calls, ran, allowedEver>>

\* Done from anywhere: takeBack cancels the open asks; closeOut revokes every grant.
PersonMoveDone ==
  /\ task # "Done"
  /\ LET live == {j \in DOMAIN grants : grants[j].st = "live"} IN
       /\ asks' = [i \in DOMAIN asks |-> IF asks[i].status = "open" THEN [asks[i] EXCEPT !.status = "canceled"] ELSE asks[i]]
       /\ grants' = [j \in DOMAIN grants |-> IF j \in live THEN [grants[j] EXCEPT !.st = "revoked"] ELSE grants[j]]
       /\ undo' = Snapshot("done", OpenAsks, live, {}, ver + 1)
  /\ task' = "Done" /\ ver' = ver + 1
  /\ UNCHANGED <<uses, gpc, gc, gask, calls, ran, allowedEver>>

\* 止める / a move to Todo: takeBack cancels the open asks; only output grants are revoked (none here).
PersonStop ==
  /\ task = "In Progress"
  /\ asks' = [i \in DOMAIN asks |-> IF asks[i].status = "open" THEN [asks[i] EXCEPT !.status = "canceled"] ELSE asks[i]]
  /\ undo' = Snapshot("stop", OpenAsks, {}, {}, ver + 1)
  /\ task' = "Todo" /\ ver' = ver + 1
  /\ UNCHANGED <<grants, uses, gpc, gc, gask, calls, ran, allowedEver>>

\* undo: allowed while the task's version is what the action left, and no grant it would touch was used since.
PersonUndo ==
  /\ undo # NoUndo
  /\ ver = undo.verAfter
  /\ Broken = "undo-ignores-use" \/ \A j \in DOMAIN undo.usesB : uses[j] = undo.usesB[j]
  /\ asks' = [i \in DOMAIN asks |-> IF i \in DOMAIN undo.askB THEN undo.askB[i] ELSE asks[i]]
  /\ grants' = [j \in DOMAIN grants |->
                  IF j \in undo.created THEN [grants[j] EXCEPT !.st = "deleted"]
                  ELSE IF j \in DOMAIN undo.grantB THEN undo.grantB[j] ELSE grants[j]]
  /\ task' = IF undo.restoresTask THEN undo.taskB ELSE task
  /\ ver' = IF undo.restoresTask THEN ver + 1 ELSE ver
  /\ undo' = NoUndo
  /\ UNCHANGED <<uses, gpc, gc, gask, calls, ran, allowedEver>>

\* The runner starts the agent again on a Todo task.
RunnerClaims ==
  /\ task = "Todo"
  /\ task' = "In Progress" /\ ver' = ver + 1
  /\ UNCHANGED <<asks, grants, uses, undo, gpc, gc, gask, calls, ran, allowedEver>>

\* closeAskFromPane on an open ask: the dialog's own answer, or anything that can run the hook.
PaneCloses(i, outcome) ==
  /\ i \in OpenAsks
  /\ asks' = [asks EXCEPT ![i] = [@ EXCEPT !.status = outcome, !.via = "pane"]]
  /\ UNCHANGED <<task, ver, grants, uses, undo, gpc, gc, gask, calls, ran, allowedEver>>

\* Every held call decided: nothing left to happen on the guard's side.
Finished == calls = MaxCalls /\ gpc = "idle" /\ UNCHANGED vars

\* Named so that TLC's traces (and /statechart) show the step, not "Next".
GuardCalls == \E c \in Contents : GuardCheckGrant(c)
PersonAllows == \E i \in DOMAIN asks : PersonAllow(i)
PersonDenies == \E i \in DOMAIN asks : PersonDeny(i)
PaneClosesAsk == \E i \in DOMAIN asks, o \in {"allowed", "denied", "canceled"} : PaneCloses(i, o)

Next ==
  \/ GuardCalls
  \/ GuardOpenAsk
  \/ GuardPoll
  \/ GuardGiveUp
  \/ PersonAllows
  \/ PersonDenies
  \/ PersonMoveDone
  \/ PersonStop
  \/ PersonUndo
  \/ RunnerClaims
  \/ PaneClosesAsk
  \/ Finished

Spec == Init /\ [][Next]_vars

\* The bound (a CONSTRAINT in the configs): stop, claim and undo, or allow and undo, could otherwise repeat for ever.
Bound == ver <= MaxVer /\ Len(grants) <= MaxCalls + 1

---------------------------------------------------------------------------
\* Rules

TypeOK ==
  /\ task \in States
  /\ \A i \in DOMAIN asks : asks[i].c \in Contents /\ asks[i].status \in Statuses
  /\ \A j \in DOMAIN grants : grants[j].st \in {"live", "revoked", "deleted"}
  /\ Len(uses) = Len(grants)
  /\ gpc \in {"idle", "opening", "waiting"}
  /\ calls <= MaxCalls

\* The guard lets a held call run only for content the person allowed on the board:
\* never for other content, and never because an ask was closed "from the pane" (that close makes no grant,
\* and usePermission needs one; allowedOnBoard's pane check is a second guard, held by replay.ts).
OnlyAllowedContent == \A k \in DOMAIN ran : ran[k].c \in allowedEver

\* When the guard lets a call run, the person's permission for it still stands
\* (README: Done and Canceled close the outside sends not yet made).
NotAfterTakeBack == \A k \in DOMAIN ran : ran[k].live

\* Once the guard let a call run on an ask's allow, the ledger never shows that ask unanswered again
\* (z must not look like it took back a send that already ran).
RanStaysAllowed == \A k \in DOMAIN ran : ran[k].ask > 0 => asks[ran[k].ask].status = "allowed"
=============================================================================
