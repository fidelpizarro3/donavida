// TAREA-10: el donante reserva un turno en una franja de la institución que lo convocó.
// "Turno" = confirmar que va en ese rango de atención (no una cita a minuto exacto).
// También puede reservar sin que lo convoquen (turno espontáneo, sin alerta): así se dona en Argentina, y es como
// conoce su grupo quien no lo sabe (el laboratorio lo determina al donar).
const { Router } = require('express');
const { randomBytes } = require('crypto');
const prisma = require('../lib/prisma');
const { autenticar, autorizar } = require('../middlewares/auth');
const { datosInvalidos, esFechaValida, obtenerFechaHoy } = require('../utils/validaciones');
const { formatearFecha, formatearHora, parsearFecha } = require('../utils/formateadores');
const { obtenerHabilitacion } = require('../services/habilitacion');
const { recibeDonantes } = require('../services/cierreNecesidad');
const { buscarProximoTurno } = require('../services/turnos');
const { fechaConDia } = require('../services/recordatorios');

const router = Router();

// Un id mal formado haría fallar a Postgres (columna uuid) con un 500: mejor un 400 claro
const UUID_VALIDO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Lo que va en el QR del carné (TAREA-18): largo y al azar, imposible de adivinar
function generarCodigoQr() {
  return randomBytes(16).toString('hex');
}
// Así es un código de generarCodigoQr: 32 caracteres hexadecimales
const CODIGO_QR_VALIDO = /^[0-9a-f]{32}$/;

// Un error con su código HTTP: se lanza adentro de la transacción para deshacerla y responder bien
class ErrorReserva extends Error {
  constructor(status, codigo, mensaje) {
    super(mensaje);
    this.status = status;
    this.codigo = codigo;
  }
}

// Cómo se devuelve un turno (misma forma que GET /api/turnos/proximo en docs/contratos-api.md)
function mapearTurno(turno) {
  const { institucion } = turno.franjaHoraria;
  return {
    idTurno: turno.idTurno,
    estado: turno.estado,
    codigoQr: turno.codigoQr,
    fecha: formatearFecha(turno.franjaHoraria.fecha),
    horaInicio: formatearHora(turno.franjaHoraria.horaInicio),
    horaFin: formatearHora(turno.franjaHoraria.horaFin),
    idInstitucion: turno.franjaHoraria.idInstitucion,
    idAlerta: turno.idAlerta, // con la alerta, el front sabe hasta qué fecha puede reprogramar
    espontaneo: !turno.idAlerta, // lo reservó sin convocatoria
    // El hospital, cuando se pidió (el donante lo necesita para el turno espontáneo, que no tiene alerta de donde sacarlo)
    ...(institucion && {
      institucion: {
        idInstitucion: turno.franjaHoraria.idInstitucion,
        nombre: institucion.nombre,
        direccion: institucion.direccion,
        latitud: Number(institucion.latitud),
        longitud: Number(institucion.longitud),
      },
    }),
  };
}

// Un turno con los datos del donante, como lo ve el hospital: la lista del día (DV-11) y el escaneo del carné (TAREA-18)
function mapearTurnoDelDia(turno) {
  return {
    ...mapearTurno(turno),
    donante: {
      idDonante: turno.donante.idDonante,
      nombre: turno.donante.usuario.nombre,
      apellido: turno.donante.usuario.apellido,
      documento: turno.donante.documento,
      grupoSanguineo: turno.donante.grupoSanguineo, // null si todavía no lo sabe: se confirma al donar
      factorRh: turno.donante.factorRh,
      grupoVerificado: turno.donante.grupoVerificado, // false: lo declaró él; el laboratorio lo confirma al donar
    },
    resultadoDonacion: turno.donacion?.resultado ?? null,
  };
}

