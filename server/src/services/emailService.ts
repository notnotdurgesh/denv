/**
 * Modular Email Service using Nodemailer
 * Handles email sending with template support, rate limiting, and logging
 */

import nodemailer from 'nodemailer';
import { query } from '../db/db';
import logger from '../utils/logger';

export interface EmailTemplate {
  subject: string;
  html: string;
  text?: string;
}

export interface EmailLog {
  id: string;
  sent_by: string;
  to_email: string;
  subject: string;
  template: string;
  status: 'pending' | 'sent' | 'failed' | 'rate_limited';
  error_message: string | null;
  metadata: any;
  created_at: Date;
  sent_at: Date | null;
}

// Email transporter configuration
let transporter: nodemailer.Transporter | null = null;

/**
 * Initialize email transporter with SMTP configuration
 */
export function initializeEmailTransporter() {
  const smtpHost = process.env.SMTP_HOST;
  const smtpPort = parseInt(process.env.SMTP_PORT || '587');
  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;
  const smtpFrom = process.env.SMTP_FROM || 'noreply@denv.local';

  if (!smtpHost || !smtpUser || !smtpPass) {
    logger.warn('Email service not configured - missing SMTP credentials');
    return;
  }

  transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465,
    auth: {
      user: smtpUser,
      pass: smtpPass,
    },
  });

  logger.info('Email transporter initialized');
}

/**
 * Log email to database
 */
async function logEmail(
  sentBy: string,
  toEmail: string,
  subject: string,
  template: string,
  status: 'pending' | 'sent' | 'failed' | 'rate_limited',
  errorMessage: string | null = null,
  metadata: any = {}
): Promise<string> {
  const result = await query(
    `INSERT INTO email_logs (sent_by, to_email, subject, template, status, error_message, metadata, sent_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [sentBy, toEmail, subject, template, status, errorMessage, metadata, status === 'sent' ? new Date() : null]
  );
  return result.rows[0].id;
}

/**
 * Send email with template
 */
export async function sendEmail(
  sentBy: string,
  toEmail: string,
  template: string,
  emailContent: EmailTemplate,
  metadata: any = {}
): Promise<{ success: boolean; logId?: string; error?: string }> {
  if (!transporter) {
    const error = 'Email transporter not initialized';
    logger.error(error);
    const logId = await logEmail(sentBy, toEmail, emailContent.subject, template, 'failed', error, metadata);
    return { success: false, logId, error };
  }

  try {
    const logId = await logEmail(sentBy, toEmail, emailContent.subject, template, 'pending', null, metadata);

    const mailOptions = {
      from: process.env.SMTP_FROM || 'noreply@denv.local',
      to: toEmail,
      subject: emailContent.subject,
      html: emailContent.html,
      text: emailContent.text,
    };

    await transporter.sendMail(mailOptions);

    // Update log as sent
    await query(
      `UPDATE email_logs SET status = 'sent', sent_at = now() WHERE id = $1`,
      [logId]
    );

    logger.info({ logId, toEmail, template }, 'Email sent successfully');
    return { success: true, logId };
  } catch (error: any) {
    const errorMessage = error.message || 'Unknown error';
    logger.error({ toEmail, template, error: errorMessage }, 'Failed to send email');
    
    const logId = await logEmail(sentBy, toEmail, emailContent.subject, template, 'failed', errorMessage, metadata);
    
    return { success: false, logId, error: errorMessage };
  }
}

/**
 * Team invitation email template (for existing users)
 */
export function getTeamInvitationTemplate(
  inviterName: string,
  orgName: string,
  inviteUrl: string,
  message?: string
): EmailTemplate {
  const messageHtml = message ? `
    <div style="background: #f8f9fa; padding: 20px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #667eea;">
      <p style="margin: 0; color: #555; font-style: italic;">"${message}"</p>
    </div>
  ` : '';

  return {
    subject: `You're invited to join ${orgName} on DenV`,
    html: `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Team Invitation</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 30px; border-radius: 10px 10px 0 0; }
          .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
          .button { display: inline-block; background: #667eea; color: white; padding: 12px 30px; text-decoration: none; border-radius: 5px; margin-top: 20px; }
          .footer { text-align: center; margin-top: 30px; color: #666; font-size: 12px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>You're Invited!</h1>
          </div>
          <div class="content">
            <p>Hi there,</p>
            <p><strong>${inviterName}</strong> has invited you to join <strong>${orgName}</strong> on DenV.</p>
            ${messageHtml}
            <p>DenV is a secure secrets management platform for teams. Click the button below to accept the invitation and get started.</p>
            <center>
              <a href="${inviteUrl}" class="button">Accept Invitation</a>
            </center>
            <p style="margin-top: 20px; font-size: 14px; color: #666;">
              If the button doesn't work, copy and paste this link into your browser:<br>
              <a href="${inviteUrl}" style="color: #667eea;">${inviteUrl}</a>
            </p>
            <p style="margin-top: 20px;">This invitation will expire in 7 days.</p>
          </div>
          <div class="footer">
            <p>This is an automated email from DenV. Please do not reply.</p>
          </div>
        </div>
      </body>
      </html>
    `,
    text: `You're invited to join ${orgName} on DenV!\n\n${inviterName} has invited you to join their team.\n\nAccept the invitation here: ${inviteUrl}\n\nThis invitation will expire in 7 days.`,
  };
}

