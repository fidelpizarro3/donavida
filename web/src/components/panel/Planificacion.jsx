import { useState, useEffect, useMemo } from 'react'
import { ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from 'recharts'
import { Sparkles, ArrowRight, X, CircleHelp, TriangleAlert, Eye } from 'lucide-react'
import { COMPONENTES, grupoConFactor } from '../necesidades/textos'
import { Esqueleto } from '../comunes/Esqueleto'

// Recharts dibuja en SVG y necesita los colores como valor: --primary-dark y --primary de index.css, y el gris
// de "sin stock" del cuadro de stock contra demanda
const COLORES = { consumo: '#6e1218', donaciones: '#b4232c', otrasFuentes: '#b8b0ae' }
const GRUPOS = ['O', 'A', 'B', 'AB'].flatMap((g) => ['negativo', 'positivo'].map((f) => `${g}|${f}`))
// Los supuestos y los escenarios aplicados quedan guardados en el navegador: al volver, sigue donde estaba
const CLAVE_GUARDADA = 'donavida_planificacion_v2'
// Los supuestos que son un número y los que son por mes ({ "YYYY-MM": fracción })
const ESCALARES = ['crecimientoMensual', 'escenarioDemanda', 'tasaVencimiento', 'tasaPresentacion']
const POR_MES = ['bajas', 'refuerzos', 'demandaPorMes']
// Lo que se compara antes de aplicar un escenario
const FILAS_IMPACTO = [
  ['aConvocar', 'Personas a convocar'],
  ['donaciones', 'Donaciones con DonaVida'],
  ['consumo', 'Consumo previsto'],
  ['perdidas', 'Pérdidas por vencimiento'],
]

const conMayuscula = (texto) => texto.charAt(0).toUpperCase() + texto.slice(1)
// La API trabaja con fracciones (0.2) y la pantalla con porcentajes (20)
const aPorcentaje = (fraccion) => Math.round(fraccion * 1000) / 10
const numero = (valor) => (valor === '' || valor === null || valor === undefined ? 0 : Number(valor))
const conSigno = (n) => (n > 0 ? `+${n}` : String(n))
const textoSegun = { historial: 'según el historial', supuesto: 'supuesto: todavía no hay historial', planificador: 'lo cargaste vos' }

// Los supuestos como los devuelve la API → como se editan en pantalla. Por mes, los donantes van con signo:
// negativo es una baja (vacaciones) y positivo un refuerzo (una campaña)
function paraEditar(supuestos) {
  const donantes = {}
  for (const [mes, baja] of Object.entries(supuestos.bajas ?? {})) donantes[mes] = -aPorcentaje(baja)
  for (const [mes, refuerzo] of Object.entries(supuestos.refuerzos ?? {})) donantes[mes] = aPorcentaje(refuerzo)
  return {
    crecimiento: aPorcentaje(supuestos.crecimientoMensual ?? 0),
    escenario: aPorcentaje(supuestos.escenarioDemanda ?? 0),
    donantes,
    demandaMes: Object.fromEntries(Object.entries(supuestos.demandaPorMes ?? {}).map(([mes, cambio]) => [mes, aPorcentaje(cambio)])),
    vencimiento: supuestos.tasaVencimiento == null ? '' : aPorcentaje(supuestos.tasaVencimiento),
    presentacion: supuestos.tasaPresentacion == null ? '' : aPorcentaje(supuestos.tasaPresentacion),
  }
}

// Lo que se edita en pantalla → lo que recibe la API
function paraEnviar(form) {
  if (!form) return {} // todavía no se cargó nada: la API usa sus valores por defecto
  const porMes = (valores, cumple, signo = 1) => Object.fromEntries(
    Object.entries(valores).filter(([, valor]) => valor !== '' && cumple(numero(valor))).map(([mes, valor]) => [mes, (signo * numero(valor)) / 100])
  )
  return {
    crecimientoMensual: numero(form.crecimiento) / 100,
    escenarioDemanda: numero(form.escenario) / 100,
    bajas: porMes(form.donantes, (v) => v < 0, -1),
    refuerzos: porMes(form.donantes, (v) => v > 0),
    demandaPorMes: porMes(form.demandaMes, (v) => v !== 0),
    ...(form.vencimiento !== '' && { tasaVencimiento: numero(form.vencimiento) / 100 }),
    ...(form.presentacion !== '' && { tasaPresentacion: numero(form.presentacion) / 100 }),
  }
}

// Para aplicar y deshacer escenarios: los supuestos como una lista plana de claves ("bajas.2027-01": 0.2)
function aplanar(supuestos) {
  const plano = {}
  for (const campo of ESCALARES) plano[campo] = supuestos[campo] ?? (campo.startsWith('tasa') ? null : 0)
  for (const campo of POR_MES) {
    for (const [mes, valor] of Object.entries(supuestos[campo] ?? {})) plano[`${campo}.${mes}`] = valor
  }
  return plano
}

function desaplanar(plano) {
  const supuestos = { bajas: {}, refuerzos: {}, demandaPorMes: {} }
  for (const [clave, valor] of Object.entries(plano)) {
    if (valor === undefined) continue
    const [campo, mes] = clave.split('.')
    if (!mes) supuestos[campo] = valor
    else if (valor) supuestos[campo][mes] = valor
  }
  return supuestos
}

const igual = (a, b) => (a ?? null) === (b ?? null) || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-6)

