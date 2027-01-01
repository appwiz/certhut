'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { before, describe, it } = require('node:test');

const {
    GetDashboardCommand,
    GetMetricDataCommand,
    GetMetricStatisticsCommand,
} = require('@aws-sdk/client-cloudwatch');
const { CreateLogStreamCommand, PutLogEventsCommand } = require('@aws-sdk/client-cloudwatch-logs');
const { GetFunctionConfigurationCommand } = require('@aws-sdk/client-lambda');

const { deploy } = require('./cdk');
const {
    assertEmulator,
    cloudwatch,
    eventually,
    functionOutputInLogs,
    invoke,
    lambda,
    logs,
} = require('./helpers');

// What `cdk deploy` deploys. Loaded after ./cdk, which says what to do when
// infra/ has no packages installed.
const config = require('../infra/config');

const FUNCTION = config.functionName;
const LOG_GROUP = `/aws/lambda/${FUNCTION}`;

// The tests have no SDK client for EventBridge, so they ask the AWS CLI.
// The deployment has already checked that it points at the emulator.
function eventBridge(...args) {
    return JSON.parse(execFileSync('aws', ['events', ...args, '--output', 'json'], { encoding: 'utf8' }));
}

function secondsOf(rate) {
    const [, count, unit] = /^rate\((\d+) (minute|hour|day)s?\)$/.exec(rate);
    return count * { minute: 60, hour: 60 * 60, day: 24 * 60 * 60 }[unit];
}

// What the dashboard graphs. CloudWatch writes a metric as
// [namespace, metric, dimension, value, { stat, period, ... }] and a search
// as [{ expression, label, period }].
async function dashboardSeries() {
    const { DashboardBody } = await cloudwatch.send(new GetDashboardCommand({ DashboardName: config.dashboardName }));
    return JSON.parse(DashboardBody).widgets.flatMap((widget) => widget.properties.metrics);
}

// The value of a series in the last few minutes, by the statistic it is graphed with.
async function valueOf([namespace, metric, dimension, value, { stat = 'Average' } = {}]) {
    const { Datapoints } = await eventually(`a ${namespace} ${metric} datapoint for ${value}`, async () => {
        const found = await cloudwatch.send(new GetMetricStatisticsCommand({
            Namespace: namespace,
            MetricName: metric,
            Dimensions: [{ Name: dimension, Value: value }],
            StartTime: new Date(Date.now() - 15 * 60 * 1000),
            EndTime: new Date(Date.now() + 5 * 60 * 1000),
            Period: 60,
            Statistics: [stat],
        }));
        return found.Datapoints.length > 0 && found;
    });

    return Datapoints[0][stat];
}

before(assertEmulator);

describe('the stack in infra/, deployed by the CDK CLI', { timeout: 120_000 }, () => {
    let deployed;
    let rules;

    before(async () => {
        deploy();
        deployed = await lambda.send(new GetFunctionConfigurationCommand({ FunctionName: FUNCTION }));

        const { RuleNames } = eventBridge('list-rule-names-by-target', '--target-arn', deployed.FunctionArn);
        rules = RuleNames.map((name) => ({
            ...eventBridge('describe-rule', '--name', name),
            ...eventBridge('list-targets-by-rule', '--rule', name),
        }));
    }, { timeout: 300_000 });

    it('creates the function that infra/config.js describes', () => {
        assert.equal(deployed.Handler, 'index.handler');
        assert.equal(deployed.Runtime, config.runtime.name);
        assert.equal(deployed.MemorySize, config.memorySize);
        assert.equal(deployed.Timeout, config.timeout.toSeconds());
        assert.deepEqual(deployed.LoggingConfig, { LogFormat: 'Text', LogGroup: LOG_GROUP });
    });

    it("delivers the function's output to the log group of the stack", async () => {
        const result = await invoke(FUNCTION, {});
        const output = await functionOutputInLogs(LOG_GROUP, result.requestId);

        assert.deepEqual(output.map(({ level }) => level), ['ERROR']);
    });

    it('schedules a check of each configured domain, at the configured rate', () => {
        const schedules = rules.map(({ State, ScheduleExpression, Targets }) => ({
            state: State,
            seconds: secondsOf(ScheduleExpression),
            events: Targets.map(({ Input }) => JSON.parse(Input)),
        }));
        const inOrder = (a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b));

        assert.deepEqual(schedules.sort(inOrder), config.domains
            .map((domain) => ({ state: 'ENABLED', seconds: config.checkEvery.toSeconds(), events: [{ domain }] }))
            .sort(inOrder));
    });

    // The emulator runs a rate schedule for the first time a few seconds
    // after it is created.
    it('has already run each schedule once', async () => {
        for (const { Name } of rules) {
            assert.ok(await valueOf(['AWS/Events', 'Invocations', 'RuleName', Name, { stat: 'Sum' }]) >= 1);
        }
    });

    it('graphs the days left of every host that logs a result, under its name', async () => {
        // Function code in the emulator cannot complete a check, and the
        // emulator's filters do not match a line that carries Lambda's prefix.
        // So results are written to the function's log group as the bare JSON
        // that the handler logs.
        const results = [
            { host: 'first.example', port: 443, valid_to: '2021-06-15T08:18:58.000Z', daysLeft: 55, fingerprint: 'DF:E2' },
            { host: 'Second.Example', port: 8443, valid_to: '2021-04-28T08:18:58.000Z', daysLeft: 7, fingerprint: 'DF:E2' },
        ];
        const logStreamName = `certhut-test-${Date.now().toString(36)}`;
        await logs.send(new CreateLogStreamCommand({ logGroupName: LOG_GROUP, logStreamName }));
        await logs.send(new PutLogEventsCommand({
            logGroupName: LOG_GROUP,
            logStreamName,
            logEvents: results.map((result) => ({ timestamp: Date.now(), message: JSON.stringify(result) })),
        }));

        // The graph is a search, so CloudWatch is asked what the search finds.
        const [search] = (await dashboardSeries()).map(([options]) => options).filter(({ expression }) => expression);
        const found = await eventually('a DaysLeft series for each host', async () => {
            const { MetricDataResults } = await cloudwatch.send(new GetMetricDataCommand({
                MetricDataQueries: [{ Id: 'search', Expression: search.expression, Label: search.label, Period: search.period }],
                StartTime: new Date(Date.now() - 2 * search.period * 1000),
                EndTime: new Date(Date.now() + 5 * 60 * 1000),
            }));
            return MetricDataResults.length >= results.length && MetricDataResults;
        });

        assert.deepEqual(
            Object.fromEntries(found.map(({ Label, Values }) => [Label, Values])),
            { 'first.example': [55], 'Second.Example': [7] }
        );
    });

    it("graphs the function's invocations, errors and duration", async () => {
        // An invocation that fails, so that every one of them has data.
        await invoke(FUNCTION, {});

        const graphed = (await dashboardSeries()).filter(([namespace]) => namespace === 'AWS/Lambda');
        for (const series of graphed) {
            assert.equal(typeof await valueOf(series), 'number');
        }

        assert.deepEqual(graphed.map(([, metric, dimension, value]) => [metric, dimension, value]).sort(), [
            ['Duration', 'FunctionName', FUNCTION],
            ['Duration', 'FunctionName', FUNCTION],
            ['Errors', 'FunctionName', FUNCTION],
            ['Invocations', 'FunctionName', FUNCTION],
        ]);
    });
});
