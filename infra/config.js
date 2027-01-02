'use strict';

const { Duration } = require('aws-cdk-lib');
const lambda = require('aws-cdk-lib/aws-lambda');
const logs = require('aws-cdk-lib/aws-logs');

// What `cdk deploy` deploys.
//
// The function name, the domains and the rate are those of the certhut that
// was set up by hand in 2021 and that this stack replaced. Nothing else about
// that one was recorded, so the other values are marked ASSUMED.
module.exports = {
    functionName: 'certhut-scanner',

    // Each is a hostname or an https URL, and is checked once every
    // `checkEvery`.
    domains: ['rohand.com'],
    checkEvery: Duration.hours(1),

    // ASSUMED. The runtime and the timeout are the ones that the tests in
    // test/ give their functions. The memory size is Lambda's default.
    runtime: lambda.Runtime.NODEJS_24_X,
    memorySize: 128,
    timeout: Duration.seconds(10),

    // How long the function's log lines are kept. The DaysLeft datapoints
    // made from them are metrics, which CloudWatch keeps for 15 months
    // whatever this is.
    logRetention: logs.RetentionDays.THREE_MONTHS,

    // ASSUMED. The days left are published as the metric DaysLeft in this
    // namespace, with the dimension `host`.
    metricNamespace: 'Certhut',

    // Not the name of the earlier dashboard, which was CertHut.
    dashboardName: 'certhut',

    // The time range that the dashboard shows when it is opened.
    dashboardTimeRange: Duration.hours(12),
};
