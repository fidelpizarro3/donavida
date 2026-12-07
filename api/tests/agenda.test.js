process.env.JWT_SECRET = 'secreto_de_prueba_para_los_tests_de_agenda';

const request = require('supertest');
const jwt = require('jsonwebtoken');

// Base simulada: cada test decide qué devuelve cada consulta
jest.mock('../src/lib/prisma', () => ({
  usuarioInstitucion: { findFirst: jest.fn() },
  institucion: { findUnique: jest.fn() },
  donante: { findUnique: jest.fn() },
  franjaHoraria: {
    create: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(),
    update: jest.fn(), updateMany: jest.fn(), fields: { cupoTotal: 'cupoTotal' },
  },
  turno: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
  alerta: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn(), updateManyAndReturn: jest.fn(), findMany: jest.fn() },
  donacion: { create: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  necesidad: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  // TAREA-13: al cubrirse la necesidad se cierra la convocatoria y se guarda con qué se cubrió
  convocatoria: { updateMany: jest.fn() },
  transferencia: { count: jest.fn() },
  $transaction: jest.fn(),
}));
// Las funciones de otras tareas se simulan: acá se prueba que se llamen bien
jest.mock('../src/services/habilitacion', () => ({
  ...jest.requireActual('../src/services/habilitacion'),
  obtenerHabilitacion: jest.fn(),
  registrarDonacion: jest.fn(),
}));
jest.mock('../src/services/unidades', () => ({
  ...jest.requireActual('../src/services/unidades'),
  registrarIngresoUnidad: jest.fn(),
}));
jest.mock('../src/lib/correo', () => ({ enviarCorreoRecordatorio: jest.fn() }));

const prisma = require('../src/lib/prisma');
const { obtenerHabilitacion, registrarDonacion } = require('../src/services/habilitacion');
const { registrarIngresoUnidad } = require('../src/services/unidades');
const { enviarCorreoRecordatorio } = require('../src/lib/correo');
const app = require('../src/app');
const { enviarRecordatorios, fechaConDia } = require('../src/services/recordatorios');
const { obtenerFechaHoy } = require('../src/utils/validaciones');
const { parsearFecha, formatearFecha } = require('../src/utils/formateadores');

const ID_USUARIO = '11111111-1111-4111-8111-111111111111';
const ID_DONANTE = '22222222-2222-4222-8222-222222222222';
const ID_ALERTA = '33333333-3333-4333-8333-333333333333';
const ID_INSTITUCION = '44444444-4444-4444-8444-444444444444';
const ID_FRANJA = '55555555-5555-4555-8555-555555555555';
const ID_OTRA_FRANJA = '66666666-6666-4666-8666-666666666666';
const ID_TURNO = '77777777-7777-4777-8777-777777777777';
const ID_NECESIDAD = '88888888-8888-4888-8888-888888888888';

const tokenDe = (rol) => jwt.sign({ sub: ID_USUARIO, rol }, process.env.JWT_SECRET, { expiresIn: '1h' });
const TOKEN_DONANTE = tokenDe('donante');
const TOKEN_INSTITUCION = tokenDe('institucion');

const HOY = parsearFecha(obtenerFechaHoy());
const enDias = (dias) => new Date(HOY.getTime() + dias * 86400000);

const FRANJA = {
  idFranjaHoraria: ID_FRANJA,
  idInstitucion: ID_INSTITUCION,
  fecha: enDias(2),
  horaInicio: new Date('1970-01-01T08:00:00Z'),
  horaFin: new Date('1970-01-01T11:00:00Z'),
  cupoTotal: 10,
  cupoOcupado: 3,
  cerrada: false,
};
const NECESIDAD = { idNecesidad: ID_NECESIDAD, idInstitucion: ID_INSTITUCION, estado: 'abierta', fechaLimite: enDias(10), unidadesSolicitadas: 3, unidadesCubiertas: 1 };

const turno = (datos = {}) => ({
  idTurno: ID_TURNO,
  idFranjaHoraria: ID_FRANJA,
  idDonante: ID_DONANTE,
  idAlerta: ID_ALERTA,
  estado: 'reservado',
  codigoQr: 'qr',
  franjaHoraria: FRANJA,
  alerta: { convocatoria: { idNecesidad: ID_NECESIDAD, necesidad: NECESIDAD } },
  // Ya donó antes: su grupo lo verificó un laboratorio
  donante: { idDonante: ID_DONANTE, grupoSanguineo: 'O', factorRh: 'negativo', grupoVerificado: true, documento: '30111222', usuario: { nombre: 'Ana', apellido: 'Paz' } },
  ...datos,
});

