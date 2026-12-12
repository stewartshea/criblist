// migrations.ts
// The versioned DDL history of both databases: the instance registry DB
// (routing + instance settings) and the family namespace DB (all workspace
// data: projects, lists, kanban columns, tasks, subtasks). Pure data, read
// once — applied by runMigrations from namespaces.ts.
import type { Migration } from './db-core';

// ---------------------------------------------------------------------------
// Registry DB — global control plane shared by every family namespace.
// ---------------------------------------------------------------------------
export const REGISTRY_MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'registry-v1',
    sql: `
      CREATE TABLE IF NOT EXISTS families (
        family_id   TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        family_code TEXT UNIQUE,
        status      TEXT NOT NULL DEFAULT 'active',
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE TABLE IF NOT EXISTS user_routing (
        id                   TEXT PRIMARY KEY,
        email                TEXT NOT NULL UNIQUE,
        family_id            TEXT NOT NULL REFERENCES families(family_id),
        user_id              TEXT NOT NULL,
        role                 TEXT NOT NULL DEFAULT 'member',
        is_platform_admin    INTEGER NOT NULL DEFAULT 0,
        verification_token   TEXT,
        verification_expires TEXT,
        reset_token          TEXT,
        reset_expires        TEXT,
        last_login_at        TEXT,
        created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE INDEX IF NOT EXISTS idx_user_routing_family ON user_routing(family_id);
      CREATE TABLE IF NOT EXISTS app_settings (
        id                 INTEGER PRIMARY KEY CHECK (id = 1),
        signup_enabled     INTEGER NOT NULL DEFAULT 1,
        instance_name      TEXT,
        updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
    `,
  },
  {
    // MCP agent access tokens. A token is a *personal* bearer credential: it
    // resolves to exactly one (family_id, user_id) so an MCP tool call acts as
    // that user and inherits the very same privacy boundary the web app
    // enforces — `visibility = 'family' OR owner_user_id = <user_id>`.
    //
    // It lives in the registry rather than a family database because it is
    // routing data (token_hash -> family + user), the same kind of control-plane
    // row as user_routing, and a presented token must resolve *before* any
    // family file is opened. Only the SHA-256 hash is stored; the plaintext
    // (`cl_mcp_…`) is returned once at creation and never persisted or logged.
    //
    // `scopes` is a comma list of `read` / `write`; `allow_private` lets the
    // owner mint a token that can only touch family-shared items.
    version: 2,
    name: 'registry-mcp-tokens',
    sql: `
      CREATE TABLE IF NOT EXISTS mcp_tokens (
        id            TEXT PRIMARY KEY,
        family_id     TEXT NOT NULL REFERENCES families(family_id),
        user_id       TEXT NOT NULL,
        name          TEXT,
        token_hash    TEXT NOT NULL UNIQUE,
        token_prefix  TEXT NOT NULL,
        scopes        TEXT NOT NULL DEFAULT 'read,write',
        allow_private INTEGER NOT NULL DEFAULT 1,
        last_used_at  TEXT,
        expires_at    TEXT,
        revoked_at    TEXT,
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE INDEX IF NOT EXISTS idx_mcp_tokens_family ON mcp_tokens(family_id);
      CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user ON mcp_tokens(family_id, user_id);
    `,
  },
  {
    // Email verification, password reset, and outbound (SMTP) settings.
    //
    // The token/expiry columns let an account prove ownership of its email and
    // recover a forgotten password. The app_settings columns mirror the signup
    // switch: an instance-level policy (`email_verification`) plus the SMTP
    // credentials used to deliver every outbound message. Secrets (smtp_pass)
    // are redacted before they ever leave the server.
    //
    // Guarded with `run` rather than plain SQL because SQLite has no ADD COLUMN
    // IF NOT EXISTS: a registry provisioned at v1 already carries the
    // user_routing token columns via CREATE TABLE IF NOT EXISTS, so the adds
    // must be a no-op there rather than throwing and blocking the registry open.
    version: 3,
    name: 'registry-email-smtp',
    run: (raw) => {
      const userColumns = raw.pragma('table_info(user_routing)') as Array<{ name: string }>;
      const userHas = (name: string) => userColumns.some((c) => c.name === name);
      if (!userHas('verification_token')) {
        raw.exec('ALTER TABLE user_routing ADD COLUMN verification_token TEXT');
      }
      if (!userHas('verification_expires')) {
        raw.exec('ALTER TABLE user_routing ADD COLUMN verification_expires TEXT');
      }
      if (!userHas('reset_token')) {
        raw.exec('ALTER TABLE user_routing ADD COLUMN reset_token TEXT');
      }
      if (!userHas('reset_expires')) {
        raw.exec('ALTER TABLE user_routing ADD COLUMN reset_expires TEXT');
      }

      const settingsColumns = raw.pragma('table_info(app_settings)') as Array<{ name: string }>;
      const settingsHas = (name: string) => settingsColumns.some((c) => c.name === name);
      if (!settingsHas('email_verification')) {
        raw.exec('ALTER TABLE app_settings ADD COLUMN email_verification INTEGER NOT NULL DEFAULT 0');
      }
      if (!settingsHas('smtp_host')) {
        raw.exec('ALTER TABLE app_settings ADD COLUMN smtp_host TEXT');
      }
      if (!settingsHas('smtp_port')) {
        raw.exec('ALTER TABLE app_settings ADD COLUMN smtp_port INTEGER DEFAULT 587');
      }
      if (!settingsHas('smtp_user')) {
        raw.exec('ALTER TABLE app_settings ADD COLUMN smtp_user TEXT');
      }
      if (!settingsHas('smtp_pass')) {
        raw.exec('ALTER TABLE app_settings ADD COLUMN smtp_pass TEXT');
      }
      if (!settingsHas('smtp_from')) {
        raw.exec('ALTER TABLE app_settings ADD COLUMN smtp_from TEXT');
      }
    },
  },
  {
    // Outbound ICS calendar subscription tokens (`cl_cal_…`). Like the MCP
    // tokens above, a calendar token is routing data: a presented
    // `GET /api/cal/:token` must resolve to (family_id, user_id) *before* any
    // family SQLCipher file is opened, so it lives in the registry rather than a
    // family database.
    //
    // Only the SHA-256 hex digest is stored; the plaintext is returned once at
    // creation and never persisted or logged. `scope` narrows which of the
    // owner's tasks are exported, and `include_completed` chooses whether done
    // tasks appear (prefixed with `✓`).
    //
    // `family_id` + `(family_id, user_id)` are indexed because listing is
    // always per-user and resolution is by unique `token_hash`.
    version: 4,
    name: 'registry-calendar-tokens',
    sql: `
      CREATE TABLE IF NOT EXISTS calendar_tokens (
        id                TEXT PRIMARY KEY,
        family_id         TEXT NOT NULL REFERENCES families(family_id),
        user_id           TEXT NOT NULL,
        name              TEXT,
        token_hash        TEXT NOT NULL UNIQUE,
        token_prefix      TEXT NOT NULL,
        scope             TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'family', 'assigned')),
        include_completed INTEGER NOT NULL DEFAULT 0,
        last_used_at      TEXT,
        revoked_at        TEXT,
        created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE INDEX IF NOT EXISTS idx_calendar_tokens_family ON calendar_tokens(family_id);
      CREATE INDEX IF NOT EXISTS idx_calendar_tokens_user ON calendar_tokens(family_id, user_id);
    `,
  },
  {
    // Public shareable wishlist / registry links (`cl_wish_…`). Like the MCP and
    // calendar tokens above, a presented `GET /api/wish/:token` must resolve to
    // (family_id, list_id) *before* any family SQLCipher file is opened, so this
    // is routing data and lives in the registry.
    //
    // Only the SHA-256 hex digest is stored here; the plaintext link token is
    // kept (encrypted) on the list row inside the family DB so the owner/family
    // can copy the full link at any time without regenerating it. Revocation is
    // a soft delete (`revoked_at`) so the audit trail survives.
    version: 5,
    name: 'registry-wishlist-shares',
    sql: `
      CREATE TABLE IF NOT EXISTS wishlist_shares (
        id            TEXT PRIMARY KEY,
        family_id     TEXT NOT NULL REFERENCES families(family_id),
        list_id       INTEGER NOT NULL,
        owner_user_id TEXT NOT NULL,
        token_hash    TEXT NOT NULL UNIQUE,
        token_prefix  TEXT NOT NULL,
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        last_used_at  TEXT,
        revoked_at    TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_wishlist_shares_family ON wishlist_shares(family_id);
      CREATE INDEX IF NOT EXISTS idx_wishlist_shares_list ON wishlist_shares(family_id, list_id);
    `,
  },
];

