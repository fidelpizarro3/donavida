// TAREA-10: agenda de la institución.
// Una franja es un RANGO de atención con capacidad ("martes 8 a 11, 12 lugares"), no un turno a minuto:
// así trabaja en la realidad un servicio de hemoterapia, y alcanza para no convocar más gente de la que se puede atender.
const { Router } = require('express');
const prisma = require('../lib/prisma');
const { autenticar, autorizar } = require('../middlewares/auth');
const { datosInvalidos, esFechaValida, esHoraValida, obtenerFechaHoy } = require('../utils/validaciones');
const { formatearFecha, parsearFecha, formatearHora, parsearHora } = require('../utils/formateadores');
const { obtenerHabilitacion, sumarDias } = require('../services/habilitacion');
const { distanciaKm } = require('../services/distancia');

const router = Router();

// Un id mal formado haría fallar a Postgres (columna uuid) con un 500: mejor un 400 claro
const UUID_VALIDO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Mismo criterio que unidades.routes.js: la institución sale del token, nunca del body
async function buscarInstitucionAprobada(idUsuario) {
  const vinculo = await prisma.usuarioInstitucion.findFirst({
    where: { idUsuario, institucion: { estado: 'aprobada' } },
  });
  return vinculo ? vinculo.idInstitucion : null;
}

// Cómo se devuelve una franja. cupoLibre es calculado: no existe en la base
function mapearFranja(franja) {
  return {
    idFranjaHoraria: franja.idFranjaHoraria,
    fecha: formatearFecha(franja.fecha),
    horaInicio: formatearHora(franja.horaInicio),
    horaFin: formatearHora(franja.horaFin),
    cupoTotal: franja.cupoTotal,
    cupoOcupado: franja.cupoOcupado,
    cupoLibre: franja.cupoTotal - franja.cupoOcupado,
    cerrada: franja.cerrada,
  };
}

// POST /api/franjas: la institución abre una franja de atención
//   Body: { "fecha": "2026-10-27", "horaInicio": "08:00", "horaFin": "11:00", "cupoTotal": 12 }
router.post('/', autenticar, autorizar('institucion'), async (req, res) => {
  const idInstitucion = await buscarInstitucionAprobada(req.usuario.id);
  if (!idInstitucion) {
    return res.status(403).json({
      error: { codigo: 'SIN_PERMISO', mensaje: 'Tu institución no está aprobada para cargar su agenda' },
    });
  }

  const { fecha, horaInicio, horaFin, cupoTotal } = req.body ?? {};

  // esFechaValida y esHoraValida dan true si el valor falta (sirven para campos opcionales):
  // acá son obligatorios, así que primero se chequea que sean texto
  if (typeof fecha !== 'string' || !esFechaValida(fecha)) {
    return datosInvalidos(res, 'fecha es obligatoria, con formato YYYY-MM-DD');
  }
  if (fecha < obtenerFechaHoy()) {
    return datosInvalidos(res, 'No se puede abrir una franja en una fecha pasada');
  }
  if (typeof horaInicio !== 'string' || typeof horaFin !== 'string' || !esHoraValida(horaInicio) || !esHoraValida(horaFin)) {
    return datosInvalidos(res, 'horaInicio y horaFin son obligatorias, con formato HH:MM');
  }
  // "08:00" < "11:00" se puede comparar como texto porque siempre tienen 2 dígitos
  if (horaInicio >= horaFin) {
    return datosInvalidos(res, 'horaInicio tiene que ser anterior a horaFin');
  }
  if (!Number.isInteger(cupoTotal) || cupoTotal < 1 || cupoTotal > 200) {
    return datosInvalidos(res, 'cupoTotal debe ser un número entero entre 1 y 200');
  }

  const franja = await prisma.franjaHoraria.create({
    data: {
      idInstitucion,
      fecha: parsearFecha(fecha),
      horaInicio: parsearHora(horaInicio),
      horaFin: parsearHora(horaFin),
      cupoTotal, // cupoOcupado arranca en 0 y cerrada en false (defaults del schema)
    },
  });

  res.status(201).json(mapearFranja(franja));
});

// GET /api/franjas: la agenda de mi institución, de hoy en adelante, en orden
router.get('/', autenticar, autorizar('institucion'), async (req, res) => {
  const idInstitucion = await buscarInstitucionAprobada(req.usuario.id);
  if (!idInstitucion) {
    return res.status(403).json({
      error: { codigo: 'SIN_PERMISO', mensaje: 'Tu institución no está aprobada para ver su agenda' },
    });
  }

  const franjas = await prisma.franjaHoraria.findMany({
    where: { idInstitucion, fecha: { gte: parsearFecha(obtenerFechaHoy()) } },
    // orderBy con una lista: primero por fecha y, dentro del mismo día, por hora
    orderBy: [{ fecha: 'asc' }, { horaInicio: 'asc' }],
  });

  res.json(franjas.map(mapearFranja));
});

// GET /api/franjas/disponibles?idInstitucion=...: las franjas donde un donante todavía puede reservar.
// Una franja llena o cerrada no se ofrece: así nadie elige un horario que no existe
router.get('/disponibles', autenticar, autorizar('donante'), async (req, res) => {
  const { idInstitucion } = req.query;
  if (!idInstitucion || !UUID_VALIDO.test(idInstitucion)) {
    return datosInvalidos(res, 'idInstitucion es obligatorio y tiene que ser un identificador válido');
  }

  const institucion = await prisma.institucion.findUnique({ where: { idInstitucion } });
  if (!institucion || institucion.estado !== 'aprobada') {
    return res.status(404).json({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'La institución no existe o no está habilitada' } });
  }

  const franjas = await prisma.franjaHoraria.findMany({
    where: {
      idInstitucion,
      cerrada: false,
      fecha: { gte: parsearFecha(obtenerFechaHoy()) },
      // Compara dos columnas de la misma fila: "cupoOcupado menor que el cupoTotal de esta franja"
      cupoOcupado: { lt: prisma.franjaHoraria.fields.cupoTotal },
    },
    orderBy: [{ fecha: 'asc' }, { horaInicio: 'asc' }],
  });

  res.json(franjas.map(mapearFranja));
});

