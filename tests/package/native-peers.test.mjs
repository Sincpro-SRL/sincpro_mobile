import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import test from "node:test";

import metro from "expo/metro-config";
import semver from "semver";
import ts from "typescript";

const manifest = (path) => JSON.parse(readFileSync(path + "/package.json", "utf8"));
const { name, dependencies, peerDependencies, devDependencies } = manifest(".");

test("Storybook can transform its entry with the project's Expo preset", async () => {
  // Metro can resolve a different copy of Babel from the one used to compile dist.
  const { babelTransformerPath } = metro.getDefaultConfig(process.cwd()).transformer;
  const { transformFileAsync } = createRequire(babelTransformerPath)("@babel/core");
  const result = await transformFileAsync("App.tsx", {
    caller: { name: "metro", platform: "android" },
  });
  assert.ok(result?.code);
  assert.ok(devDependencies["babel-preset-expo"]);
});

test("each runtime import has a direct dependency or peer", () => {
  const missing = new Set();
  for (const file of readdirSync("dist", { recursive: true })) {
    if (!file.endsWith(".js")) continue;
    const source = readFileSync("dist/" + file, "utf8");
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (fileName.startsWith(".") || isBuiltin(fileName)) continue;
      const id = fileName
        .split("/")
        .slice(0, fileName.startsWith("@") ? 2 : 1)
        .join("/");
      if (id !== name && !dependencies[id] && !peerDependencies[id]) missing.add(id);
    }
  }
  assert.deepEqual([...missing].sort(), []);
});

test("the framework tests bounded peers against its installed SDK", () => {
  for (const [id, range] of Object.entries(peerDependencies)) {
    assert.ok(devDependencies[id], id);
    const { version } = manifest("node_modules/" + id);
    assert.ok(semver.satisfies(version, range), id + "@" + version);
    const next = semver.inc(version, semver.major(version) ? "major" : "minor");
    assert.ok(semver.gtr(next, range), id + " allows " + next);
  }
});

test("Storybook declares all mandatory peers of the installed design system", () => {
  const ui = manifest("node_modules/@sincpro/mobile-ui");
  for (const [id, range] of Object.entries(ui.peerDependencies)) {
    if (ui.peerDependenciesMeta?.[id]?.optional) continue;
    assert.ok(devDependencies[id] || dependencies[id], id);
    assert.ok(semver.satisfies(manifest("node_modules/" + id).version, range), id);
  }
});
