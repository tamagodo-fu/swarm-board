import { fileURLToPath } from "node:url";

export { handleHook, STILL_WAITING, type GuardContext, type HookInput, type HookOutput } from "./hook.ts";
export { isOutsideWrite } from "./outside-write.ts";
export { autonomyStop, type Stop } from "./autonomy.ts";
export {
  isHumanHandled,
  markHumanHandled,
  readSlackSends,
  slackSendText,
  DEFAULT_SLACK_PREFIX,
  type HumanHandled,
  type SlackSend,
} from "./slack.ts";
export { openStoreFromEnv } from "./env.ts";

/** Absolute path of the `sb-guard` executable (for hook settings). */
export const GUARD_BIN = fileURLToPath(new URL("../bin/sb-guard.ts", import.meta.url));
export { clearLateNote, leaveLateNote, listLateNotes, type LateNote } from "./late.ts";
