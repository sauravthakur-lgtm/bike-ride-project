const { sequelize } = require('../src/config/database');
const { checkDatabase } = require('../src/modules/health/health.service');

(async () => {
  try {
    const status = await checkDatabase();
    console.log(`Connected to ${sequelize.config.database}; PostGIS: ${status.postgis ?? 'NOT INSTALLED'}`);
    if (!status.postgis) process.exitCode = 1;
  } catch (err) {
    console.error('Database connection failed:', err.message);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
})();
