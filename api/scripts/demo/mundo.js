// Base de demo: el "mundo" fijo (instituciones, personas y parámetros) y las herramientas de azar y fechas.
//
// Todo es ficticio:
//   - instituciones y personas inventadas (las direcciones y coordenadas son de cada ciudad, para que el mapa tenga sentido)
//   - DNI desde 90.000.000 (un rango que todavía no está asignado) y correos @demo.test (dominio reservado:
//     nunca le llega un correo a una persona real)
// Los números que no salen del sistema son SUPUESTOS de la demo y están marcados así.

const SEMILLA = 20261209;
const DIAS_HISTORIA = 190; // un poco más de 6 meses: alcanza para las ventanas de 30 y 90 días y para las estadísticas
const CLAVE = 'Demo2026';
const DOMINIO = '@demo.test';
const DIA_MS = 24 * 60 * 60 * 1000;

// ─── Azar con semilla (mulberry32): con la misma semilla sale siempre lo mismo ──────────────────────
function crearAzar(semilla = SEMILLA) {
  let estado = semilla >>> 0;
  function numero() {
    estado = (estado + 0x6d2b79f5) >>> 0;
    let t = estado;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const entero = (min, max) => min + Math.floor(numero() * (max - min + 1)); // los dos incluidos
  return {
    numero,
    entero,
    entre: (min, max) => min + numero() * (max - min),
    elegir: (lista) => lista[Math.floor(numero() * lista.length)],
    si: (probabilidad) => numero() < probabilidad,
    // Elige una opción según su peso: [{ peso, ... }]
    ponderado(opciones) {
      const total = opciones.reduce((suma, o) => suma + o.peso, 0);
      let r = numero() * total;
      for (const opcion of opciones) {
        if (r < opcion.peso) return opcion;
        r -= opcion.peso;
      }
      return opciones[opciones.length - 1];
    },
    // Cuántos eventos pasan en un día con ese promedio (Poisson, método de Knuth: sirve para promedios chicos)
    poisson(promedio) {
      if (promedio <= 0) return 0;
      const limite = Math.exp(-promedio);
      let k = 0;
      let p = 1;
      do {
        k++;
        p *= numero();
      } while (p > limite);
      return k - 1;
    },
  };
}

// ─── Fechas ──────────────────────────────────────────────────────────────────────────────────────────
// Las fechas sueltas son texto 'YYYY-MM-DD'; los momentos, Date en hora de Argentina (UTC-3 todo el año)
const pad = (n) => String(n).padStart(2, '0');
const aFecha = (texto) => new Date(`${texto}T00:00:00.000Z`); // para las columnas @db.Date
const sumarDias = (texto, dias) => new Date(aFecha(texto).getTime() + dias * DIA_MS).toISOString().slice(0, 10);
// Meses de calendario, como la regla de la base (src/services/habilitacion.js): 31/12 + 2 meses = 28/2
const { sumarMeses } = require('../../src/services/habilitacion');
const diasEntre = (desde, hasta) => Math.round((aFecha(hasta) - aFecha(desde)) / DIA_MS);
const momento = (texto, hora, minutos = 0) => new Date(`${texto}T${pad(hora)}:${pad(minutos)}:00-03:00`);
const sumarMinutos = (fechaHora, minutos) => new Date(fechaHora.getTime() + Math.round(minutos * 60000));
// El día (en Argentina) de un momento
const fechaDe = (fechaHora) => new Date(fechaHora.getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
const mesDe = (fechaHora) => fechaDe(fechaHora).slice(0, 7);
const esDomingo = (texto) => aFecha(texto).getUTCDay() === 0;
// '08:00' → la hora que guarda Prisma en una columna @db.Time
const aHora = (texto) => new Date(`1970-01-01T${texto}:00.000Z`);
const minutosDe = (texto) => Number(texto.slice(0, 2)) * 60 + Number(texto.slice(3, 5));

// ─── Ciudades y grupos ───────────────────────────────────────────────────────────────────────────────
const CIUDADES = [
  { nombre: 'Neuquén', latitud: -38.9516, longitud: -68.0591, peso: 55 },
  { nombre: 'Cipolletti', latitud: -38.9339, longitud: -67.9903, peso: 20 },
  { nombre: 'Plottier', latitud: -38.9667, longitud: -68.2333, peso: 15 },
  { nombre: 'Centenario', latitud: -38.8295, longitud: -68.1316, peso: 10 },
];

// SUPUESTO de la demo: distribución aproximada de los grupos en la población (si se presenta, decir "aproximada"
// o reemplazarla por la de una fuente citada). Se usa para los donantes y para repartir el consumo.
const GRUPOS = [
  { grupoSanguineo: 'O', factorRh: 'positivo', peso: 45 },
  { grupoSanguineo: 'A', factorRh: 'positivo', peso: 30 },
  { grupoSanguineo: 'B', factorRh: 'positivo', peso: 8 },
  { grupoSanguineo: 'AB', factorRh: 'positivo', peso: 2 },
  { grupoSanguineo: 'O', factorRh: 'negativo', peso: 8 },
  { grupoSanguineo: 'A', factorRh: 'negativo', peso: 4 },
  { grupoSanguineo: 'B', factorRh: 'negativo', peso: 2 },
  { grupoSanguineo: 'AB', factorRh: 'negativo', peso: 1 },
];
const PESO_TOTAL_GRUPOS = GRUPOS.reduce((suma, g) => suma + g.peso, 0);
const proporcion = (grupo) => grupo.peso / PESO_TOTAL_GRUPOS;
const claveGrupo = (g) => `${g.grupoSanguineo}${g.factorRh === 'positivo' ? '+' : '−'}`;

// SUPUESTO: las donaciones bajan en las vacaciones (enero y julio) y un poco en febrero y diciembre
const ESTACION = { '01': 0.7, '02': 0.85, '07': 0.75, '12': 0.9 };
const factorEstacion = (fecha) => ESTACION[fecha.slice(5, 7)] ?? 1;

// ─── Instituciones ───────────────────────────────────────────────────────────────────────────────────
// consumo: unidades por día (SUPUESTO). reposicion: parte del consumo que llega por fuera de DonaVida
// (colectas, reposición de familiares, el centro regional): lo que falta se consigue convocando o pidiendo a otra
// institución. El banco de sangre hace colectas (unidades por día) y presta a los hospitales.
const INSTITUCIONES = [
  {
    clave: 'regional',
    nombre: 'Hospital Regional del Valle',
    tipo: 'hospital',
    direccion: 'Av. Argentina 1650, Neuquén',
    latitud: -38.942,
    longitud: -68.064,
    usuarios: [
      { email: 'regional', nombre: 'Laura', apellido: 'Méndez', cargo: 'Jefa de hemoterapia' },
      { email: 'guardia.regional', nombre: 'Pablo', apellido: 'Ríos', cargo: 'Guardia de hemoterapia' },
    ],
    consumo: { globulos_rojos: 3, plaquetas: 0.7 },
    reposicion: 0.88,
    franjas: [
      { desde: '08:00', hasta: '12:00', cupo: 8 },
      { desde: '15:00', hasta: '19:00', cupo: 6 },
    ],
    domingo: { desde: '09:00', hasta: '13:00', cupo: 4 },
  },
  {
    clave: 'limay',
    nombre: 'Clínica del Limay',
    tipo: 'hospital',
    direccion: 'Belgrano 450, Neuquén',
    latitud: -38.9575,
    longitud: -68.056,
    usuarios: [{ email: 'limay', nombre: 'Carolina', apellido: 'Suárez', cargo: 'Jefa de hemoterapia' }],
    consumo: { globulos_rojos: 1.2, plaquetas: 0.3 },
    reposicion: 0.88,
    franjas: [
      { desde: '08:00', hasta: '12:00', cupo: 5 },
      { desde: '15:00', hasta: '18:00', cupo: 3 },
    ],
  },
  {
    clave: 'altovalle',
    nombre: 'Hospital Comunitario Alto Valle',
    tipo: 'hospital',
    direccion: 'Mengelle 350, Cipolletti',
    latitud: -38.9365,
    longitud: -67.993,
    usuarios: [{ email: 'altovalle', nombre: 'Federico', apellido: 'Paz', cargo: 'Jefe de hemoterapia' }],
    consumo: { globulos_rojos: 1.6, plaquetas: 0.4 },
    reposicion: 0.88,
    franjas: [
      { desde: '08:00', hasta: '12:00', cupo: 5 },
      { desde: '15:00', hasta: '18:00', cupo: 4 },
    ],
  },
  {
    clave: 'confluencia',
    nombre: 'Centro de Hemoterapia Confluencia',
    tipo: 'banco_de_sangre',
    direccion: 'Av. Argentina 400, Plottier',
    latitud: -38.964,
    longitud: -68.231,
    usuarios: [{ email: 'confluencia', nombre: 'Silvia', apellido: 'Rojas', cargo: 'Directora técnica' }],
    consumo: { globulos_rojos: 0.3, plaquetas: 0.1 },
    colecta: { globulos_rojos: 2.6, plaquetas: 0.5 },
    franjas: [{ desde: '08:00', hasta: '13:00', cupo: 10 }],
  },
];

// Pide el alta y la administración todavía no la revisó (para mostrar la aprobación desde el panel del admin)
const INSTITUCION_PENDIENTE = {
  clave: 'ruta7',
  nombre: 'Clínica Ruta 7',
  tipo: 'hospital',
  direccion: 'Av. Libertador 250, Centenario',
  latitud: -38.831,
  longitud: -68.13,
  usuarios: [{ email: 'ruta7', nombre: 'Nicolás', apellido: 'Vera', cargo: 'Director médico' }],
};

const ADMIN = { email: 'admin', nombre: 'Coordinación', apellido: 'de la Red' };

// Stock mínimo de seguridad (TAREA-6): unos días de consumo de cada grupo. El banco guarda más para prestar.
// Los grupos que casi no se usan no tienen mínimo: si hace falta, se usa uno compatible
function stockMinimoDe(institucion) {
  const filas = [];
  for (const grupo of GRUPOS) {
    const rojos = institucion.colecta
      ? Math.max(1, Math.round(institucion.colecta.globulos_rojos * proporcion(grupo) * 2))
      : Math.round(institucion.consumo.globulos_rojos * proporcion(grupo) * 3);
    if (rojos > 0) filas.push({ ...grupo, componente: 'globulos_rojos', unidadesMinimas: rojos });
    if (proporcion(grupo) >= 0.3) filas.push({ ...grupo, componente: 'plaquetas', unidadesMinimas: 1 });
  }
  return filas;
}

// ─── Personas ────────────────────────────────────────────────────────────────────────────────────────
const NOMBRES_F = [
  'María', 'Valentina', 'Camila', 'Martina', 'Julieta', 'Florencia', 'Agustina', 'Carla', 'Micaela', 'Romina',
  'Daniela', 'Paula', 'Natalia', 'Gabriela', 'Lorena', 'Marina', 'Silvina', 'Verónica', 'Andrea', 'Celeste',
  'Antonella', 'Milagros', 'Rocío', 'Belén', 'Victoria', 'Josefina', 'Pilar', 'Abril', 'Candela', 'Luciana',
  'Cecilia', 'Mariana', 'Noelia', 'Soledad', 'Eugenia', 'Melina', 'Brenda', 'Ayelén', 'Jimena', 'Analía',
];
const NOMBRES_M = [
  'Juan', 'Matías', 'Nicolás', 'Santiago', 'Facundo', 'Lucas', 'Agustín', 'Franco', 'Gonzalo', 'Ignacio',
  'Federico', 'Leandro', 'Maximiliano', 'Emiliano', 'Ezequiel', 'Sebastián', 'Pablo', 'Marcelo', 'Gustavo', 'Hernán',
  'Alejandro', 'Rodrigo', 'Mauricio', 'Damián', 'Cristian', 'Germán', 'Ramiro', 'Lautaro', 'Bruno', 'Ariel',
  'Esteban', 'Fernando', 'Jorge', 'Mariano', 'Walter', 'Ricardo', 'Hugo', 'Leonel', 'Andrés', 'Iván',
];
const APELLIDOS = [
  'González', 'Rodríguez', 'López', 'Díaz', 'Martínez', 'Pérez', 'García', 'Sánchez', 'Romero', 'Sosa',
  'Álvarez', 'Torres', 'Ruiz', 'Ramírez', 'Flores', 'Benítez', 'Acosta', 'Medina', 'Aguirre', 'Giménez',
  'Gutiérrez', 'Pereyra', 'Molina', 'Ortiz', 'Silva', 'Núñez', 'Luna', 'Juárez', 'Cabrera', 'Morales',
  'Godoy', 'Moreno', 'Ferreyra', 'Domínguez', 'Carrizo', 'Peralta', 'Castillo', 'Ledesma', 'Quiroga', 'Vega',
  'Muñoz', 'Ojeda', 'Ponce', 'Villalba', 'Cardozo', 'Navarro', 'Coronel', 'Vázquez', 'Ramos', 'Vargas',
  'Cáceres', 'Arias', 'Figueroa', 'Correa', 'Maldonado', 'Rivero', 'Miranda', 'Mansilla', 'Farías', 'Roldán',
  'Guzmán', 'Agüero', 'Lucero', 'Cruz', 'Páez', 'Escobar', 'Mendoza', 'Barrios', 'Bustos', 'Ávila',
];
const CANTIDAD_DONANTES = 420;

// Los donantes de los casos de la demo, con su historia armada a propósito (ver el guion en simulacion.js).
// dias: días antes de hoy (un domingo se corre al sábado, porque los domingos no hay agenda)
const DONANTES_GUION = {
  lucia: {
    email: 'lucia', nombre: 'Lucía', apellido: 'Fernández', sexo: 'femenino', grupoSanguineo: 'O', factorRh: 'positivo',
    nacimiento: '1994-03-14', latitud: -38.9475, longitud: -68.0705, registro: -400,
    // Dos en el año: hoy está habilitada y tiene turno. Con la de hoy llega a 3, el máximo del año para las mujeres
    donaciones: [-183, -70], // la última, hace más de 2 meses antes de la convocatoria de hace 3 días
  },
  martin: {
    email: 'martin', nombre: 'Martín', apellido: 'Gómez', sexo: 'masculino', grupoSanguineo: 'O', factorRh: 'positivo',
    nacimiento: '1989-08-02', latitud: -38.9551, longitud: -68.0488, registro: -300,
    donaciones: [-101], // ayer le llegó una alerta que todavía no contestó
  },
  sofia: {
    email: 'sofia', nombre: 'Sofía', apellido: 'Herrera', sexo: 'femenino', grupoSanguineo: 'B', factorRh: 'positivo',
    nacimiento: '1998-11-21', latitud: -38.9398, longitud: -68.0812, registro: -250,
    donaciones: [-20], // donó hace 20 días: todavía no puede volver a donar
  },
  diego: {
    email: 'diego', nombre: 'Diego', apellido: 'Castro', sexo: 'masculino', grupoSanguineo: 'O', factorRh: 'positivo',
    nacimiento: '1992-06-09', latitud: -38.9602, longitud: -68.0655, registro: -350,
    donaciones: [-150], tatuaje: -60, // se tatuó hace 2 meses: diferido por el cuestionario
  },
  tomas: {
    email: 'tomas', nombre: 'Tomás', apellido: 'Ibáñez', sexo: 'masculino', grupoSanguineo: null, factorRh: null,
    nacimiento: '2003-01-27', latitud: -38.9493, longitud: -68.0569, registro: -9,
    donaciones: [], // recién registrado y sin grupo: se completa en su primera donación
  },
};

// "Lucía Fernández" → "lucia.fernandez"
const sinAcentos = (texto) => texto.normalize('NFD').replace(/[̀-ͯ]/g, '');
const paraCorreo = (texto) => sinAcentos(texto).toLowerCase().replace(/[^a-z0-9]+/g, '.');

module.exports = {
  SEMILLA,
  DIAS_HISTORIA,
  CLAVE,
  DOMINIO,
  crearAzar,
  pad,
  aFecha,
  sumarDias,
  sumarMeses,
  diasEntre,
  momento,
  sumarMinutos,
  fechaDe,
  mesDe,
  esDomingo,
  aHora,
  minutosDe,
  CIUDADES,
  GRUPOS,
  proporcion,
  claveGrupo,
  factorEstacion,
  INSTITUCIONES,
  INSTITUCION_PENDIENTE,
  ADMIN,
  stockMinimoDe,
  NOMBRES_F,
  NOMBRES_M,
  APELLIDOS,
  CANTIDAD_DONANTES,
  DONANTES_GUION,
  paraCorreo,
};
