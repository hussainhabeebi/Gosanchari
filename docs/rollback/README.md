# Rollback files

Each file undoes one migration in `migrations/` (only the objects that migration added). Run one only if that
migration's feature must be removed; they are not applied automatically.
