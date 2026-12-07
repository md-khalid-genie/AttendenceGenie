'use strict';

const nodemailer = require('nodemailer');
const config = require('../config/env');

/**
 * Transactional email.
 *
 * Two drivers, same contract as the SMS service:
 *   console — renders the message to the API log, for development
 *   smtp    — real delivery (Gmail by default)
 *
 * Gmail note: EMAIL_PASSWORD must be a 16-character **App Password**, not the
 * account password. Google rejects plain passwords for SMTP, and the resulting
 * error ("Username and Password not accepted") does not say why.
 *
 * Nothing here ever throws into a request path. Sending is best-effort: an
 * attendance record must never fail because a notification could not go out.
 */

let transporter = null;
let verified = null; // null = not checked yet, true/false = result

function getTransporter() {
  if (transporter) return transporter;

  if (!config.email.user || !config.email.password) {
    throw new Error(
      'EMAIL_PROVIDER=smtp but EMAIL_USER / EMAIL_PASSWORD are not both set'
    );
  }

  transporter = nodemailer.createTransport({
    host: config.email.host,
    port: config.email.port,
    // 465 is implicit TLS; 587 upgrades via STARTTLS.
    secure: config.email.port === 465,
    auth: { user: config.email.user, pass: config.email.password },
    // A stuck SMTP handshake must not hold an HTTP request open.
    connectionTimeout: 10000,
    greetingTimeout: 8000,
    socketTimeout: 15000,
  });

  return transporter;
}

/**
 * Check the SMTP credentials once at boot so a typo surfaces in the startup
 * log rather than silently swallowing every notification later.
 */
async function verifyConnection() {
  if (config.email.provider !== 'smtp') {
    verified = true;
    return { ok: true, provider: 'console' };
  }
  try {
    await getTransporter().verify();
    verified = true;
    return { ok: true, provider: 'smtp', user: config.email.user };
  } catch (err) {
    verified = false;
    return { ok: false, provider: 'smtp', error: err.message };
  }
}

// ── Templates ────────────────────────────────────────────────────────────

const BRAND = '#0B2545';
const ACCENT = '#2E7DF7';

const escapeHtml = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );

/** Shared shell so every message looks like it came from the same system. */
function layout({ title, intro, bodyHtml = '', footer = '' }) {
  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#F1F4F8;font-family:Segoe UI,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #E4E9F0;">
    <tr><td style="background:${BRAND};padding:20px 24px;">
      <p style="margin:0;color:#ffffff;font-size:16px;font-weight:700;">${escapeHtml(config.seed.companyName)}</p>
      <p style="margin:2px 0 0;color:#94B0D8;font-size:12px;letter-spacing:.08em;text-transform:uppercase;">Attendance</p>
    </td></tr>
    <tr><td style="padding:24px;">
      <h1 style="margin:0 0 8px;font-size:18px;color:${BRAND};">${escapeHtml(title)}</h1>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#475569;">${intro}</p>
      ${bodyHtml}
    </td></tr>
    <tr><td style="padding:16px 24px;background:#F8FAFC;border-top:1px solid #E4E9F0;">
      <p style="margin:0;font-size:11px;line-height:1.6;color:#94A3B8;">
        ${footer || 'This is an automated message from your attendance system.'}
      </p>
    </td></tr>
  </table>
</body></html>`;
}

function detailTable(rows) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 16px;font-size:13px;">
    ${rows
      .filter(([, v]) => v !== null && v !== undefined && v !== '')
      .map(
        ([label, value]) =>
          `<tr>
            <td style="padding:7px 0;color:#64748B;border-bottom:1px solid #F1F4F8;">${escapeHtml(label)}</td>
            <td style="padding:7px 0;color:${BRAND};font-weight:600;text-align:right;border-bottom:1px solid #F1F4F8;">${escapeHtml(value)}</td>
          </tr>`
      )
      .join('')}
  </table>`;
}

// ── Send ─────────────────────────────────────────────────────────────────

async function send({ to, subject, html, text }) {
  if (!to) return { delivered: false, reason: 'no recipient' };

  if (config.email.provider !== 'smtp') {
    const line = '─'.repeat(58);
    console.log(
      `\n${line}\n  [email:console] to ${to}\n  subject: ${subject}\n\n  ${
        text || 'see HTML body'
      }\n${line}\n  EMAIL_PROVIDER=console — no real email was sent.\n${line}\n`
    );
    return { delivered: true, provider: 'console' };
  }

  try {
    const info = await getTransporter().sendMail({
      from: `"${config.email.fromName}" <${config.email.user}>`,
      to,
      subject,
      text,
      html,
    });
    return { delivered: true, provider: 'smtp', messageId: info.messageId };
  } catch (err) {
    // Logged, never thrown — a failed notification must not fail the action
    // that triggered it.
    console.error(`[email] delivery failed to ${to}:`, err.message);
    return { delivered: false, provider: 'smtp', error: err.message };
  }
}

// ── Messages ─────────────────────────────────────────────────────────────

