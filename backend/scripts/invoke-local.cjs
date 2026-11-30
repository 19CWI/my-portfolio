// Invokes a built Lambda bundle with a synthetic API Gateway HTTP API (v2) event.
// Uses console adapters (no AWS calls) unless MESSAGES_BUCKET is set.
// Usage: node scripts/invoke-local.cjs [app=contact] [jsonBody]
process.env.NODE_ENV = 'test'; // don't start the local HTTP server
const app = process.argv[2] ?? 'contact';
const body =
  process.argv[3] ??
  JSON.stringify({ name: 'Ada', email: 'ada@example.com', message: 'Hello from invoke-local!' });

const { handler } = require(`../dist/apps/${app}/main.js`);

const event = {
  version: '2.0',
  routeKey: `POST /api/${app}`,
  rawPath: `/api/${app}`,
  rawQueryString: '',
  headers: { 'content-type': 'application/json', 'user-agent': 'invoke-local' },
  requestContext: {
    http: {
      method: 'POST',
      path: `/api/${app}`,
      protocol: 'HTTP/1.1',
      sourceIp: '127.0.0.1',
      userAgent: 'invoke-local',
    },
    requestId: 'local',
    routeKey: `POST /api/${app}`,
    stage: '$default',
  },
  body,
  isBase64Encoded: false,
};

handler(event, { awsRequestId: 'local', getRemainingTimeInMillis: () => 10000 }, () => {})
  .then((res) => {
    console.log('\nResponse:', res.statusCode, res.body);
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
