# Contratos de API entre dominios

> **Estado:** los endpoints de autenticación están implementados. El resto son acuerdos para implementar,
> basados en el DER y en [`api/prisma/schema.prisma`](../api/prisma/schema.prisma): el equipo tiene que validarlos
> y asignar responsables.

Este documento define **solo lo que un dominio consume de otro**, para que cada uno pueda avanzar en paralelo
sabiendo qué va a recibir. Los endpoints que usa un único dominio no van acá.

## 1. Dominios y responsables

Los tres dominios agrupan las cinco áreas del DER:

| Dominio | Áreas del DER | Tablas | Funcionalidades (N.º del Excel) | Responsable |
|---|---|---|---|---|
| **A. Cuentas y aptitud** | Identidad y acceso + Aptitud y normativa | `usuario`, `donante`, `institucion`, `usuario_institucion`, `suscripcion_push`, `pregunta`, `cuestionario_aptitud`, `respuesta_cuestionario`, `regla_elegibilidad`, `diferimiento`, `documento_normativa`, `consulta_asistente` | 1, 2, 3, 17, 18 | _a definir_ |
| **B. Demanda y agenda** | Demanda y convocatoria + Agenda y donación | `necesidad`, `convocatoria`, `alerta`, `franja_horaria`, `turno`, `donacion` | 4, 8, 9, 10, 11, 14 | _a definir_ |
| **C. Inventario y red** | Inventario y red | `unidad_sangre`, `movimiento_unidad`, `transferencia`, `transferencia_item`, `stock_minimo` | 5, 6, 7, 12, 13, 15, 16, 19 | _a definir_ |

**A confirmar:** el DER ubica `stock_minimo` en Identidad y acceso; acá se asigna a C porque lo usan el panel de
stock y la búsqueda de transferencias.

Cada dominio es dueño de sus tablas: solo su código escribe en ellas. Para leer o modificar datos de otro dominio
se usa el contrato correspondiente de este documento.

## 2. Convenciones comunes

- Todas las rutas empiezan con `/api` y reciben y devuelven JSON.
- **Nombres de campos:** los del DER en camelCase, tal como los devuelve Prisma (`id_institucion` → `idInstitucion`,
  `unidades_solicitadas` → `unidadesSolicitadas`). Los query params siguen la misma regla (`?idDonante=...`).
  Los campos calculados que no existen en la base (`distanciaKm`, `unidadesFaltantes`) se aclaran en cada contrato.
- **Ids:** `uuid` (texto).
- **Grupo sanguíneo:** siempre en dos campos, `grupoSanguineo` y `factorRh`, como en el DER.
- **Fechas:** con hora, ISO 8601 UTC (`2026-10-05T14:30:00.000Z`); solo fecha, `YYYY-MM-DD`; solo hora, `HH:MM`.
  Prisma devuelve las columnas `date` y `time` como `Date` completos: hay que formatearlas antes de responder.
- **Decimales** (latitud, longitud, distancias): como número. Prisma los devuelve como `Decimal`, que en JSON sale
  como texto: convertirlos con `Number()` antes de responder.
- **Contratos internos:** los marcados como _interno_ no tienen ruta HTTP; son funciones que el dominio dueño exporta
  desde su servicio y el otro dominio llama directamente (el backend es uno solo). Se usan cuando el dato no debe
  salir de la API (por ejemplo, las claves de las suscripciones push). Cualquier otro contrato también puede
  consumirse llamando a la función del servicio en lugar de hacer el pedido HTTP, con la misma entrada y salida.

### Autenticación

- Header `Authorization: Bearer <token>` en todas las rutas protegidas.
- El token lleva `{ sub: "<idUsuario>", rol: "<rol>" }` y dura 8 horas.
- Middlewares compartidos en `api/src/middlewares/auth.js`: `autenticar` deja `req.usuario = { id, rol }`
  (`id` es el `idUsuario`) y `autorizar(...roles)` restringe por rol.

### Errores

Todas las respuestas de error tienen la misma forma:

```json
{ "error": { "codigo": "SIN_PERMISO", "mensaje": "No tenés permiso para esta acción" } }
```

| Estado | `codigo` | Cuándo |
|---|---|---|
| 400 | `DATOS_INVALIDOS` | Faltan campos, tienen formato incorrecto o el JSON está mal formado |
| 401 | `NO_AUTENTICADO` | Falta el token |
| 401 | `TOKEN_INVALIDO` | El token es inválido o está vencido |
| 401 | `CREDENCIALES_INVALIDAS` | Login con email o contraseña incorrectos |
| 403 | `EMAIL_NO_VERIFICADO` | Login de un usuario con `email_verificado = false` (requiere validación previa) |
| 403 | `SIN_PERMISO` | El rol no tiene acceso |
| 403 | `CUENTA_INACTIVA` | Login de un usuario con `activo = false` |
| 404 | `NO_ENCONTRADO` | El recurso no existe |
| 409 | `CONFLICTO` | El estado actual no permite la operación (email ya registrado, unidad ya reservada, etc.) |
| 429 | `DEMASIADOS_PEDIDOS` | Se pasó el tope de pedidos a la IA por hora (TAREA-16) |
| 500 | `ERROR_INTERNO` | Error no previsto |
| 502 | `ERROR_IA` | La IA falló o no respondió (TAREA-16) |
| 503 | `NO_CONFIGURADO` | Falta configurar un servicio en el servidor (push, IA) |

### Valores de los enums

Son los definidos en `schema.prisma`; cambiarlos requiere una migración.

| Campo | Valores |
|---|---|
| `rol` | `donante`, `institucion`, `admin` |
| `grupoSanguineo` | `A`, `B`, `AB`, `O` |
| `factorRh` | `positivo`, `negativo` |
| `componente` | `sangre_entera`, `globulos_rojos`, `plaquetas` |
| `sexo` (donante) | `femenino`, `masculino`, `x` |
| `institucion.tipo` | `hospital`, `banco_de_sangre` |
| `institucion.estado` | `pendiente`, `aprobada`, `rechazada`, `baja` |
| `urgencia` | `urgente` (aviso al celular), `normal` (aviso por correo) |
| `necesidad.estado` | `abierta`, `cubierta`, `cerrada_manual`, `vencida` |
| `necesidad.cubiertaCon` (TAREA-13) | `donantes`, `transferencia`, `ambas` (null si no está cubierta) |
| `convocatoria.estado` | `propuesta`, `enviada`, `cerrada` |
| `convocatoria.decisionTurnos` (TAREA-13) | `mantener`, `reprogramar` (null hasta que el hospital decide) |
| `alerta.canal` | `push`, `email`, `whatsapp` |
| `alerta.estado` | `pendiente`, `enviada`, `aceptada`, `rechazada`, `cancelada` |
| `turno.estado` | `reservado`, `cancelado`, `asistio`, `ausente` |
| `donacion.resultado` | `realizada`, `rechazada` |
| `unidad_sangre.estado` | `disponible`, `reservada`, `usada`, `vencida`, `descartada` |
| `transferencia.estado` | `pendiente`, `aceptada`, `rechazada`, `expirada`, `cancelada`, `recibida` |
| `diferimiento.origen` | `cuestionario`, `donacion`, `institucion` |
| `consulta_asistente.tipo` | `cuestionario`, `necesidad`, `requisitos` |

## 3. Mapa de dependencias

| Consume | Provee | Contrato | Para qué (func.) |
|---|---|---|---|
| Todos | A | `POST /api/auth/registro`, `POST /api/auth/login`, `GET /api/auth/me` | Sesión y rol ✅ implementado |
| B, C | A | `GET /api/instituciones/:idInstitucion` | Datos, ubicación y estado de una institución |
| C | A | `GET /api/instituciones?estado=aprobada` | Instituciones de la red con su ubicación (12) |
| B | A | `GET /api/donantes/elegibles` | Candidatos para la convocatoria (8) |
| B | A | `GET /api/donantes/:idDonante/habilitacion` | Validar antes de reservar un turno (10) ✅ implementado |
| B | A | _interno_ `estaHabilitado(idDonante)` y `filtroDonantesHabilitados()` | "Está habilitado" para elegir a quién convocar (8) ✅ implementado |
| B | A | _interno_ `obtenerContactoDonante(idDonante)` | Canales y suscripciones push para enviar la alerta (9) |
| B | A | _interno_ `registrarAlertaEnviada(idDonante)` | Contar la alerta para el tope mensual (9) |
| B | A | `POST /api/donantes/:idDonante/donacion-registrada` | Reiniciar el período de espera y completar el grupo (11) ✅ implementado |
| B | A | `POST /api/donantes/:idDonante/diferimientos` | Marcar a una persona como no apta (3, 11) ✅ implementado |
| B | A | `POST /api/asistente/consultas` | Interpretar una necesidad escrita en lenguaje natural (16) |
| A | B | Cantidad de donaciones `realizada` del donante (consulta de `donacion` en `api/src/services/carne.js`) | Cantidad de donaciones para el carné (18) ✅ implementado (TAREA-18) |
| A | B | _interno_ `buscarProximoTurno(idDonante, { idInstitucion, conInstitucion })` (`api/src/services/turnos.js`) | Próximo turno y su código QR para el carné (18) ✅ implementado (TAREA-18); también lo usa `GET /api/turnos/proximo` |
| C | B | `GET /api/necesidades` | Demanda abierta para el panel stock vs. demanda (15) |
| C | B | _interno_ `sumarCobertura(idNecesidad, unidades, db)` y `cerrarSiCubierta(idNecesidad, db)` | Sumar lo cubierto por una transferencia y cerrar la necesidad (13, 14) ✅ implementado (con el cierre de la convocatoria y el agradecimiento de TAREA-13) |
| C | B | `GET /api/estadisticas/convocatorias` | Datos de convocatorias para el panel de estadísticas (19) ✅ implementado |
| B | C | `GET /api/necesidades/:idNecesidad/cobertura` | Buscar unidades en la red antes de convocar (TAREA-14) ✅ implementado |
| B | C | `POST /api/transferencias` | Pedir las unidades encontradas (12, 13) ✅ implementado (TAREA-12) |
| B | C | _interno_ `registrarIngresoUnidad(datos, db)` | Cargar las unidades que genera una donación (5, 11) ✅ implementado |

