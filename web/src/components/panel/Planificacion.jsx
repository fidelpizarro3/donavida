import { useState, useEffect, useMemo } from 'react'
import { ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from 'recharts'
import { COMPONENTES, grupoConFactor } from '../necesidades/textos'
import { Esqueleto } from '../comunes/Esqueleto'

// Recharts dibuja en SVG y necesita los colores como valor: --primary-dark y --primary de index.css, y el gris
// de "sin stock" del cuadro de stock contra demanda
const COLORES = { consumo: '#6e1218', donaciones: '#b4232c', otrasFuentes: '#b8b0ae' }
const GRUPOS = ['O', 'A', 'B', 'AB'].flatMap((g) => ['negativo', 'positivo'].map((f) => `${g}|${f}`))
const DINERO = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 })
// Los supuestos quedan guardados en el navegador del planificador: al volver, sigue donde estaba
const CLAVE_GUARDADA = 'donavida_planificacion'

const conMayuscula = (texto) => texto.charAt(0).toUpperCase() + texto.slice(1)
// La API trabaja con fracciones (0.2) y la pantalla con porcentajes (20)
const aPorcentaje = (fraccion) => Math.round(fraccion * 1000) / 10
const numero = (valor) => (valor === '' || valor === null || valor === undefined ? 0 : Number(valor))
const textoSegun = { historial: 'según el historial', supuesto: 'supuesto: todavía no hay historial', planificador: 'lo cargaste vos' }

// Los supuestos como los devuelve la API → como se editan en pantalla
function paraEditar(supuestos) {
  return {
    crecimiento: aPorcentaje(supuestos.crecimientoMensual),
    escenario: aPorcentaje(supuestos.escenarioDemanda),
    bajas: Object.fromEntries(Object.entries(supuestos.bajas).map(([mes, baja]) => [mes, aPorcentaje(baja)])),
    costos: { ...supuestos.costos },
    vencimiento: supuestos.tasaVencimiento === null ? '' : aPorcentaje(supuestos.tasaVencimiento),
  }
}

// Lo que se edita en pantalla → lo que recibe la API
function paraEnviar(form) {
  if (!form) return {} // todavía no se cargó nada: la API usa sus valores por defecto
  return {
    crecimientoMensual: numero(form.crecimiento) / 100,
    escenarioDemanda: numero(form.escenario) / 100,
    bajas: Object.fromEntries(Object.entries(form.bajas).map(([mes, baja]) => [mes, numero(baja) / 100])),
    costos: Object.fromEntries(Object.entries(form.costos).map(([campo, monto]) => [campo, numero(monto)])),
    ...(form.vencimiento !== '' && { tasaVencimiento: numero(form.vencimiento) / 100 }),
  }
}

