# RabbitMQ Lab: Orders, Payments, Inventory + Notifications

A playground for trying RabbitMQ concepts with a small e-commerce flow: six Node.js services
on local Kubernetes, run together by Skaffold, using two exchanges:

| Exchange | Type | Used for |
|---|---|---|
| `shop.workflow` | topic | Orders, payments and inventory talk to each other. Queues pick events by routing key. |
| `notifications` | fanout | Customer messages. Every channel (email, SMS) gets its own copy of every message. |

## The flow

```
                        ┌──────────────────────── shop.workflow (topic) ───────────────────────┐
 POST /orders           │                                                                      │
 ──▶ order-service ─ order.created ────▶ [payment.order-created] ──▶ payment-service           │
         ▲              │                                                │                     │
         │              │           payment.succeeded / payment.failed ◀─┘                     │
         │              │                 │                                                    │
         │              │                 ├─ payment.succeeded ─▶ [inventory.reserve] ──▶ inventory-service
         │              │                 │                                                │   │
         │              │                 │             inventory.reserved / .insufficient ◀┘   │
         │              │                 ▼                        │                           │
         └──────────────┼──── [order.updates] ◀── payment.*, inventory.* ◀┘                     │
                        └──────────────────────────────────────────────────────────────────────┘
   order-service, on every status change
         │
         ▼
   notifications (fanout) ─┬─▶ [notification.email] ──▶ email-service: fake email
                           └─▶ [notification.sms]   ──▶ sms-service: fake SMS (skipped if no phone)

   shop.workflow ── # (every key) ─┐
   notifications ── (fanout) ──────┴─▶ [audit.events] ──▶ audit-service: appends every event to an array
```

| Service | Consumes (queue ← exchange: keys) | Publishes |
|---|---|---|
| **order-service** (HTTP :3000) | `order.updates` ← workflow: `payment.*`, `inventory.*` | `order.created` (workflow), customer messages (notifications) |
| **payment-service** | `payment.order-created` ← workflow: `order.created` | `payment.succeeded` / `payment.failed` (workflow) |
| **inventory-service** (HTTP :3001) | `inventory.reserve` ← workflow: `payment.succeeded` | `inventory.reserved` / `inventory.insufficient` (workflow) |
| **email-service** | `notification.email` ← notifications (fanout) | nothing |
| **sms-service** | `notification.sms` ← notifications (fanout) | nothing |
| **audit-service** (HTTP :3002) | `audit.events` ← workflow: `#`, and notifications (fanout) | nothing |

Order status. Each change sends one message to email and SMS:

```
PENDING ─▶ PAID ─▶ FULFILLED        (stock reserved)
   │           └─▶ OUT_OF_STOCK     (paid, but not enough stock: a real shop would refund)
   └─▶ PAYMENT_FAILED
```

Payment declines about 20% of orders (`PAYMENT_FAIL_RATE`) after a simulated 1s gateway call
(`PAYMENT_PROCESSING_MS`). Inventory starts with the products in
[services/inventory/src/products.js](services/inventory/src/products.js) and resets when its pod restarts:

| SKU | Stock |
|---|---|
| `BOOK-001` | 10 |
| `PEN-042` | 100 |
| `MUG-007` | 2 (easy to run out) |
| `LAPTOP-999` | 0 (always out of stock) |

### Design notes

- **Topic for the workflow:** each service binds only the routing keys it cares about. Payment
  wants `order.created`, inventory wants `payment.succeeded`, and order wants `payment.*` and `inventory.*`.
- **Fanout for notifications:** order-service publishes one message per status change, and the
  broker copies it to every bound queue. Adding a channel, such as push or Slack, is just a new
  queue bound to `notifications`. Nothing else changes.
- **One service and one queue per channel.** That's what makes it a real fanout: email-service
  and sms-service each get their own copy, and fail, lag and scale independently. If sms-service
  is down, email keeps going and SMS messages wait in `notification.sms`.
- **Fanout can't filter.** sms-service gets every message and decides itself to skip orders
  without a phone. The fake send delays (`EMAIL_SEND_MS`, `SMS_SEND_MS`) make SMS slower, so
  you can watch the two queues drain at different speeds.
- **Audit is just another queue.** `audit.events` is bound to `shop.workflow` with `#` (topic
  wildcard for "every routing key") and to `notifications` (fanout gets everything anyway). No
  publisher knows it exists, and if it's down, events wait in its queue and nothing else slows
  down. It keeps the newest `AUDIT_MAX_EVENTS` (1000) in memory. A real audit log would use an
  append-only store, such as a database or a RabbitMQ stream.
