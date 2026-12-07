// Base de demo: simulación día por día de la actividad de la red, con las mismas reglas que la API.
// No toca la base: arma las filas en memoria y preparar.js las inserta.
//
// Reglas que respeta:
//   - convoca solo a donantes con grupo compatible (compatibilidad.js), habilitados (cuestionario respondido, 2 meses
//     desde su última donación, sin pasar el tope del año y sin diferimientos), con las alertas activas, dentro del radio, con menos de 4 alertas
//     en el mes y que no hayan sido convocados para esa misma necesidad (convocatoria.js)
//   - cada convocatoria se recorta al cupo libre de la agenda y a lo que falta (cupoLibre)
//   - el que acepta reserva un turno en una franja con lugar, antes de la fecha límite; ese día dona (realizada, o
//     rechazada en el control médico) o no viene (ausente). También puede cancelar y el lugar se libera
//   - cada donación realizada crea su unidad y suma a la necesidad; al completarse, la necesidad se cierra, se cierran
//     sus convocatorias y se cancelan las alertas de los que todavía no habían ido (cierreNecesidad.js)
//   - una necesidad que pasa su fecha límite sin cubrirse queda vencida (cerrarVencidas)
//   - las unidades vencen a los 42 días (glóbulos rojos) o a los 5 (plaquetas). Se usa primero la que vence antes;
//     la que se vence pasa a "vencida" a la madrugada y el hospital la descarta unos días después (TAREA-7)
//   - transferencias: pendiente → aceptada (reserva) → recibida, o rechazada / expirada (transferencias.js), prestando
//     solo lo que deja a la otra institución por encima de su stock mínimo (cobertura.js)
// Lo que pasaría desde hoy a las 00:00 no pasa: queda pendiente (turnos reservados, alertas sin contestar, unidades
// en camino), como en un sistema que está funcionando.
const crypto = require('crypto');
const { gruposCompatibles, esGrupoExacto } = require('../../src/services/compatibilidad');
const { distanciaKm } = require('../../src/services/distancia');
const { elegirCanal, armarMotivo } = require('../../src/services/convocatoria');
const { DIAS_DE_VIDA, generarCodigo, calcularDiasRestantes } = require('../../src/services/unidades');
const { unidadesQueSeLleganAUsar } = require('../../src/services/stockDemanda');
const M = require('./mundo');

// Las reglas de la base (preparar.js las verifica): 2 meses entre donaciones y un tope por año según el sexo
// (Ministerio de Salud: los hombres hasta 4 veces y las mujeres 3; con sexo "x" rige el más bajo)
const INTERVALO_MESES = 2;
const MAXIMO_POR_ANIO = { masculino: 4, femenino: 3, x: 3 };
const RADIO_KM = 20; // radio por defecto de una convocatoria (convocatorias.routes.js)
const TOPE_ALERTAS_MES = 4; // tope por defecto (donante.tope_alertas_mes)
const PLAZO_TRANSFERENCIA_HORAS = 24;
const COMPONENTES = ['globulos_rojos', 'plaquetas'];
const DIA_MS = 24 * 60 * 60 * 1000;
const MOTIVOS_RECHAZO = [
  'La necesitamos para una cirugía programada',
  'Quedamos justos de ese grupo esta semana',
  'Esas unidades ya están comprometidas',
];
const MOTIVOS_NO_APTO = [
  'Hemoglobina baja en el control previo',
  'Presión arterial fuera de rango en el control previo',
];

