import { useState, useEffect, useCallback } from 'react'
import { fechaLarga, hoy, sumarDias, ESTADOS_TURNO, RESULTADOS_DONACION } from './textos'
import { grupoConFactor } from '../necesidades/textos'
import { AvisoFlotante } from '../comunes/AvisoFlotante'
import { Esqueleto } from '../comunes/Esqueleto'
import { LectorQr } from '../carne/LectorQr'
import { ScanLine, Check, CalendarX } from 'lucide-react'

// Qué pasó con el grupo al registrar la donación: el laboratorio lo determinó por primera vez, o corrigió el declarado
function textoDelGrupo(grupo) {
  if (!grupo) return ''
  const ahora = grupoConFactor(grupo.grupoSanguineo, grupo.factorRh)
  if (grupo.corregido) return ` Ojo: había declarado ${grupoConFactor(grupo.anterior.grupoSanguineo, grupo.anterior.factorRh)}; quedó ${ahora}, el del laboratorio.`
  return ` Su grupo quedó verificado: ${ahora}.`
}

// "Donó 3 veces con DonaVida" (en la ficha del carné escaneado)
function vecesQueDono(total) {
  if (total === 0) return 'Es su primera donación con DonaVida'
  return `Donó ${total} ${total === 1 ? 'vez' : 'veces'} con DonaVida`
}

