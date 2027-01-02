'use strict';

const path = require('node:path');

const { Stack } = require('aws-cdk-lib');
const cloudwatch = require('aws-cdk-lib/aws-cloudwatch');
const events = require('aws-cdk-lib/aws-events');
const targets = require('aws-cdk-lib/aws-events-targets');
const lambda = require('aws-cdk-lib/aws-lambda');
const logs = require('aws-cdk-lib/aws-logs');

const SRC = path.join(__dirname, '..', '..', 'src');

// Everything certhut runs on: the function, the schedule that invokes it for
// each domain, the metric filter that turns its log line into the DaysLeft
// metric, and a dashboard. See config.js for the props.
class CerthutStack extends Stack {
    constructor(scope, id, props) {
        super(scope, id, props);

        const {
            functionName,
            runtime,
            memorySize,
            timeout,
            logRetention,
            domains,
            checkEvery,
            metricNamespace,
            dashboardName,
            dashboardTimeRange,
        } = props;

        if (domains.length === 0) {
            throw new Error('certhut needs at least one domain to check');
        }

        const logGroup = new logs.LogGroup(this, 'LogGroup', {
            logGroupName: `/aws/lambda/${functionName}`,
            retention: logRetention,
        });

        const fn = new lambda.Function(this, 'Function', {
            functionName,
            description: 'Logs when the TLS certificate of a domain expires',
            runtime,
            handler: 'index.handler',
            code: lambda.Code.fromAsset(SRC, { exclude: ['*', '!*.js'] }),
            memorySize,
            timeout,
            logGroup,
            // The metric filter reads the JSON that the handler logs. In JSON
            // format Lambda would wrap that line in an object of its own.
            loggingFormat: lambda.LoggingFormat.TEXT,
        });

        new logs.MetricFilter(this, 'DaysLeft', {
            logGroup,
            // FilterPattern.exists() would quote the asterisk.
            filterPattern: logs.FilterPattern.literal('{ $.daysLeft = * }'),
            metricNamespace,
            metricName: 'DaysLeft',
            metricValue: '$.daysLeft',
            dimensions: { host: '$.host' },
        });

        for (const domain of domains) {
            // One rule for each domain, so the ID has to carry the domain.
            new events.Rule(this, `Check ${domain}`, {
                description: `Checks the certificate of ${domain}`,
                schedule: events.Schedule.rate(checkEvery),
                targets: [new targets.LambdaFunction(fn, {
                    event: events.RuleTargetInput.fromObject({ domain }),
                })],
            });
        }

        // One datapoint for each check, so that the graphs are unbroken lines
        // while the checks succeed.
        const perCheck = { period: checkEvery };

        new cloudwatch.Dashboard(this, 'Dashboard', {
            dashboardName,
            defaultInterval: dashboardTimeRange,
            // Left to itself, CloudWatch picks a period to suit the time range
            // that is shown, in place of the one the graphs are given here.
            periodOverride: cloudwatch.PeriodOverride.INHERIT,
            widgets: [
                [new cloudwatch.GraphWidget({
                    title: 'Days until the certificate expires',
                    width: 24,
                    // A search, so that every host is graphed under the name
                    // the function reports for it, whatever that is. A failed
                    // check logs no result: it is a gap in the line and an
                    // error below, never a low number.
                    left: [new cloudwatch.SearchExpression({
                        ...perCheck,
                        expression: `SEARCH('{"${metricNamespace}",host} MetricName="DaysLeft"', 'Minimum')`,
                        label: "${PROP('Dim.host')}",
                    })],
                    leftYAxis: { min: 0, label: 'days', showUnits: false },
                })],
                [
                    new cloudwatch.GraphWidget({
                        title: 'Checks and failed checks',
                        width: 12,
                        left: [
                            fn.metricInvocations({ ...perCheck, statistic: cloudwatch.Stats.SUM }),
                            fn.metricErrors({ ...perCheck, statistic: cloudwatch.Stats.SUM }),
                        ],
                        leftYAxis: { min: 0, showUnits: false },
                    }),
                    new cloudwatch.GraphWidget({
                        title: 'Duration of a check',
                        width: 12,
                        left: [
                            fn.metricDuration({ ...perCheck, statistic: cloudwatch.Stats.AVERAGE }),
                            fn.metricDuration({ ...perCheck, statistic: cloudwatch.Stats.MAXIMUM }),
                        ],
                        leftYAxis: { min: 0 },
                        leftAnnotations: [{ value: timeout.toMilliseconds(), label: 'Timeout' }],
                    }),
                ],
            ],
        });
    }
}

module.exports = { CerthutStack };
