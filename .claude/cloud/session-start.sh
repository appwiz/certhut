#!/bin/bash
# SessionStart hook, set in .claude/settings.json. In a Claude Code cloud
# session it starts Docker and installs the packages that the tests need.
# Anywhere else it does nothing. What it prints is shown to Claude.
[ "${CLAUDE_CODE_REMOTE:-}" = true ] || exit 0
set -u

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
log=/tmp/certhut-session-start.log
: >"$log"

if bash "$here/start-docker.sh" >>"$log" 2>&1; then
    echo "certhut: Docker is running."
else
    echo "certhut: Docker is not running, so the emulator tests cannot run. See $log."
fi

# test/cert-expiration.test.js needs tls.setDefaultCACertificates. Where the
# session's Node.js lacks it, later commands get the Node.js 24 that a cloud
# session has beside its default one.
if ! node -e 'process.exit(typeof require("node:tls").setDefaultCACertificates === "function" ? 0 : 1)' 2>/dev/null; then
    if [ -x /opt/node24/bin/node ] && [ -n "${CLAUDE_ENV_FILE:-}" ]; then
        grep -qs /opt/node24/bin "$CLAUDE_ENV_FILE" ||
            echo 'export PATH="/opt/node24/bin:$PATH"' >>"$CLAUDE_ENV_FILE"
        PATH=/opt/node24/bin:$PATH
        echo "certhut: using Node.js 24 from /opt/node24/bin, because the default Node.js lacks tls.setDefaultCACertificates."
    else
        echo "certhut: this Node.js lacks tls.setDefaultCACertificates, which test/cert-expiration.test.js needs."
    fi
fi

for dir in infra test; do
    cd "$repo/$dir" || continue
    # npm ci installs from nothing each time, so skip it when nothing changed.
    [ node_modules/.package-lock.json -nt package-lock.json ] && continue
    if npm ci --no-audit --no-fund >>"$log" 2>&1; then
        echo "certhut: installed the packages of $dir/."
    else
        echo "certhut: npm ci failed in $dir/. See $log."
    fi
done
