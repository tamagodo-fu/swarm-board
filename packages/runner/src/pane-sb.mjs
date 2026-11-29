// `sb` inside a confined pane. It cannot read the install or the ledger, so this one file (no imports beyond
// Node) is copied into the pane's own folder and talks to the server's agent port with the run's token.
import http from "node:http";
import { parseArgs } from "node:util";

const USAGE = `this pane is confined; sb has only:
  sb tasks get <EX-8> [--json]
  sb claim <EX-8>
  sb heartbeat <EX-8>
  sb comment <EX-8> --body TEXT|-
  sb ask <EX-8> "question" [--option LABEL]… [--kind question|permission] [--timeout SEC]
  sb submit <EX-8> --body TEXT|- [--to WHERE] [--premise P]… [--note N] [--artifact URL]…
`;

const env = process.env;
const NO = ["denied", "rejected", "canceled"];

class Refused extends Error {}

/** The sandbox lets a command out only through its HTTP proxy (HTTP_PROXY, with its own credentials). */
function post(path, body) {
  const url = new URL(`/agent/${path}`, env.SWARM_BOARD_AGENT_URL);
  const proxy = env.HTTP_PROXY ? new URL(env.HTTP_PROXY) : null;
  const headers = { host: url.host, authorization: `Bearer ${env.SWARM_BOARD_AGENT_TOKEN}`, "content-type": "application/json" };
  if (proxy?.username) {
    headers["proxy-authorization"] = `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}`;
  }
  const target = proxy ? { host: proxy.hostname, port: proxy.port, path: url.href } : { host: url.hostname, port: url.port, path: url.pathname };
  return new Promise((resolve, reject) => {
    http
      .request({ ...target, method: "POST", headers }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (text += d));
        res.on("end", () => {
          let value = null;
          try {
            value = JSON.parse(text);
          } catch {
            return reject(new Refused(`the board did not answer (${res.statusCode}): ${text.slice(0, 200)}`));
          }
          if (res.statusCode === 200) resolve(value);
          else reject(new Refused(`${value?.error}: ${value?.message}`));
        });
      })
      .on("error", (e) => reject(new Refused(`could not reach the board: ${e.message}`)))
      .end(JSON.stringify(body));
  });
}

async function stdin() {
  let s = "";
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

const detail = (t) =>
  [
    `${t.identifier}  ${t.title}`,
    `state: ${t.state.name}  priority: ${t.priority}  project: ${t.project ?? "-"}`,
    ...(t.description ? ["", t.description] : []),
    ...(t.definition ? ["", `outcome: ${t.definition.outcome}`, `form: ${t.definition.deliverableForm}`, ...t.definition.acceptance.map((c) => `- ${c}`)] : []),
    ...(t.output ? ["", "output:", t.output.body] : []),
  ].join("\n");

async function main(argv) {
  const words = argv[0] === "tasks" ? 2 : 1;
  const command = argv.slice(0, words).join(" ");
  const many = { type: "string", multiple: true };
  const one = { type: "string" };
  const options = {
    "tasks get": { json: { type: "boolean" }, history: { type: "boolean" } },
    claim: {},
    heartbeat: {},
    comment: { body: one },
    ask: { option: many, kind: one, timeout: one },
    submit: { body: one, to: one, premise: many, note: one, artifact: many },
  }[command];
  if (!options) throw new Refused(USAGE);
  const { values, positionals } = parseArgs({ args: argv.slice(words), allowPositionals: true, options });
  const [task, question] = positionals;
  if (!task) throw new Refused(`missing the task\n${USAGE}`);
  const body = values.body === "-" ? await stdin() : values.body;
  const out = (s) => process.stdout.write(`${s}\n`);

  if (command === "tasks get") {
    const t = await post("task", { task });
    return out(values.json ? JSON.stringify(t, null, 2) : detail(t));
  }
  if (command === "claim" || command === "heartbeat") return out(`lease until ${(await post(command, { task })).expiresAt}`);
  if (command === "comment") {
    await post("comment", { task, body });
    return out("commented");
  }
  if (command === "submit") {
    const t = await post("submit", { task, body, to: values.to, premises: values.premise, note: values.note, artifacts: values.artifact });
    return out(`${t.identifier}\t${t.state.name}`);
  }
  const opened = await post("ask", { task, question, options: values.option, kind: values.kind });
  const deadline = values.timeout === undefined ? Infinity : Date.now() + Number(values.timeout) * 1000;
  const every = Number(env.SWARM_BOARD_ASK_POLL_MS || 2000);
  for (;;) {
    const ask = await post("answer", { task, ask: opened.id });
    if (ask.status !== "open") {
      const { text, comment } = ask.answer ?? {};
      out([text ?? ask.status, comment && comment !== text ? comment : null].filter(Boolean).join("\n"));
      process.exitCode = NO.includes(ask.status) ? 2 : 0;
      return;
    }
    if (Date.now() >= deadline) {
      process.stderr.write(`timeout: no answer yet (ask ${ask.id} stays open)\n`);
      process.exitCode = 124;
      return;
    }
    await new Promise((r) => setTimeout(r, every));
  }
}

main(process.argv.slice(2)).catch((e) => {
  process.stderr.write(`error: ${e.message}\n`);
  process.exitCode = 1;
});
