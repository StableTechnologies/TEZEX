const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const retainCachedAssets = require("./retain-cached-assets.cjs");

test("cached bundles survive rapid publishes and retries, then expire", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "tezex-pages-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
  git("init", "-q");
  const exists = (file) => fs.existsSync(path.join(cwd, file));
  const oldJs = "static/js/main.aaaaaaaa.js";
  const otherJs = "static/js/main.bbbbbbbb.js";
  const newJs = "static/js/main.cccccccc.js";
  const oldMap = oldJs + ".map";
  const oldLicense = oldJs + ".LICENSE.txt";
  const oldCss = "static/css/main.aaaaaaaa.css";
  const oldMedia = "static/media/logo.aaaaaaaa.png";
  const oldFiles = [oldJs, oldCss, oldMedia, oldMap, oldLicense];
  const ledger = "retired-assets.json";
  const write = (file, content) => {
    const name = path.join(cwd, file);
    fs.mkdirSync(path.dirname(name), { recursive: true });
    fs.writeFileSync(name, content);
  };
  const commit = () => {
    git("add", ".");
    git(
      "-c",
      "user.name=TEZEX",
      "-c",
      "user.email=teamdesk@tezex.io",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-qm",
      "Publish"
    );
  };
  const publish = (files) => {
    // Reproduce gh-pages' removal and copy steps around its before-add hook.
    git("rm", "-qr", "--ignore-unmatch", ".");
    for (const file of files) write(file, file);
    retainCachedAssets({ cwd });
    commit();
  };
  const deadlines = () =>
    JSON.parse(fs.readFileSync(path.join(cwd, ledger), "utf8"));

  publish([...oldFiles, "index.html", "retired-page.html"]);
  assert.equal(exists(ledger), false);
  publish([otherJs, "index.html"]);
  for (const file of oldFiles)
    assert.equal(fs.readFileSync(path.join(cwd, file), "utf8"), file);
  assert.equal(exists("retired-page.html"), false);
  const first = deadlines();
  assert.deepEqual(Object.keys(first).sort(), [...oldFiles].sort());
  assert.ok(first[oldJs] > Date.now());
  publish([newJs, "index.html"]);
  publish([newJs, "index.html"]);
  assert.equal(deadlines()[oldJs], first[oldJs]);
  assert.ok(exists(otherJs));
  assert.equal(deadlines()[newJs], undefined);

  write(ledger, JSON.stringify({ ...deadlines(), [oldJs]: 1, [oldCss]: 1 }));
  commit();
  publish([newJs, oldCss, "index.html"]);
  assert.equal(exists(oldJs), false);
  assert.ok(exists(otherJs));
  assert.ok(exists(oldCss));
  assert.equal(deadlines()[oldCss], undefined);
});