beforeEach(() => {
  jest.resetAllMocks();
  prisma.$transaction.mockImplementation((operaciones) => operaciones(prisma));
  prisma.usuarioInstitucion.findFirst.mockResolvedValue({ idInstitucion: ID_INSTITUCION });
  prisma.donante.findUnique.mockResolvedValue({ idDonante: ID_DONANTE });
  prisma.franjaHoraria.updateMany.mockResolvedValue({ count: 1 });
  prisma.turno.update.mockImplementation(async ({ data }) => ({ ...turno(), ...data, franjaHoraria: FRANJA }));
  prisma.donacion.create.mockImplementation(async ({ data }) => ({ idDonacion: 'don-1', ...data }));
  prisma.necesidad.findUnique.mockResolvedValue(NECESIDAD);
});

describe('Franjas: la institución carga su agenda', () => {
  const abrir = (body) => request(app).post('/api/franjas').set('Authorization', `Bearer ${TOKEN_INSTITUCION}`).send(body);

  test('abre una franja con fecha, horario y cupo', async () => {
    prisma.franjaHoraria.create.mockImplementation(async ({ data }) => ({ idFranjaHoraria: ID_FRANJA, cupoOcupado: 0, cerrada: false, ...data }));
    const res = await abrir({ fecha: '2099-01-10', horaInicio: '08:00', horaFin: '11:00', cupoTotal: 12 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ horaInicio: '08:00', horaFin: '11:00', cupoTotal: 12, cupoLibre: 12 });
  });

  test.each([
    [{ fecha: '2000-01-10', horaInicio: '08:00', horaFin: '11:00', cupoTotal: 12 }],
    [{ fecha: '2099-01-10', horaInicio: '11:00', horaFin: '08:00', cupoTotal: 12 }],
    [{ fecha: '2099-01-10', horaInicio: '08:00', horaFin: '11:00', cupoTotal: 0 }],
  ])('rechaza datos inválidos: %j', async (body) => {
    expect((await abrir(body)).status).toBe(400);
    expect(prisma.franjaHoraria.create).not.toHaveBeenCalled();
  });

  test('a los donantes solo se les ofrecen franjas abiertas y con lugar', async () => {
    prisma.institucion.findUnique.mockResolvedValue({ estado: 'aprobada' });
    prisma.franjaHoraria.findMany.mockResolvedValue([]);
    const res = await request(app).get(`/api/franjas/disponibles?idInstitucion=${ID_INSTITUCION}`).set('Authorization', `Bearer ${TOKEN_DONANTE}`);
    expect(res.status).toBe(200);
    const { where } = prisma.franjaHoraria.findMany.mock.calls[0][0];
    expect(where).toMatchObject({ cerrada: false, cupoOcupado: { lt: 'cupoTotal' } });
  });
});

describe('Turnos: reservar', () => {
  const reservar = () => request(app).post('/api/turnos').set('Authorization', `Bearer ${TOKEN_DONANTE}`)
    .send({ idAlerta: ID_ALERTA, idFranjaHoraria: ID_FRANJA });

  beforeEach(() => {
    prisma.alerta.findUnique.mockResolvedValue({ idDonante: ID_DONANTE, estado: 'aceptada', convocatoria: { necesidad: NECESIDAD } });
    prisma.franjaHoraria.findUnique.mockResolvedValue(FRANJA);
    obtenerHabilitacion.mockResolvedValue({ habilitado: true });
    prisma.turno.create.mockImplementation(async ({ data }) => ({ idTurno: ID_TURNO, ...data, franjaHoraria: FRANJA }));
  });

  test('con la alerta aceptada reserva y ocupa un lugar', async () => {
    const res = await reservar();
    expect(res.status).toBe(201);
    expect(prisma.franjaHoraria.updateMany.mock.calls[0][0].data).toEqual({ cupoOcupado: { increment: 1 } });
    expect(res.body.idAlerta).toBe(ID_ALERTA);
  });

  test('si la franja se llenó, no reserva', async () => {
    prisma.franjaHoraria.updateMany.mockResolvedValue({ count: 0 });
    const res = await reservar();
    expect(res.status).toBe(409);
    expect(prisma.turno.create).not.toHaveBeenCalled();
  });

  test('sin aceptar la alerta no puede reservar', async () => {
    prisma.alerta.findUnique.mockResolvedValue({ idDonante: ID_DONANTE, estado: 'enviada', convocatoria: { necesidad: NECESIDAD } });
    expect((await reservar()).status).toBe(409);
  });
});

