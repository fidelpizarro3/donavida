process.env.JWT_SECRET = 'secreto_de_prueba_para_los_tests_del_asistente';

const request = require('supertest');
const jwt = require('jsonwebtoken');

// Base simulada (la proyección del análisis la vuelve a calcular la API)
jest.mock('../src/lib/prisma', () => ({
  usuarioInstitucion: { findFirst: jest.fn() },
  unidadSangre: { findMany: jest.fn() },
  necesidad: { findMany: jest.fn() },
  movimientoUnidad: { findMany: jest.fn(), count: jest.fn() },
  transferenciaItem: { findMany: jest.fn() },
  alerta: { count: jest.fn() },
  donacion: { count: jest.fn() },
}));
// La IA simulada: ningún test llama a la API de Anthropic. mockCrear es el pedido al modelo.
// Una clase común (no jest.fn) para que resetAllMocks no le borre el constructor
const mockCrear = jest.fn();
jest.mock('@anthropic-ai/sdk', () => class AnthropicSimulado {
  constructor() {
    this.beta = { messages: { create: (...args) => mockCrear(...args) } };
  }
});

const prisma = require('../src/lib/prisma');
const app = require('../src/app');
const { obtenerFechaHoy } = require('../src/utils/validaciones');
const { formatearFecha, parsearFecha } = require('../src/utils/formateadores');
const { armarPeriodos, proyectar, validarSupuestos } = require('../src/services/planificacion');
const {
  aplicarInterpretacion, armarHechos, numerosDe, numerosPermitidos, puedePedir, interpretarEscenario, redactarAnalisis, ErrorIa,
} = require('../src/services/asistentePlanificacion');

const HOY = obtenerFechaHoy();
const DIA = '2026-12-06'; // con una fecha fija, los meses son siempre diciembre ... mayo
const SUPUESTOS = validarSupuestos({}).supuestos;
const ID_INSTITUCION = '44444444-4444-4444-8444-444444444444';
let usuarios = 0;
// Cada test con su usuario, así el tope de pedidos por hora no se mezcla entre tests
const token = (rol = 'institucion') => {
  usuarios += 1;
  return jwt.sign({ sub: `11111111-1111-4111-8111-${String(usuarios).padStart(12, '0')}`, rol }, process.env.JWT_SECRET, { expiresIn: '1h' });
};
const post = (ruta, body, rol) => request(app).post(`/api/panel/planificacion${ruta}`).set('Authorization', `Bearer ${token(rol)}`).send(body);

// Lo que devuelve el modelo: un bloque de texto con el JSON
const respuestaDelModelo = (json, stop_reason = 'end_turn') => ({ stop_reason, content: [{ type: 'text', text: JSON.stringify(json) }] });
const interpretacion = (cambios = {}) => ({
  crecimientoMensual: null, escenarioDemanda: null, bajas: [], tasaVencimiento: null,
  costos: { porUnidad: null, porVencida: null, porConvocado: null },
  noEntendido: [], explicacion: 'Entendí que en enero vienen menos donantes.', ...cambios,
});

