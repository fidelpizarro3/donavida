// TAREA-16: proyección de los próximos 6 meses por escenarios. La ve el planificador: el usuario de la institución
// (la suya) o el admin (la red completa), como el cuadro de stock contra demanda (TAREA-15).
//
// No es un modelo de pronóstico entrenado: el sistema todavía no tiene el historial que haría falta (al menos dos años
// para ver la estacionalidad). Es una cuenta a la vista, que parte de los datos del sistema y de los supuestos que carga
// el planificador:
//   - del sistema (TAREA-15): lo que se usó en los últimos 30 días, el stock que se llega a usar antes de vencer y el
//     que se vencería sin usarse, y de cada 10 convocados cuántos terminan donando
//   - del sistema: lo que llegó por otras fuentes en los últimos 30 días (colectas, reposición de familiares, el centro
//     regional: unidades cargadas sin una donación de DonaVida, y transferencias recibidas) y qué parte de lo que entra se
//     termina venciendo (últimos 90 días)
//   - del planificador (a mano o con el asistente con IA):
//       · demanda: cuánto crece por mes, "¿y si sube un X %?" en todos los meses, y cambios de un mes puntual
//         (un brote, una temporada de cirugías)
//       · donantes: los meses con menos (vacaciones) o con más (una campaña, una colecta)
//       · qué parte de lo que entra se vence y de cada 10 convocados cuántos donan, si no quiere usar las del sistema
//
// Para cada mes, desde hoy hasta completar 6 (el primero, desde hoy hasta fin de mes):
//   demanda del mes = (1 + crecimiento)^(meses desde hoy) × (1 + escenario) × (1 + cambio de la demanda de ese mes)
//   donantes del mes = (1 − baja de ese mes) × (1 + refuerzo de ese mes)       (1 = los de siempre)
//   consumo        = usos de los últimos 30 días ÷ 30 × días del mes × demanda del mes
//   a recibir      = consumo ÷ (1 − tasa de vencimiento)        (para usar 100, si se vence el 5 %, hay que recibir 105)
//   pérdidas       = a recibir × tasa de vencimiento (+ el primer mes, el stock de hoy que se vence sin usarse)
//   otras fuentes  = lo que llegó por otras fuentes en 30 días ÷ 30 × días del mes × donantes del mes
//   donaciones     = a recibir − otras fuentes − stock útil (solo el primer mes)        (nunca menos de 0)
//   a convocar     = donaciones ÷ (tasa de presentación × donantes del mes, como mucho 1), redondeado para arriba
// Todo se expresa en unidades y personas: no se estiman costos en pesos, porque dependen de cada institución y no hay
// una fuente que los respalde.
// Se calcula por grupo sanguíneo y se suma. Simplificaciones (conservadoras): lo que sobra del stock no pasa al mes
// siguiente, y el crecimiento de la demanda lo tiene que cubrir DonaVida (las otras fuentes siguen al ritmo de hoy).
const prisma = require('../lib/prisma');
const { armarCuadro } = require('./stockDemanda');
const { obtenerFechaHoy } = require('../utils/validaciones');
const { formatearFecha, parsearFecha } = require('../utils/formateadores');

const MESES = 6;
const DIAS_CONSUMO = 30; // la misma ventana que el cuadro de stock contra demanda
const DIAS_HISTORIAL = 90;
const MS_POR_DIA = 24 * 60 * 60 * 1000;
const MINIMO_ENTRADAS = 20; // con menos unidades que esto, la tasa de vencimiento propia no es confiable
// SUPUESTO mientras no hay historial: qué parte de lo que entra se vence (las plaquetas duran solo 5 días)
const VENCIMIENTO_POR_DEFECTO = { globulos_rojos: 0.05, plaquetas: 0.15 };
const LIMITES = {
  crecimientoMensual: [-0.2, 0.2],
  escenarioDemanda: [-0.5, 1],
  tasaVencimiento: [0, 0.5],
  tasaPresentacion: [0.05, 1],
};
// Los supuestos de un mes puntual: { "YYYY-MM": fracción }. Un 0 no cambia nada y no se guarda
const POR_MES = {
  bajas: [0, 0.8], // menos donantes (vacaciones)
  refuerzos: [0, 1], // más donantes (una campaña, una colecta)
  demandaPorMes: [-0.5, 1], // la demanda de ese mes sube o baja (un brote, menos cirugías)
};
const NOMBRES_MES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];
const MES_VALIDO = /^\d{4}-(0[1-9]|1[0-2])$/;
const CAMPOS = ['consumo', 'aRecibir', 'otrasFuentes', 'donaciones', 'perdidas', 'aConvocar'];

