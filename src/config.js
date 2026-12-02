const path = require('path');
require('dotenv').config();

const ROOT_DIR = path.resolve(__dirname, '..');

module.exports = {
  port: parseInt(process.env.PORT || '3000', 10),
  groqApiKey: process.env.GROQ_API_KEY || '',
  groqModel: process.env.GROQ_MODEL || 'openai/gpt-oss-20b',
  websiteUrl: process.env.WEBSITE_URL || 'https://fonestand.com',
  brochureUrl: process.env.BROCHURE_URL || 'https://fonestand.com/brouchure.pdf',
  priceListUrl: process.env.PRICE_LIST_URL || 'https://fonestand.com/price-list.pdf',
  authDir: path.resolve(ROOT_DIR, process.env.AUTH_DIR || './auth_info'),
  dataDir: path.resolve(ROOT_DIR, process.env.DATA_DIR || './data'),
  timezone: process.env.BOT_TIMEZONE || 'Asia/Kolkata',
  maxMemoryMb: 400,
};
