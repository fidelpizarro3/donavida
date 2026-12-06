// TAREA-15: cuadro de stock contra demanda. TAREA-16: proyección de los próximos 6 meses (planificación) y su asistente
// con IA. Las rutas revisan permisos y datos de entrada; las cuentas están en services/stockDemanda.js y
// services/planificacion.js, y la IA en services/asistentePlanificacion.js.
const { Router } = require('express');
const prisma = require('../lib/prisma');
const { autenticar, autorizar } = require('../middlewares/auth');
const { datosInvalidos, obtenerFechaHoy, GRUPOS_VALIDOS, FACTORES_VALIDOS } = require('../utils/validaciones');
const { armarCuadro } = require('../services/stockDemanda');
const { armarPlanificacion, compararEscenario, validarSupuestos } = require('../services/planificacion');
const { iaDisponible, puedePedir, interpretarEscenario, redactarAnalisis, ErrorIa } = require('../services/asistentePlanificacion');

const router = Router();

// Solo los componentes que se guardan como unidades (tienen vencimiento definido en DV-5)
const COMPONENTES = ['globulos_rojos', 'plaquetas'];
const SIN_IA = 'La IA no está configurada en el servidor';

async function buscarInstitucionAprobada(idUsuario) {
  const vinculo = await prisma.usuarioInstitucion.findFirst({
    where: { idUsuario, institucion: { estado: 'aprobada' } },
  });
  return vinculo ? vinculo.idInstitucion : null;
}

// Qué mira quien pide: la institución, la suya; el admin, la red completa (idInstitucion undefined: sin filtro).
// Devuelve { idInstitucion }, o null si la institución no está aprobada (ya respondió el 403)
async function alcanceDelPedido(req, res) {
  if (req.usuario.rol !== 'institucion') return { idInstitucion: undefined };
  const idInstitucion = await buscarInstitucionAprobada(req.usuario.id);
  if (!idInstitucion) {
    res.status(403).json({ error: { codigo: 'SIN_PERMISO', mensaje: 'Tu institución no está aprobada' } });
    return null;
  }
  return { idInstitucion };
}

// GET /api/panel/stock-demanda?componente=globulos_rojos
//   - institución: su propio cuadro
//   - admin: el mismo cuadro sumando todas las instituciones de la red
router.get('/stock-demanda', autenticar, autorizar('institucion', 'admin'), async (req, res) => {
  const componente = req.query.componente ?? 'globulos_rojos';
  if (!COMPONENTES.includes(componente)) {
    return datosInvalidos(res, 'componente debe ser globulos_rojos o plaquetas');
  }

  const alcance = await alcanceDelPedido(req, res);
  if (!alcance) return undefined;

  res.json(await armarCuadro(alcance.idInstitucion, componente));
});

// Lo que piden la proyección y su análisis: componente, grupo (opcional) y supuestos.
// Devuelve { error } o { componente, grupo, supuestos }
function leerPedido(datos) {
  const componente = datos.componente ?? 'globulos_rojos';
  if (!COMPONENTES.includes(componente)) return { error: 'componente debe ser globulos_rojos o plaquetas' };
  const { grupoSanguineo, factorRh } = datos;
  if (Boolean(grupoSanguineo) !== Boolean(factorRh)) return { error: 'grupoSanguineo y factorRh van juntos' };
  if (grupoSanguineo && (!GRUPOS_VALIDOS.includes(grupoSanguineo) || !FACTORES_VALIDOS.includes(factorRh))) {
    return { error: 'grupoSanguineo debe ser A, B, AB u O y factorRh positivo o negativo' };
  }
  const { error, supuestos } = validarSupuestos(datos.supuestos ?? {});
  if (error) return { error };
  return { componente, grupo: grupoSanguineo ? { grupoSanguineo, factorRh } : null, supuestos };
}

// POST /api/panel/planificacion (TAREA-16): proyección de los próximos 6 meses por escenarios.
//   Body (todo opcional): { "componente": "globulos_rojos",
//                           "grupoSanguineo": "O", "factorRh": "negativo",        ← para ver un solo grupo
//                           "supuestos": { "crecimientoMensual": 0.02, "escenarioDemanda": 0.1,
//                                          "bajas": { "2027-01": 0.2 }, "refuerzos": { "2027-03": 0.3 },
//                                          "demandaPorMes": { "2027-02": 0.25 }, "tasaVencimiento": 0.05,
//                                          "tasaPresentacion": 0.4 } }
//   Los porcentajes van como fracción (0.2 = 20 %). Es POST porque los supuestos son un objeto: no guarda nada.
//   - institución: la suya; admin: la red completa (como el cuadro de stock contra demanda)
//   La respuesta dice además si la IA está disponible (ia.disponible), para que la pantalla ofrezca usarla
router.post('/planificacion', autenticar, autorizar('institucion', 'admin'), async (req, res) => {
  const pedido = leerPedido(req.body ?? {});
  if (pedido.error) return datosInvalidos(res, pedido.error);

  const alcance = await alcanceDelPedido(req, res);
  if (!alcance) return undefined;

  const plan = await armarPlanificacion({ idInstitucion: alcance.idInstitucion, ...pedido });
  res.json({ ...plan, ia: { disponible: iaDisponible() } });
});

