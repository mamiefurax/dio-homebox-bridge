import { randomUUID } from 'node:crypto';
import https from 'node:https';
import {
  SSMClient,
  GetParameterCommand,
} from '@aws-sdk/client-ssm';

const BROKER_BASE_URL = process.env.BROKER_BASE_URL;
const BROKER_TIMEOUT_MS = Number.parseInt(process.env.BROKER_TIMEOUT_MS ?? '8000', 10);

const CLIENT_CERT_PARAMETER = process.env.BROKER_CLIENT_CERT_PARAMETER ?? '/dio-homebox/mtls/client-cert';
const CLIENT_KEY_PARAMETER = process.env.BROKER_CLIENT_KEY_PARAMETER ?? '/dio-homebox/mtls/client-key';
const SERVER_CA_PARAMETER = process.env.BROKER_SERVER_CA_PARAMETER ?? '/dio-homebox/mtls/server-ca';
const ALEXA_TOKEN_PARAMETER = process.env.ALEXA_TOKEN_PARAMETER ?? '/dio-homebox/alexa/token';

const ssm = new SSMClient({ region: process.env.SSM_REGION ?? process.env.AWS_REGION });
let brokerAgentPromise;
let alexaTokenPromise;

async function getSecureParameter(name) {
  const result = await ssm.send(new GetParameterCommand({ Name: name, WithDecryption: true }));
  const value = result.Parameter?.Value;
  if (!value) throw new Error(`Required SSM parameter is empty: ${name}`);
  return value;
}

async function getBrokerAgent() {
  if (!brokerAgentPromise) {
    brokerAgentPromise = Promise.all([
      getSecureParameter(CLIENT_CERT_PARAMETER),
      getSecureParameter(CLIENT_KEY_PARAMETER),
      getSecureParameter(SERVER_CA_PARAMETER),
    ]).then(([cert, key, ca]) => new https.Agent({
      cert,
      key,
      ca,
      rejectUnauthorized: true,
      keepAlive: true,
      minVersion: 'TLSv1.2',
    })).catch((error) => {
      brokerAgentPromise = undefined;
      throw error;
    });
  }
  return brokerAgentPromise;
}

async function getAlexaToken() {
  if (!alexaTokenPromise) {
    alexaTokenPromise = getSecureParameter(ALEXA_TOKEN_PARAMETER).catch((error) => {
      alexaTokenPromise = undefined;
      throw error;
    });
  }
  return alexaTokenPromise;
}

async function brokerRequest(path, { method = 'GET', body } = {}) {
  if (!BROKER_BASE_URL) throw new Error('BROKER_BASE_URL is not configured');
  const base = new URL(BROKER_BASE_URL);
  if (base.protocol !== 'https:') throw new Error('BROKER_BASE_URL must use HTTPS');
  const url = new URL(path, base);
  if (url.origin !== base.origin) throw new Error('Broker path must remain on the configured HTTPS origin');

  const agent = await getBrokerAgent();
  const bodyText = body === undefined ? undefined : JSON.stringify(body);
  const headers = bodyText === undefined
    ? { accept: 'application/json' }
    : { accept: 'application/json', 'content-type': 'application/json', 'content-length': Buffer.byteLength(bodyText) };

  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method,
      headers,
      agent,
      servername: url.hostname,
      timeout: BROKER_TIMEOUT_MS,
    }, (response) => {
      const chunks = [];
      let total = 0;
      response.on('data', (chunk) => {
        total += chunk.length;
        if (total > 1_048_576) {
          request.destroy(new Error('Broker response exceeded the size limit'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          reject(new Error(`Broker returned invalid JSON (HTTP ${response.statusCode ?? 0})`));
          return;
        }
        if ((response.statusCode ?? 500) < 200 || (response.statusCode ?? 500) >= 300) {
          reject(new Error(`Broker request failed (HTTP ${response.statusCode}): ${json.error ?? 'unknown_error'}`));
          return;
        }
        resolve(json);
      });
    });
    request.on('timeout', () => request.destroy(new Error('Broker request timed out')));
    request.on('error', reject);
    if (bodyText !== undefined) request.write(bodyText);
    request.end();
  });
}

function parseCsvRow(line) {
  const values = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        value += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === ',' && !quoted) {
      values.push(value);
      value = '';
    } else {
      value += char;
    }
  }
  values.push(value);
  return values;
}