// Qué claves cambia un escenario, con el valor de antes y el nuevo
function diferencias(antes, despues) {
  const a = aplanar(antes)
  const d = aplanar(despues)
  return [...new Set([...Object.keys(a), ...Object.keys(d)])]
    .filter((clave) => !igual(a[clave], d[clave]))
    .map((clave) => ({ clave, anterior: a[clave], nuevo: d[clave] }))
}

function leerGuardado() {
  try {
    const guardado = JSON.parse(localStorage.getItem(CLAVE_GUARDADA) || 'null')
    return guardado?.form?.donantes ? guardado : null
  } catch {
    return null
  }
}

// Ideas para escribir un escenario, armadas con los meses de esta proyección (cambian según la fecha)
function sugerencias(periodos) {
  const esta = (numeroDeMes) => periodos.some((p) => Number(p.mes.slice(5)) === numeroDeMes)
  return [
    esta(1) && 'En las vacaciones de verano vienen un 25 % menos de donantes',
    esta(7) && 'En las vacaciones de invierno vienen un 20 % menos de donantes',
    `Hacemos una campaña en ${periodos[2].nombreMes}: un 30 % más de donantes`,
    '¿Y si la demanda sube un 15 % los próximos 3 meses?',
    'La demanda crece un 2 % por mes y de cada 10 convocados donan 4',
    'Mostrame plaquetas O negativo con un 20 % más de demanda',
    'Va a haber un brote de dengue',
  ].filter(Boolean).slice(0, 6)
}

function Tarjeta({ titulo, valor, detalle }) {
  return (
    <div className="estadistica-tarjeta">
      <span className="estadistica-titulo">{titulo}</span>
      <strong className="estadistica-valor">{valor}</strong>
      {detalle && <small>{detalle}</small>}
    </div>
  )
}

function Campo({ id, etiqueta, valor, onCambiar, min, max, paso = 1, ayuda, placeholder }) {
  return (
    <div className="form-group">
      <label htmlFor={id}>{etiqueta}</label>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        value={valor}
        min={min}
        max={max}
        step={paso}
        placeholder={placeholder}
        onChange={(e) => onCambiar(e.target.value)}
      />
      {ayuda && <small className="texto-suave">{ayuda}</small>}
    </div>
  )
}

