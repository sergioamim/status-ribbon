import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { exportStandalone } from "./export-standalone.mjs";

const directory = await mkdtemp(join(tmpdir(), "status-standalone-"));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const isolatedEnv = { ...process.env, NODE_PATH: "", CI: "true", STATUS_BUILD_PRESET: "" };
try {
  await exportStandalone(directory);
  const lock = JSON.parse(await readFile(join(directory, "package-lock.json"), "utf8"));
  const paths = Object.keys(lock.packages);
  assert(paths.every((path) => path === "" || path.startsWith("node_modules/")));
  for (const entry of Object.values(lock.packages)) {
    assert(!entry.link);
    if (entry.resolved) assert(entry.resolved.startsWith("https://registry.npmjs.org/"), entry.resolved);
  }

  execFileSync(npm, ["ci", "--no-audit", "--no-fund"], {
    cwd: directory,
    stdio: "inherit",
    env: isolatedEnv,
  });
  for (const script of ["typecheck", "build", "test"]) {
    execFileSync(npm, ["run", script], {
      cwd: directory,
      stdio: "inherit",
      env: isolatedEnv,
    });
  }
  const client = await readdir(join(directory, "dist/client"), { recursive: true });
  assert(client.includes("status-client.js"));
  assert(client.every((asset) => !asset.includes("conceitofit") && !asset.includes("conceito-fit")));
  console.log("Standalone Worker and VPS build and adapter tests passed.");
} finally {
  await rm(directory, { recursive: true, force: true });
}
