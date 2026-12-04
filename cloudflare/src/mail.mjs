import { connect } from "cloudflare:sockets";
import { smtpSend, smtpSession } from "./smtp-core.mjs";
export async function sendRegistrationEmail(
  config,
  email,
  code,
  purpose = "verification",
) {
  const socket = connect(
    { hostname: config.smtp_host, port: 465 },
    { secureTransport: "on" },
  );
  return smtpSession(socket, config, email, code, purpose);
}

export async function sendCampaignEmail(config, email, subject, body) {
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/i.test(email))
    throw new Error("invalid_recipient");
  const socket = connect(
    { hostname: config.smtp_host, port: 465 },
    { secureTransport: "on" },
  );
  return smtpSend(socket, config, email, subject, body);
}
