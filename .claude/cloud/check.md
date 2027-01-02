# Checking a cloud environment

For Claude, in a Claude Code cloud session on this repository. Follow this when asked to check the environment.

The scripts in this folder were tested in a container that stood in for a cloud session, not in a real one. Three things could not be tested there, and this check is how they get tested:

1. Can Docker pull an image, and download during a build, through a cloud session's network proxy?
2. Does `setup.sh` finish within the roughly five minutes after which an environment is not cached?
3. Does the environment's setup script find the clone?

`README.md`, under "Claude Code cloud sessions", says how the environment should have been set up and what `setup.sh` and `session-start.sh` do.

Run the steps in order, from the root of the repository, and keep the output of every command: the report needs it. A step that fails does not end the check, so carry on with the steps that do not depend on it. Change nothing in the repository. Do not install anything or start Docker by hand to get a step to pass, because the point is to see what the scripts did by themselves. If a later step cannot run without such a workaround, say in the report what you did.

## 1. The session

    echo "remote=$CLAUDE_CODE_REMOTE user=$(id -un) arch=$(uname -m) cwd=$PWD project=$CLAUDE_PROJECT_DIR"
    date -u -d "$(uptime -s)" +"booted %FT%TZ"
    check-tools

Expect `remote=true`. `check-tools` is a cloud session's own list of what it has installed.

## 2. What setup.sh did

    cat /var/log/certhut-setup.log
    date -u -r /var/log/certhut-setup.log +"setup log written %FT%TZ"
    command -v aws zip && aws --version

The log starts with a `certhut setup: started` line, which says where the script started and where it found the clone, and ends with `certhut setup: finished after <seconds>s`.

- No log: the environment's setup script did not run, or did not find the clone.
- No `finished` line: it stopped part of the way, and the last lines say where.
- More than about 300 seconds: the environment is probably not cached, and every session runs setup again.
- `built the emulator's image` answers question 1 with yes: the base image was pulled and the emulator was downloaded inside the build.
- A log written before the session booted came with the environment's cache, so setup ran in an earlier session. Every session but an environment's first should show that.

## 3. What the hook did

The hook's output is at the start of this session, in lines that begin with `certhut:`. Quote them.

    cat /tmp/certhut-session-start.log
    docker info --format 'server {{.ServerVersion}}, storage {{.Driver}}'
    docker image ls aws-emulator
    ls infra/node_modules/.package-lock.json test/node_modules/.package-lock.json
    node --version
    node -e 'console.log(typeof require("node:tls").setDefaultCACertificates)'

Expect the daemon to answer, the image to be listed, both files to exist, and `function` from the last command. If the daemon does not answer, `/tmp/dockerd.log` says why.

## 4. The network

    env | grep -i '_proxy=' | sed 's/=.*//'
    curl -sS -o /dev/null -w '%{http_code}\n' -I "https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS/latest/aws-emulator-$(uname -m).rpm"
    docker pull public.ecr.aws/amazonlinux/amazonlinux:2023-minimal
    docker info --format 'daemon proxy: http={{.HTTPProxy}} https={{.HTTPSProxy}}'

The first command prints the names of the proxy variables and not their values. Keep it that way in the report: a proxy address can hold a credential.

Expect `200` from curl and a finished pull. A `403`, or curl's `CONNECT tunnel failed, response 403`, means that the host is not among the environment's allowed domains: name the host. If curl works and the pull does not, the Docker daemon is probably not using the proxy, and its own error says more.

## 5. The tests

    (cd infra && npm test)
    (cd test && npm test)

In `test/` the certificate tests run first and the emulator suite after them. The suite builds the image first if step 3 did not find it. No test should fail. One test of the emulator suite is a todo.

## The report

Start with a table that has a row for each step: what was expected, what happened, and pass or fail.

Then, for each failure, give the command, its output as it was, the cause if the output shows one (say so when it is a guess), and the change that would fix it. That change is either to a script in this folder or to the environment's settings at claude.ai/code, which only the person can change.

Then answer the three questions at the top, each with the line of output that answers it.

The cache can only be seen working in a later session of the same environment. Say whether this was a first run (the setup log was written after the session booted) or a later one. After a first run, ask for the check to be run once more in a new session.
