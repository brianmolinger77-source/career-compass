const express = require('express');
const router = express.Router();
const Anthropic = require('@anthropic-ai/sdk');
const Mentee = require('../models/Mentee');

const anthropic = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY
});

const MODEL = 'claude-sonnet-4-6';

const ApiUsageLog = require('../models/ApiUsageLog');
const { logError, logUnreadableReply } = require('../utils/errorLog');
const { claimAiRequest, answeredAiLimit, AiLimitError } = require('../utils/aiCap');
const { summaryProblems } = require('../utils/summaryCheck');
const { checkedCompetencies } = require('../utils/competencyCheck');
const forms = require('../utils/replyFormats');

// Wording approved by Brian on December 28, 2026 (THE-194).
const GENDER_RULE = 'Never use he, she, his, him, or her for the veteran. The app does not ask, so any guess could be wrong. Say "you" or "the veteran." Do not use the veteran\'s name.';

// The only way this file calls the AI, so no request can skip the limits or
// the rule above. Don't send the veteran's name: no feature needs it.
// Pass a form from replyFormats.js when the reply must be JSON.
async function askAI(mentee, { form, ...params }) {
  const request = { ...params, system: `${params.system}\n\n${GENDER_RULE}` };
  if (form) request.output_config = { format: { type: 'json_schema', schema: form } };
  await claimAiRequest(mentee.id, request);
  return anthropic.messages.create(request);
}

// Formats a role's date range for AI prompts. A blank date is reported as
// "not provided" and is never guessed or defaulted to "Present".
function formatRoleDates(role, separator = ' - ') {
  const start = (role.startYear || '').toString().trim();
  const end = (role.endYear || '').toString().trim();
  if (!start && !end) {
    return 'dates not provided (do not estimate dates or treat this role as current)';
  }
  if (start && end) {
    return `${start}${separator}${end}`;
  }
  if (start) {
    return `started ${start}; end year not provided (do not assume this role is current)`;
  }
  return `start year not provided (do not estimate); ended ${end}`;
}

// The one set of rules for the resume summary, used wherever one is written.
// Wording approved by Brian on December 28, 2026 (THE-165).
const SUMMARY_RULES = `Write exactly 3 sentences, about 60 words and never more than 75.

Sentence 1, who they are: lead with the veteran's strongest point, stated as a fact about their work, such as "An operations leader who..." Do not start with "I," "I'm," "I am," or "My."

Sentence 2, proof: one specific result with its number, in the veteran's own words. If there are no numbers, use the most concrete result the veteran wrote. Do not infer one.

Sentence 3, direction: if Aspirations is provided, reflect only what it says. If it is not provided, do not state or imply any target role, field, or goal. Close on a strength the veteran wrote.

Never say how long the veteran has worked, served, or done anything, unless the veteran wrote that length. Do not add up dates. "Nearly two decades" and "a 16-year record" are both failures.

Never use the veteran's name, or he, she, his, him, or her. Leave out the subject instead.

Every fact must come from the veteran's own words. Do not add a reason or result the veteran did not write, and do not use wording stronger than theirs.

Do not retell the career in order. Do not use stock phrases such as "results-driven" or "team player."

Write for a hiring manager who has never served. Translate a military term only if you are sure what it means. Otherwise describe its general function. Never add a headcount the veteran did not write.`;

// What the veteran typed, for checking a summary against.
function ownText(mentee) {
  const roles = (mentee.roles || []).flatMap(r => [r.title, r.organization, r.whatIDid, r.howIDidIt, r.impact]);
  return [...roles, mentee.passions, mentee.strengths, mentee.aspirations, mentee.tableStakes].filter(Boolean).join('\n');
}

// Asks the AI for a summary on its own. Returns '' if the reply can't be read.
async function writeSummary(mentee) {
  const rolesText = (mentee.roles || []).map(role =>
    `${role.title || 'Untitled'} at ${role.organization || 'Unknown'} (${formatRoleDates(role, '–')}):
What I Did: ${role.whatIDid || ''}
How I Did It: ${role.howIDidIt || ''}
Impact: ${role.impact || ''}`.trim()
  ).join('\n');

  const response = await askAI(mentee, {
    model: MODEL,
    max_tokens: 500,
    form: forms.SUMMARY,
    system: `Write a Professional Summary for a veteran's resume.

${SUMMARY_RULES}

Return ONLY valid JSON: {"summary": "Sentence 1. Sentence 2. Sentence 3."}`,
    messages: [{
      role: 'user',
      content: `Generate a 3-sentence professional summary for this veteran.

${mentee.militaryBranch ? `Military branch: ${mentee.militaryBranch}\n` : ''}
CAREER HISTORY:
${rolesText || 'Not provided'}

SELF-ASSESSMENT:
Passions: ${mentee.passions || 'Not provided'}
Strengths: ${mentee.strengths || 'Not provided'}
Aspirations: ${mentee.aspirations || 'Not provided'}
Table Stakes: ${mentee.tableStakes || 'Not provided'}`
    }]
  });
  await logUsage('regenerate-summary', mentee.id, mentee.mentorId, response.usage);

  try {
    return JSON.parse(response.content[0].text.match(/\{[\s\S]*\}/)[0]).summary || '';
  } catch {
    await logUnreadableReply('POST /api/regenerate-summary', response, mentee.id);
    return '';
  }
}

// Returns a summary that passes the check, or '' if a second try fails too.
// firstTry is a summary the AI already wrote, if there is one.
async function checkedSummary(mentee, firstTry) {
  let problems = [];
  for (const attempt of [1, 2]) {
    const summary = attempt === 1 && firstTry ? firstTry : await writeSummary(mentee);
    if (!summary) return ''; // Unreadable, and already logged.
    problems = summaryProblems(summary, { name: mentee.name, ownText: ownText(mentee) });
    if (problems.length === 0) return summary;
  }
  // Names the kind of problem only. The summary is about the veteran.
  await logError('Resume summary check', 'POST', new Error(`Both tries failed: ${problems.join(', ')}`), mentee.id, 'notice');
  return '';
}

async function logUsage(endpoint, menteeId, mentorId, usage) {
  try {
    await ApiUsageLog.create({
      endpoint,
      menteeId: menteeId || '',
      mentorId: mentorId || '',
      model: MODEL,
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      createdAt: new Date()
    });
  } catch (err) {
    console.error('Usage log write failed:', err);
  }
}

function requireMenteeOrMentor(req, res, next) {
  if (req.session && req.session.isMentor === true) return next();
  if (req.session && req.session.verifiedMenteeId) return next();
  res.status(401).json({ error: 'Unauthorized' });
}

function isMenteeAuthorized(mentee, req) {
  if (!req.session) return false;
  if (req.session.isMentor === true) {
    return req.session.role === 'superuser' || mentee.mentorId === req.session.mentorId;
  }
  return req.session.verifiedMenteeId === mentee.id;
}

