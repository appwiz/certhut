#!/bin/sh
# Runs emulator.test.js and stack.test.js against a throwaway AWS Emulator
# container, so every run starts from empty state. Needs Docker, the AWS CLI,
# zip, and the packages of ../infra (npm ci there first).
#
#   CERTHUT_EMULATOR_PORT   port for the emulator (default 9397)
#   EMULATOR_REBUILD=1      rebuild the image from the latest emulator release
set -eu

here=$(cd "$(dirname "$0")" && pwd)
port=${CERTHUT_EMULATOR_PORT:-9397}
name=certhut-test-emulator-$port

docker info >/dev/null 2>&1 || {
    echo "Docker is not running (with Colima: colima start)" >&2
    exit 1
}

if [ -n "${EMULATOR_REBUILD:-}" ] || ! docker image inspect aws-emulator >/dev/null 2>&1; then
    # BuildKit sets TARGETARCH itself. Docker's legacy builder leaves it empty.
    case "$(docker info --format '{{.Architecture}}')" in
        aarch64 | arm64) arch=arm64 ;;
        *) arch=amd64 ;;
    esac
    docker build --pull --no-cache --build-arg TARGETARCH="$arch" -t aws-emulator "$here/emulator"
fi

docker network create aws-emulator >/dev/null 2>&1 || true
docker rm -f "$name" >/dev/null 2>&1 || true

# The emulator writes its certificate and credentials into a folder that is new
# for every run. In a folder where an earlier emulator was killed, as an
# interrupted run leaves it, the next one can fail to start. The folder is
# created here, or Docker creates it owned by root and the SDK cannot read it.
mkdir -p "$HOME/.aws/emulator"
rm -rf "$HOME/.aws/emulator/certhut-test-$port".*
files=$(mktemp -d "$HOME/.aws/emulator/certhut-test-$port.XXXXXX")
trap 'docker stop "$name" >/dev/null 2>&1 || true; rm -rf "$files"' EXIT

# The emulator writes its credentials and certificate into the mounted folder.
# On Linux it can only do that as the user who owns the folder. Docker Desktop
# and Colima map ownership themselves.
user=
if [ "$(uname -s)" = Linux ]; then
    user="--user $(id -u):$(id -g)"
fi

# Published on loopback only, with telemetry off. The idle timeout stops the
# container if this script is killed before it can.
docker run -d --rm --name "$name" $user \
    --network aws-emulator \
    --cap-drop ALL --security-opt no-new-privileges --read-only \
    -e EMULATOR_TELEMETRY=off \
    -p "127.0.0.1:$port:$port" \
    -v "$files:/home/emulator/.aws/emulator/$port" \
    aws-emulator -p "$port" --idle-timeout 900 >/dev/null

tries=0
until curl -sf --cacert "$files/ca.pem" "https://127.0.0.1:$port/__admin/health" >/dev/null 2>&1; do
    tries=$((tries + 1))
    if [ "$tries" -gt 60 ]; then
        echo "AWS Emulator did not become healthy:" >&2
        docker logs "$name" >&2
        exit 1
    fi
    sleep 1
done

# Point the SDK and the AWS CLI at the emulator, and keep real credentials out.
export AWS_ENDPOINT_URL="https://127.0.0.1:$port"
export AWS_SHARED_CREDENTIALS_FILE="$files/emulator_credentials"
export AWS_CONFIG_FILE="$files/config"
export AWS_CA_BUNDLE="$files/ca.pem"
export AWS_EC2_METADATA_DISABLED=true
export AWS_REGION=us-west-2
export AWS_DEFAULT_REGION=us-west-2
export AWS_PAGER=""
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE AWS_DEFAULT_PROFILE \
    AWS_WEB_IDENTITY_TOKEN_FILE AWS_ROLE_ARN AWS_ROLE_SESSION_NAME AWS_CONTAINER_CREDENTIALS_RELATIVE_URI \
    AWS_CONTAINER_CREDENTIALS_FULL_URI AWS_CONTAINER_AUTHORIZATION_TOKEN

cd "$here"
# One file at a time: both deploy the stack.
node --test --test-concurrency=1 emulator.test.js stack.test.js
