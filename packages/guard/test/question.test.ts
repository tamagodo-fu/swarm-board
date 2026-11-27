import { describe, expect, it } from "vitest";
import { nextOpenAsk, runGuard, workingBoard } from "./support.ts";

const QUESTIONS = [
  {
    question: "Who owns legal review?",
    header: "Owner",
    multiSelect: false,
    options: [
      { label: "Sato", description: "since 11/18" },
      { label: "Suzuki", description: "previous owner" },
    ],
  },
  {
    question: "Which channel?",
    header: "Channel",
    multiSelect: false,
    options: [{ label: "#legal" }, { label: "#ops" }],
  },
];

const ASK_USER_QUESTION = {
  session_id: "s-1",
  hook_event_name: "PreToolUse",
  tool_name: "AskUserQuestion",
  tool_use_id: "tu-1",
  tool_input: { questions: QUESTIONS },
};

describe("Claude Code AskUserQuestion (PreToolUse)", () => {
  it("raises each question verbatim and answers the tool with the human's picks", async () => {
    const board = await workingBoard();
    const hook = runGuard(board, ["claude"], ASK_USER_QUESTION);

    const first = await nextOpenAsk(board);
    expect(first.kind).toBe("question");
    expect(first.payload).toMatchObject(QUESTIONS[0]!);
    await board.store.act(board.taskId, "go", { option: 1 });

    const second = await nextOpenAsk(board, [first.id]);
    expect(second.payload).toMatchObject(QUESTIONS[1]!);
    await board.store.act(board.taskId, "go", { comment: "post in #legal-ops instead" });

    const out = await hook;
    expect(JSON.parse(out.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: {
          questions: QUESTIONS,
          answers: {
            "Who owns legal review?": "Suzuki",
            "Which channel?": "post in #legal-ops instead",
          },
        },
      },
    });
  });

  it("denies the tool when the human rejects the question", async () => {
    const board = await workingBoard();
    const hook = runGuard(board, ["claude"], { ...ASK_USER_QUESTION, tool_input: { questions: [QUESTIONS[0]] } });
    await nextOpenAsk(board);
    await board.store.act(board.taskId, "reject", { comment: "wrong premise: legal is not involved" });

    const out = await hook;
    expect(JSON.parse(out.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "wrong premise: legal is not involved",
      },
    });
  });
});