## 4. Detalle de cada contrato

### Dominio A — Cuentas y aptitud

#### `POST /api/auth/registro` ✅ implementado

- **Rol:** público. Solo se puede registrar como `donante` o `institucion`; los admin se crean con `npm run crear-admin`.
- **Body para rol `donante` (TAREA-2):**
  ```json
  {
    "email": "ana@mail.com",
    "password": "entre 8 y 72 caracteres",
    "nombre": "Ana",
    "apellido": "Paz",
    "rol": "donante",
    "documento": "35123456",
    "fechaNacimiento": "1995-04-10",
    "sexo": "femenino",
    "grupoSanguineo": "O",
    "factorRh": "positivo",
    "contactoHoraDesde": "09:00",
    "contactoHoraHasta": "18:00"
  }
  ```
  - `documento`, `fechaNacimiento` (edad mínima 16 años) y `sexo` son obligatorios para donantes. El documento se normaliza automáticamente eliminando puntos y guiones.
  - `grupoSanguineo` y `factorRh` son opcionales: si se desconoce el grupo, ambos se omiten o envían como `null` (se completan en la 1ra donación). Si se informa uno, deben enviarse ambos.
  - `contactoHoraDesde` y `contactoHoraHasta` son opcionales: si se informan, deben enviarse ambos en formato `HH:MM` con `desde < hasta`.
- **Body para rol `institucion`:** `{ "email": "...", "password": "...", "nombre": "...", "apellido": "...", "rol": "institucion" }`.
- **201:** `{ "email": "ana@mail.com", "nombre": "Ana", "apellido": "Paz", "rol": "donante", "emailVerificado": false, "mensaje": "..." }`
- Envía un correo con el enlace de activación `APP_URL/?token=<token>` (vence en 24 horas). El token **nunca** viaja en
  la respuesta. Si el correo no se pudo enviar, el registro igual se completa y `mensaje` indica que se pida un enlace nuevo.
- **Email o documento ya registrados:** responde **el mismo 201** que un registro nuevo (sin crear nada), para que no se pueda
  averiguar quién es donante probando datos. El aviso va solo al correo del dueño de la cuenta: si nunca la activó, le llega
  otra vez el enlace de activación; si no, un aviso de que alguien intentó registrarse con sus datos.
- **Errores:** 400 `DATOS_INVALIDOS`.

#### `POST /api/auth/verificar-email` ✅ implementado

- **Rol:** público. Lo llama el front cuando se abre el enlace del correo.
- **Body:** `{ "token": "<token del enlace>" }` (también acepta `?token=...` por query param).
- **200:** `{ "ok": true, "mensaje": "Correo verificado exitosamente. Tu cuenta está activa.", "usuario": { ... } }`
- **Errores:** 400 `DATOS_INVALIDOS`, 400 `TOKEN_INVALIDO` (token vencido, corrupto o ajeno a verificación de email), 404 `NO_ENCONTRADO`.

#### `POST /api/auth/reenviar-verificacion` ✅ implementado

- **Rol:** público. Para cuando el enlace venció o el correo no llegó.
- **Body:** `{ "email": "ana@mail.com" }`
- **200:** `{ "ok": true, "mensaje": "..." }`. Responde lo mismo exista o no la cuenta (no revela qué emails están
  registrados); solo envía un correo si la cuenta existe y todavía no está verificada.
- **Errores:** 400 `DATOS_INVALIDOS`.

#### `POST /api/auth/login` ✅ implementado

- **Rol:** público.
- **Body:** `{ "email": "ana@mail.com", "password": "..." }`
- **200:** `{ "token": "eyJ...", "usuario": { "idUsuario": "<uuid>", "email": "ana@mail.com", "nombre": "Ana", "apellido": "Paz", "rol": "donante" } }`
- **Errores:** 401 `CREDENCIALES_INVALIDAS` (mismo mensaje si falla email o contraseña), 403 `EMAIL_NO_VERIFICADO` (si aún no validó su correo), 403 `CUENTA_INACTIVA`.

#### `GET /api/auth/me` ✅ implementado

- **Rol:** cualquier usuario autenticado.
- **200:** el mismo objeto `usuario` que devuelve el login.
- **Errores:** 401 `NO_AUTENTICADO` / `TOKEN_INVALIDO`, 404 `NO_ENCONTRADO`.

#### `GET /api/donantes/perfil` ✅ implementado

- **Rol:** `donante` autenticado.
- **200:**
  ```json
  {
    "idDonante": "<uuid>",
    "idUsuario": "<uuid>",
    "nombre": "Ana",
    "apellido": "Paz",
    "email": "ana@mail.com",
    "documento": "35123456",
    "fechaNacimiento": "1995-04-10",
    "sexo": "femenino",
    "grupoSanguineo": "O",
    "factorRh": "positivo",
    "grupoVerificado": false,
    "contactoHoraDesde": "09:00",
    "contactoHoraHasta": "18:00",
    "alertasPausadasHasta": null
  }
  ```
  - `grupoVerificado`: `true` si el grupo lo determinó un laboratorio en una donación; `false` si lo declaró el donante
    (o no lo sabe: `grupoSanguineo` en `null`). En cada donación el laboratorio determina el grupo, y ese reemplaza al
    declarado.
- **Errores:** 401 `NO_AUTENTICADO`, 403 `SIN_PERMISO`, 404 `NO_ENCONTRADO`.

#### `PATCH /api/donantes/perfil` ✅ implementado

- **Rol:** `donante` autenticado.
- **Body (campos opcionales):**
  ```json
  {
    "contactoHoraDesde": "14:00",
    "contactoHoraHasta": "20:00",
    "alertasPausadasHasta": "2026-11-15"
  }
  ```
  - `contactoHoraDesde` y `contactoHoraHasta`: formato `"HH:MM"`. Si se envían, deben indicarse ambos con `desde < hasta`, o ambos en `null` para desconfigurar.
  - `alertasPausadasHasta`: fecha `"YYYY-MM-DD"` presente o futura para pausar alertas, o `null` para reanudarlas de inmediato.
  - `grupoSanguineo` y `factorRh` (juntos): declara el grupo, o corrige el declarado, mientras ningún laboratorio lo
    haya verificado. Si ya está verificado: 409 `CONFLICTO`.
- **200:** el perfil actualizado con la misma estructura que en `GET /api/donantes/perfil`.
- **Errores:** 400 `DATOS_INVALIDOS`, 401 `NO_AUTENTICADO`, 403 `SIN_PERMISO`, 404 `NO_ENCONTRADO`.

#### `GET /api/donantes/carne` ✅ implementado (TAREA-18)

Los datos de "Mi carné" (carné digital del donante).

- **Rol:** `donante` autenticado.
- **200:**
  ```json
  {
    "idUsuario": "<uuid>",
    "nombre": "Ana",
    "apellido": "Paz",
    "grupoSanguineo": "O",
    "factorRh": "negativo",
    "totalDonaciones": 2,
    "habilitado": false,
    "aptoDesde": "2027-01-19",
    "motivo": "Donó sangre el 24/11/2026. Entre una donación y otra tienen que pasar al menos 2 meses.",
    "proximoTurno": {
      "idTurno": "<uuid>",
      "codigoQr": "9f86d081884c7d659a2feaa0c55ad015",
      "fecha": "2026-11-26",
      "horaInicio": "08:00",
      "horaFin": "12:00",
      "institucion": { "nombre": "Hospital Central", "direccion": "Av. Argentina 1400" }
    }
  }
  ```
  - `totalDonaciones` cuenta solo las `realizada` (si lo rechazó el control médico, no donó).
  - `habilitado`, `aptoDesde` y `motivo` salen de `obtenerHabilitacion()` (TAREA-3), igual que en el historial.
  - `proximoTurno` es el turno `reservado` más próximo de hoy en adelante, o `null` si no tiene. `codigoQr` es
    `turno.codigo_qr`: 32 caracteres hexadecimales al azar, uno distinto en cada turno (al reprogramar se mantiene,
    porque es el mismo turno). El QR lleva solo ese código: el front lo dibuja y lo lee el hospital con
    `GET /api/turnos/qr/:codigo`.
  - No trae datos sensibles (ni documento, ni fecha de nacimiento, ni email).
- **Sin conexión:** el front guarda la respuesta en el navegador con una clave por usuario (`donavida_carne_<idUsuario>`)
  y la muestra si no hay conexión; al cerrar sesión se borra.
- **Errores:** 401 `NO_AUTENTICADO`, 403 `SIN_PERMISO` (otro rol), 404 `NO_ENCONTRADO` (sin perfil de donante).

#### `GET /api/instituciones/:idInstitucion`

- **Rol:** cualquier usuario autenticado.
- **200:**
  ```json
  {
    "idInstitucion": "<uuid>",
    "nombre": "Hospital Central",
    "direccion": "Av. Argentina 1200, Neuquén",
    "tipo": "hospital",
    "estado": "aprobada",
    "latitud": -38.9516,
    "longitud": -68.0591,
    "intervaloDonacionDias": 56
  }
  ```
