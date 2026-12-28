// Checks an AI-written resume summary before it is saved (THE-165). The AI
// breaks these rules now and then even when told not to, and a veteran could
// send this text to an employer.

const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const TENS = { thirty: 30, forty: 40 };
const VAGUE = ['several', 'many', 'multiple', 'numerous', 'few', 'couple of'];

// "Two-year" and "2 years" both become "2 year", so they can be compared.
function plain(text) {
  return text.toLowerCase()
    .replace(/[-\u2010-\u2014\s]+/g, ' ')
    .replace(/[a-z]+/g, (word) => {
      if (NUMBERS.includes(word)) return String(NUMBERS.indexOf(word));
      if (TENS[word]) return String(TENS[word]);
      return word.replace(/^(year|decade|month)s$/, '$1');
    });
}

const AMOUNT = `(?:\\d+(?:\\.\\d+)?\\+?|${VAGUE.join('|')})`;
// An amount of time ("16 year", "several year"), a bare "decade", or "years of".
// "14 a year" and "5 per year" are rates, not lengths, and don't match.
const LENGTH_OF_TIME = new RegExp(`\\b(?:${AMOUNT} (?:plus )?(?:year|decade|month)|decade|year of)\\b`, 'g');
const GENDERED = /\b(?:he|she|his|him|her|hers)\b/i;

// Returns the kinds of problem found, never the text itself, so the result is
// safe to log. ownText is what the veteran typed.
function summaryProblems(summary, { name, ownText }) {
  const problems = [];
  const own = ` ${plain(ownText)} `;
  const lengths = plain(summary).match(LENGTH_OF_TIME) || [];
  if (lengths.some((length) => !own.includes(` ${length}`))) problems.push('length of time');

  // A word the veteran also typed, such as an employer's name, is allowed.
  const words = (text) => new Set(text.match(/[\p{L}'\u2019]+/gu) || []);
  const ownWords = words(ownText);
  const summaryWords = words(summary.replace(/['\u2019]s\b/g, ''));
  if ([...words(name)].some((part) => part.length > 1 && summaryWords.has(part) && !ownWords.has(part))) problems.push('name');

  if (GENDERED.test(summary)) problems.push('gender');
  return problems;
}

module.exports = { summaryProblems };