describe('Turnos: reprogramar y cancelar (el lugar vuelve a quedar disponible)', () => {
  beforeEach(() => {
    prisma.turno.findFirst.mockResolvedValue(turno());
  });

  test('reprogramar ocupa la franja nueva y libera la vieja', async () => {
    prisma.franjaHoraria.findUnique.mockResolvedValue({ ...FRANJA, idFranjaHoraria: ID_OTRA_FRANJA, fecha: enDias(3) });
    const res = await request(app).patch(`/api/turnos/${ID_TURNO}`).set('Authorization', `Bearer ${TOKEN_DONANTE}`)
      .send({ idFranjaHoraria: ID_OTRA_FRANJA });

    expect(res.status).toBe(200);
    expect(prisma.franjaHoraria.updateMany.mock.calls[0][0].where.idFranjaHoraria).toBe(ID_OTRA_FRANJA);
    expect(prisma.franjaHoraria.update).toHaveBeenCalledWith({ where: { idFranjaHoraria: ID_FRANJA }, data: { cupoOcupado: { decrement: 1 } } });
    // Cambió el día: el recordatorio se vuelve a mandar
    expect(prisma.turno.update.mock.calls[0][0].data).toEqual({ idFranjaHoraria: ID_OTRA_FRANJA, recordatorioEnviadoEn: null });
  });

  test('no se puede reprogramar a otro hospital ni después de la fecha límite', async () => {
    const patch = () => request(app).patch(`/api/turnos/${ID_TURNO}`).set('Authorization', `Bearer ${TOKEN_DONANTE}`).send({ idFranjaHoraria: ID_OTRA_FRANJA });
    prisma.franjaHoraria.findUnique.mockResolvedValue({ ...FRANJA, idInstitucion: 'otra' });
    expect((await patch()).status).toBe(400);
    prisma.franjaHoraria.findUnique.mockResolvedValue({ ...FRANJA, fecha: enDias(30) });
    expect((await patch()).status).toBe(400);
    expect(prisma.franjaHoraria.updateMany).not.toHaveBeenCalled();
  });

  test('cancelar libera el lugar y marca la alerta como rechazada', async () => {
    const res = await request(app).post(`/api/turnos/${ID_TURNO}/cancelar`).set('Authorization', `Bearer ${TOKEN_DONANTE}`);
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('cancelado');
    expect(prisma.franjaHoraria.update).toHaveBeenCalledWith({ where: { idFranjaHoraria: ID_FRANJA }, data: { cupoOcupado: { decrement: 1 } } });
    expect(prisma.alerta.update.mock.calls[0][0].data.estado).toBe('rechazada');
  });

  test('un turno que ya pasó o no está reservado no se puede cambiar', async () => {
    prisma.turno.findFirst.mockResolvedValue(turno({ franjaHoraria: { ...FRANJA, fecha: enDias(-1) } }));
    expect((await request(app).post(`/api/turnos/${ID_TURNO}/cancelar`).set('Authorization', `Bearer ${TOKEN_DONANTE}`)).status).toBe(409);
    prisma.turno.findFirst.mockResolvedValue(turno({ estado: 'cancelado' }));
    expect((await request(app).post(`/api/turnos/${ID_TURNO}/cancelar`).set('Authorization', `Bearer ${TOKEN_DONANTE}`)).status).toBe(409);
  });

  test('solo busca turnos del propio donante', async () => {
    prisma.turno.findFirst.mockResolvedValue(null);
    const res = await request(app).post(`/api/turnos/${ID_TURNO}/cancelar`).set('Authorization', `Bearer ${TOKEN_DONANTE}`);
    expect(res.status).toBe(404);
    expect(prisma.turno.findFirst.mock.calls[0][0].where).toEqual({ idTurno: ID_TURNO, donante: { idUsuario: ID_USUARIO } });
  });
});