- **Errores:** 404 `NO_ENCONTRADO`.
- No incluye `documentacionUrl` ni `motivoRechazo`: son datos internos de la verificación.

#### `GET /api/instituciones?estado=aprobada`

- **Rol:** `institucion`, `admin`.
- **200:** lista de objetos con la misma forma que `GET /api/instituciones/:idInstitucion`.
- C no debe proponer ni aceptar transferencias con instituciones que no estén `aprobada` (una institución dada de
  baja deja de recibir pedidos, func. 1).

#### `GET /api/donantes/elegibles`

- **Rol:** `institucion`.
- **Query:** `grupoSanguineo`, `factorRh`, `componente` (lo que necesita el paciente), `idInstitucion`, `radioKm`.
- **Qué resuelve A:** grupo compatible, `aptoDesde` vencido o nulo sin diferimientos vigentes, alertas no pausadas
  (`alertasPausadasHasta`), sin llegar al tope mensual (`alertasMesActual < topeAlertasMes`) y dentro del radio.
- **200:**
  ```json
  [
    {
      "idDonante": "<uuid>",
      "nombre": "Ana",
      "apellido": "Paz",
      "grupoSanguineo": "O",
      "factorRh": "negativo",
      "distanciaKm": 4.2,
      "motivo": "Grupo compatible (O negativo dona a todos) y habilitada desde 2026-08-01"
    }
  ]
  ```
  `distanciaKm` y `motivo` son calculados. El `motivo` es el que ve el donante en la alerta (func. 9).
- El orden, el recorte por cupo de agenda y la confirmación del hospital los resuelve B (func. 8).

#### `GET /api/donantes/:idDonante/habilitacion` ✅ implementado

¿Puede donar hoy? Un donante está habilitado si respondió el cuestionario y no tiene ningún diferimiento vigente.
Todo lo que impide donar es un `diferimiento`, con `origen` = `cuestionario` (una respuesta), `donacion` (la espera
de 2 meses, o la del tope del año) o `institucion` (el hospital lo marcó no apto). La edad máxima (65 años) no se
guarda: se calcula con la fecha de nacimiento y aparece con `origen` = `requisito`, sin fecha de fin.

- **Rol:** el propio `donante`, o `institucion` (de una institución aprobada).
- **200 para el donante:**
  ```json
  {
    "habilitado": false,
    "aptoDesde": "2026-11-25",
    "motivo": "Donó sangre el 25/09/2026. Entre una donación y otra tienen que pasar al menos 2 meses.",
    "cuestionarioCompleto": true,
    "diferimientos": [
      { "idDiferimiento": "<uuid>", "origen": "donacion", "motivo": "Donó sangre el 25/09/2026. ...", "desde": "2026-09-25", "hasta": "2026-11-25" }
    ]
  }
  ```
  - `aptoDesde` es la fecha de reingreso: el primer día en que puede volver a donar. Es `null` si está habilitado, si
    le falta el cuestionario o si el diferimiento no tiene fecha de fin.
  - `motivo` y `aptoDesde` salen del diferimiento que termina último; `diferimientos` trae todos los vigentes.
  - Sin cuestionario respondido: `habilitado: false`, `cuestionarioCompleto: false` y el motivo lo explica.
- **200 para la institución:** solo `habilitado`, `aptoDesde`, `motivo` y `cuestionarioCompleto`. Las respuestas del
  cuestionario son datos de salud: si el motivo viene de una respuesta, se reemplaza por un texto genérico.
- **Errores:** 403 `SIN_PERMISO` (otro donante, o institución no aprobada), 404 `NO_ENCONTRADO`.

#### _interno_ `estaHabilitado(idDonante)` y `filtroDonantesHabilitados()` ✅ implementado

Exportadas por `api/src/services/habilitacion.js` para la selección de donantes a convocar (func. 8).

- `await estaHabilitado(idDonante)` → `true` o `false` (un donante que no existe da `false`).
- `await obtenerHabilitacion(idDonante)` → el mismo objeto que ve el donante en el endpoint, o `null` si no existe.
- `filtroDonantesHabilitados({ reglaEdad })` → un filtro de Prisma para traer muchos donantes habilitados en una sola
  consulta. Con `reglaEdad` (de `await cargarReglaEdad()`) deja afuera también a los que pasaron la edad máxima:
  ```js
  const { filtroDonantesHabilitados, cargarReglaEdad } = require('../services/habilitacion');
  const reglaEdad = await cargarReglaEdad();
  const candidatos = await prisma.donante.findMany({ where: { ...filtroDonantesHabilitados({ reglaEdad }), grupoSanguineo: 'O' } });
  ```
- `donante.apto_desde` guarda la fecha de reingreso como resumen, pero la fuente de verdad son los diferimientos
  (queda en `null` cuando no hay fecha de fin): para saber si alguien puede donar hay que usar estas funciones.

#### `GET /api/donantes/cuestionario` ✅ implementado

- **Rol:** `donante`.
- **200:**
  ```json
  {
    "ultimaRespuestaEn": "2026-10-05T23:30:00.000Z",
    "preguntas": [
      { "idPregunta": "<uuid>", "codigo": "TATUAJE", "texto": "¿Te hiciste un tatuaje...?", "tipo": "fecha", "puedeCambiar": true, "respuestaAnterior": "no", "hayQueResponder": true },
      { "idPregunta": "<uuid>", "codigo": "ENFERMEDAD_TRANSMISIBLE", "texto": "¿Tenés o tuviste...?", "tipo": "si_no", "puedeCambiar": false, "respuestaAnterior": "no", "hayQueResponder": false }
    ]
  }
  ```
  - `hayQueResponder` es `false` cuando la pregunta ya tiene respuesta y esa respuesta no cambia con el tiempo
    (`pregunta.puede_cambiar = false`): solo se repregunta lo que puede cambiar.
  - Solo trae las preguntas que aplican al sexo del donante (la de embarazo no se le hace a un donante masculino).

#### `POST /api/donantes/cuestionario` ✅ implementado

- **Rol:** `donante`.
- **Body:** `{ "respuestas": [{ "idPregunta": "<uuid>", "valor": "no" }, { "idPregunta": "<uuid>", "valor": "2026-09-05" }] }`,
  con una respuesta por cada pregunta que tenga `hayQueResponder: true`.
  - Preguntas `si_no`: `"si"` o `"no"`.
  - Preguntas `fecha`: la fecha del hecho (`YYYY-MM-DD`, no futura) o `"no"` si no le pasó.
- **Qué hace A:** guarda el cuestionario con todas sus respuestas (las que no se repreguntan conservan la anterior),
  reemplaza los diferimientos de las preguntas respondidas según la regla de cada una y actualiza `aptoDesde`.
- **201:** la habilitación resultante, con la misma forma que `GET /api/donantes/:idDonante/habilitacion`.
- **Errores:** 400 `DATOS_INVALIDOS` (falta una respuesta o tiene un valor inválido; no se guarda nada).

#### _interno_ `obtenerContactoDonante(idDonante)`

- **Devuelve:**
  ```js
  {
    email: 'ana@mail.com',
    avisoPush: true, avisoEmail: true, avisoWhatsapp: false,
    contactoHoraDesde: '09:00', contactoHoraHasta: '20:00',
    suscripcionesPush: [{ endpoint: '...', p256dh: '...', auth: '...' }] // solo las activas
  }
  ```
- Es interno porque las claves de `suscripcion_push` no deben salir de la API.

#### _interno_ `registrarAlertaEnviada(idDonante)`

- Suma 1 a `donante.alertasMesActual`. B la llama cada vez que envía una alerta.
- **Devuelve:** `{ alertasMesActual: 3, topeAlertasMes: 4 }`

> **TAREA-11:** mientras A no implemente estas dos funciones, B lo resuelve en `api/src/services/alertas.js`:
> lee el contacto y las suscripciones del donante, y el tope se calcula **contando las alertas enviadas en el mes**
> (`alerta.enviadaEn`), así no hace falta reiniciar un contador. `alertasMesActual` queda como resumen.

#### `POST /api/donantes/:idDonante/donacion-registrada` ✅ implementado

La llama quien registra la donación (func. 11). También se puede llamar directo a
`registrarDonacion(idDonante, { fecha, grupoSanguineo, factorRh })` de `api/src/services/habilitacion.js`.

- **Rol:** `institucion` (de una institución aprobada).
- **Body:** `{ "fecha": "2026-09-25", "grupoSanguineo": "O", "factorRh": "negativo" }`
  - `fecha` es obligatoria y no puede ser futura.
  - `grupoSanguineo` y `factorRh` son los que determinó el laboratorio en la donación: se envían juntos o se omiten.
    Reemplazan al grupo del donante (lo hubiera declarado o no) y lo dejan verificado (func. 2 y 11).
- **Qué hace A** (reglas del Ministerio de Salud, en `regla_elegibilidad`; no salen de `institucion.intervalo_donacion_dias`):
  - crea el `diferimiento` con origen `donacion` desde `fecha` hasta `fecha` + **2 meses** (regla
    `INTERVALO_SANGRE_ENTERA`, columna `meses_diferimiento`);
  - si con esta llegó al **tope del año** (`maximo_por_anio`: 4 los hombres, 3 las mujeres; con sexo `x`, 3), otro
    diferimiento hasta que la donación más vieja de los últimos 12 meses cumpla un año;
  - actualiza `aptoDesde`. Avisar dos veces la misma fecha no duplica los diferimientos.
- **Requisitos generales** (también en `regla_elegibilidad`): edad de 16 a 65 años (`EDAD_PARA_DONAR`: desde los 66 no
  está habilitado; se calcula con la fecha de nacimiento) y más de 50 kg (pregunta `PESO_MINIMO` del cuestionario).
