-- Notes → diary space «Заметки».
-- The notes vault (notes / note_folders / note_templates + notes_fts) has no
-- UI left; documents live in the diary spaces. Every note becomes a page of
-- the dedicated space, keeping its id, title, body, created/updated/deleted
-- timestamps and folder. Both sides store Unix seconds (Drizzle "timestamp";
-- 0032 already repaired the millisecond rows), the CASE guards keep it so.
-- Pages are stored in the legacy diary format (content + content_html,
-- content_format NULL), which the diary reads through legacyDiaryMarkdown, so
-- plain-text/markdown notes stay byte-identical and HTML notes are converted
-- on read. Idempotent: fixed ids + INSERT OR IGNORE. The notes tables stay
-- (no DROP).
INSERT OR IGNORE INTO content_spaces (id, name, description, instructions, created_at, updated_at)
VALUES ('notes-default', 'Заметки', 'Заметки из прежнего хранилища заметок', '', unixepoch(), unixepoch());
--> statement-breakpoint
WITH RECURSIVE folder_tree(id, depth) AS (
  SELECT id, 0 FROM note_folders
  WHERE parent_id IS NULL OR parent_id NOT IN (SELECT id FROM note_folders)
  UNION ALL
  SELECT child.id, folder_tree.depth + 1
  FROM note_folders child JOIN folder_tree ON child.parent_id = folder_tree.id
)
INSERT OR IGNORE INTO diary_folders (id, name, icon, parent_id, position, created_at, updated_at, hidden_from_list, space_id, revision, deleted_at)
SELECT folder.id, folder.name, NULL,
       CASE WHEN parent.id IS NULL THEN NULL ELSE folder.parent_id END,
       folder.position,
       CASE WHEN folder.created_at > 100000000000 THEN CAST(folder.created_at / 1000 AS integer) ELSE folder.created_at END,
       CASE WHEN folder.updated_at > 100000000000 THEN CAST(folder.updated_at / 1000 AS integer) ELSE folder.updated_at END,
       0, 'notes-default', 0, NULL
FROM note_folders folder
JOIN folder_tree ON folder_tree.id = folder.id
LEFT JOIN note_folders parent ON parent.id = folder.parent_id
ORDER BY folder_tree.depth, folder.position, folder.created_at;
--> statement-breakpoint
INSERT OR IGNORE INTO diary_entries (id, title, content, folder_id, is_pinned, is_favorite, mood, created_at, updated_at, content_html, mood_energy, mood_stress, attachments, ai_can_edit, space_id, content_markdown, content_format, revision, deleted_at)
SELECT note.id, note.title, note.content,
       CASE WHEN folder.id IS NULL THEN NULL ELSE note.folder_id END,
       note.is_pinned, note.is_important, note.mood,
       CASE WHEN note.created_at > 100000000000 THEN CAST(note.created_at / 1000 AS integer) ELSE note.created_at END,
       CASE WHEN note.updated_at > 100000000000 THEN CAST(note.updated_at / 1000 AS integer) ELSE note.updated_at END,
       note.content_html, note.mood_energy, note.mood_stress, '[]', 1, 'notes-default', NULL, NULL, 0,
       CASE WHEN note.deleted_at > 100000000000 THEN CAST(note.deleted_at / 1000 AS integer) ELSE note.deleted_at END
FROM notes note
LEFT JOIN diary_folders folder ON folder.id = note.folder_id AND folder.space_id = 'notes-default'
ORDER BY note.created_at, note.id;
