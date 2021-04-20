'use strict';

const checkCertExpiration = require('check-cert-expiration');

exports.handler = async function(event, context) {
    // { "domain": "google.com" }
    console.log('Received event:', JSON.stringify(event, null, 2));

    return getDetails(event.domain);
}

async function getDetails(domain) {
    const details = await checkCertExpiration(domain);

    console.log(JSON.stringify(details));
    // {"host":"google.com","port":443,"valid_to":"2021-06-15T08:18:58.000Z","daysLeft":55,"fingerprint":"DF:E2:07:0C:79:E7:FF:36:A9:25:FF:A3:27:FF:E3:DE:EC:F8:F9:C2"}

    return domain;
}
