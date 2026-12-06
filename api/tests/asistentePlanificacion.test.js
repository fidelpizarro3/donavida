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
// Lo que entiende el modelo: una lista de cambios generales (tipo, valor, meses y el fragmento del texto)
const cambio = (tipo, valor, meses, fragmento) => ({ tipo, valor, meses, fragmento });
const interpretacion = (datos = {}) => ({
  cambios: [], vista: { componente: null, grupo: null }, preguntas: [], noEntendido: [],
  explicacion: 'Entendí que en enero vienen menos donantes.', ...datos,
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
  // Con DIA fijo, la proyección va de diciembre de 2026 a mayo de 2027
  const periodos = armarPeriodos(DIA);
  const aplicar = (cambios, actuales = SUPUESTOS, extra = {}) => aplicarInterpretacion(interpretacion({ cambios, ...extra }), actuales, periodos);
  const textos = (resultado) => resultado.cambios.map((c) => c.texto);

  test('cada cambio sale en palabras, con el fragmento del texto del que salió', () => {
    const resultado = aplicar([
      cambio('crecimiento', 0.02, [], 'crece un 2 % por mes'),
      cambio('demanda', 0.1, [], 'la demanda sube un 10 %'),
      cambio('donantes', -0.2, ['2027-01'], 'en enero vienen menos'),
    ]);
    expect(resultado.cambios).toEqual([
      { texto: 'La demanda crece un 2 % por mes', fragmento: 'crece un 2 % por mes' },
      { texto: 'La demanda sube un 10 % en todos los meses', fragmento: 'la demanda sube un 10 %' },
      { texto: 'Enero: un 20 % menos de donantes', fragmento: 'en enero vienen menos' },
    ]);
    expect(resultado.supuestos).toEqual({ ...SUPUESTOS, crecimientoMensual: 0.02, escenarioDemanda: 0.1, bajas: { '2027-01': 0.2 } });
    expect(resultado.noEntendido).toEqual([]);
  });

  test('la demanda de algunos meses: un brote, una temporada (también para abajo)', () => {
    const resultado = aplicar([
      cambio('demanda', 0.25, ['2027-02', '2027-03', '2027-04'], 'brote de dengue en otoño'),
      cambio('demanda', -0.15, ['2027-01'], 'en enero hay menos cirugías'),
    ]);
    expect(textos(resultado)).toEqual(['De febrero a abril: la demanda sube un 25 %', 'Enero: la demanda baja un 15 %']);
    expect(resultado.supuestos.demandaPorMes).toEqual({ '2027-01': -0.15, '2027-02': 0.25, '2027-03': 0.25, '2027-04': 0.25 });
    expect(resultado.supuestos.escenarioDemanda).toBe(0); // no toca los otros meses
  });

  test('más donantes es un refuerzo; menos, una baja; sin meses, todos los meses', () => {
    let resultado = aplicar([cambio('donantes', 0.3, ['2027-03'], 'campaña en marzo')]);
    expect(textos(resultado)).toEqual(['Marzo: un 30 % más de donantes']);
    expect(resultado.supuestos).toMatchObject({ refuerzos: { '2027-03': 0.3 }, bajas: {} });

    resultado = aplicar([cambio('donantes', -0.1, [], 'en general viene menos gente')]);
    expect(textos(resultado)).toEqual(['Todos los meses: un 10 % menos de donantes']);
    expect(Object.keys(resultado.supuestos.bajas)).toEqual(periodos.map((p) => p.mes));
  });

  test('un mes tiene menos o más donantes, no las dos cosas: el cambio nuevo reemplaza al anterior', () => {
    const actuales = { ...SUPUESTOS, bajas: { '2027-01': 0.3 } };
    const { supuestos } = aplicar([cambio('donantes', 0.2, ['2027-01'], 'al final hacemos una colecta en enero')], actuales);
    expect(supuestos).toMatchObject({ bajas: {}, refuerzos: { '2027-01': 0.2 } });
  });

  test('"sacá lo de enero": el mismo tipo con 0 vuelve a lo de siempre', () => {
    const actuales = { ...SUPUESTOS, bajas: { '2027-01': 0.3, '2027-02': 0.1 }, demandaPorMes: { '2027-01': 0.2 } };
    const resultado = aplicar([
      cambio('donantes', 0, ['2027-01'], 'sacá lo de enero'),
      cambio('demanda', 0, ['2027-01'], 'sacá lo de enero'),
    ], actuales);
    expect(textos(resultado)).toEqual(['Enero: los donantes de siempre', 'Enero: la demanda de siempre']);
    expect(resultado.supuestos).toMatchObject({ bajas: { '2027-02': 0.1 }, demandaPorMes: {} });
  });

  test('las tasas del planificador: vencimiento y presentación', () => {
    const resultado = aplicar([
      cambio('vencimiento', 0.1, [], 'se nos vence el 10 %'),
      cambio('presentacion', 0.3, [], 'vienen 3 de cada 10'),
      cambio('presentacion', 0.45, [], 'casi la mitad'),
    ]);
    expect(textos(resultado)).toEqual([
      'Se vence el 10 % de lo que entra', 'De cada 10 convocados donan 3', 'Dona el 45 % de los convocados',
    ]);
    expect(resultado.supuestos).toMatchObject({ tasaVencimiento: 0.1, tasaPresentacion: 0.45 });
  });

  test('lo que no dijo queda como estaba', () => {
    const actuales = { ...SUPUESTOS, crecimientoMensual: 0.05 };
    const { cambios, supuestos } = aplicar([], actuales);
    expect(cambios).toEqual([]);
    expect(supuestos).toEqual(actuales);
  });

  test('un mes fuera de la proyección no se aplica: se explica cuál es el rango', () => {
    let resultado = aplicar([cambio('donantes', -0.3, ['2027-07'], 'en las vacaciones de invierno')]);
    expect(resultado.cambios).toEqual([]);
    expect(resultado.noEntendido).toEqual([
      'en las vacaciones de invierno: julio de 2027 no está en la proyección, que va de diciembre de 2026 a mayo de 2027',
    ]);

    // Si algunos meses están y otros no, se aplican los que están
    resultado = aplicar([cambio('donantes', -0.2, ['2027-05', '2027-06'], 'mayo y junio')]);
    expect(textos(resultado)).toEqual(['Mayo: un 20 % menos de donantes']);
    expect(resultado.noEntendido[0]).toContain('junio de 2027 no está');
  });

  test('pasa por las mismas reglas que la carga a mano: lo que está fuera de rango no se aplica', () => {
    const resultado = aplicar([
      cambio('crecimiento', 0.5, [], 'crece un 50 % por mes'),
      cambio('demanda', 0.1, [], 'sube un 10 %'),
      cambio('donantes', -0.9, ['2027-01'], 'en enero no viene casi nadie'),
    ], SUPUESTOS, { noEntendido: ['el precio del dólar: no es de la planificación'] });
    expect(textos(resultado)).toEqual(['La demanda sube un 10 % en todos los meses']);
    expect(resultado.supuestos).toMatchObject({ crecimientoMensual: 0, bajas: {} });
    expect(resultado.noEntendido).toEqual([
      'el precio del dólar: no es de la planificación',
      'La demanda crece un 50 % por mes: está fuera de lo que se puede cargar',
      'Enero: un 90 % menos de donantes: está fuera de lo que se puede cargar',
    ]);
  });

  test('un tipo que no existe o un valor que no es un número se ignoran', () => {
    const resultado = aplicar([{ tipo: 'clima', valor: 0.2, meses: [], fragmento: 'llueve' }, cambio('demanda', 'mucho', [], 'mucho')]);
    expect(resultado.cambios).toEqual([]);
  });

  test('las preguntas (le falta una cantidad) pasan tal cual, como mucho 3', () => {
    const resultado = aplicar([], SUPUESTOS, { preguntas: ['¿Cuánto sube la demanda por el brote?', '', 'b', 'c', 'd'] });
    expect(resultado.preguntas).toEqual(['¿Cuánto sube la demanda por el brote?', 'b', 'c']);
  });

  test.each([
    [{ componente: 'plaquetas', grupo: 'O-' }, { componente: 'plaquetas', grupo: { grupoSanguineo: 'O', factorRh: 'negativo' } }],
    [{ componente: null, grupo: 'ab +' }, { componente: null, grupo: { grupoSanguineo: 'AB', factorRh: 'positivo' } }],
    [{ componente: null, grupo: '0−' }, { componente: null, grupo: { grupoSanguineo: 'O', factorRh: 'negativo' } }],
    [{ componente: 'plasma', grupo: 'Z+' }, null],
    [{ componente: null, grupo: null }, null],
  ])('la vista %j', (vista, esperada) => {
    expect(aplicar([], SUPUESTOS, { vista }).vista).toEqual(esperada);
  });
});

