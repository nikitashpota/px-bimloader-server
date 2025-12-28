const mysql = require('mysql2/promise');
const config = require('../config');

// Создаём пул соединений
const pool = mysql.createPool(config.db);

// Проверка подключения
async function testConnection() {
  try {
    const connection = await pool.getConnection();
    console.log('✅ MySQL connected successfully');
    connection.release();
    return true;
  } catch (error) {
    console.error('❌ MySQL connection error:', error.message);
    return false;
  }
}

// Инициализация базы данных (создание таблиц если не существуют)
async function initDatabase() {
  const fs = require('fs');
  const path = require('path');
  
  try {
    const schemaPath = path.join(__dirname, 'schema.sql');
    const schema = fs.readFileSync(schemaPath, 'utf8');
    
    // Разбиваем на отдельные запросы
    const statements = schema
      .split(';')
      .map(s => s.trim())
      .filter(s => s.length > 0 && !s.startsWith('--'));
    
    const connection = await pool.getConnection();
    
    for (const statement of statements) {
      try {
        await connection.query(statement);
      } catch (err) {
        // Игнорируем ошибки "уже существует"
        if (!err.message.includes('already exists')) {
          console.warn('SQL Warning:', err.message.substring(0, 100));
        }
      }
    }
    
    connection.release();
    console.log('✅ Database schema initialized');
    return true;
  } catch (error) {
    console.error('❌ Database initialization error:', error.message);
    return false;
  }
}

module.exports = {
  pool,
  testConnection,
  initDatabase
};
