import { LogOut } from 'lucide-react'

// Estructura común del panel de la institución y del admin: barra lateral con las secciones
// agrupadas y, a la derecha, el encabezado de la sección abierta y su contenido.
// En el celular la barra lateral pasa arriba y las secciones se deslizan en una fila.
//   secciones: [{ grupo: 'Operación', items: [{ id, texto, icono: ComponenteLucide, descripcion }] }]
export function PanelLateral({ rol, titulo, usuario, secciones, activa, onElegir, onCerrarSesion, children }) {
  const items = secciones.flatMap((s) => s.items.map((item) => ({ ...item, grupo: s.grupo })))
  const actual = items.find((item) => item.id === activa) ?? items[0]

  return (
    <div className="panel">
      <aside className="panel-lateral">
        <div className="panel-lateral-cabecera">
          <span className="panel-rol">{rol}</span>
          <strong className="panel-entidad">{titulo}</strong>
        </div>

        <nav className="panel-nav" aria-label="Secciones del panel">
          {secciones.map((seccion) => (
            <div key={seccion.grupo} className="panel-nav-grupo">
              <span className="panel-nav-titulo">{seccion.grupo}</span>
              {seccion.items.map(({ id, texto, icono: Icono }) => (
                <button
                  key={id}
                  type="button"
                  className={`panel-nav-item ${actual.id === id ? 'activo' : ''}`}
                  aria-current={actual.id === id ? 'page' : undefined}
                  onClick={() => onElegir(id)}
                >
                  <Icono size={18} aria-hidden="true" />
                  <span>{texto}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="panel-lateral-pie">
          <span className="avatar" aria-hidden="true">{usuario.nombre?.[0]?.toUpperCase()}</span>
          <div className="panel-usuario">
            <strong>{usuario.nombre} {usuario.apellido}</strong>
            <small>{usuario.email}</small>
          </div>
          <button type="button" className="boton-icono" onClick={onCerrarSesion} aria-label="Cerrar sesión" title="Cerrar sesión">
            <LogOut size={18} />
          </button>
        </div>
      </aside>

      <div className="panel-contenido">
        <header className="panel-encabezado">
          <span className="panel-migas">{actual.grupo}</span>
          <h1>{actual.texto}</h1>
          {actual.descripcion && <p>{actual.descripcion}</p>}
        </header>
        {children}
      </div>
    </div>
  )
}
