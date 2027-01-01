'use strict';

const { once } = require('node:events');
const net = require('node:net');
const tls = require('node:tls');

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Errors carry the names that the check-cert-expiration package gave them,
// which this code replaced. Lambda reports an error's name as the errorType
// of a failed invocation.
function named(name, err) {
    err.name = name;
    return err;
}

// A target is a hostname ("example.com") or an https URL. The port is 443
// unless the URL names another one.
function parseTarget(target) {
    let url;
    try {
        if (typeof target !== 'string') {
            throw new TypeError(`expected a hostname or an https URL, got ${target}`);
        }
        target = target.trim();

        // Only a scheme at the very start is the target's own: a hostname can
        // be followed by a path or a query that contains one.
        url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : `https://${target}`);
    } catch (err) {
        throw named('CHECK_CERT_EXPIRATION_URL_PARSE', err);
    }
    if (url.protocol !== 'https:') {
        throw named(
            'CHECK_CERT_EXPIRATION_BAD_PROTOCOL',
            new Error(`cannot check ${target}: only https is supported`)
        );
    }

    // URL keeps the brackets around an IPv6 address.
    const hostname = url.hostname.replace(/^\[|\]$/g, '');

    return {
        hostname,
        port: url.port === '' ? 443 : Number(url.port),
        // A bare hostname is reported as the caller wrote it, not in the
        // lower-case form it is looked up by, so that its name in the log
        // line, and in the metrics made from that line, does not change.
        host: /[:/?#]/.test(target) ? hostname : target,
    };
}

// Connects to the target and resolves with the expiry of the certificate it
// serves. The certificate is verified as usual, so one that has expired or
// that the runtime does not trust rejects instead of resolving.
async function checkCertExpiration(target) {
    const { host, hostname, port } = parseTarget(target);

    // tls.connect sends no server name unless it is given one. A server name
    // has to be a DNS name, so an address gets none.
    const servername = net.isIP(hostname) ? undefined : hostname;
    const socket = tls.connect({ host: hostname, port, servername });
    try {
        await once(socket, 'secureConnect').catch((err) => {
            throw named('CHECK_CERT_EXPIRATION_COMM', err);
        });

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
