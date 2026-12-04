const { copyFileSync, mkdirSync } = require("node:fs");
const path = require("node:path");

const build = path.resolve(process.env.BUILD_PATH || "build");
const route = path.join(build, "stez");
mkdirSync(route, { recursive: true });
copyFileSync(path.join(build, "index.html"), path.join(route, "index.html"));
