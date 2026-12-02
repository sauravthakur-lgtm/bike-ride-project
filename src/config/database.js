const { Sequelize } = require('sequelize');
const options = require('./sequelize-cli');
const env = require('./env');

const { database, username, password, ...config } = options[env.NODE_ENV];

const sequelize = new Sequelize(database, username, password, config);

module.exports = { sequelize };
