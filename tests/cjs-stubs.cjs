/**
 * CJS require() hook — patches Module._resolveFilename to redirect
 * expo-* native modules to lightweight Node.js-compatible stubs, and what
 * draws (react-native, @sincpro/mobile-ui) to pieces a test reads and presses
 * (`onScreen` of __stubs__/design-system.cjs).
 *
 * Must be loaded BEFORE tsx via --require so the patch is in place
 * when tsx's own Module._resolveFilename wrapper calls through.
 *
 * Loaded via: node --require ./tests/cjs-stubs.cjs --import tsx ...
 */
"use strict";

const Module = require("module");
const path = require("path");

const STUBS_DIR = path.join(__dirname, "__stubs__");

const STUBS = {
  "expo-crypto": path.join(STUBS_DIR, "expo-crypto.cjs"),
  "expo-modules-core": path.join(STUBS_DIR, "__empty__.cjs"),
  "expo-sqlite": path.join(STUBS_DIR, "expo-sqlite.cjs"),
  "expo-application": path.join(STUBS_DIR, "__empty__.cjs"),
  "expo-constants": path.join(STUBS_DIR, "__empty__.cjs"),
  "expo-network": path.join(STUBS_DIR, "__empty__.cjs"),
  "expo-localization": path.join(STUBS_DIR, "expo-localization.cjs"),
  "expo-linking": path.join(STUBS_DIR, "__empty__.cjs"),
  "expo-location": path.join(STUBS_DIR, "__empty__.cjs"),
  "expo-file-system": path.join(STUBS_DIR, "__empty__.cjs"),
  "expo-splash-screen": path.join(STUBS_DIR, "__empty__.cjs"),
  "expo-task-manager": path.join(STUBS_DIR, "expo-task-manager.cjs"),
  "expo-background-task": path.join(STUBS_DIR, "expo-background-task.cjs"),
  "expo-clipboard": path.join(STUBS_DIR, "__empty__.cjs"),
  "expo-sharing": path.join(STUBS_DIR, "__empty__.cjs"),
  "react-native-view-shot": path.join(STUBS_DIR, "__empty__.cjs"),
  "expo-print": path.join(STUBS_DIR, "__empty__.cjs"),
};

const DESIGN_SYSTEM = path.join(STUBS_DIR, "design-system.cjs");
// What draws, by where it is. The theme, its tokens and the utilities are data: a test reads the real ones.
const DRAWS =
  /^(react-native|@sincpro\/mobile-ui\/([A-Z]|views|widgets|primitives|layouts).*)$/;

const _resolveFilename = Module._resolveFilename.bind(Module);
Module._resolveFilename = function (request, parent, isMain, options) {
  if (Object.prototype.hasOwnProperty.call(STUBS, request)) {
    return STUBS[request];
  }
  if (DRAWS.test(request)) return DESIGN_SYSTEM;
  return _resolveFilename(request, parent, isMain, options);
};
