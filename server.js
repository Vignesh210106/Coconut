// Thanjavur Fresh Coconuts — backend
// Matches the live frontend at https://vignesh210106.github.io/Coconut/
// Frontend calls:
//   GET  /api/products  -> JSON array of products
//   POST /api/orders    -> { success: true, orderId: "..." }
//
// Database: Supabase (free Postgres) when SUPABASE_URL and
// SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) are set.
// Without them it falls back to data/db.json for laptop testing only.
// No npm packages needed. Node.js 18+ only:  node server.js

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 5000);
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const USE_SUPABASE = Boolean(SUPABASE_URL && SUPABASE_KEY);
const DB_FILE = path.join(__dirname, 'data', 'db.json');

// Order alerts (optional, env-gated). Email via Resend, WhatsApp via CallMeBot.
const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
const ALERT_EMAIL_TO = process.env.ALERT_EMAIL_TO || '';
const ALERT_EMAIL_FROM = process.env.ALERT_EMAIL_FROM || 'Thanjavur Fresh Coconuts <onboarding@resend.dev>';
const WHATSAPP_PHONE = (process.env.WHATSAPP_PHONE || '').replace(/\D/g, '');
const CALLMEBOT_APIKEY = process.env.CALLMEBOT_APIKEY || '';

const SEED_PRODUCTS = [
  { id: 1, name: 'Tender Coconut', price: 45, unit: 'piece', stock: 120, description: 'Fresh green tender coconut, full of sweet water', emoji: '🥥' },
  { id: 2, name: 'Mature Coconut', price: 30, unit: 'piece', stock: 200, description: 'Fully matured brown coconut for cooking', emoji: '🥥' },
  { id: 3, name: 'Coconut Oil (Cold Pressed)', price: 350, unit: 'litre', stock: 40, description: 'Pure cold-pressed coconut oil, no additives', emoji: '🫙' },
  { id: 4, name: 'Coconut Milk', price: 80, unit: '500ml', stock: 60, description: 'Freshly extracted thick coconut milk', emoji: '🥛' },
  { id: 5, name: 'Desiccated Coconut', price: 120, unit: '500g', stock: 35, description: 'Dried shredded coconut for sweets & cooking', emoji: '🥥' },
  { id: 6, name: 'Coconut Shell Charcoal', price: 150, unit: 'kg', stock: 25, description: 'Eco-friendly charcoal from coconut shells', emoji: '🔥' },
];

