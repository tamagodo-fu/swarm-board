// @swarm-board/handoff — the person's decisions → decision rules (判断ルール, "handoffs" in code) → agents, who search them at judgement calls.
export { claudeCliDistiller, type CliRun, distillPrompt, parseProposals, runClaude } from "./claude.ts";
export {
  collectDecisions,
  collectOrgDecisions,
  type DecisionRecord,
  type Distiller,
  type DistillInput,
  distillProject,
  type HandoffProposal,
} from "./distill.ts";
export {
  type BrainPage,
  brainSink,
  exportHandoffs,
  type HandoffSink,
  handoffContext,
  markdownSink,
  renderHandoffsMarkdown,
  type SinkResult,
} from "./sinks.ts";
