const express = require('express');
const router = express.Router();
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const AdmZip = require('adm-zip');
const { pool } = require('../db/connection');
const { adminAuth, generateAdminToken } = require('../middleware/auth');
const config = require('../config');
const wsService = require('../services/websocket');

// Настройка multer для загрузки файлов
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadDir = config.server.uploadsDir;
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueName = `${Date.now()}-${uuidv4()}${path.extname(file.originalname)}`;
    cb(null, uniqueName);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  fileFilter: (req, file, cb) => {
    const allowedExtensions = ['.dll', '.xml', '.addin', '.json', '.zip', '.txt', '.config'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowedExtensions.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error(`Недопустимый тип файла: ${ext}`));
    }
  }
});

// ============== АВТОРИЗАЦИЯ ==============

// POST /api/admin/login
router.post('/login', async (req, res) => {
  try {
    const { login, password } = req.body;

    if (login !== config.admin.login || password !== config.admin.password) {
      return res.status(401).json({ error: 'Неверный логин или пароль' });
    }

    const token = generateAdminToken();

    res.json({
      success: true,
      token,
      expiresIn: config.jwt.expiresIn
    });

  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Ошибка авторизации' });
  }
});

// GET /api/admin/me - Проверка токена
router.get('/me', adminAuth, (req, res) => {
  res.json({ 
    success: true,
    admin: { login: req.admin.login }
  });
});

// ============== ДАШБОРД ==============

// GET /api/admin/dashboard
router.get('/dashboard', adminAuth, async (req, res) => {
  try {
    // Статистика
    const [[{ usersCount }]] = await pool.execute('SELECT COUNT(*) as usersCount FROM users');
    const [[{ onlineCount }]] = await pool.execute('SELECT COUNT(*) as onlineCount FROM users WHERE is_online = 1');
    const [[{ pluginsCount }]] = await pool.execute('SELECT COUNT(DISTINCT plugin_name) as pluginsCount FROM releases');
    const [[{ releasesCount }]] = await pool.execute('SELECT COUNT(*) as releasesCount FROM releases WHERE is_published = 1');
    const [[{ filesCount }]] = await pool.execute('SELECT COUNT(*) as filesCount FROM files');

    // Последние события
    const [events] = await pool.execute(
      `SELECT el.event_type, el.details, el.created_at,
              u.first_name, u.last_name
       FROM event_log el
       LEFT JOIN users u ON el.user_id = u.id
       ORDER BY el.created_at DESC
       LIMIT 10`
    );

    // WebSocket статистика
    const wsStats = wsService.getStats();

    res.json({
      stats: {
        users: usersCount,
        online: onlineCount,
        plugins: pluginsCount,
        releases: releasesCount,
        files: filesCount,
        wsConnections: wsStats.totalConnections
      },
      recentEvents: events.map(e => ({
        type: e.event_type,
        details: e.details ? (typeof e.details === 'string' ? JSON.parse(e.details) : e.details) : null,
        userName: e.first_name ? `${e.first_name} ${e.last_name}` : null,
        createdAt: e.created_at
      }))
    });

  } catch (error) {
    console.error('Dashboard error:', error);
    res.status(500).json({ error: 'Ошибка получения данных' });
  }
});

// ============== ФАЙЛЫ ==============

// GET /api/admin/files
router.get('/files', adminAuth, async (req, res) => {
  try {
    const [files] = await pool.execute(
      `SELECT id, name, original_name, size, hash, uploaded_at
       FROM files
       ORDER BY uploaded_at DESC`
    );

    res.json({ files });

  } catch (error) {
    console.error('Get files error:', error);
    res.status(500).json({ error: 'Ошибка получения файлов' });
  }
});

