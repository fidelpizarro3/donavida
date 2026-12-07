// Base de demo de DonaVida: arma una base APARTE (donavida_demo) con datos de demostración realistas.
//
// Uso, desde api/:  npm run demo:preparar      (después: npm run demo:api, y en web/: npm run demo)
//
// Cada vez que se corre:
//   1. borra y vuelve a crear la base donavida_demo (mismo Postgres de Docker; la base de desarrollo no se toca)
//   2. arma las instituciones, los usuarios y los donantes (todos ficticios, ver mundo.js)
//   3. simula ~6 meses de actividad de la red con las reglas del sistema (simulacion.js) y la guarda
//   4. aplica la habilitación con las funciones de la API: cuestionario, 2 meses entre donaciones y tope del año, no apto
//   5. arma los casos de hoy con las funciones de la API: la urgencia de O− y las transferencias
//   6. comprueba que cada pantalla muestre lo que dice la guía (docs/base-de-demo.md)
// Las fechas son relativas a hoy: conviene correrlo la mañana de la presentación.
const crypto = require('crypto');
const path = require('path');
const { spawnSync } = require('child_process');

const API = path.resolve(__dirname, '../..');
const BASE = 'donavida_demo';
require('dotenv').config({ path: path.join(API, '.env'), quiet: true });

function salir(mensaje) {
  console.error(`\n${mensaje}\n`);
  process.exit(1);
}

// Misma URL que la base de desarrollo, con otra base. Por seguridad, solo contra un Postgres local
function urlDeLaBase(nombre) {
  let url;
  try {
    url = new URL(process.env.DATABASE_URL ?? '');
  } catch {
    salir('Falta DATABASE_URL en api/.env');
  }
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) {
    salir(`Por seguridad solo corre contra un Postgres local, y DATABASE_URL apunta a ${url.hostname}.`);
  }
  url.pathname = `/${nombre}`;
  return url.toString();
}

async function prepararBase() {
  const { PrismaClient } = require('@prisma/client');
  const servidor = new PrismaClient({ datasourceUrl: urlDeLaBase('postgres') });
  try {
    await servidor.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${BASE}" WITH (FORCE)`);
    await servidor.$executeRawUnsafe(`CREATE DATABASE "${BASE}"`);
  } catch (err) {
    salir(`No pude conectarme al Postgres de DonaVida. ¿Está abierto Docker Desktop?\n` +
      `Si hace falta, en la raíz del repo: docker compose up -d\n\n${err.message}`);
  } finally {
    await servidor.$disconnect();
  }
  const migrar = spawnSync('npx prisma migrate deploy', {
    cwd: API, env: { ...process.env, DATABASE_URL: urlDeLaBase(BASE) }, encoding: 'utf8', shell: true,
  });
  if (migrar.status !== 0) salir(`Fallaron las migraciones de ${BASE}:\n${migrar.stdout}\n${migrar.stderr}`);
}

