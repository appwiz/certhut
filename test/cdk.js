'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { assertCliUsesEmulator } = require('./helpers');

const INFRA = path.join(__dirname, '..', 'infra');
const CLI = path.join(INFRA, 'node_modules', '.bin', 'cdk');

assert.ok(fs.existsSync(CLI), 'the CDK CLI is not installed. Run `npm ci` in infra/ first.');

// Every request to AWS Emulator runs in this account.
const EMULATOR_ACCOUNT = '000000000000';

// Runs the CDK CLI of infra/ against the emulator. It is a separate program
// that finds AWS through the environment, as the AWS CLI does. Its notices
// and its telemetry are off: a test run talks to the emulator only.
function cdk(...args) {
    assertCliUsesEmulator();

    try {
        return execFileSync(CLI, [...args, '--no-notices'], {
            cwd: INFRA,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            // A test hook's own timeout cannot interrupt a synchronous call.
            timeout: 180_000,
            env: { ...process.env, CDK_DISABLE_CLI_TELEMETRY: 'true' },
        });
    } catch (err) {
        throw new Error(`cdk ${args.join(' ')} failed:\n${err.stdout}${err.stderr}`);
    }
}

// Deploys the stack of infra/ the way `cdk deploy` does.
function deploy() {
    // An emulator starts empty, so it is bootstrapped every time. Given an
    // account, the CDK CLI refuses credentials that belong to any other.
    cdk('bootstrap', `aws://${EMULATOR_ACCOUNT}/${process.env.AWS_REGION || 'us-west-2'}`);
    cdk('deploy', '--require-approval', 'never');
}

module.exports = { deploy };
