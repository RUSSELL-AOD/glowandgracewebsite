const express = require('express');
const db = require('./database');
const path = require('path');
const bcrypt = require('bcryptjs');

const app = express();
const PORT = process.env.PORT || 3000;

// 1. CORS & JSON Middleware
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-user-role');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});
app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

// 2. Auto-configure status & role columns and seed default Admin user
(async () => {
  const alterQueries = [
    "ALTER TABLE orders ADD COLUMN user_id INT NULL",
    "ALTER TABLE orders ADD COLUMN customer_name VARCHAR(120) DEFAULT 'Guest Customer'",
    "ALTER TABLE orders ADD COLUMN email VARCHAR(150) DEFAULT 'guest@glowandgrace.com'",
    "ALTER TABLE orders ADD COLUMN delivery_address TEXT",
    "ALTER TABLE orders ADD COLUMN status VARCHAR(32) DEFAULT 'Processing'",
    "ALTER TABLE users ADD COLUMN role VARCHAR(20) DEFAULT 'customer'"
  ];

  for (const sql of alterQueries) {
    try {
      await db.query(sql);
    } catch (err) {
      // Column already exists
    }
  }

  try {
    const [admins] = await db.query("SELECT user_id FROM users WHERE email = 'admin@glowandgrace.com'");
    if (admins.length === 0) {
      const hashed = await bcrypt.hash('Admin123!', 10);
      await db.query(
        "INSERT INTO users (username, email, password, role) VALUES ('Store Admin', 'admin@glowandgrace.com', ?, 'admin')",
        [hashed]
      );
      console.log('Seeded Admin account -> admin@glowandgrace.com / Admin123!');
    }
  } catch (err) {
    console.error('Admin seed warning:', err.message);
  }
})();

// Middleware to protect Admin-only routes
function requireAdmin(req, res, next) {
  if (req.headers['x-user-role'] !== 'admin') {
    return res.status(403).json({ error: 'Access denied: Administrator privileges required.' });
  }
  next();
}

// ==================== PRODUCTS & INVENTORY ROUTES ====================

// GET /api/products — Public catalogue
app.get('/api/products', async (req, res) => {
  try {
    const [products] = await db.query(
      `SELECT product_id, product_name, sku, description,
              price, image, stock, unlimited_stock
       FROM products
       ORDER BY product_id ASC`
    );
    res.json(products);
  } catch (error) {
    console.error('Product retrieval error:', error.message);
    res.status(500).json({ error: 'Unable to retrieve products' });
  }
});

// POST /api/products — Admin only: Add a new product
app.post('/api/products', requireAdmin, async (req, res) => {
  const { product_name, description, price, image, stock } = req.body;
  if (!product_name || price === undefined) {
    return res.status(400).json({ error: 'Product name and price are required.' });
  }

  const sku = 'GG-' + Date.now().toString().slice(-5);
  const numericStock = Number(stock) >= 0 ? Number(stock) : 0;
  const imgPath = (image || 'images/body-lotion.jpg').replace(/^\/+/, '');

  try {
    const [result] = await db.query(
      `INSERT INTO products (product_name, sku, description, price, image, stock, unlimited_stock)
       VALUES (?, ?, ?, ?, ?, ?, 0)`,
      [product_name, sku, description || '', Number(price).toFixed(2), imgPath, numericStock]
    );
    res.status(201).json({
      message: 'Product added successfully.',
      product: {
        product_id: result.insertId,
        product_name,
        sku,
        description: description || '',
        price: Number(price),
        image: imgPath,
        stock: numericStock,
        unlimited_stock: 0
      }
    });
  } catch (err) {
    console.error('Add product error:', err);
    res.status(500).json({ error: 'Failed to add product to database.' });
  }
});

// PUT /api/products/:id — Admin only: Edit product details and stock quantity
app.put('/api/products/:id', requireAdmin, async (req, res) => {
  const productId = Number(req.params.id);
  const { product_name, description, price, image, stock } = req.body;

  try {
    const imgPath = image ? image.replace(/^\/+/, '') : 'images/body-lotion.jpg';
    const numericStock = Number(stock);

    await db.query(
      `UPDATE products
       SET product_name = ?, description = ?, price = ?, image = ?, stock = ?,
           unlimited_stock = CASE WHEN ? < 0 THEN 1 ELSE 0 END
       WHERE product_id = ?`,
      [product_name, description || '', Number(price).toFixed(2), imgPath, numericStock, numericStock, productId]
    );

    res.json({ message: 'Product updated successfully.' });
  } catch (err) {
    console.error('Update product error:', err);
    res.status(500).json({ error: 'Failed to update product.' });
  }
});

