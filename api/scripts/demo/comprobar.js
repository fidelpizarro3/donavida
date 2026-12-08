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

async function comprobar({ hoy, ahora, regional, donantes }) {
  const resultados = [];
  const revisar = (ok, texto, detalle = '') => resultados.push({ ok: Boolean(ok), texto, detalle });
  const deHoy = M.aFecha(hoy);
  const guion = (clave) => donantes.find((d) => d.guion === clave);

  // ─── Los dos donantes O− ────────────────────────────────────────────────────────────────────────────
  const camila = guion('camila');
  const bruno = guion('bruno');
  for (const d of [camila, bruno]) {
    const habilitacion = await obtenerHabilitacion(d.idDonante);
    const carne = await armarCarne(d.idUsuario);
    revisar(habilitacion.habilitado && carne?.totalDonaciones === 1, `${d.nombre} (O−): habilitado para donar hoy, con 1 donación en el carné`,
      habilitacion.habilitado ? `${carne?.totalDonaciones ?? 0} donaciones` : habilitacion.motivo);
  }
  const otrosONegativo = await prisma.donante.count({
    where: { grupoSanguineo: 'O', factorRh: 'negativo', idDonante: { notIn: [camila.idDonante, bruno.idDonante] } },
  });
  revisar(otrosONegativo === 0, 'Donantes: Camila y Bruno son los únicos O−', `${otrosONegativo} O− más`);

  // ─── Institución protagonista ────────────────────────────────────────────────────────────────────────
  // La urgencia de O− (6 unidades) la publica el Regional en vivo. Se crea la misma necesidad, se revisa lo que
  // van a mostrar las pantallas con ella publicada y se borra (estas funciones solo leen)
  const urgencia = await prisma.necesidad.create({
    data: {
      idInstitucion: regional.idInstitucion, grupoSanguineo: 'O', factorRh: 'negativo', componente: 'globulos_rojos',
      unidadesSolicitadas: 6, urgencia: 'urgente', fechaLimite: M.aFecha(M.sumarDias(hoy, 1)),
    },
    include: { institucion: true },
  });
  try {
    await revisarConLaUrgencia(urgencia);
  } finally {
    await prisma.necesidad.delete({ where: { idNecesidad: urgencia.idNecesidad } });
  }

  async function revisarConLaUrgencia(necesidad) {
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

    const cobertura = await buscarCoberturaEnRed(necesidad);
    const conUnidades = cobertura.opciones.filter((o) => o.unidades.length > 0);
    revisar(cobertura.cubiertasEnRed === 4 && cobertura.faltanConvocar === 2 && conUnidades.length === 1,
      'Urgencia de O− (en vivo): una sola institución presta 4 unidades y quedan 2 para convocar',
      `faltan ${cobertura.unidadesFaltantes}; en la red ${cobertura.cubiertasEnRed} (${conUnidades.map((o) => `${o.nombre}: ${o.unidades.length}`).join(', ')}); a convocar ${cobertura.faltanConvocar}`);
    const candidatos = await buscarCandidatos(necesidad, necesidad.institucion, RADIO_KM);
    const cupo = await cupoLibre(necesidad);
    revisar(candidatos.length === 2 && candidatos[0].idDonante === camila.idDonante && candidatos[1].idDonante === bruno.idDonante,
      'Urgencia de O− (en vivo): la convocatoria sugiere a Camila y a Bruno, y a nadie más',
      candidatos.map((c) => `${c.nombre} ${c.apellido} a ${c.distanciaKm} km (${c.canal})`).join(' · ') || 'sin candidatos');
    revisar(cupo.disponible >= 2, 'Urgencia de O− (en vivo): hay lugar en la agenda para los dos', `cupo ${cupo.disponible}`);
  }

  // Los dos pueden reservar hoy mismo
  const franjasHoy = await prisma.franjaHoraria.findMany({ where: { idInstitucion: regional.idInstitucion, fecha: deHoy, cerrada: false } });
  const libresHoy = franjasHoy.reduce((suma, f) => suma + Math.max(0, f.cupoTotal - f.cupoOcupado), 0);
  revisar(libresHoy >= 2, 'Agenda: hay lugar hoy en el Regional para los dos turnos', `${libresHoy} lugares libres hoy`);

  // Nada que distraiga en el Regional: ninguna otra necesidad abierta ni transferencias en curso
  const [abiertasRegional, transferenciasRegional] = await Promise.all([
    prisma.necesidad.count({ where: { idInstitucion: regional.idInstitucion, estado: 'abierta' } }),
    prisma.transferencia.count({
      where: {
        estado: { in: ['pendiente', 'aceptada'] },
        OR: [{ idInstitucionSolicitante: regional.idInstitucion }, { idInstitucionProveedora: regional.idInstitucion }],
      },
    }),
  ]);
  revisar(abiertasRegional === 0 && transferenciasRegional === 0, 'Regional: sin otras necesidades abiertas ni transferencias en curso',
    `${abiertasRegional} necesidades abiertas; ${transferenciasRegional} transferencias`);

  const disponibles = await prisma.unidadSangre.findMany({
    where: { idInstitucion: regional.idInstitucion, estado: 'disponible' },
    select: { componente: true, fechaVencimiento: true },
  });
  const porVencer = disponibles.filter((u) => estaPorVencer(u.componente, calcularDiasRestantes(formatearFecha(u.fechaVencimiento), hoy))).length;
  const sinDescartar = await prisma.unidadSangre.count({ where: { idInstitucion: regional.idInstitucion, estado: 'vencida' } });
  revisar(porVencer >= 1 && sinDescartar >= 1, 'Stock: unidades por vencer y vencidas pendientes de descarte',
    `${porVencer} por vencer; ${sinDescartar} vencidas sin descartar`);

  const estadisticas = await armarEstadisticas({ idInstitucion: regional.idInstitucion, desde: M.sumarDias(hoy, -M.DIAS_HISTORIA), hasta: hoy });
  const { necesidades: n, donantes: dn, unidadesVencidas } = estadisticas;
  revisar(n.publicadas >= 10 && n.cubiertas >= 5 && dn.convocados >= 10, 'Estadísticas: 6 meses con datos',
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
