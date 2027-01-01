'use strict';

// Stands in for src/cert-expiration.js inside the function package. Function
// code in AWS Emulator has no route to hosts outside the emulator, so the real
// check can never complete a TLS handshake there. This resolves with the same
// fields in the same order, for the certificates listed in the
// CERTHUT_TEST_CERTS environment variable.
const certs = JSON.parse(process.env.CERTHUT_TEST_CERTS || '{}');

module.exports = async function checkCertExpiration(target) {
    const cert = certs[target];
    if (!cert) {
        throw new Error(`no test certificate configured for ${target}`);
    }

    return {
        host: target,
        port: 443,
        valid_to: cert.valid_to,
        daysLeft: cert.daysLeft,
        fingerprint: cert.fingerprint,
    };
};
