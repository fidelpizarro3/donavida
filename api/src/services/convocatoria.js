// TAREA-8: selección de donantes a convocar para una necesidad.
//
// Pasos para armar la lista:
//   1) La base filtra: grupo compatible, habilitación vigente (TAREA-3) y edad para donar, alertas no pausadas,
//      con ubicación cargada y que no hayan sido convocados ya para esta misma necesidad.
//      Los que no saben su grupo no entran: lo conocen donando sin convocatoria (turno espontáneo).
//   2) En JS: tope de alertas del mes, canal de aviso, distancia y radio.
//   3) Se ordena: primero grupo exacto, después compatible; dentro de cada uno, primero los de grupo verificado por
//      un laboratorio (el declarado puede estar mal) y después el más cercano.
//   4) Se recorta al cupo libre de la agenda (eso lo hacen las rutas con cupoLibre()).
const prisma = require('../lib/prisma');
const { filtroDonantesHabilitados, cargarReglaEdad } = require('./habilitacion');
const { gruposCompatibles, esGrupoExacto } = require('./compatibilidad');
const { distanciaKm } = require('./distancia');
const { inicioDelMes } = require('./alertas');
const { unidadesEnCamino } = require('./cobertura');
const { obtenerFechaHoy } = require('../utils/validaciones');
const { parsearFecha } = require('../utils/formateadores');

const COMPONENTES_TEXTO = {
  sangre_entera: 'sangre entera',
  globulos_rojos: 'glóbulos rojos',
  plaquetas: 'plaquetas',
};

// "O" + "negativo" → "O−"
const grupoConFactor = (grupo, factor) => `${grupo}${factor === 'positivo' ? '+' : '−'}`;

// Urgente → primero al celular. Normal → primero por correo. Se usa el primero que el donante tenga activado.
// Devuelve null si el donante apagó todos los canales.
function elegirCanal(donante, urgencia) {
  const activados = { push: donante.avisoPush, email: donante.avisoEmail, whatsapp: donante.avisoWhatsapp };
  const orden = urgencia === 'urgente' ? ['push', 'whatsapp', 'email'] : ['email', 'push', 'whatsapp'];
  return orden.find((canal) => activados[canal]) ?? null;
}

// Criterio: "mostrando por qué entró cada persona". Este texto también lo ve el donante en la alerta (DV-9)
function armarMotivo(donante, necesidad, km) {
  const suGrupo = grupoConFactor(donante.grupoSanguineo, donante.factorRh);
  const pedido = grupoConFactor(necesidad.grupoSanguineo, necesidad.factorRh);
  const grupo = esGrupoExacto(donante, necesidad)
    ? `Mismo grupo (${suGrupo})`
    : `Grupo compatible: ${suGrupo} puede donar ${COMPONENTES_TEXTO[necesidad.componente]} para ${pedido}`;
  // El grupo que declaró el donante lo confirma el laboratorio cuando dona
  const declarado = donante.grupoVerificado === false ? ' (grupo declarado: se confirma al donar)' : '';
  return `${grupo}${declarado}. Habilitado para donar. A ${km} km de la institución.`;
}

// Donantes que pueden ser convocados para la necesidad, ya ordenados. No recorta por cupo.
// institucion: { latitud, longitud }. radioKm: distancia máxima.
async function buscarCandidatos(necesidad, institucion, radioKm) {
  const hoy = parsearFecha(obtenerFechaHoy());
  const reglaEdad = await cargarReglaEdad();

  const donantes = await prisma.donante.findMany({
    where: {
      ...filtroDonantesHabilitados({ reglaEdad }),
      usuario: { activo: true },
      latitud: { not: null },
      longitud: { not: null },
      // Si ya tiene una alerta de una convocatoria de esta necesidad, no se lo vuelve a convocar
      alertas: { none: { convocatoria: { idNecesidad: necesidad.idNecesidad } } },
      AND: [
        { OR: gruposCompatibles(necesidad) },
        // Alertas no pausadas: sin pausa, o la pausa ya terminó
        { OR: [{ alertasPausadasHasta: null }, { alertasPausadasHasta: { lt: hoy } }] },
      ],
    },
    include: {
      usuario: { select: { nombre: true, apellido: true } },
      // Cuántas alertas ya recibió este mes (para el tope, TAREA-11)
      _count: { select: { alertas: { where: { enviadaEn: { gte: inicioDelMes() } } } } },
    },
  });

  const candidatos = [];
  for (const donante of donantes) {
    if (donante._count.alertas >= donante.topeAlertasMes) continue; // llegó a su tope del mes
    const canal = elegirCanal(donante, necesidad.urgencia);
    if (!canal) continue;

    // Prisma devuelve los Decimal como objeto: se pasan a Number
    const km = distanciaKm(
      Number(institucion.latitud), Number(institucion.longitud),
      Number(donante.latitud), Number(donante.longitud)
    );
    if (km > radioKm) continue;

    candidatos.push({
      idDonante: donante.idDonante,
      nombre: donante.usuario.nombre,
      apellido: donante.usuario.apellido,
      grupoSanguineo: donante.grupoSanguineo,
      factorRh: donante.factorRh,
      grupoExacto: esGrupoExacto(donante, necesidad),
      grupoVerificado: donante.grupoVerificado,
      distanciaKm: km,
      canal,
      motivo: armarMotivo(donante, necesidad, km),
    });
  }

  // Criterio: ordena por compatibilidad (exacto primero), después el grupo verificado y por último la distancia
  candidatos.sort((a, b) => (b.grupoExacto - a.grupoExacto) || (b.grupoVerificado - a.grupoVerificado) || (a.distanciaKm - b.distanciaKm));
  return candidatos;
}

// Criterio: la cantidad se ajusta al cupo libre de la agenda (DV-10).
// Suma los lugares libres de las franjas abiertas desde hoy hasta la fecha límite.
// Mientras la institución no tenga ninguna franja cargada, se usan las unidades que faltan.
// TAREA-14: nunca se convoca por más de lo que falta, y lo que ya viene en una transferencia no cuenta.
async function cupoLibre(necesidad) {
  const hoy = parsearFecha(obtenerFechaHoy());
  const enCamino = await unidadesEnCamino(necesidad.idNecesidad);
  const faltan = Math.max(0, necesidad.unidadesSolicitadas - necesidad.unidadesCubiertas - enCamino);
  const tieneAgenda = (await prisma.franjaHoraria.count({ where: { idInstitucion: necesidad.idInstitucion } })) > 0;

  if (!tieneAgenda) {
    return { disponible: faltan, segun: 'unidades_faltantes' };
  }

  const franjas = await prisma.franjaHoraria.findMany({
    where: { idInstitucion: necesidad.idInstitucion, cerrada: false, fecha: { gte: hoy, lte: necesidad.fechaLimite } },
  });
  const lugares = franjas.reduce((total, f) => total + Math.max(0, f.cupoTotal - f.cupoOcupado), 0);
  return { disponible: Math.min(lugares, faltan), segun: 'agenda' };
}

module.exports = { elegirCanal, armarMotivo, buscarCandidatos, cupoLibre };
