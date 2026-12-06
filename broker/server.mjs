import http from 'node:http';
import net from 'node:net';
import { StringDecoder } from 'node:string_decoder';

const QHNP_PORT = positiveInt(process.env.QHNP_PORT, 2408);
const HTTP_PORT = positiveInt(process.env.HTTP_PORT, 8080);
const HTTP_HOST = process.env.HTTP_HOST ?? '0.0.0.0';
const HTTP_TIMEOUT_MS = positiveInt(process.env.HTTP_TIMEOUT_MS, 30_000);
const MAX_CONNECTIONS = positiveInt(process.env.QHNP_MAX_CONNECTIONS, 1);
const MAX_FRAME_BYTES = 1_048_576;
const MAX_HEADER_BYTES = 16_384;
const allowedCidrs = parseCidrs(process.env.QHNP_ALLOWED_CIDRS ?? '');
const peerAllowList = new net.BlockList();
const expectedMac = normalizeMac(process.env.QHNP_EXPECTED_MAC ?? '');

if (allowedCidrs.length === 0) {
  throw new Error('QHNP_ALLOWED_CIDRS must contain at least one IPv4/IPv6 CIDR; refusing to listen openly.');
}
if (!expectedMac) {
  throw new Error('QHNP_EXPECTED_MAC must be set to the expected HomeBox MAC address; refusing to listen without the CONNECT identity check.');
}
for (const cidr of allowedCidrs) peerAllowList.addSubnet(cidr.address, cidr.prefix, cidr.family === 4 ? 'ipv4' : 'ipv6');

let activeSession = null;
let activeConnections = 0;
let lastDevicesResponse = null;
let stopping = false;
const commandQueue = [];
let commandWorkerRunning = false;

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseCidrs(value) {
  return value.split(',').map((part) => part.trim()).filter(Boolean).map((cidr) => {
    const [address, prefixText] = cidr.split('/');
    const family = net.isIP(address);
    if (!family) throw new Error(`Invalid address in QHNP_ALLOWED_CIDRS: ${address}`);
    const prefix = prefixText === undefined ? (family === 4 ? 32 : 128) : Number(prefixText);
    const max = family === 4 ? 32 : 128;
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) throw new Error(`Invalid CIDR prefix: ${cidr}`);
    return { address: normalizeAddress(address), family, prefix };
  });
}

function normalizeAddress(address) {
  return address.toLowerCase().startsWith('::ffff:') ? address.slice(7) : address;
}

function normalizeMac(value) {
  const normalized = value.replace(/[:-]/g, '').trim().toLowerCase();
  return /^[0-9a-f]{12}$/.test(normalized) ? normalized : '';
}

function allowedPeer(remoteAddress) {
  if (!remoteAddress) return false;
  const normalized = normalizeAddress(remoteAddress);
  const family = net.isIP(normalized);
  if (!family) return false;
  return peerAllowList.check(normalized, family === 4 ? 'ipv4' : 'ipv6');
}

function log(message) {
  process.stdout.write(`${new Date().toISOString()} | ${message}\n`);
}

function parseFrames(buffer) {
  const frames = [];
  while (buffer.length > 0) {
    const headerEnd = buffer.indexOf('\r\n\r\n');
    if (headerEnd < 0) {
      if (Buffer.byteLength(buffer, 'latin1') > MAX_HEADER_BYTES) throw new Error('QHNP headers exceed limit');
      break;
    }
    if (headerEnd > MAX_HEADER_BYTES) throw new Error('QHNP headers exceed limit');
    const headerBlock = buffer.slice(0, headerEnd);
    const lines = headerBlock.split('\r\n');
    const startLine = lines.shift()?.trim() ?? '';
    if (!startLine) throw new Error('Empty QHNP start line');
    const headers = new Map();
    for (const line of lines) {
      const separator = line.indexOf(':');
      if (separator <= 0) continue;
      const name = line.slice(0, separator).trim().toLowerCase();
      const value = line.slice(separator + 1).trim();
      if (headers.has(name)) throw new Error(`Duplicate QHNP header: ${name}`);
      headers.set(name, value);
    }
    const lengthText = headers.get('content-length');
    const bodyLength = lengthText === undefined ? 0 : Number(lengthText);
    if (!Number.isSafeInteger(bodyLength) || bodyLength < 0 || bodyLength > MAX_FRAME_BYTES) {
      throw new Error('Invalid QHNP Content-Length');
    }
    const frameEnd = headerEnd + 4 + bodyLength;
    if (buffer.length < frameEnd) break;
    const body = buffer.slice(headerEnd + 4, frameEnd);
    frames.push({ startLine, headers, body });
    buffer = buffer.slice(frameEnd);
    if (buffer.startsWith('\r\n')) buffer = buffer.slice(2);
  }
  return { frames, remaining: buffer };
}

function qhnpResponse(startLine, messageId) {
  let response = `${startLine}\r\n`;
  if (messageId) response += `Message-ID: ${messageId}\r\n`;
  return `${response}\r\n`;
}

