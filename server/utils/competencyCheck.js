// Checks the skills the AI suggests for a resume (THE-165). The AI must copy
// the veteran's own words as proof of each skill. A suggestion without real
// proof is dropped here, before the veteran sees it. This can't prove the
// skill's name is a fair reading of the words, so the veteran sees both and
// decides. Nothing here goes on the resume by itself.

const { summaryProblems } = require('./summaryCheck');

const MAX_SUGGESTIONS = 8;
const MIN_QUOTE_WORDS = 4;
// Words that make a skill sound bigger. Allowed only if the veteran wrote them.
const SIZE_WORDS = /\b(?:multi (?:site|state|team|unit|location|region|million)|multisite|multinational|enterprise|global|international|nationwide|worldwide|strategic|executive|senior|expert)\b/g;

// Same words, however the quotes, hyphens, spaces and capitals were typed.
function plain(text) {
  return text.toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[-\u2010-\u2014\s]+/g, ' ')
    .trim();
}

// True when the quote is in one of the veteran's answers, as whole words.
function wroteIt(quote, passages) {
  const words = plain(quote).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  if (words.split(' ').length < MIN_QUOTE_WORDS) return false;
  const isLetter = (char) => /[\p{L}\p{N}]/u.test(char || '');
  return passages.some((passage) => {
    const own = plain(passage);
    for (let at = own.indexOf(words); at !== -1; at = own.indexOf(words, at + 1)) {
      if (!isLetter(own[at - 1]) && !isLetter(own[at + words.length])) return true;
    }
    return false;
  });
}

// passages: the answers a quote may come from. ownText: everything typed.
function checkedCompetencies(suggestions, { name, passages, ownText }) {
  const own = plain(ownText);
  const kept = [];
  for (const { skill, quote } of Array.isArray(suggestions) ? suggestions : []) {
    if (typeof skill !== 'string' || typeof quote !== 'string' || !skill.trim()) continue;
    const label = plain(skill);
    if (kept.some((other) => plain(other.skill) === label)) continue;
    if (!wroteIt(quote, passages)) continue;
    const added = (label.match(SIZE_WORDS) || []).some((word) => !new RegExp(`\\b${word}\\b`).test(own));
    if (added || summaryProblems(skill, { name, ownText }).length > 0) continue;
    kept.push({ skill: skill.trim(), quote: quote.trim() });
  }
  return kept.slice(0, MAX_SUGGESTIONS);
}

module.exports = { checkedCompetencies };
