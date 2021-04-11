'use strict';

const checkCertExpiration = require('check-cert-expiration');

exports.handler = async function(event, context) {
    return getDetails("https://rohand.com");
}

async function getDetails(domain) {
    const details = await checkCertExpiration(domain);

    console.log(JSON.stringify(details));

    return domain;
}

getDetails("https://rohand.com");