- **200:** `{ "habilitado": false, "aptoDesde": "2026-11-20" }`
- **Errores:** 400 `DATOS_INVALIDOS`, 403 `SIN_PERMISO`, 404 `NO_ENCONTRADO`.

#### `POST /api/donantes/:idDonante/diferimientos` ✅ implementado

El hospital marca a una persona como no apta por un motivo médico.

- **Rol:** `institucion` (de una institución aprobada).
- **Body:** `{ "motivo": "Hemoglobina baja en el control previo", "desde": "2026-10-05", "hasta": "2026-11-04" }`
  - `motivo` es obligatorio (hasta 500 caracteres) y es lo que va a leer el donante.
  - `desde` es opcional (por defecto, hoy) y no puede ser futura.
  - `hasta` es opcional: es el primer día en que puede volver a donar y tiene que ser futura. Sin `hasta`, el
    diferimiento no tiene fecha de fin.
- **Qué hace A:** crea el `diferimiento` con origen `institucion` (sin regla asociada) y actualiza `aptoDesde`.
- **201:** `{ "idDiferimiento": "<uuid>", "habilitado": false, "aptoDesde": "2026-11-04" }`
- **Errores:** 400 `DATOS_INVALIDOS`, 403 `SIN_PERMISO`, 404 `NO_ENCONTRADO`.

#### `POST /api/asistente/consultas`

- **Rol:** `institucion` para `tipo: "necesidad"`.
- **Body:** `{ "tipo": "necesidad", "textoIngresado": "necesito seis unidades de O negativo para mañana a la mañana" }`
- **201:**
  ```json
  {
    "idConsultaAsistente": "<uuid>",
    "interpretacion": {
      "grupoSanguineo": "O",
      "factorRh": "negativo",
      "componente": null,
      "unidadesSolicitadas": 6,
      "urgencia": "urgente",
      "fechaLimite": "2026-10-06"
    },
    "datosFaltantes": ["componente"]
  }
  ```
  Si falta un dato o es ambiguo queda en `null` y aparece en `datosFaltantes`: B lo pregunta en vez de completarlo (func. 16).
- Cuando el hospital confirma y B publica la necesidad, B llama a
  `PATCH /api/asistente/consultas/:idConsultaAsistente` con `{ "confirmadoPorUsuario": true }`.

### Dominio B — Demanda y agenda

#### `GET /api/donaciones?idDonante=`

- **Rol:** `institucion`, o el propio `donante`.
- **200:**
  ```json
  [
    { "idDonacion": "<uuid>", "fecha": "2026-09-25", "resultado": "realizada", "idInstitucion": "<uuid>", "nombreInstitucion": "Hospital Central" }
  ]
  ```
  `nombreInstitucion` es calculado. Ordenado de la más reciente a la más antigua.

#### `GET /api/turnos/proximo?idDonante=`

- **Rol:** `institucion`, o el propio `donante`.
- **200:**
  ```json
  {
    "idTurno": "<uuid>",
    "estado": "reservado",
    "codigoQr": "<código>",
    "fecha": "2026-10-06",
    "horaInicio": "08:00",
    "horaFin": "08:30",
    "idInstitucion": "<uuid>"
  }
  ```
  `fecha`, `horaInicio`, `horaFin` e `idInstitucion` salen de la `franja_horaria` del turno. Si no tiene turno, responde `null`.

#### `GET /api/necesidades`

- **Rol:** `institucion`, `admin`.
- **Query:** `idInstitucion` (opcional para `admin`), `estado` (ej.: `abierta`).
- **200:**
  ```json
  [
    {
      "idNecesidad": "<uuid>",
      "idInstitucion": "<uuid>",
      "grupoSanguineo": "O",
      "factorRh": "negativo",
      "componente": "globulos_rojos",
      "unidadesSolicitadas": 6,
      "unidadesCubiertas": 2,
      "unidadesFaltantes": 4,
      "urgencia": "urgente",
      "fechaLimite": "2026-10-06",
      "estado": "abierta",
      "creadaEn": "2026-10-05T09:12:00.000Z",
      "cerradaEn": null,
      "cubiertaCon": null,
      "unidadesEnCamino": 1,
      "convocatorias": [
        {
          "idConvocatoria": "<uuid>",
          "estado": "enviada",
          "mantenerAbierta": false,
          "decisionTurnos": null,
          "creadaEn": "2026-10-05T10:00:00.000Z",
          "turnosReservados": 2,
          "agradecidos": 0
        }
      ]
    }
  ]
  ```
  `unidadesFaltantes` es calculado (`unidadesSolicitadas - unidadesCubiertas`).
  `unidadesEnCamino` (TAREA-14): unidades pedidas a otros hospitales en transferencias en curso. Todavía no suman en
  `unidadesCubiertas` (eso pasa al recibirlas), así que no se descuentan de `unidadesFaltantes`.
  `cubiertaCon` (TAREA-13): `donantes`, `transferencia` o `ambas`; se guarda al cubrirse (null si no está cubierta).
  `convocatorias` (TAREA-13): `turnosReservados` cuenta los turnos `reservado` de hoy en adelante; `agradecidos`, las
  alertas que se cancelaron al cubrirse después de haberle llegado al donante.

#### `POST /api/necesidades/:idNecesidad/convocatoria/propuesta` ✅ implementado

Lista sugerida de donantes para una necesidad `abierta` (TAREA-8). **No guarda nada.**

- **Rol:** `institucion` (de una institución aprobada, dueña de la necesidad).
- **Body (opcional):** `{ "radioKm": 20 }` (por defecto 20, máximo 500).
- **Filtros:** grupo y factor compatibles, `filtroDonantesHabilitados()`, alertas no pausadas, sin llegar al tope
  mensual, con algún canal de aviso activado, con ubicación cargada, dentro del radio y sin una alerta previa para
  esta misma necesidad.
- **Orden:** primero grupo exacto, después compatible; dentro de cada uno, el más cercano primero.
- **Cupo:** suma de lugares libres de las `franja_horaria` abiertas de la institución hasta la `fechaLimite`.
  Si la institución todavía no tiene agenda (DV-10), se usan las unidades que faltan (`segun: "unidades_faltantes"`).
  Con agenda, el cupo nunca pasa de lo que falta. Las unidades en transferencias en curso no se cuentan como faltantes (TAREA-14).
- **200:**
  ```json
  {
    "idNecesidad": "<uuid>",
    "radioKm": 20,
    "cupo": { "disponible": 4, "segun": "agenda" },
    "sugeridos": [
      {
        "idDonante": "<uuid>",
        "nombre": "Lucía",
        "apellido": "Gómez",
        "grupoSanguineo": "O",
        "factorRh": "negativo",
        "grupoExacto": true,
        "distanciaKm": 0.3,
        "canal": "push",
        "motivo": "Mismo grupo (O−). Habilitado para donar. A 0.3 km de la institución."
      }
    ],
    "otrosCandidatos": []
  }
  ```
  `sugeridos` son los que entran en el cupo; `otrosCandidatos`, los que el hospital puede agregar a mano.
  `canal`: urgente → primero `push`, normal → primero `email`, siempre uno que el donante tenga activado.
- **Errores:** 400 `DATOS_INVALIDOS` (radio), 404 `NO_ENCONTRADO`, 409 `CONFLICTO` si la necesidad no está `abierta`.

#### `POST /api/necesidades/:idNecesidad/convocatoria` ✅ implementado

El hospital confirma la lista (con los cambios que haya hecho) y se guarda (TAREA-8).

- **Rol:** `institucion`.
- **Body:** `{ "radioKm": 20, "idsDonantes": ["<uuid>", "..."] }`
- **Qué hace B:** vuelve a revisar que cada persona siga siendo candidata y que no se pase del cupo. En una
  transacción crea la `convocatoria` (`estado: enviada`, `radioKm`, `cupoDisponible`, `idUsuarioConfirmador`)
  y una `alerta` `pendiente` por persona, con su `canal`, `motivo` y `distanciaKm`. El envío lo hace DV-9.
- **201:** la convocatoria con sus `alertas` (`idDonante`, `nombre`, `apellido`, `canal`, `motivo`, `distanciaKm`, `estado`).
- **Errores:** 400 `DATOS_INVALIDOS` (lista vacía, ids inválidos o repetidos), 404 `NO_ENCONTRADO`,
  409 `CONFLICTO` (necesidad no abierta, más personas que el cupo o alguien que ya no se puede convocar).

#### _interno_ `sumarCobertura(idNecesidad, unidades, db)` y `cerrarSiCubierta(idNecesidad, db)` ✅ implementado

Reemplazan al `PATCH /api/necesidades/:idNecesidad/cobertura` que estaba acordado: quien suma los llama dentro de su
propia transacción, sin una llamada HTTP de la API a sí misma. Están en `api/src/services/cierreNecesidad.js`.
Los usan la recepción de una transferencia (TAREA-12), el registro de la donación (DV-11) y la corrección de la
cantidad pedida (`PATCH /api/necesidades/:id`, si queda igual a lo cubierto).

- `sumarCobertura`: suma `unidades` a `unidadesCubiertas` solo si la necesidad sigue `abierta` (suma atómica), sin
  pasarse de `unidadesSolicitadas`, y llama a `cerrarSiCubierta`. Si ya no está abierta no suma nada (las unidades
  igual entran al stock). Devuelve la necesidad como quedó.
- `cerrarSiCubierta`: si la necesidad sigue `abierta` y ya tiene todo lo que pidió, la pasa a `cubierta`, completa
  `cerradaEn` y `cubiertaCon` (TAREA-13), y cierra sus convocatorias `enviada` salvo las que tienen `mantenerAbierta`.
  El cambio es condicional: aunque se llame dos veces, se cierra una sola. Devuelve `true` si la cerró.