function sendApiRequest(session, body) {
  if (session.closed || session.socket.destroyed) throw new Error('HomeBox disconnected');
  const bodyBytes = Buffer.from(body, 'ascii');
  const messageId = session.messageId;
  if (!messageId) throw new Error('No CONNECT Message-ID for this QHNP session');
  const header = Buffer.from(
    `QHNP/1.0 API-REQUEST\r\nMessage-ID: ${messageId}\r\nX-Token: ${messageId}\r\nContent-Length: ${bodyBytes.length}\r\n\r\n`,
    'ascii',
  );
  session.socket.write(Buffer.concat([header, bodyBytes]));
}

function settlePending(session, result, error = null) {
  const pending = session.pendingCommand;
  if (!pending) return;
  session.pendingCommand = null;
  clearTimeout(pending.timer);
  if (error) pending.reject(error);
  else pending.resolve(result);
}

function handleFrame(session, frame) {
  const { startLine, headers, body } = frame;
  const match = /^QHNP\/1\.0\s+([A-Z-]+)$/i.exec(startLine);
  if (!match) return;
  const type = match[1].toUpperCase();
  const messageId = headers.get('message-id');

  if (type === 'CONNECT') {
    const id = messageId;
    const requestMac = normalizeMac(headers.get('mac') ?? '');
    if (!requestMac || requestMac !== expectedMac) {
      log('CONNECT refused: missing or unexpected MAC header');
      session.socket.destroy();
      return;
    }
    if (!id || id.length > 256 || /[\r\n]/.test(id)) {
      log('CONNECT refused: missing or invalid Message-ID');
      session.socket.destroy();
      return;
    }
    session.messageId = id;
    session.tainted = false;
    lastDevicesResponse = null;
    activeSession = session;
    session.socket.write(qhnpResponse('QHNP/1.0 OK', messageId));
    log('QHNP CONNECT accepted; returning device inventory request');
    try {
      sendApiRequest(session, 'do=getalldev&level=front');
    } catch (error) {
      log(`Initial inventory request failed: ${error.message}`);
    }
    return;
  }

  if (type === 'KEEP-ALIVE') {
    if (!session.messageId || !messageId || messageId !== session.messageId) {
      log('KEEP-ALIVE refused: Message-ID does not match the CONNECT session');
      session.socket.destroy();
      return;
    }
    session.socket.write(qhnpResponse('QHNP/1.0 OK', messageId));
    return;
  }

  if (type === 'API-RESPONSE') {
    if (!session.messageId || !messageId || messageId !== session.messageId) {
      log('API-RESPONSE refused: Message-ID does not match the CONNECT session');
      session.socket.destroy();
      return;
    }
    if (body.length === 0) return;
    const responseText = new StringDecoder('utf8').end(Buffer.from(body, 'latin1'));
    let response;
    try {
      response = JSON.parse(responseText);
    } catch {
      log(`API-RESPONSE body rejected: invalid JSON (${body.length} bytes)`);
      settlePending(session, null, new Error('Invalid JSON response from HomeBox'));
      return;
    }
    if (response?.data?.devices !== undefined) {
      lastDevicesResponse = response;
      return;
    }
    if (session.pendingCommand) settlePending(session, response);
    return;
  }

  // The Weather QUERY and other unsolicited messages are deliberately ignored.
}

function closeSession(session, reason) {
  if (session.closed) return;
  session.closed = true;
  if (activeSession === session) {
    activeSession = null;
    lastDevicesResponse = null;
  }
  settlePending(session, null, new Error('HomeBox disconnected'));
  if (reason) log(`QHNP connection closed: ${reason}`);
}

const qhnpServer = net.createServer({ allowHalfOpen: false }, (socket) => {
  const peer = socket.remoteAddress ?? '';
  if (!allowedPeer(peer)) {
    log(`Rejected QHNP peer outside configured allowlist: ${peer || 'unknown'}`);
    socket.destroy();
    return;
  }
  if (activeConnections >= MAX_CONNECTIONS) {
    log('Rejected extra QHNP connection while the configured session is active');
    socket.destroy();
    return;
  }

  activeConnections += 1;
  const session = { socket, messageId: null, buffer: '', pendingCommand: null, closed: false };
  log(`QHNP TCP connection accepted from ${peer}`);
  socket.setTimeout(120_000);
  socket.on('timeout', () => socket.destroy(new Error('QHNP idle timeout')));
  socket.on('data', (chunk) => {
    try {
      session.buffer += chunk.toString('latin1');
      if (Buffer.byteLength(session.buffer, 'latin1') > MAX_FRAME_BYTES + MAX_HEADER_BYTES) throw new Error('QHNP buffer exceeds limit');
      const parsed = parseFrames(session.buffer);
      session.buffer = parsed.remaining;
      for (const frame of parsed.frames) handleFrame(session, frame);
    } catch (error) {
      log(`QHNP frame rejected: ${error.message}`);
      socket.destroy();
    }
  });
  socket.on('error', (error) => closeSession(session, error.message));
  socket.on('close', () => {
    closeSession(session, 'peer closed');
    activeConnections = Math.max(0, activeConnections - 1);
  });
});

