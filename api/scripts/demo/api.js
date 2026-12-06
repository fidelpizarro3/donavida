// Levanta la API contra la base de demo (donavida_demo), en el puerto 3200.
// Uso, desde api/:  npm run demo:api   (antes: npm run demo:preparar). Se apaga con Ctrl+C.
// La base de desarrollo y el puerto de siempre (3000) no se tocan.
const net = require('net');
const path = require('path');

const API = path.resolve(__dirname, '../..');
const BASE = 'donavida_demo';
const PUERTO = 3200;
require('dotenv').config({ path: path.join(API, '.env'), quiet: true });

function salir(mensaje) {
  console.error(`\n${mensaje}\n`);
  process.exit(1);
}

function puertoLibre(puerto) {
  return new Promise((resolve) => {
    const servidor = net.createServer();
    servidor.once('error', () => resolve(false));
    servidor.once('listening', () => servidor.close(() => resolve(true)));
    servidor.listen(puerto);
  });
}

async function main() {
  let url;
  try {
    url = new URL(process.env.DATABASE_URL ?? '');
  } catch {
    salir('Falta DATABASE_URL en api/.env');
  }
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) salir('Por seguridad, la demo solo corre contra el Postgres local.');
  url.pathname = `/${BASE}`;
  if (!(await puertoLibre(PUERTO))) salir(`El puerto ${PUERTO} está ocupado: ¿ya hay otra API de demo andando?`);

  // Que la base exista y tenga datos: si no, primero hay que prepararla
  process.env.DATABASE_URL = url.toString();
  const prisma = require('../../src/lib/prisma');
  try {
    if ((await prisma.institucion.count()) === 0) throw new Error('vacía');
  } catch {
    salir(`La base ${BASE} no existe o está vacía. Primero: npm run demo:preparar`);
  }

  process.env.PORT = String(PUERTO);
  console.log(`API de demo en http://localhost:${PUERTO} (base ${BASE}). Para apagarla: Ctrl+C`);
  require('../../src/server.js');
}

main().catch((err) => salir(err.stack || err.message));
