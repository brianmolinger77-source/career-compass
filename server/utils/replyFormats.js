// The form each AI reply must follow (THE-160). Anthropic holds the reply to it
// ("structured outputs"). Asking for the format only in the prompt was not
// enough: the AI often left out two characters and the app lost the answer.
//
// The field names here and in the prompts in routes/ai.js must match. Anthropic
// keeps a form for up to 24 hours, so never put a veteran's text in one.

const text = { type: 'string' };
const textOrNull = { type: ['string', 'null'] };
const yesNo = { type: 'boolean' };
const minutes = { type: 'integer' };
const list = (items) => ({ type: 'array', items });
const form = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

const jargonFlags = list(form({ term: text, explanation: text, suggestion: text }));
const gap = form({ detected: yesNo, feedback: textOrNull, promptingQuestions: list(text) });
const fit = {
  aligns: list(form({ label: text, detail: text })),
  differences: list(text),
  unknowns: list(text),
  conflicts: list(form({ observation: text, reflectingQuestion: text }))
};
const vague = { quote: text, why: text, prompt: text };

module.exports = {
  ROLE_FEEDBACK: form({ jargonFlags, missingHow: gap, missingImpact: gap, overallStrength: textOrNull, priorityAction: text }),
  STORY: form({ narrative: text, themes: list(text), narrativeStrength: text, refinementNote: text }),
  PSA: form({
    alignments: list(form({ insight: text, implication: text })),
    tensions: list(form({ insight: text, question: text })),
    careerSignals: list(form({ signal: text, possibleDirection: text })),
    missingDimension: text,
    coachingPriority: text,
    jargonFlags
  }),
  // A form can't have open-ended names, so it lists this veteran's role ids.
  resumeBullets: (roleIds) => form({
    summary: text,
    bullets: form(Object.fromEntries(roleIds.map((id) => [id, list(text)]))),
    competencies: list(form({ skill: text, quote: text }))
  }),
  SUMMARY: form({ summary: text }),
  JOB_POSTING: form({ jobTitle: text, ...fit }),
  TARGET_ROLE: form(fit),
  SESSION_PLAN: form({
    sessionGoal: text,
    agendaItems: list(form({ title: text, minutes, description: text, prepNote: text })),
    totalMinutes: minutes
  }),
  WHERE_YOU_STAND: form({
    patternsIdentified: list(form({ theme: text, evidence: list(form({ source: text, detail: text })), whyItMatters: text })),
    vaguenessFlags: form({
      psa: list(form({ section: text, ...vague })),
      roles: list(form({ roleId: text, roleTitle: text, ...vague })),
      narrative: list(form(vague))
    }),
    thematicConsistency: form({ assessment: text, strongestThread: textOrNull, gaps: text }),
    coachingPriority: text
  })
};