// DELETE /api/products/:id — Admin only: Delete a product
app.delete('/api/products/:id', requireAdmin, async (req, res) => {
  const productId = Number(req.params.id);
  try {
    await db.query('DELETE FROM products WHERE product_id = ?', [productId]);
    res.json({ message: 'Product deleted successfully.' });
  } catch (err) {
    console.error('Delete product error:', err);
    res.status(400).json({ error: 'Cannot delete product referenced by existing orders.' });
  }
});

// ==================== CUSTOMER & ADMIN AUTH ROUTES ====================

// POST /api/users/register — Creates standard 'customer' accounts
app.post('/api/users/register', async (req, res) => {
  const { full_name, username, email, password } = req.body;
  const finalUsername = username || full_name;

  if (!finalUsername || !email || !password) {
    return res.status(400).json({ error: 'Name, email, and password are required.' });
  }

  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    const [result] = await db.query(
      "INSERT INTO users (username, email, password, role) VALUES (?, ?, ?, 'customer')",
      [finalUsername, email, hashedPassword]
    );
    res.status(201).json({
      message: 'Account created successfully.',
      user: {
        user_id: result.insertId,
        username: finalUsername,
        full_name: finalUsername,
        email,
        role: 'customer'
      }
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'An account with this email or username already exists.' });
    }
    console.error('Registration error:', err);
    res.status(500).json({ error: 'Registration failed.' });
  }
});

// POST /api/users/login — Authenticates both Customers and Admins
app.post('/api/users/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required.' });
  }

  try {
    const [rows] = await db.query('SELECT * FROM users WHERE email = ?', [email]);
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Incorrect email or password.' });
    }

    const user = rows[0];
    const valid = await bcrypt.compare(password, user.password);
    if (!valid) {
      return res.status(401).json({ error: 'Incorrect email or password.' });
    }

    const role = user.role || (user.email.toLowerCase() === 'admin@glowandgrace.com' ? 'admin' : 'customer');

    res.json({
      message: 'Login successful.',
      user: {
        user_id: user.user_id,
        username: user.username,
        full_name: user.username,
        email: user.email,
        role
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed.' });
  }
});

// ==================== ORDERS & TRACKING ROUTES ====================

// POST /api/orders — Customer checkout & stock deduction
app.post('/api/orders', async (req, res) => {
  const { user_id, customer_name, customer_email, email, shipping_address, delivery_address, total_amount: clientTotal, items } = req.body;

  const finalEmail = email || customer_email || 'guest@glowandgrace.com';
  const finalAddress = delivery_address || shipping_address || 'Standard Delivery';
  const finalName = customer_name || 'Guest Customer';

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'At least one cart item is required.' });
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    let calculatedSubtotal = 0;
    const verifiedItems = [];

    for (const item of items) {
      const [prodRows] = await connection.query(
        'SELECT product_id, product_name, price, stock, unlimited_stock FROM products WHERE product_id = ? FOR UPDATE',
        [item.product_id]
      );
      if (prodRows.length === 0) throw new Error(`Product ID ${item.product_id} not found.`);

      const product = prodRows[0];
      const isUnlimited = product.unlimited_stock === 1 || product.unlimited_stock === true || product.stock < 0;

      if (!isUnlimited && product.stock < item.quantity) {
        throw new Error(`Insufficient stock for ${product.product_name}.`);
      }

      calculatedSubtotal += Number(product.price) * item.quantity;
      verifiedItems.push({
        product_id: product.product_id,
        quantity: item.quantity,
        unit_price: product.price
      });

      if (!isUnlimited) {
        await connection.query(
          'UPDATE products SET stock = stock - ? WHERE product_id = ?',
          [item.quantity, product.product_id]
        );
      }
    }

    const finalTotal = clientTotal !== undefined ? Number(clientTotal) : calculatedSubtotal;

    let validUserId = null;
    if (user_id) {
      const [userRows] = await connection.query('SELECT user_id FROM users WHERE user_id = ?', [user_id]);
      if (userRows.length > 0) validUserId = userRows[0].user_id;
    }

    const [orderResult] = await connection.query(
      "INSERT INTO orders (user_id, customer_name, email, delivery_address, total_amount, status) VALUES (?, ?, ?, ?, ?, 'Processing')",
      [validUserId, finalName, finalEmail, finalAddress, finalTotal.toFixed(2)]
    );

    const orderId = orderResult.insertId;

    for (const vItem of verifiedItems) {
      await connection.query(
        'INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, ?)',
        [orderId, vItem.product_id, vItem.quantity, vItem.unit_price]
      );
    }

    await connection.commit();
    console.log(`Order #${orderId} placed by ${finalEmail} ($${finalTotal.toFixed(2)})`);
    res.status(201).json({
      message: 'Order placed successfully!',
      order_id: orderId,
      status: 'Processing',
      total_amount: finalTotal.toFixed(2)
    });
  } catch (err) {
    await connection.rollback();
    console.error('Checkout error:', err.message);
    res.status(400).json({ error: err.message || 'Checkout transaction failed.' });
  } finally {
    connection.release();
  }
});

