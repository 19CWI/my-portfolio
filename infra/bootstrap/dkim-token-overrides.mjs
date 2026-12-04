import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { DKIM_TOKEN_PARAMETERS, toolkit } from './toolkit.mjs';

// The toolkit's DkimToken1-3 must equal cdk.json portfolio.domain.dkimTokens. Toolkit deploys take
// the values from here, so the CDK app and the execution role's DKIM grant share one source.
export const dkimTokenOverrides = (cdkJson) => {
  const tokens = cdkJson?.context?.portfolio?.domain?.dkimTokens;
  if (!Array.isArray(tokens) || tokens.length !== DKIM_TOKEN_PARAMETERS.length) {
    throw new Error('cdk.json portfolio.domain.dkimTokens must list the three Easy DKIM tokens.');
  }
  return DKIM_TOKEN_PARAMETERS.map((name, index) => {
    const token = tokens[index];
    const pattern = new RegExp(`^(?:${toolkit.Parameters[name].AllowedPattern})$`);
    if (typeof token !== 'string' || token === 'unused' || !pattern.test(token)) {
      throw new Error(`cdk.json dkimTokens[${index}] is not an Easy DKIM token.`);
    }
    return `${name}=${token}`;
  });
};

export const readCdkJson = () =>
  JSON.parse(readFileSync(new URL('../cdk.json', import.meta.url), 'utf8'));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw new Error('Usage: node dkim-token-overrides.mjs');
  console.log(dkimTokenOverrides(readCdkJson()).join(' '));
}
