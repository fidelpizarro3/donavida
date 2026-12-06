// TAREA-16 (IA): el asistente de la planificación. La IA hace dos cosas, y ninguna es calcular:
//   1. interpretarEscenario: traduce lo que escribe el planificador ("¿y si en enero vienen un 20 % menos de
//      donantes?") a los supuestos de la proyección. El planificador ve qué se entendió y confirma antes de aplicarlo.
//   2. redactarAnalisis: escribe 3 o 4 recomendaciones a partir de la proyección ya calculada.
// Los números los calcula siempre la fórmula (services/planificacion.js). Los controles están en el código, no en lo
// que se le pide a la IA:
//   - lo que interpreta pasa por validarSupuestos (rangos y meses), igual que lo que se carga a mano
//   - si el análisis trae un número que no está en la proyección, se descarta y queda el resumen con reglas
//   - sin clave de la API, con un error o si no responde, la pantalla sigue andando con el resumen con reglas
// Modelo: Claude Opus 5.5 por la API de Anthropic (se cambia con IA_MODELO en api/.env). Solo se le mandan la proyección
// y el texto del planificador: ningún dato personal.
const { validarSupuestos, armarPeriodos } = require('./planificacion');

const MODELO_POR_DEFECTO = 'claude-opus-5-5';
const MAXIMO_POR_HORA = 30; // pedidos a la IA por usuario: cada uno cuesta
const HORA_MS = 60 * 60 * 1000;
const COSTOS = { porUnidad: 'por unidad procesada', porVencida: 'por unidad vencida', porConvocado: 'por persona convocada' };
const DINERO = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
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

const numeroONulo = { anyOf: [{ type: 'number' }, { type: 'null' }] };
// Lo que devuelve la IA. Todo es obligatorio: lo que el planificador no dijo viene en null o vacío
const ESQUEMA_ESCENARIO = {
  type: 'object',
  properties: {
    crecimientoMensual: numeroONulo,
    escenarioDemanda: numeroONulo,
    bajas: {
      type: 'array',
      items: {
        type: 'object',
        properties: { mes: { type: 'string' }, fraccion: { type: 'number' } },
        required: ['mes', 'fraccion'],
        additionalProperties: false,
      },
    },
    tasaVencimiento: numeroONulo,
    costos: {
      type: 'object',
      properties: { porUnidad: numeroONulo, porVencida: numeroONulo, porConvocado: numeroONulo },
      required: ['porUnidad', 'porVencida', 'porConvocado'],
      additionalProperties: false,
    },
    noEntendido: { type: 'array', items: { type: 'string' } },
    explicacion: { type: 'string' },
  },
  required: ['crecimientoMensual', 'escenarioDemanda', 'bajas', 'tasaVencimiento', 'costos', 'noEntendido', 'explicacion'],
  additionalProperties: false,
};

function instruccionesEscenario(periodos) {
  const meses = periodos.map((p) => `${p.mes} (${p.nombreMes})`).join(', ');
  return [
    'Sos el asistente de planificación de DonaVida, una red de donación de sangre de Argentina.',
    'El planificador escribe un escenario con sus palabras y vos lo traducís a los supuestos de una proyección de 6 meses.',
    'No calculás nada: solo traducís lo que dice.',
    '',
    'Supuestos (los porcentajes van como fracción: 20 % = 0.2):',
    '- crecimientoMensual: cuánto crece (o baja, si es negativo) la demanda cada mes, de -0.2 a 0.2. "La demanda crece un 2 % por mes" → 0.02.',
    '- escenarioDemanda: un cambio de la demanda en todos los meses, de -0.5 a 1. "¿Y si la demanda sube un 10 %?" → 0.1.',
    `- bajas: los meses en que espera menos donantes, con la fracción (de 0 a 0.8). Solo estos meses: ${meses}.`,
    '  "En las vacaciones de verano" es enero; "en las de invierno", julio; "en invierno", de junio a agosto (solo los que estén en la lista).',
    '- tasaVencimiento: qué parte de lo que entra se vence, de 0 a 0.5. Solo si lo dice.',
    '- costos, en pesos: porUnidad (por unidad procesada), porVencida (por unidad vencida), porConvocado (por persona convocada). Solo si los dice.',
    '',
    'Reglas:',
    '- Completá solo lo que el planificador dijo: lo demás va en null o en una lista vacía.',
    '- Si pide algo que no se puede expresar con estos supuestos, o un mes que no está en la lista, no lo inventes: anotalo en noEntendido, en pocas palabras.',
    '- explicacion: una oración en castellano rioplatense con lo que entendiste.',
  ].join('\n');
}

