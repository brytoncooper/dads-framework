#!/bin/sh
# Installs one packed native package with the packed testing facade into a
# fresh consumer and proves plan, explain, report, and init through it.
#
# POSIX sh on purpose: the release workflow runs it on hosted runners (bash)
# and inside Alpine Linux containers (BusyBox sh) for the musl packages.
#
# Usage: smoke-testing-consumer.sh <packages-dir> <consumer-dir> <facade-version> [path-aliases-tar]
# A relative <packages-dir> is read from inside <consumer-dir>, so npm on
# Windows receives a relative tarball path rather than an MSYS-style one.
set -eu

if [ "$#" -lt 3 ] || [ "$#" -gt 4 ]; then
  echo "Usage: smoke-testing-consumer.sh <packages-dir> <consumer-dir> <facade-version> [path-aliases-tar]" >&2
  exit 2
fi
packages=$1
consumer=$2
facade_version=$3
path_aliases_tar=${4:-}

mkdir -p "$consumer"
cd "$consumer"

set -- "$packages"/dads-framework-testing-native-*.tgz
if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
  echo "Expected exactly one native tarball in $packages" >&2
  exit 1
fi
native_tar=$1
facade_tar="$packages/dads-framework-testing-$facade_version.tgz"
test -f "$facade_tar"
if [ -n "$path_aliases_tar" ]; then
  test -f "$path_aliases_tar"
fi

git init --quiet
npm init --yes >/dev/null
if [ -n "$path_aliases_tar" ]; then
  npm install --no-save --omit=optional --no-audit --no-fund "$native_tar" "$facade_tar" "$path_aliases_tar" >/dev/null
else
  npm install --no-save --omit=optional --no-audit --no-fund "$native_tar" "$facade_tar" >/dev/null
fi

# The facade must pick the installed package from this host's platform, arch,
# and libc; a wrong libc guess would name a package that is not installed.
node --input-type=module -e 'import { readdirSync } from "node:fs"; const installed = readdirSync("node_modules/@dads-framework").filter((name) => name.startsWith("testing-native-")).map((name) => "@dads-framework/" + name); const { nativePackageNameForPlatform } = await import("@dads-framework/testing"); const selected = nativePackageNameForPlatform(); if (installed.length !== 1 || installed[0] !== selected) throw new Error("dad-test platform selection smoke failed: selected " + selected + ", installed " + installed.join(", "));'

node --input-type=module -e 'import { writeFileSync } from "node:fs"; writeFileSync("dads.testing.json", JSON.stringify({schemaVersion:1,workspace:{root:".",fullFallback:{taskIds:["consumer:test"]}},projects:[{id:"consumer",root:".",fallbackDependencies:[]}],tasks:[{id:"consumer:test",project:"consumer",kind:"test",execution:{executable:"node",args:["--version"],cwd:"."},dependsOn:[],impact:{mode:"always"}}]})); const { planTesting } = await import("@dads-framework/testing"); const plan = await planTesting({workspaceRoot:process.cwd(), all:true}); if (plan.tasks[0]?.id !== "consumer:test") throw new Error("dad-test clean-consumer smoke returned the wrong plan");'
node node_modules/@dads-framework/testing/bin/dad-test.js explain --all --json > explain.json
node -e 'const r = JSON.parse(require("node:fs").readFileSync("explain.json", "utf8")); if (r.ok !== true || r.result.tasks[0]?.id !== "consumer:test" || r.result.summary.selected !== 1) throw new Error("dad-test explain smoke failed: " + JSON.stringify(r).slice(0, 500));'
node node_modules/@dads-framework/testing/bin/dad-test.js plan --all --report report.json --json > plan.json
test -f report.json
node -e 'const r = JSON.parse(require("node:fs").readFileSync("plan.json", "utf8")); if (r.ok !== true || r.result.report.projectClosure.closureTaskCount !== 1) throw new Error("dad-test plan --report smoke failed: " + JSON.stringify(r).slice(0, 500));'
mkdir -p packages/lib
echo '{"name":"lib","private":true,"scripts":{"test":"node --version"}}' > packages/lib/package.json
node -e 'const fs = require("node:fs"); const manifest = JSON.parse(fs.readFileSync("package.json", "utf8")); manifest.workspaces = ["packages/*"]; fs.writeFileSync("package.json", JSON.stringify(manifest, null, 2) + "\n");'
node node_modules/@dads-framework/testing/bin/dad-test.js init --force --json > init.json
node -e 'const r = JSON.parse(require("node:fs").readFileSync("init.json", "utf8")); if (r.ok !== true || !r.result.manifest.tasks.some((task) => task.id === "lib:test") || r.result.report.validation.method !== "native") throw new Error("dad-test init smoke failed: " + JSON.stringify(r).slice(0, 500));'
echo "dad-test clean-consumer smoke passed in $consumer"
