const jwt = require('jsonwebtoken');
const config = require('../config');

// Middleware для проверки JWT токена админа
function adminAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Требуется авторизация' });
  }
  
  const token = authHeader.substring(7);
  
  try {
    const decoded = jwt.verify(token, config.jwt.secret);
    
    if (decoded.role !== 'admin') {
      return res.status(403).json({ error: 'Недостаточно прав' });
    }
    
    req.admin = decoded;
    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Токен истёк' });
    }
    return res.status(401).json({ error: 'Неверный токен' });
  }
}

// Генерация JWT токена для админа
function generateAdminToken() {
  return jwt.sign(
    { role: 'admin', login: config.admin.login },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn }
  );
}

module.exports = {
  adminAuth,
  generateAdminToken
};
