const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { pool } = require('../db/connection');
const config = require('../config');

// POST /api/register - Регистрация нового клиента
router.post('/register', async (req, res) => {
  try {
    const { firstName, lastName, group = 'project', hostname, revitVersions } = req.body;

    if (!firstName || !lastName) {
      return res.status(400).json({ error: 'Имя и фамилия обязательны' });
    }

    const id = uuidv4();
    const clientId = uuidv4();

    await pool.execute(
      `INSERT INTO users (id, client_id, first_name, last_name, group_name, hostname, revit_versions, last_seen)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
      [id, clientId, firstName, lastName, group, hostname || null, JSON.stringify(revitVersions || [])]
    );

    // Логируем событие
    await pool.execute(
      `INSERT INTO event_log (event_type, user_id, details) VALUES (?, ?, ?)`,
      ['user_registered', id, JSON.stringify({ firstName, lastName, group })]
    );

    res.json({
      success: true,
      clientId,
      message: 'Регистрация успешна'
    });

  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ error: 'Ошибка регистрации' });
  }
});

// POST /api/check-updates - Проверка обновлений
router.post('/check-updates', async (req, res) => {
  try {
    const { clientId, installedVersions = {}, revitVersions = [] } = req.body;

    if (!clientId) {
      return res.status(400).json({ error: 'clientId обязателен' });
    }

    // Получаем группу пользователя
    const [users] = await pool.execute(
      'SELECT id, group_name FROM users WHERE client_id = ?',
      [clientId]
    );

    if (users.length === 0) {
      return res.status(404).json({ error: 'Пользователь не найден' });
    }

    const user = users[0];
    const userGroup = user.group_name;

    // Обновляем last_seen и установленные версии
    await pool.execute(
      'UPDATE users SET last_seen = NOW(), revit_versions = ? WHERE id = ?',
      [JSON.stringify(revitVersions), user.id]
    );

    // Обновляем установленные версии
    for (const [pluginName, version] of Object.entries(installedVersions)) {
      await pool.execute(
        `INSERT INTO user_installed_versions (user_id, plugin_name, version, installed_at)
         VALUES (?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE version = VALUES(version), installed_at = NOW()`,
        [user.id, pluginName, version]
      );
    }

    // Получаем актуальные релизы для группы пользователя
    const [releases] = await pool.execute(
      `SELECT r.id, r.plugin_name, r.version, r.changelog
       FROM releases r
       INNER JOIN release_groups rg ON r.id = rg.release_id
       WHERE r.is_current = 1 AND r.is_published = 1 AND rg.group_name = ?`,
      [userGroup]
    );

    // Формируем список обновлений
    const updates = [];

    for (const release of releases) {
      const currentVersion = installedVersions[release.plugin_name];
      
      // Если версия не установлена или устарела
      if (!currentVersion || currentVersion !== release.version) {
        // Получаем файлы релиза с учётом версий Revit пользователя
        const [files] = await pool.execute(
          `SELECT rf.id as release_file_id, rf.file_id, rf.target_path, 
                  f.name, f.hash, f.size
           FROM release_files rf
           INNER JOIN files f ON rf.file_id = f.id
           WHERE rf.release_id = ?`,
          [release.id]
        );

        // Фильтруем файлы по версиям Revit
        const filteredFiles = [];
        for (const file of files) {
          const [versions] = await pool.execute(
            'SELECT revit_version FROM release_file_revit_versions WHERE release_file_id = ?',
            [file.release_file_id]
          );
          
          const fileRevitVersions = versions.map(v => v.revit_version);
          
          // Проверяем, есть ли пересечение версий Revit
          const hasMatchingVersion = revitVersions.length === 0 || 
            revitVersions.some(v => fileRevitVersions.includes(v));
          
          if (hasMatchingVersion) {
            filteredFiles.push({
              fileId: file.file_id,
              name: file.name,
              targetPath: file.target_path,
              hash: file.hash,
              size: file.size,
              revitVersions: fileRevitVersions
            });
          }
        }

        if (filteredFiles.length > 0) {
          updates.push({
            pluginName: release.plugin_name,
            version: release.version,
            currentVersion: currentVersion || null,
            changelog: release.changelog,
            files: filteredFiles
          });
        }
      }
    }

    res.json({
      hasUpdates: updates.length > 0,
      updates
    });

  } catch (error) {
    console.error('Check updates error:', error);
    res.status(500).json({ error: 'Ошибка проверки обновлений' });
  }
});

// GET /api/download/:fileId - Скачивание файла
router.get('/download/:fileId', async (req, res) => {
  try {
    const { fileId } = req.params;

    const [files] = await pool.execute(
      'SELECT name, original_name, storage_path FROM files WHERE id = ?',
      [fileId]
    );

    if (files.length === 0) {
      return res.status(404).json({ error: 'Файл не найден' });
    }

    const file = files[0];
    const filePath = path.join(config.server.uploadsDir, file.storage_path);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Файл не найден на сервере' });
    }

    res.download(filePath, file.original_name);

  } catch (error) {
    console.error('Download error:', error);
    res.status(500).json({ error: 'Ошибка скачивания' });
  }
});

// GET /api/news - Получение новостей
router.get('/news', async (req, res) => {
  try {
    const { clientId, limit = 20 } = req.query;
    const limitNum = Math.min(Math.max(parseInt(limit) || 20, 1), 100);

    let userGroup = 'project';

    if (clientId) {
      const [users] = await pool.execute(
        'SELECT group_name FROM users WHERE client_id = ?',
        [clientId]
      );
      if (users.length > 0) {
        userGroup = users[0].group_name;
      }
    }

    const [news] = await pool.execute(
      `SELECT n.id, n.title, n.content, n.priority, n.created_at
       FROM news n
       INNER JOIN news_groups ng ON n.id = ng.news_id
       WHERE n.is_published = 1 AND ng.group_name = ?
       ORDER BY n.created_at DESC
       LIMIT ${limitNum}`,
      [userGroup]
    );

    res.json({ news });

  } catch (error) {
    console.error('News error:', error);
    res.status(500).json({ error: 'Ошибка получения новостей' });
  }
});

// POST /api/heartbeat - Отметка активности
router.post('/heartbeat', async (req, res) => {
  try {
    const { clientId, installedVersions } = req.body;

    if (!clientId) {
      return res.status(400).json({ error: 'clientId обязателен' });
    }

    const [result] = await pool.execute(
      'UPDATE users SET last_seen = NOW() WHERE client_id = ?',
      [clientId]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Пользователь не найден' });
    }

    // Обновляем установленные версии если переданы
    if (installedVersions) {
      const [users] = await pool.execute(
        'SELECT id FROM users WHERE client_id = ?',
        [clientId]
      );

      if (users.length > 0) {
        for (const [pluginName, version] of Object.entries(installedVersions)) {
          await pool.execute(
            `INSERT INTO user_installed_versions (user_id, plugin_name, version, installed_at)
             VALUES (?, ?, ?, NOW())
             ON DUPLICATE KEY UPDATE version = VALUES(version)`,
            [users[0].id, pluginName, version]
          );
        }
      }
    }

    res.json({ success: true });

  } catch (error) {
    console.error('Heartbeat error:', error);
    res.status(500).json({ error: 'Ошибка heartbeat' });
  }
});

// POST /api/report-install - Отчёт об установке обновления
router.post('/report-install', async (req, res) => {
  try {
    const { clientId, pluginName, version, success, error: installError } = req.body;

    if (!clientId || !pluginName || !version) {
      return res.status(400).json({ error: 'clientId, pluginName и version обязательны' });
    }

    const [users] = await pool.execute(
      'SELECT id FROM users WHERE client_id = ?',
      [clientId]
    );

    if (users.length === 0) {
      return res.status(404).json({ error: 'Пользователь не найден' });
    }

    const userId = users[0].id;

    if (success) {
      // Обновляем установленную версию
      await pool.execute(
        `INSERT INTO user_installed_versions (user_id, plugin_name, version, installed_at)
         VALUES (?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE version = VALUES(version), installed_at = NOW()`,
        [userId, pluginName, version]
      );
    }

    // Логируем событие
    await pool.execute(
      `INSERT INTO event_log (event_type, user_id, details) VALUES (?, ?, ?)`,
      [
        success ? 'plugin_installed' : 'plugin_install_failed',
        userId,
        JSON.stringify({ pluginName, version, error: installError })
      ]
    );

    res.json({ success: true });

  } catch (error) {
    console.error('Report install error:', error);
    res.status(500).json({ error: 'Ошибка отчёта' });
  }
});

module.exports = router;