- `db` (opcional): la transacción de quien llama.

#### Cierre de la necesidad y agradecimiento (TAREA-13, DV-14) ✅ implementado

Cuando la necesidad se cubre, `cerrarSiCubierta` cierra la convocatoria y, **después de guardar**, quien la llamó
llama a `enviarAgradecimientos(idNecesidad)` (también en `cierreNecesidad.js`):

- **A quiénes:** las alertas de las convocatorias cerradas de una necesidad `cubierta` que estaban `enviada` (no
  respondió) o `aceptada` sin turno (aceptó pero no llegó a reservar). Pasan a `cancelada` y se devuelven en una sola
  operación (`updateManyAndReturn`): un donante no recibe el agradecimiento dos veces, aunque haya dos cierres a la vez.
  Las `pendiente` (nunca salieron) se cancelan sin mandar nada.
- **Por su canal:** `push` si ese fue su canal (si no llega, correo de respaldo si lo tiene activado); `email` por correo.
- Los que tienen turno no lo reciben: con ellos decide el hospital (ver abajo). Cerrar a mano o por vencimiento no
  agradece (el issue habla solo de "cubierta").

`POST /api/convocatorias/:idConvocatoria/mantener-abierta`
- **Rol:** `institucion` (aprobada, dueña de la necesidad). **Body:** `{ "mantener": true | false }`.
- Con la necesidad `abierta`: queda marcado y, al cubrirse, esa convocatoria **no** se cierra (para reponer stock):
  los donantes pueden seguir aceptando y reservando turno hasta la fecha límite.
- Con la necesidad `cubierta` y la convocatoria todavía abierta: `false` la cierra en ese momento y se agradece.
- **200:** `{ idConvocatoria, estado, mantenerAbierta, decisionTurnos, creadaEn, turnosReservados, agradecidos }`.
- **Errores:** 400 `DATOS_INVALIDOS`, 404 `NO_ENCONTRADO`, 409 `CONFLICTO` (convocatoria ya cerrada, o necesidad
  cerrada a mano o vencida).

`PATCH /api/convocatorias/:idConvocatoria/turnos`
- **Rol:** `institucion`. **Body:** `{ "accion": "mantener" | "reprogramar" }`.
- Una sola vez, con la necesidad `cubierta`, la convocatoria cerrada y al menos un turno `reservado` de hoy en adelante.
  - `mantener`: vienen el día que eligieron (su donación va al stock). No se manda nada.
  - `reprogramar`: se les avisa por su canal para que elijan otro día. El turno sigue reservado hasta que lo cambien,
    y `PATCH /api/turnos/:idTurno` deja elegir cualquier fecha (sin el límite de la necesidad).
- **200:** la convocatoria (como arriba) con `decisionTurnos` y `avisados`.
- **Errores:** 400, 404, 409 (necesidad no cubierta, convocatoria mantenida abierta, ya se decidió o nadie con turno).

#### `GET /api/estadisticas/convocatorias` ✅ implementado (TAREA-19)

- **Rol:** `institucion` aprobada (ve las suyas, aunque mande `idInstitucion`) o `admin` (toda la red, o una
  institución con `idInstitucion`).
- **Query (todos opcionales):** `desde` y `hasta` (`YYYY-MM-DD`; por defecto los últimos 90 días), `grupoSanguineo`,
  `factorRh`, `idInstitucion` (solo `admin`).
- **Qué cuenta:** las necesidades **publicadas** en el período (hora de Argentina), sus alertas que le llegaron al
  donante (`enviadaEn` no nulo) y las unidades que se **vencieron** en el período (movimientos `vencimiento` de
  TAREA-7, por `idInstitucionOrigen`). Solo lee.
- **200:**
  ```json
  {
    "alcance": "institucion",
    "periodo": { "desde": "2026-08-22", "hasta": "2026-11-19" },
    "filtros": { "grupoSanguineo": null, "factorRh": null },
    "necesidades": { "publicadas": 20, "cubiertas": 17, "porcentajeCubiertas": 85, "vencidasSinCubrir": 2, "cerradasAMano": 1, "abiertas": 0 },
    "tiempoHastaCubrir": { "horasPromedio": 30.5, "horasMinimo": 4, "horasMaximo": 96 },
    "cubiertasCon": { "donantes": 11, "transferencia": 4, "ambas": 2, "sinRegistrar": 0 },
    "donantes": { "convocados": 140, "respondieron": 52, "porcentajeRespondieron": 37, "aceptaron": 40, "fueronAlTurno": 31, "faltaronAlTurno": 6 },
    "unidadesVencidas": { "total": 3, "porGrupo": [{ "grupoSanguineo": "O", "factorRh": "positivo", "cantidad": 2 }] },
    "porMes": [{ "mes": "2026-10", "publicadas": 8, "cubiertas": 7, "vencidas": 1 }]
  }
  ```
  Los porcentajes y `tiempoHastaCubrir` son `null` si no hay datos para calcularlos. `sinRegistrar`: cubiertas antes
  de que TAREA-13 guardara `cubierta_con`. `porMes` trae todos los meses del
  período, también los que quedaron en cero.
- **Errores:** 400 `DATOS_INVALIDOS` (fechas, grupo, factor o `idInstitucion` no válidos), 403 `SIN_PERMISO`.
- **A confirmar con Joaquín:** las vencidas se leen de `movimiento_unidad` (dominio C) en modo lectura; si prefiere,
  se reemplaza por una función suya.

#### Alertas al donante (TAREA-11) ✅ implementado

Al confirmar una convocatoria (`POST /api/necesidades/:idNecesidad/convocatoria`) se mandan las alertas:
`push` a todas las suscripciones activas del donante (si no tiene ninguna, o el push no está configurado, va por
correo si lo tiene activado); `email` por correo. Antes de mandar se revisa el tope del mes y la pausa: si no
corresponde, la alerta queda `cancelada`. La respuesta de la convocatoria trae el `estado` y el `canal` final de cada una.

- `GET /api/alertas/mias` (rol `donante`): sus alertas `enviada`, `aceptada` o `rechazada`, la más nueva primero.
  TAREA-13: también las `cancelada` que le habían llegado (`enviadaEn` no nulo): son las del agradecimiento.
  Cada una trae además `convocatoriaAbierta` (si todavía puede reservar turno) y `decisionTurnos`.
  ```json
  [
    {
      "idAlerta": "<uuid>",
      "estado": "enviada",
      "canal": "email",
      "motivo": "Mismo grupo (O−). Habilitado para donar. A 0.3 km de la institución.",
      "distanciaKm": 0.3,
      "enviadaEn": "2026-10-19T21:30:00.000Z",
      "respondidaEn": null,
      "puedeResponder": true,
      "institucion": { "idInstitucion": "<uuid>", "nombre": "Hospital Central", "direccion": "Av. Argentina 1400" },
      "necesidad": { "grupoSanguineo": "O", "factorRh": "negativo", "componente": "globulos_rojos",
                     "urgencia": "urgente", "fechaLimite": "2026-10-26", "estado": "abierta" }
    }
  ]
  ```
- `POST /api/alertas/:idAlerta/aceptar` y `POST /api/alertas/:idAlerta/rechazar` (rol `donante`): pasan a
  `aceptada` / `rechazada` y completan `respondidaEn`. Aceptar devuelve además `siguientePaso`; con
  `institucion.idInstitucion` el front lleva a reservar turno (TAREA-10).
  **Errores:** 404 si no es suya o no se mandó; 409 si ya respondió o la convocatoria ya no recibe donantes
  (la necesidad no está `abierta` y no se mantuvo abierta, TAREA-13).
- `GET /api/push/clave-publica` (público): `{ "clavePublica": "..." }`, o 503 si faltan las claves VAPID en `api/.env`.
- `POST /api/push/suscripcion` (logueado): body = `suscripcion.toJSON()` del navegador
  (`{ "endpoint": "https://...", "keys": { "p256dh": "...", "auth": "..." } }`). Si ya existía, la reactiva. **201.**

#### Agenda, turnos y donaciones (TAREA-10 y DV-11) ✅ implementado

**Agenda (institución):** `POST /api/franjas` (`fecha`, `horaInicio`, `horaFin`, `cupoTotal`), `GET /api/franjas`
(de hoy en adelante), `PATCH /api/franjas/:id/cerrar`. **Donante:** `GET /api/franjas/disponibles?idInstitucion=`
(abiertas, con lugar y de hoy en adelante). La convocatoria (TAREA-8) toma el cupo libre de estas franjas.

**Donar sin convocatoria (turno espontáneo):** así se dona en Argentina, y es como conoce su grupo quien no lo sabe (a
los que no saben su grupo no se los convoca: el laboratorio lo determina en su primera donación).
- `GET /api/franjas/cercanas` (donante): `{ puedeReservar, desde, motivo, instituciones: [{ idInstitucion, nombre,
  direccion, latitud, longitud, distanciaKm, franjas }] }`. Las franjas libres de las instituciones aprobadas en los
  próximos 30 días **desde que puede donar** (hoy, o cuando termina su espera), del centro más cercano al más lejano.
  `puedeReservar` es `false` sin el cuestionario o con un impedimento sin fecha de fin (`motivo` dice cuál).
- `POST /api/turnos/espontaneos` (donante): `{ idFranjaHoraria }`. Crea un turno sin alerta (`idAlerta: null`). Pide que
  la institución esté aprobada, que no tenga otro turno reservado y que esté habilitado, o que lo vaya a estar ese día.
