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

    // Port 443 cannot be served from a test, so this one watches the connection being made.
    it('checks port 443 when the target is a bare hostname', async (t) => {
        const connect = t.mock.method(tls, 'connect', () => {
            const socket = new EventEmitter();
            socket.destroy = () => {};
            setImmediate(() => socket.emit('error', new Error('no connection in this test')));
            return socket;
        });

        await assert.rejects(checkCertExpiration('example.com'), /no connection in this test/);

        assert.deepEqual(connect.mock.calls[0].arguments, [
            { host: 'example.com', port: 443, servername: 'example.com' },
        ]);
    });

    it('rejects a target that is not https', async () => {
        await assert.rejects(checkCertExpiration(`http://localhost:${healthy.port}`));
    });

    it('rejects a missing target, saying what it expected', async () => {
        await assert.rejects(checkCertExpiration(undefined), {
            name: 'TypeError',
            message: /hostname or an https URL/,
        });
    });

    it('rejects a certificate that has expired', async () => {
        const { port } = await serverWith(
            issue({ name: 'localhost', notBefore: fromNow(-2 * DAY), notAfter: fromNow(-DAY), issuer: authority })
        );

        await assert.rejects(checkCertExpiration(`https://localhost:${port}`), { code: 'CERT_HAS_EXPIRED' });
    });

    it('rejects a certificate from an authority the runtime does not trust', async () => {
        const stranger = issue({ name: 'unknown authority', notBefore: fromNow(-DAY), notAfter: fromNow(365 * DAY) });
        const { port } = await serverWith(
            issue({ name: 'localhost', notBefore: fromNow(-DAY), notAfter: expiry, issuer: stranger })
        );

        await assert.rejects(checkCertExpiration(`https://localhost:${port}`), {
            code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
        });
    });
});