/**
 * Sign-up invitation email template (for non-platform users)
 */
export function getSignUpInvitationTemplate(
  inviterName: string,
  orgName: string,
  signUpUrl: string,
  message?: string
): EmailTemplate {
  const messageHtml = message ? `
    <div style="background: #f8f9fa; padding: 20px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #667eea;">
      <p style="margin: 0; color: #555; font-style: italic;">"${message}"</p>
    </div>
  ` : '';

  return {
    subject: `You're invited to join ${orgName} on DenV`,
    html: `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Sign Up Invitation</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 30px; border-radius: 10px 10px 0 0; }
          .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
          .button { display: inline-block; background: #667eea; color: white; padding: 12px 30px; text-decoration: none; border-radius: 5px; margin-top: 20px; }
          .footer { text-align: center; margin-top: 30px; color: #666; font-size: 12px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>You're Invited!</h1>
          </div>
          <div class="content">
            <p>Hi there,</p>
            <p><strong>${inviterName}</strong> has invited you to join <strong>${orgName}</strong> on DenV.</p>
            ${messageHtml}
            <p>DenV is a secure secrets management platform for teams. To join, you'll need to create an account first.</p>
            <center>
              <a href="${signUpUrl}" class="button">Sign Up to Join</a>
            </center>
            <p style="margin-top: 20px; font-size: 14px; color: #666;">
              If the button doesn't work, copy and paste this link into your browser:<br>
              <a href="${signUpUrl}" style="color: #667eea;">${signUpUrl}</a>
            </p>
            <p style="margin-top: 20px;">Once you've created an account, contact ${inviterName} to be added to the team.</p>
          </div>
          <div class="footer">
            <p>This is an automated email from DenV. Please do not reply.</p>
          </div>
        </div>
      </body>
      </html>
    `,
    text: `You're invited to join ${orgName} on DenV!\n\n${inviterName} has invited you to join their team.\n\nSign up here: ${signUpUrl}\n\nOnce you've created an account, contact ${inviterName} to be added to the team.`,
  };
}

/**
 * Check if user exists on platform
 */
export async function checkUserExists(email: string): Promise<boolean> {
  const result = await query('SELECT id FROM users WHERE email = $1', [email]);
  return result.rows.length > 0;
}

/**
 * Get email logs for a user
 */
export async function getEmailLogs(userId: string, limit = 50): Promise<EmailLog[]> {
  const result = await query(
    `SELECT * FROM email_logs WHERE sent_by = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, limit]
  );
  return result.rows;
}

/**
 * Get email sending statistics for rate limiting
 */
export async function getEmailStats(userId: string, timeWindowMinutes = 60): Promise<{ count: number; lastSent: Date | null }> {
  const result = await query(
    `SELECT COUNT(*) as count, MAX(sent_at) as last_sent
     FROM email_logs
     WHERE sent_by = $1
     AND created_at > now() - interval '${timeWindowMinutes} minutes'
     AND status = 'sent'`,
    [userId]
  );
  return {
    count: parseInt(result.rows[0].count),
    lastSent: result.rows[0].last_sent,
  };
}
