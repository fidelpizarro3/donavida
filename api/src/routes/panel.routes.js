// TAREA-15: cuadro de stock contra demanda. TAREA-16: proyección de los próximos 6 meses (planificación).
// Las rutas revisan permisos y datos de entrada; las cuentas están en services/stockDemanda.js y services/planificacion.js.
const { Router } = require('express');
const prisma = require('../lib/prisma');
const { autenticar, autorizar } = require('../middlewares/auth');
const { datosInvalidos, GRUPOS_VALIDOS, FACTORES_VALIDOS } = require('../utils/validaciones');
const { armarCuadro } = require('../services/stockDemanda');
const { armarPlanificacion, validarSupuestos } = require('../services/planificacion');

const router = Router();

// Solo los componentes que se guardan como unidades (tienen vencimiento definido en DV-5)
const COMPONENTES = ['globulos_rojos', 'plaquetas'];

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

// POST /api/panel/planificacion (TAREA-16): proyección de los próximos 6 meses por escenarios.
//   Body (todo opcional): { "componente": "globulos_rojos",
//                           "grupoSanguineo": "O", "factorRh": "negativo",        ← para ver un solo grupo
//                           "supuestos": { "crecimientoMensual": 0.02, "escenarioDemanda": 0.1,
//                                          "bajas": { "2027-01": 0.2 }, "tasaVencimiento": 0.05,
//                                          "costos": { "porUnidad": 50000, "porVencida": 50000, "porConvocado": 500 } } }
//   Los porcentajes van como fracción (0.2 = 20 %). Es POST porque los supuestos son un objeto: no guarda nada.
//   - institución: la suya; admin: la red completa (como el cuadro de stock contra demanda)
router.post('/planificacion', autenticar, autorizar('institucion', 'admin'), async (req, res) => {
  const datos = req.body ?? {};
  const componente = datos.componente ?? 'globulos_rojos';
  if (!COMPONENTES.includes(componente)) {
    return datosInvalidos(res, 'componente debe ser globulos_rojos o plaquetas');
  }
  const { grupoSanguineo, factorRh } = datos;
  if (Boolean(grupoSanguineo) !== Boolean(factorRh)) {
    return datosInvalidos(res, 'grupoSanguineo y factorRh van juntos');
  }
  if (grupoSanguineo && (!GRUPOS_VALIDOS.includes(grupoSanguineo) || !FACTORES_VALIDOS.includes(factorRh))) {
    return datosInvalidos(res, 'grupoSanguineo debe ser A, B, AB u O y factorRh positivo o negativo');
  }
  const { error, supuestos } = validarSupuestos(datos.supuestos ?? {});
  if (error) return datosInvalidos(res, error);

  const alcance = await alcanceDelPedido(req, res);
  if (!alcance) return undefined;

  res.json(await armarPlanificacion({
    idInstitucion: alcance.idInstitucion,
    componente,
    grupo: grupoSanguineo ? { grupoSanguineo, factorRh } : null,
    supuestos,
  }));
});

module.exports = router;
