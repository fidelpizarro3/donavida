import { useState, useEffect } from 'react'
import { HeartHandshake, MapPin } from 'lucide-react'
import { fechaLegible, grupoConFactor } from '../necesidades/textos'
import { partesDeFecha, hoy } from './textos'

// Cuántos horarios se muestran por centro antes de "Ver más horarios"
const FRANJAS_A_LA_VISTA = 3

// Para donar sin que lo convoquen (turno espontáneo): así se dona en Argentina, y es como conoce su grupo quien no lo
// sabe (el laboratorio lo determina en cada donación). Muestra los centros cercanos con horarios libres
// (GET /api/franjas/cercanas) y reserva con POST /api/turnos/espontaneos (lo hace onReservar, en TurnoDonante).
//   grupo: { grupoSanguineo, factorRh, verificado } del perfil, para explicarle qué pasa con su grupo
export function DonacionEspontanea({ pedir, ocupado, onReservar, grupo }) {
  const [datos, setDatos] = useState(null)
  const [error, setError] = useState(null)
  const [abiertos, setAbiertos] = useState(new Set()) // los centros con todos sus horarios a la vista

  useEffect(() => {
    let activo = true
    pedir('/api/franjas/cercanas')
      .then((respuesta) => { if (activo) setDatos(respuesta) })
      .catch((err) => { if (activo) setError(err.message) })
    return () => {
      activo = false
    }
  }, [pedir])

  if (error) return <section className="card"><div className="alert alert-danger">{error}</div></section>
  if (!datos) return null

  const intro = !grupo?.grupoSanguineo
    ? 'No hace falta saber tu grupo: el laboratorio lo determina en tu primera donación, y desde ahí te avisamos cuando tu grupo haga falta.'
    : grupo.verificado
      ? 'No hace falta esperar a que te avisen: tu donación repone el stock de la red.'
      : `Tu grupo (${grupoConFactor(grupo.grupoSanguineo, grupo.factorRh)}) lo confirma el laboratorio cuando dones.`
  const desdeOtroDia = datos.puedeReservar && datos.desde > hoy()

  const alternar = (idInstitucion) => setAbiertos((actuales) => {
    const nuevos = new Set(actuales)
    if (nuevos.has(idInstitucion)) nuevos.delete(idInstitucion)
    else nuevos.add(idInstitucion)
    return nuevos
  })

  return (
    <section className="card espontanea">
      <div className="espontanea-cabecera">
        <span className="espontanea-icono" aria-hidden="true"><HeartHandshake size={22} /></span>
        <div>
          <h3>Doná sin esperar una convocatoria</h3>
          <p className="texto-suave">{intro}</p>
        </div>
      </div>

      {!datos.puedeReservar && (
        <div className="alert alert-warning">
          Por ahora no podés reservar: {datos.motivo}.
          {datos.motivo?.includes('cuestionario') && ' Respondelo más abajo y volvé a mirar.'}
        </div>
      )}
      {desdeOtroDia && (
        <p className="espontanea-aviso">
          Podés volver a donar desde el <strong>{fechaLegible(datos.desde)}</strong>: te mostramos horarios desde ese día.
        </p>
      )}
      {datos.puedeReservar && datos.instituciones.length === 0 && (
        <p className="texto-suave">Por ahora no hay horarios libres en los próximos 30 días. Volvé a mirar más adelante.</p>
      )}

      <div className="espontanea-centros">
        {datos.instituciones.map((centro) => {
          const todos = abiertos.has(centro.idInstitucion)
          const franjas = todos ? centro.franjas : centro.franjas.slice(0, FRANJAS_A_LA_VISTA)
          return (
            <article key={centro.idInstitucion} className="espontanea-centro">
              <div className="espontanea-centro-datos">
                <strong>{centro.nombre}</strong>
                <small>
                  <MapPin size={13} className="ico" aria-hidden="true" /> {centro.direccion}
                  {centro.distanciaKm != null && <> · a {centro.distanciaKm.toLocaleString('es-AR', { maximumFractionDigits: 1 })} km</>}
                </small>
              </div>
              <div className="franjas-elegir">
                {franjas.map((franja) => {
                  const { dia, numero, mes } = partesDeFecha(franja.fecha)
                  return (
                    <button
                      key={franja.idFranjaHoraria}
                      type="button"
                      className="franja-opcion"
                      onClick={() => onReservar(franja.idFranjaHoraria, centro.nombre)}
                      disabled={ocupado}
                    >
                      <span className="ficha-fecha ficha-fecha-chica">
                        <span>{dia}</span>
                        <strong>{numero}</strong>
                        <span>{mes}</span>
                      </span>
                      <span className="franja-opcion-datos">
                        <strong>{franja.horaInicio} a {franja.horaFin}</strong>
                        <small>Quedan {franja.cupoLibre} lugares</small>
                      </span>
                      <span className="franja-opcion-accion">Reservar</span>
                    </button>
                  )
                })}
              </div>
              {centro.franjas.length > FRANJAS_A_LA_VISTA && (
                <button type="button" className="btn-link" onClick={() => alternar(centro.idInstitucion)}>
                  {todos ? 'Ver menos horarios' : `Ver más horarios (${centro.franjas.length - FRANJAS_A_LA_VISTA})`}
                </button>
              )}
            </article>
          )
        })}
      </div>
    </section>
  )
}
