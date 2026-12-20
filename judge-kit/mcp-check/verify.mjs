// Node 22+. One foreground check of this Forge app, never a general MCP proxy.
// No files, clipboard, external model, refresh flow, or credential logging.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { readObject, chooseTool, compareProof } from './proof.mjs';

const appId = 'dcd8ed06-0f47-47fb-9cb2-2707461a9d68';
const serverUrl = new URL('https://mcp.atlassian.com/forge/' + appId);
const resourceMetadataUrl = new URL(
  '/.well-known/oauth-protected-resource' + serverUrl.pathname,
  serverUrl,
);
const key = (process.argv[2] || 'SAMPLE').trim().toUpperCase();
if (!/^(SAMPLE|[A-Z][A-Z0-9_]{0,32}-[1-9][0-9]{0,15})$/.test(key) || process.argv.length > 3) {
  console.error('Usage: node verify.mjs [SAMPLE or TEST-123]');
  process.exit(2);
}
// Forge MCP uses the same mandatory identity scopes as Rovo MCP. We
// discard any refresh token immediately and request no product writes.
// https://support.atlassian.com/rovo/kb/mcp-v2-oauth-required-base-scopes-for-custom-clients/
const scope = 'read:me read:account offline_access read:jira-work';
const loopback = '127.0.0.1:5276';
const home = 'http://' + loopback;
const callback = home + '/return';
const state = randomBytes(32).toString('base64url');
const connectPath = '/connect/' + randomBytes(24).toString('base64url');
let info,
  tokens,
  verifier,
  authorization,
  claimed = false,
  phase = 'starting';
