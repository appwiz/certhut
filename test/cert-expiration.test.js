'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { after, before, describe, it } = require('node:test');
const tls = require('node:tls');

const checkCertExpiration = require('../src/cert-expiration');
const { issue, serve } = require('./tls-fixtures');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// Certificates carry their dates in whole seconds.
const fromNow = (ms) => new Date(Math.floor((Date.now() + ms) / 1000) * 1000);

describe('checking a certificate over TLS', () => {
    const servers = [];
    // Well past the half day, so that rounding to the nearest day would give 31.
    const expiry = fromNow(30 * DAY + 18 * HOUR);
    let authority;
    let healthy;

    async function serverWith(certificate) {
        const server = await serve(certificate);
        servers.push(server);
        return server;
    }

    before(async () => {
        authority = issue({ name: 'certhut test authority', notBefore: fromNow(-DAY), notAfter: fromNow(365 * DAY) });
        // Trust the test authority the way the runtime trusts public ones.
        tls.setDefaultCACertificates([...tls.getCACertificates('default'), authority.pem]);

        healthy = await serverWith(
            issue({ name: 'localhost', notBefore: fromNow(-DAY), notAfter: expiry, issuer: authority })
        );
    });

    after(() => servers.forEach((server) => server.close()));

    it('reports the host, port, expiry time, whole days left and issuer fingerprint', async () => {
        const details = await checkCertExpiration(`https://localhost:${healthy.port}`);

        assert.deepEqual(details, {
            host: 'localhost',
            port: healthy.port,
            valid_to: expiry.toJSON(),
            daysLeft: 30,
            fingerprint: new crypto.X509Certificate(authority.pem).fingerprint,
        });
    });

    // The error names are the ones the check-cert-expiration package used.
    // Lambda reports them as the errorType of a failed invocation.
    it('rejects a target that is not https', async () => {
        await assert.rejects(checkCertExpiration(`http://localhost:${healthy.port}`), {
            name: 'CHECK_CERT_EXPIRATION_BAD_PROTOCOL',
        });
    });

    it('rejects a missing target, saying what it expected', async () => {
        await assert.rejects(checkCertExpiration(undefined), {
            name: 'CHECK_CERT_EXPIRATION_URL_PARSE',
            message: /hostname or an https URL/,
        });
    });

    it('rejects a certificate that has expired', async () => {
        const { port } = await serverWith(
            issue({ name: 'localhost', notBefore: fromNow(-2 * DAY), notAfter: fromNow(-DAY), issuer: authority })
        );

        await assert.rejects(checkCertExpiration(`https://localhost:${port}`), {
            name: 'CHECK_CERT_EXPIRATION_COMM',
            code: 'CERT_HAS_EXPIRED',
        });
    });

    it('rejects a certificate from an authority the runtime does not trust', async () => {
        const stranger = issue({ name: 'unknown authority', notBefore: fromNow(-DAY), notAfter: fromNow(365 * DAY) });
        const { port } = await serverWith(
            issue({ name: 'localhost', notBefore: fromNow(-DAY), notAfter: expiry, issuer: stranger })
        );

        await assert.rejects(checkCertExpiration(`https://localhost:${port}`), {
            name: 'CHECK_CERT_EXPIRATION_COMM',
            code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
        });
    });
});

// Port 443 cannot be served from a test. These replace the connection with one
// that succeeds, and look at where it was made and which host is reported.
describe('reading the target', () => {
    const CERTIFICATE = { valid_to: 'Jun 15 08:18:58 2031 GMT', issuerCertificate: { fingerprint: 'AA:BB' } };
    const toExampleCom = { host: 'example.com', port: 443, servername: 'example.com' };

    const cases = [
        {
            why: 'a bare hostname is checked on port 443',
            target: 'example.com',
            connectsTo: toExampleCom,
            reports: 'example.com',
        },
        {
            why: 'space around the target is ignored',
            target: ' example.com ',
            connectsTo: toExampleCom,
            reports: 'example.com',
        },
        {
            why: 'a scheme further into the target is not taken for its own',
            target: 'example.com/?next=http://other.example',
            connectsTo: toExampleCom,
            reports: 'example.com',
        },
        {
            why: 'an https URL is checked on the port it names',
            target: 'https://example.com:8443/status',
            connectsTo: { host: 'example.com', port: 8443, servername: 'example.com' },
            reports: 'example.com',
        },
        {
            why: 'port 0 is not replaced by 443',
            target: 'https://example.com:0',
            connectsTo: { host: 'example.com', port: 0, servername: 'example.com' },
            reports: 'example.com',
        },
        {
            why: 'a hostname is reported as the caller wrote it',
            target: 'Example.com',
            connectsTo: toExampleCom,
            reports: 'Example.com',
        },
        {
            why: 'an IPv6 address comes out of its brackets and is sent no server name',
            target: 'https://[::1]:8443',
            connectsTo: { host: '::1', port: 8443, servername: undefined },
            reports: '::1',
        },
    ];

    for (const { why, target, connectsTo, reports } of cases) {
        it(why, async (t) => {
            const connect = t.mock.method(tls, 'connect', () => {
                const socket = new EventEmitter();
                socket.getPeerCertificate = () => CERTIFICATE;
                socket.destroy = () => {};
                setImmediate(() => socket.emit('secureConnect'));
                return socket;
            });

            const details = await checkCertExpiration(target);

            assert.deepEqual(connect.mock.calls[0].arguments, [connectsTo]);
            assert.equal(details.host, reports);
        });
    }
});
