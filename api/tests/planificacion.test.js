process.env.JWT_SECRET = 'secreto_de_prueba_para_los_tests_de_planificacion';

const request = require('supertest');
const jwt = require('jsonwebtoken');

// Base simulada: cada test decide qué devuelve cada consulta
jest.mock('../src/lib/prisma', () => ({
  usuarioInstitucion: { findFirst: jest.fn() },
  unidadSangre: { findMany: jest.fn() },
  necesidad: { findMany: jest.fn() },
  movimientoUnidad: { findMany: jest.fn(), count: jest.fn() },
  transferenciaItem: { findMany: jest.fn() },
  alerta: { count: jest.fn() },
  donacion: { count: jest.fn() },
}));

const prisma = require('../src/lib/prisma');
const app = require('../src/app');
const { obtenerFechaHoy } = require('../src/utils/validaciones');
const { formatearFecha, parsearFecha } = require('../src/utils/formateadores');
const {
  armarPeriodos, proyectar, resumir, validarSupuestos,
} = require('../src/services/planificacion');

const HOY = obtenerFechaHoy();
const en = (dias) => formatearFecha(new Date(parsearFecha(HOY).getTime() + dias * 86400000));

const ID_USUARIO = '11111111-1111-4111-8111-111111111111';
const ID_INSTITUCION = '44444444-4444-4444-8444-444444444444';
const token = (rol) => jwt.sign({ sub: ID_USUARIO, rol }, process.env.JWT_SECRET, { expiresIn: '1h' });
const planificar = (body, rol = 'institucion') =>
  request(app).post('/api/panel/planificacion').set('Authorization', `Bearer ${token(rol)}`).send(body);

// Los supuestos por defecto (sin crecimiento, sin escenario, sin bajas)
const SUPUESTOS = validarSupuestos({}).supuestos;
const con = (cambios) => ({ ...SUPUESTOS, ...cambios });
// Un grupo como lo arma el servicio a partir del cuadro de TAREA-15 (usados y otrasFuentes: en los últimos 30 días)
const grupo = (usados, { utiles = 0, seVencenSinUsar = 0, otrasFuentes = 0, grupoSanguineo = 'O', factorRh = 'negativo' } = {}) =>
  ({ grupoSanguineo, factorRh, usados, otrasFuentes, utiles, seVencenSinUsar });

// Con una fecha fija los meses son siempre los mismos: diciembre (desde el 6), enero ... mayo
const DIA = '2026-12-06';
const calcular = ({ grupos, supuestos = SUPUESTOS, tasaPresentacion = 0.5, tasaVencimiento = 0 }) =>
  proyectar({ grupos, supuestos, tasaPresentacion, tasaVencimiento, hoy: DIA });

describe('Los 6 meses de la proyección', () => {
  test('el primero va desde hoy hasta fin de mes; los demás son meses completos', () => {
    const periodos = armarPeriodos(DIA);
    expect(periodos.map((p) => [p.mes, p.nombreMes, p.dias])).toEqual([
      ['2026-12', 'diciembre', 26],
      ['2027-01', 'enero', 31],
      ['2027-02', 'febrero', 28],
      ['2027-03', 'marzo', 31],
      ['2027-04', 'abril', 30],
      ['2027-05', 'mayo', 31],
    ]);
    expect(periodos[0]).toMatchObject({ desde: '2026-12-06', hasta: '2026-12-31' });
  });

  test('cuenta bien los años bisiestos', () => {
    expect(armarPeriodos('2028-01-15')[1]).toMatchObject({ mes: '2028-02', dias: 29 });
  });
});