// Lo que entendió la IA: cada cambio con las palabras de las que sale, qué le falta saber, qué no pudo cargar
// y el efecto sobre la proyección (la misma cuenta, con los supuestos de hoy y con los del escenario)
function Interpretacion({ interpretacion, desactualizada, onAplicar, onDescartar }) {
  const { explicacion, cambios, preguntas, noEntendido, vista, impacto } = interpretacion
  const diferencia = (campo) => impacto.despues[campo] - impacto.antes[campo]
  const mesPico = (lado) => `${conMayuscula(impacto[lado].mesQueMasPide.nombreMes)} (${impacto[lado].mesQueMasPide.aConvocar})`

  return (
    <div className="interpretacion" role="status">
      <div className="interpretacion-cabecera">
        <Sparkles size={16} aria-hidden="true" />
        <strong>Lo que entendí</strong>
      </div>
      {explicacion && <p className="interpretacion-explicacion">{explicacion}</p>}

      {cambios.length > 0 && (
        <ul className="interpretacion-cambios">
          {cambios.map(({ texto, fragmento }) => (
            <li key={texto}>
              {fragmento && <span className="interpretacion-fragmento">«{fragmento}»</span>}
              {fragmento && <ArrowRight size={14} className="interpretacion-flecha" aria-hidden="true" />}
              <strong>{texto}</strong>
            </li>
          ))}
        </ul>
      )}

      {vista && (
        <p className="interpretacion-vista">
          <Eye size={14} className="ico" aria-hidden="true" /> Pasa a mostrar{' '}
          <strong>
            {[vista.componente && COMPONENTES[vista.componente], vista.grupo && grupoConFactor(vista.grupo.grupoSanguineo, vista.grupo.factorRh)]
              .filter(Boolean).join(' · ')}
          </strong>
        </p>
      )}

      {preguntas.length > 0 && (
        <div className="interpretacion-aviso interpretacion-pregunta">
          <CircleHelp size={16} aria-hidden="true" />
          <div>
            <strong>Me falta un dato</strong>
            {preguntas.map((pregunta) => <p key={pregunta}>{pregunta}</p>)}
            <small>Completá el escenario en el cuadro de arriba y volvé a interpretarlo.</small>
          </div>
        </div>
      )}

      {noEntendido.length > 0 && (
        <div className="interpretacion-aviso">
          <TriangleAlert size={16} aria-hidden="true" />
          <div>
            <strong>No lo pude cargar</strong>
            {noEntendido.map((motivo) => <p key={motivo}>{motivo}</p>)}
          </div>
        </div>
      )}

      {impacto && (
        <div className="tabla-scroll">
          <table className="tabla interpretacion-impacto">
            <thead>
              <tr>
                <th>Efecto en los 6 meses</th>
                <th className="tabla-numero">Hoy</th>
                <th className="tabla-numero">Con el escenario</th>
                <th className="tabla-numero">Diferencia</th>
              </tr>
            </thead>
            <tbody>
              {FILAS_IMPACTO.map(([campo, titulo]) => (
                <tr key={campo}>
                  <td>{titulo}</td>
                  <td className="tabla-numero">{impacto.antes[campo]}</td>
                  <td className="tabla-numero"><strong>{impacto.despues[campo]}</strong></td>
                  <td className={`tabla-numero impacto-diferencia ${diferencia(campo) > 0 ? 'impacto-sube' : diferencia(campo) < 0 ? 'impacto-baja' : ''}`}>
                    {diferencia(campo) === 0 ? '=' : conSigno(diferencia(campo))}
                  </td>
                </tr>
              ))}
              <tr>
                <td>Mes que más pide (personas)</td>
                <td className="tabla-numero">{mesPico('antes')}</td>
                <td className="tabla-numero"><strong>{mesPico('despues')}</strong></td>
                <td />
              </tr>
            </tbody>
          </table>
        </div>
      )}
      {impacto && desactualizada && (
        <small className="texto-suave">Cambiaste supuestos después de interpretar: el efecto está calculado con los de antes.</small>
      )}

      <div className="necesidad-acciones">
        {cambios.length > 0 && (
          <button type="button" className="btn btn-primary btn-chico" onClick={onAplicar}>Aplicar escenario</button>
        )}
        <button type="button" className="btn btn-secondary btn-chico" onClick={onDescartar}>Descartar</button>
      </div>
      <small className="texto-suave">
        Interpretado con IA: revisalo antes de aplicarlo. Los números los calcula la fórmula, no la IA.
      </small>
    </div>
  )
}