beforeEach(() => {
  jest.resetAllMocks();
  delete process.env.IA_MODELO;
  process.env.ANTHROPIC_API_KEY = 'clave-de-prueba';
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => {
  delete process.env.ANTHROPIC_API_KEY;
});

describe('Los números de un texto (para controlar lo que escribe la IA)', () => {
  test.each([
    ['convocar a 43 personas y conseguir 12 donaciones', [43, 12]],
    ['cuesta $ 4.621.500', [4621500]],
    ['un 2,5 % o un 2.5 %', [2.5, 2.5]],
    ['$ 1.000.000,50', [1000000.5]],
    ['sin números', []],
  ])('%s', (texto, numeros) => {
    expect(numerosDe(texto)).toEqual(numeros);
  });

  test('se pueden usar los de los datos (también los escritos en texto) y unos pocos de uso común', () => {
    const permitidos = numerosPermitidos({ consumo: 88, costo: '$ 4.621.500', meses: [{ mes: 'enero de 2027', menos: '20 %' }] });
    for (const n of [88, 4621500, 2027, 20, 6, 10]) expect(permitidos.has(n)).toBe(true);
    expect(permitidos.has(999)).toBe(false);
  });
});

describe('Lo que entendió la IA → cambios sobre los supuestos', () => {
  const periodos = armarPeriodos(DIA);

  test('aplica lo que dijo el planificador y lo cuenta en palabras', () => {
    const { cambios, supuestos, noEntendido } = aplicarInterpretacion(interpretacion({
      crecimientoMensual: 0.02, escenarioDemanda: 0.1, bajas: [{ mes: '2027-01', fraccion: 0.2 }],
      costos: { porUnidad: 60000, porVencida: null, porConvocado: null },
    }), SUPUESTOS, periodos);
    expect(cambios).toEqual([
      'La demanda crece un 2 % por mes',
      'La demanda sube un 10 % en todos los meses',
      'Enero: un 20 % menos de donantes',
      expect.stringContaining('Costo por unidad procesada'),
    ]);
    expect(cambios[3]).toContain('60.000');
    expect(supuestos).toEqual({
      ...SUPUESTOS, crecimientoMensual: 0.02, escenarioDemanda: 0.1, bajas: { '2027-01': 0.2 }, costos: { ...SUPUESTOS.costos, porUnidad: 60000 },
    });
    expect(noEntendido).toEqual([]);
  });

  test('lo que no dijo queda como estaba', () => {
    const actuales = { ...SUPUESTOS, crecimientoMensual: 0.05 };
    const { cambios, supuestos } = aplicarInterpretacion(interpretacion(), actuales, periodos);
    expect(cambios).toEqual([]);
    expect(supuestos).toEqual(actuales);
  });

  test('un mes fuera de los próximos 6 meses no se aplica: se explica', () => {
    const { cambios, noEntendido } = aplicarInterpretacion(interpretacion({ bajas: [{ mes: '2027-07', fraccion: 0.3 }] }), SUPUESTOS, periodos);
    expect(cambios).toEqual([]);
    expect(noEntendido).toEqual(['2027-07: no está entre los próximos 6 meses']);
  });

  test('pasa por las mismas reglas que la carga a mano: lo que está fuera de rango no se aplica', () => {
    const { cambios, supuestos, noEntendido } = aplicarInterpretacion(interpretacion({
      crecimientoMensual: 0.5, escenarioDemanda: 0.1, noEntendido: ['el precio del dólar'],
    }), SUPUESTOS, periodos);
    expect(cambios).toEqual(['La demanda sube un 10 % en todos los meses']);
    expect(supuestos.crecimientoMensual).toBe(0);
    expect(noEntendido).toEqual(['el precio del dólar', 'La demanda crece un 50 % por mes: está fuera de lo que se puede cargar']);
  });
});

describe('Pedido al modelo', () => {
  test('salida estructurada con el esquema, esfuerzo bajo y respaldo del servidor (Opus 5.5)', async () => {
    mockCrear.mockResolvedValue(respuestaDelModelo(interpretacion({ bajas: [{ mes: '2027-01', fraccion: 0.2 }] })));
    const resultado = await interpretarEscenario({ texto: 'en enero vienen un 20 % menos', supuestos: SUPUESTOS, hoy: DIA });
    expect(resultado).toMatchObject({ origen: 'ia', modelo: 'claude-opus-5-5', cambios: ['Enero: un 20 % menos de donantes'] });
    const pedido = mockCrear.mock.calls[0][0];
    expect(pedido).toMatchObject({
      model: 'claude-opus-5-5',
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema' } },
    });
    expect(pedido.system).toContain('2027-01 (enero)'); // los meses que puede usar
    expect(pedido.messages[0].content).toContain('en enero vienen un 20 % menos');
  });

  test('con otro modelo sin respaldo del servidor (Haiku) no lo pide', async () => {
    process.env.IA_MODELO = 'claude-haiku-5-5';
    mockCrear.mockResolvedValue(respuestaDelModelo(interpretacion()));
    await interpretarEscenario({ texto: 'nada', supuestos: SUPUESTOS, hoy: DIA });
    expect(mockCrear.mock.calls[0][0]).not.toHaveProperty('fallbacks');
    expect(mockCrear.mock.calls[0][0].model).toBe('claude-haiku-5-5');
  });

  test.each([
    ['declina responder', respuestaDelModelo(interpretacion(), 'refusal')],
    ['la respuesta queda cortada', respuestaDelModelo(interpretacion(), 'max_tokens')],
    ['no devuelve JSON', { stop_reason: 'end_turn', content: [{ type: 'text', text: 'no sé' }] }],
  ])('si %s, es un error de la IA', async (_, respuesta) => {
    mockCrear.mockResolvedValue(respuesta);
    await expect(interpretarEscenario({ texto: 'algo', supuestos: SUPUESTOS, hoy: DIA })).rejects.toBeInstanceOf(ErrorIa);
  });
});

describe('El análisis redactado', () => {
  const plan = () => {
    const grupos = [{ grupoSanguineo: 'O', factorRh: 'positivo', usados: 60, otrasFuentes: 50, utiles: 10, seVencenSinUsar: 2 }];
    const supuestos = { ...SUPUESTOS, bajas: { '2027-01': 0.2 } };
    const proyeccion = proyectar({ grupos, supuestos, tasaPresentacion: 0.3, tasaVencimiento: 0.05, hoy: DIA });
    return {
      componente: 'globulos_rojos', grupo: null, supuestos, ...proyeccion,
      base: { usados: 60, otrasFuentes: 50, tasaPresentacion: { tasa: 0.3 }, tasaVencimiento: { tasa: 0.05 } },
      resumen: ['El resumen con reglas'],
    };
  };

  test('la IA recibe lo calculado, con los montos y porcentajes ya escritos', () => {
    const hechos = armarHechos(plan());
    expect(hechos.queSeProyecta).toBe('glóbulos rojos, todos los grupos');
    expect(hechos.meses).toHaveLength(6);
    expect(hechos.meses[1]).toMatchObject({ mes: 'enero de 2027', menosDonantes: '20 %' });
    expect(hechos.meses[1].costo).toMatch(/^\$\s?[\d.]+$/);
    expect(hechos.destacados.mesQueMasPide.mes).toBe('enero de 2027');
    expect(hechos.datosDeLosUltimos30Dias).toMatchObject({ unidadesUsadas: 60, llegaronPorOtrasFuentes: 50, deCada10ConvocadosDonan: 3, seVenceDeLoQueEntra: '5 %' });
  });

  test('si usa solo números de la proyección, se muestran sus recomendaciones', async () => {
    const p = plan();
    const enero = p.periodos[1];
    mockCrear.mockResolvedValue(respuestaDelModelo({ recomendaciones: [`En enero hay que convocar a ${enero.aConvocar} personas: conviene empezar antes.`, 'Pedí unidades a la red.'] }));
    await expect(redactarAnalisis(p)).resolves.toEqual([`En enero hay que convocar a ${enero.aConvocar} personas: conviene empezar antes.`, 'Pedí unidades a la red.']);
  });

  test('si inventa un número, se descarta', async () => {
    mockCrear.mockResolvedValue(respuestaDelModelo({ recomendaciones: ['Hay que convocar a 987654 personas.'] }));
    const error = await redactarAnalisis(plan()).catch((err) => err);
    expect(error).toBeInstanceOf(ErrorIa);
    expect(error.aviso).toBe('La IA usó un número que no está en la proyección');
  });
});

describe('Tope de pedidos a la IA', () => {
  test('30 por hora por usuario', () => {
    const ahora = Date.now();
    for (let i = 0; i < 30; i++) expect(puedePedir('tope', ahora + i)).toBe(true);
    expect(puedePedir('tope', ahora + 31)).toBe(false);
    expect(puedePedir('otro', ahora + 31)).toBe(true);
    expect(puedePedir('tope', ahora + 60 * 60 * 1000 + 100)).toBe(true); // pasó la hora
  });
});

describe('Rutas', () => {
  const en = (dias) => formatearFecha(new Date(parsearFecha(HOY).getTime() + dias * 86400000));
  const movimientos = (cantidad) => Array.from({ length: cantidad }, () => ({ unidad: { grupoSanguineo: 'O', factorRh: 'positivo' } }));

  beforeEach(() => {
    prisma.usuarioInstitucion.findFirst.mockResolvedValue({ idInstitucion: ID_INSTITUCION });
    prisma.unidadSangre.findMany.mockResolvedValue([{ grupoSanguineo: 'O', factorRh: 'positivo', fechaVencimiento: parsearFecha(en(20)) }]);
    prisma.necesidad.findMany.mockResolvedValue([]);
    prisma.movimientoUnidad.findMany.mockImplementation(({ where }) => Promise.resolve(movimientos(where.tipo === 'uso' ? 60 : 50)));
    prisma.transferenciaItem.findMany.mockResolvedValue([]);
    prisma.alerta.count.mockResolvedValue(20);
    prisma.donacion.count.mockResolvedValue(6);
    prisma.movimientoUnidad.count.mockImplementation(({ where }) => Promise.resolve(where.tipo === 'vencimiento' ? 5 : 100));
  });

  test('la proyección avisa si la IA está disponible', async () => {
    let res = await post('', {});
    expect(res.body.ia).toEqual({ disponible: true });
    delete process.env.ANTHROPIC_API_KEY;
    res = await post('', {});
    expect(res.body.ia).toEqual({ disponible: false });
  });

  describe('POST /api/panel/planificacion/escenario', () => {
    test('sin sesión: 401; un donante: 403', async () => {
      expect((await request(app).post('/api/panel/planificacion/escenario').send({ texto: 'hola' })).status).toBe(401);
      expect((await post('/escenario', { texto: 'hola' }, 'donante')).status).toBe(403);
    });

    test.each([
      [{ texto: '' }, 'texto'],
      [{ texto: 'x'.repeat(501) }, 'texto'],
      [{ texto: 'enero menos', supuestos: { crecimientoMensual: 9 } }, 'crecimientoMensual'],
    ])('datos inválidos %#: 400', async (body, mensaje) => {
      const res = await post('/escenario', body);
      expect(res.status).toBe(400);
      expect(res.body.error.mensaje).toContain(mensaje);
    });

    test('sin clave de la API: 503 NO_CONFIGURADO, sin llamar a la IA', async () => {
      delete process.env.ANTHROPIC_API_KEY;
      const res = await post('/escenario', { texto: 'en enero menos donantes' });
      expect(res.status).toBe(503);
      expect(res.body.error.codigo).toBe('NO_CONFIGURADO');
      expect(mockCrear).not.toHaveBeenCalled();
    });

    test('devuelve lo que entendió, sin aplicar nada', async () => {
      mockCrear.mockResolvedValue(respuestaDelModelo(interpretacion({ escenarioDemanda: 0.1 })));
      const res = await post('/escenario', { texto: '¿y si la demanda sube un 10 %?', supuestos: { crecimientoMensual: 0.01 } });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        origen: 'ia',
        cambios: ['La demanda sube un 10 % en todos los meses'],
        supuestos: { crecimientoMensual: 0.01, escenarioDemanda: 0.1 },
      });
    });

    test('si la IA falla: 502 ERROR_IA, para cargarlo a mano', async () => {
      mockCrear.mockRejectedValue(new Error('se cortó la conexión'));
      const res = await post('/escenario', { texto: 'en enero menos donantes' });
      expect(res.status).toBe(502);
      expect(res.body.error.codigo).toBe('ERROR_IA');
    });
  });

  describe('POST /api/panel/planificacion/analisis', () => {
    test('con la IA: sus recomendaciones', async () => {
      mockCrear.mockResolvedValue(respuestaDelModelo({ recomendaciones: ['Conviene convocar antes de las vacaciones.'] }));
      const res = await post('/analisis', {});
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ origen: 'ia', recomendaciones: ['Conviene convocar antes de las vacaciones.'] });
      // La proyección la calcula la API: la IA recibe los números ya hechos
      expect(mockCrear.mock.calls[0][0].messages[0].content).toContain('"personasAConvocar"');
    });

    test('sin clave de la API: el resumen con reglas, avisando por qué', async () => {
      delete process.env.ANTHROPIC_API_KEY;
      const res = await post('/analisis', {});
      expect(res.status).toBe(200);
      expect(res.body.origen).toBe('reglas');
      expect(res.body.recomendaciones.length).toBeGreaterThan(0);
      expect(res.body.aviso).toContain('no está configurada');
    });

    test('si la IA inventa un número: el resumen con reglas', async () => {
      mockCrear.mockResolvedValue(respuestaDelModelo({ recomendaciones: ['Convocá a 987654 personas.'] }));
      const res = await post('/analisis', {});
      expect(res.body.origen).toBe('reglas');
      expect(res.body.aviso).toContain('La IA usó un número que no está en la proyección');
    });

    test('si la IA falla: el resumen con reglas', async () => {
      mockCrear.mockRejectedValue(new Error('timeout'));
      const res = await post('/analisis', {});
      expect(res.body.origen).toBe('reglas');
      expect(res.body.aviso).toContain('No se pudo usar la IA ahora');
    });
  });
});