async function main() {
  console.log(`Preparando la base ${BASE}...`);
  await prepararBase();

  // Desde acá, todo contra la base de demo (src/lib/prisma se conecta al cargarse)
  process.env.DATABASE_URL = urlDeLaBase(BASE);
  const bcrypt = require('bcrypt');
  const prisma = require('../../src/lib/prisma');
  const { obtenerFechaHoy } = require('../../src/utils/validaciones');
  const { responderCuestionario, registrarDonacion, marcarNoApto } = require('../../src/services/habilitacion');
  const { pedirTransferencia, aceptarTransferencia } = require('../../src/services/transferencias');
  const M = require('./mundo');
  const { simular, INTERVALO_MESES } = require('./simulacion');
  const { comprobar } = require('./comprobar');

  const hoy = obtenerFechaHoy();
  const ahora = new Date();
  const azar = M.crearAzar();
  const uuid = () => crypto.randomUUID();
  const haceDias = (dias) => M.sumarDias(hoy, -dias);

  // La simulación usa los mismos 2 meses que la regla de la base
  const regla = await prisma.reglaElegibilidad.findUnique({ where: { codigo: 'INTERVALO_SANGRE_ENTERA' } });
  if (regla?.mesesDiferimiento !== INTERVALO_MESES) salir('La regla INTERVALO_SANGRE_ENTERA no es de 2 meses: revisá simulacion.js');

  // ─── Usuarios, instituciones y donantes ──────────────────────────────────────────────────────────────
  console.log('Armando las instituciones y los donantes...');
  const hash = await bcrypt.hash(M.CLAVE, 10);
  const usuarios = [];
  function usuario({ email, nombre, apellido, rol, registro }) {
    const fila = {
      idUsuario: uuid(), email: `${email}${M.DOMINIO}`, passwordHash: hash, nombre, apellido, rol,
      emailVerificado: true, activo: true, creadoEn: M.momento(registro, azar.entero(8, 21), azar.entero(0, 59)),
    };
    usuarios.push(fila);
    return fila;
  }

  const admin = usuario({ ...M.ADMIN, rol: 'admin', registro: haceDias(500) });
  const conUsuarios = (def, registro) => ({
    ...def,
    idInstitucion: uuid(),
    usuarios: def.usuarios.map((u) => ({ ...u, idUsuario: usuario({ ...u, rol: 'institucion', registro }).idUsuario })),
  });
  const instituciones = M.INSTITUCIONES.map((def) => conUsuarios(def, haceDias(azar.entero(240, 420))));
  const pendiente = conUsuarios(M.INSTITUCION_PENDIENTE, haceDias(2));
  const regional = instituciones.find((i) => i.clave === 'regional');

  const minimos = new Map();
  const filasMinimos = [];
  for (const inst of instituciones) {
    for (const m of M.stockMinimoDe(inst)) {
      minimos.set(`${inst.idInstitucion}|${m.componente}|${m.grupoSanguineo}|${m.factorRh}`, m.unidadesMinimas);
      filasMinimos.push({
        idInstitucion: inst.idInstitucion, grupoSanguineo: m.grupoSanguineo, factorRh: m.factorRh,
        componente: m.componente, unidadesMinimas: m.unidadesMinimas,
      });
    }
  }

  const donantes = armarDonantes({ azar, hoy, M, usuario, uuid });

  // ─── Simulación ──────────────────────────────────────────────────────────────────────────────────────
  console.log(`Simulando ${M.DIAS_HISTORIA} días de actividad de la red...`);
  const { filas, registros, noAptos, casos } = simular({ azar, hoy, ahora, instituciones, donantes, minimos });

  // ─── A la base ───────────────────────────────────────────────────────────────────────────────────────
  console.log('Guardando...');
  const insertar = async (modelo, lista) => {
    for (let i = 0; i < lista.length; i += 1000) await prisma[modelo].createMany({ data: lista.slice(i, i + 1000) });
  };
  await insertar('usuario', usuarios);
  await insertar('institucion', [...instituciones, pendiente].map((i) => ({
    idInstitucion: i.idInstitucion, nombre: i.nombre, direccion: i.direccion, tipo: i.tipo,
    estado: i === pendiente ? 'pendiente' : 'aprobada', idUsuarioAprobador: i === pendiente ? null : admin.idUsuario,
    latitud: i.latitud, longitud: i.longitud,
  })));
  await insertar('usuarioInstitucion', [...instituciones, pendiente].flatMap((i) =>
    i.usuarios.map((u) => ({ idUsuario: u.idUsuario, idInstitucion: i.idInstitucion, cargo: u.cargo }))));
  await insertar('stockMinimo', filasMinimos);
  await insertar('donante', donantes.map((d) => ({
    idDonante: d.idDonante, idUsuario: d.idUsuario, documento: d.documento, fechaNacimiento: M.aFecha(d.nacimiento),
    sexo: d.sexo, grupoSanguineo: d.grupoSanguineo, factorRh: d.factorRh, latitud: d.latitud, longitud: d.longitud,
    contactoHoraDesde: d.contacto ? M.aHora(d.contacto.desde) : null, contactoHoraHasta: d.contacto ? M.aHora(d.contacto.hasta) : null,
    avisoPush: d.avisoPush, avisoEmail: d.avisoEmail, avisoWhatsapp: d.avisoWhatsapp,
    alertasPausadasHasta: d.pausa ? M.aFecha(d.pausa.hasta) : null, alertasMesActual: d.alertasMesActual,
  })));
  await insertar('franjaHoraria', filas.franjas.map((f) => ({
    idFranjaHoraria: f.idFranjaHoraria, idInstitucion: f.idInstitucion, fecha: M.aFecha(f.fecha),
    horaInicio: M.aHora(f.horaInicio), horaFin: M.aHora(f.horaFin), cupoTotal: f.cupoTotal, cupoOcupado: f.cupoOcupado, cerrada: f.cerrada,
  })));
  await insertar('necesidad', filas.necesidades.map((n) => ({ ...n, fechaLimite: M.aFecha(n.fechaLimite) })));
  await insertar('convocatoria', filas.convocatorias);
  await insertar('alerta', filas.alertas);
  await insertar('turno', filas.turnos.map(({ alerta: _alerta, ...turno }) => turno));
  await insertar('donacion', filas.donaciones.map((d) => ({ ...d, fecha: M.aFecha(d.fecha) })));
  await insertar('unidadSangre', filas.unidades.map(({ enTransferencia: _enTransferencia, ...u }) => ({
    ...u, fechaExtraccion: M.aFecha(u.fechaExtraccion), fechaVencimiento: M.aFecha(u.fechaVencimiento),
  })));
  await insertar('movimientoUnidad', filas.movimientos);
  await insertar('transferencia', filas.transferencias);
  await insertar('transferenciaItem', filas.items);

  // ─── Habilitación, con las funciones de la API ───────────────────────────────────────────────────────
  console.log('Cuestionarios de aptitud y períodos de espera...');
  const preguntas = await prisma.pregunta.findMany({ where: { activa: true } });
  const conCuestionario = donantes.filter((d) => d.cuestionario);
  for (let i = 0; i < conCuestionario.length; i += 8) {
    await Promise.all(conCuestionario.slice(i, i + 8).map(async (d) => {
      const respuestas = preguntas.map((p) => ({ idPregunta: p.idPregunta, valor: d.respuestas[p.codigo] ?? 'no' }));
      const { error } = await responderCuestionario({ idDonante: d.idDonante, sexo: d.sexo }, respuestas);
      if (error) throw new Error(`Cuestionario de ${d.email}: ${error}`);
      // Lo respondió cuando se registró (o cuando cambió algo); los que cambiaron hoy quedan con la hora de ahora
      if (d.cuestionarioEn) {
        await prisma.cuestionarioAptitud.updateMany({ where: { idDonante: d.idDonante }, data: { completadoEn: d.cuestionarioEn } });
      }
    }));
  }
  registros.sort((a, b) => (a.fecha < b.fecha ? -1 : 1));
  for (const r of registros) {
    await registrarDonacion(r.idDonante, { fecha: r.fecha, grupoSanguineo: r.grupoSanguineo, factorRh: r.factorRh });
  }
  for (const n of noAptos) await marcarNoApto(n.idDonante, { motivo: n.motivo, desde: n.desde, hasta: n.hasta });

  // ─── Los casos de hoy ────────────────────────────────────────────────────────────────────────────────
  console.log('Casos de hoy...');
  // Urgencia: el Regional se quedó con una sola unidad de O− y publicó hoy temprano, todavía sin convocar
  const urgencia = await prisma.necesidad.create({
    data: {
      idInstitucion: regional.idInstitucion, grupoSanguineo: 'O', factorRh: 'negativo', componente: 'globulos_rojos',
      unidadesSolicitadas: 6, urgencia: 'urgente', fechaLimite: M.aFecha(M.sumarDias(hoy, 3)),
      creadaEn: new Date(Math.max(ahora.getTime() - 35 * 60000, M.momento(hoy, 0, 10).getTime())),
    },
  });
  // En camino: el Regional le pidió 2 O+ al banco para la cirugía programada y el banco ya aceptó
  const banco = instituciones.find((i) => i.clave === 'confluencia');
  const oPositivo = await prisma.unidadSangre.findMany({
    where: {
      idInstitucion: banco.idInstitucion, componente: 'globulos_rojos', grupoSanguineo: 'O', factorRh: 'positivo',
      estado: 'disponible', fechaVencimiento: { gte: M.aFecha(M.sumarDias(hoy, 3)) },
    },
    orderBy: { fechaVencimiento: 'asc' },
    take: 2,
  });
  if (oPositivo.length < 2) salir('El banco de sangre no tiene 2 unidades de O+ para la transferencia en camino');
  const enCamino = await pedirTransferencia({
    idInstitucionSolicitante: regional.idInstitucion, idInstitucionProveedora: banco.idInstitucion,
    idsUnidadSangre: oPositivo.map((u) => u.idUnidadSangre), idNecesidad: casos.necesidadHoy.idNecesidad,
  });
  await aceptarTransferencia({ idTransferencia: enCamino.idTransferencia, idInstitucion: banco.idInstitucion, idUsuario: banco.usuarios[0].idUsuario });
  // Para responder: la Clínica del Limay le pide 3 B+ al Regional
  const limay = instituciones.find((i) => i.clave === 'limay');
  const bPositivo = await prisma.unidadSangre.findMany({
    where: {
      idInstitucion: regional.idInstitucion, componente: 'globulos_rojos', grupoSanguineo: 'B', factorRh: 'positivo',
      estado: 'disponible', fechaVencimiento: { gte: M.aFecha(M.sumarDias(hoy, 3)) },
    },
    orderBy: { fechaVencimiento: 'asc' },
    take: 3,
  });
  if (bPositivo.length < 3) salir('El Regional no tiene 3 unidades de B+ para el pedido de la Clínica del Limay');
  await pedirTransferencia({
    idInstitucionSolicitante: limay.idInstitucion, idInstitucionProveedora: regional.idInstitucion,
    idsUnidadSangre: bPositivo.map((u) => u.idUnidadSangre),
  });

  // ─── Comprobación y resumen ──────────────────────────────────────────────────────────────────────────
  const resultados = await comprobar({ hoy, ahora, regional, donantes, urgencia });
  const fallas = resultados.filter((r) => !r.ok);
  console.log('\nComprobación (lo que va a ver cada pantalla):');
  for (const r of resultados) console.log(`  ${r.ok ? 'OK   ' : 'FALLA'} ${r.texto}${r.detalle ? `  →  ${r.detalle}` : ''}`);

  const total = (lista) => lista.length.toLocaleString('es-AR');
  console.log(`
Base ${BASE} lista (hoy: ${hoy.split('-').reverse().join('/')}).
  ${total(instituciones)} instituciones aprobadas + 1 pendiente · ${total(donantes)} donantes · ${total(filas.necesidades)} necesidades
  ${total(filas.alertas)} alertas · ${total(filas.turnos)} turnos · ${total(filas.donaciones)} donaciones · ${total(filas.unidades)} unidades · ${total(filas.transferencias)} transferencias

Usuarios (clave de todos: ${M.CLAVE}):
  admin${M.DOMINIO}              administración de la red (aprueba a la ${pendiente.nombre})
  regional${M.DOMINIO}           ${regional.nombre} (también guardia.regional${M.DOMINIO})
  limay${M.DOMINIO} · altovalle${M.DOMINIO} · confluencia${M.DOMINIO}
  lucia${M.DOMINIO}              donante con turno hoy (carné con QR)
  martin${M.DOMINIO}             tiene una alerta sin contestar
  sofia${M.DOMINIO}              donó hace 20 días
  diego${M.DOMINIO}              diferido por un tatuaje
  tomas${M.DOMINIO}              recién registrado, sin grupo

Para levantarla: en api/  npm run demo:api   ·   en web/  npm run demo   →  http://localhost:5200
La guía de la demo: docs/base-de-demo.md
`);
  await prisma.$disconnect();
  if (fallas.length > 0) salir(`${fallas.length} comprobaciones fallaron: revisá los parámetros de mundo.js o el guion de simulacion.js.`);
}