// ---------- Supabase REST helpers ----------
async function supabase(pathname, options = {}) {
  const headers = {
    apikey: SUPABASE_KEY,
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  // Legacy service_role keys are JWTs and also go in Authorization.
  // New secret keys (sb_secret_...) are sent as apikey only.
  if (SUPABASE_KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${SUPABASE_KEY}`;

  const response = await fetch(`${SUPABASE_URL}/rest/v1${pathname}`, { ...options, headers });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const message = (data && (data.message || data.hint)) || `Database error (${response.status})`;
    throw new Error(message);
  }
  return data;
}

function productFromRow(row) {
  return {
    id: Number(row.id),
    name: row.name,
    price: Number(row.price),
    unit: row.unit,
    stock: Number(row.stock),
    description: row.description || '',
    emoji: row.emoji || '🥥',
    // Frontend product cards display a minimum order quantity.
    minOrder: Number(row.min_order || row.minOrder || 1),
  };
}

function orderFromRow(row) {
  return {
    orderId: row.order_id,
    customer: { name: row.customer_name, phone: row.phone, email: row.email || '', address: row.address },
    items: row.items,
    total: Number(row.total),
    note: row.note || '',
    status: row.status,
    payment: row.payment,
    createdAt: row.created_at,
  };
}

// ---------- Local file fallback (laptop testing only) ----------
function loadLocalDb() {
  try {
    const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (Array.isArray(db.products) && Array.isArray(db.orders)) return db;
  } catch { /* first run */ }
  return { products: SEED_PRODUCTS, orders: [] };
}

function saveLocalDb(db) {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

// ---------- Data layer ----------
const store = {
  async getProducts() {
    if (USE_SUPABASE) {
      const rows = await supabase('/products?select=id,name,price,unit,stock,description,emoji&order=id.asc');
      return rows.map(productFromRow);
    }
    return loadLocalDb().products.map((p) => ({ minOrder: 1, ...p }));
  },

  async adjustStock(productId, delta) {
    // Returns new stock, or null if not enough stock.
    if (USE_SUPABASE) {
      return supabase('/rpc/adjust_stock', {
        method: 'POST',
        body: JSON.stringify({ product_id: productId, delta }),
      });
    }
    const db = loadLocalDb();
    const product = db.products.find((p) => p.id === productId);
    if (!product || product.stock + delta < 0) return null;
    product.stock += delta;
    saveLocalDb(db);
    return product.stock;
  },

  async insertOrder(order) {
    if (USE_SUPABASE) {
      await supabase('/orders', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({
          order_id: order.orderId,
          customer_name: order.customer.name,
          phone: order.customer.phone,
          email: order.customer.email,
          address: order.customer.address,
          items: order.items,
          total: order.total,
          note: order.note,
          status: order.status,
          payment: order.payment,
        }),
      });
      return;
    }
    const db = loadLocalDb();
    db.orders.push(order);
    saveLocalDb(db);
  },

  async listOrders() {
    if (USE_SUPABASE) {
      const rows = await supabase('/orders?select=*&order=created_at.desc');
      return rows.map(orderFromRow);
    }
    return [...loadLocalDb().orders].reverse();
  },

  async updateOrderStatus(orderId, status) {
    if (USE_SUPABASE) {
      const rows = await supabase(`/orders?order_id=eq.${encodeURIComponent(orderId)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ status }),
      });
      return rows && rows[0] ? orderFromRow(rows[0]) : null;
    }
    const db = loadLocalDb();
    const order = db.orders.find((o) => o.orderId === orderId);
    if (!order) return null;
    order.status = status;
    saveLocalDb(db);
    return order;
  },

  async insertProduct(product) {
    if (USE_SUPABASE) {
      const rows = await supabase('/products', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(product),
      });
      return productFromRow(rows[0]);
    }
    const db = loadLocalDb();
    const created = { id: Math.max(0, ...db.products.map((p) => p.id)) + 1, ...product };
    db.products.push(created);
    saveLocalDb(db);
    return created;
  },

  async updateProduct(id, changes) {
    if (USE_SUPABASE) {
      const rows = await supabase(`/products?id=eq.${id}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(changes),
      });
      return rows && rows[0] ? productFromRow(rows[0]) : null;
    }
    const db = loadLocalDb();
    const product = db.products.find((p) => p.id === id);
    if (!product) return null;
    Object.assign(product, changes);
    saveLocalDb(db);
    return product;
  },

  async deleteProduct(id) {
    if (USE_SUPABASE) {
      await supabase(`/products?id=eq.${id}`, { method: 'DELETE' });
      return;
    }
    const db = loadLocalDb();
    db.products = db.products.filter((p) => p.id !== id);
    saveLocalDb(db);
  },
};

// ---------- Order alerts ----------
function orderAlertText(order) {
  const lines = order.items.map(
    (item) => `- ${item.name} x ${item.quantity} = ₹${item.lineTotal}`
  );
  return [
    `🥥 New coconut order ${order.orderId}`,
    ...lines,
    `Total: ₹${order.total} (pay on delivery)`,
    `Customer: ${order.customer.name}`,
    `Phone: ${order.customer.phone}`,
    order.customer.email ? `Email: ${order.customer.email}` : null,
    `Address: ${order.customer.address}`,
    order.note ? `Notes: ${order.note}` : null,
    'Please call the customer to confirm delivery.',
  ].filter(Boolean).join('\n');
}

async function sendEmailAlert(order, text) {
  if (!RESEND_API_KEY || !ALERT_EMAIL_TO) return 'email not configured';
  const response = await fetch(process.env.RESEND_API_URL || 'https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: ALERT_EMAIL_FROM,
      to: [ALERT_EMAIL_TO],
      subject: `🥥 New order ${order.orderId} — ₹${order.total} — ${order.customer.name}`,
      text,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`Resend error ${response.status}`);
  return 'email sent';
}

async function sendWhatsAppAlert(text) {
  if (!WHATSAPP_PHONE || !CALLMEBOT_APIKEY) return 'whatsapp not configured';
  const base = process.env.CALLMEBOT_API_URL || 'https://api.callmebot.com/whatsapp.php';
  const url = `${base}?phone=${encodeURIComponent(WHATSAPP_PHONE)}`
    + `&text=${encodeURIComponent(text)}`
    + `&apikey=${encodeURIComponent(CALLMEBOT_APIKEY)}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`CallMeBot error ${response.status}`);
  return 'whatsapp sent';
}

// Alerts never block or fail an order: the order is already saved.
async function sendOrderAlerts(order) {
  const text = orderAlertText(order);
  const results = await Promise.allSettled([
    sendEmailAlert(order, text),
    sendWhatsAppAlert(text),
  ]);
  for (const result of results) {
    if (result.status === 'fulfilled') console.log(`Order ${order.orderId} alert: ${result.value}`);
    else console.error(`Order ${order.orderId} alert failed: ${result.reason.message}`);
  }
}

// ---------- HTTP helpers ----------
function allowedOrigin(origin) {
  if (!origin) return '*';
  const extra = (process.env.FRONTEND_URL || '').split(',').map((s) => s.trim()).filter(Boolean);
  const allowed = ['https://vignesh210106.github.io', ...extra];
  if (allowed.includes(origin)) return origin;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return allowed[0];
}

function send(req, res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': allowedOrigin(req.headers.origin),
    'Access-Control-Allow-Headers': 'Content-Type, x-admin-key',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) reject(new Error('Request too large'));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'OPTIONS') return send(req, res, 204, {});

  try {
    if (req.method === 'GET' && (pathname === '/' || pathname === '/api/health')) {
      return send(req, res, 200, {
        success: true,
        message: 'Thanjavur Fresh Coconuts backend is running',
        database: USE_SUPABASE ? 'supabase' : 'local-file (testing only)',
        alerts: {
          email: Boolean(RESEND_API_KEY && ALERT_EMAIL_TO),
          whatsapp: Boolean(WHATSAPP_PHONE && CALLMEBOT_APIKEY),
        },
      });
    }

    // Products — frontend expects a plain JSON array
    if (req.method === 'GET' && pathname === '/api/products') {
      return send(req, res, 200, await store.getProducts());
    }

    const productMatch = pathname.match(/^\/api\/products\/(\d+)$/);
    if (req.method === 'GET' && productMatch) {
      const products = await store.getProducts();
      const product = products.find((p) => p.id === Number(productMatch[1]));
      if (!product) return send(req, res, 404, { success: false, message: 'Product not found' });
      return send(req, res, 200, product);
    }

    // Place order. Accepts the live frontend shape
    // { customerName, phone, email, address, notes, items: [{ id, qty }] }
    // and the nested shape { customer: {...}, items: [{ productId, quantity }] }.
    if (req.method === 'POST' && pathname === '/api/orders') {
      const body = await readJson(req);
      const customer = body.customer || {
        name: body.customerName,
        phone: body.phone,
        email: body.email,
        address: body.address,
      };
      const name = String(customer.name || '').trim();
      const phone = String(customer.phone || '').trim();
      const address = String(customer.address || '').trim();
      const email = String(customer.email || '').trim();
      const note = String(body.note || body.notes || '').trim();
      const items = Array.isArray(body.items) ? body.items : [];

      if (!name || !phone || !address || items.length === 0) {
        return send(req, res, 400, { success: false, message: 'Name, phone, address and at least one item are required' });
      }
      if (phone.replace(/\D/g, '').length < 10) {
        return send(req, res, 400, { success: false, message: 'Please enter a valid phone number' });
      }

      const products = await store.getProducts();
      const orderItems = [];
      let total = 0;

      // Price/total recalculated from real product data, never the browser.
      for (const item of items) {
        const productId = item.productId ?? item.id;
        const product = products.find((p) => p.id === Number(productId));
        const quantity = Number(item.quantity ?? item.qty);
        if (!product) return send(req, res, 400, { success: false, message: `Product ${productId} not found` });
        if (!Number.isInteger(quantity) || quantity <= 0) {
          return send(req, res, 400, { success: false, message: `Invalid quantity for ${product.name}` });
        }
        if (quantity > product.stock) {
          return send(req, res, 409, { success: false, message: `Only ${product.stock} left for ${product.name}` });
        }
        orderItems.push({
          productId: product.id, name: product.name, price: product.price,
          unit: product.unit, quantity, lineTotal: product.price * quantity,
        });
        total += product.price * quantity;
      }

      // Reserve stock atomically; roll back if any item runs out.
      const reserved = [];
      for (const item of orderItems) {
        const newStock = await store.adjustStock(item.productId, -item.quantity);
        if (newStock === null) {
          for (const done of reserved) await store.adjustStock(done.productId, done.quantity);
          return send(req, res, 409, { success: false, message: `Sorry, ${item.name} just went out of stock` });
        }
        reserved.push(item);
      }

      const order = {
        orderId: `TFC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        customer: { name, phone, email, address },
        items: orderItems,
        total,
        note,
        status: 'pending_confirmation',
        payment: 'pay_on_delivery',
        createdAt: new Date().toISOString(),
      };

      try {
        await store.insertOrder(order);
      } catch (error) {
        for (const done of reserved) await store.adjustStock(done.productId, done.quantity);
        throw error;
      }

      await sendOrderAlerts(order);

      return send(req, res, 201, {
        success: true,
        message: 'Order placed. We will call you to confirm delivery.',
        orderId: order.orderId,
        total: order.total,
        payment: order.payment,
      });
    }

    // ---- Admin (set ADMIN_KEY env var, send it as x-admin-key header) ----
    if (pathname.startsWith('/api/admin/')) {
      if (!ADMIN_KEY) return send(req, res, 503, { success: false, message: 'Admin is disabled. Set ADMIN_KEY first.' });
      if (req.headers['x-admin-key'] !== ADMIN_KEY) {
        return send(req, res, 401, { success: false, message: 'Wrong admin key' });
      }

      if (req.method === 'GET' && pathname === '/api/admin/orders') {
        return send(req, res, 200, { success: true, orders: await store.listOrders() });
      }

      const orderMatch = pathname.match(/^\/api\/admin\/orders\/([\w-]+)$/);
      if (req.method === 'PATCH' && orderMatch) {
        const { status } = await readJson(req);
        const allowed = ['pending_confirmation', 'confirmed', 'delivered', 'cancelled'];
        if (!allowed.includes(status)) {
          return send(req, res, 400, { success: false, message: `Status must be one of: ${allowed.join(', ')}` });
        }
        const order = await store.updateOrderStatus(orderMatch[1], status);
        if (!order) return send(req, res, 404, { success: false, message: 'Order not found' });
        return send(req, res, 200, { success: true, order });
      }

      if (req.method === 'POST' && pathname === '/api/admin/products') {
        const body = await readJson(req);
        if (!body.name || !(Number(body.price) >= 0)) {
          return send(req, res, 400, { success: false, message: 'Product name and price are required' });
        }
        const product = await store.insertProduct({
          name: String(body.name).trim(),
          price: Number(body.price),
          unit: String(body.unit || 'piece'),
          stock: Number(body.stock || 0),
          description: String(body.description || ''),
          emoji: String(body.emoji || '🥥'),
        });
        return send(req, res, 201, { success: true, product });
      }

      const adminProductMatch = pathname.match(/^\/api\/admin\/products\/(\d+)$/);
      if (req.method === 'PUT' && adminProductMatch) {
        const body = await readJson(req);
        const changes = {};
        for (const field of ['name', 'unit', 'description', 'emoji']) {
          if (body[field] !== undefined) changes[field] = String(body[field]);
        }
        if (body.price !== undefined) changes.price = Number(body.price);
        if (body.stock !== undefined) changes.stock = Number(body.stock);
        const product = await store.updateProduct(Number(adminProductMatch[1]), changes);
        if (!product) return send(req, res, 404, { success: false, message: 'Product not found' });
        return send(req, res, 200, { success: true, product });
      }

      if (req.method === 'DELETE' && adminProductMatch) {
        await store.deleteProduct(Number(adminProductMatch[1]));
        return send(req, res, 200, { success: true, message: 'Product deleted' });
      }
    }

    return send(req, res, 404, { success: false, message: 'Route not found' });
  } catch (error) {
    return send(req, res, 500, { success: false, message: error.message || 'Server error' });
  }
});

server.listen(PORT, () => {
  console.log(`Coconut backend running at http://localhost:${PORT}`);
  console.log(`Database: ${USE_SUPABASE ? 'Supabase' : 'local file (testing only — set SUPABASE_URL and SUPABASE_SECRET_KEY for live)'}`);
  console.log(`Products: http://localhost:${PORT}/api/products`);
});