describe('La fórmula', () => {
  test('consumo: lo usado en 30 días, al ritmo diario, por los días de cada mes', () => {
    const { periodos } = calcular({ grupos: [grupo(30)] }); // 1 por día
    expect(periodos.map((p) => p.consumo)).toEqual([26, 31, 28, 31, 30, 31]);
  });

  test('crecimiento: se acumula mes a mes (el primer mes va al ritmo de hoy)', () => {
    const { periodos } = calcular({ grupos: [grupo(30)], supuestos: con({ crecimientoMensual: 0.1 }) });
    expect(periodos[0].consumo).toBe(26);
    expect(periodos[1].consumo).toBe(34); // 31 × 1,1 = 34,1
    expect(periodos[2].consumo).toBe(34); // 28 × 1,21 = 33,88
  });

  test('"¿y si la demanda sube?" multiplica el consumo de todos los meses', () => {
    const { periodos } = calcular({ grupos: [grupo(30)], supuestos: con({ escenarioDemanda: 0.5 }) });
    expect(periodos[1].consumo).toBe(47); // 31 × 1,5 = 46,5
    expect(periodos[4].consumo).toBe(45); // 30 × 1,5
  });

  test('el stock de hoy que se llega a usar solo descuenta en el primer mes', () => {
    const { periodos } = calcular({ grupos: [grupo(30, { utiles: 10 })] });
    expect(periodos[0].donaciones).toBe(16); // 26 − 10
    expect(periodos[1].donaciones).toBe(31);
  });

  test('si el stock alcanza para el primer mes, ese mes no hacen falta donaciones', () => {
    const { periodos } = calcular({ grupos: [grupo(30, { utiles: 40 })] });
    expect(periodos[0]).toMatchObject({ donaciones: 0, aConvocar: 0 });
    expect(periodos[1].donaciones).toBe(31); // lo que sobra no pasa al mes siguiente
  });

  test('vencimiento: hay que recibir de más, porque una parte se vence', () => {
    const { periodos } = calcular({ grupos: [grupo(30)], tasaVencimiento: 0.2 });
    expect(periodos[1]).toMatchObject({ consumo: 31, aRecibir: 39, donaciones: 39 }); // 31 ÷ 0,8 = 38,75
    expect(periodos[1].perdidas).toBe(8); // 38,75 × 0,2 = 7,75
  });

  test('otras fuentes: lo que llega por fuera de DonaVida descuenta de las donaciones', () => {
    const { periodos } = calcular({ grupos: [grupo(30, { otrasFuentes: 24 })] });
    expect(periodos[1]).toMatchObject({ otrasFuentes: 25, donaciones: 6, aConvocar: 12 }); // 31 − 24,8 = 6,2
  });

  test('una baja de donantes también baja lo que llega por otras fuentes', () => {
    const { periodos } = calcular({ grupos: [grupo(30, { otrasFuentes: 24 })], supuestos: con({ bajas: { '2027-01': 0.5 } }) });
    expect(periodos[1]).toMatchObject({ otrasFuentes: 12, donaciones: 19, aConvocar: 76 }); // 31 − 12,4 = 18,6; 19 ÷ 0,25
  });

  test('el crecimiento de la demanda lo cubre DonaVida: las otras fuentes siguen al ritmo de hoy', () => {
    const { periodos } = calcular({ grupos: [grupo(30, { otrasFuentes: 30 })], supuestos: con({ crecimientoMensual: 0.1 }) });
    expect(periodos[0].donaciones).toBe(0); // 26 − 26
    expect(periodos[1].donaciones).toBe(3); // 34,1 − 31
  });

  test('el primer mes también se pierde el stock que se vence sin usarse', () => {
    const { periodos } = calcular({ grupos: [grupo(30, { seVencenSinUsar: 3 })] });
    expect(periodos[0].perdidas).toBe(3);
    expect(periodos[0].stockQueSeVence).toBe(3);
    expect(periodos[1].perdidas).toBe(0);
  });

  test('a convocar: donaciones ÷ tasa de presentación, para arriba', () => {
    const { periodos } = calcular({ grupos: [grupo(30)], tasaPresentacion: 0.3 });
    expect(periodos[1].aConvocar).toBe(104); // 31 ÷ 0,3 = 103,3
  });

  test('una división exacta no suma una persona por el redondeo (3 ÷ 0,3 = 10)', () => {
    const { periodos } = calcular({ grupos: [grupo(3)], tasaPresentacion: 0.3 });
    expect(periodos[4]).toMatchObject({ dias: 30, donaciones: 3, aConvocar: 10 });
  });

  test('una baja de donantes en un mes hace convocar a más gente solo ese mes', () => {
    const { periodos } = calcular({ grupos: [grupo(30)], supuestos: con({ bajas: { '2027-01': 0.5 } }) });
    expect(periodos[1]).toMatchObject({ baja: 0.5, tasaPresentacion: 0.25, aConvocar: 124 }); // 31 ÷ 0,25
    expect(periodos[2].aConvocar).toBe(56); // 28 ÷ 0,5
  });

  test('un refuerzo de donantes (una campaña) hace convocar a menos gente y suma por otras fuentes, solo ese mes', () => {
    const { periodos } = calcular({ grupos: [grupo(30, { otrasFuentes: 10 })], supuestos: con({ refuerzos: { '2027-03': 0.25 } }) });
    // marzo: tasa 0,5 × 1,25 = 0,625; otras fuentes 10,33 × 1,25 = 12,9; donaciones 31 − 12,9 = 18,1
    expect(periodos[3]).toMatchObject({ refuerzo: 0.25, tasaPresentacion: 0.625, otrasFuentes: 13, donaciones: 18, aConvocar: 29 });
    expect(periodos[4].tasaPresentacion).toBe(0.5);
  });

  test('la tasa de presentación con un refuerzo no pasa de 1: nadie dona dos veces', () => {
    const { periodos } = calcular({ grupos: [grupo(30)], tasaPresentacion: 0.8, supuestos: con({ refuerzos: { '2027-01': 0.5 } }) });
    expect(periodos[1]).toMatchObject({ tasaPresentacion: 1, donaciones: 31, aConvocar: 31 });
  });

  test('un cambio de la demanda en un mes puntual (un brote, menos cirugías) solo cambia ese mes', () => {
    const { periodos } = calcular({ grupos: [grupo(30)], supuestos: con({ demandaPorMes: { '2027-02': 0.5, '2027-04': -0.2 } }) });
    expect(periodos.map((p) => p.consumo)).toEqual([26, 31, 42, 31, 24, 31]); // febrero 28 × 1,5; abril 30 × 0,8
    expect(periodos[2].cambioDemanda).toBe(0.5);
  });

  test('el cambio de un mes se suma al de todos los meses y al crecimiento', () => {
    const { periodos } = calcular({
      grupos: [grupo(30)], supuestos: con({ crecimientoMensual: 0.1, escenarioDemanda: 0.2, demandaPorMes: { '2027-01': 0.5 } }),
    });
    expect(periodos[1].consumo).toBe(61); // 31 × 1,1 × 1,2 × 1,5 = 61,38
  });

  test('no estima costos en pesos: todo queda en unidades y personas', () => {
    const { periodos, total } = calcular({ grupos: [grupo(30, { otrasFuentes: 10 })], tasaVencimiento: 0.2 });
    expect(periodos[1]).not.toHaveProperty('costo');
    expect(total).not.toHaveProperty('costo');
  });

  test('se calcula por grupo y se suma: los meses suman sus grupos y el total suma los meses', () => {
    const { periodos, total } = calcular({ grupos: [grupo(30), grupo(12, { grupoSanguineo: 'A', factorRh: 'positivo' })] });
    for (const p of periodos) {
      expect(p.grupos).toHaveLength(2);
      expect(p.donaciones).toBe(p.grupos[0].donaciones + p.grupos[1].donaciones);
      expect(p.aConvocar).toBe(p.grupos[0].aConvocar + p.grupos[1].aConvocar);
    }
    expect(total.perdidas).toBe(periodos.reduce((suma, p) => suma + p.perdidas, 0));
    expect(total.consumo).toBe(periodos.reduce((suma, p) => suma + p.consumo, 0));
  });
});

