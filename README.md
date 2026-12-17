# Qlty Git Source

This repository serves as a public Qlty git source that provides an example of a standardized static analysis
configuration that can be shared across multiple repositories.

## Using this Git Source

Add the following configuration to your `qlty.toml` file:

```toml
[[source]]
name = "qlty-source"
repository = "https://github.com/qltysh/qlty-source"
tag = "v0.0.1" # or use latest tag
```

Alternatively, you can use a branch instead of a tag:

```toml
 [[source]]
  name = "qlty-source"
  repository = "https://github.com/qltysh/qlty-source"
  branch = "main"
```

Using one vs the other will depend on whether you want repositories to "opt-in" to changes in the standardized config (by bumping the tag), or receive them automatically (by specifying a branch).

## Shared config files

The linter config files in [`configs/`](configs) apply to every repo that lists
this source. A repo's own copy at its root replaces the shared file, and the
shared file replaces a copy under `.qlty/configs/`.

## Template config files

tsc, mypy and clippy need a repo's dependencies installed, so they run in each
repo's CI rather than through Qlty. Their strict settings live in
[`templates/`](templates/README.md), and each repo keeps a copy.

## Measuring a change before it merges

Every repo that lists this source gets a change on its next analysis, so measure
what a change does before merging it. `scripts/measure.ts` runs `qlty check` and
`qlty fmt` on each repo with this source before and after the change, and
reports new findings and newly reformatted files per repo. It needs
[Bun](https://bun.sh) and the Qlty CLI on your `PATH`.

```sh
# Repos listed in a file, one owner/name per line
GITHUB_TOKEN=... bun scripts/measure.ts --repos repos.txt \
  --head my-branch --plugins eslint,biome

# Every repo in an org whose Type custom property matches
GITHUB_TOKEN=... bun scripts/measure.ts --org my-org \
  --type Application,Library --head my-branch
```

For a repo that already lists this source, "before" is this source at `--base`
(default `main`). For a repo that doesn't, "before" is the repo's own config, so
the result is what joining this source would add. `--plugins` limits the run to
the plugins the change touches. Results go to a temporary directory outside this
repo, or to `--out`: a `summary.md` table and one JSON file per repo listing
each finding.
