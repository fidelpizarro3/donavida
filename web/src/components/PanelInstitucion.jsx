import { useState, useEffect } from 'react'
import { Droplet, CalendarDays, Package, ArrowLeftRight, ChartColumn, ChartSpline, TrendingUp, Building2 } from 'lucide-react'
import { NecesidadesInstitucion } from './necesidades/NecesidadesInstitucion'
import { DatosInstitucion } from './instituciones/DatosInstitucion'
import { StockInstitucion } from './stock/StockInstitucion'
import { AgendaInstitucion } from './agenda/AgendaInstitucion'
import { TurnosDelDia } from './agenda/TurnosDelDia'
import { StockDemanda } from './panel/StockDemanda'
import { Planificacion } from './panel/Planificacion'
import { TransferenciasInstitucion } from './transferencias/TransferenciasInstitucion'
import { Estadisticas } from './estadisticas/Estadisticas'
import { PanelLateral } from './comunes/PanelLateral'

// Panel del usuario de una institución (hospital o banco de sangre), organizado en secciones.
// Cada funcionalidad de la institución suma acá su sección:
//   - TAREA-4 y 8: necesidades de sangre y convocatoria de donantes
//   - TAREA-10 y DV-11: agenda de atención y registro de las donaciones
//   - TAREA-6 y 7: stock de unidades
//   - TAREA-15: stock contra demanda
//   - TAREA-16: planificación (proyección de los próximos 6 meses)
//   - TAREA-12: transferencias de unidades entre instituciones
//   - TAREA-19: estadísticas de convocatorias y donaciones
//   - TAREA-1: datos y estado de la institución
const SECCIONES = [
  {
    grupo: 'Operación',
    items: [
      { id: 'necesidades', texto: 'Necesidades', icono: Droplet, descripcion: 'Publicá pedidos de sangre y seguí cuánto falta cubrir.' },
      { id: 'agenda', texto: 'Agenda y turnos', icono: CalendarDays, descripcion: 'Turnos del día, registro de donaciones y franjas de atención.' },
      { id: 'stock', texto: 'Stock', icono: Package, descripcion: 'Unidades disponibles, reservadas y próximas a vencer.' },
      { id: 'transferencias', texto: 'Transferencias', icono: ArrowLeftRight, descripcion: 'Pedidos de unidades entre instituciones de la red.' },
    ],
  },
  {
    grupo: 'Análisis',
    items: [
      { id: 'demanda', texto: 'Stock y demanda', icono: ChartColumn, descripcion: 'El stock de cada grupo comparado con la demanda abierta.' },
      { id: 'planificacion', texto: 'Planificación', icono: ChartSpline, descripcion: 'Los próximos 6 meses: consumo, donaciones, convocatorias y pérdidas.' },
      { id: 'estadisticas', texto: 'Estadísticas', icono: TrendingUp, descripcion: 'Resultados de las convocatorias y donaciones.' },
    ],
  },
  {
    grupo: 'Cuenta',
    items: [
      { id: 'institucion', texto: 'Mi institución', icono: Building2, descripcion: 'Datos, ubicación y estado de la institución.' },
    ],
  },
]

export function PanelInstitucion({ usuario, token, apiUrl, onCerrarSesion }) {
  // La última sección abierta queda guardada: al recargar la página se vuelve ahí
  const [pestana, setPestana] = useState(() => {
    try {
      return localStorage.getItem('donavida_pestana') || 'necesidades'
    } catch {
      return 'necesidades'
    }
  })
  const [nombreInstitucion, setNombreInstitucion] = useState('')

  useEffect(() => {
    let activo = true
    fetch(`${apiUrl}/api/instituciones/mis-instituciones`, { headers: { Authorization: `Bearer ${token}` } })
      .then((res) => (res.ok ? res.json() : []))
      .then((lista) => { if (activo && lista[0]) setNombreInstitucion(lista[0].nombre) })
      .catch(() => {})
    return () => {
      activo = false
    }
  }, [apiUrl, token])

  const elegir = (id) => {
    setPestana(id)
    window.scrollTo({ top: 0 })
    try {
      localStorage.setItem('donavida_pestana', id)
    } catch {
      // Sin almacenamiento: solo no se recuerda la sección
    }
  }

  return (
    <PanelLateral
      rol="Institución"
      titulo={nombreInstitucion || 'Mi institución'}
      usuario={usuario}
      secciones={SECCIONES}
      activa={pestana}
      onElegir={elegir}
      onCerrarSesion={onCerrarSesion}
    >
      {pestana === 'necesidades' && <NecesidadesInstitucion token={token} apiUrl={apiUrl} />}
      {pestana === 'agenda' && (
        <>
          <TurnosDelDia token={token} apiUrl={apiUrl} />
          <AgendaInstitucion token={token} apiUrl={apiUrl} />
        </>
      )}
      {pestana === 'stock' && <StockInstitucion token={token} apiUrl={apiUrl} />}
      {pestana === 'demanda' && <StockDemanda token={token} apiUrl={apiUrl} />}
      {pestana === 'planificacion' && <Planificacion token={token} apiUrl={apiUrl} />}
      {pestana === 'transferencias' && <TransferenciasInstitucion token={token} apiUrl={apiUrl} />}
      {pestana === 'estadisticas' && <Estadisticas token={token} apiUrl={apiUrl} />}
      {pestana === 'institucion' && <DatosInstitucion token={token} apiUrl={apiUrl} />}
    </PanelLateral>
  )
}