// GET /api/orders — Retrieve all orders for Admin, or only the logged-in user's orders
app.get('/api/orders', async (req, res) => {
  const isAdmin = req.headers['x-user-role'] === 'admin';
  const userId = req.query.user_id ? Number(req.query.user_id) : null;
  const email = req.query.email ? String(req.query.email).trim().toLowerCase() : '';

  try {
    let orders = [];

    if (isAdmin) {
      [orders] = await db.query(
        'SELECT order_id, user_id, customer_name, email, delivery_address, total_amount, order_date, status FROM orders ORDER BY order_id DESC'
      );
    } else if (userId && email) {
      [orders] = await db.query(
        'SELECT order_id, user_id, customer_name, email, delivery_address, total_amount, order_date, status FROM orders WHERE user_id = ? OR LOWER(email) = ? ORDER BY order_id DESC',
        [userId, email]
      );
    } else if (email) {
      [orders] = await db.query(
        'SELECT order_id, user_id, customer_name, email, delivery_address, total_amount, order_date, status FROM orders WHERE LOWER(email) = ? ORDER BY order_id DESC',
        [email]
      );
    } else if (userId) {
      [orders] = await db.query(
        'SELECT order_id, user_id, customer_name, email, delivery_address, total_amount, order_date, status FROM orders WHERE user_id = ? ORDER BY order_id DESC',
        [userId]
      );
    } else {
      return res.json([]);
    }

    const itemsByOrder = {};
    try {
      const [items] = await db.query(`
        SELECT oi.order_id, oi.quantity, oi.unit_price, p.product_name
        FROM order_items oi
        LEFT JOIN products p ON oi.product_id = p.product_id
      `);
      for (const item of items) {
        if (!itemsByOrder[item.order_id]) itemsByOrder[item.order_id] = [];
        itemsByOrder[item.order_id].push(item);
      }
    } catch (itemErr) {
      console.warn('Order items lookup warning:', itemErr.message);
    }

    const detailedOrders = orders.map(order => ({
      ...order,
      status: order.status || 'Processing',
      items: itemsByOrder[order.order_id] || []
    }));

    console.log(`GET /api/orders -> role=${isAdmin ? 'admin' : 'customer'} userId=${userId} email=${email} -> ${detailedOrders.length} order(s)`);
    res.json(detailedOrders);
  } catch (err) {
    console.error('Error fetching orders:', err.message);
    res.status(500).json({ error: 'Failed to load order history.' });
  }
});

// PATCH /api/orders/:id/status — Admin only: Simulate Processing -> Dispatched -> Delivered
app.patch('/api/orders/:id/status', requireAdmin, async (req, res) => {
  const orderId = Number(req.params.id);
  const { status } = req.body;
  const allowed = ['Processing', 'Dispatched', 'Delivered'];
  if (!allowed.includes(status)) {
    return res.status(400).json({ error: 'Invalid order status.' });
  }

  try {
    await db.query('UPDATE orders SET status = ? WHERE order_id = ?', [status, orderId]);
    res.json({ message: `Order #${orderId} updated to ${status}.`, status });
  } catch (err) {
    console.error('Status update error:', err.message);
    res.status(500).json({ error: 'Failed to update order status.' });
  }
});

app.listen(PORT, () => {
  console.log(`glow_and_beauty server running at http://localhost:${PORT}`);
});
