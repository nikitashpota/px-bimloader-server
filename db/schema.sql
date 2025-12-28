-- Revit Plugin Updater Database Schema
-- MySQL 8.0+

CREATE DATABASE IF NOT EXISTS revit_updater CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE revit_updater;

-- Файлы
CREATE TABLE IF NOT EXISTS files (
    id VARCHAR(36) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    original_name VARCHAR(255) NOT NULL,
    size INT UNSIGNED NOT NULL,
    hash VARCHAR(64) NOT NULL,
    storage_path VARCHAR(500) NOT NULL,
    uploaded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_name (name),
    INDEX idx_hash (hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Релизы (плагины)
CREATE TABLE IF NOT EXISTS releases (
    id VARCHAR(36) PRIMARY KEY,
    plugin_name VARCHAR(100) NOT NULL,
    version VARCHAR(20) NOT NULL,
    changelog TEXT,
    is_current TINYINT(1) DEFAULT 0,
    is_published TINYINT(1) DEFAULT 1,
    published_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_plugin (plugin_name),
    INDEX idx_current (plugin_name, is_current),
    INDEX idx_published (is_published),
    UNIQUE KEY uk_plugin_version (plugin_name, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Файлы в релизе
CREATE TABLE IF NOT EXISTS release_files (
    id VARCHAR(36) PRIMARY KEY,
    release_id VARCHAR(36) NOT NULL,
    file_id VARCHAR(36) NOT NULL,
    target_path VARCHAR(500) NOT NULL,
    FOREIGN KEY (release_id) REFERENCES releases(id) ON DELETE CASCADE,
    FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE RESTRICT,
    INDEX idx_release (release_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Версии Revit для файла в релизе
CREATE TABLE IF NOT EXISTS release_file_revit_versions (
    release_file_id VARCHAR(36) NOT NULL,
    revit_version VARCHAR(10) NOT NULL,
    PRIMARY KEY (release_file_id, revit_version),
    FOREIGN KEY (release_file_id) REFERENCES release_files(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Группы пользователей для релиза
CREATE TABLE IF NOT EXISTS release_groups (
    release_id VARCHAR(36) NOT NULL,
    group_name VARCHAR(50) NOT NULL,
    PRIMARY KEY (release_id, group_name),
    FOREIGN KEY (release_id) REFERENCES releases(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Новости
CREATE TABLE IF NOT EXISTS news (
    id VARCHAR(36) PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    content TEXT NOT NULL,
    priority ENUM('normal', 'important') DEFAULT 'normal',
    is_published TINYINT(1) DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_published (is_published, created_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Группы для новости
CREATE TABLE IF NOT EXISTS news_groups (
    news_id VARCHAR(36) NOT NULL,
    group_name VARCHAR(50) NOT NULL,
    PRIMARY KEY (news_id, group_name),
    FOREIGN KEY (news_id) REFERENCES news(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Пользователи (клиенты Loader)
CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(36) PRIMARY KEY,
    client_id VARCHAR(36) UNIQUE NOT NULL,
    first_name VARCHAR(100) NOT NULL,
    last_name VARCHAR(100) NOT NULL,
    group_name VARCHAR(50) DEFAULT 'project',
    hostname VARCHAR(100),
    revit_versions JSON,
    registered_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen DATETIME,
    is_online TINYINT(1) DEFAULT 0,
    INDEX idx_client (client_id),
    INDEX idx_group (group_name),
    INDEX idx_online (is_online)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Установленные версии плагинов у пользователя
CREATE TABLE IF NOT EXISTS user_installed_versions (
    user_id VARCHAR(36) NOT NULL,
    plugin_name VARCHAR(100) NOT NULL,
    version VARCHAR(20) NOT NULL,
    installed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, plugin_name),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Лог событий (опционально, для истории)
CREATE TABLE IF NOT EXISTS event_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    event_type VARCHAR(50) NOT NULL,
    user_id VARCHAR(36),
    details JSON,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_type (event_type),
    INDEX idx_user (user_id),
    INDEX idx_created (created_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