const provider = {
  redirectUrl: callback,
  clientMetadata: {
    client_name: 'MeterTrace read-only check',
    redirect_uris: [callback],
    grant_types: ['authorization_code'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope,
  },
  state: () => state,
  clientInformation: () => info,
  saveClientInformation: (v) => {
    info = v;
  },
  tokens: () => tokens,
  saveTokens: ({ refresh_token: discard, ...rest }) => {
    tokens = rest;
  },
  saveCodeVerifier: (v) => {
    verifier = v;
  },
  codeVerifier: () => verifier,
  redirectToAuthorization: (url) => {
    if (
      url.origin !== 'https://auth.atlassian.com' ||
      url.searchParams.get('redirect_uri') !== callback ||
      url.searchParams.get('state') !== state ||
      url.searchParams.get('code_challenge_method') !== 'S256' ||
      url.searchParams.get('scope') !== scope
    )
      throw Error('Unexpected authorization parameters.');
    authorization = url;
  },
};
async function official(url, opts = {}) {
  const origin = new URL(url instanceof Request ? url.url : url).origin;
  if (![serverUrl.origin, 'https://auth.atlassian.com'].includes(origin)) throw Error('Unexpected host.');
  const response = await fetch(url, {
    ...opts,
    redirect: 'error',
    signal: opts.signal
      ? AbortSignal.any([opts.signal, AbortSignal.timeout(40000)])
      : AbortSignal.timeout(40000),
  });
  // Streamable HTTP allows GET 405 when the server only accepts client requests.
  const method = opts.method ?? (url instanceof Request ? url.method : 'GET');
  const optionalStream = origin === serverUrl.origin && method === 'GET' && response.status === 405;
  if (!response.ok && response.status !== 404 && !optionalStream)
    console.warn('Atlassian returned HTTP ' + response.status + ' during ' + phase + '.');
  return response;
}

const demand = { serverUrl, resourceMetadataUrl, scope, fetchFn: official };
const receiver = Promise.withResolvers();
const listener = createServer((req, res) => {
  const reply = (status, content, more = {}) => {
    res.writeHead(status, {
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy':
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      ...more,
    });
    res.end('<!doctype html><title>MeterTrace</title><main><h1>MeterTrace</h1>' + content + '</main>');
  };
  if (req.headers.host !== loopback || !req.url?.startsWith('/') || req.url.startsWith('//'))
    return reply(400, 'Invalid request.');
  const url = new URL(req.url, home);
  if (req.method === 'GET' && req.url === '/' && !claimed) {
    return reply(
      200,
      '<h2>Read-only check</h2><p>Read a saved verification, simulate its authorized time and read again.</p>' +
        '<p>Atlassian requires account and offline scopes. This local check discards refresh tokens and requests read-only Jira access. Use the test site with MeterTrace installed. You can decline at any time before approval.</p>' +
        '<a rel="noreferrer" href="' +
        connectPath +
        '">Connect to Atlassian</a>',
    );
  }
  if (req.method === 'GET' && req.url === connectPath && authorization && !claimed) {
    return reply(303, 'Opening Atlassian.', { Location: authorization.toString() });
  }
  if (
    req.method === 'GET' &&
    url.pathname === '/return' &&
    !claimed &&
    url.searchParams.get('state') === state
  ) {
    claimed = true;
    const code = url.searchParams.get('code');
    receiver.resolve(code && !url.searchParams.has('error') ? code : null);
    return reply(303, 'Finishing the check.', { Location: '/complete' });
  }
  if (req.method === 'GET' && req.url === '/complete')
    return reply(
      200,
      '<h2>Return to your terminal</h2><p>The check runs there. You can close this tab.</p>',
    );
  return reply(404, 'Nothing here.');
});

const client = new Client({ name: 'metertrace-read-only-check', version: '1.0.0' }, { capabilities: {} });
let timer;
try {
  phase = 'opening local callback';
  listener.listen(5276, '127.0.0.1');
  await once(listener, 'listening');
  phase = 'discovering OAuth';
  if ((await auth(provider, demand)) !== 'REDIRECT' || !authorization)
    throw Error('Missing authorization URL.');
  phase = 'waiting for sign-in';
  console.log('Open ' + home + '/ to review read-only access. This link expires in 10 minutes.');
  timer = setTimeout(() => receiver.resolve(null), 600000);
  const code = await receiver.promise;
  clearTimeout(timer);
  if (!code) throw Error('No approval.');
  phase = 'finishing authorization';
  if (
    (await auth(provider, { ...demand, authorizationCode: code })) !== 'AUTHORIZED' ||
    !tokens?.access_token
  )
    throw Error('Authorization failed.');
  // A fixed bearer header avoids automatic up-scoping or refresh on a 403.
  const transport = new StreamableHTTPClientTransport(serverUrl, {
    fetch: official,
    requestInit: {
      headers: { Authorization: 'Bearer ' + tokens.access_token },
    },
  });
  phase = 'connecting to the Forge endpoint';
  await client.connect(transport);
  phase = 'looking up the two read-only actions';
  const list = (await client.listTools()).tools;
  console.log('Discovered ' + list.length + ' tools.');
  const review = chooseTool(list, 'review-meter-change', ['issueKey']);
  const compare = chooseTool(list, 'compare-cutover-boundary', ['issueKey', 'proposedCutoverIso']);
  const read = async (name, args) => readObject(await client.callTool({ name, arguments: args }));
  phase = 'reading saved evidence';
  const initial = await read(review, { issueKey: key });
  const stamp = initial.authorizedCutoverIso;
  if (
    typeof stamp !== 'string' ||
    stamp.length > 40 ||
    !Number.isFinite(Date.parse(stamp)) ||
    !/(Z|[+-]\d\d:\d\d)$/.test(stamp)
  )
    throw Error('No authorized timestamp.');
  phase = 'simulating the authorized boundary';
  const trial = await read(compare, { issueKey: key, proposedCutoverIso: stamp });
  phase = 'confirming the saved decision';
  const latest = await read(review, { issueKey: key });
  const result = compareProof(key, initial, trial, latest, stamp);
  console.log(
    JSON.stringify({ at: new Date().toISOString(), tools: [review, compare], ...result }, null, 2),
  );
} catch (e) {
  const kind = e?.cause?.code || e?.name;
  const safe = /^[A-Za-z0-9_]{1,42}$/.test(kind) ? kind : 'Error';
  console.error('Check stopped while ' + phase + ' (' + safe + ').');
  console.error(
    'Check network, OAuth approval, enabled app tools and permission to read the saved review.',
  );
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
  await client.close().catch(() => {});
  listener.close();
  listener.closeIdleConnections();
  authorization = tokens = info = verifier = undefined;
}
