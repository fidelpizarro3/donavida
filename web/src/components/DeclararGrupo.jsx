import { useState } from 'react'

// El donante que no sabía su grupo al registrarse lo puede declarar acá, y corregir lo que declaró, mientras ningún
// laboratorio lo haya verificado: en cada donación se determina el grupo, y ese reemplaza al declarado.
// Si no lo sabe, no hace falta: se determina en su primera donación.
// guardar(datos, textoExito) hace el PATCH /api/donantes/perfil en PerfilDonante y devuelve true si salió bien.
// actual: el grupo declarado ({ grupoSanguineo, factorRh }), o null si todavía no cargó ninguno
export function DeclararGrupo({ guardar, actual = null }) {
  const [abierto, setAbierto] = useState(false)
  const [grupoSanguineo, setGrupoSanguineo] = useState(actual?.grupoSanguineo ?? '')
  const [factorRh, setFactorRh] = useState(actual?.factorRh ?? '')
  const [guardando, setGuardando] = useState(false)

  if (!abierto) {
    return (
      <button type="button" className="btn-link declarar-grupo-abrir" onClick={() => setAbierto(true)}>
        {actual ? '¿Lo cargaste mal? Corregilo' : '¿Ya sabés tu grupo? Cargalo'}
      </button>
    )
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setGuardando(true)
    // Si sale bien, el perfil se actualiza con el grupo y este formulario deja de mostrarse
    const guardado = await guardar({ grupoSanguineo, factorRh }, `Grupo sanguíneo guardado: ${grupoSanguineo} ${factorRh === 'positivo' ? '(+)' : '(-)'}.`)
    if (guardado) setAbierto(false)
    setGuardando(false)
  }

  return (
    <form className="declarar-grupo" onSubmit={handleSubmit}>
      <div className="declarar-grupo-campos">
        <select value={grupoSanguineo} onChange={(e) => setGrupoSanguineo(e.target.value)} required aria-label="Grupo sanguíneo">
          <option value="" disabled>Grupo</option>
          <option value="O">O</option>
          <option value="A">A</option>
          <option value="B">B</option>
          <option value="AB">AB</option>
        </select>
        <select value={factorRh} onChange={(e) => setFactorRh(e.target.value)} required aria-label="Factor Rh">
          <option value="" disabled>Factor</option>
          <option value="positivo">Positivo (+)</option>
          <option value="negativo">Negativo (−)</option>
        </select>
      </div>
      <small className="declarar-grupo-aviso">
        Lo usamos para avisarte cuando tu grupo hace falta. El laboratorio lo confirma la primera vez que dones y, si no
        coincide, queda el del laboratorio. Si no estás seguro, no hace falta cargarlo.
      </small>
      <div className="declarar-grupo-acciones">
        <button type="submit" className="btn btn-primary btn-chico" disabled={guardando || !grupoSanguineo || !factorRh}>
          {guardando ? 'Guardando...' : 'Guardar mi grupo'}
        </button>
        <button type="button" className="btn btn-secondary btn-chico" onClick={() => setAbierto(false)} disabled={guardando}>
          Cancelar
        </button>
      </div>
    </form>
  )
}
