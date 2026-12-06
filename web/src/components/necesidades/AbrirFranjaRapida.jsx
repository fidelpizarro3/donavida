import { useState } from 'react'
import { fechaLegible } from './textos'
import { hoy, sumarDias } from '../agenda/textos'

// Se muestra dentro de la convocatoria cuando no queda lugar en la agenda (cupo 0).
// Abre una franja de atención (TAREA-10, POST /api/franjas) sin salir de la pantalla,
// y avisa con onAbierta() para que la convocatoria vuelva a calcular el cupo.
// llamar(): la función de NecesidadesInstitucion que pide a cualquier ruta de /api (ya lleva el token).
export function AbrirFranjaRapida({ necesidad, llamar, onAbierta, ocupado }) {
  // Mañana, salvo que la necesidad venza antes (entonces hoy)
  const manana = sumarDias(hoy(), 1)
  const [datos, setDatos] = useState({
    fecha: manana <= necesidad.fechaLimite ? manana : hoy(),
    horaInicio: '08:00',
    horaFin: '12:00',
    // Si dona 1 de cada 2 convocados, para cubrir lo que falta hacen falta el doble de lugares
    cupoTotal: Math.min(200, Math.max(5, necesidad.unidadesFaltantes * 2)),
  })
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState(null)

  const handleChange = (e) => {
    const { name, value } = e.target
    setDatos((prev) => ({ ...prev, [name]: value }))
  }

  const abrir = async (e) => {
    e.preventDefault()
    // Se revisa acá para dar un mensaje claro (la API igual lo valida)
    if (datos.horaFin <= datos.horaInicio) {
      setError('La hora de fin tiene que ser posterior a la de inicio.')
      return
    }
    setGuardando(true)
    setError(null)
    try {
      // cupoTotal llega del input como texto: la API espera un número
      await llamar('/franjas', { method: 'POST', body: JSON.stringify({ ...datos, cupoTotal: Number(datos.cupoTotal) }) })
      onAbierta()
    } catch (err) {
      setError(err.message)
    } finally {
      setGuardando(false)
    }
  }

  return (
    <form className="franja-rapida" onSubmit={abrir}>
      <p>
        <strong>No te queda lugar en la agenda antes del {fechaLegible(necesidad.fechaLimite)}</strong>, la fecha límite de esta necesidad.
        Abrí un horario de atención y seguí convocando:
      </p>

      <div className="franja-rapida-campos">
        <label>
          Día
          <input name="fecha" type="date" required min={hoy()} max={necesidad.fechaLimite} value={datos.fecha} onChange={handleChange} />
        </label>
        <label>
          Desde
          <input name="horaInicio" type="time" required value={datos.horaInicio} onChange={handleChange} />
        </label>
        <label>
          Hasta
          <input name="horaFin" type="time" required value={datos.horaFin} onChange={handleChange} />
        </label>
        <label>
          Lugares
          <input name="cupoTotal" type="number" min="1" max="200" required value={datos.cupoTotal} onChange={handleChange} />
        </label>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      <button type="submit" className="btn btn-primary btn-chico" disabled={guardando || ocupado}>
        {guardando ? 'Abriendo...' : 'Abrir horario y seguir convocando'}
      </button>
    </form>
  )
}