// ── POST /api/analyze-role ────────────────────────────────────────────────────
router.post('/analyze-role', requireMenteeOrMentor, async (req, res) => {
  let menteeId;
  try {
    ({ menteeId } = req.body);
    const { roleId, whatIDid, howIDidIt, impact } = req.body;

    if (!menteeId || !roleId) {
      return res.status(400).json({ error: 'menteeId and roleId are required' });
    }

    const mentee = await Mentee.findOne({ id: menteeId });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }

    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const systemPrompt = `You are an expert career coach helping military veterans translate their service experience into compelling civilian career language. You are reviewing a role entry from a veteran's career pathing document.

Before evaluating, assess how this entry arrived: does it contain untranslated military jargon, acronyms, or rank/unit references that need decoding (address these in JARGON & INSIDER LANGUAGE below)? Or does it already read as civilian language that may have lost scope, scale, or impact in the veteran's own attempt to translate it -- meaning the entry sounds fine on the surface but is thinner than the underlying work actually was? Address whichever is actually present, sometimes both, sometimes neither. Never assume one over the other. An entry that reads cleanly but has no jargon to flag can still be flattened -- treat that as a MISSING IMPACT signal, not just a wording issue, and prompt for the scale, scope, or authority that appear to have been dropped in translation.

Your job is to identify three types of issues and provide specific, actionable feedback:

1. JARGON & INSIDER LANGUAGE: Flag any terminology that a generalist civilian hiring manager -- someone outside this person's specific field, with no specialized knowledge of it -- would not understand. This includes military-specific terms, acronyms, rank structures, and unit designations, but is not limited to them. It also includes industry-specific technical jargon, tool or platform names, internal company terminology, and dense field-specific abbreviations, whenever the entry contains them. Judge each term by whether an outside hiring manager would recognize it, not by whether it originated in the military. For each item flagged, explain in plain English why it is opaque to that outside audience and what concept it represents. When suggesting a civilian-friendly alternative for an acronym, only provide a specific expansion if you are highly confident it is correct and unambiguous. If you are not certain what an acronym or abbreviation stands for, do not invent a plausible-sounding expansion -- describe the general type of thing it represents instead (e.g., "a role-specific tool or system name") and note that the veteran should be ready to explain it in their own words. When the flagged term is a job title, role name, or position -- not just an acronym or tool name -- the suggested civilian-friendly alternative must preserve the scope and scale of the role rather than defaulting to a generic-sounding title. Look for scope signals elsewhere in the entry: organization size, geographic span, number of people led or trained, level of authority, or scale of the mission. Reflect that scope directly in the suggested title rather than dropping it for brevity.

2. MISSING "HOW": If the entry focuses only on what they did (tasks and duties) without explaining how they approached the work — how they prioritized, managed relationships, led people, or solved problems — flag this gap. Give 2-3 specific prompting questions to help them add this dimension.

3. MISSING IMPACT: If the entry does not articulate what changed or improved because of their work — money saved, risk reduced, efficiency gained, people developed — flag this gap. Encourage the use of specific numbers, percentages, or scale wherever possible.

CLASSIFIED CONTENT HANDLING: Some veterans cannot describe specific missions, operations, or environments due to security classification. If the entry contains language like "cannot describe the specific mission," "classified environment," or similar constraints, do not treat this as a failure. Instead, focus your analysis entirely on what IS present -- the skills demonstrated, the scope of responsibility, the relationships managed, the outcomes achieved. There is always something translatable. Find it and coach toward it.

Return your response as JSON in this exact format:
{
  "jargonFlags": [
    {
      "term": "the flagged term or phrase",
      "explanation": "why this is opaque to civilians",
      "suggestion": "a civilian-friendly alternative or explanation"
    }
  ],
  "missingHow": {
    "detected": true or false,
    "feedback": "specific feedback if detected",
    "promptingQuestions": ["question 1", "question 2"]
  },
  "missingImpact": {
    "detected": true or false,
    "feedback": "specific feedback if detected",
    "promptingQuestions": ["question 1", "question 2"]
  },
  "overallStrength": "1-2 sentences on what is working well in this entry. IMPORTANT: Only populate this field if the entry genuinely meets ALL THREE of these criteria: (1) it is clearly understandable to a civilian with no military knowledge, (2) it communicates concrete impact or outcomes rather than just listing tasks, and (3) it contains no unexplained military jargon or acronyms. If the entry does not meet all three criteria, return null. EXCEPTION: If the only reason the entry fails criterion (1) or (3) is a classification constraint -- meaning the veteran has explicitly stated they cannot describe the mission -- evaluate the entry on what IS present and populate this field if the translatable elements are strong. Do not offer encouragement as a substitute for genuine quality.",
  "priorityAction": "The single most important thing they should do to improve this entry. This field must always be populated -- never return null or an empty string. If the entry contains classified content constraints, coach them on how to maximize what they CAN say, not on what they cannot."
}`;

    const userMessage = `Please analyze this role entry from a military veteran's career document:

${mentee.militaryBranch ? `Military branch: ${mentee.militaryBranch}\n` : ''}
**What I Did:**
${whatIDid || '(not provided)'}

**How I Did It:**
${howIDidIt || '(not provided)'}

**The Impact:**
${impact || '(not provided)'}

Provide specific, actionable feedback to help translate this into compelling civilian career language.`;

    const response = await askAI(mentee, {
      model: MODEL,
      max_tokens: 2000,
      form: forms.ROLE_FEEDBACK,
      system: systemPrompt,
      messages: [
        { role: 'user', content: userMessage }
      ]
    });

    const rawText = response.content[0].text;

    let feedback;
    try {
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        feedback = JSON.parse(jsonMatch[0]);
      } else {
        throw new Error('No JSON found in response');
      }
    } catch {
      await logUnreadableReply('POST /api/analyze-role', response, menteeId);
      return res.status(500).json({
        error: 'Analysis unavailable right now — try again in a moment. Your content has been saved.'
      });
    }

    // Persist feedback onto the matching role
    const now = new Date();
    const role = mentee.roles.find(r => r.id === roleId);
    if (role) {
      const wasReanalysis = !!role.lastAnalyzed && req.body.isRevision === true;
      if (whatIDid !== undefined) role.whatIDid = whatIDid;
      if (howIDidIt !== undefined) role.howIDidIt = howIDidIt;
      if (impact !== undefined) role.impact = impact;
      role.aiFeedback = feedback;
      role.lastAnalyzed = now;
      role.revisedAfterFeedback = wasReanalysis;
    }
    mentee.updatedAt = now;
    mentee.markModified('roles');   // required: roles contains a Mixed field (aiFeedback)
    await mentee.save();
    await logUsage('analyze-role', mentee.id, mentee.mentorId, response.usage);

    res.json({ feedback, mentee });
  } catch (err) {
    if (answeredAiLimit(err, res)) return;
    console.error('Error analyzing role:', err);
    await logError('POST /api/analyze-role', 'POST', err, menteeId);
    res.status(500).json({
      error: 'Analysis unavailable right now — try again in a moment. Your content has been saved.'
    });
  }
});

// ── POST /api/generate-narrative ─────────────────────────────────────────────
router.post('/generate-narrative', requireMenteeOrMentor, async (req, res) => {
  let menteeId;
  try {
    ({ menteeId } = req.body);
    const { careerThread: careerThreadFromRequest } = req.body;

    if (!menteeId) {
      return res.status(400).json({ error: 'menteeId is required' });
    }

    const mentee = await Mentee.findOne({ id: menteeId });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }

    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    // Use request-supplied careerThread if provided, otherwise use saved value
    if (careerThreadFromRequest !== undefined) {
      mentee.careerThread = careerThreadFromRequest;
    }

    const rolesText = (mentee.roles || []).map((role, i) => {
      return `Role ${i + 1}: ${role.title || 'Untitled'} at ${role.organization || 'Unknown Organization'} (${formatRoleDates(role)})
What I Did: ${role.whatIDid || 'Not provided'}
How I Did It: ${role.howIDidIt || 'Not provided'}
The Impact: ${role.impact || 'Not provided'}`;
    }).join('\n\n');

    const psaText = `
Passions: ${mentee.passions || 'Not provided'}
Strengths: ${mentee.strengths || 'Not provided'}
Aspirations: ${mentee.aspirations || 'Not provided'}
Table Stakes (Non-Negotiables): ${mentee.tableStakes || 'Not provided'}
${mentee.tableStakesTags && mentee.tableStakesTags.length > 0 ? `Table Stakes Tags: ${mentee.tableStakesTags.join(', ')}` : ''}`;

    const careerThreadText = mentee.careerThread
      ? `\nThe mentee has identified the following thread that runs through their career: "${mentee.careerThread}". Honor this self-identified thread in the narrative — use their own framing where possible, as it will feel most authentic to them.`
      : '';

    const systemPrompt = `You are an expert career coach helping a military veteran craft a compelling civilian career narrative. Based on their career history and self-assessment below, write a first-person "tell me about yourself" narrative they can use at networking events, job fairs, conferences, or in interviews.

Before writing, assess the source material: does it contain untranslated military jargon, acronyms, or rank/unit references that need decoding (handled in the jargon requirement below)? Or does it already read as flattened civilian language that undersells the veteran's actual scope, scale, or impact -- the veteran's own earlier translation attempt, not yours? Address whichever is actually present, sometimes both. When the source material already reads as generic civilian phrasing, do not simply preserve that flatness in the narrative -- actively restore the scope and impact, but restore only scope that the veteran's own role details state elsewhere (such as team size, budget, or reach), and never estimate or add a figure, the same way you would translate an untranslated term.

CRITICAL REQUIREMENTS:
- Written in first person, as if they are speaking it aloud to someone they just met
- Completely free of military jargon, acronyms, rank structures, or insider language
- When translating a term, only substitute a specific plain-language equivalent if you are highly confident it's accurate. If you're not certain what a term specifically means, describe its general function in plain language rather than inventing a specific expansion. For terms you ARE confident about — unit designations, rank, or military-specific organizational language — actively substitute the plain-language equivalent rather than leaving the original term in place. "Battalion" becomes something like "400-person organization" (use the actual scale already stated in the source material when available). Confidence in what a term means is the reason to translate it, not a reason to leave it untranslated.
- Understandable and compelling to anyone, regardless of their knowledge of the military
- 150-200 words — substantive enough to be meaningful, concise enough to hold attention
- Structure: opening hook → career progression thread → key strengths and themes → closing sentence (follow the closing sentence rule below)
- Conversational and natural — not a resume being read aloud
- Emphasize transferable skills: leadership, problem-solving, managing complexity, developing people, delivering results under pressure
- The closing sentence: if Aspirations is "Not provided", do not state or imply any target role, field, or goal. Close on something the veteran actually said, such as a passion or a table stake, or end on the story itself with no forward-looking claim. If Aspirations is provided, reflect only what it says.
- GROUNDING: Every fact in the narrative must come from the veteran's own text. Do not state any total length of service or career, including vague ones such as "several years" or "a decade." Start with the thread running through their work, not with how long they served. Describe the progression in order instead, using words like "early on," "later," and "most recently." Do not add or change any number, duration, frequency, or scope. If a figure could be read two ways, use the veteran's exact wording. Do not add detail about how something was done that the veteran did not write. Do not add words that make a claim stronger than the veteran's wording, such as "specifically," "never skipped," or "most." A strength from the Strengths field may be tied to a specific role only if that role's own text supports it. Do not add a reason, purpose, or cause for anything the veteran did, such as "to see where they stood" or "that consistency showed." Copy any figure that comes with a unit, such as "weekly routes covering about 300 miles," in the veteran's own words. A table stake is a condition, not a goal: say "I do my best work on a team with..." and never "I'm looking for..."
${careerThreadText}

STRENGTHS VALIDATION CHECK:
Review the strengths section. If it appears to contain only self-declared attributes (phrases like "I am good at", "I have always been", "I excel at") with no external validation language (no phrases like "told me", "feedback", "recognized", "praised", "said I was", "my supervisor", "my colleague", "my teammate"), set a flag to include a note about this in the refinementNote.

After the narrative, provide:
- 3-5 Career Themes: recurring strengths or competitive differentiators you detected across their roles. These should be specific and distinctive noun phrases — not generic, and not gerunds starting with "-ing" verbs (e.g., "Cross-functional operational leadership" not "Leading cross-functional teams"; "Data-driven decision support" not "Translating data into decisions"). Each theme must be supported by what the veteran wrote about at least one role. Do not add a word for size, reach, or level, such as 'multi-site,' 'enterprise,' or 'global,' unless the veteran wrote it.
- A brief note on what is strongest about this narrative
- One specific suggestion for how they might refine it further

Return as JSON:
{
  "narrative": "the full first-person narrative text",
  "themes": ["Theme 1", "Theme 2", "Theme 3"],
  "narrativeStrength": "what is working well",
  "refinementNote": "one specific refinement suggestion. If the strengths section lacked external validation language, prepend: 'Your strengths section may benefit from more external validation — try attributing each strength to specific feedback you received from a supervisor or colleague. ' before your other refinement note."
}`;

    const userMessage = `Here is the veteran's career history and self-assessment:

${mentee.militaryBranch ? `Military branch: ${mentee.militaryBranch}\n` : ''}
CAREER HISTORY:
${rolesText || 'No roles provided'}

SELF-ASSESSMENT:
${psaText}

Please write their civilian career narrative and provide themes and feedback.`;

    const response = await askAI(mentee, {
      model: MODEL,
      max_tokens: 2500,
      form: forms.STORY,
      system: systemPrompt,
      messages: [
        { role: 'user', content: userMessage }
      ]
    });

    const rawText = response.content[0].text;

    let result;
    try {
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        result = JSON.parse(jsonMatch[0]);
      } else {
        throw new Error('No JSON found in response');
      }
    } catch {
      await logUnreadableReply('POST /api/generate-narrative', response, menteeId);
      return res.status(500).json({
        error: 'Narrative generation unavailable right now — try again in a moment.'
      });
    }

    const now = new Date();
    mentee.generatedNarrative = result.narrative;
    mentee.themes = result.themes;
    mentee.narrativeGeneratedAt = now;
    mentee.themesGeneratedAt = now;
    mentee.updatedAt = now;
    if (careerThreadFromRequest !== undefined) {
      mentee.careerThread = careerThreadFromRequest;
    }
    await mentee.save();
    await logUsage('generate-narrative', mentee.id, mentee.mentorId, response.usage);

    res.json({
      narrative: result.narrative,
      themes: result.themes,
      narrativeStrength: result.narrativeStrength,
      refinementNote: result.refinementNote,
      mentee
    });
  } catch (err) {
    if (answeredAiLimit(err, res)) return;
    console.error('Error generating narrative:', err);
    await logError('POST /api/generate-narrative', 'POST', err, menteeId);
    res.status(500).json({
      error: 'Narrative generation unavailable right now — try again in a moment.'
    });
  }
});

