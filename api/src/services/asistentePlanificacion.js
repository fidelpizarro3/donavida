// TAREA-16 (IA): el asistente de la planificación. La IA hace dos cosas, y ninguna es calcular:
//   1. interpretarEscenario: traduce lo que escribe el planificador a una lista de cambios generales (demanda,
//      crecimiento, donantes, vencimiento, presentación; en todos los meses o en algunos), cada uno con las palabras
//      de las que sale. Si falta una cantidad, pregunta en vez de inventarla. El planificador ve qué se entendió y el
//      efecto sobre la proyección, y confirma antes de aplicarlo.
//   2. redactarAnalisis: escribe 3 o 4 recomendaciones a partir de la proyección ya calculada.
// Los números los calcula siempre la fórmula (services/planificacion.js). Los controles están en el código, no en lo
// que se le pide a la IA:
//   - lo que interpreta pasa por validarSupuestos (rangos y meses), igual que lo que se carga a mano
//   - si el análisis trae un número que no está en la proyección, se descarta y queda el resumen con reglas
//   - sin clave de la API, con un error o si no responde, la pantalla sigue andando con el resumen con reglas
// Modelo: Claude Opus 5.5 por la API de Anthropic (se cambia con IA_MODELO en api/.env). Solo se le mandan la proyección
// y el texto del planificador: ningún dato personal.
const { validarSupuestos, armarPeriodos, NOMBRES_MES } = require('./planificacion');

const MODELO_POR_DEFECTO = 'claude-opus-5-5';
const MAXIMO_POR_HORA = 30; // pedidos a la IA por usuario: cada uno cuesta
const HORA_MS = 60 * 60 * 1000;
const NUMERO = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });
const porcentaje = (fraccion) => `${NUMERO.format(Math.round(Math.abs(fraccion) * 1000) / 10)} %`;
const conMayuscula = (texto) => texto.charAt(0).toUpperCase() + texto.slice(1);

// Un problema con la IA que se resuelve mostrando el resumen con reglas. "aviso" es lo que ve el planificador
class ErrorIa extends Error {
  constructor(motivo, aviso = 'No se pudo usar la IA ahora') {
    super(motivo);
    this.aviso = aviso;
  }
}

// ─── El cliente ──────────────────────────────────────────────────────────────

const iaDisponible = () => Boolean(process.env.ANTHROPIC_API_KEY);
const modelo = () => process.env.IA_MODELO || MODELO_POR_DEFECTO;

let cliente = null;
function obtenerCliente() {
  if (!cliente) {
    // Se carga recién acá: sin clave (y en los tests) el SDK ni se carga
    const sdk = require('@anthropic-ai/sdk');
    const Anthropic = sdk.default ?? sdk;
    // La pantalla espera la respuesta: mejor fallar a tiempo y mostrar el resumen con reglas
    cliente = new Anthropic({ timeout: 45 * 1000, maxRetries: 1 });
  }
  return cliente;
}

// Tope simple por usuario, en memoria (se reinicia con el servidor)
const pedidosPorUsuario = new Map();
function puedePedir(idUsuario, ahora = Date.now()) {
  const recientes = (pedidosPorUsuario.get(idUsuario) ?? []).filter((momento) => ahora - momento < HORA_MS);
  const puede = recientes.length < MAXIMO_POR_HORA;
  if (puede) recientes.push(ahora);
  pedidosPorUsuario.set(idUsuario, recientes);
  return puede;
}

// Pide una respuesta JSON que cumpla el esquema (salida estructurada). Esfuerzo bajo: son tareas cortas y la pantalla
// espera. En Opus, Sonnet y Fable se activa el respaldo del servidor: si el modelo declina por sus filtros de
// seguridad, la API reintenta con otro modelo en el mismo pedido
async function pedirJson({ sistema, mensaje, esquema }) {
  const nombre = modelo();
  const conRespaldo = /^claude-(opus|sonnet|fable)/.test(nombre);
  const respuesta = await obtenerCliente().beta.messages.create({
    model: nombre,
    max_tokens: 16000,
    ...(conRespaldo && { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }),
    output_config: { effort: 'low', format: { type: 'json_schema', schema: esquema } },
    system: sistema,
    messages: [{ role: 'user', content: mensaje }],
  });
  if (respuesta.stop_reason === 'refusal') throw new ErrorIa('la IA declinó responder');
  if (respuesta.stop_reason === 'max_tokens') throw new ErrorIa('la respuesta de la IA quedó cortada');
  const texto = respuesta.content.find((bloque) => bloque.type === 'text')?.text;
  try {
    return JSON.parse(texto);
  } catch {
    throw new ErrorIa('la IA no devolvió el formato pedido');
  }
}

