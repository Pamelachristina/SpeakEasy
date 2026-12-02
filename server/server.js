require('dotenv').config({ path: require('path').join(__dirname, '.env'), quiet: true });
const path = require('path');
const { createApp } = require('./app');
const { createServices } = require('./services');

const services = createServices();
const app = createApp({
  services,
  staticDir: path.join(__dirname, '..', 'client', 'dist'),
});

const port = Number(process.env.PORT) || 5000;
app.listen(port, () => {
  console.log(`SpeakEasy running on http://localhost:${port}`);
  const off = Object.entries(services.status).filter(([, on]) => !on).map(([name]) => name);
  if (off.length) console.warn(`Not configured yet: ${off.join(', ')}. See README for the environment variables.`);
  if (!process.env.APP_PASSCODE) console.warn('APP_PASSCODE is not set: anyone with the link can use your API keys.');
});