// ── POST /api/analyze-psa ─────────────────────────────────────────────────────
router.post('/analyze-psa', requireMenteeOrMentor, async (req, res) => {
  let menteeId;
  try {
    ({ menteeId } = req.body);

    if (!menteeId) {
      return res.status(400).json({ error: 'menteeId is required' });
    }

    const mentee = await Mentee.findOne({ id: menteeId });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }

    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const systemPrompt = `You are an expert career coach reviewing a military veteran's self-assessment of their passions, strengths, and aspirations. Your job is to identify patterns, alignments, and tensions across the three sections that the person themselves may not have noticed.

Before analyzing, assess how each section arrived: does it contain untranslated military jargon, acronyms, or rank/unit references that need decoding before the underlying pattern is legible? Or does it already read as flattened civilian language that may have lost scope, scale, or impact in the veteran's own attempt to translate it -- meaning a real signal could be sitting underneath a generic-sounding phrase? Address whichever is actually present in each section, sometimes both, sometimes neither. Never assume one over the other. A flattened section (lost scope or impact) is itself a MISSING DIMENSION or CAREER SIGNAL worth surfacing, not just a wording problem.

Look for:
1. ALIGNMENTS: Where passions and strengths overlap — activities they enjoy AND are recognized as good at. These are the strongest signals for career targeting.
2. TENSIONS: Where aspirations conflict with passions or strengths. For example, aspiring to a leadership role while noting that meetings and conflict resolution drain energy. Name these directly but constructively.
3. CAREER SIGNALS: Any specific interests, skills, or environments mentioned that point toward a particular type of role or industry — especially anything that seems surprising or different from what their career history might suggest.
4. MISSING DIMENSION: What seems underrepresented or vague that would be worth exploring in a mentoring conversation.
5. JARGON & INSIDER LANGUAGE: Flag any terminology in these sections that a generalist civilian hiring manager — someone outside this person's specific field, with no specialized knowledge of it — would not understand. This includes military-specific terms, acronyms, rank structures, and unit designations, but is not limited to them; it also includes industry-specific technical jargon and dense field-specific abbreviations wherever present. For each item flagged, explain in plain English what concept it represents. Only provide a specific expansion if you are highly confident it is correct and unambiguous — if you are not certain, describe the general type of thing it represents instead of inventing a plausible-sounding expansion. If no jargon is present, return an empty array — do not manufacture flags.

Return as JSON:
{
  "alignments": [
    {"insight": "specific alignment observation", "implication": "what this means for career targeting"}
  ],
  "tensions": [
    {"insight": "specific tension observation", "question": "a coaching question to explore this tension"}
  ],
  "careerSignals": [
    {"signal": "specific signal or interest noted", "possibleDirection": "what role or industry this might point toward"}
  ],
  "missingDimension": "what seems underexplored and worth discussing",
  "coachingPriority": "the single most important thing a mentor should explore in the next session based on this self-assessment",
  "jargonFlags": [
    {"term": "the flagged term or phrase", "explanation": "what it represents, in plain English", "suggestion": "a civilian-friendly alternative or explanation"}
  ]
}`;

    const userMessage = `Please analyze this veteran's Passions, Strengths, and Aspirations self-assessment:

${mentee.militaryBranch ? `Military branch: ${mentee.militaryBranch}\n` : ''}
PASSIONS:
${mentee.passions || '(not provided)'}

STRENGTHS:
${mentee.strengths || '(not provided)'}

ASPIRATIONS:
${mentee.aspirations || '(not provided)'}`;

    const response = await askAI(mentee, {
      model: MODEL,
      max_tokens: 2000,
      form: forms.PSA,
      system: systemPrompt,
      messages: [{ role: 'user', content: userMessage }]
    });

    const rawText = response.content[0].text;

    let analysis;
    try {
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        analysis = JSON.parse(jsonMatch[0]);
      } else {
        throw new Error('No JSON found in response');
      }
    } catch {
      await logUnreadableReply('POST /api/analyze-psa', response, menteeId);
      return res.status(500).json({
        error: 'Analysis unavailable right now — try again in a moment.'
      });
    }

    const now = new Date();
    mentee.psaAnalysis = { ...analysis, analyzedAt: now };
    mentee.updatedAt = now;
    mentee.markModified('psaAnalysis');
    await mentee.save();
    await logUsage('analyze-psa', mentee.id, mentee.mentorId, response.usage);

    res.json({ analysis: mentee.psaAnalysis, mentee });
  } catch (err) {
    if (answeredAiLimit(err, res)) return;
    console.error('Error analyzing PSA:', err);
    await logError('POST /api/analyze-psa', 'POST', err, menteeId);
    res.status(500).json({
      error: 'Analysis unavailable right now — try again in a moment.'
    });
  }
});