// ---------------------------------------------------------------------------
// Family namespace DB — one encrypted file per family.
// ---------------------------------------------------------------------------
export const FAMILY_MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'family-v1',
    sql: `
      CREATE TABLE IF NOT EXISTS households (
        id         INTEGER PRIMARY KEY,
        name       TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS users (
        id             TEXT PRIMARY KEY,
        email          TEXT UNIQUE NOT NULL,
        password_hash  TEXT NOT NULL,
        first_name     TEXT NOT NULL,
        last_name      TEXT NOT NULL,
        email_verified INTEGER DEFAULT 0,
        created_at     TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at     TEXT DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS user_households (
        user_id      TEXT,
        household_id INTEGER,
        role         TEXT DEFAULT 'member',
        created_at   TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (household_id) REFERENCES households(id),
        UNIQUE(user_id, household_id)
      );

      -- A profile for a person in the family. Distinct from an account (users):
      -- a family member may or may not have signed in, and an account may be
      -- linked to a member profile. Tasks can be assigned to a member.
      CREATE TABLE IF NOT EXISTS family_members (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        household_id INTEGER NOT NULL,
        name         TEXT NOT NULL,
        member_type  TEXT NOT NULL DEFAULT 'adult',
        email        TEXT,
        avatar       TEXT,
        color        TEXT,
        user_id      TEXT,
        created_at   TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at   TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id)
      );
      CREATE INDEX IF NOT EXISTS idx_family_members_household ON family_members(household_id);

      -- Pending invitations to join this family. The token is globally unique
      -- so the join flow can resolve it without knowing the family first.
      CREATE TABLE IF NOT EXISTS family_invitations (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        family_id       INTEGER NOT NULL DEFAULT 1,
        email           TEXT NOT NULL,
        inviter_user_id TEXT,
        token           TEXT UNIQUE NOT NULL,
        status          TEXT DEFAULT 'pending',
        created_at      TEXT DEFAULT CURRENT_TIMESTAMP,
        accepted_at     TEXT,
        UNIQUE(family_id, email)
      );

      -- A project is a container of kanban lists/columns. Visibility decides
      -- who can see it: 'family' is shared with everyone in the family,
      -- 'private' is visible only to owner_user_id.
      CREATE TABLE IF NOT EXISTS projects (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        title          TEXT NOT NULL,
        description    TEXT,
        icon           TEXT,
        color          TEXT,
        visibility     TEXT NOT NULL DEFAULT 'family' CHECK (visibility IN ('private', 'family')),
        owner_user_id  TEXT NOT NULL,
        default_view   TEXT NOT NULL DEFAULT 'board' CHECK (default_view IN ('list', 'board')),
        archived_at    TEXT,
        position       INTEGER NOT NULL DEFAULT 0,
        created_at     TEXT,
        updated_at     TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_projects_visibility ON projects(visibility, owner_user_id);

      -- A list belongs to a project OR stands alone (a Wunderlist-style list
      -- such as "Groceries"). project_id is therefore nullable.
      CREATE TABLE IF NOT EXISTS lists (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id     INTEGER REFERENCES projects(id) ON DELETE CASCADE,
        title          TEXT NOT NULL,
        icon           TEXT,
        color          TEXT,
        visibility     TEXT NOT NULL DEFAULT 'family' CHECK (visibility IN ('private', 'family')),
        owner_user_id  TEXT NOT NULL,
        default_view   TEXT NOT NULL DEFAULT 'list' CHECK (default_view IN ('list', 'board')),
        archived_at    TEXT,
        position       INTEGER NOT NULL DEFAULT 0,
        created_at     TEXT,
        updated_at     TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_lists_visibility ON lists(visibility, owner_user_id);
      CREATE INDEX IF NOT EXISTS idx_lists_project ON lists(project_id);

      -- Kanban columns. At least one of list_id / project_id is set. Every
      -- project/list gets default columns on creation (To Do / Doing / Done).
      CREATE TABLE IF NOT EXISTS board_columns (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        list_id     INTEGER REFERENCES lists(id) ON DELETE CASCADE,
        project_id  INTEGER REFERENCES projects(id) ON DELETE CASCADE,
        title       TEXT NOT NULL,
        color       TEXT,
        wip_limit   INTEGER,
        position    INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_board_columns_list ON board_columns(list_id);
      CREATE INDEX IF NOT EXISTS idx_board_columns_project ON board_columns(project_id);

      -- Tasks. list_id and project_id are both nullable so a task can live in
      -- a project with no list, or in the personal Inbox (neither set).
      CREATE TABLE IF NOT EXISTS tasks (
        id                   INTEGER PRIMARY KEY AUTOINCREMENT,
        list_id              INTEGER REFERENCES lists(id) ON DELETE CASCADE,
        project_id           INTEGER REFERENCES projects(id) ON DELETE CASCADE,
        column_id            INTEGER REFERENCES board_columns(id) ON DELETE SET NULL,
        title                TEXT NOT NULL,
        notes                TEXT,
        visibility           TEXT NOT NULL DEFAULT 'family' CHECK (visibility IN ('private', 'family')),
        owner_user_id        TEXT NOT NULL,
        assigned_to_user_id  TEXT,
        priority             TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
        starred              INTEGER NOT NULL DEFAULT 0,
        my_day_date          TEXT,
        due_date             TEXT,
        recurrence_rule      TEXT,
        labels_json          TEXT NOT NULL DEFAULT '[]',
        completed            INTEGER NOT NULL DEFAULT 0,
        completed_at         TEXT,
        completed_by_user_id TEXT,
        position             INTEGER NOT NULL DEFAULT 0,
        created_at           TEXT,
        updated_at           TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_visibility ON tasks(visibility, owner_user_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_list ON tasks(list_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_column ON tasks(column_id);

      CREATE TABLE IF NOT EXISTS subtasks (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        title      TEXT NOT NULL,
        completed  INTEGER NOT NULL DEFAULT 0,
        position   INTEGER NOT NULL DEFAULT 0,
        created_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_subtasks_task ON subtasks(task_id);
    `,
  },
  {
    // Soft delete (the trash) and its retention window.
    //
    // A delete sets `deleted_at` instead of removing the row, so a mis-tapped
    // project or list can be restored for a few days. The household setting is
    // the number of days before purging, defaulting to a week. Guarded with
    // `run` because SQLite has no ADD COLUMN IF NOT EXISTS and a database
    // provisioned at v1 already has the original columns.
    version: 2,
    name: 'family-trash-retention',
    run: (raw) => {
      const projectColumns = raw.pragma('table_info(projects)') as Array<{ name: string }>;
      if (!projectColumns.some((c) => c.name === 'deleted_at')) {
        raw.exec('ALTER TABLE projects ADD COLUMN deleted_at TEXT');
      }
      if (!projectColumns.some((c) => c.name === 'deleted_by_user_id')) {
        raw.exec('ALTER TABLE projects ADD COLUMN deleted_by_user_id TEXT');
      }
      const listColumns = raw.pragma('table_info(lists)') as Array<{ name: string }>;
      if (!listColumns.some((c) => c.name === 'deleted_at')) {
        raw.exec('ALTER TABLE lists ADD COLUMN deleted_at TEXT');
      }
      if (!listColumns.some((c) => c.name === 'deleted_by_user_id')) {
        raw.exec('ALTER TABLE lists ADD COLUMN deleted_by_user_id TEXT');
      }
      const householdColumns = raw.pragma('table_info(households)') as Array<{ name: string }>;
      if (!householdColumns.some((c) => c.name === 'trash_retention_days')) {
        raw.exec('ALTER TABLE households ADD COLUMN trash_retention_days INTEGER NOT NULL DEFAULT 7');
      }
      raw.exec('CREATE INDEX IF NOT EXISTS idx_projects_deleted_at ON projects(deleted_at)');
      raw.exec('CREATE INDEX IF NOT EXISTS idx_lists_deleted_at ON lists(deleted_at)');
    },
  },
  {
    // The family activity stream: an append-only log of workspace changes.
    //
    // One row per significant action (actor, verb, target, a short sentence, and
    // small metadata). `visibility`/`owner_user_id` snapshot the target's
    // privacy at write time, so the same predicate as the rest of the API
    // (`family OR mine`) filters the stream. Rows are never edited through the
    // API — only the retention sweep deletes them — so an event outlives the
    // item it describes and survives that item's purge.
    version: 3,
    name: 'family-activity-stream',
    sql: `
      CREATE TABLE IF NOT EXISTS activity_events (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_user_id TEXT NOT NULL,
        actor_name    TEXT NOT NULL,
        action        TEXT NOT NULL,
        entity_type   TEXT NOT NULL,
        entity_id     TEXT,
        summary       TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        visibility    TEXT NOT NULL DEFAULT 'family',
        owner_user_id TEXT NOT NULL,
        created_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_activity_events_id ON activity_events(id);
      CREATE INDEX IF NOT EXISTS idx_activity_events_created ON activity_events(created_at);
      CREATE INDEX IF NOT EXISTS idx_activity_events_visibility ON activity_events(visibility, owner_user_id);
      CREATE INDEX IF NOT EXISTS idx_activity_events_entity ON activity_events(entity_type, entity_id);
    `,
  },
  {
    // A persisted ordering per list and project so one family member (or an
    // organizing MCP agent) can set "sort by label" once and every household
    // device sees the same grouping. `manual` preserves the existing
    // `position` order. Guarded with `run` because SQLite has no ADD COLUMN IF
    // NOT EXISTS: a database provisioned at an earlier version already carries
    // the original columns and the adds must be a no-op there.
    //
    // The value set is validated in the routes with zod; the column itself only
    // carries a default so an older row reads as `manual`.
    version: 4,
    name: 'family-container-sort-mode',
    run: (raw) => {
      const projectColumns = raw.pragma('table_info(projects)') as Array<{ name: string }>;
      if (!projectColumns.some((c) => c.name === 'sort_mode')) {
        raw.exec("ALTER TABLE projects ADD COLUMN sort_mode TEXT NOT NULL DEFAULT 'manual'");
      }
      const listColumns = raw.pragma('table_info(lists)') as Array<{ name: string }>;
      if (!listColumns.some((c) => c.name === 'sort_mode')) {
        raw.exec("ALTER TABLE lists ADD COLUMN sort_mode TEXT NOT NULL DEFAULT 'manual'");
      }
    },
  },
  {
    // Reusable List & Project templates.
    //
    // A template captures a multi-step workflow once — columns, tasks, subtasks,
    // notes, labels, priorities, and view/sort defaults — so a household can
    // stamp it out again and again (year over year) without rebuilding it by
    // hand. Built-in gallery templates are code-defined and never written here;
    // this table only holds the family's own custom templates.
    //
    // Like every other row in the file, a template carries the inner privacy
    // boundary: `visibility` ('private' | 'family') plus `owner_user_id`, so the
    // same `(visibility = 'family' OR owner_user_id = ?)` predicate applies.
    //
    // `source_template_id` on lists/projects records the lineage of an
    // instantiated container back to the custom template it came from
    // (`ON DELETE SET NULL`, so deleting a template never breaks a live list).
    // Guarded with `run` because SQLite has no ADD COLUMN IF NOT EXISTS and a
    // database provisioned at v1 already carries the original columns.
    version: 5,
    name: 'family-templates',
    run: (raw) => {
      raw.exec(`
        CREATE TABLE IF NOT EXISTS templates (
          id                INTEGER PRIMARY KEY AUTOINCREMENT,
          title             TEXT NOT NULL,
          description       TEXT,
          category          TEXT,
          kind              TEXT NOT NULL CHECK (kind IN ('list', 'project')),
          icon              TEXT,
          color             TEXT,
          visibility        TEXT NOT NULL DEFAULT 'family' CHECK (visibility IN ('private', 'family')),
          owner_user_id     TEXT NOT NULL,
          default_view      TEXT NOT NULL DEFAULT 'list' CHECK (default_view IN ('list', 'board')),
          sort_mode         TEXT NOT NULL DEFAULT 'manual',
          source_builtin_id TEXT,
          blueprint_json    TEXT NOT NULL DEFAULT '{}',
          position          INTEGER NOT NULL DEFAULT 0,
          created_at        TEXT,
          updated_at        TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_templates_visibility ON templates(visibility, owner_user_id);
      `);

      const listColumns = raw.pragma('table_info(lists)') as Array<{ name: string }>;
      if (!listColumns.some((c) => c.name === 'source_template_id')) {
        raw.exec(
          'ALTER TABLE lists ADD COLUMN source_template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL',
        );
      }
      const projectColumns = raw.pragma('table_info(projects)') as Array<{ name: string }>;
      if (!projectColumns.some((c) => c.name === 'source_template_id')) {
        raw.exec(
          'ALTER TABLE projects ADD COLUMN source_template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL',
        );
      }
    },
  },
  {
    // Calendar sync (Phase 1): the inbound external ICS subscriptions and their
    // locally cached, expanded occurrences, plus the household timezone that
    // all-day and timed bounds are rendered in.
    //
    // `calendar_feeds.url` is a bearer secret (anyone with it can read the
    // feed), so it relies on the family file's SQLCipher encryption at rest and
    // is only ever returned to `owner_user_id`. `share_mode` is the inner
    // privacy boundary for the feed (private / busy_only / family), separate
    // from the per-row `visibility` used by tasks.
    //
    // The guarded ALTER mirrors family migration v2: SQLite has no ADD COLUMN IF
    // NOT EXISTS, so a file provisioned at v1 already carrying `households`
    // columns must no-op rather than throw and block the open.
    version: 6,
    name: 'family-calendars',
    run: (raw) => {
      const householdColumns = raw.pragma('table_info(households)') as Array<{ name: string }>;
      if (!householdColumns.some((c) => c.name === 'timezone')) {
        raw.exec("ALTER TABLE households ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC'");
      }

      raw.exec(`
        CREATE TABLE IF NOT EXISTS calendar_feeds (
          id                 INTEGER PRIMARY KEY AUTOINCREMENT,
          owner_user_id      TEXT NOT NULL,
          name               TEXT NOT NULL,
          url                TEXT NOT NULL,
          color              TEXT,
          share_mode         TEXT NOT NULL DEFAULT 'busy_only'
                             CHECK (share_mode IN ('private', 'busy_only', 'family')),
          enabled            INTEGER NOT NULL DEFAULT 1,
          etag               TEXT,
          last_modified      TEXT,
          last_synced_at     TEXT,
          last_error         TEXT,
          consecutive_errors INTEGER NOT NULL DEFAULT 0,
          created_at         TEXT NOT NULL,
          updated_at         TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_calendar_feeds_owner ON calendar_feeds(owner_user_id);
        CREATE INDEX IF NOT EXISTS idx_calendar_feeds_share ON calendar_feeds(share_mode, owner_user_id);

        CREATE TABLE IF NOT EXISTS calendar_events (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          feed_id     INTEGER NOT NULL REFERENCES calendar_feeds(id) ON DELETE CASCADE,
          uid         TEXT NOT NULL,
          title       TEXT NOT NULL,
          location    TEXT,
          description TEXT,
          starts_at   TEXT NOT NULL,
          ends_at     TEXT NOT NULL,
          start_date  TEXT NOT NULL,
          end_date    TEXT NOT NULL,
          all_day     INTEGER NOT NULL DEFAULT 0,
          status      TEXT NOT NULL DEFAULT 'confirmed',
          busy        INTEGER NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS idx_calendar_events_feed ON calendar_events(feed_id);
        CREATE INDEX IF NOT EXISTS idx_calendar_events_dates ON calendar_events(start_date, end_date);
      `);
    },
  },
  {
    // Semantic column roles, user-defined custom task fields, and the
    // append-only task feedback thread.
    //
    // `board_columns.role` marks a lane as a *completion* lane ('done', e.g.
    // Purchased) or a *rejected/archived* lane ('rejected').
    //
    // `custom_fields` is the household/personal catalog of custom fields
    // (defined in Settings, e.g. Cost [currency], Store [text], Product Link
    // [url], Wrapped [checkbox]). Projects and lists opt into whichever custom
    // fields they want via `custom_field_ids_json`, and tasks store values in
    // `custom_fields_json` keyed by field id. Everyday lists stay uncluttered.
    //
    // `task_comments` is a separate decision-feedback thread, distinct from
    // `tasks.notes` (which holds the shared research detail), inheriting the
    // parent task's visibility.
    //
    // Guarded with `run` because SQLite has no ADD COLUMN IF NOT EXISTS.
    version: 7,
    name: 'family-custom-fields-comments-and-column-roles',
    run: (raw) => {
      const columnColumns = raw.pragma('table_info(board_columns)') as Array<{ name: string }>;
      if (!columnColumns.some((c) => c.name === 'role')) {
        raw.exec("ALTER TABLE board_columns ADD COLUMN role TEXT NOT NULL DEFAULT 'default'");
      }

      const projectColumns = raw.pragma('table_info(projects)') as Array<{ name: string }>;
      if (!projectColumns.some((c) => c.name === 'custom_field_ids_json')) {
        raw.exec("ALTER TABLE projects ADD COLUMN custom_field_ids_json TEXT NOT NULL DEFAULT '[]'");
      }

      const listColumns = raw.pragma('table_info(lists)') as Array<{ name: string }>;
      if (!listColumns.some((c) => c.name === 'custom_field_ids_json')) {
        raw.exec("ALTER TABLE lists ADD COLUMN custom_field_ids_json TEXT NOT NULL DEFAULT '[]'");
      }

      const taskColumns = raw.pragma('table_info(tasks)') as Array<{ name: string }>;
      if (!taskColumns.some((c) => c.name === 'custom_fields_json')) {
        raw.exec("ALTER TABLE tasks ADD COLUMN custom_fields_json TEXT NOT NULL DEFAULT '{}'");
      }

      raw.exec(`
        CREATE TABLE IF NOT EXISTS custom_fields (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          key           TEXT NOT NULL,
          name          TEXT NOT NULL,
          field_type    TEXT NOT NULL DEFAULT 'text'
                        CHECK (field_type IN ('text', 'number', 'currency', 'url', 'date', 'checkbox')),
          visibility    TEXT NOT NULL DEFAULT 'family'
                        CHECK (visibility IN ('private', 'family')),
          owner_user_id TEXT NOT NULL,
          position      INTEGER NOT NULL DEFAULT 0,
          created_at    TEXT NOT NULL,
          updated_at    TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_custom_fields_visibility ON custom_fields(visibility, owner_user_id);

        CREATE TABLE IF NOT EXISTS task_comments (
          id             INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id        INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
          author_user_id TEXT NOT NULL,
          author_name    TEXT NOT NULL,
          author_kind    TEXT NOT NULL DEFAULT 'user' CHECK (author_kind IN ('user', 'agent')),
          body           TEXT NOT NULL,
          transition     TEXT,
          created_at     TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_task_comments_task ON task_comments(task_id, created_at);
      `);
    },
  },
  {
    // The household's weather location, used by the My Day briefing and the
    // weather-aware Day Planner. The location is a single household setting
    // (not per-user): one home, one forecast. It is optional — a household that
    // never configures it simply sees no weather, and the Day Planner falls
    // back to calendar-capacity + high-signal task suggestions.
    //
    // Coordinates are stored in the household's chosen unit context but the
    // forecast itself is fetched in `temperature_unit` so the client renders
    // exactly what the household asked for. Guarded with `run` because SQLite
    // has no ADD COLUMN IF NOT EXISTS: a database provisioned at an earlier
    // version already carries the original `households` columns and the adds
    // must be a no-op there rather than throwing and blocking the open.
    version: 8,
    name: 'family-weather-location',
    run: (raw) => {
      const householdColumns = raw.pragma('table_info(households)') as Array<{ name: string }>;
      const has = (name: string) => householdColumns.some((c) => c.name === name);
      if (!has('weather_location_name')) {
        raw.exec('ALTER TABLE households ADD COLUMN weather_location_name TEXT');
      }
      if (!has('weather_latitude')) {
        raw.exec('ALTER TABLE households ADD COLUMN weather_latitude REAL');
      }
      if (!has('weather_longitude')) {
        raw.exec('ALTER TABLE households ADD COLUMN weather_longitude REAL');
      }
      if (!has('temperature_unit')) {
        raw.exec("ALTER TABLE households ADD COLUMN temperature_unit TEXT NOT NULL DEFAULT 'fahrenheit'");
      }
    },
  },
  {
    // Public shareable wishlists & registries (Babylist-style).
    //
    // A list can mint a public, unlisted `/w/:token` link that guests open
    // without an account. The full link token lives here, encrypted at rest in
    // the family SQLCipher file (so the owner/family can copy it any time);
    // `registry.wishlist_shares` holds only its SHA-256 hash for routing.
    //
    // `public_allow_claims` lets guests mark items "I got this" so nobody buys a
    // duplicate. `public_hide_claims` is "Surprise mode": guests still see what
    // is taken, but the list owner's view hides claim badges until they reveal
    // them. Each claim records who/why plus a hashed per-claim secret so the
    // guest can undo their own claim without an account.
    //
    // Guarded with `run` because SQLite has no ADD COLUMN IF NOT EXISTS.
    version: 9,
    name: 'family-wishlists',
    run: (raw) => {
      const listColumns = raw.pragma('table_info(lists)') as Array<{ name: string }>;
      const listHas = (name: string) => listColumns.some((c) => c.name === name);
      if (!listHas('description')) {
        raw.exec('ALTER TABLE lists ADD COLUMN description TEXT');
      }
      if (!listHas('public_share_token')) {
        raw.exec('ALTER TABLE lists ADD COLUMN public_share_token TEXT');
      }
      if (!listHas('public_allow_claims')) {
        raw.exec('ALTER TABLE lists ADD COLUMN public_allow_claims INTEGER NOT NULL DEFAULT 1');
      }
      if (!listHas('public_hide_claims')) {
        raw.exec('ALTER TABLE lists ADD COLUMN public_hide_claims INTEGER NOT NULL DEFAULT 0');
      }
      if (!listHas('public_shared_at')) {
        raw.exec('ALTER TABLE lists ADD COLUMN public_shared_at TEXT');
      }

      const taskColumns = raw.pragma('table_info(tasks)') as Array<{ name: string }>;
      const taskHas = (name: string) => taskColumns.some((c) => c.name === name);
      if (!taskHas('claimed_at')) {
        raw.exec('ALTER TABLE tasks ADD COLUMN claimed_at TEXT');
      }
      if (!taskHas('claimed_by_name')) {
        raw.exec('ALTER TABLE tasks ADD COLUMN claimed_by_name TEXT');
      }
      if (!taskHas('claimed_note')) {
        raw.exec('ALTER TABLE tasks ADD COLUMN claimed_note TEXT');
      }
      if (!taskHas('claim_secret_hash')) {
        raw.exec('ALTER TABLE tasks ADD COLUMN claim_secret_hash TEXT');
      }
    },
  },
  {
    // Per-user daily/weekly email digest preferences.
    //
    // One row per account, keyed by user_id. Every row is inside the family's
    // encrypted namespace, so it inherits the same tenant boundary as the rest
    // of the file; the digest itself still applies the inner visibility
    // predicate (`visibility = 'family' OR owner_user_id = ?`) so a member can
    // never receive another member's private tasks.
    //
    // `delivery_hour` (0..23) and `weekly_day` (0..6, 0 = Sunday) are evaluated
    // in the household's configured IANA timezone. `approaching_days` is the
    // lookahead window for "coming up" tasks. The include_* flags pick which
    // sections appear, and `skip_when_empty` suppresses a digest with nothing
    // to show. `last_daily_sent_date` / `last_weekly_sent_date` (local
    // `YYYY-MM-DD`) are the idempotency guard so a sweep that runs every few
    // minutes never sends the same digest twice in one day.
    version: 10,
    name: 'family-email-notifications',
    sql: `
      CREATE TABLE IF NOT EXISTS notification_preferences (
        user_id                TEXT PRIMARY KEY,
        daily_enabled          INTEGER NOT NULL DEFAULT 0,
        weekly_enabled         INTEGER NOT NULL DEFAULT 0,
        delivery_hour          INTEGER NOT NULL DEFAULT 7 CHECK (delivery_hour >= 0 AND delivery_hour <= 23),
        weekly_day             INTEGER NOT NULL DEFAULT 1 CHECK (weekly_day >= 0 AND weekly_day <= 6),
        scope                  TEXT NOT NULL DEFAULT 'all'
                               CHECK (scope IN ('all', 'assigned_or_private', 'assigned', 'family')),
        approaching_days       INTEGER NOT NULL DEFAULT 3 CHECK (approaching_days IN (1, 3, 7, 14)),
        include_overdue        INTEGER NOT NULL DEFAULT 1,
        include_approaching    INTEGER NOT NULL DEFAULT 1,
        include_starred_my_day INTEGER NOT NULL DEFAULT 1,
        include_weekly_summary INTEGER NOT NULL DEFAULT 1,
        skip_when_empty        INTEGER NOT NULL DEFAULT 1,
        last_daily_sent_date   TEXT,
        last_weekly_sent_date  TEXT,
        last_sent_at           TEXT,
        last_error             TEXT,
        created_at             TEXT NOT NULL,
        updated_at             TEXT NOT NULL
      );
    `,
  },
];
