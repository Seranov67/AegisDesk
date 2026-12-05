import { createServer } from './server.mjs';

const port = Number(process.env.PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Set PORT to a valid HTTP port.');
}
createServer().listen(port, '0.0.0.0');