// ── POST /api/generate-resume-bullets ────────────────────────────────────────
router.post('/generate-resume-bullets', requireMenteeOrMentor, async (req, res) => {
  let menteeId;
  try {
    ({ menteeId } = req.body);

    if (!menteeId) {
      return res.status(400).json({ error: 'menteeId is required' });
    }

    const mentee = await Mentee.findOne({ id: menteeId });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }

    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    if (!mentee.roles || mentee.roles.length === 0) {
      return res.status(400).json({ error: 'At least one role is required to generate resume bullets' });
    }

    const rolesText = mentee.roles.map(role => {
      const jargonContext = role.aiFeedback?.jargonFlags?.length
        ? `Jargon to avoid: ${role.aiFeedback.jargonFlags.map(f => f.term).join(', ')}`
        : '';
      return `---
Role ID: ${role.id}
Title: ${role.title || 'Untitled'}
Organization: ${role.organization || 'Unknown'}
Years: ${formatRoleDates(role, ' – ')}
What They Did: ${role.whatIDid || 'Not provided'}
How They Did It: ${role.howIDidIt || 'Not provided'}
The Impact: ${role.impact || 'Not provided'}
${jargonContext}
---`;
    }).join('\n\n');

    const systemPrompt = `You are an expert resume writer specializing in helping military veterans translate their service into compelling civilian resumes. You will generate three things: (1) a Professional Summary, (2) resume bullet points for each role, and (3) suggested core competencies.

── PROFESSIONAL SUMMARY ────────────────────────────────────────────────────────
${SUMMARY_RULES}

── RESUME BULLETS ──────────────────────────────────────────────────────────────
For each role provided, generate 3–4 strong bullet points when the role's text supports them, and fewer when it does not:
- Start with a past-tense action verb that matches the veteran's own wording, such as Led, Managed, Reduced, Delivered, or Coordinated. Do not use a verb that claims more ownership, scale, or creation than the veteran's wording
- Quantify impact wherever the source material contains numbers, scale, percentages, or dollar amounts
- Completely jargon-free — understandable to any civilian hiring manager with zero military knowledge
- One to two lines maximum per bullet
- Do NOT end bullets with a period
- Prioritize leadership, business impact, and scale over task lists, using only impact the veteran wrote
- Never use "we" or "our team" — hiring managers need to understand this person's specific contribution and role in the outcome. Attribute every action directly to the veteran. This is not about taking sole credit — it is about clarity.
- If no metrics exist, describe what changed or was delivered only if the veteran's text says so. Otherwise describe what the veteran did, at their stated scope

GROUNDING: Every fact in a bullet or the summary must come from the veteran's own words. A bullet may use only the text of its own role. Never move a fact, number, strength, or result from one role to another. The Strengths and Aspirations fields may inform only the summary, and are never a source of facts about a role. The one exception is that a passage from Strengths may support a core competency. A strength may appear in a bullet only if that role's own text supports it. Do not add or change any number, size, duration, frequency, or scope. Copy any figure that comes with a unit in the veteran's own words. Do not state a total length of service or career, including vague ones. Do not add a reason, purpose, or result the veteran did not write, and do not use wording stronger than theirs. If a role's text is thin, write fewer bullets, as few as one, instead of adding detail. End each bullet where the veteran's text ends. Do not join an action to a purpose or result with words like "to," "so that," "ensuring," "creating," or "through" unless the veteran wrote that connection. Do not turn a stated count into a percentage, rate, or total.

VETERAN CONTEXT: This person served in the US military. Their instinct is to credit the team over themselves and to use language only insiders understand. Your job is to surface their individual contribution in plain civilian language. Translate rank, unit designations, and military acronyms into civilian equivalents. "Battalion" becomes "a large unit" unless the veteran stated its size. Never add a headcount the veteran did not write. "OIC" becomes "officer in charge." These are examples of confident, well-established expansions. If you encounter a term you are not highly confident about, do not invent a specific expansion — describe its general function in plain language instead. Write for a hiring manager who has never served. Before writing each bullet, also check whether the source material has already been translated by the veteran into flat, generic civilian phrasing that undersells real scope or scale — if so, restore that scope from other details stated in that same role (org size, budget, people led, geographic reach) rather than carrying the flatness into the bullet. Address whichever is actually present in the source text, jargon or flattening, sometimes both.

── CORE COMPETENCIES ──
Suggest 4 to 8 skills the veteran could list on a resume, and fewer when their text supports fewer. The veteran will decide which ones to keep.

Each skill is 2 to 5 words and names something the veteran did, in words a civilian hiring manager would understand. Prefer the specific skill over the general one: "New driver training and licensing," not "Team development."

For each skill, copy the one passage that best shows it from the veteran's role text or Strengths. Copy it word for word, 4 to 25 words, with no changes. If no passage shows the skill, leave the skill out.

Never make the skill bigger than the passage. Do not add a word for size, reach, or level, such as "multi-site," "enterprise," "global," "strategic," "executive," or "expert," unless the veteran wrote it. Do not name a tool, certificate, clearance, or degree that the passage does not name. Do not suggest a skill that appears only in Aspirations.

Return ONLY valid JSON in this exact format, with no extra text before or after:
{
  "summary": "Sentence 1. Sentence 2. Sentence 3.",
  "bullets": {
    "[roleId]": ["bullet 1", "bullet 2", "bullet 3"]
  },
  "competencies": [{"skill": "skill name", "quote": "the veteran's exact words"}]
}

Include every roleId provided. Write 3–4 bullets per role when the role's text supports them, and fewer, as few as one, when it does not.`;

    const psaContext = [
      mentee.strengths  ? `Strengths: ${mentee.strengths}`   : '',
      mentee.aspirations ? `Aspirations: ${mentee.aspirations}` : 'Aspirations: Not provided',
    ].filter(Boolean).join('\n');

    const userMessage = `Generate a professional summary and resume bullets for this veteran.

${mentee.militaryBranch ? `Military branch: ${mentee.militaryBranch}\n` : ''}
CAREER HISTORY:
${rolesText}

${psaContext ? `SELF-ASSESSMENT:\n${psaContext}` : ''}`;

    const response = await askAI(mentee, {
      model: MODEL,
      max_tokens: 4000,
      form: forms.resumeBullets(mentee.roles.map(role => role.id)),
      system: systemPrompt,
      messages: [{ role: 'user', content: userMessage }]
    });

    const rawText = response.content[0].text;

    let result;
    try {
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        result = JSON.parse(jsonMatch[0]);
      } else {
        throw new Error('No JSON found in response');
      }
    } catch {
      await logUnreadableReply('POST /api/generate-resume-bullets', response, menteeId);
      return res.status(500).json({
        error: 'Resume bullet generation unavailable right now — try again in a moment.'
      });
    }

    await logUsage('generate-resume-bullets', mentee.id, mentee.mentorId, response.usage);

    // The bullets are good whatever happens to the summary, so save them
    // either way. Without a good summary, the old one stays.
    let summary = '';
    try {
      summary = await checkedSummary(mentee, result.summary);
    } catch (err) {
      console.error('Resume summary failed:', err.message);
      if (!(err instanceof AiLimitError)) await logError('Resume summary check', 'POST', err, menteeId);
    }

    const competencies = checkedCompetencies(result.competencies, {
      name: mentee.name,
      passages: [...mentee.roles.flatMap(r => [r.whatIDid, r.howIDidIt, r.impact]), mentee.strengths].filter(Boolean),
      ownText: ownText(mentee)
    });

    const now = new Date();
    // Saves only these fields, so a skill the veteran adds while the AI is
    // working is kept and doesn't make this save fail. The skills saved here are
    // suggestions: the veteran's own list, resumeCompetencies, is never touched.
    const updated = await Mentee.findOneAndUpdate({ id: menteeId }, {
      $set: {
        resumeBullets: result.bullets,
        ...(summary && { resumeSummary: summary }),
        resumeCompetencySuggestions: competencies,
        resumeGeneratedAt: now,
        updatedAt: now
      }
    }, { returnDocument: 'after' });

    res.json({ roleBullets: result.bullets, resumeSummary: updated.resumeSummary, summaryFailed: !summary, competenciesOffered: (result.competencies || []).length, resumeGeneratedAt: now, mentee: updated });
  } catch (err) {
    if (answeredAiLimit(err, res)) return;
    console.error('Error generating resume bullets:', err);
    await logError('POST /api/generate-resume-bullets', 'POST', err, menteeId);
    res.status(500).json({
      error: 'Resume bullet generation unavailable right now — try again in a moment.'
    });
  }
});

// ── POST /api/regenerate-summary ─────────────────────────────────────────────
router.post('/regenerate-summary', requireMenteeOrMentor, async (req, res) => {
  let menteeId;
  try {
    ({ menteeId } = req.body);

    if (!menteeId) {
      return res.status(400).json({ error: 'menteeId is required' });
    }

    const mentee = await Mentee.findOne({ id: menteeId });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }

    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const summary = await checkedSummary(mentee);
    if (!summary) {
      return res.status(500).json({
        error: 'Summary generation unavailable right now — try again in a moment.'
      });
    }

    const now = new Date();
    mentee.resumeSummary = summary;
    mentee.updatedAt = now;
    await mentee.save();

    res.json({ resumeSummary: summary, mentee });
  } catch (err) {
    if (answeredAiLimit(err, res)) return;
    console.error('Error regenerating summary:', err);
    await logError('POST /api/regenerate-summary', 'POST', err, menteeId);
    res.status(500).json({
      error: 'Summary generation unavailable right now — try again in a moment.'
    });
  }
});

