const { Resend } = require('resend');

const FROM = 'Career Compass <noreply@milcareercompass.com>';

let resend = null;

// Sends one plain-text email and throws if it wasn't accepted. The Resend
// library doesn't throw when its API refuses an email. It returns the error,
// so a caller that only uses try/catch would treat a refusal as a success.
async function sendEmail({ to, subject, text, replyTo }) {
  if (!resend) resend = new Resend(process.env.RESEND_API_KEY);
  const message = { from: FROM, to, subject, text };
  if (replyTo) message.replyTo = replyTo;
  const { error } = await resend.emails.send(message);
  if (error) throw new Error(`Email not accepted: ${error.name || 'error'}: ${error.message || 'no detail'}`);
}

module.exports = { sendEmail };
