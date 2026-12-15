#!/usr/bin/env bun
// Measures what a qlty-source change does to other repos: runs `qlty check`
// and `qlty fmt` on each repo with qlty-source at a head ref and compares it
// with what the repo runs before the change, then reports new findings and
// newly reformatted files per repo. Before the change means qlty-source at a
// base ref for repos that list it, and the repo's own config for repos that
// don't yet, so for those the result is what joining qlty-source would add.
//
//   GITHUB_TOKEN=... bun scripts/measure.ts --repos repos.txt [options]
//   GITHUB_TOKEN=... bun scripts/measure.ts --org my-org [--type Application,Library] [options]
//
// Options:
//   --repos FILE     One GitHub `owner/name` per line
//   --org ORG        Every unarchived repo in ORG
//   --type A,B       With --org, only repos whose `Type` custom property is one of these
//   --base REF       qlty-source ref to compare against (default: main)
//   --head REF       qlty-source ref with the change (default: HEAD)
//   --plugins A,B    Only run these plugins, such as the ones the change touches
//   --out DIR        Clones and results (default: qlty-source-measure in the temp dir)
//
// GITHUB_TOKEN is needed for private repos and for --org. Results go to
// DIR/results: summary.md, plus one JSON file per repo listing each finding.

import { $ } from "bun";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkout, orgRepos } from "./measure/github";
import { QLTY_SOURCE_URL, countBy, difference, measure } from "./measure/qlty";

const { values } = parseArgs({
  options: {
    repos: { type: "string" },
    org: { type: "string" },
    type: { type: "string" },
    base: { type: "string", default: "main" },
    head: { type: "string", default: "HEAD" },
    plugins: { type: "string" },
    out: { type: "string", default: join(tmpdir(), "qlty-source-measure") },
  },
});

if (!values.repos === !values.org) {
  console.error(
    "Pass either --repos FILE or --org ORG. See the top of scripts/measure.ts for options.",
  );
  process.exit(1);
}

const token = process.env.GITHUB_TOKEN;
const sourceRoot = resolve(import.meta.dir, "..");
const { base: baseRef, head: headRef, out } = values;
const workdir = resolve(out);
const onlyPlugins = values.plugins?.split(",").filter(Boolean);

const repos = values.org
  ? await orgRepos(values.org, values.type?.split(","), token)
  : (await Bun.file(values.repos ?? "").text())
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));

async function exportSource(ref: string): Promise<string> {
  const sha = (await $`git -C ${sourceRoot} rev-parse ${ref}`.text()).trim();
  const dir = join(workdir, "sources", sha);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    await $`git -C ${sourceRoot} archive ${sha} | tar -x -C ${dir}`;
  }
  return dir;
}

const resultsDir = join(workdir, "results");
mkdirSync(resultsDir, { recursive: true });
const rows: string[] = [];

for (const repo of repos) {
  console.error(`Measuring ${repo}`);
  const repoDir = await checkout(
    repo,
    join(workdir, "repos", repo.replace("/", "__")),
    token,
  );
  const configPath = join(repoDir, ".qlty", "qlty.toml");
  const original = existsSync(configPath)
    ? await Bun.file(configPath).text()
    : null;
  try {
    const listsQltySource = original?.includes(QLTY_SOURCE_URL) ?? false;
    const base = listsQltySource
      ? await measure(
          repoDir,
          original,
          baseRef,
          await exportSource(baseRef),
          onlyPlugins,
        )
      : await measure(repoDir, original, "today", null, onlyPlugins);
    const head = await measure(
      repoDir,
      original,
      headRef,
      await exportSource(headRef),
      onlyPlugins,
    );
    const added = difference(head.findings, base.findings);
    const removed = difference(base.findings, head.findings);
    const summary = {
      repo,
      listsQltySource,
      base: {
        ref: base.ref,
        plugins: base.plugins,
        findings: countBy(base.findings, (f) => f.tool),
        reformatted: base.reformatted.length,
        errors: base.errors,
      },
      head: {
        ref: head.ref,
        plugins: head.plugins,
        findings: countBy(head.findings, (f) => f.tool),
        reformatted: head.reformatted.length,
        errors: head.errors,
      },
      added: added.length,
      addedFiles: new Set(added.map((f) => f.path)).size,
      addedByRule: countBy(added, (f) => `${f.tool}:${f.rule}`),
      removed: removed.length,
      removedByRule: countBy(removed, (f) => `${f.tool}:${f.rule}`),
      reformattedOnlyInHead: head.reformatted.filter(
        (path) => !base.reformatted.includes(path),
      ),
    };
    await Bun.write(
      join(resultsDir, `${repo.replace("/", "__")}.json`),
      JSON.stringify({ summary, added, removed }, null, 2),
    );
    const errors = base.errors.length + head.errors.length > 0 ? "yes" : "";
    rows.push(
      `| ${repo} | ${summary.listsQltySource ? "yes" : ""} | ${base.findings.length} | ${head.findings.length} | ${added.length} | ${summary.addedFiles} | ${removed.length} | ${summary.reformattedOnlyInHead.length} | ${errors} |`,
    );
  } finally {
    if (original === null)
      rmSync(join(repoDir, ".qlty"), { recursive: true, force: true });
    else await Bun.write(configPath, original);
  }
}

const table = [
  `Before: qlty-source \`${baseRef}\` where listed, else the repo's own config. After: qlty-source \`${headRef}\`${onlyPlugins ? `. Plugins: ${onlyPlugins.join(", ")}` : ""}.`,
  "",
  "| Repo | Lists qlty-source | Findings before | Findings after | New | Files with new | Gone | Files newly reformatted | Errors |",
  "|---|---|---|---|---|---|---|---|---|",
  ...rows,
].join("\n");
await Bun.write(join(resultsDir, "summary.md"), `${table}\n`);
console.log(table);
