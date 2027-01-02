#!/bin/bash
# Prepares a Claude Code cloud environment for certhut's emulator tests. The
# environment's setup script runs this as root before a session starts, and
# what it leaves on disk is cached for later sessions. README.md says how the
# environment is set up. The output is kept in a log, which check.md reads.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
log=/var/log/certhut-setup.log

{
    echo "certhut setup: started $(date -u +%FT%TZ) in $PWD, clone at $repo"

    # The tests need zip and the AWS CLI, which a cloud session does not come with.
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y curl unzip zip
    if ! command -v aws >/dev/null 2>&1; then
        tmp=$(mktemp -d)
        curl -fsSLo "$tmp/awscli.zip" "https://awscli.amazonaws.com/awscli-exe-linux-$(uname -m).zip"
        unzip -q "$tmp/awscli.zip" -d "$tmp"
        "$tmp/aws/install"
        rm -rf "$tmp"
    fi

    # Built here, the emulator's image is in the cache and test/run.sh finds it.
    # A failure is not fatal: run.sh builds the image when it is missing.
    case "$(uname -m)" in
        aarch64 | arm64) arch=arm64 ;;
        *) arch=amd64 ;;
    esac
    if ! bash "$here/start-docker.sh"; then
        echo "certhut setup: Docker is not running, so the first test run has to build the emulator's image"
    elif ! docker build --build-arg TARGETARCH="$arch" -t aws-emulator "$repo/test/emulator"; then
        echo "certhut setup: the emulator's image did not build, so the first test run will try again"
    else
        echo "certhut setup: built the emulator's image"
    fi

    echo "certhut setup: finished after ${SECONDS}s"
} 2>&1 | tee "$log"
