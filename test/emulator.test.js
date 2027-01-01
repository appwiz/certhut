'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { before, describe, it } = require('node:test');

const { GetMetricStatisticsCommand } = require('@aws-sdk/client-cloudwatch');
const {
    CreateLogGroupCommand,
    CreateLogStreamCommand,
    DeleteLogGroupCommand,
    PutLogEventsCommand,
    PutMetricFilterCommand,
} = require('@aws-sdk/client-cloudwatch-logs');
const { GetFunctionConfigurationCommand, waitUntilFunctionUpdatedV2 } = require('@aws-sdk/client-lambda');

const {
    assertCliUsesEmulator,
    assertEmulator,
    cloudwatch,
    createFunction,
    eventually,
    functionOutputInLogs,
    ignoreMissing,
    invoke,
    lambda,
    logs,
    zipOf,
} = require('./helpers');

const SRC = path.join(__dirname, '..', 'src');

// The comment in src/index.js says a CloudWatch Logs metric filter turns the
// handler's log line into metrics. That filter is not defined in this
// repository. This is the form these tests assume: the days left, per host.
// The namespace is new for each run, so that datapoints from earlier runs
// against the same emulator do not count.
const DAYS_LEFT_FILTER = {
    filterName: 'certhut-days-left',
    filterPattern: '{ $.daysLeft = * }',
    metricTransformations: [{
        metricNamespace: `certhut-test-${Date.now().toString(36)}`,
        metricName: 'DaysLeft',
        metricValue: '$.daysLeft',
        dimensions: { host: '$.host' },
    }],
};

// The handler's only console.log is the certificate details, at INFO level.
// Errors that fail an invocation are logged by the runtime at ERROR level.
const infoLines = (output) => output.filter(({ level }) => level === 'INFO').map(({ text }) => text);

before(assertEmulator);

describe('src/ deployed by deploy.sh', { timeout: 60_000 }, () => {
    // The function name is fixed in deploy.sh.
    const FUNCTION = 'certhut-scanner';
    let placeholder;
    let deploy;
    let deployed;

    before(async () => {
        assertCliUsesEmulator();

        // deploy.sh updates a function that already exists.
        placeholder = await createFunction({
            name: FUNCTION,
            zip: zipOf({ 'index.js': 'exports.handler = async () => "placeholder";\n' }),
        });
        deploy = spawnSync('sh', ['deploy.sh'], {
            cwd: SRC,
            encoding: 'utf8',
            stdio: ['ignore', 'ignore', 'pipe'],
        });
        await waitUntilFunctionUpdatedV2(
            { client: lambda, maxWaitTime: 60, minDelay: 0.25, maxDelay: 1 },
            { FunctionName: FUNCTION }
        );
        deployed = await lambda.send(new GetFunctionConfigurationCommand({ FunctionName: FUNCTION }));
    }, { timeout: 120_000 });

    it('replaces the function code and removes its zip', () => {
        assert.equal(deploy.status, 0, deploy.stderr);
        assert.notEqual(deployed.CodeSha256, placeholder.CodeSha256);
        assert.equal(fs.existsSync(path.join(SRC, 'certhut-function.zip')), false);
    });

    it('fails the invocation when the domain does not resolve, and logs no certificate details', async () => {
        const result = await invoke(FUNCTION, { domain: 'does-not-exist.invalid' });

        assert.equal(result.functionError, 'Unhandled');
        // The error is raised by cert-expiration.js, so deploy.sh packaged it
        // next to the handler.
        assert.equal(result.payload.errorType, 'CHECK_CERT_EXPIRATION_COMM');
        assert.match(result.payload.errorMessage, /ENOTFOUND/);
        // No details line means no datapoint: a failed check is missing data.
        assert.deepEqual(infoLines(result.output), []);
    });

    it('fails the invocation when the event has no domain', async () => {
        const result = await invoke(FUNCTION, {});

        assert.equal(result.functionError, 'Unhandled');
        assert.equal(result.payload.errorType, 'CHECK_CERT_EXPIRATION_URL_PARSE');
        assert.deepEqual(infoLines(result.output), []);
    });
});

describe('the handler in Lambda, with the certificate lookup replaced', { timeout: 60_000 }, () => {
    const FUNCTION = 'certhut-scanner-fake-lookup';

    // The sample result in the comment in src/index.js.
    const DOMAIN = 'healthy.example';
    const CERT = {
        valid_to: '2021-06-15T08:18:58.000Z',
        daysLeft: 55,
        fingerprint: 'DF:E2:07:0C:79:E7:FF:36:A9:25:FF:A3:27:FF:E3:DE:EC:F8:F9:C2',
    };

    let result;
    let logged;

    before(async () => {
        await createFunction({
            name: FUNCTION,
            zip: zipOf({
                'index.js': fs.readFileSync(path.join(SRC, 'index.js')),
                'cert-expiration.js': fs.readFileSync(path.join(__dirname, 'fake-cert-expiration.js')),
            }),
            environment: { CERTHUT_TEST_CERTS: JSON.stringify({ [DOMAIN]: CERT }) },
        });

        result = await invoke(FUNCTION, { domain: DOMAIN });
        logged = infoLines(await functionOutputInLogs(`/aws/lambda/${FUNCTION}`, result.requestId));
    }, { timeout: 120_000 });

    it('returns the domain it was asked to check', () => {
        assert.equal(result.functionError, undefined);
        assert.equal(result.payload, DOMAIN);
    });

    it('writes the certificate details to its log group as one line of JSON', () => {
        assert.deepEqual(logged.map((line) => JSON.parse(line)), [{ host: DOMAIN, port: 443, ...CERT }]);
    });

    it("that line becomes a DaysLeft datapoint for the host once Lambda's prefix is removed", async () => {
        const logGroupName = '/certhut-test/replayed';
        await ignoreMissing(logs.send(new DeleteLogGroupCommand({ logGroupName })));
        await logs.send(new CreateLogGroupCommand({ logGroupName }));
        await logs.send(new PutMetricFilterCommand({ logGroupName, ...DAYS_LEFT_FILTER }));
        await logs.send(new CreateLogStreamCommand({ logGroupName, logStreamName: 'replay' }));
        await logs.send(new PutLogEventsCommand({
            logGroupName,
            logStreamName: 'replay',
            logEvents: [{ timestamp: Date.now(), message: logged[0] }],
        }));

        const [{ metricNamespace, metricName }] = DAYS_LEFT_FILTER.metricTransformations;
        const datapoint = await eventually(`a ${metricName} datapoint for ${DOMAIN}`, async () => {
            const { Datapoints } = await cloudwatch.send(new GetMetricStatisticsCommand({
                Namespace: metricNamespace,
                MetricName: metricName,
                Dimensions: [{ Name: 'host', Value: DOMAIN }],
                StartTime: new Date(Date.now() - 15 * 60 * 1000),
                EndTime: new Date(Date.now() + 5 * 60 * 1000),
                Period: 60,
                Statistics: ['Maximum', 'SampleCount'],
            }));
            return Datapoints[0];
        });

        assert.equal(datapoint.Maximum, CERT.daysLeft);
        assert.equal(datapoint.SampleCount, 1);
    });

    // The setup the comment in src/index.js describes has the filter on the
    // function's own log group, where every line carries Lambda's text-format
    // prefix. In AWS Emulator 1.0.1534 a JSON filter pattern does not match
    // such a line, so that step cannot be tested here and the test above
    // replays the line without its prefix instead.
    it.todo('an invocation produces the DaysLeft datapoint through a filter on the function\'s own log group');
});