describe('Los supuestos del planificador', () => {
  test('sin supuestos: sin cambios de demanda ni de donantes, y las tasas del sistema', () => {
    expect(validarSupuestos({}).supuestos).toEqual({
      crecimientoMensual: 0, escenarioDemanda: 0, bajas: {}, refuerzos: {}, demandaPorMes: {}, tasaVencimiento: null, tasaPresentacion: null,
    });
  });

  test('toma los que manda y completa el resto', () => {
    const { supuestos } = validarSupuestos({ crecimientoMensual: 0.02, bajas: { '2027-01': 0.2, '2027-02': 0 } });
    expect(supuestos.crecimientoMensual).toBe(0.02);
    expect(supuestos.bajas).toEqual({ '2027-01': 0.2 }); // una baja de 0 no cambia nada
  });

  test('los supuestos de un mes puntual: más donantes, cambios de demanda (también para abajo) y la tasa de presentación', () => {
    const { supuestos } = validarSupuestos({
      refuerzos: { '2027-03': 0.3 }, demandaPorMes: { '2027-02': 0.25, '2027-04': -0.2, '2027-05': 0 }, tasaPresentacion: 0.4,
    });
    expect(supuestos.refuerzos).toEqual({ '2027-03': 0.3 });
    expect(supuestos.demandaPorMes).toEqual({ '2027-02': 0.25, '2027-04': -0.2 }); // un 0 no se guarda
    expect(supuestos.tasaPresentacion).toBe(0.4);
  });

  test('ignora costos que mande una pantalla vieja: la proyección no maneja plata', () => {
    const { error, supuestos } = validarSupuestos({ costos: { porUnidad: 1 } });
    expect(error).toBeUndefined();
    expect(supuestos).not.toHaveProperty('costos');
  });

  test.each([
    [{ crecimientoMensual: 0.5 }, 'crecimientoMensual'],
    [{ escenarioDemanda: '10' }, 'escenarioDemanda'],
    [{ bajas: { '2027-13': 0.2 } }, 'no es un mes válido'],
    [{ bajas: { '2027-01': 0.9 } }, 'bajas'],
    [{ tasaVencimiento: 0.8 }, 'tasaVencimiento'],
    [{ tasaPresentacion: 0 }, 'tasaPresentacion'],
    [{ refuerzos: { '2027-01': 1.5 } }, 'refuerzos'],
    [{ refuerzos: { '2027-01': -0.1 } }, 'refuerzos'],
    [{ demandaPorMes: { '2027-01': -0.9 } }, 'demandaPorMes'],
    [{ demandaPorMes: { enero: 0.1 } }, 'no es un mes válido'],
    [{ demandaPorMes: [0.1] }, 'demandaPorMes'],
  ])('rechaza %j', (datos, mensaje) => {
    expect(validarSupuestos(datos).error).toContain(mensaje);
  });

  test('rechaza lo que no es un objeto', () => {
    expect(validarSupuestos([1, 2]).error).toBeDefined();
    expect(validarSupuestos(null).error).toBeDefined();
  });
});

