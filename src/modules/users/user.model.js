const crypto = require('node:crypto');
const { DataTypes } = require('sequelize');
const bcrypt = require('bcrypt');
const env = require('../../config/env');

const ROLES = ['customer', 'captain', 'admin'];

// Compared against when there is no real hash, so failed logins take the same time
// whether or not the account (or its password) exists.
let dummyHash;
const getDummyHash = () => {
  dummyHash ??= bcrypt.hash(crypto.randomBytes(16).toString('hex'), env.BCRYPT_SALT_ROUNDS);
  return dummyHash;
};

module.exports = (sequelize) => {
  const User = sequelize.define(
    'User',
    {
      id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
      fullName: { type: DataTypes.STRING(100), allowNull: false, validate: { len: [2, 100] } },
      phone: {
        type: DataTypes.STRING(13),
        allowNull: false,
        unique: true,
        validate: { is: { args: /^\+91[6-9]\d{9}$/, msg: 'phone must be an Indian mobile number (+91XXXXXXXXXX)' } },
      },
      email: {
        type: DataTypes.STRING(254),
        unique: true,
        validate: { isEmail: true },
        set(value) {
          this.setDataValue('email', value ? value.trim().toLowerCase() : null);
        },
      },
      passwordHash: { type: DataTypes.STRING(100) },
      role: { type: DataTypes.ENUM(...ROLES), allowNull: false, defaultValue: 'customer', validate: { isIn: [ROLES] } },
      isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      phoneVerifiedAt: { type: DataTypes.DATE },
      lastLoginAt: { type: DataTypes.DATE },
    },
    {
      tableName: 'users',
      defaultScope: { attributes: { exclude: ['passwordHash'] } },
      scopes: { withPassword: {} },
    },
  );

  User.hashPassword = (plain) => {
    // bcrypt silently ignores anything past 72 bytes.
    if (typeof plain !== 'string' || plain.length < 8 || Buffer.byteLength(plain) > 72) {
      throw new RangeError('Password must be at least 8 characters and at most 72 bytes');
    }
    return bcrypt.hash(plain, env.BCRYPT_SALT_ROUNDS);
  };

  /** Spends the same time as a real check and always fails. */
  User.verifyDummyPassword = async (plain) => {
    await bcrypt.compare(String(plain), await getDummyHash());
    return false;
  };

  User.prototype.verifyPassword = function verifyPassword(plain) {
    const hash = this.getDataValue('passwordHash');
    return hash ? bcrypt.compare(String(plain), hash) : User.verifyDummyPassword(plain);
  };

  User.prototype.toJSON = function toJSON() {
    const { passwordHash, ...safe } = this.get({ plain: true });
    return safe;
  };

  User.ROLES = ROLES;
  return User;
};
