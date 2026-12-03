// The Chief of Staff was first called the secretary. What was kept under that name moves to the new one once, at the
// start of the runner, the server and the Slack bot: the state folder, the org's own judgement rules, and the
// judgement ids in the saved evaluations. They may start at the same time, so a move another one made is no error.
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OLD = "secretary";
const NEW = "chief-of-staff";

/** Another process moved it first: nothing is left to do here. */
const attempt = (act: () => void) => {
  try {
    act();
  } catch (err) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
  }
};
const entries = (dir: string, kind: "dir" | "file") =>
  existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => (kind === "dir" ? e.isDirectory() : e.isFile())).map((e) => e.name) : [];

export function moveChiefOfStaffFiles(stateDir: string, orgsDir?: string): void {
  // Only while the new folder is not there yet: two folders are never mixed.
  const from = join(stateDir, OLD);
  const to = join(stateDir, NEW);
  if (existsSync(from) && !existsSync(to)) attempt(() => renameSync(from, to));

  const evals = join(stateDir, "judgment", "evals");
  for (const org of entries(evals, "dir")) {
    for (const name of entries(join(evals, org), "file").filter((n) => n.endsWith(".json"))) {
      const file = join(evals, org, name);
      const text = readFileSync(file, "utf8");
      const renamed = text.replace(/"secretary-(route|order)"/g, `"${NEW}-$1"`);
      if (renamed !== text) writeFileSync(file, renamed);
    }
  }

  for (const org of orgsDir ? entries(orgsDir, "dir") : []) {
    const dir = join(orgsDir!, org, "judgment");
    const old = join(dir, `${OLD}.md`);
    if (!existsSync(old) || existsSync(join(dir, `${NEW}.md`))) continue;
    const text = readFileSync(old, "utf8").replace(/^name: secretary$/m, `name: ${NEW}`).replaceAll(`sb ${OLD}`, `sb ${NEW}`);
    attempt(() => {
      writeFileSync(join(dir, `${NEW}.md`), text, { flag: "wx" });
      rmSync(old, { force: true });
    });
  }
}