- El turno espontáneo se reprograma sin fecha límite (pero no antes de que pueda donar) y se cancela sin tocar alertas.
  Al registrar su donación, la unidad va al stock pero no suma a ninguna necesidad, y no cuenta para la tasa de
  presentación (`donaciones / alertas`).

**Turnos:**
- `POST /api/turnos` (donante): `{ idAlerta, idFranjaHoraria }`. La alerta tiene que estar `aceptada`; ocupa un
  lugar en una transacción (una franja llena no se puede reservar).
- `PATCH /api/turnos/:idTurno` (donante): `{ idFranjaHoraria }`. Reprograma el **mismo** turno a otra franja del
  mismo hospital, antes de la fecha límite de la necesidad: ocupa la nueva, libera la vieja y reinicia el recordatorio.
  Si el hospital pidió reprogramar al cubrirse la necesidad (TAREA-13), puede ser cualquier fecha.
- `POST /api/turnos/:idTurno/cancelar` (donante): libera el lugar y la alerta pasa a `rechazada` (sin penalización).
- `GET /api/turnos/proximo` (donante, o institución con `?idDonante=`): trae también `idAlerta` y `espontaneo`; al
  donante, además, `institucion: { idInstitucion, nombre, direccion, latitud, longitud }`.
- `GET /api/turnos?fecha=YYYY-MM-DD` (institución, por defecto hoy): los turnos del día con `espontaneo`, el `donante`
  (`nombre`, `apellido`, `documento`, `grupoSanguineo`, `factorRh`, `grupoVerificado`) y `resultadoDonacion`.
- **Recordatorio:** `api/src/services/recordatorios.js` corre al arrancar y cada hora; manda correo (y push si lo
  tiene activado) a los turnos de **mañana** con la dirección y un link de Google Maps. Usa `turno.recordatorioEnviadoEn`
  para no repetirlo.

**Donaciones (DV-11):**
- `POST /api/donaciones` (institución): `{ idTurno, resultado: "realizada" | "rechazada" | "ausente", componente?,
  grupoSanguineo?, factorRh? }`. Solo turnos `reservado` de hoy o antes.
  - `ausente`: turno `ausente`, sin donación ni penalización.
  - `rechazada` (control médico): se guarda la donación y el turno queda `asistio`; no genera unidad.
  - `realizada`: crea la donación, la unidad con `registrarIngresoUnidad()` (DV-5), suma 1 a `unidadesCubiertas` de la
    necesidad con `sumarCobertura()` (la cierra como `cubierta` si se completa y se agradece, TAREA-13; un turno
    espontáneo no suma a ninguna) y arranca la espera con `registrarDonacion()` (DV-3).
  - El grupo con el que se rotula la unidad es el **del laboratorio**: `grupoSanguineo` y `factorRh` son obligatorios
    salvo que el donante ya lo tenga verificado de otra donación. Un grupo declarado no alcanza.
  - **201:** `{ idTurno, estadoTurno, donacion, unidad: { codigo, componente, fechaVencimiento }, aptoDesde, grupo }`.
    `grupo: { grupoSanguineo, factorRh, corregido, anterior }`: `corregido` es `true` si el donante había declarado
    otro (`anterior`).
- `GET /api/donaciones/mias` (donante): `{ habilitado, aptoDesde, motivo, totalDonaciones, donaciones: [{ fecha,
  resultado, institucion: { nombre, direccion }, grupoSanguineo, factorRh }] }` (el grupo que determinó el laboratorio
  en esa donación).
- **Sin conexión:** el front guarda el próximo turno y el historial en el navegador, y el service worker guarda la app.

#### `GET /api/turnos/qr/:codigo` ✅ implementado (TAREA-18)

El hospital escanea el carné del donante y ve su ficha y su turno de hoy, listo para registrar la donación con
`POST /api/donaciones`. En el front, "Agenda y turnos" → "Escanear carné": se lee con un lector de códigos USB
o el teclado (campo + Enter), pegando o eligiendo una imagen del QR, o con la cámara de la computadora.

- **Rol:** `institucion` (aprobada).
- `:codigo` acepta mayúsculas y espacios (como lo escribe un lector USB o se copia del carné): se normaliza antes de buscar.
- **200:** el turno con la misma forma que cada ítem de `GET /api/turnos?fecha=`, y además `donante.totalDonaciones`:
  ```json
  {
    "idTurno": "<uuid>",
    "estado": "reservado",
    "codigoQr": "9f86d081884c7d659a2feaa0c55ad015",
    "fecha": "2026-11-26",
    "horaInicio": "08:00",
    "horaFin": "12:00",
    "idInstitucion": "<uuid>",
    "idAlerta": "<uuid>",
    "donante": { "idDonante": "<uuid>", "nombre": "Ana", "apellido": "Paz", "documento": "35123456",
                 "grupoSanguineo": "O", "factorRh": "negativo", "totalDonaciones": 2 },
    "resultadoDonacion": null
  }
  ```
- **Errores (con el motivo en `mensaje`):**
  - 400 `DATOS_INVALIDOS`: "Este QR no es de un carné de DonaVida" (no son 32 caracteres hexadecimales).
  - 403 `SIN_PERMISO`: "Tu institución no está aprobada" / "Este turno es en otra institución".
  - 404 `NO_ENCONTRADO`: "Este QR no corresponde a ningún turno".
  - 409 `CONFLICTO`: "QR vencido: el turno era el lunes 23/11" (pasó la fecha sin registrarse), "Este QR ya se usó: el turno
    del martes 24/11 ya quedó registrado", "El donante canceló este turno" o "El turno es el miércoles 25/11: se registra ese día".

#### `GET /api/donaciones/:idDonacion/comprobante` ✅ implementado (TAREA-18)

- **Rol:** `donante`, solo de sus propias donaciones.
- **200:** el comprobante en PDF (`Content-Type: application/pdf`, se descarga como
  `comprobante-donacion-YYYY-MM-DD.pdf`). Lleva nombre y apellido, DNI, fecha, lugar, el grupo confirmado (si se
  confirmó) y el `idDonacion` como código del comprobante. Lo arma `api/src/services/comprobante.js` con `pdfkit`.
- **Errores:** 400 `DATOS_INVALIDOS` (id inválido), 403 `SIN_PERMISO` (otro rol), 404 `NO_ENCONTRADO` (no existe o
  es de otro donante: mismo mensaje), 409 `CONFLICTO` ("Solo hay comprobante de las donaciones realizadas": si lo
  rechazó el control médico no hubo donación).
- En el front, cada donación `realizada` del historial ("Mis donaciones") tiene "Descargar comprobante (PDF)".

### Dominio C — Inventario y red

#### `GET /api/necesidades/:idNecesidad/cobertura` ✅ implementado

Reemplaza a `GET /api/inventario/disponibilidad-red`: busca cobertura para una necesidad antes de convocar (TAREA-14).

- **Rol:** `institucion`, dueña de la necesidad. La necesidad debe estar `abierta` y dentro de su fecha límite.
- **Qué resuelve:** solo lee, no modifica nada. Toma unidades `disponible`, no vencidas, del mismo componente y de grupo
  compatible, de instituciones `aprobada` distintas de la que pide, que no estén pedidas en otra transferencia en curso.
  Cada institución presta lo que supera su
  `stock_minimo` (por grupo, factor y componente; sin mínimo cargado puede prestar todo), empezando por lo que vence antes.
- **200** (ordenado por distancia y por días restantes):
  ```json
  {
    "idNecesidad": "<uuid>",
    "unidadesFaltantes": 3,
    "enCamino": 1,
    "cubiertasEnRed": 2,
    "faltanConvocar": 1,
    "opciones": [
      {
        "idInstitucion": "<uuid>",
        "nombre": "Banco de Sangre Regional",
        "distanciaKm": 6.1,
        "sugeridas": 2,
        "unidades": [
          { "idUnidadSangre": "<uuid>", "codigo": "U-000210", "grupoSanguineo": "O", "factorRh": "negativo", "fechaVencimiento": "2026-10-03", "diasRestantes": 5 }
        ]
      }
    ]
  }
  ```
  `unidadesFaltantes` ya descuenta `enCamino` (unidades en transferencias con `transferencia_item.activo`). Las primeras
  `sugeridas` unidades de cada opción son las que alcanzan para cubrir lo que falta. Sin cobertura, `opciones` es `[]`.
- **Errores:** 404 `NO_ENCONTRADO`, 409 `CONFLICTO` si la necesidad no está `abierta` o pasó su fecha límite.

#### `POST /api/necesidades/:idNecesidad/cobertura/aceptar` ✅ implementado

El hospital acepta la propuesta, o una parte (TAREA-14).

- **Rol:** `institucion`, dueña de la necesidad (abierta y en fecha).
- **Body:** `{ "idsUnidadSangre": ["<uuid>", "..."] }` (de 1 a 50, sin repetir).
- **Qué hace B:** vuelve a buscar la cobertura y revisa que cada unidad siga en las opciones (no se usó, no venció, no la
  pidió otro hospital y el que presta no queda por debajo de su mínimo) y que no se pidan más de las que faltan.
  Después crea una transferencia por cada hospital que presta con `pedirTransferencia` (TAREA-12), ligada a la
  necesidad. Cada hospital responde la suya; lo que no se cubra se convoca después, porque el cupo descuenta lo que
  viene en camino.
- **201:** `{ "idNecesidad": "<uuid>", "unidadesPedidas": 3, "transferencias": [ <transferencia>, ... ] }` (forma de abajo).
- **Errores:** 400 `DATOS_INVALIDOS`, 404 `NO_ENCONTRADO`, 409 `CONFLICTO` (necesidad no abierta o vencida, más unidades
  de las que faltan, o alguna que ya no se puede pedir). Si una transferencia falla después de crear otras, responde el
  error de la que falló y además `transferencias` con las que sí se pidieron.

