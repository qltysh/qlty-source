import { $ } from "bun";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export const QLTY_SOURCE_URL = "https://github.com/qltysh/qlty-source";

export type Finding = {
  tool: string;
  rule: string;
  path: string;
  line: number;
  message: string;
};

export type Variant = {
  ref: string;
  plugins: string[];
  findings: Finding[];
  reformatted: string[];
  errors: string[];
};

type Source = {
  name?: string;
  repository?: string;
  directory?: string;
  default?: boolean;
};

type ShownConfig = {
  plugin?: { name: string; drivers?: string[] }[];
  plugins?: {
    definitions?: Record<string, { drivers?: Record<string, unknown> }>;
  };
};

type Sarif = {
  runs?: {
    tool?: { driver?: { name?: string } };
    results?: {
      ruleId?: string;
      message?: { text?: string };
      locations?: {
        physicalLocation?: {
          artifactLocation?: { uri?: string };
          region?: { startLine?: number };
        };
      }[];
    }[];
  }[];
};

// Points the repo at a local copy of qlty-source, adding the source when the
// repo doesn't list it yet, as its joining PR would.
async function writeConfig(
  repoDir: string,
  original: string | null,
  sourceDir: string,
) {
  const config = (
    original ? Bun.TOML.parse(original) : { config_version: "0" }
  ) as { source?: Source[] };
  const sources = (config.source ?? []).filter(
    (source) =>
      source.name !== "qlty-source" && source.repository !== QLTY_SOURCE_URL,
  );
  if (!sources.some((source) => source.default)) {
    sources.unshift({ name: "default", default: true });
  }
  sources.push({ name: "qlty-source", directory: sourceDir });
  config.source = sources;
  mkdirSync(join(repoDir, ".qlty"), { recursive: true });
  await Bun.write(
    join(repoDir, ".qlty", "qlty.toml"),
    Bun.TOML.stringify(config),
  );
}

async function enabledPlugins(
  repoDir: string,
  onlyPlugins: string[] | undefined,
): Promise<{ all: string[]; formatters: string[] }> {
  const shown = await $`qlty config show --no-upgrade-check`
    .cwd(repoDir)
    .quiet()
    .text();
  const config = Bun.YAML.parse(shown) as ShownConfig;
  const all: string[] = [];
  const formatters: string[] = [];
  for (const plugin of config.plugin ?? []) {
    if (onlyPlugins && !onlyPlugins.includes(plugin.name)) continue;
    all.push(plugin.name);
    const drivers = config.plugins?.definitions?.[plugin.name]?.drivers ?? {};
    const enabled: string[] = plugin.drivers ?? ["ALL"];
    const formats = Object.entries(drivers).some(
      ([name, driver]) =>
        (enabled.includes("ALL") || enabled.includes(name)) &&
        JSON.stringify(driver).includes('"formatter"'),
    );
    if (formats) formatters.push(plugin.name);
  }
  return { all, formatters };
}

function parseSarif(sarif: Sarif): Finding[] {
  return (sarif.runs ?? []).flatMap((run) =>
    (run.results ?? []).map((result) => {
      const location = result.locations?.[0]?.physicalLocation;
      const [tool, ...rule] = String(result.ruleId ?? "").split(":");
      return {
        tool:
          !run.tool?.driver?.name || run.tool.driver.name === "qlty"
            ? tool
            : run.tool.driver.name,
        rule: rule.join(":") || tool,
        path: location?.artifactLocation?.uri ?? "",
        line: location?.region?.startLine ?? 0,
        message: result.message?.text ?? "",
      };
    }),
  );
}

// Measures the repo with the qlty-source copy in `sourceDir`, or with the
// config it has today when `sourceDir` is null.
export async function measure(
  repoDir: string,
  original: string | null,
  ref: string,
  sourceDir: string | null,
  onlyPlugins: string[] | undefined,
): Promise<Variant> {
  const variant: Variant = {
    ref,
    plugins: [],
    findings: [],
    reformatted: [],
    errors: [],
  };
  if (sourceDir) await writeConfig(repoDir, original, sourceDir);
  else if (original === null) return variant;
  else await Bun.write(join(repoDir, ".qlty", "qlty.toml"), original);

  const { all, formatters } = await enabledPlugins(repoDir, onlyPlugins);
  variant.plugins = all;
  if (all.length === 0) return variant;

  const flags = [
    "--all",
    "--no-progress",
    "--no-upgrade-check",
    "--filter",
    all.join(","),
  ];
  // Qlty's result cache keys a source's exported config file by its path, not
  // its contents, so a cached run would hide a change to that file.
  const check = await $`qlty check ${flags} --no-cache --no-fail --sarif`
    .cwd(repoDir)
    .quiet()
    .nothrow();
  variant.findings = parseSarif(JSON.parse(check.stdout.toString() || "{}"));
  if (check.exitCode !== 0 || /error/i.test(check.stderr.toString())) {
    variant.errors.push(
      `check exit ${check.exitCode}: ${check.stderr.toString().trim().slice(-2000)}`,
    );
  }

  if (formatters.length > 0) {
    const fmtFlags = [
      "--all",
      "--no-progress",
      "--no-upgrade-check",
      "--filter",
      formatters.join(","),
    ];
    const fmt = await $`qlty fmt ${fmtFlags}`.cwd(repoDir).quiet().nothrow();
    if (fmt.exitCode !== 0)
      variant.errors.push(
        `fmt exit ${fmt.exitCode}: ${fmt.stderr.toString().trim().slice(-2000)}`,
      );
    variant.reformatted = (
      await $`git diff --name-only -- . :!.qlty/qlty.toml`.cwd(repoDir).text()
    )
      .split("\n")
      .filter(Boolean);
    await $`git checkout -- .`.cwd(repoDir).quiet();
  }
  return variant;
}

function key(finding: Finding): string {
  return [
    finding.tool,
    finding.rule,
    finding.path,
    finding.line,
    finding.message,
  ].join("\u0000");
}

export function difference(from: Finding[], minus: Finding[]): Finding[] {
  const counts = new Map<string, number>();
  for (const finding of minus)
    counts.set(key(finding), (counts.get(key(finding)) ?? 0) + 1);
  return from.filter((finding) => {
    const left = counts.get(key(finding)) ?? 0;
    if (left === 0) return true;
    counts.set(key(finding), left - 1);
    return false;
  });
}

export function countBy(
  findings: Finding[],
  field: (finding: Finding) => string,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const finding of findings)
    counts[field(finding)] = (counts[field(finding)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
}
