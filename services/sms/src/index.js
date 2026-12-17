const { startRabbit, assertQueue, consume, topology, createLogger, sleep } = require('@lab/shared');

const log = createLogger('sms');
const { QUEUES } = topology;
const SEND_MS = Number(process.env.SMS_SEND_MS ?? 500); // simulated SMS-gateway latency

// Own queue bound to the `notifications` fanout exchange: gets a copy of every message,
// independent of the email service. Fanout can't filter, so this service decides itself
// to skip messages it can't deliver (no phone number).
startRabbit(async (ch) => {
  await assertQueue(ch, QUEUES.NOTIFICATION_SMS);
  await consume(ch, QUEUES.NOTIFICATION_SMS.name, async (n) => {
    if (!n.phone) return log.debug(`no phone for order ${n.orderId}, skipping`);
    await sleep(SEND_MS);
    // Fake send: a real service would call Twilio / SNS here.
    log.info(`sent SMS to ${n.phone}: ${n.text}`, { orderId: n.orderId });
  });
});
