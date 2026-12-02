#!/usr/bin/env bash
# One-time local setup. Run with: sudo bash scripts/setup-db.sh
# Installs PostGIS, creates the application role and databases using backend/.env.
# Safe to re-run; it resets the application role's password to the .env value.
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Run with sudo" >&2; exit 1; }
ENV_FILE="$(cd "$(dirname "$0")/.." && pwd)/.env"

# Parse rather than source: .env must never be executed as root.
read_env() { sed -n "s/^$1=//p" "$ENV_FILE" | head -n1; }
DB_USER="$(read_env DB_USER)"
DB_PASSWORD="$(read_env DB_PASSWORD)"
DB_NAME="$(read_env DB_NAME)"
DB_NAME_TEST="$(read_env DB_NAME_TEST)"

for id in "$DB_USER" "$DB_NAME" "$DB_NAME_TEST"; do
  [[ "$id" =~ ^[a-z_][a-z0-9_]*$ ]] || { echo "Invalid identifier in .env" >&2; exit 1; }
done
[[ "$DB_PASSWORD" =~ ^[A-Za-z0-9_-]{12,}$ ]] || { echo "DB_PASSWORD must be 12+ of A-Z a-z 0-9 _ -" >&2; exit 1; }

PG_MAJOR=14
apt-get update
apt-get install -y "postgresql-$PG_MAJOR-postgis-3"

psql_su() { (cd /tmp && sudo -u postgres psql -v ON_ERROR_STOP=1 -q "$@"); }

# Password is passed on stdin so it never appears in the process list.
psql_su -d postgres <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$DB_USER') THEN
    CREATE ROLE $DB_USER LOGIN;
  END IF;
END \$\$;
SET log_statement = 'none';
ALTER ROLE $DB_USER PASSWORD '$DB_PASSWORD';
SQL

for db in "$DB_NAME" "$DB_NAME_TEST"; do
  if [ -z "$(psql_su -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = '$db'")" ]; then
    psql_su -d postgres -c "CREATE DATABASE $db OWNER $DB_USER"
  fi
  psql_su -d "$db" -c "CREATE EXTENSION IF NOT EXISTS postgis"
done

echo "Database setup complete. Next: npm run db:migrate"