// TAREA-18: por qué el QR escaneado no sirve para registrar la donación hoy, o null si sirve.
// Sirve solo el de un turno reservado para hoy: así no sirve una captura de un turno viejo
function motivoQrNoValido(turno, fecha, hoy) {
  if (turno.estado === 'cancelado') return 'El donante canceló este turno';
  if (turno.estado !== 'reservado') return `Este QR ya se usó: el turno del ${fechaConDia(fecha)} ya quedó registrado`;
  if (fecha < hoy) return `QR vencido: el turno era el ${fechaConDia(fecha)}`;
  if (fecha > hoy) return `El turno es el ${fechaConDia(fecha)}: se registra ese día`;
  return null;
}

// Busca un turno del donante logueado, con lo necesario para cancelarlo o reprogramarlo.
// Devuelve null si no existe o es de otro donante (se responde 404 en los dos casos)
async function buscarTurnoPropio(idTurno, idUsuario) {
  if (!UUID_VALIDO.test(idTurno ?? '')) return null;
  return prisma.turno.findFirst({
    where: { idTurno, donante: { idUsuario } },
    include: { franjaHoraria: true, alerta: { include: { convocatoria: { include: { necesidad: true } } } } },
  });
}

// Ocupa un lugar en la franja SOLO si sigue abierta, no pasó y le queda cupo: chequear y cambiar en una sola
// operación, para que dos donantes no se queden con el último lugar a la vez. Va adentro de una transacción
async function ocuparLugar(tx, idFranjaHoraria) {
  const { count } = await tx.franjaHoraria.updateMany({
    where: {
      idFranjaHoraria,
      cerrada: false,
      fecha: { gte: parsearFecha(obtenerFechaHoy()) },
      cupoOcupado: { lt: prisma.franjaHoraria.fields.cupoTotal },
    },
    data: { cupoOcupado: { increment: 1 } },
  });
  if (count === 0) {
    throw new ErrorReserva(409, 'CONFLICTO', 'Esa franja se llenó o se cerró: elegí otro horario');
  }
}

// Para un turno sin convocatoria: puede reservar si hoy está habilitado, o si para ese día ya lo va a estar
// (por ejemplo, terminó de esperar los 2 meses). Devuelve el motivo para no dejarlo, o null
function motivoParaNoReservar(habilitacion, fecha) {
  if (habilitacion.habilitado) return null;
  const esperaConFecha = habilitacion.cuestionarioCompleto && habilitacion.aptoDesde;
  if (esperaConFecha && fecha >= habilitacion.aptoDesde) return null;
  if (esperaConFecha) return `Podés volver a donar desde el ${fechaConDia(habilitacion.aptoDesde)}: elegí un horario desde ese día`;
  return `Hoy no estás habilitado para donar: ${habilitacion.motivo}`;
}

// Solo se puede cambiar un turno reservado que todavía no pasó. Devuelve el mensaje de error, o null
function motivoParaNoCambiar(turno) {
  if (turno.estado === 'cancelado') return 'Ese turno ya está cancelado';
  if (turno.estado !== 'reservado') return 'Ese turno ya pasó y quedó registrado';
  if (turno.franjaHoraria.fecha < parsearFecha(obtenerFechaHoy())) return 'Ese turno ya pasó';
  return null;
}

// Mismo criterio que unidades y franjas: la institución sale del token
async function buscarInstitucionAprobada(idUsuario) {
  const vinculo = await prisma.usuarioInstitucion.findFirst({
    where: { idUsuario, institucion: { estado: 'aprobada' } },
  });
  return vinculo ? vinculo.idInstitucion : null;
}

