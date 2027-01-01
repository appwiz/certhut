# certhut

A Lambda function (`src/`) that checks when the TLS certificate of a domain expires. A schedule invokes it once for each domain. It logs what it finds as one line of JSON, and a CloudWatch Logs metric filter turns that line into the `DaysLeft` metric, with one series for each host.

A check that fails (the host does not resolve, or its certificate has expired or is not trusted) fails the invocation and logs no result. It shows up as a Lambda error and as missing `DaysLeft` data, never as a low number.

## Deploying

`infra/` is an [AWS CDK](https://docs.aws.amazon.com/cdk/v2/guide/home.html) app that defines everything certhut runs on: the function with its role and log group, the schedule, the metric filter, and a CloudWatch dashboard of the days left for each host and of the function's invocations, errors and duration.

What is deployed is set in `infra/config.js`: the domains, how often they are checked, the function's settings and the names of things. The domains and the rate in it are examples, and most other values are assumptions, each marked as such. Check them before the first deployment.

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
