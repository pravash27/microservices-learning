// Seed catalogue, loaded into memory on startup (stock resets when the pod restarts).
module.exports = [
  { sku: 'BOOK-001', name: 'RabbitMQ in Depth', price: 15, stock: 10 },
  { sku: 'PEN-042', name: 'Gel pen', price: 3, stock: 100 },
  { sku: 'MUG-007', name: 'Coffee mug', price: 12, stock: 2 },
  { sku: 'LAPTOP-999', name: 'Laptop', price: 1200, stock: 0 },
];
