'use strict';

const { App } = require('aws-cdk-lib');

const config = require('../config');
const { CerthutStack } = require('../lib/certhut-stack');

// No env: the stack goes to the account and region of the credentials that
// deploy it, and synthesizing it needs neither.
new CerthutStack(new App(), 'Certhut', config);
