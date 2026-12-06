import { useState, useEffect, useCallback } from 'react'
import { TarjetaAdminInstitucion } from './TarjetaAdminInstitucion'
import { AvisoFlotante } from '../comunes/AvisoFlotante'
import { Esqueleto } from '../comunes/Esqueleto'
import { StockDemanda } from '../panel/StockDemanda'
import { Planificacion } from '../panel/Planificacion'
import { Estadisticas } from '../estadisticas/Estadisticas'
import { PanelLateral } from '../comunes/PanelLateral'
import { Building2, ChartColumn, ChartSpline, TrendingUp } from 'lucide-react'

const SECCIONES = [
  {
    grupo: 'Gestión',
    items: [
      { id: 'instituciones', texto: 'Instituciones', icono: Building2, descripcion: 'Revisá las solicitudes de alta y el estado de cada institución de la red.' },
    ],
  },
  {
    grupo: 'Red',
    items: [
      { id: 'demanda', texto: 'Stock y demanda', icono: ChartColumn, descripcion: 'Stock contra demanda, sumando todas las instituciones.' },
      { id: 'planificacion', texto: 'Planificación', icono: ChartSpline, descripcion: 'Los próximos 6 meses de toda la red.' },
      { id: 'estadisticas', texto: 'Estadísticas', icono: TrendingUp, descripcion: 'Convocatorias y donaciones de toda la red.' },
    ],
  },
]

// Filtros del listado: cada uno se manda como ?estado= (vacío = todas)
const FILTROS = [
  { estado: 'pendiente', texto: 'Pendientes' },
  { estado: 'aprobada', texto: 'Aprobadas' },
  { estado: 'rechazada', texto: 'Rechazadas' },
  { estado: 'baja', texto: 'Dadas de baja' },
  { estado: '', texto: 'Todas' },
]

// TAREA-1, lado del admin: revisar las instituciones que pidieron el alta y aprobarlas o rechazarlas.
// Mismo patrón que DatosInstitucion: pedir() para hablar con la API, "version" para recargar.
export function PanelAdmin({ usuario, token, apiUrl, onCerrarSesion }) {
  const [instituciones, setInstituciones] = useState([])
  const [seccion, setSeccion] = useState('instituciones')
  const [filtro, setFiltro] = useState('pendiente')
  const [cargando, setCargando] = useState(true)
  const [ocupado, setOcupado] = useState(false)
  const [mensaje, setMensaje] = useState(null)
  const [error, setError] = useState(null)
  const [version, setVersion] = useState(0)

  const pedir = useCallback(async (ruta, opciones = {}) => {
    const res = await fetch(`${apiUrl}/api/instituciones${ruta}`, {
      ...opciones,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error?.mensaje || 'Error al comunicarse con el servidor')
    return data
  }, [apiUrl, token])

  // Trae el listado al entrar, al cambiar de filtro y después de cada acción
  useEffect(() => {
    let activo = true
    setCargando(true)
    pedir(filtro ? `?estado=${filtro}` : '')
      .then((datos) => { if (activo) setInstituciones(datos) })
      .catch((err) => { if (activo) setError(err.message) })
      .finally(() => { if (activo) setCargando(false) })
    return () => {
      activo = false
    }
  }, [pedir, filtro, version])

  // Ejecuta una acción (aprobar, rechazar, dar de baja), muestra el resultado y recarga. Devuelve true si salió bien.
  const ejecutar = async (accion, textoExito) => {
    setOcupado(true)
    setMensaje(null)
    setError(null)
    try {
      await accion()
      setMensaje(textoExito)
      setVersion((v) => v + 1)
      return true
    } catch (err) {
      setError(err.message)
      return false
    } finally {
      setOcupado(false)
    }
  }

  const aprobar = (institucion) =>
    ejecutar(
      () => pedir(`/${institucion.idInstitucion}/aprobar`, { method: 'PATCH' }),
      `${institucion.nombre} quedó aprobada: ya puede publicar necesidades y cargar stock.`
    )

  const rechazar = (institucion, motivoRechazo) =>
    ejecutar(
      () => pedir(`/${institucion.idInstitucion}/rechazar`, { method: 'PATCH', body: JSON.stringify({ motivoRechazo }) }),
      `${institucion.nombre} quedó rechazada. La institución ve el motivo en su panel.`
    )

  const darDeBaja = (institucion) =>
    ejecutar(
      () => pedir(`/${institucion.idInstitucion}/baja`, { method: 'PATCH' }),
      `${institucion.nombre} quedó dada de baja.`
    )

  return (
    <PanelLateral
      rol="Administración"
      titulo="Red DonaVida"
      usuario={usuario}
      secciones={SECCIONES}
      activa={seccion}
      onElegir={(id) => { setSeccion(id); window.scrollTo({ top: 0 }) }}
      onCerrarSesion={onCerrarSesion}
    >
      {seccion === 'instituciones' && (
      <section className="card">
        <nav className="pestanas pestanas-filtro" role="tablist" aria-label="Filtrar por estado">
          {FILTROS.map(({ estado, texto }) => (
            <button
              key={texto}
              type="button"
              role="tab"
              aria-selected={filtro === estado}
              className={`pestana ${filtro === estado ? 'activa' : ''}`}
              onClick={() => setFiltro(estado)}
            >
              {texto}
            </button>
          ))}
        </nav>

        <AvisoFlotante mensaje={mensaje} onCerrar={() => setMensaje(null)} />
        {error && <div className="alert alert-danger">{error}</div>}

        {cargando && <Esqueleto />}

        {!cargando && instituciones.length === 0 && (
          <div className="vacio">
            <Building2 size={28} aria-hidden="true" />
            <p>{filtro === 'pendiente' ? 'No hay instituciones esperando aprobación.' : 'No hay instituciones en este estado.'}</p>
          </div>
        )}

        {!cargando && instituciones.length > 0 && (
          <div className="necesidades-lista">
            {instituciones.map((institucion) => (
              <TarjetaAdminInstitucion
                key={institucion.idInstitucion}
                institucion={institucion}
                onAprobar={aprobar}
                onRechazar={rechazar}
                onDarDeBaja={darDeBaja}
                ocupado={ocupado}
              />
            ))}
          </div>
        )}
      </section>
      )}

      {/* TAREA-15: el mismo cuadro de stock contra demanda, sumando toda la red */}
      {seccion === 'demanda' && <StockDemanda token={token} apiUrl={apiUrl} esAdmin />}

      {/* TAREA-16: la misma planificación que ve cada institución, sumando toda la red */}
      {seccion === 'planificacion' && <Planificacion token={token} apiUrl={apiUrl} esAdmin />}

      {/* TAREA-19: las mismas estadísticas que ve cada institución, sumando toda la red */}
      {seccion === 'estadisticas' && <Estadisticas token={token} apiUrl={apiUrl} esAdmin />}
    </PanelLateral>
  )
}
