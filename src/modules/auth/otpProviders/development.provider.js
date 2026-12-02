// DEVELOPMENT ONLY. Sends nothing. On a developer machine (NODE_ENV=development) it
// hands the OTP back so the API can return it as data.devOtp. env.js rejects
// OTP_PROVIDER=development in production, and this provider refuses there too.
function createDevelopmentProvider({ nodeEnv }) {
  return {
    name: 'development',
    isAvailable: () => nodeEnv !== 'production',
    unavailableMessage: 'OTP delivery is not available',
    async send({ otp }) {
      return { delivered: false, devOtp: nodeEnv === 'development' ? otp : undefined };
    },
  };
}

module.exports = { createDevelopmentProvider };
