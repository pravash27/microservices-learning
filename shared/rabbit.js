const amqp = require('amqplib');
const { randomUUID } = require('crypto');
const createLogger = require('./logger');
const { EXCHANGES, EXCHANGE_BINDINGS } = require('./topology');

const log = createLogger('rabbit');
const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
const safeUrl = RABBITMQ_URL.replace(/\/\/([^:]+):[^@]+@/, '//$1:***@');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Keeps a connection + channel alive for the life of the process.
//   setup(ch) runs after every (re)connect: declare queues, start consumers.
//   Returns `rabbit`, where rabbit.channel is the live channel, or null while disconnected.
//
// We reconnect in-process instead of exiting: under `node --watch` (used for skaffold file
// sync) an exited process just waits for a file change, so Kubernetes would never restart it.
function startRabbit(setup, { retryMs = 2000 } = {}) {
  const rabbit = { channel: null };

  const connectLoop = async () => {
    for (let attempt = 1; ; attempt++) {
      let conn;
      try {
        log.info(`connecting to ${safeUrl} (attempt ${attempt})`);
        conn = await amqp.connect(RABBITMQ_URL);
        conn.on('error', (err) => log.error('connection error', err.message));
        conn.on('blocked', (reason) => log.warn('connection blocked by broker', reason));
        conn.on('unblocked', () => log.info('connection unblocked'));

        const ch = await createChannel(conn);
        await setup(ch);

        // A channel can die on its own (e.g. PRECONDITION_FAILED). Close the connection so we rebuild both.
        ch.on('close', () => conn.close().catch(() => {}));
        conn.on('close', () => {
          rabbit.channel = null;
          log.error(`connection closed, reconnecting in ${retryMs}ms`);
          setTimeout(connectLoop, retryMs);
        });

        rabbit.channel = ch;
        log.info('connected and ready');
        return;
      } catch (err) {
        log.warn(`connect/setup failed: ${err.message}; retrying in ${retryMs}ms`);
        if (conn) await conn.close().catch(() => {});
        await sleep(retryMs);
      }
    }
  };

  connectLoop();
  return rabbit;
}

// Channel with lifecycle events logged. Declares every exchange in topology.EXCHANGES
// and every exchange-to-exchange binding, so publishing and binding never hit a missing exchange.
async function createChannel(conn) {
  const ch = await conn.createChannel();
  ch.on('error', (err) => log.error('channel error', err.message));
  ch.on('close', () => log.warn('channel closed'));
  ch.on('return', (msg) => log.warn('message returned (unroutable)', {
    exchange: msg.fields.exchange, routingKey: msg.fields.routingKey, replyText: msg.fields.replyText,
  }));
  ch.on('drain', () => log.info('channel drained, safe to publish again'));
  for (const ex of Object.values(EXCHANGES)) await assertExchange(ch, ex);
  for (const b of EXCHANGE_BINDINGS) await bindExchange(ch, b);
  return ch;
}

// Exchange-to-exchange binding: messages on `source` matching a key are also routed to `destination`.
async function bindExchange(ch, { source, destination, keys = [''] }) {
  for (const key of keys) await ch.bindExchange(destination, source, key);
  log.debug(`exchange binding: ${source} -[${keys.join(', ')}]-> ${destination}`);
}

// Declare an exchange. Redeclaring an existing name with a different type/options fails
// with PRECONDITION_FAILED: rename it or delete the old one first.
async function assertExchange(ch, { name, type = 'topic', options = { durable: true } }) {
  await ch.assertExchange(name, type, options);
  log.debug(`exchange ready: ${name} (${type})`);
}

// Declare a queue and bind it. bindings: [{ exchange, keys: [...] }]. Idempotent.
// Note: removing a binding here does NOT unbind it on the broker; use ch.unbindQueue or the UI.
async function assertQueue(ch, { name, options = { durable: true }, bindings = [] }) {
  const q = await ch.assertQueue(name, options);
  for (const { exchange, keys = [''] } of bindings) {
    for (const key of keys) await ch.bindQueue(name, exchange, key);
  }
  log.info(`queue ready: ${name}`, {
    bindings: bindings.map((b) => `${b.exchange} <- ${(b.keys || ['']).join(', ')}`),
    messageCount: q.messageCount,
    consumerCount: q.consumerCount,
  });
  return q;
}

// Publish a JSON event to an exchange.
function publish(ch, exchange, routingKey, payload, { correlationId, headers } = {}) {
  const messageId = randomUUID();
  const ok = ch.publish(exchange, routingKey, Buffer.from(JSON.stringify(payload)), {
    persistent: true,
    contentType: 'application/json',
    type: routingKey,
    messageId,
    correlationId,
    timestamp: Date.now(),
    headers,
  });
  if (ok) log.info(`published ${exchange} / ${routingKey}`, { messageId, correlationId });
  else log.warn(`publish buffer full, wait for 'drain'`, { exchange, routingKey, messageId });
  return messageId;
}

// Consume JSON events. handler(payload, msg) -> ack on success, nack (no requeue) on throw.
// Experiment here: requeue, retries, dead-letter exchanges, prefetch.
async function consume(ch, queue, handler, { prefetch = 1 } = {}) {
  await ch.prefetch(prefetch);
  const { consumerTag } = await ch.consume(queue, async (msg) => {
    if (msg === null) return log.warn(`consumer on ${queue} cancelled by broker`);
    const { deliveryTag, redelivered, exchange, routingKey } = msg.fields;
    const { messageId, correlationId, timestamp } = msg.properties;
    log.debug(`delivery #${deliveryTag} from ${queue}`, {
      exchange, routingKey, messageId, correlationId, redelivered,
      latencyMs: timestamp ? Date.now() - timestamp : undefined,
    });
    try {
      await handler(JSON.parse(msg.content.toString()), msg);
      ch.ack(msg);
    } catch (err) {
      log.error(`handler failed for ${routingKey} #${deliveryTag}, nack (dropped)`, err);
      ch.nack(msg, false, false);
    }
  });
  log.info(`consuming ${queue}`, { consumerTag, prefetch });
}

module.exports = { startRabbit, createChannel, assertExchange, bindExchange, assertQueue, publish, consume, sleep };
