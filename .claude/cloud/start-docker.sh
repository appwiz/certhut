#!/bin/bash
# Starts the Docker daemon unless it is already running, and waits until it
# answers. A cloud session has Docker installed, but a daemon started in one
# session is not there in the next.
set -u

docker info >/dev/null 2>&1 && exit 0

if ! command -v dockerd >/dev/null 2>&1; then
    echo "dockerd is not installed" >&2
    exit 1
fi

# In a session of its own, so it outlives the script that started it.
log=/tmp/dockerd.log
if command -v setsid >/dev/null 2>&1; then
    setsid dockerd >"$log" 2>&1 </dev/null &
else
    nohup dockerd >"$log" 2>&1 </dev/null &
fi

tries=0
until docker info >/dev/null 2>&1; do
    tries=$((tries + 1))
    if [ "$tries" -gt 30 ]; then
        echo "the Docker daemon did not start, see $log" >&2
        exit 1
    fi
    sleep 1
done