const pad = (n) => String(n).padStart(2, '0');
const diasEntre = (desde, hasta) => Math.round((parsearFecha(hasta) - parsearFecha(desde)) / MS_POR_DIA);
const conMayuscula = (texto) => texto.charAt(0).toUpperCase() + texto.slice(1);
const porcentaje = (fraccion) => `${Math.round(fraccion * 100)} %`;
const claveDe = (g) => `${g.grupoSanguineo}|${g.factorRh}`;

// ─── Lógica pura ─────────────────────────────────────────────────────────────

// Los 6 meses de la proyección: el primero, desde hoy hasta fin de mes; los demás, completos
function armarPeriodos(hoy) {
  const periodos = [];
  let [anio, mes] = hoy.split('-').map(Number);
  for (let i = 0; i < MESES; i++) {
    const desde = i === 0 ? hoy : `${anio}-${pad(mes)}-01`;
    const hasta = formatearFecha(new Date(Date.UTC(anio, mes, 0))); // el día 0 del mes siguiente es el último de este
    periodos.push({ numero: i + 1, mes: `${anio}-${pad(mes)}`, nombreMes: NOMBRES_MES[mes - 1], desde, hasta, dias: diasEntre(desde, hasta) + 1 });
    mes += 1;
    if (mes > 12) {
      mes = 1;
      anio += 1;
    }
  }
  return periodos;
}

// Revisa los supuestos que manda el planificador (porcentajes como fracción: 0.2 = 20 %).
// Devuelve { error } o { supuestos } con los valores por defecto en lo que no mandó
function validarSupuestos(datos = {}) {
  if (datos === null || typeof datos !== 'object' || Array.isArray(datos)) return { error: 'supuestos tiene que ser un objeto' };
  const enRango = (valor, [min, max]) => typeof valor === 'number' && Number.isFinite(valor) && valor >= min && valor <= max;
  const rango = ([min, max]) => `entre ${min} y ${max}`;

  const supuestos = {
    crecimientoMensual: datos.crecimientoMensual ?? 0,
    escenarioDemanda: datos.escenarioDemanda ?? 0,
    bajas: {},
    refuerzos: {},
    demandaPorMes: {},
    tasaVencimiento: datos.tasaVencimiento ?? null, // null: se usa la del sistema
    tasaPresentacion: datos.tasaPresentacion ?? null, // null: se usa la del sistema
  };
  for (const campo of ['crecimientoMensual', 'escenarioDemanda']) {
    if (!enRango(supuestos[campo], LIMITES[campo])) return { error: `${campo} tiene que ser un número ${rango(LIMITES[campo])}` };
  }
  for (const campo of ['tasaVencimiento', 'tasaPresentacion']) {
    if (supuestos[campo] !== null && !enRango(supuestos[campo], LIMITES[campo])) {
      return { error: `${campo} tiene que ser un número ${rango(LIMITES[campo])}` };
    }
  }

  for (const [campo, limites] of Object.entries(POR_MES)) {
    const valores = datos[campo] ?? {};
    if (valores === null || typeof valores !== 'object' || Array.isArray(valores)) {
      return { error: `${campo} tiene que ser un objeto { "YYYY-MM": fracción }` };
    }
    for (const [mes, valor] of Object.entries(valores)) {
      if (!MES_VALIDO.test(mes)) return { error: `${campo}: "${mes}" no es un mes válido (YYYY-MM)` };
      if (!enRango(valor, limites)) return { error: `${campo}: la de ${mes} tiene que ser un número ${rango(limites)}` };
      if (valor !== 0) supuestos[campo][mes] = valor;
    }
  }
  return { supuestos };
}

const sumar = (filas) => Object.fromEntries(CAMPOS.map((campo) => [campo, filas.reduce((suma, f) => suma + f[campo], 0)]));