// ─── 1. Interpretar un escenario ─────────────────────────────────────────────

// Lo que la IA puede cambiar. Cada cambio es general (no hay un caso por ejemplo): un tipo, un valor y los meses
//   demanda       cuánto sube o baja la demanda (meses vacío: todos los meses)
//   crecimiento   cuánto crece la demanda cada mes, acumulado
//   donantes      más (+) o menos (−) donantes (meses vacío: todos los meses)
//   vencimiento   qué parte de lo que entra se vence
//   presentacion  de los convocados, qué parte dona
const TIPOS = ['demanda', 'crecimiento', 'donantes', 'vencimiento', 'presentacion'];
const COMPONENTES_VISTA = ['globulos_rojos', 'plaquetas'];
const ESTACIONES = [
  ['el verano', [12, 1, 2]],
  ['el otoño', [3, 4, 5]],
  ['el invierno', [6, 7, 8]],
  ['la primavera', [9, 10, 11]],
  ['las vacaciones de verano', [1]],
  ['las vacaciones de invierno', [7]],
  ['las fiestas de fin de año', [12]],
  ['el primer trimestre', [1, 2, 3]],
];

const ESQUEMA_ESCENARIO = {
  type: 'object',
  properties: {
    cambios: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          tipo: { type: 'string', enum: TIPOS },
          valor: { type: 'number' },
          meses: { type: 'array', items: { type: 'string' } },
          fragmento: { type: 'string' },
        },
        required: ['tipo', 'valor', 'meses', 'fragmento'],
        additionalProperties: false,
      },
    },
    vista: {
      type: 'object',
      properties: {
        componente: { anyOf: [{ type: 'string', enum: COMPONENTES_VISTA }, { type: 'null' }] },
        grupo: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      },
      required: ['componente', 'grupo'],
      additionalProperties: false,
    },
    preguntas: { type: 'array', items: { type: 'string' } },
    noEntendido: { type: 'array', items: { type: 'string' } },
    explicacion: { type: 'string' },
  },
  required: ['cambios', 'vista', 'preguntas', 'noEntendido', 'explicacion'],
  additionalProperties: false,
};

const numeroDeMes = (mes) => Number(mes.slice(5, 7));
const mesConAnio = (mes) => `${NOMBRES_MES[numeroDeMes(mes) - 1]} de ${mes.slice(0, 4)}`;

// "enero", "enero y febrero", "de enero a abril", "todos los meses"
function listarMeses(meses, periodos) {
  if (meses.length === periodos.length) return 'todos los meses';
  const nombres = meses.map((mes) => periodos.find((p) => p.mes === mes).nombreMes);
  const indices = meses.map((mes) => periodos.findIndex((p) => p.mes === mes));
  const seguidos = indices.every((indice, i) => i === 0 || indice === indices[i - 1] + 1);
  if (meses.length >= 3 && seguidos) return `de ${nombres[0]} a ${nombres.at(-1)}`;
  return nombres.length === 1 ? nombres[0] : `${nombres.slice(0, -1).join(', ')} y ${nombres.at(-1)}`;
}

// Las palabras del calendario que usa la gente, traducidas a los meses de esta proyección
function equivalencias(periodos) {
  const dentro = (numeros) => periodos.filter((p) => numeros.includes(numeroDeMes(p.mes))).map((p) => p.mes);
  const lineas = ESTACIONES.map(([nombre, numeros]) => {
    const meses = dentro(numeros);
    return `  - ${nombre}: ${meses.length > 0 ? meses.join(', ') : 'no está en la proyección'}`;
  });
  return [
    ...lineas,
    `  - este mes: ${periodos[0].mes}; el mes que viene: ${periodos[1].mes}`,
    '  - "los próximos N meses": los primeros N de la lista; "el semestre" o "todos los meses": meses vacío',
  ];
}

