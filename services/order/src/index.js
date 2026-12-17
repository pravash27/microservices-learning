const express = require('express');
const { randomUUID } = require('crypto');
const { startRabbit, assertQueue, publish, consume, topology, createLogger } = require('@lab/shared');

const log = createLogger('order');
const PORT = process.env.PORT || 3000;
const { QUEUES, PUBLISH } = topology;

// In-memory store: fine for a lab, lost on restart.
const orders = new Map();

// Order status: PENDING -> PAID -> FULFILLED | OUT_OF_STOCK
//                      \-> PAYMENT_FAILED
const transitions = {
  [PUBLISH.PAYMENT_SUCCEEDED.routingKey]: (order, e) => { order.status = 'PAID'; order.payment = e; },
  [PUBLISH.PAYMENT_FAILED.routingKey]: (order, e) => { order.status = 'PAYMENT_FAILED'; order.payment = e; },
  [PUBLISH.INVENTORY_RESERVED.routingKey]: (order) => { order.status = 'FULFILLED'; },
  [PUBLISH.INVENTORY_INSUFFICIENT.routingKey]: (order, e) => { order.status = 'OUT_OF_STOCK'; order.missing = e.missing; },
};

// What the customer is told for each status. Sent to the notifications fanout exchange,
// so every channel (email, SMS, ...) gets the same message.
const messages = {
  PENDING: (o) => ['Order received', `We received your order ${o.orderId} (total ${o.total}).`],
  PAID: (o) => ['Payment received', `Payment of ${o.total} for order ${o.orderId} succeeded.`],
  PAYMENT_FAILED: (o) => ['Payment failed', `Payment for order ${o.orderId} failed: ${o.payment?.reason}.`],
  FULFILLED: (o) => ['Order packed', `Order ${o.orderId} is packed: ${o.items.map((i) => `${i.qty}x ${i.sku}`).join(', ')}.`],
  OUT_OF_STOCK: (o) => ['Out of stock', `Sorry, order ${o.orderId} is out of stock (${o.missing.map((m) => `${m.sku}: wanted ${m.requested}, have ${m.available}`).join('; ')}). A refund is on its way.`],
};

function notify(ch, order) {
  const [subject, text] = messages[order.status](order);
  const { exchange, routingKey } = PUBLISH.NOTIFICATION;
  publish(ch, exchange, routingKey, {
    orderId: order.orderId,
    status: order.status,
    email: order.customer,
    phone: order.phone,
    subject,
    text,
  }, { correlationId: order.orderId });
}

function main() {
  // Runs on every (re)connect.
  const rabbit = startRabbit(async (ch) => {
    await assertQueue(ch, QUEUES.ORDER_UPDATES);
    await consume(ch, QUEUES.ORDER_UPDATES.name, (event, msg) => onUpdate(ch, event, msg));
  });

  async function onUpdate(ch, event, msg) {
    const key = msg.fields.routingKey;
    const order = orders.get(event.orderId);
    if (!order) return log.warn(`${key} for unknown order ${event.orderId} (service restarted?)`);
    if (!transitions[key]) return log.warn(`ignoring unexpected event ${key}`);
    const from = order.status;
    transitions[key](order, event);
    log.info(`order ${order.orderId} ${from} -> ${order.status} (${key})`);
    notify(ch, order);
  }

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => log.debug(`${req.method} ${req.originalUrl} -> ${res.statusCode} (${Date.now() - start}ms)`));
    next();
  });

  app.get('/health', (_req, res) => res.json({ status: 'ok', rabbitmq: rabbit.channel ? 'connected' : 'disconnected' }));

  // POST /orders { "customer": "a@b.com", "phone": "+15550001111", "items": [{ "sku": "...", "qty": 1, "price": 10 }] }
  // phone is optional: without it the SMS channel skips the message.
  app.post('/orders', (req, res) => {
    const { customer, phone, items } = req.body || {};
    if (!customer || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'customer and non-empty items[] are required' });
    }
    const ch = rabbit.channel;
    if (!ch) return res.status(503).json({ error: 'message broker unavailable, try again shortly' });

    const total = items.reduce((sum, i) => sum + Number(i.qty || 1) * Number(i.price || 0), 0);
    const order = { orderId: randomUUID(), customer, phone, items, total, status: 'PENDING', createdAt: new Date().toISOString() };
    orders.set(order.orderId, order);
    log.info(`order ${order.orderId} created`, { customer, total });

    const { exchange, routingKey } = PUBLISH.ORDER_CREATED;
    publish(ch, exchange, routingKey, order, { correlationId: order.orderId });
    notify(ch, order);

    res.status(201).json(order);
  });

  app.get('/orders', (_req, res) => res.json([...orders.values()]));

  app.get('/orders/:id', (req, res) => {
    const order = orders.get(req.params.id);
    return order ? res.json(order) : res.status(404).json({ error: 'not found' });
  });

  app.listen(PORT, () => log.info(`listening on :${PORT}`));
}

main();
