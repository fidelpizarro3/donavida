// Base de demo: comprueba, con las mismas funciones que usa la API, que cada pantalla muestre lo que dice la guía
// (docs/base-de-demo.md). Devuelve una lista de { ok, texto, detalle }.
const prisma = require('../../src/lib/prisma');
const { armarCuadro } = require('../../src/services/stockDemanda');
const { armarCarne } = require('../../src/services/carne');
const { obtenerHabilitacion } = require('../../src/services/habilitacion');
const { buscarCoberturaEnRed } = require('../../src/services/cobertura');
const { buscarCandidatos, cupoLibre } = require('../../src/services/convocatoria');
const { armarEstadisticas } = require('../../src/services/estadisticas');
const { calcularDiasRestantes, estaPorVencer } = require('../../src/services/unidades');
const { formatearFecha } = require('../../src/utils/formateadores');
const M = require('./mundo');
const { RADIO_KM } = require('./simulacion');

async function comprobar({ hoy, ahora, regional, donantes, urgencia }) {
  const resultados = [];
  const revisar = (ok, texto, detalle = '') => resultados.push({ ok: Boolean(ok), texto, detalle });
  const deHoy = M.aFecha(hoy);
  const guion = (clave) => donantes.find((d) => d.guion === clave);

  // ─── Donante ─────────────────────────────────────────────────────────────────────────────────────────
  const lucia = guion('lucia');
  const carne = await armarCarne(lucia.idUsuario);
  revisar(
    carne?.proximoTurno?.fecha === hoy && carne.totalDonaciones === 3,
    'Lucía: carné con 3 donaciones y el QR de su turno de hoy',
    carne ? `${carne.totalDonaciones} donaciones; turno ${carne.proximoTurno?.fecha ?? 'ninguno'} ${carne.proximoTurno?.horaInicio ?? ''}` : 'sin carné'
  );

  const martin = guion('martin');
  const alertaMartin = await prisma.alerta.findFirst({
    where: { idDonante: martin.idDonante, estado: 'enviada', convocatoria: { necesidad: { estado: 'abierta' } } },
    include: { convocatoria: { include: { necesidad: true } } },
  });
  const libresManiana = alertaMartin
    ? await prisma.franjaHoraria.count({
      where: { idInstitucion: regional.idInstitucion, fecha: M.aFecha(M.sumarDias(hoy, 1)), cerrada: false },
    })
    : 0;
  revisar(alertaMartin && libresManiana > 0, 'Martín: tiene una alerta sin contestar y hay horarios para reservar mañana');

  const sofia = await obtenerHabilitacion(guion('sofia').idDonante);
  revisar(!sofia.habilitado && sofia.aptoDesde > hoy, 'Sofía: todavía no puede donar y el carné dice desde cuándo', `apta desde ${sofia.aptoDesde}`);

  const diego = await obtenerHabilitacion(guion('diego').idDonante);
  revisar(!diego.habilitado && /tatuaje/i.test(diego.motivo ?? ''), 'Diego: diferido por un tatuaje (cuestionario)', diego.motivo);

  const tomas = await prisma.donante.findUnique({ where: { idDonante: guion('tomas').idDonante } });
  revisar(tomas.grupoSanguineo === null, 'Tomás: registrado sin grupo sanguíneo');

  // ─── Institución protagonista ────────────────────────────────────────────────────────────────────────
  const cuadro = await armarCuadro(regional.idInstitucion, 'globulos_rojos');
  const semaforo = (nombre) => cuadro.grupos.find((g) => M.claveGrupo(g) === nombre)?.semaforo;
  const resumenCuadro = cuadro.grupos.map((g) => `${M.claveGrupo(g)} ${g.semaforo} (${g.disponible} u, ${g.diasCobertura ?? '-'} días)`).join(' · ');
  revisar(semaforo('O−') === 'rojo', 'Stock y demanda: O− en rojo', resumenCuadro);
  revisar(semaforo('A+') === 'amarillo', 'Stock y demanda: A+ en amarillo');
  const resto = ['O+', 'B+', 'A−', 'B−', 'AB+', 'AB−'].filter((n) => !['verde', 'sin_datos'].includes(semaforo(n)));
  revisar(resto.length === 0 && semaforo('O+') === 'verde' && semaforo('B+') === 'verde', 'Stock y demanda: el resto en verde', resto.join(', '));
  revisar(cuadro.tasaPresentacion.segun === 'historial', 'Stock y demanda: la tasa de presentación sale del historial',
    `${Math.round(cuadro.tasaPresentacion.tasa * 100)} % (${cuadro.tasaPresentacion.donaciones ?? '-'} donaciones / ${cuadro.tasaPresentacion.alertas ?? '-'} alertas)`);
  const usos30 = Math.round(cuadro.grupos.reduce((suma, g) => suma + g.consumoDiario, 0) * 30);
  revisar(usos30 >= 30, 'Planificación: hay consumo de los últimos 30 días', `~${usos30} unidades de glóbulos rojos`);

  const necesidad = await prisma.necesidad.findUnique({ where: { idNecesidad: urgencia.idNecesidad }, include: { institucion: true } });
  const cobertura = await buscarCoberturaEnRed(necesidad);
  revisar(cobertura.cubiertasEnRed >= 1, 'Urgencia de O−: la búsqueda en la red propone unidades del banco de sangre',
    `faltan ${cobertura.unidadesFaltantes}; en la red ${cobertura.cubiertasEnRed}; a convocar ${cobertura.faltanConvocar}`);
  const candidatos = await buscarCandidatos(necesidad, necesidad.institucion, RADIO_KM);
  const cupo = await cupoLibre(necesidad);
  revisar(candidatos.length >= 4 && cupo.disponible >= 1, 'Urgencia de O−: hay donantes para convocar y lugar en la agenda',
    `${candidatos.length} candidatos a ${RADIO_KM} km; cupo ${cupo.disponible}`);

  const turnosHoy = await prisma.turno.count({
    where: { estado: 'reservado', franjaHoraria: { idInstitucion: regional.idInstitucion, fecha: deHoy } },
  });
  revisar(turnosHoy >= 3, 'Agenda: turnos reservados para hoy', `${turnosHoy} turnos`);

  const disponibles = await prisma.unidadSangre.findMany({
    where: { idInstitucion: regional.idInstitucion, estado: 'disponible' },
    select: { componente: true, fechaVencimiento: true },
  });
  const porVencer = disponibles.filter((u) => estaPorVencer(u.componente, calcularDiasRestantes(formatearFecha(u.fechaVencimiento), hoy))).length;
  const sinDescartar = await prisma.unidadSangre.count({ where: { idInstitucion: regional.idInstitucion, estado: 'vencida' } });
  revisar(porVencer >= 1 && sinDescartar >= 1, 'Stock: unidades por vencer y vencidas pendientes de descarte',
    `${porVencer} por vencer; ${sinDescartar} vencidas sin descartar`);

  const pendiente = await prisma.transferencia.count({
    where: { idInstitucionProveedora: regional.idInstitucion, estado: 'pendiente', plazoRespuesta: { gt: ahora } },
  });
  const enCamino = await prisma.transferencia.count({ where: { idInstitucionSolicitante: regional.idInstitucion, estado: 'aceptada' } });
  revisar(pendiente >= 1 && enCamino >= 1, 'Transferencias: una para responder y una en camino', `${pendiente} para responder; ${enCamino} en camino`);

  const estadisticas = await armarEstadisticas({ idInstitucion: regional.idInstitucion, desde: M.sumarDias(hoy, -M.DIAS_HISTORIA), hasta: hoy });
  const { necesidades: n, donantes: dn, unidadesVencidas } = estadisticas;
  revisar(n.publicadas >= 10 && n.cubiertas >= 5 && dn.convocados >= 50, 'Estadísticas: 6 meses con datos',
    `${n.publicadas} necesidades (${n.cubiertas} cubiertas, ${n.vencidasSinCubrir} vencidas); ${dn.convocados} convocados, ${dn.fueronAlTurno} fueron; ${unidadesVencidas.total} unidades vencidas`);

  // ─── Admin y procesos automáticos ────────────────────────────────────────────────────────────────────
  const pendientes = await prisma.institucion.count({ where: { estado: 'pendiente' } });
  revisar(pendientes === 1, 'Admin: una institución esperando la aprobación');

  // Al arrancar, la API no tiene que cambiar nada: si no, los números de la guía se mueven solos
  const [vencidasSinMarcar, necesidadesVencidas, transferenciasVencidas] = await Promise.all([
    prisma.unidadSangre.count({ where: { estado: 'disponible', fechaVencimiento: { lt: deHoy } } }),
    prisma.necesidad.count({ where: { estado: 'abierta', fechaLimite: { lt: deHoy } } }),
    prisma.transferencia.count({ where: { estado: 'pendiente', plazoRespuesta: { lt: ahora } } }),
  ]);
  revisar(vencidasSinMarcar + necesidadesVencidas + transferenciasVencidas === 0, 'Procesos automáticos: no quedó nada vencido sin marcar',
    `${vencidasSinMarcar} unidades, ${necesidadesVencidas} necesidades, ${transferenciasVencidas} transferencias`);

  return resultados;
}

module.exports = { comprobar };
