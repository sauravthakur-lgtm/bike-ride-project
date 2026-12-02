const { sequelize } = require('../config/database');

const User = require('../modules/users/user.model')(sequelize);
const CaptainProfile = require('../modules/captains/captainProfile.model')(sequelize);
const Vehicle = require('../modules/vehicles/vehicle.model')(sequelize);
const RefreshToken = require('../modules/auth/refreshToken.model')(sequelize);
const OtpCode = require('../modules/auth/otpCode.model')(sequelize);
const ServiceZone = require('../modules/locations/serviceZone.model')(sequelize);
const Ride = require('../modules/rides/ride.model')(sequelize);
const RideStatusEvent = require('../modules/rides/rideStatusEvent.model')(sequelize);
const PricingConfig = require('../modules/pricing/pricingConfig.model')(sequelize);
const PricingAuditEvent = require('../modules/pricing/pricingAuditEvent.model')(sequelize);
const FareQuote = require('../modules/pricing/fareQuote.model')(sequelize);

User.hasOne(CaptainProfile, { as: 'captainProfile', foreignKey: 'userId', onDelete: 'CASCADE' });
CaptainProfile.belongsTo(User, { as: 'user', foreignKey: 'userId' });

CaptainProfile.hasMany(Vehicle, { as: 'vehicles', foreignKey: 'captainId', onDelete: 'CASCADE' });
Vehicle.belongsTo(CaptainProfile, { as: 'captain', foreignKey: 'captainId' });

User.hasMany(RefreshToken, { as: 'refreshTokens', foreignKey: 'userId', onDelete: 'CASCADE' });
RefreshToken.belongsTo(User, { as: 'user', foreignKey: 'userId' });

User.hasMany(OtpCode, { as: 'otpCodes', foreignKey: 'userId', onDelete: 'CASCADE' });
OtpCode.belongsTo(User, { as: 'user', foreignKey: 'userId' });

Ride.belongsTo(User, { as: 'customer', foreignKey: 'customerId' });
Ride.belongsTo(CaptainProfile, { as: 'captain', foreignKey: 'captainId' });
Ride.belongsTo(Vehicle, { as: 'vehicle', foreignKey: 'vehicleId' });
Ride.belongsTo(ServiceZone, { as: 'pickupZone', foreignKey: 'pickupZoneId' });
Ride.hasMany(RideStatusEvent, { as: 'statusEvents', foreignKey: 'rideId', onDelete: 'CASCADE' });
RideStatusEvent.belongsTo(Ride, { as: 'ride', foreignKey: 'rideId' });

PricingConfig.belongsTo(ServiceZone, { as: 'serviceZone', foreignKey: 'serviceZoneId' });
PricingConfig.hasMany(PricingAuditEvent, { as: 'auditEvents', foreignKey: 'pricingConfigId', onDelete: 'CASCADE' });
FareQuote.belongsTo(User, { as: 'customer', foreignKey: 'customerId' });
FareQuote.belongsTo(PricingConfig, { as: 'pricingConfig', foreignKey: 'pricingConfigId' });
Ride.belongsTo(FareQuote, { as: 'fareQuote', foreignKey: 'fareQuoteId' });

module.exports = {
  sequelize,
  User,
  CaptainProfile,
  Vehicle,
  RefreshToken,
  OtpCode,
  ServiceZone,
  Ride,
  RideStatusEvent,
  PricingConfig,
  PricingAuditEvent,
  FareQuote,
};
