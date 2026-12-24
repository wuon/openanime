#!/usr/bin/env node
/**
 * electron-installer-redhat copies staged files with a relative `usr/*` path.
 * rpmbuild 4.20+ runs %install from BUILD/<name>-<version>-build, so that path
 * misses BUILD/usr. On rpm 6, %{_builddir} is that per-package directory too.
 * The installer always stages files at %{_topdir}/BUILD/usr, which resolves on
 * both older and newer rpmbuild.
 *
 * Upstream: https://github.com/electron-userland/electron-installer-redhat/issues/343
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const specPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "node_modules",
  "electron-installer-redhat",
  "resources",
  "spec.ejs",
);

const relativeCopy = "usr/* %{buildroot}/usr/";
const topdirCopy = "%{_topdir}/BUILD/usr/* %{buildroot}/usr/";

const contents = await readFile(specPath, "utf8");

if (contents.includes(topdirCopy)) {
  console.log(`RPM spec already patched: ${specPath}`);
  process.exit(0);
}

if (!contents.includes(relativeCopy)) {
  throw new Error(
    `Could not patch RPM spec at ${specPath}: expected to find "${relativeCopy}"`,
  );
}

await writeFile(specPath, contents.replace(relativeCopy, topdirCopy));
console.log(`Patched RPM spec for rpmbuild 4.20+: ${specPath}`);
