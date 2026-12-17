const express = require('express');
const { startRabbit, assertQueue, consume, topology, createLogger } = require('@lab/shared');

const log = createLogger('audit');
const PORT = process.env.PORT || 3002;
const MAX_EVENTS = Number(process.env.AUDIT_MAX_EVENTS ?? 1000); // oldest dropped beyond this
const { QUEUES } = topology;

// The audit log: an in-memory array, newest last. Lost on restart; a real audit service
// would write to an append-only store (database, S3, a RabbitMQ stream...).
const events = [];

function record(payload, msg) {
  const { exchange, routingKey, redelivered } = msg.fields;
  const { messageId, correlationId, timestamp, type } = msg.properties;
  events.push({
    seq: events.length ? events[events.length - 1].seq + 1 : 1,
    receivedAt: new Date().toISOString(),
    publishedAt: timestamp ? new Date(timestamp).toISOString() : undefined,
    exchange,
    routingKey,
    type,
    messageId,
    correlationId,
    redelivered,
    payload,
  });
  if (events.length > MAX_EVENTS) events.shift();
  log.info(`#${events[events.length - 1].seq} ${exchange} / ${routingKey}`, { correlationId });
}

// One queue bound to both exchanges (see shared/topology.js), so it sees every event.
const rabbit = startRabbit(async (ch) => {
  await assertQueue(ch, QUEUES.AUDIT_EVENTS);
  await consume(ch, QUEUES.AUDIT_EVENTS.name, async (payload, msg) => record(payload, msg), { prefetch: 50 });
});

const app = express();

app.get('/health', (_req, res) => res.json({ status: 'ok', rabbitmq: rabbit.channel ? 'connected' : 'disconnected', events: events.length }));

// GET /events?orderId=...&routingKey=payment.*&exchange=notifications&limit=50
// routingKey supports a trailing * (e.g. payment.*). Newest last.
app.get('/events', (req, res) => {
  const { orderId, routingKey, exchange } = req.query;
  const limit = Number(req.query.limit ?? 100);
  let result = events;
  if (orderId) result = result.filter((e) => e.correlationId === orderId || e.payload?.orderId === orderId);
  if (exchange) result = result.filter((e) => e.exchange === exchange);
  if (routingKey) {
    result = routingKey.endsWith('*')
      ? result.filter((e) => e.routingKey?.startsWith(routingKey.slice(0, -1)))
      : result.filter((e) => e.routingKey === routingKey);
  }
  res.json({ total: result.length, events: result.slice(-limit) });
});

// GET /events/summary -> count per exchange / routing key
app.get('/events/summary', (_req, res) => {
  const counts = {};
  for (const e of events) {
    const key = `${e.exchange} / ${e.routingKey}`;
    counts[key] = (counts[key] || 0) + 1;
  }
  res.json({ total: events.length, counts });
});

app.listen(PORT, () => log.info(`listening on :${PORT}`));