qhnpServer.on('error', (error) => {
  log(`QHNP listener error: ${error.message}`);
  process.exitCode = 1;
});

qhnpServer.listen(QHNP_PORT, '0.0.0.0', () => log(`QHNP listener ready on TCP ${QHNP_PORT}`));

function requestBody(request) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      total += chunk.length;
      if (total > 16_384) {
        reject(new Error('Request body too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function sendJson(response, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    connection: 'close',
    'x-content-type-options': 'nosniff',
  });
  response.end(body);
}

function parsePowerPayload(text, contentType = '') {
  let values;
  if (contentType.toLowerCase().includes('application/json')) {
    values = JSON.parse(text);
  } else {
    values = Object.fromEntries(new URLSearchParams(text));
  }
  const id = values.deviceId ?? values.endpointId ?? values.id ?? values.devid;
  if (typeof id !== 'string' || id.length < 1 || id.length > 128 || /[\r\n\0]/.test(id)) {
    throw new Error('Invalid device identifier');
  }
  let command;
  const rawCommand = String(values.cmd ?? '').trim();
  const state = String(values.state ?? values.powerState ?? values.on ?? '').trim().toLowerCase();
  if (rawCommand === '1' || rawCommand.toLowerCase() === 'on') command = '1';
  else if (rawCommand === '2' || rawCommand.toLowerCase() === 'off') command = '2';
  else if (['on', 'true', '1'].includes(state)) command = '1';
  else if (['off', 'false', '0'].includes(state)) command = '2';
  else throw new Error('State must be on/off or cmd 1/2');
  return { id, command };
}

function waitForCommandResponse(session) {
  return new Promise((resolve, reject) => {
    const pending = { resolve, reject, timer: null };
    pending.timer = setTimeout(() => {
      session.tainted = true;
      settlePending(session, null, new Error('HomeBox response timeout'));
      session.socket.destroy(new Error('HomeBox response timeout'));
    }, HTTP_TIMEOUT_MS);
    session.pendingCommand = pending;
  });
}

async function enqueuePowerRequest(payload) {
  return new Promise((resolve, reject) => {
    commandQueue.push({ payload, resolve, reject });
    void processCommandQueue();
  });
}

async function processCommandQueue() {
  if (commandWorkerRunning) return;
  commandWorkerRunning = true;
  try {
    while (commandQueue.length > 0) {
      const item = commandQueue.shift();
      const session = activeSession;
      if (!session || session.closed || session.tainted || !session.messageId) {
        item.reject(new Error('HomeBox disconnected'));
        continue;
      }
      if (session.pendingCommand) {
        item.reject(new Error('Another QHNP command is awaiting a response'));
        continue;
      }
      try {
        const responsePromise = waitForCommandResponse(session);
        const query = new URLSearchParams({ do: 'sendcmd', devid: item.payload.id, cmd: item.payload.command, level: 'front' }).toString();
        sendApiRequest(session, query);
        log(`QHNP device command queued (${item.payload.command === '1' ? 'on' : 'off'})`);
        item.resolve(await responsePromise);
      } catch (error) {
        item.reject(error);
      }
    }
  } finally {
    commandWorkerRunning = false;
  }
}

const httpServer = http.createServer(async (request, response) => {
  const path = new URL(request.url ?? '/', 'http://broker.local').pathname;
  if (request.method === 'GET' && path === '/health') {
    sendJson(response, 200, { connected: Boolean(activeSession && !activeSession.closed) });
    return;
  }
  if (request.method === 'GET' && path === '/devices') {
    if (!lastDevicesResponse) {
      sendJson(response, 503, { error: 'device_inventory_unavailable' });
      return;
    }
    sendJson(response, 200, lastDevicesResponse);
    return;
  }
  if (request.method !== 'POST' || path !== '/device/power') {
    sendJson(response, 404, { error: 'not_found' });
    return;
  }
  try {
    const text = await requestBody(request);
    const payload = parsePowerPayload(text, request.headers['content-type'] ?? '');
    const result = await enqueuePowerRequest(payload);
    sendJson(response, 200, result);
  } catch (error) {
    const message = error.message;
    const status = message === 'HomeBox disconnected' ? 503
      : message === 'HomeBox response timeout' ? 504
        : message === 'Request body too large' ? 413
          : message === 'Another QHNP command is awaiting a response' ? 409
            : message === 'Invalid JSON response from HomeBox' ? 502 : 400;
    sendJson(response, status, { error: status === 503 ? 'homebox_disconnected' : status === 504 ? 'homebox_response_timeout' : 'invalid_power_request' });
  }
});

httpServer.headersTimeout = 5_000;
httpServer.requestTimeout = 10_000;
httpServer.keepAliveTimeout = 1_000;
httpServer.listen(HTTP_PORT, HTTP_HOST, () => log(`Private HTTP API ready on ${HTTP_HOST}:${HTTP_PORT}`));

function shutdown() {
  if (stopping) return;
  stopping = true;
  log('Shutdown requested');
  if (activeSession) activeSession.socket.end();
  qhnpServer.close();
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5_000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
