#!/bin/sh
# Mutation tests: Stryker breaks the code in small ways and checks that the tests notice it.
#
#   build/mutation.sh                                 everything, an hour or two
#   build/mutation.sh src/diff.mjs panel/tree.mjs     only these files
#
# The code of the diff tab is tested in Chrome, that is the slow part. All results are in one report.
set -eu

STRYKER=10.2.0
LOGIC="src/commits.mjs src/diff.mjs src/errors.mjs src/git.mjs src/worker.mjs editor/changes.mjs panel/tree.mjs"
DIFF_TAB="editor/diff-editor.mjs editor/main.mjs editor/preview.mjs editor/select-removed-lines.mjs editor/stage-buttons.mjs"

plugin=$(cd "$(dirname "$0")/.." && pwd)
copy="${TMPDIR:-/tmp}/line-stage-mutation"

[ $# -gt 0 ] || set -- $LOGIC $DIFF_TAB
logic=""
diff_tab=""
for file in "$@"; do
  case " $LOGIC " in *" $file "*) logic="$logic $file"; continue ;; esac
  case " $DIFF_TAB " in *" $file "*) diff_tab="$diff_tab $file"; continue ;; esac
  echo "No mutation tests for $file. There are for: $LOGIC $DIFF_TAB" >&2
  exit 1
done

# Works on a copy: Orca does not load a plugin with thousands of files in node_modules.
rm -rf "$copy"
mkdir -p "$copy/tmp"
for folder in src editor panel test build vendor; do cp -r "$plugin/$folder" "$copy"; done
cd "$copy"
export TMPDIR="$copy/tmp"
npm init -y > /dev/null
npm install --no-audit --no-fund --silent "@stryker-mutator/core@$STRYKER"

# In a terminal there is a progress bar, elsewhere a line from time to time.
if [ -t 1 ]; then progress=progress-bar; else progress=progress-append-only; fi
report="$copy/reports/mutation.html"
results=""

# run <name of the results> <how many at once> <files> <tests>
run() {
  mutate=$(printf '"%s",' $3)
  cat > stryker.config.json <<END
{
  "plugins": ["@stryker-mutator/*", "./build/progress-bar.mjs"],
  "testRunner": "command",
  "commandRunner": { "command": "node build/stop-at-first-failure.mjs $4" },
  "mutate": [${mutate%,}],
  "reporters": ["json", "clear-text", "$progress"],
  "clearTextReporter": { "reportMutants": false, "reportTests": false },
  "logLevel": "warn",
  "jsonReporter": { "fileName": "reports/$1.json" },
  "concurrency": $2,
  "timeoutMS": 40000,
  "ignorePatterns": ["tmp", "reports"]
}
END
  echo
  echo "Testing$3"
  node node_modules/@stryker-mutator/core/bin/stryker.js run
  results="$results reports/$1.json"
  node build/join-reports.mjs "$report" $results # after every run, in case the next one is stopped
}

[ -z "$logic" ] || run logic 8 "$logic" "test/git.test.mjs test/commits.test.mjs test/changes.test.mjs test/tree.test.mjs test/worker.test.mjs"
[ -z "$diff_tab" ] || run diff-tab 6 "$diff_tab" "test/editor.test.mjs"

echo
echo "Every place the tests did not notice:"
echo "  $report"

# Only a person can answer.
if [ -t 0 ] && [ -t 1 ]; then
  printf "Open in the browser? [Y/n] "
  read -r answer || answer=n
  case "$answer" in
    [nN]*) ;;
    *)
      if command -v xdg-open > /dev/null; then open_with=xdg-open; else open_with=open; fi
      nohup "$open_with" "$report" > /dev/null 2>&1 &
      ;;
  esac
fi
