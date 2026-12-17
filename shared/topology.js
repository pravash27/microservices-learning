// Single source of truth for exchange / queue / routing-key names.
//
//  1) shop.workflow (topic): orders, payments and inventory talk to each other
//
//     order-service ── order.created ──▶ [payment.order-created] ──▶ payment-service
//     payment-service ── payment.succeeded ──▶ [inventory.reserve] ──▶ inventory-service
//     payment-service ── payment.*  ─┐
//     inventory-service ── inventory.* ─┴──▶ [order.updates] ──▶ order-service (tracks status)
//
//  2) notifications (fanout): every message goes to every channel
//
//     order-service ── on each status change ──▶ notifications ─┬─▶ [notification.email] ──▶ email-service (fake email)
//                                                               └─▶ [notification.sms]   ──▶ sms-service   (fake SMS)
//
//  3) audit: one queue bound to both exchanges records everything
//
//     shop.workflow  ── # (every routing key) ─┐
//     notifications  ── (fanout, everything) ──┴──▶ [audit.events] ──▶ audit-service
//
// To change the layout: edit EXCHANGES, EXCHANGE_BINDINGS, PUBLISH and QUEUES below.
// No service code needs to change.

const EXCHANGES = {
  WORKFLOW: { name: 'shop.workflow', type: 'topic', options: { durable: true } },
  NOTIFICATIONS: { name: 'notifications', type: 'fanout', options: { durable: true } },
};

// Exchange-to-exchange bindings: messages matching `keys` on `source` are also routed to `destination`.
// Not used right now. Example: { source: 'shop.workflow', destination: 'audit', keys: ['#'] }
const EXCHANGE_BINDINGS = [];

// What each event is published to: { exchange, routingKey }
const PUBLISH = {
  ORDER_CREATED: { exchange: EXCHANGES.WORKFLOW.name, routingKey: 'order.created' },
  PAYMENT_SUCCEEDED: { exchange: EXCHANGES.WORKFLOW.name, routingKey: 'payment.succeeded' },
  PAYMENT_FAILED: { exchange: EXCHANGES.WORKFLOW.name, routingKey: 'payment.failed' },
  INVENTORY_RESERVED: { exchange: EXCHANGES.WORKFLOW.name, routingKey: 'inventory.reserved' },
  INVENTORY_INSUFFICIENT: { exchange: EXCHANGES.WORKFLOW.name, routingKey: 'inventory.insufficient' },
  // Fanout ignores the routing key; we still set one so logs say what kind of message it is.
  NOTIFICATION: { exchange: EXCHANGES.NOTIFICATIONS.name, routingKey: 'notification' },
};

// Queues (named <owner>.<purpose>) and what they are bound to.
// A queue can be bound to several exchanges. Fanout bindings need no keys.
const QUEUES = {
  PAYMENT_ORDER_CREATED: {
    name: 'payment.order-created',
    options: { durable: true },
    bindings: [{ exchange: EXCHANGES.WORKFLOW.name, keys: ['order.created'] }],
  },
  INVENTORY_RESERVE: {
    name: 'inventory.reserve',
    options: { durable: true },
    bindings: [{ exchange: EXCHANGES.WORKFLOW.name, keys: ['payment.succeeded'] }],
  },
  ORDER_UPDATES: {
    name: 'order.updates',
    options: { durable: true },
    bindings: [{ exchange: EXCHANGES.WORKFLOW.name, keys: ['payment.*', 'inventory.*'] }],
  },
  NOTIFICATION_EMAIL: {
    name: 'notification.email',
    options: { durable: true },
    bindings: [{ exchange: EXCHANGES.NOTIFICATIONS.name }],
  },
  NOTIFICATION_SMS: {
    name: 'notification.sms',
    options: { durable: true },
    bindings: [{ exchange: EXCHANGES.NOTIFICATIONS.name }],
  },
  AUDIT_EVENTS: {
    name: 'audit.events',
    options: { durable: true },
    bindings: [
      { exchange: EXCHANGES.WORKFLOW.name, keys: ['#'] }, // topic wildcard: # matches every routing key
      { exchange: EXCHANGES.NOTIFICATIONS.name },          // fanout: gets every message anyway
    ],
  },
};

module.exports = { EXCHANGES, EXCHANGE_BINDINGS, PUBLISH, QUEUES };