// DV-11 en el front, lado del hospital: los turnos del día y qué pasó con cada uno.
// Al marcar "Donó", la unidad entra sola al stock y el donante arranca su período de espera.
// TAREA-18: también se puede escanear el carné del donante: aparecen su ficha y su turno de hoy, listos para registrar
export function TurnosDelDia({ token, apiUrl }) {
  const [fecha, setFecha] = useState(hoy)
  const [turnos, setTurnos] = useState([])
  const [cargando, setCargando] = useState(true)
  const [ocupado, setOcupado] = useState(false)
  const [mensaje, setMensaje] = useState(null)
  const [error, setError] = useState(null)
  const [version, setVersion] = useState(0)
  // El turno que se está registrando como "Donó" (abre el detalle con el componente y el grupo)
  const [registrando, setRegistrando] = useState(null)
  const [detalle, setDetalle] = useState({ componente: 'globulos_rojos', grupoSanguineo: 'O', factorRh: 'positivo' })
  const [lectorAbierto, setLectorAbierto] = useState(false)
  const [ficha, setFicha] = useState(null) // el turno del carné escaneado

  const pedir = useCallback(async (ruta, opciones = {}) => {
    const res = await fetch(`${apiUrl}${ruta}`, {
      ...opciones,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error?.mensaje || 'Error al comunicarse con el servidor')
    return data
  }, [apiUrl, token])

  useEffect(() => {
    let activo = true
    pedir(`/api/turnos?fecha=${fecha}`)
      .then((datos) => { if (activo) setTurnos(datos) })
      .catch((err) => { if (activo) setError(err.message) })
      .finally(() => { if (activo) setCargando(false) })
    return () => {
      activo = false
    }
  }, [pedir, fecha, version])

  const cambiarDia = (nuevaFecha) => {
    setCargando(true)
    setRegistrando(null)
    setFecha(nuevaFecha)
  }

  // TAREA-18: el lector entrega el código del QR. Si el turno no sirve (vencido, de otra institución...),
  // el error lo muestra el lector
  const buscarPorQr = async (codigo) => {
    setFicha(null)
    setRegistrando(null)
    setFicha(await pedir(`/api/turnos/qr/${codigo}`))
  }

  const registrar = async (turno, resultado, extra = {}) => {
    setOcupado(true)
    setMensaje(null)
    setError(null)
    try {
      const datos = await pedir('/api/donaciones', {
        method: 'POST',
        body: JSON.stringify({ idTurno: turno.idTurno, resultado, ...extra }),
      })
      const nombre = `${turno.donante.nombre} ${turno.donante.apellido}`
      setMensaje({
        realizada: `¡Gracias, ${nombre}! La unidad ${datos.unidad?.codigo} ya está en el stock. Puede volver a donar desde el ${datos.aptoDesde}.${textoDelGrupo(datos.grupo)}`,
        rechazada: `Quedó registrado que ${nombre} no pasó el control médico.`,
        ausente: `Quedó registrado que ${nombre} no vino (sin penalización).`,
      }[resultado])
      setRegistrando(null)
      // Si era el carné escaneado, la ficha se cierra: el turno ya aparece registrado en la lista
      setFicha((actual) => (actual?.idTurno === turno.idTurno ? null : actual))
      setVersion((v) => v + 1)
    } catch (err) {
      setError(err.message)
    } finally {
      setOcupado(false)
    }
  }

  const abrirRegistro = (turno) => {
    setDetalle({
      componente: 'globulos_rojos',
      grupoSanguineo: turno.donante.grupoSanguineo || 'O',
      factorRh: turno.donante.factorRh || 'positivo',
    })
    setRegistrando(turno.idTurno)
  }

  const cambiarDetalle = (e) => setDetalle((prev) => ({ ...prev, [e.target.name]: e.target.value }))
  const esHoyOAntes = fecha <= hoy()
  const pendientes = turnos.filter((t) => t.estado === 'reservado').length

  // La tarjeta de un turno, con lo que se puede registrar. La del carné escaneado se marca aparte
  // (la API solo la devuelve si el turno es de hoy y está esperando, así que siempre se puede registrar)
  const dibujarTurno = (turno, escaneado = false) => {
    const { donante } = turno
    const resultado = RESULTADOS_DONACION[turno.resultadoDonacion]
    const estado = resultado ?? ESTADOS_TURNO[turno.estado]
    const registrable = escaneado || esHoyOAntes
    return (
      <article
        key={turno.idTurno}
        className={`necesidad-tarjeta ${turno.estado === 'reservado' ? '' : 'necesidad-cerrada'} ${escaneado ? 'turno-escaneado' : ''}`}
      >
        {escaneado && (
          <div className="turno-escaneado-titulo">
            <span><ScanLine size={16} className="ico" aria-hidden="true" /> Carné escaneado · turno de hoy</span>
            <button type="button" className="turno-escaneado-cerrar" onClick={() => setFicha(null)} aria-label="Cerrar la ficha">×</button>
          </div>
        )}
        <div className="necesidad-cabecera">
          <span
            className={`grupo-chip grupo-chip-chico ${donante.grupoSanguineo ? '' : 'grupo-chip-vacio'}`}
            title={donante.grupoVerificado ? 'Grupo verificado por un laboratorio' : 'Grupo declarado por el donante'}
          >
            {donante.grupoSanguineo ? grupoConFactor(donante.grupoSanguineo, donante.factorRh) : '?'}
          </span>
          <div className="necesidad-datos">
            <strong>{donante.nombre} {donante.apellido}</strong>
            <small>DNI {donante.documento} · de {turno.horaInicio} a {turno.horaFin}</small>
            <small>
              {turno.espontaneo ? 'Vino sin convocatoria' : 'Por una convocatoria'}
              {' · '}
              {!donante.grupoSanguineo ? 'no sabe su grupo' : donante.grupoVerificado ? 'grupo verificado' : 'grupo declarado, sin verificar'}
            </small>
            {escaneado && <small>{vecesQueDono(donante.totalDonaciones)}</small>}
          </div>
          <span className={`badge ${estado.clase}`}>{estado.texto}</span>
        </div>

        {turno.estado === 'reservado' && registrable && registrando !== turno.idTurno && (
          <div className="necesidad-acciones">
            <button type="button" className="btn btn-primary btn-chico" onClick={() => abrirRegistro(turno)} disabled={ocupado}>
              <Check size={16} className="ico" aria-hidden="true" /> Donó
            </button>
            <button type="button" className="btn btn-secondary btn-chico" onClick={() => registrar(turno, 'rechazada')} disabled={ocupado}>
              No apto en el control
            </button>
            <button type="button" className="btn btn-secondary btn-chico" onClick={() => registrar(turno, 'ausente')} disabled={ocupado}>
              No vino
            </button>
          </div>
        )}
        {turno.estado === 'reservado' && !registrable && (
          <p className="texto-suave" style={{ margin: '0.75rem 0 0' }}>Se registra el día del turno.</p>
        )}

        {registrando === turno.idTurno && (
          <div className="registro-donacion">
            <div className="form-group">
              <label htmlFor={`comp-${turno.idTurno}`}>Qué se obtuvo</label>
              <select id={`comp-${turno.idTurno}`} name="componente" value={detalle.componente} onChange={cambiarDetalle}>
                <option value="globulos_rojos">Glóbulos rojos (vence en 42 días)</option>
                <option value="plaquetas">Plaquetas (vence en 5 días)</option>
              </select>
            </div>
            {/* El grupo con el que se rotula la unidad es el del laboratorio: si el del donante no está verificado
                (no lo sabía o lo declaró él), se carga el resultado del análisis */}
            {!donante.grupoVerificado && (
              <div className="form-group">
                <label>Grupo y factor según el laboratorio</label>
                {donante.grupoSanguineo && (
                  <small className="texto-suave">
                    Declaró {grupoConFactor(donante.grupoSanguineo, donante.factorRh)}: si el análisis da otro, cargá el del análisis.
                  </small>
                )}
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <select name="grupoSanguineo" value={detalle.grupoSanguineo} onChange={cambiarDetalle} aria-label="Grupo">
                    {['O', 'A', 'B', 'AB'].map((g) => <option key={g} value={g}>{g}</option>)}
                  </select>
                  <select name="factorRh" value={detalle.factorRh} onChange={cambiarDetalle} aria-label="Factor">
                    <option value="positivo">+</option>
                    <option value="negativo">−</option>
                  </select>
                </div>
              </div>
            )}
            <div className="necesidad-acciones" style={{ marginTop: 0 }}>
              <button
                type="button"
                className="btn btn-primary btn-chico"
                disabled={ocupado}
                onClick={() => registrar(turno, 'realizada', {
                  componente: detalle.componente,
                  ...(!donante.grupoVerificado && { grupoSanguineo: detalle.grupoSanguineo, factorRh: detalle.factorRh }),
                })}
              >
                Registrar donación
              </button>
              <button type="button" className="btn btn-secondary btn-chico" onClick={() => setRegistrando(null)} disabled={ocupado}>
                Cancelar
              </button>
            </div>
          </div>
        )}
      </article>
    )
  }

  return (
    <section className="card">
      <div className="card-title">
        <div>
          <h3 style={{ margin: 0 }}>Turnos y donaciones</h3>
          <small className="texto-suave">El día del turno, marcá qué pasó con cada persona.</small>
        </div>
        <div className="turnos-cabecera-acciones">
          {pendientes > 0 && <span className="badge badge-urgente">{pendientes} por registrar</span>}
          <button
            type="button"
            className={`btn btn-chico ${lectorAbierto ? 'btn-secondary' : 'btn-primary'}`}
            onClick={() => setLectorAbierto((abierto) => !abierto)}
            aria-expanded={lectorAbierto}
          >
            {lectorAbierto ? 'Cerrar el lector' : <><ScanLine size={16} className="ico" aria-hidden="true" /> Escanear carné</>}
          </button>
        </div>
      </div>

      {/* TAREA-18: el lector del carné y la ficha del donante escaneado */}
      {lectorAbierto && <LectorQr onCodigo={buscarPorQr} />}
      {ficha && <div className="necesidades-lista">{dibujarTurno(ficha, true)}</div>}

      <div className="selector-dia">
        <button type="button" className="btn btn-secondary btn-chico" onClick={() => cambiarDia(sumarDias(fecha, -1))} aria-label="Día anterior">‹</button>
        <strong>{fecha === hoy() ? 'Hoy, ' : ''}{fechaLarga(fecha)}</strong>
        <button type="button" className="btn btn-secondary btn-chico" onClick={() => cambiarDia(sumarDias(fecha, 1))} aria-label="Día siguiente">›</button>
        {fecha !== hoy() && <button type="button" className="btn-link" onClick={() => cambiarDia(hoy())}>Volver a hoy</button>}
      </div>

      <AvisoFlotante mensaje={mensaje} onCerrar={() => setMensaje(null)} />
      {error && <div className="alert alert-danger">{error}</div>}
      {cargando && <Esqueleto />}
      {!cargando && turnos.length === 0 && (
        <div className="vacio">
          <CalendarX size={28} aria-hidden="true" />
          <p>No hay turnos reservados para este día.</p>
        </div>
      )}

      <div className="necesidades-lista">
        {/* El turno escaneado ya está arriba: no se repite en la lista */}
        {turnos.filter((turno) => turno.idTurno !== ficha?.idTurno).map((turno) => dibujarTurno(turno))}
      </div>
    </section>
  )
}