/** Attendance OTP, as a second channel alongside SMS. */
function sendOtp({ to, otp, employeeName, ttlMinutes }) {
  return send({
    to,
    subject: `${otp} is your attendance verification code`,
    text: `${otp} is your ${config.seed.companyName} attendance verification code. It expires in ${ttlMinutes} minutes. Do not share it with anyone.`,
    html: layout({
      title: 'Your verification code',
      intro: `Hello ${escapeHtml(
        employeeName || 'there'
      )}, use this code to confirm your identity and mark your attendance.`,
      bodyHtml: `
        <div style="margin:16px 0;padding:18px;background:#F1F4F8;border-radius:12px;text-align:center;">
          <p style="margin:0;font-size:32px;font-weight:800;letter-spacing:.3em;color:${BRAND};">${escapeHtml(otp)}</p>
        </div>
        <p style="margin:0;font-size:13px;color:#64748B;">
          This code expires in <strong>${ttlMinutes} minutes</strong>.
        </p>`,
      footer:
        'If you did not try to mark attendance, ignore this email and tell your HR administrator. Never share this code with anyone.',
    }),
  });
}

/** Tell the admin a punch needs a human decision. */
function sendAttendanceReviewAlert({ attendance, reason }) {
  if (!config.email.adminEmail) return Promise.resolve({ delivered: false });

  return send({
    to: config.email.adminEmail,
    subject: `Attendance needs review — ${attendance.employeeName} (${attendance.employeeId})`,
    text: `${attendance.employeeName} (${attendance.employeeId}) marked attendance on ${attendance.date} and it needs review. ${reason || ''}`,
    html: layout({
      title: 'Attendance needs your review',
      intro: 'A punch did not pass the workplace background check automatically.',
      bodyHtml:
        detailTable([
          ['Employee', `${attendance.employeeName} (${attendance.employeeId})`],
          ['Department', attendance.department],
          ['Date', attendance.date],
          ['Status', attendance.status],
          ['Verification', attendance.verificationStatus],
        ]) +
        (reason
          ? `<p style="margin:0 0 16px;font-size:13px;color:#475569;">${escapeHtml(reason)}</p>`
          : '') +
        `<a href="${config.frontendUrl}/admin/approvals" style="display:inline-block;background:${ACCENT};color:#fff;text-decoration:none;padding:11px 18px;border-radius:10px;font-size:14px;font-weight:600;">Open the review queue</a>`,
      footer:
        'The attendance has been recorded and is awaiting your decision. Approving or rejecting it is logged in the audit trail.',
    }),
  });
}

/** Tell the admin a leave request is waiting. */
function sendLeaveRequestAlert({ leave }) {
  if (!config.email.adminEmail) return Promise.resolve({ delivered: false });

  const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

  return send({
    to: config.email.adminEmail,
    subject: `Leave request — ${leave.employeeName} (${leave.employeeId})`,
    text: `${leave.employeeName} requested ${leave.days} day(s) of ${leave.type} leave from ${day(leave.fromDate)} to ${day(leave.toDate)}.`,
    html: layout({
      title: 'New leave request',
      intro: `${escapeHtml(leave.employeeName)} has requested time off.`,
      bodyHtml:
        detailTable([
          ['Employee', `${leave.employeeName} (${leave.employeeId})`],
          ['Type', String(leave.type).replace(/_/g, ' ')],
          ['From', day(leave.fromDate)],
          ['To', day(leave.toDate)],
          ['Days', String(leave.days)],
          ['Reason', leave.reason],
        ]) +
        `<a href="${config.frontendUrl}/admin/leaves" style="display:inline-block;background:${ACCENT};color:#fff;text-decoration:none;padding:11px 18px;border-radius:10px;font-size:14px;font-weight:600;">Review leave requests</a>`,
    }),
  });
}

/** Tell the employee what was decided on their leave. */
function sendLeaveDecision({ to, leave, decidedBy }) {
  if (!to) return Promise.resolve({ delivered: false });

  const approved = leave.status === 'approved';
  const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

  return send({
    to,
    subject: `Your leave request was ${approved ? 'approved' : 'rejected'}`,
    text: `Your ${leave.type} leave from ${day(leave.fromDate)} to ${day(leave.toDate)} was ${leave.status}. ${leave.reviewNote || ''}`,
    html: layout({
      title: `Leave ${approved ? 'approved' : 'rejected'}`,
      intro: approved
        ? 'Your time off has been approved and those days are marked as leave on your attendance.'
        : 'Your leave request was not approved.',
      bodyHtml:
        detailTable([
          ['Type', String(leave.type).replace(/_/g, ' ')],
          ['From', day(leave.fromDate)],
          ['To', day(leave.toDate)],
          ['Days', String(leave.days)],
          ['Decided by', decidedBy || ''],
          ['Note', leave.reviewNote],
        ]) +
        `<a href="${config.frontendUrl}/employee/leaves" style="display:inline-block;background:${ACCENT};color:#fff;text-decoration:none;padding:11px 18px;border-radius:10px;font-size:14px;font-weight:600;">View my leave</a>`,
    }),
  });
}

module.exports = {
  send,
  verifyConnection,
  sendOtp,
  sendAttendanceReviewAlert,
  sendLeaveRequestAlert,
  sendLeaveDecision,
  providerName: () => config.email.provider,
  isConfigured: () =>
    config.email.provider !== 'smtp' || Boolean(config.email.user && config.email.password),
  wasVerified: () => verified,
};