function leerGuardado() {
  try {
    const guardado = JSON.parse(localStorage.getItem(CLAVE_GUARDADA) || 'null')
    return guardado?.costos && guardado?.bajas ? guardado : null
  } catch {
    return null
  }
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

// TAREA-16: proyección de los próximos 6 meses por escenarios (POST /api/panel/planificacion).
// El hospital ve la suya; el admin (esAdmin) la de toda la red. Los números salen de una fórmula a la vista
// (la API la calcula): los datos del sistema más los supuestos que carga el planificador. Cada cambio se recalcula.
// TAREA-16 (IA): acá se suman el escenario escrito en lenguaje natural y el análisis redactado; el resumen con
// reglas queda como respaldo cuando la IA no está disponible.
export function Planificacion({ token, apiUrl, esAdmin = false }) {
  const [componente, setComponente] = useState('globulos_rojos')
  const [grupo, setGrupo] = useState('') // '' = todos, o "O|negativo"
  const [form, setForm] = useState(leerGuardado)
  const [datos, setDatos] = useState(null)
  const [error, setError] = useState(null)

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
      localStorage.setItem(CLAVE_GUARDADA, JSON.stringify(form))
    } catch {
      // Sin almacenamiento: solo no se recuerdan los supuestos
    }
  }, [form])

  const cambiar = (campo) => (valor) => setForm((actual) => ({ ...actual, [campo]: valor }))
  const cambiarBaja = (mes) => (valor) => setForm((actual) => ({ ...actual, bajas: { ...actual.bajas, [mes]: valor } }))
  const cambiarCosto = (campo) => (valor) => setForm((actual) => ({ ...actual, costos: { ...actual.costos, [campo]: valor } }))
  const restablecer = () => {
    try {
      localStorage.removeItem(CLAVE_GUARDADA)
    } catch {
      // nada que borrar
    }
    setForm(null)
  }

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
            <Campo id="plan-escenario" etiqueta="¿Y si la demanda sube? (%)" valor={form.escenario} onCambiar={cambiar('escenario')} min={-50} max={100} paso={5} />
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
          </div>

          {datos && (
            <fieldset className="planificacion-bloque">
              <legend>¿Esperás menos donantes algún mes? (% menos)</legend>
              <div className="planificacion-campos">
                {datos.periodos.map((p) => (
                  <Campo key={p.mes} id={`plan-baja-${p.mes}`} etiqueta={conMayuscula(p.nombreMes)} valor={form.bajas[p.mes] ?? ''} onCambiar={cambiarBaja(p.mes)} min={0} max={80} paso={5} placeholder="0" />
                ))}
              </div>
            </fieldset>
          )}

          <fieldset className="planificacion-bloque">
            <legend>Costos en pesos (valores de ejemplo: cargá los de tu institución)</legend>
            <div className="planificacion-campos">
              <Campo id="plan-costo-unidad" etiqueta="Por unidad procesada" valor={form.costos.porUnidad} onCambiar={cambiarCosto('porUnidad')} min={0} paso={1000} />
              <Campo id="plan-costo-vencida" etiqueta="Por unidad vencida" valor={form.costos.porVencida} onCambiar={cambiarCosto('porVencida')} min={0} paso={1000} />
              <Campo id="plan-costo-convocado" etiqueta="Por persona convocada" valor={form.costos.porConvocado} onCambiar={cambiarCosto('porConvocado')} min={0} paso={100} />
            </div>
          </fieldset>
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
            <Tarjeta titulo="Donaciones con DonaVida" valor={datos.total.donaciones} detalle={`además llegarían ${datos.total.otrasFuentes} por otras fuentes`} />
            <Tarjeta titulo="Personas a convocar" valor={datos.total.aConvocar} detalle="no todos los convocados donan" />
            <Tarjeta titulo="Pérdidas por vencimiento" valor={datos.total.perdidas} detalle={DINERO.format(datos.total.perdidas * datos.supuestos.costos.porVencida)} />
            <Tarjeta titulo="Costo de los 6 meses" valor={DINERO.format(datos.total.costo)} detalle="con los costos de arriba" />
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
                  <th className="tabla-numero">Costo</th>
                </tr>
              </thead>
              <tbody>
                {datos.periodos.map((p) => (
                  <tr key={p.mes}>
                    <td>
                      {conMayuscula(p.nombreMes)} {p.mes.slice(0, 4)}
                      {p.numero === 1 && <small className="texto-suave"> (desde hoy)</small>}
                      {p.baja > 0 && <span className="badge badge-warning badge-en-tabla">−{aPorcentaje(p.baja)} % donantes</span>}
                    </td>
                    <td className="tabla-numero">{p.consumo}</td>
                    <td className="tabla-numero">{p.otrasFuentes}</td>
                    <td className="tabla-numero">{p.donaciones}</td>
                    <td className="tabla-numero">{p.aConvocar}</td>
                    <td className="tabla-numero">{p.perdidas}</td>
                    <td className="tabla-numero">{DINERO.format(p.costo)}</td>
                  </tr>
                ))}
                <tr className="fila-total">
                  <td>Total</td>
                  <td className="tabla-numero">{datos.total.consumo}</td>
                  <td className="tabla-numero">{datos.total.otrasFuentes}</td>
                  <td className="tabla-numero">{datos.total.donaciones}</td>
                  <td className="tabla-numero">{datos.total.aConvocar}</td>
                  <td className="tabla-numero">{datos.total.perdidas}</td>
                  <td className="tabla-numero">{DINERO.format(datos.total.costo)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="planificacion-resumen">
            <h4>Resumen</h4>
            <ul>{datos.resumen.map((frase) => <li key={frase}>{frase}</li>)}</ul>
            <small className="texto-suave">Armado automáticamente con reglas a partir de los números de arriba.</small>
          </div>

          <details className="planificacion-formula">
            <summary>Cómo se calcula</summary>
            <ul>
              <li><strong>Consumo del mes</strong> = usos de los últimos 30 días ÷ 30 × días del mes × (1 + crecimiento) por cada mes que pasa × (1 + "¿y si sube?").</li>
              <li><strong>A recibir</strong> = consumo ÷ (1 − lo que se vence): para usar 100, si se vence el 5 %, hay que recibir 105.</li>
              <li><strong>Otras fuentes</strong> = lo que llegó en los últimos 30 días sin una donación de DonaVida (colectas, reposición, transferencias), al mismo ritmo y con la baja de ese mes.</li>
              <li><strong>Donaciones con DonaVida</strong> = a recibir − otras fuentes − el stock de hoy que se llega a usar (solo el primer mes).</li>
              <li><strong>A convocar</strong> = donaciones ÷ (de cada 10 convocados, cuántos donan × (1 − la baja de ese mes)), redondeado para arriba.</li>
              <li><strong>Pérdidas</strong> = a recibir × lo que se vence (el primer mes, más el stock de hoy que se vencería sin usarse).</li>
              <li><strong>Costo</strong> = a recibir × costo por unidad + pérdidas × costo por vencida + convocados × costo por persona.</li>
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
