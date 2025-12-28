require('dotenv').config();

module.exports = {
  db: {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'revit_updater',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
  },
  admin: {
    login: process.env.ADMIN_LOGIN || 'admin',
    password: process.env.ADMIN_PASSWORD || 'admin'
  },
  jwt: {
    secret: process.env.JWT_SECRET || 'default_secret_change_me',
    expiresIn: '24h'
  },
  server: {
    port: parseInt(process.env.PORT) || 3000,
    uploadsDir: process.env.UPLOADS_DIR || './uploads'
  }
};
