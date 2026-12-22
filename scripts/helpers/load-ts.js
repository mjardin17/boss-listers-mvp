// scripts/helpers/load-ts.js
// Lets node --test load the app's TypeScript modules directly.
//
// A small require hook compiles .ts on the way in, so a test can pull in a
// module that itself imports other .ts modules — no build step needed.

const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..", "..");

if (!require.extensions[".ts"]) {
  require.extensions[".ts"] = function loadTsExtension(module, filename) {
    const source = fs.readFileSync(filename, "utf8");
    const output = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true,
        resolveJsonModule: true,
      },
      fileName: filename,
    }).outputText;
    module._compile(output, filename);
  };
}

/** Loads a TypeScript module from the repository root by relative path. */
function loadTsModule(relativePath) {
  return require(path.join(root, relativePath));
}

module.exports = { loadTsModule, root };
