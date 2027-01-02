# certhut

A Lambda function (`src/`) that checks when the TLS certificate of a domain expires. A schedule invokes it once for each domain. It logs what it finds as one line of JSON, and a CloudWatch Logs metric filter turns that line into the `DaysLeft` metric, with one series for each host.

A check that fails (the host does not resolve, or its certificate has expired or is not trusted) fails the invocation and logs no result. It shows up as a Lambda error and as missing `DaysLeft` data, never as a low number.

## Deploying

`infra/` is an [AWS CDK](https://docs.aws.amazon.com/cdk/v2/guide/home.html) app that defines everything certhut runs on: the function with its role and log group, the schedule, the metric filter, and a CloudWatch dashboard of the days left for each host and of the function's invocations, errors and duration.

What is deployed is set in `infra/config.js`: the domains, how often they are checked, the function's settings and the names of things. The function's settings in it are assumptions, each marked as such.

    cd infra && npm ci
    npx cdk synth     # writes the CloudFormation template to cdk.out/, without AWS credentials
    npx cdk diff      # compares it with what is deployed
    npx cdk deploy

`cdk diff` and `cdk deploy` act on the account and region of your AWS credentials, which must have been bootstrapped for CDK once (`npx cdk bootstrap`).

The stack creates the function and its log group by name (the function's name is in `infra/config.js`). It does not take over ones that already exist under those names: CloudFormation fails the deployment instead.

## Tests

    (cd infra && npm ci && npm test)
    (cd test && npm ci && npm test)

In `infra/`, `npm test` checks the CloudFormation template that the CDK app produces. It needs only Node.js.

In `test/`, `npm test` runs two sets of tests:

- `cert-expiration.test.js` runs the certificate check in `src/cert-expiration.js` against local TLS servers, with certificates made for each run. It needs only Node.js, in a version that has `tls.setDefaultCACertificates` (tested with 24.14).
- `emulator.test.js` and `stack.test.js` run in [AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/), a local emulator of the AWS APIs. They deploy the stack of `infra/` there with the CDK CLI, so `infra/` needs its packages installed, and then use what it created: the function, its log group, the schedules, the metric filter and the dashboard. They need Docker, the AWS CLI and `zip`. A throwaway emulator container is started for the run and stopped afterwards. The first run builds the emulator's Docker image (about 2.3 GB). Run `EMULATOR_REBUILD=1 npm test` to rebuild it from the latest emulator release.

Function code in the emulator cannot reach hosts outside the emulator, so the emulator tests that need a successful check replace `cert-expiration.js` with `test/fake-cert-expiration.js`.

## Claude Code cloud sessions

`.claude/cloud/` sets up a [Claude Code cloud session](https://code.claude.com/docs/en/cloud-environments) to run the tests. Such a session has Docker installed. The scripts add the rest:

- `setup.sh` installs `zip` and the AWS CLI and builds the emulator's Docker image. It runs when the environment is first used, and the environment keeps what it left on disk for later sessions.
- `session-start.sh` starts the Docker daemon and installs the packages of `infra/` and `test/`. Where the session's Node.js lacks `tls.setDefaultCACertificates`, it switches the session to the Node.js 24 in `/opt/node24`. A hook in `.claude/settings.json` runs it when a session starts or resumes. Outside a cloud session it does nothing.

The environment is set up at claude.ai/code, not in this repository. It needs:

- Network access set to Limited with package managers allowed, and `downloads.aws.com` added to the allowed domains. The emulator's Dockerfile downloads the emulator from there.
- This setup script, which finds the clone and runs `setup.sh` from it:

        #!/bin/bash
        script=.claude/cloud/setup.sh
        [ -f "$script" ] || script=$(find / -xdev -path '*/.claude/cloud/setup.sh' -print -quit 2>/dev/null)
        exec bash "${script:?certhut is not cloned on this machine}"

To find out whether an environment works, start a session in it and ask Claude to follow `.claude/cloud/check.md`. It goes through what the two scripts did, checks the network and runs the tests, and reports what it found.
