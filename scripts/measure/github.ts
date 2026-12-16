import { $ } from "bun";
import { existsSync } from "node:fs";

type Repo = { full_name: string; archived: boolean };

type PropertyValues = {
  repository_full_name: string;
  properties: { property_name: string; value: string | null }[];
};

async function github<T>(
  path: string,
  token: string | undefined,
): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; ; page++) {
    const response = await fetch(
      `https://api.github.com${path}?per_page=100&page=${page}`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
    );
    if (!response.ok)
      throw new Error(
        `GitHub ${path}: ${response.status} ${await response.text()}`,
      );
    const batch = (await response.json()) as T[];
    items.push(...batch);
    if (batch.length < 100) return items;
  }
}

export async function orgRepos(
  org: string,
  types: string[] | undefined,
  token: string | undefined,
): Promise<string[]> {
  const repos = (await github<Repo>(`/orgs/${org}/repos`, token)).filter(
    (repo) => !repo.archived,
  );
  if (!types) return repos.map((repo) => repo.full_name);
  const typeByRepo = new Map<string, string>();
  for (const entry of await github<PropertyValues>(
    `/orgs/${org}/properties/values`,
    token,
  )) {
    const type = entry.properties.find(
      (property) => property.property_name === "Type",
    )?.value;
    typeByRepo.set(entry.repository_full_name, type ?? "");
  }
  return repos
    .filter((repo) => types.includes(typeByRepo.get(repo.full_name) ?? ""))
    .map((repo) => repo.full_name);
}

// Passes the token in the environment, so it stays out of the process list
// and out of the clone's saved config.
export async function checkout(
  repo: string,
  dir: string,
  token: string | undefined,
): Promise<string> {
  if (!existsSync(dir)) {
    const auth = token
      ? {
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "http.https://github.com/.extraHeader",
          GIT_CONFIG_VALUE_0: `Authorization: Basic ${btoa(`x-access-token:${token}`)}`,
        }
      : {};
    await $`git clone --quiet --depth 1 https://github.com/${repo}.git ${dir}`.env(
      { ...process.env, ...auth },
    );
  }
  return dir;
}