// POST /api/admin/files - Загрузка файла
router.post('/files', adminAuth, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Файл не загружен' });
    }

    const filePath = path.join(config.server.uploadsDir, req.file.filename);
    const fileBuffer = fs.readFileSync(filePath);
    const hash = crypto.createHash('sha256').update(fileBuffer).digest('hex');

    const files = [];

    // Если ZIP - распаковываем
    if (path.extname(req.file.originalname).toLowerCase() === '.zip') {
      const zip = new AdmZip(filePath);
      const zipEntries = zip.getEntries();
      const extractDir = path.join(config.server.uploadsDir, `extracted-${uuidv4()}`);
      
      zip.extractAllTo(extractDir, true);

      for (const entry of zipEntries) {
        if (!entry.isDirectory) {
          const entryId = uuidv4();
          const entryPath = path.join(extractDir, entry.entryName);
          const entryBuffer = fs.readFileSync(entryPath);
          const entryHash = crypto.createHash('sha256').update(entryBuffer).digest('hex');
          const newFileName = `${Date.now()}-${entryId}${path.extname(entry.name)}`;
          const newFilePath = path.join(config.server.uploadsDir, newFileName);
          
          fs.renameSync(entryPath, newFilePath);

          await pool.execute(
            `INSERT INTO files (id, name, original_name, size, hash, storage_path)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [entryId, entry.name, entry.name, entry.header.size, entryHash, newFileName]
          );

          files.push({
            id: entryId,
            name: entry.name,
            originalName: entry.name,
            size: entry.header.size,
            hash: entryHash
          });
        }
      }

      // Удаляем временные файлы
      fs.unlinkSync(filePath);
      fs.rmSync(extractDir, { recursive: true, force: true });

    } else {
      // Обычный файл
      const id = uuidv4();

      await pool.execute(
        `INSERT INTO files (id, name, original_name, size, hash, storage_path)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, req.file.originalname, req.file.originalname, req.file.size, hash, req.file.filename]
      );

      files.push({
        id,
        name: req.file.originalname,
        originalName: req.file.originalname,
        size: req.file.size,
        hash
      });
    }

    res.json({ success: true, files });

  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({ error: 'Ошибка загрузки файла' });
  }
});

// DELETE /api/admin/files/:id
router.delete('/files/:id', adminAuth, async (req, res) => {
  try {
    const { id } = req.params;

    // Проверяем, используется ли файл в релизах
    const [usages] = await pool.execute(
      'SELECT COUNT(*) as count FROM release_files WHERE file_id = ?',
      [id]
    );

    if (usages[0].count > 0) {
      return res.status(400).json({ error: 'Файл используется в релизах и не может быть удалён' });
    }

    const [files] = await pool.execute('SELECT storage_path FROM files WHERE id = ?', [id]);

    if (files.length === 0) {
      return res.status(404).json({ error: 'Файл не найден' });
    }

    // Удаляем физический файл
    const filePath = path.join(config.server.uploadsDir, files[0].storage_path);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }

    // Удаляем из БД
    await pool.execute('DELETE FROM files WHERE id = ?', [id]);

    res.json({ success: true });

  } catch (error) {
    console.error('Delete file error:', error);
    res.status(500).json({ error: 'Ошибка удаления файла' });
  }
});

// ============== РЕЛИЗЫ ==============

// GET /api/admin/releases
router.get('/releases', adminAuth, async (req, res) => {
  try {
    const [releases] = await pool.execute(
      `SELECT r.id, r.plugin_name, r.version, r.changelog, r.is_current, 
              r.is_published, r.published_at, r.created_at
       FROM releases r
       ORDER BY r.plugin_name, r.published_at DESC`
    );

    // Группируем по плагинам
    const plugins = {};
    
    for (const release of releases) {
      if (!plugins[release.plugin_name]) {
        plugins[release.plugin_name] = [];
      }

      // Получаем группы
      const [groups] = await pool.execute(
        'SELECT group_name FROM release_groups WHERE release_id = ?',
        [release.id]
      );

      // Получаем файлы с версиями Revit
      const [files] = await pool.execute(
        `SELECT rf.id, rf.file_id, rf.target_path, f.name, f.size
         FROM release_files rf
         INNER JOIN files f ON rf.file_id = f.id
         WHERE rf.release_id = ?`,
        [release.id]
      );

      for (const file of files) {
        const [versions] = await pool.execute(
          'SELECT revit_version FROM release_file_revit_versions WHERE release_file_id = ?',
          [file.id]
        );
        file.revitVersions = versions.map(v => v.revit_version);
      }

      plugins[release.plugin_name].push({
        id: release.id,
        version: release.version,
        changelog: release.changelog,
        isCurrent: release.is_current === 1,
        isPublished: release.is_published === 1,
        publishedAt: release.published_at,
        groups: groups.map(g => g.group_name),
        files: files.map(f => ({
          id: f.id,
          fileId: f.file_id,
          name: f.name,
          targetPath: f.target_path,
          size: f.size,
          revitVersions: f.revitVersions
        }))
      });
    }

    res.json({ plugins });

  } catch (error) {
    console.error('Get releases error:', error);
    res.status(500).json({ error: 'Ошибка получения релизов' });
  }
});

