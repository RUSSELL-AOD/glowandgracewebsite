const express = require('express');
const db = require('./database');
const path = require('path');
const bcrypt = require('bcryptjs');

const app = express();
const PORT = process.env.PORT || 3000;

// 1. Middleware (MUST come before all routes)
app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

// 2. GET /api/products — Retrieve all products from MySQL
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
    res.status(500).json({ message: 'Unable to retrieve products' });
  }
});

// 3. POST /api/users/register — Matches users(user_id, username, email, password)
app.post('/api/users/register', async (req, res) => {
  const { full_name, username, email, password } = req.body;
  const finalUsername = username || full_name;

  if (!finalUsername || !email || !password) {
    return res.status(400).json({ error: 'Name, email, and password are required.' });
  }

  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    const [result] = await db.query(
      'INSERT INTO users (username, email, password) VALUES (?, ?, ?)',
      [finalUsername, email, hashedPassword]
    );
    res.status(201).json({
      message: 'Account created successfully.',
      user: {
        user_id: result.insertId,
        username: finalUsername,
        full_name: finalUsername,
        email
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

// 4. POST /api/users/login — Matches users(user_id, username, email, password)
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

    res.json({
      message: 'Login successful.',
      user: {
        user_id: user.user_id,
        username: user.username,
        full_name: user.username,
        email: user.email
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed.' });
  }
});

// 5. POST /api/orders — Save order & deduct stock (supports unlimited stock & guest checkout)
app.post('/api/orders', async (req, res) => {
  const { user_id, customer_name, customer_email, email, shipping_address, delivery_address, items } = req.body;

  const finalEmail = email || customer_email || 'guest@glowandbeauty.com';
  const finalAddress = delivery_address || shipping_address || 'Standard Delivery';
  const finalName = customer_name || 'Guest Customer';

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'At least one cart item is required.' });
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    let total_amount = 0;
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

      total_amount += Number(product.price) * item.quantity;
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

    let validUserId = null;
    if (user_id) {
      const [userRows] = await connection.query('SELECT user_id FROM users WHERE user_id = ?', [user_id]);
      if (userRows.length > 0) validUserId = userRows[0].user_id;
    }

    const [orderResult] = await connection.query(
      'INSERT INTO orders (user_id, customer_name, email, delivery_address, total_amount) VALUES (?, ?, ?, ?, ?)',
      [validUserId, finalName, finalEmail, finalAddress, total_amount.toFixed(2)]
    );

    const orderId = orderResult.insertId;

    for (const vItem of verifiedItems) {
      await connection.query(
        'INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, ?)',
        [orderId, vItem.product_id, vItem.quantity, vItem.unit_price]
      );
    }

    await connection.commit();
    res.status(201).json({
      message: 'Order placed successfully!',
      order_id: orderId,
      total_amount: total_amount.toFixed(2)
    });
  } catch (err) {
    await connection.rollback();
    console.error('Checkout error:', err);
    res.status(400).json({ error: err.message || 'Checkout transaction failed.' });
  } finally {
    connection.release();
  }
});

// 6. GET /api/orders — Retrieve order history with line items
app.get('/api/orders', async (req, res) => {
  try {
    const [orders] = await db.query('SELECT * FROM orders ORDER BY order_id DESC');
    const [items] = await db.query(`
      SELECT oi.order_id, oi.quantity, oi.unit_price, p.product_name
      FROM order_items oi
      JOIN products p ON oi.product_id = p.product_id
    `);

    const itemsByOrder = {};
    for (const item of items) {
      if (!itemsByOrder[item.order_id]) itemsByOrder[item.order_id] = [];
      itemsByOrder[item.order_id].push(item);
    }

    const detailedOrders = orders.map(order => ({
      ...order,
      items: itemsByOrder[order.order_id] || []
    }));

    res.json(detailedOrders);
  } catch (err) {
    console.error('Error fetching orders:', err);
    res.status(500).json({ error: 'Failed to load order history.' });
  }
});

// 7. Start server
app.listen(PORT, () => {
  console.log(`glow_and_beauty server running at http://localhost:${PORT}`);
});