import { useState, useEffect } from 'react'
import { AptitudDonante } from './AptitudDonante'
import { MisAlertas } from './alertas/MisAlertas'
import { UbicacionYAvisos } from './UbicacionYAvisos'
import { TurnoDonante } from './agenda/TurnoDonante'
import { HistorialDonante } from './agenda/HistorialDonante'
import { AvisoFlotante } from './comunes/AvisoFlotante'
import { DeclararGrupo } from './DeclararGrupo'
import { CarneDonante } from './carne/CarneDonante'
import { Esqueleto } from './comunes/Esqueleto'
import { grupoConFactor } from './necesidades/textos'
import { House, IdCard, History, UserRound, LogOut, PauseCircle } from 'lucide-react'

const SIN_CONEXION = 'Estás sin conexión. Cuando vuelva, vas a ver tu perfil completo.'

// Secciones del perfil: en el celular son la barra de abajo
const SECCIONES = [
  { id: 'inicio', texto: 'Inicio', icono: House },
  { id: 'carne', texto: 'Carné', icono: IdCard },
  { id: 'historial', texto: 'Historial', icono: History },
  { id: 'perfil', texto: 'Perfil', icono: UserRound },
]

function obtenerFechaHoy() {
  const ahora = new Date()
  const y = ahora.getFullYear()
  const m = String(ahora.getMonth() + 1).padStart(2, '0')
  const d = String(ahora.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function PerfilDonante({ token, usuario, onCerrarSesion, apiUrl }) {
  const [perfil, setPerfil] = useState(null)
  const [cargando, setCargando] = useState(true)
  const [guardandoHorarios, setGuardandoHorarios] = useState(false)
  const [guardandoAlertas, setGuardandoAlertas] = useState(false)
  const [mensaje, setMensaje] = useState(null)
  const [error, setError] = useState(null)
  // Cambia cuando el donante responde una alerta: le avisa a la sección del turno que vuelva a mirar
  const [alertasRespondidas, setAlertasRespondidas] = useState(0)
  // Cambia cuando reserva, cambia o cancela el turno: el carné vuelve a pedir el QR (TAREA-18)
  const [turnoCambios, setTurnoCambios] = useState(0)
  const [seccion, setSeccion] = useState('inicio')

  const elegir = (id) => {
    setSeccion(id)
    window.scrollTo({ top: 0 })
  }

  // Estados locales editables
  const [horaDesde, setHoraDesde] = useState('')
  const [horaHasta, setHoraHasta] = useState('')
  const [fechaPausa, setFechaPausa] = useState('')

  useEffect(() => {
    let activo = true

    async function cargar() {
      setCargando(true)
      setError(null)
      try {
        const res = await fetch(`${apiUrl}/api/donantes/perfil`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        const data = await res.json()
        if (!res.ok) {
          throw new Error(data.error?.mensaje || 'Error al cargar perfil')
        }
        if (activo) {
          setPerfil(data)
          setHoraDesde(data.contactoHoraDesde || '')
          setHoraHasta(data.contactoHoraHasta || '')
        }
      } catch (err) {
        // Sin conexión (o sin llegar a la API) el fetch falla con TypeError
        if (activo) setError(err instanceof TypeError || !navigator.onLine ? SIN_CONEXION : err.message)
      } finally {
        if (activo) setCargando(false)
      }
    }

    cargar()
    return () => {
      activo = false
    }
  }, [apiUrl, token])

  // Ubicación y canales de aviso: hace el PATCH y muestra el resultado. Devuelve true si se guardó
  const guardarPerfil = async (datos, textoExito) => {
    setMensaje(null)
    setError(null)
    try {
      const res = await fetch(`${apiUrl}/api/donantes/perfil`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(datos),
      })
      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.error?.mensaje || 'Error al guardar')
      }
      setPerfil(data)
      setMensaje(textoExito)
      return true
    } catch (err) {
      setError(err.message)
      return false
    }
  }

  // Criterio 2: Elige horarios de contacto preferidos
  const handleGuardarHorarios = async (e) => {
    e.preventDefault()
    setMensaje(null)
    setError(null)
    setGuardandoHorarios(true)

    try {
      const res = await fetch(`${apiUrl}/api/donantes/perfil`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          contactoHoraDesde: horaDesde || null,
          contactoHoraHasta: horaHasta || null,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.error?.mensaje || 'Error al guardar horarios')
      }
      setPerfil(data)
      setMensaje('Horarios de contacto preferidos actualizados con éxito.')
    } catch (err) {
      setError(err.message)
    } finally {
      setGuardandoHorarios(false)
    }
  }

  // Criterio 3: Puede pausar las alertas por un tiempo (o reanudarlas)
  const handlePausarAlertas = async (e) => {
    e.preventDefault()
    if (!fechaPausa) return
    setMensaje(null)
    setError(null)
    setGuardandoAlertas(true)

    try {
      const res = await fetch(`${apiUrl}/api/donantes/perfil`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          alertasPausadasHasta: fechaPausa,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.error?.mensaje || 'Error al pausar alertas')
      }
      setPerfil(data)
      setFechaPausa('')
      setMensaje(`Alertas pausadas con éxito hasta el ${data.alertasPausadasHasta}.`)
    } catch (err) {
      setError(err.message)
    } finally {
      setGuardandoAlertas(false)
    }
  }

  const handleReanudarAlertas = async () => {
    setMensaje(null)
    setError(null)
    setGuardandoAlertas(true)

    try {
      const res = await fetch(`${apiUrl}/api/donantes/perfil`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          alertasPausadasHasta: null,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.error?.mensaje || 'Error al reanudar alertas')
      }
      setPerfil(data)
      setMensaje('Alertas reactivadas. Volverás a recibir convocatorias normalmente.')
    } catch (err) {
      setError(err.message)
    } finally {
      setGuardandoAlertas(false)
    }
  }

  if (cargando) {
    return <Esqueleto filas={4} />
  }

  if (error && !perfil) {
    const sinConexion = error === SIN_CONEXION
    return (
      <div>
        <div className="card">
          <div className={`alert ${sinConexion ? 'alert-warning' : 'alert-danger'}`}>{error}</div>
          <button type="button" className="btn btn-secondary" onClick={onCerrarSesion}>
            Cerrar sesión
          </button>
        </div>
        {/* TAREA-18: sin conexión se sigue viendo el carné (la copia guardada en este dispositivo) */}
        {sinConexion && <CarneDonante token={token} apiUrl={apiUrl} idUsuario={usuario?.idUsuario} />}
      </div>
    )
  }

  const hoy = obtenerFechaHoy()
  const alertasPausadas = Boolean(perfil?.alertasPausadasHasta && perfil.alertasPausadasHasta >= hoy)

  return (
    <div className="donante">
      <AvisoFlotante mensaje={mensaje} onCerrar={() => setMensaje(null)} />

      <header className="donante-cabecera">
        <span className={`grupo-chip ${perfil.grupoSanguineo ? '' : 'grupo-chip-vacio'}`} aria-label="Grupo sanguíneo">
          {perfil.grupoSanguineo ? grupoConFactor(perfil.grupoSanguineo, perfil.factorRh) : '?'}
        </span>
        <div className="donante-saludo">
          <span>Hola,</span>
          <h1>{perfil.nombre} {perfil.apellido}</h1>
        </div>
        <button type="button" className="boton-icono" onClick={onCerrarSesion} aria-label="Cerrar sesión" title="Cerrar sesión">
          <LogOut size={18} />
        </button>
      </header>

      {/* En la computadora son pestañas arriba; en el celular, una barra fija abajo (como una app) */}
      <nav className="donante-nav" aria-label="Secciones">
        {SECCIONES.map(({ id, texto, icono: Icono }) => (
          <button
            key={id}
            type="button"
            className={`donante-nav-item ${seccion === id ? 'activo' : ''}`}
            aria-current={seccion === id ? 'page' : undefined}
            onClick={() => elegir(id)}
          >
            <Icono size={20} aria-hidden="true" />
            <span>{texto}</span>
          </button>
        ))}
      </nav>

      {error && <div className="alert alert-danger">{error}</div>}

      {seccion === 'inicio' && (
        <>
          {/* TAREA-11: alertas de las instituciones que lo convocaron */}
          <MisAlertas token={token} apiUrl={apiUrl} onRespondida={() => setAlertasRespondidas((n) => n + 1)} />
          <TurnoDonante
            token={token}
            apiUrl={apiUrl}
            actualizar={alertasRespondidas}
            onCambio={() => setTurnoCambios((n) => n + 1)}
          />
          {/* TAREA-3: habilitación para donar y cuestionario de aptitud */}
          <AptitudDonante token={token} apiUrl={apiUrl} idDonante={perfil.idDonante} />
        </>
      )}

      {/* TAREA-18: carné digital con el QR del próximo turno */}
      {seccion === 'carne' && (
        <CarneDonante token={token} apiUrl={apiUrl} idUsuario={perfil.idUsuario} actualizar={turnoCambios} />
      )}

      {/* DV-11: dónde donó, cuándo y desde qué fecha puede volver */}
      {seccion === 'historial' && (
        <HistorialDonante token={token} apiUrl={apiUrl} actualizar={alertasRespondidas} />
      )}

      {seccion === 'perfil' && (
        <>
          <div className="card">
            <h3 className="card-title">Datos personales</h3>
            <dl className="datos-lista">
              <div>
                <dt>Email</dt>
                <dd>{perfil.email}</dd>
              </div>
              <div>
                <dt>Documento</dt>
                <dd>{perfil.documento}</dd>
              </div>
              <div>
                <dt>Fecha de nacimiento</dt>
                <dd>{perfil.fechaNacimiento}</dd>
              </div>
              <div>
                <dt>Sexo</dt>
                <dd className="capitalizado">{perfil.sexo}</dd>
              </div>
              {/* Criterio 1: Visualización del grupo sanguíneo */}
              <div>
                <dt>Grupo y factor</dt>
                <dd>
                  {perfil.grupoSanguineo ? (
                    <span className="badge badge-success">
                      {grupoConFactor(perfil.grupoSanguineo, perfil.factorRh)}
                    </span>
                  ) : (
                    <span className="badge badge-warning">Se confirma en tu primera donación</span>
                  )}
                </dd>
              </div>
            </dl>
            {/* Si no lo sabía al registrarse, lo puede declarar una sola vez */}
            {!perfil.grupoSanguineo && <DeclararGrupo guardar={guardarPerfil} />}
          </div>

          {/* Ubicación y canales de aviso (los usan la convocatoria y las alertas) */}
          <UbicacionYAvisos perfil={perfil} guardar={guardarPerfil} />

          {/* Criterio 2: Horarios preferidos de contacto */}
          <div className="card">
            <h3 className="card-title">Horarios de contacto</h3>
            <p className="texto-ayuda">
              La franja horaria en la que preferís que los hospitales se comuniquen con vos.
            </p>

            <form onSubmit={handleGuardarHorarios} className="fila-formulario">
              <div className="form-group">
                <label htmlFor="perfil-hdesde">Desde</label>
                <input
                  id="perfil-hdesde"
                  type="time"
                  value={horaDesde}
                  onChange={(e) => setHoraDesde(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label htmlFor="perfil-hhasta">Hasta</label>
                <input
                  id="perfil-hhasta"
                  type="time"
                  value={horaHasta}
                  onChange={(e) => setHoraHasta(e.target.value)}
                />
              </div>

              <button type="submit" className="btn btn-primary" disabled={guardandoHorarios}>
                {guardandoHorarios ? 'Guardando...' : 'Guardar horarios'}
              </button>
            </form>
          </div>

          {/* Criterio 3: Pausar alertas por un tiempo */}
          <div className="card">
            <h3 className="card-title">Pausa de alertas</h3>
            <p className="texto-ayuda">
              Si estás de viaje o no podés donar por un tiempo, pausá los avisos hasta una fecha.
            </p>

            {alertasPausadas ? (
              <div className="alert alert-warning alerta-con-accion">
                <div>
                  <PauseCircle size={16} className="ico" aria-hidden="true" />{' '}
                  <strong>Tus alertas están pausadas</strong> hasta el{' '}
                  <strong>{perfil.alertasPausadasHasta}</strong>. Durante este período no recibís avisos.
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-chico"
                  onClick={handleReanudarAlertas}
                  disabled={guardandoAlertas}
                >
                  {guardandoAlertas ? 'Reanudando...' : 'Reanudar ahora'}
                </button>
              </div>
            ) : (
              <form onSubmit={handlePausarAlertas} className="fila-formulario">
                <div className="form-group">
                  <label htmlFor="perfil-pausa">Pausar hasta</label>
                  <input
                    id="perfil-pausa"
                    type="date"
                    required
                    min={hoy}
                    value={fechaPausa}
                    onChange={(e) => setFechaPausa(e.target.value)}
                  />
                </div>

                <button type="submit" className="btn btn-secondary" disabled={guardandoAlertas || !fechaPausa}>
                  {guardandoAlertas ? 'Guardando...' : 'Pausar alertas'}
                </button>
              </form>
            )}
          </div>

          <button type="button" className="btn btn-secondary btn-bloque" onClick={onCerrarSesion}>
            <LogOut size={16} aria-hidden="true" /> Cerrar sesión
          </button>
        </>
      )}
    </div>
  )
}
