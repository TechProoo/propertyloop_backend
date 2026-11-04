const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { createHash, randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');

const proxyConfig = path.join(__dirname, 'Caddyfile');
const listen = (server) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolve(server.address().port));
});
const request = (port, route, body = Buffer.alloc(0), headers = {}) => new Promise((resolve, reject) => {
  const req = http.request({ hostname: '127.0.0.1', port, path: route, method: body.length ? 'POST' : 'GET', headers: {
    host: 'propertyloopbackend-production.up.railway.app',
    'x-forwarded-for': '203.0.113.44', 'x-forwarded-proto': 'https', ...headers,
  } }, (res) => {
    const chunks = [];
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
  });
  req.on('error', reject);
  req.setTimeout(5000, () => req.destroy(new Error('HTTP probe timed out')));
  req.end(body);
});

async function websocket(port) {
  const payload = Buffer.from('compatibility websocket probe');
  const mask = randomBytes(4);
  const masked = Buffer.from(payload.map((byte, i) => byte ^ mask[i % 4]));
  const frame = Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, masked]);
  await new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: '/socket.io/?EIO=4&transport=websocket&token=fixture', headers: {
      Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
    } });
    let socket;
    const timer = setTimeout(() => { socket?.destroy(); req.destroy(); reject(new Error('WebSocket probe timed out')); }, 5000);
    req.on('error', (error) => { clearTimeout(timer); reject(error); });
    req.on('response', () => { clearTimeout(timer); reject(new Error('WebSocket was not upgraded')); });
    req.on('upgrade', (res, connection) => {
      socket = connection;
      assert.equal(res.statusCode, 101);
      let received = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        received = Buffer.concat([received, chunk]);
        if (received.length >= 2 + payload.length) {
          clearTimeout(timer);
          try { assert.deepEqual(received.subarray(2, 2 + payload.length), payload); resolve(); }
          catch (error) { reject(error); }
          socket.destroy();
        }
      });
      socket.write(frame);
    });
    req.end();
  });
}

(async () => {
  const fixtureSockets = new Set();
  const backend = http.createServer((req, res) => {
    if (req.url === '/api') return res.end('ready');
    if (req.url === '/api/auth/me') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ message: 'Unauthorized' }));
    }
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      res.writeHead(201, { 'Content-Type': 'application/json', 'Set-Cookie': 'refresh_token=fixture; HttpOnly; Secure; SameSite=Lax' });
      res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('base64') }));
    });
  });
  backend.on('connection', (socket) => {
    fixtureSockets.add(socket);
    socket.on('close', () => fixtureSockets.delete(socket));
  });
  backend.on('upgrade', (req, socket) => {
    assert.equal(req.url, '/socket.io/?EIO=4&transport=websocket&token=fixture');
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let received = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      received = Buffer.concat([received, chunk]);
      if (received.length < 6 || received.length < 6 + (received[1] & 0x7f)) return;
      const length = received[1] & 0x7f;
      const payload = Buffer.from(received.subarray(6, 6 + length).map((byte, i) => byte ^ received[2 + i % 4]));
      socket.write(Buffer.concat([Buffer.from([0x81, length]), payload]));
      received = Buffer.alloc(0);
    });
    socket.on('error', () => {});
    socket.on('end', () => socket.end());
  });
  let child, backendClosed = false;
  try {
    const backendPort = await listen(backend);
    const reservation = net.createServer();
    const port = await listen(reservation);
    await new Promise((resolve) => reservation.close(resolve));
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'propertyloop-compat-'));
    child = spawn(process.env.CADDY_BIN || 'caddy', ['run', '--config', proxyConfig, '--adapter', 'caddyfile'], {
      windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, PORT: String(port), BACKEND_PRIVATE_ORIGIN: `http://127.0.0.1:${backendPort}`, XDG_DATA_HOME: state, XDG_CONFIG_HOME: state },
    });
    let logs = '', launchError;
    child.stderr.on('data', (chunk) => { logs += chunk; });
    child.on('error', (error) => { launchError = error; });
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      if (launchError) throw launchError;
      if (child.exitCode !== null) throw new Error(`Caddy exited: ${logs}`);
      try { ready = (await request(port, '/api')).status === 200; } catch {}
      if (ready) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(ready, `Proxy did not start: ${logs}`);
    console.log('Proxy started and reached the fixture backend.');
    const raw = Buffer.from('{"name":"Fixture café","text":"a+b / c"}');
    const result = await request(port, '/api/auth/signup?ref=a%2Fb', raw, { 'content-type': 'application/json', authorization: 'Bearer fixture', cookie: 'refresh_token=fixture', 'x-client-platform': 'mobile' });
    assert.equal(result.status, 201);
    const echoed = JSON.parse(result.body);
    assert.equal(echoed.method, 'POST');
    assert.equal(echoed.url, '/api/auth/signup?ref=a%2Fb');
    assert.equal(echoed.body, raw.toString('base64'));
    assert.equal(echoed.headers.authorization, 'Bearer fixture');
    assert.equal(echoed.headers.cookie, 'refresh_token=fixture');
    assert.equal(echoed.headers['x-client-platform'], 'mobile');
    assert.equal(echoed.headers['x-forwarded-for'], '203.0.113.44');
    assert.equal(echoed.headers['x-forwarded-proto'], 'https');
    assert.equal(echoed.headers['x-forwarded-host'], 'propertyloopbackend-production.up.railway.app');
    assert.deepEqual(result.headers['set-cookie'], ['refresh_token=fixture; HttpOnly; Secure; SameSite=Lax']);
    const multipart = Buffer.concat([Buffer.from('--fixture\r\nContent-Disposition: form-data; name="file"; filename="sample.bin"\r\n\r\n'), Buffer.from([0, 1, 255]), Buffer.from('\r\n--fixture--\r\n')]);
    const uploaded = await request(port, '/api/uploads', multipart, { 'content-type': 'multipart/form-data; boundary=fixture' });
    assert.equal(JSON.parse(uploaded.body).body, multipart.toString('base64'));
    const denied = await request(port, '/api/auth/me');
    assert.equal(denied.status, 401);
    assert.deepEqual(JSON.parse(denied.body), { message: 'Unauthorized' });
    console.log('HTTP bodies, multipart uploads, credentials, forwarded headers, and statuses passed.');
    await websocket(port);
    console.log('WebSocket upgrade and exchange passed.');
    for (const socket of fixtureSockets) socket.destroy();
    backend.closeAllConnections();
    await new Promise((resolve) => backend.close(resolve));
    backendClosed = true;
    const unavailable = await request(port, '/socket.io/?token=fixture-secret-token');
    assert.equal(unavailable.status, 502);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.match(logs, /"status"\s*:\s*502/);
    assert.ok(!logs.includes('fixture-secret-token'), 'WebSocket tokens must not appear in error logs');
    console.log('Proxy smoke passed: POST/query/body, multipart bytes, authorization, cookies, client IP/protocol, error status, WebSocket exchange, and token redaction.');
  } finally {
    child?.kill();
    for (const socket of fixtureSockets) socket.destroy();
    backend.closeAllConnections();
    if (!backendClosed) await new Promise((resolve) => backend.close(resolve));
  }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