// TAREA-16: proyección de los próximos 6 meses por escenarios (POST /api/panel/planificacion).
// El hospital ve la suya; el admin (esAdmin) la de toda la red. Los números salen de una fórmula a la vista
// (la API la calcula): los datos del sistema más los supuestos que carga el planificador. Cada cambio se recalcula.
// Con IA (si el servidor la tiene configurada): el planificador escribe un escenario con sus palabras, ve qué se
// entendió, de dónde salió cada cambio y su efecto, y lo aplica. Cada escenario aplicado queda como una etiqueta
// que se puede sacar. Sin IA, todo sigue andando con los supuestos a mano y el resumen con reglas.
export function Planificacion({ token, apiUrl, esAdmin = false }) {
  const [guardado] = useState(leerGuardado)
  const [componente, setComponente] = useState('globulos_rojos')
  const [grupo, setGrupo] = useState('') // '' = todos, o "O|negativo"
  const [form, setForm] = useState(guardado?.form ?? null)
  const [escenarios, setEscenarios] = useState(guardado?.escenarios ?? []) // los aplicados: [{ id, texto, diferencias }]
  const [datos, setDatos] = useState(null)
  const [error, setError] = useState(null)
  // Asistente con IA: el escenario escrito, lo que se entendió y el análisis redactado
  const [texto, setTexto] = useState('')
  const [interpretando, setInterpretando] = useState(false)
  const [interpretacion, setInterpretacion] = useState(null)
  const [errorIa, setErrorIa] = useState(null)
  const [analisis, setAnalisis] = useState(null) // { origen, recomendaciones, aviso?, cuerpo }
  const [redactando, setRedactando] = useState(false)

  const cuerpo = useMemo(() => {
    const [grupoSanguineo, factorRh] = grupo ? grupo.split('|') : []
    return JSON.stringify({ componente, ...(grupo && { grupoSanguineo, factorRh }), supuestos: paraEnviar(form) })
  }, [componente, grupo, form])

  // Cada cambio vuelve a pedir la proyección (con una pausa corta, para no pedirla en cada tecla)
  useEffect(() => {
    let activo = true
    const espera = setTimeout(() => {
      fetch(`${apiUrl}/api/panel/planificacion`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: cuerpo,
      })
        .then(async (res) => {
          const data = await res.json()
          if (!res.ok) throw new Error(data.error?.mensaje || 'No se pudo calcular la proyección')
          return data
        })
        .then((data) => {
          if (!activo) return
          setDatos(data)
          setError(null)
          setForm((actual) => actual ?? paraEditar(data.supuestos)) // la primera vez, los valores por defecto de la API
        })
        .catch((err) => {
          if (activo) setError(err instanceof TypeError ? 'No hay conexión con el servidor.' : err.message)
        })
    }, 350)
    return () => {
      activo = false
      clearTimeout(espera)
    }
  }, [apiUrl, token, cuerpo])

  useEffect(() => {
    if (!form) return
    try {
      localStorage.setItem(CLAVE_GUARDADA, JSON.stringify({ form, escenarios }))
    } catch {
      // Sin almacenamiento: solo no se recuerdan los supuestos
    }
  }, [form, escenarios])

  const cambiar = (campo) => (valor) => setForm((actual) => ({ ...actual, [campo]: valor }))
  const cambiarDelMes = (campo, mes) => (valor) => setForm((actual) => ({ ...actual, [campo]: { ...actual[campo], [mes]: valor } }))
  const restablecer = () => {
    try {
      localStorage.removeItem(CLAVE_GUARDADA)
    } catch {
      // nada que borrar
    }
    setForm(null)
    setEscenarios([])
    setInterpretacion(null)
    // También la vista: un escenario puede haber cambiado qué se mira ("mostrame plaquetas O negativo").
    // Si no, después de restablecer se sigue viendo ese componente y ese grupo, y parece que no se restableció nada
    setComponente('globulos_rojos')
    setGrupo('')
    setTexto('')
    setErrorIa(null)
    setAnalisis(null)
  }

  // Pedidos al asistente con IA (mismos encabezados que la proyección)
  const pedirIa = async (ruta, cuerpoPedido) => {
    const res = await fetch(`${apiUrl}/api/panel/planificacion${ruta}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(cuerpoPedido),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error?.mensaje || 'No se pudo usar la IA')
    return data
  }

  // Manda el escenario con lo que se está mirando y los supuestos de ahora: la API devuelve qué entendió y su efecto
  const interpretar = async (e) => {
    e?.preventDefault()
    const enviado = JSON.parse(cuerpo)
    setInterpretando(true)
    setErrorIa(null)
    setInterpretacion(null)
    try {
      const data = await pedirIa('/escenario', { ...enviado, texto })
      setInterpretacion({ ...data, texto: texto.trim(), cuerpo, diferencias: diferencias(enviado.supuestos, data.supuestos) })
    } catch (err) {
      setErrorIa(err instanceof TypeError ? 'No hay conexión con el servidor.' : err.message)
    } finally {
      setInterpretando(false)
    }
  }

  // El planificador confirma: recién ahí cambian los supuestos. Se aplica solo lo que cambió el escenario, así no se
  // pisa lo que haya tocado a mano mientras tanto
  const aplicarEscenario = () => {
    const plano = aplanar(paraEnviar(form))
    for (const { clave, nuevo } of interpretacion.diferencias) plano[clave] = nuevo
    setForm(paraEditar(desaplanar(plano)))
    if (interpretacion.vista?.componente) setComponente(interpretacion.vista.componente)
    if (interpretacion.vista?.grupo) setGrupo(`${interpretacion.vista.grupo.grupoSanguineo}|${interpretacion.vista.grupo.factorRh}`)
    if (interpretacion.diferencias.length > 0) {
      setEscenarios((actuales) => [...actuales, { id: Date.now(), texto: interpretacion.texto, diferencias: interpretacion.diferencias }])
    }
    setInterpretacion(null)
    setTexto('')
  }

  // Saca un escenario: cada supuesto que cambió vuelve a como estaba, salvo que después lo haya cambiado otra cosa
  const quitarEscenario = (id) => {
    const escenario = escenarios.find((e) => e.id === id)
    const plano = aplanar(paraEnviar(form))
    for (const { clave, anterior, nuevo } of escenario.diferencias) {
      if (igual(plano[clave], nuevo)) plano[clave] = anterior
    }
    setForm(paraEditar(desaplanar(plano)))
    setEscenarios((actuales) => actuales.filter((e) => e.id !== id))
  }

  // El análisis queda atado a los supuestos con los que se pidió: si cambian, vuelve el resumen con reglas
  const redactar = async () => {
    setRedactando(true)
    try {
      setAnalisis({ ...(await pedirIa('/analisis', JSON.parse(cuerpo))), cuerpo })
    } catch (err) {
      setAnalisis({ origen: 'reglas', recomendaciones: datos.resumen, aviso: err.message, cuerpo })
    } finally {
      setRedactando(false)
    }
  }
  const analisisVigente = analisis?.cuerpo === cuerpo ? analisis : null
  const conIa = Boolean(datos?.ia?.disponible)

  const base = datos?.base
  const grafico = datos?.periodos.map((p) => ({
    mes: p.nombreMes.slice(0, 3),
    consumo: p.consumo,
    otrasFuentes: p.otrasFuentes,
    donaciones: p.donaciones,
  }))

  return (
    <section className="card planificacion">
      <div className="card-title">
        <div>
          <h3 style={{ margin: 0 }}>{esAdmin ? 'Planificación de la red' : 'Planificación'}</h3>
          <small className="texto-suave">
            Los próximos 6 meses, con los datos del sistema y tus supuestos. Es una cuenta a la vista, no un pronóstico
            entrenado: cambiá un supuesto y se recalcula.
          </small>
        </div>
        <button type="button" className="btn btn-secondary btn-chico" onClick={restablecer}>Restablecer supuestos</button>
      </div>

      <nav className="pestanas pestanas-chicas" role="tablist">
        {['globulos_rojos', 'plaquetas'].map((c) => (
          <button key={c} type="button" role="tab" aria-selected={componente === c} className={`pestana ${componente === c ? 'activa' : ''}`} onClick={() => setComponente(c)}>
            {COMPONENTES[c]}
          </button>
        ))}
      </nav>

      {/* Asistente con IA: el escenario con las palabras del planificador. No cambia nada hasta que lo aplica */}
      {conIa && form && datos && (
        <form className="escenario" onSubmit={interpretar}>
          <label htmlFor="plan-escenario-texto">
            <Sparkles size={15} className="ico" aria-hidden="true" /> Describí un escenario con tus palabras
          </label>
          <p className="texto-ayuda">
            Cambios de la demanda o de los donantes, en todos los meses o en algunos, tendencias, campañas, qué parte se
            vence o cuántos convocados donan. La IA lo traduce, te muestra el efecto y vos decidís si aplicarlo.
          </p>
          <div className="planificacion-escenario-fila">
            <input
              id="plan-escenario-texto"
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              maxLength={500}
              placeholder="Por ejemplo: en febrero hay un brote y la demanda sube un 20 %, y en marzo hacemos una campaña"
            />
            <button type="submit" className="btn btn-primary btn-chico" disabled={interpretando || texto.trim().length < 3}>
              {interpretando ? 'Interpretando...' : 'Interpretar'}
            </button>
          </div>
          <div className="escenario-sugerencias" aria-label="Ideas de escenarios">
            {sugerencias(datos.periodos).map((idea) => (
              <button key={idea} type="button" className="sugerencia" onClick={() => setTexto(idea)}>{idea}</button>
            ))}
          </div>
        </form>
      )}
      {datos && !conIa && (
        <p className="texto-suave planificacion-sin-ia">
          El asistente con IA no está activo en este servidor: cargá los supuestos a mano.
        </p>
      )}
      {errorIa && <div className="alert alert-danger">{errorIa}</div>}
      {interpretacion && (
        <Interpretacion
          interpretacion={interpretacion}
          desactualizada={interpretacion.cuerpo !== cuerpo}
          onAplicar={aplicarEscenario}
          onDescartar={() => setInterpretacion(null)}
        />
      )}

      {escenarios.length > 0 && (
        <div className="escenarios-aplicados">
          <span className="texto-suave">Escenarios aplicados:</span>
          {escenarios.map((escenario) => (
            <span key={escenario.id} className="escenario-etiqueta" title={escenario.texto}>
              <span>{escenario.texto}</span>
              <button type="button" onClick={() => quitarEscenario(escenario.id)} aria-label={`Quitar el escenario: ${escenario.texto}`}>
                <X size={14} />
              </button>
            </span>
          ))}
        </div>
      )}

      {form && (
        <>
          <div className="planificacion-campos">
            <div className="form-group">
              <label htmlFor="plan-grupo">Grupo sanguíneo</label>
              <select id="plan-grupo" value={grupo} onChange={(e) => setGrupo(e.target.value)}>
                <option value="">Todos</option>
                {GRUPOS.map((clave) => <option key={clave} value={clave}>{grupoConFactor(...clave.split('|'))}</option>)}
              </select>
            </div>
            <Campo id="plan-crecimiento" etiqueta="Crecimiento de la demanda (% por mes)" valor={form.crecimiento} onCambiar={cambiar('crecimiento')} min={-20} max={20} paso={0.5} />
            <Campo id="plan-escenario" etiqueta="Demanda en todos los meses (%)" valor={form.escenario} onCambiar={cambiar('escenario')} min={-50} max={100} paso={5} />
            <Campo
              id="plan-vencimiento"
              etiqueta="Se vence (% de lo que entra)"
              valor={form.vencimiento}
              onCambiar={cambiar('vencimiento')}
              min={0}
              max={50}
              paso={0.5}
              placeholder={base && base.tasaVencimiento.segun !== 'planificador' ? String(aPorcentaje(base.tasaVencimiento.tasa)) : ''}
              ayuda="Vacío: el del sistema"
            />
            <Campo
              id="plan-presentacion"
              etiqueta="Convocados que donan (%)"
              valor={form.presentacion}
              onCambiar={cambiar('presentacion')}
              min={5}
              max={100}
              paso={5}
              placeholder={base && base.tasaPresentacion.segun !== 'planificador' ? String(aPorcentaje(base.tasaPresentacion.tasa)) : ''}
              ayuda="Vacío: la del sistema"
            />
          </div>

          {datos && (
            <fieldset className="planificacion-bloque">
              <legend>Ajustes por mes (%): negativo es menos, positivo es más</legend>
              <div className="tabla-scroll">
                <table className="tabla tabla-ajustes">
                  <thead>
                    <tr>
                      <th>Mes</th>
                      <th>Donantes</th>
                      <th>Demanda</th>
                    </tr>
                  </thead>
                  <tbody>
                    {datos.periodos.map((p) => (
                      <tr key={p.mes}>
                        <td>{conMayuscula(p.nombreMes)} {p.mes.slice(0, 4)}</td>
                        <td>
                          <input
                            type="number" inputMode="decimal" step={5} min={-80} max={100} placeholder="0"
                            aria-label={`Donantes en ${p.nombreMes} (%)`}
                            value={form.donantes[p.mes] ?? ''}
                            onChange={(e) => cambiarDelMes('donantes', p.mes)(e.target.value)}
                          />
                        </td>
                        <td>
                          <input
                            type="number" inputMode="decimal" step={5} min={-50} max={100} placeholder="0"
                            aria-label={`Demanda en ${p.nombreMes} (%)`}
                            value={form.demandaMes[p.mes] ?? ''}
                            onChange={(e) => cambiarDelMes('demandaMes', p.mes)(e.target.value)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </fieldset>
          )}
        </>
      )}

      {error && <div className="alert alert-danger">{error}</div>}
      {!datos && !error && <Esqueleto />}

      {datos && (
        <>
          <p className="texto-suave estadisticas-periodo">
            Calculado con {base.usados} {base.usados === 1 ? 'uso' : 'usos'} de los últimos {base.diasConsumo} días; en esos días
            llegaron {base.otrasFuentes} por otras fuentes (colectas, reposición y transferencias).
            De cada 10 convocados donan {Math.round(base.tasaPresentacion.tasa * 10)} ({textoSegun[base.tasaPresentacion.segun]}).
            Se vence el {aPorcentaje(base.tasaVencimiento.tasa)} % de lo que entra ({textoSegun[base.tasaVencimiento.segun]}).
          </p>

          <div className="estadisticas-tarjetas">
            <Tarjeta titulo="Consumo previsto" valor={datos.total.consumo} detalle="unidades en los próximos 6 meses" />
            <Tarjeta titulo="Donaciones con DonaVida" valor={datos.total.donaciones} detalle={`además llegarían ${datos.total.otrasFuentes} por otras fuentes`} />
            <Tarjeta titulo="Personas a convocar" valor={datos.total.aConvocar} detalle="no todos los convocados donan" />
            <Tarjeta titulo="Pérdidas por vencimiento" valor={datos.total.perdidas} detalle="unidades que se vencerían sin usarse" />
          </div>

          {/* Cómo se cubre el consumo de cada mes: lo que llega por otras fuentes y, arriba, lo que hay que conseguir con DonaVida */}
          <div className="planificacion-grafico">
            <ResponsiveContainer width="100%" height={280}>
              <ComposedChart data={grafico} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e9e1df" />
                <XAxis dataKey="mes" tickLine={false} />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} />
                <Tooltip cursor={{ fill: '#f4eeec' }} />
                <Legend />
                <Bar dataKey="otrasFuentes" name="Otras fuentes" stackId="llega" fill={COLORES.otrasFuentes} />
                <Bar dataKey="donaciones" name="Donaciones con DonaVida" stackId="llega" fill={COLORES.donaciones} radius={[4, 4, 0, 0]} />
                <Line dataKey="consumo" name="Consumo previsto" stroke={COLORES.consumo} strokeWidth={2} dot />
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          <div className="tabla-scroll">
            <table className="tabla">
              <thead>
                <tr>
                  <th>Mes</th>
                  <th className="tabla-numero">Consumo</th>
                  <th className="tabla-numero">Otras fuentes</th>
                  <th className="tabla-numero">Donaciones con DonaVida</th>
                  <th className="tabla-numero">A convocar</th>
                  <th className="tabla-numero">Pérdidas</th>
                </tr>
              </thead>
              <tbody>
                {datos.periodos.map((p) => (
                  <tr key={p.mes}>
                    <td>
                      {conMayuscula(p.nombreMes)} {p.mes.slice(0, 4)}
                      {p.numero === 1 && <small className="texto-suave"> (desde hoy)</small>}
                      {p.baja > 0 && <span className="badge badge-warning badge-en-tabla">−{aPorcentaje(p.baja)} % donantes</span>}
                      {p.refuerzo > 0 && <span className="badge badge-success badge-en-tabla">+{aPorcentaje(p.refuerzo)} % donantes</span>}
                      {p.cambioDemanda !== 0 && (
                        <span className="badge badge-info badge-en-tabla">{conSigno(aPorcentaje(p.cambioDemanda))} % demanda</span>
                      )}
                    </td>
                    <td className="tabla-numero">{p.consumo}</td>
                    <td className="tabla-numero">{p.otrasFuentes}</td>
                    <td className="tabla-numero">{p.donaciones}</td>
                    <td className="tabla-numero">{p.aConvocar}</td>
                    <td className="tabla-numero">{p.perdidas}</td>
                  </tr>
                ))}
                <tr className="fila-total">
                  <td>Total</td>
                  <td className="tabla-numero">{datos.total.consumo}</td>
                  <td className="tabla-numero">{datos.total.otrasFuentes}</td>
                  <td className="tabla-numero">{datos.total.donaciones}</td>
                  <td className="tabla-numero">{datos.total.aConvocar}</td>
                  <td className="tabla-numero">{datos.total.perdidas}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="planificacion-resumen">
            <div className="planificacion-resumen-titulo">
              <h4>{analisisVigente?.origen === 'ia' ? 'Análisis' : 'Resumen'}</h4>
              {conIa && !analisisVigente && (
                <button type="button" className="btn btn-secondary btn-chico" onClick={redactar} disabled={redactando}>
                  {redactando ? 'Redactando...' : 'Redactar con IA'}
                </button>
              )}
              {analisisVigente && (
                <button type="button" className="btn-link" onClick={() => setAnalisis(null)}>Ver el resumen automático</button>
              )}
            </div>
            <ul>{(analisisVigente?.recomendaciones ?? datos.resumen).map((frase) => <li key={frase}>{frase}</li>)}</ul>
            <small className="texto-suave">
              {analisisVigente?.origen === 'ia'
                ? 'Redactado con IA a partir de los números de arriba. Los números los calcula la fórmula, y el sistema revisa que la IA no use otros.'
                : analisisVigente?.aviso ?? 'Armado automáticamente con reglas a partir de los números de arriba.'}
            </small>
          </div>

          <details className="planificacion-formula">
            <summary>Cómo se calcula</summary>
            <ul>
              <li><strong>Demanda del mes</strong> = (1 + crecimiento) por cada mes que pasa × (1 + demanda en todos los meses) × (1 + ajuste de demanda de ese mes).</li>
              <li><strong>Consumo del mes</strong> = usos de los últimos 30 días ÷ 30 × días del mes × demanda del mes.</li>
              <li><strong>Donantes del mes</strong> = 1 + el ajuste de donantes de ese mes (−20 % es 0,8; +30 % es 1,3).</li>
              <li><strong>A recibir</strong> = consumo ÷ (1 − lo que se vence): para usar 100, si se vence el 5 %, hay que recibir 105.</li>
              <li><strong>Otras fuentes</strong> = lo que llegó en los últimos 30 días sin una donación de DonaVida (colectas, reposición, transferencias), al mismo ritmo y por los donantes del mes.</li>
              <li><strong>Donaciones con DonaVida</strong> = a recibir − otras fuentes − el stock de hoy que se llega a usar (solo el primer mes).</li>
              <li><strong>A convocar</strong> = donaciones ÷ (convocados que donan × donantes del mes, como mucho todos), redondeado para arriba.</li>
              <li><strong>Pérdidas</strong> = a recibir × lo que se vence (el primer mes, más el stock de hoy que se vencería sin usarse).</li>
              <li>
                Se calcula por grupo sanguíneo y se suma. Simplificaciones (conservadoras): lo que sobra del stock no pasa al
                mes siguiente, y el crecimiento de la demanda lo cubre DonaVida.
              </li>
            </ul>
          </details>
        </>
      )}
    </section>
  )
}
