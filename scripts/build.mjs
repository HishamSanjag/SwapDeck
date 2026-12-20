import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(rootDir, 'src');
const distDir = join(rootDir, 'dist');

function rewriteSpecifier(specifier) {
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && specifier.endsWith('.ts')) {
    return `${specifier.slice(0, -3)}.js`;
  }
  return specifier;
}

function convertNamedSpecifiers(rawList) {
  return rawList
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const asMatch = /^([A-Za-z0-9_$]+)\s+as\s+([A-Za-z0-9_$]+)$/.exec(part);
      if (asMatch) {
        return `${asMatch[1]}: ${asMatch[2]}`;
      }
      return part;
    });
}

function transpileEsmToCjs(strippedCode) {
  let code = strippedCode;

  // Convert namespace imports: import * as foo from 'spec';
  code = code.replace(
    /^\s*import\s+\*\s+as\s+([A-Za-z0-9_$]+)\s+from\s+(['"])([^'"]+)\2\s*;?/gm,
    (_m, local, _q, spec) => `const ${local} = require(${JSON.stringify(rewriteSpecifier(spec))});`,
  );

  // Convert default imports: import foo from 'spec';
  code = code.replace(
    /^\s*import\s+([A-Za-z0-9_$]+)\s+from\s+(['"])([^'"]+)\2\s*;?/gm,
    (_m, local, _q, spec) => `const ${local} = require(${JSON.stringify(rewriteSpecifier(spec))});`,
  );

  // Convert named imports (single or multiline): import { a, b as c, } from 'spec';
  code = code.replace(
    /^\s*import\s+\{([\s\S]*?)\}\s+from\s+(['"])([^'"]+)\2\s*;?/gm,
    (_m, inner, _q, spec) => {
      const items = convertNamedSpecifiers(inner);
      const target = JSON.stringify(rewriteSpecifier(spec));
      if (items.length === 0) {
        return '';
      }
      return `const { ${items.join(', ')} } = require(${target});`;
    },
  );

  // Convert side-effect imports: import 'spec';
  code = code.replace(
    /^\s*import\s+(['"])([^'"]+)\1\s*;?/gm,
    (_m, _q, spec) => `require(${JSON.stringify(rewriteSpecifier(spec))});`,
  );

  // Collect exported symbols while stripping the `export` keyword from top-level declarations.
  const exported = new Set();

  code = code.replace(
    /^export\s+(async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/gm,
    (_m, asyncKw = '', name) => {
      exported.add(name);
      return `${asyncKw}function ${name}(`;
    },
  );

  code = code.replace(/^export\s+class\s+([A-Za-z0-9_$]+)\b/gm, (_m, name) => {
    exported.add(name);
    return `class ${name}`;
  });

  code = code.replace(
    /^export\s+(const|let|var)\s+([A-Za-z0-9_$]+)\b/gm,
    (_m, kind, name) => {
      exported.add(name);
      return `${kind} ${name}`;
    },
  );

  // Ensure no un-converted top-level import/export remains.
  const leftover = code.match(/^\s*(import|export)\s/m);
  if (leftover) {
    throw new Error(`Unhandled ESM syntax left after conversion: "${leftover[0].trim()}"`);
  }

  const lines = [`'use strict';`, code.trimEnd()];
  if (exported.size > 0) {
    lines.push(`module.exports = { ${Array.from(exported).join(', ')} };`);
  } else {
    lines.push('module.exports = {};');
  }
  return `${lines.join('\n\n')}\n`;
}

function collectTsFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      results.push(full);
    }
  }
  return results.sort();
}

async function runWithEsbuildIfAvailable() {
  try {
    await import('esbuild');
  } catch {
    return false;
  }
  console.log('Local esbuild detected; delegating to esbuild.config.mjs...');
  execFileSync(process.execPath, [join(rootDir, 'esbuild.config.mjs')], {
    cwd: rootDir,
    stdio: 'inherit',
  });
  return true;
}

async function main() {
  if (await runWithEsbuildIfAvailable()) {
    return;
  }

  if (typeof stripTypeScriptTypes !== 'function') {
    throw new Error('Node stripTypeScriptTypes is unavailable and local esbuild is not installed.');
  }

  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });

  const files = collectTsFiles(srcDir);
  const emittedFiles = [];

  for (const sourceFile of files) {
    const relPath = relative(srcDir, sourceFile);
    const outFile = join(distDir, relPath.replace(/\.ts$/, '.js'));
    const source = readFileSync(sourceFile, 'utf8');
    const stripped = stripTypeScriptTypes(source, { mode: 'strip', sourceUrl: relPath });
    let cjs;
    try {
      cjs = transpileEsmToCjs(stripped);
    } catch (err) {
      throw new Error(`Failed to convert ${relPath}: ${err.message}`);
    }
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, cjs, 'utf8');
    emittedFiles.push(outFile);
  }

  // Validate syntax of every emitted JS file.
  for (const jsFile of emittedFiles) {
    execFileSync(process.execPath, ['--check', jsFile], { stdio: 'inherit' });
  }

  console.log(
    `Offline Node build succeeded: compiled ${emittedFiles.length} TypeScript files -> dist/ (entry: dist/extension.js).`,
  );
  console.log('Note: Built using Node 26 stripTypeScriptTypes (no esbuild bundling or tsc static type-check).');
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
