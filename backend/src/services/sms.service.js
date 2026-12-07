'use strict';

const config = require('../config/env');

/**
 * Pluggable SMS delivery.
 *
 * `console` is the development default: the OTP is printed to the API log and,
 * when OTP_EXPOSE_IN_RESPONSE is on (never in production), also returned in the
 * HTTP response so the flow is testable without an SMS account. Switch
 * SMS_PROVIDER to `twilio` or `msg91` and add credentials for real delivery —
 * no application code changes.
 */

const consoleProvider = {
  name: 'console',
  async send({ to, body }) {
    const line = '─'.repeat(58);
    console.log(
      `\n${line}\n  [sms:console] to +${to}\n  ${body}\n${line}\n` +
        `  SMS_PROVIDER=console — no real message was sent.\n${line}\n`
    );
    return { delivered: true, provider: 'console', messageId: `console-${Date.now()}` };
  },
};

const twilioProvider = {
  name: 'twilio',
  async send({ to, body }) {
    const { accountSid, authToken, from } = config.sms.twilio;
    if (!accountSid || !authToken || !from) {
      throw new Error(
        'SMS_PROVIDER=twilio but TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_FROM_NUMBER are not all set'
      );
    }

    const params = new URLSearchParams({ To: `+${to}`, From: from, Body: body });
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params,
      }
    );

    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Twilio error ${res.status}: ${payload.message || 'unknown'}`);
    }
    return { delivered: true, provider: 'twilio', messageId: payload.sid };
  },
};

const msg91Provider = {
  name: 'msg91',
  async send({ to, otp }) {
    const { authKey, templateId } = config.sms.msg91;
    if (!authKey || !templateId) {
      throw new Error(
        'SMS_PROVIDER=msg91 but MSG91_AUTH_KEY / MSG91_TEMPLATE_ID are not both set'
      );
    }

    const res = await fetch('https://control.msg91.com/api/v5/otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authkey: authKey },
      body: JSON.stringify({ template_id: templateId, mobile: to, otp }),
    });

    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload.type === 'error') {
      throw new Error(`MSG91 error ${res.status}: ${payload.message || 'unknown'}`);
    }
    return { delivered: true, provider: 'msg91', messageId: payload.request_id };
  },
};

const providers = {
  console: consoleProvider,
  twilio: twilioProvider,
  msg91: msg91Provider,
};

function activeProvider() {
  const p = providers[config.sms.provider];
  if (!p) {
    console.warn(
      `[sms] unknown SMS_PROVIDER="${config.sms.provider}", falling back to console`
    );
    return consoleProvider;
  }
  return p;
}

/**
 * Deliver an attendance OTP.
 * Never throws into the request path for provider outages — the caller decides
 * what to tell the employee based on `delivered`.
 */
async function sendOtp({ mobile, otp, employeeName, ttlMinutes }) {
  const provider = activeProvider();
  const body =
    `${otp} is your ${config.seed.companyName} attendance verification code. ` +
    `It expires in ${ttlMinutes} minutes. Do not share it with anyone.`;

  try {
    const result = await provider.send({ to: mobile, body, otp, employeeName });
    return { ...result, delivered: true };
  } catch (err) {
    console.error(`[sms] delivery failed via ${provider.name}:`, err.message);
    return { delivered: false, provider: provider.name, error: err.message };
  }
}

module.exports = { sendOtp, activeProviderName: () => activeProvider().name };
