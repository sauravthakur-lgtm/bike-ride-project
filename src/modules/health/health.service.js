const { sequelize } = require('../../config/database');

async function checkDatabase() {
  const [[row]] = await sequelize.query(
    "SELECT extversion AS postgis FROM pg_extension WHERE extname = 'postgis'",
  );
  return { database: 'up', postgis: row ? row.postgis : null };
}

module.exports = { checkDatabase };