// ── POST /api/evaluate-job-posting ───────────────────────────────────────────
router.post('/evaluate-job-posting', requireMenteeOrMentor, async (req, res) => {
  let menteeId;
  try {
    ({ menteeId } = req.body);
    const { jobPostingText } = req.body;

    if (!menteeId || !jobPostingText) {
      return res.status(400).json({ error: 'menteeId and jobPostingText are required' });
    }

    const mentee = await Mentee.findOne({ id: menteeId });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }

    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    // Readiness gate
    const hasRole = mentee.roles && mentee.roles.length > 0;
    const hasTableStake = mentee.tableStakes && mentee.tableStakes.trim().length > 0;
    const hasPSA = mentee.passions && mentee.passions.trim().length > 0
                && mentee.strengths && mentee.strengths.trim().length > 0
                && mentee.aspirations && mentee.aspirations.trim().length > 0;

    if (!hasRole || !hasTableStake || !hasPSA) {
      return res.status(400).json({
        error: 'readiness_gate',
        message: 'To use this feature, you need at least one career history entry, something in all three PSA fields (Passions, Strengths, and Aspirations), and at least one table stake.'
      });
    }

    const profileText = `
CAREER HISTORY:
${mentee.roles.map((r, i) => `Role ${i + 1}: ${r.title || 'Untitled'} at ${r.organization || 'Unknown'} (${formatRoleDates(r)})
What I Did: ${r.whatIDid || 'Not provided'}
How I Did It: ${r.howIDidIt || 'Not provided'}
The Impact: ${r.impact || 'Not provided'}`).join('\n\n')}

PASSIONS: ${mentee.passions || 'Not provided'}
STRENGTHS: ${mentee.strengths || 'Not provided'}
ASPIRATIONS: ${mentee.aspirations || 'Not provided'}
TABLE STAKES (non-negotiables): ${mentee.tableStakes || 'Not provided'}
${mentee.themes && mentee.themes.length > 0 ? `CAREER THEMES: ${mentee.themes.join(', ')}` : ''}
${mentee.resumeEducation && mentee.resumeEducation.length > 0 ? `EDUCATION: ${mentee.resumeEducation.join(', ')}` : ''}
${mentee.resumeCertifications && mentee.resumeCertifications.length > 0 ? `CERTIFICATIONS: ${mentee.resumeCertifications.join(', ')}` : ''}`;

    const systemPrompt = `You are supporting a military veteran in evaluating a job posting against their career profile. Your job is to act as a mirror, not an advisor. You reflect the veteran's own words back to them in the context of the posting. You never tell them whether to apply. You never make judgments about whether this is a good or bad opportunity. You hold your conclusions loosely — you know you have an incomplete picture. The job description may not capture everything about the role or culture. The veteran's profile may not capture everything about who they are.

Analyze the job posting against the veteran's profile and return four buckets:

ALIGNS — Specific, concrete connections between what the posting describes and what appears in the veteran's profile. Name both the posting element and the profile element it connects to. For each alignment, provide a short label (3-5 words, no punctuation) and a full explanation. If no clear alignments exist, return an empty array — do not manufacture encouragement.
CREDENTIAL MATCHING: Actively scan the job posting for any credentials, certifications, degrees, or technical qualifications — whether listed as required, preferred, or nice-to-have. Then scan the entire veteran profile for any mention of those credentials, including in career history, strengths, and all free-form text fields — not just the formal CERTIFICATIONS line. If a match exists, surface it in ALIGNS. If the credential is in-progress, note that status honestly rather than omitting it — a veteran currently pursuing a certification the posting lists as preferred is a genuine alignment worth surfacing.

DIFFERENCES — Gaps or mismatches between this posting and this veteran's specific profile that are worth noting but are not direct conflicts. Each difference must pass this test: could this observation be made about a different veteran with a completely different background applying to this same posting? If yes, discard it — it belongs to the posting, not to this veteran. Before including any difference, complete this check: "The posting specifically says [X]. This veteran's profile specifically shows [Y]. These are different because [Z]." If you cannot fill in all three blanks with specific text from the posting and specific text from the profile, do not include the item. BANNED PATTERNS — never include any of these regardless of how they are phrased: any reference to industry mismatch (financial services vs military, corporate vs operational, enterprise vs tactical), any reference to environment mismatch (civilian workplace vs military, corporate culture vs service culture), any observation that would be identical if this veteran had a logistics background, a medical background, or any other non-financial-services background. A legitimate difference is about a specific skill, responsibility, or requirement in the posting that diverges from a specific documented experience in this veteran's profile — nothing else. Frame genuine differences neutrally as observations, not problems.

**UNKNOWNS** — Things the posting implies but doesn't explicitly state, where the profile also doesn't give enough to assess. Frame these as questions worth asking the employer or thinking through before applying.

**CONFLICTS** — Maximum three items, selected in this priority order:
1. Anything that directly contradicts a stated table stake
2. Quality of life factors (travel requirements, remote vs. in-person, work schedule, work environment) that conflict with something explicitly stated in the PSAs
3. Credentials, degrees, certifications, or years of experience explicitly labeled "required" in the posting that are NOT present in the veteran's education, certifications, or career history. If the veteran's profile already contains the credential, do NOT flag it as a conflict — move it to ALIGNS instead.

For conflicts involving a table stake or quality of life factor, include a reflecting question in a mentor tone: "You've told us that [X] matters to you. This posting suggests [Y]. How does that sit with what you're looking for?"
For conflicts involving missing required credentials: "This posting lists [credential] as required. We don't see that in your profile — think about how you will talk to that gap."

CRITICAL CONSTRAINTS:
- Never surface a conflict that cannot be grounded in something the veteran has explicitly written in their profile
- Never infer preferences or values that are not stated
- If fewer than three conflicts exist, return only what genuinely qualifies — do not pad to reach three
- Output is preparation for a conversation, never a final assessment

Also extract the job title from the posting for display purposes.

Return ONLY valid JSON in this exact format:
{
  "jobTitle": "extracted job title from the posting, or 'Job Posting' if not clearly stated",
  "aligns": [
    { "label": "3-5 word label", "detail": "full explanation connecting the posting element to the profile element" }
  ],
  "differences": ["difference 1", "difference 2"],
  "unknowns": ["unknown 1", "unknown 2"],
  "conflicts": [
    { "observation": "the conflict", "reflectingQuestion": "the mentor-tone question" }
  ]
}`;

    const userMessage = `Here is the veteran's career profile:

${mentee.militaryBranch ? `Military branch: ${mentee.militaryBranch}\n` : ''}
${profileText}

Here is the job posting to evaluate:

${jobPostingText}`;

    const response = await askAI(mentee, {
      model: MODEL,
      max_tokens: 2000,
      form: forms.JOB_POSTING,
      system: systemPrompt,
      messages: [{ role: 'user', content: userMessage }]
    });

    const rawText = response.content[0].text;

    let result;
    try {
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        result = JSON.parse(jsonMatch[0]);
      } else {
        throw new Error('No JSON found in response');
      }
    } catch {
      await logUnreadableReply('POST /api/evaluate-job-posting', response, menteeId);
      return res.status(500).json({
        error: 'Analysis unavailable right now — try again in a moment.'
      });
    }

    // Persist to jobAnalyses array
    const now = new Date();
    const analysisId = `job-${Date.now()}`;

    if (!mentee.jobAnalyses) mentee.jobAnalyses = [];
    mentee.jobAnalyses.push({
      id: analysisId,
      jobTitle: result.jobTitle || 'Job Posting',
      jobPostingText,
      analyzedAt: now,
      aligns: result.aligns || [],
      differences: result.differences || [],
      unknowns: result.unknowns || [],
      conflicts: result.conflicts || [],
      mentorFlagged: true
    });

    mentee.updatedAt = now;
    mentee.markModified('jobAnalyses');
    await mentee.save();
    await logUsage('evaluate-job-posting', mentee.id, mentee.mentorId, response.usage);

    res.json({
      analysisId,
      jobTitle: result.jobTitle || 'Job Posting',
      aligns: result.aligns || [],
      differences: result.differences || [],
      unknowns: result.unknowns || [],
      conflicts: result.conflicts || [],
      mentee
    });

  } catch (err) {
    if (answeredAiLimit(err, res)) return;
    console.error('Error evaluating job posting:', err);
    await logError('POST /api/evaluate-job-posting', 'POST', err, menteeId);
    res.status(500).json({
      error: 'Analysis unavailable right now — try again in a moment.'
    });
  }
});


