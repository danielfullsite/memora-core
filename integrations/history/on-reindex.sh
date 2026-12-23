#!/bin/sh
# Trusted job adapter: reindex, wait for readiness, replay, then gate.
set -eu
umask 077
[ "$#" -eq 5 ] || exit 2
node -e '
const [build,event] = process.argv.slice(1);
if (!/^[0-9a-f]{64}$/.test(build) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(event)) process.exit(2);
' -- "$2" "$3"
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
# Keep history credentials out of the indexer and replay adapter.
(
  unset MEMORA_PUBLIC_KEY MEMORA_USER_TOKEN
  "$4" "$2" "$3" &&
  "$5" "$2" "$3" "$dir"
) </dev/null >/dev/null 2>&1 || { echo '{"decision":"HOLD","reasons":["job_failed"]}'; exit 2; }
node "$here/after-index.mjs" "$1" "$dir/release.json" "$dir/answers.json" "$2" "$3"