// GET /api/turnos/proximo: el próximo turno reservado de un donante, o null si no tiene
//   - donante: el suyo (sale del token, no hace falta ?idDonante)
//   - institución: ?idDonante=... (al escanear el carné), y solo ve turnos en su propio hospital
router.get('/proximo', autenticar, autorizar('donante', 'institucion'), async (req, res) => {
  let idDonante;
  let idInstitucion; // solo se usa cuando consulta una institución

  if (req.usuario.rol === 'donante') {
    const donante = await prisma.donante.findUnique({ where: { idUsuario: req.usuario.id } });
    if (!donante) {
      return res.status(404).json({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'Perfil de donante no encontrado' } });
    }
    idDonante = donante.idDonante;
  } else {
    idInstitucion = await buscarInstitucionAprobada(req.usuario.id);
    if (!idInstitucion) {
      return res.status(403).json({ error: { codigo: 'SIN_PERMISO', mensaje: 'Tu institución no está aprobada' } });
    }
    idDonante = req.query.idDonante;
    if (!UUID_VALIDO.test(idDonante ?? '')) {
      return datosInvalidos(res, 'idDonante es obligatorio y tiene que ser un identificador válido');
    }
  }

  // El donante recibe también el hospital: de un turno espontáneo no lo puede sacar de ninguna alerta
  const turno = await buscarProximoTurno(idDonante, { idInstitucion, conInstitucion: req.usuario.rol === 'donante' });
  res.json(turno ? mapearTurno(turno) : null);
});

// POST /api/turnos: reservar un lugar en una franja, a partir de una alerta aceptada
//   Body: { "idAlerta": "<uuid>", "idFranjaHoraria": "<uuid>" }
router.post('/', autenticar, autorizar('donante'), async (req, res) => {
  const { idAlerta, idFranjaHoraria } = req.body ?? {};
  if (!UUID_VALIDO.test(idAlerta ?? '') || !UUID_VALIDO.test(idFranjaHoraria ?? '')) {
    return datosInvalidos(res, 'idAlerta e idFranjaHoraria son obligatorios y tienen que ser identificadores válidos');
  }

  const donante = await prisma.donante.findUnique({ where: { idUsuario: req.usuario.id } });
  if (!donante) {
    return res.status(404).json({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'Perfil de donante no encontrado' } });
  }

  // 1. La alerta es mía y la acepté: solo reserva quien fue convocado
  const alerta = await prisma.alerta.findUnique({
    where: { idAlerta },
    include: { convocatoria: { include: { necesidad: true } } },
  });
  if (!alerta || alerta.idDonante !== donante.idDonante) {
    return res.status(404).json({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'No tenés esa alerta' } });
  }
  if (alerta.estado !== 'aceptada') {
    return res.status(409).json({ error: { codigo: 'CONFLICTO', mensaje: 'Primero tenés que aceptar la alerta' } });
  }
  const necesidad = alerta.convocatoria.necesidad;
  // TAREA-13: también si ya se cubrió pero el hospital mantuvo la convocatoria abierta para reponer stock
  if (!recibeDonantes(alerta.convocatoria, necesidad)) {
    return res.status(409).json({ error: { codigo: 'CONFLICTO', mensaje: 'Esa necesidad ya se cubrió o se cerró: no hace falta que vayas' } });
  }

  // 2. La franja es del hospital que me convocó, y antes de que la necesidad venza
  const franja = await prisma.franjaHoraria.findUnique({ where: { idFranjaHoraria } });
  if (!franja) {
    return res.status(404).json({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'La franja no existe' } });
  }
  if (franja.idInstitucion !== necesidad.idInstitucion) {
    return datosInvalidos(res, 'La franja es de otra institución: elegí un horario del hospital que te convocó');
  }
  if (franja.fecha > necesidad.fechaLimite) {
    return datosInvalidos(res, `La necesidad es hasta el ${formatearFecha(necesidad.fechaLimite)}: elegí una franja anterior`);
  }

  // 3. Habilitado para donar hoy (función de la TAREA-3). Si no, el motivo y desde cuándo, no un "no" seco
  const habilitacion = await obtenerHabilitacion(donante.idDonante);
  if (!habilitacion.habilitado) {
    const reingreso = habilitacion.aptoDesde ? ` Podés volver a donar desde el ${habilitacion.aptoDesde}.` : '';
    return res.status(409).json({
      error: { codigo: 'CONFLICTO', mensaje: `Hoy no estás habilitado para donar: ${habilitacion.motivo}.${reingreso}` },
    });
  }

  // 4. Ocupar el lugar y crear el turno, juntos o ninguno
  let turno;
  try {
    turno = await prisma.$transaction(async (tx) => {
      await ocuparLugar(tx, idFranjaHoraria);
      return tx.turno.create({
        data: { idFranjaHoraria, idDonante: donante.idDonante, idAlerta, estado: 'reservado', codigoQr: generarCodigoQr() },
        include: { franjaHoraria: true },
      });
    });
  } catch (err) {
    if (err instanceof ErrorReserva) {
      return res.status(err.status).json({ error: { codigo: err.codigo, mensaje: err.message } });
    }
    // P2002: la base rechazó un duplicado (una alerta = un turno). La transacción ya liberó el lugar
    if (err.code === 'P2002') {
      return res.status(409).json({ error: { codigo: 'CONFLICTO', mensaje: 'Ya reservaste un turno para esta convocatoria' } });
    }
    throw err;
  }

  res.status(201).json(mapearTurno(turno));
});