describe('Pedido al modelo', () => {
  test('salida estructurada con el esquema, esfuerzo bajo y respaldo del servidor (Opus 5.5)', async () => {
    mockCrear.mockResolvedValue(respuestaDelModelo(interpretacion({ cambios: [cambio('donantes', -0.2, ['2027-01'], 'en enero vienen un 20 % menos')] })));
    const resultado = await interpretarEscenario({ texto: 'en enero vienen un 20 % menos', supuestos: SUPUESTOS, hoy: DIA });
    expect(resultado).toMatchObject({
      origen: 'ia', modelo: 'claude-opus-5-5', cambios: [{ texto: 'Enero: un 20 % menos de donantes', fragmento: 'en enero vienen un 20 % menos' }],
    });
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

  test.each([
    ['2026-12-06', 'el otoño: 2027-03, 2027-04, 2027-05', 'el invierno: no está en la proyección'],
    ['2027-05-10', 'el invierno: 2027-06, 2027-07, 2027-08', 'las vacaciones de invierno: 2027-07'],
  ])('las palabras del calendario se traducen a los meses de la proyección (hoy %s)', async (hoy, una, otra) => {
    mockCrear.mockResolvedValue(respuestaDelModelo(interpretacion()));
    await interpretarEscenario({ texto: 'algo', supuestos: SUPUESTOS, hoy });
    const { system } = mockCrear.mock.calls[0][0];
    expect(system).toContain(una);
    expect(system).toContain(otra);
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

  test('la IA recibe lo calculado, con los porcentajes ya escritos y sin plata', () => {
    const hechos = armarHechos(plan());
    expect(hechos.queSeProyecta).toBe('glóbulos rojos, todos los grupos');
    expect(hechos.meses).toHaveLength(6);
    expect(hechos.meses[1]).toMatchObject({ mes: 'enero de 2027', menosDonantes: '20 %' });
    expect(JSON.stringify(hechos)).not.toMatch(/costo|gasto|\$/i);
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

    test('devuelve lo que entendió y su efecto, sin aplicar nada', async () => {
      mockCrear.mockResolvedValue(respuestaDelModelo(interpretacion({ cambios: [cambio('demanda', 0.5, [], 'sube a la mitad más')] })));
      const res = await post('/escenario', { texto: '¿y si la demanda sube un 50 %?', supuestos: { crecimientoMensual: 0.01 } });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        origen: 'ia',
        cambios: [{ texto: 'La demanda sube un 50 % en todos los meses', fragmento: 'sube a la mitad más' }],
        supuestos: { crecimientoMensual: 0.01, escenarioDemanda: 0.5 },
        vista: null,
        preguntas: [],
      });
      // El efecto: la misma cuenta con los supuestos de hoy y con los del escenario
      const { antes, despues } = res.body.impacto;
      expect(Object.keys(antes)).toEqual(['consumo', 'donaciones', 'aConvocar', 'perdidas', 'mesQueMasPide']);
      expect(despues.consumo).toBeGreaterThan(antes.consumo);
      expect(despues.aConvocar).toBeGreaterThan(antes.aConvocar);
      expect(antes.mesQueMasPide).toMatchObject({ mes: expect.stringMatching(/^\d{4}-\d{2}$/), nombreMes: expect.any(String) });
    });

    test('si nombra un componente o un grupo, el efecto se calcula sobre lo que va a mirar', async () => {
      mockCrear.mockResolvedValue(respuestaDelModelo(interpretacion({
        cambios: [cambio('demanda', 0.2, [], 'sube un 20 %')], vista: { componente: 'plaquetas', grupo: 'O+' },
      })));
      const res = await post('/escenario', { texto: 'plaquetas O+ con un 20 % más de demanda', componente: 'globulos_rojos' });
      expect(res.body.vista).toEqual({ componente: 'plaquetas', grupo: { grupoSanguineo: 'O', factorRh: 'positivo' } });
      // Las consultas del efecto son de plaquetas
      const componentes = prisma.movimientoUnidad.count.mock.calls.map(([c]) => c.where.unidad.componente);
      expect(componentes).toContain('plaquetas');
    });

    test('si le falta una cantidad, pregunta y no calcula ningún efecto', async () => {
      mockCrear.mockResolvedValue(respuestaDelModelo(interpretacion({ preguntas: ['¿Cuánto esperás que suba la demanda por el brote?'] })));
      const res = await post('/escenario', { texto: 'va a haber un brote de dengue' });
      expect(res.body).toMatchObject({ cambios: [], preguntas: ['¿Cuánto esperás que suba la demanda por el brote?'], impacto: null });
      expect(prisma.movimientoUnidad.count).not.toHaveBeenCalled();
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