// POST /api/panel/planificacion/escenario (TAREA-16, IA): traduce un escenario escrito por el planificador a supuestos.
//   Body: { "texto": "¿y si en enero vienen un 20 % menos de donantes?", "supuestos": { ...los actuales },
//           "componente", "grupoSanguineo", "factorRh": lo que está mirando (opcional, como en la proyección) }
//   No aplica nada. Devuelve:
//   - cambios: [{ texto, fragmento }]: lo que entendió, en palabras, y las palabras del planificador de las que sale
//   - preguntas: lo que le falta saber (una cantidad que no dijo); noEntendido: lo que no se puede cargar
//   - vista: si nombró un componente o un grupo, para pasar a mirar ese ({ componente, grupo }), o null
//   - supuestos: los actuales con los cambios ya validados
//   - impacto: { antes, despues }: los totales y el mes que más pide, con los supuestos de hoy y con los del escenario
//     (la misma cuenta, sobre la vista que corresponde), o null si no hay cambios
router.post('/planificacion/escenario', autenticar, autorizar('institucion', 'admin'), async (req, res) => {
  const datos = req.body ?? {};
  const texto = typeof datos.texto === 'string' ? datos.texto.trim() : '';
  if (texto.length < 3 || texto.length > 500) return datosInvalidos(res, 'texto tiene que tener entre 3 y 500 caracteres');
  const pedido = leerPedido(datos);
  if (pedido.error) return datosInvalidos(res, pedido.error);
  const { supuestos } = pedido;

  const alcance = await alcanceDelPedido(req, res);
  if (!alcance) return undefined;
  if (!iaDisponible()) {
    return res.status(503).json({ error: { codigo: 'NO_CONFIGURADO', mensaje: `${SIN_IA}: cargá los supuestos a mano` } });
  }
  if (!puedePedir(req.usuario.id)) {
    return res.status(429).json({ error: { codigo: 'DEMASIADOS_PEDIDOS', mensaje: 'Hiciste muchos pedidos a la IA en la última hora: probá más tarde' } });
  }

  let interpretacion;
  try {
    interpretacion = await interpretarEscenario({ texto, supuestos, hoy: obtenerFechaHoy() });
  } catch (err) {
    console.error('IA, escenario:', err.message);
    return res.status(502).json({ error: { codigo: 'ERROR_IA', mensaje: 'No se pudo interpretar el escenario ahora: probá de nuevo o cargá los supuestos a mano' } });
  }

  // El efecto se calcula sobre lo que va a mirar: si nombró un componente o un grupo, sobre ese
  const componente = interpretacion.vista?.componente ?? pedido.componente;
  const grupo = interpretacion.vista?.grupo ?? pedido.grupo;
  const impacto = interpretacion.cambios.length > 0
    ? await compararEscenario({ idInstitucion: alcance.idInstitucion, componente, grupo, actuales: supuestos, nuevos: interpretacion.supuestos })
    : null;
  return res.json({ ...interpretacion, impacto });
});

// POST /api/panel/planificacion/analisis (TAREA-16, IA): recomendaciones redactadas a partir de la proyección.
//   Body: el mismo que POST /api/panel/planificacion. La API vuelve a calcular la proyección (no usa números que mande
//   el navegador) y se la pasa a la IA. Si la IA no está, falla o usa un número que no está en la proyección,
//   responde el resumen armado con reglas: { origen: 'reglas', recomendaciones, aviso }
router.post('/planificacion/analisis', autenticar, autorizar('institucion', 'admin'), async (req, res) => {
  const pedido = leerPedido(req.body ?? {});
  if (pedido.error) return datosInvalidos(res, pedido.error);

  const alcance = await alcanceDelPedido(req, res);
  if (!alcance) return undefined;

  const plan = await armarPlanificacion({ idInstitucion: alcance.idInstitucion, ...pedido });
  const conReglas = (aviso) => res.json({ origen: 'reglas', recomendaciones: plan.resumen, aviso: `${aviso}: este es el resumen automático` });
  if (!iaDisponible()) return conReglas(SIN_IA);
  if (!puedePedir(req.usuario.id)) return conReglas('Hiciste muchos pedidos a la IA en la última hora');

  try {
    res.json({ origen: 'ia', recomendaciones: await redactarAnalisis(plan) });
  } catch (err) {
    console.error('IA, análisis:', err.message);
    conReglas(err instanceof ErrorIa ? err.aviso : 'No se pudo usar la IA ahora');
  }
});

module.exports = router;