function instruccionesEscenario(periodos) {
  const lista = periodos.map((p) => `  ${p.numero}. ${p.mes} (${p.nombreMes}${p.numero === 1 ? ', desde hoy' : ''})`);
  return [
    'Sos el asistente de planificación de DonaVida, una red de donación de sangre de Argentina.',
    'El planificador describe un escenario con sus palabras y vos lo traducís a cambios sobre una proyección de 6 meses.',
    'No calculás nada y no opinás: solo traducís lo que dice. Después el sistema valida cada cambio y muestra su efecto.',
    '',
    'Los meses de la proyección (usá siempre el formato YYYY-MM):',
    ...lista,
    'Equivalencias de calendario (Argentina, hemisferio sur):',
    ...equivalencias(periodos),
    '',
    'Tipos de cambio. "valor" va como fracción (20 % = 0.2) y es el valor final, no una diferencia:',
    '- demanda: la demanda sube (+) o baja (−). Habla de consumo, uso, transfusiones, pacientes, cirugías, accidentes,',
    '  brotes o epidemias. De −0.5 a 1. "Sube un 25 %" → 0.25; "el doble" → 1; "baja a la mitad" → −0.5.',
    '  meses: los afectados; vacío si es en todos los meses.',
    '- crecimiento: una tendencia que se acumula mes a mes ("crece un 2 % por mes", "cada mes un poco más"). De −0.2 a 0.2.',
    '  meses siempre vacío.',
    '- donantes: vienen más (+) o menos (−) donantes. Habla de donantes, donaciones, gente que viene, colectas, campañas,',
    '  vacaciones, feriados largos, mal clima. De −0.8 a 1. "Un 30 % menos" → −0.3; "una campaña que suma un 20 %" → 0.2.',
    '  meses: los afectados; vacío si es en todos los meses.',
    '- vencimiento: qué parte de lo que entra se vence. De 0 a 0.5. "Se nos vence el 10 %" → 0.1. meses vacío.',
    '- presentacion: de los convocados, qué parte dona. De 0.05 a 1. "Vienen 3 de cada 10" → 0.3. meses vacío.',
    '',
    'Reglas:',
    '- Un escenario puede traer varios cambios: uno por cada efecto que describe.',
    '- fragmento: las palabras textuales del planificador en las que se basa cada cambio (pocas palabras, sin comillas).',
    '- Si la situación no dice sobre qué actúa, deducilo solo cuando es evidente: un brote o un accidente masivo es',
    '  demanda; unas vacaciones o un feriado largo son donantes; una campaña o una colecta son donantes.',
    '- Cantidades: usá las que dice. "La mitad", "un tercio", "el doble" valen. Si falta la cantidad o es vaga',
    '  ("un poco", "bastante", "va a haber un brote"), NO inventes un número: no lo pongas en cambios y escribí en',
    '  preguntas una pregunta corta y concreta para completarlo.',
    '- Te paso los supuestos actuales: si dice "sumale" o "otro 5 % más", el valor es el actual más lo que agrega.',
    '  "Sacá lo de enero" u "olvidate de la campaña" es el mismo tipo con valor 0 en esos meses.',
    '- vista: si nombra un componente (glóbulos rojos o plaquetas) o un grupo ("O negativo" → "O-", "A positivo" → "A+"),',
    '  completalo; si no, null. No cambia la cuenta: solo qué se mira.',
    '- noEntendido: lo que no se puede expresar con estos cambios (plata o costos, una institución en particular, meses',
    '  fuera de la proyección, cosas que no son de la planificación). Una frase corta cada uno: "lo que pidió: por qué no".',
    '  Si menciona algo así pero dice su efecto ("cierra un hospital y la demanda se duplica"), cargá el efecto y no lo',
    '  pongas en noEntendido: no hace falta aclarar la causa.',
    '- explicacion: una oración en castellano rioplatense con lo que entendiste; si preguntás algo, decilo.',
  ].join('\n');
}

// Lee la vista que pidió (componente y grupo). "0-" con cero también es O negativo
function leerVista(vista) {
  const componente = COMPONENTES_VISTA.includes(vista?.componente) ? vista.componente : null;
  const texto = typeof vista?.grupo === 'string' ? vista.grupo.replace(/\s/g, '').replace('−', '-').toUpperCase().replace(/^0/, 'O') : '';
  const coincide = texto.match(/^(A|B|AB|O)([+-])$/);
  const grupo = coincide ? { grupoSanguineo: coincide[1], factorRh: coincide[2] === '+' ? 'positivo' : 'negativo' } : null;
  return componente || grupo ? { componente, grupo } : null;
}

