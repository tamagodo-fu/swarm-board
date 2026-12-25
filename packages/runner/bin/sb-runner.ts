#!/usr/bin/env node
// The resident runner (launchd keeps it alive). Every interval, for each org whose ledger is on this machine:
// return expired tasks, relay late answers and start claimable tasks. Then wake the Chief of Staff on changes: one over
// every org (its settings: orgs/all/, like an org's), or the org's own on a board of one org.
// Initiatives are imported (initiatives.import.command) at start and hourly. Then the decision loop: once a day the decision rules are distilled per project. In an org with
// decisionsProposal on, on Monday morning (Japan time) the week's candidates for gbrain decisions/ are filed as one Triage task.
//
//   sb-runner [--org EX]... [--once] [--decision-loop]
//                                        --org ALL is the Chief of Staff over every org; without --org: all of it
//   sb-runner [--org EX]... --rescore   judge every Triage task without a priority once, then exit
//   sb-runner [--org EX]... --reshape [--dry-run] [--limit N] [--only EX-1,EX-2]
//                                        shape every Triage / Backlog task once (size, Initiative, acceptance, priority,
//                                        pane model), then exit; --dry-run only prints what it would do
//   sb-runner [--org EX]... --judgment-eval [--days 28] [--model haiku] [--skill DIR] [--label current]
//                                        judge the last days' answer key again with the judgement skill, save the
//                                        scores under <state>/judgment/evals/<org>/, print them, then exit
//   sb-runner [--org EX]... --judgment-propose [--skill DIR]
//                                        one round of the weekly improvement without filing the task: score the skill,
//                                        have a rewrite made and scored, print both, then exit
//
// --once runs one round without the decision loop; add --decision-loop to run it in that round too.
// Beside the loop (not with --once): definition drafting / importance of Triage tasks, and the jobs
// orgs/<org>/tools.json turns on:
//   slackIntake { enabled, everyMs, model, userId, project, legacyStateFile }
//                                                             mentions, DMs and the person's own promises → Triage, every 15 minutes
//   intake      { person: { name, email, github, aliases }, project, model, githubRepo, legacyStateFile,
//                 sources: { gmail, github, appleNotes, drive, calendar, gemini } }  (docs/intake-sources.md)
//                                                             to-dos per source → Triage (Gmail / GitHub / Gemini notes hourly, the rest daily)
//   initiatives { import: { command }, updates: { enabled, model, hour } }
//                                                             command prints initiatives as JSON; Sundays 18:00 (Japan;
//                                                             updates.hour) each one's weekly update is drafted for you
//   autoClose   { enabled, hours, limit, model }              12:00 / 19:00 (Japan): close tasks found finished outside
//   shapingReview { enabled, evolution, model }               on new feedback: grade the judgement rules, and file
//                                                             the skills and prompts improvement from what the person said
//   ruleProposals { enabled, model }                          daily (on unless enabled: false): proposed decision rules
//                                                             from answered questions of the same kind
//   decisionsProposal { enabled, model }                      Mondays (Japan): decision candidates for gbrain decisions/
//   cruxReview { enabled, hour, project }                     Mondays (Japan): the weekly crux review task
//   runner      { maxConcurrent, agents, elsewhere, only, idleMinutes, afterNudgeMinutes, codexOnClaudeLimit, claudeOnCodexLimit, localTextModel, localReplyDrafts, localBrowserUrls }
//                                                             elsewhere: delegates and projects another machine runs; their tasks wait in Todo
//                                                             only: on that other machine (SWARM_BOARD_DB=ssh://<host>), the delegates and
//                                                             projects it runs; it runs nothing else, no intake, no Chief of Staff
//                                                             an idle pane is nudged after idleMinutes (20) and stopped
//                                                             afterNudgeMinutes (20) later; a pane on a usage limit is stopped at once
//   slack       { autoSend, prefix }                          false (default): agents leave Slack as a draft for the person;
//                                                             true: they send internal Slack themselves, opening with prefix
//   accounts    { github, slackBot, claude, … }               which account each sign-in is, by name (no secrets): agents run gh as
//                                                             `github`; the rest is what sb org export lists to sign in to again
//   projectRoots ["~/src"]                                    a task's project is <root>/<project> (default ~/src)
//   intake.person { name, email, github, aliases }            the one place your name is set (used by the intakes, reply judging, procedures)
//   systemProject "swarm-board"                               project of tasks about swarm-board itself (default: this repository's folder name)
//   sandbox { intakeTasks, allowedDomains }                   confine the Claude Code panes of tasks an intake filed
//                                                             (needs SWARM_BOARD_AGENT_PORT, also set for the server)
//   browser { profile, session, playwrightProfile }           a browser profile the person signed in to once: agent panes drive it with
//                                                             agent-browser (and playwright-cli, for recordings), not those of intake
//                                                             tasks (docs/browser.md)
//   projects { "<project>": { worktree } }                    each task in its own git worktree (default true for systemProject only)
//   internalDomains ["example.com"]                           your organisation's mail domains (default: the person's own)
//
// Env: SWARM_BOARD_DB / SWARM_BOARD_DATABASE_URL (ledger), SWARM_BOARD_ORGS_DIR (orgs/<org>/),
//      SWARM_BOARD_STATE_DIR (default ~/.local/state/swarm-board), SWARM_BOARD_RUNNER_INTERVAL_MS (default 15000).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ledgerOf, markResident, moveChatFiles, moveChiefOfStaffFiles, practiceKeys, tableOf, waitForWake } from "@swarm-board/cli";
import { ALL_ORGS, type Org } from "@swarm-board/core";
import { openStoreFromEnv } from "@swarm-board/guard";
import { claudeCliDistiller } from "@swarm-board/handoff";
import {
  claudeDecisionProposer,
  createBackground,
  createDecisionLoop,
  createDelivery,
  createInitiativeImport,
  createRunner,
  createTriage,
  claudeAsk,
  orgJudgmentDir,
  readOrgSkillFiles,
  skillFromFiles,
  templateDir,
  evaluateOrg,
  improveJudgment,
  chiefOfStaffOf,
  jobsFor,
  readSkillFiles,
  saveEval,
  scoreLine,
  skillHash,
  DEFAULT_AGENTS,
  type ChiefOfStaffResult,
  type OrgConfig,
} from "../src/index.ts";
import { createChatTab } from "../src/chief-of-staff-tab.ts";
import { run } from "../src/exec.ts";
import { createHerdr } from "../src/herdr.ts";
import { isLocalTextModel } from "../src/org-config.ts";
import { createOrgPractice } from "../src/org-practice.ts";
import { createOrgFiles, createRemoteFiles } from "../src/remote-files.ts";
import { orgVars } from "../src/runner.ts";
import { DEFAULT_PROJECT_ROOTS } from "../src/workdir.ts";

