# Template config files

Some configs can't come from this source through Qlty: type checkers and
clippy need a repo's own dependencies installed, so they run in the repo's CI
instead, and a config file below the repo root or tied to `package.json` can't
be exported. For these, this directory holds a template that each repo copies.

- [`tsconfig.strict.json`](tsconfig.strict.json) goes to the repo root, and
  each `tsconfig.json` extends it. CI runs `tsc --noEmit`.
- [`mypy.ini`](mypy.ini) goes to the repo root. CI runs `mypy`.
- [`clippy-lints.toml`](clippy-lints.toml) goes into the repo's root
  `Cargo.toml`. CI runs
  `cargo clippy --workspace --all-targets --locked -- -D warnings`.

## Rules for copies

- Keep a copy identical to its template. A repo can add stricter settings next
  to it, but not turn off or loosen a templated one. Review flags a change
  that does.
- A repo copies a template when its existing errors under the template are
  fixed, and switches to it in the same PR. Until then it keeps its current
  settings.
- A change to a template comes with one PR per repo that copies it.

## Not templated

- knip runs with its defaults, which report every issue type. Its config lists
  each repo's entry files and workspaces, so it stays the repo's own.
- No linter config needs a template yet: the eslint and stylelint configs that
  needed installed packages or sat below the repo root went with those
  linters.
