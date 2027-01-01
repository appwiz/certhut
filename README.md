# certhut

## Tests

    cd test && npm ci && npm test

`npm test` runs two sets of tests:

- `cert-expiration.test.js` runs the certificate check in `src/cert-expiration.js` against local TLS servers, with certificates made for each run. It needs only Node.js, in a version that has `tls.setDefaultCACertificates` (tested with 24.14).
- `emulator.test.js` runs the function in [AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/), a local emulator of the AWS APIs. It needs Docker, the AWS CLI and `zip`. A throwaway emulator container is started for the run and stopped afterwards. The first run builds the emulator's Docker image (about 2.3 GB). Run `EMULATOR_REBUILD=1 npm test` to rebuild it from the latest emulator release.

Function code in the emulator cannot reach hosts outside the emulator, so the emulator tests that need a successful check replace `cert-expiration.js` with `test/fake-cert-expiration.js`.
