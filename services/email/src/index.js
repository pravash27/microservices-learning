const { startRabbit, assertQueue, consume, topology, createLogger, sleep } = require('@lab/shared');

const log = createLogger('email');
const { QUEUES } = topology;
const SEND_MS = Number(process.env.EMAIL_SEND_MS ?? 200); // simulated mail-provider latency

// Own queue bound to the `notifications` fanout exchange: gets a copy of every message,
// independent of the SMS service.
startRabbit(async (ch) => {
  await assertQueue(ch, QUEUES.NOTIFICATION_EMAIL);
  await consume(ch, QUEUES.NOTIFICATION_EMAIL.name, async (n) => {
    if (!n.email) return log.warn(`no email address for order ${n.orderId}, skipping`);
    await sleep(SEND_MS);
    // Fake send: a real service would call SES / SendGrid / SMTP here.
    log.info(`sent email to ${n.email}`, { subject: n.subject, text: n.text, orderId: n.orderId });
  });
});