describe('Turnos del día para el hospital', () => {
  test('lista los turnos de una fecha de mi institución, sin los cancelados', async () => {
    prisma.turno.findMany.mockResolvedValue([turno({ donacion: null })]);
    const res = await request(app).get('/api/turnos?fecha=2099-01-10').set('Authorization', `Bearer ${TOKEN_INSTITUCION}`);
    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({ donante: { nombre: 'Ana', documento: '30111222' }, resultadoDonacion: null });
    const { where } = prisma.turno.findMany.mock.calls[0][0];
    expect(where).toEqual({ estado: { not: 'cancelado' }, franjaHoraria: { idInstitucion: ID_INSTITUCION, fecha: parsearFecha('2099-01-10') } });
  });
});

describe('DV-11: registro de la donación', () => {
  const registrar = (body) => request(app).post('/api/donaciones').set('Authorization', `Bearer ${TOKEN_INSTITUCION}`)
    .send({ idTurno: ID_TURNO, ...body });

  beforeEach(() => {
    // Turno de hoy
    prisma.turno.findFirst.mockResolvedValue(turno({ franjaHoraria: { ...FRANJA, fecha: HOY } }));
    registrarIngresoUnidad.mockResolvedValue({ unidad: { codigo: 'U-ABC', componente: 'globulos_rojos', fechaVencimiento: enDias(42) } });
    registrarDonacion.mockResolvedValue({ aptoDesde: '2099-03-01' });
    // TAREA-13: la suma y el cierre van por sumarCobertura (services/cierreNecesidad.js)
    prisma.necesidad.updateMany.mockResolvedValue({ count: 1 });
    prisma.donacion.count.mockResolvedValue(1);
    prisma.transferencia.count.mockResolvedValue(0);
    prisma.convocatoria.updateMany.mockResolvedValue({ count: 1 });
    prisma.alerta.updateMany.mockResolvedValue({ count: 0 });
    prisma.alerta.updateManyAndReturn.mockResolvedValue([]);
  });

  test('si donó: crea la donación, la unidad (DV-5), suma a la necesidad y arranca la espera (DV-3)', async () => {
    const res = await registrar({ resultado: 'realizada' });

    expect(res.status).toBe(201);
    expect(prisma.donacion.create.mock.calls[0][0].data).toMatchObject({ resultado: 'realizada', idDonante: ID_DONANTE, idInstitucion: ID_INSTITUCION });
    expect(prisma.turno.update.mock.calls[0][0].data).toEqual({ estado: 'asistio' });
    expect(registrarIngresoUnidad).toHaveBeenCalledWith(
      expect.objectContaining({ idDonacion: 'don-1', grupoSanguineo: 'O', factorRh: 'negativo', componente: 'globulos_rojos' }),
      prisma
    );
    // Suma 1 a lo cubierto de la necesidad, solo si sigue abierta (TAREA-13: misma función que las transferencias)
    expect(prisma.necesidad.updateMany).toHaveBeenCalledWith({
      where: { idNecesidad: ID_NECESIDAD, estado: 'abierta' },
      data: { unidadesCubiertas: { increment: 1 } },
    });
    expect(prisma.necesidad.updateMany).toHaveBeenCalledTimes(1); // todavía falta: no se cierra
    expect(registrarDonacion).toHaveBeenCalledWith(ID_DONANTE, expect.objectContaining({ grupoSanguineo: 'O', factorRh: 'negativo' }));
    expect(res.body).toMatchObject({ unidad: { codigo: 'U-ABC' }, aptoDesde: '2099-03-01' });
  });

  test('con la última unidad que faltaba, la necesidad queda cubierta y se agradece a los que no fueron (TAREA-13)', async () => {
    const completa = { ...NECESIDAD, unidadesCubiertas: 3 };
    prisma.necesidad.findUnique
      .mockResolvedValueOnce(completa) // después de sumar
      .mockResolvedValueOnce(completa) // cerrarSiCubierta
      .mockResolvedValue({ ...completa, estado: 'cubierta' }); // cómo quedó
    const res = await registrar({ resultado: 'realizada' });

    expect(res.status).toBe(201);
    expect(prisma.necesidad.updateMany).toHaveBeenNthCalledWith(2, {
      where: { idNecesidad: ID_NECESIDAD, estado: 'abierta' },
      data: { estado: 'cubierta', cerradaEn: expect.any(Date), cubiertaCon: 'donantes' },
    });
    expect(prisma.convocatoria.updateMany).toHaveBeenCalledWith({
      where: { idNecesidad: ID_NECESIDAD, estado: 'enviada', mantenerAbierta: false },
      data: { estado: 'cerrada' },
    });
    expect(prisma.alerta.updateManyAndReturn).toHaveBeenCalled(); // el agradecimiento, después de guardar
  });

  test('si no sabía su grupo, hay que cargar el del laboratorio y se completa', async () => {
    prisma.turno.findFirst.mockResolvedValue(turno({ franjaHoraria: { ...FRANJA, fecha: HOY }, donante: { grupoSanguineo: null, factorRh: null, grupoVerificado: false } }));
    expect((await registrar({ resultado: 'realizada' })).status).toBe(400);

    const res = await registrar({ resultado: 'realizada', grupoSanguineo: 'A', factorRh: 'positivo' });
    expect(res.status).toBe(201);
    expect(prisma.donacion.create.mock.calls.at(-1)[0].data).toMatchObject({ grupoConfirmado: 'A', factorRhConfirmado: 'positivo' });
    expect(registrarDonacion).toHaveBeenCalledWith(ID_DONANTE, expect.objectContaining({ grupoSanguineo: 'A', factorRh: 'positivo' }));
  });

  test('un grupo declarado no alcanza para rotular la unidad: va el del laboratorio, aunque sea otro', async () => {
    prisma.turno.findFirst.mockResolvedValue(turno({ franjaHoraria: { ...FRANJA, fecha: HOY }, donante: { grupoSanguineo: 'O', factorRh: 'positivo', grupoVerificado: false } }));
    const sinGrupo = await registrar({ resultado: 'realizada' });
    expect(sinGrupo.status).toBe(400);
    expect(sinGrupo.body.error.mensaje).toContain('declarado');

    registrarDonacion.mockResolvedValue({
      aptoDesde: '2099-03-01',
      grupo: { grupoSanguineo: 'A', factorRh: 'positivo', corregido: true, anterior: { grupoSanguineo: 'O', factorRh: 'positivo', verificado: false } },
    });
    const res = await registrar({ resultado: 'realizada', grupoSanguineo: 'A', factorRh: 'positivo' });
    expect(res.status).toBe(201);
    expect(registrarIngresoUnidad).toHaveBeenCalledWith(expect.objectContaining({ grupoSanguineo: 'A', factorRh: 'positivo' }), prisma);
    // El hospital se entera de que el grupo declarado estaba mal
    expect(res.body.grupo).toMatchObject({ corregido: true, anterior: { grupoSanguineo: 'O' } });
  });

  test('de un turno espontáneo, la unidad va al stock pero no suma a ninguna necesidad', async () => {
    prisma.turno.findFirst.mockResolvedValue(turno({ franjaHoraria: { ...FRANJA, fecha: HOY }, idAlerta: null, alerta: null }));
    const res = await registrar({ resultado: 'realizada' });
    expect(res.status).toBe(201);
    expect(registrarIngresoUnidad).toHaveBeenCalled();
    expect(registrarDonacion).toHaveBeenCalled();
    expect(prisma.necesidad.updateMany).not.toHaveBeenCalled();
  });

  test('si lo rechaza el control médico: queda registrado pero no genera unidad ni espera', async () => {
    const res = await registrar({ resultado: 'rechazada' });
    expect(res.status).toBe(201);
    expect(prisma.donacion.create.mock.calls[0][0].data.resultado).toBe('rechazada');
    expect(registrarIngresoUnidad).not.toHaveBeenCalled();
    expect(registrarDonacion).not.toHaveBeenCalled();
  });

  test('si no se presentó: turno ausente, sin donación ni penalización', async () => {
    const res = await registrar({ resultado: 'ausente' });
    expect(res.status).toBe(201);
    expect(res.body.estadoTurno).toBe('ausente');
    expect(prisma.donacion.create).not.toHaveBeenCalled();
    expect(registrarDonacion).not.toHaveBeenCalled();
  });

  test('no se registra dos veces ni un turno de otro día futuro', async () => {
    prisma.turno.findFirst.mockResolvedValue(turno({ estado: 'asistio' }));
    expect((await registrar({ resultado: 'realizada' })).status).toBe(409);
    prisma.turno.findFirst.mockResolvedValue(turno()); // franja en 2 días
    expect((await registrar({ resultado: 'realizada' })).status).toBe(409);
    expect(prisma.donacion.create).not.toHaveBeenCalled();
  });

  test('un resultado inválido da 400', async () => {
    expect((await registrar({ resultado: 'quizas' })).status).toBe(400);
  });
});