function simular({ azar, hoy, ahora, instituciones, donantes, minimos }) {
  const inicio = M.sumarDias(hoy, -M.DIAS_HISTORIA);
  const corte = M.momento(hoy, 0, 0);
  const uuid = () => crypto.randomUUID();
  const filas = {
    franjas: [], necesidades: [], convocatorias: [], alertas: [], turnos: [], donaciones: [],
    unidades: [], movimientos: [], transferencias: [], items: [],
  };
  const registros = []; // donaciones realizadas: preparar.js llama a registrarDonacion (2 meses, tope, grupo verificado)
  const noAptos = []; // los que el hospital marcó no aptos en el control (marcarNoApto)

  const porId = new Map(instituciones.map((i) => [i.idInstitucion, i]));
  const usuarioDe = (inst) => azar.elegir(inst.usuarios).idUsuario;
  const regional = instituciones.find((i) => i.clave === 'regional');

  // ─── Agenda de eventos: cada día se procesan en orden de hora ───────────────────────────────────────
  const agenda = new Map();
  let orden = 0;
  function programar(t, tipo, datos = {}) {
    if (t >= corte) return false; // desde hoy no pasa: queda pendiente para la demo
    const fecha = M.fechaDe(t);
    if (!agenda.has(fecha)) agenda.set(fecha, []);
    agenda.get(fecha).push({ t, orden: orden++, tipo, datos });
    return true;
  }

  // ─── Agenda de turnos de cada institución (de lunes a sábado; el Regional también atiende los domingos) ──
  const franjasDe = new Map();
  for (const inst of instituciones) {
    for (let fecha = inicio; fecha <= M.sumarDias(hoy, 14); fecha = M.sumarDias(fecha, 1)) {
      const horarios = M.esDomingo(fecha) ? (inst.domingo ? [inst.domingo] : []) : inst.franjas;
      const delDia = horarios.map((f) => {
        const franja = {
          idFranjaHoraria: uuid(), idInstitucion: inst.idInstitucion, fecha,
          horaInicio: f.desde, horaFin: f.hasta, cupoTotal: f.cupo, cupoOcupado: 0, cerrada: false,
        };
        filas.franjas.push(franja);
        return franja;
      });
      franjasDe.set(`${inst.idInstitucion}|${fecha}`, delDia);
    }
  }
  function lugaresLibres(idInstitucion, desde, hasta) {
    let lugares = 0;
    for (let fecha = desde; fecha <= hasta; fecha = M.sumarDias(fecha, 1)) {
      for (const f of franjasDe.get(`${idInstitucion}|${fecha}`) ?? []) lugares += Math.max(0, f.cupoTotal - f.cupoOcupado);
    }
    return lugares;
  }
  // Primer día con lugar entre desde y hasta. preferida: 'manana' (la primera franja) o 'tarde' (la última)
  function buscarFranja(idInstitucion, desde, hasta, preferida) {
    for (let fecha = desde; fecha <= hasta; fecha = M.sumarDias(fecha, 1)) {
      const conLugar = (franjasDe.get(`${idInstitucion}|${fecha}`) ?? []).filter((f) => f.cupoOcupado < f.cupoTotal);
      if (conLugar.length === 0) continue;
      if (preferida === 'manana') return conLugar[0];
      if (preferida === 'tarde') return conLugar[conLugar.length - 1];
      return azar.elegir(conLugar);
    }
    return null;
  }

  // ─── Unidades y stock ────────────────────────────────────────────────────────────────────────────────
  const stocks = new Map(); // `${idInstitucion}|${componente}|${grupo}|${factor}` → unidades disponibles
  const claveStock = (idInstitucion, componente, grupoSanguineo, factorRh) =>
    `${idInstitucion}|${componente}|${grupoSanguineo}|${factorRh}`;
  function stock(idInstitucion, componente, grupoSanguineo, factorRh) {
    const clave = claveStock(idInstitucion, componente, grupoSanguineo, factorRh);
    if (!stocks.has(clave)) stocks.set(clave, []);
    return stocks.get(clave);
  }
  const codigos = new Set();
  function codigoNuevo() {
    let codigo;
    do codigo = generarCodigo(); while (codigos.has(codigo));
    codigos.add(codigo);
    return codigo;
  }
  function mover(unidad, tipo, estadoAnterior, estadoNuevo, t, { origen = null, destino = null, idUsuario = null } = {}) {
    filas.movimientos.push({
      idMovimientoUnidad: uuid(), idUnidadSangre: unidad.idUnidadSangre, tipo, estadoAnterior, estadoNuevo,
      idInstitucionOrigen: origen, idInstitucionDestino: destino, idUsuario, ocurridoEn: t,
    });
  }
  function ingresar({ inst, componente, grupoSanguineo, factorRh, extraccion, t, idDonacion = null }) {
    const unidad = {
      idUnidadSangre: uuid(), codigo: codigoNuevo(), idInstitucion: inst.idInstitucion, idDonacion,
      grupoSanguineo, factorRh, componente, fechaExtraccion: extraccion,
      fechaVencimiento: M.sumarDias(extraccion, DIAS_DE_VIDA[componente]), estado: 'disponible', enTransferencia: false,
    };
    filas.unidades.push(unidad);
    stock(inst.idInstitucion, componente, grupoSanguineo, factorRh).push(unidad);
    mover(unidad, 'ingreso', null, 'disponible', t, { destino: inst.idInstitucion, idUsuario: usuarioDe(inst) });
    return unidad;
  }
  function quitarDelStock(unidad) {
    const lista = stock(unidad.idInstitucion, unidad.componente, unidad.grupoSanguineo, unidad.factorRh);
    const i = lista.indexOf(unidad);
    if (i >= 0) lista.splice(i, 1);
  }
  // La que vence antes, entre las que todavía sirven (la que vence hoy se puede usar) y no están pedidas
  function tomar(idInstitucion, componente, grupoSanguineo, factorRh, fecha) {
    const lista = stock(idInstitucion, componente, grupoSanguineo, factorRh);
    let mejor = -1;
    for (let i = 0; i < lista.length; i++) {
      const u = lista[i];
      if (u.enTransferencia || u.fechaVencimiento < fecha) continue;
      if (mejor < 0 || u.fechaVencimiento < lista[mejor].fechaVencimiento) mejor = i;
    }
    return mejor < 0 ? null : lista.splice(mejor, 1)[0];
  }
  const vigentes = (idInstitucion, componente, g, fecha) =>
    stock(idInstitucion, componente, g.grupoSanguineo, g.factorRh).filter((u) => u.fechaVencimiento >= fecha);

  // ─── Necesidades ─────────────────────────────────────────────────────────────────────────────────────
  const necesidades = [];
  const abiertas = new Map(); // una abierta por institución, componente y grupo (la última publicada)
  function crearNecesidad({ inst, componente, g, solicitadas, urgencia, fechaLimite, t, deGuion = false }) {
    const row = {
      idNecesidad: uuid(), idInstitucion: inst.idInstitucion, grupoSanguineo: g.grupoSanguineo, factorRh: g.factorRh,
      componente, unidadesSolicitadas: solicitadas, unidadesCubiertas: 0, urgencia, fechaLimite,
      estado: 'abierta', creadaEn: t, cerradaEn: null, cubiertaCon: null,
    };
    filas.necesidades.push(row);
    const nec = {
      row, inst, convocatorias: [], alertas: [], convocados: new Set(), reservados: new Set(),
      enCamino: 0, donaciones: 0, transferencias: 0, rondas: 0, deGuion,
    };
    necesidades.push(nec);
    abiertas.set(claveStock(inst.idInstitucion, componente, g.grupoSanguineo, g.factorRh), nec);
    return nec;
  }
  const ultimaCerrada = new Map(); // cuándo se cerró la última necesidad de cada grupo (para no publicar seguido)
  function cerrar(nec, estado, t) {
    nec.row.estado = estado;
    nec.row.cerradaEn = t;
    const clave = claveStock(nec.inst.idInstitucion, nec.row.componente, nec.row.grupoSanguineo, nec.row.factorRh);
    if (abiertas.get(clave) === nec) abiertas.delete(clave);
    ultimaCerrada.set(clave, M.fechaDe(t));
    if (estado === 'vencida') return; // cerrarVencidas solo cambia la necesidad

    // Cubierta (cierreNecesidad.js) o cerrada a mano: se cierran sus convocatorias
    for (const conv of nec.convocatorias) {
      if (conv.estado !== 'enviada') continue;
      conv.estado = 'cerrada';
      if (estado === 'cubierta' && nec.reservados.size > 0) conv.decisionTurnos = 'mantener';
    }
    if (estado !== 'cubierta') return;
    const conDonantes = nec.donaciones > 0;
    const conTransferencia = nec.transferencias > 0;
    nec.row.cubiertaCon = conDonantes && conTransferencia ? 'ambas' : conTransferencia ? 'transferencia' : conDonantes ? 'donantes' : null;
    // enviarAgradecimientos: a los que todavía no habían ido se les avisa que ya no hace falta
    const conTurno = new Set(filas.turnos.filter((tu) => nec.alertas.includes(tu.alerta)).map((tu) => tu.alerta));
    for (const alerta of nec.alertas) {
      if (alerta.estado === 'pendiente' || alerta.estado === 'enviada') alerta.estado = 'cancelada';
      else if (alerta.estado === 'aceptada' && !conTurno.has(alerta)) alerta.estado = 'cancelada';
    }
  }
  function sumarCobertura(nec, unidades, t) {
    if (nec.row.estado !== 'abierta') return; // ya cerrada: la unidad igual entra al stock
    nec.row.unidadesCubiertas = Math.min(nec.row.unidadesSolicitadas, nec.row.unidadesCubiertas + unidades);
    if (nec.row.unidadesCubiertas >= nec.row.unidadesSolicitadas) cerrar(nec, 'cubierta', t);
  }
  // Regional: en sus últimos días no publica sola (los casos de hoy los arma el guion), así el cuadro queda prolijo
  const ultimoDiaAutomatico = M.sumarDias(hoy, -16);

  // ─── Donantes ────────────────────────────────────────────────────────────────────────────────────────
  for (const d of donantes) {
    d.alertasMes = new Map();
    d.ultimaDonacion = null;
    d.fechasDonacion = [];
    d.noAptoHasta = null;
    d.turnoPendiente = null;
  }
  function habilitado(d, fecha) {
    if (!d.cuestionario || d.registro > fecha) return false;
    // Diferimiento por el cuestionario (tatuaje, cirugía...): hasta null es sin fecha de fin
    if (d.excluido && fecha >= d.excluido.desde && (d.excluido.hasta === null || fecha < d.excluido.hasta)) return false;
    if (d.ultimaDonacion && fecha < M.sumarMeses(d.ultimaDonacion, INTERVALO_MESES)) return false;
    // Tope del año: las donaciones de los 12 meses anteriores
    const haceUnAnio = M.sumarMeses(fecha, -12);
    if (d.fechasDonacion.filter((f) => f > haceUnAnio).length >= MAXIMO_POR_ANIO[d.sexo]) return false;
    if (d.noAptoHasta && fecha < d.noAptoHasta) return false;
    return true;
  }
  const pausado = (d, fecha) => d.pausa && fecha >= d.pausa.desde && fecha <= d.pausa.hasta;

  // buscarCandidatos (convocatoria.js), sobre el estado simulado
  function candidatos(nec, t, excluir) {
    const fecha = M.fechaDe(t);
    const mes = M.mesDe(t);
    const compatibles = gruposCompatibles(nec.row);
    const lista = [];
    for (const d of donantes) {
      if (d.guion || excluir.has(d.idDonante) || nec.convocados.has(d.idDonante) || d.turnoPendiente) continue;
      if (!d.grupoSanguineo || !compatibles.some((c) => c.grupoSanguineo === d.grupoSanguineo && c.factorRh === d.factorRh)) continue;
      if (!habilitado(d, fecha) || pausado(d, fecha)) continue;
      if ((d.alertasMes.get(mes) ?? 0) >= TOPE_ALERTAS_MES) continue;
      const canal = elegirCanal(d, nec.row.urgencia);
      if (!canal) continue;
      const km = distanciaKm(nec.inst.latitud, nec.inst.longitud, d.latitud, d.longitud);
      if (km > RADIO_KM) continue;
      lista.push({ d, km, canal, exacto: esGrupoExacto(d, nec.row) });
    }
    lista.sort((a, b) => (b.exacto - a.exacto) || (a.km - b.km));
    return lista;
  }

  // Una ronda de convocatoria. forzados: donantes del guion con lo que van a hacer; forzarPrimeros: a los primeros
  // candidatos comunes se les fija la respuesta (para tener turnos hoy); maximo: cuántos convoca como mucho
  function convocar(nec, t, { forzados = [], forzarPrimeros = null, maximo = null } = {}) {
    if (nec.row.estado !== 'abierta') return null;
    const fecha = M.fechaDe(t);
    const faltan = Math.max(0, nec.row.unidadesSolicitadas - nec.row.unidadesCubiertas - nec.enCamino);
    const cupo = Math.min(lugaresLibres(nec.inst.idInstitucion, fecha, nec.row.fechaLimite), faltan);
    const objetivo = maximo ?? Math.max(0, faltan - nec.reservados.size);
    const cantidad = Math.min(cupo, objetivo);

    const elegidos = forzados.map(({ d, accion }) => {
      // El guion respeta las mismas reglas: si no, se corta acá (mejor que una demo incoherente)
      const sirve = gruposCompatibles(nec.row).some((c) => c.grupoSanguineo === d.grupoSanguineo && c.factorRh === d.factorRh);
      if (!sirve || !habilitado(d, fecha) || pausado(d, fecha) || d.turnoPendiente) {
        throw new Error(`Guion incoherente: ${d.email} no se puede convocar el ${fecha}`);
      }
      const km = distanciaKm(nec.inst.latitud, nec.inst.longitud, d.latitud, d.longitud);
      return { d, accion, km, canal: elegirCanal(d, nec.row.urgencia) ?? 'email', exacto: esGrupoExacto(d, nec.row) };
    });
    const comunes = candidatos(nec, t, new Set(forzados.map((f) => f.d.idDonante)))
      .slice(0, Math.max(0, cantidad - elegidos.length));
    if (forzarPrimeros) comunes.slice(0, forzarPrimeros.cantidad).forEach((c) => { c.accion = forzarPrimeros.accion; });
    elegidos.push(...comunes);
    if (elegidos.length === 0) return null;

    nec.rondas++;
    const conv = {
      idConvocatoria: uuid(), idNecesidad: nec.row.idNecesidad, radioKm: RADIO_KM, cupoDisponible: cupo,
      estado: 'enviada', idUsuarioConfirmador: usuarioDe(nec.inst), creadaEn: t, mantenerAbierta: false, decisionTurnos: null,
    };
    filas.convocatorias.push(conv);
    nec.convocatorias.push(conv);

    for (const e of elegidos) {
      const enviadaEn = M.sumarMinutos(t, azar.entero(1, 8));
      const alerta = {
        idAlerta: uuid(), idConvocatoria: conv.idConvocatoria, idDonante: e.d.idDonante, canal: e.canal,
        estado: 'enviada', motivo: armarMotivo(e.d, nec.row, e.km), distanciaKm: e.km, enviadaEn, respondidaEn: null,
      };
      filas.alertas.push(alerta);
      nec.alertas.push(alerta);
      nec.convocados.add(e.d.idDonante);
      const mes = M.mesDe(enviadaEn);
      e.d.alertasMes.set(mes, (e.d.alertasMes.get(mes) ?? 0) + 1);

      const contexto = { alerta, nec, d: e.d };
      if (e.accion) {
        if (e.accion.respuesta === 'aceptada') {
          programar(e.accion.respondeEn, 'respuesta', { ...contexto, acepta: true, turno: e.accion.turno, resultado: e.accion.resultado });
        }
        continue; // 'ninguna': la alerta queda sin contestar
      }
      // Cada donante responde según su compromiso (SUPUESTO): acepta, rechaza o no contesta
      const r = azar.numero();
      if (r < e.d.compromiso) programar(M.sumarMinutos(enviadaEn, azar.entre(20, 26 * 60)), 'respuesta', { ...contexto, acepta: true });
      else if (r < e.d.compromiso + 0.22) programar(M.sumarMinutos(enviadaEn, azar.entre(30, 30 * 60)), 'respuesta', { ...contexto, acepta: false });
    }
    return conv;
  }

  // ─── Respuestas, turnos y donaciones ─────────────────────────────────────────────────────────────────
  function responder({ t, alerta, nec, d, acepta, turno: pedido, resultado }) {
    if (pedido && (alerta.estado !== 'enviada' || nec.row.estado !== 'abierta')) {
      throw new Error(`Guion incoherente: la necesidad de ${d.email} se cerró antes de que contestara`);
    }
    if (alerta.estado !== 'enviada') return; // se canceló porque la necesidad ya se cubrió
    if (nec.row.estado !== 'abierta') return; // la API no deja aceptar una necesidad cerrada o vencida
    // Para reservar hay que estar habilitado ese día (si donó por otra convocatoria en el medio, ya no puede)
    if (acepta && !habilitado(d, M.fechaDe(t))) return;
    alerta.respondidaEn = t;
    if (!acepta) {
      alerta.estado = 'rechazada';
      return;
    }
    alerta.estado = 'aceptada';
    if (d.turnoPendiente) return;
    const fecha = M.fechaDe(t);
    const franja = pedido
      ? buscarFranja(nec.inst.idInstitucion, pedido.dia, pedido.dia, pedido.franja)
      : buscarFranja(nec.inst.idInstitucion, M.sumarDias(fecha, 1), minFecha(M.sumarDias(fecha, 4), nec.row.fechaLimite));
    if (!franja) {
      if (pedido) throw new Error(`Guion incoherente: no hay lugar para ${d.email} el ${pedido.dia}`);
      return; // aceptó pero no encontró horario: queda sin turno
    }
    franja.cupoOcupado++;
    const turno = {
      idTurno: uuid(), idFranjaHoraria: franja.idFranjaHoraria, idDonante: d.idDonante, idAlerta: alerta.idAlerta,
      estado: 'reservado', codigoQr: crypto.randomBytes(16).toString('hex'), recordatorioEnviadoEn: null, alerta,
    };
    filas.turnos.push(turno);
    d.turnoPendiente = turno;
    nec.reservados.add(turno);
    // El recordatorio del día anterior (recordatorios.js) ya salió si ese día ya pasó
    const recordatorio = M.momento(M.sumarDias(franja.fecha, -1), 10, azar.entero(0, 59));
    if (recordatorio > t && recordatorio < corte) turno.recordatorioEnviadoEn = recordatorio;

    const inicioFranja = M.momento(franja.fecha, Number(franja.horaInicio.slice(0, 2)), 0);
    const duracion = M.minutosDe(franja.horaFin) - M.minutosDe(franja.horaInicio);
    const contexto = { turno, franja, nec, d, resultado };
    if (!resultado && !pedido && azar.si(0.05)) {
      const antes = Math.max(30, (inicioFranja - t) / 60000 - 120);
      programar(M.sumarMinutos(t, azar.entre(15, antes)), 'cancelarTurno', contexto);
    } else {
      programar(M.sumarMinutos(inicioFranja, azar.entero(10, duracion - 10)), 'registro', contexto);
    }
  }

  function cancelarTurno({ turno, franja, nec, d }) {
    if (turno.estado !== 'reservado') return;
    turno.estado = 'cancelado';
    franja.cupoOcupado--;
    d.turnoPendiente = null;
    nec.reservados.delete(turno);
  }

  // POST /api/donaciones (DV-11)
  function registrar({ t, turno, franja, nec, d, resultado }) {
    if (turno.estado !== 'reservado') return;
    d.turnoPendiente = null;
    nec.reservados.delete(turno);
    // SUPUESTO: 10 % no viene y 7 % no pasa el control médico previo
    const que = resultado ?? (azar.si(0.1) ? 'ausente' : azar.si(0.07) ? 'rechazada' : 'realizada');
    if (que === 'ausente') {
      turno.estado = 'ausente';
      return;
    }
    turno.estado = 'asistio';
    const fecha = franja.fecha;
    const donacion = {
      idDonacion: uuid(), idTurno: turno.idTurno, idDonante: d.idDonante, idInstitucion: nec.inst.idInstitucion,
      fecha, resultado: que, grupoConfirmado: d.grupoSanguineo, factorRhConfirmado: d.factorRh,
    };
    filas.donaciones.push(donacion);
    if (que === 'rechazada') {
      if (azar.si(0.5)) {
        const hasta = M.sumarDias(fecha, 90);
        d.noAptoHasta = hasta;
        noAptos.push({ idDonante: d.idDonante, motivo: azar.elegir(MOTIVOS_NO_APTO), desde: fecha, hasta });
      }
      return;
    }
    ingresar({
      inst: nec.inst, componente: nec.row.componente, grupoSanguineo: d.grupoSanguineo, factorRh: d.factorRh,
      extraccion: fecha, t, idDonacion: donacion.idDonacion,
    });
    d.ultimaDonacion = fecha;
    d.fechasDonacion.push(fecha);
    registros.push({ idDonante: d.idDonante, fecha, grupoSanguineo: d.grupoSanguineo, factorRh: d.factorRh });
    if (nec.row.estado === 'abierta') {
      nec.donaciones++;
      sumarCobertura(nec, 1, t);
    }
  }

  // ─── Transferencias (cobertura en la red) ────────────────────────────────────────────────────────────
  function prestables(nec, fecha) {
    const ofertas = [];
    const compatibles = gruposCompatibles(nec.row);
    for (const prov of instituciones) {
      if (prov === nec.inst) continue;
      for (const c of compatibles) {
        const minimo = minimos.get(claveStock(prov.idInstitucion, nec.row.componente, c.grupoSanguineo, c.factorRh)) ?? 0;
        const delStock = stock(prov.idInstitucion, nec.row.componente, c.grupoSanguineo, c.factorRh)
          .filter((u) => !u.enTransferencia && u.fechaVencimiento >= M.sumarDias(fecha, 2))
          .sort((a, b) => (a.fechaVencimiento < b.fechaVencimiento ? -1 : 1));
        // Solo lo que deja a la institución por encima de su mínimo, primero lo que vence antes
        ofertas.push(...delStock.slice(0, Math.max(0, delStock.length - minimo)).map((u) => ({ u, prov })));
      }
    }
    return ofertas;
  }
  function buscarCobertura({ t, nec }) {
    if (nec.row.estado !== 'abierta') return;
    const fecha = M.fechaDe(t);
    const faltan = nec.row.unidadesSolicitadas - nec.row.unidadesCubiertas - nec.enCamino;
    // SUPUESTO: 6 de cada 10 veces que hay unidades en la red, el hospital acepta la propuesta y las pide
    if (faltan > 0 && azar.si(0.6)) {
      const ofertas = prestables(nec, fecha);
      if (ofertas.length > 0) {
        // Se le pide a la institución que más puede prestar (el banco de sangre, casi siempre)
        const porProveedora = new Map();
        for (const o of ofertas) porProveedora.set(o.prov, [...(porProveedora.get(o.prov) ?? []), o.u]);
        const [prov, unidades] = [...porProveedora].sort((a, b) => b[1].length - a[1].length)[0];
        pedirTransferencia(nec, prov, unidades.slice(0, faltan), t);
      }
    }
    programar(M.sumarMinutos(t, azar.entero(40, 100)), 'convocar', { nec, seguir: true });
  }
  function pedirTransferencia(nec, prov, unidades, t) {
    const tr = {
      idTransferencia: uuid(), idInstitucionSolicitante: nec.inst.idInstitucion, idInstitucionProveedora: prov.idInstitucion,
      idNecesidad: nec.row.idNecesidad, estado: 'pendiente', motivoRechazo: null,
      plazoRespuesta: M.sumarMinutos(t, PLAZO_TRANSFERENCIA_HORAS * 60), creadaEn: t, recibidaEn: null,
    };
    filas.transferencias.push(tr);
    const items = unidades.map((u) => {
      u.enTransferencia = true;
      const item = { idTransferenciaItem: uuid(), idTransferencia: tr.idTransferencia, idUnidadSangre: u.idUnidadSangre, activo: true };
      filas.items.push(item);
      return item;
    });
    nec.enCamino += unidades.length;
    const contexto = { tr, items, unidades, nec, prov };
    // SUPUESTO: 82 % se acepta, 10 % se rechaza y el resto vence sin respuesta
    const r = azar.numero();
    if (r < 0.82) programar(M.sumarMinutos(t, azar.entre(30, 300)), 'aceptarTransferencia', contexto);
    else if (r < 0.92) programar(M.sumarMinutos(t, azar.entre(60, 360)), 'rechazarTransferencia', contexto);
    else programar(tr.plazoRespuesta, 'expirarTransferencia', contexto);
  }
  function terminarTransferencia({ t, tr, items, unidades, nec }, estado, motivo = null) {
    if (tr.estado !== 'pendiente') return;
    tr.estado = estado;
    tr.motivoRechazo = motivo;
    for (const item of items) item.activo = false;
    for (const u of unidades) u.enTransferencia = false;
    nec.enCamino -= unidades.length;
    if (t) programar(M.sumarMinutos(t, azar.entero(20, 60)), 'convocar', { nec }); // se convoca por lo que falta
  }
  function aceptarTransferencia(contexto) {
    const { t, tr, unidades, prov, nec } = contexto;
    if (tr.estado !== 'pendiente') return;
    const fecha = M.fechaDe(t);
    const siguen = unidades.every((u) => u.estado === 'disponible' && u.idInstitucion === prov.idInstitucion && u.fechaVencimiento >= fecha);
    if (!siguen) {
      terminarTransferencia(contexto, 'rechazada', 'Alguna de las unidades ya no está disponible');
      return;
    }
    tr.estado = 'aceptada';
    for (const u of unidades) {
      quitarDelStock(u);
      u.estado = 'reservada';
      mover(u, 'reserva', 'disponible', 'reservada', t, { origen: prov.idInstitucion, destino: nec.inst.idInstitucion, idUsuario: usuarioDe(prov) });
    }
    programar(M.momento(M.sumarDias(fecha, 1), azar.entero(11, 15), azar.entero(0, 59)), 'recibirTransferencia', contexto);
  }
  function recibirTransferencia({ t, tr, items, unidades, nec, prov }) {
    if (tr.estado !== 'aceptada') return;
    tr.estado = 'recibida';
    tr.recibidaEn = t;
    const fecha = M.fechaDe(t);
    for (const u of unidades) {
      u.idInstitucion = nec.inst.idInstitucion;
      u.estado = 'disponible';
      u.enTransferencia = false;
      mover(u, 'transferencia', 'reservada', 'disponible', t, { origen: prov.idInstitucion, destino: nec.inst.idInstitucion, idUsuario: usuarioDe(nec.inst) });
      if (u.fechaVencimiento < fecha) vencerUnidad(u, M.sumarMinutos(t, 1)); // llegó vencida: se marca en su nuevo destino
      else stock(u.idInstitucion, u.componente, u.grupoSanguineo, u.factorRh).push(u);
    }
    for (const item of items) item.activo = false;
    nec.enCamino -= unidades.length;
    if (nec.row.estado === 'abierta') {
      nec.transferencias++;
      sumarCobertura(nec, unidades.length, t);
    }
  }

  // ─── Lo de todos los días ────────────────────────────────────────────────────────────────────────────
  function vencerUnidad(u, t) {
    u.estado = 'vencida';
    mover(u, 'vencimiento', 'disponible', 'vencida', t, { origen: u.idInstitucion });
    // El hospital confirma el descarte unos días después; las de los últimos días quedan pendientes
    programar(M.momento(M.sumarDias(M.fechaDe(t), azar.entero(1, 5)), azar.entero(9, 13), azar.entero(0, 59)), 'descarte', { u });
  }
  // marcarVencidas y cerrarVencidas, a la madrugada
  function vencer(fecha) {
    const t = M.momento(fecha, 0, azar.entero(30, 50));
    for (const lista of stocks.values()) {
      for (let i = lista.length - 1; i >= 0; i--) {
        if (lista[i].fechaVencimiento >= fecha) continue;
        const [u] = lista.splice(i, 1);
        vencerUnidad(u, t);
      }
    }
    for (const nec of necesidades) {
      if (nec.row.estado === 'abierta' && nec.row.fechaLimite < fecha) cerrar(nec, 'vencida', M.sumarMinutos(t, 5));
    }
  }
  function descartar({ t, u }) {
    if (u.estado !== 'vencida') return;
    u.estado = 'descartada';
    mover(u, 'descarte', 'vencida', 'descartada', t, { origen: u.idInstitucion, idUsuario: usuarioDe(porId.get(u.idInstitucion)) });
  }

  // Uso: primero el grupo exacto y, si no hay, uno compatible (en glóbulos rojos, O le sirve a todos)
  let faltoHoy = new Map();
  let faltoAyer = new Map();
  function usar({ t, inst, componente, g }) {
    const fecha = M.fechaDe(t);
    for (const c of gruposCompatibles({ ...g, componente })) {
      const u = tomar(inst.idInstitucion, componente, c.grupoSanguineo, c.factorRh, fecha);
      if (!u) continue;
      u.estado = 'usada';
      mover(u, 'uso', 'disponible', 'usada', t, { origen: inst.idInstitucion, idUsuario: usuarioDe(inst) });
      return;
    }
    const clave = claveStock(inst.idInstitucion, componente, g.grupoSanguineo, g.factorRh);
    faltoHoy.set(clave, (faltoHoy.get(clave) ?? 0) + 1);
  }

  // Ajuste de la reposición del Regional en sus últimos días (ver ultimoDiaAutomatico): O− se agota de a poco
  function factorFinal(inst, componente, g, fecha) {
    if (inst !== regional || fecha < ultimoDiaAutomatico || componente !== 'globulos_rojos') return 1;
    return g.grupoSanguineo === 'O' && g.factorRh === 'negativo' ? 0.3 : 1.2;
  }
  function programarDia(inst, fecha) {
    for (const componente of COMPONENTES) {
      for (const g of M.GRUPOS) {
        const diario = inst.consumo[componente] * M.proporcion(g);
        // Consumo del día, repartido entre las 8 y las 23
        for (let i = azar.poisson(diario); i > 0; i--) {
          programar(M.momento(fecha, azar.entero(8, 22), azar.entero(0, 59)), 'uso', { inst, componente, g });
        }
        if (inst.colecta) {
          // Banco de sangre: colectas propias, hasta tener unos días de reserva para prestar
          const maximo = Math.ceil(inst.colecta[componente] * M.proporcion(g) * (componente === 'plaquetas' ? 4 : 18));
          if (stock(inst.idInstitucion, componente, g.grupoSanguineo, g.factorRh).length >= maximo) continue;
          for (let i = azar.poisson(inst.colecta[componente] * M.proporcion(g) * M.factorEstacion(fecha)); i > 0; i--) {
            programar(M.sumarMinutos(M.momento(fecha, 10), azar.entero(0, 420)), 'ingreso', { inst, componente, g, extraccion: fecha });
          }
        } else {
          // Hospital: lo que llega por fuera de DonaVida (colectas, reposición de familiares, el centro regional)
          const promedio = diario * inst.reposicion * M.factorEstacion(fecha) * factorFinal(inst, componente, g, fecha);
          for (let i = azar.poisson(promedio); i > 0; i--) {
            const extraccion = componente === 'plaquetas'
              ? M.sumarDias(fecha, -azar.entero(0, 1))
              : M.sumarDias(fecha, -azar.entero(0, 12));
            programar(M.sumarMinutos(M.momento(fecha, 9), azar.entero(0, 90)), 'ingreso', { inst, componente, g, extraccion });
          }
        }
      }
    }
    if (inst.tipo === 'hospital') programar(M.momento(fecha, 7, 30), 'revisar', { inst });
  }

  // A la mañana el hospital mira su stock: si quedó por debajo del mínimo o ayer faltó, publica una necesidad
  function revisar({ t, inst }) {
    const fecha = M.fechaDe(t);
    if (inst === regional && fecha > ultimoDiaAutomatico) return;
    for (const componente of COMPONENTES) {
      for (const g of M.GRUPOS) {
        const clave = claveStock(inst.idInstitucion, componente, g.grupoSanguineo, g.factorRh);
        if (abiertas.has(clave)) continue;
        const minimo = minimos.get(clave) ?? 0;
        const hay = vigentes(inst.idInstitucion, componente, g, fecha).length;
        const falto = faltoAyer.get(clave) ?? 0;
        // Plaquetas (duran 5 días): solo cuando faltaron, y casi siempre se resuelve con el centro regional
        // (SUPUESTO: 3 de cada 10 veces se publica). Glóbulos rojos: también si bajó del mínimo
        if (componente === 'plaquetas' && (falto === 0 || !azar.si(0.3))) continue;
        if (falto === 0 && hay >= minimo) continue;
        // Si hace poco se cerró una del mismo grupo, espera unos días antes de volver a publicar (salvo que falte)
        const ultima = ultimaCerrada.get(clave);
        if (falto === 0 && ultima && M.diasEntre(ultima, fecha) < 4) continue;
        const diario = inst.consumo[componente] * M.proporcion(g);
        const [minPedido, maxPedido] = componente === 'plaquetas' ? [1, 4] : [2, 10];
        const solicitadas = Math.min(maxPedido, Math.max(minPedido, Math.round(minimo - hay + diario * azar.entre(3, 6))));
        const urgente = falto > 0 || hay === 0;
        let fechaLimite = M.sumarDias(fecha, urgente ? azar.entero(3, 5) : azar.entero(6, 12));
        if (inst === regional) fechaLimite = minFecha(fechaLimite, M.sumarDias(hoy, -4));
        if (fechaLimite <= fecha) continue;
        programar(M.momento(fecha, azar.entero(7, 10), azar.entero(0, 59)), 'necesidad', {
          inst, componente, g, solicitadas, urgencia: urgente ? 'urgente' : 'normal', fechaLimite,
        });
      }
    }
  }
  function publicar({ t, inst, componente, g, solicitadas, urgencia, fechaLimite }) {
    if (abiertas.has(claveStock(inst.idInstitucion, componente, g.grupoSanguineo, g.factorRh))) return;
    const nec = crearNecesidad({ inst, componente, g, solicitadas, urgencia, fechaLimite, t });
    // SUPUESTO: 4 % se cierra a mano (el hospital consiguió las unidades por otro lado)
    if (azar.si(0.04)) programar(M.momento(M.sumarDias(M.fechaDe(t), azar.entero(1, 3)), 12, azar.entero(0, 59)), 'cerrarAMano', { nec });
    programar(M.sumarMinutos(t, azar.entero(15, 40)), 'cobertura', { nec });
  }

  // ─── Guion: los casos de la demo, con la misma mecánica que el resto ─────────────────────────────────
  const donantePorGuion = new Map(donantes.filter((d) => d.guion).map((d) => [d.guion, d]));
  const casos = { necesidadHoy: null };
  // Las donaciones de la historia de cada donante del guion: dos días antes el hospital convoca y el donante acepta
  for (const d of donantePorGuion.values()) {
    for (const dias of d.donacionesGuion) {
      let dia = M.sumarDias(hoy, dias);
      if (M.esDomingo(dia)) dia = M.sumarDias(dia, -1);
      programar(M.momento(M.sumarDias(dia, -2), 9, 0), 'guionDonacion', { d, inst: regional, dia });
    }
  }
  programar(M.momento(M.sumarDias(hoy, -3), 8, 15), 'guionNecesidadHoy', {});
  programar(M.momento(M.sumarDias(hoy, -1), 18, 30), 'guionSegundaRonda', {});

  function guionDonacion({ t, d, inst, dia }) {
    const g = { grupoSanguineo: d.grupoSanguineo, factorRh: d.factorRh };
    // Usa la necesidad abierta de su grupo si todavía le falta bastante; si no, el hospital publica una
    let nec = abiertas.get(claveStock(inst.idInstitucion, 'globulos_rojos', g.grupoSanguineo, g.factorRh));
    const faltan = nec ? nec.row.unidadesSolicitadas - nec.row.unidadesCubiertas - nec.enCamino - nec.reservados.size : 0;
    if (!nec || nec.row.fechaLimite < dia || faltan < 3) {
      nec = crearNecesidad({
        inst, componente: 'globulos_rojos', g, solicitadas: azar.entero(4, 6), urgencia: 'normal',
        fechaLimite: M.sumarDias(dia, 5), t: M.sumarMinutos(t, -30),
      });
    }
    // Contesta enseguida (así nadie cierra la necesidad antes) y reserva para el día del guion
    convocar(nec, t, {
      forzados: [{
        d,
        accion: {
          respuesta: 'aceptada', respondeEn: M.sumarMinutos(t, azar.entero(15, 25)),
          turno: { dia, franja: 'manana' }, resultado: 'realizada',
        },
      }],
    });
    programar(M.momento(M.sumarDias(M.fechaDe(t), 2), 9, 30), 'convocar', { nec, seguir: true });
  }
  // Hace 3 días el Regional publicó 8 unidades de O+ (cirugía programada). Lucía y otros dos tienen turno hoy
  function guionNecesidadHoy({ t }) {
    const nec = crearNecesidad({
      inst: regional, componente: 'globulos_rojos', g: { grupoSanguineo: 'O', factorRh: 'positivo' },
      solicitadas: 8, urgencia: 'normal', fechaLimite: M.sumarDias(hoy, 6), t, deGuion: true,
    });
    casos.necesidadHoy = nec.row;
    const tresDias = M.sumarDias(hoy, -3);
    convocar(nec, M.sumarMinutos(t, 75), {
      forzados: [{
        d: donantePorGuion.get('lucia'),
        accion: { respuesta: 'aceptada', respondeEn: M.momento(tresDias, 20, 10), turno: { dia: hoy, franja: 'manana' } },
      }],
      forzarPrimeros: {
        cantidad: 2,
        accion: { respuesta: 'aceptada', respondeEn: M.momento(tresDias, 13, 40), turno: { dia: hoy, franja: 'tarde' } },
      },
      maximo: 6,
    });
  }
  // Ayer a la tarde el Regional volvió a convocar: a Martín le llegó la alerta y todavía no contestó
  function guionSegundaRonda({ t }) {
    const nec = necesidades.find((n) => n.row === casos.necesidadHoy);
    convocar(nec, t, { forzados: [{ d: donantePorGuion.get('martin'), accion: { respuesta: 'ninguna' } }], maximo: 4 });
  }

  // ─── Los días, uno por uno ───────────────────────────────────────────────────────────────────────────
  function manejar({ t, tipo, datos }) {
    const e = { t, ...datos };
    switch (tipo) {
      case 'vencer': return vencer(M.fechaDe(t));
      case 'uso': return usar(e);
      case 'ingreso': return ingresar({ ...e, componente: e.componente, grupoSanguineo: e.g.grupoSanguineo, factorRh: e.g.factorRh });
      case 'descarte': return descartar(e);
      case 'revisar': return revisar(e);
      case 'necesidad': return publicar(e);
      case 'cobertura': return buscarCobertura(e);
      case 'convocar': {
        const { nec, seguir } = e;
        if (nec.row.estado !== 'abierta' || nec.deGuion) return;
        convocar(nec, t);
        // Mientras no se cubra, el hospital vuelve a convocar: al día siguiente si es urgente, si no a los dos días
        // (como mucho, cinco rondas)
        const siguiente = M.sumarDias(M.fechaDe(t), nec.row.urgencia === 'urgente' ? 1 : 2);
        if (seguir && nec.rondas < 5 && siguiente < nec.row.fechaLimite) {
          programar(M.momento(siguiente, 9, azar.entero(30, 59)), 'convocar', { nec, seguir: true });
        }
        return;
      }
      case 'respuesta': return responder(e);
      case 'cancelarTurno': return cancelarTurno(e);
      case 'registro': return registrar(e);
      case 'aceptarTransferencia': return aceptarTransferencia(e);
      case 'rechazarTransferencia': return terminarTransferencia(e, 'rechazada', azar.elegir(MOTIVOS_RECHAZO));
      case 'expirarTransferencia': return terminarTransferencia(e, 'expirada');
      case 'recibirTransferencia': return recibirTransferencia(e);
      case 'cerrarAMano': return e.nec.row.estado === 'abierta' ? cerrar(e.nec, 'cerrada_manual', t) : undefined;
      case 'guionDonacion': return guionDonacion(e);
      case 'guionNecesidadHoy': return guionNecesidadHoy(e);
      case 'guionSegundaRonda': return guionSegundaRonda(e);
      default: throw new Error(`Evento desconocido: ${tipo}`);
    }
  }
  function procesarDia(fecha) {
    const lista = agenda.get(fecha) ?? [];
    while (lista.length > 0) {
      let i = 0;
      for (let j = 1; j < lista.length; j++) {
        if (lista[j].t < lista[i].t || (lista[j].t.getTime() === lista[i].t.getTime() && lista[j].orden < lista[i].orden)) i = j;
      }
      manejar(lista.splice(i, 1)[0]);
    }
    agenda.delete(fecha);
  }

  for (let fecha = inicio; fecha < hoy; fecha = M.sumarDias(fecha, 1)) {
    programar(M.momento(fecha, 0, 0), 'vencer');
    for (const inst of instituciones) programarDia(inst, fecha);
    procesarDia(fecha);
    faltoAyer = faltoHoy;
    faltoHoy = new Map();
  }

  // ─── Ayer a la noche: los últimos movimientos para que el cuadro de hoy muestre los casos de la demo ─────
  ajustarStockFinal();
  // Hoy a la madrugada: lo que venció ayer y las necesidades que pasaron su fecha límite
  vencerHoy();
  dejarVencidaPendiente();
  // Las transferencias que nadie contestó y ya pasaron el plazo vencen (lo haría la API al arrancar)
  for (const tr of filas.transferencias) {
    if (tr.estado !== 'pendiente' || tr.plazoRespuesta > ahora) continue;
    tr.estado = 'expirada';
    for (const item of filas.items) if (item.idTransferencia === tr.idTransferencia) item.activo = false;
  }

  function vencerHoy() {
    const t = M.momento(hoy, 0, 30);
    for (const lista of stocks.values()) {
      for (let i = lista.length - 1; i >= 0; i--) {
        if (lista[i].fechaVencimiento >= hoy) continue;
        const [u] = lista.splice(i, 1);
        u.estado = 'vencida';
        mover(u, 'vencimiento', 'disponible', 'vencida', t, { origen: u.idInstitucion }); // el descarte queda pendiente
      }
    }
    for (const nec of necesidades) {
      if (nec.row.estado === 'abierta' && nec.row.fechaLimite < hoy) cerrar(nec, 'vencida', M.sumarMinutos(t, 5));
    }
  }

  // Ajusta el stock del Regional (glóbulos rojos) con usos e ingresos de ayer a la noche, para que hoy:
  //   O− tenga 1 unidad (rojo, con la urgencia de hoy), A+ esté en amarillo (4 o 5 días) y el resto en verde
  // y deja al banco de sangre con unidades para prestar (O− para la cobertura en la red, O+ para la transferencia).
  function ajustarStockFinal() {
    const ayer = M.sumarDias(hoy, -1);
    const desdeConsumo = new Date(ahora.getTime() - 30 * DIA_MS); // la misma ventana que el cuadro (TAREA-15)
    const unidadPorId = new Map(filas.unidades.map((u) => [u.idUnidadSangre, u]));
    const usosDe = (g) => filas.movimientos.filter((m) => {
      if (m.tipo !== 'uso' || m.idInstitucionOrigen !== regional.idInstitucion || m.ocurridoEn < desdeConsumo) return false;
      const u = unidadPorId.get(m.idUnidadSangre);
      return u.componente === 'globulos_rojos' && u.grupoSanguineo === g.grupoSanguineo && u.factorRh === g.factorRh;
    }).length;
    const sirvenHoy = (g) => vigentes(regional.idInstitucion, 'globulos_rojos', g, hoy).filter((u) => !u.enTransferencia);
    const diasDeCobertura = (g, usos) => {
      const diario = usos / 30;
      if (diario === 0) return null;
      const restantes = sirvenHoy(g).map((u) => calcularDiasRestantes(u.fechaVencimiento, hoy)).sort((a, b) => a - b);
      return Math.floor(unidadesQueSeLleganAUsar(restantes, diario) / diario);
    };
    let minuto = 0;
    const usarEn = (inst, g) => {
      const u = tomar(inst.idInstitucion, 'globulos_rojos', g.grupoSanguineo, g.factorRh, ayer);
      if (!u) return false;
      u.estado = 'usada';
      mover(u, 'uso', 'disponible', 'usada', M.sumarMinutos(M.momento(ayer, 20), minuto++ % 180),
        { origen: inst.idInstitucion, idUsuario: usuarioDe(inst) });
      return true;
    };
    const usarAyer = (g) => usarEn(regional, g);
    const ingresarAyer = (inst, g, hora = 16) => ingresar({
      inst, componente: 'globulos_rojos', grupoSanguineo: g.grupoSanguineo, factorRh: g.factorRh,
      extraccion: ayer, t: M.sumarMinutos(M.momento(ayer, hora), minuto++ % 90),
    });

    const necesitandoOPositivo = casos.necesidadHoy
      ? casos.necesidadHoy.unidadesSolicitadas - casos.necesidadHoy.unidadesCubiertas
      : 0;
    for (const g of M.GRUPOS) {
      const nombre = M.claveGrupo(g);
      for (let vuelta = 0; vuelta < 200; vuelta++) {
        const usos = usosDe(g);
        const hay = sirvenHoy(g).length;
        const dias = diasDeCobertura(g, usos);
        if (nombre === 'O−') {
          if (hay > 1) { usarAyer(g); continue; }
          if (hay === 0) { ingresarAyer(regional, g); continue; }
          break;
        }
        if (nombre === 'A+') {
          if (dias === null || dias < 4) { ingresarAyer(regional, g); continue; }
          if (dias > 5) { if (!usarAyer(g)) break; continue; }
          break;
        }
        // El resto en verde: al menos 8 días de cobertura (o alguna unidad si casi no se usa) y lo que se va a prestar
        const minimoPropio = nombre === 'B+' ? 6 : nombre === 'O+' ? necesitandoOPositivo + 3 : 1;
        if (hay < minimoPropio || (dias !== null && dias < 8)) { ingresarAyer(regional, g); continue; }
        break;
      }
    }
    // En la red: el banco de sangre puede prestar justo 2 unidades de O− (la urgencia de hoy se cubre en parte con la
    // red y el resto se convoca) y tiene O+ para la transferencia en camino. Los otros hospitales no tienen O− de sobra
    const oNegativo = M.GRUPOS.find((x) => M.claveGrupo(x) === 'O−');
    const oPositivo = M.GRUPOS.find((x) => M.claveGrupo(x) === 'O+');
    for (const inst of instituciones) {
      if (inst === regional) continue;
      const minimoDe = (g) => minimos.get(claveStock(inst.idInstitucion, 'globulos_rojos', g.grupoSanguineo, g.factorRh)) ?? 0;
      const sirven = (g, dias = 0) => vigentes(inst.idInstitucion, 'globulos_rojos', g, M.sumarDias(hoy, dias)).filter((u) => !u.enTransferencia).length;
      const tope = minimoDe(oNegativo) + (inst.colecta ? 2 : 0);
      while (sirven(oNegativo) > tope) {
        if (!usarEn(inst, oNegativo)) break;
      }
      if (!inst.colecta) continue;
      while (sirven(oNegativo) < tope) ingresarAyer(inst, oNegativo, 11);
      while (sirven(oPositivo, 3) < minimoDe(oPositivo) + 3) ingresarAyer(inst, oPositivo, 11);
    }
  }

  // Stock: que el Regional tenga alguna unidad vencida pendiente de descarte (TAREA-7). Si ya confirmó todas, la última
  // queda sin confirmar; si en los últimos días no se le venció ninguna, una que llegó del centro regional y venció ayer
  function dejarVencidaPendiente() {
    if (filas.unidades.some((u) => u.idInstitucion === regional.idInstitucion && u.estado === 'vencida')) return;
    const desde = M.momento(M.sumarDias(hoy, -10), 0, 0);
    let ultimo = -1;
    filas.movimientos.forEach((m, i) => {
      if (m.tipo !== 'descarte' || m.idInstitucionOrigen !== regional.idInstitucion || m.ocurridoEn < desde) return;
      if (ultimo < 0 || m.ocurridoEn > filas.movimientos[ultimo].ocurridoEn) ultimo = i;
    });
    if (ultimo >= 0) {
      const [descarte] = filas.movimientos.splice(ultimo, 1);
      filas.unidades.find((u) => u.idUnidadSangre === descarte.idUnidadSangre).estado = 'vencida';
      return;
    }
    const u = ingresar({
      inst: regional, componente: 'globulos_rojos', grupoSanguineo: 'O', factorRh: 'positivo',
      extraccion: M.sumarDias(hoy, -43), t: M.momento(M.sumarDias(hoy, -2), 10, 0),
    });
    quitarDelStock(u);
    u.estado = 'vencida';
    mover(u, 'vencimiento', 'disponible', 'vencida', M.momento(hoy, 0, 31), { origen: regional.idInstitucion });
  }

  // Lo que el donante tiene guardado hoy
  const mesHoy = hoy.slice(0, 7);
  for (const d of donantes) {
    d.alertasMesActual = d.alertasMes.get(mesHoy) ?? 0;
  }

  return { filas, registros, noAptos, casos };
}

const minFecha = (a, b) => (a < b ? a : b);

module.exports = { simular, INTERVALO_MESES, RADIO_KM };