// La fórmula de arriba. grupos: [{ grupoSanguineo, factorRh, usados, otrasFuentes, utiles, seVencenSinUsar }]
// (usados y otrasFuentes: unidades en los últimos 30 días). Las cantidades se redondean por grupo (son unidades y
// personas); los totales son la suma de los grupos
function proyectar({ grupos, tasaPresentacion, tasaVencimiento, supuestos, hoy }) {
  const { crecimientoMensual, escenarioDemanda, bajas = {}, refuerzos = {}, demandaPorMes = {} } = supuestos;
  const periodos = armarPeriodos(hoy).map((periodo, i) => {
    const baja = bajas[periodo.mes] ?? 0;
    const refuerzo = refuerzos[periodo.mes] ?? 0;
    const cambioDemanda = demandaPorMes[periodo.mes] ?? 0;
    const donantes = (1 - baja) * (1 + refuerzo);
    // Nadie dona más de una vez por convocatoria: la tasa no pasa de 1
    const tasa = Math.min(1, tasaPresentacion * donantes);
    const factor = (1 + crecimientoMensual) ** i * (1 + escenarioDemanda) * (1 + cambioDemanda);
    const porGrupo = grupos.map((g) => {
      const consumo = (g.usados / DIAS_CONSUMO) * periodo.dias * factor;
      const aRecibir = consumo / (1 - tasaVencimiento);
      const otrasFuentes = (g.otrasFuentes / DIAS_CONSUMO) * periodo.dias * donantes;
      const stockUtil = i === 0 ? g.utiles : 0;
      const donaciones = Math.round(Math.max(0, aRecibir - otrasFuentes - stockUtil));
      const perdidas = Math.round(aRecibir * tasaVencimiento + (i === 0 ? g.seVencenSinUsar : 0));
      // El margen evita que un error de coma flotante sume una persona (3 ÷ 0,3 = 10,000000000000002)
      const aConvocar = Math.ceil(donaciones / tasa - 1e-9);
      return {
        grupoSanguineo: g.grupoSanguineo,
        factorRh: g.factorRh,
        consumo: Math.round(consumo),
        aRecibir: Math.round(aRecibir),
        otrasFuentes: Math.round(otrasFuentes),
        donaciones,
        perdidas,
        aConvocar,
      };
    });
    return {
      ...periodo,
      baja,
      refuerzo,
      cambioDemanda,
      tasaPresentacion: tasa,
      ...sumar(porGrupo),
      // Del stock de hoy, lo que se vencería antes de usarse (solo cuenta el primer mes)
      stockQueSeVence: i === 0 ? grupos.reduce((suma, g) => suma + g.seVencenSinUsar, 0) : 0,
      grupos: porGrupo,
    };
  });
  return { periodos, total: sumar(periodos) };
}

