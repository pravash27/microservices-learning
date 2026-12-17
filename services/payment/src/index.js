const { randomUUID } = require('crypto');
const { startRabbit, assertQueue, publish, consume, topology, createLogger, sleep } = require('@lab/shared');

const log = createLogger('payment');
const { QUEUES, PUBLISH } = topology;

const FAIL_RATE = Number(process.env.PAYMENT_FAIL_RATE ?? 0.2);     // chance a payment is declined
const PROCESSING_MS = Number(process.env.PAYMENT_PROCESSING_MS ?? 1000); // simulated gateway latency

// Runs on every (re)connect.
startRabbit(async (ch) => {
  await assertQueue(ch, QUEUES.PAYMENT_ORDER_CREATED);

  // order.created -> charge -> payment.succeeded | payment.failed
  await consume(ch, QUEUES.PAYMENT_ORDER_CREATED.name, async (order, msg) => {
    // Guard: only charge real orders (e.g. if the queue gets bound to the wrong exchange/key).
    if (msg.fields.routingKey !== PUBLISH.ORDER_CREATED.routingKey) {
      return log.warn(`ignoring unexpected ${msg.fields.routingKey} on ${QUEUES.PAYMENT_ORDER_CREATED.name}`);
    }
    log.info(`charging ${order.customer} ${order.total} for order ${order.orderId}`);
    await sleep(PROCESSING_MS);

    const declined = Math.random() < FAIL_RATE;
    const result = {
      paymentId: randomUUID(),
      orderId: order.orderId,
      customer: order.customer,
      amount: order.total,
      items: order.items, // carried forward so inventory knows what to reduce
      status: declined ? 'FAILED' : 'SUCCEEDED',
      reason: declined ? 'card declined (simulated)' : undefined,
      processedAt: new Date().toISOString(),
    };
    log.info(`payment ${result.status} for order ${order.orderId}`);
    const { exchange, routingKey } = declined ? PUBLISH.PAYMENT_FAILED : PUBLISH.PAYMENT_SUCCEEDED;
    publish(ch, exchange, routingKey, result, { correlationId: order.orderId });
  });
});