// POST /api/admin/releases - Создание релиза
router.post('/releases', adminAuth, async (req, res) => {
  const connection = await pool.getConnection();
  
  try {
    await connection.beginTransaction();

    const { pluginName, version, changelog, files, groups, setAsCurrent = true } = req.body;

    if (!pluginName || !version || !files || files.length === 0) {
      return res.status(400).json({ error: 'pluginName, version и files обязательны' });
    }

    const releaseId = uuidv4();

    // Если нужно сделать текущим - сбрасываем флаг у других версий
    if (setAsCurrent) {
      await connection.execute(
        'UPDATE releases SET is_current = 0 WHERE plugin_name = ?',
        [pluginName]
      );
    }

    // Создаём релиз
    await connection.execute(
      `INSERT INTO releases (id, plugin_name, version, changelog, is_current, is_published, published_at)
       VALUES (?, ?, ?, ?, ?, 1, NOW())`,
      [releaseId, pluginName, version, changelog || null, setAsCurrent ? 1 : 0]
    );

    // Добавляем группы
    const releaseGroups = groups || ['project', 'beta'];
    for (const group of releaseGroups) {
      await connection.execute(
        'INSERT INTO release_groups (release_id, group_name) VALUES (?, ?)',
        [releaseId, group]
      );
    }

    // Добавляем файлы
    for (const file of files) {
      const releaseFileId = uuidv4();

      await connection.execute(
        'INSERT INTO release_files (id, release_id, file_id, target_path) VALUES (?, ?, ?, ?)',
        [releaseFileId, releaseId, file.fileId, file.targetPath]
      );

      // Добавляем версии Revit
      const revitVersions = file.revitVersions || ['2023', '2024', '2025'];
      for (const rv of revitVersions) {
        await connection.execute(
          'INSERT INTO release_file_revit_versions (release_file_id, revit_version) VALUES (?, ?)',
          [releaseFileId, rv]
        );
      }
    }

    await connection.commit();

    // Логируем событие
    await pool.execute(
      `INSERT INTO event_log (event_type, details) VALUES (?, ?)`,
      ['release_created', JSON.stringify({ pluginName, version })]
    );

    // Уведомляем клиентов через WebSocket
    wsService.notifyNewRelease({ pluginName, version });

    res.json({
      success: true,
      releaseId,
      message: 'Релиз создан'
    });

  } catch (error) {
    await connection.rollback();
    console.error('Create release error:', error);
    res.status(500).json({ error: 'Ошибка создания релиза' });
  } finally {
    connection.release();
  }
});

// PUT /api/admin/releases/:id
router.put('/releases/:id', adminAuth, async (req, res) => {
  const connection = await pool.getConnection();
  
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const { changelog, files, groups, isPublished } = req.body;

    // Обновляем основные данные
    if (changelog !== undefined || isPublished !== undefined) {
      const updates = [];
      const params = [];

      if (changelog !== undefined) {
        updates.push('changelog = ?');
        params.push(changelog);
      }
      if (isPublished !== undefined) {
        updates.push('is_published = ?');
        params.push(isPublished ? 1 : 0);
      }

      if (updates.length > 0) {
        params.push(id);
        await connection.execute(
          `UPDATE releases SET ${updates.join(', ')} WHERE id = ?`,
          params
        );
      }
    }

    // Обновляем группы
    if (groups) {
      await connection.execute('DELETE FROM release_groups WHERE release_id = ?', [id]);
      for (const group of groups) {
        await connection.execute(
          'INSERT INTO release_groups (release_id, group_name) VALUES (?, ?)',
          [id, group]
        );
      }
    }

    // Обновляем файлы (если переданы)
    if (files) {
      // Удаляем старые файлы
      await connection.execute('DELETE FROM release_files WHERE release_id = ?', [id]);

      // Добавляем новые
      for (const file of files) {
        const releaseFileId = uuidv4();

        await connection.execute(
          'INSERT INTO release_files (id, release_id, file_id, target_path) VALUES (?, ?, ?, ?)',
          [releaseFileId, id, file.fileId, file.targetPath]
        );

        const revitVersions = file.revitVersions || ['2023', '2024', '2025'];
        for (const rv of revitVersions) {
          await connection.execute(
            'INSERT INTO release_file_revit_versions (release_file_id, revit_version) VALUES (?, ?)',
            [releaseFileId, rv]
          );
        }
      }
    }

    await connection.commit();
    res.json({ success: true });

  } catch (error) {
    await connection.rollback();
    console.error('Update release error:', error);
    res.status(500).json({ error: 'Ошибка обновления релиза' });
  } finally {
    connection.release();
  }
});

