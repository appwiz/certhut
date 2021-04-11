import sslChecker from "ssl-checker";


exports.handler = async function(event, context) {
    const details = async (hostname: string) => await sslChecker("rohand.com");

    return details;
}