describe('El resumen (con reglas, sin IA)', () => {
  const base = (cambios = {}) => ({
    usados: 30, tasaPresentacion: { tasa: 0.5, segun: 'historial' }, tasaVencimiento: { tasa: 0.05, segun: 'historial' }, ...cambios,
  });
  const armar = ({ grupos = [grupo(30, { seVencenSinUsar: 2 })], supuestos = SUPUESTOS, b = base() } = {}) => {
    const proyeccion = calcular({ grupos, supuestos, tasaVencimiento: b.tasaVencimiento.tasa });
    return resumir({ ...proyeccion, base: b, componente: 'globulos_rojos', grupo: null, supuestos });
  };

  test('cuenta cuánto hace falta, el mes que más pide y las pérdidas, sin hablar de plata', () => {
    const frases = armar({ supuestos: con({ bajas: { '2027-01': 0.4 } }) });
    expect(frases[0]).toMatch(/unidades de glóbulos rojos.*no llegó nada por otras fuentes.*convocar a unas \d+ personas/);
    expect(frases.join(' ')).toContain('Enero es el mes que más pide');
    expect(frases.join(' ')).toContain('40 % menos de donantes');
    expect(frases.join(' ')).toMatch(/2 son del stock de hoy/);
    expect(frases.join(' ')).toContain('Se perderían unas');
    expect(frases.join(' ')).not.toMatch(/\$|gasto|costo/);
  });

  test('avisa cuando la cuenta es poco firme', () => {
    const frases = armar({
      grupos: [grupo(4)],
      b: base({ usados: 4, tasaPresentacion: { tasa: 0.5, segun: 'supuesto' }, tasaVencimiento: { tasa: 0.05, segun: 'supuesto' } }),
    }).join(' ');
    expect(frases).toContain('solo 4 usos');
    expect(frases).toContain('se supone que dona la mitad');
    expect(frases).toContain('se supone que se vence el 5 %');
  });

  test('cuenta lo que llega por otras fuentes, y si con eso alcanza, que no hace falta convocar', () => {
    let frases = armar({ grupos: [grupo(30, { otrasFuentes: 20 })] }).join(' ');
    expect(frases).toMatch(/Por colectas, reposición y transferencias llegarían unas \d+/);
    frases = armar({ grupos: [grupo(30, { otrasFuentes: 40 })] }).join(' ');
    expect(frases).toContain('no hace falta convocar');
  });

  test('si en total llega de sobra pero de otro grupo, explica por qué igual hay que convocar', () => {
    const frases = armar({
      grupos: [grupo(30), grupo(0, { otrasFuentes: 60, grupoSanguineo: 'A', factorRh: 'positivo' })],
    }).join(' ');
    expect(frases).toContain('no siempre es del grupo que hace falta');
  });

  test('sin consumo, no hay nada que proyectar', () => {
    expect(armar({ grupos: [grupo(0)], b: base({ usados: 0 }) })).toEqual([
      'En los últimos 30 días no se usaron glóbulos rojos: no hay demanda para proyectar.',
    ]);
  });
});

