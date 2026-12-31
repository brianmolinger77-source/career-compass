// What the restore tool may put back, and what it must never touch (THE-198).
//
// Every field in server/models/Mentee.js must appear here exactly once. An
// automatic test fails if a new field is added there and not here, so a new
// field can't be left out of repairs without anyone noticing.

const SECTIONS = {
  jobs: ['roles'],
  'passions-strengths-aspirations': ['passions', 'strengths', 'aspirations', 'psaAnalysis'],
  'table-stakes': ['tableStakes', 'tableStakesTags'],
  story: ['careerThread', 'generatedNarrative', 'narrativeGeneratedAt', 'themes', 'themesGeneratedAt'],
  readiness: ['readinessAnalysis'],
  resume: [
    'resumeBullets', 'resumeGeneratedAt', 'resumeSkills', 'resumeCertifications',
    'resumeEducation', 'resumeSummary', 'resumeCompetencies', 'resumeCompetencySuggestions'
  ],
  'job-comparisons': ['savedJobPostingText', 'jobAnalyses', 'targetRoles', 'targetRolePattern'],
  'session-prep': ['sessionPrepInput', 'sessionPrepAgenda', 'sessionPrepNotes'],
  'mentor-notes': ['mentorNotes', 'mentorComments']
};

// These always stay as they are today. An old PIN would lock the veteran out,
// and an old mentor assignment would show the record to the wrong mentor.
const NEVER_RESTORED = [
  'id', 'name', 'email', 'militaryBranch', 'createdAt', 'updatedAt', 'mentorId',
  'pin', 'pinFailedAttempts', 'pinLockLevel', 'pinLockedUntil'
];

module.exports = { SECTIONS, NEVER_RESTORED };
