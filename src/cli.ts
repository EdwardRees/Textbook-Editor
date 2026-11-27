import path from "node:path";
import { build, leakCheck, validate, type Edition, type Issue } from "./compiler/index.ts";

const USAGE = `textbook <command> [project-dir] [options]

Commands:
  build      validate, generate student + instructor editions, run mdbook, leak-check
  validate   check chapters, exercise references and solutions only
  check      leak-check an existing build/student

Options:
  --no-mdbook        generate sources only, skip \`mdbook build\`
  --mdbook <path>    path to the mdbook binary
  --no-clean         update build/<edition> in place instead of wiping it (keeps \`mdbook serve\` alive)
  --edition <name>   build only student or instructor (repeatable)
  --json             (validate) print {"issues":[...]} as JSON on stdout; exit code 1 if any error`;

function print(issues: Issue[]) {
  for (const i of issues) console.error(`${i.level.toUpperCase()}${i.file ? " " + i.file : ""}: ${i.message}`);
}

const args = process.argv.slice(2);
const cmd = args.shift();
const flags = { json: false, mdbook: true, clean: true, editions: [] as Edition[], mdbookPath: undefined as string | undefined };
const pos: string[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--json") flags.json = true;
  else if (args[i] === "--no-mdbook") flags.mdbook = false;
  else if (args[i] === "--no-clean") flags.clean = false;
  else if (args[i] === "--edition") flags.editions.push(args[++i] as Edition);
  else if (args[i] === "--mdbook") flags.mdbookPath = args[++i];
  else pos.push(args[i]);
}
const root = path.resolve(pos[0] ?? ".");

if (cmd === "validate" && flags.json) {
  // Machine-readable mode used by the desktop app: never throws, always prints one JSON document.
  let issues: Issue[];
  try {
    issues = validate(root);
  } catch (e) {
    issues = [{ level: "error", file: "book.yaml", message: (e as Error).message }];
  }
  console.log(JSON.stringify({ issues }));
  process.exit(issues.some((i) => i.level === "error") ? 1 : 0);
}

try {
  let issues: Issue[] = [];
  if (cmd === "validate") issues = validate(root);
  else if (cmd === "check") issues = leakCheck(root);
  else if (cmd === "build") {
    const r = build({ root, mdbook: flags.mdbook, mdbookPath: flags.mdbookPath, clean: flags.clean, editions: flags.editions.length ? flags.editions : undefined, log: (l) => console.log(l) });
    issues = r.issues;
    if (r.ok && r.dirs.student && flags.editions.length === 0) {
      const leaks = leakCheck(root);
      if (flags.mdbook) issues = issues.concat(leaks);
    }
  } else {
    console.log(USAGE);
    process.exit(cmd ? 1 : 0);
  }
  print(issues);
  const errors = issues.filter((i) => i.level === "error").length;
  console.log(errors ? `Failed with ${errors} error(s).` : "OK");
  process.exit(errors ? 1 : 0);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
