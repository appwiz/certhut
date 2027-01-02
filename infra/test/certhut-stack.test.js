'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');

const { App, Duration } = require('aws-cdk-lib');
const { Template } = require('aws-cdk-lib/assertions');
const lambda = require('aws-cdk-lib/aws-lambda');
const logs = require('aws-cdk-lib/aws-logs');

const { CerthutStack } = require('../lib/certhut-stack');

// Deliberately not the values in config.js, nor any default.
const PROPS = {
    functionName: 'scanner-under-test',
    runtime: lambda.Runtime.NODEJS_22_X,
    memorySize: 256,
    timeout: Duration.seconds(7),
    logRetention: logs.RetentionDays.ONE_MONTH,
    domains: ['one.example', 'https://two.example:8443'],
    checkEvery: Duration.hours(6),
    metricNamespace: 'NamespaceUnderTest',
    dashboardName: 'dashboard-under-test',
    dashboardTimeRange: Duration.days(3),
};

function synth(props = PROPS) {
    const app = new App();
    const stack = new CerthutStack(app, 'Test', props);
    const template = Template.fromStack(stack);

    return { assembly: app.synth(), template };
}

function only(template, type) {
    const found = Object.entries(template.findResources(type));
    assert.equal(found.length, 1, `expected one ${type}, found ${found.length}`);
    const [[id, resource]] = found;

    return { id, properties: resource.Properties };
}

// The body is a CloudFormation join, because it refers to the function and the
// region. References are replaced by their logical ID.
function dashboardBody(template) {
    const body = only(template, 'AWS::CloudWatch::Dashboard').properties.DashboardBody;
    const text = body['Fn::Join'][1].map((part) => (typeof part === 'string' ? part : part.Ref)).join('');

    return JSON.parse(text);
}

// What a widget graphs. CloudWatch writes a metric as
// [namespace, metric, dimension, value, options] and a search as [options].
const seriesOf = (widget) => widget.properties.metrics;

describe('the function', () => {
    const { assembly, template } = synth();
    const fn = only(template, 'AWS::Lambda::Function');

    it('is named and sized by the props, and runs the handler in index.js', () => {
        assert.equal(fn.properties.FunctionName, 'scanner-under-test');
        assert.equal(fn.properties.Handler, 'index.handler');
        assert.equal(fn.properties.Runtime, 'nodejs22.x');
        assert.equal(fn.properties.MemorySize, 256);
        assert.equal(fn.properties.Timeout, 7);
    });

    it('is packaged as the .js files of src/ and nothing else', () => {
        // CDK stages the directory it will zip as asset.<hash>, and uploads it as <hash>.zip.
        const staged = path.join(assembly.directory, `asset.${path.basename(fn.properties.Code.S3Key, '.zip')}`);

        assert.deepEqual(fs.readdirSync(staged).sort(), ['cert-expiration.js', 'index.js']);
    });

    it('writes text-format logs to a log group that the stack owns', () => {
        const logGroup = only(template, 'AWS::Logs::LogGroup');

        assert.equal(logGroup.properties.LogGroupName, '/aws/lambda/scanner-under-test');
        assert.equal(logGroup.properties.RetentionInDays, 30);
        assert.deepEqual(fn.properties.LoggingConfig, { LogFormat: 'Text', LogGroup: { Ref: logGroup.id } });
    });

    it('may write to CloudWatch Logs', () => {
        const role = only(template, 'AWS::IAM::Role');

        assert.deepEqual(fn.properties.Role, { 'Fn::GetAtt': [role.id, 'Arn'] });
        assert.match(JSON.stringify(role.properties.ManagedPolicyArns), /service-role\/AWSLambdaBasicExecutionRole/);
    });
});

describe('the metric filter', () => {
    const { template } = synth();

    it('turns the daysLeft of each logged result into a DaysLeft datapoint for its host', () => {
        assert.deepEqual(only(template, 'AWS::Logs::MetricFilter').properties, {
            LogGroupName: { Ref: only(template, 'AWS::Logs::LogGroup').id },
            FilterPattern: '{ $.daysLeft = * }',
            MetricTransformations: [{
                MetricNamespace: 'NamespaceUnderTest',
                MetricName: 'DaysLeft',
                MetricValue: '$.daysLeft',
                Dimensions: [{ Key: 'host', Value: '$.host' }],
            }],
        });
    });
});

