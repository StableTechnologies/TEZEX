const { execFileSync } = require("node:child_process");
const { existsSync, writeFileSync } = require("node:fs");
const path = require("node:path");

const retentionFile = "retired-assets.json";
const retentionMs = 24 * 60 * 60 * 1000;

// gh-pages calls this after replacing the checkout with the new build, before committing it.
module.exports = function retainCachedAssets({ cwd }) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });

  // The publisher can create an orphan branch on a site's first release.
  if (!git("rev-parse", "--revs-only", "HEAD").trim()) return;

  const previousFiles = git(
    "ls-tree",
    "-r",
    "-z",
    "--name-only",
    "HEAD",
    "--",
    "static",
    retentionFile
  ).split("\0");
  const previousExpiry = previousFiles.includes(retentionFile)
    ? JSON.parse(git("show", `HEAD:${retentionFile}`))
    : {};
  const now = Date.now();
  const retained = {};
  for (const file of previousFiles) {
    if (!/^static\/(?:js|css|media)\/[^/]+\.[0-9a-f]{8,}\./.test(file))
      continue;
    if (existsSync(path.join(cwd, file))) continue;
    const expiresAt = previousExpiry[file] ?? now + retentionMs;
    if (expiresAt > now) retained[file] = expiresAt;
  }

  const files = Object.keys(retained);
  if (files.length) {
    git("restore", "--source=HEAD", "--worktree", "--", ...files);
    writeFileSync(
      path.join(cwd, retentionFile),
      JSON.stringify(retained, null, 2) + "\n"
    );
  }
};