// POST /api/turnos/espontaneos: reservar un turno sin que lo convoquen (no hace falta saber el grupo)
//   Body: { "idFranjaHoraria": "<uuid>" }
//   - la franja es de una institución aprobada, sigue abierta y le queda lugar
//   - no tiene otro turno reservado (de hoy en adelante): primero lo cambia o lo cancela
//   - está habilitado, o lo va a estar ese día (puede reservar para cuando termina su espera)
router.post('/espontaneos', autenticar, autorizar('donante'), async (req, res) => {
  const { idFranjaHoraria } = req.body ?? {};
  if (!UUID_VALIDO.test(idFranjaHoraria ?? '')) {
    return datosInvalidos(res, 'idFranjaHoraria es obligatorio y tiene que ser un identificador válido');
  }

  const donante = await prisma.donante.findUnique({ where: { idUsuario: req.usuario.id } });
  if (!donante) {
    return res.status(404).json({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'Perfil de donante no encontrado' } });
  }

  const franja = await prisma.franjaHoraria.findUnique({ where: { idFranjaHoraria }, include: { institucion: true } });
  if (!franja || franja.institucion?.estado !== 'aprobada') {
    return res.status(404).json({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'La franja no existe' } });
  }

  const pendiente = await buscarProximoTurno(donante.idDonante);
  if (pendiente) {
    const cuando = fechaConDia(formatearFecha(pendiente.franjaHoraria.fecha));
    return res.status(409).json({
      error: { codigo: 'CONFLICTO', mensaje: `Ya tenés un turno el ${cuando}: si preferís otro día, cambialo o cancelalo primero` },
    });
  }

  const habilitacion = await obtenerHabilitacion(donante.idDonante);
  const motivo = motivoParaNoReservar(habilitacion, formatearFecha(franja.fecha));
  if (motivo) {
    return res.status(409).json({ error: { codigo: 'CONFLICTO', mensaje: motivo } });
  }

  let turno;
  try {
    turno = await prisma.$transaction(async (tx) => {
      await ocuparLugar(tx, idFranjaHoraria);
      return tx.turno.create({
        data: { idFranjaHoraria, idDonante: donante.idDonante, idAlerta: null, estado: 'reservado', codigoQr: generarCodigoQr() },
        include: { franjaHoraria: { include: { institucion: true } } },
      });
    });
  } catch (err) {
    if (err instanceof ErrorReserva) {
      return res.status(err.status).json({ error: { codigo: err.codigo, mensaje: err.message } });
    }
    throw err;
  }

  res.status(201).json(mapearTurno(turno));
});

