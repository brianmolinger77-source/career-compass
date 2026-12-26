const { TOTAL_WEEKS, FORM_DAYS } = require('./checkIns');

// The wording of the weekly check-in emails (THE-188). Plain text only, so
// nothing a veteran types can turn into markup in the mentor's inbox.

const filled = (value) => Boolean(value && String(value).trim());

function listOf(items) {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// One next step, in the order the app's tabs open up. It names only what is
// missing from the record. It never judges what is there.
function nextStep(mentee) {
  const roles = mentee.roles || [];
  if (roles.length === 0) return 'Add your first role in Career History.';

  const missingFrom = (role) => [
    ['What I Did', role.whatIDid],
    ['How I Did It', role.howIDidIt],
    ['Impact', role.impact]
  ].filter(([, value]) => !filled(value)).map(([label]) => label);
  const unfinished = roles.map(missingFrom).find((missing) => missing.length > 0);
  if (unfinished) return `Finish ${listOf(unfinished)} on a role in Career History.`;

  if (!filled(mentee.generatedNarrative)) return 'Create your story in My Story.';

  const missing = [
    ['Passions', mentee.passions],
    ['Strengths', mentee.strengths],
    ['Aspirations', mentee.aspirations],
    ['Table Stakes', mentee.tableStakes]
  ].filter(([, value]) => !filled(value)).map(([label]) => label);
  if (missing.length) return `Fill in your ${listOf(missing)}.`;

  if (!(mentee.targetRoles || []).length && !(mentee.jobAnalyses || []).length) {
    return 'Compare yourself with a job you want.';
  }
  return 'Read your story again, and change anything that does not sound like you.';
}

const firstName = (mentee) => mentee.name.trim().split(/\s+/)[0];

function veteranEmail({ mentee, week, formUrl, documentUrl }) {
  const last = week >= TOTAL_WEEKS;
  return {
    subject: last ? 'Career Compass: your last check-in' : `Career Compass: week ${week} check-in`,
    text: [
      `Hi ${firstName(mentee)},`,
      `Your next step: ${nextStep(mentee)}\n${documentUrl}`,
      `${last ? 'This is the last check-in. It has' : 'How is it going? There are'} three short questions, and you can skip any of them:\n${formUrl}`,
      `The link works for ${FORM_DAYS} days. Your mentor reads your answers, so please leave out anything classified or sensitive.`,
      'You can also reply to this email to reach your mentor.',
      'Want these emails to stop? Open the questions link and press "Stop these weekly emails."',
      'Career Compass'
    ].join('\n\n')
  };
}

const day = (date) => new Date(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });

// entries: [{ mentee, plan, forms }], where forms holds the answers sent since
// the last summary, oldest first.
function summaryEmail({ entries, since, dashboardUrl }) {
  const moved = (e) => Boolean(e.mentee.updatedAt && e.mentee.updatedAt > since);
  const answered = entries.filter((e) => e.forms.length > 0).length;

  const sections = entries.map((entry) => {
    const { mentee, plan, forms } = entry;
    const lines = [mentee.name];
    const changed = mentee.updatedAt ? day(mentee.updatedAt) : 'never';
    if (moved(entry)) lines.push(`Moved: their record last changed ${changed}.`);
    else lines.push(`${forms.length ? 'Answered, but' : 'Stalled:'} no change to their record since ${changed}.`);
    lines.push(`Next step: ${nextStep(mentee)}`);

    if (plan.stoppedBy === 'veteran') lines.push('They asked for the weekly emails to stop.');
    else if (plan.stoppedBy === 'finished') lines.push(`Their ${TOTAL_WEEKS} check-ins are done.`);
    else if (!filled(mentee.email)) lines.push('No email sent: there is no email address on file.');
    else if (plan.weeksSent === 0) lines.push('Their first check-in email has not gone out yet.');

    for (const form of forms) {
      lines.push('', `Week ${form.week} answers, sent ${day(form.submittedAt)}:`);
      for (const { question, answer } of form.answers) {
        lines.push(question, filled(answer) ? `  ${answer.split('\n').join('\n  ')}` : '  (no answer)');
      }
    }
    if (!forms.length && plan.weeksSent > 0) lines.push('No answers since the last summary.');
    return lines.join('\n');
  });

  return {
    subject: `Career Compass weekly summary: ${answered} of ${entries.length} answered`,
    text: [
      `${entries.filter(moved).length} of ${entries.length} moved since ${day(since)}. ${answered} of ${entries.length} answered.`,
      ...sections,
      'A record also counts as changed when you edit it, such as resetting a PIN.',
      `Dashboard: ${dashboardUrl}`
    ].join('\n\n----\n\n')
  };
}

module.exports = { nextStep, veteranEmail, summaryEmail };
