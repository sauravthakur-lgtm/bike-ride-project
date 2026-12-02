// Single source of connection settings for both the app and sequelize-cli.
const env = require('./env');

const base = {
  dialect: 'postgres',
  host: env.DB_HOST,
  port: env.DB_PORT,
  username: env.DB_USER,
  password: env.DB_PASSWORD,
  database: env.DB_NAME,
  logging: env.DB_LOGGING ? console.log : false,
  pool: { max: 10, min: 0, acquire: 30000, idle: 10000 },
  dialectOptions: { connectionTimeoutMillis: 5000 },
  define: { underscored: true, timestamps: true },
};

module.exports = {
  development: base,
  test: { ...base, database: env.DB_NAME_TEST },
  production: base,
};
