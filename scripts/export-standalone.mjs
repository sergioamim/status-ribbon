import { cp, lstat, mkdir, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const sourceDirectory = fileURLToPath(new URL("..", import.meta.url));
const files = [
  ".dockerignore", ".gitignore", ".env.example", "config/.gitignore", "docker-compose.yml", "Dockerfile", "LICENSE",
  "migrations", "package.json", "package-lock.json", "public", "README.md", "README.pt-BR.md",
  "src", "status.config.example.yaml", "tsconfig.json", "vite.config.ts", "vitest.config.ts",
  "wrangler.example.jsonc", "scripts", "tests", "docs",
];

export async function exportStandalone(destination) {
  const target = resolve(destination);
  await mkdir(target, { recursive: true });
  if ((await readdir(target)).length !== 0) throw new Error("Standalone export requires an empty destination");
  const copy = (source, destination) => cp(join(sourceDirectory, source), join(target, destination), {
    recursive: true,
    filter: async (path) => !(await lstat(path)).isSymbolicLink(),
  });
  await Promise.all(files.map((file) => copy(file, file)));
  await copy("wrangler.example.jsonc", "wrangler.jsonc");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error("Usage: npm run export:standalone -- /path/to/empty-directory");
  await exportStandalone(process.argv[2]);
  console.log(`Status source exported to ${resolve(process.argv[2])}`);
}