describe('Turno espontáneo: reservar sin que lo convoquen', () => {
  const ID_OTRA_INSTITUCION = '99999999-9999-4999-8999-999999999999';
  const reservar = () => request(app).post('/api/turnos/espontaneos').set('Authorization', `Bearer ${TOKEN_DONANTE}`)
    .send({ idFranjaHoraria: ID_FRANJA });
  const franjaEn = (dias, estado = 'aprobada') => ({ ...FRANJA, fecha: enDias(dias), institucion: { estado, nombre: 'Hospital Central', direccion: 'Av. 1', latitud: '-34.6', longitud: '-58.4' } });

  beforeEach(() => {
    prisma.franjaHoraria.findUnique.mockResolvedValue(franjaEn(2));
    prisma.turno.findFirst.mockResolvedValue(null); // no tiene otro turno reservado
    obtenerHabilitacion.mockResolvedValue({ habilitado: true, cuestionarioCompleto: true, aptoDesde: null });
    prisma.turno.create.mockImplementation(async ({ data }) => ({ idTurno: ID_TURNO, ...data, franjaHoraria: franjaEn(2) }));
  });

  test('habilitado: reserva sin alerta, ocupa un lugar y devuelve el hospital', async () => {
    const res = await reservar();
    expect(res.status).toBe(201);
    expect(prisma.turno.create.mock.calls[0][0].data).toMatchObject({ idAlerta: null, estado: 'reservado', idDonante: ID_DONANTE });
    expect(prisma.franjaHoraria.updateMany.mock.calls[0][0].data).toEqual({ cupoOcupado: { increment: 1 } });
    expect(res.body).toMatchObject({ espontaneo: true, idAlerta: null, institucion: { nombre: 'Hospital Central', latitud: -34.6 } });
  });

  test('si ya tiene un turno reservado, primero lo cambia o lo cancela', async () => {
    prisma.turno.findFirst.mockResolvedValue(turno());
    const res = await reservar();
    expect(res.status).toBe(409);
    expect(res.body.error.mensaje).toMatch(/^Ya tenés un turno el /);
    expect(prisma.turno.create).not.toHaveBeenCalled();
  });

  test('si está esperando (por ejemplo, los 2 meses), puede reservar para desde el día que vuelve a poder donar', async () => {
    obtenerHabilitacion.mockResolvedValue({ habilitado: false, cuestionarioCompleto: true, aptoDesde: formatearFecha(enDias(5)), motivo: 'Donó sangre' });
    let res = await reservar(); // la franja es en 2 días: todavía no puede
    expect(res.status).toBe(409);
    expect(res.body.error.mensaje).toMatch(/^Podés volver a donar desde el .*elegí un horario desde ese día$/);

    prisma.franjaHoraria.findUnique.mockResolvedValue(franjaEn(7));
    res = await reservar();
    expect(res.status).toBe(201);
  });

  test('sin el cuestionario, o con un impedimento sin fecha de fin, no puede reservar', async () => {
    obtenerHabilitacion.mockResolvedValue({ habilitado: false, cuestionarioCompleto: false, aptoDesde: null, motivo: 'Todavía no respondiste el cuestionario de aptitud' });
    const res = await reservar();
    expect(res.status).toBe(409);
    expect(res.body.error.mensaje).toBe('Hoy no estás habilitado para donar: Todavía no respondiste el cuestionario de aptitud');
  });

  test('una franja de una institución que no está aprobada no existe para el donante', async () => {
    prisma.franjaHoraria.findUnique.mockResolvedValue(franjaEn(2, 'pendiente'));
    expect((await reservar()).status).toBe(404);
  });

  test('si la franja se llenó justo, no reserva', async () => {
    prisma.franjaHoraria.updateMany.mockResolvedValue({ count: 0 });
    expect((await reservar()).status).toBe(409);
    expect(prisma.turno.create).not.toHaveBeenCalled();
  });

  test('cancelarlo libera el lugar y no toca ninguna alerta (no vino por una convocatoria)', async () => {
    prisma.turno.findFirst.mockResolvedValue(turno({ idAlerta: null, alerta: null }));
    const res = await request(app).post(`/api/turnos/${ID_TURNO}/cancelar`).set('Authorization', `Bearer ${TOKEN_DONANTE}`);
    expect(res.status).toBe(200);
    expect(prisma.franjaHoraria.update).toHaveBeenCalledWith({ where: { idFranjaHoraria: ID_FRANJA }, data: { cupoOcupado: { decrement: 1 } } });
    expect(prisma.alerta.update).not.toHaveBeenCalled();
  });

  test('reprogramarlo no tiene fecha límite de necesidad, pero sí la de su habilitación', async () => {
    prisma.turno.findFirst.mockResolvedValue(turno({ idAlerta: null, alerta: null }));
    prisma.franjaHoraria.findUnique.mockResolvedValue({ ...FRANJA, idFranjaHoraria: ID_OTRA_FRANJA, fecha: enDias(30) });
    const patch = () => request(app).patch(`/api/turnos/${ID_TURNO}`).set('Authorization', `Bearer ${TOKEN_DONANTE}`).send({ idFranjaHoraria: ID_OTRA_FRANJA });
    expect((await patch()).status).toBe(200);

    obtenerHabilitacion.mockResolvedValue({ habilitado: false, cuestionarioCompleto: true, aptoDesde: formatearFecha(enDias(40)), motivo: 'Donó sangre' });
    expect((await patch()).status).toBe(409);
  });

  test('en la agenda del hospital se ve que fue espontáneo y si el grupo está verificado', async () => {
    prisma.turno.findMany.mockResolvedValue([turno({ idAlerta: null, alerta: null, donacion: null })]);
    const res = await request(app).get('/api/turnos?fecha=2099-01-10').set('Authorization', `Bearer ${TOKEN_INSTITUCION}`);
    expect(res.body[0]).toMatchObject({ espontaneo: true, donante: { grupoVerificado: true } });
  });

  describe('GET /api/franjas/cercanas: dónde puede ir a donar', () => {
    const cercanas = () => request(app).get('/api/franjas/cercanas').set('Authorization', `Bearer ${TOKEN_DONANTE}`);
    const institucion = (idInstitucion, nombre, latitud, longitud) => ({ idInstitucion, nombre, direccion: 'Calle 1', latitud, longitud });
    // El donante vive en Plaza de Mayo; el Central está a ~1 km y el Regional, en La Plata (~50 km)
    const CENTRAL = institucion(ID_INSTITUCION, 'Hospital Central', '-34.603722', '-58.381592');
    const REGIONAL = institucion(ID_OTRA_INSTITUCION, 'Hospital Regional', '-34.921450', '-57.954530');

    beforeEach(() => {
      prisma.donante.findUnique.mockResolvedValue({ idDonante: ID_DONANTE, latitud: '-34.608147', longitud: '-58.370226' });
      prisma.franjaHoraria.findMany.mockResolvedValue([
        { ...FRANJA, idFranjaHoraria: 'f-regional', institucion: REGIONAL },
        { ...FRANJA, institucion: CENTRAL },
        { ...FRANJA, idFranjaHoraria: 'f-central-2', fecha: enDias(3), institucion: CENTRAL },
      ]);
    });

    test('los centros con horarios libres, del más cercano al más lejano', async () => {
      const res = await cercanas();
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ puedeReservar: true, desde: obtenerFechaHoy(), motivo: null });
      expect(res.body.instituciones.map((i) => i.nombre)).toEqual(['Hospital Central', 'Hospital Regional']);
      expect(res.body.instituciones[0].franjas).toHaveLength(2);
      expect(res.body.instituciones[0].distanciaKm).toBeLessThan(2);
      // Solo franjas abiertas, con lugar, de instituciones aprobadas
      const { where } = prisma.franjaHoraria.findMany.mock.calls[0][0];
      expect(where).toMatchObject({ cerrada: false, cupoOcupado: { lt: 'cupoTotal' }, institucion: { estado: 'aprobada' } });
    });

    test('si está esperando, busca horarios desde el día que vuelve a poder donar', async () => {
      const vuelve = formatearFecha(enDias(20));
      obtenerHabilitacion.mockResolvedValue({ habilitado: false, cuestionarioCompleto: true, aptoDesde: vuelve, motivo: 'Donó sangre el 01/12/2026' });
      const res = await cercanas();
      expect(res.body).toMatchObject({ puedeReservar: true, desde: vuelve, motivo: 'Donó sangre el 01/12/2026' });
      expect(prisma.franjaHoraria.findMany.mock.calls[0][0].where.fecha.gte).toEqual(parsearFecha(vuelve));
    });

    test('sin el cuestionario no puede reservar: dice por qué y no busca horarios', async () => {
      obtenerHabilitacion.mockResolvedValue({ habilitado: false, cuestionarioCompleto: false, aptoDesde: null, motivo: 'Todavía no respondiste el cuestionario de aptitud' });
      const res = await cercanas();
      expect(res.body).toEqual({ puedeReservar: false, desde: null, motivo: 'Todavía no respondiste el cuestionario de aptitud', instituciones: [] });
      expect(prisma.franjaHoraria.findMany).not.toHaveBeenCalled();
    });
  });
});

