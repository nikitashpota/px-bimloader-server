const express = require('express');
const cors = require('cors');
const path = require('path');
const http = require('http');
const fs = require('fs');

const config = require('./config');
const { testConnection, initDatabase } = require('./db/connection');
const wsService = require('./services/websocket');
const apiRoutes = require('./routes/api');
const adminRoutes = require('./routes/admin');

const app = express();
const server = http.createServer(app);

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Создаём директорию для загрузок
if (!fs.existsSync(config.server.uploadsDir)) {
  fs.mkdirSync(config.server.uploadsDir, { recursive: true });
}

// API роуты
app.use('/api', apiRoutes);
app.use('/api/admin', adminRoutes);

// Статические файлы React админки
const adminBuildPath = path.join(__dirname, 'public');
if (fs.existsSync(adminBuildPath)) {
  app.use(express.static(adminBuildPath));
  
  // SPA fallback
  app.get('*', (req, res) => {
    res.sendFile(path.join(adminBuildPath, 'index.html'));
  });
}

// Обработка ошибок
app.use((err, req, res, next) => {
  console.error('Server error:', err);
  res.status(500).json({ error: 'Внутренняя ошибка сервера' });
});

// Запуск сервера
async function start() {
  console.log('🚀 Starting Revit Plugin Updater Server...\n');

  // Проверяем подключение к БД
  const dbConnected = await testConnection();
  if (!dbConnected) {
    console.error('❌ Cannot start without database connection');
    process.exit(1);
  }

  // Инициализируем схему БД
  await initDatabase();

  // Инициализируем WebSocket
  wsService.init(server);

  // Запускаем HTTP сервер
  server.listen(config.server.port, () => {
    console.log(`\n✅ Server running on http://localhost:${config.server.port}`);
    console.log(`📁 Uploads directory: ${path.resolve(config.server.uploadsDir)}`);
    console.log(`🔌 WebSocket: ws://localhost:${config.server.port}/ws`);
    console.log(`\n📋 API Endpoints:`);
    console.log(`   POST /api/register        - Регистрация клиента`);
    console.log(`   POST /api/check-updates   - Проверка обновлений`);
    console.log(`   GET  /api/download/:id    - Скачивание файла`);
    console.log(`   GET  /api/news            - Новости`);
    console.log(`   POST /api/heartbeat       - Heartbeat`);
    console.log(`\n🔐 Admin Panel: http://localhost:${config.server.port}`);
  });
}

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('\n🛑 Shutting down...');
  wsService.close();
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  console.log('\n🛑 Shutting down...');
  wsService.close();
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});

start().catch(console.error);
