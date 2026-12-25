// Moves every version string in the tree to the same number, and turns the Unreleased section of
// the changelog into a dated release heading. One source of truth, invoked as
// `node tools/bump.mjs 0.2.0`.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const version = process.argv[2];

if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error("usage: node tools/bump.mjs <major.minor.patch>");
  process.exit(2);
}

// The date here, not in UTC: an evening release would otherwise be stamped with tomorrow's date.
const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

async function editJson(file, edit) {
  const full = path.join(root, file);
  const data = JSON.parse(await readFile(full, "utf8"));
  edit(data);
  await writeFile(full, `${JSON.stringify(data, null, 2)}\n`);
  console.info(`bump: ${file}`);
}

async function editText(file, edit) {
  const full = path.join(root, file);
  const before = await readFile(full, "utf8");
  const after = edit(before);
  if (after === before) {
    console.info(`bump: ${file} unchanged`);
    return;
  }
  await writeFile(full, after);
  console.info(`bump: ${file}`);
}

await editJson("package.json", (pkg) => {
  pkg.version = version;
});
// The lockfile repeats the package's own version in two places.
await editJson("package-lock.json", (lock) => {
  lock.version = version;
  if (lock.packages?.[""]) lock.packages[""].version = version;
});
for (const manifest of ["src/extension/manifest.chrome.json", "src/extension/manifest.firefox.json"]) {
  await editJson(manifest, (data) => {
    data.version = version;
  });
}

// The README badge is the only version string in the docs; everything else reads it from the build.
await editText("README.md", (text) => text.replace(/version-\d+\.\d+\.\d+-/, `version-${version}-`));

await editText("CHANGELOG.md", (text) => {
  if (text.includes(`## [${version}]`)) return text;
  // The heading is written with and without brackets; both mean the same section.
  const heading = /^## \[?Unreleased\]?[ \t]*$/m;
  if (!heading.test(text)) {
    throw new Error("CHANGELOG.md has no ## Unreleased section to release");
  }
  return text.replace(heading, `## [${version}] - ${today}`);
});

console.info(`bump: Glossa v${version} (${today})`);
