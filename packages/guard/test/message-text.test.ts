// A command name written in the text handed to `sb` (a question, a submission) runs nothing: it is not refused.
import { describe, expect, it } from "vitest";
import { selfApproval } from "../src/self-approval.ts";

const BOARD = { dbPath: "/state/board.db", dbUrl: null, port: 4517 };
const bash = (command: string) => selfApproval("Bash", { command }, BOARD);

describe("text that only names a command", () => {
  it.each([
    "sb ask EX-1 'sb tasks move EX-1 Backlog を実行してよいですか'",
    'sb ask EX-1 "sb tasks go EX-1 は本人の操作です" --option はい',
    "sb ask EX-1 'herdr pane send-keys は使いません'",
    "sb submit EX-1 --body 'ledger-serve と sb tasks done を直した' --to レビュー",
    "sb submit EX-1 --body - <<'EOF'\n残る操作: sb tasks go EX-1\nherdr agent prompt は使わない\nEOF",
    "printf '%s' \"sb tasks archive EX-1 の説明\" | sb submit EX-1 --body -",
    "cat <<'EOF' | sb submit EX-1 --body -\nsb tasks move EX-1 Done\nEOF",
    "sb submit EX-1 --body 本文 --send \"$(cat <<'MSG'\nsb tasks go EX-1\nMSG\n)\"",
    "sb tasks state EX-1 Backlog --reason '本人が sb tasks move と言った' --said 'On Hold にして'",
    "git commit -m 'fix: let sb tasks move run for the person only'",
    "git add -A && git commit -q -m \"$(cat <<'EOF'\nfeat: sb tasks done の扱い\nEOF\n)\"",
    "cat packages/cli/src/ledger-serve.ts",
    "rg -n foo packages/cli/src/ledger-serve.ts",
  ])("leaves %s alone", (command) => {
    expect(bash(command)).toBeNull();
  });

  it.each([
    "sb ask EX-1 'ok' && sb tasks go EX-1",
    'sb ask EX-1 "$(sb tasks go EX-1)"',
    'sb ask EX-1 "`sb tasks go EX-1`"',
    "sb submit EX-1 --body - <<EOF\n$(sb tasks go EX-1)\nEOF",
    "echo 'sb tasks go EX-1' | sh",
    "sb ask EX-1 'sb tasks go EX-1' | sh",
    "cat <<'EOF' | bash\nsb tasks go EX-1\nEOF",
    "cat <<'EOF' | sb submit EX-1 --body - ; sb tasks go EX-1\nx\nEOF",
    "cat <<'EOF' > x.sh\nsb tasks go EX-1\nEOF",
    "sh -c \"$(cat <<'EOF'\nsb tasks go EX-1\nEOF\n)\"",
    "bash -c 'sb tasks go EX-1'",
    "sb 'tasks' 'go' EX-1",
    "sb ask EX-1 'x'; sb ledger-serve",
    // Lines bash runs although a looser reading would take them for text.
    "sb ask EX-1 <<<x\nsb tasks go EX-1\nx",
    "sb ask EX-1 <<EOF\nEOF\r\nsb ask '\nEOF\nsb tasks go EX-1\necho '",
    "sb ask EX-1 <<EOF\nEOF \nsb ask '\nEOF\nsb tasks go EX-1\necho '",
    "sb ask EX-1 $'a\\'' ; sb tasks go EX-1 ; echo ''",
    "sb ask EX-1 <<END-X\nfoo\nEND-X\nsb tasks go EX-1\nEND",
    "sb ask EX-1 <<EOF\n\tEOF\nsb ask '\nEOF\nsb tasks go EX-1\necho '",
    "sb ask EX-1 x # <<'E'\nsb tasks go EX-1\nE",
    "sb ask EX-1 \"$(cat <<'M'\nx\nM\nsb tasks go EX-1\nM\n)\"",
    "sb ask EX-1 \"$(echo \" ) ; sb tasks go EX-1 ; echo '\")\"'",
  ])("still refuses %s", (command) => {
    expect(bash(command)).not.toBeNull();
  });

  it("still sees the ledger handed to sb as a file", () => {
    expect(bash("sb submit EX-1 --body x --artifact '/state/board.db'")).not.toBeNull();
  });
});