- **Only order-service talks to customers.** It owns the order status, so payment and inventory
  don't need to know notifications exist.
- **The payment result carries the order's `items`**, so inventory knows what to reduce without
  calling order-service. This is called event-carried state.
- **Inventory is all-or-nothing and idempotent.** It only reduces stock if every item is
  available, and it skips order IDs it has already processed.

### Changing the topology

Everything is in [shared/topology.js](shared/topology.js). Every service declares all of it on
startup, so service code doesn't change.

- `EXCHANGES`: name, type, options.
- `EXCHANGE_BINDINGS`: exchange-to-exchange bindings (`source` → `destination` for `keys`). Empty for now.
- `PUBLISH`: which exchange and routing key each message goes to.
- `QUEUES`: each queue's options and bindings, as `[{ exchange, keys }]`. One queue can bind to
  several exchanges. Fanout bindings need no keys.

When you change exchanges on a running broker:

- **Changing an existing exchange's type or options fails.** Redeclaring an existing exchange
  with a different type or options fails with `PRECONDITION_FAILED`. Use a new name, or delete
  the old exchange first.
- **Old bindings and queues stay.** Removing them from `topology.js` doesn't remove them on the
  broker. Clean up in the management UI, or restart the RabbitMQ pod. It keeps no data, so a
  restart wipes everything.

## Prerequisites

- Docker Desktop with Kubernetes enabled (`kubectl config use-context docker-desktop`)
- `kubectl`, `skaffold`

## Run

```bash
skaffold dev
```

This builds all images, deploys everything to the `rabbitmq-lab` namespace, streams logs,
and port-forwards:

| What | URL |
|---|---|
| RabbitMQ management UI | http://localhost:15672 (admin / admin) |
| RabbitMQ AMQP | amqp://admin:admin@localhost:5672 |
| Order API | http://localhost:3000 |
| Inventory API | http://localhost:3001 |
| Audit API | http://localhost:3002 |

Editing any `services/*/src/**/*.js` or `shared/**/*.js` file is synced into the running pods and
`node --watch` restarts them, with no image rebuild. Changing a `package.json` or Dockerfile triggers a rebuild.
Changes to port-forwards in `skaffold.yaml` only apply after restarting `skaffold dev`.

If a service keeps running old code after several files changed at once, restart `skaffold dev`.
This can happen after editing `shared/topology.js` and service code together: `node --watch` can
miss a file that Skaffold's sync replaced. Restarting the pod doesn't help, because it comes back
from the image, which has the old code.

Press `Ctrl+C` to stop; Skaffold deletes what it deployed.

## Try it

Open [requests.http](requests.http) in VS Code (REST Client extension) and click **Send Request**, or:

```bash
curl -X POST localhost:3000/orders -H 'content-type: application/json' -d '{"customer":"alice@example.com","phone":"+15550001111","items":[{"sku":"BOOK-001","qty":2,"price":15}]}'
```

```bash
curl localhost:3000/orders
```

```bash
curl localhost:3001/products
```

Everything that happened to one order, in order, across both exchanges:

```bash
curl "localhost:3002/events?orderId=<orderId from the response above>"
```

```bash
curl localhost:3002/events/summary
```

Logs show the event travelling through the system:

```
[order-service]        INFO  [order] order 7d31… created {"customer":"alice@example.com","total":30}
[order-service]        INFO  [rabbit] published shop.workflow / order.created
[order-service]        INFO  [rabbit] published notifications / notification
[email-service]        INFO  [email] sent email to alice@example.com {"subject":"Order received","text":"We received your order 7d31… (total 30)."}
[sms-service]          INFO  [sms] sent SMS to +15550001111: We received your order 7d31… (total 30).
[payment-service]      INFO  [payment] payment SUCCEEDED for order 7d31…
[order-service]        INFO  [order] order 7d31… PENDING -> PAID (payment.succeeded)
[inventory-service]    INFO  [inventory] reserved stock for order 7d31… [{"sku":"BOOK-001","qty":2,"remaining":8}]
[order-service]        INFO  [order] order 7d31… PAID -> FULFILLED (inventory.reserved)
[email-service]        INFO  [email] sent email to alice@example.com {"subject":"Order packed","text":"Order 7d31… is packed: 2x BOOK-001."}
[sms-service]          INFO  [sms] sent SMS to +15550001111: Order 7d31… is packed: 2x BOOK-001.
```

`correlationId` is the order id on every event, so you can grep one order across all services.
To see out-of-stock, order 3 `MUG-007` or anything with `LAPTOP-999`.