function parseDeviceInventory(response) {
  const raw = response?.data?.devices ?? response?.devices;
  if (Array.isArray(raw)) {
    return raw.map((device) => ({
      id: String(device.id ?? device.devid ?? ''),
      name: String(device.name ?? device.friendlyName ?? ''),
    })).filter((device) => device.id);
  }
  if (typeof raw !== 'string' || !raw.startsWith('RAW$')) {
    throw new Error('Broker device inventory has an unsupported format');
  }

  const [schema, ...rows] = raw.slice(4).split('|');
  const columns = schema.split(',').map((field) => field.split(':', 1)[0]);
  const idIndex = columns.indexOf('id');
  const nameIndex = columns.indexOf('name');
  if (idIndex < 0 || nameIndex < 0) throw new Error('Device inventory is missing id/name columns');

  return rows.map((row) => {
    const values = parseCsvRow(row);
    return { id: values[idIndex] ?? '', name: values[nameIndex] ?? '' };
  }).filter((device) => device.id);
}

function extractAlexaToken(event) {
  return event.directive?.endpoint?.scope?.token
    ?? event.directive?.payload?.scope?.token
    ?? null;
}

function createError(event, type, message) {
  return {
    event: {
      header: {
        namespace: 'Alexa',
        name: 'ErrorResponse',
        payloadVersion: '3',
        messageId: event?.directive?.header?.messageId ?? randomUUID(),
      },
      payload: { type, message },
    },
  };
}

function createResponseHeader(event, namespace, name) {
  const header = {
    namespace,
    name,
    payloadVersion: '3',
    messageId: event.directive.header.messageId,
  };
  if (event.directive.header.correlationToken) header.correlationToken = event.directive.header.correlationToken;
  return header;
}

async function handlePower(event) {
  const id = event.directive.endpoint.endpointId;
  const on = event.directive.header.name === 'TurnOn';
  const result = await brokerRequest('/device/power', {
    method: 'POST',
    body: { deviceId: id, state: on ? 'on' : 'off' },
  });
  if (result?.error && result.error !== 0) throw new Error('HomeBox rejected the device command');

  return {
    event: {
      header: createResponseHeader(event, 'Alexa', 'Response'),
      endpoint: { endpointId: id },
      payload: {},
    },
    context: {
      properties: [{
        namespace: 'Alexa.PowerController',
        name: 'powerState',
        value: on ? 'ON' : 'OFF',
        timeOfSample: new Date().toISOString(),
        uncertaintyInMilliseconds: 500,
      }],
    },
  };
}

async function handleDiscovery(event) {
  const inventory = await brokerRequest('/devices');
  const devices = parseDeviceInventory(inventory);
  const endpoints = devices.map((device) => ({
    endpointId: device.id,
    manufacturerName: 'Chacon',
    friendlyName: device.name || `DIO device ${device.id}`,
    description: device.name || 'DIO connected device',
    displayCategories: ['LIGHT'],
    capabilities: [
      {
        type: 'AlexaInterface',
        interface: 'Alexa.PowerController',
        version: '3',
        properties: {
          supported: [{ name: 'powerState' }],
          proactivelyReported: false,
          retrievable: false,
        },
      },
      { type: 'AlexaInterface', interface: 'Alexa', version: '3' },
    ],
  }));

  return {
    event: {
      header: createResponseHeader(event, 'Alexa.Discovery', 'Discover.Response'),
      payload: { endpoints },
    },
  };
}

function handleAuthorization(event) {
  return {
    event: {
      header: createResponseHeader(event, 'Alexa.Authorization', 'AcceptGrant.Response'),
      payload: {},
    },
  };
}

export const handler = async (event) => {
  const directive = event?.directive;
  if (!directive?.header?.namespace) return createError(event, 'INVALID_DIRECTIVE', 'Directive Alexa invalide');

  if (directive.header.namespace === 'Alexa.Authorization') return handleAuthorization(event);

  const token = extractAlexaToken(event);
  try {
    const expectedToken = await getAlexaToken();
    if (!token || token !== expectedToken) {
      return createError(event, 'INVALID_AUTHORIZATION_CREDENTIAL', 'Jeton Alexa invalide');
    }
    const namespace = directive.header.namespace;
    if (namespace === 'Alexa.PowerController') return await handlePower(event);
    if (namespace === 'Alexa.Discovery') return await handleDiscovery(event);
    return createError(event, 'INVALID_DIRECTIVE', `Namespace ${namespace} non supporté`);
  } catch (error) {
    console.error('Alexa broker operation failed:', error.message);
    return createError(event, 'INTERNAL_ERROR', 'La HomeBox ou le broker est temporairement indisponible');
  }
};