// Lo que entendió la IA → cambios sobre los supuestos actuales. Cada cambio pasa por las mismas reglas que la carga
// a mano (validarSupuestos): lo que no las cumple no se aplica y se explica en noEntendido
function aplicarInterpretacion(respuesta, actuales, periodos) {
  let supuestos = actuales;
  const cambios = [];
  const noEntendido = (respuesta.noEntendido ?? []).map(String).filter(Boolean);
  const nombreDe = new Map(periodos.map((p) => [p.mes, p.nombreMes]));

  const probar = (modificar, texto) => {
    const candidato = modificar(structuredClone(supuestos));
    const { error, supuestos: validos } = validarSupuestos(candidato);
    if (error) {
      noEntendido.push(`${texto}: está fuera de lo que se puede cargar`);
      return;
    }
    supuestos = validos;
    cambios.push(texto);
  };

  const { crecimientoMensual, escenarioDemanda, tasaVencimiento } = respuesta;
  if (typeof crecimientoMensual === 'number') {
    probar((s) => ({ ...s, crecimientoMensual }), `La demanda ${crecimientoMensual < 0 ? 'baja' : 'crece'} un ${porcentaje(crecimientoMensual)} por mes`);
  }
  if (typeof escenarioDemanda === 'number') {
    probar((s) => ({ ...s, escenarioDemanda }), `La demanda ${escenarioDemanda < 0 ? 'baja' : 'sube'} un ${porcentaje(escenarioDemanda)} en todos los meses`);
  }
  for (const { mes, fraccion } of respuesta.bajas ?? []) {
    if (!nombreDe.has(mes)) {
      noEntendido.push(`${mes}: no está entre los próximos 6 meses`);
      continue;
    }
    probar((s) => ({ ...s, bajas: { ...s.bajas, [mes]: fraccion } }), `${conMayuscula(nombreDe.get(mes))}: un ${porcentaje(fraccion)} menos de donantes`);
  }
  if (typeof tasaVencimiento === 'number') {
    probar((s) => ({ ...s, tasaVencimiento }), `Se vence el ${porcentaje(tasaVencimiento)} de lo que entra`);
  }
  for (const [campo, texto] of Object.entries(COSTOS)) {
    const monto = respuesta.costos?.[campo];
    if (typeof monto === 'number') {
      probar((s) => ({ ...s, costos: { ...s.costos, [campo]: monto } }), `Costo ${texto}: ${DINERO.format(monto)}`);
    }
  }
  return { cambios, noEntendido, supuestos };
}

async function interpretarEscenario({ texto, supuestos, hoy }) {
  const periodos = armarPeriodos(hoy);
  const respuesta = await pedirJson({
    sistema: instruccionesEscenario(periodos),
    mensaje: `Supuestos actuales, por si el escenario habla de ellos: ${JSON.stringify(supuestos)}\n\nEscenario del planificador:\n"""${texto}"""`,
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
  '- Temas: cuándo convocar y a cuántas personas, si conviene pedir unidades a otras instituciones de la red, qué hacer con el stock que se vence, qué mes cuidar y por qué, el costo.',
  '- Si algo no está en los datos, no lo menciones.',
].join('\n');

// Los datos que recibe la IA: lo calculado, con los porcentajes y los montos ya escritos (así no tiene que hacer cuentas)
function armarHechos(plan) {
  const anio = (mes) => mes.slice(0, 4);
  const mesLegible = (p) => `${p.nombreMes} de ${anio(p.mes)}`;
  const masPide = plan.periodos.reduce((pico, p) => (p.aConvocar > pico.aConvocar ? p : pico));
  const masCaro = plan.periodos.reduce((pico, p) => (p.costo > pico.costo ? p : pico));
  const { supuestos, base, total } = plan;
  return {
    queSeProyecta: `${plan.componente === 'plaquetas' ? 'plaquetas' : 'glóbulos rojos'}, ${plan.grupo ? `grupo ${plan.grupo.grupoSanguineo}${plan.grupo.factorRh === 'positivo' ? '+' : '−'}` : 'todos los grupos'}`,
    datosDeLosUltimos30Dias: {
      unidadesUsadas: base.usados,
      llegaronPorOtrasFuentes: base.otrasFuentes,
      deCada10ConvocadosDonan: Math.round(base.tasaPresentacion.tasa * 10),
      seVenceDeLoQueEntra: porcentaje(base.tasaVencimiento.tasa),
    },
    supuestos: {
      crecimientoDeLaDemandaPorMes: porcentaje(supuestos.crecimientoMensual),
      cambioDeLaDemanda: porcentaje(supuestos.escenarioDemanda),
      mesesConMenosDonantes: Object.entries(supuestos.bajas).map(([mes, baja]) => ({
        mes: mesLegible(plan.periodos.find((p) => p.mes === mes) ?? { nombreMes: mes, mes }),
        menosDonantes: porcentaje(baja),
      })),
      costos: Object.fromEntries(Object.entries(COSTOS).map(([campo, texto]) => [texto, DINERO.format(supuestos.costos[campo])])),
    },
    meses: plan.periodos.map((p) => ({
      mes: mesLegible(p),
      consumo: p.consumo,
      llegaPorOtrasFuentes: p.otrasFuentes,
      donacionesConDonaVida: p.donaciones,
      personasAConvocar: p.aConvocar,
      perdidasPorVencimiento: p.perdidas,
      costo: DINERO.format(p.costo),
      ...(p.baja > 0 && { menosDonantes: porcentaje(p.baja) }),
    })),
    total: {
      consumo: total.consumo,
      llegaPorOtrasFuentes: total.otrasFuentes,
      donacionesConDonaVida: total.donaciones,
      personasAConvocar: total.aConvocar,
      perdidasPorVencimiento: total.perdidas,
      costo: DINERO.format(total.costo),
    },
    destacados: {
      mesQueMasPide: { mes: mesLegible(masPide), personasAConvocar: masPide.aConvocar },
      mesDeMayorGasto: { mes: mesLegible(masCaro), costo: DINERO.format(masCaro.costo) },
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
