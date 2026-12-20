// The line with the message text taken out: what `sb` (or `git commit`) is handed to keep, never to run. A command
// name written in a question or a submission is not that command. Anything the shell would run stays: `$( )` and
// backticks, text piped or redirected anywhere else, and every line this cannot read.

/** A word of a command: `literal` when the shell takes all of it from quotes as plain text. */
interface Word {
  start: number;
  end: number;
  value: string;
  literal: boolean;
}
interface Command {
  words: Word[];
  /** Heredoc bodies on its stdin that the shell does not expand, or that expand nothing. */
  bodies: Array<[number, number]>;
  redirects: boolean;
  /** Its output goes into the next command. */
  piped: boolean;
}

const RUNS = /\$\(|`/;
/** `"$(cat <<'MSG' … MSG)"`: text built from a quoted heredoc, the way the guide writes a long argument. */
const CAT_HEREDOC = /^"\$\(cat <<\s*'(\w+)'\n(?:(?!\1\n)[^\n]*\n)*\1\n[ \t]*\)"/;
/** A plain delimiter only: any other spelling (`END-X`, `\\EOF`) is not guessed at. */
const HEREDOC = /^<<(-?)[ \t]*(['"]?)(\w+)\2(?=$|[\s;&|<>()])/;

const empty = (): Command => ({ words: [], bodies: [], redirects: false, piped: false });

/** The line that ends a heredoc, as bash finds it: split on "\n" only, and equal to the delimiter. */
function delimiterLine(line: string, from: number, delimiter: string, tabs: boolean): { at: number; next: number } | null {
  let at = from;
  for (const text of line.slice(from).split("\n")) {
    if ((tabs ? text.replace(/^\t+/, "") : text) === delimiter) return { at, next: at + text.length + 1 };
    at += text.length + 1;
  }
  return null;
}

function parse(line: string): Command[] | null {
  const commands: Command[] = [];
  let current = empty();
  let word: Word | null = null;
  let pending: Array<{ command: Command; delimiter: string; quoted: boolean; tabs: boolean }> = [];
  let i = 0;
  const endWord = () => {
    if (word) current.words.push({ ...word, end: i });
    word = null;
  };
  const endCommand = (piped = false) => {
    endWord();
    current.piped = piped;
    commands.push(current);
    current = empty();
  };
  const add = (text: string, length: number, literal: boolean) => {
    word ??= { start: i, end: i, value: "", literal: true };
    word.value += text;
    word.literal &&= literal;
    i += length;
  };
  while (i < line.length) {
    const c = line[i]!;
    const rest = line.slice(i);
    const cat = c === '"' ? CAT_HEREDOC.exec(rest) : null;
    const heredoc = c === "<" ? HEREDOC.exec(rest) : null;
    if (cat) add("", cat[0].length, true);
    else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < line.length && line[j] !== c) j += c === '"' && line[j] === "\\" ? 2 : 1;
      if (j >= line.length) return null;
      const text = line.slice(i + 1, j);
      // A substitution inside double quotes can carry quotes of its own: where it ends cannot be told here.
      if (c === '"' && RUNS.test(text)) return null;
      add(text, j + 1 - i, true);
    } else if (rest.startsWith("\\\n")) i += 2;
    else if (c === "\\") add(line[i + 1] ?? "", 2, false);
    else if (c === "#" && !word) i += (rest.indexOf("\n") + 1 || rest.length + 1) - 1;
    else if (rest.startsWith("<<<")) {
      endWord();
      i += 3;
    } else if (rest.startsWith("$'")) return null; // its escapes may hide a quote
    else if (rest.startsWith("<<") && !heredoc) return null;
    else if (heredoc) {
      endWord();
      pending.push({ command: current, delimiter: heredoc[3]!, quoted: heredoc[2] !== "", tabs: heredoc[1] === "-" });
      i += heredoc[0].length;
    } else if (c === "\n") {
      const opened = pending.length > 0;
      i++;
      for (const doc of pending) {
        const end = delimiterLine(line, i, doc.delimiter, doc.tabs);
        if (!end) return null;
        const body = line.slice(i, end.at);
        if (doc.quoted || !RUNS.test(body)) doc.command.bodies.push([i, end.at]);
        i = end.next;
      }
      pending = [];
      if (opened || current.words.length || word) endCommand();
    } else if (/\s/.test(c)) {
      endWord();
      i++;
    } else if (c === ">" || c === "<") {
      endWord();
      const dup = /^>&\d/.exec(rest);
      if (!dup) current.redirects = true;
      i += dup ? dup[0].length : 1;
    } else if (rest.startsWith("||") || rest.startsWith("&&")) {
      endCommand();
      i += 2;
    } else if (c === "|") {
      endCommand(true);
      i++;
    } else if (";&()`".includes(c)) {
      endCommand();
      i++;
    } else add(c, 1, false);
  }
  if (pending.length) return null;
  endCommand();
  return commands;
}

const TEXT_SB = /^(ask|submit|comment|rules search|tasks (state|create|define|redefine|priority))$/;
const PRINTERS = new Set(["printf", "echo", "cat"]);

/** The words after the program, when the command only keeps the text it is given; null otherwise. */
function keeperArgs(command: Command): Word[] | null {
  const at = command.words.findIndex((w) => !/^\w+=/.test(w.value));
  if (at < 0) return null;
  const [program, first = "", second = ""] = command.words.slice(at).map((w) => w.value);
  if (program === "git" && first === "commit") return command.words.slice(at + 2);
  if (program !== "sb" && program !== "swarm-board") return null;
  if (TEXT_SB.test(`${first} ${second}`)) return command.words.slice(at + 3);
  return TEXT_SB.test(first) ? command.words.slice(at + 2) : null;
}

export function withoutMessages(line: string): string {
  const commands = parse(line);
  if (!commands) return line;
  const cut: Array<[number, number]> = [];
  let pipeline: Command[] = [];
  for (const command of commands) {
    pipeline.push(command);
    if (command.piped) continue;
    const args = keeperArgs(command);
    const feeders = pipeline.slice(0, -1);
    if (args && feeders.every((c) => PRINTERS.has(c.words[0]?.value ?? "") && !c.redirects)) {
      for (const c of pipeline) {
        const words = c === command ? args : c.words.slice(1);
        cut.push(...words.filter((w) => w.literal).map((w): [number, number] => [w.start, w.end]), ...c.bodies);
      }
    }
    pipeline = [];
  }
  return cut.sort((a, b) => b[0] - a[0]).reduce((out, [from, to]) => `${out.slice(0, from)}''${out.slice(to)}`, line);
}
