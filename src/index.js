'use strict';

const checkCertExpiration = require('check-cert-expiration');

exports.handler = async function(event, context) {
    return getDetails(event.domain);
}

async function getDetails(domain) {
    const details = await checkCertExpiration(domain);

    // {"host":"google.com","port":443,"valid_to":"2021-06-15T08:18:58.000Z","daysLeft":55,"fingerprint":"DF:E2:07:0C:79:E7:FF:36:A9:25:FF:A3:27:FF:E3:DE:EC:F8:F9:C2"}
    // we generate cloudwatch metrics using a metrics filter on the logs
    console.log(JSON.stringify(details));

    return domain;
}
