#!/bin/bash
# Prepares a Claude Code cloud environment for certhut's emulator tests. The
# environment's setup script runs this as root before a session starts, and
# what it leaves on disk is cached for later sessions. README.md says how the
# environment is set up.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)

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
    echo "Docker is not running: the first test run has to build the emulator's image" >&2
elif ! docker build --build-arg TARGETARCH="$arch" -t aws-emulator "$repo/test/emulator"; then
    echo "The emulator's image did not build: the first test run will try again" >&2
fi