#### Transferencias entre instituciones ✅ implementado (TAREA-12)

```
Transferencia:  pendiente ──aceptar──► aceptada ──recibir──► recibida
                    ├──rechazar (con motivo)──► rechazada
                    └──vence el plazo (24 h)──► expirada
Unidades:       disponible ──(al aceptar)──► reservada ──(al recibir)──► disponible en la institución que pidió
```

- **Rol:** `institucion`, de una institución `aprobada` (si no, 403). La institución sale del usuario autenticado.
- Mientras la transferencia está en curso (`pendiente` o `aceptada`), cada unidad tiene su `transferencia_item` con
  `activo = true`: la base no deja que la misma unidad esté en dos transferencias en curso.
- Las unidades se reservan recién cuando la que presta **acepta**, y pasan de institución cuando la que pidió confirma la
  recepción. Una unidad vencida no se puede pedir ni aceptar.
- Todos los cambios de estado son condicionales y van en una transacción: si dos personas aceptan a la vez, una recibe 409.
- Si no se responde antes de `plazoRespuesta`, una tarea automática (al arrancar la API y cada hora; no corre en los
  tests) la pasa a `expirada`: sus unidades dejan de estar en curso, vuelven a contar como faltantes y el hospital
  convoca donantes por ellas.

**`POST /api/transferencias`** — pedir.
- **Body:** `{ "idInstitucionProveedora": "<uuid>", "idsUnidadSangre": ["<uuid>", "<uuid>"], "idNecesidad": "<uuid>" }`.
  `idNecesidad` es opcional: sin ella es un pedido a mano. Entre 1 y 50 unidades, sin repetir.
- **Valida:** la proveedora está aprobada y no es la propia; las unidades son de ella, `disponible` y no vencidas, y no
  están en otra transferencia en curso. Con necesidad: es propia, está `abierta` y en fecha, las unidades le sirven
  (mismo componente, grupo compatible) y no se piden más de las que faltan (contando las que ya vienen en camino).
- **201:** la transferencia (forma de abajo), `pendiente`, con 24 horas de plazo.
- **Errores:** 400 `DATOS_INVALIDOS`, 404 `NO_ENCONTRADO` (proveedora, unidad o necesidad), 409 `CONFLICTO`.

**`POST /api/transferencias/:idTransferencia/aceptar`** — la que presta acepta: reserva todas las unidades en una sola
operación y deja un `movimiento_unidad` de `reserva` por unidad. Si alguna ya no está disponible (se usó o venció), no se
reserva ninguna (409). 403 si lo intenta la que pidió; 409 si no está `pendiente` o venció el plazo.

**`POST /api/transferencias/:idTransferencia/rechazar`** — la que presta rechaza. **Body:** `{ "motivoRechazo": "..." }`,
obligatorio (hasta 500 caracteres). Las unidades nunca se reservaron, así que no cambian.

**`POST /api/transferencias/:idTransferencia/recibir`** — la que pidió confirma la recepción: las unidades pasan a su
institución como `disponible` y queda un `movimiento_unidad` de `transferencia` por unidad (origen y destino). Si está
ligada a una necesidad, llama a `sumarCobertura`. Una unidad que venció en el camino llega igual y la tarea de
vencimiento (TAREA-7) la marca como vencida en su destino.

**`GET /api/transferencias?direccion=enviadas|recibidas`** — historial de la institución (sin filtro, las dos).

**`GET /api/transferencias/unidades-disponibles?grupoSanguineo=O&factorRh=negativo&componente=globulos_rojos`** — para
pedir a mano: las unidades disponibles y no vencidas de otras instituciones aprobadas que no están en otra transferencia
en curso, agrupadas por institución (la más cercana primero; dentro de cada una, lo que vence antes).

- **Forma de una transferencia** (`direccion` es relativa a quien mira):
  ```json
  {
    "idTransferencia": "<uuid>",
    "estado": "aceptada",
    "direccion": "enviada",
    "institucionSolicitante": { "idInstitucion": "<uuid>", "nombre": "Hospital Central" },
    "institucionProveedora": { "idInstitucion": "<uuid>", "nombre": "Banco Regional" },
    "necesidad": { "idNecesidad": "<uuid>", "grupoSanguineo": "O", "factorRh": "negativo", "componente": "globulos_rojos", "unidadesSolicitadas": 2, "unidadesCubiertas": 0, "estado": "abierta" },
    "unidades": [{ "idUnidadSangre": "<uuid>", "codigo": "U-7K3M9QX2RD", "grupoSanguineo": "O", "factorRh": "negativo", "componente": "globulos_rojos", "fechaVencimiento": "2026-11-20", "estado": "reservada" }],
    "motivoRechazo": null,
    "plazoRespuesta": "2026-11-09T18:50:00.000Z",
    "creadaEn": "2026-11-08T18:50:00.000Z",
    "recibidaEn": null
  }
  ```
  `necesidad` es `null` en un pedido a mano.

#### `POST /api/panel/planificacion` ✅ implementado (TAREA-16)

Proyección de los próximos 6 meses por escenarios: cuánto se va a usar, cuánto llega por otras fuentes, cuántas
donaciones hay que conseguir con DonaVida, a cuántas personas convocar, qué se perdería por vencimiento y cuánto cuesta.
No es un modelo entrenado: es una fórmula a la vista (`api/src/services/planificacion.js`) con los datos del sistema y los
supuestos del planificador. No guarda nada.

- **Rol:** `institucion` aprobada (la suya; si no está aprobada, 403 `SIN_PERMISO`) o `admin` (la red completa).
- **Body (todo opcional):**
  ```json
  {
    "componente": "globulos_rojos",
    "grupoSanguineo": "O", "factorRh": "negativo",
    "supuestos": {
      "crecimientoMensual": 0.02,
      "escenarioDemanda": 0.1,
      "bajas": { "2027-01": 0.2 },
      "refuerzos": { "2027-03": 0.3 },
      "demandaPorMes": { "2027-02": 0.25 },
      "tasaVencimiento": 0.05,
      "tasaPresentacion": 0.4
    }
  }
  ```
  - Los porcentajes van como fracción (`0.2` = 20 %). Sin grupo, se proyectan todos y se suman.
  - Límites: `crecimientoMensual` de −0.2 a 0.2; `escenarioDemanda` (la demanda en todos los meses) de −0.5 a 1.
  - Por mes (`{ "YYYY-MM": fracción }`, un 0 no cambia nada): `bajas` (menos donantes) de 0 a 0.8; `refuerzos` (más
    donantes: una campaña, una colecta) de 0 a 1; `demandaPorMes` (la demanda de ese mes) de −0.5 a 1.
  - `tasaVencimiento` de 0 a 0.5 y `tasaPresentacion` (de los convocados, qué parte dona) de 0.05 a 1: sin ellas, se
    usan las del sistema.
  - Cada mes: demanda = (1 + crecimiento)^meses × (1 + escenarioDemanda) × (1 + demandaPorMes); donantes = (1 − baja) ×
    (1 + refuerzo), que multiplica lo que llega por otras fuentes y la tasa de presentación (como mucho 1).
  - La proyección no estima costos en pesos: todo queda en unidades y personas.
- **De dónde salen los datos:**
  - **Del cuadro de stock contra demanda (TAREA-15):**
    - los usos de los últimos 30 días (`usados`);
    - el stock que se llega a usar y el que se vencería sin usarse;
    - la tasa de presentación (donaciones / alertas en 90 días, o 0.5 como supuesto).
  - **Otras fuentes:** lo que entró en los últimos 30 días sin una donación de DonaVida: unidades cargadas a mano
    (colectas, reposición de familiares, el centro regional) y transferencias recibidas. Para la red, solo lo cargado a mano.
  - **Tasa de vencimiento:** unidades vencidas / unidades que entraron (ingresos y transferencias recibidas; para la red,
    solo ingresos) en 90 días. Con menos de 20 unidades, un supuesto: 5 % en glóbulos rojos y 15 % en plaquetas.
- **La cuenta, para cada mes** (el primero, desde hoy hasta fin de mes):
  ```
  consumo       = usados ÷ 30 × días del mes × (1 + crecimiento)^(meses desde hoy) × (1 + escenario)
  aRecibir      = consumo ÷ (1 − tasa de vencimiento)
  perdidas      = aRecibir × tasa de vencimiento (+ el primer mes, el stock que se vence sin usarse)
  otrasFuentes  = otras fuentes en 30 días ÷ 30 × días del mes × (1 − baja del mes)
  donaciones    = aRecibir − otrasFuentes − stock útil (solo el primer mes), nunca menos de 0
  aConvocar     = donaciones ÷ (tasa de presentación × (1 − baja del mes)), para arriba
  ```
  Se calcula por grupo, se redondea por grupo y se suma: lo que sobra de un grupo no cubre lo que falta de otro. El
  crecimiento de la demanda lo cubre DonaVida (las otras fuentes siguen al ritmo de hoy).