// Lo que entendió la IA → cambios sobre los supuestos actuales. Cada cambio pasa por las mismas reglas que la carga
// a mano (validarSupuestos): lo que no las cumple no se aplica y se explica en noEntendido.
// Devuelve los cambios en palabras, cada uno con el fragmento del texto del que salió
function aplicarInterpretacion(respuesta, actuales, periodos) {
  let supuestos = actuales;
  const cambios = [];
  const noEntendido = (respuesta.noEntendido ?? []).map(String).filter(Boolean);
  const enLaProyeccion = new Set(periodos.map((p) => p.mes));
  const todos = periodos.map((p) => p.mes);
  const desdeHasta = `va de ${mesConAnio(todos[0])} a ${mesConAnio(todos.at(-1))}`;

  const probar = (modificar, texto, fragmento) => {
    const candidato = modificar(structuredClone(supuestos));
    const { error, supuestos: validos } = validarSupuestos(candidato);
    if (error) {
      noEntendido.push(`${texto}: está fuera de lo que se puede cargar`);
      return;
    }
    supuestos = validos;
    cambios.push({ texto, fragmento });
  };
  const masOMenos = (valor, mas, menos) => (valor < 0 ? menos : mas);

  for (const cambio of respuesta.cambios ?? []) {
    const { tipo, valor } = cambio;
    if (!TIPOS.includes(tipo) || typeof valor !== 'number' || !Number.isFinite(valor)) continue;
    const fragmento = String(cambio.fragmento ?? '').trim();

    // Los meses que nombró: los que no están en la proyección no se aplican, y se explica por qué
    const pedidos = [...new Set((cambio.meses ?? []).map(String))];
    const fuera = pedidos.filter((mes) => !enLaProyeccion.has(mes));
    if (fuera.length > 0) {
      const cuales = fuera.map((mes) => (/^\d{4}-\d{2}$/.test(mes) ? mesConAnio(mes) : mes)).join(', ');
      noEntendido.push(`${fragmento || cuales}: ${cuales} no está en la proyección, que ${desdeHasta}`);
    }
    const meses = todos.filter((mes) => pedidos.includes(mes));
    if (pedidos.length > 0 && meses.length === 0) continue;
    const cuando = conMayuscula(listarMeses(meses.length > 0 ? meses : todos, periodos));

    if (tipo === 'crecimiento') {
      const texto = valor === 0 ? 'La demanda deja de crecer' : `La demanda ${masOMenos(valor, 'crece', 'baja')} un ${porcentaje(valor)} por mes`;
      probar((s) => ({ ...s, crecimientoMensual: valor }), texto, fragmento);
    } else if (tipo === 'demanda' && meses.length === 0) {
      const texto = valor === 0 ? 'La demanda vuelve a la de siempre' : `La demanda ${masOMenos(valor, 'sube', 'baja')} un ${porcentaje(valor)} en todos los meses`;
      probar((s) => ({ ...s, escenarioDemanda: valor }), texto, fragmento);
    } else if (tipo === 'demanda') {
      const texto = valor === 0 ? `${cuando}: la demanda de siempre` : `${cuando}: la demanda ${masOMenos(valor, 'sube', 'baja')} un ${porcentaje(valor)}`;
      probar((s) => ({ ...s, demandaPorMes: { ...s.demandaPorMes, ...Object.fromEntries(meses.map((mes) => [mes, valor])) } }), texto, fragmento);
    } else if (tipo === 'donantes') {
      // Menos donantes es una baja; más, un refuerzo. Un mes tiene uno u otro: el nuevo reemplaza al anterior
      const afectados = meses.length > 0 ? meses : todos;
      const texto = valor === 0 ? `${cuando}: los donantes de siempre` : `${cuando}: un ${porcentaje(valor)} ${masOMenos(valor, 'más', 'menos')} de donantes`;
      probar((s) => ({
        ...s,
        bajas: { ...s.bajas, ...Object.fromEntries(afectados.map((mes) => [mes, valor < 0 ? -valor : 0])) },
        refuerzos: { ...s.refuerzos, ...Object.fromEntries(afectados.map((mes) => [mes, valor > 0 ? valor : 0])) },
      }), texto, fragmento);
    } else if (tipo === 'vencimiento') {
      probar((s) => ({ ...s, tasaVencimiento: valor }), `Se vence el ${porcentaje(valor)} de lo que entra`, fragmento);
    } else if (tipo === 'presentacion') {
      const deCada10 = Math.round(valor * 10 * 1e6) / 1e6;
      const texto = Number.isInteger(deCada10) ? `De cada 10 convocados donan ${deCada10}` : `Dona el ${porcentaje(valor)} de los convocados`;
      probar((s) => ({ ...s, tasaPresentacion: valor }), texto, fragmento);
    }
  }

  const preguntas = (respuesta.preguntas ?? []).map((p) => String(p).trim()).filter(Boolean).slice(0, 3);
  return { cambios, noEntendido, preguntas, vista: leerVista(respuesta.vista), supuestos };
}

