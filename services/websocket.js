const WebSocket = require('ws');
const { pool } = require('../db/connection');

class WebSocketService {
  constructor() {
    this.wss = null;
    this.clients = new Map(); // clientId -> WebSocket
  }

  // Инициализация WebSocket сервера
  init(server) {
    this.wss = new WebSocket.Server({ server, path: '/ws' });

    this.wss.on('connection', (ws, req) => {
      console.log('🔌 New WebSocket connection');

      ws.isAlive = true;
      ws.clientId = null;

      ws.on('pong', () => {
        ws.isAlive = true;
      });

      ws.on('message', async (data) => {
        try {
          const message = JSON.parse(data.toString());
          await this.handleMessage(ws, message);
        } catch (error) {
          console.error('WebSocket message error:', error.message);
        }
      });

      ws.on('close', () => {
        this.handleDisconnect(ws);
      });

      ws.on('error', (error) => {
        console.error('WebSocket error:', error.message);
      });
    });

    // Ping/pong для проверки соединения
    this.pingInterval = setInterval(() => {
      this.wss.clients.forEach((ws) => {
        if (!ws.isAlive) {
          this.handleDisconnect(ws);
          return ws.terminate();
        }
        ws.isAlive = false;
        ws.ping();
      });
    }, 30000);

    console.log('✅ WebSocket server initialized');
  }

  // Обработка входящих сообщений
  async handleMessage(ws, message) {
    switch (message.type) {
      case 'register':
        // Клиент регистрирует свой clientId
        if (message.clientId) {
          ws.clientId = message.clientId;
          this.clients.set(message.clientId, ws);
          
          // Обновляем статус онлайн в БД
          await this.updateUserOnlineStatus(message.clientId, true);
          
          console.log(`📱 Client registered: ${message.clientId}`);
          
          // Отправляем подтверждение
          ws.send(JSON.stringify({ type: 'registered', success: true }));
        }
        break;

      case 'ping':
        ws.send(JSON.stringify({ type: 'pong' }));
        break;

      default:
        console.log('Unknown message type:', message.type);
    }
  }

  // Обработка отключения
  async handleDisconnect(ws) {
    if (ws.clientId) {
      this.clients.delete(ws.clientId);
      await this.updateUserOnlineStatus(ws.clientId, false);
      console.log(`📴 Client disconnected: ${ws.clientId}`);
    }
  }

  // Обновление статуса онлайн в БД
  async updateUserOnlineStatus(clientId, isOnline) {
    try {
      await pool.execute(
        'UPDATE users SET is_online = ?, last_seen = NOW() WHERE client_id = ?',
        [isOnline ? 1 : 0, clientId]
      );
    } catch (error) {
      console.error('Error updating user online status:', error.message);
    }
  }

  // Отправка сообщения конкретному клиенту
  sendToClient(clientId, message) {
    const ws = this.clients.get(clientId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
      return true;
    }
    return false;
  }

  // Отправка сообщения всем клиентам
  broadcast(message) {
    const data = JSON.stringify(message);
    let count = 0;
    
    this.wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(data);
        count++;
      }
    });
    
    console.log(`📢 Broadcast to ${count} clients:`, message.type);
    return count;
  }

  // Отправка сообщения клиентам определённой группы
  async broadcastToGroup(groupName, message) {
    try {
      const [users] = await pool.execute(
        'SELECT client_id FROM users WHERE group_name = ?',
        [groupName]
      );
      
      let count = 0;
      for (const user of users) {
        if (this.sendToClient(user.client_id, message)) {
          count++;
        }
      }
      
      console.log(`📢 Broadcast to group "${groupName}": ${count} clients`);
      return count;
    } catch (error) {
      console.error('Error broadcasting to group:', error.message);
      return 0;
    }
  }

  // Уведомление о новом релизе
  notifyNewRelease(releaseInfo) {
    this.broadcast({
      type: 'check-updates',
      release: {
        pluginName: releaseInfo.pluginName,
        version: releaseInfo.version
      }
    });
  }

  // Уведомление о новой новости
  notifyNewNews(newsInfo) {
    this.broadcast({
      type: 'new-news',
      news: {
        id: newsInfo.id,
        title: newsInfo.title,
        priority: newsInfo.priority
      }
    });
  }

  // Получение статистики подключений
  getStats() {
    return {
      totalConnections: this.wss ? this.wss.clients.size : 0,
      registeredClients: this.clients.size
    };
  }

  // Закрытие сервера
  close() {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
    }
    if (this.wss) {
      this.wss.close();
    }
  }
}

// Singleton
const wsService = new WebSocketService();

module.exports = wsService;