// El resumen en palabras, armado con reglas a partir de los números (sin IA)
function resumir({ periodos, total, base, componente, grupo }) {
  const que = componente === 'plaquetas' ? 'plaquetas' : 'glóbulos rojos';
  const deQuien = grupo ? ` de ${grupo.grupoSanguineo}${grupo.factorRh === 'positivo' ? '+' : '−'}` : '';
  const frases = [];
  if (total.consumo === 0) {
    frases.push(`En los últimos 30 días no se usaron ${que}${deQuien}: no hay demanda para proyectar.`);
    return frases;
  }

  const otras = total.otrasFuentes > 0
    ? ` Por colectas, reposición y transferencias llegarían unas ${total.otrasFuentes}.`
    : ' En los últimos 30 días no llegó nada por otras fuentes: todo depende de DonaVida.';
  const conDonaVida = total.donaciones > 0
    ? ` Con DonaVida hay que conseguir unas ${total.donaciones} donaciones: convocar a unas ${total.aConvocar} personas.`
    : ' Con eso y el stock de hoy alcanza: no hace falta convocar.';
  // Llega más de lo que se usa y aun así hay que convocar: una parte se vence, y se calcula por grupo
  // (lo que sobra de un grupo no cubre lo que falta de otro)
  const deOtroGrupo = total.donaciones > 0 && total.otrasFuentes >= total.consumo
    ? ' Llega más de lo que se usa, pero una parte se vence y no siempre es del grupo que hace falta: por eso igual hay que convocar.'
    : '';
  frases.push(`En los próximos 6 meses se usarían unas ${total.consumo} unidades de ${que}${deQuien}.${otras}${conDonaVida}${deOtroGrupo}`);

  const masPide = periodos.reduce((pico, p) => (p.aConvocar > pico.aConvocar ? p : pico));
  if (masPide.aConvocar > 0) {
    const motivos = [
      ...(masPide.baja > 0 ? [`un ${porcentaje(masPide.baja)} menos de donantes`] : []),
      ...(masPide.cambioDemanda > 0 ? [`un ${porcentaje(masPide.cambioDemanda)} más de demanda`] : []),
    ];
    const porque = motivos.length > 0 ? `, porque se espera ${motivos.join(' y ')}` : '';
    frases.push(
      `${conMayuscula(masPide.nombreMes)} es el mes que más pide: hay que convocar a ${masPide.aConvocar} personas${porque}. ` +
      'Conviene convocar antes o pedir unidades a la red.'
    );
  }

  if (total.perdidas > 0) {
    const delStock = periodos[0].stockQueSeVence;
    const aprovechar = delStock > 0
      ? ` ${delStock === 1 ? 'Una es' : `${delStock} son`} del stock de hoy y se vencería${delStock === 1 ? '' : 'n'} antes de usarse: conviene ofrecerla${delStock === 1 ? '' : 's'} a otra institución.`
      : '';
    frases.push(`Se perderían unas ${total.perdidas} unidades por vencimiento.${aprovechar}`);
  }

  // Qué tan firme es la cuenta
  if (base.usados < 10) {
    frases.push(`Ojo: la proyección sale de solo ${base.usados} ${base.usados === 1 ? 'uso' : 'usos'} en los últimos 30 días: es poco firme.`);
  }
  if (base.tasaPresentacion.segun === 'supuesto') {
    frases.push('Todavía no hay historial de convocatorias: se supone que dona la mitad de los convocados.');
  }
  if (base.tasaVencimiento.segun === 'supuesto') {
    frases.push(`Todavía no hay historial suficiente: se supone que se vence el ${porcentaje(base.tasaVencimiento.tasa)} de lo que entra.`);
  }
  return frases;
}

// ─── Con la base ─────────────────────────────────────────────────────────────

// Qué parte de lo que entra se termina venciendo, en los últimos 90 días.
// Entra: lo que ingresa y lo que llega por transferencia (para la red, solo lo que ingresa: las transferencias quedan adentro).
// idInstitucion undefined = la red completa (Prisma ignora los filtros undefined)
async function estimarTasaVencimiento(idInstitucion, componente) {
  const desde = new Date(Date.now() - DIAS_HISTORIAL * MS_POR_DIA);
  const [entradas, vencidas] = await Promise.all([
    prisma.movimientoUnidad.count({
      where: {
        tipo: { in: idInstitucion ? ['ingreso', 'transferencia'] : ['ingreso'] },
        idInstitucionDestino: idInstitucion,
        ocurridoEn: { gte: desde },
        unidad: { componente },
      },
    }),
    prisma.movimientoUnidad.count({
      where: { tipo: 'vencimiento', idInstitucionOrigen: idInstitucion, ocurridoEn: { gte: desde }, unidad: { componente } },
    }),
  ]);
  if (entradas < MINIMO_ENTRADAS) return { tasa: VENCIMIENTO_POR_DEFECTO[componente], segun: 'supuesto' };
  return { tasa: Math.min(LIMITES.tasaVencimiento[1], vencidas / entradas), segun: 'historial', entradas, vencidas };
}

// Lo que llegó por otras fuentes en los últimos 30 días, por grupo: unidades cargadas sin una donación de DonaVida
// (colectas, reposición de familiares, el centro regional) y transferencias recibidas (para la red, quedan adentro)
async function contarOtrasFuentes(idInstitucion, componente) {
  const desde = new Date(Date.now() - DIAS_CONSUMO * MS_POR_DIA);
  const movimientos = await prisma.movimientoUnidad.findMany({
    where: {
      idInstitucionDestino: idInstitucion,
      ocurridoEn: { gte: desde },
      OR: [
        { tipo: 'ingreso', unidad: { componente, idDonacion: null } },
        ...(idInstitucion ? [{ tipo: 'transferencia', unidad: { componente } }] : []),
      ],
    },
    select: { unidad: { select: { grupoSanguineo: true, factorRh: true } } },
  });
  const porGrupo = new Map();
  for (const { unidad } of movimientos) porGrupo.set(claveDe(unidad), (porGrupo.get(claveDe(unidad)) ?? 0) + 1);
  return porGrupo;
}