- **200:**
  ```json
  {
    "componente": "globulos_rojos",
    "alcance": "institucion",
    "grupo": null,
    "base": {
      "diasConsumo": 30,
      "usados": 86,
      "otrasFuentes": 78,
      "tasaPresentacion": { "tasa": 0.297, "segun": "historial", "alertas": 185, "donaciones": 55 },
      "tasaVencimiento": { "tasa": 0.025, "segun": "historial", "entradas": 275, "vencidas": 7 },
      "grupos": [{ "grupoSanguineo": "O", "factorRh": "negativo", "usados": 6, "otrasFuentes": 7, "disponible": 1, "utiles": 1, "seVencenSinUsar": 0 }]
    },
    "supuestos": { "crecimientoMensual": 0, "escenarioDemanda": 0, "bajas": {}, "tasaVencimiento": null },
    "periodos": [
      {
        "numero": 1, "mes": "2026-12", "nombreMes": "diciembre", "desde": "2026-12-06", "hasta": "2026-12-31", "dias": 26,
        "baja": 0, "tasaPresentacion": 0.297,
        "consumo": 75, "aRecibir": 78, "otrasFuentes": 68, "donaciones": 0, "perdidas": 4, "aConvocar": 0,
        "stockQueSeVence": 2,
        "grupos": [{ "grupoSanguineo": "O", "factorRh": "negativo", "consumo": 5, "aRecibir": 5, "otrasFuentes": 6, "donaciones": 0, "perdidas": 0, "aConvocar": 0 }]
      }
    ],
    "total": { "consumo": 506, "aRecibir": 519, "otrasFuentes": 460, "donaciones": 60, "perdidas": 14, "aConvocar": 215 },
    "resumen": ["En los próximos 6 meses se usarían unas 506 unidades de glóbulos rojos. Por colectas, reposición y transferencias llegarían unas 460. Con DonaVida hay que conseguir unas 60 donaciones: convocar a unas 215 personas."]
  }
  ```
  `tasaVencimiento.segun` es `historial`, `supuesto` o `planificador` (si la mandó). `resumen` son frases armadas con
  reglas a partir de los números (sin IA). La respuesta trae además `"ia": { "disponible": true }` si el servidor tiene
  configurado el asistente con IA (abajo).
- **Errores:** 400 `DATOS_INVALIDOS` (componente, grupo o supuestos no válidos), 403 `SIN_PERMISO`.

#### Asistente con IA de la planificación ✅ implementado (TAREA-16)

La IA hace dos cosas y ninguna es calcular: traduce un escenario escrito por el planificador a supuestos, y redacta
recomendaciones a partir de la proyección ya calculada (`api/src/services/asistentePlanificacion.js`).

- **Modelo:** Claude Opus 5.5 (`claude-opus-5-5`), por la API de Anthropic.
  - Usa salida estructurada (un JSON con esquema fijo) y esfuerzo bajo.
  - Tiene activado el respaldo del servidor: si el modelo declina por sus filtros de seguridad, la API reintenta con otro.
  - Se configura con `ANTHROPIC_API_KEY` en `api/.env` y, opcional, `IA_MODELO`.
  - A la IA solo le llegan el texto del planificador y la proyección: ningún dato personal.
- **Controles, en el código:**
  - lo interpretado pasa por las mismas reglas que la carga a mano;
  - si el análisis trae un número que no está en la proyección, se descarta;
  - hay un tope de 30 pedidos por hora por usuario.
- **Rol:** el mismo que `POST /api/panel/planificacion`.

`POST /api/panel/planificacion/escenario`
- **Body:** `{ "texto": "¿y si en enero vienen un 20 % menos de donantes?", "supuestos": { ...los actuales },
  "componente": "globulos_rojos", "grupoSanguineo", "factorRh" }` (texto de 3 a 500 caracteres; lo demás, como en
  `POST /api/panel/planificacion`).
- **Qué entiende:** una lista de cambios generales, cada uno de un tipo (`demanda`, `crecimiento`, `donantes`,
  `vencimiento`, `presentacion`), con su valor y sus meses (ninguno = todos). Traduce el calendario a los meses de la
  proyección (el verano, las vacaciones de invierno, "los próximos 3 meses"). Si falta una cantidad, pregunta en vez
  de inventarla. "Sacá lo de enero" vuelve ese supuesto a 0.
- **No aplica nada:** devuelve qué entendió y su efecto, para que el planificador confirme.
  ```json
  {
    "origen": "ia",
    "modelo": "claude-opus-5-5",
    "explicacion": "Entendí que en enero vienen un 20 % menos de donantes.",
    "cambios": [{ "texto": "Enero: un 20 % menos de donantes", "fragmento": "en enero vienen un 20 % menos" }],
    "preguntas": [],
    "noEntendido": [],
    "vista": null,
    "supuestos": { "crecimientoMensual": 0, "escenarioDemanda": 0, "bajas": { "2027-01": 0.2 }, "refuerzos": {}, "demandaPorMes": {}, "tasaVencimiento": null, "tasaPresentacion": null },
    "impacto": {
      "antes":   { "consumo": 494, "donaciones": 42, "aConvocar": 72, "perdidas": 19, "mesQueMasPide": { "mes": "2027-01", "nombreMes": "enero", "aConvocar": 16 } },
      "despues": { "consumo": 494, "donaciones": 61, "aConvocar": 118, "perdidas": 19, "mesQueMasPide": { "mes": "2027-01", "nombreMes": "enero", "aConvocar": 62 } }
    }
  }
  ```
  - `fragmento`: las palabras del planificador de las que sale cada cambio.
  - `preguntas`: lo que le falta saber (una cantidad que no dijo). `noEntendido`: lo que no se puede cargar (plata, una
    institución en particular, un mes fuera de la proyección, algo fuera de rango), con el motivo.
  - `vista`: si nombró un componente o un grupo (`{ componente, grupo: { grupoSanguineo, factorRh } }`), o `null`.
  - `supuestos`: los actuales con los cambios ya validados.
  - `impacto`: la misma cuenta con los supuestos de hoy y con los del escenario (sobre la vista que corresponde), o
    `null` si no hay cambios. *(Los números del ejemplo son ilustrativos.)*
- **Errores:**
  - 400 `DATOS_INVALIDOS`;
  - 403 `SIN_PERMISO`;
  - 429 `DEMASIADOS_PEDIDOS` (el tope por hora);
  - 502 `ERROR_IA` (la IA falló o no respondió: se cargan los supuestos a mano);
  - 503 `NO_CONFIGURADO` (falta `ANTHROPIC_API_KEY`).

`POST /api/panel/planificacion/analisis`
- **Body:** el mismo que `POST /api/panel/planificacion`. La API vuelve a calcular la proyección (no usa números que
  mande el navegador) y se la pasa a la IA con los montos y porcentajes ya escritos.
- **200:** `{ "origen": "ia", "recomendaciones": ["Conviene empezar a convocar antes de enero de 2027: ..."] }`. Si la IA no
  está configurada, falla, llegó al tope o usa un número que no está en la proyección, responde el resumen con reglas:
  `{ "origen": "reglas", "recomendaciones": [...], "aviso": "La IA usó un número que no está en la proyección: este es el resumen automático" }`.
- **Errores:** 400 `DATOS_INVALIDOS`, 403 `SIN_PERMISO`.

#### `POST /api/unidades` ✅ implementado

- **Rol:** `institucion`, de una institución `aprobada` (si no, 403 `SIN_PERMISO`). La unidad entra a esa institución.
- **Body:** una sola unidad (las unidades se cargan de a una; si llega una lista, 400):
  ```json
  {
    "grupoSanguineo": "O",
    "factorRh": "negativo",
    "componente": "globulos_rojos",
    "fechaExtraccion": "2026-09-25"
  }
  ```
  - `componente`: `globulos_rojos` o `plaquetas`. Sangre entera todavía no: falta definir cuánto dura.
  - `fechaExtraccion` no puede ser futura, y la unidad no puede estar ya vencida.
- **Qué hace C:** genera el `codigo` (`U-` y 10 caracteres, único), calcula `fechaVencimiento` (extracción + 42 días
  para glóbulos rojos, + 5 para plaquetas) y crea la unidad en `disponible` junto con su `movimiento_unidad` de tipo
  `ingreso`, en una transacción.
- **201:**
  ```json
  {
    "idUnidadSangre": "<uuid>",
    "codigo": "U-7K3M9QX2RD",
    "idInstitucion": "<uuid>",
    "idDonacion": null,
    "grupoSanguineo": "O",
    "factorRh": "negativo",
    "componente": "globulos_rojos",
    "fechaExtraccion": "2026-09-25",
    "fechaVencimiento": "2026-11-06",
    "estado": "disponible"
  }
  ```

#### _interno_ `registrarIngresoUnidad(datos, db)` ✅ implementado

Exportada por `api/src/services/unidades.js` para que el registro de la donación (func. 11) cargue solas las unidades
que genera. Hace lo mismo que `POST /api/unidades`, con las mismas validaciones.

- `datos`: `{ idInstitucion, grupoSanguineo, factorRh, componente, fechaExtraccion, idDonacion, idUsuario }`.
  `idDonacion` vincula la unidad con la donación; `idUsuario` es quien la registró (sin él, el movimiento queda
  como hecho por el sistema). Qué donaciones generan unidades y de qué componente lo decide B.
- `db` (opcional): la transacción de quien la llama, para que la donación y sus unidades se guarden juntas.
- Devuelve `{ unidad }` o, si los datos no son válidos, `{ error: "<mensaje>" }` sin crear nada.
  ```js
  const { registrarIngresoUnidad } = require('../services/unidades');
  await prisma.$transaction(async (tx) => {
    const donacion = await tx.donacion.create({ data: { /* ... */ } });
    const { unidad, error } = await registrarIngresoUnidad({
      idInstitucion, idDonacion: donacion.idDonacion, idUsuario,
      grupoSanguineo: 'O', factorRh: 'negativo', componente: 'globulos_rojos', fechaExtraccion: '2026-09-25',
    }, tx);
  });
  ```

## 5. Cómo se cambia un contrato

- Agregar un campo nuevo a una respuesta no rompe a nadie: se puede hacer avisando.
- Quitar o renombrar un campo, o cambiar su tipo, se acuerda antes con quien consume el contrato.
- Todo cambio se hace por pull request, actualizando este documento en el mismo PR.