describe('DV-11: historial del donante', () => {
  test('muestra dónde donó, cuándo y desde qué fecha puede volver', async () => {
    prisma.donacion.findMany.mockResolvedValue([
      { idDonacion: 'd1', fecha: new Date('2026-09-01'), resultado: 'realizada', grupoConfirmado: 'A', factorRhConfirmado: 'positivo', institucion: { nombre: 'Hospital Central', direccion: 'Av. 1' } },
      { idDonacion: 'd2', fecha: new Date('2026-05-01'), resultado: 'rechazada', institucion: { nombre: 'Hospital Central', direccion: 'Av. 1' } },
    ]);
    obtenerHabilitacion.mockResolvedValue({ habilitado: false, aptoDesde: '2026-10-27', motivo: 'Donó sangre' });

    const res = await request(app).get('/api/donaciones/mias').set('Authorization', `Bearer ${TOKEN_DONANTE}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ habilitado: false, aptoDesde: '2026-10-27', totalDonaciones: 1 });
    // Con el grupo que determinó el laboratorio en esa donación
    expect(res.body.donaciones[0]).toMatchObject({ fecha: '2026-09-01', institucion: { nombre: 'Hospital Central' }, grupoSanguineo: 'A', factorRh: 'positivo' });
  });
});

describe('Recordatorio el día anterior', () => {
  test('manda el correo con la dirección y cómo llegar, y no lo repite', async () => {
    prisma.turno.findMany.mockResolvedValue([{
      idTurno: ID_TURNO,
      franjaHoraria: { ...FRANJA, institucion: { nombre: 'Hospital Central', direccion: 'Av. Argentina 1400', latitud: '-38.95', longitud: '-68.05' } },
      donante: { idUsuario: ID_USUARIO, avisoPush: false, usuario: { email: 'ana@mail.com', nombre: 'Ana' } },
    }]);

    expect(await enviarRecordatorios()).toBe(1);
    expect(enviarCorreoRecordatorio).toHaveBeenCalledWith(expect.objectContaining({
      direccion: 'Av. Argentina 1400',
      horaInicio: '08:00',
      enlaceMapa: 'https://www.google.com/maps/search/?api=1&query=-38.95,-68.05',
    }));
    // Solo turnos de mañana que todavía no lo recibieron
    expect(prisma.turno.findMany.mock.calls[0][0].where).toMatchObject({ estado: 'reservado', recordatorioEnviadoEn: null });
    expect(prisma.turno.update.mock.calls[0][0].data.recordatorioEnviadoEn).toBeInstanceOf(Date);
  });

  test('la fecha se escribe con el día de la semana', () => {
    expect(fechaConDia('2026-10-21')).toBe('miércoles 21/10');
  });
});