async function interpretarEscenario({ texto, supuestos, hoy }) {
  const periodos = armarPeriodos(hoy);
  const respuesta = await pedirJson({
    sistema: instruccionesEscenario(periodos),
    mensaje: `Supuestos actuales (fracciones), por si el escenario habla de ellos: ${JSON.stringify(supuestos)}\n\nEscenario del planificador:\n"""${texto}"""`,
    esquema: ESQUEMA_ESCENARIO,
  });
  return {
    origen: 'ia',
    modelo: modelo(),
    explicacion: String(respuesta.explicacion ?? '').trim(),
    ...aplicarInterpretacion(respuesta, supuestos, periodos),
  };
}

// ─── 2. Redactar el análisis ─────────────────────────────────────────────────

const ESQUEMA_ANALISIS = {
  type: 'object',
  properties: { recomendaciones: { type: 'array', items: { type: 'string' } } },
  required: ['recomendaciones'],
  additionalProperties: false,
};

const INSTRUCCIONES_ANALISIS = [
  'Sos el asistente de planificación de DonaVida, una red de donación de sangre de Argentina.',
  'Recibís una proyección de 6 meses ya calculada y escribís entre 3 y 4 recomendaciones para quien planifica las donaciones.',
  '',
  'Reglas:',
  '- Usá solo los números que aparecen en los datos, escritos igual. No hagas cuentas ni inventes cifras ni porcentajes.',
  '- Cada recomendación: una o dos oraciones en castellano rioplatense, concreta: qué hacer y cuándo. No repitas la tabla.',
  '- Temas: cuándo convocar y a cuántas personas, si conviene pedir unidades a otras instituciones de la red, qué hacer con el stock que se vence, qué mes cuidar y por qué.',
  '- Si hay supuestos cargados (meses con menos o más donantes, cambios de la demanda), relacioná las recomendaciones con ellos.',
  '- No hables de plata ni de costos: la proyección está en unidades y personas.',
  '- Si algo no está en los datos, no lo menciones.',
].join('\n');