// Para donar sin convocatoria: cuántos días hacia adelante se buscan horarios, y cuántos centros y horarios se muestran
const DIAS_HACIA_ADELANTE = 30;
const MAXIMO_CENTROS = 6;
const MAXIMO_FRANJAS_POR_CENTRO = 6;

// GET /api/franjas/cercanas: los centros donde el donante puede reservar sin que lo convoquen (turno espontáneo).
// Las franjas libres de las instituciones aprobadas en los próximos 30 días desde que puede donar (hoy, o cuando
// termina su espera), agrupadas por centro y del más cercano al más lejano (si cargó su ubicación).
//   { puedeReservar, desde, motivo, instituciones: [{ idInstitucion, nombre, direccion, latitud, longitud, distanciaKm, franjas }] }
// puedeReservar es false si no respondió el cuestionario o tiene un impedimento sin fecha de fin (motivo dice cuál)
router.get('/cercanas', autenticar, autorizar('donante'), async (req, res) => {
  const donante = await prisma.donante.findUnique({ where: { idUsuario: req.usuario.id } });
  if (!donante) {
    return res.status(404).json({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'Perfil de donante no encontrado' } });
  }

  const hoy = obtenerFechaHoy();
  const habilitacion = await obtenerHabilitacion(donante.idDonante);
  const esperaConFecha = habilitacion.cuestionarioCompleto && habilitacion.aptoDesde;
  if (!habilitacion.habilitado && !esperaConFecha) {
    return res.json({ puedeReservar: false, desde: null, motivo: habilitacion.motivo, instituciones: [] });
  }
  const desde = habilitacion.habilitado || habilitacion.aptoDesde < hoy ? hoy : habilitacion.aptoDesde;

  const franjas = await prisma.franjaHoraria.findMany({
    where: {
      cerrada: false,
      fecha: { gte: parsearFecha(desde), lte: parsearFecha(sumarDias(desde, DIAS_HACIA_ADELANTE)) },
      cupoOcupado: { lt: prisma.franjaHoraria.fields.cupoTotal },
      institucion: { estado: 'aprobada' },
    },
    include: { institucion: { select: { idInstitucion: true, nombre: true, direccion: true, latitud: true, longitud: true } } },
    orderBy: [{ fecha: 'asc' }, { horaInicio: 'asc' }],
  });

  const conUbicacion = donante.latitud != null && donante.longitud != null;
  const centros = new Map();
  for (const franja of franjas) {
    const { institucion } = franja;
    if (!centros.has(institucion.idInstitucion)) {
      const latitud = Number(institucion.latitud);
      const longitud = Number(institucion.longitud);
      centros.set(institucion.idInstitucion, {
        idInstitucion: institucion.idInstitucion,
        nombre: institucion.nombre,
        direccion: institucion.direccion,
        latitud,
        longitud,
        distanciaKm: conUbicacion ? distanciaKm(Number(donante.latitud), Number(donante.longitud), latitud, longitud) : null,
        franjas: [],
      });
    }
    const centro = centros.get(institucion.idInstitucion);
    if (centro.franjas.length < MAXIMO_FRANJAS_POR_CENTRO) centro.franjas.push(mapearFranja(franja));
  }

  // Sin ubicación, por nombre (Infinity − Infinity da NaN, que cuenta como empate)
  const instituciones = [...centros.values()]
    .sort((a, b) => ((a.distanciaKm ?? Infinity) - (b.distanciaKm ?? Infinity)) || a.nombre.localeCompare(b.nombre))
    .slice(0, MAXIMO_CENTROS);
  res.json({ puedeReservar: true, desde, motivo: habilitacion.habilitado ? null : habilitacion.motivo, instituciones });
});

// PATCH /api/franjas/:idFranjaHoraria/cerrar: deja de ofrecer la franja.
// Los turnos ya reservados en ella se mantienen: cerrar no le cancela el turno a nadie
router.patch('/:idFranjaHoraria/cerrar', autenticar, autorizar('institucion'), async (req, res) => {
  const idInstitucion = await buscarInstitucionAprobada(req.usuario.id);
  if (!idInstitucion) {
    return res.status(403).json({
      error: { codigo: 'SIN_PERMISO', mensaje: 'Tu institución no está aprobada para modificar su agenda' },
    });
  }

  const { idFranjaHoraria } = req.params;
  if (!UUID_VALIDO.test(idFranjaHoraria)) {
    return datosInvalidos(res, 'idFranjaHoraria no es un identificador válido');
  }

  // Solo cambia si la franja es mía y estaba abierta (mismo patrón que "usar" una unidad)
  const { count } = await prisma.franjaHoraria.updateMany({
    where: { idFranjaHoraria, idInstitucion, cerrada: false },
    data: { cerrada: true },
  });

  if (count === 0) {
    const franja = await prisma.franjaHoraria.findFirst({ where: { idFranjaHoraria, idInstitucion } });
    if (!franja) {
      return res.status(404).json({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'La franja no existe en tu agenda' } });
    }
    return res.status(409).json({ error: { codigo: 'CONFLICTO', mensaje: 'La franja ya estaba cerrada' } });
  }

  const franja = await prisma.franjaHoraria.findUnique({ where: { idFranjaHoraria } });
  res.json(mapearFranja(franja));
});

module.exports = router;