// GET /api/turnos?fecha=YYYY-MM-DD: los turnos de un día en mi institución (por defecto, hoy).
// Es la lista con la que el hospital registra quién vino y quién donó (TAREA-11 / DV-11)
router.get('/', autenticar, autorizar('institucion'), async (req, res) => {
  const idInstitucion = await buscarInstitucionAprobada(req.usuario.id);
  if (!idInstitucion) {
    return res.status(403).json({ error: { codigo: 'SIN_PERMISO', mensaje: 'Tu institución no está aprobada' } });
  }

  const fecha = req.query.fecha ?? obtenerFechaHoy();
  if (typeof fecha !== 'string' || !esFechaValida(fecha)) {
    return datosInvalidos(res, 'fecha debe tener formato YYYY-MM-DD');
  }

  const turnos = await prisma.turno.findMany({
    where: {
      estado: { not: 'cancelado' },
      franjaHoraria: { idInstitucion, fecha: parsearFecha(fecha) },
    },
    include: {
      franjaHoraria: true,
      donacion: true,
      donante: { include: { usuario: { select: { nombre: true, apellido: true } } } },
    },
    orderBy: [{ franjaHoraria: { horaInicio: 'asc' } }],
  });

  res.json(turnos.map(mapearTurnoDelDia));
});

// GET /api/turnos/qr/:codigo: el hospital escanea el carné del donante (TAREA-18) y ve su ficha y su turno
// de hoy, listo para registrar la donación con POST /api/donaciones (DV-11).
// Si el QR no sirve (vencido, ya usado, de otra institución), responde el motivo claro
router.get('/qr/:codigo', autenticar, autorizar('institucion'), async (req, res) => {
  // Los lectores USB y el pegado pueden traerlo en mayúsculas o con espacios
  const codigo = req.params.codigo.replace(/\s/g, '').toLowerCase();
  if (!CODIGO_QR_VALIDO.test(codigo)) {
    return datosInvalidos(res, 'Este QR no es de un carné de DonaVida');
  }

  const idInstitucion = await buscarInstitucionAprobada(req.usuario.id);
  if (!idInstitucion) {
    return res.status(403).json({ error: { codigo: 'SIN_PERMISO', mensaje: 'Tu institución no está aprobada' } });
  }

  const turno = await prisma.turno.findUnique({
    where: { codigoQr: codigo },
    include: {
      franjaHoraria: true,
      donacion: true,
      donante: { include: { usuario: { select: { nombre: true, apellido: true } } } },
    },
  });
  if (!turno) {
    return res.status(404).json({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'Este QR no corresponde a ningún turno' } });
  }
  if (turno.franjaHoraria.idInstitucion !== idInstitucion) {
    return res.status(403).json({ error: { codigo: 'SIN_PERMISO', mensaje: 'Este turno es en otra institución' } });
  }
  const motivo = motivoQrNoValido(turno, formatearFecha(turno.franjaHoraria.fecha), obtenerFechaHoy());
  if (motivo) {
    return res.status(409).json({ error: { codigo: 'CONFLICTO', mensaje: motivo } });
  }

  // La ficha suma cuántas veces donó (las realizadas, como el carné)
  const totalDonaciones = await prisma.donacion.count({ where: { idDonante: turno.idDonante, resultado: 'realizada' } });
  const ficha = mapearTurnoDelDia(turno);
  res.json({ ...ficha, donante: { ...ficha.donante, totalDonaciones } });
});

