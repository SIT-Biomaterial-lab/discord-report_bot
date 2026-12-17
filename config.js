'use strict';

const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

function requireEnv(...keys) {
  const values = {};
  for (const key of keys) {
    const value = process.env[key]?.trim();
    if (!value) throw new Error(`.env に ${key} を設定してください。`);
    values[key] = value;
  }
  return values;
}

function getBotConfig() {
  const { DISCORD_TOKEN } = requireEnv('DISCORD_TOKEN');
  const reportChannelId = process.env.REPORT_CHANNEL_ID?.trim();
  const minutesForumId = process.env.MINUTES_FORUM_ID?.trim();
  return { token: DISCORD_TOKEN, reportChannelId, minutesForumId };
}

module.exports = { requireEnv, getBotConfig };