// POST /api/admin/releases/:id/set-current - Сделать версию актуальной (откат)
router.post('/releases/:id/set-current', adminAuth, async (req, res) => {
  const connection = await pool.getConnection();
  
  try {
    await connection.beginTransaction();

    const { id } = req.params;

    // Получаем информацию о релизе
    const [releases] = await connection.execute(
      'SELECT plugin_name, version FROM releases WHERE id = ?',
      [id]
    );

    if (releases.length === 0) {
      return res.status(404).json({ error: 'Релиз не найден' });
    }

    const { plugin_name, version } = releases[0];

    // Сбрасываем флаг текущей версии
    await connection.execute(
      'UPDATE releases SET is_current = 0 WHERE plugin_name = ?',
      [plugin_name]
    );

    // Устанавливаем новую текущую версию
    await connection.execute(
      'UPDATE releases SET is_current = 1 WHERE id = ?',
      [id]
    );

    await connection.commit();

    // Логируем событие
    await pool.execute(
      `INSERT INTO event_log (event_type, details) VALUES (?, ?)`,
      ['release_rollback', JSON.stringify({ pluginName: plugin_name, version })]
    );

    // Уведомляем клиентов
    wsService.notifyNewRelease({ pluginName: plugin_name, version });

    res.json({ success: true, message: `Версия ${version} установлена как актуальная` });

  } catch (error) {
    await connection.rollback();
    console.error('Set current release error:', error);
    res.status(500).json({ error: 'Ошибка установки текущей версии' });
  } finally {
    connection.release();
  }
});

// DELETE /api/admin/releases/:id
router.delete('/releases/:id', adminAuth, async (req, res) => {
  try {
    const { id } = req.params;

    const [releases] = await pool.execute(
      'SELECT is_current FROM releases WHERE id = ?',
      [id]
    );

    if (releases.length === 0) {
      return res.status(404).json({ error: 'Релиз не найден' });
    }

    if (releases[0].is_current === 1) {
      return res.status(400).json({ error: 'Нельзя удалить текущую версию' });
    }

    await pool.execute('DELETE FROM releases WHERE id = ?', [id]);

    res.json({ success: true });

  } catch (error) {
    console.error('Delete release error:', error);
    res.status(500).json({ error: 'Ошибка удаления релиза' });
  }
});

// DELETE /api/admin/plugins/:name - Удаление плагина целиком (все версии)
router.delete('/plugins/:name', adminAuth, async (req, res) => {
  try {
    const pluginName = decodeURIComponent(req.params.name);

    // Удаляем все релизы плагина (каскадно удалятся release_files, release_groups и т.д.)
    const [result] = await pool.execute(
      'DELETE FROM releases WHERE plugin_name = ?',
      [pluginName]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Плагин не найден' });
    }

    // Логируем
    await pool.execute(
      'INSERT INTO event_log (event_type, details) VALUES (?, ?)',
      ['plugin_deleted', JSON.stringify({ pluginName, deletedReleases: result.affectedRows })]
    );

    res.json({ success: true, deletedReleases: result.affectedRows });

  } catch (error) {
    console.error('Delete plugin error:', error);
    res.status(500).json({ error: 'Ошибка удаления плагина' });
  }
});

// ============== НОВОСТИ ==============

// GET /api/admin/news
router.get('/news', adminAuth, async (req, res) => {
  try {
    const [news] = await pool.execute(
      `SELECT id, title, content, priority, is_published, created_at
       FROM news
       ORDER BY created_at DESC`
    );

    for (const item of news) {
      const [groups] = await pool.execute(
        'SELECT group_name FROM news_groups WHERE news_id = ?',
        [item.id]
      );
      item.groups = groups.map(g => g.group_name);
    }

    res.json({ news });

  } catch (error) {
    console.error('Get news error:', error);
    res.status(500).json({ error: 'Ошибка получения новостей' });
  }
});

// POST /api/admin/news
router.post('/news', adminAuth, async (req, res) => {
  const connection = await pool.getConnection();
  
  try {
    await connection.beginTransaction();

    const { title, content, priority = 'normal', groups, isPublished = true } = req.body;

    if (!title || !content) {
      return res.status(400).json({ error: 'title и content обязательны' });
    }

    const id = uuidv4();

    await connection.execute(
      `INSERT INTO news (id, title, content, priority, is_published)
       VALUES (?, ?, ?, ?, ?)`,
      [id, title, content, priority, isPublished ? 1 : 0]
    );

    const newsGroups = groups || ['project', 'beta'];
    for (const group of newsGroups) {
      await connection.execute(
        'INSERT INTO news_groups (news_id, group_name) VALUES (?, ?)',
        [id, group]
      );
    }

    await connection.commit();

    // Уведомляем клиентов
    if (isPublished) {
      wsService.notifyNewNews({ id, title, priority });
    }

    res.json({ success: true, id });

  } catch (error) {
    await connection.rollback();
    console.error('Create news error:', error);
    res.status(500).json({ error: 'Ошибка создания новости' });
  } finally {
    connection.release();
  }
});