// PATCH /api/turnos/:idTurno: el donante reprograma su turno a otra franja del mismo hospital
//   Body: { "idFranjaHoraria": "<uuid>" }
// Se modifica el mismo turno (no se crea otro): así se respeta "una alerta = un turno".
// Un turno espontáneo no tiene fecha límite, pero sí la de su habilitación (no se adelanta a antes de poder donar)
router.patch('/:idTurno', autenticar, autorizar('donante'), async (req, res) => {
  const turno = await buscarTurnoPropio(req.params.idTurno, req.usuario.id);
  if (!turno) {
    return res.status(404).json({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'No tenés ese turno' } });
  }
  const motivo = motivoParaNoCambiar(turno);
  if (motivo) {
    return res.status(409).json({ error: { codigo: 'CONFLICTO', mensaje: motivo } });
  }

  const { idFranjaHoraria } = req.body ?? {};
  if (!UUID_VALIDO.test(idFranjaHoraria ?? '')) {
    return datosInvalidos(res, 'idFranjaHoraria es obligatorio y tiene que ser un identificador válido');
  }
  if (idFranjaHoraria === turno.idFranjaHoraria) {
    return datosInvalidos(res, 'Ya tenés el turno en esa franja');
  }

  const nueva = await prisma.franjaHoraria.findUnique({ where: { idFranjaHoraria } });
  if (!nueva) {
    return res.status(404).json({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'La franja no existe' } });
  }
  if (nueva.idInstitucion !== turno.franjaHoraria.idInstitucion) {
    return datosInvalidos(res, 'Elegí un horario del mismo hospital');
  }
  if (turno.alerta) {
    const { necesidad, decisionTurnos } = turno.alerta.convocatoria;
    // TAREA-13: si la necesidad se cubrió y el hospital le pidió reprogramar, puede elegir cualquier día
    if (decisionTurnos !== 'reprogramar' && nueva.fecha > necesidad.fechaLimite) {
      return datosInvalidos(res, `La necesidad es hasta el ${formatearFecha(necesidad.fechaLimite)}: elegí una franja anterior`);
    }
  } else {
    const motivo = motivoParaNoReservar(await obtenerHabilitacion(turno.idDonante), formatearFecha(nueva.fecha));
    if (motivo) return res.status(409).json({ error: { codigo: 'CONFLICTO', mensaje: motivo } });
  }

  let actualizado;
  try {
    actualizado = await prisma.$transaction(async (tx) => {
      // Ocupa el lugar nuevo solo si queda cupo (mismo control que al reservar)...
      await ocuparLugar(tx, idFranjaHoraria);
      // ...y libera el viejo: el lugar vuelve a quedar disponible
      await tx.franjaHoraria.update({
        where: { idFranjaHoraria: turno.idFranjaHoraria },
        data: { cupoOcupado: { decrement: 1 } },
      });
      return tx.turno.update({
        where: { idTurno: turno.idTurno },
        // Cambió el día: el recordatorio se vuelve a mandar el día anterior al nuevo turno
        data: { idFranjaHoraria, recordatorioEnviadoEn: null },
        include: { franjaHoraria: true },
      });
    });
  } catch (err) {
    if (err instanceof ErrorReserva) {
      return res.status(err.status).json({ error: { codigo: err.codigo, mensaje: err.message } });
    }
    throw err;
  }

  res.json(mapearTurno(actualizado));
});

// POST /api/turnos/:idTurno/cancelar: el donante avisa que no va.
// El lugar vuelve a quedar disponible y, si vino por una convocatoria, la alerta pasa a "rechazada" (no se lo penaliza)
router.post('/:idTurno/cancelar', autenticar, autorizar('donante'), async (req, res) => {
  const turno = await buscarTurnoPropio(req.params.idTurno, req.usuario.id);
  if (!turno) {
    return res.status(404).json({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'No tenés ese turno' } });
  }
  const motivo = motivoParaNoCambiar(turno);
  if (motivo) {
    return res.status(409).json({ error: { codigo: 'CONFLICTO', mensaje: motivo } });
  }

  const cancelado = await prisma.$transaction(async (tx) => {
    await tx.franjaHoraria.update({
      where: { idFranjaHoraria: turno.idFranjaHoraria },
      data: { cupoOcupado: { decrement: 1 } },
    });
    if (turno.idAlerta) {
      await tx.alerta.update({
        where: { idAlerta: turno.idAlerta },
        data: { estado: 'rechazada', respondidaEn: new Date() },
      });
    }
    return tx.turno.update({
      where: { idTurno: turno.idTurno },
      data: { estado: 'cancelado' },
      include: { franjaHoraria: true },
    });
  });

  res.json(mapearTurno(cancelado));
});

module.exports = router;