describe('the schedule', () => {
    const { template } = synth();
    const fn = only(template, 'AWS::Lambda::Function');
    const rules = Object.entries(template.findResources('AWS::Events::Rule'));

    it('invokes the function at the configured rate, once for each domain', () => {
        const schedules = rules.map(([, { Properties: rule }]) => ({
            state: rule.State,
            expression: rule.ScheduleExpression,
            targets: rule.Targets.map(({ Arn, Input }) => ({ Arn, event: JSON.parse(Input) })),
        }));

        assert.deepEqual(schedules, PROPS.domains.map((domain) => ({
            state: 'ENABLED',
            expression: 'rate(6 hours)',
            targets: [{ Arn: { 'Fn::GetAtt': [fn.id, 'Arn'] }, event: { domain } }],
        })));
    });

    it('is allowed to invoke the function', () => {
        const allowed = Object.values(template.findResources('AWS::Lambda::Permission'))
            .map(({ Properties: permission }) => permission)
            .filter(({ Action, Principal }) => Action === 'lambda:InvokeFunction' && Principal === 'events.amazonaws.com')
            .map(({ SourceArn }) => SourceArn);

        assert.deepEqual(allowed, rules.map(([id]) => ({ 'Fn::GetAtt': [id, 'Arn'] })));
    });

    it('refuses an empty domain list', () => {
        assert.throws(() => synth({ ...PROPS, domains: [] }), /at least one domain/);
    });
});

describe('the dashboard', () => {
    const { template } = synth();
    const fn = only(template, 'AWS::Lambda::Function');
    const body = dashboardBody(template);
    const { widgets } = body;
    const graphed = widgets.flatMap(seriesOf);

    it('has the configured name', () => {
        assert.equal(only(template, 'AWS::CloudWatch::Dashboard').properties.DashboardName, 'dashboard-under-test');
    });

    it('opens on the configured time range', () => {
        // CloudWatch writes the last three days as -P3D.
        assert.equal(body.start, '-P3D');
    });

    it('graphs the lowest days left of every host that the metric filter publishes, under its name', () => {
        const [{ MetricNamespace, MetricName, Dimensions: [{ Key }] }] =
            only(template, 'AWS::Logs::MetricFilter').properties.MetricTransformations;
        const searches = graphed.filter(([{ expression }]) => expression).map(([{ expression, label }]) => ({ expression, label }));

        assert.deepEqual(searches, [{
            expression: `SEARCH('{"${MetricNamespace}",${Key}} MetricName="${MetricName}"', 'Minimum')`,
            label: `\${PROP('Dim.${Key}')}`,
        }]);
    });

    it("graphs the function's invocations, errors and duration", () => {
        const ofFunction = graphed.filter(([namespace]) => namespace === 'AWS/Lambda');

        assert.deepEqual(ofFunction.map(([, metric]) => metric).sort(), ['Duration', 'Duration', 'Errors', 'Invocations']);
        for (const [, , dimension, value] of ofFunction) {
            assert.deepEqual([dimension, value], ['FunctionName', fn.id]);
        }
    });

    it('aggregates every graph over one check interval', () => {
        const periods = graphed.map((series) => series.at(-1).period);

        assert.deepEqual([...new Set(periods)], [6 * 60 * 60]);
    });

    it('keeps that period whatever time range is shown', () => {
        // Left to itself, CloudWatch picks a period to suit the time range.
        assert.equal(body.periodOverride, 'inherit');
    });

    it('marks the timeout on the duration graph', () => {
        const duration = widgets.find((widget) => seriesOf(widget).some(([, metric]) => metric === 'Duration'));

        assert.deepEqual(duration.properties.annotations.horizontal.map(({ value }) => value), [7000]);
    });
});