describe('POST /api/panel/planificacion', () => {
  // Una unidad disponible del stock (vence: días que le quedan)
  const unidad = (grupoSanguineo, factorRh, vence) => ({
    grupoSanguineo, factorRh, componente: 'globulos_rojos', estado: 'disponible', fechaVencimiento: parsearFecha(en(vence)),
  });
  // Movimientos de los últimos 30 días, como los traen las consultas (solo el grupo de la unidad)
  const movimientos = (cantidad, grupoSanguineo = 'O', factorRh = 'negativo') =>
    Array.from({ length: cantidad }, () => ({ unidad: { grupoSanguineo, factorRh } }));
  // La consulta de usos (cuadro de TAREA-15) y la de lo que llegó por otras fuentes
  const consultaDeUsos = ({ where }) => where.tipo === 'uso';

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.usuarioInstitucion.findFirst.mockResolvedValue({ idUsuario: ID_USUARIO, idInstitucion: ID_INSTITUCION });
    prisma.unidadSangre.findMany.mockResolvedValue([unidad('O', 'negativo', 20), unidad('O', 'negativo', 30)]);
    prisma.necesidad.findMany.mockResolvedValue([]);
    // 30 usos de O− y 15 de A+; por otras fuentes llegaron 20 de O−
    prisma.movimientoUnidad.findMany.mockImplementation((consulta) => Promise.resolve(
      consultaDeUsos(consulta) ? [...movimientos(30), ...movimientos(15, 'A', 'positivo')] : movimientos(20)
    ));
    prisma.transferenciaItem.findMany.mockResolvedValue([]);
    // Tasa de presentación (TAREA-15): 6 donaciones de 20 alertas
    prisma.alerta.count.mockResolvedValue(20);
    prisma.donacion.count.mockResolvedValue(6);
    // Tasa de vencimiento: de 100 unidades que entraron se vencieron 5
    prisma.movimientoUnidad.count.mockImplementation(({ where }) => Promise.resolve(where.tipo === 'vencimiento' ? 5 : 100));
  });

  test('sin sesión: 401', async () => {
    const res = await request(app).post('/api/panel/planificacion').send({});
    expect(res.status).toBe(401);
  });

  test('un donante no puede: 403', async () => {
    const res = await planificar({}, 'donante');
    expect(res.status).toBe(403);
  });

  test('la institución todavía no aprobada: 403', async () => {
    prisma.usuarioInstitucion.findFirst.mockResolvedValue(null);
    const res = await planificar({});
    expect(res.status).toBe(403);
    expect(res.body.error.codigo).toBe('SIN_PERMISO');
  });

  test.each([
    [{ componente: 'plasma' }, 'componente'],
    [{ grupoSanguineo: 'O' }, 'van juntos'],
    [{ grupoSanguineo: 'Z', factorRh: 'positivo' }, 'grupoSanguineo'],
    [{ supuestos: { crecimientoMensual: 2 } }, 'crecimientoMensual'],
    [{ supuestos: 'mucho' }, 'supuestos'],
  ])('datos inválidos %j: 400', async (body, mensaje) => {
    const res = await planificar(body);
    expect(res.status).toBe(400);
    expect(res.body.error.codigo).toBe('DATOS_INVALIDOS');
    expect(res.body.error.mensaje).toContain(mensaje);
  });

  test('la institución ve su proyección, con los datos del sistema de los que sale', async () => {
    const res = await planificar({ supuestos: { crecimientoMensual: 0.02 } });
    expect(res.status).toBe(200);
    expect(res.body.alcance).toBe('institucion');
    expect(res.body.base).toMatchObject({
      diasConsumo: 30,
      usados: 45,
      otrasFuentes: 20,
      tasaPresentacion: { tasa: 0.3, segun: 'historial' },
      tasaVencimiento: { tasa: 0.05, segun: 'historial', entradas: 100, vencidas: 5 },
    });
    expect(res.body.base.grupos.find((g) => g.grupoSanguineo === 'O' && g.factorRh === 'negativo').otrasFuentes).toBe(20);
    expect(res.body.supuestos.crecimientoMensual).toBe(0.02);
    expect(res.body.periodos).toHaveLength(6);
    expect(res.body.periodos[0].desde).toBe(HOY);
    expect(res.body.total.donaciones).toBeGreaterThan(0);
    expect(res.body.resumen.length).toBeGreaterThan(0);
    // Las consultas son de su institución: lo que le entra (también por transferencia) y lo que se le vence
    expect(prisma.movimientoUnidad.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ tipo: { in: ['ingreso', 'transferencia'] }, idInstitucionDestino: ID_INSTITUCION }),
    });
    expect(prisma.unidadSangre.findMany.mock.calls[0][0].where.idInstitucion).toBe(ID_INSTITUCION);
    // La tasa de presentación cuenta solo las donaciones que vinieron por una convocatoria (no las espontáneas)
    expect(prisma.donacion.count).toHaveBeenCalledWith({ where: expect.objectContaining({ turno: { idAlerta: { not: null } } }) });
    // Otras fuentes: lo cargado sin una donación de DonaVida y lo que llegó por transferencia
    const otras = prisma.movimientoUnidad.findMany.mock.calls.map(([c]) => c).find((c) => !consultaDeUsos(c));
    expect(otras.where).toMatchObject({
      idInstitucionDestino: ID_INSTITUCION,
      OR: [
        { tipo: 'ingreso', unidad: { componente: 'globulos_rojos', idDonacion: null } },
        { tipo: 'transferencia', unidad: { componente: 'globulos_rojos' } },
      ],
    });
  });

  test('el admin ve la red completa', async () => {
    const res = await planificar({}, 'admin');
    expect(res.status).toBe(200);
    expect(res.body.alcance).toBe('red');
    expect(prisma.usuarioInstitucion.findFirst).not.toHaveBeenCalled();
    expect(prisma.unidadSangre.findMany.mock.calls[0][0].where.idInstitucion).toBeUndefined();
    // En la red, las transferencias quedan adentro: solo cuenta lo que ingresa
    expect(prisma.movimientoUnidad.count).toHaveBeenCalledWith({ where: expect.objectContaining({ tipo: { in: ['ingreso'] } }) });
    const otras = prisma.movimientoUnidad.findMany.mock.calls.map(([c]) => c).find((c) => !consultaDeUsos(c));
    expect(otras.where.OR).toEqual([{ tipo: 'ingreso', unidad: { componente: 'globulos_rojos', idDonacion: null } }]);
  });

  test('con un grupo, la proyección es solo de ese grupo', async () => {
    const res = await planificar({ grupoSanguineo: 'A', factorRh: 'positivo' });
    expect(res.status).toBe(200);
    expect(res.body.base.grupos).toHaveLength(1);
    expect(res.body.base).toMatchObject({
      usados: 15, otrasFuentes: 0, grupos: [{ grupoSanguineo: 'A', factorRh: 'positivo', disponible: 0 }],
    });
    expect(res.body.periodos[0].grupos).toHaveLength(1);
  });

  test('con pocos datos, la tasa de vencimiento es un supuesto; el planificador la puede cambiar', async () => {
    prisma.movimientoUnidad.count.mockResolvedValue(3);
    let res = await planificar({});
    expect(res.body.base.tasaVencimiento).toEqual({ tasa: 0.05, segun: 'supuesto' });

    res = await planificar({ supuestos: { tasaVencimiento: 0.1 } });
    expect(res.body.base.tasaVencimiento).toEqual({ tasa: 0.1, segun: 'planificador' });
  });

  test('el planificador puede reemplazar la tasa de presentación del sistema', async () => {
    let res = await planificar({});
    expect(res.body.base.tasaPresentacion).toMatchObject({ tasa: 0.3, segun: 'historial' });
    const conTasaDelSistema = res.body.total.aConvocar;

    res = await planificar({ supuestos: { tasaPresentacion: 0.6 } });
    expect(res.body.base.tasaPresentacion).toEqual({ tasa: 0.6, segun: 'planificador' });
    expect(res.body.total.aConvocar).toBeLessThan(conTasaDelSistema);
  });
});
