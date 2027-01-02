import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import test from "node:test";

test("a consumer receives the guides, runnable example and every local link from those guides", () => {
  const [manifest] = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      encoding: "utf8",
    }),
  );
  const files = new Set(manifest.files.map((file) => file.path));
  const guides = [
    "README.md",
    "docs/README.md",
    "docs/composition.md",
    "docs/offline-runtime.md",
    "docs/sqlite-amounts.md",
    "docs/composer.md",
    "examples/collections/README.md",
    "docs/collection-and-record.md",
    "docs/records.md",
    "docs/testing.md",
    "docs/agents.md",
    "docs/extensions.md",
    "examples/customers/README.md",
  ];
  for (const path of [
    ...guides,
    "examples/composer/modules.ts",
    "examples/pos/README.md",
    "examples/pos/infrastructure/schema.sql",
    "examples/pos/scenario.json",
    "examples/python/pos.py",
    "examples/python/native/runtime.c",
    "examples/python/native/runtime.h",
    "examples/composer/routes.ts",
    "examples/composer/Screens.tsx",
    "examples/composer/composer.test.ts",
    "examples/composer/tsconfig.json",
    "examples/collections/Collections.tsx",
    "examples/collections/model.ts",
    "examples/collections/tsconfig.json",
    "examples/collections/collections.test.ts",
    "examples/customers/customers.test.ts",
    "examples/customers/Customers.tsx",
    "examples/customers/tsconfig.json",
  ]) {
    assert.ok(files.has(path), `Missing from npm package: ${path}`);
  }
  for (const guide of guides) {
    for (const [, href] of readFileSync(guide, "utf8").matchAll(/\]\(([^)]+)\)/g)) {
      if (href.startsWith("https://") || href.startsWith("#")) continue;
      const path = normalize(join(dirname(guide), href.split("#")[0]));
      assert.ok(files.has(path), `${guide} links outside the package: ${path}`);
    }
  }
});

test("every TypeScript snippet in the guides type-checks beside the consumer example", async () => {
  const ts = (await import("typescript")).default;
  const base = join(process.cwd(), "examples/customers");
  const config = ts.readConfigFile(join(base, "tsconfig.json"), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, base);
  const host = ts.createCompilerHost(options);
  const snippets = new Map();
  for (const name of [
    "composer",
    "composition",
    "offline-runtime",
    "sqlite-amounts",
    "records",
    "testing",
    "extensions",
    "agents",
  ]) {
    const file = readFileSync(`docs/${name}.md`, "utf8");
    for (const [, source] of file.matchAll(/```ts\n([\s\S]+?)```/g)) {
      const path = join(base, `${name}-guide-${snippets.size}.ts`);
      snippets.set(path, ts.createSourceFile(path, source, options.target));
    }
  }
  // Una página que se lee de arriba abajo, de la entidad a la pantalla: sus bloques son un solo programa.
  const page = readFileSync("docs/collection-and-record.md", "utf8");
  const whole = [...page.matchAll(/```tsx?\n([\s\S]+?)```/g)].map(([, source]) => source);
  const screens = join(base, "collection-and-record-guide.tsx");
  snippets.set(screens, ts.createSourceFile(screens, whole.join("\n"), options.target));
  assert.ok(snippets.size > 0);
  const original = host.getSourceFile;
  host.getSourceFile = (file, ...args) => snippets.get(file) ?? original(file, ...args);
  const program = ts.createProgram([...snippets.keys()], options, host);
  const errors = ts.getPreEmitDiagnostics(program);
  assert.equal(errors.length, 0, ts.formatDiagnostics(errors, host));
});
