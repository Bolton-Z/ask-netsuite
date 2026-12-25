'use strict';

// Synchronous bridge worker for simulator N/https calls to real external LLM APIs
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', async () => {
  try {
    const req = JSON.parse(input || '{}');
    const timeoutMs = Number(req.timeoutMs || 30000);
    const resp = await fetch(req.url, {
      method: req.method || 'POST',
      headers: req.headers || {},
      body: req.method === 'GET' ? undefined : (req.body || undefined),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const body = await resp.text();
    const headers = {};
    resp.headers.forEach((v, k) => { headers[k] = v; });
    process.stdout.write(JSON.stringify({ code: resp.status, body, headers }));
  } catch (err) {
    process.stdout.write(JSON.stringify({ code: 502, body: JSON.stringify({ error: { message: err.message } }), headers: {} }));
  }
});