// Los datos del sistema de los que sale la proyección (no dependen de los supuestos: se consultan una vez)
async function cargarDatos(idInstitucion, componente) {
  const [cuadro, vencimientoSistema, otrasFuentes] = await Promise.all([
    armarCuadro(idInstitucion, componente),
    estimarTasaVencimiento(idInstitucion, componente),
    contarOtrasFuentes(idInstitucion, componente),
  ]);
  return { cuadro, vencimientoSistema, otrasFuentes };
}

// La proyección con los datos ya cargados. Las tasas del sistema se reemplazan por las del planificador si las cargó
function calcularPlanificacion({ cuadro, vencimientoSistema, otrasFuentes }, { componente, grupo, supuestos, hoy }) {
  const delPlanificador = (tasa) => ({ tasa, segun: 'planificador' });
  const tasaVencimiento = supuestos.tasaVencimiento === null ? vencimientoSistema : delPlanificador(supuestos.tasaVencimiento);
  const tasaPresentacion = (supuestos.tasaPresentacion ?? null) === null
    ? cuadro.tasaPresentacion
    : delPlanificador(supuestos.tasaPresentacion);

  const grupos = cuadro.grupos
    .filter((g) => !grupo || claveDe(g) === claveDe(grupo))
    .map((g) => ({
      grupoSanguineo: g.grupoSanguineo,
      factorRh: g.factorRh,
      usados: g.usados,
      otrasFuentes: otrasFuentes.get(claveDe(g)) ?? 0,
      disponible: g.disponible,
      utiles: g.disponible - g.seVencenSinUsar,
      seVencenSinUsar: g.seVencenSinUsar,
    }));
  const base = {
    diasConsumo: DIAS_CONSUMO,
    usados: grupos.reduce((suma, g) => suma + g.usados, 0),
    otrasFuentes: grupos.reduce((suma, g) => suma + g.otrasFuentes, 0),
    tasaPresentacion,
    tasaVencimiento,
    grupos,
  };
  const { periodos, total } = proyectar({
    grupos, tasaPresentacion: tasaPresentacion.tasa, tasaVencimiento: tasaVencimiento.tasa, supuestos, hoy,
  });

  return {
    componente,
    alcance: cuadro.alcance,
    grupo,
    base,
    supuestos,
    periodos,
    total,
    resumen: resumir({ periodos, total, base, componente, grupo }),
  };
}

// La proyección completa. grupo: { grupoSanguineo, factorRh } para ver uno solo, o null para todos
async function armarPlanificacion({ idInstitucion, componente, grupo = null, supuestos }) {
  const datos = await cargarDatos(idInstitucion, componente);
  return calcularPlanificacion(datos, { componente, grupo, supuestos, hoy: obtenerFechaHoy() });
}

// Los números que cambian con un escenario: el total de los 6 meses y el mes que más pide
function indicadores(plan) {
  const masPide = plan.periodos.reduce((pico, p) => (p.aConvocar > pico.aConvocar ? p : pico));
  const { consumo, donaciones, aConvocar, perdidas } = plan.total;
  return { consumo, donaciones, aConvocar, perdidas, mesQueMasPide: { mes: masPide.mes, nombreMes: masPide.nombreMes, aConvocar: masPide.aConvocar } };
}

// Cuánto cambia la proyección con un escenario, antes de aplicarlo: la misma cuenta con los supuestos de hoy y con
// los del escenario, sobre los mismos datos
async function compararEscenario({ idInstitucion, componente, grupo = null, actuales, nuevos }) {
  const datos = await cargarDatos(idInstitucion, componente);
  const hoy = obtenerFechaHoy();
  const con = (supuestos) => indicadores(calcularPlanificacion(datos, { componente, grupo, supuestos, hoy }));
  return { antes: con(actuales), despues: con(nuevos) };
}

module.exports = {
  armarPlanificacion,
  compararEscenario,
  validarSupuestos,
  // Lógica pura, exportada para los tests
  armarPeriodos,
  proyectar,
  resumir,
  VENCIMIENTO_POR_DEFECTO,
  NOMBRES_MES,
};
