module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query('CREATE EXTENSION IF NOT EXISTS postgis');
  },
  // The extension may be shared and is owned by a superuser, so it is not dropped.
  async down() {},
};
