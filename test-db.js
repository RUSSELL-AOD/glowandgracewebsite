const db = require('./backend/database');

async function testConnection() {
    try {
        const [rows] = await db.query('SELECT * FROM products');

        console.log('Database connected successfully!');
        console.table(rows);

    } catch (error) {
        console.error('Connection failed:', error.message);

    } finally {
        await db.end();
    }
}

testConnection();