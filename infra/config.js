'use strict';

const { Duration } = require('aws-cdk-lib');
const lambda = require('aws-cdk-lib/aws-lambda');
const logs = require('aws-cdk-lib/aws-logs');

// What `cdk deploy` deploys.
//
// Only the function name is known to match what runs today. The repository
// never recorded the rest, so every other value is marked EXAMPLE or ASSUMED.
// Check each of them against the deployed function before the first
// deployment.
module.exports = {
    // The function that exists today.
    functionName: 'certhut-scanner',

    // EXAMPLE. Reserved names in place of the real domains. Each is a
    // hostname or an https URL, and is checked once every `checkEvery`.
    domains: ['example.com', 'example.org'],
    checkEvery: Duration.days(1),

    // ASSUMED. The runtime and the timeout are the ones that the tests in
    // test/ give their functions. The memory size is Lambda's default.
    runtime: lambda.Runtime.NODEJS_24_X,
    memorySize: 128,
    timeout: Duration.seconds(10),

    // ASSUMED. A log group that Lambda creates by itself never expires.
    logRetention: logs.RetentionDays.INFINITE,

    // ASSUMED. The days left are published as the metric DaysLeft in this
    // namespace, with the dimension `host`.
    metricNamespace: 'Certhut',

    // ASSUMED to be unused: no dashboard is known to exist.
    dashboardName: 'certhut',
};