// Los datos que recibe la IA: lo calculado, con los porcentajes ya escritos (así no tiene que hacer cuentas)
function armarHechos(plan) {
  const anio = (mes) => mes.slice(0, 4);
  const mesLegible = (p) => `${p.nombreMes} de ${anio(p.mes)}`;
  const masPide = plan.periodos.reduce((pico, p) => (p.aConvocar > pico.aConvocar ? p : pico));
  const { supuestos, base, total } = plan;
  return {
    queSeProyecta: `${plan.componente === 'plaquetas' ? 'plaquetas' : 'glóbulos rojos'}, ${plan.grupo ? `grupo ${plan.grupo.grupoSanguineo}${plan.grupo.factorRh === 'positivo' ? '+' : '−'}` : 'todos los grupos'}`,
    datosDeLosUltimos30Dias: {
      unidadesUsadas: base.usados,
      llegaronPorOtrasFuentes: base.otrasFuentes,
      deCada10ConvocadosDonan: Math.round(base.tasaPresentacion.tasa * 10),
      seVenceDeLoQueEntra: porcentaje(base.tasaVencimiento.tasa),
    },
    // Lo que cargó el planificador, para que las recomendaciones lo tengan en cuenta (por mes, abajo en "meses")
    supuestos: {
      crecimientoDeLaDemandaPorMes: porcentaje(supuestos.crecimientoMensual),
      cambioDeLaDemandaEnTodosLosMeses: `${supuestos.escenarioDemanda < 0 ? 'baja ' : 'sube '}${porcentaje(supuestos.escenarioDemanda)}`,
      ...(base.tasaPresentacion.segun === 'planificador' && { tasaDePresentacion: 'la cargó el planificador' }),
      ...(base.tasaVencimiento.segun === 'planificador' && { tasaDeVencimiento: 'la cargó el planificador' }),
    },
    meses: plan.periodos.map((p) => ({
      mes: mesLegible(p),
      consumo: p.consumo,
      llegaPorOtrasFuentes: p.otrasFuentes,
      donacionesConDonaVida: p.donaciones,
      personasAConvocar: p.aConvocar,
      perdidasPorVencimiento: p.perdidas,
      ...(p.baja > 0 && { menosDonantes: porcentaje(p.baja) }),
      ...(p.refuerzo > 0 && { masDonantesPorUnaCampana: porcentaje(p.refuerzo) }),
      ...(p.cambioDemanda && { demandaDeEseMes: `${p.cambioDemanda < 0 ? 'baja ' : 'sube '}${porcentaje(p.cambioDemanda)}` }),
    })),
    total: {
      consumo: total.consumo,
      llegaPorOtrasFuentes: total.otrasFuentes,
      donacionesConDonaVida: total.donaciones,
      personasAConvocar: total.aConvocar,
      perdidasPorVencimiento: total.perdidas,
    },
    destacados: {
      mesQueMasPide: { mes: mesLegible(masPide), personasAConvocar: masPide.aConvocar },
      stockDeHoyQueSeVenceSinUsarse: plan.periodos[0].stockQueSeVence,
    },
  };
}

// Los números de un texto: "4.621.500" (miles con punto, como se escribe en Argentina), "2,5" o "2.5" (decimales), "43"
function numerosDe(texto) {
  return (String(texto).match(/\d+(?:[.,]\d+)*/g) ?? []).map((numero) => {
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(numero)) return Number(numero.replace(/\./g, '').replace(',', '.'));
    return Number(numero.replace(',', '.'));
  });
}

// Los números que la IA puede usar: los de los datos, y unos pocos de uso común ("6 meses", "de cada 10")
function numerosPermitidos(hechos) {
  const permitidos = new Set([1, 2, 3, 4, 5, 6, 10, 30, 100]);
  const recorrer = (valor) => {
    if (typeof valor === 'number') permitidos.add(valor);
    else if (typeof valor === 'string') numerosDe(valor).forEach((n) => permitidos.add(n));
    else if (valor && typeof valor === 'object') Object.values(valor).forEach(recorrer);
  };
  recorrer(hechos);
  return permitidos;
}

async function redactarAnalisis(plan) {
  const hechos = armarHechos(plan);
  const respuesta = await pedirJson({
    sistema: INSTRUCCIONES_ANALISIS,
    mensaje: `La proyección:\n${JSON.stringify(hechos, null, 2)}`,
    esquema: ESQUEMA_ANALISIS,
  });
  const recomendaciones = (respuesta.recomendaciones ?? []).map((r) => String(r).trim()).filter(Boolean).slice(0, 4);
  if (recomendaciones.length === 0) throw new ErrorIa('la IA no escribió recomendaciones');

  // El control: un número que no está en la proyección es un número inventado
  const permitidos = numerosPermitidos(hechos);
  const inventados = recomendaciones.flatMap(numerosDe).filter((n) => !permitidos.has(n));
  if (inventados.length > 0) {
    throw new ErrorIa(`la IA usó números que no están en la proyección: ${inventados.join(', ')}`, 'La IA usó un número que no está en la proyección');
  }
  return recomendaciones;
}

module.exports = {
  iaDisponible,
  modelo,
  puedePedir,
  interpretarEscenario,
  redactarAnalisis,
  ErrorIa,
  // Lógica pura, exportada para los tests
  aplicarInterpretacion,
  armarHechos,
  numerosDe,
  numerosPermitidos,
  ESQUEMA_ESCENARIO,
};
