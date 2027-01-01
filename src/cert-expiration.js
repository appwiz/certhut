'use strict';

const { once } = require('node:events');
const tls = require('node:tls');

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// A target is a hostname ("example.com") or an https URL. The port is 443
// unless the URL names another one.
function parseTarget(target) {
    if (typeof target !== 'string') {
        throw new TypeError(`expected a hostname or an https URL, got ${target}`);
    }

    const url = new URL(target.includes('://') ? target : `https://${target}`);
    if (url.protocol !== 'https:') {
        throw new Error(`cannot check ${target}: only https is supported`);
    }

    return {
        hostname: url.hostname,
        port: url.port === '' ? 443 : Number(url.port),
        // A bare hostname is reported as the caller wrote it, not in the
        // lower-case form it is looked up by, so that its name in the log
        // line, and in the metrics made from that line, does not change.
        host: /[:/?#]/.test(target) ? url.hostname : target,
    };
}

// Connects to the target and resolves with the expiry of the certificate it
// serves. The certificate is verified as usual, so one that has expired or
// that the runtime does not trust rejects instead of resolving.
async function checkCertExpiration(target) {
    const { host, hostname, port } = parseTarget(target);

    // tls.connect sends no server name unless it is given one.
    const socket = tls.connect({ host: hostname, port, servername: hostname });
    try {
        await once(socket, 'secureConnect');

        const certificate = socket.getPeerCertificate(true);
        const validTo = new Date(certificate.valid_to);

        return {
            host,
            port,
            valid_to: validTo.toJSON(),
            daysLeft: Math.trunc((validTo - Date.now()) / MS_PER_DAY),
            // The issuer's fingerprint, not the server certificate's: this is
            // what the field has always held.
            fingerprint: certificate.issuerCertificate.fingerprint,
        };
    } finally {
        socket.destroy();
    }
}

module.exports = checkCertExpiration;
