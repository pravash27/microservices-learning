const express = require('express');
const { startRabbit, assertQueue, publish, consume, topology, createLogger } = require('@lab/shared');
const seed = require('./products');

const log = createLogger('inventory');
const PORT = process.env.PORT || 3001;
const LOW_STOCK = Number(process.env.LOW_STOCK_THRESHOLD ?? 2);
const { QUEUES, PUBLISH } = topology;

// In-memory stock: sku -> product. Fine for a lab, resets on restart.
const products = new Map(seed.map((p) => [p.sku, { ...p }]));
// Orders already handled, so a redelivered payment.succeeded doesn't reduce stock twice.
const processedOrders = new Set();

// All-or-nothing: only reduce stock if every item is available.
function reserve(items) {
  const missing = items
    .map(({ sku, qty = 1 }) => ({ sku, requested: qty, available: products.get(sku)?.stock ?? 0 }))
    .filter((i) => i.available < i.requested);
  if (missing.length) return { ok: false, missing };

  const reserved = items.map(({ sku, qty = 1 }) => {
    const p = products.get(sku);
    p.stock -= qty;
    if (p.stock <= LOW_STOCK) log.warn(`low stock: ${sku} has ${p.stock} left`);
    return { sku, qty, remaining: p.stock };
  });
  return { ok: true, reserved };
}

function main() {
  // Runs on every (re)connect.
  const rabbit = startRabbit(async (ch) => {
    await assertQueue(ch, QUEUES.INVENTORY_RESERVE);
    await consume(ch, QUEUES.INVENTORY_RESERVE.name, (payment) => onPaymentSucceeded(ch, payment));
  });

  // payment.succeeded -> reduce stock -> inventory.reserved | inventory.insufficient
  async function onPaymentSucceeded(ch, payment) {
    const { orderId, customer, items } = payment;
    if (!Array.isArray(items)) return log.warn(`payment for order ${orderId} has no items, skipping`);
    if (processedOrders.has(orderId)) return log.warn(`order ${orderId} already processed, skipping duplicate`);
    processedOrders.add(orderId);

    const result = reserve(items);
    if (result.ok) {
      log.info(`reserved stock for order ${orderId}`, result.reserved);
      const { exchange, routingKey } = PUBLISH.INVENTORY_RESERVED;
      publish(ch, exchange, routingKey, { orderId, customer, items: result.reserved }, { correlationId: orderId });
    } else {
      log.warn(`insufficient stock for order ${orderId}`, result.missing);
      const { exchange, routingKey } = PUBLISH.INVENTORY_INSUFFICIENT;
      publish(ch, exchange, routingKey, { orderId, customer, missing: result.missing }, { correlationId: orderId });
    }
  }

  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ status: 'ok', rabbitmq: rabbit.channel ? 'connected' : 'disconnected' }));

  app.get('/products', (_req, res) => res.json([...products.values()]));

  app.get('/products/:sku', (req, res) => {
    const p = products.get(req.params.sku);
    return p ? res.json(p) : res.status(404).json({ error: 'not found' });
  });

  // POST /products/:sku/restock { "qty": 10 }
  app.post('/products/:sku/restock', (req, res) => {
    const p = products.get(req.params.sku);
    if (!p) return res.status(404).json({ error: 'not found' });
    const qty = Number(req.body?.qty);
    if (!Number.isInteger(qty) || qty <= 0) return res.status(400).json({ error: 'qty must be a positive integer' });
    p.stock += qty;
    log.info(`restocked ${p.sku} +${qty} -> ${p.stock}`);
    res.json(p);
  });

  app.listen(PORT, () => log.info(`listening on :${PORT}`, { products: [...products.values()].map((p) => `${p.sku}=${p.stock}`) }));
}

main();