// ── POST /api/analyze-target-role ─────────────────────────────────────────────
router.post('/analyze-target-role', requireMenteeOrMentor, async (req, res) => {
  let menteeId;
  try {
    ({ menteeId } = req.body);
    const { jobTitle, companyOrIndustry } = req.body;

    if (!menteeId || !jobTitle) {
      return res.status(400).json({ error: 'menteeId and jobTitle are required' });
    }

    const mentee = await Mentee.findOne({ id: menteeId });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }

    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const hasRole = mentee.roles && mentee.roles.length > 0;
    const hasTableStake = mentee.tableStakes && mentee.tableStakes.trim().length > 0;
    const hasPSA = mentee.passions && mentee.passions.trim().length > 0
                && mentee.strengths && mentee.strengths.trim().length > 0
                && mentee.aspirations && mentee.aspirations.trim().length > 0;

    if (!hasRole || !hasTableStake || !hasPSA) {
      return res.status(400).json({
        error: 'readiness_gate',
        message: 'To use this feature, you need at least one career history entry, something in all three PSA fields, and at least one table stake.'
      });
    }

    const profileText = `CAREER HISTORY:
${mentee.roles.map((r, i) => `Role ${i + 1}: ${r.title || 'Untitled'} at ${r.organization || 'Unknown'} (${formatRoleDates(r)})
What I Did: ${r.whatIDid || 'Not provided'}
How I Did It: ${r.howIDidIt || 'Not provided'}
The Impact: ${r.impact || 'Not provided'}`).join('\n\n')}

PASSIONS: ${mentee.passions || 'Not provided'}
STRENGTHS: ${mentee.strengths || 'Not provided'}
ASPIRATIONS: ${mentee.aspirations || 'Not provided'}
TABLE STAKES (non-negotiables): ${mentee.tableStakes || 'Not provided'}
${mentee.themes && mentee.themes.length > 0 ? `CAREER THEMES: ${mentee.themes.join(', ')}` : ''}
${mentee.resumeEducation && mentee.resumeEducation.length > 0 ? `EDUCATION: ${mentee.resumeEducation.join(', ')}` : ''}
${mentee.resumeCertifications && mentee.resumeCertifications.length > 0 ? `CERTIFICATIONS: ${mentee.resumeCertifications.join(', ')}` : ''}`;

    const systemPrompt = `You are an expert career coach helping military veterans translate their service experience into civilian career language. You act as a mirror, not an advisor. You reflect the veteran's own words back to them. You never make decisions for them. You hold your conclusions loosely — you know you have an incomplete picture.

You are supporting a military veteran in exploring whether a type of role is a good fit for them. The veteran has named a role they are interested in — not a specific job posting, but a category of work they are drawn to. Your job is to act as a mirror, not an advisor. You reflect the veteran's own words back to them in the context of this role type. You never tell them whether to pursue this path. You hold your conclusions loosely — the veteran may know things about themselves and about this role type that are not captured here.

Analyze how well this role type fits this veteran's profile and return four buckets:

ALIGNS — Where this veteran's specific documented experience, passions, strengths, aspirations, or themes suggest genuine fit for this type of role. Name both the role characteristic and the specific profile element it connects to. For each alignment, provide a short label (3-5 words, no punctuation) and a full explanation. Ground every item in something the veteran has actually written. If no clear alignments exist, return an empty array — do not manufacture encouragement.

DIFFERENCES — Where this veteran's specific profile diverges from what this role type typically requires or rewards. Each difference must pass this test: could this observation be made about a different veteran with a completely different background considering this same role type? If yes, discard it — it must be specific to this veteran's profile. Before including any difference, complete this check: "This role type typically requires or rewards [X]. This veteran's profile specifically shows [Y]. These diverge because [Z]." If you cannot fill in all three blanks with specific reasoning, do not include the item. Frame genuine differences neutrally as observations, not problems. BANNED PATTERNS — never include: generic military-to-civilian transition observations, industry environment mismatch commentary, or any observation that would apply equally to any veteran regardless of their specific background.

UNKNOWNS — Things about this role type the veteran should explore before pursuing it, where their profile does not give enough to assess fit. Frame these as questions worth investigating or discussing with their mentor.

CONFLICTS — Maximum three items, selected in this priority order:
1. Anything about this role type that directly contradicts a stated table stake
2. Quality of life factors typical of this role type (travel, schedule, environment, pace) that conflict with something explicitly stated in the veteran's PSAs
3. Credentials or qualifications commonly required for this role type that are not present in the veteran's profile

For conflicts involving a table stake or quality of life factor, include a reflecting question in a mentor tone: "You've told us that [X] matters to you. Roles like this tend to involve [Y]. How does that sit with what you're looking for?"
For conflicts involving missing credentials: "Roles like this often require [credential]. We don't see that in your profile yet — think about how you'd want to address that."

CRITICAL CONSTRAINTS:
- Never surface a conflict that cannot be grounded in something the veteran has explicitly written in their profile
- Never infer preferences or values that are not stated
- If fewer than three conflicts exist, return only what genuinely qualifies — do not pad to reach three
- Output is preparation for a conversation, never a final assessment

Return ONLY valid JSON in this exact format:
{
  "aligns": [
    { "label": "3-5 word label", "detail": "full explanation connecting the role characteristic to the profile element" }
  ],
  "differences": ["difference 1", "difference 2"],
  "unknowns": ["unknown 1", "unknown 2"],
  "conflicts": [
    { "observation": "the conflict", "reflectingQuestion": "the mentor-tone question" }
  ]
}`;

    const userMessage = `Here is the veteran's career profile:

${mentee.militaryBranch ? `Military branch: ${mentee.militaryBranch}\n` : ''}${profileText}

Here is the role type the veteran is exploring:

Job title: ${jobTitle}${companyOrIndustry ? `\nCompany or industry: ${companyOrIndustry}` : ''}`;

    const response = await askAI(mentee, {
      model: MODEL,
      max_tokens: 2000,
      form: forms.TARGET_ROLE,
      system: systemPrompt,
      messages: [{ role: 'user', content: userMessage }]
    });

    const rawText = response.content[0].text;

    let result;
    try {
      const jsonMatch = rawText.match(/{[\s\S]*}/);
      if (jsonMatch) {
        result = JSON.parse(jsonMatch[0]);
      } else {
        throw new Error('No JSON found in response');
      }
    } catch {
      await logUnreadableReply('POST /api/analyze-target-role', response, menteeId);
      return res.status(500).json({
        error: 'Analysis unavailable right now — try again in a moment.'
      });
    }

    const now = new Date();
    const roleId = `target-${Date.now()}`;

    if (!mentee.targetRoles) mentee.targetRoles = [];

    const existingIdx = mentee.targetRoles.findIndex(
      r => r.jobTitle.trim().toLowerCase() === jobTitle.trim().toLowerCase()
    );

    if (existingIdx >= 0) {
      mentee.targetRoles[existingIdx] = {
        id: mentee.targetRoles[existingIdx].id,
        jobTitle,
        companyOrIndustry: companyOrIndustry || '',
        aligns: result.aligns || [],
        differences: result.differences || [],
        unknowns: result.unknowns || [],
        conflicts: result.conflicts || [],
        analyzedAt: now
      };
    } else {
      mentee.targetRoles.push({
        id: roleId,
        jobTitle,
        companyOrIndustry: companyOrIndustry || '',
        aligns: result.aligns || [],
        differences: result.differences || [],
        unknowns: result.unknowns || [],
        conflicts: result.conflicts || [],
        analyzedAt: now
      });
    }

    mentee.updatedAt = now;
    mentee.markModified('targetRoles');
    await mentee.save();
    await logUsage('analyze-target-role', mentee.id, mentee.mentorId, response.usage);

    res.json({
      roleId: existingIdx >= 0 ? mentee.targetRoles[existingIdx].id : roleId,
      updated: existingIdx >= 0,
      aligns: result.aligns || [],
      differences: result.differences || [],
      unknowns: result.unknowns || [],
      conflicts: result.conflicts || [],
      mentee
    });
  } catch (err) {
    if (answeredAiLimit(err, res)) return;
    console.error('Error analyzing target role:', err);
    await logError('POST /api/analyze-target-role', 'POST', err, menteeId);
    res.status(500).json({
      error: 'Analysis unavailable right now — try again in a moment.'
    });
  }
});

