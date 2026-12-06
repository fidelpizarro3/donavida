# DonaVida

Red de donación de sangre en tiempo real y gestión de inventario entre bancos de sangre.
Trabajo Final de la Tecnicatura en Desarrollo Web — Grupo Código Rojo (Alday, Pizarro, Vulcano).

## Estructura

```
api/                 Backend: Node.js + Express
api/prisma/          Schema de la base (schema.prisma) y migraciones
web/                 Frontend: React + Vite
docs/                Documentación del equipo (contratos de API entre dominios)
docker-compose.yml   PostgreSQL 16 para desarrollo
```

## Requisitos

- [Node.js](https://nodejs.org/) 22 o superior
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (abierto antes de levantar la base)
- Git

## Levantar el proyecto por primera vez

Los comandos se corren desde la raíz del repo salvo que se indique otra carpeta.

**1. Base de datos**

```bash
docker compose up -d
```

Levanta PostgreSQL 16 en `localhost:5433` (usuario, contraseña y base: `donavida`).
Se usa el puerto **5433** y no el 5432 para no chocar con un PostgreSQL instalado en la máquina.

También levanta **Mailpit**, un servidor de correo de desarrollo: recibe los emails que manda la API (por ejemplo,
el enlace para activar la cuenta) sin enviarlos a nadie. Se leen en http://localhost:8025.

**2. Backend**

```bash
cd api
cp .env.example .env
npm install
npm run db:migrate
npm run dev
```

`npm run db:migrate` crea en tu base local todas las tablas (vacías).

En `api/.env` reemplazá `JWT_SECRET` por un valor largo y aleatorio. Para generarlo:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

La API queda en http://localhost:3000. Para comprobarlo: http://localhost:3000/api/health tiene que responder `{"ok":true}`.

**3. Frontend** (en otra terminal)

```bash
cd web
cp .env.example .env
npm install
npm run dev
```

El front queda en http://localhost:5173 y tiene que mostrar **"API: conectada"**.
El `.env` del front es opcional: si no existe, usa `http://localhost:3000` como URL de la API.

## Comandos del día a día

| Dónde | Comando | Qué hace |
|---|---|---|
| raíz | `docker compose up -d` | Levanta la base y Mailpit (correos en http://localhost:8025) |
| raíz | `docker compose stop` | Apaga la base (los datos se conservan) |
| raíz | `docker compose down -v` | Borra la base **y todos sus datos** |
| `api/` | `npm run dev` | API con recarga automática al guardar |
| `api/` | `npm start` | API sin recarga automática |
| `api/` | `npm run db:migrate` | Aplica las migraciones pendientes / crea una nueva |
| `api/` | `npm run db:studio` | Abre Prisma Studio para ver y editar los datos |
| `web/` | `npm run dev` | Front en modo desarrollo |
| `web/` | `npm run build` | Build de producción en `web/dist` |
| `api/` | `npm test` | Tests de la API (Jest + Supertest) |
| `web/` | `npm run lint` | Linter (oxlint) |
| `api/` | `npm run demo:preparar` | Arma la base de demo (`donavida_demo`, aparte de la tuya): ver [docs/base-de-demo.md](docs/base-de-demo.md) |
| `api/` | `npm run demo:api` | API contra la base de demo, en el puerto 3200 |
| `web/` | `npm run demo` | Front contra la API de demo, en http://localhost:5200 |

## Después de un `git pull`

Cuando traés cambios de un compañero puede haber dependencias, servicios o tablas nuevas. Según qué archivos cambiaron:

| Si cambió... | Corré | Por qué |
|---|---|---|
| `api/package.json` | `cd api` y `npm install` | Instala las dependencias nuevas de la API. Sin esto, `npm run dev` falla con `Cannot find module '...'` |
| `web/package.json` | `cd web` y `npm install` | Lo mismo para el front |
| `docker-compose.yml` | `docker compose up -d` (desde la raíz) | Levanta los servicios nuevos (por ejemplo, Mailpit) sin tocar los datos de la base |
| `api/prisma/migrations/` | `cd api` y `npm run db:migrate` | Crea o modifica las tablas en tu base local |

Si no sabés qué cambió, corré los cuatro: no rompen nada si no hay novedades. `npm install` solo instala lo que falta,
y no hace falta borrar `node_modules`.

## Base de datos y migraciones

Las tablas se definen como modelos en [`api/prisma/schema.prisma`](api/prisma/schema.prisma), traducidas del DER, y se crean con migraciones de Prisma.
En la base, tablas y columnas se llaman igual que en el DER (`unidad_sangre.fecha_vencimiento`); desde el código se usan en camelCase (`prisma.unidadSangre`, `fechaVencimiento`).

- **Agregar o cambiar tablas:** editar `schema.prisma` y, desde `api/`, correr
  `npm run db:migrate -- --name descripcion-del-cambio`.
  Se genera una carpeta en `api/prisma/migrations/` que **se sube al repo** junto con el cambio del schema.
- **Después de un `git pull` que trae migraciones nuevas:** desde `api/`, `npm run db:migrate` las aplica en tu base local.
- Nunca editar a mano una migración que ya está subida: si hay que corregir algo, se hace con una migración nueva.
- Prisma no sabe escribir `CHECK` ni índices únicos parciales en el schema. Los que hay están agregados a mano al
  final de la migración `init` (cupo de `franja_horaria`, turnos vigentes y unidades en transferencia) y Prisma no
  los toca en migraciones futuras. Para agregar uno nuevo: `npm run db:migrate -- --name x --create-only`,
  sumar el SQL al archivo generado y volver a correr `npm run db:migrate`.

## Autenticación y permisos por rol

Los roles son `donante`, `institucion` y `admin` (columna `usuario.rol`).

| Endpoint | Qué hace |
|---|---|
| `POST /api/auth/registro` | Crea un usuario. Body: `{ email, password, nombre, apellido, rol }`, con `rol` = `donante` o `institucion`. Un donante además manda `documento`, `fechaNacimiento` y `sexo` (y opcionalmente grupo, factor y horario de contacto): ver [`docs/contratos-api.md`](docs/contratos-api.md) |
| `POST /api/auth/verificar-email` | Activa la cuenta con el token del enlace que llega por correo |
| `POST /api/auth/reenviar-verificacion` | Manda un enlace de activación nuevo |
| `POST /api/auth/login` | Body: `{ email, password }`. Devuelve `{ token, usuario }`; el token dura 8 horas. Hasta verificar el correo responde 403 `EMAIL_NO_VERIFICADO` |
| `GET /api/auth/me` | Devuelve el usuario del token |
| `GET` / `PATCH /api/donantes/perfil` | Perfil del donante: horario de contacto preferido y pausa de alertas. Si no sabía su grupo al registrarse, lo puede declarar una sola vez (`grupoSanguineo` y `factorRh` juntos); después no se cambia (409) |
| `GET /api/donantes/carne` | "Mi carné" del donante: nombre, grupo, cuántas veces donó, desde cuándo puede volver a donar y el código QR de su próximo turno (`null` si no tiene). El front lo guarda para verlo sin conexión |
| `GET /api/turnos/qr/:codigo` | Para instituciones aprobadas: escanear el carné. Devuelve la ficha del donante y su turno de hoy, listo para registrar la donación. Si el QR está vencido, ya se usó o es de otra institución, responde el motivo |
| `GET /api/donaciones/:idDonacion/comprobante` | El donante descarga en PDF el comprobante de una donación suya realizada |
| `GET` / `POST /api/donantes/cuestionario` | Cuestionario de aptitud del donante: solo repregunta lo que puede cambiar |
| `GET /api/donantes/:idDonante/habilitacion` | Si puede donar hoy y, si no, el motivo y la fecha de reingreso |
| `POST /api/donantes/:idDonante/diferimientos` y `/donacion-registrada` | Para instituciones aprobadas: marcar no apto, y empezar la espera de 56 días tras una donación |
| `POST /api/unidades` | Para instituciones aprobadas: carga una unidad de glóbulos rojos o plaquetas. El sistema le pone el código y calcula el vencimiento |
| `GET /api/unidades` | Stock de la institución, de la que vence primero a la última, con `diasRestantes` y `porVencer`. Filtros: `?grupoSanguineo=&factorRh=&componente=&estado=` |
| `GET /api/unidades/resumen` | Totales por grupo, factor y componente (disponibles, por vencer, usadas, vencidas...) comparados con el stock mínimo |
| `GET /api/unidades/:idUnidadSangre` | Detalle de una unidad: cuándo ingresó, de dónde vino y sus movimientos |
| `PUT /api/unidades/stock-minimo` | Define el stock mínimo de un grupo, factor y componente. Body: `{ grupoSanguineo, factorRh, componente, unidadesMinimas }` |
| `PATCH /api/unidades/:idUnidadSangre/usar` | Usa una unidad disponible: sale del stock y queda el movimiento de uso |
| `POST /api/unidades/:idUnidadSangre/descartar` | Confirma el descarte de una unidad vencida: pasa a descartada y queda el movimiento de descarte. Las vencidas las marca solo la API, al arrancar y cada hora |
| `POST /api/transferencias` | Pedirle unidades a otra institución, a mano o para una necesidad abierta. Body: `{ idInstitucionProveedora, idsUnidadSangre, idNecesidad? }`. La otra tiene 24 horas para responder |
| `POST /api/transferencias/:id/aceptar` y `/rechazar` | La institución que presta acepta (las unidades quedan reservadas) o rechaza (con `motivoRechazo` obligatorio) |
| `POST /api/transferencias/:id/recibir` | La que pidió confirma la recepción: las unidades pasan a su stock y, si era para una necesidad, se suman a lo cubierto |
| `GET /api/transferencias` | Historial de la institución, enviadas y recibidas (`?direccion=enviadas\|recibidas`). Las que no se respondieron a tiempo pasan solas a expirada |
| `GET /api/transferencias/unidades-disponibles` | Para pedir a mano: unidades de un grupo y componente en otras instituciones (`?grupoSanguineo=&factorRh=&componente=`) |
| `POST /api/convocatorias/:id/mantener-abierta` | Body: `{ mantener: true\|false }`. Deja la convocatoria abierta aunque la necesidad se cubra (para reponer stock). Si la necesidad ya está cubierta, `false` la cierra y se agradece a los que no fueron |
| `PATCH /api/convocatorias/:id/turnos` | Con la necesidad cubierta, qué pasa con los que tenían turno: `{ accion: "mantener" \| "reprogramar" }`. Reprogramar les avisa por su canal y les deja elegir cualquier día |

Cuando una necesidad se cubre (por una donación, una transferencia o al corregir la cantidad), se cierra sola su
convocatoria y a los donantes que todavía no habían ido les llega un agradecimiento por su canal, una sola vez.
La necesidad guarda con qué se cubrió (`cubiertaCon`: donantes, transferencia o las dos).

Al registrarse llega un correo con el enlace de activación (en desarrollo, en Mailpit: http://localhost:8025).
El enlace abre el front con `?token=...` y la cuenta se activa desde ahí.

El rol `admin` no se puede registrar por la API. Para crear uno, desde `api/`:

```bash
npm run crear-admin -- admin@donavida.com unaClaveLarga Nombre Apellido
```

Las rutas protegidas reciben el token en el header `Authorization: Bearer <token>` y usan los middlewares
de [`api/src/middlewares/auth.js`](api/src/middlewares/auth.js):

```js
const { autenticar, autorizar } = require('../middlewares/auth');

router.post('/necesidades', autenticar, autorizar('institucion'), crearNecesidad);
router.get('/instituciones/pendientes', autenticar, autorizar('admin'), listarPendientes);
// Dentro de la ruta están disponibles req.usuario.id (uuid) y req.usuario.rol
```

- `autenticar` responde **401** si falta el token, es inválido o está vencido.
- `autorizar(...roles)` responde **403** si el rol del usuario no está entre los permitidos.

## Contratos entre dominios

Los endpoints que un módulo consume de otro están documentados en [`docs/contratos-api.md`](docs/contratos-api.md).
Antes de cambiar la forma de uno de esos endpoints, avisá a quien lo consume.
