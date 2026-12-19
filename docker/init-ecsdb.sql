CREATE TABLE IF NOT EXISTS workspaces (
    id INT AUTO_INCREMENT PRIMARY KEY,
    token_hash CHAR(64) NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS avdata (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL UNIQUE,
    who_text TEXT,
    who_files JSON,
    what_text TEXT,
    what_files JSON,
    when_text TEXT,
    when_files JSON,
    where_text TEXT,
    where_files JSON,
    why_text TEXT,
    why_files JSON,
    how_text TEXT,
    how_files JSON,
    who_file_name VARCHAR(255),
    who_file_type VARCHAR(100),
    what_file_name VARCHAR(255),
    what_file_type VARCHAR(100),
    when_file_name VARCHAR(255),
    when_file_type VARCHAR(100),
    where_file_name VARCHAR(255),
    where_file_type VARCHAR(100),
    why_file_name VARCHAR(255),
    why_file_type VARCHAR(100),
    how_file_name VARCHAR(255),
    how_file_type VARCHAR(100),
    FOREIGN KEY (user_id) REFERENCES workspaces(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS avfiles (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    face ENUM('who', 'what', 'when', 'where', 'why', 'how') NOT NULL,
    file_data LONGBLOB NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    file_type VARCHAR(100) NOT NULL,
    upload_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES workspaces(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS criteria (
    id INT AUTO_INCREMENT PRIMARY KEY,
    who_text TEXT,
    what_text TEXT,
    when_text TEXT,
    where_text TEXT,
    why_text TEXT,
    how_text TEXT,
    last_updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS speech_act_transfers (
    token_hash BINARY(32) PRIMARY KEY,
    snapshot JSON NOT NULL,
    expires_at DATETIME NOT NULL,
    INDEX (expires_at)
);

CREATE TABLE IF NOT EXISTS speech_act_previews (
    user_id INT PRIMARY KEY,
    snapshot JSON NOT NULL,
    FOREIGN KEY (user_id) REFERENCES workspaces(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ecs_project_settings (
    project_id VARCHAR(64) PRIMARY KEY,
    settings JSON NOT NULL,
    revision INT UNSIGNED NOT NULL DEFAULT 1
) ENGINE=InnoDB;

-- Student drafts and worksheet descriptions belong to their browser workspace.
CREATE TABLE IF NOT EXISTS workspace_recording_drafts (
    workspace_id INT PRIMARY KEY,
    data JSON NOT NULL,
    revision INT NOT NULL DEFAULT 0,
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS workspace_face_descriptions (
    workspace_id INT NOT NULL,
    face VARCHAR(32) NOT NULL,
    short_description LONGTEXT,
    long_description LONGTEXT,
    PRIMARY KEY (workspace_id, face),
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Only verified university identities can select these workspaces.
CREATE TABLE IF NOT EXISTS workspace_identities (
    subject_hash CHAR(64) PRIMARY KEY,
    workspace_id INT NOT NULL UNIQUE,
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- A draft is one saved piece of work owned by an account (worksheets, Recording Space, Cycle 1).
CREATE TABLE IF NOT EXISTS workspace_drafts (
    workspace_id INT NOT NULL,
    id CHAR(36) NOT NULL,
    title VARCHAR(80) NOT NULL DEFAULT 'Untitled draft',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at TIMESTAMP NULL,
    PRIMARY KEY (workspace_id, id),
    INDEX (workspace_id, deleted_at, updated_at),
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS workspace_session_revocations (
    session_hash CHAR(64) PRIMARY KEY,
    revoked_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- Shared, persistent request budgets across application instances/restarts.
CREATE TABLE IF NOT EXISTS request_rate_buckets (
    namespace VARCHAR(64) NOT NULL,
    key_hash CHAR(64) NOT NULL,
    window_start BIGINT NOT NULL,
    requests INT NOT NULL DEFAULT 0,
    expires_at BIGINT NOT NULL,
    PRIMARY KEY (namespace, key_hash, window_start),
    INDEX (expires_at)
) ENGINE=InnoDB;

-- Tab-local recording data shares authentication but never a draft/preview row.
CREATE TABLE IF NOT EXISTS recording_tab_drafts (
    workspace_id INT NOT NULL,
    context_id CHAR(36) NOT NULL,
    data JSON NOT NULL,
    revision INT NOT NULL DEFAULT 0,
    PRIMARY KEY (workspace_id, context_id),
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS recording_tab_previews (
    workspace_id INT NOT NULL,
    context_id CHAR(36) NOT NULL,
    snapshot JSON NOT NULL,
    PRIMARY KEY (workspace_id, context_id),
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Independent answers, descriptions and attachments for each authenticated tab.
CREATE TABLE IF NOT EXISTS worksheet_tab_answers (
        workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, face VARCHAR(8) NOT NULL,
        answer LONGTEXT NOT NULL, short_description LONGTEXT, long_description LONGTEXT,
        PRIMARY KEY (workspace_id, context_id, face),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
    ) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS worksheet_tab_files (
        id INT AUTO_INCREMENT PRIMARY KEY, workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL,
        face VARCHAR(8) NOT NULL, kind VARCHAR(8) NOT NULL,
        file_data LONGBLOB NOT NULL, file_name VARCHAR(255) NOT NULL, file_type VARCHAR(100) NOT NULL,
        INDEX (workspace_id, context_id, face, kind),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
    ) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS cycle1_projects (id CHAR(36) PRIMARY KEY, workspace_id INT NOT NULL, title VARCHAR(160) NOT NULL DEFAULT 'Cycle 1 draft', current_version INT NOT NULL DEFAULT 0, reviewed_version INT NULL, busy_token CHAR(36) NULL, busy_until DATETIME NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, INDEX(workspace_id, updated_at), FOREIGN KEY(workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS cycle1_versions (project_id CHAR(36) NOT NULL, version INT NOT NULL, script JSON NOT NULL, inputs JSON NOT NULL, editor_id INT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(project_id, version), FOREIGN KEY(project_id) REFERENCES cycle1_projects(id) ON DELETE CASCADE) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS cycle1_tabs (workspace_id INT NOT NULL, context_id CHAR(36) NOT NULL, project_id CHAR(36) NOT NULL, recording_version INT NULL, PRIMARY KEY(workspace_id, context_id), FOREIGN KEY(workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE, FOREIGN KEY(project_id) REFERENCES cycle1_projects(id) ON DELETE CASCADE) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS cycle1_operations (workspace_id INT NOT NULL, request_id CHAR(36) NOT NULL, project_id CHAR(36) NOT NULL, state VARCHAR(16) NOT NULL, result_version INT NULL, PRIMARY KEY(workspace_id, request_id), FOREIGN KEY(workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE, FOREIGN KEY(project_id) REFERENCES cycle1_projects(id) ON DELETE CASCADE) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS cycle1_assets (id CHAR(36) PRIMARY KEY, project_id CHAR(36) NOT NULL, version INT NOT NULL, kind VARCHAR(16) NOT NULL, line_id VARCHAR(80) NULL, source_hash CHAR(64) NOT NULL, voice VARCHAR(128) NULL, provider VARCHAR(128) NULL, status VARCHAR(16) NOT NULL, storage_key VARCHAR(100) NULL, metadata JSON NULL, error VARCHAR(400) NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX(project_id, kind, line_id, source_hash), FOREIGN KEY(project_id) REFERENCES cycle1_projects(id) ON DELETE CASCADE) ENGINE=InnoDB;
