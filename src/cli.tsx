#!/usr/bin/env bun
import { version } from "../package.json";

import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";

import { ThemeProvider } from "@/providers/theme-provider";

import { App } from "./app.tsx";
import { CONFIG_PATH, loadConfig, readCache, saveConfig, writeCache } from "./config.ts";
import {
  fetchSnapshot,
  filterRepos,
  isSnapshot,
  needsRelease,
  releaseStatus,
  sortRepos,
  type FilterMode,
  type SortMode,
} from "./github.ts";
import { resolveLocal, scanRoots } from "./local.ts";

const CACHE_TTL_MS = 10 * 60 * 1000;
const FILTERS = ["all", "attention", "vuln", "release"] as const satisfies readonly FilterMode[];
const SORTS = ["activity", "popular"] as const satisfies readonly SortMode[];

const HELP = `maintainer — GitHub maintenance dashboard

  maintainer                 interactive TUI
  maintainer --json          print the sorted listing and exit
  maintainer --config        print the resolved config path and values
  maintainer --version       print the version and exit

Options
  --sort=${SORTS.join("|")}            default: ${SORTS[0]}
  --filter=${FILTERS.join("|")}  default: ${FILTERS[0]}
  --archived                         include archived repos, hidden by default
  --refresh                          ignore the cache
`;

function flagValues(name: string): string[] {
  const prefix = `--${name}`;
  return process.argv
    .slice(2)
    .filter((arg) => arg === prefix || arg.startsWith(`${prefix}=`))
    .map((arg) => arg.slice(prefix.length + 1));
}

function hasFlag(name: string): boolean {
  return flagValues(name).length > 0;
}

function choiceFlag<T extends string>(name: string, choices: readonly [T, ...T[]]): T {
  let selected: T | undefined;
  for (const value of flagValues(name)) {
    const choice = choices.find((allowed) => allowed === value);
    if (choice === undefined) {
      process.stderr.write(
        `maintainer: --${name} requires one of ${choices.join(", ")}.\n  maintainer --json --${name}=${choices[0]}\n`,
      );
      process.exit(1);
    }
    selected ??= choice;
  }
  return selected ?? choices[0];
}

function writeStdout(output: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(output, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

if (hasFlag("help") || hasFlag("h")) {
  process.stdout.write(HELP);
  process.exit(0);
}

// Read from package.json rather than restated here, so the number cannot drift from the one the
// release is cut against. Bun bundles the import into the compiled binary.
if (hasFlag("version")) {
  process.stdout.write(`maintainer ${version}\n`);
  process.exit(0);
}

const filter = choiceFlag("filter", FILTERS);
const sort = choiceFlag("sort", SORTS);
const config = loadConfig();

if (hasFlag("config")) {
  saveConfig(config);
  process.stdout.write(`${CONFIG_PATH}\n${JSON.stringify(config, null, 2)}\n`);
  process.exit(0);
}

const cachedValue = hasFlag("refresh") ? null : readCache<unknown>(CACHE_TTL_MS);
const cached = isSnapshot(cachedValue) ? cachedValue : null;

if (hasFlag("json")) {
  // A stack trace is the wrong answer to "gh is not installed" or "you are not logged in".
  const snapshot =
    cached ??
    (await fetchSnapshot().catch((error: Error) => {
      process.stderr.write(`maintainer: ${error.message}\n`);
      process.exit(1);
    }));
  if (!cached) writeCache(snapshot);

  const locals = scanRoots(config.roots);
  const showArchived = hasFlag("archived");
  const pool = snapshot.repos.filter((r) => showArchived || !r.isArchived);

  await writeStdout(
    `${JSON.stringify(
      {
        viewer: snapshot.viewer,
        fetchedAt: new Date(snapshot.fetchedAt).toISOString(),
        sort,
        filter,
        archived: showArchived,
        attention: snapshot.attention,
        attentionLimitReached: snapshot.attentionLimitReached,
        repos: sortRepos(filterRepos(pool, filter), sort).map((repo) => ({
          ...repo,
          needsRelease: needsRelease(repo),
          releaseStatus: releaseStatus(repo),
          localPath: resolveLocal(locals, repo.nameWithOwner) ?? null,
        })),
      },
      null,
      2,
    )}\n`,
  );
  process.exit(0);
}

if (!process.stdin.isTTY) {
  process.stderr.write("maintainer needs an interactive terminal; use --json when piping.\n");
  process.exit(1);
}

// Everything above returns before this line: creating the renderer takes exclusive ownership of
// stdin and stdout, so it must not run on the --json, --config or piped paths.
const renderer = await createCliRenderer();
createRoot(renderer).render(
  <ThemeProvider>
    <App config={config} initial={cached} />
  </ThemeProvider>,
);