function orgConfig(orgsDir: string | undefined, key: string): OrgConfig {
  if (!orgsDir) return {};
  try {
    return JSON.parse(readFileSync(join(orgsDir, key.toLowerCase(), "tools.json"), "utf8")) as OrgConfig;
  } catch {
    return {};
  }
}

const log = (msg: string) => process.stderr.write(`${new Date().toISOString()} ${msg}\n`);

function tell(key: string, results: Array<ChiefOfStaffResult | null>) {
  for (const said of results) {
    if (said?.say) log(`[${key}] chief of staff: ${said.say}`);
    if (said?.acts.length) log(`[${key}] chief of staff acts: ${JSON.stringify(said.acts)}`);
    if (said?.unbacked.length) log(`[${key}] ALERT chief of staff said it did what nothing written backs: ${said.unbacked.join(", ")}`);
  }
}

async function main() {
  const { values } = parseArgs({
    options: { org: { type: "string", multiple: true }, once: { type: "boolean" }, "decision-loop": { type: "boolean" }, rescore: { type: "boolean" }, reshape: { type: "boolean" }, "dry-run": { type: "boolean" }, limit: { type: "string" }, only: { type: "string" }, "judgment-eval": { type: "boolean" }, "judgment-propose": { type: "boolean" }, days: { type: "string" }, model: { type: "string" }, skill: { type: "string" }, label: { type: "string" } },
  });
  const decisionLoopOn = !values.once || values["decision-loop"] === true;
  const env = process.env;
  const stateDir = env.SWARM_BOARD_STATE_DIR || join(homedir(), ".local/state/swarm-board");
  const orgsDir = env.SWARM_BOARD_ORGS_DIR;
  const interval = Number(env.SWARM_BOARD_RUNNER_INTERVAL_MS || 15_000);
  markResident(stateDir, "runner"); // `sb restore` refuses while this process is alive
  moveChatFiles(stateDir);
  moveChiefOfStaffFiles(stateDir, orgsDir);
  const store = await openStoreFromEnv(env);
  // The table names the orgs whose ledger cannot be reached now, too.
  const table = tableOf(env);
  const orgs = table ? Object.keys(table.orgs) : (await store.listOrgs()).map((o) => o.key);
  const keys = values.org?.length ? values.org.filter((k) => k !== ALL_ORGS) : orgs;

  if (values["judgment-eval"]) {
    const model = values.model ?? "haiku";
    for (const key of keys) {
      // --skill DIR evaluates that folder alone; else the org's rules (its own files over the template).
      const files = values.skill ? readSkillFiles(values.skill) : readOrgSkillFiles(templateDir(env), orgJudgmentDir(env, key));
      const { result } = await evaluateOrg({
        store,
        org: key,
        skill: skillFromFiles(files),
        skillHash: skillHash(files),
        ask: claudeAsk(env, join(stateDir, "judgment", "work"), model),
        model,
        label: values.label ?? "current",
        now: new Date(),
        days: values.days ? Number(values.days) : undefined,
        stateDir,
      });
      log(`[${key}] judgment eval (${result.label}, ${result.since}〜${result.until}, ${result.usage.calls} 件, $${result.usage.costUsd}): ${scoreLine(result.scores)} → ${saveEval(stateDir, key, result)}`);
    }
    await store.close();
    return;
  }

  if (values["judgment-propose"]) {
    for (const key of keys) {
      const r = await improveJudgment({ store, org: key, env, stateDir, skillDir: values.skill ?? templateDir(env), orgDir: values.skill ? null : orgJudgmentDir(env, key), now: () => new Date(), file: false });
      log(`[${key}] judgment now: ${scoreLine(r.current.scores)} (cost ${r.current.usage.costUsd} USD)`);
      if (r.proposal) log(`[${key}] judgment proposal: ${scoreLine(r.proposal.scores)} (cost ${r.proposal.usage.costUsd} USD)`);
      log(`[${key}] ${r.skipped ?? `filed ${r.filed}`}`);
    }
    await store.close();
    return;
  }

  if (values.rescore || values.reshape) {
    for (const key of keys) {
      const triage = createTriage({ store, org: key, env, stateDir, ...orgConfig(orgsDir, key).triage, projectRoots: orgConfig(orgsDir, key).projectRoots, onAlert: (m) => log(`[${key}] ALERT ${m}`) });
      if (values.rescore) log(`[${key}] rescore: ${JSON.stringify(await triage.rescore())}`);
      else {
        const judged = await triage.reshape({ dryRun: values["dry-run"], limit: values.limit ? Number(values.limit) : undefined, only: values.only?.split(",").map((x) => x.trim()).filter(Boolean) });
        log(`[${key}] reshape${values["dry-run"] ? " (dry run)" : ""}: ${JSON.stringify(judged)}`);
      }
    }
    await store.close();
    return;
  }

  /** The Chief of Staff over every org; null: a board of one org, whose own it is. */
  const everyOrg = await store.getOrg(ALL_ORGS);
  const taskIds = async (key: string): Promise<string[]> => {
    const org = await store.getOrg(key);
    if (!org) throw new Error(`org not found: ${key}`);
    return (await store.listTasks(org.id, { includeCanceled: true })).map((t) => t.id);
  };
  const loops = keys.map((key) => {
    const ledger = ledgerOf(env, key);
    const remote = ledger?.kind === "ssh" ? ledger : null;
    const cfg = orgConfig(orgsDir, key);
    const jobs = jobsFor(cfg);
    for (const p of jobs.problems) log(`[${key}] ALERT ${p}`);
    const configuredModel = cfg.runner?.localTextModel;
    const localTextModel = isLocalTextModel(configuredModel) ? configuredModel : undefined;
    if (localTextModel) log(`[${key}] local text enabled: ${localTextModel} via Pi SDK`);
    if (configuredModel !== undefined && localTextModel === undefined) {
      log(`[${key}] ALERT runner.localTextModel must be an unqualified local Ollama model name (optionally model:tag); local text tasks are disabled`);
    }
    // The runner of another machine than the ledger's: only the tasks it is named for. The org-wide work (intake,
    // the Chief of Staff, the judgement loops) is the main runner's, or it would run twice.
    const satellite = !!cfg.runner?.only?.length;
    // Beside the one over every org, here or on the machine whose board this org is on.
    const besideChief = !!everyOrg || cfg.chiefOfStaff?.elsewhere === true;
    const link = remote && { host: remote.host, stateDir, remoteStateDir: env.SWARM_BOARD_REMOTE_STATE_DIR, run: (bin: string, args: string[]) => run(bin, args, env, { timeoutMs: 120_000 }), onAlert: (m: string) => log(`[${key}] ALERT ${m}`) };
    // A table: this machine has other orgs' files too, and only this org's may go there.
    const files = !link ? null : table ? createOrgFiles({ ...link, key, runsHere: satellite, tasks: () => taskIds(key), others: async () => (await Promise.all(Object.keys(tableOf(env)?.orgs ?? table.orgs).filter((k) => k !== key).map(taskIds))).flat() }) : createRemoteFiles(link);
    if (remote && !satellite) {
      if (table) {
        log(`[${key}] the ledger is on ${remote.host}: its runner runs this org`);
        let busy = false;
        return async () => {
          if (busy) return;
          busy = true;
          void files!.sync().finally(() => (busy = false)); // the orgs on this machine do not wait for it
        };
      }
      log(`[${key}] ALERT the ledger is on ${remote.host}: its runner runs this org. Name what this machine starts in runner.only, or leave the org out`);
      return async () => undefined;
    }
    const runner = createRunner({
      slackUserId: cfg.slackIntake?.userId,
      slackAutoSend: cfg.slack?.autoSend === true,
      slackPrefix: cfg.slack?.prefix,
      githubAccount: cfg.accounts?.github,
      projectRoots: cfg.projectRoots,
      internalDomains: cfg.internalDomains,
      person: cfg.intake?.person,
      decisionsProposal: jobs.decisionsProposal !== null,
      systemProject: cfg.systemProject,
      projects: cfg.projects,
      sandbox: cfg.sandbox,
      browser: cfg.browser,
      store,
      org: key,
      env,
      stateDir,
      orgsDir,
      agentGuide: env.SWARM_BOARD_AGENT_GUIDE,
      maxConcurrent: cfg.runner?.maxConcurrent,
      agents: cfg.runner?.agents,
      elsewhere: cfg.runner?.elsewhere,
      only: satellite ? cfg.runner!.only : undefined,
      codexOnClaudeLimit: cfg.runner?.codexOnClaudeLimit === true,
      claudeOnCodexLimit: cfg.runner?.claudeOnCodexLimit === true,
      localTextModel,
      localReplyDrafts: cfg.runner?.localReplyDrafts,
      localBrowserUrls: cfg.runner?.localBrowserUrls,
      stalled: {
        idleMs: cfg.runner?.idleMinutes ? cfg.runner.idleMinutes * 60_000 : undefined,
        afterNudgeMs: cfg.runner?.afterNudgeMinutes ? cfg.runner.afterNudgeMinutes * 60_000 : undefined,
      },
      chiefOfStaffTab: !satellite && !besideChief,
      onAlert: (m) => log(`[${key}] ALERT ${m}`),
    });
    const tickRunner = async () => {
      const r = await runner.tick();
      if (r.started.length || r.localStarted.length || r.expired.length || r.resumed.length || r.relayed.length || r.closed.length || r.stalled.length || r.nudged.length || r.blocked.length) log(`[${key}] ${JSON.stringify(r)}`);
      if (values.once) await runner.settleLocal();
      return r;
    };
    if (satellite) {
      return async () => {
        await files?.sync();
        await tickRunner();
      };
    }
    const { chiefOfStaff } = createDelivery({ store, org: key, env, stateDir, ...chiefOfStaffOf(cfg), ...(besideChief ? { ownOnly: true, arrangeInbox: false } : {}), projectRoots: cfg.projectRoots, codexOnClaudeLimit: cfg.runner?.codexOnClaudeLimit === true });
    const decisions = createDecisionLoop({
      store,
      org: key,
      stateDir,
      env,
      distiller: claudeCliDistiller(),
      proposer: jobs.decisionsProposal ? claudeDecisionProposer({ env, model: jobs.decisionsProposal.model }) : undefined,
      onAlert: (m) => log(`[${key}] ALERT ${m}`),
    });
    const background = createBackground({
      store,
      org: key,
      env,
      stateDir,
      triage: cfg.triage,
      projectRoots: cfg.projectRoots,
      autoClose: jobs.autoClose,
      slackIntake: jobs.slackIntake,
      intakes: jobs.intakes,
      initiativeDrafts: jobs.initiativeDrafts,
      cruxReview: jobs.cruxReview,
      shapingReview: jobs.shapingReview,
      ruleProposals: jobs.ruleProposals,
      commentOrders: jobs.commentOrders,
      onAlert: (m) => log(`[${key}] ALERT ${m}`),
      log: (m) => log(`[${key}] ${m}`),
    });
    const command = cfg.initiatives?.import?.command;
    const initiativeImport = command && orgsDir
      ? createInitiativeImport({ store, org: key, env, command, cwd: join(orgsDir, key.toLowerCase()), onAlert: (m) => log(`[${key}] ALERT ${m}`), log: (m) => log(`[${key}] ${m}`) })
      : null;
    return async () => {
      await initiativeImport?.tick();
      const r = await tickRunner();
      if (!r.stopped) {
        if (!values.once) background.kick();
        tell(key, besideChief ? await chiefOfStaff.catchUp() : [await chiefOfStaff.onLedgerChange()]);
      }
      if (decisionLoopOn) await decisions.tick();
    };
  });

  /** The Chief of Staff over every org, with its chat tab. */
  function chiefOfStaffLoop(all: Org) {
    const cfg = orgConfig(orgsDir, ALL_ORGS);
    const each = <T>(of: (c: OrgConfig) => readonly T[]): T[] => [...new Set(orgs.flatMap((k) => of(orgConfig(orgsDir, k))))];
    // Left out of its own settings: the folders and the agents of all the orgs.
    const projectRoots = cfg.projectRoots ?? each((c) => c.projectRoots ?? DEFAULT_PROJECT_ROOTS);
    const agents = cfg.runner?.agents ?? each((c) => c.runner?.agents ?? DEFAULT_AGENTS);
    const codexOnClaudeLimit = cfg.runner?.codexOnClaudeLimit === true;
    const { chiefOfStaff } = createDelivery({ store, org: ALL_ORGS, env, stateDir, ...chiefOfStaffOf(cfg), projectRoots, codexOnClaudeLimit });
    const tab = agents.includes("claude-code")
      ? createChatTab({ store, herdr: createHerdr(env), stateDir, env, vars: (key) => orgVars(env, stateDir, key), projectRoots, codexOnClaudeLimit, now: () => new Date(), alert: (m) => log(`[${ALL_ORGS}] ALERT ${m}`) })
      : null;
    return async () => {
      if (env.ANTHROPIC_API_KEY) return; // each org's runner has said so
      await tab?.keep(all);
      tell(ALL_ORGS, [await chiefOfStaff.onLedgerChange()]);
    };
  }
  // It runs where its conversation is kept, not on a machine that only starts some of the tasks.
  if (everyOrg && ledgerOf(env, ALL_ORGS)?.kind !== "ssh") {
    if (!values.org?.length || values.org.includes(ALL_ORGS)) loops.push(chiefOfStaffLoop(everyOrg));
    else log(`[${ALL_ORGS}] not named in --org: this runner does not run the Chief of Staff over every org`);
  }

  if (!values.once) {
    const local = practiceKeys(env).filter((k) => !values.org?.length || values.org.includes(k));
    const practice = createOrgPractice({ store, stateDir, env, keys: local, project: orgs.map((k) => orgConfig(orgsDir, k).systemProject).find(Boolean), onAlert: (m) => log(`ALERT ${m}`) });
    let busy = false;
    loops.push(async () => {
      if (busy) return;
      busy = true;
      void practice.tick().finally(() => (busy = false));
    });
  }

  for (;;) {
    for (const loop of loops) await loop().catch((e: unknown) => log(`ERROR ${e instanceof Error ? e.message : String(e)}`));
    if (values.once) break;
    // A line to the Chief of Staff (the server, the Slack bot) cuts the wait short.
    await waitForWake(stateDir, interval);
  }
  await store.close();
}

main().catch((e: unknown) => {
  log(`FATAL ${e instanceof Error ? e.stack : String(e)}`);
  process.exit(1);
});