// ─── Donantes ──────────────────────────────────────────────────────────────────────────────────────────
// Los del guion (mundo.js) y los demás, al azar: ciudad, grupo, edad, cuándo se registraron, el cuestionario,
// por qué canales quieren los avisos y cuánto responden (SUPUESTOS de la demo)
function armarDonantes({ azar, hoy, M, usuario, uuid }) {
  const donantes = [];
  let documento = 90100000;
  const nuevoDocumento = () => String((documento += azar.entero(37, 997)));
  const enHorario = (fecha) => M.momento(fecha, azar.entero(8, 22), azar.entero(0, 59));
  const antes = (dias) => M.sumarDias(hoy, -dias);

  for (const [clave, g] of Object.entries(M.DONANTES_GUION)) {
    const registro = M.sumarDias(hoy, g.registro);
    const u = usuario({ email: g.email, nombre: g.nombre, apellido: g.apellido, rol: 'donante', registro });
    const respuestas = g.tatuaje ? { TATUAJE: M.sumarDias(hoy, g.tatuaje) } : {};
    donantes.push({
      idDonante: uuid(), idUsuario: u.idUsuario, email: u.email, guion: clave, donacionesGuion: g.donaciones,
      nombre: g.nombre, sexo: g.sexo, grupoSanguineo: g.grupoSanguineo, factorRh: g.factorRh,
      latitud: g.latitud, longitud: g.longitud, nacimiento: g.nacimiento, documento: nuevoDocumento(), registro,
      cuestionario: true, respuestas,
      cuestionarioEn: g.tatuaje ? enHorario(M.sumarDias(hoy, g.tatuaje + 5)) : enHorario(registro),
      excluido: g.tatuaje ? { desde: M.sumarDias(hoy, g.tatuaje), hasta: M.sumarDias(hoy, g.tatuaje + 180) } : null,
      pausa: null, contacto: { desde: '09:00', hasta: '20:00' }, avisoPush: true, avisoEmail: true, avisoWhatsapp: false,
      compromiso: 1,
    });
  }

  // 7 de cada 10 ya estaban registrados antes de la historia; el resto se fue sumando
  const registroAlAzar = () => (azar.si(0.7) ? antes(azar.entero(M.DIAS_HISTORIA + 1, 700)) : antes(azar.entero(2, M.DIAS_HISTORIA)));
  // 1 de cada 10 no sabe su grupo: se completa en su primera donación (y mientras tanto no lo convocan)
  const grupoAlAzar = () => (azar.si(0.1) ? null : azar.ponderado(M.GRUPOS));
  // Los últimos se sumaron hace pocos días: donantes O− de Neuquén que todavía no fueron convocados
  const nuevosONegativo = 8;
  const oNegativo = M.GRUPOS.find((g) => M.claveGrupo(g) === 'O−');
  const neuquen = M.CIUDADES.find((c) => c.nombre === 'Neuquén');

  for (let i = 1; i <= M.CANTIDAD_DONANTES + nuevosONegativo; i++) {
    const esNuevo = i > M.CANTIDAD_DONANTES;
    const sexo = azar.si(0.01) ? 'x' : azar.si(0.5) ? 'femenino' : 'masculino';
    const nombre = azar.elegir(sexo === 'femenino' ? M.NOMBRES_F : sexo === 'masculino' ? M.NOMBRES_M : [...M.NOMBRES_F, ...M.NOMBRES_M]);
    const apellido = azar.elegir(M.APELLIDOS);
    const registro = esNuevo ? antes(azar.entero(3, 12)) : registroAlAzar();
    const u = usuario({ email: `${M.paraCorreo(nombre)}.${M.paraCorreo(apellido)}${i}`, nombre, apellido, rol: 'donante', registro });
    const ciudad = esNuevo ? neuquen : azar.ponderado(M.CIUDADES);
    const grupo = esNuevo ? oNegativo : grupoAlAzar();

    // El cuestionario: 92 % lo respondió. La mayoría, todo "no"; algunos con algo que los difiere
    // (los nuevos de O− lo respondieron al registrarse, todo "no")
    const cuestionario = esNuevo || azar.si(0.92);
    const respuestas = {};
    let excluido = null;
    let cuestionarioEn = enHorario(M.sumarDias(registro, azar.entero(0, 2)));
    const r = esNuevo ? 1 : azar.numero();
    if (cuestionario && r < 0.04) {
      respuestas.MEDICACION = 'si';
      cuestionarioEn = null; // lo actualizó hoy: diferido 7 días desde hoy
    } else if (cuestionario && r < 0.08) {
      const fecha = antes(azar.entero(30, 160));
      respuestas.CIRUGIA = fecha;
      excluido = { desde: fecha, hasta: M.sumarDias(fecha, 180) };
      cuestionarioEn = enHorario(M.sumarDias(fecha, azar.entero(1, 7)));
    } else if (cuestionario && r < 0.11) {
      const fecha = antes(azar.entero(10, 170));
      respuestas.TATUAJE = fecha;
      excluido = { desde: fecha, hasta: M.sumarDias(fecha, 180) };
      cuestionarioEn = enHorario(M.sumarDias(fecha, azar.entero(1, 7)));
    } else if (cuestionario && r < 0.12) {
      respuestas.ENFERMEDAD_TRANSMISIBLE = 'si';
      excluido = { desde: registro, hasta: null }; // sin fecha de fin: nunca se lo convoca
    }
    if (cuestionarioEn && cuestionarioEn > new Date()) cuestionarioEn = null;

    const pausa = !esNuevo && azar.si(0.03) ? { desde: antes(azar.entero(5, 20)), hasta: M.sumarDias(hoy, azar.entero(5, 30)) } : null;
    const contacto = azar.si(0.4)
      ? { desde: `${M.pad(azar.entero(8, 10))}:00`, hasta: `${M.pad(azar.entero(18, 21))}:00` }
      : null;

    donantes.push({
      idDonante: uuid(), idUsuario: u.idUsuario, email: u.email, guion: null, donacionesGuion: [],
      nombre, sexo, grupoSanguineo: grupo?.grupoSanguineo ?? null, factorRh: grupo?.factorRh ?? null,
      // A unos 4 km del centro de su ciudad
      latitud: Number((ciudad.latitud + azar.entre(-0.035, 0.035)).toFixed(6)),
      longitud: Number((ciudad.longitud + azar.entre(-0.045, 0.045)).toFixed(6)),
      nacimiento: antes(azar.entero(18 * 365 + 10, 64 * 365)), documento: nuevoDocumento(), registro,
      cuestionario, respuestas, cuestionarioEn, excluido, pausa, contacto,
      avisoPush: azar.si(0.75), avisoEmail: esNuevo || azar.si(0.95), avisoWhatsapp: azar.si(0.2),
      compromiso: azar.entre(0.2, 0.7), // SUPUESTO: de cada 10 alertas, este donante acepta entre 2 y 7
    });
  }
  return donantes;
}

main().catch((err) => salir(err.stack || err.message));