// PUT /api/admin/news/:id
router.put('/news/:id', adminAuth, async (req, res) => {
  const connection = await pool.getConnection();
  
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const { title, content, priority, groups, isPublished } = req.body;

    const updates = [];
    const params = [];

    if (title !== undefined) {
      updates.push('title = ?');
      params.push(title);
    }
    if (content !== undefined) {
      updates.push('content = ?');
      params.push(content);
    }
    if (priority !== undefined) {
      updates.push('priority = ?');
      params.push(priority);
    }
    if (isPublished !== undefined) {
      updates.push('is_published = ?');
      params.push(isPublished ? 1 : 0);
    }

    if (updates.length > 0) {
      params.push(id);
      await connection.execute(
        `UPDATE news SET ${updates.join(', ')} WHERE id = ?`,
        params
      );
    }

    if (groups) {
      await connection.execute('DELETE FROM news_groups WHERE news_id = ?', [id]);
      for (const group of groups) {
        await connection.execute(
          'INSERT INTO news_groups (news_id, group_name) VALUES (?, ?)',
          [id, group]
        );
      }
    }

    await connection.commit();
    res.json({ success: true });

  } catch (error) {
    await connection.rollback();
    console.error('Update news error:', error);
    res.status(500).json({ error: 'Ошибка обновления новости' });
  } finally {
    connection.release();
  }
});

// DELETE /api/admin/news/:id
router.delete('/news/:id', adminAuth, async (req, res) => {
  try {
    await pool.execute('DELETE FROM news WHERE id = ?', [req.params.id]);
    res.json({ success: true });
  } catch (error) {
    console.error('Delete news error:', error);
    res.status(500).json({ error: 'Ошибка удаления новости' });
  }
});

// ============== ПОЛЬЗОВАТЕЛИ ==============

// GET /api/admin/users
router.get('/users', adminAuth, async (req, res) => {
  try {
    const [users] = await pool.execute(
      `SELECT id, client_id, first_name, last_name, group_name, hostname,
              revit_versions, registered_at, last_seen, is_online
       FROM users
       ORDER BY last_seen DESC`
    );

    for (const user of users) {
      const [versions] = await pool.execute(
        'SELECT plugin_name, version FROM user_installed_versions WHERE user_id = ?',
        [user.id]
      );
      user.installedVersions = {};
      for (const v of versions) {
        user.installedVersions[v.plugin_name] = v.version;
      }
      user.revitVersions = user.revit_versions 
        ? (typeof user.revit_versions === 'string' ? JSON.parse(user.revit_versions) : user.revit_versions) 
        : [];
    }

    res.json({ users });

  } catch (error) {
    console.error('Get users error:', error);
    res.status(500).json({ error: 'Ошибка получения пользователей' });
  }
});

// PUT /api/admin/users/:id
router.put('/users/:id', adminAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const { groupName } = req.body;

    if (!groupName) {
      return res.status(400).json({ error: 'groupName обязателен' });
    }

    await pool.execute(
      'UPDATE users SET group_name = ? WHERE id = ?',
      [groupName, id]
    );

    res.json({ success: true });

  } catch (error) {
    console.error('Update user error:', error);
    res.status(500).json({ error: 'Ошибка обновления пользователя' });
  }
});

// DELETE /api/admin/users/:id
router.delete('/users/:id', adminAuth, async (req, res) => {
  try {
    await pool.execute('DELETE FROM users WHERE id = ?', [req.params.id]);
    res.json({ success: true });
  } catch (error) {
    console.error('Delete user error:', error);
    res.status(500).json({ error: 'Ошибка удаления пользователя' });
  }
});

// POST /api/admin/broadcast - Отправка сообщения всем клиентам
router.post('/broadcast', adminAuth, async (req, res) => {
  try {
    const { message, group } = req.body;

    if (!message) {
      return res.status(400).json({ error: 'message обязателен' });
    }

    let count;
    if (group) {
      count = await wsService.broadcastToGroup(group, { type: 'message', message });
    } else {
      count = wsService.broadcast({ type: 'message', message });
    }

    res.json({ success: true, sentTo: count });

  } catch (error) {
    console.error('Broadcast error:', error);
    res.status(500).json({ error: 'Ошибка отправки сообщения' });
  }
});

module.exports = router;