import { useState } from 'react'
import { KeyRound, MailCheck, Check } from 'lucide-react'

// Recuperar la cuenta cuando alguien se olvidó la contraseña. Dos pasos, en dos visitas:
//   1. sin token: pide el email y la API manda un enlace (POST /api/auth/olvide-contrasena)
//   2. con token (abrió el enlace del correo, ?restablecer=...): elige la contraseña nueva
//      (POST /api/auth/restablecer-contrasena)
export function RecuperarContrasena({ token = '', emailInicial = '', onIrALogin, apiUrl }) {
  const [email, setEmail] = useState(emailInicial)
  const [password, setPassword] = useState('')
  const [repetida, setRepetida] = useState('')
  const [enviado, setEnviado] = useState(false)
  const [listo, setListo] = useState(false)
  const [mensaje, setMensaje] = useState(null)
  const [error, setError] = useState(null)
  const [cargando, setCargando] = useState(false)

  const enviar = async (ruta, body) => {
    setError(null)
    setCargando(true)
    try {
      const res = await fetch(`${apiUrl}${ruta}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error?.mensaje || 'Algo salió mal. Probá de nuevo.')
      setMensaje(data.mensaje)
      return true
    } catch (err) {
      setError(err instanceof TypeError ? 'No pudimos conectarnos con DonaVida. Revisá tu conexión.' : err.message)
      return false
    } finally {
      setCargando(false)
    }
  }

  const pedirEnlace = async (e) => {
    e.preventDefault()
    if (await enviar('/api/auth/olvide-contrasena', { email: email.trim() })) setEnviado(true)
  }

  const guardarContrasena = async (e) => {
    e.preventDefault()
    // Se revisa acá para dar un mensaje claro (la API igual valida la longitud)
    if (password !== repetida) {
      setError('Las dos contraseñas no coinciden.')
      return
    }
    if (await enviar('/api/auth/restablecer-contrasena', { token, password })) {
      setListo(true)
      // Saca el token de la barra de direcciones: ya se usó
      window.history.replaceState(null, '', window.location.pathname)
    }
  }

  // ─── Paso 2: elegir la contraseña nueva ─────────────────────────────────────
  if (token) {
    return (
      <div className="card">
        <h2 className="card-title"><span>Elegí una contraseña nueva</span></h2>

        {listo ? (
          <>
            <div className="alert alert-success"><Check size={16} className="ico" aria-hidden="true" /> {mensaje}</div>
            <button type="button" className="btn btn-primary" onClick={() => onIrALogin()}>Iniciar sesión</button>
          </>
        ) : (
          <form onSubmit={guardarContrasena}>
            {error && <div className="alert alert-danger">{error}</div>}
            <div className="form-group">
              <label htmlFor="nueva-password">Contraseña nueva</label>
              <input id="nueva-password" type="password" required minLength={8} maxLength={72} autoComplete="new-password"
                value={password} onChange={(e) => setPassword(e.target.value)} />
              <small className="texto-suave">Al menos 8 caracteres.</small>
            </div>
            <div className="form-group">
              <label htmlFor="repetir-password">Repetila</label>
              <input id="repetir-password" type="password" required minLength={8} maxLength={72} autoComplete="new-password"
                value={repetida} onChange={(e) => setRepetida(e.target.value)} />
            </div>
            <button type="submit" className="btn btn-primary" disabled={cargando}>
              {cargando ? 'Guardando...' : 'Guardar contraseña'}
            </button>
          </form>
        )}
      </div>
    )
  }

  // ─── Paso 1: pedir el enlace ────────────────────────────────────────────────
  return (
    <div className="card">
      <h2 className="card-title"><span>¿Olvidaste tu contraseña?</span></h2>

      {enviado ? (
        <>
          <div className="alert alert-success"><MailCheck size={16} className="ico" aria-hidden="true" /> {mensaje}</div>
          <p className="texto-suave">El enlace vence en 1 hora. Si no te llega, revisá que el email esté bien escrito y pedilo de nuevo.</p>
          <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary" onClick={() => setEnviado(false)}>Pedirlo de nuevo</button>
            <button type="button" className="btn-link" onClick={() => onIrALogin(email.trim())}>Volver a iniciar sesión</button>
          </div>
        </>
      ) : (
        <form onSubmit={pedirEnlace}>
          <p className="texto-suave">
            <KeyRound size={16} className="ico" aria-hidden="true" /> Escribí el email de tu cuenta y te mandamos un enlace para elegir una contraseña nueva.
          </p>
          {error && <div className="alert alert-danger">{error}</div>}
          <div className="form-group">
            <label htmlFor="recuperar-email">Correo electrónico</label>
            <input id="recuperar-email" type="email" required autoComplete="email"
              value={email} onChange={(e) => setEmail(e.target.value)} placeholder="donante@ejemplo.com" />
          </div>
          <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn-primary" disabled={cargando}>
              {cargando ? 'Enviando...' : 'Mandarme el enlace'}
            </button>
            <button type="button" className="btn-link" onClick={() => onIrALogin(email.trim())}>Volver a iniciar sesión</button>
          </div>
        </form>
      )}
    </div>
  )
}
