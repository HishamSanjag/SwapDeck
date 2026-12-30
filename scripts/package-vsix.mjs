import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function collectFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results.sort();
}

function toPosix(p) {
  return p.replaceAll('\\', '/');
}

function buildContentTypesXml() {
  return `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json" />
  <Default Extension=".js" ContentType="application/javascript" />
  <Default Extension=".css" ContentType="text/css" />
  <Default Extension=".svg" ContentType="image/svg+xml" />
  <Default Extension=".png" ContentType="image/png" />
  <Default Extension=".md" ContentType="text/markdown" />
  <Default Extension=".txt" ContentType="text/plain" />
  <Default Extension=".vsixmanifest" ContentType="text/xml" />
  <Override PartName="/extension/LICENSE" ContentType="text/plain" />
</Types>
`;
}

function buildVsixManifest(pkg) {
  const tags = Array.isArray(pkg.keywords) ? pkg.keywords.join(',') : '';
  const categories = Array.isArray(pkg.categories) ? pkg.categories.join(',') : 'Other';
  const engine = pkg.engines?.vscode ?? '';
  const iconRel = typeof pkg.icon === 'string' && pkg.icon.trim() ? toPosix(pkg.icon.trim()) : null;
  const iconTag = iconRel ? `\n    <Icon>extension/${escapeXml(iconRel)}</Icon>` : '';
  const iconAsset = iconRel
    ? `\n    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/${escapeXml(iconRel)}" Addressable="true" />`
    : '';

  return `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${escapeXml(pkg.name)}" Version="${escapeXml(pkg.version)}" Publisher="${escapeXml(pkg.publisher)}" />
    <DisplayName>${escapeXml(pkg.displayName || pkg.name)}</DisplayName>
    <Description xml:space="preserve">${escapeXml(pkg.description || '')}</Description>
    <Tags>${escapeXml(tags)}</Tags>
    <Categories>${escapeXml(categories)}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${escapeXml(engine)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
    </Properties>
    <License>extension/LICENSE</License>${iconTag}
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Changelog" Path="extension/CHANGELOG.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true" />${iconAsset}
  </Assets>
</PackageManifest>
`;
}

function validateManifest(pkg) {
  const required = ['name', 'displayName', 'version', 'publisher', 'description', 'license', 'main'];
  for (const field of required) {
    if (!pkg[field] || typeof pkg[field] !== 'string') {
      throw new Error(`package.json is missing required string field "${field}".`);
    }
  }
  if (!pkg.engines?.vscode) {
    throw new Error('package.json is missing engines.vscode.');
  }
  if (!pkg.contributes) {
    throw new Error('package.json is missing contributes.');
  }
}

function main() {
  const pkgPath = join(rootDir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  validateManifest(pkg);

  const requiredFiles = [
    'package.json',
    'README.md',
    'GUIDE.md',
    'CHANGELOG.md',
    'COMPATIBILITY.md',
    'LICENSE',
    'dist/extension.js',
    'media/sidebar.css',
    'media/sidebar.js',
    'media/icons.js',
    'media/whats-new.js',
    'media/settings-text.js',
    'media/tray-options.js',
    'resources/ccswap-icon.svg',
  ];
  for (const rel of requiredFiles) {
    const full = join(rootDir, rel);
    if (!existsSync(full)) {
      throw new Error(`Required runtime file missing: ${rel}`);
    }
  }

  // Build strict allowlist of archive entries: [archivePath, diskPath]
  const entries = [];
  for (const rel of ['package.json', 'README.md', 'GUIDE.md', 'CHANGELOG.md', 'COMPATIBILITY.md', 'LICENSE']) {
    entries.push([`extension/${rel}`, join(rootDir, rel)]);
  }
  for (const dirName of ['dist', 'media', 'resources']) {
    const absDir = join(rootDir, dirName);
    for (const file of collectFiles(absDir)) {
      if (file.endsWith('.map')) continue;
      const rel = toPosix(relative(rootDir, file));
      entries.push([`extension/${rel}`, file]);
    }
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'ccswap-vsix-'));
  try {
    const contentTypesPath = join(tempDir, '[Content_Types].xml');
    const manifestPath = join(tempDir, 'extension.vsixmanifest');
    const manifestListPath = join(tempDir, 'entries.json');

    writeFileSync(contentTypesPath, buildContentTypesXml(), 'utf8');
    writeFileSync(manifestPath, buildVsixManifest(pkg), 'utf8');

    const allEntries = [
      ['[Content_Types].xml', contentTypesPath],
      ['extension.vsixmanifest', manifestPath],
      ...entries,
    ];
    writeFileSync(manifestListPath, JSON.stringify(allEntries), 'utf8');

    const vsixName = `${pkg.name}-${pkg.version}.vsix`;
    const vsixPath = join(rootDir, 'release', vsixName);
    rmSync(vsixPath, { force: true });
    mkdirSync(dirname(vsixPath), { recursive: true });

    const pyScript = `
import json, sys, zipfile, xml.etree.ElementTree as ET

entries_path, out_path = sys.argv[1], sys.argv[2]
with open(entries_path, 'r', encoding='utf-8') as f:
    entries = json.load(f)

with zipfile.ZipFile(out_path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for arcname, diskpath in entries:
        if '\\\\' in arcname:
            raise ValueError(f'Backslash found in archive path: {arcname}')
        zf.write(diskpath, arcname)

with zipfile.ZipFile(out_path, 'r') as zf:
    bad = zf.testzip()
    if bad is not None:
        raise RuntimeError(f'Corrupted archive entry: {bad}')
    ET.fromstring(zf.read('[Content_Types].xml'))
    ET.fromstring(zf.read('extension.vsixmanifest'))
    print(len(zf.namelist()))
`;

    const countOut = execFileSync('python', ['-c', pyScript, manifestListPath, vsixPath], {
      encoding: 'utf8',
    }).trim();
    const sizeBytes = statSync(vsixPath).size;

    console.log(`Packaged VSIX successfully: ${vsixPath}`);
    console.log(`Entries: ${countOut} | Size: ${sizeBytes} bytes`);
    console.log('Note: Packaged offline using Node 26 + Python zipfile (no @vscode/vsce installed).');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

main();