Scale payment to see round-robin delivery across competing consumers:

```bash
kubectl -n rabbitmq-lab scale deploy/payment-service --replicas=3
```

## Logs

`skaffold dev` streams logs from all pods (including RabbitMQ), prefixed by pod/container.

- **Services:** set `LOG_LEVEL` to `debug` in `k8s/02-order.yaml` … `k8s/07-audit.yaml`.
  Debug adds HTTP requests and each delivery's exchange, routing key, ids, redelivered flag and
  latency. The logger is in `shared/logger.js`.
- **Broker:** levels are in `rabbitmq/20-logging.conf` (e.g. `log.connection.level = debug`).
  `rabbitmq/Dockerfile` is a thin wrapper around `rabbitmq:4-management` so Skaffold builds it,
  which is what makes Skaffold stream its logs.
- Outside Skaffold: `kubectl -n rabbitmq-lab logs -f deploy/inventory-service`.

## Simulating outages

Run these in a second terminal while `skaffold dev` is running and watch the logs.
Skaffold doesn't restore replica counts, so bring things back yourself (or restart `skaffold dev`).

> **Note:** the broker has no persistent volume. When the RabbitMQ pod is **recreated**
> (delete / scale to 0 / rollout restart), all queues and messages are gone, even durable
> queues with persistent messages. Add a PersistentVolumeClaim (or a StatefulSet) to test durability across restarts.
>
> order-service and inventory-service keep their data **in memory**, so restarting them forgets
> orders or resets stock. Events for forgotten orders log `for unknown order`.

### Payment down: orders stay PENDING, then catch up

```bash
kubectl -n rabbitmq-lab scale deploy/payment-service --replicas=0
```

Create a few orders. They stay `PENDING`, and notification still sends the "order received"
email, because each consumer has its own queue. `payment.order-created` fills up in the
management UI. Bring payment back and watch it work through the backlog:

```bash
kubectl -n rabbitmq-lab scale deploy/payment-service --replicas=1
```

### Inventory down: orders stay PAID, then get fulfilled

```bash
kubectl -n rabbitmq-lab scale deploy/inventory-service --replicas=0
```

Payments still go through and orders stop at `PAID`. `payment.succeeded` messages wait in
`inventory.reserve`. Bring inventory back and the orders move to `FULFILLED`. Stock
resets to the seed values, because it's in memory.

```bash
kubectl -n rabbitmq-lab scale deploy/inventory-service --replicas=1
```

### SMS down: email is unaffected (fanout in action)

```bash
kubectl -n rabbitmq-lab scale deploy/sms-service --replicas=0
```

Place a few orders. Emails keep going out, while `notification.sms` fills up in the management
UI. Bring SMS back and it sends the backlog:

```bash
kubectl -n rabbitmq-lab scale deploy/sms-service --replicas=1
```

The same works the other way round with `deploy/email-service`. Orders still get paid and
fulfilled either way: notifications are a side effect, not part of the workflow.

### Audit down: nothing notices

```bash
kubectl -n rabbitmq-lab scale deploy/audit-service --replicas=0
```

Orders, payments and notifications carry on. `audit.events` fills up, and the audit service
catches up when it returns. Its array starts empty after the restart, but the queued events
fill it again:

```bash
kubectl -n rabbitmq-lab scale deploy/audit-service --replicas=1
```

### Slow consumer: scale one channel

Raise `SMS_SEND_MS` in `k8s/06-sms.yaml` (e.g. `"3000"`). `notification.sms` backs up while
email stays empty. Then scale only SMS:

```bash
kubectl -n rabbitmq-lab scale deploy/sms-service --replicas=3
```

The 3 replicas share `notification.sms` (competing consumers), and email isn't affected.

### Order service down

```bash
kubectl -n rabbitmq-lab scale deploy/order-service --replicas=0
```

```bash
kubectl -n rabbitmq-lab scale deploy/order-service --replicas=1
```

No new orders can be created. Updates published while it was down wait in `order.updates`.
Because orders are in memory, they show up as unknown orders after the restart.
The port-forward to `:3000` may drop. Restart `skaffold dev` if it doesn't reconnect.

### RabbitMQ down

```bash
kubectl -n rabbitmq-lab scale deploy/rabbitmq --replicas=0
```

Every service logs `connection closed, reconnecting in 2000ms` and keeps retrying. They don't
exit, so the pods stay up. Meanwhile `POST /orders` returns `503`, and `/health` on
order and inventory shows `"rabbitmq":"disconnected"`. Bring the broker back and every service
reconnects, redeclares its exchanges and queues, and resumes consuming:

```bash
kubectl -n rabbitmq-lab scale deploy/rabbitmq --replicas=1
```

To restart the broker instead of stopping it (a short outage):

```bash
kubectl -n rabbitmq-lab rollout restart deploy/rabbitmq
```

```bash
kubectl -n rabbitmq-lab delete pod -l app=rabbitmq
```

### Broker up, but connections dropped

Kills every client connection without restarting RabbitMQ, so queue contents survive. The
services reconnect within about 2s:

```bash
kubectl -n rabbitmq-lab exec deploy/rabbitmq -- rabbitmqctl close_all_connections "testing outage"
```

### Broker blocks publishers (memory alarm)

This triggers the `connection blocked by broker` log. Publishes are held while the alarm is on:

```bash
kubectl -n rabbitmq-lab exec deploy/rabbitmq -- rabbitmqctl set_vm_memory_high_watermark 0.0001
```

```bash
kubectl -n rabbitmq-lab exec deploy/rabbitmq -- rabbitmqctl set_vm_memory_high_watermark 0.6
```

### Check state

```bash
kubectl -n rabbitmq-lab get pods -w
```

```bash
kubectl -n rabbitmq-lab exec deploy/rabbitmq -- rabbitmqctl list_queues name messages_ready messages_unacknowledged consumers
```

```bash
kubectl -n rabbitmq-lab exec deploy/rabbitmq -- rabbitmqctl list_bindings source_name destination_name destination_kind routing_key
```

## Layout

```
services/order/src/index.js          HTTP API, publishes order.created, tracks status, sends customer messages
services/payment/src/index.js        order.created -> payment.succeeded | payment.failed
services/inventory/src/index.js      payment.succeeded -> reduce stock -> inventory.reserved | inventory.insufficient
services/inventory/src/products.js   seed catalogue and stock
services/email/src/index.js          notification.email (fanout copy) -> fake email
services/sms/src/index.js            notification.sms (fanout copy) -> fake SMS, skips orders without a phone
services/audit/src/index.js          audit.events (# + fanout) -> in-memory array, GET /events, /events/summary
shared/                              @lab/shared npm workspace used by all services
  topology.js                        exchanges, exchange bindings, routing keys, queues + bindings
  rabbit.js                          startRabbit (connect + auto-reconnect), assertQueue, publish, consume
  logger.js                          leveled logger (LOG_LEVEL)
rabbitmq/                            broker image wrapper + logging config
k8s/                                 namespace, RabbitMQ, one manifest per service
skaffold.yaml                        build + deploy + sync + port-forward
requests.http                        REST Client requests (order + inventory APIs, RabbitMQ management API)
```

Services are npm workspaces, so each image is built from the repo root and includes `shared/`.
To run a service outside Kubernetes (with `skaffold dev` port-forwarding RabbitMQ), run these from the repo root:

```bash
npm install
```

```bash
RABBITMQ_URL=amqp://admin:admin@localhost:5672 PORT=3100 node services/order/src/index.js
```

## Concepts to try (and where)

- **Compensation / saga:** on `inventory.insufficient`, have payment-service issue a refund
  (`payment.refunded`) instead of just emailing.
- **Retries + dead-letter exchange:** send failed handlers to a DLX/retry queue
  (`consume` in `shared/rabbit.js` currently nacks without requeue).
- **Publisher confirms:** use `createConfirmChannel` in order-service so an order only gets a
  `201` once the broker has it.
- **Idempotent consumers:** inventory already skips duplicate order IDs. Try redelivering a
  message (nack with requeue) to see it.
- **Prefetch / fair dispatch:** vary `prefetch` with 3 payment replicas.
- **Message & queue TTL, max-length:** expire unpaid orders.
- **Headers exchange:** route by message headers, such as `x-priority: vip`.
- **Another notification channel:** add a `push-service` with a `notification.push` queue bound
  to `notifications`. Nothing else changes.
- **Exchange-to-exchange binding:** give audit its own `audit` fanout exchange, bound to both
  `shop.workflow` (`#`) and `notifications`, and bind `audit.events` to that one exchange.
- **Streams:** switch `audit.events` to `x-queue-type: stream` so the audit log survives
  restarts and can be replayed from any offset.
- **Priority queues:** VIP customers paid first.
- **Quorum queues and streams:** switch `payment.order-created` to `x-queue-type: quorum`.
- **RPC with `replyTo` / `correlationId`:** order-service asks inventory for stock synchronously before accepting an order.
