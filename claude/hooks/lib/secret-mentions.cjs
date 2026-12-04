'use strict';

/**
 * secret-mentions.cjs - does a user's message talk about a secret (an env file, a key, a token)?
 * The agy bridge then reminds the agent not to print secret values.
 */

const B = '(?:^|[^A-Za-z0-9])';
const E = '(?:$|[^A-Za-z0-9])';
const word = (body) => new RegExp(`${B}${body}${E}`, 'i');

const SECRET_KEYWORD_PATTERNS = [
  /\.env(?:\b|$)/i,
  word('credentials?'),
  word('secrets?'),
  word('api[\\s_-]*keys?'),
  word('access[\\s_-]*keys?'),
  word('tokens?'),
  word('bearer'),
  word('jwts?'),
  word('private[\\s_-]*keys?'),
  word('oauth(?:[\\s_-]+client)?[\\s_-]*secrets?'),
  word('client[\\s_-]*secrets?'),
  word('cloud[\\s_-]*keys?'),
  word('env[\\s_-]+files?'),
];

function containsSecretKeyword(text) {
  if (typeof text !== 'string' || !text) return false;
  return SECRET_KEYWORD_PATTERNS.some((re) => re.test(text));
}

module.exports = { containsSecretKeyword };
