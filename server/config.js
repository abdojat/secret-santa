import 'dotenv/config';

export function loadConfig(env = process.env) {
  const required = ['PORT', 'NODE_ENV', 'MONGODB_URI', 'SESSION_SECRET', 'CLIENT_URL'];
  const missing = required.filter((key) => !env[key]?.trim());
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }

  const port = Number(env.PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  if (!['development', 'test', 'production'].includes(env.NODE_ENV)) {
    throw new Error('NODE_ENV must be development, test, or production.');
  }
  if (!/^mongodb(?:\+srv)?:\/\//i.test(env.MONGODB_URI)) {
    throw new Error('MONGODB_URI must be a mongodb:// or mongodb+srv:// connection string.');
  }
  if (env.SESSION_SECRET.length < 32 || env.SESSION_SECRET === 'replace_with_secure_random_secret') {
    throw new Error('SESSION_SECRET must be a private value of at least 32 characters.');
  }

  let clientUrl;
  try {
    const parsed = new URL(env.CLIENT_URL);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error();
    }
    if (env.NODE_ENV === 'production' && parsed.protocol !== 'https:') throw new Error();
    clientUrl = parsed.origin;
  } catch {
    throw new Error('CLIENT_URL must be a valid HTTP or HTTPS origin, using HTTPS in production.');
  }

  return {
    port,
    nodeEnv: env.NODE_ENV,
    mongoUri: env.MONGODB_URI,
    sessionSecret: env.SESSION_SECRET,
    clientUrl
  };
}
