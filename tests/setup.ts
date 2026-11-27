// Run tests in UTC so any accidental dependence on the machine timezone shows up as a failure.
process.env.TZ = "UTC";
process.env.ENCRYPTION_KEY ??= "dGVzdC1rZXktdGVzdC1rZXktdGVzdC1rZXktdGVzdDE="; // 32-byte test key (not secret)
process.env.APP_URL ??= "http://localhost:3000";
process.env.SESSION_SECRET ??= "test-session-secret-not-used-in-production";