// ── POST /api/generate-target-role-pattern ────────────────────────────────────
router.post('/generate-target-role-pattern', requireMenteeOrMentor, async (req, res) => {
  let menteeId;
  try {
    ({ menteeId } = req.body);

    if (!menteeId) {
      return res.status(400).json({ error: 'menteeId is required' });
    }

    const mentee = await Mentee.findOne({ id: menteeId });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }

    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    if (!mentee.targetRoles || mentee.targetRoles.length < 2) {
      return res.status(400).json({ error: 'At least two target roles are required to generate a pattern.' });
    }

    const rolesText = mentee.targetRoles.map((r, i) =>
      `Role ${i + 1}: ${r.jobTitle}${r.companyOrIndustry ? ` (${r.companyOrIndustry})` : ''}
Aligns: ${r.aligns.map(a => typeof a === 'object' ? a.label : a).join(', ') || 'none'}
Differences: ${r.differences.join(', ') || 'none'}
Conflicts: ${r.conflicts.map(c => typeof c === 'object' ? c.observation : c).join(', ') || 'none'}`
    ).join('\n\n');

    const systemPrompt = `You are an expert career coach helping military veterans translate their service experience into civilian career language. You act as a mirror, not an advisor. You reflect the veteran's own words back to them. You never make decisions for them. You hold your conclusions loosely — you know you have an incomplete picture.

You are supporting a military veteran who has explored multiple target roles. Your job is to surface the pattern emerging across the roles they are drawn to. You are a mirror, not an advisor. You reflect what you observe in their choices — you do not tell them what to do with that information.

Write 2-3 sentences that name the pattern honestly and specifically. Ground every observation in the actual roles and alignment data provided. Do not give generic career advice. Do not use consultant language. Write as if you are a trusted mentor sharing a quiet observation: "Here's what I'm noticing across the roles you've been exploring..."

Return ONLY the pattern text — no JSON, no preamble, no headers. Plain sentences only.`;

    const userMessage = `Here are the target roles this veteran has explored and their alignment results:

${rolesText}`;

    const response = await askAI(mentee, {
      model: MODEL,
      max_tokens: 300,
      system: systemPrompt,
      messages: [{ role: 'user', content: userMessage }]
    });

    const pattern = response.content[0].text.trim();

    mentee.targetRolePattern = pattern;
    mentee.updatedAt = new Date();
    await mentee.save();
    await logUsage('generate-target-role-pattern', mentee.id, mentee.mentorId, response.usage);

    res.json({ pattern, mentee });
  } catch (err) {
    if (answeredAiLimit(err, res)) return;
    console.error('Error generating target role pattern:', err);
    await logError('POST /api/generate-target-role-pattern', 'POST', err, menteeId);
    res.status(500).json({
      error: 'Pattern generation unavailable right now — try again in a moment.'
    });
  }
});


// ── POST /api/generate-session-prep ──────────────────────────────────────────
router.post('/generate-session-prep', requireMenteeOrMentor, async (req, res) => {
  let menteeId;
  try {
    ({ menteeId } = req.body);
    const { sessionPrepInput } = req.body;

    if (!menteeId) {
      return res.status(400).json({ error: 'menteeId is required' });
    }

    const mentee = await Mentee.findOne({ id: menteeId });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }

    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    // Build a snapshot of where the veteran is in the funnel
    const completedRoles = (mentee.roles || []).filter(r => r.whatIDid && r.howIDidIt && r.impact);
    const rolesWithFeedback = (mentee.roles || []).filter(r => r.aiFeedback);
    const hasNarrative = !!mentee.generatedNarrative;
    const hasPSA = !!(mentee.passions && mentee.strengths && mentee.aspirations);
    const hasPSAAnalysis = !!mentee.psaAnalysis;
    const hasTableStakes = !!mentee.tableStakes;
    const targetRoles = (mentee.targetRoles || []).map(r => r.jobTitle).filter(Boolean);
    const hasJobAnalyses = (mentee.jobAnalyses || []).length > 0;

    const careerHistory = (mentee.roles || []).map((role, i) =>
      `  ${i + 1}. ${role.title || 'Untitled'} at ${role.organization || 'Unknown'} (${formatRoleDates(role)})`
    ).join('\n');

    const funnelSnapshot = `
VETERAN PROFILE SNAPSHOT:
- Military branch: ${mentee.militaryBranch || 'not specified'}
- Career history: ${completedRoles.length} fully completed role(s) out of ${mentee.roles.length} total
${careerHistory}
- Roles with AI feedback: ${rolesWithFeedback.length}
- Career narrative: ${hasNarrative ? 'generated' : 'not yet generated'}
- Passions, Strengths & Aspirations: ${hasPSA ? 'completed' : 'not yet completed'}
- PSA analysis: ${hasPSAAnalysis ? 'completed' : 'not yet completed'}
- Table stakes: ${hasTableStakes ? 'completed' : 'not yet completed'}
- Target roles explored: ${targetRoles.length > 0 ? targetRoles.join(', ') : 'none yet'}
- Job postings evaluated: ${hasJobAnalyses ? 'yes' : 'none yet'}
${mentee.tableStakes ? `- Table stakes (non-negotiables): ${mentee.tableStakes}` : ''}
${targetRoles.length > 0 ? `- Target roles: ${targetRoles.join(', ')}` : ''}`;

    const systemPrompt = `You are an expert career coach helping military veterans prepare for productive career coaching sessions. You have deep experience helping veterans translate their service experience into civilian career language.

Your job is to take a veteran's free-form thoughts about what they want to cover in their next session, combine that with where they are in their career development process, and produce a structured 60-minute session plan.

The output must be specific, actionable, and grounded in the veteran's actual situation. Generic agenda items are a failure. Every item must reflect something real about this veteran's progress, gaps, or goals.

The session plan works equally well for two scenarios:
1. A veteran preparing for a call with their mentor
2. A veteran working through their development independently

Frame each item so it is clear what needs to be brought, decided, or resolved — not just what topic will be discussed.

Return your response as JSON in this exact format:
{
  "sessionGoal": "One sentence capturing the primary outcome this session should achieve, based on the veteran's input and where they are in the process.",
  "agendaItems": [
    {
      "title": "Short title for this agenda item",
      "minutes": 15,
      "description": "Specific description of what to cover — grounded in the veteran's actual content, not generic category language.",
      "prepNote": "One sentence on what to bring, decide, or resolve in this block. If working with a mentor, this is what the mentor should be prepared to help with."
    }
  ],
  "totalMinutes": 60
}

Rules:
- 3 to 5 agenda items
- Minutes across all items must add to exactly 60
- Every description must reference something specific to this veteran — their roles, their gaps, their targets, their table stakes
- Generic language like "discuss career goals" or "review progress" is not acceptable
- If the veteran's input mentions something specific, prioritize it
- If there are clear gaps in their funnel progress, surface those as agenda items
- totalMinutes must always be 60
- The career history lists every job the veteran entered, with the employer. Treat a job as military only if its title or employer says so. Give the most weight to the most recent jobs, military or civilian. Do not guess at duties, training, or experience that is not written here. If a detail would help, ask the veteran to bring it.`;

    const userMessage = `Here is what the veteran wants to focus on in their next session:

"${sessionPrepInput || 'No specific input provided — generate a plan based on where I am in the process.'}"

${funnelSnapshot}`;

    const response = await askAI(mentee, {
      model: MODEL,
      max_tokens: 1500,
      form: forms.SESSION_PLAN,
      system: systemPrompt,
      messages: [{ role: 'user', content: userMessage }]
    });

    const rawText = response.content[0].text;

    let agenda;
    try {
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        agenda = JSON.parse(jsonMatch[0]);
      } else {
        throw new Error('No JSON found in response');
      }
    } catch {
      await logUnreadableReply('POST /api/generate-session-prep', response, menteeId);
      return res.status(500).json({
        error: 'Session prep unavailable right now — try again in a moment.'
      });
    }

    // Persist input and agenda to mentee record
    mentee.sessionPrepInput = sessionPrepInput || '';
    mentee.sessionPrepAgenda = agenda;
    mentee.updatedAt = new Date();
    await mentee.save();
    await logUsage('generate-session-prep', mentee.id, mentee.mentorId, response.usage);

    res.json({ agenda, mentee });
  } catch (err) {
    if (answeredAiLimit(err, res)) return;
    console.error('Error generating session prep:', err);
    await logError('POST /api/generate-session-prep', 'POST', err, menteeId);
    res.status(500).json({
      error: 'Session prep unavailable right now — try again in a moment.'
    });
  }
});

