'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

const { CloudWatchClient } = require('@aws-sdk/client-cloudwatch');
const { CloudWatchLogsClient, FilterLogEventsCommand } = require('@aws-sdk/client-cloudwatch-logs');
const { AttachRolePolicyCommand, CreateRoleCommand, IAMClient } = require('@aws-sdk/client-iam');
const {
    CreateFunctionCommand,
    DeleteFunctionCommand,
    InvokeCommand,
    LambdaClient,
    waitUntilFunctionActiveV2,
} = require('@aws-sdk/client-lambda');
const { GetCallerIdentityCommand, STSClient } = require('@aws-sdk/client-sts');

// Every request to AWS Emulator runs in this account.
const EMULATOR_ACCOUNT = '000000000000';

// deploy.sh only uploads code, so the function's runtime is not recorded in
// this repository. Keep this in step with the deployed function.
const RUNTIME = 'nodejs24.x';

const ROLE = 'certhut-test-lambda';

// The clients are pinned to a loopback endpoint and trust only the emulator's
// own certificate authority, so none of them can complete a request to AWS.
function emulatorConfig() {
    const endpoint = process.env.AWS_ENDPOINT_URL;
    const caBundle = process.env.AWS_CA_BUNDLE;
    assert.ok(
        endpoint && caBundle,
        'AWS_ENDPOINT_URL and AWS_CA_BUNDLE are not set. Run the tests with `npm test`, which starts an emulator and sets them.'
    );
    assert.match(
        new URL(endpoint).hostname,
        /^(127\.0\.0\.1|localhost)$/,
        `AWS_ENDPOINT_URL must point at an emulator on this machine, got ${endpoint}`
    );

    return {
        endpoint,
        region: process.env.AWS_REGION || 'us-west-2',
        requestHandler: { httpsAgent: new https.Agent({ ca: fs.readFileSync(caBundle) }) },
    };
}

const config = emulatorConfig();
const cloudwatch = new CloudWatchClient(config);
const iam = new IAMClient(config);
const lambda = new LambdaClient(config);
const logs = new CloudWatchLogsClient(config);
const sts = new STSClient(config);

async function assertEmulator() {
    const { Account } = await sts.send(new GetCallerIdentityCommand({}));
    assert.equal(Account, EMULATOR_ACCOUNT, 'these tests only run against AWS Emulator');
}

// deploy.sh calls the AWS CLI, a separate program that reads the same
// environment. Check where it points before letting the script deploy.
function assertCliUsesEmulator() {
    const account = execFileSync(
        'aws',
        ['sts', 'get-caller-identity', '--query', 'Account', '--output', 'text'],
        { encoding: 'utf8' }
    ).trim();
    assert.equal(account, EMULATOR_ACCOUNT, 'the AWS CLI is not pointed at AWS Emulator');
}

async function eventually(what, check, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await check();
        if (value) {
            return value;
        }
        assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
        await sleep(250);
    }
}

async function ignoreMissing(request) {
    try {
        return await request;
    } catch (err) {
        if (err.name !== 'ResourceNotFoundException') {
            throw err;
        }
    }
}

// Builds a deployment package from a map of path inside the package to content.
function zipOf(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'certhut-test-'));
    try {
        for (const [name, content] of Object.entries(files)) {
            const file = path.join(dir, 'package', name);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, content);
        }
        execFileSync('zip', ['-qr', '../package.zip', '.'], { cwd: path.join(dir, 'package') });
        return fs.readFileSync(path.join(dir, 'package.zip'));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

// Lambda delivers a function's output to CloudWatch Logs only when the
// function's role allows it, in the emulator as on AWS.
async function lambdaRole() {
    try {
        await iam.send(new CreateRoleCommand({
            RoleName: ROLE,
            AssumeRolePolicyDocument: JSON.stringify({
                Version: '2012-10-17',
                Statement: [{
                    Effect: 'Allow',
                    Principal: { Service: 'lambda.amazonaws.com' },
                    Action: 'sts:AssumeRole',
                }],
            }),
        }));
    } catch (err) {
        if (!err.name.startsWith('EntityAlreadyExists')) {
            throw err;
        }
    }
    await iam.send(new AttachRolePolicyCommand({
        RoleName: ROLE,
        PolicyArn: 'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole',
    }));

    return `arn:aws:iam::${EMULATOR_ACCOUNT}:role/${ROLE}`;
}

// Replaces any function of the same name left by an earlier run.
async function createFunction({ name, zip, environment }) {
    await ignoreMissing(lambda.send(new DeleteFunctionCommand({ FunctionName: name })));
    const created = await lambda.send(new CreateFunctionCommand({
        FunctionName: name,
        Runtime: RUNTIME,
        Handler: 'index.handler',
        Role: await lambdaRole(),
        Code: { ZipFile: zip },
        Timeout: 10,
        Environment: environment && { Variables: environment },
    }));
    await waitUntilFunctionActiveV2(
        { client: lambda, maxWaitTime: 60, minDelay: 0.25, maxDelay: 1 },
        { FunctionName: name }
    );

    return created;
}

// In Lambda's text log format each console call becomes
// "<timestamp>\t<request id>\t<level>\t<text>". The START, END and REPORT
// lines that Lambda adds do not have that shape and are dropped.
function functionOutput(messages) {
    return messages
        .map((message) => /^\S+Z\t[0-9a-f-]+\t([A-Z]+)\t(.*)$/s.exec(message.trimEnd()))
        .filter(Boolean)
        .map(([, level, text]) => ({ level, text }));
}

async function invoke(functionName, event) {
    const response = await lambda.send(new InvokeCommand({
        FunctionName: functionName,
        Payload: JSON.stringify(event),
        LogType: 'Tail',
    }));

    return {
        requestId: response.$metadata.requestId,
        functionError: response.FunctionError,
        payload: JSON.parse(Buffer.from(response.Payload).toString()),
        output: functionOutput(Buffer.from(response.LogResult, 'base64').toString().split('\n')),
    };
}

// What one invocation wrote, as delivered to the function's log group.
// Delivery is asynchronous, so this waits for the request's END line.
async function functionOutputInLogs(logGroupName, requestId) {
    const messages = await eventually(`the logs of request ${requestId} in ${logGroupName}`, async () => {
        const found = [];
        let nextToken;
        do {
            const page = await ignoreMissing(
                logs.send(new FilterLogEventsCommand({ logGroupName, nextToken }))
            ) || {};
            found.push(...(page.events || []).map((event) => event.message));
            nextToken = page.nextToken;
        } while (nextToken);

        const ofRequest = found.filter((message) => message.includes(requestId));
        return ofRequest.some((message) => message.startsWith('END ')) && ofRequest;
    });

    return functionOutput(messages);
}

module.exports = {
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
};
