// Genera 36 meses de historial simulado de inventario para "Hospital Simulado".
// El sistema es nuevo y no tiene historial: sin estos datos no se puede probar la planificación.
// Uso, desde api/:  npm run seed:historial
//
// - Semilla fija: con la misma semilla (y el mismo día) siempre salen los mismos datos.
// - Solo toca los datos de "Hospital Simulado": se puede correr las veces que se quiera.
// - Se simula por mes: oferta (ingresos) y demanda por separado. Lo que sobra se vence;
//   lo que falta queda como necesidad vencida (la demanda que no se pudo cubrir).
require('dotenv').config({ quiet: true });
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const prisma = require('../src/lib/prisma');

const SEMILLA = 2026;
const MESES = 36;
const EMAIL = 'simulado@donavida.com';
const PASSWORD = 'simulado123';
const NOMBRE_INSTITUCION = 'Hospital Simulado';

// Generador pseudoaleatorio con semilla (mulberry32): reemplaza a Math.random()
function mulberry32(semilla) {
  return function () {
    let t = (semilla += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const azar = mulberry32(SEMILLA);
const entero = (min, max) => min + Math.floor(azar() * (max - min + 1)); // ambos incluidos
const ruido = () => 0.9 + azar() * 0.2; // ±10 %

// Proporciones de grupos en la población argentina
const GRUPOS = [
  { grupoSanguineo: 'O', factorRh: 'positivo', proporcion: 0.38 },
  { grupoSanguineo: 'A', factorRh: 'positivo', proporcion: 0.3 },
  { grupoSanguineo: 'O', factorRh: 'negativo', proporcion: 0.09 },
  { grupoSanguineo: 'B', factorRh: 'positivo', proporcion: 0.09 },
  { grupoSanguineo: 'A', factorRh: 'negativo', proporcion: 0.07 },
  { grupoSanguineo: 'AB', factorRh: 'positivo', proporcion: 0.03 },
  { grupoSanguineo: 'B', factorRh: 'negativo', proporcion: 0.03 },
  { grupoSanguineo: 'AB', factorRh: 'negativo', proporcion: 0.01 },
];
function sortearGrupo() {
  let r = azar();
  for (const g of GRUPOS) {
    if (r < g.proporcion) return g;
    r -= g.proporcion;
  }
  return GRUPOS[0];
}

// Estacionalidad por mes del año (índice 0 = enero).
// Oferta: caen las donaciones en vacaciones (enero, julio). Demanda: algo más alta en invierno.
const ESTACION_OFERTA = [0.8, 0.9, 1.03, 1.05, 1.05, 1.0, 0.82, 0.98, 1.05, 1.06, 1.05, 0.92];
const ESTACION_DEMANDA = [0.95, 0.97, 1.0, 1.0, 1.02, 1.05, 1.05, 1.05, 1.0, 1.0, 0.98, 0.95];
const TENDENCIA = 0.01; // +1 % por mes

const COMPONENTES = [
  // demanda: proporción de la oferta base que se demanda; tasaVencimiento: parte que se vence aunque haya demanda
  { componente: 'globulos_rojos', sigla: 'GR', base: 60, demanda: 0.97, vidaDias: 42, diasUsoMax: 21, tasaVencimiento: 0.05 },
  { componente: 'plaquetas', sigla: 'PL', base: 25, demanda: 0.86, vidaDias: 5, diasUsoMax: 4, tasaVencimiento: 0.15 },
];

// Fechas en UTC a medianoche: las columnas son @db.Date y así no se corren de día por la zona horaria
const fecha = (anio, mes, dia) => new Date(Date.UTC(anio, mes, dia));
const sumarDias = (f, dias) => new Date(f.getTime() + dias * 86400000);
const diasDelMes = (anio, mes) => new Date(Date.UTC(anio, mes + 1, 0)).getUTCDate();

async function prepararInstitucion() {
  let institucion = await prisma.institucion.findFirst({ where: { nombre: NOMBRE_INSTITUCION } });
  if (!institucion) {
    institucion = await prisma.institucion.create({
      data: {
        nombre: NOMBRE_INSTITUCION,
        direccion: 'Buenos Aires 450, Neuquén',
        tipo: 'hospital',
        estado: 'aprobada',
        latitud: -38.9516,
        longitud: -68.0591,
      },
    });
  }

  const usuario = await prisma.usuario.upsert({
    where: { email: EMAIL },
    update: {},
    create: {
      email: EMAIL,
      passwordHash: await bcrypt.hash(PASSWORD, 10),
      nombre: 'Usuario',
      apellido: 'Simulado',
      rol: 'institucion',
      emailVerificado: true,
    },
  });

  await prisma.usuarioInstitucion.upsert({
    where: { idUsuario_idInstitucion: { idUsuario: usuario.idUsuario, idInstitucion: institucion.idInstitucion } },
    update: {},
    create: { idUsuario: usuario.idUsuario, idInstitucion: institucion.idInstitucion, cargo: 'Jefe de hemoterapia' },
  });

  return institucion.idInstitucion;
}

function generar(idInstitucion, hoy) {
  const unidades = [];
  const movimientos = [];
  const necesidades = [];
  const totales = {};

  const movimiento = (idUnidadSangre, tipo, estadoAnterior, estadoNuevo, ocurridoEn) => ({
    idMovimientoUnidad: crypto.randomUUID(),
    idUnidadSangre,
    tipo,
    estadoAnterior,
    estadoNuevo,
    idInstitucionOrigen: tipo === 'ingreso' ? null : idInstitucion,
    idInstitucionDestino: tipo === 'ingreso' ? idInstitucion : null,
    ocurridoEn,
  });

  for (const c of COMPONENTES) {
    const t = (totales[c.componente] = { ingresos: 0, usadas: 0, vencidas: 0, disponibles: 0, faltante: 0 });
    let numero = 0;

    // Desde hace 36 meses hasta el mes actual (incompleto: solo hasta hoy)
    for (let i = MESES; i >= 0; i--) {
      const anio = hoy.getUTCFullYear();
      const mes = hoy.getUTCMonth() - i; // Date.UTC acomoda los meses negativos
      const inicio = fecha(anio, mes, 1);
      const [a, m] = [inicio.getUTCFullYear(), inicio.getUTCMonth()];
      const esMesActual = i === 0;
      const ultimoDia = esMesActual ? hoy.getUTCDate() : diasDelMes(a, m);
      const parteDelMes = ultimoDia / diasDelMes(a, m);

      const tendencia = 1 + TENDENCIA * (MESES - i);
      const ingresos = Math.round(c.base * tendencia * ESTACION_OFERTA[m] * ruido() * parteDelMes);
      const demanda = Math.round(c.base * c.demanda * tendencia * ESTACION_DEMANDA[m] * ruido() * parteDelMes);

      // Se cubre la demanda con lo que entra, salvo una parte que se vence igual
      const usadas = Math.min(demanda, Math.round(ingresos * (1 - c.tasaVencimiento)));
      const faltante = demanda - usadas;

      for (let u = 0; u < ingresos; u++) {
        const idUnidadSangre = crypto.randomUUID();
        const grupo = sortearGrupo();
        const fechaExtraccion = fecha(a, m, entero(1, ultimoDia));
        const fechaVencimiento = sumarDias(fechaExtraccion, c.vidaDias);

        // Las primeras "usadas" unidades del mes se usan; el resto se vence.
        // Si la fecha de uso o de vencimiento todavía no llegó, la unidad sigue disponible (stock de hoy).
        let estado;
        let fechaFinal;
        if (u < usadas) {
          fechaFinal = sumarDias(fechaExtraccion, entero(1, c.diasUsoMax));
          estado = fechaFinal <= hoy ? 'usada' : 'disponible';
        } else {
          fechaFinal = fechaVencimiento;
          estado = fechaFinal <= hoy ? 'vencida' : 'disponible';
        }

        unidades.push({
          idUnidadSangre,
          codigo: `SIM-${c.sigla}-${String(++numero).padStart(5, '0')}`,
          idInstitucion,
          grupoSanguineo: grupo.grupoSanguineo,
          factorRh: grupo.factorRh,
          componente: c.componente,
          fechaExtraccion,
          fechaVencimiento,
          estado,
        });
        movimientos.push(movimiento(idUnidadSangre, 'ingreso', null, 'disponible', fechaExtraccion));
        if (estado === 'usada') movimientos.push(movimiento(idUnidadSangre, 'uso', 'disponible', 'usada', fechaFinal));
        if (estado === 'vencida') movimientos.push(movimiento(idUnidadSangre, 'vencimiento', 'disponible', 'vencida', fechaFinal));

        t.ingresos++;
        t[estado === 'usada' ? 'usadas' : estado === 'vencida' ? 'vencidas' : 'disponibles']++;
      }

      // La demanda que no se pudo cubrir queda como necesidades vencidas, repartidas por grupo
      if (faltante > 0 && !esMesActual) {
        const porGrupo = new Map();
        for (let f = 0; f < faltante; f++) {
          const g = sortearGrupo();
          const clave = `${g.grupoSanguineo}|${g.factorRh}`;
          porGrupo.set(clave, (porGrupo.get(clave) || 0) + 1);
        }
        const finDeMes = fecha(a, m, ultimoDia);
        for (const [clave, cantidad] of porGrupo) {
          const [grupoSanguineo, factorRh] = clave.split('|');
          necesidades.push({
            idInstitucion,
            grupoSanguineo,
            factorRh,
            componente: c.componente,
            unidadesSolicitadas: cantidad,
            unidadesCubiertas: 0,
            urgencia: 'normal',
            fechaLimite: finDeMes,
            estado: 'vencida',
            creadaEn: fecha(a, m, entero(1, ultimoDia)),
            cerradaEn: finDeMes,
          });
        }
        t.faltante += faltante;
      }
    }
  }

  return { unidades, movimientos, necesidades, totales };
}

// createMany en tandas, para no pasar el límite de parámetros de Postgres
async function insertarEnTandas(tx, modelo, filas, tamanio = 1000) {
  for (let i = 0; i < filas.length; i += tamanio) {
    await tx[modelo].createMany({ data: filas.slice(i, i + tamanio) });
  }
}

async function main() {
  const ahora = new Date();
  const hoy = fecha(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());

  const idInstitucion = await prepararInstitucion();
  const { unidades, movimientos, necesidades, totales } = generar(idInstitucion, hoy);

  await prisma.$transaction(
    async (tx) => {
      // Primero lo que apunta a las unidades, después las unidades
      await tx.movimientoUnidad.deleteMany({ where: { unidad: { idInstitucion } } });
      await tx.unidadSangre.deleteMany({ where: { idInstitucion } });
      await tx.necesidad.deleteMany({ where: { idInstitucion } });

      await insertarEnTandas(tx, 'unidadSangre', unidades);
      await insertarEnTandas(tx, 'movimientoUnidad', movimientos);
      await insertarEnTandas(tx, 'necesidad', necesidades);
    },
    { timeout: 120000 }
  );

  console.log(`Historial generado para ${NOMBRE_INSTITUCION} (${idInstitucion})`);
  console.table(totales);
  console.log(`Unidades: ${unidades.length} · Movimientos: ${movimientos.length} · Necesidades: ${necesidades.length}`);
  console.log(`Para entrar al panel: ${EMAIL} / ${PASSWORD}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