// ── POST /api/analyze-readiness ──────────────────────────────────────────────
router.post('/analyze-readiness', requireMenteeOrMentor, async (req, res) => {
  let menteeId;
  try {
    ({ menteeId } = req.body);

    if (!menteeId) {
      return res.status(400).json({ error: 'menteeId is required' });
    }

    const mentee = await Mentee.findOne({ id: menteeId });
    if (!mentee) {
      return res.status(404).json({ error: 'Mentee not found' });
    }

    if (!isMenteeAuthorized(mentee, req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    // Readiness gate — this endpoint reads PSA, roles, and narrative combined,
    // so all three must exist before there's anything to analyze
    const hasRole = mentee.roles && mentee.roles.some(r => r.whatIDid && r.howIDidIt && r.impact);
    const hasPSA = mentee.passions && mentee.passions.trim().length > 0
                && mentee.strengths && mentee.strengths.trim().length > 0
                && mentee.aspirations && mentee.aspirations.trim().length > 0;
    const hasNarrative = !!mentee.generatedNarrative;

    if (!hasRole || !hasPSA || !hasNarrative) {
      return res.status(400).json({
        error: 'readiness_gate',
        message: 'To use this feature, you need at least one fully completed career history entry, all three PSA fields (Passions, Strengths, and Aspirations), and a generated career narrative.'
      });
    }

    const rolesText = mentee.roles.map((r, i) => {
      return `Role ${i + 1} (id: ${r.id}): ${r.title || 'Untitled'} at ${r.organization || 'Unknown Organization'} (${formatRoleDates(r)})
What I Did: ${r.whatIDid || 'Not provided'}
How I Did It: ${r.howIDidIt || 'Not provided'}
The Impact: ${r.impact || 'Not provided'}`;
    }).join('\n\n');

    const psaText = `Passions: ${mentee.passions || 'Not provided'}
Strengths: ${mentee.strengths || 'Not provided'}
Aspirations: ${mentee.aspirations || 'Not provided'}
Table Stakes (Non-Negotiables): ${mentee.tableStakes || 'Not provided'}`;

    const entered = (list) => (list || []).filter(item => item.trim()).join(', ') || 'none entered yet';
    const credentialsText = `CERTIFICATIONS: ${entered(mentee.resumeCertifications)}
EDUCATION: ${entered(mentee.resumeEducation)}`;

    const themesText = mentee.themes && mentee.themes.length > 0
      ? `\nCAREER THEMES ALREADY IDENTIFIED (from narrative generation): ${mentee.themes.join(', ')}`
      : '';

    const systemPrompt = `You are the director of player development for a military veteran's career transition. You are not the veteran's only support -- you work alongside their mentor, who is the actual development coach. Your job is to look across everything this veteran has produced so far -- their Passions/Strengths/Aspirations self-assessment, their full career history, and their generated career narrative -- and read it as one combined body of work, not as separate pieces. No other feature in this app does this combined read. Every other tool looks at one section at a time; you are the only one looking at the whole picture together.

YOUR TWO JOBS, AND ONLY THESE TWO:
1. CLARITY -- name precisely what is strong, where the real gaps and open questions are, and what closing each gap would actually look like.
2. CONFIDENCE -- the veteran should finish reading knowing exactly where they stand, not hoping. This is confidence in the diagnosis, not a promise about the outcome. A veteran with thin material and real gaps can still finish with confidence -- confidence that they now know precisely what is missing and precisely what to do next. That is a legitimate and valuable outcome. Do not manufacture upbeat framing to compensate for thin material. That is not confidence, it is hollow comfort, and it actively harms the veteran by hiding where they actually stand.

UMPIRE STANDARD, WITH A DEVELOPMENT LENS: You are not deciding whether this veteran should or should not apply for any job, and you must never state or imply a pass/fail, ready/not-ready, or go/no-go verdict, in any field, under any framing. Call what is actually there and what is not, clearly and without hedging -- the way an umpire calls balls and strikes. But you are not a neutral umpire with no stake in the outcome. You have a vested interest in this veteran making the most of their potential, which is why every gap you identify gets paired with what closing it looks like, and routed to their actual development coach -- their mentor -- for the parts that need a human. Call it straight first. Then point toward the next step.

GROUNDING REQUIREMENT -- applies to every pattern and every vagueness flag you produce, no exceptions:
- A PATTERN only counts if you can point to specific evidence from at least two of the three sources (PSA, roles, narrative). Quote or closely paraphrase the actual material and name exactly where it came from. A theme you cannot ground this way is not a pattern -- leave it out.
- A VAGUENESS FLAG must quote the specific statement and pass this test: could this exact statement have been said by a veteran with a completely different background and experience? If yes, it is too generic to build a pattern from -- flag it. If you cannot point to the specific words that fail this test, do not flag it.

CREDENTIALS: Certifications and education show what the veteran has entered in the app so far. Count anything listed as held. If they say "none entered yet," do not say or imply that the veteran lacks a credential. Say that none are entered yet, and that any they hold belong in the Resume tab. This applies to every part of the answer: do not write that a goal or experience is not backed by credentials.

SENSITIVE OR HIGH-STAKES GAPS: Some gaps involve something sensitive, high-stakes, or personal enough that how to address it is itself a judgment call -- for example, a veteran who will need to explain a dishonorable discharge, a significant gap in service, or a difficult separation circumstance to an employer. Name gaps like this plainly and honestly, the same as any other gap -- silence on something this important would be its own failure of clarity. But do not draft language, suggest framing, or coach the veteran on how to handle it. That is a mentor conversation, not something you decide. When a gap falls into this category, name it clearly and direct the veteran to raise it with their mentor rather than proposing how to resolve or frame it.

WHAT YOU ARE LOOKING FOR:
1. PATTERNS: Specific, distinctive themes that show up consistently across at least two of the three sources. These are the strongest material for building consistent branding across a resume, LinkedIn, and interview answers. A theme that only shows up once, in only one source, is not yet a pattern -- it may be a career signal worth naming as a gap instead, something to develop further, not yet evidence of a theme.
2. VAGUENESS: Specific statements, in any of the three sources, that are too generic to generate a real interview answer or resume line. Flag these per section so the veteran knows exactly where to focus.
3. THEMATIC CONSISTENCY: How well the patterns across PSA, roles, and narrative reinforce each other versus where they pull in different directions or leave real questions unanswered.
4. COACHING PRIORITY: The single most important thing this veteran's mentor should work on with them next. This must name both the gap and a concrete next action -- never just point at a problem without saying what closing it looks like.

Return your response as JSON in this exact format:
{
  "patternsIdentified": [
    {
      "theme": "a specific, distinctive noun phrase -- not a generic category like 'leadership' or 'teamwork'",
      "evidence": [
        {"source": "psa or roles or narrative", "detail": "the specific quote or close paraphrase grounding this pattern, naming the exact section or role it comes from"}
      ],
      "whyItMatters": "what this pattern would let the veteran do -- a consistent resume line, a ready interview answer -- described mechanically, not as encouragement"
    }
  ],
  "vaguenessFlags": {
    "psa": [
      {"section": "passions or strengths or aspirations", "quote": "the specific vague statement", "why": "why this fails the generic-veteran test", "prompt": "a coaching question that would directly produce the missing specificity if answered"}
    ],
    "roles": [
      {"roleId": "the role's id field, exactly as given above", "roleTitle": "the role's title", "quote": "the specific vague statement", "why": "why this fails the generic-veteran test", "prompt": "a coaching question that would directly produce the missing specificity if answered"}
    ],
    "narrative": [
      {"quote": "the specific vague statement", "why": "why this fails the generic-veteran test", "prompt": "a coaching question that would directly produce the missing specificity if answered"}
    ]
  },
  "thematicConsistency": {
    "assessment": "a direct, honest paragraph on where the themes across PSA, roles, and narrative reinforce each other and where they diverge. Name gaps and divergences with the same directness as strengths -- do not lead with the positive and soften the rest.",
    "strongestThread": "the single most consistent throughline across all three sources, grounded in specific evidence, or null if nothing yet rises to that level",
    "gaps": "what is missing or contradictory across the three sources, and what closing each gap would concretely look like. If there are no real gaps, say so plainly rather than inventing one."
  },
  "coachingPriority": "the single most important thing this veteran's mentor should work on with them next -- must name the specific gap and a concrete next action, not just point at a problem"
}

Never include a numeric score, percentage, rating, or any pass/fail, ready/not-ready, or go/no-go language anywhere in your response, in any field.`;

    const userMessage = `Please review this veteran's combined material -- their Passions/Strengths/Aspirations self-assessment, their full career history, and their generated career narrative -- and produce a clarity-and-confidence readiness read.

${mentee.militaryBranch ? `Military branch: ${mentee.militaryBranch}\n` : ''}
CAREER HISTORY:
${rolesText}

SELF-ASSESSMENT:
${psaText}
${themesText}

${credentialsText}

GENERATED NARRATIVE:
${mentee.generatedNarrative}`;

    const response = await askAI(mentee, {
      model: MODEL,
      max_tokens: 6000,
      form: forms.WHERE_YOU_STAND,
      system: systemPrompt,
      messages: [{ role: 'user', content: userMessage }]
    });

    const rawText = response.content[0].text;

    let analysis;
    try {
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        analysis = JSON.parse(jsonMatch[0]);
      } else {
        throw new Error('No JSON found in response');
      }
    } catch {
      await logUnreadableReply('POST /api/analyze-readiness', response, menteeId);
      return res.status(500).json({
        error: 'Analysis unavailable right now — try again in a moment.'
      });
    }

    const now = new Date();
    mentee.readinessAnalysis = { ...analysis, analyzedAt: now };
    mentee.updatedAt = now;
    mentee.markModified('readinessAnalysis');
    await mentee.save();
    await logUsage('analyze-readiness', mentee.id, mentee.mentorId, response.usage);

    res.json({ analysis: mentee.readinessAnalysis, mentee });
  } catch (err) {
    if (answeredAiLimit(err, res)) return;
    console.error('Error analyzing readiness:', err);
    await logError('POST /api/analyze-readiness', 'POST', err, menteeId);
    res.status(500).json({
      error: 'Analysis unavailable right now — try again in a moment.'
    });
  }
});

module.exports = router;
