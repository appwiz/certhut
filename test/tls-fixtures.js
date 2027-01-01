'use strict';

const crypto = require('node:crypto');
const { once } = require('node:events');
const tls = require('node:tls');

const forge = require('node-forge');

// Issues a certificate for `name`, valid between the two dates. With an
// `issuer` (an earlier result of this function) it is a server certificate
// signed by that issuer. Without one it is a self-signed certificate authority.
function issue({ name, notBefore, notAfter, issuer }) {
    const keys = crypto.generateKeyPairSync('rsa', {
        modulusLength: 3072,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
    });

    const certificate = forge.pki.createCertificate();
    certificate.publicKey = forge.pki.publicKeyFromPem(keys.publicKey);
    certificate.serialNumber = `01${crypto.randomBytes(8).toString('hex')}`;
    certificate.validity.notBefore = notBefore;
    certificate.validity.notAfter = notAfter;
    certificate.setSubject([{ name: 'commonName', value: name }]);
    certificate.setIssuer([{ name: 'commonName', value: issuer ? issuer.name : name }]);
    certificate.setExtensions(issuer
        ? [{ name: 'subjectAltName', altNames: [{ type: 2, value: name }] }]
        : [{ name: 'basicConstraints', cA: true, critical: true }]);
    certificate.sign(
        forge.pki.privateKeyFromPem(issuer ? issuer.privateKey : keys.privateKey),
        forge.md.sha256.create()
    );

    return { name, privateKey: keys.privateKey, pem: forge.pki.certificateToPem(certificate) };
}

// Serves a certificate over TLS on a free port of localhost.
async function serve(certificate) {
    const server = tls.createServer({ key: certificate.privateKey, cert: certificate.pem }, (socket) => {
        // The client hangs up as soon as it has read the certificate.
        socket.on('error', () => {});
        socket.end();
    });
    server.listen(0, 'localhost');
    await once(server, 'listening');

    return { port: server.address().port, close: () => server.close() };
}

module.exports = { issue, serve };
